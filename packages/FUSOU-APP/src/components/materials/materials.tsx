import {
  useMaterials,
  useMstUseItemMetas,
  useMstUseItems,
  useSlotItems,
  useUseItems,
} from "../../utility/provider.tsx";

import { createMemo, For, Show } from "solid-js";
import { ComponentItemModal, EmptyValue } from "ui";
import "../../css/divider.css";
import {
  buildOwnedItemNumbers,
  buildUseItemNameMap,
} from "../../utility/item_shelves.ts";
import {
  createConfigDisclosure,
  useUiConfig,
} from "../../utility/ui_config.ts";
import { t } from "../../utility/i18n";
import {
  material_icon_name_by_number,
  material_icon_number_by_index,
} from "../ui/icons/material_data";

export function MaterialsComponent() {
  const uiConfig = useUiConfig();
  const [isOpen, onToggle] = createConfigDisclosure(
    () => uiConfig.fleet_tab.open_materials,
  );
  const [materials] = useMaterials();
  const [useItems] = useUseItems();
  const [slotItems] = useSlotItems();
  const [mstUseItems] = useMstUseItems();
  const [mstUseItemMetas] = useMstUseItemMetas();

  const materialEntries = createMemo(() => Object.values(materials.materials));
  const itemNames = createMemo(() =>
    buildUseItemNameMap(mstUseItems, mstUseItemMetas),
  );
  const ownedUseItemIds = createMemo(() =>
    buildOwnedItemNumbers(
      useItems,
      materials,
      typeof materials.furniture_coin === "number" ? [44] : [],
      slotItems,
    ),
  );

  const show_materials = () => {
    return materialEntries().some((value) => (value ?? 0) > 0);
  };

  return (
    <>
      <li>
        <details open={isOpen()} onToggle={onToggle}>
          <summary>{t("materials.title")}</summary>
          <ul class="pl-0">
            <Show
              when={show_materials()}
              fallback={
                <li class="text-xs py-2">{t("materials.empty")}</li>
              }
            >
              <li class="h-auto">
                <div class="flex flex-wrap items-center gap-x-0 gap-y-1.5 pl-2">
                  <For each={materialEntries()}>
                    {(material, index) => {
                      return (
                        <div class="flex flex-nowrap items-center shrink-0">
                          <div class="shrink-0 flex items-center h-6">
                            <ComponentItemModal
                              item_number={
                                material_icon_number_by_index[index()] ?? 0
                              }
                              name={
                                material_icon_name_by_number[
                                  material_icon_number_by_index[index()] ?? 0
                                ] ??
                                `Item #${material_icon_number_by_index[index()] ?? 0}`
                              }
                              description=""
                              itemNames={itemNames()}
                              ownedUseItemIds={ownedUseItemIds()}
                              count={material ?? undefined}
                              size="xs"
                            />
                          </div>
                          <div class="w-[46px] h-6 flex justify-end items-center text-[13px] leading-none tabular-nums">
                            <Show
                              when={material !== undefined && material !== null}
                              fallback={
                                <EmptyValue
                                  size="xs"
                                  align="right"
                                  widthClass="w-full"
                                />
                              }
                            >
                              {material}
                            </Show>
                          </div>
                          <Show when={index() < materialEntries().length - 1}>
                            <div class="w-px h-4 mx-1.5 bg-base-content/20 shrink-0" />
                          </Show>
                        </div>
                      );
                    }}
                  </For>
                </div>
              </li>
            </Show>
          </ul>
        </details>
      </li>
    </>
  );
}
