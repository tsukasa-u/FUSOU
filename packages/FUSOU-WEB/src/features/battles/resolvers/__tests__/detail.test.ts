import { describe, expect, it } from "vitest";
import { resolveBattleDetail, type BattleDetailTables } from "../detail";

function tables(overrides: Partial<BattleDetailTables> = {}): BattleDetailTables {
  return {
    battle: [
      { env_uuid: "other-env", index: 0, cell_id: 901 },
      {
        env_uuid: "target-env",
        index: 0,
        cell_id: 101,
        battle_result: "result-target",
        hougeki: "list-target",
      },
    ],
    cells: [{ env_uuid: "target-env", battle_index: [0], cell_index: [101], maparea_id: 5, mapinfo_no: 4 }],
    battleResult: [{ env_uuid: "target-env", uuid: "result-target", index: 0, drop_ship_id: 7 }],
    ownDeck: [],
    ownShip: [],
    ownSlotItem: [],
    enemyDeck: [],
    enemyShip: [],
    enemySlotItem: [],
    midnightHougekiLists: [],
    midnightHougekis: [],
    openingTaisenLists: [],
    openingTaisens: [],
    hougekiLists: [{ env_uuid: "target-env", uuid: "list-target", index: 0, hougeki: "detail-target" }],
    hougekis: [{ env_uuid: "target-env", uuid: "detail-target", index: 0, attack: true }],
    openingAirattackLists: [],
    openingAirattacks: [],
    openingRaigeki: [],
    closingRaigeki: [],
    airbaseAssault: [],
    airbaseAirattackLists: [],
    airbaseAirattacks: [],
    carrierbaseAssault: [],
    supportHourai: [],
    supportAirattack: [],
    nightSupportHourai: [],
    nightSupportAirattack: [],
    friendlySupportHouraiLists: [],
    friendlySupportHourai: [],
    destructionBattle: [],
    ...overrides,
  };
}

describe("resolveBattleDetail", () => {
  it("keeps the requested env boundary and follows UUID list/detail links", () => {
    const result = resolveBattleDetail({
      periodTag: "2026-08-11",
      envUuid: "target-env",
      battleIndex: 0,
      tables: tables(),
    });

    expect(result?.payload.battle).toMatchObject({ env_uuid: "target-env", cell_id: 101 });
    expect(result?.payload.linked?.["battle_result"]).toEqual([
      { env_uuid: "target-env", uuid: "result-target", index: 0, drop_ship_id: 7 },
    ]);
    expect(result?.payload.linked?.["hougeki"]).toEqual([
      { env_uuid: "target-env", uuid: "detail-target", index: 0, attack: true },
    ]);
    expect(result?.payload.battle_indexes).toEqual([0]);
  });

  it("prefers an explicit UUID over an index fallback", () => {
    const result = resolveBattleDetail({
      periodTag: "2026-08-11",
      envUuid: "target-env",
      battleIndex: 0,
      tables: tables({
        battleResult: [
          { env_uuid: "target-env", uuid: "result-fallback", index: 0 },
          { env_uuid: "target-env", uuid: "result-target", index: 8 },
        ],
      }),
    });

    expect(result?.payload.linked?.["battle_result"]?.[0]).toMatchObject({
      uuid: "result-target",
      index: 8,
    });
  });

  it("does not complete a detail request from another env", () => {
    const result = resolveBattleDetail({
      periodTag: "2026-08-11",
      envUuid: "missing-env",
      battleIndex: 0,
      tables: tables(),
    });

    expect(result).toBeNull();
  });

  it("attaches a destruction battle only to its matching battle index", () => {
    const result = resolveBattleDetail({
      periodTag: "2026-08-11",
      envUuid: "target-env",
      battleIndex: 1,
      tables: tables({
        battle: [
          { env_uuid: "target-env", index: 0, cell_id: 101 },
          { env_uuid: "target-env", index: 1, cell_id: 102 },
        ],
        cells: [
          {
            env_uuid: "target-env",
            battle_index: [0, 1],
            cell_index: [101, 102],
            destruction_battles: "destruction-group",
          },
        ],
        destructionBattle: [
          {
            env_uuid: "target-env",
            uuid: "destruction-group",
            index: 0,
            cell_no: 101,
          },
          {
            env_uuid: "target-env",
            uuid: "destruction-group",
            index: 1,
            cell_no: 102,
          },
        ],
      }),
    });

    expect(result?.payload.battle?.["destruction_battle"]).toMatchObject({
      index: 1,
      cell_no: 102,
    });
  });

  it("preserves the cell traversal order when resolving battle indexes", () => {
    const result = resolveBattleDetail({
      periodTag: "2026-08-11",
      envUuid: "target-env",
      battleIndex: 2,
      tables: tables({
        battle: [
          { env_uuid: "target-env", index: 0, cell_id: 101 },
          { env_uuid: "target-env", index: 2, cell_id: 102 },
          { env_uuid: "target-env", index: 1, cell_id: 103 },
        ],
        cells: [
          {
            env_uuid: "target-env",
            battle_index: [2, 0, 1],
            cell_index: [102, 101, 103],
          },
        ],
      }),
    });

    expect(result?.payload.battle_indexes).toEqual([2, 0, 1]);
  });

  it("falls back to cell ids when stored battle indexes are source ids", () => {
    const result = resolveBattleDetail({
      periodTag: "2026-08-11",
      envUuid: "target-env",
      battleIndex: 1,
      tables: tables({
        battle: [
          { env_uuid: "target-env", index: 0, cell_id: 101 },
          { env_uuid: "target-env", index: 1, cell_id: 103 },
          { env_uuid: "target-env", index: 2, cell_id: 102 },
        ],
        cells: [
          {
            env_uuid: "target-env",
            battle_index: [18, 10, 17, 2, 6],
            cell_index: [102, 103, 101],
          },
        ],
      }),
    });

    expect(result?.payload.battle_indexes).toEqual([2, 1, 0]);
  });

  it("puts the final cell last for the local AVRO battle layout", () => {
    const result = resolveBattleDetail({
      periodTag: "2026-08-05",
      envUuid: "target-env",
      battleIndex: 0,
      tables: tables({
        battle: [
          { env_uuid: "target-env", index: 0, cell_id: 18 },
          { env_uuid: "target-env", index: 1, cell_id: 10 },
          { env_uuid: "target-env", index: 2, cell_id: 17 },
          { env_uuid: "target-env", index: 3, cell_id: 2 },
          { env_uuid: "target-env", index: 4, cell_id: 6 },
        ],
        cells: [
          {
            env_uuid: "target-env",
            battle_index: [18, 10, 17, 2, 6],
            cell_index: [2, 6, 17, 10, 18],
          },
        ],
      }),
    });

    expect(result?.payload.battle_indexes).toEqual([3, 4, 2, 1, 0]);
  });

  it("ignores non-battle cells when deriving order from cell ids", () => {
    const result = resolveBattleDetail({
      periodTag: "2026-08-05",
      envUuid: "target-env",
      battleIndex: 1,
      tables: tables({
        battle: [
          { env_uuid: "target-env", index: 0, cell_id: 101 },
          { env_uuid: "target-env", index: 1, cell_id: 103 },
          { env_uuid: "target-env", index: 2, cell_id: 102 },
        ],
        cells: [
          {
            env_uuid: "target-env",
            battle_index: [18, 10, 17, 2, 6],
            cell_index: [999, 102, 777, 103, 101],
          },
        ],
      }),
    });

    expect(result?.payload.battle_indexes).toEqual([2, 1, 0]);
  });

  it("does not expose unequipped slot items in the derived fleet", () => {
    const result = resolveBattleDetail({
      periodTag: "2026-08-11",
      envUuid: "target-env",
      battleIndex: 0,
      masterShips: [{ id: 1, name: "敵艦" }],
      masterSlotItems: [{ id: 42, name: "有効な装備", type: [0, 0, 0, 1] }],
      tables: tables({
        battle: [
          {
            env_uuid: "target-env",
            index: 0,
            cell_id: 101,
            e_deck_id: "enemy-deck",
          },
        ],
        cells: [
          {
            env_uuid: "target-env",
            battle_index: [0],
            cell_index: [101],
          },
        ],
        enemyDeck: [
          { env_uuid: "target-env", uuid: "enemy-deck", ship_ids: ["enemy-ships"] },
        ],
        enemyShip: [
          {
            env_uuid: "target-env",
            uuid: "enemy-ships",
            index: 0,
            mst_ship_id: 1,
            slot: "enemy-slots",
          },
        ],
        enemySlotItem: [
          { env_uuid: "target-env", uuid: "enemy-slots", index: 0, mst_slotitem_id: -1 },
          { env_uuid: "target-env", uuid: "enemy-slots", index: 1, mst_slotitem_id: 42 },
        ],
      }),
    });

    expect(result?.payload.derived?.enemy_fleet?.[0]?.["equipments"]).toEqual([
      expect.objectContaining({ name: "有効な装備", slotItemId: 42 }),
    ]);
  });

  it("normalizes non-positive map coordinates as missing", () => {
    const result = resolveBattleDetail({
      periodTag: "2026-08-11",
      envUuid: "target-env",
      battleIndex: 0,
      tables: tables({
        cells: [
          {
            env_uuid: "target-env",
            battle_index: [0],
            cell_index: [101],
            maparea_id: 0,
            mapinfo_no: 0,
          },
        ],
      }),
    });

    expect(result?.payload.battle).toMatchObject({
      maparea_id: null,
      mapinfo_no: null,
    });
  });

  it("preserves valid zero ship and equipment levels", () => {
    const result = resolveBattleDetail({
      periodTag: "2026-08-11",
      envUuid: "target-env",
      battleIndex: 0,
      tables: tables({
        battle: [
          {
            env_uuid: "target-env",
            index: 0,
            cell_id: 101,
            e_deck_id: "enemy-deck",
          },
        ],
        enemyDeck: [
          { env_uuid: "target-env", uuid: "enemy-deck", ship_ids: ["enemy-ships"] },
        ],
        enemyShip: [
          {
            env_uuid: "target-env",
            uuid: "enemy-ships",
            index: 0,
            mst_ship_id: 1,
            lv: 0,
            slot: "enemy-slots",
          },
        ],
        enemySlotItem: [
          {
            env_uuid: "target-env",
            uuid: "enemy-slots",
            index: 0,
            mst_slotitem_id: 42,
            level: 0,
          },
        ],
      }),
      masterShips: [{ id: 1, name: "敵艦" }],
      masterSlotItems: [{ id: 42, name: "装備", type: [0, 0, 0, 1] }],
    });

    expect(result?.payload.derived?.enemy_fleet?.[0]).toMatchObject({
      level: 0,
      equipments: [expect.objectContaining({ level: 0 })],
    });
  });

  it("resolves fleet with dummy hp slots matching both pre-0.6.0 (-1) and post-0.6.0 (null) schemas", () => {
    // pre-0.6.0 with -1
    const resultPre = resolveBattleDetail({
      periodTag: "2026-08-11",
      envUuid: "target-env",
      battleIndex: 0,
      tables: tables({
        battle: [
          {
            env_uuid: "target-env",
            index: 0,
            cell_id: 101,
            f_nowhps: [35, 40, -1, -1, -1, -1],
          },
        ],
        cells: [{ env_uuid: "target-env", battle_index: [0], cell_index: [101] }],
        ownDeck: [{ env_uuid: "target-env", uuid: "deck-1", ship_ids: ["fleet-group"] }],
        ownShip: [
          { env_uuid: "target-env", uuid: "fleet-group", index: 0, mst_ship_id: 1, nowhp: 35 },
          { env_uuid: "target-env", uuid: "fleet-group", index: 1, mst_ship_id: 2, nowhp: 40 },
        ],
      }),
      masterShips: [
        { id: 1, name: "Ship1" },
        { id: 2, name: "Ship2" },
      ],
    });

    // post-0.6.0 with null
    const resultPost = resolveBattleDetail({
      periodTag: "2026-08-11",
      envUuid: "target-env",
      battleIndex: 0,
      tables: tables({
        battle: [
          {
            env_uuid: "target-env",
            index: 0,
            cell_id: 101,
            f_nowhps: [35, 40, null, null, null, null],
          },
        ],
        cells: [{ env_uuid: "target-env", battle_index: [0], cell_index: [101] }],
        ownDeck: [{ env_uuid: "target-env", uuid: "deck-1", ship_ids: ["fleet-group"] }],
        ownShip: [
          { env_uuid: "target-env", uuid: "fleet-group", index: 0, mst_ship_id: 1, nowhp: 35 },
          { env_uuid: "target-env", uuid: "fleet-group", index: 1, mst_ship_id: 2, nowhp: 40 },
        ],
      }),
      masterShips: [
        { id: 1, name: "Ship1" },
        { id: 2, name: "Ship2" },
      ],
    });

    expect(resultPre?.payload.derived?.friendly_fleet).toHaveLength(2);
    expect(resultPost?.payload.derived?.friendly_fleet).toHaveLength(2);
    expect(resultPre?.payload.derived?.friendly_fleet?.[0]?.["name"]).toBe("Ship1");
    expect(resultPost?.payload.derived?.friendly_fleet?.[0]?.["name"]).toBe("Ship1");
  });

  it("preserves v0.7.0 screen-only enemy_slotitem icon_type rows without mst_slotitem_id", () => {
    const result = resolveBattleDetail({
      periodTag: "2026-12-20",
      envUuid: "target-env",
      battleIndex: 0,
      tables: tables({
        battle: [
          {
            env_uuid: "target-env",
            index: 0,
            cell_id: 101,
            e_deck_id: "enemy-deck",
          },
        ],
        enemyDeck: [
          { env_uuid: "target-env", uuid: "enemy-deck", ship_ids: ["enemy-ships"] },
        ],
        enemyShip: [
          {
            env_uuid: "target-env",
            uuid: "enemy-ships",
            index: 0,
            mst_ship_id: 1501,
            karyoku: 5,
            slot: "enemy-slots-v070",
          },
        ],
        enemySlotItem: [
          { env_uuid: "target-env", uuid: "enemy-slots-v070", index: 0, icon_type: 1 },
          { env_uuid: "target-env", uuid: "enemy-slots-v070", index: 1, icon_type: 5 },
        ],
      }),
      masterShips: [{ id: 1501, name: "駆逐イ級" }],
      masterSlotItems: [],
    });

    expect(result?.payload.derived?.enemy_fleet?.[0]).toMatchObject({
      name: "駆逐イ級",
      equipments: [
        { name: "装備種別:1", level: null, iconType: 1, slotItemId: null },
        { name: "装備種別:5", level: null, iconType: 5, slotItemId: null },
      ],
    });
  });

  it("resolves friend_deck / friend_ship / friend_slotitem (v0.7.0 icon_type & masked rows) into friendly_force_attack.fleet_info", () => {
    const result = resolveBattleDetail({
      periodTag: "2026-12-21",
      envUuid: "target-env",
      battleIndex: 0,
      tables: tables({
        battle: [
          {
            env_uuid: "target-env",
            index: 0,
            cell_id: 101,
            friend_deck_id: "friend-deck-1",
            friendly_force_attack: "fsh-list-1",
          },
        ],
        friendDeck: [
          { env_uuid: "target-env", uuid: "friend-deck-1", ship_ids: "friend-ships-1" },
        ],
        friendShip: [
          {
            env_uuid: "target-env",
            uuid: "friend-ships-1",
            index: 0,
            mst_ship_id: 541,
            lv: 99,
            nowhp: 50,
            maxhp: 50,
            karyoku: 75,
            raisou: 80,
            taiku: 60,
            soukou: 55,
            slot: "friend-slots-0",
          },
          {
            env_uuid: "target-env",
            uuid: "friend-ships-1",
            index: 1,
            mst_ship_id: 542,
            lv: null,
            nowhp: 30,
            maxhp: 30,
            karyoku: null,
            raisou: null,
            taiku: null,
            soukou: null,
            slot: null,
          },
        ],
        friendSlotItem: [
          { env_uuid: "target-env", uuid: "friend-slots-0", index: 0, icon_type: 1 },
          { env_uuid: "target-env", uuid: "friend-slots-0", index: 1, icon_type: 5 },
        ],
        friendlySupportHouraiLists: [
          {
            env_uuid: "target-env",
            uuid: "fsh-list-1",
            f_flare_pos: 1,
            e_flare_pos: -1,
            hourai_list: "fsh-rows-1",
          },
        ],
        friendlySupportHourai: [
          {
            env_uuid: "target-env",
            uuid: "fsh-rows-1",
            index: 0,
            at: 0,
            at_eflag: 0,
            df: [0],
            cl: [1],
            damage: [25],
            si: [1],
            f_now_hps: [50, 30],
            e_now_hps: [55],
          },
        ],
      }),
      masterShips: [
        { id: 541, name: "長門改二" },
        { id: 542, name: "雪風改" },
      ],
      masterSlotItems: [],
    });

    const ffa = result?.payload.battle?.["friendly_force_attack"] as Record<string, unknown>;
    expect(ffa).toBeTruthy();
    expect(ffa["fleet_info"]).toEqual({
      ship_id: [541, 542],
      ship_lv: [99, null],
      now_hps: [50, 30],
      max_hps: [50, 30],
      params: [
        [75, 80, 60, 55],
        [null, null, null, null],
      ],
      slot: [[{ icon_type: 1 }, { icon_type: 5 }], []],
    });
    expect((ffa["support_hourai"] as Record<string, unknown>)?.["flare_pos"]).toEqual([1, -1]);
    expect(result?.payload.refs?.mst_ship?.map((s) => s["id"])).toEqual([541, 542]);
  });
});