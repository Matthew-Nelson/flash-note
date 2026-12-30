-- Off until an operator turns it on, because each file sent for transcription is billed.
ALTER TABLE pilot_generation_control
  ADD COLUMN dictation_enabled BOOLEAN NOT NULL DEFAULT FALSE;
