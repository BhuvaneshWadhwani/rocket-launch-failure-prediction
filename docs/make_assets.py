"""
Build the README charts and flowchart in the dashboard's colours.

Run from the project root: python docs/make_assets.py
Dashboard screenshots in docs/assets are taken by hand from the running app.
"""

import sys
from pathlib import Path

import matplotlib.pyplot as plt

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from launchrisk.features import INPUTS          # noqa: E402
from launchrisk.live import all_launches        # noqa: E402
from launchrisk.train import load_models        # noqa: E402

OUT = Path(__file__).resolve().parent / "assets"
PANEL, LINE, INK, SOFT = "#111B2A", "#253449", "#E8EEF8", "#A9B8CD"
BLUE, RED, NEUTRAL = "#4DA3FF", "#FF4D61", "#55708F"

plt.rcParams.update({
    "figure.facecolor": PANEL, "axes.facecolor": PANEL, "savefig.facecolor": PANEL,
    "axes.edgecolor": LINE, "axes.labelcolor": SOFT, "axes.titlecolor": INK, "text.color": INK,
    "xtick.color": SOFT, "ytick.color": SOFT, "grid.color": LINE, "axes.axisbelow": True,
    "axes.spines.top": False, "axes.spines.right": False, "axes.spines.left": False,
    "axes.titleweight": "bold", "axes.titlelocation": "left", "axes.titlesize": 13, "axes.titlepad": 14,
    "font.family": "sans-serif", "font.sans-serif": ["Segoe UI", "Helvetica", "Arial", "DejaVu Sans"],
    "font.size": 11, "xtick.major.size": 0, "ytick.major.size": 0, "legend.frameon": False,
})


def save(fig, name):
    fig.savefig(OUT / name, dpi=200, bbox_inches="tight", pad_inches=0.3)
    plt.close(fig)


def launches_per_year():
    done = all_launches().dropna(subset=["outcome"])
    years = done.groupby("year")["outcome"].agg(["size", "sum"])
    fig, (volume, rate) = plt.subplots(1, 2, figsize=(11, 3.8), gridspec_kw={"wspace": 0.16})
    volume.bar(years.index, years["size"], color=NEUTRAL, width=0.7)
    volume.set_title("Launches per year")
    share = years["sum"] / years["size"] * 100
    rate.bar(years.index, share, color=RED, width=0.7)
    rate.set_title("Share that failed (%)")
    for axis in (volume, rate):
        axis.grid(axis="y")
        axis.set_xticks(years.index[::2])
    last = short_date(done["window_start"].max())
    fig.text(0.125, -0.04, f"{years.index[-1]} covers launches up to {last}. Failures include partial failures.",
             color=SOFT, fontsize=9.5)
    save(fig, "launches_per_year.png")


def short_date(value):
    return f"{str(value)[8:10]}/{str(value)[5:7]}/{str(value)[:4]}"


def model_curves(metrics):
    fig, axes = plt.subplots(1, 2, figsize=(11, 4.6), gridspec_kw={"wspace": 0.2})
    test = metrics["test"]
    for axis, kind, labels in (
        (axes[0], "roc", ("ROC curve", "False positive rate", "True positive rate")),
        (axes[1], "pr", ("Precision-recall curve", "Recall", "Precision")),
    ):
        for name in ("lr", "rf", "xgb", "consensus"):
            main = name == "consensus"
            axis.plot(*zip(*test[name]["curves"][kind]), color=BLUE if main else NEUTRAL, lw=2.2 if main else 1.2,
                      label="Consensus" if main else "Individual models" if name == "lr" else None)
        axis.set(title=labels[0], xlabel=labels[1], ylabel=labels[2], xlim=(0, 1), ylim=(0, 1.02))
        axis.grid()
    base = metrics["split"]["test"]["failures"] / metrics["split"]["test"]["n"]
    axes[0].plot([0, 1], [0, 1], color=SOFT, lw=1, ls=":", label="Random guessing")
    axes[1].axhline(base, color=SOFT, lw=1, ls=":")
    axes[0].legend(loc="lower right")
    save(fig, "model_curves.png")


def feature_importance(metrics):
    labels = {i.key: i.label for i in INPUTS}
    top = list(metrics["importance"]["consensus"].items())[:12][::-1]
    fig, axis = plt.subplots(figsize=(11, 4.6))
    axis.barh([labels[k] for k, _ in top], [v for _, v in top], color=BLUE, height=0.6)
    axis.set(title="What the consensus model relies on", xlabel="Mean absolute SHAP value on the test set (log-odds)")
    axis.grid(axis="x")
    save(fig, "feature_importance.png")


def pipeline():
    """Flowchart as SVG. Boxes sit on a three-column grid."""
    width, box, columns = 960, 260, (40, 330, 620)
    parts = []

    def node(x, y, title, lines, w=box, h=84, accent=LINE, dashed=False):
        dash = ' stroke-dasharray="6 5"' if dashed else ""
        parts.append(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="9" fill="#18253A" stroke="{accent}" stroke-width="1.5"{dash}/>')
        parts.append(f'<text x="{x + 18}" y="{y + 30}" class="t">{title}</text>')
        for i, line in enumerate(lines):
            parts.append(f'<text x="{x + 18}" y="{y + 52 + i * 19}" class="s">{line}</text>')

    def arrow(path, color=SOFT, dashed=False):
        dash = ' stroke-dasharray="6 5"' if dashed else ""
        head = "live" if color == BLUE else "head"
        parts.append(f'<path d="{path}" fill="none" stroke="{color}" stroke-width="1.8" marker-end="url(#{head})"{dash}/>')

    parts.append(f'<rect x="24" y="24" width="582" height="134" rx="12" fill="none" stroke="{LINE}" stroke-width="1.5"/>')
    parts.append('<text x="42" y="49" class="s">Public data sources</text>')
    node(40, 62, "Launch Library 2", ["Launches and outcomes"], h=80)
    node(330, 62, "Open-Meteo", ["Launch-day weather"], h=80)

    node(columns[0], 214, "Collect", ["01 launches, 02 weather"])
    node(columns[1], 214, "Clean", ["03 data cleaning, 2014–2025"])
    node(columns[2], 214, "Engineer features", ["Experience, orbit, weather"])
    arrow("M170 158V207")
    arrow("M300 256H323")
    arrow("M590 256H613")

    node(columns[0], 366, "Research notebook", ["04 original study and report", "Kept as submitted"], h=100, dashed=True)
    node(columns[1], 366, "Evaluation models", ["Train on oldest 70%", "Test on newest 30%"], h=100)
    node(columns[2], 366, "Production models", ["Train on all of 2014–2025", "Score 2026 launches"], h=100, accent=BLUE)
    arrow("M430 298V332H170V359", dashed=True)
    arrow("M700 298V332H460V359")
    arrow("M750 298V359")
    arrow("M606 91H920V416H887", color=BLUE)
    parts.append('<text x="626" y="80" class="s">Live sync: new launches, forecasts, outcomes</text>')

    node(columns[1], 526, "Mission-control dashboard",
         ["Prediction vs actual, model comparison, explanations, launch explorer, what-if"], w=550, accent="#39D98A")
    arrow("M460 466V519")
    arrow("M750 466V519")

    svg = f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} 636" role="img" aria-label="Project pipeline, from public data sources to the dashboard">
<style>text{{font-family:'Segoe UI',Helvetica,Arial,sans-serif}}.t{{font-size:17px;font-weight:600;fill:{INK}}}.s{{font-size:14px;fill:{SOFT}}}</style>
<defs>{"".join(f'<marker id="{i}" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L10 5L0 10z" fill="{c}"/></marker>' for i, c in (("head", SOFT), ("live", BLUE)))}</defs>
<rect width="{width}" height="636" rx="14" fill="{PANEL}"/>
{chr(10).join(parts)}
</svg>
"""
    (OUT / "pipeline.svg").write_text(svg, encoding="utf-8", newline="\n")


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    _, report = load_models()
    launches_per_year()
    model_curves(report)
    feature_importance(report)
    pipeline()
    print(f"Saved assets to {OUT}")
