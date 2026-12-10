CREATE TABLE document_objects (
  id UUID PRIMARY KEY,
  storage_driver TEXT NOT NULL DEFAULT 's3' CHECK (storage_driver = 's3'),
  object_key TEXT NOT NULL UNIQUE CHECK (object_key = 'printsafe/v1/' || id::text || '.pdf'),
  shop_id UUID NOT NULL,
  session_id UUID NOT NULL,
  job_id UUID UNIQUE REFERENCES jobs(id) ON DELETE SET NULL,
  byte_count BIGINT NOT NULL CHECK (byte_count > 0 AND byte_count <= 2097152),
  sha256 TEXT NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  etag TEXT,
  put_confirmed BOOLEAN NOT NULL DEFAULT FALSE,
  state TEXT NOT NULL DEFAULT 'PENDING'
    CHECK (state IN ('PENDING', 'LIVE', 'PURGE', 'DELETING', 'PURGED', 'REVIEW')),
  attempts SMALLINT NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 6),
  due_at TIMESTAMPTZ NOT NULL DEFAULT (clock_timestamp() + interval '2 minutes'),
  lease_token UUID,
  lease_until TIMESTAMPTZ,
  outcome TEXT,
  CHECK ((state = 'DELETING') = (lease_token IS NOT NULL AND lease_until IS NOT NULL)),
  CHECK (NOT put_confirmed OR etag IS NOT NULL)
);

CREATE INDEX document_objects_due_idx ON document_objects (due_at, id)
  WHERE state IN ('PENDING','PURGE','DELETING');

CREATE TABLE document_object_inventory (
  singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
  storage_scope TEXT CHECK (storage_scope ~ '^[0-9a-f]{64}$'),
  cursor TEXT,
  last_scan TIMESTAMPTZ,
  quarantine_count INTEGER NOT NULL DEFAULT 0 CHECK (quarantine_count >= 0)
);
INSERT INTO document_object_inventory DEFAULT VALUES;

CREATE TABLE document_object_quarantine (
  object_key TEXT PRIMARY KEY,
  detected_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
