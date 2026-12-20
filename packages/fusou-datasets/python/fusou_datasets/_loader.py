"""
fusou_datasets._loader
~~~~~~~~~~~~~~~~~~~~~~

Dataset loading, Avro parsing, and partition downloading.
"""

import sys
import json
import time
import hashlib
import threading
import urllib.parse
from concurrent.futures import ThreadPoolExecutor, as_completed
from io import BytesIO
from pathlib import Path
from typing import Optional, List, Dict, Any
from urllib.parse import urljoin

import requests
import pandas as pd
import fastavro
from tqdm import tqdm

from ._config import _config, _get_api_key, _get_client_id, DEFAULT_API_URL
from ._client import (
    _get_session,
    _request,
    _handle_403,
    _raise_api_error,
    _mask_url_tokens,
    DOWNLOAD_TIMEOUT,
)
from ._cache import (
    _compute_file_signatures,
    _compute_files_hash,
    _get_latest_table_version,
    _filter_files_by_version,
    _resolve_cached_table_version,
    _save_to_cache,
)
from ._exceptions import FusouDatasetsError, DatasetNotFoundError
from .schema import TableInput, SplitLiteral, resolve_table_name

MAX_DOWNLOAD_WORKERS = 8


def _normalize_dataframe(df: pd.DataFrame) -> pd.DataFrame:
    """Normalize DataFrame data types for consistency between network and cache."""
    for col in df.columns:
        if df[col].dtype == 'object':
            sample = df[col].dropna().head(1)
            if len(sample) > 0:
                first_val = sample.iloc[0]
                if hasattr(first_val, 'hex') and hasattr(first_val, 'int'):
                    df[col] = df[col].apply(lambda x: str(x) if x is not None else None)
    return df


def _download_avro(url: str, expected_hash: Optional[str] = None, _retry: bool = True) -> pd.DataFrame:
    """Download single Avro file and return DataFrame with checksum verification."""
    api_key = _get_api_key()
    client_id = _get_client_id()
    api_url = _config.get("api_url", DEFAULT_API_URL)
    
    if url.startswith("/"):
        base_url = api_url.rsplit("/api/", 1)[0] if "/api/" in api_url else api_url
        url = urljoin(base_url + "/", url.lstrip("/"))
    
    max_retries = 3
    session = _get_session()
    for attempt in range(max_retries + 1):
        try:
            resp = session.get(
                url,
                headers={"X-API-KEY": api_key, "X-CLIENT-ID": client_id},
                timeout=DOWNLOAD_TIMEOUT,
            )
            
            if resp.status_code == 429:
                retry_after_val = resp.headers.get("Retry-After")
                wait_time = 1
                if retry_after_val:
                    try:
                        wait_time = int(retry_after_val) + 1
                    except ValueError:
                        pass
                
                if attempt < max_retries:
                    print(f"Rate limit exceeded (download). Waiting {wait_time}s... ({attempt+1}/{max_retries})", file=sys.stderr)
                    time.sleep(wait_time)
                    continue
            
            if resp.status_code == 403 and _retry:
                return _handle_403(resp, lambda: _download_avro(url, expected_hash=expected_hash, _retry=False))
            
            resp.raise_for_status()
            content_bytes = resp.content
            
            if expected_hash:
                actual_hash = hashlib.sha256(content_bytes).hexdigest()
                if not actual_hash.lower().startswith(expected_hash.lower()):
                    raise FusouDatasetsError(
                        f"Checksum mismatch for downloaded file: expected {expected_hash}, got {actual_hash}"
                    )
            
            return _normalize_dataframe(pd.DataFrame.from_records(list(fastavro.reader(BytesIO(content_bytes)))))

        except requests.exceptions.RequestException as e:
            if attempt < max_retries:
                print(f"Download connection error: {e}. Retrying...", file=sys.stderr)
                time.sleep(2)
                continue
            safe_url = _mask_url_tokens(url)
            raise FusouDatasetsError(f"Download failed for {safe_url}: {e}")

    raise FusouDatasetsError("Download failed after retries")


def _sort_combined_dataframe(df: pd.DataFrame) -> pd.DataFrame:
    sort_cols = [c for c in ["timestamp", "index", "uuid", "id"] if c in df.columns]
    if sort_cols:
        return df.sort_values(by=sort_cols).reset_index(drop=True)
    return df


def _download_files(files: list, table: str, show_progress: bool = True) -> pd.DataFrame:
    """Download files in parallel and return combined DataFrame with fail-fast validation."""
    if not files:
        raise DatasetNotFoundError(f"No files to download for table '{table}'")
    
    api_url = _config.get("api_url", DEFAULT_API_URL)
    parsed = urllib.parse.urlparse(api_url)
    base_url = f"{parsed.scheme}://{parsed.netloc}"

    tasks: List[tuple[int, Dict[str, Any], str, Optional[str]]] = []
    for idx, f in enumerate(files):
        url = f.get("download_url")
        if url and url.startswith("/"):
            url = f"{base_url}{url}"
        if url:
            expected_hash = f.get("content_hash") or f.get("sha256") or f.get("sp_effect_sha256")
            tasks.append((idx, f, url, expected_hash))

    if not tasks:
        raise FusouDatasetsError(
            f"No files downloaded (out of {len(files)} files).\n"
            "This usually indicates a network issue, permission problem, or server-side error."
        )

    cancel_event = threading.Event()

    def _fetch_one(task: tuple[int, Dict[str, Any], str, Optional[str]]) -> tuple[int, Optional[pd.DataFrame]]:
        idx, f_meta, url, expected_hash = task
        if cancel_event.is_set():
            return idx, None
        try:
            # _download_avro already calls _normalize_dataframe once; avoid redundant normalization.
            return idx, _download_avro(url, expected_hash=expected_hash)
        except Exception as e:
            cancel_event.set()
            raise FusouDatasetsError(
                f"Failed to download partition file '{f_meta.get('file_path')}': {e}\n"
                "Aborting load to prevent partial/corrupted dataset from being returned."
            ) from e

    ordered_dfs: List[Optional[pd.DataFrame]] = [None] * len(files)
    max_workers = min(MAX_DOWNLOAD_WORKERS, len(tasks))

    if max_workers <= 1:
        for task in tqdm(tasks, desc=f"Loading {table}", unit="file", disable=not show_progress):
            idx, df_part = _fetch_one(task)
            ordered_dfs[idx] = df_part
    else:
        with ThreadPoolExecutor(max_workers=max_workers) as executor:
            futures = [executor.submit(_fetch_one, task) for task in tasks]
            try:
                with tqdm(total=len(futures), desc=f"Loading {table}", unit="file", disable=not show_progress) as pbar:
                    for fut in as_completed(futures):
                        idx, df_part = fut.result()
                        ordered_dfs[idx] = df_part
                        pbar.update(1)
            except BaseException:
                cancel_event.set()
                for pending in futures:
                    pending.cancel()
                raise

    dfs = [df for df in ordered_dfs if df is not None]
    if not dfs:
        raise FusouDatasetsError(
            f"No files downloaded (out of {len(files)} files).\n"
            "This usually indicates a network issue, permission problem, or server-side error."
        )
    
    combined_df = pd.concat(dfs, ignore_index=True)
    return _sort_combined_dataframe(combined_df)


def list_tables(_retry: bool = True) -> List[str]:
    """List all available dataset tables."""
    resp = _request("GET", "/tables")
    if resp.status_code == 200:
        return resp.json().get("tables", [])
    elif resp.status_code == 403 and _retry:
        return _handle_403(resp, list_tables)
    else:
        _raise_api_error(resp, "Failed to list tables")
    return []


def list_period_tags(_retry: bool = True) -> Dict[str, Any]:
    """List available period tags."""
    resp = _request("GET", "/period-tags")
    if resp.status_code == 200:
        return resp.json()
    elif resp.status_code == 403 and _retry:
        return _handle_403(resp, list_period_tags)
    else:
        _raise_api_error(resp, "Failed to list period tags")
    return {}


def _maybe_attach_own_ship_aa_visuals(
    df: pd.DataFrame,
    *,
    table: str,
    include_aa_visuals: bool,
    period_tag: str,
    limit: int,
    show_progress: bool,
    force_download: bool,
    offline: bool,
    scope: str,
    split: SplitLiteral,
    table_version: Optional[str],
) -> pd.DataFrame:
    """
    Auto-enrich ``own_ship`` DataFrames with deterministic client-side AA visual
    effect columns (``aa_visual_type``, ``aa_visual_label``, ``can_show_danmaku``,
    ``can_show_sanshiki``). Falls back gracefully with a warning if auxiliary
    tables (``own_slotitem``, ``mst_ships``, ``mst_slot_items``) are unavailable.
    """
    if table != "own_ship" or not include_aa_visuals:
        return df
    if "aa_visual_type" in df.columns:
        return df

    from ._visuals import attach_aa_visual_effects

    if df.empty:
        return attach_aa_visual_effects(
            df, pd.DataFrame(), pd.DataFrame(), pd.DataFrame()
        )

    import warnings
    from ._master import load_master

    master_period = "latest" if period_tag == "all" else period_tag

    def _load_master_with_fallback(master_table: str) -> pd.DataFrame:
        try:
            return load_master(
                master_table,
                period_tag=master_period,
                table_version=table_version,
                offline=offline,
                force_download=False,
            )
        except DatasetNotFoundError:
            if table_version is not None or _config.get("table_version") is not None:
                return load_master(
                    master_table,
                    period_tag=master_period,
                    table_version=None,
                    offline=offline,
                    force_download=False,
                    _ignore_config_version=True,
                )
            raise

    try:
        own_slotitem_df = load(
            "own_slotitem",
            period_tag=period_tag,
            limit=limit,
            show_progress=show_progress,
            force_download=force_download,
            offline=offline,
            scope=scope,
            split=split,
            table_version=table_version,
            include_aa_visuals=False,
        )
        mst_ship_df = _load_master_with_fallback("mst_ships")
        mst_slotitem_df = _load_master_with_fallback("mst_slot_items")
        return attach_aa_visual_effects(df, own_slotitem_df, mst_ship_df, mst_slotitem_df)
    except Exception as exc:
        warnings.warn(
            f"Could not auto-attach AA visual columns to 'own_ship' ({exc}). "
            "Returning base 'own_ship' columns only. Ensure 'own_slotitem', "
            "'mst_ships', and 'mst_slot_items' are available, or pass "
            "include_aa_visuals=False to disable automatic enrichment.",
            UserWarning,
            stacklevel=3,
        )
        return df


def load(
    table: TableInput,
    period_tag: Optional[str] = None,
    limit: int = 100,
    show_progress: bool = True,
    force_download: bool = False,
    offline: bool = False,
    scope: str = "all",
    split: SplitLiteral = "train",
    table_version: Optional[str] = None,
    include_aa_visuals: bool = True,
) -> pd.DataFrame:
    if period_tag is None:
        period_tag = _config.get("period_tag", "latest")
    if table_version is None:
        table_version = _config.get("table_version")
    """
    Load data for a table.
    
    Args:
        table: Table name (use list_tables() to see options)
        period_tag: "latest", "all", or specific tag
        limit: Max files to load
        show_progress: Show download progress bar
        force_download: Force re-download even if cached
        offline: Use cached data without server validation
        scope: "all" (all users' data, default) or "own" (your uploads only)
        table_version: Table version to load (e.g., "0.7.0")
        include_aa_visuals: When True (default) and loading ``own_ship``,
            automatically appends deterministic client-side AA visual effect
            columns (``aa_visual_type``, ``aa_visual_label``,
            ``can_show_danmaku``, ``can_show_sanshiki``).
        
    Returns:
        pd.DataFrame: Combined data from all matching files
    """
    table = resolve_table_name(table)
    cache_dir = _config.get("cache_dir")

    def _finalize(df: pd.DataFrame, effective_version: Optional[str]) -> pd.DataFrame:
        return _maybe_attach_own_ship_aa_visuals(
            df,
            table=table,
            include_aa_visuals=include_aa_visuals,
            period_tag=period_tag,
            limit=limit,
            show_progress=show_progress,
            force_download=force_download,
            offline=offline,
            scope=scope,
            split=split,
            table_version=effective_version,
        )
    
    if scope not in ("own", "all"):
        raise ValueError(f"scope must be 'own' or 'all', got '{scope}'")
    
    valid_splits = ("train", "validation", "test", "train+validation")
    if split not in valid_splits:
        raise ValueError(f"split must be one of {valid_splits}, got '{split}'")
    
    resolved_cache_version = None
    if cache_dir and not force_download:
        resolved_cache_version = _resolve_cached_table_version(cache_dir, table, table_version)
        if resolved_cache_version:
            cache_path = Path(cache_dir) / table / resolved_cache_version / period_tag / split
        else:
            cache_path = None
        manifest_path = cache_path / "manifest.json" if cache_path else None
        data_path = cache_path / "data.parquet" if cache_path else None
        
        if cache_path and data_path and manifest_path and data_path.exists() and manifest_path.exists():
            if offline:
                print(f"[Cache] Loading {table} from cache (offline)", file=sys.stderr)
                return _finalize(pd.read_parquet(data_path), table_version or resolved_cache_version)
            
            try:
                url = f"/data/{table}?period_tag={period_tag}&limit={limit}&scope={scope}&split={split}"
                effective_request_version = table_version or resolved_cache_version
                if effective_request_version:
                    url += f"&table_version={effective_request_version}"
                resp = _request("GET", url)
                if resp.status_code == 200:
                    files = resp.json().get("files", [])
                    detected_version = _get_latest_table_version(files)
                    
                    if not table_version and detected_version:
                        import warnings
                        warnings.warn(
                            f"table_version was not specified; automatically using latest detected version '{detected_version}'. "
                            f"To ensure reproducibility, explicitly pass table_version='{detected_version}'.",
                            UserWarning,
                            stacklevel=2
                        )
                        versions = {f.get("table_version") for f in files if f.get("table_version")}
                        if len(versions) > 1:
                            files = _filter_files_by_version(files, detected_version)
                    
                    current_hash = _compute_files_hash(files)
                    with open(manifest_path, "r", encoding="utf-8") as f:
                        manifest = json.load(f)
                    
                    if manifest.get("hash") == current_hash:
                        print(f"[Cache] Loading {table} from cache (valid)", file=sys.stderr)
                        return _finalize(pd.read_parquet(data_path), detected_version or table_version or resolved_cache_version)
                    else:
                        prev_sigs = manifest.get("file_signatures")
                        curr_sigs = _compute_file_signatures(files)
                        target_version = detected_version or table_version or resolved_cache_version or "unknown"
                        # Incremental fast path: only when every file has a unique id, all prior
                        # partitions are intact (verified via exact SHA-256 hash match against the
                        # cached manifest), and strictly new partitions were appended.
                        if (
                            isinstance(prev_sigs, dict)
                            and prev_sigs
                            and len(curr_sigs) == len(files)
                            and len(prev_sigs) < len(curr_sigs)
                            and all(curr_sigs.get(k) == v for k, v in prev_sigs.items())
                        ):
                            existing_files = [f for f in files if str(f.get("id")) in prev_sigs]
                            delta_files = [f for f in files if str(f.get("id")) not in prev_sigs]
                            if delta_files and _compute_files_hash(existing_files) == manifest.get("hash"):
                                print(
                                    f"[Cache] Incremental update for {table}: downloading {len(delta_files)}/{len(files)} new file(s)",
                                    file=sys.stderr,
                                )
                                cached_df = pd.read_parquet(data_path)
                                delta_df = _download_files(delta_files, table, show_progress)
                                if cached_df.empty:
                                    df = delta_df
                                elif delta_df.empty:
                                    df = cached_df
                                else:
                                    df = _sort_combined_dataframe(pd.concat([cached_df, delta_df], ignore_index=True))
                                _save_to_cache(table, period_tag, target_version, df, files, split=split)
                                return _finalize(df, target_version)

                        print(f"[Cache] Data updated, re-downloading {table}", file=sys.stderr)
                        df = _download_files(files, table, show_progress)
                        _save_to_cache(table, period_tag, target_version, df, files, split=split)
                        return _finalize(df, target_version)
            except Exception as e:
                print(f"[Cache] Validation failed, re-downloading: {e}", file=sys.stderr)
        elif offline:
            raise DatasetNotFoundError(
                f"[WARN] No cached data for '{table}' (period_tag='{period_tag}')\n\n"
                "Offline mode requires cached data. To fix:\n"
                f"  1. Run: fusou_datasets.load('{table}', period_tag='{period_tag}')\n"
                "  2. Then use: fusou_datasets.load(..., offline=True)"
            )
    elif offline:
        raise DatasetNotFoundError(
            "[WARN] Offline mode requires cache configuration\n\n"
            "To use offline mode:\n"
            "  1. Configure cache: fusou_datasets.configure(cache_dir='~/.fusou_datasets/cache')\n"
            f"  2. Load data once: fusou_datasets.load('{table}')\n"
            "  3. Then use: fusou_datasets.load(..., offline=True)"
        )
    
    # Online download flow
    url = f"/data/{table}?period_tag={period_tag}&limit={limit}&scope={scope}&split={split}"
    if table_version:
        url += f"&table_version={table_version}"
    resp = _request("GET", url)
    if resp.status_code == 200:
        data = resp.json()
        files = data.get("files", [])
        if not files:
            raise DatasetNotFoundError(f"No data found for table '{table}' (period_tag='{period_tag}', scope='{scope}')")
        
        detected_version = _get_latest_table_version(files)
        if not table_version and detected_version:
            import warnings
            warnings.warn(
                f"table_version was not specified; automatically using latest detected version '{detected_version}'. "
                f"To ensure reproducibility, explicitly pass table_version='{detected_version}'.",
                UserWarning,
                stacklevel=2
            )
            versions = {f.get("table_version") for f in files if f.get("table_version")}
            if len(versions) > 1:
                files = _filter_files_by_version(files, detected_version)
        
        df = _download_files(files, table, show_progress)
        effective_version = detected_version or table_version or "unknown"
        _save_to_cache(table, period_tag, effective_version, df, files, split=split)
        return _finalize(df, detected_version or table_version)
    else:
        _raise_api_error(resp, f"Failed to load table '{table}'")
    return pd.DataFrame()