import { createMemo, For, Show } from "solid-js";

import type { Battle } from "@ipc-bindings/battle";
import type { Cell } from "@ipc-bindings/cells";
import { useDeckBattles, useMstShips } from "../../../utility/provider";
import IconExit from "../../../icons/exit";
import type { DataSetShip } from "../../../utility/get_data_set";
import type { DeckShipIds } from "../../../utility/battles";
import {
  ComponentColorBarLabel,
  ComponentShipModal,
  ComponentShipMstModal,
  IconFleetNumber,
} from "ui";

export type PreviewRemark =
  | "escaped_before"
  | "expected_escape"
  | "expected_tow"
  | null;

interface BattlePreviewProps {
  deck_ship_id: () => DeckShipIds;
  cell: () => Cell | undefined;
  previous_battle: () => Battle | undefined;
  sortie_deck_id: () => number | null | undefined;
  store_data_set_deck_ship: () => DataSetShip;
}

interface PreviewFleetInfo {
  f_main_ship_id: number[];
  f_main_nowhps: (number | null)[];
  f_main_maxhps: (number | null)[];
  f_main_already_escaped: boolean[];
  f_main_remark: PreviewRemark[];
  f_escort_ship_id: number[];
  f_escort_nowhps: (number | null)[];
  f_escort_maxhps: (number | null)[];
  f_escort_already_escaped: boolean[];
  f_escort_remark: PreviewRemark[];
  e_main_ship_ids: number[];
  e_escort_ship_ids: number[];
  has_enemy_preview: boolean;
}

function select_min(a: number[] | null, b: number[] | null): number[] {
  if (a == null) {
    if (b == null) return [-1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1];
    return b;
  }
  if (b == null) return a;

  const ret = [];
  for (let i = 0; i < a.length; i++) {
    ret.push(Math.min(a[i], b[i]));
  }
  if (!(ret.every((v, i) => v == a[i]) || ret.every((v, i) => v == b[i]))) {
    ret.map((_v, i) => {
      ret[i] = -1;
    });
  }
  return ret;
}

function compute_post_battle_f_hps(battle: Battle): number[] | null {
  const day_f_now_hps: number[] | null = battle.f_nowhps
    ? battle.f_nowhps
        .map((v, i) => v - (battle.f_total_damages?.[i] ?? 0))
        .map((v) => Math.max(v, 0))
    : null;
  const midnight_f_now_hps: number[] | null =
    battle.midnight_f_nowhps !== null
      ? battle.midnight_f_nowhps
          .map((v, i) => v - (battle.midnight_f_total_damages?.[i] ?? 0))
          .map((v) => Math.max(v, 0))
      : null;
  if (day_f_now_hps == null && midnight_f_now_hps == null) return null;
  return select_min(day_f_now_hps, midnight_f_now_hps);
}

function resolve_deck_ships(
  deck_ship_ids: DeckShipIds,
  deck_id: number,
  combined_flag: number | null,
): { main: number[]; escort: number[] } {
  const raw_main = (deck_ship_ids[deck_id] ?? []).filter(
    (ship_id) => ship_id != -1,
  );
  if (!combined_flag) {
    return { main: raw_main, escort: [] };
  }
  if (raw_main.length > 6) {
    return {
      main: raw_main.slice(0, 6),
      escort: raw_main.slice(6, 12),
    };
  }
  const raw_escort = (deck_ship_ids[2] ?? []).filter(
    (ship_id) => ship_id != -1,
  );
  return {
    main: raw_main.slice(0, 6),
    escort: raw_escort.slice(0, 6),
  };
}

function render_preview_remark(remark: PreviewRemark) {
  switch (remark) {
    case "expected_escape":
      return (
        <span class="text-xs whitespace-nowrap text-info italic">
          Expected to retreat
        </span>
      );
    case "expected_tow":
      return (
        <span class="text-xs whitespace-nowrap text-info italic">
          Expected to escort
        </span>
      );
    case "escaped_before":
      return (
        <span class="text-xs whitespace-nowrap text-base-content/55">
          Retreated
        </span>
      );
    default:
      return null;
  }
}

export function BattlePreviewComponent(props: BattlePreviewProps) {
  const [deck_ports] = useDeckBattles();
  const [mst_ships] = useMstShips();

  const active_deck_id = createMemo<number | undefined>(() => {
    const prev_deck = props.previous_battle()?.deck_id;
    if (prev_deck != null) return prev_deck;
    const sortie_deck = props.sortie_deck_id();
    if (sortie_deck != null) return sortie_deck;
    const deck_ids = props.deck_ship_id();
    if (deck_ports.combined_flag && (deck_ids[1]?.length ?? 0) > 0) return 1;
    if ((deck_ids[1]?.filter((id) => id != -1).length ?? 0) > 0) return 1;
    for (const [key, list] of Object.entries(deck_ids)) {
      if (list.some((id) => id != -1)) return Number(key);
    }
    return undefined;
  });

  const preview_info = createMemo<PreviewFleetInfo>(() => {
    const deck_id = active_deck_id();
    const { main: f_main_ship_id, escort: f_escort_ship_id } =
      deck_id != undefined
        ? resolve_deck_ships(
            props.deck_ship_id(),
            deck_id,
            deck_ports.combined_flag,
          )
        : { main: [], escort: [] };

    const prev = props.previous_battle();
    const prev_hps = prev ? compute_post_battle_f_hps(prev) : null;

    // Ships confirmed already retreated by the previous battle's api_escape_idx
    const already_escaped_set = new Set<number>(prev?.escape_idx ?? []);

    // Ships selected to retreat at the end of the previous battle (goback_port accepted),
    // which are expected to be retreated in the upcoming battle but not yet confirmed by the next battle API.
    const expected_escape_set = new Set<number>();
    const expected_tow_set = new Set<number>();
    if (prev?.battle_result?.escape_accepted === true) {
      prev.battle_result.escape_idx?.forEach((idx) => {
        if (!already_escaped_set.has(idx)) expected_escape_set.add(idx);
      });
      prev.battle_result.tow_idx?.forEach((idx) => {
        if (!already_escaped_set.has(idx)) expected_tow_set.add(idx);
      });
    }

    const compute_preview_remark = (idx: number): PreviewRemark => {
      if (already_escaped_set.has(idx)) return "escaped_before";
      if (expected_escape_set.has(idx)) return "expected_escape";
      if (expected_tow_set.has(idx)) return "expected_tow";
      return null;
    };

    const ship_map = props.store_data_set_deck_ship();

    const f_main_nowhps = f_main_ship_id.map((ship_id, idx) => {
      if (prev_hps && prev_hps[idx] != null && prev_hps[idx] >= 0) {
        return prev_hps[idx];
      }
      return ship_map[ship_id]?.ship?.nowhp ?? null;
    });
    const f_main_maxhps = f_main_ship_id.map(
      (ship_id) => ship_map[ship_id]?.ship?.maxhp ?? null,
    );
    const f_main_already_escaped = f_main_ship_id.map((_, idx) =>
      already_escaped_set.has(idx),
    );
    const f_main_remark: PreviewRemark[] = f_main_ship_id.map((_, idx) =>
      compute_preview_remark(idx),
    );

    const f_escort_nowhps = f_escort_ship_id.map((ship_id, idx) => {
      const combined_idx = idx + 6;
      if (
        prev_hps &&
        prev_hps[combined_idx] != null &&
        prev_hps[combined_idx] >= 0
      ) {
        return prev_hps[combined_idx];
      }
      return ship_map[ship_id]?.ship?.nowhp ?? null;
    });
    const f_escort_maxhps = f_escort_ship_id.map(
      (ship_id) => ship_map[ship_id]?.ship?.maxhp ?? null,
    );
    const f_escort_already_escaped = f_escort_ship_id.map((_, idx) =>
      already_escaped_set.has(idx + 6),
    );
    const f_escort_remark: PreviewRemark[] = f_escort_ship_id.map((_, idx) =>
      compute_preview_remark(idx + 6),
    );

    // Map API (api_req_map/start, api_req_map/next) exposes api_e_deck_info:
    // Array<{ kind: number, ship_ids: number[] }> (typically 1 entry with up to 3 lead enemy ship master IDs).
    const e_deck_info = props.cell()?.e_deck_info ?? null;
    const e_main_ship_ids = (e_deck_info?.[0]?.ship_ids ?? []).filter(
      (id) => id > 0,
    );
    const e_escort_ship_ids = (e_deck_info?.[1]?.ship_ids ?? []).filter(
      (id) => id > 0,
    );
    const has_enemy_preview =
      e_main_ship_ids.length > 0 || e_escort_ship_ids.length > 0;

    return {
      f_main_ship_id,
      f_main_nowhps,
      f_main_maxhps,
      f_main_already_escaped,
      f_main_remark,
      f_escort_ship_id,
      f_escort_nowhps,
      f_escort_maxhps,
      f_escort_already_escaped,
      f_escort_remark,
      e_main_ship_ids,
      e_escort_ship_ids,
      has_enemy_preview,
    };
  });

  const show_preview = createMemo<boolean>(() => {
    const info = preview_info();
    return (
      info.f_main_ship_id.length > 0 ||
      info.f_escort_ship_id.length > 0 ||
      info.has_enemy_preview
    );
  });

  const f_main_cells = (idx: number) => {
    const info = preview_info();
    const ship_id = info.f_main_ship_id[idx];
    const entry = ship_id
      ? props.store_data_set_deck_ship()[ship_id]
      : undefined;
    const already_escaped = info.f_main_already_escaped[idx] ?? false;
    const remark = info.f_main_remark[idx] ?? null;

    return (
      <Show
        when={info.f_main_ship_id.length > idx}
        fallback={
          <>
            <td />
            <td />
            <td />
          </>
        }
      >
        <td class={already_escaped ? "opacity-60" : ""}>
          <div class="flex flex-nowrap">
            <IconFleetNumber
              e_flag={0}
              fleet_number={1}
              ship_number={idx + 1}
              size="xs"
            />
            <ComponentShipModal
              size="xs"
              color=""
              name_flag={true}
              empty_flag={false}
              mst_ship={entry?.mst_ship}
              mst_slot_items={entry?.mst_slot_items}
              ship={entry?.ship}
              slot_items={entry?.slot_items}
            />
            <Show when={already_escaped}>
              <IconExit class="h-4 self-center ml-auto" />
            </Show>
          </div>
        </td>
        <td class={already_escaped ? "opacity-60" : ""}>
          <div class="flex-none">
            <ComponentColorBarLabel
              size="xs"
              v_now={info.f_main_nowhps[idx] ?? 0}
              v_max={info.f_main_maxhps[idx] ?? 0}
            />
          </div>
        </td>
        <td class="align-middle">{render_preview_remark(remark)}</td>
      </Show>
    );
  };

  const f_escort_cells = (idx: number) => {
    const info = preview_info();
    const ship_id = info.f_escort_ship_id[idx];
    const entry = ship_id
      ? props.store_data_set_deck_ship()[ship_id]
      : undefined;
    const already_escaped = info.f_escort_already_escaped[idx] ?? false;
    const remark = info.f_escort_remark[idx] ?? null;

    return (
      <Show
        when={info.f_escort_ship_id.length > idx}
        fallback={
          <>
            <td />
            <td />
            <td />
          </>
        }
      >
        <td class={already_escaped ? "opacity-60" : ""}>
          <div class="flex flex-nowrap">
            <IconFleetNumber
              e_flag={0}
              fleet_number={2}
              ship_number={idx + 1}
              combined_flag={true}
              size="xs"
            />
            <ComponentShipModal
              size="xs"
              color=""
              name_flag={true}
              empty_flag={false}
              mst_ship={entry?.mst_ship}
              mst_slot_items={entry?.mst_slot_items}
              ship={entry?.ship}
              slot_items={entry?.slot_items}
            />
            <Show when={already_escaped}>
              <IconExit class="h-4 self-center ml-auto" />
            </Show>
          </div>
        </td>
        <td class={already_escaped ? "opacity-60" : ""}>
          <div class="flex-none">
            <ComponentColorBarLabel
              size="xs"
              v_now={info.f_escort_nowhps[idx] ?? 0}
              v_max={info.f_escort_maxhps[idx] ?? 0}
            />
          </div>
        </td>
        <td class="align-middle">{render_preview_remark(remark)}</td>
      </Show>
    );
  };

  const e_preview_cell = (
    ship_ids: number[],
    idx: number,
    fleet_number: number,
    combined_flag: boolean,
  ) => {
    const ship_id = ship_ids[idx];
    const mst_ship = ship_id ? mst_ships.mst_ships[ship_id] : undefined;

    return (
      <Show
        when={ship_ids.length > idx}
        fallback={
          <td>
            <Show when={idx === 0 && !preview_info().has_enemy_preview}>
              <span class="text-xs text-base-content/45">No enemy preview</span>
            </Show>
          </td>
        }
      >
        <td>
          <div class="flex flex-nowrap">
            <IconFleetNumber
              e_flag={1}
              fleet_number={fleet_number}
              ship_number={idx + 1}
              combined_flag={combined_flag}
              size="xs"
            />
            <ComponentShipMstModal
              size="xs"
              name_flag={true}
              empty_flag={false}
              color={mst_ship?.yomi}
              mst_ship={mst_ship}
            />
          </div>
        </td>
      </Show>
    );
  };

  return (
    <Show when={show_preview()}>
      <li>
        <details open={true}>
          <summary>Pre-Battle Forecast</summary>
          <ul class="pl-0">
            <div class="px-2 pt-0.5 pb-1 text-[11px] text-base-content/60">
              <Show
                when={props.previous_battle()}
                fallback="Estimated from port fleet status"
              >
                Estimated from previous battle &amp; retreat selection
              </Show>
              <Show when={preview_info().has_enemy_preview}>
                <span> / Enemy preview from map data</span>
              </Show>
            </div>
            <table class="table table-xs">
              <thead>
                <tr>
                  <th class="w-[28%]">Own Fleet (Est.)</th>
                  <th class="w-[22%]">HP (Est.)</th>
                  <th class="w-[20%]">Remark</th>
                  <th class="w-[30%]">Enemy Preview</th>
                </tr>
              </thead>
              <tbody>
                <For
                  each={[0, 1, 2, 3, 4, 5, 6].slice(
                    0,
                    Math.max(
                      preview_info().f_main_ship_id.length,
                      preview_info().e_main_ship_ids.length,
                    ),
                  )}
                >
                  {(idx) => (
                    <tr class="rounded">
                      {f_main_cells(idx)}
                      {e_preview_cell(
                        preview_info().e_main_ship_ids,
                        idx,
                        1,
                        false,
                      )}
                    </tr>
                  )}
                </For>
                <For
                  each={[0, 1, 2, 3, 4, 5].slice(
                    0,
                    Math.max(
                      preview_info().f_escort_ship_id.length,
                      preview_info().e_escort_ship_ids.length,
                    ),
                  )}
                >
                  {(idx) => (
                    <tr class="rounded">
                      {f_escort_cells(idx)}
                      {e_preview_cell(
                        preview_info().e_escort_ship_ids,
                        idx,
                        2,
                        true,
                      )}
                    </tr>
                  )}
                </For>
              </tbody>
            </table>
          </ul>
        </details>
      </li>
    </Show>
  );
}
