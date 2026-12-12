import { useAirBasesPorts } from "../../utility/provider.tsx";

import type { JSX } from "solid-js";
import { createMemo, For, Show } from "solid-js";
import "../../css/divider.css";

import { ComponentEquipmentModal, IconCautionFill } from "ui";
import { get_data_set_equip } from "../../utility/get_data_set.tsx";
import {
  createConfigDisclosure,
  useUiConfig,
} from "../../utility/ui_config.ts";
import { getResolvedLocale, t } from "../../utility/i18n";

function AirBaseSquadronDetails(props: {
  summary: JSX.Element;
  children: JSX.Element;
}) {
  const uiConfig = useUiConfig();
  const [isOpen, onToggle] = createConfigDisclosure(
    () => uiConfig.fleet_tab.open_air_base_squadrons,
  );
  return (
    <details open={isOpen()} onToggle={onToggle}>
      {props.summary}
      {props.children}
    </details>
  );
}

export function AirBasesComponent() {
  const uiConfig = useUiConfig();
  const [isOpen, onToggle] = createConfigDisclosure(
    () => uiConfig.fleet_tab.open_air_bases,
  );
  const [air_bases] = useAirBasesPorts();

  const store_equip_data_set = createMemo(() => {
    const slot_id_list = Object.values(air_bases.bases)
      .map((base) => base?.plane_info)
      .flat()
      .map((palne) => palne?.slotid)
      .filter((id) => id)
      .map((id) => id!);
    return get_data_set_equip(slot_id_list);
  });

  const getBaseActionLabel = (actionKind?: number): string => {
    const isJa = getResolvedLocale() === "ja";
    switch (actionKind) {
      case 0:
        return isJa ? "待機" : "Standby";
      case 1:
        return isJa ? "出撃" : "Sortie";
      case 2:
        return isJa ? "防空" : "Defense";
      case 3:
        return isJa ? "退避" : "Evacuation";
      case 4:
        return isJa ? "休息" : "Rest";
      default:
        return isJa ? "不明" : "Unknown";
    }
  };

  return (
    <>
      <li>
        <details open={isOpen()} onToggle={onToggle}>
          <summary>{t("airbase.title")}</summary>
          <ul class="pl-0">
            <For
              each={Object.entries(air_bases.bases)}
              fallback={
                <div class="text-xs py-2">{t("airbase.loading")}</div>
              }
            >
              {([base_id, base]) => (
                <>
                  <li>
                    <AirBaseSquadronDetails
                      summary={
                        <summary class="flex">
                          {Number(base_id) >> 16}
                          {"-"}
                          {Number(base_id) & 0xffff}
                          <div class="divider divider-horizontal mr-0 ml-0 flex-none" />
                          <div class="truncate w-32">{base?.name}</div>
                          <div class="divider divider-horizontal mr-0 ml-0 flex-none" />
                          <div class="flex-none">R : {base?.distance}</div>
                          <div class="divider divider-horizontal mr-0 ml-0 flex-none" />
                          <div class="flex-none">
                            {getBaseActionLabel(base?.action_kind)}
                          </div>
                          <span class="flex-auto" />
                        </summary>
                      }
                    >
                      <ul class="pl-0">
                        <For
                          each={base?.plane_info.filter(
                            (plane) => plane.slotid != 0,
                          )}
                          fallback={
                            <li class="h-auto">
                              <div class="text-xs py-2">No Plane Data ...</div>
                            </li>
                          }
                        >
                          {(plane) => (
                            <>
                              <li class="h-auto">
                                <a class="justify-start gap-x-0 gap-y-1 flex flex-wrap">
                                  <div class="justify-start gap-0 flex ">
                                    <div
                                      class="pl-2 pr-0.5 flex-1 min-w-12 content-center"
                                      style={{
                                        "overflow-x": "clip",
                                        "overflow-clip-margin":
                                          "content-box 4px",
                                      }}
                                    >
                                      <div class="w-58">
                                        <ComponentEquipmentModal
                                          size="xs"
                                          attr_onslot={plane.count ?? 0}
                                          slot_item={
                                            store_equip_data_set()[plane.slotid]
                                              ?.slot_item
                                          }
                                          mst_slot_item={
                                            store_equip_data_set()[plane.slotid]
                                              ?.mst_slot_item
                                          }
                                          name_flag={true}
                                        />
                                      </div>
                                    </div>
                                    <div class="divider divider-horizontal mr-0 ml-0 flex-none" />
                                    <div class=" flex-none">
                                      <div class="flex justify-center w-8 indicator">
                                        <div class="indicator-item indicator-top indicator-end">
                                          <Show
                                            when={
                                              plane.cond === 2 ||
                                              plane.cond === 3
                                            }
                                          >
                                            <div class="h-4 w-4">
                                              <IconCautionFill
                                                level={
                                                  plane.cond === 3
                                                    ? "high"
                                                    : "middle"
                                                }
                                                size="full"
                                              />
                                            </div>
                                          </Show>
                                        </div>
                                        <div class="badge badge-md border-base-300 w-9 text-nowrap">
                                          --
                                        </div>
                                      </div>
                                    </div>
                                  </div>
                                </a>
                              </li>
                            </>
                          )}
                        </For>
                      </ul>
                    </AirBaseSquadronDetails>
                  </li>
                </>
              )}
            </For>
          </ul>
        </details>
      </li>
    </>
  );
}
