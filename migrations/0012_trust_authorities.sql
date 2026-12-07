-- Per-attestation trust-authority declarations in the working copy (#163).
--
-- A trust authority is authored product data that declares how an attestation
-- type identifies its trusted issuers. It is stored on the attestation row as a
-- deterministic JSON array so draft read/write, version freezing and the
-- standards projection all read the same ordered collection. The values are the
-- TS11 v1.0.1 `TrustAuthority` members (`frameworkType`, `value`, `isLOTE`);
-- no URL is fetched and no issuer-trust evaluation is derived from them.
--
-- Existing rows and legacy snapshots that predate this column read as an empty
-- collection. The appended empty default keeps every historical working copy
-- and every frozen snapshot byte-for-byte unchanged.

ALTER TABLE attestations ADD COLUMN trusted_authorities_json TEXT NOT NULL DEFAULT '[]'
  CHECK (
    json_valid(trusted_authorities_json)
    AND json_type(trusted_authorities_json) = 'array'
  );
