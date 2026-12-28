-- A saved note labels the model's text as generated, so the server has to
-- recognise that text when the browser sends it back. An unsaved draft leaves
-- only this fingerprint, never its text.
--
-- The salt that went into the digest is not stored: it is returned with the
-- draft. Without it the digest of a short clinical text cannot be guessed at.
--
-- ON DELETE RESTRICT, like the other clinical tables: a user's generations must
-- be removed before the user. Unlike note versions, rows that no note uses may
-- be deleted, so that the table can be pruned. The reference below protects the
-- rest.
CREATE TABLE note_generations (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  digest      BYTEA NOT NULL CHECK (octet_length(digest) = 32),
  model       TEXT NOT NULL,
  app_version TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE FUNCTION prevent_note_generation_update() RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'note_generations rows cannot be modified';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER note_generations_no_update
  BEFORE UPDATE ON note_generations
  FOR EACH ROW EXECUTE FUNCTION prevent_note_generation_update();

-- NULL for notes saved before this migration and for notes no model wrote.
-- UNIQUE: one draft becomes at most one note. save_attempt is the newest save of
-- the draft that was accepted, counted by the browser, so that an older one that
-- arrives late can be ignored.
ALTER TABLE clinical_notes
  ADD COLUMN generation_id UUID UNIQUE REFERENCES note_generations(id) ON DELETE RESTRICT,
  ADD COLUMN model TEXT,
  ADD COLUMN app_version TEXT,
  ADD COLUMN save_attempt INT CHECK (save_attempt > 0),
  ADD CONSTRAINT clinical_notes_generation_complete CHECK (
    (generation_id IS NULL) = (model IS NULL)
    AND (generation_id IS NULL) = (app_version IS NULL)
    AND (generation_id IS NULL) = (save_attempt IS NULL)
  );

-- True for text written by saving the draft, false for a later edit of the saved
-- note and for versions older than this migration. A repeated save adds to the
-- first one, but must never bury an edit made elsewhere.
ALTER TABLE note_versions ADD COLUMN from_review BOOLEAN NOT NULL DEFAULT false;
