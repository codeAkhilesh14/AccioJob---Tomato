import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { connect } from 'node:net'

/** Starts Postgres (PGlite), Redis and the services on this machine, without Docker. */
const children: ChildProcess[] = []
export type Env = Record<string, string>

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export function run(name: string, args: string[], env: Env = {}, command = process.execPath) {
  const child = spawn(command, args, { env: { ...process.env, SERVICE_NAME: name, ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', (d: Buffer) => { if (!process.env.QUIET) process.stdout.write(d.toString().replace(/^(?=.)/gm, `[${name}] `)) })
  }
  child.on('exit', (code) => { if (code && !stopping) console.error(`[${name}] exited with code ${code}`) })
  children.push(child)
  return child
}

export const finished = (child: ChildProcess) => new Promise<number>((r) => child.on('exit', (code) => r(code ?? 1)))

let stopping = false
export function stopAll() {
  stopping = true
  for (const c of children) c.kill()
}
process.on('exit', stopAll)
process.on('SIGINT', () => process.exit(0))

const portOpen = (port: number) => new Promise<boolean>((resolve) => {
  const s = connect(port, '127.0.0.1', () => { s.destroy(); resolve(true) })
  s.on('error', () => resolve(false))
})

export async function waitFor(what: string, check: () => Promise<boolean>, ms = 60_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) if (await check().catch(() => false)) return
  throw new Error(`${what} did not become ready`)
}

const REDIS = process.env.REDIS_BIN ?? ['C:/Program Files/Redis/redis-server.exe', '/usr/bin/redis-server', '/usr/local/bin/redis-server', '/opt/homebrew/bin/redis-server'].find(existsSync)

/** Skipped when DATABASE_URL and REDIS_URL already point at real servers, as in CI. */
export async function startInfra({ pgPort = 5433, redisPort = 6390, dataDir }: { pgPort?: number; redisPort?: number; dataDir?: string } = {}): Promise<Env> {
  if (process.env.DATABASE_URL && process.env.REDIS_URL) return {}
  if (!REDIS) throw new Error('redis-server not found. Install Redis or set REDIS_BIN.')
  if (dataDir) mkdirSync(dataDir, { recursive: true })
  for (const port of [pgPort, redisPort]) if (await portOpen(port)) throw new Error(`Port ${port} is in use. Is another stack running?`)
  run('redis', ['--port', String(redisPort), '--bind', '127.0.0.1', '--save', '', '--appendonly', 'no'], {}, REDIS)
  run('postgres', ['scripts/pglite.ts'], { PG_PORT: String(pgPort), ...(dataDir && { PG_DATA: dataDir }) })
  await waitFor('local databases', async () => (await portOpen(pgPort)) && (await portOpen(redisPort)))
  return { DATABASE_URL: `postgres://postgres:postgres@127.0.0.1:${pgPort}/postgres`, REDIS_URL: `redis://127.0.0.1:${redisPort}`, DB_PREPARE: 'false' }
}

export const healthy = (port: number) => async () => (await fetch(`http://127.0.0.1:${port}/healthz`)).ok
