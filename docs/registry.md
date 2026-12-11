# AttestBook registry — persistence, identifiers, authorization and immutable versions

**Status:** Phase 1 registry and versioning slices implemented by
[issue #28](https://github.com/ForkbombEu/credimi-attestbook/issues/28),
[issue #29](https://github.com/ForkbombEu/credimi-attestbook/issues/29), the initial
bounded import slice by [issue #30](https://github.com/ForkbombEu/credimi-attestbook/issues/30)
the idempotent re-import slice by
[issue #31](https://github.com/ForkbombEu/credimi-attestbook/issues/31), the lifecycle and
comparison slice by [issue #41](https://github.com/ForkbombEu/credimi-attestbook/issues/41)
and the publication export slice by
[issue #42](https://github.com/ForkbombEu/credimi-attestbook/issues/42).
They provide a persistent SQLite registry for providers, rulebooks, attestation types, schema
references, write credentials and an audit trail, plus draft/published/historical rulebook
versions with content-addressed artifacts, SHA-256 digests, provenance, immutable publication
and a reproducible publication export manifest, and a provider-scoped import identity that
makes re-import idempotent. [Issue #97](https://github.com/ForkbombEu/credimi-attestbook/issues/97)
adds provider-owned, content-addressed credential schema documents (JSON Schema 2020-12 and
SD-JWT VC Type Metadata) with exact bytes, media type, digest and creation provenance. These
are **not** the HTTP contract, credential validation or a conformance claim; see
[`docs/import.md`](import.md) for the import pipeline.

**Authoritative spec:** [`docs/specification.md`](specification.md) (FR-001, FR-002, FR-003,
FR-008, §13, §15, §17)
**Decisions:** [`docs/implementation-plan.md`](implementation-plan.md) D-7 (SQLite), D-6
(content digest) and D-10 (provisional product authentication)
**Architecture:** [`docs/architecture.md`](architecture.md) §6 (authorization and ownership),
§7 (domain model), §9 (reproducibility and content digest) and §10 (persistence tradeoffs)

## 1. Scope and boundaries

Implemented by #28:

- a migration runner and the initial registry schema (`migrations/0001_registry.sql`);
- persistent providers, provider ownership and publication-authority binding;
- persistent rulebooks with name, description, source URL, provenance, applicable profile,
  publication status and internal metadata;
- persistent attestation types (`attestationLoS`, `bindingType`, `supportedFormats`) and
  schema references (`formatIdentifier`, `uri`, W3C SRI `integrity`);
- provisional bearer-token authentication bound to a provider, and service-level ownership
  enforcement for every mutation;
- an audit trail for privileged mutations.

Implemented by #29 (`migrations/0002_versions_artifacts.sql`):

- draft, published and historical rulebook versions with a per-rulebook SemVer label;
- content-addressed artifacts: a version's exact snapshot bytes are stored once under their
  SHA-256 digest;
- digest verification and version-specific retrieval by `(rulebookId, version)` and by
  content digest;
- immutable published and historical versions, enforced by service checks **and** SQLite
  triggers that reject `UPDATE`/`DELETE`;
- version provenance recorded on every version and a publication audit entry recording who
  published which digest under which profile, and which versions were superseded.

Implemented by #41:

- `transitions.ts`: the service-level lifecycle policy. A frozen version may only move
  `draft -> published` (publication) and `published -> historical` (supersede), and a rulebook
  working copy may only move `draft -> published` (publishing) or `published -> draft`
  (creating the next version). Every other transition is rejected with `immutable` before any
  write, in addition to the SQLite triggers;
- `lifecycle/version-diff.ts`: a deterministic structural comparison of two stored snapshot
  documents. Snapshot identity fields (`format`, `rulebookId` and the version label) are
  excluded, object keys are visited in sorted order and changes are JSON Pointer paths sorted
  by path;
- `lifecycle/readiness.ts`: publication-readiness checks over the stored bytes, the current
  working copy, the snapshot content and the owning rulebook's status (draft state, rulebook
  transition, digest integrity, staleness, structural and TS11 v1.0.1 validation, profile
  coverage and attestation types), with explicit limitations and no conformance claim. The
  registry supplies the same candidate inputs publish uses, so readiness and publication
  cannot disagree; a draft version left on a `published` rulebook is not publishable until
  the next version reopens the working copy;
- `Registry.refreshDraftRulebookVersion` is exposed over the API: a draft snapshot can be
  re-taken from the current working copy, while a published or historical version stays
  immutable.

Implemented by #42:

- `src/publication/export.ts` builds the publication export manifest from frozen data only:
  the version row, its provenance and the snapshot document. The rulebook working copy is
  never read, so the export of a published version is stable across repeated reads and later
  drafts, edits or supersession;
- the manifest carries a bounded provenance projection (`adapter`, `sourceUrl`,
  `contentDigest`, `retrievedAt`, `profile`, `conformance`, `importedAt`) rather than the raw
  provenance row. Import provenance can include untrusted envelope metadata, redirect chains
  and optional source labels, so the public manifest excludes them (§15 personal-data
  minimisation);
- the manifest carries the frozen rulebook identity, the exact byte length, the SHA-256
  content digest, the publication time, bounded provenance and an explicit
  `integrity: { algorithm: "sha256", verified: true }` result. The digest is recomputed
  before every export; a mismatch fails as a server fault rather than exporting corrupt
  bytes as verified;
- there is no publication signature: OWF 0.5.4 signs only a bare OWF-profile `SchemaMeta`
  compact JWS, a version snapshot is not a `SchemaMeta`, and the TS11 v1.0.1
  catalogue-response JWS is not implemented by the package. The manifest reports
  `signature.status: "unsupported"` with the concrete reason instead of inventing
  proprietary signing semantics (FR-008, [`docs/standards.md`](standards.md) §5.8 and §6.2);
- the HTTP layer exposes `GET .../versions/{version}/export` (exact attachment bytes with
  `Content-Digest`, `ETag` and a sanitised `Content-Disposition` filename) and
  `GET .../versions/{version}/export/manifest`. Both are public and accept only published or
  historical versions; a draft answers `409 conflict`. The existing `/content` route remains
  the exact-bytes read for any version.

Implemented by #40:

- rulebook-level schema references on create (owned by no attestation type);
- `getDraftContent` and `replaceDraftContent`: the draft working copy is readable and
  replaceable as one document through the same normalized rows, in one authorized
  transaction, without touching version snapshots or their content-addressed artifacts.

Implemented by #30:

- `RulebookImporter` creates drafts from a compatible, bounded URL/JSON preview through
  `createRulebooks`, which writes the whole source in one transaction, and stores
  `sourceUrl` plus provenance (adapter, retrieval time, byte length, exact-bytes SHA-256
  digest, envelope, profile, conformance and the source's own conformance signal);
- `createRulebook` accepts an attestation's schema references in the same call, and
  `createRulebooks` batches several creates in one transaction, so an imported rulebook, its
  attestation type and its references are written atomically; the references' OWF
  `meta`/unknown members are retained as registry-internal metadata.

Implemented by #31:

- `migrations/0003_import_identity.sql` adds `rulebooks.import_key` and a partial unique
  index on `(provider_id, import_key)`, so an external entry can map to at most one rulebook
  per provider even under a concurrent write;
- `createRulebook`/`createRulebooks` accept an optional, validated `importKey`;
- `Registry.findImportedRulebook` looks an entry identity up **only** for the authenticated
  provider, which is the service seam for idempotent re-import;
- `Registry.normalizeRulebookInput` validates and normalizes a create input exactly as a
  write would without inserting anything, so the importer fingerprints the stored form
  (trimmed text, parsed URLs, bounded arrays) rather than the raw source;
- the identity is product metadata: it is never included in a version snapshot or a
  standards document, and the import pipeline stores the per-entry content fingerprint in
  provenance.

Implemented by #97 (`migrations/0006_credential_schema_documents.sql`):

- provider-owned credential schema documents stored as exact UTF-8 bytes in the existing
  content-addressed `artifacts` table, with a stable document id, a canonical media type, a
  lowercase-hex SHA-256 digest and bounded creation provenance;
- two supported profiles: `json_schema_2020_12` (`application/schema+json`) and
  `sd_jwt_vc_type_metadata` (`application/json`). Bytes are bounded, must decode as strict
  UTF-8 JSON, must parse to an object (or a boolean schema for JSON Schema), must not repeat a
  member name in any object, and are bounded in nesting depth and node count. JSON Schema must
  declare the 2020-12 dialect when it has `$schema`, must not use a keyword AttestBook cannot evaluate safely, and must compile in the
  #32 schema sandbox under its time, RSS, output and concurrency limits; SD-JWT VC Type
  Metadata must match the pinned `@sd-jwt/sd-jwt-vc` `TypeMetadataFormatSchema` and carry a
  non-empty `vct`;
- `Registry.registerCredentialSchemaDocument` derives the provider from the verified actor and
  is idempotent for the same provider and content. Identical content is shared across
  providers (one artifact, one association per provider), and a digest that already resolves
  to different bytes or a different media type is rejected before an association is written;
- associations are insert-once and immutable in the service and in SQLite; a provider cannot
  change another provider's association, and provider deletion is restricted while it still
  owns one. Registration writes a `schema_document.create` audit row;
- `getCredentialSchemaDocument`, `getCredentialSchemaDocumentContent`,
  `listCredentialSchemaDocuments` and `verifyCredentialSchemaDocumentDigest` expose the
  metadata, exact bytes and digest verification to later HTTP endpoints. They are public
  reads, like the rest of the catalogue.

Deliberately **not** in #97 (added by later slices): the public URL/HTTP surface
([#98](https://github.com/ForkbombEu/credimi-attestbook/issues/98)), the provider
registration/reference API ([#99](https://github.com/ForkbombEu/credimi-attestbook/issues/99))
and validation-time resolution ([#101](https://github.com/ForkbombEu/credimi-attestbook/issues/101),
documented in [`docs/validation.md`](validation.md) §3). The editor controls, fixture generation
and detail UI remain follow-up issues
([#100](https://github.com/ForkbombEu/credimi-attestbook/issues/100),
[#102](https://github.com/ForkbombEu/credimi-attestbook/issues/102),
[#103](https://github.com/ForkbombEu/credimi-attestbook/issues/103)).
Existing external `{formatIdentifier, uri, integrity}` references and published/historical
snapshots are unchanged.

Deliberately **not** in #28/#29/#30/#31:

- automatic application of a changed source to an existing draft (the importer reports
  conflicts instead; resolution uses the version lifecycle) — see [`docs/import.md`](import.md)
  §5;
- scheduled synchronization, conditional fetching and source-availability diagnostics —
  later FR-005 slices;
- credential validation against a version — issues #32/#33;
- the versioned REST API and generated OpenAPI — implemented by
  [issue #34](https://github.com/ForkbombEu/credimi-attestbook/issues/34) in `src/api/` and
  documented in [`docs/api.md`](api.md);
- HTTP rate limiting, token expiry/rotation and provider-management HTTP routes — not
  implemented in Phase 1; the write API's authentication, provider ownership and secret
  handling are documented in [`docs/security.md`](security.md);
- a publication signature and a TS11/OWF wire-document export — the export is the frozen
  AttestBook snapshot plus its manifest; signing is deliberately not fabricated because the
  pinned OWF package does not support the TS11 catalogue-response JWS. The draft lifecycle,
  comparison and readiness checks themselves are implemented by #41, and the export surface
  by #42;
- semantic content canonicalization — explicitly out of scope (D-6, R-17).

The server opens the database and applies migrations at startup; the registry service is
wired into the versioned HTTP API described in [`docs/api.md`](api.md), and the service
contract remains the seam the routes call.

Implemented by #163 (`migrations/0012_trust_authorities.sql`):

- an ordered, per-attestation `trustedAuthorities` collection in the draft working copy and
  in each frozen version snapshot. All three TS11 v1.0.1 framework types are authored:
  `etsi_tl` (a Trusted List URI with an explicit `isLOTE` choice), `aki` (a base64url X.509
  Authority Key Identifier) and `openid_federation` (an Entity Identifier);
- server-side syntax, cardinality, duplicate and sub-qualifier validation with the failing
  entry's path; provider ownership is the same as every other attestation write;
- deterministic snapshot serialization (authored order, fixed member order, omitted when
  empty) so historical bytes and digests stay unchanged, and a read model that presents a
  pre-feature snapshot without the member as an empty collection;
- the same declarations in the TS11 `SchemaMeta` projection used by live authoring
  validation, and in the public draft and frozen-version reads. Saving or rendering an
  authority never fetches its URL and never evaluates issuer trust.

## 2. Storage engine and migrations

The Phase 1 engine is one SQLite database file behind a repository/service boundary
(decision D-7). `src/db/database.ts` opens a connection with:

- `PRAGMA journal_mode = WAL` for concurrent readers while one writer commits;
- `PRAGMA foreign_keys = ON`, so provider→rulebook→attestation/schema relationships and
  cascades are enforced by the database;
- `PRAGMA busy_timeout = 5000` so a short write lock waits instead of failing immediately.

Migrations are ordered `.sql` files in `migrations/`, imported as text by
`src/db/migrations.ts` so the production bundle does not depend on
a runtime working directory. Each applied version is recorded in `schema_migrations` with its
SHA-256 checksum. The runner:

- applies each pending migration in its own transaction;
- is a no-op when the database is current;
- refuses a checksum that no longer matches an applied migration (edit a new migration, never
  an applied one);
- refuses a database that records a migration this build does not know, instead of silently
  running a downgraded schema.

Initial tables (`0001_registry`), version tables (`0002_versions_artifacts`), the import
identity column added by `0003_import_identity` and the provider-owned schema document table
added by `0006_credential_schema_documents`:

| Table | Purpose | Integrity rules |
| --- | --- | --- |
| `providers` | Attestation Scheme Provider and publication-authority account binding | unique, operator-assigned, non-empty authority; JSON-object metadata |
| `auth_tokens` | Provisional write credentials | only a SHA-256 token hash is stored; provider-scoped, revocable |
| `rulebooks` | Stable rulebook identity and product metadata | provider foreign key; status ∈ draft/published/historical; JSON-object provenance/metadata; optional 64-hex `import_key`, unique per provider through a partial index |
| `rulebook_versions` | Draft/published/historical snapshots of a rulebook | unique `(rulebook_id, version)`; digest required; artifact foreign key; status and `published_at` must agree |
| `artifacts` | Content-addressed exact snapshot and schema document bytes | `digest` primary key; bytes never updated or deleted |
| `credential_schema_documents` | Provider-owned immutable credential schema associations | unique `(provider_id, content_digest)`; digest and provider foreign keys; kind fixes the media type; artifact media type must agree; `UPDATE`/`DELETE` rejected |
| `attestations` | Attestation types owned by a rulebook | unique `(rulebook_id, name)`; formats stored as JSON array |
| `schema_refs` | Format identifier, URI and SRI value | one format per attestation type (and separately one per rulebook-level scope); an optional attestation must belong to the same rulebook |
| `audit_log` | Privileged mutation and publication trail | actor, action, entity and timestamp |
| `legacy_schema_identities` | Durable schema UUID for pre-#168 published attestation types (#168) | PK `(rulebook_version_id, attestation_name)`; version foreign key with cascade; insert-once trigger and an `UPDATE` rejection; the catalogue never derives identity from the working copy |
| `schema_migrations` | Applied migration bookkeeping | version, checksum and application timestamp |

The version and schema document tables are immutable where it matters: `artifacts` rejects
`UPDATE` and `DELETE` outright, `rulebook_versions` rejects `UPDATE`/`DELETE` once a row is
published or historical, and the only accepted transition for a published row is
`published → historical` when a newer version is published. `credential_schema_documents`
rejects `UPDATE`/`DELETE` and a second insert of the same identity (so `INSERT OR REPLACE`
cannot delete an association through conflict resolution). The initial schema deliberately
keeps stable rulebook identity and product metadata in `rulebooks`; versioned content is
stored beside it in `rulebook_versions` and `artifacts`, never merged into the product
columns.

Migration `0003_import_identity` only adds the nullable `import_key` column and the partial
unique index; existing local rulebooks keep `NULL` and are excluded from the index. SQLite
adds the column with a `length(import_key) = 64` check, so a malformed key cannot be written
even by a caller that bypasses the service.

Migration `0006_credential_schema_documents` only adds the new association table and its
triggers; it does not alter `artifacts`, `rulebook_versions`, `schema_refs` or any existing
row, so it applies to a populated pre-feature database without rewriting snapshots or
external references.

Migration `0013_legacy_schema_identities` only adds the append-only legacy mapping table and
its triggers. It does not alter an artifact, a snapshot byte or a version row. New snapshots
carry `attestations[].schemaId`; an older snapshot keeps its exact bytes and is mapped on the
first backfill when the match is unambiguous (§6.10). A draft version frozen before the change
must be refreshed before it can be published (§6.10 upgrade note).

## 3. Stable identifiers

All AttestBook identifiers are **server-generated, opaque and stable for the lifetime of the
resource**:

| Resource | Identifier | Stability rule |
| --- | --- | --- |
| Provider | `providers.id` | Never derived from a name, URL or contact detail; survives account renames |
| Rulebook | `rulebooks.id` | The stable AttestBook identity; it is not the TS11 `SchemaMeta.id` and does not change when the rulebook name, source URL or metadata changes |
| Rulebook version | `(rulebook_id, version)` | The version label is unique per rulebook; `rulebook_versions.id` is an internal opaque UUID and content changes create a new digest or a new version, never a new identity |
| Artifact | `artifacts.digest` | The SHA-256 of the exact bytes; content-addressed, so the identity *is* the content |
| Credential schema document | `credential_schema_documents.id` | Stable opaque document id for a provider's association; content changes create new bytes and a new document, never a new identity for the old one |
| Attestation type | `attestations.id` | Stable within its rulebook; name changes do not create a new identity. It is also the public TS11 `SchemaMeta.id`, frozen into new snapshots as `schemaId` (#168) |
| Schema reference | `schema_refs.id` | Stable within its rulebook; URI/integrity updates do not create a new identity |
| Import identity | `rulebooks.import_key` | Deterministic, not opaque: SHA-256 of the source and entry identity; unique per provider; never changes after creation and is never a public resource id |
| Write token | `auth_tokens.id` | Stable public token handle; the raw bearer secret is separate and shown only once |

The default generator is UUID v4 (`crypto.randomUUID()`), created inside the service, and
callers cannot supply or override provider/rulebook/attestation/schema-reference/version or
credential-schema-document IDs.
Database primary keys are the only identity authority; SQLite row ids are insertion order and
are not exposed. Version labels are caller-supplied but validated and unique per rulebook; a
content digest is not a label, it identifies exact bytes. The import key is the one
deterministic identity: it is computed by the import service (not a user id), scoped to the
provider, and exists only to recognise the rulebook created from the same external entry on a
later import ([`docs/import.md`](import.md) §5).

The TS11 v1.0.1 `SchemaMeta.id` is a **per-version wire value** (server-assigned UUID, TS11
§4.3.1) and is not the same thing as the AttestBook rulebook id. The standards adapter in
`src/standards/` keeps the canonical wire document and product
metadata (`ProductMetadata`) as separate types; #29 stores a version's exact snapshot
document and digest next to, not instead of, this stable product identity. The snapshot is an
internal AttestBook artifact, not a TS11 wire document; import (#30) supplies the bytes that
become exportable standards content.

## 4. Standards metadata boundary

FR-001 requires AttestBook-specific metadata to be distinguishable from normative TS11 fields
and forbids injecting proprietary fields into standards documents. The registry therefore
stores three classes of data separately:

| Data | Class | Storage | Serialized into a TS11/OWF document? |
| --- | --- | --- | --- |
| `attestationLoS`, `bindingType`, `supportedFormats[]` | TS11/ETSI values (extensible data, D-5) | typed columns + JSON array | Yes, only through the standards adapter |
| `schema_refs.format_identifier`, `uri`, `integrity` | TS11 `Schema` values / W3C SRI | typed columns | Yes, only through the standards adapter |
| `attestations.trusted_authorities_json` | TS11 `TrustAuthority` declarations (authored product data) | ordered JSON array on the attestation row | Yes, only through the standards adapter |
| `attestations.id` (frozen as `attestations[].schemaId`) | Stable public schema identity (TS11 `SchemaMeta.id`) | generated UUID on the attestation row, copied into the snapshot | Yes: the catalogue projection uses it as the `SchemaMeta.id` |
| `legacy_schema_identities` | Durable legacy identity mapping | append-only table | Yes, only through the catalogue projection |
| `applicableSpec` (e.g. `ts11@1.0.1`) | AttestBook profile baseline | column | No: it identifies which profile a version is written against |
| `sourceUrl`, `provenance_json` (rulebook and version) | AttestBook provenance | column / JSON | No |
| `rulebooks.import_key`, provenance `contentFingerprint` | Import identity and change detection | column / JSON | No: import-internal product metadata |
| version snapshot bytes (`artifacts.bytes`) | Versioned content artifact (internal, deterministic JSON) | content-addressed BLOB | No: it is not a TS11/OWF document and is never exported as one |
| credential schema document bytes (`artifacts.bytes` referenced by `credential_schema_documents`) | Untrusted external schema/type-metadata content | content-addressed BLOB | No: only a rulebook's `{formatIdentifier, uri, integrity}` reference is serialized, never the body; later HTTP endpoints serve the exact bytes separately |
| `credential_schema_documents.provenance_json`, ownership, digest, media type | AttestBook product state | typed columns / JSON | No |
| `content_digest`, `published_at`, `rulebook_versions.status` | AttestBook product state | typed columns | No |
| `metadata_json` on providers, rulebooks, attestations and schema references | AttestBook-internal metadata | JSON column | No |
| `publicationStatus`, timestamps, ownership, `auth_tokens`, `audit_log` | AttestBook product state | typed columns/tables | No |

Rules enforced by the implementation and its tests:

- internal metadata is held in its own columns and is **never** merged into a canonical
  standards document; the adapter's `ProductMetadata` type and `productMetadataLeaks` guard
  make that boundary explicit;
- enumerated TS11/ETSI values are validated as bounded strings, not closed TypeScript unions,
  so a later ETSI value does not require a registry migration (D-5);
- import/provenance information (`sourceUrl`, `provenance`, `import_key`) is product data and
  does not become a TS11 member; `sourceUrl` also does not confer publication authority
  (FR-003);
- JSON columns are constrained by SQLite `json_valid`/`json_type` checks, so malformed
  metadata cannot be written even by a caller that bypasses the service.

## 5. Authentication, ownership and authorization

TS11 §5.2.2 leaves the concrete authorization mechanism unspecified, so AttestBook uses the
provisional product model of D-10. The service enforces it, not the UI or a route handler:

1. **Provisioning is an operator action.** `provisionProvider` in `src/registry/bootstrap.ts`
   creates a provider, assigns its publication authority and issues its first token. It is
   deliberately not a `Registry` service method: this is the only unauthenticated write and
   exists because a provider cannot hold a token before it exists; it is never exposed as an
   HTTP route. The publication authority is case-insensitively unique and cannot be changed
   through the service, so a provider cannot self-assert another account's authority (FR-003).
2. **Writes require a verified actor.** `issueToken`, `updateProvider`, `deleteProvider` and
   every rulebook/attestation/schema/version mutation take an `AuthenticatedActor` bound to one
   provider; they never take a raw credential. The HTTP transport produces that actor from a
   provider bearer token (`authenticateBearer`) or from the administrator browser session, so
   both credentials reach the same ownership and audit rules and a session never needs a
   synthetic token. Bearer tokens use the `att_` prefix, 256 random bits and a SHA-256 hash at
   rest; the raw secret is returned once at issuance and cannot be recovered from the database.
3. **Ownership is checked on the stored resource.** A mutation loads the rulebook and requires
   its `provider_id` to equal the authenticated actor's provider. The create input has no
   provider field, so a caller cannot create a rulebook for another provider. Cross-provider
   attempts fail with `forbidden`, and token management is scoped to the actor's provider.
   Credential schema document registration likewise derives the owner from the actor and has
   no provider input; the association is immutable after creation, so there is no
   cross-provider mutation path.
4. **Reads are public.** Provider and rulebook catalogue reads (including attestations,
   schema references, versions, version content and digest verification) require no token,
   mirroring the public-read requirement of TS11 §5.2.1. Stored schema document metadata,
   exact bytes and digest verification are public reads too. The import-identity lookup is the
   exception: `findImportedRulebook` requires the authenticated provider's token and only
   returns that provider's rulebook, because the key is import-internal.
5. **Draft-only rulebook content.** Rulebook, attestation and schema-reference mutations
   require the rulebook to be `draft`; `published` and `historical` rulebooks reject them with
   `immutable`. Publishing a version sets the rulebook to `published`; creating the next draft
   version reopens the working copy to `draft` while every published version stays frozen. A
   rulebook with published or historical versions cannot be deleted, even while its working
   copy is a draft.
6. **Version mutations follow the lifecycle.** `createRulebookVersion` and
   `refreshDraftRulebookVersion` accept only the owning provider; `publishRulebookVersion`
   requires the stored snapshot to still match the rulebook's current content. Draft rows may
   be refreshed; published and historical rows are immutable in the service *and* in the
   database. See §6.
7. **Mutations are audited.** Creates, updates, deletes, token issuance and revocation write
   an `audit_log` row with the acting provider (or `null` for operator provisioning). Version
   creation, refresh and publication write `version.create`, `version.refresh` and
   `version.publish` rows; a publication row records the digest, profile and superseded
   versions. Removing an attestation type deletes its schema references explicitly and records
   `schema_ref.delete` rows with reason `attestation.delete` before the attestation row.
   Deleting a rulebook likewise records an explicit `schema_ref.delete` and
   `attestation.delete` row for each child (reason `rulebook.delete`) before the rulebook row.
   Child mutations also update the rulebook's `updatedAt`.

Token revocation is idempotent and only affects the authenticated provider's tokens. Phase 1
does not yet implement token expiry, rotation policy or rate limiting; the HTTP write
authentication and ownership checks are implemented in `src/api/routes.ts` and verified in
`src/api/security.test.ts`, with the complete model in [`docs/security.md`](security.md). The
single-writer SQLite limitation is documented in the implementation plan (R-6, D-7). Secrets,
token hashes and payload metadata are never logged by this module.

## 6. Versions, artifacts, digests and publication

### 6.1 Lifecycle

A rulebook starts `draft` and has no versions until the provider freezes one. A version moves
`draft → published → historical`; the rulebook's own `publicationStatus` reflects the working
copy:

| Operation | Requires | Effect |
| --- | --- | --- |
| `createRulebookVersion(rulebookId, { version, provenance? })` | owning provider; rulebook not `historical`; unique SemVer label | snapshots current content as a `draft` version; reopens a `published` rulebook to `draft` |
| `refreshDraftRulebookVersion(rulebookId, version)` | owning provider; version is `draft` | re-snapshots current content and updates the digest; no-op for identical content |
| `publishRulebookVersion(rulebookId, version)` | owning provider; version is `draft`; stored digest matches current content | freezes the version as `published`, demotes previously published versions to `historical`, sets the rulebook to `published` |
| `replaceDraftContent(rulebookId, document)` | owning provider; rulebook's working copy is `draft` | replaces metadata, attestation types and schema references in one transaction; frozen/published version rows and artifacts are untouched, and a later publish of a stale draft version still answers `conflict` until it is refreshed. Internal row metadata (the importer's `profile`/`conformance` and OWF `meta`/`unknownMembers`) is kept for an attestation matched by name and a reference matched by attestation, `formatIdentifier` and `uri`; new or changed entries start with `{}` |
| `deleteRulebook(rulebookId)` | owning provider; rulebook is `draft` and has no published/historical versions | deletes draft versions; published/historical rows can never be deleted |

`historical` is only produced by supersession: a version that was never published cannot jump
straight to `historical`, so the status always means "published once, superseded since". Version
labels are numeric `MAJOR.MINOR` or `MAJOR.MINOR.PATCH` (architecture §9; TS11 §4.5.1);
prerelease and build suffixes are not accepted yet.

Publishing a stale snapshot is refused with `conflict`: `publishRulebookVersion` recomputes the
digest of the rulebook's current content and compares it with the stored version digest. The
provider must call `refreshDraftRulebookVersion` explicitly, so a version is never published
with content that changed after the provider froze it.

Supersession follows **publication order**, not a SemVer comparison: this slice does not
require a new label to be numerically greater, so publishing `0.9` after `2.0` still makes
`2.0` historical. Authoring/ordering policy is left to the editor slice.

Every successful **new** publication also appends exactly one durable
`rulebook.published` event, in the same transaction as the status change, so independent
issuers and verifiers can discover the exact immutable version that was published (§6.8).

`replaceDraftContent` validates and builds the whole document before its transaction, so a
failed validation leaves the previous working copy byte-for-byte intact. It deletes and
re-inserts the mutable working-copy rows (with audit entries), never version or artifact
rows; `requireOwnedDraft` refuses published and historical rulebooks with `immutable`. This
is the service guarantee behind UI-003's "no published artifact mutation".

The editable document deliberately omits registry-internal row metadata. An attestation
whose name is unchanged keeps its previous row id, creation time and internal metadata; a
schema reference whose attestation, `formatIdentifier` and `uri` are unchanged does the same.
A renamed attestation or a changed reference starts fresh, so an unchanged editor save does
not reset importer provenance and does not make a later re-import report a false
`locally_modified` conflict.

While the next draft is in progress, the rulebook's catalogue `publicationStatus` is `draft`
even though a published version remains retrievable. The versioned API exposes the full
version list alongside the working state (see [`docs/api.md`](api.md)), so catalogue
consumers are not misled.

### 6.2 Content digest and artifact

The version's content is a deterministic JSON snapshot of the rulebook's content at freeze
time: format marker, rulebook id, version label, profile (`specVersion`), name, description,
source URL, attestation types with their trust-authority declarations and schema references,
and rulebook-level schema references. Internal metadata, provenance, provider identity and timestamps are deliberately
excluded from the bytes; they live on the row. The bytes have media type
`application/vnd.attestbook.rulebook-version+json` and are stored once in `artifacts`, keyed by
their lowercase hex SHA-256 digest (D-6). Because the serializer fixes field order, the same
stored state produces the same bytes and digest.

This is byte-exact reproducibility, not semantic canonicalization: a re-serialized source JSON
with a different key order or whitespace is different content and gets a different digest
(known limitation R-17). The snapshot is an internal artifact, not a TS11/OWF wire document;
import (#30) supplies the exact bytes that become the exportable standards artifact, reusing
the same content-addressed store.

### 6.3 Retrieval, verification and provenance

- `getRulebookVersion(rulebookId, version)` and `listRulebookVersions(rulebookId)` return the
  version rows publicly.
- `getRulebookVersionContent(rulebookId, version)` returns the exact stored bytes and media
  type; a consumer can verify them with its own SHA-256 implementation.
- `verifyRulebookVersionDigest(rulebookId, version)` recomputes the digest over the stored
  bytes and reports `expectedDigest`, `actualDigest` and `verified`.
- `findRulebookVersionsByDigest(digest)` retrieves versions by content digest, which is how a
  validation run or export references the exact bytes it used (FR-002).
- `RulebookVersion.provenance` records version provenance. Creation defaults to the rulebook's
  provenance or accepts explicit provenance; publication is recorded in the audit log with the
  actor, timestamp, digest, profile and superseded versions, and in `published_at`.
  Provenance is captured when the version is created; refreshing draft content does not change
  it, so a rulebook-provenance change made before publication requires a new version. This
  slice has no separate "edit version provenance" operation.

Version snapshot bytes are retrievable over the public API (`GET .../versions/{version}/content`,
with a `Content-Digest` header), and published or historical artifacts additionally have the
publication-grade `GET .../versions/{version}/export` download and `.../export/manifest`
routes (§6.5). Comparison is owned by #37; this slice stores the data needed for it.

### 6.4 Immutability enforcement

Immutability does not depend on the caller using the service.
`migrations/0002_versions_artifacts.sql` adds triggers that:

- reject every `UPDATE` and `DELETE` on `artifacts`, so a digest can never disagree with its
  bytes;
- reject an `INSERT` of an existing artifact digest, so `INSERT OR REPLACE` cannot swap the
  bytes behind a key (SQLite's REPLACE deletes the old row without firing `DELETE` triggers);
- reject an `INSERT` or `UPDATE` that would claim an existing version id or
  `(rulebook_id, version)` label, so `INSERT OR REPLACE`/`UPDATE OR REPLACE` cannot delete a
  published row through conflict resolution;
- reject `UPDATE`/`DELETE` on `rulebook_versions` rows whose stored status is `published` or
  `historical`, except the status-only `published → historical` transition;
- reject a second transition or a downgrade back to `draft`.

Deleting the parent rulebook cascades to its versions, and the published/historical `DELETE`
trigger aborts the whole statement; the service also refuses such a deletion before SQL. A
draft rulebook *without* published versions can still be deleted, which removes its draft
version rows.

Tests exercise both the service checks and direct SQL attempts (including `INSERT OR REPLACE`
and `UPDATE OR REPLACE`); a rejected mutation leaves the database unchanged. Artifacts are
append-only: deleting a draft rulebook removes its draft version rows but does not reclaim
artifact bytes, because there is no safe way to delete content-addressed bytes in this slice.
Garbage collection is not implemented; retention is an operator concern until a slice adds it
explicitly. The Phase 6 audit records this as an accepted retention decision: published and
historical bytes are retained indefinitely for reproducibility, unreferenced draft artifacts
are not reclaimed, and any future collector may delete only artifacts referenced by no
version row after an explicit window
([`docs/security-threat-model.md`](security-threat-model.md) §4.2, finding F4).

### 6.5 Publication export

`src/publication/export.ts` (issue #42) turns a published or historical version into a stable
export: the exact stored bytes plus a manifest. The manifest is assembled only from frozen
data — the version row, its provenance and the snapshot document — so it never reads the
rulebook's mutable working copy. Consequently:

- exporting the same published version always returns the same bytes and the same manifest,
  including after the rulebook is renamed, edited, given a new draft version or superseded;
- supersession changes only `status` (`published` → `historical`), never the digest, byte
  length, publication time, provenance or exported bytes;
- the builder recomputes the SHA-256 digest over the exact bytes before producing a manifest.
  A mismatch is a server fault; corrupt bytes are never exported as verified.

The manifest's `signature.status` is always `"unsupported"` with a fixed reason. FR-008 asks
for signing only where the standard defines it; the pinned OWF package signs a bare OWF
`SchemaMeta` compact JWS only, while the exported artifact is AttestBook's internal snapshot.
Using `signSchemaMeta` for it would invent proprietary signing semantics, so the registry does
not. Integrity is the content digest, and consumers verify it themselves. The full HTTP
contract is in [`docs/api.md`](api.md) §3.4.

### 6.6 Provider-owned credential schema documents

Issue #97 adds a narrow store for documents that AttestBook itself holds, so a later provider
API can return a stable hosted URI/SRI pair and later validation can apply the exact stored
bytes. It is deliberately not a second general-purpose blob store:

- the exact bytes live once in `artifacts`, keyed by their lowercase hex SHA-256 digest, so
  identical content registered by several providers is stored once and behaves exactly like
  every other content-addressed artifact;
- `credential_schema_documents` adds only the provider-owned association: a stable opaque
  document id, the owning provider, the digest, the profile kind, the canonical media type,
  creation provenance and the creation time. Two providers may associate the same digest; each
  keeps its own id and provenance;
- `json_schema_2020_12` is stored as `application/schema+json` and
  `sd_jwt_vc_type_metadata` as `application/json`. The kind fixes the media type, and a trigger
  requires the referenced artifact to carry the same media type, so a digest cannot be served
  under a contradictory profile;
- registration computes the digest from its own copy of the exact bytes. An optional
  `expectedDigest` must match, and an existing artifact that does not hash to its key (a
  corrupted or colliding store) aborts registration before any association is written. The
  same provider/content registration is idempotent and returns the original document
  unchanged, including its original provenance;
- bytes are bounded (256 KiB), must decode as strict UTF-8, must parse as JSON, must not
  repeat a member name in any object (so two parsers cannot read different schemas from the
  same bytes) and are bounded in nesting depth (64) and parsed node count. JSON Schema must be
  a 2020-12 document and must not contain a keyword the validation engine cannot evaluate
  safely
  (`$ref`/`$dynamicRef`, `pattern`, `format`, `uniqueItems` and the other unsupported keywords
  plus unknown keywords). Its compile and evaluation step runs in the #32 schema sandbox under
  that sandbox's time, RSS, output and concurrency limits, so a hostile schema cannot block the
  server process. SD-JWT VC Type Metadata must satisfy the pinned `@sd-jwt/sd-jwt-vc`
  `TypeMetadataFormatSchema` and have a non-empty `vct`; that check is a bounded in-process
  parse. The store never executes a document in the server process and never fetches a remote
  reference;
- `Registry.registerCredentialSchemaDocument` requires the verified actor and records a
  `schema_document.create` audit row. `getCredentialSchemaDocument`,
  `getCredentialSchemaDocumentContent`, `listCredentialSchemaDocuments` and
  `verifyCredentialSchemaDocumentDigest` are the read seam used by the public HTTP
  endpoints (#98); they return the exact bytes, media type, digest, owner and provenance. There is no update or
  delete operation, and the database rejects both;
- an existing external schema reference (`uri` + optional SRI) and every rulebook version
  artifact are untouched. A stored schema document is not linked by a foreign key: the
  registration slice (#99) returns its hosted URI/SRI pair, and callers use those as ordinary
  `schemaReferences[].uri`/`integrity` values. No proprietary field enters a TS11 `SchemaMeta`
  or a version snapshot, and the exact-bytes store stays independent of rulebook content.

The compile shares the existing sandbox's concurrency budget; when the sandbox is busy or
unavailable, registration fails closed as a server fault instead of compiling in-process.
Issue #99 adds a per-provider bound of 100 document associations, enforced before compilation
and again inside the write transaction. Replaying an existing provider/content registration
remains idempotent at the limit, so the bound never locks a provider out of its own documents;
a new document over the bound answers `409 conflict`.

Issue #98 adds the public HTTPS URL surface on top of this store, #99 adds authenticated
registration, and #101 adds validation-time resolution: credential validation recognises the
exact canonical URL, reads the stored bytes from this store (never over HTTP), re-verifies the
recorded digest and the pinned SRI, and applies the document in the schema sandbox. The editor
controls, fixture generation and detail UI remain the follow-up issues #100, #102 and #103.
See §6.7 and [`docs/validation.md`](validation.md) §3.

### 6.7 Public hosted-schema URLs

Issue #98 exposes the stored bytes without authentication at a permanent canonical URL:

```text
${PUBLIC_BASE_URL}/api/v1/schema-documents/{documentId}/content
```

- `GET /api/v1/schema-documents` and `GET /api/v1/schema-documents/{documentId}` return the
  public projection (id, kind, media type, SHA-256 digest, W3C SRI pin, creation time and
  canonical URL) and never the provider association, provenance or any token. They answer
  `503 public_base_url_unavailable` when the deployment has no public origin, because they
  cannot issue a permanent URL; the content route keeps working.
- `GET /api/v1/schema-documents/{documentId}/content` returns the exact stored bytes, never
  re-serialized, under the canonical `application/schema+json` or `application/json` media
  type. `Content-Digest` (RFC 9530), `ETag` and the `integrity` metadata field carry the
  SHA-256, `Cache-Control: public, max-age=31536000, immutable` permits permanent caching and
  a matching `If-None-Match` answers `304`. Unknown identifiers answer `404`; the bounded
  identifier rules reject oversized ids with `400`; no mutation method exists.
- The origin comes only from `PUBLIC_BASE_URL` (`src/public-urls.ts`): an absolute HTTPS
  origin without credentials, path, query or fragment, with plain HTTP accepted only for
  loopback hosts. Invalid values fail startup. Request `Host`, `Forwarded`,
  `X-Forwarded-Host` and `X-Forwarded-Proto` headers are never used, so a caller cannot mint
  an attacker-controlled URL for a published rulebook or snapshot.
- Existing external `schemaReferences[].uri` values are unchanged and remain external
  references; storing a document does not rewrite them and does not link it into a version
  snapshot. Issue #99 adds `POST /api/v1/schema-documents?kind=...`, which registers the raw
  JSON body under the authenticated provider and returns the same public projection: the
  canonical hosted URL, the `sha256-<base64>` SRI pin, the hex digest and the media type.
  Registration is idempotent per provider/content (`201` on a new association, `200` on a
  replay), is refused before any write when no `PUBLIC_BASE_URL` is configured, and has no
  replace or delete route. Callers write `url` and `integrity` into an ordinary
  `schemaReferences` entry; the draft API and the version snapshot carry exactly
  `formatIdentifier`, `uri` and `integrity`, so a stored-URI reference is indistinguishable
  from an external one in the persisted rulebook. See [`docs/api.md`](api.md) §3.13.
- Issue #103 adds a **read-time** hosted association to the public reference projections
  (`GET .../schema-references`, `.../attestations`, `.../draft` and
  `.../versions/{version}/schema-references`). A reference whose exact URI equals a stored
  document's canonical content URL carries `hostedSchema` with the public id, kind, media
  type, SHA-256 digest, SRI pin, URL and creation time; every other reference carries
  `hostedSchema: null`. The lookup reuses the strict canonical-URL parser, so a look-alike
  host, extra path, query or fragment stays external. The member is derived on read, is
  never persisted or frozen into a snapshot, and exposes no provider ownership, provenance
  or token. The exact-version read parses the frozen artifact without rewriting its bytes
  and reports the version label and content digest with the grouped references. See
  [`docs/api.md`](api.md) §3.14 and [`docs/schema-authoring.md`](schema-authoring.md).

### 6.8 Publication event feed

Issue #116 adds a durable, append-only `publication_events` table (migration
`0007_publication_events`). A successful **new** `publishRulebookVersion` appends exactly one
`rulebook.published` event inside the same transaction as the status change: stable event
id, the versioned product shape (`attestbook.rulebook-publication-event@1`), rulebook id,
version row id, the exact frozen version label, the existing artifact digest and the
version's `published_at`. Because the insert is part of that transaction, a failure rolls the
publication back and leaves no event; draft creation, draft refresh, a stale or otherwise
failed publication and a replay of the same already-published version append nothing.

Immutability and integrity are enforced in SQL, not only by the service: events reject every
`UPDATE` and `DELETE`; reject an insert that reuses an event id or a `(rulebook_id, version)`
pair, so `INSERT OR REPLACE` cannot delete an emitted event through conflict resolution; and
reject an event whose rulebook, version row, label, digest or timestamp does not exactly
match a version already in `published` or `historical` state.

The feed is read in ascending internal `sequence` order. `listRulebookPublicationEvents`
exposes an opaque cursor over that position and a bounded page size (default 50, maximum
100); a cursor is a feed position, not a credential, so a publication appended between two
requests appears after the issued cursor and never shifts or duplicates earlier events.
Supersession only changes the pinned version's status to `historical`; it never deletes or
reorders events, so history survives new drafts and a SQLite reopen.

The public API (`GET /api/v1/rulebooks/{rulebookId}/events`) is unauthenticated and returns
only the stable event id, `format`, `type: "rulebook.published"`, `rulebookId`, exact
`version`, `contentDigest` and `publishedAt`. Provider identity, publication authority,
tokens, working-copy content, credentials, version provenance and audit metadata are never
in the projection. The full HTTP contract is in [`docs/api.md`](api.md) §3.4.1.

The migration deliberately does not backfill events for versions published before this
feature existed: an event records that this build observed a publication, so a fabricated
historical event would claim provenance the system never emitted. Only publications
performed by a build that includes #116 append events.

### 6.9 Publication webhook delivery

Issues #119 and #120 map a committed `rulebook.published` event to signed subscriber
notifications. The publication route resolves the event back through
`getPublicationEvent(rulebookId, version)` and writes the durable outbox rows only after
`publishRulebookVersion` returns, so no network request runs inside the publication transaction
and a subscriber failure cannot roll a publication back or delay the publish response. One
outbox row is keyed by `(event_id, subscription_id)` for each active, verified subscription of
that rulebook that was registered under the current deployment key and existed no later than
the publication instant; the unique key makes a replay or a reconciliation scan idempotent.

The outbox is bounded (10,000 pending jobs by default) and the in-process dispatcher leases due
jobs, invokes the one-attempt signed deliverer, and records success or a typed failure. A
transient failure is retried with bounded exponential backoff and jitter; attempts and age are
capped and the job ends `delivered` or `failed`. A crash is recovered from the durable row: an
expired lease is reclaimed and a cursor over the immutable event feed catches an event whose
enqueue did not commit. The body is the stored event projection (the same id, type, rulebook,
exact frozen version label, artifact digest and publication timestamp the public feed serves)
and the signature is HMAC-SHA-256 over the exact body plus timestamp and event id. The
per-subscription verification secret is derived from the deployment key, so it is not part of
registry state. Delivery is at-least-once, so a subscriber deduplicates by event id; a job for a
revoked or stale-key subscription is not attempted. The notification never carries the
rulebook's working copy or any provider-internal data. See [`docs/api.md`](api.md) §3.15.2 and
§3.15.3.

### 6.10 Trust authorities in drafts and versions

Issue #163 adds an ordered `trustedAuthorities` collection to every attestation type of the
draft working copy and to the same attestation type in each frozen snapshot. An authority is
product-authored reference data, not a trust decision: AttestBook stores and renders the
declaration and never fetches the URL, downloads the list or evaluates the AKI.

The authoring contract accepts zero or more entries per attestation type:

| `frameworkType` | `value` | `isLOTE` |
| --- | --- | --- |
| `etsi_tl` | Absolute `http(s)` Trusted List URI, stored verbatim | Required boolean: `true` for ETSI TS 119 602 LoTE, `false` for ETSI TS 119 612 TL |
| `aki` | Base64url X.509 Authority Key Identifier | Forbidden |
| `openid_federation` | Absolute `https` Entity Identifier with a host and no query or fragment, stored verbatim | Forbidden |

Validation is server-side and bounded (32 entries per attestation type, 2,048 characters per
value). Trusted List URIs and Entity Identifiers are validated but stored exactly as authored:
adding a trailing slash, lowering the host or percent-encoding a character would change the
reference. Validation runs on the stored string itself (RFC 3986 syntax with a non-empty
host); an Entity Identifier must also have no userinfo and no query or fragment component,
including an empty one. Every failure names the entry, for example
`attestations[0].trustedAuthorities[1].value must be a base64url X.509 Authority Key
Identifier`. A repeated framework/value declaration is refused. An omitted array is an empty
collection for a create or a newly matched attestation; on `replaceDraftContent` an
attestation matched by name whose input omits the member keeps its stored authorities, so a
legacy client that does not know the member cannot erase them. An explicit array replaces the
set and `[]` clears it. Renaming the attestation creates a new row, so an omitted member
starts empty.

Freezing a version writes the declarations into that attestation type's snapshot in authored
order with fixed member order. The member is omitted when the set is empty, which makes a new
authority-free snapshot byte-identical to the pre-#163 shape and leaves every existing digest
and export unchanged. Published and historical artifacts are never rewritten. A snapshot that
predates the member is read as an empty collection by `parseRulebookVersionDocument`; the
product snapshot and the TS11 `SchemaMeta` projection remain distinct representations. The
editor projects the authored declarations into `trustedAuthorities` for TS11 vocabulary and
sub-qualifier validation, but it does not produce or sign a standards catalogue response.

Issue #164 adds the authoring client and the frozen display over the same stored contract. The
draft editor's per-attestation **Trust authorities** section adds, edits and removes
declarations through the ordinary save path, offering the three framework models and the
explicit list kind; switching models rebuilds the payload so `isLOTE` is sent only for
`etsi_tl`. Local form checks mirror the registry's URI, base64url and duplicate rules for
immediate feedback, and the live report's findings under
`attestations.<n>.trustedAuthorities...` render beside the affected row. The public
`GET .../versions/{version}/schema-references` projection carries each frozen attestation
group's `trustedAuthorities`, and the detail page's **Inspect references** panel renders them
read-only, grouped by attestation type and labelled with the list kind or model. The display
is explicitly a declaration: no value is fetched, no list is approved and no issuer trust is
evaluated.

Tests: `src/registry/trust-authorities.test.ts`, `src/api/trust-authorities.test.ts`,
`src/api/version-schema-references.test.ts`, `src/editor/draft.test.ts`,
`src/lifecycle/version-diff.test.ts`, `src/standards/ts11-codec.test.ts`,
`ui/src/trust-authority.test.ts`, `ui/src/RulebookDraftEditorPage.test.tsx`,
`ui/src/RulebookDetailPage.test.tsx`, and the migration test in
`src/db/migrations.test.ts`.

### 6.10 Published TS11 SchemaMeta projection

Issue #168 adds `src/catalog/projection.ts`, the read model behind the public TS11
attestation-schema catalogue. It produces one complete EC TS11 v1.0.1 `SchemaMeta` entry for
each eligible attestation type in each **currently published** rulebook version. The public
HTTP list/detail routes from #170 consume this projection and expose the signed
`application/jwt` responses documented in [`docs/api.md`](api.md) §3.18.

**Publication eligibility.** The projection reads only `rulebook_versions` rows in `published`
state. A superseded (`historical`) version is not eligible, and neither is a draft, a draft
working copy, or a rulebook whose newest publication is still superseded. A rulebook with a
published version and a newer working draft therefore keeps serving its published snapshot;
the draft's attestation types never enter the catalogue. A snapshot authored against a profile
other than `ts11@1.0.1` is reported and omitted rather than projected against the wrong
baseline. Each eligible entry is built with the same TS11 codec used by authoring validation
(`serializeTs11SchemaMeta`), so an incomplete attestation (missing formats, schema URIs,
invalid authority, invalid ID) is left out and reported instead of being advertised.

**Identity.** Every published attestation type has one stable, server-assigned schema UUID:
the attestation type's registry `id`. New version snapshots freeze it as
`attestations[].schemaId`, so a later rename, field edit, working draft, publication of the
same type or process restart cannot change the public `SchemaMeta.id`. Different attestation
types have different registry UUIDs, and no name, array position or placeholder is used as
public identity. The draft read exposes the same value as `attestations[].id`; a client that
round-trips it preserves the identity across a rename in a full draft replacement. A snapshot
published before #168 has no frozen identity. `migrations/0013_legacy_schema_identities.sql`
adds an append-only mapping from `(rulebook_version_id, attestation_name)` to a schema UUID.
`Registry.backfillLegacySchemaIdentities()` runs at server start and maps a legacy type only
when exactly one attestation type with the same name still exists in the rulebook's working
copy. A renamed, removed or otherwise ambiguous legacy type stays unmapped and is left out
with a diagnostic; it is never given a guessed UUID. The public catalogue reads the durable
mapping only and never the mutable working copy.

**Upgrade note.** A draft version frozen before this change has no `schemaId` in its stored
snapshot bytes. Because a new snapshot always freezes the identity, such a draft no longer
matches the current working-copy bytes and publishing it fails the existing stale-snapshot
check until the provider refreshes it. `Refresh` re-freezes the same version label with the
identity; published and historical artifacts are never rewritten.

**Rulebook link.** `SchemaMeta.rulebookURI` is the frozen snapshot's `sourceUrl` when that is
a valid absolute `http(s)` URI. Otherwise it is AttestBook's own human-readable rulebook view
for that exact frozen version, composed from `PUBLIC_BASE_URL` as
`/rulebooks/{rulebookId}?version={version}`. The origin never comes from a request header.
When neither a source URL nor a configured public origin exists, no usable URI can be
advertised, so the entry is omitted with a diagnostic. The hosted view URL identifies the
version but is not a content integrity pin.

**Schema metadata versus schema documents.** A catalogue entry describes an attestation type:
its version, rulebook, trust declarations, assurance level, binding type and format-specific
schema references. It is not the credential schema bytes. A `schemaURIs[].uri` is carried
exactly as frozen, including its W3C SRI `#integrity=` pin; a hosted AttestBook document keeps
its existing canonical `/api/v1/schema-documents/{id}/content` URL and the bytes stay at that
permanent location. Rulebook-level schema references are product data outside the TS11
`SchemaMeta` shape and are not projected. The catalogue performs no network request for a
rulebook, schema URI or trust authority.

**Diagnostics.** `SchemaCatalogProjection.list()` returns the entries plus bounded
`issues` (stable code, rulebook, version, attestation name, optional path). The existing
publication-readiness surface adds a `schema_meta_projection` check that projects the
candidate snapshot and warns with the concrete reasons when an attestation would be omitted;
it never blocks publication on a catalogue-only limitation. The public HTTP projection can
therefore stay incomplete-by-exclusion rather than advertising a placeholder.

Tests: `src/catalog/projection.test.ts` (multi-attestation rulebooks, hosted and external
references with integrity, all trust-authority models, draft exclusion, version rollover,
restart stability, legacy mapping and ambiguity, missing public origin, unsupported profile,
detail lookup and incomplete entries), `src/registry/versions.test.ts` (frozen `schemaId`),
`src/registry/draft-content.test.ts` (rename identity round-trip) and
`src/lifecycle/readiness.test.ts` (projection diagnostic).

## 7. Validation and failure model

Inputs are validated and bounded before SQL: non-empty trimmed text, maximum lengths, JSON
objects only (with a serialized-size limit), `http(s)` URLs without embedded credentials,
bounded unique string arrays and W3C SRI-shaped `integrity` values. Trust authorities are
bounded per attestation type, use the TS11 framework vocabulary and an explicit `isLOTE`
choice for `etsi_tl`, accept base64url only for `aki`, and reject duplicates. URLs are stored
in their parsed normal form (lowercase scheme/host, `parsed.href`), so a valid uppercase
scheme cannot trip the database's case-sensitive URL check; the length limit is re-checked after
percent-encoding expansion. Stored JSON metadata is a detached serialized copy, so a caller
cannot mutate what was persisted afterwards. These are product safety limits, not a claim of
TS11 conformance; the standards adapter remains the wire-profile validator, and SRI
**verification** belongs to #30.

Failures are typed `RegistryError`s with a stable code so the HTTP layer can map them without
parsing messages:

| Code | Meaning |
| --- | --- |
| `invalid_input` | malformed, missing, oversized or unsafe value |
| `unauthorized` | missing, unknown or revoked bearer token, or a missing/expired/revoked session |
| `forbidden` | authenticated provider does not own the resource |
| `not_found` | resource does not exist (or is not part of the named rulebook) |
| `conflict` | duplicate attestation name, schema format, version label, import identity or schema document content; a digest registered under a different profile/media type; stale draft snapshot at publication; provider still owns rulebooks or schema documents |
| `immutable` | mutation of a published or historical rulebook/version, or of a stored artifact, schema document or schema document association |

Messages never include token values, hashes or raw payloads.

## 8. Verification

The implementation is covered by real temporary SQLite files (not in-memory fakes):

- `src/registry/trust-authorities.test.ts` — all three authority models and both list flags,
  per-attestation isolation, invalid values and forbidden flags with entry paths,
  cross-provider denial, restart persistence, draft omission semantics, version inheritance
  and frozen-byte immutability.
- `src/api/trust-authorities.test.ts` — the HTTP draft read/write contract, validation paths,
  frozen-version content, exact legacy snapshot reads/exports and version comparison.
- `src/db/migrations.test.ts` — migration from an empty
  database, idempotent re-run, checksum and unknown-version rejection, WAL/foreign-key
  enforcement, orphan/duplicate/malformed-row rejection, schema-level rejection of artifact
  updates/deletes and published/historical version mutations, and applying the schema document
  migration to a populated pre-feature database.
- `src/registry/schema-documents.test.ts` — exact UTF-8 bytes, media type, SHA-256 digest and
  provenance; JSON Schema 2020-12 and SD-JWT VC Type Metadata profiles; idempotent duplicate
  registration and a concurrent-registration race; content deduplication with separate provider
  ownership; rejection of a conflicting profile/media type, malformed, non-UTF-8, duplicate-member,
  oversized or deeply nested JSON, unsupported keywords/dialects, a mismatched expected digest and
  a colliding/corrupt store; digest verification; sandbox compilation time limits, server
  responsiveness and a fail-closed unavailable sandbox; direct-SQL immutability and
  `INSERT OR REPLACE` rejection; provider-deletion restriction; and persistence across a
  database reopen.
- `src/registry/registry.test.ts` — provisioning and
  hashed-token storage, issue/revoke, rulebook and attestation/schema CRUD, persistence across
  a database reopen, cascades, audit entries, invalid writes, duplicate conflicts, immutable
  published/historical state and invalid identifiers.
- `src/registry/versions.test.ts` — deterministic snapshot bytes and digest, provenance,
  version-specific retrieval by label and by digest, digest verification, artifact dedupe,
  draft refresh, stale-publication refusal, publication/supersession, persistence across a
  reopen, unauthorized and cross-provider version mutations, and direct-SQL attempts to
  overwrite published versions or artifacts.
- `src/registry/authorization.test.ts` — public reads
  without a token, cross-provider mutation denial for every resource, token scoping and
  unauthorized writes that leave the database unchanged.
- `src/registry/create-rulebook-refs.test.ts` — transactional creation of attestation schema
  references, duplicate-format and per-attestation fan-out rejection, and rollback when a
  reference is invalid.
- `src/registry/import-identity.test.ts` — import key persistence and lookup, per-provider
  uniqueness enforced by the service and by the database index, cross-provider isolation,
  invalid-key rejection, write-free input normalization, update preservation and exclusion of
  the identity from a version snapshot.
- `src/import/` — the bounded URL/JSON import preview and authenticated draft import,
  including idempotent re-import and conflict detection; see [`docs/import.md`](import.md).
- `src/publication/export.test.ts` — frozen manifest fields, deterministic output, the
  absence of a fabricated signature, digest-mismatch and draft-version refusal, and safe
  attachment filenames for untrusted rulebook names.
- `src/api/publication.test.ts` — authorized publication and its audit row, exact exported
  bytes with `Content-Digest`/`ETag`/`Content-Disposition`, identical repeated exports and
  manifests, manifest stability across later draft edits, draft `409 conflict`, historical
  export after supersession and public/missing-resource behaviour.

Run the suite with `bun run check` (format, lint, strict typecheck and tests). The tests cover
the #28/#29/#30/#31/#41/#42/#97 acceptance criteria; HTTP contract coverage is added by #34 in
`src/api/routes.test.ts` and the generated-OpenAPI tests. The suite does **not** claim
URL/JSON import security beyond the #30 controls, automatic source updates, scheduled
synchronization or credential validation (#32), and it does not claim a publication signature.
The hosted-schema public read surface is covered by `src/api/schema-documents.test.ts`,
`src/public-urls.test.ts` and `src/config.test.ts`; a provider registration API is still
issue #99.

## 9. Related work

- [`docs/implementation-plan.md`](implementation-plan.md) §5 — persistence decision, schema
  plan and storage rules; D-6 for the digest model.
- [`docs/architecture.md`](architecture.md) §9 — reproducibility, content digest and immutable
  publication.
- [`docs/traceability.md`](traceability.md) Matrix B — FR-001/FR-002/FR-003 test mapping.
- [`docs/standards-adapter.md`](standards-adapter.md) — canonical model, wire codecs and the
  product-metadata boundary used by future version storage.
- [`docs/api.md`](api.md) — the versioned REST contract that exposes this registry.
- Issues [#30](https://github.com/ForkbombEu/credimi-attestbook/issues/30) (initial import,
  documented in [`docs/import.md`](import.md)),
  [#31](https://github.com/ForkbombEu/credimi-attestbook/issues/31) (idempotent re-import and
  conflict detection, documented in [`docs/import.md`](import.md) §5),
  [#32](https://github.com/ForkbombEu/credimi-attestbook/issues/32) (validation against a
  pinned version), [#34](https://github.com/ForkbombEu/credimi-attestbook/issues/34) (REST
  API), [#35](https://github.com/ForkbombEu/credimi-attestbook/issues/35) (secure write APIs,
  documented in [`docs/security.md`](security.md)) and
  [#37](https://github.com/ForkbombEu/credimi-attestbook/issues/37) (version-history UI)
  for the next slices. Hosted schema work is implemented in
  [#97](https://github.com/ForkbombEu/credimi-attestbook/issues/97) (storage),
  [#98](https://github.com/ForkbombEu/credimi-attestbook/issues/98) (public URLs),
  [#99](https://github.com/ForkbombEu/credimi-attestbook/issues/99) (registration API) and
  [#101](https://github.com/ForkbombEu/credimi-attestbook/issues/101) (validation resolution),
  with the editor
  [#100](https://github.com/ForkbombEu/credimi-attestbook/issues/100), fixtures
  [#102](https://github.com/ForkbombEu/credimi-attestbook/issues/102) and detail UI
  [#103](https://github.com/ForkbombEu/credimi-attestbook/issues/103) still follow-ups.
