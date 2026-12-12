/* @jsxImportSource solid-js */
import { createSignal, createMemo, createEffect, Show, For } from "solid-js";
import { VList, type VListHandle } from "virtua/solid";
import { useStore } from "@nanostores/solid";
import type { MstSlotItemData } from "@/features/simulator/types";
import { AIRCRAFT_TYPES, EQUIP_TYPE_NAMES, EQUIP_TYPE_SHORT, ENEMY_ID_THRESHOLD, RANGE_NAMES } from "@/features/simulator/constants";
import { equipImageUrl, computeEquipBonuses } from "@/features/simulator/equip-calc";
import { filterForNormalSlot, filterForExslot, getExslotSelectionRequirement } from "@/features/simulator/equip-filter";
import { EQUIP_ROW_PITCH, HEADER_HEIGHT } from "@/features/simulator/virtual-scroll";
import { consumeEquipModalCallback, setEquipModalSideFilter, setEquipModalSource } from "@/features/simulator/simulator-mutations";
import { getEquipModalCurrentId, getEquipModalSideFilter, getEquipModalSource, getEquipModalTarget, getMasterEquipTypeName, getMasterShip, getMasterSlotItem, getMasterSlotItems, getSlotItemEffects, getSnapshotSlotItems, getSpriteSheetMeta, getWeaponIconFrame, hasSnapshotSlotItems, isAirBaseEquipModalTarget, isWorkspaceReadOnly } from "@/features/simulator/simulator-selectors";
import { masterDataStatusStore } from "@/features/simulator/data-loader";
import {
  PickerQuickAccess,
  type PickerQuickAccessEntry,
} from "./picker-quick-access";
import { StatPill, WeaponIcon } from "./shared-ui";
import { SelectionModalShell } from "./selection-modal-shell";
import { AircraftProficiencyBadge, EquipLevelBadge } from "@/components/common/solid/EquipBadges";
import { LoadingState } from "@/components/common/solid/LoadingState";
import { EmptyState } from "@/components/common/solid/EmptyState";
import { ActiveFilterChips, type FilterChipItem } from "@/components/common/solid/ActiveFilterChips";

const STAT_JP: Record<string, string> = {
  houg: "火力",
  raig: "雷装",
  tyku: "対空",
  souk: "装甲",
  soku: "速力",
  kaih: "回避",
  tais: "対潜",
  saku: "索敵",
  baku: "爆装",
  houm: "命中",
  leng: "射程",
  luck: "運",
};

export const [equipModalTrigger, setEquipModalTrigger] = createSignal(0);

type EquipRuntimeMeta = MstSlotItemData & { _snapshotLevel?: number; _snapshotAlv?: number; _snapshotCount?: number; _requiredLevel?: number; _requiredAlv?: number; };
type EquipVariant = { slotitem_id: number; level: number; alv: number; count: number };
type EquipRow =
  | { kind: "header"; typeId: number }
  | { kind: "item"; equip: EquipRuntimeMeta };
type SideFilter = "ally" | "enemy" | "all";

function getCandidateLevel(equip: MstSlotItemData): number {
  const e = equip as EquipRuntimeMeta;
  return Math.max(0, e._snapshotLevel ?? e._requiredLevel ?? 0);
}
function getCandidateAlv(equip: MstSlotItemData): number {
  const e = equip as EquipRuntimeMeta;
  return Math.max(0, e._snapshotAlv ?? e._requiredAlv ?? 0);
}

function filterEquipsBySide(equips: MstSlotItemData[], sideFilter: SideFilter): MstSlotItemData[] {
  if (sideFilter === "all") return equips;
  if (sideFilter === "enemy") return equips.filter((e) => e.id >= ENEMY_ID_THRESHOLD);
  return equips.filter((e) => e.id < ENEMY_ID_THRESHOLD);
}
function isValidAirBaseItem(e: MstSlotItemData): boolean {
  const type2 = e.type?.[2] ?? -1;
  if (!AIRCRAFT_TYPES.has(type2)) return false;
  return (e.distance ?? 0) > 0;
}
function getEquipTypeName(typeId: number): string {
  return getMasterEquipTypeName(typeId) ?? EQUIP_TYPE_NAMES[typeId] ?? `Type ${typeId}`;
}

export function EquipSelectionModal() {
  let dialogRef!: HTMLDialogElement;
  let vlistRef: VListHandle | undefined;
  const setVlistRef = (handle?: VListHandle) => {
    vlistRef = handle;
  };
  const masterDataStatus = useStore(masterDataStatusStore);

  const [search, setSearch] = createSignal("");
  const [sideFilter, setSideFilter] = createSignal<SideFilter>(getEquipModalSideFilter());
  const [typeFilter, setTypeFilter] = createSignal("");
  const [source, setSource] = createSignal<"snapshot" | "master">(getEquipModalSource());
  const [hoveredEquipId, setHoveredEquipId] = createSignal<number | null>(null);
  const [activeQuickAccessId, setActiveQuickAccessId] = createSignal<string | null>(null);

  createEffect(() => {
    if (equipModalTrigger() > 0) {
      setSearch("");
      setTypeFilter("");
      setSideFilter(getEquipModalSideFilter());
      setSource(hasSnapshotSlotItems() ? "snapshot" : "master");
      setHoveredEquipId(getEquipModalCurrentId() ?? null);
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

  const closeModal = () => { if (dialogRef && dialogRef.open) dialogRef.close(); };

  const equipOptions = createMemo(() => {
    masterDataStatus();
    equipModalTrigger();
    const types = new Map<number, string>();
    let items = filterEquipsBySide(Object.values(getMasterSlotItems()), sideFilter());
    if (isAirBaseEquipModalTarget()) items = items.filter((e) => isValidAirBaseItem(e));
    for (const e of items) {
      const t = e.type?.[2];
      if (t != null && !types.has(t)) types.set(t, getEquipTypeName(t));
    }
    return [...types.entries()].sort((a, b) => a[0] - b[0]);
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
    const t = typeFilter();
    if (t) {
      items.push({
        key: "type",
        label: "装備種",
        value: getMasterEquipTypeName(Number(t)) || `Type ${t}`,
        onRemove: () => setTypeFilter(""),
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
          setEquipModalSideFilter("ally");
        },
      });
    }
    return items;
  });

  const filteredEquips = createMemo(() => {
    masterDataStatus();
    equipModalTrigger();
    const hasEquips = Object.keys(getMasterSlotItems()).length > 0 || hasSnapshotSlotItems();
    if (!hasEquips) return [];
    let items: EquipRuntimeMeta[];
    const isAirBase = isAirBaseEquipModalTarget();
    
    if (source() === "snapshot" && hasSnapshotSlotItems()) {
      const variantMap = new Map<string, EquipVariant>();
      for (const si of Object.values(getSnapshotSlotItems())) {
        const key = `${si.slotitem_id}_${si.level ?? 0}_${si.alv ?? 0}`;
        const existing = variantMap.get(key);
        if (existing) existing.count++;
        else variantMap.set(key, { slotitem_id: si.slotitem_id, level: si.level ?? 0, alv: si.alv ?? 0, count: 1 });
      }
      items = [...variantMap.values()]
        .map((v): EquipRuntimeMeta | null => {
          const mst = getMasterSlotItem(v.slotitem_id);
          if (!mst) return null;
          return { ...mst, _snapshotLevel: v.level, _snapshotAlv: v.alv, _snapshotCount: v.count };
        })
        .filter((e): e is EquipRuntimeMeta => e != null)
        .sort((a, b) => (a.sortno ?? a.id) - (b.sortno ?? b.id));
    } else {
      items = Object.values(getMasterSlotItems()).sort((a, b) => (a.sortno ?? a.id) - (b.sortno ?? b.id));
    }

    items = filterEquipsBySide(items, sideFilter());
    if (isAirBase) items = items.filter((e) => isValidAirBaseItem(e));

    const equipTarget = getEquipModalTarget();
    const isExslot = equipTarget.slotIdx === -1;
    if (!isAirBase && equipTarget.shipId != null) {
      if (isExslot) {
        items = filterForExslot(equipTarget.shipId, items) || items;
      } else {
        items = filterForNormalSlot(equipTarget.shipId, items, equipTarget.slotIdx) || items;
      }
    }

    if (source() === "master" && equipTarget.shipId != null && !isAirBase) {
      if (isExslot) {
        items = items.map((item) => {
          const req = getExslotSelectionRequirement(equipTarget.shipId!, item);
          if (!req || (req.level <= 0 && req.alv <= 0)) return item;
          return { ...item, _requiredLevel: req.level, _requiredAlv: req.alv };
        });
      }
    }

    if (typeFilter()) {
      const ft = parseInt(typeFilter(), 10);
      items = items.filter((e) => e.type?.[2] === ft);
    }
    if (search()) {
      const q = search().toLowerCase();
      items = items.filter((e) => e.name.toLowerCase().includes(q) || String(e.id).includes(q));
    }
    return items;
  });

  const listData = createMemo(() => {
    const items = filteredEquips();
    const rows: EquipRow[] = [];
    let catOffsets: { typeId: number; offset: number }[] = [];
    let virtualOffset = 0;
    const filter = typeFilter();
    
    if (!filter) {
      const groups = new Map<number, MstSlotItemData[]>();
      for (const e of items) {
        const t = e.type?.[2] ?? 0;
        const arr = groups.get(t);
        if (arr) arr.push(e);
        else groups.set(t, [e]);
      }
      const sortedTypes = [...groups.keys()].sort((a, b) => a - b);
      for (const t of sortedTypes) {
        catOffsets.push({ typeId: t, offset: virtualOffset });
        rows.push({ kind: "header", typeId: t });
        virtualOffset += HEADER_HEIGHT;
        for (const equip of groups.get(t) ?? []) {
          rows.push({ kind: "item", equip });
          virtualOffset += EQUIP_ROW_PITCH;
        }
      }
    } else {
      for (const equip of items) rows.push({ kind: "item", equip });
    }
    return { rows, catOffsets };
  });

  const synergyBonusMap = createMemo(() => {
    masterDataStatus();
    equipModalTrigger();
    const effects = getSlotItemEffects();
    const equipTarget = getEquipModalTarget();
    if (!effects || equipTarget.shipId == null || !equipTarget.slot) {
      return new Map<number, { hasBonus: boolean; delta: Record<string, number>; tooltip: string }>();
    }

    const shipId = equipTarget.shipId;
    const targetSlot = equipTarget.slot;
    const targetIdx = equipTarget.slotIdx;
    const isExslot = targetIdx === -1;

    // 現在の対象スロットを除いたベース装備構成
    const baseEquipIds = [...targetSlot.equipIds];
    let baseExSlotId = targetSlot.exSlotId;
    const baseEquipImp = [...targetSlot.equipImprovement];
    let baseExImp = targetSlot.exSlotImprovement;

    if (isExslot) {
      baseExSlotId = null;
      baseExImp = 0;
    } else if (targetIdx >= 0 && targetIdx < baseEquipIds.length) {
      baseEquipIds[targetIdx] = null;
      baseEquipImp[targetIdx] = 0;
    }

    const bonusWithout = computeEquipBonuses(
      shipId,
      baseEquipIds,
      baseExSlotId,
      baseEquipImp,
      baseExImp
    );

    const map = new Map<number, { hasBonus: boolean; delta: Record<string, number>; tooltip: string }>();
    const items = filteredEquips();

    const testEquipIds = [...baseEquipIds];
    const testEquipImp = [...baseEquipImp];

    for (const equip of items) {
      if (map.has(equip.id)) continue;

      const candLv = getCandidateLevel(equip);
      let testExSlotId = baseExSlotId;
      let testExImp = baseExImp;

      if (isExslot) {
        testExSlotId = equip.id;
        testExImp = candLv;
      } else if (targetIdx >= 0) {
        testEquipIds[targetIdx] = equip.id;
        testEquipImp[targetIdx] = candLv;
      }

      const bonusWith = computeEquipBonuses(
        shipId,
        testEquipIds,
        testExSlotId,
        testEquipImp,
        testExImp
      );

      const delta: Record<string, number> = {};
      let hasBonus = false;
      const bonusKeys = new Set([...Object.keys(bonusWith), ...Object.keys(bonusWithout)]);

      for (const k of bonusKeys) {
        const d = (bonusWith[k] || 0) - (bonusWithout[k] || 0);
        if (d !== 0) {
          delta[k] = d;
          if (d > 0) hasBonus = true;
        }
      }

      if (hasBonus) {
        const tooltipParts = Object.entries(delta)
          .map(([k, v]) => `${STAT_JP[k] ?? k}${v > 0 ? `+${v}` : v}`);
        map.set(equip.id, {
          hasBonus: true,
          delta,
          tooltip: `装備ボーナス: ${tooltipParts.join(", ")}`,
        });
      }
    }

    return map;
  });

  const activeRowIndex = createMemo(() => {
    const data = listData();
    const currentId = getEquipModalCurrentId();
    if (currentId == null) return -1;
    return data.rows.findIndex(r => r.kind === "item" && r.equip.id === currentId);
  });

  const quickAccessEntries = createMemo<PickerQuickAccessEntry[]>(() =>
    listData().catOffsets.map((cat) => {
      const iconNum =
        filteredEquips().find((e) => (e.type?.[2] ?? 0) === cat.typeId)?.type?.[3] ??
        0;
      return {
        id: String(cat.typeId),
        label: EQUIP_TYPE_SHORT[cat.typeId] ?? getEquipTypeName(cat.typeId),
        icon: <WeaponIcon iconNum={iconNum} size={22} />,
        onSelect: () => {
          const targetIdx = listData().rows.findIndex(
            (r) => r.kind === "header" && r.typeId === cat.typeId,
          );
          if (targetIdx >= 0 && vlistRef) {
            setActiveQuickAccessId(String(cat.typeId));
            vlistRef.scrollToIndex(targetIdx);
          }
        },
      };
    }),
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
    let current = firstCat.typeId;
    for (const cat of cats) {
      if (cat.offset <= offset + 2) current = cat.typeId;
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
      setActiveQuickAccessId(String(firstCat.typeId));
    }
  });

  const handleSelect = (equip: MstSlotItemData) => {
    if (isWorkspaceReadOnly()) return;
    consumeEquipModalCallback({ id: equip.id, level: getCandidateLevel(equip), alv: getCandidateAlv(equip) });
    closeModal();
  };

  const handleClear = () => {
    if (isWorkspaceReadOnly()) return;
    consumeEquipModalCallback({ id: null, level: 0, alv: 0 });
    closeModal();
  };

  const currentEquip = createMemo(() => {
    masterDataStatus();
    equipModalTrigger();
    const id = getEquipModalCurrentId();
    return id != null ? getMasterSlotItem(id) ?? null : null;
  });

  return (
    <SelectionModalShell
      id="equip-select-modal"
      dialogRef={(el) => {
        dialogRef = el;
      }}
      boxClass={
        currentEquip()
          ? "w-[min(96vw,80rem)] max-w-7xl"
          : "w-[min(96vw,64rem)] max-w-5xl"
      }
      onClose={() => setHoveredEquipId(null)}
    >
        <div class="px-5 pt-4 pb-3 border-b border-base-200 shrink-0">
          <div class="flex items-center justify-between mb-3">
            <h3 class="font-bold text-lg">装備を選択</h3>
            <form method="dialog"><button class="btn btn-ghost btn-sm btn-circle">✕</button></form>
          </div>
          <div class="flex gap-2">
            <input id="equip-modal-search" type="text" placeholder="装備名で検索..." class="input input-bordered input-sm flex-1" autocomplete="off" value={search()} onInput={(e) => setSearch(e.currentTarget.value)} />
            <select class="select select-bordered select-sm w-28 sm:w-32" value={sideFilter()} onChange={(e) => { setSideFilter(e.currentTarget.value as SideFilter); setEquipModalSideFilter(e.currentTarget.value as SideFilter); }}>
              <option value="ally">味方のみ</option><option value="enemy">敵のみ</option><option value="all">全て</option>
            </select>
            <select class="select select-bordered select-sm w-32 sm:w-40" value={typeFilter()} onChange={(e) => setTypeFilter(e.currentTarget.value)}>
              <option value="">全装備種</option>
              <For each={equipOptions()}>
                {([id, name]) => <option value={id}>{name}</option>}
              </For>
            </select>
          </div>
          <Show when={hasSnapshotSlotItems()}>
            <div class="tabs tabs-boxed mt-2">
              <button class={`tab tab-sm ${source() === "snapshot" ? "tab-active" : ""}`} onClick={() => { setSource("snapshot"); setEquipModalSource("snapshot"); }}>スナップショット</button>
              <button class={`tab tab-sm ${source() === "master" ? "tab-active" : ""}`} onClick={() => { setSource("master"); setEquipModalSource("master"); }}>マスターデータ</button>
            </div>
          </Show>
          <ActiveFilterChips
            items={activeFilterItems()}
            onClearAll={() => {
              setSearch("");
              setTypeFilter("");
              setSideFilter("ally");
              setEquipModalSideFilter("ally");
            }}
            class="mt-2"
          />
        </div>

        <div class="flex flex-1 min-h-0">
          <PickerQuickAccess
            entries={quickAccessEntries()}
            widthClass="w-32"
            activeId={activeQuickAccessId()}
          />

          <div class="relative flex-1 p-2 sm:p-3 flex flex-col min-h-0 overflow-hidden">
             <Show when={getEquipModalCurrentId() != null}>
               <div
                  class="shrink-0 flex items-center gap-2 px-3 py-2 mb-1 rounded-lg cursor-pointer bg-error/5 hover:bg-error/10 text-error/70 hover:text-error transition-colors text-sm"
                  style={isWorkspaceReadOnly() ? "opacity: 0.5; pointer-events: none" : ""}
                  onClick={handleClear}
               >
                 ✕ 装備を外す
               </div>
             </Show>
             <Show when={listData().rows.length === 0}>
               <Show
                 when={Object.keys(getMasterSlotItems()).length === 0 && !hasSnapshotSlotItems()}
                 fallback={
                   <div class="py-12">
                     <EmptyState message="該当する装備が見つかりません" size="compact" />
                   </div>
                 }
               >
                 <div class="py-12">
                   <LoadingState message="装備一覧を準備中..." size="md" minHeight="min-h-[160px]" />
                 </div>
               </Show>
             </Show>
             <div id="equip-modal-grid" class="flex-1 min-h-0 overflow-hidden">
              <VList data={listData().rows} ref={setVlistRef} style={{ height: "100%" }} class="overflow-x-hidden" onScroll={updateActiveQuickAccessByOffset}>
                 {(row: EquipRow) => {
                   if (row.kind === "header") {
                     return <div class="bg-base-100/90 backdrop-blur-sm px-2 text-xs font-bold text-base-content/50 border-b border-base-200/50 flex items-center" style={{ height: `${HEADER_HEIGHT}px` }}>{getEquipTypeName(row.typeId)}</div>;
                   }
                   const equip = row.equip;
                   const isSelected = equip.id === getEquipModalCurrentId();
                   const iconNum = equip.type?.[3] ?? 0;
                   const frame = getWeaponIconFrame(iconNum);
                   const spriteSheet = getSpriteSheetMeta();
                   const displayLv = getCandidateLevel(equip);
                   const displayAlv = getCandidateAlv(equip);
                   const reqLv = equip._requiredLevel ?? 0;
                   const reqAlv = equip._requiredAlv ?? 0;
                   const snapshotAlv = equip._snapshotAlv ?? 0;
                   const snapshotLevel = equip._snapshotLevel ?? 0;
                   const snapshotCount = equip._snapshotCount ?? 0;
                   const hasRequiredMeta = reqLv > 0 || reqAlv > 0;
                   const isSnapshot = source() === "snapshot";
                   const profSymbols = ["|", "|", "||", "|||", "\\", "\\\\", "\\\\\\", ">>"];
                   const iconPx = 30;

                   return (
                     <div style={{ height: `${EQUIP_ROW_PITCH}px`, display: "flex", "align-items": "center", "box-sizing": "border-box" }}>
                       <div class={`w-full flex items-center gap-2 px-3 py-1.5 rounded-lg cursor-pointer transition-colors min-w-0 ${isSelected ? "bg-primary/15 ring-1 ring-primary/30" : "hover:bg-primary/8 active:bg-primary/15"}`} onMouseEnter={() => setHoveredEquipId(equip.id)} onClick={() => handleSelect(equip)}>
                         <div class="rounded shrink-0" style={frame && spriteSheet.url ? { width: `${iconPx}px`, height: `${iconPx}px`, "background-image": `url('${spriteSheet.url}')`, "background-position": `-${frame[0] * (iconPx / frame[2])}px -${frame[1] * (iconPx / frame[3])}px`, "background-size": `${spriteSheet.width * (iconPx / frame[2])}px ${spriteSheet.height * (iconPx / frame[3])}px`, "background-repeat": "no-repeat" } : { width: `${iconPx}px`, height: `${iconPx}px` }}></div>
                         <div class="min-w-0 flex-1 overflow-hidden">
                           <div class="text-sm truncate leading-tight font-medium flex items-center gap-1.5">
                            <span class="truncate">{equip.name}</span>
                            <Show when={synergyBonusMap().get(equip.id)}>
                              {(syn) => (
                                <span
                                  class="shrink-0 inline-flex items-center gap-0.5 px-1 py-0.2 rounded bg-amber-500/15 text-amber-500 border border-amber-500/30 text-[10px] font-bold leading-tight select-none shadow-2xs"
                                  title={syn().tooltip}
                                >
                                  <span class="text-amber-400">★</span>
                                  <span>シナジー</span>
                                </span>
                              )}
                            </Show>
                          </div>
                           <div class="grid grid-cols-[minmax(0,1fr)_2.1rem_2.1rem_2.4rem] items-center gap-0.5 text-[11px] text-base-content/40 leading-tight">
                             <span class="truncate">
                               {getEquipTypeName(equip.type?.[2] ?? 0)}
                               <Show when={!isSnapshot && hasRequiredMeta}>
                                  <span class="text-[10px] leading-tight text-warning/80 font-mono shrink-0 ml-2">必要最低 {(displayLv > 0 ? `★${displayLv}+` : "")}{(displayAlv > 0 ? `熟練${profSymbols[displayAlv] ?? ">>"}+` : "")}</span>
                               </Show>
                             </span>
                             <Show when={isSnapshot}>
                               <AircraftProficiencyBadge alv={snapshotAlv} />
                               <EquipLevelBadge level={snapshotLevel} />
                               <span class={`text-right font-mono ${snapshotCount > 1 ? "font-bold text-base-content/60" : "text-base-content/30"}`}>{snapshotCount > 1 ? `×${snapshotCount}` : ""}</span>
                             </Show>
                           </div>
                         </div>
                         <div class="ml-auto flex shrink-0 items-center justify-end gap-0.5 whitespace-nowrap overflow-hidden text-right min-w-38 sm:min-w-42">
                           <StatPill label="火" value={equip.houg} tone="fire" />
                           <StatPill label="雷" value={equip.raig} tone="torpedo" />
                           <StatPill label="空" value={equip.tyku} tone="aa" />
                           <StatPill label="装" value={equip.souk} tone="armor" />
                         </div>
                       </div>
                     </div>
                   );
                 }}
               </VList>
             </div>
          </div>

          <div id="equip-modal-detail" class="w-64 xl:w-72 overflow-y-auto p-4 bg-base-200/30 border-l border-base-200 hidden md:block shrink-0">
            <Show
              when={hoveredEquipId() != null ? getMasterSlotItem(hoveredEquipId()!) : null}
              fallback={<p class="text-sm text-base-content/30 text-center pt-10">装備にカーソルを合わせると<br />詳細が表示されます</p>}
            >
              {(equip) => <EquipDetail equip={equip()} />}
            </Show>
          </div>

          <Show when={currentEquip()}>
            {(cur) => (
              <div
                id="equip-modal-compare"
                class="w-64 xl:w-76 overflow-y-auto p-4 bg-base-200/15 border-l border-base-200 hidden lg:block shrink-0"
              >
                <EquipComparisonPanel
                  currentEquip={cur()}
                  previewEquip={hoveredEquipId() != null ? getMasterSlotItem(hoveredEquipId()!) ?? null : null}
                />
              </div>
            )}
          </Show>
        </div>
    </SelectionModalShell>
  );
}

function EquipDetail(props: { equip: MstSlotItemData }) {
  const statsDef = createMemo<Array<{ label: string; value: number; isRange?: boolean }>>(() => {
    const e = props.equip;
    return [
      { label: "火力", value: e.houg ?? 0 },
      { label: "雷装", value: e.raig ?? 0 },
      { label: "対空", value: e.tyku ?? 0 },
      { label: "爆装", value: e.baku ?? 0 },
      { label: "対潜", value: e.tais ?? 0 },
      { label: "索敵", value: e.saku ?? 0 },
      { label: "命中", value: e.houm ?? 0 },
      { label: "回避", value: e.kaih ?? e.houk ?? 0 },
      { label: "装甲", value: e.souk ?? 0 },
      { label: "射程", value: e.leng ?? 0, isRange: true },
      { label: "対爆", value: e.taibaku ?? 0 },
      { label: "迎撃", value: e.geigeki ?? 0 },
    ];
  });

  const bonusInfo = createMemo(() => {
    const equipTarget = getEquipModalTarget();
    if (!getSlotItemEffects() || equipTarget.shipId == null || !equipTarget.slot) return null;
    const shipId = equipTarget.shipId;
    const targetSlot = equipTarget.slot;
    const targetIdx = equipTarget.slotIdx;
    const shipData = getMasterShip(shipId);

    const isSameAsCurrent = props.equip.id === getEquipModalCurrentId();
    const testEquipIds = [...targetSlot.equipIds];
    const testEquipImp = [...targetSlot.equipImprovement];
    let testExSlotId = targetSlot.exSlotId;
    let testExSlotImp = targetSlot.exSlotImprovement;
    if (targetIdx >= 0) {
      testEquipIds[targetIdx] = props.equip.id;
      if (!isSameAsCurrent) testEquipImp[targetIdx] = 0;
    } else {
      testExSlotId = props.equip.id;
      if (!isSameAsCurrent) testExSlotImp = 0;
    }

    const bonusWith = computeEquipBonuses(shipId, testEquipIds, testExSlotId, testEquipImp, testExSlotImp);
    
    const testEquipIdsWithout = [...targetSlot.equipIds];
    let testExSlotIdWithout = targetSlot.exSlotId;
    if (targetIdx >= 0) testEquipIdsWithout[targetIdx] = null;
    else testExSlotIdWithout = null;
    
    const bonusWithout = computeEquipBonuses(shipId, testEquipIdsWithout, testExSlotIdWithout, targetSlot.equipImprovement, targetSlot.exSlotImprovement);

    const delta: Record<string, number> = {};
    const bonusKeys = new Set([...Object.keys(bonusWith), ...Object.keys(bonusWithout)]);
    for (const k of bonusKeys) {
      const d = (bonusWith[k] || 0) - (bonusWithout[k] || 0);
      if (d !== 0) delta[k] = d;
    }
    return { delta, shipName: shipData?.name };
  });

  const [imgFailed, setImgFailed] = createSignal(false);
  createEffect(() => {
    props.equip.id;
    setImgFailed(false);
  });
  const imgSrc = () => equipImageUrl(props.equip.id, { f: "auto" });

  return (
    <div class="flex flex-col">
      <div class="h-[224px] flex flex-col justify-between pb-3 shrink-0">
        <div class="flex items-center justify-between gap-2">
          <span class="badge badge-sm badge-primary badge-outline text-[11px] font-semibold">
            選択中
          </span>
          <span class="text-[10px] font-mono text-base-content/50">#{props.equip.id}</span>
        </div>
        <div class="w-full h-28 bg-base-200/70 rounded-lg overflow-hidden flex items-center justify-center shrink-0">
          <Show
            when={imgSrc() && !imgFailed()}
            fallback={
              <span class="text-xs font-medium text-base-content/35 select-none">
                No Image
              </span>
            }
          >
            <img
              src={imgSrc()!}
              alt={props.equip.name}
              class="max-w-full max-h-full object-contain"
              loading="lazy"
              onError={() => setImgFailed(true)}
            />
          </Show>
        </div>
        <div class="min-h-[3.25rem] flex flex-col justify-end">
          <h4 class="font-bold text-sm leading-snug line-clamp-2 mb-0.5" title={props.equip.name}>
            {props.equip.name}
          </h4>
          <span class="text-[11px] text-base-content/55 truncate">
            {getEquipTypeName(props.equip.type?.[2] ?? 0)}
          </span>
        </div>
      </div>
      <div class="grid grid-cols-2 gap-x-3 border-t border-base-200">
        <For each={statsDef()}>
          {(st) => (
            <div class="flex items-center justify-between gap-1 py-1.5 text-xs border-b border-base-200 min-w-0">
              <span class="text-base-content/50 shrink-0">{st.label}</span>
              <span
                class={`font-mono font-medium truncate ${
                  st.value === 0
                    ? "text-base-content/35 font-normal"
                    : st.isRange
                      ? "text-base-content/85"
                      : st.value > 0
                        ? "text-success"
                        : "text-error"
                }`}
              >
                {st.value === 0
                  ? "-"
                  : st.isRange
                    ? (RANGE_NAMES[st.value] ?? String(st.value))
                    : `${st.value > 0 ? "+" : ""}${st.value}`}
              </span>
            </div>
          )}
        </For>
        <div class="col-span-2 flex items-center justify-between gap-2 py-1.5 text-xs border-b border-base-200">
          <span class="text-base-content/50 shrink-0">行動半径</span>
          <span
            class={`font-mono font-medium ${
              props.equip.distance != null && props.equip.distance > 0
                ? "text-base-content/85"
                : "text-base-content/35 font-normal"
            }`}
          >
            {props.equip.distance != null && props.equip.distance > 0
              ? props.equip.distance
              : "-"}
          </span>
        </div>
      </div>

      <Show when={bonusInfo() && Object.keys(bonusInfo()!.delta).length > 0 ? bonusInfo() : null}>
        {(info) => {
          // using top-level STAT_JP
          return (
            <div class="mt-4 pt-3 border-t border-base-200">
              <div class="text-[11px] font-bold text-warning/80 mb-2 flex items-center gap-1">
                <span class="text-warning">★</span> 装備ボーナス{info().shipName ? ` (${info().shipName})` : ""}
              </div>
              <div class="divide-y divide-base-200/50">
                <For each={Object.entries(info().delta) as [string, number][]}>
                  {([k, v]) => (
                    <div class="flex justify-between py-1 text-xs">
                      <span class="text-base-content/50">{STAT_JP[k] ?? k}</span>
                      <span class={`font-mono font-medium ${v > 0 ? "text-success" : "text-error"}`}>
                        {v > 0 ? "+" : ""}{v}
                      </span>
                    </div>
                  )}
                </For>
              </div>
            </div>
          )
        }}
      </Show>
    </div>
  );
}

function EquipComparisonPanel(props: {
  currentEquip: MstSlotItemData;
  previewEquip: MstSlotItemData | null;
}) {
  const equipStatVal = (e: MstSlotItemData, key: string): number => {
    switch (key) {
      case "houg": return e.houg ?? 0;
      case "raig": return e.raig ?? 0;
      case "tyku": return e.tyku ?? 0;
      case "tais": return e.tais ?? 0;
      case "baku": return e.baku ?? 0;
      case "saku": return e.saku ?? 0;
      case "houm": return e.houm ?? 0;
      case "kaih": return e.kaih ?? e.houk ?? 0;
      case "souk": return e.souk ?? 0;
      case "leng": return e.leng ?? 0;
      case "taibaku": return e.taibaku ?? 0;
      case "geigeki": return e.geigeki ?? 0;
      case "distance": return e.distance ?? 0;
      default: return 0;
    }
  };

  const rawDiffRows = createMemo(() => {
    const cur = props.currentEquip;
    const next = props.previewEquip;
    if (!next || next.id === cur.id) return [];

    const fields: Array<[key: string, label: string, isRange?: boolean]> = [
      ["houg", "火力"],
      ["raig", "雷装"],
      ["tyku", "対空"],
      ["baku", "爆装"],
      ["tais", "対潜"],
      ["saku", "索敵"],
      ["houm", "命中"],
      ["kaih", "回避"],
      ["souk", "装甲"],
      ["leng", "射程", true],
      ["taibaku", "対爆"],
      ["geigeki", "迎撃"],
    ];

    return fields.map(([key, label, isRange]) => {
      const a = equipStatVal(cur, key);
      const b = equipStatVal(next, key);
      return { key, label, cur: a, next: b, delta: b - a, isRange: Boolean(isRange) };
    });
  });

  const distanceDiff = createMemo(() => {
    const cur = props.currentEquip;
    const next = props.previewEquip;
    if (!next || next.id === cur.id) return null;
    const a = cur.distance ?? 0;
    const b = next.distance ?? 0;
    return { cur: a, next: b, delta: b - a };
  });

  const synergyDiff = createMemo(() => {
    const cur = props.currentEquip;
    const next = props.previewEquip;
    if (!next || next.id === cur.id) return null;
    const equipTarget = getEquipModalTarget();
    if (!getSlotItemEffects() || equipTarget.shipId == null || !equipTarget.slot) return null;

    const shipId = equipTarget.shipId;
    const targetSlot = equipTarget.slot;
    const targetIdx = equipTarget.slotIdx;
    const shipData = getMasterShip(shipId);

    const equipIdsWithCur = [...targetSlot.equipIds];
    let exWithCur = targetSlot.exSlotId;
    if (targetIdx >= 0) equipIdsWithCur[targetIdx] = cur.id;
    else exWithCur = cur.id;

    const equipIdsWithNext = [...targetSlot.equipIds];
    const equipImpWithNext = [...targetSlot.equipImprovement];
    let exWithNext = targetSlot.exSlotId;
    let exImpWithNext = targetSlot.exSlotImprovement;
    if (targetIdx >= 0) {
      equipIdsWithNext[targetIdx] = next.id;
      equipImpWithNext[targetIdx] = 0;
    } else {
      exWithNext = next.id;
      exImpWithNext = 0;
    }

    const bonusCur = computeEquipBonuses(
      shipId,
      equipIdsWithCur,
      exWithCur,
      targetSlot.equipImprovement,
      targetSlot.exSlotImprovement,
    );
    const bonusNext = computeEquipBonuses(
      shipId,
      equipIdsWithNext,
      exWithNext,
      equipImpWithNext,
      exImpWithNext,
    );

    const rows: Array<{ key: string; delta: number }> = [];
    const keys = new Set([...Object.keys(bonusCur), ...Object.keys(bonusNext)]);
    for (const k of keys) {
      const d = (bonusNext[k] || 0) - (bonusCur[k] || 0);
      if (d !== 0) rows.push({ key: k, delta: d });
    }
    return { rows, shipName: shipData?.name };
  });

  const [curImgFailed, setCurImgFailed] = createSignal(false);
  createEffect(() => {
    props.currentEquip.id;
    setCurImgFailed(false);
  });
  const curImgSrc = () => equipImageUrl(props.currentEquip.id, { f: "auto" });

  return (
    <div class="flex flex-col">
      <div class="h-[224px] flex flex-col justify-between pb-3 shrink-0">
        <div class="flex items-center justify-between gap-2">
          <span class="badge badge-sm badge-outline text-[11px] font-semibold">
            現在装備中との差分
          </span>
          <span class="text-[10px] font-mono text-base-content/50">#{props.currentEquip.id}</span>
        </div>
        <div class="w-full h-28 bg-base-200/70 rounded-lg overflow-hidden flex items-center justify-center shrink-0">
          <Show
            when={curImgSrc() && !curImgFailed()}
            fallback={
              <span class="text-xs font-medium text-base-content/35 select-none">
                No Image
              </span>
            }
          >
            <img
              src={curImgSrc()!}
              alt={props.currentEquip.name}
              class="max-w-full max-h-full object-contain"
              loading="lazy"
              onError={() => setCurImgFailed(true)}
            />
          </Show>
        </div>
        <div class="min-h-[3.25rem] flex flex-col justify-end">
          <div class="font-bold text-sm leading-snug line-clamp-2 mb-0.5" title={props.currentEquip.name}>
            {props.currentEquip.name}
          </div>
          <span class="text-[11px] text-base-content/55 truncate">
            {getEquipTypeName(props.currentEquip.type?.[2] ?? 0)}
          </span>
        </div>
      </div>

      <Show
        when={props.previewEquip && props.previewEquip.id !== props.currentEquip.id}
        fallback={
          <div class="border-t border-base-200 py-8 text-xs text-base-content/45 text-center">
            {props.previewEquip?.id === props.currentEquip.id
              ? "現在装備中の装備です"
              : "別の装備にカーソルを合わせると差分が表示されます"}
          </div>
        }
      >
        <div class="grid grid-cols-2 gap-x-3 border-t border-base-200">
          <For each={rawDiffRows()}>
            {(row) => (
              <div class="flex items-center justify-between gap-1 py-1.5 text-xs border-b border-base-200 min-w-0">
                <span class="text-base-content/55 shrink-0">{row.label}</span>
                <span
                  class={`font-mono font-semibold shrink-0 ${
                    row.cur === 0 && row.next === 0
                      ? "text-base-content/35 font-normal"
                      : row.delta > 0
                        ? "text-success"
                        : row.delta < 0
                          ? "text-error"
                          : "text-base-content/40 font-normal"
                  }`}
                >
                  {row.cur === 0 && row.next === 0
                    ? "-"
                    : row.isRange
                      ? row.delta === 0
                        ? "±0"
                        : `${RANGE_NAMES[row.cur] ?? row.cur}→${RANGE_NAMES[row.next] ?? row.next}`
                      : row.delta > 0
                        ? `+${row.delta}`
                        : row.delta < 0
                          ? String(row.delta)
                          : "±0"}
                </span>
              </div>
            )}
          </For>
          <div class="col-span-2 flex items-center justify-between gap-2 py-1.5 text-xs border-b border-base-200">
            <span class="text-base-content/55 shrink-0">行動半径</span>
            <span
              class={`font-mono font-semibold ${
                !distanceDiff() || (distanceDiff()!.cur === 0 && distanceDiff()!.next === 0)
                  ? "text-base-content/35 font-normal"
                  : distanceDiff()!.delta > 0
                    ? "text-success"
                    : distanceDiff()!.delta < 0
                      ? "text-error"
                      : "text-base-content/40 font-normal"
              }`}
            >
              {!distanceDiff() || (distanceDiff()!.cur === 0 && distanceDiff()!.next === 0)
                ? "-"
                : distanceDiff()!.delta > 0
                  ? `+${distanceDiff()!.delta}`
                  : distanceDiff()!.delta < 0
                    ? String(distanceDiff()!.delta)
                    : "±0"}
            </span>
          </div>
        </div>

        <Show when={synergyDiff() && synergyDiff()!.rows.length > 0 ? synergyDiff() : null}>
          {(syn) => (
            <div class="mt-4 pt-3 border-t border-base-200">
              <div class="text-[11px] font-bold text-warning/85 mb-1.5 flex items-center gap-1">
                <span class="text-warning">★</span>
                <span>シナジー変化{syn().shipName ? ` (${syn().shipName})` : ""}</span>
              </div>
              <div class="divide-y divide-base-200/60">
                <For each={syn().rows}>
                  {(r) => (
                    <div class="flex items-center justify-between py-1 text-xs">
                      <span class="text-base-content/55">{STAT_JP[r.key] ?? r.key}</span>
                      <span
                        class={`font-mono font-semibold ${
                          r.delta > 0 ? "text-success" : "text-error"
                        }`}
                      >
                        {r.delta > 0 ? `+${r.delta}` : String(r.delta)}
                      </span>
                    </div>
                  )}
                </For>
              </div>
            </div>
          )}
        </Show>
      </Show>
    </div>
  );
}
