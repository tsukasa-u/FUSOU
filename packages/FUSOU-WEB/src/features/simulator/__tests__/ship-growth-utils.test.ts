import { describe, expect, it } from "vitest";
import {
  normalizeShipGrowthCaps,
  deriveShipGrowthCapsFromBounds,
  deriveShipGrowthMinBounds,
  applyShipStatsCapsFallback,
  applyShipStatsMinBoundsFallback,
  resolveShipMinLevel,
  selectLatestShipGrowthPeriod,
  ShipGrowthAllPeriodsResponseSchema,
  ShipGrowthBoundsResponseSchema,
  ShipGrowthExpResponseSchema,
  normalizeBoundRows,
  mergeBoundsByMax,
  buildBoundsChartData,
  buildAllPeriodsBoundsChartData,
  type BoundRow,
  type AllPeriodsEntry,
} from "../ship-growth-utils";
import { statRangeLabelWithFallback } from "../display-utils";

describe("ship-growth-utils", () => {
  it("normalizes legacy response aliases without accepting a missing successful result", () => {
    expect(ShipGrowthExpResponseSchema.parse({
      ok: true, rows: [{ lv: 1, exp_current: 0 }],
    }).exp).toEqual([{ lv: 1, exp_current: 0 }]);
    expect(ShipGrowthAllPeriodsResponseSchema.parse({
      ok: true, periods: [],
    }).entries).toEqual([]);
    expect(ShipGrowthExpResponseSchema.safeParse({ ok: true }).success).toBe(false);
    expect(ShipGrowthAllPeriodsResponseSchema.safeParse({ ok: true }).success).toBe(false);
    expect(ShipGrowthBoundsResponseSchema.safeParse({ ok: true }).success).toBe(false);
  });
  it("preserves short cap aliases and explicit zero values after schema parsing", () => {
    const response = ShipGrowthBoundsResponseSchema.parse({
      ok: true, bounds: [],
      caps: [{ master_id: 1, kaih_max: 20, tais_max: 0, saku_max: 10 }],
    });
    expect(normalizeShipGrowthCaps(response.caps![0]!)).toEqual({
      master_id: 1, kaihi_max: 20, taisen_max: 0, sakuteki_max: 10,
    });
    expect(normalizeShipGrowthCaps({
      master_id: 1, taisen_max: 0, tais_max: 20,
    })?.taisen_max).toBe(0);
  });

  it("accepts empty collections and rejects invalid identities without coercing strings", () => {
    expect(ShipGrowthExpResponseSchema.safeParse({ ok: true, exp: [] }).success).toBe(true);
    expect(ShipGrowthAllPeriodsResponseSchema.safeParse({ ok: true, entries: [] }).success).toBe(true);
    for (const master_id of [-1, 0, 1.5, "1"]) {
      expect(ShipGrowthBoundsResponseSchema.safeParse({
        ok: true, bounds: [], caps: [{ master_id }],
      }).success).toBe(false);
    }
    expect(ShipGrowthBoundsResponseSchema.safeParse({
      ok: true, caps: [], bounds: [{
        master_id: 1, lv: 1, kaihi_naked: 0, taisen_naked: 0, sakuteki_naked: 0,
      }],
    }).success).toBe(true);
  });

  describe("selectLatestShipGrowthPeriod", () => {
    it("returns null for empty or non-array inputs", () => {
      expect(selectLatestShipGrowthPeriod(null)).toBeNull();
      expect(selectLatestShipGrowthPeriod(undefined)).toBeNull();
      expect(selectLatestShipGrowthPeriod([])).toBeNull();
    });

    it("selects the period with the newest period_tag", () => {
      const periods = [
        { period_tag: "2026-08-01", table_version: "0.5.0" },
        { period_tag: "2026-09-01", table_version: "0.5.0" },
        { period_tag: "2026-07-01", table_version: "0.5.0" },
      ];
      const result = selectLatestShipGrowthPeriod(periods);
      expect(result).toEqual({ period_tag: "2026-09-01", table_version: "0.5.0" });
    });

    it("selects the highest table_version when period_tags are identical", () => {
      const periods = [
        { period_tag: "2026-09-01", table_version: "0.5.2" },
        { period_tag: "2026-09-01", table_version: "0.6.0" },
        { period_tag: "2026-09-01", table_version: "0.5.9" },
      ];
      const result = selectLatestShipGrowthPeriod(periods);
      expect(result).toEqual({ period_tag: "2026-09-01", table_version: "0.6.0" });
    });
  });

  describe("normalizeBoundRows and mergeBoundsByMax", () => {
    it("normalizes lucky_naked and source period properties", () => {
      const rows = normalizeBoundRows([
        {
          master_id: 10,
          lv: 1,
          kaihi_naked: 40,
          taisen_naked: 20,
          sakuteki_naked: 5,
          lucky_naked: 10,
          lucky_source_period: "2026-10-14/0.6.0",
        },
      ]);
      expect(rows).toEqual([
        {
          master_id: 10,
          lv: 1,
          kaihi_naked: 40,
          taisen_naked: 20,
          sakuteki_naked: 5,
          lucky_naked: 10,
          lucky_source_period: "2026-10-14/0.6.0",
        },
      ]);
    });

    it("merges bounds preserving the minimum positive naked observation across all stats including lucky", () => {
      const archiveRows: BoundRow[] = [
        {
          master_id: 10,
          lv: 1,
          kaihi_naked: 42,
          taisen_naked: 0,
          sakuteki_naked: 6,
          lucky_naked: 0,
          kaihi_source_period: "archive",
          sakuteki_source_period: "archive",
        },
      ];
      const liveRows: BoundRow[] = [
        {
          master_id: 10,
          lv: 1,
          kaihi_naked: 40,
          taisen_naked: 20,
          sakuteki_naked: 7,
          lucky_naked: 10,
        },
      ];
      const merged = mergeBoundsByMax(archiveRows, liveRows, "live");
      expect(merged[0]).toEqual({
        master_id: 10,
        lv: 1,
        kaihi_naked: 40,
        kaihi_source_period: "live",
        taisen_naked: 20,
        taisen_source_period: "live",
        sakuteki_naked: 6,
        sakuteki_source_period: "archive",
        lucky_naked: 10,
        lucky_source_period: "live",
      });
    });
  });

  describe("buildBoundsChartData and buildAllPeriodsBoundsChartData (unobserved 0 filtering)", () => {
    it("filters out 0 values and does not generate empty lines for unobserved stats", () => {
      const rows: BoundRow[] = [
        { master_id: 1, lv: 1, kaihi_naked: 30, taisen_naked: 0, sakuteki_naked: 10, lucky_naked: 0 },
        { master_id: 1, lv: 2, kaihi_naked: 31, taisen_naked: 0, sakuteki_naked: 11, lucky_naked: 0 },
      ];
      const chartData = buildBoundsChartData(rows, null);
      const labels = chartData.datasets.map((d) => d.label);
      expect(labels).toContain("回避(naked)");
      expect(labels).toContain("索敵(naked)");
      expect(labels).not.toContain("対潜(naked)");
      expect(labels).not.toContain("運(naked)");
    });

    it("skips only unobserved levels for sparse data points", () => {
      const rows: BoundRow[] = [
        { master_id: 1, lv: 1, kaihi_naked: 10, taisen_naked: 10, sakuteki_naked: 5, lucky_naked: 12 },
        { master_id: 1, lv: 2, kaihi_naked: 11, taisen_naked: 11, sakuteki_naked: 5, lucky_naked: 0 },
        { master_id: 1, lv: 3, kaihi_naked: 12, taisen_naked: 12, sakuteki_naked: 6, lucky_naked: 12 },
      ];
      const chartData = buildBoundsChartData(rows, null);
      const luckyDs = chartData.datasets.find((d) => d.label === "運(naked)");
      expect(luckyDs).toBeDefined();
      expect(luckyDs?.data).toEqual([
        { x: 1, y: 12 },
        { x: 3, y: 12 },
      ]);
    });

    it("omits zero-stat datasets in all-periods mode for legacy periods lacking lucky", () => {
      const entries: AllPeriodsEntry[] = [
        {
          period_tag: "2026-04-07",
          table_version: "0.5.0",
          bounds: [
            { master_id: 10, lv: 1, kaihi_naked: 40, taisen_naked: 20, sakuteki_naked: 5, lucky_naked: 0 },
          ],
          caps: [],
        },
        {
          period_tag: "2026-10-14",
          table_version: "0.6.0",
          bounds: [
            { master_id: 10, lv: 1, kaihi_naked: 40, taisen_naked: 20, sakuteki_naked: 5, lucky_naked: 10 },
          ],
          caps: [],
        },
      ];
      const chartData = buildAllPeriodsBoundsChartData(entries, 10);
      const labels = chartData.datasets.map((d) => d.label);
      expect(labels).toContain("回避(naked) - 2026-04-07(v0.5.0)");
      expect(labels).not.toContain("運(naked) - 2026-04-07(v0.5.0)");
      expect(labels).toContain("運(naked) - 2026-10-14(v0.6.0)");
    });
  });

  describe("resolveShipMinLevel and deriveShipGrowthMinBounds", () => {
    it("resolves Lv.1 for unremodeled ships and minimum remodel level for remodeled/convertible chains", () => {
      const ships = [
        { id: 100, afterlv: 20, aftershipid: 200 }, // Base
        { id: 200, afterlv: 70, aftershipid: 300 }, // Kai
        { id: 300, afterlv: 88, aftershipid: 400 }, // Kai Ni
        { id: 400, afterlv: 88, aftershipid: 300 }, // Kai Ni A (convertible back to 300)
      ];
      expect(resolveShipMinLevel(100, ships)).toEqual({ minLv: 1, isRemodeled: false });
      expect(resolveShipMinLevel(200, ships)).toEqual({ minLv: 20, isRemodeled: true });
      expect(resolveShipMinLevel(300, ships)).toEqual({ minLv: 70, isRemodeled: true });
      expect(resolveShipMinLevel(400, ships)).toEqual({ minLv: 88, isRemodeled: true });
    });

    it("derives min bounds strictly at the target level and filters caps by master_id", () => {
      const bounds = [
        { master_id: 100, lv: 1, kaihi_naked: 38, taisen_naked: 24, sakuteki_naked: 6 },
        { master_id: 100, lv: 99, kaihi_naked: 79, taisen_naked: 59, sakuteki_naked: 39 },
        { master_id: 200, lv: 20, kaihi_naked: 49, taisen_naked: 0, sakuteki_naked: 12 },
        { master_id: 999, lv: 99, kaihi_naked: 150, taisen_naked: 150, sakuteki_naked: 150 },
      ];

      expect(deriveShipGrowthMinBounds(100, 1, false, bounds)).toEqual({
        master_id: 100,
        target_lv: 1,
        is_remodeled: false,
        observed_lv: 1,
        kaihi_min: 38,
        taisen_min: 24,
        sakuteki_min: 6,
      });

      expect(deriveShipGrowthMinBounds(200, 20, true, bounds)).toEqual({
        master_id: 200,
        target_lv: 20,
        is_remodeled: true,
        observed_lv: 20,
        kaihi_min: 49,
        taisen_min: 0,
        sakuteki_min: 12,
      });

      // Missing target level returns nulls (provisional fallback)
      expect(deriveShipGrowthMinBounds(200, 70, true, bounds).observed_lv).toBeNull();

      // Caps must be filtered to master_id 100, not polluted by master_id 999
      expect(deriveShipGrowthCapsFromBounds(100, bounds)).toEqual({
        master_id: 100,
        kaihi_max: 79,
        taisen_max: 59,
        sakuteki_max: 39,
      });
    });

    it("formats statRangeLabelWithFallback with observed, provisional (仮), and 未収集", () => {
      expect(statRangeLabelWithFallback(null, 80, 42)).toBe("42 / 80");
      expect(statRangeLabelWithFallback(null, 80, 42, { minProvisional: true, maxProvisional: false })).toBe("42(仮) / 80");
      expect(statRangeLabelWithFallback(null, 80, 42, { minProvisional: true, maxProvisional: true })).toBe("42(仮) / 80(仮)");
      expect(statRangeLabelWithFallback(null, 0, 0, { minProvisional: true, maxProvisional: true })).toBe("0(仮) / 0(仮)");
      expect(statRangeLabelWithFallback(null, 80, null)).toBe("未収集 / 80");
      expect(statRangeLabelWithFallback(null, null, 42)).toBe("42 / 未収集");
      expect(statRangeLabelWithFallback(null, null, null)).toBe("未収集 / 未収集");
      expect(statRangeLabelWithFallback([15, 45], 80, 42)).toBe("15 / 45");
    });

    it("applies ship-stats-fallback.json only for unobserved fields and marks them provisional", () => {
      const fbConfig = {
        ships: {
          "100": { kaihi_min: 35, kaihi_max: 75, taisen_min: 20, taisen_max: 55 },
        },
      };
      const caps = applyShipStatsCapsFallback(
        100,
        { master_id: 100, kaihi_max: 80, taisen_max: 0, sakuteki_max: 0 },
        fbConfig,
      );
      expect(caps).toEqual({
        master_id: 100,
        kaihi_max: 80, // observed wins
        taisen_max: 55, // filled from fallback
        sakuteki_max: 0,
        kaihi_max_provisional: false,
        taisen_max_provisional: true,
        sakuteki_max_provisional: false,
      });

      const minBounds = applyShipStatsMinBoundsFallback(
        {
          master_id: 100,
          target_lv: 1,
          is_remodeled: false,
          observed_lv: null,
          kaihi_min: 38,
          taisen_min: null,
          sakuteki_min: null,
        },
        fbConfig,
      );
      expect(minBounds.kaihi_min).toBe(38); // observed wins
      expect(minBounds.kaihi_min_provisional).toBe(false);
      expect(minBounds.taisen_min).toBe(20); // filled from fallback
      expect(minBounds.taisen_min_provisional).toBe(true);
      expect(minBounds.sakuteki_min).toBeNull();
      expect(minBounds.sakuteki_min_provisional).toBe(false);
    });
  });
});
