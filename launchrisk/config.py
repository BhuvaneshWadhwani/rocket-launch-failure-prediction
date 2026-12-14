"""Paths and constants shared across the package."""

from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

# Research dataset produced by scripts 01-03 (launches 2014-2025)
RAW_DATASET = ROOT / "launch_dataset.csv"
CLEANED_DATASET = ROOT / "launch_dataset_cleaned.csv"

# Live snapshot (2026 onwards) maintained by `launchrisk.live`
LIVE_DIR = ROOT / "data" / "live"

MODEL_DIR = ROOT / "models"
DASHBOARD_DIST = ROOT / "dashboard" / "dist"

SEED = 111              # Same seed as the research notebook
TRAIN_FRACTION = 0.7    # Chronological split, as in the notebook
CV_SPLITS = 5
LIVE_START = "2026-01-01T00:00:00Z"
STALE_AFTER_HOURS = 6
