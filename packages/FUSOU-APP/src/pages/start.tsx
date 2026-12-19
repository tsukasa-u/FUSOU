import "../css/preview.css";
import "../css/divider.css";
import "../css/justify_self_center.css";
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onMount,
  Show,
} from "solid-js";
import { invoke } from "@tauri-apps/api/core";
import { AlertMessage } from "ui";

import {
  location_route,
  navigateTo,
  useOptionalNavigate,
} from "../utility/location";
import { isTauri } from "../utility/tauri";
import { t, type TranslationKey } from "../utility/i18n";
import { SettingsComponent } from "../components/settings/settings.tsx";
import { LogViewerComponent } from "../components/logger/log-viewer.tsx";
import { PolicyPanelComponent } from "../components/policy/policy_panel.tsx";
import IconRocket from "../icons/rocket.tsx";

type StartTabKey = "start" | "settings" | "logs" | "policy";
type ServerHealthStatus = -1 | 0 | 1;

export interface StartProps {
  previewHealth?: {
    proxy: ServerHealthStatus;
    pac: ServerHealthStatus;
  };
}

type StartTabDefinition = {
  key: StartTabKey;
  labelKey: TranslationKey;
};

const START_TAB_DEFINITIONS: StartTabDefinition[] = [
  { key: "start", labelKey: "tabs.start" },
  { key: "settings", labelKey: "tabs.settings" },
  { key: "logs", labelKey: "tabs.logs" },
  { key: "policy", labelKey: "tabs.policy" },
];

// Server list fallback defaults
const DEFAULT_SERVER_LIST: { [key: string]: string } = {
  横須賀鎮守府: "w01y.kancolle-server.com",
  新呉鎮守府: "w02k.kancolle-server.com",
  佐世保鎮守府: "w03s.kancolle-server.com",
  舞鶴鎮守府: "w04m.kancolle-server.com",
  大湊警備府: "w05o.kancolle-server.com",
  トラック泊地: "w06k.kancolle-server.com",
  リンガ泊地: "w07l.kancolle-server.com",
  ラバウル基地: "w08r.kancolle-server.com",
  ショートランド泊地: "w09s.kancolle-server.com",
  ブイン基地: "w10b.kancolle-server.com",
  タウイタウイ泊地: "w11t.kancolle-server.com",
  パラオ泊地: "w12p.kancolle-server.com",
  ブルネイ泊地: "w13b.kancolle-server.com",
  単冠湾泊地: "w14h.kancolle-server.com",
  幌筵泊地: "w15p.kancolle-server.com",
  宿毛湾泊地: "w16s.kancolle-server.com",
  鹿屋基地: "w17k.kancolle-server.com",
  岩川基地: "w18i.kancolle-server.com",
  佐伯湾泊地: "w19s.kancolle-server.com",
  柱島泊地: "w20h.kancolle-server.com",
};

export function StartPage(props: StartProps = {}) {
  createEffect(location_route);
  const navigate = useOptionalNavigate();

  const [activeTab, setActiveTab] = createSignal<StartTabKey>("start");
  const isViewportLockedTab = () => activeTab() === "logs";

  const [isLaunching, setIsLaunching] = createSignal<boolean>(false);
  const [runProxyServer, setRunProxyServer] = createSignal<boolean>(true);
  const [openApp, setOpenApp] = createSignal<boolean>(true);
  const [openKancolle, setOpenKancolle] = createSignal<boolean>(true);
  const [server, setServer] = createSignal<number>(-1);
  const [configuredServerName, setConfiguredServerName] =
    createSignal<string>("");
  const autoListenLabel = () =>
    configuredServerName() !== ""
      ? configuredServerName()
      : t("start.auto_listen");

  const [pacServerHealth, setPacServerHealth] =
    createSignal<ServerHealthStatus>(-1);
  const [proxyServerHealth, setProxyServerHealth] =
    createSignal<ServerHealthStatus>(-1);

  function check_server_status() {
    setPacServerHealth(-1);
    setProxyServerHealth(-1);

    if (!isTauri()) {
      setProxyServerHealth(0);
      setPacServerHealth(0);
      return;
    }

    invoke<string>("check_proxy_server_health")
      .then(() => {
        setProxyServerHealth(1);
      })
      .catch(() => {
        setProxyServerHealth(0);
      });

    invoke<string>("check_pac_server_health")
      .then(() => {
        setPacServerHealth(1);
      })
      .catch(() => {
        setPacServerHealth(0);
      });
  }

  onMount(() => {
    if (props.previewHealth) {
      setProxyServerHealth(props.previewHealth.proxy);
      setPacServerHealth(props.previewHealth.pac);
    } else {
      check_server_status();
    }

    if (isTauri()) {
      invoke<string>("get_kc_server_name")
        .then((name) => {
          if (import.meta.env.DEV) console.log("name", name);
          setConfiguredServerName(name);
        })
        .catch(() => {
          setConfiguredServerName("");
        });
    }
  });

  const run_proxy_flag = createMemo(() => {
    if (proxyServerHealth() == -1 || pacServerHealth() == -1) return 0;
    if (proxyServerHealth() == 0 && pacServerHealth() == 0) return 1;
    if (proxyServerHealth() == 1 && pacServerHealth() == 1) return 0;
    return -1;
  });

  const run_app_flag = createMemo(() => {
    if (proxyServerHealth() == -1 || pacServerHealth() == -1) return 0;
    if (proxyServerHealth() == 0 && pacServerHealth() == 0 && !runProxyServer())
      return 0;
    return 1;
  });

  const isCheckingStatus = createMemo(
    () => proxyServerHealth() == -1 || pacServerHealth() == -1,
  );

  const isStateMismatch = createMemo(() => run_proxy_flag() === -1);

  const isProxyStackRunning = createMemo(
    () => proxyServerHealth() === 1 && pacServerHealth() === 1,
  );

  const mismatchDetail = createMemo(() => {
    if (proxyServerHealth() === 1 && pacServerHealth() === 0) {
      return t("start.mismatch_pac_stopped");
    }
    if (proxyServerHealth() === 0 && pacServerHealth() === 1) {
      return t("start.mismatch_proxy_stopped");
    }
    return t("start.mismatch_generic");
  });

  const isStartDisabled = createMemo(() => {
    return isLaunching() || isCheckingStatus() || isStateMismatch();
  });

  const handleStart = async (e: MouseEvent) => {
    e.preventDefault();
    if (isStartDisabled()) return;

    const options: Record<string, number> = {
      run_proxy_server: run_proxy_flag() === 1 ? Number(runProxyServer()) : 0,
      open_app: run_app_flag() === 1 ? Number(openApp()) : 0,
      open_kancolle: Number(openKancolle()),
      server: server(),
    };

    setIsLaunching(true);

    const shouldOpenApp = options["open_app"] !== 0;
    if (shouldOpenApp) {
      navigateTo("/app", navigate);
    }

    try {
      await invoke("launch_with_options", { options });
    } catch (err) {
      console.error("Failed to launch with options:", err);
      if (shouldOpenApp) {
        navigateTo("/start", navigate);
      }
      setIsLaunching(false);
    }
    if (!shouldOpenApp) {
      setIsLaunching(false);
    }
  };

  return (
    <div class={isViewportLockedTab() ? "h-full flex flex-col min-h-0" : ""}>
      <div class="sticky top-0 z-100 border-b border-base-300 bg-base-100 shrink-0">
        <div
          role="tablist"
          class="tabs tabs-border tabs-sm bg-base-100 flex-wrap"
        >
          <For each={START_TAB_DEFINITIONS}>
            {(tab) => (
              <button
                type="button"
                role="tab"
                class="tab"
                classList={{ "tab-active": activeTab() === tab.key }}
                aria-selected={activeTab() === tab.key}
                onClick={() => setActiveTab(tab.key)}
              >
                {t(tab.labelKey)}
              </button>
            )}
          </For>
        </div>
      </div>

      {/* Start Tab */}
      <Show when={activeTab() === "start"}>
        <div class="block">
          <div class="bg-base-100 min-h-full">
          <div class="max-w-4xl mx-auto px-6 py-6 space-y-6">
            <header class="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
              <div class="space-y-1">
                <h1 class="text-2xl font-bold tracking-tight">
                  {t("start.title")}
                </h1>
                <p class="text-sm text-base-content/65">
                  {t("start.subtitle")}
                </p>
              </div>
              <button
                type="button"
                class="btn btn-outline btn-sm shrink-0"
                onClick={() => {
                  window.dispatchEvent(new CustomEvent("fusou-open-setup-wizard"));
                }}
              >
                {t("start.wizard_button")}
              </button>
            </header>

            {/* Proxy Server */}
            <section class="space-y-2.5" id="run-proxy-server-section">
              <h2 class="text-xs font-semibold uppercase tracking-wider text-base-content/60">
                {t("start.proxy_section")}
              </h2>
              <div class="bg-base-100 rounded-box border border-base-300 divide-y divide-base-300">
                <div class="p-4 space-y-3">
                  <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div class="space-y-0.5 min-w-0">
                      <div class="flex flex-wrap items-center gap-1.5">
                        <h3 class="text-sm font-semibold">
                          {t("start.run_proxy_title")}
                        </h3>
                        <Show when={isProxyStackRunning()}>
                          <span class="badge badge-xs badge-success badge-outline">
                            {t("start.already_running")}
                          </span>
                        </Show>
                        <Show when={isStateMismatch()}>
                          <span class="badge badge-xs badge-error badge-outline">
                            {t("start.state_mismatch")}
                          </span>
                        </Show>
                      </div>
                      <p class="text-xs text-base-content/65">
                        {t("start.run_proxy_desc")}
                      </p>
                    </div>
                    <div class="flex items-center justify-end gap-3 shrink-0">
                      <label class="flex items-center gap-2 cursor-pointer text-xs">
                        <span class="text-base-content/75">
                          <Show when={runProxyServer()} fallback={t("common.off")}>
                            {t("common.on")}
                          </Show>
                        </span>
                        <input
                          type="checkbox"
                          class="toggle toggle-sm toggle-primary"
                          checked={runProxyServer()}
                          disabled={run_proxy_flag() <= 0}
                          onChange={(e) =>
                            setRunProxyServer(e.currentTarget.checked)
                          }
                        />
                      </label>
                    </div>
                  </div>

                  <Show when={isStateMismatch()}>
                    <div class="space-y-2">
                      <AlertMessage type="error" title={t("start.mismatch_title")}>
                        {mismatchDetail()}
                      </AlertMessage>
                      <div class="flex justify-end">
                        <button
                          type="button"
                          id="check-server-status-btn"
                          class="btn btn-ghost btn-xs"
                          disabled={isCheckingStatus()}
                          onClick={check_server_status}
                        >
                          <Show when={isCheckingStatus()}>
                            <span class="loading loading-spinner loading-xs" />
                          </Show>
                          {isCheckingStatus()
                            ? t("common.checking")
                            : t("start.recheck_status")}
                        </button>
                      </div>
                    </div>
                  </Show>
                </div>

                <div class="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div class="space-y-0.5 min-w-0">
                    <label
                      for="start-server-select"
                      class="text-sm font-semibold cursor-pointer"
                    >
                      {t("start.kc_server_title")}
                    </label>
                    <p class="text-xs text-base-content/65">
                      {t("start.kc_server_desc")}
                    </p>
                  </div>
                  <select
                    id="start-server-select"
                    class="select select-sm select-bordered w-full sm:w-64 shrink-0"
                    disabled={!runProxyServer()}
                    value={server() === -1 ? "0" : String(server())}
                    onChange={(e) => {
                      const idx = e.currentTarget.selectedIndex;
                      setServer(idx === 0 ? -1 : idx);
                    }}
                  >
                    <option value="0">{autoListenLabel()}</option>
                    <For each={Object.keys(DEFAULT_SERVER_LIST)}>
                      {(name, idx) => (
                        <option value={String(idx() + 1)}>{name}</option>
                      )}
                    </For>
                  </select>
                </div>
              </div>
            </section>

            {/* Application Windows */}
            <section class="space-y-2.5">
              <h2 class="text-xs font-semibold uppercase tracking-wider text-base-content/60">
                {t("start.windows_section")}
              </h2>
              <div class="bg-base-100 rounded-box border border-base-300 divide-y divide-base-300">
                <div class="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div class="space-y-0.5 min-w-0">
                    <h3 class="text-sm font-semibold">
                      {t("start.open_app_title")}
                    </h3>
                    <p class="text-xs text-base-content/65">
                      {t("start.open_app_desc")}
                    </p>
                  </div>
                  <label class="flex items-center justify-end gap-2 cursor-pointer text-xs shrink-0">
                    <span class="text-base-content/75">
                      <Show when={openApp() && runProxyServer()}>
                        {t("common.on")}
                      </Show>
                      <Show when={!openApp() && runProxyServer()}>
                        {t("common.off")}
                      </Show>
                      <Show when={!runProxyServer()}>
                        {t("common.disabled")}
                      </Show>
                    </span>
                    <input
                      type="checkbox"
                      class="toggle toggle-sm toggle-primary"
                      checked={openApp()}
                      disabled={run_app_flag() <= 0}
                      onChange={(e) => setOpenApp(e.currentTarget.checked)}
                    />
                  </label>
                </div>

                <div class="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div class="space-y-0.5 min-w-0">
                    <h3 class="text-sm font-semibold">
                      {t("start.open_kc_title")}
                    </h3>
                    <p class="text-xs text-base-content/65">
                      {t("start.open_kc_desc")}
                    </p>
                  </div>
                  <label class="flex items-center justify-end gap-2 cursor-pointer text-xs shrink-0">
                    <span class="text-base-content/75">
                      <Show when={openKancolle()} fallback={t("common.off")}>
                        {t("common.on")}
                      </Show>
                    </span>
                    <input
                      type="checkbox"
                      class="toggle toggle-sm toggle-primary"
                      checked={openKancolle()}
                      onChange={(e) => setOpenKancolle(e.currentTarget.checked)}
                    />
                  </label>
                </div>
              </div>
            </section>

            {/* Launch Action */}
            <section class="pt-2 space-y-3 text-center" id="start-button">
              <div class="space-y-1">
                <h2 class="text-sm font-semibold text-base-content">
                  {t("start.ready_title")}
                </h2>
                <p class="text-xs text-base-content/65">
                  {t("start.ready_desc")}
                </p>
              </div>
              <div class="flex justify-center">
                <button
                  type="button"
                  class="btn btn-primary enabled:border-primary-content w-full sm:w-5/8"
                  disabled={isStartDisabled()}
                  onClick={handleStart}
                >
                  <Show
                    when={isLaunching()}
                    fallback={
                      <>
                        <IconRocket
                          class="h-4 w-4 shrink-0"
                          aria-hidden="true"
                        />
                        <span>{t("start.launch_button")}</span>
                      </>
                    }
                  >
                    <span class="loading loading-spinner loading-sm" />
                    {t("start.launching")}
                  </Show>
                </button>
              </div>
            </section>
          </div>
        </div>
        </div>
      </Show>

      {/* Settings Tab (auth/runtime actions disabled before launch) */}
      <Show when={activeTab() === "settings"}>
        <div class="block">
          <div class="pt-0 pb-0 pl-0 bg-base-100">
            <SettingsComponent
              mode="start"
              isProxyRunning={isProxyStackRunning()}
            />
          </div>
        </div>
      </Show>

      {/* Logs Tab */}
      <Show when={activeTab() === "logs"}>
        <div class="flex-1 min-h-0 flex flex-col bg-base-100">
          <div class="pt-0 pb-0 pl-0 bg-base-100 flex-1 min-h-0 flex flex-col">
            <LogViewerComponent />
          </div>
        </div>
      </Show>

      {/* Policy Tab */}
      <Show when={activeTab() === "policy"}>
        <div class="block">
          <div class="pt-0 pb-0 pl-0 bg-base-100">
            <PolicyPanelComponent showBackLink={false} />
          </div>
        </div>
      </Show>
    </div>
  );
}

function Start() {
  return <StartPage />;
}

export default Start;
