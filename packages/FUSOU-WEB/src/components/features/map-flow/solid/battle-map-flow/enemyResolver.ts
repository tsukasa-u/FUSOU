export function parseDeckShipIds(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.filter((id): id is string => typeof id === "string" && id.length > 0);
  }
  if (typeof raw === "string" && raw.trim().length > 0) {
    const trimmed = raw.trim();
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          return parsed.filter((id): id is string => typeof id === "string" && id.length > 0);
        }
      } catch {
        // ignore and fallback
      }
    }
    return [trimmed];
  }
  return [];
}

import type {
  EnemyDeckRecord,
  EnemyShipRecord,
  EnemySlotItemRecord,
  MstShipRecord,
  MstSlotItemRecord,
} from "./types";
import {
  battleRowIndexForSort,
  formatWeaponIconTypeName,
} from "@/features/battles/helpers";
import { bannerUrl } from "@/features/simulator/equip-calc";

type EnemyEquipment = {
  mstSlotitemId: number | null;
  name: string;
  iconType: number | null;
};

type EnemyShipDetails = {
  mstShipId: number | null;
  name: string;
  bannerUrl: string;
  karyoku: number | null;
  raisou: number | null;
  taiku: number | null;
  soukou: number | null;
  equipments: EnemyEquipment[];
};

type EnemyFleetDetails = {
  signature: string;
  ships: EnemyShipDetails[];
  count: number;
};

export function buildEnemyDeckResolver(
  enemyDecks: EnemyDeckRecord[],
  enemyShips: EnemyShipRecord[],
  mstShips: MstShipRecord[],
) {
  const deckById = new Map(enemyDecks.map((d) => [d.uuid, d]));
  const shipsByGroupId = new Map<string, EnemyShipRecord[]>();
  for (const ship of enemyShips) {
    const group = shipsByGroupId.get(ship.uuid);
    if (group) {
      group.push(ship);
    } else {
      shipsByGroupId.set(ship.uuid, [ship]);
    }
  }
  for (const group of shipsByGroupId.values()) {
    group.sort(
      (a, b) => battleRowIndexForSort(a.index) - battleRowIndexForSort(b.index),
    );
  }
  const mstById = new Map(mstShips.map((s) => [s.id, s.name]));

  return (deckId?: string | null): string => {
    if (!deckId) return "-";
    const deck = deckById.get(deckId);
    if (!deck?.ship_ids) return "敵艦隊";

    const names: string[] = [];
    for (const shipUuid of parseDeckShipIds(deck.ship_ids)) {
      const groupShips = shipsByGroupId.get(shipUuid) || [];
      for (const ship of groupShips) {
        const mstId = ship?.mst_ship_id;
        if (!mstId) continue;
        names.push(mstById.get(mstId) ?? `艦ID:${mstId}`);
      }
    }

    if (names.length === 0) return "敵艦隊";
    const uniq = [...new Set(names)];
    const head = uniq.slice(0, 3).join(" / ");
    return uniq.length > 3 ? `${head} +${uniq.length - 3}` : head;
  };
}

export function buildEnemyFleetResolver(
  enemyDecks: EnemyDeckRecord[],
  enemyShips: EnemyShipRecord[],
  enemySlotItems: EnemySlotItemRecord[],
  mstShips: MstShipRecord[],
  mstSlotItems: MstSlotItemRecord[],
) {
  const deckById = new Map(enemyDecks.map((d) => [d.uuid, d]));
  const shipsByGroupId = new Map<string, EnemyShipRecord[]>();
  for (const ship of enemyShips) {
    const group = shipsByGroupId.get(ship.uuid);
    if (group) {
      group.push(ship);
    } else {
      shipsByGroupId.set(ship.uuid, [ship]);
    }
  }
  for (const group of shipsByGroupId.values()) {
    group.sort(
      (a, b) => battleRowIndexForSort(a.index) - battleRowIndexForSort(b.index),
    );
  }
  const mstById = new Map(mstShips.map((s) => [s.id, s.name]));
  const slotItemsByGroupId = new Map<string, EnemySlotItemRecord[]>();
  for (const slotItem of enemySlotItems) {
    const group = slotItemsByGroupId.get(slotItem.uuid);
    if (group) {
      group.push(slotItem);
    } else {
      slotItemsByGroupId.set(slotItem.uuid, [slotItem]);
    }
  }
  for (const group of slotItemsByGroupId.values()) {
    group.sort(
      (a, b) => battleRowIndexForSort(a.index) - battleRowIndexForSort(b.index),
    );
  }
  const mstSlotItemById = new Map(mstSlotItems.map((item) => [item.id, item]));



  const signatureOf = (ships: EnemyFleetDetails["ships"]): string =>
    ships
      .map((ship) => {
        const equipSig = ship.equipments
          .map((equip) =>
            equip.mstSlotitemId !== null
              ? String(equip.mstSlotitemId)
              : `icon:${equip.iconType ?? "?"}`,
          )
          .join(",");
        return `${ship.mstShipId ?? 0}:${ship.karyoku ?? "?"}:${ship.raisou ?? "?"}:${ship.taiku ?? "?"}:${ship.soukou ?? "?"}:${equipSig}`;
      })
      .join("|");

  return (deckId?: string | null): EnemyFleetDetails => {
    if (!deckId) {
      return {
        signature: "none",
        ships: [],
        count: 0,
      };
    }

    const deck = deckById.get(deckId);
    if (!deck?.ship_ids) {
      const fallbackName = "敵艦隊";
      return {
        signature: fallbackName,
        ships: [
          {
            mstShipId: null,
            name: fallbackName,
            bannerUrl: "",
            karyoku: null,
            raisou: null,
            taiku: null,
            soukou: null,
            equipments: [],
          },
        ],
        count: 0,
      };
    }

    const ships: EnemyFleetDetails["ships"] = [];
    for (const shipGroupId of parseDeckShipIds(deck.ship_ids)) {
      const groupShips = shipsByGroupId.get(shipGroupId) || [];
      for (const shipData of groupShips) {
        const mstId = shipData.mst_ship_id ?? null;
        const shipName = mstId
          ? (mstById.get(mstId) ?? `艦ID:${mstId}`)
          : "敵艦";
        const slotGroupId =
          typeof shipData.slot === "string" ? shipData.slot : null;
        const slotRecords = slotGroupId
          ? slotItemsByGroupId.get(slotGroupId) || []
          : [];
        const equipments = slotRecords
          .filter(
            (slot) =>
              (slot.mst_slotitem_id ?? -1) > 0 || (slot.icon_type ?? -1) > 0,
          )
          .map((slot) => {
            if ((slot.mst_slotitem_id ?? -1) > 0) {
              const slotItemId = slot.mst_slotitem_id!;
              const mstSlotItem = mstSlotItemById.get(slotItemId);
              const typeArray = mstSlotItem?.type;
              const iconType =
                Array.isArray(typeArray) && typeArray.length >= 4
                  ? typeof typeArray[3] === "number"
                    ? typeArray[3]
                    : null
                  : null;
              return {
                mstSlotitemId: slotItemId,
                name: mstSlotItem?.name ?? `装備ID:${slotItemId}`,
                iconType,
              };
            }
            const iconType = slot.icon_type ?? null;
            return {
              mstSlotitemId: null,
              name: formatWeaponIconTypeName(iconType),
              iconType,
            };
          });

        ships.push({
          mstShipId: mstId,
          name: shipName,
          bannerUrl: mstId ? bannerUrl(mstId, { f: "auto" }) : "",
          karyoku: shipData.karyoku ?? null,
          raisou: shipData.raisou ?? null,
          taiku: shipData.taiku ?? null,
          soukou: shipData.soukou ?? null,
          equipments,
        });
      }
    }

    if (ships.length === 0) {
      const fallbackName = "敵艦隊";
      return {
        signature: fallbackName,
        ships: [
          {
            mstShipId: null,
            name: fallbackName,
            bannerUrl: "",
            karyoku: null,
            raisou: null,
            taiku: null,
            soukou: null,
            equipments: [],
          },
        ],
        count: 0,
      };
    }

    return {
      signature: signatureOf(ships),
      ships,
      count: 0,
    };
  };
}
