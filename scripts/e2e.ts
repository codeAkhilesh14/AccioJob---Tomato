import { finished, healthy, run, startInfra, stopAll, waitFor } from './stack.ts'

/** Boots the real services against throwaway databases and the mock provider, then runs test/e2e. */
process.env.QUIET ??= '1'
const infra = await startInfra({ pgPort: 5533, redisPort: 6490 })
const env: Record<string, string> = {
  ...infra, NODE_ENV: 'test', GROQ_API_KEY: '', GEMINI_API_KEY: '', MOCK_PORT: '4300', MOCK_PROVIDER_URL: 'http://127.0.0.1:4300',
  GATEWAY_PORT: '4200', CONTROL_PORT: '4201', AGENT_PORT: '4202', GATEWAY_URL: 'http://127.0.0.1:4200', EVAL_HOOKS: 'true', FIRST_BYTE_TIMEOUT_MS: process.argv[2] === '--hold' ? '20000' : '1000',
  CACHE_LOOKUP_TIMEOUT_MS: process.argv[2] === '--hold' ? '250' : '2000', LOG_LEVEL: 'warn', ADMIN_PASSWORD: 'admin-dev', VIEWER_PASSWORD: 'viewer-dev', ADMIN_EMAIL: 'admin@tomato.local', VIEWER_EMAIL: 'viewer@tomato.local',
  SESSION_SECRET: 'test', INTERNAL_KEY: 'test-internal', QUICK_LOGIN: '', MCP_TOKEN: 'test-mcp', AGENT_API_KEY: 'tk_test_agent',
}
let code = 1
try {
  process.env.QUIET = ''
  if (await finished(run('migrate', ['src/shared/migrate.ts'], env))) throw new Error('migration failed')
  process.env.QUIET = process.env.VERBOSE ? '' : '1'
  run('mock', ['scripts/mock-provider.ts'], env)
  for (const name of ['gateway', 'control', 'worker', 'agent']) run(name, [`src/${name}/main.ts`], env)
  await waitFor('services', async () => (await Promise.all([4200, 4201, 4202].map((p) => healthy(p)()))).every(Boolean))
  process.env.QUIET = ''
  if (process.argv[2] === '--hold') { console.log('stack is up on 4200-4202'); await new Promise(() => {}) }
  code = await finished(run('test', ['--test', '--test-reporter=spec', '--test-timeout=45000', ...(process.argv.slice(2).length ? process.argv.slice(2) : ['test/e2e/*.test.ts'])], env))
} catch (err) {
  console.error(err)
}
stopAll()
process.exit(code)
