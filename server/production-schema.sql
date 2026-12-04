CREATE TABLE IF NOT EXISTS production_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  factory_id UUID NOT NULL,
  machine_id UUID,
  product_name TEXT NOT NULL,
  produced INTEGER NOT NULL CHECK (produced >= 0),
  accepted INTEGER NOT NULL CHECK (accepted >= 0),
  rejected INTEGER NOT NULL CHECK (rejected >= 0),
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (accepted + rejected = produced)
);

CREATE INDEX IF NOT EXISTS production_factory_time_idx ON production_events(factory_id, recorded_at DESC);
