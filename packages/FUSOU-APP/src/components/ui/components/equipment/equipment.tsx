import { Show } from "solid-js";
import type { Component } from "solid-js";

import type { SlotItem } from "@ipc-bindings/require_info";
import type { MstSlotItem } from "@ipc-bindings/get_data";

import { IconEquipment } from "../../icons/equipment";
import { IconPlaneProficiency } from "../../icons/plane-proficiency";
import { IconError } from "../../icons/error";

export interface ComponentEquipmentProps {
  mst_slot_item?: MstSlotItem;
  slot_item?: SlotItem;
  compact?: boolean;
  name_flag?: boolean;
  attr_onslot?: number;
  hide_onslot?: boolean;
  ex_flag?: boolean;
  size: "xs" | "sm" | "md" | "lg" | "xl";
  empty_flag?: boolean;
  class?: string;
  classList?: any;
}

const class_size = {
  xs: {
    onslot_text: "text-xs",
    name_text: "text-xs",
    name_h: "h-6",
    proficiency_onslot_h: "h-[10px]",
    proficiency_onslot_mt: "mt-0.5",
    proficiency_onslot_pl: "pl-1.5",
    badge_size: "size-4 text-[10px]",
  },
  sm: {
    onslot_text: "text-sm",
    name_text: "text-sm",
    name_h: "h-[27px]",
    proficiency_onslot_h: "h-[11.5px]",
    proficiency_onslot_mt: "mt-0.5",
    proficiency_onslot_pl: "pl-2",
    badge_size: "size-4 text-[10px]",
  },
  md: {
    onslot_text: "text-base",
    name_text: "text-base",
    name_h: "h-[30px]",
    proficiency_onslot_h: "h-[13px]",
    proficiency_onslot_mt: "mt-0.5",
    proficiency_onslot_pl: "pl-2.5",
    badge_size: "size-4 text-[11px]",
  },
  lg: {
    onslot_text: "text-lg",
    name_text: "text-lg",
    name_h: "h-[35px]",
    proficiency_onslot_h: "h-[15.5px]",
    proficiency_onslot_mt: "mt-0.5",
    proficiency_onslot_pl: "pl-3",
    badge_size: "size-[18px] text-[11px]",
  },
  xl: {
    onslot_text: "text-xl",
    name_text: "text-xl",
    name_h: "h-11",
    proficiency_onslot_h: "h-5",
    proficiency_onslot_mt: "mt-0.5",
    proficiency_onslot_pl: "pl-4",
    badge_size: "size-5 text-xs",
  },
};

export const ComponentEquipment: Component<ComponentEquipmentProps> = (
  props,
) => {
  const show_onslot = (mst_slot_item: MstSlotItem) => {
    const type = mst_slot_item.type[1];
    return (
      !props.hide_onslot &&
      (type == 5 ||
        type == 7 ||
        type == 16 ||
        type == 33 ||
        type == 36 ||
        type == 38 ||
        type == 39 ||
        type == 40 ||
        type == 43 ||
        type == 44)
    );
  };

  const proficiencyOnslotTemplete = () => {
    if (props.slot_item && props.mst_slot_item) {
      if (props.compact) {
        return null;
      } else if (props.empty_flag) {
        return <div class="w-4" />;
      } else {
        return (
          <>
            <div
              class={[
                "flex items-center justify-center w-4",
                class_size[props.size].proficiency_onslot_h,
              ].join(" ")}
            >
              <IconPlaneProficiency
                class={class_size[props.size].proficiency_onslot_h}
                size="full"
                level={props.slot_item.alv ?? 0}
              />
            </div>
            <div
              class={[
                "flex items-center justify-center w-4 cursor-inherit",
                class_size[props.size].proficiency_onslot_h,
                class_size[props.size].onslot_text,
              ].join(" ")}
            >
              {show_onslot(props.mst_slot_item) ? props.attr_onslot : ""}
            </div>
          </>
        );
      }
    } else {
      if (!props.compact) return <div class="w-4" />;
      else return null;
    }
  };

  const nameTemplete = () => {
    return props.mst_slot_item && props.name_flag && !props.empty_flag ? (
      <div
        class={[
          "pl-3 truncate content-center cursor-inherit",
          class_size[props.size].name_text,
          class_size[props.size].name_h,
        ].join(" ")}
        title={props.mst_slot_item.name || undefined}
      >
        {props.mst_slot_item.name ?? "Unknown"}
      </div>
    ) : null;
  };

  const levelTemplate = () => {
    return props.slot_item &&
      (props.slot_item.level ?? 0) > 0 &&
      !props.empty_flag ? (
      <div
        class={[
          "equip-level-indicator relative inline-flex items-center justify-center p-0 overflow-visible text-accent font-mono font-bold leading-none select-none",
          class_size[props.size].badge_size,
        ].join(" ")}
      >
        <svg
          viewBox="0 0 100 100"
          class="absolute inset-0 h-full w-full pointer-events-none"
          aria-hidden="true"
        >
          <path
            d="M 50 0 Q 65 35 100 50 Q 65 65 50 100 Q 35 65 0 50 Q 35 35 50 0 Z"
            fill="var(--equip-level-bg, var(--color-base-100))"
          />
        </svg>
        <span class="relative z-[1] leading-none">
          {props.slot_item.level === 10 ? "★" : props.slot_item.level}
        </span>
      </div>
    ) : null;
  };

  return (
    <Show
      when={(props.mst_slot_item && props.slot_item) || props.empty_flag}
      fallback={
        <div class="flex flex-nowrap w-full">
          <div class="outline-error outline-2 rounded bg-error-content">
            <IconError size={props.size} ratio={1} />
          </div>
          <Show when={!props.ex_flag}>
            <div
              class={[
                "flex-none",
                class_size[props.size].proficiency_onslot_pl,
                class_size[props.size].proficiency_onslot_mt,
              ].join(" ")}
            >
              {proficiencyOnslotTemplete()}
            </div>
            {nameTemplete()}
          </Show>
        </div>
      }
    >
      <div class="flex flex-nowrap items-center w-full">
        <div
          class="indicator shrink-0 leading-none"
          title={
            !props.empty_flag
              ? props.mst_slot_item?.name || undefined
              : undefined
          }
        >
          <Show
            when={
              props.slot_item &&
              (props.slot_item.level ?? 0) > 0 &&
              !props.empty_flag
            }
          >
            <span class="indicator-item flex items-center justify-center leading-none [--indicator-x:40%] [--indicator-y:-35%]">
              {levelTemplate()}
            </span>
          </Show>
          <IconEquipment
            category_number={props.mst_slot_item?.type[1] ?? 0}
            icon_number={props.mst_slot_item?.type[3] ?? 0}
            size={props.size}
            empty_flag={props.empty_flag}
          />
        </div>

        <Show when={!props.ex_flag}>
          <div
            class={[
              "flex-none",
              class_size[props.size].proficiency_onslot_pl,
              class_size[props.size].proficiency_onslot_mt,
            ].join(" ")}
          >
            {proficiencyOnslotTemplete()}
          </div>
          {nameTemplete()}
        </Show>
      </div>
    </Show>
  );
};
