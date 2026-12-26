import { useEffect, useRef, useState } from 'react'
import { Link } from 'wouter'
import { useGet, useSend } from '../api.ts'
import { Loaded, Page, Panel, Problem, Table, Tag } from '../ui.tsx'

interface Turn { me?: string; reply?: string; steps?: { tool: string; args: unknown; result: any }[] }
const EXAMPLES = ['Order TMT-1001 came almost an hour late', 'TMT-1002 mein garlic bread nahi tha', 'TMT-1003 ka khana kharab tha, poora refund chahiye', 'TMT-1004 was cold']

export function Agent() {
  const [turns, setTurns] = useState<Turn[]>([])
  const [text, setText] = useState('')
  const [session, setSession] = useState<string>()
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
    <Page title="Refund agent" actions={<>{session && <Link href={`/traces?group_id=${session}`}>See this chat's traces</Link>}<button onClick={() => reset.mutate(['POST', '/api/agent/reset'])}>Reset demo</button></>}>
      <div className="cols">
        <Panel title="Chat" aside="Every model call goes through the gateway">
          <div className="stack">
            <div className="chat" aria-live="polite">
              {!turns.length && <div className="stack" style={{ gap: 8, justifyItems: 'start' }}><p className="muted">Describe a problem with one of the orders, in English, Hindi or Hinglish.</p>{EXAMPLES.map((e) => <button key={e} onClick={() => ask(e)}>{e}</button>)}</div>}
              {turns.map((t, i) => t.me ? <div key={i} className="msg me">{t.me}</div> : (
                <div key={i} className="stack" style={{ gap: 8 }}>
                  {!!t.steps?.length && <div className="steps small">{t.steps.map((s, n) => <details key={n}><summary><code>{s.tool}</code> <span className="muted">{outcome(s.result)}</span></summary><pre>{JSON.stringify({ args: s.args, result: s.result }, null, 2)}</pre></details>)}</div>}
                  <div className="msg">{t.reply}</div>
                </div>
              ))}
              {chat.isPending && <p className="muted">Working on it…</p>}
              <div ref={end} />
            </div>
            <Problem error={chat.error} />
            <form className="row" style={{ flexWrap: 'nowrap' }} onSubmit={(e) => { e.preventDefault(); ask(text) }}>
              <input aria-label="Message" placeholder="What went wrong with your order?" maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} /><button className="primary" disabled={chat.isPending || !text.trim()}>Send</button>
            </form>
          </div>
        </Panel>
        <Panel title="Orders" aside="Mock database"><Loaded query={useGet<any[]>('/api/agent/orders')}>{(orders) => (
          <Table rows={orders} rowKey={(o) => o.id} empty="No orders." columns={[
            { head: 'Order', cell: (o) => <code>{o.id}</code> }, { head: 'Items', cell: (o) => <>{o.items.map((i: any) => i.name).join(', ')}<div className="muted small">{o.delivered_hours_ago === null ? 'on its way' : `delivered ${o.delivered_hours_ago} h ago`}{o.minutes_late > 0 && `, ${o.minutes_late} min late`}</div></> },
            { head: 'Total', num: true, cell: (o) => `₹${o.total_inr}` },
            { head: 'Refund', cell: (o) => (o.refunded_inr ? <Tag tone="good">₹{o.refunded_inr} refunded</Tag> : o.escalated ? <Tag tone="warn">with a human</Tag> : <span className="muted">none</span>) },
          ]} />
        )}</Loaded></Panel>
      </div>
    </Page>
  )
}

const outcome = (r: any) => (r.refunded ? `refunded ₹${r.amount_inr}` : r.decision ? `${r.decision}${r.amount_inr ? ` ₹${r.amount_inr}` : ''}` : r.escalated ? 'sent to a human' : r.error ?? r.why ?? r.restaurant ?? '')
