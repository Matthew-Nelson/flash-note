-- Pilot testers confirm that they will enter only fictional patients. This only
-- widens the list, so the app version still serving during a deploy is unaffected.
ALTER TABLE legal_acceptances
  DROP CONSTRAINT valid_document_type,
  ADD CONSTRAINT valid_document_type CHECK (
    document_type IN ('baa', 'terms_of_service', 'privacy_policy', 'fictional_only')
  );
