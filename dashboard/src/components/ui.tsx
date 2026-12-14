import { useId, useMemo, useState, type ReactNode } from 'react'
import { MODEL_KEYS, MODEL_LABELS, type Launch, type ModelKey, type Risk, type Verdict } from '../api'
import { VERDICTS, day } from '../lib'

const SOURCES = {
  real: ['Real data', 'Recorded launches, outcomes and weather'],
  model: ['Model output', 'Predictions made by the trained models'],
  simulated: ['Simulated', 'A hypothetical launch that you define'],
} as const

/** A titled surface. `source` states where its contents come from. */
export function Panel({ title, source, note, actions, children, className = '' }: {
  title: string; source?: keyof typeof SOURCES; note?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string
}) {
  return (
    <section className={`panel ${className}`}>
      <header className="panel-head">
        <h2>{title}</h2>
        {source && <span className={`source source-${source}`} title={SOURCES[source][1]}>{SOURCES[source][0]}</span>}
        {actions && <div className="panel-actions">{actions}</div>}
      </header>
      {note && <p className="panel-note">{note}</p>}
      {children}
    </section>
  )
}

export function Stat({ label, value, detail }: { label: string; value: ReactNode; detail?: ReactNode }) {
  return (
    <div className="stat">
      <span className="label">{label}</span>
      <strong>{value}</strong>
      {detail && <span className="detail">{detail}</span>}
    </div>
  )
}

const GLYPHS = {
  good: 'M3 8.5l3.2 3.2L13 5', bad: 'M4 4l8 8M12 4l-8 8', warn: 'M8 3v6.5M8 12.6v.2',
  info: 'M8 2.2a5.8 5.8 0 1 0 .01 0M8 5v3.3l2.2 1.3', mute: 'M3.5 8.5l3 3 6-6.5',
}
type Tone = keyof typeof GLYPHS
export function Badge({ tone, children, title, large }: { tone: Tone; children: ReactNode; title?: string; large?: boolean }) {
  return (
    <span className={`badge tone-${tone} ${large ? 'badge-lg' : ''}`} title={title}>
      <svg viewBox="0 0 16 16" aria-hidden="true"><path d={GLYPHS[tone]} /></svg>{children}
    </span>
  )
}

export const VerdictBadge = ({ verdict }: { verdict: Verdict }) =>
  <Badge tone={VERDICTS[verdict].tone} title={VERDICTS[verdict].help}>{VERDICTS[verdict].label}</Badge>

export function OutcomeBadge({ launch }: { launch: Launch }) {
  if (launch.outcome === null) return <Badge tone="info">Awaiting</Badge>
  return launch.outcome ? <Badge tone="bad">{launch.status}</Badge> : <Badge tone="good">Success</Badge>
}

const RISK_TONE = { NOMINAL: 'good', ELEVATED: 'warn', HIGH: 'bad' } as const
export const RiskBadge = ({ risk, large }: { risk: Risk; large?: boolean }) =>
  <Badge tone={RISK_TONE[risk]} large={large}>{risk}</Badge>

export function Segmented<T extends string>({ label, value, options, onChange }: {
  label: string; value: T; options: readonly (readonly [T, string])[]; onChange: (value: T) => void
}) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map(([key, text]) => (
        <button key={key} type="button" aria-pressed={key === value} onClick={() => onChange(key)}>{text}</button>
      ))}
    </div>
  )
}

const MODEL_OPTIONS = MODEL_KEYS.map(k => [k, MODEL_LABELS[k]] as const)
export const ModelPicker = ({ value, onChange }: { value: ModelKey; onChange: (value: ModelKey) => void }) =>
  <Segmented label="Model" value={value} options={MODEL_OPTIONS} onChange={onChange} />

export function Select({ label, value, options, onChange }: {
  label: string; value: string; options: (string | readonly [string, string])[]; onChange: (value: string) => void
}) {
  return (
    <label className="field">
      <span>{label}</span>
      <select value={value} onChange={e => onChange(e.target.value)}>
        {options.map(o => {
          const [key, text] = typeof o === 'string' ? [o, o] : o
          return <option key={key} value={key}>{text}</option>
        })}
      </select>
    </label>
  )
}

/** Type-to-search launch selector. */
export function LaunchPicker({ launches, onPick, label = 'Find a launch' }: {
  launches: Launch[]; onPick: (launch: Launch) => void; label?: string
}) {
  const id = useId()
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const matches = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean)
    return launches.filter(l => {
      const text = `${l.name} ${l.provider} ${l.window_start.slice(0, 10)}`.toLowerCase()
      return words.every(w => text.includes(w))
    }).slice(0, 8)
  }, [launches, query])

  const pick = (launch: Launch) => { onPick(launch); setQuery(''); setOpen(false) }
  return (
    <div className="field picker" onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false) }}>
      <label htmlFor={id}>{label}</label>
      <input
        id={id} type="text" role="combobox" autoComplete="off" placeholder="Mission, rocket, provider or date"
        aria-expanded={open} aria-controls={`${id}-list`}
        aria-activedescendant={open && matches[active] ? `${id}-${active}` : undefined}
        value={query} onFocus={() => setOpen(true)}
        onChange={e => { setQuery(e.target.value); setActive(0); setOpen(true) }}
        onKeyDown={e => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setActive(a => Math.min(a + 1, matches.length - 1)) }
          if (e.key === 'ArrowUp') { e.preventDefault(); setActive(a => Math.max(a - 1, 0)) }
          if (e.key === 'Enter' && open && matches[active]) { e.preventDefault(); pick(matches[active]) }
          if (e.key === 'Escape') setOpen(false)
        }}
      />
      {open && (
        <ul id={`${id}-list`} role="listbox" className="picker-list">
          {matches.map((l, i) => (
            <li key={l.id} id={`${id}-${i}`} role="option" aria-selected={i === active}
              onMouseDown={e => { e.preventDefault(); pick(l) }} onMouseEnter={() => setActive(i)}>
              <span>{l.name}</span><small>{day(l.window_start)}</small>
            </li>
          ))}
          {!matches.length && <li className="empty">No launches match.</li>}
        </ul>
      )}
    </div>
  )
}

export const Message = ({ tone = 'mute', children }: { tone?: 'mute' | 'bad' | 'warn'; children: ReactNode }) =>
  <p className={`message message-${tone}`} role={tone === 'bad' ? 'alert' : undefined}>{children}</p>
