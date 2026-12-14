"""
Feature engineering, shared by training, live scoring and the what-if tool.

Adapted from the helpers in `04_feature_engineering_and_ML.ipynb`, with these
corrections:

- Pad/location "total" counts are not used. The API reports them as of the day
  of collection, so for older launches they include future launches.
- Rocket experience is counted over the full launch history instead of
  restarting at the train/test boundary.
- Categories go through one encoder fitted on the training data.
- `new_rocket_flag` is based on rocket experience. It previously used the
  global orbital launch counter, which is only below 10 for suborbital flights.
- Mars and asteroid missions are ranked with the other deep-space orbits.
"""

from dataclasses import dataclass

import numpy as np
import pandas as pd
from sklearn.base import BaseEstimator, TransformerMixin
from sklearn.compose import ColumnTransformer
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import OneHotEncoder, StandardScaler

NEW_ENTITY_THRESHOLD = 10
RARE_CATEGORY_FRACTION = 0.01
FAILURE_STATUSES = ("Failure", "Partial Failure")
RESOLVED_STATUSES = ("Success", *FAILURE_STATUSES)

# 1 = easiest (suborbital), 6 = hardest (deep space), after ESA's orbit types
ORBIT_DIFFICULTY = {
    "Sub": 1,
    "LEO": 2, "VLEO": 2, "PO": 2,
    "SSO": 3, "Helio-N/A": 3,
    "MEO": 4, "Elliptical": 4, "HEO": 4,
    "GTO": 5, "GSTO": 5, "Super-GTO": 5,
    "GEO": 6, "Direct-GEO": 6, "GSO": 6, "LO": 6, "L1-point": 6, "L2": 6,
    "Mars": 6, "Asteroid": 6,
}
DEFAULT_ORBIT_DIFFICULTY = 2


@dataclass(frozen=True)
class Input:
    """One model input: its API key, dataset column and display metadata."""

    key: str
    column: str
    label: str
    group: str
    unit: str = ""
    categorical: bool = False


INPUTS = [
    Input("provider", "launch_service_provider.name", "Launch provider", "Vehicle", categorical=True),
    Input("provider_type", "launch_service_provider.type", "Provider sector", "Vehicle", categorical=True),
    Input("rocket_family", "rocket.configuration.family", "Rocket family", "Vehicle", categorical=True),
    Input("rocket_experience", "rocket_model_experience", "Rocket model flights", "Experience"),
    Input("agency_count", "agency_launch_attempt_count", "Provider launches", "Experience"),
    Input("agency_count_year", "agency_launch_attempt_count_year", "Provider launches this year", "Experience"),
    Input("pad_count", "pad_launch_attempt_count", "Pad launches", "Experience"),
    Input("pad_count_year", "pad_launch_attempt_count_year", "Pad launches this year", "Experience"),
    Input("location_count", "location_launch_attempt_count", "Site launches", "Experience"),
    Input("location_count_year", "location_launch_attempt_count_year", "Site launches this year", "Experience"),
    Input("orbital_count", "orbital_launch_attempt_count", "Worldwide orbital launches", "Experience"),
    Input("orbital_count_year", "orbital_launch_attempt_count_year", "Worldwide orbital launches this year", "Experience"),
    Input("mission_type", "mission.type", "Mission type", "Mission", categorical=True),
    Input("orbit", "mission.orbit.abbrev", "Target orbit", "Mission", categorical=True),
    Input("location", "pad.location.name", "Launch site", "Site", categorical=True),
    Input("country", "pad.country_code", "Launch country", "Site", categorical=True),
    Input("year", "year", "Year", "Timing"),
    Input("month", "month", "Month", "Timing"),
    Input("weekday", "weekday", "Day of week", "Timing"),
    Input("wind_speed", "weather.daily.wind_speed_10m_max", "Max wind speed", "Weather", "km/h"),
    Input("wind_gusts", "weather.daily.wind_gusts_10m_max", "Max wind gusts", "Weather", "km/h"),
    Input("rain", "weather.daily.rain_sum", "Rain", "Weather", "mm"),
    Input("snow", "weather.daily.snowfall_sum", "Snowfall", "Weather", "cm"),
    Input("cloud_mean", "weather.daily.cloud_cover_mean", "Mean cloud cover", "Weather", "%"),
    Input("cloud_max", "weather.daily.cloud_cover_max", "Max cloud cover", "Weather", "%"),
    Input("temp_min", "weather.daily.temperature_2m_min", "Min temperature", "Weather", "°C"),
    Input("temp_max", "weather.daily.temperature_2m_max", "Max temperature", "Weather", "°C"),
    Input("humidity", "weather.daily.relative_humidity_2m_max", "Max humidity", "Weather", "%"),
    Input("pressure", "weather.daily.surface_pressure_max", "Max surface pressure", "Weather", "hPa"),
]
BY_KEY = {i.key: i for i in INPUTS}
KEY_OF_COLUMN = {i.column: i.key for i in INPUTS}
INPUT_COLUMNS = [i.column for i in INPUTS]
WEATHER_COLUMNS = [i.column for i in INPUTS if i.group == "Weather"]

# Orbit is encoded as an ordinal difficulty rank, not one-hot
ONE_HOT_COLUMNS = [i.column for i in INPUTS if i.categorical and i.key != "orbit"]

# Engineered feature -> the input it is derived from. Used to report
# explanations in terms of inputs a person can recognise.
DERIVED_FROM = {
    "log_agency_launches": "agency_count",
    "log_pad_launches": "pad_count",
    "rocket_maturity": "rocket_experience",
    "new_rocket_flag": "rocket_experience",
    "new_pad_flag": "pad_count",
    "new_agency_flag": "agency_count",
    "orbit_difficulty": "orbit",
    "is_weekend": "weekday",
    "high_wind_flag": "wind_speed",
    "high_rain_flag": "rain",
    "hot_flag": "temp_max",
    "cold_flag": "temp_min",
}
NUMERIC_FEATURES = [i.column for i in INPUTS if not i.categorical] + list(DERIVED_FROM)


def add_time_features(launches):
    """Derive year, month and weekday (Monday = 0) from the launch window."""
    start = pd.to_datetime(launches["window_start"], utc=True, format="ISO8601")
    return launches.assign(year=start.dt.year, month=start.dt.month, weekday=start.dt.weekday)


def prepare_launches(launches):
    """
    Sort launches by time and add every per-launch input.

    Rocket experience is the number of flights of that rocket configuration up
    to and including the launch, so it only ever depends on the past. Counting
    starts in 2014, where the dataset begins.
    """
    launches = add_time_features(launches)
    order = pd.to_datetime(launches["window_start"], utc=True, format="ISO8601")
    launches = launches.assign(_t=order).sort_values(["_t", "id"]).drop(columns="_t").reset_index(drop=True)
    launches["rocket_model_experience"] = launches.groupby("rocket.configuration.id").cumcount() + 1
    launches["outcome"] = outcome(launches["status.abbrev"])
    return launches


def outcome(status):
    """1 = failure or partial failure, 0 = success, NaN = not yet known."""
    return pd.Series(
        np.select([status.isin(FAILURE_STATUSES), status == "Success"], [1.0, 0.0], np.nan), index=status.index
    )


class FeatureBuilder(BaseEstimator, TransformerMixin):
    """Add engineered features. Weather cut-offs are learned from training data."""

    def fit(self, X, y=None):
        self.wind_p90_ = X["weather.daily.wind_speed_10m_max"].quantile(0.9)
        self.rain_p90_ = X["weather.daily.rain_sum"].quantile(0.9)
        self.temp_p90_ = X["weather.daily.temperature_2m_max"].quantile(0.9)
        self.temp_p10_ = X["weather.daily.temperature_2m_min"].quantile(0.1)
        return self

    def transform(self, X):
        return X.assign(
            log_agency_launches=np.log1p(X["agency_launch_attempt_count"]),
            log_pad_launches=np.log1p(X["pad_launch_attempt_count"]),
            rocket_maturity=np.log1p(X["rocket_model_experience"]),
            new_rocket_flag=(X["rocket_model_experience"] < NEW_ENTITY_THRESHOLD).astype(int),
            new_pad_flag=(X["pad_launch_attempt_count"] < NEW_ENTITY_THRESHOLD).astype(int),
            new_agency_flag=(X["agency_launch_attempt_count"] < NEW_ENTITY_THRESHOLD).astype(int),
            orbit_difficulty=X["mission.orbit.abbrev"].map(ORBIT_DIFFICULTY).fillna(DEFAULT_ORBIT_DIFFICULTY),
            is_weekend=(X["weekday"] >= 5).astype(int),
            high_wind_flag=(X["weather.daily.wind_speed_10m_max"] > self.wind_p90_).astype(int),
            high_rain_flag=(X["weather.daily.rain_sum"] > self.rain_p90_).astype(int),
            hot_flag=(X["weather.daily.temperature_2m_max"] > self.temp_p90_).astype(int),
            cold_flag=(X["weather.daily.temperature_2m_min"] < self.temp_p10_).astype(int),
        )


def make_preprocessor():
    """Unfitted pipeline: raw launch inputs -> scaled, encoded feature matrix."""
    encoder = OneHotEncoder(
        min_frequency=RARE_CATEGORY_FRACTION,       # Rare categories share one column
        handle_unknown="infrequent_if_exist",       # Unseen ones join them
        sparse_output=False,
    )
    return Pipeline([
        ("build", FeatureBuilder()),
        ("encode", ColumnTransformer([
            ("num", StandardScaler(), NUMERIC_FEATURES),
            ("cat", encoder, ONE_HOT_COLUMNS),
        ])),
    ])


def feature_sources(preprocessor):
    """For each output column of a fitted preprocessor, the input key it came from."""
    encoder = preprocessor["encode"].named_transformers_["cat"]
    sources = [DERIVED_FROM.get(f) or KEY_OF_COLUMN[f] for f in NUMERIC_FEATURES]
    for column, width in zip(ONE_HOT_COLUMNS, (len(n) for n in _encoded_categories(encoder))):
        sources += [KEY_OF_COLUMN[column]] * width
    return sources


def _encoded_categories(encoder):
    """Output columns per one-hot input, with rare categories merged into one."""
    for categories, rare in zip(encoder.categories_, encoder.infrequent_categories_):
        rare = set() if rare is None else set(rare)
        yield [c for c in categories if c not in rare] + (["Other"] if rare else [])
