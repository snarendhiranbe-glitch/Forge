CREATE TABLE IF NOT EXISTS inspections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  factory_id UUID NOT NULL,
  inspected_by UUID,
  product_name TEXT NOT NULL,
  file_name TEXT NOT NULL,
  image_data BYTEA NOT NULL,
  defect_class TEXT,
  confidence NUMERIC,
  predictions JSONB NOT NULL DEFAULT '[]'::jsonb,
  decision TEXT NOT NULL CHECK (decision IN ('accepted', 'rejected')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS inspections_factory_time_idx ON inspections(factory_id, created_at DESC);
