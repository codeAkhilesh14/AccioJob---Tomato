import { existsSync } from 'node:fs'

if (existsSync('.env')) process.loadEnvFile('.env')

const env = process.env
const num = (key: string, fallback: number) => (env[key] ? Number(env[key]) : fallback)

const secret = (key: string) => {
  if (env[key]) return env[key]
  if (env.NODE_ENV === 'production') throw new Error(`${key} must be set in production`)
  return `dev-only-${key.toLowerCase()}`
}

export const config = {
  production: env.NODE_ENV === 'production',
  databaseUrl: env.DATABASE_URL || 'postgres://postgres:postgres@127.0.0.1:5433/postgres',
  dbPrepare: env.DB_PREPARE !== 'false',
  redisUrl: env.REDIS_URL || 'redis://127.0.0.1:6390',
  ports: { gateway: num('GATEWAY_PORT', 4000), control: num('CONTROL_PORT', 4001), agent: num('AGENT_PORT', 4002) },
  gatewayUrl: env.GATEWAY_URL || `http://127.0.0.1:${num('GATEWAY_PORT', 4000)}`,
  /** The sign-in page signs anyone in without a password, so never in production, and the control plane then listens on this machine only. */
  quickLogin: env.NODE_ENV !== 'production' && env.QUICK_LOGIN === 'true',
  sessionSecret: secret('SESSION_SECRET'),
  internalKey: secret('INTERNAL_KEY'),
  agentKey: secret('AGENT_API_KEY'),
  mcpToken: secret('MCP_TOKEN'),
  evalHooks: env.EVAL_HOOKS === 'true',
  evalTeamBudgetInr: num('EVAL_TEAM_BUDGET_INR', 50),
  usdInr: num('USD_INR', 93),
  groqKey: env.GROQ_API_KEY,
  geminiKey: env.GEMINI_API_KEY,
  /** Test-only provider pair. Refused in production so a fake can never answer real traffic. */
  mockProviderUrl: env.NODE_ENV === 'production' ? undefined : env.MOCK_PROVIDER_URL,
  timeouts: {
    firstByteMs: num('FIRST_BYTE_TIMEOUT_MS', 10_000),
    idleMs: num('STREAM_IDLE_TIMEOUT_MS', 20_000),
    totalMs: num('TOTAL_TIMEOUT_MS', 90_000),
    cacheLookupMs: num('CACHE_LOOKUP_TIMEOUT_MS', 250),
  },
}
