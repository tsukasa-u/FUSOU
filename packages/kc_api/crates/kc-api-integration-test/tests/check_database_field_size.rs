use chrono::DateTime;
use kc_api_database::table::{GetDataTable, PortTable};
use kc_api_interface::{
    cells::Cells,
    deck_port::DeckPorts,
    interface::{Add, EmitData, Identifier, Set},
    ship::Ships,
};
use kc_api_parser::parser;
use std::{fs, path::PathBuf};
use uuid::Uuid;

use register_trait::{check::write_log_check_field_size, FieldSizeChecker};

use dotenvy::dotenv;

enum ReturnType {
    PortTable(Box<PortTable>),
    GetDataTable(Box<GetDataTable>),
}

fn emit_data(emit_data: EmitData) -> Option<ReturnType> {
    match emit_data {
        EmitData::Add(data) => match data {
            Add::Ships(data) => {
                data.add_or();
            }
            Add::Battle(data) => {
                data.add_or();
            }
            Add::Cell(data) => {
                data.add_or();
            }
            Add::Materials(_) | Add::QuestEvent(_) | Add::Dammy(()) => {}
        },
        EmitData::Set(data) => match data {
            Set::DeckPorts(data) => {
                data.restore();
            }
            Set::Basic(data) => {
                data.restore();
            }
            Set::UseItems(data) => {
                data.restore();
            }
            Set::PayItems(data) => {
                data.restore();
            }
            Set::Ships(data) => {
                data.restore();
            }
            Set::SlotItems(data) => {
                data.restore();
            }
            Set::NDocks(data) => {
                data.restore();
            }
            Set::AirBases(data) => {
                data.restore();
            }
            Set::MstShips(data) => {
                data.restore();
            }
            Set::MstSlotItems(data) => {
                data.restore();
            }
            Set::MstEquipExslotShips(data) => {
                data.restore();
            }
            Set::MstEquipShips(data) => {
                data.restore();
            }
            Set::MstStypes(data) => {
                data.restore();
            }
            Set::MstUseItems(data) => {
                data.restore();
            }
            Set::MstUseItemMetas(data) => {
                data.restore();
            }
            Set::MstSlotItemEquipTypes(data) => {
                data.restore();
            }
            Set::Cells(data) => {
                data.restore();
            }
            Set::MstMapAreas(data) => {
                data.restore();
            }
            Set::MstMapInfos(data) => {
                data.restore();
            }
            Set::MstMissions(data) => {
                data.restore();
            }
            Set::MstShipGraphs(data) => {
                data.restore();
            }
            Set::MstShipUpgrades(data) => {
                data.restore();
            }
            Set::MstEquipExslots(data) => {
                data.restore();
            }
            Set::MstEquipLimitExslots(data) => {
                data.restore();
            }
            Set::Quests(data) => {
                data.restore();
            }
            Set::Materials(_)
            | Set::Logs(_)
            | Set::ShipGrowthSnapshot(_)
            | Set::SokuSpeedObservedSnapshot(_)
            | Set::RemodelSlotList(_)
            | Set::RemodelDetail(_)
            | Set::Dammy(()) => {}
        },
        EmitData::Identifier(data) => match data {
            Identifier::Port(()) => {
                let cells = Cells::load();
                // 123e4567-e89b-12d3-a456-42661417400
                let user_env = Uuid::from_fields(
                    0x123e_4567_u32,
                    0xe89b_u16,
                    0x12d3_u16,
                    &[
                        0x42_u8, 0x66_u8, 0x42_u8, 0x66_u8, 0x14_u8, 0x17_u8, 0x40_u8, 0x00_u8,
                    ],
                )
                .to_string();
                let timestamp = DateTime::parse_from_rfc3339("1970-01-01T00:00:01Z")
                    .expect("failed to parse rfc3339")
                    .timestamp();
                let port_table = PortTable::new(cells, user_env, timestamp);
                return Some(ReturnType::PortTable(Box::new(port_table)));
            }
            Identifier::RequireInfo(()) => {}
            Identifier::GetData(()) => {
                let get_data_table = GetDataTable::new();
                return Some(ReturnType::GetDataTable(Box::new(get_data_table)));
            }
            Identifier::MapStart(()) => {
                Ships::cashe_restore();
                DeckPorts::cashe_restore();
            }
        },
    }
    None
}


fn get_timestamp_from_file_content(file_path: &std::path::Path) -> String {
    register_trait::test::get_timestamp_from_file_content(file_path)
}

fn assert_layer_damage_cl_invariant(phase: &str, damages: &[i32], cls: &[i32], hits: &mut usize) {
    assert_eq!(
        damages.len(),
        cls.len(),
        "{phase}: damages.len() ({}) != cls.len() ({})",
        damages.len(),
        cls.len()
    );
    for (i, (&dmg, &cl)) in damages.iter().zip(cls.iter()).enumerate() {
        *hits += 1;
        if dmg <= 0 {
            assert_eq!(cl, 0, "{phase}[{i}]: dmg={dmg} <= 0 must clamp cl to 0, got {cl}");
        } else if dmg >= 40 {
            assert_eq!(cl, 2, "{phase}[{i}]: dmg={dmg} >= 40 must clamp cl to 2, got {cl}");
        } else if dmg < 15 {
            assert_ne!(
                cl, 2,
                "{phase}[{i}]: 0 < dmg={dmg} < 15 must suppress cl=2 to 1, got {cl}"
            );
        }
    }
}

#[derive(Default, Debug)]
struct RealReplayTelemetry {
    port_tables: usize,
    get_data_tables: usize,
    battles: usize,
    battles_with_engagement: usize,
    enemy_ships_total: usize,
    enemy_ships_revealed: usize,
    enemy_ships_masked: usize,
    enemy_slot_icon_rows: usize,
    opening_air_total: usize,
    opening_air_seiku_visible: usize,
    opening_air_seiku_masked: usize,
    destruction_total: usize,
    destruction_seiku_visible: usize,
    destruction_seiku_masked: usize,
    raigeki_opening: usize,
    raigeki_closing: usize,
    midnight_rows: usize,
    midnight_carrier_attacks: usize,
    skip_bombing_hits: usize,
    total_checked_hits: usize,
    avro_encoded_tables: usize,
}

fn verify_port_table_v0_7_0_invariants(table: &PortTable, stats: &mut RealReplayTelemetry) {
    stats.port_tables += 1;

    // 1. Avro encode must succeed on every real sortie PortTable
    let encoded = table
        .encode()
        .expect("real PortTable v0.7.0 Avro encode must succeed");
    stats.avro_encoded_tables += encoded.len();

    // 2. Battle engagement values
    for b in &table.battle {
        stats.battles += 1;
        if let Some(eng) = b.engagement {
            assert!(
                (1..=4).contains(&eng),
                "unexpected Battle.engagement={eng}"
            );
            stats.battles_with_engagement += 1;
        }
    }

    // 3. EnemyShip CutinStatusBox masking & EnemySlotItem icon_type sanity
    let mut slot_icons_by_uuid: std::collections::HashMap<Uuid, Vec<i32>> =
        std::collections::HashMap::new();
    for slot in &table.enemy_slotitem {
        assert!(
            (0..=100).contains(&slot.icon_type),
            "EnemySlotItem.icon_type={} looks like a leaked raw mst_slotitem_id!",
            slot.icon_type
        );
        stats.enemy_slot_icon_rows += 1;
        slot_icons_by_uuid
            .entry(slot.uuid)
            .or_default()
            .push(slot.icon_type);
    }
    for e_ship in &table.enemy_ship {
        stats.enemy_ships_total += 1;
        let has_params = e_ship.karyoku.is_some()
            || e_ship.raisou.is_some()
            || e_ship.taiku.is_some()
            || e_ship.soukou.is_some();
        if has_params {
            stats.enemy_ships_revealed += 1;
        } else {
            stats.enemy_ships_masked += 1;
            assert!(
                e_ship.slot.is_none(),
                "masked enemy_ship (mst_ship_id={:?}) must not retain slot UUID",
                e_ship.mst_ship_id
            );
        }
        if let Some(slot_uuid) = e_ship.slot {
            assert!(
                slot_icons_by_uuid.contains_key(&slot_uuid),
                "enemy_ship.slot UUID has no matching enemy_slotitem rows"
            );
        }
    }

    // 4. Seiku banner visibility: only None or Some(1 | 2 | 4)
    for air in &table.opening_airattack {
        stats.opening_air_total += 1;
        match air.air_superiority {
            None => stats.opening_air_seiku_masked += 1,
            Some(1 | 2 | 4) => stats.opening_air_seiku_visible += 1,
            Some(other) => panic!("OpeningAirAttack leaked non-visible air_superiority={other}"),
        }
        if let (Some(d), Some(c)) = (&air.f_damages, &air.f_cl) {
            assert_layer_damage_cl_invariant("opening_airattack.f", d, c, &mut stats.total_checked_hits);
        }
        if let (Some(d), Some(c)) = (&air.e_damages, &air.e_cl) {
            assert_layer_damage_cl_invariant("opening_airattack.e", d, c, &mut stats.total_checked_hits);
        }
        for sp_opt in [&air.f_sp, &air.e_sp].into_iter().flatten() {
            for row in sp_opt.iter().flatten() {
                if row.iter().any(|&v| v > 0) {
                    stats.skip_bombing_hits += 1;
                }
            }
        }
    }

    for air in &table.airbase_airattack {
        if let (Some(d), Some(c)) = (&air.f_damages, &air.f_cl) {
            assert_layer_damage_cl_invariant("airbase_airattack.f", d, c, &mut stats.total_checked_hits);
        }
        if let (Some(d), Some(c)) = (&air.e_damages, &air.e_cl) {
            assert_layer_damage_cl_invariant("airbase_airattack.e", d, c, &mut stats.total_checked_hits);
        }
        for sp_opt in [&air.f_sp, &air.e_sp].into_iter().flatten() {
            for row in sp_opt.iter().flatten() {
                if row.iter().any(|&v| v > 0) {
                    stats.skip_bombing_hits += 1;
                }
            }
        }
    }

    for dest in &table.destruction_battle {
        stats.destruction_total += 1;
        match dest.air_superiority {
            None => stats.destruction_seiku_masked += 1,
            Some(1 | 2 | 4) => stats.destruction_seiku_visible += 1,
            Some(other) => panic!("DestructionBattle leaked non-visible air_superiority={other}"),
        }
    }

    // 5. Shelling, ASW, Midnight, Friendly, Support LayerDamage.show clamping
    for row in &table.hougeki {
        assert_layer_damage_cl_invariant("hougeki", &row.damage, &row.cl, &mut stats.total_checked_hits);
    }
    for row in &table.opening_taisen {
        assert_layer_damage_cl_invariant("opening_taisen", &row.damage, &row.cl, &mut stats.total_checked_hits);
    }
    for row in &table.midnight_hougeki {
        stats.midnight_rows += 1;
        if row.is_night_carrier_attack == Some(true) {
            stats.midnight_carrier_attacks += 1;
        }
        if let (Some(d), Some(c)) = (&row.damage, &row.cl) {
            assert_layer_damage_cl_invariant("midnight_hougeki", d, c, &mut stats.total_checked_hits);
        }
    }
    for row in &table.friendly_support_hourai {
        if let (Some(d), Some(c)) = (&row.damage, &row.cl) {
            assert_layer_damage_cl_invariant("friendly_support_hourai", d, c, &mut stats.total_checked_hits);
        }
    }
    for row in &table.support_hourai {
        assert_layer_damage_cl_invariant("support_hourai", &row.f_damage, &row.f_cl, &mut stats.total_checked_hits);
    }
    for row in &table.night_support_hourai {
        assert_layer_damage_cl_invariant("night_support_hourai", &row.f_damage, &row.f_cl, &mut stats.total_checked_hits);
    }

    // 6. OpeningRaigeki & ClosingRaigeki defender-aligned f_cl/e_cl + uniform protect broadcast
    for r in &table.opening_raigeki {
        stats.raigeki_opening += 1;
        assert_layer_damage_cl_invariant("opening_raigeki.f", &r.f_dam, &r.f_cl, &mut stats.total_checked_hits);
        assert_layer_damage_cl_invariant("opening_raigeki.e", &r.e_dam, &r.e_cl, &mut stats.total_checked_hits);
        if let Some(&first) = r.f_protect_flag.first() {
            assert!(r.f_protect_flag.iter().all(|&b| b == first));
        }
        if let Some(&first) = r.e_protect_flag.first() {
            assert!(r.e_protect_flag.iter().all(|&b| b == first));
        }
    }
    for r in &table.closing_raigeki {
        stats.raigeki_closing += 1;
        assert_layer_damage_cl_invariant("closing_raigeki.f", &r.f_dam, &r.f_cl, &mut stats.total_checked_hits);
        assert_layer_damage_cl_invariant("closing_raigeki.e", &r.e_dam, &r.e_cl, &mut stats.total_checked_hits);
        if let Some(&first) = r.f_protect_flag.first() {
            assert!(r.f_protect_flag.iter().all(|&b| b == first));
        }
        if let Some(&first) = r.e_protect_flag.first() {
            assert!(r.e_protect_flag.iter().all(|&b| b == first));
        }
    }
}

pub fn check_database_field_size() {
    use regex::Regex;

    dotenv().expect(".env file not found");
    let target_path = std::env::var("TEST_DATA_PATH").expect("failed to get env data");

    let files = register_trait::test::get_cached_test_data_files(&target_path);

    let mut file_api_seq_vec: Vec<Vec<PathBuf>> = Vec::new();
    for file_path in files {
        let file_name = file_path
            .file_name()
            .expect("failed to get file name")
            .to_str()
            .expect("failed to convert to str");
        if file_name.ends_with("Q@api_start2@get_option_setting") {
            file_api_seq_vec.push(vec![file_path.clone()]);
        } else if !file_api_seq_vec.is_empty() {
            file_api_seq_vec.last_mut().unwrap().push(file_path.clone());
        }
    }

    let re_metadata = Regex::new(r"---\r?\n.*\r?\n.*\r?\n.*\r?\n.*\s*---\r?\n").unwrap();

    let mut log_map_port_table: register_trait::LogMapNumberSize = std::collections::HashMap::new();
    let mut log_map_get_data_table: register_trait::LogMapNumberSize =
        std::collections::HashMap::new();
    let mut telemetry = RealReplayTelemetry::default();

    for file_api_seq in file_api_seq_vec {
        let skip_flag = file_api_seq
            .iter()
            .filter(|file_path| {
                let file_name = file_path
                    .file_name()
                    .expect("failed to get file name")
                    .to_str()
                    .expect("failed to convert to str");
                file_name.contains("@api_start2@getData")
            })
            .any(|file_path| {
                let ts_int = get_timestamp_from_file_content(file_path)
                    .parse::<i64>()
                    .expect("failed to get timestamp from file_ contnet");
                let epoch_unix = kc_api_build_config::first_epoch_unix()
                    .expect("epoch transition unix is not defined in build-config");
                #[cfg(since = "20250627")]
                {
                    ts_int < epoch_unix
                }
                #[cfg(until = "20250627")]
                {
                    ts_int >= epoch_unix
                }
                #[cfg(not(any(since = "20250627", until = "20250627")))]
                {
                    false // no filtering if no epoch is active
                }
            });
        if skip_flag {
            continue;
        }

        for file_path in file_api_seq {
            let file_content = fs::read_to_string(&file_path)
                .unwrap_or_else(|_| panic!("can not read the file({})", file_path.display()));

            let data_removed_bom: String = file_content.replace('\u{feff}', "");
            let data_removed_svdata: String = data_removed_bom.replace("svdata=", "");
            let data_removed_metadata = re_metadata.replace(&data_removed_svdata, "");

            let parse_path = file_path
                .file_name()
                .expect("failed to get file name")
                .to_str()
                .expect("failed to convert to str")
                .split('@')
                .collect::<Vec<&str>>();
            assert!(
                parse_path.len() >= 3,
                "file name format is invalid({}): {:?}",
                file_path.display(),
                parse_path
            );
            let path_name = format!("/kcsapi/{}/{}", parse_path[1], parse_path[2]);

            let emit_data_list = match parse_path[0] {
                s if s.ends_with('S') => {
                    match parser::response_parser(&path_name, &data_removed_metadata) {
                        Ok(list) => list,
                        Err(e) => {
                            if e.to_string().contains("The name is not match any word") {
                                continue;
                            }
                            if let Ok(val) = serde_json::from_str::<serde_json::Value>(
                                &data_removed_metadata,
                            ) {
                                if val.get("api_result").and_then(serde_json::Value::as_i64)
                                    != Some(1)
                                {
                                    continue;
                                }
                            }
                            panic!("failed to parse the file({}), e: {e}", file_path.display());
                        }
                    }
                }
                s if s.ends_with('Q') => {
                    let encoded_data = data_removed_metadata
                        .replace("%5B", "[")
                        .replace("%5D", "]");
                    match parser::request_parser(&path_name, &encoded_data) {
                        Ok(list) => list,
                        Err(e) => {
                            if e.to_string().contains("The name is not match any word") {
                                continue;
                            }
                            panic!("failed to parse the file({}), e: {e}", file_path.display());
                        }
                    }
                }
                _ => {
                    panic!("file name format is invalid({})", file_path.display());
                }
            };

            for data in emit_data_list {
                match emit_data(data) {
                    Some(ReturnType::PortTable(port_table)) => {
                        verify_port_table_v0_7_0_invariants(&port_table, &mut telemetry);
                        port_table.check_number(&mut log_map_port_table, None);
                    }
                    Some(ReturnType::GetDataTable(get_data_table)) => {
                        telemetry.get_data_tables += 1;
                        get_data_table
                            .encode()
                            .expect("real GetDataTable v0.7.0 Avro encode must succeed");
                        get_data_table.check_number(&mut log_map_get_data_table, None);
                    }
                    None => { /* do nothing */ }
                }
            }
        }
    }

    println!("=== Real FUSOU-PROXY-DATA v0.7.0 Replay Telemetry ===");
    println!("{telemetry:#?}");
    assert!(
        telemetry.battles > 0,
        "Expected at least one real battle in FUSOU-PROXY-DATA"
    );

    write_log_check_field_size(
        "./tests/check_database_field_size@port_table.log",
        &log_map_port_table,
    );
    write_log_check_field_size(
        "./tests/check_database_field_size@get_data_table.log",
        &log_map_get_data_table,
    );
}
