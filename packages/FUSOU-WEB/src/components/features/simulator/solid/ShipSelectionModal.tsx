/** @jsxImportSource solid-js */
import { ShipTypeBadge } from "@/components/common/solid/ShipTypeBadge";
import { createSignal, createMemo, createEffect, Show, For } from "solid-js";
import { VList, type VListHandle } from "virtua/solid";
import { useStore } from "@nanostores/solid";
import type { MstShipData } from "@/features/simulator/types";
import { STYPE_NAMES, STYPE_SHORT, SPEED_NAMES, ENEMY_ID_THRESHOLD } from "@/features/simulator/constants";
import { canAssignShipWithoutWorseningCombinedRules } from "@/features/simulator/combined-fleet";
import { bannerUrl } from "@/features/simulator/equip-calc";
import { SHIP_ROW_PITCH, HEADER_HEIGHT } from "@/features/simulator/virtual-scroll";
import { consumeShipModalCallback, setShipModalSideFilter, setShipModalSource } from "@/features/simulator/simulator-mutations";
import { getCombinedFleetType, getFleetState, getMasterShip, getMasterShips, getShipModalCurrentId, getShipModalTarget, getShipModalSideFilter, getShipModalSource, getSnapshotShips, hasSnapshotShips, isWorkspaceReadOnly } from "@/features/simulator/simulator-selectors";
import { cachedFetch } from "@/utils/fetchCache";
import { masterDataStatusStore } from "@/features/simulator/data-loader";
import {
  ShipGrowthBoundsResponseSchema,
  ShipGrowthSummaryResponseSchema,
  applyShipStatsCapsFallback,
  applyShipStatsMinBoundsFallback,
  deriveShipGrowthCapsFromBounds,
  deriveShipGrowthMinBounds,
  mergeShipGrowthCaps,
  needsStatFallback,
  normalizeShipGrowthCaps,
  resolveShipMinLevel,
  selectLatestShipGrowthPeriod,
  type NormalizedShipGrowthCaps,
  type NormalizedShipGrowthMinBounds,
} from "@/features/simulator/ship-growth-utils";
import {
  PickerQuickAccess,
  type PickerQuickAccessEntry,
} from "./picker-quick-access";
import { ShipListRow } from "@/components/common/solid/ship-list-row";
import { LoadingState } from "@/components/common/solid/LoadingState";
import { EmptyState } from "@/components/common/solid/EmptyState";
import { ShipBanner } from "@/components/common/solid/ShipBanner";
import { ActiveFilterChips, type FilterChipItem } from "@/components/common/solid/ActiveFilterChips";
import { SelectionModalShell } from "./selection-modal-shell";

// Modal trigger signal
export const [shipModalTrigger, setShipModalTrigger] = createSignal(0);

// --- Ship Growth Logic ---
type ShipGrowthLookup = {
  cap: NormalizedShipGrowthCaps | null;
  minBounds: NormalizedShipGrowthMinBounds | null;
  updatedAtIso: string | null;
};

let _shipGrowthPeriodPromise: Promise<{ period_tag: string; table_version: string; } | null> | null = null;
const _shipGrowthLookupCache = new Map<number, ShipGrowthLookup>();

function getLatestShipGrowthPeriod(): Promise<{ period_tag: string; table_version: string; } | null> {
  if (_shipGrowthPeriodPromise) return _shipGrowthPeriodPromise;
  _shipGrowthPeriodPromise = (async () => {
    const res = await cachedFetch("/api/ship-growth/summary");
    if (!res.ok) return null;
    const parsed = ShipGrowthSummaryResponseSchema.safeParse(await res.json());
    if (!parsed.success || !parsed.data.ok) return null;
    const json = parsed.data;
    return selectLatestShipGrowthPeriod(json.periods);
  })().catch(() => null);
  return _shipGrowthPeriodPromise;
}

function buildFallbackOnlyLookup(masterId: number): ShipGrowthLookup {
  const { minLv, isRemodeled } = resolveShipMinLevel(masterId, getMasterShips());
  return {
    cap: applyShipStatsCapsFallback(masterId, null),
    minBounds: applyShipStatsMinBoundsFallback(
      deriveShipGrowthMinBounds(masterId, minLv, isRemodeled, []),
    ),
    updatedAtIso: null,
  };
}

async function getShipGrowthLookup(masterId: number): Promise<ShipGrowthLookup> {
  const cached = _shipGrowthLookupCache.get(masterId);
  if (cached) return cached;
  const fallbackOnly = buildFallbackOnlyLookup(masterId);
  try {
    const latest = await getLatestShipGrowthPeriod();
    if (!latest) { _shipGrowthLookupCache.set(masterId, fallbackOnly); return fallbackOnly; }
    const boundsRes = await cachedFetch(`/api/ship-growth/bounds?period_tag=${encodeURIComponent(latest.period_tag)}&table_version=${encodeURIComponent(latest.table_version)}`);
    if (!boundsRes.ok) { _shipGrowthLookupCache.set(masterId, fallbackOnly); return fallbackOnly; }
    const parsed = ShipGrowthBoundsResponseSchema.safeParse(await boundsRes.json());
    if (!parsed.success || !parsed.data.ok) { _shipGrowthLookupCache.set(masterId, fallbackOnly); return fallbackOnly; }
    const boundsJson = parsed.data;
    const capFromCaps = normalizeShipGrowthCaps((boundsJson.caps ?? []).find((row) => row.master_id === masterId) ?? null);
    const capFromBounds = deriveShipGrowthCapsFromBounds(masterId, boundsJson.bounds ?? []);
    const mergedCap = applyShipStatsCapsFallback(masterId, mergeShipGrowthCaps(capFromCaps, capFromBounds));
    const { minLv, isRemodeled } = resolveShipMinLevel(masterId, getMasterShips());
    const minBounds = applyShipStatsMinBoundsFallback(
      deriveShipGrowthMinBounds(masterId, minLv, isRemodeled, boundsJson.bounds ?? []),
    );
    const result: ShipGrowthLookup = {
      cap: mergedCap,
      minBounds,
      updatedAtIso: typeof boundsJson.updated_at_iso === "string" ? boundsJson.updated_at_iso : null,
    };
    _shipGrowthLookupCache.set(masterId, result);
    return result;
  } catch {
    _shipGrowthLookupCache.set(masterId, fallbackOnly);
    return fallbackOnly;
  }
}

type SideFilter = "ally" | "enemy" | "all";
type ShipRuntimeMeta = MstShipData & { _snapshotLevel?: number; _snapshotCount?: number };
type ShipVariant = { shipId: number; level: number; name: string; stype: number; count: number };
type ShipRow =
  | { kind: "header"; stype: number }
  | { kind: "item"; ship: ShipRuntimeMeta };

function filterShipsBySide(ships: MstShipData[], sideFilter: SideFilter): MstShipData[] {
  if (sideFilter === "all") return ships;
  if (sideFilter === "enemy") return ships.filter((s) => s.id >= ENEMY_ID_THRESHOLD);
  return ships.filter((s) => s.id < ENEMY_ID_THRESHOLD);
}
function filterShipsByCombinedRules(ships: MstShipData[]): MstShipData[] {
  const combinedType = getCombinedFleetType();
  if (combinedType === 0) return ships;
  const { fleetIndex, shipSlotIndex } = getShipModalTarget();
  if ((fleetIndex !== 1 && fleetIndex !== 2) || shipSlotIndex == null) return ships;
  const { fleet1, fleet2 } = getFleetState();
  const currentId = getShipModalCurrentId();
  return ships.filter((ship) => {
    if (ship.id === currentId) return true;
    return canAssignShipWithoutWorseningCombinedRules(combinedType, fleet1, fleet2, fleetIndex, shipSlotIndex, ship.id);
  });
}

// --- Component ---
export function ShipSelectionModal() {
  let dialogRef!: HTMLDialogElement;
  let vlistRef: VListHandle | undefined;
  const setVlistRef = (handle?: VListHandle) => {
    vlistRef = handle;
  };
  const masterDataStatus = useStore(masterDataStatusStore);

  const [search, setSearch] = createSignal("");
  const [sideFilter, setSideFilter] = createSignal<SideFilter>(getShipModalSideFilter());
  const [stypeFilter, setStypeFilter] = createSignal("");
  const [source, setSource] = createSignal<"snapshot" | "master">(getShipModalSource());
  const [hoveredShipId, setHoveredShipId] = createSignal<number | null>(null);
  const [activeQuickAccessId, setActiveQuickAccessId] = createSignal<string | null>(null);

  // Sync state when opened
  createEffect(() => {
    if (shipModalTrigger() > 0) {
      setSearch("");
      setStypeFilter("");
      setSideFilter(getShipModalSideFilter());
      setSource(hasSnapshotShips() ? "snapshot" : "master");
      setHoveredShipId(getShipModalCurrentId() ?? null);
      if (dialogRef && !dialogRef.open) {
        dialogRef.showModal();
        requestAnimationFrame(() => {
          if (vlistRef && activeRowIndex() >= 0) {
            vlistRef.scrollToIndex(activeRowIndex(), { align: "center" });
          }
        });
      }
    }
  });

  const closeModal = () => {
    if (dialogRef && dialogRef.open) dialogRef.close();
  };

  const stypeOptions = createMemo(() => {
    masterDataStatus();
    shipModalTrigger();
    const stypes = new Set<number>();
    for (const s of filterShipsBySide(Object.values(getMasterShips()), sideFilter())) {
      if (s.stype >= 1 && s.stype <= 22) stypes.add(s.stype);
    }
    return [...stypes].sort((a, b) => a - b);
  });

  const activeFilterItems = createMemo((): FilterChipItem[] => {
    const items: FilterChipItem[] = [];
    const s = search().trim();
    if (s) {
      items.push({
        key: "search",
        label: "検索",
        value: s,
        onRemove: () => setSearch(""),
      });
    }
    const st = stypeFilter();
    if (st) {
      items.push({
        key: "stype",
        label: "艦種",
        value: STYPE_NAMES[Number(st)] ?? `Type ${st}`,
        onRemove: () => setStypeFilter(""),
      });
    }
    const side = sideFilter();
    if (side !== "ally") {
      items.push({
        key: "side",
        label: "陣営",
        value: side === "enemy" ? "敵のみ" : "全て",
        onRemove: () => {
          setSideFilter("ally");
          setShipModalSideFilter("ally");
        },
      });
    }
    return items;
  });

  const filteredShips = createMemo(() => {
    masterDataStatus();
    shipModalTrigger();
    const hasShips = Object.keys(getMasterShips()).length > 0 || hasSnapshotShips();
    if (!hasShips) return [];
    let ships: ShipRuntimeMeta[];
    if (source() === "snapshot" && hasSnapshotShips()) {
      const variantMap = new Map<string, ShipVariant>();
      for (const ss of Object.values(getSnapshotShips())) {
        const key = `${ss.shipId}_${ss.level ?? 0}`;
        const existing = variantMap.get(key);
        if (existing) existing.count++;
        else variantMap.set(key, { ...ss, count: 1 });
      }
      ships = [...variantMap.values()]
        .map((v): ShipRuntimeMeta | null => {
          const mst = getMasterShip(v.shipId);
          if (!mst) return null;
          return { ...mst, _snapshotLevel: v.level, _snapshotCount: v.count };
        })
        .filter((s): s is ShipRuntimeMeta => s != null)
        .sort((a, b) => (a.sort_id ?? a.id) - (b.sort_id ?? b.id));
    } else {
      ships = Object.values(getMasterShips()).sort((a, b) => (a.sort_id ?? a.id) - (b.sort_id ?? b.id));
    }
    ships = filterShipsBySide(ships, sideFilter());
    ships = filterShipsByCombinedRules(ships);
    if (stypeFilter()) {
      const st = parseInt(stypeFilter(), 10);
      ships = ships.filter((s) => s.stype === st);
    }
    if (search()) {
      const q = search().toLowerCase();
      ships = ships.filter((s) => s.name.toLowerCase().includes(q) || String(s.id).includes(q));
    }
    return ships;
  });

  const listData = createMemo(() => {
    const ships = filteredShips();
    const rows: ShipRow[] = [];
    let catOffsets: { stype: number; offset: number }[] = [];
    let virtualOffset = 0;
    const filter = stypeFilter();

    // Clear selection row if needed
    const currentId = getShipModalCurrentId();

    if (!filter) {
      const groups = new Map<number, MstShipData[]>();
      for (const s of ships) {
        const arr = groups.get(s.stype);
        if (arr) arr.push(s);
        else groups.set(s.stype, [s]);
      }
      const sortedStypes = [...groups.keys()].sort((a, b) => a - b);
      for (const st of sortedStypes) {
        catOffsets.push({ stype: st, offset: virtualOffset });
        rows.push({ kind: "header", stype: st });
        virtualOffset += HEADER_HEIGHT;
        for (const ship of groups.get(st) ?? []) {
          rows.push({ kind: "item", ship });
          virtualOffset += SHIP_ROW_PITCH;
        }
      }
    } else {
      for (const ship of ships) {
        rows.push({ kind: "item", ship });
      }
    }
    return { rows, catOffsets, currentId };
  });

  const activeRowIndex = createMemo(() => {
    const data = listData();
    if (data.currentId == null) return -1;
    return data.rows.findIndex(r => r.kind === "item" && r.ship.id === data.currentId);
  });

  const quickAccessEntries = createMemo<PickerQuickAccessEntry[]>(() =>
    listData().catOffsets.map((cat) => ({
      id: String(cat.stype),
      label: STYPE_SHORT[cat.stype] ?? STYPE_NAMES[cat.stype] ?? `${cat.stype}`,
      onSelect: () => {
        const targetIdx = listData().rows.findIndex(
          (r) => r.kind === "header" && r.stype === cat.stype,
        );
        if (targetIdx >= 0 && vlistRef) {
          setActiveQuickAccessId(String(cat.stype));
          vlistRef.scrollToIndex(targetIdx);
        }
      },
    })),
  );

  const updateActiveQuickAccessByOffset = (offset: number) => {
    const cats = listData().catOffsets;
    if (cats.length === 0) {
      setActiveQuickAccessId(null);
      return;
    }
    const firstCat = cats[0];
    if (!firstCat) {
      setActiveQuickAccessId(null);
      return;
    }
    let current = firstCat.stype;
    for (const cat of cats) {
      if (cat.offset <= offset + 2) current = cat.stype;
      else break;
    }
    setActiveQuickAccessId(String(current));
  };

  createEffect(() => {
    const cats = listData().catOffsets;
    if (cats.length === 0) {
      setActiveQuickAccessId(null);
      return;
    }
    const firstCat = cats[0];
    if (!firstCat) {
      setActiveQuickAccessId(null);
      return;
    }
    if (!activeQuickAccessId()) {
      setActiveQuickAccessId(String(firstCat.stype));
    }
  });

  const handleSelect = (ship: ShipRuntimeMeta) => {
    if (isWorkspaceReadOnly()) return;
    consumeShipModalCallback({ id: ship.id, level: ship._snapshotLevel ?? 99 });
    closeModal();
  };

  const handleClear = () => {
    if (isWorkspaceReadOnly()) return;
    consumeShipModalCallback({ id: null, level: null });
    closeModal();
  };

  const currentShip = createMemo(() => {
    masterDataStatus();
    shipModalTrigger();
    const id = getShipModalCurrentId();
    return id != null ? getMasterShip(id) ?? null : null;
  });

  return (
    <SelectionModalShell
      id="ship-select-modal"
      dialogRef={(el) => {
        dialogRef = el;
      }}
      boxClass={
        currentShip()
          ? "w-[min(96vw,82rem)] max-w-7xl"
          : "w-[min(96vw,64rem)] max-w-5xl"
      }
      onClose={() => setHoveredShipId(null)}
    >
        <div class="px-5 pt-4 pb-3 border-b border-base-200 shrink-0">
          <div class="flex items-center justify-between mb-3">
            <h3 class="font-bold text-lg">艦を選択</h3>
            <form method="dialog">
              <button class="btn btn-ghost btn-sm btn-circle">✕</button>
            </form>
          </div>
          <div class="flex gap-2">
            <input
              id="ship-modal-search"
              type="text"
              placeholder="名前・IDで検索..."
              class="input input-bordered input-sm flex-1"
              autocomplete="off"
              value={search()}
              onInput={(e) => setSearch(e.currentTarget.value)}
            />
            <select
              class="select select-bordered select-sm w-28 sm:w-32"
              value={sideFilter()}
              onChange={(e) => {
                setSideFilter(e.currentTarget.value as SideFilter);
                setShipModalSideFilter(e.currentTarget.value as SideFilter);
              }}
            >
              <option value="ally">味方のみ</option>
              <option value="enemy">敵のみ</option>
              <option value="all">全て</option>
            </select>
            <select
              class="select select-bordered select-sm w-32 sm:w-36"
              value={stypeFilter()}
              onChange={(e) => setStypeFilter(e.currentTarget.value)}
            >
              <option value="">全艦種</option>
              <For each={stypeOptions()}>
                {(st) => <option value={st}>{STYPE_NAMES[st] ?? `Type ${st}`}</option>}
              </For>
            </select>
          </div>
          <Show when={hasSnapshotShips()}>
            <div class="tabs tabs-boxed mt-2">
              <button
                class={`tab tab-sm ${source() === "snapshot" ? "tab-active" : ""}`}
                onClick={() => { setSource("snapshot"); setShipModalSource("snapshot"); }}
              >スナップショット</button>
              <button
                class={`tab tab-sm ${source() === "master" ? "tab-active" : ""}`}
                onClick={() => { setSource("master"); setShipModalSource("master"); }}
              >マスターデータ</button>
            </div>
          </Show>
          <ActiveFilterChips
            items={activeFilterItems()}
            onClearAll={() => {
              setSearch("");
              setStypeFilter("");
              setSideFilter("ally");
              setShipModalSideFilter("ally");
            }}
            class="mt-2"
          />
        </div>
        
        <div class="flex flex-1 min-h-0">
          <PickerQuickAccess
            entries={quickAccessEntries()}
            widthClass="w-28"
            activeId={activeQuickAccessId()}
          />

          <div class="relative flex-1 p-2 sm:p-3 flex flex-col min-h-0 overflow-hidden">
             <Show when={getShipModalCurrentId() != null}>
               <div
                  class="shrink-0 flex items-center gap-2 px-3 py-2 mb-1 rounded-lg cursor-pointer bg-error/5 hover:bg-error/10 text-error/70 hover:text-error transition-colors text-sm"
                  style={isWorkspaceReadOnly() ? "opacity: 0.5; pointer-events: none" : ""}
                  onClick={handleClear}
               >
                 ✕ 選択を解除
               </div>
             </Show>
             <Show when={listData().rows.length === 0}>
               <Show
                 when={Object.keys(getMasterShips()).length === 0 && !hasSnapshotShips()}
                 fallback={
                   <div class="py-12">
                     <EmptyState message="該当する艦が見つかりません" size="compact" />
                   </div>
                 }
               >
                 <div class="py-12">
                   <LoadingState message="艦一覧を準備中..." size="md" minHeight="min-h-[160px]" />
                 </div>
               </Show>
             </Show>
             <div id="ship-modal-grid" class="flex-1 min-h-0 overflow-hidden">
               <VList
                 data={listData().rows}
                ref={setVlistRef}
                 style={{ height: "100%" }}
                 class="overflow-x-hidden"
                 onScroll={updateActiveQuickAccessByOffset}
               >
                 {(row: ShipRow) => {
                   if (row.kind === "header") {
                     return (
                       <div class="bg-base-100/90 backdrop-blur-sm px-2 text-xs font-bold text-base-content/50 border-b border-base-200/50 flex items-center" style={{ height: `${HEADER_HEIGHT}px` }}>
                         {STYPE_NAMES[row.stype] ?? `Type ${row.stype}`}
                       </div>
                     );
                   }
                   const ship = row.ship;
                   const snapshotCount = ship._snapshotCount ?? 0;
                   return (
                     <div class="mb-0.5">
                       <ShipListRow
                         ship={ship}
                         active={ship.id === getShipModalCurrentId()}
                         onPreview={() => setHoveredShipId(ship.id)}
                         subtitle={`ID ${ship.id} / ${STYPE_NAMES[ship.stype] ?? ""}${ship._snapshotLevel ? ` / Lv${ship._snapshotLevel}` : ""}${snapshotCount > 1 ? ` / ×${snapshotCount}` : ""}`}
                         onSelect={() => handleSelect(ship)}
                       />
                     </div>
                   );
                 }}
               </VList>
             </div>
          </div>
          
          <div id="ship-modal-detail" class="w-72 xl:w-80 overflow-y-auto p-4 bg-base-200/30 border-l border-base-200 hidden md:block shrink-0">
            <Show
              when={hoveredShipId() != null ? getMasterShip(hoveredShipId()!) : null}
              fallback={<p class="text-sm text-base-content/30 text-center pt-10">艦にカーソルを合わせると<br />詳細が表示されます</p>}
            >
              {(ship) => <ShipDetail ship={ship()} />}
            </Show>
          </div>

          <Show when={currentShip()}>
            {(cur) => (
              <div
                id="ship-modal-compare"
                class="w-72 xl:w-80 overflow-y-auto p-4 bg-base-200/15 border-l border-base-200 hidden lg:block shrink-0"
              >
                <ShipComparisonPanel
                  currentShip={cur()}
                  previewShip={hoveredShipId() != null ? getMasterShip(hoveredShipId()!) ?? null : null}
                />
              </div>
            )}
          </Show>
        </div>
    </SelectionModalShell>
  );
}

function resolveModernizedMax(arr: number[] | null | undefined): number | null {
  if (!Array.isArray(arr) || arr.length === 0) return null;
  const maxVal = arr[1] ?? arr[0];
  return typeof maxVal === "number" && Number.isFinite(maxVal) ? maxVal : null;
}

function resolveLv99Stat(
  masterArr: number[] | null | undefined,
  growthMax: number | null | undefined,
  provisional?: boolean,
): { value: number | null; provisional: boolean } {
  if (Array.isArray(masterArr) && masterArr.length > 0 && !needsStatFallback(masterArr)) {
    const v = masterArr[masterArr.length - 1] ?? masterArr[0] ?? null;
    return { value: v, provisional: false };
  }
  if (typeof growthMax === "number" && Number.isFinite(growthMax)) {
    return { value: growthMax, provisional: Boolean(provisional) };
  }
  return { value: null, provisional: false };
}

function Lv99StatValue(props: {
  value: number[] | null | undefined;
  fallbackMax?: number | null | undefined;
  maxProvisional?: boolean | undefined;
}) {
  const resolved = createMemo(() =>
    resolveLv99Stat(props.value, props.fallbackMax, props.maxProvisional),
  );

  return (
    <Show when={resolved().value != null} fallback={<>—</>}>
      <Show
        when={resolved().provisional}
        fallback={<>{resolved().value}</>}
      >
        <span
          class="inline-block underline decoration-dotted decoration-warning/80 underline-offset-2 text-warning cursor-help"
          title="外部データによる仮補完値（実測データが収集され次第自動で置き換わります）"
        >
          {resolved().value}
        </span>
      </Show>
    </Show>
  );
}

function ShipDetail(props: { ship: MstShipData }) {
  const [growthLookup, setGrowthLookup] = createSignal<ShipGrowthLookup | null>(null);
  let fetchSeq = 0;

  createEffect(() => {
    const s = props.ship;
    const seq = ++fetchSeq;
    const shouldLookup =
      s.id < ENEMY_ID_THRESHOLD &&
      (needsStatFallback(s.tais) || needsStatFallback(s.kaih) || needsStatFallback(s.saku));
    if (shouldLookup) {
      setGrowthLookup(buildFallbackOnlyLookup(s.id));
      void getShipGrowthLookup(s.id).then((resolved) => {
        if (seq === fetchSeq) setGrowthLookup(resolved);
      });
    } else {
      setGrowthLookup(null);
    }
  });

  const statValueOrDash = (v: number | null | undefined) => v == null || v === 0 ? "-" : v;
  const hasProvisionalStat = createMemo(() => {
    const g = growthLookup();
    if (!g) return false;
    return Boolean(
      g.cap?.kaihi_max_provisional ||
      g.cap?.taisen_max_provisional ||
      g.cap?.sakuteki_max_provisional,
    );
  });

  const rangeMap: Record<number, string> = { 0: "無", 1: "短", 2: "中", 3: "長", 4: "超長", 5: "超長+" };

  return (
    <div class="flex flex-col">
      <div class="h-[148px] flex flex-col justify-between pb-3 shrink-0">
        <div class="flex items-center justify-between gap-2">
          <span class="badge badge-sm badge-primary badge-outline text-[11px] font-semibold">
            選択中 (Lv99)
          </span>
          <span class="text-[10px] font-mono text-base-content/50">#{props.ship.id}</span>
        </div>
        <div class="w-full h-14 bg-base-200 rounded-lg overflow-hidden">
          <ShipBanner src={bannerUrl(props.ship.id, { f: "auto" })} alt={props.ship.name} class="w-full h-full" />
        </div>
        <div class="flex items-center justify-between gap-1.5 min-w-0">
          <h4 class="font-bold text-sm truncate leading-tight" title={props.ship.name}>{props.ship.name}</h4>
          <ShipTypeBadge stype={props.ship.stype} />
        </div>
      </div>
      <div class="grid grid-cols-2 gap-x-3 gap-y-0 border-t border-base-200">
        {[
          ["耐久", statValueOrDash(props.ship.taik?.[0])],
          ["火力", statValueOrDash(resolveModernizedMax(props.ship.houg))],
          ["装甲", statValueOrDash(resolveModernizedMax(props.ship.souk))],
          ["雷装", statValueOrDash(resolveModernizedMax(props.ship.raig))],
          [
            "回避",
            <Lv99StatValue
              value={props.ship.kaih}
              fallbackMax={growthLookup()?.cap?.kaihi_max}
              maxProvisional={growthLookup()?.cap?.kaihi_max_provisional}
            />,
          ],
          ["対空", statValueOrDash(resolveModernizedMax(props.ship.tyku))],
          ["搭載", props.ship.maxeq ? props.ship.maxeq.slice(0, props.ship.slot_num).reduce((sum, s) => sum + s, 0) : "-"],
          [
            "対潜",
            <Lv99StatValue
              value={props.ship.tais}
              fallbackMax={growthLookup()?.cap?.taisen_max}
              maxProvisional={growthLookup()?.cap?.taisen_max_provisional}
            />,
          ],
          ["速力", SPEED_NAMES[props.ship.soku] ?? String(props.ship.soku)],
          [
            "索敵",
            <Lv99StatValue
              value={props.ship.saku}
              fallbackMax={growthLookup()?.cap?.sakuteki_max}
              maxProvisional={growthLookup()?.cap?.sakuteki_max_provisional}
            />,
          ],
          ["射程", props.ship.leng != null ? (rangeMap[props.ship.leng] ?? String(props.ship.leng)) : "-"],
          ["運", statValueOrDash(props.ship.luck?.[0])],
        ].map(([label, val]) => (
          <div class="flex items-center justify-between gap-1 py-1.5 text-xs border-b border-base-200 min-w-0">
            <span class="text-base-content/50 shrink-0">{label}</span>
            <span class="font-mono text-base-content/85 font-medium truncate">{val}</span>
          </div>
        ))}
        <div class="col-span-2 flex items-center justify-between gap-2 py-1.5 text-xs border-b border-base-200">
          <span class="text-base-content/50 shrink-0">搭載 ({props.ship.slot_num}スロ)</span>
          <span class="font-mono text-base-content/85 font-medium truncate">
            {props.ship.maxeq ? props.ship.maxeq.slice(0, props.ship.slot_num).join(" / ") : "-"}
          </span>
        </div>
      </div>
      <Show when={hasProvisionalStat()}>
        <p class="mt-2 text-[11px] text-base-content/55">
          <span class="underline decoration-dotted decoration-warning/80 underline-offset-2 text-warning">点線下線</span>
          は外部データによる仮補完値です（実測データ収集で自動更新）。
        </p>
      </Show>
    </div>
  );
}

function ShipComparisonPanel(props: {
  currentShip: MstShipData;
  previewShip: MstShipData | null;
}) {
  const [curGrowth, setCurGrowth] = createSignal<ShipGrowthLookup | null>(null);
  const [nextGrowth, setNextGrowth] = createSignal<ShipGrowthLookup | null>(null);
  let curSeq = 0;
  let nextSeq = 0;

  createEffect(() => {
    const s = props.currentShip;
    const seq = ++curSeq;
    if (s.id < ENEMY_ID_THRESHOLD) {
      setCurGrowth(buildFallbackOnlyLookup(s.id));
      void getShipGrowthLookup(s.id).then((res) => {
        if (seq === curSeq) setCurGrowth(res);
      });
    } else {
      setCurGrowth(null);
    }
  });

  createEffect(() => {
    const s = props.previewShip;
    const seq = ++nextSeq;
    if (s && s.id < ENEMY_ID_THRESHOLD) {
      setNextGrowth(buildFallbackOnlyLookup(s.id));
      void getShipGrowthLookup(s.id).then((res) => {
        if (seq === nextSeq) setNextGrowth(res);
      });
    } else {
      setNextGrowth(null);
    }
  });

  const rangeMap: Record<number, string> = { 0: "無", 1: "短", 2: "中", 3: "長", 4: "超長", 5: "超長+" };

  const sumMaxeq = (s: MstShipData): number =>
    s.maxeq ? s.maxeq.slice(0, s.slot_num).reduce((acc, v) => acc + v, 0) : 0;

  const resolveMaxStat = (
    masterArr: number[] | null | undefined,
    growthVal: number | null | undefined,
  ): number | null => {
    if (Array.isArray(masterArr) && masterArr.length > 0 && !needsStatFallback(masterArr)) {
      return masterArr[masterArr.length - 1] ?? masterArr[0] ?? null;
    }
    if (typeof growthVal === "number" && Number.isFinite(growthVal)) return growthVal;
    return null;
  };

  const diffRows = createMemo(() => {
    const cur = props.currentShip;
    const next = props.previewShip;
    if (!next || next.id === cur.id) return [];

    const curCap = curGrowth()?.cap;
    const nextCap = nextGrowth()?.cap;

    const numRow = (
      label: string,
      a: number | null | undefined,
      b: number | null | undefined,
    ) => ({
      label,
      kind: "num" as const,
      cur: a ?? null,
      next: b ?? null,
      delta: a != null && b != null ? b - a : null,
    });

    return [
      numRow("耐久", cur.taik?.[0], next.taik?.[0]),
      numRow("火力", resolveModernizedMax(cur.houg), resolveModernizedMax(next.houg)),
      numRow("装甲", resolveModernizedMax(cur.souk), resolveModernizedMax(next.souk)),
      numRow("雷装", resolveModernizedMax(cur.raig), resolveModernizedMax(next.raig)),
      numRow("回避", resolveMaxStat(cur.kaih, curCap?.kaihi_max), resolveMaxStat(next.kaih, nextCap?.kaihi_max)),
      numRow("対空", resolveModernizedMax(cur.tyku), resolveModernizedMax(next.tyku)),
      numRow("搭載", sumMaxeq(cur), sumMaxeq(next)),
      numRow("対潜", resolveMaxStat(cur.tais, curCap?.taisen_max), resolveMaxStat(next.tais, nextCap?.taisen_max)),
      {
        label: "速力",
        kind: "label" as const,
        curText: SPEED_NAMES[cur.soku] ?? String(cur.soku),
        nextText: SPEED_NAMES[next.soku] ?? String(next.soku),
        delta: next.soku - cur.soku,
      },
      numRow("索敵", resolveMaxStat(cur.saku, curCap?.sakuteki_max), resolveMaxStat(next.saku, nextCap?.sakuteki_max)),
      {
        label: "射程",
        kind: "label" as const,
        curText: rangeMap[cur.leng] ?? String(cur.leng),
        nextText: rangeMap[next.leng] ?? String(next.leng),
        delta: (next.leng ?? 0) - (cur.leng ?? 0),
      },
      numRow("運", cur.luck?.[0], next.luck?.[0]),
    ];
  });

  const slotDelta = createMemo(() => {
    const next = props.previewShip;
    if (!next || next.id === props.currentShip.id) return null;
    return next.slot_num - props.currentShip.slot_num;
  });

  return (
    <div class="flex flex-col">
      <div class="h-[148px] flex flex-col justify-between pb-3 shrink-0">
        <div class="flex items-center justify-between gap-2">
          <span class="badge badge-sm badge-outline text-[11px] font-semibold">
            現在編成中との差分 (Lv99)
          </span>
          <span class="text-[10px] font-mono text-base-content/50">#{props.currentShip.id}</span>
        </div>
        <div class="w-full h-14 bg-base-200 rounded-lg overflow-hidden">
          <ShipBanner
            src={bannerUrl(props.currentShip.id, { f: "auto" })}
            alt={props.currentShip.name}
            class="w-full h-full"
          />
        </div>
        <div class="flex items-center justify-between gap-1.5 min-w-0">
          <span class="font-bold text-sm truncate leading-tight" title={props.currentShip.name}>
            {props.currentShip.name}
          </span>
          <ShipTypeBadge stype={props.currentShip.stype} />
        </div>
      </div>

      <Show
        when={props.previewShip && props.previewShip.id !== props.currentShip.id}
        fallback={
          <div class="border-t border-base-200 py-8 text-xs text-base-content/45 text-center">
            {props.previewShip?.id === props.currentShip.id
              ? "現在編成中の艦です"
              : "別の艦にカーソルを合わせると差分が表示されます"}
          </div>
        }
      >
        <div class="grid grid-cols-2 gap-x-3 border-t border-base-200">
          <For each={diffRows()}>
            {(row) => (
              <div class="flex items-center justify-between gap-1 py-1.5 text-xs border-b border-base-200 min-w-0">
                <span class="text-base-content/55 truncate">{row.label}</span>
                <Show
                  when={row.kind === "num"}
                  fallback={
                    <span
                      class={`font-mono font-semibold shrink-0 ${
                        (row.delta ?? 0) > 0
                          ? "text-success"
                          : (row.delta ?? 0) < 0
                            ? "text-error"
                            : "text-base-content/40 font-normal"
                      }`}
                    >
                      {row.kind === "label" &&
                        (row.delta === 0 ? "±0" : `${row.curText}→${row.nextText}`)}
                    </span>
                  }
                >
                  <span
                    class={`font-mono font-semibold shrink-0 ${
                      row.delta == null
                        ? "text-base-content/35 font-normal"
                        : row.delta > 0
                          ? "text-success"
                          : row.delta < 0
                            ? "text-error"
                            : "text-base-content/40 font-normal"
                    }`}
                  >
                    {row.delta == null
                      ? "-"
                      : row.delta > 0
                        ? `+${row.delta}`
                        : row.delta < 0
                          ? String(row.delta)
                          : "±0"}
                  </span>
                </Show>
              </div>
            )}
          </For>
          <div class="col-span-2 flex items-center justify-between gap-2 py-1.5 text-xs border-b border-base-200">
            <span class="text-base-content/55 shrink-0">スロット数差分</span>
            <span
              class={`font-mono font-semibold ${
                (slotDelta() ?? 0) > 0
                  ? "text-success"
                  : (slotDelta() ?? 0) < 0
                    ? "text-error"
                    : "text-base-content/40 font-normal"
              }`}
            >
              {slotDelta() == null
                ? "-"
                : slotDelta()! > 0
                  ? `+${slotDelta()}`
                  : slotDelta()! < 0
                    ? String(slotDelta())
                    : "±0"}
            </span>
          </div>
        </div>
      </Show>
    </div>
  );
}
