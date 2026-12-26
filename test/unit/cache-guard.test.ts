import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { isVolatile, sameQuestion } from '../../src/gateway/cache-guard.ts'
import { loadEmbedder, similarity } from '../../src/gateway/embed.ts'

const THRESHOLD = 0.88
after(async () => (await loadEmbedder()).dispose())
const wouldHit = async (a: string, b: string) => {
  const score = await similarity(a, b)
  return score >= THRESHOLD && (await sameQuestion(a, b, score, similarity))
}

const DIFFERENT = [
  ['Is it legal to drive at 16 in India?', 'Is it illegal to drive at 16 in India?'],
  ['Is the refund full or partial?', 'Is the refund partial?'],
  ['Explain supervised learning', 'Explain unsupervised learning'],
  ['What is the capital of France?', 'What is the capital of Germany?'],
  ['Convert 10 USD to INR', 'Convert 20 USD to INR'],
  ['Convert USD to INR', 'Convert INR to USD'],
  ['Can I cancel my order after dispatch?', 'Can I cancel my order before dispatch?'],
  ['Is paneer vegetarian?', 'Is paneer not vegetarian?'],
  ['Can I get a refund?', "Can't I get a refund?"],
  ['What is the refund policy for groceries?', 'What is the refund policy for restaurants?'],
  ['Please explain in detail what the refund policy is for grocery orders placed through the app', 'Please explain in detail what the refund policy is for restaurant orders placed through the app'],
  ['Who won the world cup in 2018?', 'Who won the world cup in 2022?'],
  ['How do I add a card?', 'How do I remove a card?'],
  ['Best restaurants in Delhi', 'Best restaurants in Mumbai'],
  ['What is the highest mountain in Asia?', 'What is the lowest mountain in Asia?'],
  ['Is this dish safe with a peanut allergy?', 'Is this dish safe with a milk allergy?'],
  ['How do I turn on notifications?', 'How do I turn off notifications?'],
  ['Can I eat this if I am pregnant?', 'Can I eat this?'],
  ['How do trains get from Delhi to Mumbai?', 'How do trains get from Mumbai to Delhi?'],
  ['रिफंड कब मिलेगा?', 'ऑर्डर कब मिलेगा?'],
  ['रिफंड मिलेगा?', 'रिफंड नहीं मिलेगा?'],
]
for (const [a, b] of DIFFERENT) test(`never shares: ${a} | ${b}`, async () => assert.equal(await wouldHit(a, b), false))

const SAME = [
  ['How do I reset my password?', 'What are the steps to reset my password?'],
  ['What is the capital of France?', 'Which city is the capital of France?'],
  ['What is the capital of France?', "Tell me France's capital city"],
  ['Explain what a circuit breaker is in software', 'What is a circuit breaker in software?'],
  ['Give me a tip for cooking rice', 'Share a tip to cook rice'],
]
for (const [a, b] of SAME) test(`shares: ${a} | ${b}`, async () => assert.equal(await wouldHit(a, b), true, String(await similarity(a, b))))

test('personal and time-bound questions are never cached', () => {
  for (const q of ['Where is my order?', 'What is the weather today?', 'latest gold price', 'आज का मौसम']) assert.ok(isVolatile(q), q)
  assert.ok(!isVolatile('How do I reset my password?'))
})
