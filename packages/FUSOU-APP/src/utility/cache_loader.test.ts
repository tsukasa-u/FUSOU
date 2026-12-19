import { describe, expect, it } from "vitest";
import {
  CACHE_DATASET_ITEMS,
  CACHE_STAGE_ORDER,
  CacheHydrationCoordinator,
  type CacheDatasetItem,
  type CacheDatasetStage,
} from "./cache_loader";

describe("CacheHydrationCoordinator", () => {
  it("contains all 18 cached datasets in dependency stage order", () => {
    expect(CACHE_DATASET_ITEMS).toHaveLength(18);

    const cmds = CACHE_DATASET_ITEMS.map((item) => item.cmd);
    expect(cmds).toContain("get_mst_missions");
    expect(cmds).toContain("get_ships");
    expect(cmds).toContain("get_materials");
    expect(cmds).toContain("get_deck_ports");
    expect(cmds).toContain("get_air_bases_ports");

    const stageIndices = CACHE_DATASET_ITEMS.map((item) =>
      CACHE_STAGE_ORDER.indexOf(item.stage),
    );
    for (let i = 1; i < stageIndices.length; i += 1) {
      expect(stageIndices[i]).toBeGreaterThanOrEqual(stageIndices[i - 1]);
    }

    const mstMissions = CACHE_DATASET_ITEMS.find(
      (item) => item.cmd === "get_mst_missions",
    );
    expect(mstMissions?.stage).toBe("masters");
  });

  it("waits for all store updates in a stage before starting the next stage", async () => {
    const coordinator = new CacheHydrationCoordinator();
    const handles = new Map<
      string,
      ReturnType<CacheHydrationCoordinator["registerListener"]>
    >();

    for (const item of CACHE_DATASET_ITEMS) {
      const handle = coordinator.registerListener(item.event);
      handle.markReady();
      handles.set(item.cmd, handle);
    }

    const eventsLog: Array<{
      kind: "invoke" | "applied";
      cmd: string;
      stage: CacheDatasetStage;
    }> = [];
    const byCmd = new Map<string, CacheDatasetItem>(
      CACHE_DATASET_ITEMS.map((item) => [item.cmd, item]),
    );

    const result = await coordinator.loadAllDatasets({
      invokeFn: async (cmd) => {
        const item = byCmd.get(cmd)!;
        eventsLog.push({ kind: "invoke", cmd, stage: item.stage });
        // Simulate asynchronous Tauri event delivery + store application
        const delayMs = cmd === "get_mst_ships" ? 25 : 5;
        setTimeout(() => {
          eventsLog.push({ kind: "applied", cmd, stage: item.stage });
          handles.get(cmd)!.notifyApplied();
        }, delayMs);
      },
      eventTimeoutMs: 1000,
    });

    expect(result).toEqual({ loadedCount: 18, totalCount: 18 });

    // For every adjacent stage pair, the last "applied" of stage N must precede the first "invoke" of stage N+1.
    for (let i = 0; i < CACHE_STAGE_ORDER.length - 1; i += 1) {
      const currentStage = CACHE_STAGE_ORDER[i];
      const nextStage = CACHE_STAGE_ORDER[i + 1];

      const lastAppliedIdx = eventsLog.reduce(
        (acc, entry, idx) =>
          entry.kind === "applied" && entry.stage === currentStage ? idx : acc,
        -1,
      );
      const firstNextInvokeIdx = eventsLog.findIndex(
        (entry) => entry.kind === "invoke" && entry.stage === nextStage,
      );

      expect(lastAppliedIdx).toBeGreaterThan(-1);
      expect(firstNextInvokeIdx).toBeGreaterThan(lastAppliedIdx);
    }
  });

  it("skips waiting for unregistered listeners and respects onlyRegisteredListeners", async () => {
    const coordinator = new CacheHydrationCoordinator();
    const mstShips = CACHE_DATASET_ITEMS.find(
      (item) => item.cmd === "get_mst_ships",
    )!;
    const ships = CACHE_DATASET_ITEMS.find((item) => item.cmd === "get_ships")!;

    const h1 = coordinator.registerListener(mstShips.event);
    const h2 = coordinator.registerListener(ships.event);
    h1.markReady();
    h2.markReady();

    const invoked: string[] = [];
    const result = await coordinator.loadAllDatasets({
      onlyRegisteredListeners: true,
      invokeFn: async (cmd) => {
        invoked.push(cmd);
        queueMicrotask(() => {
          if (cmd === "get_mst_ships") h1.notifyApplied();
          if (cmd === "get_ships") h2.notifyApplied();
        });
      },
      eventTimeoutMs: 500,
    });

    expect(result).toEqual({ loadedCount: 2, totalCount: 2 });
    expect(invoked).toEqual(["get_mst_ships", "get_ships"]);

    // With onlyRegisteredListeners=false, unregistered commands resolve without waiting for timeout.
    const allInvoked: string[] = [];
    const startedAt = Date.now();
    const allResult = await coordinator.loadAllDatasets({
      onlyRegisteredListeners: false,
      invokeFn: async (cmd) => {
        allInvoked.push(cmd);
        queueMicrotask(() => {
          if (cmd === "get_mst_ships") h1.notifyApplied();
          if (cmd === "get_ships") h2.notifyApplied();
        });
      },
      eventTimeoutMs: 2000,
    });
    const elapsedMs = Date.now() - startedAt;

    expect(allResult).toEqual({ loadedCount: 18, totalCount: 18 });
    expect(allInvoked).toHaveLength(18);
    expect(elapsedMs).toBeLessThan(1000);
  });

  it("waits until registered listeners mark themselves ready", async () => {
    const coordinator = new CacheHydrationCoordinator();
    const item = CACHE_DATASET_ITEMS[0];
    const handle = coordinator.registerListener(item.event);

    let readyResolved = false;
    const waitPromise = coordinator
      .waitForRegisteredListenersReady(1000)
      .then(() => {
        readyResolved = true;
      });

    await Promise.resolve();
    expect(readyResolved).toBe(false);

    handle.markReady();
    await waitPromise;
    expect(readyResolved).toBe(true);
  });

  it("rejects and stops dependent stages when throwOnTimeout is true", async () => {
    const coordinator = new CacheHydrationCoordinator();
    const mstShips = CACHE_DATASET_ITEMS.find(
      (item) => item.cmd === "get_mst_ships",
    )!;
    const ships = CACHE_DATASET_ITEMS.find((item) => item.cmd === "get_ships")!;

    const h1 = coordinator.registerListener(mstShips.event);
    const h2 = coordinator.registerListener(ships.event);
    h1.markReady();
    h2.markReady();

    const invoked: string[] = [];
    const failedKeys: string[] = [];

    await expect(
      coordinator.loadAllDatasets({
        onlyRegisteredListeners: true,
        throwOnTimeout: true,
        eventTimeoutMs: 30,
        invokeFn: async (cmd) => {
          invoked.push(cmd);
          // Intentionally never call h1.notifyApplied() so Stage 1 times out.
        },
        onItemError: (item) => {
          failedKeys.push(item.dataKey);
        },
      }),
    ).rejects.toThrow(/Timed out waiting for cache event/);

    expect(invoked).toEqual(["get_mst_ships"]);
    expect(failedKeys).toEqual(["mst_ships"]);
  });

  it("serializes concurrent loadAllDatasets calls so stage ordering is preserved", async () => {
    const coordinator = new CacheHydrationCoordinator();
    const mstShips = CACHE_DATASET_ITEMS.find(
      (item) => item.cmd === "get_mst_ships",
    )!;
    const ships = CACHE_DATASET_ITEMS.find((item) => item.cmd === "get_ships")!;

    const h1 = coordinator.registerListener(mstShips.event);
    const h2 = coordinator.registerListener(ships.event);
    h1.markReady();
    h2.markReady();

    const trace: string[] = [];
    const makeInvoke = (runLabel: string) => async (cmd: string) => {
      trace.push(`${runLabel}:invoke:${cmd}`);
      setTimeout(() => {
        trace.push(`${runLabel}:applied:${cmd}`);
        if (cmd === "get_mst_ships") h1.notifyApplied();
        if (cmd === "get_ships") h2.notifyApplied();
      }, 15);
    };

    const [r1, r2] = await Promise.all([
      coordinator.loadAllDatasets({
        onlyRegisteredListeners: true,
        invokeFn: makeInvoke("run1"),
      }),
      coordinator.loadAllDatasets({
        onlyRegisteredListeners: true,
        invokeFn: makeInvoke("run2"),
      }),
    ]);

    expect(r1).toEqual({ loadedCount: 2, totalCount: 2 });
    expect(r2).toEqual({ loadedCount: 2, totalCount: 2 });

    const run1End = trace.lastIndexOf("run1:applied:get_ships");
    const run2Start = trace.indexOf("run2:invoke:get_mst_ships");
    expect(run1End).toBeGreaterThan(-1);
    expect(run2Start).toBeGreaterThan(run1End);
  });
});
