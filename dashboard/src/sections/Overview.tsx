import { useEffect, useMemo, useState } from 'react'
import { MODEL_KEYS, MODEL_LABELS, useData, type Launch, type ModelReport } from '../api'
import { RiskGauge } from '../components/Assessment'
import { FlightRecorder, Manifest, ThresholdKey } from '../components/charts'
import { Globe } from '../components/maps'
import { Block, OutcomeStatus, SourceTag, Switch, VerdictStatus } from '../components/ui'
import { byYear, coordinates, day, dayTime, failureRate, fixed, groupBy, isUpcoming, missionId, newestFirst, num, pct } from '../lib'

export function Overview({ onExplain }: { onExplain: (id: string) => void }) {
  const { launches, models } = useData()
  const [range, setRange] = useState<'live' | 'test'>('live')
  const inRange = useMemo(() => newestFirst(launches.filter(l => l.split === range)), [launches, range])
  const upcoming = useMemo(() => newestFirst(launches.filter(isUpcoming)).reverse(), [launches])
  const scheduled = upcoming.filter(l => l.probability)
  const waiting = upcoming.length - scheduled.length
  const report = range === 'live' ? models.live?.consensus : models.test.consensus

  return <>
    <NextLaunch launches={launches} scheduled={scheduled} onExplain={onExplain} />

    {scheduled.length > 0 && (
      <Block title="Launch manifest" source="model" className="band"
        note={<>Predicted risk for every launch with a forecast.{waiting > 0 && ` ${waiting} more ${waiting === 1 ? 'is' : 'are'} waiting for weather data, which is available about two weeks ahead.`}</>}>
        <Manifest launches={scheduled} onPick={l => onExplain(l.id)} />
      </Block>
    )}

    <section className="recorder">
      <div className="recorder-side">
        <h2>Predicted risk against what happened</h2>
        <SourceTag source="model" />
        <Switch label="Launches shown" value={range} onChange={setRange} options={[['live', '2026 live'], ['test', 'Test 2024–25']]} />
        <p className="note">{range === 'live'
          ? 'Every 2026 launch, scored by models trained only on 2014–2025.'
          : 'The newest 30% of 2014–2025, scored by models that never saw it.'}</p>
        {report && <Scorecard report={report} />}
      </div>
      <div>
        <FlightRecorder key={range} launches={inRange} onPick={l => onExplain(l.id)} />
        <p className="key">
          <span><i className="key-dot" />Succeeded</span><span><i className="key-cross" />Failed</span>
          {range === 'live' && <span><i className="key-ring" />Outcome pending</span>}
          <ThresholdKey value={range === 'live' ? models.split.production.thresholds.consensus : models.test.consensus.threshold} />
        </p>
      </div>
    </section>

    <div className="pair pair-wide-left">
      <MonthlyTally launches={inRange} />
      <Performance />
    </div>

    <div className="pair pair-log">
      <PredictionLog key={range} launches={inRange} live={range === 'live'} onExplain={onExplain} />
      <History launches={launches} />
    </div>
  </>
}

function Countdown({ to }: { to: string }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const seconds = Math.max(0, Math.floor((Date.parse(to) - now) / 1000))
  const part = (value: number) => String(Math.floor(value)).padStart(2, '0')
  return (
    <p className="countdown" role="timer" aria-label={`Window opens ${dayTime(to)}`}>
      <span>T−{part(seconds / 86400)}<small>d</small></span>
      <span>{part(seconds / 3600 % 24)}:{part(seconds / 60 % 60)}:{part(seconds % 60)}</span>
    </p>
  )
}

function NextLaunch({ launches, scheduled, onExplain }: { launches: Launch[]; scheduled: Launch[]; onExplain: (id: string) => void }) {
  const { models } = useData()
  const next = scheduled[0]
  const last = useMemo(() => launches.reduce((a, b) => (a.window_start > b.window_start ? a : b)), [launches])
  if (!next) {
    return (
      <section className="hero">
        <div className="hero-text">
          <h1>No launch has a forecast yet</h1>
          <p className="note">Predictions start about two weeks before a launch, when weather data becomes available. Sync to check for new launches.</p>
        </div>
        <div className="hero-globe"><Globe launches={launches} target={last} /></div>
      </section>
    )
  }
  const [rocket, payload] = next.name.split(' | ')
  const named = payload && !payload.toLowerCase().startsWith('unknown')
  return (
    <section className="hero">
      <div className="hero-text">
        <p className="hero-window">Next launch window, {dayTime(next.window_start)}</p>
        <Countdown to={next.window_start} />
        <h1>{named ? payload : rocket}</h1>
        <p className="hero-detail">{named && <>{rocket}<br /></>}{next.provider}</p>
        <div className="hero-risk">
          <p><strong>{pct(next.probability!.consensus)}</strong><span>predicted failure risk, {next.flagged ? 'above' : 'below'} the alert threshold</span></p>
          <RiskGauge probability={next.probability!.consensus} threshold={next.threshold!} base={models.split.production.base_rate} />
          <button type="button" className="primary" onClick={() => onExplain(next.id)}>Read the assessment</button>
        </div>
      </div>
      <figure className="hero-globe">
        <Globe launches={launches} target={next} />
        <figcaption><b>{next.pad}</b>{next.site}<span className="mono">{coordinates(next.latitude, next.longitude)}</span></figcaption>
      </figure>
    </section>
  )
}

function Scorecard({ report }: { report: ModelReport }) {
  const { tp, fn, fp, tn } = report.confusion
  return (
    <dl className="scorecard">
      <div><dt>Failures caught</dt><dd><strong>{tp}</strong> of {tp + fn}</dd></div>
      <div><dt>False alarms</dt><dd><strong>{fp}</strong> of {tp + fp} alerts</dd></div>
      <div><dt>Launches scored</dt><dd><strong>{num(tp + fn + fp + tn)}</strong></dd></div>
    </dl>
  )
}

const MONTH = new Intl.DateTimeFormat('en-US', { month: 'short', timeZone: 'UTC' })

/** Predicted against actual failures, month by month. */
function MonthlyTally({ launches }: { launches: Launch[] }) {
  const done = launches.filter(l => l.probability && l.outcome !== null)
  const months = [...groupBy(done, l => l.window_start.slice(0, 7))].sort(([a], [b]) => a.localeCompare(b)).slice(-12).map(([month, items]) => ({
    month, n: items.length, alerts: items.filter(l => l.flagged).length, failed: items.filter(l => l.outcome === 1).length,
    caught: items.filter(l => l.verdict === 'hit').length,
    expected: items.reduce((sum, l) => sum + l.probability!.consensus, 0),
  }))
  const busiest = Math.max(...months.map(m => m.n))
  const row = (label: string, value: (m: (typeof months)[number]) => string | number, className = '') => (
    <tr className={className}><th scope="row">{label}</th>{months.map(m => {
      const v = value(m)
      return <td key={m.month} className={v === 0 || v === '–' ? 'zero' : ''}>{v}</td>
    })}</tr>
  )
  return (
    <Block title="Prediction trend" source="model" note="Expected failures add up the predicted risks of all launches in a month.">
      <div className="scroll">
        <table className="tally">
          <thead><tr><td />{months.map(m => (
            <th key={m.month} scope="col">
              <i style={{ height: `${m.n / busiest * 54}px` }}><u style={{ height: `${m.alerts / m.n * 100}%` }} /></i>
              {MONTH.format(new Date(`${m.month}-01`))}<small>’{m.month.slice(2, 4)}</small>
            </th>
          ))}</tr></thead>
          <tbody>
            {row('Launches', m => m.n)}{row('Alerts', m => m.alerts, 'tally-alerts')}
            {row('Expected failures', m => fixed(m.expected, 1))}{row('Actual failures', m => m.failed, 'tally-failed')}
            {row('Caught', m => (m.failed ? m.caught : '–'))}
          </tbody>
        </table>
      </div>
      <p className="key"><span><i className="key-box launches" />Launches</span><span><i className="key-box alerts" />Alerts</span></p>
    </Block>
  )
}

function Performance() {
  const { models } = useData()
  return (
    <Block title="Model performance" source="model" note={<>On the held-out test set. <a href="#/models">Compare the models</a></>}>
      <table className="data">
        <thead><tr><th>Model</th><th className="r">Recall</th><th className="r">Precision</th><th className="r">ROC-AUC</th></tr></thead>
        <tbody>{MODEL_KEYS.map(k => (
          <tr key={k} className={k === 'consensus' ? 'lead' : ''}>
            <th scope="row">{MODEL_LABELS[k]}</th><td className="r mono">{pct(models.test[k].recall, 0)}</td>
            <td className="r mono">{pct(models.test[k].precision, 0)}</td><td className="r mono">{fixed(models.test[k].roc_auc)}</td>
          </tr>
        ))}</tbody>
      </table>
    </Block>
  )
}

/** The historical record as one sentence and a ledger of years. */
function History({ launches }: { launches: Launch[] }) {
  const total = useMemo(() => failureRate(launches), [launches])
  const years = useMemo(() => byYear(launches), [launches])
  const busiest = Math.max(...years.map(y => y.success + y.failure))
  return (
    <section className="block history">
      <header className="block-head"><h2>On the record</h2><SourceTag source="real" /></header>
      <p className="statement"><b>{num(total.failures)}</b> of {num(total.n)} launches since {years[0].year} failed, fully or in part. That is <b>{pct(total.rate)}</b>.</p>
      <table className="years">
        <thead><tr><th>Year</th><th aria-hidden="true" /><th className="r">Flown</th><th className="r">Failed</th><th className="r">Share</th></tr></thead>
        <tbody>{[...years].reverse().map(({ year, success, failure }) => (
          <tr key={year}>
            <th scope="row">{year}</th>
            <td aria-hidden="true"><span style={{ width: `${(success + failure) / busiest * 100}%` }}><i style={{ width: `${failure / (success + failure) * 100}%` }} /></span></td>
            <td className="r">{num(success + failure)}</td><td className="r">{failure}</td><td className="r">{pct(failure / (success + failure))}</td>
          </tr>
        ))}</tbody>
      </table>
    </section>
  )
}

const FILTERS = [['done', 'Completed'], ['pending', 'Upcoming'], ['failed', 'Failures'], ['false_alarm', 'False alarms']] as const
type Filter = (typeof FILTERS)[number][0]
const PAGE = 9

const KINDS = {
  advance: ['Logged before launch', 'Saved before the launch window opened'],
  backfilled: ['Backfilled', 'Scored after the launch, by a model that never saw it'],
  'held-out': ['Held-out test', 'From the evaluation test set'],
} as const

function PredictionLog({ launches, live, onExplain }: { launches: Launch[]; live: boolean; onExplain: (id: string) => void }) {
  const [filter, setFilter] = useState<Filter>('done')
  const [limit, setLimit] = useState(PAGE)
  const shown = launches.filter(l => l.probability && (
    filter === 'done' ? l.outcome !== null : filter === 'failed' ? l.outcome === 1 : l.verdict === filter))
  return (
    <Block title="Prediction log" source="model"
      actions={<Switch label="Filter predictions" value={filter} onChange={f => { setFilter(f); setLimit(PAGE) }}
        options={live ? FILTERS : FILTERS.filter(([k]) => k !== 'pending')} />}>
      <ul className="log">
        {shown.slice(0, limit).map(l => (
          <li key={l.id}>
            <button type="button" onClick={() => onExplain(l.id)}>
              <span className="log-date mono">{day(l.window_start)}</span>
              <span className="log-name">{l.name}<small><span className="mono">{missionId(l.id)}</span><span title={KINDS[l.kind!][1]}>{KINDS[l.kind!][0]}</span></small></span>
              <span className={`log-risk mono ${l.flagged ? 'alert' : ''}`}>{pct(l.probability!.consensus)}<small>{l.flagged ? 'Alert' : 'No alert'}, {l.votes}/3</small></span>
              <span className="log-result"><OutcomeStatus launch={l} />{l.verdict !== 'pending' && <VerdictStatus verdict={l.verdict!} />}</span>
            </button>
          </li>
        ))}
      </ul>
      {!shown.length && <p className="empty">No predictions match this filter.</p>}
      {shown.length > limit && <button type="button" className="more" onClick={() => setLimit(n => n + 24)}>Show more ({num(shown.length - limit)} left)</button>}
    </Block>
  )
}
