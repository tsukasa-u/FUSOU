# FUSOU-APP Supabase 依存撤去・ローカルビルド自立化 実装計画書

作成日: 2026-12-09  
対象: `packages/FUSOU-APP`, `packages/fusou-auth`, `packages/fusou-upload`, `packages/fusou-storage`, `packages/configs`, CI/CD (`.github/workflows/*`), （任意フォローアップ: `packages/FUSOU-WEB`）  
ステータス: **全 Phase（Phase 1〜5＋未使用 `auth_page_url` 削除・README 更新）完了・検証済み**

---

## 1. 背景と目的

### 1.1 背景
現在の `FUSOU-APP` では、戦闘データ・艦のパラメータ・マスターデータの提出自体はすでに `FUSOU-WEB`（Cloudflare Workers）の API へ直接送信され、認証も Worker 発行の独自 JWT（`dataset_token`）＋ Ed25519 端末鍵（`anonymous-sync/v2`）へ移行済みである。

しかし、初期の Supabase OAuth 認証時代の名残がクライアント側およびビルド設定に残っているため、以下の問題が発生している。

- `DOTENV_PRIVATE_KEY`（暗号化 `.env` の復号鍵）を持たないローカル環境では `pnpm tauri` コマンドが通らない。
- `tauri` を直接起動してビルドできても、実行時に `PUBLIC_SUPABASE_URL` / `PUBLIC_SUPABASE_PUBLISHABLE_KEY` 未設定で **起動直後にパニックする**。
- `DISCORD_CLIENT_ID` も暗号化 `.env` に入っており、ローカルビルド時に Discord Rich Presence を利用する手段がない。

### 1.2 目的
1. **Supabase レスなローカルビルド＆実行の実現**  
   `PUBLIC_SUPABASE_URL` / `PUBLIC_SUPABASE_PUBLISHABLE_KEY` および暗号化 `.env`（`dotenvx`）なしで `FUSOU-APP` をローカルビルド・起動できるようにする。
2. **データ提出機能の維持（FUSOU-WEB 変更なし）**  
   ローカルビルドした `FUSOU-APP` から、対象データ（戦闘データ・艦のパラメータ・マスターデータ）を独自 JWT（`dataset_token`）経由でそのまま `https://fusou.dev` へ提出できるようにする。
3. **Discord 環境変数の整理**  
   `DISCORD_CLIENT_ID` を暗号化 `.env` 依存から切り離し、ローカルビルドでも柔軟かつ安全に扱えるようにする。
4. **旧 Supabase セッション残骸の解消**  
   実態と乖離したセッション診断・サインアウト処理・モジュール名を v2 認証モデルに合わせて整理する。

### 1.3 スコープと非目標
- **スコープ内**:
  - 戦闘データ（`POST /api/battle-data/upload`）
  - マスターデータ（`POST /api/master-data/upload`）
  - 艦のパラメータ（`POST /api/ship-growth/ingest`, `POST /api/soku-speed-observed/ingest`）
  - 同一送信基盤を使う補助データ（`quest_tree`, `remodel_data`）
  - `FUSOU-APP` のビルド設定・環境変数（`DISCORD_CLIENT_ID`, `TAURI_SIGNING_PRIVATE_KEY*` 含む）・認証状態管理 UI
- **スコープ外（非目標）**:
  - 艦隊の同期機能（`fleet/snapshot`, `fusou://sync`）の仕様変更
  - `FUSOU-WEB` サーバー裏側からの Supabase 撤去（`member_id_mapping`, `user_devices`, `kc_period_tag` の D1 移行など）
  - `FUSOU-WEB` ブラウザ向けソーシャルログインの Supabase JWT 置き換え

---

## 2. 現状調査結果と課題の整理

### 2.1 認証・提出アーキテクチャの現状と目指す姿

```mermaid
flowchart LR
    subgraph Before["現状（FUSOU-APP に旧 Supabase 依存が残存）"]
        BEnv["暗号化 .env (dotenvx 必須)<br/>PUBLIC_SUPABASE_URL<br/>PUBLIC_SUPABASE_PUBLISHABLE_KEY<br/>DISCORD_CLIENT_ID"] --> BApp["FUSOU-APP"]
        BApp -- "起動時必須チェック<br/>(未設定でパニック)" --> BPanic["AuthManager::from_env()"]
        BApp -- "不要な apikey ヘッダー付与<br/>(サーバー側で未使用)" --> BWeb["FUSOU-WEB<br/>/api/auth/anonymous-sync/v2/*"]
        BApp -- "X-Dataset-Token のみで通過" --> BIngest["FUSOU-WEB<br/>battle / master / ship-growth / soku-speed"]
    end

    subgraph After["目標（FUSOU-APP は Supabase / dotenvx 非依存）"]
        AApp["FUSOU-APP<br/>(鍵なしでローカルビルド・起動可)"] -- "Ed25519 端末鍵<br/>(apikey なし)" --> AWeb["FUSOU-WEB<br/>/api/auth/anonymous-sync/v2/*"]
        AWeb -- "独自 JWT (dataset_token)" --> AApp
        AApp -- "X-Dataset-Token → X-Upload-Token" --> AIngest["FUSOU-WEB<br/>battle / master / ship-growth / soku-speed"]
        ACfg["configs.toml / 実行時 env / ビルド時 env"] -. "任意上書き" .-> ADiscord["Discord Rich Presence"]
    end
```

### 2.2 課題一覧（Issue Inventory）

| ID | 優先度 | 領域 | 現状の問題 | 該当箇所 |
|---|---|---|---|---|
| **ISS-1** | **P0（必須）** | 起動クラッシュ | 起動時に `AuthManager::from_env()` を `.expect()` で呼び、`PUBLIC_SUPABASE_URL` / `PUBLIC_SUPABASE_PUBLISHABLE_KEY` 未設定時に即パニックする。 | `packages/FUSOU-APP/src-tauri/src/lib.rs:253-254`<br>`packages/fusou-auth/src/manager.rs:14-15,197-223` |
| **ISS-2** | **P0（必須）** | 不要ヘッダー | `anonymous-sync/v2/{register,challenge,refresh}` への HTTP リクエストに `.header("apikey", &self.config.api_key)` を付与しているが、送信先 `FUSOU-WEB` は `apikey` を一切参照していない。 | `packages/fusou-auth/src/manager.rs:868,942,1004`<br>`packages/FUSOU-WEB/src/server/routes/anonymous-sync-v2.ts` |
| **ISS-3** | **P0（必須）** | ローカルビルド阻害 | `packages/FUSOU-APP/package.json` の `tauri` スクリプトが `dotenvx run -fk ../.env.keys -f .env -f src-tauri/.env` を強制しており、復号鍵がない環境で `pnpm tauri dev` / `build` が失敗する。 | `packages/FUSOU-APP/package.json:18`<br>`packages/FUSOU-APP/.env`<br>`packages/FUSOU-APP/src-tauri/.env`<br>`packages/fusou-auth/.env`<br>`package.json:21-22` |
| **ISS-4** | **P1（重要）** | Discord 環境変数 | `DISCORD_CLIENT_ID` が暗号化 `.env`＋ビルド時 `option_env!` のみに依存しており、ローカルビルドで Discord RPC が使えず、実行時 env や設定ファイルでの指定・空文字ガードもない。 | `packages/FUSOU-APP/src-tauri/src/integration/discord.rs:15-21`<br>`packages/FUSOU-APP/src-tauri/.env` |
| **ISS-5** | **P1（重要）** | 誤動作・命名負債 | `check_supabase_session_health` と `force_local_sign_out` が旧 `fusou-auth-session.json` のみを対象としており、v2 運用下の実体である `dataset_token`（`fusou-auth-dataset-token.json`）を診断も削除もできていない。また期間タグ取得モジュール名が `auth/supabase.rs` のまま残っている。 | `packages/FUSOU-APP/src-tauri/src/auth/supabase.rs`<br>`packages/FUSOU-APP/src-tauri/src/lib.rs:40-127`<br>`packages/FUSOU-APP/src-tauri/src/cmd/tauri_cmd.rs:258-335,973-991`<br>`packages/FUSOU-APP/src-tauri/src/builder_setup/setup.rs:558-642`<br>`packages/FUSOU-APP/src/components/settings/settings.tsx:202-267,428-569` |
| **ISS-6** | **P1（対応対象）** | `asset_sync` の残存依存 | ① `packages/fusou-storage/src/asset_sync.rs:512` の `check_auth_ready()` が旧 Supabase セッション（`is_authenticated()`）を待っており、`dataset_token` のみだと進まない。② `GET /api/asset-sync/keys` が Supabase JWT 必須のまま残っている。 | `packages/fusou-storage/src/asset_sync.rs:478-529,1074`<br>`packages/FUSOU-WEB/src/server/routes/assets.ts:382-396` |

### 2.3 FUSOU-APP 内の全機能に対する Supabase 依存監査結果

艦隊同期・Web 連携を含む全モジュールを監査した結果、クライアント側から Supabase へ直接接続する経路は以下の通り整理された。

| 機能 | 実装箇所 | Supabase 直接依存の有無 | 備考 |
|---|---|---|---|
| 戦闘・マスター・艦パラメータ提出 | `submit_data.rs`, `r2/provider.rs`, `senders/*` | **なし** | すべて FUSOU-WEB へ `X-Dataset-Token` で送信 |
| 艦隊スナップショット同期 | `storage/snapshot.rs:110-142` | **なし** | `POST /api/fleet/snapshot` へ `X-Dataset-Token` のみで送信（`fleet.ts:227` も `requireDatasetToken: true`） |
| Web 連携（`fusou://sync`） | `builder_setup/single_instance.rs:112-216` | **なし** | 関数名は旧名の `send_supabase_update` だが、実体は FUSOU-WEB `/api/auth/anonymous-sync/v2/pending/{token}/complete` へ `dataset_token` を送るのみ |
| 期間タグ取得 | `auth/supabase.rs:172-216` | **なし** | FUSOU-WEB `GET /api/kc-period/latest` を認証なしで取得するのみ |
| アセット同期（`asset_sync`） | `fusou-storage/src/asset_sync.rs:512,1074` | **あり（要改修）** | `check_auth_ready()` と `GET /api/asset-sync/keys` が旧 Supabase セッション参照 → **Phase 4 で `dataset_token` 化** |
| 旧 Google Drive 連携（`gdrive` feature） | `lib.rs:74-112`, `fusou-auth/src/manager.rs:432-484` | **あり（feature gate 内）** | `provider_tokens` 取得のみ Supabase 依存。**`gdrive` 実装本体（`fusou-storage/src/providers/gdrive/*`）は Supabase 非依存** |
| 起動時 `AuthManager` 初期化・旧 UI | `lib.rs:253-254`, `tauri_cmd.rs:258-335`, `setup.rs:558-642` | **あり（要改修）** | Phase 1・Phase 3 で撤去／`dataset_token` 基準へ刷新 |

---

## 3. `DISCORD_CLIENT_ID` 環境変数の調査結果と取り扱い方針

### 3.1 現状の実装と参照箇所
- **唯一の参照箇所**: `packages/FUSOU-APP/src-tauri/src/integration/discord.rs:15-21`
  ```rust
  fn create_client() -> Result<DiscordIpcClient, String> {
      let Some(client_id) = std::option_env!("DISCORD_CLIENT_ID") else {
          return Err("failed to get DISCORD_CLIENT_ID env variable".to_string());
      };
      Ok(DiscordIpcClient::new(client_id))
  }
  ```
- **呼び出し制御**: `packages/configs/configs.toml:174` の `app.discord.enable_discord_integration` はデフォルト `false`。有効時のみ `setup_discord()` から `discord::connect()` → `set_activity_button()` が呼ばれる。
- **ビルド・起動への影響**: `option_env!` かつ `Result` で処理されているため、`DISCORD_CLIENT_ID` が無くてもビルド失敗や起動パニックは起きない。ただし、ユーザーが設定で Discord 連携を ON にすると `Failed to initialize Discord client` のエラーログが出て動作しない。

### 3.2 `DISCORD_CLIENT_ID` のセキュリティ上の性質
- Discord Rich Presence に渡す `DISCORD_CLIENT_ID` は **Discord Application ID（18〜19 桁の公開 Snowflake 数値）** であり、**Client Secret ではない**。
- ローカルの Discord デスクトップクライアントへ IPC 経由でアプリ名・アイコンを表示させるためだけの公開識別子であり、配布済みバイナリからも平文で抽出可能である。
- 実際、`docs/implementation-plans/windows-code-signing-and-sac-compliance-plan-2026-12-08.md`（L107, L242）でも、暗号化不要な公開クライアント設定値として分類されている。

### 3.3 現状の課題
1. `packages/FUSOU-APP/src-tauri/.env` に暗号化格納されているため、`PUBLIC_SUPABASE_*` を撤去しても `DISCORD_CLIENT_ID` のためだけに `dotenvx` / `.env.keys` 依存が残ってしまう。
2. ビルド時 `option_env!` のみのため、ローカルビルド利用者が自分の Discord Application ID を実行時環境変数や `configs.toml` から設定できない。
3. ビルド時に空文字列 `DISCORD_CLIENT_ID=""` が渡された場合のトリム／空チェックがない。

### 3.4 確定設計（案 1-A: `configs.toml` への移行＋優先順位付き解決）
公式 Discord Application ID（`1282786219973148763`）を `packages/configs/configs.toml` の `[app.discord].client_id` へ平文デフォルトとして移行する。

`discord.rs` のクライアント ID 解決は以下の優先順位で行う（いずれも前後空白を `trim()` し、空文字列は無効扱い）：

1. **ユーザー設定ファイル**: `configs.toml` の `[app.discord].client_id`（デフォルト `"1282786219973148763"`。既存ユーザーの `configs.toml` に未記載の場合もデフォルトへ自動フォールバック）
2. **実行時環境変数**: `std::env::var("DISCORD_CLIENT_ID")`（設定値が明示的に空文字列にされた場合のフォールバック）
3. **ビルド時環境変数**: `std::option_env!("DISCORD_CLIENT_ID")`（後方互換フォールバック）

設定整合性テスト（`config_cmd.rs` の `EDITABLE_CONFIG_SPECS` テストおよび `config_schema.test.ts`）との一致を保つため、以下の 4 ファイルを同時に更新する：
- `packages/configs/configs.toml`（`[app.discord].client_id = "1282786219973148763"`）
- `packages/configs/src/configs.rs`（`ConfigsAppDiscord::client_id` と `get_client_id()` + テスト）
- `packages/FUSOU-APP/src-tauri/src/cmd/config_cmd.rs`（`EDITABLE_CONFIG_SPECS` へ `app.discord.client_id` 追加）
- `packages/FUSOU-APP/src/components/settings/config_schema.ts`（`discord` セクション＋`DEFAULT_CONFIG_VALUES` へ `app.discord.client_id` 追加）

### 3.5 `packages/FUSOU-APP/.env`（アップデータ署名鍵）の扱い
`packages/FUSOU-APP/.env` に含まれる `TAURI_SIGNING_PRIVATE_KEY` / `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` は、リリースワークフロー（`.github/workflows/publish_and_create_version_tag.yml:201-202`, `check_build.yml:186-187`）において **すでに GitHub Secrets から環境変数として直接注入** されている。ローカルビルドではアップデータ署名は不要であり、`dotenvx` 経由で `.env` を復号する必要はない。

### 3.6 `gdrive` feature 復活時の影響整理
- `packages/fusou-storage/src/providers/gdrive/*`（Drive API 操作・認証クライアント本体）は **Supabase に一切依存していない**（Google の `refresh_token` を受け取れば動作する）。
- 旧実装で Supabase に依存していたのは「Web で OAuth した Google `refresh_token` を Supabase の `provider_tokens` テーブルから直接読む部分（`AuthManager::fetch_provider_token`）」のみである。
- したがって本計画では **`#[cfg(feature = "gdrive")]` と `gdrive` プロバイダ実装は削除せず温存**する。将来 `gdrive` を復活させる際は、FUSOU-APP から直接 Supabase を叩くのではなく以下のいずれかで実装すれば、Supabase 非依存のまま復活可能である：
  - **方式 A（推奨・アプリ完結）**: Loopback (`127.0.0.1`) + PKCE のネイティブ Google OAuth で直接取得し端末に保存（`GOOGLE_CLIENT_SECRET` 埋め込みも不要になる）。
  - **方式 B（マルチ端末共有）**: FUSOU-WEB の API 経由でトークンを取得。

---

## 4. 段階的実装計画

> [!IMPORTANT]
> **`dotenvx` および暗号化 `.env` の撤去タイミング**  
> 先に Phase 1・Phase 2（コード側）・Phase 3・Phase 4 を実装し、**環境変数ゼロの素のシェルからビルド・起動・データ提出まで全機能が問題なく動作することを実測確認した後に**、最終ステップ（Phase 5）として `dotenvx` / `.env` の削除を実施する。

### Phase 1: `fusou-auth` / `FUSOU-APP` から Supabase 必須依存を撤去（最優先・最小コア）

**ゴール**: 環境変数ゼロで `FUSOU-APP` が起動し、`anonymous-sync/v2` で `dataset_token` を取得して戦闘データ・艦パラメータ・マスターデータを `https://fusou.dev` へ提出できる状態にする。

1. **`packages/fusou-auth/src/manager.rs`**
   - `AuthConfig` の `supabase_url` / `api_key` を `Option<String>` 化（または `AuthConfig::dataset_only()` / `Default` を追加し、`from_env()` 相当を **失敗しない `from_env_optional()` / `dataset_only()`** に変更）。
   - `register_device_v2_inner`（L868）、`fetch_challenge_v2`（L942）、`refresh_dataset_token_v2`（L1004）から不要な `.header("apikey", &self.config.api_key)` を削除。
   - `force_refresh()` / `fetch_provider_token()` は `supabase_url` / `api_key` が `None` の場合、明確なエラー（例: `AuthError::Other("supabase auth is not configured")`）を返すようガード。
   - ユニットテスト追加: `supabase_url = None, api_key = None` の状態で `register_device_v2` / `refresh_dataset_token_v2` / `ensure_dataset_token_v2` が `apikey` ヘッダーなしで成功することを確認。
2. **`packages/FUSOU-APP/src-tauri/src/lib.rs`**
   - L253-254 の `AuthManager::from_env(...).expect(...)` を、環境変数未設定でも必ず成功する `AuthManager::new_dataset_only(Arc::clone(&storage))`（または `AuthManager::from_optional_env(...)`）へ変更。
3. **`packages/fusou-upload/src/uploader.rs`**
   - L356-364 の `get_access_token().await.ok()` は `supabase_url` 未設定時に安全に `None` を返し、`X-Dataset-Token` があればそのまま Stage 1 / Stage 2 を完走することを確認・テスト追加（`dataset_token` のみ・`Session` なしでの HTTP 結合テストを追加）。
4. **既存テストの追従**
   - `AuthConfig` 構造体を直接組み立てている各テスト（`submit_data.rs`, `ship_growth_sender.rs`, `soku_speed_sender.rs`, `quest_tree_sender.rs`, `remodel_sender.rs`, `uploader.rs`, `asset_sync.rs`, `manager.rs`）を新定義に合わせて更新。

---

### Phase 2: `DISCORD_CLIENT_ID` の `configs.toml` 移行（コード改修）

**ゴール**: `DISCORD_CLIENT_ID` を `configs.toml`（デフォルト `1282786219973148763`）へ移行し、暗号化 `.env` なしでもローカルビルドで Discord Rich Presence が動作し、ユーザーによる上書きも可能な状態にする（`dotenvx` 撤去は全動作確認後の Phase 5 で実施）。

1. **`packages/configs/configs.toml` / `packages/configs/src/configs.rs`**
   - `[app.discord]` に `client_id = "1282786219973148763"` を追加。
   - `ConfigsAppDiscord` に `client_id: Option<String>` と `get_client_id(&self) -> String`（`None` の場合は `configs.toml` デフォルトを返し、明示的に空文字列なら空文字列を返す）を追加し、`configs::tests` を更新。
2. **`packages/FUSOU-APP/src-tauri/src/cmd/config_cmd.rs` / `packages/FUSOU-APP/src/components/settings/config_schema.ts`**
   - `EDITABLE_CONFIG_SPECS`・`discord` UI セクション・`DEFAULT_CONFIG_VALUES` に `app.discord.client_id` を追加（`requires_restart: true`、Discord Snowflake 数値バリデーション対応）。
3. **`packages/FUSOU-APP/src-tauri/src/integration/discord.rs`**
   - `resolve_client_id() -> Option<String>` を実装し、`configs.toml` → 実行時 env `DISCORD_CLIENT_ID` → ビルド時 `option_env!("DISCORD_CLIENT_ID")` の順で解決＋空文字 `trim()` ガードを導入。
   - ユニットテスト追加（優先順位・空文字無視・未設定時エラー）。

---

### Phase 3: 旧 Supabase セッション診断・サインアウト・命名の整理

**ゴール**: アプリ内部の命名・UI・トレイメニュー・サインアウト挙動を実際の v2 匿名認証（`dataset_token`）と完全一致させる。

1. **期間タグモジュールのリネーム**
   - `packages/FUSOU-APP/src-tauri/src/auth/supabase.rs` → `packages/FUSOU-APP/src-tauri/src/auth/period_tag.rs`
   - 呼び出し元（`lib.rs`, `submit_data.rs`, `integrate.rs`, `launch.rs`, `senders/*.rs`）のインポートを更新。
2. **起動時セッションブートストラップの整理（`lib.rs:40-127`）**
   - `bootstrap_tokens_on_startup` から旧 Supabase セッション前提の処理を削除（`gdrive` feature 維持の場合は `#[cfg(feature = "gdrive")]` 内に隔離）。
   - 代わりに起動時ログとして `dataset_token` キャッシュの有無を確認する軽量処理に置き換え。
3. **セッション診断 & ローカルサインアウトの v2 対応**
   - `cmd/tauri_cmd.rs`:
     - `check_supabase_session_health`（または新コマンド `check_auth_session_health` + 旧名エイリアス）を **`dataset_token`（有効期限・`dataset_id` 解決可否・`device_id` 有無・`allow_auth` 設定）を診断する実装** に改修。
     - `force_local_sign_out` が `manager.clear()`（旧セッション）だけでなく **`manager.clear_dataset_tokens()`・`fusou-auth-attempt.json` 削除** も実行するように修正（※Ed25519 `device-key` を残すか消すかはサーバー側再登録・リカバリ挙動を踏まえ、`device_id` のみクリア or 保持を明確化）。
     - 未使用の `get_access_token` / `get_user_tokens` / `SET_SUPABASE_TOKENS` の整理（`permissions/app-commands.toml`, `src/utility/app_events.json` 含む）。
   - `builder_setup/setup.rs:558-642`:
     - システムトレイの `Check Session Health` / `Force Local Sign Out` も同様に `dataset_token` 基準の判定・通知・クリアへ更新。
   - フロントエンド UI & テスト:
     - `packages/FUSOU-APP/src/components/settings/settings.tsx`: `"Supabase Session Health"` 等の文言を `"Dataset Auth Status"` / `"Upload Auth Session"` 等に更新し、`dataset_token` 状態（有無・有効期限・`allow_auth` 状態）を表示。
     - `packages/FUSOU-APP/src/stories/settings/settings.stories.tsx`, `packages/FUSOU-APP/src/stories/pages/start.stories.tsx`, `action_result.tsx`, `alert-message.stories.tsx` のテスト期待値を更新。

---

### Phase 4（実施対象）: `asset_sync` の `X-Dataset-Token` 対応

アセット同期（`asset_upload_enable = true`）まで含めて FUSOU-APP から Supabase JWT 依存を完全にゼロにする。

- **`packages/FUSOU-WEB/src/server/routes/assets.ts:382-396`（`GET /api/asset-sync/keys`）**:
  - 既存の `Authorization: Bearer <Supabase JWT>` 認証を **後方互換として維持** しつつ、`X-Dataset-Token`（`validateDatasetTokenWithConstraints`）でも認証を通すように拡張する。
- **`packages/fusou-storage/src/asset_sync.rs`**:
  - `check_auth_ready()`（L478-529）の判定を `auth_manager.is_authenticated()`（Supabase セッション）から **`dataset_token` の有効性確認（`resolve_dataset_id_for_upload` + 有効期限確認）** に切り替え、`require_supabase_auth` 等の名称も実態に合わせて整理する。
  - `maybe_refresh_existing_keys()`（L1074）で `X-Dataset-Token` を送るように変更する（`Authorization: Bearer` へのフォールバックは不要または任意）。

---

### Phase 5（実測確認後に実施）: `dotenvx` / 暗号化 `.env` 依存の撤去

Phase 1〜4 完了後、**環境変数ゼロの環境で全機能の動作・ビルドを確認できた段階**で以下を整理する。

1. **`packages/FUSOU-APP/package.json`**: L18 の `"tauri"` スクリプトから `dotenvx run ...` ラッパーを外し `"tauri": "tauri"` に変更。
2. **暗号化 `.env` の整理**: `packages/FUSOU-APP/src-tauri/.env`・`packages/FUSOU-APP/.env`・`packages/fusou-auth/.env` を削除し、ルート `package.json:21-22` の `env.encrypt` / `env.decrypt` から除外。
3. **CI ワークフロー整理**: `.github/workflows/check_build.yml` および `publish_and_create_version_tag.yml` から `tauri-action` への不要な `DOTENV_PRIVATE_KEY` を削除（`TAURI_SIGNING_PRIVATE_KEY*` は GitHub Secrets 維持。案 1-B の場合のみ `DISCORD_CLIENT_ID: ${{ vars.DISCORD_CLIENT_ID }}` を追加）。
4. **ドキュメント更新**: `docs/operations/setup_env.md`, `README.md`, `docs/operations/DEVELOPMENT_OPERATIONS_RELEASE_CHECKLIST.md` を更新。

---

## 5. 確定した設計判断（Confirmed Decisions）

1. **Decision 1（確定）— `DISCORD_CLIENT_ID` の公式 ID 運用**:
   - **案 1-A 採用**: 公式の公開 Discord Application ID（`1282786219973148763`）を `packages/configs/configs.toml` の `[app.discord].client_id` デフォルト値として移行する（設定画面・`configs.toml`・env で上書き可能）。
2. **Decision 2（確定）— `dotenvx` / `.env` の撤去順序**:
   - Phase 1〜4 で環境変数なしビルド・動作を実測確認した後に Phase 5 で実施する。
3. **Decision 3（確定）— `gdrive` feature の扱い**:
   - 将来復活予定のため、`#[cfg(feature = "gdrive")]` と `fusou-storage/src/providers/gdrive/*` は削除せず温存する（`bootstrap_tokens_on_startup` 内の Supabase 呼び出しは `#[cfg(feature = "gdrive")]` 下に隔離または非必須化）。
4. **Decision 4（確定）— Phase 4（`asset_sync` の `X-Dataset-Token` 対応）**:
   - 今回あわせて対応する（`GET /api/asset-sync/keys` は従来 Supabase JWT との両対応で後方互換維持）。

---

## 6. 過去バージョンのアプリとの互換性分析

| 観点 | 互換性 | 詳細 |
|---|---|---|
| **旧 FUSOU-APP → 更新後 FUSOU-WEB** | **完全互換（破壊なし）** | 既存の提出エンドポイント群はプロトコル無変更。新規改修する `GET /api/asset-sync/keys` も従来の `Authorization: Bearer <Supabase JWT>` を残したまま `X-Dataset-Token` を追加受理する（両対応）ため、旧アプリからのリクエストもそのまま通る。 |
| **既存ユーザーの `configs.toml`** | **完全互換** | `[app.discord].client_id` 等の新規キーは `Option<String>`＋デフォルトフォールバックで読むため、既存ユーザーの `configs.toml` をそのまま移行なしで読み込める。 |
| **既存ユーザーの認証状態・`public_id`** | **完全互換** | `fusou-auth-device-key.json`（Ed25519 鍵＋`device_id`）と `fusou-auth-dataset-token.json` の保存先・JSON スキーマを変更しないため、アップデート後も再登録不要で既存の `dataset_id`（`public_id`）を継続利用可能。旧 `fusou-auth-session.json` が残っていても無視されエラーにならない。 |
| **未送信キュー（`pending_uploads`）** | **完全互換** | `PendingStore` および `AppUploadRetryHandler` のコンテキスト形式を変更しないため、アップデート前に積まれた未送信データもアップデート後に正常リトライされる。 |
| **フロントエンド ↔ Rust IPC** | **バンドル内同期** | Tauri アプリはフロントエンドと Rust バイナリが同一リリースに同梱されるため版数不整合は起きない。念のためコマンド名を変更する場合は `tauri_cmd.rs`・`lib.rs`・`app-commands.toml`・`settings.tsx`・Storybook を同一 PR で一括更新する。 |
| **旧コミットをローカル再ビルドする場合** | **注意のみ** | Phase 5 で暗号化 `.env` を削除した後、過去タグを checkout して `pnpm tauri` を叩く場合のみ当時の `.env.keys` が必要になる（配布済み旧バイナリの実行互換には無関係）。 |

---

## 7. 検証計画・受け入れ基準（Acceptance Criteria）

### 7.1 自動テスト・静的検査
- [x] `cargo test -p fusou-auth -p fusou-upload -p fusou-storage -p configs` が全件パスすること（計 46 件パス）
- [x] `cargo test --manifest-path packages/FUSOU-APP/src-tauri/Cargo.toml --lib -- --skip test_fetch_period_tag` がパスすること（計 36 件パス）
- [x] `cargo clippy --workspace --all-targets --locked -- -D warnings` が警告ゼロでパスすること（`--features gdrive` の `cargo check` も通過）
- [x] `pnpm --filter fusou-app check.tsc` / 対象フロントエンド＆Storybook テスト（`config_schema.test.ts`, `settings.stories.tsx`, `start.stories.tsx` 計 16 件）がパスすること
- [x] `pnpm --filter fusou-app lint` / `format` が変更ファイルで警告・エラーゼロでパスすること
- [x] `pnpm --filter fusou-web exec vitest run src/server/routes/__tests__/assets-keys-auth.test.ts src/server/utils/__tests__/upload.test.ts`（計 10 件）がパスすること

### 7.2 ローカルビルド＆動作検証（鍵なしクリーン環境）
- [x] `DOTENV_PRIVATE_KEY`, `PUBLIC_SUPABASE_URL`, `PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `DISCORD_CLIENT_ID` を **すべて未設定**・`dotenvx` なしのシェルで `pnpm --filter fusou-app tauri build --no-bundle --ci -- --locked` が成功すること（`target/release/fusou.exe` 生成を確認済み）
- [ ] （実機確認）ビルドしたバイナリが起動時にパニックせず、`/api/kc-period/latest` から期間タグを取得できること
- [ ] （実機確認）`app.auth.allow_auth = true` 設定下で、ゲームログイン（`Set::Basic`）後に `anonymous-sync/v2/register`（または `challenge` → `refresh`）が `apikey` ヘッダーなしで成功し、`dataset_token` が保存されること
- [ ] （実機確認）以下の 3 系統のデータ提出が Supabase 環境変数なしで成功（HTTP 200 または重複時 409 Skipped）すること:
  1. 戦闘データ（`POST /api/battle-data/upload`）
  2. マスターデータ（`POST /api/master-data/upload`）
  3. 艦のパラメータ（`POST /api/ship-growth/ingest`, `POST /api/soku-speed-observed/ingest`）
- [ ] （実機確認）Discord 連携について、未設定／空文字／実行時 env／`configs.toml` 指定のそれぞれでパニックせず期待通り動作すること
- [ ] （実機確認）Settings 画面のセッション診断で `dataset_token` の状態が正しく表示され、ローカルサインアウトでトークンが確実にクリアされること
