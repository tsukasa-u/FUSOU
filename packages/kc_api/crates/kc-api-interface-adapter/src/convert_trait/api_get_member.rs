use kc_api_interface::air_base::AirBases;
use kc_api_interface::deck_port::{DeckPort, DeckPorts};
use kc_api_interface::interface::{EmitData, Identifier, Set};
use kc_api_interface::mst_ship::MstShips;
use kc_api_interface::n_dock::NDocks;
use kc_api_interface::quest::Quests;
use kc_api_interface::ship_growth::{ShipGrowthEntry, ShipGrowthSnapshot, SlotComposition};
use kc_api_interface::slot_item::SlotItems;
use kc_api_interface::soku_speed_observed::{
    SlotComposition as SokuSpeedSlotComposition, SokuSpeedObservedEntry, SokuSpeedObservedSnapshot,
};

use kc_api_dto::endpoints::api_get_member::*;
use kc_api_interface::use_items::{PayItems, UseItems};

use crate::{register_trait, InterfaceWrapper, TraitForConvert};

fn build_slot_composition(slot_id: i64, slot_items: &SlotItems) -> Option<SlotComposition> {
    if slot_id <= 0 {
        return None;
    }
    slot_items
        .slot_items
        .get(&slot_id)
        .map(|si| SlotComposition {
            slotitem_id: si.slotitem_id,
            locked: si.locked != 0,
            level: si.level,
            alv: si.alv.unwrap_or(0),
        })
}

fn build_slot_composition_vec(slot_ids: &[i64], slot_items: &SlotItems) -> Vec<SlotComposition> {
    slot_ids
        .iter()
        .filter_map(|&slot_id| build_slot_composition(slot_id, slot_items))
        .collect()
}

fn build_soku_speed_slot(slot_id: i64, slot_items: &SlotItems) -> Option<SokuSpeedSlotComposition> {
    if slot_id <= 0 {
        return None;
    }
    slot_items
        .slot_items
        .get(&slot_id)
        .map(|si| SokuSpeedSlotComposition {
            slotitem_id: si.slotitem_id,
            locked: si.locked != 0,
            level: si.level,
            alv: si.alv.unwrap_or(0),
        })
}

fn build_soku_speed_slot_vec(
    slot_ids: &[i64],
    slot_items: &SlotItems,
) -> Vec<SokuSpeedSlotComposition> {
    slot_ids
        .iter()
        .filter_map(|&slot_id| build_soku_speed_slot(slot_id, slot_items))
        .collect()
}

/// Returns false if any non-empty slot ID (> 0) is absent from the SlotItems cache.
/// Emitting an observation with a partial slot list would create misleading synergy data.
fn all_slots_resolvable(slot_ids: &[i64], slot_items: &SlotItems) -> bool {
    slot_ids
        .iter()
        .all(|&id| id <= 0 || slot_items.slot_items.contains_key(&id))
}

fn exslot_resolvable(slot_id: i64, slot_items: &SlotItems) -> bool {
    slot_id <= 0 || slot_items.slot_items.contains_key(&slot_id)
}

register_trait!(
    Req,
    (
        basic,
        chart_additional_info,
        deck,
        furniture,
        kdock,
        material,
        mapinfo,
        mission,
        ndock,
        payitem,
        picture_book,
        practice,
        preset_deck,
        preset_slot,
preset_dev_items,
        record,
        require_info,
        ship_deck,
        ship2,
        ship3,
        slot_item,
        sortie_conditions,
        unsetslot,
        useitem
    )
);

register_trait!(
    Res,
    (
        basic,
        furniture,
        kdock,
        material,
        mission,
        picture_book,
        practice,
        preset_deck,
        preset_slot,
        preset_dev_items,
        record,
        ship_deck,
        sortie_conditions,
        unsetslot
    )
);

impl TraitForConvert for ndock::Res {
    type Output = EmitData;
    fn convert(&self) -> Option<Vec<EmitData>> {
        let api_data = self.api_data.as_ref()?;
        let ndocks = InterfaceWrapper::<NDocks>::from(api_data.clone()).unwrap();
        Some(vec![EmitData::Set(Set::NDocks(ndocks))])
    }
}

impl TraitForConvert for deck::Res {
    type Output = EmitData;
    fn convert(&self) -> Option<Vec<EmitData>> {
        let api_data = self.api_data.as_ref()?;
        let mut deck_ports = DeckPorts::load();
        for deck_data in api_data {
            let existing_chart = deck_ports
                .deck_ports
                .get(&deck_data.api_id)
                .map(|d| (d.chart_seiku_value, d.chart_tp_value));
            let mut converted = InterfaceWrapper::<DeckPort>::from(deck_data.clone()).unwrap();
            if let Some((seiku, tp)) = existing_chart {
                converted.chart_seiku_value = seiku;
                converted.chart_tp_value = tp;
            }
            deck_ports.deck_ports.insert(deck_data.api_id, converted);
        }
        if deck_ports.combined_flag.is_some_and(|flag| flag > 0) {
            let ships_1 = api_data
                .iter()
                .find(|d| d.api_id == 1)
                .map(|d| d.api_ship.clone());
            let ships_2 = api_data
                .iter()
                .find(|d| d.api_id == 2)
                .map(|d| d.api_ship.clone());
            if let (Some(s1), Some(s2)) = (ships_1, ships_2) {
                if let Some(deck_port) = deck_ports.deck_ports.get_mut(&1) {
                    deck_port.ship = Some([s1, s2].concat());
                }
            }
        }
        Some(vec![EmitData::Set(Set::DeckPorts(deck_ports))])
    }
}

impl TraitForConvert for mapinfo::Res {
    type Output = EmitData;
    fn convert(&self) -> Option<Vec<EmitData>> {
        let api_data = self.api_data.as_ref()?;
        let air_bases =
            InterfaceWrapper::<AirBases>::from(api_data.api_air_base.clone()).unwrap();

        Some(vec![EmitData::Set(Set::AirBases(air_bases))])
    }
}

impl TraitForConvert for useitem::Res {
    type Output = EmitData;
    fn convert(&self) -> Option<Vec<EmitData>> {
        let api_data = self.api_data.as_ref()?;
        let use_items = InterfaceWrapper::<UseItems>::from(api_data.clone()).unwrap();
        Some(vec![EmitData::Set(Set::UseItems(use_items))])
    }
}

impl TraitForConvert for payitem::Res {
    type Output = EmitData;
    fn convert(&self) -> Option<Vec<EmitData>> {
        let api_data = self.api_data.as_ref()?;
        let pay_items = InterfaceWrapper::<PayItems>::from(api_data.clone()).unwrap();
        Some(vec![EmitData::Set(Set::PayItems(pay_items))])
    }
}

impl TraitForConvert for require_info::Res {
    type Output = EmitData;
    fn convert(&self) -> Option<Vec<EmitData>> {
        let api_data = self.api_data.as_ref()?;
        let slot_item =
            InterfaceWrapper::<SlotItems>::from(api_data.api_slot_item.clone()).unwrap();
        let use_item =
            InterfaceWrapper::<UseItems>::from(api_data.api_useitem.clone()).unwrap();

        Some(vec![
            EmitData::Set(Set::SlotItems(slot_item)),
            EmitData::Set(Set::UseItems(use_item)),
            EmitData::Identifier(Identifier::RequireInfo(())),
        ])
    }
}

impl TraitForConvert for chart_additional_info::Res {
    type Output = EmitData;
    fn convert(&self) -> Option<Vec<EmitData>> {
        let api_data = self.api_data.as_ref()?;
        let mut deck_ports = DeckPorts::load();
        for (idx, deck_param) in api_data.api_deck_param.iter().enumerate() {
            let deck_id = (idx as i64) + 1;
            if let Some(deck_port) = deck_ports.deck_ports.get_mut(&deck_id) {
                deck_port.chart_seiku_value = Some(deck_param.api_seiku_value);
                deck_port.chart_tp_value = Some(deck_param.api_tp_value);
            }
        }

        Some(vec![EmitData::Set(Set::DeckPorts(deck_ports))])
    }
}

impl TraitForConvert for slot_item::Res {
    type Output = EmitData;
    fn convert(&self) -> Option<Vec<EmitData>> {
        let api_data = self.api_data.as_ref()?;
        let slot_item = InterfaceWrapper::<SlotItems>::from(api_data.clone()).unwrap();

        Some(vec![EmitData::Set(Set::SlotItems(slot_item))])
    }
}

impl TraitForConvert for questlist::Res {
    type Output = EmitData;

    fn convert(&self) -> Option<Vec<EmitData>> {
        let api_data = self.api_data.as_ref()?;
        let quests = InterfaceWrapper::<Quests>::from(api_data.clone()).unwrap();
        Some(vec![EmitData::Set(Set::Quests(quests))])
    }
}

impl TraitForConvert for questlist::Req {
    type Output = EmitData;

    fn convert(&self) -> Option<Vec<EmitData>> {
        kc_api_interface::quest::Quests::set_current_page(self.api_tab_id);
        None
    }
}

impl TraitForConvert for ship2::Res {
    type Output = EmitData;

    fn convert(&self) -> Option<Vec<EmitData>> {
        let api_data = self.api_data.as_ref()?;
        let slot_items = SlotItems::load();
        let entries = api_data
            .iter()
            .filter_map(|s| {
                let kaihi_observed = s.api_kaihi.first().copied().unwrap_or(0);
                let taisen_observed = s.api_taisen.first().copied().unwrap_or(0);
                let sakuteki_observed = s.api_sakuteki.first().copied().unwrap_or(0);
                let lucky_observed = s.api_lucky.first().copied().unwrap_or(0);

                Some(ShipGrowthEntry {
                    master_id: s.api_ship_id,
                    lv: s.api_lv,
                    exp_current: s.api_exp.first().copied().unwrap_or(0),
                    exp_to_next: s.api_exp.get(1).copied(),
                    kyouka: s.api_kyouka.clone(),
                    sp_effect_items_json: s.api_sp_effect_items.as_ref().and_then(|items| serde_json::to_string(items).ok()),
                    kaihi_observed,
                    taisen_observed,
                    sakuteki_observed,
                    lucky_observed,
                    // Do not normalize on client: server-side normalization handles game-update drift.
                    kaihi_naked: kaihi_observed,
                    taisen_naked: taisen_observed,
                    sakuteki_naked: sakuteki_observed,
                    lucky_naked: lucky_observed,
                    kaihi_max: s.api_kaihi.get(1).copied().unwrap_or(0),
                    taisen_max: s.api_taisen.get(1).copied().unwrap_or(0),
                    sakuteki_max: s.api_sakuteki.get(1).copied().unwrap_or(0),
                    slots: build_slot_composition_vec(&s.api_slot, &slot_items),
                    exslot: build_slot_composition(s.api_slot_ex, &slot_items),
                })
            })
            .collect::<Vec<_>>();

        let mst_ships = MstShips::load();
        let soku_speed_entries = api_data
            .iter()
            .filter_map(|s| {
                // Skip entries with invalid game speed values (only 5/10/15/20 are valid).
                if !matches!(s.api_soku, 5 | 10 | 15 | 20) {
                    return None;
                }
                let master_soku = mst_ships
                    .mst_ships
                    .get(&(s.api_ship_id as i32))
                    .map(|m| m.soku);
                // Skip entries where master speed is unknown (MstShips not yet loaded),
                // where master speed is an invalid value (not a recognised game speed),
                // or where observed speed is not strictly greater than master speed
                // (covers both no-synergy and the impossible speed-decrease case).
                if master_soku
                    .is_none_or(|ms| !matches!(ms, 5 | 10 | 15 | 20) || ms >= s.api_soku as i32)
                {
                    return None;
                }
                // Skip entries where any equipped slot is absent from the SlotItems cache.
                // A partial slot list would create misleading synergy observations.
                if !all_slots_resolvable(&s.api_slot, &slot_items)
                    || !exslot_resolvable(s.api_slot_ex, &slot_items)
                {
                    return None;
                }
                Some(SokuSpeedObservedEntry {
                    master_id: s.api_ship_id,
                    lv: s.api_lv,
                    soku_observed: s.api_soku,
                    slots: build_soku_speed_slot_vec(&s.api_slot, &slot_items),
                    exslot: build_soku_speed_slot(s.api_slot_ex, &slot_items),
                })
            })
            .collect::<Vec<_>>();

        let mut emit_data = vec![EmitData::Set(Set::ShipGrowthSnapshot(ShipGrowthSnapshot {
            entries,
        }))];
        if !soku_speed_entries.is_empty() {
            emit_data.push(EmitData::Set(Set::SokuSpeedObservedSnapshot(
                SokuSpeedObservedSnapshot {
                    entries: soku_speed_entries,
                },
            )));
        }
        Some(emit_data)
    }
}

impl TraitForConvert for ship3::Res {
    type Output = EmitData;

    fn convert(&self) -> Option<Vec<EmitData>> {
        let api_data = self.api_data.as_ref()?;
        let slot_items = SlotItems::load();
        let entries = api_data
            .api_ship_data
            .iter()
            .filter_map(|s| {
                let kaihi_observed = s.api_kaihi.first().copied().unwrap_or(0);
                let taisen_observed = s.api_taisen.first().copied().unwrap_or(0);
                let sakuteki_observed = s.api_sakuteki.first().copied().unwrap_or(0);
                let lucky_observed = s.api_lucky.first().copied().unwrap_or(0);

                Some(ShipGrowthEntry {
                    master_id: s.api_ship_id,
                    lv: s.api_lv,
                    exp_current: s.api_exp.first().copied().unwrap_or(0),
                    exp_to_next: s.api_exp.get(1).copied(),
                    kyouka: s.api_kyouka.clone(),
                    sp_effect_items_json: s
                        .api_sp_effect_items
                        .as_ref()
                        .and_then(|items| serde_json::to_string(items).ok()),
                    kaihi_observed,
                    taisen_observed,
                    sakuteki_observed,
                    lucky_observed,
                    // Do not normalize on client: server-side normalization handles game-update drift.
                    kaihi_naked: kaihi_observed,
                    taisen_naked: taisen_observed,
                    sakuteki_naked: sakuteki_observed,
                    lucky_naked: lucky_observed,
                    kaihi_max: s.api_kaihi.get(1).copied().unwrap_or(0),
                    taisen_max: s.api_taisen.get(1).copied().unwrap_or(0),
                    sakuteki_max: s.api_sakuteki.get(1).copied().unwrap_or(0),
                    slots: build_slot_composition_vec(&s.api_slot, &slot_items),
                    exslot: build_slot_composition(s.api_slot_ex, &slot_items),
                })
            })
            .collect::<Vec<_>>();

        let mst_ships = MstShips::load();
        let soku_speed_entries_3 = api_data
            .api_ship_data
            .iter()
            .filter_map(|s| {
                // Skip entries with invalid game speed values (only 5/10/15/20 are valid).
                if !matches!(s.api_soku, 5 | 10 | 15 | 20) {
                    return None;
                }
                let master_soku = mst_ships
                    .mst_ships
                    .get(&(s.api_ship_id as i32))
                    .map(|m| m.soku);
                // Skip entries where master speed is unknown (MstShips not yet loaded),
                // where master speed is an invalid value (not a recognised game speed),
                // or where observed speed is not strictly greater than master speed
                // (covers both no-synergy and the impossible speed-decrease case).
                if master_soku
                    .is_none_or(|ms| !matches!(ms, 5 | 10 | 15 | 20) || ms >= s.api_soku as i32)
                {
                    return None;
                }
                // Skip entries where any equipped slot is absent from the SlotItems cache.
                // A partial slot list would create misleading synergy observations.
                if !all_slots_resolvable(&s.api_slot, &slot_items)
                    || !exslot_resolvable(s.api_slot_ex, &slot_items)
                {
                    return None;
                }
                Some(SokuSpeedObservedEntry {
                    master_id: s.api_ship_id,
                    lv: s.api_lv,
                    soku_observed: s.api_soku,
                    slots: build_soku_speed_slot_vec(&s.api_slot, &slot_items),
                    exslot: build_soku_speed_slot(s.api_slot_ex, &slot_items),
                })
            })
            .collect::<Vec<_>>();

        let mut emit_data = vec![EmitData::Set(Set::ShipGrowthSnapshot(ShipGrowthSnapshot {
            entries,
        }))];
        if !soku_speed_entries_3.is_empty() {
            emit_data.push(EmitData::Set(Set::SokuSpeedObservedSnapshot(
                SokuSpeedObservedSnapshot {
                    entries: soku_speed_entries_3,
                },
            )));
        }
        Some(emit_data)
    }
}
