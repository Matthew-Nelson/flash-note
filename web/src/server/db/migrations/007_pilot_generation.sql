ALTER TABLE pilot_access
  ADD COLUMN tester_role TEXT NOT NULL DEFAULT 'recruiter'
  CHECK (tester_role IN ('pt', 'recruiter'));

CREATE TABLE pilot_generation_control (
  singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
  cycle INTEGER NOT NULL DEFAULT 1 CHECK (cycle > 0),
  paused BOOLEAN NOT NULL DEFAULT FALSE
);

INSERT INTO pilot_generation_control DEFAULT VALUES;

CREATE TABLE pilot_generation_attempts (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  cycle INTEGER NOT NULL CHECK (cycle > 0),
  user_id UUID NOT NULL REFERENCES pilot_access(user_id),
  reserved_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX pilot_generation_attempts_cycle_user ON pilot_generation_attempts (cycle, user_id);
