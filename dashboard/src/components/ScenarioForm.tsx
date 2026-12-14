import { useState } from 'react'
import type { InputSpec, Options, Scenario } from '../api'
import { withCounts } from '../lib'
import { Select } from './ui'

export interface Form { scenario: Scenario; vehicleId: number; padId: number }

/** A complete scenario for a vehicle, based on its most recent flight. */
export function defaultForm(options: Options, vehicleId: number, date = new Date().toISOString().slice(0, 10)): Form {
  const vehicle = options.vehicles.find(v => v.id === vehicleId)!
  const pad = options.pads.find(p => p.id === vehicle.pad)!
  const scenario: Scenario = {
    date, provider: vehicle.provider, provider_type: options.providers.find(p => p.name === vehicle.provider)!.type,
    rocket_family: vehicle.family, mission_type: vehicle.mission, orbit: vehicle.orbit,
    location: pad.location, country: pad.country, ...options.weather[pad.location],
  }
  return { scenario: withCounts(scenario, options, pad.id, vehicle.id), vehicleId, padId: pad.id }
}

function NumberField({ spec, value, onChange }: { spec: InputSpec; value: number; onChange: (value: number) => void }) {
  const [text, setText] = useState<string | null>(null)     // Lets the field be empty while typing
  const [low, high] = spec.limits!
  return (
    <label className="field">
      <span>{spec.label}{spec.unit && <small> ({spec.unit})</small>}</span>
      <input type="number" min={low} max={high} step={spec.group === 'Weather' ? 'any' : 1} required value={text ?? value}
        onChange={e => {
          setText(e.target.value)
          if (Number.isFinite(e.target.valueAsNumber)) onChange(e.target.valueAsNumber)
        }}
        onBlur={e => { if (e.target.value !== '') setText(null) }} />
    </label>
  )
}

/** Launch details. Changing the rocket, provider, pad, orbit or date refills the launch counts. */
export function ScenarioForm({ options, form, onChange }: { options: Options; form: Form; onChange: (form: Form) => void }) {
  const { scenario, vehicleId, padId } = form
  const recount = (patch: Scenario, pad = padId) =>
    onChange({ vehicleId, padId: pad, scenario: withCounts({ ...scenario, ...patch }, options, pad, vehicleId) })
  const set = (patch: Scenario) => onChange({ ...form, scenario: { ...scenario, ...patch } })
  const text = (key: string) => String(scenario[key])
  const numberFields = (group: string) => options.inputs.filter(i => i.group === group && !i.categorical)
    .map(i => <NumberField key={i.key} spec={i} value={Number(scenario[i.key])} onChange={v => set({ [i.key]: v })} />)

  return <>
    <fieldset>
      <legend>Mission</legend>
      <div className="fields">
        <Select label="Rocket" value={String(vehicleId)} options={options.vehicles.map(v => [String(v.id), v.name] as const)}
          onChange={id => onChange(defaultForm(options, Number(id), text('date')))} />
        <Select label="Launch provider" value={text('provider')} options={options.providers.map(p => p.name)}
          onChange={name => recount({ provider: name, provider_type: options.providers.find(p => p.name === name)!.type })} />
        <Select label="Launch pad" value={String(padId)} options={options.pads.map(p => [String(p.id), `${p.name} (${p.location})`] as const)}
          onChange={id => {
            const pad = options.pads.find(p => p.id === Number(id))!
            recount({ location: pad.location, country: pad.country, ...options.weather[pad.location] }, pad.id)
          }} />
        <label className="field"><span>Launch date</span>
          <input type="date" required min="2014-01-01" max="2035-12-31" value={text('date')}
            onChange={e => { if (e.target.value) recount({ date: e.target.value }) }} />
        </label>
        <Select label="Mission type" value={text('mission_type')} options={options.missions} onChange={v => set({ mission_type: v })} />
        <Select label="Target orbit" value={text('orbit')} options={options.orbits} onChange={v => recount({ orbit: v })} />
      </div>
    </fieldset>
    <fieldset>
      <legend>Launch-day weather</legend>
      <p className="panel-note">Starts at the typical weather for this launch site.</p>
      <div className="fields fields-tight">{numberFields('Weather')}</div>
    </fieldset>
    <details>
      <summary>Flight experience</summary>
      <p className="panel-note">Filled in from launch records, counting this launch. Edit to test a different history.</p>
      <div className="fields fields-tight">{numberFields('Experience')}</div>
    </details>
  </>
}
