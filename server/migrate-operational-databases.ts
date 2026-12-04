import 'dotenv/config'
import pg, { type QueryResult } from 'pg'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const { Pool } = pg

function databaseUrl(name: string) {
  const value = process.env[name]
  if (!value) throw new Error(`${name} must be configured before migrating.`)
  return value
}

const sourceUrl = databaseUrl('DATABASE_URL')
const destinationUrls = {
  projects: databaseUrl('PROJECTS_DATABASE_URL'),
  production: databaseUrl('PRODUCTION_DATABASE_URL'),
  machines: databaseUrl('MACHINES_DATABASE_URL'),
  inspections: databaseUrl('INSPECTIONS_DATABASE_URL'),
}
const databaseIdentities = [sourceUrl, ...Object.values(destinationUrls)].map((value) => {
  const url = new URL(value)
  return `${url.protocol}//${url.hostname}:${url.port || '5432'}${url.pathname}`
})
if (new Set(databaseIdentities).size !== databaseIdentities.length) {
  throw new Error('The source and each operation must use distinct PostgreSQL database URLs.')
}

const source = new Pool({ connectionString: sourceUrl })
const destinations = {
  projects: new Pool({ connectionString: destinationUrls.projects }),
  production: new Pool({ connectionString: destinationUrls.production }),
  machines: new Pool({ connectionString: destinationUrls.machines }),
  inspections: new Pool({ connectionString: destinationUrls.inspections }),
}

const schemas = [
  { pool: destinations.projects, file: './projects-schema.sql' },
  { pool: destinations.production, file: './production-schema.sql' },
  { pool: destinations.machines, file: './machines-schema.sql' },
  { pool: destinations.inspections, file: './inspections-schema.sql' },
]

const tables = [
  {
    name: 'projects',
    pool: destinations.projects,
    columns: ['id', 'factory_id', 'name', 'description', 'owner_name', 'status', 'progress', 'target_date', 'created_by', 'created_at', 'updated_at'],
  },
  {
    name: 'machines',
    pool: destinations.machines,
    columns: ['id', 'factory_id', 'name', 'line', 'temperature_limit_c', 'vibration_limit_mm_s', 'created_at'],
  },
  {
    name: 'production_events',
    pool: destinations.production,
    columns: ['id', 'factory_id', 'machine_id', 'product_name', 'produced', 'accepted', 'rejected', 'recorded_at'],
  },
  {
    name: 'machine_readings',
    pool: destinations.machines,
    columns: ['id', 'machine_id', 'temperature_c', 'vibration_mm_s', 'is_anomaly', 'observed_at'],
  },
  {
    name: 'inspections',
    pool: destinations.inspections,
    columns: ['id', 'factory_id', 'inspected_by', 'product_name', 'file_name', 'image_data', 'defect_class', 'confidence', 'predictions', 'decision', 'created_at'],
  },
]

async function copyTable(table: (typeof tables)[number]) {
  const exists = await source.query('SELECT to_regclass($1) IS NOT NULL AS present', [`public.${table.name}`])
  if (!exists.rows[0].present) {
    console.info(`Skipped ${table.name}: not present in the source database.`)
    return
  }

  let cursor: string | number | null = null
  let copied = 0
  const batchSize = table.name === 'inspections' ? 10 : 250
  while (true) {
    const cursorClause: string = cursor === null ? '' : 'WHERE id > $1'
    const limitParameter: string = cursor === null ? '$1' : '$2'
    const rows: QueryResult<Record<string, unknown>> = await source.query<Record<string, unknown>>(
      `SELECT ${table.columns.join(', ')} FROM ${table.name} ${cursorClause} ORDER BY id LIMIT ${limitParameter}`,
      cursor === null ? [batchSize] : [cursor, batchSize],
    )
    if (!rows.rowCount) break

    const values: unknown[] = []
    const valueRows = rows.rows.map((row: Record<string, unknown>, rowIndex: number) => {
      const placeholders = table.columns.map((column, columnIndex) => {
        values.push(row[column])
        return `$${rowIndex * table.columns.length + columnIndex + 1}`
      })
      return `(${placeholders.join(', ')})`
    })
    const inserted = await table.pool.query(
      `INSERT INTO ${table.name} (${table.columns.join(', ')})
       VALUES ${valueRows.join(', ')} ON CONFLICT (id) DO NOTHING`,
      values,
    )
    copied += inserted.rowCount ?? 0
    const lastId: unknown = rows.rows[rows.rows.length - 1].id
    if (typeof lastId !== 'string' && typeof lastId !== 'number') {
      throw new Error(`Unexpected primary key value while copying ${table.name}.`)
    }
    cursor = lastId
  }
  console.info(`Copied ${copied} rows from ${table.name}; existing destination IDs were left unchanged.`)
}

async function migrate() {
  for (const schema of schemas) {
    const sql = await readFile(fileURLToPath(new URL(schema.file, import.meta.url)), 'utf8')
    await schema.pool.query(sql)
  }
  for (const table of tables) await copyTable(table)
  await destinations.machines.query(
    `SELECT setval(pg_get_serial_sequence('machine_readings', 'id'),
      COALESCE(MAX(id), 1), COUNT(*) > 0) FROM machine_readings`,
  )
}

migrate()
  .catch((error: unknown) => {
    console.error('Operational database migration failed:', error)
    process.exitCode = 1
  })
  .finally(async () => {
    await Promise.all([source, ...Object.values(destinations)].map((pool) => pool.end()))
  })
