import type {
  BattleOverviewPayload,
  MasterDataMeta,
} from "../repository/types";
import {
  buildEnemySummaryResolver,
  normalizeTimestamp,
  type BattleRecord,
} from "./indexes";
import { normalizeNullableNumber } from "../helpers";

export type { BattleRecord } from "./indexes";

export function buildBattleSummaries(args: {
  battles: BattleRecord[];
  cells: BattleRecord[];
  battleResults: BattleRecord[];
  openingAirattackLists?: BattleRecord[];
  openingAirattacks?: BattleRecord[];
  mstShips?: BattleRecord[];
  enemyDecks?: BattleRecord[];
  enemyShips?: BattleRecord[];
  includeEnemySummary?: boolean;
  includeOpeningAirAttack?: boolean;
}): BattleRecord[] {
  const battleResultByUuid = new Map<string, BattleRecord>();
  const battleResultByBattleUuid = new Map<string, BattleRecord>();
  for (const record of args.battleResults) {
    const uuid = String(record["uuid"] ?? "");
    if (uuid) battleResultByUuid.set(uuid, record);
    const bUuid = String(record["battle_uuid"] ?? "");
    if (bUuid) battleResultByBattleUuid.set(bUuid, record);
  }

  const mapByBattleUuid = new Map<string, { maparea_id: number; mapinfo_no: number }>();
  const mapByEnvUuid = new Map<string, { maparea_id: number; mapinfo_no: number }>();
  for (const cell of args.cells) {
    const maparea = normalizeNullableNumber(cell["maparea_id"]);
    const mapinfo = normalizeNullableNumber(cell["mapinfo_no"]);
    if (maparea === null || mapinfo === null || maparea <= 0 || mapinfo <= 0) continue;

    const mapObj = { maparea_id: maparea, mapinfo_no: mapinfo };
    const envUuid = String(cell["env_uuid"] ?? "");
    if (envUuid) mapByEnvUuid.set(envUuid, mapObj);

    const rawBattles = cell["battles"];
    const battleUuids: string[] = [];
    if (Array.isArray(rawBattles)) {
      for (const b of rawBattles) {
        if (typeof b === "string" && b) battleUuids.push(b);
      }
    } else if (typeof rawBattles === "string" && rawBattles) {
      battleUuids.push(rawBattles);
    }

    for (const bUuid of battleUuids) {
      mapByBattleUuid.set(bUuid, mapObj);
    }
  }

  const mstShipNameById = new Map<number, string>();
  for (const ship of args.mstShips || []) {
    const id = Number(ship["id"] ?? 0);
    if (id > 0) mstShipNameById.set(id, String(ship["name"] ?? ""));
  }

  const openingAirattackListByUuid = new Map<string, BattleRecord>();
  for (const record of args.openingAirattackLists || []) {
    const uuid = String(record["uuid"] ?? "");
    if (uuid) openingAirattackListByUuid.set(uuid, record);
  }
  const openingAirattackByUuid = new Map<string, BattleRecord[]>();
  for (const record of args.openingAirattacks || []) {
    const uuid = String(record["uuid"] ?? "");
    if (!uuid) continue;
    const list = openingAirattackByUuid.get(uuid);
    if (list) list.push(record);
    else openingAirattackByUuid.set(uuid, [record]);
  }
  for (const list of openingAirattackByUuid.values()) {
    list.sort((a, b) => Number(a["index"] ?? 0) - Number(b["index"] ?? 0));
  }

  const enemySummaryOf = args.includeEnemySummary
    ? buildEnemySummaryResolver({
        enemyDecks: args.enemyDecks || [],
        enemyShips: args.enemyShips || [],
        mstShips: args.mstShips || [],
      })
    : () => "-";

  const seenBattleKeys = new Set<string>();
  const uniqueBattles: BattleRecord[] = [];
  for (const battle of args.battles) {
    const cellId = Number(battle["cell_id"] ?? Number.NaN);
    if (!Number.isFinite(cellId)) continue;
    const uuid = String(battle["uuid"] ?? battle["env_uuid"] ?? "");
    const index = Number(battle["index"] ?? 0);
    const key = `${uuid}:${index}:${cellId}`;
    if (seenBattleKeys.has(key)) continue;
    seenBattleKeys.add(key);
    uniqueBattles.push(battle);
  }

  return uniqueBattles
    .map((battle) => {
      const battleResultUuid = String(battle["battle_result"] ?? "");
      const rawBattleResult =
        typeof battle["battle_result"] === "object" && battle["battle_result"] !== null
          ? (battle["battle_result"] as BattleRecord)
          : battleResultByUuid.get(battleResultUuid) ||
            (battle["uuid"] ? battleResultByBattleUuid.get(String(battle["uuid"])) : null) ||
            (battle["uuid"] ? battleResultByUuid.get(String(battle["uuid"])) : null) ||
            null;
      const dropShipId = Number(rawBattleResult?.["drop_ship_id"] ?? 0) || null;
      const normalizedBattleResult = rawBattleResult
        ? {
            ...rawBattleResult,
            drop_ship_name:
              dropShipId != null
                ? mstShipNameById.get(dropShipId) || `艦#${dropShipId}`
                : null,
          }
        : null;

      let normalizedOpeningAirAttack = battle["opening_air_attack"];
      if (args.includeOpeningAirAttack && typeof normalizedOpeningAirAttack === "string") {
        const listObj = openingAirattackListByUuid.get(normalizedOpeningAirAttack);
        const detailUuid = String(listObj?.["opening_air_attack"] ?? normalizedOpeningAirAttack);
        const detailRows = openingAirattackByUuid.get(detailUuid);
        if (detailRows && detailRows.length > 0) normalizedOpeningAirAttack = detailRows;
      }

      const battleMaparea = normalizeNullableNumber(battle["maparea_id"]);
      const battleMapinfo = normalizeNullableNumber(battle["mapinfo_no"]);
      const directMap =
        battleMaparea !== null && battleMapinfo !== null && battleMaparea > 0 && battleMapinfo > 0
          ? { maparea_id: battleMaparea, mapinfo_no: battleMapinfo }
          : undefined;
      const resolvedMap =
        directMap ??
        (battle["uuid"] ? mapByBattleUuid.get(String(battle["uuid"])) : undefined) ??
        (battle["env_uuid"] ? mapByEnvUuid.get(String(battle["env_uuid"])) : undefined);
      return {
        ...battle,
        ...(resolvedMap || {}),
        timestamp:
          normalizeTimestamp(battle["timestamp"]) ??
          normalizeTimestamp(battle["midnight_timestamp"]),
        battle_result: normalizedBattleResult,
        enemy_summary: args.includeEnemySummary
          ? enemySummaryOf(String(battle["e_deck_id"] ?? "") || null)
          : undefined,
        opening_air_attack: normalizedOpeningAirAttack,
      };
    });
}

export function buildBattleOverviewPayload(args: {
  periodTag: string;
  tableVersion?: string | null;
  masterData?: MasterDataMeta;
  battles: BattleRecord[];
  cells: BattleRecord[];
  battleResults: BattleRecord[];
  mstShips?: BattleRecord[];
  enemyDecks?: BattleRecord[];
  enemyShips?: BattleRecord[];
}): BattleOverviewPayload {
  const battles = buildBattleSummaries({
    battles: args.battles,
    cells: args.cells,
    battleResults: args.battleResults,
    ...(args.mstShips === undefined ? {} : { mstShips: args.mstShips }),
    ...(args.enemyDecks === undefined ? {} : { enemyDecks: args.enemyDecks }),
    ...(args.enemyShips === undefined ? {} : { enemyShips: args.enemyShips }),
    includeEnemySummary: true,
    includeOpeningAirAttack: false,
  });
  return {
    success: true,
    period_tag: args.periodTag,
    table_version: args.tableVersion || null,
    ...(args.masterData === undefined ? {} : { master_data: args.masterData }),
    battles,
    cells: args.cells,
  };
}