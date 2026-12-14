import { useEffect, useRef, useState } from 'react'
import type { Counts, Launch, Options, Scenario, Verdict } from './api'

// -- Formatting -------------------------------------------------------------

export const pct = (value: number | null | undefined, digits = 1) =>
  value == null ? '—' : `${(value * 100).toFixed(digits)}%`
export const num = (value: number) => value.toLocaleString('en-US')
export const fixed = (value: number | null, digits = 2) => (value == null ? '—' : value.toFixed(digits))
export const signed = (value: number, digits = 2) => {
  const rounded = Number(value.toFixed(digits))     // So a tiny change never reads as −0.0
  return `${rounded < 0 ? '−' : rounded > 0 ? '+' : ''}${Math.abs(rounded).toFixed(digits)}`
}

const DATE = new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' })
const TIME = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' })
export const day = (iso: string) => DATE.format(new Date(iso))
export const dayTime = (iso: string) => `${day(iso)}, ${TIME.format(new Date(iso))} UTC`
/** Short reference shown beside each launch: the first block of its Launch Library ID. */
export const missionId = (id: string) => `LL2-${id.slice(0, 8).toUpperCase()}`

/** Pad position in degrees and minutes, such as 28°34′N 80°35′W. */
export function coordinates(latitude: number, longitude: number) {
  const part = (value: number, positive: string, negative: string) => {
    const minutes = Math.round(Math.abs(value) * 60)
    return `${Math.floor(minutes / 60)}°${String(minutes % 60).padStart(2, '0')}′${value < 0 ? negative : positive}`
  }
  return `${part(latitude, 'N', 'S')} ${part(longitude, 'E', 'W')}`
}

// -- Launches ---------------------------------------------------------------

export const VERDICTS: Record<Verdict, { label: string; tone: 'good' | 'warn' | 'bad' | 'info' | 'mute'; help: string }> = {
  hit: { label: 'Failure caught', tone: 'good', help: 'Flagged, and the launch failed' },
  miss: { label: 'Missed failure', tone: 'bad', help: 'Not flagged, but the launch failed' },
  false_alarm: { label: 'False alarm', tone: 'warn', help: 'Flagged, but the launch succeeded' },
  clear: { label: 'Correctly cleared', tone: 'mute', help: 'Not flagged, and the launch succeeded' },
  pending: { label: 'Pending', tone: 'info', help: 'Predicted, outcome not known yet' },
}

export const newestFirst = (launches: Launch[]) =>
  [...launches].sort((a, b) => Date.parse(b.window_start) - Date.parse(a.window_start))

export const isUpcoming = (launch: Launch) =>
  launch.outcome === null && Date.parse(launch.window_start) > Date.now()

export function failureRate(launches: Launch[]) {
  const done = launches.filter(l => l.outcome !== null)
  const failures = done.filter(l => l.outcome === 1).length
  return { n: done.length, failures, rate: done.length ? failures / done.length : 0 }
}

export function byYear(launches: Launch[]) {
  const groups = groupBy(launches.filter(l => l.outcome !== null), l => l.window_start.slice(0, 4))
  return [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([year, items]) => {
    const { n, failures } = failureRate(items)
    return { year, success: n - failures, failure: failures }
  })
}

/** 95% Wilson interval: stays sensible for small counts, unlike a normal approximation. */
export function wilson(failures: number, n: number): [number, number] {
  const z = 1.96, p = failures / n, d = 1 + z * z / n
  const centre = p + z * z / (2 * n), spread = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))
  return [Math.max(0, (centre - spread) / d), Math.min(1, (centre + spread) / d)]
}

export function groupBy<T>(items: T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>()
  for (const item of items) {
    const k = key(item), group = groups.get(k)
    if (group) group.push(item)
    else groups.set(k, [item])
  }
  return groups
}

// -- Scenarios --------------------------------------------------------------

/** Fill in counts for the next launch: one more than on record, yearly counts reset each year. */
export function withCounts(scenario: Scenario, options: Options, padId: number, vehicleId: number): Scenario {
  const year = Number(String(scenario.date).slice(0, 4))
  const next = (record?: Counts) =>
    record ? [record.count + 1, record.year === year ? record.count_year + 1 : 1] : [1, 1]
  const agency = next(options.providers.find(p => p.name === scenario.provider))
  const pad = next(options.pads.find(p => p.id === padId))
  const site = next(options.sites[String(scenario.location)])
  const orbital = scenario.orbit === 'Sub' ? [0, 0] : next(options.orbital)
  return {
    ...scenario,
    agency_count: agency[0], agency_count_year: agency[1],
    pad_count: pad[0], pad_count_year: pad[1],
    location_count: site[0], location_count_year: site[1],
    orbital_count: orbital[0], orbital_count_year: orbital[1],
    rocket_experience: (options.vehicles.find(v => v.id === vehicleId)?.flights ?? 0) + 1,
  }
}

// -- Hooks ------------------------------------------------------------------

/** The element's current width, so charts draw at real pixel size. */
export function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const [width, setWidth] = useState(0)
  useEffect(() => {
    if (!ref.current) return
    const observer = new ResizeObserver(entries => setWidth(Math.floor(entries[0].contentRect.width)))
    observer.observe(ref.current)
    return () => observer.disconnect()
  }, [])
  return [ref, width] as const
}

/** Run a request when `deps` change, after `delay` ms, ignoring superseded responses. */
export function useRequest<T>(run: ((signal: AbortSignal) => Promise<T>) | null, deps: unknown[], delay = 0) {
  const [state, setState] = useState<{ data: T | null; error: string | null; loading: boolean }>(
    { data: null, error: null, loading: run !== null })
  useEffect(() => {
    if (!run) {
      setState({ data: null, error: null, loading: false })
      return
    }
    const controller = new AbortController(), { signal } = controller
    setState(s => ({ ...s, loading: true }))
    const timer = setTimeout(() => {
      run(signal).then(
        data => { if (!signal.aborted) setState({ data, error: null, loading: false }) },
        (error: Error) => { if (!signal.aborted) setState({ data: null, error: error.message, loading: false }) },
      )
    }, delay)
    return () => { clearTimeout(timer); controller.abort() }
  }, deps)
  return state
}
