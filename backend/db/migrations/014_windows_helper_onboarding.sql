CREATE TABLE windows_print_pairing_codes (
  operator_id UUID PRIMARY KEY REFERENCES operators(id) ON DELETE CASCADE,
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  code_digest TEXT UNIQUE NOT NULL CHECK (code_digest ~ '^[0-9a-f]{64}$'),
  expires_at TIMESTAMPTZ NOT NULL
);

REVOKE ALL ON windows_print_pairing_codes FROM PUBLIC;
DO $$
DECLARE api_role TEXT;
BEGIN
  FOR api_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role') LOOP
    EXECUTE format('REVOKE ALL ON TABLE public.windows_print_pairing_codes FROM %I', api_role);
  END LOOP;
END
$$;

ALTER TABLE browser_print_attempts ADD COLUMN helper_color TEXT NOT NULL DEFAULT 'default'
  CHECK (helper_color IN ('default', 'color', 'monochrome'));
