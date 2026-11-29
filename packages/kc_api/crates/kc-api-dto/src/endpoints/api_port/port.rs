#![doc = "# kanColle API"]
#![doc = "KC APIs are also dependent on kcapi::kcapi_common."]
#![doc = "The dependency graph of the APIs is shown below."]
#![doc = register_trait::insert_svg!(path="../../tests/struct_dependency_svg/api_port@port.svg", id="kc-dependency-svg-embed", style="border: 1px solid black; height:80vh; width:100%", role="img", aria_label="KC_API_dependency(api_port/port)")]
#![doc = include_str!("../../../../../js/svg_pan_zoom.html")]

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;

use register_trait::{add_field, register_struct};
use register_trait::{FieldSizeChecker, QueryWithExtra, TraitForRoot, TraitForTest};

#[derive(FieldSizeChecker, TraitForTest, TraitForRoot)]
#[struct_test_case(field_extra, type_value, integration)]
#[add_field(extra_for_qs)]
#[derive(Debug, Clone, QueryWithExtra)]
pub struct Req {
    #[qs(rename = "api_token")]
    pub api_token: String,
    #[qs(rename = "api_verno")]
    pub api_verno: i64,
    #[qs(rename = "api_port")]
    /// 30 digits number string
    pub api_port: String,
    #[qs(rename = "api_sort_key")]
    pub api_sort_key: i64,
    #[qs(rename = "spi_sort_order")]
    pub api_sort_order: i64,
}

#[derive(FieldSizeChecker, TraitForTest, TraitForRoot)]
#[struct_test_case(field_extra, type_value, integration)]
#[add_field(extra_with_flatten)]
#[register_struct(name = "api_port/port")]
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Res {
    #[serde(rename = "api_result")]
    pub api_result: i64,
    #[serde(rename = "api_result_msg")]
    pub api_result_msg: String,
    #[serde(rename = "api_data")]
    pub api_data: Option<ApiData>,
}

#[derive(FieldSizeChecker, TraitForTest)]
#[struct_test_case(field_extra, type_value, integration)]
#[add_field(extra_with_flatten)]
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiData {
    #[serde(rename = "api_event_object")]
    pub api_event_object: Option<ApiEventObject>,
    #[serde(rename = "api_material")]
    pub api_material: Vec<ApiMaterial>,
    #[serde(rename = "api_deck_port")]
    pub api_deck_port: Vec<ApiDeckPort>,
    #[serde(rename = "api_ndock")]
    pub api_ndock: Vec<ApiNdock>,
    #[serde(rename = "api_ship")]
    pub api_ship: Vec<ApiShip>,
    #[serde(rename = "api_basic")]
    pub api_basic: ApiBasic,
    #[serde(rename = "api_log")]
    pub api_log: Vec<ApiLog>,
    #[serde(rename = "api_combined_flag")]
    pub api_combined_flag: Option<i64>,
    #[serde(rename = "api_p_bgm_id")]
    pub api_p_bgm_id: i64,
    #[serde(rename = "api_furniture_affect_items")]
    pub api_furniture_affect_items: ApiFurnitureAffectItems,
    #[serde(rename = "api_parallel_quest_count")]
    pub api_parallel_quest_count: i64,
    #[serde(rename = "api_dest_ship_slot")]
    pub api_dest_ship_slot: i64,
    #[serde(rename = "api_c_flags")]
    pub api_c_flags: Option<Vec<i64>>,
    #[serde(rename = "api_friendly_setting")]
    pub api_friendly_setting: Option<ApiFriendlySetting>,
    #[serde(rename = "api_plane_info")]
    pub api_plane_info: Option<ApiPlaneInfo>,
}

#[derive(FieldSizeChecker, TraitForTest)]
#[struct_test_case(field_extra, type_value, integration)]
#[add_field(extra_with_flatten)]
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiPlaneInfo {
    #[serde(rename = "api_base_convert_slot")]
    pub api_base_convert_slot: Option<Vec<i64>>,
    #[serde(rename = "api_unset_slot")]
    pub api_unset_slot: Option<Vec<ApiUnsetSlot>>,
}

#[derive(FieldSizeChecker, TraitForTest)]
#[struct_test_case(field_extra, type_value, integration)]
#[add_field(extra_with_flatten)]
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiUnsetSlot {
    #[serde(rename = "api_type3No")]
    api_type3_no: i64,
    #[serde(rename = "api_slot_list")]
    api_slot_list: Vec<i64>,
}

#[derive(FieldSizeChecker, TraitForTest)]
#[struct_test_case(field_extra, type_value, integration)]
#[add_field(extra_with_flatten)]
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiFriendlySetting {
    #[serde(rename = "api_request_flag")]
    api_request_flag: i64,
    #[serde(rename = "api_request_type")]
    api_request_type: i64,
}

#[derive(FieldSizeChecker, TraitForTest)]
#[struct_test_case(field_extra, type_value, integration)]
#[add_field(extra_with_flatten)]
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiEventObject {
    #[serde(rename = "api_c_num")]
    pub api_c_num: Option<i64>,
    #[serde(rename = "api_m_flag")]
    pub api_m_flag: Option<i64>,
    #[serde(rename = "api_m_flag2")]
    pub api_m_flag2: Option<i64>,
}

#[derive(FieldSizeChecker, TraitForTest)]
#[struct_test_case(field_extra, type_value, integration)]
#[add_field(extra_with_flatten)]
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiMaterial {
    #[serde(rename = "api_member_id")]
    pub api_member_id: i64,
    #[serde(rename = "api_id")]
    pub api_id: i64,
    #[serde(rename = "api_value")]
    pub api_value: i64,
}

#[derive(FieldSizeChecker, TraitForTest)]
#[struct_test_case(field_extra, type_value, integration)]
#[add_field(extra_with_flatten)]
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiDeckPort {
    #[serde(rename = "api_member_id")]
    pub api_member_id: i64,
    #[serde(rename = "api_id")]
    pub api_id: i64,
    #[serde(rename = "api_name")]
    pub api_name: String,
    #[serde(rename = "api_name_id")]
    pub api_name_id: String,
    #[serde(rename = "api_mission")]
    pub api_mission: Vec<i64>,
    #[serde(rename = "api_flagship")]
    pub api_flagship: String,
    #[serde(rename = "api_ship")]
    pub api_ship: Vec<i64>,
}

#[derive(FieldSizeChecker, TraitForTest)]
#[struct_test_case(field_extra, type_value, integration)]
#[add_field(extra_with_flatten)]
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiNdock {
    #[serde(rename = "api_member_id")]
    pub api_member_id: i64,
    #[serde(rename = "api_id")]
    pub api_id: i64,
    #[serde(rename = "api_state")]
    pub api_state: i64,
    #[serde(rename = "api_ship_id")]
    pub api_ship_id: i64,
    #[serde(rename = "api_complete_time")]
    pub api_complete_time: i64,
    #[serde(rename = "api_complete_time_str")]
    pub api_complete_time_str: String,
    #[serde(rename = "api_item1")]
    pub api_item1: i64,
    #[serde(rename = "api_item2")]
    pub api_item2: i64,
    #[serde(rename = "api_item3")]
    pub api_item3: i64,
    #[serde(rename = "api_item4")]
    pub api_item4: i64,
}

#[derive(FieldSizeChecker, TraitForTest)]
#[struct_test_case(field_extra, type_value, integration)]
#[add_field(extra_with_flatten)]
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiShip {
    #[serde(rename = "api_id")]
    pub api_id: i64,
    #[serde(rename = "api_sortno")]
    pub api_sortno: i64,
    #[serde(rename = "api_ship_id")]
    pub api_ship_id: i64,
    #[serde(rename = "api_lv")]
    pub api_lv: i64,
    #[serde(rename = "api_exp")]
    pub api_exp: Vec<i64>,
    #[serde(rename = "api_nowhp")]
    pub api_nowhp: i64,
    #[serde(rename = "api_maxhp")]
    pub api_maxhp: i64,
    #[serde(rename = "api_soku")]
    pub api_soku: i64,
    #[serde(rename = "api_leng")]
    pub api_leng: i64,
    #[serde(rename = "api_slot")]
    pub api_slot: Vec<i64>,
    #[serde(rename = "api_onslot")]
    pub api_onslot: Vec<i64>,
    #[serde(rename = "api_slot_ex")]
    pub api_slot_ex: i64,
    #[serde(rename = "api_kyouka")]
    pub api_kyouka: Vec<i64>,
    #[serde(rename = "api_backs")]
    pub api_backs: i64,
    #[serde(rename = "api_fuel")]
    pub api_fuel: i64,
    #[serde(rename = "api_bull")]
    pub api_bull: i64,
    #[serde(rename = "api_slotnum")]
    pub api_slotnum: i64,
    #[serde(rename = "api_ndock_time")]
    pub api_ndock_time: i64,
    #[serde(rename = "api_ndock_item")]
    pub api_ndock_item: Vec<i64>,
    #[serde(rename = "api_srate")]
    pub api_srate: i64,
    #[serde(rename = "api_cond")]
    pub api_cond: i64,
    #[serde(rename = "api_karyoku")]
    pub api_karyoku: Vec<i64>,
    #[serde(rename = "api_raisou")]
    pub api_raisou: Vec<i64>,
    #[serde(rename = "api_taiku")]
    pub api_taiku: Vec<i64>,
    #[serde(rename = "api_soukou")]
    pub api_soukou: Vec<i64>,
    #[serde(rename = "api_kaihi")]
    pub api_kaihi: Vec<i64>,
    #[serde(rename = "api_taisen")]
    pub api_taisen: Vec<i64>,
    #[serde(rename = "api_sakuteki")]
    pub api_sakuteki: Vec<i64>,
    #[serde(rename = "api_lucky")]
    pub api_lucky: Vec<i64>,
    #[serde(rename = "api_locked")]
    pub api_locked: i64,
    #[serde(rename = "api_locked_equip")]
    pub api_locked_equip: i64,
    #[serde(rename = "api_sally_area")]
    pub api_sally_area: Option<i64>,
    #[serde(rename = "api_sp_effect_items")]
    pub api_sp_effect_items: Option<Vec<ApiSpEffectItem>>,
}

#[derive(FieldSizeChecker, TraitForTest)]
#[struct_test_case(field_extra, type_value, integration)]
#[add_field(extra_with_flatten)]
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiSpEffectItem {
    #[serde(rename = "api_kind")]
    pub api_kind: i64,
    #[serde(rename = "api_raig")]
    pub api_raig: Option<i64>,
    #[serde(rename = "api_souk")]
    pub api_souk: Option<i64>,
    #[serde(rename = "api_houg")]
    pub api_houg: Option<i64>,
    #[serde(rename = "api_kaih")]
    pub api_kaih: Option<i64>,
}

#[derive(FieldSizeChecker, TraitForTest)]
#[struct_test_case(field_extra, type_value, integration)]
#[add_field(extra_with_flatten)]
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiBasic {
    #[serde(rename = "api_member_id")]
    pub api_member_id: String,
    #[serde(rename = "api_nickname")]
    pub api_nickname: String,
    #[serde(rename = "api_nickname_id")]
    pub api_nickname_id: String,
    #[serde(rename = "api_active_flag")]
    pub api_active_flag: i64,
    #[serde(rename = "api_starttime")]
    pub api_starttime: i64,
    #[serde(rename = "api_level")]
    pub api_level: i64,
    #[serde(rename = "api_rank")]
    pub api_rank: i64,
    #[serde(rename = "api_experience")]
    pub api_experience: i64,
    #[serde(rename = "api_fleetname")]
    pub api_fleetname: Value,
    #[serde(rename = "api_comment")]
    pub api_comment: String,
    #[serde(rename = "api_comment_id")]
    pub api_comment_id: String,
    #[serde(rename = "api_max_chara")]
    pub api_max_chara: i64,
    #[serde(rename = "api_max_slotitem")]
    pub api_max_slotitem: i64,
    #[serde(rename = "api_max_kagu")]
    pub api_max_kagu: i64,
    #[serde(rename = "api_playtime")]
    pub api_playtime: i64,
    #[serde(rename = "api_tutorial")]
    pub api_tutorial: i64,
    #[serde(rename = "api_furniture")]
    pub api_furniture: Vec<i64>,
    #[serde(rename = "api_count_deck")]
    pub api_count_deck: i64,
    #[serde(rename = "api_count_kdock")]
    pub api_count_kdock: i64,
    #[serde(rename = "api_count_ndock")]
    pub api_count_ndock: i64,
    #[serde(rename = "api_fcoin")]
    pub api_fcoin: i64,
    #[serde(rename = "api_st_win")]
    pub api_st_win: i64,
    #[serde(rename = "api_st_lose")]
    pub api_st_lose: i64,
    #[serde(rename = "api_ms_count")]
    pub api_ms_count: i64,
    #[serde(rename = "api_ms_success")]
    pub api_ms_success: i64,
    #[serde(rename = "api_pt_win")]
    pub api_pt_win: i64,
    #[serde(rename = "api_pt_lose")]
    pub api_pt_lose: i64,
    #[serde(rename = "api_pt_challenged")]
    pub api_pt_challenged: i64,
    #[serde(rename = "api_pt_challenged_win")]
    pub api_pt_challenged_win: i64,
    #[serde(rename = "api_firstflag")]
    pub api_firstflag: i64,
    #[serde(rename = "api_tutorial_progress")]
    pub api_tutorial_progress: i64,
    #[serde(rename = "api_pvp")]
    pub api_pvp: Vec<i64>,
    #[serde(rename = "api_medals")]
    pub api_medals: i64,
    #[serde(rename = "api_large_dock")]
    pub api_large_dock: i64,
}

#[derive(FieldSizeChecker, TraitForTest)]
#[struct_test_case(field_extra, type_value, integration)]
#[add_field(extra_with_flatten)]
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiLog {
    #[serde(rename = "api_no")]
    pub api_no: i64,
    #[serde(rename = "api_type")]
    pub api_type: String,
    #[serde(rename = "api_state")]
    pub api_state: String,
    #[serde(rename = "api_message")]
    pub api_message: String,
}

#[derive(FieldSizeChecker, TraitForTest)]
#[struct_test_case(field_extra, type_value, integration)]
#[add_field(extra_with_flatten)]
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiFurnitureAffectItems {
    #[serde(rename = "api_payitem_dict")]
    pub api_payitem_dict: HashMap<String, i64>,
}

#[cfg(test)]
mod tests {
    use crate::test_utils::struct_normalize::{glob_match_normalize, FormatType};
    use dotenvy::dotenv;
    use register_trait::simple_root_test;

    use super::*;
    #[test]
    fn test_deserialize() {
        dotenv().expect(".env file not found");
        let target_path = std::env::var("TEST_DATA_PATH").expect("failed to get env data");

        let pattern_str = "S@api_port@port";
        let log_path = "./src/endpoints/api_port/port@S.log";
        simple_root_test::<Res>(
            target_path.clone(),
            pattern_str.to_string(),
            log_path.to_string(),
        );

        let pattern_str = "Q@api_port@port";
        let log_path = "./src/endpoints/api_port/port@Q.log";
        simple_root_test::<Req>(
            target_path.clone(),
            pattern_str.to_string(),
            log_path.to_string(),
        );
    }
    #[test]
    fn test_organize_test_data() {
        dotenv().expect(".env file not found");
        let target_path = std::env::var("TEST_DATA_PATH").expect("failed to get env data");
        let snap_file_path = std::env::var("TEST_DATA_REPO_PATH").expect("failed to get env data");

        let req_and_res_pattern_str = "@api_port@port";
        let snap_path = format!("{snap_file_path}/kcsapi");
        let mask_patterns = vec![
            r"req\.api_port",
            r"res\.api_data\.api_basic\.api_comment",
            r"res\.api_data\.api_basic\.api_comment_id",
            r"res\.api_data\.api_basic\.api_member_id",
            r"res\.api_data\.api_basic\.api_nickname",
            r"res\.api_data\.api_basic\.api_nickname_id",
            r"res\.api_data\.api_deck_port\.api_member_id",
            r"res\.api_data\.api_deck_port\.api_name",
            r"res\.api_data\.api_deck_port\.api_name_id",
            r"res\.api_data\.api_material\.api_member_id",
            r"res\.api_data\.api_ndock\.api_member_id",
        ];
        let log_path = "./src/endpoints/api_port/port@snap_data@S.log";
        glob_match_normalize::<Req, Res>(
            target_path.clone(),
            req_and_res_pattern_str.to_string(),
            snap_path.to_string(),
            FormatType::Json,
            log_path.to_string(),
            Some(mask_patterns.clone()),
        );

        let log_path = "./src/endpoints/api_port/port@snap_data@Q.log";
        glob_match_normalize::<Req, Res>(
            target_path.clone(),
            req_and_res_pattern_str.to_string(),
            snap_path.to_string(),
            FormatType::QueryString,
            log_path.to_string(),
            Some(mask_patterns),
        );
    }

}
