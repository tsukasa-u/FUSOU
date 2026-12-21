import { describe, expect, it } from "vitest";
import { getDamageState } from "../helpers";
import { renderCompactHpBadge, renderOutcomeBadges } from "../render-helpers";
import { nullableNumberArray, parseFiniteNumber } from "../payload-guards";
import { buildInitialHps, buildTimelineEvents } from "../timeline";

describe("timeline payload guards", () => {
  it("preserves valid zero while classifying missing and invalid numbers", () => {
    expect(parseFiniteNumber(0)).toEqual({ value: 0, status: "valid" });
    expect(parseFiniteNumber("0")).toEqual({ value: 0, status: "valid" });
    expect(parseFiniteNumber(null)).toEqual({
      value: null,
      status: "missing",
    });
    expect(parseFiniteNumber("not-a-number")).toEqual({
      value: null,
      status: "invalid",
    });
  });

  it("normalizes shelling numeric strings and ignores malformed rows", () => {
    const events = buildTimelineEvents({
      battle_order: [{ Hougeki: 0 }],
      hougeki: [
        {
          at: "0",
          at_eflag: 0,
          df: ["0"],
          damage: ["5"],
          cl: ["2"],
          f_now_hps: ["10"],
          e_now_hps: ["10"],
          si: ["42"],
        },
        "malformed",
      ],
    });

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "shelling",
      attackerIdx: 0,
      defenderIdx: 0,
      damage: 5,
      crit: true,
      slotItems: [42],
    });
  });

  it("keeps zero-damage events but skips events with missing damage", () => {
    const events = buildTimelineEvents({
      battle_order: [{ Hougeki: 0 }],
      hougeki: [
        {
          at: 0,
          at_eflag: 0,
          df: [0, 1],
          damage: [0, null],
          f_now_hps: [10, 10],
          e_now_hps: [10, 10],
        },
      ],
    });

    expect(events).toHaveLength(1);
    expect(events[0]?.damage).toBe(0);
  });

  it("keeps valid zero damage across air, raigeki, and support phases", () => {
    const airEvents = buildTimelineEvents({
      battle_order: [{ OpeningAirAttack: 0 }],
      opening_air_attack: {
        e_damages: [0, null],
        e_now_hps: [10, 10],
      },
    });
    const raigekiEvents = buildTimelineEvents({
      battle_order: [{ ClosingRaigeki: 0 }],
      closing_raigeki: {
        edam: [0, null],
        e_now_hps: [10, 10],
      },
    });
    const supportEvents = buildTimelineEvents({
      battle_order: [{ SupportAttack: 0 }],
      support_attack: {
        support_hourai: {
          damage: [0, null],
          now_hps: [10, 10],
          cl_list: [0, 0],
          ship_id: [0, 0],
        },
      },
    });

    expect(airEvents.filter((event) => event.type === "air")).toMatchObject([
      { defenderIdx: 0, damage: 0 },
    ]);
    expect(raigekiEvents).toMatchObject([
      { type: "raigeki", defenderIdx: 0, damage: 0 },
    ]);
    expect(supportEvents).toMatchObject([
      { type: "shelling", defenderIdx: 0, damage: 0 },
    ]);
    expect(supportEvents[0]).not.toHaveProperty("attackerMstShipId");
  });

  it("uses air attack flags to exclude zero-filled non-target slots", () => {
    const events = buildTimelineEvents({
      battle_order: [{ OpeningAirAttack: 0 }],
      opening_air_attack: {
        f_damages: [0, 10, 0],
        f_rai_flag: [0, 1, 0],
        f_bak_flag: [0, 0, 1],
        f_now_hps: [30, 30, 30],
        e_damages: [0, 0, 5],
        e_rai_flag: [0, 0, 0],
        e_bak_flag: [0, 1, 0],
        e_now_hps: [40, 40, 40],
      },
    });

    expect(events.filter((event) => event.type === "air")).toMatchObject([
      { attackerSide: "enemy", defenderIdx: 1, damage: 10 },
      { attackerSide: "enemy", defenderIdx: 2, damage: 0 },
      { attackerSide: "friend", defenderIdx: 1, damage: 0 },
      { attackerSide: "friend", defenderIdx: 2, damage: 5 },
    ]);
  });

  it("extracts array-format Friendly Force shelling rows", () => {
    const events = buildTimelineEvents({
      battle_order: [{ FriendlyForceAttack: 0 }],
      friendly_force_attack: {
        fleet_info: {
          ship_id: [42],
          now_hps: [10],
          max_hps: [10],
        },
        support_hourai: {
          hougeki: [
            {
              at: 0,
              at_eflag: 0,
              df: [0],
              damage: [5],
              f_now_hps: [10],
              e_now_hps: [5],
            },
          ],
        },
      },
    });

    expect(events).toMatchObject([
      {
        type: "shelling",
        actorRole: "friendly_force",
        attackerMstShipId: 42,
        defenderIdx: 0,
        damage: 5,
      },
    ]);
  });

  it("normalizes initial HP arrays without trusting their runtime type", () => {
    expect(
      buildInitialHps({ f_nowhps: ["10", "8"], e_nowhps: ["12", "9"] }),
    ).toEqual({ fInit: [10, 8], eInit: [12, 9] });
    expect(buildInitialHps({ f_nowhps: ["bad"], e_nowhps: null })).toEqual({
      fInit: [null],
      eInit: [],
    });
    expect(nullableNumberArray([100, 0, undefined, "50"])).toEqual([
      100,
      0,
      null,
      50,
    ]);
    expect(
      buildInitialHps({ f_nowhps: [0, 10], e_nowhps: [0, 20] }),
    ).toEqual({
      fInit: [0, 10],
      eInit: [0, 20],
    });
  });

  it("renders unknown HP and damage separately from valid zero", () => {
    expect(getDamageState(0, 100).label).toBe("大破");
    expect(getDamageState(null, 100).label).toBe("不明");
    expect(renderCompactHpBadge(0, 100)).toContain("0/100");
    expect(renderCompactHpBadge(null, 100)).toContain("?/100");
    expect(renderOutcomeBadges({
      damage: 0,
      crit: false,
      protect: false,
      sunk: false,
      afterState: "健在",
    })).toContain("MISS");
    expect(renderOutcomeBadges({
      damage: null,
      crit: false,
      protect: false,
      sunk: false,
      afterState: "不明",
    })).not.toContain("MISS");
  });

  it("extracts events from Avro DB night_support_hourai and night_support_airattack rows", () => {
    const houraiEvents = buildTimelineEvents({
      // 12 << 3 = 96 is BattleType::NightSupportAttack(()).phase_key()
      battle_order: [96],
      night_support_attack: {
        hourai: {
          f_damage: [0, 32, 0],
          f_cl: [0, 2, 0],
          f_now_hps: [40, 30, 50],
        },
        airatack: null,
      },
    });
    expect(houraiEvents).toMatchObject([
      { type: "shelling", actorRole: "support", defenderIdx: 0, damage: 0, crit: false },
      { type: "shelling", actorRole: "support", defenderIdx: 1, damage: 32, crit: true, sunk: true },
      { type: "shelling", actorRole: "support", defenderIdx: 2, damage: 0, crit: false },
    ]);

    const airEvents = buildTimelineEvents({
      battle_order: [{ NightSupportAttack: 0 }],
      night_support_attack: {
        hourai: null,
        airatack: {
          e_damages: [0, 48],
          e_cl: [0, 2],
          e_now_hps: [50, 40],
        },
      },
    });
    expect(airEvents.filter((ev) => ev.type === "air")).toMatchObject([
      { type: "air", actorRole: "support", defenderSide: "enemy", defenderIdx: 0, damage: 0 },
      { type: "air", actorRole: "support", defenderSide: "enemy", defenderIdx: 1, damage: 48 },
    ]);
  });

  it("decodes Avro integer battle_order (phase_key) and guards FriendlyForce enemy counter-attacks", () => {
    // Combined fleet order: Hougeki(0)=64, ClosingRaigeki=72, Hougeki(1)=65, FriendlyForceAttack=80
    const events = buildTimelineEvents({
      battle_order: [64, 72, 65, 80],
      hougeki: [
        { index_1: 0, at: 0, at_eflag: 0, df: [0], damage: [10], cl: [1], f_now_hps: [30], e_now_hps: [40] },
        { index_1: 1, at: 0, at_eflag: 0, df: [0], damage: [15], cl: [1], f_now_hps: [30], e_now_hps: [15] },
      ],
      closing_raigeki: {
        f_rai: [0],
        f_dam: [0],
        f_cl: [0],
        e_rai: [-1],
        e_dam: [10],
        e_cl: [1],
        f_now_hps: [30],
        e_now_hps: [30],
      },
      friendly_force_attack: {
        fleet_info: { ship_id: [101, 102], now_hps: [30, 30], max_hps: [30, 30] },
        support_hourai: {
          hougeki: [
            // NPC friend attacks enemy 0 -> should get attackerMstShipId = 101
            { at: 0, at_eflag: 0, df: [0], damage: [5], cl: [1], f_now_hps: [30, 30], e_now_hps: [10] },
            // Enemy 0 counter-attacks NPC friend 1 -> MUST NOT get attackerMstShipId = 101
            { at: 0, at_eflag: 1, df: [1], damage: [8], cl: [1], f_now_hps: [30, 22], e_now_hps: [10] },
          ],
        },
      },
    });

    const actionEvents = events.filter((e) => e.type !== "separator");
    expect(actionEvents.map((e) => `${e.type}:${e.damage}`)).toEqual([
      "shelling:10",
      "raigeki:10",
      "shelling:15",
      "shelling:5",
      "shelling:8",
    ]);
    expect(actionEvents[3]?.attackerMstShipId).toBe(101);
    expect(actionEvents[4]?.attackerMstShipId).toBeUndefined();
  });
});
