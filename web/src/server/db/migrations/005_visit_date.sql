-- Creation time cannot tell us when a historical visit took place.
ALTER TABLE clinical_notes ADD COLUMN visit_date date;
