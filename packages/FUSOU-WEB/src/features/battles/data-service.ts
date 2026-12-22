import type {
  MstShipRecord,
  MstSlotItemRecord,
  ShipInfo,
  WeaponIconFrame,
} from "./types";
import {
  battleRowIndexForSort,
  formatWeaponIconTypeName,
  normalizeNullableNumber,
  toGroupIds,
  hpScoreForDeck,
} from "./helpers";
import {
  jsonRecordOf,
  jsonRecordsOf,
  safeNumberArray,
  unknownArrayOf,
} from "./payload-guards";
import { bannerUrl } from "@/features/simulator/equip-calc";
import { cachedFetch } from "@/utils/fetchCache";
import type { BattleDataRepository } from "./repository/types";
import { SpriteAtlasSchema } from "@/server/schemas/assets";

let mstShipByIdCache: Map<number, MstShipRecord> | null = null;
let mstSlotItemByIdCache: Map<number, MstSlotItemRecord> | null = null;
let weaponIconFramesCache: Record<number, WeaponIconFrame> | null = null;
let weaponIconMetaCache = { width: 0, height: 0 };
let weaponIconFramesInFlight: Promise<{
  frames: Record<number, WeaponIconFrame>;
  meta: { width: number; height: number };
}> | null = null;
const weaponIconCacheListeners = new Set<() => void>();

function notifyWeaponIconCacheListeners(): void {
  for (const listener of weaponIconCacheListeners) {
    try {
      listener();
    } catch {
      // Ignore individual subscriber errors.
    }
  }
}

export function subscribeWeaponIconCaches(listener: () => void): () => void {
  weaponIconCacheListeners.add(listener);
  return () => {
    weaponIconCacheListeners.delete(listener);
  };
}

const GLOBAL_RECORD_LIMIT_BLOCKS = 120;
const BATTLE_RESULT_LOOKUP_LIMIT = 50;
const UUID_LOOKUP_LIMIT = 200;
const DEFAULT_FIELD_LOOKUP_LIMIT = 200;
const DEFAULT_RECENT_LOOKUP_LIMIT = 200;
const ENV_DECK_LOOKUP_LIMIT = 200;
const ENV_SHIP_LOOKUP_LIMIT = 2000;
const ENV_SLOTITEM_LOOKUP_LIMIT = 4000;
const DIRECT_SLOT_LOOKUP_LIMIT = 64;

function hpDistanceOrMax(left: unknown, right: unknown): number {
  const leftHp = normalizeNullableNumber(left);
  const rightHp = normalizeNullableNumber(right);
  return leftHp === null || rightHp === null
    ? Number.MAX_SAFE_INTEGER
    : Math.abs(leftHp - rightHp);
}
const BATTLE_LOOKUP_LIMIT = 50;
const WEAPON_ICON_FRAMESET_VERSION = 2;

export type BattleDataQueryOptions = {
  repository: BattleDataRepository;
  tableVersion?: string;
};

async function fetchJson(url: string, signal?: AbortSignal): Promise<unknown> {
  const response = await cachedFetch(url, signal ? { signal } : undefined);
  if (!response.ok) return null;
  const payload: unknown = await response.json();
  return payload;
}

function masterDataId(row: Record<string, unknown>): number | null {
  const id = typeof row["id"] === "number" ? row["id"] : Number(row["id"]);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

export function parseMstShipMap(value: unknown): Map<number, MstShipRecord> {
  return new Map(
    jsonRecordsOf(value).flatMap((row) => {
      const id = masterDataId(row);
      if (id === null) return [];
      const name = typeof row["name"] === "string" ? row["name"] : undefined;
      const { id: _rawId, name: _rawName, ...fields } = row;
      return [
        [id, { ...fields, id, ...(name === undefined ? {} : { name }) }] as [
          number,
          MstShipRecord,
        ],
      ];
    }),
  );
}

export function parseMstSlotItemMap(
  value: unknown,
): Map<number, MstSlotItemRecord> {
  return new Map(
    jsonRecordsOf(value).flatMap((row) => {
      const id = masterDataId(row);
      if (id === null) return [];
      const name = typeof row["name"] === "string" ? row["name"] : undefined;
      const type = Array.isArray(row["type"])
        ? safeNumberArray(row["type"])
        : undefined;
      const {
        id: _rawId,
        name: _rawName,
        type: _rawType,
        ...fields
      } = row;
      return [
        [
          id,
          {
            ...fields,
            id,
            ...(name === undefined ? {} : { name }),
            ...(type === undefined ? {} : { type }),
          },
        ],
      ] as [number, MstSlotItemRecord][];
    }),
  );
}

async function fetchRecordsFromRepository(
  options: BattleDataQueryOptions,
  query: {
    table: string;
    periodTag: string;
    limitRecords: number;
    filter?: Record<string, unknown>;
  },
): Promise<Array<Record<string, unknown>>> {
  const payload = await options.repository.getRecords({
    ...query,
    ...(options.tableVersion === undefined
      ? {}
      : { tableVersion: options.tableVersion }),
    limitBlocks: GLOBAL_RECORD_LIMIT_BLOCKS,
  });
  return payload.records;
}

export async function fetchBattleResultByUuid(
  uuid: string,
  options: BattleDataQueryOptions,
): Promise<{ win_rank: string; drop_ship_id: unknown } | null> {
  if (!uuid) return null;
  const records = await fetchRecordsFromRepository(options, {
    table: "battle_result",
    periodTag: "all",
    limitRecords: BATTLE_RESULT_LOOKUP_LIMIT,
    filter: { uuid },
  });
  const item = records.find((r) => r?.["uuid"] === uuid && r?.["win_rank"]);
  if (!item?.["win_rank"]) return null;
  return {
    win_rank: String(item["win_rank"]),
    drop_ship_id: item["drop_ship_id"] ?? null,
  };
}

export async function fetchRecordsByUuid(
  table: string,
  uuid: string,
  options: BattleDataQueryOptions,
): Promise<Array<Record<string, unknown>>> {
  if (!table || !uuid) return [];
  const candidateFields = ["uuid", "battle_id", "id"];

  for (const field of candidateFields) {
    const records = await fetchRecordsFromRepository(options, {
      table,
      periodTag: "all",
      limitRecords: UUID_LOOKUP_LIMIT,
      filter: { [field]: uuid },
    });
    if (records.length > 0) {
      return records;
    }
  }
  return [];
}

/**
 * Batch-fetch records matching any of the given UUIDs in a single request.
 * Returns a Map from uuid → matching rows.
 */
export async function fetchRecordsByUuids(
  table: string,
  uuids: string[],
  options: BattleDataQueryOptions,
): Promise<Map<string, Array<Record<string, unknown>>>> {
  const unique = [...new Set(uuids.filter(Boolean))];
  if (!table || unique.length === 0) return new Map();
  if (unique.length === 1) {
    const uuid = unique[0];
    if (uuid === undefined) return new Map();
    const rows = await fetchRecordsByUuid(table, uuid, options);
    return new Map([[uuid, rows]]);
  }
  const records = await fetchRecordsFromRepository(options, {
    table,
    periodTag: "all",
    limitRecords: unique.length * BATTLE_RESULT_LOOKUP_LIMIT,
    filter: { uuid: unique },
  });
  const result = new Map<string, Array<Record<string, unknown>>>();
  for (const id of unique) result.set(id, []);
  for (const row of records) {
    const id = String(row?.["uuid"] ?? "");
    if (result.has(id)) result.get(id)!.push(row);
  }
  return result;
}

export async function fetchRecordsByField(
  table: string,
  field: string,
  value: unknown,
  limitRecords = DEFAULT_FIELD_LOOKUP_LIMIT,
  options: BattleDataQueryOptions,
): Promise<Array<Record<string, unknown>>> {
  if (!table || !field || value == null) return [];
  return fetchRecordsFromRepository(options, {
    table,
    periodTag: "all",
    limitRecords,
    filter: { [field]: value },
  });
}

export async function fetchRecentRecords(
  table: string,
  periodTag = "latest",
  limitRecords = DEFAULT_RECENT_LOOKUP_LIMIT,
  options: BattleDataQueryOptions,
): Promise<Array<Record<string, unknown>>> {
  if (!table) return [];
  return fetchRecordsFromRepository(options, {
    table,
    periodTag,
    limitRecords,
  });
}

export async function getMstShipById(signal?: AbortSignal): Promise<
  Map<number, MstShipRecord>
> {
  if (mstShipByIdCache) return mstShipByIdCache;
  try {
    const res = await cachedFetch(
      `/api/master-data/json?table_name=mst_ship`,
      signal ? { signal } : undefined,
    );
    const payload = jsonRecordOf(await res.json());
    const resolved = parseMstShipMap(payload?.["records"]);
    if (resolved.size > 0) {
      mstShipByIdCache = resolved;
    }
    return resolved;
  } catch {
    return new Map();
  }
}

export async function getMstSlotItemById(signal?: AbortSignal): Promise<
  Map<number, MstSlotItemRecord>
> {
  if (mstSlotItemByIdCache) return mstSlotItemByIdCache;
  try {
    const res = await cachedFetch(
      `/api/master-data/json?table_name=mst_slotitem`,
      signal ? { signal } : undefined,
    );
    const payload = jsonRecordOf(await res.json());
    const resolved = parseMstSlotItemMap(payload?.["records"]);
    if (resolved.size > 0) {
      mstSlotItemByIdCache = resolved;
    }
    return resolved;
  } catch {
    return new Map();
  }
}

export async function getWeaponIconFrames(signal?: AbortSignal): Promise<{
  frames: Record<number, WeaponIconFrame>;
  meta: { width: number; height: number };
}> {
  if (weaponIconFramesCache) {
    return { frames: weaponIconFramesCache, meta: weaponIconMetaCache };
  }
  if (weaponIconFramesInFlight) {
    return weaponIconFramesInFlight;
  }
  const run = (async () => {
    try {
      const parsedPayload = SpriteAtlasSchema.safeParse(await fetchJson(
        `/api/asset-sync/weapon-icon-frames?v=${WEAPON_ICON_FRAMESET_VERSION}`,
        signal,
      ));
      if (!parsedPayload.success) throw new Error("Invalid weapon sprite atlas");
      const payload = parsedPayload.data;
      const frames: Record<number, WeaponIconFrame> = {};
      for (const [name, entry] of Object.entries(payload.frames)) {
        const m = String(name).match(/_id_(\d+)$/);
        if (!m) continue;
        const id = Number(m[1]);
        const frame = entry?.frame;
        if (!Number.isFinite(id) || !frame) continue;
        frames[id] = {
          x: frame.x,
          y: frame.y,
          w: frame.w,
          h: frame.h,
        };
      }
      weaponIconFramesCache = frames;
      weaponIconMetaCache = {
        width: payload.meta.size.w,
        height: payload.meta.size.h,
      };
      notifyWeaponIconCacheListeners();
      return { frames: weaponIconFramesCache, meta: weaponIconMetaCache };
    } catch {
      // Keep cache unset so callers can retry on the next invocation.
      weaponIconFramesCache = null;
      weaponIconMetaCache = { width: 0, height: 0 };
      return { frames: {}, meta: weaponIconMetaCache };
    } finally {
      weaponIconFramesInFlight = null;
    }
  })();
  weaponIconFramesInFlight = run;
  return run;
}

export function getWeaponIconCaches(): {
  frames: Record<number, WeaponIconFrame> | null;
  meta: { width: number; height: number };
} {
  return { frames: weaponIconFramesCache, meta: weaponIconMetaCache };
}

export async function fetchBattleRecordsByUuid(
  uuid: string,
  options: BattleDataQueryOptions,
  periodTag = "latest",
): Promise<Array<Record<string, unknown>>> {
  const records = await fetchRecordsFromRepository(options, {
    table: "battle",
    periodTag,
    limitRecords: BATTLE_LOOKUP_LIMIT,
    filter: { uuid },
  });
  return records.filter((r) => String(r?.["uuid"] || "") === uuid);
}

export async function resolveDestructionBattleByBattleUuid(
  battleUuid: string,
  options: BattleDataQueryOptions,
  battleIndex?: number | null,
): Promise<Record<string, unknown> | null> {
  if (!battleUuid) return null;

  const cellRows = await fetchRecordsByField(
    "cells",
    "battles",
    battleUuid,
    DEFAULT_FIELD_LOOKUP_LIMIT,
    options,
  );

  const cellWithDestruction = cellRows.find((row) =>
    typeof row?.["destruction_battles"] === "string"
      ? row["destruction_battles"].length > 0
      : false,
  );
  if (!cellWithDestruction) return null;

  const destructionUuid = String(cellWithDestruction["destruction_battles"] ?? "");
  if (!destructionUuid) return null;

  const rows = await fetchRecordsByUuid("destruction_battle", destructionUuid, options);
  if (rows.length === 0) return null;

  if (Number.isFinite(Number(battleIndex))) {
    const byIndex = rows.find(
      (row) => Number(row?.["index"] ?? Number.NaN) === Number(battleIndex),
    );
    if (byIndex) return byIndex;
  }

  return [...rows].sort(
    (a, b) =>
      battleRowIndexForSort(a["index"]) - battleRowIndexForSort(b["index"]),
  )[0] ?? null;
}

export async function resolveMidnightHougeki(
  raw: unknown,
  options: BattleDataQueryOptions,
): Promise<unknown> {
  if (!raw || typeof raw !== "string") return raw;
  const listRows = await fetchRecordsByUuid(
    "midnight_hougeki_list",
    raw,
    options,
  );
  const detailUuid = listRows[0]?.["midnight_hougeki"];
  if (!detailUuid || typeof detailUuid !== "string") return raw;
  const detailRows = await fetchRecordsByUuid(
    "midnight_hougeki",
    detailUuid,
    options,
  );
  return detailRows.length ? detailRows : raw;
}

export async function resolveOpeningTaisen(
  raw: unknown,
  options: BattleDataQueryOptions,
): Promise<unknown> {
  if (!raw || typeof raw !== "string") return raw;
  const listRows = await fetchRecordsByUuid("opening_taisen_list", raw, options);
  const detailUuid = listRows?.[0]?.["opening_taisen"];
  const rows = detailUuid
    ? await fetchRecordsByUuid("opening_taisen", String(detailUuid), options)
    : await fetchRecordsByUuid("opening_taisen", raw, options);
  return rows.length ? rows : raw;
}

export async function resolveHougeki(
  raw: unknown,
  options: BattleDataQueryOptions,
): Promise<unknown> {
  if (!raw || typeof raw !== "string") return raw;
  const listRows = await fetchRecordsByUuid("hougeki_list", raw, options);
  const detailUuid = listRows?.[0]?.["hougeki"];
  const rows = detailUuid
    ? await fetchRecordsByUuid("hougeki", String(detailUuid), options)
    : await fetchRecordsByUuid("hougeki", raw, options);
  return rows.length ? rows : raw;
}

export async function resolveOpeningAirAttack(
  raw: unknown,
  options: BattleDataQueryOptions,
): Promise<unknown> {
  if (!raw || typeof raw !== "string") return raw;
  const listRows = await fetchRecordsByUuid(
    "opening_airattack_list",
    raw,
    options,
  );
  const detailUuid = listRows?.[0]?.["opening_air_attack"];
  const rows = detailUuid
    ? await fetchRecordsByUuid("opening_airattack", String(detailUuid), options)
    : await fetchRecordsByUuid("opening_airattack", raw, options);
  return rows.length ? rows : raw;
}

export async function resolveOpeningRaigeki(
  raw: unknown,
  options: BattleDataQueryOptions,
): Promise<unknown> {
  if (!raw || typeof raw !== "string") return raw;
  const rows = await fetchRecordsByUuid("opening_raigeki", raw, options);
  return rows.length ? rows[0] : raw;
}

export async function resolveClosingRaigeki(
  raw: unknown,
  options: BattleDataQueryOptions,
): Promise<unknown> {
  if (!raw || typeof raw !== "string") return raw;
  const rows = await fetchRecordsByUuid("closing_raigeki", raw, options);
  return rows.length ? rows[0] : raw;
}

export async function resolveFriendlyFleet(
  battle: Record<string, unknown>,
  options: BattleDataQueryOptions,
): Promise<ShipInfo[]> {
  const envUuid = battle?.["env_uuid"];
  if (!envUuid) return [];

  const ownDecks = await fetchRecordsByField(
    "own_deck",
    "env_uuid",
    envUuid,
    ENV_DECK_LOOKUP_LIMIT,
    options,
  );
  const hpSnapshot = unknownArrayOf(
    battle["f_nowhps"] ?? battle["midnight_f_nowhps"],
  );

  // Collect all unique ship group IDs from all decks
  const allGroupIds: string[] = [];
  for (const deck of ownDecks) {
    for (const gid of toGroupIds(deck["ship_ids"])) {
      if (!allGroupIds.includes(gid)) allGroupIds.push(gid);
    }
  }

  // Batch-fetch all ship groups in one request
  const ownShipsByGroup = await fetchRecordsByUuids(
    "own_ship",
    allGroupIds,
    options,
  );

  let bestGroupId: string | null = null;
  let bestScore = Number.MAX_SAFE_INTEGER;
  for (const deck of ownDecks) {
    for (const groupId of toGroupIds(deck["ship_ids"])) {
      const ships = ownShipsByGroup.get(groupId) || [];
      const score = hpScoreForDeck(
        ships as Array<{ index?: unknown; nowhp?: unknown; maxhp?: unknown }>,
        hpSnapshot,
      );
      if (score < bestScore) {
        bestScore = score;
        bestGroupId = groupId;
      }
    }
  }

  let selectedShips = bestGroupId ? ownShipsByGroup.get(bestGroupId) || [] : [];

  // Fallback: when own_deck linkage is unavailable, infer the best own_ship group by env_uuid + HP snapshot.
  if (!selectedShips.length) {
    const ownShipRows = await fetchRecordsByField(
      "own_ship",
      "env_uuid",
      envUuid,
      ENV_SHIP_LOOKUP_LIMIT,
      options,
    );
    const byGroup = new Map<string, Array<Record<string, unknown>>>();
    for (const row of ownShipRows) {
      const groupId = String(row["uuid"] ?? "");
      if (!groupId) continue;
      if (!byGroup.has(groupId)) byGroup.set(groupId, []);
      byGroup.get(groupId)!.push(row);
    }

    let inferredBest: Array<Record<string, unknown>> = [];
    let inferredBestScore = Number.MAX_SAFE_INTEGER;
    for (const rows of byGroup.values()) {
      const score = hpScoreForDeck(
        rows as Array<{ index?: unknown; nowhp?: unknown; maxhp?: unknown }>,
        hpSnapshot,
      );
      if (score < inferredBestScore) {
        inferredBestScore = score;
        inferredBest = rows;
      }
    }
    if (inferredBest.length > 0) {
      selectedShips = inferredBest;
    }
  }

  if (!selectedShips.length) {
    const nearbyOwnShipRows = await fetchRecentRecords(
      "own_ship",
      "latest",
      ENV_SHIP_LOOKUP_LIMIT,
      options,
    );
    const byGroup = new Map<string, Array<Record<string, unknown>>>();
    for (const row of nearbyOwnShipRows) {
      const groupId = String(row["uuid"] ?? "");
      if (!groupId) continue;
      if (!byGroup.has(groupId)) byGroup.set(groupId, []);
      byGroup.get(groupId)!.push(row);
    }

    let inferredNearest: Array<Record<string, unknown>> = [];
    let inferredNearestScore = Number.MAX_SAFE_INTEGER;
    for (const rows of byGroup.values()) {
      const score = hpScoreForDeck(
        rows as Array<{ index?: unknown; nowhp?: unknown; maxhp?: unknown }>,
        hpSnapshot,
      );
      if (score < inferredNearestScore) {
        inferredNearestScore = score;
        inferredNearest = rows;
      }
    }
    if (inferredNearest.length > 0) {
      selectedShips = inferredNearest;
    }
  }

  if (!selectedShips.length) {
    const fallbackHps = unknownArrayOf(hpSnapshot).map(normalizeNullableNumber);
    return fallbackHps.map((hp, idx) => ({
        name: `味方${idx + 1}番艦`,
        shipId: null,
        level: null,
        nowhp: hp,
        maxhp: null,
        karyoku: null,
        raisou: null,
        taiku: null,
        soukou: null,
        bannerUrl: "",
        equipments: [],
      }));
  }

  const mstShipById = await getMstShipById();
  const mstSlotItemById = await getMstSlotItemById();

  // Collect all slot UUIDs and batch-fetch them in one request
  const sortedShips = [...selectedShips].sort(
    (a, b) =>
      battleRowIndexForSort(a["index"]) - battleRowIndexForSort(b["index"]),
  );
  const slotUuids = sortedShips
    .map((s) => (typeof s["slot"] === "string" ? s["slot"] : ""))
    .filter(Boolean);
  const slotRowsByUuid = await fetchRecordsByUuids(
    "own_slotitem",
    slotUuids,
    options,
  );

  const slotRowsByEnvUuid = new Map<string, Array<Record<string, unknown>>>();
  const friendlyEnvUuid =
    String(sortedShips[0]?.["env_uuid"] ?? battle?.["env_uuid"] ?? "") || "";
  if (friendlyEnvUuid) {
    const envSlotRows = await fetchRecordsByField(
      "own_slotitem",
      "env_uuid",
      friendlyEnvUuid,
      ENV_SLOTITEM_LOOKUP_LIMIT,
      options,
    );
    for (const row of envSlotRows) {
      const groupId = String(row["uuid"] ?? "");
      if (!groupId) continue;
      if (!slotRowsByEnvUuid.has(groupId)) slotRowsByEnvUuid.set(groupId, []);
      slotRowsByEnvUuid.get(groupId)!.push(row);
    }
  }

  // Last-resort fallback: direct per-slot fetch when both batch and env lookups
  // missed rows for known slot UUIDs.
  const slotRowsByDirectUuid = new Map<string, Array<Record<string, unknown>>>();
  const unresolvedSlotUuids = [...new Set(slotUuids)].filter((slotUuid) => {
    if (!slotUuid) return false;
    return (
      (slotRowsByUuid.get(slotUuid)?.length || 0) === 0 &&
      (slotRowsByEnvUuid.get(slotUuid)?.length || 0) === 0
    );
  });
  for (const slotUuid of unresolvedSlotUuids) {
    try {
      const rows = await fetchRecordsByField(
        "own_slotitem",
        "uuid",
        slotUuid,
        DIRECT_SLOT_LOOKUP_LIMIT,
        options,
      );
      if (rows.length > 0) {
        slotRowsByDirectUuid.set(slotUuid, rows);
      }
    } catch {
      // Keep unresolved when direct lookup fails.
    }
  }

  const envShipCandidatesByIndexShip = new Map<
    string,
    Array<Record<string, unknown>>
  >();
  if (friendlyEnvUuid) {
    try {
      const envOwnShipRows = await fetchRecordsByField(
        "own_ship",
        "env_uuid",
        friendlyEnvUuid,
        ENV_SHIP_LOOKUP_LIMIT,
        options,
      );
      for (const row of envOwnShipRows) {
        const key = `${battleRowIndexForSort(row["index"])}|${Number(row["ship_id"] ?? 0)}`;
        if (!envShipCandidatesByIndexShip.has(key)) {
          envShipCandidatesByIndexShip.set(key, []);
        }
        envShipCandidatesByIndexShip.get(key)!.push(row);
      }
    } catch {
      // Keep empty map when candidate lookup fails.
    }
  }

  return sortedShips.map((ship) => {
    const shipId = Number(ship["ship_id"] ?? 0) || null;
    const mstShip = shipId ? mstShipById.get(shipId) : null;
    const slotGroupId = typeof ship["slot"] === "string" ? ship["slot"] : null;
    let slotRows = slotGroupId
      ? (slotRowsByUuid.get(slotGroupId) ||
        slotRowsByEnvUuid.get(slotGroupId) ||
        slotRowsByDirectUuid.get(slotGroupId) ||
        [])
      : [];

    if (slotRows.length === 0) {
      const candidateKey = `${battleRowIndexForSort(ship["index"])}|${Number(ship["ship_id"] ?? 0)}`;
      const slotCandidates = envShipCandidatesByIndexShip.get(candidateKey) || [];
      const sortedCandidates = [...slotCandidates].sort((a, b) => {
        const da = hpDistanceOrMax(a["nowhp"], ship["nowhp"]);
        const db = hpDistanceOrMax(b["nowhp"], ship["nowhp"]);
        return da - db;
      });
      for (const candidate of sortedCandidates) {
        const candidateSlot =
          typeof candidate["slot"] === "string" ? candidate["slot"] : "";
        if (!candidateSlot) continue;
        const candidateRows =
          slotRowsByUuid.get(candidateSlot) ||
          slotRowsByEnvUuid.get(candidateSlot) ||
          slotRowsByDirectUuid.get(candidateSlot) ||
          [];
        if (candidateRows.length > 0) {
          slotRows = candidateRows;
          break;
        }
      }
    }

    const equips = slotRows
      .filter((row) => Number(row["mst_slotitem_id"] ?? -1) > 0)
      .sort(
        (a, b) =>
          battleRowIndexForSort(a["index"]) -
          battleRowIndexForSort(b["index"]),
      )
      .map((row) => {
        const slotId = Number(row["mst_slotitem_id"] ?? 0) || null;
        const mstSlot = slotId ? mstSlotItemById.get(slotId) : null;
        const iconType =
          mstSlot?.type &&
          mstSlot.type.length >= 4
            ? Number(
                mstSlot.type[3] ?? 0,
              ) || null
            : null;
        return {
          name: mstSlot?.name ?? `装備ID:${slotId}`,
          level: (row["level"] as number) ?? null,
          iconType,
          slotItemId: slotId,
        };
      });

    return {
      name: mstShip
        ? mstShip.name ?? `艦ID:${shipId ?? "-"}`
        : `艦ID:${shipId ?? "-"}`,
      shipId,
      level: normalizeNullableNumber(ship["lv"]),
      nowhp: normalizeNullableNumber(ship["nowhp"]),
      maxhp: normalizeNullableNumber(ship["maxhp"]),
      karyoku: normalizeNullableNumber(ship["karyoku"]),
      raisou: normalizeNullableNumber(ship["raisou"]),
      taiku: normalizeNullableNumber(ship["taiku"]),
      soukou: normalizeNullableNumber(ship["soukou"]),
      bannerUrl: shipId ? bannerUrl(shipId, { f: "auto" }) : "",
      equipments: equips,
    } satisfies ShipInfo;
  });
}

export async function resolveEnemyFleet(
  battle: Record<string, unknown>,
  options: BattleDataQueryOptions,
): Promise<ShipInfo[]> {
  const enemyHpSnapshot = unknownArrayOf(
    Array.isArray(battle?.["e_nowhps"])
      ? battle["e_nowhps"]
      : battle?.["midnight_e_nowhps"],
  );

  const fallbackEnemyByHp = (): ShipInfo[] => {
    const hps = enemyHpSnapshot.map(normalizeNullableNumber);
    return hps.map((hp, idx) => ({
        name: `敵${idx + 1}番艦`,
        shipId: null,
        level: null,
        nowhp: hp,
        maxhp: null,
        karyoku: null,
        raisou: null,
        taiku: null,
        soukou: null,
        bannerUrl: "",
        equipments: [],
      }));
  };

  const inferEnemyByEnv = async (): Promise<ShipInfo[]> => {
    const envUuid = String(battle?.["env_uuid"] ?? "");
    if (!envUuid) return [];

    const hpSnapshot = enemyHpSnapshot;
    const rows = await fetchRecordsByField(
      "enemy_ship",
      "env_uuid",
      envUuid,
      ENV_SHIP_LOOKUP_LIMIT,
      options,
    );
    if (rows.length === 0) return [];

    const byGroup = new Map<string, Array<Record<string, unknown>>>();
    for (const row of rows) {
      const groupId = String(row["uuid"] ?? "");
      if (!groupId) continue;
      if (!byGroup.has(groupId)) byGroup.set(groupId, []);
      byGroup.get(groupId)!.push(row);
    }
    if (byGroup.size === 0) return [];

    let bestRows: Array<Record<string, unknown>> = [];
    let bestScore = Number.MAX_SAFE_INTEGER;
    for (const groupRows of byGroup.values()) {
      const score = hpScoreForDeck(
        groupRows,
        hpSnapshot,
      );
      if (score < bestScore) {
        bestScore = score;
        bestRows = groupRows;
      }
    }
    if (bestRows.length === 0) return [];

    const mstShipById = await getMstShipById();
    return [...bestRows]
      .sort(
        (a, b) =>
          battleRowIndexForSort(a["index"]) -
          battleRowIndexForSort(b["index"]),
      )
      .map((ship) => {
        const mstId = Number(ship["mst_ship_id"] ?? 0) || null;
        const mstShip = mstId ? mstShipById.get(mstId) : null;
        return {
          name: mstShip
            ? mstShip.name ?? `敵艦ID:${mstId ?? "-"}`
            : `敵艦ID:${mstId ?? "-"}`,
          shipId: mstId,
          level: normalizeNullableNumber(ship["lv"]),
          nowhp: normalizeNullableNumber(ship["nowhp"]),
          maxhp: normalizeNullableNumber(ship["maxhp"]),
          karyoku: normalizeNullableNumber(ship["karyoku"]),
          raisou: normalizeNullableNumber(ship["raisou"]),
          taiku: normalizeNullableNumber(ship["taiku"]),
          soukou: normalizeNullableNumber(ship["soukou"]),
          bannerUrl: mstId ? bannerUrl(mstId, { f: "auto" }) : "",
          equipments: [],
        } satisfies ShipInfo;
      });
  };

  const deckId = battle?.["e_deck_id"];
  if (!deckId) {
    const inferred = await inferEnemyByEnv();
    return inferred.length > 0 ? inferred : fallbackEnemyByHp();
  }

  const deckRows = await fetchRecordsByUuid("enemy_deck", String(deckId), options);
  const deck = deckRows[0] || null;
  if (!deck) {
    const inferred = await inferEnemyByEnv();
    return inferred.length > 0 ? inferred : fallbackEnemyByHp();
  }

  const mstShipById = await getMstShipById();
  const mstSlotItemById = await getMstSlotItemById();

  // Batch-fetch all enemy ship groups in one request
  const groupIds = toGroupIds(deck["ship_ids"]);
  const shipsByGroup = await fetchRecordsByUuids(
    "enemy_ship",
    groupIds,
    options,
  );

  // Collect all ships and their slot UUIDs
  const allShips: Array<Record<string, unknown>> = [];
  for (const groupId of groupIds) {
    const groupShips = [...(shipsByGroup.get(groupId) || [])].sort(
      (a, b) =>
        battleRowIndexForSort(a["index"]) -
        battleRowIndexForSort(b["index"]),
    );
    allShips.push(...groupShips);
  }

  // Batch-fetch all enemy slot items in one request
  const slotUuids = allShips
    .map((s) => (typeof s["slot"] === "string" ? s["slot"] : ""))
    .filter(Boolean);
  const slotRowsByUuid = await fetchRecordsByUuids(
    "enemy_slotitem",
    slotUuids,
    options,
  );

  const ships: ShipInfo[] = [];
  for (const ship of allShips) {
    const mstId = Number(ship["mst_ship_id"] ?? 0) || null;
    const mstShip = mstId ? mstShipById.get(mstId) : null;
    const slotGroupId = typeof ship["slot"] === "string" ? ship["slot"] : null;
    const slotRows = slotGroupId ? slotRowsByUuid.get(slotGroupId) || [] : [];
    const equips = slotRows
      .filter(
        (row) =>
          Number(row["mst_slotitem_id"] ?? -1) > 0 ||
          Number(row["icon_type"] ?? -1) > 0,
      )
      .sort(
        (a, b) =>
          battleRowIndexForSort(a["index"]) -
          battleRowIndexForSort(b["index"]),
      )
      .map((row) => {
        const slotId = Number(row["mst_slotitem_id"] ?? 0) || null;
        if (slotId) {
          const mstSlot = mstSlotItemById.get(slotId);
          const iconType =
            mstSlot?.type && mstSlot.type.length >= 4
              ? Number(mstSlot.type[3] ?? 0) || null
              : null;
          return {
            name: mstSlot?.name ?? `装備ID:${slotId}`,
            level: null,
            iconType,
            slotItemId: slotId,
          };
        }
        const iconType = Number(row["icon_type"] ?? 0) || null;
        return {
          name: formatWeaponIconTypeName(iconType),
          level: null,
          iconType,
          slotItemId: null,
        };
      });

    ships.push({
      name: mstShip
        ? mstShip.name ?? `敵艦ID:${mstId ?? "-"}`
        : `敵艦ID:${mstId ?? "-"}`,
      shipId: mstId,
      level: normalizeNullableNumber(ship["lv"]),
      nowhp: normalizeNullableNumber(ship["nowhp"]),
      maxhp: normalizeNullableNumber(ship["maxhp"]),
      karyoku: normalizeNullableNumber(ship["karyoku"]),
      raisou: normalizeNullableNumber(ship["raisou"]),
      taiku: normalizeNullableNumber(ship["taiku"]),
      soukou: normalizeNullableNumber(ship["soukou"]),
      bannerUrl: mstId ? bannerUrl(mstId, { f: "auto" }) : "",
      equipments: equips,
    });
  }

  if (ships.length > 0) {
    return ships;
  }

  const inferred = await inferEnemyByEnv();
  if (inferred.length > 0) {
    return inferred;
  }

  return unknownArrayOf(battle?.["e_nowhps"])
      .map(normalizeNullableNumber)
    .map((hp, idx) => ({
          name: `敵${idx + 1}番艦`,
          shipId: null,
          level: null,
          nowhp: hp,
        maxhp: null,
          karyoku: null,
          raisou: null,
          taiku: null,
          soukou: null,
          bannerUrl: "",
          equipments: [],
      }));
}
