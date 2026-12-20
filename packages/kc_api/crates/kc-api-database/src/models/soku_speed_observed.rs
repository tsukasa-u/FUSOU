use apache_avro::AvroSchema;
use serde::{Deserialize, Serialize};

use crate::models::unpack_interface;
use kc_api_interface::soku_speed_observed as interface;

use register_trait::{FieldSizeChecker, TraitForDecode, TraitForEncode};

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
pub struct SokuSpeedObservedSnapshot {
    pub entries: Vec<SokuSpeedObservedEntry>,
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
pub struct SokuSpeedObservedSlot {
    pub slotitem_id: i64,
    pub locked: bool,
    pub level: i64,
    pub alv: i64,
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
pub struct SokuSpeedObservedEntry {
    pub master_id: i64,
    pub lv: i64,
    pub soku_observed: i64,
    pub slots: Vec<SokuSpeedObservedSlot>,
    pub exslot: Option<SokuSpeedObservedSlot>,
}

impl From<interface::SlotComposition> for SokuSpeedObservedSlot {
    fn from(value: interface::SlotComposition) -> Self {
        unpack_interface!(value => interface::SlotComposition {
            use: [slotitem_id, locked, level, alv],
        });
        Self {
            slotitem_id,
            locked,
            level,
            alv,
        }
    }
}

impl From<interface::SokuSpeedObservedEntry> for SokuSpeedObservedEntry {
    fn from(value: interface::SokuSpeedObservedEntry) -> Self {
        unpack_interface!(value => interface::SokuSpeedObservedEntry {
            use: [master_id, lv, soku_observed, slots, exslot],
        });
        Self {
            master_id,
            lv,
            soku_observed,
            slots: slots.into_iter().map(SokuSpeedObservedSlot::from).collect(),
            exslot: exslot.map(SokuSpeedObservedSlot::from),
        }
    }
}

impl From<interface::SokuSpeedObservedSnapshot> for SokuSpeedObservedSnapshot {
    fn from(value: interface::SokuSpeedObservedSnapshot) -> Self {
        unpack_interface!(value => interface::SokuSpeedObservedSnapshot {
            use: [entries],
        });
        Self {
            entries: entries
                .into_iter()
                .map(SokuSpeedObservedEntry::from)
                .collect(),
        }
    }
}
