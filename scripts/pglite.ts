import { PGlite } from '@electric-sql/pglite'
import { vector } from '@electric-sql/pglite-pgvector'
import { PGLiteSocketServer } from '@electric-sql/pglite-socket'

/** Development database: Postgres compiled to WebAssembly, with pgvector, behind a normal socket. */
const db = await PGlite.create({ dataDir: process.env.PG_DATA, extensions: { vector } })

interface Job { owner: number; message: Uint8Array; onData: (d: Uint8Array) => void; resolve: (n: number) => void; reject: (e: unknown) => void }

/**
 * PGlite is one session shared by all connections. The stock queue switches connections between
 * protocol messages, so one client's Bind can land on another client's Parse. This one stays with
 * a connection until its query is finished (ReadyForQuery) and its transaction is closed.
 */
class QueryQueue {
  #jobs: Job[] = []
  #busy = false
  #pinned: number | null = null

  enqueue = (owner: number, message: Uint8Array, onData: Job['onData']) =>
    new Promise<number>((resolve, reject) => { this.#jobs.push({ owner, message, onData, resolve, reject }); void this.#drain() })
  getQueueLength = () => this.#jobs.length
  clearQueueForHandler = (owner: number) => { this.#jobs = this.#jobs.filter((j) => j.owner !== owner || j.reject(new Error('disconnected'))) }
  clearTransactionIfNeeded = async (owner: number) => {
    if (this.#pinned !== owner) return
    if (db.isInTransaction()) await db.exec('ROLLBACK')
    this.#pinned = null
    void this.#drain()
  }

  async #drain() {
    if (this.#busy) return
    this.#busy = true
    for (;;) {
      const i = this.#pinned === null ? 0 : this.#jobs.findIndex((j) => j.owner === this.#pinned)
      const job = i >= 0 ? this.#jobs.splice(i, 1)[0] : undefined
      if (!job) break
      let bytes = 0
      let ready = false
      try {
        await db.runExclusive(() => db.execProtocolRawStream(job.message, {
          onRawData: (d) => { bytes += d.length; ready = d.at(-6) === 0x5a && d.at(-2) === 5; job.onData(d) },
        }))
        job.resolve(bytes)
      } catch (err) {
        job.reject(err)
      }
      const midQuery = 'PBDECH'.includes(String.fromCharCode(job.message[0])) && !ready
      this.#pinned = midQuery || db.isInTransaction() ? job.owner : null
    }
    this.#busy = false
  }
}

const server = new PGLiteSocketServer({ db, port: Number(process.env.PG_PORT ?? 5433), host: '127.0.0.1', maxConnections: 60 })
Object.assign(server, { queryQueue: new QueryQueue() })
await server.start()
console.log('pglite ready')
