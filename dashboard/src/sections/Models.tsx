import { useState, type CSSProperties } from 'react'
import { MODEL_KEYS, MODEL_LABELS, useData, type MetricKey, type ModelKey, type ModelReport } from '../api'
import { CurveChart } from '../components/charts'
import { Block, ModelSwitch, PageHead, Switch } from '../components/ui'
import { day, fixed, num, pct } from '../lib'

const METRICS: [MetricKey, string, string][] = [
  ['recall', 'Recall', 'Of the launches that failed, the share that was flagged.'],
  ['precision', 'Precision', 'Of the launches flagged, the share that failed.'],
  ['f1', 'F1', 'Balance of precision and recall.'],
  ['roc_auc', 'ROC-AUC', 'Chance that a failed launch is ranked above a successful one. Random guessing gives 0.5.'],
  ['pr_auc', 'PR-AUC', 'Average precision over all thresholds. Random guessing gives the failure rate.'],
  ['accuracy', 'Accuracy', 'Share of all calls that were right. Misleading here, since about 95% of launches succeed.'],
]

export function Models() {
  const { models } = useData()
  const [data, setData] = useState<'test' | 'live'>('test')
  const [model, setModel] = useState<ModelKey>('consensus')
  const reports = data === 'live' && models.live ? models.live : models.test
  const { tp, fn, fp, tn } = reports.consensus.confusion
  const failures = tp + fn, total = failures + fp + tn
  const { train, test, production } = models.split

  return <>
    <PageHead title="Model intelligence" facts={data === 'test'
      ? [['Trained on', `${num(train.n)} launches`], ['Training ends', day(train.to)], ['Tested on', `${num(test.n)} later launches`], ['Failures in test', failures]]
      : [['Trained on', `${num(production.n)} launches`], ['Training period', '2014–2025'], ['Scored', `${num(total)} launches in 2026`], ['Failures', failures]]}>
      How often the models are right, on launches they never saw during training.
    </PageHead>

    <Block title="Scores and their uncertainty" source="model"
      actions={<Switch label="Evaluation data" value={data} onChange={setData}
        options={models.live ? [['test', 'Test set'], ['live', '2026 live']] : [['test', 'Test set']]} />}
      note={`Bars show 95% intervals on a scale from 0 to 1. They are wide because only ${failures} of these launches failed.`}>
      <div className="scroll">
        <table className="metrics">
          <thead><tr><th>Model</th>{METRICS.map(([k, label]) => <th key={k}>{label}</th>)}<th className="r">Alert from</th></tr></thead>
          <tbody>{MODEL_KEYS.map(k => (
            <tr key={k} className={k === 'consensus' ? 'lead' : ''}>
              <th scope="row">{MODEL_LABELS[k]}</th>
              {METRICS.map(([m]) => <td key={m}><Interval value={reports[k][m]} interval={reports[k].intervals[m]} /></td>)}
              <td className="r mono">{pct(reports[k].threshold)}</td>
            </tr>
          ))}</tbody>
          <tfoot><tr><th scope="row">What it means</th>{METRICS.map(([k, , help]) => <td key={k}>{help}</td>)}<td /></tr></tfoot>
        </table>
      </div>
    </Block>

    <Block title="Calls against outcomes" source="model" note="Each launch falls in one cell: what the model called, against what happened.">
      <div className="matrices">{MODEL_KEYS.map(k => <Matrix key={k} name={MODEL_LABELS[k]} report={reports[k]} />)}</div>
    </Block>

    <Block title="Threshold trade-offs" source="model" actions={<ModelSwitch value={model} onChange={setModel} />}
      note="Each curve traces every possible alert threshold. The bracket marks the one in use.">
      <div className="curves">
        <div><h3>ROC curve</h3><CurveChart reports={reports} kind="roc" selected={model} base={failures / total} /></div>
        <div><h3>Precision-recall curve</h3><CurveChart reports={reports} kind="pr" selected={model} base={failures / total} /></div>
      </div>
    </Block>

    <Block title="How the models are built">
      <dl className="method">
        <div><dt>Models</dt><dd>The algorithms and settings of the original research notebook. The consensus averages their log-odds.</dd></div>
        <div><dt>Calibration</dt><dd>Probabilities and alert thresholds come from time-ordered cross-validation on training data. The test set and 2026 launches play no part.</dd></div>
        <div><dt>Priorities</dt><dd>Thresholds favour recall (F2 score), because missing a failure costs more than a false alarm.</dd></div>
        <div><dt>Weather</dt><dd>Past launches use the weather recorded on launch day. Upcoming launches use a forecast, so they carry extra uncertainty.</dd></div>
      </dl>
      <p className="fine">Model version <span className="mono">{models.version}</span>, trained {day(models.trained_at)}.</p>
    </Block>
  </>
}

function Interval({ value, interval }: { value: number | null; interval: [number, number] | null }) {
  return (
    <div className="interval" title={interval ? `95% interval ${fixed(interval[0])} to ${fixed(interval[1])}` : undefined}>
      <span className="mono">{fixed(value)}</span>
      <span className="interval-track">
        {interval && <i style={{ left: `${interval[0] * 100}%`, width: `${(interval[1] - interval[0]) * 100}%` }} />}
        {value !== null && <b style={{ left: `${value * 100}%` }} />}
      </span>
      <small className="mono">{interval && `${fixed(interval[0])}–${fixed(interval[1])}`}</small>
    </div>
  )
}

function Matrix({ name, report }: { name: string; report: ModelReport }) {
  const { tp, fp, fn, tn } = report.confusion
  const cell = (value: number, of: number, label: string, tone: string) => (
    <td className={`cell-${tone}`} style={{ '--fill': `${of ? value / of * 100 : 0}%` } as CSSProperties}>
      <strong>{num(value)}</strong><small>{label}</small>
    </td>
  )
  return (
    <table className="matrix">
      <caption>{name}</caption>
      <thead><tr><td /><th>Alert</th><th>No alert</th></tr></thead>
      <tbody>
        <tr><th scope="row">Failed</th>{cell(tp, tp + fn, 'caught', 'good')}{cell(fn, tp + fn, 'missed', 'bad')}</tr>
        <tr><th scope="row">Succeeded</th>{cell(fp, fp + tn, 'false alarms', 'warn')}{cell(tn, fp + tn, 'cleared', 'mute')}</tr>
      </tbody>
    </table>
  )
}
