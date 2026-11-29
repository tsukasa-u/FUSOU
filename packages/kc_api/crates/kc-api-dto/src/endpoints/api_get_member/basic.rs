#![doc = "# kanColle API"]
#![doc = "KC APIs are also dependent on kcapi::kcapi_common."]
#![doc = "The dependency graph of the APIs is shown below."]
#![doc = register_trait::insert_svg!(path="../../tests/struct_dependency_svg/api_get_member@basic.svg", id="kc-dependency-svg-embed", style="border: 1px solid black; height:80vh; width:100%", role="img", aria_label="KC_API_dependency(api_get_member/basic)")]
#![doc = include_str!("../../../../../js/svg_pan_zoom.html")]

use serde::{Deserialize, Serialize};
use serde_json::Value;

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
}

#[derive(FieldSizeChecker, TraitForTest, TraitForRoot)]
#[struct_test_case(field_extra, type_value, integration)]
#[add_field(extra_with_flatten)]
#[register_struct(name = "api_get_member/basic")]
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

        let pattern_str = "S@api_get_member@basic";
        let log_path = "./src/endpoints/api_get_member/basic@S.log";
        simple_root_test::<Res>(
            target_path.clone(),
            pattern_str.to_string(),
            log_path.to_string(),
        );

        let pattern_str = "Q@api_get_member@basic";
        let log_path = "./src/endpoints/api_get_member/basic@Q.log";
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

        let req_and_res_pattern_str = "@api_get_member@basic";
        let snap_path = format!("{snap_file_path}/kcsapi");
        let log_path = "./src/endpoints/api_get_member/basic@snap_data@S.log";
        glob_match_normalize::<Req, Res>(
            target_path.clone(),
            req_and_res_pattern_str.to_string(),
            snap_path.to_string(),
            FormatType::Json,
            log_path.to_string(),
            None,
        );

        let log_path = "./src/endpoints/api_get_member/basic@snap_data@Q.log";
        glob_match_normalize::<Req, Res>(
            target_path.clone(),
            req_and_res_pattern_str.to_string(),
            snap_path.to_string(),
            FormatType::QueryString,
            log_path.to_string(),
            None,
        );
    }

}
