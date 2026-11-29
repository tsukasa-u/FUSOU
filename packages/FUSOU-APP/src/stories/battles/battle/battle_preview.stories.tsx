import { BattlePreviewComponent } from "../../../components/battles/battle/battle_preview.tsx";
import {
  DeckBattlesContext,
  ShipsContext,
  MstShipsContext,
  MstSlotItemsContext,
  SlotItemsContext,
  CellsContext,
  AirBasesBattlesContext,
} from "../../../utility/provider.tsx";

import type { Battle } from "@ipc-bindings/battle";
import type { Cell } from "@ipc-bindings/cells";
import type { DeckPorts } from "@ipc-bindings/port";
import { air_bases } from "@fusou-testdata-ipc/air_bases.ts";
import { ships } from "@fusou-testdata-ipc/ships.ts";
import { mst_ships } from "@fusou-testdata-ipc/mst_ships.ts";
import { slot_items } from "@fusou-testdata-ipc/slot_items.ts";
import { mst_slot_itmes } from "@fusou-testdata-ipc/mst_slot_items.ts";
import { ports_3_5 } from "@fusou-testdata-ipc/3-5/ports.ts";
import { cells_3_5 } from "@fusou-testdata-ipc/3-5/cells.ts";
import {
  get_deck_ship_id,
  get_store_data_set_deck_ship,
} from "../../../utility/battles.tsx";

const baseCell: Cell = cells_3_5.cells[cells_3_5.cell_index[1]]!;
const baseBattle: Battle = cells_3_5.battles[cells_3_5.cell_index[1]]!;

const enemyLeadThree: number[] = (baseBattle.enemy_ship_id ?? [])
  .filter((id) => id > 0)
  .slice(0, 3);

const cellWithEnemyPreview: Cell = {
  ...baseCell,
  e_deck_info: [
    {
      kind: 0,
      ship_ids: enemyLeadThree,
    },
  ],
};

const cellWithoutEnemyPreview: Cell = {
  ...baseCell,
  e_deck_info: null,
};

const cellWithCombinedEnemyPreview: Cell = {
  ...baseCell,
  e_deck_info: [
    {
      kind: 2,
      ship_ids: enemyLeadThree,
    },
  ],
};

function createPreviousBattleWithEscape(): Battle {
  const fNow = [...(baseBattle.f_nowhps ?? [36, 36, 36, 36, 36, 36])];
  const fDmg = [...(baseBattle.f_total_damages ?? [0, 0, 0, 0, 0, 0])];
  fDmg[0] = 6;
  fDmg[2] = Math.max(fNow[2] - 4, 1); // Ship #3 heavily damaged -> expected to retreat
  return {
    ...baseBattle,
    f_nowhps: fNow,
    f_total_damages: fDmg,
    midnight_f_nowhps: null,
    midnight_f_total_damages: null,
    escape_idx: [4], // Ship #5 already retreated in an earlier battle
    battle_result: {
      win_rank: "A",
      drop_ship_id: null,
      mvp_ship_indexes: [1],
      landing_hp_now: null,
      landing_hp_max: null,
      landing_sub_value: null,
      escape_flag: 1,
      escape_idx: [2],
      tow_idx: null,
      escape_accepted: true,
    },
  };
}

const combinedPorts: DeckPorts = {
  ...ports_3_5,
  combined_flag: 1,
};

function createCombinedPreviousBattle(): Battle {
  const deck1 = (ports_3_5.deck_ports[1]?.ship ?? []).filter((id) => id !== -1);
  const deck2 = (ports_3_5.deck_ports[2]?.ship ?? []).filter((id) => id !== -1);
  const allIds = [...deck1.slice(0, 6), ...deck2.slice(0, 6)];
  const fNow = allIds.map((id) => ships.ships[id]?.maxhp ?? 40);
  const fDmg = allIds.map((_, idx) => {
    if (idx === 1) return Math.max((fNow[idx] ?? 40) - 5, 1);
    if (idx === 3) return 14;
    if (idx === 7) return 8;
    return 0;
  });
  return {
    ...baseBattle,
    deck_id: 1,
    f_nowhps: fNow,
    f_total_damages: fDmg,
    midnight_f_nowhps: null,
    midnight_f_total_damages: null,
    escape_idx: [4],
    battle_result: {
      win_rank: "A",
      drop_ship_id: null,
      mvp_ship_indexes: [1, 1],
      landing_hp_now: null,
      landing_hp_max: null,
      landing_sub_value: null,
      escape_flag: 1,
      escape_idx: [1],
      tow_idx: [7],
      escape_accepted: true,
    },
  };
}

const ProviderShell = (props: { children: any; ports?: DeckPorts }) => (
  <ul class="menu menu-xs bg-base-100 w-full pl-0 flex pt-0">
    <MstSlotItemsContext.Provider value={[mst_slot_itmes]}>
      <SlotItemsContext.Provider value={[slot_items]}>
        <ShipsContext.Provider value={[ships]}>
          <MstShipsContext.Provider value={[mst_ships]}>
            <DeckBattlesContext.Provider value={[props.ports ?? ports_3_5]}>
              <AirBasesBattlesContext.Provider value={[air_bases]}>
                <CellsContext.Provider value={[cells_3_5]}>
                  {props.children}
                </CellsContext.Provider>
              </AirBasesBattlesContext.Provider>
            </DeckBattlesContext.Provider>
          </MstShipsContext.Provider>
        </ShipsContext.Provider>
      </SlotItemsContext.Provider>
    </MstSlotItemsContext.Provider>
  </ul>
);

export default {
  title: "components/battles/battle/battle_preview",
  component: BattlePreviewComponent,
  tags: ["autodocs"],
};

export const InitialSortieWithEnemyPreview = {
  render: () => (
    <ProviderShell>
      <BattlePreviewComponent
        store_data_set_deck_ship={get_store_data_set_deck_ship}
        deck_ship_id={get_deck_ship_id}
        cell={() => cellWithEnemyPreview}
        previous_battle={() => undefined}
        sortie_deck_id={() => 1}
      />
    </ProviderShell>
  ),
};

export const AfterPreviousBattleWithEscape = {
  render: () => {
    const prevBattle = createPreviousBattleWithEscape();
    return (
      <ProviderShell>
        <BattlePreviewComponent
          store_data_set_deck_ship={get_store_data_set_deck_ship}
          deck_ship_id={get_deck_ship_id}
          cell={() => cellWithEnemyPreview}
          previous_battle={() => prevBattle}
          sortie_deck_id={() => 1}
        />
      </ProviderShell>
    );
  },
};

export const NoEnemyInfoCell = {
  render: () => (
    <ProviderShell>
      <BattlePreviewComponent
        store_data_set_deck_ship={get_store_data_set_deck_ship}
        deck_ship_id={get_deck_ship_id}
        cell={() => cellWithoutEnemyPreview}
        previous_battle={() => undefined}
        sortie_deck_id={() => 1}
      />
    </ProviderShell>
  ),
};

export const CombinedFleetForecast = {
  render: () => {
    const prevBattle = createCombinedPreviousBattle();
    return (
      <ProviderShell ports={combinedPorts}>
        <BattlePreviewComponent
          store_data_set_deck_ship={get_store_data_set_deck_ship}
          deck_ship_id={get_deck_ship_id}
          cell={() => cellWithCombinedEnemyPreview}
          previous_battle={() => prevBattle}
          sortie_deck_id={() => 1}
        />
      </ProviderShell>
    );
  },
};
