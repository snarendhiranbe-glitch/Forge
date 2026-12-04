CREATE TABLE IF NOT EXISTS machines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  factory_id UUID NOT NULL,
  name TEXT NOT NULL,
  line TEXT NOT NULL DEFAULT '',
  temperature_limit_c NUMERIC NOT NULL DEFAULT 80,
  vibration_limit_mm_s NUMERIC NOT NULL DEFAULT 8,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS machine_readings (
  id BIGSERIAL PRIMARY KEY,
  machine_id UUID NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
  temperature_c NUMERIC NOT NULL,
  vibration_mm_s NUMERIC NOT NULL,
  is_anomaly BOOLEAN NOT NULL DEFAULT FALSE,
  observed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS machine_readings_machine_time_idx ON machine_readings(machine_id, observed_at DESC);
CREATE INDEX IF NOT EXISTS machines_factory_name_idx ON machines(factory_id, name);
