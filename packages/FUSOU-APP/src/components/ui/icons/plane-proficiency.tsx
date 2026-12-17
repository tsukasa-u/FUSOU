import type { Component, JSX } from "solid-js";
import { For, Show } from "solid-js";

export interface IconPlaneProficiencyProps {
  level: number;
  size?: "full" | "none" | "xs" | "sm" | "md" | "lg" | "xl";
  class?: string;
  classList?: any;
}

const PROFICIENCY_SYMBOLS = [
  "",
  "|",
  "||",
  "|||",
  "\\",
  "\\\\",
  "\\\\\\",
  ">>",
] as const;

const PROFICIENCY_CHAR_OFFSETS: Record<number, string> = {
  2: "-0.22em",
  3: "-0.28em",
  5: "-0.24em",
  6: "-0.28em",
  7: "-0.18em",
};

const class_size = {
  xs: "h-6 w-5 text-xs",
  sm: "h-[27px] w-6 text-sm",
  md: "h-[30px] w-7 text-base",
  lg: "h-[35px] w-8 text-lg",
  xl: "h-11 w-10 text-xl",
  full: "h-full w-4 text-[10px]",
  none: "text-xs",
};

function getProficiencyColorClass(level: number): string {
  if (level <= 3) return "text-blue-500 font-bold";
  if (level <= 6) return "text-amber-500 font-bold";
  return "text-orange-500 font-extrabold";
}

function getCharStyle(level: number, index: number): JSX.CSSProperties | undefined {
  if (index === 0) return undefined;
  const offset = PROFICIENCY_CHAR_OFFSETS[level];
  return offset ? { "margin-left": offset } : undefined;
}

export const IconPlaneProficiency: Component<IconPlaneProficiencyProps> = (
  props,
) => {
  const size = () => props.size ?? "xs";
  const clampedLevel = () =>
    props.level >= 1 ? Math.min(7, Math.floor(props.level)) : 0;
  const symbol = () => PROFICIENCY_SYMBOLS[clampedLevel()] ?? "";
  const chars = () => Array.from(symbol());

  const containerClass = () =>
    [
      "inline-flex items-center justify-center shrink-0 select-none font-mono leading-none whitespace-nowrap",
      class_size[size()],
      getProficiencyColorClass(clampedLevel()),
      props.class,
    ]
      .filter(Boolean)
      .join(" ");

  return (
    <Show when={clampedLevel() > 0}>
      <span
        class={containerClass()}
        classList={props.classList}
        title={`熟練度 Lv.${clampedLevel()} (${symbol()})`}
        aria-label={`Proficiency level ${clampedLevel()}`}
      >
        <span class="inline-flex items-center justify-center">
          <For each={chars()}>
            {(ch, idx) => (
              <span
                class="inline-block"
                style={getCharStyle(clampedLevel(), idx())}
              >
                {ch}
              </span>
            )}
          </For>
        </span>
      </span>
    </Show>
  );
};
