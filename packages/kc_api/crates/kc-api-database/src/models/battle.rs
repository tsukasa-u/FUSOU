use apache_avro::AvroSchema;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::dedup::DedupCache;
#[cfg(schema_until = "0.6.0")]
use crate::models::airbase::AirBase;
#[cfg(schema_until = "0.6.0")]
use crate::models::airbase::AirBaseId;
use crate::models::deck::EnemyDeck;
use crate::models::deck::EnemyDeckId;
use crate::models::deck::FriendDeck;
use crate::models::deck::FriendDeckId;
#[cfg(schema_until = "0.5.0")]
use crate::models::deck::OwnDeck;
#[cfg(schema_until = "0.5.0")]
use crate::models::deck::OwnDeckId;
use crate::models::deck::SupportDeck;
use crate::models::deck::SupportDeckId;
use crate::models::env_info::EnvInfoId;
use crate::models::unpack_interface;
use crate::table::PortTable;
#[cfg(schema_until = "0.6.0")]
use kc_api_interface::air_base::AirBases;
use kc_api_interface::deck_port::DeckPorts;
use kc_api_interface::ship::Ships;

use register_trait::{FieldSizeChecker, TraitForDecode, TraitForEncode};

pub type BattleId = Uuid;
pub type HougekiListId = Uuid;
pub type HougekiId = Uuid;
pub type MidnightHougekiListId = Uuid;
pub type MidnightHougekiId = Uuid;
pub type OpeningTaisenListId = Uuid;
pub type OpeningTaisenId = Uuid;
pub type ClosingRaigekiId = Uuid;
pub type OpeningRaigekiId = Uuid;
pub type OpeningAirAttackListId = Uuid;
pub type OpeningAirAttackId = Uuid;
pub type AirBaseAirAttackListId = Uuid;
pub type AirBaseAirAttackId = Uuid;
pub type AirBaseAssultId = Uuid;
pub type CarrierBaseAssaultId = Uuid;
pub type SupportHouraiId = Uuid;
#[cfg(schema_since = "0.5.0")]
pub type NightSupportHouraiId = Uuid;
pub type FriendlySupportHouraiId = Uuid;
pub type SupportAirattackId = Uuid;
#[cfg(schema_since = "0.5.0")]
pub type NightSupportAirattackId = Uuid;
pub type FriendlySupportHouraiListId = Uuid;
#[cfg(schema_since = "0.5.0")]
pub type BattleResultId = Uuid;
#[cfg(schema_since = "0.5.1")]
pub type DestructionBattleId = Uuid;

trait IntoI32 {
    type Output;
    fn into_i32(self) -> Self::Output;
}

impl IntoI32 for i64 {
    type Output = i32;

    fn into_i32(self) -> Self::Output {
        self as i32
    }
}

impl IntoI32 for f32 {
    type Output = i32;

    fn into_i32(self) -> Self::Output {
        self as i32
    }
}

impl<T: IntoI32> IntoI32 for Option<T> {
    type Output = Option<T::Output>;

    fn into_i32(self) -> Self::Output {
        self.map(IntoI32::into_i32)
    }
}

impl<T: IntoI32> IntoI32 for Vec<T> {
    type Output = Vec<T::Output>;

    fn into_i32(self) -> Self::Output {
        self.into_iter().map(IntoI32::into_i32).collect()
    }
}

impl<T: Copy + IntoI32> IntoI32 for &[T] {
    type Output = Vec<T::Output>;

    fn into_i32(self) -> Self::Output {
        self.iter().copied().map(IntoI32::into_i32).collect()
    }
}

/// Exhaustively unpacks `[f_formation, e_formation, engagement]` from `api_formation`.
/// Engagement values `<= 0` (e.g. `-1` masked for `sp_midnight` / `ld_airbattle`) map to `None`.
fn unpack_formation(formation: Option<&[i64]>) -> (Option<i32>, Option<i32>, Option<i32>) {
    match formation {
        Some([f, e, engagement, ..]) => (
            Some(*f as i32),
            Some(*e as i32),
            (*engagement > 0).then_some(*engagement as i32),
        ),
        Some([f, e]) => (Some(*f as i32), Some(*e as i32), None),
        Some([f]) => (Some(*f as i32), None, None),
        _ => (None, None, None),
    }
}

/// Exhaustively unpacks `[f_recon, e_recon]` from `api_search`.
fn unpack_reconnaissance(recon: Option<&[i64]>) -> (Option<i32>, Option<i32>) {
    match recon {
        Some([f, e, ..]) => (Some(*f as i32), Some(*e as i32)),
        Some([f]) => (Some(*f as i32), None),
        _ => (None, None),
    }
}

/// Unpacks `[friend_val, enemy_val]` pair filtering sentinel `-1` to `None`.
fn unpack_sentinel_pair(pair: Option<&[i64]>) -> (Option<i32>, Option<i32>) {
    match pair {
        Some([f, e, ..]) => (
            (*f != -1).then_some(*f as i32),
            (*e != -1).then_some(*e as i32),
        ),
        Some([f]) => ((*f != -1).then_some(*f as i32), None),
        _ => (None, None),
    }
}

/// Masks `api_disp_seiku` to screen-visible states per `main.js` `TaskAirWarShowSeiku`:
/// - `1` (制空権確保), `2` (航空優勢), `4` (制空権喪失) -> `Some(v)`
/// - `0` (航空拮抗), `3` (航空劣勢), or unknown -> `None` (no banner shown on screen)
#[cfg(schema_since = "0.7.0")]
fn mask_visible_air_superiority(val: Option<i64>) -> Option<i32> {
    match val {
        Some(v @ (1 | 2 | 4)) => Some(v as i32),
        _ => None,
    }
}

#[cfg(schema_until = "0.6.0")]
fn resolve_airbase_uuid_from_base_no(
    ts: uuid::Timestamp,
    table: &mut PortTable,
    dedup: &mut DedupCache,
    env_uuid: EnvInfoId,
    base_no: i64,
) -> Option<AirBaseId> {
    let air_bases = AirBases::load();
    let air_base = air_bases.bases.get(&base_no.to_string())?;
    dedup.new_ret_uuid("airbase", base_no, ts, |new_uuid| {
        AirBase::new_ret_option(ts, new_uuid, air_base, table, env_uuid, Some(base_no))
    })
}

#[cfg(schema_since = "0.5.1")]
fn flatten_map_squadron_plane(
    map_squadron_plane: Option<std::collections::HashMap<String, Vec<i64>>>,
) -> (Option<Vec<i32>>, Option<Vec<Vec<i32>>>) {
    let Some(map_squadron_plane) = map_squadron_plane else {
        return (None, None);
    };

    let mut entries = map_squadron_plane
        .into_iter()
        .filter_map(|(base_no, planes)| {
            base_no
                .parse::<i32>()
                .ok()
                .map(|parsed_base_no| (parsed_base_no, planes.into_i32()))
        })
        .collect::<Vec<_>>();
    entries.sort_by_key(|(base_no, _)| *base_no);

    if entries.is_empty() {
        return (None, None);
    }

    let (base_nos, squadron_planes): (Vec<_>, Vec<_>) = entries.into_iter().unzip();
    (Some(base_nos), Some(squadron_planes))
}

#[cfg(schema_since = "0.5.1")]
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
pub struct DestructionBattle {
    pub env_uuid: EnvInfoId,
    pub uuid: DestructionBattleId,
    pub index: i32,
    pub cell_no: i32,
    pub f_formation: Option<i32>,
    pub e_formation: Option<i32>,
    #[cfg(schema_since = "0.6.0")]
    pub f_airbase_base_nos: Option<Vec<i32>>,
    #[cfg(schema_until = "0.6.0")]
    pub f_airbase_ids: Option<Vec<Option<AirBaseId>>>,
    pub e_deck_ids: Option<EnemyDeckId>,
    pub f_max_hps: Vec<i32>,
    pub f_total_damages: Option<Vec<i32>>,
    pub e_total_damages: Option<Vec<i32>>,
    pub air_superiority: Option<i32>,
    pub f_plane_from: Option<Vec<i32>>,
    pub f_touch_plane: Option<i32>,
    #[cfg(schema_until = "0.7.0")]
    pub f_loss_plane1: i32,
    #[cfg(schema_until = "0.7.0")]
    pub f_loss_plane2: i32,
    pub f_damages: Option<Vec<i32>>,
    pub f_now_hps: Vec<i32>,
    pub e_plane_from: Option<Vec<i32>>,
    pub e_touch_plane: Option<i32>,
    #[cfg(schema_until = "0.7.0")]
    pub e_loss_plane1: i32,
    #[cfg(schema_until = "0.7.0")]
    pub e_loss_plane2: i32,
    pub e_damages: Option<Vec<i32>>,
    pub e_now_hps: Vec<i32>,
    pub f_sprite_fly_count: Option<i32>,
    pub e_sprite_fly_count: Option<i32>,
    pub f_sprite_crash_count: Option<i32>,
    pub e_sprite_crash_count: Option<i32>,
    pub f_sprite_damage_count: Option<i32>,
    pub e_sprite_damage_count: Option<i32>,
    #[cfg(schema_since = "0.7.0")]
    pub f_sprite_non_normal_count: Option<i32>,
    #[cfg(schema_since = "0.7.0")]
    pub e_sprite_non_normal_count: Option<i32>,
    pub squadron_planes: Option<Vec<Vec<i32>>>,
    pub lost_kind: i32,
}

#[cfg(schema_since = "0.5.1")]
impl DestructionBattle {
    #[allow(clippy::too_many_arguments, clippy::unnecessary_wraps)]
    #[cfg_attr(schema_since = "0.6.0", allow(clippy::needless_pass_by_ref_mut))]
    pub fn new_ret_option(
        ts: uuid::Timestamp,
        uuid: Uuid,
        data: kc_api_interface::cells::DestructionBattle,
        table: &mut PortTable,
        #[cfg_attr(schema_since = "0.6.0", allow(unused_variables))] dedup: &mut DedupCache,
        env_uuid: EnvInfoId,
        index: usize,
        cell_no: i64,
    ) -> Option<()> {
        let e_deck_uuid = Uuid::new_v7(ts);
        let e_deck_ids =
            EnemyDeck::new_ret_option_from_destruction(ts, e_deck_uuid, &data, table, env_uuid)
                .map(|()| e_deck_uuid);

        unpack_interface!(data => kc_api_interface::cells::DestructionBattle {
            use: [
                formation,
                f_maxhps,
                air_base_attack,
                lost_kind,
                f_total_damages,
                e_total_damages,
            ],
            ignore: [
                ship_ke,  // persisted via EnemyDeck::new_ret_option_from_destruction above
                ship_lv,  // persisted via EnemyDeck::new_ret_option_from_destruction above
                e_nowhps, // persisted via EnemyDeck::new_ret_option_from_destruction above
                e_maxhps, // persisted via EnemyDeck::new_ret_option_from_destruction above
                e_slot,   // persisted via EnemyDeck::new_ret_option_from_destruction above
                f_nowhps, // reflected in air_base_attack.f_damage.now_hps
            ],
        });

        unpack_interface!(air_base_attack => kc_api_interface::cells::AirBaseAttack {
            use: [
                air_superiority,
                f_damage,
                e_damage,
                map_squadron_plane,
                f_sprite_fly_count,
                e_sprite_fly_count,
                f_sprite_crash_count,
                e_sprite_crash_count,
                f_sprite_damage_count,
                e_sprite_damage_count,
                #[cfg(schema_since = "0.7.0")]
                f_sprite_non_normal_count,
                #[cfg(schema_since = "0.7.0")]
                e_sprite_non_normal_count,
            ],
            ignore: [
                plane_from, // split into f_damage.plane_from and e_damage.plane_from
                stage_flag, // derivable from stage presence
                #[cfg(schema_until = "0.7.0")]
                f_sprite_non_normal_count,
                #[cfg(schema_until = "0.7.0")]
                e_sprite_non_normal_count,
            ],
        });

        unpack_interface!(f_damage => kc_api_interface::battle::AirDamage {
            use: [
                plane_from: f_plane_from,
                touch_plane: f_touch_plane,
                #[cfg(schema_until = "0.7.0")]
                loss_plane1: f_loss_plane1,
                #[cfg(schema_until = "0.7.0")]
                loss_plane2: f_loss_plane2,
                damages: f_damages,
                now_hps: f_now_hps,
            ],
            ignore: [
                total_plane1, // internal denominator used to compute sprite crash/damage counts
                total_plane2, // internal denominator (unused in main.js)
                #[cfg(schema_since = "0.7.0")]
                loss_plane1,  // raw API plane loss hidden on screen; masked in v0.7.0 in favor of sprite counts
                #[cfg(schema_since = "0.7.0")]
                loss_plane2,  // raw API plane loss hidden on screen; masked in v0.7.0 in favor of sprite counts
                cl,           // base air raid damage has no per-base crit table column
                sp,           // unused in base air raid
                rai_flag,     // unused in base air raid
                bak_flag,     // unused in base air raid
                protect_flag, // air raids have no flagship protect shield
            ],
        });

        unpack_interface!(e_damage => kc_api_interface::battle::AirDamage {
            use: [
                plane_from: e_plane_from,
                touch_plane: e_touch_plane,
                #[cfg(schema_until = "0.7.0")]
                loss_plane1: e_loss_plane1,
                #[cfg(schema_until = "0.7.0")]
                loss_plane2: e_loss_plane2,
                damages: e_damages,
                now_hps: e_now_hps,
            ],
            ignore: [
                total_plane1, // internal denominator used to compute sprite crash/damage counts
                total_plane2, // internal denominator (unused in main.js)
                #[cfg(schema_since = "0.7.0")]
                loss_plane1,  // raw API plane loss hidden on screen; masked in v0.7.0 in favor of sprite counts
                #[cfg(schema_since = "0.7.0")]
                loss_plane2,  // raw API plane loss hidden on screen; masked in v0.7.0 in favor of sprite counts
                cl,           // base air raid enemy stage3 has no crit table column
                sp,           // unused in base air raid
                rai_flag,     // unused in base air raid
                bak_flag,     // unused in base air raid
                protect_flag, // air raids have no flagship protect shield
            ],
        });

        let (f_formation, e_formation, _engagement) = unpack_formation(Some(&formation));
        let f_airbase_nos = (!f_maxhps.is_empty()).then(|| {
            (1..=f_maxhps.len())
                .map(|base_no| base_no as i32)
                .collect::<Vec<_>>()
        });

        #[cfg(schema_until = "0.6.0")]
        let f_airbase_ids = f_airbase_nos.as_ref().map(|base_nos| {
            base_nos
                .iter()
                .map(|base_no| {
                    resolve_airbase_uuid_from_base_no(
                        ts,
                        table,
                        dedup,
                        env_uuid,
                        i64::from(*base_no),
                    )
                })
                .collect::<Vec<_>>()
        });
        #[cfg(schema_since = "0.6.0")]
        let f_airbase_base_nos = f_airbase_nos;
        let (_, squadron_planes) = flatten_map_squadron_plane(map_squadron_plane);

        let new_data = Self {
            env_uuid,
            uuid,
            index: index as i32,
            cell_no: cell_no as i32,
            f_formation,
            e_formation,
            #[cfg(schema_since = "0.6.0")]
            f_airbase_base_nos,
            #[cfg(schema_until = "0.6.0")]
            f_airbase_ids,
            e_deck_ids,
            f_max_hps: f_maxhps.into_i32(),
            f_total_damages: f_total_damages.into_i32(),
            e_total_damages: e_total_damages.into_i32(),
            #[cfg(schema_until = "0.7.0")]
            air_superiority: air_superiority.into_i32(),
            #[cfg(schema_since = "0.7.0")]
            air_superiority: mask_visible_air_superiority(air_superiority),
            f_plane_from: f_plane_from.into_i32(),
            f_touch_plane: f_touch_plane.into_i32(),
            #[cfg(schema_until = "0.7.0")]
            f_loss_plane1: f_loss_plane1 as i32,
            #[cfg(schema_until = "0.7.0")]
            f_loss_plane2: f_loss_plane2 as i32,
            f_damages: f_damages.into_i32(),
            f_now_hps: f_now_hps.into_i32(),
            e_plane_from: e_plane_from.into_i32(),
            e_touch_plane: e_touch_plane.into_i32(),
            #[cfg(schema_until = "0.7.0")]
            e_loss_plane1: e_loss_plane1 as i32,
            #[cfg(schema_until = "0.7.0")]
            e_loss_plane2: e_loss_plane2 as i32,
            e_damages: e_damages.into_i32(),
            e_now_hps: e_now_hps.into_i32(),
            f_sprite_fly_count: f_sprite_fly_count.into_i32(),
            e_sprite_fly_count: e_sprite_fly_count.into_i32(),
            f_sprite_crash_count: f_sprite_crash_count.into_i32(),
            e_sprite_crash_count: e_sprite_crash_count.into_i32(),
            f_sprite_damage_count: f_sprite_damage_count.into_i32(),
            e_sprite_damage_count: e_sprite_damage_count.into_i32(),
            #[cfg(schema_since = "0.7.0")]
            f_sprite_non_normal_count: f_sprite_non_normal_count.into_i32(),
            #[cfg(schema_since = "0.7.0")]
            e_sprite_non_normal_count: e_sprite_non_normal_count.into_i32(),
            squadron_planes,
            lost_kind: lost_kind as i32,
        };

        table.destruction_battle.push(new_data);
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
pub struct HougekiList {
    pub env_uuid: EnvInfoId,
    pub uuid: HougekiListId,
    pub hougeki: Option<HougekiId>,
}

impl HougekiList {
    pub fn new_ret_option(
        ts: uuid::Timestamp,
        uuid: Uuid,
        data: Vec<Option<kc_api_interface::battle::Hougeki>>,
        table: &mut PortTable,
        env_uuid: EnvInfoId,
    ) -> Option<()> {
        if data.iter().all(Option::is_none) {
            return None;
        }

        let new_hougeki = Uuid::new_v7(ts);
        let has_any = data
            .into_iter()
            .enumerate()
            .fold(false, |has_any, (hougeki_index, hougeki)| match hougeki {
                Some(hougeki) => {
                    has_any
                        | Hougeki::new_ret_option(
                            ts,
                            new_hougeki,
                            hougeki,
                            table,
                            env_uuid,
                            hougeki_index,
                        )
                        .is_some()
                }
                None => has_any,
            });
        let new_hougeki_wrap = has_any.then_some(new_hougeki);

        let new_data = Self {
            env_uuid,
            uuid,
            hougeki: new_hougeki_wrap,
        };

        new_data.hougeki?;

        table.hougeki_list.push(new_data);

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
pub struct Hougeki {
    pub env_uuid: EnvInfoId,
    pub uuid: HougekiId,
    pub index_1: i32,
    pub index_2: i32,
    pub at: i32,
    pub at_type: i32,
    pub df: Vec<i32>,
    pub cl: Vec<i32>,
    pub damage: Vec<i32>,
    pub at_eflag: i32,
    pub si: Vec<Option<i32>>,
    pub protect_flag: Vec<bool>,
    pub f_now_hps: Vec<i32>,
    pub e_now_hps: Vec<i32>,
}

impl Hougeki {
    #[allow(clippy::unnecessary_wraps)]
    pub fn new_ret_option(
        _ts: uuid::Timestamp,
        uuid: Uuid,
        data: kc_api_interface::battle::Hougeki,
        table: &mut PortTable,
        env_uuid: EnvInfoId,
        index: usize,
    ) -> Option<()> {
        unpack_interface!(data => kc_api_interface::battle::Hougeki {
            use: [
                at_list,
                at_type,
                df_list,
                cl_list,
                damage,
                at_eflag,
                si_list,
                protect_flag: mut protect_flag,
                f_now_hps,
                e_now_hps,
            ],
        });

        let data_len = at_list.len();
        table.hougeki.reserve(data_len);
        for (i, &at) in at_list.iter().enumerate() {
            let new_data = Self {
                env_uuid,
                uuid,
                index_1: index as i32,
                index_2: i as i32,
                at: at as i32,
                at_type: at_type.get(i).copied().unwrap_or(0) as i32,
                df: df_list
                    .get(i)
                    .map(|v| v.as_slice().into_i32())
                    .unwrap_or_default(),
                cl: cl_list
                    .get(i)
                    .map(|v| v.as_slice().into_i32())
                    .unwrap_or_default(),
                damage: damage
                    .get(i)
                    .map(|v| v.as_slice().into_i32())
                    .unwrap_or_default(),
                at_eflag: at_eflag.get(i).copied().unwrap_or(0) as i32,
                si: si_list
                    .get(i)
                    .map(|v| v.as_slice().into_i32())
                    .unwrap_or_default(),
                protect_flag: protect_flag
                    .get_mut(i)
                    .map(std::mem::take)
                    .unwrap_or_default(),
                f_now_hps: f_now_hps
                    .get(i)
                    .map(|v| v.as_slice().into_i32())
                    .unwrap_or_default(),
                e_now_hps: e_now_hps
                    .get(i)
                    .map(|v| v.as_slice().into_i32())
                    .unwrap_or_default(),
            };

            table.hougeki.push(new_data);
        }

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
pub struct MidnightHougekiList {
    pub env_uuid: EnvInfoId,
    pub uuid: MidnightHougekiListId,
    pub f_flare_pos: Option<i32>,
    pub f_touch_plane: Option<i32>,
    pub e_flare_pos: Option<i32>,
    pub e_touch_plane: Option<i32>,
    pub midnight_hougeki: Option<MidnightHougekiId>,
}

impl MidnightHougekiList {
    pub fn new_ret_option(
        ts: uuid::Timestamp,
        uuid: Uuid,
        midnight_hougeki: Option<kc_api_interface::battle::MidnightHougeki>,
        midnight_flare_pos: Option<&[i64]>,
        midnight_touchplane: Option<&[i64]>,
        table: &mut PortTable,
        env_uuid: EnvInfoId,
    ) -> Option<()> {
        let new_midnight_hougeki = Uuid::new_v7(ts);
        let new_midnight_hougeki_wrap = midnight_hougeki.and_then(|midnight_hougeki| {
            MidnightHougeki::new_ret_option(
                ts,
                new_midnight_hougeki,
                midnight_hougeki,
                table,
                env_uuid,
            )
            .map(|()| new_midnight_hougeki)
        });

        let (f_flare_pos, e_flare_pos) = unpack_sentinel_pair(midnight_flare_pos);
        let (f_touch_plane, e_touch_plane) = unpack_sentinel_pair(midnight_touchplane);

        let new_data = Self {
            env_uuid,
            uuid,
            f_flare_pos,
            f_touch_plane,
            e_flare_pos,
            e_touch_plane,
            midnight_hougeki: new_midnight_hougeki_wrap,
        };

        if new_data.f_flare_pos.is_none()
            && new_data.f_touch_plane.is_none()
            && new_data.e_flare_pos.is_none()
            && new_data.e_touch_plane.is_none()
            && new_data.midnight_hougeki.is_none()
        {
            return None;
        }

        table.midnight_hougeki_list.push(new_data);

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
pub struct MidnightHougeki {
    pub env_uuid: EnvInfoId,
    pub uuid: MidnightHougekiId,
    pub index: i32,
    pub at: Option<i32>,
    #[cfg(schema_since = "0.7.0")]
    pub sp_type: Option<i32>,
    #[cfg(schema_since = "0.7.0")]
    pub is_night_carrier_attack: Option<bool>,
    pub df: Option<Vec<i32>>,
    pub cl: Option<Vec<i32>>,
    pub damage: Option<Vec<i32>>,
    pub at_eflag: Option<i32>,
    pub si: Option<Vec<Option<i32>>>,
    pub protect_flag: Option<Vec<bool>>,
    pub f_now_hps: Option<Vec<i32>>,
    pub e_now_hps: Option<Vec<i32>>,
}

impl MidnightHougeki {
    pub fn new_ret_option(
        _ts: uuid::Timestamp,
        uuid: Uuid,
        data: kc_api_interface::battle::MidnightHougeki,
        table: &mut PortTable,
        env_uuid: EnvInfoId,
    ) -> Option<()> {
        unpack_interface!(data => kc_api_interface::battle::MidnightHougeki {
            use: [
                at_list,
                df_list,
                cl_list,
                damage,
                at_eflag,
                si_list,
                #[cfg(schema_since = "0.7.0")]
                sp_list,
                #[cfg(schema_since = "0.7.0")]
                n_mother_list,
                protect_flag: mut protect_flag,
                f_now_hps,
                e_now_hps,
            ],
            ignore: [
                #[cfg(schema_until = "0.7.0")]
                sp_list,       // added as `sp_type` starting in schema v0.7.0
                #[cfg(schema_until = "0.7.0")]
                n_mother_list, // added as `is_night_carrier_attack` starting in schema v0.7.0
            ],
        });

        let at_list = at_list.as_deref()?;
        table.midnight_hougeki.reserve(at_list.len());
        for (i, &at) in at_list.iter().enumerate() {
            let new_data = Self {
                env_uuid,
                uuid,
                index: i as i32,
                at: Some(at as i32),
                #[cfg(schema_since = "0.7.0")]
                sp_type: sp_list.as_deref().and_then(|v| v.get(i).map(|&x| x as i32)),
                #[cfg(schema_since = "0.7.0")]
                is_night_carrier_attack: n_mother_list
                    .as_deref()
                    .and_then(|v| v.get(i).map(|&x| x == 1)),
                df: df_list
                    .as_deref()
                    .and_then(|v| v.get(i))
                    .map(|v| v.as_slice().into_i32()),
                cl: cl_list
                    .as_deref()
                    .and_then(|v| v.get(i))
                    .map(|v| v.as_slice().into_i32()),
                damage: damage
                    .as_deref()
                    .and_then(|v| v.get(i))
                    .map(|v| v.as_slice().into_i32()),
                at_eflag: at_eflag
                    .as_deref()
                    .and_then(|values| values.get(i))
                    .map(|&v| v as i32),
                si: si_list
                    .as_deref()
                    .and_then(|v| v.get(i))
                    .map(|v| v.as_slice().into_i32()),
                protect_flag: protect_flag
                    .as_deref_mut()
                    .and_then(|x| x.get_mut(i))
                    .map(std::mem::take),
                f_now_hps: f_now_hps.get(i).map(|v| v.as_slice().into_i32()),
                e_now_hps: e_now_hps.get(i).map(|v| v.as_slice().into_i32()),
            };

            table.midnight_hougeki.push(new_data);
        }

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
pub struct OpeningTaisenList {
    pub env_uuid: EnvInfoId,
    pub uuid: OpeningTaisenListId,
    pub opening_taisen: Option<OpeningTaisenId>,
}

impl OpeningTaisenList {
    pub fn new_ret_option(
        ts: uuid::Timestamp,
        uuid: Uuid,
        data: kc_api_interface::battle::OpeningTaisen,
        table: &mut PortTable,
        env_uuid: EnvInfoId,
    ) -> Option<()> {
        let new_opening_taisen = Uuid::new_v7(ts);
        let result = OpeningTaisen::new_ret_option(ts, new_opening_taisen, data, table, env_uuid);
        let new_opening_taisen_wrap = result.map(|()| new_opening_taisen);

        let new_data = Self {
            env_uuid,
            uuid,
            opening_taisen: new_opening_taisen_wrap,
        };

        new_data.opening_taisen?;

        table.opening_taisen_list.push(new_data);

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
pub struct OpeningTaisen {
    pub env_uuid: EnvInfoId,
    pub uuid: OpeningTaisenId,
    pub index: i32,
    pub at: i32,
    pub at_type: i32,
    pub df: Vec<i32>,
    pub cl: Vec<i32>,
    pub damage: Vec<i32>,
    pub at_eflag: i32,
    pub si: Vec<Option<i32>>,
    pub protect_flag: Vec<bool>,
    pub f_now_hps: Vec<i32>,
    pub e_now_hps: Vec<i32>,
}

impl OpeningTaisen {
    #[allow(clippy::unnecessary_wraps)]
    pub fn new_ret_option(
        _ts: uuid::Timestamp,
        uuid: Uuid,
        data: kc_api_interface::battle::OpeningTaisen,
        table: &mut PortTable,
        env_uuid: EnvInfoId,
    ) -> Option<()> {
        unpack_interface!(data => kc_api_interface::battle::OpeningTaisen {
            use: [
                at_list,
                at_type,
                df_list,
                cl_list,
                damage,
                at_eflag,
                si_list,
                protect_flag: mut protect_flag,
                f_now_hps,
                e_now_hps,
            ],
        });

        let data_len = at_list.len();
        table.opening_taisen.reserve(data_len);
        for (i, &at) in at_list.iter().enumerate() {
            let new_data = Self {
                env_uuid,
                uuid,
                index: i as i32,
                at: at as i32,
                at_type: at_type.get(i).copied().unwrap_or(0) as i32,
                df: df_list
                    .get(i)
                    .map(|v| v.as_slice().into_i32())
                    .unwrap_or_default(),
                cl: cl_list
                    .get(i)
                    .map(|v| v.as_slice().into_i32())
                    .unwrap_or_default(),
                damage: damage
                    .get(i)
                    .map(|v| v.as_slice().into_i32())
                    .unwrap_or_default(),
                at_eflag: at_eflag.get(i).copied().unwrap_or(0) as i32,
                si: si_list
                    .get(i)
                    .map(|v| v.as_slice().into_i32())
                    .unwrap_or_default(),
                protect_flag: protect_flag
                    .get_mut(i)
                    .map(std::mem::take)
                    .unwrap_or_default(),
                f_now_hps: f_now_hps
                    .get(i)
                    .map(|v| v.as_slice().into_i32())
                    .unwrap_or_default(),
                e_now_hps: e_now_hps
                    .get(i)
                    .map(|v| v.as_slice().into_i32())
                    .unwrap_or_default(),
            };

            table.opening_taisen.push(new_data);
        }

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
pub struct ClosingRaigeki {
    pub env_uuid: EnvInfoId,
    pub uuid: ClosingRaigekiId,
    pub f_dam: Vec<i32>,
    pub e_dam: Vec<i32>,
    pub f_rai: Vec<i32>,
    pub e_rai: Vec<i32>,
    pub f_cl: Vec<i32>,
    pub e_cl: Vec<i32>,
    pub f_protect_flag: Vec<bool>,
    pub e_protect_flag: Vec<bool>,
    pub f_now_hps: Vec<i32>,
    pub e_now_hps: Vec<i32>,
}

impl ClosingRaigeki {
    #[allow(clippy::unnecessary_wraps)]
    pub fn new_ret_option(
        _ts: uuid::Timestamp,
        uuid: Uuid,
        data: kc_api_interface::battle::ClosingRaigeki,
        table: &mut PortTable,
        env_uuid: EnvInfoId,
    ) -> Option<()> {
        unpack_interface!(data => kc_api_interface::battle::ClosingRaigeki {
            use: [
                fdam,
                edam,
                frai,
                erai,
                fcl,
                ecl,
                f_protect_flag,
                e_protect_flag,
                f_now_hps,
                e_now_hps,
            ],
        });

        let new_data = Self {
            env_uuid,
            uuid,
            f_dam: fdam.into_i32(),
            e_dam: edam.into_i32(),
            f_rai: frai.into_iter().map(|value| value as i32).collect(),
            e_rai: erai.into_iter().map(|value| value as i32).collect(),
            f_cl: fcl.into_iter().map(|value| value as i32).collect(),
            e_cl: ecl.into_iter().map(|value| value as i32).collect(),
            f_protect_flag,
            e_protect_flag,
            f_now_hps: f_now_hps.into_iter().map(|value| value as i32).collect(),
            e_now_hps: e_now_hps.into_iter().map(|value| value as i32).collect(),
        };

        table.closing_raigeki.push(new_data);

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
pub struct OpeningRaigeki {
    pub env_uuid: EnvInfoId,
    pub uuid: OpeningRaigekiId,
    pub f_dam: Vec<i32>,
    pub e_dam: Vec<i32>,
    pub f_rai: Vec<Option<Vec<i32>>>,
    pub e_rai: Vec<Option<Vec<i32>>>,
    pub f_cl: Vec<i32>,
    pub e_cl: Vec<i32>,
    pub f_protect_flag: Vec<bool>,
    pub e_protect_flag: Vec<bool>,
    pub f_now_hps: Vec<i32>,
    pub e_now_hps: Vec<i32>,
}

impl OpeningRaigeki {
    #[allow(clippy::unnecessary_wraps)]
    pub fn new_ret_option(
        _ts: uuid::Timestamp,
        uuid: Uuid,
        data: kc_api_interface::battle::OpeningRaigeki,
        table: &mut PortTable,
        env_uuid: EnvInfoId,
    ) -> Option<()> {
        unpack_interface!(data => kc_api_interface::battle::OpeningRaigeki {
            use: [
                fdam,
                edam,
                frai_list_items,
                erai_list_items,
                fcl_list,
                ecl_list,
                f_protect_flag,
                e_protect_flag,
                f_now_hps,
                e_now_hps,
            ],
        });

        let new_data = Self {
            env_uuid,
            uuid,
            f_dam: fdam.into_i32(),
            e_dam: edam.into_i32(),
            f_rai: frai_list_items
                .into_iter()
                .map(IntoI32::into_i32)
                .collect(),
            e_rai: erai_list_items
                .into_iter()
                .map(IntoI32::into_i32)
                .collect(),
            f_cl: fcl_list.into_iter().map(|value| value as i32).collect(),
            e_cl: ecl_list.into_iter().map(|value| value as i32).collect(),
            f_protect_flag,
            e_protect_flag,
            f_now_hps: f_now_hps.into_iter().map(|value| value as i32).collect(),
            e_now_hps: e_now_hps.into_iter().map(|value| value as i32).collect(),
        };

        table.opening_raigeki.push(new_data);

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
pub struct OpeningAirAttackList {
    pub env_uuid: EnvInfoId,
    pub uuid: OpeningAirAttackListId,
    pub opening_air_attack: Option<OpeningAirAttackId>,
}

impl OpeningAirAttackList {
    pub fn new_ret_option(
        ts: uuid::Timestamp,
        uuid: Uuid,
        data: Vec<Option<kc_api_interface::battle::OpeningAirAttack>>,
        table: &mut PortTable,
        env_uuid: EnvInfoId,
    ) -> Option<()> {
        if data.iter().all(Option::is_none) {
            return None;
        }

        let new_opening_air_attack = Uuid::new_v7(ts);
        let has_any = data.into_iter().enumerate().fold(
            false,
            |has_any, (opening_air_attack_index, opening_air_attack)| match opening_air_attack {
                Some(opening_air_attack) => {
                    has_any
                        | OpeningAirAttack::new_ret_option(
                            ts,
                            new_opening_air_attack,
                            opening_air_attack,
                            table,
                            env_uuid,
                            opening_air_attack_index,
                        )
                        .is_some()
                }
                None => has_any,
            },
        );
        let new_opening_air_attack_wrap = has_any.then_some(new_opening_air_attack);

        let new_data = Self {
            env_uuid,
            uuid,
            opening_air_attack: new_opening_air_attack_wrap,
        };

        new_data.opening_air_attack?;

        table.opening_airattack_list.push(new_data);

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
pub struct OpeningAirAttack {
    pub env_uuid: EnvInfoId,
    pub uuid: OpeningAirAttackId,
    pub index: i32,
    pub f_plane_from: Option<Vec<i32>>,
    pub f_touch_plane: Option<i32>,
    #[cfg(schema_until = "0.7.0")]
    pub f_loss_plane1: i32,
    #[cfg(schema_until = "0.7.0")]
    pub f_loss_plane2: i32,
    pub f_damages: Option<Vec<i32>>,
    pub f_cl: Option<Vec<i32>>,
    #[cfg(schema_since = "0.7.0")]
    pub f_sp: Option<Vec<Option<Vec<i32>>>>,
    pub f_rai_flag: Option<Vec<Option<i32>>>,
    pub f_bak_flag: Option<Vec<Option<i32>>>,
    pub f_protect_flag: Option<Vec<bool>>,
    pub f_now_hps: Vec<i32>,
    pub e_plane_from: Option<Vec<i32>>,
    pub e_touch_plane: Option<i32>,
    #[cfg(schema_until = "0.7.0")]
    pub e_loss_plane1: i32,
    #[cfg(schema_until = "0.7.0")]
    pub e_loss_plane2: i32,
    pub e_damages: Option<Vec<i32>>,
    pub e_cl: Option<Vec<i32>>,
    #[cfg(schema_since = "0.7.0")]
    pub e_sp: Option<Vec<Option<Vec<i32>>>>,
    pub e_rai_flag: Option<Vec<Option<i32>>>,
    pub e_bak_flag: Option<Vec<Option<i32>>>,
    pub e_protect_flag: Option<Vec<bool>>,
    pub e_now_hps: Vec<i32>,
    pub airfire_idx: Option<i32>,
    pub airfire_use_item: Option<Vec<i32>>,
    pub air_superiority: Option<i32>,
    #[cfg(schema_since = "0.5.0")]
    pub f_sprite_fly_count: Option<i32>,
    #[cfg(schema_since = "0.5.0")]
    pub e_sprite_fly_count: Option<i32>,
    #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
    pub f_sprite_crash_stage1_count: Option<i32>,
    #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
    pub f_sprite_crash_stage2_count: Option<i32>,
    #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
    pub e_sprite_crash_stage1_count: Option<i32>,
    #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
    pub e_sprite_crash_stage2_count: Option<i32>,
    #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
    pub f_sprite_damage_stage1_count: Option<i32>,
    #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
    pub f_sprite_damage_stage2_count: Option<i32>,
    #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
    pub e_sprite_damage_stage1_count: Option<i32>,
    #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
    pub e_sprite_damage_stage2_count: Option<i32>,
    #[cfg(schema_since = "0.7.0")]
    pub f_sprite_crash_count: Option<i32>,
    #[cfg(schema_since = "0.7.0")]
    pub e_sprite_crash_count: Option<i32>,
    #[cfg(schema_since = "0.7.0")]
    pub f_sprite_damage_count: Option<i32>,
    #[cfg(schema_since = "0.7.0")]
    pub e_sprite_damage_count: Option<i32>,
    #[cfg(schema_since = "0.5.0")]
    pub f_sprite_non_normal_count: Option<i32>,
    #[cfg(schema_since = "0.5.0")]
    pub e_sprite_non_normal_count: Option<i32>,
}

impl OpeningAirAttack {
    #[allow(clippy::unnecessary_wraps)]
    pub fn new_ret_option(
        _ts: uuid::Timestamp,
        uuid: Uuid,
        data: kc_api_interface::battle::OpeningAirAttack,
        table: &mut PortTable,
        env_uuid: EnvInfoId,
        index: usize,
    ) -> Option<()> {
        unpack_interface!(data => kc_api_interface::battle::OpeningAirAttack {
            use: [
                air_superiority,
                air_fire,
                f_damage,
                e_damage,
                #[cfg(schema_since = "0.5.0")]
                f_sprite_fly_count,
                #[cfg(schema_since = "0.5.0")]
                e_sprite_fly_count,
                #[cfg(schema_since = "0.7.0")]
                f_sprite_crash_count,
                #[cfg(schema_since = "0.7.0")]
                e_sprite_crash_count,
                #[cfg(schema_since = "0.7.0")]
                f_sprite_damage_count,
                #[cfg(schema_since = "0.7.0")]
                e_sprite_damage_count,
                #[cfg(schema_since = "0.5.0")]
                f_sprite_non_normal_count,
                #[cfg(schema_since = "0.5.0")]
                e_sprite_non_normal_count,
                #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
                f_sprite_crash_count_stage1,
                #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
                f_sprite_crash_count_stage2,
                #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
                e_sprite_crash_count_stage1,
                #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
                e_sprite_crash_count_stage2,
                #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
                f_sprite_damage_count_stage1,
                #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
                f_sprite_damage_count_stage2,
                #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
                e_sprite_damage_count_stage1,
                #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
                e_sprite_damage_count_stage2,
            ],
            ignore: [
                #[cfg(schema_until = "0.5.0")]
                f_sprite_fly_count,
                #[cfg(schema_until = "0.5.0")]
                e_sprite_fly_count,
                #[cfg(schema_until = "0.7.0")]
                f_sprite_crash_count,
                #[cfg(schema_until = "0.7.0")]
                e_sprite_crash_count,
                #[cfg(schema_until = "0.7.0")]
                f_sprite_damage_count,
                #[cfg(schema_until = "0.7.0")]
                e_sprite_damage_count,
                #[cfg(schema_until = "0.5.0")]
                f_sprite_non_normal_count,
                #[cfg(schema_until = "0.5.0")]
                e_sprite_non_normal_count,
                #[cfg(any(schema_until = "0.5.0", schema_since = "0.7.0"))]
                f_sprite_crash_count_stage1, // deprecated always-None; replaced by f_sprite_crash_count in 0.7.0
                #[cfg(any(schema_until = "0.5.0", schema_since = "0.7.0"))]
                f_sprite_crash_count_stage2,
                #[cfg(any(schema_until = "0.5.0", schema_since = "0.7.0"))]
                e_sprite_crash_count_stage1,
                #[cfg(any(schema_until = "0.5.0", schema_since = "0.7.0"))]
                e_sprite_crash_count_stage2,
                #[cfg(any(schema_until = "0.5.0", schema_since = "0.7.0"))]
                f_sprite_damage_count_stage1,
                #[cfg(any(schema_until = "0.5.0", schema_since = "0.7.0"))]
                f_sprite_damage_count_stage2,
                #[cfg(any(schema_until = "0.5.0", schema_since = "0.7.0"))]
                e_sprite_damage_count_stage1,
                #[cfg(any(schema_until = "0.5.0", schema_since = "0.7.0"))]
                e_sprite_damage_count_stage2,
            ],
        });

        unpack_interface!(f_damage => kc_api_interface::battle::AirDamage {
            use: [
                plane_from: f_plane_from,
                touch_plane: f_touch_plane,
                #[cfg(schema_until = "0.7.0")]
                loss_plane1: f_loss_plane1,
                #[cfg(schema_until = "0.7.0")]
                loss_plane2: f_loss_plane2,
                damages: f_damages,
                cl: f_cl,
                #[cfg(schema_since = "0.7.0")]
                sp: f_sp,
                rai_flag: f_rai_flag,
                bak_flag: f_bak_flag,
                protect_flag: f_protect_flag,
                now_hps: f_now_hps,
            ],
            ignore: [
                total_plane1, // internal denominator used to compute sprite counts
                total_plane2, // internal denominator (unused in main.js)
                #[cfg(schema_since = "0.7.0")]
                loss_plane1,  // raw API plane loss hidden on screen; masked in v0.7.0
                #[cfg(schema_since = "0.7.0")]
                loss_plane2,  // raw API plane loss hidden on screen; masked in v0.7.0
                #[cfg(schema_until = "0.7.0")]
                sp,           // persisted starting in v0.7.0 (skip-bombing BOUNCE_BOM)
            ],
        });

        unpack_interface!(e_damage => kc_api_interface::battle::AirDamage {
            use: [
                plane_from: e_plane_from,
                touch_plane: e_touch_plane,
                #[cfg(schema_until = "0.7.0")]
                loss_plane1: e_loss_plane1,
                #[cfg(schema_until = "0.7.0")]
                loss_plane2: e_loss_plane2,
                damages: e_damages,
                cl: e_cl,
                #[cfg(schema_since = "0.7.0")]
                sp: e_sp,
                rai_flag: e_rai_flag,
                bak_flag: e_bak_flag,
                protect_flag: e_protect_flag,
                now_hps: e_now_hps,
            ],
            ignore: [
                total_plane1, // internal denominator used to compute sprite counts
                total_plane2, // internal denominator (unused in main.js)
                #[cfg(schema_since = "0.7.0")]
                loss_plane1,  // raw API plane loss hidden on screen; masked in v0.7.0
                #[cfg(schema_since = "0.7.0")]
                loss_plane2,  // raw API plane loss hidden on screen; masked in v0.7.0
                #[cfg(schema_until = "0.7.0")]
                sp,           // persisted starting in v0.7.0 (skip-bombing BOUNCE_BOM)
            ],
        });

        let (airfire_idx, airfire_use_item) = match air_fire {
            Some(fire) => {
                unpack_interface!(fire => kc_api_interface::battle::AirFire {
                    use: [idx, use_item],
                });
                (Some(idx as i32), Some(use_item.into_i32()))
            }
            None => (None, None),
        };
        let new_data = Self {
            env_uuid,
            uuid,
            index: index as i32,
            f_plane_from: f_plane_from.into_i32(),
            f_touch_plane: f_touch_plane.into_i32(),
            #[cfg(schema_until = "0.7.0")]
            f_loss_plane1: f_loss_plane1 as i32,
            #[cfg(schema_until = "0.7.0")]
            f_loss_plane2: f_loss_plane2 as i32,
            f_damages: f_damages.into_i32(),
            f_cl: f_cl.into_i32(),
            #[cfg(schema_since = "0.7.0")]
            f_sp: f_sp.into_i32(),
            f_rai_flag: f_rai_flag.into_i32(),
            f_bak_flag: f_bak_flag.into_i32(),
            f_protect_flag,
            f_now_hps: f_now_hps.into_i32(),
            e_plane_from: e_plane_from.into_i32(),
            e_touch_plane: e_touch_plane.into_i32(),
            #[cfg(schema_until = "0.7.0")]
            e_loss_plane1: e_loss_plane1 as i32,
            #[cfg(schema_until = "0.7.0")]
            e_loss_plane2: e_loss_plane2 as i32,
            e_damages: e_damages.into_i32(),
            e_cl: e_cl.into_i32(),
            #[cfg(schema_since = "0.7.0")]
            e_sp: e_sp.into_i32(),
            e_rai_flag: e_rai_flag.into_i32(),
            e_bak_flag: e_bak_flag.into_i32(),
            e_protect_flag,
            e_now_hps: e_now_hps.into_i32(),
            airfire_idx,
            airfire_use_item,
            #[cfg(schema_until = "0.7.0")]
            air_superiority: air_superiority.map(|value| value as i32),
            #[cfg(schema_since = "0.7.0")]
            air_superiority: mask_visible_air_superiority(air_superiority),
            #[cfg(schema_since = "0.5.0")]
            f_sprite_fly_count: f_sprite_fly_count.map(|value| value as i32),
            #[cfg(schema_since = "0.5.0")]
            e_sprite_fly_count: e_sprite_fly_count.map(|value| value as i32),
            #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
            f_sprite_crash_stage1_count: f_sprite_crash_count_stage1.map(|value| value as i32),
            #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
            f_sprite_crash_stage2_count: f_sprite_crash_count_stage2.map(|value| value as i32),
            #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
            e_sprite_crash_stage1_count: e_sprite_crash_count_stage1.map(|value| value as i32),
            #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
            e_sprite_crash_stage2_count: e_sprite_crash_count_stage2.map(|value| value as i32),
            #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
            f_sprite_damage_stage1_count: f_sprite_damage_count_stage1.map(|value| value as i32),
            #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
            f_sprite_damage_stage2_count: f_sprite_damage_count_stage2.map(|value| value as i32),
            #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
            e_sprite_damage_stage1_count: e_sprite_damage_count_stage1.map(|value| value as i32),
            #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
            e_sprite_damage_stage2_count: e_sprite_damage_count_stage2.map(|value| value as i32),
            #[cfg(schema_since = "0.7.0")]
            f_sprite_crash_count: f_sprite_crash_count.map(|value| value as i32),
            #[cfg(schema_since = "0.7.0")]
            e_sprite_crash_count: e_sprite_crash_count.map(|value| value as i32),
            #[cfg(schema_since = "0.7.0")]
            f_sprite_damage_count: f_sprite_damage_count.map(|value| value as i32),
            #[cfg(schema_since = "0.7.0")]
            e_sprite_damage_count: e_sprite_damage_count.map(|value| value as i32),
            #[cfg(schema_since = "0.5.0")]
            f_sprite_non_normal_count: f_sprite_non_normal_count.map(|v| v as i32),
            #[cfg(schema_since = "0.5.0")]
            e_sprite_non_normal_count: e_sprite_non_normal_count.map(|v| v as i32),
        };

        table.opening_airattack.push(new_data);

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
pub struct AirBaseAirAttackList {
    pub env_uuid: EnvInfoId,
    pub uuid: AirBaseAirAttackListId,
    pub air_base_air_attack: Option<AirBaseAirAttackId>,
}

impl AirBaseAirAttackList {
    pub fn new_ret_option(
        ts: uuid::Timestamp,
        uuid: Uuid,
        data: kc_api_interface::battle::AirBaseAirAttacks,
        table: &mut PortTable,
        dedup: &mut DedupCache,
        env_uuid: EnvInfoId,
    ) -> Option<()> {
        unpack_interface!(data => kc_api_interface::battle::AirBaseAirAttacks {
            use: [attacks],
        });

        let new_air_base_air_attack = Uuid::new_v7(ts);
        let has_any = attacks.into_iter().enumerate().fold(
            false,
            |has_any, (air_base_air_attack_index, air_base_air_attack)| {
                has_any
                    | AirBaseAirAttack::new_ret_option(
                        ts,
                        new_air_base_air_attack,
                        air_base_air_attack,
                        table,
                        dedup,
                        env_uuid,
                        air_base_air_attack_index,
                    )
                    .is_some()
            },
        );
        let new_air_base_air_attack_wrap = has_any.then_some(new_air_base_air_attack);

        let new_data = Self {
            env_uuid,
            uuid,
            air_base_air_attack: new_air_base_air_attack_wrap,
        };

        new_data.air_base_air_attack?;

        table.airbase_airattack_list.push(new_data);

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
pub struct AirBaseAirAttack {
    pub env_uuid: EnvInfoId,
    pub uuid: AirBaseAirAttackId,
    pub index: i32,
    #[cfg(all(schema_since = "0.6.0", schema_until = "0.7.0"))]
    pub air_superiority: Option<i32>,
    pub f_plane_from: Option<Vec<i32>>,
    pub f_touch_plane: Option<i32>,
    #[cfg(schema_until = "0.7.0")]
    pub f_loss_plane1: i32,
    #[cfg(schema_until = "0.7.0")]
    pub f_loss_plane2: i32,
    pub f_damages: Option<Vec<i32>>,
    pub f_cl: Option<Vec<i32>>,
    #[cfg(schema_since = "0.7.0")]
    pub f_sp: Option<Vec<Option<Vec<i32>>>>,
    pub f_rai_flag: Option<Vec<Option<i32>>>,
    pub f_bak_flag: Option<Vec<Option<i32>>>,
    pub f_protect_flag: Option<Vec<bool>>,
    pub f_now_hps: Vec<i32>,
    pub e_plane_from: Option<Vec<i32>>,
    pub e_touch_plane: Option<i32>,
    #[cfg(schema_until = "0.7.0")]
    pub e_loss_plane1: i32,
    #[cfg(schema_until = "0.7.0")]
    pub e_loss_plane2: i32,
    pub e_damages: Option<Vec<i32>>,
    pub e_cl: Option<Vec<i32>>,
    #[cfg(schema_since = "0.7.0")]
    pub e_sp: Option<Vec<Option<Vec<i32>>>>,
    pub e_rai_flag: Option<Vec<Option<i32>>>,
    pub e_bak_flag: Option<Vec<Option<i32>>>,
    pub e_protect_flag: Option<Vec<bool>>,
    pub e_now_hps: Vec<i32>,
    #[cfg(schema_since = "0.6.0")]
    pub airbase_base_no: Option<i32>,
    #[cfg(schema_until = "0.6.0")]
    pub airbase_id: Option<AirBaseId>,
    pub squadron_plane: Option<Vec<Option<i32>>>,
    #[cfg(schema_since = "0.5.0")]
    pub f_sprite_fly_count: Option<i32>,
    #[cfg(schema_since = "0.5.0")]
    pub e_sprite_fly_count: Option<i32>,
    #[cfg(schema_since = "0.7.0")]
    pub f_sprite_crash_count: Option<i32>,
    #[cfg(schema_since = "0.7.0")]
    pub e_sprite_crash_count: Option<i32>,
    #[cfg(schema_since = "0.7.0")]
    pub f_sprite_damage_count: Option<i32>,
    #[cfg(schema_since = "0.7.0")]
    pub e_sprite_damage_count: Option<i32>,
    #[cfg(schema_since = "0.5.0")]
    pub f_sprite_non_normal_count: Option<i32>,
    #[cfg(schema_since = "0.5.0")]
    pub e_sprite_non_normal_count: Option<i32>,
}

impl AirBaseAirAttack {
    #[allow(clippy::unnecessary_wraps)]
    #[cfg_attr(schema_since = "0.6.0", allow(clippy::needless_pass_by_ref_mut))]
    pub fn new_ret_option(
        #[cfg_attr(schema_since = "0.6.0", allow(unused_variables))] ts: uuid::Timestamp,
        uuid: Uuid,
        data: kc_api_interface::battle::AirBaseAirAttack,
        table: &mut PortTable,
        #[cfg_attr(schema_since = "0.6.0", allow(unused_variables))] dedup: &mut DedupCache,
        env_uuid: EnvInfoId,
        index: usize,
    ) -> Option<()> {
        unpack_interface!(data => kc_api_interface::battle::AirBaseAirAttack {
            use: [
                #[cfg(all(schema_since = "0.6.0", schema_until = "0.7.0"))]
                air_superiority,
                squadron_plane,
                base_id,
                f_damage,
                e_damage,
                #[cfg(schema_since = "0.5.0")]
                f_sprite_fly_count,
                #[cfg(schema_since = "0.5.0")]
                e_sprite_fly_count,
                #[cfg(schema_since = "0.7.0")]
                f_sprite_crash_count,
                #[cfg(schema_since = "0.7.0")]
                e_sprite_crash_count,
                #[cfg(schema_since = "0.7.0")]
                f_sprite_damage_count,
                #[cfg(schema_since = "0.7.0")]
                e_sprite_damage_count,
                #[cfg(schema_since = "0.5.0")]
                f_sprite_non_normal_count,
                #[cfg(schema_since = "0.5.0")]
                e_sprite_non_normal_count,
            ],
            ignore: [
                stage_flag,     // derivable from stage presence
                squadron_count, // already tracked on AirBase/PlaneInfo and used to compute sprite counts
                #[cfg(any(schema_until = "0.6.0", schema_since = "0.7.0"))]
                air_superiority, // LBAS sortie never shows seiku banner on screen (masked in v0.7.0)
                #[cfg(schema_until = "0.5.0")]
                f_sprite_fly_count,
                #[cfg(schema_until = "0.5.0")]
                e_sprite_fly_count,
                #[cfg(schema_until = "0.7.0")]
                f_sprite_crash_count,
                #[cfg(schema_until = "0.7.0")]
                e_sprite_crash_count,
                #[cfg(schema_until = "0.7.0")]
                f_sprite_damage_count,
                #[cfg(schema_until = "0.7.0")]
                e_sprite_damage_count,
                #[cfg(schema_until = "0.5.0")]
                f_sprite_non_normal_count,
                #[cfg(schema_until = "0.5.0")]
                e_sprite_non_normal_count,
            ],
        });

        unpack_interface!(f_damage => kc_api_interface::battle::AirDamage {
            use: [
                plane_from: f_plane_from,
                touch_plane: f_touch_plane,
                #[cfg(schema_until = "0.7.0")]
                loss_plane1: f_loss_plane1,
                #[cfg(schema_until = "0.7.0")]
                loss_plane2: f_loss_plane2,
                damages: f_damages,
                cl: f_cl,
                #[cfg(schema_since = "0.7.0")]
                sp: f_sp,
                rai_flag: f_rai_flag,
                bak_flag: f_bak_flag,
                protect_flag: f_protect_flag,
                now_hps: f_now_hps,
            ],
            ignore: [
                total_plane1, // internal denominator used to compute sprite counts
                total_plane2, // internal denominator (unused in main.js)
                #[cfg(schema_since = "0.7.0")]
                loss_plane1,  // raw API plane loss hidden on screen; masked in v0.7.0
                #[cfg(schema_since = "0.7.0")]
                loss_plane2,  // raw API plane loss hidden on screen; masked in v0.7.0
                #[cfg(schema_until = "0.7.0")]
                sp,           // persisted starting in v0.7.0 (skip-bombing BOUNCE_BOM)
            ],
        });

        unpack_interface!(e_damage => kc_api_interface::battle::AirDamage {
            use: [
                plane_from: e_plane_from,
                touch_plane: e_touch_plane,
                #[cfg(schema_until = "0.7.0")]
                loss_plane1: e_loss_plane1,
                #[cfg(schema_until = "0.7.0")]
                loss_plane2: e_loss_plane2,
                damages: e_damages,
                cl: e_cl,
                #[cfg(schema_since = "0.7.0")]
                sp: e_sp,
                rai_flag: e_rai_flag,
                bak_flag: e_bak_flag,
                protect_flag: e_protect_flag,
                now_hps: e_now_hps,
            ],
            ignore: [
                total_plane1, // internal denominator used to compute sprite counts
                total_plane2, // internal denominator (unused in main.js)
                #[cfg(schema_since = "0.7.0")]
                loss_plane1,  // raw API plane loss hidden on screen; masked in v0.7.0
                #[cfg(schema_since = "0.7.0")]
                loss_plane2,  // raw API plane loss hidden on screen; masked in v0.7.0
                #[cfg(schema_until = "0.7.0")]
                sp,           // persisted starting in v0.7.0 (skip-bombing BOUNCE_BOM)
            ],
        });

        #[cfg(schema_until = "0.6.0")]
        let new_airbase_id =
            resolve_airbase_uuid_from_base_no(ts, table, dedup, env_uuid, base_id);

        #[cfg(schema_since = "0.6.0")]
        let new_airbase_base_no = (base_id > 0).then_some(base_id as i32);

        let new_data = Self {
            env_uuid,
            uuid,
            index: index as i32,
            #[cfg(all(schema_since = "0.6.0", schema_until = "0.7.0"))]
            air_superiority: air_superiority.map(|value| value as i32),
            f_plane_from: f_plane_from.into_i32(),
            f_touch_plane: f_touch_plane.into_i32(),
            #[cfg(schema_until = "0.7.0")]
            f_loss_plane1: f_loss_plane1 as i32,
            #[cfg(schema_until = "0.7.0")]
            f_loss_plane2: f_loss_plane2 as i32,
            f_damages: f_damages.into_i32(),
            f_cl: f_cl.into_i32(),
            #[cfg(schema_since = "0.7.0")]
            f_sp: f_sp.into_i32(),
            f_rai_flag: f_rai_flag.into_i32(),
            f_bak_flag: f_bak_flag.into_i32(),
            f_protect_flag,
            f_now_hps: f_now_hps.into_iter().map(|value| value as i32).collect(),
            e_plane_from: e_plane_from.into_i32(),
            e_touch_plane: e_touch_plane.into_i32(),
            #[cfg(schema_until = "0.7.0")]
            e_loss_plane1: e_loss_plane1 as i32,
            #[cfg(schema_until = "0.7.0")]
            e_loss_plane2: e_loss_plane2 as i32,
            e_damages: e_damages.into_i32(),
            e_cl: e_cl.into_i32(),
            #[cfg(schema_since = "0.7.0")]
            e_sp: e_sp.into_i32(),
            e_rai_flag: e_rai_flag.into_i32(),
            e_bak_flag: e_bak_flag.into_i32(),
            e_protect_flag,
            e_now_hps: e_now_hps.into_iter().map(|value| value as i32).collect(),
            #[cfg(schema_since = "0.6.0")]
            airbase_base_no: new_airbase_base_no,
            #[cfg(schema_until = "0.6.0")]
            airbase_id: new_airbase_id,
            squadron_plane: squadron_plane.into_i32(),
            #[cfg(schema_since = "0.5.0")]
            f_sprite_fly_count: f_sprite_fly_count.map(|value| value as i32),
            #[cfg(schema_since = "0.5.0")]
            e_sprite_fly_count: e_sprite_fly_count.map(|value| value as i32),
            #[cfg(schema_since = "0.7.0")]
            f_sprite_crash_count: f_sprite_crash_count.map(|value| value as i32),
            #[cfg(schema_since = "0.7.0")]
            e_sprite_crash_count: e_sprite_crash_count.map(|value| value as i32),
            #[cfg(schema_since = "0.7.0")]
            f_sprite_damage_count: f_sprite_damage_count.map(|value| value as i32),
            #[cfg(schema_since = "0.7.0")]
            e_sprite_damage_count: e_sprite_damage_count.map(|value| value as i32),
            #[cfg(schema_since = "0.5.0")]
            f_sprite_non_normal_count: f_sprite_non_normal_count.map(|v| v as i32),
            #[cfg(schema_since = "0.5.0")]
            e_sprite_non_normal_count: e_sprite_non_normal_count.map(|v| v as i32),
        };

        table.airbase_airattack.push(new_data);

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
pub struct AirBaseAssult {
    pub env_uuid: EnvInfoId,
    pub uuid: AirBaseAssultId,
    pub squadron_plane: Vec<i32>,
    #[cfg(schema_since = "0.6.0")]
    pub airbase_base_nos: Option<Vec<i32>>,
    #[cfg(all(schema_since = "0.6.0", schema_until = "0.7.0"))]
    pub air_superiority: Option<i32>,
    pub f_plane_from: Option<Vec<i32>>,
    pub f_touch_plane: Option<i32>,
    #[cfg(schema_until = "0.7.0")]
    pub f_loss_plane1: i32,
    #[cfg(schema_until = "0.7.0")]
    pub f_loss_plane2: i32,
    pub f_damages: Option<Vec<i32>>,
    pub f_cl: Option<Vec<i32>>,
    #[cfg(schema_since = "0.7.0")]
    pub f_sp: Option<Vec<Option<Vec<i32>>>>,
    pub f_rai_flag: Option<Vec<Option<i32>>>,
    pub f_bak_flag: Option<Vec<Option<i32>>>,
    pub f_protect_flag: Option<Vec<bool>>,
    pub f_now_hps: Vec<i32>,
    pub e_plane_from: Option<Vec<i32>>,
    pub e_touch_plane: Option<i32>,
    #[cfg(schema_until = "0.7.0")]
    pub e_loss_plane1: i32,
    #[cfg(schema_until = "0.7.0")]
    pub e_loss_plane2: i32,
    pub e_damages: Option<Vec<i32>>,
    pub e_cl: Option<Vec<i32>>,
    #[cfg(schema_since = "0.7.0")]
    pub e_sp: Option<Vec<Option<Vec<i32>>>>,
    pub e_rai_flag: Option<Vec<Option<i32>>>,
    pub e_bak_flag: Option<Vec<Option<i32>>>,
    pub e_protect_flag: Option<Vec<bool>>,
    pub e_now_hps: Vec<i32>,
    #[cfg(schema_since = "0.5.0")]
    pub f_sprite_fly_count: Option<i32>,
    #[cfg(schema_since = "0.5.0")]
    pub e_sprite_fly_count: Option<i32>,
    #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
    pub f_sprite_crash_stage1_count: Option<i32>,
    #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
    pub f_sprite_crash_stage2_count: Option<i32>,
    #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
    pub e_sprite_crash_stage1_count: Option<i32>,
    #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
    pub e_sprite_crash_stage2_count: Option<i32>,
    #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
    pub f_sprite_damage_stage1_count: Option<i32>,
    #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
    pub f_sprite_damage_stage2_count: Option<i32>,
    #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
    pub e_sprite_damage_stage1_count: Option<i32>,
    #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
    pub e_sprite_damage_stage2_count: Option<i32>,
    #[cfg(schema_since = "0.7.0")]
    pub f_sprite_crash_count: Option<i32>,
    #[cfg(schema_since = "0.7.0")]
    pub e_sprite_crash_count: Option<i32>,
    #[cfg(schema_since = "0.7.0")]
    pub f_sprite_damage_count: Option<i32>,
    #[cfg(schema_since = "0.7.0")]
    pub e_sprite_damage_count: Option<i32>,
    #[cfg(schema_since = "0.5.0")]
    pub f_sprite_non_normal_count: Option<i32>,
    #[cfg(schema_since = "0.5.0")]
    pub e_sprite_non_normal_count: Option<i32>,
}

impl AirBaseAssult {
    #[allow(clippy::unnecessary_wraps)]
    pub fn new_ret_option(
        _ts: uuid::Timestamp,
        uuid: Uuid,
        data: kc_api_interface::battle::AirBaseAssult,
        table: &mut PortTable,
        _dedup: &mut DedupCache,
        env_uuid: EnvInfoId,
    ) -> Option<()> {
        unpack_interface!(data => kc_api_interface::battle::AirBaseAssult {
            use: [
                #[cfg(all(schema_since = "0.6.0", schema_until = "0.7.0"))]
                air_superiority,
                squadron_plane,
                #[cfg(schema_since = "0.6.0")]
                squadron_count,
                f_damage,
                e_damage,
                #[cfg(schema_since = "0.5.0")]
                f_sprite_fly_count,
                #[cfg(schema_since = "0.5.0")]
                e_sprite_fly_count,
                #[cfg(schema_since = "0.7.0")]
                f_sprite_crash_count,
                #[cfg(schema_since = "0.7.0")]
                e_sprite_crash_count,
                #[cfg(schema_since = "0.7.0")]
                f_sprite_damage_count,
                #[cfg(schema_since = "0.7.0")]
                e_sprite_damage_count,
                #[cfg(schema_since = "0.5.0")]
                f_sprite_non_normal_count,
                #[cfg(schema_since = "0.5.0")]
                e_sprite_non_normal_count,
                #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
                f_sprite_crash_stage1_count,
                #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
                f_sprite_crash_stage2_count,
                #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
                e_sprite_crash_stage1_count,
                #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
                e_sprite_crash_stage2_count,
                #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
                f_sprite_damage_stage1_count,
                #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
                f_sprite_damage_stage2_count,
                #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
                e_sprite_damage_stage1_count,
                #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
                e_sprite_damage_stage2_count,
            ],
            ignore: [
                #[cfg(any(schema_until = "0.6.0", schema_since = "0.7.0"))]
                air_superiority, // LBAS jet assault never shows seiku banner on screen (masked in v0.7.0)
                #[cfg(schema_until = "0.6.0")]
                squadron_count,
                #[cfg(schema_until = "0.5.0")]
                f_sprite_fly_count,
                #[cfg(schema_until = "0.5.0")]
                e_sprite_fly_count,
                #[cfg(schema_until = "0.7.0")]
                f_sprite_crash_count,
                #[cfg(schema_until = "0.7.0")]
                e_sprite_crash_count,
                #[cfg(schema_until = "0.7.0")]
                f_sprite_damage_count,
                #[cfg(schema_until = "0.7.0")]
                e_sprite_damage_count,
                #[cfg(schema_until = "0.5.0")]
                f_sprite_non_normal_count,
                #[cfg(schema_until = "0.5.0")]
                e_sprite_non_normal_count,
                #[cfg(any(schema_until = "0.5.0", schema_since = "0.7.0"))]
                f_sprite_crash_stage1_count, // deprecated always-None; replaced by f_sprite_crash_count in 0.7.0
                #[cfg(any(schema_until = "0.5.0", schema_since = "0.7.0"))]
                f_sprite_crash_stage2_count,
                #[cfg(any(schema_until = "0.5.0", schema_since = "0.7.0"))]
                e_sprite_crash_stage1_count,
                #[cfg(any(schema_until = "0.5.0", schema_since = "0.7.0"))]
                e_sprite_crash_stage2_count,
                #[cfg(any(schema_until = "0.5.0", schema_since = "0.7.0"))]
                f_sprite_damage_stage1_count,
                #[cfg(any(schema_until = "0.5.0", schema_since = "0.7.0"))]
                f_sprite_damage_stage2_count,
                #[cfg(any(schema_until = "0.5.0", schema_since = "0.7.0"))]
                e_sprite_damage_stage1_count,
                #[cfg(any(schema_until = "0.5.0", schema_since = "0.7.0"))]
                e_sprite_damage_stage2_count,
            ],
        });

        unpack_interface!(f_damage => kc_api_interface::battle::AirDamage {
            use: [
                plane_from: f_plane_from,
                touch_plane: f_touch_plane,
                #[cfg(schema_until = "0.7.0")]
                loss_plane1: f_loss_plane1,
                #[cfg(schema_until = "0.7.0")]
                loss_plane2: f_loss_plane2,
                damages: f_damages,
                cl: f_cl,
                #[cfg(schema_since = "0.7.0")]
                sp: f_sp,
                rai_flag: f_rai_flag,
                bak_flag: f_bak_flag,
                protect_flag: f_protect_flag,
                now_hps: f_now_hps,
            ],
            ignore: [
                total_plane1, // internal denominator used to compute sprite counts
                total_plane2, // internal denominator (unused in main.js)
                #[cfg(schema_since = "0.7.0")]
                loss_plane1,  // raw API plane loss hidden on screen; masked in v0.7.0
                #[cfg(schema_since = "0.7.0")]
                loss_plane2,  // raw API plane loss hidden on screen; masked in v0.7.0
                #[cfg(schema_until = "0.7.0")]
                sp,           // persisted starting in v0.7.0
            ],
        });

        unpack_interface!(e_damage => kc_api_interface::battle::AirDamage {
            use: [
                plane_from: e_plane_from,
                touch_plane: e_touch_plane,
                #[cfg(schema_until = "0.7.0")]
                loss_plane1: e_loss_plane1,
                #[cfg(schema_until = "0.7.0")]
                loss_plane2: e_loss_plane2,
                damages: e_damages,
                cl: e_cl,
                #[cfg(schema_since = "0.7.0")]
                sp: e_sp,
                rai_flag: e_rai_flag,
                bak_flag: e_bak_flag,
                protect_flag: e_protect_flag,
                now_hps: e_now_hps,
            ],
            ignore: [
                total_plane1, // internal denominator used to compute sprite counts
                total_plane2, // internal denominator (unused in main.js)
                #[cfg(schema_since = "0.7.0")]
                loss_plane1,  // raw API plane loss hidden on screen; masked in v0.7.0
                #[cfg(schema_since = "0.7.0")]
                loss_plane2,  // raw API plane loss hidden on screen; masked in v0.7.0
                #[cfg(schema_until = "0.7.0")]
                sp,           // persisted starting in v0.7.0
            ],
        });

        #[cfg(schema_since = "0.6.0")]
        let new_airbase_base_nos = {
            let base_count = squadron_count.len().max(1);
            Some((1..=base_count).map(|base_no| base_no as i32).collect())
        };

        let new_data = Self {
            env_uuid,
            uuid,
            squadron_plane: squadron_plane
                .into_iter()
                .map(|value| value as i32)
                .collect(),
            #[cfg(schema_since = "0.6.0")]
            airbase_base_nos: new_airbase_base_nos,
            #[cfg(all(schema_since = "0.6.0", schema_until = "0.7.0"))]
            air_superiority: air_superiority.map(|value| value as i32),
            f_plane_from: f_plane_from.into_i32(),
            f_touch_plane: f_touch_plane.into_i32(),
            #[cfg(schema_until = "0.7.0")]
            f_loss_plane1: f_loss_plane1 as i32,
            #[cfg(schema_until = "0.7.0")]
            f_loss_plane2: f_loss_plane2 as i32,
            f_damages: f_damages.into_i32(),
            f_cl: f_cl.into_i32(),
            #[cfg(schema_since = "0.7.0")]
            f_sp: f_sp.into_i32(),
            f_rai_flag: f_rai_flag.into_i32(),
            f_bak_flag: f_bak_flag.into_i32(),
            f_protect_flag,
            f_now_hps: f_now_hps.into_iter().map(|value| value as i32).collect(),
            e_plane_from: e_plane_from.into_i32(),
            e_touch_plane: e_touch_plane.into_i32(),
            #[cfg(schema_until = "0.7.0")]
            e_loss_plane1: e_loss_plane1 as i32,
            #[cfg(schema_until = "0.7.0")]
            e_loss_plane2: e_loss_plane2 as i32,
            e_damages: e_damages.into_i32(),
            e_cl: e_cl.into_i32(),
            #[cfg(schema_since = "0.7.0")]
            e_sp: e_sp.into_i32(),
            e_rai_flag: e_rai_flag.into_i32(),
            e_bak_flag: e_bak_flag.into_i32(),
            e_protect_flag,
            e_now_hps: e_now_hps.into_iter().map(|value| value as i32).collect(),
            #[cfg(schema_since = "0.5.0")]
            f_sprite_fly_count: f_sprite_fly_count.map(|value| value as i32),
            #[cfg(schema_since = "0.5.0")]
            e_sprite_fly_count: e_sprite_fly_count.map(|value| value as i32),
            #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
            f_sprite_crash_stage1_count: f_sprite_crash_stage1_count.map(|value| value as i32),
            #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
            f_sprite_crash_stage2_count: f_sprite_crash_stage2_count.map(|value| value as i32),
            #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
            e_sprite_crash_stage1_count: e_sprite_crash_stage1_count.map(|value| value as i32),
            #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
            e_sprite_crash_stage2_count: e_sprite_crash_stage2_count.map(|value| value as i32),
            #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
            f_sprite_damage_stage1_count: f_sprite_damage_stage1_count.map(|value| value as i32),
            #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
            f_sprite_damage_stage2_count: f_sprite_damage_stage2_count.map(|value| value as i32),
            #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
            e_sprite_damage_stage1_count: e_sprite_damage_stage1_count.map(|value| value as i32),
            #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
            e_sprite_damage_stage2_count: e_sprite_damage_stage2_count.map(|value| value as i32),
            #[cfg(schema_since = "0.7.0")]
            f_sprite_crash_count: f_sprite_crash_count.map(|value| value as i32),
            #[cfg(schema_since = "0.7.0")]
            e_sprite_crash_count: e_sprite_crash_count.map(|value| value as i32),
            #[cfg(schema_since = "0.7.0")]
            f_sprite_damage_count: f_sprite_damage_count.map(|value| value as i32),
            #[cfg(schema_since = "0.7.0")]
            e_sprite_damage_count: e_sprite_damage_count.map(|value| value as i32),
            #[cfg(schema_since = "0.5.0")]
            f_sprite_non_normal_count: f_sprite_non_normal_count.map(|v| v as i32),
            #[cfg(schema_since = "0.5.0")]
            e_sprite_non_normal_count: e_sprite_non_normal_count.map(|v| v as i32),
        };

        table.airbase_assult.push(new_data);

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
pub struct CarrierBaseAssault {
    pub env_uuid: EnvInfoId,
    pub uuid: CarrierBaseAssaultId,
    pub f_plane_from: Option<Vec<i32>>,
    pub f_touch_plane: Option<i32>,
    #[cfg(schema_until = "0.7.0")]
    pub f_loss_plane1: i32,
    #[cfg(schema_until = "0.7.0")]
    pub f_loss_plane2: i32,
    pub f_damages: Option<Vec<i32>>,
    pub f_cl: Option<Vec<i32>>,
    #[cfg(schema_since = "0.7.0")]
    pub f_sp: Option<Vec<Option<Vec<i32>>>>,
    pub f_rai_flag: Option<Vec<Option<i32>>>,
    pub f_bak_flag: Option<Vec<Option<i32>>>,
    pub f_protect_flag: Option<Vec<bool>>,
    pub f_now_hps: Vec<i32>,
    pub e_plane_from: Option<Vec<i32>>,
    pub e_touch_plane: Option<i32>,
    #[cfg(schema_until = "0.7.0")]
    pub e_loss_plane1: i32,
    #[cfg(schema_until = "0.7.0")]
    pub e_loss_plane2: i32,
    pub e_damages: Option<Vec<i32>>,
    pub e_cl: Option<Vec<i32>>,
    #[cfg(schema_since = "0.7.0")]
    pub e_sp: Option<Vec<Option<Vec<i32>>>>,
    pub e_rai_flag: Option<Vec<Option<i32>>>,
    pub e_bak_flag: Option<Vec<Option<i32>>>,
    pub e_protect_flag: Option<Vec<bool>>,
    pub e_now_hps: Vec<i32>,
    #[cfg(schema_since = "0.5.0")]
    pub f_sprite_fly_count: Option<i32>,
    #[cfg(schema_since = "0.5.0")]
    pub e_sprite_fly_count: Option<i32>,
    #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
    pub f_sprite_crash_stage1_count: Option<i32>,
    #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
    pub f_sprite_crash_stage2_count: Option<i32>,
    #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
    pub e_sprite_crash_stage1_count: Option<i32>,
    #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
    pub e_sprite_crash_stage2_count: Option<i32>,
    #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
    pub f_sprite_damage_stage1_count: Option<i32>,
    #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
    pub f_sprite_damage_stage2_count: Option<i32>,
    #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
    pub e_sprite_damage_stage1_count: Option<i32>,
    #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
    pub e_sprite_damage_stage2_count: Option<i32>,
    #[cfg(schema_since = "0.7.0")]
    pub f_sprite_crash_count: Option<i32>,
    #[cfg(schema_since = "0.7.0")]
    pub e_sprite_crash_count: Option<i32>,
    #[cfg(schema_since = "0.7.0")]
    pub f_sprite_damage_count: Option<i32>,
    #[cfg(schema_since = "0.7.0")]
    pub e_sprite_damage_count: Option<i32>,
    #[cfg(schema_since = "0.5.0")]
    pub f_sprite_non_normal_count: Option<i32>,
    #[cfg(schema_since = "0.5.0")]
    pub e_sprite_non_normal_count: Option<i32>,
}

impl CarrierBaseAssault {
    #[allow(clippy::unnecessary_wraps)]
    pub fn new_ret_option(
        _ts: uuid::Timestamp,
        uuid: Uuid,
        data: kc_api_interface::battle::CarrierBaseAssault,
        table: &mut PortTable,
        env_uuid: EnvInfoId,
    ) -> Option<()> {
        unpack_interface!(data => kc_api_interface::battle::CarrierBaseAssault {
            use: [
                f_damage,
                e_damage,
                #[cfg(schema_since = "0.5.0")]
                f_sprite_fly_count,
                #[cfg(schema_since = "0.5.0")]
                e_sprite_fly_count,
                #[cfg(schema_since = "0.7.0")]
                f_sprite_crash_count,
                #[cfg(schema_since = "0.7.0")]
                e_sprite_crash_count,
                #[cfg(schema_since = "0.7.0")]
                f_sprite_damage_count,
                #[cfg(schema_since = "0.7.0")]
                e_sprite_damage_count,
                #[cfg(schema_since = "0.5.0")]
                f_sprite_non_normal_count,
                #[cfg(schema_since = "0.5.0")]
                e_sprite_non_normal_count,
                #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
                f_sprite_crash_stage1_count,
                #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
                f_sprite_crash_stage2_count,
                #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
                e_sprite_crash_stage1_count,
                #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
                e_sprite_crash_stage2_count,
                #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
                f_sprite_damage_stage1_count,
                #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
                f_sprite_damage_stage2_count,
                #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
                e_sprite_damage_stage1_count,
                #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
                e_sprite_damage_stage2_count,
            ],
            ignore: [
                #[cfg(schema_until = "0.5.0")]
                f_sprite_fly_count,
                #[cfg(schema_until = "0.5.0")]
                e_sprite_fly_count,
                #[cfg(schema_until = "0.7.0")]
                f_sprite_crash_count,
                #[cfg(schema_until = "0.7.0")]
                e_sprite_crash_count,
                #[cfg(schema_until = "0.7.0")]
                f_sprite_damage_count,
                #[cfg(schema_until = "0.7.0")]
                e_sprite_damage_count,
                #[cfg(schema_until = "0.5.0")]
                f_sprite_non_normal_count,
                #[cfg(schema_until = "0.5.0")]
                e_sprite_non_normal_count,
                #[cfg(any(schema_until = "0.5.0", schema_since = "0.7.0"))]
                f_sprite_crash_stage1_count, // deprecated always-None; replaced by f_sprite_crash_count in 0.7.0
                #[cfg(any(schema_until = "0.5.0", schema_since = "0.7.0"))]
                f_sprite_crash_stage2_count,
                #[cfg(any(schema_until = "0.5.0", schema_since = "0.7.0"))]
                e_sprite_crash_stage1_count,
                #[cfg(any(schema_until = "0.5.0", schema_since = "0.7.0"))]
                e_sprite_crash_stage2_count,
                #[cfg(any(schema_until = "0.5.0", schema_since = "0.7.0"))]
                f_sprite_damage_stage1_count,
                #[cfg(any(schema_until = "0.5.0", schema_since = "0.7.0"))]
                f_sprite_damage_stage2_count,
                #[cfg(any(schema_until = "0.5.0", schema_since = "0.7.0"))]
                e_sprite_damage_stage1_count,
                #[cfg(any(schema_until = "0.5.0", schema_since = "0.7.0"))]
                e_sprite_damage_stage2_count,
            ],
        });

        unpack_interface!(f_damage => kc_api_interface::battle::AirDamage {
            use: [
                plane_from: f_plane_from,
                touch_plane: f_touch_plane,
                #[cfg(schema_until = "0.7.0")]
                loss_plane1: f_loss_plane1,
                #[cfg(schema_until = "0.7.0")]
                loss_plane2: f_loss_plane2,
                damages: f_damages,
                cl: f_cl,
                #[cfg(schema_since = "0.7.0")]
                sp: f_sp,
                rai_flag: f_rai_flag,
                bak_flag: f_bak_flag,
                protect_flag: f_protect_flag,
                now_hps: f_now_hps,
            ],
            ignore: [
                total_plane1, // internal denominator used to compute sprite counts
                total_plane2, // internal denominator (unused in main.js)
                #[cfg(schema_since = "0.7.0")]
                loss_plane1,  // raw API plane loss hidden on screen; masked in v0.7.0
                #[cfg(schema_since = "0.7.0")]
                loss_plane2,  // raw API plane loss hidden on screen; masked in v0.7.0
                #[cfg(schema_until = "0.7.0")]
                sp,           // persisted starting in v0.7.0
            ],
        });

        unpack_interface!(e_damage => kc_api_interface::battle::AirDamage {
            use: [
                plane_from: e_plane_from,
                touch_plane: e_touch_plane,
                #[cfg(schema_until = "0.7.0")]
                loss_plane1: e_loss_plane1,
                #[cfg(schema_until = "0.7.0")]
                loss_plane2: e_loss_plane2,
                damages: e_damages,
                cl: e_cl,
                #[cfg(schema_since = "0.7.0")]
                sp: e_sp,
                rai_flag: e_rai_flag,
                bak_flag: e_bak_flag,
                protect_flag: e_protect_flag,
                now_hps: e_now_hps,
            ],
            ignore: [
                total_plane1, // internal denominator used to compute sprite counts
                total_plane2, // internal denominator (unused in main.js)
                #[cfg(schema_since = "0.7.0")]
                loss_plane1,  // raw API plane loss hidden on screen; masked in v0.7.0
                #[cfg(schema_since = "0.7.0")]
                loss_plane2,  // raw API plane loss hidden on screen; masked in v0.7.0
                #[cfg(schema_until = "0.7.0")]
                sp,           // persisted starting in v0.7.0
            ],
        });

        let new_data = Self {
            env_uuid,
            uuid,
            f_plane_from: f_plane_from.into_i32(),
            f_touch_plane: f_touch_plane.into_i32(),
            #[cfg(schema_until = "0.7.0")]
            f_loss_plane1: f_loss_plane1 as i32,
            #[cfg(schema_until = "0.7.0")]
            f_loss_plane2: f_loss_plane2 as i32,
            f_damages: f_damages.into_i32(),
            f_cl: f_cl.into_i32(),
            #[cfg(schema_since = "0.7.0")]
            f_sp: f_sp.into_i32(),
            f_rai_flag: f_rai_flag.into_i32(),
            f_bak_flag: f_bak_flag.into_i32(),
            f_protect_flag,
            f_now_hps: f_now_hps.into_iter().map(|value| value as i32).collect(),
            e_plane_from: e_plane_from.into_i32(),
            e_touch_plane: e_touch_plane.into_i32(),
            #[cfg(schema_until = "0.7.0")]
            e_loss_plane1: e_loss_plane1 as i32,
            #[cfg(schema_until = "0.7.0")]
            e_loss_plane2: e_loss_plane2 as i32,
            e_damages: e_damages.into_i32(),
            e_cl: e_cl.into_i32(),
            #[cfg(schema_since = "0.7.0")]
            e_sp: e_sp.into_i32(),
            e_rai_flag: e_rai_flag.into_i32(),
            e_bak_flag: e_bak_flag.into_i32(),
            e_protect_flag,
            e_now_hps: e_now_hps.into_iter().map(|value| value as i32).collect(),
            #[cfg(schema_since = "0.5.0")]
            f_sprite_fly_count: f_sprite_fly_count.map(|value| value as i32),
            #[cfg(schema_since = "0.5.0")]
            e_sprite_fly_count: e_sprite_fly_count.map(|value| value as i32),
            #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
            f_sprite_crash_stage1_count: f_sprite_crash_stage1_count.map(|value| value as i32),
            #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
            f_sprite_crash_stage2_count: f_sprite_crash_stage2_count.map(|value| value as i32),
            #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
            e_sprite_crash_stage1_count: e_sprite_crash_stage1_count.map(|value| value as i32),
            #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
            e_sprite_crash_stage2_count: e_sprite_crash_stage2_count.map(|value| value as i32),
            #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
            f_sprite_damage_stage1_count: f_sprite_damage_stage1_count.map(|value| value as i32),
            #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
            f_sprite_damage_stage2_count: f_sprite_damage_stage2_count.map(|value| value as i32),
            #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
            e_sprite_damage_stage1_count: e_sprite_damage_stage1_count.map(|value| value as i32),
            #[cfg(all(schema_since = "0.5.0", schema_until = "0.7.0"))]
            e_sprite_damage_stage2_count: e_sprite_damage_stage2_count.map(|value| value as i32),
            #[cfg(schema_since = "0.7.0")]
            f_sprite_crash_count: f_sprite_crash_count.map(|value| value as i32),
            #[cfg(schema_since = "0.7.0")]
            e_sprite_crash_count: e_sprite_crash_count.map(|value| value as i32),
            #[cfg(schema_since = "0.7.0")]
            f_sprite_damage_count: f_sprite_damage_count.map(|value| value as i32),
            #[cfg(schema_since = "0.7.0")]
            e_sprite_damage_count: e_sprite_damage_count.map(|value| value as i32),
            #[cfg(schema_since = "0.5.0")]
            f_sprite_non_normal_count: f_sprite_non_normal_count.map(|v| v as i32),
            #[cfg(schema_since = "0.5.0")]
            e_sprite_non_normal_count: e_sprite_non_normal_count.map(|v| v as i32),
        };

        table.carrierbase_assault.push(new_data);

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
pub struct SupportHourai {
    pub env_uuid: EnvInfoId,
    pub uuid: SupportHouraiId,
    pub f_cl: Vec<i32>,
    pub f_damage: Vec<i32>,
    pub f_protect_flag: Vec<bool>,
    pub f_now_hps: Vec<i32>,
    pub e_cl: Vec<i32>,
    pub e_damage: Vec<i32>,
    pub e_protect_flag: Vec<bool>,
    pub e_now_hps: Vec<i32>,
}

fn load_decks_prefer_cache() -> DeckPorts {
    let cached = DeckPorts::load_cashe();
    if cached.deck_ports.is_empty() {
        DeckPorts::load()
    } else {
        cached
    }
}

fn load_ships_prefer_cache() -> Ships {
    let cached = Ships::load_cashe();
    if cached.ships.is_empty() {
        Ships::load()
    } else {
        cached
    }
}

impl SupportHourai {
    pub fn new_ret_option(
        _ts: uuid::Timestamp,
        uuid: Uuid,
        data: kc_api_interface::battle::SupportHourai,
        table: &mut PortTable,
        env_uuid: EnvInfoId,
    ) -> Option<()> {
        unpack_interface!(data => kc_api_interface::battle::SupportHourai {
            use: [cl_list, damage, deck_id, protect_flag, now_hps],
            ignore: [
                ship_id, // support ships are linked via Battle.support_deck_id -> SupportDeck
            ],
        });

        let decks = load_decks_prefer_cache();
        let deck = decks.deck_ports.get(&deck_id)?;
        let ship_ids = deck.ship.as_deref().filter(|ship| !ship.is_empty())?;

        let ships = load_ships_prefer_cache();

        let new_f_now_hps = ship_ids
            .iter()
            .map(|ship_id| {
                ships
                    .ships
                    .get(ship_id)
                    .and_then(|ship| ship.nowhp)
                    .unwrap_or(0) as i32
            })
            .collect();

        let deck_len = ship_ids.len();

        let new_data = Self {
            env_uuid,
            uuid,
            f_cl: vec![0i32; deck_len],
            f_damage: vec![0i32; deck_len],
            f_protect_flag: vec![false; deck_len],
            f_now_hps: new_f_now_hps,
            e_cl: cl_list.into_i32(),
            e_damage: damage.into_i32(),
            e_protect_flag: protect_flag,
            e_now_hps: now_hps.into_i32(),
        };

        table.support_hourai.push(new_data);

        Some(())
    }
}

#[cfg(schema_since = "0.5.0")]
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
pub struct NightSupportHourai {
    pub env_uuid: EnvInfoId,
    pub uuid: NightSupportHouraiId,
    pub f_cl: Vec<i32>,
    pub f_damage: Vec<i32>,
    pub f_protect_flag: Vec<bool>,
    pub f_now_hps: Vec<i32>,
    pub e_cl: Vec<i32>,
    pub e_damage: Vec<i32>,
    pub e_protect_flag: Vec<bool>,
    pub e_now_hps: Vec<i32>,
}

#[cfg(schema_since = "0.6.0")]
impl NightSupportHourai {
    pub fn new_ret_option(
        _ts: uuid::Timestamp,
        uuid: Uuid,
        data: kc_api_interface::battle::SupportHourai,
        table: &mut PortTable,
        env_uuid: EnvInfoId,
    ) -> Option<()> {
        unpack_interface!(data => kc_api_interface::battle::SupportHourai {
            use: [cl_list, damage, deck_id, protect_flag, now_hps],
            ignore: [
                ship_id, // support ships are linked via Battle.support_deck_id -> SupportDeck
            ],
        });

        let decks = load_decks_prefer_cache();
        let deck = decks.deck_ports.get(&deck_id)?;
        let ship_ids = deck.ship.as_deref().filter(|ship| !ship.is_empty())?;

        let ships = load_ships_prefer_cache();

        let new_f_now_hps = ship_ids
            .iter()
            .map(|ship_id| {
                ships
                    .ships
                    .get(ship_id)
                    .and_then(|ship| ship.nowhp)
                    .unwrap_or(0) as i32
            })
            .collect();

        let deck_len = ship_ids.len();

        let new_data = Self {
            env_uuid,
            uuid,
            f_cl: vec![0i32; deck_len],
            f_damage: vec![0i32; deck_len],
            f_protect_flag: vec![false; deck_len],
            f_now_hps: new_f_now_hps,
            e_cl: cl_list.into_i32(),
            e_damage: damage.into_i32(),
            e_protect_flag: protect_flag,
            e_now_hps: now_hps.into_i32(),
        };

        table.night_support_hourai.push(new_data);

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
pub struct SupportAirattack {
    pub env_uuid: EnvInfoId,
    pub uuid: SupportAirattackId,
    pub f_plane_from: Option<Vec<i32>>,
    pub f_touch_plane: Option<i32>,
    #[cfg(schema_until = "0.7.0")]
    pub f_loss_plane: i32,
    pub f_damages: Option<Vec<i32>>,
    pub f_cl: Option<Vec<i32>>,
    #[cfg(schema_since = "0.7.0")]
    pub f_sp: Option<Vec<Option<Vec<i32>>>>,
    pub f_rai_flag: Option<Vec<Option<i32>>>,
    pub f_bak_flag: Option<Vec<Option<i32>>>,
    pub f_protect_flag: Option<Vec<bool>>,
    pub f_now_hps: Vec<i32>,
    pub e_plane_from: Option<Vec<i32>>,
    pub e_touch_plane: Option<i32>,
    #[cfg(schema_until = "0.7.0")]
    pub e_loss_plane: i32,
    pub e_damages: Option<Vec<i32>>,
    pub e_cl: Option<Vec<i32>>,
    #[cfg(schema_since = "0.7.0")]
    pub e_sp: Option<Vec<Option<Vec<i32>>>>,
    pub e_rai_flag: Option<Vec<Option<i32>>>,
    pub e_bak_flag: Option<Vec<Option<i32>>>,
    pub e_protect_flag: Option<Vec<bool>>,
    pub e_now_hps: Vec<i32>,
    #[cfg(schema_since = "0.5.0")]
    pub f_sprite_fly_count: Option<i32>,
    #[cfg(schema_since = "0.5.0")]
    pub e_sprite_fly_count: Option<i32>,
    #[cfg(schema_since = "0.5.0")]
    pub f_sprite_crash_count: Option<i32>,
    #[cfg(schema_since = "0.5.0")]
    pub e_sprite_crash_count: Option<i32>,
    #[cfg(schema_since = "0.5.0")]
    pub f_sprite_damage_count: Option<i32>,
    #[cfg(schema_since = "0.5.0")]
    pub e_sprite_damage_count: Option<i32>,
    #[cfg(schema_since = "0.5.0")]
    pub f_sprite_non_normal_count: Option<i32>,
    #[cfg(schema_since = "0.5.0")]
    pub e_sprite_non_normal_count: Option<i32>,
}

impl SupportAirattack {
    fn build_record(
        uuid: Uuid,
        data: kc_api_interface::battle::SupportAiratack,
        env_uuid: EnvInfoId,
    ) -> Option<Self> {
        unpack_interface!(data => kc_api_interface::battle::SupportAiratack {
            use: [
                deck_id,
                f_damage,
                e_damage,
                #[cfg(schema_since = "0.5.0")]
                f_sprite_fly_count,
                #[cfg(schema_since = "0.5.0")]
                e_sprite_fly_count,
                #[cfg(schema_since = "0.5.0")]
                f_sprite_crash_count,
                #[cfg(schema_since = "0.5.0")]
                e_sprite_crash_count,
                #[cfg(schema_since = "0.5.0")]
                f_sprite_damage_count,
                #[cfg(schema_since = "0.5.0")]
                e_sprite_damage_count,
                #[cfg(schema_since = "0.5.0")]
                f_sprite_non_normal_count,
                #[cfg(schema_since = "0.5.0")]
                e_sprite_non_normal_count,
            ],
            ignore: [
                ship_id, // support ships are linked via Battle.support_deck_id -> SupportDeck
                #[cfg(schema_until = "0.5.0")]
                f_sprite_fly_count,
                #[cfg(schema_until = "0.5.0")]
                e_sprite_fly_count,
                #[cfg(schema_until = "0.5.0")]
                f_sprite_crash_count,
                #[cfg(schema_until = "0.5.0")]
                e_sprite_crash_count,
                #[cfg(schema_until = "0.5.0")]
                f_sprite_damage_count,
                #[cfg(schema_until = "0.5.0")]
                e_sprite_damage_count,
                #[cfg(schema_until = "0.5.0")]
                f_sprite_non_normal_count,
                #[cfg(schema_until = "0.5.0")]
                e_sprite_non_normal_count,
            ],
        });

        let decks = load_decks_prefer_cache();
        let deck = decks.deck_ports.get(&deck_id)?;
        let ship_ids = deck.ship.as_deref().filter(|ship_ids| !ship_ids.is_empty())?;

        let ships = load_ships_prefer_cache();

        let new_f_now_hps: Vec<i32> = ship_ids
            .iter()
            .map(|ship_id| {
                ships
                    .ships
                    .get(ship_id)
                    .and_then(|ship| ship.nowhp.map(|hp| hp as i32))
                    .unwrap_or(0)
            })
            .collect();

        unpack_interface!(f_damage => kc_api_interface::battle::AirDamage {
            use: [
                plane_from: f_plane_from,
                touch_plane: f_touch_plane,
                #[cfg(schema_until = "0.7.0")]
                loss_plane1: f_loss_plane1,
                damages: f_damages,
                cl: f_cl,
                #[cfg(schema_since = "0.7.0")]
                sp: f_sp,
                rai_flag: f_rai_flag,
                bak_flag: f_bak_flag,
                protect_flag: f_protect_flag,
            ],
            ignore: [
                total_plane1, // internal denominator used to compute sprite counts
                total_plane2, // internal denominator (unused in main.js)
                #[cfg(schema_since = "0.7.0")]
                loss_plane1,  // raw API plane loss hidden on screen; masked in v0.7.0
                loss_plane2,  // support airstrike uses single-stage loss
                #[cfg(schema_until = "0.7.0")]
                sp,           // persisted starting in v0.7.0
                now_hps,      // replaced by support fleet ship nowhps above
            ],
        });

        unpack_interface!(e_damage => kc_api_interface::battle::AirDamage {
            use: [
                plane_from: e_plane_from,
                touch_plane: e_touch_plane,
                #[cfg(schema_until = "0.7.0")]
                loss_plane1: e_loss_plane1,
                damages: e_damages,
                cl: e_cl,
                #[cfg(schema_since = "0.7.0")]
                sp: e_sp,
                rai_flag: e_rai_flag,
                bak_flag: e_bak_flag,
                protect_flag: e_protect_flag,
                now_hps: e_now_hps,
            ],
            ignore: [
                total_plane1, // internal denominator used to compute sprite counts
                total_plane2, // internal denominator (unused in main.js)
                #[cfg(schema_since = "0.7.0")]
                loss_plane1,  // raw API plane loss hidden on screen; masked in v0.7.0
                loss_plane2,  // support airstrike uses single-stage loss
                #[cfg(schema_until = "0.7.0")]
                sp,           // persisted starting in v0.7.0
            ],
        });

        Some(Self {
            env_uuid,
            uuid,
            f_plane_from: f_plane_from.into_i32(),
            f_touch_plane: f_touch_plane.into_i32(),
            #[cfg(schema_until = "0.7.0")]
            f_loss_plane: f_loss_plane1 as i32,
            f_damages: f_damages.into_i32(),
            f_cl: f_cl.into_i32(),
            #[cfg(schema_since = "0.7.0")]
            f_sp: f_sp.into_i32(),
            f_rai_flag: f_rai_flag.into_i32(),
            f_bak_flag: f_bak_flag.into_i32(),
            f_protect_flag,
            f_now_hps: new_f_now_hps,
            e_plane_from: e_plane_from.into_i32(),
            e_touch_plane: e_touch_plane.into_i32(),
            #[cfg(schema_until = "0.7.0")]
            e_loss_plane: e_loss_plane1 as i32,
            e_damages: e_damages.into_i32(),
            e_cl: e_cl.into_i32(),
            #[cfg(schema_since = "0.7.0")]
            e_sp: e_sp.into_i32(),
            e_rai_flag: e_rai_flag.into_i32(),
            e_bak_flag: e_bak_flag.into_i32(),
            e_protect_flag,
            e_now_hps: e_now_hps.into_i32(),
            #[cfg(schema_since = "0.5.0")]
            f_sprite_fly_count: f_sprite_fly_count.map(|value| value as i32),
            #[cfg(schema_since = "0.5.0")]
            e_sprite_fly_count: e_sprite_fly_count.map(|value| value as i32),
            #[cfg(schema_since = "0.5.0")]
            f_sprite_crash_count: f_sprite_crash_count.map(|value| value as i32),
            #[cfg(schema_since = "0.5.0")]
            e_sprite_crash_count: e_sprite_crash_count.map(|value| value as i32),
            #[cfg(schema_since = "0.5.0")]
            f_sprite_damage_count: f_sprite_damage_count.map(|value| value as i32),
            #[cfg(schema_since = "0.5.0")]
            e_sprite_damage_count: e_sprite_damage_count.map(|value| value as i32),
            #[cfg(schema_since = "0.5.0")]
            f_sprite_non_normal_count: f_sprite_non_normal_count.map(|v| v as i32),
            #[cfg(schema_since = "0.5.0")]
            e_sprite_non_normal_count: e_sprite_non_normal_count.map(|v| v as i32),
        })
    }

    pub fn new_ret_option(
        _ts: uuid::Timestamp,
        uuid: Uuid,
        data: kc_api_interface::battle::SupportAiratack,
        table: &mut PortTable,
        env_uuid: EnvInfoId,
    ) -> Option<()> {
        let new_data = Self::build_record(uuid, data, env_uuid)?;
        table.support_airattack.push(new_data);

        Some(())
    }

    #[cfg(schema_since = "0.6.0")]
    pub fn new_ret_option_night(
        _ts: uuid::Timestamp,
        uuid: Uuid,
        data: kc_api_interface::battle::SupportAiratack,
        table: &mut PortTable,
        env_uuid: EnvInfoId,
    ) -> Option<()> {
        let new_data = Self::build_record(uuid, data, env_uuid)?;
        table.night_support_airattack.push(new_data);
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
pub struct FriendlySupportHouraiList {
    pub env_uuid: EnvInfoId,
    pub uuid: FriendlySupportHouraiListId,
    pub f_flare_pos: Option<i32>,
    pub e_flare_pos: Option<i32>,
    pub hourai_list: Option<FriendlySupportHouraiId>,
}

impl FriendlySupportHouraiList {
    pub fn new_ret_option(
        ts: uuid::Timestamp,
        uuid: Uuid,
        data: kc_api_interface::battle::FriendlySupportHourai,
        table: &mut PortTable,
        env_uuid: EnvInfoId,
    ) -> Option<()> {
        let new_hourai_list = Uuid::new_v7(ts);
        unpack_interface!(data => kc_api_interface::battle::FriendlySupportHourai {
            use: [flare_pos, hougeki],
        });

        let result =
            FriendlySupportHourai::new_ret_option(ts, new_hourai_list, hougeki, table, env_uuid);
        let new_hourai_list_wrap = result.map(|()| new_hourai_list);

        let (new_f_flare_pos, new_e_flare_pos) = unpack_sentinel_pair(Some(&flare_pos));

        let new_data = Self {
            env_uuid,
            uuid,
            f_flare_pos: new_f_flare_pos,
            e_flare_pos: new_e_flare_pos,
            hourai_list: new_hourai_list_wrap,
        };

        if new_data.f_flare_pos.is_none()
            && new_data.e_flare_pos.is_none()
            && new_data.hourai_list.is_none()
        {
            return None;
        }

        table.friendly_support_hourai_list.push(new_data);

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
pub struct FriendlySupportHourai {
    pub env_uuid: EnvInfoId,
    pub uuid: FriendlySupportHouraiId,
    pub index: i32,
    pub at: Option<i32>,
    #[cfg(schema_since = "0.7.0")]
    pub sp_type: Option<i32>,
    #[cfg(schema_since = "0.7.0")]
    pub is_night_carrier_attack: Option<bool>,
    pub df: Option<Vec<i32>>,
    pub cl: Option<Vec<i32>>,
    pub damage: Option<Vec<i32>>,
    pub at_eflag: Option<i32>,
    pub si: Option<Vec<Option<i32>>>,
    pub protect_flag: Option<Vec<bool>>,
    pub f_now_hps: Option<Vec<i32>>,
    pub e_now_hps: Option<Vec<i32>>,
}

impl FriendlySupportHourai {
    pub fn new_ret_option(
        _ts: uuid::Timestamp,
        uuid: Uuid,
        data: kc_api_interface::battle::MidnightHougeki,
        table: &mut PortTable,
        env_uuid: EnvInfoId,
    ) -> Option<()> {
        unpack_interface!(data => kc_api_interface::battle::MidnightHougeki {
            use: [
                at_list,
                df_list,
                cl_list,
                damage,
                at_eflag,
                si_list,
                #[cfg(schema_since = "0.7.0")]
                sp_list,
                #[cfg(schema_since = "0.7.0")]
                n_mother_list,
                protect_flag: mut protect_flag,
                f_now_hps,
                e_now_hps,
            ],
            ignore: [
                #[cfg(schema_until = "0.7.0")]
                sp_list,       // added as `sp_type` starting in schema v0.7.0
                #[cfg(schema_until = "0.7.0")]
                n_mother_list, // added as `is_night_carrier_attack` starting in schema v0.7.0
            ],
        });

        let at_list = at_list.as_deref()?;
        table.friendly_support_hourai.reserve(at_list.len());
        for (i, &at) in at_list.iter().enumerate() {
            let new_data = Self {
                env_uuid,
                uuid,
                index: i as i32,
                at: Some(at as i32),
                #[cfg(schema_since = "0.7.0")]
                sp_type: sp_list.as_deref().and_then(|v| v.get(i).map(|&x| x as i32)),
                #[cfg(schema_since = "0.7.0")]
                is_night_carrier_attack: n_mother_list
                    .as_deref()
                    .and_then(|v| v.get(i).map(|&x| x == 1)),
                df: df_list
                    .as_deref()
                    .and_then(|v| v.get(i))
                    .map(|v| v.as_slice().into_i32()),
                cl: cl_list
                    .as_deref()
                    .and_then(|v| v.get(i))
                    .map(|v| v.as_slice().into_i32()),
                damage: damage
                    .as_deref()
                    .and_then(|v| v.get(i))
                    .map(|v| v.as_slice().into_i32()),
                at_eflag: at_eflag
                    .as_deref()
                    .and_then(|values| values.get(i))
                    .map(|&v| v as i32),
                si: si_list
                    .as_deref()
                    .and_then(|v| v.get(i))
                    .map(|v| v.as_slice().into_i32()),
                protect_flag: protect_flag
                    .as_deref_mut()
                    .and_then(|x| x.get_mut(i))
                    .map(std::mem::take),
                f_now_hps: f_now_hps.get(i).map(|v| v.as_slice().into_i32()),
                e_now_hps: e_now_hps.get(i).map(|v| v.as_slice().into_i32()),
            };

            table.friendly_support_hourai.push(new_data);
        }

        Some(())
    }
}

#[cfg(schema_since = "0.5.0")]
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
pub struct BattleResult {
    pub env_uuid: EnvInfoId,
    pub uuid: BattleResultId,
    pub win_rank: String,
    pub drop_ship_id: Option<i32>,
    #[cfg(schema_since = "0.6.0")]
    pub mvp_ship_indexes: Option<Vec<i32>>,
    pub landing_hp_now: Option<i32>,
    pub landing_hp_max: Option<i32>,
    pub landing_sub_value: Option<i32>,
}

#[cfg(schema_since = "0.5.0")]
impl BattleResult {
    #[allow(clippy::unnecessary_wraps)]
    pub fn new_ret_option(
        _ts: uuid::Timestamp,
        uuid: Uuid,
        data: kc_api_interface::battle::BattleResult,
        table: &mut PortTable,
        env_uuid: EnvInfoId,
    ) -> Option<()> {
        unpack_interface!(data => kc_api_interface::battle::BattleResult {
            use: [
                win_rank,
                drop_ship_id,
                #[cfg(schema_since = "0.6.0")]
                mvp_ship_indexes,
                landing_hp_now,
                landing_hp_max,
                landing_sub_value,
            ],
            ignore: [
                escape_flag,     // post-battle FCF prompt state (already reflected in next cell Battle.f_escape_idx)
                escape_idx,      // FCF candidate index (already reflected in next cell Battle.f_escape_idx)
                tow_idx,         // FCF escort candidate index (already reflected in next cell Battle.f_escape_idx)
                escape_accepted, // realtime UI flag only
                #[cfg(schema_until = "0.6.0")]
                mvp_ship_indexes,
            ],
        });

        #[cfg(schema_since = "0.6.0")]
        let mvp_ship_indexes = mvp_ship_indexes.as_ref().map(|indexes| {
            indexes
                .iter()
                .map(|index| *index as i32)
                .collect::<Vec<i32>>()
        });

        let new_data = Self {
            env_uuid,
            uuid,
            win_rank,
            drop_ship_id: drop_ship_id.map(|id| id as i32),
            #[cfg(schema_since = "0.6.0")]
            mvp_ship_indexes,
            landing_hp_now: landing_hp_now.map(|hp| hp as i32),
            landing_hp_max: landing_hp_max.map(|hp| hp as i32),
            landing_sub_value: landing_sub_value.map(|value| value as i32),
        };

        table.battle_result.push(new_data);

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
pub struct Battle {
    pub env_uuid: EnvInfoId,
    pub uuid: BattleId,
    pub index: i32,
    pub battle_order: Vec<i32>,
    pub timestamp: Option<i64>,
    pub midnight_timestamp: Option<i64>,
    pub cell_id: i32,
    #[cfg(schema_until = "0.5.0")]
    pub f_deck_id: Option<OwnDeckId>,
    pub e_deck_id: Option<EnemyDeckId>,
    pub friend_deck_id: Option<FriendDeckId>,
    pub support_deck_id: Option<SupportDeckId>,
    pub f_formation: Option<i32>,
    pub e_formation: Option<i32>,
    #[cfg(schema_since = "0.7.0")]
    pub engagement: Option<i32>,
    pub f_total_damages: Option<Vec<i32>>,
    pub e_total_damages: Option<Vec<i32>>,
    pub friend_total_damages: Option<Vec<i32>>,
    pub midnight_f_total_damages: Option<Vec<i32>>,
    pub midnight_e_total_damages: Option<Vec<i32>>,
    pub f_reconnaissance: Option<i32>,
    #[cfg(schema_until = "0.7.0")]
    pub e_reconnaissance: Option<i32>,
    pub f_escape_idx: Option<Vec<i32>>,
    pub smoke_type: Option<i32>,
    pub f_combat_ration: Option<Vec<i32>>,
    pub balloon_flag: Option<i32>,
    #[cfg(schema_since = "0.7.0")]
    pub e_balloon_count: Option<i32>,
    pub air_base_assault: Option<AirBaseAssultId>,
    pub carrier_base_assault: Option<CarrierBaseAssaultId>,
    pub air_base_air_attacks: Option<AirBaseAirAttackListId>,
    pub opening_air_attack: Option<OpeningAirAttackListId>,
    pub support_hourai: Option<SupportHouraiId>,
    pub support_airattack: Option<SupportAirattackId>,
    #[cfg(schema_since = "0.5.0")]
    pub night_support_hourai: Option<NightSupportHouraiId>,
    #[cfg(schema_since = "0.5.0")]
    pub night_support_airattack: Option<NightSupportAirattackId>,
    pub opening_taisen: Option<OpeningTaisenListId>,
    pub opening_raigeki: Option<OpeningRaigekiId>,
    pub hougeki: Option<HougekiListId>,
    pub closing_raigeki: Option<ClosingRaigekiId>,
    pub friendly_force_attack: Option<FriendlySupportHouraiListId>,
    pub midnight_hougeki: Option<MidnightHougekiListId>,
    #[cfg(schema_since = "0.6.0")]
    pub f_nowhps: Option<Vec<Option<i32>>>,
    #[cfg(schema_until = "0.6.0")]
    pub f_nowhps: Option<Vec<i32>>,

    #[cfg(schema_since = "0.6.0")]
    pub e_nowhps: Option<Vec<Option<i32>>>,
    #[cfg(schema_until = "0.6.0")]
    pub e_nowhps: Option<Vec<i32>>,

    #[cfg(schema_since = "0.6.0")]
    pub midnight_f_nowhps: Option<Vec<Option<i32>>>,
    #[cfg(schema_until = "0.6.0")]
    pub midnight_f_nowhps: Option<Vec<i32>>,

    #[cfg(schema_since = "0.6.0")]
    pub midnight_e_nowhps: Option<Vec<Option<i32>>>,
    #[cfg(schema_until = "0.6.0")]
    pub midnight_e_nowhps: Option<Vec<i32>>,
    #[cfg(schema_since = "0.5.0")]
    pub battle_result: Option<BattleResultId>,
}

impl Battle {
    pub fn new_ret_option(
        ts: uuid::Timestamp,
        uuid: Uuid,
        data: kc_api_interface::battle::Battle,
        table: &mut PortTable,
        dedup: &mut DedupCache,
        env_uuid: EnvInfoId,
        index: usize,
    ) {
        // Borrow fields needed by EnemyDeck and FriendDeck before moving remaining fields out of `data`.
        let new_e_deck_id = {
            let uuid = Uuid::new_v7(ts);
            EnemyDeck::new_ret_option(ts, uuid, &data, table, env_uuid).map(|()| uuid)
        };
        let new_friend_deck_id = {
            let uuid = Uuid::new_v7(ts);
            FriendDeck::new_ret_option(ts, uuid, &data, table, env_uuid).map(|()| uuid)
        };

        #[cfg(schema_since = "0.7.0")]
        let e_balloon_count: Option<i32> = if data.balloon_flag == Some(1) && data.timestamp.is_some()
        {
            // Matches main.js PhaseEnemyEnter._enterEnemies (`balloon_cell == 1 && phase == "day"`,
            // L221719), ShipModel.hasBalloon (`ENEMY_BALLOON = [1640]`, L5157/L30837), and
            // LayerBalloon.LIMIT_NUM = 3 (L254285). Night-only battles (`timestamp == None`)
            // never fly balloons on screen.
            const ENEMY_BALLOON_IDS: &[i64] = &[1640];
            const BALLOON_LIMIT: usize = 3;
            data.e_slot.as_deref().map(|slots| {
                slots
                    .iter()
                    .enumerate()
                    .filter(|(idx, ship_slots)| {
                        let alive = data
                            .e_nowhps
                            .as_deref()
                            .and_then(|hps| hps.get(*idx).copied().flatten())
                            .is_none_or(|hp| hp > 0);
                        alive && ship_slots.iter().any(|id| ENEMY_BALLOON_IDS.contains(id))
                    })
                    .count()
                    .min(BALLOON_LIMIT) as i32
            })
        } else {
            None
        };

        unpack_interface!(data => kc_api_interface::battle::Battle {
            use: [
                battle_order,
                timestamp,
                midnight_timestamp,
                cell_id,
                #[cfg(schema_until = "0.5.0")]
                deck_id,
                formation,
                f_total_damages,
                e_total_damages,
                friend_total_damages,
                midnight_f_total_damages,
                midnight_e_total_damages,
                reconnaissance,
                escape_idx,
                smoke_type,
                combat_ration,
                balloon_flag,
                air_base_assault,
                carrier_base_assault,
                air_base_air_attacks,
                opening_air_attack,
                support_attack,
                #[cfg(schema_since = "0.5.0")]
                night_support_attack,
                opening_taisen,
                opening_raigeki,
                hougeki,
                closing_raigeki,
                friendly_force_attack,
                midnight_flare_pos,
                midnight_touchplane,
                midnight_hougeki,
                f_nowhps,
                e_nowhps,
                midnight_f_nowhps,
                midnight_e_nowhps,
                #[cfg(schema_since = "0.5.0")]
                battle_result,
            ],
            ignore: [
                enemy_ship_id,   // persisted via EnemyDeck::new_ret_option above
                e_lv,            // persisted via EnemyDeck::new_ret_option above
                e_params,        // persisted via EnemyDeck::new_ret_option above
                f_params,        // already stored on OwnShip (f_deck_before_id / f_deck_after_id)
                e_slot,          // persisted via EnemyDeck::new_ret_option above
                e_hp_max,        // persisted via EnemyDeck::new_ret_option above
                e_combined_flag, // persisted via EnemyDeck::new_ret_option above
                #[cfg(schema_since = "0.5.0")]
                deck_id,         // OwnDeck moved to Cells.f_deck_before_id / f_deck_after_id in 0.5.0
                #[cfg(schema_until = "0.5.0")]
                night_support_attack,
                #[cfg(schema_until = "0.5.0")]
                battle_result,
            ],
        });

        let new_battle_order: Vec<i32> = battle_order
            .map(|order| {
                order
                    .into_iter()
                    .map(|battle_type| battle_type.phase_key() as i32)
                    .collect()
            })
            .unwrap_or_default();

        #[cfg(schema_until = "0.5.0")]
        let new_f_deck_id = deck_id.and_then(|deck_id| {
            dedup.new_ret_uuid("own_deck", deck_id, ts, |uuid| {
                let cache = true;
                OwnDeck::new_ret_option(ts, uuid, deck_id, table, env_uuid, cache)
            })
        });

        let new_support_deck_id = {
            let support_deck_source = support_attack.as_ref().and_then(|attack| {
                attack
                    .support_airatack
                    .as_ref()
                    .map(|air| air.deck_id)
                    .or_else(|| attack.support_hourai.as_ref().map(|hourai| hourai.deck_id))
            });
            #[cfg(schema_since = "0.5.0")]
            let support_deck_source = support_deck_source.or_else(|| {
                night_support_attack.as_ref().and_then(|attack| {
                    attack
                        .airatack
                        .as_ref()
                        .map(|air| air.deck_id)
                        .or_else(|| attack.hourai.as_ref().map(|hourai| hourai.deck_id))
                })
            });

            support_deck_source.and_then(|deck_id| {
                dedup.new_ret_uuid("support_deck", deck_id, ts, |uuid| {
                    let cashe = true;
                    SupportDeck::new_ret_option(ts, uuid, deck_id, table, env_uuid, cashe)
                })
            })
        };

        let new_air_base_assault = {
            let uuid = Uuid::new_v7(ts);
            air_base_assault
                .and_then(|assult| {
                    AirBaseAssult::new_ret_option(ts, uuid, assult, table, dedup, env_uuid)
                })
                .map(|()| uuid)
        };
        let new_carrier_base_assault = {
            let uuid = Uuid::new_v7(ts);
            carrier_base_assault
                .and_then(|assult| {
                    CarrierBaseAssault::new_ret_option(ts, uuid, assult, table, env_uuid)
                })
                .map(|()| uuid)
        };
        let new_air_base_air_attacks = {
            let uuid = Uuid::new_v7(ts);
            air_base_air_attacks
                .and_then(|attacks| {
                    AirBaseAirAttackList::new_ret_option(ts, uuid, attacks, table, dedup, env_uuid)
                })
                .map(|()| uuid)
        };
        let new_opening_air_attack = {
            let uuid = Uuid::new_v7(ts);
            opening_air_attack
                .and_then(|attack| {
                    OpeningAirAttackList::new_ret_option(ts, uuid, attack, table, env_uuid)
                })
                .map(|()| uuid)
        };

        let (support_hourai_data, support_airattack_data) = match support_attack {
            Some(attack) => {
                unpack_interface!(attack => kc_api_interface::battle::SupportAttack {
                    use: [support_hourai, support_airatack],
                });
                (support_hourai, support_airatack)
            }
            None => (None, None),
        };
        let new_support_hourai = {
            let uuid = Uuid::new_v7(ts);
            support_hourai_data
                .and_then(|hourai| SupportHourai::new_ret_option(ts, uuid, hourai, table, env_uuid))
                .map(|()| uuid)
        };
        let new_support_airattack = {
            let uuid = Uuid::new_v7(ts);
            support_airattack_data
                .and_then(|airattack| {
                    SupportAirattack::new_ret_option(ts, uuid, airattack, table, env_uuid)
                })
                .map(|()| uuid)
        };

        #[cfg(schema_since = "0.6.0")]
        let (night_support_hourai_data, night_support_airattack_data) = match night_support_attack {
            Some(attack) => {
                unpack_interface!(attack => kc_api_interface::battle::NightSupportAttack {
                    use: [hourai, airatack],
                });
                (hourai, airatack)
            }
            None => (None, None),
        };
        #[cfg(schema_since = "0.6.0")]
        let new_night_support_hourai = {
            let uuid = Uuid::new_v7(ts);
            night_support_hourai_data
                .and_then(|hourai| {
                    NightSupportHourai::new_ret_option(ts, uuid, hourai, table, env_uuid)
                })
                .map(|()| uuid)
        };
        #[cfg(all(schema_since = "0.5.0", schema_until = "0.6.0"))]
        let new_night_support_hourai = None;

        #[cfg(schema_since = "0.6.0")]
        let new_night_support_airattack = {
            let uuid = Uuid::new_v7(ts);
            night_support_airattack_data
                .and_then(|airattack| {
                    SupportAirattack::new_ret_option_night(ts, uuid, airattack, table, env_uuid)
                })
                .map(|()| uuid)
        };
        #[cfg(all(schema_since = "0.5.0", schema_until = "0.6.0"))]
        let new_night_support_airattack = None;

        let new_opening_taisen = {
            let uuid = Uuid::new_v7(ts);
            opening_taisen
                .and_then(|taisen| {
                    OpeningTaisenList::new_ret_option(ts, uuid, taisen, table, env_uuid)
                })
                .map(|()| uuid)
        };
        let new_opening_raigeki = {
            let uuid = Uuid::new_v7(ts);
            opening_raigeki
                .and_then(|raigeki| {
                    OpeningRaigeki::new_ret_option(ts, uuid, raigeki, table, env_uuid)
                })
                .map(|()| uuid)
        };
        let new_hougeki = {
            let uuid = Uuid::new_v7(ts);
            hougeki
                .and_then(|hougeki| HougekiList::new_ret_option(ts, uuid, hougeki, table, env_uuid))
                .map(|()| uuid)
        };
        let new_closing_raigeki = {
            let uuid = Uuid::new_v7(ts);
            closing_raigeki
                .and_then(|raigeki| {
                    ClosingRaigeki::new_ret_option(ts, uuid, raigeki, table, env_uuid)
                })
                .map(|()| uuid)
        };
        let new_friendly_force_attack = {
            let uuid = Uuid::new_v7(ts);
            friendly_force_attack
                .and_then(|attack| {
                    unpack_interface!(attack => kc_api_interface::battle::FriendlyForceAttack {
                        use: [support_hourai],
                        ignore: [
                            fleet_info, // persisted via FriendDeck::new_ret_option above
                        ],
                    });
                    support_hourai.and_then(|hourai| {
                        FriendlySupportHouraiList::new_ret_option(ts, uuid, hourai, table, env_uuid)
                    })
                })
                .map(|()| uuid)
        };
        let new_midnight_hougeki = {
            let uuid = Uuid::new_v7(ts);
            MidnightHougekiList::new_ret_option(
                ts,
                uuid,
                midnight_hougeki,
                midnight_flare_pos.as_deref(),
                midnight_touchplane.as_deref(),
                table,
                env_uuid,
            )
            .map(|()| uuid)
        };

        #[cfg(schema_since = "0.6.0")]
        let new_f_nowhps = f_nowhps;
        #[cfg(schema_until = "0.6.0")]
        let new_f_nowhps = f_nowhps
            .map(|v| v.into_iter().map(|x| x.unwrap_or(-1)).collect::<Vec<i64>>());

        #[cfg(schema_since = "0.6.0")]
        let new_e_nowhps = e_nowhps;
        #[cfg(schema_until = "0.6.0")]
        let new_e_nowhps = e_nowhps
            .map(|v| v.into_iter().map(|x| x.unwrap_or(-1)).collect::<Vec<i64>>());

        #[cfg(schema_since = "0.6.0")]
        let new_midnight_f_nowhps = midnight_f_nowhps;
        #[cfg(schema_until = "0.6.0")]
        let new_midnight_f_nowhps = midnight_f_nowhps
            .map(|v| v.into_iter().map(|x| x.unwrap_or(-1)).collect::<Vec<i64>>());

        #[cfg(schema_since = "0.6.0")]
        let new_midnight_e_nowhps = midnight_e_nowhps;
        #[cfg(schema_until = "0.6.0")]
        let new_midnight_e_nowhps = midnight_e_nowhps
            .map(|v| v.into_iter().map(|x| x.unwrap_or(-1)).collect::<Vec<i64>>());

        #[cfg(schema_since = "0.5.0")]
        let new_battle_result = {
            let uuid = Uuid::new_v7(ts);
            battle_result
                .and_then(|result| BattleResult::new_ret_option(ts, uuid, result, table, env_uuid))
                .map(|()| uuid)
        };

        let (f_formation, e_formation, engagement) = unpack_formation(formation.as_deref());
        // Night-only battles (`timestamp == None`) never run PhaseFormation (L221300-221410).
        #[cfg(schema_since = "0.7.0")]
        let engagement = if timestamp.is_some() { engagement } else { None };
        #[cfg(schema_until = "0.7.0")]
        let _ = engagement;
        // PhaseSakuteki (L225295-225566) never renders enemy reconnaissance (`api_search[1]`).
        let (f_reconnaissance, e_reconnaissance) = unpack_reconnaissance(reconnaissance.as_deref());
        #[cfg(schema_since = "0.7.0")]
        let _ = e_reconnaissance;

        let new_data = Self {
            env_uuid,
            uuid,
            index: index as i32,
            battle_order: new_battle_order,
            timestamp,
            midnight_timestamp,
            cell_id: cell_id as i32,
            #[cfg(schema_until = "0.5.0")]
            f_deck_id: new_f_deck_id,
            e_deck_id: new_e_deck_id,
            friend_deck_id: new_friend_deck_id,
            support_deck_id: new_support_deck_id,
            f_formation,
            e_formation,
            #[cfg(schema_since = "0.7.0")]
            engagement,
            f_total_damages: f_total_damages.into_i32(),
            e_total_damages: e_total_damages.into_i32(),
            friend_total_damages: friend_total_damages.into_i32(),
            midnight_f_total_damages: midnight_f_total_damages.into_i32(),
            midnight_e_total_damages: midnight_e_total_damages.into_i32(),
            f_reconnaissance,
            #[cfg(schema_until = "0.7.0")]
            e_reconnaissance,
            f_escape_idx: escape_idx.into_i32(),
            smoke_type: smoke_type.map(|value| value as i32),
            f_combat_ration: combat_ration.into_i32(),
            balloon_flag: balloon_flag.map(|value| value as i32),
            #[cfg(schema_since = "0.7.0")]
            e_balloon_count,
            air_base_assault: new_air_base_assault,
            carrier_base_assault: new_carrier_base_assault,
            air_base_air_attacks: new_air_base_air_attacks,
            opening_air_attack: new_opening_air_attack,
            support_hourai: new_support_hourai,
            support_airattack: new_support_airattack,
            #[cfg(schema_since = "0.5.0")]
            night_support_hourai: new_night_support_hourai,
            #[cfg(schema_since = "0.5.0")]
            night_support_airattack: new_night_support_airattack,
            opening_taisen: new_opening_taisen,
            opening_raigeki: new_opening_raigeki,
            hougeki: new_hougeki,
            closing_raigeki: new_closing_raigeki,
            friendly_force_attack: new_friendly_force_attack,
            midnight_hougeki: new_midnight_hougeki,
            f_nowhps: new_f_nowhps.into_i32(),
            e_nowhps: new_e_nowhps.into_i32(),
            midnight_f_nowhps: new_midnight_f_nowhps.into_i32(),
            midnight_e_nowhps: new_midnight_e_nowhps.into_i32(),
            #[cfg(schema_since = "0.5.0")]
            battle_result: new_battle_result,
        };

        table.battle.push(new_data);
    }
}
