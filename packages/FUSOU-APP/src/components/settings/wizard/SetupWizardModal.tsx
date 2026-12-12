import { createMemo, createSignal, For, Show } from "solid-js";
import { AlertMessage } from "ui";
import {
  applyAppLocale,
  getResolvedLocale,
  t,
  type LocaleSetting,
} from "../../../utility/i18n";
import { applyAppTheme, normalizeAppTheme } from "../../../utility/theme";
import {
  cloneConfigValues,
  DEFAULT_RESTART_REQUIRED_KEYS,
  getConfigKeyLabel,
  type ConfigValue,
  type ConfigValuesMap,
} from "../config_schema";
import { getLocalizedKeyLabelByLocale } from "../config_i18n";
import {
  applyWizardPreset,
  buildWizardPatch,
  CLOUD_SENDER_KEYS,
  computeWizardDiff,
  countPresetDiffs,
  DEFAULT_FIXED_PROXY_PORT,
  findMatchingPreset,
  LOCAL_JSONL_SENDER_KEYS,
  SETUP_WIZARD_PRESETS,
  type SetupWizardPresetId,
} from "./wizard_presets";

export type SetupWizardTriggerReason =
  | "first_install"
  | "wizard_introduced"
  | "major_update"
  | "completed"
  | "manual";

export interface SetupWizardModalProps {
  open: boolean;
  triggerReason: SetupWizardTriggerReason;
  hasExistingConfig: boolean;
  initialValues: ConfigValuesMap;
  restartRequiredKeys?: ReadonlySet<string>;
  saving?: boolean;
  restarting?: boolean;
  saveError?: string | null;
  restartError?: string | null;
  completedPendingRestartKeys?: readonly string[];
  onSave: (
    updates: ConfigValuesMap,
    markCompleted: boolean,
  ) => Promise<void> | void;
  onSkip: (markCompleted: boolean) => Promise<void> | void;
  onRestartNow: () => Promise<void> | void;
  onCloseAfterSave: () => void;
}

const STEP_KEYS = [
  "wizard.step.language",
  "wizard.step.mode",
  "wizard.step.data",
  "wizard.step.display",
  "wizard.step.proxy",
  "wizard.step.review",
] as const;

function formatConfigValueForDisplay(
  key: string,
  value: ConfigValue | undefined,
): string {
  if (typeof value === "boolean") {
    return value ? t("common.on") : t("common.off");
  }
  if (key === "app.language.locale") {
    if (value === "ja") return "日本語";
    if (value === "en") return "English";
    return t("wizard.lang.auto");
  }
  if (key === "app.theme.theme") {
    return value === "dark" ? t("wizard.theme.dark") : t("wizard.theme.light");
  }
  if (key === "app.kc_window.window_mode") {
    return value === "combined"
      ? t("wizard.display.window_combined")
      : t("wizard.display.window_separate");
  }
  if (
    key === "proxy.network.proxy_server_port" ||
    key === "proxy.pac.pac_server_port"
  ) {
    if (value === 0) return `${t("common.auto")} (0)`;
    return String(value ?? 0);
  }
  if (Array.isArray(value)) return value.join(", ");
  return value === undefined ? "—" : String(value);
}

export function SetupWizardModal(props: SetupWizardModalProps) {
  const [step, setStep] = createSignal(0);
  const [skippedCustomizeSteps, setSkippedCustomizeSteps] = createSignal(false);
  const [draft, setDraft] = createSignal<ConfigValuesMap>(
    cloneConfigValues(props.initialValues),
  );
  const [selectedPreset, setSelectedPreset] = createSignal<
    SetupWizardPresetId | "current"
  >(findMatchingPreset(props.initialValues) ?? "current");
  const initialProxyPort =
    typeof props.initialValues["proxy.network.proxy_server_port"] === "number" &&
    Number.isFinite(props.initialValues["proxy.network.proxy_server_port"])
      ? props.initialValues["proxy.network.proxy_server_port"]
      : 0;
  const initialPacPort =
    typeof props.initialValues["proxy.pac.pac_server_port"] === "number" &&
    Number.isFinite(props.initialValues["proxy.pac.pac_server_port"])
      ? props.initialValues["proxy.pac.pac_server_port"]
      : 0;
  const [fixedProxyMode, setFixedProxyMode] = createSignal(
    initialProxyPort > 0,
  );
  const [proxyPortInput, setProxyPortInput] = createSignal(
    String(initialProxyPort > 0 ? initialProxyPort : DEFAULT_FIXED_PROXY_PORT),
  );
  const [pacPortInput, setPacPortInput] = createSignal(String(initialPacPort));
  const [copiedProxy, setCopiedProxy] = createSignal(false);

  const baseline = () => props.initialValues;
  const restartSet = () =>
    props.restartRequiredKeys ?? DEFAULT_RESTART_REQUIRED_KEYS;

  const setDraftValue = (key: string, value: ConfigValue) => {
    setDraft((prev) => ({
      ...prev,
      [key]: Array.isArray(value) ? [...value] : value,
    }));
  };

  const handleLocaleSelect = (locale: LocaleSetting) => {
    setDraftValue("app.language.locale", locale);
    // Live preview in the wizard UI immediately
    applyAppLocale(locale, { persistStorage: false });
  };

  const handleThemeSelect = (theme: "light" | "dark") => {
    setDraftValue("app.theme.theme", theme);
    applyAppTheme(normalizeAppTheme(theme), { persistStorage: false });
  };

  const syncProxyInputsFromDraft = (next: ConfigValuesMap) => {
    const rawProxy = next["proxy.network.proxy_server_port"];
    const nextProxy =
      typeof rawProxy === "number" && Number.isFinite(rawProxy) ? rawProxy : 0;
    const rawPac = next["proxy.pac.pac_server_port"];
    const nextPac =
      typeof rawPac === "number" && Number.isFinite(rawPac) ? rawPac : 0;
    setFixedProxyMode(nextProxy > 0);
    setProxyPortInput(
      String(nextProxy > 0 ? nextProxy : DEFAULT_FIXED_PROXY_PORT),
    );
    setPacPortInput(String(nextPac));
  };

  const handlePresetSelect = (presetId: SetupWizardPresetId | "current") => {
    setSelectedPreset(presetId);
    // Always start from baseline while preserving Step 1 language/theme choices
    const baseWithStep1 = cloneConfigValues(baseline());
    const lang = draft()["app.language.locale"];
    const theme = draft()["app.theme.theme"];
    if (lang !== undefined) {
      baseWithStep1["app.language.locale"] = lang;
    }
    if (theme !== undefined) {
      baseWithStep1["app.theme.theme"] = theme;
    }
    const next =
      presetId === "current"
        ? baseWithStep1
        : applyWizardPreset(baseWithStep1, presetId);
    setDraft(next);
    syncProxyInputsFromDraft(next);
  };

  const allowAuth = () => Boolean(draft()["app.auth.allow_auth"]);
  const proxyPort = () => {
    const val = draft()["proxy.network.proxy_server_port"];
    return typeof val === "number" && Number.isFinite(val) ? val : 0;
  };
  const isFixedProxy = () => fixedProxyMode();

  const anyLocalJsonlEnabled = () =>
    LOCAL_JSONL_SENDER_KEYS.some((key) => Boolean(draft()[key]));

  const toggleAllLocalJsonl = (enabled: boolean) => {
    setDraft((prev) => {
      const next = { ...prev };
      for (const key of LOCAL_JSONL_SENDER_KEYS) {
        next[key] = enabled;
      }
      return next;
    });
  };

  const setAllCloudDatasets = (enabled: boolean) => {
    setDraft((prev) => {
      const next = { ...prev };
      next["app.database.allow_data_to_shared_cloud"] = enabled;
      next["app.asset_sync.asset_upload_enable"] = enabled;
      for (const key of CLOUD_SENDER_KEYS) {
        next[key] = enabled;
      }
      return next;
    });
  };

  const diffEntries = createMemo(() =>
    computeWizardDiff(baseline(), draft(), restartSet()),
  );
  const restartDiffCount = createMemo(
    () => diffEntries().filter((e) => e.requiresRestart).length,
  );

  const proxyPortError = createMemo(() => {
    if (!fixedProxyMode()) return null;
    const raw = proxyPortInput().trim();
    if (!/^\d+$/.test(raw)) return "1–65535";
    const p = Number(raw);
    if (!Number.isInteger(p) || p < 1 || p > 65535) {
      return "1–65535";
    }
    return null;
  });

  const pacPortError = createMemo(() => {
    if (!fixedProxyMode()) return null;
    const raw = pacPortInput().trim();
    if (!/^\d+$/.test(raw)) return "0–65535";
    const p = Number(raw);
    if (!Number.isInteger(p) || p < 0 || p > 65535) {
      return "0–65535";
    }
    return null;
  });

  const hasStep5Error = () => Boolean(proxyPortError() || pacPortError());

  const bannerKey = () => {
    switch (props.triggerReason) {
      case "first_install":
        return "wizard.banner.first_install" as const;
      case "wizard_introduced":
        return "wizard.banner.wizard_introduced" as const;
      case "major_update":
        return "wizard.banner.major_update" as const;
      default:
        return "wizard.banner.manual" as const;
    }
  };

  const copyUpstreamAddress = async () => {
    const addr = `127.0.0.1:${proxyPort()}`;
    try {
      await navigator.clipboard.writeText(addr);
      setCopiedProxy(true);
      setTimeout(() => setCopiedProxy(false), 1500);
    } catch {
      // Ignore clipboard permission failures
    }
  };

  const handleFinish = () => {
    if (hasStep5Error()) {
      setStep(4);
      return;
    }
    const patch = buildWizardPatch(baseline(), draft());
    void props.onSave(patch, true);
  };

  const isPostSaveRestartView = () =>
    (props.completedPendingRestartKeys?.length ?? 0) > 0;

  const getStepState = (
    idx: number,
  ): "done" | "active" | "skipped" | "pending" => {
    if (skippedCustomizeSteps() && step() === 5 && idx >= 2 && idx <= 4) {
      return "skipped";
    }
    if (idx < step()) return "done";
    if (idx === step()) return "active";
    return "pending";
  };

  const handleStepClick = (targetIdx: number) => {
    if (props.saving) return;
    if (hasStep5Error() && targetIdx > 4) return;
    if (targetIdx >= 2 && targetIdx <= 4) {
      setSkippedCustomizeSteps(false);
    } else if (targetIdx < 2) {
      setSkippedCustomizeSteps(false);
    }
    setStep(targetIdx);
  };

  return (
    <Show when={props.open}>
      <dialog
        class="modal modal-open z-[1000]"
        open
        aria-modal="true"
        aria-labelledby="setup-wizard-title"
        data-testid="setup-wizard-modal"
      >
        <div class="modal-box max-w-3xl w-[calc(100%-2rem)] h-[min(600px,calc(100vh-4.5rem))] flex flex-col p-0 overflow-hidden border border-base-300">
          {/* Header */}
          <div class="px-6 py-4 border-b border-base-300 bg-base-200/30 shrink-0 space-y-3">
            <div class="flex items-start justify-between gap-3">
              <div class="space-y-0.5">
                <h2
                  id="setup-wizard-title"
                  class="text-lg font-bold tracking-tight"
                >
                  {t("wizard.header_title")}
                </h2>
                <p class="text-xs text-base-content/65">
                  {t("wizard.header_subtitle")}
                </p>
              </div>
              <Show when={!isPostSaveRestartView()}>
                <button
                  type="button"
                  class="btn btn-ghost btn-xs"
                  disabled={props.saving}
                  onClick={() => void props.onSkip(false)}
                  title={t("wizard.review.later_btn")}
                >
                  ✕
                </button>
              </Show>
            </div>

            <Show when={!isPostSaveRestartView()}>
              <ul
                class="steps steps-horizontal fusou-wizard-steps w-full text-[11px]"
                data-testid="setup-wizard-stepper"
              >
                <For each={STEP_KEYS}>
                  {(stepKey, idx) => {
                    const state = () => getStepState(idx());
                    const isFilled = () => idx() <= step();
                    const isDisabled = () =>
                      props.saving || (hasStep5Error() && idx() > 4);
                    const dataContent = () =>
                      state() === "done"
                        ? "✓"
                        : state() === "skipped"
                          ? "–"
                          : undefined;

                    return (
                      <li
                        class={`step ${isFilled() ? "step-secondary" : ""} ${
                          state() === "active" ? "is-active" : ""
                        } ${state() === "skipped" ? "is-skipped" : ""} ${
                          isDisabled()
                            ? "is-disabled cursor-not-allowed"
                            : "cursor-pointer"
                        }`}
                        data-content={dataContent()}
                        aria-current={state() === "active" ? "step" : undefined}
                        onClick={() => handleStepClick(idx())}
                      >
                        <span
                          class={`truncate max-w-full px-1 transition-colors ${
                            state() === "active"
                              ? "text-base-content font-semibold"
                              : state() === "done"
                                ? "text-base-content/85 font-medium"
                                : state() === "skipped"
                                  ? "text-base-content/45 line-through"
                                  : "text-base-content/55"
                          }`}
                        >
                          {t(stepKey)}
                        </span>
                      </li>
                    );
                  }}
                </For>
              </ul>
            </Show>
          </div>

          {/* Body */}
          <div class="px-6 py-5 overflow-y-auto flex-1 space-y-5">
            <Show
              when={!isPostSaveRestartView()}
              fallback={
                <div class="space-y-4">
                  <AlertMessage type="success" title={t("wizard.done.title")}>
                    {t("wizard.done.restart_desc")}
                  </AlertMessage>

                  <div class="bg-base-200/40 rounded-lg border border-warning/35 p-3.5 space-y-2">
                    <div class="text-xs font-semibold text-base-content/70">
                      {t("restart.waiting_list", {
                        count: props.completedPendingRestartKeys?.length ?? 0,
                      })}
                    </div>
                    <ul class="flex flex-wrap gap-1.5">
                      <For each={props.completedPendingRestartKeys ?? []}>
                        {(key) => (
                          <li class="badge badge-sm badge-outline border-base-300 bg-base-100">
                            {getLocalizedKeyLabelByLocale(
                              key,
                              getConfigKeyLabel(key),
                              getResolvedLocale(),
                            )}
                          </li>
                        )}
                      </For>
                    </ul>
                  </div>

                  <p class="text-xs text-base-content/65">{t("restart.note")}</p>

                  <Show when={props.restartError}>
                    {(err) => (
                      <AlertMessage
                        type="error"
                        title={t("config.restart_failed_title")}
                      >
                        {err()}
                      </AlertMessage>
                    )}
                  </Show>
                </div>
              }
            >
              {/* Context Banner on Step 0 */}
              <Show when={step() === 0}>
                <AlertMessage type="info">{t(bannerKey())}</AlertMessage>
              </Show>

              {/* Step 1: Language & Theme */}
              <Show when={step() === 0}>
                <div class="space-y-4">
                  <div class="space-y-1">
                    <h3 class="text-base font-semibold">
                      {t("wizard.lang.title")}
                    </h3>
                    <p class="text-xs text-base-content/65">
                      {t("wizard.lang.desc")}
                    </p>
                  </div>

                  <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <For
                      each={[
                        {
                          value: "ja" as const,
                          titleKey: "wizard.lang.ja" as const,
                          descKey: "wizard.lang.ja_desc" as const,
                        },
                        {
                          value: "en" as const,
                          titleKey: "wizard.lang.en" as const,
                          descKey: "wizard.lang.en_desc" as const,
                        },
                        {
                          value: "auto" as const,
                          titleKey: "wizard.lang.auto" as const,
                          descKey: "wizard.lang.auto_desc" as const,
                        },
                      ]}
                    >
                      {(opt) => {
                        const active = () =>
                          String(draft()["app.language.locale"] ?? "auto") ===
                          opt.value;
                        return (
                          <button
                            type="button"
                            class={`text-left rounded-box border p-3.5 transition-colors space-y-1 ${
                              active()
                                ? "border-primary bg-primary/10"
                                : "border-base-300 bg-base-100 hover:bg-base-200/40"
                            }`}
                            onClick={() => handleLocaleSelect(opt.value)}
                          >
                            <div class="text-sm font-semibold">
                              {t(opt.titleKey)}
                            </div>
                            <p class="text-xs text-base-content/65 leading-relaxed">
                              {t(opt.descKey)}
                            </p>
                          </button>
                        );
                      }}
                    </For>
                  </div>

                  {/* Theme quick switch */}
                  <div class="pt-2 border-t border-base-300 flex items-center justify-between gap-3">
                    <span class="text-sm font-semibold">
                      {t("wizard.theme.title")}
                    </span>
                    <div class="join">
                      <button
                        type="button"
                        class={`btn btn-sm join-item ${
                          draft()["app.theme.theme"] !== "dark"
                            ? "btn-primary"
                            : "btn-outline"
                        }`}
                        onClick={() => handleThemeSelect("light")}
                      >
                        {t("wizard.theme.light")}
                      </button>
                      <button
                        type="button"
                        class={`btn btn-sm join-item ${
                          draft()["app.theme.theme"] === "dark"
                            ? "btn-primary"
                            : "btn-outline"
                        }`}
                        onClick={() => handleThemeSelect("dark")}
                      >
                        {t("wizard.theme.dark")}
                      </button>
                    </div>
                  </div>
                </div>
              </Show>

              {/* Step 2: Template / Mode Selection */}
              <Show when={step() === 1}>
                <div class="space-y-4">
                  <div class="space-y-1">
                    <h3 class="text-base font-semibold">
                      {t("wizard.mode.title")}
                    </h3>
                    <p class="text-xs text-base-content/65">
                      {t("wizard.mode.desc")}
                    </p>
                  </div>

                  <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <For each={SETUP_WIZARD_PRESETS}>
                      {(preset) => {
                        const active = () => selectedPreset() === preset.id;
                        const diffCount = createMemo(() =>
                          countPresetDiffs(baseline(), preset.id),
                        );
                        return (
                          <button
                            type="button"
                            class={`text-left rounded-box border p-3.5 transition-colors space-y-1.5 ${
                              active()
                                ? "border-primary bg-primary/10"
                                : "border-base-300 bg-base-100 hover:bg-base-200/40"
                            }`}
                            onClick={() => handlePresetSelect(preset.id)}
                          >
                            <div class="flex flex-wrap items-center gap-1.5">
                              <span class="text-sm font-semibold">
                                {t(preset.titleKey)}
                              </span>
                              <Show when={preset.recommended}>
                                <span class="badge badge-xs badge-primary">
                                  {t("common.recommended")}
                                </span>
                              </Show>
                            </div>
                            <p class="text-xs text-base-content/65 leading-relaxed">
                              {t(preset.descriptionKey)}
                            </p>
                            <div class="pt-1">
                              <span class="badge badge-xs badge-ghost">
                                {diffCount() === 0
                                  ? t("wizard.mode.no_changes_badge")
                                  : t("wizard.mode.changes_badge", {
                                      count: diffCount(),
                                    })}
                              </span>
                            </div>
                          </button>
                        );
                      }}
                    </For>
                  </div>

                  <Show when={props.hasExistingConfig}>
                    <button
                      type="button"
                      class={`w-full text-left rounded-box border p-3.5 transition-colors space-y-1 ${
                        selectedPreset() === "current"
                          ? "border-primary bg-primary/10"
                          : "border-base-300 bg-base-100 hover:bg-base-200/40"
                      }`}
                      onClick={() => handlePresetSelect("current")}
                    >
                      <div class="text-sm font-semibold">
                        {t("wizard.mode.keep_current_title")}
                      </div>
                      <p class="text-xs text-base-content/65">
                        {t("wizard.mode.keep_current_desc")}
                      </p>
                    </button>
                  </Show>
                </div>
              </Show>

              {/* Step 3: Data Consent & Storage */}
              <Show when={step() === 2}>
                <div class="space-y-4">
                  <div class="space-y-1">
                    <h3 class="text-base font-semibold">
                      {t("wizard.data.title")}
                    </h3>
                    <p class="text-xs text-base-content/65">
                      {t("wizard.data.desc")}
                    </p>
                  </div>

                  {/* Consent */}
                  <div class="rounded-box border border-base-300 p-4 space-y-3">
                    <div class="space-y-1">
                      <h4 class="text-sm font-semibold">
                        {t("wizard.data.consent_title")}
                      </h4>
                      <p class="text-xs text-base-content/65 leading-relaxed">
                        {t("wizard.data.consent_desc")}
                      </p>
                    </div>
                    <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <button
                        type="button"
                        class={`btn btn-sm justify-start ${
                          allowAuth() ? "btn-primary" : "btn-outline"
                        }`}
                        onClick={() =>
                          setDraftValue("app.auth.allow_auth", true)
                        }
                      >
                        {t("wizard.data.consent_yes")}
                      </button>
                      <button
                        type="button"
                        class={`btn btn-sm justify-start ${
                          !allowAuth() ? "btn-primary" : "btn-outline"
                        }`}
                        onClick={() =>
                          setDraftValue("app.auth.allow_auth", false)
                        }
                      >
                        {t("wizard.data.consent_no")}
                      </button>
                    </div>
                  </div>

                  {/* Cloud datasets */}
                  <div
                    class={`rounded-box border border-base-300 p-4 space-y-3 ${
                      !allowAuth() ? "opacity-55" : ""
                    }`}
                  >
                    <div class="flex items-center justify-between gap-2">
                      <h4 class="text-sm font-semibold">
                        {t("wizard.data.cloud_section")}
                      </h4>
                      <Show when={allowAuth()}>
                        <div class="flex items-center gap-1.5">
                          <button
                            type="button"
                            class="btn btn-ghost btn-xs"
                            onClick={() => setAllCloudDatasets(true)}
                          >
                            {t("wizard.data.cloud_select_all")}
                          </button>
                          <button
                            type="button"
                            class="btn btn-ghost btn-xs"
                            onClick={() => setAllCloudDatasets(false)}
                          >
                            {t("wizard.data.cloud_clear_all")}
                          </button>
                        </div>
                      </Show>
                    </div>

                    <Show when={!allowAuth()}>
                      <p class="text-xs text-base-content/65">
                        {t("wizard.data.cloud_disabled_note")}
                      </p>
                    </Show>

                    <div class="space-y-2.5">
                      <label class="flex items-start justify-between gap-3 cursor-pointer">
                        <div class="min-w-0">
                          <div class="text-sm font-medium">
                            {t("wizard.data.cloud_battle")}
                          </div>
                          <div class="text-xs text-base-content/60">
                            {t("wizard.data.cloud_battle_desc")}
                          </div>
                        </div>
                        <input
                          type="checkbox"
                          class="toggle toggle-sm toggle-primary shrink-0 mt-0.5"
                          disabled={!allowAuth()}
                          checked={Boolean(
                            draft()["app.database.allow_data_to_shared_cloud"],
                          )}
                          onChange={(e) =>
                            setDraftValue(
                              "app.database.allow_data_to_shared_cloud",
                              e.currentTarget.checked,
                            )
                          }
                        />
                      </label>

                      <label class="flex items-start justify-between gap-3 cursor-pointer">
                        <div class="min-w-0">
                          <div class="text-sm font-medium">
                            {t("wizard.data.cloud_assets")}
                          </div>
                          <div class="text-xs text-base-content/60">
                            {t("wizard.data.cloud_assets_desc")}
                          </div>
                        </div>
                        <input
                          type="checkbox"
                          class="toggle toggle-sm toggle-primary shrink-0 mt-0.5"
                          disabled={!allowAuth()}
                          checked={Boolean(
                            draft()["app.asset_sync.asset_upload_enable"],
                          )}
                          onChange={(e) =>
                            setDraftValue(
                              "app.asset_sync.asset_upload_enable",
                              e.currentTarget.checked,
                            )
                          }
                        />
                      </label>

                      <div class="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                        <For
                          each={
                            [
                              [
                                "app.quest_tree_sender.enable",
                                "wizard.data.cloud_quest",
                              ],
                              [
                                "app.ship_growth_sender.enable",
                                "wizard.data.cloud_ship_growth",
                              ],
                              [
                                "app.soku_speed_sender.enable",
                                "wizard.data.cloud_soku",
                              ],
                              [
                                "app.remodel_sender.enable",
                                "wizard.data.cloud_remodel",
                              ],
                            ] as const
                          }
                        >
                          {([key, labelKey]) => (
                            <label class="flex items-center justify-between gap-2 rounded-lg border border-base-300 px-3 py-2 cursor-pointer text-xs">
                              <span>{t(labelKey)}</span>
                              <input
                                type="checkbox"
                                class="toggle toggle-xs toggle-primary shrink-0"
                                disabled={!allowAuth()}
                                checked={Boolean(draft()[key])}
                                onChange={(e) =>
                                  setDraftValue(key, e.currentTarget.checked)
                                }
                              />
                            </label>
                          )}
                        </For>
                      </div>
                    </div>
                  </div>

                  {/* Local storage */}
                  <div class="rounded-box border border-base-300 p-4 space-y-3">
                    <h4 class="text-sm font-semibold">
                      {t("wizard.data.local_section")}
                    </h4>

                    <label class="flex items-start justify-between gap-3 cursor-pointer">
                      <div class="min-w-0">
                        <div class="text-sm font-medium">
                          {t("wizard.data.local_db")}
                        </div>
                        <div class="text-xs text-base-content/60">
                          {t("wizard.data.local_db_desc")}
                        </div>
                      </div>
                      <input
                        type="checkbox"
                        class="toggle toggle-sm toggle-primary shrink-0 mt-0.5"
                        checked={Boolean(
                          draft()["app.database.allow_data_to_local"],
                        )}
                        onChange={(e) =>
                          setDraftValue(
                            "app.database.allow_data_to_local",
                            e.currentTarget.checked,
                          )
                        }
                      />
                    </label>

                    <label class="flex items-start justify-between gap-3 cursor-pointer">
                      <div class="min-w-0">
                        <div class="text-sm font-medium">
                          {t("wizard.data.local_jsonl")}
                        </div>
                        <div class="text-xs text-base-content/60">
                          {t("wizard.data.local_jsonl_desc")}
                        </div>
                      </div>
                      <input
                        type="checkbox"
                        class="toggle toggle-sm toggle-primary shrink-0 mt-0.5"
                        checked={anyLocalJsonlEnabled()}
                        onChange={(e) =>
                          toggleAllLocalJsonl(e.currentTarget.checked)
                        }
                      />
                    </label>

                    <details class="text-xs">
                      <summary class="cursor-pointer text-base-content/65 hover:text-base-content">
                        {t("wizard.data.local_jsonl_details")}
                      </summary>
                      <div class="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-2">
                        <For
                          each={
                            [
                              [
                                "app.quest_tree_sender.allow_data_to_local",
                                "wizard.data.cloud_quest",
                              ],
                              [
                                "app.ship_growth_sender.allow_data_to_local",
                                "wizard.data.cloud_ship_growth",
                              ],
                              [
                                "app.soku_speed_sender.allow_data_to_local",
                                "wizard.data.cloud_soku",
                              ],
                              [
                                "app.remodel_sender.allow_data_to_local",
                                "wizard.data.cloud_remodel",
                              ],
                            ] as const
                          }
                        >
                          {([key, labelKey]) => (
                            <label class="flex items-center justify-between gap-2 rounded-lg border border-base-300 px-3 py-2 cursor-pointer">
                              <span>{t(labelKey)}</span>
                              <input
                                type="checkbox"
                                class="toggle toggle-xs toggle-primary shrink-0"
                                checked={Boolean(draft()[key])}
                                onChange={(e) =>
                                  setDraftValue(key, e.currentTarget.checked)
                                }
                              />
                            </label>
                          )}
                        </For>
                      </div>
                    </details>
                  </div>
                </div>
              </Show>

              {/* Step 4: Extended Info Display & Window Mode */}
              <Show when={step() === 3}>
                <div class="space-y-4">
                  <div class="space-y-1">
                    <h3 class="text-base font-semibold">
                      {t("wizard.display.title")}
                    </h3>
                    <p class="text-xs text-base-content/65">
                      {t("wizard.display.desc")}
                    </p>
                  </div>

                  {/* COND numeric value */}
                  <div class="rounded-box border border-base-300 p-4 space-y-3">
                    <div class="space-y-1">
                      <h4 class="text-sm font-semibold">
                        {t("wizard.display.cond_title")}
                      </h4>
                      <p class="text-xs text-base-content/65 leading-relaxed">
                        {t("wizard.display.cond_desc")}
                      </p>
                    </div>
                    <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <button
                        type="button"
                        class={`text-left rounded-box border p-3.5 transition-colors space-y-2 ${
                          Boolean(draft()["app.ui.fleets.show_condition_value"])
                            ? "border-primary bg-primary/10"
                            : "border-base-300 hover:bg-base-200/40"
                        }`}
                        onClick={() =>
                          setDraftValue(
                            "app.ui.fleets.show_condition_value",
                            true,
                          )
                        }
                      >
                        <div class="text-sm font-semibold">
                          {t("wizard.display.cond_on")}
                        </div>
                        <div class="flex items-center gap-2 text-xs">
                          <span class="badge badge-sm border-base-300 font-mono">
                            49
                          </span>
                          <span class="badge badge-sm border-base-300 font-mono text-success">
                            85
                          </span>
                        </div>
                      </button>

                      <button
                        type="button"
                        class={`text-left rounded-box border p-3.5 transition-colors space-y-2 ${
                          !draft()["app.ui.fleets.show_condition_value"]
                            ? "border-primary bg-primary/10"
                            : "border-base-300 hover:bg-base-200/40"
                        }`}
                        onClick={() =>
                          setDraftValue(
                            "app.ui.fleets.show_condition_value",
                            false,
                          )
                        }
                      >
                        <div class="text-sm font-semibold">
                          {t("wizard.display.cond_off")}
                        </div>
                        <div class="flex items-center gap-2 text-xs">
                          <span class="badge badge-sm border-base-300 font-mono">
                            --
                          </span>
                        </div>
                      </button>
                    </div>
                  </div>

                  {/* Window Mode */}
                  <div class="rounded-box border border-base-300 p-4 space-y-3">
                    <div class="space-y-1">
                      <h4 class="text-sm font-semibold">
                        {t("wizard.display.window_title")}
                      </h4>
                      <p class="text-xs text-base-content/65">
                        {t("wizard.display.window_desc")}
                      </p>
                    </div>
                    <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <button
                        type="button"
                        class={`text-left rounded-box border p-3.5 transition-colors space-y-1 ${
                          draft()["app.kc_window.window_mode"] !== "combined"
                            ? "border-primary bg-primary/10"
                            : "border-base-300 hover:bg-base-200/40"
                        }`}
                        onClick={() =>
                          setDraftValue("app.kc_window.window_mode", "separate")
                        }
                      >
                        <div class="text-sm font-semibold">
                          {t("wizard.display.window_separate")}
                        </div>
                        <p class="text-xs text-base-content/65">
                          {t("wizard.display.window_separate_desc")}
                        </p>
                      </button>

                      <button
                        type="button"
                        class={`text-left rounded-box border p-3.5 transition-colors space-y-1 ${
                          draft()["app.kc_window.window_mode"] === "combined"
                            ? "border-primary bg-primary/10"
                            : "border-base-300 hover:bg-base-200/40"
                        }`}
                        onClick={() =>
                          setDraftValue("app.kc_window.window_mode", "combined")
                        }
                      >
                        <div class="text-sm font-semibold">
                          {t("wizard.display.window_combined")}
                        </div>
                        <p class="text-xs text-base-content/65">
                          {t("wizard.display.window_combined_desc")}
                        </p>
                      </button>
                    </div>
                  </div>
                </div>
              </Show>

              {/* Step 5: External OSS Proxy Fixed Port */}
              <Show when={step() === 4}>
                <div class="space-y-4">
                  <div class="space-y-1">
                    <h3 class="text-base font-semibold">
                      {t("wizard.proxy.title")}
                    </h3>
                    <p class="text-xs text-base-content/65">
                      {t("wizard.proxy.desc")}
                    </p>
                  </div>

                  <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <button
                      type="button"
                      class={`text-left rounded-box border p-3.5 transition-colors space-y-1 ${
                        !isFixedProxy()
                          ? "border-primary bg-primary/10"
                          : "border-base-300 hover:bg-base-200/40"
                      }`}
                      onClick={() => {
                        setFixedProxyMode(false);
                        setDraftValue("proxy.network.proxy_server_port", 0);
                        setDraftValue("proxy.pac.pac_server_port", 0);
                        setPacPortInput("0");
                      }}
                    >
                      <div class="text-sm font-semibold">
                        {t("wizard.proxy.auto_title")}
                      </div>
                      <p class="text-xs text-base-content/65">
                        {t("wizard.proxy.auto_desc")}
                      </p>
                    </button>

                    <button
                      type="button"
                      class={`text-left rounded-box border p-3.5 transition-colors space-y-1 ${
                        isFixedProxy()
                          ? "border-primary bg-primary/10"
                          : "border-base-300 hover:bg-base-200/40"
                      }`}
                      onClick={() => {
                        if (!isFixedProxy()) {
                          const nextPort =
                            proxyPort() > 0
                              ? proxyPort()
                              : DEFAULT_FIXED_PROXY_PORT;
                          setFixedProxyMode(true);
                          setProxyPortInput(String(nextPort));
                          setDraftValue(
                            "proxy.network.proxy_server_port",
                            nextPort,
                          );
                        }
                      }}
                    >
                      <div class="text-sm font-semibold">
                        {t("wizard.proxy.fixed_title")}
                      </div>
                      <p class="text-xs text-base-content/65">
                        {t("wizard.proxy.fixed_desc")}
                      </p>
                    </button>
                  </div>

                  <Show when={isFixedProxy()}>
                    <div class="rounded-box border border-base-300 p-4 space-y-4">
                      <AlertMessage type="info">
                        {t("wizard.proxy.upstream_explanation")}
                      </AlertMessage>

                      <div class="space-y-1.5">
                        <label
                          for="wizard-proxy-port"
                          class="text-xs font-semibold block"
                        >
                          {t("wizard.proxy.port_label")}
                        </label>
                        <input
                          id="wizard-proxy-port"
                          type="number"
                          min={1}
                          max={65535}
                          step={1}
                          class={`input input-sm input-bordered w-44 font-mono tabular-nums ${
                            proxyPortError() ? "input-error" : ""
                          }`}
                          value={proxyPortInput()}
                          onInput={(e) => {
                            const raw = e.currentTarget.value;
                            setProxyPortInput(raw);
                            if (/^\d+$/.test(raw.trim())) {
                              const parsed = Number(raw.trim());
                              if (
                                Number.isInteger(parsed) &&
                                parsed >= 1 &&
                                parsed <= 65535
                              ) {
                                setDraftValue(
                                  "proxy.network.proxy_server_port",
                                  parsed,
                                );
                              }
                            }
                          }}
                        />
                        <Show when={proxyPortError()}>
                          {(err) => (
                            <p class="text-xs text-error font-mono">
                              {err()}
                            </p>
                          )}
                        </Show>
                      </div>

                      <div class="rounded-lg bg-base-200/40 border border-base-300 px-3.5 py-2.5 flex items-center justify-between gap-3">
                        <div class="min-w-0">
                          <div class="text-[11px] text-base-content/60">
                            {t("wizard.proxy.preview_label")}
                          </div>
                          <div class="font-mono text-sm font-semibold mt-0.5">
                            127.0.0.1:{proxyPort()}
                          </div>
                        </div>
                        <button
                          type="button"
                          class="btn btn-outline btn-xs shrink-0"
                          onClick={() => {
                            void copyUpstreamAddress();
                          }}
                        >
                          {copiedProxy() ? t("common.copied") : t("common.copy")}
                        </button>
                      </div>

                      <details class="text-xs">
                        <summary class="cursor-pointer text-base-content/65 hover:text-base-content">
                          {t("wizard.proxy.pac_advanced")}
                        </summary>
                        <div class="pt-3 space-y-1.5">
                          <label
                            for="wizard-pac-port"
                            class="font-semibold block"
                          >
                            {t("wizard.proxy.pac_port_label")}
                          </label>
                          <p class="text-base-content/60">
                            {t("wizard.proxy.pac_port_desc")}
                          </p>
                          <input
                            id="wizard-pac-port"
                            type="number"
                            min={0}
                            max={65535}
                            step={1}
                            class={`input input-sm input-bordered w-44 font-mono tabular-nums ${
                              pacPortError() ? "input-error" : ""
                            }`}
                            value={pacPortInput()}
                            onInput={(e) => {
                              const raw = e.currentTarget.value;
                              setPacPortInput(raw);
                              if (/^\d+$/.test(raw.trim())) {
                                const parsed = Number(raw.trim());
                                if (
                                  Number.isInteger(parsed) &&
                                  parsed >= 0 &&
                                  parsed <= 65535
                                ) {
                                  setDraftValue(
                                    "proxy.pac.pac_server_port",
                                    parsed,
                                  );
                                }
                              }
                            }}
                          />
                          <Show when={pacPortError()}>
                            {(err) => (
                              <p class="text-xs text-error font-mono">
                                {err()}
                              </p>
                            )}
                          </Show>
                        </div>
                      </details>
                    </div>
                  </Show>
                </div>
              </Show>

              {/* Step 6: Review & Apply */}
              <Show when={step() === 5}>
                <div class="space-y-4">
                  <div class="space-y-1">
                    <h3 class="text-base font-semibold">
                      {t("wizard.review.title")}
                    </h3>
                    <p class="text-xs text-base-content/65">
                      {t("wizard.review.desc")}
                    </p>
                  </div>

                  <Show when={restartDiffCount() > 0}>
                    <AlertMessage type="warning">
                      {t("wizard.review.restart_warning", {
                        count: restartDiffCount(),
                      })}
                    </AlertMessage>
                  </Show>

                  <Show
                    when={diffEntries().length > 0}
                    fallback={
                      <div class="rounded-box border border-base-300 bg-base-200/30 p-4 text-xs text-base-content/75">
                        {t("wizard.review.no_changes")}
                      </div>
                    }
                  >
                    <div class="overflow-x-auto rounded-box border border-base-300">
                      <table class="table table-xs">
                        <thead>
                          <tr>
                            <th>{t("settings.title")}</th>
                            <th>{t("wizard.review.before")}</th>
                            <th>{t("wizard.review.after")}</th>
                          </tr>
                        </thead>
                        <tbody>
                          <For each={diffEntries()}>
                            {(entry) => (
                              <tr>
                                <td>
                                  <div class="flex flex-wrap items-center gap-1.5">
                                    <span class="font-medium">
                                      {getLocalizedKeyLabelByLocale(
                                        entry.key,
                                        getConfigKeyLabel(entry.key),
                                        getResolvedLocale(),
                                      )}
                                    </span>
                                    <Show when={entry.requiresRestart}>
                                      <span class="badge badge-xs badge-outline border-warning/60 text-warning">
                                        {t("common.restart_required")}
                                      </span>
                                    </Show>
                                  </div>
                                </td>
                                <td class="text-base-content/60 font-mono">
                                  {formatConfigValueForDisplay(
                                    entry.key,
                                    entry.before,
                                  )}
                                </td>
                                <td class="font-semibold font-mono text-primary">
                                  {formatConfigValueForDisplay(
                                    entry.key,
                                    entry.after,
                                  )}
                                </td>
                              </tr>
                            )}
                          </For>
                        </tbody>
                      </table>
                    </div>
                  </Show>

                  <Show when={props.saveError}>
                    {(err) => (
                      <AlertMessage
                        type="error"
                        title={t("config.save_error_title")}
                      >
                        {err()}
                      </AlertMessage>
                    )}
                  </Show>
                </div>
              </Show>
            </Show>
          </div>

          {/* Footer */}
          <div class="px-6 py-3.5 border-t border-base-300 bg-base-200/30 shrink-0 flex flex-wrap items-center justify-between gap-2">
            <Show
              when={!isPostSaveRestartView()}
              fallback={
                <>
                  <button
                    type="button"
                    class="btn btn-outline btn-sm"
                    disabled={props.restarting}
                    onClick={props.onCloseAfterSave}
                  >
                    {t("wizard.done.restart_later")}
                  </button>
                  <button
                    type="button"
                    class="btn btn-primary enabled:border-primary-content btn-sm"
                    disabled={props.restarting}
                    onClick={() => void props.onRestartNow()}
                  >
                    <Show when={props.restarting}>
                      <span class="loading loading-spinner loading-xs" />
                    </Show>
                    {props.restarting ? t("common.restarting") : t("restart.now")}
                  </button>
                </>
              }
            >
              <div class="flex items-center gap-2">
                <Show when={step() > 0}>
                  <button
                    type="button"
                    class="btn btn-outline btn-sm"
                    disabled={props.saving}
                    onClick={() => {
                      if (step() === 5 && skippedCustomizeSteps()) {
                        setSkippedCustomizeSteps(false);
                        setStep(1);
                      } else {
                        setStep((s) => Math.max(0, s - 1));
                      }
                    }}
                  >
                    {t("common.back")}
                  </button>
                </Show>
                <Show when={step() === 0}>
                  <button
                    type="button"
                    class="btn btn-ghost btn-xs"
                    disabled={props.saving}
                    onClick={() => void props.onSkip(true)}
                  >
                    {t("wizard.review.skip_btn")}
                  </button>
                </Show>
              </div>

              <div class="flex items-center gap-2">
                <Show when={step() === 1}>
                  <button
                    type="button"
                    class="btn btn-outline btn-sm"
                    onClick={() => {
                      setSkippedCustomizeSteps(false);
                      setStep(2);
                    }}
                  >
                    {t("wizard.mode.customize_btn")}
                  </button>
                  <button
                    type="button"
                    class="btn btn-primary enabled:border-primary-content btn-sm"
                    disabled={props.saving || hasStep5Error()}
                    onClick={() => {
                      setSkippedCustomizeSteps(true);
                      setStep(5);
                    }}
                  >
                    {t("wizard.mode.apply_template_btn")}
                  </button>
                </Show>

                <Show when={step() !== 1 && step() < 5}>
                  <button
                    type="button"
                    class="btn btn-primary enabled:border-primary-content btn-sm"
                    disabled={props.saving || (step() === 4 && hasStep5Error())}
                    onClick={() => setStep((s) => Math.min(5, s + 1))}
                  >
                    {t("common.next")}
                  </button>
                </Show>

                <Show when={step() === 5}>
                  <button
                    type="button"
                    class="btn btn-primary enabled:border-primary-content btn-sm"
                    disabled={props.saving || hasStep5Error()}
                    onClick={handleFinish}
                  >
                    <Show when={props.saving}>
                      <span class="loading loading-spinner loading-xs" />
                    </Show>
                    {props.saving
                      ? t("common.saving")
                      : t("wizard.review.finish_btn")}
                  </button>
                </Show>
              </div>
            </Show>
          </div>
        </div>
      </dialog>
    </Show>
  );
}
