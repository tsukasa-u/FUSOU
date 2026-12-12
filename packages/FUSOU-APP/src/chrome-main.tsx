/* @refresh reload */
import { render } from "solid-js/web";
import { createSignal, ErrorBoundary, onCleanup, onMount } from "solid-js";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { UnlistenFn } from "@tauri-apps/api/event";

import "./styles/chrome.css";
import { ChromePage } from "./pages/chrome.tsx";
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
} from "./utility/window_layout.ts";
import { isTauri } from "./utility/tauri.ts";

render(
  () => {
    const [isMaximized, setIsMaximized] = createSignal(false);

    onMount(() => {
      let disposed = false;
      let resizeTimer: number | null = null;
      let unlistenLayout: UnlistenFn | undefined;
      let unlistenResize: UnlistenFn | undefined;

      const rootEl = document.getElementById("root");
      if (rootEl) {
        rootEl.classList.add("is-chrome-surface");
      }

      const cachedTheme = localStorage.getItem(APP_THEME_STORAGE_KEY);
      if (cachedTheme === "light" || cachedTheme === "dark") {
        applyAppTheme(cachedTheme);
      }

      const cachedLocale = localStorage.getItem(APP_LOCALE_STORAGE_KEY);
      if (cachedLocale) {
        applyAppLocale(cachedLocale, { persistStorage: false });
      }

      const onStorage = (event: StorageEvent) => {
        if (
          event.key === APP_THEME_STORAGE_KEY &&
          (event.newValue === "light" || event.newValue === "dark")
        ) {
          applyAppTheme(event.newValue);
        } else if (event.key === APP_LOCALE_STORAGE_KEY) {
          applyAppLocale(event.newValue ?? "auto", { persistStorage: false });
        }
      };
      window.addEventListener("storage", onStorage);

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
    });

    return (
      <ErrorBoundary
        fallback={(error) => (
          <div class="h-8 bg-[#27272a] text-[#f1f5f9] flex items-center px-2.5 text-xs">
            FUSOU Chrome Error: {String(error)}
          </div>
        )}
      >
        <ChromePage isMaximized={isMaximized()} />
      </ErrorBoundary>
    );
  },
  document.getElementById("root") as HTMLElement,
);
