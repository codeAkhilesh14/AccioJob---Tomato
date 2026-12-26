import assert from 'node:assert/strict'
import { test } from 'node:test'
import { redactDeep, redactJsonString, redactText } from '../../src/shared/pii.ts'

const hides = (kind: string, ...inputs: string[]) => {
  for (const s of inputs) test(`${kind}: ${s}`, () => {
    const { text, counts } = redactText(s)
    assert.ok(text.includes(`[REDACTED_${kind}]`), text)
    assert.equal(counts[kind], 1)
    assert.ok(!/\d{5}/.test(text), text)
  })
}
hides('PHONE', 'call 9876543210 now', '+91 98765 43210', '+91-9876543210', '098765-43210', '919876543210 is mine', 'ph:987 654 3210', '(9876543210)', 'मेरा नंबर ९८७६५४३२१० है', '+1 (415) 555-0132', '(98765) 43210', '+91 (98765) 43210', '98765  43210', '98765.43210', '011-23456789',
  'नंबर है नौ आठ सात छह पांच चार तीन दो एक शून्य')
hides('EMAIL', 'mail asha.k+1@example.co.in please', 'asha at gmail dot com', 'asha @ gmail.com', 'राहुल एट जीमेल डॉट कॉम')
hides('AADHAAR', 'Aadhaar 1234 5678 9012', '2345-6789-0123', '234567890123', '1234  5678  9012', '1234.5678.9012', 'आधार २३४५ ६७८९ ०१२३')
hides('PAN', 'PAN ABCDE1234F', 'pan is abcde1234f.')
hides('NAME', 'मेरा नाम राहुल शर्मा है और ऑर्डर नहीं आया')

for (const s of ['Order TMT-1001 cost 1899 rupees', 'It is 2026-12-26 at 10:30', 'मेरा नाम गलत है', 'We sold 1000000 pizzas', 'version 1.2.3', 'card ending 4242', 'pi is 3.14159265358979', 'Table for 4 at 8 pm', 'ratings 9.5 8.5 7.5 6.5 5.5', 'Total 1,23,456', 'IFSC HDFC0001234', 'uuid 7f3c1f5e-1b2a-4c3d-9e8f-0a1b2c3d4e5f'])
  test(`keeps: ${s}`, () => assert.equal(redactText(s).text, s))

test('several values in one text keep the words around them', () => {
  assert.equal(redactText('A 9876543210, B a@b.com, C ABCDE1234F.').text, 'A [REDACTED_PHONE], B [REDACTED_EMAIL], C [REDACTED_PAN].')
})
test('nested JSON keeps its shape', () => {
  assert.deepEqual(redactDeep({ phone: 9876543210, n: 5, list: ['a@b.com'] }), { phone: '[REDACTED_PHONE]', n: 5, list: ['[REDACTED_EMAIL]'] })
  assert.deepEqual(JSON.parse(redactJsonString('{"p":"9876543210"}', {})), { p: '[REDACTED_PHONE]' })
})
