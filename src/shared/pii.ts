/**
 * PII redaction for English and Hindi text.
 *
 * Devanagari digits are mapped 1:1 to ASCII before matching, so every pattern also catches
 * "९८७६५ ४३२१०" and match offsets still line up with the original string.
 */
export type PiiCounts = Record<string, number>

const DIGIT_WORDS = 'शून्य|जीरो|ज़ीरो|एक|दो|तीन|चार|पांच|पाँच|छह|छः|छे|सात|आठ|नौ'
const NAME_WORD = '[\\p{L}\\p{M}]{2,}'
const NOT_NAMES = '(?!(?:क्या|बदल|गलत|ग़लत|सही|नहीं|यहाँ|यहां|वहाँ|वहां)(?![\\p{L}\\p{M}]))'

const RULES: { kind: string; re: RegExp }[] = [
  { kind: 'EMAIL', re: /[\p{L}\p{N}._%+-]+\s?@\s?[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}\p{M}-]+)+/gu },
  { kind: 'EMAIL', re: /[\w.+-]+\s*(?:\(at\)|\[at\]|\sat\s)\s*[\w-]+\s*(?:\(dot\)|\[dot\]|\sdot\s)\s*(?:com|in|org|net|co)\b/giu },
  { kind: 'EMAIL', re: /[\p{L}\p{M}\p{N}._]+\s+(?:एट|ऐट)\s+[\p{L}\p{M}]+\s+डॉट\s+[\p{L}\p{M}]+/gu },
  { kind: 'PAN', re: /(?<![\p{L}\p{N}])[A-Z]{5}[\s-]?\d{4}[\s-]?[A-Z](?![\p{L}\p{N}])/giu },
  { kind: 'PHONE', re: /(?<![\p{L}\p{N}])(?:\+|00)?91[\s()-]{0,3}[6-9](?:[\s()-]{0,3}\d){9}(?!\d)/gu },
  { kind: 'AADHAAR', re: /(?<![\p{L}\p{N}.])(?<!\d[\s-])\d{4}[\s.-]{0,2}\d{4}[\s.-]{0,2}\d{4}(?![\s-]?\d)/gu },
  { kind: 'PHONE', re: /(?<![\p{L}\p{N}.])0?[6-9](?:[\s()-]{0,3}\d){9}(?!\d)/gu },
  { kind: 'PHONE', re: /(?<![\p{L}\p{N}.])0?[6-9]\d{4}\.\d{5}(?![\d.])/gu },
  { kind: 'PHONE', re: /(?<![\p{L}\p{N}.-])\(?0\d{2,4}\)?[\s-]\d{6,8}(?!\d)/gu }, // landline
  { kind: 'PHONE', re: /(?<![\p{L}\p{N}])\+\d{1,3}[\s-]?(?:\(\d{1,4}\)[\s-]?)?\d(?:[\s-]?\d){6,11}(?!\d)/gu },
  { kind: 'PHONE', re: new RegExp(`(?<![\\p{L}\\p{M}])(?:${DIGIT_WORDS})(?:[\\s,-]+(?:${DIGIT_WORDS})){9,}(?![\\p{L}\\p{M}])`, 'gu') },
  { kind: 'NAME', re: new RegExp(`(?<=(?:मेरा|मेरी|हमारा|ग्राहक का)\\s+(?:पूरा\\s+)?नाम\\s+)${NOT_NAMES}${NAME_WORD}(?:\\s+${NAME_WORD}){0,2}?(?=\\s+(?:है|हैं|था)(?![\\p{L}\\p{M}]))`, 'gu') },
]

const toAsciiDigits = (s: string) => s.replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x966))

export function redactText(input: string): { text: string; counts: PiiCounts } {
  const counts: PiiCounts = {}
  let text = input
  for (const { kind, re } of RULES) {
    const matches = [...toAsciiDigits(text).matchAll(re)]
    if (!matches.length) continue
    counts[kind] = (counts[kind] ?? 0) + matches.length
    let out = ''
    let from = 0
    for (const m of matches) {
      out += `${text.slice(from, m.index)}[REDACTED_${kind}]`
      from = m.index + m[0].length
    }
    text = out + text.slice(from)
  }
  return { text, counts }
}

/** Redacts every string (and phone-like number) inside a JSON value, keeping its shape. */
export function redactDeep<T>(value: T, counts: PiiCounts = {}, { stringsOnly = false } = {}): T {
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string' || (typeof v === 'number' && !stringsOnly)) {
      const r = redactText(String(v))
      for (const [k, n] of Object.entries(r.counts)) counts[k] = (counts[k] ?? 0) + n
      return typeof v === 'number' && r.text === String(v) ? v : r.text
    }
    if (Array.isArray(v)) return v.map(walk)
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]))
    return v
  }
  return walk(value) as T
}

/** Tool-call arguments are JSON inside a string: redact the values, keep it parseable. */
export function redactJsonString(raw: string, counts: PiiCounts): string {
  try {
    return JSON.stringify(redactDeep(JSON.parse(raw), counts))
  } catch {
    return redactDeep(raw, counts)
  }
}
