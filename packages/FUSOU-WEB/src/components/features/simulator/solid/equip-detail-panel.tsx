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
import {
  bannerUrl,
  equipImageUrl,
} from "@/features/simulator/equip-calc";

import {
  getMasterShip,
  getMasterShips,
  getMasterSlotItem,
  getSlotItemEffects,
  getSokuSpeedData,
} from "@/features/simulator/simulator-selectors";
import {
  ENEMY_ID_THRESHOLD,
  STYPE_NAMES,
} from "@/features/simulator/constants";
import type {
  MstShipData,
  MstSlotItemData,
  EquipEffect,
  CrossEffect,
  TripleRule,
  QuadRule,
  PentaRule,
} from "@/features/simulator/types";
import {
  equipDisplayTypeName,
  rangeDisplay,
  speedDisplay,
  statValueOrDash,
  groupBy,
} from "@/features/simulator/display-utils";
import {
  normalizeCrossEffects,
  getSingleEntriesForEquip,
  getCrossEntriesForEquip,
  scoreSynergy,
  stackingSynergyRows,
  improvementSynergyRows,
  mergeMultiEntries,
  groupByMultiStat,
  getCompatibilityMeta,
  decodeCombosForDisplay,
  type MultiEntry,
  type MultiGroup,
} from "@/features/simulator/synergy-utils";
import {
  LazyRender,
  ProgressiveGrid,
  WeaponIcon,
  ImageFallbackBox,
  SpecTable,
  SynergyStatInline,
  CompatibilityBadges,
  MultiEntryDisplay,
  SlotUsageBadges,
  DetailTabbedShell,
  SynergyScrollBox,
  type DetailTabItem,
} from "./shared-ui";
import {
  isSpeedEquip,
  resolveShipSpeedSynergies,
  summarizeSpeedComboItems,
} from "@/features/simulator/soku-speed-utils";
import { DataCollectionNotice } from "@/components/common/solid/DataCollectionNotice";
import { useStore } from "@nanostores/solid";
import { simulatorSearchQuery } from "@/features/simulator/state";

function EquipDetailPanel(props: {
  equip: MstSlotItemData;
  onOpenShip: (shipId: number) => void;
  onOpenEquip: (equipId: number) => void;
  expandSynergyShips: boolean;
  expandMultiSynergy: boolean;
  expandCompatibleShips: boolean;
  showMultiSynergy: boolean;
}): JSX.Element {
  const searchQuery = useStore(simulatorSearchQuery);

  const [isSynergiesReady, setIsSynergiesReady] = createSignal(false);
  createEffect(() => {
    props.equip; // Track equip changes
    setIsSynergiesReady(false);
    const rafId = requestAnimationFrame(() => {
      setIsSynergiesReady(true);
    }); // Yield 1 frame to paint equip header first, then compute & hydrate in background
    onCleanup(() => {
      cancelAnimationFrame(rafId);
    });
  });

  const equipSynergyShips = createMemo(() => {
    if (!isSynergiesReady()) return [];
    const effects = getSlotItemEffects();
    if (!effects)
      return [] as Array<{
        ship: MstShipData;
        base: Record<string, number> | null;
        star10: Record<string, number> | null;
        transitions: Array<[number, Record<string, number>]> | null;
        c2: Record<string, number> | null;
        c3: Record<string, number> | null;
        partners: Array<{
          equip: MstSlotItemData;
          stats: Record<string, number>;
          placements?: Array<{ normal: number; exslot: number }>;
        }>;
      }>;

    const singleEntries = getSingleEntriesForEquip(effects, props.equip.id);
    const crossEntries = getCrossEntriesForEquip(effects, props.equip.id);

    const rows: Array<{
      ship: MstShipData;
      base: Record<string, number> | null;
      star10: Record<string, number> | null;
      transitions: Array<[number, Record<string, number>]> | null;
      c2: Record<string, number> | null;
      c3: Record<string, number> | null;
      partners: Array<{
        equip: MstSlotItemData;
        stats: Record<string, number>;
        placements?: Array<{ normal: number; exslot: number }>;
      }>;
    }> = [];

    const allShips = Object.values(getMasterShips()).filter(
      (ship) => ship.id < ENEMY_ID_THRESHOLD,
    );

    const resolvePartnerEquip = (entry: CrossEffect): MstSlotItemData | null => {
      const partnerId =
        entry.items[0] === props.equip.id ? entry.items[1] : entry.items[0];
      const partnerEquip = getMasterSlotItem(partnerId);
      if (!partnerEquip || partnerEquip.id >= ENEMY_ID_THRESHOLD) {
        return null;
      }
      return partnerEquip;
    };

    const singleAppliesToShip = (entry: EquipEffect, ship: MstShipData): boolean => {
      if (Array.isArray(entry.ships) && entry.ships.length > 0) {
        return entry.ships.includes(ship.id);
      }
      return true;
    };

    const crossAppliesToShip = (entry: CrossEffect, ship: MstShipData): boolean => {
      if (Array.isArray(entry.ships) && entry.ships.length > 0) {
        return entry.ships.includes(ship.id);
      }
      const partnerEquip = resolvePartnerEquip(entry);
      if (!partnerEquip) return false;
      return true;
    };

    const relevantShipIds = new Set<number>();
    for (const entry of singleEntries) {
      if (Array.isArray(entry.ships) && entry.ships.length > 0) {
        for (const id of entry.ships) {
          if (id < ENEMY_ID_THRESHOLD) relevantShipIds.add(id);
        }
      } else {
        for (const ship of allShips) {
          relevantShipIds.add(ship.id);
        }
      }
    }
    for (const entry of crossEntries) {
      if (Array.isArray(entry.ships) && entry.ships.length > 0) {
        for (const id of entry.ships) {
          if (id < ENEMY_ID_THRESHOLD) relevantShipIds.add(id);
        }
      } else {
        const partnerEquip = resolvePartnerEquip(entry);
        if (!partnerEquip) continue;
        for (const ship of allShips) {
          relevantShipIds.add(ship.id);
        }
      }
    }

    for (const shipId of relevantShipIds) {
      if (shipId >= ENEMY_ID_THRESHOLD) continue;
      const ship = getMasterShip(shipId);
      if (!ship) continue;

      const single = singleEntries.find((entry) => singleAppliesToShip(entry, ship));
      const partners = crossEntries
        .filter((entry) => crossAppliesToShip(entry, ship))
        .map((entry) => {
          const partnerEquip = resolvePartnerEquip(entry);
          if (
            !partnerEquip ||
            partnerEquip.id >= ENEMY_ID_THRESHOLD ||
            scoreSynergy(entry.synergy) === 0
          )
            return null;
          return { equip: partnerEquip, stats: entry.synergy };
        })
        .filter(
          (x): x is { equip: MstSlotItemData; stats: Record<string, number> } =>
            x != null,
        )
        .sort((a, b) => {
          const ta = a.equip.type?.[3] ?? 0;
          const tb = b.equip.type?.[3] ?? 0;
          return ta !== tb
            ? ta - tb
            : scoreSynergy(b.stats) - scoreSynergy(a.stats);
        });

      const hasSingle =
        single &&
        (scoreSynergy(single.b) > 0 ||
          scoreSynergy(single.l) > 0 ||
          scoreSynergy(single.c2) > 0 ||
          scoreSynergy(single.c3) > 0);
      if (!hasSingle && partners.length === 0) continue;

      rows.push({
        ship,
        base: single?.b ?? null,
        star10: single?.l ?? null,
        transitions: single?.i ?? null,
        c2: single?.c2 ?? null,
        c3: single?.c3 ?? null,
        partners,
      });
    }

    rows.sort(
      (a, b) => (a.ship.sort_id ?? a.ship.id) - (b.ship.sort_id ?? b.ship.id),
    );
    return rows;
  });

  /** Triple / quad rules that include this equipment, grouped by combo. */
  const equipMultiSynergies = createMemo(() => {
    if (!isSynergiesReady())
      return {
        triple: [] as MultiGroup[],
        quad: [] as MultiGroup[],
        penta: [] as MultiGroup[],
      };
    const effects = getSlotItemEffects();
    const equipId = props.equip.id;
    if (!effects)
      return {
        triple: [] as MultiGroup[],
        quad: [] as MultiGroup[],
        penta: [] as MultiGroup[],
      };

    const buildEquipEntries = (
      rules: Array<TripleRule | QuadRule | PentaRule> | undefined,
      indices: number[] | undefined,
      comboSize: number,
    ): MultiEntry[] => {
      if (!rules) return [];
      const seenCombos = new Set<string>();
      const all: MultiEntry[] = [];
      const candidateIndices =
        indices && indices.length > 0
          ? indices
          : rules.map((_, index) => index);

      for (const idx of candidateIndices) {
        const rule = rules[idx];
        if (!rule) continue;
        if (rule.cancels_single && Object.values(rule.synergy).some((v) => v < 0)) {
          continue;
        }

        if (rule.category_pools) {
          if (scoreSynergy(rule.synergy) === 0) continue;
          if (!rule.category_pools.some((pool) => pool.includes(equipId))) {
            continue;
          }
          const pools = rule.category_pools.map((p) =>
            p
              .map((id) => getMasterSlotItem(id))
              .filter(
                (it): it is MstSlotItemData =>
                  it != null && it.id < ENEMY_ID_THRESHOLD,
              )
              .sort((a, b) => (a.type?.[3] ?? 0) - (b.type?.[3] ?? 0)),
          );
          if (pools.some((p) => p.length === 0)) continue;
          all.push({
            kind: "category",
            pools,
            cancels_single: !!rule.cancels_single,
            correction: rule.synergy,
            ships: rule.ships,
            ...(rule.suppressed_components !== undefined
              ? { suppressed_components: rule.suppressed_components }
              : {}),
            ...(rule.placements !== undefined ? { placements: rule.placements } : {}),
          });
        } else if (rule.item_pool) {
          if (scoreSynergy(rule.synergy) === 0) continue;
          if (!rule.item_pool.includes(equipId)) continue;
          const pool = rule.item_pool
            .map((id) => getMasterSlotItem(id))
            .filter(
              (it): it is MstSlotItemData =>
                it != null && it.id < ENEMY_ID_THRESHOLD,
            )
            .sort((a, b) => (a.type?.[3] ?? 0) - (b.type?.[3] ?? 0));
          if (pool.length < comboSize) continue;
          all.push({
            kind: "pool",
            pool,
            comboSize,
            cancels_single: !!rule.cancels_single,
            correction: rule.synergy,
            ships: rule.ships,
            ...(rule.suppressed_components !== undefined
              ? { suppressed_components: rule.suppressed_components }
              : {}),
            ...(rule.placements !== undefined ? { placements: rule.placements } : {}),
          });
        } else if (rule.implicants) {
          if (scoreSynergy(rule.synergy) === 0) continue;
          for (const implicant of rule.implicants) {
            if (!implicant.some(p => p.includes(equipId))) continue;
            const pools = implicant.map((p) =>
              p.map((id) => getMasterSlotItem(id)).filter((it): it is MstSlotItemData => it != null && it.id < ENEMY_ID_THRESHOLD).sort((a, b) => (a.type?.[3] ?? 0) - (b.type?.[3] ?? 0))
            );
            if (pools.some((p) => p.length === 0)) continue;
            all.push({
              kind: "category",
              pools,
              cancels_single: !!rule.cancels_single,
              correction: rule.synergy,
              ships: rule.ships,
              ...(rule.suppressed_components !== undefined
                ? { suppressed_components: rule.suppressed_components }
                : {}),
              ...(rule.placements !== undefined ? { placements: rule.placements } : {}),
            });
          }
        } else if (rule.fixed_items && rule.free_pool) {
          const fixed = rule.fixed_items
            .map((id) => getMasterSlotItem(id))
            .filter(
              (it): it is MstSlotItemData =>
                it != null && it.id < ENEMY_ID_THRESHOLD,
            )
            .sort((a, b) => (a.type?.[3] ?? 0) - (b.type?.[3] ?? 0));
          const freePool = rule.free_pool
            .map((id) => getMasterSlotItem(id))
            .filter(
              (it): it is MstSlotItemData =>
                it != null && it.id < ENEMY_ID_THRESHOLD,
            )
            .sort((a, b) => (a.type?.[3] ?? 0) - (b.type?.[3] ?? 0));
          const allPoolIds = [...rule.fixed_items, ...rule.free_pool];
          if (scoreSynergy(rule.synergy) === 0) continue;
          if (!allPoolIds.includes(equipId)) continue;
          const pool = [...fixed, ...freePool];
          if (pool.length < comboSize) continue;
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
            ships: rule.ships,
            ...(rule.suppressed_components !== undefined
              ? { suppressed_components: rule.suppressed_components }
              : {}),
            ...(rule.placements !== undefined ? { placements: rule.placements } : {}),
          });
        } else {
          // Explicit combos: decode all, filter those containing this equip
          const combos = decodeCombosForDisplay(rule, comboSize);
          for (const comboIds of combos) {
            if (!comboIds.includes(equipId)) continue;
            const key = comboIds
              .slice()
              .sort((a, b) => a - b)
              .join(":");
            if (seenCombos.has(key)) continue;
            seenCombos.add(key);
            const items = comboIds.map((id) => getMasterSlotItem(id));
            if (items.some((it) => !it || it.id >= ENEMY_ID_THRESHOLD))
              continue;

            items.sort((a, b) => (a!.type?.[3] ?? 0) - (b!.type?.[3] ?? 0));
            if (scoreSynergy(rule.synergy) === 0) continue;
            all.push({
              kind: "combo",
              combo: items as MstSlotItemData[],
              cancels_single: !!rule.cancels_single,
              netStats: rule.synergy,
              ships: rule.ships,
              ...(rule.suppressed_components !== undefined
                ? { suppressed_components: rule.suppressed_components }
                : {}),
              ...(rule.placements !== undefined ? { placements: rule.placements } : {}),
            });
          }
        }
      }
      return all;
    };

    const triple = groupByMultiStat(
      mergeMultiEntries(
        buildEquipEntries(
          effects.triple_rules,
          effects.triple_rules_equip_index?.[String(equipId)],
          3,
        ),
      ),
    );
    const quad = groupByMultiStat(
      mergeMultiEntries(
        buildEquipEntries(
          effects.quad_rules,
          effects.quad_rules_equip_index?.[String(equipId)],
          4,
        ),
      ),
    );
    const penta = groupByMultiStat(
      mergeMultiEntries(
        buildEquipEntries(
          effects.penta_rules,
          effects.penta_rules_equip_index?.[String(equipId)],
          5,
        ),
      ),
    );
    return { triple, quad, penta };
  });

  const rawCompatibleShips = createMemo(() => {
    if (!isSynergiesReady()) return [];
    const ships = Object.values(getMasterShips())
      .filter((ship) => ship.id < ENEMY_ID_THRESHOLD)
      .sort((a, b) => (a.sort_id ?? a.id) - (b.sort_id ?? b.id));

    const rows = ships
      .map((ship) => ({
        ship,
        compat: getCompatibilityMeta(ship, props.equip),
      }))
      .filter(
        (row) => row.compat.normalSlots.length > 0 || row.compat.exslot != null,
      );

    return groupBy(
      rows,
      (row) => STYPE_NAMES[row.ship.stype] ?? `艦種${row.ship.stype}`,
    );
  });

  const compatibleShips = createMemo(() => {
    const groups = rawCompatibleShips();
    const q = searchQuery().trim().toLowerCase();
    if (!q) return groups;

    return groups
      .map((group) => {
        if (group.key.toLowerCase().includes(q)) return group;
        const filteredItems = group.items.filter(
          (item) =>
            item.ship.name.toLowerCase().includes(q) ||
            String(item.ship.id).includes(q),
        );
        return {
          key: group.key,
          items: filteredItems,
        };
      })
      .filter((group) => group.items.length > 0);
  });

  type EquipMobShipEntry = {
    ship: MstShipData;
    single: { before: number; after: number; minLevel?: number; isProvisional?: boolean } | null;
    partners: Array<{
      equip: MstSlotItemData;
      selfMinLevel?: number;
      comboItems?: Array<{ equip: MstSlotItemData; count: number; minLevel?: number }>;
      before: number;
      after: number;
      isProvisional?: boolean;
      placements?: Array<{ normal: number; exslot: number }>;
    }>;
    isProvisional?: boolean;
  };

  const [ready, setReady] = createSignal(false);
  createEffect(() => {
    if (isSynergiesReady()) {
      const timer = setTimeout(() => setReady(true), 0);
      onCleanup(() => clearTimeout(timer));
    } else {
      setReady(false);
    }
  });

  const equipMobilitySynergies = createMemo(() => {
    if (!ready()) return { speedEntries: [], rangeEntries: [] };
    const effects = getSlotItemEffects();
    const equipId = props.equip.id;
    const equipLeng = Number(props.equip.leng ?? 0);

    const speedMap = new Map<number, EquipMobShipEntry>();
    const rangeMap = new Map<number, EquipMobShipEntry>();

    const getOrCreate = (
      map: Map<number, EquipMobShipEntry>,
      ship: MstShipData,
    ): EquipMobShipEntry => {
      let e = map.get(ship.id);
      if (!e) {
        e = { ship, single: null, partners: [] };
        map.set(ship.id, e);
      }
      return e;
    };

    if (!effects) return { speedEntries: [], rangeEntries: [] };

    const singleEntries = getSingleEntriesForEquip(effects, equipId);

    // Cross entries involving this equip
    const crossEntriesByPartner: Array<{
      partnerId: number;
      entry: CrossEffect;
    }> = [];
    const crossEntries = getCrossEntriesForEquip(effects, equipId);
    for (const entry of crossEntries) {
      const partnerId =
        entry.items[0] === equipId ? entry.items[1] : entry.items[0];
      crossEntriesByPartner.push({ partnerId, entry });
    }

    // ── Speed synergy — filtered to 機関部強化 (type[2] === 17), observed with provisional fallback ──
    if (isSpeedEquip(props.equip)) {
      const speedData = getSokuSpeedData();
      const isEquipUsable = (ship: MstShipData, equip: MstSlotItemData) => {
        const compat = getCompatibilityMeta(ship, equip);
        return compat.normalSlots.length > 0 || compat.exslot != null;
      };

      for (const ship of Object.values(getMasterShips())) {
        if (ship.id >= ENEMY_ID_THRESHOLD) continue;
        if (!isEquipUsable(ship, props.equip)) continue;

        const resolved = resolveShipSpeedSynergies(
          ship,
          speedData,
          (id) => getMasterSlotItem(id),
          isEquipUsable,
        );
        const matchingCombos = resolved.combos.filter((combo) =>
          combo.itemIds.includes(equipId),
        );
        if (matchingCombos.length === 0) continue;

        const e = getOrCreate(speedMap, ship);
        e.isProvisional = resolved.isProvisional;

        for (const combo of matchingCombos) {
          const withoutOneSelf = [...combo.requirements];
          const selfIdx = withoutOneSelf.findIndex((r) => r.id === equipId);
          const selfReq = selfIdx !== -1 ? withoutOneSelf.splice(selfIdx, 1)[0] : undefined;
          const selfMinLevel = selfReq?.minLevel ?? 0;

          if (withoutOneSelf.length === 0) {
            if (!e.single || combo.after > e.single.after) {
              e.single = {
                before: combo.before,
                after: combo.after,
                minLevel: selfMinLevel,
                isProvisional: combo.isProvisional,
              };
            }
          } else {
            const partnerSummary = summarizeSpeedComboItems(
              withoutOneSelf,
              (id) => getMasterSlotItem(id),
            );
            const firstPartner = partnerSummary[0]?.equip;
            if (!firstPartner) continue;
            const comboSig = `${selfMinLevel}|${withoutOneSelf
              .map((r) => `${r.id}@${r.minLevel}`)
              .join(",")}:${combo.after}`;
            const alreadyAdded = e.partners.some((p) => {
              const existingSig = `${p.selfMinLevel ?? 0}|${(p.comboItems
                ? p.comboItems.flatMap((ci) =>
                    Array.from(
                      { length: ci.count },
                      () => `${ci.equip.id}@${ci.minLevel ?? 0}`,
                    ),
                  )
                : [`${p.equip.id}@0`]
              ).join(",")}:${p.after}`;
              return existingSig === comboSig;
            });
            if (!alreadyAdded) {
              e.partners.push({
                equip: firstPartner,
                selfMinLevel,
                comboItems: partnerSummary,
                before: combo.before,
                after: combo.after,
                isProvisional: combo.isProvisional,
              });
            }
          }
        }
      }
    }

    // ── Range synergy ──
    const singleLengByShip = new Map<number, number>();
    for (const entry of singleEntries) {
      const maxLeng = Math.max(
        entry.b?.["leng"] ?? 0,
        entry.l?.["leng"] ?? 0,
        entry.c2?.["leng"] ?? 0,
        entry.c3?.["leng"] ?? 0,
      );
      if (maxLeng === 0) continue;
      for (const shipId of entry.ships) {
        const cur = singleLengByShip.get(shipId) ?? 0;
        if (maxLeng > cur) singleLengByShip.set(shipId, maxLeng);
      }
    }
    for (const [shipId, bonus] of singleLengByShip) {
      const ship = getMasterShip(shipId);
      if (!ship || ship.id >= ENEMY_ID_THRESHOLD) continue;
      const after = Math.max(ship.leng, equipLeng) + bonus;
      if (after === ship.leng) continue;
      const e = getOrCreate(rangeMap, ship);
      if (!e.single) e.single = { before: ship.leng, after };
    }
    for (const { partnerId, entry } of crossEntriesByPartner) {
      const leng = entry.synergy["leng"] ?? 0;
      if (leng === 0) continue;
      const partner = getMasterSlotItem(partnerId);
      if (!partner || partner.id >= ENEMY_ID_THRESHOLD) continue;
      for (const shipId of entry.ships) {
        const ship = getMasterShip(shipId);
        if (!ship || ship.id >= ENEMY_ID_THRESHOLD) continue;
        const after =
          Math.max(ship.leng, equipLeng, Number(partner.leng ?? 0)) + leng;
        if (after === ship.leng) continue;
        const e = getOrCreate(rangeMap, ship);
        if (!e.partners.some((p) => p.equip.id === partner.id)) {
          e.partners.push({
            equip: partner,
            before: ship.leng,
            after,
            ...(entry.placements !== undefined
              ? { placements: entry.placements }
              : {}),
          });
        }
      }
    }
    const allSingleLengEntries: Array<{ equipId: number; entry: EquipEffect; maxLeng: number }> = [];
    if (effects.effect_rules) {
      for (const rule of effects.effect_rules) {
        const maxLeng = Math.max(
          rule.b?.["leng"] ?? 0,
          rule.l?.["leng"] ?? 0,
          rule.c2?.["leng"] ?? 0,
          rule.c3?.["leng"] ?? 0,
        );
        if (maxLeng === 0) continue;
        for (const itemId of rule.items) {
           allSingleLengEntries.push({ equipId: itemId, entry: rule, maxLeng });
        }
      }
    }

    for (const [shipId, thisBonus] of singleLengByShip) {
      const ship = getMasterShip(shipId);
      if (!ship || ship.id >= ENEMY_ID_THRESHOLD) continue;
      const thisAfter = Math.max(ship.leng, equipLeng) + thisBonus;

      for (const { equipId: otherEquipId, entry: otherEntry, maxLeng: otherMaxLeng } of allSingleLengEntries) {
        if (otherEquipId === equipId) continue;
        if (!otherEntry.ships.includes(shipId)) continue;
        
        const otherEquip = getMasterSlotItem(otherEquipId);
        if (!otherEquip || otherEquip.id >= ENEMY_ID_THRESHOLD) continue;

        const pairKey = `${Math.min(equipId, otherEquipId)}:${Math.max(equipId, otherEquipId)}`;
        const crossEntryLocal = effects.cross_rules_equip_index
          ? crossEntries.find(
              (e) =>
                (e.items[0] === otherEquipId || e.items[1] === otherEquipId) &&
                e.ships.includes(shipId),
            )
          : normalizeCrossEffects(effects)[pairKey]?.find((e) =>
              e.ships.includes(shipId),
            );
        const crossLeng = crossEntryLocal?.synergy["leng"] ?? 0;
        const effectiveBase = Math.max(
          ship.leng,
          equipLeng,
          Number(otherEquip.leng ?? 0),
        );
        const combinedAfter =
          effectiveBase + thisBonus + otherMaxLeng + crossLeng;
        const otherAfter =
          Math.max(ship.leng, Number(otherEquip.leng ?? 0)) + otherMaxLeng;
        if (combinedAfter <= Math.max(thisAfter, otherAfter)) continue;

        const e = getOrCreate(rangeMap, ship);
        if (!e.partners.some((p) => p.equip.id === otherEquip.id)) {
          e.partners.push({
            equip: otherEquip,
            before: ship.leng,
            after: combinedAfter,
          });
        }
      }
    }

    const sortFn = (a: EquipMobShipEntry, b: EquipMobShipEntry) =>
      (a.ship.sort_id ?? a.ship.id) - (b.ship.sort_id ?? b.ship.id);
    const speedEntries = [...speedMap.values()].sort(sortFn);
    const rangeEntries = [...rangeMap.values()].sort(sortFn);
    return { speedEntries, rangeEntries };
  });

  type EquipDetailTab =
    | "compatible"
    | "synergy"
    | "speed"
    | "range"
    | "triple"
    | "quad"
    | "penta";

  const [activeTab, setActiveTab] = createSignal<EquipDetailTab>("compatible");

  createEffect(() => {
    if (
      !props.showMultiSynergy &&
      (activeTab() === "triple" ||
        activeTab() === "quad" ||
        activeTab() === "penta")
    ) {
      setActiveTab("compatible");
    }
  });

  const detailTabs = createMemo<DetailTabItem<EquipDetailTab>[]>(() => {
    const synReady = isSynergiesReady();
    const mobReady = ready();
    const compatCount = compatibleShips().reduce(
      (acc, g) => acc + g.items.length,
      0,
    );
    const multi = equipMultiSynergies();
    const sumEntries = (groups: MultiGroup[]) =>
      groups.reduce((acc, g) => acc + g.entries.length, 0);

    const tabs: DetailTabItem<EquipDetailTab>[] = [
      { id: "compatible", label: "装備可能艦", title: "装備可能な艦", count: compatCount, loading: !synReady },
      { id: "synergy", label: "シナジー艦", title: "この装備のシナジー対象艦", count: equipSynergyShips().length, loading: !synReady },
      { id: "speed", label: "速力", title: "この装備の速力シナジー対象艦", count: equipMobilitySynergies().speedEntries.length, loading: !mobReady },
      { id: "range", label: "射程", title: "この装備の射程シナジー対象艦", count: equipMobilitySynergies().rangeEntries.length, loading: !mobReady },
    ];
    if (props.showMultiSynergy) {
      tabs.push(
        { id: "triple", label: "3装備", title: "3装備シナジー", count: sumEntries(multi.triple), loading: !synReady },
        { id: "quad", label: "4装備", title: "4装備シナジー", count: sumEntries(multi.quad), loading: !synReady },
        { id: "penta", label: "5装備", title: "5装備シナジー", count: sumEntries(multi.penta), loading: !synReady },
      );
    }
    return tabs;
  });

  const isActiveTabExpanded = createMemo(() => {
    const t = activeTab();
    if (t === "compatible") return props.expandCompatibleShips;
    if (t === "synergy" || t === "speed" || t === "range") return props.expandSynergyShips;
    return props.expandMultiSynergy;
  });

  const specRows = createMemo<Array<[label: string, value: string | number]>>(
    () => {
      const rows: Array<[label: string, value: string | number]> = [
        ["ID", props.equip.id],
        ["種別", equipDisplayTypeName(props.equip)],
        ["射程", rangeDisplay(props.equip.leng)],
        ["半径", statValueOrDash(props.equip.distance)],
        ["火力", statValueOrDash(props.equip.houg)],
        ["雷装", statValueOrDash(props.equip.raig)],
        ["対空", statValueOrDash(props.equip.tyku)],
        ["対潜", statValueOrDash(props.equip.tais)],
        ["爆装", statValueOrDash(props.equip.baku)],
        ["索敵", statValueOrDash(props.equip.saku)],
        ["命中", statValueOrDash(props.equip.houm)],
        ["装甲", statValueOrDash(props.equip.souk)],
        ["回避", statValueOrDash(props.equip.kaih)],
      ];
      return rows;
    },
  );

  return (
    <article class="rounded-xl border border-base-300/70 bg-base-100 shadow-sm overflow-x-clip">
      <div class="px-4 py-3 border-b border-base-200 bg-linear-to-r from-accent/10 to-transparent">
        <h2 class="font-semibold">装備詳細</h2>
      </div>

      <div class="p-4 space-y-4">
        <div class="grid grid-cols-1 xl:grid-cols-[minmax(18rem,22rem)_minmax(0,1fr)] gap-4 items-stretch">
          <div class="relative rounded-xl border border-base-300/70 bg-linear-to-b from-base-200 to-base-100 p-3 min-h-64 h-full xl:max-w-sm flex items-end justify-center overflow-hidden">
            <ImageFallbackBox
              src={equipImageUrl(props.equip.id, { f: "auto" })}
              alt={props.equip.name}
              class="w-full h-56"
              objectClass="w-full h-full object-contain object-center"
              fallbackText="No Image"
              loading={undefined}
              fetchpriority="high"
            />
            <span class="absolute top-3 left-3 inline-flex h-7 items-center justify-center rounded bg-base-100/92 border border-base-300/70 px-1.5 shadow-sm">
              <WeaponIcon iconNum={props.equip.type?.[3] ?? 0} />
            </span>
          </div>
          <div class="min-w-0 h-full flex flex-col gap-3">
            <h3 class="text-2xl font-bold leading-tight">{props.equip.name}</h3>
            <div class="mt-auto">
              <SpecTable rows={specRows()} />
            </div>
          </div>
        </div>

        <Show when={searchQuery().trim()}>
          <div class="flex items-center justify-between px-3 py-2 bg-primary/10 border border-primary/25 rounded-xl text-xs text-primary transition-all">
            <div class="flex items-center gap-2 flex-wrap">
              <span class="badge badge-primary badge-sm font-semibold">絞り込み中</span>
              <span>
                「<strong>{searchQuery().trim()}</strong>」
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
          ariaLabel="装備詳細セクション切り替え"
          expanded={isActiveTabExpanded()}
        >
        <div class="flex-1 min-h-0 flex flex-col">
        <Show
          when={isSynergiesReady()}
          fallback={
            <div class="flex-1 flex flex-col items-center justify-center py-12 text-base-content/50">
              <span class="loading loading-spinner loading-md mb-2"></span>
              <p>装備条件とシナジーデータを計算・描画しています...</p>
            </div>
          }
        >
          <section class={activeTab() === "compatible" ? "flex-1 min-h-0 flex flex-col" : "hidden"}>
            <Show
              when={compatibleShips().length > 0}
              fallback={
                <div class="flex-1 flex items-center justify-center rounded-lg border border-dashed border-base-300 px-3 py-6 text-sm text-base-content/50 text-center">
                  装備可能な艦はありません
                </div>
              }
            >
              <SynergyScrollBox
                id="equip-detail-compatible-list"
                title="装備可能な艦"
                subtitle="補強増設の装備条件は表示しています。改修値が必要な条件は「補強枠条件」に併記します。"
                expanded={props.expandCompatibleShips}
                contentClass="space-y-3"
              >
                <For each={compatibleShips()}>
                  {(group) => (
                    <LazyRender>
                    <div>
                      <h6 class="text-xs font-semibold text-base-content/60 mb-1.5 px-1">
                        {group.key}
                      </h6>
                      <ProgressiveGrid data={group.items} class="grid grid-cols-1 sm:grid-cols-2 2xl:grid-cols-4 gap-2">
                          {(row) => {
                            return (
                              <button
                                class="w-full flex items-center gap-2 text-left rounded-lg border border-base-300/70 hover:border-primary/45 p-2 bg-base-100/50 transition"
                                onClick={() => props.onOpenShip(row.ship.id)}
                                title={row.ship.name}
                              >
                                <ImageFallbackBox
                                  src={bannerUrl(row.ship.id, { f: "auto" })}
                                  alt={row.ship.name}
                                  class="w-20 h-6 rounded shrink-0"
                                  fallbackText="No Image"
                                  loading="lazy"
                                />
                                <span class="text-sm font-medium truncate flex-1">
                                  {row.ship.name}
                                </span>
                                <CompatibilityBadges
                                  normalSlots={row.compat.normalSlots}
                                  slotCount={row.ship.slot_num}
                                  exslot={row.compat.exslot}
                                />
                              </button>
                            );
                          }}
                        </ProgressiveGrid>
                    </div>
                    </LazyRender>
                  )}
                </For>
              </SynergyScrollBox>
            </Show>
          </section>

          <div class={activeTab() === "compatible" ? "hidden" : "flex-1 min-h-0 flex flex-col"}>
            <section class={activeTab() === "synergy" ? "flex-1 min-h-0 flex flex-col" : "hidden"}>
            <Show
              when={equipSynergyShips().length > 0}
              fallback={
                <div class="flex-1 flex items-center justify-center rounded-lg border border-dashed border-base-300 px-3 py-6 text-sm text-base-content/50 text-center">
                  この装備に設定されたシナジー対象艦はありません
                </div>
              }
            >
              <SynergyScrollBox
                id="equip-detail-synergy-ships-list"
                title="この装備のシナジー対象艦"
                expanded={props.expandSynergyShips}
                contentClass="space-y-3"
              >
                  <For
                    each={(() => {
                      const rows = equipSynergyShips();
                      const grouped = new Map<number, typeof rows>();
                      for (const r of rows) {
                        if (!grouped.has(r.ship.stype))
                          grouped.set(r.ship.stype, []);
                        grouped.get(r.ship.stype)!.push(r);
                      }
                      return Array.from(grouped.entries())
                        .sort(([a], [b]) => a - b)
                        .map(([k, v]) => ({ stype: k, rows: v }));
                    })()}
                  >
                    {({ stype, rows }) => (
                      <LazyRender>
                      <div>
                        <h6 class="text-xs font-semibold text-base-content/60 mb-1.5 px-1">
                          {STYPE_NAMES[stype] ?? "不明"}{" "}
                          <span class="font-normal text-base-content/60">
                            （{rows.length}件）
                          </span>
                        </h6>
                        <ProgressiveGrid class="grid grid-cols-1 sm:grid-cols-2 2xl:grid-cols-4 gap-2" data={rows}>
                            {(row) => (
                              <div class="w-full flex flex-col rounded-lg border border-base-300/70 p-2 bg-base-100/50 space-y-1">
                                <button
                                  class="flex items-center gap-2 min-w-0 w-full text-left hover:underline"
                                  onClick={() => props.onOpenShip(row.ship.id)}
                                  title={row.ship.name}
                                >
                                  <ImageFallbackBox
                                    src={bannerUrl(row.ship.id, { f: "auto" })}
                                    alt={row.ship.name}
                                    class="w-20 h-6 rounded shrink-0"
                                    fallbackText="No Image"
                                    loading="lazy"
                                  />
                                  <span class="text-sm font-medium truncate">
                                    {row.ship.name}
                                  </span>
                                </button>

                                <Show
                                  when={
                                    row.base != null &&
                                    scoreSynergy(row.base ?? undefined) > 0
                                  }
                                >
                                  <div class="text-xs text-base-content/70 inline-flex items-center h-5">
                                    単体シナジー
                                  </div>
                                  <SynergyStatInline stats={row.base!} />
                                </Show>
                                <For
                                  each={improvementSynergyRows(
                                    row.star10,
                                    row.transitions,
                                  )}
                                >
                                  {(improvementRow) => (
                                    <>
                                      <div class="mt-1 text-xs text-base-content/70 inline-flex items-center h-5">
                                        {improvementRow.label}
                                      </div>
                                      <SynergyStatInline stats={improvementRow.stats} />
                                    </>
                                  )}
                                </For>
                                <For each={stackingSynergyRows(row.c2, row.c3)}>
                                  {(stackRow) => (
                                    <>
                                      <div class="mt-1 text-xs text-base-content/70 inline-flex items-center h-5">
                                        {stackRow.label}
                                      </div>
                                      <SynergyStatInline
                                        stats={stackRow.stats}
                                      />
                                    </>
                                  )}
                                </For>

                                <Show when={row.partners.length > 0}>
                                  <div class="mt-2 pt-2 border-t border-base-200/60 w-full flex flex-col">
                                    <div class="text-xs font-medium text-base-content/60 mb-1 px-0.5">
                                      他装備組み合わせ
                                    </div>
                                    <div class="space-y-1.5">
                                    <For each={row.partners.slice(0, 8)}>
                                      {(partner) => (
                                        <div class="rounded border border-base-300/70 p-1.5">
                                          <div class="flex flex-wrap items-center gap-1.5 text-xs text-base-content/70">
                                            <button
                                              class="inline-flex items-center gap-1 min-w-0 hover:underline text-primary font-bold transition-colors"
                                              onClick={() =>
                                                props.onOpenEquip(
                                                  props.equip.id,
                                                )
                                              }
                                              title={props.equip.name}
                                            >
                                              <span class="inline-flex w-5 h-5 items-center justify-center rounded bg-base-200/70 shrink-0">
                                                <WeaponIcon
                                                  iconNum={
                                                    props.equip.type?.[3] ?? 0
                                                  }
                                                />
                                              </span>
                                              <span class="truncate max-w-full">
                                                {props.equip.name}
                                              </span>
                                            </button>
                                            <span>+</span>
                                            <button
                                              class={`inline-flex items-center gap-1 min-w-0 hover:underline transition-colors ${partner.equip.id === props.equip.id ? "text-primary font-bold" : ""}`}
                                              onClick={() =>
                                                props.onOpenEquip(
                                                  partner.equip.id,
                                                )
                                              }
                                              title={partner.equip.name}
                                            >
                                              <span class="inline-flex w-5 h-5 items-center justify-center rounded bg-base-200/70 shrink-0">
                                                <WeaponIcon
                                                  iconNum={
                                                    partner.equip.type?.[3] ?? 0
                                                  }
                                                />
                                              </span>
                                              <span class="truncate max-w-full">
                                                {partner.equip.name}
                                              </span>
                                            </button>
                                          </div>
                                          <SlotUsageBadges placements={partner.placements} />
                                          <SynergyStatInline
                                            stats={partner.stats}
                                          />
                                        </div>
                                      )}
                                    </For>
                                    </div>
                                  </div>
                                </Show>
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
            <section class={activeTab() === "speed" ? "flex-1 min-h-0 flex flex-col gap-2.5" : "hidden"}>
            <Show
              when={ready()}
              fallback={
                <div class="flex-1 flex flex-col items-center justify-center py-8 text-base-content/50">
                  <span class="loading loading-spinner loading-md mb-2"></span>
                </div>
              }
            >
              <Show
                when={equipMobilitySynergies().speedEntries.some(
                  (e) => e.isProvisional,
                )}
              >
                <DataCollectionNotice
                  variant="provisional"
                  compact
                  title="一部または全ての速力データは仮のデータです"
                  description="現在期間の実測速力データが未収集の艦には、機関部強化（タービン・缶）の仮データを表示しています。実測データが集まり次第、自動的に置き換わります。データ収集に協力してみませんか？"
                />
              </Show>
              <Show
                when={equipMobilitySynergies().speedEntries.length > 0}
                fallback={
                  <div class="flex-1 flex items-center justify-center rounded-lg border border-dashed border-base-300 px-3 py-6 text-sm text-base-content/50 text-center">
                    この装備に設定された速力シナジー対象艦はありません
                  </div>
                }
              >
                <SynergyScrollBox
                  id="equip-detail-speed-synergy-ships-list"
                  title="この装備の速力シナジー対象艦"
                  expanded={props.expandSynergyShips}
                  contentClass="space-y-3"
                >
                    <For
                      each={(() => {
                        const rows = equipMobilitySynergies().speedEntries;
                        const grouped = new Map<number, typeof rows>();
                        for (const r of rows) {
                          if (!grouped.has(r.ship.stype))
                            grouped.set(r.ship.stype, []);
                          grouped.get(r.ship.stype)!.push(r);
                        }
                        return Array.from(grouped.entries())
                          .sort(([a], [b]) => a - b)
                          .map(([k, v]) => ({ stype: k, rows: v }));
                      })()}
                    >
                      {({ stype, rows }) => (
                        <LazyRender>
                        <div>
                          <h6 class="text-xs font-semibold text-base-content/60 mb-1.5 px-1">
                            {STYPE_NAMES[stype] ?? "不明"}{" "}
                            <span class="font-normal text-base-content/60">
                              （{rows.length}件）
                            </span>
                          </h6>
                          <ProgressiveGrid class="grid grid-cols-1 sm:grid-cols-2 2xl:grid-cols-4 gap-2" data={rows}>
                              {(entry) => (
                                <div class="w-full flex flex-col rounded-lg border border-base-300/70 p-2 bg-base-100/50 space-y-1">
                                  <button
                                    class="flex items-center gap-2 min-w-0 w-full text-left hover:underline"
                                    onClick={() =>
                                      props.onOpenShip(entry.ship.id)
                                    }
                                    title={entry.ship.name}
                                  >
                                    <ImageFallbackBox
                                      src={bannerUrl(entry.ship.id, {
                                        f: "auto",
                                      })}
                                      alt={entry.ship.name}
                                      class="w-20 h-6 rounded shrink-0"
                                      fallbackText="No Image"
                                      loading="lazy"
                                    />
                                    <span class="text-sm font-medium truncate">
                                      {entry.ship.name}
                                    </span>
                                  </button>
                                  <Show when={entry.single != null}>
                                    <div class="text-xs text-base-content/70 inline-flex items-center gap-1 h-5">
                                      <span>単体</span>
                                      <Show when={(entry.single!.minLevel ?? 0) > 0}>
                                        <span class="font-mono text-[10px] text-warning font-semibold">
                                          ★{entry.single!.minLevel}+
                                        </span>
                                      </Show>
                                    </div>
                                    <div class="flex flex-wrap items-center gap-1">
                                      <span
                                        class={`badge badge-outline badge-sm font-mono inline-flex items-center leading-none ${
                                          entry.single!.after -
                                            entry.single!.before >
                                          0
                                            ? "border-info/55 text-info"
                                            : "border-error/45 text-error"
                                        }`}
                                      >
                                        速力{" "}
                                        {speedDisplay(entry.single!.before)} →{" "}
                                        {speedDisplay(entry.single!.after)}
                                      </span>
                                    </div>
                                  </Show>
                                  <Show when={entry.partners.length > 0}>
                                  <div class="mt-2 pt-2 border-t border-base-200/60 w-full flex flex-col">
                                    <div class="text-xs font-medium text-base-content/60 mb-1 px-0.5">
                                      他装備組み合わせ
                                    </div>
                                    <div class="space-y-1.5">
                                      <For each={entry.partners.slice(0, 8)}>
                                        {(partner) => (
                                          <div class="rounded border border-base-300/70 p-1.5">
                                            <div class="flex flex-wrap items-center gap-1.5 text-xs text-base-content/70">
                                              <button
                                                class="inline-flex items-center gap-1 min-w-0 hover:underline text-primary font-bold transition-colors"
                                                onClick={() =>
                                                  props.onOpenEquip(
                                                    props.equip.id,
                                                  )
                                                }
                                                title={props.equip.name}
                                              >
                                                <span class="inline-flex w-5 h-5 items-center justify-center rounded bg-base-200/70 shrink-0">
                                                  <WeaponIcon
                                                    iconNum={
                                                      props.equip.type?.[3] ?? 0
                                                    }
                                                  />
                                                </span>
                                                <span class="truncate max-w-full">
                                                  {props.equip.name}
                                                  <Show when={(partner.selfMinLevel ?? 0) > 0}>
                                                    <span class="ml-0.5 font-mono text-[10px] text-warning font-semibold">
                                                      ★{partner.selfMinLevel}+
                                                    </span>
                                                  </Show>
                                                </span>
                                              </button>
                                              <span>+</span>
                                              <Show
                                                when={partner.comboItems && partner.comboItems.length > 0}
                                                fallback={
                                                  <button
                                                    class={`inline-flex items-center gap-1 min-w-0 hover:underline transition-colors ${partner.equip.id === props.equip.id ? "text-primary font-bold" : ""}`}
                                                    onClick={() =>
                                                      props.onOpenEquip(
                                                        partner.equip.id,
                                                      )
                                                    }
                                                    title={partner.equip.name}
                                                  >
                                                    <span class="inline-flex w-5 h-5 items-center justify-center rounded bg-base-200/70 shrink-0">
                                                      <WeaponIcon
                                                        iconNum={
                                                          partner.equip.type?.[3] ??
                                                          0
                                                        }
                                                      />
                                                    </span>
                                                    <span class="truncate max-w-full">
                                                      {partner.equip.name}
                                                    </span>
                                                  </button>
                                                }
                                              >
                                                <For each={partner.comboItems}>
                                                  {(ci, ciIdx) => (
                                                    <>
                                                      <Show when={ciIdx() > 0}>
                                                        <span>+</span>
                                                      </Show>
                                                      <button
                                                        class={`inline-flex items-center gap-1 min-w-0 hover:underline transition-colors ${ci.equip.id === props.equip.id ? "text-primary font-bold" : ""}`}
                                                        onClick={() =>
                                                          props.onOpenEquip(
                                                            ci.equip.id,
                                                          )
                                                        }
                                                        title={ci.equip.name}
                                                      >
                                                        <span class="inline-flex w-5 h-5 items-center justify-center rounded bg-base-200/70 shrink-0">
                                                          <WeaponIcon
                                                            iconNum={
                                                              ci.equip.type?.[3] ??
                                                              0
                                                            }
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
                                            <div class="flex flex-wrap items-center gap-1 mt-1">
                                              <span
                                                class={`badge badge-outline badge-sm font-mono inline-flex items-center leading-none ${
                                                  partner.after -
                                                    partner.before >
                                                  0
                                                    ? "border-info/55 text-info"
                                                    : "border-error/45 text-error"
                                                }`}
                                              >
                                                速力{" "}
                                                {speedDisplay(partner.before)} →{" "}
                                                {speedDisplay(partner.after)}
                                              </span>
                                              <Show when={partner.isProvisional}>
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
                                      </For>
                                    </div>
                                  </div>
                                </Show>
                              </div>
                            )}
                          </ProgressiveGrid>
                        </div>
                        </LazyRender>
                      )}
                    </For>
                </SynergyScrollBox>
              </Show>
            </Show>

            </section>
            <section class={activeTab() === "range" ? "flex-1 min-h-0 flex flex-col" : "hidden"}>
            <Show
              when={ready()}
              fallback={
                <div class="flex-1 flex flex-col items-center justify-center py-8 text-base-content/50">
                  <span class="loading loading-spinner loading-md mb-2"></span>
                </div>
              }
            >
              <Show
                when={equipMobilitySynergies().rangeEntries.length > 0}
                fallback={
                  <div class="flex-1 flex items-center justify-center rounded-lg border border-dashed border-base-300 px-3 py-6 text-sm text-base-content/50 text-center">
                    この装備に設定された射程シナジー対象艦はありません
                  </div>
                }
              >
                <SynergyScrollBox
                  id="equip-detail-range-synergy-ships-list"
                  title="この装備の射程シナジー対象艦"
                  expanded={props.expandSynergyShips}
                  contentClass="space-y-3"
                >
                    <For
                      each={(() => {
                        const rows = equipMobilitySynergies().rangeEntries;
                        const grouped = new Map<number, typeof rows>();
                        for (const r of rows) {
                          if (!grouped.has(r.ship.stype))
                            grouped.set(r.ship.stype, []);
                          grouped.get(r.ship.stype)!.push(r);
                        }
                        return Array.from(grouped.entries())
                          .sort(([a], [b]) => a - b)
                          .map(([k, v]) => ({ stype: k, rows: v }));
                      })()}
                    >
                      {({ stype, rows }) => (
                        <LazyRender>
                        <div>
                          <h6 class="text-xs font-semibold text-base-content/60 mb-1.5 px-1">
                            {STYPE_NAMES[stype] ?? "不明"}{" "}
                            <span class="font-normal text-base-content/60">
                              （{rows.length}件）
                            </span>
                          </h6>
                          <ProgressiveGrid class="grid grid-cols-1 sm:grid-cols-2 2xl:grid-cols-4 gap-2" data={rows}>
                              {(entry) => (
                                <div class="w-full flex flex-col rounded-lg border border-base-300/70 p-2 bg-base-100/50 space-y-1">
                                  <button
                                    class="flex items-center gap-2 min-w-0 w-full text-left hover:underline"
                                    onClick={() =>
                                      props.onOpenShip(entry.ship.id)
                                    }
                                    title={entry.ship.name}
                                  >
                                    <ImageFallbackBox
                                      src={bannerUrl(entry.ship.id, {
                                        f: "auto",
                                      })}
                                      alt={entry.ship.name}
                                      class="w-20 h-6 rounded shrink-0"
                                      fallbackText="No Image"
                                      loading="lazy"
                                    />
                                    <span class="text-sm font-medium truncate">
                                      {entry.ship.name}
                                    </span>
                                  </button>
                                  <Show when={entry.single != null}>
                                    <div class="text-xs text-base-content/70 inline-flex items-center gap-1 h-5">
                                      <span>単体</span>
                                      <Show when={(entry.single!.minLevel ?? 0) > 0}>
                                        <span class="font-mono text-[10px] text-warning font-semibold">
                                          ★{entry.single!.minLevel}+
                                        </span>
                                      </Show>
                                    </div>
                                    <div class="flex flex-wrap items-center gap-1">
                                      <span
                                        class={`badge badge-outline badge-sm font-mono inline-flex items-center leading-none ${
                                          entry.single!.after -
                                            entry.single!.before >
                                          0
                                            ? "border-info/55 text-info"
                                            : "border-error/45 text-error"
                                        }`}
                                      >
                                        射程{" "}
                                        {rangeDisplay(entry.single!.before)} →{" "}
                                        {rangeDisplay(entry.single!.after)}
                                      </span>
                                    </div>
                                  </Show>
                                  <Show when={entry.partners.length > 0}>
                                  <div class="mt-2 pt-2 border-t border-base-200/60 w-full flex flex-col">
                                    <div class="text-xs font-medium text-base-content/60 mb-1 px-0.5">
                                      他装備組み合わせ
                                    </div>
                                    <div class="space-y-1.5">
                                      <For each={entry.partners.slice(0, 8)}>
                                        {(partner) => (
                                          <div class="rounded border border-base-300/70 p-1.5">
                                            <div class="flex flex-wrap items-center gap-1.5 text-xs text-base-content/70">
                                              <button
                                                class="inline-flex items-center gap-1 min-w-0 hover:underline text-primary font-bold transition-colors"
                                                onClick={() =>
                                                  props.onOpenEquip(
                                                    props.equip.id,
                                                  )
                                                }
                                                title={props.equip.name}
                                              >
                                                <span class="inline-flex w-5 h-5 items-center justify-center rounded bg-base-200/70 shrink-0">
                                                  <WeaponIcon
                                                    iconNum={
                                                      props.equip.type?.[3] ?? 0
                                                    }
                                                  />
                                                </span>
                                                <span class="truncate max-w-full">
                                                  {props.equip.name}
                                                  <Show when={(partner.selfMinLevel ?? 0) > 0}>
                                                    <span class="ml-0.5 font-mono text-[10px] text-warning font-semibold">
                                                      ★{partner.selfMinLevel}+
                                                    </span>
                                                  </Show>
                                                </span>
                                              </button>
                                              <span>+</span>
                                              <button
                                                class={`inline-flex items-center gap-1 min-w-0 hover:underline transition-colors ${partner.equip.id === props.equip.id ? "text-primary font-bold" : ""}`}
                                                onClick={() =>
                                                  props.onOpenEquip(
                                                    partner.equip.id,
                                                  )
                                                }
                                                title={partner.equip.name}
                                              >
                                                <span class="inline-flex w-5 h-5 items-center justify-center rounded bg-base-200/70 shrink-0">
                                                  <WeaponIcon
                                                    iconNum={
                                                      partner.equip.type?.[3] ??
                                                      0
                                                    }
                                                  />
                                                </span>
                                                <span class="truncate max-w-full">
                                                  {partner.equip.name}
                                                </span>
                                              </button>
                                            </div>
                                            <div class="flex flex-wrap items-center gap-1 mt-1">
                                              <span
                                                class={`badge badge-outline badge-sm font-mono inline-flex items-center leading-none ${
                                                  partner.after -
                                                    partner.before >
                                                  0
                                                    ? "border-info/55 text-info"
                                                    : "border-error/45 text-error"
                                                }`}
                                              >
                                                射程{" "}
                                                {rangeDisplay(partner.before)} →{" "}
                                                {rangeDisplay(partner.after)}
                                              </span>
                                            </div>
                                          </div>
                                        )}
                                      </For>
                                    </div>
                                  </div>
                                </Show>
                              </div>
                            )}
                          </ProgressiveGrid>
                        </div>
                        </LazyRender>
                      )}
                    </For>
                </SynergyScrollBox>
              </Show>
            </Show>
            </section>

          <Show when={props.showMultiSynergy}>
            <section class={activeTab() === "triple" ? "flex-1 min-h-0 flex flex-col" : "hidden"}>
              <Show
                when={equipMultiSynergies().triple.length > 0}
                fallback={
                  <div class="flex-1 flex items-center justify-center rounded-lg border border-dashed border-base-300 px-3 py-6 text-sm text-base-content/50 text-center">
                    この装備を含む3装備シナジーはありません
                  </div>
                }
              >
                <SynergyScrollBox
                  id="equip-detail-triple-synergy-list"
                  title="3装備シナジー"
                  subtitle="この装備が含まれる3装備の組み合わせ。ステータス種別ごとにグループ表示。"
                  titleClass="font-medium text-base-content"
                  expanded={props.expandMultiSynergy}
                  boxClass="rounded-lg border border-base-300/70 p-3 bg-base-100"
                  contentClass="space-y-4"
                >
                    <For each={equipMultiSynergies().triple}>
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
                                onOpenShip={props.onOpenShip}
                                currentEquipId={props.equip.id}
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
                when={equipMultiSynergies().quad.length > 0}
                fallback={
                  <div class="flex-1 flex items-center justify-center rounded-lg border border-dashed border-base-300 px-3 py-6 text-sm text-base-content/50 text-center">
                    この装備を含む4装備シナジーはありません
                  </div>
                }
              >
                <SynergyScrollBox
                  id="equip-detail-quad-synergy-list"
                  title="4装備シナジー"
                  subtitle="この装備が含まれる4装備の組み合わせ。ステータス種別ごとにグループ表示。"
                  titleClass="font-medium text-base-content"
                  expanded={props.expandMultiSynergy}
                  boxClass="rounded-lg border border-base-300/70 p-3 bg-base-100"
                  contentClass="space-y-4"
                >
                    <For each={equipMultiSynergies().quad}>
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
                                onOpenShip={props.onOpenShip}
                                currentEquipId={props.equip.id}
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
                when={equipMultiSynergies().penta.length > 0}
                fallback={
                  <div class="flex-1 flex items-center justify-center rounded-lg border border-dashed border-base-300 px-3 py-6 text-sm text-base-content/50 text-center">
                    この装備を含む5装備シナジーはありません
                  </div>
                }
              >
                <SynergyScrollBox
                  id="equip-detail-penta-synergy-list"
                  title="5装備シナジー"
                  subtitle="この装備が含まれる5装備の組み合わせ。ステータス種別ごとにグループ表示。"
                  titleClass="font-medium text-base-content"
                  expanded={props.expandMultiSynergy}
                  boxClass="rounded-lg border border-base-300/70 p-3 bg-base-100"
                  contentClass="space-y-4"
                >
                    <For each={equipMultiSynergies().penta}>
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
                                onOpenShip={props.onOpenShip}
                                currentEquipId={props.equip.id}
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
        </Show>
        </div>
        </DetailTabbedShell>
      </div>
    </article>
  );
}

export { EquipDetailPanel };
