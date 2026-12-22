/** @jsxImportSource solid-js */
import { LoadingState } from "@/components/common/solid/LoadingState";
import {
  createSignal,
  createMemo,
  onMount,
  onCleanup,
  Show,
  For,
  createEffect,
  untrack,
} from "solid-js";
import type { JSX } from "solid-js";
import type {
  BattleFleets,
  EquipmentInfo,
  MstShipRecord,
  MstSlotItemRecord,
  ShipInfo,
} from "@/features/battles/types";
import { ensureMapLabels, resolveMapCellLabel } from "@/components/features/map-flow/solid/battle-map-flow/mapLabelCache";
import { buildShareBattleUrl } from "@/utils/share-url";
import { copyToClipboard } from "@/utils/clipboard";
import {
  FORMATION_NAMES,
  AIR_STATE,
  RANK_COLORS,
} from "@/features/battles/constants";
import { formatMapTextByIds } from "@/features/battles/map-labels";
import {
  normalizeNullableNumber,
  normalizeEpochMs,
  extractTimestampFromUuidV7,
  formatWeaponIconTypeName,
} from "@/features/battles/helpers";
import {
  getMstShipById,
  getMstSlotItemById,
  getWeaponIconFrames,
  parseMstShipMap,
  parseMstSlotItemMap,
} from "@/features/battles/data-service";
import { bannerUrl } from "@/features/simulator/equip-calc";
import { ShipBanner } from "./ui";
import BattleFleetFormation, {
  type AirBaseFormation,
} from "./BattleFleetFormation";
import BattlePhaseView from "./BattlePhaseView";
import BattleTimelineView from "./BattleTimelineView";
import BattleDisplaySettingsModal from "./BattleDisplaySettingsModal";
import {
  type MasterDataLoadStatusItem,
} from "@/components/common/solid/MasterDataLoadStatusAlert";
import {
  BattleRepositoryHttpError,
  type BattleDataProgress,
  type BattleDataRepository,
} from "@/features/battles/repository/types";
import { R2BattleRepository } from "@/features/battles/repository/r2-battle-repository";
import {
  firstJsonRecordOf,
  jsonRecordOf,
} from "@/features/battles/payload-guards";

type DropShipInfo = {
  shipId: number;
  name: string;
  bannerUrl: string;
};

function formatLocalProgress(
  progress: BattleDataProgress | null,
  includePhase = true,
  includeTable = false,
): string {
  if (!progress) return "ローカルデータを準備しています...";
  const phase = includePhase
    ? progress.phase === "decode"
      ? "AVROを展開中"
      : progress.phase === "index"
        ? "索引を作成中"
        : progress.phase === "resolve"
          ? "表示データを整理中"
          : "ローカルデータを確認中"
    : "";
  const subject = includeTable && progress.label ? ` ${progress.label}` : "";
  const files = progress.total > 0
    ? `ファイル ${progress.completed}/${progress.total}`
    : `ファイル ${progress.completed}`;
  const bytes = progress.totalBytes
    ? ` / ${formatProgressBytes(progress.completedBytes ?? 0)} / ${formatProgressBytes(progress.totalBytes)}`
    : "";
  const records = progress.records === undefined ? "" : ` / 保持レコード ${progress.records.toLocaleString()}件`;
  return `${phase}${subject} ${files}${bytes}${records}`.trim();
}

function formatProgressBytes(value: number): string {
  if (value < 1024 * 1024) return `${Math.round(value / 1024)} KiB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MiB`;
}

function formatDetailLoadError(
  error: unknown,
  repository: BattleDataRepository,
  periodTag: string,
  envUuid: string,
  battleIndex: number,
  progress: BattleDataProgress | null,
): string {
  const candidate = error as {
    code?: unknown;
    message?: unknown;
    details?: Record<string, unknown>;
    status?: unknown;
    url?: unknown;
  } | null;
  const details = candidate?.details ?? {};
  const phase = typeof details["phase"] === "string"
    ? details["phase"] === "decode"
      ? "AVRO展開"
      : details["phase"] === "index"
        ? "索引作成"
        : details["phase"]
    : progress?.phase;
  const cause = typeof candidate?.message === "string"
    ? candidate.message
    : error instanceof Error
      ? error.message
      : "原因不明のエラー";
  return [
    `データソース: ${repository.kind === "local-avro" ? "ローカル AVRO" : "R2"}`,
    "操作: 戦闘詳細 query",
    `対象戦闘: env_uuid=${envUuid} / battle_index=${battleIndex}`,
    `期間: ${periodTag}`,
    typeof details["table"] === "string" ? `対象 table: ${details["table"]}` : null,
    typeof details["relativePath"] === "string" ? `ファイル: ${details["relativePath"]}` : null,
    phase ? `処理: ${phase}` : null,
    typeof candidate?.code === "string" ? `コード: ${candidate.code}` : null,
    typeof candidate?.status === "number" ? `HTTP: ${candidate.status}` : null,
    typeof candidate?.url === "string" ? `URL: ${candidate.url}` : null,
    `原因: ${cause}`,
  ].filter((part): part is string => part !== null).join(" / ");
}

type BattleDetailPayload = {
  period_tag?: string;
  table_version?: string | null;
  battle_indexes?: number[];
  battle?: Record<string, unknown> | null;
  linked?: {
    cells?: Array<Record<string, unknown>>;
  };
  refs?: {
    mst_ship?: Array<Record<string, unknown>>;
    mst_slotitem?: Array<Record<string, unknown>>;
  };
  derived?: {
    friendly_fleet?: Array<Record<string, unknown>>;
    enemy_fleet?: Array<Record<string, unknown>>;
  };
};

type BattleOverviewPayload = {
  battles?: Array<Record<string, unknown>>;
};

function toPositiveNumberArray(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => Number(entry ?? Number.NaN))
    .filter((entry) => Number.isFinite(entry) && entry > 0);
}

function toNullableNumber(value: unknown): number | null {
  const number = Number(value ?? Number.NaN);
  return Number.isFinite(number) && number > 0 ? number : null;
}

function parseEquipmentInfos(
  value: unknown,
  mstSlotItemMap?: Map<number, MstSlotItemRecord>,
): EquipmentInfo[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const row = jsonRecordOf(item);
    if (!row) return [];
    const slotItemId = toNullableNumber(row["slotItemId"]);
    let name = String(row["name"] ?? "");
    let iconType = toNullableNumber(row["iconType"]);
    if ((!name || name.startsWith("装備#")) && slotItemId && mstSlotItemMap) {
      const mst = mstSlotItemMap.get(slotItemId);
      if (mst) {
        if (typeof mst["name"] === "string" && mst["name"]) {
          name = mst["name"];
        }
        if (iconType === null && Array.isArray(mst["type"]) && mst["type"][3] != null) {
          iconType = Number(mst["type"][3]);
        }
      }
    }
    if ((!name || name.startsWith("装備種別:")) && iconType !== null) {
      name = formatWeaponIconTypeName(iconType);
    }
    return [{
      name,
      level: toNullableNumber(row["level"]),
      iconType,
      slotItemId,
    }];
  });
}

function parseFleetRecords(
  value: Array<Record<string, unknown>> | undefined,
  mstShipMap?: Map<number, MstShipRecord>,
  mstSlotItemMap?: Map<number, MstSlotItemRecord>,
): ShipInfo[] {
  return (value ?? []).map((row) => {
    const shipId = toNullableNumber(row["shipId"]);
    let name = String(row["name"] ?? "艦");
    if ((name === "艦" || name.startsWith("艦ID:") || name.startsWith("艦#")) && shipId && mstShipMap) {
      const mst = mstShipMap.get(shipId);
      if (mst && typeof mst["name"] === "string" && mst["name"]) {
        name = mst["name"];
      }
    }
    return {
      name,
      shipId,
      level: toNullableNumber(row["level"]),
      nowhp: normalizeNullableNumber(row["nowhp"]),
      maxhp: normalizeNullableNumber(row["maxhp"]),
      karyoku: normalizeNullableNumber(row["karyoku"]),
      raisou: normalizeNullableNumber(row["raisou"]),
      taiku: normalizeNullableNumber(row["taiku"]),
      soukou: normalizeNullableNumber(row["soukou"]),
      bannerUrl: String(row["bannerUrl"] ?? ""),
      equipments: parseEquipmentInfos(row["equipments"], mstSlotItemMap),
      ...(row["escaped"] === true ? { escaped: true } : {}),
    };
  });
}

function resolveEscapedShipIndices(battle: Record<string, unknown> | null): Set<number> {
  const escaped = new Set<number>();
  if (!battle) return escaped;
  const raw = battle["f_escape_idx"] ?? battle["escape_idx"];
  if (!Array.isArray(raw)) return escaped;
  // Support both boolean flags ([false, true, ...]) and integer index lists ([1, 6])
  if (raw.some((v) => typeof v === "boolean")) {
    raw.forEach((v, idx) => {
      if (v === true) escaped.add(idx);
    });
    return escaped;
  }
  const nums = raw
    .filter((v) => v !== null && v !== undefined && v !== "")
    .map((v) => Number(v))
    .filter((v) => Number.isFinite(v) && v >= 0);
  // KanColle api_escape_idx is 1-based when all values >= 1; FUSOU internal arrays may be 0-based.
  const isOneBased = nums.length > 0 && nums.every((n) => n >= 1) && battle["api_escape_idx"] !== undefined;
  for (const n of nums) {
    escaped.add(isOneBased ? n - 1 : n);
  }
  return escaped;
}

function resolveSupportShips(
  battle: Record<string, unknown> | null,
  mstShipMap: Map<number, MstShipRecord> | null,
): ShipInfo[] {
  if (!battle) return [];
  const candidates = [
    jsonRecordOf(jsonRecordOf(battle["support_attack"])?.["support_hourai"]),
    jsonRecordOf(jsonRecordOf(battle["support_attack"])?.["support_airatack"]),
    jsonRecordOf(battle["support_hourai"]),
    jsonRecordOf(battle["support_airattack"]),
    jsonRecordOf(jsonRecordOf(battle["night_support_attack"])?.["hourai"]),
    jsonRecordOf(battle["night_support_hourai"]),
  ];
  const shipIds: number[] = [];
  for (const rec of candidates) {
    if (!rec) continue;
    const rawIds = rec["ship_id"] ?? rec["f_ship_id"] ?? rec["deck_ship_ids"];
    if (!Array.isArray(rawIds)) continue;
    for (const rawId of rawIds) {
      const id = Number(rawId);
      if (Number.isFinite(id) && id > 0 && !shipIds.includes(id)) {
        shipIds.push(id);
      }
    }
    if (shipIds.length > 0) break;
  }
  return shipIds.map((shipId) => {
    const mst = mstShipMap?.get(shipId);
    const name =
      mst && typeof mst["name"] === "string" && mst["name"]
        ? mst["name"]
        : `艦ID:${shipId}`;
    return {
      name,
      shipId,
      level: null,
      nowhp: null,
      maxhp: null,
      karyoku: null,
      raisou: null,
      taiku: null,
      soukou: null,
      bannerUrl: bannerUrl(shipId, { f: "auto" }),
      equipments: [],
    };
  });
}

function resolveFriendlyForceShips(
  battle: Record<string, unknown> | null,
  mstShipMap: Map<number, MstShipRecord> | null,
  mstSlotItemMap: Map<number, MstSlotItemRecord> | null,
): ShipInfo[] {
  if (!battle) return [];
  const ffa = jsonRecordOf(battle["friendly_force_attack"]);
  const fleetInfo = jsonRecordOf(ffa?.["fleet_info"]);
  if (!fleetInfo) return [];
  const shipIds = Array.isArray(fleetInfo["ship_id"])
    ? fleetInfo["ship_id"]
    : Array.isArray(fleetInfo["mst_ship_id"])
      ? fleetInfo["mst_ship_id"]
      : [];
  const nowHps = Array.isArray(fleetInfo["now_hps"]) ? fleetInfo["now_hps"] : [];
  const maxHps = Array.isArray(fleetInfo["max_hps"]) ? fleetInfo["max_hps"] : [];
  const levels = Array.isArray(fleetInfo["ship_lv"])
    ? fleetInfo["ship_lv"]
    : Array.isArray(fleetInfo["lv"])
      ? fleetInfo["lv"]
      : [];
  const slots = Array.isArray(fleetInfo["slot"]) ? fleetInfo["slot"] : [];
  const params = Array.isArray(fleetInfo["params"])
    ? fleetInfo["params"]
    : Array.isArray(fleetInfo["param"])
      ? fleetInfo["param"]
      : [];

  const ships: ShipInfo[] = [];
  for (let i = 0; i < shipIds.length; i += 1) {
    const shipId = Number(shipIds[i]);
    if (!Number.isFinite(shipId) || shipId <= 0) continue;
    const mst = mstShipMap?.get(shipId);
    const name =
      mst && typeof mst["name"] === "string" && mst["name"]
        ? mst["name"]
        : `艦ID:${shipId}`;
    const rawSlot = Array.isArray(slots[i]) ? (slots[i] as unknown[]) : [];
    const equipments: EquipmentInfo[] = rawSlot
      .flatMap((entry): EquipmentInfo[] => {
        if (entry && typeof entry === "object" && !Array.isArray(entry)) {
          const iconType = Number((entry as Record<string, unknown>)["icon_type"] ?? 0);
          if (Number.isFinite(iconType) && iconType > 0) {
            return [{
              name: formatWeaponIconTypeName(iconType),
              level: null,
              iconType,
              slotItemId: null,
            }];
          }
          return [];
        }
        const slotItemId = Number(entry);
        if (!Number.isFinite(slotItemId) || slotItemId <= 0) return [];
        const slotMst = mstSlotItemMap?.get(slotItemId);
        const iconType =
          slotMst && Array.isArray(slotMst["type"]) && slotMst["type"][3] != null
            ? Number(slotMst["type"][3])
            : null;
        return [{
          name:
            slotMst && typeof slotMst["name"] === "string" && slotMst["name"]
              ? slotMst["name"]
              : `装備#${slotItemId}`,
          level: null,
          iconType,
          slotItemId,
        }];
      });
    const statRow = Array.isArray(params[i]) ? (params[i] as unknown[]) : [];
    ships.push({
      name,
      shipId,
      level: toNullableNumber(levels[i]),
      nowhp: normalizeNullableNumber(nowHps[i]),
      maxhp: normalizeNullableNumber(maxHps[i]),
      karyoku: normalizeNullableNumber(statRow[0]),
      raisou: normalizeNullableNumber(statRow[1]),
      taiku: normalizeNullableNumber(statRow[2]),
      soukou: normalizeNullableNumber(statRow[3]),
      bannerUrl: bannerUrl(shipId, { f: "auto" }),
      equipments,
    });
  }
  return ships;
}

function resolveAirBaseFormations(
  battle: Record<string, unknown> | null,
): AirBaseFormation[] {
  if (!battle) return [];

  const formations: AirBaseFormation[] = [];
  const seenBaseNos = new Set<number>();
  const register = (baseNo: number | null, slotItemIds: number[]) => {
    if (slotItemIds.length === 0) return;
    if (baseNo !== null) {
      if (seenBaseNos.has(baseNo)) return;
      seenBaseNos.add(baseNo);
    }
    formations.push({ baseNo, slotItemIds });
  };

  const rawAirBaseAttacks = battle["air_base_air_attacks"] as
    | unknown[]
    | { attacks?: unknown[] }
    | null
    | undefined;
  const attacks = Array.isArray(rawAirBaseAttacks)
    ? rawAirBaseAttacks
    : Array.isArray(rawAirBaseAttacks?.attacks)
      ? rawAirBaseAttacks.attacks
      : [];

  for (const attack of attacks) {
    if (!attack || typeof attack !== "object") continue;
    const row = attack as Record<string, unknown>;
    const slotItemIds = toPositiveNumberArray(row["squadron_plane"]);
    const rawBaseNo = Number(
      row["airbase_base_no"] ?? row["base_id"] ?? Number.NaN,
    );
    const baseNo =
      Number.isFinite(rawBaseNo) && rawBaseNo > 0 ? Math.trunc(rawBaseNo) : null;
    register(baseNo, slotItemIds);
  }

  const assault =
    battle["air_base_assault"] && typeof battle["air_base_assault"] === "object"
      ? (battle["air_base_assault"] as Record<string, unknown>)
      : null;
  const assaultSquadron = toPositiveNumberArray(assault?.["squadron_plane"]);
  const assaultBaseNos = toPositiveNumberArray(assault?.["airbase_base_nos"]);
  if (assaultSquadron.length > 0) {
    if (assaultBaseNos.length > 0) {
      for (const baseNo of assaultBaseNos) {
        register(baseNo, assaultSquadron);
      }
    } else if (formations.length === 0) {
      register(null, assaultSquadron);
    }
  }

  return formations.sort((a, b) => {
    const aNo = a.baseNo ?? Number.MAX_SAFE_INTEGER;
    const bNo = b.baseNo ?? Number.MAX_SAFE_INTEGER;
    return aNo - bNo;
  });
}

function uniqueBattleIndexesInOrder(values: Array<unknown>): number[] {
  const ordered: number[] = [];
  const seen = new Set<number>();
  for (const raw of values) {
    if (raw === null || raw === undefined || raw === "") continue;
    const index = Number(raw);
    if (!Number.isFinite(index) || index < 0 || seen.has(index)) continue;
    seen.add(index);
    ordered.push(index);
  }
  return ordered;
}

// ── Main orchestrator component ───────────────────────────────────────────

export type BattleDetailLoadStatus = {
  items: MasterDataLoadStatusItem[];
  loading: boolean;
  progress: BattleDataProgress | null;
};

export default function BattleDetailPanel(props: {
  battleId: string;
  battleIndex?: number | null;
  datasetId?: string | null;
  repository?: BattleDataRepository;
  periods?: Array<{ period_tag: string; table_version?: string | null }>;
  onBattleIndexChange?: (index: number) => void;
  onLoadStatusChange?: (status: BattleDetailLoadStatus) => void;
}): JSX.Element {
  const repository = props.repository ?? new R2BattleRepository();
  const ownsRepository = !props.repository;
  let disposed = false;
  let activeLoadToken = 0;
  let lastLoadKey: string | null = null;
  let detailAbortController: AbortController | null = null;
  onCleanup(() => {
    disposed = true;
    detailAbortController?.abort();
    detailAbortController = null;
    if (ownsRepository) void repository.dispose();
  });

  const [battle, setBattle] = createSignal<Record<string, unknown> | null>(
    null,
  );
  const [fleets, setFleets] = createSignal<BattleFleets | null>(null);
  const [mstSlotItemById, setMstSlotItemById] = createSignal<Map<
    number,
    MstSlotItemRecord
  > | null>(null);
  const [mstShipById, setMstShipById] = createSignal<Map<
    number,
    MstShipRecord
  > | null>(null);
  const [mapLabel, setMapLabel] = createSignal<string | null>(null);
  const cellLabel = createMemo(() => {
    const b = battle();
    if (!b) return "-";
    const rawCellId = Number(b["cell_id"] ?? NaN);
    if (!Number.isFinite(rawCellId)) return "-";
    return resolveMapCellLabel(mapLabel(), rawCellId);
  });
  const [dropShipInfo, setDropShipInfo] = createSignal<DropShipInfo | null>(
    null,
  );
  function parseViewMode(raw: string | null): "phase" | "timeline" | null {
    if (raw === "phase" || raw === "timeline") return raw;
    return null;
  }

  const [loading, setLoading] = createSignal(true);
  const [localProgress, setLocalProgress] = createSignal<BattleDataProgress | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [errorDetail, setErrorDetail] = createSignal<string | null>(null);
  const [masterDataStatus, setMasterDataStatus] = createSignal<
    MasterDataLoadStatusItem[]
  >([
    { name: "mst_ship", status: "pending" },
    { name: "mst_slotitem", status: "pending" },
  ]);
  const [viewMode, setViewMode] = createSignal<"phase" | "timeline">("phase");
  const [showPhaseSeparators, setShowPhaseSeparators] = createSignal(false);
  const [urlStateReady, setUrlStateReady] = createSignal(false);
  const [requestedPeriodTag, setRequestedPeriodTag] =
    createSignal<string>("latest");
  const [requestedTableVersion, setRequestedTableVersion] =
    createSignal<string>("");
  const [requestedDatasetId, setRequestedDatasetId] =
    createSignal<string>("");

  const dataLoadItems = () => {
    const items = [...masterDataStatus()];
    if (repository.kind === "local-avro") {
      const diagnostic = errorDetail();
      items.push({
        name: "ローカル AVRO",
        status: loading() ? "pending" : error() ? "failed" : "success",
        detail: diagnostic ?? formatLocalProgress(localProgress(), false),
        ...(diagnostic === null ? {} : { diagnostic }),
      });
    }
    return items;
  };
  createEffect(() => {
    props.onLoadStatusChange?.({
      items: dataLoadItems(),
      loading: loading(),
      progress: localProgress(),
    });
  });
  const [resolvedTableVersion, setResolvedTableVersion] =
    createSignal<string | null>(null);
  const [resolvedPeriodTag, setResolvedPeriodTag] =
    createSignal<string | null>(null);
  const [battleIndexes, setBattleIndexes] = createSignal<number[]>([]);
  const [switchingBattleIndex, setSwitchingBattleIndex] = createSignal<
    number | null
  >(null);
  let loadedEnvBundle: {
    envUuid: string;
    periodTag: string;
    requestedTableVersion: string;
    datasetId?: string;
    battles: Record<string, BattleDetailPayload>;
    battleIndexes: number[];
    commonMstShip: Map<number, MstShipRecord>;
    commonMstSlotItem: Map<number, MstSlotItemRecord>;
  } | null = null;
  let displaySettingsModalRef!: HTMLDialogElement;

  function parseSemver(version: string): [number, number, number] | null {
    const trimmed = version.trim();
    const normalized = trimmed.startsWith("v") ? trimmed.slice(1) : trimmed;
    const match = normalized.match(/^(\d+)\.(\d+)\.(\d+)$/);
    if (!match) return null;
    return [Number(match[1]), Number(match[2]), Number(match[3])];
  }

  function isVersionBefore(version: string, threshold: string): boolean {
    const left = parseSemver(version);
    const right = parseSemver(threshold);
    if (!left || !right) return false;
    if (left[0] !== right[0]) return left[0] < right[0];
    if (left[1] !== right[1]) return left[1] < right[1];
    return left[2] < right[2];
  }

  function resolveConcreteBattlePeriodTag(): string | null {
    const resolved = resolvedPeriodTag()?.trim();
    if (resolved && resolved !== "latest" && resolved !== "all") {
      return resolved;
    }
    const requested = requestedPeriodTag().trim();
    if (requested && requested !== "latest" && requested !== "all") {
      return requested;
    }
    if (props.periods && props.periods.length > 0) {
      const b = battle();
      const rawTs = b ? (normalizeEpochMs(b["timestamp"]) ?? normalizeEpochMs(b["midnight_timestamp"])) : null;
      const battleTs: number | null = rawTs ?? extractTimestampFromUuidV7(props.battleId);
      if (battleTs !== null) {
        const match = props.periods.find((p) => {
          if (p.period_tag === "latest" || p.period_tag === "all") return false;
          const pMs = Date.parse(`${p.period_tag}T00:00:00Z`);
          return !Number.isNaN(pMs) && battleTs !== null && battleTs >= pMs;
        });
        if (match) return match.period_tag;
      }
      const latestConcrete = props.periods.find(
        (p) => p.period_tag !== "latest" && p.period_tag !== "all"
      );
      if (latestConcrete) return latestConcrete.period_tag;
    }
    return null;
  }

  function buildCurrentShareUrl(): string {
    const tableVersion = (resolvedTableVersion()?.trim()) || requestedTableVersion().trim();
    const periodTag = resolveConcreteBattlePeriodTag();
    const datasetId =
      props.datasetId !== undefined
        ? (props.datasetId ?? "").trim()
        : requestedDatasetId() || datasetIdFromSession(props.battleId.trim());
    const currentBattleIdx = activeBattleIndex();
    return buildShareBattleUrl(window.location.origin, {
      battleId: props.battleId,
      battleIndex: currentBattleIdx,
      ...(periodTag ? { periodTag } : {}),
      ...(tableVersion ? { tableVersion } : {}),
      ...(datasetId ? { datasetId } : {}),
      view: viewMode(),
      separators: viewMode() === "timeline" && showPhaseSeparators(),
    });
  }

  function datasetIdFromSession(envUuid: string): string {
    try {
      const raw = sessionStorage.getItem("battleDetail");
      if (!raw) return "";
      const record = jsonRecordOf(JSON.parse(raw) as unknown);
      if (record?.["uuid"] !== envUuid) return "";
      return typeof record["dataset_id"] === "string"
        ? record["dataset_id"].trim()
        : "";
    } catch {
      return "";
    }
  }

  const showLegacyAirbaseWarning = createMemo(() => {
    const b = battle();
    if (!b) return false;

    const hasData = (value: unknown): boolean => {
      if (value == null) return false;
      if (Array.isArray(value)) return value.length > 0;
      if (typeof value === "string") return value.trim().length > 0;
      if (typeof value === "object") return Object.keys(value as Record<string, unknown>).length > 0;
      return true;
    };

    const hasAirbaseContext =
      hasData(b["air_base_assault"]) ||
      hasData(b["air_base_air_attacks"]) ||
      hasData(b["destruction_battle"]);
    if (!hasAirbaseContext) return false;

    const resolved = resolvedTableVersion();
    const requested = requestedTableVersion().trim();
    const version = (resolved && resolved.trim()) || requested;
    if (!version) return false;
    return isVersionBefore(version, "0.6.0");
  });

  async function issueShareUrl(): Promise<boolean> {
    const shareUrl = buildCurrentShareUrl();
    const copied = await copyToClipboard(shareUrl);
    if (copied) {
      return true;
    }

    window.prompt(
      "自動コピーに失敗しました。以下を手動でコピーしてください:",
      shareUrl,
    );
    return false;
  }

  // Derived values
  const ts = createMemo(() => {
    const b = battle();
    if (!b) return "-";
    const tsValue =
      normalizeEpochMs(b["timestamp"]) ??
      normalizeEpochMs(b["midnight_timestamp"]);
    return tsValue
      ? new Date(tsValue).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" })
      : "-";
  });

  const mapText = createMemo(() => {
    const b = battle();
    if (!b) return "-";
    const mapAreaId = Number(b["maparea_id"] ?? NaN);
    const mapInfoNo = Number(b["mapinfo_no"] ?? NaN);
    if (!Number.isFinite(mapAreaId) || !Number.isFinite(mapInfoNo) || mapAreaId <= 0 || mapInfoNo <= 0) {
      const fallback = mapLabel();
      if (!fallback) return "-";
      const matched = fallback.match(/^(\d+)-(\d+)$/);
      if (!matched) return fallback;
      const fallbackAreaId = Number(matched[1]);
      const fallbackMapInfoNo = Number(matched[2]);
      if (
        !Number.isFinite(fallbackAreaId) ||
        !Number.isFinite(fallbackMapInfoNo) ||
        fallbackAreaId <= 0 ||
        fallbackMapInfoNo <= 0
      ) {
        return fallback;
      }
      return formatMapTextByIds(fallbackAreaId, fallbackMapInfoNo);
    }
    return formatMapTextByIds(mapAreaId, mapInfoNo);
  });

  const selectableBattleIndexes = createMemo(() => {
    const list = [...battleIndexes()];
    const current = Number(props.battleIndex ?? Number.NaN);
    if (Number.isFinite(current) && current >= 0 && !list.includes(current)) {
      list.push(current);
      list.sort((a, b) => a - b);
    }
    return uniqueBattleIndexesInOrder(list);
  });

  const activeBattleIndex = createMemo(() => {
    const pIdx = props.battleIndex;
    if (pIdx !== undefined && pIdx !== null && Number.isFinite(Number(pIdx)) && Number(pIdx) >= 0) {
      return Number(pIdx);
    }
    return selectableBattleIndexes()[0] ?? 0;
  });

  const formations = createMemo(() => {
    const b = battle();
    if (!b) return { f: "-", e: "-" };
    const formation = Array.isArray(b["formation"])
      ? b["formation"]
      : [];
    const fForm = b["f_formation"] ?? formation[0] ?? 0;
    const eForm = b["e_formation"] ?? formation[1] ?? 0;
    return {
      f: FORMATION_NAMES[Number(fForm)] ?? "-",
      e: FORMATION_NAMES[Number(eForm)] ?? "-",
    };
  });

  const airInfo = createMemo(() => {
    const b = battle();
    if (!b) return null;
    const openingAir = firstJsonRecordOf(b["opening_air_attack"]);
    if (!openingAir) return null;
    const fDamages = Array.isArray(openingAir["f_damages"])
      ? openingAir["f_damages"]
      : [];
    const eDamages = Array.isArray(openingAir["e_damages"])
      ? openingAir["e_damages"]
      : [];
    const hasAnyAirDamage =
      fDamages.some((d) => (Number(d ?? 0) || 0) > 0) ||
      eDamages.some((d) => (Number(d ?? 0) || 0) > 0);
    const fPlaneFrom = Array.isArray(openingAir["f_plane_from"])
      ? openingAir["f_plane_from"]
      : [];
    const ePlaneFrom = Array.isArray(openingAir["e_plane_from"])
      ? openingAir["e_plane_from"]
      : [];
    const hasAnyAirSortie = fPlaneFrom.length > 0 || ePlaneFrom.length > 0;
    if (!hasAnyAirDamage && !hasAnyAirSortie) {
      return null;
    }
    const airSup = openingAir["air_superiority"];
    if (airSup === null || airSup === undefined || airSup === "") {
      return null;
    }
    const airSupNum = Number(airSup);
    if (!Number.isFinite(airSupNum)) {
      return null;
    }
    return AIR_STATE[airSupNum] ?? null;
  });

  const rank = createMemo(() => {
    const b = battle();
    if (!b) return "-";
    return String(jsonRecordOf(b["battle_result"])?.["win_rank"] ?? "-");
  });

  const rankCls = createMemo(() => RANK_COLORS[rank()] ?? "");

  const dropInfo = createMemo(() => {
    const drop = dropShipInfo();
    if (!drop) return null;
    return drop;
  });

  const airBaseFormations = createMemo(() => resolveAirBaseFormations(battle()));
  const friendlyShipsWithEscape = createMemo(() => {
    const ships = fleets()?.friendlyShips ?? [];
    const escapedIndices = resolveEscapedShipIndices(battle());
    if (escapedIndices.size === 0) return ships;
    return ships.map((ship, idx) =>
      escapedIndices.has(idx) ? { ...ship, escaped: true } : ship,
    );
  });
  const supportShips = createMemo(() =>
    resolveSupportShips(battle(), mstShipById()),
  );
  const friendlyForceShips = createMemo(() =>
    resolveFriendlyForceShips(battle(), mstShipById(), mstSlotItemById()),
  );

  // ── Data loading ──────────────────────────────────────────────────

  async function loadBattle(params: {
    envUuid: string;
    requestedBattleIndex: number;
    requestedPeriod: string;
    tableVersion: string;
    datasetId: string;
    loadToken: number;
    signal: AbortSignal;
  }): Promise<void> {
    const {
      envUuid,
      requestedBattleIndex,
      requestedPeriod,
      tableVersion,
      datasetId,
      loadToken,
      signal,
    } = params;
    const isCurrentLoad = () =>
      !disposed && loadToken === activeLoadToken && !signal.aborted;
    const reportProgress = (progress: BattleDataProgress) => {
      if (isCurrentLoad()) setLocalProgress(progress);
    };
    if (!battle()) {
      setResolvedTableVersion(null);
      setResolvedPeriodTag(null);
    }
    if (!battle()) {
      setMasterDataStatus([
        { name: "mst_ship", status: "pending" },
        { name: "mst_slotitem", status: "pending" },
      ]);
    }
    setLocalProgress(null);
    setErrorDetail(null);
    // Try to load from sessionStorage first (quick preview)
    const battleData = sessionStorage.getItem("battleDetail");
    if (battleData) {
      try {
        const parsed: unknown = JSON.parse(battleData);
        const parsedRecord = jsonRecordOf(parsed);
        // Only use the cached data if it matches the current battleId to avoid
        // showing a stale preview from a previously visited battle.
        const cachedUuid =
          typeof parsedRecord?.["env_uuid"] === "string"
            ? parsedRecord["env_uuid"]
            : (typeof parsedRecord?.["uuid"] === "string" ? parsedRecord["uuid"] : null);
        const cachedIndex =
          typeof parsedRecord?.["index"] === "number"
            ? parsedRecord["index"]
            : (typeof parsedRecord?.["battle_index"] === "number" ? parsedRecord["battle_index"] : null);
        const cachedMatchesCurrent =
          cachedUuid === envUuid &&
          (cachedIndex === null || cachedIndex === requestedBattleIndex);
        if (parsedRecord && cachedMatchesCurrent) {
          const preloaded = {
            ...parsedRecord,
            timestamp:
              normalizeEpochMs(parsedRecord["timestamp"]) ??
              normalizeEpochMs(parsedRecord["midnight_timestamp"]) ??
              null,
          };
          if (disposed || loadToken !== activeLoadToken) return;
          setBattle(preloaded);
          setFleets({ friendlyShips: [], enemyShips: [] });
          setDropShipInfo(null);
        }
      } catch (e) {
        console.error("Failed to parse session battle data:", e);
      }
    }

    try {
      let effectiveTableVersion: string | null = tableVersion || null;

      const resolveBattleIndexesFallback = async (): Promise<number[]> => {
        try {
          const overview = (await repository.getOverview({
            periodTag: requestedPeriod,
            ...(tableVersion ? { tableVersion } : {}),
            ...(datasetId ? { datasetId } : {}),
            limitBlocks: 120,
            limitRecords: 20000,
            signal,
          }, repository.kind === "local-avro" ? { onProgress: reportProgress } : {})) as BattleOverviewPayload;
          const orderedRows = (overview.battles || [])
            .filter((row) => String(row["env_uuid"] ?? "") === envUuid)
            .map((row) => ({
              index: Number(row["index"] ?? Number.NaN),
              ts:
                normalizeEpochMs(row["timestamp"]) ??
                normalizeEpochMs(row["midnight_timestamp"]),
            }))
            .filter((row) => Number.isFinite(row.index) && row.index >= 0)
            .sort((a, b) => {
              const aTs = a.ts ?? Number.MAX_SAFE_INTEGER;
              const bTs = b.ts ?? Number.MAX_SAFE_INTEGER;
              if (aTs !== bTs) return aTs - bTs;
              return a.index - b.index;
            });
          return uniqueBattleIndexesInOrder(orderedRows.map((row) => row.index));
        } catch {
          return [];
        }
      };

      if (!envUuid) {
        setMasterDataStatus([]);
        setBattle(null);
        setLoading(false);
        return;
      }

      let effectiveBattleIndex = Number.isFinite(requestedBattleIndex) && requestedBattleIndex >= 0
        ? requestedBattleIndex
        : -1;

      if (loadedEnvBundle && loadedEnvBundle.envUuid !== envUuid) {
        loadedEnvBundle = null;
      }

      const bundleMatches =
        loadedEnvBundle !== null &&
        loadedEnvBundle.envUuid === envUuid &&
        loadedEnvBundle.periodTag === requestedPeriod &&
        loadedEnvBundle.requestedTableVersion === tableVersion &&
        (loadedEnvBundle.datasetId || "") === datasetId;

      const fetchSingleDetail = async (targetIdx: number): Promise<BattleDetailPayload> => {
        const localMasterData =
          repository.kind === "local-avro"
            ? await Promise.all([getMstShipById(signal), getMstSlotItemById(signal)])
            : null;
        return (await repository.getDetail({
          envUuid,
          battleIndex: targetIdx >= 0 ? targetIdx : 0,
          periodTag: requestedPeriod,
          ...(tableVersion ? { tableVersion } : {}),
          ...(datasetId ? { datasetId } : {}),
          ...(localMasterData
            ? {
                masterShips: [...localMasterData[0].values()],
                masterSlotItems: [...localMasterData[1].values()],
              }
            : {}),
          signal,
        }, repository.kind === "local-avro" ? { onProgress: reportProgress } : {})) as BattleDetailPayload;
      };

      let payload: BattleDetailPayload;
      try {
        const cachedBattle = effectiveBattleIndex >= 0
          ? loadedEnvBundle?.battles[String(effectiveBattleIndex)]
          : (loadedEnvBundle?.battleIndexes?.[0] !== undefined
              ? loadedEnvBundle.battles[String(loadedEnvBundle.battleIndexes[0])]
              : undefined);

        if (bundleMatches && cachedBattle) {
          // Instant local render from already-downloaded sortie bundle (0ms, zero network)
          payload = cachedBattle;
          if (effectiveBattleIndex < 0 && loadedEnvBundle?.battleIndexes?.[0] !== undefined) {
            effectiveBattleIndex = loadedEnvBundle.battleIndexes[0];
            props.onBattleIndexChange?.(effectiveBattleIndex);
          }
        } else if (typeof repository.getEnvDetail === "function") {
          try {
            const envPayload = await repository.getEnvDetail({
              envUuid,
              periodTag: requestedPeriod,
              ...(tableVersion ? { tableVersion } : {}),
              ...(datasetId ? { datasetId } : {}),
              signal,
            });
            if (!isCurrentLoad()) return;
            if (envPayload && envPayload.battles && Object.keys(envPayload.battles).length > 0) {
              if (typeof envPayload.period_tag === "string" && envPayload.period_tag.trim() && envPayload.period_tag !== "latest" && envPayload.period_tag !== "all") {
                setResolvedPeriodTag(envPayload.period_tag.trim());
              }
              const bIndexes = Object.keys(envPayload.battles)
                .map(Number)
                .filter((n) => Number.isFinite(n) && n >= 0)
                .sort((a, b) => a - b);

              // Build unified common master data from all battles in the sortie
              const commonShip = new Map<number, MstShipRecord>();
              const commonSlot = new Map<number, MstSlotItemRecord>();
              for (const b of Object.values(envPayload.battles)) {
                const sMap = parseMstShipMap(b.refs?.mst_ship);
                for (const [id, row] of sMap.entries()) commonShip.set(id, row);
                const iMap = parseMstSlotItemMap(b.refs?.mst_slotitem);
                for (const [id, row] of iMap.entries()) commonSlot.set(id, row);
              }

              loadedEnvBundle = {
                envUuid,
                periodTag: requestedPeriod,
                requestedTableVersion: tableVersion,
                datasetId,
                battles: envPayload.battles,
                battleIndexes: bIndexes,
                commonMstShip: commonShip,
                commonMstSlotItem: commonSlot,
              };

              let resolvedBattleIdx = effectiveBattleIndex;
              if (resolvedBattleIdx < 0 || !envPayload.battles[String(resolvedBattleIdx)]) {
                resolvedBattleIdx = bIndexes[0] ?? 0;
                effectiveBattleIndex = resolvedBattleIdx;
                props.onBattleIndexChange?.(resolvedBattleIdx);
              }

              const envBattle = envPayload.battles[String(resolvedBattleIdx)];
              if (envBattle) {
                payload = envBattle;
              } else {
                payload = await fetchSingleDetail(resolvedBattleIdx);
              }
            } else {
              payload = await fetchSingleDetail(effectiveBattleIndex >= 0 ? effectiveBattleIndex : 0);
            }
          } catch (error) {
            if (!isCurrentLoad()) return;
            console.warn("Failed to load sortie bundle; trying battle detail:", error);
            payload = await fetchSingleDetail(effectiveBattleIndex >= 0 ? effectiveBattleIndex : 0);
          }
        } else {
          payload = await fetchSingleDetail(effectiveBattleIndex >= 0 ? effectiveBattleIndex : 0);
        }
      } catch (error) {
        if (!isCurrentLoad()) return;
        const status =
          error instanceof BattleRepositoryHttpError ? error.status : null;
        if (status === 400) {
          setMasterDataStatus([]);
          setBattleIndexes([]);
          setErrorDetail(formatDetailLoadError(error, repository, requestedPeriod, envUuid, requestedBattleIndex, localProgress()));
          setError("battle_index または env_uuid が不正です");
          return;
        }
        if (status === 404) {
          setMasterDataStatus([]);
          setBattleIndexes([]);
          setErrorDetail(formatDetailLoadError(error, repository, requestedPeriod, envUuid, requestedBattleIndex, localProgress()));
          setError("指定された env_uuid / battle_index の戦闘が見つかりませんでした");
          return;
        }
        throw error;
      }

      if (!isCurrentLoad()) return;
      const currentBundle = loadedEnvBundle?.envUuid === envUuid &&
        loadedEnvBundle.periodTag === requestedPeriod &&
        loadedEnvBundle.requestedTableVersion === tableVersion &&
        (loadedEnvBundle.datasetId || "") === datasetId
        ? loadedEnvBundle
        : null;
      const indexesFromBundle = currentBundle?.battleIndexes;
      const indexesFromPayload = Array.isArray(payload.battle_indexes)
        ? uniqueBattleIndexesInOrder(payload.battle_indexes)
        : [];
      const effectiveIndexes =
        indexesFromBundle && indexesFromBundle.length > 0
          ? indexesFromBundle
          : indexesFromPayload;
      if (effectiveIndexes.length > 0) {
        setBattleIndexes(effectiveIndexes);
      } else {
        const fallbackIndexes = await resolveBattleIndexesFallback();
        if (!isCurrentLoad()) return;
        setBattleIndexes(fallbackIndexes);
      }
      setResolvedTableVersion(
        typeof payload.table_version === "string" && payload.table_version.trim()
          ? payload.table_version.trim()
          : effectiveTableVersion,
      );
      if (typeof payload.period_tag === "string" && payload.period_tag.trim() && payload.period_tag !== "latest" && payload.period_tag !== "all") {
        setResolvedPeriodTag(payload.period_tag.trim());
      }
      const detailBattle = payload.battle ?? null;
      if (detailBattle) {
          const resolvedMstShip = new Map(currentBundle?.commonMstShip ?? parseMstShipMap(payload.refs?.mst_ship));
          const resolvedMstSlotItem = new Map(currentBundle?.commonMstSlotItem ?? parseMstSlotItemMap(payload.refs?.mst_slotitem));

          // Fast render: immediately apply pre-resolved refs without waiting for full 1MB master-data download
          let effectiveMstShip = new Map(resolvedMstShip);
          let effectiveMstSlotItem = new Map(resolvedMstSlotItem);

          const applyBattleState = (
            shipMap: Map<number, MstShipRecord>,
            slotItemMap: Map<number, MstSlotItemRecord>,
          ) => {
            const dropShipId =
              Number(jsonRecordOf(detailBattle["battle_result"])?.["drop_ship_id"] ?? 0) || 0;
            const dropShip = dropShipId > 0 ? shipMap.get(dropShipId) : null;
            const mapAreaId = Number(detailBattle["maparea_id"] ?? NaN);
            const mapInfoNo = Number(detailBattle["mapinfo_no"] ?? NaN);
            const linkedCell = Array.isArray(payload.linked?.cells)
              ? payload.linked?.cells.find((row) => {
                  const area = Number(row["maparea_id"] ?? NaN);
                  const info = Number(row["mapinfo_no"] ?? NaN);
                  return (
                    Number.isFinite(area) &&
                    Number.isFinite(info) &&
                    area > 0 &&
                    info > 0
                  );
                })
              : undefined;
            const fallbackMapAreaId = Number(linkedCell?.["maparea_id"] ?? NaN);
            const fallbackMapInfoNo = Number(linkedCell?.["mapinfo_no"] ?? NaN);
            const resolvedMapAreaId =
              Number.isFinite(mapAreaId) && mapAreaId > 0
                ? mapAreaId
                : fallbackMapAreaId;
            const resolvedMapInfoNo =
              Number.isFinite(mapInfoNo) && mapInfoNo > 0
                ? mapInfoNo
                : fallbackMapInfoNo;

            if (disposed || loadToken !== activeLoadToken) return;
            const currentMapKey =
              Number.isFinite(resolvedMapAreaId) &&
              Number.isFinite(resolvedMapInfoNo) &&
              resolvedMapAreaId > 0 &&
              resolvedMapInfoNo > 0
                ? `${resolvedMapAreaId}-${resolvedMapInfoNo}`
                : null;
            if (currentMapKey) {
              ensureMapLabels(currentMapKey);
            }
            setBattle(detailBattle);
            setFleets({
              friendlyShips: parseFleetRecords(payload.derived?.friendly_fleet, shipMap, slotItemMap),
              enemyShips: parseFleetRecords(payload.derived?.enemy_fleet, shipMap, slotItemMap),
            });
            setMstSlotItemById(slotItemMap);
            setMstShipById(shipMap);
            setMapLabel(currentMapKey);
            setDropShipInfo(
              dropShipId > 0
                ? {
                    shipId: dropShipId,
                    name: String(dropShip?.["name"] ?? `艦#${dropShipId}`),
                    bannerUrl: bannerUrl(dropShipId, { f: "auto" }),
                  }
                : null,
            );
          };

          // Step 1: Render immediately
          applyBattleState(effectiveMstShip, effectiveMstSlotItem);

          // Step 2: If payload.refs provided all needed data, avoid downloading 1MB of full master data
          const hasCompleteRefs =
            payload.refs !== undefined &&
            (resolvedMstShip.size > 0 || (Array.isArray(payload.refs.mst_ship) && payload.refs.mst_ship.length === 0));
          if (hasCompleteRefs) {
            setMasterDataStatus([
              {
                name: "mst_ship",
                status: "success",
                detail: `${resolvedMstShip.size}件 (同梱)`,
              },
              {
                name: "mst_slotitem",
                status: "success",
                detail: `${resolvedMstSlotItem.size}件 (同梱)`,
              },
            ]);
          } else {
            // Fallback: only fetch full master data if refs were missing
            void (async () => {
              try {
                const [fullMstShip, fullMstSlotItem] = await Promise.all([
                  getMstShipById(signal),
                  getMstSlotItemById(signal),
                ]);
                if (disposed || loadToken !== activeLoadToken) return;
                const mergedShip = new Map(fullMstShip);
                for (const [id, row] of resolvedMstShip.entries()) {
                  mergedShip.set(id, row);
                }
                const mergedSlotItem = new Map(fullMstSlotItem);
                for (const [id, row] of resolvedMstSlotItem.entries()) {
                  mergedSlotItem.set(id, row);
                }
                effectiveMstShip = mergedShip;
                effectiveMstSlotItem = mergedSlotItem;
                setMasterDataStatus([
                  {
                    name: "mst_ship",
                    status: mergedShip.size > 0 ? "success" : "failed",
                    detail:
                      mergedShip.size > resolvedMstShip.size
                        ? `${resolvedMstShip.size}件 + 補完${mergedShip.size - resolvedMstShip.size}件`
                        : `${resolvedMstShip.size}件`,
                  },
                  {
                    name: "mst_slotitem",
                    status: mergedSlotItem.size > 0 ? "success" : "failed",
                    detail:
                      mergedSlotItem.size > resolvedMstSlotItem.size
                        ? `${resolvedMstSlotItem.size}件 + 補完${mergedSlotItem.size - resolvedMstSlotItem.size}件`
                        : `${resolvedMstSlotItem.size}件`,
                  },
                ]);
                applyBattleState(mergedShip, mergedSlotItem);
              } catch {
                // Ignore background error if partial data already rendered
              }
            })();
          }

          void getWeaponIconFrames(signal).catch(() => undefined);
        return;
      }
      throw new Error("detail response did not contain a battle");
    } catch (e) {
      if (!isCurrentLoad()) return;
      console.error("Failed to load battle detail:", e);
      const diagnostic = formatDetailLoadError(
        e,
        repository,
        requestedPeriod,
        envUuid,
        requestedBattleIndex,
        localProgress(),
      );
      // Battle loading failed — hide the master data alert since it's irrelevant
      // when there is no battle to display names for.
      setMasterDataStatus([]);
      setBattleIndexes([]);
      if (disposed || loadToken !== activeLoadToken) return;
      setErrorDetail(diagnostic);
      setError("戦闘詳細の読込に失敗しました。詳細はデータ読込エラーを確認してください。");
    } finally {
      if (disposed || loadToken !== activeLoadToken) return;
      setLoading(false);
      setSwitchingBattleIndex(null);
    }
  }

  onMount(() => {
    const params = new URLSearchParams(window.location.search);
    const periodTag = params.get("period_tag")?.trim();
    if (periodTag) {
      setRequestedPeriodTag(periodTag);
    }
    const tableVersion = params.get("table_version")?.trim();
    if (tableVersion) {
      setRequestedTableVersion(tableVersion);
    }
    const datasetId = params.get("dataset_id")?.trim();
    if (datasetId) {
      setRequestedDatasetId(datasetId);
    }
    const initialView = parseViewMode(params.get("view"));
    if (initialView) {
      setViewMode(initialView);
    }
    setShowPhaseSeparators(params.get("separators") === "1");
    setUrlStateReady(true);

    const onOpenSettings = () => {
      displaySettingsModalRef?.showModal();
    };
    const onShare = async () => {
      const ok = await issueShareUrl();
      window.dispatchEvent(
        new CustomEvent("battle-detail-share-status", {
          detail: ok ? "success" : "error",
        }),
      );
    };

    window.addEventListener("battle-detail-open-display-settings", onOpenSettings);
    window.addEventListener("battle-detail-share", onShare as EventListener);
    onCleanup(() => {
      window.removeEventListener(
        "battle-detail-open-display-settings",
        onOpenSettings,
      );
      window.removeEventListener("battle-detail-share", onShare as EventListener);
    });
  });

  createEffect(() => {
    if (!urlStateReady()) return;
    const envUuid = props.battleId.trim();
    const idx = Number(props.battleIndex ?? Number.NaN);
    const requestedPeriod = requestedPeriodTag();
    const tableVersion = requestedTableVersion().trim();
    const datasetId =
      props.datasetId !== undefined
        ? (props.datasetId ?? "").trim()
        : requestedDatasetId() || datasetIdFromSession(envUuid);
    if (!envUuid) {
      ++activeLoadToken;
      detailAbortController?.abort();
      loadedEnvBundle = null;
      lastLoadKey = null;
      setBattle(null);
      setFleets(null);
      setBattleIndexes([]);
      setLoading(false);
      return;
    }

    const loadKey = `${envUuid}::${idx}::${requestedPeriod}::${tableVersion}::${datasetId}`;
    if (loadKey === lastLoadKey) return;
    lastLoadKey = loadKey;

    const loadToken = ++activeLoadToken;
    detailAbortController?.abort();
    const abortController = new AbortController();
    detailAbortController = abortController;
    const currentFleets = untrack(() => fleets());
    const hasCachedBattle =
      loadedEnvBundle !== null &&
      loadedEnvBundle.envUuid === envUuid &&
      loadedEnvBundle.periodTag === requestedPeriod &&
      loadedEnvBundle.requestedTableVersion === tableVersion &&
      (loadedEnvBundle.datasetId || "") === datasetId &&
      Boolean(loadedEnvBundle.battles[String(idx >= 0 ? idx : (loadedEnvBundle.battleIndexes[0] ?? 0))]);
    if (!hasCachedBattle || !currentFleets?.friendlyShips?.length) {
      setLoading(true);
    }
    setError(null);
    untrack(() => {
      void loadBattle({
        envUuid,
        requestedBattleIndex: idx,
        requestedPeriod,
        tableVersion,
        datasetId,
        loadToken,
        signal: abortController.signal,
      });
    });
  });

  createEffect(() => {
    if (!urlStateReady()) return;
    const url = new URL(window.location.href);
    url.searchParams.set("view", viewMode());
    if (viewMode() === "timeline" && showPhaseSeparators()) {
      url.searchParams.set("separators", "1");
    } else {
      url.searchParams.delete("separators");
    }
    const concreteTag = resolvedPeriodTag();
    if (concreteTag && concreteTag !== "latest" && concreteTag !== "all") {
      if (url.searchParams.get("period_tag") === "latest" || !url.searchParams.has("period_tag")) {
        url.searchParams.set("period_tag", concreteTag);
      }
    }
    window.history.replaceState({}, "", url.toString());
  });

  // ── Render ────────────────────────────────────────────────────────

  const isUnselected = () => !props.battleId || props.battleId.trim() === "";

  return (
    <div class="max-w-[1280px] mx-auto px-4 pt-2 pb-8">
      <Show when={selectableBattleIndexes().length > 1}>
        <div class="mb-4 flex items-center gap-3">
          <div class="flex-1 min-w-0">
            <div
              role="tablist"
              aria-label="戦目切り替え"
              class="inline-flex max-w-full items-center gap-1 rounded-lg bg-base-200/50 px-1.5 py-1 overflow-x-auto"
            >
              <For each={selectableBattleIndexes()}>
                {(idx, order) => {
                  const active = () => activeBattleIndex() === idx;
                  return (
                    <>
                      <Show when={order() > 0}>
                        <svg
                          xmlns="http://www.w3.org/2000/svg"
                          class="h-3 w-3 text-base-content/35 shrink-0 select-none"
                          viewBox="0 0 20 20"
                          fill="currentColor"
                          aria-hidden="true"
                        >
                          <path
                            fill-rule="evenodd"
                            d="M7.21 14.77a.75.75 0 01.02-1.06L11.168 10 7.23 6.29a.75.75 0 111.04-1.08l4.5 4.25a.75.75 0 010 1.08l-4.5 4.25a.75.75 0 01-1.06-.02z"
                            clip-rule="evenodd"
                          />
                        </svg>
                      </Show>
                      <button
                        id={`battle-sortie-step-${idx}`}
                        type="button"
                        role="tab"
                        aria-selected={active()}
                        class={`px-2.5 py-1 rounded-md text-xs font-medium border transition-colors whitespace-nowrap cursor-pointer ${
                          active()
                            ? "bg-base-100 border-base-300 text-base-content"
                            : "bg-transparent border-transparent text-base-content/60 hover:text-base-content"
                        }`}
                        onClick={() => {
                          if (!Number.isFinite(idx) || idx === activeBattleIndex()) return;
                          setSwitchingBattleIndex(idx);
                          props.onBattleIndexChange?.(idx);
                        }}
                      >
                        {order() + 1}戦目
                      </button>
                    </>
                  );
                }}
              </For>
            </div>
          </div>
          <Show when={switchingBattleIndex() !== null}>
            <span class="text-xs text-base-content/60 inline-flex items-center gap-1.5 shrink-0">
              <span class="loading loading-spinner loading-xs" />
              読込中...
            </span>
          </Show>
        </div>
      </Show>

      <Show when={showLegacyAirbaseWarning()}>
        <div class="alert alert-warning mb-3">
          <span>
            既知の制限: table_version が 0.6.0 未満のデータでは基地情報の解決に不具合があり、
            戦闘詳細の基地航空隊表示が不正確になる場合があります。
          </span>
        </div>
      </Show>

      {/* Unselected Guidance */}
      <Show when={isUnselected()}>
        <div class="rounded-lg border border-base-content/10 bg-base-200/30 p-6 text-center my-4">
          <p class="text-sm font-medium text-base-content/80">戦闘が選択されていません</p>
          <p class="mt-1 text-xs text-base-content/60">
            上部のタブ（「戦闘一覧」や「マップ」など）から確認したい戦闘を選択してください。
          </p>
        </div>
      </Show>

      {/* Error banner */}
        <Show when={error() && !isUnselected()}>
          <div class="fusou-card mb-6">
            <div class="fusou-card-body">
              <h2 class="card-title">戦闘詳細</h2>
              <span
                class={
                  error()!.includes("エラー") ? "text-error" : "text-warning"
                }
              >
                {error()}
              </span>
            </div>
          </div>
        </Show>

      <Show when={battle()}>
        {(b) => (
          <>
            {/* Unified Battle Header (Details + Formation + Air State + Result) */}
            <div class="fusou-card mb-6">
              <div class="fusou-card-body space-y-4">
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <h2 class="card-title text-lg">戦闘詳細</h2>
                  <div class="flex items-center gap-2 text-sm">
                    <span class="text-xs text-base-content/55">戦闘結果</span>
                    <span class={`text-xl font-bold font-mono leading-none ${rankCls()}`}>
                      {rank()}
                    </span>
                  </div>
                </div>

                {/* Primary metadata (borderless) */}
                <div class="grid grid-cols-1 md:grid-cols-3 gap-x-6 gap-y-3 text-sm">
                  <div>
                    <div class="text-[11px] text-base-content/55 mb-0.5">日時</div>
                    <div class="font-semibold tabular-nums">{ts()}</div>
                  </div>
                  <div class="min-w-0">
                    <div class="text-[11px] text-base-content/55 mb-0.5">海域</div>
                    <div class="font-semibold break-words">{mapText()}</div>
                  </div>
                  <div>
                    <div class="text-[11px] text-base-content/55 mb-0.5">セル</div>
                    <div class="font-semibold">{cellLabel()}</div>
                  </div>
                </div>

                {/* Formation, Air State, Drop (borderless) */}
                <div class="grid grid-cols-1 md:grid-cols-3 gap-x-6 gap-y-3 text-sm pt-3 border-t border-base-300/60">
                  <div>
                    <div class="text-[11px] text-base-content/55 mb-0.5">陣形</div>
                    <div class="flex items-baseline gap-2.5 flex-wrap">
                      <span class="inline-flex items-baseline gap-1.5">
                        <span class="text-[11px] text-info">味方</span>
                        <span class="font-semibold">{formations().f}</span>
                      </span>
                      <span class="text-base-content/35 text-xs">vs</span>
                      <span class="inline-flex items-baseline gap-1.5">
                        <span class="text-[11px] text-error">敵</span>
                        <span class="font-semibold">{formations().e}</span>
                      </span>
                    </div>
                  </div>

                  <div>
                    <div class="text-[11px] text-base-content/55 mb-0.5">制空</div>
                    <Show
                      when={airInfo()}
                      fallback={<span class="text-xs text-base-content/45">航空戦なし</span>}
                    >
                      {(air) => (
                        <div class={`font-semibold ${air().cls}`}>{air().label}</div>
                      )}
                    </Show>
                  </div>

                  <div>
                    <div class="text-[11px] text-base-content/55 mb-0.5">ドロップ艦</div>
                    <Show
                      when={dropInfo()}
                      fallback={<span class="text-xs text-base-content/45">なし</span>}
                    >
                      {(drop) => (
                        <div class="flex items-center gap-2 min-w-0">
                          <ShipBanner
                            src={drop().bannerUrl}
                            alt={drop().name}
                            class="h-6 w-24"
                          />
                          <span class="truncate text-xs font-medium">{drop().name}</span>
                        </div>
                      )}
                    </Show>
                  </div>
                </div>
              </div>
            </div>

            {/* Fleet Formations (Proposal B: 3-Lane Fixed Comparison) */}
            <BattleFleetFormation
              friendlyShips={friendlyShipsWithEscape()}
              enemyShips={fleets()?.enemyShips ?? []}
              supportShips={supportShips()}
              friendlyForceShips={friendlyForceShips()}
              airBaseFormations={airBaseFormations()}
              mstSlotItemById={mstSlotItemById()}
              loading={loading()}
              enemyEmptyLabel={
                !battle()?.["e_formation"] || !battle()?.["e_deck_id"]
                  ? "敵艦隊なし（航空偵察・非戦闘マス）"
                  : "敵艦隊データなし"
              }
            />

            {/* Battle Phases / Timeline */}
            <div class="fusou-card">
              <div class="fusou-card-body">
                <div class="flex items-center justify-between gap-4 mb-4 flex-wrap">
                  <h3 class="card-title text-lg">戦闘フェーズ</h3>
                  <div
                    role="tablist"
                    aria-label="戦闘表示モード"
                    class="inline-flex items-center gap-1 rounded-lg bg-base-200/50 px-1.5 py-1"
                  >
                    <button
                      id="battle-view-mode-phase"
                      type="button"
                      role="tab"
                      aria-selected={viewMode() === "phase"}
                      class={`px-2.5 py-1 rounded-md text-xs font-medium border transition-colors cursor-pointer whitespace-nowrap ${
                        viewMode() === "phase"
                          ? "bg-base-100 border-base-300 text-base-content"
                          : "bg-transparent border-transparent text-base-content/60 hover:text-base-content"
                      }`}
                      onClick={() => setViewMode("phase")}
                    >
                      フェーズ表示
                    </button>
                    <button
                      id="battle-view-mode-timeline"
                      type="button"
                      role="tab"
                      aria-selected={viewMode() === "timeline"}
                      class={`px-2.5 py-1 rounded-md text-xs font-medium border transition-colors cursor-pointer whitespace-nowrap ${
                        viewMode() === "timeline"
                          ? "bg-base-100 border-base-300 text-base-content"
                          : "bg-transparent border-transparent text-base-content/60 hover:text-base-content"
                      }`}
                      onClick={() => setViewMode("timeline")}
                    >
                      タイムライン表示
                    </button>
                  </div>
                </div>

                {/* Phase detail view */}
                <Show when={viewMode() === "phase"}>
                  <div>
                    <BattlePhaseView
                      battle={b()}
                      fleets={fleets()}
                      mstSlotItemById={mstSlotItemById()}
                      mstShipById={mstShipById()}
                      showLegacyAirbasePhaseWarning={showLegacyAirbaseWarning()}
                    />
                  </div>
                </Show>

                {/* Timeline view */}
                <Show when={viewMode() === "timeline"}>
                  <div>
                    <BattleTimelineView
                      battle={b()}
                      fleets={fleets()}
                      mstSlotItemById={mstSlotItemById()}
                      mstShipById={mstShipById()}
                      showPhaseSeparators={showPhaseSeparators()}
                      showLegacyAirbasePhaseWarning={showLegacyAirbaseWarning()}
                    />
                  </div>
                </Show>
              </div>
            </div>
          </>
        )}
      </Show>

      {/* Display settings modal */}
      <BattleDisplaySettingsModal
        ref={(el) => {
          displaySettingsModalRef = el;
        }}
        showPhaseSeparators={showPhaseSeparators}
        setShowPhaseSeparators={setShowPhaseSeparators}
      />

      {/* Loading state (only when no preloaded data yet) */}
      <Show when={loading() && !battle() && !isUnselected()}>
        <div class="fusou-card mb-6">
          <div class="fusou-card-body py-12">
            <LoadingState message="戦闘詳細データを読込中..." size="lg" minHeight="min-h-[240px]" />
          </div>
        </div>
      </Show>
    </div>
  );
}
