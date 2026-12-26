import { finished, healthy, run, startInfra, waitFor, type Env } from './stack.ts'

const infra = await startInfra({ dataDir: '.local/pg' })
// Without real keys the mock pair answers, so the platform can be explored straight away.
const { config } = await import('../src/shared/config.ts')
const mock: Env = !config.groqKey && !config.geminiKey ? { MOCK_PROVIDER_URL: 'http://127.0.0.1:4100' } : {}
const env = { ...infra, ...mock, EVAL_HOOKS: process.env.EVAL_HOOKS ?? 'true' }
if (await finished(run('migrate', ['src/shared/migrate.ts'], env))) process.exit(1)
if ('MOCK_PROVIDER_URL' in mock) run('mock', ['scripts/mock-provider.ts'], env)
for (const name of ['gateway', 'control', 'worker', 'agent']) run(name, ['--watch-path=src', `src/${name}/main.ts`], env)
await waitFor('services', async () => (await Promise.all([4000, 4001, 4002].map((p) => healthy(p)()))).every(Boolean), 120_000)
run('web', ['node_modules/vite/bin/vite.js', 'web'], env)
console.log('\nAdmin UI  http://localhost:5173   (admin@tomato.local / admin-dev unless .env says otherwise)\nGateway   http://localhost:4000/v1\n')
