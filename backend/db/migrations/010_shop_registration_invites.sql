DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM operators
    GROUP BY lower(regexp_replace(email, '^[[:space:]]+|[[:space:]]+$', '', 'g'))
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Resolve duplicate normalized operator emails before migration 010';
  END IF;
END
$$;

CREATE UNIQUE INDEX operators_normalized_email_uidx ON operators
  (lower(regexp_replace(email, '^[[:space:]]+|[[:space:]]+$', '', 'g')));

CREATE TABLE shop_registration_invites (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code_digest BYTEA NOT NULL UNIQUE CHECK (octet_length(code_digest) = 32),
  email VARCHAR(255) NOT NULL CHECK (email <> '' AND email = lower(btrim(email))),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL CHECK (expires_at > created_at),
  revoked_at TIMESTAMPTZ,
  redeemed_at TIMESTAMPTZ,
  CHECK (revoked_at IS NULL OR redeemed_at IS NULL)
);
