use kc_api_interface::interface::{EmitData, Set};
use kc_api_interface::remodel::{
    PENDING_DETAIL_REQ_CAP, RemodelDetail, RemodelSlotList, RemodelSlotListEntry,
    PENDING_DETAIL_REQ,
};
use kc_api_interface::deck_port::DeckPorts;
use kc_api_interface::ship::Ships;
use kc_api_interface::slot_item::{SlotItem, SlotItems};

use kc_api_dto::endpoints::api_req_kousyou::*;

use crate::{register_trait, TraitForConvert};

register_trait!(
    Req,
    (
        createitem,
        createship,
        destroyitem2,
        destroyship,
        getship,
        remodel_slot,
        remodel_slotlist
    )
);
register_trait!(
    Res,
    (
        createitem,
        createship,
        destroyitem2,
        destroyship,
        getship
    )
);

// --- ヘルパー: 秘書艦・曜日コンテキスト取得 ---

fn get_secretary_ship_master_id() -> Option<i64> {
    let deck_ports = DeckPorts::load();
    let first_fleet = deck_ports.deck_ports.get(&1)?;
    let first_ship_instance_id = first_fleet.ship.as_ref()?.first()?;
    let ships = Ships::load();
    let ship = ships.ships.get(first_ship_instance_id)?;
    ship.ship_id
}

fn weekday_jst() -> i64 {
    use chrono::{Datelike, FixedOffset, Utc};
    let jst = FixedOffset::east_opt(9 * 3600).unwrap();
    let now = Utc::now().with_timezone(&jst);
    i64::from(now.weekday().num_days_from_monday())
}

fn req_slot_id_for_epoch(d: &remodel_slotlist::ApiData) -> i64 {
    d.api_req_slot_id.unwrap_or(0)
}

fn req_slot_num_for_epoch(d: &remodel_slotlist::ApiData) -> i64 {
    d.api_req_slot_num.unwrap_or(0)
}

// --- remodel_slotlist: 改修条件一覧 ---

impl TraitForConvert for remodel_slotlist::Res {
    type Output = EmitData;
    fn convert(&self) -> Option<Vec<EmitData>> {
        let Some(secretary) = get_secretary_ship_master_id() else {
            eprintln!("remodel_slotlist: secretary ship not found; skip");
            return Some(vec![]);
        };
        let api_data = self.api_data.as_ref()?;
        let weekday = weekday_jst();
        let entries = api_data
            .iter()
            .map(|d| RemodelSlotListEntry {
                remodel_id: d.api_id,
                remodel_step_id: d.api_id,
                // remodel_slotlist returns base recipes per secretary+weekday (not per-level 1..10 rows;
                // api_id is the recipe ID, not an improvement level). Base entries use remodel_level = 0,
                // while level-specific (0..10) costs are collected via remodel_slotlist_detail.
                remodel_level: Some(0),
                slotitem_master_id: d.api_slot_id,
                sp_type: d.api_sp_type,
                req_fuel: d.api_req_fuel,
                req_bull: d.api_req_bull,
                req_steel: d.api_req_steel,
                req_bauxite: d.api_req_bauxite,
                req_buildkit: d.api_req_buildkit,
                req_remodelkit: d.api_req_remodelkit,
                req_slot_id: req_slot_id_for_epoch(d),
                req_slot_num: req_slot_num_for_epoch(d),
            })
            .collect();
        let data = RemodelSlotList {
            secretary_ship_master_id: secretary,
            weekday_jst: weekday,
            entries,
        };
        Some(vec![EmitData::Set(Set::RemodelSlotList(data))])
    }
}

// --- remodel_slotlist_detail ---

impl TraitForConvert for remodel_slotlist_detail::Req {
    type Output = EmitData;
    fn convert(&self) -> Option<Vec<EmitData>> {
        {
            let mut q = PENDING_DETAIL_REQ.lock().unwrap();
            if q.len() >= PENDING_DETAIL_REQ_CAP {
                eprintln!(
                    "PENDING_DETAIL_REQ overflow (cap={PENDING_DETAIL_REQ_CAP}); dropping oldest entry"
                );
                q.pop_front();
            }
            q.push_back((self.api_slot_id, self.api_id));
        }
        Some(vec![])
    }
}

impl TraitForConvert for remodel_slotlist_detail::Res {
    type Output = EmitData;
    fn convert(&self) -> Option<Vec<EmitData>> {
        let ctx = PENDING_DETAIL_REQ.lock().unwrap().pop_front();
        let Some((slot_instance_id, step_id)) = ctx else {
            eprintln!("remodel_slotlist_detail: Req context not found (spawn race); skip");
            return Some(vec![]);
        };
        // Unlike remodel_slotlist (where api_slot_id is a master ID), api_slot_id in
        // remodel_slotlist_detail is the owned equipment instance ID (verified from live KCS captures).
        // Resolve the master ID and current improvement level from the owned SlotItems cache.
        let slot_items = SlotItems::load();
        let Some(slot_item) = slot_items.slot_items.get(&slot_instance_id) else {
            eprintln!(
                "remodel_slotlist_detail: slot instance id={slot_instance_id} not found in SlotItems; skip"
            );
            return Some(vec![]);
        };
        let remodel_level = slot_item.level.clamp(0, 10);
        let d = self.api_data.as_ref()?;
        let detail = RemodelDetail {
            slotitem_master_id: slot_item.slotitem_id,
            remodel_id: step_id,
            remodel_step_id: step_id,
            remodel_level: Some(remodel_level),
            certain_buildkit: d.api_certain_buildkit,
            certain_remodelkit: d.api_certain_remodelkit,
            req_slot_id: d.api_req_slot_id,
            req_slot_num: d.api_req_slot_num,
            change_flag: d.api_change_flag,
            req_useitem_id: d.api_req_useitem_id,
            req_useitem_id2: d.api_req_useitem_id2,
            req_useitem_num: d.api_req_useitem_num,
            req_useitem_num2: d.api_req_useitem_num2,
        };
        Some(vec![EmitData::Set(Set::RemodelDetail(detail))])
    }
}

// --- remodel_slot: 改修結果の SlotItems キャッシュ反映 ---

impl TraitForConvert for remodel_slot::Res {
    type Output = EmitData;
    fn convert(&self) -> Option<Vec<EmitData>> {
        if self.api_result != 1 {
            return Some(vec![]);
        }
        let api_data = self.api_data.as_ref()?;
        let mut slot_items = SlotItems::load();
        let mut changed = false;

        if let Some(after) = &api_data.api_after_slot {
            slot_items.slot_items.insert(
                after.api_id,
                SlotItem {
                    id: after.api_id,
                    slotitem_id: after.api_slotitem_id,
                    locked: after.api_locked,
                    level: after.api_level,
                    alv: after.api_alv,
                },
            );
            changed = true;
        }

        if let Some(used_ids) = &api_data.api_use_slot_id {
            for id in used_ids {
                if slot_items.slot_items.remove(id).is_some() {
                    changed = true;
                }
            }
        }

        if changed {
            slot_items.restore();
            Some(vec![EmitData::Set(Set::SlotItems(slot_items))])
        } else {
            Some(vec![])
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::sync::Mutex;

    // Serialize tests that mutate process-global SlotItems and PENDING_DETAIL_REQ.
    static TEST_LOCK: Mutex<()> = Mutex::new(());

    fn sample_detail_res() -> remodel_slotlist_detail::Res {
        serde_json::from_str(
            r#"{
                "api_result": 1,
                "api_result_msg": "成功",
                "api_data": {
                    "api_req_buildkit": 20,
                    "api_req_remodelkit": 9,
                    "api_certain_buildkit": 28,
                    "api_certain_remodelkit": 12,
                    "api_req_slot_id": 22,
                    "api_req_slot_num": 3,
                    "api_change_flag": 0
                }
            }"#,
        )
        .expect("sample detail response should deserialize")
    }

    #[test]
    fn remodel_detail_resolves_master_id_and_level_from_slot_items() {
        let _guard = TEST_LOCK.lock().unwrap();
        let mut slot_items_map = HashMap::new();
        slot_items_map.insert(
            27805,
            SlotItem {
                id: 27805,
                slotitem_id: 546,
                locked: 1,
                level: 6,
                alv: None,
            },
        );
        SlotItems {
            slot_items: slot_items_map,
        }
        .restore();

        {
            let mut q = PENDING_DETAIL_REQ.lock().unwrap();
            q.clear();
            q.push_back((27805, 765));
        }

        let res = sample_detail_res();
        let emitted = res.convert().expect("should emit");
        assert_eq!(emitted.len(), 1);
        match &emitted[0] {
            EmitData::Set(Set::RemodelDetail(detail)) => {
                assert_eq!(detail.slotitem_master_id, 546);
                assert_eq!(detail.remodel_id, 765);
                assert_eq!(detail.remodel_step_id, 765);
                assert_eq!(detail.remodel_level, Some(6));
            }
            other => panic!("unexpected emit: {other:?}"),
        }
    }

    #[test]
    fn remodel_detail_skips_when_slot_instance_missing() {
        let _guard = TEST_LOCK.lock().unwrap();
        SlotItems {
            slot_items: HashMap::new(),
        }
        .restore();

        {
            let mut q = PENDING_DETAIL_REQ.lock().unwrap();
            q.clear();
            q.push_back((999_999, 765));
        }

        let res = sample_detail_res();
        let emitted = res.convert().expect("should return empty vec");
        assert!(emitted.is_empty());
    }

    #[test]
    fn remodel_slot_updates_slot_items_for_subsequent_detail() {
        let _guard = TEST_LOCK.lock().unwrap();
        let mut slot_items_map = HashMap::new();
        slot_items_map.insert(
            27805,
            SlotItem {
                id: 27805,
                slotitem_id: 546,
                locked: 1,
                level: 6,
                alv: None,
            },
        );
        slot_items_map.insert(
            30001,
            SlotItem {
                id: 30001,
                slotitem_id: 22,
                locked: 0,
                level: 0,
                alv: None,
            },
        );
        SlotItems {
            slot_items: slot_items_map,
        }
        .restore();

        let remodel_res: remodel_slot::Res = serde_json::from_str(
            r#"{
                "api_result": 1,
                "api_result_msg": "成功",
                "api_data": {
                    "api_remodel_flag": 1,
                    "api_remodel_id": [546, 547],
                    "api_after_material": [1000, 1000, 1000, 1000, 10, 10, 10, 10],
                    "api_voice_ship_id": 182,
                    "api_voice_id": 0,
                    "api_after_slot": {
                        "api_id": 27805,
                        "api_slotitem_id": 547,
                        "api_locked": 1,
                        "api_level": 0,
                        "api_alv": null
                    },
                    "api_use_slot_id": [30001]
                }
            }"#,
        )
        .expect("remodel_slot response should deserialize");

        let remodel_emitted = remodel_res.convert().expect("should emit updated SlotItems");
        assert_eq!(remodel_emitted.len(), 1);
        assert!(matches!(remodel_emitted[0], EmitData::Set(Set::SlotItems(_))));

        let updated_store = SlotItems::load();
        assert!(!updated_store.slot_items.contains_key(&30001));
        assert_eq!(updated_store.slot_items[&27805].slotitem_id, 547);
        assert_eq!(updated_store.slot_items[&27805].level, 0);

        {
            let mut q = PENDING_DETAIL_REQ.lock().unwrap();
            q.clear();
            q.push_back((27805, 766));
        }
        let detail_emitted = sample_detail_res().convert().expect("should emit detail");
        match &detail_emitted[0] {
            EmitData::Set(Set::RemodelDetail(detail)) => {
                assert_eq!(detail.slotitem_master_id, 547);
                assert_eq!(detail.remodel_level, Some(0));
            }
            other => panic!("unexpected emit: {other:?}"),
        }
    }

    #[test]
    fn remodel_slot_ignores_failed_response() {
        let _guard = TEST_LOCK.lock().unwrap();
        let mut slot_items_map = HashMap::new();
        slot_items_map.insert(
            27805,
            SlotItem {
                id: 27805,
                slotitem_id: 546,
                locked: 1,
                level: 6,
                alv: None,
            },
        );
        SlotItems {
            slot_items: slot_items_map,
        }
        .restore();

        let failed_res: remodel_slot::Res = serde_json::from_str(
            r#"{
                "api_result": 201,
                "api_result_msg": "失敗",
                "api_data": {
                    "api_remodel_flag": 0,
                    "api_remodel_id": [546, 546],
                    "api_after_material": [1000, 1000, 1000, 1000, 10, 10, 10, 10],
                    "api_voice_ship_id": 182,
                    "api_voice_id": 0,
                    "api_after_slot": {
                        "api_id": 27805,
                        "api_slotitem_id": 547,
                        "api_locked": 1,
                        "api_level": 0,
                        "api_alv": null
                    },
                    "api_use_slot_id": [27805]
                }
            }"#,
        )
        .expect("failed remodel_slot response should deserialize");

        let emitted = failed_res.convert().expect("should return empty vec");
        assert!(emitted.is_empty());

        let unchanged = SlotItems::load();
        assert_eq!(unchanged.slot_items[&27805].slotitem_id, 546);
        assert_eq!(unchanged.slot_items[&27805].level, 6);
    }
}
