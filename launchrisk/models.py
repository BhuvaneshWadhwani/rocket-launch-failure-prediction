"""
The three classifiers from the research notebook, wrapped so they can be
compared, combined and explained on one scale.

Class weighting makes the raw scores far too high as probabilities, so each
model's score is calibrated with a logistic fit on out-of-fold predictions:

    log-odds(failure) = a * score + b

The consensus is the average of the three calibrated log-odds. SHAP values are
additive in each model's score, so they stay exact for the consensus too.
"""

import warnings
from dataclasses import dataclass, field

import numpy as np
import pandas as pd
import shap
import xgboost
from sklearn.ensemble import RandomForestClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import fbeta_score
from sklearn.model_selection import TimeSeriesSplit
from xgboost import XGBClassifier

from .config import CV_SPLITS, SEED
from .features import INPUT_COLUMNS, feature_sources, make_preprocessor

MODEL_NAMES = {"lr": "Logistic Regression", "rf": "Random Forest", "xgb": "XGBoost"}
ALL_NAMES = {"consensus": "Consensus", **MODEL_NAMES}


def make_classifiers(y):
    """Same algorithms and hyperparameters as the research notebook."""
    return {
        "lr": LogisticRegression(class_weight="balanced", C=10.0, max_iter=2000, random_state=SEED),
        "rf": RandomForestClassifier(
            n_estimators=500, class_weight="balanced", max_depth=4, random_state=SEED, n_jobs=-1
        ),
        "xgb": XGBClassifier(
            n_estimators=500, learning_rate=0.02, max_depth=4, min_child_weight=3, subsample=0.8,
            colsample_bytree=0.7, reg_alpha=3, reg_lambda=7, gamma=1.5,
            scale_pos_weight=(y == 0).sum() / (y == 1).sum(),
            objective="binary:logistic", eval_metric="aucpr", random_state=SEED,
        ),
    }


def raw_scores(classifiers, matrix):
    """Uncalibrated score per model: log-odds for LR and XGBoost, vote share for RF."""
    return pd.DataFrame({
        "lr": classifiers["lr"].decision_function(matrix),
        "rf": classifiers["rf"].predict_proba(matrix)[:, 1],
        "xgb": classifiers["xgb"].predict(matrix, output_margin=True).astype(float),
    })


def sigmoid(x):
    return 1 / (1 + np.exp(-np.asarray(x, dtype=float)))


def best_threshold(y, probability):
    """Cut-off with the highest F2 score, which weights recall above precision."""
    candidates = np.unique(probability)
    scores = [fbeta_score(y, probability >= t, beta=2, zero_division=0) for t in candidates]
    return float(candidates[int(np.argmax(scores))])


@dataclass
class RiskModel:
    """Preprocessing, three calibrated classifiers and their decision thresholds."""

    preprocessor: object = None
    classifiers: dict = field(default_factory=dict)
    calibration: dict = field(default_factory=dict)
    thresholds: dict = field(default_factory=dict)
    base_rate: float = 0.0

    def fit(self, X, y):
        """`X` must be in time order: calibration uses expanding-window folds."""
        X, y = X[INPUT_COLUMNS].reset_index(drop=True), np.asarray(y, dtype=int)
        self.base_rate = float(y.mean())

        folds, fold_labels = [], []
        for past, future in TimeSeriesSplit(CV_SPLITS).split(X):
            pre, classifiers = self._fit_classifiers(X.iloc[past], y[past])
            folds.append(raw_scores(classifiers, pre.transform(X.iloc[future])))
            fold_labels.append(y[future])
        oof, labels = pd.concat(folds, ignore_index=True), np.concatenate(fold_labels)

        for name in MODEL_NAMES:
            platt = LogisticRegression(C=1e6).fit(oof[[name]].to_numpy(), labels)
            self.calibration[name] = (float(platt.coef_[0, 0]), float(platt.intercept_[0]))
        calibrated = self._probabilities(oof)
        self.thresholds = {name: best_threshold(labels, calibrated[name]) for name in ALL_NAMES}

        self.preprocessor, self.classifiers = self._fit_classifiers(X, y)
        self._background = self.preprocessor.transform(X)
        return self

    @staticmethod
    def _fit_classifiers(X, y):
        pre = make_preprocessor()
        matrix = pre.fit_transform(X)
        classifiers = make_classifiers(y)
        for classifier in classifiers.values():
            classifier.fit(matrix, y)
        return pre, classifiers

    def _probabilities(self, scores):
        log_odds = pd.DataFrame({m: a * scores[m] + b for m, (a, b) in self.calibration.items()})
        log_odds.insert(0, "consensus", log_odds.mean(axis=1))
        return log_odds.apply(sigmoid)

    def _transform(self, X):
        with warnings.catch_warnings():     # Unseen categories are expected and handled
            warnings.filterwarnings("ignore", message="Found unknown categories")
            return self.preprocessor.transform(X[INPUT_COLUMNS])

    def predict(self, X):
        """Calibrated failure probability per model, plus the consensus."""
        return self._probabilities(raw_scores(self.classifiers, self._transform(X))).set_index(X.index)

    def explain(self, X):
        """
        SHAP values in calibrated log-odds, summed back to the original inputs.

        Returns {model: (baseline, DataFrame of contributions)}. For every row,
        baseline + contributions equals the log-odds behind `predict`.
        """
        matrix = self._transform(X)
        lr, rf, xgb = (self.classifiers[m] for m in MODEL_NAMES)

        centre = self._background.mean(axis=0)
        raw = {"lr": (float(lr.decision_function(centre[None])[0]), (matrix - centre) * lr.coef_[0])}

        explainer = shap.TreeExplainer(rf)
        raw["rf"] = (float(np.ravel(explainer.expected_value)[1]), explainer.shap_values(matrix)[..., 1])

        contributions = xgb.get_booster().predict(xgboost.DMatrix(matrix), pred_contribs=True).astype(float)
        raw["xgb"] = (float(contributions[0, -1]), contributions[:, :-1])

        sources = feature_sources(self.preprocessor)
        result = {}
        for name, (base, values) in raw.items():
            a, b = self.calibration[name]
            grouped = pd.DataFrame(a * values, index=X.index, columns=sources).T.groupby(level=0).sum().T
            result[name] = (a * base + b, grouped)
        consensus = (
            float(np.mean([base for base, _ in result.values()])),
            sum(values for _, values in result.values()) / len(result),
        )
        return {"consensus": consensus, **result}

    def risk_class(self, probability):
        """HIGH at or above the consensus alert threshold, ELEVATED above the base rate."""
        if probability >= self.thresholds["consensus"]:
            return "HIGH"
        return "ELEVATED" if probability >= self.base_rate else "NOMINAL"
