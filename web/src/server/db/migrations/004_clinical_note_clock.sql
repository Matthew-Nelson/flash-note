-- JavaScript clients round-trip the optimistic lock token at millisecond precision.
CREATE FUNCTION advance_clinical_note_timestamp() RETURNS trigger AS $$
BEGIN
  NEW.updated_at := GREATEST(clock_timestamp(), OLD.updated_at + INTERVAL '1 millisecond');
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE TRIGGER clinical_notes_updated_at
  BEFORE UPDATE ON clinical_notes
  FOR EACH ROW EXECUTE FUNCTION advance_clinical_note_timestamp();
