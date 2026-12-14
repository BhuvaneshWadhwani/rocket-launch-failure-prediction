import { useCallback, useEffect, useState } from 'react'
import { DataContext, api, type AppData, type Scenario } from './api'
import { Message } from './components/ui'
import { dayTime } from './lib'
import { Explain } from './sections/Explain'
import { Explorer } from './sections/Explorer'
import { Models } from './sections/Models'
import { Overview } from './sections/Overview'
import { Predict } from './sections/Predict'
import { WhatIf } from './sections/WhatIf'

const SECTIONS = [
  ['overview', 'Mission Overview'], ['predict', 'Risk Prediction'], ['models', 'Model Intelligence'],
  ['explain', 'Explainability'], ['explorer', 'Launch Explorer'], ['whatif', 'What-if Simulation'],
] as const
type Section = (typeof SECTIONS)[number][0]

/** Routes look like #/explain/<launch id>, so every view can be linked and the back button works. */
function readRoute() {
  const [section, argument] = window.location.hash.replace(/^#\/?/, '').split('/')
  return { section: (SECTIONS.some(([k]) => k === section) ? section : 'overview') as Section, argument: argument || null }
}
const go = (section: Section, argument?: string) => { window.location.hash = `/${section}${argument ? `/${argument}` : ''}` }

export function App() {
  const [route, setRoute] = useState(readRoute)
  const [data, setData] = useState<AppData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [draft, setDraft] = useState<Scenario | null>(null)

  useEffect(() => {
    const onChange = () => { setRoute(readRoute()); window.scrollTo(0, 0) }
    window.addEventListener('hashchange', onChange)
    return () => window.removeEventListener('hashchange', onChange)
  }, [])

  const load = useCallback(async () => {
    try {
      const [launches, models, options, status] = await Promise.all([api.launches(), api.models(), api.options(), api.status()])
      setData({ launches, models, options, status })
      setError(null)
    } catch (problem) {
      setError((problem as Error).message)
    }
  }, [])
  useEffect(() => { void load() }, [load])

  // While a sync runs, check on it and reload once it has finished
  const syncing = data?.status.running ?? false
  useEffect(() => {
    if (!syncing) return
    const timer = setInterval(async () => {
      const status = await api.status().catch(() => null)
      if (status && !status.running) void load()
    }, 2000)
    return () => clearInterval(timer)
  }, [syncing, load])

  const sync = async () => {
    try {
      const status = await api.sync()
      setData(d => d && { ...d, status })
    } catch (problem) {
      const message = (problem as Error).message
      setData(d => d && { ...d, status: { ...d.status, error: message } })
    }
  }

  const lamp = syncing ? 'busy' : data?.status.error ? 'bad' : data?.status.stale ? 'warn' : 'good'
  return (
    <div className="shell">
      <aside className="rail">
        <a className="brand" href="#/overview">
          <img src="/favicon.svg" alt="" width="30" height="30" />
          <span>Launch Risk<small>Control</small></span>
        </a>
        <nav aria-label="Sections">
          {SECTIONS.map(([key, label], i) => (
            <a key={key} href={`#/${key}`} aria-current={route.section === key ? 'page' : undefined}>
              <span className="mono">0{i + 1}</span>{label}
            </a>
          ))}
        </nav>
        <p className="rail-note">Research project. Not for operational or safety decisions.</p>
      </aside>

      <main>
        <header className="topbar">
          <h1>{SECTIONS.find(([k]) => k === route.section)![1]}</h1>
          <Clock />
          {data && (
            <div className="sync">
              <span className={`lamp lamp-${lamp}`} />
              <span>{syncing ? 'Syncing launches…' : data.status.last ? `Synced ${dayTime(data.status.last.synced_at)}` : 'Never synced'}</span>
              <button type="button" onClick={sync} disabled={syncing}>Sync now</button>
            </div>
          )}
        </header>
        {data?.status.error && <Message tone="bad">{data.status.error} Showing the last saved data.</Message>}
        {!data && (error
          ? <Message tone="bad">{error} <button type="button" onClick={load}>Try again</button></Message>
          : <Message>Loading launches and models…</Message>)}
        {data && (
          <DataContext.Provider value={data}>
            {route.section === 'overview' && <Overview onExplain={id => go('explain', id)} />}
            {route.section === 'predict' && <Predict onSimulate={s => { setDraft(s); go('whatif', 'draft') }} />}
            {route.section === 'models' && <Models />}
            {route.section === 'explain' && <Explain launchId={route.argument} onPick={id => go('explain', id)} onSimulate={id => go('whatif', id)} />}
            {route.section === 'explorer' && <Explorer />}
            {route.section === 'whatif' && <WhatIf launchId={route.argument} draft={draft} onPick={id => go('whatif', id)} />}
          </DataContext.Provider>
        )}
      </main>
    </div>
  )
}

function Clock() {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 1000)
    return () => clearInterval(timer)
  }, [])
  return <time className="clock mono" dateTime={now.toISOString()}>{now.toISOString().slice(11, 19)} UTC</time>
}
