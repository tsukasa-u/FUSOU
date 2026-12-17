/** @jsxImportSource solid-js */
import { For, Show, type JSX } from "solid-js";

const PROF_SYMBOLS: Record<number, string> = {
  1: "|",
  2: "||",
  3: "|||",
  4: "\\",
  5: "\\\\",
  6: "\\\\\\",
  7: ">>",
};

const PROF_CHAR_OFFSETS: Record<number, string> = {
  2: "-0.22em",
  3: "-0.28em",
  5: "-0.24em",
  6: "-0.28em",
  7: "-0.18em",
};

export interface AircraftProficiencyBadgeProps {
  alv: number | undefined | null;
  class?: string;
}

export function AircraftProficiencyBadge(props: AircraftProficiencyBadgeProps) {
  const alvNum = () => Number(props.alv || 0);
  const symbol = () => PROF_SYMBOLS[alvNum()] ?? ">>";

  const colorClass = () => {
    const a = alvNum();
    if (a <= 0) return "hidden";
    if (a <= 3) return "text-info font-bold";
    if (a <= 6) return "text-warning font-bold";
    return "text-accent font-bold";
  };

  const chars = () => Array.from(symbol());
  const getCharStyle = (index: number): JSX.CSSProperties | undefined => {
    if (index === 0) return undefined;
    const offset = PROF_CHAR_OFFSETS[alvNum()];
    return offset ? { "margin-left": offset } : undefined;
  };

  return (
    <Show when={alvNum() > 0}>
      <span
        class={`inline-flex items-center justify-center font-mono text-xs tabular-nums ${colorClass()} ${props.class ?? ""}`.trim()}
        title={`艦載機熟練度 ${alvNum()}`}
      >
        <For each={chars()}>
          {(ch, idx) => (
            <span class="inline-block" style={getCharStyle(idx())}>
              {ch}
            </span>
          )}
        </For>
      </span>
    </Show>
  );
}

export interface EquipLevelBadgeProps {
  level: number | undefined | null;
  class?: string;
}

export function EquipLevelBadge(props: EquipLevelBadgeProps) {
  const lv = () => Number(props.level || 0);
  const text = () => (lv() >= 10 ? "★max" : `★+${lv()}`);

  return (
    <Show when={lv() > 0}>
      <span
        class={`font-mono text-xs text-primary font-bold tabular-nums ${props.class ?? ""}`.trim()}
        title={`改修値 ${lv()}`}
      >
        {text()}
      </span>
    </Show>
  );
}
