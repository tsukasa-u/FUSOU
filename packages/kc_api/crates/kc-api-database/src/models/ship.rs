use apache_avro::AvroSchema;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::models::env_info::EnvInfoId;
use crate::models::slotitem::EnemySlotItem;
use crate::models::slotitem::EnemySlotItemId;
use crate::models::slotitem::FriendSlotItem;
use crate::models::slotitem::FriendSlotItemId;
use crate::models::slotitem::OwnSlotItem;
use crate::models::slotitem::OwnSlotItemId;
use crate::models::unpack_interface;
use crate::table::PortTable;

use kc_api_interface::ship::Ships;
use kc_api_interface::slot_item::SlotItems;

use register_trait::{FieldSizeChecker, TraitForDecode, TraitForEncode};

pub type OwnShipId = Uuid;
pub type EnemyShipId = Uuid;
pub type FriendShipId = Uuid;

fn opt_stat_at<T: Copy>(values: Option<&[T]>, idx: usize) -> Option<T> {
    values.and_then(|v| v.get(idx).copied())
}

#[cfg(schema_since = "0.5.0")]
fn opt_stat_i32(values: Option<&[i64]>, idx: usize) -> Option<i32> {
    opt_stat_at(values, idx).map(|v| v as i32)
}

#[derive(
    Debug,
    Clone,
    Deserialize,
    Serialize,
    AvroSchema,
    TraitForEncode,
    TraitForDecode,
    FieldSizeChecker,
)]
pub struct OwnShip {
    pub env_uuid: EnvInfoId,
    pub uuid: OwnShipId,
    pub index: i32,
    pub ship_id: Option<i32>,
    pub lv: Option<i32>,                // レベル
    pub nowhp: Option<i32>,             // 現在HP
    pub maxhp: Option<i32>,             // 最大HP
    pub soku: Option<i32>,              // 速力
    pub leng: Option<i32>,              // 射程
    pub slot: Option<OwnSlotItemId>,    // 装備
    pub onsolot: Option<Vec<i32>>,      // 艦載機搭載数
    pub slot_ex: Option<OwnSlotItemId>, // 補強増設
    pub fuel: Option<i32>,              // 燃料
    pub bull: Option<i32>,              // 弾薬
    #[cfg(schema_until = "0.7.0")]
    pub cond: Option<i32>,              // 疲労度（生値、v0.7.0以降は画面表示6段階の cond_state のみ保持）
    #[cfg(schema_since = "0.5.0")]
    pub cond_state: Option<i32>,        // 0:red,1:orange,2:normal,3:kiralow,4:kiramid,5:kirahigh
    #[cfg(schema_until = "0.5.0")]
    pub karyoku: Option<Vec<i32>>,      // 火力
    #[cfg(schema_since = "0.5.0")]
    pub karyoku: Option<i32>,           // 火力
    #[cfg(schema_until = "0.5.0")]
    pub raisou: Option<Vec<i32>>,       // 雷装
    #[cfg(schema_since = "0.5.0")]
    pub raisou: Option<i32>,            // 雷装
    #[cfg(schema_until = "0.5.0")]
    pub taiku: Option<Vec<i32>>,        // 対空
    #[cfg(schema_since = "0.5.0")]
    pub taiku: Option<i32>,             // 対空
    #[cfg(schema_until = "0.5.0")]
    pub soukou: Option<Vec<i32>>,       // 装甲
    #[cfg(schema_since = "0.5.0")]
    pub soukou: Option<i32>,            // 装甲
    #[cfg(schema_until = "0.5.0")]
    pub kaihi: Option<Vec<i32>>,        // 回避
    #[cfg(schema_since = "0.5.0")]
    pub kaihi: Option<i32>,             // 回避
    #[cfg(schema_until = "0.5.0")]
    pub taisen: Option<Vec<i32>>,       // 対潜
    #[cfg(schema_since = "0.5.0")]
    pub taisen: Option<i32>,            // 対潜
    #[cfg(schema_until = "0.5.0")]
    pub sakuteki: Option<Vec<i32>>,     // 索敵
    #[cfg(schema_since = "0.5.0")]
    pub sakuteki: Option<i32>,          // 索敵
    #[cfg(schema_until = "0.5.0")]
    pub lucky: Option<Vec<i32>>,        // 運
    #[cfg(schema_since = "0.5.0")]
    pub lucky: Option<i32>,             // 運
    pub sally_area: Option<i32>,
    #[cfg(schema_since = "0.6.0")]
    pub sortie_tag_id: Option<i32>,
    pub sp_effect_items: Option<Vec<i32>>,
}

impl OwnShip {
    pub fn new_ret_option(
        ts: uuid::Timestamp,
        uuid: Uuid,
        data: i64,
        table: &mut PortTable,
        env_uuid: EnvInfoId,
        index: usize,
        cashe: bool,
    ) -> Option<()> {
        let ships = if cashe {
            Ships::load_cashe()
        } else {
            Ships::load()
        };
        let Some(ship) = ships.ships.get(&data) else {
            if data == -1 {
                tracing::debug!("OwnShip::new: empty slot for id {data}");
            } else {
                tracing::warn!("OwnShip::new: ship not found for id {data}");
            }
            return None;
        };

        unpack_interface!(ship => kc_api_interface::ship::Ship {
            use: [
                ship_id,
                lv,
                nowhp,
                maxhp,
                soku,
                leng,
                slot,
                onslot,
                slot_ex,
                fuel,
                bull,
                #[cfg(schema_until = "0.7.0")]
                cond,
                #[cfg(schema_since = "0.5.0")]
                cond_state,
                karyoku,
                raisou,
                taiku,
                soukou,
                kaihi,
                taisen,
                sakuteki,
                lucky,
                sally_area,
                #[cfg(schema_since = "0.6.0")]
                sortie_tag_id,
                sp_effect_items,
            ],
            ignore: [
                id,      // per-account ship instance ID (excluded to avoid player tracking)
                exp,     // experience values are tracked via ShipGrowthSnapshot, not battle logs
                slotnum, // derivable from mst_ship.slot_num
                locked,  // UI lock state, no combat effect
                #[cfg(schema_since = "0.7.0")]
                cond,    // hidden raw integer cond masked in v0.7.0; screen-visible `cond_state` (0..=5) is persisted instead
                #[cfg(schema_until = "0.5.0")]
                cond_state,
                #[cfg(schema_until = "0.6.0")]
                sortie_tag_id,
            ],
        });

        let slot_item = SlotItems::load();
        let new_slot = Uuid::new_v7(ts);
        let mut has_slot = false;
        if let Some(slot) = slot {
            for (slot_index, slot_id) in slot.iter().enumerate() {
                let Some(item) = slot_item.slot_items.get(slot_id) else {
                    if *slot_id <= 0 {
                        tracing::debug!("OwnShip::new: empty slot_item for id {slot_id}");
                    } else {
                        tracing::warn!("OwnShip::new: slot_item not found for id {slot_id}");
                    }
                    continue;
                };
                if OwnSlotItem::new_ret_option(ts, new_slot, item, table, env_uuid, slot_index)
                    .is_some()
                {
                    has_slot = true;
                }
            }
        }
        let new_slot_wrap = has_slot.then_some(new_slot);

        let new_ex_slot = Uuid::new_v7(ts);
        let new_ex_slot_result = slot_ex.and_then(|slot_ex_id| {
            let Some(item) = slot_item.slot_items.get(&slot_ex_id) else {
                if slot_ex_id <= 0 {
                    tracing::debug!("OwnShip::new: empty slot_item for ex id {slot_ex_id}");
                } else {
                    tracing::warn!("OwnShip::new: slot_item not found for ex id {slot_ex_id}");
                }
                return None;
            };
            OwnSlotItem::new_ret_option(ts, new_ex_slot, item, table, env_uuid, 0)
        });
        let new_ex_slot_wrap = new_ex_slot_result.map(|()| new_ex_slot);

        let new_data = Self {
            env_uuid,
            uuid,
            index: index as i32,
            ship_id: ship_id.map(|value| value as i32),
            lv: lv.map(|value| value as i32),
            nowhp: nowhp.map(|value| value as i32),
            maxhp: maxhp.map(|value| value as i32),
            soku: soku.map(|value| value as i32),
            leng: leng.map(|value| value as i32),
            slot: new_slot_wrap,
            onsolot: onslot
                .as_deref()
                .map(|values| values.iter().map(|&value| value as i32).collect()),
            slot_ex: new_ex_slot_wrap,
            fuel: fuel.map(|value| value as i32),
            bull: bull.map(|value| value as i32),
            #[cfg(schema_until = "0.7.0")]
            cond: cond.map(|value| value as i32),
            #[cfg(schema_since = "0.5.0")]
            cond_state: cond_state.map(|value| value as i32),
            #[cfg(schema_until = "0.5.0")]
            karyoku: karyoku
                .as_deref()
                .map(|values| values.iter().map(|&value| value as i32).collect()),
            #[cfg(schema_since = "0.5.0")]
            karyoku: opt_stat_i32(karyoku.as_deref(), 0),
            #[cfg(schema_until = "0.5.0")]
            raisou: raisou
                .as_deref()
                .map(|values| values.iter().map(|&value| value as i32).collect()),
            #[cfg(schema_since = "0.5.0")]
            raisou: opt_stat_i32(raisou.as_deref(), 0),
            #[cfg(schema_until = "0.5.0")]
            taiku: taiku
                .as_deref()
                .map(|values| values.iter().map(|&value| value as i32).collect()),
            #[cfg(schema_since = "0.5.0")]
            taiku: opt_stat_i32(taiku.as_deref(), 0),
            #[cfg(schema_until = "0.5.0")]
            soukou: soukou
                .as_deref()
                .map(|values| values.iter().map(|&value| value as i32).collect()),
            #[cfg(schema_since = "0.5.0")]
            soukou: opt_stat_i32(soukou.as_deref(), 0),
            #[cfg(schema_until = "0.5.0")]
            kaihi: kaihi
                .as_deref()
                .map(|values| values.iter().map(|&value| value as i32).collect()),
            #[cfg(schema_since = "0.5.0")]
            kaihi: opt_stat_i32(kaihi.as_deref(), 0),
            #[cfg(schema_until = "0.5.0")]
            taisen: taisen
                .as_deref()
                .map(|values| values.iter().map(|&value| value as i32).collect()),
            #[cfg(schema_since = "0.5.0")]
            taisen: opt_stat_i32(taisen.as_deref(), 0),
            #[cfg(schema_until = "0.5.0")]
            sakuteki: sakuteki
                .as_deref()
                .map(|values| values.iter().map(|&value| value as i32).collect()),
            #[cfg(schema_since = "0.5.0")]
            sakuteki: opt_stat_i32(sakuteki.as_deref(), 0),
            #[cfg(schema_until = "0.5.0")]
            lucky: lucky
                .as_deref()
                .map(|values| values.iter().map(|&value| value as i32).collect()),
            #[cfg(schema_since = "0.5.0")]
            lucky: opt_stat_i32(lucky.as_deref(), 0),
            sally_area: sally_area.map(|value| value as i32),
            #[cfg(schema_since = "0.6.0")]
            sortie_tag_id: sortie_tag_id.map(|value| value as i32),
            sp_effect_items: sp_effect_items
                .as_ref()
                .map(|item| item.items.keys().map(|&key| key as i32).collect()),
        };
        table.own_ship.push(new_data);

        Some(())
    }
}

#[derive(
    Debug,
    Clone,
    Deserialize,
    Serialize,
    AvroSchema,
    TraitForEncode,
    TraitForDecode,
    FieldSizeChecker,
)]
pub struct EnemyShip {
    pub env_uuid: EnvInfoId,
    pub uuid: EnemyShipId,
    pub index: i32,
    pub mst_ship_id: i32,
    pub lv: Option<i32>,               // レベル
    pub nowhp: Option<i32>,            // 現在HP
    pub maxhp: Option<i32>,            // 最大HP
    pub slot: Option<EnemySlotItemId>, // 装備
    pub karyoku: Option<i32>,          // 火力
    pub raisou: Option<i32>,           // 雷装
    pub taiku: Option<i32>,            // 対空
    pub soukou: Option<i32>,           // 装甲
}

pub type EnemyShipProps = (
    Option<i32>,      // レベル
    Option<i32>,      // 現在HP
    Option<i32>,      // 最大HP
    Option<Vec<i32>>, // 装備
    Option<Vec<i32>>, // 火力 雷装 対空 装甲
    i32,              // mst_id
);
impl EnemyShip {
    #[allow(clippy::unnecessary_wraps)]
    pub fn new_ret_option(
        ts: uuid::Timestamp,
        uuid: Uuid,
        data: EnemyShipProps,
        table: &mut PortTable,
        env_uuid: EnvInfoId,
        index: usize,
    ) -> Option<()> {
        let (lv, nowhp, maxhp, slot_values, param_values, mst_ship_id) = data;

        let new_slot: Uuid = Uuid::new_v7(ts);
        let mut has_slot = false;
        if let Some(slot) = slot_values {
            for (slot_id_index, slot_id) in slot.into_iter().enumerate() {
                if EnemySlotItem::new_ret_option(ts, new_slot, slot_id, table, env_uuid, slot_id_index)
                    .is_some()
                {
                    has_slot = true;
                }
            }
        }
        let new_slot_wrap = has_slot.then_some(new_slot);

        let new_data = Self {
            env_uuid,
            uuid,
            index: index as i32,
            lv,
            nowhp,
            maxhp,
            slot: new_slot_wrap,
            karyoku: opt_stat_at(param_values.as_deref(), 0),
            raisou: opt_stat_at(param_values.as_deref(), 1),
            taiku: opt_stat_at(param_values.as_deref(), 2),
            soukou: opt_stat_at(param_values.as_deref(), 3),
            mst_ship_id,
        };
        table.enemy_ship.push(new_data);

        Some(())
    }
}

pub type FriendShipProps = (
    Option<i32>,      // レベル
    Option<i32>,      // 現在HP
    Option<i32>,      // 最大HP
    Option<Vec<i32>>, // 装備
    Option<i32>,      // 補強増設
    Option<Vec<i32>>, // 火力 雷装 対空 装甲
    i32,              // mst_id
);
#[derive(
    Debug,
    Clone,
    Deserialize,
    Serialize,
    AvroSchema,
    TraitForEncode,
    TraitForDecode,
    FieldSizeChecker,
)]
pub struct FriendShip {
    pub env_uuid: EnvInfoId,
    pub uuid: FriendShipId,
    pub index: i32,
    pub mst_ship_id: i32,
    pub lv: Option<i32>,                // レベル
    pub nowhp: Option<i32>,             // 現在HP
    pub maxhp: Option<i32>,             // 最大HP
    pub slot: Option<FriendSlotItemId>, // 装備
    #[cfg(schema_until = "0.7.0")]
    pub slotnum: Option<i32>,           // 補強増設（画面非表示のため v0.7.0 で削除）
    pub karyoku: Option<i32>,           // 火力
    pub raisou: Option<i32>,            // 雷装
    pub taiku: Option<i32>,             // 対空
    pub soukou: Option<i32>,            // 装甲
}

impl FriendShip {
    #[allow(clippy::unnecessary_wraps)]
    pub fn new_ret_option(
        ts: uuid::Timestamp,
        uuid: Uuid,
        data: FriendShipProps,
        table: &mut PortTable,
        env_uuid: EnvInfoId,
        index: usize,
    ) -> Option<()> {
        let new_slot = Uuid::new_v7(ts);
        let (lv, nowhp, maxhp, slot_values, _slotnum, param_values, mst_ship_id) = data;

        let mut has_slot = false;
        if let Some(slot) = slot_values {
            for (slot_id_index, slot_id) in slot.into_iter().enumerate() {
                if FriendSlotItem::new_ret_option(
                    ts,
                    new_slot,
                    slot_id,
                    table,
                    env_uuid,
                    slot_id_index,
                )
                .is_some()
                {
                    has_slot = true;
                }
            }
        }
        let new_slot_wrap = has_slot.then_some(new_slot);

        let new_data = Self {
            env_uuid,
            uuid,
            index: index as i32,
            lv,
            nowhp,
            maxhp,
            slot: new_slot_wrap,
            #[cfg(schema_until = "0.7.0")]
            slotnum: _slotnum,
            karyoku: opt_stat_at(param_values.as_deref(), 0),
            raisou: opt_stat_at(param_values.as_deref(), 1),
            taiku: opt_stat_at(param_values.as_deref(), 2),
            soukou: opt_stat_at(param_values.as_deref(), 3),
            mst_ship_id,
        };
        table.friend_ship.push(new_data);

        Some(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opt_stat_at_handles_none_empty_and_short_vectors_without_panic() {
        assert_eq!(opt_stat_at::<i32>(None, 0), None);
        assert_eq!(opt_stat_at::<i32>(Some(&[]), 0), None);
        assert_eq!(opt_stat_at(Some(&[42]), 0), Some(42));
        assert_eq!(opt_stat_at(Some(&[42]), 1), None);
        assert_eq!(opt_stat_at(Some(&[10, 20, 30]), 2), Some(30));
        assert_eq!(opt_stat_at(Some(&[10, 20, 30]), 3), None);
    }

    #[test]
    fn enemy_ship_short_param_values_do_not_panic() {
        let uuid = Uuid::new_v4();
        let env_uuid = Uuid::new_v4();
        let ts = uuid::Timestamp::from_unix(uuid::NoContext, 1_700_000_000, 0);
        let mut table = PortTable::default();

        let res = EnemyShip::new_ret_option(
            ts,
            uuid,
            (Some(1), Some(10), Some(10), None, Some(vec![99]), 1501),
            &mut table,
            env_uuid,
            0,
        );
        assert_eq!(res, Some(()));
        assert_eq!(table.enemy_ship.len(), 1);
        assert_eq!(table.enemy_ship[0].karyoku, Some(99));
        assert_eq!(table.enemy_ship[0].raisou, None);
        assert_eq!(table.enemy_ship[0].taiku, None);
        assert_eq!(table.enemy_ship[0].soukou, None);

        let empty_res = EnemyShip::new_ret_option(
            ts,
            uuid,
            (Some(1), Some(10), Some(10), None, Some(vec![]), 1502),
            &mut table,
            env_uuid,
            1,
        );
        assert_eq!(empty_res, Some(()));
        assert_eq!(table.enemy_ship[1].karyoku, None);
    }
}
