import { scaleBand, scaleLinear, scaleLog, scaleUtc, type ScaleLinear } from 'd3-scale'
import { useMemo, useState, type PointerEvent, type ReactNode } from 'react'
import { MODEL_KEYS, MODEL_LABELS, type Contribution, type Launch, type ModelKey, type Reports, type Sweep } from '../api'
import { VERDICTS, day, num, pct, signed, useWidth } from '../lib'

// -- Shared parts -----------------------------------------------------------

interface Tip { x: number; y: number; content: ReactNode }

/** Sizes the SVG to its container and positions the tooltip. `draw` gets the width in pixels. */
function Frame({ height, label, tip, draw }: {
  height: number; label: string; tip?: (width: number) => Tip | null; draw: (width: number) => ReactNode
}) {
  const [ref, width] = useWidth<HTMLDivElement>()
  const shown = width ? tip?.(width) : null
  return (
    <div className="chart" ref={ref} style={{ height }}>
      {width > 0 && <svg width={width} height={height} role="img" aria-label={label}>{draw(width)}</svg>}
      {shown && (
        <div className="tip" style={{
          left: Math.min(Math.max(shown.x, 110), width - 110), top: shown.y,
          transform: `translate(-50%, ${shown.y > 120 ? 'calc(-100% - 14px)' : '16px'})`,
        }}>{shown.content}</div>
      )}
    </div>
  )
}

type Margin = { top: number; right: number; bottom: number; left: number }

const GridY = ({ ticks, y, m, width, format }: {
  ticks: number[]; y: (v: number) => number; m: Margin; width: number; format: (v: number) => string
}) => ticks.map(t => (
  <g key={t}>
    <line className="grid" x1={m.left} x2={width - m.right} y1={y(t)} y2={y(t)} />
    <text className="tick" x={m.left - 8} y={y(t)} dy="0.32em" textAnchor="end">{format(t)}</text>
  </g>
))

const Threshold = ({ value, y, m, width }: { value: number; y: (v: number) => number; m: Margin; width: number }) =>
  <line className="threshold" x1={m.left} x2={width - m.right} y1={y(value)} y2={y(value)} />

/** Legend entry for the threshold line. Kept off the plot, where it would cover data. */
export const ThresholdKey = ({ value }: { value: number }) =>
  <span><i className="key-line key-threshold" />Alert threshold {pct(value)}</span>

/** Transparent layer that reports the pointer position in chart pixels. */
const HitArea = ({ m, width, height, pointer, onMove, onLeave, onClick }: {
  m: Margin; width: number; height: number; pointer?: boolean
  onMove: (x: number, y: number) => void; onLeave: () => void; onClick?: () => void
}) => {
  const locate = (e: PointerEvent<SVGRectElement>) => {
    const box = e.currentTarget.ownerSVGElement!.getBoundingClientRect()
    onMove(e.clientX - box.left, e.clientY - box.top)
  }
  return <rect className="hit" x={m.left} y={0} width={Math.max(0, width - m.left - m.right)} height={height - m.bottom}
    style={{ cursor: pointer ? 'pointer' : 'default' }} onPointerDown={locate} onPointerMove={locate} onPointerLeave={onLeave} onClick={onClick} />
}

const linePath = (points: [number, number][], x: (v: number) => number, y: (v: number) => number) =>
  points.map(([a, b], i) => `${i ? 'L' : 'M'}${x(a).toFixed(1)},${y(b).toFixed(1)}`).join('')

/** Index of the point closest to (px, py) in pixels. */
function nearest(points: [number, number][], px: number, py: number) {
  let best = -1, distance = Infinity
  points.forEach(([x, y], i) => {
    const d = (x - px) ** 2 + (y - py) ** 2
    if (d < distance) { best = i; distance = d }
  })
  return { index: best, distance: Math.sqrt(distance) }
}

// -- Prediction vs actual ---------------------------------------------------

/** Every prediction over time: height is predicted risk, shape and colour are the real outcome. */
export function FlightRecorder({ launches, onPick }: { launches: Launch[]; onPick: (launch: Launch) => void }) {
  const [hover, setHover] = useState(-1)
  const height = 330, m = { top: 14, right: 14, bottom: 28, left: 46 }
  // Failures and pending launches are drawn last, on top
  const data = useMemo(() => launches.filter(l => l.probability)
    .sort((a, b) => (a.outcome ?? 0.5) - (b.outcome ?? 0.5)), [launches])
  if (!data.length) return <p className="empty">No predictions in this range.</p>

  const times = data.map(l => Date.parse(l.window_start)), risks = data.map(l => l.probability!.consensus)
  const low = Math.min(0.01, ...risks), high = Math.max(0.5, ...risks) * 1.1
  const y = scaleLog([low, high], [height - m.bottom, m.top])
  const xFor = (width: number) => scaleUtc([Math.min(...times), Math.max(...times)], [m.left + 8, width - m.right - 8])
  const active = data[hover]

  return (
    <Frame height={height} label="Predicted failure probability of each launch over time, marked by actual outcome"
      tip={width => active && {
        x: xFor(width)(times[hover]), y: y(risks[hover]),
        content: <>
          <b>{active.name}</b>
          <span>{day(active.window_start)} · {active.provider}</span>
          <span>{pct(risks[hover])} predicted risk</span>
          <span>{VERDICTS[active.verdict!].label}</span>
        </>,
      }}
      draw={width => {
        const x = xFor(width)
        return <>
          <GridY ticks={[0.01, 0.02, 0.05, 0.1, 0.2, 0.5].filter(t => t >= low && t <= high)} y={y} m={m} width={width} format={t => pct(t, 0)} />
          {x.ticks(Math.max(2, Math.floor(width / 130))).map(t => (
            <text key={+t} className="tick" x={x(t)} y={height - 8} textAnchor="middle">
              {t.toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' })} ’{String(t.getUTCFullYear()).slice(2)}
            </text>
          ))}
          <Threshold value={data[0].threshold!} y={y} m={m} width={width} />
          {data.map((l, i) => {
            const cx = x(times[i]), cy = y(risks[i])
            return l.outcome === 1
              ? <rect key={l.id} className="dot-fail" x={cx - 5} y={cy - 5} width={10} height={10} transform={`rotate(45 ${cx} ${cy})`} />
              : <circle key={l.id} className={l.outcome === null ? 'dot-pending' : 'dot-ok'} cx={cx} cy={cy} r={l.outcome === null ? 4.5 : 3.2} />
          })}
          {active && <circle className="dot-ring" cx={x(times[hover])} cy={y(risks[hover])} r={10} />}
          <HitArea m={m} width={width} height={height} pointer={!!active} onLeave={() => setHover(-1)}
            onMove={(px, py) => {
              const hit = nearest(data.map((_, i) => [x(times[i]), y(risks[i])]), px, py)
              setHover(hit.distance < 30 ? hit.index : -1)
            }}
            onClick={() => active && onPick(active)} />
        </>
      }} />
  )
}

// -- Launches per year ------------------------------------------------------

/** Launch volume per year, with failures at the base of each bar. */
export function YearBars({ rows, height = 230 }: { rows: { year: string; success: number; failure: number }[]; height?: number }) {
  const [hover, setHover] = useState(-1)
  const m = { top: 20, right: 4, bottom: 26, left: 36 }
  const y = scaleLinear([0, Math.max(1, ...rows.map(r => r.success + r.failure))], [height - m.bottom, m.top]).nice(4)
  const xFor = (width: number) => scaleBand(rows.map(r => r.year), [m.left, width - m.right]).paddingInner(0.28).paddingOuter(0.1)
  return (
    <Frame height={height} label="Launches per year, split into successes and failures"
      tip={width => {
        const r = rows[hover], x = xFor(width)
        if (!r) return null
        const total = r.success + r.failure
        return {
          x: x(r.year)! + x.bandwidth() / 2, y: y(total),
          content: <><b>{r.year}</b><span>{num(total)} launches</span><span>{r.failure} failed ({pct(r.failure / total)})</span></>,
        }
      }}
      draw={width => {
        const x = xFor(width), bar = Math.min(x.bandwidth(), 34)
        return <>
          <GridY ticks={y.ticks(4).filter(Number.isInteger)} y={y} m={m} width={width} format={num} />
          {rows.map((r, i) => {
            const left = x(r.year)! + (x.bandwidth() - bar) / 2, top = y(r.success + r.failure)
            const failTop = y(r.failure), gap = r.failure && r.success ? 2 : 0
            return (
              <g key={r.year} className={hover >= 0 && hover !== i ? 'faded' : ''}>
                {r.failure > 0 && <rect className="bar-fail" x={left} y={failTop} width={bar} height={y(0) - failTop} />}
                {r.success > 0 && <path className="bar-ok" d={roundedTop(left, top, bar, Math.max(0, failTop - gap - top))} />}
                {(x.step() > 26 || i % 2 === 0) && <text className="tick" x={left + bar / 2} y={height - 8} textAnchor="middle">{width < 620 ? `’${r.year.slice(2)}` : r.year}</text>}
                <rect className="hit" x={x(r.year)! - x.step() * 0.14} y={0} width={x.step()} height={height}
                  onPointerEnter={() => setHover(i)} onPointerLeave={() => setHover(-1)} />
              </g>
            )
          })}
        </>
      }} />
  )
}

function roundedTop(x: number, y: number, w: number, h: number) {
  const r = Math.min(4, h, w / 2)
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`
}

// -- Model curves -----------------------------------------------------------

/** ROC or precision-recall curves with the selected model emphasised. */
export function CurveChart({ reports, kind, selected, base }: {
  reports: Reports; kind: 'roc' | 'pr'; selected: ModelKey; base: number
}) {
  const [at, setAt] = useState(-1)
  const height = 300, m = { top: 10, right: 12, bottom: 40, left: 46 }
  const y = scaleLinear([0, 1], [height - m.bottom, m.top])
  const xFor = (width: number) => scaleLinear([0, 1], [m.left, width - m.right])
  const points = reports[selected].curves[kind], point = points[at]
  const names = kind === 'roc' ? ['False positive rate', 'True positive rate'] : ['Recall', 'Precision']
  return (
    <div>
      <Frame height={height} label={`${kind === 'roc' ? 'ROC' : 'Precision-recall'} curves for all models, ${MODEL_LABELS[selected]} highlighted`}
        tip={width => point && {
          x: xFor(width)(point[0]), y: y(point[1]),
          content: <><b>{MODEL_LABELS[selected]}</b><span>{names[0]} {pct(point[0], 0)}</span><span>{names[1]} {pct(point[1], 0)}</span></>,
        }}
        draw={width => {
          const x = xFor(width)
          return <>
            <GridY ticks={[0, 0.25, 0.5, 0.75, 1]} y={y} m={m} width={width} format={t => pct(t, 0)} />
            {[0, 0.25, 0.5, 0.75, 1].map(t => <text key={t} className="tick" x={x(t)} y={height - m.bottom + 16} textAnchor={t === 1 ? 'end' : 'middle'}>{pct(t, 0)}</text>)}
            <text className="axis" x={(m.left + width - m.right) / 2} y={height - 5} textAnchor="middle">{names[0]}</text>
            <line className="reference" x1={x(0)} x2={x(1)} y1={y(kind === 'roc' ? 0 : base)} y2={y(kind === 'roc' ? 1 : base)} />
            {MODEL_KEYS.filter(k => k !== selected).map(k => <path key={k} className="curve-muted" d={linePath(reports[k].curves[kind], x, y)} />)}
            <path className="curve" d={linePath(points, x, y)} />
            {point && <circle className="curve-dot" cx={x(point[0])} cy={y(point[1])} r={5} />}
            <HitArea m={m} width={width} height={height} onLeave={() => setAt(-1)}
              onMove={(px, py) => setAt(nearest(points.map(([a, b]) => [x(a), y(b)]), px, py).index)} />
          </>
        }} />
      <p className="chart-key">
        <span><i className="key-line key-accent" />{MODEL_LABELS[selected]}</span>
        <span><i className="key-line" />Other models</span>
        <span><i className="key-line key-faint" />{kind === 'roc' ? 'Random guessing' : `Always alert (${pct(base)})`}</span>
      </p>
    </div>
  )
}

// -- Explanations -----------------------------------------------------------

/** Contributions to one prediction. Right and red raises risk, left and blue lowers it. */
export function ContributionBars({ items, limit = 10 }: { items: Contribution[]; limit?: number }) {
  const rest = items.slice(limit)
  const rows = items.slice(0, limit)
  if (rest.length) {
    rows.push({ key: 'rest', label: `${rest.length} other inputs`, value: 'combined', contribution: rest.reduce((s, i) => s + i.contribution, 0) })
  }
  const max = Math.max(0.01, ...rows.map(r => Math.abs(r.contribution)))
  return (
    <div>
      <p className="contrib-key"><span><i className="swatch lower" />Lowers risk</span><span><i className="swatch raise" />Raises risk</span></p>
      <ul className="contrib">
        {rows.map(r => {
          const width = Math.abs(r.contribution) / max * 50, raises = r.contribution > 0
          return (
            <li key={r.key} title={`Multiplies the odds of failure by ${Math.exp(r.contribution).toFixed(2)}`}>
              <span className="contrib-name">{r.label}<small>{r.value}</small></span>
              <span className="contrib-track">
                <i className={raises ? 'raise' : 'lower'} style={{ width: `${width}%`, left: raises ? '50%' : `${50 - width}%` }} />
              </span>
              <span className="contrib-value">{signed(r.contribution)}</span>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

/** Single-series horizontal bars. */
export function RankBars({ rows }: { rows: { label: string; value: number }[] }) {
  const max = Math.max(...rows.map(r => r.value), 1e-9)
  return (
    <ul className="rank">
      {rows.map(r => (
        <li key={r.label}>
          <span>{r.label}</span>
          <span className="rank-track"><i style={{ width: `${r.value / max * 100}%` }} /></span>
          <span className="mono">{r.value.toFixed(2)}</span>
        </li>
      ))}
    </ul>
  )
}

// -- Simulation -------------------------------------------------------------

/** Predicted probability as one input varies. Click a value to use it. */
export function SweepChart({ sweep, current, onSelect }: {
  sweep: Sweep; current: string | number; onSelect: (value: string | number) => void
}) {
  if (sweep.categorical) return <SweepBars sweep={sweep} current={current} onSelect={onSelect} />
  return <>
    <SweepLine sweep={sweep} current={Number(current)} onSelect={onSelect} />
    <p className="chart-key">
      <span><i className="key-line key-accent" />Consensus risk</span>
      <ThresholdKey value={sweep.threshold} />
      <span><i className="key-current" />Current value</span>
    </p>
  </>
}

function SweepBars({ sweep, current, onSelect }: { sweep: Sweep; current: string | number; onSelect: (value: string | number) => void }) {
  const rows = [...sweep.points].sort((a, b) => b.probability - a.probability)
  return (
    <ul className="rank rank-select">
      {rows.map(r => (
        <li key={r.value}>
          <button type="button" aria-pressed={r.value === current} onClick={() => onSelect(r.value)}>
            <span>{r.value}</span>
            <span className="rank-track"><i style={{ width: `${r.probability / rows[0].probability * 100}%` }} /></span>
            <span className="mono">{pct(r.probability)}</span>
          </button>
        </li>
      ))}
    </ul>
  )
}

function SweepLine({ sweep, current, onSelect }: { sweep: Sweep; current: number; onSelect: (value: number) => void }) {
  const [at, setAt] = useState(-1)
  const height = 270, m = { top: 18, right: 16, bottom: 40, left: 46 }
  const points = sweep.points.map(p => [Number(p.value), p.probability] as [number, number])
  const y: ScaleLinear<number, number> = scaleLinear(
    [0, Math.max(sweep.threshold, ...points.map(p => p[1])) * 1.15], [height - m.bottom, m.top]).nice(4)
  const xFor = (width: number) => scaleLinear(
    [Math.min(points[0][0], current), Math.max(points[points.length - 1][0], current)], [m.left, width - m.right])
  const point = points[at], unit = sweep.unit && ` ${sweep.unit}`
  return (
    <Frame height={height} label={`Predicted failure probability as ${sweep.label} changes`}
      tip={width => point && {
        x: xFor(width)(point[0]), y: y(point[1]),
        content: <><b>{pct(point[1])} risk</b><span>{sweep.label}: {num(Math.round(point[0] * 10) / 10)}{unit}</span><span>Click to use this value</span></>,
      }}
      draw={width => {
        const x = xFor(width)
        return <>
          <GridY ticks={y.ticks(4)} y={y} m={m} width={width} format={t => `${+(t * 100).toFixed(1)}%`} />
          {x.ticks(Math.max(3, Math.floor(width / 90))).map(t => <text key={t} className="tick" x={x(t)} y={height - m.bottom + 16} textAnchor="middle">{num(t)}</text>)}
          <text className="axis" x={(m.left + width - m.right) / 2} y={height - 5} textAnchor="middle">{sweep.label}{sweep.unit && ` (${sweep.unit})`}</text>
          <Threshold value={sweep.threshold} y={y} m={m} width={width} />
          <line className="current" x1={x(current)} x2={x(current)} y1={m.top} y2={height - m.bottom} />
          <path className="curve" d={linePath(points, x, y)} />
          {point && <circle className="curve-dot" cx={x(point[0])} cy={y(point[1])} r={5} />}
          <HitArea m={m} width={width} height={height} pointer onLeave={() => setAt(-1)}
            onMove={px => setAt(nearest(points.map(([v]) => [x(v), 0]), px, 0).index)}
            onClick={() => point && onSelect(point[0])} />
        </>
      }} />
  )
}

/** Probability on a log scale against the average launch and the alert threshold. */
export function RiskScale({ probability, threshold, base, before }: {
  probability: number; threshold: number; base: number; before?: number
}) {
  const scale = scaleLog([0.005, 0.8], [0, 100]).clamp(true)
  const at = (p: number) => `${scale(p)}%`
  return (
    <div className="scale" role="img" aria-label={`Predicted risk ${pct(probability)}, average launch ${pct(base)}, alert threshold ${pct(threshold)}`}>
      <div className="scale-track">
        <i className="zone-good" style={{ width: at(base) }} />
        <i className="zone-warn" style={{ left: at(base), width: `${scale(threshold) - scale(base)}%` }} />
        <i className="zone-bad" style={{ left: at(threshold), right: 0 }} />
        {before !== undefined && <b className="marker marker-before" style={{ left: at(before) }} />}
        <b className="marker" style={{ left: at(probability) }} />
      </div>
      <div className="scale-ticks">{[0.01, 0.03, 0.1, 0.3].map(t => <span key={t} style={{ left: at(t) }}>{pct(t, 0)}</span>)}</div>
    </div>
  )
}
