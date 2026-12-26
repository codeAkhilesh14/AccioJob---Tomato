import { env, pipeline, type FeatureExtractionPipeline } from '@huggingface/transformers'

/** Runs in-process: the cache must not depend on a provider that may be the one that is down. */
const MODEL = 'Xenova/paraphrase-multilingual-MiniLM-L12-v2'
env.cacheDir = process.env.MODEL_DIR || './.local/models'

let loading: Promise<FeatureExtractionPipeline> | undefined
export const loadEmbedder = () =>
  (loading ??= pipeline('feature-extraction', MODEL, { dtype: 'q8', session_options: { intraOpNumThreads: 2 } }) as Promise<FeatureExtractionPipeline>)

interface Job { text: string; resolve: (v: Float32Array) => void; reject: (e: unknown) => void }
const urgent: Job[] = [] // a request is waiting for this one
const idle: Job[] = [] //   cache writes and shadow comparisons, only when nothing urgent is queued
const MAX_URGENT = 2
const MAX_IDLE = 50
let running = false

/**
 * One embedding takes about 10 ms of CPU, and they run one after another. Under load the queue
 * would cost more than the cache saves, so callers on the hot path skip the search when it is full.
 */
export const embedderBusy = () => urgent.length >= MAX_URGENT

const recent = new Map<string, Float32Array>()

export function embed(text: string, { background = false } = {}): Promise<Float32Array> {
  const hit = recent.get(text)
  if (hit) return Promise.resolve(hit)
  if (background && idle.length >= MAX_IDLE) return Promise.reject(new Error('embedding backlog is full'))
  return new Promise((resolve, reject) => {
    ;(background ? idle : urgent).push({ text, resolve, reject })
    void drain()
  })
}

async function drain() {
  if (running) return
  running = true
  for (let job = urgent.shift() ?? idle.shift(); job; job = urgent.shift() ?? idle.shift()) {
    try {
      const run = await loadEmbedder()
      const vector = (await run(job.text.slice(0, 2000), { pooling: 'mean', normalize: true })).data as Float32Array
      recent.set(job.text, vector)
      if (recent.size > 2000) recent.delete(recent.keys().next().value!)
      job.resolve(vector)
    } catch (err) {
      job.reject(err)
    }
  }
  running = false
}

export const cosine = (a: Float32Array, b: Float32Array) => a.reduce((sum, x, i) => sum + x * b[i], 0)
export const similarity = async (a: string, b: string, opts?: { background?: boolean }) => cosine(await embed(a, opts), await embed(b, opts))
