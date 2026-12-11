# AttestBook

AttestBook is a standalone, API-first platform for managing, validating and testing
Attestation Rulebooks in the European Digital Identity Wallet ecosystem. This repository
currently contains the Phase 0 research and architecture documents, the Phase 1 application
scaffold, the persistent provider/rulebook registry slice, the bounded URL/JSON rulebook
import slice, SD-JWT VC structural validation with dimension-aware evidence, the
versioned REST/OpenAPI contract over those services and the standalone UI: a searchable
rulebook catalog, rulebook detail/version history, a credential validation playground, a
rulebook draft editor (UI-001/UI-002/UI-005 and the working-copy slice of UI-003), a
mock-backed capture explorer with pinned-rulebook correlation (UI-006, FR-019), a
read-only headless-wallet comparison evidence report (FR-021) and reproducible
continuous-conformance results with stable result references (FR-022).

It is independent of Credimi's runtime: it does not require Temporal, StepCI, PocketBase, a
particular wallet, issuer or verifier, or any mandatory external service. See
[`docs/specification.md`](docs/specification.md) for the authoritative requirements,
[`docs/implementation-plan.md`](docs/implementation-plan.md) for the Phase 1 plan and
[`docs/acceptance-phase1.md`](docs/acceptance-phase1.md) for the Phase 1 acceptance report
and its outstanding limitations.

## Prerequisites

- [Bun](https://bun.sh/) **1.3.1** (runtime, package manager and test runner)
- Node.js **22** only for the dependency-free documentation check and the vendored OWF audit
  probe
- Docker with Compose (optional, for the container smoke test)

The tested baseline is Bun 1.3.1 on Linux x64. Other runtimes and architectures are not
claimed.

## Clean setup

```bash
git clone https://github.com/ForkbombEu/credimi-attestbook.git
cd credimi-attestbook
bun install --frozen-lockfile
bun run build
bun run dev
```

`bun run dev` rebuilds on change and listens on `http://localhost:3000`, serving the built
UI at `/`, `/rulebooks/<id>`, `/rulebooks/new`, `/rulebooks/<id>/edit`, `/playground`,
`/captures`, the product guide at `/guide` and `/guide/<slug>`, and the interactive API
reference at `/docs`, with the versioned API under `/api/v1`. Run
`bun run build:ui` after UI changes, or use `bun run dev:ui` for Vite hot reload on port 5173
with `/api` proxied to the Bun server. The health check is:

```bash
curl --fail http://localhost:3000/health
# {"status":"ok","service":"attestbook","version":"0.1.0"}
```

## Checks

```bash
bun run check         # formatting, lint, server + UI typecheck, unit and component tests
bun run format:check  # Prettier only
bun run lint          # ESLint only
bun run typecheck     # server tsc --noEmit only
bun run typecheck:ui  # UI, Vitest and Playwright config typecheck only
bun run test          # Bun server test runner only
bun run test:ui       # Vitest UI unit, component and axe-core tests
bun run test:e2e      # Playwright catalog, detail, playground, capture and API-reference tests
bun run acceptance    # Phase 1 end-to-end workflow; writes dimension-aware evidence
bun run openapi:check # generated OpenAPI 3.1 document validation
bun run docs:check    # documentation consistency, plain Node
```

`bun run check` is the same sequence the `quality` and `test` CI jobs run. Tests include:

- `src/app.test.ts` — health endpoint and JSON error envelope;
- `src/config.test.ts` — runtime configuration validation;
- `src/dependencies.test.ts` — no Credimi/Temporal/StepCI/PocketBase runtime dependency;
- `src/owf.test.ts` — the real pinned `@owf/eudi-attestation-schema` package builds and
  structurally validates a `SchemaMeta` document;
- `src/standards/` — canonical model, TS11 v1.0.1 and OWF 0.5.4 codecs, strict JOSE policy
  and SRI reference resolution, all exercised against the real package; see
  [`docs/standards-adapter.md`](docs/standards-adapter.md);
- `src/db/migrations.test.ts` — ordered SQL migrations apply from an empty database,
  checksums reject edited/unknown migrations and the schema enforces foreign keys,
  uniqueness and JSON-column constraints;
- `src/registry/` — provider provisioning, hashed bearer tokens, rulebook/attestation/schema
  reference CRUD, draft/published/historical versions with content-addressed snapshots,
  digests, persistence across a database reopen, cross-provider authorization denial and
  immutable published/historical state; see [`docs/registry.md`](docs/registry.md);
- `src/import/` — bounded `https`/JSON rulebook import with SSRF prevention, address
  pinning, redirect, time, size and JSON limits, catalog preview, conformance and compatibility
  reporting, provenance, and authenticated draft import; see [`docs/import.md`](docs/import.md);
- `src/validation/` — real SD-JWT VC parsing with `@sd-jwt/core`, Type Metadata and JSON
  Schema 2020-12 attribute checks, pinned-version/digest evidence, dimension statuses and a
  timeout/memory-bounded schema-evaluation sandbox; see
  [`docs/validation.md`](docs/validation.md);
- `src/fixtures/` — rulebook-driven issuer fixtures: deterministic unsigned claim payloads
  synthesized from integrity-verified JSON Schema 2020-12 references of a pinned version,
  effective attribute definitions, JSON-Pointer overrides and labelled negative cases each
  verified to fail the supplied documents; see [`docs/fixtures.md`](fixtures.md);
- `src/verifier/` — typed verifier constraints from integrity-verified JSON Schema
  references of a pinned version, with supported verifier-policy interfaces and an explicitly
  partial OpenID4VP DCQL mapping that reports every unexpressible constraint; see
  [`docs/verifier.md`](verifier.md);
- `src/capture/` — the versioned capture artifact envelope: bounded untrusted-input
  validation, secure external references, SHA-256 integrity, preserved provenance and
  correlation, segregated raw evidence and path-preserving redaction, typed push/pull
  adapter contracts, a deterministic offline mock source (only transport: `mock`) and the
  mock-backed explorer read model that correlates a captured issued credential with a pinned
  rulebook version; see [`docs/capture.md`](capture.md) §9;
- `src/integration/credimi/` — the standalone Credimi adapter: rulebook selection,
  exact-version pinning, version-pinned validation evidence, capture correlation,
  headless-wallet comparison and reproducible conformance runs over the public `/api/v1`
  API, with typed error codes, bounded timeouts/retries and real-server round-trip tests; see
  [`docs/credimi-integration.md`](credimi-integration.md);
- `src/comparison/` — the read-only headless-wallet comparison evidence: a versioned
  `attestbook.headless-wallet-comparison@1` report that links a correlated capture to its
  exact pinned rulebook version/digest, separates the AttestBook schema results from a
  caller-supplied external wallet observation and lists every unsupported dimension
  explicitly; see [`docs/headless-wallet-comparison.md`](headless-wallet-comparison.md);
- `src/conformance/` — reproducible continuous-conformance results: a deterministic
  `attestbook.conformance-result@1` with a canonical-JSON `inputDigest`, a content-addressed
  `resultReference`, stable failure classes and explicit version references, exposed by
  `POST /api/v1/conformance/runs` without scheduling or persisting a run; see
  [`docs/conformance.md`](docs/conformance.md);
- `src/api/` — the versioned REST/OpenAPI contract: generated-document validation against
  the official OpenAPI 3.1 schema, an exact comparison of documented operations with the
  routes Hono registered, success/error contract tests for every exposed resource, and
  HTTP-level write-authentication/provider-ownership tests; see [`docs/api.md`](docs/api.md)
  and [`docs/security.md`](docs/security.md);
- `src/app.validation.test.ts` — the typed `POST /api/v1/credentials/validate` contract,
  400/404/413/503 cases and non-disclosure of credential material;
- `src/sqlite-smoke.test.ts` — Bun's built-in SQLite supports WAL and foreign keys, closing
  the Phase 0 verification gate for the persistence decision (D-7);
- `ui/src/` — catalog, detail, playground and capture-explorer data logic, API client and
  React component tests, including loading, error, empty, search/filter and axe-core
  accessibility states;
- `ui/e2e/` — Playwright browser tests against the real registry and API with seeded data,
  a full axe-core scan and a narrow-viewport layout check. See [`docs/ui.md`](docs/ui.md);
- `src/acceptance/` — the Phase 1 end-to-end acceptance workflow: TS11 import, version
  inspection and publication, real SD-JWT VC validation, evidence export and the negative and
  non-conflation cases, run as a Bun test and by `bun run acceptance`. See
  [`docs/acceptance-phase1.md`](docs/acceptance-phase1.md).

## Registry persistence and versions

The registry services in `src/registry/` store providers, rulebooks, attestation types, schema
references, provisional write tokens and an audit trail in a SQLite database. Writes are
authenticated with provider-scoped bearer tokens whose raw value is never stored, and every
mutation enforces provider ownership. Migrations live in `migrations/` and are applied by the
runner in `src/db/migrations.ts`; editing an already-applied migration is rejected by its
checksum.

A rulebook's draft working copy (metadata, attestation types and schema references) can be
read and replaced as one document through `GET`/`PUT /api/v1/rulebooks/{id}/draft`; the
editor also validates an unsaved document through `POST /api/v1/rulebooks/validate-draft`.
Only a draft working copy can change, and a full replacement never mutates a frozen or
published version snapshot. A rulebook's content can be frozen as a draft version, then
published. Each version stores the
SHA-256 digest of its exact snapshot bytes in a content-addressed artifact, and published and
historical versions are immutable in the service and in SQLite triggers. Versions can be
retrieved by `(rulebookId, version)` or by content digest. Re-import conflict handling is
implemented by the import pipeline; the version-history UI comes in a later issue.

The server opens the registry database and applies migrations at startup, so credential
validation can read rulebooks from the same process. The versioned REST API exposes the
implemented registry, import and validation resources; its authentication, provider
ownership and secret-handling model is documented in
[`docs/security.md`](docs/security.md). The service contract, stable identifier rules,
standards-metadata boundary, authorization model and version lifecycle are documented in
[`docs/registry.md`](docs/registry.md).

## Versioned REST API and OpenAPI

The product API lives under `/api/v1` and is generated from a single route/schema source of
truth. It exposes public rulebook, attestation, schema-reference and version reads; the exact
version snapshot bytes with a verifiable digest; authenticated rulebook/version creation and
publication; authenticated import preview and import; authenticated issuer metadata
discovery; public issuer fixture generation; public verifier constraints with partial
OpenID4VP DCQL mappings; and credential validation. Successful responses use
a `{ "data": ... }` envelope and failures use a stable `{ "error": { "code", "message" } }`
envelope. Writes and the import preview require a provider bearer token, or the administrator browser session for the rulebook editor and capture-correlation UI.

`bun run openapi:check` validates the generated OpenAPI 3.1 document against the official
OpenAPI 3.1 schema, and the contract tests compare the documented operations with the routes
Hono actually registered. The `openapi` CI job runs that check on every pull request.
The same generated document is served publicly and without authentication at
`GET /openapi.json`, so clients and documentation tools can discover the implemented product
API without checking out the repository; it is unversioned and describes the `/api/v1`
product API, including the TS11 catalogue verification-key endpoint and the signed catalogue
list/detail reads.
`GET /docs` serves a public, login-free Scalar reference built from that same-origin document,
with Scalar and its assets bundled into the application build rather than loaded from a CDN.
The reference documents the product API, including the catalogue reads and their filters.
`GET /guide` serves a public, login-free product guide, and `/guide/<slug>` renders one of the
repository-owned Markdown pages under [`docs/guides/`](docs/guides/). The Markdown is bundled
into the UI build (not read from the API, a filesystem path or a remote host), supports
headings, lists, inline links and fenced code, and never injects raw HTML.
Versioning, idempotency, error mapping, resource paths and limitations are documented in
[`docs/api.md`](docs/api.md).

## Credential validation

`POST /api/v1/credentials/validate` validates a real SD-JWT VC artifact against one immutable
rulebook version and returns the pinned version/digest, per-dimension statuses, structured
violations with JSON Pointer paths and the reference `#integrity` result. The request selects
`rulebookId`, `rulebookVersion`, `attestationType` and the `credential`, and may carry the
exact schema document text for the pinned schema references:

```json
{
  "rulebookId": "<rulebook-id>",
  "rulebookVersion": "1.0",
  "attestationType": "PID",
  "credential": "<compact SD-JWT VC>",
  "schemaDocuments": [
    { "uri": "https://example.org/vct/pid", "content": "{\"vct\":\"https://example.org/vct/pid\"}" }
  ]
}
```

The structural dimensions (`credential_parsing`, `format_recognition`,
`schema_validation`, `attestation_constraints`) can pass; `cryptographic_verification` and
`issuer_trust` are returned `NOT_TESTED` and protocol/interoperability `NOT_APPLICABLE`, so a
structurally valid credential is never reported as fully valid or interoperable. A schema
reference that is a canonical AttestBook-hosted URL is resolved from the immutable local
store and its stored SHA-256 and pinned `sha256-...` SRI are verified before the document is
applied; no HTTP fetch is made, and `schemaDocuments` cannot override it. External references
still require the caller-supplied exact bytes. Unsupported
formats are recognised and reported `NOT_TESTED` rather than mocked; JSON Schema keywords that
need unbounded regex/format evaluation (`format`, `pattern`, `patternProperties`,
`uniqueItems`, the legacy `dependencies` applicator, `$ref` and its variants) are reported
`NOT_TESTED` instead of executed; ambiguous `vct`/JSON Schema documents, unpinned references
and unresolved Type Metadata `extends` are not treated as validated.
Credential contents and claim values are never logged or returned. The response is wrapped
in `{ "data": ... }` like the other product-API successes. See
[`docs/validation.md`](docs/validation.md) for the contract, statuses, limits and non-claims.

## Issuer fixtures

`POST /api/v1/issuers/fixtures` synthesizes an **unsigned** credential claim payload from the
JSON Schema 2020-12 attribute constraints referenced by one pinned rulebook version. It is
not an issuer: the response carries `kind: "attestbook.unsigned-issuer-fixture@1"`,
`signed: false`, `issued: false` and an explicit limitations list. For a **canonical
AttestBook-hosted** schema reference, the generator reads the exact bytes from the immutable
local schema store (never over HTTP) and verifies both the stored digest and the pinned sha256
SRI value, so a request needs no `schemaDocuments` entry. Any other reference is external: the
caller supplies the exact document bytes, each URI must be a schema reference of the selected
attestation type in that version and its sha256 SRI value must match before it grounds a
payload. A missing, corrupt, unpinned or mismatched hosted reference fails the request with an
explicit diagnostic; references without a supplied external document and Type Metadata
references are reported, never silently used.

Schema compilation, payload synthesis and negative-case verification run in the same
resource-bounded sandbox as credential validation, so a hostile pinned schema cannot block the
HTTP event loop. The response contains the effective attribute definitions (JSON Pointer,
required flag, types and supported constraints), the generated payload, its validation against
the applied documents, each reference's `source` (`hosted`, `caller` or `null`), the applied
JSON-Pointer overrides and deterministic, labelled negative cases.
Each negative case is verified to fail before it is returned and carries a stable
`<category>:<path>` id. The supported synthesis subset, the unsigned boundary and the
non-claims (no signing, issuance, remote schema fetching, cryptography or interoperability) are
documented in [`docs/fixtures.md`](fixtures.md).

## Verifier constraints

`POST /api/v1/verifiers/constraints` returns the **typed attribute and format constraints** of
one pinned rulebook version and the verifier-policy interfaces AttestBook can map them to. It
is not an OpenID4VP endpoint: the DCQL mapping is an explicitly partial credential-query
fragment (`complete: false`) and the result carries `nonClaims` stating that no presentation
request, proof, cryptographic verification, trust decision or protocol result is produced.

As with credential validation and issuer fixtures, the caller supplies the exact JSON Schema
document bytes; each URI must be a schema reference of the selected attestation type and its
sha256 SRI value must match before its constraints are inspected. The response reports the
per-format grounding, typed attributes (JSON Pointer, required flag, types, extracted
constraints and DCQL claim paths), every unresolved JSON Schema keyword and every unsupported
mapping with a stable code and reason. Because the pinned snapshot stores no `vct`/`doctype`
or trusted authorities, DCQL `meta` and `trusted_authorities` are reported unsupported rather
than fabricated; Presentation Exchange is reported unsupported rather than guessed. See
[`docs/verifier.md`](verifier.md) for the contract, extraction subset, bounds and non-claims.

## Capture artifact envelope

`src/capture/` validates and normalizes untrusted capture evidence before any capture
transport exists. A versioned, closed envelope (`attestbook.capture-artifact@1`) carries
correlation and provenance metadata separately from the raw artifact: an inline artifact is
returned in a segregated `sensitive` field and never appears in the metadata envelope, while
an external `artifactRef` must be a default-port `https` URL on a public host. Malformed,
ambiguous and unsupported submissions are rejected with stable codes and messages that do not
echo artifact bytes; the caller's `capturedAt` text and correlation identifiers are preserved
verbatim and normalization adds only `receivedAt`. SHA-256 integrity covers the exact raw
bytes (recomputed for inline evidence, explicitly unverified for external references), and
partial/full redaction keeps only an allow-listed set of non-personal protocol members while
replacing every other scalar with path-preserving placeholders.

`src/capture/adapters/` exposes the push and pull contracts around that envelope
(`CaptureSource`, `CapturePullAdapter`, `CapturePushAdapter`) and one implementation,
`MockCaptureSource`: deterministic synthetic fixtures for every artifact type, opaque paging
cursors, `captureId` idempotency, hashed bearer-credential authorization that fails closed,
and simulated transport faults for deterministic error tests. It contacts no network endpoint
and labels every result `transport: "mock"`. This is not a live
`capture-issuer`/`capture-verifier` integration: real connectors must wait for those
components' actual APIs.

`src/capture/explorer.ts` is the FR-019/UI-006 read model over that mock evidence. It joins
one normalized artifact with its source-declared redaction, the opaque correlation and test
execution references and, once recorded, the exact pinned rulebook version and digest plus the
structural validation findings. The explorer never returns the raw inline artifact — the API
exposes only the redacted default-policy projection — and it names external, source-redacted,
unbound and unvalidated evidence as explicit gaps instead of treating absence as a pass. The
pinned-rulebook correlation runs the real structural engine on a captured issued credential and
refuses evidence it cannot validate honestly. Storage, fetching, persistence and a live
component integration remain later issues. See [`docs/capture.md`](capture.md) §9 and
[`docs/ui.md`](ui.md).

## Credimi integration adapter

`src/integration/credimi/` is the FR-020/AC-15 client Credimi uses to consume AttestBook over
HTTP: list rulebooks, select an attestation type, pin one exact version and its snapshot
digest, request structural validation, read the dimension-aware evidence and correlate a
capture with an opaque test-execution reference. The adapter reads no AttestBook database and
has no Temporal, StepCI or PocketBase dependency; every response is parsed against the API's
own schema and every pinned response is checked against the pin, with typed failures for
contract drift, stale pins, timeouts and transient server errors. The contract, error codes,
retry/timeout bounds and non-claims are documented in
[`docs/credimi-integration.md`](credimi-integration.md).

## Headless-wallet comparison evidence

`src/comparison/` and `POST /api/v1/captures/{captureId}/compare` provide the FR-021
AttestBook-side evidence for a headless-wallet comparison. The read-only report links a
correlated capture to the exact pinned rulebook version and snapshot digest, carries the
AttestBook structural/schema evidence, and places an optional caller-supplied external wallet
observation next to it in separate schema, protocol, interoperability and trust groups. Every
dimension AttestBook does not execute or cannot establish is explicit in
`comparison.unsupported`, and an external observation never becomes an AttestBook status. No
wallet is started or observed and no Credimi execution is orchestrated. The contract, bounds
and non-claims are documented in
[`docs/headless-wallet-comparison.md`](headless-wallet-comparison.md).

## Reproducible continuous-conformance results

`src/conformance/` and `POST /api/v1/conformance/runs` provide the FR-022 result for
recurring rulebook checks driven by external orchestration. A run executes the real
structural engine against one exact pinned rulebook version and returns an
`attestbook.conformance-result@1`: a canonical-JSON `inputDigest` over the pin, credential
and supplied schema documents; a content-addressed `resultReference` over that input and the
structural evidence; stable failure classes; the exact version/digest/specification
references; and explicit non-claims. Repeating the same pinned run reproduces both digests,
while a changed credential, schema document, snapshot or evidence changes them; a run cut
short by a schema-sandbox/runtime condition reports `deterministic: false` and its
`environmentConditions` for retry. AttestBook schedules no recurrence and persists no run, so
external orchestration owns the run history.
See [`docs/conformance.md`](conformance.md) and
[`docs/credimi-integration.md`](credimi-integration.md) §3.5.

## Safe URL and JSON import

The service-level import pipeline in `src/import/` retrieves a supported TS11/OWF rulebook
or catalog JSON document from an `https` URL or accepts it as JSON bytes, validates every
entry through the real standards adapter, and returns a preview with structural diagnostics,
conformance classification, a compatibility report and provenance (final source URL,
retrieval time, exact-bytes SHA-256 digest and the source's own conformance claim).
`RulebookImporter.import` authenticates the provider, refuses a source with any incompatible
entry, and creates draft rulebooks with their attestation types and schema references.

Remote retrieval is untrusted-input code: https-only, DNS/SSRF address checks with address
pinning, redirect re-validation, request and total timeouts, response-size and JSON shape
limits, bounded catalog entries and schema-reference fan-out. Schema references are
retained but not fetched or SRI-verified in this slice, and re-import/conflict handling is
implemented. The HTTP preview route requires a provider token because a URL preview performs
a bounded outbound fetch; rate limiting remains future hardening work. See
[`docs/import.md`](docs/import.md) for the full contract, limits and limitations.

## Rulebook UI

The catalog at `/` is a standalone React client of the public API: it lists rulebook name,
description, provider, latest version and version count, publication status, supported
attestation types, source, last-updated date and compatibility status, with text search plus
provider and status filters. It has loading, error/retry, empty-catalogue and no-match states,
and is responsive and keyboard accessible. Compatibility is always shown as **Not tested**;
the catalog does not infer validation, trust or interoperability results. The implementation,
data flow, accessibility checks, pinned UI stack and limitations are documented in
[`docs/ui.md`](docs/ui.md).

The credential playground at `/playground` calls the real structural validation API for a
selected rulebook version and attestation type. A credential can be pasted or read from a
local file; the result shows the overall status, every FR-010 dimension with its
applicability, execution, evidence and findings, the individual violations, the explicit
limitations, and exports the typed JSON result. Untested and not-applicable dimensions are
never presented as a pass, and the credential is never exported.

## Build and run

```bash
bun run build   # bundles the server, schema worker and Vite UI into dist/
bun run start   # serves dist/server.js, including dist/ui at /
```

The bundle is self-contained for the current dependency set; `bun run build` emits
`dist/server.js`, the sandbox child at `dist/validation/schema-sandbox-entry.js` and the UI
under `dist/ui/`, so the runtime image needs only Bun and `dist/`. Use `bun run dev` for
source watching during development and `bun run dev:ui` for the Vite UI dev server.

## Docker

```bash
docker build --tag attestbook:local .
docker run --rm --publish 3000:3000 attestbook:local
```

Or with Compose:

```bash
docker compose up --build --wait
```

The image is multi-stage, runs as the non-root `bun` user and defines a `HEALTHCHECK` against
`/health`. It bakes in no secrets. Set `PUBLIC_BASE_URL` to the public HTTPS origin of the
deployment before relying on hosted schema URLs; `compose.yaml` passes it through and defaults
to `http://localhost:3000` for local use only. The server opens the SQLite database and applies migrations
at startup; the image stores it at `/data/attestbook.sqlite` and Compose mounts a named volume
there. CI builds the image, starts a container and verifies the `/health`, the built catalog
page at `/`, the empty rulebook-catalogue and unknown-route API round-trips, so the image is
exercised on every pull request. A second container runs as the non-root `bun` user with a
read-only root filesystem and registers a JSON Schema through the authenticated API, which
also exercises the schema sandbox's private temporary directory.

## Configuration

| Variable                                   | Default             | Meaning                                                                                                                                                                                       |
| ------------------------------------------ | ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PORT`                                     | `3000`              | Listener port; an integer between 1 and 65535                                                                                                                                                 |
| `HOST`                                     | `127.0.0.1`         | Listener hostname or address                                                                                                                                                                  |
| `DATABASE_PATH`                            | `attestbook.sqlite` | SQLite file opened at startup; `:memory:` is accepted for local use                                                                                                                           |
| `PUBLIC_BASE_URL`                          | unset               | Trusted public origin for permanent hosted-schema URLs (see below)                                                                                                                            |
| `SCHEMA_SANDBOX_TIMEOUT_MS`                | `2000`              | Hard wall-clock limit for one schema-evaluation child                                                                                                                                         |
| `SCHEMA_SANDBOX_MAX_RSS_MB`                | `256`               | RSS limit for one schema-evaluation child                                                                                                                                                     |
| `SCHEMA_SANDBOX_CONCURRENCY`               | `2`                 | Maximum concurrent schema-evaluation children                                                                                                                                                 |
| `SANDBOX_TEMP_DIR`                         | database directory  | Base for each child's private scratch directory; used as-is                                                                                                                                   |
| `VALIDATION_CACHE_MAX_ENTRIES`             | `64`                | Maximum parsed immutable rulebook snapshots cached in-process                                                                                                                                 |
| `VALIDATION_CACHE_MAX_MB`                  | `16`                | Maximum snapshot bytes cached in-process                                                                                                                                                      |
| `ADMIN_USERNAME`                           | unset               | Browser administrator username; the group is all-or-nothing                                                                                                                                   |
| `ADMIN_PASSWORD_HASH`                      | unset               | Argon2id PHC hash of the administrator password, never plaintext                                                                                                                              |
| `ADMIN_PROVIDER_ID`                        | unset               | Identifier of an existing provider the administrator is bound to                                                                                                                              |
| `SUBSCRIPTIONS_ALLOW_LOOPBACK_HTTP`        | unset               | Test-only: allow a literal loopback `http` webhook callback for local UAT; never enable in production                                                                                         |
| `SUBSCRIPTION_WEBHOOK_SIGNING_KEY`         | unset               | Unpadded base64url deployment key (at least 32 bytes) used to derive per-subscription webhook secrets and sign publication notifications; unset disables delivery, malformed fails at startup |
| `CATALOG_SIGNING_JWKS`                     | unset               | RFC 7517 JWK Set with exactly one EC P-256 private signing key and optional public rotation keys; unset disables TS11 catalogue signing and key publication, malformed fails at startup       |
| `TRUST_LIST_PUBLISHER_ORIGIN`              | unset               | Server-side Credimi Publisher origin that seeds Trusted List and LoTE editor suggestions; unset keeps the endpoint local-only, malformed fails at startup                                     |
| `TRUST_LIST_PUBLISHER_ALLOW_LOOPBACK_HTTP` | unset               | Test-only: allow a literal loopback `http` Publisher origin for the local UAT fixture; never enable in production                                                                             |

`SUBSCRIPTION_WEBHOOK_SIGNING_KEY` is an unpadded base64url deployment key of at least 32 bytes.
It derives every subscription's webhook verification secret and signs publication
notifications; registration returns the derived secret once. Keep it stable across restarts and
deployments. Without it the server runs but performs no publication delivery and issues no
webhook secret; after setting or rotating it, subscriptions registered under an earlier key (or
none) are skipped and must re-register. A malformed value fails startup.

### TS11 catalogue response signing

The TS11 catalogue reads are signed over an outer `{ iss, iat, data }` JWT, which the pinned
OWF package does not implement. AttestBook signs that envelope with `jose` at the version
pinned in `package.json` (ES256 over P-256) and publishes the verification keys at
`GET /api/v1/.well-known/jwks.json`; signed responses advertise that canonical URL in
`x-jku-url`. `iss` and the JWKS URL come from `PUBLIC_BASE_URL` only, never from request
headers. The public reads are `GET /api/v1/schemas` and `GET /api/v1/schemas/{schemaId}`;
their filters, bounded pagination, draft isolation and verification examples are documented in
[`docs/api.md`](docs/api.md) §3.18.

Configuration is a JWK Set in `CATALOG_SIGNING_JWKS`: exactly one private key (the signing
key) and any number of public-only keys kept for rotation overlap. Every key needs a unique,
stable `kid`. A missing variable leaves the application fully usable but answers
`503 catalog_signing_unavailable` on the catalogue key route and catalogue reads; an invalid
enabled value fails startup and no key is ever generated at runtime. The private `d` member
must never be committed, logged or pasted into an issue; the public JWKS contains only
`kty`, `crv`, `x`, `y`, `kid`, `alg` and `use`.

Generate an ES256 pair with the same `jose` dependency and load the resulting JSON directly
into your secret manager (the command prints the private set to stdout; do not save it in the
shell history of a shared host):

```bash
bun -e '
import { exportJWK } from "jose"
const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])
const kid = "catalog-2026-01"
const publicJwk = { ...(await exportJWK(pair.publicKey)), kid, alg: "ES256", use: "sig" }
const privateJwk = { ...(await exportJWK(pair.privateKey)), kid, alg: "ES256", use: "sig" }
console.error(JSON.stringify({ keys: [publicJwk] }))
console.log(JSON.stringify({ keys: [privateJwk] }))
'
```

To rotate, generate a new key with a new `kid`, add its public key to the set while keeping
the old private key as signing key, deploy, then switch the private key and keep the old public
key published until clients have refreshed the JWKS (five-minute cache). Remove the retired
key afterwards; never reuse a `kid` for different key material. The full policy is in
[`docs/security.md`](docs/security.md) §2.5 and the response format in
[`docs/api.md`](docs/api.md) §3.16.

### Publication webhook delivery

Publication notifications are durable and restart-safe without any extra service. After a
publication transaction commits, the server writes one bounded outbox row per active, verified
subscription to the same SQLite database and returns; no DNS lookup or socket is opened in the
publication path. An in-process dispatcher in the server process leases due jobs, makes one
signed `POST` attempt, and records the outcome. A transient failure (timeout, DNS/network
failure or a `5xx` answer) is retried with bounded exponential backoff and jitter; a `4xx`
answer, redirect, blocked target or ineligible subscription is terminal. Delivery is
at-least-once, so a subscriber must deduplicate by `X-AttestBook-Event-Id`.

The defaults are: 13 attempts, a one-hour age cap, 2 s base backoff with a 15 min cap and
50–100 % jitter (roughly 31–62 minutes of retry backoff plus attempt time before the cap), a
30 s attempt lease, at most 10,000 pending jobs, and seven-day status retention. These are code
constants in `src/subscriptions/outbox.ts`, not environment variables in this slice; a partial
override whose retry schedule cannot reach the age cap is rejected instead of silently giving
up early.
An expired lease and a reconciliation cursor over the immutable event feed recover work after a
crash or restart; the unique `(event, subscription)` key means recovery never creates a second
permanent job. Jobs beyond the pending bound are dropped with a count-only warning, and events
published while a subscription is pending or revoked are not replayed — the subscriber reads the
public event feed to reconcile.

The dispatcher is one in-process timer on the documented single-writer SQLite deployment
([`docs/architecture.md`](docs/architecture.md) §10); it needs no Redis, broker, worker service
or additional port. The subscriber can read its bounded delivery history at
`GET /api/v1/subscriptions/{subscriptionId}/deliveries` with its management token; the response
never exposes callback URLs, tokens, response bodies, client addresses or another subscriber's
records. See [`docs/api.md`](docs/api.md) §3.15.2 and §3.15.3.

Local development binds loopback only. The Docker image and `compose.yaml` set
`HOST=0.0.0.0` so the published port is reachable. Invalid values fail fast at startup
instead of silently binding elsewhere.

The schema and fixture sandboxes run in separate Bun processes. Each child receives one
private, writable directory (mode `0700`) and an environment allowlist that points
`BUN_TMPDIR`, `TMPDIR` and `HOME` at it; no other variable — and in particular no
credential, token or database path — is inherited. The directory is removed after the
child exits. The configured base is used as-is and is never `chmod`-ed: it must be a real
directory owned by the runtime user, or a sticky directory owned by root, such as `/tmp`. A
symlink or a directory controlled by another account is refused instead of being written
through. Any such failure is controlled (a generic `500` on registration, `NOT_TESTED`
evidence in validation) with only a sanitized `schema sandbox child failure` server log
line. `SANDBOX_TEMP_DIR` defaults to the database's directory (`.attestbook-sandbox`),
which is the documented writable volume of the container; that keeps the sandbox working
when the image runs with a read-only root filesystem. For an in-memory database it falls
back to the OS temporary directory.

## Hosted credential schema documents

AttestBook serves the exact bytes of an immutable credential schema document stored by the
registry (JSON Schema 2020-12 or SD-JWT VC Type Metadata) at a permanent, unauthenticated
URL. Such a URL is written into an existing TS11 `schemaURIs[].uri` or rulebook
`schemaReferences[].uri`, so it must stay stable for the document's lifetime and must never
depend on a request header. A complete local walkthrough from configuration and provider
provisioning through authoring, draft, version, publication and consumption is in
[`docs/schema-authoring.md`](docs/schema-authoring.md).

Set `PUBLIC_BASE_URL` to the deployment's public origin: an absolute `https` origin with no
path, query, credentials or fragment. Plain `http` is accepted only for `127.0.0.1`,
`localhost` and `[::1]`, for local development and the user acceptance tests. Any other value
fails at startup. When the variable is unset, the content route still serves stored bytes, but
the metadata routes answer `503 public_base_url_unavailable` because they cannot issue a
canonical URL, and the server logs a warning at startup.

The canonical URL of one document is:

```text
${PUBLIC_BASE_URL}/api/v1/schema-documents/{documentId}/content
```

The public routes are:

| Method | Path                                            | Auth | Purpose                                                                                                         |
| ------ | ----------------------------------------------- | ---- | --------------------------------------------------------------------------------------------------------------- |
| `POST` | `/api/v1/schema-documents?kind={kind}`          | yes  | Register the raw JSON body (JSON Schema 2020-12 or SD-JWT VC Type Metadata) and return its hosted URL and SRI.  |
| `GET`  | `/api/v1/schema-documents`                      | no   | Paginated public metadata of stored documents (`limit`, `offset`), including each canonical URL and SRI pin.    |
| `GET`  | `/api/v1/schema-documents/{documentId}`         | no   | One document's public metadata: kind, media type, SHA-256 digest, W3C SRI pin, creation time and canonical URL. |
| `GET`  | `/api/v1/schema-documents/{documentId}/content` | no   | The exact immutable bytes under the recorded `application/schema+json` or `application/json` media type.        |

The content response is returned byte-for-byte and never re-serialized. `Content-Digest`
(RFC 9530), `ETag` and the metadata `integrity` field carry the SHA-256 of those bytes,
`Cache-Control: public, max-age=31536000, immutable` permits permanent caching, and a matching
`If-None-Match` answers `304`. Unknown identifiers answer `404`; invalid or oversized
identifiers are rejected by the bounded identifier rules. The public routes are read-only and
never return provider ownership, provenance or token material.

Registration requires a provider bearer token or the administrator session with its
`X-CSRF-Token`; it is refused without one. The raw request body is the exact document and the
`kind` query parameter selects the profile (`json_schema_2020_12` or
`sd_jwt_vc_type_metadata`). The response carries the canonical hosted URL, the
`sha256-<base64>` SRI pin, the hex SHA-256 and the media type; re-registering identical bytes
for the same provider returns the existing document unchanged, and there is no route that
replaces or deletes one. A provider may own at most 100 document associations.

A published rulebook version can reference that URL/I pair as an ordinary
`schemaReferences[]` entry. During credential validation the engine recognises only the exact
canonical URL of the configured `PUBLIC_BASE_URL`, resolves the document from the local store
(never by calling the URL), re-verifies the stored digest and the pinned SRI, and applies the
stored bytes in the schema sandbox. A missing document, changed bytes, a mismatched pin or a
look-alike URI is reported as an explicit failure, `INCONCLUSIVE` or `NOT_TESTED`, never as a
pass, and caller-supplied `schemaDocuments` cannot override a hosted reference.

```bash
curl --fail --request POST \
  --header "Authorization: Bearer $TOKEN" \
  --header "Content-Type: application/schema+json" \
  --data-binary '{"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object"}' \
  "http://127.0.0.1:3000/api/v1/schema-documents?kind=json_schema_2020_12"
```

The returned `url` and `integrity` are ordinary schema-reference values: put them in an
existing per-attestation `schemaReferences` entry as `uri` and `integrity` through the
rulebook create or draft API. No proprietary field is added to TS11 `SchemaMeta` or a published
snapshot, and an external schema URL supplied by the caller keeps working without uploading or
rewriting it.

The canonical origin is deployment configuration only. `Host`, `Forwarded`,
`X-Forwarded-Host` and `X-Forwarded-Proto` are never consulted, so a caller cannot make
AttestBook publish an attacker-controlled schema URL. The local UAT setup seeds one disposable
document and writes its URL to `dist/uat/fixtures.json`; provider registration API tests create
the rest through the documented route. Existing external schema URLs are untouched and stay
external references.

The same setup seeds a published rulebook version named **`UAT Hosted Schema Rulebook`**
(version `1.0`, attestation type `PID`, format `dc+sd-jwt`) whose schema reference is that
hosted document and its `sha256` SRI value. A local fixture UAT can find it through the public
API and request `POST /api/v1/issuers/fixtures` with only `rulebookId`, `rulebookVersion` and
`attestationType`; `dist/uat/fixtures.json` also records the seeded `hostedFixtureRulebook`
ids for a client that can read the sandbox filesystem.

## Administrator browser login

AttestBook has a minimal single-administrator login for the browser. It is optional and
separate from the provider bearer-token API: login never creates a provider, never mints or
returns a provider token and never stores one in the session. The public catalogue,
validation and download reads stay anonymous, and existing `Authorization: Bearer` writes
keep working unchanged. The browser rulebook editor, its lifecycle actions and the protected
capture correlation use this session cookie plus the session-bound `X-CSRF-Token`; they no
longer ask for a provider bearer token.

Set the following three variables together; a partial group is invalid and the login
answers `503 auth_unavailable` while the rest of the server keeps working. The administrator
is bound to an **existing** provider, so provision the provider first (the Docker image
starts with an empty database and an operator provisions providers out of band).

```bash
# Generate a strong Argon2id hash; Bun is the pinned runtime.
ADMIN_PASSWORD_HASH="$(bun -e 'console.log(await Bun.password.hash(process.env.ADMIN_PASSWORD))')"

export ADMIN_USERNAME='attestbook-admin'
export ADMIN_PASSWORD_HASH
export ADMIN_PROVIDER_ID='<existing provider id>'
```

The login endpoints are:

- `POST /api/v1/auth/login` with `{"username": "...", "password": "..."}` sets the opaque
  session cookie and returns the session-bound `csrfToken`. The cookie is `HttpOnly`,
  `SameSite=Lax`, `Path=/`, has an eight-hour absolute lifetime and is marked `Secure` when
  the request is HTTPS (directly or through a TLS-terminating proxy that sets
  `X-Forwarded-Proto: https`).
- `GET /api/v1/auth/me` returns the authenticated provider's public projection, the session
  expiry and the live `csrfToken`, or `401` when there is no live session.
- `POST /api/v1/auth/logout` revokes the server-side session and expires the cookie; a live
  session also requires its `csrfToken` in `X-CSRF-Token`.

The web UI exposes this flow at `/login`: the form uses only the username and password, the
shared footer restores `GET /api/v1/auth/me` on load and shows either the signed-in provider
identity with a `Log out` action or a `Log in` link, and logout sends the session's CSRF token.
The catalogue and playground stay usable anonymously. See [`docs/ui.md`](docs/ui.md) §3.5.

Only a SHA-256 hash of the session identifier is stored in `admin_sessions`; the raw value
exists only in the browser cookie. Every successful login mints a new identifier and retires
the one the browser presented, and logout revokes the row server-side. Login failures are
rate limited (five per account and twenty per client address in fifteen minutes), answer the
same generic `401` for an unknown username and a wrong password, and never log credentials.
Login and logout reject a cross-site `Origin`/`Sec-Fetch-Site`; login additionally requires
`Content-Type: application/json`. Plain HTTP on loopback is the supported local test mode
(the cookie is then not `Secure`); deploy behind HTTPS in any other environment.

The UAT sandbox provisions this test-only configuration itself: `bun scripts/uat-setup.ts`
creates a disposable SQLite database, provisions the existing provider the administrator is
bound to and a second, independent writer provider, generates a fresh Argon2id hash for the
fixed test password and writes `dist/uat/admin.env`, which `scripts/uat-start.sh` sources. The
test username is `uat-admin` and the test password is `uat-test-password`; neither is a
committed secret or a production credential. It also writes `dist/uat/fixtures.json` with the
administrator's provider id and the writer provider's id and bearer token, so a local client
can exercise the session transport for provider A and the bearer transport for provider B
without creating or exposing real credentials. The UAT client runs outside the sandbox
filesystem, so provider B's token is the documented disposable fixture value
`att_uat_writer_disposable_test_token_only`: it is inserted only into the sandbox database,
is never emitted by the application and is not a production credential.

The UAT start command runs the application under a small test-only supervisor on loopback.
A local UAT that needs to observe restart persistence can restart the application without
process or container control by calling:

```bash
curl --fail --request POST http://127.0.0.1:3001/restart
```

The supervisor stops the application, starts it again against the same environment and
SQLite database, waits for `/health` to become ready and answers `200` with the new process
id. The application stays on its normal port (`3000` by default) and the supervisor forwards
its output. This supervisor is test tooling only: it lives under `scripts/`, is not part of
the production image or server, and both it and the application bind loopback.

The UAT start command also runs a disposable Credimi Publisher fixture on
`http://127.0.0.1:3011` and configures `TRUST_LIST_PUBLISHER_ORIGIN` to it, so a local UAT can
exercise the editor suggestion endpoint without the live service. The fixture serves
disposable metadata only and reproduces the observed contract: every summary reports
`versionCount: 0` and `latestSequenceNumber: null`, while the detail lists one published
version. It exposes these entries:

- `uat_fixture_xml_tl` — `UAT Fixture XML Trusted List`, TS 119 612, signed
  `.../lists/uat_fixture_xml_tl/latest/trusted-list.xml`;
- `uat_fixture_json_lote` — `UAT Fixture JSON LoTE`, TS 119 602, signed
  `.../lists/uat_fixture_json_lote/latest/lote.jades`;
- `uat_fixture_broken_tl` — `UAT Broken Fixture Trusted List (test fixture)`, an intentionally
  broken publication reported as `fixture: true` and sorted behind regular matches.

A UAT that needs the Publisher to be unreachable can toggle the fixture without process
control:

```bash
curl --fail --request POST http://127.0.0.1:3011/__control/offline
curl --fail --request POST http://127.0.0.1:3011/__control/online
```

Wait at least five seconds after taking the fixture offline (the suggestion client keeps a
short catalog cache) or restart the application before requesting suggestions. The suggestion
endpoint stays local-only with `TRUST_LIST_PUBLISHER_ORIGIN` unset and keeps
returning local suggestions when the fixture answers `503` or is unreachable. The fixture
listens on loopback only, its data is disposable and it is never part of the production image.

The UAT setup also seeds local suggestion references:

- a published rulebook **`UAT EAA Trust Rulebook`** (version `1.0`, attestation type `EAA`)
  owned by the administrator provider, with a TS 119 612 reference
  `https://uat.example.org/lists/eaa-trusted-list.xml` and a TS 119 602 reference
  `https://uat.example.org/lists/eaa-lote.jades`;
- an unpublished draft **`UAT EAA Hidden Draft`** owned by the independent writer provider,
  whose TS 119 602 reference `https://uat.example.org/lists/eaa-hidden-draft.jades` must never
  appear to a caller signed in as the administrator.

The exact ids and URLs are also written to `dist/uat/fixtures.json` under
`trustListSuggestions` for a client that can read the sandbox filesystem. A search for
`uat` returns the publisher XML and LoTE entries and the published AttestBook reference; the
writer-owned hidden draft never appears to an administrator session. Provider-entered URLs are
references only: the suggestion endpoint never fetches them.

The same UAT setup prepares the TS11 catalogue read fixtures (`docs/api.md` §3.18). It
generates a disposable ES256 signing key set in `dist/uat/admin.env` as
`CATALOG_SIGNING_JWKS`, so the application publishes the matching public key at
`http://127.0.0.1:3000/api/v1/.well-known/jwks.json` and serves `GET /api/v1/schemas` and
`GET /api/v1/schemas/{schemaId}` as an `application/jwt` with `x-jku-url`. Two complete
published `SchemaMeta` candidates use different authority frameworks:

- **`UAT EAA Trust Rulebook`** (attestation type `EAA`, `etsi_tl`, `dc+sd-jwt`) references the
  seeded hosted schema document, so its published detail links to retrievable schema bytes;
- **`UAT Catalogue Federation Rulebook`** (attestation type `Mobile Driving Licence`,
  `openid_federation`, `mso_mdoc`) references an external schema URI;
- **`UAT EAA Hidden Draft`** is now also a complete attestation type, so its absence from the
  signed list and its `404` detail read prove draft isolation rather than a missing reference.

The generated ids, authority values and JWKS URL are recorded in `dist/uat/fixtures.json`
under `catalogSchemas`. The signing key is disposable test material, is written only to the
git-ignored environment file and is never a production identity or a committed secret.

Local UAT evidence must be captured from the running application by one command that names
the artifact, and that command must be the whole shell command: do not append `; echo`, `wc`,
`grep`, `head` or any other command after the writer. Use a literal URL in
`curl -sS -i <url> | tee artifacts/<name>.txt`, or in
`chromium ... --screenshot=artifacts/<name>.png <url>` /
`chromium ... --dump-dom <url> > artifacts/<name>.html`. Do not use `ID=$(...)`, `$ID` or
`-o` in the writing command; read a created id in a separate command, then paste the literal
value. When reporting an HTTP status, keep ETSI standard numbers such as `TS 119 612` and
`TS 119 602` in a separate sentence from the status, so the evidence checker does not read
`119` as the reported HTTP code.

A live browser session authorizes the same protected write routes as a provider bearer token
(issue #89): both resolve to the same provider actor, ownership and audit attribution are
unchanged, and an explicit invalid bearer never falls back to the cookie. `POST
/api/v1/auth/login` and `GET /api/v1/auth/me` return the session-bound `csrfToken`, which every
cookie-authenticated state change must send in the `X-CSRF-Token` header; a missing or wrong
token answers `403 csrf_failed`.

## Mandatory OWF dependency

`@owf/eudi-attestation-schema` is pinned to exactly **0.5.4** (no range, no `0.6.0-alpha`)
and recorded in `bun.lock`. `package.json` `overrides` pin its audited transitive tree
(`@sd-jwt/sd-jwt-vc` 0.24.1, `@sd-jwt/core` 0.24.1, `@owf/crypto`/`@owf/identity-common`/
`@owf/cose`/`@owf/token-status-list` 0.6.2 and `zod` 4.6.7), so the application installs the
versions the Phase 0 audit exercised. `src/owf.test.ts` executes the real package under Bun
and asserts the manifest, the installed package and transitive versions, and its structural
validation behaviour. The Phase 0 audit probe remains reproducible from
[`research/owf-audit/`](research/owf-audit/README.md); the `owf-compat` CI job re-runs it on
Node.js 22.23.4 and Bun 1.3.1 from `mise.toml`. Any upgrade must repeat the audit described in
[`docs/standards.md`](docs/standards.md).

The validation engine uses the pinned `@sd-jwt/core` 0.24.1 and `@sd-jwt/sd-jwt-vc` 0.24.1
parsers directly, plus Ajv 8.20.0 for JSON Schema 2020-12 instance validation. All three are
exact dependencies in `package.json` and `bun.lock`.

`skipLibCheck` is enabled in `tsconfig.json` only because the pinned
`@sd-jwt/sd-jwt-vc` 0.24.1 declarations conflict with `exactOptionalPropertyTypes`.
Application code still uses `strict`, `exactOptionalPropertyTypes` and
`noUncheckedIndexedAccess`.

## Continuous integration

`.github/workflows/ci.yml` runs on every pull request and on pushes to `main`:

| Job                 | Checks                                                                 |
| ------------------- | ---------------------------------------------------------------------- |
| `quality`           | Prettier, ESLint, strict TypeScript typecheck                          |
| `test`              | Bun tests, including the real OWF package and SQLite smoke             |
| `openapi`           | Generated OpenAPI 3.1 document validation                              |
| `build`             | Production bundle and bundle presence                                  |
| `docker smoke`      | Image build, startup, health, catalogue, `/docs`, `/openapi.json`, 404 |
| `ui`                | UI typecheck, component/axe tests and Playwright browser flows         |
| `acceptance`        | Phase 1 end-to-end workflow and dimension-aware evidence export        |
| `docs`              | Documentation consistency and the checker's own tests                  |
| `owf compatibility` | Phase 0 OWF probe on Node.js 22.23.4 and Bun 1.3.1 from `mise.toml`    |

No job deploys, publishes an image or needs a secret or a live external service. Every job
installs Bun and Node from the committed `mise.toml` with `jdx/mise-action`, so CI runs the
same pinned toolchain as local `mise`.

## Repository layout

```text
src/                application code and Bun tests (api, integration, registry, import, validation)
src/acceptance/     Phase 1 end-to-end acceptance workflow and evidence export
migrations/         ordered SQL schema migrations
docs/               specification, architecture, registry, validation and Phase 0 documents
research/owf-audit/ reproducible audit probe for the pinned OWF package
scripts/            dependency-free documentation checker
Dockerfile          multi-stage runtime image
compose.yaml        local container definition
```
