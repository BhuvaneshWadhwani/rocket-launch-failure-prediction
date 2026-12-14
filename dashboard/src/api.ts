import { createContext, useContext } from 'react'

export type ModelKey = 'consensus' | 'lr' | 'rf' | 'xgb'
export const MODEL_KEYS: ModelKey[] = ['consensus', 'lr', 'rf', 'xgb']
export const MODEL_LABELS: Record<ModelKey, string> = {
  consensus: 'Consensus', lr: 'Logistic Regression', rf: 'Random Forest', xgb: 'XGBoost',
}
export type Probabilities = Record<ModelKey, number>
export type Verdict = 'hit' | 'miss' | 'false_alarm' | 'clear' | 'pending'
export type Risk = 'NOMINAL' | 'ELEVATED' | 'HIGH'

export interface Launch {
  id: string; name: string; window_start: string
  provider: string; sector: string; vehicle: string; family: string
  site: string; pad: string; country: string; latitude: number; longitude: number; orbit: string; mission: string
  status: string; outcome: 0 | 1 | null
  split: 'train' | 'test' | 'live'
  kind: 'held-out' | 'advance' | 'backfilled' | null
  predicted_at: string | null
  probability: Probabilities | null
  threshold: number | null
  flagged: boolean | null
  votes: number | null
  verdict: Verdict | null
}

export type MetricKey = 'accuracy' | 'precision' | 'recall' | 'f1' | 'roc_auc' | 'pr_auc'
export type ModelReport = Record<MetricKey, number | null> & {
  label: string; threshold: number
  confusion: { tn: number; fp: number; fn: number; tp: number }
  intervals: Record<MetricKey, [number, number] | null>
  curves: { roc: [number, number][]; pr: [number, number][] }
}
export type Reports = Record<ModelKey, ModelReport>
interface Span { n: number; failures: number; from: string; to: string }
export interface Models {
  version: string; trained_at: string
  split: { train: Span; test: Span; production: { n: number; failures: number; thresholds: Probabilities; base_rate: number } }
  test: Reports; live: Reports | null; live_scored: number
  importance: Record<ModelKey, Record<string, number>>
  input_labels: Record<string, string>
}

export interface InputSpec {
  key: string; label: string; group: string; unit: string; categorical: boolean
  min?: number; max?: number; limits?: [number, number]
}
export interface Counts { count: number; count_year: number; year: number }
export interface Options {
  inputs: InputSpec[]
  providers: ({ name: string; type: string } & Counts)[]
  vehicles: { id: number; name: string; family: string; provider: string; pad: number; orbit: string; mission: string; flights: number; year: number }[]
  pads: ({ id: number; name: string; location: string; country: string } & Counts)[]
  sites: Record<string, Counts>
  orbits: string[]; missions: string[]
  orbital: Counts
  weather: Record<string, Record<string, number>>
}
export type Scenario = Record<string, string | number>

export interface Contribution { key: string; label: string; value: string; contribution: number }
export interface Assessment {
  probability: Probabilities; thresholds: Probabilities; risk: Risk; base_rate: number
  votes: Record<'lr' | 'rf' | 'xgb', boolean>
  contributions: Record<ModelKey, { baseline: number; total: number; items: Contribution[] }>
}
export type Prediction = Assessment & { notices: string[] }
export type Explanation = Assessment & { launch: Launch; note: string | null }
export interface Sweep {
  key: string; label: string; unit: string; categorical: boolean; threshold: number
  points: { value: number | string; probability: number }[]
}
export interface Status {
  running: boolean; error: string | null; stale: boolean; model_version: string
  last: { synced_at: string; launches: number; resolved: number } | null
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response
  try {
    response = await fetch(`/api${path}`, init)
  } catch (error) {
    if (error instanceof DOMException) throw error
    throw new Error('The prediction server is not responding. Check that it is still running.')
  }
  if (!response.ok) throw new Error(await errorText(response))
  return response.json()
}

async function errorText(response: Response): Promise<string> {
  const body = await response.json().catch(() => null)
  if (typeof body?.detail === 'string') return body.detail
  if (Array.isArray(body?.detail)) {
    return body.detail.map((d: { loc: string[]; msg: string }) => `${d.loc.at(-1)}: ${d.msg}`).join('. ')
  }
  return `The server returned an error (${response.status}).`
}

function post<T>(path: string, body: unknown = {}, signal?: AbortSignal) {
  return request<T>(path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal,
  })
}

export const api = {
  launches: () => request<Launch[]>('/launches'),
  models: () => request<Models>('/models'),
  options: () => request<Options>('/options'),
  status: () => request<Status>('/status'),
  sync: () => post<Status>('/sync'),
  explain: (id: string, signal?: AbortSignal) => request<Explanation>(`/launches/${id}/explain`, { signal }),
  scenario: (id: string, signal?: AbortSignal) => request<Scenario>(`/launches/${id}/scenario`, { signal }),
  predict: (scenario: Scenario, signal?: AbortSignal) => post<Prediction>('/predict', scenario, signal),
  sweep: (scenario: Scenario, key: string, signal?: AbortSignal) => post<Sweep>('/sweep', { scenario, key }, signal),
}

export interface AppData { launches: Launch[]; models: Models; options: Options; status: Status }
export const DataContext = createContext<AppData | null>(null)
export function useData(): AppData {
  const data = useContext(DataContext)
  if (!data) throw new Error('useData outside DataContext')
  return data
}
