use crate::models::unpack_interface;
use serde::{Deserialize, Serialize};

// --- slotlist 一覧（バルクアップロード） ---

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RemodelSlotListEntryUpload {
    pub remodel_id: i64,
    pub remodel_step_id: i64,
    pub remodel_level: Option<i64>,
    pub slotitem_master_id: i64,
    pub sp_type: i64,
    pub req_fuel: i64,
    pub req_bull: i64,
    pub req_steel: i64,
    pub req_bauxite: i64,
    pub req_buildkit: i64,
    pub req_remodelkit: i64,
    pub req_slot_id: i64,
    pub req_slot_num: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RemodelSlotListUpload {
    pub secretary_ship_master_id: i64,
    pub weekday_jst: i64,
    pub entries: Vec<RemodelSlotListEntryUpload>,
}

// --- detail（確実改修固有コスト + 特殊消費のみ） ---

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RemodelDetailUpload {
    pub slotitem_master_id: i64,
    pub remodel_id: i64,
    pub remodel_step_id: i64,
    pub remodel_level: Option<i64>,
    pub certain_buildkit: i64,
    pub certain_remodelkit: i64,
    pub req_slot_id: i64,
    pub req_slot_num: i64,
    pub change_flag: i64,
    pub req_useitem_id: Option<i64>,
    pub req_useitem_id2: Option<i64>,
    pub req_useitem_num: Option<i64>,
    pub req_useitem_num2: Option<i64>,
}

// --- From trait ---

impl From<kc_api_interface::remodel::RemodelSlotList> for RemodelSlotListUpload {
    fn from(v: kc_api_interface::remodel::RemodelSlotList) -> Self {
        unpack_interface!(v => kc_api_interface::remodel::RemodelSlotList {
            use: [secretary_ship_master_id, weekday_jst, entries],
        });
        Self {
            secretary_ship_master_id,
            weekday_jst,
            entries: entries
                .into_iter()
                .map(|e| {
                    unpack_interface!(e => kc_api_interface::remodel::RemodelSlotListEntry {
                        use: [
                            remodel_id,
                            remodel_step_id,
                            remodel_level,
                            slotitem_master_id,
                            sp_type,
                            req_fuel,
                            req_bull,
                            req_steel,
                            req_bauxite,
                            req_buildkit,
                            req_remodelkit,
                            req_slot_id,
                            req_slot_num,
                        ],
                    });
                    RemodelSlotListEntryUpload {
                        remodel_id,
                        remodel_step_id,
                        remodel_level,
                        slotitem_master_id,
                        sp_type,
                        req_fuel,
                        req_bull,
                        req_steel,
                        req_bauxite,
                        req_buildkit,
                        req_remodelkit,
                        req_slot_id,
                        req_slot_num,
                    }
                })
                .collect(),
        }
    }
}

impl From<kc_api_interface::remodel::RemodelDetail> for RemodelDetailUpload {
    fn from(v: kc_api_interface::remodel::RemodelDetail) -> Self {
        unpack_interface!(v => kc_api_interface::remodel::RemodelDetail {
            use: [
                slotitem_master_id,
                remodel_id,
                remodel_step_id,
                remodel_level,
                certain_buildkit,
                certain_remodelkit,
                req_slot_id,
                req_slot_num,
                change_flag,
                req_useitem_id,
                req_useitem_id2,
                req_useitem_num,
                req_useitem_num2,
            ],
        });
        Self {
            slotitem_master_id,
            remodel_id,
            remodel_step_id,
            remodel_level,
            certain_buildkit,
            certain_remodelkit,
            req_slot_id,
            req_slot_num,
            change_flag,
            req_useitem_id,
            req_useitem_id2,
            req_useitem_num,
            req_useitem_num2,
        }
    }
}
