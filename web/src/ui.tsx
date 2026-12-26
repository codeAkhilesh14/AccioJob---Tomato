import { Component, useEffect, type ReactNode } from 'react'
import type { UseQueryResult } from '@tanstack/react-query'
import { Link } from 'wouter'
import { Logo } from './brand.tsx'

export function Page({ title, name, about, back, actions, children }: { title: ReactNode; name?: string; about?: ReactNode; back?: [href: string, text: string]; actions?: ReactNode; children: ReactNode }) {
  const tab = name ?? (typeof title === 'string' ? title : '')
  useEffect(() => { document.title = tab ? `${tab} · Tomato AI` : 'Tomato AI' }, [tab])
  return (
    <div className="stack">
      <div className="page-head"><div>{back && <Link className="back" href={back[0]}>{back[1]}</Link>}<h1>{title}</h1>{about && <p className="muted">{about}</p>}</div>{actions && <div className="row">{actions}</div>}</div>
      {children}
    </div>
  )
}

export const Panel = ({ title, aside, children }: { title?: ReactNode; aside?: ReactNode; children: ReactNode }) => (
  <section className="panel">{title && <header><h2>{title}</h2>{aside && <div className="aside">{aside}</div>}</header>}{children}</section>
)

/** A settings group: what it is on the left, the fields on the right. */
export const Section = ({ title, help, children }: { title: string; help: ReactNode; children: ReactNode }) => (
  <div className="section"><div><h3>{title}</h3><p className="hint">{help}</p></div><div className="form">{children}</div></div>
)

export function Loaded<T>({ query, children }: { query: UseQueryResult<T, Error>; children: (data: T) => ReactNode }) {
  if (query.data !== undefined) return <>{children(query.data)}</>
  if (query.error) return <div className="note bad" role="alert">{query.error.message} <button className="plain" onClick={() => query.refetch()}>Try again</button></div>
  return <div className="skeleton" role="status" aria-label="Loading"><i /><i /><i /></div>
}

/** A crash in one page leaves the navigation usable. */
export class Boundary extends Component<{ children: ReactNode }, { error?: Error }> {
  state: { error?: Error } = {}
  static getDerivedStateFromError = (error: Error) => ({ error })
  render = () => (this.state.error ? <div className="note bad" role="alert">This page could not be shown: {this.state.error.message} <button className="plain" onClick={() => location.reload()}>Reload</button></div> : this.props.children)
}

type Tone = '' | 'good' | 'warn' | 'bad'
export const Problem = ({ error }: { error?: Error | null }) => (error ? <p className="note bad wide" role="alert">{error.message}</p> : null)
export const Empty = ({ children }: { children: ReactNode }) => <div className="empty"><Logo size={36} /><p>{children}</p></div>
export const Tag = ({ tone = '', children }: { tone?: Tone; children: ReactNode }) => <span className={`tag ${tone}`}>{children}</span>
export const Meter = ({ value, max, tone = '' }: { value: number; max: number; tone?: Tone }) => <div className={`meter ${tone}`} aria-hidden="true"><i style={{ width: `${max && value ? Math.min(100, Math.max(1, (value / max) * 100)) : 0}%` }} /></div>

export function Pick<T extends string | number>({ label, value, options, onChange }: { label: string; value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return <div className="seg" role="group" aria-label={label}>{options.map(([v, text]) => <button key={v} type="button" aria-pressed={v === value} onClick={() => onChange(v)}>{text}</button>)}</div>
}

/** Marks `[REDACTED_…]` in stored text and `{{variables}}` in templates. */
export const Marked = ({ text }: { text: string }) => <>{text.split(/(\[REDACTED_\w+\]|\{\{\s*\w+\s*\}\})/).map((part, i) => (i % 2 ? <mark key={i}>{part}</mark> : part))}</>

export interface Column<R> { head: string; num?: boolean; cell: (row: R) => ReactNode }
export function Table<R>({ rows, columns, empty, onRow, rowKey }: { rows: R[]; columns: Column<R>[]; empty: string; onRow?: (r: R) => void; rowKey: (r: R) => string }) {
  if (!rows.length) return <Empty>{empty}</Empty>
  return (
    <div className="scroll"><table>
      <thead><tr>{columns.map((c, i) => <th key={i} className={c.num ? 'num' : ''}>{c.head}</th>)}</tr></thead>
      <tbody>{rows.map((r) => (
        <tr key={rowKey(r)} className={onRow ? 'link' : ''} tabIndex={onRow ? 0 : undefined} onClick={() => onRow?.(r)} onKeyDown={(e) => { if (e.key === 'Enter') onRow?.(r) }}>
          {columns.map((c, i) => <td key={i} className={c.num ? 'num' : ''}>{c.cell(r)}</td>)}
        </tr>
      ))}</tbody>
    </table></div>
  )
}
