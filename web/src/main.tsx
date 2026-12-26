import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query'
import { StrictMode, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Link, Route, Switch, useLocation } from 'wouter'
import { call, MeContext, useGet, useSend, type Me } from './api.ts'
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

const NAV = [['/', 'Overview'], ['/teams', 'Teams'], ['/providers', 'Providers'], ['/prompts', 'Prompts'], ['/evals', 'Evals'], ['/experiments', 'Experiments'], ['/traces', 'Traces'], ['/agent', 'Refund agent']]

function App() {
  const me = useGet<Me>('/api/me')
  const client = useQueryClient()
  const [path] = useLocation()
  if (me.isPending) return null
  if (!me.data) return <Login />
  const signOut = async () => { await call('POST', '/api/auth/logout'); client.clear(); location.assign('/') }
  return (
    <MeContext value={me.data}>
      <div className="shell">
        <nav className="side" aria-label="Main">
          <div className="brand">Tomato AI</div>
          {NAV.map(([to, name]) => <Link key={to} href={to} aria-current={(to === '/' ? path === '/' : path.startsWith(to)) ? 'page' : undefined}>{name}</Link>)}
          <footer>{me.data.email}{me.data.role === 'viewer' && ' (read-only)'}<br /><button className="plain" onClick={signOut}>Sign out</button></footer>
        </nav>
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
      <form className="panel" onSubmit={(e) => { e.preventDefault(); send.mutate(['POST', '/api/auth/login', form]) }}>
        <div className="brand" style={{ padding: 0 }}>Tomato AI Platform</div>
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
