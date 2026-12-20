---
title: FUSOU オプトイン型コミュニティ検証データ投稿・集計基盤 実装計画書
description: 本体（Solo Owner）の閉ループ自己検証基盤から安全に切り離し、複数ユーザーからのオプトイン検証ログを改ざん耐性・プライバシー保護・階層バイアス補正・Cloudflareコスト防衛付きで受け入れるための独立実装計画書。
contributors: ["tsukasa-u"]
date: 2026-12-20
slug: implementation-plans/opt-in-community-verification-ingestion-plan
tags: [implementation-plan, verification, opt-in, community, security, anti-poisoning, cloudflare, r2, d1]
---

# 実装計画書: FUSOU オプトイン型コミュニティ検証データ投稿・集計基盤

- **作成日**: 2026-12-20
- **ステータス**: 将来フェーズ向け独立設計書（本体 Solo 検証計画書の Phase 0〜3 完了後に着手）
- **関連・前提計画書**:
  - [FUSOU 閉ループ自己検証シミュレータ 実装計画書・ロードマップ・公開ページ設計書](./closed-loop-self-verification-roadmap-and-public-page-design-2026-12-20.md)
- **準拠ポリシー**:
  - [通信の整合性に関する方針](../contents/policy/communication_integrity_policy.md)
  - [FUSOU データセットライセンス方針](../contents/policy/fusou_dataset_license_policy.md)
  - [プライバシーポリシー](../contents/policy/privacy.md)
  - [利用規約](../contents/policy/terms.md)
  - [検証式の情報源・収集手法および検証倫理方針](../formulas/sources/verification_sources_and_methodology.md)
- **主な対象パッケージ**: `packages/FUSOU-APP`, `packages/configs`, `packages/fusou-verification-core`, `packages/FUSOU-WORKFLOW`, `packages/FUSOU-WEB`

---

## 目次

1. [目的・本体計画書との責務分離・着手条件（Go/No-Go ゲート）](#1-目的本体計画書との責務分離着手条件gono-go-ゲート)
2. [全体アーキテクチャ：Solo レーンと Community レーンの完全隔離](#2-全体アーキテクチャsolo-レーンと-community-レーンの完全隔離)
3. [同意・プライバシー・擬似匿名化・撤回ライフサイクル](#3-同意プライバシー擬似匿名化撤回ライフサイクル)
4. [改ざん・データ汚染・シビル攻撃への5層防衛設計](#4-改ざんデータ汚染シビル攻撃への5層防衛設計)
5. [R2主軸・D1超軽量参照・3層コストサーキットブレーカー設計](#5-r2主軸d1超軽量参照3層コストサーキットブレーカー設計)
6. [公開ページ（`/verification`）への安全な統合 UI 設計](#6-公開ページverificationへの安全な統合-ui-設計)
7. [段階的導入ロードマップ（Phase C0〜C3）と敵対的テスト計画](#7-段階的導入ロードマップphase-c0c3と敵対的テスト計画)

---

## 1. 目的・本体計画書との責務分離・着手条件（Go/No-Go ゲート）

### 1.1 なぜ本計画書を本体から切り離すのか

本体の [閉ループ自己検証シミュレータ実装計画書](./closed-loop-self-verification-roadmap-and-public-page-design-2026-12-20.md) は、**「1人（Solo Owner）で完結・維持費 \$0〜\$5/月・画面情報のみで継続可能」** という設計目標のもと、外部ユーザーからの入力を一切前提とせずに全 54 カードの検証と公開ポータルを完成させる計画である。

一方、第三者ユーザーからの **オプトイン検証データ投稿（Community Opt-In Ingestion）** を解放すると、Solo 運用には存在しなかった以下の質的に異なる課題が一挙に発生する。

1. **決定論的反証の脆弱性**: 装甲乱数ノギスや端数切捨て位置の即時反証は「1件のサポート外ダメージで仮説を棄却する」ため、悪意またはバグによる **たった1件の汚染レコード** で真の数式が破壊されるリスクがある。
2. **シビル攻撃・ヘビーユーザー偏り**: 複数デバイス偽装による投票操作や、特定ユーザーの編成・海域への過度な偏りに対する統計的防衛（階層重み付け・隔離昇格）が必要になる。
3. **法的・プライバシー・撤回対応**: 明示的同意 UI、再識別防止、停止・削除要求時の運用手順と規約整合が必要になる。
4. **課金暴走リスク**: 公開エンドポイントへのスパム・大量投稿による Cloudflare R2 / Queue / Workflows / D1 のコスト超過を構造的に遮断するサーキットブレーカーが不可欠になる。

このため、オプトイン投稿機能は本体計画書から完全に切り離し、以下の Go/No-Go ゲートをすべて満たした段階で独立したプロジェクトとして段階導入する。

### 1.2 着手前 Go/No-Go ゲート

- [ ] 本体計画書の **Phase 0〜3（Solo 完結パイプライン・R2/D1 分離・公開ポータル・E-detector 監視）** が最低 1 メンテナンス周期（`period_tag` 跨ぎ）以上安定稼働していること。
- [ ] `FUSOU-APP` の `ScreenProjectionLayer`（敵カットイン露呈ゲート込み）の単体・結合テストが CI でグリーンであること。
- [ ] 既存の `anonymous-sync-v2`（Ed25519 デバイス鍵＋`dataset_token`）と `DATA_LOADER_CACHE_KV` レート制限が本番で安定稼働していること。
- [ ] [privacy.md](../contents/policy/privacy.md)・[terms.md](../contents/policy/terms.md)・[fusou_dataset_license_policy.md](../contents/policy/fusou_dataset_license_policy.md) へ、検証ログのオプトイン提供範囲・ライセンス・撤回ポリシーの追記案が整備されていること。

---

## 2. 全体アーキテクチャ：Solo レーンと Community レーンの完全隔離

本設計の最優先原則は **「Community レーンで不正データ汚染・スパム攻撃・コスト上限到達が発生しても、Solo Owner レーンと公開ページの基準データには 1 ビットも影響させない」** ことである。R2 プレフィックス・API エンドポイント・D1 インデックス・公開 JSON スナップショットを物理的／論理的に完全分離する。

```mermaid
flowchart TD
    subgraph SoloLane["Solo Owner レーン (本体計画書・常時保護)"]
        S1["Owner FUSOU-APP"] --> S2["/api/verification/ingest (Owner専用)"]
        S2 --> S3["R2: verification/parquet/solo/{period}/{card}/*.parquet"]
        S3 --> S4["R2: verification/published/{snapshot}/solo/*.json"]
    end

    subgraph CommunityLane["Community Opt-In レーン (本計画書・隔離運用)"]
        C1["Opt-In FUSOU-APP (明示同意 ON)"] --> C2["/api/verification/community/ingest"]
        C2 --> G1["Gate 1-2: Ed25519署名 + 最小Ver + KVクォータ + サーキットブレーカー"]
        G1 --> G2["Screen-Onlyブラックリスト & 物理整合性 Fail-Closed 検査"]
        G2 --> Q["R2 Quarantine: verification/quarantine/{period}/{cohort_hash}/*.avro"]
        Q --> WF["FUSOU-WORKFLOW (毎時1回・上限固定)"]
        WF --> T["Gate 3: Trust Tiering 昇格審査 & 汚染・外れ値検知"]
        T -- "信頼昇格済のみ" --> CP["R2 Validated: verification/parquet/community/{period}/{card}/*.parquet"]
        CP --> INF["Gate 4-5: Multi-Device反証 + 階層ベイズ(デバイス重み付け)"]
        INF --> CJ["R2: verification/published/{snapshot}/community/*.json"]
        WF --> D1C["D1: コミュニティ軽量索引 (Trust/Parquetポインタのみ)"]
    end

    subgraph PublicWeb["FUSOU-WEB /verification/*"]
        S4 --> UI["公開ページ: デフォルト Solo 基準 / トグルで Community 合算・差分比較"]
        CJ --> UI
    end
```

---

## 3. 同意・プライバシー・擬似匿名化・撤回ライフサイクル

### 3.1 明示的オプトイン UI と設定（`FUSOU-APP` / `configs.toml`）

- **デフォルト OFF の厳守**: `packages/configs/configs.toml` に追加する `[app.verification_community_optin]` は初期値 `enable = false` とし、`[app.auth].allow_auth = true` かつユーザーが専用の同意ダイアログで明示操作した場合のみ有効化する。
- **同意画面で必ず明示する 4 項目**:
  1. **送信される内容（Screen-Only 保証）**: 画面から観測できる戦闘イベント（ダメージ、陣形、自艦構成、画面演出、敵カットイン時に画面表示された装備種別アイコンのみ）に限定され、`api_cond`・`api_eParam`・未表示 `api_eSlot`・`api_cl_list`・提督名・艦隊名・`member_id` は送信されないこと。
  2. **擬似匿名識別子**: 統計的バイアス補正と不正対策のため、デバイス由来の不可逆ハッシュ（`contributor_cohort_hash`）のみを付与すること。
  3. **公開・ライセンス**: 集計結果および匿名化検証データセットが [fusou_dataset_license_policy.md](../contents/policy/fusou_dataset_license_policy.md) に基づき公開されること。
  4. **即時停止と撤回範囲**: いつでも 1 クリックで送信を停止でき、未集計データ・生 Parquet の除外申請が可能であること。
- **同意バージョン管理**: 送信データスキーマや規約を改定した場合は `consent_version` をインクリメントし、旧バージョン同意のままの自動送信を停止して再同意を求める。

### 3.2 再識別防止（擬似匿名化とタイムスタンプ粗視化）

既存の `packages/FUSOU-WEB/src/server/routes/anonymous-sync-v2.ts` で発行される Ed25519 署名付き `dataset_token` を認証に用いるが、検証ログ本体には `dataset_id` をそのまま記録せず、サーバー側で **検証専用シークレットペッパー＋`period_tag` 単位（または長期匿名コホート単位）の HMAC-SHA256** で変換した `contributor_cohort_hash` のみを Parquet へ書き出す。

- **時刻の粗視化**: 個人のプレイ時間帯・行動パターンからの再識別を防ぐため、公開・集計用 Parquet に残す時刻は `occurred_at_hour_bucket`（1時間または日単位丸め）とし、ミリ秒単位の `occurred_at_unix_ms` はローカル `ScreenOnlyCondTracker` 内での計算完了後に破棄する。
- **艦娘個体IDの除去**: 艦インスタンスID（`api_id`）や編成プリセット名は一切含めず、マスターID・Lv・運・表示ステータス・装備構成のみを保持する。

### 3.3 撤回・削除（Opt-Out & Erasure）ライフサイクル

| 段階 | ユーザー操作 | システム側の処理 | 反映タイミング |
| :--- | :--- | :--- | :--- |
| **送信停止（Opt-Out）** | `FUSOU-APP` 設定トグル OFF | ローカル送信キューを即時停止・未送信ローカルバッチ破棄 | 即時（0秒） |
| **過去投稿の生データ削除申請** | `/dashboard` または `FUSOU-APP` から `POST /api/verification/community/erasure-request`（Ed25519 署名検証） | 対象 `contributor_cohort_hash` を D1 `community_erasure_queue` に登録 → 次回定期コンパクションで R2 Quarantine および対象 Parquet から該当行を除外・再書出 | 最大 24〜72 時間以内 |
| **集計済み公開統計量** | — | すでに統計量（事後分布・信頼列・公開レポート）へ不可逆統合済みのスナップショットは次回定期再集計時に自然な再計算で反映（履歴アーカイブは規約に基づき非遡及） | 規約で事前明示 |

---

## 4. 改ざん・データ汚染・シビル攻撃への5層防衛設計

複数ユーザー投稿における最大の技術的難関である「データ汚染（故意・バグ）」と「統計的偏り」に対し、以下の 5 層防衛を直列に配置する。

### Layer 1: 認証・クライアント完全性・`period_tag` 強制

- **デバイス認証**: 既存 `anonymous-sync/v2` の `dataset_token`（JWT）＋ リクエストボディ SHA-256 に対する Ed25519 デバイス署名を検証する。
- **クライアント最小バージョン強制**: バグ修正前や旧射影ロジックの `FUSOU-APP` からの投稿を `426 Upgrade Required` で拒否する（`X-Fusou-App-Version` + ビルドスキーマハッシュ検証）。
- **メンテナンス境界（`period_tag`）照合**: 現在の公式最新 `period_tag`（`/api/kc-period/latest` と整合）と一致しない遅延送信ログは最新メンテ集計へ混ぜず、該当過去 `period_tag` パーティションまたは破棄へ隔離する。

### Layer 2: Screen-Only ブラックリスト検査＆物理整合性バリデーション（Edge Fail-Closed）

`/api/verification/community/ingest` 入口で全バッチを走査し、1 件でも違反があれば **バッチ全体を `400 Bad Request` で即拒否** し、送信デバイスの異常スコアを加算する。

1. **禁止キー走査（Fail-Closed）**: `api_cond`, `api_eParam`, `api_eSlot`, `api_cl_list`, `api_f_lostcount`, `api_e_lostcount`, `internal_proficiency_exp` が JSON/Avro スキーマに1バイトでも含まれていれば即拒否。
2. **敵カットイン露呈整合性**: `enemy_cutin_observed == false` なのに `enemy_cutin_revealed_equip_categories` が非空の場合は不正レコードとして拒否。
3. **物理・マスター整合性**: マップ/マスID の実在、艦種と装備カテゴリの搭載可否、Lv（1–185）・改修値（0–10）・熟練度（0–7）の範囲、および「1分間に物理的に不可能な出撃回数（例：100戦闘/分）」の機械的スパム検知。

### Layer 3: Quarantine（隔離ステージング）＆ Trust Tiering（信頼段階昇格）

新規デバイスや初回投稿をそのまま本番集計へ入れると、シビル攻撃（偽デバイス大量生成による一斉汚染）を防げない。そこで以下の 3 段階トラスティアを導入する。

| Trust Tier | 条件 | データの扱い |
| :--- | :--- | :--- |
| **`tier0_quarantine`**（初期隔離） | 初回登録〜審査中デバイス | R2 `verification/quarantine/` のみに保存。**公開コミュニティ集計には一切合算しない**。基準カード（`A-01`, `C-05`, `F-01` 等の確定済み定規）との整合性スコアをバックグラウンド採点する。 |
| **`tier1_probation`**（観察昇格） | 累計 3 日以上・30 戦闘以上・Layer 2 違反 0 件・基準カードとの整合率 $\ge 98\%$ | 確率系カード（B/C/D系）の階層ベイズ集計に **低重み（減衰係数）** で試験参加。決定論的ノギス/AST 反証にはまだ参加不可。 |
| **`tier2_trusted`**（信頼貢献者） | 累計 14 日以上・150 戦闘以上・複数 `period_tag` での安定整合・異常検知 0 件 | 全コミュニティ集計へ正規参加。決定論的反証の独立コンセンサス票（1デバイス1票）を付与。 |
| **`revoked_poisoned`**（自動隔離） | 意図的改ざん・連続違反・基準カードに対する統計的逸脱（$p < 10^{-5}$）を検知 | 即座に投稿受付を遮断し、当該 `contributor_cohort_hash` の過去 Parquet をコミュニティ集計から自動除外（再コンパクション）。 |

### Layer 4: 決定論的ノギス・AST 即時反証の汚染耐性アルゴリズム

Solo 運用では `P(D = d | M) = 0`（禁止整数ヒット 1 件）で対立仮説を即時反証できるが、複数ユーザー環境では **「悪意ある1件」や「クライアント時刻ズレによる1件の残弾誤認」で真のモデルが誤棄却される** 危険がある。コミュニティ推論エンジン（`fusou-verification-core::community`）では以下の 2 重防御を必須化する。

1. **Multi-Device Consensus Falsification（複数独立デバイス合意反証）**:
   - 対立モデル $M$ のサポート外（禁止整数）を理由とする即時反証は、**「$K \ge 3$ の独立した `tier2_trusted` デバイス、かつ異なる出撃セッションで同一パターンの禁止整数が観測された場合」** にのみ確定とする。
   - 単一デバイスのみから発生したサポート外観測は「モデル反証」ではなく **「デバイス異常候補（Quarantine 再審査トリガ）」** として処理する。
2. **$\epsilon$-Contamination ロバスト尤度（汚染混合モデル）**:
   - コミュニティ集計時の離散尤度評価では、微小な汚染率 $\epsilon$（例：$\epsilon = 10^{-3}$）の一様ノイズを混合したロバスト尤度を用いる：
     $$P_{\text{robust}}(D = d \mid M, x) = (1 - \epsilon)\,P_M(D = d \mid x) + \epsilon\,U(d)$$
   - これにより、数件の偶発的ノイズで対数尤度が $-\infty$ に崩壊することを防ぎつつ、真の系統的ズレ（多数デバイスで継続発生）に対しては Bayes Factor が確実に反応する。

### Layer 5: 階層ベイズによるデバイス間バイアス補正と重複排除

- **デバイス単位ランダム効果付き完全階層ベイズ**:
  確率系カード（B系・C系・D系）のコミュニティ合算では、単純プーリング（$\sum y_u / \sum n_u$）を行わず、各貢献デバイス $u$ の成功確率 $\theta_u \sim \text{Beta}(\mu\kappa, (1-\mu)\kappa)$ を置いた **階層ベイズモデル** で母集団平均 $\mu$ とデバイス間異質性（$\tau = 1/\sqrt{\kappa}$）を同時推定する。
  - **効果**: 1人のヘビーユーザーが全体の 80% の試行を投稿しても、そのユーザーの寄与はデバイス単位の分散を通じて自然に縮小（Shrinkage）され、少数派ユーザーの偏った環境による歪みを防げる。
- **冪等重複排除**: `(contributor_cohort_hash, event_uuid)` およびバッチの `payload_hash` でリトライによる二重計上を完全排除する。

---

## 5. R2主軸・D1超軽量参照・3層コストサーキットブレーカー設計

本体計画書と同様に **「全データ本体は R2、D1 は超軽量な参照・信頼索引のみ」** の原則を貫徹し、さらに外部からの大量投稿・スパム攻撃でも Cloudflare 課金が絶対暴走しない **3層サーキットブレーカー** を組み込む。

### 5.1 ストレージ配置（R2 vs D1）

| 層 | 保存先 | 格納オブジェクト / テーブル | コスト防衛上のポイント |
| :--- | :--- | :--- | :--- |
| **データ本体** | **Cloudflare R2** | ① `verification/quarantine/{period}/{cohort_hash}/*.avro`（TTL 14日で自動削除ライフサイクル設定）<br>② `verification/parquet/community/{period}/{card_id}/part-*.parquet`（信頼昇格済データ）<br>③ `verification/published/{snapshot}/community/cards/{card_id}.json`（コミュニティ合算・差分比較JSON） | R2 ライフサイクルルールで Quarantine 期限切れゴミを自動削除。公開閲覧は Edge Cache → R2 直配信（Egress \$0） |
| **超軽量参照索引** | **Cloudflare D1**<br>（`VERIFICATION_INDEX_DB` 拡張または専用 `COMMUNITY_VERIFICATION_INDEX_DB`） | ① `community_contributor_trust`（`cohort_hash`, `trust_tier`, `valid_battles`, `violation_count`, `consent_version`, `updated_at` のみ）<br>② `community_parquet_index`（`object_key`, `card_id`, `period_tag`, `unique_devices`, `row_count`, `sha256`）<br>③ `community_erasure_queue`（削除申請キュー：`cohort_hash`, `requested_at`, `completed_at`） | 生ログ・バッチJSON・事後分布配列は **1バイトも D1 に書かない**。毎時1回のコンパクション時に更新されるのは数十〜数百行のみ |
| **レート制限＆予算監視** | **Cloudflare KV**<br>（既存 `DATA_LOADER_CACHE_KV` または専用 KV） | ① デバイス日次カウンタ（TTL 24h）<br>② グローバル日次／月次バジェットカウンタ（PUT回数・総バイト数）<br>③ サーキットブレーカー状態フラグ（`CLOSED` / `OPEN_BUDGET` / `OPEN_EMERGENCY`） | Worker 入口でミリ秒単位に遮断できるため、スパムが R2/Queue/D1 へ到達しない |

### 5.2 D1 追加マイグレーション DDL（超軽量 3 テーブルのみ）

```sql
-- 1. コミュニティ貢献デバイスの Trust Tier 索引（擬似匿名ハッシュのみ保持）
CREATE TABLE IF NOT EXISTS community_contributor_trust (
    cohort_hash TEXT PRIMARY KEY,
    trust_tier TEXT NOT NULL DEFAULT 'tier0_quarantine', -- tier0_quarantine | tier1_probation | tier2_trusted | revoked_poisoned
    consent_version TEXT NOT NULL,
    valid_battle_count INTEGER NOT NULL DEFAULT 0,
    violation_count INTEGER NOT NULL DEFAULT 0,
    baseline_consistency REAL,                           -- 基準カード整合率 (0.0..1.0)
    first_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
    last_seen_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 2. コミュニティ Validated Parquet 参照インデックス
CREATE TABLE IF NOT EXISTS community_parquet_index (
    object_key TEXT PRIMARY KEY,
    card_id TEXT NOT NULL,
    period_tag TEXT NOT NULL,
    unique_contributors INTEGER NOT NULL,
    row_count INTEGER NOT NULL,
    byte_size INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 3. 削除（Erasure）申請キュー
CREATE TABLE IF NOT EXISTS community_erasure_queue (
    cohort_hash TEXT PRIMARY KEY,
    requested_at TEXT NOT NULL DEFAULT (datetime('now')),
    completed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_cct_tier ON community_contributor_trust(trust_tier);
CREATE INDEX IF NOT EXISTS idx_cpi_card_period ON community_parquet_index(card_id, period_tag);
CREATE INDEX IF NOT EXISTS idx_ceq_pending ON community_erasure_queue(completed_at);
```

### 5.3 3層コストサーキットブレーカー仕様

| 防衛層 | 制限対象 | デフォルト上限値（環境変数で調整可能） | 超過時の挙動 |
| :--- | :--- | :--- | :--- |
| **第1層：リクエストサイズ上限** | 1バッチあたりペイロード | 最大 **256 KB**（既存 `readRequestBodyWithinLimit` でストリーム強制遮断）、10〜50出撃/バッチ | `413 Payload Too Large` 即返却（R2/D1 非接触） |
| **第2層：デバイス日次クォータ** | 1 `cohort_hash` / 日 | 最大 **50 バッチ/日**（500出撃相当）、バースト 5 リクエスト/10分 | `429 Too Many Requests` + `Retry-After` |
| **第3層：グローバル月額予算ガード** | コミュニティ全体 / 月 | 月間 R2 Class A（PUT）上限 **200,000 回**・月間取込容量 **20 GB**（想定月額 **\$5.00〜\$10.00 上限**） | 80% で管理アラート、**100% で `/api/verification/community/ingest` を自動停止（`503`）**。なお **Solo Owner レーンと公開ページの閲覧は一切停止しない** |

---

## 6. 公開ページ（`/verification`）への安全な統合 UI 設計

本機能が稼働した際、既存の公開ページ（`/verification`, `/verification/cards/[cardId]`）へ以下を非破壊で追加する。

1. **データソース切替トグル（ページ上部ツールバー）**:
   - **`Solo Owner（基準・デフォルト）`**: 管理人自身の完全管理環境下での検証結果。常に基準表示とする。
   - **`Solo + Community（オプトイン合算）`**: `tier2_trusted`（および確率系は `tier1_probation` 低重み）を含めた階層ベイズ合算値。
   - **`差分比較モード`**: Solo と Community の推定値・信頼列を重ね描きし、**両者に有意差（環境差・編成バイアス・仕様変化の兆候）があるカードを自動ハイライト**する。
2. **コミュニティ透明性メトリクス表示（カード詳細ページ）**:
   - 貢献ユニークデバイス数（例：`18 devices` — 5 デバイス未満の層は再識別防止のため「`<5 devices`」と丸めて表示）。
   - デバイス間異質性指標 $\tau$（階層ベイズ推定のばらつき。大きい場合は「環境・編成依存の可能性あり」と注意喚起）。
   - Quarantine 棄却率・コンセンサス反証デバイス数（`3/3 independent devices` 等）。
3. **オプトイン参加状況＆撤回管理パネル（`/dashboard` 配下）**:
   - 自分のデバイスの Trust Tier、送信済み件数、同意バージョン表示、ワンクリック送信停止、および過去生データ削除申請ボタンを提供。

---

## 7. 段階的導入ロードマップ（Phase C0〜C3）と敵対的テスト計画

本体計画書の Phase 0〜3 が安定稼働した **後** に、以下の 4 フェーズ（計 8 週間）で安全にロールアウトする。

```mermaid
flowchart LR
    C0["Phase C0 (W1-W2): 規約・同意UI・隔離R2/D1・3層ブレーカー"] --> C1["Phase C1 (W3-W4): クローズドβ (5-10名) シャドー集計 & 汚染テスト"]
    C1 --> C2["Phase C2 (W5-W6): 一般オプトイン開放 & 公開ページ比較タブ"]
    C2 --> C3["Phase C3 (W7-W8): 自動Trust昇格・削除キュー・定常予算運用"]
```

| フェーズ | 期間 | 主な実装・検証タスク | 完了条件（DoD） |
| :--- | :---: | :--- | :--- |
| **Phase C0**<br>基盤＆防衛線 | W1–W2 | ・`privacy.md` / `terms.md` / `fusou_dataset_license_policy.md` 改訂<br>・`FUSOU-APP` 明示的オプトイン同意 UI・`configs.toml` 設定追加<br>・`/api/verification/community/ingest`（Layer 1–2 Fail-Closed 検査 + 3層サーキットブレーカー）<br>・R2 Quarantine ライフサイクル＆D1 超軽量 3 テーブル実装 | 敵対的単体テスト（隠しAPIキー混入、サイズ超過、クォータ超過、予算ブレーカー発火）が 100% 合格 |
| **Phase C1**<br>クローズドβ・シャドー運用 | W3–W4 | ・信頼テスター 5〜10 名限定でオプトイン有効化<br>・本番公開せず **シャドー集計** を実施し、Solo 基準値との整合・Trust 昇格ロジック・R2/D1 実測コストを検証<br>・模擬データ汚染（偽ダメージ 1% / 5% 注入、シビル 50 デバイス模擬）に対する Multi-Device 反証＆$\epsilon$-contamination の耐性を実測確認 | 模擬汚染注入下でも真の数式の誤棄却 0 件、Cloudflare 実測コストが予算上限の 10% 以内 |
| **Phase C2**<br>一般オプトイン開放 | W5–W6 | ・一般ユーザー向けオプトイン設定を解放（デフォルト OFF）<br>・`/verification` に `Solo / Community / 差分比較` トグルと透明性メトリクス（ユニークデバイス数・$\tau$）を公開<br>・`/dashboard` に参加状況＆削除申請 UI を公開 | 公開ページのキャッシュヒット率 95% 以上維持、Solo レーンへの副作用 0 件 |
| **Phase C3**<br>自律保守運用 | W7–W8 | ・`community_erasure_queue` の自動再コンパクション検証<br>・Solo vs Community 乖離アラート（環境差・新仕様の早期検知）の運用定着 | 無人・月額予算上限内で安定稼働し、削除申請が 72 時間以内に自動完了 |

### 必須の敵対的テスト（Adversarial QA Checklist）

1. **単一デバイス偽反証耐性テスト**: 1 台の `tier2_trusted` デバイスから `A-01` に対して禁止ダメージを 100 回送信しても、単独では仮説反証が確定せず `revoked_poisoned` 隔離へ遷移することを確認。
2. **シビル攻撃テスト**: 新規生成した 100 台の偽デバイスから一斉送信しても、全件 `tier0_quarantine` に留まり公開統計値が 0.00% も動かないことを確認。
3. **隠しAPI漏洩 Fail-Closed テスト**: `api_cond` や非カットイン時の `api_eSlot` を混ぜた改変ペイロードが Edge 入口で `400` 即拒否され R2 へ 1 バイトも書き込まれないことを確認。
4. **コストサーキットブレーカー発火テスト**: グローバル上限をテスト用に低く設定し、100% 到達後に Community ingest が `503` 遮断されつつ、Solo ingest と `/verification` 公開ページが正常稼働し続けることを確認。
5. **Erasure（削除申請）完全性テスト**: 削除申請後の定期コンパクションで、対象 `cohort_hash` のレコードが R2 Quarantine および Community Parquet から 0 件になることを確認。
