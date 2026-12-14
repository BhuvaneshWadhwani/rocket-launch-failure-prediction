"""HTTP API behind the dashboard. Also serves the built dashboard itself."""

import threading
from contextlib import asynccontextmanager
from datetime import date
from typing import Annotated

import numpy as np
import pandas as pd
from fastapi import FastAPI, HTTPException
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import HTMLResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field, create_model

from . import config, live
from .features import BY_KEY, INPUT_COLUMNS, INPUTS, ORBIT_DIFFICULTY, WEATHER_COLUMNS
from .models import ALL_NAMES, MODEL_NAMES
from .train import evaluate, load_models

TIMING = ("year", "month", "weekday")       # Derived from the launch date
SWEEP_POINTS = 41
WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]

# Accepted range per numeric input. Wide enough for any plausible launch.
LIMITS = {
    "wind_speed": (0, 200), "wind_gusts": (0, 300), "rain": (0, 500), "snow": (0, 200),
    "cloud_mean": (0, 100), "cloud_max": (0, 100), "humidity": (0, 100),
    "temp_min": (-60, 60), "temp_max": (-60, 60), "pressure": (500, 1100),
}
COUNT_LIMITS = (0, 20000)


def _scenario_model():
    fields = {"date": (date, ...)}
    for spec in INPUTS:
        if spec.key in TIMING:
            continue
        if spec.categorical:
            fields[spec.key] = (Annotated[str, Field(min_length=1, max_length=120)], ...)
        else:
            low, high = LIMITS.get(spec.key, COUNT_LIMITS)
            kind = float if spec.key in LIMITS else int
            fields[spec.key] = (Annotated[kind, Field(ge=low, le=high, allow_inf_nan=False)]
                                if kind is float else Annotated[int, Field(ge=low, le=high)], ...)
    return create_model("Scenario", __config__=ConfigDict(extra="forbid"), **fields)


Scenario = _scenario_model()


class SweepRequest(BaseModel):
    scenario: Scenario
    key: str


def _clean(value):
    """Plain JSON value from a NumPy or pandas scalar, with NaN as null."""
    if hasattr(value, "item"):
        value = value.item()
    return None if value is None or value != value else value


def _vehicle_name(row):
    """Full configuration name, led by the common name where the two differ."""
    common, full = row["rocket.configuration.name"], row["rocket.configuration.full_name"]
    words = lambda text: set(text.lower().replace("-", " ").split())
    return full if words(common) & words(full) else f"{common} ({full})"


def _inconsistencies(s):
    """Combinations that cannot describe a real launch."""
    checks = [
        (s.temp_min > s.temp_max, "Min temperature is above max temperature."),
        (s.wind_speed > s.wind_gusts, "Wind speed is above wind gusts."),
        (s.cloud_mean > s.cloud_max, "Mean cloud cover is above max cloud cover."),
        (s.agency_count_year > s.agency_count, "Provider launches this year exceed the provider's total."),
        (s.pad_count_year > s.pad_count, "Pad launches this year exceed the pad's total."),
        (s.location_count_year > s.location_count, "Site launches this year exceed the site's total."),
        (s.orbital_count_year > s.orbital_count, "Orbital launches this year exceed the worldwide total."),
    ]
    return [message for failed, message in checks if failed]


class Service:
    """Models plus launch data, with everything derived from them precomputed."""

    def __init__(self):
        self.bundle, self.metrics = load_models()
        self.production, self.evaluation = self.bundle["production"], self.bundle["evaluation"]
        self.test = pd.read_csv(config.MODEL_DIR / "test_predictions.csv").set_index("id")
        self.sync_state = {"running": False, "error": None}
        self._sync_guard = threading.Lock()
        self.refresh()

    def refresh(self):
        """Rebuild all derived data. Swapped in at the end so requests never see a mix."""
        launches, log = live.all_launches(), live.load_log()
        records = [self._record(row, log.get(row["id"])) for _, row in launches.iterrows()]
        frame = launches.set_index("id", drop=False)
        options = self._options(launches)
        scored = [r for r in records if r["split"] == "live" and r["probability"] and r["outcome"] is not None]
        live_report = None
        if scored:
            live_report = evaluate(
                [r["outcome"] for r in scored],
                pd.DataFrame([log[r["id"]]["probabilities"] for r in scored]),
                self.production.thresholds,
            )
        self.launches, self.log, self.records = frame, log, records
        self.options, self.live_report, self.live_scored = options, live_report, len(scored)

    def _record(self, row, entry):
        """One launch as the dashboard shows it, with its honest prediction if any."""
        probability = thresholds = kind = predicted_at = None
        if row["id"] in self.test.index:
            split, kind = "test", "held-out"
            probability = self.test.loc[row["id"]].to_dict()
            thresholds = self.evaluation.thresholds
        elif row["source"] == "live":
            split = "live"
            if entry:
                probability, thresholds = entry["probabilities"], entry["thresholds"]
                kind, predicted_at = entry["kind"], entry["predicted_at"]
        else:
            split = "train"
        result = _clean(row["outcome"])
        verdict = call = votes = None
        if probability:
            call = probability["consensus"] >= thresholds["consensus"]
            votes = sum(probability[m] >= thresholds[m] for m in MODEL_NAMES)
            if result is None:
                verdict = "pending"
            else:
                verdict = {(True, 1): "hit", (True, 0): "false_alarm",
                           (False, 1): "miss", (False, 0): "clear"}[(call, int(result))]
            probability = {k: round(float(v), 4) for k, v in probability.items()}
        return {
            "id": row["id"], "name": row["name"], "window_start": pd.Timestamp(row["window_start"]).isoformat(),
            "provider": row["launch_service_provider.name"], "sector": row["launch_service_provider.type"],
            "vehicle": row["rocket.configuration.full_name"], "family": row["rocket.configuration.family"],
            "site": row["pad.location.name"], "pad": row["pad.name"], "country": row["pad.country_code"],
            "latitude": _clean(row["pad.latitude"]), "longitude": _clean(row["pad.longitude"]),
            "orbit": row["mission.orbit.abbrev"], "mission": row["mission.type"],
            "status": row["status.abbrev"], "outcome": None if result is None else int(result),
            "split": split, "kind": kind, "predicted_at": predicted_at, "probability": probability,
            "threshold": thresholds["consensus"] if thresholds else None,
            "flagged": None if call is None else bool(call), "votes": votes, "verdict": verdict,
        }

    def _options(self, launches):
        """Choices for the prediction form, with current launch counts and typical weather."""
        done = launches[launches["outcome"].notna()]
        latest = lambda by: done.groupby(by).tail(1)

        def counts(row, prefix):
            return {"count": int(row[f"{prefix}_launch_attempt_count"]),
                    "count_year": int(row[f"{prefix}_launch_attempt_count_year"]), "year": int(row["year"])}

        providers = [{"name": r["launch_service_provider.name"], "type": r["launch_service_provider.type"],
                      **counts(r, "agency")} for _, r in latest("launch_service_provider.name").iterrows()]
        vehicles = [{"id": int(r["rocket.configuration.id"]), "name": _vehicle_name(r),
                     "family": r["rocket.configuration.family"], "provider": r["launch_service_provider.name"],
                     "pad": int(r["pad.id"]), "orbit": r["mission.orbit.abbrev"], "mission": r["mission.type"],
                     "flights": int(r["rocket_model_experience"]), "year": int(r["year"])}
                    for _, r in latest("rocket.configuration.id").iterrows()]
        sites = {r["pad.location.name"]: counts(r, "location") for _, r in latest("pad.location.name").iterrows()}
        pads = [{"id": int(r["pad.id"]), "name": r["pad.name"], "location": r["pad.location.name"],
                 "country": r["pad.country_code"], **counts(r, "pad")} for _, r in latest("pad.id").iterrows()]
        for items in (providers, vehicles, pads):
            items.sort(key=lambda o: o["name"])

        keys = {i.column: i.key for i in INPUTS}
        medians = lambda g: {keys[c]: round(float(v), 1) for c, v in g[WEATHER_COLUMNS].median().items()}
        orbital = done[done["orbital_launch_attempt_count"] > 0].iloc[-1]
        return {
            "inputs": [{"key": i.key, "label": i.label, "group": i.group, "unit": i.unit,
                        "categorical": i.categorical, **self._range(i, launches)}
                       for i in INPUTS if i.key not in TIMING],
            "providers": providers, "vehicles": vehicles, "pads": pads, "sites": sites,
            "orbits": sorted(done["mission.orbit.abbrev"].unique(),
                             key=lambda o: (ORBIT_DIFFICULTY.get(o, 99), o)),
            "missions": sorted(done["mission.type"].unique()),
            "orbital": counts(orbital, "orbital"),
            "weather": {name: medians(group) for name, group in done.groupby("pad.location.name")},
        }

    @staticmethod
    def _range(spec, launches):
        if spec.categorical:
            return {}
        values = launches[spec.column].dropna()
        return {"min": float(values.min()), "max": float(values.max()),
                "limits": LIMITS.get(spec.key, COUNT_LIMITS)}

    # -- Scenarios ---------------------------------------------------------

    @staticmethod
    def to_row(scenario):
        values = scenario.model_dump()
        day = values.pop("date")
        values |= {"year": day.year, "month": day.month, "weekday": day.weekday()}
        return pd.DataFrame([{BY_KEY[k].column: v for k, v in values.items()}])

    def assess(self, row, model):
        """Probability, risk class, votes and contributions for one launch."""
        probability = model.predict(row).iloc[0]
        contributions = {}
        for name, (base, values) in model.explain(row).items():
            ranked = values.iloc[0].sort_values(key=np.abs, ascending=False)
            contributions[name] = {"baseline": base, "total": float(base + ranked.sum()), "items": [
                {"key": key, "label": BY_KEY[key].label, "value": self._display(key, row.iloc[0]),
                 "contribution": float(value)} for key, value in ranked.items()]}
        votes = {m: bool(probability[m] >= model.thresholds[m]) for m in MODEL_NAMES}
        return {
            "probability": {k: float(v) for k, v in probability.items()}, "thresholds": model.thresholds,
            "risk": model.risk_class(probability["consensus"]), "base_rate": model.base_rate,
            "votes": votes, "contributions": contributions,
        }

    @staticmethod
    def _display(key, row):
        spec, value = BY_KEY[key], _clean(row[BY_KEY[key].column])
        if key == "weekday":
            return WEEKDAYS[int(value)]
        if isinstance(value, float):
            value = int(value) if value.is_integer() else round(value, 1)
        return f"{value} {spec.unit}".strip()

    def predict(self, scenario):
        row = self.to_row(scenario)
        return {**self.assess(row, self.production), "notices": self._notices(scenario)}

    def _notices(self, scenario):
        """Where a scenario leaves the range of data the models learned from."""
        history = self.launches[self.launches["source"] == "history"]
        unseen, outside = [], []
        for spec in INPUTS:
            if spec.key in TIMING:
                continue
            value, seen = getattr(scenario, spec.key), history[spec.column]
            if spec.categorical:
                if value not in set(seen):
                    unseen.append(f"{spec.label.lower()} “{value}”")
            elif not seen.min() <= value <= seen.max():
                outside.append(f"{spec.label.lower()} ({seen.min():g}–{seen.max():g})")
        notices = []
        if unseen:
            notices.append(f"Not in the 2014–2025 training data: {', '.join(unseen)}.")
        if outside:
            notices.append(f"Outside the range seen in training: {', '.join(outside)}.")
        return notices

    def sweep(self, scenario, key):
        """Consensus probability as one input varies and the rest stay fixed."""
        spec, row = BY_KEY[key], self.to_row(scenario)
        history = self.launches[self.launches["source"] == "history"][spec.column]
        if spec.categorical:
            values = sorted(history.unique())
        else:
            low, high = float(history.min()), float(history.max())
            values = np.linspace(low, high, SWEEP_POINTS)
            values = [float(v) for v in (values if key in LIMITS else np.unique(values.round()))]
        rows = pd.concat([row] * len(values), ignore_index=True)
        rows[spec.column] = values
        result = self.production.predict(rows)["consensus"]
        return {"key": key, "label": spec.label, "unit": spec.unit, "categorical": spec.categorical,
                "threshold": self.production.thresholds["consensus"],
                "points": [{"value": v, "probability": float(p)} for v, p in zip(values, result)]}

    def explain_launch(self, launch_id):
        if launch_id not in self.launches.index:
            raise HTTPException(404, "Launch not found.")
        launch = self.launches.loc[launch_id]
        record = next(r for r in self.records if r["id"] == launch_id)
        row, model, note = launch[INPUT_COLUMNS].to_frame().T, self.evaluation, None
        if record["split"] == "live":
            entry, model = self.log.get(launch_id), self.production
            if entry is None:
                raise HTTPException(409, "No prediction yet. This launch is awaiting a weather forecast.")
            row = pd.DataFrame([entry["inputs"]])
            if entry["model_version"] != self.bundle["version"]:
                note = "The models changed after this prediction was logged, so this explanation may differ from it."
        elif record["split"] == "train":
            note = "The model was trained on this launch, so its prediction is not a fair test."
        return {"launch": record, "note": note, **self.assess(row.infer_objects(), model)}

    def scenario_of(self, launch_id):
        """A real launch's inputs, as a starting point for a simulation."""
        if launch_id not in self.launches.index:
            raise HTTPException(404, "Launch not found.")
        launch = self.launches.loc[launch_id]
        if launch[INPUT_COLUMNS].isna().any():
            raise HTTPException(409, "This launch is awaiting a weather forecast.")
        result = {"date": launch["window_start_date"]}
        for spec in INPUTS:
            if spec.key not in TIMING:
                value = _clean(launch[spec.column])
                result[spec.key] = int(value) if not spec.categorical and spec.key not in LIMITS else value
        return result

    # -- Sync --------------------------------------------------------------

    def start_sync(self):
        """Start a background sync. Returns False if one is already running."""
        with self._sync_guard:
            if self.sync_state["running"]:
                return False
            self.sync_state = {"running": True, "error": None}
        threading.Thread(target=self._run_sync, daemon=True).start()
        return True

    def _run_sync(self):
        error = None
        try:
            live.sync(self.production, self.bundle["version"])
            self.refresh()
        except live.SyncError as problem:
            error = str(problem)
        except Exception as problem:        # Report it in the UI rather than dying silently
            error = f"Sync failed unexpectedly ({type(problem).__name__}). Saved data is unchanged."
            print(f"Sync failed: {problem!r}")
        self.sync_state = {"running": False, "error": error}

    def status(self):
        return {**self.sync_state, "last": live.last_sync(), "stale": live.is_stale(),
                "model_version": self.bundle["version"]}


def create_app(auto_sync=False, service=None):
    service = service or Service()

    @asynccontextmanager
    async def lifespan(_):
        if auto_sync and live.is_stale():
            service.start_sync()
        yield

    app = FastAPI(title="IGNITION", lifespan=lifespan)
    app.add_middleware(GZipMiddleware, minimum_size=2000)
    app.state.service = service

    @app.get("/api/status")
    def status():
        return service.status()

    @app.post("/api/sync", status_code=202)
    def sync():
        service.start_sync()
        return service.status()

    @app.get("/api/launches")
    def launches():
        return service.records

    @app.get("/api/models")
    def models():
        return {**service.metrics, "names": ALL_NAMES, "live": service.live_report,
                "live_scored": service.live_scored, "input_labels": {i.key: i.label for i in INPUTS}}

    @app.get("/api/options")
    def options():
        return service.options

    @app.get("/api/launches/{launch_id}/explain")
    def explain(launch_id: str):
        return service.explain_launch(launch_id)

    @app.get("/api/launches/{launch_id}/scenario")
    def scenario(launch_id: str):
        return service.scenario_of(launch_id)

    @app.post("/api/predict")
    def predict(scenario: Scenario):
        _reject_inconsistent(scenario)
        return service.predict(scenario)

    @app.post("/api/sweep")
    def sweep(request: SweepRequest):
        if request.key not in BY_KEY or request.key in TIMING:
            raise HTTPException(422, "Unknown input.")
        return service.sweep(request.scenario, request.key)

    if config.DASHBOARD_DIST.exists():
        app.mount("/", StaticFiles(directory=config.DASHBOARD_DIST, html=True))
    else:
        @app.get("/", response_class=HTMLResponse)
        def not_built():
            return "<p>The dashboard is not built yet. Run: <code>cd dashboard && npm install && npm run build</code></p>"
    return app


def _reject_inconsistent(scenario):
    problems = _inconsistencies(scenario)
    if problems:
        raise HTTPException(422, " ".join(problems))
