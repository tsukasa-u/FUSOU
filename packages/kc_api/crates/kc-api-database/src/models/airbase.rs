use apache_avro::AvroSchema;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::models::env_info::EnvInfoId;
use crate::models::slotitem::OwnSlotItem;
use crate::models::slotitem::OwnSlotItemId;
use crate::models::unpack_interface;
use crate::table::PortTable;

use kc_api_interface::slot_item::SlotItems;

use register_trait::{FieldSizeChecker, TraitForDecode, TraitForEncode};

pub type AirBaseId = Uuid;
pub type PlaneInfoId = Uuid;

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
pub struct AirBase {
    pub env_uuid: EnvInfoId,
    pub uuid: AirBaseId,
    #[cfg(schema_since = "0.6.0")]
    pub base_no: Option<i32>,
    pub action_kind: i32,
    pub distance: i32,
    pub plane_info: Option<PlaneInfoId>,
}

impl AirBase {
    #[allow(clippy::unnecessary_wraps)]
    pub fn new_ret_option(
        ts: uuid::Timestamp,
        uuid: Uuid,
        data: &kc_api_interface::air_base::AirBase,
        table: &mut PortTable,
        env_uuid: EnvInfoId,
        base_no: Option<i64>,
    ) -> Option<()> {
        #[cfg(not(schema_since = "0.6.0"))]
        let _ = base_no;

        unpack_interface!(data => kc_api_interface::air_base::AirBase {
            use: [action_kind, distance, plane_info],
            ignore: [
                rid,     // redundant with base_no / key in AirBases.bases
                area_id, // maparea_id is stored on Cells
                name,    // user-chosen base name (PII / not needed for battle analysis)
            ],
        });

        let new_plane_info = Uuid::new_v7(ts);
        let mut has_any_plane = false;
        for (plane_info_index, plane_info_entry) in plane_info.iter().enumerate() {
            if PlaneInfo::new_ret_option(
                ts,
                new_plane_info,
                plane_info_entry,
                table,
                env_uuid,
                plane_info_index,
            )
            .is_some()
            {
                has_any_plane = true;
            }
        }
        let new_plane_info_wrap = has_any_plane.then_some(new_plane_info);

        let new_air_base = Self {
            env_uuid,
            uuid,
            #[cfg(schema_since = "0.6.0")]
            base_no: base_no.map(|value| value as i32),
            action_kind: *action_kind as i32,
            distance: *distance as i32,
            plane_info: new_plane_info_wrap,
        };

        table.airbase.push(new_air_base);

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
pub struct PlaneInfo {
    pub env_uuid: EnvInfoId,
    pub uuid: PlaneInfoId,
    pub index: i32,
    pub cond: Option<i32>,
    pub state: i32,
    pub max_count: Option<i32>,
    pub count: Option<i32>,
    pub slotid: Option<OwnSlotItemId>,
}

impl PlaneInfo {
    pub fn new_ret_option(
        ts: uuid::Timestamp,
        uuid: Uuid,
        data: &kc_api_interface::air_base::PlaneInfo,
        table: &mut PortTable,
        env_uuid: EnvInfoId,
        index: usize,
    ) -> Option<()> {
        unpack_interface!(data => kc_api_interface::air_base::PlaneInfo {
            use: [cond, state, max_count, count, slotid],
            ignore: [
                squadron_id, // 1-based position already captured by 0-based `index`
            ],
        });

        if *slotid <= 0 {
            tracing::debug!("PlaneInfo::new: empty squadron slot (slotid={})", slotid);
            return None;
        }
        let slot_items = SlotItems::load();
        let Some(slot_item) = slot_items.slot_items.get(slotid) else {
            tracing::warn!("PlaneInfo::new: slot_item not found for id {}", slotid);
            return None;
        };

        let new_slot_item = Uuid::new_v7(ts);
        let new_slot_item_wrap =
            OwnSlotItem::new_ret_option(ts, new_slot_item, slot_item, table, env_uuid, 0)
                .map(|()| new_slot_item);

        let new_plane_info = Self {
            uuid,
            index: index as i32,
            env_uuid,
            cond: cond.map(|value| value as i32),
            state: *state as i32,
            max_count: max_count.map(|value| value as i32),
            count: count.map(|value| value as i32),
            slotid: new_slot_item_wrap,
        };

        table.plane_info.push(new_plane_info);

        Some(())
    }
}
