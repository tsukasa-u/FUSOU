# FUSOU WebView メモリ消費削減および非 Rust 領域パフォーマンス最適化 実装計画書

作成日: 2026-11-30  
前提コミット: `acd807cd` (`perf(rust): configure strict Clippy and optimize clones and allocations across workspaces`)  
対象範囲: `FUSOU-APP`（Tauri WebView2 / WebKitGTK + SolidJS + Vite + IPC）、`FUSOU-WEB`（Astro + Hono Cloudflare Worker + SolidJS/React）、`fusou-compaction-core`、`fusou-compaction-trigger`、`FUSOU-WORKFLOW`、`fusou-datasets`

---

## 目次

1. [エグゼクティブサマリー（背景・現状ベースライン・目標 KPI）](#1-エグゼクティブサマリー背景現状ベースライン目標-kpi)
2. [【最優先】`FUSOU-APP` WebView メモリ削減 & フロントエンド/IPC 最適化設計](#2-最優先fusou-app-webview-メモリ削減--フロントエンドipc-最適化設計)
3. [`FUSOU-WEB`（Cloudflare Worker & クライアント）最適化設計](#3-fusou-webcloudflare-worker--クライアント最適化設計)
4. [データ基盤（`fusou-compaction-*` / `FUSOU-WORKFLOW` / `fusou-datasets`）最適化設計](#4-データ基盤fusou-compaction--fusou-workflow--fusou-datasets最適化設計)
5. [段階的実装ロードマップ（Phase 1〜5）](#5-段階的実装ロードマップphase-15)
6. [計測・検証プロトコルと受け入れ基準](#6-計測検証プロトコルと受け入れ基準)
7. [参考公式ドキュメント](#7-参考公式ドキュメント)

---

## 1. エグゼクティブサマリー（背景・現状ベースライン・目標 KPI）

コミット `acd807cd` において、Rust 両ワークスペース（全 17 クレート）への厳格 Clippy 設定導入および `.clone()`・`Vec`・スタックサイズの大幅削減を完了した。次のボトルネックは、**デスクトップアプリ常駐メモリの大部分を占める WebView（Chromium / WebView2）および TypeScript / Astro / Cloudflare Workers / Python 領域**にある。

コードベースの網羅的調査により、`FUSOU-APP` 側では「長時間起動するほど WebView RAM が増え続ける**明確なメモリリーク**」と「起動直後から常駐・二重読み込みされる**構造的オーバーヘッド**」が特定され、`FUSOU-WEB`・コンパクション基盤側でも O(N²) の R2 転送や多重バッファコピー、巨大なクライアントバンドルが確認された。

```mermaid
flowchart TD
    subgraph App["FUSOU-APP (Tauri + Multi-WebView)"]
        Ext["external WebView (艦これ/DMM)\n・external_init_script.js 強参照Setリーク\n・全フレーム 1s/1.5s-5s ポーリング & postMessage嵐"]
        Chrome["chrome WebView (32px タイトルバー)\n・646KB JS + 184KB CSS + Noto Sans JP 二重読込"]
        Main["main WebView (SolidJS UI)\n・全9タブ class=hidden 常駐マウント\n・LogViewer 無制限蓄積 & O(N²) 更新\n・不変マスター Proxy化 & Cells 古キー残留"]
        RustIPC["Rust (Tauri Backend)\n・Release で devtools 有効\n・非表示時 TrySuspend/LowMemory 未使用\n・LOG_EVENT 全 WebView ブロードキャスト"]
    end

    subgraph Cloud["FUSOU-WEB / Compaction / Workflow"]
        WebWorker["FUSOU-WEB Worker (4.19 MB)\n・R2 0..startByte O(N²) 過剰取得\n・Brotli quality 11 & 二重 JSON.parse"]
        WebClient["FUSOU-WEB Client (JS 3.65 MB / CSS 889 KB)\n・SchemaGraph 1.7MB JSON 静的同梱 + ELK 1.4MB\n・CSS 313KB × 2 重出力"]
        Compaction["compaction-core / trigger / workflow\n・Avro 文字列ごと TextDecoder + slice\n・mergeAvroOCF 最大6重コピー\n・Turso N+1 INSERT"]
    end

    RustIPC -->|"emit / emit_to"| Main
    RustIPC -->|"emit (不要ブロードキャスト)"| Chrome
    RustIPC -->|"init_script (all_frames)"| Ext
```

### 1.1 現状の定量ベースラインと目標

| 領域 | 現状の計測・観測値 | 主原因 | 最適化後の目標 |
| --- | --- | --- | --- |
| `FUSOU-APP` クライアント JS | **646 KB**（単一チャンク）× `main` / `chrome` 二重読込 | ルート未分割、`design-system.tsx`（236 KB）と `debug.tsx` の本番混入、`chrome` 専用エントリ未分離 | `chrome`: **< 30 KB** / `main` 初期: **< 250 KB**（ルート遅延分割） |
| `FUSOU-APP` クライアント CSS | **184 KB** × `main` / `chrome` 二重読込 + Noto Sans JP 二重読込 | `global.css` 共用、重複 `<style>` 注入 | `chrome`: **< 15 KB** / Google Font 読込の一本化 |
| `FUSOU-APP` WebView 常駐メモリ | 3 WebView2 同時常駐・長時間プレイで単調増加 | `external_init_script.js` 強参照 `Set` リーク、全 9 タブ常駐、`logStore` 上限なし、非表示時未サスペンド | 長時間プレイ時のリークゼロ化、通常/トレイ収納時 WebView RAM **30〜50% 削減** |
| `FUSOU-WEB` クライアント JS / CSS | JS **3,648 KB** / CSS **888.5 KB**（313 KB × 2 重出力） | `SchemaGraph` 静的 JSON 1.7 MB + ELK 1.4 MB、Chart.js 全登録、Tailwind `@source` 未制限 | 初期ロード JS **50% 以上削減**、CSS 重複解消で **半減以下** |
| `FUSOU-WEB` Worker バンドル & メモリ | **4,186 KB**、R2 `0..startByte` 取得で 128 MB OOM リスク | `/docs` 未プリレンダリング（1,044 KB 同梱）、OCF ヘッダ過剰取得 | 静的ページプリレンダリング、R2 レンジ取得を **O(1)（8〜16 KB）** + ストリーム化 |
| `fusou-compaction-*` / `FUSOU-WORKFLOW` | `mergeAvroOCF` 最大 **6 重コピー**、全期間 RAM 保持、Turso N+1 | `.slice()` 多用、毎文字列 `new TextDecoder()`、直列 Worker 経由取得 | ゼロコピー `.subarray()`、1〜2 パス結合、並列 R2 直接レンジ読込、Turso バッチ INSERT |

---

## 2. 【最優先】`FUSOU-APP` WebView メモリ削減 & フロントエンド/IPC 最適化設計

### 2.1 [P0] ゲーム WebView 注入スクリプト（`external_init_script.js`）の強参照リーク根絶 & ポーリング廃止

#### 現状の問題点
- **対象ファイル**:
  - `packages/FUSOU-APP/src-tauri/src/window/scripts/external_init_script.js` (L51-52, 96, 183, 213, 240, 351-355, 382-402, 422-443, 633-652, 1601-1602, 1779-1800)
  - `packages/FUSOU-APP/src-tauri/src/window/combined.rs` (L391)
  - `packages/FUSOU-APP/src-tauri/src/window/external.rs` (L1993)
- **具体的なメカニズム**:
  1. **音声・メディアオブジェクトの強参照リーク**: Windows WebView2 の 0〜100% 音量制御のため、`activeFusouGainNodes = new Set()` と `activeFusouMediaElements = new Set()` にすべての `GainNode`、`new Audio()`、`<audio>` / `<video>` を追加しているが、**一度も削除されない**。艦これの長時間プレイでは数千件のボイス・SE・BGM オブジェクトが生成されるため、対応する `HTMLAudioElement` と Chromium 内部のオーディオデコード/メディアバッファが GC されず、セッション中ずっと WebView2 のメモリを圧迫し続ける。
  2. **全フレームでの 1 秒ポーリング**: スクリプトは `.initialization_script_for_all_frames(...)` でトップフレームと全サブフレーム（DMM 外枠・ゲーム本体・広告枠等）に注入されており、各フレームで `setInterval(() => applyVolumeToPage(...), 1000)` が毎秒発火し、肥大化し続ける `Set` 全件走査と `document.querySelectorAll("audio, video")` を繰り返す。
  3. **フレーム間 `postMessage` ストーム**: 各サブフレームが `syncWithTop()` を最初の 30 秒間は 1.5 秒ごと、以降も**永久に 5 秒ごと**実行し、毎回 2〜4 通の `postMessage`（`fusou-register-frame`, `fusou-get-volume`）を送信。トップフレームが `fusou-set-volume` を返すと、サブフレームがさらに配下の全 `window.frames` と `iframe` へ再ブロードキャストする。
  4. **無制限サブツリー `MutationObserver`**: `document.body` に対し `{ subtree: true, childList: true }` で同期的に `applyLayout()`（複数回の `getElementsByTagName` + スタイル書換）を実行している。
  5. **タイトルバー再生成時のイベントリスナーリーク**: `injectTitlebar()`（L1601-1602）が `window.addEventListener("mouseup"/"touchend", stopDrag)` を解除せずに再登録し得る。

#### 実装設計
1. **`WeakRef` ベースの追跡と自動解放**:
   - `activeFusouGainNodes` / `activeFusouMediaElements` に `WeakRef` を格納し、要素自身への重複登録防止には `WeakSet` を併用する。
   - `HTMLMediaElement` に対しては `ended` / `error` イベント（`{ once: true }`）で参照を外すか、音量適用ループ時に `ref.deref()` が `undefined` のエントリを即時 `delete` する。さらに `GainNode` については `AudioContext` 単位で 1 個の `masterGain` のみ（`WeakRef<GainNode>`）を保持し、`AudioContext.state === "closed"` になった参照を即座に破棄する。
2. **1 秒ポーリングおよび 5 秒 `syncWithTop` の廃止（イベント駆動化）**:
   - `HTMLMediaElement.prototype.play` / `volume` フックおよび `AudioContext` フックが生成・再生時に現在の `fusouCurrentVolume` / `fusouIsMuted` を適用するため、毎秒の `setInterval` 走査は不要。
   - サブフレームの音量同期は、① 初期化時に 1 回だけ `fusou-get-volume` を問い合わせ（応答受信または最大 3 回リトライで停止）、② 以降はユーザーが音量変更した時のみトップフレームから `fusou-set-volume` を 1 回プッシュする設計にする。
3. **`MutationObserver` のスロットリング/対象限定**:
   - `applyLayout()` の呼び出しを `requestAnimationFrame`（または 100ms デバウンス）で集約し、`#game_frame` / 対象コンテナ検出後は広範な `subtree: true` 監視を解除または最小スコープへ縮小する。
4. **`AbortController` によるタイトルバーリスナー管理**:
   - `injectTitlebar()` の再実行前に前回の `AbortController.abort()` を呼び、`mouseup` / `touchend` / `mousemove` リスナーの重複登録を構造的に防止する。

---

### 2.2 [P0] マルチ WebView ライフサイクル最適化 & WebView2 省メモリ API 導入

#### 現状の問題点
- **対象ファイル**:
  - `packages/FUSOU-APP/src-tauri/src/window/combined.rs` (L270-296, 386-408, 429-444)
  - `packages/FUSOU-APP/src-tauri/src/window/external.rs` (L1970-2009)
  - `packages/FUSOU-APP/src-tauri/src/builder_setup/window_event.rs` (L93-99)
  - `packages/FUSOU-APP/src-tauri/src/window/common.rs` (L4-12)
  - `packages/FUSOU-APP/src-tauri/Cargo.toml` (L23)
- **具体的なメカニズム**:
  1. 結合モードでは `chrome`（32px タイトルバー）・`main`・`external` の **3 つの WebView2 インスタンス**が常時稼働する。分離モードでも `transparent(true)` 付きの 2 ウィンドウが稼働する。
  2. トレイ収納時（`window_event.rs:93-99` の `window.hide()`）やゲームペイン非表示時（`combined.rs:429-444` の `game_wv.hide()`）に、WebView2 のメモリ削減 API を一切呼んでいない。
  3. `packages/FUSOU-APP/src-tauri/Cargo.toml:23` で `tauri = { version = "2.9.5", features = ["tray-icon", "devtools", "unstable"] }` と指定されており、**Release ビルドでも DevTools サポートが有効化**されている。

#### 実装設計（Microsoft 公式 WebView2 ガイドライン準拠）
Microsoft Learn 公式ドキュメントに基づき、`TrySuspend`/`Resume` と `SetMemoryUsageTargetLevel` は**同一 WebView に対して混在させない**（混在するとサスペンド中のレベル変更が無視される等、状態不整合が起きる）方針とし、WebView の役割に応じて使い分ける：

| WebView | 非表示時（トレイ収納 / ペイン非表示）の戦略 | 復帰時（表示 / フォーカス） | 理由 |
| --- | --- | --- | --- |
| **`chrome`**（32px タイトルバー） | `ICoreWebView2_3::TrySuspend()`<br>（※ `IsVisible = FALSE` 確認後に呼ぶ） | `ICoreWebView2_3::Resume()`<br>（自動的に `NORMAL` 復帰） | 非表示中にバックグラウンド処理が不要なため、プロセスを完全サスペンドして最大限メモリを解放できる。 |
| **`main`**（アプリ本体 UI） | `ICoreWebView2_19::SetMemoryUsageTargetLevel(LOW)` | `SetMemoryUsageTargetLevel(NORMAL)` | トレイ収納中も Rust からの艦これ更新イベント受信・状態反映を止めずにワーキングセットをトリミング/スワップアウトできる。 |
| **`external`**（艦これゲーム画面） | ペイン非表示時・トレイ収納時:<br>`SetMemoryUsageTargetLevel(LOW)`<br>（※ `TrySuspend()` はデフォルト使用しない） | `SetMemoryUsageTargetLevel(NORMAL)` | `TrySuspend()` は JS タイマー・通信を止めるため DMM セッションやゲーム進行に影響するリスクがある。`LOW` なら通信/タイマーを維持しつつメモリ圧迫を緩和できる。 |

- **追加変更**:
  1. **Release から `"devtools"` feature を分離**: `packages/FUSOU-APP/src-tauri/Cargo.toml` に `[features] devtools = ["tauri/devtools"]` を定義し、デフォルト依存から `"devtools"` を外す（開発時のみ `--features devtools` または `dev` ビルド構成で有効化）。
  2. **非結合ウィンドウの不要な透過コスト見直し**: `common.rs:9` の `transparent(true)` は CSS 角丸が不要な環境や結合モード親ウィンドウでコンポジタメモリを増やすため、必要最小限の適用にとどめる。
  3. **WebView2 ブラウザ引数の検証**: `WebviewBuilder::additional_browser_args` での省メモリ関連フラグ（例: 不要なバックグラウンド機能無効化）は、DMM / 艦これの Canvas/WebGL・音声再生に副作用がないことを実機検証した上で最小限のみ採用する。

---

### 2.3 [P0] `chrome` WebView の超軽量エントリ分離 & Vite コード分割

#### 現状の問題点
- **対象ファイル**:
  - `packages/FUSOU-APP/src/main.tsx` (L5-14, 144-162, 198-205)
  - `packages/FUSOU-APP/src/pages/design-system.tsx` (5,127 行 / 236 KB)
  - `packages/FUSOU-APP/vite.config.ts` (L27-95)
  - `packages/FUSOU-APP/src/global.css` (L1-5)
  - `packages/FUSOU-APP/src/pages/start.tsx` (L195), `location.tsx` (L7, 10)
- **具体的なメカニズム**:
  1. `main.tsx` が全 8 ページを静的 `import` しており、**5,127 行（236 KB）の社内確認用 `design-system.tsx`** と開発専用 `debug.tsx` まで本番の単一 JS チャンク（**646 KB**）に同梱されている。
  2. 結合モードの 32px タイトルバー（`index.html?surface=chrome`）も `main.tsx` を起動するため、**646 KB JS + 184 KB CSS + 数 MB の Noto Sans JP フォント**を `main` WebView と二重にパース・メモリ展開している。
  3. `start.tsx:195` や `location.tsx:7, 10` が `@solidjs/router` の `useNavigate()` ではなく `window.location.href` で遷移するため、画面遷移のたびに WebView ドキュメント全体が再ロードされる。

#### 実装設計
1. **`chrome` 専用マルチエントリポイントの作成**:
   - `packages/FUSOU-APP/chrome.html` と `packages/FUSOU-APP/src/chrome-main.tsx` + 最小限の `src/chrome.css` を新設し、`vite.config.ts` の `build.rollupOptions.input` に `{ main: "index.html", chrome: "chrome.html" }` を登録。
   - `combined.rs:274` の URL を `WebviewUrl::App("chrome.html".into())` に変更。
   - `chrome` 側では `@solidjs/router`・全ゲームデータ Provider・`design-system`・Noto Sans JP Web フォントを読み込まない（システム UI フォント＋タイトルバー操作ボタンのみ → JS < 30 KB, CSS < 15 KB）。
2. **ルート単位の `lazy()` 分割 & 開発ページの完全除外**:
   - `main.tsx` の各ページを SolidJS 標準の `lazy(() => import("./pages/..."))` へ移行。
   - `design-system.tsx` と `debug.tsx` は `if (import.meta.env.DEV)` 配下でのみルート登録し、本番ビルドからツリーシェイクで完全除外する（これだけで生ソース 236 KB 以上が削減）。
3. **SPA ナビゲーション統一**:
   - `start.tsx:195` と `location.tsx:7, 10` の `window.location.href = ...` を `useNavigate()` に置換し、WebView リロードによるヒープ再構築・フォント再取得を廃止する。

---

### 2.4 [P0] 全 9 タブの `<Show>` 遅延マウント & `LogViewerComponent` 全面改修

#### 現状の問題点
- **対象ファイル**:
  - `packages/FUSOU-APP/src/pages/app.tsx` (L185-276), `start.tsx` (L435-459)
  - `packages/FUSOU-APP/src/components/logger/log-viewer.tsx` (L40-42, 79-83, 124-138, 155-172, 207-242, 314-350)
  - `packages/FUSOU-APP/src-tauri/src/builder_setup/logger.rs` (L24, 83-95, 100-106)
  - `packages/FUSOU-APP/src/components/settings/{config_editor.tsx,font_picker.tsx,data_collection_status.tsx}`
- **具体的なメカニズム**:
  1. `app.tsx` の全 9 タブ（`Fleet`, `Ship`, `Equip`, `Item`, `Quest`, `Uploads`, `Settings`, `Logs`, `Policy`）が `class="hidden"` で起動直後から全マウントされる。その結果、ユーザーが一度も開いていないタブの副作用が起動時にすべて実行される：
     - `config_editor.tsx:209-212`: `get_app_configs`（`app.tsx:119` と重複）＋ OS 全フォント列挙 `list_system_fonts`（Windows GDI `EnumFontFamiliesExW`）
     - `font_picker.tsx:57-84`: 350ms 後に重複 Google Font プレビュー `<style>` を `<head>` に注入
     - `data_collection_status.tsx:345-348`: 4 本の IPC コマンド実行
     - `set_window.tsx:44-99`: 約 34 個の `<dialog>` フィルタモーダル DOM 常駐
  2. `LogViewerComponent`:
     - Rust 側 `logger.rs:85` が `self.app_handle.emit(LOG_EVENT, &visitor)` で**全 WebView へブロードキャスト**し、UI で未使用の `metadata: Some(format!("{metadata:?}"))` までシリアライズしている。
     - フロント側 `logStore` に件数上限がなく、起動時間に応じて無限増加。
     - `reloadLogs()`（L170-172）が `allLogs.forEach(addLogEntry)` で `batch()` なしに 1 件ずつ追加するため、10,000 件ロード時に 10,000 回のリアクティブ再計算（`uniqueTargets` O(N) × `filteredLogs` O(N) ≒ 5,000 万回走査）＋ 20,000 回の `setTimeout` が発火。
     - `class="hidden"` 状態では `scrollHeight === clientHeight === 0` のため `vlistScrollElement` が未確定のままになり、**ログが 1 件届くたびに全サブツリーで `window.getComputedStyle(el)` を実行**している。

#### 実装設計
1. **タブの条件付きマウント（`<Show>`）**:
   - `app.tsx` / `start.tsx` の非アクティブタブを `<Show when={activeTab() === "..."}>` に切り替え、開かれているタブのみ DOM とリアクティブ購読を保持する（状態保持が必要な軽量フィルタ値のみ親または軽量シグナルに逃がす）。
   - `Fleet` タブを初期表示とし、`Settings` / `Logs` / `Uploads` / `Ship` / `Equip` / `Item` / `Quest` / `Policy` はタブ切替時にオンデマンドでマウント＆データ取得する。
2. **`LogViewerComponent` & `logger.rs` の省メモリ化**:
   - **Rust 側 (`logger.rs`)**:
     - `emit(...)` → `emit_to("main", ...)` に限定（さらに `LOG_STREAM_ENABLED: AtomicBool` を導入し、Logs タブが開いている間だけリアルタイム push する設計にすれば通常時の IPC は 0 件）。
     - `MessageVisitor` からフロント未使用の `metadata` フィールド生成を省略（または `#[cfg(debug_assertions)]` 限定）。
     - `MAX_LOGS` の妥当性見直し（メモリ上は 2,000〜5,000 件に絞り、それ以上は既存のローリングログファイルを参照）。
   - **フロント側 (`log-viewer.tsx`)**:
     - `logStore` に上限キャップ（例: `MAX_UI_LOGS = 2000`）を設定し、超過分は先頭から削除。
     - `reloadLogs()` は `setLogStore(entries.slice(-MAX_UI_LOGS))` の**単一バッチ置換**に変更し、`addLogEntry` 連打による O(N²) と 20,000 `setTimeout` を根絶。
     - `vlistScrollElement` 探索の `getComputedStyle` 全走査は `VList` の ref または単一既知クラス参照に置き換え、スクロール追従タイマーは単一 `requestAnimationFrame` に集約。

---

### 2.5 [P1] Rust → WebView IPC 最適化 & SolidJS ストア設計修正

#### 現状の問題点
- **対象ファイル**:
  - `packages/FUSOU-APP/src-tauri/src/json_parser.rs` (L58-139)
  - `packages/FUSOU-APP/src-tauri/src/cmd/tauri_cmd.rs` (L40-186)
  - `packages/FUSOU-APP/src/utility/provider.tsx` (L70-926)
- **具体的なメカニズム**:
  1. **未使用イベントの無駄なシリアライズ送信**: `json_parser.rs:96-98` の `SET_KCS_LOGS`、`111-118` の `SET_KCS_MST_EQUIP_EXSLOT_SHIPS` / `SET_KCS_MST_EQUIP_SHIPS` はフロント側で購読されていないのに毎回送信されている。また起動時に `get_mst_useitems`（`tauri_cmd.rs:129-138`）と `get_mst_useitem_metas`（L141-146）が `SET_KCS_MST_USE_ITEM_METAS` を二重送信している。
  2. **不変マスターデータの過剰 Proxy 化**: `MstShips`（1,500+ 件）、`MstSlotItems`（600+ 件）、`MstStypes`、`MstUseItems`、`MstMissions` などはセッション中ほぼ変化しないのに、`createStore` + 再帰的 `reconcile()` で数万個の JS Proxy オブジェクトを生成している。
  3. **非 `reconcile` ストアの古キー残留リーク**: `CellsContextProvider`（`provider.tsx:812`）、`DeckBattlesProvider`（L776）、`AirBasesBattlesProvider`（L905）は `setData(event.payload)` を `reconcile()` なしで呼んでいる。SolidJS の `setStore(obj)` はディープマージのため**前回出撃のキーが消えず永続蓄積する**。`ship_list.tsx:121-130` / `equipment_list.tsx:112-119` の `check_name` ストアも解体済み艦娘・装備 ID が残り続ける。
  4. **モジュール共有デフォルト値の直接ミューテーション**: `provider.tsx:71, 130, 166` 等がインポートした定数 `default_*` オブジェクトをそのまま `createStore()` に渡している。

#### 実装設計
1. **未使用/重複 IPC の削減**:
   - フロント未購読の `SET_KCS_LOGS`、`SET_KCS_MST_EQUIP_EXSLOT_SHIPS`、`SET_KCS_MST_EQUIP_SHIPS` の emit を停止（必要になった時点でコマンド取得へ）。
   - `get_mst_useitems` の二重 `SET_KCS_MST_USE_ITEM_METAS` emit を削除。
   - 起動時 17 本並列 `get_*` コマンドのうち、初期表示（Fleet）に必須でないものはタブ展開時に取得するか、単一初期スナップショットコマンドでまとめて返却（`invoke` 戻り値で直接受け取り、`emit_to` 往復を削減）。
2. **ストア種類の適正化**:
   - 不変マスターテーブル（`Mst*`）は深い Proxy を張らない `createSignal<MstShips>(defaultValue, { equals: false })` に切り替え、Proxy 生成メモリと `reconcile` の再帰探索コストをゼロ化。
   - `Cells` / `DeckBattles` / `AirBasesBattles` は `setData(reconcile(event.payload))`（または `createSignal` 置換）に変更し、過去出撃データのキー残留リークを根絶。
   - `createStore` 初期値には毎回新しいオブジェクト（`structuredClone` またはファクトリ関数 `createDefault*()`）を渡す。

---

### 2.6 [P1〜P2] コンポーネント描画最適化・リスナー/タイマーリーク修正・スクショ一時メモリ削減

| 項目 | 対象ファイル・行 | 問題 | 修正内容 |
| --- | --- | --- | --- |
| **`async onMount` 内 `onCleanup` バグ** | `packages/FUSOU-APP/src/main.tsx:71-133` | `await` 後に `onCleanup()` を呼んでおり SolidJS のリアクティブオーナー外で無視され、Tauri/window リスナーがリークする。 | `onMount` 同期スコープ内で `let unlisten; onCleanup(() => unlisten?.());` と登録し、`await` 解決後に `disposed` 判定して即解除するパターンへ修正。 |
| **常時稼働 1 秒グローバルクロック** | `packages/FUSOU-APP/src/utility/timer.ts:188-210` | `document.hidden`（トレイ収納）や全タイマー停止中でも毎秒 `setSharedNow` を発火し、`NDocksComponent` や全 `ComponentTimer` メモを起こす。 | `visibilitychange` 監視 + アクティブ購読者カウント（参照カウント > 0 かつ `!document.hidden` の時だけ `setInterval` 起動）へ変更。 |
| **`ShipList` / `EquipmentList` 重複計算** | `ship_list.tsx:106-375`<br>`equipment_list.tsx:87-361`<br>`get_data_set.tsx:243-301`<br>`set_window.tsx:616-620` | 帰投ごとに全 200〜600 隻の装備マップを新規構築。カテゴリ表示/非カテゴリ表示の両方のソート・行生成を毎回同時実行し、`sort` 比較関数内でシグナル読込、検索入力は未デバウンス。 | ① 装備詳細マップはモーダル展開時のみ遅延構築、② 現在表示中のモード（カテゴリ有無）のみメモ計算、③ 比較関数外でソートキー事前取得、④ 検索入力に 150ms デバウンス導入。 |
| **非仮想化リストの DOM 全再構築** | `items.tsx:47-68`<br>`item_shelves.ts:118-265`<br>`quests.tsx:61-126`<br>`font_picker.tsx:330-367` | 毎更新時に新オブジェクト配列を返して `<For>` が全行 DOM を破棄再生成。`item_shelves.ts` は `slot_items` 2,500 件を二重走査。`font_picker` は OS 全フォント 300〜600 件を非仮想化＆インライン `font-family` で描画し DirectWrite/Blink が大負荷。 | `item_shelves.ts` を単一パス集計化、`items` / `quests` は ID ベース安定化または `VList` 仮想化、`font_picker` のシステムフォント一覧に既存の `virtua` (`VList`) を適用。 |
| **`deck.tsx` / `air_bases.tsx` / SVG アイコン** | `deck.tsx:122-261`<br>`air_bases.tsx:47-77`<br>`ui/icons/{ship,equipment}.tsx` | `deck.tsx` が `createMemo` 内で JSX 要素配列を構築（L245 に O(N²) `.find()`）。`air_bases.tsx` はローカル配列に JSX 生成しつつ空配列 `[]` を push するバグ。アイコンのモジュールトップレベル `<path>` は SolidJS で単一 DOM ノードが移動してしまう。 | `deck.tsx` はプリミティブな状態値のみメモ化し描画はテンプレート側 `<Switch>`/`<For>` に移行＋船 ID の Map 索引化。`air_bases.tsx` バグ修正。アイコン部品は関数コンポーネント化。 |
| **スクロール監視 `MutationObserver`** | `scroll_controls.tsx:272-320` | `VList` 全体の `childList`/`subtree` を監視し、スクロール時の仮想行リサイクルのたびに `querySelector` を実行。 | 既知の `VList` コンテナ ref 取得後は `observer.disconnect()` する。 |
| **スクショ二重 PNG デコード** | `src-tauri/src/window/external.rs:668-761, 962-1029` | Windows スクショ時に PNG デコード→クロップ→PNG エンコード→クリップボード転送で再度 PNG デコード（高 DPI で一時 30〜50 MB スパイク）。 | クロップ後の RGBA バッファから「ファイル保存用 PNG エンコード」と「クリップボード転送用 RGBA 渡し」を分岐させ、デコードを 1 回に削減。 |
| **不要なグローバル `app.emit`** | `host.rs:241`, `external.rs:1139` | レイアウト変更やスクショ状態を `external` WebView にもブロードキャスト。 | `emit_to("main", ...)` / `emit_to("combined-chrome", ...)` に限定。 |

---

## 3. `FUSOU-WEB`（Cloudflare Worker & クライアント）最適化設計

### 3.1 [P0] R2 プレフィックス O(N²) 過剰取得の解消とストリーミング化
- **対象**:
  - `packages/FUSOU-WEB/src/server/routes/internal_compaction.ts` (L437-464: `/fetch-block-ocf`)
  - `packages/FUSOU-WEB/src/server/routes/data_loader.ts` (L1151-1185: `GET /download?block_id=...`)
- **問題**: OCF ヘッダ（約 1 KB）を読むためだけに `{ range: { offset: 0, length: startByte } }` を取得しており、アーカイブ後半のブロック（`startByte` が数十 MB）では毎回ファイル先頭から数十 MB を読み出して O(N²) R2 転送と Worker 128 MB OOM を招く。さらに `data_loader.ts:1172-1176` は `headerLength` で切り詰めず `[0..startByte]` 全体を `dataBytes` に連結している。
- **対策**:
  1. ヘッダ取得は固定レンジ `{ offset: 0, length: Math.min(startByte, 16384) }`（不足時のみ拡張リトライ）とし、データブロック取得と `Promise.all` で並列実行。
  2. `parseOcfHeader(prefix).bodyOffset` で厳密にヘッダ長を切り出す（`data_loader.ts` のバグ修正含む）。
  3. 巨大結合 `Uint8Array` を作らず、`ReadableStream` で `[headerBytes, dataObject.body]` を連結してストリーム応答する。

### 3.2 [P0] Cloudflare Worker の CPU / メモリ / キャッシュ順序最適化
- **対象**:
  - `packages/FUSOU-WEB/src/server/routes/battle_data.ts` (L2-15, 4051-4193)
  - `packages/FUSOU-WEB/src/server/utils/ship-growth-snapshots.ts` (L123-165), `routes/ship_growth.ts` (L2850-2885)
  - `packages/FUSOU-WEB/src/server/routes/synergy.ts` (L259-281, 367-386)
  - `packages/FUSOU-WEB/src/server/routes/assets.ts` (L902, 961, 1026, 1072-1165)
- **対策**:
  1. **Brotli 品質とデコード判定の適正化**: `/internal/rebuild-detail-snapshots` の `brotliCompressAsync` に `BROTLI_PARAM_QUALITY: 5`（デフォルト 11 は CPU 50〜100 倍重い）を指定。`decompressSnapshotPayload` 系で `.json.br` バイナリに対し毎回 `JSON.parse` を試みて例外発生させ、さらに展開後に破棄目的で再 `JSON.parse` する無駄を撤廃（拡張子・Content-Encoding または先頭バイト `{`/`[` 判定に統一）。
  2. **ループ内マスター取得のキャッシュ化**: `battle_data.ts:4108-4111` で出撃ごとに再取得している `mst_ship` / `mst_slotitem` をピリオド単位でキャッシュ。
  3. **早期 304 / Cache API チェック**: `synergy.ts` は D1 から `manifest.content_hash` を取得した直後（1.54 MB R2 取得・展開・SHA-256 検証の前）に `If-None-Match` を評価して 304 返却。`ship_growth.ts:2852-2884` は R2 取得前に `caches.default.match(cacheKey)` を実行し、R2 の既検証済み JSON スナップショットを `JSON.parse`→Zod→`JSON.stringify` せずにパススルー返却。
  4. **R2 アセットのストリーム応答**: `assets.ts` の `await r2Object.arrayBuffer()` を `r2Object.body` 直接ストリーミング（`Content-Length: r2Object.size`）へ変更し、アイコンフレーム API にも ETag / Cache API を導入。

### 3.3 [P1] クライアント JS（3.65 MB）& CSS（889 KB）バンドル削減
- **SchemaGraph ページ（JS 2.55 MB 集中箇所）**:
  - `SchemaGraph.tsx:46, 54-69`: `endpoints_by_group.json`（1,015 KB）と全 5 版 `db_v*.json`（692 KB, `eager: true`）の静的バンドル＆初期全量 Zod パースを廃止し、選択されたバージョン/グループのみ静的アセットから遅延 `fetch`。
  - `schemaGraphLayout.ts:35`: メインスレッド実行の `elk.bundled.js`（1,414 KB）を `elk-worker.min.js`（Web Worker）へ移行。
- **Chart.js / タブ / 外部 CDN の最適化**:
  - `ShipGrowthPanel.tsx:16-59`: `Chart.register(...registerables)` を使用中の `LineController`, `LineElement`, `PointElement`, `LinearScale`, `Tooltip`, `Legend` 等の個別登録に変更。
  - `BattlesDashboard.tsx` / `BattleSourceSwitcher.tsx`: 4 タブおよびローカル AVRO ワーカー周りを `lazy()` 分割。
  - `SimulatorTabManager.tsx:11-25`: `html-to-image`（`image-capture.ts:3`）を `#btn-save-image` クリック時の動的 `import()` へ移動し、モーダル群も遅延化。
  - `MermaidRenderer.astro` / `DocsLayout.astro`: ページ内に `.mermaid` / `.katex` 要素が存在する場合のみスクリプト・CSS を読み込み、`document.documentElement` 永続 `MutationObserver` を廃止。
- **CSS 二重出力・Tailwind 肥大化・未使用資産の整理**:
  - `app.css` に `@source not "../pages/design-system/**"` / `@source not "../stories/**"` を追加し、375 KB のデザインシステム見本ページからの不要ユーティリティ生成を排除。
  - `DocsLayout.astro:2` / `download.astro:2` の重複 `app.css` インポート削除および SSR/静的間での `Navigation.css` (313 KB) / `PageHeader.css` (313 KB) 二重出力の統一。
  - `package.json` の未使用依存（`solid-chartjs` 等）、`astro.config.mjs` の不要 `optimizeDeps.include`（`hono`, `elkjs`）、未使用画像（`src/assets/hero_bg.png` 1.67 MB）および `public/` 内未最適化 PNG/JPG を整理。

### 3.4 [P1] Server Worker バンドル削減（4.19 MB）& ブラウザ実行時メモリ最適化
- **静的ページのプリレンダリング**: `/`, `/contact`, `/download`, `/404`, `/500`, `/502`, `/docs`, `/docs/[...slug]` に `export const prerender = true` を設定し、Worker バンドルから `_astro_data-layer-content`（1,044 KB）を追い出すとともに、`DocsLayout.astro` / `LeftMenu.astro` での `getCollection("docs")` 二重実行を解消。
- **SSR 認証ブロックの除去**: `simulator/index.astro:19-30` の毎リクエスト `supabase.auth.setSession()` 待機を軽量化（クライアント側非同期確認またはセッション検証キャッシュ）。
- **ブラウザ側メモリ最適化**:
  - `simulator/data-loader.ts:578-638` / `synergy-utils.ts:1079-1121`: Gzip 展開→非圧縮 Base64 再エンコード→IDB 保存→評価時 `atob` の無駄を廃止し、`Uint8Array`（または圧縮バイト列）を直接 IDB 格納＋評価時オンデマンド展開。
  - `utils/fetchCache.ts:128-160, 231-235`: URL パス判定前に全レスポンスを `JSON.parse` する処理および `new TextEncoder().encode(text)` によるサイズ計測コピーを廃止（`Blob` / 文字列長概算 + 対象パスのみパース）。
  - `battles/local-worker/session.ts:240, 706-835`: 上限付き LRU キャッシュ（例: 最大 50〜100 MB / エントリ上限）導入、OCF ヘッダ二重パース解消、`rows.push(...matchedRows)` のスタックオーバーフロー回避ループ化。

---

## 4. データ基盤（`fusou-compaction-*` / `FUSOU-WORKFLOW` / `fusou-datasets`）最適化設計

### 4.1 `packages/fusou-compaction-core`
- **`src/avro.ts` (L90-185, 319-326, 437, 638-712, 929, 998-1084)**:
  - モジュールスコープの単一 `UTF8_DECODER = new TextDecoder()` を再利用し、`bytes.slice()` の代わりにゼロコピー `bytes.subarray()` を渡す。
  - 32/53-bit 範囲に収まる Avro long 読み取り（文字列長・union index・配列長）では `BigInt` を生成せず `number` 高速パスを用意し、`DataView` もバッファ単位で 1 回だけ生成して再利用。
  - `deduplicateAvroOcf` / `decodeAvroOcfToJson*` の `.slice(header.bodyOffset)` を `.subarray()` 化。また重複排除結果を 1 個のメガブロックにまとめず、一定レコード数/バイト数（例: 4,000 件または 512 KB）ごとに分割ブロック出力してピーク RAM と `records.push(...readBlock(...))` のスタック上限問題を同時に解消。
  - `inflateRawAsync` / `decodeDeflateBody` の 3〜4 重コピーを単一チャンク結合へ削減。
- **`src/index.ts` (L64-80, 203-218, 246-308)**:
  - `mergeAvroOCF` の最大 6 重全バッファコピーを廃止し、出力サイズ事前集計 → 単一 `Uint8Array` 確保 → `subarray()` からの直接 `.set()` 書き込み（1〜2 パス）へ再設計。
  - スキーマ比較はまず `metadata["avro.schema"]` の文字列完全一致ファストパスを判定し、一致時は再帰的な `schemaComparisonEncoding` をスキップ。

### 4.2 `packages/fusou-compaction-trigger`
- **`src/index.ts` (L74-157, 202-276) / `src/internal-api.ts` (L201-216)**:
  - `S3Client` を呼び出しごと生成せずシングルトン再利用。
  - `FUSOU-WEB` Worker 経由の直列ブロック取得を廃止し、既存の R2 S3 クレデンシャルによる **並列直接 Range GET**（同時実行数制御付き）へ移行。
  - 全データセット OCF の同時 RAM 保持をやめ、データセット単位で順次結合・マルチパートアップロード（`@aws-sdk/lib-storage` 等）またはストリーム書き出しへ移行。
  - `moveConsumedSourceObjects` の 1 ファイル最大 5 連続直列 S3 呼び出しを並列化・バッチ削除（`DeleteObjectsCommand`）化。

### 4.3 `packages/FUSOU-WORKFLOW`
- **`src/db/turso-client.ts` (L120-131)**: テーブルごとの逐次 `tx.execute("INSERT ...")`（1 メッセージあたり 15〜30 往復）を複数行 `INSERT` または `tx.batch()` による 1 往復化。
- **`src/buffer-consumer.ts` (L183-190)**: `atob()` + JS ループを `Buffer.from(base64, "base64")` へ置換（`nodejs_compat` 有効済み）。
- **`src/cron.ts` (L128-202, 577-631)**: 同一 Avro ペイロードの 3〜4 回再パースを単一パス化、ネストループ内 O(N²) `rows.filter(...)` を `Map` 索引化、マージ済みバッファをスナップショット生成前に解放してピーク RAM を削減。
- **`src/snapshot_generator.ts` (L36-41, 258, 303-355)**: try-JSON-on-Brotli 廃止、行ごとサイズ計測のための `JSON.stringify(records)` 削減、`detailPayload` の二重 `JSON.stringify` を 1 回化、独立スナップショットの制御付き並列化。
- **`src/reader.ts` (L89-94, 400-578)**: `fetchHotData` / `fetchColdIndexes` を `Promise.all` で並列化、ブロックごとのヘッダ再パースを `prepareAvroDecoderContext` 再利用に変更、`JSON.stringify` ベースの重複排除を主キー（`uuid` / 複合キー）ベース化、ブロック単位のストリーム送出。

### 4.4 `packages/fusou-datasets`（Python SDK）
- **`_client.py:94` / `_loader.py:59-144, 253-260`**: `requests.Session()` による接続再利用 + `ThreadPoolExecutor` 並列ダウンロード、`_normalize_dataframe` の二重呼び出し解消、キャッシュハッシュ不一致時は該当パーティションファイルのみ再取得。
- **`query_engine.py:153, 241-290`**: `pd.read_parquet(data_file, columns=required_cols)` によるカラム射影プッシュダウン導入、`df.explode(join_col)` 前に必要カラムのみ射影、`cached_data` のキャッシュ上限（LRU）設定。
- **`_query_builder.py:87-107` / `_synergy.py:192`**: ソート前のカラム射影・コピー削減、`synergy.json` キャッシュの `indent=2` 廃止（コンパクト JSON 化）。

---

## 5. 段階的実装ロードマップ（Phase 1〜5）

体感効果・リスク・依存関係を考慮し、以下の 5 フェーズで段階的に実装・計測・コミットする。

| Phase | 対象パッケージ | 主な実装内容 | 期待インパクト | 変更リスク |
| :---: | --- | --- | --- | :---: |
| **Phase 1** | `FUSOU-APP`（最優先） | ① `external_init_script.js` `WeakRef` 化・ポーリング/ストーム廃止<br>② `app.tsx`/`start.tsx` タブ `<Show>` 遅延マウント<br>③ `LogViewerComponent` 上限・一括更新 & `logger.rs` `emit_to("main")` 限定<br>④ `chrome.html` 軽量エントリ分離・`lazy()` ルート分割・`design-system.tsx` 本番除外<br>⑤ WebView2 `SetMemoryUsageTargetLevel` / `TrySuspend` 導入・Release `"devtools"` 除外 | **特大**（WebView 常駐 RAM 30〜50% 削減・長時間リーク根絶・起動高速化） | 低〜中 |
| **Phase 2** | `FUSOU-APP`（仕上げ） | ① `provider.tsx` 不変マスターの `createSignal` 化 & `Cells` 等 `reconcile` 修正 & 未使用 IPC 停止<br>② `main.tsx` `onCleanup` バグ修正 & `timer.ts` 非表示時停止<br>③ `ship_list` / `equipment_list` / `items` / `quests` / `font_picker` / `deck` / `air_bases` 最適化<br>④ Windows スクショ二重 PNG デコード廃止 | **大**（帰投・戦闘時の UI カクつき解消・追加メモリ削減） | 低〜中 |
| **Phase 3** | `FUSOU-WEB` Worker + `fusou-compaction-*` | ① R2 `0..startByte` O(N²) 取得修正 & ストリーミング<br>② Brotli quality 5 化・try-JSON-on-Brotli 廃止・早期 304 / Cache API<br>③ `avro.ts` `TextDecoder` 再利用・`.subarray()`・`mergeAvroOCF` コピー削減<br>④ `compaction-trigger` 並列直接 R2 Range GET・`S3Client` 再利用 | **特大**（Worker OOM 回避・R2 転送量/CPU 大幅削減・コンパクション数倍高速化） | 中 |
| **Phase 4** | `FUSOU-WEB` Client & SSR | ① `SchemaGraph` JSON 遅延取得 & ELK Worker 化<br>② Chart.js 個別登録・`Battles`/`Simulator` 遅延分割・`Mermaid`/KaTeX 条件読込<br>③ Tailwind `@source not` & CSS 二重出力解消<br>④ 静的ページプリレンダリング & ブラウザ側 `fetchCache`/IDB/LRU 最適化 | **大**（初期転送量 50%+ 削減・ブラウザメモリ/操作応答改善） | 低〜中 |
| **Phase 5** | `FUSOU-WORKFLOW` + `fusou-datasets` | ① Turso バッチ INSERT・`Buffer.from`・`cron.ts` O(N²) 解消・`reader.ts` 並列化<br>② Python SDK `Session` + 並列 DL・Parquet カラムプッシュダウン | **中〜大**（Worker 実行時間/DB 負荷削減・データ分析 RAM 削減） | 低〜中 |

---

## 6. 計測・検証プロトコルと受け入れ基準

### 6.1 `FUSOU-APP` WebView メモリ計測手順（Phase 1 / 2）
Windows 実機（Release ビルド）で以下 4 時点の **WebView2 プロセス群（Browser + Renderer × N + GPU + Utility）合計 Private Working Set** および **DevTools Memory Heap Snapshot** を Before / After 計測する：

1. **起動直後（`/app` Fleet タブ初期表示、ゲーム未起動）**
   - 確認: `list_system_fonts` / `get_all_logs` / Upload status 4 IPC が発火しないこと、Google Font `<style>` が重複していないこと、`chrome` WebView の JS ヒープが極小（数 MB 以下）であること。
2. **ゲームペイン表示（結合モードで艦これ起動〜母港表示）**
   - 確認: 音量スライダー 0〜100%・ミュート切替が DMM / ゲーム本体フレームで正常動作すること、1 秒 polling と 5 秒 `postMessage` 往復が消滅していること。
3. **長時間プレイシミュレーション（母港帰投 20 回＋ボイス/SE 再生 200 回以上＋複数出撃）**
   - 確認: Heap Snapshot で `HTMLAudioElement` / `GainNode` が解放されており、旧出撃の `cells` / `battles` キーが `CellsContext` に残留していないこと。
4. **トレイ収納（`window.hide()`）およびゲームペイン非表示後（30 秒経過）**
   - 確認: `chrome` がサスペンド、`main` / `external` が `LOW` ターゲットへ移行して Private Working Set が明確に低下し、再表示時に即時 `NORMAL` 復帰・レイアウト崩れなしであること。

### 6.2 自動テスト・ビルド検証チェックリスト
- **Phase 1 / 2 (`FUSOU-APP`)**:
  - [ ] `pnpm --filter fusou-app build` で `dist/assets/` の `chrome` / `main` チャンク分離とサイズ削減を確認（`design-system` が本番チャンクに含まれないこと）
  - [ ] `pnpm --filter fusou-app check.tsc` / `pnpm --filter fusou-app test` / `pnpm --filter fusou-app lint` が全件通過
  - [ ] `pnpm run clippy`（両 Rust ワークスペース `--all-targets -- -D warnings`）および `cargo test --workspace --lib` が全件通過
- **Phase 3 / 4 (`FUSOU-WEB` / `fusou-compaction-*`)**:
  - [ ] `pnpm --filter @fusou/compaction-core test`（既存テスト＋ゼロコピー/分割ブロック回帰テスト）通過
  - [ ] `pnpm --filter fusou-web test` & `pnpm --filter fusou-web build` で Worker / Client JS / CSS のサイズ削減を確認
  - [ ] `/download?block_id=...`・`/fetch-block-ocf`・`/api/master-data/synergy-data` の 304 / ストリーム応答テスト通過
- **Phase 5 (`FUSOU-WORKFLOW` / `fusou-datasets`)**:
  - [ ] `pnpm --filter fusou-workflow test` & `typecheck` 通過
  - [ ] `python -m pytest packages/fusou-datasets/python/tests` 通過

---

## 7. 参考公式ドキュメント

- **Microsoft Learn — WebView2 Memory Management**:
  - `ICoreWebView2_3::TrySuspend` / `Resume`（非表示 WebView の完全サスペンドと再開）
  - `ICoreWebView2_19::put_MemoryUsageTargetLevel` / `COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL`（バックグラウンド実行を維持したままの `LOW` / `NORMAL` メモリ制御、および `TrySuspend` との非混在ガイドライン）
- **SolidJS Official Documentation**:
  - `createStore` / `reconcile`（ディープマージによるキー残留仕様と配列・マップ差分更新）
  - `onCleanup`（非同期 `await` 後のオーナー喪失に関する仕様）
  - `lazy` / `<Show>`（遅延ロードと条件付きアンマウント）
- **Vite / Rollup Official Documentation**:
  - Multi-Page App (`build.rollupOptions.input`) & Dynamic Import Code Splitting
- **Astro & Cloudflare Workers Official Documentation**:
  - Hybrid / On-demand Rendering (`export const prerender = true`), Client Directives (`client:visible` / `client:idle`)
  - Cloudflare Workers Memory Limits (128 MB), Streams API, Cache API, R2 Range Requests
- **MDN Web Docs**:
  - `WeakRef` / `WeakSet`（GC を阻害しない弱参照コレクション）、`MutationObserver`、`Page Visibility API` (`document.hidden`)
