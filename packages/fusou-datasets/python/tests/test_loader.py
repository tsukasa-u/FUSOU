"""Tests for fusou_datasets._loader module."""

import uuid
import pytest
import pandas as pd

from fusou_datasets._loader import _normalize_dataframe


def test_normalize_dataframe_uuids():
    u1 = uuid.uuid4()
    u2 = uuid.uuid4()
    df = pd.DataFrame({
        "id": [u1, u2, None],
        "value": [10, 20, 30],
    })
    
    assert isinstance(df["id"].iloc[0], uuid.UUID)
    
    normalized = _normalize_dataframe(df)
    
    assert isinstance(normalized["id"].iloc[0], str)
    assert normalized["id"].iloc[0] == str(u1)
    assert normalized["id"].iloc[1] == str(u2)
    assert pd.isna(normalized["id"].iloc[2])

def test_load_invalid_split():
    from fusou_datasets._loader import load
    with pytest.raises(ValueError, match="split must be one of"):
        load("battle", split="invalid_split_name")


def test_download_files_parallel_preserves_order(monkeypatch):
    import time
    import fusou_datasets._loader as loader

    def fake_download_avro(url, expected_hash=None, _retry=True):
        # Reverse finish order so parallel workers complete out of order.
        if url.endswith("/part0"):
            time.sleep(0.05)
            return pd.DataFrame({"val": ["first"]})
        if url.endswith("/part1"):
            time.sleep(0.02)
            return pd.DataFrame({"val": ["second"]})
        return pd.DataFrame({"val": ["third"]})

    monkeypatch.setattr(loader, "_download_avro", fake_download_avro)
    files = [
        {"id": "f0", "file_path": "p0", "download_url": "https://example.test/part0"},
        {"id": "f1", "file_path": "p1", "download_url": "https://example.test/part1"},
        {"id": "f2", "file_path": "p2", "download_url": "https://example.test/part2"},
    ]
    df = loader._download_files(files, "battle", show_progress=False)
    assert df["val"].tolist() == ["first", "second", "third"]


def test_download_files_fail_fast_raises_and_aborts(monkeypatch):
    import fusou_datasets._loader as loader
    from fusou_datasets._exceptions import FusouDatasetsError

    started = []

    def fake_download_avro(url, expected_hash=None, _retry=True):
        started.append(url)
        if url.endswith("/bad"):
            raise RuntimeError("boom")
        return pd.DataFrame({"val": [1]})

    monkeypatch.setattr(loader, "_download_avro", fake_download_avro)
    monkeypatch.setattr(loader, "MAX_DOWNLOAD_WORKERS", 2)
    files = [
        {"id": "f0", "file_path": "bad", "download_url": "https://example.test/bad"},
        {"id": "f1", "file_path": "ok1", "download_url": "https://example.test/ok1"},
        {"id": "f2", "file_path": "ok2", "download_url": "https://example.test/ok2"},
    ]
    with pytest.raises(FusouDatasetsError, match="Aborting load"):
        loader._download_files(files, "battle", show_progress=False)


def test_load_incremental_cache_delta_and_modified_fallback(tmp_path, monkeypatch):
    import fusou_datasets as fd
    import fusou_datasets._loader as loader
    from fusou_datasets._cache import _save_to_cache

    monkeypatch.setitem(fd._config, "cache_dir", str(tmp_path))
    monkeypatch.setitem(fd._config, "table_version", "0.6.0")
    monkeypatch.setitem(fd._config, "period_tag", "2026-09")

    initial_files = [
        {"id": "f1", "size": 10, "record_count": 1, "table_version": "0.6.0", "content_hash": "h1", "download_url": "https://example.test/f1"},
        {"id": "f2", "size": 10, "record_count": 1, "table_version": "0.6.0", "content_hash": "h2", "download_url": "https://example.test/f2"},
    ]
    initial_df = pd.DataFrame({"timestamp": [100, 200], "uuid": ["u1", "u2"]})
    _save_to_cache("battle", "2026-09", "0.6.0", initial_df, initial_files, split="train")

    downloaded_urls = []

    def fake_download_avro(url, expected_hash=None, _retry=True):
        downloaded_urls.append(url)
        tag = url.rsplit("/", 1)[-1]
        ts_map = {"f1": 100, "f2": 200, "f3": 150}
        return pd.DataFrame({"timestamp": [ts_map[tag]], "uuid": [f"u-{tag}"]})

    class FakeResp:
        def __init__(self, files_payload):
            self.status_code = 200
            self._payload = {"files": files_payload}

        def json(self):
            return self._payload

    # 1. Append-only update: only f3 should be downloaded and merged in sorted timestamp order.
    updated_files = initial_files + [
        {"id": "f3", "size": 12, "record_count": 1, "table_version": "0.6.0", "content_hash": "h3", "download_url": "https://example.test/f3"},
    ]
    monkeypatch.setattr(loader, "_request", lambda method, url: FakeResp(updated_files))
    monkeypatch.setattr(loader, "_download_avro", fake_download_avro)

    res = loader.load("battle", period_tag="2026-09", table_version="0.6.0", split="train", show_progress=False)
    assert downloaded_urls == ["https://example.test/f3"]
    assert res["timestamp"].tolist() == [100, 150, 200]
    assert res["uuid"].tolist() == ["u1", "u-f3", "u2"]

    # 2. Mutated prior file (f2 hash changed): must fall back to full download of all 3 files.
    downloaded_urls.clear()
    mutated_files = [
        updated_files[0],
        {**updated_files[1], "content_hash": "h2-changed"},
        updated_files[2],
    ]
    monkeypatch.setattr(loader, "_request", lambda method, url: FakeResp(mutated_files))

    res2 = loader.load("battle", period_tag="2026-09", table_version="0.6.0", split="train", show_progress=False)
    assert sorted(downloaded_urls) == [
        "https://example.test/f1",
        "https://example.test/f2",
        "https://example.test/f3",
    ]
    assert len(res2) == 3
