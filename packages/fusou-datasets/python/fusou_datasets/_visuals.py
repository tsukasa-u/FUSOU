"""
fusou_datasets._visuals
~~~~~~~~~~~~~~~~~~~~~~~

Deterministic client-side visual derivation helpers matching KanColle's
``main.js`` presentation logic.

Why a helper instead of Avro DB columns?
  Anti-aircraft visual effects (types 1..6: machine gun / AA radar, high-angle
  gun, 12cm rocket launcher, AA rocket barrage Kai Ni, Type 3 Shell, combined)
  are 100% deterministic functions of own-fleet ship/slot master metadata and
  Stage 3 damage — the KanColle server sends NO separate API flag for them.
  Computing them via this helper avoids redundant Avro storage bloat and keeps
  verification workflows resilient to master-table updates.
"""

from __future__ import annotations

import math
from typing import Any, Dict, Iterable, List, Mapping, Optional, Sequence

import pandas as pd

# Matches main.js _isHunshinhouShipType (deobfuscated.js L210744-210746):
# 6=CAV, 7=CVL, 10=BBV, 11=CV, 16=AV, 18=CVB
DANMAKU_ELIGIBLE_STYPES = frozenset({6, 7, 10, 11, 16, 18})

# Equipment master IDs / types / icons matching main.js _getAntiAircraftAbility
# (deobfuscated.js L210698-210743).
FUNSHINHOU_KAI2_MST_ID = 274  # 12cm30連装噴進砲改二
FUNSHINHOU_MST_ID = 51        # 12cm30連装噴進砲
SANSHIKI_EQUIP_TYPE = 18      # EquipType._18_SANSHIKI_DAN (api_type[2])
AA_GUN_EQUIP_TYPE = 21        # EquipType._21_TAIKU_KIJU (api_type[2])
HIGH_ANGLE_ICON_TYPE = 16     # High-angle gun icon (api_type[3])
RADAR_ICON_TYPE = 11          # Radar icon (api_type[3])

AA_VISUAL_COLUMNS: tuple[str, ...] = (
    "aa_visual_type",
    "aa_visual_label",
    "can_show_danmaku",
    "can_show_sanshiki",
)

AA_VISUAL_LABELS: Dict[int, str] = {
    0: "none",
    1: "aa_gun_or_radar",
    2: "high_angle_gun",
    3: "rocket_launcher",
    4: "rocket_barrage_kai2",
    5: "type3_shell",
    6: "type3_shell_and_rocket_barrage_kai2",
}


def _safe_int(val: Any) -> Optional[int]:
    if val is None or (isinstance(val, float) and math.isnan(val)):
        return None
    try:
        return int(val)
    except (TypeError, ValueError):
        return None


def _extract_equip_fields(item: Mapping[str, Any]) -> tuple[Optional[int], Optional[int], Optional[int], int]:
    """Return ``(mst_id, equip_type, icon_type, tyku)`` from a slot item dict."""
    mst_id = _safe_int(item.get("mst_id", item.get("id", item.get("mst_slotitem_id"))))
    raw_type = item.get("type")
    equip_type = _safe_int(item.get("equip_type", item.get("equipType")))
    icon_type = _safe_int(item.get("icon_type", item.get("iconType")))
    if raw_type is not None and not isinstance(raw_type, (str, bytes)):
        try:
            seq = list(raw_type)
            if equip_type is None and len(seq) > 2:
                equip_type = _safe_int(seq[2])
            if icon_type is None and len(seq) > 3:
                icon_type = _safe_int(seq[3])
        except TypeError:
            pass
    tyku = _safe_int(item.get("tyku", item.get("taiku"))) or 0
    return mst_id, equip_type, icon_type, tyku


def classify_ship_aa_visual_type(
    stype: Optional[int],
    slot_items: Iterable[Mapping[str, Any]],
    *,
    nowhp: Optional[int] = None,
    escaped: bool = False,
) -> int:
    """
    Classify a ship's client-side AA visual effect type (0..6) matching
    ``main.js`` ``_getAntiAircraftAbility`` (``deobfuscated.js`` L210698-210746).

    Priority order:
      - ``6``: Type 3 Shell (``equip_type == 18``) AND 12cm Rocket Launcher Kai 2
        (``mst_id == 274``) on an eligible ship type (``stype in {6,7,10,11,16,18}``).
      - ``5``: Type 3 Shell (``equip_type == 18``).
      - ``4``: 12cm Rocket Launcher Kai 2 (``mst_id == 274``) on an eligible ship type.
      - ``3``: 12cm 30-tube Rocket Launcher (``mst_id == 51``).
      - ``2``: High-angle gun (``icon_type == 16``).
      - ``1``: AA machine gun (``equip_type == 21``) OR AA radar
        (``icon_type == 11`` and ``tyku > 0``).
      - ``0``: Sunk (``nowhp <= 0``), escaped, or no matching AA visual equipment.

    Args:
        stype: Ship type ID (``mst_ships.stype``).
        slot_items: Iterable of master equipment mappings for all equipped slots
            (including ``slot_ex``). Each mapping may contain ``id``/``mst_id``,
            ``type`` (list where ``[2]=equipType, [3]=iconType``) or explicit
            ``equip_type``/``icon_type``, and ``tyku``/``taiku``.
        nowhp: Optional current HP; if ``<= 0``, returns ``0`` (sunk).
        escaped: Whether the ship has retreated (``isTaihi() == 1``); if True, returns ``0``.

    Returns:
        Integer visual type code in ``0..6``.
    """
    if escaped or (nowhp is not None and nowhp <= 0):
        return 0

    mst_ids: set[int] = set()
    equip_types: set[int] = set()
    icon_types: set[int] = set()
    has_aa_radar = False

    for item in slot_items:
        if item is None:
            continue
        mst_id, equip_type, icon_type, tyku = _extract_equip_fields(item)
        if mst_id is not None:
            mst_ids.add(mst_id)
        if equip_type is not None:
            equip_types.add(equip_type)
        if icon_type is not None:
            icon_types.add(icon_type)
        if icon_type == RADAR_ICON_TYPE and tyku > 0:
            has_aa_radar = True

    is_danmaku_ship = (
        FUNSHINHOU_KAI2_MST_ID in mst_ids
        and stype is not None
        and int(stype) in DANMAKU_ELIGIBLE_STYPES
    )
    has_sanshiki = SANSHIKI_EQUIP_TYPE in equip_types

    if has_sanshiki:
        return 6 if is_danmaku_ship else 5
    if is_danmaku_ship:
        return 4
    if FUNSHINHOU_MST_ID in mst_ids:
        return 3
    if HIGH_ANGLE_ICON_TYPE in icon_types:
        return 2
    if AA_GUN_EQUIP_TYPE in equip_types or has_aa_radar:
        return 1
    return 0


def resolve_air_damage_aa_banner(
    aa_visual_type: int,
    stage3_damage: Optional[float] = 0.0,
    *,
    has_enemy_planes: bool = True,
) -> Dict[str, bool]:
    """
    Determine whether ``main.js`` shows the AA Rocket Barrage (``showDanmaku``)
    or Type 3 Shell (``showSanshiki``) banner and suppresses the Stage 3
    ``"MISS"`` text (``deobfuscated.js`` L229553-229560 & L229979-229984).

    Important verification caveat:
      In ``main.js``, ``showDanmaku`` triggers whenever ``aa_visual_type in (4, 6)``
      and ``floor(stage3_damage) <= 0`` during an enemy air attack
      (``plane_from_e`` non-empty), even if the ship was not targeted or naturally
      dodged. ``showSanshiki`` triggers unconditionally for ``aa_visual_type == 5``
      (and when ``floor(stage3_damage) > 0`` for ``aa_visual_type == 6``) as a
      purely cosmetic animation independent of shootdown results.

    Args:
        aa_visual_type: Value returned by :func:`classify_ship_aa_visual_type`.
        stage3_damage: Stage 3 damage value for the ship (``None`` treated as ``0``).
        has_enemy_planes: Whether ``e_plane_from`` is non-empty for this air attack.

    Returns:
        Dictionary with boolean keys ``show_danmaku``, ``show_sanshiki``,
        and ``suppress_miss_text``.
    """
    if not has_enemy_planes:
        return {
            "show_danmaku": False,
            "show_sanshiki": False,
            "suppress_miss_text": False,
        }

    if stage3_damage is None or pd.isna(stage3_damage):
        dmg_floor = 0
    else:
        dmg_floor = math.floor(float(stage3_damage))
    is_danmaku_eligible = aa_visual_type in (4, 6)
    show_danmaku = is_danmaku_eligible and dmg_floor <= 0
    show_sanshiki = (not show_danmaku) and (aa_visual_type in (5, 6))
    return {
        "show_danmaku": show_danmaku,
        "show_sanshiki": show_sanshiki,
        "suppress_miss_text": show_danmaku,
    }


def derive_aa_visual_effects(
    own_ship_df: pd.DataFrame,
    own_slotitem_df: pd.DataFrame,
    mst_ship_df: pd.DataFrame,
    mst_slotitem_df: pd.DataFrame,
    *,
    escaped_ship_indices: Optional[Sequence[int]] = None,
) -> pd.DataFrame:
    """
    Derive deterministic client-side AA visual effect types (0..6) for every
    ship row in ``own_ship_df`` using ``own_slotitem``, ``mst_ships``, and
    ``mst_slot_items`` tables loaded via :func:`fusou_datasets.load`.

    Args:
        own_ship_df: DataFrame from ``own_ship`` table (needs ``uuid``, ``index``,
            ``ship_id``, ``slot``, optional ``slot_ex``, optional ``nowhp``).
        own_slotitem_df: DataFrame from ``own_slotitem`` table (needs ``uuid``,
            ``mst_slotitem_id``).
        mst_ship_df: DataFrame from ``mst_ships`` master table (needs ``id``, ``stype``).
        mst_slotitem_df: DataFrame from ``mst_slot_items`` master table (needs
            ``id``, ``type``, ``tyku``).
        escaped_ship_indices: Optional collection of 0-based ``index`` values
            that have retreated from battle.

    Returns:
        DataFrame aligned to ``own_ship_df`` with columns:
        ``uuid``, ``index``, ``ship_id``, ``stype``, ``aa_visual_type``,
        ``aa_visual_label``, ``can_show_danmaku``, ``can_show_sanshiki``.
    """
    escaped_set = set(escaped_ship_indices or ())

    # Index master tables
    stype_by_ship_id: Dict[int, int] = {}
    if not mst_ship_df.empty:
        for row in mst_ship_df[["id", "stype"]].itertuples(index=False):
            sid = _safe_int(row.id)
            st = _safe_int(row.stype)
            if sid is not None and st is not None:
                stype_by_ship_id[sid] = st

    mst_slot_by_id: Dict[int, Dict[str, Any]] = {}
    if not mst_slotitem_df.empty:
        tyku_col = "tyku" if "tyku" in mst_slotitem_df.columns else "taiku"
        cols = ["id", "type"] + ([tyku_col] if tyku_col in mst_slotitem_df.columns else [])
        for row in mst_slotitem_df[cols].itertuples(index=False):
            mid = _safe_int(row[0])
            if mid is None:
                continue
            mst_slot_by_id[mid] = {
                "id": mid,
                "type": row[1],
                "tyku": row[2] if len(row) > 2 else 0,
            }

    def _normalize_group_key(val: Any) -> Optional[str]:
        if val is None or pd.isna(val):
            return None
        if isinstance(val, (bytes, bytearray)):
            s = val.decode("utf-8", errors="ignore").strip()
        else:
            s = str(val).strip()
        return s if s else None

    # Group own_slotitem by slot group UUID
    slots_by_group: Dict[str, List[int]] = {}
    if not own_slotitem_df.empty:
        for row in own_slotitem_df[["uuid", "mst_slotitem_id"]].itertuples(index=False):
            key = _normalize_group_key(row.uuid)
            if key is None:
                continue
            mid = _safe_int(row.mst_slotitem_id)
            if mid is not None and mid > 0:
                slots_by_group.setdefault(key, []).append(mid)

    has_slot_ex = "slot_ex" in own_ship_df.columns
    has_nowhp = "nowhp" in own_ship_df.columns

    records: List[Dict[str, Any]] = []
    for row in own_ship_df.itertuples(index=False):
        ship_id = _safe_int(getattr(row, "ship_id", None))
        ship_index = _safe_int(getattr(row, "index", None))
        stype = stype_by_ship_id.get(ship_id) if ship_id is not None else None
        nowhp = _safe_int(getattr(row, "nowhp", None)) if has_nowhp else None

        equipped_ids: List[int] = []
        slot_key = _normalize_group_key(getattr(row, "slot", None))
        if slot_key is not None:
            equipped_ids.extend(slots_by_group.get(slot_key, ()))

        if has_slot_ex:
            slot_ex_val = getattr(row, "slot_ex", None)
            slot_ex_key = _normalize_group_key(slot_ex_val)
            if slot_ex_key is not None:
                if slot_ex_key in slots_by_group:
                    equipped_ids.extend(slots_by_group[slot_ex_key])
                else:
                    ex_id = _safe_int(slot_ex_val)
                    if ex_id is not None and ex_id > 0:
                        equipped_ids.append(ex_id)

        items = [mst_slot_by_id[mid] for mid in equipped_ids if mid in mst_slot_by_id]
        aa_type = classify_ship_aa_visual_type(
            stype,
            items,
            nowhp=nowhp,
            escaped=(ship_index in escaped_set if ship_index is not None else False),
        )
        records.append(
            {
                "uuid": getattr(row, "uuid", None),
                "index": ship_index,
                "ship_id": ship_id,
                "stype": stype,
                "aa_visual_type": aa_type,
                "aa_visual_label": AA_VISUAL_LABELS.get(aa_type, "none"),
                "can_show_danmaku": aa_type in (4, 6),
                "can_show_sanshiki": aa_type in (5, 6),
            }
        )

    return pd.DataFrame(
        records,
        columns=[
            "uuid",
            "index",
            "ship_id",
            "stype",
            "aa_visual_type",
            "aa_visual_label",
            "can_show_danmaku",
            "can_show_sanshiki",
        ],
    )


def attach_aa_visual_effects(
    own_ship_df: pd.DataFrame,
    own_slotitem_df: pd.DataFrame,
    mst_ship_df: pd.DataFrame,
    mst_slotitem_df: pd.DataFrame,
    *,
    escaped_ship_indices: Optional[Sequence[int]] = None,
) -> pd.DataFrame:
    """
    Return a copy of ``own_ship_df`` enriched with ``aa_visual_type``,
    ``aa_visual_label``, ``can_show_danmaku``, and ``can_show_sanshiki``.
    """
    enriched = own_ship_df.copy()
    if own_ship_df.empty:
        enriched["aa_visual_type"] = pd.Series(dtype="int64")
        enriched["aa_visual_label"] = pd.Series(dtype="object")
        enriched["can_show_danmaku"] = pd.Series(dtype="bool")
        enriched["can_show_sanshiki"] = pd.Series(dtype="bool")
        return enriched

    derived = derive_aa_visual_effects(
        own_ship_df,
        own_slotitem_df,
        mst_ship_df,
        mst_slotitem_df,
        escaped_ship_indices=escaped_ship_indices,
    )
    for col in AA_VISUAL_COLUMNS:
        enriched[col] = derived[col].to_numpy()
    return enriched
