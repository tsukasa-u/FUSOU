import { useCells } from "../../utility/provider";
import type { JSX } from "solid-js";
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  Match,
  Show,
  Switch,
} from "solid-js";

import "../../css/divider.css";
import { EmptySlot, EmptyValue } from "ui";
import {
  implementsAirBaseAirAttack,
  implementsAirBaseAssult,
  implementsCarrierBaseAssault,
  implementsClosingRaigeki,
  implementsFriendlyForceAttack,
  implementsHougeki,
  implementsMidnightHougeki,
  implementsOpeningAirAttack,
  implementsOpeningRaigeki,
  implementsOpeningTaisen,
  implementsSupportAttack,
  implementsNightSupportAttack,
} from "@ipc-bindings/user_guard";
import type { Battle } from "@ipc-bindings/battle";
import { OpeningAntiSubmarineComponent } from "./battle/opening_anti_submarine";
import { OpeningTorpedoAttackComponent } from "./battle/opening_torpedo_attack";
import { ClosingTorpedoAttackComponent } from "./battle/closing_torpedo_attack";
import { ShellingComponent } from "./battle/shelling";
import { OpeningAirAttackComponent } from "./battle/opening_air_attack";
import { AirBaseAirAttackComponent } from "./battle/air_base_air_attack";
import { MidnightShellingComponent } from "./battle/midnight_battle";
import { SupportAttackComponent } from "./battle/support_attack";
import { NightSupportAttackComponent } from "./battle/night_support_attack";
import { FriendlyForceAttackComponent } from "./battle/friendly_force_attack";
import { AirBaseAssaultComponent } from "./battle/air_base_assault";
import { CarrierBaseAssaultComponent } from "./battle/carrier_base_assault";
import { BattleSummaryComponent } from "./battle/battle_summary";
import { BattlePreviewComponent } from "./battle/battle_preview";
import { DestructionBattleComponent } from "./cell_events/destruction_battle";
import { DestructionBattleSummaryComponent } from "./cell_events/destruction_battle_summary";
import { FormationComponent } from "./shared/formation.tsx";
import type { DeckShipIds } from "../../utility/battles";
import {
  get_deck_ship_id,
  get_store_data_set_deck_ship,
} from "../../utility/battles";
import type { DataSetParamShip, DataSetShip } from "../../utility/get_data_set";
import { get_data_set_param_ship } from "../../utility/get_data_set";
import { ConnectedCompactEquip } from "./connected_components";
import { BattleResultComponent } from "./battle/battle_result";
import {
  createConfigDisclosure,
  useUiConfig,
} from "../../utility/ui_config";
import { t } from "../../utility/i18n";

export function BattlesComponent() {
  const uiConfig = useUiConfig();
  const [isOpen, onToggle] = createConfigDisclosure(
    () => uiConfig.fleet_tab.open_battles,
  );
  const [cells] = useCells();

  const [cell_index_selected, set_cell_index_selected] =
    createSignal<number>(0);

  const deck_ship_id = createMemo<DeckShipIds>(() => get_deck_ship_id());

  const store_data_set_deck_ship = createMemo<DataSetShip>(() =>
    get_store_data_set_deck_ship(),
  );

  const battle_selected = createMemo<Battle | undefined>(() => {
    return cells.battles[cells.cell_index[cell_index_selected()]];
  });

  const previous_battle = createMemo<Battle | undefined>(() => {
    for (let i = cell_index_selected() - 1; i >= 0; i--) {
      const prev = cells.battles[cells.cell_index[i]];
      if (prev) return prev;
    }
    return undefined;
  });

  const sortie_deck_id = createMemo<number | null | undefined>(() => {
    if (cells.deck_id != null) return cells.deck_id;
    const prev = previous_battle();
    if (prev?.deck_id != null) return prev.deck_id;
    for (const cellNo of cells.cell_index) {
      const b = cells.battles[cellNo];
      if (b?.deck_id != null) return b.deck_id;
    }
    return undefined;
  });

  const cell = createMemo(() => {
    return cells.cells[cells.cell_index[cell_index_selected()]];
  });

  const store_data_set_param_ship = createMemo<DataSetParamShip>(() =>
    get_data_set_param_ship(battle_selected(), cell()?.destruction_battle),
  );

  createEffect(() => {
    set_cell_index_selected(
      cells.cell_index.length > 0 ? cells.cell_index.length - 1 : 0,
    );
  });

  const show_battle = createMemo<boolean>(() => {
    if (Object.keys(cells.battles).length == 0) return false;
    if (
      Object.keys(cells.battles).find(
        (cell) => Number(cell) == cells.cell_index[cell_index_selected()],
      ) == undefined
    )
      return false;
    return true;
  });

  const show_cell = createMemo<boolean>(() => {
    return cells.cell_index.length > 0;
  });

  const cellLabel = (cellNo: number): string => {
    const cell = cells.cells[cellNo];
    return cell
      ? (cells.cell_labels?.[String(cell.no)] ?? String(cellNo))
      : String(cellNo);
  };

  const battle_history = (): JSX.Element[] => {
    if (!show_battle()) return [];
    if (!battle_selected()?.battle_order) return [];

    const battle_history: JSX.Element[] = [];
    battle_selected()?.battle_order?.forEach((order) => {
      if (implementsAirBaseAssult(order)) {
        battle_history.push(
          <AirBaseAssaultComponent
            area_id={cells.maparea_id}
            battle_selected={battle_selected}
            store_data_set_param_ship={store_data_set_param_ship}
          />,
        );
      }
      if (implementsCarrierBaseAssault(order)) {
        battle_history.push(
          <CarrierBaseAssaultComponent
            deck_ship_id={deck_ship_id}
            battle_selected={battle_selected}
            store_data_set_deck_ship={store_data_set_deck_ship}
            store_data_set_param_ship={store_data_set_param_ship}
          />,
        );
      }
      if (implementsAirBaseAirAttack(order)) {
        battle_history.push(
          <AirBaseAirAttackComponent
            area_id={cells.maparea_id}
            battle_selected={battle_selected}
            store_data_set_param_ship={store_data_set_param_ship}
          />,
        );
      }
      if (implementsOpeningAirAttack(order)) {
        battle_history.push(
          <OpeningAirAttackComponent
            deck_ship_id={deck_ship_id}
            battle_selected={battle_selected}
            store_data_set_deck_ship={store_data_set_deck_ship}
            store_data_set_param_ship={store_data_set_param_ship}
            attack_index={order.OpeningAirAttack}
          />,
        );
      }
      if (implementsSupportAttack(order)) {
        battle_history.push(
          <SupportAttackComponent
            deck_ship_id={deck_ship_id}
            battle_selected={battle_selected}
            store_data_set_deck_ship={store_data_set_deck_ship}
            store_data_set_param_ship={store_data_set_param_ship}
          />,
        );
      }
      if (implementsNightSupportAttack(order)) {
        battle_history.push(
          <NightSupportAttackComponent
            deck_ship_id={deck_ship_id}
            battle_selected={battle_selected}
            store_data_set_deck_ship={store_data_set_deck_ship}
            store_data_set_param_ship={store_data_set_param_ship}
          />,
        );
      }
      if (implementsOpeningTaisen(order)) {
        battle_history.push(
          <OpeningAntiSubmarineComponent
            deck_ship_id={deck_ship_id}
            battle_selected={battle_selected}
            store_data_set_deck_ship={store_data_set_deck_ship}
            store_data_set_param_ship={store_data_set_param_ship}
          />,
        );
      }
      if (implementsOpeningRaigeki(order)) {
        battle_history.push(
          <OpeningTorpedoAttackComponent
            deck_ship_id={deck_ship_id}
            battle_selected={battle_selected}
            store_data_set_deck_ship={store_data_set_deck_ship}
            store_data_set_param_ship={store_data_set_param_ship}
          />,
        );
      }
      if (implementsClosingRaigeki(order)) {
        battle_history.push(
          <ClosingTorpedoAttackComponent
            deck_ship_id={deck_ship_id}
            battle_selected={battle_selected}
            store_data_set_deck_ship={store_data_set_deck_ship}
            store_data_set_param_ship={store_data_set_param_ship}
          />,
        );
      }
      if (implementsFriendlyForceAttack(order)) {
        battle_history.push(
          <FriendlyForceAttackComponent
            battle_selected={battle_selected}
            deck_ship_id={deck_ship_id}
            store_data_set_deck_ship={store_data_set_deck_ship}
            store_data_set_param_ship={store_data_set_param_ship}
          />,
        );
      }
      if (implementsMidnightHougeki(order)) {
        battle_history.push(
          <MidnightShellingComponent
            deck_ship_id={deck_ship_id}
            battle_selected={battle_selected}
            store_data_set_deck_ship={store_data_set_deck_ship}
            store_data_set_param_ship={store_data_set_param_ship}
          />,
        );
      }
      if (implementsHougeki(order)) {
        battle_history.push(
          <ShellingComponent
            deck_ship_id={deck_ship_id}
            battle_selected={battle_selected}
            store_data_set_deck_ship={store_data_set_deck_ship}
            store_data_set_param_ship={store_data_set_param_ship}
            shelling_idx={order.Hougeki}
          />,
        );
      }
    });
    return battle_history;
  };

  const serach_message = () => {
    const battle = battle_selected();
    const empty_message = <EmptyValue align="left" />;
    if (battle) {
      const reconnaissance = battle.reconnaissance
        ? battle.reconnaissance[0]
        : undefined;
      return (
        <Switch fallback={empty_message}>
          <Match when={reconnaissance == 1 || reconnaissance == 2}>
            <div class="text-lime-500">
              Enemy in sight; Accuracy & Evacuation Up
            </div>
          </Match>
          <Match when={reconnaissance == 3}>
            <div class="text-red-500">
              No Enemy in Sight; Some reconnaissance planes not returned;
              Anti-Air & Evacuation Down
            </div>
          </Match>
          <Match when={reconnaissance == 4}>
            <div class="text-red-500">
              No Enemy in Sight; Anti-Air & Evacuation Down
            </div>
          </Match>
          <Match when={reconnaissance == 5}>
            <div class="text-lime-500">
              Find Enemy; Accuracy & Evacuation Up
            </div>
          </Match>
          <Match when={reconnaissance == 6}>{empty_message}</Match>
        </Switch>
      );
    }
    return empty_message;
  };

  const form = () => {
    const formation = battle_selected()?.formation;
    const empty_message = (
      <EmptyValue align="left" widthClass="w-full" label="No engagement form" />
    );
    return (
      <div class="w-48 shrink-0 flex items-center truncate">
        <Show when={formation} fallback={empty_message}>
          {(f) => (
            <Switch fallback={empty_message}>
              <Match when={f()[2] == 3}>
                <div class="text-lime-500 truncate">
                  Crossing the T (Advantage)
                </div>
              </Match>
              <Match when={f()[2] == 1}>
                <div class="truncate">Parallel</div>
              </Match>
              <Match when={f()[2] == 2}>
                <div class="truncate">Head-on Engagement</div>
              </Match>
              <Match when={f()[2] == 4}>
                <div class="text-red-500 truncate">
                  Crossing the T (Disadvantage)
                </div>
              </Match>
            </Switch>
          )}
        </Show>
      </div>
    );
  };

  const display_search = () => {
    return (
      <div class="flex flex-nowrap items-center text-xs py-0.5 pl-2">
        <span class="shrink-0">Search :</span>
        <span class="w-1 shrink-0" />
        <Show
          when={battle_selected()?.reconnaissance}
          fallback={<EmptyValue align="left" />}
        >
          {serach_message()}
        </Show>
      </div>
    );
  };

  const display_formation = () => {
    return <FormationComponent formation={battle_selected()?.formation} />;
  };

  const display_form = () => {
    return (
      <div class="inline-flex items-center shrink-0">
        <span>Form :</span>
        <span class="w-1" />
        {form()}
      </div>
    );
  };

  const display_smoke_type = () => {
    const smokeType = () => battle_selected()?.smoke_type ?? 0;
    return (
      <div class="inline-flex items-center shrink-0">
        <span>Smoke Type :</span>
        <span class="w-1" />
        <div class="w-14 shrink-0 flex items-center justify-center">
          <Switch fallback={<EmptyValue widthClass="w-full" align="center" />}>
            <Match when={smokeType() == 1}>
              <div>Single</div>
            </Match>
            <Match when={smokeType() == 2}>
              <div>Double</div>
            </Match>
            <Match when={smokeType() == 3}>
              <div>Triple</div>
            </Match>
          </Switch>
        </div>
      </div>
    );
  };

  const display_combat_ration = () => {
    const COMBAT_RATION_IDS = new Set([145, 150, 241]);
    const rationEntries = () => {
      const indices = battle_selected()?.combat_ration ?? [];
      const deckId = battle_selected()?.deck_id;
      return indices.map((shipIdx) => {
        const targetDeck = shipIdx >= 6 && deckId === 1 ? 2 : deckId;
        const slotPos = shipIdx >= 6 && deckId === 1 ? shipIdx - 6 : shipIdx;
        const shipId =
          targetDeck != null ? deck_ship_id()[targetDeck]?.[slotPos] : undefined;
        const shipEntry =
          shipId != null && shipId > 0
            ? store_data_set_deck_ship()[shipId]
            : undefined;
        const shipName = shipEntry?.mst_ship?.name ?? `#${shipIdx + 1}`;
        const equippedRation = Object.values(
          shipEntry?.mst_slot_items?.mst_slot_items ?? {},
        ).find((item) => item != null && COMBAT_RATION_IDS.has(item.id));
        return {
          shipIdx,
          shipName,
          rationItemId: equippedRation?.id ?? 145,
        };
      });
    };
    return (
      <div class="inline-flex items-center shrink-0">
        <span>Combat Ration :</span>
        <span class="w-1" />
        <div class="min-w-14 shrink-0 flex items-center justify-center gap-1">
          <For
            each={rationEntries()}
            fallback={
              <EmptySlot kind="equip" size="xs" label="No combat ration" />
            }
          >
            {(entry) => (
              <div
                class="inline-flex items-center gap-0.5"
                title={entry.shipName}
              >
                <ConnectedCompactEquip
                  si={entry.rationItemId}
                  name_flag={false}
                />
                <span class="text-[11px] truncate max-w-20">
                  {entry.shipName}
                </span>
              </div>
            )}
          </For>
        </div>
      </div>
    );
  };

  const display_balloon = () => {
    const isDayBalloonLaunched = () => {
      const battle = battle_selected();
      return battle?.balloon_flag == 1 && battle?.timestamp != null;
    };
    return (
      <div class="inline-flex items-center shrink-0">
        <span>Balloon :</span>
        <span class="w-1" />
        <div class="w-14 shrink-0 flex items-center justify-center">
          <Show
            when={isDayBalloonLaunched()}
            fallback={<EmptyValue widthClass="w-full" align="center" />}
          >
            <span>launched</span>
          </Show>
        </div>
      </div>
    );
  };

  return (
    <>
      <li>
        <details open={isOpen()} onToggle={onToggle}>
          <summary class="flex">
            {t("battles.title")}
            <span class="flex-auto" />
          </summary>
          <Show
            when={show_cell()}
            fallback={<div class="text-xs pl-4 py-1">{t("battles.loading")}</div>}
          >
            <ul class="pl-0">
              <div class="flex flex-row items-center pl-2">
                <div class="text-xs flex-none w-16 flex flex-nowrap">
                  <div>Map :</div>
                  <div class="mx-auto">
                    {cells.maparea_id}-{cells.mapinfo_no}
                  </div>
                </div>
                <div class="divider divider-horizontal mr-0 ml-0 flex-none" />
                <div class="text-xs flex-none">Cells :</div>
                <div class="w-2" />
                {/* <div class="divider divider-horizontal mr-0 ml-0 flex-none self-stretch" /> */}
                <div
                  role="group"
                  aria-label="Cell selection"
                  class="inline-flex flex-wrap items-center"
                >
                  <For each={cells.cell_index}>
                    {(_, index) => (
                      <>
                        <Show when={index() > 0}>
                          <div class="divider divider-horizontal mr-0 ml-0 w-px self-stretch" />
                        </Show>
                        <button
                          type="button"
                          aria-pressed={cell_index_selected() == index()}
                          class={`btn btn-ghost btn-xs btn-square rounded-none ${
                            cell_index_selected() == index()
                              ? "btn-active font-semibold"
                              : ""
                          }`}
                          onClick={() => {
                            set_cell_index_selected(index());
                            if (import.meta.env.DEV) console.log(cells);
                          }}
                        >
                          {cellLabel(cells.cell_index[index()])}
                        </button>
                      </>
                    )}
                  </For>
                </div>
              </div>
              <DestructionBattleSummaryComponent
                area_id={cells.maparea_id}
                cell={cell}
                store_data_set_param_ship={store_data_set_param_ship}
              />
              <DestructionBattleComponent
                area_id={cells.maparea_id}
                cell={cell}
                store_data_set_param_ship={store_data_set_param_ship}
              />
              <Show when={show_battle()}>
                {display_search()}
                <div class="flex flex-nowrap text-xs py-0.5 pl-2 items-center">
                  {display_formation()}
                  <div class="divider divider-horizontal mr-0 ml-0" />
                  {display_form()}
                </div>
                <div class="flex flex-nowrap text-xs py-0.5 pl-2 items-center">
                  {display_smoke_type()}
                  <div class="divider divider-horizontal mr-0 ml-0" />
                  {display_combat_ration()}
                  <div class="divider divider-horizontal mr-0 ml-0" />
                  {display_balloon()}
                </div>
              </Show>
            </ul>
            <ul class="pl-0">
              <Show
                when={show_battle()}
                fallback={
                  <BattlePreviewComponent
                    deck_ship_id={deck_ship_id}
                    cell={cell}
                    previous_battle={previous_battle}
                    sortie_deck_id={sortie_deck_id}
                    store_data_set_deck_ship={store_data_set_deck_ship}
                  />
                }
              >
                <BattleSummaryComponent
                  deck_ship_id={deck_ship_id}
                  battle_selected={battle_selected}
                  store_data_set_deck_ship={store_data_set_deck_ship}
                  store_data_set_param_ship={store_data_set_param_ship}
                />
                <For each={battle_history()}>{(battle) => <>{battle}</>}</For>
                <BattleResultComponent battle_selected={battle_selected} />
              </Show>
            </ul>
          </Show>
        </details>
      </li>
    </>
  );
}
