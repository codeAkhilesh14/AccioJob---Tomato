import { useEffect, useRef, useState } from 'react'
import { count } from './api.ts'
import { Logo } from './brand.tsx'

/** Charts are drawn at their real width, so text keeps its size on every screen. */
function useWidth() {
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const seen = new ResizeObserver(([e]) => setWidth(Math.round(e.contentRect.width)))
    seen.observe(ref.current!)
    return () => seen.disconnect()
  }, [])
  return [ref, width] as const
}

export interface Line { key: string; name: string; color: string }
const H = 190
const LEFT = 58

/** Line chart with a shared crosshair and a tooltip. */
export function LineChart({ points, lines, format }: { points: (Record<string, number | null> & { t: number })[]; lines: Line[]; format: (n: number) => string }) {
  const [ref, W] = useWidth()
  const [at, setAt] = useState<number | null>(null)
  const top = niceMax(Math.max(0, ...points.flatMap((p) => lines.map((l) => p[l.key] ?? 0))))
  const x = (i: number) => LEFT + (i / Math.max(1, points.length - 1)) * (W - LEFT - 6)
  const y = (v: number) => H - (v / top) * (H - 10)
  const day = points.length > 1 && points.at(-1)!.t - points[0].t > 36 * 3_600_000
  const time = (t: number) => new Date(t).toLocaleString('en-IN', day ? { day: 'numeric', month: 'short' } : { hour: '2-digit', minute: '2-digit', hour12: false })
  const move = (e: React.PointerEvent<SVGSVGElement>) => {
    const i = Math.round(((e.clientX - e.currentTarget.getBoundingClientRect().left - LEFT) / (W - LEFT - 6)) * (points.length - 1))
    setAt(Math.min(points.length - 1, Math.max(0, i)))
  }
  const hover = at === null ? undefined : points[at]
  return (
    <div className="chart" ref={ref}>
      <div className="legend">{lines.map((l) => <span key={l.key} style={{ '--c': l.color } as React.CSSProperties}>{l.name}</span>)}</div>
      {W > 0 && points.length > 0 && <svg height={H + 26} role="img" aria-label={`${lines.map((l) => l.name).join(' and ')} over time`} onPointerMove={move} onPointerDown={move} onPointerLeave={() => setAt(null)}>
        {[0, 0.5, 1].map((f) => <g key={f}><line x1={LEFT} x2={W} y1={y(top * f)} y2={y(top * f)} stroke="var(--grid)" /><text x={LEFT - 10} y={y(top * f) + 4} textAnchor="end">{format(top * f)}</text></g>)}
        {[0, Math.floor((points.length - 1) / 2), points.length - 1].map((i, n) => <text key={n} x={n === 2 ? W : x(i)} y={H + 21} textAnchor={n === 0 ? 'start' : n === 1 ? 'middle' : 'end'}>{time(points[i].t)}</text>)}
        {hover && <line x1={x(at!)} x2={x(at!)} y1={10} y2={H} stroke="var(--muted)" strokeDasharray="3 3" />}
        {lines.map((l) => runs(points, l.key).map((run) => run.length === 1
          ? <circle key={l.key + run[0]} cx={x(run[0])} cy={y(points[run[0]][l.key]!)} r="4" fill={l.color} />
          : <polyline key={l.key + run[0]} fill="none" stroke={l.color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" points={run.map((i) => `${x(i)},${y(points[i][l.key]!)}`).join(' ')} />))}
        {hover && lines.map((l) => hover[l.key] !== null && <circle key={l.key} cx={x(at!)} cy={y(hover[l.key]!)} r="5" fill={l.color} stroke="var(--surface)" strokeWidth="2" />)}
      </svg>}
      {hover && <div className="tip" style={at! > points.length / 2 ? { right: W - x(at!) + 12 } : { left: x(at!) + 12 }}>
        {new Date(hover.t).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false })}
        {lines.map((l) => <div key={l.key}><strong>{hover[l.key] === null ? 'no data' : format(hover[l.key]!)}</strong> {l.name}</div>)}
      </div>}
    </div>
  )
}

/** Splits a series at empty points, so a quiet hour shows as a gap and not as zero latency. */
function runs(points: Record<string, number | null>[], key: string) {
  const out: number[][] = []
  points.forEach((p, i) => { if (p[key] !== null) (i && points[i - 1][key] !== null ? out.at(-1)! : (out.push([]), out.at(-1)!)).push(i) })
  return out
}

function niceMax(v: number) {
  if (v <= 0) return 1
  const unit = 10 ** Math.floor(Math.log10(v))
  return [1, 2, 4, 5, 10].map((m) => m * unit).find((m) => m >= v)!
}

export interface Stop { name: string; n: number; color?: string }
const BODY = 170
const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s)

/** Where requests came from and who answered them. Ribbon width is the number of requests. */
export function Flow({ from, to }: { from: Stop[]; to: Stop[] }) {
  const [ref, W] = useWidth()
  const wide = W > 680
  const edge = wide ? 200 : 0
  const logo = wide ? 68 : 44
  const total = Math.max(1, from.reduce((n, s) => n + s.n, 0))
  const column = (stops: Stop[]) => {
    const rows = stops.map((s) => { const h = Math.max(3, (s.n / total) * BODY); return { ...s, h, slot: wide ? Math.max(46, h + 16) : h + 34 } })
    return { rows, slots: rows.reduce((n, r) => n + r.slot, 0), body: rows.reduce((n, r) => n + r.h, 0) }
  }
  const left = column(from)
  const right = column(to)
  const height = Math.max(left.slots, right.slots, 150)
  const mid = W / 2
  const side = (c: ReturnType<typeof column>, dir: 1 | -1) => {
    let slot = (height - c.slots) / 2
    let gate = (height - c.body) / 2
    const x0 = dir === 1 ? edge : W - edge
    const x1 = mid - dir * 8
    const bend = (x0 + x1) / 2
    return c.rows.map((r) => {
      const y = wide ? slot + r.slot / 2 : slot + 24 + r.h / 2
      const g = gate + r.h / 2
      slot += r.slot
      gate += r.h
      const color = r.color ?? '#2fa877'
      const text = wide ? { x: x0 - dir * 14, textAnchor: dir === 1 ? 'end' : 'start' } as const : { x: x0, textAnchor: dir === 1 ? 'start' : 'end' } as const
      const line = [`M${x0},${y}`, `C${bend},${y} ${bend},${g} ${x1},${g}`].join(' ')
      return <g key={r.name}><title>{`${r.name}: ${count(r.n)} requests`}</title>
        <path className="ribbon" fill={color} d={`M${x0},${y - r.h / 2} C${bend},${y - r.h / 2} ${bend},${g - r.h / 2} ${x1},${g - r.h / 2} V${g + r.h / 2} C${bend},${g + r.h / 2} ${bend},${y + r.h / 2} ${x0},${y + r.h / 2} Z`} />
        <path className="pulse" stroke={color} d={line} style={dir === -1 ? { animationDirection: 'reverse' } : undefined} />
        <rect x={dir === 1 ? x0 : x0 - 4} y={y - r.h / 2} width="4" height={r.h} rx="1.5" fill={color} />
        {wide ? <><text {...text} y={y - 2}>{cut(r.name, 24)}</text><text {...text} className="n" y={y + 16}>{count(r.n)}</text></>
          : <text {...text} y={y - r.h / 2 - 7}>{cut(r.name, Math.floor(W / 25))} <tspan fill="var(--on-vine-muted)" fontWeight="420">{count(r.n)}</tspan></text>}
      </g>
    })
  }
  const spine = Math.max(left.body, right.body)
  return <div className="flow" ref={ref}>{W > 0 && <svg height={height} role="img" aria-label={`Requests from ${from.map((s) => `${s.name} ${s.n}`).join(', ')}, answered by ${to.map((s) => `${s.name} ${s.n}`).join(', ')}`}>
    {side(left, 1)}{side(right, -1)}
    <rect x={mid - 8} y={(height - spine) / 2} width="16" height={spine} rx="4" fill="#e9f3eb" />
    <g transform={`translate(${mid - logo / 2} ${height / 2 - logo / 2})`}><Logo size={logo} /></g>
  </svg>}</div>
}
