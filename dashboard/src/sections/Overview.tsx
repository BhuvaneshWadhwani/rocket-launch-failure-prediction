import { useEffect, useMemo, useState } from 'react'
import { MODEL_KEYS, MODEL_LABELS, useData, type Launch, type ModelReport } from '../api'
import { FlightRecorder, ThresholdKey, YearBars } from '../components/charts'
import { OutcomeBadge, Panel, Segmented, Stat, VerdictBadge } from '../components/ui'
import { byYear, day, dayTime, failureRate, fixed, isUpcoming, missionId, newestFirst, num, pct } from '../lib'

const FILTERS = [['done', 'Completed'], ['pending', 'Upcoming'], ['failed', 'Failures'], ['false_alarm', 'False alarms']] as const
type Filter = (typeof FILTERS)[number][0]
const PAGE = 12

export function Overview({ onExplain }: { onExplain: (id: string) => void }) {
  const { launches, models } = useData()
  const [range, setRange] = useState<'live' | 'test'>('live')
  const total = useMemo(() => failureRate(launches), [launches])
  const years = useMemo(() => byYear(launches), [launches])
  const inRange = useMemo(() => newestFirst(launches.filter(l => l.split === range)), [launches, range])
  const test = models.test.consensus, live = models.live?.consensus
  const caught = (r: ModelReport) => `${r.confusion.tp} of ${r.confusion.tp + r.confusion.fn}`

  return (
    <div className="stack">
      <div className="hero">
        <NextLaunch launches={launches} onExplain={onExplain} />
        <section className="panel stats" aria-label="Key figures">
          <Stat label="Launches on record" value={num(total.n)} detail={`${years[0].year}–${years[years.length - 1].year}`} />
          <Stat label="Historical failure rate" value={pct(total.rate)} detail={`${total.failures} full or partial failures`} />
          <Stat label="2026 failures caught" value={live ? caught(live) : '—'}
            detail={live ? `${live.confusion.fp} false alarms in ${num(models.live_scored)} launches` : 'No finished launches yet'} />
          <Stat label="Test failures caught" value={caught(test)} detail={`${test.confusion.fp} false alarms in ${num(models.split.test.n)} launches`} />
        </section>
      </div>

      <Panel title="Predicted risk vs actual outcome" source="model"
        actions={<Segmented label="Launches shown" value={range} onChange={setRange} options={[['live', '2026 live'], ['test', 'Test set 2024–25']]} />}
        note={range === 'live'
          ? 'Every 2026 launch, scored by models trained only on 2014–2025. Above the line means the consensus raised an alert.'
          : 'The newest 30% of 2014–2025, scored by models that never saw it. Above the line means the consensus raised an alert.'}>
        <FlightRecorder key={range} launches={inRange} onPick={l => onExplain(l.id)} />
        <p className="chart-key">
          <span><i className="key-dot key-ok" />Succeeded</span>
          <span><i className="key-dot key-fail" />Failed</span>
          {range === 'live' && <span><i className="key-dot key-pending" />Outcome pending</span>}
          <ThresholdKey value={range === 'live' ? models.split.production.thresholds.consensus : test.threshold} />
        </p>
      </Panel>

      <div className="split">
        <PredictionLog key={range} launches={inRange} live={range === 'live'} onExplain={onExplain} />
        <div className="stack">
          <Panel title="Launches per year" source="real">
            <YearBars rows={years} />
            <p className="chart-key"><span><i className="swatch ok" />Succeeded</span><span><i className="swatch raise" />Failed</span></p>
          </Panel>
          <Panel title="Model performance" source="model" note="On the held-out test set. Full comparison in Model Intelligence.">
            <table className="data">
              <thead><tr><th>Model</th><th className="r">Recall</th><th className="r">Precision</th><th className="r">ROC-AUC</th></tr></thead>
              <tbody>{MODEL_KEYS.map(k => (
                <tr key={k}>
                  <td>{MODEL_LABELS[k]}</td><td className="r mono">{pct(models.test[k].recall, 0)}</td>
                  <td className="r mono">{pct(models.test[k].precision, 0)}</td><td className="r mono">{fixed(models.test[k].roc_auc)}</td>
                </tr>
              ))}</tbody>
            </table>
          </Panel>
        </div>
      </div>
    </div>
  )
}

function NextLaunch({ launches, onExplain }: { launches: Launch[]; onExplain: (id: string) => void }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const scheduled = useMemo(() => newestFirst(launches.filter(l => l.probability && isUpcoming(l))).reverse(), [launches])
  const next = scheduled.find(l => Date.parse(l.window_start) > now)
  if (!next) {
    return (
      <section className="panel next">
        <span className="label">Next launch</span>
        <p className="empty">No upcoming launch has a forecast yet. Sync to check for new ones.</p>
      </section>
    )
  }
  const seconds = Math.floor((Date.parse(next.window_start) - now) / 1000)
  const part = (value: number) => String(Math.floor(value)).padStart(2, '0')
  return (
    <section className="panel next">
      <span className="label">Next launch window</span>
      <p className="countdown mono">T−{part(seconds / 86400)}<small>d</small> {part(seconds / 3600 % 24)}:{part(seconds / 60 % 60)}:{part(seconds % 60)}</p>
      <h2>{next.name}</h2>
      <p className="detail">{next.provider} · {next.site}<br />{dayTime(next.window_start)}</p>
      <div className="next-foot">
        <p><strong className="mono">{pct(next.probability!.consensus)}</strong> predicted failure risk
          <small>{next.flagged ? 'Above' : 'Below'} the {pct(next.threshold)} alert threshold</small></p>
        <button type="button" onClick={() => onExplain(next.id)}>See why</button>
      </div>
    </section>
  )
}

const KINDS = {
  advance: ['Logged before launch', 'Saved before the launch window opened'],
  backfilled: ['Backfilled', 'Scored after the launch, by a model that never saw it'],
  'held-out': ['Held-out test', 'From the evaluation test set'],
} as const

function PredictionLog({ launches, live, onExplain }: { launches: Launch[]; live: boolean; onExplain: (id: string) => void }) {
  const [filter, setFilter] = useState<Filter>('done')
  const [limit, setLimit] = useState(PAGE)
  const waiting = launches.filter(l => !l.probability && isUpcoming(l)).length
  const shown = launches.filter(l => l.probability && (
    filter === 'done' ? l.outcome !== null : filter === 'failed' ? l.outcome === 1 : l.verdict === filter))
  return (
    <Panel title="Prediction log" source="model"
      actions={<Segmented label="Filter predictions" value={filter} onChange={f => { setFilter(f); setLimit(PAGE) }}
        options={live ? FILTERS : FILTERS.filter(([k]) => k !== 'pending')} />}
      note={live && filter === 'pending' && waiting > 0
        ? `${waiting} more scheduled ${waiting === 1 ? 'launch is' : 'launches are'} awaiting a weather forecast, which is available about two weeks ahead.`
        : undefined}>
      <ul className="log">
        {shown.slice(0, limit).map(l => (
          <li key={l.id}>
            <button type="button" onClick={() => onExplain(l.id)}>
              <span className="log-main">
                <b>{l.name}</b>
                <small><span className="mono">{missionId(l.id)}</span> · {day(l.window_start)} · <span title={KINDS[l.kind!][1]}>{KINDS[l.kind!][0]}</span></small>
              </span>
              <span className="log-risk"><strong className="mono">{pct(l.probability!.consensus)}</strong><small>{l.flagged ? 'Alert' : 'No alert'} · {l.votes}/3 models</small></span>
              <span className="log-result"><OutcomeBadge launch={l} />{l.verdict !== 'pending' && <VerdictBadge verdict={l.verdict!} />}</span>
            </button>
          </li>
        ))}
      </ul>
      {!shown.length && <p className="empty">No predictions match this filter.</p>}
      {shown.length > limit && <button type="button" className="more" onClick={() => setLimit(n => n + 24)}>Show more ({num(shown.length - limit)} left)</button>}
    </Panel>
  )
}
