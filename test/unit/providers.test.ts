import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Model } from '../../src/shared/catalog.ts'
import { upstreamBody } from '../../src/shared/providers.ts'

const model = (provider: string) => ({ provider, name: 'm', reasoning: false }) as Model
const call = (extra = {}) => ({ id: 'c', type: 'function', function: { name: 'f', arguments: '{}' }, ...extra })
const signatures = (provider: string, calls: object[]) =>
  (upstreamBody(model(provider), { messages: [{ role: 'user', content: 'hi' }, { role: 'assistant', tool_calls: calls }] }).messages as any[])[1].tool_calls.map((t: any) => t.extra_content?.google.thought_signature)

test('tool calls from another provider get a placeholder signature for Gemini only', () => {
  assert.deepEqual(signatures('gemini', [call(), call()]), ['skip_thought_signature_validator', undefined])
  assert.deepEqual(signatures('groq', [call()]), [undefined])
})
test("Gemini's own signature is kept", () => {
  assert.deepEqual(signatures('gemini', [call({ extra_content: { google: { thought_signature: 'real' } } })]), ['real'])
})
