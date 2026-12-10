/** @jsxImportSource solid-js */

import {
  For,
  Show,
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  type JSX,
} from "solid-js";
import { cachedFetch } from "@/utils/fetchCache";
import { cardUrl } from "@/features/simulator/equip-calc";
import {
  getMasterShips,
  getMasterSlotItem,
  getMasterSlotItems,
  getSlotItemEffects,
  getSokuSpeedData,
} from "@/features/simulator/simulator-selectors";
import {
  ENEMY_ID_THRESHOLD,
  SPEED_NAMES,
  STYPE_NAMES,
} from "@/features/simulator/constants";
import type {
  MstShipData,
  MstSlotItemData,
  CrossRule,
  TripleRule,
  QuadRule,
  PentaRule,
} from "@/features/simulator/types";
import {
  type NormalizedShipGrowthCaps,
  type NormalizedShipGrowthMinBounds,
  normalizeShipGrowthCaps,
  deriveShipGrowthCapsFromBounds,
  deriveShipGrowthMinBounds,
  mergeShipGrowthCaps,
  applyShipStatsCapsFallback,
  applyShipStatsMinBoundsFallback,
  resolveShipMinLevel,
  ShipGrowthBoundsResponseSchema,
  ShipGrowthSummaryResponseSchema,
  selectLatestShipGrowthPeriod,
} from "@/features/simulator/ship-growth-utils";
import {
  statRangeLabel,
  rangeDisplay,
  speedDisplay,
  equipDisplayTypeName,
  groupBy,
} from "@/features/simulator/display-utils";
import {
  normalizeCrossEffects,
  scoreSynergy,
  stackingSynergyRows,
  improvementSynergyRows,
  mergeMultiEntries,
  groupByMultiStat,
  groupByGenericStat,
  groupByEquipType,
  getCompatibilityMeta,
  decodeCombosForDisplay,
  type MultiEntry,
  type MultiGroup,
  type MobilitySynergyRow,
} from "@/features/simulator/synergy-utils";
import {
  LazyRender,
  ProgressiveGrid,
  WeaponIcon,
  ImageFallbackBox,
  SpecTable,
  StatRangeValue,
  SynergyStatInline,
  CompatibilityBadges,
  MultiEntryDisplay,
  DetailTabbedShell,
  SynergyScrollBox,
  statKeyToLabel,
  type DetailTabItem,
} from "./shared-ui";
import {
  resolveShipSpeedSynergies,
  summarizeSpeedComboItems,
} from "@/features/simulator/soku-speed-utils";
import { DataCollectionNotice } from "@/components/common/solid/DataCollectionNotice";
import { useStore } from "@nanostores/solid";
import { simulatorSearchQuery } from "@/features/simulator/state";

function ShipDetailPanel(props: {
  ship: MstShipData;
  onOpenEquip: (equipId: number) => void;
  expandEquippableEquip: boolean;
  expandSingleSynergy: boolean;
  expandPairSynergy: boolean;
  expandMultiSynergy: boolean;
  showMultiSynergy: boolean;
}): JSX.Element {
  const searchQuery = useStore(simulatorSearchQuery);
  const [shipGrowthCap, setShipGrowthCap] =
    createSignal<NormalizedShipGrowthCaps | null>(null);
  const [shipGrowthMinBounds, setShipGrowthMinBounds] =
    createSignal<NormalizedShipGrowthMinBounds | null>(null);

  createEffect(() => {
    const shipId = props.ship.id;
    const { minLv, isRemodeled } = resolveShipMinLevel(
      shipId,
      getMasterShips(),
    );
    const fallbackCap =
      shipId < ENEMY_ID_THRESHOLD
        ? applyShipStatsCapsFallback(shipId, null)
        : null;
    const fallbackMinBounds =
      shipId < ENEMY_ID_THRESHOLD
        ? applyShipStatsMinBoundsFallback(
            deriveShipGrowthMinBounds(shipId, minLv, isRemodeled, []),
          )
        : null;
    setShipGrowthCap(fallbackCap);
    setShipGrowthMinBounds(fallbackMinBounds);

    if (shipId >= ENEMY_ID_THRESHOLD) return;

    let alive = true;
    (async () => {
      try {
        const summaryRes = await cachedFetch("/api/ship-growth/summary");
        if (!summaryRes.ok) return;

        const parsedSummary = ShipGrowthSummaryResponseSchema.safeParse(
          await summaryRes.json(),
        );
        if (!parsedSummary.success || !parsedSummary.data.ok) return;
        const summaryJson = parsedSummary.data;
        const latest = selectLatestShipGrowthPeriod(summaryJson.periods);
        if (!latest) return;

        const boundsRes = await cachedFetch(
          `/api/ship-growth/bounds?period_tag=${encodeURIComponent(latest.period_tag)}&table_version=${encodeURIComponent(latest.table_version)}`,
        );
        if (!boundsRes.ok) return;

        const parsedBounds = ShipGrowthBoundsResponseSchema.safeParse(
          await boundsRes.json(),
        );
        if (!parsedBounds.success || !parsedBounds.data.ok) return;
        const boundsJson = parsedBounds.data;
        const capFromCaps = normalizeShipGrowthCaps(
          (boundsJson.caps ?? []).find((row) => row.master_id === shipId) ??
            null,
        );
        const capFromBounds = deriveShipGrowthCapsFromBounds(
          shipId,
          boundsJson.bounds ?? [],
        );
        const cap = applyShipStatsCapsFallback(
          shipId,
          mergeShipGrowthCaps(capFromCaps, capFromBounds),
        );
        const minBounds = applyShipStatsMinBoundsFallback(
          deriveShipGrowthMinBounds(
            shipId,
            minLv,
            isRemodeled,
            boundsJson.bounds ?? [],
          ),
        );

        if (alive) {
          setShipGrowthCap(cap);
          setShipGrowthMinBounds(minBounds);
        }
      } catch {
        // Non-critical: keep fallback/master-data display when ship-growth lookup fails.
      }
    })();

    return () => {
      alive = false;
    };
  });

  const shipSynergy = createMemo(() => {
    const effects = getSlotItemEffects();
    if (!effects)
      return {
        single: [],
        pair: [],
        speedSynergies: [],
        rangeSynergies: [],
        double: [] as MultiGroup[],
        triple: [] as MultiGroup[],
        quad: [] as MultiGroup[],
        penta: [] as MultiGroup[],
      };

    const appliesToShip = (ships: number[] | null | undefined): boolean => {
      if (!Array.isArray(ships) || ships.length === 0) return true;
      return ships.includes(props.ship.id);
    };
    const isEquipUsableByShip = (equip: MstSlotItemData): boolean => {
      const compat = getCompatibilityMeta(props.ship, equip);
      return compat.normalSlots.length > 0 || compat.exslot != null;
    };

    const single: Array<{
      equip: MstSlotItemData;
      base: Record<string, number>;
      star10: Record<string, number> | null;
      transitions: Array<[number, Record<string, number>]> | null;
      c2: Record<string, number> | null;
      c3: Record<string, number> | null;
    }> = [];
    const singleDedupe = new Set<string>();
    const _cm = normalizeCrossEffects(effects);

    for (const rule of effects.effect_rules || []) {
      if (!appliesToShip(rule.ships)) continue;
      if (
        scoreSynergy(rule.b) === 0 &&
        scoreSynergy(rule.l) === 0 &&
        scoreSynergy(rule.c2) === 0 &&
        scoreSynergy(rule.c3) === 0
      )
        continue;

      for (const itemId of rule.items) {
        const key = String(itemId);
        if (singleDedupe.has(key)) continue;
        const equip = getMasterSlotItem(itemId);
        if (!equip || equip.id >= ENEMY_ID_THRESHOLD) continue;
        if (!isEquipUsableByShip(equip)) continue;
        singleDedupe.add(key);
        single.push({
          equip,
          base: rule.b,
          star10: rule.l ?? null,
          transitions: rule.i ?? null,
          c2: rule.c2 ?? null,
          c3: rule.c3 ?? null,
        });
      }
    }

    const pair: Array<{
      a: MstSlotItemData;
      b: MstSlotItemData;
      stats: Record<string, number>;
    }> = [];
    const pairDedupe = new Set<string>();

    const pairEntries = Object.values(_cm)
      .flat()
      .filter(
        (entry) =>
          appliesToShip(entry.ships) &&
          scoreSynergy(entry.synergy) > 0 &&
          !(entry.cancels_single && Object.values(entry.synergy).some((v) => v < 0)),
      );

    for (const entry of pairEntries) {
      let a = getMasterSlotItem(entry.items[0]);
      let b = getMasterSlotItem(entry.items[1]);
      if (!a || !b || a.id >= ENEMY_ID_THRESHOLD || b.id >= ENEMY_ID_THRESHOLD) continue;
      if (!isEquipUsableByShip(a) || !isEquipUsableByShip(b)) continue;

      if (a.sortno > b.sortno || (a.sortno === b.sortno && a.id > b.id)) {
        const tmp = a;
        a = b;
        b = tmp;
      }

      const dedupeKey = `${a.id}:${b.id}:${JSON.stringify(entry.synergy)}`;
      if (pairDedupe.has(dedupeKey)) continue;
      pairDedupe.add(dedupeKey);

      pair.push({ a, b, stats: entry.synergy });
    }

    single.sort((x, y) => scoreSynergy(y.base) - scoreSynergy(x.base));
    pair.sort((x, y) => scoreSynergy(y.stats) - scoreSynergy(x.stats));

    const speedSynergies: MobilitySynergyRow[] = [];
    const rangeSynergies: MobilitySynergyRow[] = [];

    const pickStat = (
      stats: Record<string, number> | null | undefined,
      key: "soku" | "leng",
    ): number => {
      const raw = stats?.[key];
      return typeof raw === "number" && Number.isFinite(raw) ? raw : 0;
    };

    const maxStatBonus = (
      key: "soku" | "leng",
      ...sources: Array<Record<string, number> | null | undefined>
    ): number => {
      let best = 0;
      for (const src of sources) {
        const v = pickStat(src, key);
        if (v > best) best = v;
      }
      return best;
    };

    const pushUnique = (
      target: MobilitySynergyRow[],
      seen: Set<string>,
      payload: Omit<MobilitySynergyRow, "key">,
    ) => {
      if (payload.before === payload.after) return;
      const dedupeKey = [
        payload.sourceType,
        payload.equip.id,
        payload.partner?.id ?? 0,
        payload.before,
        payload.after,
      ].join(":");
      if (seen.has(dedupeKey)) return;
      seen.add(dedupeKey);
      target.push({ ...payload, key: dedupeKey });
    };

    const speedSeen = new Set<string>();
    const rangeSeen = new Set<string>();

    const hasSameSingleRangeEffect = (
      equipId: number,
      before: number,
      after: number,
    ): boolean =>
      rangeSynergies.some(
        (row) =>
          row.sourceType === "single" &&
          row.equip.id === equipId &&
          row.before === before &&
          row.after === after,
      );

    // Single equipment: aggregate the best possible (★10 / 2積み / 3積み を含む)
    // soku/leng change into a single row per equipment. Range additionally takes
    // the equipment's own `leng` into account because effective range becomes
    // max(ship.leng, equip.leng) once equipped.
    for (const row of single) {
      const sokuBonus = maxStatBonus(
        "soku",
        row.base,
        row.star10,
        row.c2,
        row.c3,
      );
      if (sokuBonus !== 0) {
        pushUnique(speedSynergies, speedSeen, {
          equip: row.equip,
          partner: null,
          sourceType: "single",
          before: props.ship.soku,
          after: props.ship.soku + sokuBonus,
        });
      }

      const lengBonus = maxStatBonus(
        "leng",
        row.base,
        row.star10,
        row.c2,
        row.c3,
      );
      const equipBaseLeng = Number(row.equip.leng ?? 0);
      const effectiveBase = Math.max(props.ship.leng, equipBaseLeng);
      const after = effectiveBase + lengBonus;
      if (after !== props.ship.leng) {
        pushUnique(rangeSynergies, rangeSeen, {
          equip: row.equip,
          partner: null,
          sourceType: "single",
          before: props.ship.leng,
          after,
        });
      }
    }

    // Pair (cross_effects): aggregate to one row per (a,b) showing pair-only
    // contribution to soku/leng. Equipment-side base bonuses are already shown
    // by the single rows above; here we surface only the cross synergy delta.
    for (const row of pair) {
      const sokuBonus = pickStat(row.stats, "soku");
      if (sokuBonus !== 0) {
        pushUnique(speedSynergies, speedSeen, {
          equip: row.a,
          partner: row.b,
          sourceType: "pair",
          before: props.ship.soku,
          after: props.ship.soku + sokuBonus,
        });
      }
      const lengBonus = pickStat(row.stats, "leng");
      if (lengBonus !== 0) {
        const before = props.ship.leng;
        const effectiveBase = Math.max(
          props.ship.leng,
          Number(row.a.leng ?? 0),
          Number(row.b.leng ?? 0),
        );
        const after = effectiveBase + lengBonus;
        if (hasSameSingleRangeEffect(row.a.id, before, after)) {
          continue;
        }
        pushUnique(rangeSynergies, rangeSeen, {
          equip: row.a,
          partner: row.b,
          sourceType: "pair",
          before,
          after,
        });
      }
    }

    // Leng-stacking pairs: detect pairs of distinct equips that each have an
    // individual leng bonus for this ship, where combining both yields higher
    // effective range than either alone. Cross-effect leng synergy (if any) is
    // included in the combined calculation.
    const singleWithLeng = single.filter(
      (row) => maxStatBonus("leng", row.base, row.star10, row.c2, row.c3) > 0,
    );
    for (let ai = 0; ai < singleWithLeng.length; ai++) {
      for (let bi = ai + 1; bi < singleWithLeng.length; bi++) {
        const rowA = singleWithLeng[ai];
        const rowB = singleWithLeng[bi];
        if (!rowA || !rowB) continue;
        const maxLengA = maxStatBonus(
          "leng",
          rowA.base,
          rowA.star10,
          rowA.c2,
          rowA.c3,
        );
        const maxLengB = maxStatBonus(
          "leng",
          rowB.base,
          rowB.star10,
          rowB.c2,
          rowB.c3,
        );
        const pairKey = `${Math.min(rowA.equip.id, rowB.equip.id)}:${Math.max(rowA.equip.id, rowB.equip.id)}`;
        const crossEntry = normalizeCrossEffects(effects)[pairKey]?.find((e) =>
          appliesToShip(e.ships),
        );
        const crossLeng = pickStat(crossEntry?.synergy, "leng");
        const combinedLengBonus = maxLengA + maxLengB + crossLeng;
        const effectiveBase = Math.max(
          props.ship.leng,
          Number(rowA.equip.leng ?? 0),
          Number(rowB.equip.leng ?? 0),
        );
        const combinedAfter = effectiveBase + combinedLengBonus;
        const singleAfterA =
          Math.max(props.ship.leng, Number(rowA.equip.leng ?? 0)) + maxLengA;
        const singleAfterB =
          Math.max(props.ship.leng, Number(rowB.equip.leng ?? 0)) + maxLengB;
        if (combinedAfter <= Math.max(singleAfterA, singleAfterB)) continue;
        pushUnique(rangeSynergies, rangeSeen, {
          equip: rowA.equip,
          partner: rowB.equip,
          sourceType: "pair",
          before: props.ship.leng,
          after: combinedAfter,
        });
      }
    }

    const equippableRangePartners = Object.values(getMasterSlotItems())
      .filter((equip) => {
        if (equip.id >= ENEMY_ID_THRESHOLD) return false;
        if (Number(equip.leng ?? 0) <= 0) return false;
        const compat = getCompatibilityMeta(props.ship, equip);
        return compat.normalSlots.length > 0 || compat.exslot != null;
      })
      .sort(
        (a, b) =>
          Number(b.leng ?? 0) - Number(a.leng ?? 0) || a.sortno - b.sortno,
      );

    // Add standalone range changes from equipment's own leng attribute.
    // This covers equipment that changes effective range even without a synergy
    // bonus entry (e.g. a 超長 gun that raises ship's range from 長 to 超長).
    // Skip equips that already have a synergy-based range row to avoid
    // duplicates where the synergy entry already accounts for equip.leng via
    // effectiveBase (e.g. showing both 短→長 and 短→中 for the same radar).
    const equipsWithSynergyRange = new Set(
      rangeSynergies
        .filter((r) => r.sourceType === "single")
        .map((r) => r.equip.id),
    );
    for (const equip of equippableRangePartners) {
      const equipLeng = Number(equip.leng ?? 0);
      if (
        equipLeng > props.ship.leng &&
        !equipsWithSynergyRange.has(equip.id)
      ) {
        pushUnique(rangeSynergies, rangeSeen, {
          equip,
          partner: null,
          sourceType: "single",
          before: props.ship.leng,
          after: equipLeng,
        });
      }
    }

    // Removed combo range synergy loop per user request. Range synergies should only show the single equipment's standalone contribution.

    // ── Observed / provisional engine speed synergies (機関部強化: type[2] === 17) ──
    {
      const speedResult = resolveShipSpeedSynergies(
        props.ship,
        getSokuSpeedData(),
        (id) => getMasterSlotItem(id),
        (ship, equip) => {
          const compat = getCompatibilityMeta(ship, equip);
          return compat.normalSlots.length > 0 || compat.exslot != null;
        },
      );
      for (const combo of speedResult.combos) {
        const comboItems = summarizeSpeedComboItems(combo.requirements, (id) =>
          getMasterSlotItem(id),
        );
        const primaryEquip = comboItems[0]?.equip;
        if (!primaryEquip) continue;
        const partnerEquip = comboItems[1]?.equip ?? null;
        const reqSig = combo.requirements
          .map((r) => (r.minLevel > 0 ? `${r.id}@${r.minLevel}` : String(r.id)))
          .join("+");
        const dedupeKey = [
          combo.isProvisional ? "provisional" : "observed",
          reqSig,
          combo.before,
          combo.after,
        ].join(":");
        if (speedSeen.has(dedupeKey)) continue;
        speedSeen.add(dedupeKey);
        speedSynergies.push({
          key: dedupeKey,
          equip: primaryEquip,
          partner: partnerEquip,
          comboItems,
          sourceType: comboItems.length > 1 || (comboItems[0]?.count ?? 1) > 1 ? "combo" : "single",
          before: combo.before,
          after: combo.after,
          isProvisional: combo.isProvisional,
        });
      }
    }

    speedSynergies.sort(
      (x, y) => Math.abs(y.after - y.before) - Math.abs(x.after - x.before),
    );
    rangeSynergies.sort(
      (x, y) => Math.abs(y.after - y.before) - Math.abs(x.after - x.before),
    );

    // ── Multi-item (triple / quad / penta) synergies ────────────────
    // For each applicable rule:
    //   item_pool rules → pool display (any K of N items; shows rule.synergy as correction)
    //   combos_b64 / explicit → decode each combo, show net = single+pair+synergy (no limit)
    // Grouped by primary stat key for subcategory display.

    const buildMultiEntries = (
      rules: Array<CrossRule | TripleRule | QuadRule | PentaRule> | undefined,
      comboSize: number,
    ): MultiEntry[] => {
      if (!rules) return [];
      const all: MultiEntry[] = [];
      for (const rule of rules) {
        if (!appliesToShip(rule.ships)) continue;
        if (rule.category_pools) {
          const pools = rule.category_pools.map((p) =>
            p
              .map((id) => getMasterSlotItem(id))
              .filter(
                (it): it is MstSlotItemData =>
                  it != null &&
                  it.id < ENEMY_ID_THRESHOLD &&
                  isEquipUsableByShip(it),
              ),
          );
          if (pools.some((p) => p.length === 0)) continue;
          if (scoreSynergy(rule.synergy) === 0) continue;
          all.push({
            kind: "category",
            pools,
            cancels_single: !!rule.cancels_single,
            correction: rule.synergy,
            ...(rule.suppressed_components
              ? { suppressed_components: rule.suppressed_components }
              : {}),
            ...(rule.placements ? { placements: rule.placements } : {}),
          });
        } else if (rule.item_pool) {
          // Pool rule: "any comboSize of these pool items" → show pool + correction
          const pool = rule.item_pool
            .map((id) => getMasterSlotItem(id))
            .filter(
              (it): it is MstSlotItemData =>
                it != null &&
                it.id < ENEMY_ID_THRESHOLD &&
                isEquipUsableByShip(it),
            );
          if (pool.length < comboSize) continue;
          if (scoreSynergy(rule.synergy) === 0) continue;
          all.push({
            kind: "pool",
            pool,
            comboSize,
            cancels_single: !!rule.cancels_single,
            correction: rule.synergy,
            ...(rule.suppressed_components
              ? { suppressed_components: rule.suppressed_components }
              : {}),
            ...(rule.placements ? { placements: rule.placements } : {}),
          });
        } else if (rule.fixed_items && rule.free_pool) {
          // Fixed+free rule: keep structure for display instead of flattening to a single pool.
          const fixed = rule.fixed_items
            .map((id) => getMasterSlotItem(id))
            .filter(
              (it: MstSlotItemData | null | undefined): it is MstSlotItemData =>
                it != null &&
                it.id < ENEMY_ID_THRESHOLD &&
                isEquipUsableByShip(it),
            );
          const freePool = rule.free_pool
            .map((id) => getMasterSlotItem(id))
            .filter(
              (it: MstSlotItemData | null | undefined): it is MstSlotItemData =>
                it != null &&
                it.id < ENEMY_ID_THRESHOLD &&
                isEquipUsableByShip(it),
            );
          const pool = [...fixed, ...freePool];
          if (pool.length < comboSize) continue;
          if (scoreSynergy(rule.synergy) === 0) continue;
          all.push({
            kind: "pool",
            pool,
            comboSize,
            cancels_single: !!rule.cancels_single,
            correction: rule.synergy,
            fixed,
            freePool,
            freePoolWithReplacement: !!rule.free_pool_with_replacement,
            ...(typeof rule.free_pick_count === "number"
              ? { freePickCount: rule.free_pick_count }
              : {}),
            ...(rule.suppressed_components
              ? { suppressed_components: rule.suppressed_components }
              : {}),
            ...(rule.placements ? { placements: rule.placements } : {}),
          });
        } else if (rule.implicants) {
          for (const implicant of rule.implicants) {
            const pools = implicant.map((p) =>
              p
                .map((id) => getMasterSlotItem(id))
                .filter(
                  (it): it is MstSlotItemData =>
                    it != null &&
                    it.id < ENEMY_ID_THRESHOLD &&
                    isEquipUsableByShip(it),
                ),
            );
            if (pools.some((p) => p.length === 0)) continue;
            if (scoreSynergy(rule.synergy) === 0) continue;
            all.push({
              kind: "category",
              pools,
              cancels_single: !!rule.cancels_single,
              correction: rule.synergy,
              is_implicant: true,
              ...(rule.suppressed_components
                ? { suppressed_components: rule.suppressed_components }
                : {}),
              ...(rule.placements ? { placements: rule.placements } : {}),
            });
          }
        } else {
          // Explicit combos: show only the multi-item correction delta.
          const combos = decodeCombosForDisplay(rule, comboSize);

          for (const comboIds of combos) {
            const items = comboIds.map((id) => getMasterSlotItem(id));
            if (items.some((it) => !it || it.id >= ENEMY_ID_THRESHOLD))
              continue;
            if ((items as MstSlotItemData[]).some((it) => !isEquipUsableByShip(it)))
              continue;
            if (scoreSynergy(rule.synergy) > 0) {
              all.push({
                kind: "combo",
                combo: items as MstSlotItemData[],
                cancels_single: !!rule.cancels_single,
                netStats: rule.synergy,
                ...(rule.suppressed_components
                  ? { suppressed_components: rule.suppressed_components }
                  : {}),
                ...(rule.placements ? { placements: rule.placements } : {}),
              });
            }
          }
        }
      }
      return all;
    };

    const double = groupByMultiStat(
      mergeMultiEntries(buildMultiEntries(effects.cross_rules, 2)),
    );
    const triple = groupByMultiStat(
      mergeMultiEntries(buildMultiEntries(effects.triple_rules, 3)),
    );
    const quad = groupByMultiStat(
      mergeMultiEntries(buildMultiEntries(effects.quad_rules, 4)),
    );
    const penta = groupByMultiStat(
      mergeMultiEntries(buildMultiEntries(effects.penta_rules, 5)),
    );

    const groupedSingle = groupByGenericStat(
      single,
      (row) => row.base,
      (row) => scoreSynergy(row.base),
    );
    const groupedSpeed = groupByEquipType(
      speedSynergies,
      (row) => row.equip,
      (row) => row.after - row.before,
    );
    const groupedRange = groupByEquipType(
      rangeSynergies,
      (row) => row.equip,
      (row) => row.after - row.before,
    );

    return {
      single: groupedSingle,
      speedSynergies: groupedSpeed,
      rangeSynergies: groupedRange,
      double,
      triple,
      quad,
      penta,
    };
  });


  const [isSynergiesReady, setIsSynergiesReady] = createSignal(false);
  const deferredSynergies = createMemo(() => {
    if (!isSynergiesReady()) return null;
    const syn = shipSynergy();
    const q = searchQuery().trim().toLowerCase();
    if (!q) return syn;

    const matchMultiEntry = (entry: MultiEntry): boolean => {
      if (entry.kind === "combo") {
        return entry.combo.some(
          (eq) =>
            eq.name.toLowerCase().includes(q) || String(eq.id).includes(q),
        );
      }
      if (entry.kind === "pool") {
        return entry.pool.some(
          (eq) =>
            eq.name.toLowerCase().includes(q) || String(eq.id).includes(q),
        );
      }
      if (entry.kind === "category") {
        return entry.pools.some((p) =>
          p.some(
            (eq) =>
              eq.name.toLowerCase().includes(q) || String(eq.id).includes(q),
          ),
        );
      }
      if (entry.kind === "grouped_combo") {
        return entry.groupedPools.some((p) =>
          p.some(
            (eq) =>
              eq.name.toLowerCase().includes(q) || String(eq.id).includes(q),
          ),
        );
      }
      return false;
    };

    const filteredSingle = syn.single
      .map((group) => {
        if (group.label.toLowerCase().includes(q)) return group;
        const entries = group.entries.filter((item) => {
          const matchName = item.equip.name.toLowerCase().includes(q);
          const matchId = String(item.equip.id).includes(q);
          const matchStats =
            item.base &&
            Object.keys(item.base).some((k) => statKeyToLabel(k).includes(q));
          return matchName || matchId || matchStats;
        });
        return { statKey: group.statKey, label: group.label, entries };
      })
      .filter((g) => g.entries.length > 0);

    const filteredDouble = syn.double
      .map((group) => {
        if (group.label.toLowerCase().includes(q)) return group;
        const entries = group.entries.filter(matchMultiEntry);
        return { statKey: group.statKey, label: group.label, entries };
      })
      .filter((g) => g.entries.length > 0);

    const filteredSpeed = syn.speedSynergies
      .map((group) => {
        if (group.label.toLowerCase().includes(q)) return group;
        const entries = group.entries.filter(
          (item) =>
            item.equip.name.toLowerCase().includes(q) ||
            String(item.equip.id).includes(q) ||
            (item.comboItems?.some(
              (ci) =>
                ci.equip.name.toLowerCase().includes(q) ||
                String(ci.equip.id).includes(q),
            ) ??
              false),
        );
        return { statKey: group.statKey, label: group.label, entries };
      })
      .filter((g) => g.entries.length > 0);

    const filteredRange = syn.rangeSynergies
      .map((group) => {
        if (group.label.toLowerCase().includes(q)) return group;
        const entries = group.entries.filter(
          (item) =>
            item.equip.name.toLowerCase().includes(q) ||
            String(item.equip.id).includes(q),
        );
        return { statKey: group.statKey, label: group.label, entries };
      })
      .filter((g) => g.entries.length > 0);

    const filteredTriple = syn.triple
      .map((group) => {
        if (group.label.toLowerCase().includes(q)) return group;
        const entries = group.entries.filter(matchMultiEntry);
        return { statKey: group.statKey, label: group.label, entries };
      })
      .filter((g) => g.entries.length > 0);

    const filteredQuad = syn.quad
      .map((group) => {
        if (group.label.toLowerCase().includes(q)) return group;
        const entries = group.entries.filter(matchMultiEntry);
        return { statKey: group.statKey, label: group.label, entries };
      })
      .filter((g) => g.entries.length > 0);

    const filteredPenta = syn.penta
      .map((group) => {
        if (group.label.toLowerCase().includes(q)) return group;
        const entries = group.entries.filter(matchMultiEntry);
        return { statKey: group.statKey, label: group.label, entries };
      })
      .filter((g) => g.entries.length > 0);

    return {
      single: filteredSingle,
      double: filteredDouble,
      speedSynergies: filteredSpeed,
      rangeSynergies: filteredRange,
      triple: filteredTriple,
      quad: filteredQuad,
      penta: filteredPenta,
    };
  });

  createEffect(() => {
    props.ship; // Track ship changes
    setIsSynergiesReady(false);
    const rafId = requestAnimationFrame(() => {
      setIsSynergiesReady(true);
    }); // Yield 1 frame to paint ship header first, then compute & hydrate in background
    onCleanup(() => {
      cancelAnimationFrame(rafId);
    });
  });

  const rawEquippableGroups = createMemo(() => {
    const allies = Object.values(getMasterSlotItems())
      .filter((equip) => equip.id < ENEMY_ID_THRESHOLD)
      .sort((a, b) => a.sortno - b.sortno)
      .map((equip) => ({
        equip,
        compat: getCompatibilityMeta(props.ship, equip),
      }))
      .filter(
        (row) => row.compat.normalSlots.length > 0 || row.compat.exslot != null,
      );
    return groupBy(allies, (row) => equipDisplayTypeName(row.equip));
  });

  const equippableGroups = createMemo(() => {
    const groups = rawEquippableGroups();
    const q = searchQuery().trim().toLowerCase();
    if (!q) return groups;

    return groups
      .map((group) => {
        if (group.key.toLowerCase().includes(q)) return group;
        const filteredItems = group.items.filter(
          (item) =>
            item.equip.name.toLowerCase().includes(q) ||
            String(item.equip.id).includes(q),
        );
        return {
          key: group.key,
          items: filteredItems,
        };
      })
      .filter((group) => group.items.length > 0);
  });

  const matchedEquipCount = createMemo(() => {
    return equippableGroups().reduce((acc, g) => acc + g.items.length, 0);
  });

  const matchedSynergyCount = createMemo(() => {
    const syn = deferredSynergies();
    if (!syn) return 0;
    const sCount = syn.single.reduce((acc, g) => acc + g.entries.length, 0);
    const dCount = syn.double.reduce((acc, g) => acc + g.entries.length, 0);
    const spCount = syn.speedSynergies.reduce((acc, g) => acc + g.entries.length, 0);
    const rCount = syn.rangeSynergies.reduce((acc, g) => acc + g.entries.length, 0);
    const mCount =
      syn.triple.reduce((acc, g) => acc + g.entries.length, 0) +
      syn.quad.reduce((acc, g) => acc + g.entries.length, 0) +
      syn.penta.reduce((acc, g) => acc + g.entries.length, 0);
    return sCount + dCount + spCount + rCount + mCount;
  });

  type ShipDetailTab =
    | "equippable"
    | "single"
    | "double"
    | "speed"
    | "range"
    | "triple"
    | "quad"
    | "penta";

  const [activeTab, setActiveTab] = createSignal<ShipDetailTab>("equippable");

  createEffect(() => {
    if (
      !props.showMultiSynergy &&
      (activeTab() === "triple" ||
        activeTab() === "quad" ||
        activeTab() === "penta")
    ) {
      setActiveTab("equippable");
    }
  });

  const detailTabs = createMemo<DetailTabItem<ShipDetailTab>[]>(() => {
    const syn = deferredSynergies();
    const loading = !syn;
    const sumEntries = (groups: Array<{ entries: unknown[] }> | undefined) =>
      groups ? groups.reduce((acc, g) => acc + g.entries.length, 0) : 0;

    const tabs: DetailTabItem<ShipDetailTab>[] = [
      { id: "equippable", label: "装備可能", title: "装備可能な装備", count: matchedEquipCount() },
      { id: "single", label: "単体", title: "単体装備シナジー", count: sumEntries(syn?.single), loading },
      { id: "double", label: "2装備", title: "2装備シナジー", count: sumEntries(syn?.double), loading },
      { id: "speed", label: "速力", title: "速力シナジー", count: sumEntries(syn?.speedSynergies), loading },
      { id: "range", label: "射程", title: "射程シナジー", count: sumEntries(syn?.rangeSynergies), loading },
    ];
    if (props.showMultiSynergy) {
      tabs.push(
        { id: "triple", label: "3装備", title: "3装備シナジー", count: sumEntries(syn?.triple), loading },
        { id: "quad", label: "4装備", title: "4装備シナジー", count: sumEntries(syn?.quad), loading },
        { id: "penta", label: "5装備", title: "5装備シナジー", count: sumEntries(syn?.penta), loading },
      );
    }
    return tabs;
  });

  const isActiveTabExpanded = createMemo(() => {
    const t = activeTab();
    if (t === "equippable") return props.expandEquippableEquip;
    if (t === "single" || t === "speed" || t === "range") return props.expandSingleSynergy;
    if (t === "double") return props.expandPairSynergy;
    return props.expandMultiSynergy;
  });

  const hasProvisionalOrMissingSpec = createMemo(() => {
    const cap = shipGrowthCap();
    const minB = shipGrowthMinBounds();
    const stats: Array<[number[] | null | undefined, number | null | undefined, number | null | undefined, boolean | undefined, boolean | undefined]> = [
      [props.ship.tais, minB?.taisen_min, cap?.taisen_max, minB?.taisen_min_provisional, cap?.taisen_max_provisional],
      [props.ship.kaih, minB?.kaihi_min, cap?.kaihi_max, minB?.kaihi_min_provisional, cap?.kaihi_max_provisional],
      [props.ship.saku, minB?.sakuteki_min, cap?.sakuteki_max, minB?.sakuteki_min_provisional, cap?.sakuteki_max_provisional],
    ];
    return stats.some(([master, lo, hi, loProv, hiProv]) => {
      const hasMaster = Array.isArray(master) && master.length > 0 && master.some((v) => Number.isFinite(v) && v > 0);
      if (hasMaster) return false;
      const missingLo = lo == null;
      const missingHi = hi == null || (hi === 0 && lo !== 0);
      return missingLo || missingHi || Boolean(loProv) || Boolean(hiProv);
    });
  });

  const specRows = createMemo<Array<[label: string, value: string | number | JSX.Element]>>(
    () => [
      ["ID", props.ship.id],
      ["艦種", STYPE_NAMES[props.ship.stype] ?? `艦種${props.ship.stype}`],
      ["速力", SPEED_NAMES[props.ship.soku] ?? props.ship.soku],
      ["射程", rangeDisplay(props.ship.leng)],
      ["搭載スロット数", props.ship.slot_num],
      ["耐久", statRangeLabel(props.ship.taik)],
      ["装甲", statRangeLabel(props.ship.souk)],
      ["火力", statRangeLabel(props.ship.houg)],
      ["雷装", statRangeLabel(props.ship.raig)],
      ["対空", statRangeLabel(props.ship.tyku)],
      [
        "対潜",
        <StatRangeValue
          value={props.ship.tais}
          fallbackMin={shipGrowthMinBounds()?.taisen_min}
          fallbackMax={shipGrowthCap()?.taisen_max}
          minProvisional={shipGrowthMinBounds()?.taisen_min_provisional}
          maxProvisional={shipGrowthCap()?.taisen_max_provisional}
        />,
      ],
      [
        "回避",
        <StatRangeValue
          value={props.ship.kaih}
          fallbackMin={shipGrowthMinBounds()?.kaihi_min}
          fallbackMax={shipGrowthCap()?.kaihi_max}
          minProvisional={shipGrowthMinBounds()?.kaihi_min_provisional}
          maxProvisional={shipGrowthCap()?.kaihi_max_provisional}
        />,
      ],
      [
        "索敵",
        <StatRangeValue
          value={props.ship.saku}
          fallbackMin={shipGrowthMinBounds()?.sakuteki_min}
          fallbackMax={shipGrowthCap()?.sakuteki_max}
          minProvisional={shipGrowthMinBounds()?.sakuteki_min_provisional}
          maxProvisional={shipGrowthCap()?.sakuteki_max_provisional}
        />,
      ],
      ["運", statRangeLabel(props.ship.luck)],
      [
        "搭載内訳",
        props.ship.maxeq
          ? props.ship.maxeq.slice(0, props.ship.slot_num).join(" / ")
          : "-",
      ],
    ],
  );

  return (
    <article class="rounded-xl border border-base-300/70 bg-base-100 shadow-sm overflow-x-clip">
      <div class="px-4 py-3 border-b border-base-200 bg-linear-to-r from-primary/10 to-transparent">
        <h2 class="font-semibold">艦詳細</h2>
      </div>

      <div class="p-4 space-y-4">
        <div class="grid grid-cols-1 xl:grid-cols-[minmax(18rem,22rem)_minmax(0,1fr)] gap-4 items-stretch">
          <div class="rounded-xl border border-base-300/70 bg-linear-to-b from-base-200 to-base-100 p-3 min-h-80 h-full flex flex-col items-center justify-center overflow-hidden xl:max-w-sm">
            <ImageFallbackBox
              src={cardUrl(props.ship.id)}
              alt={props.ship.name}
              class="w-full h-72 rounded-md"
              objectClass="w-full h-full object-contain object-center"
              fallbackText="No Image"
              loading={undefined}
              fetchpriority="high"
            />
          </div>
          <div class="min-w-0 h-full flex flex-col gap-2">
            <h3 class="text-2xl font-bold leading-tight">{props.ship.name}</h3>
            <p class="text-xs text-base-content/60">
              対潜/回避/索敵の欠損値は
              <a
                href={`/ship-growth?master_id=${props.ship.id}`}
                class="link link-primary mx-0.5"
              >
                パラメータ推移データ
              </a>
              （下限:{" "}
              {shipGrowthMinBounds()?.is_remodeled
                ? `最低改装Lv.${shipGrowthMinBounds()?.target_lv}`
                : "Lv.1"}
              、上限: cap）で補完しています。
              <span class="underline decoration-dotted decoration-warning/80 underline-offset-2 text-warning">
                点線下線
              </span>
              は外部データによる仮補完値です。
            </p>
            <div>
              <SpecTable rows={specRows()} />
            </div>
            <Show when={hasProvisionalOrMissingSpec()}>
              <DataCollectionNotice
                variant="provisional"
                compact
                title="一部パラメータは外部データによる仮補完または未収集です"
                description={`${
                  shipGrowthMinBounds()?.is_remodeled
                    ? `最低改装レベル (Lv.${shipGrowthMinBounds()?.target_lv ?? "?"})`
                    : "Lv.1"
                } や上限のパラメータ推移実測データが未収集のため、点線下線の外部データ補完または未収集として表示しています。FUSOU-APP で実測データが集まり次第、自動的に置き換わります。`}
              />
            </Show>
          </div>
        </div>

        <Show when={searchQuery().trim()}>
          <div class="flex items-center justify-between px-3 py-2 bg-primary/10 border border-primary/25 rounded-xl text-xs text-primary mb-3 transition-all">
            <div class="flex items-center gap-2 flex-wrap">
              <span class="badge badge-primary badge-sm font-semibold">絞り込み中</span>
              <span>
                「<strong>{searchQuery().trim()}</strong>」
              </span>
              <span class="text-base-content/60">
                （装備可能: <span class="font-bold text-base-content">{matchedEquipCount()}</span>件 / シナジー: <span class="font-bold text-base-content">{matchedSynergyCount()}</span>件）
              </span>
            </div>
            <button
              type="button"
              class="btn btn-ghost btn-xs text-primary hover:bg-primary/20 cursor-pointer shrink-0"
              onClick={() => simulatorSearchQuery.set("")}
            >
              解除 ✕
            </button>
          </div>
        </Show>

        <DetailTabbedShell
          tabs={detailTabs()}
          activeTab={activeTab()}
          onSelect={setActiveTab}
          ariaLabel="艦詳細セクション切り替え"
          expanded={isActiveTabExpanded()}
        >
        <section class={activeTab() === "equippable" ? "flex-1 min-h-0 flex flex-col" : "hidden"}>
          <SynergyScrollBox
            id="ship-detail-equippable-list"
            title="装備可能な装備"
            expanded={props.expandEquippableEquip}
            contentClass="space-y-3"
          >
              <Show
                when={equippableGroups().length > 0}
                fallback={
                  <div class="py-8 text-center text-xs text-base-content/50">
                    <Show
                      when={searchQuery().trim()}
                      fallback={<span>装備可能な装備はありません。</span>}
                    >
                      <span>「{searchQuery().trim()}」に一致する装備可能装備は見つかりませんでした。</span>
                    </Show>
                  </div>
                }
              >
                <For each={equippableGroups()}>
                {(group) => (
                  <LazyRender>
                  <div>
                    <h6 class="text-xs font-semibold text-base-content/60 mb-1.5 px-1">
                      {group.key}
                    </h6>
                    <ProgressiveGrid data={group.items} class="grid grid-cols-1 sm:grid-cols-2 2xl:grid-cols-4 gap-2">
                        {(row) => (
                          <button
                            class="w-full flex items-center gap-2 text-left rounded-lg border border-base-300/70 hover:border-primary/45 p-2 bg-base-100/50 transition"
                            onClick={() => props.onOpenEquip(row.equip.id)}
                            title={row.equip.name}
                          >
                            <span class="w-10 h-6 inline-flex items-center justify-center rounded bg-base-200/70 shrink-0">
                              <WeaponIcon iconNum={row.equip.type?.[3] ?? 0} />
                            </span>
                            <div class="min-w-0 flex-1">
                              <div class="text-sm font-medium truncate">
                                {row.equip.name}
                              </div>
                            </div>
                            <CompatibilityBadges
                              normalSlots={row.compat.normalSlots}
                              slotCount={props.ship.slot_num}
                              exslot={row.compat.exslot}
                            />
                          </button>
                        )}
                      </ProgressiveGrid>
</div>
</LazyRender>
)}
</For>
              </Show>
          </SynergyScrollBox>
        </section>

        <section
          class={activeTab() === "equippable" ? "hidden" : "flex-1 min-h-0 flex flex-col"}
        >
          <Show
            when={deferredSynergies()}
            fallback={
            <div class="flex-1 flex flex-col items-center justify-center py-12 text-base-content/50">
              <span class="loading loading-spinner loading-md mb-2"></span>
              <p>シナジーデータを計算・描画しています...</p>
            </div>
          }
          >
            {(shipSynergy) => (
              <div class="flex-1 min-h-0 flex flex-col">
                <section class={activeTab() === "single" ? "flex-1 min-h-0 flex flex-col" : "hidden"}>
                <Show
                  when={shipSynergy().single.length > 0}
                  fallback={
                    <div class="flex-1 flex items-center justify-center rounded-lg border border-dashed border-base-300 px-3 py-6 text-sm text-base-content/50 text-center">
                      この艦に設定された単体装備シナジーはありません
                    </div>
                  }
                >
                  <SynergyScrollBox
                    id="ship-detail-single-synergy-list"
                    title="単体装備シナジー"
                    expanded={props.expandSingleSynergy}
                    contentClass="space-y-3"
                  >
                      <For each={shipSynergy().single}>
                        {(group) => (
<LazyRender>
<div>
                            <h6 class="text-xs font-semibold text-base-content/60 mb-1.5 px-1">
                              {group.label}系{" "}
                              <span class="font-normal text-base-content/60">
                                （{group.entries.length}件）
                              </span>
                            </h6>
                            <ProgressiveGrid
                              data={group.entries}
                              class="grid grid-cols-1 sm:grid-cols-2 2xl:grid-cols-4 gap-2"
                            >
                              {(row) => (
                                <div class="rounded border border-base-300/70 p-2 space-y-1">
                                  <button
                                    class="flex items-center gap-2 min-w-0 w-full text-left hover:underline"
                                    onClick={() =>
                                      props.onOpenEquip(row.equip.id)
                                    }
                                    title={row.equip.name}
                                  >
                                    <span class="w-5 h-5 inline-flex items-center justify-center rounded bg-base-200/70 shrink-0">
                                      <WeaponIcon
                                        iconNum={row.equip.type?.[3] ?? 0}
                                      />
                                    </span>
                                    <span class="text-sm font-medium truncate">
                                      {row.equip.name}
                                    </span>
                                  </button>
                                  <div class="text-xs text-base-content/70 inline-flex items-center h-5">
                                    基本
                                  </div>
                                  <SynergyStatInline stats={row.base} />
                                  <For
                                    each={improvementSynergyRows(
                                      row.star10,
                                      row.transitions,
                                    )}
                                  >
                                    {(improvementRow) => (
                                      <>
                                        <div class="text-xs text-base-content/70 mt-1 inline-flex items-center h-5">
                                          {improvementRow.label}
                                        </div>
                                        <SynergyStatInline stats={improvementRow.stats} />
                                      </>
                                    )}
                                  </For>
                                  <For
                                    each={stackingSynergyRows(row.c2, row.c3)}
                                  >
                                    {(stackRow) => (
                                      <>
                                        <div class="text-xs text-base-content/70 mt-1 inline-flex items-center h-5">
                                          {stackRow.label}
                                        </div>
                                        <SynergyStatInline
                                          stats={stackRow.stats}
                                        />
                                      </>
                                    )}
                                  </For>
                                </div>
                              )}
                            </ProgressiveGrid>
</div>
</LazyRender>
)}
</For>
                  </SynergyScrollBox>
                </Show>
                </section>

                <section class={activeTab() === "double" ? "flex-1 min-h-0 flex flex-col" : "hidden"}>
                <Show
                  when={shipSynergy() && shipSynergy()!.double.length > 0}
                  fallback={
                    <div class="flex-1 flex items-center justify-center rounded-lg border border-dashed border-base-300 px-3 py-6 text-sm text-base-content/50 text-center">
                      この艦に設定された装備組み合わせシナジーはありません
                    </div>
                  }
                >
                  <SynergyScrollBox
                    id="ship-detail-pair-synergy-list"
                    title="装備組み合わせシナジー"
                    expanded={props.expandPairSynergy}
                    contentClass="space-y-3"
                  >
                      <For each={shipSynergy().double}>
                        {(group) => (
<LazyRender>
<div>
                            <h6 class="text-xs font-semibold text-base-content/60 mb-1.5 px-1">
                              {group.label}系{" "}
                              <span class="font-normal text-base-content/60">
                                （{group.entries.length}件）
                              </span>
                            </h6>
                            <ProgressiveGrid
                              data={group.entries}
                              class="grid grid-cols-1 sm:grid-cols-2 2xl:grid-cols-3 gap-2"
                            >
                              {(entry) => (
                                <MultiEntryDisplay
                                  entry={entry}
                                  onOpenEquip={props.onOpenEquip}
                                />
                              )}
                            </ProgressiveGrid>
</div>
</LazyRender>
)}
</For>
                  </SynergyScrollBox>
                </Show>
                </section>

                <section class={activeTab() === "speed" ? "flex-1 min-h-0 flex flex-col gap-2.5" : "hidden"}>
                <Show
                  when={shipSynergy().speedSynergies.some((g) =>
                    g.entries.some((row) => row.isProvisional),
                  )}
                >
                  <DataCollectionNotice
                    variant="provisional"
                    compact
                    title="この速力シナジーは仮のデータです"
                    description="現在期間の実測速力データがまだ未収集のため、機関部強化（タービン・缶）の仮データを表示しています。実測データが集まり次第、自動的に置き換わります。データ収集に協力してみませんか？"
                  />
                </Show>
                <Show
                  when={shipSynergy().speedSynergies.length > 0}
                  fallback={
                    <div class="flex-1 flex items-center justify-center rounded-lg border border-dashed border-base-300 px-3 py-6 text-sm text-base-content/50 text-center">
                      この艦に設定された速力シナジーはありません
                    </div>
                  }
                >
                  <SynergyScrollBox
                    id="ship-detail-speed-synergy-list"
                    title="速力シナジー"
                    expanded={props.expandSingleSynergy}
                    contentClass="space-y-3"
                  >
                      <For each={shipSynergy().speedSynergies}>
                        {(group) => (
<LazyRender>
<div>
                            <h6 class="text-xs font-semibold text-base-content/60 mb-1.5 px-1">
                              {group.label}{" "}
                              <span class="font-normal text-base-content/60">
                                （{group.entries.length}件）
                              </span>
                            </h6>
                            <ProgressiveGrid
                              data={group.entries}
                              class="grid grid-cols-1 sm:grid-cols-2 2xl:grid-cols-4 gap-2"
                            >
                              {(row) => (
                                <div class="rounded border border-base-300/70 p-2 space-y-1">
                                  <div class="flex flex-wrap items-center gap-1.5 text-xs text-base-content/70">
                                    <Show
                                      when={row.comboItems && row.comboItems.length > 0}
                                      fallback={
                                        <>
                                          <button
                                            class="inline-flex items-center gap-1 min-w-0 hover:underline"
                                            onClick={() =>
                                              props.onOpenEquip(row.equip.id)
                                            }
                                            title={row.equip.name}
                                          >
                                            <span class="inline-flex w-5 h-5 items-center justify-center rounded bg-base-200/70 shrink-0">
                                              <WeaponIcon
                                                iconNum={row.equip.type?.[3] ?? 0}
                                              />
                                            </span>
                                            <span class="truncate max-w-full">
                                              {row.equip.name}
                                            </span>
                                          </button>
                                          <Show when={row.partner}>
                                            <>
                                              <span>+</span>
                                              <button
                                                class="inline-flex items-center gap-1 min-w-0 hover:underline"
                                                onClick={() =>
                                                  props.onOpenEquip(row.partner!.id)
                                                }
                                                title={row.partner?.name}
                                              >
                                                <span class="inline-flex w-5 h-5 items-center justify-center rounded bg-base-200/70 shrink-0">
                                                  <WeaponIcon
                                                    iconNum={
                                                      row.partner?.type?.[3] ?? 0
                                                    }
                                                  />
                                                </span>
                                                <span class="truncate max-w-full">
                                                  {row.partner?.name}
                                                </span>
                                              </button>
                                            </>
                                          </Show>
                                        </>
                                      }
                                    >
                                      <For each={row.comboItems}>
                                        {(ci, idx) => (
                                          <>
                                            <Show when={idx() > 0}>
                                              <span>+</span>
                                            </Show>
                                            <button
                                              class="inline-flex items-center gap-1 min-w-0 hover:underline"
                                              onClick={() =>
                                                props.onOpenEquip(ci.equip.id)
                                              }
                                              title={ci.equip.name}
                                            >
                                              <span class="inline-flex w-5 h-5 items-center justify-center rounded bg-base-200/70 shrink-0">
                                                <WeaponIcon
                                                  iconNum={ci.equip.type?.[3] ?? 0}
                                                />
                                              </span>
                                              <span class="truncate max-w-full">
                                                {ci.equip.name}
                                                <Show when={(ci.minLevel ?? 0) > 0}>
                                                  <span class="ml-0.5 font-mono text-[10px] text-warning font-semibold">
                                                    ★{ci.minLevel}+
                                                  </span>
                                                </Show>
                                                <Show when={ci.count > 1}>
                                                  <span class="ml-0.5 font-mono text-[10px] text-base-content/60">
                                                    ×{ci.count}
                                                  </span>
                                                </Show>
                                              </span>
                                            </button>
                                          </>
                                        )}
                                      </For>
                                    </Show>
                                  </div>
                                  <div class="flex flex-wrap items-center gap-1">
                                    <span
                                      class={`badge badge-outline badge-sm font-mono inline-flex items-center leading-none ${
                                        row.after - row.before > 0
                                          ? "border-info/55 text-info"
                                          : "border-error/45 text-error"
                                      }`}
                                    >
                                      速力 {speedDisplay(row.before)} →{" "}
                                      {speedDisplay(row.after)}
                                    </span>
                                    <Show when={row.isProvisional}>
                                      <span
                                        class="badge badge-warning badge-outline badge-xs font-normal"
                                        title="現在期間の実測データが未収集のため仮データを表示しています"
                                      >
                                        仮データ
                                      </span>
                                    </Show>
                                  </div>
                                </div>
                              )}
                            </ProgressiveGrid>
</div>
</LazyRender>
)}
</For>
                  </SynergyScrollBox>
                </Show>
                </section>

                <section class={activeTab() === "range" ? "flex-1 min-h-0 flex flex-col" : "hidden"}>
                <Show 
                  when={shipSynergy().rangeSynergies.length > 0}
                  fallback={
                    <div class="flex-1 flex items-center justify-center rounded-lg border border-dashed border-base-300 px-3 py-6 text-sm text-base-content/50 text-center">
                      この艦に設定された射程シナジーはありません
                    </div>
                  }
                >
                  <SynergyScrollBox
                    id="ship-detail-range-synergy-list"
                    title="射程シナジー"
                    expanded={props.expandSingleSynergy}
                    contentClass="space-y-3"
                  >
                      <For each={shipSynergy().rangeSynergies}>
                        {(group) => (
<LazyRender>
<div>
                            <h6 class="text-xs font-semibold text-base-content/60 mb-1.5 px-1">
                              {group.label}{" "}
                              <span class="font-normal text-base-content/60">
                                （{group.entries.length}件）
                              </span>
                            </h6>
                            <ProgressiveGrid
                              data={group.entries}
                              class="grid grid-cols-1 sm:grid-cols-2 2xl:grid-cols-4 gap-2"
                            >
                              {(row) => (
                                <div class="rounded border border-base-300/70 p-2 space-y-1">
                                  <div class="flex flex-wrap items-center gap-1.5 text-xs text-base-content/70">
                                    <button
                                      class="inline-flex items-center gap-1 min-w-0 hover:underline"
                                      onClick={() =>
                                        props.onOpenEquip(row.equip.id)
                                      }
                                      title={row.equip.name}
                                    >
                                      <span class="inline-flex w-5 h-5 items-center justify-center rounded bg-base-200/70 shrink-0">
                                        <WeaponIcon
                                          iconNum={row.equip.type?.[3] ?? 0}
                                        />
                                      </span>
                                      <span class="truncate max-w-full">
                                        {row.equip.name}
                                      </span>
                                    </button>
                                    <Show when={row.partner}>
                                      <>
                                        <span>+</span>
                                        <button
                                          class="inline-flex items-center gap-1 min-w-0 hover:underline"
                                          onClick={() =>
                                            props.onOpenEquip(row.partner!.id)
                                          }
                                          title={row.partner?.name}
                                        >
                                          <span class="inline-flex w-5 h-5 items-center justify-center rounded bg-base-200/70 shrink-0">
                                            <WeaponIcon
                                              iconNum={
                                                row.partner?.type?.[3] ?? 0
                                              }
                                            />
                                          </span>
                                          <span class="truncate max-w-full">
                                            {row.partner?.name}
                                          </span>
                                        </button>
                                      </>
                                    </Show>
                                  </div>
                                  <div class="flex flex-wrap items-center gap-1">
                                    <span
                                      class={`badge badge-outline badge-sm font-mono inline-flex items-center leading-none ${
                                        row.after - row.before > 0
                                          ? "border-info/55 text-info"
                                          : "border-error/45 text-error"
                                      }`}
                                    >
                                      射程 {rangeDisplay(row.before)} →{" "}
                                      {rangeDisplay(row.after)}
                                    </span>
                                  </div>
                                </div>
                              )}
                            </ProgressiveGrid>
</div>
</LazyRender>
)}
</For>
                  </SynergyScrollBox>
                </Show>
                </section>

                <Show when={props.showMultiSynergy}>
                  <section class={activeTab() === "triple" ? "flex-1 min-h-0 flex flex-col" : "hidden"}>
                    <Show
                      when={shipSynergy().triple.length > 0}
                      fallback={
                        <div class="flex-1 flex items-center justify-center rounded-lg border border-dashed border-base-300 px-3 py-6 text-sm text-base-content/50 text-center">
                          この艦に設定された3装備シナジーはありません
                        </div>
                      }
                    >
                      <SynergyScrollBox
                        id="ship-detail-triple-synergy-list"
                        title="3装備シナジー"
                        subtitle="個別の単体・ペアシナジーに加えて追加で得られるシナジー（差分）を示しています。"
                        titleClass="font-medium text-base-content"
                        expanded={props.expandMultiSynergy}
                        boxClass="rounded-lg border border-base-300/70 p-3 bg-base-100"
                        contentClass="space-y-4"
                      >
                          <For each={shipSynergy().triple}>
                            {(group) => (
<LazyRender>
<div class="mb-2 last:mb-0">
                                <h5 class="text-sm font-medium mb-2 border-b border-base-200 pb-1">
                                  {group.label}系{" "}
                                  <span class="font-normal text-base-content/60">
                                    （{group.entries.length}件）
                                  </span>
                                </h5>
                                <ProgressiveGrid
                                  data={group.entries}
                                  class="grid grid-cols-1 sm:grid-cols-2 2xl:grid-cols-3 gap-2"
                                >
                                  {(entry) => (
                                    <MultiEntryDisplay
                                      entry={entry}
                                      onOpenEquip={props.onOpenEquip}
                                    />
                                  )}
                                </ProgressiveGrid>
</div>
</LazyRender>
)}
</For>
                      </SynergyScrollBox>
                    </Show>
                  </section>

                  <section class={activeTab() === "quad" ? "flex-1 min-h-0 flex flex-col" : "hidden"}>
                    <Show
                      when={shipSynergy().quad.length > 0}
                      fallback={
                        <div class="flex-1 flex items-center justify-center rounded-lg border border-dashed border-base-300 px-3 py-6 text-sm text-base-content/50 text-center">
                          この艦に設定された4装備シナジーはありません
                        </div>
                      }
                    >
                      <SynergyScrollBox
                        id="ship-detail-quad-synergy-list"
                        title="4装備シナジー"
                        subtitle="個別の単体・ペア・3装備シナジーに加えて追加で得られるシナジー（差分）を示しています。"
                        titleClass="font-medium text-base-content"
                        expanded={props.expandMultiSynergy}
                        boxClass="rounded-lg border border-base-300/70 p-3 bg-base-100"
                        contentClass="space-y-4"
                      >
                          <For each={shipSynergy().quad}>
                            {(group) => (
<LazyRender>
<div class="mb-2 last:mb-0">
                                <h5 class="text-sm font-medium mb-2 border-b border-base-200 pb-1">
                                  {group.label}系{" "}
                                  <span class="font-normal text-base-content/60">
                                    （{group.entries.length}件）
                                  </span>
                                </h5>
                                <ProgressiveGrid
                                  data={group.entries}
                                  class="grid grid-cols-1 sm:grid-cols-2 2xl:grid-cols-3 gap-2"
                                >
                                  {(entry) => (
                                    <MultiEntryDisplay
                                      entry={entry}
                                      onOpenEquip={props.onOpenEquip}
                                    />
                                  )}
                                </ProgressiveGrid>
</div>
</LazyRender>
)}
</For>
                      </SynergyScrollBox>
                    </Show>
                  </section>

                  <section class={activeTab() === "penta" ? "flex-1 min-h-0 flex flex-col" : "hidden"}>
                    <Show
                      when={shipSynergy().penta.length > 0}
                      fallback={
                        <div class="flex-1 flex items-center justify-center rounded-lg border border-dashed border-base-300 px-3 py-6 text-sm text-base-content/50 text-center">
                          この艦に設定された5装備シナジーはありません
                        </div>
                      }
                    >
                      <SynergyScrollBox
                        id="ship-detail-penta-synergy-list"
                        title="5装備シナジー"
                        subtitle="個別の単体〜4装備シナジーに加えて追加で得られるシナジー（差分）を示しています。"
                        titleClass="font-medium text-base-content"
                        expanded={props.expandMultiSynergy}
                        boxClass="rounded-lg border border-base-300/70 p-3 bg-base-100"
                        contentClass="space-y-3"
                      >
                        <For each={shipSynergy().penta}>
                          {(group) => (
<LazyRender>
<div>
                              <h6 class="text-xs font-semibold text-base-content/60 mb-1.5 px-1">
                                {group.label}系{" "}
                                <span class="font-normal text-base-content/60">
                                  （{group.entries.length}件）
                                </span>
                              </h6>
                              <ProgressiveGrid
                                data={group.entries}
                                class="grid grid-cols-1 sm:grid-cols-2 gap-2"
                              >
                                {(entry) => (
                                  <MultiEntryDisplay
                                    entry={entry}
                                    onOpenEquip={props.onOpenEquip}
                                  />
                                )}
                              </ProgressiveGrid>
</div>
</LazyRender>
)}
</For>
                      </SynergyScrollBox>
                    </Show>
                  </section>
                </Show>
              </div>
            )}
          </Show>
        </section>
        </DetailTabbedShell>
      </div>
    </article>
  );
}

export { ShipDetailPanel };
