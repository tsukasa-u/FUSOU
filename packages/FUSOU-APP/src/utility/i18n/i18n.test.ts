import { describe, expect, it } from "vitest";
import {
  applyAppLocale,
  getLocaleSetting,
  getResolvedLocale,
  normalizeLocaleSetting,
  resolveLocale,
  t,
  translateForLocale,
} from "./index";
import { en } from "./locales/en";
import { ja } from "./locales/ja";

describe("i18n", () => {
  it("has identical translation keys in en and ja dictionaries", () => {
    const enKeys = Object.keys(en).sort();
    const jaKeys = Object.keys(ja).sort();
    expect(jaKeys).toEqual(enKeys);
  });

  it("enforces DESIGN.md vocabulary rule (never uses forbidden term in ja)", () => {
    const forbidden = "\u8266\u5a18";
    for (const [key, value] of Object.entries(ja)) {
      expect(value, `ja[${key}] must not contain forbidden vocabulary`).not.toContain(
        forbidden,
      );
    }
  });

  it("normalizes and resolves locale settings", () => {
    expect(normalizeLocaleSetting("ja")).toBe("ja");
    expect(normalizeLocaleSetting("en")).toBe("en");
    expect(normalizeLocaleSetting("auto")).toBe("auto");
    expect(normalizeLocaleSetting("fr")).toBe("auto");
    expect(normalizeLocaleSetting(undefined)).toBe("auto");

    expect(resolveLocale("ja", "en")).toBe("ja");
    expect(resolveLocale("en", "ja")).toBe("en");
    expect(resolveLocale("auto", "ja")).toBe("ja");
    expect(resolveLocale("auto", "en")).toBe("en");
  });

  it("interpolates template parameters and updates reactively", () => {
    expect(
      translateForLocale("ja", "config.unsaved_other", { count: 4 }),
    ).toBe("4 件の未保存の変更");
    expect(
      translateForLocale("en", "config.unsaved_other", { count: 4 }),
    ).toBe("4 unsaved changes");

    applyAppLocale("ja", { persistStorage: false });
    expect(getLocaleSetting()).toBe("ja");
    expect(getResolvedLocale()).toBe("ja");
    expect(t("tabs.settings")).toBe("設定");

    applyAppLocale("en", { persistStorage: false });
    expect(getResolvedLocale()).toBe("en");
    expect(t("tabs.settings")).toBe("Settings");
  });
});
