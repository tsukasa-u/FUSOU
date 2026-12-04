import {
  createEffect,
  onCleanup,
  createSignal,
  createMemo,
  For,
  onMount,
} from "solid-js";
import "../../css/divider.css";
import { isTauri, safeTauriListen } from "../../utility/tauri";
import { APP_EVENTS } from "../../utility/app_events";
import { invoke } from "@tauri-apps/api/core";
import { VList, type VListHandle } from "virtua/solid";

export type LogEntry = {
  datetime: string;
  level: string;
  target: string;
  message: string;
};

export type LogViewerProps = {
  initialLogs?: LogEntry[];
};

const MAX_UI_LOGS = 2000;
const LIVE_LOG_FLUSH_MS = 80;
const SCROLL_BOTTOM_MARGIN_PX = 8;
const NEAR_BOTTOM_THRESHOLD_PX = 200;

const PALETTE = [
  "bg-info/15 text-info",
  "bg-success/15 text-success",
  "bg-error/15 text-error",
  "bg-warning/15 text-warning",
  "bg-primary/15 text-primary",
  "bg-accent/15 text-accent",
] as const;

const WELL_KNOWN_TARGETS: Record<string, string> = {
  runtime: "bg-base-300 text-base-content/80",
  network: "bg-info/15 text-info",
  storage: "bg-success/15 text-success",
  api: "bg-primary/15 text-primary",
};

const LEVEL_BADGE_MAP: Record<string, string> = {
  TRACE: "bg-base-300 text-base-content/80",
  DEBUG: "bg-info/20 text-info",
  INFO: "bg-success/20 text-success",
  WARN: "bg-warning/20 text-warning",
  ERROR: "bg-error/20 text-error",
};

function targetBadgeClass(target: string): string {
  if (target in WELL_KNOWN_TARGETS) return WELL_KNOWN_TARGETS[target];
  let h = 0;
  for (let i = 0; i < target.length; i++) {
    h = (h * 31 + target.charCodeAt(i)) | 0;
  }
  return PALETTE[Math.abs(h) % PALETTE.length];
}

function levelBadgeClass(level: string): string {
  return LEVEL_BADGE_MAP[level] ?? "bg-base-300 text-base-content/80";
}

type MessageVisitor = {
  datetime?: string;
  level?: string;
  target?: string;
  metadata?: string;
  message?: string;
  method?: string;
  uri?: string;
  status?: string;
  content_type?: string;
};

function processMessagePayload(payload: MessageVisitor): string {
  let message = payload.message ?? "";
  if (payload.content_type) {
    message = message
      ? `${message} (${payload.content_type})`
      : `(${payload.content_type})`;
  }
  if (payload.method && payload.uri) {
    message = `[${payload.method}] ${payload.uri} ${message}`;
  } else if (payload.status && payload.uri) {
    message = `[${payload.status}] ${payload.uri} ${message}`;
  }
  return message;
}

function toLogEntry(payload: MessageVisitor): LogEntry {
  return {
    datetime: payload.datetime || "",
    level: payload.level || "",
    target: payload.target || "",
    message: processMessagePayload(payload),
  };
}

function sameLogEntry(a: LogEntry, b: LogEntry): boolean {
  return (
    a.datetime === b.datetime &&
    a.level === b.level &&
    a.target === b.target &&
    a.message === b.message
  );
}

function mergeSnapshotWithPending(
  snapshot: LogEntry[],
  pending: LogEntry[],
): LogEntry[] {
  if (pending.length === 0) return snapshot;
  const maxOverlap = Math.min(snapshot.length, pending.length);
  let overlap = 0;
  for (let len = maxOverlap; len > 0; len--) {
    let matches = true;
    const snapStart = snapshot.length - len;
    for (let i = 0; i < len; i++) {
      if (!sameLogEntry(snapshot[snapStart + i], pending[i])) {
        matches = false;
        break;
      }
    }
    if (matches) {
      overlap = len;
      break;
    }
  }
  const tail = overlap > 0 ? pending.slice(overlap) : pending;
  if (tail.length === 0) return snapshot;
  const combined = [...snapshot, ...tail];
  return combined.length > MAX_UI_LOGS
    ? combined.slice(-MAX_UI_LOGS)
    : combined;
}

export function LogViewerComponent(props: LogViewerProps = {}) {
  const [logs, setLogs] = createSignal<LogEntry[]>(
    props.initialLogs ? props.initialLogs.slice(-MAX_UI_LOGS) : [],
  );
  const [isLoading, setIsLoading] = createSignal(false);

  // UI state for search and filters
  const [search, setSearch] = createSignal("");
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  let copyTimer: ReturnType<typeof setTimeout> | undefined;
  let flushTimer: ReturnType<typeof setTimeout> | undefined;
  let autoScrollRafId: number | undefined;
  let checkScrollRafId: number | undefined;
  let pendingLogs: LogEntry[] = [];
  let isReloading = false;
  let disposed = false;

  const handleSearchInput = (value: string) => {
    if (searchTimer) clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      searchTimer = undefined;
      setSearch(value);
    }, 250);
  };

  const [levelFilter, setLevelFilter] = createSignal<string>("ALL");
  const [targetFilter, setTargetFilter] = createSignal<string>("ALL");
  const [showScrollButton, setShowScrollButton] = createSignal(false);
  const [copyStatus, setCopyStatus] = createSignal<string>("");

  let listContainer: HTMLDivElement | undefined;
  let searchInput: HTMLInputElement | undefined;
  let vlistHandle: VListHandle | undefined;
  let isNearBottom = true;

  const updateScrollButtonVisibility = () => {
    if (!vlistHandle) return;
    const remaining =
      vlistHandle.scrollSize -
      vlistHandle.viewportSize -
      vlistHandle.scrollOffset;
    isNearBottom = remaining < NEAR_BOTTOM_THRESHOLD_PX;
    setShowScrollButton(remaining > SCROLL_BOTTOM_MARGIN_PX);
  };

  const scheduleScrollCheck = () => {
    if (checkScrollRafId !== undefined || typeof requestAnimationFrame === "undefined") {
      return;
    }
    checkScrollRafId = requestAnimationFrame(() => {
      checkScrollRafId = undefined;
      if (!disposed) {
        updateScrollButtonVisibility();
      }
    });
  };

  const flushPendingLogs = () => {
    flushTimer = undefined;
    if (disposed || isReloading || pendingLogs.length === 0) return;
    const batch = pendingLogs;
    pendingLogs = [];
    setLogs((prev) => {
      const total = prev.length + batch.length;
      if (total <= MAX_UI_LOGS) {
        return [...prev, ...batch];
      }
      const drop = total - MAX_UI_LOGS;
      if (drop >= prev.length) {
        return batch.slice(-MAX_UI_LOGS);
      }
      return [...prev.slice(drop), ...batch];
    });
  };

  const enqueueLogEntry = (payload: MessageVisitor) => {
    if (disposed) return;
    pendingLogs.push(toLogEntry(payload));
    if (pendingLogs.length > MAX_UI_LOGS) {
      pendingLogs = pendingLogs.slice(-MAX_UI_LOGS);
    }
    if (!isReloading && !flushTimer) {
      flushTimer = setTimeout(flushPendingLogs, LIVE_LOG_FLUSH_MS);
    }
  };

  // Reload all logs in a single state replacement (avoids O(N^2) per-entry updates)
  const reloadLogs = async () => {
    if (!isTauri() || isReloading) return;
    isReloading = true;
    setIsLoading(true);
    pendingLogs = [];
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = undefined;
    }
    try {
      const allLogs = await invoke<MessageVisitor[]>("get_all_logs");
      if (disposed) return;
      const bounded =
        allLogs.length > MAX_UI_LOGS
          ? allLogs.slice(-MAX_UI_LOGS)
          : allLogs;
      const inFlightPending = pendingLogs;
      pendingLogs = [];
      setLogs(mergeSnapshotWithPending(bounded.map(toLogEntry), inFlightPending));
    } catch (error) {
      console.error("Failed to reload logs:", error);
    } finally {
      isReloading = false;
      if (!disposed) {
        setIsLoading(false);
        if (pendingLogs.length > 0 && !flushTimer) {
          flushTimer = setTimeout(flushPendingLogs, LIVE_LOG_FLUSH_MS);
        }
        scheduleScrollCheck();
      }
    }
  };

  const uniqueTargets = createMemo(() => {
    const set = new Set<string>();
    for (const e of logs()) {
      if (e.target) set.add(e.target);
    }
    return Array.from(set);
  });

  const filteredLogs = createMemo(() => {
    const all = logs();
    const level = levelFilter();
    const target = targetFilter();
    const q = search().trim().toLowerCase();
    if (level === "ALL" && target === "ALL" && q === "") {
      return all;
    }
    return all.filter((entry) => {
      if (level !== "ALL" && entry.level !== level) return false;
      if (target !== "ALL" && entry.target !== target) return false;
      if (!q) return true;
      return (
        entry.message.toLowerCase().includes(q) ||
        entry.target.toLowerCase().includes(q) ||
        entry.datetime.toLowerCase().includes(q)
      );
    });
  });

  const clearFilters = () => {
    if (searchTimer) {
      clearTimeout(searchTimer);
      searchTimer = undefined;
    }
    if (searchInput) {
      searchInput.value = "";
    }
    setSearch("");
    setLevelFilter("ALL");
    setTargetFilter("ALL");
  };

  const scrollToBottom = () => {
    const list = filteredLogs();
    if (!vlistHandle || list.length === 0) return;
    isNearBottom = true;
    vlistHandle.scrollToIndex(list.length - 1, { align: "end", smooth: true });
    scheduleScrollCheck();
  };

  const copyLogsToClipboard = async () => {
    if (copyStatus() !== "") return;

    const text = filteredLogs()
      .map(
        (entry) =>
          `${entry.datetime} [${entry.level}] [${entry.target}] ${entry.message}`,
      )
      .join("\n");

    try {
      await navigator.clipboard.writeText(text);
      if (disposed) return;
      setCopyStatus("Copied");
      if (copyTimer) clearTimeout(copyTimer);
      copyTimer = setTimeout(() => {
        copyTimer = undefined;
        setCopyStatus("");
      }, 1400);
    } catch (error) {
      if (disposed) return;
      setCopyStatus("Failed");
      if (copyTimer) clearTimeout(copyTimer);
      copyTimer = setTimeout(() => {
        copyTimer = undefined;
        setCopyStatus("");
      }, 2000);
      console.error("Failed to copy logs:", error);
    }
  };

  // Coalesced auto-scroll when filteredLogs grows and user is near the bottom
  createEffect(() => {
    const len = filteredLogs().length;
    if (len === 0 || !isNearBottom) {
      scheduleScrollCheck();
      return;
    }
    if (typeof requestAnimationFrame === "undefined") return;
    if (autoScrollRafId !== undefined) {
      cancelAnimationFrame(autoScrollRafId);
    }
    autoScrollRafId = requestAnimationFrame(() => {
      autoScrollRafId = undefined;
      if (disposed || !vlistHandle) return;
      const currentLen = filteredLogs().length;
      if (currentLen > 0 && isNearBottom) {
        vlistHandle.scrollToIndex(currentLen - 1, { align: "end" });
      }
      updateScrollButtonVisibility();
    });
  });

  onMount(() => {
    let resizeObserver: ResizeObserver | undefined;
    if (listContainer && typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(() => {
        scheduleScrollCheck();
      });
      resizeObserver.observe(listContainer);
    }

    const unlistenLogEvent = safeTauriListen<MessageVisitor>(
      APP_EVENTS.LogEvent,
      (event) => {
        enqueueLogEntry(event.payload);
      },
      () => {
        if (disposed) return;
        void invoke("set_log_stream_enabled", { enabled: true })
          .then(() => {
            if (disposed) {
              void invoke("set_log_stream_enabled", { enabled: false }).catch(
                () => {},
              );
              return;
            }
            void reloadLogs();
          })
          .catch(() => {
            if (!disposed) {
              void reloadLogs();
            }
          });
      },
    );

    if (!isTauri()) {
      scheduleScrollCheck();
    }

    onCleanup(() => {
      disposed = true;
      unlistenLogEvent();
      resizeObserver?.disconnect();
      if (searchTimer) clearTimeout(searchTimer);
      if (copyTimer) clearTimeout(copyTimer);
      if (flushTimer) clearTimeout(flushTimer);
      if (autoScrollRafId !== undefined) cancelAnimationFrame(autoScrollRafId);
      if (checkScrollRafId !== undefined) cancelAnimationFrame(checkScrollRafId);
      pendingLogs = [];
      if (isTauri()) {
        void invoke("set_log_stream_enabled", { enabled: false }).catch(
          () => {},
        );
      }
    });
  });

  return (
    <div class="h-full flex-1 min-h-0 w-full flex flex-col py-2 px-4">
      <div class="flex flex-wrap items-center gap-2 shrink-0">
        <div class="mx-2 py-1 text-sm shrink-0">Log Table</div>
        <input
          ref={(el) => {
            searchInput = el;
          }}
          class="input input-sm flex-1 min-w-[min(200px,100%)] max-w-md"
          placeholder="Search messages, target, datetime..."
          onInput={(e) =>
            handleSearchInput((e.target as HTMLInputElement).value)
          }
        />
        <select
          aria-label="Filter logs by level"
          class="select select-sm w-28 shrink-0"
          value={levelFilter()}
          onChange={(e) =>
            setLevelFilter((e.target as HTMLSelectElement).value)
          }
        >
          <option value="ALL">All levels</option>
          <option value="TRACE">TRACE</option>
          <option value="DEBUG">DEBUG</option>
          <option value="INFO">INFO</option>
          <option value="WARN">WARN</option>
          <option value="ERROR">ERROR</option>
        </select>
        <select
          aria-label="Filter logs by target"
          class="select select-sm w-auto min-w-32 max-w-52 shrink-0"
          value={targetFilter()}
          onChange={(e) =>
            setTargetFilter((e.target as HTMLSelectElement).value)
          }
        >
          <option value="ALL">All targets</option>
          <For each={uniqueTargets()}>
            {(t) => <option value={t}>{t}</option>}
          </For>
        </select>
        <button class="btn btn-ghost btn-sm shrink-0" onClick={clearFilters}>
          Clear
        </button>
        <button
          class="btn btn-ghost btn-sm shrink-0"
          onClick={reloadLogs}
          disabled={isLoading()}
        >
          {isLoading() ? "Loading..." : "Reload"}
        </button>
      </div>

      <div class="h-2 shrink-0" />
      <div class="relative flex-1 min-h-0">
        <div
          ref={(el) => {
            listContainer = el as HTMLDivElement;
          }}
          class="absolute inset-0 rounded-box border-base-300 border flex flex-col overflow-hidden bg-base-100"
        >
          <div
            data-log-header
            class="px-1 py-1.5 bg-base-200/70 border-b border-base-300 text-[11px] font-semibold uppercase tracking-wider text-base-content/60 flex items-center gap-2 shrink-0 select-none"
          >
            <div class="px-2 shrink-0 w-44">Timestamp</div>
            <div class="px-2 shrink-0 w-16 text-center">Level</div>
            <div class="px-2 flex-1 min-w-0 truncate">Target / Message</div>
          </div>
          <div class="flex-1 min-h-0">
            <VList
              ref={(handle) => {
                vlistHandle = handle;
                scheduleScrollCheck();
              }}
              data={filteredLogs()}
              onScroll={updateScrollButtonVisibility}
              style={{
                height: "100%",
              }}
            >
              {(d) => (
                <div
                  data-log-entry
                  class="p-1 text-xs flex items-start gap-2 min-w-0 border-b border-base-200/60 hover:bg-base-200/40"
                >
                  <div
                    class="px-2 shrink-0 w-44 truncate text-[11px] font-mono tabular-nums text-base-content/70"
                    title={d.datetime}
                  >
                    {d.datetime}
                  </div>
                  <div class="px-2 shrink-0 w-16">
                    <span
                      class={`px-2 py-0.5 rounded-md text-[10px] font-medium whitespace-nowrap inline-block text-center w-full ${levelBadgeClass(d.level)}`}
                    >
                      {d.level}
                    </span>
                  </div>
                  <div class="px-2 flex-1 min-w-0 wrap-break-word">
                    <span
                      class={`px-2 py-0.5 rounded-md text-[10px] font-medium mr-2 whitespace-nowrap ${targetBadgeClass(d.target)}`}
                    >
                      {d.target}
                    </span>
                    <span class="break-all">{d.message}</span>
                  </div>
                </div>
              )}
            </VList>
          </div>
        </div>

        {/* Floating buttons */}
        <div class="absolute bottom-4 right-4 flex flex-col gap-2">
          {showScrollButton() && (
            <button
              class="btn btn-circle btn-primary shadow-lg"
              onClick={scrollToBottom}
              title="Scroll to bottom"
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                class="h-6 w-6"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
              >
                <path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  stroke-width="2"
                  d="M19 14l-7 7m0 0l-7-7m7 7V3"
                />
              </svg>
            </button>
          )}
          <button
            class="btn btn-circle shadow-lg btn-secondary"
            onClick={copyLogsToClipboard}
            title={
              copyStatus() === "Copied"
                ? "Copied"
                : copyStatus() === "Failed"
                  ? "Copy failed"
                  : "Copy logs to clipboard"
            }
            aria-live="polite"
          >
            {copyStatus() === "Copied" ? (
              <svg
                xmlns="http://www.w3.org/2000/svg"
                class="h-6 w-6"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                aria-hidden="true"
              >
                <path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  stroke-width="2"
                  d="M5 13l4 4L19 7"
                />
              </svg>
            ) : copyStatus() === "Failed" ? (
              <svg
                xmlns="http://www.w3.org/2000/svg"
                class="h-6 w-6"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
              >
                <path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  stroke-width="2"
                  d="M6 18L18 6M6 6l12 12"
                />
              </svg>
            ) : (
              <svg
                xmlns="http://www.w3.org/2000/svg"
                class="h-6 w-6"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
              >
                <path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  stroke-width="2"
                  d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"
                />
              </svg>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
