import { describe, expect, it } from "vitest";
import type { MstShipData, MstSlotItemData, SokuSpeedData } from "../types";
import {
  ENHANCED_BOILER_EQUIP_ID,
  NEW_MODEL_BOILER_EQUIP_ID,
  TURBINE_EQUIP_ID,
  buildProvisionalSpeedCombos,
  computeSpeedUpgradeBonus,
  extractMinimalObservedSpeedCombos,
  isSpeedEquip,
  pruneSupersetCombos,
  resolveShipSpeedSynergies,
  summarizeSpeedComboItems,
} from "../soku-speed-utils";

function makeEquip(id: number, type2: number, name = `Equip ${id}`): MstSlotItemData {
  return {
    id,
    name,
    sortno: id,
    type: [1, 1, type2, 1, 0],
    houg: 0,
    raig: 0,
    tyku: 0,
    tais: 0,
    baku: 0,
    saku: 0,
    houm: 0,
    souk: 0,
    distance: null,
  };
}

function makeShip(overrides: Partial<MstShipData> = {}): MstShipData {
  return {
    id: 1,
    name: "Test Ship",
    stype: 2,
    ctype: 1,
    taik: [15, 30],
    souk: [5, 20],
    houg: [10, 30],
    raig: [20, 60],
    tyku: [10, 40],
    tais: null,
    luck: [10, 50],
    soku: 10,
    leng: 1,
    slot_num: 3,
    maxeq: [0, 0, 0, 0, 0],
    ...overrides,
  };
}

const EQUIPS: Record<number, MstSlotItemData> = {
  1: makeEquip(1, 1, "12cm単装砲"),
  13: makeEquip(13, 12, "13号対空電探"),
  [TURBINE_EQUIP_ID]: makeEquip(TURBINE_EQUIP_ID, 17, "改良型艦本式タービン"),
  [ENHANCED_BOILER_EQUIP_ID]: makeEquip(ENHANCED_BOILER_EQUIP_ID, 17, "強化型艦本式缶"),
  [NEW_MODEL_BOILER_EQUIP_ID]: makeEquip(NEW_MODEL_BOILER_EQUIP_ID, 17, "新型高温高圧缶"),
};

const getEquip = (id: number) => EQUIPS[id] ?? null;

describe("soku-speed-utils", () => {
  it("identifies only type[2] === 17 (機関部強化) as speed equips", () => {
    expect(isSpeedEquip(EQUIPS[TURBINE_EQUIP_ID])).toBe(true);
    expect(isSpeedEquip(EQUIPS[NEW_MODEL_BOILER_EQUIP_ID])).toBe(true);
    expect(isSpeedEquip(EQUIPS[1])).toBe(false);
    expect(isSpeedEquip(EQUIPS[13])).toBe(false);
    expect(isSpeedEquip(null)).toBe(false);
  });

  it("prunes strict supersets while keeping distinct minimal combos", () => {
    const result = pruneSupersetCombos([
      [33, 87, 34],
      [33, 87],
      [33, 34, 34],
      [33, 87],
    ]);
    expect(result).toEqual([
      [33, 87],
      [33, 34, 34],
    ]);
  });

  it("filters out non-engine items from observed speed records", () => {
    const ship = makeShip({ id: 100, soku: 10 });
    const combos = extractMinimalObservedSpeedCombos(
      ship,
      [
        { soku_observed: 15, item_ids: [1, 1, 13, 33, 87] },
        { soku_observed: 15, item_ids: [1, 33, 34, 34] },
        { soku_observed: 15, item_ids: [1, 33, 87, 34] },
      ],
      getEquip,
    );
    expect(combos).toEqual([
      {
        itemIds: [33, 87],
        requirements: [
          { id: 33, minLevel: 0 },
          { id: 87, minLevel: 0 },
        ],
        before: 10,
        after: 15,
        isProvisional: false,
      },
      {
        itemIds: [33, 34, 34],
        requirements: [
          { id: 33, minLevel: 0 },
          { id: 34, minLevel: 0 },
          { id: 34, minLevel: 0 },
        ],
        before: 10,
        after: 15,
        isProvisional: false,
      },
    ]);
  });

  it("falls back to provisional combos when period observations are absent and replaces once observed", () => {
    const ship = makeShip({ id: 200, soku: 10, slot_num: 3 });

    const provisional = resolveShipSpeedSynergies(ship, {}, getEquip, () => true);
    expect(provisional.isProvisional).toBe(true);
    expect(provisional.hasObservedData).toBe(false);
    expect(provisional.combos.length).toBeGreaterThan(0);
    expect(provisional.combos.every((c) => c.isProvisional)).toBe(true);

    const observedData: SokuSpeedData = {
      200: [{ soku_observed: 15, item_ids: [1, 33, 87] }],
    };
    const observed = resolveShipSpeedSynergies(ship, observedData, getEquip, () => true);
    expect(observed.isProvisional).toBe(false);
    expect(observed.hasObservedData).toBe(true);
    expect(observed.combos).toEqual([
      {
        itemIds: [33, 87],
        requirements: [
          { id: 33, minLevel: 0 },
          { id: 87, minLevel: 0 },
        ],
        before: 10,
        after: 15,
        isProvisional: false,
      },
    ]);
  });

  it("computes effective speed upgrade bonus cleanly from observed or provisional combos", () => {
    const ship = makeShip({ id: 300, soku: 10, slot_num: 3 });
    const equipped = [EQUIPS[1]!, EQUIPS[TURBINE_EQUIP_ID]!, EQUIPS[NEW_MODEL_BOILER_EQUIP_ID]!];

    // Provisional fallback gives +5 (Fast -> Fast+)
    expect(computeSpeedUpgradeBonus(ship, equipped, null, getEquip, () => true)).toBe(5);

    // Non-engine gear alone gives 0
    expect(computeSpeedUpgradeBonus(ship, [EQUIPS[1]!, EQUIPS[13]!], null, getEquip, () => true)).toBe(0);

    // Observed data takes precedence
    const observedData: SokuSpeedData = {
      300: [{ soku_observed: 20, item_ids: [33, 87] }],
    };
    expect(computeSpeedUpgradeBonus(ship, equipped, observedData, getEquip, () => true)).toBe(10);
  });

  it("summarizes repeated items with counts", () => {
    const summary = summarizeSpeedComboItems([33, 87, 87], getEquip);
    expect(summary.map((s) => [s.equip.id, s.count])).toEqual([
      [33, 1],
      [87, 2],
    ]);
  });

  it("respects slot budget for provisional combos", () => {
    const smallShip = makeShip({ id: 400, soku: 5, slot_num: 1 }); // maxSlots = 2 (1 + exslot)
    const combos = buildProvisionalSpeedCombos(smallShip, getEquip, () => true);
    expect(combos.every((c) => c.itemIds.length <= 2)).toBe(true);
  });

  it("applies verified community speed groups (fast_a, fast_c, slow_special_turbine, slow_d, slow_e, submarine slow_c) and overrides", () => {
    // Shimakaze (id 50) -> fast_a: [33, 87] gives Fastest (20)
    const shimakaze = makeShip({ id: 50, soku: 10, slot_num: 3 });
    const fastACombos = buildProvisionalSpeedCombos(shimakaze, getEquip, () => true);
    expect(fastACombos).toContainEqual({
      itemIds: [33, 87],
      requirements: [
        { id: 33, minLevel: 0 },
        { id: 87, minLevel: 0 },
      ],
      before: 10,
      after: 20,
      isProvisional: true,
    });

    // Kaga (id 84) -> fast_c: capped at Fast+ (15), cannot reach Fastest (20)
    const kaga = makeShip({ id: 84, soku: 10, slot_num: 4 });
    const fastCCombos = buildProvisionalSpeedCombos(kaga, getEquip, () => true);
    expect(fastCCombos.every((c) => c.after <= 15)).toBe(true);

    // Yuubari Kai Ni Toku (id 623) -> slow_special_turbine: single turbine [33] gives Fast (10)
    const yuubariToku = makeShip({ id: 623, soku: 5, slot_num: 5 });
    const yuubariCombos = buildProvisionalSpeedCombos(yuubariToku, getEquip, () => true);
    expect(yuubariCombos).toContainEqual({
      itemIds: [33],
      requirements: [{ id: 33, minLevel: 0 }],
      before: 5,
      after: 10,
      isProvisional: true,
    });

    // I-201 (id 881) -> slow_d: single new boiler [87] gives Fast (10), [33, 87] gives Fast+ (15)
    const i201 = makeShip({ id: 881, stype: 13, soku: 5, slot_num: 2 });
    const i201Combos = buildProvisionalSpeedCombos(i201, getEquip, () => true);
    expect(i201Combos).toContainEqual({
      itemIds: [87],
      requirements: [{ id: 87, minLevel: 0 }],
      before: 5,
      after: 10,
      isProvisional: true,
    });
    expect(i201Combos).toContainEqual({
      itemIds: [33, 87],
      requirements: [
        { id: 33, minLevel: 0 },
        { id: 87, minLevel: 0 },
      ],
      before: 5,
      after: 15,
      isProvisional: true,
    });

    // Standard submarine (stype 13, not in ship_groups) -> default slow_c (capped at Fast 10)
    const i168 = makeShip({ id: 126, stype: 13, soku: 5, slot_num: 2 });
    const i168Combos = buildProvisionalSpeedCombos(i168, getEquip, () => true);
    expect(i168Combos.every((c) => c.after === 10)).toBe(true);

    // Custom per-ship override takes precedence over group rules
    const customCombos = buildProvisionalSpeedCombos(
      shimakaze,
      getEquip,
      () => true,
      {
        groups: { default: [{ item_ids: [33, 34], delta: 5 }] },
        ship_groups: { "50": "default" },
        ship_overrides: { "50": [{ item_ids: [33, 34], delta: 10 }] },
      },
    );
    expect(customCombos).toEqual([
      {
        itemIds: [33, 34],
        requirements: [
          { id: 33, minLevel: 0 },
          { id: 34, minLevel: 0 },
        ],
        before: 10,
        after: 20,
        isProvisional: true,
      },
    ]);
  });

  it("enforces ★7+ improvement level requirements for New Model Boiler (87)", () => {
    // Shimakaze (fast_a, soku 10): 新型缶★6 alone -> +0, ★7 alone -> +5 (Fast+), ★7×2 -> +10 (Fastest)
    const shimakaze = makeShip({ id: 50, soku: 10, slot_num: 3 });
    expect(
      computeSpeedUpgradeBonus(shimakaze, [{ id: 87, improvement: 6 }], null, getEquip, () => true),
    ).toBe(0);
    expect(
      computeSpeedUpgradeBonus(shimakaze, [{ id: 87, improvement: 7 }], null, getEquip, () => true),
    ).toBe(5);
    expect(
      computeSpeedUpgradeBonus(
        shimakaze,
        [
          { id: 87, improvement: 7 },
          { id: 87, improvement: 6 },
        ],
        null,
        getEquip,
        () => true,
      ),
    ).toBe(5);
    expect(
      computeSpeedUpgradeBonus(
        shimakaze,
        [
          { id: 87, improvement: 7 },
          { id: 87, improvement: 10 },
        ],
        null,
        getEquip,
        () => true,
      ),
    ).toBe(10);

    // Yamato (slow_a, soku 5): タービン + 新型缶★6 -> +5 (Fast), タービン + 新型缶★7 -> +10 (Fast+)
    const yamato = makeShip({ id: 131, stype: 9, soku: 5, slot_num: 4 });
    expect(
      computeSpeedUpgradeBonus(
        yamato,
        [
          { id: 33, improvement: 0 },
          { id: 87, improvement: 6 },
        ],
        null,
        getEquip,
        () => true,
      ),
    ).toBe(5);
    expect(
      computeSpeedUpgradeBonus(
        yamato,
        [
          { id: 33, improvement: 0 },
          { id: 87, improvement: 7 },
        ],
        null,
        getEquip,
        () => true,
      ),
    ).toBe(10);
  });
});
