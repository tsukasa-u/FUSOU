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
    pub f_loss_plane1: i32,
    pub f_loss_plane2: i32,
    pub f_damages: Option<Vec<i32>>,
    pub f_now_hps: Vec<i32>,
    pub e_plane_from: Option<Vec<i32>>,
    pub e_touch_plane: Option<i32>,
    pub e_loss_plane1: i32,
    pub e_loss_plane2: i32,
    pub e_damages: Option<Vec<i32>>,
    pub e_now_hps: Vec<i32>,
    pub f_sprite_fly_count: Option<i32>,
    pub e_sprite_fly_count: Option<i32>,
    pub f_sprite_crash_count: Option<i32>,
    pub e_sprite_crash_count: Option<i32>,
    pub f_sprite_damage_count: Option<i32>,
    pub e_sprite_damage_count: Option<i32>,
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
        let f_airbase_nos = (!data.f_maxhps.is_empty()).then(|| {
            (1..=data.f_maxhps.len())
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
        let (_, squadron_planes) =
            flatten_map_squadron_plane(data.air_base_attack.map_squadron_plane);

        let new_data = Self {
            env_uuid,
            uuid,
            index: index as i32,
            cell_no: cell_no as i32,
            f_formation: data.formation.first().copied().into_i32(),
            e_formation: data.formation.get(1).copied().into_i32(),
            #[cfg(schema_since = "0.6.0")]
            f_airbase_base_nos,
            #[cfg(schema_until = "0.6.0")]
            f_airbase_ids,
            e_deck_ids,
            f_max_hps: data.f_maxhps.into_i32(),
            f_total_damages: data.f_total_damages.into_i32(),
            e_total_damages: data.e_total_damages.into_i32(),
            air_superiority: data.air_base_attack.air_superiority.into_i32(),
            f_plane_from: data.air_base_attack.f_damage.plane_from.into_i32(),
            f_touch_plane: data.air_base_attack.f_damage.touch_plane.into_i32(),
            f_loss_plane1: data.air_base_attack.f_damage.loss_plane1 as i32,
            f_loss_plane2: data.air_base_attack.f_damage.loss_plane2 as i32,
            f_damages: data.air_base_attack.f_damage.damages.into_i32(),
            f_now_hps: data.air_base_attack.f_damage.now_hps.into_i32(),
            e_plane_from: data.air_base_attack.e_damage.plane_from.into_i32(),
            e_touch_plane: data.air_base_attack.e_damage.touch_plane.into_i32(),
            e_loss_plane1: data.air_base_attack.e_damage.loss_plane1 as i32,
            e_loss_plane2: data.air_base_attack.e_damage.loss_plane2 as i32,
            e_damages: data.air_base_attack.e_damage.damages.into_i32(),
            e_now_hps: data.air_base_attack.e_damage.now_hps.into_i32(),
            f_sprite_fly_count: data.air_base_attack.f_sprite_fly_count.into_i32(),
            e_sprite_fly_count: data.air_base_attack.e_sprite_fly_count.into_i32(),
            f_sprite_crash_count: data.air_base_attack.f_sprite_crash_count.into_i32(),
            e_sprite_crash_count: data.air_base_attack.e_sprite_crash_count.into_i32(),
            f_sprite_damage_count: data.air_base_attack.f_sprite_damage_count.into_i32(),
            e_sprite_damage_count: data.air_base_attack.e_sprite_damage_count.into_i32(),
            squadron_planes,
            lost_kind: data.lost_kind as i32,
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
        mut data: kc_api_interface::battle::Hougeki,
        table: &mut PortTable,
        env_uuid: EnvInfoId,
        index: usize,
    ) -> Option<()> {
        let data_len = data.at_list.len();
        table.hougeki.reserve(data_len);
        for i in 0..data_len {
            let new_data = Self {
                env_uuid,
                uuid,
                index_1: index as i32,
                index_2: i as i32,
                at: data.at_list[i] as i32,
                at_type: data.at_type[i] as i32,
                df: data.df_list[i].as_slice().into_i32(),
                cl: data.cl_list[i].as_slice().into_i32(),
                damage: data.damage[i].as_slice().into_i32(),
                at_eflag: data.at_eflag[i] as i32,
                si: data.si_list[i].as_slice().into_i32(),
                protect_flag: std::mem::take(&mut data.protect_flag[i]),
                f_now_hps: data.f_now_hps[i].as_slice().into_i32(),
                e_now_hps: data.e_now_hps[i].as_slice().into_i32(),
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

        let new_data = Self {
            env_uuid,
            uuid,
            f_flare_pos: midnight_flare_pos.and_then(|pos| (pos[0] != -1).then_some(pos[0] as i32)),
            f_touch_plane: midnight_touchplane
                .and_then(|plane| (plane[0] != -1).then_some(plane[0] as i32)),
            e_flare_pos: midnight_flare_pos.and_then(|pos| (pos[1] != -1).then_some(pos[1] as i32)),
            e_touch_plane: midnight_touchplane
                .and_then(|plane| (plane[1] != -1).then_some(plane[1] as i32)),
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
        mut data: kc_api_interface::battle::MidnightHougeki,
        table: &mut PortTable,
        env_uuid: EnvInfoId,
    ) -> Option<()> {
        let at_list = data.at_list.as_deref()?;
        table.midnight_hougeki.reserve(at_list.len());
        for (i, &at) in at_list.iter().enumerate() {
            let new_data = Self {
                env_uuid,
                uuid,
                index: i as i32,
                at: Some(at as i32),
                df: data.df_list.as_deref().map(|v| v[i].as_slice().into_i32()),
                cl: data.cl_list.as_deref().map(|v| v[i].as_slice().into_i32()),
                damage: data.damage.as_deref().map(|v| v[i].as_slice().into_i32()),
                at_eflag: data.at_eflag.as_deref().map(|values| values[i] as i32),
                si: data.si_list.as_deref().map(|v| v[i].as_slice().into_i32()),
                protect_flag: data
                    .protect_flag
                    .as_deref_mut()
                    .map(|x| std::mem::take(&mut x[i])),
                f_now_hps: Some(data.f_now_hps[i].as_slice().into_i32()),
                e_now_hps: Some(data.e_now_hps[i].as_slice().into_i32()),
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
        mut data: kc_api_interface::battle::OpeningTaisen,
        table: &mut PortTable,
        env_uuid: EnvInfoId,
    ) -> Option<()> {
        let data_len = data.at_list.len();
        table.opening_taisen.reserve(data_len);
        for i in 0..data_len {
            let new_data = Self {
                env_uuid,
                uuid,
                index: i as i32,
                at: data.at_list[i] as i32,
                at_type: data.at_type[i] as i32,
                df: data.df_list[i].as_slice().into_i32(),
                cl: data.cl_list[i].as_slice().into_i32(),
                damage: data.damage[i].as_slice().into_i32(),
                at_eflag: data.at_eflag[i] as i32,
                si: data.si_list[i].as_slice().into_i32(),
                protect_flag: std::mem::take(&mut data.protect_flag[i]),
                f_now_hps: data.f_now_hps[i].as_slice().into_i32(),
                e_now_hps: data.e_now_hps[i].as_slice().into_i32(),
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
        let new_data = Self {
            env_uuid,
            uuid,
            f_dam: data.fdam.into_i32(),
            e_dam: data.edam.into_i32(),
            f_rai: data.frai.into_iter().map(|value| value as i32).collect(),
            e_rai: data.erai.into_iter().map(|value| value as i32).collect(),
            f_cl: data.fcl.into_iter().map(|value| value as i32).collect(),
            e_cl: data.ecl.into_iter().map(|value| value as i32).collect(),
            f_protect_flag: data.f_protect_flag,
            e_protect_flag: data.e_protect_flag,
            f_now_hps: data
                .f_now_hps
                .into_iter()
                .map(|value| value as i32)
                .collect(),
            e_now_hps: data
                .e_now_hps
                .into_iter()
                .map(|value| value as i32)
                .collect(),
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
        let new_data = Self {
            env_uuid,
            uuid,
            f_dam: data.fdam.into_i32(),
            e_dam: data.edam.into_i32(),
            f_rai: data
                .frai_list_items
                .into_iter()
                .map(IntoI32::into_i32)
                .collect(),
            e_rai: data
                .erai_list_items
                .into_iter()
                .map(IntoI32::into_i32)
                .collect(),
            f_cl: data
                .fcl_list
                .into_iter()
                .map(|value| value as i32)
                .collect(),
            e_cl: data
                .ecl_list
                .into_iter()
                .map(|value| value as i32)
                .collect(),
            f_protect_flag: data.f_protect_flag,
            e_protect_flag: data.e_protect_flag,
            f_now_hps: data
                .f_now_hps
                .into_iter()
                .map(|value| value as i32)
                .collect(),
            e_now_hps: data
                .e_now_hps
                .into_iter()
                .map(|value| value as i32)
                .collect(),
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
    pub f_loss_plane1: i32,
    pub f_loss_plane2: i32,
    pub f_damages: Option<Vec<i32>>,
    pub f_cl: Option<Vec<i32>>,
    pub f_rai_flag: Option<Vec<Option<i32>>>,
    pub f_bak_flag: Option<Vec<Option<i32>>>,
    pub f_protect_flag: Option<Vec<bool>>,
    pub f_now_hps: Vec<i32>,
    pub e_plane_from: Option<Vec<i32>>,
    pub e_touch_plane: Option<i32>,
    pub e_loss_plane1: i32,
    pub e_loss_plane2: i32,
    pub e_damages: Option<Vec<i32>>,
    pub e_cl: Option<Vec<i32>>,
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
    #[cfg(schema_since = "0.5.0")]
    pub f_sprite_crash_stage1_count: Option<i32>,
    #[cfg(schema_since = "0.5.0")]
    pub f_sprite_crash_stage2_count: Option<i32>,
    #[cfg(schema_since = "0.5.0")]
    pub e_sprite_crash_stage1_count: Option<i32>,
    #[cfg(schema_since = "0.5.0")]
    pub e_sprite_crash_stage2_count: Option<i32>,
    #[cfg(schema_since = "0.5.0")]
    pub f_sprite_damage_stage1_count: Option<i32>,
    #[cfg(schema_since = "0.5.0")]
    pub f_sprite_damage_stage2_count: Option<i32>,
    #[cfg(schema_since = "0.5.0")]
    pub e_sprite_damage_stage1_count: Option<i32>,
    #[cfg(schema_since = "0.5.0")]
    pub e_sprite_damage_stage2_count: Option<i32>,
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
        let (airfire_idx, airfire_use_item) = match data.air_fire {
            Some(fire) => (Some(fire.idx as i32), Some(fire.use_item.into_i32())),
            None => (None, None),
        };
        let new_data = Self {
            env_uuid,
            uuid,
            index: index as i32,
            f_plane_from: data.f_damage.plane_from.into_i32(),
            f_touch_plane: data.f_damage.touch_plane.into_i32(),
            f_loss_plane1: data.f_damage.loss_plane1 as i32,
            f_loss_plane2: data.f_damage.loss_plane2 as i32,
            f_damages: data.f_damage.damages.into_i32(),
            f_cl: data.f_damage.cl.into_i32(),
            f_rai_flag: data.f_damage.rai_flag.into_i32(),
            f_bak_flag: data.f_damage.bak_flag.into_i32(),
            f_protect_flag: data.f_damage.protect_flag,
            f_now_hps: data.f_damage.now_hps.into_i32(),
            e_plane_from: data.e_damage.plane_from.into_i32(),
            e_touch_plane: data.e_damage.touch_plane.into_i32(),
            e_loss_plane1: data.e_damage.loss_plane1 as i32,
            e_loss_plane2: data.e_damage.loss_plane2 as i32,
            e_damages: data.e_damage.damages.into_i32(),
            e_cl: data.e_damage.cl.into_i32(),
            e_rai_flag: data.e_damage.rai_flag.into_i32(),
            e_bak_flag: data.e_damage.bak_flag.into_i32(),
            e_protect_flag: data.e_damage.protect_flag,
            e_now_hps: data.e_damage.now_hps.into_i32(),
            airfire_idx,
            airfire_use_item,
            air_superiority: data.air_superiority.map(|value| value as i32),
            #[cfg(schema_since = "0.5.0")]
            f_sprite_fly_count: data.f_sprite_fly_count.map(|value| value as i32),
            #[cfg(schema_since = "0.5.0")]
            e_sprite_fly_count: data.e_sprite_fly_count.map(|value| value as i32),
            #[cfg(schema_since = "0.5.0")]
            f_sprite_crash_stage1_count: data.f_sprite_crash_count_stage1.map(|value| value as i32),
            #[cfg(schema_since = "0.5.0")]
            f_sprite_crash_stage2_count: data.f_sprite_crash_count_stage2.map(|value| value as i32),
            #[cfg(schema_since = "0.5.0")]
            e_sprite_crash_stage1_count: data.e_sprite_crash_count_stage1.map(|value| value as i32),
            #[cfg(schema_since = "0.5.0")]
            e_sprite_crash_stage2_count: data.e_sprite_crash_count_stage2.map(|value| value as i32),
            #[cfg(schema_since = "0.5.0")]
            f_sprite_damage_stage1_count: data
                .f_sprite_damage_count_stage1
                .map(|value| value as i32),
            #[cfg(schema_since = "0.5.0")]
            f_sprite_damage_stage2_count: data
                .f_sprite_damage_count_stage2
                .map(|value| value as i32),
            #[cfg(schema_since = "0.5.0")]
            e_sprite_damage_stage1_count: data
                .e_sprite_damage_count_stage1
                .map(|value| value as i32),
            #[cfg(schema_since = "0.5.0")]
            e_sprite_damage_stage2_count: data
                .e_sprite_damage_count_stage2
                .map(|value| value as i32),
            #[cfg(schema_since = "0.5.0")]
            f_sprite_non_normal_count: data.f_sprite_non_normal_count.map(|v| v as i32),
            #[cfg(schema_since = "0.5.0")]
            e_sprite_non_normal_count: data.e_sprite_non_normal_count.map(|v| v as i32),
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
        let new_air_base_air_attack = Uuid::new_v7(ts);
        let has_any = data.attacks.into_iter().enumerate().fold(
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
    #[cfg(schema_since = "0.6.0")]
    pub air_superiority: Option<i32>,
    pub f_plane_from: Option<Vec<i32>>,
    pub f_touch_plane: Option<i32>,
    pub f_loss_plane1: i32,
    pub f_loss_plane2: i32,
    pub f_damages: Option<Vec<i32>>,
    pub f_cl: Option<Vec<i32>>,
    pub f_rai_flag: Option<Vec<Option<i32>>>,
    pub f_bak_flag: Option<Vec<Option<i32>>>,
    pub f_protect_flag: Option<Vec<bool>>,
    pub f_now_hps: Vec<i32>,
    pub e_plane_from: Option<Vec<i32>>,
    pub e_touch_plane: Option<i32>,
    pub e_loss_plane1: i32,
    pub e_loss_plane2: i32,
    pub e_damages: Option<Vec<i32>>,
    pub e_cl: Option<Vec<i32>>,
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
    #[cfg(schema_since = "0.5.0")]
    // pub f_sprite_crash_stage1_count: Option<i32>,
    // #[cfg(schema_since = "0.5.0")]
    // pub f_sprite_crash_stage2_count: Option<i32>,
    // #[cfg(schema_since = "0.5.0")]
    // pub e_sprite_crash_stage1_count: Option<i32>,
    // #[cfg(schema_since = "0.5.0")]
    // pub e_sprite_crash_stage2_count: Option<i32>,
    // #[cfg(schema_since = "0.5.0")]
    // pub f_sprite_damage_stage1_count: Option<i32>,
    // #[cfg(schema_since = "0.5.0")]
    // pub f_sprite_damage_stage2_count: Option<i32>,
    // #[cfg(schema_since = "0.5.0")]
    // pub e_sprite_damage_stage1_count: Option<i32>,
    // #[cfg(schema_since = "0.5.0")]
    // pub e_sprite_damage_stage2_count: Option<i32>,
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
        #[cfg(schema_until = "0.6.0")]
        let new_airbase_id =
            resolve_airbase_uuid_from_base_no(ts, table, dedup, env_uuid, data.base_id);

        #[cfg(schema_since = "0.6.0")]
        let new_airbase_base_no = (data.base_id > 0).then_some(data.base_id as i32);

        let new_data = Self {
            env_uuid,
            uuid,
            index: index as i32,
            #[cfg(schema_since = "0.6.0")]
            air_superiority: data.air_superiority.map(|value| value as i32),
            f_plane_from: data.f_damage.plane_from.into_i32(),
            f_touch_plane: data.f_damage.touch_plane.into_i32(),
            f_loss_plane1: data.f_damage.loss_plane1 as i32,
            f_loss_plane2: data.f_damage.loss_plane2 as i32,
            f_damages: data.f_damage.damages.into_i32(),
            f_cl: data.f_damage.cl.into_i32(),
            f_rai_flag: data.f_damage.rai_flag.into_i32(),
            f_bak_flag: data.f_damage.bak_flag.into_i32(),
            f_protect_flag: data.f_damage.protect_flag,
            f_now_hps: data
                .f_damage
                .now_hps
                .into_iter()
                .map(|value| value as i32)
                .collect(),
            e_plane_from: data.e_damage.plane_from.into_i32(),
            e_touch_plane: data.e_damage.touch_plane.into_i32(),
            e_loss_plane1: data.e_damage.loss_plane1 as i32,
            e_loss_plane2: data.e_damage.loss_plane2 as i32,
            e_damages: data.e_damage.damages.into_i32(),
            e_cl: data.e_damage.cl.into_i32(),
            e_rai_flag: data.e_damage.rai_flag.into_i32(),
            e_bak_flag: data.e_damage.bak_flag.into_i32(),
            e_protect_flag: data.e_damage.protect_flag,
            e_now_hps: data
                .e_damage
                .now_hps
                .into_iter()
                .map(|value| value as i32)
                .collect(),
            #[cfg(schema_since = "0.6.0")]
            airbase_base_no: new_airbase_base_no,
            #[cfg(schema_until = "0.6.0")]
            airbase_id: new_airbase_id,
            squadron_plane: data.squadron_plane.into_i32(),
            #[cfg(schema_since = "0.5.0")]
            f_sprite_fly_count: data.f_sprite_fly_count.map(|value| value as i32),
            #[cfg(schema_since = "0.5.0")]
            e_sprite_fly_count: data.e_sprite_fly_count.map(|value| value as i32),
            // #[cfg(schema_since = "0.5.0")]
            // f_sprite_crash_stage1_count: data.f_sprite_crash_stage1_count.map(|value| value as i32),
            // #[cfg(schema_since = "0.5.0")]
            // f_sprite_crash_stage2_count: data.f_sprite_crash_stage2_count.map(|value| value as i32),
            // #[cfg(schema_since = "0.5.0")]
            // e_sprite_crash_stage1_count: data.e_sprite_crash_stage1_count.map(|value| value as i32),
            // #[cfg(schema_since = "0.5.0")]
            // e_sprite_crash_stage2_count: data.e_sprite_crash_stage2_count.map(|value| value as i32),
            // #[cfg(schema_since = "0.5.0")]
            // f_sprite_damage_stage1_count: data
            //     .f_sprite_damage_stage1_count
            //     .map(|value| value as i32),
            // #[cfg(schema_since = "0.5.0")]
            // f_sprite_damage_stage2_count: data
            //     .f_sprite_damage_stage2_count
            //     .map(|value| value as i32),
            // #[cfg(schema_since = "0.5.0")]
            // e_sprite_damage_stage1_count: data
            //     .e_sprite_damage_stage1_count
            //     .map(|value| value as i32),
            // #[cfg(schema_since = "0.5.0")]
            // e_sprite_damage_stage2_count: data
            //     .e_sprite_damage_stage2_count
            //     .map(|value| value as i32),
            #[cfg(schema_since = "0.5.0")]
            f_sprite_non_normal_count: data.f_sprite_non_normal_count.map(|v| v as i32),
            #[cfg(schema_since = "0.5.0")]
            e_sprite_non_normal_count: data.e_sprite_non_normal_count.map(|v| v as i32),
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
    #[cfg(schema_since = "0.6.0")]
    pub air_superiority: Option<i32>,
    pub f_plane_from: Option<Vec<i32>>,
    pub f_touch_plane: Option<i32>,
    pub f_loss_plane1: i32,
    pub f_loss_plane2: i32,
    pub f_damages: Option<Vec<i32>>,
    pub f_cl: Option<Vec<i32>>,
    pub f_rai_flag: Option<Vec<Option<i32>>>,
    pub f_bak_flag: Option<Vec<Option<i32>>>,
    pub f_protect_flag: Option<Vec<bool>>,
    pub f_now_hps: Vec<i32>,
    pub e_plane_from: Option<Vec<i32>>,
    pub e_touch_plane: Option<i32>,
    pub e_loss_plane1: i32,
    pub e_loss_plane2: i32,
    pub e_damages: Option<Vec<i32>>,
    pub e_cl: Option<Vec<i32>>,
    pub e_rai_flag: Option<Vec<Option<i32>>>,
    pub e_bak_flag: Option<Vec<Option<i32>>>,
    pub e_protect_flag: Option<Vec<bool>>,
    pub e_now_hps: Vec<i32>,
    #[cfg(schema_since = "0.5.0")]
    pub f_sprite_fly_count: Option<i32>,
    #[cfg(schema_since = "0.5.0")]
    pub e_sprite_fly_count: Option<i32>,
    #[cfg(schema_since = "0.5.0")]
    pub f_sprite_crash_stage1_count: Option<i32>,
    #[cfg(schema_since = "0.5.0")]
    pub f_sprite_crash_stage2_count: Option<i32>,
    #[cfg(schema_since = "0.5.0")]
    pub e_sprite_crash_stage1_count: Option<i32>,
    #[cfg(schema_since = "0.5.0")]
    pub e_sprite_crash_stage2_count: Option<i32>,
    #[cfg(schema_since = "0.5.0")]
    pub f_sprite_damage_stage1_count: Option<i32>,
    #[cfg(schema_since = "0.5.0")]
    pub f_sprite_damage_stage2_count: Option<i32>,
    #[cfg(schema_since = "0.5.0")]
    pub e_sprite_damage_stage1_count: Option<i32>,
    #[cfg(schema_since = "0.5.0")]
    pub e_sprite_damage_stage2_count: Option<i32>,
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
        #[cfg(schema_since = "0.6.0")]
        let new_airbase_base_nos = {
            let base_count = data.squadron_count.len().max(1);
            Some((1..=base_count).map(|base_no| base_no as i32).collect())
        };

        let new_data = Self {
            env_uuid,
            uuid,
            squadron_plane: data
                .squadron_plane
                .into_iter()
                .map(|value| value as i32)
                .collect(),
            #[cfg(schema_since = "0.6.0")]
            airbase_base_nos: new_airbase_base_nos,
            #[cfg(schema_since = "0.6.0")]
            air_superiority: data.air_superiority.map(|value| value as i32),
            f_plane_from: data.f_damage.plane_from.into_i32(),
            f_touch_plane: data.f_damage.touch_plane.into_i32(),
            f_loss_plane1: data.f_damage.loss_plane1 as i32,
            f_loss_plane2: data.f_damage.loss_plane2 as i32,
            f_damages: data.f_damage.damages.into_i32(),
            f_cl: data.f_damage.cl.into_i32(),
            f_rai_flag: data.f_damage.rai_flag.into_i32(),
            f_bak_flag: data.f_damage.bak_flag.into_i32(),
            f_protect_flag: data.f_damage.protect_flag,
            f_now_hps: data
                .f_damage
                .now_hps
                .into_iter()
                .map(|value| value as i32)
                .collect(),
            e_plane_from: data.e_damage.plane_from.into_i32(),
            e_touch_plane: data.e_damage.touch_plane.into_i32(),
            e_loss_plane1: data.e_damage.loss_plane1 as i32,
            e_loss_plane2: data.e_damage.loss_plane2 as i32,
            e_damages: data.e_damage.damages.into_i32(),
            e_cl: data.e_damage.cl.into_i32(),
            e_rai_flag: data.e_damage.rai_flag.into_i32(),
            e_bak_flag: data.e_damage.bak_flag.into_i32(),
            e_protect_flag: data.e_damage.protect_flag,
            e_now_hps: data
                .e_damage
                .now_hps
                .into_iter()
                .map(|value| value as i32)
                .collect(),
            #[cfg(schema_since = "0.5.0")]
            f_sprite_fly_count: data.f_sprite_fly_count.map(|value| value as i32),
            #[cfg(schema_since = "0.5.0")]
            e_sprite_fly_count: data.e_sprite_fly_count.map(|value| value as i32),
            #[cfg(schema_since = "0.5.0")]
            f_sprite_crash_stage1_count: data.f_sprite_crash_stage1_count.map(|value| value as i32),
            #[cfg(schema_since = "0.5.0")]
            f_sprite_crash_stage2_count: data.f_sprite_crash_stage2_count.map(|value| value as i32),
            #[cfg(schema_since = "0.5.0")]
            e_sprite_crash_stage1_count: data.e_sprite_crash_stage1_count.map(|value| value as i32),
            #[cfg(schema_since = "0.5.0")]
            e_sprite_crash_stage2_count: data.e_sprite_crash_stage2_count.map(|value| value as i32),
            #[cfg(schema_since = "0.5.0")]
            f_sprite_damage_stage1_count: data
                .f_sprite_damage_stage1_count
                .map(|value| value as i32),
            #[cfg(schema_since = "0.5.0")]
            f_sprite_damage_stage2_count: data
                .f_sprite_damage_stage2_count
                .map(|value| value as i32),
            #[cfg(schema_since = "0.5.0")]
            e_sprite_damage_stage1_count: data
                .e_sprite_damage_stage1_count
                .map(|value| value as i32),
            #[cfg(schema_since = "0.5.0")]
            e_sprite_damage_stage2_count: data
                .e_sprite_damage_stage2_count
                .map(|value| value as i32),
            #[cfg(schema_since = "0.5.0")]
            f_sprite_non_normal_count: data.f_sprite_non_normal_count.map(|v| v as i32),
            #[cfg(schema_since = "0.5.0")]
            e_sprite_non_normal_count: data.e_sprite_non_normal_count.map(|v| v as i32),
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
    pub f_loss_plane1: i32,
    pub f_loss_plane2: i32,
    pub f_damages: Option<Vec<i32>>,
    pub f_cl: Option<Vec<i32>>,
    pub f_rai_flag: Option<Vec<Option<i32>>>,
    pub f_bak_flag: Option<Vec<Option<i32>>>,
    pub f_protect_flag: Option<Vec<bool>>,
    pub f_now_hps: Vec<i32>,
    pub e_plane_from: Option<Vec<i32>>,
    pub e_touch_plane: Option<i32>,
    pub e_loss_plane1: i32,
    pub e_loss_plane2: i32,
    pub e_damages: Option<Vec<i32>>,
    pub e_cl: Option<Vec<i32>>,
    pub e_rai_flag: Option<Vec<Option<i32>>>,
    pub e_bak_flag: Option<Vec<Option<i32>>>,
    pub e_protect_flag: Option<Vec<bool>>,
    pub e_now_hps: Vec<i32>,
    #[cfg(schema_since = "0.5.0")]
    pub f_sprite_fly_count: Option<i32>,
    #[cfg(schema_since = "0.5.0")]
    pub e_sprite_fly_count: Option<i32>,
    #[cfg(schema_since = "0.5.0")]
    pub f_sprite_crash_stage1_count: Option<i32>,
    #[cfg(schema_since = "0.5.0")]
    pub f_sprite_crash_stage2_count: Option<i32>,
    #[cfg(schema_since = "0.5.0")]
    pub e_sprite_crash_stage1_count: Option<i32>,
    #[cfg(schema_since = "0.5.0")]
    pub e_sprite_crash_stage2_count: Option<i32>,
    #[cfg(schema_since = "0.5.0")]
    pub f_sprite_damage_stage1_count: Option<i32>,
    #[cfg(schema_since = "0.5.0")]
    pub f_sprite_damage_stage2_count: Option<i32>,
    #[cfg(schema_since = "0.5.0")]
    pub e_sprite_damage_stage1_count: Option<i32>,
    #[cfg(schema_since = "0.5.0")]
    pub e_sprite_damage_stage2_count: Option<i32>,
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
        let new_data = Self {
            env_uuid,
            uuid,
            f_plane_from: data.f_damage.plane_from.into_i32(),
            f_touch_plane: data.f_damage.touch_plane.into_i32(),
            f_loss_plane1: data.f_damage.loss_plane1 as i32,
            f_loss_plane2: data.f_damage.loss_plane2 as i32,
            f_damages: data.f_damage.damages.into_i32(),
            f_cl: data.f_damage.cl.into_i32(),
            f_rai_flag: data.f_damage.rai_flag.into_i32(),
            f_bak_flag: data.f_damage.bak_flag.into_i32(),
            f_protect_flag: data.f_damage.protect_flag,
            f_now_hps: data
                .f_damage
                .now_hps
                .into_iter()
                .map(|value| value as i32)
                .collect(),
            e_plane_from: data.e_damage.plane_from.into_i32(),
            e_touch_plane: data.e_damage.touch_plane.into_i32(),
            e_loss_plane1: data.e_damage.loss_plane1 as i32,
            e_loss_plane2: data.e_damage.loss_plane2 as i32,
            e_damages: data.e_damage.damages.into_i32(),
            e_cl: data.e_damage.cl.into_i32(),
            e_rai_flag: data.e_damage.rai_flag.into_i32(),
            e_bak_flag: data.e_damage.bak_flag.into_i32(),
            e_protect_flag: data.e_damage.protect_flag,
            e_now_hps: data
                .e_damage
                .now_hps
                .into_iter()
                .map(|value| value as i32)
                .collect(),
            #[cfg(schema_since = "0.5.0")]
            f_sprite_fly_count: data.f_sprite_fly_count.map(|value| value as i32),
            #[cfg(schema_since = "0.5.0")]
            e_sprite_fly_count: data.e_sprite_fly_count.map(|value| value as i32),
            #[cfg(schema_since = "0.5.0")]
            f_sprite_crash_stage1_count: data.f_sprite_crash_stage1_count.map(|value| value as i32),
            #[cfg(schema_since = "0.5.0")]
            f_sprite_crash_stage2_count: data.f_sprite_crash_stage2_count.map(|value| value as i32),
            #[cfg(schema_since = "0.5.0")]
            e_sprite_crash_stage1_count: data.e_sprite_crash_stage1_count.map(|value| value as i32),
            #[cfg(schema_since = "0.5.0")]
            e_sprite_crash_stage2_count: data.e_sprite_crash_stage2_count.map(|value| value as i32),
            #[cfg(schema_since = "0.5.0")]
            f_sprite_damage_stage1_count: data
                .f_sprite_damage_stage1_count
                .map(|value| value as i32),
            #[cfg(schema_since = "0.5.0")]
            f_sprite_damage_stage2_count: data
                .f_sprite_damage_stage2_count
                .map(|value| value as i32),
            #[cfg(schema_since = "0.5.0")]
            e_sprite_damage_stage1_count: data
                .e_sprite_damage_stage1_count
                .map(|value| value as i32),
            #[cfg(schema_since = "0.5.0")]
            e_sprite_damage_stage2_count: data
                .e_sprite_damage_stage2_count
                .map(|value| value as i32),
            #[cfg(schema_since = "0.5.0")]
            f_sprite_non_normal_count: data.f_sprite_non_normal_count.map(|v| v as i32),
            #[cfg(schema_since = "0.5.0")]
            e_sprite_non_normal_count: data.e_sprite_non_normal_count.map(|v| v as i32),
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
        let decks = load_decks_prefer_cache();
        let deck = decks.deck_ports.get(&data.deck_id)?;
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
            e_cl: data.cl_list.into_i32(),
            e_damage: data.damage.into_i32(),
            e_protect_flag: data.protect_flag,
            e_now_hps: data.now_hps.into_i32(),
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
        let decks = load_decks_prefer_cache();
        let deck = decks.deck_ports.get(&data.deck_id)?;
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
            e_cl: data.cl_list.into_i32(),
            e_damage: data.damage.into_i32(),
            e_protect_flag: data.protect_flag,
            e_now_hps: data.now_hps.into_i32(),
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
    pub f_loss_plane: i32,
    pub f_damages: Option<Vec<i32>>,
    pub f_cl: Option<Vec<i32>>,
    pub f_rai_flag: Option<Vec<Option<i32>>>,
    pub f_bak_flag: Option<Vec<Option<i32>>>,
    pub f_protect_flag: Option<Vec<bool>>,
    pub f_now_hps: Vec<i32>,
    pub e_plane_from: Option<Vec<i32>>,
    pub e_touch_plane: Option<i32>,
    pub e_loss_plane: i32,
    pub e_damages: Option<Vec<i32>>,
    pub e_cl: Option<Vec<i32>>,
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
        let decks = load_decks_prefer_cache();
        let deck = decks.deck_ports.get(&data.deck_id)?;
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

        let f_damage = data.f_damage;
        let e_damage = data.e_damage;

        Some(Self {
            env_uuid,
            uuid,
            f_plane_from: f_damage.plane_from.into_i32(),
            f_touch_plane: f_damage.touch_plane.into_i32(),
            f_loss_plane: f_damage.loss_plane1 as i32,
            f_damages: f_damage.damages.into_i32(),
            f_cl: f_damage.cl.into_i32(),
            f_rai_flag: f_damage.rai_flag.into_i32(),
            f_bak_flag: f_damage.bak_flag.into_i32(),
            f_protect_flag: f_damage.protect_flag,
            f_now_hps: new_f_now_hps,
            e_plane_from: e_damage.plane_from.into_i32(),
            e_touch_plane: e_damage.touch_plane.into_i32(),
            e_loss_plane: e_damage.loss_plane1 as i32,
            e_damages: e_damage.damages.into_i32(),
            e_cl: e_damage.cl.into_i32(),
            e_rai_flag: e_damage.rai_flag.into_i32(),
            e_bak_flag: e_damage.bak_flag.into_i32(),
            e_protect_flag: e_damage.protect_flag,
            e_now_hps: e_damage.now_hps.into_i32(),
            #[cfg(schema_since = "0.5.0")]
            f_sprite_fly_count: data.f_sprite_fly_count.map(|value| value as i32),
            #[cfg(schema_since = "0.5.0")]
            e_sprite_fly_count: data.e_sprite_fly_count.map(|value| value as i32),
            #[cfg(schema_since = "0.5.0")]
            f_sprite_crash_count: data.f_sprite_crash_count.map(|value| value as i32),
            #[cfg(schema_since = "0.5.0")]
            e_sprite_crash_count: data.e_sprite_crash_count.map(|value| value as i32),
            #[cfg(schema_since = "0.5.0")]
            f_sprite_damage_count: data.f_sprite_damage_count.map(|value| value as i32),
            #[cfg(schema_since = "0.5.0")]
            e_sprite_damage_count: data.e_sprite_damage_count.map(|value| value as i32),
            #[cfg(schema_since = "0.5.0")]
            f_sprite_non_normal_count: data.f_sprite_non_normal_count.map(|v| v as i32),
            #[cfg(schema_since = "0.5.0")]
            e_sprite_non_normal_count: data.e_sprite_non_normal_count.map(|v| v as i32),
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
        let kc_api_interface::battle::FriendlySupportHourai { flare_pos, hougeki } = data;

        let result =
            FriendlySupportHourai::new_ret_option(ts, new_hourai_list, hougeki, table, env_uuid);
        let new_hourai_list_wrap = result.map(|()| new_hourai_list);

        let new_f_flare_pos = flare_pos
            .first()
            .copied()
            .filter(|&value| value != -1)
            .map(|value| value as i32);
        let new_e_flare_pos = flare_pos
            .get(1)
            .copied()
            .filter(|&value| value != -1)
            .map(|value| value as i32);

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
        mut data: kc_api_interface::battle::MidnightHougeki,
        table: &mut PortTable,
        env_uuid: EnvInfoId,
    ) -> Option<()> {
        let at_list = data.at_list.as_deref()?;
        table.friendly_support_hourai.reserve(at_list.len());
        for (i, &at) in at_list.iter().enumerate() {
            let new_data = Self {
                env_uuid,
                uuid,
                index: i as i32,
                at: Some(at as i32),
                df: data.df_list.as_deref().map(|v| v[i].as_slice().into_i32()),
                cl: data.cl_list.as_deref().map(|v| v[i].as_slice().into_i32()),
                damage: data.damage.as_deref().map(|v| v[i].as_slice().into_i32()),
                at_eflag: data.at_eflag.as_deref().map(|values| values[i] as i32),
                si: data.si_list.as_deref().map(|v| v[i].as_slice().into_i32()),
                protect_flag: data
                    .protect_flag
                    .as_deref_mut()
                    .map(|x| std::mem::take(&mut x[i])),
                f_now_hps: Some(data.f_now_hps[i].as_slice().into_i32()),
                e_now_hps: Some(data.e_now_hps[i].as_slice().into_i32()),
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
        #[cfg(schema_since = "0.6.0")]
        let mvp_ship_indexes = data.mvp_ship_indexes.as_ref().map(|indexes| {
            indexes
                .iter()
                .map(|index| *index as i32)
                .collect::<Vec<i32>>()
        });

        let new_data = Self {
            env_uuid,
            uuid,
            win_rank: data.win_rank,
            drop_ship_id: data.drop_ship_id.map(|id| id as i32),
            #[cfg(schema_since = "0.6.0")]
            mvp_ship_indexes,
            landing_hp_now: data.landing_hp_now.map(|hp| hp as i32),
            landing_hp_max: data.landing_hp_max.map(|hp| hp as i32),
            landing_sub_value: data.landing_sub_value.map(|value| value as i32),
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
    pub f_total_damages: Option<Vec<i32>>,
    pub e_total_damages: Option<Vec<i32>>,
    pub friend_total_damages: Option<Vec<i32>>,
    pub midnight_f_total_damages: Option<Vec<i32>>,
    pub midnight_e_total_damages: Option<Vec<i32>>,
    pub f_reconnaissance: Option<i32>,
    pub e_reconnaissance: Option<i32>,
    pub f_escape_idx: Option<Vec<i32>>,
    pub smoke_type: Option<i32>,
    pub f_combat_ration: Option<Vec<i32>>,
    pub balloon_flag: Option<i32>,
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
        mut data: kc_api_interface::battle::Battle,
        table: &mut PortTable,
        dedup: &mut DedupCache,
        env_uuid: EnvInfoId,
        index: usize,
    ) {
        // Borrow fields needed by EnemyDeck before moving remaining fields out of `data`.
        let new_e_deck_id = {
            let uuid = Uuid::new_v7(ts);
            EnemyDeck::new_ret_option(ts, uuid, &data, table, env_uuid).map(|()| uuid)
        };

        let new_battle_order: Vec<i32> = data
            .battle_order
            .take()
            .map(|order| {
                order
                    .into_iter()
                    .map(|battle_type| battle_type.phase_key() as i32)
                    .collect()
            })
            .unwrap_or_default();

        #[cfg(schema_until = "0.5.0")]
        let new_f_deck_id = data.deck_id.and_then(|deck_id| {
            dedup.new_ret_uuid("own_deck", deck_id, ts, |uuid| {
                let cache = true;
                OwnDeck::new_ret_option(ts, uuid, deck_id, table, env_uuid, cache)
            })
        });

        let friendly_force_attack = data.friendly_force_attack.take();
        let new_friend_deck_id = {
            let uuid = Uuid::new_v7(ts);
            friendly_force_attack
                .as_ref()
                .and_then(|attack| {
                    FriendDeck::new_ret_option(ts, uuid, &attack.fleet_info, table, env_uuid)
                })
                .map(|()| uuid)
        };

        let support_attack = data.support_attack.take();
        #[cfg(schema_since = "0.5.0")]
        let night_support_attack = data.night_support_attack.take();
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
            data.air_base_assault
                .take()
                .and_then(|assult| {
                    AirBaseAssult::new_ret_option(ts, uuid, assult, table, dedup, env_uuid)
                })
                .map(|()| uuid)
        };
        let new_carrier_base_assault = {
            let uuid = Uuid::new_v7(ts);
            data.carrier_base_assault
                .take()
                .and_then(|assult| {
                    CarrierBaseAssault::new_ret_option(ts, uuid, assult, table, env_uuid)
                })
                .map(|()| uuid)
        };
        let new_air_base_air_attacks = {
            let uuid = Uuid::new_v7(ts);
            data.air_base_air_attacks
                .take()
                .and_then(|attacks| {
                    AirBaseAirAttackList::new_ret_option(ts, uuid, attacks, table, dedup, env_uuid)
                })
                .map(|()| uuid)
        };
        let new_opening_air_attack = {
            let uuid = Uuid::new_v7(ts);
            data.opening_air_attack
                .take()
                .and_then(|attack| {
                    OpeningAirAttackList::new_ret_option(ts, uuid, attack, table, env_uuid)
                })
                .map(|()| uuid)
        };

        let (support_hourai_data, support_airattack_data) = match support_attack {
            Some(attack) => (attack.support_hourai, attack.support_airatack),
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
            Some(attack) => (attack.hourai, attack.airatack),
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
            data.opening_taisen
                .take()
                .map(|taisen| OpeningTaisenList::new_ret_option(ts, uuid, taisen, table, env_uuid))
                .map(|_| uuid)
        };
        let new_opening_raigeki = {
            let uuid = Uuid::new_v7(ts);
            data.opening_raigeki
                .take()
                .map(|raigeki| OpeningRaigeki::new_ret_option(ts, uuid, raigeki, table, env_uuid))
                .map(|_| uuid)
        };
        let new_hougeki = {
            let uuid = Uuid::new_v7(ts);
            data.hougeki
                .take()
                .and_then(|hougeki| HougekiList::new_ret_option(ts, uuid, hougeki, table, env_uuid))
                .map(|()| uuid)
        };
        let new_closing_raigeki = {
            let uuid = Uuid::new_v7(ts);
            data.closing_raigeki
                .take()
                .map(|raigeki| ClosingRaigeki::new_ret_option(ts, uuid, raigeki, table, env_uuid))
                .map(|_| uuid)
        };
        let new_friendly_force_attack = {
            let uuid = Uuid::new_v7(ts);
            friendly_force_attack
                .and_then(|attack| {
                    attack.support_hourai.and_then(|hourai| {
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
                data.midnight_hougeki.take(),
                data.midnight_flare_pos.as_deref(),
                data.midnight_touchplane.as_deref(),
                table,
                env_uuid,
            )
            .map(|()| uuid)
        };

        #[cfg(schema_since = "0.6.0")]
        let new_f_nowhps = data.f_nowhps;
        #[cfg(schema_until = "0.6.0")]
        let new_f_nowhps = data
            .f_nowhps
            .map(|v| v.into_iter().map(|x| x.unwrap_or(-1)).collect::<Vec<i64>>());

        #[cfg(schema_since = "0.6.0")]
        let new_e_nowhps = data.e_nowhps;
        #[cfg(schema_until = "0.6.0")]
        let new_e_nowhps = data
            .e_nowhps
            .map(|v| v.into_iter().map(|x| x.unwrap_or(-1)).collect::<Vec<i64>>());

        #[cfg(schema_since = "0.6.0")]
        let new_midnight_f_nowhps = data.midnight_f_nowhps;
        #[cfg(schema_until = "0.6.0")]
        let new_midnight_f_nowhps = data
            .midnight_f_nowhps
            .map(|v| v.into_iter().map(|x| x.unwrap_or(-1)).collect::<Vec<i64>>());

        #[cfg(schema_since = "0.6.0")]
        let new_midnight_e_nowhps = data.midnight_e_nowhps;
        #[cfg(schema_until = "0.6.0")]
        let new_midnight_e_nowhps = data
            .midnight_e_nowhps
            .map(|v| v.into_iter().map(|x| x.unwrap_or(-1)).collect::<Vec<i64>>());

        #[cfg(schema_since = "0.5.0")]
        let new_battle_result = {
            let uuid = Uuid::new_v7(ts);
            data.battle_result
                .take()
                .and_then(|result| BattleResult::new_ret_option(ts, uuid, result, table, env_uuid))
                .map(|()| uuid)
        };

        let new_data = Self {
            env_uuid,
            uuid,
            index: index as i32,
            battle_order: new_battle_order,
            timestamp: data.timestamp,
            midnight_timestamp: data.midnight_timestamp,
            cell_id: data.cell_id as i32,
            #[cfg(schema_until = "0.5.0")]
            f_deck_id: new_f_deck_id,
            e_deck_id: new_e_deck_id,
            friend_deck_id: new_friend_deck_id,
            support_deck_id: new_support_deck_id,
            f_formation: data.formation.as_deref().map(|formation| formation[0] as i32),
            e_formation: data.formation.as_deref().map(|formation| formation[1] as i32),
            f_total_damages: data.f_total_damages.into_i32(),
            e_total_damages: data.e_total_damages.into_i32(),
            friend_total_damages: data.friend_total_damages.into_i32(),
            midnight_f_total_damages: data.midnight_f_total_damages.into_i32(),
            midnight_e_total_damages: data.midnight_e_total_damages.into_i32(),
            f_reconnaissance: data.reconnaissance.as_deref().map(|recon| recon[0] as i32),
            e_reconnaissance: data.reconnaissance.as_deref().map(|recon| recon[1] as i32),
            f_escape_idx: data.escape_idx.into_i32(),
            smoke_type: data.smoke_type.map(|value| value as i32),
            f_combat_ration: data.combat_ration.into_i32(),
            balloon_flag: data.balloon_flag.map(|value| value as i32),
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
