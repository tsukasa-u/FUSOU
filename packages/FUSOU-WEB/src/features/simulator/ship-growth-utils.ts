import type { ChartData, ChartDataset } from "chart.js";
/**
 * Shared ship-growth related types and utility functions.
 * Used by both simulator-details-catalog (detail panels) and simulator-renderer (fleet cards).
 */

import { z } from "zod";
import { compareTableVersions } from "@/features/battles/helpers";
import shipStatsFallbackJson from "@/data/ship-stats-fallback.json";

export type ShipStatsFallbackEntry = {
  kaihi_min?: number;
  kaihi_max?: number;
  taisen_min?: number;
  taisen_max?: number;
  sakuteki_min?: number;
  sakuteki_max?: number;
};

type ShipStatsFallbackConfig = {
  ships?: Record<string, ShipStatsFallbackEntry>;
};

const DEFAULT_SHIP_STATS_FALLBACK =
  shipStatsFallbackJson as ShipStatsFallbackConfig;

export function getShipStatsFallback(
  masterId: number,
  config: ShipStatsFallbackConfig = DEFAULT_SHIP_STATS_FALLBACK,
): ShipStatsFallbackEntry | null {
  return config.ships?.[String(masterId)] ?? null;
}

export function applyShipStatsCapsFallback(
  masterId: number,
  observed: NormalizedShipGrowthCaps | null,
  config: ShipStatsFallbackConfig = DEFAULT_SHIP_STATS_FALLBACK,
): NormalizedShipGrowthCaps | null {
  const fb = getShipStatsFallback(masterId, config);
  if (!fb) return observed;
  const hasObsKaihi = Boolean(observed && observed.kaihi_max > 0);
  const hasObsTaisen = Boolean(observed && observed.taisen_max > 0);
  const hasObsSakuteki = Boolean(observed && observed.sakuteki_max > 0);
  const hasFbKaihi = typeof fb.kaihi_max === "number" && Number.isFinite(fb.kaihi_max) && fb.kaihi_max >= 0;
  const hasFbTaisen = typeof fb.taisen_max === "number" && Number.isFinite(fb.taisen_max) && fb.taisen_max >= 0;
  const hasFbSakuteki = typeof fb.sakuteki_max === "number" && Number.isFinite(fb.sakuteki_max) && fb.sakuteki_max >= 0;

  const kaihi_max = hasObsKaihi ? observed!.kaihi_max : hasFbKaihi ? fb.kaihi_max! : 0;
  const taisen_max = hasObsTaisen ? observed!.taisen_max : hasFbTaisen ? fb.taisen_max! : 0;
  const sakuteki_max = hasObsSakuteki ? observed!.sakuteki_max : hasFbSakuteki ? fb.sakuteki_max! : 0;

  if (!hasObsKaihi && !hasObsTaisen && !hasObsSakuteki && !hasFbKaihi && !hasFbTaisen && !hasFbSakuteki) {
    return observed;
  }
  return {
    master_id: masterId,
    kaihi_max,
    taisen_max,
    sakuteki_max,
    kaihi_max_provisional: !hasObsKaihi && hasFbKaihi,
    taisen_max_provisional: !hasObsTaisen && hasFbTaisen,
    sakuteki_max_provisional: !hasObsSakuteki && hasFbSakuteki,
  };
}

export function applyShipStatsMinBoundsFallback(
  observed: NormalizedShipGrowthMinBounds,
  config: ShipStatsFallbackConfig = DEFAULT_SHIP_STATS_FALLBACK,
): NormalizedShipGrowthMinBounds {
  const fb = getShipStatsFallback(observed.master_id, config);
  if (!fb) return observed;
  const hasObsKaihi = observed.kaihi_min != null;
  const hasObsTaisen = observed.taisen_min != null;
  const hasObsSakuteki = observed.sakuteki_min != null;
  const hasFbKaihi = typeof fb.kaihi_min === "number" && Number.isFinite(fb.kaihi_min);
  const hasFbTaisen = typeof fb.taisen_min === "number" && Number.isFinite(fb.taisen_min);
  const hasFbSakuteki = typeof fb.sakuteki_min === "number" && Number.isFinite(fb.sakuteki_min);

  return {
    ...observed,
    kaihi_min: hasObsKaihi ? observed.kaihi_min : hasFbKaihi ? fb.kaihi_min! : null,
    taisen_min: hasObsTaisen ? observed.taisen_min : hasFbTaisen ? fb.taisen_min! : null,
    sakuteki_min: hasObsSakuteki ? observed.sakuteki_min : hasFbSakuteki ? fb.sakuteki_min! : null,
    kaihi_min_provisional: !hasObsKaihi && hasFbKaihi,
    taisen_min_provisional: !hasObsTaisen && hasFbTaisen,
    sakuteki_min_provisional: !hasObsSakuteki && hasFbSakuteki,
  };
}

export type ShipGrowthSummary = {
  ok: boolean;
  periods?: Array<{ period_tag: string; table_version: string }>;
};

export type ShipGrowthCaps = {
  master_id: number;
  kaihi_max?: number;
  taisen_max?: number;
  sakuteki_max?: number;
  kaih_max?: number;
  tais_max?: number;
  saku_max?: number;
};

export type NormalizedShipGrowthCaps = {
  master_id: number;
  kaihi_max: number;
  taisen_max: number;
  sakuteki_max: number;
  kaihi_max_provisional?: boolean;
  taisen_max_provisional?: boolean;
  sakuteki_max_provisional?: boolean;
};

export type NormalizedShipGrowthMinBounds = {
  master_id: number;
  target_lv: number;
  is_remodeled: boolean;
  observed_lv: number | null;
  kaihi_min: number | null;
  taisen_min: number | null;
  sakuteki_min: number | null;
  kaihi_min_provisional?: boolean;
  taisen_min_provisional?: boolean;
  sakuteki_min_provisional?: boolean;
};

export type ShipRemodelMeta = {
  id: number;
  afterlv?: number | null | undefined;
  aftershipid?: number | null | undefined;
};

export type ShipGrowthBoundRow = {
  master_id?: number;
  lv: number;
  kaihi_naked: number;
  taisen_naked: number;
  sakuteki_naked: number;
  lucky_naked?: number;
};

export type ShipGrowthBoundsResponse = {
  caps?: ShipGrowthCaps[];
  bounds?: ShipGrowthBoundRow[];
  updated_at?: number;
  updated_at_iso?: string | null;
};

const ShipGrowthPeriodSchema = z
  .looseObject({
    period_tag: z.string().min(1),
    table_version: z.string().min(1),
  });

const ShipGrowthCapSchema = z
  .looseObject({
    master_id: z.number().int().positive(),
    kaihi_max: z.number().optional(),
    taisen_max: z.number().optional(),
    sakuteki_max: z.number().optional(),
    kaih_max: z.number().optional(),
    tais_max: z.number().optional(),
    saku_max: z.number().optional(),
  })
  .transform((value): ShipGrowthCaps => {
    const result: ShipGrowthCaps = { master_id: value.master_id };
    if (value.kaihi_max !== undefined) result.kaihi_max = value.kaihi_max;
    if (value.taisen_max !== undefined) result.taisen_max = value.taisen_max;
    if (value.sakuteki_max !== undefined)
      result.sakuteki_max = value.sakuteki_max;
    if (value.kaih_max !== undefined) result.kaih_max = value.kaih_max;
    if (value.tais_max !== undefined) result.tais_max = value.tais_max;
    if (value.saku_max !== undefined) result.saku_max = value.saku_max;
    return result;
  });

const ShipGrowthBoundSchema = z
  .looseObject({
    master_id: z.number().int().positive(),
    lv: z.number().int().positive(),
    kaihi_naked: z.number(),
    taisen_naked: z.number(),
    sakuteki_naked: z.number(),
    lucky_naked: z.number().optional().default(0),
  });

const ShipGrowthExpRowSchema = z
  .looseObject({
    lv: z.number().int().positive(),
    exp_current: z.number().int().nonnegative(),
  });

export const ShipGrowthSummaryResponseSchema = z
  .looseObject({
    ok: z.boolean(),
    periods: z.array(ShipGrowthPeriodSchema).optional(),
    cumulative_available: z.boolean().optional(),
    archive_object_count: z.number().int().nonnegative().optional(),
  });

export const ShipGrowthExpResponseSchema = z
  .looseObject({
    ok: z.boolean(),
    exp: z.array(ShipGrowthExpRowSchema).optional(),
    rows: z.array(ShipGrowthExpRowSchema).optional(),
    updated_at: z.number().optional(),
    updated_at_iso: z.string().nullable().optional(),
  })
  .refine((value) => !value.ok || value.exp !== undefined || value.rows !== undefined, {
    message: "Successful EXP response must include exp or rows",
  })
  .transform((value) => ({ ...value, exp: value.exp ?? value.rows ?? [] }));

export const ShipGrowthBoundsResponseSchema = z
  .looseObject({
    ok: z.boolean(),
    bounds: z.array(ShipGrowthBoundSchema).optional(),
    caps: z.array(ShipGrowthCapSchema).optional(),
    updated_at: z.number().optional(),
    updated_at_iso: z.string().nullable().optional(),
  })
  .refine((value) => !value.ok || (value.bounds !== undefined && value.caps !== undefined), {
    message: "Successful bounds response must include bounds and caps",
  });

const ShipGrowthAllPeriodsEntrySchema = z.looseObject({
  period_tag: z.string().min(1),
  table_version: z.string().min(1),
  bounds: z.array(ShipGrowthBoundSchema),
  caps: z.array(ShipGrowthCapSchema),
});

export const ShipGrowthAllPeriodsResponseSchema = z
  .looseObject({
    ok: z.boolean(),
    entries: z.array(ShipGrowthAllPeriodsEntrySchema).optional(),
    periods: z.array(ShipGrowthAllPeriodsEntrySchema).optional(),
  })
  .refine((value) => !value.ok || value.entries !== undefined || value.periods !== undefined, {
    message: "Successful all-periods response must include entries or periods",
  })
  .transform((value) => ({ ...value, entries: value.entries ?? value.periods ?? [] }));

export function normalizeShipGrowthCaps(
  raw: ShipGrowthCaps | null,
): NormalizedShipGrowthCaps | null {
  if (!raw) return null;
  return {
    master_id: raw.master_id,
    kaihi_max: Number(raw.kaihi_max ?? raw.kaih_max ?? 0),
    taisen_max: Number(raw.taisen_max ?? raw.tais_max ?? 0),
    sakuteki_max: Number(raw.sakuteki_max ?? raw.saku_max ?? 0),
  };
}

export function deriveShipGrowthCapsFromBounds(
  masterId: number,
  bounds: ShipGrowthBoundRow[],
): NormalizedShipGrowthCaps | null {
  if (!Array.isArray(bounds) || bounds.length === 0) return null;
  const shipBounds = bounds.filter(
    (row) => row.master_id == null || row.master_id === masterId,
  );
  if (shipBounds.length === 0) return null;

  const kaihiMax = Math.max(
    0,
    ...shipBounds.map((row) => Number(row.kaihi_naked || 0)),
  );
  const taisenMax = Math.max(
    0,
    ...shipBounds.map((row) => Number(row.taisen_naked || 0)),
  );
  const sakutekiMax = Math.max(
    0,
    ...shipBounds.map((row) => Number(row.sakuteki_naked || 0)),
  );

  return {
    master_id: masterId,
    kaihi_max: kaihiMax,
    taisen_max: taisenMax,
    sakuteki_max: sakutekiMax,
  };
}

/**
 * Compute the minimum attainable level for each player ship from the master remodel graph:
 * - Unremodeled ships (no incoming remodel edge): Lv.1
 * - Remodeled ships: minimum reachable level across remodel paths from base ships
 *   (handles convertible remodel cycles cleanly via minimax path relaxation).
 */
export function resolveShipMinLevelMap(
  ships: Iterable<ShipRemodelMeta>,
  enemyIdThreshold = 1500,
): Map<number, { minLv: number; isRemodeled: boolean }> {
  const shipList: ShipRemodelMeta[] = [];
  const validIds = new Set<number>();
  for (const s of ships) {
    if (s.id > 0 && s.id < enemyIdThreshold) {
      shipList.push(s);
      validIds.add(s.id);
    }
  }

  const incoming = new Map<number, Array<{ from: number; afterLv: number }>>();
  for (const s of shipList) {
    const nextId = typeof s.aftershipid === "number" ? s.aftershipid : Number(s.aftershipid ?? 0);
    const nextLv = typeof s.afterlv === "number" ? s.afterlv : Number(s.afterlv ?? 0);
    if (nextId > 0 && nextId !== s.id && validIds.has(nextId) && nextLv > 0) {
      const list = incoming.get(nextId);
      if (list) list.push({ from: s.id, afterLv: nextLv });
      else incoming.set(nextId, [{ from: s.id, afterLv: nextLv }]);
    }
  }

  const minLv = new Map<number, number>();
  const isRemodeled = new Map<number, boolean>();
  for (const s of shipList) {
    const hasIncoming = (incoming.get(s.id)?.length ?? 0) > 0;
    isRemodeled.set(s.id, hasIncoming);
    minLv.set(s.id, hasIncoming ? Infinity : 1);
  }

  // Minimax Bellman-Ford relaxation over remodel edges (small graph, converges in <= 5 passes)
  for (let iter = 0; iter < 16; iter++) {
    let changed = false;
    for (const [targetId, edges] of incoming) {
      let best = minLv.get(targetId) ?? Infinity;
      for (const edge of edges) {
        const prevLv = minLv.get(edge.from) ?? Infinity;
        if (!Number.isFinite(prevLv)) continue;
        const cand = Math.max(prevLv, edge.afterLv);
        if (cand < best) {
          best = cand;
          changed = true;
        }
      }
      if (best < (minLv.get(targetId) ?? Infinity)) {
        minLv.set(targetId, best);
      }
    }
    if (!changed) break;
  }

  const result = new Map<number, { minLv: number; isRemodeled: boolean }>();
  for (const s of shipList) {
    let lv = minLv.get(s.id) ?? 1;
    if (!Number.isFinite(lv)) {
      const edges = incoming.get(s.id) ?? [];
      lv = edges.length > 0 ? Math.min(...edges.map((e) => e.afterLv)) : 1;
    }
    result.set(s.id, {
      minLv: Math.max(1, Math.floor(lv)),
      isRemodeled: isRemodeled.get(s.id) ?? false,
    });
  }
  return result;
}

export function resolveShipMinLevel(
  shipId: number,
  masterShips: Record<number, ShipRemodelMeta> | Iterable<ShipRemodelMeta>,
): { minLv: number; isRemodeled: boolean } {
  const iter =
    Symbol.iterator in masterShips
      ? (masterShips as Iterable<ShipRemodelMeta>)
      : Object.values(masterShips);
  return resolveShipMinLevelMap(iter).get(shipId) ?? { minLv: 1, isRemodeled: false };
}

/**
 * Derive lower-bound stats (回避/対潜/索敵) from ship-growth bounds at the ship's
 * minimum attainable level (Lv.1 for unremodeled ships, minimum remodel level for remodeled ships).
 */
export function deriveShipGrowthMinBounds(
  masterId: number,
  targetLv: number,
  isRemodeled: boolean,
  bounds: ShipGrowthBoundRow[],
): NormalizedShipGrowthMinBounds {
  const empty: NormalizedShipGrowthMinBounds = {
    master_id: masterId,
    target_lv: targetLv,
    is_remodeled: isRemodeled,
    observed_lv: null,
    kaihi_min: null,
    taisen_min: null,
    sakuteki_min: null,
  };
  if (!Array.isArray(bounds) || bounds.length === 0) return empty;

  const row = bounds.find(
    (r) =>
      (r.master_id == null || r.master_id === masterId) && r.lv === targetLv,
  );
  if (!row) return empty;

  const kaihi = Number(row.kaihi_naked);
  const taisen = Number(row.taisen_naked);
  const sakuteki = Number(row.sakuteki_naked);
  const hasAnyPositive =
    (Number.isFinite(kaihi) && kaihi > 0) ||
    (Number.isFinite(taisen) && taisen > 0) ||
    (Number.isFinite(sakuteki) && sakuteki > 0);
  if (!hasAnyPositive) return empty;

  return {
    master_id: masterId,
    target_lv: targetLv,
    is_remodeled: isRemodeled,
    observed_lv: targetLv,
    kaihi_min: Number.isFinite(kaihi) && kaihi > 0 ? kaihi : null,
    // Ships like battleships/carriers genuinely have 0 ASW; if this level row is observed, 0 is valid.
    taisen_min: Number.isFinite(taisen) && taisen >= 0 ? taisen : null,
    sakuteki_min: Number.isFinite(sakuteki) && sakuteki > 0 ? sakuteki : null,
  };
}

export function mergeShipGrowthCaps(
  primary: NormalizedShipGrowthCaps | null,
  fallback: NormalizedShipGrowthCaps | null,
): NormalizedShipGrowthCaps | null {
  if (!primary && !fallback) return null;
  if (!primary) return fallback;
  if (!fallback) return primary;

  return {
    master_id: primary.master_id,
    kaihi_max: primary.kaihi_max > 0 ? primary.kaihi_max : fallback.kaihi_max,
    taisen_max:
      primary.taisen_max > 0 ? primary.taisen_max : fallback.taisen_max,
    sakuteki_max:
      primary.sakuteki_max > 0 ? primary.sakuteki_max : fallback.sakuteki_max,
  };
}

export function needsStatFallback(value: number[] | null | undefined): boolean {
  if (!Array.isArray(value) || value.length === 0) return true;
  return value.every((v) => !Number.isFinite(v) || v <= 0);
}

export function selectLatestShipGrowthPeriod(
  periods: Array<{ period_tag: string; table_version: string }> | undefined | null,
): { period_tag: string; table_version: string } | null {
  if (!Array.isArray(periods) || periods.length === 0) return null;
  const sorted = [...periods].sort((a, b) => {
    const pCmp = b.period_tag.localeCompare(a.period_tag);
    if (pCmp !== 0) return pCmp;
    return compareTableVersions(b.table_version, a.table_version);
  });
  const latest = sorted[0];
  return latest ? { period_tag: latest.period_tag, table_version: latest.table_version } : null;
}

export type BoundRow = {
  master_id: number;
  lv: number;
  kaihi_naked: number;
  taisen_naked: number;
  sakuteki_naked: number;
  lucky_naked: number;
  kaihi_source_period?: string;
  taisen_source_period?: string;
  sakuteki_source_period?: string;
  lucky_source_period?: string;
};

export type CapRow = {
  master_id: number;
  kaihi_max: number;
  taisen_max: number;
  sakuteki_max: number;
};

export type AllPeriodsEntry = {
  period_tag: string;
  table_version: string;
  bounds: BoundRow[];
  caps: CapRow[];
};

export type BoundsDataPoint = { x: number; y: number; sourcePeriod?: string };

export function toFiniteNumber(value: unknown, fallback = 0): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

export function normalizeBoundRows(rows: unknown): BoundRow[] {
  if (!Array.isArray(rows)) return [];
  return rows
    .map((row) => {
      const r = row as Record<string, unknown>;
      return {
        master_id: toFiniteNumber(r["master_id"]),
        lv: toFiniteNumber(r["lv"]),
        kaihi_naked: toFiniteNumber(r["kaihi_naked"]),
        taisen_naked: toFiniteNumber(r["taisen_naked"]),
        sakuteki_naked: toFiniteNumber(r["sakuteki_naked"]),
        lucky_naked: toFiniteNumber(r["lucky_naked"]),
        ...(typeof r["kaihi_source_period"] === "string"
          ? { kaihi_source_period: r["kaihi_source_period"] }
          : {}),
        ...(typeof r["taisen_source_period"] === "string"
          ? { taisen_source_period: r["taisen_source_period"] }
          : {}),
        ...(typeof r["sakuteki_source_period"] === "string"
          ? { sakuteki_source_period: r["sakuteki_source_period"] }
          : {}),
        ...(typeof r["lucky_source_period"] === "string"
          ? { lucky_source_period: r["lucky_source_period"] }
          : {}),
      };
    })
    .filter(
      (row) =>
        Number.isFinite(row.master_id) &&
        row.master_id > 0 &&
        Number.isFinite(row.lv) &&
        row.lv > 0,
    );
}

export function mergeBoundsByMax(
  archiveRows: BoundRow[],
  liveRows: BoundRow[],
  liveSourcePeriod: string,
): BoundRow[] {
  const merged = new Map<string, BoundRow>();

  for (const row of archiveRows) {
    merged.set(`${row.master_id}:${row.lv}`, { ...row });
  }

  for (const liveRow of liveRows) {
    const key = `${liveRow.master_id}:${liveRow.lv}`;
    const existing = merged.get(key);
    if (!existing) {
      merged.set(key, {
        ...liveRow,
        kaihi_source_period: liveRow.kaihi_source_period ?? liveSourcePeriod,
        taisen_source_period:
          liveRow.taisen_source_period ?? liveSourcePeriod,
        sakuteki_source_period:
          liveRow.sakuteki_source_period ?? liveSourcePeriod,
        lucky_source_period:
          liveRow.lucky_source_period ?? liveSourcePeriod,
      });
      continue;
    }

    const next = { ...existing };
    if (
      liveRow.kaihi_naked > 0 &&
      (existing.kaihi_naked === 0 || liveRow.kaihi_naked < existing.kaihi_naked)
    ) {
      next.kaihi_naked = liveRow.kaihi_naked;
      next.kaihi_source_period =
        liveRow.kaihi_source_period ?? liveSourcePeriod;
    }
    if (
      liveRow.taisen_naked > 0 &&
      (existing.taisen_naked === 0 || liveRow.taisen_naked < existing.taisen_naked)
    ) {
      next.taisen_naked = liveRow.taisen_naked;
      next.taisen_source_period =
        liveRow.taisen_source_period ?? liveSourcePeriod;
    }
    if (
      liveRow.sakuteki_naked > 0 &&
      (existing.sakuteki_naked === 0 || liveRow.sakuteki_naked < existing.sakuteki_naked)
    ) {
      next.sakuteki_naked = liveRow.sakuteki_naked;
      next.sakuteki_source_period =
        liveRow.sakuteki_source_period ?? liveSourcePeriod;
    }
    if (
      liveRow.lucky_naked > 0 &&
      (existing.lucky_naked === 0 || liveRow.lucky_naked < existing.lucky_naked)
    ) {
      next.lucky_naked = liveRow.lucky_naked;
      next.lucky_source_period =
        liveRow.lucky_source_period ?? liveSourcePeriod;
    }
    merged.set(key, next);
  }

  return [...merged.values()].sort(
    (a, b) => a.master_id - b.master_id || a.lv - b.lv,
  );
}

export function mergeCapsByMax(archiveCaps: CapRow[], liveCaps: CapRow[]): CapRow[] {
  const merged = new Map<number, CapRow>();

  for (const row of archiveCaps) {
    merged.set(row.master_id, { ...row });
  }

  for (const liveRow of liveCaps) {
    const existing = merged.get(liveRow.master_id);
    if (!existing) {
      merged.set(liveRow.master_id, { ...liveRow });
      continue;
    }

    merged.set(liveRow.master_id, {
      master_id: liveRow.master_id,
      kaihi_max: Math.max(existing.kaihi_max, liveRow.kaihi_max),
      taisen_max: Math.max(existing.taisen_max, liveRow.taisen_max),
      sakuteki_max: Math.max(existing.sakuteki_max, liveRow.sakuteki_max),
    });
  }

  return [...merged.values()].sort((a, b) => a.master_id - b.master_id);
}

export const STAT_COLORS = {
  kaihi: "34,197,94", // green
  taisen: "249,115,22", // orange
  sakuteki: "168,85,247", // purple
  lucky: "234,179,8", // amber/yellow
} as const;

export function buildBoundsChartData(
  boundRows: BoundRow[],
  cap: CapRow | null,
): ChartData<"line", BoundsDataPoint[]> {
  const minLv = boundRows[0]?.lv ?? 1;
  const maxLv = boundRows[boundRows.length - 1]?.lv ?? 180;

  const datasets: ChartDataset<"line", BoundsDataPoint[]>[] = [];

  const kaihiData = boundRows
    .filter((r) => r.kaihi_naked > 0)
    .map((r) => ({
      x: r.lv,
      y: r.kaihi_naked,
      ...(r.kaihi_source_period
        ? { sourcePeriod: r.kaihi_source_period }
        : {}),
    }));
  if (kaihiData.length > 0) {
    datasets.push({
      label: "回避(naked)",
      data: kaihiData,
      borderColor: "rgb(34, 197, 94)",
      backgroundColor: "transparent",
      tension: 0,
      pointRadius: 2,
    });
  }

  const taisenData = boundRows
    .filter((r) => r.taisen_naked > 0)
    .map((r) => ({
      x: r.lv,
      y: r.taisen_naked,
      ...(r.taisen_source_period
        ? { sourcePeriod: r.taisen_source_period }
        : {}),
    }));
  if (taisenData.length > 0) {
    datasets.push({
      label: "対潜(naked)",
      data: taisenData,
      borderColor: "rgb(249, 115, 22)",
      backgroundColor: "transparent",
      tension: 0,
      pointRadius: 2,
    });
  }

  const sakutekiData = boundRows
    .filter((r) => r.sakuteki_naked > 0)
    .map((r) => ({
      x: r.lv,
      y: r.sakuteki_naked,
      ...(r.sakuteki_source_period
        ? { sourcePeriod: r.sakuteki_source_period }
        : {}),
    }));
  if (sakutekiData.length > 0) {
    datasets.push({
      label: "索敵(naked)",
      data: sakutekiData,
      borderColor: "rgb(168, 85, 247)",
      backgroundColor: "transparent",
      tension: 0,
      pointRadius: 2,
    });
  }

  const luckyData = boundRows
    .filter((r) => r.lucky_naked > 0)
    .map((r) => ({
      x: r.lv,
      y: r.lucky_naked,
      ...(r.lucky_source_period
        ? { sourcePeriod: r.lucky_source_period }
        : {}),
    }));
  if (luckyData.length > 0) {
    datasets.push({
      label: "運(naked)",
      data: luckyData,
      borderColor: "rgb(234, 179, 8)",
      backgroundColor: "transparent",
      tension: 0,
      pointRadius: 2,
    });
  }

  if (cap && boundRows.length > 0) {
    if (Number.isFinite(cap.kaihi_max) && cap.kaihi_max > 0) {
      datasets.push({
        label: "回避(cap)",
        data: [
          { x: minLv, y: cap.kaihi_max },
          { x: maxLv, y: cap.kaihi_max },
        ],
        borderColor: "rgba(34, 197, 94, 0.6)",
        borderDash: [8, 6],
        pointRadius: 0,
        tension: 0,
      });
    }
    if (Number.isFinite(cap.taisen_max) && cap.taisen_max > 0) {
      datasets.push({
        label: "対潜(cap)",
        data: [
          { x: minLv, y: cap.taisen_max },
          { x: maxLv, y: cap.taisen_max },
        ],
        borderColor: "rgba(249, 115, 22, 0.6)",
        borderDash: [8, 6],
        pointRadius: 0,
        tension: 0,
      });
    }
    if (Number.isFinite(cap.sakuteki_max) && cap.sakuteki_max > 0) {
      datasets.push({
        label: "索敵(cap)",
        data: [
          { x: minLv, y: cap.sakuteki_max },
          { x: maxLv, y: cap.sakuteki_max },
        ],
        borderColor: "rgba(168, 85, 247, 0.6)",
        borderDash: [8, 6],
        pointRadius: 0,
        tension: 0,
      });
    }
  }

  return { datasets };
}

export function buildAllPeriodsBoundsChartData(
  entries: AllPeriodsEntry[],
  masterId: number | null,
): ChartData<"line", BoundsDataPoint[]> {
  const datasets: ChartDataset<"line", BoundsDataPoint[]>[] = [];
  const total = entries.length;
  let lastDataIdx = -1;
  for (let i = total - 1; i >= 0; i--) {
    const entry = entries[i];
    if (!entry) continue;
    const hasRows =
      masterId != null
        ? entry.bounds.some((r) => r.master_id === masterId && (r.kaihi_naked > 0 || r.taisen_naked > 0 || r.sakuteki_naked > 0 || r.lucky_naked > 0))
        : entry.bounds.length > 0;
    if (hasRows) {
      lastDataIdx = i;
      break;
    }
  }
  for (let i = 0; i < total; i++) {
    const entry = entries[i];
    if (!entry) continue;
    const rows =
      masterId != null
        ? entry.bounds.filter((r) => r.master_id === masterId)
        : entry.bounds;
    if (rows.length === 0) continue;
    const alpha = total > 1 ? 0.15 + 0.85 * (i / (total - 1)) : 1;
    const borderWidth = i === lastDataIdx ? 2.5 : 1.5;
    const shortLabel = `${entry.period_tag}(v${entry.table_version})`;
    const { kaihi, taisen, sakuteki, lucky } = STAT_COLORS;

    const kaihiData = rows
      .filter((r) => r.kaihi_naked > 0)
      .map((r) => ({ x: r.lv, y: r.kaihi_naked }));
    if (kaihiData.length > 0) {
      datasets.push({
        label: `回避(naked) - ${shortLabel}`,
        data: kaihiData,
        borderColor: `rgba(${kaihi},${alpha})`,
        hoverBorderColor: `rgb(${kaihi})`,
        backgroundColor: "transparent",
        borderWidth,
        hoverBorderWidth: 3,
        tension: 0,
        pointRadius: 1,
        pointHoverRadius: 4,
      });
    }

    const taisenData = rows
      .filter((r) => r.taisen_naked > 0)
      .map((r) => ({ x: r.lv, y: r.taisen_naked }));
    if (taisenData.length > 0) {
      datasets.push({
        label: `対潜(naked) - ${shortLabel}`,
        data: taisenData,
        borderColor: `rgba(${taisen},${alpha})`,
        hoverBorderColor: `rgb(${taisen})`,
        backgroundColor: "transparent",
        borderWidth,
        hoverBorderWidth: 3,
        tension: 0,
        pointRadius: 1,
        pointHoverRadius: 4,
      });
    }

    const sakutekiData = rows
      .filter((r) => r.sakuteki_naked > 0)
      .map((r) => ({ x: r.lv, y: r.sakuteki_naked }));
    if (sakutekiData.length > 0) {
      datasets.push({
        label: `索敵(naked) - ${shortLabel}`,
        data: sakutekiData,
        borderColor: `rgba(${sakuteki},${alpha})`,
        hoverBorderColor: `rgb(${sakuteki})`,
        backgroundColor: "transparent",
        borderWidth,
        hoverBorderWidth: 3,
        tension: 0,
        pointRadius: 1,
        pointHoverRadius: 4,
      });
    }

    const luckyData = rows
      .filter((r) => r.lucky_naked > 0)
      .map((r) => ({ x: r.lv, y: r.lucky_naked }));
    if (luckyData.length > 0) {
      datasets.push({
        label: `運(naked) - ${shortLabel}`,
        data: luckyData,
        borderColor: `rgba(${lucky},${alpha})`,
        hoverBorderColor: `rgb(${lucky})`,
        backgroundColor: "transparent",
        borderWidth,
        hoverBorderWidth: 3,
        tension: 0,
        pointRadius: 1,
        pointHoverRadius: 4,
      });
    }
  }
  return { datasets };
}

export function normalizeCapRows(rows: ShipGrowthCaps[] | undefined): CapRow[] {
  return (rows ?? [])
    .map(normalizeShipGrowthCaps)
    .filter((row): row is CapRow => row !== null && row.master_id > 0);
}

export function parsePositiveInt(raw: string | null): number | null {
  if (!raw) return null;
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 ? value : null;
}
