import { useState, type CSSProperties } from 'react'
import { MODEL_KEYS, MODEL_LABELS, useData, type MetricKey, type ModelKey, type ModelReport } from '../api'
import { CurveChart } from '../components/charts'
import { ModelPicker, Panel, Segmented } from '../components/ui'
import { day, fixed, num, pct } from '../lib'

const METRICS: [MetricKey, string, string][] = [
  ['accuracy', 'Accuracy', 'Share of all calls that were right. Misleading here, since about 95% of launches succeed.'],
  ['precision', 'Precision', 'Of the launches flagged, the share that failed.'],
  ['recall', 'Recall', 'Of the launches that failed, the share that was flagged.'],
  ['f1', 'F1', 'Balance of precision and recall.'],
  ['roc_auc', 'ROC-AUC', 'Chance that a failed launch is ranked above a successful one. Random guessing gives 0.5.'],
  ['pr_auc', 'PR-AUC', 'Average precision over all thresholds. Random guessing gives the failure rate.'],
]

export function Models() {
  const { models } = useData()
  const [data, setData] = useState<'test' | 'live'>('test')
  const [model, setModel] = useState<ModelKey>('consensus')
  const reports = data === 'live' && models.live ? models.live : models.test
  const { tp, fn, fp, tn } = reports.consensus.confusion
  const failures = tp + fn, total = failures + fp + tn
  const { train, test, production } = models.split

  return (
    <div className="stack">
      <Panel title="Model comparison" source="model"
        actions={<Segmented label="Evaluation data" value={data} onChange={setData}
          options={models.live ? [['test', 'Test set'], ['live', '2026 live']] : [['test', 'Test set']]} />}
        note={<>
          {data === 'test'
            ? `Trained on ${num(train.n)} launches up to ${day(train.to)}, tested on the next ${num(test.n)}.`
            : `Trained on all ${num(production.n)} launches from 2014–2025, scored on ${num(total)} finished 2026 launches.`}
          {' '}Only {failures} of these launches failed, so the 95% intervals under each value are wide.
        </>}>
        <div className="scroll">
          <table className="data metrics">
            <thead><tr><th>Model</th>{METRICS.map(([k, label]) => <th key={k} className="r">{label}</th>)}<th className="r">Alert from</th></tr></thead>
            <tbody>{MODEL_KEYS.map(k => (
              <tr key={k}>
                <th scope="row">{MODEL_LABELS[k]}</th>
                {METRICS.map(([m]) => {
                  const interval = reports[k].intervals[m]
                  return <td key={m} className="r mono">{fixed(reports[k][m])}<small>{interval && `${fixed(interval[0])}–${fixed(interval[1])}`}</small></td>
                })}
                <td className="r mono">{pct(reports[k].threshold)}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
        <dl className="glossary">{METRICS.map(([k, label, help]) => <div key={k}><dt>{label}</dt><dd>{help}</dd></div>)}</dl>
      </Panel>

      <Panel title="Confusion matrices" source="model" note="Each launch falls in one cell: what the model called, against what happened.">
        <div className="matrices">{MODEL_KEYS.map(k => <Matrix key={k} name={MODEL_LABELS[k]} report={reports[k]} />)}</div>
      </Panel>

      <div className="toolbar"><ModelPicker value={model} onChange={setModel} /></div>
      <div className="halves">
        <Panel title="ROC curve" source="model"><CurveChart reports={reports} kind="roc" selected={model} base={failures / total} /></Panel>
        <Panel title="Precision-recall curve" source="model"><CurveChart reports={reports} kind="pr" selected={model} base={failures / total} /></Panel>
      </div>

      <Panel title="How the models are built">
        <ul className="prose">
          <li>The three models use the algorithms and settings from the original research notebook. The consensus averages their log-odds.</li>
          <li>Probabilities are calibrated and alert thresholds chosen by time-ordered cross-validation on training data. The test set and 2026 launches play no part.</li>
          <li>Thresholds favour recall (F2 score), because missing a failure costs more than a false alarm.</li>
          <li>Weather for past launches is what was recorded for launch day. Upcoming launches use a forecast, so they carry extra uncertainty.</li>
        </ul>
        <p className="detail mono">Model version {models.version} · trained {day(models.trained_at)}</p>
      </Panel>
    </div>
  )
}

function Matrix({ name, report }: { name: string; report: ModelReport }) {
  const { tp, fp, fn, tn } = report.confusion
  const cell = (value: number, of: number, label: string, tone: string) => (
    <td className={`cell-${tone}`} style={{ '--fill': `${8 + (of ? value / of : 0) * 34}%` } as CSSProperties}>
      <strong className="mono">{num(value)}</strong><small>{label}</small>
    </td>
  )
  return (
    <table className="matrix">
      <caption>{name}</caption>
      <thead><tr><td /><th>Alert</th><th>No alert</th></tr></thead>
      <tbody>
        <tr><th scope="row">Failed</th>{cell(tp, tp + fn, 'caught', 'good')}{cell(fn, tp + fn, 'missed', 'bad')}</tr>
        <tr><th scope="row">Succeeded</th>{cell(fp, fp + tn, 'false alarms', 'warn')}{cell(tn, fp + tn, 'cleared', 'good')}</tr>
      </tbody>
    </table>
  )
}
