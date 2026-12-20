---
title: FUSOU 閉ループ自己検証シミュレータ 実装計画書・ロードマップ・検証結果公開ページ設計書
description: 画面情報制約下で1人でも継続可能な閉ループ型・自己検証シミュレータ、5階層DAG検証カード基盤、WASM最適検証編成提案エンジン、および検証結果公開ポータルの統合実装設計書。
contributors: ["tsukasa-u"]
date: 2026-12-20
slug: implementation-plans/closed-loop-self-verification-roadmap-and-public-page-design
tags: [implementation-plan, roadmap, verification, combat-research, dag, oed, wasm, duckdb, public-portal]
---

# 実装計画書・ロードマップ・検証結果公開ページ設計書: FUSOU 閉ループ自己検証シミュレータ基盤

- **作成日**: 2026-12-20
- **対象リポジトリ**: `FUSOU`（モノレポ: `pnpm` + Rust Cargo Workspace）
- **対象パッケージ**:
  - 既存改修: `packages/kc_api`, `packages/FUSOU-APP`, `packages/configs`, `packages/FUSOU-WORKFLOW`, `packages/fusou-compaction-trigger`, `packages/fusou-datasets`, `packages/FUSOU-WEB`
  - 新規追加: `packages/fusou-verification-core` (Rust), `packages/fusou-oed-wasm` (Rust/WASM), `packages/fusou-sim-core` (Rust/WASM), `packages/fusou-verification-cards` (宣言的YAMLカード定義)
- **上位参照ポリシー・関連計画書**:
  - [検証式の情報源・収集手法および検証倫理方針](../formulas/sources/verification_sources_and_methodology.md)
  - [艦これ戦闘計算式 総合ドキュメント・ポータル](../formulas/overview.md)
  - [FUSOU-WEB Design System (`DESIGN.MD`)](../../packages/FUSOU-WEB/DESIGN.MD)
  - [別計画書（将来フェーズ分離）: オプトイン型コミュニティ検証データ投稿・集計基盤](./opt-in-community-verification-ingestion-plan-2026-12-20.md)

---

## 目次

1. [エグゼクティブサマリと基本原則](#1-エグゼクティブサマリと基本原則)
2. [5階層ボトムアップDAG・全54検証カード＆対象外境界マスター仕様](#2-5階層ボトムアップdag全54検証カード対象外境界マスター仕様)
3. [数理推論・誤差管理・変化点監視アルゴリズム詳細設計](#3-数理推論誤差管理変化点監視アルゴリズム詳細設計)
4. [FUSOUモノレポ詳細実装設計（Rust / WASM / Cloudflare / DuckDB-WASM）](#4-fusouモノレポ詳細実装設計rust--wasm--cloudflare--duckdb-wasm)
5. [検証結果公開ページ設計（UI/UX・情報設計・コンポーネント・API）](#5-検証結果公開ページ設計uiux情報設計コンポーネントapi)
6. [12週間実装・実機検証ロードマップおよび定常運用計画](#6-12週間実装実機検証ロードマップおよび定常運用計画)
7. [リスク管理・品質保証（テスト戦略）・着手チェックリスト](#7-リスク管理品質保証テスト戦略着手チェックリスト)

---

## 1. エグゼクティブサマリと基本原則

### 1.1 プロジェクトの目的と解決する課題

艦これの戦闘仕様はサーバー側で計算され、クライアントは計算結果を受信・描画する構造をとる。FUSOU が目指す **「画面から得られる情報のみ（Screen-Only）」**、**「1人でも継続可能（週150出撃ペース・維持費 \$0〜\$5/月）」**、**「閉ループ自己検証シミュレータ（検証結果が即座にシミュレータと次期実験計画へ還流する仕組み）」** を両立するため、戦闘システムおよび艦娘パラメータ成長システム全体を **5階層のボトムアップ型有向非巡回グラフ（DAG）を構成する54の検証可能な最小単位（戦闘50カード＋パラメータ成長4カード）** へ分解し、6つの原理的対象外境界（`X-01`〜`X-06`）を明示的に隔離する。

本計画書は以下の4つの柱を FUSOU の既存モノレポ構成へ直結させる **Solo Owner（個人完結）** の統合設計を定義する（複数ユーザーからのオプトイン投稿・汚染防衛・階層重み付け・課金サーキットブレーカーは、独立計画書 [opt-in-community-verification-ingestion-plan-2026-12-20.md](./opt-in-community-verification-ingestion-plan-2026-12-20.md) へ完全に切り離している）。

1. **FUSOU-DATASET `schema_v0_7_0` ネイティブ画面射影と R2主軸・D1軽量参照によるコスト制御（Data Integrity & Cost）**:
   `kc_api` (`schema_v0_7_0`) のデータセット出力層自体に **`main.js` 一次解析準拠の画面射影マスキング** を組み込み、`FUSOU-DATASET` をそのまま検証の一次データ基盤として直接利用する（`OwnShip.cond` 削除、`EnemyDeck` / `EnemySlotItem` の `CutinStatusBox` 露出艦限定 4 値・`icon_type` 化、`LayerDamage.show` クランプ＆航空戦 Stage3 `+1` 修正、`TaskAirWarShowSeiku` 制空表示 `1/2/4` 限定＆基地出撃の `air_superiority` 削除、生 `loss_plane1/2` 削除、`engagement`・`sp_type`・`is_night_carrier_attack`・`f_sp/e_sp`・`night_support_*` 補完、さらに三式弾・噴進弾幕等のクライアント決定論演出は `fusou_datasets.derive_aa_visual_effects` ヘルパーで算出）。詳細な一次根拠は [docs/formulas/others.md](../formulas/others.md#8-クライアント演出スプライト表示仕様-client-presentation--sprite-specs) §8-4〜§8-8 に集約した。ストレージは **「データ本体はすべて R2（Parquet・事後分布・公開JSON）、D1 は超軽量な参照インデックスのみ」** に役割分離し、1人〜小規模で実質 **\$0〜\$5/月**、500ユーザー規模でも **\$6.15/月** に抑える。
2. **最小サンプル数理推論と既存パラメータ推移データ活用（Mathematical Rigor）**:
   既存の `/ship-growth`（`SHIP_GROWTH_ARCHIVE_BUCKET`）に蓄積された素回避・素対潜・素索敵・素運・経験値データから戦闘出撃ゼロで **F系（艦娘パラメータ成長式）** を即検証しつつ、戦闘領域では決定論的・準決定論的仕様に **装甲乱数ノギス定理（mod 5 位相定理）**・**15–39無歪クリティカル窓**・**対立AST即時反証プローブ**（1項目 1〜60 命中）、確率論的仕様に **線形クリップ対応ベイズEIG + Box-Hill/JSD ハイブリッド獲得関数**・**ペア対照編成**・**Anytime-valid e-process（覗き見耐性）**・**完全階層ベイズ**・**Shiryaev-Roberts E-detector** を適用する。
3. **手持ちスナップショット自動編成提案と相乗り回収（Solo Sustainability）**:
   既存の `Manual Snapshot Sync`（`/api/fleet/snapshot`）を入力とし、クライアントサイド Rust/WASM の **二段階組合せ最適化（Stage 1 理想点算出 + Stage 2 ビームサーチ B=24）** で検証編成を自動提案する。さらに日常周回（1-1キラ付け・1-5対潜・2-2補給・3-2/7-1戦果）への **相乗りレコメンダー（週95出撃＝63.3%）** により1人での長期継続性を担保する。
4. **検証結果の透明な公開ポータル（Public Verification Portal）**:
   `FUSOU-WEB` に `/verification` 系の公開ページ群を新設し、ナビゲーションの「データ」と「シミュレータ」の間に独立ドロップダウン **「検証 (Research)」** を配置して、5階層DAG・全54カードの統計根拠・対立仮説比較・一次検証者クレジット・再現用YAML/SQL・`/ship-growth` 成長式検証・変化点履歴を一般公開する。

### 1.2 システム全体アーキテクチャ

```mermaid
flowchart TD
    subgraph ClientApp["FUSOU-PROXY / FUSOU-APP (Desktop Tauri + Rust)"]
        P1["FUSOU-PROXY (HTTPS観測専用)"] --> P2["kc_api パーサ (EmitData)"]
        P2 --> P3["Screen-Only Projection Layer (ホワイトリスト遮断)"]
        P3 --> P4["Screen-Only Cond Tracker + Bauxite Plane Loss復元"]
        P4 --> P5["ローカル Parquet 出力 (即時ローカル検証)"]
        P4 --> P6["Avro 10出撃バッチキュー (fusou-upload)"]
        P2 --> P7["Manual Snapshot Sync (手持ち艦・装備スナップショット)"]
    end

    subgraph CloudInfra["Cloudflare Edge (FUSOU-WORKFLOW + R2 + D1)"]
        P6 --> W1["FUSOU-WEB /api/verification/ingest"]
        W1 --> Q1["COMPACTION_QUEUE"]
        Q1 --> WF["FUSOU-WORKFLOW (毎時1回 / 月3,600 steps)"]
        WF --> R2P["R2: verification/parquet/{period}/{card}/*.parquet"]
        WF --> WF2["推論・集計・E-detector監視 (fusou-verification-core)"]
        R2G["R2: SHIP_GROWTH_ARCHIVE_BUCKET (/ship-growth 既存データ)"] --> WF2
        WF2 --> R2J["R2: verification/published/{snapshot}/ (全結果JSON・事後分布・DAG・一次出典)"]
        WF2 --> D1["D1: VERIFICATION_INDEX_DB (超軽量ポインタ/インデックスのみ)"]
        P7 --> R2S["R2: FLEET_SNAPSHOT_BUCKET"]
    end

    subgraph WebPortal["FUSOU-WEB (Astro 7 + SolidJS + React 19 + WASM)"]
        R2J --> PUB["公開ページ /verification/* (Edge Cache → R2直接配信)"]
        D1 --> PUB
        R2P --> DUCK["DuckDB-WASM (OPFSキャッシュ + HTTP Range)"]
        R2S --> OED["fusou-oed-wasm (二段階ビームサーチ + 相乗り提案)"]
        R2J --> OED
        R2J --> SIM["fusou-sim-core (モンテカルロ + 認識論的誤差バンド + VoI)"]
        OED --> PROP["/verification/proposer (最適編成提案UI)"]
        SIM --> SIMUI["/simulator (閉ループ編成シミュレータ)"]
        SIMUI -- "VoI最大カードを次期検証候補へ還流" --> PROP
    end
```

### 1.3 厳格な設計境界：画面情報制約・通信安全・一次検証倫理

#### A. 画面射影レイヤー（Screen-Only Projection Layer）の強制ルール

FUSOU は技術的にプロキシで `kcsapi` レスポンスを受信するが、**「通常の画面で確認できる情報のみを扱う」** 理念と **通信安全基準（観測専用・非干渉・非偽装・非自動化・最小権限）** を満たすため、検証データ出力の入口で以下を厳格に分離する。

| 情報区分 | 許可する画面等価フィールド（ホワイトリスト） | 遮断・破棄する隠しAPIフィールド（ブラックリスト監視対象） | 画面情報のみからの復元・実験制御 |
| :--- | :--- | :--- | :--- |
| **完全観測** | 自艦の Lv・運・素/表示火力・雷装・対潜・索敵・装甲・HP・装備・改修値★、出撃陣形、敵編成名・敵艦グラフィック種別（通常/elite/flagship等）・敵陣形、交戦形態、発動した弾着/CI/タッチ/AACI/触接演出と装備グラフィック、攻撃順序・ターゲット先・かばう演出、整数ダメージ値・MISS表示、勝利ランク・MVP・OS実時刻、補給時のボーキ消費量 | サーバー内部乱数シード、未表示の内部テーブルID | 確定共変量・目的変数としてそのまま記録 |
| **部分観測（粗視化・演出露呈）** | `cl`（`LayerDamage.show` 準拠: `<=0`→`0(MISS)`, `>=40`→`2`, `<15`→`1`, `15–39`無歪）、`cond_state`（5段階）、`air_superiority`（本隊・基地防空の `1/2/4` のみ、`0/3` および基地出撃は `None`）、`ui_proficiency_rank`（0–7表示記号）、`smoke_type`（0–3重演出）、残燃料/残弾薬ゲージ＆マス遷移履歴、**敵 `CutinStatusBox` 露出艦（通常砲撃・昼夜連撃を実行した非空母・非潜水艦）限定の `karyoku`/`raisou`/`taiku`/`soukou` 4値および `EnemySlotItem.icon_type`（`mst_slotitem.type[3]` 全スロット・5スロ艦対応）**、反跳爆撃 `f_sp`/`e_sp`、夜戦 `sp_type`・`is_night_carrier_attack` | 生の `api_cl_list`、生の `OwnShip.cond`（0–100）、拮抗/劣勢の直接区別・基地出撃制空値、内部熟練度EXP（0–120連続値）、内部発煙パラメータ、正確な残燃料/残弾整数値、**`CutinStatusBox` 非露出艦（未攻撃・空母・潜水・CI・基地空襲）の `api_eParam`・`api_eSlot`、および全敵艦の固有 `mst_slotitem_id`**、生 `f/e_loss_plane1/2` | ① 15–39無歪窓で真クリ100%識別<br>② 逐次実行可能集合Condトラッカー（MAE 1.11〜1.50）<br>③ 確保/優勢・優勢/空白境界の二分探索<br>④ 熟練度は `0` または `>>`（MAX）に固定<br>⑤ 演出から1–3重分類<br>⑥ **`kc-api-database` (`schema_v0_7_0`) の `collect_enemy_cutin_status_revealed` により `main.js` と同一条件で露出艦のみ 4 パラメータ＆`icon_type` を抽出し、未露出艦は `None` にマスク**<br>⑦ 三式弾・噴進弾幕等のクライアント決定論演出は `fusou_datasets.derive_aa_visual_effects` で復元 |
| **完全非観測（潜在変数）** | 敵艦の視覚種別・最大HP・残HP推移のみ（カットイン非発動時） | 非表示の敵隠しステータス整数（`api_eParam`：装甲・回避・火力・雷装・対空）、未露呈スロットの `api_eSlot`、`api_f_lostcount`、`api_e_lostcount`、敵装備改修・搭載数、イベント内部特効倍率・装甲破砕値 | ① 敵装甲：装甲乱数ノギス Joint MLE<br>② 敵回避：ペア対照編成で相殺<br>③ 敵制空値：優勢/空白二分探索（7–9出撃）<br>④ 自軍被撃墜：補給ボーキ消費 ÷ 5（敵側は `X-03` 隔離） |

> [!IMPORTANT]
> **単体テスト＋AST静的検査による構造的保証（`kc-api-database` `schema_v0_7_0` 実装済み）**:
> 1. `unpack_interface!` マクロ＋`check_interface_exhaustiveness.rs` の AST 静的検査により、`kc-api-database` の全モデルで `..` ワイルドカードによるフィールド取りこぼしをコンパイル時＆テスト時に禁止し、`schema_v0_7_0_enforces_screen_only_masking_and_observable_fields` テストで `OwnShip.cond`・`EnemySlotItem.mst_slotitem_id`・`f/e_loss_plane1/2`・基地出撃 `air_superiority` がスキーマから除外されていることを常時検証する。
> 2. **敵 `CutinStatusBox` 露出ゲート（`main.js` L252882–253100 準拠）**: `main.js` 解析により、敵艦の 4 パラメータ数値（火力・雷装・対空・装甲）および全スロットの装備種別アイコン（`IconWeapon(slot.iconType)`、5スロ艦対応）は、**敵艦が通常砲撃または昼夜連撃を実行して `CutinStatusBox` を開いた際**に画面へ露出することが確認された（逆に空母発艦・潜水艦雷撃・各種装備CI・未攻撃・基地空襲では非表示）。`schema_v0_7_0` はこの実クライアント仕様と厳密一致する形で `EnemyShip` / `EnemySlotItem.icon_type` を記録し、未露出艦は `None` にマスクする（根拠: [others.md §8-6](../formulas/others.md#8-6-敵艦パラメータ装備スロット露出仕様cutinstatusbox)）。

#### B. 演習（PvP）除外と通常海域ベンチマーク原則

演習は以下の4つの構造的交絡を抱えるため、主検証場から除外する（将来的に参考タグを付与しても公式カード集計には混入させない）。
1. 相手艦隊の装備改修値・運改修・cond値が画面から取得不能。
2. 撃沈がない仕様により 15–39 無歪クリティカル表示ルールに例外が生じる。
3. 煙幕・潜水艦隊攻撃など一部システムが発動しない。
4. 轟沈ストッパーが常時介入し大ダメージ分布が歪む。

代わりに、敵ステータスが完全固定で再現可能な通常海域（`1-1-A`, `1-2-A`, `1-4`, `1-5-A`, `2-2`, `3-2`, `4-3-N`, `4-5-T`, `5-1-A`, `5-3-P`, `6-4-N`, `6-5-A`）を標準ベンチマーク海域として定義する。

#### C. 一次検証者リスペクトとデータ分割の整理

既存の [verification_sources_and_methodology.md](../formulas/sources/verification_sources_and_methodology.md) に従い、以下の運用を厳格に維持する。
- **二次実装（既存OSSシミュレータコード等）からの数式逆引き転載は禁止**。比較対象・事前仮説として引用する際は、必ず一次検証者（X/Twitter、個人ブログ、公開Googleスプレッドシート）のオリジナルURL・検証者名・発表日・前提条件をカードYAMLおよび公開ページに最前面で明記する。
- **2つの検証モードの共存**:
  - **大規模蓄積データ追試（`packages/fusou-datasets`）**: 既存の3層分割（`train` 70% / `validation` 20% / `test` 10%）を用い、探索と確証を分離した静的追試を実行する。
  - **個人閉ループ逐次検証（本計画書の中核）**: リアルタイムに出撃しながら都度進捗を確認する運用では、通常の固定サンプル検定が破綻するため（Peeking偽陽性率 30.30%）、**Anytime-valid e-process** と **事前登録された対立仮説（`rival_models`）** により逐次妥当性を数学的に担保する。

---

## 2. 5階層ボトムアップDAG・全54検証カード＆対象外境界マスター仕様

### 2.1 5階層ボトムアップDAG 依存関係マップ

計算式を循環のない5階層（Layer 0〜4）へ解体し、下位層を「校正済み定規」として確定させてから上位層を1変数ずつ解放する。さらに、既存の `/ship-growth`（パラメータ推移）データから戦闘出撃ゼロで検証できる **F系（艦娘パラメータ成長・経験値式: `F-01`〜`F-04`）** を Layer 0 の最上流基礎として組み込み、対潜・回避・索敵・運の入力精度を担保する。また、第0〜3層が確定した段階で、その確定ダメージモデルを第4層の「40以上/14以下における真クリティカル逆算判別器」として逆利用する。

```mermaid
flowchart TD
    subgraph L0["Layer 0: 艦娘成長式(F系)・基準装甲・基礎定数・独立境界"]
        F01["F-01: 回避/対潜/索敵 Lv1-99成長式 & 端数"]
        F02["F-02: ケッコン後 Lv100-185 外挿 & 上限"]
        F03["F-03: 改造艦仮想初期値逆算 & ボーナス分離"]
        F04["F-04: 経験値テーブル & ケッコン運/HP増加"]
        A01["A-01: 基準敵装甲A & 基礎定数C0"]
        D01["D-01: 制空式 & 敵制空二分探索"]
        C04["C-04: 煙幕1-3重発動率"]
        C05["C-05: 先制対潜/雷撃境界"]
        C06["C-06: 同射程砲撃順 zend_qsort"]
        C07["C-07: 旗艦かばう率"]
        C08["C-08: タゲ選択(探照灯/警戒)"]
        C09["C-09: 33式索敵分岐"]
        C10["C-10: 支援来援率"]
        D05["D-05: 対空CI発動率"]
    end

    subgraph L1["Layer 1: フェーズ別基本攻撃力・改修・ボーナス・Stage1/2撃墜"]
        A02a["A-02a: 昼砲撃基本(水上/空母)"]
        A02b["A-02b: 開幕/閉幕雷撃基本"]
        A02c["A-02c: 対潜基本"]
        A02d["A-02d: 開幕航空/噴式基本"]
        A02e["A-02e: 夜戦/空母夜襲基本"]
        A02f["A-02f: 支援艦隊基本"]
        A03["A-03: 装備ボーナス & 改修係数"]
        D02["D-02: Stage1 自軍被撃墜"]
        D04["D-04: Stage2 敵対空 & 射撃回避"]
    end

    subgraph L2["Layer 2: キャップ前補正・ソフトキャップ・基礎命中"]
        A04a["A-04a: 交戦/陣形/損傷/軽巡砲"]
        A04b["A-04b: 対潜シナジー & 爆雷装甲減"]
        A04c["A-04c: 夜戦CI倍率 & 駆逐/瑞雲CI"]
        A05["A-05: 各フェーズCap値(航空170vs220)"]
        B01["B-01: 昼砲撃基本命中 & 回避Cap"]
        B03["B-03: 疲労キラ補正 & 境界"]
        B05["B-05: クリ率 & 逆転現象(15-39窓)"]
    end

    subgraph L3["Layer 3: キャップ後補正・端数AST・対地・例外式"]
        A06["A-06: 弾着/CVCI/徹甲弾/クリ & AST"]
        A07["A-07: 対地多層倍率(前後分離)"]
        A08["A-08: 残弾位置/PT/カスダメ/ストッパー"]
        D03["D-03: 触接発動率 & 倍率"]
        D07["D-07: 基地航空ダメージ/陸偵/対潜"]
        E01["E-01: 阻塞気球ダメージ倍率"]
    end

    subgraph L4["Layer 4: 確率・未解明相互作用・新仕様・変化点監視"]
        B02["B-02: フィット砲関数形(√n vs 線形)"]
        B04["B-04: 煙幕1-3重 x 電探 x 熟練度"]
        B06["B-06: 警戒陣回避 & 自軍命中"]
        B07["B-07: 雷撃/対潜/夜戦命中"]
        B08["B-08: 弾着/CVCI/夜戦CI命中補正"]
        B09["B-09: 基地/噴式強襲命中"]
        B10["B-10: 改修/ボーナス命中フェーズ"]
        B11["B-11: 対PT命中 & 連合命中"]
        C01["C-01: 弾着/CVCI発動率"]
        C02["C-02: 夜戦CI発動率 & 運50境界"]
        C03["C-03: 特殊砲撃(QE/大和/リシュ)"]
        D06["D-06: 味方対空棒立ち率"]
        D08["D-08: 基地防空 & 集中熟練度"]
        E02["E-02: 阻塞気球航空命中"]
        E03["E-03: 新対地装備 & 支援対地タゲ"]
        E04["E-04: 煙幕 x 航空/対潜/タッチ"]
        E05["E-05: 警戒陣 x 夜戦/航空/対潜"]
        E06["E-06: 新実装/イベ特効/変化点監視"]
    end

    F01 --> F02 & F03 & A02c & B01 & C05 & C09
    F02 --> A02c & B01 & C09
    F04 --> B01 & C02 & A08
    A01 --> A02a & A02b & A02c & A02d & A02e & A02f & B01 & B05 & D07
    D01 --> A02d & D02 & D03 & D04 & D06 & D08 & C01
    A02a --> A02e & A03 & A04a
    A02b --> A03 & A04a
    A02c --> A03 & A04b
    A02d --> A03 & D03
    A02e --> A03 & A04c
    A03 --> A04a & A05
    A04a & A04b & A04c --> A05
    A04c --> C02
    A05 --> A06 & A07 & D07 & E01
    A06 --> A07 & A08 & E01
    A07 --> E03
    D02 --> D04
    D05 --> D06
    B01 --> B02 & B03 & B04 & B05 & B06 & B07 & B08 & B09 & B10 & B11
    B03 --> B07
    B05 --> B04
    C04 --> B04 & E04
    C01 & C02 --> B08
    B04 & B09 & C03 --> E04
    B06 --> E05
    B09 & E01 --> E02
    A08 & B02 & B04 & C03 --> E06
```

### 2.2 全54検証カード マスターカタログ（実装メタデータ対応表）

推論器種別の略号：
- `VERNIER_MLE`: 装甲乱数ノギス逆算＋離散最尤推定（Joint `(A, C₀)` MLE含む）
- `AST_PROBE`: 端数切捨て位置・演算順の対立仮説サポート非重複（即時反証 / Bayes Factor）
- `BINARY_BOUND`: 決定論的境界の二分探索（制空優勢/空白、先制対潜、33式索敵等）
- `GROWTH_EXACT`: 既存 `/ship-growth` 観測点群に対する決定論的成長式残差ゼロ検定・仮想初期値逆算・分布適合
- `EPROC_BINOM`: Anytime-valid ベータ二項混合マルチンゲール e-process（単一比率/2群比較）
- `OED_HYBRID`: 線形クリップ EIG + Box-Hill/JSD ハイブリッド＋ペア対照編成
- `HIER_BAYES`: 2次元グリッド完全階層ベイズ（複数層・艦種・海域横断推定）

#### A系：攻撃力・ダメージ計算（15カード）

| Card ID | 層 | 検証対象・核心論点 | 依存 | 推論器 | 画面識別 | 必要サンプル | 推奨マス | 相乗り | 着手Phase |
| :--- | :-: | :--- | :--- | :--- | :-: | :--- | :--- | :-: | :-: |
| **A-01** | 0 | 基準敵装甲 $A$・防御力乱数幅・昼砲撃基礎定数 $C_0(+5)$ の同時校正 | なし | `VERNIER_MLE` | ○ | 40–60命中 (30出撃) | `1-1-A` (イ+ロ) | 可 | Phase 1 |
| **A-02a** | 1 | 昼砲撃基本攻撃力（水上 $F+5$ / 空母 $\lfloor(X+15)\times 1.5\rfloor+25$ 内側floor） | A-01 | `VERNIER_MLE` + `AST_PROBE` | ○ | 25–40命中/式 | `1-1-A`, `1-2-A` | 可 | Phase 1 |
| **A-02b** | 1 | 開幕・閉幕雷撃基本攻撃力（$\text{TP}+5$・雷装ボーナス） | A-01 | `VERNIER_MLE` | ○ | 25–35命中 | `1-1-A`, `1-2-A` | 可 | Phase 2 |
| **A-02c** | 1 | 対潜基本攻撃力（$2\sqrt{\text{ASW}}+1.5\sum\text{eq}+13/8$） | A-01 | `VERNIER_MLE` | ○ | 30–40命中 | `1-5-A` (カ級) | 可 | Phase 1 |
| **A-02d** | 1 | 開幕航空戦・噴式強襲基本（艦攻0.8/1.5二峰・艦爆1.0・噴式） | A-01, D-01 | `VERNIER_MLE` | △ | 30–50命中 | `1-1-A` (ボーキ0) | 可 | Phase 2 |
| **A-02e** | 1 | 夜戦・空母夜襲基本（水上 $F+\text{TP}$ / 夜間機 $A\cdot N+B\sqrt{N}$） | A-01, A-02a | `VERNIER_MLE` | ○ | 30–50命中 | `1-1-A夜`, `5-3-P` | 不可 | Phase 2 |
| **A-02f** | 1 | 支援艦隊基本（砲撃 $F+4$ 改修無効・空母/航空/対潜支援） | A-01 | `VERNIER_MLE` | △ | 30–50命中 | `5-1-A`, `5-2-B` | 不可 | Phase 3 |
| **A-03** | 1 | 表示装備ボーナス＆改修係数（$1.0\sqrt{\bigstar}, 1.5\sqrt{\bigstar}, 0.2\bigstar$ 等） | A-02a–e | `VERNIER_MLE` + `AST_PROBE` | ○ | 4–14命中/種 | `1-1-A` (デュアル) | 可 | Phase 1 |
| **A-04a** | 2 | キャップ前基本補正（交戦・陣形・損傷・軽巡軽量砲加算） | A-02, A-03 | `VERNIER_MLE` | ○ | 20–30命中/条件 | `1-1-A` | 可 | Phase 1 |
| **A-04b** | 2 | 対潜シナジー倍率（1.15/1.4375/1.265）＆爆雷装甲減少（整数 vs $\sqrt{\text{ASW}-2}$） | A-02c | `VERNIER_MLE` + `AST_PROBE` | ○ | 25–40命中/構成 | `1-5-A`, `1-5-D` | 可 | Phase 1 |
| **A-04c** | 2 | 夜戦CI倍率＆多重判定・駆逐専用CI・夜間瑞雲CI・空母夜襲CI | A-02e | `VERNIER_MLE` | ○ | 20–35発動/種 | `1-1-A夜`, `5-3-P` | 不可 | Phase 2 |
| **A-05** | 2 | 各フェーズソフトキャップ値＆前後分離（**航空戦 170 vs 220 係争決着**） | A-02–04 | `AST_PROBE` + `VERNIER_MLE` | ○ | 1–15命中/境界 | `1-1-A`, `6-5-A` | 不可 | Phase 2 |
| **A-06** | 3 | キャップ後補正（弾着/CVCI/徹甲弾/タッチ/クリ）＆ $\times_{\downarrow}$ 切捨て位置AST | A-05 | `AST_PROBE` + `VERNIER_MLE` | ○/△ | 6–30命中（徹甲弾前floor 143） | `1-1-A`, `2-2-C` | 一部可 | Phase 2 |
| **A-07** | 3 | 対地多層倍率（キャップ前後分離・大発/内火艇改修乗算・敵分類） | A-05, A-06 | `VERNIER_MLE` + `AST_PROBE` | △ | 15–30命中/装備×敵 | `4-5ボス`, `6-4ボス` | 不可 | Phase 3 |
| **A-08** | 3 | 残弾薬補正位置・PT専用式・カスダメ(6–14%)・大破ストッパー(4n)・連合火力 | A-06 | `AST_PROBE` + `EPROC_BINOM` | ○/△ | 弾薬10–14 / 他40–80 | `1-1連戦`, `2-2`, `3-2` | 可 | Phase 2 |

#### B系：命中・回避・クリティカル（11カード）

| Card ID | 層 | 検証対象・核心論点 | 依存 | 推論器 | 画面識別 | 必要サンプル | 推奨マス | 相乗り | 着手Phase |
| :--- | :-: | :--- | :--- | :--- | :-: | :--- | :--- | :-: | :-: |
| **B-01** | 2 | 昼砲撃基本命中項＆回避ソフトキャップ（40/65境界） | A-01 | `OED_HYBRID` | △ | 400–800攻撃/条件 | `1-1-A`, `6-5-A` | 可 | Phase 2 |
| **B-02** | 4 | 戦艦・軽巡・重巡・駆逐フィット砲補正＆関数形識別（$\sqrt{n}$ vs 線形 $n$） | B-01 | `OED_HYBRID` + `EPROC_BINOM` | △ | 600–2,600攻撃 | `1-1-A` (疲労調整) | 不可 | Phase 3 |
| **B-03** | 2 | 攻撃側/防御側疲労キラ補正＆境界（53/50閾値、赤橙境界 28/29 vs 22/23） | B-01 | `EPROC_BINOM` | △ | 300–600攻撃/帯 | `1-1-A`, `6-5-A` | 可 | Phase 2 |
| **B-04** | 4 | 煙幕システム（1–3重 × 電探 × 熟練度貫通）の層別命中低下 | B-01, B-05, C-04 | `HIER_BAYES` + `EPROC_BINOM` | △ | 250–350攻撃/層 (計900–1,200) | `6-5-A` | 不可 | Phase 3 |
| **B-05** | 2 | クリティカル率式＆低命中＋高熟練度でのクリティカル率逆転現象 | A-01, B-01 | `EPROC_BINOM` | ○ | 100–400攻撃 (15–39窓) | `1-1-A`, `6-5-A` | 可 | Phase 2 |
| **B-06** | 4 | 警戒陣の回避（敵命中低下）＆自軍命中補正（1–3番 vs 4–7番・艦種差） | B-01 | `HIER_BAYES` + `EPROC_BINOM` | △ | 300–600被弾/番艦群 | `3-4`, `2-2`, `6-5-A` | 一部可 | Phase 3 |
| **B-07** | 4 | 雷撃・対潜・夜戦の命中式と個別補正（ソナー・照明弾/夜偵/探照灯） | B-01, B-03 | `OED_HYBRID` | △/▲ | 300–800攻撃/大効果項 | `1-5-A`, `1-1-A`, `5-3-P` | 可 | Phase 3 |
| **B-08** | 4 | 弾着・CVCI・徹甲弾・夜戦CIの命中補正（未解明の瑞雲/彗星/CVCI・魚雷CI乖離） | B-01, C-01, C-02 | `EPROC_BINOM` | ○ | 400–1,000攻撃/種 | `6-5-A` | 可 | Phase 3 |
| **B-09** | 4 | 基地航空隊・噴式強襲（景雲改/Ho229）の命中式識別（通常95 vs 基地90+7×命中） | B-01, D-01 | `EPROC_BINOM` | ○ | 500–800攻撃 | `6-5-A` | 不可 | Phase 3 |
| **B-10** | 4 | 装備改修＆表示装備ボーナスの命中適用フェーズ（昼/雷撃/夜戦/艦載機） | B-01, B-02 | `OED_HYBRID` | △ | 1,000–2,500攻撃 | `1-1-A`, `6-5-A` | 一部可 | Phase 4 |
| **B-11** | 4 | 対PT小鬼群命中式＆連合艦隊命中ペナルティ（陣形1–4） | B-01 | `HIER_BAYES` | △ | 200–400攻撃/構成 | イベPT・連合海域 | 不可 | Phase 4 |

#### C系：発動率・行動順・ターゲット選択・索敵分岐（10カード）

| Card ID | 層 | 検証対象・核心論点 | 依存 | 推論器 | 画面識別 | 必要サンプル | 推奨マス | 相乗り | 着手Phase |
| :--- | :-: | :--- | :--- | :--- | :-: | :--- | :--- | :-: | :-: |
| **C-01** | 4 | 昼弾着＆空母CVCI発動率（確保/優勢・索敵・旗艦・未解明噴式CVCI基本値） | D-01 | `EPROC_BINOM` | ○ | 300–500砲撃機会/条件 | `1-1-A`, `2-2` | 可 | Phase 3 |
| **C-02** | 4 | 夜戦CI発動率・運50キャップ境界反例探索・夜間瑞雲/駆逐専用CI | A-04c | `EPROC_BINOM` + `BINARY_BOUND` | ▲ | 境界100–300 / 率300–500 | `1-1-A夜`, `5-3-P` | 不可 | Phase 3 |
| **C-03** | 4 | 特殊砲撃（タッチ）発動率（**未解明QE級・大和型・リシュリュー・金剛型・潜水**） | なし | `EPROC_BINOM` + `HIER_BAYES` | ○ | 300–500出撃/比較対 | `1-1-A` | 不可 | Phase 3 |
| **C-04** | 0 | 煙幕1–3重発動率計算式（$K$ 式・$3\lceil K-15 \rceil + 1$ の切上げ階段境界） | なし | `EPROC_BINOM` | ○ | 250–500発煙/境界 | `1-1-A`, `3-2`, `6-5-A` | 可 | Phase 2 |
| **C-05** | 0 | 先制対潜（OASW）＆先制雷撃の決定論的発動条件境界 | なし | `BINARY_BOUND` | ○ | 1–3出撃/境界 | `1-5-A`, `1-1-A` | 可 | Phase 1 |
| **C-06** | 0 | 同射程砲撃順バイアス（PHP 5 `zend_qsort`：`AACBBB` 24%:76% 等） | なし | `EPROC_BINOM` | ○ | 50–150戦闘/パターン | `1-1-A`, `1-2-A` | 可 | Phase 2 |
| **C-07** | 0 | 旗艦かばう発動率（単縦45%/複縦60%/輪形75%・無傷/小破随伴条件） | なし | `EPROC_BINOM` | ○ | 200–300旗艦被タゲ | `1-2`, `2-2` | 可 | Phase 2 |
| **C-08** | 0 | ターゲット選択（探照灯30.6%/42.1%・潜水優先・警戒陣下位集中） | なし | `EPROC_BINOM` | ○ | 200–400被タゲ | `5-3-P`, `2-2`, `3-4` | 可 | Phase 3 |
| **C-09** | 0 | 33式索敵スコア（eLoS）分岐境界（分岐点係数 $C_n=1\text{–}4$・改修係数） | なし | `BINARY_BOUND` | ○ | 10–30出撃/分岐点 | `2-5`, `3-5`, `6-2` | 可 | Phase 2 |
| **C-10** | 0 | 支援艦隊来援率＆未解明「艦隊通信アンテナ・通信装置＆要員」上昇量 | なし | `EPROC_BINOM` | ○ | 250–500戦闘/条件 | `5-1-A` | 不可 | Phase 4 |

#### D系：航空戦・制空・対空・基地航空隊（8カード）

| Card ID | 層 | 検証対象・核心論点 | 依存 | 推論器 | 画面識別 | 必要サンプル | 推奨マス | 相乗り | 着手Phase |
| :--- | :-: | :--- | :--- | :--- | :-: | :--- | :--- | :-: | :-: |
| **D-01** | 0 | 制空値計算式＆未知敵制空値（EFP）の優勢/空白境界二分探索 | なし | `BINARY_BOUND` | ○ | 7–9出撃/未知敵マス | `1-4`, `2-2`, `2-3` | 可 | Phase 2 |
| **D-02** | 1 | Stage 1 自軍被撃墜割合（艦戦単一スロ＋ボーキ消費 ÷ 5 逆算） | D-01 | `VERNIER_MLE` | ○ | 30–50出撃/制空状態 | `2-2-C`, `1-4` | 可 | Phase 2 |
| **D-03** | 3 | 触接発動率・選択機・命中別ダメージ倍率（機体別実測） | A-02d, D-01 | `EPROC_BINOM` + `VERNIER_MLE` | ○ | 率300–500 / 倍率20–30 | `1-1-A` | 可 | Phase 3 |
| **D-04** | 1 | Stage 2 敵側対空砲火＆対空射撃回避（敵制空0マス＋攻撃機1スロ） | D-01, D-02 | `HIER_BAYES` | △ | 40–80出撃/敵×機体 | `1-1-A`, `3-5`, `6-5` | 一部可 | Phase 3 |
| **D-05** | 0 | 対空カットイン（AACI）発動率＆種別優先順・複数艦競合 | なし | `EPROC_BINOM` | ○ | 300–500航空戦/種 | `1-4`, `2-2`, `6-5-B` | 可 | Phase 3 |
| **D-06** | 4 | 味方対空砲火・AACIの敵機棒立ち（全滅）率による間接検証 | D-01, D-05 | `EPROC_BINOM` | ▲ | 200–400航空戦/条件 | `1-4`, `2-2`, `5-2` | 可 | Phase 4 |
| **D-07** | 3 | 基地航空隊の出撃ダメージ・陸偵補正・対潜哨戒式（東海等） | A-01, A-05 | `VERNIER_MLE` | △ | 30–60攻撃/構成 | `6-5-A`, `6-5-B` | 不可 | Phase 3 |
| **D-08** | 4 | 基地航空隊防空戦（制空/資源被害）＆同一マス2回集中熟練度減衰 | D-01 | `HIER_BAYES` | ▲ | 50–150空襲/条件 | `6-5` | 不可 | Phase 4 |

#### F系：艦娘パラメータ成長・経験値式（4カード — 既存 `/ship-growth` データ再利用）

既存の `/ship-growth` ページおよび R2 `SHIP_GROWTH_ARCHIVE_BUCKET` に蓄積されている `(master_id, lv)` ごとの裸ステータス（`kaihi_naked`, `taisen_naked`, `sakuteki_naked`, `lucky_naked`）、Lv99上限（`kaihi_max`, `taisen_max`, `sakuteki_max`）、経験値テーブル（`ship_level_exp_pairs`）、改修値（`kyouka`）、特別効果（`sp_effect_items_json`）を直接入力とする。戦闘乱数が介在せず画面表示ステータス 100% 観測可能であるため、**追加出撃ゼロで Phase 0〜1 から即座に厳密検証を完了できる**。

| Card ID | 層 | 検証対象・核心論点 | 依存 | 推論器 | 画面識別 | 必要サンプル | データソース | 相乗り | 着手Phase |
| :--- | :-: | :--- | :--- | :--- | :-: | :--- | :--- | :-: | :-: |
| **F-01** | 0 | **回避・対潜・索敵の Lv1–99 成長式＆端数丸め識別**：$\lfloor(\text{Max}_{99}-\text{Init}_1)\times \text{Lv}/99\rfloor+\text{Init}_1$ vs $(\text{Lv}-1)/98$ 補間 vs `round`/`ceil` の対立AST残差ゼロ検定 | なし | `GROWTH_EXACT` + `AST_PROBE` | ○ | 1艦あたり3–5 Lv点 × 複数艦（既存 `/ship-growth` 蓄積で即充足） | `SHIP_GROWTH_ARCHIVE_BUCKET` (`bounds`, `caps`) | 自動蓄積 | **Phase 0–1** |
| **F-02** | 0 | **ケッコンカッコカリ後（Lv100–185）の線形外挿＆上限境界検証**：Lv99式が Lv100+ にもそのまま延長されるか、境界折れ・上限キャップ・艦種別例外の有無を検証 | F-01 | `GROWTH_EXACT` | ○ | Lv100–185 の実測点群（高Lv艦5–10隻分） | `SHIP_GROWTH_ARCHIVE_BUCKET` (`bounds`, `caps`) | 自動蓄積 | **Phase 1** |
| **F-03** | 0 | **改造艦の仮想初期値 $\text{Init}_1$ 逆算＆装備シナジー／特別効果分離整合性**：Lv1が存在しない改造艦の複数Lv点から整数 $(\text{Init}_1, \text{Max}_{99})$ を逆算し、装備ボーナス・海色リボン/白たすき・対潜近代化改修（`kyouka`）の引き算整合性を検証 | F-01 | `GROWTH_EXACT` | ○ | 改造艦あたり 3–6 Lv点 | `SHIP_GROWTH_ARCHIVE_BUCKET` + `synergy-manifest` | 自動蓄積 | **Phase 1** |
| **F-04** | 0 | **累積経験値テーブル規則＆ケッコン時 HP・運増加の分布検証**：`ship_level_exp_pairs` の区間漸化式（Lv1–185）およびケッコン時の HP増加（+4〜+9・最大HP上限則）と運増加（+3〜+6 離散分布）の検証 | なし | `GROWTH_EXACT` + `EPROC_BINOM` | ○ | EXP: 全Lv対で決定論<br>HP/運: ケッコン履歴20–50隻 | `SHIP_GROWTH_ARCHIVE_BUCKET` (`exp`, `bounds`) | 自動蓄積 | **Phase 2** |

#### E系：煙幕・警戒陣・気球・新仕様（6カード）＋ X系：対象外境界（6領域）

| ID | 層 | 対象領域・検証論点 / 隔離理由 | 依存 / 代替方針 | 推論器 / 状態 | 画面識別 | 必要サンプル / 根拠 | 推奨マス / 扱い | Phase |
| :--- | :-: | :--- | :--- | :--- | :-: | :--- | :--- | :-: |
| **E-01** | 3 | 阻塞気球キャップ後ダメージ倍率（味方1.02–1.06 / 敵0.95–0.85・撃沈消滅） | A-05, A-06 | `VERNIER_MLE` + `AST_PROBE` | ○ | 15–30命中/個数 | `4-3-N`, `4-5-T`, `6-4-N` | Phase 3 |
| **E-02** | 4 | 阻塞気球の未解明「航空戦・基地命中補正」 | B-09, E-01 | `EPROC_BINOM` | △ | 400–800攻撃/条件 | `4-3-N`, `4-5-T`, `6-4-N` | Phase 4 |
| **E-03** | 4 | 未解明陸上型分類・新対地装備（R35大発Cc3等）・支援対地タゲ可否 | A-07 | `VERNIER_MLE` + `BINARY_BOUND` | ○ | タゲ3–5 / 倍率15–25 | `6-4-N`, `4-5-T` | Phase 3 |
| **E-04** | 4 | 煙幕 × 特殊砲撃・航空戦・対潜戦の未解明相互作用 | B-04, B-09, C-03 | `EPROC_BINOM` | △ | 300–500攻撃/フェーズ | `6-5-A`, `1-5` | Phase 4 |
| **E-05** | 4 | 警戒陣 × 夜戦・航空戦・対潜戦・基地航空隊の未解明影響 | B-06 | `HIER_BAYES` | △ | 300–600攻撃/フェーズ | `1-5`, `5-3-P` (イベ期間) | Phase 4 |
| **E-06** | 4 | 新実装艦・新装備・イベント海域火力特効の逐次スクリーニング＆変化点監視 | 全層参照 | `VERNIER_MLE` + `E_DETECTOR` | ○ | 特効10–25 / 変化点114–330 | `1-1-A`, `6-5-A`, イベ海域 | Phase 4 |
| **X-01** | — | **対象外**: 内部熟練度EXP（0–120連続値）の精密逆算 | 実験時は `0` または `>>`（MAX）固定 | `out_of_scope` | 不可 | 表示は8段階記号のみ・交絡過多 | 公開ページに対象外明記 | 固定 |
| **X-02** | — | **対象外**: 観測等価な端数切捨て位置の内部コード特定（例: 夜戦CI運50+ A/C/AC） | 恒等クラスとして1代表式へ正規化 | `out_of_scope` | 不可 | 全入力で出力完全一致 | 識別不能タグ付与 | 固定 |
| **X-03** | — | **対象外**: 敵艦対空の割合/固定分離＆敵艦載機残数の直接追跡 | 自軍経験残存率＋外部事前分布(Red/Yellow) | `out_of_scope` | 不可 | 敵撃墜数・残数非表示 | シミュレータで警告帯付 | 固定 |
| **X-04** | — | **対象外**: $\Delta \le 1\text{–}2\%\text{pt}$ の微小確率差（夜戦開始マス-1%等） | 感度分析足切り（撃破率影響 $\le 0.16\%\text{pt}$） | `out_of_scope` | 困難 | 38,922〜78,480試行必要 | ゼロ近似/外部DB参照 | 固定 |
| **X-05** | — | **対象外**: イベント海域の「命中特効・回避特効」単独精密推定 | 火力特効の半分を暫定事前分布→弱更新 | `out_of_scope` | 困難 | $\Delta=5\%\text{pt}$ でも1,372–3,130要 | 階層ベイズ弱更新のみ | 固定 |
| **X-06** | — | **対象外**: レア艦ドロップ率推定・所持数減衰（Dupe Decay）検定 | 外部統計を事前分布とした残周回予測のみ | `out_of_scope` | 困難 | 1%±20%に9,508周、減衰3,068周 | 個人検証対象外を明示 | 固定 |

---

## 3. 数理推論・誤差管理・変化点監視アルゴリズム詳細設計

`packages/fusou-verification-core` に実装する5つのコア推論アルゴリズムの数理仕様と入出力契約を定義する。

### 3.1 装甲乱数ノギス定理（mod 5 位相定理）＋ Joint `(A, C₀)` Discrete MLE

防御力式 $\text{DEF}(k) = 0.7A + 0.6k$（$k \in \{0, 1, \dots, \lfloor A \rfloor - 1\}$）において、残弾薬補正 1.0・貫通ダメージ条件下で観測最小値 $d_{\min}$ と観測最大値 $d_{\max}$ が得られたとき、真の攻撃力 $\text{Atk}$ の厳密存在区間は次式で与えられる。

$$\text{Atk} \in \left[\, \max(d_{\min} + \text{DEF}_{\max},\; d_{\max} + \text{DEF}_{\min}), \;\; \min(d_{\min} + \text{DEF}_{\max} + 1,\; d_{\max} + \text{DEF}_{\min} + 1) \,\right)$$

防御力スパン $\Delta_{\text{def}} = 0.6(A-1)$ の小数部 $\phi = (0.6(A-1)) \bmod 1$ に対し、期待区間幅は $E[W] = 1 - 2\phi(1-\phi)$ となる。

- **実装ルール（ノギス選定制約）**:
  - 単独検証では $A \equiv 0 \text{ または } 2 \pmod 5$（イ級 $A=5$, カ級 $A=7$, ホ級 $A=12$, イ級後期 $A=22$；$E[W] = 0.52$）を最優先ターゲットとし、$A \equiv 1 \pmod 5$（単独では $E[W]=1.00$）単独での小数逆算を警告する。
  - **奇偶デュアルノギス**: 同一攻撃力 $\text{Atk}$ をイ級（$A=5$: 奇数小数位相 `{.1,.3,.5,.7,.9}`）とロ級（$A=6$: 偶数小数位相 `{.0,.2,.4,.6,.8}`）の両方へ当てた存在区間の積集合をとり、幅 **0.30〜0.40** を達成する。
- **Joint Discrete MLE（`A-01` ブートストラップ校正）**:
  1. 候補整数装甲 $A \in [1, 120]$ とグリッド上の基礎定数 $C_0 \in [0.00, 10.00]$（刻み $0.01$）および自然発生4交戦形態 $m_e \in \{1.2, 1.0, 0.8, 0.6\}$ に対し、離散ダメージ確率質量関数 $P(D = d \mid A, C_0, F_i, m_{e,i}) = \frac{1}{A}\sum_{k=0}^{A-1} \mathbb{I}\!\left[\lfloor (F_i + C_0)m_{e,i} - (0.7A + 0.6k) \rfloor = d\right]$ を厳密評価する。
  2. 1観測でも確率0（サポート外）となる $(A, C_0)$ の対数尤度は $-\infty$ として即時棄却し、残存実行可能集合上で対数尤度最大値 $(\hat{A}, \hat{C}_0)$ と 95% 尤度比信頼区間（$\Delta \ell \le 1.92$）を出力する。

### 3.2 15–39 無歪クリティカル窓と対立AST即時反証プローブ生成器

- **15–39 無歪クリティカル窓判定器**:
  ターゲット装甲 $A$ に対し、通常命中最大ダメージ $\lfloor \text{Atk} - 0.7A \rfloor \le 39$ かつクリティカル最小ダメージ $\lfloor \lfloor 1.5\text{Atk} \rfloor - (1.3A - 0.6) \rfloor \ge 15$ を同時に満たす安全区間 $[\text{Atk}_{\min}(A), \text{Atk}_{\max}(A)]$（例: $A=5 \Rightarrow [14, 43]$, $A=22 \Rightarrow [29, 55]$, $A=48 \Rightarrow [52, 73]$）を厳密判定し、範囲外のログは `crit_policy: "unambiguous_non_crit"` フィルタで自動除外する。
- **対立AST即時反証プローブ（`AST_PROBE`）**:
  カード定義の `rival_models` $\{M_1, M_2, \dots, M_K\}$ に対し、任意入力ベクトル $x$（素火力 $F$、改修値 $\bigstar$、交戦形態、残弾等）における離散ダメージ分布 $P_{M_j}(D=d \mid x)$ を厳密列挙し、以下を最大化する最適入力 $x^*$ を算出する。
  - **即時反証確率**: $p_{\text{falsify}}(x; M_1, M_2) = \sum_{d:\, P_{M_2}(d\mid x)=0} P_{M_1}(d\mid x)$（一方のモデルで発生確率0の「禁止整数」を引く確率）
  - **全変動距離（TVD） / ジェンセン・シャノン情報量（JSD）**: サポートが完全一致しない場合でも分布差が最大となる位相を選択。
  - 例：`A-05` 航空戦キャップ 170 vs 220 係争では、艦爆（46機でも 126.7 でキャップ未達）を自動棄却し、**46機スロット艦攻（1.5倍側: 175.5 vs 200.3、差 24.8）または基地航空隊陸攻×陸偵（177.6 vs 222.9、差 45.3）** を最適プローブとして自動選出する。
- **非対称誤差伝播ガード**:
  DAG エッジごとに局所感度 $\left|\frac{\partial \text{Atk}_{\text{down}}}{\partial \text{Atk}_{\text{up}}}\right|$ を計算し、(a) 上流カード検証時にキャップ超過域（圧縮率 $1/(2\sqrt{E})$ で感度消失）へ入っていないか警告、(b) 対地多層倍率（最大18.94倍増幅）など高増幅エッジでは上流カードに要求する最大許容区間幅 `max_interval_width` を自動強化する。

### 3.3 確率検証エンジン（線形クリップEIG + ハイブリッド獲得 + ペア対照 + e-process + 完全階層ベイズ）

1. **線形クリップ対応ハイブリッド獲得関数（OED Stage 1）**:
   命中式 $\text{Hit\%} = \lfloor \min(\max((A_{\text{atk}} - E_{\text{post}}), 10) \times M_{\text{def}}, 96) \rfloor + \text{Acc}_{\text{prof}} + 1$ に対し、現在のパラメータ事後分布 $p(\theta \mid \mathcal{D})$ と潜在ノイズ（cond誤差・敵編成揺らぎ $\sigma_\nu$）をモンテカルロ積分し、キャップ踏み（$p \ge 97\%$ または $p \le 11\%$ での情報量ゼロ崩壊）を自動ペナルティ化するコスト正規化獲得関数を最大化する。
   $$U(x) = \frac{0.35\,\text{EIG}_{\text{param}}(x) + 0.65\,\text{EIG}_{\text{model}}(x)}{\text{ResourceCost}(x)}$$
   さらに 10% の確率で中間操作水準（例: 主砲本数 $n=2$）を割り当てる一様探索ガードを組み込み、誤モデルによる端点集中（循環論法）を防止する。結果として最適命中帯は自然に **89–92%（または 18–22%）** へシフトする。
2. **ペア対照編成自動要求**:
   敵回避の事前不確実性 $\sigma_E \ge 2.0$ のとき、同一艦隊内に基準対照艦（フィット0・操作変数ベースライン）と検証艦を同時に配置し、階層モデル内で戦闘単位ランダム効果（共通敵回避 $E$）を相殺する。
3. **Anytime-valid ベータ二項混合マルチンゲール e-process**:
   帰無仮説 $H_0: p = p_0$（または2群同一 $p_1 = p_2$）に対し、時刻 $t$ までの累積成功数 $S_t$・試行回数 $t$ から共役ベータ混合尤度比（e-value）を逐次更新する。
   $$E_t = \frac{\int_0^1 p^{S_t}(1-p)^{t-S_t}\,\text{Beta}(p; \alpha_0, \beta_0)\,dp}{p_0^{S_t}(1-p_0)^{t-S_t}}$$
   Ville の不等式により $\mathbb{P}_{H_0}(\exists t \ge 1: E_t \ge 1/\alpha) \le \alpha$ が任意の停止規則（毎回覗き見）に対して成立する。$\alpha = 0.05$（閾値 $E_t \ge 20$）および反転による 95% Anytime-valid 信頼列 $[L_t, U_t]$ を常時算出・公開する。
4. **2次元グリッド完全階層ベイズ（Full Hierarchical Bayes）**:
   複数層 $j = 1, \dots, J$（例: 艦種別・番艦別・煙幕重数別）の成功数 $(y_j, n_j)$ に対し、超パラメータ $(\mu, \log\kappa)$（平均と集中度、$\alpha = \mu\kappa, \beta = (1-\mu)\kappa$）を 2次元グリッド上で数値積分し、各層の周辺事後分布 $p(\theta_j \mid \mathbf{y}, \mathbf{n})$ と 95% 信用区間を算出する（プラグイン経験ベイズの過小被覆を回避）。

### 3.4 メンテナンス変化点監視（Shiryaev-Roberts E-detector）

確定済み（`verified`）カードへ流入し続ける日常・相乗りログに対し、`period_tag`（メンテナンス境界）を跨いで次の再帰統計量を更新する。

$$R_t = (1 + R_{t-1}) \cdot e_t(y_t), \qquad R_0 = 0$$

ここで $e_t(y_t)$ は確定済みモデル $P_0$ に対する対立変化モデル（例: ダメージサポート逸脱または確率 $\pm 5\%\text{pt} / \pm 10\%\text{pt}$ シフト混合）の1ステップ e-value である。
- **通常閾値**: $C = 5{,}000$（$\text{ARL}_0 \ge 5{,}000$ 観測、事前200観測誤報率 ~0.8%、-5%pt 変化の中央値遅延 330観測、-10%pt は 114観測）
- **長期厳格モード**: $C = 10{,}000$（$\text{ARL}_0 \ge 10{,}000$、カードYAMLで設定可能）
- **発報時アクション**: `R_t >= C` 到達時、該当カードへ `stale_after_maint` を付与し、DAG下流の全依存カードへ警告フラグを伝播、D1 `changepoint_events` に記録して公開ページおよび再検証キューへ自動通知する。

### 3.5 閉ループ自己検証シミュレータ統合（認識論的不確実性 + VoI）

`packages/fusou-sim-core` は、検証済みカードの点推定ではなく **事後サンプル集合 $\{\theta^{(s)}\}_{s=1}^{S}$**（例: $S=200$ ドロー）を内包し、2重モンテカルロ（外側: パラメータ事後ドロー、内側: 戦闘乱数 50,000試行相当の層別割当）を実行する。
- **出力の2分解**:
  - モンテカルロ試行誤差（Aleatoric / MC Error: 50,000試行で $\pm 0.19\text{–}0.44\%\text{pt}$）
  - 認識論的パラメータ不確実性バンド（Epistemic 95% Credible Band: 未検証・検証途上カードに起因する幅）
- **情報価値（Value of Information: VoI）逆算**:
  各カード $c$ のパラメータ分散を仮に0（完全確定）にしたときの目的指標（ボス撃破率・道中撤退率）の予測分散減少量 $\text{Var}(\mathbb{E}[Y \mid \theta_c])$ を Sobol 1次感度として算出し、「いまこの編成の精度を上げるために次に検証すべきカード Top 3」を `/simulator` から `/verification/proposer` へフィードバックする。

### 3.6 既存 `/ship-growth` データを用いたパラメータ成長式検証アルゴリズム（`GROWTH_EXACT`）

既存の `/ship-growth`（`SHIP_GROWTH_ARCHIVE_BUCKET` の Brotli 圧縮スナップショット `bounds` / `caps` / `exp`）から得られる観測点集合 $\{(m, L_i, y_i)\}$ を入力とし、以下の3段階の決定論的・区間逆算アルゴリズムを `fusou-verification-core::growth` に実装する。

1. **対立成長式（AST）の残差ゼロ即時反証（`F-01`, `F-02`）**:
   Lv1初期値 $\text{Init}_1$ と Lv99上限 $\text{Max}_{99}$ が確定している艦 $m$ について、以下の対立式 $g_k(L; \text{Init}_1, \text{Max}_{99})$ の予測整数と実測 `kaihi_naked` / `taisen_naked` / `sakuteki_naked` の不一致件数（残差 $r_i = y_i - g_k(L_i) \ne 0$）を全観測 Lv にわたり厳密集計する。
   - $M_{\text{floor99}}$: $\left\lfloor (\text{Max}_{99} - \text{Init}_1) \times \frac{L}{99} \right\rfloor + \text{Init}_1$（通説モデル）
   - $M_{\text{floor98}}$: $\left\lfloor (\text{Max}_{99} - \text{Init}_1) \times \frac{L - 1}{98} \right\rfloor + \text{Init}_1$（両端固定線形補間）
   - $M_{\text{round99}}$: $\text{round}\!\left((\text{Max}_{99} - \text{Init}_1) \times \frac{L}{99}\right) + \text{Init}_1$
   - 決定論的成長式では **1点でも残差 $\ne 0$（かつ近代化改修・装備ボーナス分離汚染がない確認済み点）が出ればその対立モデルは即時反証** される。Lv100–185 領域でも同一式を適用し、境界異常（ケッコン後の丸め変化・上限頭打ち）を自動検出する。
2. **改造艦の仮想初期値 $\text{Init}_1$ 逆算ノギス（`F-03`）**:
   改造後のみ存在する艦（例：`afterlv = 70`）では Lv1 の実測が存在しない。各観測点 $(L_i, y_i)$ が式 $y_i = \lfloor (\text{Max}_{99} - I_1) \cdot L_i / 99 \rfloor + I_1$ を満たす整数ペア $(I_1, \text{Max}_{99})$ の実行可能集合 $\mathcal{F}_i$ を求め、複数Lv点の積集合 $\bigcap_i \mathcal{F}_i$ をとることで、未観測の仮想初期値 $\hat{I}_1$ を厳密特定し、併せて `ship_growth.ts` の装備・シナジー・特別効果（海色リボン/白たすき）控除ロジックに漏れがないか（異常残差の外れ値検知）を監査する。
3. **経験値漸化式＆ケッコン増分検証（`F-04`）**:
   `ship_level_exp_pairs` の全レベル差分から Lv帯ごとの増分規則（線形・二次・高Lv帯の急増係数）を照合し、ケッコン前後の HP・運差分（`lucky_naked` の推移）から増加量の最小/最大境界と離散分布を評価する。

---

## 4. FUSOUモノレポ詳細実装設計（Rust / WASM / Cloudflare / DuckDB-WASM）

既存の FUSOU コードベース（`Cargo.toml`, `packages/FUSOU-APP`, `packages/FUSOU-WORKFLOW`, `packages/FUSOU-WEB`）への具体的な配置とインターフェースを定義する。

### 4.1 パッケージ構成と新規・改修ファイルマップ

| パッケージ / ディレクトリ | 種別 | 主な責務・実装モジュール |
| :--- | :---: | :--- |
| `packages/fusou-verification-cards/` | 新規 | 全54カード定義 (`cards/A-01.card.yaml`〜`F-04.card.yaml`), 対象外境界定義 (`out_of_scope/X-01.yaml`〜`X-06.yaml`), 一次情報源レジストリ (`sources/primary_sources.yaml`), JSON Schema (`schema/card.schema.json`), CIバリデータ |
| `packages/fusou-verification-core/` | 新規 (Rust) | `src/card.rs` (YAMLパーサ & DAGトポロジカルソート), `src/projection.rs` (Screen-Only型・敵カットイン露呈ゲート), `src/vernier.rs` (ノギス逆算 & Joint MLE), `src/ast_probe.rs` (対立AST & 15–39無歪窓), `src/growth.rs` (`/ship-growth` 成長式検証 `GROWTH_EXACT`), `src/eprocess.rs` (ベータ二項e-process & 信頼列), `src/hier_bayes.rs` (2Dグリッド階層ベイズ), `src/changepoint.rs` (Shiryaev-Roberts E-detector), `src/bin/fusou-verify.rs` (ローカルCLIランナー) |
| `packages/fusou-oed-wasm/` | 新規 (Rust/WASM) | `src/stage1.rs` (最適点 $x^*$ / ハイブリッドEIG獲得関数), `src/stage2.rs` (等価クラス圧縮 + ビームサーチ B=24 + 装備排他割当 + ペア対照), `src/piggyback.rs` (日常周回相乗りレコメンダー), `src/wasm.rs` (`wasm-bindgen` + `wasm-bindgen-rayon` Web Worker エントリ) |
| `packages/fusou-sim-core/` | 新規 (Rust/WASM) | `src/engine.rs` (5階層DAG事後分布バインド対応モンテカルロ), `src/epistemic.rs` (認識論的不確実性バンド + Sobol VoI), `src/wasm.rs` (FUSOU-WEB `/simulator` 連携) |
| `packages/FUSOU-APP/src-tauri/src/` | 既存改修 | `verification/projection.rs` (ホワイトリスト画面射影), `verification/cond_tracker.rs` (逐次実行可能cond集合トラッカー), `verification/bauxite_loss.rs` (補給ボーキ÷5復元), `verification/parquet_writer.rs` (ローカルParquet書出), `senders/verification_log_sender.rs` (10出撃バッチAvro送信) |
| `packages/configs/configs.toml` | 既存改修 | `[app.verification_sender]` セクション追加（`enable`, `allow_local_parquet`, `batch_size = 10`, `ingest_endpoint`） |
| `packages/FUSOU-WORKFLOW/src/` | 既存改修 | `verification_compactor.ts` (毎時1回 R2 Avro→Parquetコンパクション), `verification_evaluator.ts` (WASM/TS推論・E-detector更新・D1記録・公開JSONスナップショット生成) |
| `packages/FUSOU-WEB/` | 既存改修 | `migrations/verification-index/*.sql` (D1スキーマ), `src/server/routes/verification.ts` (Hono API), `src/middleware.ts` (対象ルート限定 COOP/COEP ヘッダー), `src/pages/verification/**` (公開ポータル全画面), `src/components/features/combat-research/{solid,react}/**`, `src/features/simulator/{advisor,engine,verification}/**` |

### 4.2 `FUSOU-APP` 画面射影・潜在condトラッカー・ボーキ逆算の実装詳細

#### 1. `ScreenProjectionLayer`（`packages/FUSOU-APP/src-tauri/src/verification/projection.rs`）
`json_parser.rs` が生成する `EmitData`（および戦闘・補給・母港イベント）を購読し、画面表示等価な `ScreenAttackEvent` へ変換する。変換関数は生の `api_cond`, `api_eParam`, 未露呈の `api_eSlot`, `api_cl_list`, `api_f_lostcount`, `api_e_lostcount` の直接参照を型レベルで禁止するラッパー経由でのみ受け取る。

**敵カットイン露呈ゲート（Enemy Cut-In Visibility Gate）**:
- 敵の攻撃イベント（`attacker_side == Side::Enemy`）において、**画面上でカットイン演出が発動したか（`enemy_cutin_observed == true`）** を明示判定する（敵弾着観測射撃、敵夜戦CI、敵戦爆連合CVCI、敵対空CI等）。
- カットインが発動したイベントに限り、**演出上でアイコン表示された装備スロットの種別（カテゴリ・アイコン分類）のみ** を `enemy_cutin_revealed_equip_categories` として抽出する（例：徹甲弾CIなら `[MainGun, ApShell, Seaplane]`、主電CIなら `[MainGun, Radar, Seaplane]`、魚雷CIなら `[Torpedo, Torpedo]`）。
- これにより、画面上に実際に表示された装備種別から得られる確定情報（例：敵が電探または徹甲弾を積んでいる事実）を最大限正しく活かしつつ、**非カットイン時や演出に映らない残余スロットの `api_eSlot`・および敵隠しステータス数値 `api_eParam` の漏洩は 0% に封じ込める**。

```rust
/// 画面から直接観測できる情報のみを保持する厳格な射影レコード
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScreenAttackEvent {
    pub event_uuid: String,
    pub period_tag: String,              // メンテ単位タグ
    pub occurred_at_unix_ms: i64,        // OS実時計（cond回復追跡用）
    pub map_area_id: u16,
    pub map_info_no: u16,
    pub cell_id: u16,
    pub is_exercise: bool,               // 演習フラグ（通常検証パイプラインでは常に除外）
    pub phase: CombatPhase,              // DayShelling, Torpedo, ASW, Aerial, Night, Support, LBAS
    pub attacker_side: CombatSide,       // Own | Enemy（敵カットイン判定および被弾解析に必須）
    pub engagement: EngagementForm,      // Parallel, HeadOn, TAdv, TDisadv
    pub own_formation: Formation,
    pub enemy_formation: Formation,
    pub ui_air_state: UiAirState,        // ASPlus, AS, Blank, AI (拮抗・劣勢は Blank へ統合)
    pub ui_smoke_level: u8,              // 0, 1, 2, 3（展開演出から分類）
    pub attacker_slot_index: u8,
    pub attacker_ship_master_id: Option<u32>,     // 自艦のみ確定ID、敵艦は視覚種別IDを別フィールドへ
    pub attacker_level: Option<u16>,
    pub attacker_luck: Option<u16>,
    pub attacker_displayed_stats: Option<DisplayedStats>, // 自艦表示火力・雷装・対潜・索敵・装甲・HP
    pub attacker_damage_state: DamageState,       // None, Shouha, Chuuha, Taiha
    pub attacker_equips: Vec<ScreenEquipInfo>,    // 自艦のみ全装備 (master_id, star, ui_proficiency_rank 0..=7)
    pub attacker_ui_cond_icon: Option<UiCondIcon>,// 自艦のみ (Sparkle, Normal, MamiyaBlink, Orange, Red)
    pub attacker_cond_interval: Option<(u8, u8)>, // Screen-Only Cond Tracker 推定実行可能区間 [min, max]
    pub attacker_ammo_ratio_est: Option<f32>,     // 自艦のみマス遷移消費則から決定論追跡した残弾比
    pub enemy_visual_id: u32,                     // 敵グラフィック種別ID（生 api_eParam は一切非保持）
    pub enemy_max_hp: u32,
    pub enemy_hp_before: u32,
    pub enemy_cutin_observed: bool,               // 敵カットイン攻撃戦・演出発動フラグ
    pub enemy_cutin_visual_type: Option<String>,  // 例: EnemySpottingAp, EnemySpottingRadar, EnemyNightTorpCi, EnemyCvci
    pub enemy_cutin_revealed_equip_categories: Vec<RevealedEquipCategory>, // 演出表示アイコン由来のみ（非表示スロット除外）
    pub observed_damage: u32,                     // 整数ダメージ（0 = MISS or かすり）
    pub is_miss: bool,                            // 画面 MISS 演出
    pub ui_crit_banner: bool,                     // 画面 CRITICAL 表示有無（40以上強制ON/14以下強制OFF）
    pub own_cutin_visual_type: Option<String>,    // 自軍弾着/CVCI/夜戦CI/タッチ/AACI の画面演出種別
    pub is_protect_flagship: bool,                // かばう前方スライド演出
    pub contributor_scope: ContributorScope,      // SoloOwner 固定（将来の別計画書オプトイン拡張用予約フィールド）
}
```

#### 2. `ScreenOnlyCondTracker`（`cond_tracker.rs`）
- **状態表現**: 艦インスタンスIDごとに「実行可能 cond 整数ビットセット `u128`（ビット 0..=100）」と「最終更新時刻 `last_ts`」を保持する。
- **遷移規則**:
  1. **時間経過**: 母港滞在中の経過秒 $\Delta t$ に対し、サーバー3分回復ティック位相の不確定性（$\lfloor \Delta t / 180 \rfloor$ または $\lceil \Delta t / 180 \rceil$ 回、最大49上限）をビットセットの論理シフト和で伝播する。
  2. **戦闘終了**: 昼戦/夜戦実施・勝利ランク（S/A/B/C/D）・MVP・旗艦の決定論的増減則を各ビットへ適用する。
  3. **画面アイコン射影制約**: 画面観測した `ui_cond_icon`（キラキラ `50..=100`、通常 `40..=49`、間宮点滅 `30..=39`、橙 `20..=29`、赤 `0..=19`）とのビット積（AND）で実行可能集合を逐次絞り込む（空集合になった場合のみ当該アイコン区間へ安全リセット）。
- **達成精度（試算）**: 隠し `api_cond` 不使用で MAE **1.11**（間宮点滅あり）/ **1.50**（間宮なし）、キラ閾値（53以上）誤判定率 **1.96%**。

#### 3. `BauxitePlaneLoss`（`bauxite_loss.rs`）
- 1戦撤退直後の補給イベントで「補給前ボーキ − 補給後ボーキ」の差分を検出し、$\Delta \text{Bauxite} / 5$ を「総被撃墜機数」として直前戦闘の航空戦イベントへ紐づける（単一艦戦スロ時は Stage 1 純粋撃墜、敵制空0マス＋単一攻撃機スロ時は Stage 2 純粋撃墜として `D-02` / `D-04` へ自動登録）。

### 4.3 検証カード宣言的スキーマ（`packages/fusou-verification-cards`）

全54カード（戦闘50＋成長4）は以下の統一 YAML スキーマ（`schema/card.schema.json`）で管理し、CI で DAG 非循環性・参照整合性・数式構文を自動検証する。

```yaml
card_id: "A-05-air-cap-170-vs-220"
version: "2026.12.v1"
domain: "attack_power"                # attack_power | accuracy_evasion | trigger_order | aerial_aa | new_mechanics | ship_growth
layer: 2
title: "開幕航空戦・基地航空隊ソフトキャップ値（170 vs 220 係争）の確定検証"
summary: "国内Wiki/英語メイン(170)と英語Fandom詳細(220)で乖離する開幕航空戦攻撃力キャップ値を、46機スロ艦攻(1.5倍側)および基地陸攻×陸偵で確定する。"
dependencies: ["A-01", "A-02d", "D-01"]
identifiability: "full_screen_only"   # full_screen_only | conditional_oed | partial_boundary

formula_display:
  latex: "A_{\\text{cap}} = \\begin{cases} A_{\\text{pre}} & (A_{\\text{pre}} \\le C_{\\text{air}}) \\\\ C_{\\text{air}} + \\sqrt{A_{\\text{pre}} - C_{\\text{air}}} & (A_{\\text{pre}} > C_{\\text{air}}) \\end{cases}"
  primary_hypothesis: "C_air = 170"

screen_filter:
  phase: ["aerial_opening", "lbas"]
  map_nodes: ["1-1-A", "6-5-A"]
  exclude_exercise: true
  air_state: ["ASPlus"]
  bauxite_loss_eq: 0                  # 残機数確定のため被撃墜0機を保証
  crit_policy: "unambiguous_or_support_separated"

manipulated_vars:
  - name: "slot_size_and_plane"
    values: ["tb_46slot_1.5x", "lbas_18slot_recon"]

rival_models:
  - id: "M_cap_170"
    label: "Cap = 170 (日本Wiki / 英語メイン解説)"
    expr: "cap_soft(atk_pre, 170.0)"
  - id: "M_cap_220"
    label: "Cap = 220 (英語Fandom詳細ページ)"
    expr: "cap_soft(atk_pre, 220.0)"

inference_engine:
  type: "ast_probe_and_vernier_mle"
  stopping_rules:
    min_bayes_factor: 100.0
    min_observations: 10
  changepoint_monitor:
    method: "shiryaev_roberts_e_detector"
    threshold_C: 5000
    on_alarm: "mark_stale_and_cascade_downstream"

primary_sources:
  - type: "wiki_community"
    author: "艦これ攻略Wiki / 検証コミュニティ"
    title: "2021-03-01 アップデート キャップ値改定まとめ"
    url: "https://wikiwiki.jp/kancolle/"
    published_at: "2021-03-01"
    notes: "航空戦・対潜・支援=170 と記載"

piggyback_eligible: false
recommended_maps: ["1-1-A", "6-5-A"]
status: "disputed"                    # unverified | calibrating | verified | disputed | stale_after_maint
```

### 4.4 ストレージ・D1/R2 役割厳格分離・Cloudflareコスト最適化設計

#### A. 鉄則：「全データ本体は R2、D1 は超軽量な参照インデックスのみ」

2026年以降の Cloudflare 料金体系（Workflows ステップ課金、D1 Free 10万行書込/日・インデックス書込課金、R2 Egress無料・\$0.0185/GB-月）の下でコスト暴走を構造的に不可能にするため、**データ本体（生ログ・集計結果・事後分布ドロー・対立AST評価表・チャート系列・一次出典・成長曲線データ）はすべて R2 に格納し、D1 には「R2 オブジェクトへのポインタと軽量ステータス索引」だけを置く** 役割分離を徹底する。

| 層 | 保存先 | 格納するもの（具体オブジェクト / テーブル） | 課金・アクセス特性 |
| :--- | :--- | :--- | :--- |
| **データ本体層（全ペイロード）** | **Cloudflare R2**<br>（`VERIFICATION_DATA_BUCKET` または `BATTLE_DATA_BUCKET` プレフィックス + 既存 `SHIP_GROWTH_ARCHIVE_BUCKET`） | ① `verification/parquet/{period_tag}/{card_id}/part-*.parquet`（Screen-Only Parquet、zstd圧縮）<br>② `verification/published/{snapshot_id}/summary.json`（全体KPI）<br>③ `verification/published/{snapshot_id}/dag.json`（5階層DAG全ノード/エッジ/誤差伝播）<br>④ `verification/published/{snapshot_id}/cards/{card_id}.json`（各カードの数式・対立AST比較・事後分布ドロー・診断チャート系列・一次出典・変化点時系列、5–30KB）<br>⑤ `verification/published/{snapshot_id}/changelog.json`（メンテ変化点履歴）<br>⑥ `SHIP_GROWTH_ARCHIVE_BUCKET`（既存 `/ship-growth` Brotli スナップショット：`F-01`〜`F-04` 入力） | **Egress \$0**。公開閲覧時は Cloudflare Edge Cache 経由で R2 から直接配信するため、アクセスが増えても D1 読取・Worker CPU はほぼ増えない |
| **軽量参照インデックス層** | **Cloudflare D1**<br>（`VERIFICATION_INDEX_DB`：わずか4つの超軽量ポインタテーブルのみ） | ① `published_snapshots`（最新 `snapshot_id` → `r2_prefix` ポインタ：1公開あたり1行）<br>② `verification_card_index`（54+6行固定のカード一覧インデックス：`card_id`, `domain`, `layer`, `status`, `sample_count`, `r2_detail_key` のみ。**JSON Blob や事後ドロー配列は一切持たない**）<br>③ `verification_parquet_index`（R2 Parquet ファイルパス・行数・SHA-256 のマニフェスト索引。既存 `BATTLE_INDEX_DB` の `archived_files` と同型）<br>④ `changepoint_alert_index`（発報イベントID・対象カード・`r2_trace_key` ポインタのみ） | 毎時1回コンパクション時の D1 書込は最大でも数十行（月数万行以下）。公開ページ閲覧は Edge Cache ヒット時 **D1 読取 0回**、キャッシュミス時でも `published_snapshots` 1行のみ |
| **バッチ集約層** | **Cloudflare Workflows**<br>（`FUSOU-WORKFLOW`） | `FUSOU-APP` から 10出撃バッチ Avro PUT → **毎時1回のみ** 起動（月720回 × 5ステップ = **月3,600ステップ**）で R2 Parquet 化・推論実行・R2 公開 JSON 生成・D1 ポインタ更新を完了 | 1戦闘1Workflow・生ログD1直書きを厳禁。Paid 無料枠50万ステップの 0.72% |

| ユーザー規模（月間出撃数） | アンチパターン（1戦闘1WF＋D1生挿入/JSON格納） | 推奨アーキテクチャ（R2データ本体＋D1軽量ポインタ＋毎時WF＋クライアントWASM） | 削減率 |
| :--- | :---: | :---: | :---: |
| **個人〜小規模（1〜30人 / 0.06〜1.8万出撃）** | Free枠超過・停止リスク | **\$0.00/月（Free枠内）** *(※Worker CPU 10ms超過時のみ Paid基本 \$5.00/月)* | — |
| **コミュニティ規模（500人 / 75万出撃）** | **\$482.59/月** | **\$6.15/月**（Paid \$5.00 + R2 \$0.40 + D1/WF \$0.75 試算） | **98.7%削減** |

#### B. D1 超軽量参照インデックス DDL（`packages/FUSOU-WEB/migrations/verification-index/0001_init.sql`）

D1 には JSON 本文や時系列・事後分布ドローを一切保存せず、**R2 オブジェクトを参照するためのポインタと高速フィルタ用の最小スカラー列のみ**を定義する。

```sql
-- 1. 公開スナップショットの最新ポインタ（公開ページはここを1行読むだけで R2 プレフィックスを特定）
CREATE TABLE IF NOT EXISTS published_snapshots (
    snapshot_id TEXT PRIMARY KEY,
    period_tag TEXT NOT NULL,
    r2_prefix TEXT NOT NULL,              -- 例: verification/published/20261220T0600Z/
    verified_count INTEGER NOT NULL DEFAULT 0,
    total_cards INTEGER NOT NULL DEFAULT 54,
    active_alerts_count INTEGER NOT NULL DEFAULT 0,
    manifest_sha256 TEXT NOT NULL,
    is_latest INTEGER NOT NULL DEFAULT 0,
    published_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 2. 全54+6カードの超軽量カタログ索引（詳細JSON本体・数式・一次出典・事後分布はすべて r2_detail_key 先の R2 に格納）
CREATE TABLE IF NOT EXISTS verification_card_index (
    card_id TEXT PRIMARY KEY,
    domain TEXT NOT NULL,                 -- attack_power | accuracy_evasion | trigger_order | aerial_aa | new_mechanics | ship_growth | out_of_scope
    layer INTEGER NOT NULL,               -- 0..4 (-1 for out_of_scope)
    status TEXT NOT NULL,                 -- unverified | calibrating | verified | disputed | stale_after_maint | out_of_scope
    identifiability TEXT NOT NULL,        -- full_screen_only | conditional_oed | partial_boundary | out_of_scope
    piggyback_eligible INTEGER NOT NULL DEFAULT 0,
    active_period_tag TEXT,
    sample_count INTEGER NOT NULL DEFAULT 0,
    r2_detail_key TEXT NOT NULL,          -- R2オブジェクトキー: verification/published/<snapshot>/cards/<card_id>.json
    yaml_sha256 TEXT NOT NULL,
    last_verified_at TEXT,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 3. R2 Parquet パーティション参照インデックス（DuckDB-WASM & 毎時コンパクター用マニフェスト）
CREATE TABLE IF NOT EXISTS verification_parquet_index (
    object_key TEXT PRIMARY KEY,          -- 例: verification/parquet/2026-12-18/A-01/part-0001.parquet
    card_id TEXT NOT NULL,
    period_tag TEXT NOT NULL,
    contributor_scope TEXT NOT NULL DEFAULT 'solo_owner', -- 将来のオプトイン別計画書向け予約列
    row_count INTEGER NOT NULL,
    byte_size INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 4. Shiryaev-Roberts E-detector 変化点アラート軽量索引（時系列詳細トレースは r2_trace_key 先の R2 に格納）
CREATE TABLE IF NOT EXISTS changepoint_alert_index (
    event_id TEXT PRIMARY KEY,
    card_id TEXT NOT NULL,
    period_tag TEXT NOT NULL,
    sr_statistic REAL NOT NULL,
    threshold_c REAL NOT NULL,
    alarm_triggered INTEGER NOT NULL DEFAULT 1,
    r2_trace_key TEXT NOT NULL,           -- R2詳細トレースJSONキー
    detected_at TEXT NOT NULL DEFAULT (datetime('now')),
    resolved_at TEXT
);

-- 最小限の複合インデックスのみ作成（D1 インデックス書込課金の最小化）
CREATE INDEX IF NOT EXISTS idx_ps_latest ON published_snapshots(is_latest, published_at);
CREATE INDEX IF NOT EXISTS idx_vpi_card_period ON verification_parquet_index(card_id, period_tag);
CREATE INDEX IF NOT EXISTS idx_cai_open ON changepoint_alert_index(resolved_at, detected_at);
```

#### C. Hono API ルート設計（`packages/FUSOU-WEB/src/server/routes/verification.ts`）

`packages/FUSOU-WEB/src/server/app.ts` に `app.route("/verification", verificationApp)` としてマウントする。すべての `GET` 公開エンドポイントは `published_snapshots` の最新ポインタ経由で R2 事前生成 JSON を返却し、`Cache-Control: public, max-age=300, stale-while-revalidate=600` を付与して Cloudflare Edge Cache で吸収する。

| メソッド | エンドポイント | 認証 | 参照先（R2 / D1）と役割 |
| :--- | :--- | :---: | :--- |
| `GET` | `/api/verification/summary` | 不要 | Edge Cache 300s → R2 `summary.json`（全体KPI・ドメイン進捗・最新アラート） |
| `GET` | `/api/verification/dag` | 不要 | Edge Cache 300s → R2 `dag.json`（5階層DAG 全54+6ノード・エッジ・誤差伝播メタデータ） |
| `GET` | `/api/verification/cards` | 不要 | Edge Cache 300s → R2 `cards-index.json`（または D1 `verification_card_index` 軽量参照） |
| `GET` | `/api/verification/cards/:cardId` | 不要 | Edge Cache 300s → R2 `cards/{cardId}.json`（数式・対立AST・事後分布・チャート系列・一次出典・変化点時系列） |
| `GET` | `/api/verification/cards/:cardId/parquet-manifest` | 不要/Key | D1 `verification_parquet_index` から対象 R2 Parquet キー一覧のみ返却（実体はクライアントが R2 から直接 Range 取得） |
| `GET` | `/api/verification/changelog` | 不要 | Edge Cache 300s → R2 `changelog.json`（`period_tag` 別の変化点発報・再検証履歴） |
| `POST` | `/api/verification/ingest` | Owner Device Token / JWT | **本人検証用（Solo Owner）**：`FUSOU-APP` からの10出撃バッチ Screen-Only Avro 受信 → 画面射影バリデーション（生 `api_cond`/`api_eParam`/`api_eSlot`/`api_cl_list` 検出時は `400` 即拒否）→ R2 一時領域＋`COMPACTION_QUEUE` 投入 |

> [!NOTE]
> **オプトイン複数ユーザー投稿のスコープ分離**:
> 第三者ユーザーからのオプトイン投稿エンドポイント・改ざん/汚染耐性・ユーザー別階層重み付け・同意/撤回フロー・不正スパムに対する課金防衛ラインは、**本計画書では完全にスコープ外（`contributor_scope = 'solo_owner'` 固定）とし、独立計画書 [opt-in-community-verification-ingestion-plan-2026-12-20.md](./opt-in-community-verification-ingestion-plan-2026-12-20.md) へ切り離している**。

#### D. WASM / DuckDB-WASM ブラウザ実行制約への対応（COOP/COEP & Range Request）

- **ルート限定 Cross-Origin Isolation**: `wasm-bindgen-rayon`（マルチスレッドWASM）に必要な `Cross-Origin-Opener-Policy: same-origin` および `Cross-Origin-Embedder-Policy: credentialless` は、`FUSOU-WEB` の Astro ミドルウェアで `/verification/proposer`・`/verification/cards/*`（DuckDB深掘り時）・`/simulator` に限定付与し、サインインOAuthポップアップ（`/auth/*`）等への副作用を防止する。`SharedArrayBuffer` 非対応環境では自動的にシングルスレッドWASMへフォールバックする。
- **DuckDB-WASM HTTP Range 対策**: Firefox や S3 署名付きURLでの Range 失敗リスクを回避するため、Parquet 読み出しは R2 カスタムドメイン（`https://assets.fusou.dev` 相当のCORS＋`Accept-Ranges: bytes`＋`Access-Control-Expose-Headers: Content-Range, Content-Length` 許可エンドポイント）経由とし、OPFS（Origin Private File System）へローカルキャッシュして2回目以降のネットワーク転送をゼロ化する。

---

## 5. 検証結果公開ページ設計（UI/UX・情報設計・コンポーネント・API）

本セクションでは、FUSOU の閉ループ自己検証結果を一般公開し、かつ利用者・検証者自身が再現・追試・参加できる **検証結果公開ポータル（`/verification`）** を、既存の `packages/FUSOU-WEB/DESIGN.MD` および Astro 7 + SolidJS + React 19 アーキテクチャへ完全準拠して設計する。

### 5.1 情報設計（IA）と公開方針

#### 既存 `docs/formulas/`・`/ship-growth` との役割分担およびナビゲーション配置
- `docs/formulas/`（現在は `localDocs.glob.ts` によりローカル開発限定）：理論仕様書・計算パイプライン解説・一次情報源カタログのソースドキュメント群。
- **`/verification`（本設計で新設する一般公開ポータル）**：実際の画面等価データおよび `/ship-growth` 蓄積データによる **定量的検証結果・統計診断・対立仮説の反証状況・変化点監視ログ・最適検証編成提案ツール** をリアルタイムかつ透明に公開するダッシュボード＆科学レポート群。
- **ナビゲーション配置の確定方針（`Navigation.astro`）**:
  - **推奨最終形：独立ドロップダウン「検証 (Research)」を「データ」と「シミュレータ」の間に新設する**。
    - 理由①：左から右へ **`データ`（生観測: Battles / パラメータ推移）→ `検証`（仮説検定・5階層DAG・編成提案）→ `シミュレータ`（検証済みモデルでの編成試算）→ `ドキュメント`** と並び、FUSOU の閉ループ構造そのものがナビゲーション動線になる。
    - 理由②：`/verification` 配下にはポータル・DAG・カード一覧・編成提案・検証手法の複数サブ画面があり、「データ」ドロップダウンへ詰め込むと階層が肥大化する。既存のレスポンシブ設計（アイコン＋`hidden lg:inline`）を踏襲すれば、デスクトップ（7項目）・タブレット（アイコン表示）・モバイルハンバーガーメニューのいずれでも破綻しない。
    - 段階導入オプション：Phase 1（カード数件のみのMVP段階）に限り「データ」配下に1行仮置きし、Phase 2 で `/verification/dag` と `/verification/proposer` が揃った時点で独立ドロップダウン「検証」へ昇格させてもよい。
  - **既存 `/ship-growth` との相互リンク**: `/ship-growth` ページ上部（グラフヘッダ付近）に「このデータを用いた成長式検証結果を見る（`F-01`〜`F-04`）」リンクを配置し、逆に `/verification/cards/F-01`〜`F-04` から `/ship-growth` の実測曲線ビューアへ双方向遷移できるようにする。

#### 2つの利用モードの分離
1. **Public Research View（ログイン不要・全員閲覧可能）**:
   R2 事前生成 JSON スナップショットを配信。全54カード（戦闘50＋成長4）＋6対象外境界の結果、KaTeX数式、Chart.js 統計診断、ReactFlow 5階層DAG、一次検証者クレジット、再現用 YAML/SQL、変化点履歴を高速に閲覧・シェア可能（初回表示時に DuckDB-WASM をロードしないため LCP < 1.5秒）。
2. **Closed-Loop Workbench View（サインイン or ローカルスナップショット読込）**:
   既存の `Manual Snapshot Sync`（`/api/fleet/snapshot`）またはローカルJSONを読み込み、クライアントサイド WASM（`fusou-oed-wasm` / `fusou-sim-core`）で「自分の手持ち艦隊での最適検証編成提案」「日常周回の相乗り提案」「DuckDB-WASM による生Parquetアドホック再検証」を実行可能。

### 5.2 サイトマップ・ルーティング設計

| ルートパス | レンダリング | `PageShell` 幅 | 主な役割・機能 |
| :--- | :---: | :---: | :--- |
| `/verification` | SSR + Edge Cache | `default` (`78rem`) | **検証ポータルトップ**: 全体KPI、5階層進捗マップ、ドメイン別カード概観、係争中/変化点アラート、相乗りハイライト |
| `/verification/dag` | SSR + React Island | `wide` (`1500px`) | **全画面 5階層DAG Explorer**: `api-schema.astro` 踏襲の ReactFlow + ELK/Dagre。ステータス色分け・上流/下流ハイライト・誤差伝播パス強調・サイドドロワー |
| `/verification/cards` | SSR + Solid Island | `default` (`78rem`) | **全54カード＋6対象外 マスター一覧**: ドメイン(A〜F/X)/層/ステータス/識別性/相乗り可否フィルタ、即時検索、ソート可能テーブル＆カード切替 |
| `/verification/cards/[cardId]` | SSR + Solid Island | `default` (`78rem`) | **個別検証カード 科学レポートページ**: 数式・画面射影境界・DAG依存・統計診断チャート群・対立AST比較・一次検証クレジット・再現SQL/YAML・参加CTA |
| `/verification/proposer` | Client WASM (Solid) | `default` (`78rem`) | **最適検証編成提案＆相乗りレコメンダー**: スナップショット連携、Stage 1+2 WASMビームサーチ、`/simulator` 1クリック転送 |
| `/verification/methodology` | Prerender (Static) | `medium` (`896px`) | **検証手法・画面制約・対象外境界・倫理方針**: Screen-Only射影仕様、ノギス定理・15–39窓・e-process解説、X-01〜X-06 隔離理由、一次検証者への敬意と訂正窓口 |
| `/verification/changelog` | SSR + Edge Cache | `default` (`78rem`) | **メンテナンス変化点＆再検証タイムライン**: `period_tag` 単位の E-detector 発報履歴、ステータス変更差分、再校正レポート |
| `/share/verification/[cardId].ts` | SSR Endpoint | — | OGPメタ画像・要約付きシェアURL生成（`SHORTENER_SERVICE` / `s.fusou.dev` 連携） |

### 5.3 画面別ワイヤーフレーム＆コンポーネント詳細設計

#### A. `/verification` 検証ポータルトップ画面

```text
+----------------------------------------------------------------------------------+
| [PageHeader] FUSOU 閉ループ戦闘検証ポータル          [DAGを見る] [検証編成を提案] |
|  画面情報のみ（Screen-Only）で1人でも継続検証する自己検証シミュレータ公開結果    |
|  Badge: 対象環境 period_tag 2026-12-18 | 最終集計 2026-12-20 06:00 JST | 隠しAPI遮断済 |
+----------------------------------------------------------------------------------+
| [KPI Strip: 5カラム Standard Cards (border-base-300/75, bg-base-100)]            |
|  検証済み (Verified) | 進行中 (Calibrating) | 係争/再検証要 | 画面観測イベント | 対象外境界 |
|     22 / 54 (41%)    |      12 cards        |  2 (A-05, B-02)|    42,810件     |  6 (X-01..06)|
+----------------------------------------------------------------------------------+
| [AlertBox (変化点/係争ハイライト - 発生時のみ Accent/Warning Card)]              |
|  ⚠ 係争中検証: A-05 開幕航空戦キャップ (170 vs 220) — 46機スロ艦攻プローブ集計中 |
+----------------------------------------------------------------------------------+
| [2カラム: 左 7cols = 5階層ボトムアップ進捗バー / 右 5cols = 今日の相乗り枠]     |
|  Layer 0 [██████████] 12/14 成長式(F)・定規   | 1-1キラ付け相乗り: A-03, C-06    |
|  Layer 1 [███████░░░] 6/9   基本攻撃・撃墜    | 1-5対潜相乗り:     A-02c, A-04b  |
|  Layer 2 [█████░░░░░] 4/7   Cap前・基礎命中   | 2-2補給相乗り:     C-07, D-02    |
|  Layer 3 [██░░░░░░░░] 1/6   Cap後・AST・対地  | /ship-growth 自動: F-01〜F-04    |
|  Layer 4 [░░░░░░░░░░] 0/18  確率・未解明領域  | [自分の艦隊で提案を開く →]       |
+----------------------------------------------------------------------------------+
| [ドメインタブ: 全て | F 成長式(4) | A 攻撃力(15) | B 命中(11) | C 発動(10) | D 航空(8) | E 新仕様(6) | X 対象外(6)] |
|  Compact Verification Card Grid / Table (ID, 層, タイトル, ステータス, N, 主推定値, 識別性) |
+----------------------------------------------------------------------------------+
```

#### B. `/verification/cards/[cardId]` 個別検証カード 科学レポートページ（最重要画面）

すべての検証カードは、研究論文の再現可能な補助資料（Reproducible Scientific Card）と同じ構造で以下の **7ブロック** を統一レイアウトで表示する。

```text
+----------------------------------------------------------------------------------+
| [Breadcrumb] /verification > A系: 攻撃力・ダメージ > A-05                         |
| [Card Header] A-05: 開幕航空戦・基地航空隊ソフトキャップ値 (170 vs 220)          |
|  Badges: [● disputed (#f7b955)] [Layer 2] [画面識別: ○ 完全識別] [period: 2026-12-18] |
|  Actions: [このカードで検証編成を提案 (Primary)] [YAMLダウンロード] [シェア]      |
+----------------------------------------------------------------------------------+
| [1. 結論サマリ & Screen-Only 透明性カード (Accent / Prominent Card)]              |
|  ・採択/暫定モデル: C_air = 170 (Bayes Factor = 142.8 vs C_air = 220, 禁止整数=0) |
|  ・観測数: N = 24命中 (1-1-A 46機艦攻1.5倍側: 14 / 6-5-A 基地陸攻×陸偵: 10)       |
|  ・Screen-Only 保証: 遮断済みフィールド [api_cond, api_eParam, api_cl_list, ...]  |
|  ・KaTeX 数式表示ブロック + 固定条件 / 操作変数 / 推奨検証マス                    |
+----------------------------------------------------------------------------------+
| [2. DAG依存関係 & 誤差伝播マップ (コンパクト水平ノード表示)]                      |
|  上流(定規): [A-01 ✓] [A-02d ✓] [D-01 ✓]  ──▶  [★ A-05]  ──▶  下流: [A-06] [D-07] [E-01] |
|  誤差伝播注記: Cap超過域(E=50)では上流±1.0誤差が14.1倍圧縮(±0.071)               |
+----------------------------------------------------------------------------------+
| [3. 統計診断ビジュアルパネル (推論器種別に応じた自動チャート切替 - Chart.js)]     |
|  ┌──────────────────────────────────┐ ┌──────────────────────────────────────┐   |
|  │ [左チャート: モデル適合/分布]     │ │ [右チャート: 逐次証拠/ノギス区間]    │   |
|  │ ・A系: 実測ダメージヒストグラム   │ │ ・A系: 攻撃力逆算存在区間バー        │   |
|  │   vs 対立AST理論サポート重ね描き  │ │   (イ級/ロ級デュアルノギス幅 W表示)  │   |
|  │ ・B/C系: Anytime-valid 信頼列推移 │ │ ・B/C系: e-value対数推移(閾値線20)   │   |
|  │   & 較正曲線 / 階層ベイズフォレスト│ │ ・全カード共通タブ:                  │   |
|  │ ・D-01: 制空二分探索挟み込み図    │ │   Shiryaev-Roberts E-detector時系列  │   |
|  │ ・F系: 実測Lv曲線 vs 対立成長式   │ │ ・F系: 残差0判定 & 仮想初期値区間図  │   |
|  └──────────────────────────────────┘ └──────────────────────────────────────┘   |
+----------------------------------------------------------------------------------+
| [4. 対立仮説（Rival AST / モデル）比較テーブル]                                   |
|  Model ID  | 数式 / 定義 | 対数尤度 | Bayes Factor / e値 | 禁止整数ヒット | 判定  |
|  M_cap_170 | Cap=170     | -41.2    | 1.00 (Best)        | 0件            | 支持  |
|  M_cap_220 | Cap=220     | -46.2    | 0.007 (1/142.8)    | 9件 (即反証)   | 棄却  |
+----------------------------------------------------------------------------------+
| [5. 一次情報源（Primary Sources）＆コミュニティ知見比較]                          |
|  ・検証者名 / 発表日 / 一次URL（外部リンク）/ 提示前提条件 / FUSOU追試との整合性  |
|  ・誤記・修正依頼の連絡先リンク（著作権・引用方針準拠）                           |
+----------------------------------------------------------------------------------+
| [6. 再現性・データ監査パネル (折りたたみ / タブ切替)]                             |
|  [YAML定義] [DuckDB-WASM SQLフィルタ] [fusou-datasets Python再現コード]           |
|  [ブラウザ内 DuckDB-WASM で実Parquetを今すぐ再計算する (オンデマンド起動)]        |
+----------------------------------------------------------------------------------+
```

#### C. `/verification/dag` 全画面 5階層DAG Explorer

既存の `packages/FUSOU-WEB/src/pages/docs/api-schema.astro` および `src/components/features/api-schema/react/SchemaGraph.tsx`（`@xyflow/react` + `@dagrejs/dagre` + `elkjs`）のアーキテクチャをそのまま横展開する。
- **ノード表示**: 5階層（Layer 0 → Layer 4）を基本 `TB`（上→下）または `LR`（左→右）で整列。各ノードに Card ID・短縮タイトル・ステータスドット・サンプル数 `N`・画面識別アイコン（○/△/▲）をコンパクト表示。
- **インタラクション**:
  - ノードクリックで **上流依存（定規）を `#3ecf8e`、下流影響先を `#4ea8ff`、`stale_after_maint` カスケード経路を `#f25f5c`** でハイライトし、右サイドドロワーに要約＋「詳細レポートへ」リンクを表示。
  - ツールバーに「ドメインフィルタ」「ステータスフィルタ」「誤差増幅/圧縮エッジ表示切替」「ELK / Dagre レイアウト切替」を配置。
  - `X-01`〜`X-06` はグラフ下部の独立グループ枠「対象外境界（Out of Scope）」として分離表示し、誤って依存エッジが張られていないことを視覚的に保証する。

#### D. `/verification/proposer` 手持ちスナップショット連携・最適検証編成提案UI

1. **スナップショット読込バー**:
   - ログイン済みユーザーは R2 の最新 `Manual Snapshot Sync` を1クリック取得。
   - 未ログインでも、手持ち艦隊JSON（デッキビルダー互換 / FUSOUローカルエクスポート）をクライアント完結でドロップ読込可能（サーバー送信なし）。
2. **モード1：カード指定 OED 編成提案（WASM二段階最適化）**:
   - 対象カード（例: `A-03` 改修係数、`B-02` 軽巡フィット、`B-04` 6-5-A煙幕）を選択。
   - **Stage 1 パネル**に理想ターゲット値 $x^*$（例: 無歪窓 14–43 内で反航小数部 0.8 になる火力、または最適命中帯 89–92%・ペア対照要求）を表示。
   - **Stage 2 結果**として上位3編成候補をカード表示（艦名・Lv・運・装備・改修★・予測偽クリ率 `0.0%`・97%キャップ踏み率・1出撃あたり期待資源コスト・コスト正規化 EIG スコア）。
   - 各候補に **「`/simulator` で開く」**（既存シミュレータの `payload-codec.ts` 経由で即座に編成展開）および **「検証チェックリストをコピー」** ボタンを配置。
3. **モード2：日常周回・相乗り（Piggybacking）レコメンダー**:
   - 定番周回プリセット（`1-1 キラ付け` / `1-5 デイリー対潜` / `2-2 補給艦` / `3-2 / 7-1 戦果周回`）ごとに、「今の周回編成の1枠／1装備だけ差し替えると同時に進む未検証カード」を提案。

#### E. `/simulator` 既存編成シミュレータとの閉ループ連携UI

`packages/FUSOU-WEB/src/pages/simulator/index.astro` の戦闘試算パネルへ、以下の3要素を段階的に統合する。
1. **検証モデルソース表示**: 「FUSOU 自己検証済みパラメータ（`verified` 18件 / `calibrating` 12件 / コミュニティ暫定 20件）」のバッジ。
2. **2層不確実性バー**: 予測ボス撃破率・道中撤退率に対し、「モンテカルロ試行誤差（濃色）」＋「認識論的パラメータ不確実性バンド（淡色ハッチ）」を併記。
3. **VoI（情報価値）フィードバックカード**: 「この編成の撃破率誤差バンド（±4.2%pt）を最も縮める未検証カード：`B-04` 煙幕3重（寄与 58%）」を表示し、`/verification/proposer?card=B-04` へ直結する。

### 5.4 `DESIGN.MD` 準拠のビジュアル・セマンティックトークン設計

`packages/FUSOU-WEB/DESIGN.MD` のルール（`#171717` ダークベース、シャドウなし・ボーダー階層重視、`border-base-300/75` 下限、モバイル初期非フォーカス、単一フォーカス枠）を厳守し、検証ステータスへ以下のセマンティックカラーを割り当てる（色覚多様性対応のため、必ずアイコン＋テキストラベルを併用する）。

| ステータス / 要素 | トークン色 | アイコン | ボーダー / サーフェス表現 | 用途 |
| :--- | :--- | :---: | :--- | :--- |
| **`verified`**（検証済み） | `#3ecf8e` (Accent Green) | `✓` | `border-[rgba(62,207,142,0.28)]` | 停止基準達成・最新メンテ異常なし |
| **`calibrating`**（検証進行中） | `#4ea8ff` (Data Info Blue) | `◔` | `border-base-300/75` | サンプル蓄積中・信頼列収束待ち |
| **`disputed`**（諸説あり・係争中） | `#f7b955` (Alert Amber) | `⚖` | `border-warning/40` | 複数一次説・資料間乖離（例: `A-05`） |
| **`stale_after_maint`**（変化点検知・再検証要） | `#f25f5c` (Critical Red) | `⚠` | `border-error/50` | E-detector 発報または上流無効化伝播 |
| **`unverified`**（未着手） | `#8e8e8e` (Mid Gray) | `○` | `border-base-300/75` | 検証ログ0件または上流完了待ち |
| **`out_of_scope`**（対象外境界 X系） | `#5f6570` (Charcoal) | `⊘` | `border-dashed border-base-300/75` | 画面制約/サンプル制約で意図的隔離 |

### 5.5 フロントエンド実装ファイル構成（`packages/FUSOU-WEB`）

既存の空プレースホルダーディレクトリ（`src/components/features/combat-research/solid/`, `src/features/simulator/{advisor,engine,verification}/`）を最大限活用する。

```text
packages/FUSOU-WEB/src/
├── pages/
│   ├── verification/
│   │   ├── index.astro                  # ポータルトップ
│   │   ├── dag.astro                    # 5階層DAG全画面ビューア
│   │   ├── cards/
│   │   │   ├── index.astro              # 全54カード+6対象外一覧
│   │   │   └── [cardId].astro           # 個別科学レポートページ
│   │   ├── proposer.astro               # WASM最適検証編成提案 & 相乗り
│   │   ├── methodology.astro            # 手法・画面制約・対象外・倫理
│   │   └── changelog.astro              # メンテ変化点・再検証ログ
│   └── share/verification/[cardId].ts   # OGPシェアエンドポイント
├── components/features/combat-research/
│   ├── react/
│   │   └── VerificationDagGraph.tsx     # ReactFlow + ELK/Dagre 5階層DAG
│   └── solid/
│       ├── VerificationPortal.tsx       # ポータルKPI & 進捗ダッシュボード
│       ├── CardCatalogTable.tsx         # フィルタ・検索・テーブル/グリッド
│       ├── CardDetailReport.tsx         # 科学レポート統合ビュー
│       ├── charts/
│       │   ├── VernierIntervalChart.tsx # ノギス存在区間 + 実測ヒストグラム
│       │   ├── EProcessTrajectory.tsx   # Anytime-valid 信頼列 & e値推移
│       │   ├── HierarchicalForest.tsx   # 階層ベイズ vs MLE フォレストプロット
│       │   ├── ChangepointSeries.tsx    # Shiryaev-Roberts E-detector時系列
│       │   ├── AirBisectionChart.tsx    # D-01 制空二分探索収束図
│       │   └── GrowthResidualChart.tsx  # F系 /ship-growth 成長式残差 & 仮想初期値図
│       ├── RivalAstTable.tsx            # 対立仮説・禁止整数・Bayes Factor比較
│       ├── PrimarySourcesList.tsx       # 一次検証者クレジットカード
│       ├── DuckDbAuditPanel.tsx         # オンデマンド DuckDB-WASM 再計算UI
│       ├── OedProposerPanel.tsx         # Stage 1+2 WASM 編成提案UI
│       └── PiggybackRecommender.tsx     # 日常周回相乗り提案UI
├── features/simulator/
│   ├── verification/
│   │   ├── card-types.ts                # Zod v4 検証カード・スナップショットスキーマ
│   │   ├── api-client.ts                # /api/verification/* フェッチャ
│   │   ├── duckdb-client.ts             # OPFSキャッシュ付き DuckDB-WASM ラッパー
│   │   └── posterior-store.ts           # Nanostores 事後分布キャッシュ
│   ├── advisor/
│   │   ├── oed-worker.ts                # fusou-oed-wasm Web Worker
│   │   └── piggyback-matcher.ts         # 日常周回プリセット照合
│   └── engine/
│       ├── sim-worker.ts                # fusou-sim-core モンテカルロ Worker
│       └── voi-analyzer.ts              # 認識論的誤差バンド & VoI 計算
└── server/routes/
    └── verification.ts                  # Hono API (GET公開群 + POST ingest)
```

---

## 6. 12週間実装・実機検証ロードマップおよび定常運用計画

開発と実機検証を1人で無理なく並行推進するため、**「週150出撃（うち日常周回への相乗り 95出撃＝63.3% ＋ 専用OED検証 55出撃＝36.7%）」** を前提に、Phase 0〜4 の段階的ロードマップを設計する。

### 6.1 フェーズ全体遷移図

```mermaid
flowchart LR
    P0["Phase 0 (W1-W2): 基盤MVP / 画面射影 + Cond・ボーキ + ノギスCLI"] --> P1["Phase 1 (W3): 定規確定 (185出撃) / A-01・02a・03・04a + 公開MVP"]
    P1 --> P2["Phase 2 (W4-W6): 中核仕様 (+490出撃) / WASM提案v1 + R2 Parquet + DAG公開"]
    P2 --> P3["Phase 3 (W7-W12): 未解明攻略 (+1,160出撃) / e-process + 階層ベイズ + 閉ループSim"]
    P3 --> P4["Phase 4 (W13+): 定常自律運用 / E-detector監視 + イベ特効E-06"]
```

### 6.2 週次詳細スケジュール（開発タスク × 実機出撃 × 完了条件 DoD）

| Phase / 期間 | 開発・実装タスク | 実機検証タスク（目安出撃数） | 完了条件（Definition of Done） |
| :--- | :--- | :--- | :--- |
| **Phase 0**<br>Week 1 | ・`packages/fusou-verification-core` 作成（YAMLスキーマ, DAGリゾルバ, 画面射影型・敵カットイン露呈ゲート, `growth.rs`）<br>・`packages/fusou-verification-cards` に全54カード＋X系6定義のスケルトンと JSON Schema バリデータを整備<br>・`FUSOU-APP` に `ScreenProjectionLayer` + 隠しAPI遮断＆敵カットイン露呈ゲート単体テストを実装 | ・既存 `packages/FUSOU-PROXY-DATA` の過去ログを用いたリプレイ結合テスト<br>・**`F-01` 先行実行**（既存 `SHIP_GROWTH_ARCHIVE_BUCKET` データで出撃ゼロ検証） | 生の隠しAPIフィールドが0バイト混入かつ敵カットイン表示アイコン種別のみ正しく抽出されることを CI 単体テストで保証。`F-01` 初回残差検証完了 |
| **Phase 0**<br>Week 2 | ・`FUSOU-APP` に `ScreenOnlyCondTracker` + `BauxitePlaneLoss` + ローカルParquet出力を実装<br>・`fusou-verify` CLI に装甲乱数ノギス逆算器・Joint `(A, C₀)` MLE・15–39無歪窓チェッカー・対立ASTプローブを実装 | `1-1-A` でテスト出撃5回を行い、ローカルParquet出力・cond区間追跡・ボーキ逆算の動作確認 | ローカルプレイから画面等価Parquetが自動蓄積され、CLIでノギス区間が算出可能 |
| **Phase 1**<br>Week 3<br>*(累計185出撃)* | ・日常周回相乗りフィルタ（`1-1` / `1-5`）稼働<br>・`FUSOU-WEB` に D1 `VERIFICATION_INDEX_DB`（超軽量4ポインタテーブル）マイグレーション・R2公開JSON生成スクリプト・**公開ページMVP（`/verification`, `/verification/cards`, `/verification/cards/[cardId]`, `/verification/methodology`）** と `/ship-growth` 相互リンクを構築 | ・**`F-01`〜`F-03`**（既存 `/ship-growth` データで完了：追加出撃0）<br>・**`A-01`**（1-1-A 素火力29裸艦：30出撃 / 60命中）<br>・**`A-02a`**（水上・空母基礎＆floor：25出撃）<br>・**`A-03`**（改修係数：40出撃）<br>・**`A-04a`**（交戦/損傷/陣形：90出撃）<br>・相乗り回収: **`A-02c`**, **`A-04b`**, **`C-05`**（1-5デイリー） | 外部Wiki非依存で `A-01`（装甲 $A=5,6$ ＆ $C_0$ MAE 0.02級）と `F-01`〜`F-03`（成長式）を確定し、R2配信ベースの検証結果公開ページMVPを公開 |
| **Phase 2**<br>Week 4–5<br>*(+300出撃)* | ・`packages/fusou-oed-wasm`（Stage 1 理想点＋Stage 2 ビームサーチ B=24＋日常相乗りレコメンダー）を実装・WASM実機ベンチマーク実施<br>・`FUSOU-WORKFLOW` へ毎時1回 R2 Parquet コンパクション＆カード集計パイプラインを追加<br>・`FUSOU-WEB` へ `/verification/dag`（ReactFlow 5階層DAG）と `/verification/proposer` を公開 | ・**`A-05`**（昼220＆**航空戦170 vs 220** を46機スロ艦攻/基地で決着：60出撃）<br>・**`A-06` / `A-08`**（キャップ後・弾薬位置・端数AST：80出撃）<br>・**`D-01` / `D-02`**（制空二分探索7–9出撃＋艦戦Stage 1撃墜：60出撃）<br>・相乗り回収: **`A-02b`**, **`A-02d`**, **`C-07`**, **`C-09`** | `A-05` 係争を自前データで決着。手持ちスナップショットから数〜数十msで最適編成を提案し、R2 Parquet化が \$0〜\$5/月 で稼働 |
| **Phase 2**<br>Week 6<br>*(累計675出撃)* | ・`fusou-verification-core` に **Anytime-valid e-process** と信頼列算出を実装<br>・公開カードページに `EProcessTrajectory` / `VernierIntervalChart` / `AirBisectionChart` および `/share/verification/[cardId]` を追加<br>・`packages/fusou-sim-core` v1 を構築 | ・**`C-06`**（同射程砲撃順 PHP 5 `zend_qsort` 追試：150出撃）<br>・**`B-05`**（15–39無歪窓クリ率＆逆転現象：200出撃）<br>・相乗り回収: **`B-01`**, **`B-03`**, **`C-04`** 初期データ | 通常海域の主要戦闘を再現する自己検証シミュレータ v1 と、リアルタイム公開ポータルが完成 |
| **Phase 3**<br>Week 7–9<br>*(+540出撃)* | ・`fusou-verification-core` に **2次元グリッド完全階層ベイズ** と **Shiryaev-Roberts E-detector** を実装<br>・`FUSOU-WEB` へ `/verification/changelog` と `DuckDbAuditPanel`（オンデマンドParquet再計算＋OPFSキャッシュ）を追加 | ・**`B-02`**（戦艦/軽巡フィット砲 $\sqrt{n}$ vs 線形識別：300出撃・ペア対照＋ハイブリッドOED）<br>・**`B-04`**（6-5-A 煙幕1–3重 × 電探 × 熟練度貫通：360出撃のうち前半）<br>・並行: **`A-02e`**, **`A-04c`**, **`D-03`**, **`D-04`**, **`D-05`** | フィット砲の関数形識別完了。覗き見耐性付き統計診断とブラウザ内DuckDB再現検証が稼働 |
| **Phase 3**<br>Week 10–12<br>*(累計1,835出撃)* | ・`fusou-sim-core` へ **事後分布2重モンテカルロ（認識論的不確実性バンド）** と **Sobol VoI 算出** を統合<br>・`/simulator` に不確実性バンドと「次に検証すべきカード Top 3」フィードバックUIを実装<br>・全54カード＋6対象外の公開ページ総合QA・Playwright E2E・Storybook整備 | ・**`B-04`** 完了（計360出撃）<br>・**`C-03`**（未解明特殊砲撃 QE級 / 大和型 / リシュリュー発動率：500出撃）<br>・並行: **`A-07`**, **`B-06`–`B-09`**, **`C-01`**, **`C-02`**, **`D-07`**, **`E-01`**, **`E-03`**, **`F-04`** | コミュニティ未解明領域の自前検証完了＋`/simulator` ⇔ `/verification/proposer` の **完全閉ループ自己検証** が稼働 |
| **Phase 4**<br>Week 13以降 | ・`period_tag`（メンテ単位）ごとの E-detector 自動監視＋DAG下流無効化ループを定常稼働<br>・新実装艦/装備カードのテンプレート自動生成<br>・*(※複数ユーザーからのオプトイン投稿は [別計画書](./opt-in-community-verification-ingestion-plan-2026-12-20.md) の Phase C0〜C3 として独立着手)* | ・変化点アラートが出たカードのみ再検証<br>・イベント期間中は `X-04`〜`X-06` を切り捨て、**`E-06`**（火力特効10–25命中）および **`E-01`〜`E-05`** へ集中 | 1人で維持費 \$0〜\$5/月 で回り続ける持続可能な閉ループ研究基盤（ソロ完結） |

### 6.3 週150出撃の継続運用ポートフォリオ（相乗り 63.3% ＋ 専用 36.7%）

| 出撃枠 | 週あたり出撃数 | 比率 | 対象海域・ルーティン | 自動回収される検証カード群 |
| :--- | :---: | :---: | :--- | :--- |
| **相乗り① キラ付け** | 20出撃 | 13.3% | `1-1` キラ付け周回 | `A-01`, `A-02a/b`, `A-03`, `A-04a`, `B-01`, `B-03`, `B-05`, `C-06` |
| **相乗り② デイリー対潜** | 15出撃 | 10.0% | `1-5` 潜水艦撃破デイリー | `A-02c`, `A-04b`, `B-07`（対潜）, `C-05` |
| **相乗り③ 補給艦/南西** | 20出撃 | 13.3% | `2-2` 補給艦・空母マス | `A-06`, `A-08`, `C-01`, `C-07`, `D-01`, `D-02`, `D-05` |
| **相乗り④ 戦果/レベリング** | 40出撃 | 26.7% | `3-2`, `7-1` 等通常周回 | `A-08`（ストッパー）, `B-01`, `B-03`, `C-04`, `C-08`, 変化点監視ベースライン |
| **専用OED検証枠** | **55出撃** | **36.7%** | `1-1-A`, `6-5-A`, `4-5`, `6-4`, `5-3-P` | 現在フェーズの最優先カード（`A-05`, `B-02`, `B-04`, `C-03`, `E-01` 等） |
| **合計** | **150出撃/週** | **100%** | — | **週約350〜420戦闘イベントを無理なく継続蓄積** |

---

## 7. リスク管理・品質保証（テスト戦略）・着手チェックリスト

### 7.1 技術・運用リスクと緩和策マトリクス

| リスク領域 | 具体的リスク | 影響度 | 緩和策・設計上の防衛線 |
| :--- | :--- | :---: | :--- |
| **画面情報制約違反 / 敵カットイン誤判定** | 生 `api_cond` / `api_eParam` / 非表示 `api_eSlot` / `api_cl_list` の混入、または敵カットイン非発動イベントへの装備情報漏れ | 高 | `ScreenAttackEvent` の別型分離＋敵カットイン露呈ゲート（`enemy_cutin_observed == true` の表示アイコン種別のみ抽出）＋CIと `ingest` APIでの Fail-Closed ブラックリスト検査 |
| **Cloudflare 課金暴走** | 大量ログ投入や人気公開ページアクセスによる Workflows ステップ/D1書込・読取超過 | 高 | **全データ本体は R2・D1 は4つの超軽量ポインタテーブルのみ**、毎時1回Workflow固定（月3,600ステップ）、公開ページは Edge Cache 300s → R2 直接配信（キャッシュヒット時 D1 読取0回）、オプトイン投稿は別計画書で独立設計 |
| **COOP/COEP 副作用** | 全サイトへ `COEP` を付与すると Supabase OAuth ポップアップや外部画像読込が壊れる | 中 | Astro ミドルウェアで `/verification/proposer`・`/simulator` 等に限定適用＋`credentialless` 採用＋シングルスレッドWASMフォールバック |
| **DuckDB-WASM 互換性** | Firefox や署名付きURLでの HTTP Range 失敗、4GB メモリ超過 | 中 | 公開閲覧時は事前生成JSONを使い DuckDB-WASM はオンデマンド起動に限定。R2 CORS 直接エンドポイント＋列射影＋`period_tag` パーティション＋OPFSキャッシュ |
| **統計的過学習・誤報** | 覗き見による偽陽性爆発、または E-detector 誤報による不要な再検証嵐 | 中 | Anytime-valid e-process（偽陽性 $\le 5\%$ 理論保証）、`rival_models` 必須化、E-detector 閾値 $C=5{,}000$（必要に応じ $10{,}000$ へ昇格） |
| **一次検証者との摩擦** | 出典抜け・前提条件の欠落・二次実装転載の誤解 | 高 | カードYAMLで `primary_sources` スキーマを必須化、公開ページに一次URL・検証者名・発表日・留保事項を最前面表示、訂正・削除窓口リンク常設 |

### 7.2 品質保証・テスト戦略

1. **Rust コア単体・モンテカルロ検証テスト（`cargo test --workspace`）**:
   - **画面射影＆敵カットイン露呈ゲートテスト**: 全 `kc_api` サンプルレスポンス（`packages/FUSOU-PROXY-DATA`）を通し、(a) 生の禁止キーが1件も存在しないこと、(b) 敵カットイン非発動時は `enemy_cutin_revealed_equip_categories` が必ず空であること、(c) 敵カットイン発動時は演出表示スロットの装備種別のみ抽出されることを検証。
   - **成長式検証テスト（`growth.rs`）**: 既存 `SHIP_GROWTH_ARCHIVE_BUCKET` サンプルスナップショットに対し、`F-01`（`floor99` vs `floor98`/`round99`）および `F-03`（改造艦仮想初期値逆算）の残差ゼロ整合性を検証。
   - **ノギス・Joint MLE テスト**: 合成データ（イ級 $A=5$, ロ級 $A=6$, 4交戦形態, $N=40$）で100シード実行し、装甲一致率 $\ge 95\%$・$C_0$ MAE $\le 0.05$ を自動検証。
   - **e-process 偽陽性率テスト**: 帰無仮説下で20試行ごとに50回覗き見する1,000反復テストで、棄却率が $5\%$ 以下に収まることを検証。
   - **E-detector 誤報/検出テスト**: 事前200観測誤報率 $\le 1.5\%$、$-10\%\text{pt}$ シフト検出率 $\ge 99\%$ を検証。
   - **WASM ビームサーチベンチマーク**: 300隻×1,200装備の合成スナップショットに対し、厳密参照解との最適度 $100\%$・WASM実行時間 $\le 100\text{ms}$ を確認。
2. **検証カード YAML & DAG CI チェック**:
   - 全54カード（A〜F）＋6対象外（X）の JSON Schema 検証、DAG 循環参照チェック、`rival_models` 数式パースチェック、`primary_sources` URL 形式チェック。
3. **フロントエンド・公開ページ QA（`packages/FUSOU-WEB`）**:
   - **Vitest**: Zod v4 APIスキーマ、状態管理ストア、Chartデータ整形ユニットテスト。
   - **Storybook 10**: 各検証ステータス（`verified` / `calibrating` / `disputed` / `stale_after_maint` / `out_of_scope`）およびダーク/ライト両テーマのビジュアルリグレッション確認（`DESIGN.MD` ボーダーコントラスト検証含む）。
   - **Playwright E2E**: `/verification` → `/verification/dag` ノード遷移 → `/verification/cards/A-01` チャート描画・一次出典リンク・SQL表示 → `/verification/proposer` ローカルスナップショット読込→編成提案→`/simulator` 連携の一気通貫テスト。

### 7.3 今すぐ着手するための5ステップ実行チェックリスト

- [ ] **Step 1（画面射影＆F系先行検証の固定）**: `FUSOU-APP` の出力段にホワイトリスト型 `ScreenProjectionLayer`（敵カットイン露呈ゲート込み）を実装して単体テストで固定し、並行して既存 `/ship-growth` データから `F-01`（Lv1–99成長式）を戦闘出撃ゼロで検証完了する。
- [ ] **Step 2（最初の定規 `A-01` 確立）**: `1-1-A`（イ級 $A=5$ ＋ ロ級 $A=6$）で素火力29前後の裸艦を用いた `A-01` カードを30出撃（約60命中）実行し、外部Wiki非依存で装甲 $A$ と基礎定数 $C_0$ を同時校正する。
- [ ] **Step 3（週95出撃の相乗り自動化）**: `1-1` キラ付け（20）・`1-5` 対潜（15）・`2-2` 補給（20）・`3-2/7-1` 周回（40）を相乗りソースとして登録し、画面等価Parquetが自動でカード別に振り分けられるパイプラインを稼働させる。
- [ ] **Step 4（公開ページMVP＆WASM編成提案の投入）**: `A-01`〜`A-04a` の結果を `/verification` へ初公開し、`A-05`（航空戦キャップ 170 vs 220）および `B-02`（フィット砲）から `fusou-oed-wasm` を投入して「15–39無歪窓」「89–92%最適命中帯」「ペア対照艦」「対立AST分離」を自動充足させる。
- [ ] **Step 5（閉ループ監視の常時稼働）**: 確定済みカードへ `period_tag` 跨ぎの Shiryaev-Roberts E-detector を常時接続し、仕様変化が検知されたノードと下流だけをピンポイント再検証する保守ループ、および `/simulator` からの VoI 推薦ループへ移行する。
