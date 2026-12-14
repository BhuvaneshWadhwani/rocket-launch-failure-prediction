"""End-to-end tests of features, models, live log and API on the real dataset."""

import copy
from datetime import datetime, timedelta, timezone

import numpy as np
import pandas as pd
import pytest
from fastapi.testclient import TestClient

from launchrisk import config, live
from launchrisk.api import create_app
from launchrisk.features import INPUT_COLUMNS, prepare_launches
from launchrisk.models import MODEL_NAMES
from launchrisk.train import load_history, load_models


@pytest.fixture(scope="session")
def bundle():
    return load_models()[0]


@pytest.fixture(scope="session")
def history():
    return load_history()


@pytest.fixture(scope="session")
def client(bundle):
    with TestClient(create_app()) as test_client:
        yield test_client


@pytest.fixture
def live_dir(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "LIVE_DIR", tmp_path)
    return tmp_path


# -- Features ---------------------------------------------------------------

def test_inputs_never_depend_on_later_launches(history):
    """Dropping or altering everything after a launch must not change its inputs."""
    raw = pd.read_csv(config.CLEANED_DATASET)
    cut = history["window_start"].iloc[1000]
    early = prepare_launches(raw[raw["window_start"] <= cut])
    pd.testing.assert_frame_equal(early[INPUT_COLUMNS], history.iloc[:len(early)][INPUT_COLUMNS])


def test_snapshot_totals_are_not_inputs():
    assert not [c for c in INPUT_COLUMNS if "total" in c or c == "pad.orbital_launch_attempt_count"]


def test_rocket_experience_continues_across_the_split(history):
    falcon = history[history["rocket.configuration.full_name"] == "Falcon 9 Block 5"]["rocket_model_experience"]
    assert list(falcon) == list(range(1, len(falcon) + 1))


# -- Models -----------------------------------------------------------------

def test_single_and_batch_predictions_agree(bundle, history):
    rows = history.iloc[[5, 700, 1900]]
    batch = bundle["production"].predict(rows)
    for i in rows.index:
        np.testing.assert_allclose(bundle["production"].predict(rows.loc[[i]]).iloc[0], batch.loc[i], atol=1e-6)


def test_unseen_categories_are_scored(bundle, history):
    row = history.iloc[[1900]].copy()
    for column in ("launch_service_provider.name", "rocket.configuration.family", "pad.location.name",
                   "pad.country_code", "mission.type", "mission.orbit.abbrev"):
        row[column] = "Never seen before"
    assert bundle["production"].predict(row).iloc[0].between(0, 1).all()


def test_explanations_add_up_to_the_prediction(bundle, history):
    rows = history.iloc[-50:]
    probability = bundle["evaluation"].predict(rows)
    for name, (base, values) in bundle["evaluation"].explain(rows).items():
        np.testing.assert_allclose(1 / (1 + np.exp(-(base + values.sum(axis=1)))), probability[name], atol=1e-5)


# -- Prediction log ---------------------------------------------------------

def _launch(history, start, result):
    row = history.iloc[[1900]].copy()
    row["id"], row["window_start"], row["outcome"] = "test-launch", start.isoformat(), result
    return row


def test_prediction_is_frozen_once_the_window_opens(bundle, history):
    now = datetime(2026, 6, 1, tzinfo=timezone.utc)
    launch = _launch(history, now + timedelta(days=2), np.nan)
    update = lambda log, rows, when: live.update_log(log, rows, bundle["production"], "v1", when)

    first = update({}, launch, now)
    assert first["test-launch"]["kind"] == "advance"

    launch["weather.daily.wind_speed_10m_max"] = 49.0
    second = update(first, launch, now + timedelta(days=1))
    assert second["test-launch"]["inputs"]["weather.daily.wind_speed_10m_max"] == 49.0

    launch["weather.daily.wind_speed_10m_max"] = 1.0
    in_flight = update(second, launch, now + timedelta(days=3))
    launch["outcome"] = 1.0
    finished = update(in_flight, launch, now + timedelta(days=4))
    assert finished == in_flight == second


def test_late_predictions_are_marked_backfilled(bundle, history):
    now = datetime(2026, 6, 1, tzinfo=timezone.utc)
    unknown = _launch(history, now - timedelta(hours=3), np.nan)
    assert live.update_log({}, unknown, bundle["production"], "v1", now) == {}
    known = _launch(history, now - timedelta(hours=3), 0.0)
    assert live.update_log({}, known, bundle["production"], "v1", now)["test-launch"]["kind"] == "backfilled"


@pytest.mark.parametrize("status", [429, 500])
def test_failed_sync_keeps_saved_data(bundle, live_dir, monkeypatch, status):
    (live_dir / "predictions.json").write_text('{"kept": 1}')
    response = type("Response", (), {"status_code": status})()
    monkeypatch.setattr(live.requests, "get", lambda *a, **k: response)
    with pytest.raises(live.SyncError):
        live.sync(bundle["production"], "v1")
    assert (live_dir / "predictions.json").read_text() == '{"kept": 1}'
    assert not (live_dir / "launches.csv").exists()


# -- API --------------------------------------------------------------------

def test_training_launches_carry_no_prediction(client):
    records = client.get("/api/launches").json()
    assert {r["split"] for r in records} >= {"train", "test"}
    assert all(r["probability"] is None for r in records if r["split"] == "train")
    assert all(r["probability"] for r in records if r["split"] == "test")


def test_reported_metrics_match_the_launch_list(client):
    test = [r for r in client.get("/api/launches").json() if r["split"] == "test"]
    confusion = client.get("/api/models").json()["test"]["consensus"]["confusion"]
    count = lambda verdict: sum(r["verdict"] == verdict for r in test)
    assert confusion == {"tp": count("hit"), "fp": count("false_alarm"), "fn": count("miss"), "tn": count("clear")}


def test_scenario_round_trip_and_sweep(client, bundle, history):
    launch = history.iloc[-1]
    scenario = client.get(f"/api/launches/{launch['id']}/scenario").json()
    result = client.post("/api/predict", json=scenario).json()
    expected = bundle["production"].predict(history.iloc[[-1]]).iloc[0]
    assert result["probability"]["consensus"] == pytest.approx(expected["consensus"], abs=1e-6)
    assert set(result["votes"]) == set(MODEL_NAMES)
    for key in ("wind_speed", "provider", "rocket_experience"):
        points = client.post("/api/sweep", json={"scenario": scenario, "key": key}).json()["points"]
        assert len(points) > 5 and all(0 <= p["probability"] <= 1 for p in points)


def test_invalid_scenarios_are_rejected(client, history):
    scenario = client.get(f"/api/launches/{history.iloc[-1]['id']}/scenario").json()
    for change in ({"temp_min": 40, "temp_max": 10}, {"humidity": 150}, {"pad_count": -1}, {"extra": 1}):
        assert client.post("/api/predict", json={**copy.deepcopy(scenario), **change}).status_code == 422
    assert client.get("/api/launches/nope/explain").status_code == 404
