import {
  useMstShips,
  useMstStypes,
  useShips,
} from "../../utility/provider.tsx";

import {
  createEffect,
  createMemo,
  createSignal,
  Match,
  Show,
  Switch,
} from "solid-js";
import { createStore, reconcile } from "solid-js/store";

import "../../css/divider.css";
import "../../css/specification_table.css";
import { ComponentShipModal } from "ui";
import IconLock from "../../icons/lock.tsx";
import { t } from "../../utility/i18n";

import { get_data_set_ship } from "../../utility/get_data_set.tsx";
import {
  buildVisibleSpecRows,
  CategoryTabStrip,
  createSpecTableScrollController,
  SpecScrollArrowButton,
  SpecTableHeaderBar,
  SpecTableVirtualList,
  type SpecTableScrollController,
} from "./scroll_controls.tsx";
import {
  init_range_props,
  search_name_window,
  select_properties_window,
  set_discrete_range_window_list,
  set_range_window_list,
  set_type_window,
  sort_window,
  type ColumnSortState,
  type RangeProps,
} from "./set_window.tsx";
const table_width = "1252px";

export function ShipListComponent() {
  const [ships] = useShips();
  const [mst_ships] = useMstShips();
  const [mst_stypes] = useMstStypes();

  const speed_label = (soku: number | null | undefined): string | undefined => {
    switch (soku) {
      case 5:
        return t("spec.speed.slow");
      case 10:
        return t("spec.speed.fast");
      case 15:
        return t("spec.speed.fast_plus");
      case 20:
        return t("spec.speed.fastest");
      default:
        return undefined;
    }
  };
  const range_label = (leng: number | null | undefined): string | undefined => {
    switch (leng) {
      case 1:
        return t("spec.range.short");
      case 2:
        return t("spec.range.medium");
      case 3:
        return t("spec.range.long");
      case 4:
        return t("spec.range.very_long");
      default:
        return undefined;
    }
  };
  const ship_properties = [
    "Level",
    "Durability",
    "Firepower",
    "Torpedo",
    "Anti-Air",
    "Speed",
    "Armor",
    "Evasion",
    "Anti-Submarine",
    "Luck",
    "Aircraft installed",
    "Reconnaissance",
    "Range",
  ];

  const ship_properties_abbreviation = [
    "Lv",
    "Dur",
    "Fire",
    "Tor",
    "AA",
    "Spd",
    "Arm",
    "Eva",
    "ASW",
    "Lck",
    "ACI",
    "Rec",
    "Rng",
  ];

  const [ship_spec_modal, set_ship_spec_modal] = createSignal(false);

  const store_ship_data_set = createMemo(() => {
    return get_data_set_ship(Object.keys(ships.ships).map((id) => Number(id)));
  });

  const [check_stype, set_check_stype] = createStore<{
    [key: string]: boolean;
  }>({});
  createEffect(() => {
    const next_stype: { [key: string]: boolean } = {};
    Object.entries(mst_stypes.mst_stypes).forEach(([, stype]) => {
      next_stype[stype!.name] = true;
    });
    set_check_stype(reconcile(next_stype));
  });

  const [check_name, set_check_name] = createStore<{ [key: number]: boolean }>(
    {},
  );
  createEffect(() => {
    const next_name: { [key: number]: boolean } = {};
    Object.entries(ships.ships).forEach(([ship_id]) => {
      next_name[Number(ship_id)] = true;
    });
    set_check_name(reconcile(next_name));
  });

  const [search_name, set_search_name] = createSignal("");

  const [check_ship_property, set_check_ship_property] = createStore<{
    [key: string]: boolean;
  }>(
    (() => {
      const check_ship_property: { [key: string]: boolean } = {};
      check_ship_property["Ship Type"] = true;
      ship_properties.forEach((property) => {
        check_ship_property[property] = true;
      });
      return check_ship_property;
    })(),
  );

  const [set_order, set_set_order] = createSignal(false);
  const [set_sort, set_set_sort] = createSignal("Default");

  const [set_categorize, set_set_categorize] = createSignal(false);
  const [set_stype, set_set_stype] = createSignal(
    (() => {
      const stype_name = Object.values(mst_stypes.mst_stypes)[0]?.name;
      return stype_name ? stype_name : "海防艦";
    })(),
  );

  const additional_sort_fn = (a: number, b: number, _a: number, _b: number) => {
    const tmp = a - b;
    if (tmp != 0) return tmp;
    return _a - _b;
  };

  const create_sort_fn =
    (sortKey: string) => (a: string | number, b: string | number) => {
      const a_ship = ships.ships[Number(a)];
      const b_ship = ships.ships[Number(b)];
      const a_ship_id = a_ship?.ship_id ?? 0;
      const b_ship_id = b_ship?.ship_id ?? 0;
      if (a_ship && b_ship) {
        if (sortKey == "Default") {
          return additional_sort_fn(a_ship_id, b_ship_id, a_ship_id, b_ship_id);
        } else if (sortKey == "Level") {
          return additional_sort_fn(
            a_ship.lv ?? 0,
            b_ship.lv ?? 0,
            a_ship_id,
            b_ship_id,
          );
        } else if (sortKey == "Durability") {
          return additional_sort_fn(
            a_ship.maxhp ?? 0,
            b_ship.maxhp ?? 0,
            a_ship_id,
            b_ship_id,
          );
        } else if (sortKey == "Firepower") {
          return additional_sort_fn(
            a_ship.karyoku?.[0] ?? 0,
            b_ship.karyoku?.[0] ?? 0,
            a_ship_id,
            b_ship_id,
          );
        } else if (sortKey == "Torpedo") {
          return additional_sort_fn(
            a_ship.raisou?.[0] ?? 0,
            b_ship.raisou?.[0] ?? 0,
            a_ship_id,
            b_ship_id,
          );
        } else if (sortKey == "Anti-Air") {
          return additional_sort_fn(
            a_ship.taiku?.[0] ?? 0,
            b_ship.taiku?.[0] ?? 0,
            a_ship_id,
            b_ship_id,
          );
        } else if (sortKey == "Speed") {
          return additional_sort_fn(
            a_ship.soku ?? 0,
            b_ship.soku ?? 0,
            a_ship_id,
            b_ship_id,
          );
        } else if (sortKey == "Armor") {
          return additional_sort_fn(
            a_ship.soukou?.[0] ?? 0,
            b_ship.soukou?.[0] ?? 0,
            a_ship_id,
            b_ship_id,
          );
        } else if (sortKey == "Evasion") {
          return additional_sort_fn(
            a_ship.kaihi?.[0] ?? 0,
            b_ship.kaihi?.[0] ?? 0,
            a_ship_id,
            b_ship_id,
          );
        } else if (sortKey == "Anti-Submarine") {
          return additional_sort_fn(
            a_ship.taisen?.[0] ?? 0,
            b_ship.taisen?.[0] ?? 0,
            a_ship_id,
            b_ship_id,
          );
        } else if (sortKey == "Luck") {
          return additional_sort_fn(
            a_ship.lucky?.[0] ?? 0,
            b_ship.lucky?.[0] ?? 0,
            a_ship_id,
            b_ship_id,
          );
        } else if (sortKey == "Aircraft installed") {
          if (a_ship.ship_id && b_ship.ship_id) {
            const a_mst_ship = mst_ships.mst_ships[a_ship.ship_id];
            const b_mst_ship = mst_ships.mst_ships[b_ship.ship_id];
            return additional_sort_fn(
              a_mst_ship?.maxeq?.reduce((x, y) => x + y, 0) ?? 0,
              b_mst_ship?.maxeq?.reduce((x, y) => x + y, 0) ?? 0,
              a_ship_id,
              b_ship_id,
            );
          }
        } else if (sortKey == "Reconnaissance") {
          return additional_sort_fn(
            a_ship.sakuteki?.[0] ?? 0,
            b_ship.sakuteki?.[0] ?? 0,
            a_ship_id,
            b_ship_id,
          );
        } else if (sortKey == "Range") {
          return additional_sort_fn(
            a_ship.leng ?? 0,
            b_ship.leng ?? 0,
            a_ship_id,
            b_ship_id,
          );
        }
      }
      return 0;
    };

  const sorted_ship_keys = createMemo<string[]>(() => {
    if (set_categorize()) return [];
    const keys = Object.keys(ships.ships);
    const comparator = create_sort_fn(set_sort());
    const sorted_keys = keys.sort(comparator);
    if (!set_order()) return sorted_keys.reverse();
    else return sorted_keys;
  });

  const categorized_ships_keys = createMemo(() => {
    if (!set_categorize()) return {} as { [key: string]: number[] };
    const categorized_ships_keys: { [key: string]: number[] } = {};
    Object.entries(mst_stypes.mst_stypes).forEach(([, stype]) => {
      if (stype) categorized_ships_keys[stype.name] = [];
    });

    Object.values(store_ship_data_set()).forEach((data_set) => {
      const ship = data_set.ship;
      const mst_ship = data_set.mst_ship;
      if (mst_ship && ship) {
        const mst_stype = mst_stypes.mst_stypes[mst_ship.stype];
        if (mst_stype) categorized_ships_keys[mst_stype.name].push(ship.id);
      }
    });

    const comparator = create_sort_fn(set_sort());
    const reverseOrder = !set_order();
    Object.values(mst_stypes.mst_stypes).forEach((stype) => {
      categorized_ships_keys[stype!.name] =
        categorized_ships_keys[stype!.name].sort(comparator);
      if (reverseOrder)
        categorized_ships_keys[stype!.name] =
          categorized_ships_keys[stype!.name].reverse();
    });
    return categorized_ships_keys;
  });

  const [range_props, set_range_props] = createStore<RangeProps>(
    init_range_props(ship_properties, ship_properties_abbreviation),
  );

  const filtered_ships = createMemo<{ [key: number]: boolean }>(() => {
    const check_range = (param: string, value: number | number[] | null) => {
      if (range_props[param].reset == true) return true;
      if (value) {
        const value_0 = typeof value == "number" ? value : value[0];
        if (range_props[param].range) {
          if (
            Number.isInteger(range_props[param].min) &&
            range_props[param].min != 0
          ) {
            if (value_0 < range_props[param].min) return false;
          }
          if (
            Number.isInteger(range_props[param].max) &&
            range_props[param].max != 0
          ) {
            if (value_0 > range_props[param].max) return false;
          }
        } else {
          if (!Number.isInteger(range_props[param].eq)) return false;
          if (value_0 != range_props[param].eq) return false;
        }
      }
      return true;
    };

    const ret: { [key: number]: boolean } = {};
    const shipDataSet = store_ship_data_set();
    Object.keys(ships.ships).forEach((ship_id) => {
      ret[Number(ship_id)] = (() => {
        const data_set = shipDataSet[Number(ship_id)];
        const ship = data_set.ship;
        const mst_ship = data_set.mst_ship;
        if (ship) {
          if (mst_ship) {
            const mst_stype = mst_stypes.mst_stypes[mst_ship.stype];
            if (mst_stype) {
              if (!check_stype[mst_stype.name]) return false;
            }
          }
          if (!check_name[Number(ship_id)]) return false;
          if (!check_range("Level", ship.lv)) return false;
          if (!check_range("Durability", ship.maxhp)) return false;
          if (!check_range("Firepower", ship.karyoku)) return false;
          if (!check_range("Torpedo", ship.raisou)) return false;
          if (!check_range("Anti-Air", ship.taiku)) return false;
          if (!check_range("Speed", ship.soku)) return false;
          if (!check_range("Armor", ship.soukou)) return false;
          if (!check_range("Evasion", ship.kaihi)) return false;
          if (!check_range("Anti-Submarine", ship.taisen)) return false;
          if (!check_range("Luck", ship.lucky)) return false;
          if (
            !check_range(
              "Aircraft installed",
              mst_ship?.maxeq?.reduce((sum, count) => sum + count, 0) ?? 0,
            )
          )
            return false;
          if (!check_range("Reconnaissance", ship.sakuteki)) return false;
          if (!check_range("Range", ship.leng)) return false;
        }
        return true;
      })();
    });
    return ret;
  });

  const shipSortState: ColumnSortState = {
    order: set_order,
    setOrder: set_set_order,
    sort: set_sort,
    setSort: set_set_sort,
  };

  const set_range_window = (modal_prefix: string) => {
    const params = [
      "Level",
      "Durability",
      "Firepower",
      "Torpedo",
      "Anti-Air",
      "Armor",
      "Evasion",
      "Anti-Submarine",
      "Luck",
      "Aircraft installed",
      "Reconnaissance",
    ];

    return set_range_window_list(
      modal_prefix,
      params,
      range_props,
      set_range_props,
      set_ship_spec_modal,
      shipSortState,
      "ship",
    );
  };

  const set_discrete_range_window = (modal_prefix: string) => {
    const params = ["Speed", "Range"];
    const noneLabel = t("spec.none");
    const slow = t("spec.speed.slow");
    const fast = t("spec.speed.fast");
    const fastPlus = t("spec.speed.fast_plus");
    const fastest = t("spec.speed.fastest");
    const short = t("spec.range.short");
    const medium = t("spec.range.medium");
    const long = t("spec.range.long");
    const veryLong = t("spec.range.very_long");
    const params_option = [
      [noneLabel, slow, fast, fastPlus, fastest],
      [noneLabel, short, medium, long, veryLong],
    ];
    const param_converter = [
      [
        noneLabel,
        "",
        "",
        "",
        "",
        slow,
        "",
        "",
        "",
        "",
        fast,
        "",
        "",
        "",
        "",
        fastPlus,
        "",
        "",
        "",
        "",
        fastest,
      ],
      [noneLabel, short, medium, long, veryLong],
    ];

    return set_discrete_range_window_list(
      modal_prefix,
      params,
      params_option,
      param_converter,
      range_props,
      set_range_props,
      set_ship_spec_modal,
      shipSortState,
      "ship",
    );
  };

  const table_line_element = (ship_id: number, index: number) => {
    const data_set = store_ship_data_set()[ship_id];
    const ship = data_set.ship;
    const mst_ship = data_set.mst_ship;
    const slot_item_map = data_set.slot_items;
    const mst_slot_item_map = data_set.mst_slot_items;
    const mst_stype = mst_ship
      ? mst_stypes.mst_stypes[mst_ship.stype]
      : undefined;
    return (
      <tr class="flex table_hover rounded bg-base-100">
        <th class="px-0 w-10 shrink-0 flex items-center rounded-l bg-base-100 z-[2] sticky left-0">
          <span class="flex-1" />
          {index + 1}
          <div class="w-[10px]" />
        </th>
        <td class="w-40 shrink-0 overflow-x-clip bg-base-100 sticky left-10 z-[2] border-r border-base-300">
          <div class="flex items-center gap-1 min-w-0">
            <div class="min-w-0 flex-1 overflow-x-clip">
              {/* <ShipNameComponent ship_id={Number(ship_id)} /> */}
              <ComponentShipModal
                mst_ship={mst_ship}
                ship={ship}
                name_flag={true}
                size="xs"
                color=""
                mst_slot_items={mst_slot_item_map}
                slot_items={slot_item_map}
              />
            </div>
            {/* Reflects latest Ships snapshot; real-time api_req_hensei/lock sync is tracked in kcs-api-ui-realtime-sync-plan-2026-12-19.md (Phase 2). */}
            <Show when={(ship?.locked ?? 0) !== 0}>
              <span
                class="shrink-0 text-base-content/60"
                title={t("spec.locked")}
                aria-label={t("spec.locked")}
              >
                <IconLock class="h-3 w-3" />
              </span>
            </Show>
          </div>
        </td>
        <Show when={check_ship_property["Ship Type"]}>
          <td class="w-[88px] shrink-0 flex items-center truncate">
            {mst_stype?.name}
          </td>
        </Show>
        <Show when={check_ship_property["Level"]}>
          <td class="w-12 shrink-0 flex items-center justify-center tabular-nums">
            {ship?.lv}
          </td>
        </Show>
        <Show when={check_ship_property["Durability"]}>
          <td class="w-[72px] shrink-0 flex items-center justify-center tabular-nums">
            {ship?.maxhp}
          </td>
        </Show>
        <Show when={check_ship_property["Firepower"]}>
          <td class="w-[72px] shrink-0 flex items-center justify-center tabular-nums">
            {ship?.karyoku ? ship.karyoku[0] : undefined}
          </td>
        </Show>
        <Show when={check_ship_property["Torpedo"]}>
          <td class="w-16 shrink-0 flex items-center justify-center tabular-nums">
            {ship?.raisou ? ship.raisou[0] : undefined}
          </td>
        </Show>
        <Show when={check_ship_property["Anti-Air"]}>
          <td class="w-16 shrink-0 flex items-center justify-center tabular-nums">
            {ship?.taiku ? ship.taiku[0] : undefined}
          </td>
        </Show>
        <Show when={check_ship_property["Speed"]}>
          <td class="w-14 shrink-0 flex items-center justify-center whitespace-nowrap">
            {speed_label(ship?.soku)}
          </td>
        </Show>
        <Show when={check_ship_property["Armor"]}>
          <td class="w-14 shrink-0 flex items-center justify-center tabular-nums">
            {ship?.soukou ? ship.soukou[0] : undefined}
          </td>
        </Show>
        <Show when={check_ship_property["Evasion"]}>
          <td class="w-16 shrink-0 flex items-center justify-center tabular-nums">
            {ship?.kaihi ? ship.kaihi[0] : undefined}
          </td>
        </Show>
        <Show when={check_ship_property["Anti-Submarine"]}>
          <td class="w-24 shrink-0 flex items-center justify-center tabular-nums">
            {ship?.taisen ? ship.taisen[0] : undefined}
          </td>
        </Show>
        <Show when={check_ship_property["Luck"]}>
          <td class="w-12 shrink-0 flex items-center justify-center tabular-nums">
            {ship?.lucky ? ship.lucky[0] : undefined}
          </td>
        </Show>
        <Show when={check_ship_property["Aircraft installed"]}>
          <td class="w-28 shrink-0 flex items-center justify-center tabular-nums">
            {mst_ship?.maxeq
              ? mst_ship.maxeq.reduce((a, b) => a + b, 0)
              : undefined}
          </td>
        </Show>
        <Show when={check_ship_property["Reconnaissance"]}>
          <td class="w-24 shrink-0 flex items-center justify-center tabular-nums">
            {ship?.sakuteki ? ship.sakuteki[0] : undefined}
          </td>
        </Show>
        <Show when={check_ship_property["Range"]}>
          <td class="w-20 shrink-0 flex items-center justify-center whitespace-nowrap">
            {range_label(ship?.leng)}
          </td>
        </Show>
        <td class="w-9 shrink-0 p-0" aria-hidden="true" />
      </tr>
    );
  };

  const table_header = (controller: SpecTableScrollController) => {
    const modal_prefix = "ship_spec_modal";
    const sort_window_elements = sort_window(
      ship_properties,
      modal_prefix,
      set_order,
      set_set_order,
      set_sort,
      set_set_sort,
      set_ship_spec_modal,
    );
    const search_name_window_element = search_name_window(
      "Ship Name",
      modal_prefix,
      check_name,
      search_name,
      set_search_name,
      cal_search_name,
      set_ship_spec_modal,
    );
    const set_ship_type_window_element = set_type_window(
      "Ship Type",
      modal_prefix,
      check_stype,
      set_check_stype,
      set_stype,
      set_categorize,
      set_ship_spec_modal,
    );
    const set_range_window_elements = set_range_window(modal_prefix);
    const set_discrete_range_window_elements =
      set_discrete_range_window(modal_prefix);
    return (
      <thead>
        <tr class="flex items-stretch">
          <th class="w-10 shrink-0 flex justify-center bg-base-100 z-[20] sticky left-0">
            {sort_window_elements}
          </th>
          <th class="w-40 shrink-0 bg-base-100 z-[15] sticky left-10 flex items-center justify-between gap-1">
            <div class="shrink-0">{search_name_window_element}</div>
            <SpecScrollArrowButton
              direction="left"
              disabled={!controller.canScrollLeft()}
              ariaLabel="Scroll table columns left"
              dataRole="header-left"
              divider="right"
              class="-mr-2"
              onClick={() => controller.scrollBy(-1)}
            />
          </th>
          <Show when={check_ship_property["Ship Type"]}>
            <th class="w-[88px] shrink-0">{set_ship_type_window_element}</th>
          </Show>
          <Show when={check_ship_property["Level"]}>
            <th class="w-12 shrink-0 justify-center">
              {set_range_window_elements["Level"]}
            </th>
          </Show>
          <Show when={check_ship_property["Durability"]}>
            <th class="w-[72px] shrink-0 justify-center">
              {set_range_window_elements["Durability"]}
            </th>
          </Show>
          <Show when={check_ship_property["Firepower"]}>
            <th class="w-[72px] shrink-0 justify-center">
              {set_range_window_elements["Firepower"]}
            </th>
          </Show>
          <Show when={check_ship_property["Torpedo"]}>
            <th class="w-16 shrink-0 justify-center">
              {set_range_window_elements["Torpedo"]}
            </th>
          </Show>
          <Show when={check_ship_property["Anti-Air"]}>
            <th class="w-16 shrink-0 justify-center">
              {set_range_window_elements["Anti-Air"]}
            </th>
          </Show>
          <Show when={check_ship_property["Speed"]}>
            <th class="w-14 shrink-0 justify-center">
              {set_discrete_range_window_elements["Speed"]}
            </th>
          </Show>
          <Show when={check_ship_property["Armor"]}>
            <th class="w-14 shrink-0 justify-center">
              {set_range_window_elements["Armor"]}
            </th>
          </Show>
          <Show when={check_ship_property["Evasion"]}>
            <th class="w-16 shrink-0 justify-center">
              {set_range_window_elements["Evasion"]}
            </th>
          </Show>
          <Show when={check_ship_property["Anti-Submarine"]}>
            <th class="w-24 shrink-0 justify-center">
              {set_range_window_elements["Anti-Submarine"]}
            </th>
          </Show>
          <Show when={check_ship_property["Luck"]}>
            <th class="w-12 shrink-0 justify-center">
              {set_range_window_elements["Luck"]}
            </th>
          </Show>
          <Show when={check_ship_property["Aircraft installed"]}>
            <th class="w-28 shrink-0 justify-center">
              {set_range_window_elements["Aircraft installed"]}
            </th>
          </Show>
          <Show when={check_ship_property["Reconnaissance"]}>
            <th class="w-24 shrink-0 justify-center">
              {set_range_window_elements["Reconnaissance"]}
            </th>
          </Show>
          <Show when={check_ship_property["Range"]}>
            <th class="w-20 shrink-0 justify-center">
              {set_discrete_range_window_elements["Range"]}
            </th>
          </Show>
          <th class="w-9 shrink-0 p-0" aria-hidden="true" />
        </tr>
      </thead>
    );
  };

  const categorizedScroll = createSpecTableScrollController(ship_spec_modal);
  const uncategorizedScroll = createSpecTableScrollController(ship_spec_modal);

  const categorized_ship_rows = createMemo(() =>
    buildVisibleSpecRows(
      categorized_ships_keys()[set_stype()] ?? [],
      filtered_ships(),
    ),
  );
  const uncategorized_ship_rows = createMemo(() =>
    buildVisibleSpecRows(sorted_ship_keys(), filtered_ships()),
  );

  createEffect(() => {
    Object.values(check_ship_property);
    set_categorize();
    set_stype();
    categorized_ship_rows();
    uncategorized_ship_rows();
    categorizedScroll.refreshEdges();
    uncategorizedScroll.refreshEdges();
  });

  const cal_search_name = (search_name: string) => {
    const tmp_name: { [key: number]: boolean } = {};
    Object.entries(ships.ships).forEach(([ship_id, ship]) => {
      const mst_ship = ship?.ship_id
        ? mst_ships.mst_ships[ship.ship_id]
        : undefined;
      tmp_name[Number(ship_id)] = mst_ship
        ? mst_ship.name.indexOf(search_name) !== -1
        : false;
    });
    set_check_name(tmp_name);
  };

  const wrap_select_properties_window = () =>
    select_properties_window(
      "ship_spec_modal",
      check_ship_property,
      set_check_ship_property,
      set_ship_spec_modal,
    );

  return (
    <div class="h-full flex flex-col min-h-0 flex-1">
      <div class="bg-base-100 z-[4] shrink-0">
        <div class="h-2" />
        <div class="px-2 py-1 text-xs flex flex-wrap items-center">
          <div class="px-4 flex-none text-sm w-56">
            {t("spec.ship_table_title")}
          </div>
          <div class="divider divider-horizontal mr-0 ml-0 flex-none" />
          <div class="flex flex-nowrap items-center">
            {wrap_select_properties_window()}
            <div class="divider divider-horizontal mr-0 ml-0 flex-none" />
            <label class="inline-flex items-center gap-2 cursor-pointer h-6 px-1.5 rounded hover:bg-base-200/60 select-none">
              <input
                type="checkbox"
                checked={set_categorize()}
                class="toggle toggle-xs toggle-primary"
                onClick={(e) => set_set_categorize(e.currentTarget.checked)}
              />
              <span class="text-xs leading-none">
                {t("spec.categorized")}
              </span>
            </label>
          </div>
        </div>
      </div>
      <Switch>
        <Match when={set_categorize()}>
          <CategoryTabStrip
            radioName="ship_specification_table_tab"
            categories={() => Object.keys(categorized_ships_keys())}
            hasItems={(stype_name) =>
              (categorized_ships_keys()[stype_name]?.length ?? 0) != 0
            }
            activeCategory={set_stype}
            onSelect={(stype_name) => set_set_stype(stype_name)}
            modalOpen={ship_spec_modal}
          />
          <div class="w-full flex flex-col flex-1 min-h-0 border-t border-base-300">
            <SpecTableHeaderBar
              controller={categorizedScroll}
              tableWidth={table_width}
            >
              {table_header(categorizedScroll)}
            </SpecTableHeaderBar>
            <div
              ref={categorizedScroll.bindVListWrapper}
              class="w-full flex-1 min-h-0"
            >
              <SpecTableVirtualList
                rows={categorized_ship_rows}
                tableWidth={table_width}
                renderRow={table_line_element}
              />
            </div>
          </div>
        </Match>
        <Match when={!set_categorize()}>
          <div class="w-full flex flex-col flex-1 min-h-0">
            <SpecTableHeaderBar
              controller={uncategorizedScroll}
              tableWidth={table_width}
            >
              {table_header(uncategorizedScroll)}
            </SpecTableHeaderBar>
            <div
              ref={uncategorizedScroll.bindVListWrapper}
              class="w-full flex-1 min-h-0"
            >
              <SpecTableVirtualList
                rows={uncategorized_ship_rows}
                tableWidth={table_width}
                renderRow={table_line_element}
              />
            </div>
          </div>
        </Match>
      </Switch>
    </div>
  );
}
