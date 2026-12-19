# 実装計画書: KCS API 変更の FUSOU-APP リアルタイム画面反映（全エンドポイント網羅）

- **作成日**: 2026-12-19
- **対象パッケージ**: `packages/kc_api` (`kc-api-interface`, `kc-api-interface-adapter`), `packages/FUSOU-APP` (`src-tauri/src/json_parser.rs`, `src/utility/provider.tsx`, 各 UI コンポーネント)
- **目的**: 現在「次の母港帰還 (`api_port/port`) や一覧再取得まで古い表示が残る」状態にある KCS API の変更操作（ロック切替・編成・装備変更・補給・入渠・工廠・基地航空隊・アイテム使用・出撃中更新など）を網羅的に洗い出し、後から一括またはフェーズ単位で安全に実装できる設計書としてまとめる。

---

## 1. 現状サマリ（全 117 KCS API エンドポイント調査結果）

`packages/kc_api/crates/kc-api-dto/src/endpoints/`（全 20 モジュール・117 エンドポイント）と `packages/kc_api/crates/kc-api-interface-adapter/src/convert_trait/` の実装状況を全件突合した結果：

| 区分 | 件数 | 内容 |
| --- | ---: | --- |
| **実装済み（UI 範囲で完結）** | 31 | `api_start2/get_data`, `api_port/port`, `api_get_member/{deck,ndock,mapinfo,useitem,payitem,require_info,chart_additional_info,slot_item,questlist}`, 戦闘・マップ系, `mission/{start,return_instruction}`, `quest/{start,stop}`, `kousyou/{remodel_slotlist,remodel_slotlist_detail}` |
| **部分実装（Partial）** | **6** | 一部のテレメトリや片側の Store のみ更新し、UI 表示用の Store 更新が欠落しているエンドポイント |
| **未実装（No-Op / 画面影響あり）** | **34** | `register_trait!` による no-op や空返却のため、画面表示が古くなるエンドポイント |
| **未実装（No-Op / 画面非表示・対象外）** | 46 | 家具・BGM・ランキング・演習・戦果・プリセット管理・設定系など、FUSOU-APP に表示 UI がないもの |
| **合計** | **117** | |

本計画書では、**部分実装 6 件 + 画面影響あり No-Op 34 件 = 計 40 エンドポイント**を完全網羅する。

---

## 2. アーキテクチャ対応表（Rust Store → Tauri Event → FUSOU-APP UI）

| Rust Store (`kc_api_interface`) | `EmitData` | Tauri Event (`app_events.json`) | 反映先 FUSOU-APP コンポーネント |
| --- | --- | --- | --- |
| `Ships` | `Set::Ships` / `Add::Ships` | `SET_KCS_SHIPS` / `ADD_KCS_SHIPS` | `deck_port/deck.tsx`, `ndock/ndocks.tsx`, `specification_table/ship_list.tsx` |
| `SlotItems` | `Set::SlotItems` | `SET_KCS_SLOT_ITEMS` | `deck_port/deck.tsx`, `ndock/ndocks.tsx`, `items/items.tsx`, `materials/materials.tsx`, `specification_table/equipment_list.tsx` |
| `DeckPorts` | `Set::DeckPorts` | `SET_KCS_DECK_PORTS` | `deck_port/decks.tsx`, `deck_port/deck.tsx` |
| `Materials` | `Set::Materials` / `Add::Materials` | `SET_KCS_MATERIALS` / `ADD_KCS_MATERIALS` | `materials/materials.tsx`, `items/items.tsx` |
| `UseItems` | `Set::UseItems` | `SET_KCS_USE_ITEMS` | `items/items.tsx`, `materials/materials.tsx` |
| `PayItems` | `Set::PayItems` | `SET_KCS_PAY_ITEMS` | `items/items.tsx` |
| `NDocks` | `Set::NDocks` | `SET_KCS_N_DOCKS` | `ndock/ndocks.tsx` |
| `Quests` | `Set::Quests` / `Add::QuestEvent` | `SET_KCS_QUESTS` / `ADD_KCS_QUEST_EVENT` | `quests/quests.tsx` |
| `AirBases` | `Set::AirBases` | `SET_KCS_AIR_BASES_PORTS` | `airbase/air_bases.tsx` |
| `Basic` | `Set::Basic` | *(バックエンド内部のみ)* | — |

---

## 3. 共通設計規約（実装時の注意点）

1. **Req / Res 相関キューの安全設計**
   - `api_req_hensei/lock`, `api_req_kaisou/lock`, `api_req_hensei/change`, `api_req_kaisou/powerup`, `api_req_kousyou/destroyship` など、**対象 ID が `Req` にしかなく結果が `Res` に返る API** では、`remodel_slotlist_detail` と同様に上限付き `Mutex<VecDeque<...>>`（例: cap = 32）で `Req` コンテキストを保持し、`Res` の `api_result == 1` を確認してから pop して適用する。
   - `Res` 側に既に完全データが含まれる API（`ship3`, `ship_deck`, `slot_exchange_index`, `slot_deprive`, `preset_select`, `getship`, `charge`, `createitem` 等）は `Req` 側キュー不要で、`Res` 単独で処理する。
2. **削除・全置換は `Set::*`、部分パッチは `Add::*`**
   - `provider.tsx` の `AddKcsShips` / `AddKcsMaterials` は `null` 以外のフィールドを既存 Store へマージする仕様のため、**艦娘の解体・近代化改修による削除や `SlotItems` の増減は必ず `Set::Ships` / `Set::SlotItems`** を使用する。
   - 資材配列のインデックス対応（艦これ仕様）:
     - `[0]` 燃料 (`fuel`), `[1]` 弾薬 (`ammo`), `[2]` 鋼材 (`steel`), `[3]` ボーキ (`bauxite`)
     - `[4]` 高速建造材 (`instant_build`), `[5]` 高速修復材 (`instant_repair`), `[6]` 開発資材 (`development_material`), `[7]` 改修資材 (`improvement_material`)
   - `Materials` を `Set::Materials` で更新する際、8 資材しか返さない API では既存の `furniture_coin` を `Materials::load()` から引き継ぐこと。
3. **ユニットテストの直列化**
   - `kc-api-interface` の Store（`Ships`, `SlotItems`, `DeckPorts`, `Materials` 等）はプロセスグローバルの静的キャッシュであるため、Store や Req キューを書き換えるテストはモジュール内（または共通）の `static TEST_LOCK: Mutex<()>` で直列化し、並列実行時のフレーキー化を防ぐ。
4. **`api_result == 1` チェック**
   - すべての `Res` コンバータで `self.api_result == 1` を確認し、失敗レスポンス時にローカル Store を壊さない。

---

## 4. ドメイン別・全 40 エンドポイント対応表

### 4.1 編成 / Hensei
対象ファイル: `convert_trait/api_req_hensei.rs`, `convert_trait/api_req_member.rs`

| # | エンドポイント | 現状 | DTO (`kc-api-dto/src/endpoints/`) | 利用可能フィールド | 更新 Store / Event | 反映 UI | 実装メモ |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `api_req_hensei/change` | No-Op | `api_req_hensei/change.rs` | Req: `api_id`, `api_ship_idx`, `api_ship_id` / Res: `api_change_count` | `DeckPorts` → `SET_KCS_DECK_PORTS` | `decks.tsx`, `deck.tsx` | `api_ship_id == -2` は旗艦以外全解除、`-1` は解除して詰め、`>0` は配置/他艦隊・同艦隊内入替を処理 |
| 2 | `api_req_hensei/combined` | No-Op | `api_req_hensei/combined.rs` | Req: `api_combined_type` / Res: `api_combined` | `DeckPorts` → `SET_KCS_DECK_PORTS` | `decks.tsx`, `deck.tsx` | `combined_flag` を `api_combined` に更新 |
| 3 | `api_req_hensei/lock` | No-Op | `api_req_hensei/lock.rs` | Req: `api_ship_id` / Res: `api_locked` | `Ships` → `ADD_KCS_SHIPS` or `SET_KCS_SHIPS` | `ship_list.tsx`, `deck.tsx` | **PR #264 Copilot 指摘対象**。Req の `api_ship_id` と Res の `api_locked` を相関して `Ships.locked` を更新 |
| 4 | `api_req_hensei/preset_select` | No-Op | `api_req_hensei/preset_select.rs` | Res: `api_id`, `api_name`, `api_mission`, `api_ship` | `DeckPorts` → `SET_KCS_DECK_PORTS` | `decks.tsx`, `deck.tsx` | Res 単独で対象艦隊の `ship` / `name` を置換可能 |
| 5 | `api_req_member/updatedeckname` | No-Op | `api_req_member/updatedeckname.rs` | Req: `api_deck_id`, `api_name` / Res: `api_result` | `DeckPorts` → `SET_KCS_DECK_PORTS` | `decks.tsx`, `deck.tsx` | Req の艦隊名更新を `Res` 成功時に反映 |

---

### 4.2 改装 / Kaisou
対象ファイル: `convert_trait/api_req_kaisou.rs`, `convert_trait/api_get_member.rs`

| # | エンドポイント | 現状 | DTO (`kc-api-dto/src/endpoints/`) | 利用可能フィールド | 更新 Store / Event | 反映 UI | 実装メモ |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 6 | `api_get_member/ship3` | **Partial** | `api_get_member/ship3.rs` | Res: `api_ship_data`, `api_deck_data` | `Ships` → `ADD_KCS_SHIPS`, `DeckPorts` → `SET_KCS_DECK_PORTS` | `decks.tsx`, `deck.tsx`, `ship_list.tsx` | **最重要ハブ**。現在 growth/soku 計測のみ。これを入れると `slotset`/`slotset_ex`/`remodeling`/`unsetslot_all` 後の艦娘・艦隊状態が自動で最新化される |
| 7 | `api_get_member/ship2` | **Partial** | `api_get_member/ship2.rs` | Res: `api_data` (ships), `api_data_deck` | `Ships` → `SET_KCS_SHIPS`, `DeckPorts` → `SET_KCS_DECK_PORTS` | `decks.tsx`, `deck.tsx`, `ship_list.tsx` | 現在 growth/soku 計測のみ。`Ships`/`DeckPorts` 反映を追加 |
| 8 | `api_req_kaisou/lock` | No-Op | `api_req_kaisou/lock.rs` | Req: `api_slotitem_id` / Res: `api_locked` | `SlotItems` → `SET_KCS_SLOT_ITEMS` | `equipment_list.tsx`, `deck.tsx` | **PR #264 Copilot 指摘対象**。Req の `api_slotitem_id` と Res の `api_locked` を相関して `SlotItems.locked` を更新 |
| 9 | `api_req_kaisou/slotset` | No-Op | `api_req_kaisou/slotset.rs` | Req: `api_id`, `api_item_id`, `api_slot_idx` | `Ships` → `ADD_KCS_SHIPS` | `deck.tsx`, `ship_list.tsx`, `equipment_list.tsx` | 直後に `ship3` が来るため `ship3` 対応でも実害は消えるが、即応性のため実装可 |
| 10 | `api_req_kaisou/slotset_ex` | No-Op | `api_req_kaisou/slotset_ex.rs` | Req: `api_id`, `api_item_id` | `Ships` → `ADD_KCS_SHIPS` | `deck.tsx`, `ship_list.tsx`, `equipment_list.tsx` | 同上（`slot_ex` 更新） |
| 11 | `api_req_kaisou/unsetslot_all` | No-Op | `api_req_kaisou/unsetslot_all.rs` | Req: `api_id` | `Ships` → `ADD_KCS_SHIPS` | `deck.tsx`, `ship_list.tsx`, `equipment_list.tsx` | 対象艦の `slot` を全 `-1`、`slot_ex > 0` なら `-1` に更新 |
| 12 | `api_req_kaisou/slot_exchange_index` | No-Op | `api_req_kaisou/slot_exchange_index.rs` | Res: `api_ship_data`（完全な艦娘データ） | `Ships` → `ADD_KCS_SHIPS` | `deck.tsx`, `ship_list.tsx` | Res 単独で `api_ship_data` を `Ships` へ反映可能 |
| 13 | `api_req_kaisou/slot_deprive` | No-Op | `api_req_kaisou/slot_deprive.rs` | Res: `api_ship_data.{api_unset_ship, api_set_ship}` | `Ships` → `ADD_KCS_SHIPS` | `deck.tsx`, `ship_list.tsx`, `equipment_list.tsx` | Res 単独で奪取元・装備先 2 隻を同時更新可能 |
| 14 | `api_req_kaisou/powerup` | No-Op | `api_req_kaisou/powerup.rs` | Req: `api_id_items`, `api_slot_dest_flag` / Res: `api_ship`, `api_deck` | `Ships` → `SET_KCS_SHIPS`, `DeckPorts` → `SET_KCS_DECK_PORTS`, `SlotItems` → `SET_KCS_SLOT_ITEMS` | `decks.tsx`, `deck.tsx`, `ship_list.tsx`, `equipment_list.tsx` | 強化先更新＋餌艦削除＋`api_slot_dest_flag == 1` なら餌艦装備を `SlotItems` から削除 |
| 15 | `api_req_kaisou/marriage` | No-Op | `api_req_kaisou/marriage.rs` | Res: `api_data`（ケッコン後艦娘データ） | `Ships` → `ADD_KCS_SHIPS`, `UseItems` (ID 55 `-1`) → `SET_KCS_USE_ITEMS` | `deck.tsx`, `ship_list.tsx`, `items.tsx` | Res 単独で艦娘更新＋書類一式(55)減算 |
| 16 | `api_req_kaisou/open_exslot` | No-Op | `api_req_kaisou/open_exslot.rs` | Req: `api_id` / Res: `api_result` | `Ships` (`slot_ex = -1`) → `ADD_KCS_SHIPS`, `UseItems` (ID 64 `-1`) → `SET_KCS_USE_ITEMS` | `deck.tsx`, `ship_list.tsx`, `items.tsx` | 補強増設開放（`slot_ex = -1`）＋補強増設(64)減算 |
| 17 | `api_req_kaisou/remodeling` | No-Op | `api_req_kaisou/remodeling.rs` | Req: `api_id` / Res: `api_result` | *(後続の `ship3` + `slot_item` + `material` + `useitem` で自動更新)* | `deck.tsx`, `ship_list.tsx`, `materials.tsx` | `#6 (ship3)` と `#38 (material)` の実装で自動完結 |

---

### 4.3 工廠 / Kousyou
対象ファイル: `convert_trait/api_req_kousyou.rs`

| # | エンドポイント | 現状 | DTO (`kc-api-dto/src/endpoints/`) | 利用可能フィールド | 更新 Store / Event | 反映 UI | 実装メモ |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 18 | `api_req_kousyou/remodel_slot` | **Partial** | `api_req_kousyou/remodel_slot.rs` | Res: `api_after_material` (8資材), `api_after_slot`, `api_use_slot_id` | `Materials` → `SET_KCS_MATERIALS`（※`SlotItems` は対応済み） | `materials.tsx`, `items.tsx` | `SlotItems` は PR #264 で対応済み。残りは `api_after_material[0..8]` の `Materials` 反映のみ |
| 19 | `api_req_kousyou/createitem` | No-Op | `api_req_kousyou/createitem.rs` | Res: `api_material` (8資材), `api_get_items: Vec<{api_id, api_slotitem_id}>` | `Materials` → `SET_KCS_MATERIALS`, `SlotItems` → `SET_KCS_SLOT_ITEMS` | `materials.tsx`, `items.tsx`, `equipment_list.tsx` | `api_id > 0` の開発成功装備を `SlotItems` へ追加（初期 `locked=0, level=0`） |
| 20 | `api_req_kousyou/createship` | No-Op | `api_req_kousyou/createship.rs` | Req: `api_item1..5`, `api_highspeed` | `Materials` → `SET_KCS_MATERIALS` | `materials.tsx`, `items.tsx` | 直後の `api_get_member/material`（#38）対応で自動完結するため優先度低 |
| 21 | `api_req_kousyou/getship` | No-Op | `api_req_kousyou/getship.rs` | Res: `api_ship`, `api_slotitem: Vec<ApiSlotitem>` | `Ships` → `SET_KCS_SHIPS`, `SlotItems` → `SET_KCS_SLOT_ITEMS` | `ship_list.tsx`, `equipment_list.tsx`, `items.tsx` | 新造艦＋初期装備を `Ships` / `SlotItems` へ追加 |
| 22 | `api_req_kousyou/destroyitem2` | No-Op | `api_req_kousyou/destroyitem2.rs` | Req: `api_slotitem_ids` / Res: `api_get_material` (4資材差分) | `SlotItems` → `SET_KCS_SLOT_ITEMS`, `Materials` → `SET_KCS_MATERIALS` | `equipment_list.tsx`, `materials.tsx`, `items.tsx` | Req の装備 ID を削除＋4資材を加算 |
| 23 | `api_req_kousyou/destroyship` | No-Op | `api_req_kousyou/destroyship.rs` | Req: `api_ship_id: Vec<i64>`, `api_slot_dest_flag` / Res: `api_material` (4資材絶対値) | `Ships`, `DeckPorts`, `SlotItems`, `Materials` | `ship_list.tsx`, `equipment_list.tsx`, `decks.tsx`, `materials.tsx` | 解体艦削除＋艦隊から除去＋`api_slot_dest_flag == 1` なら装備削除＋4資材更新 |

---

### 4.4 入渠 / Nyukyo
対象ファイル: `convert_trait/api_req_nyukyo.rs`

| # | エンドポイント | 現状 | DTO (`kc-api-dto/src/endpoints/`) | 利用可能フィールド | 更新 Store / Event | 反映 UI | 実装メモ |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 24 | `api_req_nyukyo/start` | No-Op | `api_req_nyukyo/start.rs` | Req: `api_ndock_id`, `api_ship_id`, `api_highspeed` | `Ships` → `ADD_KCS_SHIPS`, `Materials` → `SET_KCS_MATERIALS` | `ndocks.tsx`, `deck.tsx`, `ship_list.tsx`, `materials.tsx` | `api_highspeed == 1` 時、対象艦を即全快 (`nowhp=maxhp`, `cond=max(cond,40)`)＋バケツ `-1`＋`ndock_item` の燃鋼減算 |
| 25 | `api_req_nyukyo/speedchange` | **Partial** | `api_req_nyukyo/speedchange.rs` | Req: `api_ndock_id` | `Ships` → `ADD_KCS_SHIPS`, `Materials` → `SET_KCS_MATERIALS`（※`NDocks` クリアは実装済み） | `ndocks.tsx`, `deck.tsx`, `ship_list.tsx`, `materials.tsx` | ドックをクリアする前に `dock.ship_id` を取り出して全快＋バケツ `-1` |

---

### 4.5 補給 / Hokyu
対象ファイル: `convert_trait/api_req_hokyu.rs`

| # | エンドポイント | 現状 | DTO (`kc-api-dto/src/endpoints/`) | 利用可能フィールド | 更新 Store / Event | 反映 UI | 実装メモ |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 26 | `api_req_hokyu/charge` | No-Op *(コメントアウト中)* | `api_req_hokyu/charge.rs` | Res: `api_ship: Vec<{api_id, api_fuel, api_bull, api_onslot}>`, `api_material` (4資材) | `Ships` → `ADD_KCS_SHIPS`, `Materials` → `ADD_KCS_MATERIALS` | `deck.tsx`, `ship_list.tsx`, `materials.tsx`, `items.tsx` | **最速の Quick Win**: `from_trait/ship.rs` と `from_trait/material.rs` に変換実装が既に存在し、`api_req_hokyu.rs` L13–17 がコメントアウトされているだけ |

---

### 4.6 基地航空隊 / AirCorps
対象ファイル: `convert_trait/api_req_air_corps.rs`, `convert_trait/api_port.rs`

| # | エンドポイント | 現状 | DTO (`kc-api-dto/src/endpoints/`) | 利用可能フィールド | 更新 Store / Event | 反映 UI | 実装メモ |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 27 | `api_req_air_corps/change_name` | No-Op | `api_req_air_corps/change_name.rs` | Req: `api_area_id`, `api_base_id`, `api_name` | `AirBases` → `SET_KCS_AIR_BASES_PORTS` | `air_bases.tsx` | 該当基地の `name` を更新 |
| 28 | `api_req_air_corps/set_action` | No-Op | `api_req_air_corps/set_action.rs` | Req: `api_area_id`, `api_base_id: Vec<i64>`, `api_action_kind: Vec<i64>` | `AirBases` → `SET_KCS_AIR_BASES_PORTS` | `air_bases.tsx` | 各基地の `action_kind` を更新 |
| 29 | `api_req_air_corps/set_plane` | No-Op | `api_req_air_corps/set_plane.rs` | Req: `api_area_id`, `api_base_id` / Res: `api_plane_info`, `api_distance`, `api_after_bauxite` | `AirBases` → `SET_KCS_AIR_BASES_PORTS`, `Materials` (bauxite) → `SET_KCS_MATERIALS` | `air_bases.tsx`, `materials.tsx`, `items.tsx` | 中隊配置・半径・ボーキ残量を更新 |
| 30 | `api_req_air_corps/supply` | No-Op | `api_req_air_corps/supply.rs` | Req: `api_area_id`, `api_base_id` / Res: `api_plane_info`, `api_after_fuel`, `api_after_bauxite`, `api_distance` | `AirBases` → `SET_KCS_AIR_BASES_PORTS`, `Materials` (fuel, bauxite) → `SET_KCS_MATERIALS` | `air_bases.tsx`, `materials.tsx`, `items.tsx` | 機数補給＋燃料・ボーキ残量を更新 |
| 31 | `api_req_air_corps/expand_base` | No-Op | `api_req_air_corps/expand_base.rs` | Res: `api_data: Vec<ApiData>` (新規設営基地) | `AirBases` → `SET_KCS_AIR_BASES_PORTS` | `air_bases.tsx` | 新規基地を `AirBases` に追加 |
| 32 | `api_req_air_corps/cond_recovery` | No-Op | `api_req_air_corps/cond_recovery.rs` | Res: `api_distance`, `api_plane_info`（※Req DTO に `api_area_id`/`api_base_id` 追加要確認） | `AirBases` → `SET_KCS_AIR_BASES_PORTS` | `air_bases.tsx` | DTO の Req フィールド確認後、中隊疲労度を更新 |
| 33 | `api_port/air_corps_cond_recovery_with_timer` | No-Op | `api_port/air_corps_cond_recovery_with_timer.rs` | Req: `api_area_id`, `api_base_id` / Res: `api_distance`, `api_plane_info` | `AirBases` → `SET_KCS_AIR_BASES_PORTS` | `air_bases.tsx` | 中隊疲労度を更新 |

---

### 4.7 任務 / Quest・遠征 / Mission
対象ファイル: `convert_trait/api_req_quest.rs`, `convert_trait/api_req_mission.rs`

| # | エンドポイント | 現状 | DTO (`kc-api-dto/src/endpoints/`) | 利用可能フィールド | 更新 Store / Event | 反映 UI | 実装メモ |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 34 | `api_req_quest/clearitemget` | **Partial** | `api_req_quest/clearitemget.rs` | Res: `api_material` (4資材差分), `api_bounus` | `Materials` → `SET_KCS_MATERIALS`, `UseItems` → `SET_KCS_USE_ITEMS`（※`QuestEvent` は実装済み） | `materials.tsx`, `items.tsx`, `quests.tsx` | 報酬資材・一部消耗品を加算（装備/艦娘報酬は後続の `slot_item`/`port` に委譲可） |
| 35 | `api_req_mission/result` | **Partial** | `api_req_mission/result.rs` | Res: `api_clear_result`, `api_get_material`, `api_get_item1`, `api_get_item2` | `Materials` → `SET_KCS_MATERIALS`, `UseItems` → `SET_KCS_USE_ITEMS`（※遠征状態クリアは実装済み） | `materials.tsx`, `items.tsx`, `decks.tsx` | `api_clear_result > 0` 時に獲得資材・バケツ/バーナー/開発/ネジ・アイテムを加算 |

---

### 4.8 アイテム使用・家具購入 / UseItem & PayItem
対象ファイル: `convert_trait/api_req_member.rs`, `convert_trait/api_req_furniture.rs`

| # | エンドポイント | 現状 | DTO (`kc-api-dto/src/endpoints/`) | 利用可能フィールド | 更新 Store / Event | 反映 UI | 実装メモ |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 36 | `api_req_member/itemuse` | No-Op | `api_req_member/itemuse.rs` | Req: `api_useitem_id` / Res: `api_material`, `api_getitem` | `Materials`, `UseItems`, `SlotItems` | `items.tsx`, `materials.tsx`, `equipment_list.tsx` | 使用アイテム減算＋`api_material` / `api_getitem` 反映 |
| 37 | `api_req_member/itemuse_cond` | No-Op | `api_req_member/itemuse_cond.rs` | Req: `api_use_type` (1=間宮, 2=伊良湖, 3=両方) | `UseItems` (ID 54/59 減算) → `SET_KCS_USE_ITEMS` | `items.tsx` | 艦娘 cond は後続の `ship2`/`port` で更新 |
| 38 | `api_req_member/payitemuse` | No-Op | `api_req_member/payitemuse.rs` | Req: `api_payitem_id` / Res: `api_flag` | `PayItems` → `SET_KCS_PAY_ITEMS` | `items.tsx` | 使用した課金アイテムを減算 |
| 39 | `api_req_member/get_event_selected_reward` | No-Op | `api_req_member/get_event_selected_reward.rs` | Res: `api_get_item_list` | `UseItems`, `Materials` | `items.tsx`, `materials.tsx` | イベント選択報酬の反映 |
| 40 | `api_req_furniture/buy` | No-Op | `api_req_furniture/buy.rs` | *(直後に `api_get_member/basic` が呼ばれる)* | `api_get_member/basic` で `furniture_coin` 更新 | `materials.tsx`, `items.tsx` | 下表 `api_get_member/basic` で自動完結 |

---

### 4.9 共通ポーリング・出撃中状態更新（高レバレッジ API）
対象ファイル: `convert_trait/api_get_member.rs`

| # | エンドポイント | 現状 | DTO (`kc-api-dto/src/endpoints/`) | 利用可能フィールド | 更新 Store / Event | 反映 UI | 実装メモ |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 41 | `api_get_member/material` | No-Op | `api_get_member/material.rs` | Res: `api_data: Vec<{api_id, api_value}>` (全8資材) | `Materials` → `SET_KCS_MATERIALS` | `materials.tsx`, `items.tsx` | **高レバレッジ**: `createship` / `remodeling` / `nyukyo/start` 等の直後に自動で呼ばれるため、資材ずれの大部分を吸収できる |
| 42 | `api_get_member/ship_deck` | No-Op | `api_get_member/ship_deck.rs` | Res: `api_ship_data`, `api_deck_data` | `Ships` → `ADD_KCS_SHIPS`, `DeckPorts` → `SET_KCS_DECK_PORTS` | `decks.tsx`, `deck.tsx`, `ship_list.tsx` | **高レバレッジ**: 出撃中の各マス間で呼ばれ、戦闘後の HP・燃弾・搭載数・疲労度をリアルタイム反映 |
| 43 | `api_get_member/basic` | No-Op | `api_get_member/basic.rs` | Res: `api_data.api_fcoin` 他 | `Basic` → `Set::Basic`, `Materials` (`furniture_coin`) → `SET_KCS_MATERIALS` | `materials.tsx`, `items.tsx` | 家具コイン変動（家具購入・アイテム開封等）を即時反映 |

*(※連番は `remodeling` / `furniture/buy` を含めた 43 項目、うち実質コード実装が必要なのは重複自動カバー分を除き約 38 エンドポイント)*

---

## 5. 段階的実装フェーズ（推奨実装順）

一気に実装する場合も、以下の Phase 順に進めると依存関係と効果のバランスが最も良い。

### Phase 1: 高レバレッジ共通基盤（最小変更で最大効果）
- [ ] `api_req_hokyu/charge` のコメントアウト解除・検証（`Ships` + `Materials`）
- [ ] `api_get_member/material` 実装（8 資材の即時同期）
- [ ] `api_get_member/ship3` / `ship2` / `ship_deck` の `Ships` + `DeckPorts` 反映追加
- [ ] `api_get_member/basic` の `Materials.furniture_coin` 反映追加

### Phase 2: 編成・ロック・改装の即時反映
- [ ] `api_req_hensei/{change, combined, lock, preset_select}` + `api_req_member/updatedeckname`
- [ ] `api_req_kaisou/{lock, slot_exchange_index, slot_deprive, powerup, marriage, open_exslot, unsetslot_all, slotset, slotset_ex}`

### Phase 3: 工廠・入渠の即時反映
- [ ] `api_req_kousyou/remodel_slot` への `api_after_material` 反映追加
- [ ] `api_req_kousyou/{createitem, getship, destroyitem2, destroyship}`
- [ ] `api_req_nyukyo/{start, speedchange}` の艦娘全快＋バケツ・燃鋼減算

### Phase 4: 基地航空隊の即時反映
- [ ] `api_req_air_corps/{change_name, set_action, set_plane, supply, expand_base, cond_recovery}`
- [ ] `api_port/air_corps_cond_recovery_with_timer`

### Phase 5: 任務・遠征・アイテム使用の即時反映
- [ ] `api_req_quest/clearitemget` の資材・アイテム報酬反映
- [ ] `api_req_mission/result` の獲得資材・アイテム反映
- [ ] `api_req_member/{itemuse, itemuse_cond, payitemuse, get_event_selected_reward}`

---

## 6. 本計画の対象外（FUSOU-APP に表示 UI がない No-Op 46 エンドポイント）

以下は FUSOU-APP の UI で表示していない領域のため、将来専用 UI を追加するまで対象外とする。

- **DMM / 設定 / ランキング / ユーザー情報**: `api_dmm_payment/paycheck`, `api_start2/get_option_setting`, `api_req_ranking/ranking`, `api_req_member/{set_flagship_position, set_friendly_request, set_option_setting, set_oss_condition, updatecomment, get_incentive, get_practice_enemyinfo}`
- **家具 / BGM**: `api_get_member/furniture`, `api_req_furniture/{change, music_list, music_play, set_portbgm}`
- **プリセット / 図鑑 / 戦績 / 建造ドック一覧**: `api_get_member/{kdock, mission, picture_book, practice, preset_deck, preset_dev_items, preset_slot, record, sortie_conditions, unsetslot}`, `api_req_hensei/{preset_delete, preset_expand, preset_lock, preset_register}`, `api_req_kaisou/{can_preset_slot_select, preset_slot_update_lock}`
- **演習戦闘**: `api_req_practice/{battle, battle_result, change_matching_kind, midnight_battle}`
- **海域その他**: `api_req_map/{select_eventmap_rank, start_air_base}`

---

## 7. 検証計画（各 Phase 実装時）

1. **アダプタ単体テスト (`kc-api-interface-adapter`)**
   - 各エンドポイントごとに `Req` → `Res` の JSON フィクスチャ（`FUSOU-PROXY-DATA` 準拠）を使ったユニットテストを追加し、Store の更新結果（追加・更新・削除・資材計算・異常系 `api_result != 1`）を検証する。
   - すべてのテストで共通 `TEST_LOCK` を取得して並列競合を防止する。
2. **Clippy & ビルド検証**
   - `cargo test --manifest-path packages/kc_api/Cargo.toml -p kc-api-interface-adapter`
   - `cargo clippy --manifest-path packages/kc_api/Cargo.toml --workspace --all-targets -- -D warnings`
   - `cargo clippy --workspace --all-targets --locked -- -D warnings`
3. **実機 E2E 確認**
   - 母港へ戻らずに連続操作（ロック切替 → 装備変更 → 編成変更 → 補給 → 入渠 → 改修 → 基地補給）を行い、FUSOU-APP の各タブ（艦隊・艦娘諸元表・装備諸元表・資材・アイテム・基地航空隊）が即座に最新化されることを確認する。
