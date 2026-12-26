import { createHash, randomBytes } from 'node:crypto'
import { sql } from '../shared/db.ts'

/** The full key is returned once, here. Afterwards only its hash exists. */
export async function createKey(teamId: string, name: string, rpm: number | null = null) {
  const key = `tk_${randomBytes(24).toString('base64url')}`
  const [row] = await sql`
    insert into api_keys ${sql({ team_id: teamId, name, rpm, prefix: key.slice(0, 7), hash: createHash('sha256').update(key).digest('hex') })}
    returning id, name, prefix, rpm, created_at`
  return { ...row, api_key: key }
}
