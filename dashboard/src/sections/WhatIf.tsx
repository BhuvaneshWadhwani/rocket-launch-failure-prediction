import { useMemo, useState, type CSSProperties } from 'react'
import { api, useData, type InputSpec, type Options, type Scenario } from '../api'
import { ModelStrips, RiskClass, RiskGauge, RiskTrace } from '../components/Assessment'
import { SweepChart } from '../components/charts'
import { Block, LaunchPicker, Message, PageHead, Select, SourceTag } from '../components/ui'
import { day, isUpcoming, newestFirst, num, pct, signed, useRequest } from '../lib'

const CATEGORIES = ['Vehicle', 'Mission', 'Site']
const SCALES = ['Experience', 'Weather']

export function WhatIf({ launchId, draft, onPick }: { launchId: string | null; draft: Scenario | null; onPick: (id: string) => void }) {
  const { launches, options } = useData()
  // Only launches with complete inputs can be simulated
  const choices = useMemo(() => newestFirst(launches.filter(l => l.probability || l.split === 'train')), [launches])
  const useDraft = launchId === 'draft' && draft !== null
  const launch = useDraft ? null
    : choices.find(l => l.id === launchId) ?? choices.filter(isUpcoming).pop() ?? choices[0]
  const loaded = useRequest(launch && (signal => api.scenario(launch.id, signal)), [launch?.id])
  const baseline = useDraft ? draft : loaded.data

  return <>
    <PageHead title="What-if simulation" facts={launch
      ? [['Baseline', launch.name], ['Provider', launch.provider], ['Window', day(launch.window_start)]]
      : [['Baseline', 'Your launch configuration'], ['From', 'Risk prediction']]}>
      Change one input at a time and watch the predicted risk respond.
    </PageHead>
    <div className="lookup"><LaunchPicker label="Start from another launch" launches={choices} onPick={l => onPick(l.id)} /></div>
    {loaded.error && <Message tone="bad">{loaded.error}</Message>}
    {baseline && !loaded.loading && <Simulator key={launch?.id ?? 'draft'} baseline={baseline} options={options} />}
  </>
}

function Simulator({ baseline, options }: { baseline: Scenario; options: Options }) {
  const [scenario, setScenario] = useState(baseline)
  const [focus, setFocus] = useState('rocket_experience')
  const before = useRequest(signal => api.predict(baseline, signal), [baseline])
  const after = useRequest(signal => api.predict(scenario, signal), [scenario], 180)
  const sweep = useRequest(signal => api.sweep(scenario, focus, signal), [scenario, focus], 180)

  const changes = options.inputs.filter(i => scenario[i.key] !== baseline[i.key])
  const set = (key: string, value: string | number) => {
    setFocus(key)
    setScenario(s => ({ ...s, [key]: value }))
  }
  const base = before.data?.probability.consensus, now = after.data?.probability.consensus
  const label = options.inputs.find(i => i.key === focus)!.label
  const inputs = (group: string) => options.inputs.filter(i => i.group === group).map(i => i.categorical
    ? <Select key={i.key} label={i.label} value={String(scenario[i.key])} options={valuesOf(i.key, options, scenario)} onChange={v => set(i.key, v)} />
    : <Slider key={i.key} spec={i} value={Number(scenario[i.key])} original={Number(baseline[i.key])}
        active={focus === i.key} onFocus={() => setFocus(i.key)} onChange={v => set(i.key, v)} />)

  return <>
    <div className="console">
      <section className="console-launch" aria-label="Launch">
        {CATEGORIES.map(group => <fieldset key={group}><legend>{group}</legend>{inputs(group)}</fieldset>)}
        <button type="button" onClick={() => setScenario(baseline)} disabled={!changes.length}>Reset to baseline</button>
        <p className="note">Each input changes on its own. Choosing another provider keeps the current launch counts.</p>
      </section>
      <section className="console-scales" aria-label="Conditions">
        {SCALES.map(group => <fieldset key={group}><legend>{group}</legend>{inputs(group)}</fieldset>)}
      </section>
      <section className="console-result" aria-label="Simulated risk">
        {after.error && <Message tone="bad">{after.error}</Message>}
        {after.data && base !== undefined && now !== undefined && (
          <div className={after.loading ? 'busy' : ''}>
            <header className="block-head"><h2>Simulated risk</h2><SourceTag source="simulated" /></header>
            <div className="sim-value">
              <p className="finding-value">{pct(now)}</p>
              <div>
                <RiskClass risk={after.data.risk} />
                <p aria-live="polite">{changes.length
                  ? <><b className="mono">{signed((now - base) * 100, 1)} points</b> from the baseline of {pct(base)}</>
                  : 'Same as the baseline. Adjust an input to see its effect.'}</p>
              </div>
            </div>
            <RiskGauge probability={now} threshold={after.data.thresholds.consensus} base={after.data.base_rate} before={base} />
            {changes.length > 0 && (
              <ul className="changes">{changes.map(i => (
                <li key={i.key}><span>{i.label}</span><span className="mono">{show(baseline[i.key])} → {show(scenario[i.key])}</span></li>
              ))}</ul>
            )}
            {after.data.notices.map(n => <Message key={n} tone="warn">{n}</Message>)}
          </div>
        )}
        <div className={`sweep ${sweep.loading ? 'busy' : ''}`}>
          <h3>Sensitivity to {label.toLowerCase()}</h3>
          <p className="note">The consensus risk when only this input varies. Change any input to see its curve.</p>
          {sweep.error && <Message tone="bad">{sweep.error}</Message>}
          {sweep.data?.key === focus && <SweepChart sweep={sweep.data} current={scenario[focus]} onSelect={v => set(focus, v)} />}
        </div>
        {after.data && (
          <div className="sweep">
            <h3>Agreement between models</h3>
            <div className="scroll"><ModelStrips result={after.data} /></div>
          </div>
        )}
      </section>
    </div>
    {after.data && <Block title="How the estimate was reached" source="simulated"><RiskTrace result={after.data} /></Block>}
    {/* On narrow screens the result sits below the sliders, so keep it in view here */}
    {after.data && base !== undefined && now !== undefined && (
      <div className="sim-bar" aria-hidden="true">
        <strong>{pct(now)}</strong><RiskClass risk={after.data.risk} />
        <span className="mono">{signed((now - base) * 100, 1)} points</span>
      </div>
    )}
  </>
}

const show = (value: string | number) => (typeof value === 'number' ? num(value) : value)

/** All known values for a category, always including the current one. */
function valuesOf(key: string, options: Options, scenario: Scenario) {
  if (key === 'orbit') return [...new Set([...options.orbits, String(scenario.orbit)])]
  const values: Record<string, string[]> = {
    provider: options.providers.map(p => p.name), provider_type: options.providers.map(p => p.type),
    rocket_family: options.vehicles.map(v => v.family), mission_type: options.missions,
    location: options.pads.map(p => p.location), country: options.pads.map(p => p.country),
  }
  return [...new Set([...values[key], String(scenario[key])])].sort()
}

/** Covers the observed range, with a tick at the baseline. Counts use a square-root scale, because the low end matters most. */
function Slider({ spec, value, original, active, onFocus, onChange }: {
  spec: InputSpec; value: number; original: number; active: boolean; onFocus: () => void; onChange: (value: number) => void
}) {
  const count = spec.group === 'Experience'
  const low = Math.min(spec.min!, original), high = Math.max(spec.max!, original)
  const toTrack = (v: number) => (count ? Math.sqrt(v) : v)
  const fromTrack = (v: number) => (count ? Math.round(v * v) : Math.round(v * 10) / 10)
  const share = (v: number) => (toTrack(v) - toTrack(low)) / (toTrack(high) - toTrack(low) || 1)
  return (
    <label className={`slider ${active ? 'on' : ''}`} style={{ '--value': share(value), '--origin': share(original) } as CSSProperties}>
      <span>{spec.label}</span>
      <output className={`mono ${value !== original ? 'changed' : ''}`}>{num(value)} {spec.unit}</output>
      <span className="slider-track">
        <i className="slider-change" /><i className="slider-origin" />
        <input type="range" min={toTrack(low)} max={toTrack(high)} step="any" value={toTrack(value)} aria-valuetext={`${num(value)} ${spec.unit}`}
          onPointerDown={onFocus}
          onKeyDown={e => {
            // Arrow keys move by one whole unit, whatever the scale
            const direction = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key]
            if (!direction) return
            e.preventDefault()
            onChange(Math.min(high, Math.max(low, Math.round((value + direction) * 10) / 10)))
          }}
          onChange={e => onChange(fromTrack(e.target.valueAsNumber))} />
      </span>
    </label>
  )
}
