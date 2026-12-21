#![cfg(feature = "full")]

use std::collections::HashSet;
use std::fs;
use std::path::Path;

use syn::visit::{self, Visit};

struct ModelAuditVisitor {
    struct_rest_violations: Vec<String>,
    unpacked_types: HashSet<String>,
    current_file: String,
}

impl<'ast> Visit<'ast> for ModelAuditVisitor {
    fn visit_pat_struct(&mut self, node: &'ast syn::PatStruct) {
        if node.rest.is_some() {
            let path = node
                .path
                .segments
                .iter()
                .map(|s| s.ident.to_string())
                .collect::<Vec<_>>()
                .join("::");
            self.struct_rest_violations
                .push(format!("{}: `{path} {{ .. }}`", self.current_file));
        }
        visit::visit_pat_struct(self, node);
    }

    fn visit_macro(&mut self, node: &'ast syn::Macro) {
        if node
            .path
            .segments
            .last()
            .is_some_and(|seg| seg.ident == "unpack_interface")
        {
            let tokens = node.tokens.to_string();
            // Extract `$ty` between `=>` and `{`
            if let Some((_, rhs)) = tokens.split_once("=>") {
                if let Some((ty_part, _)) = rhs.split_once('{') {
                    let normalized = ty_part.replace(' ', "");
                    if let Some(last_ident) = normalized.rsplit("::").next() {
                        self.unpacked_types.insert(last_ident.to_string());
                    }
                }
            }
        }
        visit::visit_macro(self, node);
    }
}

#[test]
fn models_forbid_struct_rest_wildcard_and_unpack_all_interfaces() {
    const REQUIRED_UNPACKED_TYPES: &[&str] = &[
        "AirBase",
        "PlaneInfo",
        "SlotItem",
        "Ship",
        "DeckPort",
        "FriendlyForceInfo",
        "Cells",
        "Eventmap",
        "Happening",
        "Itemget",
        "DestructionBattle",
        "AirBaseAttack",
        "AirDamage",
        "AirFire",
        "Hougeki",
        "MidnightHougeki",
        "OpeningTaisen",
        "ClosingRaigeki",
        "OpeningRaigeki",
        "OpeningAirAttack",
        "AirBaseAirAttacks",
        "AirBaseAirAttack",
        "AirBaseAssult",
        "CarrierBaseAssault",
        "SupportHourai",
        "SupportAiratack",
        "SupportAttack",
        "NightSupportAttack",
        "FriendlyForceAttack",
        "FriendlySupportHourai",
        "BattleResult",
        "Battle",
        "SlotComposition",
        "ShipGrowthEntry",
        "ShipGrowthSnapshot",
        "SokuSpeedObservedEntry",
        "SokuSpeedObservedSnapshot",
        "QuestEvent",
        "Quests",
        "Quest",
        "RemodelSlotList",
        "RemodelSlotListEntry",
        "RemodelDetail",
    ];

    let models_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/models");
    let mut visitor = ModelAuditVisitor {
        struct_rest_violations: Vec::new(),
        unpacked_types: HashSet::new(),
        current_file: String::new(),
    };

    for entry in fs::read_dir(&models_dir).expect("read src/models directory") {
        let path = entry.expect("dir entry").path();
        if path.extension().is_none_or(|ext| ext != "rs") {
            continue;
        }
        let file_name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or_default()
            .to_string();
        if file_name == "mod.rs" {
            continue;
        }

        let content = fs::read_to_string(&path).expect("read model source");
        let parsed = syn::parse_file(&content)
            .unwrap_or_else(|e| panic!("failed to parse {file_name}: {e}"));
        visitor.current_file = file_name;
        visitor.visit_file(&parsed);
    }

    assert!(
        visitor.struct_rest_violations.is_empty(),
        "Found non-exhaustive `..` struct patterns in kc-api-database models (use `unpack_interface!` instead): {:?}",
        visitor.struct_rest_violations
    );

    let missing: Vec<&&str> = REQUIRED_UNPACKED_TYPES
        .iter()
        .filter(|ty| !visitor.unpacked_types.contains(**ty))
        .collect();

    assert!(
        missing.is_empty(),
        "These kc_api_interface types are not exhaustively unpacked via `unpack_interface!` in src/models/: {missing:?}"
    );
}

#[cfg(all(schema_since = "0.6.1", schema_until = "0.7.0"))]
#[test]
fn released_schema_v0_6_1_snapshot_is_unchanged() {
    let snapshot_path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../generated-schemas/schema_v0_6_1.json");
    let raw = fs::read_to_string(&snapshot_path).expect("read generated-schemas/schema_v0_6_1.json");
    let expected: serde_json::Value = serde_json::from_str(&raw).expect("parse schema_v0_6_1.json");
    let actual = serde_json::json!({
        "table_version": kc_api_database::DATABASE_TABLE_VERSION,
        "schemas": kc_api_database::PortTableEnum::all_schemas_json(),
    });
    assert_eq!(
        actual, expected,
        "schema_v0_6_1 output drifted from committed snapshot!"
    );
}

#[cfg(schema_since = "0.7.0")]
#[test]
fn schema_v0_7_0_enforces_screen_only_masking_and_observable_fields() {
    use kc_api_database::dedup::DedupCache;
    use kc_api_database::models::battle::{Battle, DestructionBattle};
    use kc_api_database::{PortTable, PortTableEnum};
    use kc_api_interface::battle as ib;
    use kc_api_interface::cells as ic;
    use kc_api_interface::mst_ship::{MstShip, MstShips};
    use kc_api_interface::mst_slot_item::{MstSlotItem, MstSlotItems};
    use uuid::Uuid;

    // 1. Verify schema-level invariants for v0.7.0:
    //    - NightSupportHourai & NightSupportAirattack emit schemas
    //    - OwnShip omits raw `cond` (retains `cond_state`)
    //    - EnemySlotItem omits `mst_slotitem_id` (retains `icon_type`)
    //    - Air tables omit raw `loss_plane1` / `loss_plane2` / `loss_plane`
    //    - LBAS tables (`airbase_airattack`, `airbase_assult`) omit `air_superiority`
    let all_schemas = PortTableEnum::all_schemas_json();
    let schema_map: std::collections::HashMap<String, serde_json::Value> = all_schemas
        .into_iter()
        .filter_map(|v| {
            let name = v.get("table_name")?.as_str()?.to_string();
            let schema_str = v.get("schema")?.as_str()?;
            let parsed: serde_json::Value = serde_json::from_str(schema_str).ok()?;
            Some((name, parsed))
        })
        .collect();
    let field_names = |table_name: &str| -> HashSet<String> {
        schema_map
            .get(table_name)
            .unwrap_or_else(|| panic!("missing schema for {table_name}"))
            .get("fields")
            .and_then(|f| f.as_array())
            .expect("fields array")
            .iter()
            .filter_map(|f| f.get("name").and_then(|n| n.as_str()).map(String::from))
            .collect()
    };

    assert!(schema_map.contains_key("night_support_hourai"));
    assert!(schema_map.contains_key("night_support_airattack"));
    assert_eq!(schema_map.len(), PortTableEnum::variants().len());

    let own_ship_fields = field_names("own_ship");
    assert!(!own_ship_fields.contains("cond"), "v0.7.0 must mask raw OwnShip.cond");
    assert!(own_ship_fields.contains("cond_state"));

    let enemy_slot_fields = field_names("enemy_slotitem");
    assert!(
        !enemy_slot_fields.contains("mst_slotitem_id"),
        "v0.7.0 must not expose raw EnemySlotItem.mst_slotitem_id"
    );
    assert!(enemy_slot_fields.contains("icon_type"));

    let friend_slot_fields = field_names("friend_slotitem");
    assert!(
        !friend_slot_fields.contains("mst_slotitem_id"),
        "v0.7.0 must not expose raw FriendSlotItem.mst_slotitem_id"
    );
    assert!(friend_slot_fields.contains("icon_type"));

    let friend_ship_fields = field_names("friend_ship");
    assert!(
        !friend_ship_fields.contains("slotnum"),
        "v0.7.0 must omit unshown FriendShip.slotnum (raw slot_ex)"
    );

    for air_table in [
        "opening_airattack",
        "airbase_airattack",
        "airbase_assult",
        "carrierbase_assault",
        "destruction_battle",
    ] {
        let fields = field_names(air_table);
        for hidden in ["f_loss_plane1", "e_loss_plane1", "f_loss_plane2", "e_loss_plane2"] {
            assert!(
                !fields.contains(hidden),
                "v0.7.0 {air_table} must omit hidden {hidden}"
            );
        }
    }
    let support_air_fields = field_names("support_airattack");
    assert!(!support_air_fields.contains("f_loss_plane"));
    assert!(!support_air_fields.contains("e_loss_plane"));
    assert!(support_air_fields.contains("f_sp"));
    assert!(support_air_fields.contains("e_sp"));

    assert!(field_names("opening_airattack").contains("air_superiority"));
    assert!(field_names("destruction_battle").contains("air_superiority"));
    assert!(!field_names("airbase_airattack").contains("air_superiority"));
    assert!(!field_names("airbase_assult").contains("air_superiority"));

    let midnight_fields = field_names("midnight_hougeki");
    assert!(midnight_fields.contains("sp_type"));
    assert!(midnight_fields.contains("is_night_carrier_attack"));

    // Seed master ship / slot data so EnemyDeck CutinStatusBox resolution can classify stype & iconType:
    // - Enemy 1501 (DD, stype=2) performs a normal day shelling attack -> CutinStatusBox SHOWN (revealed)
    // - Enemy 1502 (DD, stype=2) never attacks -> CutinStatusBox NOT shown (masked)
    // - Enemy 1510 (CV, stype=11) performs a normal day shelling attack (carrier plane launch) -> CutinStatusBox NOT shown (masked)
    // - Slot 501 has iconType = 1 (small main gun), Slot 502 has iconType = 5 (torpedo)
    {
        let mut mst_ships = MstShips::load();
        mst_ships.mst_ships.insert(
            1501,
            MstShip {
                id: 1501,
                sortno: None,
                sort_id: 1501,
                name: "I-Class".to_string(),
                yomi: String::new(),
                stype: 2,
                ctype: 1,
                afterlv: None,
                aftershipid: None,
                taik: None,
                souk: None,
                houg: None,
                raig: None,
                tyku: None,
                luck: None,
                tais: None,
                soku: 10,
                leng: Some(1),
                slot_num: 2,
                maxeq: None,
                buildtime: None,
                broken: None,
                powup: None,
                backs: None,
                getmes: None,
                afterfuel: None,
                afterbull: None,
                fuel_max: None,
                bull_max: None,
                voicef: None,
            },
        );
        mst_ships.mst_ships.insert(
            1502,
            MstShip {
                id: 1502,
                sortno: None,
                sort_id: 1502,
                name: "Ro-Class".to_string(),
                yomi: String::new(),
                stype: 2,
                ctype: 1,
                afterlv: None,
                aftershipid: None,
                taik: None,
                souk: None,
                houg: None,
                raig: None,
                tyku: None,
                luck: None,
                tais: None,
                soku: 10,
                leng: Some(1),
                slot_num: 2,
                maxeq: None,
                buildtime: None,
                broken: None,
                powup: None,
                backs: None,
                getmes: None,
                afterfuel: None,
                afterbull: None,
                fuel_max: None,
                bull_max: None,
                voicef: None,
            },
        );
        mst_ships.mst_ships.insert(
            1510,
            MstShip {
                id: 1510,
                sortno: None,
                sort_id: 1510,
                name: "Wo-Class".to_string(),
                yomi: String::new(),
                stype: 11,
                ctype: 1,
                afterlv: None,
                aftershipid: None,
                taik: None,
                souk: None,
                houg: None,
                raig: None,
                tyku: None,
                luck: None,
                tais: None,
                soku: 10,
                leng: Some(1),
                slot_num: 3,
                maxeq: None,
                buildtime: None,
                broken: None,
                powup: None,
                backs: None,
                getmes: None,
                afterfuel: None,
                afterbull: None,
                fuel_max: None,
                bull_max: None,
                voicef: None,
            },
        );
        mst_ships.restore();

        let mut mst_slots = MstSlotItems::load();
        mst_slots.mst_slot_items.insert(
            501,
            MstSlotItem {
                id: 501,
                sortno: 501,
                name: "Enemy Gun".to_string(),
                r#type: vec![1, 1, 1, 1, 0],
                taik: 0,
                souk: 0,
                houg: 3,
                raig: 0,
                soku: 0,
                baku: 0,
                tyku: 0,
                tais: 0,
                atap: 0,
                houm: 0,
                raim: 0,
                houk: 0,
                raik: 0,
                bakk: 0,
                taibaku: 0,
                geigeki: 0,
                saku: 0,
                sakb: 0,
                luck: 0,
                leng: 1,
                cost: None,
                distance: None,
                rare: 0,
                broken: vec![0, 0, 0, 0],
                usebull: "0".to_string(),
                version: None,
            },
        );
        mst_slots.mst_slot_items.insert(
            502,
            MstSlotItem {
                id: 502,
                sortno: 502,
                name: "Enemy Torpedo".to_string(),
                r#type: vec![2, 3, 5, 5, 0],
                taik: 0,
                souk: 0,
                houg: 0,
                raig: 10,
                soku: 0,
                baku: 0,
                tyku: 0,
                tais: 0,
                atap: 0,
                houm: 0,
                raim: 0,
                houk: 0,
                raik: 0,
                bakk: 0,
                taibaku: 0,
                geigeki: 0,
                saku: 0,
                sakb: 0,
                luck: 0,
                leng: 1,
                cost: None,
                distance: None,
                rare: 0,
                broken: vec![0, 0, 0, 0],
                usebull: "0".to_string(),
                version: None,
            },
        );
        mst_slots.restore();

        // Seed a friendly surface deck (deck_id=91) so normal enemy shelling knows defender is NOT a submarine.
        let mut ships = kc_api_interface::ship::Ships::load();
        ships.ships.insert(
            91001,
            kc_api_interface::ship::Ship {
                id: 91001,
                ship_id: Some(1501), // DD (non-sub)
                lv: Some(50),
                exp: None,
                nowhp: Some(50),
                maxhp: Some(50),
                soku: Some(10),
                leng: Some(1),
                slot: Some(vec![]),
                onslot: Some(vec![]),
                slot_ex: None,
                fuel: Some(15),
                bull: Some(20),
                slotnum: Some(3),
                cond: Some(49),
                cond_state: Some(2),
                karyoku: Some(vec![30, 30]),
                raisou: Some(vec![30, 30]),
                taiku: Some(vec![30, 30]),
                soukou: Some(vec![20, 20]),
                kaihi: Some(vec![50, 50]),
                taisen: Some(vec![40, 40]),
                sakuteki: Some(vec![20, 20]),
                lucky: Some(vec![12, 50]),
                sally_area: None,
                sortie_tag_id: None,
                sp_effect_items: None,
                locked: Some(1),
            },
        );
        ships.restore();

        let mut decks = kc_api_interface::deck_port::DeckPorts::load();
        decks.deck_ports.insert(
            91,
            kc_api_interface::deck_port::DeckPort {
                id: 91,
                name: "TestSurfaceDeck".to_string(),
                mission: vec![0, 0, 0, 0],
                ship: Some(vec![91001]),
                chart_seiku_value: None,
                chart_tp_value: None,
            },
        );
        decks.restore();
    }

    // 2. Round-trip engagement, CutinStatusBox masking, seiku visibility masking,
    //    skip-bombing f_sp/e_sp, midnight sp_type & is_night_carrier_attack, and live sprite counts.
    let make_air_damage = |sp: Option<Vec<Option<Vec<i64>>>>| ib::AirDamage {
        plane_from: Some(vec![0]),
        touch_plane: Some(-1),
        total_plane1: 24,
        loss_plane1: 3,
        total_plane2: 21,
        loss_plane2: 2,
        damages: Some(vec![20.0]),
        cl: Some(vec![1]),
        sp,
        rai_flag: Some(vec![Some(0)]),
        bak_flag: Some(vec![Some(1)]),
        protect_flag: Some(vec![false]),
        now_hps: vec![50],
    };

    let make_midnight = |sp_list: Vec<i64>, n_mother_list: Option<Vec<i64>>| ib::MidnightHougeki {
        at_list: Some((0..sp_list.len() as i64).collect()),
        df_list: Some(vec![vec![0]; sp_list.len()]),
        cl_list: Some(vec![vec![2]; sp_list.len()]),
        damage: Some(vec![vec![120.0]; sp_list.len()]),
        at_eflag: Some(vec![0; sp_list.len()]),
        si_list: Some(vec![vec![Some(15)]; sp_list.len()]),
        sp_list: Some(sp_list.clone()),
        n_mother_list,
        protect_flag: Some(vec![vec![false]; sp_list.len()]),
        f_now_hps: vec![vec![50]; sp_list.len()],
        e_now_hps: vec![vec![100]; sp_list.len()],
    };

    let battle = ib::Battle {
        battle_order: None,
        timestamp: Some(1_700_000_000),
        midnight_timestamp: Some(1_700_000_050),
        cell_id: 1,
        deck_id: Some(91),
        formation: Some(vec![1, 2, 3]), // f=1, e=2, engagement=3 (T-Advantage)
        enemy_ship_id: Some(vec![1501, 1502, 1510]),
        e_lv: Some(vec![1, 2, 3]),
        e_params: Some(vec![
            vec![5, 10, 6, 5],
            vec![15, 20, 16, 15],
            vec![25, 0, 30, 40],
        ]),
        f_params: None,
        e_slot: Some(vec![vec![501, 502], vec![501], vec![501]]),
        e_hp_max: Some(vec![Some(20), Some(22), Some(85)]),
        e_combined_flag: Some(0),
        f_total_damages: None,
        e_total_damages: None,
        friend_total_damages: None,
        midnight_f_total_damages: None,
        midnight_e_total_damages: None,
        reconnaissance: Some(vec![1, 2]),
        escape_idx: None,
        smoke_type: Some(2),
        combat_ration: None,
        balloon_flag: Some(1),
        air_base_assault: Some(ib::AirBaseAssult {
            air_superiority: Some(1),
            squadron_plane: vec![199],
            squadron_count: vec![18],
            f_damage: make_air_damage(None),
            e_damage: make_air_damage(Some(vec![Some(vec![1])])),
            f_sprite_fly_count: Some(4),
            e_sprite_fly_count: Some(2),
            f_sprite_crash_count: Some(1),
            e_sprite_crash_count: Some(2),
            f_sprite_damage_count: Some(3),
            e_sprite_damage_count: Some(4),
            f_sprite_non_normal_count: Some(4),
            e_sprite_non_normal_count: Some(6),
            f_sprite_crash_stage1_count: None,
            f_sprite_crash_stage2_count: None,
            e_sprite_crash_stage1_count: None,
            e_sprite_crash_stage2_count: None,
            f_sprite_damage_stage1_count: None,
            f_sprite_damage_stage2_count: None,
            e_sprite_damage_stage1_count: None,
            e_sprite_damage_stage2_count: None,
        }),
        carrier_base_assault: Some(ib::CarrierBaseAssault {
            f_damage: make_air_damage(None),
            e_damage: make_air_damage(None),
            f_sprite_fly_count: Some(2),
            e_sprite_fly_count: Some(1),
            f_sprite_crash_count: Some(5),
            e_sprite_crash_count: Some(6),
            f_sprite_damage_count: Some(7),
            e_sprite_damage_count: Some(8),
            f_sprite_non_normal_count: Some(12),
            e_sprite_non_normal_count: Some(14),
            f_sprite_crash_stage1_count: None,
            f_sprite_crash_stage2_count: None,
            e_sprite_crash_stage1_count: None,
            e_sprite_crash_stage2_count: None,
            f_sprite_damage_stage1_count: None,
            f_sprite_damage_stage2_count: None,
            e_sprite_damage_stage1_count: None,
            e_sprite_damage_stage2_count: None,
        }),
        air_base_air_attacks: Some(ib::AirBaseAirAttacks {
            attacks: vec![ib::AirBaseAirAttack {
                air_superiority: Some(2),
                stage_flag: vec![1, 1, 1],
                squadron_plane: Some(vec![Some(168)]),
                squadron_count: Some(vec![Some(18)]),
                base_id: 1,
                f_damage: make_air_damage(None),
                e_damage: make_air_damage(Some(vec![Some(vec![1])])),
                f_sprite_fly_count: Some(8),
                e_sprite_fly_count: Some(4),
                f_sprite_crash_count: Some(9),
                e_sprite_crash_count: Some(10),
                f_sprite_damage_count: Some(11),
                e_sprite_damage_count: Some(12),
                f_sprite_non_normal_count: Some(20),
                e_sprite_non_normal_count: Some(22),
            }],
        }),
        opening_air_attack: Some(vec![
            Some(ib::OpeningAirAttack {
                air_superiority: Some(0), // Parity (拮抗): NOT shown in main.js -> masked to None
                air_fire: Some(ib::AirFire {
                    idx: 0,
                    use_item: vec![122],
                }),
                f_damage: make_air_damage(None),
                e_damage: make_air_damage(Some(vec![Some(vec![1])])),
                f_sprite_fly_count: Some(6),
                e_sprite_fly_count: Some(3),
                f_sprite_crash_count: Some(13),
                e_sprite_crash_count: Some(14),
                f_sprite_damage_count: Some(15),
                e_sprite_damage_count: Some(16),
                f_sprite_non_normal_count: Some(28),
                e_sprite_non_normal_count: Some(30),
                f_sprite_crash_count_stage1: None,
                f_sprite_crash_count_stage2: None,
                e_sprite_crash_count_stage1: None,
                e_sprite_crash_count_stage2: None,
                f_sprite_damage_count_stage1: None,
                f_sprite_damage_count_stage2: None,
                e_sprite_damage_count_stage1: None,
                e_sprite_damage_count_stage2: None,
            }),
            Some(ib::OpeningAirAttack {
                air_superiority: Some(2), // AS (優勢): shown in main.js -> preserved
                air_fire: None,
                f_damage: make_air_damage(None),
                e_damage: make_air_damage(None),
                f_sprite_fly_count: None,
                e_sprite_fly_count: None,
                f_sprite_crash_count: None,
                e_sprite_crash_count: None,
                f_sprite_damage_count: None,
                e_sprite_damage_count: None,
                f_sprite_non_normal_count: None,
                e_sprite_non_normal_count: None,
                f_sprite_crash_count_stage1: None,
                f_sprite_crash_count_stage2: None,
                e_sprite_crash_count_stage1: None,
                e_sprite_crash_count_stage2: None,
                f_sprite_damage_count_stage1: None,
                f_sprite_damage_count_stage2: None,
                e_sprite_damage_count_stage1: None,
                e_sprite_damage_count_stage2: None,
            }),
        ]),
        support_attack: None,
        night_support_attack: None,
        opening_taisen: None,
        opening_raigeki: None,
        // Day shelling: enemy idx 0 (DD 1501) attacks normally -> revealed;
        // enemy idx 2 (CV 1510) attacks normally (plane launch) -> NOT revealed.
        hougeki: Some(vec![Some(ib::Hougeki {
            at_list: vec![0, 2],
            at_type: vec![0, 0],
            df_list: vec![vec![0], vec![0]],
            cl_list: vec![vec![1], vec![1]],
            damage: vec![vec![10.0], vec![25.0]],
            at_eflag: vec![1, 1],
            si_list: vec![vec![Some(501)], vec![Some(501)]],
            protect_flag: vec![vec![false], vec![false]],
            f_now_hps: vec![vec![50], vec![40]],
            e_now_hps: vec![vec![20, 22, 85], vec![20, 22, 85]],
        })]),
        closing_raigeki: None,
        friendly_force_attack: Some(ib::FriendlyForceAttack {
            fleet_info: ib::FriendlyForceInfo {
                slot_ex: vec![0],
                max_hps: vec![60],
                ship_id: vec![553],
                params: vec![vec![80, 70, 60, 50]],
                ship_lv: vec![99],
                now_hps: vec![60],
                slot: vec![vec![15]],
            },
            support_hourai: Some(ib::FriendlySupportHourai {
                flare_pos: vec![1, -1],
                hougeki: make_midnight(vec![7], Some(vec![0])),
            }),
        }),
        midnight_flare_pos: Some(vec![1, -1]),
        midnight_touchplane: Some(vec![102, -1]),
        midnight_hougeki: Some(make_midnight(vec![12, 0], Some(vec![0, 1]))),
        f_nowhps: Some(vec![Some(50)]),
        e_nowhps: Some(vec![Some(20), Some(22), Some(85)]),
        midnight_f_nowhps: Some(vec![Some(50)]),
        midnight_e_nowhps: Some(vec![Some(20), Some(22), Some(85)]),
        battle_result: None,
    };

    let destruction = ic::DestructionBattle {
        formation: vec![1, 2, 3],
        ship_ke: vec![1501],
        ship_lv: vec![1],
        e_nowhps: vec![20],
        e_maxhps: vec![20],
        e_slot: vec![vec![501]],
        f_nowhps: vec![200],
        f_maxhps: vec![200],
        air_base_attack: ic::AirBaseAttack {
            air_superiority: Some(3), // AD (劣勢): NOT shown in main.js -> masked to None
            plane_from: vec![Some(vec![0])],
            f_damage: make_air_damage(None),
            e_damage: make_air_damage(None),
            stage_flag: vec![1, 1, 1],
            map_squadron_plane: None,
            f_sprite_fly_count: Some(4),
            e_sprite_fly_count: Some(4),
            f_sprite_crash_count: Some(1),
            e_sprite_crash_count: Some(2),
            f_sprite_damage_count: Some(3),
            e_sprite_damage_count: Some(4),
            f_sprite_non_normal_count: Some(17),
            e_sprite_non_normal_count: Some(18),
        },
        lost_kind: 4,
        f_total_damages: Some(vec![0]),
        e_total_damages: Some(vec![0]),
    };

    let mut table = PortTable::default();
    let mut dedup = DedupCache::new();
    let ts = uuid::Timestamp::from_unix(uuid::NoContext, 1_700_000_000, 0);
    let env_uuid = Uuid::new_v7(ts);

    Battle::new_ret_option(ts, Uuid::new_v7(ts), battle, &mut table, &mut dedup, env_uuid, 0);
    DestructionBattle::new_ret_option(
        ts,
        Uuid::new_v7(ts),
        destruction,
        &mut table,
        &mut dedup,
        env_uuid,
        0,
        1,
    );

    assert_eq!(table.battle[0].f_formation, Some(1));
    assert_eq!(table.battle[0].e_formation, Some(2));
    assert_eq!(table.battle[0].engagement, Some(3));

    // Enemy CutinStatusBox masking:
    // Battle enemies are table.enemy_ship[0..3]; DestructionBattle enemy is table.enemy_ship[3].
    assert_eq!(table.enemy_ship.len(), 4);
    // idx 0 (DD 1501): showed CutinStatusBox -> lv, params & slot icon_types revealed
    assert_eq!(table.enemy_ship[0].lv, Some(1));
    assert_eq!(table.enemy_ship[0].karyoku, Some(5));
    assert_eq!(table.enemy_ship[0].raisou, Some(10));
    assert_eq!(table.enemy_ship[0].taiku, Some(6));
    assert_eq!(table.enemy_ship[0].soukou, Some(5));
    assert!(table.enemy_ship[0].slot.is_some());
    let revealed_slot_uuid = table.enemy_ship[0].slot.unwrap();
    let revealed_icons: Vec<i32> = table
        .enemy_slotitem
        .iter()
        .filter(|s| s.uuid == revealed_slot_uuid)
        .map(|s| s.icon_type)
        .collect();
    assert_eq!(revealed_icons, vec![1, 5]);

    // idx 1 (DD 1502): never attacked -> lv, params & slots masked to None
    assert_eq!(table.enemy_ship[1].lv, None);
    assert_eq!(table.enemy_ship[1].karyoku, None);
    assert_eq!(table.enemy_ship[1].raisou, None);
    assert_eq!(table.enemy_ship[1].taiku, None);
    assert_eq!(table.enemy_ship[1].soukou, None);
    assert_eq!(table.enemy_ship[1].slot, None);

    // idx 2 (CV 1510): carrier attack skips CutinStatusBox -> lv, params & slots masked to None
    assert_eq!(table.enemy_ship[2].lv, None);
    assert_eq!(table.enemy_ship[2].karyoku, None);
    assert_eq!(table.enemy_ship[2].soukou, None);
    assert_eq!(table.enemy_ship[2].slot, None);

    // idx 3 (DestructionBattle enemy): air raid never shows CutinStatusBox -> lv & slot masked to None
    assert_eq!(table.enemy_ship[3].lv, None);
    assert_eq!(table.enemy_ship[3].slot, None);

    // Seiku visibility masking: 0 (Parity) -> None, 2 (AS) -> Some(2), 3 (AD) -> None
    assert_eq!(table.opening_airattack[0].air_superiority, None);
    assert_eq!(table.opening_airattack[1].air_superiority, Some(2));
    assert_eq!(table.destruction_battle[0].air_superiority, None);

    // Skip-bombing (BOUNCE_BOM) sp flags preserved
    assert_eq!(table.opening_airattack[0].e_sp, Some(vec![Some(vec![1])]));
    assert_eq!(table.airbase_airattack[0].e_sp, Some(vec![Some(vec![1])]));
    assert_eq!(table.airbase_assult[0].e_sp, Some(vec![Some(vec![1])]));

    // Night sp_type & night carrier attack flag
    assert_eq!(table.midnight_hougeki.len(), 2);
    assert_eq!(table.midnight_hougeki[0].sp_type, Some(12));
    assert_eq!(table.midnight_hougeki[0].is_night_carrier_attack, Some(false));
    assert_eq!(table.midnight_hougeki[1].sp_type, Some(0));
    assert_eq!(table.midnight_hougeki[1].is_night_carrier_attack, Some(true));

    assert_eq!(table.friendly_support_hourai.len(), 1);
    assert_eq!(table.friendly_support_hourai[0].sp_type, Some(7));
    assert_eq!(
        table.friendly_support_hourai[0].is_night_carrier_attack,
        Some(false)
    );

    // Live sprite counts preserved
    assert_eq!(table.airbase_assult[0].f_sprite_crash_count, Some(1));
    assert_eq!(table.airbase_assult[0].e_sprite_crash_count, Some(2));
    assert_eq!(table.airbase_assult[0].f_sprite_damage_count, Some(3));
    assert_eq!(table.airbase_assult[0].e_sprite_damage_count, Some(4));

    assert_eq!(table.carrierbase_assault[0].f_sprite_crash_count, Some(5));
    assert_eq!(table.carrierbase_assault[0].e_sprite_crash_count, Some(6));
    assert_eq!(table.carrierbase_assault[0].f_sprite_damage_count, Some(7));
    assert_eq!(table.carrierbase_assault[0].e_sprite_damage_count, Some(8));

    assert_eq!(table.airbase_airattack[0].f_sprite_crash_count, Some(9));
    assert_eq!(table.airbase_airattack[0].e_sprite_crash_count, Some(10));
    assert_eq!(table.airbase_airattack[0].f_sprite_damage_count, Some(11));
    assert_eq!(table.airbase_airattack[0].e_sprite_damage_count, Some(12));

    assert_eq!(table.opening_airattack[0].f_sprite_crash_count, Some(13));
    assert_eq!(table.opening_airattack[0].e_sprite_crash_count, Some(14));
    assert_eq!(table.opening_airattack[0].f_sprite_damage_count, Some(15));
    assert_eq!(table.opening_airattack[0].e_sprite_damage_count, Some(16));

    assert_eq!(table.destruction_battle[0].f_sprite_non_normal_count, Some(17));
    assert_eq!(table.destruction_battle[0].e_sprite_non_normal_count, Some(18));

    // Must Avro-encode cleanly under v0.7.0
    let encoded = table
        .encode()
        .expect("PortTable v0.7.0 Avro encoding must succeed");
    assert_eq!(encoded.len(), PortTableEnum::variants().len());
}

#[cfg(schema_since = "0.7.0")]
#[test]
fn enemy_cutin_masking_fails_closed_on_unknown_master_and_friendly_sub_target() {
    use kc_api_database::dedup::DedupCache;
    use kc_api_database::models::battle::Battle;
    use kc_api_database::PortTable;
    use kc_api_interface::battle as ib;
    use kc_api_interface::mst_ship::{MstShip, MstShips};
    use kc_api_interface::mst_slot_item::{MstSlotItem, MstSlotItems};
    use uuid::Uuid;

    // Seed a known friendly reinforcement submarine (9901, stype=13),
    // a known enemy destroyer (9902, stype=2), and a known gun (9951).
    // Enemy 9999 is intentionally ABSENT from MstShips (unknown master -> fail closed).
    {
        let mut mst_ships = MstShips::load();
        let make_ship = |id, stype| MstShip {
            id,
            sortno: None,
            sort_id: id,
            name: format!("Ship-{id}"),
            yomi: String::new(),
            stype,
            ctype: 1,
            afterlv: None,
            aftershipid: None,
            taik: None,
            souk: None,
            houg: None,
            raig: None,
            tyku: None,
            luck: None,
            tais: None,
            soku: 10,
            leng: Some(1),
            slot_num: 2,
            maxeq: None,
            buildtime: None,
            broken: None,
            powup: None,
            backs: None,
            getmes: None,
            afterfuel: None,
            afterbull: None,
            fuel_max: None,
            bull_max: None,
            voicef: None,
        };
        mst_ships.mst_ships.insert(9901, make_ship(9901, 13)); // SS
        mst_ships.mst_ships.insert(9902, make_ship(9902, 2)); // DD
        mst_ships.restore();

        let mut mst_slots = MstSlotItems::load();
        mst_slots.mst_slot_items.insert(
            9951,
            MstSlotItem {
                id: 9951,
                sortno: 9951,
                name: "Gun".to_string(),
                r#type: vec![1, 1, 1, 1, 0],
                taik: 0,
                souk: 0,
                houg: 3,
                raig: 0,
                soku: 0,
                baku: 0,
                tyku: 0,
                tais: 0,
                atap: 0,
                houm: 0,
                raim: 0,
                houk: 0,
                raik: 0,
                bakk: 0,
                taibaku: 0,
                geigeki: 0,
                saku: 0,
                sakb: 0,
                luck: 0,
                leng: 1,
                cost: None,
                distance: None,
                rare: 0,
                broken: vec![0, 0, 0, 0],
                usebull: "0".to_string(),
                version: None,
            },
        );
        mst_slots.restore();

        // Seed a friendly surface deck (deck_id=91) so normal enemy shelling knows defender is NOT a submarine.
        let mut ships = kc_api_interface::ship::Ships::load();
        ships.ships.insert(
            91001,
            kc_api_interface::ship::Ship {
                id: 91001,
                ship_id: Some(1501), // DD (non-sub)
                lv: Some(50),
                exp: None,
                nowhp: Some(50),
                maxhp: Some(50),
                soku: Some(10),
                leng: Some(1),
                slot: Some(vec![]),
                onslot: Some(vec![]),
                slot_ex: None,
                fuel: Some(15),
                bull: Some(20),
                slotnum: Some(3),
                cond: Some(49),
                cond_state: Some(2),
                karyoku: Some(vec![30, 30]),
                raisou: Some(vec![30, 30]),
                taiku: Some(vec![30, 30]),
                soukou: Some(vec![20, 20]),
                kaihi: Some(vec![50, 50]),
                taisen: Some(vec![40, 40]),
                sakuteki: Some(vec![20, 20]),
                lucky: Some(vec![12, 50]),
                sally_area: None,
                sortie_tag_id: None,
                sp_effect_items: None,
                locked: Some(1),
            },
        );
        ships.restore();

        let mut decks = kc_api_interface::deck_port::DeckPorts::load();
        decks.deck_ports.insert(
            91,
            kc_api_interface::deck_port::DeckPort {
                id: 91,
                name: "TestSurfaceDeck".to_string(),
                mission: vec![0, 0, 0, 0],
                ship: Some(vec![91001]),
                chart_seiku_value: None,
                chart_tp_value: None,
            },
        );
        decks.restore();
    }

    let battle = ib::Battle {
        battle_order: None,
        timestamp: Some(1_700_000_100),
        midnight_timestamp: Some(1_700_000_120),
        cell_id: 2,
        deck_id: None,
        formation: Some(vec![1, 1, 1]),
        // idx 0: unknown master 9999 attacks normally in day -> MUST fail closed (masked)
        // idx 1: known DD 9902 attacks friendly reinforcement SS 9901 -> ASW (no CutinStatusBox) -> masked
        enemy_ship_id: Some(vec![9999, 9902]),
        e_lv: Some(vec![1, 1]),
        e_params: Some(vec![vec![10, 10, 10, 10], vec![20, 20, 20, 20]]),
        f_params: None,
        e_slot: Some(vec![vec![9951], vec![9951]]),
        e_hp_max: Some(vec![Some(30), Some(30)]),
        e_combined_flag: Some(0),
        f_total_damages: None,
        e_total_damages: None,
        friend_total_damages: None,
        midnight_f_total_damages: None,
        midnight_e_total_damages: None,
        reconnaissance: None,
        escape_idx: None,
        smoke_type: None,
        combat_ration: None,
        balloon_flag: None,
        air_base_assault: None,
        carrier_base_assault: None,
        air_base_air_attacks: None,
        opening_air_attack: None,
        support_attack: None,
        night_support_attack: None,
        opening_taisen: None,
        opening_raigeki: None,
        hougeki: Some(vec![Some(ib::Hougeki {
            at_list: vec![0],
            at_type: vec![0],
            df_list: vec![vec![0]],
            cl_list: vec![vec![1]],
            damage: vec![vec![10.0]],
            at_eflag: vec![1],
            si_list: vec![vec![Some(9951)]],
            protect_flag: vec![vec![false]],
            f_now_hps: vec![vec![50]],
            e_now_hps: vec![vec![30, 30]],
        })]),
        closing_raigeki: None,
        friendly_force_attack: Some(ib::FriendlyForceAttack {
            fleet_info: ib::FriendlyForceInfo {
                slot_ex: vec![0],
                max_hps: vec![20],
                ship_id: vec![9901], // Friendly reinforcement SS
                params: vec![vec![10, 50, 0, 10]],
                ship_lv: vec![99],
                now_hps: vec![20],
                slot: vec![vec![9951]],
            },
            support_hourai: Some(ib::FriendlySupportHourai {
                flare_pos: vec![-1, -1],
                hougeki: ib::MidnightHougeki {
                    at_list: Some(vec![1]),
                    df_list: Some(vec![vec![0]]),
                    cl_list: Some(vec![vec![1]]),
                    damage: Some(vec![vec![5.0]]),
                    at_eflag: Some(vec![1]),
                    si_list: Some(vec![vec![Some(9951)]]),
                    sp_list: Some(vec![0]),
                    n_mother_list: Some(vec![0]),
                    protect_flag: Some(vec![vec![false]]),
                    f_now_hps: vec![vec![20]],
                    e_now_hps: vec![vec![30, 30]],
                },
            }),
        }),
        midnight_flare_pos: None,
        midnight_touchplane: None,
        midnight_hougeki: None,
        f_nowhps: Some(vec![Some(50)]),
        e_nowhps: Some(vec![Some(30), Some(30)]),
        midnight_f_nowhps: None,
        midnight_e_nowhps: None,
        battle_result: None,
    };

    let mut table = PortTable::default();
    let mut dedup = DedupCache::new();
    let ts = uuid::Timestamp::from_unix(uuid::NoContext, 1_700_000_100, 0);
    let env_uuid = Uuid::new_v7(ts);

    Battle::new_ret_option(ts, Uuid::new_v7(ts), battle, &mut table, &mut dedup, env_uuid, 0);

    assert_eq!(table.enemy_ship.len(), 2);
    // idx 0 (unknown master): failed closed -> masked
    assert_eq!(table.enemy_ship[0].karyoku, None);
    assert_eq!(table.enemy_ship[0].slot, None);
    // idx 1 (attacked friendly reinforcement SS): depth-charge attack -> no CutinStatusBox -> masked
    assert_eq!(table.enemy_ship[1].karyoku, None);
    assert_eq!(table.enemy_ship[1].slot, None);
}

#[cfg(schema_since = "0.7.0")]
#[test]
fn cutin_status_box_exhaustive_matrix_and_balloon_and_own_ship_roundtrip() {
    use kc_api_database::dedup::DedupCache;
    use kc_api_database::models::battle::Battle;
    use kc_api_database::models::ship::OwnShip;
    use kc_api_database::PortTable;
    use kc_api_interface::battle as ib;
    use kc_api_interface::mst_ship::{MstShip, MstShips};
    use kc_api_interface::mst_slot_item::{MstSlotItem, MstSlotItems};
    use kc_api_interface::ship::{Ship, Ships};
    use uuid::Uuid;

    {
        let mut mst_ships = MstShips::load();
        let make_ship = |id, stype| MstShip {
            id,
            sortno: None,
            sort_id: id,
            name: format!("MatrixShip-{id}"),
            yomi: String::new(),
            stype,
            ctype: 1,
            afterlv: None,
            aftershipid: None,
            taik: None,
            souk: None,
            houg: None,
            raig: None,
            tyku: None,
            luck: None,
            tais: None,
            soku: 10,
            leng: Some(1),
            slot_num: 4,
            maxeq: None,
            buildtime: None,
            broken: None,
            powup: None,
            backs: None,
            getmes: None,
            afterfuel: None,
            afterbull: None,
            fuel_max: None,
            bull_max: None,
            voicef: None,
        };
        mst_ships.mst_ships.insert(9801, make_ship(9801, 5)); // CA
        mst_ships.mst_ships.insert(9802, make_ship(9802, 5)); // CA
        mst_ships.mst_ships.insert(9803, make_ship(9803, 5)); // CA
        mst_ships.mst_ships.insert(9804, make_ship(9804, 5)); // CA
        mst_ships.mst_ships.insert(9805, make_ship(9805, 13)); // SS
        mst_ships.mst_ships.insert(9806, make_ship(9806, 2)); // DD
        mst_ships.restore();

        let mut mst_slots = MstSlotItems::load();
        let make_slot = |id, equip_type, icon_type| MstSlotItem {
            id,
            sortno: id,
            name: format!("Slot-{id}"),
            r#type: vec![0, 0, equip_type, icon_type, 0],
            taik: 0,
            souk: 0,
            houg: 5,
            raig: 0,
            soku: 0,
            baku: 0,
            tyku: 0,
            tais: 0,
            atap: 0,
            houm: 0,
            raim: 0,
            houk: 0,
            raik: 0,
            bakk: 0,
            taibaku: 0,
            geigeki: 0,
            saku: 0,
            sakb: 0,
            luck: 0,
            leng: 1,
            cost: None,
            distance: None,
            rare: 0,
            broken: vec![0, 0, 0, 0],
            usebull: "0".to_string(),
            version: None,
        };
        mst_slots.mst_slot_items.insert(9851, make_slot(9851, 2, 2)); // Medium gun
        mst_slots.mst_slot_items.insert(9852, make_slot(9852, 5, 5)); // Torpedo
        mst_slots.mst_slot_items.insert(1640, make_slot(1640, 54, 46)); // ENEMY_BALLOON
        mst_slots.restore();

        let mut ships = Ships::load();
        ships.ships.insert(
            77777,
            Ship {
                id: 77777,
                ship_id: Some(9806),
                lv: Some(99),
                exp: None,
                nowhp: Some(32),
                maxhp: Some(32),
                soku: Some(10),
                leng: Some(1),
                slot: Some(vec![]),
                onslot: Some(vec![]),
                slot_ex: None,
                fuel: Some(15),
                bull: Some(20),
                slotnum: Some(3),
                cond: Some(72),
                cond_state: Some(4), // Strong sparkle
                karyoku: Some(vec![60, 60]),
                raisou: Some(vec![80, 80]),
                taiku: Some(vec![60, 60]),
                soukou: Some(vec![50, 50]),
                kaihi: Some(vec![90, 90]),
                taisen: Some(vec![70, 70]),
                sakuteki: Some(vec![40, 40]),
                lucky: Some(vec![20, 60]),
                sally_area: None,
                sortie_tag_id: None,
                sp_effect_items: None,
                locked: Some(1),
            },
        );
        ships.restore();
    }

    // 6 enemies with 4 alive enemies carrying ENEMY_BALLOON (1640) -> capped at 3:
    // idx 0 (CA): Day Double (at_type=2) -> REVEALED
    // idx 1 (CA): Day Artillery Spotting CI (at_type=5) -> MASKED
    // idx 2 (CA): Night Double (sp=1) -> REVEALED
    // idx 3 (CA): Night CI (sp=3) -> MASKED
    // idx 4 (SS): Night normal (sp=0, submarine) -> MASKED
    // idx 5 (DD): Night normal with torpedo slot (sp=0, equip_type=5) -> MASKED
    let battle = ib::Battle {
        battle_order: None,
        timestamp: Some(1_700_000_200),
        midnight_timestamp: Some(1_700_000_210),
        cell_id: 3,
        deck_id: None,
        formation: Some(vec![1, 1, 2]),
        enemy_ship_id: Some(vec![9801, 9802, 9803, 9804, 9805, 9806]),
        e_lv: Some(vec![1; 6]),
        e_params: Some(vec![vec![50, 40, 30, 60]; 6]),
        f_params: None,
        e_slot: Some(vec![
            vec![9851, 1640],
            vec![9851, 1640],
            vec![9851, 1640],
            vec![9851, 1640],
            vec![9852],
            vec![9852],
        ]),
        e_hp_max: Some(vec![Some(80); 6]),
        e_combined_flag: Some(0),
        f_total_damages: None,
        e_total_damages: None,
        friend_total_damages: None,
        midnight_f_total_damages: None,
        midnight_e_total_damages: None,
        reconnaissance: None,
        escape_idx: None,
        smoke_type: None,
        combat_ration: None,
        balloon_flag: Some(1),
        air_base_assault: None,
        carrier_base_assault: None,
        air_base_air_attacks: None,
        opening_air_attack: None,
        support_attack: None,
        night_support_attack: None,
        opening_taisen: None,
        opening_raigeki: None,
        hougeki: Some(vec![Some(ib::Hougeki {
            at_list: vec![0, 1],
            at_type: vec![2, 5],
            df_list: vec![vec![0, 0], vec![0]],
            cl_list: vec![vec![1, 1], vec![2]],
            damage: vec![vec![10.0, 12.0], vec![45.0]],
            at_eflag: vec![1, 1],
            si_list: vec![vec![Some(9851), Some(9851)], vec![Some(9851)]],
            protect_flag: vec![vec![false, false], vec![false]],
            f_now_hps: vec![vec![50], vec![50]],
            e_now_hps: vec![vec![80; 6], vec![80; 6]],
        })]),
        closing_raigeki: None,
        friendly_force_attack: None,
        midnight_flare_pos: None,
        midnight_touchplane: None,
        midnight_hougeki: Some(ib::MidnightHougeki {
            at_list: Some(vec![2, 3, 4, 5]),
            df_list: Some(vec![vec![0, 0], vec![0], vec![0], vec![0]]),
            cl_list: Some(vec![vec![1, 1], vec![2], vec![1], vec![1]]),
            damage: Some(vec![vec![15.0, 16.0], vec![55.0], vec![12.0], vec![20.0]]),
            at_eflag: Some(vec![1, 1, 1, 1]),
            si_list: Some(vec![
                vec![Some(9851), Some(9851)],
                vec![Some(9852), Some(9852)],
                vec![Some(9852)],
                vec![Some(9852)],
            ]),
            sp_list: Some(vec![1, 3, 0, 0]),
            n_mother_list: Some(vec![0, 0, 0, 0]),
            protect_flag: Some(vec![vec![false, false], vec![false], vec![false], vec![false]]),
            f_now_hps: vec![vec![50]; 4],
            e_now_hps: vec![vec![80; 6]; 4],
        }),
        f_nowhps: Some(vec![Some(50)]),
        e_nowhps: Some(vec![Some(80); 6]),
        midnight_f_nowhps: None,
        midnight_e_nowhps: None,
        battle_result: None,
    };

    let mut table = PortTable::default();
    let mut dedup = DedupCache::new();
    let ts = uuid::Timestamp::from_unix(uuid::NoContext, 1_700_000_200, 0);
    let env_uuid = Uuid::new_v7(ts);

    Battle::new_ret_option(ts, Uuid::new_v7(ts), battle, &mut table, &mut dedup, env_uuid, 0);
    OwnShip::new_ret_option(ts, Uuid::new_v7(ts), 77777, &mut table, env_uuid, 0, false);

    // Enemy balloon count capped at LayerBalloon.LIMIT_NUM = 3
    assert_eq!(table.battle[0].balloon_flag, Some(1));
    assert_eq!(table.battle[0].e_balloon_count, Some(3));

    // Exhaustive CutinStatusBox matrix assertions:
    assert_eq!(table.enemy_ship.len(), 6);
    assert_eq!(table.enemy_ship[0].karyoku, Some(50)); // Day Double -> revealed
    assert_eq!(table.enemy_ship[1].karyoku, None);     // Day CI -> masked
    assert_eq!(table.enemy_ship[2].karyoku, Some(50)); // Night Double -> revealed
    assert_eq!(table.enemy_ship[3].karyoku, None);     // Night CI -> masked
    assert_eq!(table.enemy_ship[4].karyoku, None);     // Enemy SS -> masked
    assert_eq!(table.enemy_ship[5].karyoku, None);     // Torpedo normal -> masked

    // OwnShip runtime roundtrip preserves cond_state (raw cond omitted from struct/schema)
    assert_eq!(table.own_ship.len(), 1);
    assert_eq!(table.own_ship[0].cond_state, Some(4));

    // Night-only battle (`timestamp: None`, `sp_midnight`) on a balloon cell MUST NOT leak e_balloon_count,
    // and normal enemy shelling with unknown friendly deck (`deck_id: None`) MUST fail closed.
    let sp_midnight_balloon = ib::Battle {
        battle_order: None,
        timestamp: None,
        midnight_timestamp: Some(1_700_000_300),
        cell_id: 4,
        deck_id: None,
        formation: Some(vec![1, 1, 1]),
        enemy_ship_id: Some(vec![9801]),
        e_lv: Some(vec![1]),
        e_params: Some(vec![vec![50, 40, 30, 60]]),
        f_params: None,
        e_slot: Some(vec![vec![9851, 1640]]),
        e_hp_max: Some(vec![Some(80)]),
        e_combined_flag: Some(0),
        f_total_damages: None,
        e_total_damages: None,
        friend_total_damages: None,
        midnight_f_total_damages: None,
        midnight_e_total_damages: None,
        reconnaissance: None,
        escape_idx: None,
        smoke_type: None,
        combat_ration: None,
        balloon_flag: Some(1),
        air_base_assault: None,
        carrier_base_assault: None,
        air_base_air_attacks: None,
        opening_air_attack: None,
        support_attack: None,
        night_support_attack: None,
        opening_taisen: None,
        opening_raigeki: None,
        hougeki: None,
        closing_raigeki: None,
        friendly_force_attack: None,
        midnight_flare_pos: None,
        midnight_touchplane: None,
        midnight_hougeki: Some(ib::MidnightHougeki {
            at_list: Some(vec![0]),
            df_list: Some(vec![vec![0]]),
            cl_list: Some(vec![vec![1]]),
            damage: Some(vec![vec![20.0]]),
            at_eflag: Some(vec![1]),
            si_list: Some(vec![vec![Some(9851)]]),
            sp_list: Some(vec![0]),
            n_mother_list: Some(vec![0]),
            protect_flag: Some(vec![vec![false]]),
            f_now_hps: vec![vec![50]],
            e_now_hps: vec![vec![80]],
        }),
        f_nowhps: None,
        e_nowhps: None,
        midnight_f_nowhps: Some(vec![Some(50)]),
        midnight_e_nowhps: Some(vec![Some(80)]),
        battle_result: None,
    };
    Battle::new_ret_option(
        ts,
        Uuid::new_v7(ts),
        sp_midnight_balloon,
        &mut table,
        &mut dedup,
        env_uuid,
        1,
    );
    assert_eq!(table.battle[1].balloon_flag, Some(1));
    assert_eq!(table.battle[1].e_balloon_count, None); // night-only: no balloons flown
    assert_eq!(table.battle[1].engagement, None);      // night-only: PhaseFormation never runs
    assert_eq!(table.enemy_ship[6].lv, None);          // unknown friendly deck -> fail closed
    assert_eq!(table.enemy_ship[6].karyoku, None);     // unknown friendly deck -> fail closed

    table.encode().expect("matrix PortTable Avro encode must succeed");
}

#[cfg(schema_since = "0.7.0")]
#[test]
fn schema_v0_7_0_masks_friend_deck_and_fixes_airbase_and_destruction_cells() {
    use kc_api_database::dedup::DedupCache;
    use kc_api_database::models::battle::Battle;
    use kc_api_database::models::cell::Cells;
    use kc_api_database::PortTable;
    use kc_api_interface::air_base::{AirBase, AirBases, PlaneInfo};
    use kc_api_interface::battle as ib;
    use kc_api_interface::cells as ic;
    use kc_api_interface::mst_ship::{MstShip, MstShips};
    use kc_api_interface::mst_slot_item::{MstSlotItem, MstSlotItems};
    use kc_api_interface::slot_item::{SlotItem, SlotItems};
    use std::collections::HashMap;
    use uuid::Uuid;

    let make_mst_ship = |id: i32, stype: i32, soku: i32| MstShip {
        id,
        sortno: Some(id),
        sort_id: id,
        name: format!("ship_{id}"),
        yomi: String::new(),
        stype,
        ctype: 1,
        afterlv: None,
        aftershipid: None,
        taik: None,
        souk: None,
        houg: None,
        raig: None,
        tyku: None,
        luck: None,
        soku,
        leng: Some(1),
        slot_num: 4,
        maxeq: None,
        buildtime: None,
        broken: None,
        powup: None,
        backs: None,
        getmes: None,
        afterfuel: None,
        afterbull: None,
        fuel_max: None,
        bull_max: None,
        voicef: None,
        tais: None,
    };
    let make_mst_slot = |id: i32, equip_type_sp: i32, icon_type: i32| MstSlotItem {
        id,
        sortno: id,
        name: format!("slot_{id}"),
        r#type: vec![1, 1, equip_type_sp, icon_type, 0],
        taik: 0,
        souk: 0,
        houg: 10,
        raig: 0,
        soku: 0,
        baku: 0,
        tyku: 0,
        tais: 0,
        atap: 0,
        houm: 0,
        raim: 0,
        houk: 0,
        raik: 0,
        bakk: 0,
        saku: 0,
        sakb: 0,
        luck: 0,
        leng: 1,
        rare: 1,
        taibaku: 0,
        geigeki: 0,
        broken: vec![0, 0, 0, 0],
        usebull: String::new(),
        version: None,
        cost: None,
        distance: None,
    };

    let mut ships_map = MstShips::load();
    ships_map.mst_ships.insert(9901, make_mst_ship(9901, 2, 10));  // Friend DD
    ships_map.mst_ships.insert(9902, make_mst_ship(9902, 2, 10));  // Enemy DD
    ships_map.mst_ships.insert(9903, make_mst_ship(9903, 10, 0));  // Enemy Installation (soku=0)
    ships_map.restore();

    let mut slots_map = MstSlotItems::load();
    slots_map.mst_slot_items.insert(9951, make_mst_slot(9951, 1, 1));   // Main Gun (icon=1)
    slots_map.mst_slot_items.insert(9952, make_mst_slot(9952, 5, 5));   // Torpedo (icon=5)
    slots_map.mst_slot_items.insert(126, make_mst_slot(126, 37, 31));   // WG42 rocket
    slots_map.restore();

    // Friend 0: sp=1 gun double -> REVEALED (lv, params, icon_type=[1])
    // Friend 1: sp=1 torpedo double (_doubleR skips cutin) -> MASKED
    // Friend 2: sp=0 normal shelling vs installation carrying WG42 (PhaseAttackRocket) -> MASKED
    // Friend 3: never attacks -> MASKED
    let battle = ib::Battle {
        battle_order: None,
        timestamp: None,
        midnight_timestamp: Some(1_700_000_500),
        cell_id: 5,
        deck_id: Some(1),
        formation: Some(vec![1, 1, -1]),
        enemy_ship_id: Some(vec![9902, 9903]),
        e_lv: Some(vec![1, 1]),
        e_params: Some(vec![vec![50, 40, 30, 60], vec![90, 0, 70, 120]]),
        f_params: None,
        e_slot: Some(vec![vec![9951, -1], vec![9951, -1]]),
        e_hp_max: Some(vec![Some(80), Some(500)]),
        e_combined_flag: Some(0),
        f_total_damages: None,
        e_total_damages: None,
        friend_total_damages: None,
        midnight_f_total_damages: None,
        midnight_e_total_damages: None,
        reconnaissance: None,
        escape_idx: None,
        smoke_type: None,
        combat_ration: None,
        balloon_flag: Some(0),
        air_base_assault: None,
        carrier_base_assault: None,
        air_base_air_attacks: None,
        opening_air_attack: None,
        support_attack: None,
        night_support_attack: None,
        opening_taisen: None,
        opening_raigeki: None,
        hougeki: None,
        closing_raigeki: None,
        friendly_force_attack: Some(ib::FriendlyForceAttack {
            fleet_info: ib::FriendlyForceInfo {
                ship_id: vec![9901, 9901, 9901, 9901],
                ship_lv: vec![99, 98, 97, 96],
                now_hps: vec![30, 30, 30, 30],
                max_hps: vec![30, 30, 30, 30],
                slot: vec![
                    vec![9951, -1],
                    vec![9952, 9952],
                    vec![9951, 126],
                    vec![9951, -1],
                ],
                slot_ex: vec![9951, 9951, 9951, 9951],
                params: vec![
                    vec![60, 80, 50, 45],
                    vec![61, 81, 51, 46],
                    vec![62, 82, 52, 47],
                    vec![63, 83, 53, 48],
                ],
            },
            support_hourai: Some(ib::FriendlySupportHourai {
                flare_pos: vec![-1, -1],
                hougeki: ib::MidnightHougeki {
                    at_list: Some(vec![0, 1, 2]),
                    df_list: Some(vec![vec![0, 0], vec![0, 0], vec![1]]),
                    cl_list: Some(vec![vec![1, 1], vec![1, 1], vec![1]]),
                    damage: Some(vec![vec![20.0, 20.0], vec![20.0, 20.0], vec![20.0]]),
                    at_eflag: Some(vec![0, 0, 0]),
                    si_list: Some(vec![
                        vec![Some(9951), Some(9951)],
                        vec![Some(9952), Some(9952)],
                        vec![Some(9951)],
                    ]),
                    sp_list: Some(vec![1, 1, 0]),
                    n_mother_list: Some(vec![0, 0, 0]),
                    protect_flag: Some(vec![vec![false, false], vec![false, false], vec![false]]),
                    f_now_hps: vec![vec![30; 4]; 3],
                    e_now_hps: vec![vec![80, 500]; 3],
                },
            }),
        }),
        midnight_flare_pos: None,
        midnight_touchplane: None,
        midnight_hougeki: None,
        f_nowhps: None,
        e_nowhps: None,
        midnight_f_nowhps: Some(vec![Some(50)]),
        midnight_e_nowhps: Some(vec![Some(80), Some(500)]),
        battle_result: None,
    };

    let mut table = PortTable::default();
    let mut dedup = DedupCache::new();
    let ts = uuid::Timestamp::from_unix(uuid::NoContext, 1_700_000_500, 0);
    let env_uuid = Uuid::new_v7(ts);

    Battle::new_ret_option(ts, Uuid::new_v7(ts), battle, &mut table, &mut dedup, env_uuid, 0);

    assert_eq!(table.friend_ship.len(), 4);
    assert_eq!(table.friend_ship[0].lv, Some(99));
    assert_eq!(table.friend_ship[0].karyoku, Some(60));
    assert!(table.friend_ship[0].slot.is_some());
    assert_eq!(table.friend_slotitem.len(), 1);
    assert_eq!(table.friend_slotitem[0].icon_type, 1);

    for idx in [1, 2, 3] {
        assert_eq!(table.friend_ship[idx].lv, None, "friend[{idx}] lv must be masked");
        assert_eq!(table.friend_ship[idx].karyoku, None, "friend[{idx}] karyoku must be masked");
        assert_eq!(table.friend_ship[idx].slot, None, "friend[{idx}] slot must be masked");
    }

    // AirBase composite key ((maparea_id << 16) | rid) + partial squadron slots + non-battle cell DestructionBattle
    let mut slot_items = SlotItems::load();
    slot_items.slot_items.insert(
        88801,
        SlotItem {
            id: 88801,
            slotitem_id: 9951,
            locked: 1,
            level: 0,
            alv: Some(7),
        },
    );
    slot_items.restore();

    let mut air_bases = AirBases::load();
    let maparea_id = 6_i64;
    let base_no = 1_i64;
    let composite_key = ((maparea_id << 16) | base_no).to_string();
    air_bases.bases.insert(
        composite_key,
        AirBase {
            area_id: maparea_id,
            rid: base_no,
            name: "Base 1".to_string(),
            distance: 5,
            action_kind: 1,
            plane_info: vec![
                PlaneInfo {
                    squadron_id: 1,
                    state: 1,
                    slotid: 88801,
                    count: Some(18),
                    max_count: Some(18),
                    cond: Some(1),
                },
                PlaneInfo {
                    squadron_id: 2,
                    state: 0,
                    slotid: 0, // empty slot must NOT drop plane_info for slot 1!
                    count: None,
                    max_count: None,
                    cond: None,
                },
            ],
        },
    );
    air_bases.restore();

    let mut cells_map = HashMap::new();
    let mut map_sq = HashMap::new();
    map_sq.insert("1".to_string(), vec![9951]);
    cells_map.insert(
        2_i64,
        ic::Cell {
            timestamp: Some(1_700_000_500),
            rashin_id: 0,
            no: 2,
            color_no: 2,
            event_id: 2,
            event_kind: 0,
            next: 1,
            e_deck_info: None,
            limit_state: 0,
            itemget: None,
            m1: None,
            happening: None,
            destruction_battle: Some(ic::DestructionBattle {
                formation: vec![1, 1, 1],
                ship_ke: vec![9902],
                ship_lv: vec![1],
                e_nowhps: vec![80],
                e_maxhps: vec![80],
                e_slot: vec![vec![9951]],
                f_nowhps: vec![200],
                f_maxhps: vec![200],
                air_base_attack: ic::AirBaseAttack {
                    stage_flag: vec![1, 0, 1],
                    plane_from: vec![None, None],
                    map_squadron_plane: Some(map_sq),
                    air_superiority: Some(1),
                    f_damage: ib::AirDamage {
                        plane_from: None,
                        touch_plane: None,
                        loss_plane1: 0,
                        loss_plane2: 0,
                        total_plane1: 18,
                        total_plane2: 18,
                        damages: Some(vec![0.0]),
                        cl: Some(vec![0]),
                        sp: None,
                        rai_flag: Some(vec![Some(0)]),
                        bak_flag: Some(vec![Some(0)]),
                        protect_flag: Some(vec![false]),
                        now_hps: vec![200],
                    },
                    e_damage: ib::AirDamage {
                        plane_from: None,
                        touch_plane: None,
                        loss_plane1: 5,
                        loss_plane2: 0,
                        total_plane1: 10,
                        total_plane2: 5,
                        damages: Some(vec![0.0]),
                        cl: Some(vec![0]),
                        sp: None,
                        rai_flag: Some(vec![Some(0)]),
                        bak_flag: Some(vec![Some(0)]),
                        protect_flag: Some(vec![false]),
                        now_hps: vec![80],
                    },
                    f_sprite_fly_count: Some(1),
                    e_sprite_fly_count: Some(1),
                    f_sprite_crash_count: Some(0),
                    e_sprite_crash_count: Some(0),
                    f_sprite_damage_count: Some(0),
                    e_sprite_damage_count: Some(0),
                    f_sprite_non_normal_count: Some(0),
                    e_sprite_non_normal_count: Some(0),
                },
                lost_kind: 4,
                f_total_damages: None,
                e_total_damages: None,
            }),
        },
    );

    let cells = ic::Cells {
        maparea_id,
        mapinfo_no: 5,
        bosscell_no: 13,
        bosscomp: 1,
        cells: cells_map,
        cell_index: vec![2],
        event_map: None,
        battles: HashMap::new(), // non-battle cell raid!
        deck_id: Some(1),
        cell_labels: Some(HashMap::new()),
        cell_data: Vec::new(),
    };

    let mut cell_table = PortTable::default();
    let mut cell_dedup = DedupCache::new();
    Cells::new_ret_option(ts, Uuid::new_v7(ts), cells, &mut cell_table, &mut cell_dedup, env_uuid);

    assert_eq!(cell_table.cells.len(), 1);
    assert!(
        cell_table.cells[0].airbase_id.is_some(),
        "Cells.airbase_id must resolve composite ((maparea_id << 16) | base_no) key"
    );
    assert_eq!(cell_table.airbase.len(), 1);
    assert!(
        cell_table.airbase[0].plane_info.is_some(),
        "AirBase with an empty squadron slot must preserve populated plane_info"
    );
    assert_eq!(cell_table.plane_info.len(), 1);
    assert!(
        cell_table.cells[0].destruction_battles.is_some(),
        "DestructionBattle on a non-battle cell must NOT be dropped"
    );
    assert_eq!(cell_table.destruction_battle.len(), 1);
    cell_table
        .encode()
        .expect("friend/airbase/destruction PortTable Avro encode must succeed");
}

#[cfg(schema_since = "0.7.0")]
#[test]
fn live_ipc_screen_only_masking_aligns_with_v0_7_0_rules() {
    use kc_api_database::models::deck::{
        mask_battle_for_screen_only_ipc, mask_cell_for_screen_only_ipc,
    };
    use kc_api_interface::battle as ib;
    use kc_api_interface::cells as ic;
    use kc_api_interface::mst_ship::{MstShip, MstShips};
    use kc_api_interface::mst_slot_item::{MstSlotItem, MstSlotItems};

    let make_mst_ship = |id: i32, stype: i32| MstShip {
        id,
        sortno: Some(id),
        sort_id: id,
        name: format!("ship_{id}"),
        yomi: String::new(),
        stype,
        ctype: 1,
        afterlv: None,
        aftershipid: None,
        taik: None,
        souk: None,
        houg: None,
        raig: None,
        tyku: None,
        luck: None,
        soku: 10,
        leng: Some(1),
        slot_num: 4,
        maxeq: None,
        buildtime: None,
        broken: None,
        powup: None,
        backs: None,
        getmes: None,
        afterfuel: None,
        afterbull: None,
        fuel_max: None,
        bull_max: None,
        voicef: None,
        tais: None,
    };
    let make_mst_slot = |id: i32, equip_type_sp: i32, icon_type: i32| MstSlotItem {
        id,
        sortno: id,
        name: format!("slot_{id}"),
        r#type: vec![1, 1, equip_type_sp, icon_type, 0],
        taik: 0,
        souk: 0,
        houg: 10,
        raig: 0,
        soku: 0,
        baku: 0,
        tyku: 0,
        tais: 0,
        atap: 0,
        houm: 0,
        raim: 0,
        houk: 0,
        raik: 0,
        bakk: 0,
        saku: 0,
        sakb: 0,
        luck: 0,
        leng: 1,
        rare: 1,
        taibaku: 0,
        geigeki: 0,
        broken: vec![0, 0, 0, 0],
        usebull: String::new(),
        version: None,
        cost: None,
        distance: None,
    };

    let mut ships_map = MstShips::load();
    ships_map.mst_ships.insert(9701, make_mst_ship(9701, 2)); // DD
    ships_map.restore();

    let mut slots_map = MstSlotItems::load();
    slots_map.mst_slot_items.insert(1, make_mst_slot(1, 1, 1));        // canonical icon_type=1
    slots_map.mst_slot_items.insert(9751, make_mst_slot(9751, 1, 1));  // enemy gun icon_type=1
    slots_map.restore();

    let mut battle = ib::Battle {
        battle_order: None,
        timestamp: Some(1_700_000_600),
        midnight_timestamp: None,
        cell_id: 1,
        deck_id: Some(1),
        formation: Some(vec![1, 1, 1]),
        enemy_ship_id: Some(vec![9701, 9701]),
        e_lv: Some(vec![50, 60]),
        e_params: Some(vec![vec![40, 30, 20, 10], vec![99, 88, 77, 66]]),
        f_params: None,
        e_slot: Some(vec![vec![9751, -1], vec![9751, 1640]]),
        e_hp_max: Some(vec![Some(40), Some(50)]),
        e_combined_flag: Some(0),
        f_total_damages: None,
        e_total_damages: None,
        friend_total_damages: None,
        midnight_f_total_damages: None,
        midnight_e_total_damages: None,
        reconnaissance: Some(vec![1, 4]),
        escape_idx: None,
        smoke_type: Some(0),
        combat_ration: None,
        balloon_flag: Some(1),
        air_base_assault: None,
        carrier_base_assault: None,
        air_base_air_attacks: Some(ib::AirBaseAirAttacks {
            attacks: vec![ib::AirBaseAirAttack {
                air_superiority: Some(2),
                stage_flag: vec![1, 0, 1],
                squadron_plane: Some(vec![Some(1)]),
                squadron_count: Some(vec![Some(18)]),
                f_damage: ib::AirDamage {
                    plane_from: None,
                    touch_plane: None,
                    total_plane1: 18,
                    loss_plane1: 3,
                    total_plane2: 15,
                    loss_plane2: 2,
                    damages: Some(vec![0.0]),
                    cl: Some(vec![0]),
                    sp: None,
                    rai_flag: None,
                    bak_flag: None,
                    protect_flag: None,
                    now_hps: vec![40],
                },
                e_damage: ib::AirDamage {
                    plane_from: None,
                    touch_plane: None,
                    total_plane1: 10,
                    loss_plane1: 4,
                    total_plane2: 6,
                    loss_plane2: 1,
                    damages: Some(vec![0.0]),
                    cl: Some(vec![0]),
                    sp: None,
                    rai_flag: None,
                    bak_flag: None,
                    protect_flag: None,
                    now_hps: vec![40],
                },
                base_id: 1,
                f_sprite_fly_count: Some(4),
                e_sprite_fly_count: Some(2),
                f_sprite_crash_count: Some(1),
                e_sprite_crash_count: Some(1),
                f_sprite_damage_count: Some(0),
                e_sprite_damage_count: Some(0),
                f_sprite_non_normal_count: Some(1),
                e_sprite_non_normal_count: Some(1),
            }],
        }),
        opening_air_attack: Some(vec![Some(ib::OpeningAirAttack {
            air_superiority: Some(3), // Air Denial -> non-visible, must mask to None
            air_fire: None,
            f_damage: ib::AirDamage {
                plane_from: None,
                touch_plane: None,
                total_plane1: 20,
                loss_plane1: 5,
                total_plane2: 15,
                loss_plane2: 2,
                damages: Some(vec![0.0]),
                cl: Some(vec![0]),
                sp: None,
                rai_flag: None,
                bak_flag: None,
                protect_flag: None,
                now_hps: vec![40],
            },
            e_damage: ib::AirDamage {
                plane_from: None,
                touch_plane: None,
                total_plane1: 20,
                loss_plane1: 2,
                total_plane2: 18,
                loss_plane2: 1,
                damages: Some(vec![0.0]),
                cl: Some(vec![0]),
                sp: None,
                rai_flag: None,
                bak_flag: None,
                protect_flag: None,
                now_hps: vec![40],
            },
            f_sprite_fly_count: Some(4),
            e_sprite_fly_count: Some(4),
            f_sprite_crash_count: Some(1),
            e_sprite_crash_count: Some(0),
            f_sprite_damage_count: Some(0),
            e_sprite_damage_count: Some(0),
            f_sprite_non_normal_count: Some(1),
            e_sprite_non_normal_count: Some(0),
            f_sprite_crash_count_stage1: None,
            f_sprite_crash_count_stage2: None,
            e_sprite_crash_count_stage1: None,
            e_sprite_crash_count_stage2: None,
            f_sprite_damage_count_stage1: None,
            f_sprite_damage_count_stage2: None,
            e_sprite_damage_count_stage1: None,
            e_sprite_damage_count_stage2: None,
        })]),
        support_attack: None,
        night_support_attack: None,
        opening_taisen: None,
        opening_raigeki: None,
        hougeki: Some(vec![Some(ib::Hougeki {
            at_list: vec![0],
            at_type: vec![2], // Enemy 0 day double -> revealed; Enemy 1 never attacks -> masked
            df_list: vec![vec![0, 0]],
            cl_list: vec![vec![1, 1]],
            damage: vec![vec![20.0, 20.0]],
            at_eflag: vec![1],
            si_list: vec![vec![Some(9751), Some(9751)]],
            protect_flag: vec![vec![false, false]],
            f_now_hps: vec![vec![40]],
            e_now_hps: vec![vec![40, 50]],
        })]),
        closing_raigeki: None,
        friendly_force_attack: Some(ib::FriendlyForceAttack {
            fleet_info: ib::FriendlyForceInfo {
                ship_id: vec![9701, 9701],
                ship_lv: vec![99, 80],
                now_hps: vec![30, 30],
                max_hps: vec![30, 30],
                slot: vec![vec![9751, -1], vec![9751, -1]],
                slot_ex: vec![9751, 9751],
                params: vec![vec![60, 70, 50, 40], vec![55, 65, 45, 35]],
            },
            support_hourai: Some(ib::FriendlySupportHourai {
                flare_pos: vec![-1, -1],
                hougeki: ib::MidnightHougeki {
                    at_list: Some(vec![0]),
                    df_list: Some(vec![vec![0, 0]]),
                    cl_list: Some(vec![vec![1, 1]]),
                    damage: Some(vec![vec![20.0, 20.0]]),
                    at_eflag: Some(vec![0]),
                    si_list: Some(vec![vec![Some(9751), Some(9751)]]),
                    sp_list: Some(vec![1]), // Friend 0 gun double -> revealed; Friend 1 masked
                    n_mother_list: Some(vec![0]),
                    protect_flag: Some(vec![vec![false, false]]),
                    f_now_hps: vec![vec![30, 30]],
                    e_now_hps: vec![vec![40, 50]],
                },
            }),
        }),
        midnight_flare_pos: None,
        midnight_touchplane: None,
        midnight_hougeki: None,
        f_nowhps: Some(vec![Some(40)]),
        e_nowhps: Some(vec![Some(40), Some(50)]),
        midnight_f_nowhps: None,
        midnight_e_nowhps: None,
        battle_result: None,
    };

    mask_battle_for_screen_only_ipc(&mut battle);

    // Enemy 0 revealed (slot canonicalized to icon_type representative 1, NOT raw 9751), Enemy 1 masked
    assert_eq!(battle.e_lv, Some(vec![50, -1]));
    assert_eq!(battle.e_params, Some(vec![vec![40, 30, 20, 10], vec![-1, -1, -1, -1]]));
    assert_eq!(battle.e_slot, Some(vec![vec![1, -1], vec![-1, -1]]));
    // Enemy balloon 1640 on alive enemy on day balloon cell kept balloon_flag == Some(1)
    assert_eq!(battle.balloon_flag, Some(1));

    // Friend 0 revealed (slot canonicalized to 1), Friend 1 masked, slot_ex always masked
    let fi = &battle.friendly_force_attack.as_ref().unwrap().fleet_info;
    assert_eq!(fi.ship_lv, vec![99, -1]);
    assert_eq!(fi.params, vec![vec![60, 70, 50, 40], vec![-1, -1, -1, -1]]);
    assert_eq!(fi.slot, vec![vec![1, -1], vec![-1, -1]]);
    assert_eq!(fi.slot_ex, vec![-1, -1]);

    // Enemy search masked, air_superiority masked on Air Denial (3) & LBAS, raw loss_plane zeroed
    assert_eq!(battle.reconnaissance, Some(vec![1, -1]));
    let air = battle.opening_air_attack.as_ref().unwrap()[0].as_ref().unwrap();
    assert_eq!(air.air_superiority, None);
    assert_eq!(air.f_damage.loss_plane1, 0);
    assert_eq!(air.e_damage.total_plane1, 0);
    let lbas = &battle.air_base_air_attacks.as_ref().unwrap().attacks[0];
    assert_eq!(lbas.air_superiority, None);
    assert_eq!(lbas.f_damage.loss_plane1, 0);

    // DestructionBattle on Cell always masks ship_lv & e_slot and non-visible seiku
    let mut cell = ic::Cell {
        timestamp: Some(1_700_000_600),
        rashin_id: 0,
        no: 2,
        color_no: 2,
        event_id: 2,
        event_kind: 0,
        next: 1,
        e_deck_info: None,
        limit_state: 0,
        itemget: None,
        m1: None,
        happening: None,
        destruction_battle: Some(ic::DestructionBattle {
            formation: vec![1, 1, 1],
            ship_ke: vec![9701],
            ship_lv: vec![88],
            e_nowhps: vec![50],
            e_maxhps: vec![50],
            e_slot: vec![vec![9751]],
            f_nowhps: vec![200],
            f_maxhps: vec![200],
            air_base_attack: ic::AirBaseAttack {
                air_superiority: Some(0), // Parity -> non-visible, mask to None
                plane_from: vec![None, None],
                stage_flag: vec![1, 0, 1],
                map_squadron_plane: None,
                f_damage: ib::AirDamage {
                    plane_from: None,
                    touch_plane: None,
                    total_plane1: 18,
                    loss_plane1: 4,
                    total_plane2: 14,
                    loss_plane2: 0,
                    damages: Some(vec![0.0]),
                    cl: Some(vec![0]),
                    sp: None,
                    rai_flag: None,
                    bak_flag: None,
                    protect_flag: None,
                    now_hps: vec![200],
                },
                e_damage: ib::AirDamage {
                    plane_from: None,
                    touch_plane: None,
                    total_plane1: 10,
                    loss_plane1: 5,
                    total_plane2: 5,
                    loss_plane2: 0,
                    damages: Some(vec![0.0]),
                    cl: Some(vec![0]),
                    sp: None,
                    rai_flag: None,
                    bak_flag: None,
                    protect_flag: None,
                    now_hps: vec![50],
                },
                f_sprite_fly_count: Some(1),
                e_sprite_fly_count: Some(1),
                f_sprite_crash_count: Some(0),
                e_sprite_crash_count: Some(0),
                f_sprite_damage_count: Some(0),
                e_sprite_damage_count: Some(0),
                f_sprite_non_normal_count: Some(0),
                e_sprite_non_normal_count: Some(0),
            },
            lost_kind: 4,
            f_total_damages: None,
            e_total_damages: None,
        }),
    };
    mask_cell_for_screen_only_ipc(&mut cell);
    let db = cell.destruction_battle.as_ref().unwrap();
    assert_eq!(db.ship_lv, vec![-1]);
    assert_eq!(db.e_slot, vec![vec![-1]]);
    assert_eq!(db.air_base_attack.air_superiority, None);
    assert_eq!(db.air_base_attack.f_damage.loss_plane1, 0);
}
