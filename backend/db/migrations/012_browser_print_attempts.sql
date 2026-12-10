CREATE TABLE browser_print_attempts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id UUID NOT NULL REFERENCES jobs(id) ON DELETE RESTRICT,
  operator_id UUID NOT NULL REFERENCES operators(id) ON DELETE RESTRICT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  resolved_at TIMESTAMPTZ,
  outcome TEXT CHECK (outcome IN ('OPERATOR_CONFIRMED_PRINTED', 'OPERATOR_CONFIRMED_CANCELLED')),
  CHECK ((resolved_at IS NULL) = (outcome IS NULL))
);

CREATE UNIQUE INDEX browser_print_attempts_one_unresolved_job_idx
  ON browser_print_attempts (job_id) WHERE resolved_at IS NULL;
CREATE INDEX browser_print_attempts_history_idx ON browser_print_attempts (job_id, started_at DESC);

REVOKE ALL ON browser_print_attempts FROM PUBLIC;
DO $$
DECLARE api_role TEXT;
BEGIN
  FOR api_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role') LOOP
    EXECUTE format('REVOKE ALL ON TABLE public.browser_print_attempts FROM %I', api_role);
  END LOOP;
END
$$;
