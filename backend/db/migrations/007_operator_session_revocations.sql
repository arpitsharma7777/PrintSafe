CREATE TABLE operator_session_revocations (
  token_digest BYTEA PRIMARY KEY CHECK (octet_length(token_digest) = 32),
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX operator_session_revocations_expiry_idx ON operator_session_revocations (expires_at);
