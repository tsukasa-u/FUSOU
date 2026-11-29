use std::vec;

use chrono::Local;

use crate::InterfaceWrapper;
use kc_api_dto::endpoints as kcapi_main;

use super::battle::{apply_sprite_metrics, calc_dmg, calc_escape_idx, parse_landing_hp, unwrap_into, wrap_hps};
use kc_api_interface::battle::{BattleResult, BattleType};
use kc_api_interface::battle::{
    AirBaseAirAttacks, AirBaseAssult, Battle, CarrierBaseAssault, ClosingRaigeki,
    FriendlyForceAttack, Hougeki, MidnightHougeki, OpeningAirAttack, OpeningRaigeki, OpeningTaisen,
    SupportAttack, NightSupportAttack,
};
use kc_api_interface::cells::KCS_CELLS_INDEX;

fn merge_optional_vec<T>(mut base: Vec<T>, extra: Option<Vec<T>>) -> Vec<T> {
    if let Some(extra) = extra {
        base.extend(extra);
    }
    base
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
            .map(|cells| *cells.last().unwrap_or(&0))
            .unwrap_or(0);
        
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
            .map(|cells| *cells.last().unwrap_or(&0))
            .unwrap_or(0);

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
            enemy_ship_id: Some([battle.api_ship_ke, battle.api_ship_ke_combined].concat()),
            e_lv: Some([battle.api_ship_lv, battle.api_ship_lv_combined].concat()),
            e_params: Some([battle.api_e_param, battle.api_e_param_combined].concat()),
            f_params: Some(battle.api_f_param),
            e_slot: Some([battle.api_e_slot, battle.api_e_slot_combined].concat()),
            e_hp_max: Some(wrap_hps([battle.api_e_maxhps, battle.api_e_maxhps_combined].concat())),
            e_combined_flag: Some(1),
            f_total_damages: None,
            e_total_damages: None,
            friend_total_damages: None,
            midnight_f_total_damages: None,
            midnight_e_total_damages: None,
            reconnaissance: Some(battle.api_search),
            escape_idx: escape_idx_combined,
            smoke_type: Some(battle.api_smoke_type),
            combat_ration: battle.api_combat_ration,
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
            e_nowhps: Some(wrap_hps([battle.api_e_nowhps, battle.api_e_nowhps_combined].concat())),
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
            .map(|cells| *cells.last().unwrap_or(&0))
            .unwrap_or(0);

        let battle_order: Vec<BattleType> = kc_api_interface::battle_order_checked![
            BattleType::FriendlyForceAttack(()),
            BattleType::MidnightHougeki(()),
        ];

        let escape_idx_combined: Option<Vec<i64>> = calc_escape_idx(battle.api_escape_idx, None);

        let mut ret = Self(Battle {
            battle_order: Some(battle_order),
            timestamp: None,
            midnight_timestamp: Some(Local::now().timestamp()),
            cell_id: cell_no,
            deck_id: Some(battle.api_deck_id),
            formation: Some(battle.api_formation),
            enemy_ship_id: Some([battle.api_ship_ke, battle.api_ship_ke_combined].concat()),
            e_lv: Some([battle.api_ship_lv, battle.api_ship_lv_combined].concat()),
            e_params: Some([battle.api_e_param, battle.api_e_param_combined].concat()),
            f_params: Some(battle.api_f_param),
            e_slot: Some([battle.api_e_slot, battle.api_e_slot_combined].concat()),
            e_hp_max: Some(wrap_hps([battle.api_e_maxhps, battle.api_e_maxhps_combined].concat())),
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
            midnight_f_nowhps: Some(wrap_hps(battle.api_f_nowhps)),
            midnight_e_nowhps: Some(wrap_hps([battle.api_e_nowhps, battle.api_e_nowhps_combined].concat())),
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
            .map(|cells| *cells.last().unwrap_or(&0))
            .unwrap_or(0);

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
            f_params: Some([battle.api_f_param, battle.api_f_param_combined].concat()),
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
            combat_ration: battle.api_combat_ration,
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
            f_nowhps: Some(wrap_hps([battle.api_f_nowhps, battle.api_f_nowhps_combined].concat())),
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
            .map(|cells| *cells.last().unwrap_or(&0))
            .unwrap_or(0);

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
            f_params: Some([battle.api_f_param, battle.api_f_param_combined].concat()),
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
            combat_ration: battle.api_combat_ration,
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
            f_nowhps: Some(wrap_hps([battle.api_f_nowhps, battle.api_f_nowhps_combined].concat())),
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
            .map(|cells| *cells.last().unwrap_or(&0))
            .unwrap_or(0);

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
            enemy_ship_id: Some([battle.api_ship_ke, battle.api_ship_ke_combined].concat()),
            e_lv: Some([battle.api_ship_lv, battle.api_ship_lv_combined].concat()),
            e_params: Some([battle.api_e_param, battle.api_e_param_combined].concat()),
            f_params: Some([battle.api_f_param, battle.api_f_param_combined].concat()),
            e_slot: Some([battle.api_e_slot, battle.api_e_slot_combined].concat()),
            e_hp_max: Some(wrap_hps([battle.api_e_maxhps, battle.api_e_maxhps_combined].concat())),
            e_combined_flag: Some(1),
            f_total_damages: None,
            e_total_damages: None,
            friend_total_damages: None,
            midnight_f_total_damages: None,
            midnight_e_total_damages: None,
            reconnaissance: Some(battle.api_search),
            escape_idx: escape_idx_combined,
            smoke_type: Some(battle.api_smoke_type),
            combat_ration: battle.api_combat_ration,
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
            f_nowhps: Some(wrap_hps([battle.api_f_nowhps, battle.api_f_nowhps_combined].concat())),
            e_nowhps: Some(wrap_hps([battle.api_e_nowhps, battle.api_e_nowhps_combined].concat())),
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
            .map(|cells| *cells.last().unwrap_or(&0))
            .unwrap_or(0);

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
            enemy_ship_id: Some([battle.api_ship_ke, battle.api_ship_ke_combined].concat()),
            e_lv: Some([battle.api_ship_lv, battle.api_ship_lv_combined].concat()),
            e_params: Some([battle.api_e_param, battle.api_e_param_combined].concat()),
            f_params: Some([battle.api_f_param, battle.api_f_param_combined].concat()),
            e_slot: Some([battle.api_e_slot, battle.api_e_slot_combined].concat()),
            e_hp_max: Some(wrap_hps([battle.api_e_maxhps, battle.api_e_maxhps_combined].concat())),
            e_combined_flag: Some(1),
            f_total_damages: None,
            e_total_damages: None,
            friend_total_damages: None,
            midnight_f_total_damages: None,
            midnight_e_total_damages: None,
            reconnaissance: Some(battle.api_search),
            escape_idx: escape_idx_combined,
            smoke_type: Some(battle.api_smoke_type),
            combat_ration: battle.api_combat_ration,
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
            f_nowhps: Some(wrap_hps([battle.api_f_nowhps, battle.api_f_nowhps_combined].concat())),
            e_nowhps: Some(wrap_hps([battle.api_e_nowhps, battle.api_e_nowhps_combined].concat())),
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
        // let air_base_air_attacks: Option<AirBaseAirAttacks> = airbattle
        //     .api_air_base_attack
        //     .map(|air_base_air_attack| air_base_air_attack.into());
        let air_base_air_attacks: Option<AirBaseAirAttacks> = None;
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
            .map(|cells| *cells.last().unwrap_or(&0))
            .unwrap_or(0);

        let battle_order: Vec<BattleType> = kc_api_interface::battle_order_checked![
            BattleType::AirBaseAirAttack(()),
            BattleType::OpeningAirAttack(0),
        ];

        let escape_idx_combined: Option<Vec<i64>> =
            calc_escape_idx(airbattle.api_escape_idx, airbattle.api_escape_idx_combined);

        let e_combined_flag: i64 = if airbattle.api_ship_ke_combined.is_some()
            || airbattle.api_ship_lv_combined.is_some()
            || airbattle.api_e_param_combined.is_some()
            || airbattle.api_e_slot_combined.is_some()
            || airbattle.api_e_maxhps_combined.is_some()
            || airbattle.api_e_nowhps_combined.is_some()
        {
            1
        } else {
            0
        };
        let enemy_ship_id: Vec<i64> =
            merge_optional_vec(airbattle.api_ship_ke, airbattle.api_ship_ke_combined);
        let e_lv: Vec<i64> = merge_optional_vec(airbattle.api_ship_lv, airbattle.api_ship_lv_combined);
        let e_params: Vec<Vec<i64>> =
            merge_optional_vec(airbattle.api_e_param, airbattle.api_e_param_combined);
        let e_slot: Vec<Vec<i64>> =
            merge_optional_vec(airbattle.api_e_slot, airbattle.api_e_slot_combined);
        let e_hp_max: Vec<i64> =
            merge_optional_vec(airbattle.api_e_maxhps, airbattle.api_e_maxhps_combined);
        let e_nowhps: Vec<i64> =
            merge_optional_vec(airbattle.api_e_nowhps, airbattle.api_e_nowhps_combined);

        let mut ret = Self(Battle {
            battle_order: Some(battle_order),
            timestamp: Some(Local::now().timestamp()),
            midnight_timestamp: None,
            cell_id: cell_no,
            deck_id: Some(airbattle.api_deck_id),
            formation: Some(airbattle.api_formation),
            enemy_ship_id: Some(enemy_ship_id),
            e_lv: Some(e_lv),
            e_params: Some(e_params),
            f_params: Some([airbattle.api_f_param, airbattle.api_f_param_combined].concat()),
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
            f_nowhps: Some(wrap_hps([airbattle.api_f_nowhps, airbattle.api_f_nowhps_combined].concat())),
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
            .map(|cells| *cells.last().unwrap_or(&0))
            .unwrap_or(0);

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
            f_params: Some([battle.api_f_param, battle.api_f_param_combined].concat()),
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
            midnight_f_nowhps: Some(wrap_hps([battle.api_f_nowhps, battle.api_f_nowhps_combined].concat())),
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
            .map(|cells| *cells.last().unwrap_or(&0))
            .unwrap_or(0);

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
            formation: Some(battle.api_formation),
            enemy_ship_id: Some(battle.api_ship_ke),
            e_lv: Some(battle.api_ship_lv),
            e_params: Some(battle.api_e_param),
            f_params: Some([battle.api_f_param, battle.api_f_param_combined].concat()),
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
            midnight_f_nowhps: Some(wrap_hps([battle.api_f_nowhps, battle.api_f_nowhps_combined].concat())),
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
    use super::merge_optional_vec;

    #[test]
    fn merge_optional_vec_keeps_base_when_extra_none() {
        let merged = merge_optional_vec(vec![1, 2, 3], None);
        assert_eq!(merged, vec![1, 2, 3]);
    }

    #[test]
    fn merge_optional_vec_appends_when_extra_present() {
        let merged = merge_optional_vec(vec![1, 2, 3], Some(vec![4, 5]));
        assert_eq!(merged, vec![1, 2, 3, 4, 5]);
    }
}
