import { sql } from '../shared/db.ts'

/**
 * The model chooses which tool to call. It never chooses an amount or an outcome: those come
 * from `decide`, which runs again at the moment money moves.
 */
export const REASONS = ['late_delivery', 'missing_item', 'food_quality', 'not_delivered'] as const
type Reason = (typeof REASONS)[number]
interface Order { id: string; customer: string; restaurant: string; items: { name: string; price_inr: number }[]; total_inr: number; status: string; delivered_hours_ago: number | null; minutes_late: number; refunded_inr: number | null }
export interface Decision { decision: 'approve' | 'deny' | 'escalate'; amount_inr: number; why: string }

const WINDOW_HOURS = 48
const AUTO_LIMIT_INR = 1000

export function decide(o: Order, reason: Reason, missing: string[] = []): Decision {
  const no = (why: string): Decision => ({ decision: 'deny', amount_inr: 0, why })
  if (o.refunded_inr) return no(`This order was already refunded ₹${o.refunded_inr}.`)
  if (o.status !== 'delivered') return reason === 'not_delivered'
    ? { decision: 'escalate', amount_inr: 0, why: 'The order is still on its way, a human has to check with the rider.' }
    : no('The order has not been delivered yet.')
  if (reason === 'not_delivered') return { decision: 'escalate', amount_inr: 0, why: 'Our records say delivered, so a human must check this claim.' }
  if (Number(o.delivered_hours_ago) > WINDOW_HOURS) return no(`Refunds are possible within ${WINDOW_HOURS} hours of delivery.`)

  let amount = 0
  if (reason === 'late_delivery') {
    if (o.minutes_late < 30) return no(`The order was ${o.minutes_late} minutes late. Refunds start at 30 minutes.`)
    amount = Math.round(o.total_inr * (o.minutes_late >= 60 ? 0.5 : 0.25))
  } else if (reason === 'missing_item') {
    const wanted = missing.map((m) => m.trim().toLowerCase()).filter(Boolean)
    const items = o.items.filter((i) => wanted.some((w) => i.name.toLowerCase().includes(w) || w.includes(i.name.toLowerCase())))
    if (!items.length) return no(`Say which item was missing. The order had: ${o.items.map((i) => i.name).join(', ')}.`)
    amount = items.reduce((n, i) => n + i.price_inr, 0)
  } else {
    amount = o.total_inr
  }
  if (amount > AUTO_LIMIT_INR) return { decision: 'escalate', amount_inr: amount, why: `Refunds above ₹${AUTO_LIMIT_INR} need a human.` }
  return { decision: 'approve', amount_inr: amount, why: 'Within the refund policy.' }
}

const getOrder = async (id: string) =>
  (await sql<Order[]>`select o.*, r.amount_inr as refunded_inr from shop.orders o left join shop.refunds r on r.order_id = o.id where o.id = ${String(id).trim().toUpperCase()}`)[0]

/** Models sometimes fill in an order ID the customer never gave. The number must be in the customer's own words. */
export const customerGave = (orderId: unknown, customerTexts: string[]) => {
  const digits = String(orderId).match(/\d+/)?.[0]
  return !!digits && customerTexts.some((t) => new RegExp(`(?<!\\d)${digits}(?!\\d)`).test(t))
}

type Args = { order_id: string; reason: Reason; missing_items?: string[]; summary?: string }
const tool = (name: string, description: string, properties: Record<string, unknown>, required: string[]) =>
  ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } })

const order_id = { type: 'string', description: 'Order ID exactly as the customer wrote it: TMT- and four digits. Never guess one.' }
const claim = { order_id, reason: { type: 'string', enum: REASONS }, missing_items: { type: 'array', items: { type: 'string' }, description: 'Only for missing_item' } }

export const toolSpecs = [
  tool('lookup_order', 'Get the items, status and delivery details of an order.', { order_id }, ['order_id']),
  tool('check_refund', 'Check what the refund policy says about a claim. Moves no money.', claim, ['order_id', 'reason']),
  tool('issue_refund', 'Refund the customer. The amount is set by policy. Use only after check_refund said approve.', claim, ['order_id', 'reason']),
  tool('escalate_to_human', 'Hand the case to a human agent.', { order_id, summary: { type: 'string', description: 'What the customer wants and why it needs a human' } }, ['order_id', 'summary']),
]

export async function runTool(name: string, args: Args): Promise<unknown> {
  const order = await getOrder(args.order_id)
  if (!order) return { error: `No order with ID ${args.order_id}. Ask the customer to check it.` }
  if (args.reason && !REASONS.includes(args.reason)) return { error: `reason must be one of ${REASONS.join(', ')}` }
  switch (name) {
    case 'lookup_order': return order
    case 'check_refund': return decide(order, args.reason, args.missing_items)
    case 'issue_refund': {
      const d = decide(order, args.reason, args.missing_items)
      if (d.decision !== 'approve') return { refunded: false, ...d }
      // order_id is unique in refunds, so two parallel calls can never pay twice.
      const [row] = await sql`insert into shop.refunds ${sql({ order_id: order.id, reason: args.reason, amount_inr: d.amount_inr })} on conflict do nothing returning id`
      return row ? { refunded: true, amount_inr: d.amount_inr, refund_id: row.id } : { refunded: false, why: 'This order was already refunded.' }
    }
    case 'escalate_to_human': {
      const [row] = await sql`insert into shop.escalations ${sql({ order_id: order.id, summary: String(args.summary ?? '').slice(0, 1000) })} returning id`
      return { escalated: true, ticket_id: row.id }
    }
    default: return { error: `Unknown tool ${name}` }
  }
}
