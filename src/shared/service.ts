import { log } from './log.ts'
import { redis } from './redis.ts'
import { sql } from './db.ts'

/** Lets in-flight work finish, then closes connections. A second signal kills at once. */
export function shutdownOnSignal(close: () => Promise<unknown> | unknown) {
  const stop = async () => {
    setTimeout(() => process.exit(1), 25_000).unref()
    await close()
    await Promise.allSettled([sql.end({ timeout: 5 }), redis.quit()])
    process.exit(0)
  }
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
}

process.on('unhandledRejection', (err) => log.error({ err }, 'unhandled rejection'))
