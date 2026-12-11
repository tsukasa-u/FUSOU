import { invoke } from "@tauri-apps/api/core";
import { createSignal, onCleanup, onMount, Show, untrack } from "solid-js";
import { APP_EVENTS } from "../../../utility/app_events";
import { applyAppLocale } from "../../../utility/i18n";
import { isTauri, safeTauriListen } from "../../../utility/tauri";
import { applyAppTheme, normalizeAppTheme } from "../../../utility/theme";
import { applyUiConfigFromValues } from "../../../utility/ui_config";
import {
  cloneConfigValues,
  DEFAULT_CONFIG_VALUES,
  DEFAULT_RESTART_REQUIRED_KEYS,
  type AppConfigsResponse,
  type ConfigValuesMap,
  type SaveAppConfigsResponse,
} from "../config_schema";
import {
  SetupWizardModal,
  type SetupWizardTriggerReason,
} from "./SetupWizardModal";

interface SetupWizardStatusResponse {
  should_show: boolean;
  completed_version: number;
  current_version: number;
  trigger_reason: string;
  has_existing_config: boolean;
}

function toTriggerReason(raw: string): SetupWizardTriggerReason {
  if (
    raw === "first_install" ||
    raw === "wizard_introduced" ||
    raw === "major_update" ||
    raw === "completed"
  ) {
    return raw;
  }
  return "manual";
}

function getErrorMessage(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  return String(error);
}

export function SetupWizardHost() {
  const [open, setOpen] = createSignal(false);
  const [sessionId, setSessionId] = createSignal(0);
  const [triggerReason, setTriggerReason] =
    createSignal<SetupWizardTriggerReason>("manual");
  const [hasExistingConfig, setHasExistingConfig] = createSignal(true);
  const [initialValues, setInitialValues] = createSignal<ConfigValuesMap>(
    cloneConfigValues(DEFAULT_CONFIG_VALUES),
  );
  const [restartKeySet, setRestartKeySet] = createSignal<ReadonlySet<string>>(
    DEFAULT_RESTART_REQUIRED_KEYS,
  );
  const [saving, setSaving] = createSignal(false);
  const [saveError, setSaveError] = createSignal<string | null>(null);
  const [restarting, setRestarting] = createSignal(false);
  const [restartError, setRestartError] = createSignal<string | null>(null);
  const [pendingRestartKeys, setPendingRestartKeys] = createSignal<string[]>(
    [],
  );

  const loadConfigSnapshot = async () => {
    if (!isTauri()) {
      setInitialValues(cloneConfigValues(DEFAULT_CONFIG_VALUES));
      setRestartKeySet(DEFAULT_RESTART_REQUIRED_KEYS);
      return;
    }
    const res = await invoke<AppConfigsResponse>("get_app_configs");
    const merged: ConfigValuesMap = {
      ...cloneConfigValues(DEFAULT_CONFIG_VALUES),
      ...cloneConfigValues(res.defaults),
      ...cloneConfigValues(res.values),
    };
    setInitialValues(merged);
    setRestartKeySet(new Set(res.restart_required_keys));
  };

  const openWizard = async (
    reason: SetupWizardTriggerReason,
    existingConfig: boolean,
  ) => {
    if (untrack(open)) {
      restoreBaselinePreview();
    }
    try {
      await loadConfigSnapshot();
    } catch (err) {
      console.warn("Failed to load config snapshot for setup wizard:", err);
    }
    setTriggerReason(reason);
    setHasExistingConfig(existingConfig);
    setSaveError(null);
    setRestartError(null);
    setPendingRestartKeys([]);
    setSessionId((n) => n + 1);
    setOpen(true);
  };

  onMount(() => {
    let disposed = false;
    const onManualOpen = () => {
      void openWizard("manual", true);
    };
    window.addEventListener("fusou-open-setup-wizard", onManualOpen);

    const unlistenTray = safeTauriListen(APP_EVENTS.OpenSetupWizard, () => {
      void openWizard("manual", true);
    });

    if (isTauri()) {
      void invoke<SetupWizardStatusResponse>("get_setup_wizard_status")
        .then((status) => {
          if (disposed || untrack(open)) return;
          if (status.should_show) {
            void openWizard(
              toTriggerReason(status.trigger_reason),
              status.has_existing_config,
            );
          }
        })
        .catch((err) => {
          console.warn("Failed to fetch setup wizard status:", err);
        });
    }

    onCleanup(() => {
      disposed = true;
      window.removeEventListener("fusou-open-setup-wizard", onManualOpen);
      unlistenTray();
    });
  });

  const applyImmediateEffects = (values: ConfigValuesMap) => {
    const locale = values["app.language.locale"];
    if (typeof locale === "string") {
      applyAppLocale(locale, { persistStorage: true });
    }
    const theme = values["app.theme.theme"];
    if (typeof theme === "string") {
      applyAppTheme(normalizeAppTheme(theme));
    }
    applyUiConfigFromValues(values);
    window.dispatchEvent(new CustomEvent("fusou-configs-updated"));
  };

  const restoreBaselinePreview = () => {
    const base = initialValues();
    const locale = base["app.language.locale"];
    if (typeof locale === "string") {
      applyAppLocale(locale, { persistStorage: false });
    }
    const theme = base["app.theme.theme"];
    if (typeof theme === "string") {
      applyAppTheme(normalizeAppTheme(theme), { persistStorage: false });
    }
  };

  const handleSave = async (
    updates: ConfigValuesMap,
    markCompleted: boolean,
  ) => {
    setSaveError(null);
    setSaving(true);
    try {
      if (!isTauri()) {
        const nextValues = {
          ...cloneConfigValues(initialValues()),
          ...cloneConfigValues(updates),
        };
        applyImmediateEffects(nextValues);
        setOpen(false);
        return;
      }

      const res = await invoke<SaveAppConfigsResponse>(
        "complete_setup_wizard",
        {
          updates,
          mark_completed: markCompleted,
        },
      );
      const mergedValues = {
        ...cloneConfigValues(initialValues()),
        ...cloneConfigValues(res.values),
      };
      setInitialValues(mergedValues);
      applyImmediateEffects(mergedValues);

      if (res.restart_required && res.restart_required_keys.length > 0) {
        setPendingRestartKeys(res.restart_required_keys);
      } else {
        setOpen(false);
      }
    } catch (err) {
      setSaveError(getErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const handleSkip = async (markCompleted: boolean) => {
    restoreBaselinePreview();
    if (markCompleted && isTauri()) {
      setSaving(true);
      try {
        await invoke<SaveAppConfigsResponse>("complete_setup_wizard", {
          updates: {},
          mark_completed: true,
        });
      } catch (err) {
        console.warn("Failed to mark setup wizard completed on skip:", err);
      } finally {
        setSaving(false);
      }
    }
    setOpen(false);
  };

  const handleRestartNow = async () => {
    setRestartError(null);
    setRestarting(true);
    try {
      if (isTauri()) {
        await invoke("restart_app");
      } else {
        setOpen(false);
      }
    } catch (err) {
      setRestartError(getErrorMessage(err));
    } finally {
      setRestarting(false);
    }
  };

  return (
    <Show when={open() ? sessionId() : 0} keyed>
      {(_id) => (
        <SetupWizardModal
          open={open()}
          triggerReason={triggerReason()}
          hasExistingConfig={hasExistingConfig()}
          initialValues={initialValues()}
          restartRequiredKeys={restartKeySet()}
          saving={saving()}
          restarting={restarting()}
          saveError={saveError()}
          restartError={restartError()}
          completedPendingRestartKeys={pendingRestartKeys()}
          onSave={handleSave}
          onSkip={handleSkip}
          onRestartNow={handleRestartNow}
          onCloseAfterSave={() => setOpen(false)}
        />
      )}
    </Show>
  );
}
