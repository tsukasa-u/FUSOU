import type { TranslationKey } from "../../../utility/i18n";
import {
  areConfigValuesEqual,
  cloneConfigValues,
  DEFAULT_RESTART_REQUIRED_KEYS,
  getRestartRequiredKeys,
  type ConfigValue,
  type ConfigValuesMap,
} from "../config_schema";

export const DEFAULT_FIXED_PROXY_PORT = 3128;

export const LOCAL_JSONL_SENDER_KEYS = [
  "app.quest_tree_sender.allow_data_to_local",
  "app.ship_growth_sender.allow_data_to_local",
  "app.soku_speed_sender.allow_data_to_local",
  "app.remodel_sender.allow_data_to_local",
] as const;

export const CLOUD_SENDER_KEYS = [
  "app.quest_tree_sender.enable",
  "app.ship_growth_sender.enable",
  "app.soku_speed_sender.enable",
  "app.remodel_sender.enable",
] as const;

/**
 * Exact subset of config keys managed by the setup wizard.
 * Any config key outside this list is never modified by the wizard.
 */
export const WIZARD_MANAGED_KEYS = [
  "app.language.locale",
  "app.theme.theme",
  "app.auth.allow_auth",
  "app.database.allow_data_to_shared_cloud",
  "app.asset_sync.asset_upload_enable",
  "app.quest_tree_sender.enable",
  "app.ship_growth_sender.enable",
  "app.soku_speed_sender.enable",
  "app.remodel_sender.enable",
  "app.database.allow_data_to_local",
  "app.quest_tree_sender.allow_data_to_local",
  "app.ship_growth_sender.allow_data_to_local",
  "app.soku_speed_sender.allow_data_to_local",
  "app.remodel_sender.allow_data_to_local",
  "app.ui.fleets.show_condition_value",
  "app.kc_window.window_mode",
  "proxy.network.proxy_server_port",
  "proxy.pac.pac_server_port",
] as const;

export type WizardManagedKey = (typeof WIZARD_MANAGED_KEYS)[number];

export type SetupWizardPresetId =
  | "recommended"
  | "local_only"
  | "viewer_only"
  | "oss_companion";

export interface SetupWizardPreset {
  id: SetupWizardPresetId;
  titleKey: TranslationKey;
  descriptionKey: TranslationKey;
  recommended?: boolean;
  /**
   * Computes the target config values when applying this preset onto the
   * current draft (preserving language, theme, and unrelated keys).
   */
  apply: (currentDraft: ConfigValuesMap) => ConfigValuesMap;
}

export const SETUP_WIZARD_PRESETS: readonly SetupWizardPreset[] = [
  {
    id: "recommended",
    titleKey: "wizard.preset.recommended.title",
    descriptionKey: "wizard.preset.recommended.desc",
    recommended: true,
    apply: (current) => ({
      ...cloneConfigValues(current),
      "app.auth.allow_auth": true,
      "app.database.allow_data_to_shared_cloud": true,
      "app.asset_sync.asset_upload_enable": true,
      "app.quest_tree_sender.enable": false,
      "app.ship_growth_sender.enable": true,
      "app.soku_speed_sender.enable": true,
      "app.remodel_sender.enable": false,
      "app.database.allow_data_to_local": false,
      "app.quest_tree_sender.allow_data_to_local": false,
      "app.ship_growth_sender.allow_data_to_local": false,
      "app.soku_speed_sender.allow_data_to_local": false,
      "app.remodel_sender.allow_data_to_local": false,
      "app.ui.fleets.show_condition_value": true,
      "proxy.network.proxy_server_port": 0,
      "proxy.pac.pac_server_port": 0,
    }),
  },
  {
    id: "local_only",
    titleKey: "wizard.preset.local_only.title",
    descriptionKey: "wizard.preset.local_only.desc",
    apply: (current) => ({
      ...cloneConfigValues(current),
      "app.auth.allow_auth": false,
      "app.database.allow_data_to_shared_cloud": false,
      "app.asset_sync.asset_upload_enable": false,
      "app.quest_tree_sender.enable": false,
      "app.ship_growth_sender.enable": false,
      "app.soku_speed_sender.enable": false,
      "app.remodel_sender.enable": false,
      "app.database.allow_data_to_local": true,
      "app.quest_tree_sender.allow_data_to_local": true,
      "app.ship_growth_sender.allow_data_to_local": true,
      "app.soku_speed_sender.allow_data_to_local": true,
      "app.remodel_sender.allow_data_to_local": true,
      "app.ui.fleets.show_condition_value": true,
      "proxy.network.proxy_server_port": 0,
      "proxy.pac.pac_server_port": 0,
    }),
  },
  {
    id: "viewer_only",
    titleKey: "wizard.preset.viewer_only.title",
    descriptionKey: "wizard.preset.viewer_only.desc",
    apply: (current) => ({
      ...cloneConfigValues(current),
      "app.auth.allow_auth": false,
      "app.database.allow_data_to_shared_cloud": false,
      "app.asset_sync.asset_upload_enable": false,
      "app.quest_tree_sender.enable": false,
      "app.ship_growth_sender.enable": false,
      "app.soku_speed_sender.enable": false,
      "app.remodel_sender.enable": false,
      "app.database.allow_data_to_local": false,
      "app.quest_tree_sender.allow_data_to_local": false,
      "app.ship_growth_sender.allow_data_to_local": false,
      "app.soku_speed_sender.allow_data_to_local": false,
      "app.remodel_sender.allow_data_to_local": false,
      "app.ui.fleets.show_condition_value": false,
      "proxy.network.proxy_server_port": 0,
      "proxy.pac.pac_server_port": 0,
    }),
  },
  {
    id: "oss_companion",
    titleKey: "wizard.preset.oss_companion.title",
    descriptionKey: "wizard.preset.oss_companion.desc",
    apply: (current) => {
      const existingPort = current["proxy.network.proxy_server_port"];
      const fixedPort =
        typeof existingPort === "number" && existingPort > 0
          ? existingPort
          : DEFAULT_FIXED_PROXY_PORT;
      return {
        ...cloneConfigValues(current),
        "app.ui.fleets.show_condition_value": true,
        "proxy.network.proxy_server_port": fixedPort,
      };
    },
  },
];

export function applyWizardPreset(
  currentDraft: ConfigValuesMap,
  presetId: SetupWizardPresetId,
): ConfigValuesMap {
  const preset = SETUP_WIZARD_PRESETS.find((p) => p.id === presetId);
  if (!preset) return cloneConfigValues(currentDraft);
  return preset.apply(currentDraft);
}

export interface WizardDiffEntry {
  key: WizardManagedKey;
  before: ConfigValue | undefined;
  after: ConfigValue;
  requiresRestart: boolean;
}

export function computeWizardDiff(
  baseline: ConfigValuesMap,
  draft: ConfigValuesMap,
  restartKeySet: ReadonlySet<string> = DEFAULT_RESTART_REQUIRED_KEYS,
): WizardDiffEntry[] {
  const entries: WizardDiffEntry[] = [];
  for (const key of WIZARD_MANAGED_KEYS) {
    if (!(key in draft)) continue;
    if (!areConfigValuesEqual(baseline[key], draft[key])) {
      entries.push({
        key,
        before: baseline[key],
        after: draft[key],
        requiresRestart: restartKeySet.has(key),
      });
    }
  }
  return entries;
}

export function buildWizardPatch(
  baseline: ConfigValuesMap,
  draft: ConfigValuesMap,
): ConfigValuesMap {
  const patch: ConfigValuesMap = {};
  for (const entry of computeWizardDiff(baseline, draft)) {
    patch[entry.key] = Array.isArray(entry.after)
      ? [...entry.after]
      : entry.after;
  }
  return patch;
}

export function countPresetDiffs(
  baseline: ConfigValuesMap,
  presetId: SetupWizardPresetId,
): number {
  const next = applyWizardPreset(baseline, presetId);
  return computeWizardDiff(baseline, next).length;
}

export function findMatchingPreset(
  values: ConfigValuesMap,
): SetupWizardPresetId | null {
  for (const preset of SETUP_WIZARD_PRESETS) {
    if (preset.id === "oss_companion") {
      const port = values["proxy.network.proxy_server_port"];
      const showCond = values["app.ui.fleets.show_condition_value"];
      if (typeof port === "number" && port > 0 && showCond === true) {
        return "oss_companion";
      }
      continue;
    }
    if (countPresetDiffs(values, preset.id) === 0) {
      return preset.id;
    }
  }
  return null;
}

export function getWizardRestartKeys(
  baseline: ConfigValuesMap,
  draft: ConfigValuesMap,
  restartKeySet: ReadonlySet<string> = DEFAULT_RESTART_REQUIRED_KEYS,
): string[] {
  const changed = computeWizardDiff(baseline, draft, restartKeySet).map(
    (entry) => entry.key,
  );
  return getRestartRequiredKeys(changed, restartKeySet);
}
