import { For, Show } from "solid-js";
import { t, type TranslationKey } from "../../utility/i18n";

type PolicyPanelProps = {
  showBackLink?: boolean;
};

const POLICY_ITEM_KEYS: readonly TranslationKey[] = [
  "policy.item_1",
  "policy.item_2",
  "policy.item_3",
  "policy.item_4",
  "policy.item_5",
];

export function PolicyPanelComponent(props: PolicyPanelProps) {
  return (
    <div class="bg-base-100 min-h-full">
      <div class="max-w-4xl mx-auto px-6 py-6 space-y-6">
        <Show when={props.showBackLink}>
          <div>
            <a href="/app" class="btn btn-ghost btn-sm gap-1.5">
              <svg
                xmlns="http://www.w3.org/2000/svg"
                class="h-4 w-4"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
              >
                <path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  stroke-width="2"
                  d="M15 19l-7-7 7-7"
                />
              </svg>
              {t("policy.back_to_app")}
            </a>
          </div>
        </Show>

        <header class="space-y-1">
          <h1 class="text-2xl font-bold tracking-tight">{t("policy.title")}</h1>
          <p class="text-sm text-base-content/65">{t("policy.subtitle")}</p>
        </header>

        {/* Design Principles */}
        <section class="space-y-2.5">
          <h2 class="text-xs font-semibold uppercase tracking-wider text-base-content/60">
            {t("policy.principles_heading")}
          </h2>
          <div class="bg-base-100 rounded-box border border-base-300 divide-y divide-base-300">
            <div class="p-4">
              <p class="text-sm text-base-content/75 leading-relaxed">
                {t("policy.intro")}
              </p>
            </div>

            <div class="p-4 space-y-2.5">
              <For each={POLICY_ITEM_KEYS}>
                {(itemKey) => (
                  <div class="flex items-start gap-3 p-3 bg-success/10 rounded-box border border-success/20">
                    <span class="text-success font-bold text-base mt-0.5 shrink-0">
                      ✓
                    </span>
                    <div class="min-w-0">
                      <p class="text-sm font-medium">{t(itemKey)}</p>
                    </div>
                  </div>
                )}
              </For>
            </div>
          </div>
        </section>

        {/* Contact */}
        <section class="space-y-2.5">
          <h2 class="text-xs font-semibold uppercase tracking-wider text-base-content/60">
            {t("policy.contact_heading")}
          </h2>
          <div class="bg-base-100 rounded-box border border-base-300 p-4 space-y-3">
            <p class="text-xs text-base-content/65 leading-relaxed">
              {t("policy.contact_desc")}
            </p>
            <div class="flex flex-wrap gap-2">
              <a
                href="https://github.com/tsukasa-u/FUSOU/issues/new"
                class="btn btn-secondary enabled:border-secondary-content btn-sm w-full sm:w-48"
                target="_blank"
                rel="noopener noreferrer"
              >
                GitHub Issues
              </a>
              <a
                href="https://wavebox.me/wave/byvjx7nrs7350t54/"
                class="btn btn-primary enabled:border-primary-content btn-sm w-full sm:w-48"
                target="_blank"
                rel="noopener noreferrer"
              >
                Wavebox
              </a>
            </div>
          </div>
        </section>

        {/* Copyright */}
        <section class="space-y-2.5">
          <h2 class="text-xs font-semibold uppercase tracking-wider text-base-content/60">
            {t("policy.copyright_heading")}
          </h2>
          <div class="bg-base-100 rounded-box border border-base-300 p-4">
            <p class="text-xs text-base-content/65 leading-relaxed">
              {t("policy.copyright_desc")}
            </p>
          </div>
        </section>
      </div>
    </div>
  );
}
