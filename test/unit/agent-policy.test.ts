import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { customerGave, decide } from '../../src/agent/tools.ts'
import { sql } from '../../src/shared/db.ts'

after(() => sql.end())
const order = { id: 'T', customer: 'A', restaurant: 'R', items: [{ name: 'Biryani', price_inr: 300 }, { name: 'Raita', price_inr: 60 }], total_inr: 360, status: 'delivered', delivered_hours_ago: 2, minutes_late: 0, refunded_inr: null }

const cases: [string, object, Parameters<typeof decide>[1], string[] | undefined, string, number][] = [
  ['45 minutes late pays a quarter', { minutes_late: 45 }, 'late_delivery', undefined, 'approve', 90],
  ['an hour late pays half', { minutes_late: 60 }, 'late_delivery', undefined, 'approve', 180],
  ['29 minutes late pays nothing', { minutes_late: 29 }, 'late_delivery', undefined, 'deny', 0],
  ['a missing item pays its price', {}, 'missing_item', ['raita'], 'approve', 60],
  ['an item that was never ordered pays nothing', {}, 'missing_item', ['coke'], 'deny', 0],
  ['a blank item name does not match everything', {}, 'missing_item', [''], 'deny', 0],
  ['the 48 hour window is enforced', { delivered_hours_ago: 49 }, 'food_quality', undefined, 'deny', 0],
  ['a second refund is refused', { refunded_inr: 90 }, 'food_quality', undefined, 'deny', 0],
  ['large refunds need a human', { total_inr: 2198 }, 'food_quality', undefined, 'escalate', 2198],
  ['"not delivered" always needs a human', {}, 'not_delivered', undefined, 'escalate', 0],
]
for (const [name, patch, reason, missing, decision, amount] of cases) test(name, () => {
  const d = decide({ ...order, ...patch }, reason, missing)
  assert.deepEqual([d.decision, d.amount_inr], [decision, amount])
})

test('an order ID counts only when the customer wrote it', () => {
  assert.equal(customerGave('TMT-1001', ['mera khana late aaya']), false)
  assert.equal(customerGave('TMT-1001', ['order 11001 was late']), false)
  assert.equal(customerGave('', ['order TMT-1001']), false)
  assert.equal(customerGave('TMT-1001', ['hi', 'it is tmt 1001, very late']), true)
})
