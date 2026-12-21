# FUSOU 次期リファクタリング実装計画書（構造的バグ発生源の解消）

- **作成日**: 2026-12-21
- **対象ブランチ**: `dev`（`schema_v0_7_0` リリース後の次期サイクル向け）
- **対象パッケージ**: `packages/kc_api`, `packages/fusou-compaction-core`, `packages/FUSOU-WEB`, `packages/FUSOU-WORKFLOW`, `packages/FUSOU-APP`, `packages/fusou-datasets`, `scripts/`
- **目的**: 4 回にわたる徹底監査で判明した「バグが繰り返し発生・見落とされやすい 4 つの構造的欠陥」をアーキテクチャレベルで解消し、今後の機能追加や艦これ仕様変更時に同種バグが入り込めない開発基盤を確立する。

---

## 1. 背景：なぜバグが何度も発生したのか（4 つの構造的欠陥）

`schema_v0_7_0` の画面等価マスキング実装および 4 回の全コードベース監査を通じて、発見された不具合の大半は個別のケアレスミスではなく、以下の 4 つの構造的要因に起因していた。

| # | 構造的欠陥 | 実際に発生した代表的バグ |
| :---: | :--- | :--- |
| **1** | **5 層のスキーマ重複表現と変換境界の多さ**<br>(`kc-api-dto` → `kc-api-interface` → `kc-api-database` Avro → `FUSOU-WEB` Resolver JSON → `fusou-datasets` Python) | ・`battle_order` のオブジェクト配列 vs ビットパック整数配列の不一致で順序無視<br>・`f_flare_pos` / `e_flare_pos` vs `flare_pos`、`ship_lv` vs `lv`、`hourai_list` vs `friendly_support_hourai` のキー名乖離<br>・`Cells.airbase_id` の単一キー vs 複合キー `((area << 16) \| rid)` 不一致<br>・`mvp_ship_indexes` の 1-based vs 0-based 規約ズレ |
| **2** | **画面等価マスキングの分散（ブラックリスト型）**<br>入口 1 箇所ではなく Adapter 層と DB 層に後付け分散 | ・`EnemyShip` をマスクしても同構造の `FriendShip` / `FriendSlotItem` が未マスクのまま残存<br>・`api_combat_ration`（生 `ship.mem_id`）がそのまま Avro まで素通り<br>・`EnemyShip` 側で `slot_ex` を落としても `FriendShip.slotnum` に生 `slot_ex` が残存 |
| **3** | **コピー＆ペースト重複の多さ**<br>10 個の戦闘エンドポイント変換、および Web 側リゾルバ / スナップショット再構築スクリプトの二重管理 | ・`api_req_sortie::airbattle` に空襲戦用マスクが誤適用されたリグレッション<br>・連合 `ld_airbattle` の `api_air_base_attack` と `airbattle` の `api_escape_idx` のコメントアウト取り残し<br>・`detail.ts` と `rebuild-all-snapshots.mjs`（925 行）の片側修正漏れ |
| **4** | **TypeScript 側の Stringly-Typed（`Record<string, unknown>`）**<br>Rust 側は `unpack_interface!` で網羅検証できるが、TS 側は生文字列キー参照＋JS 暗黙変換 | ・`"airbase_assault"` タイポや `"cells"` の `Number(array) -> NaN` がコンパイル時に素通り<br>・`Number(null) === 0` による欠損 HP / インデックスの `0`（旗艦・大破）誤認<br>・`v0.7.0` スキーマ変更時に Web 側参照箇所が型エラーで検出されない |

---

## 2. 現状の残存リスク棚卸し（v0.7.0 時点）

次期リファクタの優先順位を決めるため、現時点（コミット `494dee13`）で残存している既知ギャップと未踏パスを明確化する。

### 2.1 データセット本体（`kc_api` → Avro → `fusou-datasets`）
- **現状の確度**: 実ログ 19 期間（7,692 出撃・20,698 戦闘・529,150 被弾・284,604 Avro エンコード）に対する全不変条件検証をパスしており、**通常運用で発生する重大データ破損・マスキング漏れの残存リスクは低い**。
- **未踏・稀少パス（合成 E2E テストによる補強が必要）**:
  1. `api_combat_ration`（戦闘糧食）実発動ケース（19 期間リプレイ内で 0 件）。
  2. 2 波航空戦（`api_req_sortie/airbattle`）＋退避艦あり、連合 `ld_airbattle`＋基地航空隊ありの組み合わせ。
  3. イベント限定の新規特殊砲撃（`at_type` / `sp_list` の未収録コード）、敵連合×友軍艦隊×陸上型の複合ケース。
  4. `main.js` 将来アップデートによる `CutinStatusBox` / 対空演出 / 新装備カテゴリ追加への追従。

### 2.2 周辺 UI・Web リゾルバ層（次期リファクタおよび先行修正の進捗）
1. **【先行修正済】`FUSOU-WEB` 詳細リゾルバの NPC 友軍テーブル配線**:
   - `detail.ts` / `battle_data.ts` / `local-worker/session.ts` / `rebuild-all-snapshots.{ts,mjs}` へ `friend_deck` / `friend_ship` / `friend_slotitem` を配線し、`BattleDetailPanel.tsx` の `v0.7.0` `icon_type` 表示に対応済み。
2. **【先行修正済】`FUSOU-APP` の `display_combat_ration` 表示不具合**:
   - `battles.tsx` を 0-based 艦隊インデックス解決＋発動艦名・戦闘糧食アイコン表示へ修正済み。
3. **【先行修正済】`BattleResult.mvp_ship_indexes` の 1-based 規約統一**:
   - `FUSOU-WEB/recordParsers.ts` および `fusou-compaction-core/src/snapshots.ts` を DB 規約（1-based `1..=6`）へ統一済み。
4. **【先行修正済】`FUSOU-APP` ライブ表示の画面等価マスキング統一**:
   - `json_parser.rs` の IPC 送出直前で `mask_battle_for_screen_only_ipc` / `mask_cell_for_screen_only_ipc` / `mask_cells_for_screen_only_ipc` を適用し、敵・NPC 友軍の `CutinStatusBox` マスク（露出スロットは `icon_type` 代表化、`slot_ex` 常時マスク）・`air_superiority`・`loss_plane`・`reconnaissance[1]` を `v0.7.0` DB と完全一致させ、`ComponentShipMaskedTable` でマスク値を `unknown` 表示へ統一済み（艦隊タブの `show_condition_value` はユーザー設定トグルとして維持）。
5. **【残存・Phase 2 対象】`rebuild-all-snapshots.mjs` の 950 行コピー重複撤廃**:
   - `detail.ts`・`overview.ts` と同じ結合ロジックを手動複製しているため、次期リファクタで共通パッケージへ統合する。

---

## 3. 目標アーキテクチャ（Single Source of Truth 化）

```mermaid
flowchart TD
    DTO["kc-api-dto (生 kcsapi JSON)"]
    BB["BattleBuilder (10エンドポイント共通ビルダー)"]
    SP["ScreenProjection (単一ホワイトリスト境界)"]
    DB["kc-api-database (Avro Schema SSOT)"]
    SYNC["sync-rust-artifacts.mjs (全言語生成物の一括同期 & --check)"]

    SCHEMA["generated-schemas/schema_v*.json"]
    TS_TYPES["@fusou/avro-types (TS 自動生成型)"]
    PY_CONST["fusou_datasets/schema.py (Python 定数)"]
    RESOLVER["@fusou/battle-resolvers (共通リゾルバ・タイムライン)"]

    WEB["FUSOU-WEB (UI / API)"]
    SCRIPTS["rebuild-all-snapshots.mjs (薄いCLIラッパー)"]
    COMPACT["fusou-compaction-core / FUSOU-WORKFLOW"]
    APP["FUSOU-APP (Tauri Desktop)"]
    PY["fusou-datasets (Python SDK)"]

    DTO --> BB --> SP
    SP --> DB
    SP -. "ポリシー統一後" .-> APP
    DB --> SYNC
    SYNC --> SCHEMA
    SYNC --> TS_TYPES
    SYNC --> PY_CONST

    TS_TYPES --> RESOLVER
    TS_TYPES --> COMPACT
    RESOLVER --> WEB
    RESOLVER --> SCRIPTS
    PY_CONST --> PY
```

### 設計原則
1. **スキーマ変更が全言語へ波及して型エラーで検出されること**: Rust の Avro スキーマを唯一の真実（SSOT）とし、TS 型・Python 定数・フィンガープリント・グラフ JSON を 1 コマンド（`sync-rust-artifacts.mjs`）で同期・CI 検証する。
2. **「重複ロジックを持たない」**: 戦闘エンドポイント変換は `BattleBuilder` 1 箇所、Web 結合・タイムライン解決は共通パッケージ 1 箇所に集約する。
3. **「画面等価マスキングはホワイトリストで 1 箇所に閉じる」**: 生フィールドを後段で消し忘れる構造をやめ、明示的に許可された画面可視フィールドだけを出力する `ScreenProjection` 境界へ集約する。
4. **リリース済みスキーマ（`v0.4`〜`v0.7.0`）は完全凍結**: 本リファクタリングは原則として **スキーマ非破壊（Avro バイナリ互換 100% 維持）** で完了させる。

---

## 4. 段階的実装フェーズ（Phase 1〜Phase 6）

### Phase 1: Avro スキーマからの TypeScript 型自動生成と `Record<string, unknown>` 段階排除（最優先・最大効果）

**目的**: TS 側のカラム名タイポ・`null` 誤キャスト・スキーマ変更時の追従漏れをコンパイル時に完全封鎖する。

#### 実装内容
1. **Avro JSON → TypeScript 型ジェネレータの新設**
   - 新規スクリプト: `scripts/generate-avro-ts-types.mjs`
   - 入力: `packages/kc_api/generated-schemas/schema_v0_7_0.json`（および互換ユニオン用に旧バージョンとの差分オプション）
   - 出力: `packages/fusou-compaction-core/src/generated/avro-rows.ts`（`AvroBattleRow`, `AvroCellsRow`, `AvroOwnShipRow`, `AvroEnemyShipRow`, `AvroFriendShipRow`, `AvroFriendSlotItemRow`, `AvroHougekiRow`, `AvroMidnightHougekiRow`, `AvroOpeningAirattackRow` 等 + `AvroTableRowMap`）
   - すべての nullable Avro union `["null", T]` を厳密に `T | null` として出力し、`number` への暗黙変換を禁止するヘルパー（`parseStrictNumber(v: unknown): number | null`）を `fusou-compaction-core` に集約。
2. **`sync-rust-artifacts.mjs` の完全統合**
   - `scripts/sync-rust-artifacts.mjs` 内に以下を組み込み、`--check` で全言語のズレを CI で即座に落とす:
     - `scripts/generate-avro-ts-types.mjs` の実行と出力ハッシュ監視
     - `packages/FUSOU-WORKFLOW/scripts/gen_python_constants.py` の実行と `packages/fusou-datasets/python/fusou_datasets/schema.py` の出力ハッシュ監視
   - `MONITORED_CRATE_DIRS` に `kc-api-interface-adapter` を追加すべきか検討（スキーマ影響はないため分離し、代わりに adapter テストを CI 必須化）。
3. **既存 TS コードの型適用**
   - `packages/fusou-compaction-core/src/avro.ts`（`getPrimaryKey` でテーブル別 `AvroTableRowMap[K]` を使い、`cells.cell_index` のような型違いをコンパイルエラー化）
   - `packages/fusou-compaction-core/src/snapshots.ts`
   - `packages/FUSOU-WEB/src/features/battles/resolvers/detail.ts` / `overview.ts` / `timeline.ts` の `BattleDetailTables` を `AvroTableRowMap` ベースへ置換（旧スキーマ互換フィールドは明示的 `LegacyCompat` 型で分離）。

#### 完了条件
- `node scripts/sync-rust-artifacts.mjs --check` が Rust スキーマ・TS 型・Python `schema.py` の 3 者を同時検証してパスすること。
- `fusou-compaction-core` と `FUSOU-WEB` の `resolvers/` において、Avro テーブル行の `Record<string, unknown>` 生アクセスがゼロになること。
- ESLint ルールまたはカスタムチェックで `Number(x)` の直接呼び出しを禁止し、`parseStrictNumber` / `normalizeNullableNumber` に統一すること。

---

### Phase 2: 共通リゾルバ化・`rebuild-all-snapshots.mjs` 重複撤廃・残存 UI ギャップ解消

**目的**: 既知の 4 つの残存 UI ギャップを解消し、Web 本体とバッチ再構築スクリプトのコード二重管理を完全に廃止する。

#### 実装内容
1. **戦闘詳細リゾルバの `friend_deck` / `friend_ship` / `friend_slotitem` 配線**
   - `packages/FUSOU-WEB/src/features/battles/resolvers/detail.ts`:
     - `BattleDetailTables` に `friendDeck`, `friendShip`, `friendSlotItem` を追加。
     - `battle["friend_deck_id"]` から `fleetRows(..., "friend")` で NPC 友軍艦隊を復元し、`mergedBattle.friendly_force_attack.fleet_info` に構造化して格納。
     - `relevantShipIds` に `friend_ship.mst_ship_id` を含める。
   - `packages/FUSOU-WEB/src/components/features/battle-detail/solid/BattleDetailPanel.tsx`:
     - `resolveFriendlyForceShips` が `FriendSlotItem` の `icon_type`（v0.7.0 マスク後・`mst_slotitem_id` なし）を敵艦と同じ装備種別アイコンバッジとして描画するよう更新。
   - `packages/FUSOU-WEB/src/features/battles/local-worker/`・R2 リポジトリ側の `BattleDetailTables` ローダから `friend_deck` / `friend_ship` / `friend_slotitem` を渡す。
2. **`rebuild-all-snapshots.mjs` の重複コード 900 行撤廃**
   - `detail.ts` / `overview.ts` の純粋関数部分を `packages/fusou-compaction-core`（または新規ワークスペースパッケージ `packages/fusou-battle-resolvers`）へ切り出す。
   - `packages/FUSOU-WEB/scripts/rebuild-all-snapshots.mjs` は R2/D1 I/O と CLI 引数処理のみの薄いラッパー（150 行以下）に縮小し、結合ロジックは共通モジュールを直接 import する。
3. **`FUSOU-APP` の `display_combat_ration` 修正**
   - `packages/FUSOU-APP/src/components/battles/battles.tsx`（L389）を修正し、`combat_ration` の 0-based 艦隊インデックスから「戦闘糧食を発動した自艦（艦名 / バナー + 糧食アイコン）」を正しく表示するように変更。
4. **`BattleResult.mvp_ship_indexes` の 1-based 規約統一**
   - 既存の `v0.6.0` / `v0.6.1` / `v0.7.0` データベースはすべて **1-based（`1..=6`）** で永続化されているため、`FUSOU-WEB/recordParsers.ts` および `fusou-compaction-core/src/snapshots.ts` の旧 `api_mvp` フォールバックも `[rawMvp]`（1-based）に統一するか、UI 表示直前に専用ヘルパー `mvpIndexToZeroBased(oneBased)` を経由する形に一本化する（既存の `recordParsers.test.ts` / `snapshots.test.ts` を規約明示テストへ更新）。

#### 完了条件
- Avro 実ログ（友軍艦隊あり）を `detail.ts` で解決した際、NPC 友軍艦隊のバナー・露出艦のステータス・`icon_type` 装備アイコンが表示され、未露出艦は `?`（マスク）表示になること。
- `rebuild-all-snapshots.mjs` と `detail.ts` の間に重複する結合ロジックが 0 行になること。
- `FUSOU-APP` / `FUSOU-WEB` / `fusou-compaction-core` の全テストがパスすること。

---

### Phase 3: Rust `BattleBuilder` 導入による 10 戦闘エンドポイント変換の共通化

**目的**: `kc-api-interface-adapter` の `from_trait/battle.rs`（3,280 行）と `battle_combined.rs`（1,190 行）に散在する 10 個の `From<...::ApiData> for InterfaceWrapper<Battle>` の重複を排し、「片方のエンドポイントだけ修正漏れ・誤適用」を構造的に不可能にする。

#### 実装内容
1. **戦闘種別タグ `BattleEndpointKind` と `BattleBuilder` の導入**
   - 新規モジュール: `packages/kc_api/crates/kc-api-interface-adapter/src/from_trait/battle_builder.rs`
   - エンドポイント種別を enum で明示:
     ```rust
     pub(crate) enum BattleEndpointKind {
         SortieBattle,
         SortieAirbattle,      // isAirBattle() -> engagement 表示あり
         SortieLdAirbattle,    // isAirRaid()   -> engagement マスク
         MidnightBattle,       // 昼戦追撃夜戦
         SpMidnight,           // 開幕夜戦      -> engagement マスク
         CombinedEcBattle,     // 6 vs 12 (自軍単艦隊)
         CombinedBattle,       // 12 vs 6
         CombinedBattleWater,  // 12 vs 6
         CombinedEachBattle,   // 12 vs 12
         CombinedEachWater,    // 12 vs 12
         CombinedLdAirbattle,  // 12 vs 6/12 空襲戦 -> engagement マスク
         CombinedMidnight,     // 連合夜戦
         CombinedSpMidnight,   // 連合開幕夜戦  -> engagement マスク
     }
     ```
   - `BattleBuilder::build(self) -> Battle` が以下を **1 箇所で強制実行**:
     - `BattleEndpointKind::displays_engagement()` に基づく `formation[2]` マスキング（`airbattle` に誤適用される事故を型で防止）
     - `BattleEndpointKind::has_friendly_escort()` に基づく `resolve_combat_ration_indices` および 6 スロットパディング（`combine_padded_6`）
     - `calc_escape_idx` の必須解決
     - `battle_order_checked!` による昼夜混在・重複キー検証
     - 末尾の `apply_sprite_metrics(&mut battle)` + `calc_dmg(&mut battle)` の必須実行
2. **DTO 側の欠落フィールド確認（任意・低リスク）**
   - `api_req_combined_battle` 各 DTO に `api_combat_ration_combined: Option<Vec<i64>>` が必要か実ログ・API 仕様と照合し、必要であれば `Option` フィールド追加（既存 JSON デシリアライズに完全後方互換）して `resolve_combat_ration_indices` へ合流させる。

#### 完了条件
- すべての戦闘 `From<ApiData>` 実装が `BattleBuilder` 経由になり、個別に `formation[2] = -1` や `apply_sprite_metrics` や `calc_dmg` を手書きする箇所が 0 になること。
- 全 13 種別の `BattleEndpointKind` に対するユニットテスト（`displays_engagement` / `has_friendly_escort` / `combat_ration` / `escape_idx`）が追加され、19 期間実ログリプレイが差分ゼロでパスすること。

---

### Phase 4: 単一 `ScreenProjection` ホワイトリスト境界の確立

**目的**: 「画面に見える情報だけを残す」責務を Adapter 層と DB 層に分散させず、専用の **Screen Projection 境界** へ 1 本化し、将来テーブルやカラムが増えても非公開値が漏れない設計にする。

#### 実装内容
1. **新規モジュール `kc_api_database::screen_projection`（または独立クレート `kc-screen-projection`）の作成**
   - 画面等価変換ルールをすべてここに集約し、`docs/formulas/others.md` §8-4〜§8-8 と 1 対 1 で対応させる:
     - `project_cl(dmg, raw_cl)`（`LayerDamage.show` 15–39 無歪窓クランプ）
     - `project_air_superiority(phase, raw_seiku)`（`1 | 2 | 4` のみ通過、基地出撃は常に `None`）
     - `project_cutin_status_box_revealed(battle)`（敵艦・NPC 友軍艦を **同一アルゴリズム** で判定し、ルール重複を排除）
     - `project_enemy_balloon_count(battle)`（昼戦 `balloon_flag == 1` のみ `0..=3`）
     - `project_cond_state(raw_cond)`（離散 5 段階コードのみ出力）
     - `project_combat_ration(deck_id, mem_ids, has_escort)`（0-based 艦隊インデックス `0..11` のみ出力）
2. **敵艦・友軍艦の `CutinStatusBox` 判定ロジック共通化**
   - 現在 `models/deck.rs` に別関数として書かれている `collect_enemy_cutin_status_revealed` と `collect_friend_cutin_status_revealed` を、共通の `collect_cutin_status_revealed(side, ...)` へ統合。片方だけ `main.js` 追従が漏れるリスクを排除する。
3. **`FUSOU-APP` ライブ表示ポリシーの整理（要判断）**
   - `FUSOU-APP` はローカルデスクトップ表示用に `kc-api-interface` を Tauri IPC で受け取っている。
   - **選択肢 A（推奨）**: 公開データセット（Avro）は厳格な `ScreenProjection` を強制し、ローカル専用の `FUSOU-APP` 表示も原則として画面等価ポリシーに揃える（`EnemyDeck` / `FriendDeck` のライブ表示で未露出敵パラメータを出さない）。
   - **選択肢 B**: `FUSOU-APP` のローカル表示は現状維持し、`ScreenProjection` は DB/Avro 永続化入口のみに限定する。
   - 実装着手前にどちらの方針を取るか確定する。

#### 完了条件
- 画面等価マスキングのロジックが `screen_projection` モジュール 1 箇所に集約され、敵・友軍で重複判定コードが存在しないこと。
- `check_interface_exhaustiveness.rs` のような静的検査（`syn` AST 監査）を拡張し、`kc-api-database` モデル内で `api_cond` / `e_params` / `e_slot` / `slot_ex` 等の機微フィールドへ直接アクセスせず、必ず `screen_projection::*` を経由することをコンパイル時・テスト時に保証すること。

---

### Phase 5: CI 自動ガード＆稀少ケース合成 E2E テスト網の完成

**目的**: 今回手動で 4 回繰り返した監査作業を、PR ごとに自動実行される CI ゲートへ落とし込む。

#### 実装内容
1. **稀少ケース合成 E2E テストの追加**（`packages/kc_api/crates/kc-api-integration-test` または `kc-api-database/tests`）
   - 実ログ 19 期間で 0 件だったパスを網羅する最小 JSON フィクスチャを追加:
     - `api_combat_ration`（通常艦隊・連合艦隊・未解決 `mem_id` 混在）→ Avro `f_combat_ration` が `0..12` のみで生 `mem_id` ゼロを検証
     - `api_req_sortie/airbattle`（2 波航空戦＋退避あり）→ `engagement` 保持・2 波 `opening_airattack` 保持・Web `timeline.ts` で両波表示を検証
     - `api_req_combined_battle/ld_airbattle`（基地航空隊あり）→ `engagement == None` かつ `air_base_air_attacks` 保持を検証
     - 敵連合×友軍艦隊（通常砲撃・魚雷連撃 `_doubleR()`・ロケラン `PhaseAttackRocket`・夜間空母 `is_night_carrier_attack`・夜間瑞雲 `sp=1000`）のフルマトリクス
2. **クロスレイヤー往復テスト（Rust Avro Encode → `fusou-compaction-core` Decode → `detail.ts` / `timeline.ts` → Python `fusou-datasets` Load）**
   - 現在は Rust 単体・Web 単体・Python 単体が別々のモックデータでテストされているため、「Rust が出した実 Avro バイト列をそのまま TS と Python で読む」結合テストが不足している。
   - Rust テストで生成した小さな `v0.7.0` ゴールデン Avro フィクスチャ（1 出撃分・全フェーズ入り）を TS（`vitest`）と Python（`pytest`）の双方から読み込むクロス言語契約テストを 1 本追加する。これにより、今回の `battle_order` 整数デコード漏れのような「層間ズレ」を 100% 自動検知できる。
3. **CI ワークフロー（`.github/workflows/`）の必須ゲート化**
   - `node scripts/sync-rust-artifacts.mjs --check`（Rust スキーマ + TS 型 + Python `schema.py` + フィンガープリント一括検証）
   - `cargo clippy --workspace --all-targets -- -D warnings` + `packages/kc_api` の `clippy`
   - `schema_v0_6_1` / `schema_v0_7_0` 凍結スナップショット検証テスト
   - クロス言語 Avro 契約テスト（Rust → TS → Python）

---

### Phase 6: Rustdoc 連携による 1 対 1 データ辞書（開発者向け＆Python データセットユーザー向け専用ページ）自動生成とスキーマグラフ孤立検証

**目的**: 「各テーブル・各カラムに何が格納されているか（値域・コード定義・マスキング条件・結合キー）」がソースコードから 1 対 1 で自動生成される仕組みを構築し、開発者（Rust）と分析ユーザー（Python `fusou-datasets`）の双方が迷わず正確にデータを使える状態にする。

#### 実装内容
1. **Rust 側 doc コメント（rustdoc）を唯一のドキュメント定義元（SSOT）にする**
   - `packages/kc_api/crates/kc-api-database/src/models/*.rs` の全テーブル構造体・全フィールドに統一フォーマットの `///` doc コメントを記載する（意味・取りうる値域/コード表・`0-based`/`1-based` 規約・`main.js` 根拠リンク・画面等価マスキング条件・導入/廃止バージョン）。
   - 開発者向けには `cargo doc --workspace --no-deps`（`rustdoc`）でそのまま参照・CI ビルド検証（`RUSTDOCFLAGS="-D warnings"`）できるようにする。
   - `syn` AST 抽出または `apache-avro` の `doc` 属性出力を `print_schema` / `sync-rust-artifacts.mjs` に組み込み、Rust の `///` doc コメントを `generated-schemas/schema_v*.json`（または併設の `schema_docs_v*.json`）へ 1 対 1 自動転記する。
   - `check_interface_exhaustiveness.rs` に「`kc-api-database` の全テーブル・全公開フィールドに doc コメントが存在すること」を検証するテストを追加し、新カラム追加時のドキュメント漏れを自動防止する。
2. **`fusou-datasets` ユーザー向け「データ辞書（Data Dictionary）」専用ページの自動生成**
   - `FUSOU-WEB` にデータセット利用者専用ページ（例：`/docs/guide/fusou_datasets/data_dictionary` または `/docs/datasets/tables`）を新設し、Rust から抽出したメタデータ＋`relationships.py`＋`own_ship` 自動付与の仮想カラム（`aa_visual_*`）を統合して以下を自動生成・表示する:
     - **テーブル一覧・検索・バージョン切替**（`v0.4`〜`v0.7.0`）
     - **全カラム 1 対 1 リファレンス表**: カラム名 / Python 定数 (`Tables.<Table>.<COL>`) / 型・nullable / 格納される値とコード表（例：`sp_type` 0..1000、`is_night_carrier_attack`、`f_sp`/`e_sp` 反跳爆撃、`cond_state` 0..5、`air_superiority` 1/2/4）/ 画面等価マスキング条件 / 結合先テーブル
     - **そのままコピーできる `fusou_datasets` クエリ・結合例**（`fd.load(...)`, `VerificationDataset(...)`）
   - Python SDK（`fusou-datasets`）側にも生成済みメタデータを同梱し、`fd.describe_table("midnight_hougeki")` / `fd.describe_column("opening_airattack", "f_sp")` のように Notebook / CLI から即座にカラム定義を確認できる API を追加する。
3. **スキーマグラフ（`/docs/api-schema`）の孤立ノード修正＆自動検証**
   - `packages/FUSOU-WEB/scripts/convert-schema-to-reactflow.mjs` の DOT マージ／エッジ推論を修正し、現在 `db_v0_7_0.json` で `battle` からのエッジが欠落して孤立している `night_support_airattack`（`recordName: SupportAirattack`）を `battle.night_support_airattack -> night_support_airattack.uuid` として正しく接続する。
   - `sync-rust-artifacts.mjs --check`（およびテスト）に **孤立テーブル検知（`env_info` 以外のテーブルで入出力エッジが 0 本ならエラー）** を追加し、今後テーブル追加時にグラフ接続漏れが起きないようにする。

#### 完了条件
- `kc-api-database` の全テーブル・全カラムに `///` doc コメントが整備され、`cargo doc --no-deps` が警告ゼロで通ること。
- `FUSOU-WEB` のデータ辞書ページと `fusou-datasets` の `describe_table()` が Rust ソースから自動生成され、手動転記なしで 1 対 1 同期されていること。
- `/docs/api-schema` の `db_v0_7_0.json` で `night_support_airattack` を含む全テーブルが孤立ノード 0 件で正しく接続されていること。

---

## 5. 優先順位・スケジュール見積もり

| Phase | 対象領域 | 優先度 | 想定工数 | 効果（再発防止インパクト） | スキーマ変更 |
| :---: | :--- | :---: | :---: | :--- | :---: |
| **Phase 1** | Avro → TS 型自動生成 & `sync-rust-artifacts` 統合 | **P0（最優先）** | 2–3 日 | Web / Compaction 系のカラム名・型・null バグをコンパイル時に根絶 | なし |
| **Phase 2** | 共通リゾルバ化・`rebuild-all-snapshots` 統合・UI 残存ギャップ修正 | **P0（最優先）** | 2–3 日 | 950 行重複を一掃（UI ギャップ 4 件は先行修正済） | なし |
| **Phase 5 (先行)** | クロス言語 Avro 契約テスト（Rust → TS → Python）& 稀少フィクスチャ | **P1（高）** | 1–2 日 | Phase 3/4 の大改修を安全に進めるための回帰ネット | なし |
| **Phase 6** | Rustdoc → 1 対 1 データ辞書専用ページ＆`describe_table` 自動生成＋孤立ノード検証 | **P1（高）** | 2–3 日 | 開発者・データセット利用者双方の仕様把握コストと誤解を根絶 | なし |
| **Phase 3** | Rust `BattleBuilder` による 10 戦闘エンドポイント共通化 | **P1（高）** | 2–3 日 | エンドポイント別の修正漏れ・誤適用リグレッションを根絶 | なし |
| **Phase 4** | 単一 `ScreenProjection` ホワイトリスト境界化 | **P2（中）** | 2–3 日 | 将来の新仕様追加時の画面非表示値リークを構造的に防止 | なし |

> [!TIP]
> **推奨実行順**: `Phase 1 → Phase 2 → Phase 5（契約テスト先行）→ Phase 6（データ辞書＆孤立ノード検証）→ Phase 3 → Phase 4` の順で進めると、型安全性・回帰ネット・1 対 1 ドキュメント基盤を先に整えた上で Rust 内部の大規模共通化に着手でき、開発効率とユーザー理解の両方を最大化できる。

---

## 6. 後方互換・安全運用ルール

1. **リリース済みスキーマ不変原則**: `schema_v0_4.json`〜`schema_v0_6_1.json`（および `v0.7.0` リリース後は `schema_v0_7_0.json` も含む）は一切変更しない。本リファクタリングの全フェーズは **Avro 出力バイナリ・スキーマ完全互換** を条件とする。
2. **19 期間実ログリプレイの最終ゲート**: Phase 3・Phase 4 完了時には必ず `cargo test --manifest-path packages/kc_api/Cargo.toml -p kc-api-integration-test --no-default-features --features epoch_20250627 --test test test_database_number_size -- --nocapture` を実行し、テレメトリ件数・不変条件がリファクタ前と完全一致することを確認する。
3. **1 Phase = 1 PR 原則**: 各 Phase は独立した PR として分割し、差分レビューとロールバックを容易に保つ。
