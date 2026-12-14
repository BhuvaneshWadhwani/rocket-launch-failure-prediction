import { useState } from 'react'
import { api, useData, type Prediction, type Scenario } from '../api'
import { Factors, RiskReadout } from '../components/Assessment'
import { ScenarioForm, defaultForm } from '../components/ScenarioForm'
import { Message, Panel } from '../components/ui'

export function Predict({ onSimulate }: { onSimulate: (scenario: Scenario) => void }) {
  const { options } = useData()
  const [form, setForm] = useState(() => {
    // Start from the most-flown rocket that is still active
    const busiest = [...options.vehicles].sort((a, b) => b.year - a.year || b.flights - a.flights)[0]
    return defaultForm(options, busiest.id)
  })
  const [result, setResult] = useState<{ prediction: Prediction; scenario: Scenario } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const assess = async () => {
    setBusy(true)
    setError(null)
    try {
      setResult({ prediction: await api.predict(form.scenario), scenario: form.scenario })
    } catch (problem) {
      setResult(null)
      setError((problem as Error).message)
    }
    setBusy(false)
  }

  return (
    <div className="split split-form">
      <Panel title="Launch configuration" source="simulated">
        <form onSubmit={e => { e.preventDefault(); void assess() }}>
          <ScenarioForm options={options} form={form} onChange={setForm} />
          <div className="form-foot"><button type="submit" className="primary" disabled={busy}>{busy ? 'Assessing…' : 'Assess launch risk'}</button></div>
        </form>
      </Panel>
      <div className="stack">
        {error && <Message tone="bad">{error}</Message>}
        {!result && !error && (
          <Panel title="Predicted failure risk">
            <p className="empty">Choose a rocket and launch details, then assess the launch to see its predicted risk and the reasons behind it.</p>
          </Panel>
        )}
        {result && <>
          <Panel title="Predicted failure risk" source="simulated"
            actions={<button type="button" onClick={() => onSimulate(result.scenario)}>Open in what-if</button>}>
            {result.scenario !== form.scenario && <Message tone="warn">The configuration has changed. Assess again to update this result.</Message>}
            <RiskReadout result={result.prediction} />
            {result.prediction.notices.map(n => <Message key={n} tone="warn">{n}</Message>)}
          </Panel>
          <Panel title="Contributing factors" source="simulated"><Factors result={result.prediction} limit={8} /></Panel>
        </>}
      </div>
    </div>
  )
}
