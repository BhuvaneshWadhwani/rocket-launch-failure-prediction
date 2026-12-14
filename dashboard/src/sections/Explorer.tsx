import { useMemo, useState } from 'react'
import { useData, type Launch } from '../api'
import { YearBars } from '../components/charts'
import { SiteMap } from '../components/maps'
import { Block, OutcomeStatus, PageHead, Select, SourceTag, Switch } from '../components/ui'
import { byYear, day, failureRate, groupBy, newestFirst, num, pct, wilson } from '../lib'

const ALL = 'All'
const PAGE = 25
type SortKey = 'window_start' | 'name' | 'provider' | 'risk'
const EMPTY = { query: '', provider: ALL, family: ALL, site: ALL, country: ALL, orbit: ALL, year: ALL, outcome: ALL }
type Filters = typeof EMPTY

const OUTCOMES: Record<string, (l: Launch) => boolean> = {
  [ALL]: () => true, Succeeded: l => l.outcome === 0, Failed: l => l.outcome === 1, Pending: l => l.outcome === null,
}

function applyFilters(launches: Launch[], f: Filters) {
  const words = f.query.toLowerCase().split(/\s+/).filter(Boolean)
  const is = (filter: string, value: string) => filter === ALL || filter === value
  return launches.filter(l => {
    const text = `${l.name} ${l.provider} ${l.vehicle} ${l.site} ${l.mission} ${l.window_start.slice(0, 10)}`.toLowerCase()
    return is(f.provider, l.provider) && is(f.family, l.family) && is(f.site, l.site) && is(f.country, l.country) && is(f.orbit, l.orbit)
      && is(f.year, l.window_start.slice(0, 4)) && OUTCOMES[f.outcome](l) && words.every(w => text.includes(w))
  })
}

function sortLaunches(launches: Launch[], key: SortKey, down: boolean) {
  if (key === 'window_start') return down ? newestFirst(launches) : newestFirst(launches).reverse()
  const direction = down ? -1 : 1
  return [...launches].sort((a, b) => {
    if (key !== 'risk') return direction * a[key].localeCompare(b[key])
    // Launches without a prediction always go last
    if (!a.probability || !b.probability) return Number(!a.probability) - Number(!b.probability)
    return direction * (a.probability.consensus - b.probability.consensus)
  })
}

export function Explorer() {
  const { launches } = useData()
  const [filters, setFilters] = useState(EMPTY)
  const [sort, setSort] = useState<{ key: SortKey; down: boolean }>({ key: 'window_start', down: true })
  const [page, setPage] = useState(0)
  const set = (patch: Partial<Filters>) => { setFilters(f => ({ ...f, ...patch })); setPage(0) }

  const choices = useMemo(() => {
    const unique = (pick: (l: Launch) => string) => [ALL, ...[...new Set(launches.map(pick))].sort()]
    return {
      provider: unique(l => l.provider), family: unique(l => l.family), site: unique(l => l.site), country: unique(l => l.country),
      orbit: unique(l => l.orbit), year: unique(l => l.window_start.slice(0, 4)),
    }
  }, [launches])
  const matches = useMemo(() => applyFilters(launches, filters), [launches, filters])
  // The map keeps showing the other sites, so another one can be chosen
  const onMap = useMemo(() => applyFilters(launches, { ...filters, site: ALL }), [launches, filters])
  const sorted = useMemo(() => sortLaunches(matches, sort.key, sort.down), [matches, sort])
  const summary = failureRate(matches), years = byYear(matches)
  const pages = Math.max(1, Math.ceil(sorted.length / PAGE))
  const untouched = Object.entries(filters).every(([k, v]) => v === EMPTY[k as keyof Filters])

  const header = (key: SortKey, label: string, right = false) => (
    <th className={right ? 'r' : ''} aria-sort={sort.key !== key ? 'none' : sort.down ? 'descending' : 'ascending'}>
      <button type="button" className="sort" onClick={() => {
        setSort(s => ({ key, down: s.key === key ? !s.down : key === 'window_start' || key === 'risk' }))
        setPage(0)
      }}>{label}<i>{sort.key === key && (sort.down ? '↓' : '↑')}</i></button>
    </th>
  )

  return <>
    <PageHead title="Launch explorer" facts={[
      ['Launches', num(launches.length)], ['Providers', choices.provider.length - 1], ['Launch sites', choices.site.length - 1], ['Since', choices.year[1]],
    ]}>Every launch on record, including the ones still to fly.</PageHead>

    <section className="filters" aria-label="Filters">
      <label className="field grow"><span>Search</span>
        <input type="search" placeholder="Mission, rocket or site" value={filters.query} onChange={e => set({ query: e.target.value })} />
      </label>
      <Select label="Provider" value={filters.provider} options={choices.provider} onChange={v => set({ provider: v })} />
      <Select label="Rocket family" value={filters.family} options={choices.family} onChange={v => set({ family: v })} />
      <Select label="Site" value={filters.site} options={choices.site} onChange={v => set({ site: v })} />
      <Select label="Country" value={filters.country} options={choices.country} onChange={v => set({ country: v })} />
      <Select label="Orbit" value={filters.orbit} options={choices.orbit} onChange={v => set({ orbit: v })} />
      <Select label="Year" value={filters.year} options={choices.year} onChange={v => set({ year: v })} />
      <Select label="Outcome" value={filters.outcome} options={Object.keys(OUTCOMES)} onChange={v => set({ outcome: v })} />
      <button type="button" onClick={() => set(EMPTY)} disabled={untouched}>Clear</button>
    </section>

    <section className="atlas">
      <div>
        <SiteMap launches={onMap} selected={filters.site === ALL ? null : filters.site} onSelect={site => set({ site: site ?? ALL })} />
        <p className="key"><span><i className="key-box launches" />Launches</span><span><i className="key-box failures" />Failures</span><span>Circle area shows the number. Select a site to filter by it.</span></p>
      </div>
      <div className="atlas-summary" aria-live="polite">
        <SourceTag source="real" />
        <p className="atlas-count">{num(matches.length)}</p>
        <p>{untouched ? 'launches on record' : 'launches match'}</p>
        <dl className="scorecard">
          <div><dt>Flown</dt><dd><strong>{num(summary.n)}</strong></dd></div>
          <div><dt>Failed</dt><dd><strong>{num(summary.failures)}</strong></dd></div>
          <div><dt>Failure rate</dt><dd><strong>{summary.n ? pct(summary.rate) : '—'}</strong></dd></div>
        </dl>
      </div>
    </section>

    <div className="pair">
      <Block title="Launches per year" source="real" note="The failure rate is printed below each year.">
        {years.length ? <YearBars rows={years} height={430} /> : <p className="empty">No finished launches match these filters.</p>}
        <p className="key"><span><i className="key-box launches" />Succeeded</span><span><i className="key-box failures" />Failed</span></p>
      </Block>
      <Comparison launches={matches} />
    </div>

      <Block title="Launch records" source="real" note="Predicted risk is shown only for launches the scoring model never trained on.">
        <div className="scroll">
          <table className="data records">
            <thead><tr>{header('window_start', 'Date')}{header('name', 'Launch')}{header('provider', 'Provider')}<th>Site</th><th>Orbit</th>{header('risk', 'Predicted risk', true)}<th>Outcome</th></tr></thead>
            <tbody>{sorted.slice(page * PAGE, (page + 1) * PAGE).map(l => (
              <tr key={l.id}>
                <td className="mono nowrap">{day(l.window_start)}</td>
                <td className="records-name">{l.probability ? <a href={`#/explain/${l.id}`}>{l.name}</a> : l.name}</td>
                <td>{l.provider}</td><td>{l.site}</td><td className="mono">{l.orbit}</td>
                <td className={`r mono ${l.flagged ? 'alert' : ''}`}>{pct(l.probability?.consensus)}</td>
                <td><OutcomeStatus launch={l} /></td>
              </tr>
            ))}</tbody>
          </table>
        </div>
        {!sorted.length && <p className="empty">No launches match. Clear a filter to see more.</p>}
        <div className="pager">
          <button type="button" disabled={page === 0} onClick={() => setPage(p => p - 1)}>Previous</button>
          <span className="mono">Page {page + 1} of {pages}</span>
          <button type="button" disabled={page >= pages - 1} onClick={() => setPage(p => p + 1)}>Next</button>
        </div>
      </Block>
  </>
}

const MINIMUM = 10
/** Failure rates with their uncertainty, so small operators are not over-read. */
function Comparison({ launches }: { launches: Launch[] }) {
  const [by, setBy] = useState<'provider' | 'family'>('provider')
  const rows = useMemo(() => [...groupBy(launches, l => l[by])]
    .map(([name, items]) => ({ name, ...failureRate(items) }))
    .filter(r => r.n >= MINIMUM).sort((a, b) => b.n - a.n).slice(0, 10)
    .map(r => ({ ...r, interval: wilson(r.failures, r.n) })), [launches, by])
  const max = Math.max(0.05, ...rows.map(r => r.interval[1]))
  const at = (rate: number) => `${rate / max * 100}%`
  return (
    <Block title="Failure rates compared" source="real"
      actions={<Switch label="Compare by" value={by} onChange={setBy} options={[['provider', 'Providers'], ['family', 'Rocket families']]} />}
      note={`The busiest groups with at least ${MINIMUM} launches. Bars show 95% intervals on a scale from 0 to ${pct(max, 0)}.`}>
      <ul className="ranges">
        {rows.map(r => (
          <li key={r.name} title={`${r.failures} of ${r.n} failed. 95% interval ${pct(r.interval[0])} to ${pct(r.interval[1])}`}>
            <span>{r.name}<small>{num(r.n)} launches</small></span>
            <span className="interval-track">
              <i style={{ left: at(r.interval[0]), width: at(r.interval[1] - r.interval[0]) }} />
              <b style={{ left: at(r.rate) }} />
            </span>
            <span className="mono">{pct(r.rate)}</span>
          </li>
        ))}
      </ul>
      {!rows.length && <p className="empty">No group has {MINIMUM} or more finished launches with these filters.</p>}
    </Block>
  )
}
