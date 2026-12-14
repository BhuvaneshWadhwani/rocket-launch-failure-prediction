import { scaleBand, scaleLinear, scaleLog, scaleUtc, type ScaleLinear } from 'd3-scale'
import { useMemo, useState, type PointerEvent, type ReactNode } from 'react'
import { MODEL_KEYS, MODEL_LABELS, type Launch, type ModelKey, type Reports, type Sweep } from '../api'
import { VERDICTS, day, num, pct, useWidth } from '../lib'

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
          left: Math.min(Math.max(shown.x, 120), width - 120), top: shown.y,
          transform: `translate(-50%, ${shown.y > 120 ? 'calc(-100% - 14px)' : '16px'})`,
        }}>{shown.content}</div>
      )}
    </div>
  )
}

type Margin = { top: number; right: number; bottom: number; left: number }

/** Gridlines with a calibration tick where each meets the axis. */
const GridY = ({ ticks, y, m, width, format }: {
  ticks: number[]; y: (v: number) => number; m: Margin; width: number; format: (v: number) => string
}) => ticks.map(t => (
  <g key={t}>
    <line className="grid" x1={m.left} x2={width - m.right} y1={y(t)} y2={y(t)} />
    <line className="notch" x1={m.left - 6} x2={m.left} y1={y(t)} y2={y(t)} />
    <text className="tick" x={m.left - 11} y={y(t)} dy="0.34em" textAnchor="end">{format(t)}</text>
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

/** The rocket, without the payload that follows it in a launch name. */
const rocketOf = (launch: Launch) => launch.name.split(' | ')[0]

// -- Prediction vs actual ---------------------------------------------------

const BINS = 22
const CHARACTER = 6.4      // Approximate width of one label character, in pixels

/** Every prediction over time: height is predicted risk, shape is the real outcome. Failures are named. */
export function FlightRecorder({ launches, onPick }: { launches: Launch[]; onPick: (launch: Launch) => void }) {
  const [hover, setHover] = useState(-1)
  const data = useMemo(() => launches.filter(l => l.probability)
    .sort((a, b) => (a.outcome ?? 0.5) - (b.outcome ?? 0.5)), [launches])     // Failures drawn last, on top
  if (!data.length) return <p className="empty">No predictions in this range.</p>

  const height = 440, top = 16, bottom = 34, left = 54
  // Wide charts get a margin showing how the risks are distributed
  const marginFor = (width: number): Margin => ({ top, bottom, left, right: width > 760 ? 130 : 12 })
  const times = data.map(l => Date.parse(l.window_start)), risks = data.map(l => l.probability!.consensus)
  const low = Math.min(0.01, ...risks), high = Math.max(0.5, ...risks) * 1.1
  const y = scaleLog([low, high], [height - bottom, top])
  const xFor = (width: number) => scaleUtc([Math.min(...times), Math.max(...times)], [left + 12, width - marginFor(width).right - 12])
  const active = data[hover]

  const bins = Array.from({ length: BINS }, () => ({ ok: 0, failed: 0 }))
  data.forEach((l, i) => {
    if (l.outcome === null) return
    const bin = bins[Math.min(BINS - 1, Math.floor((height - bottom - y(risks[i])) / (height - bottom - top) * BINS))]
    if (l.outcome) bin.failed++
    else bin.ok++
  })
  const fullest = Math.max(...bins.map(b => b.ok + b.failed))

  return (
    <Frame height={height} label="Predicted failure probability of each launch over time, marked by actual outcome"
      tip={width => active && {
        x: xFor(width)(times[hover]), y: y(risks[hover]),
        content: <>
          <b>{active.name}</b><span>{day(active.window_start)}, {active.provider}</span>
          <span>{pct(risks[hover])} predicted risk</span><span>{VERDICTS[active.verdict!].label}</span>
        </>,
      }}
      draw={width => {
        const x = xFor(width), m = marginFor(width), edge = width - m.right
        const placed: { x: number; y: number; w: number }[] = []
        const labels = data.map((l, i) => ({ l, cx: x(times[i]), cy: y(risks[i]) })).filter(d => d.l.outcome === 1).map(d => {
          const w = rocketOf(d.l).length * CHARACTER, flip = d.cx + 14 + w > edge
          const box = { x: flip ? d.cx - 12 - w : d.cx + 12, y: d.cy, w }
          const clear = width > 760 && placed.every(p => Math.abs(p.y - box.y) > 14 || box.x > p.x + p.w + 6 || p.x > box.x + box.w + 6)
          if (clear) placed.push(box)
          return clear ? { ...d, flip } : null
        })
        const step = (height - bottom - top) / BINS
        return <>
          <GridY ticks={[0.01, 0.02, 0.05, 0.1, 0.2, 0.5].filter(t => t >= low && t <= high)} y={y} m={m} width={width} format={t => pct(t, 0)} />
          {x.ticks(Math.max(2, Math.floor(width / 120))).map(t => (
            <g key={+t}>
              <line className="notch" x1={x(t)} x2={x(t)} y1={height - bottom} y2={height - bottom + 6} />
              <text className="tick" x={x(t)} y={height - 10} textAnchor="middle">{t.toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' })} ’{String(t.getUTCFullYear()).slice(2)}</text>
            </g>
          ))}
          <rect className="alert-zone" x={left} y={top} width={edge - left} height={Math.max(0, y(data[0].threshold!) - top)} />
          <Threshold value={data[0].threshold!} y={y} m={m} width={width} />
          <g>
            {data.map((l, i) => {
              const cx = x(times[i]), cy = y(risks[i])
              if (l.outcome === 1) return <path key={l.id} className="fail-cross" d={`M${cx - 5} ${cy - 5}L${cx + 5} ${cy + 5}M${cx + 5} ${cy - 5}L${cx - 5} ${cy + 5}`} />
              return <circle key={l.id} className={l.outcome === null ? 'dot-pending' : 'dot-ok'} cx={cx} cy={cy} r={l.outcome === null ? 4.5 : 2.6} />
            })}
            {labels.map(d => d && <text key={d.l.id} className="fail-label" x={d.flip ? d.cx - 12 : d.cx + 12} y={d.cy} dy="0.34em" textAnchor={d.flip ? 'end' : 'start'}>{rocketOf(d.l)}</text>)}
          </g>
          {width > 760 && bins.map((b, i) => {
            const scale = 92 / fullest, at = height - bottom - (i + 1) * step
            return (
              <g key={i}>
                <rect className="bin-ok" x={edge + 18} y={at + 1} width={b.ok * scale} height={step - 2} />
                <rect className="bin-fail" x={edge + 18 + b.ok * scale + (b.ok ? 2 : 0)} y={at + 1} width={b.failed * scale} height={step - 2} />
              </g>
            )
          })}
          {width > 760 && <text className="tick" x={edge + 18} y={height - 10}>Distribution</text>}
          {active && <path className="reticle" d={reticle(x(times[hover]), y(risks[hover]))} />}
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

/** Four corner brackets around a point. */
const reticle = (x: number, y: number, r = 11) =>
  [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => `M${x + a * r} ${y + b * (r - 6)}V${y + b * r}H${x + a * (r - 6)}`).join('')

// -- Upcoming launches ------------------------------------------------------

const LANE = 46

/** Upcoming launches on a countdown scale, with labels stacked in lanes so none overlap. */
export function Manifest({ launches, onPick }: { launches: Launch[]; onPick: (launch: Launch) => void }) {
  const [ref, width] = useWidth<HTMLDivElement>()
  const now = Date.now(), days = (l: Launch) => (Date.parse(l.window_start) - now) / 864e5
  const end = Math.ceil(Math.max(1, ...launches.map(days))) + 0.5
  const x = scaleLinear([0, end], [0, width])
  const laneEnds: number[] = []
  const items = launches.map(l => {
    const at = x(days(l)), w = Math.max(rocketOf(l).length * 7.4, 92) + 22, flip = at + w > width
    const from = flip ? at - w : at
    let lane = laneEnds.findIndex(edge => edge < from)
    if (lane < 0) lane = laneEnds.length
    laneEnds[lane] = from + w
    return { l, at, lane, flip }
  })
  const depth = laneEnds.length * LANE
  return (
    <div ref={ref}>
      {width > 720
        ? (
          <div className="manifest" style={{ height: depth + 34 }}>
            <div className="manifest-scale">
              {Array.from({ length: Math.floor(end) + 1 }, (_, d) => <span key={d} style={{ left: x(d) }}>{d === 0 ? 'Now' : `T−${d}d`}</span>)}
            </div>
            {items.map(({ l, at, lane, flip }) => (
              <button key={l.id} type="button" className={`${flip ? 'flip' : ''} ${l.flagged ? 'alert' : ''}`} style={{ left: at, height: (lane + 1) * LANE - 4, zIndex: 20 - lane }} onClick={() => onPick(l)} title={l.name}>
                <span>{rocketOf(l)}<b>{pct(l.probability!.consensus)}{l.flagged && ' alert'}</b></span>
              </button>
            ))}
          </div>
        )
        : (
          <ul className="manifest-list">{launches.map(l => (
            <li key={l.id}><button type="button" onClick={() => onPick(l)}><span className="mono">{day(l.window_start).slice(0, 6)}</span><span>{l.name}</span><b className={`mono ${l.flagged ? 'alert' : ''}`}>{pct(l.probability!.consensus)}</b></button></li>
          ))}</ul>
        )}
    </div>
  )
}

// -- Launches per year ------------------------------------------------------

/** Launch volume per year, with failures at the base of each bar and their share printed below. */
export function YearBars({ rows, height = 300 }: { rows: { year: string; success: number; failure: number }[]; height?: number }) {
  const [hover, setHover] = useState(-1)
  const m = { top: 14, right: 0, bottom: 46, left: 50 }
  const y = scaleLinear([0, Math.max(1, ...rows.map(r => r.success + r.failure))], [height - m.bottom, m.top]).nice(4)
  const xFor = (width: number) => scaleBand(rows.map(r => r.year), [m.left, width - m.right]).paddingInner(0.42).paddingOuter(0.2)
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
        const x = xFor(width), bar = Math.min(x.bandwidth(), 40)
        return <>
          <GridY ticks={y.ticks(4).filter(Number.isInteger)} y={y} m={m} width={width} format={num} />
          {rows.map((r, i) => {
            const at = x(r.year)! + (x.bandwidth() - bar) / 2, total = r.success + r.failure
            const failTop = y(r.failure), gap = r.failure && r.success ? 2 : 0, show = x.step() > 38 || i % 2 === 0
            return (
              <g key={r.year} className={hover >= 0 && hover !== i ? 'faded' : ''}>
                <rect className="bar-ok" x={at} y={y(total)} width={bar} height={Math.max(0, failTop - gap - y(total))} />
                <rect className="bar-fail" x={at} y={failTop} width={bar} height={y(0) - failTop} />
                {show && <text className="tick" x={at + bar / 2} y={height - 26} textAnchor="middle">{x.step() < 44 ? `’${r.year.slice(2)}` : r.year}</text>}
                {show && <text className="tick tick-fail" x={at + bar / 2} y={height - 8} textAnchor="middle">{pct(r.failure / total, 0)}</text>}
                <rect className="hit" x={at - (x.step() - bar) / 2} y={0} width={x.step()} height={height}
                  onPointerEnter={() => setHover(i)} onPointerLeave={() => setHover(-1)} />
              </g>
            )
          })}
        </>
      }} />
  )
}

// -- Model curves -----------------------------------------------------------

/** ROC or precision-recall curves with the selected model emphasised. */
export function CurveChart({ reports, kind, selected, base }: {
  reports: Reports; kind: 'roc' | 'pr'; selected: ModelKey; base: number
}) {
  const [at, setAt] = useState(-1)
  const height = 380, m = { top: 12, right: 6, bottom: 48, left: 54 }
  const y = scaleLinear([0, 1], [height - m.bottom, m.top])
  const xFor = (width: number) => scaleLinear([0, 1], [m.left, width - m.right])
  const points = reports[selected].curves[kind], point = points[at]
  const names = kind === 'roc' ? ['False positive rate', 'True positive rate'] : ['Recall', 'Precision']
  const { confusion: c } = reports[selected]
  // Where the chosen alert threshold puts this model on its own curve
  const recall = c.tp / (c.tp + c.fn)
  const operating: [number, number] = kind === 'roc' ? [c.fp / (c.fp + c.tn), recall] : [recall, c.tp / Math.max(1, c.tp + c.fp)]
  return (
    <div>
      <Frame height={height} label={`${kind === 'roc' ? 'ROC' : 'Precision-recall'} curves for all models, ${MODEL_LABELS[selected]} highlighted`}
        tip={width => point && {
          x: xFor(width)(point[0]), y: y(point[1]),
          content: <><b>{MODEL_LABELS[selected]}</b><span>{names[0]} {pct(point[0], 0)}</span><span>{names[1]} {pct(point[1], 0)}</span></>,
        }}
        draw={width => {
          const x = xFor(width), marks = [0, 0.2, 0.4, 0.6, 0.8, 1]
          return <>
            <GridY ticks={marks} y={y} m={m} width={width} format={t => t.toFixed(1)} />
            {marks.map(t => (
              <g key={t}>
                <line className="grid" x1={x(t)} x2={x(t)} y1={m.top} y2={height - m.bottom} />
                <text className="tick" x={x(t)} y={height - m.bottom + 18} textAnchor={t === 1 ? 'end' : 'middle'}>{t.toFixed(1)}</text>
              </g>
            ))}
            <text className="axis" x={width - m.right} y={height - 6} textAnchor="end">{names[0]}</text>
            <line className="reference" x1={x(0)} x2={x(1)} y1={y(kind === 'roc' ? 0 : base)} y2={y(kind === 'roc' ? 1 : base)} />
            {MODEL_KEYS.filter(k => k !== selected).map(k => <path key={k} className="curve-muted" d={linePath(reports[k].curves[kind], x, y)} />)}
            <path className="curve" d={linePath(points, x, y)} />
            <path className="operating" d={reticle(x(operating[0]), y(operating[1]), 10)} />
            {point && <circle className="curve-dot" cx={x(point[0])} cy={y(point[1])} r={4.5} />}
            <HitArea m={m} width={width} height={height} onLeave={() => setAt(-1)}
              onMove={(px, py) => setAt(nearest(points.map(([a, b]) => [x(a), y(b)]), px, py).index)} />
          </>
        }} />
      <p className="key">
        <span><i className="key-line key-accent" />{MODEL_LABELS[selected]}</span>
        <span><i className="key-line" />Other models</span>
        <span><i className="key-bracket" />At the alert threshold</span>
        <span><i className="key-line key-faint" />{kind === 'roc' ? 'Random guessing' : `Always alert (${pct(base)})`}</span>
      </p>
    </div>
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
    <p className="key">
      <span><i className="key-line key-accent" />Consensus risk</span>
      <ThresholdKey value={sweep.threshold} />
      <span><i className="key-current" />Current value</span>
    </p>
  </>
}

function SweepBars({ sweep, current, onSelect }: { sweep: Sweep; current: string | number; onSelect: (value: string | number) => void }) {
  const rows = [...sweep.points].sort((a, b) => b.probability - a.probability)
  return (
    <ul className="sweep-bars">
      {rows.map(r => (
        <li key={r.value}>
          <button type="button" aria-pressed={r.value === current} onClick={() => onSelect(r.value)}>
            <span>{r.value}</span>
            <span className="track"><i style={{ width: `${r.probability / rows[0].probability * 100}%` }} /></span>
            <span className="mono">{pct(r.probability)}</span>
          </button>
        </li>
      ))}
    </ul>
  )
}

function SweepLine({ sweep, current, onSelect }: { sweep: Sweep; current: number; onSelect: (value: number) => void }) {
  const [at, setAt] = useState(-1)
  const height = 290, m = { top: 16, right: 6, bottom: 48, left: 54 }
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
          {x.ticks(Math.max(3, Math.floor(width / 90))).map(t => (
            <g key={t}>
              <line className="notch" x1={x(t)} x2={x(t)} y1={height - m.bottom} y2={height - m.bottom + 6} />
              <text className="tick" x={x(t)} y={height - m.bottom + 20} textAnchor="middle">{num(t)}</text>
            </g>
          ))}
          <text className="axis" x={width - m.right} y={height - 5} textAnchor="end">{sweep.label}{sweep.unit && ` (${sweep.unit})`}</text>
          <Threshold value={sweep.threshold} y={y} m={m} width={width} />
          <line className="current" x1={x(current)} x2={x(current)} y1={m.top} y2={height - m.bottom} />
          <path className="curve" d={linePath(points, x, y)} />
          {point && <circle className="curve-dot" cx={x(point[0])} cy={y(point[1])} r={4.5} />}
          <HitArea m={m} width={width} height={height} pointer onLeave={() => setAt(-1)}
            onMove={px => setAt(nearest(points.map(([v]) => [x(v), 0]), px, 0).index)}
            onClick={() => point && onSelect(point[0])} />
        </>
      }} />
  )
}
