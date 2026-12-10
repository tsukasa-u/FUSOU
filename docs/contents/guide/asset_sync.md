---
title: Asset Sync Pipeline
description: FUSOU の非 kcsapi アセットを Cloudflare R2 に同期するための API 構成とクライアント要件のまとめ。
contributors: ["github-copilot", "antigravity-ai"]
date: 2026-12-10
slug: guide/asset_sync
tags: [guide, storage]
---

# Asset Sync Pipeline

FUSOU では、艦これの非 kcsapi アセットを Cloudflare R2 に保存する際に、デスクトップアプリから直接 R2 API を叩くのではなく、FUSOU-WEB が提供する HTTPS API を経由する構成を採用しています。これにより、ユーザー環境に Cloudflare のシークレットや Supabase の認証情報を配置する必要がなくなり、v2 匿名認証（`X-Dataset-Token`）と 2 段階署名付きアップロードで安全にアセット同期を行えます。

## 全体像

1. `[app.auth].allow_auth = true` かつ `[app.asset_sync].asset_upload_enable = true` の状態で、FUSOU-APP が `anonymous-sync/v2`（Ed25519 端末鍵）により `dataset_token` を取得・保持すると、Tauri プロセスが `AuthManager` を `proxy-https` 経由で `fusou-storage` の `asset_sync` ワーカーへ渡します。
2. `asset_sync` ワーカーは必要に応じて `GET /api/asset-sync/keys`（`X-Dataset-Token` 付与）で既存キー・コンテンツハッシュ一覧を取得し、未同期または内容が更新されたファイルだけをアップロード対象にします。
3. 新規／更新ファイルを検知すると、まず `POST /api/asset-sync/upload` に `X-Dataset-Token` ヘッダーと JSON ボディ（`key`, `relative_path`, `file_size`, `content_hash` 等）で Stage 1（ハンドシェイク）をリクエストします。
4. FUSOU-WEB は `dataset_token`・拡張子・サイズ・D1 上の既存 `content_hash` を検証したうえで、短命の署名済みアップロードトークン（`token`）と `uploadUrl` を返します。
5. ワーカーは同じエンドポイントへ **`X-Upload-Token` ヘッダーと生のバイナリストリーム（`Content-Type: application/octet-stream`）** を送信します。
6. サーバーは `X-Upload-Token` と受信ボディの SHA-256（`content_hash`）を再検証しつつ、Cloudflare R2 (`ASSET_SYNC_BUCKET`) へ保存し、D1 (`ASSET_INDEX_DB`) とリビジョンを更新して関連 KV キャッシュを失効させます。

## サーバー側の準備 (FUSOU-WEB)

- Cloudflare Workers で R2 バケット（`ASSET_SYNC_BUCKET`）、D1 データベース（`ASSET_INDEX_DB`）、KV Namespace（`ASSET_SYNC_INDEX_KV`）をバインドします。
- `DATASET_TOKEN_SECRET`（`X-Dataset-Token` 検証用）と、`ASSET_UPLOAD_SIGNING_SECRET` / `FLEET_SNAPSHOT_SIGNING_SECRET`（各 32 文字以上のランダム文字列、HMAC-SHA256 署名用）を設定します。
- `ASSET_SYNC_ALLOWED_EXTENSIONS` (カンマ区切り) で R2 に保存を許可する拡張子を定義します。未設定の場合は既定の許可リストが適用されます。追加で `ASSET_SYNC_SKIP_EXTENSIONS` を設定すると強制的に拒否したい拡張子を増やせます (デフォルトは空)。
- `packages/FUSOU-WEB/src/server/routes/assets.ts`（`/api/asset-sync/*`）および `packages/FUSOU-WEB/src/server/routes/kc.ts`（`/api/kc-period/latest`）が Hono ルートとして実装され、`/api/[...route]` 経由で配信されます。POST だけでなく CORS 用の OPTIONS も用意されています。
- Supabase の `kc_period_tag` テーブルから最新の期間タグを取得し、1 日間キャッシュする `/api/kc-period/latest` も FUSOU-WEB 上に配置します。レスポンスは `{ tag, fetchedAt, cacheExpiresAt, cached }` で、`cache-control: public, max-age=86400` を付与しているためクライアントが同期間問い合わせを繰り返してもサーバー側の負荷は最小限です。
- `/api/asset-sync/upload` は **許可リスト方式** で拡張子を検証します。サーバー側の `ASSET_SYNC_ALLOWED_EXTENSIONS` / `ASSET_SYNC_SKIP_EXTENSIONS` に加え、クライアント側も `asset_skip_extensions` を参照してアップロード前に同じルールを適用します。

## サイン済みアップロードフロー（2 段階）

1. **Stage 1（ハンドシェイク / JSON）**: クライアントは `X-Dataset-Token: <dataset_token>` ヘッダーを付けて `POST /api/asset-sync/upload` へ JSON を送信します。ボディには `key`, `relative_path`, `file_size`, `content_hash`（SHA-256）, `file_name` などのメタデータを含めます。
2. API は `dataset_token` を検証し、拡張子・サイズ上限・D1 (`files`) の既存 `content_hash` をチェックします。同一ハッシュが既に存在する場合は `409 Conflict` を返し、新規または内容変更がある場合は短命の署名トークン（`token`）と `uploadUrl` を返します。
3. **Stage 2（実データアップロード / バイナリ）**: クライアントは `uploadUrl` に対して `X-Upload-Token: <token>` ヘッダーとファイル本体のバイナリストリーム（`Content-Type: application/octet-stream`）を送信します。
4. API は `X-Upload-Token` と実データの SHA-256（`content_hash`）を再検証し、Cloudflare R2 (`ASSET_SYNC_BUCKET`) へ保存します。完了後は D1 (`files`) とインデックスリビジョンを更新し、関連する KV キャッシュを削除した上で `{ key, size }` を返します。

この 2 フェーズ構成により、デスクトップアプリは Cloudflare シークレットや Supabase 認証情報を保持せずにアップロードでき、リクエスト改ざん（`key` やボディの差し替え等）を HMAC と SHA-256 で防止できます。

### 既存キー一覧 / `/api/asset-sync/keys`

現在の実装では、Cloudflare D1 (`ASSET_INDEX_DB`) の `files` テーブルを一次ソースとし、KV (`ASSET_SYNC_INDEX_KV`) によるページ分割キャッシュと組み合わせて高速に一覧を返します。

- エンドポイント: `GET /api/asset-sync/keys`（`packages/FUSOU-WEB/src/server/routes/assets.ts`）
- 認証: `X-Dataset-Token` ヘッダー（現行 `FUSOU-APP` の標準）。旧バージョンのクライアント向け後方互換として `Authorization: Bearer <Supabase JWT>` も引き続き受理します。
- 差分同期: 任意のクエリパラメータ `since=<epoch_ms>` を指定すると、`uploaded_at > since` の項目のみを返す増分同期（`incremental: true`）として動作します。
- キャッシュ・動作依存: `ASSET_INDEX_DB` (D1) と `ASSET_SYNC_INDEX_KV` (KV) の両方が必須です（未バインド時は 503）。通常時は KV キャッシュから応答し（`cached: true`）、リビジョン更新時に自動再構築されます。

レスポンスペイロードは以下のフィールドを含みます。

| フィールド       | 説明                                                         |
| ---------------- | ------------------------------------------------------------ |
| `keys`           | 取得したオブジェクトキー配列                                 |
| `items`          | `{ key, contentHash, size, uploadedAt }` の配列              |
| `total`          | 返された項目数                                               |
| `refreshedAt`    | サーバー側でスナップショットを更新した時刻 (ISO8601)         |
| `cacheExpiresAt` | 推奨クライアントキャッシュ失効時刻 (ISO8601)                 |
| `cached`         | KV キャッシュから応答したかどうか                            |
| `incremental`    | `since` 指定による増分応答かどうか                           |
| `snapshotUpperAt` / `snapshotUpperMs` | スナップショットの上限時刻（次回 `since` 指定の基準） |
| `degraded`       | (任意) D1 読み取り障害時に古い KV キャッシュへフォールバックした場合 `true` |

### リクエスト仕様

#### フェーズ 1: サイン済みアップロード要求 (JSON)

| フィールド                  | 説明                                                                          |
| --------------------------- | ----------------------------------------------------------------------------- |
| `X-Dataset-Token` ヘッダー  | `anonymous-sync/v2` で発行された有効な `dataset_token`（必須）。              |
| `key`                       | R2 に保存するオブジェクトキー。クライアントで `assets/` プレフィックスを付与。 |
| `relative_path`             | ローカル保存時の相対パス。                                                    |
| `file_size`                 | クライアント計算のファイルサイズ。200MiB を超える値は拒否。                   |
| `content_hash`              | ファイル本体の SHA-256 ハッシュ（16 進小文字、必須）。                        |
| `file_name`                 | (任意) ファイル名。拡張子許可リスト検証に使用。                               |

レスポンスは `{ uploadUrl, token, expiresAt, fields }` 形式です。

#### フェーズ 2: 実データアップロード (バイトストリーム)

| フィールド                 | 説明                                                                 |
| -------------------------- | -------------------------------------------------------------------- |
| `X-Upload-Token` ヘッダー  | フェーズ 1 で発行された署名付きアップロードトークン（必須）。        |
| `Content-Type`             | `application/octet-stream`（`multipart/form-data` は拒否）。         |
| `Content-Length`           | 可能な限り送信（200MiB 超の値は 413）。                              |
| リクエストボディ           | ファイル本体をそのままストリーミング。追加フィールドは不要。         |

レスポンスは `{ key, size }`。同一ハッシュの既存キーには 409、トークン不正・期限切れには 401/403、ハッシュ不一致には 400、拡張子制約違反は 415、サイズ超過は 413 を返します。

## プロキシ設定 (configs)

`packages/configs/configs.toml` の `[app.asset_sync]` ブロックで以下を指定します。

```toml
[app.asset_sync]
asset_upload_enable = false # default is false; set true to enable
scan_interval_seconds = 30
asset_upload_endpoint = "https://fusou.dev/api/asset-sync/upload"
fleet_snapshot_endpoint = "https://fusou.dev/api/fleet/snapshot"
kc_period_endpoint = "https://fusou.dev/api/kc-period/latest"
asset_existing_keys_endpoint = "https://fusou.dev/api/asset-sync/keys"
asset_skip_extensions = ["mp3", "woff2", "js"]
```

`asset_upload_enable` が `true` かつ `[app.auth].allow_auth = true` の場合に限り、`asset_sync` ワーカーが起動します（どちらもデフォルトは `false` です）。

`asset_upload_endpoint` は FUSOU-WEB 側でホストするアップロード URL を指します。Tauri アプリは有効な `dataset_token` を獲得しない限りアップロードを開始しません。

`asset_existing_keys_endpoint` は前述の `/api/asset-sync/keys` を指します。値が空の場合、プロキシは従来通り 409 レスポンスに頼って重複検知を行いますが、指定すると起動直後に既存キーとコンテンツハッシュのセットを取得し、R2 にアクセスする前にクライアント側で「既に存在し内容も一致するか」を判定できます。

`kc_period_endpoint` は FUSOU-WEB 経由で最新の `kc_period_tag` を返す API です。値が更新されるとクライアント側の `asset_sync` ワーカーが内部キャッシュ (`PROCESSED_KEYS`) をクリアし、過去に送信済みのキーでも再アップロードを許可します。サーバー側は 1 日キャッシュなので、日次 (24 時間ごと) でタグを更新する運用を前提にしています。

`asset_skip_extensions` には拡張子 (ピリオドなし) の配列を列挙します。クライアントはここに含まれる拡張子をローカルで除外し、サーバーも同じリストを上書きすることで二重チェックを実施します。

`fleet_snapshot_endpoint` は艦隊スナップショット JSON をアップロードする `/api/fleet/snapshot` を指します。こちらも 2 段階署名付きアップロードフローを採用しており、`FLEET_SNAPSHOT_SIGNING_SECRET` と `X-Dataset-Token` を使用します。

> [!NOTE]
> スナップショット API も JSON ボディをそのまま Cloudflare Worker で受け取り、**2MB のサイズ制限付きストリーム**として読み取ります。`Content-Length` ヘッダーは参考値として扱われますが、実際には本体を読みながら検証するため、クライアントは圧縮前の JSON を 2MB 未満に収める必要があります。大きな配列や余計なフィールドはクライアント側で省き、必要最小限のデータのみを送信してください。

## クライアント側の振る舞い (FUSOU-APP)

- 起動時にプロキシ（`proxy-https`）が `AuthManager` とともに `fusou-storage::asset_sync` ワーカーを起動し、ローカル保存ディレクトリをスキャンして新規ファイルのアップロードを順次試みます。409 を受け取ったファイルはキャッシュに記録され、重複送信を抑止します。
- 認証セッションが利用できない場合、ワーカーはアップロードをスキップまたはリトライキューへ待機させます。
- 追加で `asset_existing_keys_endpoint` が設定されている場合、ワーカーは起動直後に 1 回だけリモートキーを取得し、その後は「アップロード対象ファイルを処理する直前」に限って TTL を確認し再取得します。成功したアップロードはローカルキャッシュへ即反映されるため、他クライアントへ同期要求を送らずに単方向で最新状態を維持できます。
- キャッシュが失効またはキャッシュ無効化が走った直後の再フェッチでは、同時多発的なリクエスト集中を避けるためランダム遅延を挟んで `asset_existing_keys_endpoint` を呼び出します。
- `kc_period_endpoint` が設定されている場合、ワーカーはアップロード前に最新の `kc_period_tag` を取得し、値が変わったタイミングで処理済みキャッシュをクリアして再アップロードを許可します。API 応答がキャッシュ済みの間は追加アクセスを行わないため、サーバーへの負荷は最小限に抑えられます。
- `asset_skip_extensions` に含まれる拡張子（デフォルト `["mp3", "woff2", "js"]`）はクライアント側で検知するとアップロード対象から除外されます。Cloudflare Pages 側の `ASSET_SYNC_SKIP_EXTENSIONS` も設定しておくと、同じリストでサーバー側でも除外されます。

## トラブルシューティング

| 症状                        | 確認ポイント                                                                                 |
| --------------------------- | -------------------------------------------------------------------------------------------- |
| 401 Unauthorized            | `dataset_token` が未発行または期限切れ。`[app.auth].allow_auth = true` になっているか、Settings のセッション診断で `dataset_token` の状態を確認 |
| 503 Storage binding missing | Cloudflare Workers 側で `ASSET_SYNC_BUCKET` / `ASSET_INDEX_DB` / `ASSET_SYNC_INDEX_KV` が未バインド。環境バインディングを確認 |
| 413 Payload Too Large       | `file_size` が 200MiB を超えている。今後分割アップロードを実装予定                           |

この構成により、ユーザー環境に Cloudflare API キーを配置することなく、安全にアセット同期を行えます。
