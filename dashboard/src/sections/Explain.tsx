import { useMemo } from 'react'
import { MODEL_KEYS, MODEL_LABELS, api, useData } from '../api'
import { Report } from '../components/Assessment'
import { Block, LaunchPicker, Message, OutcomeStatus, PageHead, VerdictStatus } from '../components/ui'
import { coordinates, dayTime, fixed, missionId, newestFirst, num, useRequest } from '../lib'

export function Explain({ launchId, onPick, onSimulate }: {
  launchId: string | null; onPick: (id: string) => void; onSimulate: (id: string) => void
}) {
  const { launches, models } = useData()
  const choices = useMemo(() => newestFirst(launches.filter(l => l.probability || l.split === 'train')), [launches])
  // Open on the latest failure, the most instructive case
  const id = launchId ?? choices.find(l => l.outcome === 1)!.id
  const { data, error, loading } = useRequest(signal => api.explain(id, signal), [id])
  const launch = data?.launch

  return <>
    <PageHead title="Explainability" facts={[
      ['Method', 'SHAP values'], ['Unit', 'Log-odds of failure'], ['Launches available', num(choices.length)],
    ]}>Why the models gave a launch its risk, one input at a time.</PageHead>
    <div className="lookup"><LaunchPicker label="Open another launch" launches={choices} onPick={l => onPick(l.id)} /></div>
    {error && <Message tone="bad">{error}</Message>}
    {!data && loading && <Message>Calculating contributions…</Message>}
    {data && launch && (
      <Report source="model" busy={loading} result={data} subject={launch.name} notices={data.note ? [data.note] : []}
        trainedOn={launch.split === 'live' ? models.split.production : models.split.train}
        facts={[
          ['Reference', missionId(launch.id)], ['Window', dayTime(launch.window_start)], ['Provider', launch.provider],
          ['Pad', launch.pad], ['Site', launch.site], ['Position', coordinates(launch.latitude, launch.longitude)],
        ]}
        actions={<button type="button" className="primary" onClick={() => onSimulate(launch.id)}>Open in what-if</button>}>
        <div className="outcome-row">
          <div><span>Actual outcome</span><OutcomeStatus launch={launch} /></div>
          {launch.verdict && launch.verdict !== 'pending' && <div><span>Consensus call</span><VerdictStatus verdict={launch.verdict} /></div>}
        </div>
      </Report>
    )}
    <Reliance />
  </>
}

const INPUTS = 14

/** Global importance of each input in every model, on one shared scale. */
function Reliance() {
  const { models } = useData()
  const inputs = Object.keys(models.importance.consensus).slice(0, INPUTS)
  const largest = Math.max(...MODEL_KEYS.flatMap(k => inputs.map(i => models.importance[k][i] ?? 0)))
  return (
    <Block title="What the models rely on overall" source="model"
      note="Average size of each input’s effect across the test set, in log-odds. This shows what the models use, not what causes failures.">
      <div className="scroll">
        <table className="reliance">
          <thead><tr><th>Input</th>{MODEL_KEYS.map(k => <th key={k}>{MODEL_LABELS[k]}</th>)}</tr></thead>
          <tbody>{inputs.map(input => (
            <tr key={input}>
              <th scope="row">{models.input_labels[input]}</th>
              {MODEL_KEYS.map(k => {
                const value = models.importance[k][input] ?? 0
                return <td key={k} className={k === 'consensus' ? 'lead' : ''}><span><i style={{ width: `${value / largest * 100}%` }} /></span><span className="mono">{fixed(value)}</span></td>
              })}
            </tr>
          ))}</tbody>
        </table>
      </div>
    </Block>
  )
}
