import { useState } from 'react'
import { MODEL_LABELS, type Assessment, type ModelKey } from '../api'
import { pct } from '../lib'
import { ContributionBars, RiskScale } from './charts'
import { Badge, ModelPicker, RiskBadge } from './ui'

const RISK_TEXT = {
  NOMINAL: 'Below the failure rate of an average launch.',
  ELEVATED: 'Above average, but below the alert threshold.',
  HIGH: 'At or above the alert threshold.',
}

/** Headline probability, its risk class, and how each model voted. */
export function RiskReadout({ result, before }: { result: Assessment; before?: number }) {
  const { probability, thresholds, votes, risk, base_rate } = result
  const alerts = Object.values(votes).filter(Boolean).length
  return (
    <div className="readout">
      <div className="readout-top">
        <p className="readout-value mono">{pct(probability.consensus)}</p>
        <div><RiskBadge risk={risk} large /><p className="detail">{RISK_TEXT[risk]}</p></div>
      </div>
      <RiskScale probability={probability.consensus} threshold={thresholds.consensus} base={base_rate} before={before} />
      <p className="detail">Average launch {pct(base_rate)} · Alert from {pct(thresholds.consensus)}{before !== undefined && ` · Baseline ${pct(before)}`}</p>
      <h3>Model consensus: {alerts} of 3 {alerts === 1 ? 'raises' : 'raise'} an alert</h3>
      <table className="data">
        <thead><tr><th>Model</th><th className="r">Risk</th><th className="r">Alert from</th><th>Call</th></tr></thead>
        <tbody>{(['lr', 'rf', 'xgb'] as const).map(k => (
          <tr key={k}>
            <td>{MODEL_LABELS[k]}</td><td className="r mono">{pct(probability[k])}</td><td className="r mono">{pct(thresholds[k])}</td>
            <td>{votes[k] ? <Badge tone="bad">Alert</Badge> : <Badge tone="good">Clear</Badge>}</td>
          </tr>
        ))}</tbody>
      </table>
    </div>
  )
}

/** SHAP contributions with a model switch. */
export function Factors({ result, limit }: { result: Assessment; limit?: number }) {
  const [model, setModel] = useState<ModelKey>('consensus')
  const { items, baseline, total } = result.contributions[model]
  const probability = (logOdds: number) => 1 / (1 + Math.exp(-logOdds))
  return (
    <div>
      <ModelPicker value={model} onChange={setModel} />
      <p className="panel-note">
        From the model's reference point of {pct(probability(baseline))}, these inputs move the prediction to {pct(probability(total))}.
        The reference is above the real average because training gives failures extra weight. Values are SHAP contributions in log-odds.
      </p>
      <ContributionBars items={items} limit={limit} />
    </div>
  )
}
