-- Distinguish an in-flight upload from an in-flight delete during operator reconciliation.
-- Existing pending rows are uploads; the default preserves that interpretation.
ALTER TABLE medidocs_storage_objects
  ADD COLUMN pending_operation TEXT NOT NULL DEFAULT 'upload'
  CHECK (pending_operation IN ('upload','delete'));
