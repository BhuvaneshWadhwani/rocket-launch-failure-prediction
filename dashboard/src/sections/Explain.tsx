import { useMemo, useState } from 'react'
import { api, useData, type ModelKey } from '../api'
import { Factors, RiskReadout } from '../components/Assessment'
import { RankBars } from '../components/charts'
import { LaunchPicker, Message, ModelPicker, OutcomeBadge, Panel, VerdictBadge } from '../components/ui'
import { dayTime, missionId, newestFirst, useRequest } from '../lib'

export function Explain({ launchId, onPick, onSimulate }: {
  launchId: string | null; onPick: (id: string) => void; onSimulate: (id: string) => void
}) {
  const { launches, models } = useData()
  const [model, setModel] = useState<ModelKey>('consensus')
  const choices = useMemo(() => newestFirst(launches.filter(l => l.probability || l.split === 'train')), [launches])
  // Open on the latest failure, the most instructive case
  const id = launchId ?? choices.find(l => l.outcome === 1)!.id
  const { data, error, loading } = useRequest(signal => api.explain(id, signal), [id])
  const importance = Object.entries(models.importance[model]).slice(0, 14)
    .map(([key, value]) => ({ label: models.input_labels[key], value }))

  return (
    <div className="stack">
      <Panel title="Explain one launch" source="model">
        <LaunchPicker launches={choices} onPick={l => onPick(l.id)} />
        {error && <Message tone="bad">{error}</Message>}
        {!data && loading && <Message>Calculating contributions…</Message>}
        {data && (
          <div className={`explain ${loading ? 'busy' : ''}`}>
            <div>
              <h3 className="launch-title">{data.launch.name}</h3>
              <p className="detail">
                <span className="mono">{missionId(data.launch.id)}</span> · {dayTime(data.launch.window_start)}<br />
                {data.launch.provider} · {data.launch.site}
              </p>
              <p className="badges">
                <OutcomeBadge launch={data.launch} />
                {data.launch.verdict && data.launch.verdict !== 'pending' && <VerdictBadge verdict={data.launch.verdict} />}
              </p>
              {data.note && <Message tone="warn">{data.note}</Message>}
              <RiskReadout result={data} />
              <button type="button" onClick={() => onSimulate(data.launch.id)}>Open in what-if</button>
            </div>
            <div><h3>What drove this prediction</h3><Factors result={data} limit={12} /></div>
          </div>
        )}
      </Panel>
      <Panel title="What the models rely on overall" source="model" actions={<ModelPicker value={model} onChange={setModel} />}
        note="Average size of each input's effect across the test set (mean absolute SHAP, in log-odds). Engineered features are counted with the input they come from. This shows what the models use, not what causes failures.">
        <RankBars rows={importance} />
      </Panel>
    </div>
  )
}
