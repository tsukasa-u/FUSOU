/** @jsxImportSource solid-js */
import { Show, type JSX } from "solid-js";

export type DataCollectionNoticeVariant = "provisional" | "general";

export type DataCollectionNoticeProps = {
  variant?: DataCollectionNoticeVariant;
  title?: string;
  description?: string;
  detailHref?: string;
  detailLabel?: string;
  compact?: boolean;
  class?: string;
};

const DEFAULT_COPY: Record<
  DataCollectionNoticeVariant,
  { title: string; description: string }
> = {
  provisional: {
    title: "このデータは仮のデータです",
    description:
      "現在の期間の実測データがまだ十分に収集されていないため、仮の値を表示しています。FUSOU-APPを使ってデータ収集に協力してみませんか？実測データが集まり次第、自動的に置き換わります。",
  },
  general: {
    title: "データ収集に協力してみませんか？",
    description:
      "FUSOU-APP を導入すると、普段のプレイから戦闘記録・パラメータ推移・速力データなどを自動で収集・共有できます。",
  },
};

export function DataCollectionNotice(
  props: DataCollectionNoticeProps,
): JSX.Element {
  const variant = () => props.variant ?? "general";
  const copy = () => DEFAULT_COPY[variant()];
  const isProvisional = () => variant() === "provisional";

  return (
    <div
      role="status"
      class={`rounded-lg border flex flex-col gap-2 ${
        props.compact ? "px-3 py-2 text-xs" : "px-3.5 py-2.5 text-xs sm:text-sm"
      } ${
        isProvisional()
          ? "border-warning/40 bg-warning/10 text-base-content"
          : "border-info/35 bg-info/8 text-base-content"
      } ${props.class ?? ""}`}
    >
      <div class="flex items-start gap-2 min-w-0">
        <span
          class={`shrink-0 mt-0.5 inline-flex items-center justify-center w-4 h-4 rounded-full ${
            isProvisional()
              ? "text-warning"
              : "text-info"
          }`}
          aria-hidden="true"
        >
          <Show
            when={isProvisional()}
            fallback={
              <svg
                xmlns="http://www.w3.org/2000/svg"
                viewBox="0 0 20 20"
                fill="currentColor"
                class="w-4 h-4"
              >
                <path
                  fill-rule="evenodd"
                  d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a.75.75 0 000 1.5h.253a.25.25 0 01.244.304l-.459 2.066A1.75 1.75 0 0010.747 15H11a.75.75 0 000-1.5h-.253a.25.25 0 01-.244-.304l.459-2.066A1.75 1.75 0 009.253 9H9z"
                  clip-rule="evenodd"
                />
              </svg>
            }
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              viewBox="0 0 20 20"
              fill="currentColor"
              class="w-4 h-4"
            >
              <path
                fill-rule="evenodd"
                d="M8.485 2.495c.673-1.167 2.357-1.167 3.03 0l6.28 10.875c.673 1.167-.17 2.625-1.516 2.625H3.72c-1.347 0-2.189-1.458-1.515-2.625L8.485 2.495zM10 5a.75.75 0 01.75.75v3.5a.75.75 0 01-1.5 0v-3.5A.75.75 0 0110 5zm0 9a1 1 0 100-2 1 1 0 000 2z"
                clip-rule="evenodd"
              />
            </svg>
          </Show>
        </span>
        <div class="min-w-0 leading-relaxed">
          <span class="font-semibold mr-1.5">
            {props.title ?? copy().title}
          </span>
          <span class="text-base-content/75">
            {props.description ?? copy().description}
          </span>
        </div>
      </div>
      <div class="flex flex-wrap items-center gap-1.5 pl-6">
        <a
          href="/download"
          class={`btn btn-xs whitespace-nowrap ${
            isProvisional() ? "btn-warning btn-outline" : "btn-primary"
          }`}
        >
          FUSOU-APPを入手
        </a>
        <a
          href={props.detailHref ?? "/docs/guide/data_collection"}
          class="btn btn-ghost btn-xs whitespace-nowrap text-base-content/75"
        >
          {props.detailLabel ?? "詳細を見る"}
        </a>
        <a
          href="/docs/start/quick_start"
          class="btn btn-ghost btn-xs whitespace-nowrap text-base-content/75"
        >
          導入ガイド
        </a>
      </div>
    </div>
  );
}

export default DataCollectionNotice;
