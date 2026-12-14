import { geoEquirectangular, geoGraticule, geoOrthographic, geoPath } from 'd3-geo'
import { useMemo, useState } from 'react'
import { feature } from 'topojson-client'
import type { GeometryCollection, Topology } from 'topojson-specification'
import atlas from 'world-atlas/land-110m.json'
import type { Launch } from '../api'
import { coordinates, failureRate, groupBy, num, pct, useWidth } from '../lib'

const topology = atlas as unknown as Topology<{ land: GeometryCollection }>
const LAND = feature(topology, topology.objects.land)
const GRATICULE = geoGraticule().step([15, 15])()

interface Site { name: string; latitude: number; longitude: number; n: number; failures: number; rate: number }

/** Launch sites at the position of their first pad, with their record. */
function sitesOf(launches: Launch[]): Site[] {
  return [...groupBy(launches, l => l.site)].map(([name, items]) =>
    ({ name, latitude: items[0].latitude, longitude: items[0].longitude, ...failureRate(items) }))
}

/** The Earth as seen above one launch pad, inside a calibrated bezel. */
export function Globe({ launches, target }: { launches: Launch[]; target: Launch }) {
  const size = 600, centre = size / 2, radius = 248
  const { longitude, latitude } = target
  const drawing = useMemo(() => {
    // Tilted slightly so the pad sits above centre and more of the globe shows
    const projection = geoOrthographic().rotate([-longitude - 14, -latitude + 16]).scale(radius).translate([centre, centre]).clipAngle(90)
    const path = geoPath(projection)
    return {
      land: path(LAND)!, graticule: path(GRATICULE)!, pad: projection([longitude, latitude])!,
      sites: sitesOf(launches).map(s => path({ type: 'Point', coordinates: [s.longitude, s.latitude] })).filter(Boolean) as string[],
    }
  }, [launches, longitude, latitude])
  const [x, y] = drawing.pad
  return (
    <svg className="globe" viewBox={`0 0 ${size} ${size}`} role="img" aria-label={`Globe centred near ${target.pad}, ${target.site}, at ${coordinates(latitude, longitude)}`}>
      {Array.from({ length: 180 }, (_, i) => {
        const length = i % 15 === 0 ? 18 : i % 5 === 0 ? 11 : 5
        return <line key={i} className={i % 15 === 0 ? 'bezel-major' : 'bezel'} x1={centre} x2={centre} y1={centre - radius - 12} y2={centre - radius - 12 - length} transform={`rotate(${i * 2} ${centre} ${centre})`} />
      })}
      <circle className="sphere" cx={centre} cy={centre} r={radius} />
      <path className="graticule" d={drawing.graticule} />
      <path className="land" d={drawing.land} />
      {drawing.sites.map(d => <path key={d} className="site" d={d} />)}
      <g className="crosshair">
        <path d={`M${x} 0V${y - 16}M${x} ${y + 16}V${size}M0 ${y}H${x - 16}M${x + 16} ${y}H${size}`} />
        <circle cx={x} cy={y} r={16} /><path className="crosshair-core" d={`M${x} ${y - 6}L${x + 4} ${y}L${x} ${y + 6}L${x - 4} ${y}Z`} />
      </g>
    </svg>
  )
}

/** Every launch site, sized by launches flown. Select one to filter by it. */
export function SiteMap({ launches, selected, onSelect }: { launches: Launch[]; selected: string | null; onSelect: (site: string | null) => void }) {
  const [ref, width] = useWidth<HTMLDivElement>()
  const [hover, setHover] = useState<Site | null>(null)
  const height = Math.max(190, Math.round(width * 0.4))
  const { land, graticule, project } = useMemo(() => {
    const projection = geoEquirectangular().scale(Math.max(width, 100) / (2 * Math.PI)).translate([width / 2, height * 0.58])
    const path = geoPath(projection)
    return { land: path(LAND)!, graticule: path(GRATICULE)!, project: (s: Site) => projection([s.longitude, s.latitude])! }
  }, [width, height])
  // Large sites first, so small neighbours stay reachable on top
  const sites = useMemo(() => sitesOf(launches).sort((a, b) => b.n - a.n), [launches])
  const size = (s: Site) => Math.max(2.5, Math.sqrt(s.n) * width / 1150)
  const shown = hover && project(hover)
  return (
    <div className="chart map" ref={ref} style={{ height }}>
      {width > 0 && (
        <svg width={width} height={height} role="group" aria-label="Launch sites by number of launches">
          <path className="graticule" d={graticule} /><path className="land" d={land} />
          {[-60, -30, 0, 30, 60].map(v => {
            const y = height * 0.58 - v * width / 360
            return y > 12 && y < height - 4 && <text key={v} className="tick" x={4} y={y - 4}>{v === 0 ? '0°' : `${Math.abs(v)}°${v > 0 ? 'N' : 'S'}`}</text>
          })}
          {sites.map(s => {
            const [x, y] = project(s), r = size(s), on = selected === s.name
            return (
              <g key={s.name} className={`map-site ${on ? 'on' : ''}`} role="button" tabIndex={0} aria-pressed={on}
                aria-label={`${s.name}: ${s.n} launches, ${s.failures} failed`}
                onClick={() => onSelect(on ? null : s.name)}
                onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(on ? null : s.name) } }}
                onPointerEnter={() => setHover(s)} onPointerLeave={() => setHover(null)} onFocus={() => setHover(s)} onBlur={() => setHover(null)}>
                <circle className="hit" cx={x} cy={y} r={Math.max(r, 9)} />
                <circle className="map-disc" cx={x} cy={y} r={r} />
                {s.failures > 0 && <circle className="map-fail" cx={x} cy={y} r={Math.max(1.4, Math.sqrt(s.failures) * width / 1150)} />}
              </g>
            )
          })}
        </svg>
      )}
      {hover && shown && (
        <div className="tip" style={{ left: Math.min(Math.max(shown[0], 120), width - 120), top: shown[1], transform: `translate(-50%, ${shown[1] > 120 ? 'calc(-100% - 18px)' : '18px'})` }}>
          <b>{hover.name}</b><span>{coordinates(hover.latitude, hover.longitude)}</span>
          <span>{num(hover.n)} launches, {hover.failures} failed{hover.n > 0 && ` (${pct(hover.rate)})`}</span>
        </div>
      )}
    </div>
  )
}
