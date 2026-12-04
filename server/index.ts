import 'dotenv/config'
import express, { type NextFunction, type Request, type Response } from 'express'
import cors from 'cors'
import helmet from 'helmet'
import rateLimit from 'express-rate-limit'
import multer from 'multer'
import mqtt from 'mqtt'
import pg from 'pg'
import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import { z } from 'zod'
import ExcelJS from 'exceljs'
import PDFDocument from 'pdfkit'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const { Pool } = pg
const app = express()
const port = Number(process.env.PORT ?? 3001)
const tokenSecret = process.env.JWT_SECRET
if (!tokenSecret || tokenSecret.length < 32) {
  throw new Error('JWT_SECRET must be set to a random value of at least 32 characters.')
}

function requiredDatabaseUrl(name: string) {
  const url = process.env[name]
  if (!url) throw new Error(`${name} must be configured.`)
  return url
}

const databaseUrls = {
  core: requiredDatabaseUrl('DATABASE_URL'),
  projects: requiredDatabaseUrl('PROJECTS_DATABASE_URL'),
  production: requiredDatabaseUrl('PRODUCTION_DATABASE_URL'),
  machines: requiredDatabaseUrl('MACHINES_DATABASE_URL'),
  inspections: requiredDatabaseUrl('INSPECTIONS_DATABASE_URL'),
}
const databaseIdentities = Object.values(databaseUrls).map((value) => {
  const url = new URL(value)
  return `${url.protocol}//${url.hostname}:${url.port || '5432'}${url.pathname}`
})
if (new Set(databaseIdentities).size !== databaseIdentities.length) {
  throw new Error('Each operation must use a distinct PostgreSQL database URL.')
}
const pool = new Pool({ connectionString: databaseUrls.core })
const projectsPool = new Pool({ connectionString: databaseUrls.projects })
const productionPool = new Pool({ connectionString: databaseUrls.production })
const machinesPool = new Pool({ connectionString: databaseUrls.machines })
const inspectionsPool = new Pool({ connectionString: databaseUrls.inspections })
const roles = ['admin', 'manager', 'inspector', 'operator'] as const
type Role = (typeof roles)[number]
type AuthUser = { id: string; email: string; name: string; role: Role; factoryId: string | null }
type AuthRequest = Request & { user?: AuthUser }
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, callback) => {
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)) {
      callback(Object.assign(new Error('Upload a JPG, PNG, or WebP image.'), { status: 400 }))
      return
    }
    callback(null, true)
  },
})

app.use(helmet())
app.use(cors({ origin: process.env.WEB_ORIGIN ?? 'http://localhost:5173' }))
app.use(express.json({ limit: '1mb' }))
app.use('/api/auth/login', rateLimit({ windowMs: 15 * 60 * 1000, limit: 10 }))

function asyncRoute(handler: (req: AuthRequest, res: Response) => Promise<unknown>) {
  return (req: Request, res: Response, next: NextFunction) =>
    Promise.resolve(handler(req as AuthRequest, res)).catch(next)
}

function authenticate(req: AuthRequest, res: Response, next: NextFunction) {
  const value = req.header('authorization')
  if (!value?.startsWith('Bearer ')) return res.status(401).json({ error: 'Sign in to continue.' })
  try {
    const payload = jwt.verify(value.slice(7), tokenSecret!) as jwt.JwtPayload
    req.user = {
      id: String(payload.sub),
      email: String(payload.email),
      name: String(payload.name),
      role: payload.role as Role,
      factoryId: (payload.factoryId as string | null) ?? null,
    }
    if (!roles.includes(req.user.role)) throw new Error('Invalid role.')
    next()
  } catch {
    return res.status(401).json({ error: 'Your session is invalid or expired. Sign in again.' })
  }
}

function allow(...allowed: Role[]) {
  return (req: AuthRequest, res: Response, next: NextFunction) => {
    if (!req.user || !allowed.includes(req.user.role)) {
      return res.status(403).json({ error: 'Your role does not have permission for this action.' })
    }
    next()
  }
}

function factoryScope(req: AuthRequest) {
  const requested = req.header('x-factory-id')
  if (req.user!.role !== 'admin') {
    if (!req.user!.factoryId) throw Object.assign(new Error('Your account is not assigned to a factory.'), { status: 403 })
    if (requested && requested !== req.user!.factoryId) {
      throw Object.assign(new Error('You cannot access another factory.'), { status: 403 })
    }
    return req.user!.factoryId
  }
  return requested ? z.string().uuid().parse(requested) : null
}

async function factoryExists(factoryId: string) {
  const result = await pool.query('SELECT 1 FROM factories WHERE id = $1', [factoryId])
  return Boolean(result.rowCount)
}

async function recordActivity(user: AuthUser, action: string, entity: string, factoryId = user.factoryId) {
  await pool.query(
    'INSERT INTO activity_logs (user_id, factory_id, action, entity) VALUES ($1, $2, $3, $4)',
    [user.id, factoryId, action, entity],
  )
}

function periodStart(period: unknown) {
  const days = period === '30d' ? 30 : period === '90d' ? 90 : period === '365d' ? 365 : 7
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000)
}

async function analytics(factoryId: string | null, start: Date, interval: 'day' | 'week' | 'month' = 'day') {
  const args: (string | Date)[] = [start]
  const condition = factoryId ? (args.push(factoryId), 'AND factory_id = $2') : ''
  const bucket = interval === 'month' ? 'month' : interval === 'week' ? 'week' : 'day'
  const labelFormat = interval === 'month' ? 'Mon YYYY' : 'Mon DD'
  const [daily, products, totals] = await Promise.all([
    productionPool.query(
      `SELECT TO_CHAR(DATE_TRUNC('${bucket}', recorded_at), '${labelFormat}') AS day,
        SUM(produced)::int AS produced, SUM(rejected)::int AS rejected
       FROM production_events WHERE recorded_at >= $1 ${condition}
       GROUP BY DATE_TRUNC('${bucket}', recorded_at) ORDER BY DATE_TRUNC('${bucket}', recorded_at)`,
      args,
    ),
    productionPool.query(
      `SELECT product_name AS product, SUM(produced)::int AS produced, SUM(rejected)::int AS rejected
       FROM production_events WHERE recorded_at >= $1 ${condition}
       GROUP BY product_name ORDER BY SUM(rejected) DESC`,
      args,
    ),
    productionPool.query(
      `SELECT COALESCE(SUM(produced), 0)::int AS produced,
        COALESCE(SUM(accepted), 0)::int AS accepted,
        COALESCE(SUM(rejected), 0)::int AS rejected
       FROM production_events WHERE recorded_at >= $1 ${condition}`,
      args,
    ),
  ])
  return { daily: daily.rows, products: products.rows, totals: totals.rows[0] }
}

app.get('/api/health', asyncRoute(async (_req, res) => {
  await Promise.all([pool, projectsPool, productionPool, machinesPool, inspectionsPool].map((database) => database.query('SELECT 1')))
  let yolo: 'not_configured' | 'unreachable' | 'weights_missing' | 'ready' = 'not_configured'
  if (process.env.AI_SERVICE_URL) {
    try {
      const response = await fetch(`${process.env.AI_SERVICE_URL.replace(/\/$/, '')}/health`, { signal: AbortSignal.timeout(3000) })
      const health = await response.json().catch(() => null) as { model_configured?: boolean } | null
      yolo = response.ok && health?.model_configured ? 'ready' : response.ok ? 'weights_missing' : 'unreachable'
    } catch (error) {
      console.error('YOLO health check failed:', error instanceof Error ? error.message : error)
      yolo = 'unreachable'
    }
  }
  res.json({
    status: 'ok',
    database: 'connected',
    databases: { core: 'connected', projects: 'connected', production: 'connected', machines: 'connected', inspections: 'connected' },
    mqtt: Boolean(process.env.MQTT_URL),
    yolo,
  })
}))

app.post('/api/auth/login', asyncRoute(async (req, res) => {
  const input = z.object({ email: z.string().email().max(254), password: z.string().min(1).max(128) }).parse(req.body)
  const result = await pool.query(
    'SELECT id, email, name, password_hash, role, factory_id FROM users WHERE LOWER(email) = LOWER($1)',
    [input.email],
  )
  const user = result.rows[0]
  if (!user || !(await bcrypt.compare(input.password, user.password_hash))) {
    return res.status(401).json({ error: 'Email or password is incorrect.' })
  }
  const safeUser: AuthUser = { id: user.id, email: user.email, name: user.name, role: user.role, factoryId: user.factory_id }
  const token = jwt.sign(
    { email: safeUser.email, name: safeUser.name, role: safeUser.role, factoryId: safeUser.factoryId },
    tokenSecret!,
    { subject: safeUser.id, expiresIn: '8h' },
  )
  await recordActivity(safeUser, 'signed in', 'session')
  res.json({ token, user: safeUser })
}))

app.use('/api', authenticate)

app.get('/api/auth/me', (req: AuthRequest, res) => res.json({ user: req.user }))

app.get('/api/factories', asyncRoute(async (req, res) => {
  const scope = factoryScope(req)
  const result = req.user!.role === 'admin'
    ? await pool.query('SELECT id, name, location FROM factories ORDER BY name')
    : await pool.query('SELECT id, name, location FROM factories WHERE id = $1', [scope])
  res.json(result.rows)
}))

app.post('/api/factories', allow('admin'), asyncRoute(async (req, res) => {
  const input = z.object({ name: z.string().trim().min(2).max(120), location: z.string().trim().max(160).default('') }).parse(req.body)
  const result = await pool.query('INSERT INTO factories (name, location) VALUES ($1, $2) RETURNING id, name, location', [input.name, input.location])
  await recordActivity(req.user!, 'created', `factory ${input.name}`, result.rows[0].id)
  res.status(201).json(result.rows[0])
}))

app.get('/api/projects', asyncRoute(async (req, res) => {
  const scope = factoryScope(req)
  const result = await projectsPool.query(
    `SELECT id, name, description, owner_name, status, progress, target_date,
      created_by, created_at, updated_at, factory_id
     FROM projects ${scope ? 'WHERE factory_id = $1' : ''}
     ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'planning' THEN 1 WHEN 'on_hold' THEN 2 ELSE 3 END,
      target_date NULLS LAST, updated_at DESC LIMIT 200`,
    scope ? [scope] : [],
  )
  const creatorIds = [...new Set(result.rows.map((project) => project.created_by).filter(Boolean))]
  const creators = creatorIds.length
    ? await pool.query('SELECT id, name FROM users WHERE id = ANY($1::uuid[])', [creatorIds])
    : { rows: [] }
  const creatorNames = new Map(creators.rows.map((creator) => [creator.id, creator.name]))
  res.json(result.rows.map((project) => ({ ...project, created_by_name: creatorNames.get(project.created_by) ?? null })))
}))

app.post('/api/projects', allow('admin', 'manager'), asyncRoute(async (req, res) => {
  const factoryId = factoryScope(req)
  if (!factoryId) return res.status(400).json({ error: 'Choose a factory before creating a project.' })
  if (!(await factoryExists(factoryId))) return res.status(400).json({ error: 'Choose an organization that exists in this workspace.' })
  const input = z.object({
    name: z.string().trim().min(2).max(120),
    description: z.string().trim().max(1000).default(''),
    ownerName: z.string().trim().max(120).default(''),
    status: z.enum(['planning', 'active', 'on_hold', 'completed']).default('planning'),
    progress: z.number().int().min(0).max(100).default(0),
    targetDate: z.string().date().nullable().optional(),
  }).parse(req.body)
  const progress = input.status === 'completed' ? 100 : input.progress
  const result = await projectsPool.query(
    `INSERT INTO projects (factory_id, name, description, owner_name, status, progress, target_date, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING id, name, description, owner_name, status, progress, target_date, created_at, updated_at, factory_id`,
    [factoryId, input.name, input.description, input.ownerName, input.status, progress, input.targetDate ?? null, req.user!.id],
  )
  await recordActivity(req.user!, 'created project', `project ${input.name}`, factoryId)
  res.status(201).json(result.rows[0])
}))

app.patch('/api/projects/:projectId', allow('admin', 'manager'), asyncRoute(async (req, res) => {
  const scope = factoryScope(req)
  const projectId = z.string().uuid().parse(req.params.projectId)
  const input = z.object({
    status: z.enum(['planning', 'active', 'on_hold', 'completed']).optional(),
    progress: z.number().int().min(0).max(100).optional(),
  }).refine((value) => value.status !== undefined || value.progress !== undefined, 'Provide a status or progress update.').parse(req.body)
  const current = await projectsPool.query('SELECT id, factory_id, name, status, progress FROM projects WHERE id = $1', [projectId])
  if (!current.rowCount || (scope && current.rows[0].factory_id !== scope)) {
    return res.status(404).json({ error: 'Project not found in this factory.' })
  }
  const status = input.status ?? current.rows[0].status
  const progress = status === 'completed' ? 100 : input.progress ?? current.rows[0].progress
  const result = await projectsPool.query(
    `UPDATE projects SET status = $2, progress = $3, updated_at = NOW()
     WHERE id = $1
     RETURNING id, name, description, owner_name, status, progress, target_date, created_at, updated_at, factory_id`,
    [projectId, status, progress],
  )
  await recordActivity(req.user!, 'updated project', `project ${current.rows[0].name}`, current.rows[0].factory_id)
  res.json(result.rows[0])
}))

app.get('/api/dashboard/summary', asyncRoute(async (req, res) => {
  const scope = factoryScope(req)
  const args = scope ? [scope] : []
  const where = scope ? 'WHERE factory_id = $1' : ''
  const [production, inspection, machines] = await Promise.all([
    productionPool.query(
      `SELECT COALESCE(SUM(produced), 0)::int AS produced, COALESCE(SUM(accepted), 0)::int AS accepted,
        COALESCE(SUM(rejected), 0)::int AS rejected
       FROM production_events ${where} ${scope ? 'AND' : 'WHERE'} recorded_at >= CURRENT_DATE`,
      args,
    ),
    inspectionsPool.query(`SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE decision = 'rejected')::int AS rejected
      FROM inspections ${where} ${scope ? 'AND' : 'WHERE'} created_at >= CURRENT_DATE`, args),
    machinesPool.query(
      `SELECT COUNT(DISTINCT m.id)::int AS total,
        COUNT(DISTINCT m.id) FILTER (WHERE latest.is_anomaly)::int AS anomalies
       FROM machines m LEFT JOIN LATERAL (
         SELECT is_anomaly FROM machine_readings WHERE machine_id = m.id ORDER BY observed_at DESC LIMIT 1
       ) latest ON TRUE ${scope ? 'WHERE m.factory_id = $1' : ''}`,
      args,
    ),
  ])
  const prod = production.rows[0]
  const inspect = inspection.rows[0]
  res.json({
    produced: prod.produced,
    accepted: prod.accepted,
    rejected: prod.rejected,
    efficiency: prod.produced ? Math.round((prod.accepted / prod.produced) * 1000) / 10 : 0,
    inspectionCount: inspect.total,
    inspectionRejects: inspect.rejected,
    machines: machines.rows[0].total,
    machineAlerts: machines.rows[0].anomalies,
  })
}))

app.get('/api/production/events', asyncRoute(async (req, res) => {
  const scope = factoryScope(req)
  const args = scope ? [scope] : []
  const result = await productionPool.query(
    `SELECT id, machine_id, product_name, produced, accepted, rejected, recorded_at
     FROM production_events ${scope ? 'WHERE factory_id = $1' : ''} ORDER BY recorded_at DESC LIMIT 100`,
    args,
  )
  const machineIds = [...new Set(result.rows.map((event) => event.machine_id).filter(Boolean))]
  const machines = machineIds.length
    ? await machinesPool.query('SELECT id, name FROM machines WHERE id = ANY($1::uuid[])', [machineIds])
    : { rows: [] }
  const machineNames = new Map(machines.rows.map((machine) => [machine.id, machine.name]))
  res.json(result.rows.map((event) => ({ ...event, machine_name: machineNames.get(event.machine_id) ?? null })))
}))

app.post('/api/production/events', allow('admin', 'manager', 'operator'), asyncRoute(async (req, res) => {
  const factoryId = factoryScope(req)
  if (!factoryId) return res.status(400).json({ error: 'Choose a factory before recording production.' })
  if (!(await factoryExists(factoryId))) return res.status(400).json({ error: 'Choose an organization that exists in this workspace.' })
  const input = z.object({
    productName: z.string().trim().min(1).max(120),
    produced: z.number().int().nonnegative().max(10000000),
    accepted: z.number().int().nonnegative().max(10000000),
    rejected: z.number().int().nonnegative().max(10000000),
    machineId: z.string().uuid().nullable().optional(),
  }).refine((value) => value.accepted + value.rejected === value.produced, 'Accepted plus rejected must equal produced.').parse(req.body)
  if (input.machineId) {
    const machine = await machinesPool.query('SELECT 1 FROM machines WHERE id = $1 AND factory_id = $2', [input.machineId, factoryId])
    if (!machine.rowCount) return res.status(400).json({ error: 'Select a machine from this factory.' })
  }
  const result = await productionPool.query(
    `INSERT INTO production_events (factory_id, machine_id, product_name, produced, accepted, rejected)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, product_name, produced, accepted, rejected, recorded_at`,
    [factoryId, input.machineId ?? null, input.productName, input.produced, input.accepted, input.rejected],
  )
  await recordActivity(req.user!, 'recorded production', `production ${result.rows[0].id}`, factoryId)
  res.status(201).json(result.rows[0])
}))

app.get('/api/machines', asyncRoute(async (req, res) => {
  const scope = factoryScope(req)
  const result = await machinesPool.query(
    `SELECT m.id, m.name, m.line, m.temperature_limit_c, m.vibration_limit_mm_s, m.factory_id,
      latest.temperature_c, latest.vibration_mm_s, latest.is_anomaly, latest.observed_at,
      (SELECT AVG(vibration_mm_s) FROM machine_readings WHERE machine_id = m.id AND observed_at >= NOW() - INTERVAL '24 hours') AS vibration_avg_24h
     FROM machines m LEFT JOIN LATERAL (
       SELECT temperature_c, vibration_mm_s, is_anomaly, observed_at
       FROM machine_readings WHERE machine_id = m.id ORDER BY observed_at DESC LIMIT 1
     ) latest ON TRUE ${scope ? 'WHERE m.factory_id = $1' : ''} ORDER BY m.name`,
    scope ? [scope] : [],
  )
  res.json(result.rows)
}))

app.post('/api/machines', allow('admin', 'manager'), asyncRoute(async (req, res) => {
  const factoryId = factoryScope(req)
  if (!factoryId) return res.status(400).json({ error: 'Choose a factory before adding a machine.' })
  if (!(await factoryExists(factoryId))) return res.status(400).json({ error: 'Choose an organization that exists in this workspace.' })
  const input = z.object({
    name: z.string().trim().min(1).max(120),
    line: z.string().trim().max(80).default(''),
    temperatureLimitC: z.number().positive().max(500).default(80),
    vibrationLimitMmS: z.number().positive().max(1000).default(8),
  }).parse(req.body)
  const result = await machinesPool.query(
    `INSERT INTO machines (factory_id, name, line, temperature_limit_c, vibration_limit_mm_s)
     VALUES ($1, $2, $3, $4, $5) RETURNING id, name, line, temperature_limit_c, vibration_limit_mm_s`,
    [factoryId, input.name, input.line, input.temperatureLimitC, input.vibrationLimitMmS],
  )
  await recordActivity(req.user!, 'created', `machine ${input.name}`, factoryId)
  res.status(201).json(result.rows[0])
}))

const telemetrySchema = z.object({
  temperatureC: z.number().finite().min(-100).max(1000),
  vibrationMmS: z.number().finite().min(0).max(1000),
  observedAt: z.string().datetime().optional(),
})

async function saveTelemetry(factoryId: string, machineId: string, payload: z.infer<typeof telemetrySchema>) {
  const machine = await machinesPool.query(
    'SELECT id, temperature_limit_c, vibration_limit_mm_s FROM machines WHERE id = $1 AND factory_id = $2',
    [machineId, factoryId],
  )
  if (!machine.rowCount) throw Object.assign(new Error('Machine not found in this factory.'), { status: 404 })
  const row = machine.rows[0]
  const anomaly = payload.temperatureC > Number(row.temperature_limit_c) || payload.vibrationMmS > Number(row.vibration_limit_mm_s)
  return machinesPool.query(
    `INSERT INTO machine_readings (machine_id, temperature_c, vibration_mm_s, is_anomaly, observed_at)
     VALUES ($1, $2, $3, $4, COALESCE($5::timestamptz, NOW()))
     RETURNING id, machine_id, temperature_c, vibration_mm_s, is_anomaly, observed_at`,
    [machineId, payload.temperatureC, payload.vibrationMmS, anomaly, payload.observedAt ?? null],
  )
}

app.post('/api/telemetry/:machineId', allow('admin', 'manager', 'operator'), asyncRoute(async (req, res) => {
  const factoryId = factoryScope(req)
  if (!factoryId) return res.status(400).json({ error: 'Choose a factory before submitting telemetry.' })
  const machineId = z.string().uuid().parse(req.params.machineId)
  const input = telemetrySchema.parse(req.body)
  const result = await saveTelemetry(factoryId, machineId, input)
  await recordActivity(req.user!, 'added telemetry', `machine ${machineId}`, factoryId)
  res.status(201).json(result.rows[0])
}))

app.get('/api/machines/:machineId/readings', asyncRoute(async (req, res) => {
  const scope = factoryScope(req)
  const machineId = z.string().uuid().parse(req.params.machineId)
  const machine = await machinesPool.query(
    `SELECT id FROM machines WHERE id = $1 ${scope ? 'AND factory_id = $2' : ''}`,
    scope ? [machineId, scope] : [machineId],
  )
  if (!machine.rowCount) return res.status(404).json({ error: 'Machine not found in this factory.' })
  const result = await machinesPool.query(
    'SELECT temperature_c, vibration_mm_s, is_anomaly, observed_at FROM machine_readings WHERE machine_id = $1 ORDER BY observed_at DESC LIMIT 100',
    [machineId],
  )
  res.json(result.rows)
}))

app.get('/api/inspections', asyncRoute(async (req, res) => {
  const scope = factoryScope(req)
  const result = await inspectionsPool.query(
    `SELECT id, inspected_by, product_name, file_name, defect_class, confidence, predictions, decision, created_at
     FROM inspections ${scope ? 'WHERE factory_id = $1' : ''} ORDER BY created_at DESC LIMIT 100`,
    scope ? [scope] : [],
  )
  const inspectorIds = [...new Set(result.rows.map((inspection) => inspection.inspected_by).filter(Boolean))]
  const inspectors = inspectorIds.length
    ? await pool.query('SELECT id, name FROM users WHERE id = ANY($1::uuid[])', [inspectorIds])
    : { rows: [] }
  const inspectorNames = new Map(inspectors.rows.map((inspector) => [inspector.id, inspector.name]))
  res.json(result.rows.map((inspection) => ({ ...inspection, inspector: inspectorNames.get(inspection.inspected_by) ?? null })))
}))

app.post('/api/inspections', allow('admin', 'manager', 'inspector'), upload.single('image'), asyncRoute(async (req, res) => {
  const factoryId = factoryScope(req)
  if (!factoryId) return res.status(400).json({ error: 'Choose a factory before starting an inspection.' })
  if (!(await factoryExists(factoryId))) return res.status(400).json({ error: 'Choose an organization that exists in this workspace.' })
  if (!req.file) return res.status(400).json({ error: 'Select a product image to inspect.' })
  if (!process.env.AI_SERVICE_URL) {
    return res.status(503).json({ error: 'YOLO inference is not configured. Set AI_SERVICE_URL and configure model weights before inspecting.' })
  }
  const productName = z.string().trim().min(1).max(120).parse(req.body.productName)
  const form = new FormData()
  form.append('file', new Blob([Uint8Array.from(req.file.buffer)], { type: req.file.mimetype }), req.file.originalname)
  const inferenceResponse = await fetch(`${process.env.AI_SERVICE_URL.replace(/\/$/, '')}/predict`, {
    method: 'POST',
    body: form,
    signal: AbortSignal.timeout(60000),
  })
  const inferenceBody = await inferenceResponse.json().catch(() => null) as { predictions?: unknown; detail?: unknown } | null
  if (!inferenceResponse.ok) {
    const status = inferenceResponse.status < 500 || inferenceResponse.status === 503 ? inferenceResponse.status : 502
    return res.status(status).json({
      error: typeof inferenceBody?.detail === 'string' ? inferenceBody.detail : 'YOLO inference failed. Check the inference service logs.',
    })
  }
  const predictions = z.array(z.object({
    class_name: z.string().min(1),
    confidence: z.number().min(0).max(1),
    bbox: z.array(z.number()).length(4),
  })).parse(inferenceBody?.predictions)
  const top = [...predictions].sort((a, b) => b.confidence - a.confidence)[0]
  const decision = top ? 'rejected' : 'accepted'
  const result = await inspectionsPool.query(
    `INSERT INTO inspections
      (factory_id, inspected_by, product_name, file_name, image_data, defect_class, confidence, predictions, decision)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     RETURNING id, product_name, file_name, defect_class, confidence, predictions, decision, created_at`,
    [factoryId, req.user!.id, productName, req.file.originalname, req.file.buffer, top?.class_name ?? null, top?.confidence ?? null, JSON.stringify(predictions), decision],
  )
  await recordActivity(req.user!, 'completed inspection', `inspection ${result.rows[0].id}`, factoryId)
  res.status(201).json(result.rows[0])
}))

app.get('/api/analytics', asyncRoute(async (req, res) => {
  const scope = factoryScope(req)
  const interval = req.query.interval === 'week' || req.query.interval === 'month' ? req.query.interval : 'day'
  res.json(await analytics(scope, periodStart(req.query.period), interval))
}))

app.get('/api/reports/export', asyncRoute(async (req, res) => {
  const scope = factoryScope(req)
  const interval = req.query.interval === 'week' || req.query.interval === 'month' ? req.query.interval : 'day'
  const data = await analytics(scope, periodStart(req.query.period), interval)
  const format = req.query.format
  if (format === 'xlsx') {
    const workbook = new ExcelJS.Workbook()
    const sheet = workbook.addWorksheet('Quality report')
    sheet.columns = [
      { header: 'Product', key: 'product', width: 28 },
      { header: 'Produced', key: 'produced', width: 16 },
      { header: 'Rejected', key: 'rejected', width: 16 },
      { header: 'Defect rate (%)', key: 'defectRate', width: 20 },
    ]
    for (const product of data.products) {
      sheet.addRow({
        ...product,
        defectRate: product.produced ? Number(((product.rejected / product.produced) * 100).toFixed(2)) : 0,
      })
    }
    const trend = workbook.addWorksheet('Production trend')
    trend.columns = [
      { header: 'Period', key: 'day', width: 20 },
      { header: 'Produced', key: 'produced', width: 16 },
      { header: 'Rejected', key: 'rejected', width: 16 },
      { header: 'Defect rate (%)', key: 'defectRate', width: 20 },
    ]
    for (const row of data.daily) {
      trend.addRow({
        ...row,
        defectRate: row.produced ? Number(((row.rejected / row.produced) * 100).toFixed(2)) : 0,
      })
    }
    const buffer = await workbook.xlsx.writeBuffer()
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    res.setHeader('Content-Disposition', 'attachment; filename="quality-report.xlsx"')
    return res.send(Buffer.from(buffer))
  }
  if (format === 'pdf') {
    const document = new PDFDocument({ margin: 48, size: 'A4' })
    const chunks: Buffer[] = []
    document.on('data', (chunk: Buffer) => chunks.push(chunk))
    const completed = new Promise<Buffer>((resolve, reject) => {
      document.on('end', () => resolve(Buffer.concat(chunks)))
      document.on('error', reject)
    })
    document.fontSize(20).text('Factory quality report')
    document.moveDown()
    document.fontSize(11).text(`Generated ${new Date().toLocaleString()}`)
    document.text(`Produced: ${data.totals.produced}    Accepted: ${data.totals.accepted}    Rejected: ${data.totals.rejected}`)
    document.moveDown().fontSize(14).text('Product defect comparison')
    document.moveDown(0.5).fontSize(10)
    for (const product of data.products) {
      const rate = product.produced ? ((product.rejected / product.produced) * 100).toFixed(2) : '0.00'
      document.text(`${product.product}: ${product.rejected} rejected of ${product.produced} (${rate}%)`)
    }
    document.moveDown().fontSize(14).text(`${interval[0].toUpperCase()}${interval.slice(1)} production trend`)
    document.moveDown(0.5).fontSize(10)
    for (const row of data.daily) {
      document.text(`${row.day}: ${row.produced} produced, ${row.rejected} rejected`)
    }
    document.end()
    const buffer = await completed
    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('Content-Disposition', 'attachment; filename="quality-report.pdf"')
    return res.send(buffer)
  }
  res.status(400).json({ error: 'Choose format=xlsx or format=pdf.' })
}))

app.get('/api/storage', asyncRoute(async (req, res) => {
  const scope = factoryScope(req)
  const scopeClause = scope ? 'WHERE factory_id = $1' : ''
  const machineScopeClause = scope ? 'WHERE m.factory_id = $1' : ''
  const args = scope ? [scope] : []
  const [
    coreStats,
    projectStats,
    productionStats,
    machineStats,
    inspectionStats,
    projectRows,
    productionRows,
    machineRows,
    inspectionRows,
    updates,
  ] = await Promise.all([
    pool.query(
      `SELECT
        (SELECT COUNT(*)::int FROM factories ${scopeClause}) +
        (SELECT COUNT(*)::int FROM users ${scopeClause}) +
        (SELECT COUNT(*)::int FROM activity_logs ${scopeClause}) AS record_count,
        GREATEST(
          (SELECT MAX(created_at) FROM factories ${scopeClause}),
          (SELECT MAX(created_at) FROM users ${scopeClause}),
          (SELECT MAX(created_at) FROM activity_logs ${scopeClause})
        ) AS latest_at`,
      args,
    ),
    projectsPool.query(
      `SELECT COUNT(*)::int AS record_count, MAX(updated_at) AS latest_at FROM projects ${scopeClause}`,
      args,
    ),
    productionPool.query(
      `SELECT COUNT(*)::int AS record_count, MAX(recorded_at) AS latest_at,
        COALESCE(SUM(produced), 0)::int AS produced,
        COALESCE(SUM(accepted), 0)::int AS accepted,
        COALESCE(SUM(rejected), 0)::int AS rejected,
        COALESCE(SUM(produced) FILTER (WHERE recorded_at >= NOW() - INTERVAL '24 hours'), 0)::int AS produced_last_24_hours
       FROM production_events ${scopeClause}`,
      args,
    ),
    machinesPool.query(
      `SELECT COUNT(DISTINCT m.id)::int AS record_count,
        (SELECT COUNT(*)::int FROM machine_readings r JOIN machines reading_machine ON reading_machine.id = r.machine_id
         ${scope ? 'WHERE reading_machine.factory_id = $1' : ''}) AS reading_count,
        GREATEST(
          MAX(m.created_at),
          (SELECT MAX(r.observed_at) FROM machine_readings r JOIN machines reading_machine ON reading_machine.id = r.machine_id
           ${scope ? 'WHERE reading_machine.factory_id = $1' : ''})
        ) AS latest_at
       FROM machines m ${machineScopeClause}`,
      args,
    ),
    inspectionsPool.query(
      `SELECT COUNT(*)::int AS record_count, MAX(created_at) AS latest_at FROM inspections ${scopeClause}`,
      args,
    ),
    projectsPool.query(
      `SELECT id, factory_id, name, status, progress, updated_at FROM projects
       ${scopeClause} ORDER BY updated_at DESC LIMIT 20`,
      args,
    ),
    productionPool.query(
      `SELECT id, factory_id, product_name, produced, accepted, rejected, recorded_at FROM production_events
       ${scopeClause} ORDER BY recorded_at DESC LIMIT 20`,
      args,
    ),
    machinesPool.query(
      `SELECT r.id, m.factory_id, m.name AS machine_name, r.temperature_c, r.vibration_mm_s,
        r.is_anomaly, r.observed_at
       FROM machine_readings r JOIN machines m ON m.id = r.machine_id
       ${machineScopeClause} ORDER BY r.observed_at DESC LIMIT 20`,
      args,
    ),
    inspectionsPool.query(
      `SELECT id, factory_id, product_name, defect_class, decision, created_at FROM inspections
       ${scopeClause} ORDER BY created_at DESC LIMIT 20`,
      args,
    ),
    req.user!.role === 'admin' || req.user!.role === 'manager'
      ? pool.query(
        `SELECT l.id, l.factory_id, l.action, l.entity, l.created_at, u.name AS employee, f.name AS factory
         FROM activity_logs l LEFT JOIN users u ON u.id = l.user_id
         LEFT JOIN factories f ON f.id = l.factory_id
         ${scope ? 'WHERE l.factory_id = $1' : ''} ORDER BY l.created_at DESC LIMIT 30`,
        args,
      )
      : Promise.resolve({ rows: [] }),
  ])
  const records = [
    ...projectRows.rows.map((row) => ({
      id: `project-${row.id}`, operation: 'Projects', title: row.name,
      detail: `${row.progress}% complete`, status: row.status, recorded_at: row.updated_at, factory_id: row.factory_id,
    })),
    ...productionRows.rows.map((row) => ({
      id: `production-${row.id}`, operation: 'Production', title: row.product_name,
      detail: `${row.produced} produced · ${row.accepted} accepted · ${row.rejected} rejected`,
      status: 'recorded', recorded_at: row.recorded_at, factory_id: row.factory_id,
    })),
    ...machineRows.rows.map((row) => ({
      id: `reading-${row.id}`, operation: 'Machine telemetry', title: row.machine_name,
      detail: `${Number(row.temperature_c).toFixed(1)} °C · ${Number(row.vibration_mm_s).toFixed(2)} mm/s`,
      status: row.is_anomaly ? 'alert' : 'normal', recorded_at: row.observed_at, factory_id: row.factory_id,
    })),
    ...inspectionRows.rows.map((row) => ({
      id: `inspection-${row.id}`, operation: 'Inspections', title: row.product_name,
      detail: row.defect_class ?? 'No defect detected', status: row.decision, recorded_at: row.created_at, factory_id: row.factory_id,
    })),
  ]
  const factoryIds = [...new Set(records.map((record) => record.factory_id))]
  const factories = factoryIds.length
    ? await pool.query('SELECT id, name FROM factories WHERE id = ANY($1::uuid[])', [factoryIds])
    : { rows: [] }
  const factoryNames = new Map(factories.rows.map((factory) => [factory.id, factory.name]))
  const recentRecords = records
    .map((record) => ({ ...record, factory_name: factoryNames.get(record.factory_id) ?? 'Unknown organization' }))
    .sort((left, right) => new Date(right.recorded_at).getTime() - new Date(left.recorded_at).getTime())
    .slice(0, 30)
  const production = productionStats.rows[0]
  const produced = production.produced
  const accepted = production.accepted
  const rejected = production.rejected
  res.json({
    databases: [
      { operation: 'Organization & audit', database: 'quality', record_count: coreStats.rows[0].record_count, latest_at: coreStats.rows[0].latest_at },
      { operation: 'Projects', database: 'quality_projects', record_count: projectStats.rows[0].record_count, latest_at: projectStats.rows[0].latest_at },
      { operation: 'Production', database: 'quality_production', record_count: production.record_count, latest_at: production.latest_at },
      { operation: 'Machines & telemetry', database: 'quality_machines', record_count: machineStats.rows[0].record_count, related_records: machineStats.rows[0].reading_count, latest_at: machineStats.rows[0].latest_at },
      { operation: 'Inspections', database: 'quality_inspections', record_count: inspectionStats.rows[0].record_count, latest_at: inspectionStats.rows[0].latest_at },
    ],
    production: {
      produced,
      accepted,
      rejected,
      producedLast24Hours: production.produced_last_24_hours,
      ratePerHour: Math.round((production.produced_last_24_hours / 24) * 10) / 10,
      yield: produced ? Math.round((accepted / produced) * 1000) / 10 : 0,
      rejectRate: produced ? Math.round((rejected / produced) * 1000) / 10 : 0,
    },
    recentRecords,
    updates: updates.rows,
  })
}))

app.get('/api/users', allow('admin', 'manager'), asyncRoute(async (req, res) => {
  const scope = factoryScope(req)
  const result = await pool.query(
    `SELECT id, name, email, role, factory_id, created_at FROM users
     ${scope && req.user!.role !== 'admin' ? 'WHERE factory_id = $1' : ''}
     ORDER BY created_at DESC LIMIT 200`,
    scope && req.user!.role !== 'admin' ? [scope] : [],
  )
  res.json(result.rows)
}))

app.post('/api/users', allow('admin', 'manager'), asyncRoute(async (req, res) => {
  const input = z.object({
    name: z.string().trim().min(2).max(120),
    email: z.string().email().max(254),
    password: z.string().min(12).max(128),
    role: z.enum(['manager', 'inspector', 'operator']),
    factoryId: z.string().uuid(),
  }).parse(req.body)
  if (req.user!.role !== 'admin' && req.user!.factoryId !== input.factoryId) {
    return res.status(403).json({ error: 'Managers can only create users in their assigned factory.' })
  }
  const passwordHash = await bcrypt.hash(input.password, 12)
  const result = await pool.query(
    `INSERT INTO users (name, email, password_hash, role, factory_id)
     VALUES ($1, LOWER($2), $3, $4, $5)
     RETURNING id, name, email, role, factory_id, created_at`,
    [input.name, input.email, passwordHash, input.role, input.factoryId],
  )
  await recordActivity(req.user!, 'created employee', `user ${result.rows[0].id}`, input.factoryId)
  res.status(201).json(result.rows[0])
}))

app.get('/api/activity', allow('admin', 'manager'), asyncRoute(async (req, res) => {
  const scope = factoryScope(req)
  const result = await pool.query(
    `SELECT l.id, l.action, l.entity, l.created_at, u.name AS employee, f.name AS factory
     FROM activity_logs l LEFT JOIN users u ON u.id = l.user_id LEFT JOIN factories f ON f.id = l.factory_id
     ${scope && req.user!.role !== 'admin' ? 'WHERE l.factory_id = $1' : ''}
     ORDER BY l.created_at DESC LIMIT 100`,
    scope && req.user!.role !== 'admin' ? [scope] : [],
  )
  res.json(result.rows)
}))

app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (error instanceof z.ZodError) return res.status(400).json({ error: error.issues[0]?.message ?? 'Invalid request.' })
  if (error instanceof multer.MulterError) {
    const message = error.code === 'LIMIT_FILE_SIZE' ? 'Image must be 8 MB or smaller.' : 'Unable to process uploaded image.'
    return res.status(400).json({ error: message })
  }
  const known = error as { status?: number; code?: string; message?: string }
  if (known.code === '23505') return res.status(409).json({ error: 'That email or record already exists.' })
  if (known.status) return res.status(known.status).json({ error: known.message })
  console.error(error)
  res.status(500).json({ error: 'An unexpected server error occurred.' })
})

async function initialize() {
  const databases = [
    { pool, schema: './schema.sql' },
    { pool: projectsPool, schema: './projects-schema.sql' },
    { pool: productionPool, schema: './production-schema.sql' },
    { pool: machinesPool, schema: './machines-schema.sql' },
    { pool: inspectionsPool, schema: './inspections-schema.sql' },
  ]
  for (const database of databases) {
    const schema = await readFile(fileURLToPath(new URL(database.schema, import.meta.url)), 'utf8')
    await database.pool.query(schema)
  }
  const email = process.env.ADMIN_EMAIL?.trim().toLowerCase()
  const password = process.env.ADMIN_PASSWORD
  const adminExists = await pool.query("SELECT 1 FROM users WHERE role = 'admin' LIMIT 1")
  if (!adminExists.rowCount) {
    if (!email || !password) throw new Error('ADMIN_EMAIL and ADMIN_PASSWORD are required to bootstrap the first administrator.')
    if (password.length < 12) throw new Error('ADMIN_PASSWORD must be at least 12 characters.')
    const factory = await pool.query(
      `INSERT INTO factories (name, location) VALUES ($1, $2) RETURNING id`,
      [process.env.DEFAULT_FACTORY_NAME ?? 'Main factory', process.env.DEFAULT_FACTORY_LOCATION ?? ''],
    )
    await pool.query(
      `INSERT INTO users (email, name, password_hash, role, factory_id)
       VALUES ($1, $2, $3, 'admin', $4)`,
      [email, process.env.ADMIN_NAME ?? 'Factory Admin', await bcrypt.hash(password, 12), factory.rows[0].id],
    )
    console.info(`Created initial administrator ${email}`)
  }
  app.listen(port, () => console.info(`Quality API listening on http://localhost:${port}`))
  startMqtt()
}

function startMqtt() {
  if (!process.env.MQTT_URL) {
    console.info('MQTT_URL not configured; live telemetry subscriber is disabled.')
    return
  }
  const client = mqtt.connect(process.env.MQTT_URL, {
    username: process.env.MQTT_USERNAME,
    password: process.env.MQTT_PASSWORD,
    reconnectPeriod: 3000,
  })
  client.on('connect', () => client.subscribe('factory/+/machines/+/telemetry', (error) => {
    if (error) console.error('Unable to subscribe to telemetry topic:', error.message)
    else console.info('Subscribed to factory/+/machines/+/telemetry')
  }))
  client.on('error', (error) => console.error('MQTT connection error:', error.message))
  client.on('message', async (topic, message) => {
    const match = /^factory\/([0-9a-f-]{36})\/machines\/([0-9a-f-]{36})\/telemetry$/i.exec(topic)
    if (!match) return
    try {
      const input = telemetrySchema.parse(JSON.parse(message.toString()))
      await saveTelemetry(match[1], match[2], input)
    } catch (error) {
      console.error(`Invalid telemetry on ${topic}:`, error instanceof Error ? error.message : error)
    }
  })
}

initialize().catch((error: unknown) => {
  console.error('Unable to start quality API:', error)
  void Promise.all([pool, projectsPool, productionPool, machinesPool, inspectionsPool].map((database) => database.end()))
    .finally(() => { process.exitCode = 1 })
})
