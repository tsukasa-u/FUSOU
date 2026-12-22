import { parseFiniteNumber } from "./payload-guards";

export function escHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function normalizeEpochMs(value: unknown): number | null {
  if (value == null) return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return n < 1_000_000_000_000 ? n * 1000 : n;
}

export function battleRowIndexForSort(value: unknown): number {
  if (value == null || (typeof value === "string" && value.trim() === "")) {
    return Number.MAX_SAFE_INTEGER;
  }
  const index =
    typeof value === "number" || typeof value === "string"
      ? Number(value)
      : Number.NaN;
  return Number.isSafeInteger(index) && index >= 0
    ? index
    : Number.MAX_SAFE_INTEGER;
}

export function compareTableVersions(left: string, right: string): number {
  const leftParts = left.split(".");
  const rightParts = right.split(".");
  const numericVersions = [...leftParts, ...rightParts].every((part) => /^\d+$/.test(part));
  if (numericVersions) {
    const length = Math.max(leftParts.length, rightParts.length);
    for (let index = 0; index < length; index += 1) {
      const leftPart = Number(leftParts[index] ?? 0);
      const rightPart = Number(rightParts[index] ?? 0);
      if (leftPart !== rightPart) return leftPart - rightPart;
    }
    return 0;
  }
  return left.localeCompare(right, undefined, { numeric: true, sensitivity: "base" });
}

export function normalizeNullableNumber(value: unknown): number | null {
  return parseFiniteNumber(value).value;
}

export function normalizeHpValue(value: unknown): number | null {
  const parsed = parseFiniteNumber(value).value;
  if (parsed === null || parsed < 0) return null;
  return parsed;
}

export function countValidHps(snapshot: unknown[]): number {
  if (!Array.isArray(snapshot)) return 0;
  return snapshot.reduce<number>((count, v) => (normalizeHpValue(v) !== null ? count + 1 : count), 0);
}

export function formatNullableNumber(value: unknown): string {
  return String(parseFiniteNumber(value).value ?? "?");
}

export function sumNullableNumbers(values: unknown[]): number | null {
  const parsed = values.map((value) => parseFiniteNumber(value).value);
  const numeric = parsed.filter((value): value is number => value !== null);
  if (numeric.length !== parsed.length) return null;
  return numeric.reduce((sum, value) => sum + value, 0);
}

export function averageNullableNumbers(values: unknown[]): number | null {
  const sum = sumNullableNumbers(values);
  if (sum === null || values.length === 0) return null;
  return Math.round(sum / values.length);
}

export function toGroupIds(rawIds: unknown): string[] {
  if (Array.isArray(rawIds)) {
    return rawIds.filter((id) => typeof id === "string" && id.length > 0);
  }
  if (typeof rawIds === "string" && rawIds.length > 0) {
    return [rawIds];
  }
  return [];
}

export function hpScoreForDeck(
  ships: Array<{ index?: unknown; nowhp?: unknown; maxhp?: unknown }>,
  hpSnapshot: unknown[],
): number {
  if (!ships.length || !Array.isArray(hpSnapshot) || hpSnapshot.length === 0) {
    return Number.MAX_SAFE_INTEGER;
  }
  const sorted = [...ships].sort(
    (a, b) => battleRowIndexForSort(a.index) - battleRowIndexForSort(b.index),
  );
  const validSnapshotCount = countValidHps(hpSnapshot);
  const len = Math.min(sorted.length, hpSnapshot.length);
  let score = Math.abs(sorted.length - validSnapshotCount) * 20;
  for (let i = 0; i < len; i++) {
    const nowhp = normalizeHpValue(
      sorted[i]?.nowhp ?? sorted[i]?.maxhp,
    );
    const target = normalizeHpValue(hpSnapshot[i]);
    if (nowhp === null && target === null) {
      continue;
    }
    if (nowhp === null || target === null) {
      score += 50;
      continue;
    }
    score += Math.abs(nowhp - target);
  }
  return score;
}

export function getDamageState(
  current: unknown,
  max: unknown,
): { label: string; cls: string } {
  const parsedMax = parseFiniteNumber(max).value;
  const parsedCurrent = parseFiniteNumber(current).value;
  if (parsedMax === null || parsedCurrent === null || parsedMax <= 0) {
    return { label: "不明", cls: "badge-ghost" };
  }
  const pct = (parsedCurrent / parsedMax) * 100;
  if (pct <= 25) return { label: "大破", cls: "badge-error" };
  if (pct <= 50) return { label: "中破", cls: "badge-warning" };
  if (pct <= 75) return { label: "小破", cls: "badge-info" };
  return { label: "健在", cls: "badge-success" };
}

export function hpFillClass(pct: number): string {
  if (pct <= 25) return "bg-error";
  if (pct <= 50) return "bg-warning";
  if (pct <= 75) return "bg-info";
  return "bg-success";
}

export function transitionState(
  beforeHp: number | null,
  afterHp: number | null,
  maxHp: number | null,
): { beforeState: string; afterState: string; sunk: boolean } {
  const beforeState = getDamageState(beforeHp, maxHp).label;
  const afterState = getDamageState(afterHp, maxHp).label;
  return {
    beforeState,
    afterState,
    sunk: afterHp !== null && beforeHp !== null && afterHp <= 0 && beforeHp > 0,
  };
}


export function extractTimestampFromUuidV7(uuidStr: string): number | null {
  const hex = uuidStr.replace(/-/g, "").trim();
  if (!/^[0-9a-fA-F]{32}$/.test(hex)) return null;
  const version = Number.parseInt(hex[12] ?? "", 16);
  if (version !== 7) return null;
  const ts = Number(BigInt(`0x${hex.slice(0, 12)}`));
  if (!Number.isFinite(ts) || ts < 1_577_836_800_000 || ts > 4_102_444_800_000) {
    return null;
  }
  return ts;
}

/**
 * KanColle `mst_slotitem.type[3]` (weapon icon ID / `icon_type`) -> Japanese weapon type label.
 * Shared between player/friendly equipment and enemy `CutinStatusBox` icon-only slots.
 */
export const WEAPON_ICON_TYPE_NAMES: Record<number, string> = {
  1: "小口径主砲",
  2: "中口径主砲",
  3: "大口径主砲",
  4: "副砲",
  5: "魚雷",
  6: "艦上戦闘機",
  7: "艦上爆撃機",
  8: "艦上攻撃機",
  9: "艦上偵察機",
  10: "水上機",
  11: "電探",
  12: "対空強化弾",
  13: "徹甲弾",
  14: "応急修理要員",
  15: "対空機銃",
  16: "高角砲",
  17: "爆雷",
  18: "ソナー",
  19: "機関部強化",
  20: "上陸用舟艇",
  21: "オートジャイロ",
  22: "対潜哨戒機",
  23: "追加装甲",
  24: "探照灯",
  25: "簡易輸送部材",
  26: "艦艇修理施設",
  27: "照明弾",
  28: "司令部施設",
  29: "航空要員",
  30: "高射装置",
  31: "対地装備",
  32: "水上艦要員",
  33: "大型飛行艇",
  34: "戦闘糧食",
  35: "補給物資",
  36: "特型内火艇",
  37: "陸上攻撃機",
  38: "局地戦闘機",
  39: "噴式戦闘爆撃機",
  40: "噴式戦闘爆撃機",
  41: "輸送機材",
  42: "潜水艦装備",
  43: "水上戦闘機",
  44: "陸軍戦闘機",
  45: "夜間戦闘機",
  46: "夜間攻撃機",
  47: "陸上対潜哨戒機",
  48: "陸上攻撃機",
  49: "大型陸上機",
  50: "夜間水上偵察機",
  51: "夜間水上爆撃機",
  52: "陸戦部隊",
  54: "発煙装置",
  55: "阻塞気球",
  56: "噴式局地戦闘機",
  57: "局地戦闘機",
  58: "夜間艦上爆撃機",
  59: "噴式戦闘爆撃機",
  60: "噴式戦闘機",
};

export function formatWeaponIconTypeName(
  iconType: number | null | undefined,
): string {
  const id = Number(iconType ?? Number.NaN);
  if (!Number.isFinite(id) || id <= 0) return "装備不明";
  return WEAPON_ICON_TYPE_NAMES[Math.trunc(id)] ?? `武器種#${Math.trunc(id)}`;
}
