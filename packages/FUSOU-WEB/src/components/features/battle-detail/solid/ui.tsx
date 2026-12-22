/** @jsxImportSource solid-js */
import { For, Show, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import type { JSX } from "solid-js";
import type {
  BattleFleets,
  MstSlotItemRecord,
  ShipInfo,
} from "@/features/battles/types";
import {
  averageNullableNumbers,
  formatNullableNumber,
  getDamageState,
  hpFillClass,
  sumNullableNumbers,
} from "@/features/battles/helpers";
import { nullableNumberArray } from "@/features/battles/payload-guards";
import {
  getWeaponIconCaches,
  getWeaponIconFrames,
  subscribeWeaponIconCaches,
} from "@/features/battles/data-service";

import { ShipBanner } from "@/components/common/solid/ShipBanner";
export { ShipBanner };

// ── Pure helpers (no JSX) ─────────────────────────────────────────────────

export function shipNameFromIndex(
  side: "friend" | "enemy",
  idx: number,
  fleets: BattleFleets | null,
): string {
  const list = side === "friend" ? fleets?.friendlyShips : fleets?.enemyShips;
  const ship = Array.isArray(list) ? list[idx] : null;
  return ship?.name ?? `艦${idx + 1}`;
}

export function shipSlotLabel(idx: number): string {
  return `${(idx ?? 0) + 1}番`;
}

export function maxHpForShip(
  side: "friend" | "enemy",
  idx: number,
  fallbackHp: number | null,
  fleets: BattleFleets | null,
): number | null {
  const ship =
    (side === "friend" ? fleets?.friendlyShips : fleets?.enemyShips)?.[idx] ??
    null;
  return ship?.maxhp ?? fallbackHp;
}

export function getRowHpSnapshot(
  row: Record<string, unknown>,
  side: "friend" | "enemy",
): Array<number | null> {
  const normalizeHpArray = (raw: unknown): Array<number | null> =>
    nullableNumberArray(raw);

  if (side === "friend") {
    return normalizeHpArray(row?.["f_now_hps"] ?? row?.["f_nowhps"]);
  }
  return normalizeHpArray(row?.["e_now_hps"] ?? row?.["e_nowhps"]);
}

export function slotItemMeta(
  slotItemId: unknown,
  mstSlotItemById: Map<number, MstSlotItemRecord> | null,
): { name: string; iconType: number | null } {
  const id = Number(slotItemId ?? 0);
  if (!Number.isFinite(id) || id <= 0) {
    return { name: "", iconType: null };
  }
  const mst = mstSlotItemById?.get?.(id);
  if (!mst) return { name: `装備#${id}`, iconType: null };
  const iconType =
    mst.type && mst.type.length >= 4
      ? Number(mst.type[3] ?? 0) || null
      : null;
  return { name: mst.name ?? "", iconType };
}

function normalizeSlotIds(
  slotIds: unknown[],
  options?: { preserveDuplicates?: boolean },
): number[] {
  const flat = slotIds.flatMap((id) => {
    if (Array.isArray(id)) return normalizeSlotIds(id, options);
    const n = Number(id ?? 0);
    return Number.isFinite(n) && n > 0 ? [n] : [];
  });
  if (options?.preserveDuplicates) return flat;
  return [...new Set(flat)];
}

// ── JSX components ────────────────────────────────────────────────────────

const [weaponIconVersion, setWeaponIconVersion] = createSignal(0);
let weaponIconSubscribed = false;

function ensureWeaponIconSubscription(): void {
  if (weaponIconSubscribed) return;
  weaponIconSubscribed = true;
  subscribeWeaponIconCaches(() => {
    setWeaponIconVersion((v) => v + 1);
  });
}

export function WeaponIcon(props: {
  iconType: number | null | undefined;
}): JSX.Element {
  ensureWeaponIconSubscription();

  const fallback = (
    <span class="inline-flex h-3.5 w-3.5 items-center justify-center rounded bg-base-300 text-[9px] text-base-content/50 shrink-0">
      ?
    </span>
  );
  const iconId = () => Number(props.iconType ?? 0);

  onMount(() => {
    const { frames } = getWeaponIconCaches();
    if (!frames && iconId() > 0) {
      void getWeaponIconFrames().catch(() => undefined);
    }
  });

  const spriteInfo = createMemo(() => {
    // Track cache updates reactively so icons replace fallback as soon as frames load.
    weaponIconVersion();
    const id = iconId();
    if (id <= 0) return null;
    const { frames, meta } = getWeaponIconCaches();
    const frame = frames?.[id];
    if (
      !frame ||
      frame.w <= 0 ||
      frame.h <= 0 ||
      meta.width <= 0 ||
      meta.height <= 0
    ) {
      return null;
    }
    const size = 14;
    const ratioX = size / frame.w;
    const ratioY = size / frame.h;
    return {
      size,
      width: meta.width * ratioX,
      height: meta.height * ratioY,
      marginLeft: -(frame.x * ratioX),
      marginTop: -(frame.y * ratioY),
    };
  });

  const [imgFailed, setImgFailed] = createSignal(false);
  onCleanup(() => setImgFailed(false));

  return (
    <Show when={!imgFailed() ? spriteInfo() : null} fallback={fallback}>
      {(info) => (
        <span
          class="inline-block overflow-hidden rounded align-middle shrink-0"
          style={{ width: `${info().size}px`, height: `${info().size}px` }}
        >
          <img
            src="/api/asset-sync/weapon-icons"
            alt=""
            style={{
              display: "block",
              "max-width": "none",
              width: `${info().width}px`,
              height: `${info().height}px`,
              "margin-left": `${info().marginLeft}px`,
              "margin-top": `${info().marginTop}px`,
            }}
            onError={() => setImgFailed(true)}
          />
        </span>
      )}
    </Show>
  );
}

export function EquipmentBadge(props: {
  name?: string;
  iconType?: number | null;
  level?: number | null;
  isTypeOnly?: boolean;
}): JSX.Element {
  return (
    <span
      class={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 leading-4 border ${
        props.isTypeOnly
          ? "border-dashed border-base-300 bg-base-100/80 text-base-content/75"
          : "border-solid border-base-300 bg-base-100"
      }`}
      title={
        props.isTypeOnly
          ? `${props.name ?? "装備不明"}（カットイン時の装備アイコンから推定した武器種）`
          : undefined
      }
    >
      <WeaponIcon iconType={props.iconType ?? null} />
      <span>
        {props.name ?? "装備不明"}
        {props.level != null && props.level > 0 ? ` +${props.level}` : ""}
      </span>
    </span>
  );
}

export function UnknownEquipmentBadge(props: {
  label?: string;
  title?: string;
}): JSX.Element {
  return (
    <span
      class="inline-flex items-center gap-1 rounded px-1.5 py-0.5 leading-4 border border-dashed border-base-300/90 bg-base-200/40 text-base-content/45"
      title={
        props.title ??
        "カットイン等による装備アイコン表示がないため装備は不明です"
      }
    >
      <WeaponIcon iconType={null} />
      <span>{props.label ?? "装備不明（未観測）"}</span>
    </span>
  );
}

export function EquipmentBadgesFromSlotIds(props: {
  slotIds: unknown[];
  mstSlotItemById: Map<number, MstSlotItemRecord> | null;
  preserveDuplicates?: boolean;
}): JSX.Element {
  const items = () =>
    normalizeSlotIds(props.slotIds ?? [], {
      ...(props.preserveDuplicates === undefined
        ? {}
        : { preserveDuplicates: props.preserveDuplicates }),
    })
      .map((id) => slotItemMeta(id, props.mstSlotItemById))
      .filter((m) => m.name);
  return (
    <Show when={items().length > 0} fallback={<></>}>
      <For each={items()}>
        {(meta) => <EquipmentBadge name={meta.name} iconType={meta.iconType} />}
      </For>
    </Show>
  );
}

export interface HpDeltaBarProps {
  before: number | null;
  after: number | null;
  max: number | null;
  barWidthClass?: string;
  showNumbers?: boolean;
  /**
   * "inline": bar + aligned numbers beside it (default)
   * "stacked": compact layout with numbers cleanly above the bar
   * "responsive": "stacked" on mobile (< md), "inline" on desktop (md+)
   */
  layout?: "inline" | "stacked" | "responsive";
  class?: string;
}

/**
 * Reusable HP transition bar showing remaining HP (state-colored) and
 * the damage-reduced segment (high-contrast red stripe) on a single track.
 */
export function HpDeltaBar(props: HpDeltaBarProps): JSX.Element {
  const safeMax = createMemo(() => {
    const m = Number(props.max ?? props.before ?? 1);
    return Number.isFinite(m) && m > 0 ? m : 1;
  });
  const clampedBefore = createMemo(() => {
    if (props.before === null || props.before === undefined) return 0;
    const b = Number(props.before);
    return Number.isFinite(b) ? Math.max(0, Math.min(safeMax(), b)) : 0;
  });
  const clampedAfter = createMemo(() => {
    if (props.after === null || props.after === undefined) return 0;
    const a = Number(props.after);
    return Number.isFinite(a) ? Math.max(0, Math.min(safeMax(), a)) : 0;
  });
  const beforePct = createMemo(() => (clampedBefore() / safeMax()) * 100);
  const afterPct = createMemo(() => (clampedAfter() / safeMax()) * 100);
  const deltaPct = createMemo(() => Math.max(0, beforePct() - afterPct()));

  const fillCls = createMemo(() => {
    if (clampedAfter() <= 0) return "bg-base-content/30";
    return hpFillClass(afterPct());
  });

  const tooltip = () =>
    `HP ${formatNullableNumber(props.before)} → ${formatNullableNumber(props.after)} / ${formatNullableNumber(props.max ?? props.before)}`;

  const layout = () => props.layout ?? "inline";

  const renderTrack = (heightClass: string, widthClass: string) => (
    <div
      class={`relative ${heightClass} ${widthClass} rounded-full overflow-hidden shrink-0 bg-base-300/80 ring-1 ring-inset ring-base-content/10`}
      title={tooltip()}
    >
      {/* Remaining HP */}
      <Show when={afterPct() > 0}>
        <div
          class={`absolute inset-y-0 left-0 ${deltaPct() > 0 ? "rounded-l-full" : "rounded-full"} ${fillCls()}`}
          style={{ width: `${afterPct().toFixed(2)}%` }}
        />
      </Show>
      {/* Reduced HP delta segment (clearly visible red diagonal stripe) */}
      <Show when={deltaPct() > 0}>
        <div
          class="absolute inset-y-0"
          style={{
            left: `${afterPct().toFixed(2)}%`,
            width: `${Math.min(100 - afterPct(), Math.max(deltaPct(), 2)).toFixed(2)}%`,
            "background-image":
              "repeating-linear-gradient(-45deg, rgba(242, 95, 92, 0.92), rgba(242, 95, 92, 0.92) 3px, rgba(242, 95, 92, 0.45) 3px, rgba(242, 95, 92, 0.45) 6px)",
            "border-left": afterPct() > 0 ? "1px solid rgba(255,255,255,0.45)" : "none",
          }}
        />
      </Show>
    </div>
  );

  const renderInline = (displayClass: string) => (
    <div class={`${displayClass} items-center gap-2 align-middle ${props.class ?? ""}`}>
      {renderTrack("h-2", props.barWidthClass ?? "w-20")}
      <Show when={props.showNumbers !== false}>
        <span class="font-mono tabular-nums text-[11px] leading-none inline-grid grid-cols-[2.25rem_auto_2.25rem] items-center shrink-0 text-base-content/55">
          <span class="text-base-content font-medium text-right">
            {formatNullableNumber(props.after)}
          </span>
          <span class="px-0.5 text-center">/</span>
          <span class="text-left">
            {formatNullableNumber(props.max ?? props.before)}
          </span>
        </span>
      </Show>
    </div>
  );

  const renderStacked = (displayClass: string) => (
    <div class={`${displayClass} flex-col items-stretch gap-0.5 align-middle ${props.barWidthClass ?? "w-[68px]"} ${props.class ?? ""}`}>
      <Show when={props.showNumbers !== false}>
        <span class="font-mono tabular-nums text-[10px] leading-none text-center text-base-content/60">
          <span class="text-base-content font-medium">
            {formatNullableNumber(props.after)}
          </span>
          /{formatNullableNumber(props.max ?? props.before)}
        </span>
      </Show>
      {renderTrack("h-1.5", "w-full")}
    </div>
  );

  return (
    <Show
      when={layout() === "responsive"}
      fallback={
        layout() === "stacked"
          ? renderStacked("inline-flex")
          : renderInline("inline-flex")
      }
    >
      <>
        {renderStacked("inline-flex md:hidden")}
        {renderInline("hidden md:inline-flex")}
      </>
    </Show>
  );
}

export function InlineHpMeter(props: {
  current: number | null;
  max: number | null;
  class?: string;
}): JSX.Element {
  const safeCurrent = () => formatNullableNumber(props.current);
  const safeMax = () => formatNullableNumber(props.max);
  const currentNumber = () => (props.current === null || props.current === undefined ? Number.NaN : Number(props.current));
  const maxNumber = () => (props.max === null || props.max === undefined ? Number.NaN : Number(props.max));
  const pct = () =>
    Number.isFinite(currentNumber()) &&
    Number.isFinite(maxNumber()) &&
    maxNumber() > 0
      ? Math.max(0, Math.min(100, (currentNumber() / maxNumber()) * 100))
      : 0;
  return (
    <span class={`inline-flex items-center gap-1 ${props.class ?? ""}`}>
      <span class="font-mono">
        {safeCurrent()}/{safeMax()}
      </span>
      <span class="inline-block h-1.5 w-12 overflow-hidden rounded-full bg-base-300 align-middle">
        <span
          class={`block h-full ${hpFillClass(pct())} rounded-full`}
          style={{ width: `${pct()}%` }}
        />
      </span>
    </span>
  );
}

export function CompactHpBadge(props: {
  current: number | null;
  max: number | null;
}): JSX.Element {
  const safeCurrent = () => formatNullableNumber(props.current);
  const safeMax = () => formatNullableNumber(props.max);
  const currentNumber = () => (props.current === null || props.current === undefined ? Number.NaN : Number(props.current));
  const maxNumber = () => (props.max === null || props.max === undefined ? Number.NaN : Number(props.max));
  const pct = () =>
    Number.isFinite(currentNumber()) &&
    Number.isFinite(maxNumber()) &&
    maxNumber() > 0
      ? Math.max(0, Math.min(100, (currentNumber() / maxNumber()) * 100))
      : 0;
  const state = () => getDamageState(props.current, props.max);
  return (
    <div class="inline-flex min-w-[92px] flex-col gap-1 rounded bg-base-100 px-2 py-1 ring-1 ring-base-300">
      <div class="flex items-center justify-between gap-2 text-[11px] leading-none">
        <span class="font-mono">
          {safeCurrent()}/{safeMax()}
        </span>
        <span class={`badge badge-xs ${state().cls}`}>{state().label}</span>
      </div>
      <div class="h-1.5 w-full overflow-hidden rounded-full bg-base-300">
        <div
          class={`h-full ${hpFillClass(pct())} rounded-full transition-all`}
          style={{ width: `${pct()}%` }}
        />
      </div>
    </div>
  );
}

export function HPBar(props: {
  current: number | null;
  max: number | null;
  label?: string;
}): JSX.Element {
  const pct = () =>
    props.current !== null && props.max !== null && props.max > 0
      ? Math.max(0, (props.current / props.max) * 100)
      : 0;
  const color = () => {
    const p = pct();
    if (p <= 25) return "bg-error";
    if (p <= 50) return "bg-warning";
    if (p <= 75) return "bg-info";
    return "bg-success";
  };
  return (
    <div class="flex items-center gap-2">
      <span class="text-[11px] w-12 text-base-content/60 truncate">
        {props.label ?? ""}
      </span>
      <div class="flex-1 h-2.5 bg-base-300 rounded-full overflow-hidden">
        <div
          class={`h-full ${color()} rounded-full transition-all`}
          style={{ width: `${pct()}%` }}
        />
      </div>
      <span class="text-[11px] font-mono text-base-content/70 w-14 text-right">
        {formatNullableNumber(props.current)}/{formatNullableNumber(props.max)}
      </span>
    </div>
  );
}

export function ShipIndexBadge(props: {
  idx: number;
  side: "friend" | "enemy";
}): JSX.Element {
  return (
    <span
      class={`badge badge-ghost badge-sm font-semibold ${
        props.side === "enemy" ? "text-error" : "text-info"
      }`}
    >
      {shipSlotLabel(props.idx)}
    </span>
  );
}

export function OutcomeBadges(props: {
  damage: number | null;
  crit: boolean;
  protect: boolean;
  sunk: boolean;
  afterState: string;
}): JSX.Element {
  return (
    <>
      <Show
        when={props.damage !== null}
        fallback={<span class="badge badge-ghost badge-sm">ダメージ不明</span>}
      >
        <Show
          when={(props.damage ?? 0) > 0}
          fallback={<span class="badge badge-neutral badge-sm">MISS</span>}
        >
          <span class="badge badge-outline badge-sm font-mono">
            -{props.damage ?? 0}
          </span>
        </Show>
      </Show>
      <Show when={props.crit}>
        <span class="badge badge-error badge-sm">Critical</span>
      </Show>
      <Show when={props.protect}>
        <span class="badge badge-warning badge-sm">防御</span>
      </Show>
      <Show when={props.sunk}>
        <span class="badge badge-neutral badge-sm">撃沈</span>
      </Show>
      <Show when={!props.sunk && props.afterState === "大破"}>
        <span class="badge badge-error badge-sm">大破</span>
      </Show>
      <Show when={!props.sunk && props.afterState === "中破"}>
        <span class="badge badge-warning badge-sm">中破</span>
      </Show>
      <Show when={!props.sunk && props.afterState === "小破"}>
        <span class="badge badge-info badge-sm">小破</span>
      </Show>
    </>
  );
}

export function PhaseParticipant(props: {
  name: string;
  side: "friend" | "enemy";
  idx: number;
  hpCurrent: number | null;
  hpMax: number | null;
}): JSX.Element {
  return (
    <div class="min-w-0 rounded bg-base-100 px-2 py-1 border border-base-300">
      <div class="mb-1 flex items-center gap-1.5">
        <ShipIndexBadge idx={props.idx} side={props.side} />
        <div class="truncate text-xs font-semibold text-base-content/70">
          {props.name}
        </div>
      </div>
      <div class="text-[10px] text-base-content/65">
        <InlineHpMeter current={props.hpCurrent} max={props.hpMax} />
      </div>
    </div>
  );
}

export function PhaseSummaryBadges(props: {
  items: (string | null)[];
}): JSX.Element {
  const filtered = () => (props.items ?? []).filter(Boolean) as string[];
  return (
    <Show
      when={filtered().length > 0}
      fallback={<span class="badge badge-ghost badge-sm">記録なし</span>}
    >
      <For each={filtered()}>
        {(item) => <span class="badge badge-outline badge-sm">{item}</span>}
      </For>
    </Show>
  );
}

export function FleetSummary(props: {
  ships: ShipInfo[];
  sideLabel: string;
}): JSX.Element {
  const totalNow = () => sumNullableNumbers(props.ships.map((ship) => ship.nowhp));
  const totalMax = () => sumNullableNumbers(props.ships.map((ship) => ship.maxhp));
  const taiha = () =>
    props.ships.filter(
      (ship) => getDamageState(ship.nowhp, ship.maxhp).label === "大破",
    ).length;
  const chuuha = () =>
    props.ships.filter(
      (ship) => getDamageState(ship.nowhp, ship.maxhp).label === "中破",
    ).length;
  const avgLevel = () => averageNullableNumbers(props.ships.map((ship) => ship.level));
  return (
    <div class="mb-2 flex flex-wrap gap-2 text-[11px]">
      <span class="badge badge-outline">
        {props.sideLabel} {props.ships.length}隻
      </span>
      <span class="badge badge-outline">
        総HP {formatNullableNumber(totalNow())}/{formatNullableNumber(totalMax())}
      </span>
      <span class="badge badge-outline">
        平均Lv {formatNullableNumber(avgLevel())}
      </span>
      <Show when={taiha() > 0}>
        <span class="badge badge-error badge-outline">大破 {taiha()}</span>
      </Show>
      <Show when={chuuha() > 0}>
        <span class="badge badge-warning badge-outline">中破 {chuuha()}</span>
      </Show>
    </div>
  );
}

export function ShipRows(props: {
  ships: ShipInfo[];
  sideLabel: string;
}): JSX.Element {
  return (
    <Show
      when={props.ships.length > 0}
      fallback={<div class="text-sm text-base-content/40">データなし</div>}
    >
      <For each={props.ships}>
        {(ship) => {
          const statText = `火${ship.karyoku ?? "?"} 雷${ship.raisou ?? "?"} 対${ship.taiku ?? "?"} 装${ship.soukou ?? "?"}`;
          return (
            <div class="rounded-box bg-base-200 p-2">
              <div class="flex items-center gap-2 mb-1">
                <ShipBanner
                  src={ship.bannerUrl}
                  alt={ship.name}
                  class="h-6 w-24"
                />
                <div class="min-w-0">
                  <div class="text-sm font-semibold truncate">{ship.name}</div>
                  <div class="text-[11px] text-base-content/60">
                    {ship.level ? `Lv${ship.level} / ` : "Lv? / "}
                    {statText}
                  </div>
                </div>
                <div class="shrink-0">
                  <CompactHpBadge
                    current={ship.nowhp}
                    max={ship.maxhp ?? ship.nowhp}
                  />
                </div>
              </div>
              <div class="mt-1 flex flex-wrap gap-1 text-[11px] text-base-content/75">
                <Show
                  when={
                    Array.isArray(ship.equipments) && ship.equipments.length > 0
                  }
                  fallback={<UnknownEquipmentBadge />}
                >
                  <For each={ship.equipments}>
                    {(eq) => (
                      <EquipmentBadge
                        name={eq.name}
                        iconType={eq.iconType}
                        level={eq.level}
                        isTypeOnly={eq.slotItemId === null && eq.iconType !== null}
                      />
                    )}
                  </For>
                </Show>
              </div>
            </div>
          );
        }}
      </For>
    </Show>
  );
}
