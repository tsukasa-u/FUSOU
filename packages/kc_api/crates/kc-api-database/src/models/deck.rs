use apache_avro::AvroSchema;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::models::env_info::EnvInfoId;
use crate::models::ship::EnemyShip;
use crate::models::ship::EnemyShipId;
use crate::models::ship::EnemyShipProps;
use crate::models::ship::FriendShip;
use crate::models::ship::FriendShipId;
use crate::models::ship::FriendShipProps;
use crate::models::ship::OwnShip;
use crate::models::ship::OwnShipId;
use crate::models::unpack_interface;
use crate::table::PortTable;
use kc_api_interface::deck_port::DeckPorts;
#[cfg(schema_since = "0.6.1")]
use kc_api_interface::mst_mission::MstMissions;
#[cfg(schema_since = "0.7.0")]
use kc_api_interface::mst_ship::MstShips;
#[cfg(schema_since = "0.7.0")]
use kc_api_interface::mst_slot_item::MstSlotItems;
use kc_api_interface::ship::Ships;

use register_trait::{FieldSizeChecker, TraitForDecode, TraitForEncode};

pub type OwnDeckId = Uuid;
pub type SupportDeckId = Uuid;
pub type EnemyDeckId = Uuid;
pub type FriendDeckId = Uuid;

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
pub struct OwnDeck {
    pub env_uuid: EnvInfoId,
    pub uuid: OwnDeckId,
    pub ship_ids: Option<OwnShipId>,
    pub combined_flag: Option<i32>,
    #[cfg(schema_since = "0.5.0")]
    pub chart_seiku_value: Option<i32>,
    #[cfg(schema_since = "0.5.0")]
    pub chart_tp_value: Option<i32>,
}

impl OwnDeck {
    pub fn new_ret_option(
        ts: uuid::Timestamp,
        uuid: Uuid,
        data: i64,
        table: &mut PortTable,
        env_uuid: EnvInfoId,
        cashe: bool,
    ) -> Option<()> {
        let decks = DeckPorts::load();
        let Some(deck) = decks.deck_ports.get(&data) else {
            tracing::warn!("OwnDeck::new: deck not found for id {data}");
            return None;
        };

        unpack_interface!(deck => kc_api_interface::deck_port::DeckPort {
            use: [
                ship,
                #[cfg(schema_since = "0.5.0")]
                chart_seiku_value,
                #[cfg(schema_since = "0.5.0")]
                chart_tp_value,
            ],
            ignore: [
                id,      // deck slot index (1..=4) already used as lookup key
                name,    // user-chosen fleet name (PII)
                mission, // sortie fleet is not on an expedition (support missions live on SupportDeck)
                #[cfg(schema_until = "0.5.0")]
                chart_seiku_value,
                #[cfg(schema_until = "0.5.0")]
                chart_tp_value,
            ],
        });

        let ships = Ships::load();
        let new_ship_ids = Uuid::new_v7(ts);
        let has_ship = ship.as_deref().is_some_and(|ship_ids| {
            ship_ids
                .iter()
                .enumerate()
                .fold(false, |has_any, (ship_id_index, ship_id)| {
                    let Some(ship) = ships.ships.get(ship_id) else {
                        if *ship_id == -1 {
                            tracing::debug!("OwnDeck::new: empty slot for id {}", ship_id);
                        } else {
                            tracing::warn!("OwnDeck::new: ship not found for id {}", ship_id);
                        }
                        return has_any;
                    };
                    let ship_id = ship.id;
                    has_any
                        | OwnShip::new_ret_option(
                            ts,
                            new_ship_ids,
                            ship_id,
                            table,
                            env_uuid,
                            ship_id_index,
                            cashe,
                        )
                        .is_some()
                })
        });
        let new_ship_ids_wrap = has_ship.then_some(new_ship_ids);

        let new_data = Self {
            env_uuid,
            uuid,
            ship_ids: new_ship_ids_wrap,
            combined_flag: decks.combined_flag.map(|flag| flag as i32),
            #[cfg(schema_since = "0.5.0")]
            chart_seiku_value: chart_seiku_value.map(|v| v as i32),
            #[cfg(schema_since = "0.5.0")]
            chart_tp_value: chart_tp_value.map(|v| v as i32),
        };

        table.own_deck.push(new_data);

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
pub struct SupportDeck {
    pub env_uuid: EnvInfoId,
    pub uuid: SupportDeckId,
    pub ship_ids: Option<OwnShipId>,
    #[cfg(schema_since = "0.5.0")]
    pub chart_seiku_value: Option<i32>,
    #[cfg(schema_since = "0.5.0")]
    pub chart_tp_value: Option<i32>,
    #[cfg(schema_since = "0.6.1")]
    pub support_mission_id: Option<i32>,
}

#[cfg(schema_since = "0.6.1")]
fn resolve_support_mission_id(mission: &[i64], mst_missions: &MstMissions) -> Option<i32> {
    let state = mission.first().copied().unwrap_or(0);
    let mission_id = mission.get(1).copied().unwrap_or(0);
    if !matches!(state, 1 | 2) || !mst_missions.is_support_mission(mission_id) {
        return None;
    }
    i32::try_from(mission_id).ok()
}

impl SupportDeck {
    pub fn new_ret_option(
        ts: uuid::Timestamp,
        uuid: Uuid,
        data: i64,
        table: &mut PortTable,
        env_uuid: EnvInfoId,
        cashe: bool,
    ) -> Option<()> {
        let decks = if cashe {
            let cached = DeckPorts::load_cashe();
            if cached.deck_ports.is_empty() {
                DeckPorts::load()
            } else {
                cached
            }
        } else {
            DeckPorts::load()
        };
        let Some(deck) = decks.deck_ports.get(&data) else {
            tracing::warn!("SupportDeck::new: deck not found for id {data}");
            return None;
        };

        unpack_interface!(deck => kc_api_interface::deck_port::DeckPort {
            use: [
                ship,
                #[cfg(schema_since = "0.5.0")]
                chart_seiku_value,
                #[cfg(schema_since = "0.5.0")]
                chart_tp_value,
                #[cfg(schema_since = "0.6.1")]
                mission,
            ],
            ignore: [
                id,   // deck slot index (1..=4) already used as lookup key
                name, // user-chosen fleet name (PII)
                #[cfg(schema_until = "0.5.0")]
                chart_seiku_value,
                #[cfg(schema_until = "0.5.0")]
                chart_tp_value,
                #[cfg(schema_until = "0.6.1")]
                mission,
            ],
        });

        let ships = if cashe {
            let cached = Ships::load_cashe();
            if cached.ships.is_empty() {
                Ships::load()
            } else {
                cached
            }
        } else {
            Ships::load()
        };
        let new_ship_ids = Uuid::new_v7(ts);
        let has_ship = ship.as_deref().is_some_and(|ship_ids| {
            ship_ids
                .iter()
                .enumerate()
                .fold(false, |has_any, (ship_id_index, ship_id)| {
                    let Some(ship) = ships.ships.get(ship_id) else {
                        if *ship_id == -1 {
                            tracing::debug!("SupportDeck::new: empty slot for id {}", ship_id);
                        } else {
                            tracing::warn!("SupportDeck::new: ship not found for id {}", ship_id);
                        }
                        return has_any;
                    };
                    let ship_id = ship.id;
                    has_any
                        | OwnShip::new_ret_option(
                            ts,
                            new_ship_ids,
                            ship_id,
                            table,
                            env_uuid,
                            ship_id_index,
                            cashe,
                        )
                        .is_some()
                })
        });
        let new_ship_ids_wrap = has_ship.then_some(new_ship_ids);

        #[cfg(schema_since = "0.6.1")]
        let support_mission_id = resolve_support_mission_id(mission, &MstMissions::load());

        let new_data = Self {
            env_uuid,
            uuid,
            ship_ids: new_ship_ids_wrap,
            #[cfg(schema_since = "0.5.0")]
            chart_seiku_value: chart_seiku_value.map(|v| v as i32),
            #[cfg(schema_since = "0.5.0")]
            chart_tp_value: chart_tp_value.map(|v| v as i32),
            #[cfg(schema_since = "0.6.1")]
            support_mission_id,
        };

        table.support_deck.push(new_data);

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
pub struct EnemyDeck {
    pub env_uuid: EnvInfoId,
    pub uuid: EnemyDeckId,
    pub ship_ids: Option<EnemyShipId>,
    #[cfg(schema_since = "0.5.0")]
    pub combined_flag: Option<i32>,
}

#[cfg(schema_since = "0.7.0")]
fn is_submarine_stype(stype: i32) -> bool {
    matches!(stype, 13 | 14)
}

#[cfg(schema_since = "0.7.0")]
fn is_carrier_stype(stype: i32) -> bool {
    matches!(stype, 7 | 11 | 18)
}

#[cfg(schema_since = "0.7.0")]
fn is_torpedo_slot_or_unknown(slot_mst_id: i64, mst_slots: &MstSlotItems) -> bool {
    let Ok(id) = i32::try_from(slot_mst_id) else {
        return true;
    };
    let Some(item) = mst_slots.mst_slot_items.get(&id) else {
        // Fail closed when master equipment metadata is unavailable so a torpedo
        // slot cannot be misclassified as a shelling CutinStatusBox attack.
        return true;
    };
    item.r#type
        .get(2)
        .copied()
        .is_none_or(|equip_type| matches!(equip_type, 5 | 32))
}

/// Returns per-slot submarine status (`Some(true)` = SS/SSV, `Some(false)` = surface ship,
/// `None` = ship/master unavailable) for the friendly fleet. Deck 1 is padded to 6 slots
/// before appending deck 2 in combined-fleet battles so escort indices align to `6..12`.
#[cfg(schema_since = "0.7.0")]
fn resolve_friendly_submarines(deck_id: Option<i64>, mst_ships: &MstShips) -> Vec<Option<bool>> {
    let Some(deck_id) = deck_id else {
        return Vec::new();
    };
    let decks = {
        let cached = DeckPorts::load_cashe();
        if cached.deck_ports.is_empty() {
            DeckPorts::load()
        } else {
            cached
        }
    };
    let ships = {
        let cached = Ships::load_cashe();
        if cached.ships.is_empty() {
            Ships::load()
        } else {
            cached
        }
    };

    let main_len = decks
        .deck_ports
        .get(&deck_id)
        .and_then(|d| d.ship.as_deref())
        .map_or(0, <[i64]>::len);
    // `deck_port.rs` already concatenates deck 2 onto deck 1 (len > 6) when combined_flag > 0.
    let combined = decks.combined_flag.unwrap_or(0) > 0 && deck_id == 1 && main_len <= 6;
    let mut deck_ids = vec![deck_id];
    if combined {
        deck_ids.push(2);
    }

    let mut is_sub: Vec<Option<bool>> = Vec::new();
    for (fleet_pos, id) in deck_ids.into_iter().enumerate() {
        if fleet_pos == 1 && is_sub.len() < 6 {
            is_sub.resize(6, None);
        }
        let Some(deck) = decks.deck_ports.get(&id) else {
            continue;
        };
        if let Some(ship_ids) = &deck.ship {
            for ship_instance_id in ship_ids {
                if *ship_instance_id <= 0 {
                    is_sub.push(None);
                    continue;
                }
                let sub = ships
                    .ships
                    .get(ship_instance_id)
                    .and_then(|s| s.ship_id)
                    .and_then(|mst_id| i32::try_from(mst_id).ok())
                    .and_then(|mst_id| mst_ships.mst_ships.get(&mst_id))
                    .map(|mst| is_submarine_stype(mst.stype));
                is_sub.push(sub);
            }
        }
    }
    is_sub
}

/// Anti-ground rocket equipment IDs (`PhaseHougeki._hasRocketEffect`, `main.js`).
/// When the defender is an installation (`soku == 0`) and the attacker carries any
/// of these items, `main.js` dispatches `PhaseAttackRocket` with `slot = -1`, so
/// `CutinStatusBox` does NOT open.
#[cfg(schema_since = "0.7.0")]
const ROCKET_EFFECT_SLOT_IDS: &[i64] = &[126, 346, 347, 348, 349];

/// Carrier master ship IDs allowed to perform normal night gunnery shelling in `main.js`
/// (`PhaseHougeki._normal`), which displays `CutinStatusBox` when `yasen_kubo != 1`.
#[cfg(schema_since = "0.7.0")]
const NIGHT_GUNNERY_CARRIER_MST_IDS: &[i32] = &[
    432, 353, 433, 529, 536, 646, 735, 889, 966, 1025, 1030,
];

#[cfg(schema_since = "0.7.0")]
fn resolve_friendly_installations(deck_id: Option<i64>, mst_ships: &MstShips) -> Vec<Option<bool>> {
    let Some(deck_id) = deck_id else {
        return Vec::new();
    };
    let decks = DeckPorts::load();
    let ships = Ships::load();
    let mut is_inst = Vec::new();
    let mut deck_ids = vec![deck_id];
    if decks.combined_flag.unwrap_or(0) > 0 && deck_id == 1 {
        deck_ids.push(2);
    }
    for (fleet_pos, d_id) in deck_ids.into_iter().enumerate() {
        if fleet_pos == 1 && is_inst.len() < 6 {
            is_inst.resize(6, None);
        }
        if let Some(ship_ids) = decks.deck_ports.get(&d_id).and_then(|d| d.ship.as_deref()) {
            for &ship_id in ship_ids {
                if ship_id <= 0 {
                    continue;
                }
                let inst = ships
                    .ships
                    .get(&ship_id)
                    .and_then(|s| s.ship_id)
                    .and_then(|mst_id| i32::try_from(mst_id).ok())
                    .and_then(|id| mst_ships.mst_ships.get(&id))
                    .map(|mst| mst.soku == 0);
                is_inst.push(inst);
            }
        }
    }
    is_inst
}

#[cfg(schema_since = "0.7.0")]
fn has_rocket_effect(
    attacker_slots: Option<&[i64]>,
    defender_is_installation: Option<bool>,
) -> bool {
    if !defender_is_installation.unwrap_or(false) {
        return false;
    }
    attacker_slots.is_some_and(|slots| {
        slots
            .iter()
            .any(|slot_id| ROCKET_EFFECT_SLOT_IDS.contains(slot_id))
    })
}

/// Determines which enemy ship indices displayed `CutinStatusBox` on screen during `battle`,
/// following `main.js` (`CutinAttack` + `CutinDouble1..4` + `_getNormalAttackType`).
///
/// `CutinStatusBox` reveals raw `(lv, karyoku, raisou, taiku, soukou)` and slot category
/// icons (`IconWeapon(slot.iconType)`) ONLY when an enemy executes:
/// - Day `at_type == 2` (`PhaseAttackDouble`) with `(slot1 ?? slot2)` known & non-torpedo
/// - Day `at_type == 0` (`PhaseAttackNormal` / `Kakuza`) with valid `si[0]` & not rocket
/// - Night `sp == 1` (`PhaseAttackDouble`) with `(slot1 ?? slot2)` known & non-torpedo (`_doubleR()` skips cutin)
/// - Night `sp == 1000` (`PhaseAttackSpType4KaTsu`) with valid `si[0]`
/// - Night `sp == 0` (`PhaseAttackNormal` / `Kakuza`, `yasen_kubo != 1`) with valid `si[0]` & not rocket
#[cfg(schema_since = "0.7.0")]
pub(crate) fn collect_enemy_cutin_status_revealed(
    battle: &kc_api_interface::battle::Battle,
) -> std::collections::HashSet<usize> {
    let mut revealed = std::collections::HashSet::new();
    let Some(enemy_ship_ids) = battle.enemy_ship_id.as_deref() else {
        return revealed;
    };

    let mst_ships = MstShips::load();
    let mst_slots = MstSlotItems::load();
    let friendly_is_sub = resolve_friendly_submarines(battle.deck_id, &mst_ships);
    let friendly_is_inst = resolve_friendly_installations(battle.deck_id, &mst_ships);

    let has_known_slot = |slot_id: i64| -> bool {
        slot_id > 0
            && i32::try_from(slot_id)
                .ok()
                .is_some_and(|id| mst_slots.mst_slot_items.contains_key(&id))
    };

    let is_double_status_box = |si_row: &[Option<i64>]| -> bool {
        // In main.js PhaseAttackDouble._double(), `slot = slot1 ?? slot2`.
        // If `slot` is a torpedo (equipTypeSp 5 or 32), `_doubleR()` runs without `_cutin.start()`.
        si_row
            .iter()
            .take(2)
            .flatten()
            .copied()
            .find(|&s| has_known_slot(s))
            .is_some_and(|s| !is_torpedo_slot_or_unknown(s, &mst_slots))
    };

    let is_normal_shelling_status_box = |at_idx: usize,
                                         df_idx: Option<i64>,
                                         si_first: Option<i64>,
                                         is_night: bool,
                                         yasen_kubo: bool,
                                         defenders_is_sub: &[Option<bool>],
                                         defenders_is_inst: &[Option<bool>]|
     -> bool {
        let Some(slot_id) = si_first else {
            return false;
        };
        if slot_id <= 0 {
            return false;
        }
        if is_night && yasen_kubo {
            return false;
        }
        // Fail closed when defender submarine status is unknown so enemy ASW
        // (`PhaseAttackBakurai` / `PhaseAttackKansaiki`, showStatus = false) never leaks.
        let Some(df) = df_idx.and_then(|d| usize::try_from(d).ok()) else {
            return false;
        };
        if defenders_is_sub.get(df).copied().flatten().unwrap_or(true) {
            return false;
        }
        // Fail closed if enemy master ship metadata is unavailable, preventing
        // unverified carriers/submarines from leaking e_params/e_slot.
        let Some(e_mst_id) = enemy_ship_ids
            .get(at_idx)
            .copied()
            .and_then(|id| i32::try_from(id).ok())
        else {
            return false;
        };
        let Some(mst) = mst_ships.mst_ships.get(&e_mst_id) else {
            return false;
        };
        if is_submarine_stype(mst.stype) {
            return false;
        }
        if is_carrier_stype(mst.stype) {
            let is_night_gunnery_abyssal = is_night
                && (NIGHT_GUNNERY_CARRIER_MST_IDS.contains(&e_mst_id)
                    || matches!(mst.name.as_str(), "リコリス棲姫" | "深海海月姫"));
            if !is_night_gunnery_abyssal {
                return false;
            }
        }
        if is_torpedo_slot_or_unknown(slot_id, &mst_slots) {
            return false;
        }
        let attacker_slots = battle
            .e_slot
            .as_deref()
            .and_then(|s| s.get(at_idx))
            .map(Vec::as_slice);
        if has_rocket_effect(
            attacker_slots,
            defenders_is_inst.get(df).copied().flatten(),
        ) {
            return false;
        }
        true
    };

    // Day shelling phases (`Hougeki`)
    if let Some(hougeki_rounds) = battle.hougeki.as_deref() {
        for round in hougeki_rounds.iter().flatten() {
            for i in 0..round.at_list.len() {
                if round.at_eflag.get(i).copied() != Some(1) {
                    continue;
                }
                let Ok(at_idx) = usize::try_from(round.at_list[i]) else {
                    continue;
                };
                let at_type = round.at_type.get(i).copied().unwrap_or(0);
                let si_row = round.si_list.get(i).map_or(&[][..], Vec::as_slice);
                let df_first = round.df_list.get(i).and_then(|d| d.first().copied());
                let shows_box = match at_type {
                    2 => is_double_status_box(si_row),
                    0 => is_normal_shelling_status_box(
                        at_idx,
                        df_first,
                        si_row.first().copied().flatten(),
                        false,
                        false,
                        &friendly_is_sub,
                        &friendly_is_inst,
                    ),
                    _ => false,
                };
                if shows_box {
                    revealed.insert(at_idx);
                }
            }
        }
    }

    // Night shelling phases (`MidnightHougeki` and `FriendlySupportHourai.hougeki`)
    let mut inspect_night = |night: &kc_api_interface::battle::MidnightHougeki,
                             defenders_is_sub: &[Option<bool>],
                             defenders_is_inst: &[Option<bool>]| {
        let Some(at_list) = night.at_list.as_deref() else {
            return;
        };
        let at_eflag = night.at_eflag.as_deref().unwrap_or(&[]);
        let sp_list = night.sp_list.as_deref().unwrap_or(&[]);
        let n_mother_list = night.n_mother_list.as_deref().unwrap_or(&[]);
        let si_list = night.si_list.as_deref().unwrap_or(&[]);
        let df_list = night.df_list.as_deref().unwrap_or(&[]);

        for (i, &at_raw) in at_list.iter().enumerate() {
            if at_eflag.get(i).copied() != Some(1) {
                continue;
            }
            let Ok(at_idx) = usize::try_from(at_raw) else {
                continue;
            };
            let sp = sp_list.get(i).copied().unwrap_or(0);
            let yasen_kubo = n_mother_list.get(i).copied() == Some(1);
            let si_row = si_list.get(i).map_or(&[][..], Vec::as_slice);
            let df_first = df_list.get(i).and_then(|d| d.first().copied());
            let shows_box = match sp {
                1 => is_double_status_box(si_row),
                1000 => si_row.first().copied().flatten().is_some_and(has_known_slot),
                0 => is_normal_shelling_status_box(
                    at_idx,
                    df_first,
                    si_row.first().copied().flatten(),
                    true,
                    yasen_kubo,
                    defenders_is_sub,
                    defenders_is_inst,
                ),
                _ => false,
            };
            if shows_box {
                revealed.insert(at_idx);
            }
        }
    };

    if let Some(midnight) = battle.midnight_hougeki.as_ref() {
        inspect_night(midnight, &friendly_is_sub, &friendly_is_inst);
    }
    if let Some(friendly_attack) = battle.friendly_force_attack.as_ref() {
        if let Some(friendly_night) = friendly_attack.support_hourai.as_ref() {
            let friend_fleet_is_sub: Vec<Option<bool>> = friendly_attack
                .fleet_info
                .ship_id
                .iter()
                .map(|&mst_id| {
                    i32::try_from(mst_id)
                        .ok()
                        .and_then(|id| mst_ships.mst_ships.get(&id))
                        .map(|mst| is_submarine_stype(mst.stype))
                })
                .collect();
            let friend_fleet_is_inst: Vec<Option<bool>> = friendly_attack
                .fleet_info
                .ship_id
                .iter()
                .map(|&mst_id| {
                    i32::try_from(mst_id)
                        .ok()
                        .and_then(|id| mst_ships.mst_ships.get(&id))
                        .map(|mst| mst.soku == 0)
                })
                .collect();
            inspect_night(
                &friendly_night.hougeki,
                &friend_fleet_is_sub,
                &friend_fleet_is_inst,
            );
        }
    }

    revealed
}

/// Determines which NPC friendly reinforcement ship indices displayed `CutinStatusBox`
/// on screen during `PhaseAllyAttack` (`FriendlySupportHourai.hougeki`).
///
/// Mirrors `collect_enemy_cutin_status_revealed` for `at_eflag == 0`: `PhaseAllyAttack._opening`
/// only renders `Banner` (`mst_id`, `nowhp`, `maxhp`), never `lv`, `params`, `slot`, or `slot_ex`.
/// `CutinStatusBox` reveals `lv`, `karyoku..soukou`, and slot `icon_type` (`mst_slotitem.type[3]`)
/// only on qualifying night attacks (`sp == 1` non-torpedo double, `sp == 1000`, or `sp == 0`
/// non-torpedo non-rocket non-ASW shelling).
#[cfg(schema_since = "0.7.0")]
pub(crate) fn collect_friend_cutin_status_revealed(
    battle: &kc_api_interface::battle::Battle,
) -> std::collections::HashSet<usize> {
    let mut revealed = std::collections::HashSet::new();
    let Some(friendly_attack) = battle.friendly_force_attack.as_ref() else {
        return revealed;
    };
    let Some(friendly_night) = friendly_attack.support_hourai.as_ref() else {
        return revealed;
    };
    let night = &friendly_night.hougeki;
    let Some(at_list) = night.at_list.as_deref() else {
        return revealed;
    };

    let mst_ships = MstShips::load();
    let mst_slots = MstSlotItems::load();
    let friend_ship_ids = &friendly_attack.fleet_info.ship_id;
    let friend_slots = &friendly_attack.fleet_info.slot;
    let enemy_ship_ids = battle.enemy_ship_id.as_deref().unwrap_or(&[]);

    let enemy_is_sub: Vec<Option<bool>> = enemy_ship_ids
        .iter()
        .map(|&mst_id| {
            i32::try_from(mst_id)
                .ok()
                .and_then(|id| mst_ships.mst_ships.get(&id))
                .map(|mst| is_submarine_stype(mst.stype))
        })
        .collect();
    let enemy_is_inst: Vec<Option<bool>> = enemy_ship_ids
        .iter()
        .map(|&mst_id| {
            i32::try_from(mst_id)
                .ok()
                .and_then(|id| mst_ships.mst_ships.get(&id))
                .map(|mst| mst.soku == 0)
        })
        .collect();

    let has_known_slot = |slot_id: i64| -> bool {
        slot_id > 0
            && i32::try_from(slot_id)
                .ok()
                .is_some_and(|id| mst_slots.mst_slot_items.contains_key(&id))
    };

    let is_double_status_box = |si_row: &[Option<i64>]| -> bool {
        si_row
            .iter()
            .take(2)
            .flatten()
            .copied()
            .find(|&s| has_known_slot(s))
            .is_some_and(|s| !is_torpedo_slot_or_unknown(s, &mst_slots))
    };

    let at_eflag = night.at_eflag.as_deref().unwrap_or(&[]);
    let sp_list = night.sp_list.as_deref().unwrap_or(&[]);
    let n_mother_list = night.n_mother_list.as_deref().unwrap_or(&[]);
    let si_list = night.si_list.as_deref().unwrap_or(&[]);
    let df_list = night.df_list.as_deref().unwrap_or(&[]);

    for (i, &at_raw) in at_list.iter().enumerate() {
        if at_eflag.get(i).copied() != Some(0) {
            continue;
        }
        let Ok(at_idx) = usize::try_from(at_raw) else {
            continue;
        };
        let sp = sp_list.get(i).copied().unwrap_or(0);
        let yasen_kubo = n_mother_list.get(i).copied() == Some(1);
        let si_row = si_list.get(i).map_or(&[][..], Vec::as_slice);
        let df_first = df_list.get(i).and_then(|d| d.first().copied());
        let shows_box = match sp {
            1 => is_double_status_box(si_row),
            1000 => si_row.first().copied().flatten().is_some_and(has_known_slot),
            0 => {
                let Some(slot_id) = si_row.first().copied().flatten() else {
                    continue;
                };
                if slot_id <= 0 || yasen_kubo {
                    false
                } else if let Some(df) = df_first.and_then(|d| usize::try_from(d).ok()) {
                    if enemy_is_sub.get(df).copied().flatten().unwrap_or(true) {
                        false
                    } else if let Some(mst) = friend_ship_ids
                        .get(at_idx)
                        .copied()
                        .and_then(|id| i32::try_from(id).ok())
                        .and_then(|id| mst_ships.mst_ships.get(&id))
                    {
                        let blocked_carrier = is_carrier_stype(mst.stype)
                            && !(NIGHT_GUNNERY_CARRIER_MST_IDS.contains(&mst.id)
                                || matches!(mst.name.as_str(), "リコリス棲姫" | "深海海月姫"));
                        if is_submarine_stype(mst.stype)
                            || blocked_carrier
                            || is_torpedo_slot_or_unknown(slot_id, &mst_slots)
                        {
                            false
                        } else {
                            let attacker_slots = friend_slots.get(at_idx).map(Vec::as_slice);
                            !has_rocket_effect(
                                attacker_slots,
                                enemy_is_inst.get(df).copied().flatten(),
                            )
                        }
                    } else {
                        false
                    }
                } else {
                    false
                }
            }
            _ => false,
        };
        if shows_box {
            revealed.insert(at_idx);
        }
    }

    revealed
}

#[cfg(schema_since = "0.7.0")]
fn resolve_enemy_slot_icon_types(slots: &[i64], mst_slots: &MstSlotItems) -> Vec<i32> {
    slots
        .iter()
        .copied()
        .filter(|&slot_id| slot_id > 0)
        .map(|slot_id| {
            i32::try_from(slot_id)
                .ok()
                .and_then(|id| mst_slots.mst_slot_items.get(&id))
                .and_then(|item| item.r#type.get(3).copied())
                .unwrap_or(0)
        })
        .collect()
}

impl EnemyDeck {
    #[allow(clippy::unnecessary_wraps)]
    pub fn new_ret_option(
        ts: uuid::Timestamp,
        uuid: Uuid,
        data: &kc_api_interface::battle::Battle,
        table: &mut PortTable,
        env_uuid: EnvInfoId,
    ) -> Option<()> {
        #[cfg(schema_since = "0.7.0")]
        let revealed_enemy_indices = collect_enemy_cutin_status_revealed(data);
        #[cfg(schema_since = "0.7.0")]
        let mst_slots = MstSlotItems::load();

        let new_ship_ids = Uuid::new_v7(ts);
        let has_ship = data.enemy_ship_id.as_deref().is_some_and(|ship_ids| {
            ship_ids
                .iter()
                .enumerate()
                .fold(false, |has_any, (ship_id_index, ship_id)| {
                    let max_hp = data
                        .e_hp_max
                        .as_deref()
                        .and_then(|hp| hp.get(ship_id_index).copied().flatten().map(|v| v as i32));

                    #[cfg(schema_until = "0.7.0")]
                    let (slot_values, param_values) = (
                        data.e_slot.as_deref().map(|slot| {
                            slot[ship_id_index]
                                .iter()
                                .map(|&value| value as i32)
                                .collect()
                        }),
                        data.e_params.as_deref().map(|param| {
                            param[ship_id_index]
                                .iter()
                                .map(|&value| value as i32)
                                .collect()
                        }),
                    );

                    #[cfg(schema_until = "0.7.0")]
                    let lv_value = data
                        .e_lv
                        .as_deref()
                        .and_then(|lv| lv.get(ship_id_index).copied())
                        .map(|v| v as i32);

                    #[cfg(schema_since = "0.7.0")]
                    let (lv_value, slot_values, param_values) =
                        if revealed_enemy_indices.contains(&ship_id_index) {
                            // In main.js, enemy `.level` is ONLY rendered inside CutinStatusBox
                            // (deobfuscated.js L252944), never on BannerInfoEnemy (L261945-262086).
                            let lv = data
                                .e_lv
                                .as_deref()
                                .and_then(|lv| lv.get(ship_id_index).copied())
                                .filter(|&v| v > 0)
                                .map(|v| v as i32);
                            let icon_types = data
                                .e_slot
                                .as_deref()
                                .and_then(|slot| slot.get(ship_id_index))
                                .map(|s| resolve_enemy_slot_icon_types(s, &mst_slots))
                                .filter(|v| !v.is_empty());
                            let params = data
                                .e_params
                                .as_deref()
                                .and_then(|param| param.get(ship_id_index))
                                .map(|p| p.iter().map(|&value| value as i32).collect());
                            (lv, icon_types, params)
                        } else {
                            (None, None, None)
                        };

                    let props: EnemyShipProps = (
                        lv_value,
                        max_hp,
                        max_hp,
                        slot_values,
                        param_values,
                        *ship_id as i32,
                    );
                    has_any
                        | EnemyShip::new_ret_option(
                            ts,
                            new_ship_ids,
                            props,
                            table,
                            env_uuid,
                            ship_id_index,
                        )
                        .is_some()
                })
        });
        let new_ship_ids_wrap = has_ship.then_some(new_ship_ids);

        let new_data = Self {
            env_uuid,
            uuid,
            ship_ids: new_ship_ids_wrap,
            #[cfg(schema_since = "0.5.0")]
            combined_flag: data.e_combined_flag.map(|flag| flag as i32),
        };
        table.enemy_deck.push(new_data);

        Some(())
    }

    #[cfg(schema_since = "0.5.1")]
    #[allow(clippy::unnecessary_wraps)]
    pub fn new_ret_option_from_destruction(
        ts: uuid::Timestamp,
        uuid: Uuid,
        data: &kc_api_interface::cells::DestructionBattle,
        table: &mut PortTable,
        env_uuid: EnvInfoId,
    ) -> Option<()> {
        let new_ship_ids = Uuid::new_v7(ts);
        let has_ship =
            data.ship_ke
                .iter()
                .enumerate()
                .fold(false, |has_any, (ship_id_index, ship_id)| {
                    #[cfg(schema_until = "0.7.0")]
                    let (lv_value, slot_values) = (
                        data.ship_lv
                            .get(ship_id_index)
                            .copied()
                            .map(|value| value as i32),
                        data.e_slot.get(ship_id_index).map(|slot| {
                            slot.iter().map(|&value| value as i32).collect::<Vec<_>>()
                        }),
                    );
                    // Base air raids never display `CutinStatusBox`; enemy lv and slots are not revealed.
                    #[cfg(schema_since = "0.7.0")]
                    let (lv_value, slot_values) = (None, None);

                    let props: EnemyShipProps = (
                        lv_value,
                        data.e_nowhps
                            .get(ship_id_index)
                            .copied()
                            .map(|value| value as i32),
                        data.e_maxhps
                            .get(ship_id_index)
                            .copied()
                            .map(|value| value as i32),
                        slot_values,
                        None,
                        *ship_id as i32,
                    );
                    has_any
                        | EnemyShip::new_ret_option(
                            ts,
                            new_ship_ids,
                            props,
                            table,
                            env_uuid,
                            ship_id_index,
                        )
                        .is_some()
                });

        let new_ship_ids_wrap = has_ship.then_some(new_ship_ids);

        let new_data = Self {
            env_uuid,
            uuid,
            ship_ids: new_ship_ids_wrap,
            #[cfg(schema_since = "0.5.0")]
            combined_flag: None,
        };

        table.enemy_deck.push(new_data);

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
pub struct FriendDeck {
    pub env_uuid: EnvInfoId,
    pub uuid: FriendDeckId,
    pub ship_ids: Option<FriendShipId>,
}

impl FriendDeck {
    pub fn new_ret_option(
        ts: uuid::Timestamp,
        uuid: Uuid,
        battle: &kc_api_interface::battle::Battle,
        table: &mut PortTable,
        env_uuid: EnvInfoId,
    ) -> Option<()> {
        let friendly_attack = battle.friendly_force_attack.as_ref()?;
        let data = &friendly_attack.fleet_info;

        unpack_interface!(data => kc_api_interface::battle::FriendlyForceInfo {
            use: [
                #[cfg(schema_until = "0.7.0")]
                slot_ex,
                max_hps,
                ship_id,
                params,
                ship_lv,
                now_hps,
                slot,
            ],
            ignore: [
                #[cfg(schema_since = "0.7.0")]
                slot_ex, // CutinStatusBox never renders reinforcement slot_ex on screen
            ],
        });

        #[cfg(schema_since = "0.7.0")]
        let revealed_friend_indices = collect_friend_cutin_status_revealed(battle);
        #[cfg(schema_since = "0.7.0")]
        let mst_slots = MstSlotItems::load();

        let new_ship_ids = Uuid::new_v7(ts);
        let has_ship =
            ship_id
                .iter()
                .enumerate()
                .fold(false, |has_any, (ship_id_index, ship_id)| {
                    let now_hp = now_hps.get(ship_id_index).copied().map(|v| v as i32);
                    let max_hp = max_hps.get(ship_id_index).copied().map(|v| v as i32);

                    #[cfg(schema_until = "0.7.0")]
                    let (lv_value, slot_values, slot_ex_value, param_values) = (
                        ship_lv.get(ship_id_index).copied().map(|v| v as i32),
                        slot.get(ship_id_index)
                            .map(|s| s.iter().map(|&value| value as i32).collect()),
                        slot_ex.get(ship_id_index).copied().map(|v| v as i32),
                        params
                            .get(ship_id_index)
                            .map(|p| p.iter().map(|&value| value as i32).collect()),
                    );

                    #[cfg(schema_since = "0.7.0")]
                    let (lv_value, slot_values, slot_ex_value, param_values) =
                        if revealed_friend_indices.contains(&ship_id_index) {
                            let lv = ship_lv
                                .get(ship_id_index)
                                .copied()
                                .filter(|&v| v > 0)
                                .map(|v| v as i32);
                            let icon_types = slot
                                .get(ship_id_index)
                                .map(|s| resolve_enemy_slot_icon_types(s, &mst_slots))
                                .filter(|v| !v.is_empty());
                            let p = params
                                .get(ship_id_index)
                                .map(|vals| vals.iter().map(|&value| value as i32).collect());
                            (lv, icon_types, None, p)
                        } else {
                            (None, None, None, None)
                        };

                    let friend_props: FriendShipProps = (
                        lv_value,
                        now_hp,
                        max_hp,
                        slot_values,
                        slot_ex_value,
                        param_values,
                        *ship_id as i32,
                    );
                    has_any
                        | FriendShip::new_ret_option(
                            ts,
                            new_ship_ids,
                            friend_props,
                            table,
                            env_uuid,
                            ship_id_index,
                        )
                        .is_some()
                });
        let new_ship_ids_wrap = has_ship.then_some(new_ship_ids);

        let new_data = Self {
            env_uuid,
            uuid,
            ship_ids: new_ship_ids_wrap,
        };
        table.friend_deck.push(new_data);

        Some(())
    }
}

#[cfg(schema_since = "0.7.0")]
fn build_canonical_slot_by_icon_type(
    mst_slots: &MstSlotItems,
) -> std::collections::HashMap<i32, i64> {
    let mut canonical: std::collections::HashMap<i32, i64> = std::collections::HashMap::new();
    for (&slot_id, item) in &mst_slots.mst_slot_items {
        if let Some(&icon_type) = item.r#type.get(3) {
            if icon_type > 0 {
                let candidate = i64::from(slot_id);
                canonical
                    .entry(icon_type)
                    .and_modify(|cur| {
                        if candidate < *cur {
                            *cur = candidate;
                        }
                    })
                    .or_insert(candidate);
            }
        }
    }
    canonical
}

#[cfg(schema_since = "0.7.0")]
fn canonicalize_slots_to_icon_representatives(
    slots: &mut [i64],
    mst_slots: &MstSlotItems,
    canonical_by_icon: &std::collections::HashMap<i32, i64>,
) {
    for slot_id in slots.iter_mut() {
        if *slot_id <= 0 {
            *slot_id = -1;
            continue;
        }
        let icon_type = i32::try_from(*slot_id)
            .ok()
            .and_then(|id| mst_slots.mst_slot_items.get(&id))
            .and_then(|item| item.r#type.get(3).copied());
        *slot_id = icon_type
            .and_then(|icon| canonical_by_icon.get(&icon).copied())
            .unwrap_or(-1);
    }
}

#[cfg(schema_since = "0.7.0")]
fn mask_air_damage_for_ipc(damage: &mut kc_api_interface::battle::AirDamage) {
    damage.total_plane1 = 0;
    damage.loss_plane1 = 0;
    damage.total_plane2 = 0;
    damage.loss_plane2 = 0;
}

#[cfg(schema_since = "0.7.0")]
fn mask_visible_seiku_for_ipc(seiku: Option<i64>) -> Option<i64> {
    seiku.filter(|v| matches!(v, 1 | 2 | 4))
}

#[cfg(schema_since = "0.7.0")]
fn any_alive_friendly_has_balloon(battle: &kc_api_interface::battle::Battle) -> bool {
    const FRIEND_BALLOON_ID: i64 = 513;
    let Some(deck_id) = battle.deck_id else {
        return false;
    };
    let decks = {
        let cached = DeckPorts::load_cashe();
        if cached.deck_ports.is_empty() {
            DeckPorts::load()
        } else {
            cached
        }
    };
    let ships = {
        let cached = Ships::load_cashe();
        if cached.ships.is_empty() {
            Ships::load()
        } else {
            cached
        }
    };
    let slot_items = kc_api_interface::slot_item::SlotItems::load();
    let mut deck_ids = vec![deck_id];
    if decks.combined_flag.unwrap_or(0) > 0 && deck_id == 1 {
        deck_ids.push(2);
    }
    for (fleet_pos, d_id) in deck_ids.into_iter().enumerate() {
        let Some(ship_ids) = decks.deck_ports.get(&d_id).and_then(|d| d.ship.as_deref()) else {
            continue;
        };
        for (slot_pos, &ship_id) in ship_ids.iter().enumerate() {
            if ship_id <= 0 {
                continue;
            }
            let flat_idx = fleet_pos * 6 + slot_pos;
            let alive = battle
                .f_nowhps
                .as_deref()
                .and_then(|hps| hps.get(flat_idx).copied().flatten())
                .is_none_or(|hp| hp > 0);
            if !alive {
                continue;
            }
            if let Some(ship) = ships.ships.get(&ship_id) {
                let mut eq_ids: Vec<i64> = ship.slot.clone().unwrap_or_default();
                if let Some(ex) = ship.slot_ex {
                    if ex > 0 {
                        eq_ids.push(ex);
                    }
                }
                if eq_ids.into_iter().any(|eq_id| {
                    slot_items
                        .slot_items
                        .get(&eq_id)
                        .is_some_and(|item| item.slotitem_id == FRIEND_BALLOON_ID)
                }) {
                    return true;
                }
            }
        }
    }
    false
}

/// Applies `schema_v0_7_0` screen-only masking rules to a cloned `Battle` before
/// emitting it over Tauri IPC to the live `FUSOU-APP` WebView.
///
/// Mirrors the Avro DB masking rules:
/// - Enemy and NPC friendly reinforcement `lv`, `params`, and `slot` are revealed
///   ONLY for ships that actually opened `CutinStatusBox`, with revealed slots
///   canonicalized to a category-representative item (preserving `icon_type` only)
///   and `slot_ex` always masked.
/// - `reconnaissance[1]` (enemy search result) is masked to `-1`.
/// - `air_superiority` keeps only visible codes `1 | 2 | 4` on `opening_air_attack`
///   and is masked to `None` on LBAS sorties (`air_base_air_attacks`, `air_base_assault`).
/// - Raw aircraft counts/losses (`total_plane1/2`, `loss_plane1/2`) are zeroed on all `AirDamage`.
/// - `balloon_flag` is normalized to `1` iff balloons actually launch on screen (day balloon cell
///   with at least one alive friendly `513` or enemy `1640` balloon carrier).
#[cfg(schema_since = "0.7.0")]
pub fn mask_battle_for_screen_only_ipc(battle: &mut kc_api_interface::battle::Battle) {
    let revealed_enemies = collect_enemy_cutin_status_revealed(battle);
    let revealed_friends = collect_friend_cutin_status_revealed(battle);
    let mst_slots = MstSlotItems::load();
    let canonical_by_icon = build_canonical_slot_by_icon_type(&mst_slots);

    // Resolve observable balloon launch state before masking enemy slots.
    if battle.balloon_flag == Some(1) {
        const ENEMY_BALLOON_ID: i64 = 1640;
        let launched = battle.timestamp.is_some()
            && (any_alive_friendly_has_balloon(battle)
                || battle.e_slot.as_deref().is_some_and(|slots| {
                    slots.iter().enumerate().any(|(idx, ship_slots)| {
                        let alive = battle
                            .e_nowhps
                            .as_deref()
                            .and_then(|hps| hps.get(idx).copied().flatten())
                            .is_none_or(|hp| hp > 0);
                        alive && ship_slots.contains(&ENEMY_BALLOON_ID)
                    })
                }));
        if !launched {
            battle.balloon_flag = Some(0);
        }
    }

    // 1. Mask unrevealed enemy ships & canonicalize revealed enemy slots to icon_type representative.
    if let Some(e_lv) = battle.e_lv.as_mut() {
        for (idx, lv) in e_lv.iter_mut().enumerate() {
            if !revealed_enemies.contains(&idx) {
                *lv = -1;
            }
        }
    }
    if let Some(e_params) = battle.e_params.as_mut() {
        for (idx, params) in e_params.iter_mut().enumerate() {
            if !revealed_enemies.contains(&idx) {
                params.fill(-1);
            }
        }
    }
    if let Some(e_slot) = battle.e_slot.as_mut() {
        for (idx, slots) in e_slot.iter_mut().enumerate() {
            if revealed_enemies.contains(&idx) {
                canonicalize_slots_to_icon_representatives(slots, &mst_slots, &canonical_by_icon);
            } else {
                slots.fill(-1);
            }
        }
    }

    // 2. Mask unrevealed NPC friendly reinforcement ships & always mask slot_ex.
    if let Some(friendly_attack) = battle.friendly_force_attack.as_mut() {
        let info = &mut friendly_attack.fleet_info;
        info.slot_ex.fill(-1);
        for (idx, lv) in info.ship_lv.iter_mut().enumerate() {
            if !revealed_friends.contains(&idx) {
                *lv = -1;
            }
        }
        for (idx, params) in info.params.iter_mut().enumerate() {
            if !revealed_friends.contains(&idx) {
                params.fill(-1);
            }
        }
        for (idx, slots) in info.slot.iter_mut().enumerate() {
            if revealed_friends.contains(&idx) {
                canonicalize_slots_to_icon_representatives(slots, &mst_slots, &canonical_by_icon);
            } else {
                slots.fill(-1);
            }
        }
    }

    // 3. Mask enemy reconnaissance (`api_search[1]`).
    if let Some(recon) = battle.reconnaissance.as_mut() {
        if let Some(e_recon) = recon.get_mut(1) {
            *e_recon = -1;
        }
    }

    // 4. Mask air superiority & zero raw aircraft count/loss fields across all air phases.
    if let Some(air_waves) = battle.opening_air_attack.as_mut() {
        for air in air_waves.iter_mut().flatten() {
            air.air_superiority = mask_visible_seiku_for_ipc(air.air_superiority);
            mask_air_damage_for_ipc(&mut air.f_damage);
            mask_air_damage_for_ipc(&mut air.e_damage);
        }
    }
    if let Some(air_base_attacks) = battle.air_base_air_attacks.as_mut() {
        for attack in &mut air_base_attacks.attacks {
            attack.air_superiority = None;
            mask_air_damage_for_ipc(&mut attack.f_damage);
            mask_air_damage_for_ipc(&mut attack.e_damage);
        }
    }
    if let Some(assault) = battle.air_base_assault.as_mut() {
        assault.air_superiority = None;
        mask_air_damage_for_ipc(&mut assault.f_damage);
        mask_air_damage_for_ipc(&mut assault.e_damage);
    }
    if let Some(carrier_assault) = battle.carrier_base_assault.as_mut() {
        mask_air_damage_for_ipc(&mut carrier_assault.f_damage);
        mask_air_damage_for_ipc(&mut carrier_assault.e_damage);
    }
    if let Some(support) = battle.support_attack.as_mut() {
        if let Some(air) = support.support_airatack.as_mut() {
            mask_air_damage_for_ipc(&mut air.f_damage);
            mask_air_damage_for_ipc(&mut air.e_damage);
        }
    }
    if let Some(night_support) = battle.night_support_attack.as_mut() {
        if let Some(air) = night_support.airatack.as_mut() {
            mask_air_damage_for_ipc(&mut air.f_damage);
            mask_air_damage_for_ipc(&mut air.e_damage);
        }
    }
}

/// Applies `schema_v0_7_0` screen-only masking rules to a `DestructionBattle` before IPC emission.
#[cfg(schema_since = "0.7.0")]
pub fn mask_destruction_battle_for_screen_only_ipc(
    db: &mut kc_api_interface::cells::DestructionBattle,
) {
    db.ship_lv.fill(-1);
    for slots in &mut db.e_slot {
        slots.fill(-1);
    }
    db.air_base_attack.air_superiority =
        mask_visible_seiku_for_ipc(db.air_base_attack.air_superiority);
    mask_air_damage_for_ipc(&mut db.air_base_attack.f_damage);
    mask_air_damage_for_ipc(&mut db.air_base_attack.e_damage);
}

/// Applies `schema_v0_7_0` screen-only masking rules to a `Cell` before IPC emission.
#[cfg(schema_since = "0.7.0")]
pub fn mask_cell_for_screen_only_ipc(cell: &mut kc_api_interface::cells::Cell) {
    if let Some(db) = cell.destruction_battle.as_mut() {
        mask_destruction_battle_for_screen_only_ipc(db);
    }
}

/// Applies `schema_v0_7_0` screen-only masking rules to `Cells` before IPC emission.
#[cfg(schema_since = "0.7.0")]
pub fn mask_cells_for_screen_only_ipc(cells: &mut kc_api_interface::cells::Cells) {
    for cell in cells.cells.values_mut() {
        mask_cell_for_screen_only_ipc(cell);
    }
    for battle in cells.battles.values_mut() {
        mask_battle_for_screen_only_ipc(battle);
    }
}
