use apache_avro::AvroSchema;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::models::env_info::EnvInfoId;
use crate::models::unpack_interface;
use crate::table::PortTable;

use register_trait::{FieldSizeChecker, TraitForDecode, TraitForEncode};

pub type OwnSlotItemId = Uuid;
pub type EnemySlotItemId = Uuid;
pub type FriendSlotItemId = Uuid;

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
pub struct OwnSlotItem {
    pub env_uuid: EnvInfoId,
    pub uuid: OwnSlotItemId,
    pub index: i32,
    pub mst_slotitem_id: i32,
    pub level: i32,
    pub alv: Option<i32>,
}

impl OwnSlotItem {
    #[allow(clippy::unnecessary_wraps)]
    pub fn new_ret_option(
        _ts: uuid::Timestamp,
        uuid: Uuid,
        data: &kc_api_interface::slot_item::SlotItem,
        table: &mut PortTable,
        env_uuid: EnvInfoId,
        index: usize,
    ) -> Option<()> {
        unpack_interface!(data => kc_api_interface::slot_item::SlotItem {
            use: [slotitem_id, level, alv],
            ignore: [
                id,     // per-account instance ID (excluded to avoid player tracking)
                locked, // UI lock state, no combat effect
            ],
        });

        let new_data = Self {
            env_uuid,
            uuid,
            index: index as i32,
            mst_slotitem_id: *slotitem_id as i32,
            level: *level as i32,
            alv: alv.map(|value| value as i32),
        };

        table.own_slotitem.push(new_data);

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
pub struct EnemySlotItem {
    pub env_uuid: EnvInfoId,
    pub uuid: EnemySlotItemId,
    pub index: i32,
    #[cfg(schema_until = "0.7.0")]
    pub mst_slotitem_id: i32,
    /// Weapon category icon (`mst_slotitem.api_type[3]`) displayed inside
    /// `CutinStatusBox` (`IconWeapon(slot.iconType)`) in `main.js`.
    /// Only populated for enemy ships whose `CutinStatusBox` actually appeared.
    #[cfg(schema_since = "0.7.0")]
    pub icon_type: i32,
}

impl EnemySlotItem {
    #[allow(clippy::unnecessary_wraps)]
    pub fn new_ret_option(
        _ts: uuid::Timestamp,
        uuid: Uuid,
        data: i32,
        table: &mut PortTable,
        env_uuid: EnvInfoId,
        index: usize,
    ) -> Option<()> {
        let new_data = Self {
            env_uuid,
            uuid,
            #[cfg(schema_until = "0.7.0")]
            mst_slotitem_id: data,
            #[cfg(schema_since = "0.7.0")]
            icon_type: data,
            index: index as i32,
        };

        table.enemy_slotitem.push(new_data);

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
pub struct FriendSlotItem {
    pub env_uuid: EnvInfoId,
    pub uuid: FriendSlotItemId,
    pub index: i32,
    #[cfg(schema_until = "0.7.0")]
    pub mst_slotitem_id: i32,
    /// Weapon category icon (`mst_slotitem.api_type[3]`) displayed inside
    /// `CutinStatusBox` (`IconWeapon(slot.iconType)`) in `main.js`.
    /// Only populated for NPC friendly reinforcement ships whose `CutinStatusBox` actually appeared.
    #[cfg(schema_since = "0.7.0")]
    pub icon_type: i32,
}

impl FriendSlotItem {
    #[allow(clippy::unnecessary_wraps)]
    pub fn new_ret_option(
        _ts: uuid::Timestamp,
        uuid: Uuid,
        data: i32,
        table: &mut PortTable,
        env_uuid: EnvInfoId,
        index: usize,
    ) -> Option<()> {
        let new_data = Self {
            env_uuid,
            uuid,
            #[cfg(schema_until = "0.7.0")]
            mst_slotitem_id: data,
            #[cfg(schema_since = "0.7.0")]
            icon_type: data,
            index: index as i32,
        };

        table.friend_slotitem.push(new_data);

        Some(())
    }
}
