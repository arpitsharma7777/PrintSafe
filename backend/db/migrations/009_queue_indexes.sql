CREATE INDEX sessions_active_expiry_scan_idx ON sessions (expires_at, id) WHERE status = 'ACTIVE';
CREATE INDEX sessions_active_shop_expiry_idx ON sessions (shop_id, expires_at, id) WHERE status = 'ACTIVE';
CREATE INDEX jobs_session_created_id_idx ON jobs (session_id, created_at, id);
