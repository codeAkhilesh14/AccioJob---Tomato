import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CircuitBreaker } from '../../src/gateway/breaker.ts'

const setup = () => {
  let now = 0
  const changes: string[] = []
  const b = new CircuitBreaker((_k, s) => changes.push(s), () => now)
  return { b, changes, tick: (ms: number) => { now += ms }, fail: (n: number) => { for (let i = 0; i < n; i++) b.failure('p') } }
}

test('opens after five failures and refuses calls', () => {
  const { b, fail } = setup()
  fail(4)
  assert.ok(b.allow('p'))
  fail(1)
  assert.equal(b.state('p'), 'open')
  assert.ok(!b.allow('p'))
  assert.ok(b.allow('other'))
})
test('stays closed while most calls succeed', () => {
  const { b, fail } = setup()
  for (let i = 0; i < 10; i++) { b.success('p'); if (i % 2) fail(1) }
  assert.equal(b.state('p'), 'closed')
})
test('a hard outage opens at once, however many calls succeeded just before', () => {
  const { b, fail } = setup()
  for (let i = 0; i < 500; i++) b.success('p')
  fail(5)
  assert.equal(b.state('p'), 'open')
})
test('a flaky provider opens once half of the calls fail', () => {
  const { b, fail } = setup()
  for (let i = 0; i < 5; i++) { fail(1); if (i < 4) b.success('p') }
  assert.equal(b.state('p'), 'open')
})
test('old failures fall out of the window', () => {
  const { b, fail, tick } = setup()
  fail(4); tick(31_000); fail(4)
  assert.equal(b.state('p'), 'closed')
})
test('lets one probe through after the cooldown; success closes', () => {
  const { b, fail, tick, changes } = setup()
  fail(5); tick(15_000)
  assert.ok(b.allow('p'))
  assert.ok(!b.allow('p'), 'second caller must wait for the probe')
  b.success('p')
  assert.ok(b.allow('p'))
  assert.deepEqual(changes, ['open', 'half-open', 'closed'])
})
test('a failed probe re-opens at once', () => {
  const { b, fail, tick } = setup()
  fail(5); tick(15_000); b.allow('p'); b.failure('p')
  assert.equal(b.state('p'), 'open')
  assert.ok(!b.allow('p'))
})
test('a probe that never reports back does not block forever', () => {
  const { b, fail, tick } = setup()
  fail(5); tick(15_000); b.allow('p'); tick(30_000)
  assert.ok(b.allow('p'))
})
