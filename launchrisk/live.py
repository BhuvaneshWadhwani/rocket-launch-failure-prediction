"""
Live launch feed: 2026 launches, their weather, and a log of predictions.

Reuses the flattening, merging and cleaning functions from scripts 01-03. Only
the download loops are new, because the originals pause minutes between pages.

The prediction log keeps the feed honest. A prediction can be updated until the
launch window opens and never afterwards, and each one records whether it was
made before launch ("advance") or filled in later ("backfilled").
"""

import importlib.util
import json
import os
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from io import StringIO

import numpy as np
import pandas as pd
import requests

from . import config
from .features import INPUT_COLUMNS, RESOLVED_STATUSES, WEATHER_COLUMNS, outcome, prepare_launches
from .train import load_history

LAUNCH_API = "https://ll.thespacedevs.com/2.2.0/launch/"
ARCHIVE_API = "https://archive-api.open-meteo.com/v1/archive"
FORECAST_API = "https://api.open-meteo.com/v1/forecast"
MAX_PAGES = 8                   # Launch Library allows 15 requests per hour
LOOKAHEAD_DAYS = 45
FORECAST_DAYS = 15              # Open-Meteo forecasts reach 16 days including today
ARCHIVE_LAG_DAYS = 7            # The historical archive trails real time by a few days
FIRM_PRECISION = ("SEC", "MIN", "HR", "DAY")    # Otherwise the date is a placeholder

_lock = threading.Lock()


class SyncError(RuntimeError):
    """A sync could not finish. Previously saved data is left as it was."""


def _pipeline_script(filename):
    """Import a pipeline script whose name starts with a digit."""
    if str(config.ROOT) not in sys.path:
        sys.path.insert(0, str(config.ROOT))        # The scripts import data_utils
    spec = importlib.util.spec_from_file_location(filename[3:-3], config.ROOT / filename)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _paths():
    return config.LIVE_DIR / "launches.csv", config.LIVE_DIR / "predictions.json", config.LIVE_DIR / "sync.json"


def _write(path, text):
    """Replace a file in one step so a crash cannot leave it half written."""
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(text, encoding="utf-8", newline="\n")
    os.replace(temporary, path)


def load_launches():
    path = _paths()[0]
    return pd.read_csv(path) if path.exists() else pd.DataFrame()


def load_log():
    path = _paths()[1]
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}


def last_sync():
    path = _paths()[2]
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else None


def is_stale():
    info = last_sync()
    if info is None:
        return True
    age = datetime.now(timezone.utc) - datetime.fromisoformat(info["synced_at"])
    return age > timedelta(hours=config.STALE_AFTER_HOURS)


def fetch_launches(start, end):
    """Download every launch in the window, or raise SyncError."""
    params = {"window_start__gte": start, "window_start__lte": end, "limit": 100, "ordering": "window_start"}
    url, launches = LAUNCH_API, []
    for _ in range(MAX_PAGES):
        try:
            response = requests.get(url, params=params, timeout=60)
        except requests.RequestException as error:
            raise SyncError("Launch Library could not be reached.") from error
        if response.status_code == 429:
            raise SyncError("Launch Library's hourly request limit is used up. Try again in an hour.")
        if response.status_code != 200:
            raise SyncError(f"Launch Library returned an error ({response.status_code}).")
        page = response.json()
        launches += page["results"]
        url, params = page.get("next"), None
        if not url:
            return launches
    raise SyncError("Launch Library returned more pages than expected.")


def _fetch_weather(row, today):
    """Daily weather for one launch pad and window, or None if unavailable."""
    start, end = (pd.Timestamp(row[c]).date() for c in ("window_start_date", "window_end_date"))
    if start > today + timedelta(days=FORECAST_DAYS):
        return None
    end = min(max(start, end), today + timedelta(days=FORECAST_DAYS))
    archived = end < today - timedelta(days=ARCHIVE_LAG_DAYS)
    params = {
        "latitude": row["pad.latitude"], "longitude": row["pad.longitude"],
        "start_date": start.isoformat(), "end_date": end.isoformat(), "timezone": "UTC",
        "daily": ",".join(c.removeprefix("weather.daily.") for c in WEATHER_COLUMNS),
    }
    for attempt in range(4):
        try:
            response = requests.get(ARCHIVE_API if archived else FORECAST_API, params=params, timeout=30)
            if response.status_code == 200:
                return {"launch_id": row["id"], "weather": response.json()}
        except requests.RequestException:
            pass
        time.sleep(2 ** attempt)
    return None


def build_rows(launches, today):
    """Flatten, add weather and clean raw launch records using the pipeline scripts."""
    collect, weather, clean = (
        _pipeline_script(f) for f in
        ("01_launch_data_collection.py", "02_weather_data_collection.py", "03_data_cleaning.py")
    )
    frame = collect.build_launch_dataframe(launches)
    precision = dict(zip(frame["id"], frame.get("net_precision.abbrev", pd.Series(index=frame.index, dtype=object))))

    firm = frame[frame["id"].map(precision).isin(FIRM_PRECISION)]
    with ThreadPoolExecutor(max_workers=6) as pool:
        records = [r for r in pool.map(lambda r: _fetch_weather(r[1], today), firm.iterrows()) if r]
    if records:
        frame = weather.merge_launches_with_weather(frame, weather.build_weather_dataframe(records))

    # The original pipeline passes through CSV here, which turns the API's "" and
    # "N/A" into missing values. The cleaning script relies on that, and expects
    # every column of the research dataset.
    frame = pd.read_csv(StringIO(frame.to_csv(index=False)))
    expected = pd.read_csv(config.RAW_DATASET, nrows=0).columns
    frame = clean.fill_missing_values(clean.drop_unused_columns(frame.reindex(columns=expected)))
    frame["date_precision"] = frame["id"].map(precision)
    return frame



def all_launches(live=None):
    """
    History plus the live feed, with model inputs computed over both.

    Live launches with only a placeholder date are left out: their position in
    the sequence, and so their rocket experience, is unknown.
    """
    history = load_history()
    live = load_launches() if live is None else live
    if live.empty:
        return history.assign(source="history")
    live = live[live["date_precision"].isin(FIRM_PRECISION)]
    columns = list(pd.read_csv(config.CLEANED_DATASET, nrows=0).columns)
    combined = prepare_launches(pd.concat([history[columns], live[columns]], ignore_index=True))
    combined["source"] = np.where(combined["id"].isin(live["id"]), "live", "history")
    return combined


def update_log(log, launches, model, version, now):
    """
    Add or refresh predictions for live launches, respecting the freeze rule.

    - Window not open yet: score it, replacing any earlier advance prediction.
    - Window opened: keep the advance prediction exactly as it was. If there is
      none, backfill one once the outcome is known.
    """
    log = dict(log)
    start = pd.to_datetime(launches["window_start"], utc=True, format="ISO8601")
    complete = launches[INPUT_COLUMNS].notna().all(axis=1)
    resolved = launches["outcome"].notna()
    upcoming = ~resolved & (start > now)
    missing = resolved & ~launches["id"].isin(log)
    to_score = launches[complete & (upcoming | missing)]
    if to_score.empty:
        return log
    probabilities = model.predict(to_score)
    for index, row in to_score.iterrows():
        log[row["id"]] = {
            "kind": "advance" if upcoming[index] else "backfilled",
            "predicted_at": now.isoformat(timespec="seconds"),
            "window_start": row["window_start"],
            "model_version": version,
            "probabilities": {k: round(float(v), 5) for k, v in probabilities.loc[index].items()},
            "thresholds": {k: round(v, 5) for k, v in model.thresholds.items()},
            "inputs": {c: (v.item() if hasattr(v, "item") else v) for c, v in row[INPUT_COLUMNS].items()},
        }
    return log


def sync(model, version, now=None):
    """
    Bring the live snapshot up to date and return a short summary.

    Finished launches are kept as first saved. Only launches from the earliest
    unresolved one onwards are downloaded again. Nothing is written until every
    launch has been downloaded.
    """
    if not _lock.acquire(blocking=False):
        raise SyncError("A sync is already running.")
    try:
        now = now or datetime.now(timezone.utc)
        stored = load_launches()
        start, settled = config.LIVE_START, stored
        if not stored.empty:
            settled = stored[stored["status.abbrev"].isin(RESOLVED_STATUSES)]
            open_launches = stored[~stored["id"].isin(settled["id"])]
            # Re-check the last two weeks too, for launches that were added late
            times = pd.to_datetime(open_launches["window_start"], utc=True, format="ISO8601")
            earliest = min([pd.Timestamp(now) - pd.Timedelta(days=14), *times])
            start = max(earliest, pd.Timestamp(config.LIVE_START)).strftime("%Y-%m-%dT%H:%M:%SZ")

        raw = fetch_launches(start, (now + timedelta(days=LOOKAHEAD_DAYS)).strftime("%Y-%m-%dT%H:%M:%SZ"))
        if not settled.empty:
            raw = [r for r in raw if r["id"] not in set(settled["id"])]
        fresh = build_rows(raw, now.date()) if raw else pd.DataFrame()
        # A finished launch without weather is not final yet, so fetch it again next time
        if not fresh.empty:
            unfinished = outcome(fresh["status.abbrev"]).notna() & fresh[WEATHER_COLUMNS].isna().any(axis=1)
            fresh.loc[unfinished, "status.abbrev"] = "Awaiting weather"

        snapshot = pd.concat([f for f in (settled, fresh) if not f.empty], ignore_index=True)
        snapshot = snapshot.sort_values(["window_start", "id"], key=lambda c: c.astype(str))
        # Continue from the CSV form, so memory and disk cannot disagree
        csv = snapshot.to_csv(index=False, lineterminator="\n")
        launches = all_launches(pd.read_csv(StringIO(csv)))
        log = update_log(load_log(), launches[launches["source"] == "live"], model, version, now)

        log_text = json.dumps(log, indent=1, ensure_ascii=False)

        launches_path, log_path, sync_path = _paths()
        _write(launches_path, csv)
        _write(log_path, log_text)
        info = {
            "synced_at": now.isoformat(timespec="seconds"),
            "launches": len(snapshot),
            "resolved": int(snapshot["status.abbrev"].isin(RESOLVED_STATUSES).sum()),
            "downloaded": len(raw),
        }
        _write(sync_path, json.dumps(info, indent=1))
        return info
    finally:
        _lock.release()
