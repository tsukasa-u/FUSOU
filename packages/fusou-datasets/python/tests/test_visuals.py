"""Tests for deterministic client-side AA visual effect derivation helpers."""

import pandas as pd

import fusou_datasets as fd
from fusou_datasets._visuals import (
    AA_VISUAL_LABELS,
    DANMAKU_ELIGIBLE_STYPES,
    classify_ship_aa_visual_type,
    derive_aa_visual_effects,
    resolve_air_damage_aa_banner,
)


def _item(mst_id: int, equip_type: int, icon_type: int, tyku: int = 0) -> dict:
    return {
        "id": mst_id,
        "type": [0, 0, equip_type, icon_type, 0],
        "tyku": tyku,
    }


def test_classify_ship_aa_visual_type_priority_matches_main_js():
    sanshiki = _item(35, equip_type=18, icon_type=18, tyku=5)
    funshin_kai2 = _item(274, equip_type=21, icon_type=15, tyku=8)
    funshin = _item(51, equip_type=21, icon_type=15, tyku=2)
    high_angle = _item(122, equip_type=1, icon_type=16, tyku=10)
    aa_gun = _item(39, equip_type=21, icon_type=15, tyku=6)
    aa_radar = _item(27, equip_type=12, icon_type=11, tyku=2)
    surface_radar = _item(28, equip_type=12, icon_type=11, tyku=0)

    # Type 6: Type 3 Shell + Funshinhou Kai 2 on eligible ship (BBV=10)
    assert classify_ship_aa_visual_type(10, [sanshiki, funshin_kai2]) == 6
    # Type 5: Type 3 Shell + Funshinhou Kai 2 on ineligible ship (BB=9) -> falls back to Type 3 Shell
    assert classify_ship_aa_visual_type(9, [sanshiki, funshin_kai2]) == 5
    # Type 5: Type 3 Shell alone
    assert classify_ship_aa_visual_type(9, [sanshiki, high_angle]) == 5
    # Type 4: Funshinhou Kai 2 alone on all 6 eligible ship types
    for stype in DANMAKU_ELIGIBLE_STYPES:
        assert classify_ship_aa_visual_type(stype, [funshin_kai2]) == 4
    # Ineligible ship with Funshinhou Kai 2 (equip_type=21) falls through to type 1 (AA machine gun)
    assert classify_ship_aa_visual_type(2, [funshin_kai2]) == 1
    # Type 3: 12cm 30-tube Rocket Launcher (mst_id=51) beats high-angle gun
    assert classify_ship_aa_visual_type(2, [funshin, high_angle]) == 3
    # Type 2: High-angle gun (icon_type=16) beats AA machine gun
    assert classify_ship_aa_visual_type(2, [high_angle, aa_gun]) == 2
    # Type 1: AA machine gun or AA radar (tyku > 0)
    assert classify_ship_aa_visual_type(2, [aa_gun]) == 1
    assert classify_ship_aa_visual_type(2, [aa_radar]) == 1
    # Type 0: Surface radar (tyku == 0) does NOT trigger AA visual
    assert classify_ship_aa_visual_type(2, [surface_radar]) == 0
    # Sunk or escaped ships always return 0
    assert classify_ship_aa_visual_type(10, [sanshiki, funshin_kai2], nowhp=0) == 0
    assert classify_ship_aa_visual_type(10, [sanshiki, funshin_kai2], escaped=True) == 0


def test_resolve_air_damage_aa_banner_matches_main_js():
    # Type 6: 0 dmg -> danmaku (suppresses MISS); >0 dmg -> sanshiki
    assert resolve_air_damage_aa_banner(6, 0.0) == {
        "show_danmaku": True,
        "show_sanshiki": False,
        "suppress_miss_text": True,
    }
    assert resolve_air_damage_aa_banner(6, 12.1) == {
        "show_danmaku": False,
        "show_sanshiki": True,
        "suppress_miss_text": False,
    }
    # Type 5: always sanshiki regardless of damage
    assert resolve_air_damage_aa_banner(5, 0.0) == {
        "show_danmaku": False,
        "show_sanshiki": True,
        "suppress_miss_text": False,
    }
    assert resolve_air_damage_aa_banner(5, 45.0) == {
        "show_danmaku": False,
        "show_sanshiki": True,
        "suppress_miss_text": False,
    }
    # Type 4: 0 dmg -> danmaku; >0 dmg -> neither
    assert resolve_air_damage_aa_banner(4, 0.0) == {
        "show_danmaku": True,
        "show_sanshiki": False,
        "suppress_miss_text": True,
    }
    assert resolve_air_damage_aa_banner(4, 5.0) == {
        "show_danmaku": False,
        "show_sanshiki": False,
        "suppress_miss_text": False,
    }
    # No enemy planes -> no banner
    assert resolve_air_damage_aa_banner(6, 0.0, has_enemy_planes=False) == {
        "show_danmaku": False,
        "show_sanshiki": False,
        "suppress_miss_text": False,
    }


def test_derive_aa_visual_effects_dataframe():
    own_ship_df = pd.DataFrame(
        [
            {"uuid": "fleet-1", "index": 0, "ship_id": 553, "slot": "slot-0", "slot_ex": "ex-0", "nowhp": 90},
            {"uuid": "fleet-1", "index": 1, "ship_id": 150, "slot": "slot-1", "slot_ex": None, "nowhp": 70},
            {"uuid": "fleet-1", "index": 2, "ship_id": 150, "slot": "slot-2", "slot_ex": None, "nowhp": 0},
        ]
    )
    own_slotitem_df = pd.DataFrame(
        [
            {"uuid": "slot-0", "mst_slotitem_id": 35},   # Type 3 Shell
            {"uuid": "ex-0", "mst_slotitem_id": 274},    # Funshinhou Kai 2 in reinforcement expansion
            {"uuid": "slot-1", "mst_slotitem_id": 122},  # 10cm High-Angle
            {"uuid": "slot-2", "mst_slotitem_id": 35},   # Sunk ship
        ]
    )
    mst_ship_df = pd.DataFrame(
        [
            {"id": 553, "stype": 10},  # Ise Kai Ni (BBV)
            {"id": 150, "stype": 2},   # Destroyer
        ]
    )
    mst_slotitem_df = pd.DataFrame(
        [
            {"id": 35, "type": [0, 0, 18, 18, 0], "tyku": 5},
            {"id": 274, "type": [0, 0, 21, 15, 0], "tyku": 8},
            {"id": 122, "type": [0, 0, 1, 16, 0], "tyku": 10},
        ]
    )

    result = fd.derive_aa_visual_effects(
        own_ship_df, own_slotitem_df, mst_ship_df, mst_slotitem_df
    )
    assert list(result["aa_visual_type"]) == [6, 2, 0]
    assert list(result["aa_visual_label"]) == [
        AA_VISUAL_LABELS[6],
        AA_VISUAL_LABELS[2],
        AA_VISUAL_LABELS[0],
    ]
    assert list(result["can_show_danmaku"]) == [True, False, False]
    assert list(result["can_show_sanshiki"]) == [True, False, False]


def _seed_own_ship_cache(tmp_path, monkeypatch, *, include_deps: bool = True, split: str = "train"):
    from fusou_datasets._cache import _save_to_cache

    monkeypatch.setitem(fd._config, "cache_dir", str(tmp_path))
    monkeypatch.setitem(fd._config, "table_version", "0.7.0")
    monkeypatch.setitem(fd._config, "period_tag", "2026-12")

    own_ship_df = pd.DataFrame(
        [
            {"uuid": "fleet-1", "index": 0, "ship_id": 553, "slot": "slot-0", "slot_ex": "ex-0", "nowhp": 90},
            {"uuid": "fleet-1", "index": 1, "ship_id": 150, "slot": "slot-1", "slot_ex": None, "nowhp": 70},
        ]
    )
    _save_to_cache("own_ship", "2026-12", "0.7.0", own_ship_df, [{"id": "s1"}], split=split)

    if include_deps:
        own_slot_df = pd.DataFrame(
            [
                {"uuid": "slot-0", "mst_slotitem_id": 35},
                {"uuid": "ex-0", "mst_slotitem_id": 274},
                {"uuid": "slot-1", "mst_slotitem_id": 122},
            ]
        )
        _save_to_cache("own_slotitem", "2026-12", "0.7.0", own_slot_df, [{"id": "sl1"}], split=split)

        master_dir = tmp_path / "master" / "0.7.0" / "2026-12"
        master_dir.mkdir(parents=True, exist_ok=True)
        pd.DataFrame([{"id": 553, "stype": 10}, {"id": 150, "stype": 2}]).to_parquet(
            master_dir / "mst_ships.parquet", index=False
        )
        pd.DataFrame(
            [
                {"id": 35, "type": [0, 0, 18, 18, 0], "tyku": 5},
                {"id": 274, "type": [0, 0, 21, 15, 0], "tyku": 8},
                {"id": 122, "type": [0, 0, 1, 16, 0], "tyku": 10},
            ]
        ).to_parquet(master_dir / "mst_slot_items.parquet", index=False)


def test_load_own_ship_auto_attaches_aa_visuals_from_cache(tmp_path, monkeypatch):
    _seed_own_ship_cache(tmp_path, monkeypatch, include_deps=True, split="train")

    df = fd.load("own_ship", offline=True, split="train")
    assert list(df["aa_visual_type"]) == [6, 2]
    assert list(df["aa_visual_label"]) == [
        AA_VISUAL_LABELS[6],
        AA_VISUAL_LABELS[2],
    ]
    assert list(df["can_show_danmaku"]) == [True, False]
    assert list(df["can_show_sanshiki"]) == [True, False]


def test_load_own_ship_opt_out_skips_aa_visuals(tmp_path, monkeypatch):
    _seed_own_ship_cache(tmp_path, monkeypatch, include_deps=False, split="train")

    df = fd.load("own_ship", offline=True, split="train", include_aa_visuals=False)
    assert "aa_visual_type" not in df.columns
    assert len(df) == 2


def test_load_own_ship_missing_deps_warns_and_returns_base_df(tmp_path, monkeypatch):
    import pytest

    _seed_own_ship_cache(tmp_path, monkeypatch, include_deps=False, split="train")

    with pytest.warns(UserWarning, match="Could not auto-attach AA visual columns"):
        df = fd.load("own_ship", offline=True, split="train")
    assert "aa_visual_type" not in df.columns
    assert list(df["ship_id"]) == [553, 150]


def test_verification_dataset_own_ship_auto_attaches_aa_visuals(tmp_path, monkeypatch):
    _seed_own_ship_cache(tmp_path, monkeypatch, include_deps=True, split="validation")

    ds = fd.VerificationDataset("own_ship", split="validation", offline=True)
    df = ds.filter(aa_visual_type=6).to_dataframe()
    assert len(df) == 1
    assert df["ship_id"].iloc[0] == 553
    assert bool(df["can_show_danmaku"].iloc[0]) is True


def test_derive_aa_visual_effects_handles_parquet_ndarray_and_multi_fleet():
    import numpy as np

    own_ship_df = pd.DataFrame(
        [
            {"uuid": "fleet-1", "index": 0, "ship_id": 553, "slot": "f1-s0", "slot_ex": "f1-ex0", "nowhp": 90},
            {"uuid": "fleet-1", "index": 1, "ship_id": 150, "slot": "f1-s1", "slot_ex": None, "nowhp": 70},
            {"uuid": "fleet-2", "index": 0, "ship_id": 553, "slot": "f2-s0", "slot_ex": None, "nowhp": 90},
            {"uuid": "fleet-2", "index": 1, "ship_id": 150, "slot": "f2-s1", "slot_ex": None, "nowhp": 70},
        ]
    )
    own_slotitem_df = pd.DataFrame(
        [
            {"uuid": "f1-s0", "mst_slotitem_id": 35},
            {"uuid": "f1-ex0", "mst_slotitem_id": 274},
            {"uuid": "f1-s1", "mst_slotitem_id": 122},
            {"uuid": "f2-s0", "mst_slotitem_id": 35},   # Type 3 Shell only (type 5)
            {"uuid": "f2-s1", "mst_slotitem_id": 27},   # AA radar (type 1)
        ]
    )
    mst_ship_df = pd.DataFrame([{"id": 553, "stype": 10}, {"id": 150, "stype": 2}])
    # Simulate PyArrow/Parquet runtime dtype: numpy.ndarray in `type` column
    mst_slotitem_df = pd.DataFrame(
        [
            {"id": 35, "type": np.array([0, 0, 18, 18, 0], dtype=np.int64), "tyku": 5},
            {"id": 274, "type": np.array([0, 0, 21, 15, 0], dtype=np.int64), "tyku": 8},
            {"id": 122, "type": np.array([0, 0, 1, 16, 0], dtype=np.int64), "tyku": 10},
            {"id": 27, "type": np.array([0, 0, 12, 11, 0], dtype=np.int64), "tyku": 2},
        ]
    )

    enriched = fd.attach_aa_visual_effects(
        own_ship_df, own_slotitem_df, mst_ship_df, mst_slotitem_df
    )
    assert list(enriched["uuid"]) == ["fleet-1", "fleet-1", "fleet-2", "fleet-2"]
    assert list(enriched["aa_visual_type"]) == [6, 2, 5, 1]
    assert list(enriched["can_show_danmaku"]) == [True, False, False, False]
    assert list(enriched["can_show_sanshiki"]) == [True, False, True, False]


def test_load_own_ship_falls_back_to_latest_master_cache_and_online_mode(tmp_path, monkeypatch):
    import fusou_datasets._loader as loader
    from fusou_datasets._cache import _save_to_cache

    monkeypatch.setitem(fd._config, "cache_dir", str(tmp_path))
    monkeypatch.setitem(fd._config, "table_version", "0.7.0")
    monkeypatch.setitem(fd._config, "period_tag", "2026-12")

    # Seed own_ship & own_slotitem under version 0.7.0, but master under master/latest/2026-12
    own_ship_df = pd.DataFrame(
        [{"uuid": "fleet-1", "index": 0, "ship_id": 553, "slot": "s0", "slot_ex": None, "nowhp": 80}]
    )
    own_slot_df = pd.DataFrame([{"uuid": "s0", "mst_slotitem_id": 274}])
    _save_to_cache("own_ship", "2026-12", "0.7.0", own_ship_df, [{"id": "a"}], split="train")
    _save_to_cache("own_slotitem", "2026-12", "0.7.0", own_slot_df, [{"id": "b"}], split="train")

    latest_master_dir = tmp_path / "master" / "latest" / "2026-12"
    latest_master_dir.mkdir(parents=True, exist_ok=True)
    pd.DataFrame([{"id": 553, "stype": 10}]).to_parquet(
        latest_master_dir / "mst_ships.parquet", index=False
    )
    pd.DataFrame([{"id": 274, "type": [0, 0, 21, 15, 0], "tyku": 8}]).to_parquet(
        latest_master_dir / "mst_slot_items.parquet", index=False
    )

    df_offline = fd.load("own_ship", offline=True, split="train")
    assert list(df_offline["aa_visual_type"]) == [4]
    assert bool(df_offline["can_show_danmaku"].iloc[0]) is True

    # Online mode: mock fresh download for own_ship + own_slotitem (master hits fresh cache)
    class FakeResp:
        def __init__(self, table_name):
            self.status_code = 200
            self._table = table_name

        def json(self):
            return {
                "files": [
                    {
                        "id": f"online-{self._table}",
                        "table_version": "0.7.0",
                        "content_hash": f"h-{self._table}",
                        "download_url": f"https://example.test/{self._table}",
                    }
                ]
            }

    def fake_request(method, url):
        if "/data/own_ship" in url:
            return FakeResp("own_ship")
        if "/data/own_slotitem" in url:
            return FakeResp("own_slotitem")
        raise AssertionError(f"Unexpected online request: {url}")

    def fake_download_avro(url, expected_hash=None, _retry=True):
        if url.endswith("/own_ship"):
            return own_ship_df.copy()
        if url.endswith("/own_slotitem"):
            return own_slot_df.copy()
        raise AssertionError(f"Unexpected download: {url}")

    monkeypatch.setattr(loader, "_request", fake_request)
    monkeypatch.setattr(loader, "_download_avro", fake_download_avro)

    df_online = fd.load("own_ship", offline=False, force_download=True, split="train", show_progress=False)
    assert list(df_online["aa_visual_type"]) == [4]
    assert bool(df_online["can_show_danmaku"].iloc[0]) is True


def test_derive_aa_visual_effects_ignores_pd_na_and_nan_without_key_collision():
    # Neither pd.NA nor float('nan') on slot/uuid may hash to "<NA>"/"nan" and match orphaned slots.
    own_ship_df = pd.DataFrame(
        {
            "uuid": pd.Series(["fleet-1", "fleet-1"], dtype="string"),
            "index": [0, 1],
            "ship_id": [553, 553],
            "slot": pd.Series([pd.NA, None], dtype="string"),
            "slot_ex": pd.Series([pd.NA, ""], dtype="string"),
            "nowhp": [80, 80],
        }
    )
    own_slotitem_df = pd.DataFrame(
        {
            "uuid": pd.Series([pd.NA, ""], dtype="string"),
            "mst_slotitem_id": [274, 35],
        }
    )
    mst_ship_df = pd.DataFrame([{"id": 553, "stype": 10}])
    mst_slotitem_df = pd.DataFrame(
        [
            {"id": 274, "type": [0, 0, 21, 15, 0], "tyku": 8},
            {"id": 35, "type": [0, 0, 18, 18, 0], "tyku": 5},
        ]
    )

    enriched = fd.derive_aa_visual_effects(
        own_ship_df, own_slotitem_df, mst_ship_df, mst_slotitem_df
    )
    assert list(enriched["aa_visual_type"]) == [0, 0]

    # NaN / pd.NA stage3_damage must not crash resolve_air_damage_aa_banner
    assert fd.resolve_air_damage_aa_banner(4, float("nan"), has_enemy_planes=True)["show_danmaku"] is True
    assert fd.resolve_air_damage_aa_banner(4, pd.NA, has_enemy_planes=True)["show_danmaku"] is True


def test_load_own_ship_master_period_latest_fallback_and_verification_table_meta(tmp_path, monkeypatch):
    from fusou_datasets._cache import _save_to_cache

    monkeypatch.setitem(fd._config, "cache_dir", str(tmp_path))
    monkeypatch.setitem(fd._config, "table_version", "0.7.0")
    monkeypatch.setitem(fd._config, "period_tag", "2026-12")

    own_ship_df = pd.DataFrame(
        [{"uuid": "fleet-1", "index": 0, "ship_id": 553, "slot": "s0", "slot_ex": None, "nowhp": 80}]
    )
    own_slot_df = pd.DataFrame([{"uuid": "s0", "mst_slotitem_id": 274}])
    _save_to_cache("own_ship", "2026-12", "0.7.0", own_ship_df, [{"id": "a"}], split="train")
    _save_to_cache("own_slotitem", "2026-12", "0.7.0", own_slot_df, [{"id": "b"}], split="train")

    # Master cached only under master/latest/latest (default period_tag="latest")
    latest_master_dir = tmp_path / "master" / "latest" / "latest"
    latest_master_dir.mkdir(parents=True, exist_ok=True)
    pd.DataFrame([{"id": 553, "stype": 10}]).to_parquet(
        latest_master_dir / "mst_ships.parquet", index=False
    )
    pd.DataFrame([{"id": 274, "type": [0, 0, 21, 15, 0], "tyku": 8}]).to_parquet(
        latest_master_dir / "mst_slot_items.parquet", index=False
    )

    vd = fd.VerificationDataset(offline=True)
    df = vd.explore(fd.Tables.OwnShip).to_dataframe()
    assert "own_ship:train" in vd._cached_dfs
    assert list(df["aa_visual_type"]) == [4]
