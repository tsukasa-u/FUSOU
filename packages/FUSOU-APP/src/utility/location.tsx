import { onCleanup } from "solid-js";
import { useNavigate, type Navigator } from "@solidjs/router";
import { safeTauriListen } from "./tauri";
import { APP_EVENTS } from "./app_events";

export function useOptionalNavigate(): Navigator | null {
  try {
    return useNavigate();
  } catch {
    return null;
  }
}

export function navigateTo(path: string, navigate?: Navigator | null): void {
  if (navigate) {
    navigate(path);
    return;
  }
  window.location.href = path;
}

export const location_route = () => {
  const navigate = useOptionalNavigate();
  const unlisten_launch = safeTauriListen(APP_EVENTS.SetMainPageLaunch, () => {
    navigateTo("/", navigate);
  });
  const unlisten_update = safeTauriListen(APP_EVENTS.SetMainPageUpdate, () => {
    navigateTo("/update", navigate);
  });

  onCleanup(() => {
    unlisten_launch();
    unlisten_update();
  });
};
