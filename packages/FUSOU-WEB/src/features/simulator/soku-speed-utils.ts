/**
 * Speed (速力) synergy aggregation & provisional fallback utilities.
 *
 * Root causes addressed:
 * 1. Observed `soku_speed_observations` records all equipped items on a ship,
 *    so intersecting or displaying raw `item_ids` pulled in unrelated gear
 *    (main guns, radars, etc.) and broke when multiple boiler combos existed.
 * 2. Filtering to engine equipment (`type[2] === 17`, 機関部強化) isolates the
 *    speed-governing items and keeps distinct minimal combos per speed tier.
 * 3. When a new period has no observed speed data for a ship yet, provisional
 *    (仮置き) standard turbine + boiler combos are returned and automatically
 *    replaced as soon as observed data arrives for that ship in the period.
 */

import type {
  MstShipData,
  MstSlotItemData,
  SokuSpeedData,
} from "./types";
import sokuSpeedProvisionalConfig from "@/data/soku-speed-provisional.json";

type SokuSpeedObservationEntry = SokuSpeedData[number][number];

export interface ProvisionalSpeedRule {
  item_ids: number[];
  /** Optional per-item minimum improvement level (★), aligned with `item_ids`. */
  min_levels?: number[];
  delta: number;
  base_soku?: number[];
}

export interface SokuSpeedProvisionalConfig {
  groups: Record<string, ProvisionalSpeedRule[]>;
  default_by_soku?: Record<string, string>;
  default_by_stype_slow?: Record<string, string>;
  ship_groups?: Record<string, string>;
  ship_overrides?: Record<string, ProvisionalSpeedRule[]>;
}

const DEFAULT_PROVISIONAL_CONFIG =
  sokuSpeedProvisionalConfig as SokuSpeedProvisionalConfig;

/** Equipment category type[2] IDs that govern ship speed upgrades (機関部強化). */
export const SPEED_EQUIP_TYPE_IDS = new Set<number>([17]);

/** Canonical engine item IDs used for provisional fallback combos. */
export const TURBINE_EQUIP_ID = 33; // 改良型艦本式タービン
export const ENHANCED_BOILER_EQUIP_ID = 34; // 強化型艦本式缶
export const NEW_MODEL_BOILER_EQUIP_ID = 87; // 新型高温高圧缶

export interface SpeedComboRequirement {
  id: number;
  minLevel: number;
}

export interface ResolvedSpeedCombo {
  /** Sorted multiset of speed-relevant equipment IDs (type[2] === 17). */
  itemIds: number[];
  /** Sorted per-slot requirements including minimum improvement level (★). */
  requirements: SpeedComboRequirement[];
  /** Ship base speed before upgrade (5/10/15). */
  before: number;
  /** Resulting speed tier after upgrade (10/15/20). */
  after: number;
  /** True when derived from provisional fallback rules rather than period observations. */
  isProvisional: boolean;
}

export interface ResolvedShipSpeedResult {
  combos: ResolvedSpeedCombo[];
  isProvisional: boolean;
  hasObservedData: boolean;
}

export function isSpeedEquip(
  equip: MstSlotItemData | null | undefined,
): boolean {
  if (!equip) return false;
  const type2 = equip.type?.[2];
  return typeof type2 === "number" && SPEED_EQUIP_TYPE_IDS.has(type2);
}

/**
 * Returns true if sorted multiset `needle` is a sub-multiset of sorted multiset `haystack`.
 */
export function isSortedMultisetSub(
  needle: readonly number[],
  haystack: readonly number[],
): boolean {
  let i = 0;
  let j = 0;
  while (i < needle.length && j < haystack.length) {
    const a = needle[i]!;
    const b = haystack[j]!;
    if (a === b) {
      i++;
      j++;
    } else if (a > b) {
      j++;
    } else {
      return false;
    }
  }
  return i === needle.length;
}

/**
 * Deduplicate and prune strict supersets from a list of sorted multisets.
 * E.g. if `[33, 87]` achieves Fast+, `[33, 34, 87]` at the same tier is redundant.
 */
export function pruneSupersetCombos(combos: number[][]): number[][] {
  const uniqueMap = new Map<string, number[]>();
  for (const combo of combos) {
    if (combo.length === 0) continue;
    const sorted = [...combo].sort((a, b) => a - b);
    uniqueMap.set(sorted.join(","), sorted);
  }
  const sortedList = Array.from(uniqueMap.values()).sort(
    (a, b) => a.length - b.length || a.join(",").localeCompare(b.join(",")),
  );

  const minimal: number[][] = [];
  for (const candidate of sortedList) {
    const coveredByExisting = minimal.some((existing) =>
      isSortedMultisetSub(existing, candidate),
    );
    if (!coveredByExisting) {
      minimal.push(candidate);
    }
  }
  return minimal;
}

/**
 * Extract minimal observed speed-upgrade combos for a single ship,
 * filtering `item_ids` strictly to engine equipment (`type[2] === 17`).
 */
export function extractMinimalObservedSpeedCombos(
  ship: Pick<MstShipData, "id" | "soku">,
  masterObs: readonly SokuSpeedObservationEntry[] | undefined,
  getEquip: (id: number) => MstSlotItemData | null | undefined,
): ResolvedSpeedCombo[] {
  if (!masterObs || masterObs.length === 0 || ship.soku <= 0) return [];

  const tierMap = new Map<number, number[][]>();
  for (const obs of masterObs) {
    if (obs.soku_observed <= ship.soku) continue;
    const engineIds = obs.item_ids
      .filter((id) => isSpeedEquip(getEquip(id)))
      .sort((a, b) => a - b);
    if (engineIds.length === 0) continue;

    const list = tierMap.get(obs.soku_observed);
    if (list) list.push(engineIds);
    else tierMap.set(obs.soku_observed, [engineIds]);
  }

  const results: ResolvedSpeedCombo[] = [];
  const sortedTiers = Array.from(tierMap.keys()).sort((a, b) => a - b);

  for (const sokuTier of sortedTiers) {
    const rawCombos = tierMap.get(sokuTier) ?? [];
    const minimal = pruneSupersetCombos(rawCombos);
    for (const itemIds of minimal) {
      results.push({
        itemIds,
        requirements: itemIds.map((id) => ({ id, minLevel: 0 })),
        before: ship.soku,
        after: sokuTier,
        isProvisional: false,
      });
    }
  }

  return results;
}

/**
 * Build provisional (仮置き) standard turbine + boiler speed upgrade combos
 * for a ship from `soku-speed-provisional.json` (per-ship override -> speed group -> default)
 * when current-period observed data has not yet been collected.
 */
export function buildProvisionalSpeedCombos(
  ship: MstShipData,
  getEquip: (id: number) => MstSlotItemData | null | undefined,
  isEquipUsable: (ship: MstShipData, equip: MstSlotItemData) => boolean,
  config: SokuSpeedProvisionalConfig = DEFAULT_PROVISIONAL_CONFIG,
): ResolvedSpeedCombo[] {
  if (ship.id >= 1500) return [];
  const baseSoku = ship.soku;
  if (baseSoku !== 5 && baseSoku !== 10 && baseSoku !== 15) return [];

  const shipKey = String(ship.id);
  const overrideRules = config.ship_overrides?.[shipKey];
  const explicitGroup = config.ship_groups?.[shipKey];
  const defaultGroup =
    (baseSoku === 5 ? config.default_by_stype_slow?.[String(ship.stype)] : undefined) ??
    config.default_by_soku?.[String(baseSoku)] ??
    "default";
  const groupName = explicitGroup ?? defaultGroup;
  const rules =
    overrideRules && overrideRules.length > 0
      ? overrideRules
      : (config.groups[groupName] ?? config.groups["default"] ?? []);

  // Include 1 potential reinforcement expansion slot (補強増設) in slot budget.
  const maxSlots = Math.max(0, ship.slot_num) + 1;
  const results: ResolvedSpeedCombo[] = [];

  for (const rule of rules) {
    if (
      Array.isArray(rule.base_soku) &&
      rule.base_soku.length > 0 &&
      !rule.base_soku.includes(baseSoku)
    ) {
      continue;
    }
    if (rule.item_ids.length === 0 || rule.item_ids.length > maxSlots) {
      continue;
    }

    let allUsable = true;
    for (const itemId of rule.item_ids) {
      const equip = getEquip(itemId);
      if (!equip || !isSpeedEquip(equip) || !isEquipUsable(ship, equip)) {
        allUsable = false;
        break;
      }
    }
    if (!allUsable) continue;

    const after = Math.min(20, baseSoku + rule.delta);
    if (after <= baseSoku) continue;

    const requirements: SpeedComboRequirement[] = rule.item_ids
      .map((id, idx) => ({
        id,
        minLevel: Math.max(0, Math.floor(rule.min_levels?.[idx] ?? 0)),
      }))
      .sort((a, b) => a.id - b.id || b.minLevel - a.minLevel);

    results.push({
      itemIds: requirements.map((r) => r.id),
      requirements,
      before: baseSoku,
      after,
      isProvisional: true,
    });
  }

  return results;
}

/**
 * Resolve speed synergies for a ship:
 * uses observed period data when available, otherwise falls back to provisional rules.
 */
export function resolveShipSpeedSynergies(
  ship: MstShipData,
  speedData: SokuSpeedData | null | undefined,
  getEquip: (id: number) => MstSlotItemData | null | undefined,
  isEquipUsable: (ship: MstShipData, equip: MstSlotItemData) => boolean,
): ResolvedShipSpeedResult {
  const observed = extractMinimalObservedSpeedCombos(
    ship,
    speedData?.[ship.id],
    getEquip,
  );
  if (observed.length > 0) {
    return {
      combos: observed,
      isProvisional: false,
      hasObservedData: true,
    };
  }

  const provisional = buildProvisionalSpeedCombos(ship, getEquip, isEquipUsable);
  return {
    combos: provisional,
    isProvisional: provisional.length > 0,
    hasObservedData: false,
  };
}

/**
 * Checks whether `equipped` satisfies every `(id, minLevel)` requirement
 * without reusing the same equipped slot twice.
 */
export function satisfiesSpeedRequirements(
  requirements: readonly SpeedComboRequirement[],
  equipped: readonly { id: number; improvement: number }[],
): boolean {
  if (requirements.length === 0) return false;
  // Group equipped improvement levels by item id, sorted descending.
  const pool = new Map<number, number[]>();
  for (const item of equipped) {
    const list = pool.get(item.id);
    if (list) list.push(item.improvement);
    else pool.set(item.id, [item.improvement]);
  }
  for (const list of pool.values()) {
    list.sort((a, b) => b - a);
  }

  // Group required minLevels by item id, sorted descending (strictest first).
  const reqById = new Map<number, number[]>();
  for (const req of requirements) {
    const list = reqById.get(req.id);
    if (list) list.push(req.minLevel);
    else reqById.set(req.id, [req.minLevel]);
  }
  for (const [id, reqLevels] of reqById) {
    const avail = pool.get(id);
    if (!avail || avail.length < reqLevels.length) return false;
    reqLevels.sort((a, b) => b - a);
    for (let i = 0; i < reqLevels.length; i++) {
      if ((avail[i] ?? 0) < reqLevels[i]!) return false;
    }
  }
  return true;
}

/**
 * Compute the effective speed bonus (soku delta) for a ship with its equipped items,
 * using engine-filtered observed data when present and provisional fallback otherwise.
 * Respects per-item improvement level (★) requirements (e.g. 新型高温高圧缶 ★7+).
 */
export function computeSpeedUpgradeBonus(
  ship: MstShipData,
  equippedItems: readonly { id: number; improvement?: number }[],
  speedData: SokuSpeedData | null | undefined,
  getEquip: (id: number) => MstSlotItemData | null | undefined,
  isEquipUsable: (ship: MstShipData, equip: MstSlotItemData) => boolean,
): number {
  if (ship.soku <= 0) return 0;
  const equippedEngines = equippedItems
    .filter((item) => isSpeedEquip(getEquip(item.id)))
    .map((item) => ({
      id: item.id,
      improvement: Math.max(0, Math.floor(item.improvement ?? 0)),
    }));
  if (equippedEngines.length === 0) return 0;

  const resolved = resolveShipSpeedSynergies(
    ship,
    speedData,
    getEquip,
    isEquipUsable,
  );

  let bestSoku = ship.soku;
  for (const combo of resolved.combos) {
    if (satisfiesSpeedRequirements(combo.requirements, equippedEngines)) {
      bestSoku = Math.max(bestSoku, combo.after);
    }
  }
  return Math.max(0, bestSoku - ship.soku);
}

/**
 * Group speed combo requirements into `{ equip, count, minLevel }` entries for clean UI display.
 */
export function summarizeSpeedComboItems(
  items: readonly number[] | readonly SpeedComboRequirement[],
  getEquip: (id: number) => MstSlotItemData | null | undefined,
): Array<{ equip: MstSlotItemData; count: number; minLevel: number }> {
  const counts = new Map<string, { id: number; minLevel: number; count: number }>();
  for (const entry of items) {
    const id = typeof entry === "number" ? entry : entry.id;
    const minLevel = typeof entry === "number" ? 0 : entry.minLevel;
    const key = `${id}:${minLevel}`;
    const existing = counts.get(key);
    if (existing) existing.count += 1;
    else counts.set(key, { id, minLevel, count: 1 });
  }
  const result: Array<{ equip: MstSlotItemData; count: number; minLevel: number }> = [];
  for (const { id, minLevel, count } of counts.values()) {
    const equip = getEquip(id);
    if (equip) result.push({ equip, count, minLevel });
  }
  return result;
}
