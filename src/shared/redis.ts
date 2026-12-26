import { Redis, type RedisOptions } from 'ioredis'
import { hostname } from 'node:os'
import { config } from './config.ts'
import { log } from './log.ts'

const connect = (options: RedisOptions = {}) => {
  const client = new Redis(config.redisUrl, {
    maxRetriesPerRequest: 1,
    commandTimeout: 1000,
    retryStrategy: (n) => Math.min(n * 200, 2000),
    ...options,
  })
  client.on('error', (err) => log.warn({ err: err.message }, 'redis error'))
  return client
}

export const redis = connect()

/** Config edits are announced here so gateways drop cached teams and prompts at once. */
const CONFIG_CHANNEL = 'config-changed'
export const announceConfigChange = () => redis.publish(CONFIG_CHANNEL, '1')
export const onConfigChange = async (handler: () => void) => {
  // No timeout here: a subscribe that gave up during a busy start would leave this gateway serving
  // old settings, revoked keys included, until they expire.
  const sub = connect({ commandTimeout: undefined, maxRetriesPerRequest: null })
  sub.on('message', handler)
  sub.on('ready', handler) // edits may have been missed while disconnected
  await sub.subscribe(CONFIG_CHANNEL)
}

/**
 * Reliable queue on plain Redis lists. A consumer atomically moves a batch to its own
 * "processing" list and deletes that list once the work is stored. If it dies, its heartbeat
 * expires and another consumer puts the batch back, so delivery is at-least-once.
 */
const MAX_QUEUE = 100_000
const CLAIM = `
local out = {}
for i = 1, tonumber(ARGV[1]) do
  local item = redis.call('RPOPLPUSH', KEYS[1], KEYS[2])
  if not item then break end
  out[i] = item
end
return out`

export const enqueue = (queue: string, item: unknown) =>
  redis.multi().lpush(`q:${queue}`, JSON.stringify(item)).ltrim(`q:${queue}`, 0, MAX_QUEUE - 1).exec()

export const queueDepth = (queue: string) => redis.llen(`q:${queue}`)

export async function consume<T>(queue: string, batch: number, handle: (items: T[]) => Promise<void>, signal: AbortSignal) {
  const consumer = `${hostname()}-${process.pid}`
  const source = `q:${queue}`
  const processing = `${source}:processing:${consumer}`
  const consumers = `${source}:consumers`
  while (!signal.aborted) {
    try {
      await redis.multi().sadd(consumers, consumer).set(`${source}:alive:${consumer}`, '1', 'EX', 120).exec()
      await requeueDeadConsumers(source, consumers)
      const raw = (await redis.eval(CLAIM, 2, source, processing, batch)) as string[]
      if (raw.length) {
        await handle(raw.map((r) => JSON.parse(r) as T))
        await redis.del(processing)
        continue
      }
    } catch (err) {
      log.error({ err, queue }, 'queue consumer failed, batch will be retried')
      await redis.eval(CLAIM, 2, processing, source, batch).catch(() => {})
      await sleep(1000)
    }
    await sleep(250)
  }
}

async function requeueDeadConsumers(source: string, consumers: string) {
  for (const name of await redis.smembers(consumers)) {
    if (await redis.exists(`${source}:alive:${name}`)) continue
    while (await redis.rpoplpush(`${source}:processing:${name}`, source));
    await redis.srem(consumers, name)
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
