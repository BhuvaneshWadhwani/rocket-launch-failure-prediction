import { useCallback, useEffect, useState } from 'react'
import { api, useData, type Prediction } from '../api'
import type { Scenario } from '../api'
import { Report } from '../components/Assessment'
import { ScenarioForm, defaultForm, type Form } from '../components/ScenarioForm'
import { Block, Message, PageHead } from '../components/ui'
import { day, dayTime, num } from '../lib'

interface Result { prediction: Prediction; form: Form; issued: string }

export function Predict({ onSimulate }: { onSimulate: (scenario: Scenario) => void }) {
  const { options, models } = useData()
  const { production } = models.split
  const [form, setForm] = useState(() => {
    // Start from the most-flown rocket that is still active
    const busiest = [...options.vehicles].sort((a, b) => b.year - a.year || b.flights - a.flights)[0]
    return defaultForm(options, busiest.id)
  })
  const [result, setResult] = useState<Result | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const assess = useCallback(async (subject: Form) => {
    setBusy(true)
    setError(null)
    try {
      setResult({ prediction: await api.predict(subject.scenario), form: subject, issued: new Date().toISOString() })
    } catch (problem) {
      setResult(null)
      setError((problem as Error).message)
    }
    setBusy(false)
  }, [])
  // Open with the starting configuration already assessed
  useEffect(() => { void assess(form) }, [assess])

  const scenario = result?.form.scenario
  return <>
    <PageHead title="Risk prediction" facts={[
      ['Models trained on', `${num(production.n)} launches`], ['Failures among them', production.failures], ['Model version', models.version],
    ]}>Describe a launch. The three models estimate the chance that it fails, fully or in part, and show how they got there.</PageHead>
    <div className="bench">
      <Block title="Launch configuration" source="simulated">
        <form onSubmit={e => { e.preventDefault(); void assess(form) }}>
          <ScenarioForm options={options} form={form} onChange={setForm} />
          <div className="form-foot"><button type="submit" className="primary" disabled={busy}>{busy ? 'Assessing…' : 'Assess launch risk'}</button></div>
        </form>
      </Block>
      <div className="bench-result">
        {error && <Message tone="bad">{error}</Message>}
        {!result && !error && <Message>Assessing the launch…</Message>}
        {result && result.form.scenario !== form.scenario && <Message tone="warn">The configuration has changed. Assess again to update this report.</Message>}
        {result && scenario && (
          <Report source="simulated" busy={busy} result={result.prediction} notices={result.prediction.notices} trainedOn={production}
            subject={options.vehicles.find(v => v.id === result.form.vehicleId)!.name}
            facts={[
              ['Provider', scenario.provider], ['Launch date', day(String(scenario.date))],
              ['Pad', options.pads.find(p => p.id === result.form.padId)!.name], ['Site', scenario.location],
              ['Mission', `${scenario.mission_type}, ${scenario.orbit}`], ['Issued', dayTime(result.issued)],
            ]}
            actions={<button type="button" className="primary" onClick={() => onSimulate(scenario)}>Open in what-if</button>} />
        )}
      </div>
    </div>
  </>
}
