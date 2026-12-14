import { scaleLog } from 'd3-scale'
import { useState, type ReactNode } from 'react'
import { MODEL_KEYS, MODEL_LABELS, useData, type Assessment, type Contribution, type ModelKey, type Risk } from '../api'
import { num, pct, signed } from '../lib'
import { Wordmark } from './brand'
import { ModelSwitch, SourceTag, Status, TitleBlock, type Facts, type Source } from './ui'

// Shared by the gauge and the per-model strips, so positions can be compared
const scale = scaleLog([0.005, 0.8], [0, 100]).clamp(true)
const at = (probability: number) => `${scale(probability)}%`
const MAJOR = [0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5]
const MINOR = [0.006, 0.007, 0.008, 0.009, 0.015, 0.03, 0.04, 0.06, 0.07, 0.08, 0.09, 0.15, 0.3, 0.4, 0.6, 0.7, 0.8]

const RISK_TONE = { NOMINAL: 'good', ELEVATED: 'warn', HIGH: 'bad' } as const
export const RiskClass = ({ risk }: { risk: Risk }) => <span className={`risk-class tone-${RISK_TONE[risk]}`}>{risk}</span>

/** Calibrated risk instrument: a log scale with its zones, the average launch and the alert threshold. */
export function RiskGauge({ probability, threshold, base, before }: {
  probability: number; threshold: number; base: number; before?: number
}) {
  return (
    <div className="gauge" role="img" aria-label={`Predicted risk ${pct(probability)}, average launch ${pct(base)}, alert threshold ${pct(threshold)}`}>
      <div className="gauge-numbers">{MAJOR.map(t => <span key={t} style={{ left: at(t) }}>{+(t * 100).toFixed(1)}{t === 0.5 && '%'}</span>)}</div>
      <div className="gauge-ticks">
        {MINOR.map(t => <i key={t} style={{ left: at(t) }} />)}{MAJOR.map(t => <i key={t} className="major" style={{ left: at(t) }} />)}
        {before !== undefined && <b className="pointer pointer-before" style={{ left: at(before) }} />}
        <b className="pointer" style={{ left: at(probability) }} />
      </div>
      <div className="gauge-zones">
        <i className="zone-good" style={{ width: at(base) }} />
        <i className="zone-warn" style={{ left: at(base), width: `${scale(threshold) - scale(base)}%` }} />
        <i className="zone-bad" style={{ left: at(threshold), right: 0 }} />
      </div>
      {/* The two marks sit close together, so their labels point away from each other */}
      <div className="gauge-marks">
        <span className="ends" style={{ right: `${100 - scale(base)}%` }}>Average {pct(base)}</span>
        <span style={{ left: at(threshold) }}>Alert from {pct(threshold)}</span>
      </div>
    </div>
  )
}

/** One strip per model on the gauge's scale, showing its estimate against its own threshold. */
export function ModelStrips({ result }: { result: Assessment }) {
  return (
    <table className="strips">
      <thead><tr><th>Model</th><th aria-hidden="true" /><th className="r">Risk</th><th className="r">Alert from</th><th>Call</th></tr></thead>
      <tbody>{MODEL_KEYS.map(k => {
        const alert = result.probability[k] >= result.thresholds[k]
        return (
          <tr key={k} className={k === 'consensus' ? 'lead' : ''}>
            <th scope="row">{MODEL_LABELS[k]}</th>
            <td aria-hidden="true"><span className="strip"><i style={{ left: at(result.thresholds[k]) }} /><b className={alert ? 'alert' : ''} style={{ left: at(result.probability[k]) }} /></span></td>
            <td className="r mono">{pct(result.probability[k])}</td><td className="r mono">{pct(result.thresholds[k])}</td>
            <td>{alert ? <Status tone="warn">Alert</Status> : <Status tone="good">Clear</Status>}</td>
          </tr>
        )
      })}</tbody>
    </table>
  )
}

/** The result in words. Every figure is computed from the assessment. */
function finding({ probability, thresholds, base_rate, votes }: Assessment) {
  const ratio = probability.consensus / base_rate, alerts = Object.values(votes).filter(Boolean).length
  const compared = ratio >= 1.05 ? `${ratio.toFixed(1)} times the average launch` : ratio > 0.95 ? 'about the same as the average launch' : `${pct(1 - ratio, 0)} lower than the average launch`
  return `The consensus estimate is ${compared} and ${probability.consensus >= thresholds.consensus ? 'reaches' : 'stays below'} the ${pct(thresholds.consensus)} alert threshold. ${['None of the three models raises', 'One of the three models raises', 'Two of the three models raise', 'All three models raise'][alerts]} an alert.`
}

export function Finding({ result }: { result: Assessment }) {
  return (
    <div className="finding">
      <p className="finding-value">{pct(result.probability.consensus)}</p>
      <div><RiskClass risk={result.risk} /><p>{finding(result)}</p></div>
    </div>
  )
}

const logistic = (logOdds: number) => 1 / (1 + Math.exp(-logOdds))
const logit = (p: number) => Math.log(p / (1 - p))

/** Follows a prediction from the model's reference point to its result, one input at a time. */
export function RiskTrace({ result, limit = 10 }: { result: Assessment; limit?: number }) {
  const [model, setModel] = useState<ModelKey>('consensus')
  const { items, baseline, total } = result.contributions[model]
  const rest = items.slice(limit)
  const shown: Contribution[] = items.slice(0, limit)
  if (rest.length) shown.push({ key: 'rest', label: `${rest.length} other inputs`, value: 'combined', contribution: rest.reduce((s, i) => s + i.contribution, 0) })

  let level = baseline
  const steps = shown.map(i => { const from = level; level += i.contribution; return { ...i, from, to: level } })
  const levels = [baseline, ...steps.map(s => s.to)]
  const pad = Math.max(0.12, (Math.max(...levels) - Math.min(...levels)) * 0.08)
  const low = Math.min(...levels) - pad, span = Math.max(...levels) + pad - low
  const x = (logOdds: number) => (logOdds - low) / span * 100
  const ticks = [0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.3, 0.5, 0.7].filter(p => x(logit(p)) >= 3 && x(logit(p)) <= 97)

  return (
    <div className="trace">
      <ModelSwitch value={model} onChange={setModel} />
      <div className="trace-body" key={model}>
        <div className="trace-grid" aria-hidden="true">{ticks.map(p => <span key={p} style={{ left: `${x(logit(p))}%` }}>{+(p * 100).toFixed(1)}%</span>)}</div>
        <ol>
          <li className="trace-end"><span>Reference point</span><span className="trace-track"><b style={{ left: `${x(baseline)}%` }} /></span><span className="mono">{pct(logistic(baseline))}</span></li>
          {steps.map(s => (
            <li key={s.key} title={`Multiplies the odds of failure by ${Math.exp(s.contribution).toFixed(2)}`}>
              <span>{s.label}<small>{s.value}</small></span>
              <span className="trace-track">
                <i className={s.contribution > 0 ? 'raise' : 'lower'} style={{ left: `${x(Math.min(s.from, s.to))}%`, width: `${Math.abs(x(s.to) - x(s.from))}%` }} />
                <u style={{ left: `${x(s.to)}%` }} />
              </span>
              <span className="mono">{signed(s.contribution)}</span>
            </li>
          ))}
          <li className="trace-end"><span>Predicted risk</span><span className="trace-track"><b style={{ left: `${x(total)}%` }} /></span><span className="mono">{pct(logistic(total))}</span></li>
        </ol>
      </div>
      <p className="key"><span><i className="key-box raise" />Raises risk</span><span><i className="key-box lower" />Lowers risk</span></p>
      <p className="fine">Steps are SHAP values in log-odds. The reference point is above the real average because training gives failures extra weight.</p>
    </div>
  )
}

/** A launch risk assessment, set out as a printed engineering report. */
export function Report({ subject, source, facts, result, trainedOn, notices = [], actions, busy, children }: {
  subject: string; source: Source; facts: Facts; result: Assessment; trainedOn: { n: number; failures: number }
  notices?: string[]; actions?: ReactNode; busy?: boolean; children?: ReactNode
}) {
  const { tp, fp } = useData().models.test.consensus.confusion
  return (
    <article className={`report ${busy ? 'busy' : ''}`}>
      <header className="report-head">
        <div className="report-brand"><Wordmark /><span>Launch risk assessment</span><SourceTag source={source} /></div>
        <h2>{subject}</h2>
        <TitleBlock facts={facts} />
      </header>
      {children}
      <div className="report-body">
        <section><h3><span>1</span>Finding</h3><Finding result={result} />
          <RiskGauge probability={result.probability.consensus} threshold={result.thresholds.consensus} base={result.base_rate} /></section>
        <section><h3><span>2</span>Agreement between models</h3><div className="scroll"><ModelStrips result={result} /></div></section>
        <section className="report-trace"><h3><span>3</span>How the estimate was reached</h3><RiskTrace result={result} /></section>
        <section><h3><span>4</span>Conditions on this assessment</h3>
          <ul className="conditions">
            {notices.map(n => <li key={n}>{n}</li>)}
            <li>The models learned from {trainedOn.failures} failures among {num(trainedOn.n)} launches.</li>
            <li>In testing, {fp} of {tp + fp} consensus alerts were false alarms.</li>
            <li>For research only. Not for operational or safety decisions.</li>
          </ul>
        </section>
      </div>
      {actions && <footer className="report-foot">{actions}<button type="button" onClick={() => window.print()}>Print report</button></footer>}
    </article>
  )
}
