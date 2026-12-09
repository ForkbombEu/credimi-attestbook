-- Durable schema identities for published snapshots that predate #168.
--
-- New rulebook version snapshots freeze each attestation type's stable
-- server-assigned schema UUID in an `attestations[].schemaId` member, so the
-- public TS11 catalogue projects identity from the exact frozen artifact. A
-- snapshot published before this feature has no such member; this table records
-- the conservative, insert-once mapping from that frozen version and
-- attestation name to a schema UUID.
--
-- The mapping is established when the server starts (or an operator calls the
-- explicit backfill) and only when exactly one attestation type with the same
-- name still exists in the rulebook's working copy. A renamed or removed legacy
-- attestation type cannot be identified unambiguously, so it keeps no mapping
-- and is left out of the public projection with a diagnostic instead of being
-- given a guessed or placeholder identity.
--
-- The table is append-only: a mapping is never updated or replaced, so a
-- historical read cannot silently change the public identity of a published
-- type. The foreign key cascades only when a draft rulebook that never had a
-- published version is deleted; published and historical version rows are
-- immutable and cannot be deleted.

CREATE TABLE legacy_schema_identities (
  rulebook_version_id TEXT NOT NULL REFERENCES rulebook_versions (id) ON DELETE CASCADE,
  attestation_name TEXT NOT NULL CHECK (length(trim(attestation_name)) > 0),
  schema_id TEXT NOT NULL CHECK (length(schema_id) = 36),
  created_at TEXT NOT NULL,
  PRIMARY KEY (rulebook_version_id, attestation_name)
);

-- An existing mapping is never replaced, even through `INSERT OR REPLACE`
-- (SQLite resolves that conflict by deleting the row without firing DELETE
-- triggers). The service treats the resulting conflict as "already mapped".
CREATE TRIGGER legacy_schema_identities_insert_identity
BEFORE INSERT ON legacy_schema_identities
WHEN EXISTS (
  SELECT 1 FROM legacy_schema_identities
  WHERE rulebook_version_id = NEW.rulebook_version_id
    AND attestation_name = NEW.attestation_name
)
BEGIN
  SELECT RAISE(ABORT, 'legacy schema identity already exists');
END;

CREATE TRIGGER legacy_schema_identities_immutable_update
BEFORE UPDATE ON legacy_schema_identities
BEGIN
  SELECT RAISE(ABORT, 'legacy schema identities are immutable');
END;

CREATE INDEX legacy_schema_identities_schema_id_idx
  ON legacy_schema_identities (schema_id);
