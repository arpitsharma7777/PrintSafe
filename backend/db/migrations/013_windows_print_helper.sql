CREATE TABLE windows_print_helpers (
  operator_id UUID PRIMARY KEY REFERENCES operators(id) ON DELETE CASCADE,
  pairing_digest TEXT UNIQUE NOT NULL CHECK (pairing_digest ~ '^[0-9a-f]{64}$'),
  expires_at TIMESTAMPTZ NOT NULL,
  last_seen TIMESTAMPTZ,
  printers JSONB NOT NULL DEFAULT '[]'::jsonb
);

REVOKE ALL ON windows_print_helpers FROM PUBLIC;
DO $$
DECLARE api_role TEXT;
BEGIN
  FOR api_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role') LOOP
    EXECUTE format('REVOKE ALL ON TABLE public.windows_print_helpers FROM %I', api_role);
  END LOOP;
END
$$;

ALTER TABLE browser_print_attempts
  ADD COLUMN helper_digest TEXT,
  ADD COLUMN helper_printer TEXT,
  ADD COLUMN helper_range TEXT,
  ADD COLUMN helper_copies SMALLINT CHECK (helper_copies BETWEEN 1 AND 20),
  ADD COLUMN helper_state TEXT CHECK (helper_state IN ('QUEUED', 'DISPATCHING', 'ACCEPTED', 'NOT_SUBMITTED', 'REVIEW')),
  ADD COLUMN helper_claimed_at TIMESTAMPTZ,
  ADD CONSTRAINT browser_attempt_helper_fields CHECK (
    (helper_state IS NULL AND helper_digest IS NULL AND helper_printer IS NULL AND
     helper_range IS NULL AND helper_copies IS NULL AND helper_claimed_at IS NULL)
    OR
    (helper_state IS NOT NULL AND helper_digest IS NOT NULL AND helper_digest ~ '^[0-9a-f]{64}$' AND
     helper_printer IS NOT NULL AND helper_range IS NOT NULL AND helper_copies IS NOT NULL AND
     ((helper_state = 'QUEUED') = (helper_claimed_at IS NULL)))
  );

CREATE INDEX browser_attempt_helper_pending_idx ON browser_print_attempts (helper_digest, started_at)
  WHERE resolved_at IS NULL AND helper_state IN ('QUEUED', 'DISPATCHING');
