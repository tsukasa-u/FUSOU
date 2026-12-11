import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG_VALUES } from "../config_schema";
import {
  applyWizardPreset,
  buildWizardPatch,
  computeWizardDiff,
  countPresetDiffs,
  DEFAULT_FIXED_PROXY_PORT,
  findMatchingPreset,
  getWizardRestartKeys,
} from "./wizard_presets";

describe("wizard_presets", () => {
  it("applies recommended preset while preserving language, theme, and unmanaged keys", () => {
    const baseline = {
      ...DEFAULT_CONFIG_VALUES,
      "app.language.locale": "ja",
      "app.theme.theme": "dark",
      "app.discord.enable_discord_integration": true,
      "app.font.font_family": "Custom Font",
    };

    const next = applyWizardPreset(baseline, "recommended");
    expect(next["app.language.locale"]).toBe("ja");
    expect(next["app.theme.theme"]).toBe("dark");
    expect(next["app.auth.allow_auth"]).toBe(true);
    expect(next["app.database.allow_data_to_shared_cloud"]).toBe(true);
    expect(next["app.asset_sync.asset_upload_enable"]).toBe(true);
    expect(next["app.quest_tree_sender.enable"]).toBe(false);
    expect(next["app.ship_growth_sender.enable"]).toBe(true);
    expect(next["app.soku_speed_sender.enable"]).toBe(true);
    expect(next["app.remodel_sender.enable"]).toBe(false);
    expect(next["app.ui.fleets.show_condition_value"]).toBe(true);
    expect(next["proxy.network.proxy_server_port"]).toBe(0);
    // Unmanaged keys are untouched
    expect(next["app.discord.enable_discord_integration"]).toBe(true);
    expect(next["app.font.font_family"]).toBe("Custom Font");
  });

  it("applies local_only and viewer_only presets cleanly", () => {
    const localOnly = applyWizardPreset(DEFAULT_CONFIG_VALUES, "local_only");
    expect(localOnly["app.auth.allow_auth"]).toBe(false);
    expect(localOnly["app.database.allow_data_to_local"]).toBe(true);
    expect(localOnly["app.quest_tree_sender.allow_data_to_local"]).toBe(true);
    expect(localOnly["app.ui.fleets.show_condition_value"]).toBe(true);

    const viewerOnly = applyWizardPreset(DEFAULT_CONFIG_VALUES, "viewer_only");
    expect(viewerOnly["app.auth.allow_auth"]).toBe(false);
    expect(viewerOnly["app.database.allow_data_to_local"]).toBe(false);
    expect(viewerOnly["app.ui.fleets.show_condition_value"]).toBe(false);
  });

  it("applies oss_companion preset with default fixed port or keeps existing fixed port", () => {
    const fromAuto = applyWizardPreset(DEFAULT_CONFIG_VALUES, "oss_companion");
    expect(fromAuto["proxy.network.proxy_server_port"]).toBe(
      DEFAULT_FIXED_PROXY_PORT,
    );

    const withExistingPort = {
      ...DEFAULT_CONFIG_VALUES,
      "proxy.network.proxy_server_port": 8080,
      "app.auth.allow_auth": true,
    };
    const next = applyWizardPreset(withExistingPort, "oss_companion");
    expect(next["proxy.network.proxy_server_port"]).toBe(8080);
    expect(next["app.auth.allow_auth"]).toBe(true);
  });

  it("computes minimal diffs only for managed keys and detects restart requirements", () => {
    const baseline = { ...DEFAULT_CONFIG_VALUES };
    const draft = {
      ...baseline,
      "app.language.locale": "ja",
      "app.ui.fleets.show_condition_value": false,
      "app.discord.enable_discord_integration": true, // unmanaged -> ignored
    };

    const diff = computeWizardDiff(baseline, draft);
    expect(diff.map((d) => d.key)).toEqual([
      "app.language.locale",
      "app.ui.fleets.show_condition_value",
    ]);
    expect(getWizardRestartKeys(baseline, draft)).toEqual([]);

    const patch = buildWizardPatch(baseline, draft);
    expect(patch).toEqual({
      "app.language.locale": "ja",
      "app.ui.fleets.show_condition_value": false,
    });

    const withRestart = {
      ...draft,
      "proxy.network.proxy_server_port": 3128,
    };
    expect(getWizardRestartKeys(baseline, withRestart)).toEqual([
      "proxy.network.proxy_server_port",
    ]);
  });

  it("detects matching preset for existing configs", () => {
    const rec = applyWizardPreset(DEFAULT_CONFIG_VALUES, "recommended");
    expect(findMatchingPreset(rec)).toBe("recommended");
    expect(countPresetDiffs(rec, "recommended")).toBe(0);

    const fixed = {
      ...DEFAULT_CONFIG_VALUES,
      "proxy.network.proxy_server_port": 3128,
    };
    expect(findMatchingPreset(fixed)).toBe("oss_companion");
  });
});
