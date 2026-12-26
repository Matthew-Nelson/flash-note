CREATE TABLE pilot_access (
  invite_code_id UUID PRIMARY KEY REFERENCES invite_codes(id),
  invited_email VARCHAR(255) NOT NULL CHECK (invited_email = lower(invited_email)),
  user_id UUID UNIQUE REFERENCES users(id),
  expires_at TIMESTAMPTZ,
  disabled_at TIMESTAMPTZ,
  CHECK ((user_id IS NULL) = (expires_at IS NULL))
);
