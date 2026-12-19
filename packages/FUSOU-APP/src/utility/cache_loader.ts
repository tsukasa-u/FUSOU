import { invoke } from "@tauri-apps/api/core";
import { APP_EVENTS, type AppEventName } from "./app_events";
import { isTauri } from "./tauri";

async function defaultInvokeCacheCmd(cmd: string): Promise<unknown> {
  if (!isTauri()) return undefined;
  return invoke(cmd);
}

export type CacheDatasetStage =
  | "masters"
  | "owned_items"
  | "owned_ships"
  | "compositions";

export const CACHE_STAGE_ORDER: readonly CacheDatasetStage[] = [
  "masters",
  "owned_items",
  "owned_ships",
  "compositions",
] as const;

export interface CacheDatasetItem {
  id: string;
  cmd: string;
  event: AppEventName;
  stage: CacheDatasetStage;
  label: string;
  dataKey: string;
  endpoint: string;
}

/**
 * Canonical dependency-ordered list of cached KCS datasets.
 *
 * Stage 1 (masters): Master tables from `/kcsapi/api_start2/get_data`.
 * Stage 2a (owned_items): Owned equipment, items, materials, quests.
 * Stage 2b (owned_ships): Owned ships (references master ships, stypes, slot items).
 * Stage 3 (compositions): Fleets, repair docks, air bases (references ships, missions, slot items).
 */
export const CACHE_DATASET_ITEMS: readonly CacheDatasetItem[] = [
  // Stage 1: Master data
  {
    id: "load_mst_ships",
    cmd: "get_mst_ships",
    event: APP_EVENTS.SetKcsMstShips,
    stage: "masters",
    label: "Master Ships",
    dataKey: "mst_ships",
    endpoint: "/kcsapi/api_start2/get_data",
  },
  {
    id: "load_mst_slot_items",
    cmd: "get_mst_slot_items",
    event: APP_EVENTS.SetKcsMstSlotItems,
    stage: "masters",
    label: "Master Slot Items",
    dataKey: "mst_slot_items",
    endpoint: "/kcsapi/api_start2/get_data",
  },
  {
    id: "load_mst_equip_exslot_ships",
    cmd: "get_mst_equip_exslot_ships",
    event: APP_EVENTS.SetKcsMstEquipExslotShips,
    stage: "masters",
    label: "Master Exslot Ships",
    dataKey: "mst_equip_exslot_ships",
    endpoint: "/kcsapi/api_start2/get_data",
  },
  {
    id: "load_mst_slotitem_equip_types",
    cmd: "get_mst_slotitem_equip_types",
    event: APP_EVENTS.SetKcsMstSlotItemEquipTypes,
    stage: "masters",
    label: "Master Equip Types",
    dataKey: "mst_slotitem_equip_types",
    endpoint: "/kcsapi/api_start2/get_data",
  },
  {
    id: "load_mst_equip_ships",
    cmd: "get_mst_equip_ships",
    event: APP_EVENTS.SetKcsMstEquipShips,
    stage: "masters",
    label: "Master Equip Ships",
    dataKey: "mst_equip_ships",
    endpoint: "/kcsapi/api_start2/get_data",
  },
  {
    id: "load_mst_stypes",
    cmd: "get_mst_stypes",
    event: APP_EVENTS.SetKcsMstStypes,
    stage: "masters",
    label: "Master Ship Types",
    dataKey: "mst_stypes",
    endpoint: "/kcsapi/api_start2/get_data",
  },
  {
    id: "load_mst_useitems",
    cmd: "get_mst_useitems",
    event: APP_EVENTS.SetKcsMstUseItems,
    stage: "masters",
    label: "Master Use Items",
    dataKey: "mst_useitems",
    endpoint: "/kcsapi/api_start2/get_data",
  },
  {
    id: "load_mst_useitem_metas",
    cmd: "get_mst_useitem_metas",
    event: APP_EVENTS.SetKcsMstUseItemMetas,
    stage: "masters",
    label: "Master Use Item Meta",
    dataKey: "mst_useitem_metas",
    endpoint: "/kcsapi/api_start2/get_data",
  },
  {
    id: "load_mst_missions",
    cmd: "get_mst_missions",
    event: APP_EVENTS.SetKcsMstMissions,
    stage: "masters",
    label: "Master Missions",
    dataKey: "mst_missions",
    endpoint: "/kcsapi/api_start2/get_data",
  },

  // Stage 2a: Owned items, materials, quests
  {
    id: "load_slot_items",
    cmd: "get_slot_items",
    event: APP_EVENTS.SetKcsSlotItems,
    stage: "owned_items",
    label: "Owned Slot Items",
    dataKey: "slot_items",
    endpoint: "/kcsapi/api_get_member/require_info",
  },
  {
    id: "load_use_items",
    cmd: "get_use_items",
    event: APP_EVENTS.SetKcsUseItems,
    stage: "owned_items",
    label: "Owned Use Items",
    dataKey: "use_items",
    endpoint: "/kcsapi/api_get_member/useitem",
  },
  {
    id: "load_pay_items",
    cmd: "get_pay_items",
    event: APP_EVENTS.SetKcsPayItems,
    stage: "owned_items",
    label: "Owned Pay Items",
    dataKey: "pay_items",
    endpoint: "/kcsapi/api_get_member/payitem",
  },
  {
    id: "load_materials",
    cmd: "get_materials",
    event: APP_EVENTS.SetKcsMaterials,
    stage: "owned_items",
    label: "Materials",
    dataKey: "materials",
    endpoint: "/kcsapi/api_port/port",
  },
  {
    id: "load_quests",
    cmd: "get_quests",
    event: APP_EVENTS.SetKcsQuests,
    stage: "owned_items",
    label: "Quest List",
    dataKey: "quests",
    endpoint: "/kcsapi/api_get_member/questlist",
  },

  // Stage 2b: Owned ships
  {
    id: "load_ships",
    cmd: "get_ships",
    event: APP_EVENTS.SetKcsShips,
    stage: "owned_ships",
    label: "Owned Ships",
    dataKey: "ships",
    endpoint: "/kcsapi/api_port/port",
  },

  // Stage 3: Compositions & views
  {
    id: "load_deck_ports",
    cmd: "get_deck_ports",
    event: APP_EVENTS.SetKcsDeckPorts,
    stage: "compositions",
    label: "Deck Ports",
    dataKey: "deck_ports",
    endpoint: "/kcsapi/api_port/port",
  },
  {
    id: "load_n_docks",
    cmd: "get_n_docks",
    event: APP_EVENTS.SetKcsNDocks,
    stage: "compositions",
    label: "Repair Docks",
    dataKey: "n_docks",
    endpoint: "/kcsapi/api_get_member/ndock",
  },
  {
    id: "load_air_bases_ports",
    cmd: "get_air_bases_ports",
    event: APP_EVENTS.SetKcsAirBasesPorts,
    stage: "compositions",
    label: "Air Bases",
    dataKey: "air_bases",
    endpoint: "/kcsapi/api_get_member/mapinfo",
  },
];

interface ListenerRegistration {
  ready: boolean;
  readyResolvers: Set<() => void>;
}

export interface CacheListenerHandle {
  markReady: () => void;
  notifyApplied: () => void;
  unregister: () => void;
}

export interface LoadCacheOptions {
  invokeFn?: (cmd: string) => Promise<unknown>;
  eventTimeoutMs?: number;
  throwOnTimeout?: boolean;
}

export interface LoadAllCacheOptions extends LoadCacheOptions {
  onlyRegisteredListeners?: boolean;
  onItemLoaded?: (item: CacheDatasetItem, loadedCount: number) => void;
  onItemError?: (item: CacheDatasetItem, error: unknown) => void;
}

const DEFAULT_EVENT_TIMEOUT_MS = 3000;

export class CacheHydrationCoordinator {
  private listeners = new Map<AppEventName, Set<ListenerRegistration>>();
  private appliedWaiters = new Map<AppEventName, Set<() => void>>();
  private activeLoadChain: Promise<void> = Promise.resolve();

  registerListener(event: AppEventName): CacheListenerHandle {
    const reg: ListenerRegistration = {
      ready: false,
      readyResolvers: new Set(),
    };

    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(reg);

    let unregistered = false;

    const flushReady = () => {
      for (const resolve of reg.readyResolvers) {
        resolve();
      }
      reg.readyResolvers.clear();
    };

    return {
      markReady: () => {
        if (unregistered || reg.ready) return;
        reg.ready = true;
        flushReady();
      },
      notifyApplied: () => {
        if (unregistered) return;
        this.flushAppliedWaiters(event);
      },
      unregister: () => {
        if (unregistered) return;
        unregistered = true;
        reg.ready = true;
        flushReady();

        const currentSet = this.listeners.get(event);
        if (currentSet) {
          currentSet.delete(reg);
          if (currentSet.size === 0) {
            this.listeners.delete(event);
            this.flushAppliedWaiters(event);
          }
        }
      },
    };
  }

  hasActiveListener(event: AppEventName): boolean {
    return (this.listeners.get(event)?.size ?? 0) > 0;
  }

  async waitForRegisteredListenersReady(
    timeoutMs: number = DEFAULT_EVENT_TIMEOUT_MS,
  ): Promise<void> {
    const pending: Promise<void>[] = [];
    for (const set of this.listeners.values()) {
      for (const reg of set) {
        if (!reg.ready) {
          pending.push(
            new Promise<void>((resolve) => {
              reg.readyResolvers.add(resolve);
            }),
          );
        }
      }
    }

    if (pending.length === 0) return;

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.all(pending).then(() => undefined),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, timeoutMs);
        }),
      ]);
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }

  async loadDataset(
    item: CacheDatasetItem,
    options?: LoadCacheOptions,
  ): Promise<void> {
    const invokeFn = options?.invokeFn ?? defaultInvokeCacheCmd;
    const timeoutMs = options?.eventTimeoutMs ?? DEFAULT_EVENT_TIMEOUT_MS;
    const shouldWait = this.hasActiveListener(item.event);

    let waiter: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let appliedPromise: Promise<void> | undefined;

    if (shouldWait) {
      appliedPromise = new Promise<void>((resolve) => {
        waiter = resolve;
        let waiters = this.appliedWaiters.get(item.event);
        if (!waiters) {
          waiters = new Set();
          this.appliedWaiters.set(item.event, waiters);
        }
        waiters.add(resolve);
      });
    }

    const cleanupWaiter = () => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      if (waiter) {
        const waiters = this.appliedWaiters.get(item.event);
        waiters?.delete(waiter);
        if (waiters && waiters.size === 0) {
          this.appliedWaiters.delete(item.event);
        }
        waiter = undefined;
      }
    };

    try {
      await invokeFn(item.cmd);
      if (appliedPromise) {
        await Promise.race([
          appliedPromise,
          new Promise<void>((resolve, reject) => {
            timer = setTimeout(() => {
              // Manual Settings loads pass throwOnTimeout: true so timeouts fail fast and report errors.
              // Startup hydration intentionally logs and continues so one delayed IPC event cannot deadlock startup.
              if (options?.throwOnTimeout) {
                reject(
                  new Error(
                    `Timed out waiting for cache event ${item.event} (${item.cmd})`,
                  ),
                );
              } else {
                if (import.meta.env.DEV) {
                  console.warn(
                    `Timed out waiting for cache event ${item.event} (${item.cmd}); continuing hydration`,
                  );
                }
                resolve();
              }
            }, timeoutMs);
          }),
        ]);
      }
    } finally {
      cleanupWaiter();
    }
  }

  async loadAllDatasets(
    options?: LoadAllCacheOptions,
  ): Promise<{ loadedCount: number; totalCount: number }> {
    const run = async (): Promise<{
      loadedCount: number;
      totalCount: number;
    }> => {
      const onlyRegistered = options?.onlyRegisteredListeners ?? false;
      const stages = CACHE_STAGE_ORDER.map((stage) =>
        CACHE_DATASET_ITEMS.filter(
          (item) =>
            item.stage === stage &&
            (!onlyRegistered || this.hasActiveListener(item.event)),
        ),
      );
      const totalCount = stages.reduce((sum, items) => sum + items.length, 0);
      let loadedCount = 0;

      for (const stageItems of stages) {
        if (stageItems.length === 0) continue;

        await Promise.all(
          stageItems.map(async (item) => {
            try {
              await this.loadDataset(item, options);
              loadedCount += 1;
              options?.onItemLoaded?.(item, loadedCount);
            } catch (error) {
              options?.onItemError?.(item, error);
              throw error;
            }
          }),
        );
      }

      return { loadedCount, totalCount };
    };

    const previous = this.activeLoadChain;
    let release!: () => void;
    this.activeLoadChain = new Promise<void>((resolve) => {
      release = resolve;
    });

    await previous;
    try {
      return await run();
    } finally {
      release();
    }
  }

  private flushAppliedWaiters(event: AppEventName): void {
    const waiters = this.appliedWaiters.get(event);
    if (!waiters) return;
    this.appliedWaiters.delete(event);
    for (const resolve of waiters) {
      resolve();
    }
  }
}

export const cacheHydrationCoordinator = new CacheHydrationCoordinator();
