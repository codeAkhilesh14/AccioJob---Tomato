import { randomBytes } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'

/** Writes .env once, with a random value for every secret. Never overwrites an existing file. */
const secret = /^(POSTGRES_PASSWORD|SESSION_SECRET|INTERNAL_KEY|AGENT_API_KEY|MCP_TOKEN|ADMIN_PASSWORD|VIEWER_PASSWORD)=$/gm
const text = readFileSync('.env.example', 'utf8').replace(secret, (_, key: string) =>
  `${key}=${key === 'AGENT_API_KEY' ? 'tk_' : ''}${randomBytes(key.endsWith('PASSWORD') ? 12 : 32).toString('hex')}`)
writeFileSync('.env', text, { flag: 'wx', mode: 0o600 })
console.log('.env created. Add GROQ_API_KEY and GEMINI_API_KEY to it.')
