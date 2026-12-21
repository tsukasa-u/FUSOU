use std::vec;

use chrono::Local;

use crate::InterfaceWrapper;
use kc_api_dto::endpoints as kcapi_main;

use super::battle::{
    apply_sprite_metrics, calc_dmg, calc_escape_idx, parse_landing_hp,
    resolve_combat_ration_indices, unwrap_into, wrap_hps,
};
use kc_api_interface::battle::{BattleResult, BattleType};
use kc_api_interface::battle::{
    AirBaseAirAttacks, AirBaseAssult, Battle, CarrierBaseAssault, ClosingRaigeki,
    FriendlyForceAttack, Hougeki, MidnightHougeki, OpeningAirAttack, OpeningRaigeki, OpeningTaisen,
    SupportAttack, NightSupportAttack,
};
use kc_api_interface::cells::KCS_CELLS_INDEX;

fn combine_padded_6<T: Clone>(mut base: Vec<T>, extra: Vec<T>, pad: T) -> Vec<T> {
    // In main.js BattleCommonModel (deobfuscated.js L212669-212699, L212871),
    // combined escort ships always occupy fixed slots 6..12 regardless of main-fleet size.
    if base.len() < 6 {
        base.resize(6, pad);
    }
    base.extend(extra);
    base
}

fn merge_optional_vec_padded_6<T: Clone>(
    base: Vec<T>,
    extra: Option<Vec<T>>,
    pad: T,
) -> Vec<T> {
    match extra {
        Some(extra) => combine_padded_6(base, extra, pad),
        None => base,
    }
}

/// Masks `api_formation[2]` (engagement) to `-1` for phases where `main.js`
/// never runs `PhaseFormation` (`sp_midnight`, `ld_airbattle`).
fn mask_formation_engagement(mut formation: Vec<i64>) -> Vec<i64> {
    if let Some(eng) = formation.get_mut(2) {
        *eng = -1;
    }
    formation
}

impl From<kcapi_main::api_req_combined_battle::battleresult::ApiData> for InterfaceWrapper<BattleResult> {
    fn from(battle_result: kcapi_main::api_req_combined_battle::battleresult::ApiData) -> Self {
        let landing_hp_now = battle_result.clone().api_landing_hp.and_then(|landing_hp| parse_landing_hp(landing_hp.api_now_hp));
        let landing_hp_max = battle_result.clone().api_landing_hp.and_then(|landing_hp| parse_landing_hp(landing_hp.api_max_hp));
        let landing_sub_value = battle_result.clone().api_landing_hp.and_then(|landing_hp| parse_landing_hp(landing_hp.api_sub_value));
        let mut mvp_ship_indexes = Vec::new();
        if battle_result.api_mvp > 0 {
            mvp_ship_indexes.push(battle_result.api_mvp);
        }
        if let Some(combined_index) = battle_result.api_mvp_combined {
            if combined_index > 0 {
                mvp_ship_indexes.push(combined_index);
            }
        }
        let mvp_ship_indexes = if mvp_ship_indexes.is_empty() {
            None
        } else {
            Some(mvp_ship_indexes)
        };
        let escape_flag = if battle_result.api_escape_flag != 0 {
            Some(battle_result.api_escape_flag)
        } else {
            None
        };
        let escape_idx = battle_result
            .api_escape
            .as_ref()
            .map(|e| e.api_escape_idx.iter().map(|v| *v - 1).collect::<Vec<i64>>())
            .filter(|v| !v.is_empty());
        let tow_idx = battle_result
            .api_escape
            .as_ref()
            .map(|e| e.api_tow_idx.iter().map(|v| *v - 1).collect::<Vec<i64>>())
            .filter(|v| !v.is_empty());
        Self(BattleResult {
            win_rank: battle_result.api_win_rank,
            drop_ship_id: battle_result.api_get_ship.map(|ship| ship.api_ship_id),
            mvp_ship_indexes,
            landing_hp_now,
            landing_hp_max,
            landing_sub_value,
            escape_flag,
            escape_idx,
            tow_idx,
            escape_accepted: None,
        })
    }
}

impl From<kcapi_main::api_req_combined_battle::battleresult::ApiData> for InterfaceWrapper<Battle> {
    fn from(battle_result: kcapi_main::api_req_combined_battle::battleresult::ApiData) -> Self {
        
        let cell_no = KCS_CELLS_INDEX
            .lock()
            .map_or(0, |cells| *cells.last().unwrap_or(&0));
        
        let result: BattleResult = InterfaceWrapper::from(battle_result).unwrap();
        Self(Battle {
            battle_order: None,
            timestamp: None,
            midnight_timestamp: None,
            cell_id: cell_no,
            deck_id: None,
            formation: None,
            enemy_ship_id: None,
            e_lv: None,
            e_params: None,
            f_params: None,
            e_slot: None,
            e_hp_max: None,
            e_combined_flag: None,
            f_total_damages: None,
            e_total_damages: None,
            friend_total_damages: None,
            midnight_f_total_damages: None,
            midnight_e_total_damages: None,
            reconnaissance: None,
            escape_idx: None,
            smoke_type: None,
            combat_ration: None,
            balloon_flag: None,
            air_base_assault: None,
            carrier_base_assault: None,
            air_base_air_attacks: None,
            opening_air_attack: None,
            support_attack: None,
            night_support_attack: None,
            opening_taisen: None,
            opening_raigeki: None,
            hougeki: None,
            closing_raigeki: None,
            friendly_force_attack: None,
            midnight_flare_pos: None,
            midnight_touchplane: None,
            midnight_hougeki: None,
            f_nowhps: None,
            e_nowhps: None,
            midnight_f_nowhps: None,
            midnight_e_nowhps: None,
            battle_result: Some(result),
        })
    }
}

impl From<kcapi_main::api_req_combined_battle::ec_battle::ApiData> for InterfaceWrapper<Battle> {
    fn from(battle: kcapi_main::api_req_combined_battle::ec_battle::ApiData) -> Self {
        let air_base_air_attacks: Option<AirBaseAirAttacks> =
            Some(unwrap_into(battle.api_air_base_attack));
        let opening_air_attack: Option<Vec<Option<OpeningAirAttack>>> =
            Some(vec![Some(unwrap_into(battle.api_kouku))]);
        let opening_taisen: Option<OpeningTaisen> = battle.api_opening_taisen.map(unwrap_into);
        let opening_raigeki: Option<OpeningRaigeki> = Some(unwrap_into(battle.api_opening_atack));
        let closing_taigeki: Option<ClosingRaigeki> = Some(unwrap_into(battle.api_raigeki));
        let hougeki_1: Option<Hougeki> = Some(unwrap_into(battle.api_hougeki1));
        let hougeki_2: Option<Hougeki> = Some(unwrap_into(battle.api_hougeki2));
        let hougeki_3: Option<Hougeki> = battle.api_hougeki3.map(unwrap_into);
        let support_attack: Option<SupportAttack> = battle.api_support_info.map(unwrap_into);
        let air_base_assault: Option<AirBaseAssult> =
            battle.api_air_base_injection.map(unwrap_into);
        let carrier_base_assault: Option<CarrierBaseAssault> =
            battle.api_injection_kouku.map(unwrap_into);

        let hougeki: Option<Vec<Option<Hougeki>>> =
            if hougeki_1.is_some() || hougeki_2.is_some() || hougeki_3.is_some() {
                Some(vec![hougeki_1, hougeki_2, hougeki_3])
            } else {
                None
            };

        let cell_no = KCS_CELLS_INDEX
            .lock()
            .map_or(0, |cells| *cells.last().unwrap_or(&0));

        let battle_order: Vec<BattleType> = kc_api_interface::battle_order_checked![
            BattleType::AirBaseAssult(()),
            BattleType::CarrierBaseAssault(()),
            BattleType::AirBaseAirAttack(()),
            BattleType::OpeningAirAttack(0),
            BattleType::SupportAttack(()),
            BattleType::OpeningTaisen(()),
            BattleType::OpeningRaigeki(()),
            BattleType::Hougeki(0),
            BattleType::ClosingRaigeki(()),
            BattleType::Hougeki(1),
            BattleType::Hougeki(2),
        ];

        let escape_idx_combined: Option<Vec<i64>> = calc_escape_idx(battle.api_escape_idx, None);

        let mut ret = Self(Battle {
            battle_order: Some(battle_order),
            timestamp: Some(Local::now().timestamp()),
            midnight_timestamp: None,
            cell_id: cell_no,
            deck_id: Some(battle.api_deck_id),
            formation: Some(battle.api_formation),
            enemy_ship_id: Some(combine_padded_6(
                battle.api_ship_ke,
                battle.api_ship_ke_combined,
                -1,
            )),
            e_lv: Some(combine_padded_6(
                battle.api_ship_lv,
                battle.api_ship_lv_combined,
                -1,
            )),
            e_params: Some(combine_padded_6(
                battle.api_e_param,
                battle.api_e_param_combined,
                Vec::new(),
            )),
            f_params: Some(battle.api_f_param),
            e_slot: Some(combine_padded_6(
                battle.api_e_slot,
                battle.api_e_slot_combined,
                Vec::new(),
            )),
            e_hp_max: Some(wrap_hps(combine_padded_6(
                battle.api_e_maxhps,
                battle.api_e_maxhps_combined,
                -1,
            ))),
            e_combined_flag: Some(1),
            f_total_damages: None,
            e_total_damages: None,
            friend_total_damages: None,
            midnight_f_total_damages: None,
            midnight_e_total_damages: None,
            reconnaissance: Some(battle.api_search),
            escape_idx: escape_idx_combined,
            smoke_type: Some(battle.api_smoke_type),
            combat_ration: resolve_combat_ration_indices(
                battle.api_deck_id,
                battle.api_combat_ration,
                false,
            ),
            balloon_flag: Some(battle.api_balloon_cell),
            air_base_assault,
            carrier_base_assault,
            air_base_air_attacks,
            opening_air_attack,
            support_attack,
            night_support_attack: None,
            opening_taisen,
            opening_raigeki,
            hougeki,
            closing_raigeki: closing_taigeki,
            friendly_force_attack: None,
            midnight_flare_pos: None,
            midnight_touchplane: None,
            midnight_hougeki: None,
            f_nowhps: Some(wrap_hps(battle.api_f_nowhps)),
            e_nowhps: Some(wrap_hps(combine_padded_6(
                battle.api_e_nowhps,
                battle.api_e_nowhps_combined,
                -1,
            ))),
            midnight_f_nowhps: None,
            midnight_e_nowhps: None,
            battle_result: None,
        })
        .unwrap();
        apply_sprite_metrics(&mut ret);
        calc_dmg(&mut ret);
        Self(ret)
    }
}

impl From<kcapi_main::api_req_combined_battle::ec_midnight_battle::ApiData>
    for InterfaceWrapper<Battle>
{
    fn from(battle: kcapi_main::api_req_combined_battle::ec_midnight_battle::ApiData) -> Self {
        let midnight_hougeki: Option<MidnightHougeki> = Some(unwrap_into(battle.api_hougeki));
        let friendly_force_attack: Option<FriendlyForceAttack> =
            if battle.api_friendly_info.is_some() && battle.api_friendly_battle.is_some() {
                Some(
                    InterfaceWrapper::from_api_data(
                        battle.api_friendly_info.unwrap(),
                        battle.api_friendly_battle.unwrap(),
                    )
                    .unwrap(),
                )
            } else {
                None
            };

        let cell_no = KCS_CELLS_INDEX
            .lock()
            .map_or(0, |cells| *cells.last().unwrap_or(&0));

        let battle_order: Vec<BattleType> = kc_api_interface::battle_order_checked![
            BattleType::FriendlyForceAttack(()),
            BattleType::MidnightHougeki(()),
        ];

        let escape_idx_combined: Option<Vec<i64>> =
            calc_escape_idx(battle.api_escape_idx, battle.api_escape_idx_combined);

        let mut ret = Self(Battle {
            battle_order: Some(battle_order),
            timestamp: None,
            midnight_timestamp: Some(Local::now().timestamp()),
            cell_id: cell_no,
            deck_id: Some(battle.api_deck_id),
            formation: Some(battle.api_formation),
            enemy_ship_id: Some(combine_padded_6(
                battle.api_ship_ke,
                battle.api_ship_ke_combined,
                -1,
            )),
            e_lv: Some(combine_padded_6(
                battle.api_ship_lv,
                battle.api_ship_lv_combined,
                -1,
            )),
            e_params: Some(combine_padded_6(
                battle.api_e_param,
                battle.api_e_param_combined,
                Vec::new(),
            )),
            f_params: Some(merge_optional_vec_padded_6(
                battle.api_f_param,
                battle.api_f_param_combined,
                Vec::new(),
            )),
            e_slot: Some(combine_padded_6(
                battle.api_e_slot,
                battle.api_e_slot_combined,
                Vec::new(),
            )),
            e_hp_max: Some(wrap_hps(combine_padded_6(
                battle.api_e_maxhps,
                battle.api_e_maxhps_combined,
                -1,
            ))),
            e_combined_flag: Some(1),
            f_total_damages: None,
            e_total_damages: None,
            friend_total_damages: None,
            midnight_f_total_damages: None,
            midnight_e_total_damages: None,
            reconnaissance: None,
            escape_idx: escape_idx_combined,
            smoke_type: Some(battle.api_smoke_type),
            combat_ration: None,
            balloon_flag: Some(battle.api_balloon_cell),
            air_base_assault: None,
            carrier_base_assault: None,
            air_base_air_attacks: None,
            opening_air_attack: None,
            support_attack: None,
            night_support_attack: None,
            opening_taisen: None,
            opening_raigeki: None,
            hougeki: None,
            closing_raigeki: None,
            friendly_force_attack,
            midnight_flare_pos: Some(battle.api_flare_pos),
            midnight_touchplane: Some(battle.api_touch_plane),
            midnight_hougeki,
            f_nowhps: None,
            e_nowhps: None,
            midnight_f_nowhps: Some(wrap_hps(merge_optional_vec_padded_6(
                battle.api_f_nowhps,
                battle.api_f_nowhps_combined,
                -1,
            ))),
            midnight_e_nowhps: Some(wrap_hps(combine_padded_6(
                battle.api_e_nowhps,
                battle.api_e_nowhps_combined,
                -1,
            ))),
            battle_result: None,
        })
        .unwrap();
        apply_sprite_metrics(&mut ret);
        calc_dmg(&mut ret);
        Self(ret)
    }
}

impl From<kcapi_main::api_req_combined_battle::battle_water::ApiData> for InterfaceWrapper<Battle> {
    fn from(battle: kcapi_main::api_req_combined_battle::battle_water::ApiData) -> Self {
        let air_base_air_attacks: Option<AirBaseAirAttacks> =
            battle.api_air_base_attack.map(unwrap_into);
        let opening_air_attack: Option<Vec<Option<OpeningAirAttack>>> =
            Some(vec![Some(unwrap_into(battle.api_kouku))]);
        let opening_taisen: Option<OpeningTaisen> = battle.api_opening_taisen.map(unwrap_into);
        let opening_raigeki: Option<OpeningRaigeki> = battle.api_opening_atack.map(unwrap_into);
        let closing_taigeki: Option<ClosingRaigeki> = battle.api_raigeki.map(unwrap_into);
        let hougeki_1: Option<Hougeki> = battle.api_hougeki1.map(unwrap_into);
        let hougeki_2: Option<Hougeki> = battle.api_hougeki2.map(unwrap_into);
        let hougeki_3: Option<Hougeki> = battle.api_hougeki3.map(unwrap_into);
        let support_attack: Option<SupportAttack> = battle.api_support_info.map(unwrap_into);
        let air_base_assault: Option<AirBaseAssult> =
            battle.api_air_base_injection.map(unwrap_into);
        let carrier_base_assault: Option<CarrierBaseAssault> =
            battle.api_injection_kouku.map(unwrap_into);

        let hougeki: Option<Vec<Option<Hougeki>>> =
            if hougeki_1.is_some() || hougeki_2.is_some() || hougeki_3.is_some() {
                Some(vec![hougeki_1, hougeki_2, hougeki_3])
            } else {
                None
            };

        let cell_no = KCS_CELLS_INDEX
            .lock()
            .map_or(0, |cells| *cells.last().unwrap_or(&0));

        // Matches main.js PhaseDay_Suijo (deobfuscated.js L221070-221092):
        // hougeki1 -> hougeki2 -> hougeki3 -> closing torpedo.
        let battle_order: Vec<BattleType> = kc_api_interface::battle_order_checked![
            BattleType::AirBaseAssult(()),
            BattleType::CarrierBaseAssault(()),
            BattleType::AirBaseAirAttack(()),
            BattleType::OpeningAirAttack(0),
            BattleType::SupportAttack(()),
            BattleType::OpeningTaisen(()),
            BattleType::OpeningRaigeki(()),
            BattleType::Hougeki(0),
            BattleType::Hougeki(1),
            BattleType::Hougeki(2),
            BattleType::ClosingRaigeki(()),
        ];

        let escape_idx_combined: Option<Vec<i64>> =
            calc_escape_idx(battle.api_escape_idx, battle.api_escape_idx_combined);

        let mut ret = Self(Battle {
            battle_order: Some(battle_order),
            timestamp: Some(Local::now().timestamp()),
            midnight_timestamp: None,
            cell_id: cell_no,
            deck_id: Some(battle.api_deck_id),
            formation: Some(battle.api_formation),
            enemy_ship_id: Some(battle.api_ship_ke),
            e_lv: Some(battle.api_ship_lv),
            e_params: Some(battle.api_e_param),
            f_params: Some(combine_padded_6(
                battle.api_f_param,
                battle.api_f_param_combined,
                Vec::new(),
            )),
            e_slot: Some(battle.api_e_slot),
            e_hp_max: Some(wrap_hps(battle.api_e_maxhps)),
            e_combined_flag: Some(0),
            f_total_damages: None,
            e_total_damages: None,
            friend_total_damages: None,
            midnight_f_total_damages: None,
            midnight_e_total_damages: None,
            reconnaissance: Some(battle.api_search),
            escape_idx: escape_idx_combined,
            smoke_type: Some(battle.api_smoke_type),
            combat_ration: resolve_combat_ration_indices(
                battle.api_deck_id,
                battle.api_combat_ration,
                true,
            ),
            balloon_flag: Some(battle.api_balloon_cell),
            air_base_assault,
            carrier_base_assault,
            air_base_air_attacks,
            opening_air_attack,
            support_attack,
            night_support_attack: None,
            opening_taisen,
            opening_raigeki,
            hougeki,
            closing_raigeki: closing_taigeki,
            friendly_force_attack: None,
            midnight_flare_pos: None,
            midnight_touchplane: None,
            midnight_hougeki: None,
            f_nowhps: Some(wrap_hps(combine_padded_6(
                battle.api_f_nowhps,
                battle.api_f_nowhps_combined,
                -1,
            ))),
            e_nowhps: Some(wrap_hps(battle.api_e_nowhps)),
            midnight_f_nowhps: None,
            midnight_e_nowhps: None,
            battle_result: None,
        })
        .unwrap();
        apply_sprite_metrics(&mut ret);
        calc_dmg(&mut ret);
        Self(ret)
    }
}

impl From<kcapi_main::api_req_combined_battle::battle::ApiData> for InterfaceWrapper<Battle> {
    fn from(battle: kcapi_main::api_req_combined_battle::battle::ApiData) -> Self {
        let air_base_air_attacks: Option<AirBaseAirAttacks> =
            battle.api_air_base_attack.map(unwrap_into);
        let opening_air_attack: Option<Vec<Option<OpeningAirAttack>>> =
            Some(vec![Some(unwrap_into(battle.api_kouku))]);
        let opening_taisen: Option<OpeningTaisen> = battle.api_opening_taisen.map(unwrap_into);
        let opening_raigeki: Option<OpeningRaigeki> = Some(unwrap_into(battle.api_opening_atack));
        let closing_taigeki: Option<ClosingRaigeki> = battle.api_raigeki.map(unwrap_into);
        let hougeki_1: Option<Hougeki> = Some(unwrap_into(battle.api_hougeki1));
        let hougeki_2: Option<Hougeki> = battle.api_hougeki2.map(unwrap_into);
        let hougeki_3: Option<Hougeki> = battle.api_hougeki3.map(unwrap_into);
        let support_attack: Option<SupportAttack> = battle.api_support_info.map(unwrap_into);
        let air_base_assault: Option<AirBaseAssult> =
            battle.api_air_base_injection.map(unwrap_into);
        let carrier_base_assault: Option<CarrierBaseAssault> =
            battle.api_injection_kouku.map(unwrap_into);

        let hougeki: Option<Vec<Option<Hougeki>>> =
            if hougeki_1.is_some() || hougeki_2.is_some() || hougeki_3.is_some() {
                Some(vec![hougeki_1, hougeki_2, hougeki_3])
            } else {
                None
            };

        let cell_no = KCS_CELLS_INDEX
            .lock()
            .map_or(0, |cells| *cells.last().unwrap_or(&0));

        let battle_order: Vec<BattleType> = kc_api_interface::battle_order_checked![
            BattleType::AirBaseAssult(()),
            BattleType::CarrierBaseAssault(()),
            BattleType::AirBaseAirAttack(()),
            BattleType::OpeningAirAttack(0),
            BattleType::SupportAttack(()),
            BattleType::OpeningTaisen(()),
            BattleType::OpeningRaigeki(()),
            BattleType::Hougeki(0),
            BattleType::ClosingRaigeki(()),
            BattleType::Hougeki(1),
            BattleType::Hougeki(2),
        ];

        let escape_idx_combined: Option<Vec<i64>> =
            calc_escape_idx(battle.api_escape_idx, battle.api_escape_idx_combined);

        let mut ret = Self(Battle {
            battle_order: Some(battle_order),
            timestamp: Some(Local::now().timestamp()),
            midnight_timestamp: None,
            cell_id: cell_no,
            deck_id: Some(battle.api_deck_id),
            formation: Some(battle.api_formation),
            enemy_ship_id: Some(battle.api_ship_ke),
            e_lv: Some(battle.api_ship_lv),
            e_params: Some(battle.api_e_param),
            f_params: Some(combine_padded_6(
                battle.api_f_param,
                battle.api_f_param_combined,
                Vec::new(),
            )),
            e_slot: Some(battle.api_e_slot),
            e_hp_max: Some(wrap_hps(battle.api_e_maxhps)),
            e_combined_flag: Some(0),
            f_total_damages: None,
            e_total_damages: None,
            friend_total_damages: None,
            midnight_f_total_damages: None,
            midnight_e_total_damages: None,
            reconnaissance: Some(battle.api_search),
            escape_idx: escape_idx_combined,
            smoke_type: Some(battle.api_smoke_type),
            combat_ration: resolve_combat_ration_indices(
                battle.api_deck_id,
                battle.api_combat_ration,
                true,
            ),
            balloon_flag: Some(battle.api_balloon_cell),
            air_base_assault,
            carrier_base_assault,
            air_base_air_attacks,
            opening_air_attack,
            support_attack,
            night_support_attack: None,
            opening_taisen,
            opening_raigeki,
            hougeki,
            closing_raigeki: closing_taigeki,
            friendly_force_attack: None,
            midnight_flare_pos: None,
            midnight_touchplane: None,
            midnight_hougeki: None,
            f_nowhps: Some(wrap_hps(combine_padded_6(
                battle.api_f_nowhps,
                battle.api_f_nowhps_combined,
                -1,
            ))),
            e_nowhps: Some(wrap_hps(battle.api_e_nowhps)),
            midnight_f_nowhps: None,
            midnight_e_nowhps: None,
            battle_result: None,
        })
        .unwrap();
        apply_sprite_metrics(&mut ret);
        calc_dmg(&mut ret);
        Self(ret)
    }
}

impl From<kcapi_main::api_req_combined_battle::each_battle_water::ApiData>
    for InterfaceWrapper<Battle>
{
    fn from(battle: kcapi_main::api_req_combined_battle::each_battle_water::ApiData) -> Self {
        let air_base_air_attacks: Option<AirBaseAirAttacks> =
            battle.api_air_base_attack.map(unwrap_into);
        let opening_air_attack: Option<Vec<Option<OpeningAirAttack>>> =
            Some(vec![Some(unwrap_into(battle.api_kouku))]);
        let opening_taisen: Option<OpeningTaisen> = battle.api_opening_taisen.map(unwrap_into);
        let opening_raigeki: Option<OpeningRaigeki> = Some(unwrap_into(battle.api_opening_atack));
        let closing_taigeki: Option<ClosingRaigeki> = Some(unwrap_into(battle.api_raigeki));
        let hougeki_1: Option<Hougeki> = Some(unwrap_into(battle.api_hougeki1));
        let hougeki_2: Option<Hougeki> = Some(unwrap_into(battle.api_hougeki2));
        let hougeki_3: Option<Hougeki> = battle.api_hougeki3.map(unwrap_into);
        let support_attack: Option<SupportAttack> = battle.api_support_info.map(unwrap_into);
        let air_base_assault: Option<AirBaseAssult> =
            battle.api_air_base_injection.map(unwrap_into);
        let carrier_base_assault: Option<CarrierBaseAssault> =
            battle.api_injection_kouku.map(unwrap_into);

        let hougeki: Option<Vec<Option<Hougeki>>> =
            if hougeki_1.is_some() || hougeki_2.is_some() || hougeki_3.is_some() {
                Some(vec![hougeki_1, hougeki_2, hougeki_3])
            } else {
                None
            };

        let cell_no = KCS_CELLS_INDEX
            .lock()
            .map_or(0, |cells| *cells.last().unwrap_or(&0));

        // Matches main.js PhaseDay_Suijo_vs12 (deobfuscated.js L221229-221251):
        // hougeki1 -> hougeki2 -> hougeki3 -> closing torpedo.
        let battle_order: Vec<BattleType> = kc_api_interface::battle_order_checked![
            BattleType::AirBaseAssult(()),
            BattleType::CarrierBaseAssault(()),
            BattleType::AirBaseAirAttack(()),
            BattleType::OpeningAirAttack(0),
            BattleType::SupportAttack(()),
            BattleType::OpeningTaisen(()),
            BattleType::OpeningRaigeki(()),
            BattleType::Hougeki(0),
            BattleType::Hougeki(1),
            BattleType::Hougeki(2),
            BattleType::ClosingRaigeki(()),
        ];

        let escape_idx_combined: Option<Vec<i64>> =
            calc_escape_idx(battle.api_escape_idx, battle.api_escape_idx_combined);

        let mut ret = Self(Battle {
            battle_order: Some(battle_order),
            timestamp: Some(Local::now().timestamp()),
            midnight_timestamp: None,
            cell_id: cell_no,
            deck_id: Some(battle.api_deck_id),
            formation: Some(battle.api_formation),
            enemy_ship_id: Some(combine_padded_6(
                battle.api_ship_ke,
                battle.api_ship_ke_combined,
                -1,
            )),
            e_lv: Some(combine_padded_6(
                battle.api_ship_lv,
                battle.api_ship_lv_combined,
                -1,
            )),
            e_params: Some(combine_padded_6(
                battle.api_e_param,
                battle.api_e_param_combined,
                Vec::new(),
            )),
            f_params: Some(combine_padded_6(
                battle.api_f_param,
                battle.api_f_param_combined,
                Vec::new(),
            )),
            e_slot: Some(combine_padded_6(
                battle.api_e_slot,
                battle.api_e_slot_combined,
                Vec::new(),
            )),
            e_hp_max: Some(wrap_hps(combine_padded_6(
                battle.api_e_maxhps,
                battle.api_e_maxhps_combined,
                -1,
            ))),
            e_combined_flag: Some(1),
            f_total_damages: None,
            e_total_damages: None,
            friend_total_damages: None,
            midnight_f_total_damages: None,
            midnight_e_total_damages: None,
            reconnaissance: Some(battle.api_search),
            escape_idx: escape_idx_combined,
            smoke_type: Some(battle.api_smoke_type),
            combat_ration: resolve_combat_ration_indices(
                battle.api_deck_id,
                battle.api_combat_ration,
                true,
            ),
            balloon_flag: Some(battle.api_balloon_cell),
            air_base_assault,
            carrier_base_assault,
            air_base_air_attacks,
            opening_air_attack,
            support_attack,
            night_support_attack: None,
            opening_taisen,
            opening_raigeki,
            hougeki,
            closing_raigeki: closing_taigeki,
            friendly_force_attack: None,
            midnight_flare_pos: None,
            midnight_touchplane: None,
            midnight_hougeki: None,
            f_nowhps: Some(wrap_hps(combine_padded_6(
                battle.api_f_nowhps,
                battle.api_f_nowhps_combined,
                -1,
            ))),
            e_nowhps: Some(wrap_hps(combine_padded_6(
                battle.api_e_nowhps,
                battle.api_e_nowhps_combined,
                -1,
            ))),
            midnight_f_nowhps: None,
            midnight_e_nowhps: None,
            battle_result: None,
        })
        .unwrap();
        apply_sprite_metrics(&mut ret);
        calc_dmg(&mut ret);
        Self(ret)
    }
}

impl From<kcapi_main::api_req_combined_battle::each_battle::ApiData> for InterfaceWrapper<Battle> {
    fn from(battle: kcapi_main::api_req_combined_battle::each_battle::ApiData) -> Self {
        let air_base_air_attacks: Option<AirBaseAirAttacks> =
            battle.api_air_base_attack.map(unwrap_into);
        let opening_air_attack: Option<Vec<Option<OpeningAirAttack>>> =
            Some(vec![Some(unwrap_into(battle.api_kouku))]);
        let opening_taisen: Option<OpeningTaisen> = battle.api_opening_taisen.map(unwrap_into);
        let opening_raigeki: Option<OpeningRaigeki> = Some(unwrap_into(battle.api_opening_atack));
        let closing_taigeki: Option<ClosingRaigeki> = Some(unwrap_into(battle.api_raigeki));
        let hougeki_1: Option<Hougeki> = Some(unwrap_into(battle.api_hougeki1));
        let hougeki_2: Option<Hougeki> = battle.api_hougeki2.map(unwrap_into);
        let hougeki_3: Option<Hougeki> = battle.api_hougeki3.map(unwrap_into);
        let support_attack: Option<SupportAttack> = battle.api_support_info.map(unwrap_into);
        let air_base_assault: Option<AirBaseAssult> =
            battle.api_air_base_injection.map(unwrap_into);
        let carrier_base_assault: Option<CarrierBaseAssault> =
            battle.api_injection_kouku.map(unwrap_into);

        let hougeki: Option<Vec<Option<Hougeki>>> =
            if hougeki_1.is_some() || hougeki_2.is_some() || hougeki_3.is_some() {
                Some(vec![hougeki_1, hougeki_2, hougeki_3])
            } else {
                None
            };

        let cell_no = KCS_CELLS_INDEX
            .lock()
            .map_or(0, |cells| *cells.last().unwrap_or(&0));

        // Matches main.js PhaseDay_Kido_vs12 (deobfuscated.js L220904-220926):
        // hougeki1 -> hougeki2 -> closing torpedo -> hougeki3.
        let battle_order: Vec<BattleType> = kc_api_interface::battle_order_checked![
            BattleType::AirBaseAssult(()),
            BattleType::CarrierBaseAssault(()),
            BattleType::AirBaseAirAttack(()),
            BattleType::OpeningAirAttack(0),
            BattleType::SupportAttack(()),
            BattleType::OpeningTaisen(()),
            BattleType::OpeningRaigeki(()),
            BattleType::Hougeki(0),
            BattleType::Hougeki(1),
            BattleType::ClosingRaigeki(()),
            BattleType::Hougeki(2),
        ];

        let escape_idx_combined: Option<Vec<i64>> =
            calc_escape_idx(battle.api_escape_idx, battle.api_escape_idx_combined);

        let mut ret = Self(Battle {
            battle_order: Some(battle_order),
            timestamp: Some(Local::now().timestamp()),
            midnight_timestamp: None,
            cell_id: cell_no,
            deck_id: Some(battle.api_deck_id),
            formation: Some(battle.api_formation),
            enemy_ship_id: Some(combine_padded_6(
                battle.api_ship_ke,
                battle.api_ship_ke_combined,
                -1,
            )),
            e_lv: Some(combine_padded_6(
                battle.api_ship_lv,
                battle.api_ship_lv_combined,
                -1,
            )),
            e_params: Some(combine_padded_6(
                battle.api_e_param,
                battle.api_e_param_combined,
                Vec::new(),
            )),
            f_params: Some(combine_padded_6(
                battle.api_f_param,
                battle.api_f_param_combined,
                Vec::new(),
            )),
            e_slot: Some(combine_padded_6(
                battle.api_e_slot,
                battle.api_e_slot_combined,
                Vec::new(),
            )),
            e_hp_max: Some(wrap_hps(combine_padded_6(
                battle.api_e_maxhps,
                battle.api_e_maxhps_combined,
                -1,
            ))),
            e_combined_flag: Some(1),
            f_total_damages: None,
            e_total_damages: None,
            friend_total_damages: None,
            midnight_f_total_damages: None,
            midnight_e_total_damages: None,
            reconnaissance: Some(battle.api_search),
            escape_idx: escape_idx_combined,
            smoke_type: Some(battle.api_smoke_type),
            combat_ration: resolve_combat_ration_indices(
                battle.api_deck_id,
                battle.api_combat_ration,
                true,
            ),
            balloon_flag: Some(battle.api_balloon_cell),
            air_base_assault,
            carrier_base_assault,
            air_base_air_attacks,
            opening_air_attack,
            support_attack,
            night_support_attack: None,
            opening_taisen,
            opening_raigeki,
            hougeki,
            closing_raigeki: closing_taigeki,
            friendly_force_attack: None,
            midnight_flare_pos: None,
            midnight_touchplane: None,
            midnight_hougeki: None,
            f_nowhps: Some(wrap_hps(combine_padded_6(
                battle.api_f_nowhps,
                battle.api_f_nowhps_combined,
                -1,
            ))),
            e_nowhps: Some(wrap_hps(combine_padded_6(
                battle.api_e_nowhps,
                battle.api_e_nowhps_combined,
                -1,
            ))),
            midnight_f_nowhps: None,
            midnight_e_nowhps: None,
            battle_result: None,
        })
        .unwrap();
        apply_sprite_metrics(&mut ret);
        calc_dmg(&mut ret);
        Self(ret)
    }
}

impl From<kcapi_main::api_req_combined_battle::ld_airbattle::ApiData> for InterfaceWrapper<Battle> {
    fn from(airbattle: kcapi_main::api_req_combined_battle::ld_airbattle::ApiData) -> Self {
        let air_base_air_attacks: Option<AirBaseAirAttacks> = airbattle
            .api_air_base_attack
            .map(unwrap_into);
        let opening_air_attack: Option<Vec<Option<OpeningAirAttack>>> =
            Some(vec![Some(unwrap_into(airbattle.api_kouku))]);

        // Need to resarch this
        // let support_attack: Option<SupportAttack> = airbattle.api_support_info.and_then(|support_info| Some(support_info.into()));
        // let air_base_assault: Option<AirBaseAssult> = airbattle.api_air_base_injection.and_then(|air_base_injection| Some(air_base_injection.into()));
        // let carrier_base_assault: Option<CarrierBaseAssault> = airbattle.api_injection_kouku.and_then(|injection_kouku| Some(injection_kouku.into());
        let support_attack: Option<SupportAttack> = None;
        let air_base_assault: Option<AirBaseAssult> = None;
        let carrier_base_assault: Option<CarrierBaseAssault> = None;

        let cell_no = KCS_CELLS_INDEX
            .lock()
            .map_or(0, |cells| *cells.last().unwrap_or(&0));

        let battle_order: Vec<BattleType> = kc_api_interface::battle_order_checked![
            BattleType::AirBaseAirAttack(()),
            BattleType::OpeningAirAttack(0),
        ];

        let escape_idx_combined: Option<Vec<i64>> =
            calc_escape_idx(airbattle.api_escape_idx, airbattle.api_escape_idx_combined);

        let e_combined_flag: i64 = i64::from(
            airbattle.api_ship_ke_combined.is_some()
                || airbattle.api_ship_lv_combined.is_some()
                || airbattle.api_e_param_combined.is_some()
                || airbattle.api_e_slot_combined.is_some()
                || airbattle.api_e_maxhps_combined.is_some()
                || airbattle.api_e_nowhps_combined.is_some(),
        );
        let enemy_ship_id: Vec<i64> =
            merge_optional_vec_padded_6(airbattle.api_ship_ke, airbattle.api_ship_ke_combined, -1);
        let e_lv: Vec<i64> =
            merge_optional_vec_padded_6(airbattle.api_ship_lv, airbattle.api_ship_lv_combined, -1);
        let e_params: Vec<Vec<i64>> = merge_optional_vec_padded_6(
            airbattle.api_e_param,
            airbattle.api_e_param_combined,
            Vec::new(),
        );
        let e_slot: Vec<Vec<i64>> = merge_optional_vec_padded_6(
            airbattle.api_e_slot,
            airbattle.api_e_slot_combined,
            Vec::new(),
        );
        let e_hp_max: Vec<i64> = merge_optional_vec_padded_6(
            airbattle.api_e_maxhps,
            airbattle.api_e_maxhps_combined,
            -1,
        );
        let e_nowhps: Vec<i64> = merge_optional_vec_padded_6(
            airbattle.api_e_nowhps,
            airbattle.api_e_nowhps_combined,
            -1,
        );

        let mut ret = Self(Battle {
            battle_order: Some(battle_order),
            timestamp: Some(Local::now().timestamp()),
            midnight_timestamp: None,
            cell_id: cell_no,
            deck_id: Some(airbattle.api_deck_id),
            // PhaseFormation skips engagement on air raids (`isAirRaid()`, L223713)
            formation: Some(mask_formation_engagement(airbattle.api_formation)),
            enemy_ship_id: Some(enemy_ship_id),
            e_lv: Some(e_lv),
            e_params: Some(e_params),
            f_params: Some(combine_padded_6(
                airbattle.api_f_param,
                airbattle.api_f_param_combined,
                Vec::new(),
            )),
            e_slot: Some(e_slot),
            e_hp_max: Some(wrap_hps(e_hp_max)),
            e_combined_flag: Some(e_combined_flag),
            f_total_damages: None,
            e_total_damages: None,
            friend_total_damages: None,
            midnight_f_total_damages: None,
            midnight_e_total_damages: None,
            reconnaissance: Some(airbattle.api_search),
            escape_idx: escape_idx_combined,
            smoke_type: Some(airbattle.api_smoke_type),
            combat_ration: None,
            balloon_flag: Some(airbattle.api_balloon_cell),
            air_base_assault,
            carrier_base_assault,
            air_base_air_attacks,
            opening_air_attack,
            support_attack,
            night_support_attack: None,
            opening_taisen: None,
            opening_raigeki: None,
            hougeki: None,
            closing_raigeki: None,
            friendly_force_attack: None,
            midnight_flare_pos: None,
            midnight_touchplane: None,
            midnight_hougeki: None,
            f_nowhps: Some(wrap_hps(combine_padded_6(
                airbattle.api_f_nowhps,
                airbattle.api_f_nowhps_combined,
                -1,
            ))),
            e_nowhps: Some(wrap_hps(e_nowhps)),
            midnight_f_nowhps: None,
            midnight_e_nowhps: None,
            battle_result: None,
        })
        .unwrap();
        apply_sprite_metrics(&mut ret);
        calc_dmg(&mut ret);
        Self(ret)
    }
}

impl From<kcapi_main::api_req_combined_battle::midnight_battle::ApiData>
    for InterfaceWrapper<Battle>
{
    fn from(battle: kcapi_main::api_req_combined_battle::midnight_battle::ApiData) -> Self {
        let midnight_hougeki: Option<MidnightHougeki> = Some(unwrap_into(battle.api_hougeki));
        let friendly_force_attack: Option<FriendlyForceAttack> = None;

        let cell_no = KCS_CELLS_INDEX
            .lock()
            .map_or(0, |cells| *cells.last().unwrap_or(&0));

        let battle_order: Vec<BattleType> = kc_api_interface::battle_order_checked![
            BattleType::FriendlyForceAttack(()),
            BattleType::MidnightHougeki(()),
        ];

        let escape_idx_combined: Option<Vec<i64>> =
            calc_escape_idx(battle.api_escape_idx, battle.api_escape_idx_combined);

        let mut ret = Self(Battle {
            battle_order: Some(battle_order),
            timestamp: None,
            midnight_timestamp: Some(Local::now().timestamp()),
            cell_id: cell_no,
            deck_id: Some(battle.api_deck_id),
            formation: Some(battle.api_formation),
            enemy_ship_id: Some(battle.api_ship_ke),
            e_lv: Some(battle.api_ship_lv),
            e_params: Some(battle.api_e_param),
            f_params: Some(combine_padded_6(
                battle.api_f_param,
                battle.api_f_param_combined,
                Vec::new(),
            )),
            e_slot: Some(battle.api_e_slot),
            e_hp_max: Some(wrap_hps(battle.api_e_maxhps)),
            e_combined_flag: Some(0),
            f_total_damages: None,
            e_total_damages: None,
            friend_total_damages: None,
            midnight_f_total_damages: None,
            midnight_e_total_damages: None,
            reconnaissance: None,
            escape_idx: escape_idx_combined,
            smoke_type: Some(battle.api_smoke_type),
            combat_ration: None,
            balloon_flag: Some(battle.api_balloon_cell),
            air_base_assault: None,
            carrier_base_assault: None,
            air_base_air_attacks: None,
            opening_air_attack: None,
            support_attack: None,
            night_support_attack: None,
            opening_taisen: None,
            opening_raigeki: None,
            hougeki: None,
            closing_raigeki: None,
            friendly_force_attack,
            midnight_flare_pos: Some(battle.api_flare_pos),
            midnight_touchplane: Some(battle.api_touch_plane),
            midnight_hougeki,
            f_nowhps: None,
            e_nowhps: None,
            midnight_f_nowhps: Some(wrap_hps(combine_padded_6(
                battle.api_f_nowhps,
                battle.api_f_nowhps_combined,
                -1,
            ))),
            midnight_e_nowhps: Some(wrap_hps(battle.api_e_nowhps)),
            battle_result: None,
        })
        .unwrap();
        apply_sprite_metrics(&mut ret);
        calc_dmg(&mut ret);
        Self(ret)
    }
}

impl From<kcapi_main::api_req_combined_battle::sp_midnight::ApiData> for InterfaceWrapper<Battle> {
    fn from(battle: kcapi_main::api_req_combined_battle::sp_midnight::ApiData) -> Self {
        let midnight_hougeki: Option<MidnightHougeki> = Some(unwrap_into(battle.api_hougeki));
        let friendly_force_attack: Option<FriendlyForceAttack> = None;
        let has_night_support = battle.api_n_support_flag > 0;
        let night_support_attack: Option<NightSupportAttack> = battle.api_n_support_info.map(unwrap_into);

        let cell_no = KCS_CELLS_INDEX
            .lock()
            .map_or(0, |cells| *cells.last().unwrap_or(&0));

        let mut battle_order: Vec<BattleType> = kc_api_interface::battle_order_checked![
            BattleType::FriendlyForceAttack(()),
            BattleType::MidnightHougeki(()),
        ];
        if has_night_support || night_support_attack.is_some() {
            battle_order.insert(1, BattleType::NightSupportAttack(()));
        }

        let escape_idx_combined: Option<Vec<i64>> =
            calc_escape_idx(battle.api_escape_idx, battle.api_escape_idx_combined);

        let mut ret = Self(Battle {
            battle_order: Some(battle_order),
            timestamp: None,
            midnight_timestamp: Some(Local::now().timestamp()),
            cell_id: cell_no,
            deck_id: Some(battle.api_deck_id),
            // Night-only sp_midnight never runs PhaseFormation (L221300-221410)
            formation: Some(mask_formation_engagement(battle.api_formation)),
            enemy_ship_id: Some(battle.api_ship_ke),
            e_lv: Some(battle.api_ship_lv),
            e_params: Some(battle.api_e_param),
            f_params: Some(combine_padded_6(
                battle.api_f_param,
                battle.api_f_param_combined,
                Vec::new(),
            )),
            e_slot: Some(battle.api_e_slot),
            e_hp_max: Some(wrap_hps(battle.api_e_maxhps)),
            e_combined_flag: Some(0),
            f_total_damages: None,
            e_total_damages: None,
            friend_total_damages: None,
            midnight_f_total_damages: None,
            midnight_e_total_damages: None,
            reconnaissance: None,
            escape_idx: escape_idx_combined,
            smoke_type: Some(battle.api_smoke_type),
            combat_ration: None,
            balloon_flag: Some(battle.api_balloon_cell),
            air_base_assault: None,
            carrier_base_assault: None,
            air_base_air_attacks: None,
            opening_air_attack: None,
            support_attack: None,
            night_support_attack,
            opening_taisen: None,
            opening_raigeki: None,
            hougeki: None,
            closing_raigeki: None,
            friendly_force_attack,
            midnight_flare_pos: Some(battle.api_flare_pos),
            midnight_touchplane: Some(battle.api_touch_plane),
            midnight_hougeki,
            f_nowhps: None,
            e_nowhps: None,
            midnight_f_nowhps: Some(wrap_hps(combine_padded_6(
                battle.api_f_nowhps,
                battle.api_f_nowhps_combined,
                -1,
            ))),
            midnight_e_nowhps: Some(wrap_hps(battle.api_e_nowhps)),
            battle_result: None,
        })
        .unwrap();
        apply_sprite_metrics(&mut ret);
        calc_dmg(&mut ret);
        Self(ret)
    }
}

#[cfg(test)]
mod tests {
    use super::{combine_padded_6, merge_optional_vec_padded_6};

    #[test]
    fn merge_optional_vec_keeps_base_when_extra_none() {
        let merged = merge_optional_vec_padded_6(vec![1, 2, 3], None, -1);
        assert_eq!(merged, vec![1, 2, 3]);
    }

    #[test]
    fn merge_optional_vec_pads_main_to_six_when_extra_present() {
        let merged = merge_optional_vec_padded_6(vec![1, 2, 3], Some(vec![4, 5]), -1);
        assert_eq!(merged, vec![1, 2, 3, -1, -1, -1, 4, 5]);
        assert_eq!(combine_padded_6(vec![10, 20], vec![30], -1)[6], 30);
    }
}
