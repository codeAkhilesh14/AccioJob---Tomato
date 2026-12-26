import { Component, useState, type ReactNode } from 'react'
import type { UseQueryResult } from '@tanstack/react-query'

export const Page = ({ title, actions, children }: { title: ReactNode; actions?: ReactNode; children: ReactNode }) => (
  <div className="stack"><div className="row between"><h1>{title}</h1><div className="row">{actions}</div></div>{children}</div>
)

export const Panel = ({ title, aside, children }: { title?: ReactNode; aside?: ReactNode; children: ReactNode }) => (
  <section className="panel">{title && <header><h2>{title}</h2>{aside && <div className="muted small">{aside}</div>}</header>}{children}</section>
)

export function Loaded<T>({ query, children }: { query: UseQueryResult<T, Error>; children: (data: T) => ReactNode }) {
  if (query.data !== undefined) return <>{children(query.data)}</>
  if (query.error) return <div className="note bad" role="alert">{query.error.message} <button className="plain" onClick={() => query.refetch()}>Try again</button></div>
  return <p className="muted">Loading…</p>
}

/** A crash in one page leaves the navigation usable. */
export class Boundary extends Component<{ children: ReactNode }, { error?: Error }> {
  state: { error?: Error } = {}
  static getDerivedStateFromError = (error: Error) => ({ error })
  render = () => (this.state.error ? <div className="note bad" role="alert">This page could not be shown: {this.state.error.message} <button className="plain" onClick={() => location.reload()}>Reload</button></div> : this.props.children)
}

export const Problem = ({ error }: { error?: Error | null }) => (error ? <p className="note bad wide" role="alert">{error.message}</p> : null)
export const Tag = ({ tone = '', children }: { tone?: '' | 'good' | 'warn' | 'bad'; children: ReactNode }) => <span className={`tag ${tone}`}>{children}</span>

export function Pick<T extends string | number>({ label, value, options, onChange }: { label: string; value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return <div className="seg" role="group" aria-label={label}>{options.map(([v, text]) => <button key={v} type="button" aria-pressed={v === value} onClick={() => onChange(v)}>{text}</button>)}</div>
}

export interface Column<R> { head: string; num?: boolean; cell: (row: R) => ReactNode }
export function Table<R>({ rows, columns, empty, onRow, rowKey }: { rows: R[]; columns: Column<R>[]; empty: string; onRow?: (r: R) => void; rowKey: (r: R) => string }) {
  if (!rows.length) return <p className="muted">{empty}</p>
  return (
    <div className="scroll"><table>
      <thead><tr>{columns.map((c) => <th key={c.head} className={c.num ? 'num' : ''}>{c.head}</th>)}</tr></thead>
      <tbody>{rows.map((r) => (
        <tr key={rowKey(r)} className={onRow ? 'link' : ''} tabIndex={onRow ? 0 : undefined} onClick={() => onRow?.(r)} onKeyDown={(e) => { if (e.key === 'Enter') onRow?.(r) }}>
          {columns.map((c) => <td key={c.head} className={c.num ? 'num' : ''}>{c.cell(r)}</td>)}
        </tr>
      ))}</tbody>
    </table></div>
  )
}

export interface Line { key: string; name: string; color: string }
const W = 600
const H = 180
const LEFT = 52

/** Line chart with a shared crosshair. Every value is also in the tooltip and the table view. */
export function LineChart({ points, lines, format }: { points: (Record<string, number | null> & { t: number })[]; lines: Line[]; format: (n: number) => string }) {
  const [at, setAt] = useState<number | null>(null)
  const top = niceMax(Math.max(0, ...points.flatMap((p) => lines.map((l) => p[l.key] ?? 0))))
  const x = (i: number) => LEFT + (i / Math.max(1, points.length - 1)) * (W - LEFT)
  const y = (v: number) => H - (v / top) * (H - 10)
  const day = points.length > 1 && points.at(-1)!.t - points[0].t > 36 * 3_600_000
  const time = (t: number) => new Date(t).toLocaleString('en-IN', day ? { day: 'numeric', month: 'short' } : { hour: '2-digit', minute: '2-digit', hour12: false })
  const move = (e: React.PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect()
    const i = Math.round((((e.clientX - box.left) / box.width) * W - LEFT) / (W - LEFT) * (points.length - 1))
    setAt(Math.min(points.length - 1, Math.max(0, i)))
  }
  const hover = at === null ? undefined : points[at]
  return (
    <div className="chart">
      {lines.length > 1 && <div className="legend">{lines.map((l) => <span key={l.key} style={{ '--c': l.color } as React.CSSProperties}>{l.name}</span>)}</div>}
      <svg viewBox={`0 0 ${W} ${H + 24}`} role="img" aria-label={lines.map((l) => l.name).join(' and ')} onPointerMove={move} onPointerLeave={() => setAt(null)}>
        {[0, 0.5, 1].map((f) => <g key={f}><line x1={LEFT} x2={W} y1={y(top * f)} y2={y(top * f)} stroke="var(--grid)" /><text x={LEFT - 8} y={y(top * f) + 4} textAnchor="end">{format(top * f)}</text></g>)}
        {[0, Math.floor((points.length - 1) / 2), points.length - 1].map((i, n) => <text key={n} x={x(i)} y={H + 18} textAnchor={n === 0 ? 'start' : n === 1 ? 'middle' : 'end'}>{time(points[i].t)}</text>)}
        {hover && <line x1={x(at!)} x2={x(at!)} y1={10} y2={H} stroke="var(--muted)" />}
        {lines.map((l) => runs(points, l.key).map((run) => run.length === 1
          ? <circle key={l.key + run[0]} cx={x(run[0])} cy={y(points[run[0]][l.key]!)} r="3" fill={l.color} />
          : <polyline key={l.key + run[0]} fill="none" stroke={l.color} strokeWidth="2" strokeLinejoin="round" points={run.map((i) => `${x(i)},${y(points[i][l.key]!)}`).join(' ')} />))}
        {hover && lines.map((l) => hover[l.key] !== null && <circle key={l.key} cx={x(at!)} cy={y(hover[l.key]!)} r="4" fill={l.color} stroke="var(--surface)" strokeWidth="2" />)}
      </svg>
      {hover && <div className="tip" style={at! > points.length / 2 ? { right: `${100 - (x(at!) / W) * 100 + 2}%` } : { left: `${(x(at!) / W) * 100 + 2}%` }}>
        <div className="muted">{new Date(hover.t).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false })}</div>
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
