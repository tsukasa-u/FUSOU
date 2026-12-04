# FUSOU-APP Android 移植 & モバイル UI/UX 実装計画書

- **作成日**: 2026-12-04
- **対象パッケージ**: `packages/FUSOU-APP`, `packages/FUSOU-PROXY/proxy-https`
- **目的**: デスクトップ向け（Windows / Linux）に構築された Tauri v2 アプリケーション `FUSOU-APP` を Android 端末（スマートフォン・タブレット）へ移植し、**データ提出＆プロキシ基盤**を安定稼働させた上で、タッチ操作・狭小画面でも無理なくプレイ・データ閲覧できる **2 通りの表示モード（フルスクリーン＋左最小化タブ方式／縦画面上部ゲーム固定＋下部情報＆操作パッド方式）** を実現する。

> [!IMPORTANT]
> **プロダクトの立ち位置（設計方針）**
> `FUSOU-APP` の主目的は **「艦これ API 通信のプロキシ傍受およびデータ提出」** であり、内蔵ブラウザ（専ブラ）機能はデータ収集を円滑に行うための補助機能という位置づけである。
> そのため Android 版でも、専ブラ特有の過剰な便利機能（大破専用アラート UI、大破進撃ブロック、遠征/入渠完了通知バッジ等）は実装せず、**① 確実なプロキシ＆データ提出、② デスクトップ版にあるデータ表示のそのままの移植、③ スマホ画面でゲームを破綻なく操作するための最小限の補助（大型ボタン＆精密ドラッグ用カーソル）** に徹する。

---

## 1. エグゼクティブサマリー

デスクトップ版 `FUSOU-APP` は以下の構成で動作している。

- **フロントエンド**: SolidJS + Tailwind CSS 4 + DaisyUI 5 (`packages/FUSOU-APP/src`)
- **バックエンド**: Tauri v2 (`2.9.5`) + Rust (`packages/FUSOU-APP/src-tauri`)
- **通信傍受**: ローカル MITM HTTPS プロキシ (`packages/FUSOU-PROXY/proxy-https` / `hudsucker`) ＋ OS システムプロキシ (PAC) ＋ OS CA ストア登録
- **ウィンドウ統合**: 親ウィンドウ (`combined`) 内に `chrome` / `main` / `external` の 3 つの子 WebView を配置 (`src-tauri/src/window/combined.rs`)

Android 移植にあたっては、OS 制約とモバイル操作性の観点から以下の 4 本柱を設計する。

1. **Android 完結型ローカルプロキシ基盤（Non-Root）**
   OS のシステムプロキシやユーザー CA 手動インストールに依存せず、Rust 組み込み `hudsucker` プロキシ ＋ AndroidX WebKit `ProxyController` ＋ アプリ内生成 CA に対する厳密な証明書検証 (`WebViewClient.onReceivedSslError`) により、**アプリ単体で完結するゼロ設定の通信傍受**を実現する。
2. **ネイティブ Android マルチ WebView コンテナ**
   Tauri v2 のデスクトップ向け `Window::add_child` に代わり、Android (`Kotlin / TauriActivity`) 側で **Game `WebView`** と **FUSOU UI `WebView`（Tauri 本体）** の 2 層をネイティブ `FrameLayout` / `ConstraintLayout` で直接管理し、遅延ゼロのレイアウト切替とタッチ透過を実現する。
3. **2 通りのモバイル表示モード（シンプル＆既存データ流用）**
   - **モード 1（フルスクリーン＋左端最小化タブ方式）**: 主に横画面・タブレット向け。ゲーム画面を最大表示し、左端のシンプルな最小化タブハンドルから必要な時だけデスクトップ版と同等のデータ画面をドロワーで呼び出す。
   - **モード 2（縦画面・上部ゲーム固定＋下部情報＆操作パッド方式）**: スマホ縦持ち特化。画面上部にゲーム画面（5:3 比率）を固定し、下部にデスクトップ版と同等の必要情報と、小さくなったゲーム画面を押すための大型操作ボタン＋精密ドラッグ用バーチャルカーソルを配置。詳細な情報（`Ship`, `Equip`, `Uploads`, `Settings` 等）はモード 1 と同じく左端最小化タブから呼び出す。
4. **FUSOU Design System 準拠のタッチ最適化**
   `packages/FUSOU-APP/DESIGN.md` のカラートークン（OKLCH Dark/Light、`#27272a` クローム、`#B5D95A` / `#96C54E` / `#76B142` アクセント）、タクティカル SVG バッジ（`IconShip`, `IconFleetNumber` 等）、および用語規約（「艦」を使用）を維持しつつ、最小 `44dp × 44dp` のタッチターゲットと Safe Area 対応を行う。

---

## 2. システム全体アーキテクチャ（Android）

```mermaid
flowchart TB
    subgraph AndroidApp["Android App Process (dev.fusou.app / MainActivity : TauriActivity)"]
        subgraph NativeLayout["Native Android View Hierarchy (ConstraintLayout / FrameLayout)"]
            GameWV["Game WebView (Android WebView)\n- URL: play.games.dmm.com\n- Desktop UA + 3rd-party Cookie\n- DocumentStart JS (Scale / Audio / Virtual Click)"]
            UIWV["FUSOU UI WebView (Tauri Main WebView)\n- SolidJS + DaisyUI 5\n- Mode 1: Left Edge Handle / Slide-over Drawer\n- Mode 2: Bottom Info + Virtual Gamepad + Left Drawer"]
        end

        subgraph KotlinBridge["Kotlin Native Layer & Tauri Mobile Plugin (fusou-android-bridge)"]
            ProxyCtrl["androidx.webkit.ProxyController\n(WebView traffic -> 127.0.0.1:PORT)"]
            SSLVerify["Custom WebViewClient\n(Local CA Pinning Verification)"]
            LayoutMgr["MobileLayoutController\n(Mode 1 / Mode 2 Bounds & Touch Passthrough)"]
            FgSvc["Foreground Service (dataSync)\n(Keep Proxy & Session Alive)"]
            InputInj["Synthetic MotionEvent / JS Input Dispatcher"]
        end

        subgraph RustCore["Rust Core (libapp_lib.so)"]
            Proxy["proxy-https (hudsucker + hyper + rustls)\n127.0.0.1:<ephemeral_port>"]
            Parser["json_parser + kc_api\n(API Parse -> State & Scene Emit)"]
            Storage["fusou-auth / fusou-storage / fusou-upload"]
        end
    end

    GameWV -->|"HTTPS via ProxyController"| Proxy
    GameWV -.->|"TLS Cert Check"| SSLVerify
    SSLVerify -.->|"Verify against app_data_dir/ca/fusou_ca_cert.pem"| Proxy
    Proxy -->|"Upstream HTTPS"| KCServer["DMM / *.kancolle-server.com"]
    Proxy -->|"mpsc channel (kcsapi)"| Parser
    Parser -->|"Tauri Events (Fleet / Battle / Scene)"| UIWV
    UIWV -->|"Tauri Command (layout / tap / volume)"| KotlinBridge
    KotlinBridge --> LayoutMgr
    KotlinBridge --> InputInj
    InputInj -->|"Mapped Touch / Pointer Event"| GameWV
```

---

## 3. Android におけるプロキシ構築と通信傍受の詳細設計

### 3.1 なぜローカル MITM プロキシ (`hudsucker`) 方式を採用するのか

Android WebView には `WebViewClient.shouldInterceptRequest()` が存在するが、**Android の `WebResourceRequest` は HTTP `POST` のリクエストボディを提供しない**。艦これの API (`/kcsapi/...`) はほぼすべて `POST` リクエスト（`api_token` や編成・出撃・補給パラメータがボディに含まれる）であるため、`shouldInterceptRequest` 単体では完全な解析・データ記録ができない。

そのため、既存の **`packages/FUSOU-PROXY/proxy-https` (`hudsucker`) を Android プロセス内でそのまま起動し、WebView の通信だけをローカルプロキシへルーティングする方式**を採用する。

### 3.2 プロキシの起動とライフサイクル

| 項目 | デスクトップ版 (Windows / Linux) | Android 版 |
| :--- | :--- | :--- |
| プロキシ本体 | `proxy-https` (`127.0.0.1:0`) | **同一クレートをそのまま利用** (`127.0.0.1:0`) |
| PAC サーバー (`pac_server.rs`) | 使用（OS システムプロキシに PAC URL を設定） | **無効化** (`#[cfg(not(target_os = "android"))]`) |
| OS システムプロキシ変更 (`system_proxy.rs`) | レジストリ / `gsettings` 書き換え | **無効化**（Android では不要・不可） |
| WebView へのプロキシ適用 | OS 設定を継承 | **`androidx.webkit.ProxyController`** でアプリ内 WebView のみ設定 |
| CA 証明書の信頼 | OS ルート証明書ストアへ登録 (`add_store`) | **アプリ専用 CA 検証** (`WebViewClient.onReceivedSslError`) |
| バックグラウンド維持 | トレイ常駐 | **Android Foreground Service** + 永続通知 |

### 3.3 `ProxyController` によるアプリ内 WebView ルーティング

AndroidX WebKit (`androidx.webkit:webkit:1.12.0+`) の `ProxyController` を使い、プロキシ起動後に確定した `127.0.0.1:<port>` を設定する。

```kotlin
if (WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE)) {
    val proxyConfig = ProxyConfig.Builder()
        .addProxyRule("http://127.0.0.1:$proxyPort")
        // FUSOU UI 自身・認証・バックエンド通信はプロキシをバイパス
        .addBypassRule("localhost")
        .addBypassRule("127.0.0.1")
        .addBypassRule("tauri.localhost")
        .addBypassRule("*.supabase.co")
        .addBypassRule("*.fusou.dev")
        .build()

    ProxyController.getInstance().setProxyOverride(
        proxyConfig,
        ContextCompat.getMainExecutor(context)
    ) {
        // 設定完了後に Game WebView の読み込みを許可
    }
}
```

> [!IMPORTANT]
> `ProxyController` は同一プロセス内の全 `WebView` に適用されるため、`tauri.localhost`（Tauri UI のカスタムスキーム/ローカルホスト）や FUSOU バックエンドへの通信を必ず `addBypassRule` に登録し、無限ループや不要な MITM 復号を防止する。

### 3.4 ローカル CA 証明書の信頼設計（ユーザー手動インストール不要・安全検証）

Android 7 (API 24) 以降では、ユーザーが設定画面から CA をインストールしても通常アプリは信頼しない。また、ユーザーに手動で CA インストールを強いるのは UX が極めて悪い。

そこで、以下の **アプリ内 CA ピニング検証** を実装する。

1. `proxy-https` が初回起動時に `app_data_dir/ca/fusou_ca_cert.pem` および秘密鍵を生成（既存実装 `create_ca` を流用）。
2. Kotlin 起動時に `fusou_ca_cert.pem` を `X509Certificate` としてメモリにロード。
3. Game `WebView` の `WebViewClient.onReceivedSslError(view, handler, error)` にて以下を**すべて満たす場合のみ** `handler.proceed()` を実行する。
   - **条件 1（ホスト制限）**: `error.url` のホストが許可ドメイン（`*.kancolle-server.com`, `*.dmm.com`, `*.dmm.co.jp`, `osapi.dmm.com` 等）に一致すること。
   - **条件 2（暗号学的署名検証）**: `error.certificate` から X.509 証明書を取得（API 29+ は `error.certificate.x509Certificate`、API 28 以下は `SslCertificate.saveState(error.certificate).getByteArray("x509-certificate")` から `CertificateFactory` で復元）し、アプリ自身が生成した `localCaCert.publicKey` で `serverCert.verify(localCaCert.publicKey)` が成功すること。
   - **条件 3（有効期限検証）**: `serverCert.checkValidity()` が有効範囲内であること。
4. 上記 1〜3 のいずれか 1 つでも失敗した場合は**即座に `handler.cancel()`** を呼び出し、中間者攻撃のリスクを完全に遮断する。

### 3.5 Foreground Service によるバックグラウンド通信維持

スマホで艦これをプレイ中、攻略情報をブラウザで確認するために一時的にアプリを裏に回すケースは頻繁にある。

- プロキシ稼働中は Android の `ForegroundService`（`foregroundServiceType="dataSync"`）を起動し、「FUSOU プロキシ稼働中（タップして復帰）」の常駐通知を表示する。
- Android 13+ の通知権限 (`POST_NOTIFICATIONS`) およびバッテリー最適化除外（任意案内）を設定画面から案内する。
- アプリ終了時・プロキシ停止時は `ProxyController.clearProxyOverride()` と Foreground Service 停止を確実に行う。

---

### 3.6 外部艦これツール連携（プロキシ専用・データ提出モード）の実現性評価と設計

デスクトップ版 FUSOU-APP と同様に、**「FUSOU-APP 自体はゲーム画面を開かず、他の艦これツール／ブラウザの通信だけを MITM 中継してデータ提出する」** 用途が Android で実現可能かを整理する。

#### 結論：Android OS の仕様上、対象アプリによって「可能／不可」が明確に分かれる

Android 7.0 (API 24) 以降のセキュリティ仕様により、アプリ側が `network_security_config.xml` で `<certificates src="user" />` を明示許可していない限り、**端末に手動インストールしたユーザー CA 証明書は他アプリから信頼されない**。また、現在の艦これサーバー通信はすべて HTTPS であるため、旧来の平文 HTTP スニッフィング（`VpnService` のみでの傍受）は成立しない。

| 連携先アプリの種類 | Non-Root での MITM 中継・データ提出 | 技術的理由・条件 |
| :--- | :---: | :--- |
| **FUSOU 内蔵 Game WebView（本命）** | ✅ **完全対応** | アプリ自身の `WebViewClient` でローカル CA を検証するため、手動 CA インストール不要で 100% 動作。 |
| **プロキシ設定 ＋ ユーザー CA 信頼に対応した外部ブラウザ／ツール**<br>（例: Firefox 系、ユーザー CA 許可済みの専用ブラウザ等） | ✅ **対応可能** | FUSOU 側を固定ポート（例: `127.0.0.1:8080`）で常駐起動し、端末に FUSOU CA をインストールした上で、相手側プロキシ設定または Wi-Fi プロキシを向けることで中継・データ提出が可能。 |
| **Android 7+ 標準設定のネイティブアプリ**<br>（例: **艦これ公式 Android アプリ / DMM GAMES 版**、Chrome 等） | ❌ **不可（OS 仕様）** | `VpnService` でパケット自体を FUSOU へ引き込むことはできても、TLS ハンドシェイク時に相手アプリが FUSOU のユーザー CA を拒否（証明書エラー）するため復号不可。 |
| **Root 化端末（システム CA 領域へ配置）** | ⚠️ **対象外** | システム CA として登録すれば一部可能だが、SSL Pinning がある場合は依然不可であり、一般配布アプリのサポート対象外とする。 |

#### 実現可能な範囲での「プロキシ専用（ヘッドレスデータ提出）モード」設計

対象アプリがユーザー CA に対応しているケース（専用ブラウザや外部ブラウザ利用時）に向けて、FUSOU-APP に **「プロキシ専用モード」** を低コストで併設する。

1. **固定ポート待ち受けオプション**:
   - 通常モードはランダム空きポート (`127.0.0.1:0`) を使うが、「外部連携プロキシモード」ON 時は設定可能な固定ポート（デフォルト `127.0.0.1:8080`）で `proxy-https` を起動する。
2. **CA 証明書ワンタップエクスポート**:
   - 設定画面に「CA 証明書をエクスポート (`fusou_ca_cert.crt`)」ボタンを配置し、Android の「設定 → セキュリティ → 証明書のインストール → CA 証明書」へ簡単に導線をつなぐ。
3. **Foreground Service 常駐 ＋ 送信ステータス通知**:
   - ゲーム画面を開かずに `ProxyForegroundService` のみで常駐し、通知欄に「中継中: `127.0.0.1:8080` / 送信済みバッチ数」を表示する。
4. **（任意拡張）ローカル `VpnService` リダイレクタ**:
   - Wi-Fi プロキシ設定が使えないモバイル回線（4G/5G）環境でも、ユーザー CA を信頼する特定アプリ（`VpnService.Builder.addAllowedApplication(pkg)` で対象アプリのみ指定）の通信を `127.0.0.1:<port>` へ透過転送するオプションを将来フェーズで追加可能。ただし、**相手アプリがユーザー CA を信頼しない場合は機能しない旨を UI 上で明確に案内**する。

---

## 4. Tauri v2 Android 移植の技術的タスク（Rust / ビルド / 設定）

現在の `packages/FUSOU-APP/src-tauri` にはデスクトップ専用依存と API が含まれている。以下を段階的に整理する。

### 4.1 `Cargo.toml` のターゲット条件分岐 (`#[cfg]`)

| クレート / フィーチャ | 現状 (`Cargo.toml`) | Android 対応方針 |
| :--- | :--- | :--- |
| `tauri` features: `tray-icon` | 共通依存 | デスクトップ専用へ分離（Android ではトレイ不可） |
| `tauri-plugin-window-state` | 共通依存 | `cfg(not(any(target_os = "android", target_os = "ios")))` へ移動 |
| `tauri-plugin-autostart` | 共通依存 | 同上（デスクトップ専用） |
| `tauri-plugin-shell` | 共通依存 | 同上（Android では子プロセス起動不可） |
| `discord-rich-presence` | 共通依存 | 同上（Android では Discord IPC 不可） |
| `tauri-plugin-single-instance` / `updater` | 既にデスクトップ限定 | 維持（`lib.rs` 内の `.plugin(...)` 登録にも `#[cfg(not(mobile))]` を追加） |
| `proxy-https` (`hudsucker` / `aws-lc-rs`) | 共通依存（`proxy_server_https.rs` に `aws_lc_rs::default_provider()` がハードコード） | Android NDK (`aarch64-linux-android` 等) 向けビルド確認。`aws-lc-rs` が難航する場合は `hudsucker` と `RcgenAuthority::new` / `setup_default_crypto_provider()` を `ring` へ統一 |
| `proxy-https` (`rustls-native-certs`) | 上流 HTTPS 検証に OS ルート証明書のみ使用 (`proxy_server_https.rs`) | **重要**: `rustls-native-certs` は Android で OS ルート証明書を読み込めず上流接続が失敗するため、Android (`#[cfg(target_os = "android")]`) では **`webpki-roots`**（または `rustls-platform-verifier`）で `RootCertStore` を構築する |

### 4.2 `lib.rs` エントリポイントと `tauri.android.conf.json` の修正

#### 1. `lib.rs` の非同期エントリポイント整理

現在の `src-tauri/src/lib.rs` は以下の定義になっている。

```rust
#[cfg_attr(mobile, tauri::mobile_entry_point)]
#[tokio::main]
pub async fn run() { ... }
```

Android の `#[tauri::mobile_entry_point]` は JNI から同期関数として呼び出されるため、`#[tokio::main]` を直接付与するとランタイム初期化衝突やシンボル不整合を起こす。

- **修正方針**:
  1. `pub fn run()` を同期関数に変更する（`src/main.rs` は既に `app_lib::run()` の同期呼び出しのため変更不要）。
  2. `lib.rs` の `setup(...)` クロージャ内に残っている生の `tokio::spawn(...)`（PendingUpload リトライループ・`submit_data` 初期化等）をすべて **`tauri::async_runtime::spawn(...)`** へ統一する（`#[tokio::main]` を外した状態で生の `tokio::spawn` を呼ぶと `"there is no reactor running"` でパニックするため必須）。

#### 2. `tauri.conf.json` の `identifier` とウィンドウ定義の Android オーバーライド

現在の `src-tauri/tauri.conf.json` には Android ビルドのブロッカーとなる 2 点がある。

1. **`"identifier": "fusou"`（単一セグメント）**: Android の Application ID / Java パッケージ名はドット区切りの逆ドメイン形式（例: `dev.fusou.app`）が必須であり、単一セグメントのままでは `pnpm tauri android init` が失敗する。既存デスクトップの `app_data_dir` パスへの影響を避けるため、**`src-tauri/tauri.android.conf.json`** を新設し、Android ビルド時のみ `"identifier": "dev.fusou.app"` をオーバーライドする。
2. **`"app": { "windows": [] }`**: デスクトップでは `window::host::init_primary_window()` が `combined::create_combined_window()`（`WindowBuilder` + `add_child` マルチ WebView）を実行するが、Tauri v2 の Android では `WindowBuilder::build()` / `add_child` は非対応。Android では `tauri.android.conf.json` に `main` ウィンドウ（`index.html`）を定義するか、`#[cfg(mobile)]` 分岐で単一の `WebviewWindowBuilder::new(app, "main", ...)` を生成する。

### 4.3 パス解決・権限・モジュール条件分岐

1. **`builder_setup/setup.rs` / `window_event.rs` / `window/*`**:
   - `setup_tray`, `setup_updater`, `setup_discord`, `configure_autostart`, `cli::parse_invocation` を `#[cfg(not(mobile))]` でガード。
   - `window/combined.rs`, `window/app.rs`, `window/external.rs`, `builder_setup/window_event.rs` で使われているデスクトップ専用メソッド（`is_minimized`, `maximize`, `set_bounds`, `inner_position`, `hide`/`show` 等）および `cmd/config_cmd.rs` の `restart_app`（Android では `tauri-plugin-process::restart` 非対応）を `#[cfg(not(mobile))]` で分離・代替実装する。
   - `set_paths()` で Android の `app.path().app_data_dir()` を `ROAMING_DIR` として利用し、`launch.rs` の `document_dir()` 参照も Android では `app_data_dir().join("proxy_data")` へフォールバック。
2. **`wrap_proxy.rs` / `cmd/native_cmd.rs`**:
   - Android 時は `check_ca_and_install` で OS ストア登録をスキップし、`create_ca` で PEM 生成のみ実行。
   - `pac_server` 起動と `native_cmd::add_pac` / `remove_pac` をスキップし、代わりに Tauri Mobile Plugin (`fusou-android-bridge`) 経由で Kotlin 側の `ProxyController.setProxyOverride(port)` を呼び出す。
3. **Android WebView 固有設定（Game WebView）**:
   - **Desktop User-Agent 偽装**: DMM のスマホ版ページへのリダイレクトを防ぐため、`Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36` を設定。
   - **サードパーティ Cookie 許可**: `CookieManager.getInstance().setAcceptThirdPartyCookies(gameWebView, true)`（`osapi.dmm.com` iframe 認証に必須）。
   - **メディア自動再生**: `settings.mediaPlaybackRequiresUserGesture = false`。
   - **JS 注入 ＆ Native Bridge**: `WebViewCompat.addDocumentStartJavaScript(gameWebView, initScript, setOf("*"))` により、既存の `external_init_script.js`（WebAudio 音量制御・`#game_frame` スケーリング・不要ヘッダ除去）を全フレームへ注入する。なお、ネイティブ Android `Game WebView` には Tauri の `window.__TAURI_INTERNALS__` が注入されないため、`Game WebView` に `@JavascriptInterface` (`window.FusouAndroidBridge`) を公開し、`external_init_script.js` のショートカット・音量同期呼び出しを Android 時は `FusouAndroidBridge` 経由へフォールバックさせる。
   - **画面スリープ防止**: ゲーム表示中は `WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON` を付与。
   - **スクリーンショット**: `PixelCopy.request`（または `WebView.draw(canvas)`）でゲーム WebView のみを PNG 切り出しし、Android `MediaStore.Images`（`Pictures/FUSOU`）へ保存。

### 4.4 Tauri Android プロジェクト初期化とカスタムプラグイン構成

```text
packages/FUSOU-APP/src-tauri/
├── gen/android/                          # `pnpm tauri android init` で生成
│   └── app/src/main/
│       ├── AndroidManifest.xml           # INTERNET, FOREGROUND_SERVICE_DATA_SYNC, POST_NOTIFICATIONS
│       ├── res/xml/network_security_config.xml
│       └── java/dev/fusou/app/
│           ├── MainActivity.kt           # TauriActivity 継承・2層 WebView レイアウト管理
│           ├── GameWebViewController.kt  # DMM/艦これ用 WebView・SSL検証・UA・Cookie
│           ├── ProxyForegroundService.kt # プロキシ常駐 Foreground Service
│           └── VirtualInputInjector.kt   # 1200x720 論理座標 -> Game WebView タップ注入
└── src/
    ├── mobile/                           # #[cfg(mobile)] 専用モジュール
    │   ├── mod.rs
    │   ├── bridge.rs                     # Kotlin プラグインへのコマンド橋渡し
    │   └── scene_tracker.rs              # 直近 kcsapi から現在シーン (Port/Battle/Map等) を推定
    └── window/
        ├── host.rs                       # PlatformCapabilities に mobile layout mode を拡張
        └── layout.rs                     # MobileMode1 / MobileMode2 レイアウト計算
```

---

### 4.5 開発環境セットアップ（Windows 向け）

#### Android Studio は必須か？

- **厳密には必須ではない**: OpenJDK 17 ＋ Android Command-line Tools (`sdkmanager`) だけでも `pnpm tauri android dev` / `build` は実行可能。
- **ただし導入を強く推奨**: 今回は Kotlin 側（`MainActivity.kt`, `GameWebViewController.kt`, `ProxyForegroundService.kt`, `VirtualInputInjector.kt`）を記述・デバッグするため、Android Studio を入れておくと **SDK / NDK / JDK / エミュレータの一括管理、Kotlin 補完、Logcat 解析** がすべて揃い、環境構築のハマりどころを大幅に減らせる（普段のフロントエンド・Rust 編集は VS Code のままで問題ない）。

#### 1. Windows PC 側に必要なツール・パッケージ

| ツール / コンポーネント | 用途 | 備考 |
| :--- | :--- | :--- |
| **Android Studio**（または Command-line Tools） | SDK / NDK / エミュレータ管理・Kotlin 編集 | SDK Manager から下記 4 項目をインストール |
| └ `Android SDK Platform` (API 34 / 35) | Android ビルドターゲット | Android 14 / 15 相当 |
| └ `Android SDK Build-Tools` & `Platform-Tools` | APK ビルド・`adb` 転送 | `adb` が実機接続に必須 |
| └ `NDK (Side by Side)` | Rust → Android クロスコンパイル | 必須（例: `27.x` 系） |
| └ `CMake` | C/C++ 依存クレート (`aws-lc-rs` 等) ビルド | 必要時のみ |
| **JDK 17** | Android Gradle Plugin 実行 | Android Studio 同梱の `jbr` をそのまま利用可 |
| **Rust Android ターゲット** | `libapp_lib.so` のクロスコンパイル | 下記 `rustup` コマンドで追加 |

```powershell
# 1. Rust の Android ターゲットを追加（実機メインなら aarch64、エミュレータ併用なら x86_64 も追加）
rustup target add aarch64-linux-android armv7-linux-androideabi i686-linux-android x86_64-linux-android

# 2. Windows システム環境変数の設定例（Android Studio 利用時）
# JAVA_HOME    = C:\Program Files\Android\Android Studio\jbr
# ANDROID_HOME = %LOCALAPPDATA%\Android\Sdk
# NDK_HOME     = %ANDROID_HOME%\ndk\<インストールしたバージョン>
# PATH に %ANDROID_HOME%\platform-tools を追加
```

#### 2. Android 実機スマホ側の準備（実機デバッグ推奨）

タッチ操作感や艦これ WebView の実挙動を確認するため、エミュレータより実機テストが確実。

1. スマホの **「設定 → デバイス情報 → ビルド番号」を 7 回タップ** し、「開発者向けオプション」を有効化。
2. **「開発者向けオプション」** を開き、**「USB デバッグ」**（ケーブルレスでやる場合は Android 11+ の「ワイヤレスデバッグ」）を ON。
3. PC と USB 接続し、スマホ画面の「USB デバッグを許可しますか？」で許可を選択。
4. PowerShell で `adb devices` を実行し、端末が `device` 状態で表示されれば接続完了。
5. **DevTools による WebView デバッグ**: PC の Chrome で `chrome://inspect/#devices` を開くと、スマホ内で動いている FUSOU UI WebView / Game WebView の Console や DOM を PC から直接検査できる。

#### 3. Windows での初回ビルド・起動コマンドと注意点

```powershell
cd packages/FUSOU-APP

# 初回のみ Android プロジェクト (src-tauri/gen/android) を生成
pnpm tauri android init

# USB 接続時に Vite 開発サーバー (5173) を Windows ファイアウォール経由せず通す場合
adb reverse tcp:5173 tcp:5173

# 接続中の実機（または起動中エミュレータ）へビルド＆起動
pnpm tauri android dev
```

> [!TIP]
> **Windows 特有のハマりポイント**
> - `ANDROID_HOME` のパスに日本語やスペースが含まれると Gradle / NDK ビルドが失敗しやすいため、標準の英数字パス（`C:\Users\<ASCII名>\AppData\Local\Android\Sdk` 等）を維持すること。
> - `pnpm tauri android dev` はスマホから PC の Vite サーバーへ接続するため、同じ Wi-Fi に繋ぐか、USB 接続時は `adb reverse tcp:5173 tcp:5173` を使うと Windows ファイアウォールにブロックされず安定する。

---

## 5. 二通りのモバイル画面構成と UI/UX デザイン詳細

本節では、ユーザーが求める **2 通りの画面構成** の具体的なレイアウト、操作フロー、デザイン仕様を定義する。
デザインはすべて `packages/FUSOU-APP/DESIGN.md` のトーン＆マナー（`bg-base-100` / `border-base-300` フラットサーフェス、`#27272a` クローム、`#96C54E` FUSOU グリーン、`Roboto Mono` + `tabular-nums`、`ComponentColorBar`, `ComponentTimer`, `IconShip`, `IconFleetNumber`）を踏襲し、**「艦」**の表記ルールを厳守する。

> [!TIP]
> インタラクティブに画面切替・ドロワー開閉・カーソル操作を試せる HTML モックアップも併設しています: [android-mobile-ui-mockup.html](./android-mobile-ui-mockup.html)

---

### 5.1 モード切替の考え方

- **自動切替（デフォルト / 推奨）**:
  - 端末が **横向き（Landscape）** → **モード 1（フルスクリーン＋左最小化タブ）**
  - 端末が **縦向き（Portrait）** → **モード 2（上部ゲーム固定＋下部情報＆操作パッド＋左最小化タブ）**
- **手動固定オプション**:
  - ドロワー内のクイックツールバー、または Settings から「自動（回転連動）」「モード 1 固定」「モード 2 固定」をいつでも切替可能。

---

### 5.2 モード 1：フルスクリーン ＋ 左端最小化タブ呼び出し方式

主に横画面（スマートフォン横持ち / タブレット）で使用する。ゲーム画面の視認性と直接タップのしやすさを最大化し、必要な時だけ左端から FUSOU の各情報タブを引き出す構成。

#### デザインイメージ①（通常時：左端最小化タブレール）

<div style="max-width:680px; margin:16px auto; background:#0e0e11; border:3px solid #3f3f46; border-radius:22px; padding:10px 14px; font-family:system-ui,-apple-system,sans-serif; color:#f4f4f5; box-sizing:border-box;">
  <div style="position:relative; height:290px; background:#09090b; border-radius:12px; overflow:hidden; display:flex; align-items:center; justify-content:center;">
    <!-- Left Minimized Tab Rail -->
    <div style="position:absolute; left:6px; top:50%; transform:translateY(-50%); width:30px; background:rgba(39,39,42,0.88); border:1px solid rgba(150,197,78,0.45); border-radius:10px; padding:8px 0; display:flex; flex-direction:column; align-items:center; gap:9px; z-index:10;">
      <div style="width:14px; display:flex; flex-direction:column; gap:2px;">
        <div style="height:2.5px; width:14px; background:#B5D95A; border-radius:2px;"></div>
        <div style="height:2.5px; width:10px; background:#96C54E; border-radius:2px;"></div>
        <div style="height:2.5px; width:6px; background:#76B142; border-radius:2px;"></div>
      </div>
      <div style="width:18px; height:1px; background:#3f3f46;"></div>
      <div style="font-size:10px; font-weight:700; color:#e4e4e7; font-family:monospace;">FL</div>
      <div style="font-size:10px; font-weight:700; color:#a1a1aa; font-family:monospace;">SH</div>
      <div style="font-size:10px; font-weight:700; color:#a1a1aa; font-family:monospace;">QS</div>
      <div style="font-size:10px; font-weight:700; color:#a1a1aa; font-family:monospace;">UP</div>
    </div>
    <!-- 5:3 Game Canvas Area -->
    <div style="width:450px; height:270px; background:linear-gradient(135deg,#182230 0%,#1f2937 55%,#111827 100%); border:1px solid #334155; border-radius:6px; display:flex; flex-direction:column; align-items:center; justify-content:center; position:relative;">
      <div style="position:absolute; top:8px; right:10px; font-size:10px; color:#94a3b8; font-family:monospace;">1200 × 720 (5:3)</div>
      <div style="font-size:15px; font-weight:700; color:#e2e8f0; letter-spacing:0.06em;">艦これ ゲーム画面（全画面表示）</div>
      <div style="font-size:11px; color:#94a3b8; margin-top:6px;">UI WebView は左端 30dp のみに縮小 → ゲーム画面は 100% 直接タップ可能</div>
    </div>
  </div>
  <div style="display:flex; justify-content:space-between; font-size:10px; color:#a1a1aa; margin-top:6px; padding:0 4px;">
    <span>◀ 左端最小化タブレール（上下スライド移動可 / タップ・右スワイプで展開）</span>
    <span>FL: Fleet / SH: Ship / QS: Quest / UP: Uploads</span>
  </div>
</div>

#### デザインイメージ②（展開時：左スライドオーバードロワー）

<div style="max-width:680px; margin:16px auto; background:#0e0e11; border:3px solid #3f3f46; border-radius:22px; padding:10px 14px; font-family:system-ui,-apple-system,sans-serif; color:#f4f4f5; box-sizing:border-box;">
  <div style="position:relative; height:310px; background:#141a24; border-radius:12px; overflow:hidden; display:flex;">
    <!-- Left Slide-over Drawer (72%) -->
    <div style="width:74%; height:100%; background:#18181b; border-right:1px solid #3f3f46; display:flex; flex-direction:column;">
      <!-- Mobile Toolbar -->
      <div style="height:36px; background:#27272a; border-bottom:1px solid #3f3f46; padding:0 10px; display:flex; align-items:center; justify-content:space-between;">
        <div style="display:flex; align-items:center; gap:6px;">
          <div style="width:12px; display:flex; flex-direction:column; gap:2px;">
            <div style="height:2px; width:12px; background:#B5D95A;"></div>
            <div style="height:2px; width:8px; background:#96C54E;"></div>
            <div style="height:2px; width:5px; background:#76B142;"></div>
          </div>
          <span style="font-size:11px; font-weight:700; letter-spacing:0.08em;">FUSOU</span>
        </div>
        <div style="display:flex; align-items:center; gap:6px; font-size:11px;">
          <span style="background:#3f3f46; padding:2px 6px; border-radius:4px;">🔊 80%</span>
          <span style="background:#3f3f46; padding:2px 6px; border-radius:4px;">📷</span>
          <span style="background:#3f3f46; padding:2px 6px; border-radius:4px;">↻</span>
          <span style="background:#3f3f46; padding:2px 6px; border-radius:4px; color:#96C54E;">縦モード</span>
          <span style="background:#dc2626; padding:2px 7px; border-radius:4px; font-weight:700;">×</span>
        </div>
      </div>
      <!-- Tabs -->
      <div style="display:flex; gap:4px; padding:6px 8px; border-bottom:1px solid #27272a; font-size:11px; overflow:hidden;">
        <span style="padding:3px 8px; border-bottom:2px solid #96C54E; color:#f4f4f5; font-weight:600;">Fleet</span>
        <span style="padding:3px 8px; color:#a1a1aa;">Ship</span>
        <span style="padding:3px 8px; color:#a1a1aa;">Equip</span>
        <span style="padding:3px 8px; color:#a1a1aa;">Item</span>
        <span style="padding:3px 8px; color:#a1a1aa;">Quest</span>
        <span style="padding:3px 8px; color:#a1a1aa;">Uploads</span>
        <span style="padding:3px 8px; color:#a1a1aa;">Settings</span>
      </div>
      <!-- Fleet Content (Desktop Data As-Is) -->
      <div style="padding:8px 10px; font-size:11px; display:flex; flex-direction:column; gap:6px; overflow:hidden;">
        <div style="display:flex; justify-content:space-between; color:#a1a1aa; font-family:monospace; background:#27272a; padding:4px 8px; border-radius:6px;">
          <span>燃料 45,210</span><span>弾薬 38,120</span><span>鋼材 61,400</span><span>ボーキ 29,850</span>
        </div>
        <div style="display:flex; justify-content:space-between; align-items:center; font-weight:600; color:#e4e4e7;">
          <span>▾ 第1艦隊</span>
          <span style="font-size:10px; color:#a1a1aa; font-family:monospace;">制空 248 / 索敵 42.1</span>
        </div>
        <!-- Ship Rows (Standard ComponentColorBar only) -->
        <div style="display:flex; align-items:center; gap:6px; background:#202024; padding:4px 6px; border-radius:5px; border:1px solid #2e2e34;">
          <span style="font-family:monospace; font-weight:700; color:#22c55e;">11</span>
          <span style="background:#3f3f46; border-bottom:2px solid #ccc; border-radius:6px; padding:1px 5px; font-family:monospace; font-size:10px;">BB</span>
          <span style="flex:1; font-weight:600;">大和改二</span>
          <span style="font-family:monospace; font-size:10px; color:#a1a1aa;">Lv.99</span>
          <div style="width:64px; height:6px; background:#27272a; border-radius:3px; overflow:hidden;"><div style="width:100%; height:100%; background:#22c55e;"></div></div>
          <span style="font-family:monospace; font-size:10px; width:36px; text-align:right;">96/96</span>
        </div>
        <div style="display:flex; align-items:center; gap:6px; background:#202024; padding:4px 6px; border-radius:5px; border:1px solid #2e2e34;">
          <span style="font-family:monospace; font-weight:700; color:#22c55e;">12</span>
          <span style="background:#3f3f46; border-bottom:2px solid #ccc; border-radius:6px; padding:1px 5px; font-family:monospace; font-size:10px;">CV</span>
          <span style="flex:1; font-weight:600;">赤城改二</span>
          <span style="font-family:monospace; font-size:10px; color:#a1a1aa;">Lv.99</span>
          <div style="width:64px; height:6px; background:#27272a; border-radius:3px; overflow:hidden;"><div style="width:88%; height:100%; background:#84cc16;"></div></div>
          <span style="font-family:monospace; font-size:10px; width:36px; text-align:right;">72/82</span>
        </div>
        <div style="display:flex; align-items:center; gap:6px; background:#202024; padding:4px 6px; border-radius:5px; border:1px solid #2e2e34;">
          <span style="font-family:monospace; font-weight:700; color:#22c55e;">13</span>
          <span style="background:#3f3f46; border-bottom:2px solid #ccc; border-radius:6px; padding:1px 5px; font-family:monospace; font-size:10px;">DD</span>
          <span style="flex:1; font-weight:600;">夕立改二</span>
          <span style="font-family:monospace; font-size:10px; color:#a1a1aa;">Lv.95</span>
          <div style="width:64px; height:6px; background:#27272a; border-radius:3px; overflow:hidden;"><div style="width:19%; height:100%; background:#ef4444;"></div></div>
          <span style="font-family:monospace; font-size:10px; width:36px; text-align:right;">6/31</span>
        </div>
        <div style="display:flex; justify-content:space-between; font-size:10px; color:#a1a1aa; margin-top:2px; font-family:monospace;">
          <span>▸ Repair Docks: D1 00:42:10</span>
          <span>▸ Battles: 2-4 Boss</span>
        </div>
      </div>
    </div>
    <!-- Right Backdrop -->
    <div style="width:26%; height:100%; background:rgba(0,0,0,0.55); display:flex; align-items:center; justify-content:center; text-align:center; padding:8px; font-size:10px; color:#d4d4d8;">
      半透明バックドロップ<br/>（タップで即収納）<br/><br/>裏のゲーム描画は<br/>停止せず継続
    </div>
  </div>
</div>

#### モード 1 の UI/UX・実装ディテール

1. **左端最小化タブレール（Collapsed Edge Rail）**:
   - **サイズ**: 幅 `28dp`（タブレットは `36dp`）、画面左端の `env(safe-area-inset-left)` の内側に配置。高さは画面縦中央にコンパクトなピル群（最大 `200dp`）として配置し、ゲーム左端 UI を極力隠さない。さらに**上下ドラッグでレール位置を自由にスライド移動**できる。
   - **半透明デザイン**: `background: rgba(39, 39, 42, 0.78)` + `border-right: 1px solid rgba(150, 197, 78, 0.35)`。操作していない時は `opacity: 0.65` に自動フェードし、ゲーム表示を邪魔しない。
   - **役割の割り切り**: 遠征完了通知ドットや大破専用アラートなどの専ブラ演出は置かず、**「デスクトップ版の各タブ（Fleet / Ship / Equip / Item / Quest / Uploads / Settings / Logs / Policy）を即座に呼び出すためのランチャー」**に徹する。
2. **ネイティブタッチ透過の実装**:
   - レールが閉じている間、Android 側の `UI WebView` の `LayoutParams` を **左端 `32dp` × レール高さの矩形のみ** に縮小する。
   - これにより、残りの 95% 以上のゲーム画面領域は `Game WebView` が最前面で直接タッチを受け取るため、**タッチ遅延やイベント干渉が一切発生しない**。
   - レールをタップ（または左端エッジスワイプ）すると、即座に `UI WebView` を全画面サイズに拡大し、CSS トランジション (`transform: translateX(...)`, `180ms ease-out`) でドロワーを展開する。
3. **ドロワーヘッダー（モバイル統合ツールバー）**:
   - デスクトップの `CustomTitlebar` (`32px`) の機能をタッチ向け (`44dp` 高) に再構成：
     - FUSOU ロゴ＋現在モード切替ボタン（`[縦/横モード]`）
     - 音量ミュート切替＆スライダーポップオーバー
     - スクリーンショットボタン（撮影中はスピナー表示、完了でトースト通知）
     - リロードボタン（タップ：ゲーム再読み込み / 長押し：アプリ UI 再読み込み）
     - 閉じる (`×`) ボタン
4. **既存 9 タブの完全アクセス**:
   - 横スクロール可能なタブバー (`overflow-x-auto no-scrollbar`) で `Fleet / Ship / Equip / Item / Quest / Uploads / Settings / Logs / Policy` をすべて呼び出せる。
   - `Ship` / `Equip` の表は画面幅に応じて重要列（艦種・艦名・Lv・HP・火力等）を優先表示し、横スワイプで全列閲覧可能にする。

---

### 5.3 モード 2：縦画面・上部ゲーム固定 ＋ 下部情報＆操作ボタン方式

スマートフォンを縦持ち（例：`390dp × 844dp`）した際に、片手〜両手親指で快適にプレイできるよう特化した画面構成。

#### 画面空間の物理的配分設計（基準端末：`390dp × 844dp`、Safe Area 上 `44dp` / 下 `24dp` 想定）

- **有効表示領域**: 幅 `390dp` × 高さ `776dp`
- **① 上部：固定ゲーム画面 (`Game WebView`)**:
  - 幅 `390dp` × 高さ **`234dp`**（`1200:720 = 5:3` を厳密維持、黒帯ゼロ）
  - 画面最上部（ステータスバー直下）に固定配置。
- **② 境界ミニバー**:
  - 高さ **`32dp`**（`#27272a` サーフェス）
  - 左端：**最小化タブ呼び出しボタン (`[☰ 詳細タブ]`)** — モード 1 と同じ全画面/左ドロワーを呼び出すトリガー。ゲーム画面の左端を塞がず、押しやすい位置に配置。
  - 中央：現在シーンまたは簡易ステータス表示
  - 右端：クイックボタン（`ミュート` / `スクショ` / `モード1切替`）
- **③ 中部：デスクトップ版データのコンパクト表示パネル**:
  - 高さ **`~220dp`〜`250dp`**（可変・縦スクロール対応）
  - デスクトップ版 `Fleet` タブに既に存在するデータ（`DecksComponent`, `BattlesComponent`, `NDocksComponent` 等）をそのまま縦幅に収めて表示する（専用の大破警告バナーや通知 UI は作らない）。
- **④ 下部：十字キー搭載ゲーム操作パッド（Virtual Gamepad / Thumb Zone）**:
  - 高さ **`~260dp`〜`290dp`**（端末下端の親指到達圏に固定）
  - **左側に十字キー（↑ ↓ ← → ＋ 中央 OK）を常設**し、右側にシーン別ボタン／トラックパッドを配置する携帯ゲーム機風の 2 カラム構成。
  - 十字キーでボタン選択のフォーカスを移動して `OK` で決定できるほか、直接タップやカーソルモード時の 1 ステップ微調整にも対応する。

#### デザインイメージ（縦画面 3 パターン比較：母港 / 出撃・戦闘 / バーチャルカーソル）

<div style="display:flex; flex-wrap:wrap; gap:14px; justify-content:center; margin:16px 0; font-family:system-ui,-apple-system,sans-serif; color:#f4f4f5;">

  <!-- Phone A: Port Mode with D-Pad -->
  <div style="width:280px; background:#0e0e11; border:3px solid #3f3f46; border-radius:24px; padding:8px; box-sizing:border-box; display:flex; flex-direction:column;">
    <div style="text-align:center; font-size:10px; color:#96C54E; font-weight:700; margin-bottom:4px;">A. 母港パッド（十字キー選択＋直接タップ）</div>
    <!-- Top Game 5:3 -->
    <div style="height:152px; background:linear-gradient(135deg,#182230,#1f2937); border-radius:10px 10px 0 0; display:flex; flex-direction:column; align-items:center; justify-content:center; border:1px solid #334155;">
      <span style="font-size:12px; font-weight:700;">艦これ ゲーム画面</span>
      <span style="font-size:9px; color:#94a3b8; font-family:monospace;">上部固定 5:3 (width × 0.6)</span>
    </div>
    <!-- Boundary Bar -->
    <div style="height:28px; background:#27272a; padding:0 6px; display:flex; align-items:center; justify-content:space-between; font-size:10px;">
      <span style="background:#3f3f46; padding:2px 6px; border-radius:4px; font-weight:600;">☰ 詳細タブ</span>
      <span style="font-family:monospace; color:#d4d4d8;">母港 · 燃45k</span>
      <span>🔊 📷</span>
    </div>
    <!-- Middle Info -->
    <div style="background:#18181b; padding:6px; border-bottom:1px solid #27272a; font-size:10px; display:flex; flex-direction:column; gap:4px;">
      <div style="display:flex; justify-content:space-between; border-bottom:1px solid #27272a; padding-bottom:3px;">
        <div><span style="color:#96C54E; font-weight:700; margin-right:6px;">艦隊</span><span style="color:#71717a; margin-right:6px;">戦闘</span><span style="color:#71717a;">入渠</span></div>
        <span style="color:#a1a1aa;">第1艦隊▾</span>
      </div>
      <div style="display:flex; align-items:center; gap:4px;"><span style="color:#22c55e; font-family:monospace;">11</span><span style="background:#3f3f46; padding:0 3px; border-radius:3px; font-family:monospace; font-size:9px;">BB</span><span style="flex:1;">大和改二</span><div style="width:42px; height:5px; background:#27272a; border-radius:2px;"><div style="width:100%; height:100%; background:#22c55e; border-radius:2px;"></div></div><span style="font-family:monospace; color:#eab308;">✦85</span></div>
      <div style="display:flex; align-items:center; gap:4px;"><span style="color:#22c55e; font-family:monospace;">12</span><span style="background:#3f3f46; padding:0 3px; border-radius:3px; font-family:monospace; font-size:9px;">CV</span><span style="flex:1;">赤城改二</span><div style="width:42px; height:5px; background:#27272a; border-radius:2px;"><div style="width:88%; height:100%; background:#84cc16; border-radius:2px;"></div></div><span style="font-family:monospace; color:#a1a1aa;">49</span></div>
      <div style="display:flex; align-items:center; gap:4px;"><span style="color:#22c55e; font-family:monospace;">13</span><span style="background:#3f3f46; padding:0 3px; border-radius:3px; font-family:monospace; font-size:9px;">CA</span><span style="flex:1;">羽黒改二</span><div style="width:42px; height:5px; background:#27272a; border-radius:2px;"><div style="width:100%; height:100%; background:#22c55e; border-radius:2px;"></div></div><span style="font-family:monospace; color:#a1a1aa;">49</span></div>
    </div>
    <!-- Bottom Gamepad (D-Pad Left + Port Grid Right) -->
    <div style="background:#141417; padding:6px; border-radius:0 0 14px 14px; display:flex; flex-direction:column; gap:6px;">
      <div style="display:flex; justify-content:space-between; font-size:9px; color:#a1a1aa; border-bottom:1px solid #27272a; padding-bottom:3px;">
        <span style="color:#96C54E; font-weight:700;">●母港</span><span>出撃/戦闘</span><span>👆カーソル</span>
      </div>
      <div style="display:grid; grid-template-columns:104px 1fr; gap:6px; align-items:center;">
        <!-- D-Pad -->
        <div style="display:grid; grid-template-columns:repeat(3,32px); grid-template-rows:repeat(3,32px); gap:3px; justify-content:center;">
          <div></div>
          <div style="background:#27272a; border:1px solid #52525b; border-radius:6px; display:flex; align-items:center; justify-content:center; font-size:11px;">▲</div>
          <div></div>
          <div style="background:#27272a; border:1px solid #52525b; border-radius:6px; display:flex; align-items:center; justify-content:center; font-size:11px;">◀</div>
          <div style="background:#2e3a24; border:1px solid #96C54E; color:#ecfccb; border-radius:999px; display:flex; align-items:center; justify-content:center; font-size:9px; font-weight:700;">OK</div>
          <div style="background:#27272a; border:1px solid #52525b; border-radius:6px; display:flex; align-items:center; justify-content:center; font-size:11px;">▶</div>
          <div></div>
          <div style="background:#27272a; border:1px solid #52525b; border-radius:6px; display:flex; align-items:center; justify-content:center; font-size:11px;">▼</div>
          <div></div>
        </div>
        <!-- Port Buttons (2x3) -->
        <div style="display:grid; grid-template-columns:repeat(2,1fr); gap:4px; text-align:center; font-size:10px; font-weight:700;">
          <div style="background:#2e3a24; border:2px solid #96C54E; color:#ecfccb; padding:8px 0; border-radius:6px;">▶ 出撃</div>
          <div style="background:#27272a; border:1px solid #3f3f46; padding:8px 0; border-radius:6px;">編成</div>
          <div style="background:#27272a; border:1px solid #3f3f46; padding:8px 0; border-radius:6px;">補給</div>
          <div style="background:#27272a; border:1px solid #3f3f46; padding:8px 0; border-radius:6px;">改装</div>
          <div style="background:#27272a; border:1px solid #3f3f46; padding:8px 0; border-radius:6px;">入渠</div>
          <div style="background:#27272a; border:1px solid #3f3f46; padding:8px 0; border-radius:6px;">工廠</div>
        </div>
      </div>
      <div style="display:grid; grid-template-columns:repeat(4,1fr); gap:4px; text-align:center; font-size:9px;">
        <div style="background:#202024; border:1px solid #3f3f46; padding:5px 0; border-radius:5px;">任務</div>
        <div style="background:#202024; border:1px solid #3f3f46; padding:5px 0; border-radius:5px;">アイテム</div>
        <div style="background:#202024; border:1px solid #3f3f46; padding:5px 0; border-radius:5px;">戦績</div>
        <div style="background:#202024; border:1px solid #3f3f46; padding:5px 0; border-radius:5px;">母港へ</div>
      </div>
    </div>
  </div>

  <!-- Phone B: Battle Mode with D-Pad -->
  <div style="width:280px; background:#0e0e11; border:3px solid #3f3f46; border-radius:24px; padding:8px; box-sizing:border-box; display:flex; flex-direction:column;">
    <div style="text-align:center; font-size:10px; color:#d4d4d8; font-weight:700; margin-bottom:4px;">B. 出撃・戦闘パッド（十字キーで陣形選択）</div>
    <div style="height:152px; background:linear-gradient(135deg,#182230,#1f2937); border-radius:10px 10px 0 0; display:flex; flex-direction:column; align-items:center; justify-content:center; border:1px solid #334155;">
      <span style="font-size:12px; font-weight:700;">2-4-J 戦闘画面</span>
      <span style="font-size:9px; color:#94a3b8; font-family:monospace;">上部固定 5:3</span>
    </div>
    <div style="height:28px; background:#27272a; padding:0 6px; display:flex; align-items:center; justify-content:space-between; font-size:10px;">
      <span style="background:#3f3f46; padding:2px 6px; border-radius:4px; font-weight:600;">☰ 詳細タブ</span>
      <span style="color:#d4d4d8; font-family:monospace;">2-4-J · 航空優勢</span>
      <span>🔇 📷</span>
    </div>
    <div style="background:#18181b; padding:6px; border-bottom:1px solid #27272a; font-size:10px; display:flex; flex-direction:column; gap:4px;">
      <div style="display:flex; justify-content:space-between; border-bottom:1px solid #27272a; padding-bottom:3px;">
        <div><span style="color:#71717a; margin-right:6px;">艦隊</span><span style="color:#96C54E; font-weight:700; margin-right:6px;">戦闘</span><span style="color:#71717a;">入渠</span></div>
        <span style="color:#a1a1aa;">同航戦</span>
      </div>
      <div style="display:flex; justify-content:space-between; font-family:monospace; font-size:9px;"><span>味1 大和 96→88</span><span style="color:#a1a1aa;">敵1 180→0</span></div>
      <div style="display:flex; justify-content:space-between; font-family:monospace; font-size:9px;"><span>味2 赤城 72→72</span><span style="color:#f97316;">敵2 120→45</span></div>
      <div style="display:flex; justify-content:space-between; font-family:monospace; font-size:9px;"><span style="color:#ef4444;">味3 夕立 31→6</span><span style="color:#a1a1aa;">敵3 88→12</span></div>
    </div>
    <div style="background:#141417; padding:6px; border-radius:0 0 14px 14px; display:flex; flex-direction:column; gap:6px;">
      <div style="display:flex; justify-content:space-between; font-size:9px; color:#a1a1aa; border-bottom:1px solid #27272a; padding-bottom:3px;">
        <span>母港</span><span style="color:#96C54E; font-weight:700;">●出撃/戦闘</span><span>👆カーソル</span>
      </div>
      <div style="display:grid; grid-template-columns:104px 1fr; gap:6px; align-items:center;">
        <!-- D-Pad -->
        <div style="display:grid; grid-template-columns:repeat(3,32px); grid-template-rows:repeat(3,32px); gap:3px; justify-content:center;">
          <div></div>
          <div style="background:#27272a; border:1px solid #52525b; border-radius:6px; display:flex; align-items:center; justify-content:center; font-size:11px;">▲</div>
          <div></div>
          <div style="background:#27272a; border:1px solid #52525b; border-radius:6px; display:flex; align-items:center; justify-content:center; font-size:11px;">◀</div>
          <div style="background:#2e3a24; border:1px solid #96C54E; color:#ecfccb; border-radius:999px; display:flex; align-items:center; justify-content:center; font-size:9px; font-weight:700;">OK</div>
          <div style="background:#27272a; border:1px solid #52525b; border-radius:6px; display:flex; align-items:center; justify-content:center; font-size:11px;">▶</div>
          <div></div>
          <div style="background:#27272a; border:1px solid #52525b; border-radius:6px; display:flex; align-items:center; justify-content:center; font-size:11px;">▼</div>
          <div></div>
        </div>
        <!-- Formations (2x3) -->
        <div style="display:grid; grid-template-columns:repeat(2,1fr); gap:4px; text-align:center; font-size:9.5px; font-weight:600;">
          <div style="background:#2e3a24; border:2px solid #96C54E; color:#ecfccb; padding:7px 0; border-radius:5px;">▶ 単縦陣</div>
          <div style="background:#27272a; border:1px solid #3f3f46; padding:7px 0; border-radius:5px;">複縦陣</div>
          <div style="background:#27272a; border:1px solid #3f3f46; padding:7px 0; border-radius:5px;">輪形陣</div>
          <div style="background:#27272a; border:1px solid #3f3f46; padding:7px 0; border-radius:5px;">梯形陣</div>
          <div style="background:#27272a; border:1px solid #3f3f46; padding:7px 0; border-radius:5px;">単横陣</div>
          <div style="background:#27272a; border:1px solid #3f3f46; padding:7px 0; border-radius:5px;">警戒陣</div>
        </div>
      </div>
      <div style="display:grid; grid-template-columns:1fr 1fr 1.2fr; gap:4px; text-align:center; font-size:9.5px; font-weight:700;">
        <div style="background:#27272a; border:1px solid #3f3f46; padding:7px 0; border-radius:6px;">進撃/夜戦</div>
        <div style="background:#27272a; border:1px solid #3f3f46; padding:7px 0; border-radius:6px;">撤退/追撃無</div>
        <div style="background:#2e3a24; border:1px solid #96C54E; color:#ecfccb; padding:7px 0; border-radius:6px;">次へ</div>
      </div>
    </div>
  </div>

  <!-- Phone C: Virtual Cursor Mode with D-Pad Micro-nudge -->
  <div style="width:280px; background:#0e0e11; border:3px solid #3f3f46; border-radius:24px; padding:8px; box-sizing:border-box; display:flex; flex-direction:column;">
    <div style="text-align:center; font-size:10px; color:#38bdf8; font-weight:700; margin-bottom:4px;">C. 精密カーソル（十字キー微調整＋ドラッグ）</div>
    <div style="height:152px; background:linear-gradient(135deg,#182230,#1f2937); border-radius:10px 10px 0 0; position:relative; display:flex; align-items:center; justify-content:center; border:1px solid #334155;">
      <span style="font-size:11px; color:#94a3b8;">編成・装備換装・海域選択</span>
      <div style="position:absolute; left:58%; top:46%; width:20px; height:20px; border:2px solid #96C54E; border-radius:999px; display:flex; align-items:center; justify-content:center; box-shadow:0 0 8px #96C54E;">
        <div style="width:4px; height:4px; background:#ef4444; border-radius:999px;"></div>
      </div>
    </div>
    <div style="height:28px; background:#27272a; padding:0 6px; display:flex; align-items:center; justify-content:space-between; font-size:10px;">
      <span style="background:#3f3f46; padding:2px 6px; border-radius:4px; font-weight:600;">☰ 詳細タブ</span>
      <span style="color:#38bdf8; font-family:monospace;">カーソル 1.0x</span>
      <span>[戻]</span>
    </div>
    <div style="background:#18181b; padding:6px; border-bottom:1px solid #27272a; font-size:10px; color:#a1a1aa; text-align:center; height:64px; display:flex; align-items:center; justify-content:center;">
      中部データ表示はそのまま維持
    </div>
    <div style="background:#141417; padding:6px; border-radius:0 0 14px 14px; display:flex; flex-direction:column; gap:6px;">
      <div style="display:flex; justify-content:space-between; font-size:9px; color:#a1a1aa; border-bottom:1px solid #27272a; padding-bottom:3px;">
        <span>母港</span><span>出撃/戦闘</span><span style="color:#38bdf8; font-weight:700;">●👆カーソル</span>
      </div>
      <div style="display:grid; grid-template-columns:104px 1fr; gap:6px; align-items:center;">
        <!-- D-Pad for 8px micro-nudge -->
        <div style="display:grid; grid-template-columns:repeat(3,32px); grid-template-rows:repeat(3,32px); gap:3px; justify-content:center;">
          <div></div>
          <div style="background:#27272a; border:1px solid #38bdf8; border-radius:6px; display:flex; align-items:center; justify-content:center; font-size:11px; color:#bae6fd;">▲</div>
          <div></div>
          <div style="background:#27272a; border:1px solid #38bdf8; border-radius:6px; display:flex; align-items:center; justify-content:center; font-size:11px; color:#bae6fd;">◀</div>
          <div style="background:#2e3a24; border:1px solid #96C54E; color:#ecfccb; border-radius:999px; display:flex; align-items:center; justify-content:center; font-size:9px; font-weight:700;">押</div>
          <div style="background:#27272a; border:1px solid #38bdf8; border-radius:6px; display:flex; align-items:center; justify-content:center; font-size:11px; color:#bae6fd;">▶</div>
          <div></div>
          <div style="background:#27272a; border:1px solid #38bdf8; border-radius:6px; display:flex; align-items:center; justify-content:center; font-size:11px; color:#bae6fd;">▼</div>
          <div></div>
        </div>
        <!-- Trackpad -->
        <div style="height:102px; background:radial-gradient(circle,#27272a 1px,transparent 1px); background-size:10px 10px; background-color:#1c1c21; border:1px dashed #52525b; border-radius:8px; display:flex; flex-direction:column; align-items:center; justify-content:center; text-align:center; font-size:9.5px; color:#d4d4d8; padding:4px;">
          <strong>トラックパッド</strong>
          <span style="font-size:8.5px; color:#a1a1aa; margin-top:3px;">大まか移動＋<br/>左十字キーで微調整</span>
        </div>
      </div>
      <div style="display:grid; grid-template-columns:1.1fr 1fr 0.9fr; gap:4px; text-align:center; font-size:9.5px; font-weight:700;">
        <div style="background:#2e3a24; border:1px solid #96C54E; color:#ecfccb; padding:7px 0; border-radius:6px;">クリック</div>
        <div style="background:#27272a; border:1px solid #3f3f46; padding:7px 0; border-radius:6px;">ドラッグ保持</div>
        <div style="background:#27272a; border:1px solid #3f3f46; padding:7px 0; border-radius:6px;">母港へ</div>
      </div>
    </div>
  </div>

</div>

---

## 6. ゲーム操作ボタンパッド（仮想入力転送）の技術仕様と安全性設計

### 6.1 設計原則（フェアプレイ・アクセシビリティ重視）

- **厳格な 1:1 入力マッピング**: ユーザーの 1 タップに対して、ゲーム画面上の該当ボタンへ **1 回のクリックイベントのみ** を転送する。自動周回・自動連打・自動判断による操作は一切実装しない。
- **領域線形マッピング（自然座標化）**: 下部パッド上のボタン矩形 $R_{\text{pad}}$ 内でユーザーがタップした相対位置 $(u, v) \in [0, 1]^2$ を、ゲームキャンバス（`1200×720`）上の対応ボタン領域 $R_{\text{game}}$ の内接安全領域（マージン 15% 内側）へ線形写像する：
  $$x_{\text{game}} = x_0 + (0.15 + 0.70 u) \cdot w, \quad y_{\text{game}} = y_0 + (0.15 + 0.70 v) \cdot h$$
  これにより、常に同一の 1 ピクセルへ機械的にクリックが集中することを避け、人間のタップと同等の自然な分布を保つ。

### 6.2 座標変換とイベント注入方式

`1200×720` の論理座標 $(x_{\text{game}}, y_{\text{game}})$ を実際の Android `Game WebView` の物理ピクセル座標へ変換し、ネイティブ `MotionEvent` をディスパッチする。

```kotlin
// VirtualInputInjector.kt (概要)
fun dispatchGameTap(gameWebView: WebView, logicalX: Float, logicalY: Float) {
    // external_init_script.js が設定している 5:3 スケーリングとレターボックスオフセットから計算
    val viewW = gameWebView.width.toFloat()
    val viewH = gameWebView.height.toFloat()
    val scale = minOf(viewW / 1200f, viewH / 720f)
    val offsetX = (viewW - 1200f * scale) / 2f
    val offsetY = (viewH - 720f * scale) / 2f

    val px = offsetX + logicalX * scale
    val py = offsetY + logicalY * scale

    val downTime = SystemClock.uptimeMillis()
    val downEvent = MotionEvent.obtain(downTime, downTime, MotionEvent.ACTION_DOWN, px, py, 0)
    val upEvent = MotionEvent.obtain(downTime, downTime + 45L, MotionEvent.ACTION_UP, px, py, 0)

    gameWebView.dispatchTouchEvent(downEvent)
    gameWebView.postDelayed({
        gameWebView.dispatchTouchEvent(upEvent)
        downEvent.recycle()
        upEvent.recycle()
    }, 45L)
}
```

> [!TIP]
> **なぜ JS の `element.click()` ではなく Android ネイティブ `MotionEvent` 注入を使うのか？**
> 艦これ（PIXI.js / Canvas）はクロスオリジン iframe (`osapi.dmm.com` → `*.kancolle-server.com/kcs2/index.php`) 内で動作しており、DOM クリックよりも **OS レベルの `WebView.dispatchTouchEvent(MotionEvent)`** の方がクロスオリジン制約を受けず、`isTrusted = true` の正規ユーザー入力イベントとして確実に Canvas に届くため。

### 6.3 API 連動シーン推定 (`scene_tracker.rs`) と操作パッド定義

Rust 側の `json_parser` が受信した最新 API パスをもとに、`fusou-mobile-scene-changed` イベントをフロントエンドへ通知し、下部操作パッドの初期候補を切り替える（手動切替も常時可能）。

| 検知 API パス | 推定シーン | 自動選択パッド | 表示する既存データ |
| :--- | :--- | :--- | :--- |
| `/kcsapi/api_port/port` | `port`（母港） | 母港パッド | `DecksComponent`（艦隊） |
| `/kcsapi/api_req_map/start`, `next` | `sortie_map`（出撃・進軍） | 出撃/戦闘パッド | `DecksComponent`（艦隊） |
| `/kcsapi/api_req_sortie/battle` 等 | `battle_day`（昼戦） | 出撃/戦闘パッド | `BattlesComponent`（戦闘） |
| `/kcsapi/api_req_battle_midnight/...` | `battle_night`（夜戦） | 出撃/戦闘パッド | `BattlesComponent`（戦闘） |
| `/kcsapi/api_req_sortie/battleresult` | `battle_result`（戦果） | 出撃/戦闘パッド | `BattlesComponent`（戦闘） |
| `/kcsapi/api_get_member/deck`, `slot_item` | `organize`（編成・改装） | カーソル / 汎用パッド | `DecksComponent`（艦隊） |

> [!NOTE]
> - 艦これの UI 座標定数（`1200×720` 基準の母港 6 ボタン、陣形 6 ボタン、進撃/撤退、夜戦/追撃せず、母港復帰ボタン等）は独立した JSON/TS マップ定義ファイル (`src/mobile/game_button_coords.ts`) に分離し、ゲーム側の UI 更新時にも設定ファイル修正のみで追従できるようにする。また、設定画面に「座標オーバーレイ確認（デバッグ表示）」トグルを用意し、実機でのズレを即座に検証可能にする。
> - 大破進撃ブロック等の専ブラ向け安全ガード機能は現時点のスコープ外とする（将来的に必要になった場合のみ任意設定として追加検討）。

### 6.4 十字キー（D-Pad）によるゲーム画面内フォーカス操作（空間ナビゲーション）

縦画面（モード 2）で十字キーを使って操作したい本来の対象は、下部パッドのボタンだけではなく、**上部ゲーム画面（`1200×720`）上にあるボタン・艦スロット・装備スロット・艦/装備選択リストのどこにフォーカスを合わせるか** である。

これを実現するため、上部 `Game WebView` の上に透過オーバーレイ（`pointer-events: none`）を重ね、**ゲーム画面内の操作対象（ノード）に直接フォーカス枠（`#96C54E`）を描画して十字キーで飛び移る「空間フォーカスナビゲーション」** を実装する。

#### 1. フォーカスノードと空間ナビゲーション構造 (`src/mobile/game_focus_maps.ts`)

```ts
export interface GameFocusNode {
  id: string;
  label: string;
  /** 1200x720 論理座標系でのゲーム内 UI 矩形 */
  rect: { x: number; y: number; w: number; h: number };
  /** 明示的な隣接ノード（省略時は方向別の最短距離ノードへ自動移動） */
  neighbors?: {
    up?: string;
    down?: string;
    left?: string;
    right?: string;
  };
}

export interface GameFocusLayer {
  id: string;        // 例: "remodel_slots", "remodel_equip_list"
  label: string;     // 例: "艦・装備スロット", "装備一覧"
  nodes: GameFocusNode[];
  defaultNodeId: string;
}
```

- **フォーカス枠の投影**: 現在選択中の `node.rect` を `Game WebView` の表示倍率 (`scale`, `offsetX`, `offsetY`) に変換し、ゲーム画面上の該当ボタン／艦スロット／装備枠をそのままハイライト表示する。画面が小さくても「今ゲーム画面の何を選んでいるか」が視認できる。
- **`OK` による確定**: 中央 `OK` ボタンを押すと、フォーカス中ノードの `rect` 内（セクション 6.1 の領域線形マッピング適用）へ `MotionEvent` を送信する。
- **レイヤー切替**: 編成・改装のように「スロットを押すと右側から艦・装備一覧ドロワーが開く」階層 UI では、レイヤー（例：`スロット選択` ⇄ `一覧リスト選択`）を `OK` 連動または下部ボタン（`[スロット]` / `[一覧]` / `[戻る]`）で即座に切り替える。

#### 2. シーン別 ゲーム画面フォーカス対象マップ一覧

| 画面 / シーン | レイヤー構成 | 十字キーでフォーカス移動できるゲーム画面内の要素（`1200×720` 座標） |
| :--- | :--- | :--- |
| **母港 (`port`)** | 単一レイヤー | 6 大メニュー（出撃・編成・補給・改装・入渠・工廠）＋ 上部サブメニュー（戦績・アイテム・模様替え・任務 等） |
| **編成 (`organize`)** | ① 艦隊スロット<br>② 艦一覧ドロワー | ① 艦隊切替タブ (`1..4`)、艦スロット `1〜6`（遊撃 `1〜7`）の「変更」ボタン／艦体領域（ドラッグ入替用）<br>② 艦選択リスト `1〜10 行目`、ページ送り (`<` `1..5` `>`)、ソート/フィルタボタン、決定ボタン |
| **改装・装備換装 (`remodel`)** | ① 艦・装備スロット<br>② 装備一覧ドロワー | ① 艦隊切替 (`1..4`)、艦スロット `1〜6`、**装備スロット `S1`〜`S5` ＋ 補強増設 `SE`**、装備解除 (`×`) ボタン<br>② 装備選択リスト `1〜10 行目`、カテゴリ絞り込み、ページ送り (`<` `>`)、決定ボタン |
| **補給 (`supply`)** | 単一レイヤー | 艦隊切替 (`1..4`)、全艦選択チェック、艦 `1〜6` 個別選択、まとめて補給ボタン |
| **入渠 (`ndock`)** | ① ドック選択<br>② 艦一覧ドロワー | ① 入渠ドック `1〜4` 枠<br>② 艦一覧 `1〜10 行目`、高速修復材トグル、入渠開始ボタン |
| **出撃・海域選択 (`sortie_select`)** | ① 海域・マップ<br>② 艦隊確認 | ① 海域タブ (`1`〜`7`, `Event`)、マップカード (`x-1`〜`x-5`)、決定ボタン<br>② 艦隊切替 (`1..4`)、出撃開始ボタン |
| **出撃・戦闘 (`battle`)** | 単一レイヤー | 陣形 `6 枠`（連合艦隊時は `4 枠`）、進撃 / 撤退、追撃せず / 夜戦突入、画面送り（次へ） |

#### 3. 自由カーソルモード（未定義 UI・精密ドラッグのフォールバック）

- イベント海域の特殊ギミックボタンなど、定型フォーカスマップにない位置を押したい場合は、1 タップで **バーチャルカーソルモード** へ切り替える。
- 右側のトラックパッドをスライドして大まかにクロスヘアを移動した後、**左側の十字キーで上下左右に `8px` 単位（長押しで連続移動）の精密位置合わせ** が可能。
- **クリック**: トラックパッドのタップ、中央 `OK` ボタン、または「クリック」ボタン押下で `dispatchGameTap(gameWebView, cursorX, cursorY)` を実行。
- **ゲーム内ドラッグ（編成の艦入れ替え・スクロールバー操作など）**: 「ドラッグ保持」トグルで `MotionEvent.ACTION_DOWN` を送信した状態を維持し、トラックパッドまたは十字キーで `ACTION_MOVE` を連続送信、解除時に `ACTION_UP` を送信することでゲーム内の精密ドラッグを完全再現する。
- 移動感度（`0.5x` / `1.0x` / `1.5x`）をパッド上部で切替可能にする。

---

## 7. 既存コンポーネントのモバイルレスポンシブ最適化

`packages/FUSOU-APP/src/` の既存コンポーネント資産を最大限活かしつつ、モバイル幅 (`360px〜430px`) での破綻を防ぐ。

| コンポーネント | 現状の課題（デスクトップ前提） | モバイル最適化方針 |
| :--- | :--- | :--- |
| `src/pages/app.tsx` | 上部横並びタブ＋固定デスクトップ構成 | `useMobileLayout()` を導入し、Desktop / Mobile-Mode1 (Drawer) / Mobile-Mode2 (Split + Drawer) の 3 シェルを切替 |
| `src/components/deck_port/deck.tsx` | 11 列フレックス構成（横幅 500px 以上想定） | モード 2 中部パネル用に **`CompactDeckView`**（艦番 + 艦種バッジ + 艦名 + HP バー + Cond の 1 行 28dp 表示、タップで `ComponentShipModal`）を新設。ドロワー内は横スクロールまたは 2 段組レスポンシブ化 |
| `src/components/battles/battles.tsx` | 情報量が多く縦に長い | モード 2 中部パネル用に **`CompactBattleSummary`**（既存 `BattlesComponent` の制空・交戦形態・HP 変動を省スペース表示）を新設 |
| `src/components/ndock/ndocks.tsx` | 通常のリスト表示 | 既存の `ComponentTimer` をそのまま活かし、モバイル幅に合わせた省スペース表示を提供 |
| `src/components/specification_table/*` | 複数列の仮想スクロール表 | ドロワー表示時に `overflow-x-auto` + 左列（艦種・艦名）`sticky left-0` 固定、フィルタモーダルをフルワイド対応 |
| `src/components/ui/titlebar.tsx` | デスクトップ専用 32px タイトルバー | モバイルでは非表示 (`supports_custom_titlebar === false` で既に制御済) とし、代わりに `MobileToolbar` を提供 |
| `src/global.css` | `100vh` ベース | `100dvh`（Dynamic Viewport Height）および `env(safe-area-inset-*)` への対応を追加 |

---

## 8. 段階的実装ロードマップ

### Phase 1: Tauri v2 Android ビルド基盤 & デスクトップ依存の分離（見積: 1〜2 週）

- [ ] `src-tauri/Cargo.toml` のデスクトップ専用クレート (`tray-icon`, `window-state`, `autostart`, `shell`, `discord-rich-presence`) を `#[cfg(not(any(target_os = "android", target_os = "ios")))]` へ整理
- [ ] `src-tauri/tauri.android.conf.json` を追加し、Android 用の逆ドメイン `identifier`（例: `dev.fusou.app`）および `main` ウィンドウ定義を設定
- [ ] `src-tauri/src/lib.rs` の `#[tokio::main]` を同期 `pub fn run()` へリファクタリングし、内部の `tokio::spawn` を `tauri::async_runtime::spawn` へ統一
- [ ] `builder_setup/setup.rs`, `window_event.rs`, `window/*`, `wrap_proxy.rs`, `cmd/native_cmd.rs`, `sequence/launch.rs` の Android 条件分岐実装
- [ ] `packages/FUSOU-PROXY/proxy-https` の Android 対応（`#[cfg(target_os = "android")]` での `webpki-roots` 利用および暗号プロバイダ確認）
- [ ] `pnpm tauri android init` を実行し、Android NDK 向けに `aarch64-linux-android` ビルドを通す
- [ ] Android エミュレータ / 実機で Tauri UI (`index.html`) が起動し、`Settings` / `Logs` 等が動作することを確認

### Phase 2: Android ローカルプロキシ & Game WebView 統合（見積: 2 週）

- [ ] Kotlin 側 `ProxyForegroundService.kt` 実装（プロキシ稼働中の常駐通知とプロセス保護）
- [ ] `GameWebViewController.kt` 実装：
  - Desktop UA 設定、サードパーティ Cookie 許可、`mediaPlaybackRequiresUserGesture = false`
  - `androidx.webkit.ProxyController` による `127.0.0.1:<port>` ルーティング＆バイパスルール設定
  - `onReceivedSslError` でのアプリ内生成ローカル CA ピニング検証
  - `WebViewCompat.addDocumentStartJavaScript` による `external_init_script.js` 注入
- [ ] DMM ログイン → 艦これ起動 → `proxy-https` での `/kcsapi/` 復号・パース → FUSOU UI へのリアルタイム艦隊データ反映を実機検証
- [ ] （外部連携プロキシ専用モード）固定ポート待ち受け設定・`fusou_ca_cert.crt` エクスポート・ヘッドレス常駐通知の実装

### Phase 3: モード 1（フルスクリーン＋左端最小化タブ）実装（見積: 1〜2 週）

- [ ] `MainActivity.kt` に 2 層 WebView レイアウトマネージャ (`MobileLayoutController`) を実装
- [ ] 左端最小化タブレール (`MobileEdgeRail.tsx`) と、閉じている間のネイティブ `UI WebView` 縮小による完全タッチ透過を実装
- [ ] 左スライドオーバードロワー (`MobileDrawerShell.tsx`) ＋ モバイル統合ツールバー（音量・スクショ・リロード・モード切替）実装
- [ ] 横画面での実機操作性・Safe Area（ノッチ/パンチホール）検証

### Phase 4: モード 2（縦画面・上部ゲーム固定＋下部情報＆仮想操作パッド）実装（見積: 2〜3 週）

- [ ] `MobileLayoutController` に縦画面 2 分割モード（上部 `width × 0.6` の `Game WebView` ＋ 下部残余領域の `UI WebView`）および回転連動切替を追加
- [ ] Rust 側 `scene_tracker.rs` 実装（直近 API パスからのシーン推定イベント配信）
- [ ] 中部コンパクト表示（既存 `DecksComponent`, `BattlesComponent`, `NDocksComponent` のモバイル幅適応）の実装
- [ ] 下部仮想ゲームパッド（`VirtualGamepad.tsx`）と `VirtualInputInjector.kt`（領域線形マッピング＋`MotionEvent` 注入）の実装
  - 左側常設十字キー（D-Pad）＋ゲーム画面内フォーカス空間ナビゲーション（`game_focus_maps.ts`：母港・編成・改装/装備枠・装備一覧・補給・入渠・海域・陣形）
  - 透過オーバーレイによるゲーム画面上へのフォーカス枠投影
  - バーチャルカーソル（トラックパッド）モード＋クロスヘア投影＋十字キー微調整＋ゲーム内ドラッグ保持 (`ACTION_DOWN` → `ACTION_MOVE` → `ACTION_UP`)
- [ ] 座標キャリブレーション用デバッグオーバーレイ実装・実機でのボタン位置チューニング

### Phase 5: 仕上げ・品質保証・CI 整備（見積: 1 週）

- [ ] スクリーンショットの Android `MediaStore` 保存対応
- [ ] バックグラウンド復帰時の WebView / プロキシ生存確認・自動復旧フロー
- [ ] `.github/workflows/check_build.yml` への Android クロスコンパイルチェック (`cargo check --target aarch64-linux-android`) 追加検討
- [ ] `packages/FUSOU-APP/DESIGN.md` へのモバイルデザインガイドライン追記

---

## 9. リスクと対策マトリクス

| リスク | 影響度 | 対策 |
| :--- | :---: | :--- |
| **`rustls-native-certs` が Android で上流証明書を検証できない** | 高 | `proxy-https` で `#[cfg(target_os = "android")]` 時に `webpki-roots`（または `rustls-platform-verifier`）を使用するよう Phase 1 で必須対応する。 |
| **`aws-lc-rs` の Android NDK クロスコンパイル失敗** | 高 | `proxy-https` の `hudsucker` / `hyper-rustls` / `RcgenAuthority` の暗号バックエンドを `ring` に統一可能か Phase 1 で最優先検証する。 |
| **端末の WebView バージョンが古く `PROXY_OVERRIDE` 非対応** | 中 | 起動時に `WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE)` を検査し、非対応時は Google Play での「Android System WebView」更新案内モーダルを表示する。 |
| **Android 省電力機能 (Doze / メーカー独自タスクキル) によるプロキシ停止** | 高 | `ForegroundService (dataSync)` の常駐通知を必須化し、復帰時 (`onResume`) に `check_proxy_server_health` を実行して停止していれば自動再起動する。 |
| **ゲーム画面の解像度/レイアウト変更による仮想ボタン座標ズレ** | 中 | 座標定義を外部 JSON/TS テーブル化し、デバッグ用オーバーレイで実機確認できるようにする。また、バーチャルカーソルモードを常にフォールバックとして提供する。 |
| **Android WebView のメモリ圧迫によるゲームリロード（猫エラー）** | 高 | モード 1・モード 2 切替時に `Game WebView` のインスタンスを再生成せず、同一 `WebView` の `LayoutParams`（位置とサイズ）のみを変更する。詳細ドロワー内の未表示タブは SolidJS の `<Show>` で DOM をアンマウントしてメモリを節約する。 |

---

## 10. 検証計画

1. **プロキシ疎通テスト**:
   - Android 実機（Android 12〜15）で DMM ログイン → 艦これ母港表示 → `api_port/port`, `api_req_sortie/battle` が復号・パースされ、`FUSOU-APP` の艦隊・資材・戦闘ログがリアルタイム更新されること。
   - 不正証明書（ローカル CA 以外の自己署名証明書）を返した際に `onReceivedSslError` が確実に `handler.cancel()` で拒否すること。
2. **モード 1（横画面）テスト**:
   - 左端タブ収納状態で、ゲーム画面の全領域（特に左端付近）のタップが遅延なく反応すること。
   - 左端スワイプ／タップでドロワーが開き、`Fleet / Ship / Equip / Quest / Settings` が破綻なく閲覧でき、バックドロップタップで即座に閉じてゲームがリロードされないこと。
3. **モード 2（縦画面）テスト**:
   - 端末縦持ち時にゲーム画面が上部 `5:3` で固定され、下部パッドの母港 6 ボタン・陣形ボタン・次へボタンが 1 タップで確実に反応すること。
   - バーチャルカーソルモードで編成・装備換装の細かい UI を指で隠さず正確にクリック・ドラッグできること。
   - 縦⇔横の画面回転を繰り返しても `Game WebView` のセッションが切れずリロードされないこと。
