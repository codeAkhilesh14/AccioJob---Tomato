import '@fontsource-variable/anek-devanagari/wght.css'
import '@fontsource-variable/anek-latin/wdth.css'
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query'
import { StrictMode, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Link, Route, Switch, useLocation } from 'wouter'
import { call, MeContext, useGet, useSend, type Me } from './api.ts'
import { Icon, Logo, type IconName } from './brand.tsx'
import { Boundary, Problem } from './ui.tsx'
import { Agent } from './pages/Agent.tsx'
import { EvalRun, Evals } from './pages/Evals.tsx'
import { Experiments } from './pages/Experiments.tsx'
import { Overview } from './pages/Overview.tsx'
import { Prompt, Prompts } from './pages/Prompts.tsx'
import { Providers } from './pages/Providers.tsx'
import { Team, Teams } from './pages/Teams.tsx'
import { Trace, Traces } from './pages/Traces.tsx'
import './styles.css'

const NAV: [group: string, items: [to: string, name: string, icon: IconName][]][] = [
  ['Watch', [['/', 'Overview', 'overview'], ['/traces', 'Traces', 'traces'], ['/experiments', 'Experiments', 'experiments']]],
  ['Control', [['/teams', 'Teams', 'teams'], ['/providers', 'Providers', 'providers']]],
  ['Improve', [['/prompts', 'Prompts', 'prompts'], ['/evals', 'Evals', 'evals']]],
  ['Try', [['/agent', 'Refund agent', 'agent']]],
]

const root = document.documentElement
const saved = localStorage.getItem('theme')
if (saved) root.dataset.theme = saved

function Theme() {
  const [now, setNow] = useState(saved ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'))
  const pick = (t: string) => { localStorage.setItem('theme', root.dataset.theme = t); setNow(t) }
  return <div className="theme" role="group" aria-label="Theme">{([['light', 'Light'], ['dark', 'Dark']] as const).map(([t, name]) =>
    <button key={t} aria-pressed={now === t} onClick={() => pick(t)}><Icon name={t} />{name}</button>)}</div>
}

/** The session SKIP_LOGIN gives. There is nothing to sign out of. */
const LOCAL = 'local@tomato.local'

function App() {
  const me = useGet<Me>('/api/me')
  const client = useQueryClient()
  const [path] = useLocation()
  const [open, setOpen] = useState(false)
  if (me.isPending) return null
  if (!me.data) return <Login />
  const signOut = async () => { await call('POST', '/api/auth/logout'); client.clear(); location.assign('/') }
  return (
    <MeContext value={me.data}>
      <div className="shell">
        <div className="side" data-open={open || undefined}>
          <div className="brand"><Logo size={30} />Tomato AI<button className="menu" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Close' : 'Menu'}</button></div>
          <nav aria-label="Main">{NAV.map(([group, items]) => <div key={group}><p>{group}</p>
            {items.map(([to, name, icon]) => <Link key={to} href={to} onClick={() => setOpen(false)} aria-current={(to === '/' ? path === '/' : path.startsWith(to)) ? 'page' : undefined}><Icon name={icon} />{name}</Link>)}
          </div>)}</nav>
          <footer>
            <Theme />
            <div className="account"><span className="avatar" aria-hidden="true">{me.data.email[0]!.toUpperCase()}</span>
              {me.data.email === LOCAL ? <div><strong>Local mode</strong><small>Sign-in is off</small></div>
                : <><div><strong title={me.data.email}>{me.data.email}</strong><small>{me.data.role === 'viewer' ? 'Read-only' : 'Admin'}</small></div>
                  <button className="out" aria-label="Sign out" title="Sign out" onClick={signOut}><Icon name="signOut" /></button></>}
            </div>
          </footer>
        </div>
        <main><Boundary key={path}>
          <Switch>
            <Route path="/" component={Overview} />
            <Route path="/teams" component={Teams} />
            <Route path="/teams/:id">{(p) => <Team id={p.id} />}</Route>
            <Route path="/providers" component={Providers} />
            <Route path="/prompts" component={Prompts} />
            <Route path="/prompts/:id">{(p) => <Prompt id={p.id} />}</Route>
            <Route path="/evals" component={Evals} />
            <Route path="/evals/:id">{(p) => <EvalRun id={p.id} />}</Route>
            <Route path="/experiments" component={Experiments} />
            <Route path="/traces" component={Traces} />
            <Route path="/traces/:id">{(p) => <Trace id={p.id} />}</Route>
            <Route path="/agent" component={Agent} />
            <Route><h1>Page not found</h1><p><Link href="/">Back to the overview</Link></p></Route>
          </Switch>
        </Boundary></main>
      </div>
    </MeContext>
  )
}

function Login() {
  const send = useSend()
  const [form, setForm] = useState({ email: '', password: '' })
  return (
    <div className="login">
      <aside>
        <div className="brand"><Logo size={34} />Tomato AI Platform</div>
        <p>Every model call, through one gateway.</p>
        <Logo size={520} />
      </aside>
      <form onSubmit={(e) => { e.preventDefault(); send.mutate(['POST', '/api/auth/login', form]) }}>
        <h1>Sign in</h1>
        <label>Email<input type="email" autoComplete="username" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></label>
        <label>Password<input type="password" autoComplete="current-password" required value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></label>
        <Problem error={send.error} />
        <button className="primary" disabled={send.isPending}>Sign in</button>
      </form>
    </div>
  )
}

const client = new QueryClient({ defaultOptions: { queries: { retry: (n, err) => n < 2 && !((err as { status?: number }).status! < 500), staleTime: 2000 } } })
createRoot(document.getElementById('root')!).render(<StrictMode><QueryClientProvider client={client}><App /></QueryClientProvider></StrictMode>)
