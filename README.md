# Rocket Launch Failure Prediction

Can a launch failure be predicted from what is known before liftoff? This project trains three machine learning models on every orbital and suborbital launch recorded from 2014 to 2025, then follows new launches in **IGNITION**, a live dashboard that compares each prediction with what actually happened.

![Mission Overview: countdown and predicted risk for the next launch, a globe centred on its pad, and the launches that follow](docs/assets/dashboard_overview.png)

## Quick start

You need Python 3.11 or newer and Node.js 22 or newer.

```bash
git clone <this repository>
cd rocket-launch-failure-prediction

python -m venv .venv
.venv\Scripts\activate              # macOS and Linux: source .venv/bin/activate
pip install -r requirements.txt

cd dashboard
npm install
npm run build
cd ..

python -m launchrisk serve
```

Open <http://127.0.0.1:8000>. The first start trains the models, which takes a minute or two.

The launch data is included, so the dashboard also works offline. When online, it looks for new launches and outcomes on start if its data is more than 6 hours old.

| Command | What it does |
| --- | --- |
| `python -m launchrisk serve` | Start the dashboard. Add `--no-sync` to stay offline. |
| `python -m launchrisk sync` | Download new launches, weather and outcomes |
| `python -m launchrisk train` | Retrain and re-evaluate the models |
| `python -m pytest` | Run the tests |

## IGNITION, the dashboard

| Section | What you can do |
| --- | --- |
| Mission Overview | See the next launch and every prediction against its actual outcome |
| Risk Prediction | Describe a launch and get a printable risk assessment, with model votes and contributing factors |
| Model Intelligence | Compare models on the test set and on live 2026 launches |
| Explainability | See which inputs drove any prediction, using SHAP values |
| Launch Explorer | Search, filter and map all launches, and compare providers and rocket families |
| What-if Simulation | Start from a real launch, change its inputs and watch the risk respond |

Sections are labelled **Recorded**, **Predicted** or **Simulated**, so hypothetical launches are never mistaken for recorded ones.

![Explainability: the inputs that raised or lowered the predicted risk of one launch](docs/assets/dashboard_explain.png)

![What-if Simulation: changing a launch's inputs and seeing the new risk](docs/assets/dashboard_whatif.png)

## How it works

![Pipeline: launch and weather data are collected, cleaned and turned into features. Evaluation models measure accuracy, production models score live launches, and both feed the dashboard.](docs/assets/pipeline.svg)

- **Data:** launches and outcomes from [Launch Library 2](https://thespacedevs.com/llapi), with launch-day weather from [Open-Meteo](https://open-meteo.com/).
- **Models:** Logistic Regression, Random Forest and XGBoost. A consensus averages the three.
- **Evaluation:** models train on the oldest 70% of launches and are tested on the newest 30%. Alert thresholds come from the training data only, and favour catching failures over avoiding false alarms.
- **Live predictions:** a second set of models trains on all of 2014–2025 and scores launches from 2026 on, which are never used for training. A prediction is frozen when its launch window opens. The log shows whether each one was made before launch or backfilled afterwards.

## Results

### Test set: 584 launches from February 2024 to December 2025, 19 of which failed

| Model | Failures caught | False alarms | Recall | Precision | ROC-AUC | PR-AUC |
| --- | --- | --- | --- | --- | --- | --- |
| **Consensus** | **14 of 19** | **52** | **0.74** | **0.21** | **0.90** | **0.34** |
| Logistic Regression | 17 of 19 | 177 | 0.89 | 0.09 | 0.90 | 0.26 |
| Random Forest | 15 of 19 | 104 | 0.79 | 0.13 | 0.88 | 0.34 |
| XGBoost | 14 of 19 | 69 | 0.74 | 0.17 | 0.89 | 0.34 |

![ROC and precision-recall curves of the consensus and individual models](docs/assets/model_curves.png)

### Live: 300 launches from 1 January to 14 December 2026, 8 of which failed

The consensus caught **3 of 8** failures, with 41 false alarms and a ROC-AUC of 0.80. That is weaker than on the test set. With so few failures both figures are uncertain: the 95% interval for test recall alone runs from 0.50 to 0.93. The dashboard keeps the live figures current.

### What the models rely on

Experience matters most: how often the rocket model, the pad and the provider have flown before. Weather plays a smaller part.

![Feature importance of the consensus model](docs/assets/feature_importance.png)

### Launches and failures over time

![Launches per year and the share that failed, 2014 to 2026](docs/assets/launches_per_year.png)

## The original study

This began as a research project, documented in [`project_report.pdf`](project_report.pdf) and [`04_feature_engineering_and_ML.ipynb`](04_feature_engineering_and_ML.ipynb). Both are kept as submitted, and the notebook still reproduces its published results:

| Model | Recall | Precision | F1 | PR-AUC |
| --- | --- | --- | --- | --- |
| Logistic Regression | 0.58 | 0.24 | 0.34 | 0.21 |
| Random Forest | 0.74 | 0.23 | 0.35 | 0.28 |
| XGBoost | 0.84 | 0.17 | 0.28 | 0.35 |

The dashboard keeps the same algorithms and settings but corrects the steps around them, so its numbers differ:

| In the study | In the dashboard |
| --- | --- |
| Pad and site totals were counted on the day of collection, so they included launches that had not happened yet | Not used |
| Rocket experience restarted at 1 in the test set | Counted over the full history |
| Training and test categories were encoded separately and did not always line up | One encoder, fitted on training data |
| The "new rocket" flag marked suborbital flights | Based on the rocket's own flight count |
| Mars and asteroid missions were ranked as easy as low Earth orbit | Ranked with other deep-space missions |
| XGBoost's alert threshold was set by hand | All thresholds set by time-ordered cross-validation |

PR-AUC is also calculated differently: the study used the area under the interpolated curve, and the dashboard uses average precision. The two columns are not directly comparable.

## Limitations

- **Not for operational use.** This is a research project, not a safety tool.
- **Few failures to learn from.** Only 105 of the 1,944 training launches failed or partly failed.
- **Most alerts are false alarms.** About 4 in 5 alerts on the test set were launches that succeeded.
- **Weather is a daily figure** for the launch site, not conditions at liftoff. Past launches use recorded weather, while upcoming ones use a forecast.
- **Rocket experience is counted from 2014,** so rockets that first flew earlier look newer than they are.
- **Importance is not cause.** SHAP values describe what the models use, not why rockets fail.

## Repository structure

```text
01_launch_data_collection.py         Download launches, 2014–2025
02_weather_data_collection.py        Download launch-day weather
03_data_cleaning.py                  Clean and fill missing values
04_feature_engineering_and_ML.ipynb  Original study
DEMO data collection/                Short demos of the two APIs
launchrisk/                          Features, models, live sync and API
dashboard/                           React and TypeScript interface
data/live/                           Launches from 2026 on, and the prediction log
docs/make_assets.py                  Builds the charts and flowchart in this README
tests/                               Automated tests
```

To rebuild the 2014–2025 dataset from scratch, run scripts 01 to 03 in order. The APIs limit how fast data can be downloaded, so this takes several hours. Both download scripts save their progress, but only `01_launch_data_collection.py` resumes where it stopped.

To work on the interface with live reload, run `python -m launchrisk serve` and, in a second terminal, `npm run dev` inside `dashboard/`.

## License

See [LICENSE](LICENSE).
