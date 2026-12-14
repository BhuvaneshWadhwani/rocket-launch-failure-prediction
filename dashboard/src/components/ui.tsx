import { useId, useMemo, useState, type ReactNode } from 'react'
import { MODEL_KEYS, MODEL_LABELS, type Launch, type ModelKey, type Verdict } from '../api'
import { VERDICTS, day } from '../lib'

const SOURCES = {
  real: ['Recorded', 'Recorded launches, outcomes and weather'],
  model: ['Predicted', 'Output of the trained models'],
  simulated: ['Simulated', 'A hypothetical launch that you define'],
} as const
export type Source = keyof typeof SOURCES

/** Says where figures come from: solid for recorded, half-filled for predicted, hatched for simulated. */
export const SourceTag = ({ source }: { source: Source }) =>
  <span className={`source source-${source}`} title={SOURCES[source][1]}><i />{SOURCES[source][0]}</span>

/** A section of a page: a ruled heading followed by content. No box. */
export function Block({ title, source, note, actions, children, className = '' }: {
  title: string; source?: Source; note?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string
}) {
  return (
    <section className={`block ${className}`}>
      <header className="block-head">
        <h2>{title}</h2>
        {source && <SourceTag source={source} />}
        {actions && <div className="block-actions">{actions}</div>}
      </header>
      {note && <p className="note">{note}</p>}
      {children}
    </section>
  )
}

/** Page title with a one-line purpose and a drawing-style title block of facts. */
export function PageHead({ title, children, facts }: { title: string; children: ReactNode; facts: Facts }) {
  return (
    <header className="page-head">
      <h1>{title}</h1>
      <p>{children}</p>
      <TitleBlock facts={facts} />
    </header>
  )
}

export type Facts = (readonly [label: string, value: ReactNode])[]
export const TitleBlock = ({ facts }: { facts: Facts }) => (
  <dl className="title-block">{facts.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
)

type Tone = 'good' | 'warn' | 'bad' | 'info' | 'mute'
const SHAPES: Record<Tone, string> = {
  good: 'M2.5 8.5L6.5 12.5L13.5 3.5', bad: 'M3 3L13 13M13 3L3 13', warn: 'M8 2L14 13.5H2Z',
  info: 'M8 2.5A5.5 5.5 0 1 0 8.01 2.5', mute: 'M3 8H13',
}
/** Status word with its own shape, so colour is never the only signal. */
export const Status = ({ tone, children, title }: { tone: Tone; children: ReactNode; title?: string }) => (
  <span className={`status tone-${tone}`} title={title}>
    <svg viewBox="0 0 16 16" aria-hidden="true"><path d={SHAPES[tone]} /></svg>{children}
  </span>
)

export const VerdictStatus = ({ verdict }: { verdict: Verdict }) =>
  <Status tone={VERDICTS[verdict].tone} title={VERDICTS[verdict].help}>{VERDICTS[verdict].label}</Status>

export function OutcomeStatus({ launch }: { launch: Launch }) {
  if (launch.outcome === null) return <Status tone="info">Awaiting</Status>
  return launch.outcome ? <Status tone="bad">{launch.status}</Status> : <Status tone="good">Success</Status>
}

export function Switch<T extends string>({ label, value, options, onChange }: {
  label: string; value: T; options: readonly (readonly [T, string])[]; onChange: (value: T) => void
}) {
  return (
    <div className="switch" role="group" aria-label={label}>
      {options.map(([key, text]) => (
        <button key={key} type="button" aria-pressed={key === value} onClick={() => onChange(key)}>{text}</button>
      ))}
    </div>
  )
}

const MODEL_OPTIONS = MODEL_KEYS.map(k => [k, MODEL_LABELS[k]] as const)
export const ModelSwitch = ({ value, onChange }: { value: ModelKey; onChange: (value: ModelKey) => void }) =>
  <Switch label="Model" value={value} options={MODEL_OPTIONS} onChange={onChange} />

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
