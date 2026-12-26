import { readdir, readFile } from 'node:fs/promises'
import { sql } from './db.ts'
import { log } from './log.ts'
import { redis } from './redis.ts'
import { seed } from './seed.ts'

/** Applies each SQL file once, in name order, in its own transaction. Then fills in seed rows. */
const dir = new URL('../../migrations/', import.meta.url)
await sql`create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())`
for (const name of (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort()) {
  const text = await readFile(new URL(name, dir), 'utf8')
  await sql.begin(async (tx) => {
    await tx`lock table schema_migrations in exclusive mode`
    if ((await tx`select 1 from schema_migrations where name = ${name}`).length) return
    await tx.unsafe(text)
    await tx`insert into schema_migrations (name) values (${name})`
    log.info({ name }, 'migration applied')
  })
}
await seed()
await sql.end()
redis.disconnect()
