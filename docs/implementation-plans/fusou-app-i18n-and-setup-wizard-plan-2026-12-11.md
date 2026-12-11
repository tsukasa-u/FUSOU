# FUSOU-APP 多言語化（i18n）＆セットアップウィザード 実装計画書

作成日: 2026-12-11  
対象: `packages/configs`, `packages/FUSOU-APP`（SolidJS フロントエンド / Tauri Rust バックエンド）  
ステータス: **全 Phase（Phase 1〜5）実装・検証完了**

---

## 1. 背景と目的

### 1.1 背景
現在の `FUSOU-APP` には以下のユーザビリティ課題がある。

- **設定の煩雑さ**: `packages/configs/configs.toml` は 80 項目以上の設定を持ち、設定画面を開いても初回ユーザーが「最低限何を設定すべきか」判断しづらい。
- **UI の非日本語化**: 設定画面・起動画面・タブバー・艦隊／戦闘ビューア・システムトレイの大半が英語表記のままとなっており、日本人ユーザーにとって扱いづらい。
- **初期設定と仕様変更時のオンボーディング不足**: 安全のためデフォルトではクラウド送信・ローカル保存がすべて `false` であり、データ提供を希望するユーザーや他 OSS ツールと併用したいユーザーが設定箇所に辿り着きにくい。

### 1.2 目的
1. **UI 全体の日本語／英語対応（i18n）**: 言語設定を `configs.toml` に追加し、フロントエンド全画面・設定項目説明・システムトレイ・デスクトップ通知まで一括で日英対応する。
2. **テンプレート選択 ＆ 対話式セットアップウィザード**: 難しい設定を嫌うユーザー向けに「用途別テンプレート（最短数クリック）」と「ステップバイステップ対話方式」の双方を提供する。
3. **既存設定の尊重と差分提案**: 既に `configs.toml` を持つユーザーに対しては現在設定を読み込んで反映したうえで提案し、変更差分（Before → After）と再起動要否を明示する。
4. **適切な自動表示タイミングと再オープン導線**: 初回インストール時・本ウィザード導入バージョンへの初回更新時・将来の大きな設定変更時に自動表示しつつ、システムトレイ・設定画面・起動画面からいつでも再実行できるようにする。

### 1.3 スコープと規約
- **スコープ内（Phase 1〜5 一括実装）**:
  - `packages/configs` スキーマ更新（`0.5.2 -> 0.5.3` マイグレーション、`[app.language]` 追加）
  - `ROAMING_DIR/flags/setup-wizard-state.json` によるウィザード完了状態の分離管理
  - Tauri バックエンド（起動時判定、ウィザード保存・完了コマンド、システムトレイ再オープン項目・トレイ／通知ローカライズ）
  - 型安全な SolidJS i18n 基盤と全 UI 画面（ウィザード、起動画面、設定、ポリシー、更新、タイトルバー、艦隊／資材／入渠／基地航空隊／アイテム／任務／ログ／艦・装備一覧／戦闘詳細）の日本語・英語化
  - セットアップウィザード UI（テンプレート 4 種＋既存設定ベース＋対話式ステップ）と Storybook / Vitest / Cargo テスト
- **デザイン・用語規約（`packages/FUSOU-APP/DESIGN.md` 準拠）**:
  - 艦を表す日本語表記は必ず **「艦」** を使用し、UI ラベル・説明文・コード・ドキュメントのいずれにも「艦娘」を使用しない。
  - DaisyUI 5 OKLCH トークンおよび非 Tauri（ブラウザ／Storybook）環境での非ブロッキング動作（`isTauri()`, `safeTauriListen`）を遵守する。

---

## 2. ウィザード完了状態（`completed_version`）の保存先に関する調査と設計判断

### 2.1 調査の論点
「ウィザードを完了したバージョン（`completed_version`）を `configs.toml` に保存すると、ユーザーに書き換えられてしまい不適切ではないか？」という懸念について、`FUSOU-APP` の現行設計を調査した。

### 2.2 調査結果

| 観点 | `configs.toml` に保存する案 | `ROAMING_DIR/flags/setup-wizard-state.json` に分離保存する案（採用） |
| :--- | :--- | :--- |
| **ユーザーからの露出・誤編集リスク** | トレイの「Open Configs」や設定画面の「Open configs.toml」からユーザーが直接開いて編集する前提のファイル。手動編集時の削除・型変更（文字列化）・大きな数値への書き換えにより、ウィザードが意図せず再表示されたり、逆に将来の大型変更時に一切出なくなるリスクがある。 | アプリ内部のフラグ用ディレクトリに隔離されており、ユーザーが通常操作で開く設定ファイルと分離されるため誤編集が起きにくい。 |
| **既存コードベースの慣例** | `configs.toml` は宣言的なユーザー設定値のみを保持している。 | `FUSOU-APP` には既に **`ROAMING_DIR/flags/autostart-initialized`**（`src-tauri/src/builder_setup/setup.rs:689-700`）や **`ROAMING_DIR/fusou-auth-attempt.json`**（`src-tauri/src/util.rs:40`）など、内部ライフサイクル状態ファイルを `ROAMING_DIR` 配下へ分離保存する既存パターンが存在する。 |
| **設定共有・バックアップ復元との相性** | 他 PC へ `configs.toml` をコピー・共有したり `.bak` を復元すると、完了状態まで一緒に持ち込まれてしまい「設定内容」と「この環境でオンボーディング済みか」が混ざる。 | 設定値とオンボーディング履歴が独立する。`configs.toml` 削除（設定初期化）時は起動前存在チェックにより初回扱いでウィザードを再表示できる。 |
| **スキーマ網羅性テストとの整合** | `config_cmd.rs` と `config_schema.test.ts` の `zero-exception` テストに専用除外ルールを追加する必要がある。 | `configs.toml` には純粋なユーザー設定キー（`app.language.locale`）のみが追加されるため、**既存の 1:1 網羅性規約を一切歪めずに済む**。 |
| **セキュリティ観点（意図的な書き換え）** | ローカルデスクトップアプリであるため、どのファイルに置いてもローカル権限を持つユーザーによる意図的な書き換え自体は物理的に可能。ただしウィザード表示制御は **UX 補助（オンボーディング）でありアクセス制御ではない**。実際のデータ送信可否は常に `configs.toml` の `app.auth.allow_auth` および各送信フラグが強制するため、完了フラグを書き換えられても権限昇格や意図しないデータ送信は発生しない。 | 同左（セキュリティ境界ではなく UX 状態管理）。誤操作防止・保守性・責任分離の面で明確に優位。 |

### 2.3 確定設計: `ROAMING_DIR/flags/setup-wizard-state.json`

`completed_version` は `configs.toml` には含めず、`packages/FUSOU-APP/src-tauri` 側で以下の内部 JSON ファイルとして管理する。

- **保存パス**: `get_ROAMING_DIR().join("flags").join("setup-wizard-state.json")`
- **JSON スキーマ**:
  ```json
  {
    "completed_version": 1,
    "completed_at": "2026-12-11T00:00:00Z",
    "app_version": "0.8.2"
  }
  ```
- **定数**: `pub const CURRENT_SETUP_WIZARD_VERSION: u32 = 1;`
  - 将来、大規模な設定追加・仕様変更が行われた際はこの定数を `2`, `3`, ... とインクリメントするだけで全既存ユーザーにウィザードを自動再表示できる。
- **耐障害性**:
  - JSON の読み込み失敗・破損時はパニックせず `completed_version = 0` にフォールバックする。
  - 保存時は親ディレクトリ作成のうえ一時ファイル経由で書き込み、書き込み途中のクラッシュによる破損を防ぐ。
- **自動表示判定ロジック（起動時 `setup_configs()` 内）**:

  | 条件 | `should_show` | `trigger_reason` | ユーザー向け案内 |
  | :--- | :---: | :--- | :--- |
  | 起動前に `configs.toml` が存在しなかった（新規インストール／設定削除） | `true` | `"first_install"` | 初回セットアップ案内 |
  | `configs.toml` は既存だが `setup-wizard-state.json` が未作成（`completed_version == 0`） | `true` | `"wizard_introduced"` | 既存設定の引き継ぎ案内 |
  | `0 < completed_version < CURRENT_SETUP_WIZARD_VERSION` | `true` | `"major_update"` | 大型変更に伴う再確認案内（新項目ハイライト） |
  | `completed_version >= CURRENT_SETUP_WIZARD_VERSION` | `false` | `"completed"` | 自動表示しない |

---

## 3. アーキテクチャ全体像

```mermaid
flowchart TD
    A["アプリ起動 setup_configs()"] --> B["configs.toml 事前存在確認 & マイグレーション (0.5.2 -> 0.5.3)"]
    B --> C["flags/setup-wizard-state.json 読み込み"]
    C --> D{"should_show ?"}
    D -- "Yes (初回 / 導入版 / 大型変更)" --> E["SetupWizardState に起動コンテキスト保持"]
    D -- "No (完了済み)" --> F["通常起動 (自動表示なし)"]
    E --> G["メイン WebView 初期化時に SetupWizardHost が get_setup_wizard_status() を取得"]
    T["システムトレイ / 設定画面 / 起動画面 の手動トリガー"] -->|"APP_EVENTS.OpenSetupWizard / コールバック"| H["SetupWizardModal を開く"]
    G --> H
    H --> S1["Step 1: 言語設定 (auto/ja/en) & テーマ (即時反映)"]
    S1 --> S2["Step 2: テンプレート選択 or 対話式カスタム (既存設定サマリー表示)"]
    S2 -- "テンプレートで確定へ" --> S6["Step 6: 変更差分プレビュー (Before -> After) & 保存"]
    S2 -- "対話式で設定" --> S3["Step 3: データ提出同意 & 提出データ / ローカル保存"]
    S3 --> S4["Step 4: COND値など拡張情報表示 & ウィンドウモード"]
    S4 --> S5["Step 5: 他OSS併用の上流プロキシ設定（ポート固定）"]
    S5 --> S6
    S6 --> Save["complete_setup_wizard(updates, mark_completed=true)"]
    Save --> R{"要再起動キーの変更あり?"}
    R -- "Yes" --> Restart["完了ビュー: 今すぐ再起動 / 後で再起動"]
    R -- "No" --> Close["ウィザードを閉じる"]
```

---

## 4. 詳細設計

### 4.1 `packages/configs` スキーマ拡張とマイグレーション

- [packages/configs/Cargo.toml](file:///c:/Users/ogu-h/Documents/Github/FUSOU/packages/configs/Cargo.toml): `version = "0.5.3"` へ更新。
- [packages/configs/configs.toml](file:///c:/Users/ogu-h/Documents/Github/FUSOU/packages/configs/configs.toml) および [packages/FUSOU-APP/src-tauri/roaming/user/configs.toml](file:///c:/Users/ogu-h/Documents/Github/FUSOU/packages/FUSOU-APP/src-tauri/roaming/user/configs.toml):
  ```toml
  version = "0.5.3"

      [app.language]
      # Application display language: "auto" (follow OS locale), "ja", or "en"
      locale = "auto"
  ```
- 新規マイグレーション `packages/configs/src/migrations/v0_5_2_to_0_5_3.rs`:
  - `MIGRATIONS`（[migrations/mod.rs](file:///c:/Users/ogu-h/Documents/Github/FUSOU/packages/configs/src/migrations/mod.rs)）へ `0.5.2 -> 0.5.3` を登録。既存設定をすべて保持しつつ、未定義の `[app.language].locale = "auto"` をデフォルトマージで補完する。
- [packages/configs/src/configs.rs](file:///c:/Users/ogu-h/Documents/Github/FUSOU/packages/configs/src/configs.rs):
  - `ConfigsAppLanguage { locale: Option<String> }`（`#[serde(default)]`）を追加し、`ConfigsApp` に `pub language: ConfigsAppLanguage` を追加。
  - `get_locale(&self) -> String` は `"ja"` / `"en"` / `"auto"` に正規化（未知値は `"auto"`）。

### 4.2 Tauri バックエンド設計

#### 新規モジュール: `packages/FUSOU-APP/src-tauri/src/setup_wizard.rs`
- `CURRENT_SETUP_WIZARD_VERSION: u32 = 1`
- `SetupWizardPersistedState { completed_version: u32, completed_at: Option<String>, app_version: Option<String> }`
- `SetupWizardStatus { should_show: bool, completed_version: u32, current_version: u32, trigger_reason: String, has_existing_config: bool }`
- `SetupWizardState`（`Mutex<SetupWizardStatus>` を Tauri Managed State として登録）
- 永続化ユーティリティ: `load_persisted_state()`, `save_persisted_state()`, `evaluate_launch_status(config_existed_before_startup: bool)`

#### 追加 Tauri コマンド（[config_cmd.rs](file:///c:/Users/ogu-h/Documents/Github/FUSOU/packages/FUSOU-APP/src-tauri/src/cmd/config_cmd.rs) / [tauri_cmd.rs](file:///c:/Users/ogu-h/Documents/Github/FUSOU/packages/FUSOU-APP/src-tauri/src/cmd/tauri_cmd.rs) / [lib.rs](file:///c:/Users/ogu-h/Documents/Github/FUSOU/packages/FUSOU-APP/src-tauri/src/lib.rs)）
1. `EDITABLE_CONFIG_SPECS` へ `ConfigKeySpec { key: "app.language.locale", requires_restart: false }` を追加し、`"auto" | "ja" | "en"` バリデーションを実装。
2. `get_app_locale() -> String`: 起動時の高速ロケール初期化用。
3. `get_setup_wizard_status() -> SetupWizardStatus`: 自動起動判定およびコンテキスト取得用。
4. `complete_setup_wizard(updates: BTreeMap<String, ConfigPatchValue>, mark_completed: bool) -> SaveAppConfigsResponse`:
   - 既存 `validate_config_entry` + `configs::update_user_config_values` で変更キーのみ保存（`dock_position` 等変更時のレイアウト反映も共通化）。
   - `mark_completed == true` の場合、`flags/setup-wizard-state.json` に `CURRENT_SETUP_WIZARD_VERSION` を保存し、メモリ上の `SetupWizardState.should_show = false` に更新。

#### システムトレイ＆イベント連携（[setup.rs](file:///c:/Users/ogu-h/Documents/Github/FUSOU/packages/FUSOU-APP/src-tauri/src/builder_setup/setup.rs) / [app_events.json](file:///c:/Users/ogu-h/Documents/Github/FUSOU/packages/FUSOU-APP/src/utility/app_events.json)）
- `app_events.json` に `"OpenSetupWizard": "open-setup-wizard"` を追加。
- トレイメインメニュー（`open-launch-page` 直下）に **`open-setup-wizard`（「セットアップウィザードを開く」/「Open Setup Wizard」）** を追加。
  - クリック時は `window::host::show_primary_window(tray.app_handle())` でメインウィンドウを前面表示したうえで、`emit_to("main", crate::events::OPEN_SETUP_WIZARD, ())` を送信する。
- トレイメニュー・デスクトップ通知のローカライズ（`src-tauri/src/i18n.rs`）：
  - `app.language.locale`（`"auto"` の場合は OS ロケール取得。Windows は `GetUserDefaultLocaleName` / Linux は `LC_ALL` / `LANG` 等、フォールバックは `"en"`）を解決し、トレイメニュー項目および `notify::show` 呼び出し文言を日本語／英語に切り替える。
  - 設定変更で `app.language.locale` が保存された際、可能であればトレイメニュー項目のテキストも動的に更新する（または起動時反映）。

---

### 4.3 多言語化（i18n）基盤設計（フロントエンド）

#### ディレクトリ構成
```text
packages/FUSOU-APP/src/utility/i18n/
├── types.ts          # LocaleSetting ("auto" | "ja" | "en"), ResolvedLocale ("ja" | "en"), TranslationKey
├── index.ts          # createSignal / setAppLocale / applyAppLocale / useI18n / t() / localStorage 同期
├── locales/
│   ├── en.ts         # 英語辞書（マスターキー定義）
│   └── ja.ts         # 日本語辞書（Record<TranslationKey, string> で全キー一致を型強制）
└── i18n.test.ts      # ロケール解決・パラメータ補間・en/ja キー完全一致テスト
```

#### 設計仕様
- **即時反映・マルチ WebView 同期**:
  - `APP_LOCALE_STORAGE_KEY = "fusou-app-locale"` を使い、[main.tsx](file:///c:/Users/ogu-h/Documents/Github/FUSOU/packages/FUSOU-APP/src/main.tsx) と [chrome-main.tsx](file:///c:/Users/ogu-h/Documents/Github/FUSOU/packages/FUSOU-APP/src/chrome-main.tsx) で `localStorage` ＋ `storage` イベント同期（`theme.ts` と同じ確立済みパターン）。
  - 言語切替時に `document.documentElement.lang` を `"ja"` / `"en"` へ即時反映。
  - `"auto"` 時は `navigator.languages` / `navigator.language` が `ja` 系なら `"ja"`、それ以外は `"en"` へ解決。
- **`config_schema.ts` の多言語化**:
  - 全 80+ フィールドの `label` / `description` / `options` / `placeholder`、全セクションタイトル・説明、`DATA_SENDER_SPECS`、バリデーションエラー文言、再起動モーダルのキー表示ラベルをロケール連動化。
- **一括翻訳対象（全画面・全コンポーネント）**:
  - ウィザード一式 (`components/settings/wizard/*`)
  - 起動・メイン・更新・ポリシー・404 (`pages/start.tsx`, `pages/app.tsx`, `pages/update.tsx`, `pages/not_found.tsx`, `components/policy/policy_panel.tsx`)
  - 設定・アップロード・ログ・タイトルバー (`components/settings/*`, `components/logger/log-viewer.tsx`, `components/ui/titlebar.tsx`)
  - ゲーム情報ビューア一式 (`materials`, `deck_port`, `ndock`, `airbase`, `items`, `quests`, `specification_table`, `battles/**`, `components/ui/components/**`)

---

### 4.4 セットアップウィザード UI/UX 設計

#### 配置方針（どこからでも開ける共通ホスト）
- `src/components/settings/wizard/SetupWizardHost.tsx` を `main.tsx` のルートシェル（`<Router root={...}>` 内）に配置する。
- これにより：
  1. 起動直後（`/`）の自動表示（`get_setup_wizard_status().should_show == true`）
  2. システムトレイの「セットアップウィザードを開く」（`APP_EVENTS.OpenSetupWizard`）— `/` でも `/app` でも即座にモーダル起動
  3. 起動画面（`start.tsx`）および設定画面（`settings.tsx`）からの手動ボタン起動（共通イベント／ストア関数 `openSetupWizard()`）
  を単一の仕組みで一貫して処理できる。
- ウィザード保存完了時にはカスタムイベント／コールバックで `ConfigEditorComponent` や `ui_config` / `theme` / `i18n` ストアへ即時反映を通知する。

#### ディレクトリ構成
```text
packages/FUSOU-APP/src/components/settings/wizard/
├── wizard_presets.ts        # テンプレート4種、管理キー一覧、既存設定との適合判定・差分計算
├── wizard_presets.test.ts   # テンプレート適用・既存設定保持・非対象キー保護・差分計算テスト
├── SetupWizardHost.tsx      # 自動起動判定・トレイイベント購読・手動オープン状態管理
├── SetupWizardModal.tsx     # ウィザード本体（ステッパー・保存・再起動案内）
└── steps/
    ├── StepLanguage.tsx     # Step 1: 言語設定 (auto/ja/en) & テーマ（即時プレビュー）
    ├── StepModeSelect.tsx   # Step 2: テンプレート選択 or 対話式カスタム（既存設定サマリー表示）
    ├── StepDataConsent.tsx  # Step 3: データ提出同意 & クラウド提出／ローカル保存の選択
    ├── StepDisplay.tsx      # Step 4: COND値など拡張情報表示 & ウィンドウモード
    ├── StepProxy.tsx        # Step 5: 他OSS利用時のプロキシ設定固定（上流プロキシ説明付き）
    └── StepReview.tsx       # Step 6: 変更差分プレビュー & 適用確認
```

#### ウィザード管理キー（`WIZARD_MANAGED_KEYS`）
以下のキーのみを操作対象とし、対象外の設定（Discord、フォント、カスタム URL、UI タブ細目など）は一切上書きしない。

- 言語・外観: `app.language.locale`, `app.theme.theme`
- データ提出同意・クラウド送信: `app.auth.allow_auth`, `app.database.allow_data_to_shared_cloud`, `app.asset_sync.asset_upload_enable`, `app.quest_tree_sender.enable`, `app.ship_growth_sender.enable`, `app.soku_speed_sender.enable`, `app.remodel_sender.enable`
- ローカル保存: `app.database.allow_data_to_local`, `app.quest_tree_sender.allow_data_to_local`, `app.ship_growth_sender.allow_data_to_local`, `app.soku_speed_sender.allow_data_to_local`, `app.remodel_sender.allow_data_to_local`, （任意折りたたみ）`app.database.local.output_directory`
- 拡張情報表示・ウィンドウ構成: `app.ui.fleets.show_condition_value`, `app.kc_window.window_mode`
- プロキシ固定: `proxy.network.proxy_server_port`, `proxy.pac.pac_server_port`

#### プリセットテンプレート（4種＋既存設定ベース）

| テンプレート | クラウド同意 (`allow_auth`) | クラウド提出内容 | ローカル保存 | COND値表示 | プロキシポート |
| :--- | :---: | :--- | :---: | :---: | :--- |
| **1. おすすめ（標準・データ協力）** | `true` | 戦闘DB・アセット・任務/艦の成長/速力 ON（改修は任意 OFF） | OFF | `true` | 自動 (`0`) |
| **2. ローカル保存のみ（送信なし）** | `false` | すべて OFF | DB + JSONL ON | `true` | 自動 (`0`) |
| **3. 閲覧専用（最小構成・控えめ表示）** | `false` | すべて OFF | すべて OFF | `false` | 自動 (`0`) |
| **4. 他OSS併用（プロキシ固定）** | 既存値維持（初回は `false`） | 既存値維持 | 既存値維持 | `true` | **固定 (`3128`)** ※自由変更可 |

- 既存設定がある場合（`has_existing_config == true`）、Step 2 に **「現在の設定を引き継ぐ（既存設定ベース）」** を明示し、各テンプレート選択時に現在値との差分件数バッジを表示する。
- テンプレート選択後は **「このまま確認へ進む」**（Step 6 へ直行）と **「この内容をベースに項目ごとに調整」**（Step 3 へ進む）の双方を選べる。

#### Step 5（他OSS利用時のプロキシ設定固定）の UX 仕様
- **モード選択**:
  - **自動割り当て（推奨・FUSOU 単体利用）**: `proxy_server_port = 0`, `pac_server_port = 0`
  - **ポートを固定する（他 OSS ツールと併用する場合）**: ポート番号を直接入力（初回固定時の提案初期値 `3128`、**クイック選択チップは設置しない**）。
- **分かりやすい説明（必須）**:
  - 「ここで固定したポート番号は、七四式電子観測儀・ElectronicObserver・poi など **他の OSS ツール側で『上流プロキシ（Upstream Proxy）』として設定する値** になります。ポートを固定しておくと、FUSOU を起動するたびに他ツール側のプロキシ設定を書き換える必要がなくなります。」
  - 入力中のポートに応じた接続先プレビュー（例: `ホスト: 127.0.0.1` / `ポート: 3128` / `URL: http://127.0.0.1:3128`）とコピーボタンを表示。
  - PAC サーバーポート固定（`proxy.pac.pac_server_port`）は折りたたみの任意オプションとして提供（通常は `0` 自動のままで問題ない旨を明記）。

#### スキップ・再起動ハンドリング
- **「現在の設定のままスキップ（次回から表示しない）」**: 変更を保存せず `mark_completed = true` で完了記録しモーダルを閉じる。
- **「あとで設定する（次回起動時に再表示）」**: `mark_completed = false` のままモーダルを閉じる。
- **保存後の再起動案内**: `restart_required == true` のキーが変更された場合、ウィザード完了画面内で変更項目一覧とともに **「今すぐ再起動」 / 「後で再起動」** を提示（既存 `restart_app` コマンドを利用）。

---

## 5. 一括実装フェーズ（Phase 1〜5）

### Phase 1: `packages/configs` 言語設定スキーマ＆マイグレーション
- `packages/configs/Cargo.toml` を `0.5.3` に更新。
- `packages/configs/configs.toml`・`packages/FUSOU-APP/src-tauri/roaming/user/configs.toml` に `[app.language] locale = "auto"` を追加。
- `packages/configs/src/migrations/v0_5_2_to_0_5_3.rs` を作成・登録。
- `packages/configs/src/configs.rs` に `ConfigsAppLanguage` 構造体・ゲッター・テストを追加。

### Phase 2: `FUSOU-APP` バックエンド（ウィザード状態管理・トレイ再オープン・バックエンド i18n）
- `src-tauri/src/setup_wizard.rs` を新設（`ROAMING_DIR/flags/setup-wizard-state.json` 永続化、`CURRENT_SETUP_WIZARD_VERSION = 1`、起動判定、単体テスト）。
- `src-tauri/src/i18n.rs` を新設（OS ロケール解決、`app.language.locale` 連動のトレイメニュー・通知文言辞書）。
- `src-tauri/src/builder_setup/setup.rs`:
  - `setup_configs()` で起動前の `configs.toml` 存在有無を検知し `SetupWizardState` を登録。
  - トレイメニューへ `open-setup-wizard` 項目を追加し、メニュー文言・通知文言をローカライズ。
- `src-tauri/src/cmd/config_cmd.rs` / `tauri_cmd.rs` / `lib.rs` / `src/utility/app_events.json`:
  - `app.language.locale` を `EDITABLE_CONFIG_SPECS` とバリデータへ追加。
  - `get_app_locale`, `get_setup_wizard_status`, `complete_setup_wizard` コマンドを実装・登録。
  - `OpenSetupWizard` イベントを追加。

### Phase 3: フロントエンド i18n 基盤 ＆ 主要画面の多言語化
- `src/utility/i18n/`（`types.ts`, `index.ts`, `locales/en.ts`, `locales/ja.ts`, `i18n.test.ts`）を実装。
- `src/main.tsx`・`src/chrome-main.tsx` にロケール初期化・クロス WebView 同期を組み込み。
- `src/components/settings/config_schema.ts`（および `config_schema.test.ts`）へ `app.language.locale` 追加と全設定メタデータの多言語化を実施。
- `start.tsx`, `app.tsx`, `settings.tsx`, `config_editor.tsx`, `restart_modal.tsx`, `font_picker.tsx`, `data_collection_status.tsx`, `action_result.tsx`, `policy_panel.tsx`, `titlebar.tsx`, `update.tsx`, `not_found.tsx` を `t()` 化。

### Phase 4: セットアップウィザード UI 実装 ＆ 導線統合
- `src/components/settings/wizard/wizard_presets.ts` と `wizard_presets.test.ts` を実装。
- `SetupWizardHost.tsx`, `SetupWizardModal.tsx`, および各ステップ（`StepLanguage`, `StepModeSelect`, `StepDataConsent`, `StepDisplay`, `StepProxy`, `StepReview`）を実装。
- `main.tsx` に `SetupWizardHost` を組み込み（自動表示＋トレイイベント `OpenSetupWizard` 購読）。
- `start.tsx` と `settings.tsx` に手動起動ボタンを追加し、保存後に設定エディタと即時同期。
- `src/stories/settings/setup_wizard.stories.tsx` を追加。

### Phase 5: ゲームビューア全コンポーネントの多言語化 ＆ 最終検証
- `materials.tsx`, `decks.tsx`, `deck.tsx`, `ndocks.tsx`, `air_bases.tsx`, `items.tsx`, `quests.tsx`, `log-viewer.tsx`, `specification_table/*`, `battles/**`, `components/ui/components/**` の全 UI テキストを `t()` 化（「艦」用語規約を徹底）。
- すべての Rust テスト・Vitest・TypeScript 型チェック・ESLint・Vite ビルドを実行し、グリーンを確認。

---

## 6. テスト・検証計画

| 層 | コマンド / 確認項目 |
| :--- | :--- |
| **Rust (`configs`)** | `cargo test -p configs` — v0〜v0.5.2 → v0.5.3 マイグレーション、既存設定保持、`app.language.locale` デフォルト・正規化検証 |
| **Rust (`FUSOU-APP`)** | `cargo test` & `cargo clippy --workspace --all-targets -- -D warnings` — `zero-exception` 網羅性テスト、`setup_wizard` 状態ファイル読み書き・破損フォールバック・起動判定テスト、`app.language.locale` バリデーション |
| **Frontend Unit (Vitest)** | `pnpm --filter fusou-app test` — `i18n.test.ts`（en/ja キー完全一致・補間・`auto` 解決・「艦娘」混入禁止チェック）、`config_schema.test.ts`、`wizard_presets.test.ts`（テンプレート適用・既存設定保持・非対象キー保護・差分計算） |
| **型チェック・Lint・Build** | `pnpm --filter fusou-app check.tsc` / `pnpm --filter fusou-app lint` / `pnpm --filter fusou-app build` |
| **結合・手動シナリオ確認** | 1. **新規インストール**: `configs.toml` と `flags/setup-wizard-state.json` 不在で起動 → 自動表示、日本語即時切替、テンプレート保存＆再起動<br>2. **導入版アップグレード**: 既存 `configs.toml`（例: `proxy_server_port = 3128`, `show_condition_value = false`）のみで起動 → 自動表示・既存値反映・非対象キー無変更・完了後次回非表示<br>3. **大型変更**: `completed_version = 1` に対し定数を `2` に上げて起動 → 自動再表示<br>4. **システムトレイ再オープン**: `/` および `/app` 表示中にトレイから「セットアップウィザードを開く」→ ウィザードモーダル即座表示<br>5. **Combined モード同期**: 言語切替時に `chrome` タイトルバーも即時切り替わること |
