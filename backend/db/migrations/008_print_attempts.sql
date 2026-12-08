CREATE TABLE print_attempts (
  id UUID PRIMARY KEY,
  job_id UUID NOT NULL REFERENCES jobs(id) ON DELETE RESTRICT,
  printer_key TEXT NOT NULL CHECK (length(printer_key) BETWEEN 1 AND 255),
  printer_name TEXT NOT NULL CHECK (length(printer_name) BETWEEN 1 AND 255),
  requested_copies SMALLINT NOT NULL CHECK (requested_copies BETWEEN 1 AND 20),
  page_range TEXT NOT NULL CHECK (length(page_range) BETWEEN 1 AND 4096),
  accepted_copies SMALLINT NOT NULL DEFAULT 0 CHECK (accepted_copies BETWEEN 0 AND requested_copies),
  in_flight_copy SMALLINT,
  state TEXT NOT NULL DEFAULT 'PREPARING',
  started_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  released_at TIMESTAMPTZ,
  CHECK (in_flight_copy IS NULL OR
    (in_flight_copy = accepted_copies + 1 AND in_flight_copy <= requested_copies)),
  CHECK (
    (state = 'PREPARING' AND in_flight_copy IS NULL AND released_at IS NULL) OR
    (state = 'DISPATCHING' AND in_flight_copy IS NOT NULL AND released_at IS NULL) OR
    (state = 'ACCEPTED' AND accepted_copies = requested_copies AND in_flight_copy IS NULL AND released_at IS NOT NULL) OR
    (state = 'NOT_SUBMITTED' AND accepted_copies = 0 AND in_flight_copy IS NULL AND released_at IS NOT NULL) OR
    state = 'REVIEW'
  )
);

CREATE INDEX print_attempts_job_history_idx ON print_attempts (job_id, started_at DESC);
CREATE UNIQUE INDEX print_attempts_one_unresolved_job_idx ON print_attempts (job_id)
  WHERE state IN ('PREPARING', 'DISPATCHING', 'REVIEW');
CREATE UNIQUE INDEX print_attempts_one_printer_owner_idx ON print_attempts (printer_key)
  WHERE released_at IS NULL;
