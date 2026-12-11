import { createSignal } from "solid-js";
import { en, type TranslationKey } from "./locales/en";
import { ja } from "./locales/ja";
import type {
  LocaleSetting,
  ResolvedLocale,
  TranslationParams,
} from "./types";

export type { LocaleSetting, ResolvedLocale, TranslationParams, TranslationKey };

export const APP_LOCALE_STORAGE_KEY = "fusou-app-locale";

const DICTIONARIES: Record<ResolvedLocale, Record<TranslationKey, string>> = {
  en,
  ja,
};

export function normalizeLocaleSetting(
  value: string | null | undefined,
): LocaleSetting {
  const trimmed = value?.trim().toLowerCase();
  if (trimmed === "ja" || trimmed === "en" || trimmed === "auto") {
    return trimmed;
  }
  return "auto";
}

export function detectBrowserLocale(): ResolvedLocale {
  if (typeof navigator !== "undefined") {
    const candidates = [
      ...(Array.isArray(navigator.languages) ? navigator.languages : []),
      navigator.language,
    ];
    for (const lang of candidates) {
      if (typeof lang === "string" && lang.trim().toLowerCase().startsWith("ja")) {
        return "ja";
      }
      if (typeof lang === "string" && lang.trim().length > 0) {
        return "en";
      }
    }
  }
  return "en";
}

export function resolveLocale(
  setting: LocaleSetting,
  fallbackBrowserLocale: ResolvedLocale = detectBrowserLocale(),
): ResolvedLocale {
  if (setting === "ja" || setting === "en") {
    return setting;
  }
  return fallbackBrowserLocale;
}

function readInitialLocaleSetting(): LocaleSetting {
  if (typeof localStorage !== "undefined") {
    try {
      const stored = localStorage.getItem(APP_LOCALE_STORAGE_KEY);
      if (stored) {
        return normalizeLocaleSetting(stored);
      }
    } catch {
      // Ignore storage access errors
    }
  }
  return "auto";
}

const initialSetting = readInitialLocaleSetting();
const initialResolved = resolveLocale(initialSetting);
const [localeSettingSignal, setLocaleSettingSignal] =
  createSignal<LocaleSetting>(initialSetting);
const [resolvedLocaleSignal, setResolvedLocaleSignal] =
  createSignal<ResolvedLocale>(initialResolved);

function syncDocumentLang(resolved: ResolvedLocale): void {
  if (typeof document !== "undefined") {
    document.documentElement.lang = resolved;
  }
}

syncDocumentLang(initialResolved);

export function getLocaleSetting(): LocaleSetting {
  return localeSettingSignal();
}

export function getResolvedLocale(): ResolvedLocale {
  return resolvedLocaleSignal();
}

export function applyAppLocale(
  setting: string | null | undefined,
  options: { persistStorage?: boolean } = { persistStorage: true },
): ResolvedLocale {
  const normalized = normalizeLocaleSetting(setting);
  const resolved = resolveLocale(normalized);
  setLocaleSettingSignal(normalized);
  setResolvedLocaleSignal(resolved);
  syncDocumentLang(resolved);
  if (options.persistStorage !== false && typeof localStorage !== "undefined") {
    try {
      localStorage.setItem(APP_LOCALE_STORAGE_KEY, normalized);
    } catch {
      // Ignore storage quota errors
    }
  }
  return resolved;
}

export function formatTranslation(
  template: string,
  params?: TranslationParams,
): string {
  if (!params) return template;
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (_, name: string) =>
    name in params ? String(params[name]) : `{${name}}`,
  );
}

export function translateForLocale(
  locale: ResolvedLocale,
  key: TranslationKey,
  params?: TranslationParams,
): string {
  const dict = DICTIONARIES[locale] ?? DICTIONARIES.en;
  const raw = dict[key] ?? DICTIONARIES.en[key] ?? key;
  return formatTranslation(raw, params);
}

/**
 * Reactive translation lookup. Calling `t(...)` inside JSX or Solid memos
 * tracks `resolvedLocaleSignal()` and updates automatically on language changes.
 */
export function t(key: TranslationKey, params?: TranslationParams): string {
  return translateForLocale(resolvedLocaleSignal(), key, params);
}

export function useI18n() {
  return {
    t,
    localeSetting: localeSettingSignal,
    locale: resolvedLocaleSignal,
    applyAppLocale,
  };
}
