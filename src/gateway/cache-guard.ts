/**
 * Embedding similarity alone serves wrong answers: "cancel after dispatch" and "cancel before
 * dispatch" score 0.98. These checks look at the words that differ and veto the hit when the
 * difference can change the answer. A veto costs one provider call, a wrong answer costs trust.
 */
const STOPWORDS = new Set(`a an the is are was were be been am do does did how what which who when where why can could should would will shall may might must
i me my we our you your it its this that these those to of in on at for by from and or as if then than so please tell give show share explain describe
about some any there here get got have has had let us one way ways step steps thing things kindly hi hello hey help know want need like just also
s t re ve ll d m work works mean means define definition city
है हैं था थी थे का की के को में से पर और या क्या कब कैसे क्यों कौन मुझे मेरा मेरी मेरे मैं हम आप यह वह तक बताओ बताइए कृपया
hai hain ka ki ke ko mein me se par kya kab kaise kyun mujhe mera meri mere batao`.split(/\s+/))

/** Words that flip or bound a question even though they are common. */
const CRITICAL = new Set(`not no never without except unless nahi nahin नहीं मत बिना before after under over above below between since until
more less most least highest lowest maximum minimum max min first last next previous only all both same different`.split(/\s+/))

/** Answers to these go stale at once or belong to one user, so they are never cached. */
const VOLATILE = /\b(today|tonight|now|currently|current|latest|yesterday|tomorrow|this (?:week|month|year)|my (?:order|account|balance|refund|name|bill)|random|aaj|abhi|kal)\b|आज|अभी|मेरा ऑर्डर|मेरे ऑर्डर/i

export const isVolatile = (text: string) => VOLATILE.test(text)

const stem = (w: string) => (/^[a-z]+$/.test(w) && w.length > 4 ? w.replace(/(ies)$/, 'y').replace(/(ing|ed|es|s|y)$/, '') : w)
const words = (text: string) => text.toLowerCase().replace(/n['’]t\b/g, ' not').match(/[\p{L}\p{M}]+|\d+(?:[.,:/-]\d+)*/gu) ?? []

const isNegated = (word: string, base: string) => ['un', 'in', 'il', 'im', 'ir', 'non', 'dis', 'de', 'mis', 'a'].some((prefix) => word === prefix + base)

export interface Difference { critical: boolean; onlyA: string[]; onlyB: string[] }

export function compareQuestions(a: string, b: string): Difference {
  const split = (text: string) => {
    const all = words(text)
    return {
      critical: all.filter((w) => CRITICAL.has(w) || /^\d/.test(w)).sort().join(' '),
      content: new Map(all.filter((w) => !STOPWORDS.has(w)).map((w) => [stem(w), w])),
      order: all.filter((w) => !STOPWORDS.has(w)).map(stem),
    }
  }
  const A = split(a)
  const B = split(b)
  const onlyA = [...A.content].filter(([k]) => !B.content.has(k)).map(([, w]) => w)
  const onlyB = [...B.content].filter(([k]) => !A.content.has(k)).map(([, w]) => w)
  // "Delhi to Mumbai" and "Mumbai to Delhi" use the same words. Around "to/from" order is meaning.
  const directional = /\b(to|from|into|vs|versus|than)\b|\bse\b|से/i
  const reordered = !onlyA.length && !onlyB.length && directional.test(a) && directional.test(b) && A.order.join() !== B.order.join()
  // "legal" and "illegal" look like near-synonyms to an embedding.
  const opposite = onlyA.some((x) => onlyB.some((y) => isNegated(x, y) || isNegated(y, x)))
  return { critical: A.critical !== B.critical || reordered || opposite, onlyA, onlyB }
}

const ONE_SIDED_MIN = 0.975
const SUBSTITUTION_MIN = 0.75

export async function sameQuestion(a: string, b: string, score: number, similarity: (a: string, b: string) => Promise<number>) {
  const diff = compareQuestions(a, b)
  if (diff.critical) return false
  if (!diff.onlyA.length && !diff.onlyB.length) return true
  // One side adds a detail ("... for Delhi"): allow it only when it barely moves the meaning.
  if (!diff.onlyA.length || !diff.onlyB.length) return score >= ONE_SIDED_MIN
  // A word was swapped ("groceries" for "restaurants"): the swapped words must be synonyms.
  return (await similarity(diff.onlyA.join(' '), diff.onlyB.join(' '))) >= SUBSTITUTION_MIN
}
