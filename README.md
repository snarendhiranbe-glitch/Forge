# ForgeSight Quality Operations

React + TypeScript web app with a Node/Express REST API, operation-specific PostgreSQL databases, MQTT telemetry ingestion, and an optional Ultralytics YOLO inference service.

## Run locally

Prerequisites: Node.js 20.19+ (or 22.12+), npm, and Docker Desktop.

1. Copy `.env.example` to `.env`. Replace `JWT_SECRET` with a random value of at least 32 characters and set a unique `ADMIN_PASSWORD` (at least 12 characters). The example credentials are for local development only.
2. Start PostgreSQL and the local MQTT broker:

   ```powershell
   docker compose up -d postgres mqtt
   ```

   On a new PostgreSQL volume, `postgres-init.sql` creates the separate `quality_projects`, `quality_production`, `quality_machines`, and `quality_inspections` databases. `quality` remains the shared organization, user, and authentication database. The five connection URLs are configured separately in `.env`.

   If reusing an existing PostgreSQL volume, create any missing operation databases once:

   ```powershell
   docker compose exec postgres createdb -U quality quality_projects
   docker compose exec postgres createdb -U quality quality_production
   docker compose exec postgres createdb -U quality quality_machines
   docker compose exec postgres createdb -U quality quality_inspections
   ```

3. Install packages:

   ```powershell
   npm install
   ```

4. If migrating an existing installation, stop the API and copy operational records from the old shared database before restarting it:

   ```powershell
   npm run db:migrate:split
   ```

   The migration is repeatable and leaves the original data in place. Verify the destination databases before retiring the old tables.

5. Launch the API and React app:

   ```powershell
   npm run dev
   ```

6. Open <http://localhost:5173> and sign in with `ADMIN_EMAIL` / `ADMIN_PASSWORD`. The API creates the initial factory and administrator when it first starts and applies each database's schema at startup.

`GET http://localhost:3001/api/health` reports API and database connectivity, MQTT configuration, and YOLO endpoint configuration. API startup requires all five database URLs to point to distinct PostgreSQL databases.

## AI image inspection

Inspection uploads are stored in PostgreSQL and forwarded to the inference service. The API intentionally returns HTTP 503 rather than inventing a classification when inference is unavailable.

1. Place your trained Ultralytics-compatible model at `models/best.pt`.
2. Start the optional inference service:

   ```powershell
   docker compose --profile ai up -d --build yolo
   ```

3. Set `AI_SERVICE_URL=http://localhost:8000` in `.env`, then restart the API.

The service accepts JPG, PNG, and WebP files up to 8 MB and returns class names, confidence values, and bounding boxes. Confirm the model's class labels and validation performance for your inspection process before using results operationally.

## Machine telemetry

MQTT is the recommended factory sensor integration: a gateway/PLC can publish temperature and vibration without exposing a direct database connection. The API subscribes to:

```text
factory/<factory-uuid>/machines/<machine-uuid>/telemetry
```

Example JSON:

```json
{
  "temperatureC": 64.2,
  "vibrationMmS": 2.4,
  "observedAt": "2026-12-04T06:30:00Z"
}
```

Configure `MQTT_URL`, and optionally `MQTT_USERNAME` / `MQTT_PASSWORD`, in the API environment. The local Compose broker allows anonymous connections and binds only to localhost; it is for development only. Production deployments must use broker authentication, TLS, network controls, and a production `mosquitto.conf`/broker policy.

Threshold violations are recorded as machine anomalies using each machine's configured temperature and vibration limits. The REST telemetry endpoint is also available at `POST /api/telemetry/:machineId` for authorized users.

## API surface

- `POST /api/auth/login`, `GET /api/auth/me`
- `GET /api/dashboard/summary`
- `GET/POST /api/inspections` (multipart upload field: `image`)
- `GET/POST /api/production/events`
- `GET/POST /api/projects`, `PATCH /api/projects/:projectId`
- `GET/POST /api/machines`, `GET /api/machines/:machineId/readings`
- `POST /api/telemetry/:machineId`
- `GET /api/analytics?period=7d|30d|90d|365d&interval=day|week|month`
- `GET /api/storage` (factory-scoped database totals, production yield, recent operation records, and audit updates)
- `GET /api/reports/export?format=pdf|xlsx&period=...&interval=...`
- `GET/POST /api/factories`, `GET/POST /api/users`, `GET /api/activity`

JWT sessions expire after eight hours. Roles are `admin`, `manager`, `inspector`, and `operator`; factory-scoped users cannot switch to another factory. Operational actions and sign-ins are written to the activity log. Admins can create factories; managers and admins can create employees and machines; inspectors can run inspections; operators can record production and telemetry.

Projects are stored per factory in PostgreSQL. All signed-in factory users can view projects; admins and managers can create projects and update project status and progress. Completed projects are recorded at 100% progress.

Each operation persists to its own PostgreSQL database: projects, production events, machine assets/readings, and inspections. Organization records, users, and audit activity remain in the shared core database. Analytics and dashboard summaries combine factory-scoped results from the operation databases through the API.

The authenticated Storage page reads those databases without duplicating operational records. It shows per-database totals, all-time production yield and reject rate, a rolling 24-hour production rate, recent workflow records, and recent audit updates, scoped to the selected factory (or all factories for an administrator without a factory selection).

## Notes before production

- Supply and validate a defect-detection model, defect taxonomy, image-retention policy, and acceptance/rejection rules for the product line.
- Connect the deployment to the factory's secured MQTT broker and agree on machine identifiers, units, timestamps, and threshold ownership.
- Configure managed PostgreSQL backups, TLS, secret storage, image retention/deletion, and a production frontend origin.
- Predictive maintenance currently surfaces threshold anomalies and recent vibration averages; it is not a trained remaining-useful-life model.
