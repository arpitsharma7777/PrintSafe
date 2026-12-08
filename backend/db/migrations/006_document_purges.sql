CREATE TABLE document_purges (
  artifact_kind TEXT NOT NULL CHECK (artifact_kind IN ('SOURCE', 'STAGED', 'EXTRACT')),
  artifact_key TEXT NOT NULL,
  session_id UUID,
  job_id UUID,
  state TEXT NOT NULL DEFAULT 'PENDING'
    CHECK (state IN ('PENDING', 'RUNNING', 'RETRY', 'COMPLETE', 'FAILED')),
  last_outcome TEXT CHECK (last_outcome IN (
    'REMOVED', 'ALREADY_ABSENT', 'TEMPORARY_FAILURE', 'PERSISTENT_FAILURE', 'BLOCKED', 'UNCERTAIN'
  )),
  error_code TEXT CHECK (error_code ~ '^[A-Z0-9_]{1,40}$'),
  attempt_count SMALLINT NOT NULL DEFAULT 0 CHECK (attempt_count BETWEEN 0 AND 6),
  file_identity TEXT,
  next_attempt_at TIMESTAMPTZ DEFAULT NOW(),
  lease_token UUID,
  lease_expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ,
  PRIMARY KEY (artifact_kind, artifact_key),
  CHECK (
    (artifact_kind = 'STAGED' AND session_id IS NULL AND job_id IS NULL AND
      artifact_key ~ '^printsafe-upload-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}[.]pdf$')
    OR
    (artifact_kind = 'SOURCE' AND session_id IS NOT NULL AND
      artifact_key ~ ('^sessions/' || session_id::text ||
        '/([0-9]{13}-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}-[A-Za-z0-9_-]{1,80}|unverified-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})[.]pdf$'))
    OR
    (artifact_kind = 'EXTRACT' AND session_id IS NOT NULL AND job_id IS NOT NULL AND
      artifact_key ~ ('^sessions/' || session_id::text ||
        '/extract-[0-9]{13}-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}[.]pdf$'))
  ),
  CHECK (
    (state = 'RUNNING' AND lease_token IS NOT NULL AND lease_expires_at IS NOT NULL
      AND attempt_count > 0 AND file_identity IS NOT NULL)
    OR (state <> 'RUNNING' AND lease_token IS NULL AND lease_expires_at IS NULL)
  ),
  CHECK ((state IN ('PENDING', 'RETRY')) = (next_attempt_at IS NOT NULL)),
  CHECK ((state = 'COMPLETE') = (completed_at IS NOT NULL)),
  CHECK (attempt_count = 0 OR file_identity IS NOT NULL),
  CHECK ((
    CASE state
      WHEN 'PENDING' THEN last_outcome IS NULL AND error_code IS NULL AND attempt_count = 0
      WHEN 'RUNNING' THEN last_outcome IS NULL AND error_code IS NULL
      WHEN 'RETRY' THEN error_code IS NOT NULL AND
        (last_outcome = 'BLOCKED' OR (last_outcome = 'TEMPORARY_FAILURE' AND attempt_count BETWEEN 1 AND 5))
      WHEN 'COMPLETE' THEN error_code IS NULL AND
        (last_outcome = 'ALREADY_ABSENT' OR (last_outcome = 'REMOVED' AND attempt_count > 0))
      WHEN 'FAILED' THEN error_code IS NOT NULL AND last_outcome IN ('PERSISTENT_FAILURE', 'UNCERTAIN')
    END
  ) IS TRUE)
);

CREATE INDEX document_purges_due_idx ON document_purges (next_attempt_at)
  WHERE state IN ('PENDING', 'RETRY');
CREATE INDEX document_purges_lease_idx ON document_purges (lease_expires_at)
  WHERE state = 'RUNNING';
CREATE INDEX jobs_storage_key_idx ON jobs (storage_key);
