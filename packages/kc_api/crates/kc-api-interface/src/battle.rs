use std::collections::HashMap;

use super::cells::KCS_CELLS;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, TS)]
#[ts(export, export_to = "battle.ts")]
pub enum BattleType {
    AirBaseAssult(()),
    CarrierBaseAssault(()),
    AirBaseAirAttack(()),
    OpeningAirAttack(i64),
    SupportAttack(()),
    OpeningTaisen(()),
    OpeningRaigeki(()),
    Hougeki(i64),
    ClosingRaigeki(()),
    FriendlyForceAttack(()),
    NightSupportAttack(()),
    MidnightHougeki(()),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BattlePhaseKind {
    Day,
    Night,
}

impl BattleType {
    pub const fn phase_kind_is_night(self) -> bool {
        matches!(
            self,
            Self::FriendlyForceAttack(()) | Self::NightSupportAttack(()) | Self::MidnightHougeki(())
        )
    }

    pub const fn phase_kind(self) -> BattlePhaseKind {
        if self.phase_kind_is_night() {
            BattlePhaseKind::Night
        } else {
            BattlePhaseKind::Day
        }
    }

    pub const fn phase_key(self) -> i64 {
        match self {
            Self::AirBaseAssult(()) => 1 << 3,
            Self::CarrierBaseAssault(()) => 2 << 3,
            Self::AirBaseAirAttack(()) => 3 << 3,
            Self::OpeningAirAttack(x) if x >= 0 && x <= 7 => (4 << 3) | x,
            Self::OpeningAirAttack(_) => (4 << 3) | 0b111,
            Self::SupportAttack(()) => 5 << 3,
            Self::OpeningTaisen(()) => 6 << 3,
            Self::OpeningRaigeki(()) => 7 << 3,
            Self::Hougeki(x) if x >= 0 && x <= 7 => (8 << 3) | x,
            Self::Hougeki(_) => (8 << 3) | 0b111,
            Self::ClosingRaigeki(()) => 9 << 3,
            Self::FriendlyForceAttack(()) => 10 << 3,
            Self::NightSupportAttack(()) => 12 << 3,
            Self::MidnightHougeki(()) => 11 << 3,
        }
    }
}

pub const fn battle_order_keys_unique(order: &[BattleType]) -> bool {
    let mut i = 0;
    while i < order.len() {
        let left = order[i].phase_key();
        let mut j = i + 1;
        while j < order.len() {
            if left == order[j].phase_key() {
                return false;
            }
            j += 1;
        }
        i += 1;
    }
    true
}

/// 全フェーズが同一の昼夜区分に属するか検査する。
/// 昼戦フェーズと夜戦フェーズが混在している場合は false を返す。
pub const fn battle_order_phase_kind_consistent(order: &[BattleType]) -> bool {
    if order.is_empty() {
        return true;
    }
    let first_is_night = order[0].phase_kind_is_night();
    let mut i = 1;
    while i < order.len() {
        if order[i].phase_kind_is_night() != first_is_night {
            return false;
        }
        i += 1;
    }
    true
}

#[macro_export]
macro_rules! battle_order_checked {
    ($($phase:expr),+ $(,)?) => {{
        const ORDER: &[$crate::battle::BattleType] = &[$($phase),+];
        const _: () = {
            if !$crate::battle::battle_order_keys_unique(ORDER) {
                panic!("duplicate battle phase keys in battle_order definition");
            }
            if !$crate::battle::battle_order_phase_kind_consistent(ORDER) {
                panic!("mixed day/night battle phases in battle_order definition");
            }
        };
        vec![$($phase),+]
    }};
}

fn has_duplicate_phase_key(order: &[BattleType]) -> bool {
    for (i, left) in order.iter().enumerate() {
        let left_key = left.phase_key();
        if order
            .iter()
            .skip(i + 1)
            .any(|right| right.phase_key() == left_key)
        {
            return true;
        }
    }
    false
}

pub fn merge_battle_order(
    existing: Option<Vec<BattleType>>,
    incoming: Option<Vec<BattleType>>,
) -> Option<Vec<BattleType>> {
    match (existing, incoming) {
        (Some(mut merged), Some(incoming)) => {
            assert!(
                !has_duplicate_phase_key(&merged),
                "duplicate phase keys in existing battle_order"
            );
            assert!(
                !has_duplicate_phase_key(&incoming),
                "duplicate phase keys in incoming battle_order"
            );
            for phase in incoming {
                let key = phase.phase_key();
                if !merged.iter().any(|current| current.phase_key() == key) {
                    merged.push(phase);
                }
            }
            Some(merged)
        }
        (Some(existing), None) => {
            assert!(
                !has_duplicate_phase_key(&existing),
                "duplicate phase keys in existing battle_order"
            );
            Some(existing)
        }
        (None, Some(incoming)) => {
            assert!(
                !has_duplicate_phase_key(&incoming),
                "duplicate phase keys in incoming battle_order"
            );
            Some(incoming)
        }
        (None, None) => None,
    }
}

impl From<BattleType> for i64 {
    fn from(battle_type: BattleType) -> Self {
        battle_type.phase_key()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "battle.ts")]
pub struct Battles {
    pub cells: Vec<i64>,
    pub battles: HashMap<i64, Battle>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "battle.ts")]
pub struct Battle {
    pub battle_order: Option<Vec<BattleType>>,
    pub timestamp: Option<i64>,
    pub midnight_timestamp: Option<i64>,
    pub cell_id: i64,
    pub deck_id: Option<i64>,
    pub formation: Option<Vec<i64>>,
    pub enemy_ship_id: Option<Vec<i64>>,
    pub e_lv: Option<Vec<i64>>,
    pub e_params: Option<Vec<Vec<i64>>>,
    pub f_params: Option<Vec<Vec<i64>>>,
    pub e_slot: Option<Vec<Vec<i64>>>,
    pub e_hp_max: Option<Vec<Option<i64>>>,
    pub e_combined_flag: Option<i64>,
    pub f_total_damages: Option<Vec<i64>>,
    pub e_total_damages: Option<Vec<i64>>,
    pub friend_total_damages: Option<Vec<i64>>,
    pub midnight_f_total_damages: Option<Vec<i64>>,
    pub midnight_e_total_damages: Option<Vec<i64>>,
    pub reconnaissance: Option<Vec<i64>>,
    pub escape_idx: Option<Vec<i64>>,
    pub smoke_type: Option<i64>,
    pub combat_ration: Option<Vec<i64>>,
    pub balloon_flag: Option<i64>,
    pub air_base_assault: Option<AirBaseAssult>,
    pub carrier_base_assault: Option<CarrierBaseAssault>,
    pub air_base_air_attacks: Option<AirBaseAirAttacks>,
    // pub friendly_task_force_attack: Option<FriendlyTaskForceAttack>,
    pub opening_air_attack: Option<Vec<Option<OpeningAirAttack>>>,
    pub support_attack: Option<SupportAttack>,
    pub night_support_attack: Option<NightSupportAttack>,
    pub opening_taisen: Option<OpeningTaisen>,
    pub opening_raigeki: Option<OpeningRaigeki>,
    pub hougeki: Option<Vec<Option<Hougeki>>>,
    pub closing_raigeki: Option<ClosingRaigeki>,
    pub friendly_force_attack: Option<FriendlyForceAttack>,
    pub midnight_flare_pos: Option<Vec<i64>>,
    pub midnight_touchplane: Option<Vec<i64>>,
    pub midnight_hougeki: Option<MidnightHougeki>,
    pub f_nowhps: Option<Vec<Option<i64>>>,
    pub e_nowhps: Option<Vec<Option<i64>>>,
    pub midnight_f_nowhps: Option<Vec<Option<i64>>>,
    pub midnight_e_nowhps: Option<Vec<Option<i64>>>,
    pub battle_result: Option<BattleResult>,
}

impl Battle {
    pub fn escape_accepted(cell_id: i64) -> Self {
        Self {
            battle_order: None,
            timestamp: None,
            midnight_timestamp: None,
            cell_id,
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
            battle_result: Some(BattleResult {
                win_rank: String::new(),
                drop_ship_id: None,
                mvp_ship_indexes: None,
                landing_hp_now: None,
                landing_hp_max: None,
                landing_sub_value: None,
                escape_flag: None,
                escape_idx: None,
                tow_idx: None,
                escape_accepted: Some(true),
            }),
        }
    }

    pub fn add_or(&self) {
        #[inline]
        fn fill_if_none<T: Clone>(dst: &mut Option<T>, src: Option<&T>) {
            if dst.is_none() {
                if let Some(value) = src {
                    *dst = Some(value.clone());
                }
            }
        }

        let mut battles = KCS_CELLS.lock().unwrap();
        if let Some(battle) = battles.battles.get_mut(&self.cell_id) {
            battle.battle_order =
                merge_battle_order(battle.battle_order.take(), self.battle_order.clone());
            battle.timestamp = battle.timestamp.or(self.timestamp);
            battle.midnight_timestamp = battle.midnight_timestamp.or(self.midnight_timestamp);
            battle.deck_id = battle.deck_id.or(self.deck_id);
            fill_if_none(&mut battle.formation, self.formation.as_ref());
            fill_if_none(&mut battle.enemy_ship_id, self.enemy_ship_id.as_ref());
            fill_if_none(&mut battle.e_lv, self.e_lv.as_ref());
            fill_if_none(&mut battle.e_params, self.e_params.as_ref());
            fill_if_none(&mut battle.f_params, self.f_params.as_ref());
            fill_if_none(&mut battle.e_slot, self.e_slot.as_ref());
            fill_if_none(&mut battle.e_hp_max, self.e_hp_max.as_ref());
            battle.e_combined_flag = battle.e_combined_flag.or(self.e_combined_flag);
            fill_if_none(&mut battle.f_total_damages, self.f_total_damages.as_ref());
            fill_if_none(&mut battle.e_total_damages, self.e_total_damages.as_ref());
            fill_if_none(
                &mut battle.friend_total_damages,
                self.friend_total_damages.as_ref(),
            );
            fill_if_none(
                &mut battle.midnight_f_total_damages,
                self.midnight_f_total_damages.as_ref(),
            );
            fill_if_none(
                &mut battle.midnight_e_total_damages,
                self.midnight_e_total_damages.as_ref(),
            );
            fill_if_none(&mut battle.reconnaissance, self.reconnaissance.as_ref());
            fill_if_none(&mut battle.escape_idx, self.escape_idx.as_ref());
            battle.smoke_type = battle.smoke_type.or(self.smoke_type);
            fill_if_none(&mut battle.combat_ration, self.combat_ration.as_ref());
            battle.balloon_flag = battle.balloon_flag.or(self.balloon_flag);
            fill_if_none(
                &mut battle.air_base_assault,
                self.air_base_assault.as_ref(),
            );
            fill_if_none(
                &mut battle.carrier_base_assault,
                self.carrier_base_assault.as_ref(),
            );
            fill_if_none(
                &mut battle.air_base_air_attacks,
                self.air_base_air_attacks.as_ref(),
            );
            fill_if_none(
                &mut battle.opening_air_attack,
                self.opening_air_attack.as_ref(),
            );
            fill_if_none(&mut battle.support_attack, self.support_attack.as_ref());
            fill_if_none(
                &mut battle.night_support_attack,
                self.night_support_attack.as_ref(),
            );
            fill_if_none(&mut battle.opening_taisen, self.opening_taisen.as_ref());
            fill_if_none(&mut battle.opening_raigeki, self.opening_raigeki.as_ref());
            fill_if_none(&mut battle.hougeki, self.hougeki.as_ref());
            fill_if_none(&mut battle.closing_raigeki, self.closing_raigeki.as_ref());
            fill_if_none(
                &mut battle.friendly_force_attack,
                self.friendly_force_attack.as_ref(),
            );
            fill_if_none(
                &mut battle.midnight_flare_pos,
                self.midnight_flare_pos.as_ref(),
            );
            fill_if_none(
                &mut battle.midnight_touchplane,
                self.midnight_touchplane.as_ref(),
            );
            fill_if_none(&mut battle.midnight_hougeki, self.midnight_hougeki.as_ref());
            fill_if_none(&mut battle.f_nowhps, self.f_nowhps.as_ref());
            fill_if_none(&mut battle.e_nowhps, self.e_nowhps.as_ref());
            fill_if_none(&mut battle.midnight_f_nowhps, self.midnight_f_nowhps.as_ref());
            fill_if_none(&mut battle.midnight_e_nowhps, self.midnight_e_nowhps.as_ref());

            match (&mut battle.battle_result, &self.battle_result) {
                (Some(existing), Some(incoming)) => {
                    if existing.win_rank.is_empty() {
                        existing.win_rank.clone_from(&incoming.win_rank);
                    }
                    existing.drop_ship_id = existing.drop_ship_id.or(incoming.drop_ship_id);
                    fill_if_none(
                        &mut existing.mvp_ship_indexes,
                        incoming.mvp_ship_indexes.as_ref(),
                    );
                    existing.landing_hp_now = existing.landing_hp_now.or(incoming.landing_hp_now);
                    existing.landing_hp_max = existing.landing_hp_max.or(incoming.landing_hp_max);
                    existing.landing_sub_value =
                        existing.landing_sub_value.or(incoming.landing_sub_value);
                    existing.escape_flag = existing.escape_flag.or(incoming.escape_flag);
                    fill_if_none(&mut existing.escape_idx, incoming.escape_idx.as_ref());
                    fill_if_none(&mut existing.tow_idx, incoming.tow_idx.as_ref());
                    existing.escape_accepted =
                        incoming.escape_accepted.or(existing.escape_accepted);
                }
                (None, Some(incoming)) => {
                    battle.battle_result = Some(incoming.clone());
                }
                (_, None) => {}
            }
        } else {
            let mut normalized = self.clone();
            normalized.battle_order = merge_battle_order(None, normalized.battle_order.take());
            battles.battles.insert(self.cell_id, normalized);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{
        battle_order_phase_kind_consistent, merge_battle_order, BattlePhaseKind, BattleType,
    };

    fn representative_types() -> Vec<BattleType> {
        vec![
            BattleType::AirBaseAssult(()),
            BattleType::CarrierBaseAssault(()),
            BattleType::AirBaseAirAttack(()),
            BattleType::OpeningAirAttack(0),
            BattleType::SupportAttack(()),
            BattleType::OpeningTaisen(()),
            BattleType::OpeningRaigeki(()),
            BattleType::Hougeki(0),
            BattleType::ClosingRaigeki(()),
            BattleType::FriendlyForceAttack(()),
            BattleType::NightSupportAttack(()),
            BattleType::MidnightHougeki(()),
        ]
    }

    #[test]
    fn battle_type_keys_are_unique() {
        let types = representative_types();
        for (i, left) in types.iter().enumerate() {
            for right in types.iter().skip(i + 1) {
                assert_ne!(
                    i64::from(*left),
                    i64::from(*right),
                    "BattleType key collision: {left:?} and {right:?}"
                );
            }
        }
    }

    #[test]
    fn night_phase_classification_is_explicit() {
        assert_eq!(
            BattleType::NightSupportAttack(()).phase_kind(),
            BattlePhaseKind::Night
        );
        assert_eq!(
            BattleType::MidnightHougeki(()).phase_kind(),
            BattlePhaseKind::Night
        );
        assert_eq!(BattleType::Hougeki(0).phase_kind(), BattlePhaseKind::Day);
    }

    #[test]
    fn merge_battle_order_appends_only_new_phases() {
        let existing = Some(vec![BattleType::Hougeki(0), BattleType::ClosingRaigeki(())]);
        let incoming = Some(vec![
            BattleType::NightSupportAttack(()),
            BattleType::Hougeki(0),
        ]);

        let merged = merge_battle_order(existing, incoming).unwrap();
        let keys: Vec<i64> = merged.into_iter().map(i64::from).collect();

        assert_eq!(
            keys,
            vec![
                i64::from(BattleType::Hougeki(0)),
                i64::from(BattleType::ClosingRaigeki(())),
                i64::from(BattleType::NightSupportAttack(()))
            ]
        );
    }

    #[test]
    fn phase_kind_consistent_rejects_mixed_day_night() {
        // 昼戦フェーズのみ → OK
        assert!(battle_order_phase_kind_consistent(&[
            BattleType::OpeningRaigeki(()),
            BattleType::Hougeki(1),
            BattleType::ClosingRaigeki(()),
        ]));
        // 夜戦フェーズのみ → OK
        assert!(battle_order_phase_kind_consistent(&[
            BattleType::NightSupportAttack(()),
            BattleType::MidnightHougeki(()),
        ]));
        // 昼戦に夜戦を混入 → NG
        assert!(!battle_order_phase_kind_consistent(&[
            BattleType::Hougeki(1),
            BattleType::MidnightHougeki(()),
        ]));
        // 夜戦に昼戦を混入 → NG
        assert!(!battle_order_phase_kind_consistent(&[
            BattleType::NightSupportAttack(()),
            BattleType::Hougeki(0),
        ]));
    }

    #[test]
    fn merge_battle_order_panics_when_existing_has_duplicate_keys() {
        let existing = Some(vec![BattleType::Hougeki(0), BattleType::Hougeki(0)]);

        let result = std::panic::catch_unwind(|| {
            let _ = merge_battle_order(existing, None);
        });

        assert!(result.is_err());
    }

    #[test]
    fn merge_battle_order_panics_when_incoming_has_duplicate_keys() {
        let incoming = Some(vec![
            BattleType::NightSupportAttack(()),
            BattleType::NightSupportAttack(()),
            BattleType::MidnightHougeki(()),
        ]);

        let result = std::panic::catch_unwind(|| {
            let _ = merge_battle_order(None, incoming);
        });

        assert!(result.is_err());
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "battle.ts")]
pub struct BattleResult {
    pub win_rank: String,
    pub drop_ship_id: Option<i64>,
    pub mvp_ship_indexes: Option<Vec<i64>>,
    pub landing_hp_now: Option<i64>,
    pub landing_hp_max: Option<i64>,
    pub landing_sub_value: Option<i64>,
    #[serde(default)]
    #[ts(optional)]
    pub escape_flag: Option<i64>,
    #[serde(default)]
    #[ts(optional)]
    pub escape_idx: Option<Vec<i64>>,
    #[serde(default)]
    #[ts(optional)]
    pub tow_idx: Option<Vec<i64>>,
    #[serde(default)]
    #[ts(optional)]
    pub escape_accepted: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "battle.ts")]
pub struct CarrierBaseAssault {
    pub f_damage: AirDamage,
    pub e_damage: AirDamage,
    pub f_sprite_fly_count: Option<i64>,
    pub e_sprite_fly_count: Option<i64>,
    /// Unique count of sprites completely destroyed (power == 0)
    pub f_sprite_crash_count: Option<i64>,
    pub e_sprite_crash_count: Option<i64>,
    /// Unique count of sprites with partial damage (0 < power < 1)
    pub f_sprite_damage_count: Option<i64>,
    pub e_sprite_damage_count: Option<i64>,
    /// All sprites affected by motion (crashed + damaged)
    pub f_sprite_non_normal_count: Option<i64>,
    pub e_sprite_non_normal_count: Option<i64>,
    /// Deprecated: stage1-only crash counts. Use f_sprite_crash_count instead.
    pub f_sprite_crash_stage1_count: Option<i64>,
    pub f_sprite_crash_stage2_count: Option<i64>,
    pub e_sprite_crash_stage1_count: Option<i64>,
    pub e_sprite_crash_stage2_count: Option<i64>,
    /// Deprecated: stage-specific damage counts. Use f_sprite_damage_count instead.
    pub f_sprite_damage_stage1_count: Option<i64>,
    pub f_sprite_damage_stage2_count: Option<i64>,
    pub e_sprite_damage_stage1_count: Option<i64>,
    pub e_sprite_damage_stage2_count: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "battle.ts")]
pub struct AirBaseAssult {
    pub air_superiority: Option<i64>,
    pub squadron_plane: Vec<i64>,
    pub squadron_count: Vec<i64>,
    pub f_damage: AirDamage,
    pub e_damage: AirDamage,
    pub f_sprite_fly_count: Option<i64>,
    pub e_sprite_fly_count: Option<i64>,
    /// Unique count of sprites completely destroyed (power == 0)
    pub f_sprite_crash_count: Option<i64>,
    pub e_sprite_crash_count: Option<i64>,
    /// Unique count of sprites with partial damage (0 < power < 1)
    pub f_sprite_damage_count: Option<i64>,
    pub e_sprite_damage_count: Option<i64>,
    /// All sprites affected by motion (crashed + damaged)
    pub f_sprite_non_normal_count: Option<i64>,
    pub e_sprite_non_normal_count: Option<i64>,
    /// Deprecated: stage1-only crash counts. Use f_sprite_crash_count instead.
    pub f_sprite_crash_stage1_count: Option<i64>,
    pub f_sprite_crash_stage2_count: Option<i64>,
    pub e_sprite_crash_stage1_count: Option<i64>,
    pub e_sprite_crash_stage2_count: Option<i64>,
    /// Deprecated: stage-specific damage counts. Use f_sprite_damage_count instead.
    pub f_sprite_damage_stage1_count: Option<i64>,
    pub f_sprite_damage_stage2_count: Option<i64>,
    pub e_sprite_damage_stage1_count: Option<i64>,
    pub e_sprite_damage_stage2_count: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "battle.ts")]
pub struct AirBaseAirAttacks {
    pub attacks: Vec<AirBaseAirAttack>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "battle.ts")]
pub struct AirBaseAirAttack {
    pub air_superiority: Option<i64>,
    pub stage_flag: Vec<i64>,
    pub squadron_plane: Option<Vec<Option<i64>>>,
    pub squadron_count: Option<Vec<Option<i64>>>,
    pub base_id: i64,
    pub f_damage: AirDamage,
    pub e_damage: AirDamage,
    pub f_sprite_fly_count: Option<i64>,
    pub e_sprite_fly_count: Option<i64>,
    /// Unique count of sprites completely destroyed (power == 0)
    pub f_sprite_crash_count: Option<i64>,
    pub e_sprite_crash_count: Option<i64>,
    /// Unique count of sprites with partial damage (0 < power < 1)
    pub f_sprite_damage_count: Option<i64>,
    pub e_sprite_damage_count: Option<i64>,
    /// All sprites affected by motion (crashed + damaged)
    pub f_sprite_non_normal_count: Option<i64>,
    pub e_sprite_non_normal_count: Option<i64>,
    // /// Deprecated: stage1-only crash counts. Use f_sprite_crash_count instead.
    // pub f_sprite_crash_stage1_count: Option<i64>,
    // pub f_sprite_crash_stage2_count: Option<i64>,
    // pub e_sprite_crash_stage1_count: Option<i64>,
    // pub e_sprite_crash_stage2_count: Option<i64>,
    // /// Deprecated: stage-specific damage counts. Use f_sprite_damage_count instead.
    // pub f_sprite_damage_stage1_count: Option<i64>,
    // pub f_sprite_damage_stage2_count: Option<i64>,
    // pub e_sprite_damage_stage1_count: Option<i64>,
    // pub e_sprite_damage_stage2_count: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "battle.ts")]
pub struct OpeningAirAttack {
    pub air_superiority: Option<i64>,
    pub air_fire: Option<AirFire>,
    pub f_damage: AirDamage,
    pub e_damage: AirDamage,
    pub f_sprite_fly_count: Option<i64>,
    pub e_sprite_fly_count: Option<i64>,
    /// Unique count of sprites completely destroyed (power == 0)
    pub f_sprite_crash_count: Option<i64>,
    pub e_sprite_crash_count: Option<i64>,
    /// Unique count of sprites with partial damage (0 < power < 1)
    pub f_sprite_damage_count: Option<i64>,
    pub e_sprite_damage_count: Option<i64>,
    /// All sprites affected by motion (crashed + damaged)
    pub f_sprite_non_normal_count: Option<i64>,
    pub e_sprite_non_normal_count: Option<i64>,
    /// Deprecated: stage-specific crash counts. Use f_sprite_crash_count instead.
    pub f_sprite_crash_count_stage1: Option<i64>,
    pub f_sprite_crash_count_stage2: Option<i64>,
    pub e_sprite_crash_count_stage1: Option<i64>,
    pub e_sprite_crash_count_stage2: Option<i64>,
    /// Deprecated: stage-specific damage counts. Use f_sprite_damage_count instead.
    pub f_sprite_damage_count_stage1: Option<i64>,
    pub f_sprite_damage_count_stage2: Option<i64>,
    pub e_sprite_damage_count_stage1: Option<i64>,
    pub e_sprite_damage_count_stage2: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "battle.ts")]
pub struct AirDamage {
    pub plane_from: Option<Vec<i64>>,
    pub touch_plane: Option<i64>,
    /// Raw stage1 aircraft count from the API (`api_stage1.api_f/e_count`).
    /// main.js sprite crash simulation uses this value as the shared `count`
    /// denominator for both stage1 and stage2 damage distribution.
    /// 0 when stage1 data is unavailable.
    pub total_plane1: i64,
    pub loss_plane1: i64,
    /// Raw stage2 aircraft count from the API (`api_stage2.api_f/e_count`).
    /// This is kept for inspection/debugging, but main.js sprite crash simulation
    /// does not use it as the stage2 denominator.
    /// 0 when unavailable.
    pub total_plane2: i64,
    pub loss_plane2: i64,
    pub damages: Option<Vec<f32>>,
    pub cl: Option<Vec<i64>>,
    pub sp: Option<Vec<Option<Vec<i64>>>>,
    pub rai_flag: Option<Vec<Option<i64>>>,
    pub bak_flag: Option<Vec<Option<i64>>>,
    pub protect_flag: Option<Vec<bool>>,
    pub now_hps: Vec<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "battle.ts")]
pub struct AirFire {
    pub use_item: Vec<i64>,
    pub idx: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "battle.ts")]
pub struct OpeningRaigeki {
    pub fdam: Vec<f32>,
    pub edam: Vec<f32>,
    // pub fydam_list_items: Vec<Option<Vec<i64>>>,
    // pub eydam_list_items: Vec<Option<Vec<i64>>>,
    pub frai_list_items: Vec<Option<Vec<i64>>>,
    pub erai_list_items: Vec<Option<Vec<i64>>>,
    pub fcl_list: Vec<i64>,
    pub ecl_list: Vec<i64>,
    pub f_protect_flag: Vec<bool>,
    pub e_protect_flag: Vec<bool>,
    pub f_now_hps: Vec<i64>,
    pub e_now_hps: Vec<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "battle.ts")]
pub struct OpeningTaisen {
    pub at_list: Vec<i64>,
    pub at_type: Vec<i64>,
    pub df_list: Vec<Vec<i64>>,
    pub cl_list: Vec<Vec<i64>>,
    pub damage: Vec<Vec<f32>>,
    pub at_eflag: Vec<i64>,
    pub si_list: Vec<Vec<Option<i64>>>,
    pub protect_flag: Vec<Vec<bool>>,
    pub f_now_hps: Vec<Vec<i64>>,
    pub e_now_hps: Vec<Vec<i64>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "battle.ts")]
pub struct ClosingRaigeki {
    pub fdam: Vec<f32>,
    pub edam: Vec<f32>,
    // pub fydam: Vec<i64>,
    // pub eydam: Vec<i64>,
    pub frai: Vec<i64>,
    pub erai: Vec<i64>,
    pub fcl: Vec<i64>,
    pub ecl: Vec<i64>,
    pub f_protect_flag: Vec<bool>,
    pub e_protect_flag: Vec<bool>,
    pub f_now_hps: Vec<i64>,
    pub e_now_hps: Vec<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "battle.ts")]
pub struct Hougeki {
    pub at_list: Vec<i64>,
    pub at_type: Vec<i64>,
    pub df_list: Vec<Vec<i64>>,
    pub cl_list: Vec<Vec<i64>>,
    pub damage: Vec<Vec<f32>>,
    pub at_eflag: Vec<i64>,
    pub si_list: Vec<Vec<Option<i64>>>,
    pub protect_flag: Vec<Vec<bool>>,
    pub f_now_hps: Vec<Vec<i64>>,
    pub e_now_hps: Vec<Vec<i64>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "battle.ts")]
pub struct MidnightHougeki {
    pub at_list: Option<Vec<i64>>,
    pub df_list: Option<Vec<Vec<i64>>>,
    pub cl_list: Option<Vec<Vec<i64>>>,
    pub damage: Option<Vec<Vec<f32>>>,
    pub at_eflag: Option<Vec<i64>>,
    pub si_list: Option<Vec<Vec<Option<i64>>>>,
    pub sp_list: Option<Vec<i64>>,
    #[serde(default)]
    #[ts(optional)]
    pub n_mother_list: Option<Vec<i64>>,
    pub protect_flag: Option<Vec<Vec<bool>>>,
    pub f_now_hps: Vec<Vec<i64>>,
    pub e_now_hps: Vec<Vec<i64>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "battle.ts")]
pub struct SupportHourai {
    pub cl_list: Vec<i64>,
    pub damage: Vec<f32>,
    pub deck_id: i64,
    pub ship_id: Vec<i64>,
    pub protect_flag: Vec<bool>,
    pub now_hps: Vec<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "battle.ts")]
pub struct SupportAttack {
    pub support_hourai: Option<SupportHourai>,
    pub support_airatack: Option<SupportAiratack>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "battle.ts")]
pub struct NightSupportAttack {
    pub hourai: Option<SupportHourai>,
    pub airatack: Option<SupportAiratack>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "battle.ts")]
pub struct SupportAiratack {
    pub deck_id: i64,
    pub ship_id: Vec<i64>,
    pub f_damage: AirDamage,
    pub e_damage: AirDamage,
    pub f_sprite_fly_count: Option<i64>,
    pub e_sprite_fly_count: Option<i64>,
    pub f_sprite_crash_count: Option<i64>,
    pub e_sprite_crash_count: Option<i64>,
    pub f_sprite_damage_count: Option<i64>,
    pub e_sprite_damage_count: Option<i64>,
    pub f_sprite_non_normal_count: Option<i64>,
    pub e_sprite_non_normal_count: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "battle.ts")]
pub struct FriendlyForceAttack {
    pub fleet_info: FriendlyForceInfo,
    pub support_hourai: Option<FriendlySupportHourai>,
    // pub support_airatack: Option<FriendlySupportAiratack>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "battle.ts")]
pub struct FriendlySupportHourai {
    pub flare_pos: Vec<i64>,
    pub hougeki: MidnightHougeki,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "battle.ts")]
pub struct FriendlyForceInfo {
    pub slot_ex: Vec<i64>,
    pub max_hps: Vec<i64>,
    pub ship_id: Vec<i64>,
    pub params: Vec<Vec<i64>>,
    pub ship_lv: Vec<i64>,
    pub now_hps: Vec<i64>,
    pub slot: Vec<Vec<i64>>,
}

// #[derive(Debug, Clone, Serialize, Deserialize, TS)]
// #[ts(export, export_to = "battle.ts")]
// pub struct FriendlySupportAiratack {
//     pub stage_flag: Vec<i64>,
//     pub f_damage: AirDamage,
//     pub e_damage: AirDamage,
// }
