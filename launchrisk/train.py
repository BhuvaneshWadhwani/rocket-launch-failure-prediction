"""
Train, evaluate and save the models.

Two sets are fitted with the same procedure:

- evaluation: trained on the oldest 70% of 2014-2025 and tested on the newest
  30%. Every reported test metric comes from these.
- production: trained on all of 2014-2025. These score live launches and user
  input. Launches from 2026 on are never used for training.
"""

import hashlib
import json
from datetime import datetime, timezone

import joblib
import numpy as np
import pandas as pd
from sklearn.metrics import (
    average_precision_score, confusion_matrix, precision_recall_curve, roc_auc_score, roc_curve,
)

from . import config
from .features import prepare_launches
from .models import ALL_NAMES, RiskModel

METRICS = ("accuracy", "precision", "recall", "f1", "roc_auc", "pr_auc")


def load_history():
    """The cleaned 2014-2025 research dataset with model inputs added."""
    return prepare_launches(pd.read_csv(config.CLEANED_DATASET))


def data_version():
    """Short hash of the training data and modelling code."""
    digest = hashlib.sha256()
    here = config.ROOT / "launchrisk"
    for path in (config.CLEANED_DATASET, here / "features.py", here / "models.py"):
        digest.update(path.read_bytes().replace(b"\r\n", b"\n"))
    return digest.hexdigest()[:8]


def score_metrics(y, probability, threshold):
    """Headline metrics. Values that are undefined for this sample are None."""
    y, probability = np.asarray(y, dtype=int), np.asarray(probability)
    tn, fp, fn, tp = confusion_matrix(y, probability >= threshold, labels=[0, 1]).ravel()
    both = 0 < y.sum() < len(y)
    ratio = lambda a, b: float(a / b) if b else None
    return {
        "accuracy": ratio(tp + tn, len(y)),
        "precision": ratio(tp, tp + fp),
        "recall": ratio(tp, tp + fn),
        "f1": ratio(2 * tp, 2 * tp + fp + fn),
        "roc_auc": float(roc_auc_score(y, probability)) if both else None,
        "pr_auc": float(average_precision_score(y, probability)) if both else None,
        "confusion": {"tn": int(tn), "fp": int(fp), "fn": int(fn), "tp": int(tp)},
    }


def bootstrap_intervals(y, probability, threshold, rounds=1000):
    """95% percentile intervals from resampling launches with replacement."""
    rng = np.random.default_rng(config.SEED)
    y, probability = np.asarray(y, dtype=int), np.asarray(probability)
    draws = []
    for _ in range(rounds):
        sample = rng.integers(0, len(y), len(y))
        draws.append(score_metrics(y[sample], probability[sample], threshold))
    intervals = {}
    for metric in METRICS:
        values = [d[metric] for d in draws if d[metric] is not None]
        intervals[metric] = [float(v) for v in np.percentile(values, [2.5, 97.5])] if values else None
    return intervals


def curves(y, probability):
    fpr, tpr, _ = roc_curve(y, probability)
    precision, recall, _ = precision_recall_curve(y, probability)
    pairs = lambda x, y: [[round(float(a), 4), round(float(b), 4)] for a, b in zip(x, y)]
    # scikit-learn adds an artificial (recall 0, precision 1) end point, left out here
    return {"roc": pairs(fpr, tpr), "pr": pairs(recall[:-1][::-1], precision[:-1][::-1])}


def evaluate(y, probabilities, thresholds, with_curves=True):
    report = {}
    for name, label in ALL_NAMES.items():
        p, t = probabilities[name], thresholds[name]
        report[name] = {"label": label, "threshold": t, **score_metrics(y, p, t),
                        "intervals": bootstrap_intervals(y, p, t)}
        if with_curves:
            report[name]["curves"] = curves(y, p)
    return report


def train(log=print):
    history = load_history()
    split = int(len(history) * config.TRAIN_FRACTION)
    past, future = history.iloc[:split], history.iloc[split:]

    log(f"Evaluation models: training on {len(past)} launches, testing on {len(future)}...")
    evaluation = RiskModel().fit(past, past["outcome"])
    test = evaluation.predict(future)
    report = evaluate(future["outcome"], test, evaluation.thresholds)
    importance = {
        name: values.abs().mean().sort_values(ascending=False).round(5).to_dict()
        for name, (_, values) in evaluation.explain(future).items()
    }

    log(f"Production models: training on all {len(history)} launches...")
    production = RiskModel().fit(history, history["outcome"])

    config.MODEL_DIR.mkdir(exist_ok=True)
    joblib.dump({"evaluation": evaluation, "production": production, "version": data_version()},
                config.MODEL_DIR / "models.joblib")
    test.insert(0, "id", future["id"])
    test.to_csv(config.MODEL_DIR / "test_predictions.csv", index=False)
    summary = {
        "version": data_version(),
        "trained_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "split": {
            "train": {"n": len(past), "failures": int(past["outcome"].sum()),
                      "from": past["window_start_date"].min(), "to": past["window_start_date"].max()},
            "test": {"n": len(future), "failures": int(future["outcome"].sum()),
                     "from": future["window_start_date"].min(), "to": future["window_start_date"].max()},
            "production": {"n": len(history), "failures": int(history["outcome"].sum()),
                           "thresholds": production.thresholds, "base_rate": production.base_rate},
        },
        "test": report,
        "importance": importance,
    }
    (config.MODEL_DIR / "metrics.json").write_text(json.dumps(summary, indent=1), encoding="utf-8")

    for name, m in report.items():
        c = m["confusion"]
        log(f"  {ALL_NAMES[name]:20} recall {m['recall']:.2f}  precision {m['precision']:.2f}  F1 {m['f1']:.2f}  "
            f"ROC-AUC {m['roc_auc']:.3f}  PR-AUC {m['pr_auc']:.3f}  threshold {m['threshold']:.3f}  "
            f"[tn {c['tn']} fp {c['fp']} fn {c['fn']} tp {c['tp']}]")
    return summary


def load_models():
    """Load saved models, training first if they are missing or out of date."""
    path = config.MODEL_DIR / "models.joblib"
    if path.exists():
        bundle = joblib.load(path)
        if bundle["version"] == data_version():
            return bundle, json.loads((config.MODEL_DIR / "metrics.json").read_text(encoding="utf-8"))
        print("Training data or model code changed. Retraining...")
    train()
    return load_models()
