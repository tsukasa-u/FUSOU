/* @refresh reload */
import { render } from "solid-js/web";
import { Router, Route } from "@solidjs/router";
import type { UnlistenFn } from "@tauri-apps/api/event";

import "./global.css";
import {
  createEffect,
  createSignal,
  ErrorBoundary,
  lazy,
  onCleanup,
  onMount,
  Show,
  Suspense,
} from "solid-js";

import { APP_FONT_STORAGE_KEY, applyAppFont } from "./utility/google_font.ts";
import {
  APP_LOCALE_STORAGE_KEY,
  applyAppLocale,
} from "./utility/i18n/index.ts";
import {
  APP_THEME_STORAGE_KEY,
  applyAppTheme,
  normalizeAppTheme,
} from "./utility/theme.ts";
import {
  loadWindowLayoutState,
  subscribeWindowLayoutEvents,
  useWindowLayout,
} from "./utility/window_layout.ts";
import { isTauri } from "./utility/tauri.ts";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ErrorFallback } from "./utility/ErrorFallback.tsx";
import { CustomTitlebar } from "./components/ui/titlebar.tsx";
import { WindowResizeBorders } from "./components/ui/window_resize_borders.tsx";
import { SplitHandle } from "./components/ui/split_handle.tsx";
import { SetupWizardHost } from "./components/settings/wizard/SetupWizardHost.tsx";

const App = lazy(() => import("./pages/app.tsx"));
const Start = lazy(() => import("./pages/start.tsx"));
const NotFound = lazy(() => import("./pages/not_found.tsx"));
const Updater = lazy(() => import("./pages/update.tsx"));
const Policy = lazy(() => import("./pages/policy.tsx"));
const ChromePage = lazy(() => import("./pages/chrome.tsx"));
const Debug = import.meta.env.DEV
  ? lazy(() => import("./pages/debug.tsx"))
  : null;
const DesignSystem = import.meta.env.DEV
  ? lazy(() => import("./pages/design-system.tsx"))
  : null;

const isChromeSurface =
  new URLSearchParams(window.location.search).get("surface") === "chrome" ||
  window.location.pathname === "/chrome";

render(
  () => {
    const [isMaximized, setIsMaximized] = createSignal(false);
    const windowLayout = useWindowLayout();

    const isCombinedPanel = () =>
      !isChromeSurface && windowLayout.effective_mode === "combined";

    const showStandaloneTitlebar = () =>
      !isChromeSurface &&
      !isCombinedPanel() &&
      windowLayout.platform_capabilities.supports_custom_titlebar;

    createEffect(() => {
      const rootEl = document.getElementById("root");
      if (!rootEl) return;
      rootEl.classList.toggle("is-chrome-surface", isChromeSurface);
      rootEl.classList.toggle("is-docked-panel", isCombinedPanel());
      rootEl.classList.toggle(
        "dock-game-visible",
        isCombinedPanel() && windowLayout.game_visible,
      );
      rootEl.dataset.dockPosition = windowLayout.effective_dock_position;
    });

    onMount(() => {
      let disposed = false;
      let resizeTimer: number | null = null;
      let unlistenLayout: UnlistenFn | undefined;
      let unlistenResize: UnlistenFn | undefined;

      const rootEl = document.getElementById("root");

      const cachedTheme = localStorage.getItem(APP_THEME_STORAGE_KEY);
      if (cachedTheme === "light" || cachedTheme === "dark") {
        applyAppTheme(cachedTheme);
      }

      const cachedLocale = localStorage.getItem(APP_LOCALE_STORAGE_KEY);
      if (cachedLocale) {
        applyAppLocale(cachedLocale, { persistStorage: false });
      }

      // Sync theme, font, and locale changes across chrome and main webviews
      const onStorage = (event: StorageEvent) => {
        if (
          event.key === APP_THEME_STORAGE_KEY &&
          (event.newValue === "light" || event.newValue === "dark")
        ) {
          applyAppTheme(event.newValue);
        } else if (event.key === APP_FONT_STORAGE_KEY) {
          void applyAppFont(event.newValue ?? "").catch((error) => {
            console.warn("Error syncing app font:", error);
          });
        } else if (event.key === APP_LOCALE_STORAGE_KEY) {
          applyAppLocale(event.newValue ?? "auto", { persistStorage: false });
        }
      };
      window.addEventListener("storage", onStorage);

      const cachedFont = localStorage.getItem(APP_FONT_STORAGE_KEY);
      if (cachedFont) {
        void applyAppFont(cachedFont).catch((error) => {
          console.warn("Error applying cached app font:", error);
        });
      }

      onCleanup(() => {
        disposed = true;
        window.removeEventListener("storage", onStorage);
        if (resizeTimer !== null) {
          window.clearTimeout(resizeTimer);
          resizeTimer = null;
        }
        unlistenLayout?.();
        unlistenResize?.();
      });

      if (!isTauri()) {
        return;
      }

      const appWindow = getCurrentWindow();

      void loadWindowLayoutState();
      void subscribeWindowLayoutEvents().then((unlisten) => {
        if (disposed) {
          unlisten();
        } else {
          unlistenLayout = unlisten;
        }
      });

      const updateMaximizedState = async () => {
        try {
          const max = await appWindow.isMaximized();
          if (disposed) return;
          setIsMaximized(max);
          if (rootEl) {
            rootEl.classList.toggle("is-maximized", max);
          }
        } catch (e) {
          console.warn("Error checking window maximized state:", e);
        }
      };

      void updateMaximizedState();

      void appWindow
        .onResized(() => {
          if (disposed) return;
          if (resizeTimer !== null) {
            window.clearTimeout(resizeTimer);
          }
          resizeTimer = window.setTimeout(() => {
            resizeTimer = null;
            void updateMaximizedState();
          }, 80);
        })
        .then((unlisten) => {
          if (disposed) {
            unlisten();
          } else {
            unlistenResize = unlisten;
          }
        })
        .catch((e) => {
          console.warn("Failed to listen window resize:", e);
        });

      invoke<string>("get_app_locale", {})
        .then((locale) => {
          if (disposed || locale === "") return;
          applyAppLocale(locale, { persistStorage: true });
        })
        .catch((error) => {
          console.error("Error fetching app locale:", error);
        });

      invoke<string>("get_app_theme", {})
        .then((theme) => {
          if (disposed || theme === "" || cachedTheme) return;
          applyAppTheme(normalizeAppTheme(theme));
        })
        .catch((error) => {
          console.error("Error fetching app theme:", error);
        });

      invoke<string>("get_app_font", {})
        .then((font_family) => {
          if (disposed) return;
          void applyAppFont(font_family, { persistStorage: true }).catch(
            (error) => {
              console.warn("Error applying app font:", error);
            },
          );
        })
        .catch((error) => {
          console.error("Error fetching app font:", error);
        });
    });

    return (
      <ErrorBoundary
        fallback={(error, reset) => (
          <ErrorFallback error={error} reset={reset} />
        )}
      >
        <Show
          when={!isChromeSurface}
          fallback={
            <Suspense>
              <ChromePage isMaximized={isMaximized()} />
            </Suspense>
          }
        >
          <Router
            root={(props) => (
              <>
                <Show
                  when={
                    windowLayout.platform_capabilities.supports_custom_titlebar
                  }
                >
                  <WindowResizeBorders
                    isMaximized={isMaximized()}
                    edges={
                      isCombinedPanel() ? windowLayout.panel_edges : undefined
                    }
                  />
                </Show>
                <Show when={showStandaloneTitlebar()}>
                  <CustomTitlebar isMaximized={isMaximized()} />
                </Show>
                <Show when={isCombinedPanel() && windowLayout.game_visible}>
                  <SplitHandle
                    effectiveDockPosition={windowLayout.effective_dock_position}
                    isDragging={windowLayout.is_dragging_splitter}
                  />
                </Show>
                <div class="window-content-container">
                  <Suspense>{props.children}</Suspense>
                </div>
                <SetupWizardHost />
              </>
            )}
          >
            <Route path="/app" component={App} />
            <Route path="/" component={Start} />
            <Route path="/update" component={Updater} />
            <Route path="/policy" component={Policy} />
            {Debug && <Route path="/debug" component={Debug} />}
            {DesignSystem && (
              <Route path="/design-system" component={DesignSystem} />
            )}
            <Route path="*" component={NotFound} />
          </Router>
        </Show>
      </ErrorBoundary>
    );
  },
  document.getElementById("root") as HTMLElement,
);
