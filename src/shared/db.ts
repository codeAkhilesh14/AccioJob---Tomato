import postgres from 'postgres'
import { config } from './config.ts'

export const sql = postgres(config.databaseUrl, {
  max: 10,
  prepare: config.dbPrepare,
  fetch_types: false, // built-in types are enough, vectors travel as text
  connect_timeout: 5,
  onnotice: () => {},
  types: {
    // Counts, token totals and rupees all fit safely in a JS number.
    number: { to: 0, from: [20, 1700], serialize: String, parse: Number },
  },
})

export const json = (value: unknown) => sql.json(value as postgres.JSONValue)

export const audit = (actor: string, action: string, target: string, detail: unknown = {}) =>
  sql`insert into audit_log (actor, action, target, detail) values (${actor}, ${action}, ${target}, ${json(detail)})`
