import { lazy, Suspense, useCallback, useEffect, useState, type FormEvent } from 'react'
import {
  Activity, AlertTriangle, ArrowDownToLine, ArrowRight, BarChart3, Bell, Boxes, Building2,
  ArrowUpRight, CalendarDays, CheckCircle2, ChevronDown, ClipboardCheck, Cog, Cpu, Database,
  Eye, Factory, FolderKanban, Gauge, LayoutDashboard, LogOut, Plus, Radio, Search, Settings2,
  ShieldCheck, Sparkles, Users, Wrench,
} from 'lucide-react'

const Charts = lazy(() => import('./Charts'))

type Role = 'admin' | 'manager' | 'inspector' | 'operator'
type User = { id: string; email: string; name: string; role: Role; factoryId: string | null }
type Factory = { id: string; name: string; location: string }
type Summary = {
  produced: number; accepted: number; rejected: number; efficiency: number
  inspectionCount: number; inspectionRejects: number; machines: number; machineAlerts: number
}
type Machine = {
  id: string; name: string; line: string; temperature_limit_c: string; vibration_limit_mm_s: string
  temperature_c?: string; vibration_mm_s?: string; is_anomaly?: boolean; observed_at?: string
  vibration_avg_24h?: string
}
type ProductionEvent = {
  id: string; product_name: string; produced: number; accepted: number; rejected: number
  recorded_at: string; machine_name?: string
}
type Inspection = {
  id: string; product_name: string; file_name: string; defect_class: string | null
  confidence: string | null; decision: 'accepted' | 'rejected'; created_at: string; inspector?: string
}
type Analytics = {
  daily: { day: string; produced: number; rejected: number }[]
  products: { product: string; produced: number; rejected: number }[]
  totals: { produced: number; accepted: number; rejected: number }
}
type Employee = { id: string; name: string; email: string; role: Role; created_at: string }
type ActivityItem = { id: number; action: string; entity: string; created_at: string; employee?: string; factory?: string }
type ProjectStatus = 'planning' | 'active' | 'on_hold' | 'completed'
type Project = {
  id: string; name: string; description: string; owner_name: string; status: ProjectStatus
  progress: number; target_date: string | null; created_at: string; updated_at: string
}
type StorageRecord = {
  id: string; operation: string; title: string; detail: string; status: string
  recorded_at: string; factory_name: string
}
type StorageOverview = {
  databases: { operation: string; database: string; record_count: number; related_records?: number; latest_at: string | null }[]
  production: { produced: number; accepted: number; rejected: number; producedLast24Hours: number; ratePerHour: number; yield: number; rejectRate: number }
  recentRecords: StorageRecord[]
  updates: ActivityItem[]
}
type IntegrationHealth = { status: string; database: string; mqtt: boolean; yolo: 'not_configured' | 'unreachable' | 'weights_missing' | 'ready' }
type Page = 'Overview' | 'Inspections' | 'Production' | 'Machines' | 'Analytics' | 'Projects' | 'Storage' | 'Enterprise'

const icons = {
  Overview: LayoutDashboard,
  Inspections: ClipboardCheck,
  Production: Boxes,
  Machines: Gauge,
  Analytics: BarChart3,
  Projects: FolderKanban,
  Storage: Database,
  Enterprise: Building2,
}

const numberFormat = new Intl.NumberFormat('en-US')
const dateFormat = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

export default function App() {
  const [token, setToken] = useState(() => localStorage.getItem('forgesight-token') ?? '')
  const [user, setUser] = useState<User | null>(null)
  const [factories, setFactories] = useState<Factory[]>([])
  const [factoryId, setFactoryId] = useState('')
  const [page, setPage] = useState<Page>('Overview')
  const [requestedPage, setRequestedPage] = useState<Page | null>(null)
  const [summary, setSummary] = useState<Summary | null>(null)
  const [machines, setMachines] = useState<Machine[]>([])
  const [events, setEvents] = useState<ProductionEvent[]>([])
  const [inspections, setInspections] = useState<Inspection[]>([])
  const [analyticsData, setAnalyticsData] = useState<Analytics | null>(null)
  const [employees, setEmployees] = useState<Employee[]>([])
  const [activity, setActivity] = useState<ActivityItem[]>([])
  const [projects, setProjects] = useState<Project[]>([])
  const [storageOverview, setStorageOverview] = useState<StorageOverview | null>(null)
  const [integrationHealth, setIntegrationHealth] = useState<IntegrationHealth | null>(null)
  const [connectionStatus, setConnectionStatus] = useState<'checking' | 'connected' | 'offline'>('checking')
  const [period, setPeriod] = useState('7d')
  const [interval, setInterval] = useState('day')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const request = useCallback(async <T,>(path: string, options: RequestInit = {}, needsFactory = true): Promise<T> => {
    const headers = new Headers(options.headers)
    if (token) headers.set('Authorization', `Bearer ${token}`)
    if (needsFactory && factoryId) headers.set('x-factory-id', factoryId)
    if (options.body && !(options.body instanceof FormData)) headers.set('Content-Type', 'application/json')
    const response = await fetch(`/api${path}`, { ...options, headers })
    const contentType = response.headers.get('content-type') ?? ''
    if (!response.ok) {
      const body = contentType.includes('application/json') ? await response.json() : null
      throw new Error(body?.error ?? `Request failed (${response.status}).`)
    }
    if (contentType.includes('application/json')) return response.json() as Promise<T>
    return response.blob() as Promise<T>
  }, [token, factoryId])

  const loadWorkspace = useCallback(async (selectedPeriod = period, selectedInterval = interval) => {
    if (!token || !user) return
    setError('')
    try {
      const [nextSummary, nextMachines, nextEvents, nextInspections, nextAnalytics, nextProjects, nextStorage] = await Promise.all([
        request<Summary>('/dashboard/summary'),
        request<Machine[]>('/machines'),
        request<ProductionEvent[]>('/production/events'),
        request<Inspection[]>('/inspections'),
        request<Analytics>(`/analytics?period=${selectedPeriod}&interval=${selectedInterval}`),
        request<Project[]>('/projects'),
        request<StorageOverview>('/storage'),
      ])
      setSummary(nextSummary)
      setMachines(nextMachines)
      setEvents(nextEvents)
      setInspections(nextInspections)
      setAnalyticsData(nextAnalytics)
      setProjects(nextProjects)
      setStorageOverview(nextStorage)
      if (user.role === 'admin' || user.role === 'manager') {
        const [nextEmployees, nextActivity] = await Promise.all([
          request<Employee[]>('/users'),
          request<ActivityItem[]>('/activity'),
        ])
        setEmployees(nextEmployees)
        setActivity(nextActivity)
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to load factory data.')
    }
  }, [token, user, period, interval, request])

  useEffect(() => {
    if (!token) return
    request<{ user: User }>('/auth/me', {}, false)
      .then(({ user: current }) => {
        setUser(current)
        if (current.factoryId) setFactoryId(current.factoryId)
      })
      .catch(() => {
        localStorage.removeItem('forgesight-token')
        setToken('')
        setUser(null)
      })
  }, [token, request])

  useEffect(() => {
    request<IntegrationHealth>('/health', {}, false)
      .then((health) => {
        setIntegrationHealth(health)
        setConnectionStatus(health.database === 'connected' ? 'connected' : 'offline')
      })
      .catch(() => {
        setIntegrationHealth(null)
        setConnectionStatus('offline')
      })
  }, [token, request])

  useEffect(() => {
    if (!user || !token) return
    request<Factory[]>('/factories')
      .then((rows) => {
        setFactories(rows)
        if (!factoryId && rows[0]) setFactoryId(rows[0].id)
      })
      .catch((reason) => setError(reason instanceof Error ? reason.message : 'Unable to load factories.'))
  }, [user, token, request, factoryId])

  useEffect(() => { void loadWorkspace() }, [loadWorkspace])
  useEffect(() => {
    if (!user || !token) return
    const timer = window.setInterval(() => { void loadWorkspace() }, 30000)
    return () => window.clearInterval(timer)
  }, [user, token, loadWorkspace])

  const currentFactory = factories.find((factory) => factory.id === factoryId)
  const rejectedPercent = summary?.produced ? (summary.rejected / summary.produced) * 100 : 0
  const chartData = analyticsData?.daily ?? []

  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setError('')
    const values = new FormData(event.currentTarget)
    try {
      const result = await request<{ token: string; user: User }>('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: values.get('email'), password: values.get('password') }),
      }, false)
      localStorage.setItem('forgesight-token', result.token)
      setToken(result.token)
      setUser(result.user)
      setFactoryId(result.user.factoryId ?? '')
      setPage(requestedPage ?? 'Overview')
      setRequestedPage(null)
      setNotice(`Welcome back, ${result.user.name}.`)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to sign in.')
    } finally {
      setBusy(false)
    }
  }

  function signOut() {
    localStorage.removeItem('forgesight-token')
    setToken('')
    setUser(null)
    setSummary(null)
  }

  async function submitForm(event: FormEvent<HTMLFormElement>, path: string, success: string, multipart = false) {
    event.preventDefault()
    setBusy(true)
    setError('')
    const form = event.currentTarget
    const values = new FormData(form)
    const formData = Object.fromEntries(values.entries())
    const payload: Record<string, FormDataEntryValue | number | null> = { ...formData }
    if (path === '/production/events') {
      for (const key of ['produced', 'accepted', 'rejected']) payload[key] = Number(formData[key])
      payload.machineId = formData.machineId || null
    }
    if (path === '/machines') {
      payload.temperatureLimitC = Number(formData.temperatureLimitC)
      payload.vibrationLimitMmS = Number(formData.vibrationLimitMmS)
    }
    if (path === '/projects') {
      payload.progress = Number(formData.progress)
      payload.targetDate = formData.targetDate || null
    }
    const body = multipart ? values : JSON.stringify(payload)
    try {
      await request(path, { method: 'POST', body: body as BodyInit })
      setNotice(success)
      form.reset()
      await loadWorkspace()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to save changes.')
    } finally {
      setBusy(false)
    }
  }

  async function exportReport(format: 'pdf' | 'xlsx') {
    setBusy(true)
    try {
      const blob = await request<Blob>(`/reports/export?period=${period}&interval=${interval}&format=${format}`)
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = `quality-report.${format}`
      anchor.click()
      URL.revokeObjectURL(url)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to export report.')
    } finally {
      setBusy(false)
    }
  }

  async function updateProject(event: FormEvent<HTMLFormElement>, projectId: string) {
    event.preventDefault()
    setBusy(true)
    setError('')
    const values = new FormData(event.currentTarget)
    try {
      await request(`/projects/${projectId}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: values.get('status'), progress: Number(values.get('progress')) }),
      })
      setNotice('Project progress updated.')
      await loadWorkspace()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to update project.')
    } finally {
      setBusy(false)
    }
  }

  if (!token || !user) {
    return <LoginPage onSubmit={login} busy={busy} error={error} connectionStatus={connectionStatus} onProjectRequest={() => setRequestedPage('Projects')} />
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-icon"><Factory size={21} strokeWidth={2.2} /></div>
          <div><strong>ForgeSight</strong><span>QUALITY OPERATIONS</span></div>
        </div>
        <div className="plant-label">WORKSPACE</div>
        <div className="factory-select-wrap">
          <Building2 size={16} />
          <select aria-label="Select factory" value={factoryId} onChange={(event) => setFactoryId(event.target.value)}>
            {factories.map((factory) => <option value={factory.id} key={factory.id}>{factory.name}</option>)}
          </select>
          <ChevronDown size={14} className="select-chevron" />
        </div>
        <nav className="main-nav" aria-label="Main navigation">
          {(Object.keys(icons) as Page[]).filter((item) =>
            (item !== 'Enterprise' || user.role === 'admin' || user.role === 'manager') &&
            (item !== 'Inspections' || user.role !== 'operator'),
          ).map((item) => {
            const Icon = icons[item]
            return <button key={item} className={`nav-item ${page === item ? 'active' : ''}`} onClick={() => setPage(item)}>
              <Icon size={18} strokeWidth={1.9} /><span>{item}</span>
              {item === 'Machines' && (summary?.machineAlerts ?? 0) > 0 && <b className="nav-badge">{summary?.machineAlerts}</b>}
            </button>
          })}
        </nav>
        <div className="sidebar-bottom">
          <div className="integration-card">
            <div className="integration-icon"><Activity size={17} /></div>
            <strong>{integrationHealth?.mqtt ? 'MQTT configured' : 'Telemetry not connected'}</strong>
            <span>Machine feed status from API configuration</span>
            <a href="#integration-note" onClick={() => setPage('Machines')}>View connection guide <span>→</span></a>
          </div>
          <button className="nav-item logout" onClick={signOut}><LogOut size={18} /><span>Sign out</span></button>
        </div>
      </aside>

      <main className="main-area">
        <header className="topbar">
          <div className="breadcrumb"><span>Factory</span><span className="crumb-slash">/</span><strong>{page}</strong></div>
          <div className="topbar-actions">
            <span className="live-status"><i /> Live workspace</span>
            <button className="icon-button" aria-label="Notifications"><Bell size={18} /><i className="notification-dot" /></button>
            <div className="user-chip"><div className="avatar">{initials(user.name)}</div><div className="user-chip-copy"><strong>{user.name}</strong><span>{user.role}</span></div></div>
          </div>
        </header>

        <div className="page-content">
          {error && <div className="alert alert-error" role="alert"><AlertTriangle size={17} />{error}<button onClick={() => setError('')} aria-label="Dismiss error">×</button></div>}
          {notice && <div className="alert alert-success"><CheckCircle2 size={17} />{notice}<button onClick={() => setNotice('')} aria-label="Dismiss notice">×</button></div>}
          {!factories.length && <div className="alert alert-error"><AlertTriangle size={17} />No factory is available for this account. Ask an administrator to assign one.</div>}
          {page === 'Overview' && <Overview summary={summary} machines={machines} inspections={inspections} projects={projects} chartData={chartData} rejectedPercent={rejectedPercent} factoryName={currentFactory?.name ?? 'Factory'} canInspect={user.role !== 'operator'} onNavigate={setPage} />}
          {page === 'Inspections' && <InspectionsPage inspections={inspections} busy={busy} yoloStatus={integrationHealth?.yolo ?? 'not_configured'} onSubmit={(event) => submitForm(event, '/inspections', 'Inspection complete.', true)} />}
          {page === 'Production' && <ProductionPage events={events} machines={machines} busy={busy} canRecord={user.role !== 'inspector'} onSubmit={(event) => submitForm(event, '/production/events', 'Production record saved.')} />}
          {page === 'Machines' && <MachinesPage machines={machines} canManage={user.role === 'admin' || user.role === 'manager'} canSubmitTelemetry={user.role !== 'inspector'} busy={busy} onAddMachine={(event) => submitForm(event, '/machines', 'Machine added.')} onRefresh={() => loadWorkspace()} request={request} />}
          {page === 'Analytics' && <AnalyticsPage data={analyticsData} period={period} setPeriod={setPeriod} interval={interval} setInterval={setInterval} busy={busy} onExport={exportReport} />}
          {page === 'Projects' && <ProjectsPage projects={projects} user={user} busy={busy} onCreate={(event) => submitForm(event, '/projects', 'Project created.')} onUpdate={updateProject} />}
          {page === 'Storage' && <StoragePage data={storageOverview} factoryName={currentFactory?.name ?? 'All organizations'} canViewAudit={user.role === 'admin' || user.role === 'manager'} />}
          {page === 'Enterprise' && <EnterprisePage user={user} factories={factories} employees={employees} activity={activity} busy={busy} onAddUser={(event) => submitForm(event, '/users', 'Employee account created.')} onAddFactory={(event) => submitForm(event, '/factories', 'Factory added.')} />}
          <footer className="page-footer"><span>ForgeSight Quality Operations</span><span>{currentFactory?.location || 'Multi-factory workspace'} <i className="footer-dot" /> Data refreshes every 30 seconds</span></footer>
        </div>
      </main>
    </div>
  )
}

function LoginPage({ onSubmit, busy, error, connectionStatus, onProjectRequest }: {
  onSubmit: (event: FormEvent<HTMLFormElement>) => void
  busy: boolean
  error: string
  connectionStatus: 'checking' | 'connected' | 'offline'
  onProjectRequest: () => void
}) {
  const capabilities = [
    { icon: Eye, title: 'AI inspection', detail: 'Vision defect detection' },
    { icon: Boxes, title: 'Production', detail: 'Shift output & quality' },
    { icon: Gauge, title: 'Machine health', detail: 'Live sensor monitoring' },
    { icon: BarChart3, title: 'Analytics', detail: 'Trends & exportable reports' },
    { icon: FolderKanban, title: 'Projects underway', detail: 'Milestones & delivery progress' },
    { icon: Building2, title: 'Enterprise', detail: 'People, plants & audit log' },
  ]

  return <main className="login-shell">
    <section className="login-art">
      <header className="landing-header">
        <a className="login-brand" href="#" aria-label="ForgeSight home"><span className="brand-icon"><Factory size={21} /></span><strong>ForgeSight</strong><span className="brand-divider" /><span className="brand-edition">INDUSTRIAL INTELLIGENCE</span></a>
        <div className={`connection-chip ${connectionStatus}`} role="status">
          <span className={`connection-pulse ${connectionStatus}`} />
          {connectionStatus === 'connected' ? 'Systems operational' : connectionStatus === 'checking' ? 'Connecting to platform' : 'Platform unavailable'}
        </div>
      </header>

      <div className="landing-hero">
        <div className="login-story">
          <span className="eyebrow landing-eyebrow"><span className="eyebrow-mark"><Sparkles size={13} /></span> INTELLIGENCE FOR THE FACTORY FLOOR</span>
          <h1>Precision in every part.<br /><span>Clarity in every shift.</span></h1>
          <p>Turn inspections, production and machine signals into one confident view of your operation. Catch quality drift early and keep every team in sync.</p>
          <div className="landing-actions">
            <a className="button button-primary landing-primary" href="#workspace-login">Enter your workspace <ArrowRight size={16} /></a>
            <a className="landing-secondary" href="#platform-capabilities">Explore the platform <span>↓</span></a>
          </div>
          <div className="login-proof"><span><ShieldCheck size={16} /> Traceable by design</span><span><Radio size={16} /> Connected operations</span></div>
        </div>

        <div className="mechanical-scene" aria-hidden="true">
          <div className="scene-grid" />
          <div className="scene-orbit orbit-outer" />
          <div className="scene-orbit orbit-inner" />
          <div className="machine-stage">
            <div className="machine-base" />
            <div className="machine-column" />
            <div className="machine-arm machine-arm-back" />
            <div className="machine-joint machine-joint-top"><Cog size={68} strokeWidth={1} /></div>
            <div className="machine-arm machine-arm-front" />
            <div className="machine-joint machine-joint-bottom"><Cog size={46} strokeWidth={1.1} /></div>
            <div className="machine-tool"><span /></div>
            <div className="machine-platform"><i /><i /><i /></div>
            <div className="machine-scan" />
            <div className="scene-core"><Cpu size={27} strokeWidth={1.2} /><span>AI</span></div>
          </div>
          <div className="scene-label scene-label-top"><span className="scene-label-dot" />VISION SYSTEM <strong>ACTIVE</strong></div>
          <div className="scene-label scene-label-bottom"><Activity size={13} /> LINE 04 <span>OPTIMAL</span></div>
          <div className="scene-coordinate">37°46'49.0"N<br />122°25'09.8"W</div>
          <div className="scene-crosshair crosshair-one">+</div><div className="scene-crosshair crosshair-two">+</div>
        </div>
        <a className="hero-project-card" href="#workspace-login" onClick={onProjectRequest}>
          <span className="hero-project-icon"><FolderKanban size={18} /></span>
          <span className="hero-project-copy"><small>PROJECTS UNDERWAY</small><strong>From milestone to handoff</strong><em>Track owners and delivery progress</em></span>
          <ArrowUpRight size={16} />
        </a>
      </div>

      <section className="capability-section" id="platform-capabilities">
        <div className="capability-heading"><span>ONE PLATFORM. EVERY CRITICAL SIGNAL.</span><span>01 — 06</span></div>
        <div className="capability-grid">{capabilities.map(({ icon: Icon, title, detail }, index) =>
          <a className="capability-card" href="#workspace-login" key={title} onClick={title === 'Projects underway' ? onProjectRequest : undefined}>
            <span className="capability-icon"><Icon size={17} strokeWidth={1.7} /></span>
            <span className="capability-copy"><strong>{title}</strong><small>{detail}</small></span>
            <span className="capability-index">0{index + 1}</span>
          </a>,
        )}</div>
        <div className="landing-footer"><span>FORGE SIGHT / QUALITY OPERATIONS</span><span><Database size={13} /> Operational data securely persisted</span></div>
      </section>
    </section>

    <aside className="login-panel" id="workspace-login">
      <div className="login-card">
        <div className="login-card-top"><span className="login-card-icon"><Factory size={19} /></span><span className="login-card-label">SECURE WORKSPACE</span><span className="login-card-index">01 / 01</span></div>
        <span className="eyebrow">WELCOME BACK</span>
        <h2>Your factory,<br />in focus.</h2>
        <p className="muted">Sign in with your company account to continue.</p>
        {error && <div className="alert alert-error" role="alert"><AlertTriangle size={17} />{error}</div>}
        <form className="login-form" onSubmit={onSubmit}>
          <label>Email address<input name="email" type="email" autoComplete="username" placeholder="you@company.com" required /></label>
          <label>Password<input name="password" type="password" autoComplete="current-password" placeholder="Enter your password" required /></label>
          <button className="button button-primary login-submit" disabled={busy}>{busy ? 'Signing in…' : 'Sign in to ForgeSight'}<ArrowRight size={16} /></button>
        </form>
        <div className="login-security"><ShieldCheck size={15} /> Protected with role-based access</div>
        <div className="login-connection">
          <span className={`connection-pulse ${connectionStatus}`} />
          <span><strong>{connectionStatus === 'connected' ? 'Database connected' : connectionStatus === 'checking' ? 'Checking secure connection' : 'Connection unavailable'}</strong><small>{connectionStatus === 'connected' ? 'Ready to sync your factory data' : connectionStatus === 'checking' ? 'Verifying API and database status' : 'Check that the API and database are running'}</small></span>
          <Database size={16} />
        </div>
        <p className="login-footnote">Need access? Contact your workspace administrator.</p>
      </div>
      <div className="login-panel-footer"><span>FORGE SIGHT</span><span>INDUSTRIAL AI · QUALITY SYSTEMS</span></div>
    </aside>
  </main>
}

function Overview({ summary, machines, inspections, projects, chartData, rejectedPercent, factoryName, canInspect, onNavigate }: {
  summary: Summary | null; machines: Machine[]; inspections: Inspection[]; projects: Project[]; chartData: Analytics['daily']
  rejectedPercent: number; factoryName: string; canInspect: boolean; onNavigate: (page: Page) => void
}) {
  const recent = inspections.slice(0, 4)
  const underwayProjects = projects.filter((project) => project.status !== 'completed').slice(0, 3)
  const activeCount = projects.filter((project) => project.status === 'active').length
  return <div className="page-stack">
    <section className="page-heading">
      <div><span className="eyebrow">{new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric' }).format(new Date()).toUpperCase()} · OPERATIONS OVERVIEW</span>
        <h1>Good morning, team <span className="heading-spark">✳</span></h1><p className="muted">Here’s the quality pulse at <strong>{factoryName}</strong> today.</p></div>
      {canInspect && <button className="button button-primary" onClick={() => onNavigate('Inspections')}><Plus size={16} /> New inspection</button>}
    </section>
    <section className="kpi-grid">
      <Kpi label="Units produced" value={numberFormat.format(summary?.produced ?? 0)} change={`${summary?.inspectionCount ?? 0} image checks today`} icon={ClipboardCheck} tone="violet" />
      <Kpi label="Accepted units" value={numberFormat.format(summary?.accepted ?? 0)} change={`${(summary?.efficiency ?? 0).toFixed(1)}% first-pass yield`} icon={CheckCircle2} tone="green" />
      <Kpi label="Rejected units" value={numberFormat.format(summary?.rejected ?? 0)} change={`${rejectedPercent.toFixed(1)}% of output`} icon={AlertTriangle} tone="orange" />
      <Kpi label="Machine alerts" value={numberFormat.format(summary?.machineAlerts ?? 0)} change={`${summary?.machines ?? 0} monitored assets`} icon={Gauge} tone="blue" />
    </section>
    <section className="panel project-overview-card">
      <div className="panel-heading">
        <div><h2>Projects underway</h2><p>Milestones and delivery progress across this factory</p></div>
        <button className="text-button" onClick={() => onNavigate('Projects')}>Open projects <span>→</span></button>
      </div>
      {underwayProjects.length ? <div className="project-overview-list">
        {underwayProjects.map((project) => <button className="project-overview-row" key={project.id} onClick={() => onNavigate('Projects')}>
          <span className="project-overview-name"><strong>{project.name}</strong><small>{project.owner_name || 'Owner not assigned'}</small></span>
          <span className="project-overview-progress"><i><b style={{ width: `${project.progress}%` }} /></i><small>{project.progress}%</small></span>
          <span className={`project-status status-${project.status}`}>{project.status.replace('_', ' ')}</span>
        </button>)}
      </div> : <div className="project-overview-empty"><span className="project-overview-total">{activeCount}</span><span><strong>No active projects yet</strong><small>Create a project to track owners, milestones, and delivery.</small></span><button className="button button-subtle" onClick={() => onNavigate('Projects')}>View project tracker</button></div>}
    </section>
    <section className="overview-grid">
      <article className="panel production-panel">
        <div className="panel-heading"><div><h2>Production quality</h2><p>Output and rejected units · last 7 days</p></div><button className="text-button" onClick={() => onNavigate('Analytics')}>View reports <span>→</span></button></div>
        <div className="chart-legend"><span><i className="legend-dot teal" /> Units produced</span><span><i className="legend-dot coral" /> Rejected</span></div>
        <div className="chart-area"><Suspense fallback={<div className="chart-loading">Preparing production chart…</div>}><Charts kind="production" data={chartData} /></Suspense></div>
        <div className="chart-footnote"><span><i className="pulse-dot" /> Data from recorded production</span><strong>{numberFormat.format(summary?.produced ?? 0)} <small>units today</small></strong></div>
      </article>
      <article className="panel health-panel">
        <div className="panel-heading"><div><h2>Machine health</h2><p>Latest sensor readings</p></div><button className="more-button" onClick={() => onNavigate('Machines')}>•••</button></div>
        <div className="machine-mini-list">{machines.slice(0, 4).map((machine) => <div className="machine-mini" key={machine.id}>
          <div className={`machine-icon ${machine.is_anomaly ? 'machine-icon-warn' : ''}`}><Settings2 size={17} /></div>
          <div className="machine-mini-copy"><strong>{machine.name}</strong><span>{machine.line || 'Production line'}</span></div>
          <div className="machine-reading"><strong>{machine.temperature_c ? `${Number(machine.temperature_c).toFixed(1)}°` : '—'}</strong><span>temperature</span></div>
          <span className={`status-pill ${machine.is_anomaly ? 'status-warn' : 'status-good'}`}><i />{machine.is_anomaly ? 'Alert' : machine.observed_at ? 'Normal' : 'Waiting'}</span>
        </div>)}{machines.length === 0 && <EmptyState icon={Gauge} title="No machines yet" text="Add a machine and configure MQTT to start monitoring." />}</div>
        <button className="panel-bottom-link" onClick={() => onNavigate('Machines')}>Open machine health <span>→</span></button>
      </article>
    </section>
    <section className="panel inspections-panel">
      <div className="panel-heading"><div><h2>Recent inspections</h2><p>Most recent image-based quality checks</p></div><button className="text-button" onClick={() => onNavigate('Inspections')}>All inspections <span>→</span></button></div>
      {recent.length ? <InspectionTable inspections={recent} /> : <EmptyState icon={ClipboardCheck} title="No inspections recorded" text="Upload an image to start inspecting products. YOLO model weights are required for live results." />}
    </section>
  </div>
}

function ProjectsPage({ projects, user, busy, onCreate, onUpdate }: {
  projects: Project[]; user: User; busy: boolean
  onCreate: (event: FormEvent<HTMLFormElement>) => void
  onUpdate: (event: FormEvent<HTMLFormElement>, projectId: string) => void
}) {
  const canManage = user.role === 'admin' || user.role === 'manager'
  const underway = projects.filter((project) => project.status === 'active')
  const averageProgress = underway.length
    ? Math.round(underway.reduce((total, project) => total + project.progress, 0) / underway.length)
    : 0
  const counts = {
    planning: projects.filter((project) => project.status === 'planning').length,
    active: underway.length,
    on_hold: projects.filter((project) => project.status === 'on_hold').length,
    completed: projects.filter((project) => project.status === 'completed').length,
  }
  return <div className="page-stack">
    <section className="page-heading">
      <div><span className="eyebrow">PROJECT DELIVERY</span><h1>Projects underway</h1><p className="muted">Plan factory initiatives, track milestones, and keep delivery progress visible.</p></div>
      <span className="role-tag"><FolderKanban size={15} />{projects.length} projects</span>
    </section>
    <section className="project-metrics-grid">
      <article className="project-metric-card"><span>Active projects</span><strong>{counts.active}</strong><small>{averageProgress}% average progress</small></article>
      <article className="project-metric-card"><span>In planning</span><strong>{counts.planning}</strong><small>Preparing to start</small></article>
      <article className="project-metric-card"><span>On hold</span><strong>{counts.on_hold}</strong><small>Awaiting next action</small></article>
      <article className="project-metric-card"><span>Completed</span><strong>{counts.completed}</strong><small>Delivered initiatives</small></article>
    </section>
    {canManage && <form className="panel form-panel project-create-form" onSubmit={onCreate}>
      <div className="panel-heading"><div><h2>Start a project</h2><p>New projects are saved to this factory’s PostgreSQL workspace.</p></div><div className="panel-icon mint"><Plus size={18} /></div></div>
      <div className="project-create-grid">
        <label>Project name<input name="name" required minLength={2} maxLength={120} placeholder="e.g. Line 2 vision upgrade" /></label>
        <label>Project lead<input name="ownerName" maxLength={120} placeholder="Assign an owner" /></label>
        <label>Target date<input name="targetDate" type="date" /></label>
        <label className="project-description-field">Description<textarea name="description" rows={2} maxLength={1000} placeholder="What outcome will this project deliver?" /></label>
        <input type="hidden" name="progress" value="0" />
        <button className="button button-primary" disabled={busy}><Plus size={16} />Create project</button>
      </div>
    </form>}
    <section className="project-list">
      {projects.map((project) => <article className="panel project-card" key={project.id}>
        <div className="project-card-top">
          <span className="project-card-icon"><FolderKanban size={18} /></span>
          <span className={`project-status status-${project.status}`}>{project.status.replace('_', ' ')}</span>
        </div>
        <div className="project-card-title"><div><h2>{project.name}</h2><p>{project.description || 'No project description added.'}</p></div><span className="project-progress-value">{project.progress}%</span></div>
        <div className="project-progress-track" role="progressbar" aria-label={`${project.name} progress`} aria-valuenow={project.progress} aria-valuemin={0} aria-valuemax={100}><i style={{ width: `${project.progress}%` }} /></div>
        <div className="project-meta"><span><Users size={14} />{project.owner_name || 'Owner not assigned'}</span><span><CalendarDays size={14} />{project.target_date ? new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(`${project.target_date}T00:00:00`)) : 'No target date'}</span></div>
        {canManage && <form className="project-update-form" key={`${project.id}-${project.status}-${project.progress}`} onSubmit={(event) => onUpdate(event, project.id)}>
          <label>Status<select name="status" defaultValue={project.status}><option value="planning">Planning</option><option value="active">Active</option><option value="on_hold">On hold</option><option value="completed">Completed</option></select></label>
          <label>Progress %<input name="progress" type="number" min="0" max="100" step="1" defaultValue={project.progress} required /></label>
          <button className="button button-subtle" disabled={busy}>Save update</button>
        </form>}
      </article>)}
      {!projects.length && <div className="panel"><EmptyState icon={FolderKanban} title="No projects in this workspace" text={canManage ? 'Create a project above to start tracking delivery progress.' : 'Projects created for this factory will appear here.'} /></div>}
    </section>
  </div>
}

function StoragePage({ data, factoryName, canViewAudit }: { data: StorageOverview | null; factoryName: string; canViewAudit: boolean }) {
  const production = data?.production
  const records = data?.recentRecords ?? []
  const updates = data?.updates ?? []
  return <div className="page-stack">
    <section className="page-heading">
      <div><span className="eyebrow">OPERATIONAL DATA STORAGE</span><h1>Storage &amp; workflows</h1><p className="muted">A live view of records and production metrics stored for <strong>{factoryName}</strong>.</p></div>
      <span className="role-tag"><Database size={15} />{data?.databases.length ?? 5} connected stores</span>
    </section>
    <section className="storage-database-grid">
      {(data?.databases ?? []).map((database) => <article className="storage-database-card" key={database.database}>
        <div className="storage-database-icon"><Database size={16} /></div>
        <span className="storage-operation">{database.operation}</span>
        <strong>{numberFormat.format(database.record_count)}</strong>
        <code>{database.database}</code>
        {database.related_records !== undefined && <small>{numberFormat.format(database.related_records)} telemetry readings</small>}
        <small>{database.latest_at ? `Updated ${dateFormat.format(new Date(database.latest_at))}` : 'No records yet'}</small>
      </article>)}
      {!data && <div className="panel storage-loading"><EmptyState icon={Database} title="Storage summary unavailable" text="The API will load database totals and recent records when it reconnects." /></div>}
    </section>
    <section className="panel storage-production-panel">
      <div className="panel-heading"><div><h2>Production performance</h2><p>All-time output aggregated from this factory’s production database.</p></div><span className="table-count">PostgreSQL · quality_production</span></div>
      <div className="storage-production-grid">
        <div><span>Total produced</span><strong>{numberFormat.format(production?.produced ?? 0)}</strong></div>
        <div><span>Accepted units</span><strong className="text-green">{numberFormat.format(production?.accepted ?? 0)}</strong></div>
        <div><span>Rejected units</span><strong className={production?.rejected ? 'text-orange' : ''}>{numberFormat.format(production?.rejected ?? 0)}</strong></div>
        <div><span>First-pass yield</span><strong>{(production?.yield ?? 0).toFixed(1)}%</strong></div>
      </div>
      <div className="storage-yield-track" aria-label={`${(production?.yield ?? 0).toFixed(1)}% production yield`}><i style={{ width: `${production?.yield ?? 0}%` }} /></div>
      <p className="storage-yield-note">{(production?.rejectRate ?? 0).toFixed(1)}% reject rate · {numberFormat.format(production?.producedLast24Hours ?? 0)} units in the last 24 hours ({(production?.ratePerHour ?? 0).toFixed(1)} units/hour) · Refreshes every 30 seconds.</p>
    </section>
    <section className="panel">
      <div className="panel-heading"><div><h2>Recent operational records</h2><p>Latest project, production, machine, and inspection records across this workspace.</p></div><span className="table-count">{records.length} records</span></div>
      {records.length ? <div className="table-scroll"><table className="data-table storage-record-table"><thead><tr><th>Operation</th><th>Record</th><th>Details</th><th>Status</th><th>Workspace</th><th>Updated</th></tr></thead><tbody>
        {records.map((record) => <tr key={record.id}><td>{record.operation}</td><td><strong>{record.title}</strong></td><td>{record.detail}</td><td><span className={`status-pill ${record.status === 'alert' || record.status === 'rejected' || record.status === 'on_hold' ? 'status-warn' : record.status === 'normal' || record.status === 'accepted' || record.status === 'completed' ? 'status-good' : 'status-neutral'}`}><i />{record.status.replace('_', ' ')}</span></td><td>{record.factory_name}</td><td>{dateFormat.format(new Date(record.recorded_at))}</td></tr>)}
      </tbody></table></div> : <EmptyState icon={Activity} title="No operational records yet" text="Projects, production runs, machine readings, and inspections will appear here as your team records work." />}
    </section>
    <section className="panel">
      <div className="panel-heading"><div><h2>Workflow &amp; audit updates</h2><p>Recent actions recorded for traceability.</p></div><Activity size={18} className="muted-icon" /></div>
      {updates.length ? <div className="activity-list">{updates.map((item) => <div className="activity-row" key={item.id}><span className="activity-mark"><CheckCircle2 size={15} /></span><div><strong>{item.employee ?? 'Former employee'} {item.action}</strong><span>{item.entity}{item.factory ? ` · ${item.factory}` : ''}</span></div><time>{dateFormat.format(new Date(item.created_at))}</time></div>)}</div> : <EmptyState icon={Activity} title={canViewAudit ? 'No workflow updates yet' : 'Audit updates are restricted'} text={canViewAudit ? 'Operational changes and sign-ins will be listed here.' : 'Managers and administrators can review recent audit activity.'} />}
    </section>
    <p className="storage-future-note"><Sparkles size={15} /> Structured operation-level records keep future analytics and AI/ML integrations grounded in traceable production data.</p>
  </div>
}

function Kpi({ label, value, change, icon: Icon, tone }: { label: string; value: string; change: string; icon: typeof Activity; tone: string }) {
  return <article className="kpi-card"><div className="kpi-top"><span>{label}</span><span className={`kpi-icon ${tone}`}><Icon size={17} /></span></div><strong className="kpi-value">{value}</strong><div className="kpi-bottom"><span className="kpi-tick">↗</span>{change}</div></article>
}

function InspectionsPage({ inspections, busy, yoloStatus, onSubmit }: { inspections: Inspection[]; busy: boolean; yoloStatus: IntegrationHealth['yolo']; onSubmit: (event: FormEvent<HTMLFormElement>) => void }) {
  const yoloMessage = yoloStatus === 'ready' ? 'YOLO model online' : yoloStatus === 'unreachable' ? 'Inference service offline' : yoloStatus === 'weights_missing' ? 'Model weights missing' : 'Model setup required'
  const inferenceNote = yoloStatus === 'ready'
    ? 'Inference is active. The configured model will classify detected defects and save the result with confidence and bounding boxes.'
    : yoloStatus === 'unreachable'
      ? 'The YOLO endpoint is configured but unreachable. Check AI_SERVICE_URL and the inference service before submitting an inspection.'
      : yoloStatus === 'weights_missing'
        ? 'The inference service is running but has no model weights loaded. Add the trained weights before submitting an inspection.'
        : 'Inference is disabled until AI_SERVICE_URL and trained model weights are configured. The API will not generate simulated results.'
  return <div className="page-stack">
    <section className="page-heading"><div><span className="eyebrow">AI QUALITY INSPECTION</span><h1>Inspection workspace</h1><p className="muted">Upload a product image for YOLO-based defect detection and classification.</p></div><span className="integration-status"><span className={`status-dot ${yoloStatus === 'ready' ? '' : 'offline'}`} /> {yoloMessage}</span></section>
    <div className="inspection-layout">
      <form className="panel upload-panel" onSubmit={onSubmit}>
        <div className="panel-heading"><div><h2>New image inspection</h2><p>JPG, PNG or WebP · up to 8 MB</p></div><div className="panel-icon lavender"><Sparkles size={18} /></div></div>
        <label className="field-label">Product or SKU<input name="productName" placeholder="e.g. Housing assembly A-204" required maxLength={120} /></label>
        <label className="upload-zone"><input name="image" type="file" accept="image/jpeg,image/png,image/webp" required />
          <div className="upload-icon"><ArrowDownToLine size={21} /></div><strong>Drop an image or <span>browse files</span></strong><small>Upload a clear image of the product surface</small></label>
        <div className="inspection-note"><AlertTriangle size={16} /><span>{inferenceNote}</span></div>
        <button className="button button-primary full-button" disabled={busy}><Sparkles size={16} />{busy ? 'Inspecting…' : 'Run quality inspection'}</button>
      </form>
      <div className="panel inspection-result-panel"><span className="eyebrow">LATEST RESULTS</span><h2>Inspection reports</h2><p className="muted">Detected defects are saved with confidence scores and traceable review data.</p>
        {inspections.length ? <InspectionTable inspections={inspections} /> : <EmptyState icon={ClipboardCheck} title="Your results will appear here" text="Complete an inspection to see its classification and disposition." />}
      </div>
    </div>
  </div>
}

function InspectionTable({ inspections }: { inspections: Inspection[] }) {
  return <div className="table-scroll"><table className="data-table"><thead><tr><th>Product / image</th><th>Classification</th><th>Confidence</th><th>Result</th><th>Time</th></tr></thead><tbody>
    {inspections.map((item) => <tr key={item.id}><td><strong>{item.product_name}</strong><span className="table-sub">{item.file_name}</span></td><td>{item.defect_class ?? 'No defect detected'}</td><td>{item.confidence ? `${(Number(item.confidence) * 100).toFixed(1)}%` : '—'}</td><td><span className={`status-pill ${item.decision === 'rejected' ? 'status-warn' : 'status-good'}`}><i />{item.decision}</span></td><td>{dateFormat.format(new Date(item.created_at))}</td></tr>)}
  </tbody></table></div>
}

function ProductionPage({ events, machines, busy, canRecord, onSubmit }: { events: ProductionEvent[]; machines: Machine[]; busy: boolean; canRecord: boolean; onSubmit: (event: FormEvent<HTMLFormElement>) => void }) {
  return <div className="page-stack">
    <section className="page-heading"><div><span className="eyebrow">PRODUCTION MONITORING</span><h1>Shift production</h1><p className="muted">Track accepted and rejected quantities against total output.</p></div><span className="live-status"><i /> Production ledger</span></section>
    {canRecord && <section className="panel form-panel"><div className="panel-heading"><div><h2>Record production output</h2><p>Accepted + rejected must equal total produced.</p></div><div className="panel-icon mint"><Boxes size={18} /></div></div>
      <form className="inline-form production-form" onSubmit={onSubmit}>
        <label>Product / SKU<input name="productName" placeholder="Product name" required maxLength={120} /></label>
        <label>Produced<input name="produced" type="number" min="0" step="1" required /></label>
        <label>Accepted<input name="accepted" type="number" min="0" step="1" required /></label>
        <label>Rejected<input name="rejected" type="number" min="0" step="1" required /></label>
        <label>Machine<select name="machineId" defaultValue=""><option value="">Not specified</option>{machines.map((machine) => <option key={machine.id} value={machine.id}>{machine.name}</option>)}</select></label>
        <button className="button button-primary" disabled={busy}><Plus size={16} />Save record</button>
      </form>
    </section>}
    <section className="panel"><div className="panel-heading"><div><h2>Production records</h2><p>Latest shift output entered for this factory.</p></div><span className="table-count">{events.length} records</span></div>
      {events.length ? <div className="table-scroll"><table className="data-table"><thead><tr><th>Product</th><th>Machine</th><th>Produced</th><th>Accepted</th><th>Rejected</th><th>Recorded</th></tr></thead><tbody>{events.map((event) => <tr key={event.id}><td><strong>{event.product_name}</strong></td><td>{event.machine_name ?? '—'}</td><td>{numberFormat.format(event.produced)}</td><td><span className="text-green">{numberFormat.format(event.accepted)}</span></td><td><span className={event.rejected ? 'text-orange' : ''}>{numberFormat.format(event.rejected)}</span></td><td>{dateFormat.format(new Date(event.recorded_at))}</td></tr>)}</tbody></table></div> : <EmptyState icon={Boxes} title="No production records" text="Record a shift output above to begin tracking production." />}
    </section>
  </div>
}

function MachinesPage({ machines, canManage, canSubmitTelemetry, busy, onAddMachine, onRefresh, request }: {
  machines: Machine[]; canManage: boolean; canSubmitTelemetry: boolean; busy: boolean
  onAddMachine: (event: FormEvent<HTMLFormElement>) => void; onRefresh: () => void
  request: <T,>(path: string, options?: RequestInit, needsFactory?: boolean) => Promise<T>
}) {
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const submitReading = async (event: FormEvent<HTMLFormElement>, machineId: string) => {
    event.preventDefault()
    const values = new FormData(event.currentTarget)
    try {
      await request(`/telemetry/${machineId}`, {
        method: 'POST',
        body: JSON.stringify({ temperatureC: Number(values.get('temperatureC')), vibrationMmS: Number(values.get('vibrationMmS')) }),
      })
      setNotice('Sensor reading saved.')
      event.currentTarget.reset()
      onRefresh()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to save sensor reading.')
    }
  }
  return <div className="page-stack">
    <section className="page-heading"><div><span className="eyebrow">PREDICTIVE MAINTENANCE</span><h1>Machine health</h1><p className="muted">Monitor temperature and vibration, flag abnormal behavior, and surface maintenance signals.</p></div><span className="integration-status"><span className="status-dot" />{machines.filter((machine) => machine.observed_at).length} with readings</span></section>
    {error && <div className="alert alert-error"><AlertTriangle size={17} />{error}<button onClick={() => setError('')}>×</button></div>}
    {notice && <div className="alert alert-success"><CheckCircle2 size={17} />{notice}<button onClick={() => setNotice('')}>×</button></div>}
    {canManage && <section className="panel form-panel"><div className="panel-heading"><div><h2>Register a machine</h2><p>Set alert thresholds for the telemetry feed.</p></div></div><form className="inline-form machine-add-form" onSubmit={onAddMachine}>
      <label>Machine name<input name="name" placeholder="CNC-04" required /></label><label>Production line<input name="line" placeholder="Line 2" /></label>
      <label>Temperature limit °C<input name="temperatureLimitC" type="number" min="1" step="0.1" defaultValue="80" required /></label><label>Vibration limit mm/s<input name="vibrationLimitMmS" type="number" min="0.1" step="0.1" defaultValue="8" required /></label>
      <button className="button button-primary" disabled={busy}><Plus size={16} />Add machine</button></form></section>}
    <section className="machine-grid">{machines.map((machine) => <article className="panel machine-card" key={machine.id}>
      <div className="machine-card-head"><div className={`machine-icon large ${machine.is_anomaly ? 'machine-icon-warn' : ''}`}><Wrench size={20} /></div><span className={`status-pill ${machine.is_anomaly ? 'status-warn' : machine.observed_at ? 'status-good' : 'status-neutral'}`}><i />{machine.is_anomaly ? 'Needs attention' : machine.observed_at ? 'Normal' : 'Awaiting feed'}</span></div>
      <h2>{machine.name}</h2><p className="muted">{machine.line || 'Unassigned line'}</p>
      <div className="sensor-pair"><Sensor label="Temperature" value={machine.temperature_c ? `${Number(machine.temperature_c).toFixed(1)} °C` : '—'} limit={`${machine.temperature_limit_c} °C`} warning={Boolean(machine.temperature_c && Number(machine.temperature_c) > Number(machine.temperature_limit_c))} />
        <Sensor label="Vibration" value={machine.vibration_mm_s ? `${Number(machine.vibration_mm_s).toFixed(2)} mm/s` : '—'} limit={`${machine.vibration_limit_mm_s} mm/s`} warning={Boolean(machine.vibration_mm_s && Number(machine.vibration_mm_s) > Number(machine.vibration_limit_mm_s))} /></div>
      <div className="maintenance-line"><Activity size={15} /><span>{machine.vibration_avg_24h ? `24h vibration average ${Number(machine.vibration_avg_24h).toFixed(2)} mm/s · rule-based monitoring` : 'Insufficient telemetry history for a maintenance trend estimate'}</span></div>
      {canSubmitTelemetry && <form className="telemetry-form" onSubmit={(event) => submitReading(event, machine.id)}><label><span>Temp °C</span><input name="temperatureC" type="number" step="0.1" placeholder="e.g. 64.2" required /></label><label><span>Vibration mm/s</span><input name="vibrationMmS" type="number" min="0" step="0.01" placeholder="e.g. 2.4" required /></label><button className="button button-subtle" disabled={busy}>Add reading</button></form>}
    </article>)}{!machines.length && <div className="panel machine-empty"><EmptyState icon={Gauge} title="No machines configured" text="Add a machine above, then connect a telemetry gateway using the MQTT topic convention." />{canManage && <p className="muted">Machine data is stored per factory and evaluated against your thresholds.</p>}</div>}</section>
    <section className="panel integration-guide" id="integration-note"><div className="integration-guide-icon"><Activity size={20} /></div><div><h2>Connect machine telemetry with MQTT</h2><p>Recommended: publish sensor JSON to <code>factory/&lt;factory-uuid&gt;/machines/&lt;machine-uuid&gt;/telemetry</code>. Payload: <code>{'{"temperatureC": 64.2, "vibrationMmS": 2.4, "observedAt": "2026-12-04T06:30:00Z"}'}</code>. Configure <code>MQTT_URL</code> and optional credentials on the API.</p></div></section>
  </div>
}

function Sensor({ label, value, limit, warning }: { label: string; value: string; limit: string; warning: boolean }) {
  return <div className="sensor-block"><span>{label}</span><strong className={warning ? 'text-orange' : ''}>{value}</strong><small>Alert threshold {limit}</small></div>
}

function AnalyticsPage({ data, period, setPeriod, interval, setInterval, busy, onExport }: {
  data: Analytics | null; period: string; setPeriod: (period: string) => void; interval: string; setInterval: (interval: string) => void; busy: boolean
  onExport: (format: 'pdf' | 'xlsx') => void
}) {
  const accepted = data?.totals.accepted ?? 0
  const rejected = data?.totals.rejected ?? 0
  return <div className="page-stack">
    <section className="page-heading"><div><span className="eyebrow">QUALITY ANALYTICS</span><h1>Quality reports</h1><p className="muted">Compare defect trends across products and production periods.</p></div>
      <div className="report-actions"><select value={period} onChange={(event) => setPeriod(event.target.value)} aria-label="Report period"><option value="7d">Last 7 days</option><option value="30d">Last 30 days</option><option value="90d">Last 90 days</option><option value="365d">Last 12 months</option></select><select value={interval} onChange={(event) => setInterval(event.target.value)} aria-label="Report grouping"><option value="day">Daily</option><option value="week">Weekly</option><option value="month">Monthly</option></select><button className="button button-subtle" disabled={busy} onClick={() => onExport('pdf')}><ArrowDownToLine size={16} /> PDF</button><button className="button button-subtle" disabled={busy} onClick={() => onExport('xlsx')}><ArrowDownToLine size={16} /> Excel</button></div>
    </section>
    <section className="kpi-grid analytics-kpis"><Kpi label="Units produced" value={numberFormat.format(data?.totals.produced ?? 0)} change="Selected period" icon={Boxes} tone="violet" /><Kpi label="Units accepted" value={numberFormat.format(accepted)} change="Quality pass" icon={CheckCircle2} tone="green" /><Kpi label="Units rejected" value={numberFormat.format(rejected)} change="Requires review" icon={AlertTriangle} tone="orange" /><Kpi label="Defect rate" value={`${data?.totals.produced ? ((rejected / data.totals.produced) * 100).toFixed(2) : '0.00'}%`} change="Rejected / produced" icon={BarChart3} tone="blue" /></section>
    <section className="analytics-grid">
      <article className="panel analytics-chart-panel"><div className="panel-heading"><div><h2>Defect trend</h2><p>{interval[0].toUpperCase()}{interval.slice(1)} production and rejected units</p></div></div><div className="chart-area analytics-chart"><Suspense fallback={<div className="chart-loading">Preparing defect trend…</div>}><Charts kind="trend" data={data?.daily ?? []} /></Suspense></div></article>
      <article className="panel yield-panel"><div className="panel-heading"><div><h2>Production yield</h2><p>Accepted and rejected mix</p></div></div><div className="pie-wrap">{data?.totals.produced ? <><div className="pie-chart"><Suspense fallback={<div className="chart-loading">Preparing yield…</div>}><Charts kind="yield" accepted={accepted} rejected={rejected} /></Suspense></div><div className="pie-center"><strong>{data?.totals.produced ? `${((accepted / data.totals.produced) * 100).toFixed(1)}%` : '0%'}</strong><span>yield</span></div></> : <EmptyState icon={BarChart3} title="No production mix" text="Add production records to see yield." />}</div><div className="yield-legend"><span><i className="legend-dot teal" />Accepted <strong>{numberFormat.format(accepted)}</strong></span><span><i className="legend-dot coral" />Rejected <strong>{numberFormat.format(rejected)}</strong></span></div></article>
    </section>
    <section className="panel"><div className="panel-heading"><div><h2>Product-wise defect comparison</h2><p>Products ranked by rejected quantity</p></div><Search size={18} className="muted-icon" /></div>
      {data?.products.length ? <div className="table-scroll"><table className="data-table"><thead><tr><th>Product</th><th>Produced</th><th>Rejected</th><th>Defect rate</th><th>Quality rate</th></tr></thead><tbody>{data.products.map((item) => <tr key={item.product}><td><strong>{item.product}</strong></td><td>{numberFormat.format(item.produced)}</td><td><span className="text-orange">{numberFormat.format(item.rejected)}</span></td><td>{item.produced ? `${((item.rejected / item.produced) * 100).toFixed(2)}%` : '0.00%'}</td><td><div className="quality-progress"><i style={{ width: `${item.produced ? ((item.produced - item.rejected) / item.produced) * 100 : 0}%` }} /></div></td></tr>)}</tbody></table></div> : <EmptyState icon={BarChart3} title="No product analysis yet" text="Product comparisons will appear after production is recorded." />}
    </section>
  </div>
}

function EnterprisePage({ user, factories, employees, activity, busy, onAddUser, onAddFactory }: {
  user: User; factories: Factory[]; employees: Employee[]; activity: ActivityItem[]; busy: boolean
  onAddUser: (event: FormEvent<HTMLFormElement>) => void; onAddFactory: (event: FormEvent<HTMLFormElement>) => void
}) {
  const canCreateFactory = user.role === 'admin'
  return <div className="page-stack">
    <section className="page-heading"><div><span className="eyebrow">ENTERPRISE MANAGEMENT</span><h1>People &amp; access</h1><p className="muted">Manage factory workspaces, employee roles, and traceable activity.</p></div><span className="role-tag"><ShieldCheck size={15} />{user.role} access</span></section>
    {(user.role === 'admin' || user.role === 'manager') && <section className="enterprise-forms">
      <form className="panel form-panel" onSubmit={onAddUser}><div className="panel-heading"><div><h2>Add an employee</h2><p>Assign a role and factory.</p></div><Users size={19} className="muted-icon" /></div><div className="field-stack"><label>Full name<input name="name" required minLength={2} placeholder="Alex Morgan" /></label><label>Email address<input name="email" type="email" required placeholder="alex@company.com" /></label><label>Temporary password<input name="password" type="password" minLength={12} required placeholder="At least 12 characters" /></label><label>Role<select name="role" defaultValue="inspector"><option value="manager">Manager</option><option value="inspector">Inspector</option><option value="operator">Operator</option></select></label><label>Factory<select name="factoryId" required defaultValue={user.factoryId ?? factories[0]?.id ?? ''}>{factories.map((factory) => <option key={factory.id} value={factory.id}>{factory.name}</option>)}</select></label><button className="button button-primary" disabled={busy}><Plus size={16} />Create account</button></div></form>
      {canCreateFactory && <form className="panel form-panel" onSubmit={onAddFactory}><div className="panel-heading"><div><h2>Add a factory</h2><p>Create a new workspace for your organization.</p></div><Building2 size={19} className="muted-icon" /></div><div className="field-stack"><label>Factory name<input name="name" required minLength={2} placeholder="North plant" /></label><label>Location<input name="location" placeholder="City, country" /></label><button className="button button-primary" disabled={busy}><Plus size={16} />Create factory</button></div><div className="factory-list">{factories.map((factory) => <div key={factory.id}><span className="factory-list-icon"><Factory size={15} /></span><span><strong>{factory.name}</strong><small>{factory.location || 'Location not set'}</small></span><CheckCircle2 size={16} className="text-green" /></div>)}</div></form>}
    </section>}
    <section className="panel"><div className="panel-heading"><div><h2>Workspace employees</h2><p>Accounts and assigned roles</p></div><span className="table-count">{employees.length} employees</span></div>{employees.length ? <div className="table-scroll"><table className="data-table"><thead><tr><th>Employee</th><th>Email</th><th>Role</th><th>Added</th></tr></thead><tbody>{employees.map((employee) => <tr key={employee.id}><td><strong>{employee.name}</strong></td><td>{employee.email}</td><td><span className="role-tag small-role">{employee.role}</span></td><td>{dateFormat.format(new Date(employee.created_at))}</td></tr>)}</tbody></table></div> : <EmptyState icon={Users} title="No employee list available" text="Managers and admins can create employee accounts here." />}</section>
    {(user.role === 'admin' || user.role === 'manager') && <section className="panel"><div className="panel-heading"><div><h2>Activity log</h2><p>Recent actions recorded for auditability</p></div><Activity size={18} className="muted-icon" /></div>{activity.length ? <div className="activity-list">{activity.slice(0, 12).map((item) => <div className="activity-row" key={item.id}><span className="activity-mark"><CheckCircle2 size={15} /></span><div><strong>{item.employee ?? 'Former employee'} {item.action}</strong><span>{item.entity}{item.factory ? ` · ${item.factory}` : ''}</span></div><time>{dateFormat.format(new Date(item.created_at))}</time></div>)}</div> : <EmptyState icon={Activity} title="No activity recorded yet" text="Sign-ins and operational actions appear here." />}</section>}
  </div>
}

function EmptyState({ icon: Icon, title, text }: { icon: typeof Activity; title: string; text: string }) {
  return <div className="empty-state"><span><Icon size={22} /></span><strong>{title}</strong><p>{text}</p></div>
}

function initials(name: string) {
  return name.trim().split(/\s+/).slice(0, 2).map((part) => part[0]?.toUpperCase() ?? '').join('')
}
