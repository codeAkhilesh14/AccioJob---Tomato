import { useEffect, useRef, useState } from 'react'
import { Link } from 'wouter'
import { count, useGet, useSend } from '../api.ts'
import { Loaded, Page, Panel, Problem, Tag } from '../ui.tsx'

interface Turn { me?: string; reply?: string; steps?: { tool: string; args: unknown; result: any }[] }
const EXAMPLES = ['Order TMT-1001 came almost an hour late', 'TMT-1002 mein garlic bread nahi tha', 'TMT-1003 ka khana kharab tha, poora refund chahiye', 'TMT-1004 was cold']

export function Agent() {
  const [turns, setTurns] = useState<Turn[]>([])
  const [text, setText] = useState('')
  const [session, setSession] = useState<string>()
  const box = useRef<HTMLInputElement>(null)
  const end = useRef<HTMLDivElement>(null)
  const chat = useSend((r) => { setSession(r.session_id); setTurns((t) => [...t, r]) })
  const reset = useSend(() => { setTurns([]); setSession(undefined) })
  useEffect(() => { void end.current?.scrollIntoView({ block: 'nearest' }) }, [turns, chat.isPending])
  const ask = (message: string) => {
    if (!message.trim() || chat.isPending) return
    setTurns((t) => [...t, { me: message }])
    setText('')
    chat.mutate(['POST', '/api/agent/chat', { message, session_id: session }])
  }
  return (
    <Page title="Refund agent" about="A support agent that reaches models only through this gateway. The model picks the tools. Code decides the amount." actions={<>{session && <Link className="btn" href={`/traces?group_id=${session}`}>See this chat's traces</Link>}<button onClick={() => reset.mutate(['POST', '/api/agent/reset'])}>Reset demo</button></>}>
      <div className="lead">
        <Panel>
          <div className="stack">
            <div className="chat" aria-live="polite">
              {!turns.length && <div className="stack" style={{ gap: 10, justifyItems: 'start' }}><h2>What went wrong?</h2><p className="muted">Describe a problem with one of the orders, in English, Hindi or Hinglish.</p>{EXAMPLES.map((e) => <button key={e} style={{ textAlign: 'left' }} onClick={() => ask(e)}>{e}</button>)}</div>}
              {turns.map((t, i) => t.me ? <div key={i} className="msg me">{t.me}</div> : (
                <div key={i} className="stack" style={{ gap: 8 }}>
                  {!!t.steps?.length && <div className="steps">{t.steps.map((s, n) => <details key={n}><summary><code>{s.tool}</code> <span className="muted">{outcome(s.result)}</span></summary><pre>{JSON.stringify({ args: s.args, result: s.result }, null, 2)}</pre></details>)}</div>}
                  <div className="msg">{t.reply}</div>
                </div>
              ))}
              {chat.isPending && <p className="muted">Working on it…</p>}
              <div ref={end} />
            </div>
            <Problem error={chat.error} />
            <form className="inline" onSubmit={(e) => { e.preventDefault(); ask(text) }}>
              <input ref={box} aria-label="Message" placeholder="What went wrong with your order?" maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} /><button className="primary" disabled={chat.isPending || !text.trim()}>Send</button>
            </form>
          </div>
        </Panel>
        <Panel title="Orders" aside="Mock database"><Loaded query={useGet<any[]>('/api/agent/orders')}>{(orders) => (
          <div className="orders">{orders.map((o) => <button key={o.id} className="order" title="Write about this order" onClick={() => { setText(`Order ${o.id} `); box.current?.focus() }}>
            <span className="name">{o.items.map((i: any) => i.name).join(', ')}</span><strong className="num">₹{count(o.total_inr)}</strong>
            <span className="muted small"><code>{o.id}</code> {o.delivered_hours_ago === null ? 'on its way' : `delivered ${o.delivered_hours_ago} h ago`}{o.minutes_late > 0 && `, ${o.minutes_late} min late`}</span>
            <span>{o.refunded_inr ? <Tag tone="good">₹{o.refunded_inr} refunded</Tag> : o.escalated && <Tag tone="warn">with a human</Tag>}</span>
          </button>)}</div>
        )}</Loaded></Panel>
      </div>
    </Page>
  )
}

const outcome = (r: any) => (r.refunded ? `refunded ₹${r.amount_inr}` : r.decision ? `${r.decision}${r.amount_inr ? ` ₹${r.amount_inr}` : ''}` : r.escalated ? 'sent to a human' : r.error ?? r.why ?? r.restaurant ?? '')
