# AttestBook — Requirements Index and Catalog Discovery & Import Requirements

**Status:** Phase 0 consolidated. §1 is the requirement index for the whole specification
and maps each requirement to its phase and implementation issue. §2 retains the detailed,
research-derived requirements for the external catalog / discovery / import domain from
[issue #3](https://github.com/ForkbombEu/credimi-attestbook/issues/3). The authoritative
requirement text remains [`docs/specification.md`](specification.md); this file adds the
phase/issue mapping and the explicit non-goals. It is not an implementation or conformance
claim.

**Authoritative spec:** [`docs/specification.md`](specification.md)
**Consolidated plan:** [`docs/implementation-plan.md`](implementation-plan.md) (decisions,
tested baselines, Phase 1 order)
**Architecture:** [`docs/architecture.md`](architecture.md)
**Standards and normative clauses:** [`docs/standards.md`](standards.md)
**Capture contracts:** [`docs/capture-integration.md`](capture-integration.md)
**Traceability matrix:** [`docs/traceability.md`](traceability.md)
**Catalog evidence:** [`docs/catalog-research.md`](catalog-research.md)

## 1. Requirement index and phase mapping

The phase and issue columns are the plan of record; a requirement may be partially
delivered in Phase 1 and completed later, and the table says so explicitly. Issues are the
migrated Phase 1 set #26–#39 and the open later-phase set #40–#54, which was migrated and
split from the closed duplicates #15–#19.

### 1.1 Functional requirements

| ID | Requirement (specification §5–§12) | Phase / issue | Notes |
| --- | --- | --- | --- |
| FR-001 | Rulebook management: multiple providers, stable identity, metadata, provenance, digests | Phase 1: #28, #29, #37; trust authorities: #163; suggestions: #165; public TS11 projection: #168; subscription follow: #117 | Internal metadata kept out of standards documents. #117 lets an anonymous consumer register a pending subscription to follow a publicly published rulebook; it stores no rulebook data and changes no publication state. #163 stores ordered per-attestation trust-authority declarations in the working copy and frozen versions through validated product data, never fetching them or evaluating issuer trust. #168 builds the public TS11 `SchemaMeta` read model from frozen published snapshots only, keeps the attestation type UUID as the stable catalogue id, links the frozen rulebook view, carries hosted/external schema URIs and SRI pins unchanged, and distinguishes schema metadata from the `/schema-documents` bytes. #165 reuses those saved `etsi_tl` references as bounded editor suggestions, reads public published and still-public historical snapshots plus only the caller's own drafts, and seeds from the configured Credimi Publisher catalog as a labelled test source.
| FR-002 | Versioning: draft/published/historical, immutable published artifacts, version-specific validation, digest verification | Phase 1: #29; publication feed: #116; trust authorities: #163; public TS11 projection: #168; signed public catalogue reads: #170 | Content digest over exact stored bytes (D-6). #116 adds a durable, append-only `rulebook.published` event pinning the exact version label and snapshot digest, readable publicly without reading rulebook content. #163 freezes trust authorities deterministically, omits an empty member so pre-feature bytes/digests stay identical, and treats a legacy snapshot without the member as an empty collection. #168 freezes each attestation type's schema UUID in new snapshots, leaves legacy bytes/digests unchanged, and uses an append-only conservative mapping for pre-feature snapshots |
| FR-003 | Provider management, ownership and publication authority | Phase 1: #28, #35, #88, #89; UI: #91; subscription follow: #117; callback verification: #118 | Provisional product auth only; TS11 catalogue auth is unspecified (D-10). #88 adds an optional environment-configured administrator browser session bound to an existing provider, without minting a bearer token. #89 makes that session a second transport for the existing protected write routes through the same trusted provider actor, with a session-bound CSRF token and unchanged ownership and audit semantics. #91 moves the browser editor and protected capture UI actions to that session and keeps bearer authentication for headless clients. #117 adds a per-subscription management credential for the anonymous registration routes only; #118 requires the same credential for callback verification and proves control before activation. Neither is a provider credential or grants provider/publication authority |
| FR-004 | External rulebook import: URL/JSON, preview, structural validation, compatibility, provenance, safe re-import | Phase 1: #30, #31, #36 | Adapter-based; no assumed full TS11 conformance (R4.4) |
| FR-005 | Catalog synchronization: conditional fetch, idempotency, change detection, conflict reporting, availability | Phase 1 partial: #31; full sync later | Scheduled sync and source diagnostics are not an MVP dependency |
| FR-006 | Issuer metadata discovery (OpenID4VCI) | Phase 3: #43 (discovery, association, ambiguity reporting) | Implemented in #43; manual mapping and persistence remain later slices; never authoritative for rulebooks |
| FR-007 | Rulebook editor and authoring workflow | Phase 2: #40 (working-copy editor and live validation), #41 (lifecycle/diff), #91 (session-authenticated browser writes), #100 (hosted/external schema controls), #163 (trust-authority authoring contract), #164 (editor controls), #165 (list/LoTE suggestions), #167 (List URL autocomplete), #168 (stable draft attestation id) | UI-003; not Phase 1; publication remains #42. #163 adds the typed draft/API contract and TS11 projection; #164 adds the visual editor controls. #168 exposes the stable attestation `id` in the draft read/write contract so a rename preserves the public schema UUID. #165 adds the authenticated, same-origin suggestion endpoint that supplies exact Trusted List and LoTE URLs and kinds without fetching them. #167 turns the `etsi_tl` **List URL** field in `/rulebooks/new` and the next-version editor into an accessible combobox over the same-origin #165 endpoint; only an explicit selection writes the exact URL and its `isLOTE` kind, and typed values are kept on empty, failed or dismissed results.
| FR-008 | Publication of validated, versioned, reproducible artifacts with provenance/integrity | Phase 1 subset: #29; full workflow Phase 2: #42; public discovery feed: #116; subscription follow and callback verification: #117, #118; durable delivery and retries: #119, #120; public TS11 projection: #168; signed public catalogue reads: #170 | Where signing applies, use OWF behind the JOSE policy. #116 records exactly one public `rulebook.published` event per new publication, atomically with the publication transaction, and exposes it through an unauthenticated cursor-paginated feed that carries no provider, working-copy or audit data. #117 adds anonymous storage and private management of pending webhook subscriptions for already-published rulebooks. #118 verifies the callback through a bounded, SSRF-checked, redirect-free challenge handshake and activates the subscription only on the exact answer. #119 signs the stored event body with a per-subscription HMAC-SHA-256 secret derived from the deployment key and makes one bounded, pinned, redirect-free delivery attempt. #120 replaces the in-memory attempt queue with a durable `(event, subscription)` outbox enqueued after the publication commit, an in-process lease/retry dispatcher with bounded exponential backoff and jitter, capped attempts/age, terminal statuses, restart/lease recovery and a management-token-protected bounded delivery-status view. Delivery is at-least-once and retains the same event id, signed body fields and subscriber identity across attempts; revoked or pending subscriptions are never contacted, and a missed event is reconciled through the public feed. #168 projects only the currently published version into the TS11 catalogue, omits a draft and a superseded version, and reports an incomplete record instead of advertising a placeholder; #170 implements the signed public list/detail HTTP reads over that projection, with documented OpenAPI-spelling filters, bounded stable pagination, draft isolation, an explicit disabled-signing 503 and independent JWKS verification |
| FR-009 | Reusable validation API with structured results and evidence | Phase 1: #32, #33 | SD-JWT VC plus structural OpenID4VCI mso_mdoc IssuerSigned parsing; per-dimension evidence and limitations added in #33 |
| FR-010 | Eight independent validation dimensions | Phase 1: #33 | No dimension PASS without execution; applicability table in `docs/validation.md` §2 |
| FR-011 | Credential format support, SD-JWT VC first, extensible interfaces | Phase 1: #32 (SD-JWT VC, mso_mdoc issuance artifacts); later formats | mdoc schema mapping, cryptography, trust and presentation validation remain explicitly `NOT_TESTED` |
| FR-012 | PASS / FAIL / NOT_TESTED / NOT_APPLICABLE / INCONCLUSIVE results | Phase 1: #33 | Conservative overall aggregation (D-8), enforced per dimension |
| FR-013 | Issuer test fixtures | Phase 3: #44, hosted grounding #102 | Unsigned payloads from integrity-verified JSON Schema constraints; hosted references resolve from the immutable store and external ones from caller documents; no signing or issuance |
| FR-014 | Verifier test fixtures and policies | Phase 3: #45 | Implemented in #45 for typed attribute/format constraints and partial OpenID4VP DCQL mappings; presentation request generation, proofs and protocol conformance are reported unsupported |
| FR-015 | Capture artifact model | Phase 0 contracts: [`docs/capture-integration.md`](capture-integration.md); Phase 4: #46 (envelope, normalization, secure references, integrity, redaction) | Implemented in #46 for the versioned envelope and normalization ([`docs/capture.md`](capture.md)); #47 adds the push/pull adapter contracts and mock source; #48 adds the mock-backed explorer that displays only the redacted projection and explicitly reports unavailable evidence; no live capture integration |
| FR-016 | `capture-issuer` integration | Phase 4: #47 (mock adapter and authorization boundary) | Mock-only: a deterministic capture-issuer source exercises normalization and the push/pull contracts; no real endpoint is integrated and the integration is not claimed operational |
| FR-017 | `capture-verifier` integration | Phase 4: #47 (mock adapter and authorization boundary) | Mock-only: a deterministic capture-verifier source exercises normalization and the push/pull contracts; no real endpoint is integrated and the integration is not claimed operational |
| FR-018 | Capture integration contracts (push/pull, mock adapter) | Phase 0 contracts; Phase 4: #46 (normalizer contract), #47 (push/pull and mock adapters) | The transport-agnostic normalizer is implemented in #46; #47 implements typed push/pull adapter contracts, credential authorization, transport-error codes, bounded paging/idempotency and a deterministic offline mock source; no live transport and no broker |
| FR-019 | Correlation and traceability across rulebook, capture and validation | Phase 0 contracts; Phase 4: #48 (mock-backed explorer and pinned-rulebook correlation) | Stable ids, pinned version + digest; a recorded correlation carries the caller-owned `correlationId`/`testExecutionRef` and the exact rulebook version, digest and attestation type; no correlation id is minted and no live test execution is queried |
| FR-020 | Credimi test orchestration via API | Phase 5: #49 (adapter client and pinned-evidence contracts, [`docs/credimi-integration.md`](credimi-integration.md)) | Rulebook selection, exact-version pinning, structural validation, structured evidence and capture correlation over the public `/api/v1` API only; typed failures, bounded timeouts/retries and no Temporal/StepCI/PocketBase dependency; AttestBook does not orchestrate Credimi tests |
| FR-021 | Headless Wallet testing workflow | Phase 5: #50 (comparison evidence, [`docs/headless-wallet-comparison.md`](headless-wallet-comparison.md)) | AttestBook provides pinned structural evidence and a read-only comparison with a caller-supplied external wallet observation; schema, protocol, interoperability and trust results are separated, every unsupported dimension is explicit, and no wallet is orchestrated |
| FR-022 | Continuous conformance: deterministic, reproducible, machine-readable | Phase 1 supports the evidence subset (#33, #34); Phase 5: #51 ([`docs/conformance.md`](conformance.md)) | `POST /api/v1/conformance/runs` returns an `attestbook.conformance-result@1` with a content-addressed `resultReference`, an `inputDigest`, stable failure classes and the exact pinned version/digest/specification/attestation reference; repeating the same pinned run reproduces both digests when `deterministic` is true, while a run cut short by a schema-sandbox/runtime condition reports `deterministic: false` and its `environmentConditions` for retry; no execution is scheduled, persisted or turned into a standards-conformance claim |

### 1.2 User-interface requirements

| ID | Requirement | Phase / issue |
| --- | --- | --- |
| UI-001 | Rulebook catalog with search/filter, provider, version, status, source, compatibility | Phase 1: #36 |
| UI-002 | Rulebook details, attestation types, schema references, compatibility, version history, provenance | Phase 1: #37 |
| UI-003 | Rulebook editor, live validation, diff, draft management, publication | Phase 2: #40 (editor and live validation), #41 (diff/lifecycle), #42 (publication), #91 (session-gated writes and expiry handling), #100 (hosted/external schema controls), #164 (trust-authority editor and frozen version display), #167 (Trusted List/LoTE List URL autocomplete) |
| UI-004 | Import interface: URL/file, preview, diagnostics, conflict resolution, sync settings | Phase 2+ follow-up (not in #40–#42); API import lands in #30/#31 |
| UI-005 | Credential playground: input/upload, rulebook/type selection, validation, violations, export | Phase 1: #38 |
| UI-006 | Capture explorer (mock-backed until real contracts exist) | Phase 4: #48 (implemented as a clearly labelled mock-backed `/captures` explorer) |

### 1.3 Acceptance criteria

| ID | Criterion | Phase / issue |
| --- | --- | --- |
| AC-01 | Runs independently from Credimi | Phase 1: #26 (`src/dependencies.test.ts`), #39 |
| AC-02 | Actual OWF package installed, used and integration-tested | Phase 1: #26 (`src/owf.test.ts`), #27 (`src/standards/owf-codec.test.ts`, `src/standards/jose.test.ts`, `src/standards/references.test.ts`), #39 |
| AC-03 | Supported TS11 rulebooks imported and inspected | Phase 1: #30, #31, #36, #39 |
| AC-04 | Metadata managed/exported without losing normative information | Phase 1: #27 (`src/standards/ts11-codec.test.ts`, `src/standards/owf-codec.test.ts`; lossless unknown-member round-trip), #29, #37; trust authorities: #163; public TS11 projection: #168 |
| AC-05 | Reproducible versioning | Phase 1: #29; trust authorities: #163; public TS11 projection: #168 |
| AC-06 | Published versions immutable | Phase 1: #29, #37; trust authorities: #163; public TS11 projection: #168 |
| AC-07 | Credential validated against a selected rulebook version | Phase 1: #32, #38 |
| AC-08 | Errors identify constraints and failing attributes | Phase 1: #32, #33, #38 |
| AC-09 | Create, edit and publish a supported rulebook | Phase 2: #40, #41, #42, #100 (hosted/external schema controls) |
| AC-10 | Issuer consumes definitions through a documented API | Phase 3: #43, #44; public TS11 projection: #168; signed public catalogue reads: #170 |
| AC-11 | Verifier consumes constraints through a documented API | Phase 3: #45; public TS11 projection: #168; signed public catalogue reads: #170 |
| AC-12 | Architecture supports capture without redesigning the validation engine | Phase 0 contracts; Phase 4: #46, #47, #48 |
| AC-13 | Mock capture artifacts validate through the public API | Phase 4: #47, #48 (a captured issued credential runs the real structural engine through the capture correlation route) |
| AC-14 | Capture evidence correlates with validation results | Phase 4: #48 (implemented for a captured issued credential against a pinned rulebook version) |
| AC-15 | Credimi consumes results without database access | Phase 5: #49 (HTTP-only adapter; no registry or database handle) |
| AC-16 | Rulebook, cryptographic, protocol and interoperability results remain distinguishable | Phase 1: #33 |
| AC-17 | Unsupported functionality explicitly reported | Phase 1: #32, #33 |
| AC-18 | Automated tests, Docker and developer documentation | Phase 1: #26 (`bun run check`, Docker smoke job, README), #39 |

### 1.4 Explicit non-goals

AttestBook is not, and Phase 1 does not claim to be:

- a credential issuer, credential wallet, OpenID4VCI/OpenID4VP protocol endpoint or trust-list
  operator;
- a second test-orchestration platform or a replacement for Credimi's runtime;
- an implementation of TS11 conformance, ETSI EN 319 482-3 conformance or interoperability
  without executed tests;
- a home for proprietary fields inside standards-defined documents;
- an exactly-once or broker-backed webhook delivery service: #120 provides a durable SQLite
  outbox with bounded at-least-once retries, but no broker, multi-node scheduler, WebSocket/SSE
  push or exactly-once guarantee. Subscribers deduplicate by event ID and reconcile through the
  public event feed;
- a production deployment or a high-availability/multi-region service in Phase 1.

## 2. Detailed requirements — catalog discovery and import

Requirements are marked with their verification status against the research: **VERIFIED**
(observed during the survey — live source or inspected repository source), **DOCUMENTED**
(claimed by the source but not observed), or **DESIGN** (AttestBook-internal decision, not
yet implemented).

### FR-004 — External rulebook import

The system MUST implement an adapter-based import system (specification FR-004).

**R4.1 — Adapter-based import (DESIGN).** Import goes through per-source adapters over one
normalized, TS11-aligned internal model. Adapter families identified by the survey:
`UrlCatalogAdapter` (direct JSON URL), `SirosCatalogAdapter`, `FidesCatalogAdapter`,
`MarkdownRulebookAdapter` (EUDI rulebooks), and `IssuerDiscoveryAdapter` (OID4VCI, see
FR-006).

**R4.2 — URL import (DESIGN).** Support importing from an `https` URL with SSRF protection,
timeouts and size limits (see SR-1..SR-5).

**R4.3 — JSON file import (DESIGN).** Support local JSON file upload with the same
validation and limits as URL import.

**R4.4 — No assumed TS11 compliance (VERIFIED need; DESIGN mechanism).** The survey
confirms sources differ in TS11 conformance (SIROS: self-declared read-only TS11 §5 subset;
FIDES: self-reported `conformance.level: "partial"` with missing fields enumerated; EUDI
rulebooks: prose-only). The importer MUST classify each imported entry's conformance
(`conformant_subset` / `partial` / `not_verified` / `prose_only`) and surface it, never
silently treating partial or non-TS11 content as full TS11.

**R4.5 — Structural validation & compatibility reporting (DESIGN).** Validate imported
structure against the normalized model and produce a compatibility report (per source and
per entry) that includes the source's own conformance signal where available.

**R4.6 — Import preview (DESIGN).** Provide a preview of what will be imported before
committing it to the registry.

**R4.7 — Provenance preservation (DESIGN).** Record source URL, fetch timestamp, adapter
kind and (where exposed) the source's version/last-built/`updatedAt` signals. Because no
surveyed source publishes a per-entry content digest, AttestBook MUST compute and store its
own content digest.

**R4.8 — Version conflict detection & safe re-import (DESIGN; implemented in #31).** Detect
version/identity conflicts on re-import and never silently overwrite locally edited or
published rulebooks (also FR-005). #31 implements this through a deterministic import
identity, idempotent unchanged re-import and explicit conflict reporting; changed content is
reported for resolution through the version lifecycle, never applied automatically.

### FR-005 — Catalog synchronization

**R5.1 — Conditional fetching (VERIFIED capability for SIROS).** SIROS serves `ETag`/
`Last-Modified` with `cache-control: max-age=600`; the SIROS adapter SHOULD use conditional
requests. Sources without conditional support are re-fetched and diffed by digest.

**R5.2 — Idempotent imports & change detection (DESIGN; implemented in #31 for re-import).**
Imports are idempotent; change detection uses AttestBook-side content digests (no source
exposes a reliable digest). Because the digest is byte-exact, re-serialized source JSON (key
order/whitespace) is reported as a change; the importer compares normalized content when
deciding whether the semantic content changed and never silently treats serialization-only
differences as identical. #31 implements this per-entry identity and content fingerprint and
reports a `serialization_only_change` finding instead of writing.

**R5.3 — Conflict reporting & version preservation (DESIGN; implemented in #31 for
re-import).** Report conflicts explicitly; preserve historical versions; published artifacts
remain immutable. #31 returns a typed per-entry conflict and never writes over an existing
rulebook, so published and historical versions are untouched; scheduled synchronization and
source availability reporting remain later slices.

**R5.4 — Source availability diagnostics (DESIGN).** Report per-source availability
(reachability, schema changes, signature status) distinctly from import failures.

**R5.5 — Signature verification (VERIFIED for FIDES; DOCUMENTED for SIROS).** FIDES signs
its `schemas` endpoint (ES256, `kid: fides-cat-2026-v1`) and publishes a JWKS; verify it and
refresh keys on rotation. SIROS documents JWS but does not currently enable it (JWKS 404
observed); treat unsigned SIROS JSON as the current reality and record `unsigned`.

### FR-006 — Issuer metadata discovery

**R6.1 — OID4VCI discovery (IMPLEMENTED in #43).** Given a Credential Issuer URL, fetch
`/.well-known/openid-credential-issuer`. EUDIPLO and Sphereon both implement/serve this
(source-verified). #43 inserts the well-known string between the host and the path as
OpenID4VCI 1.0 §12.2.2 requires (and also accepts an explicit earlier appended-path metadata
URL), reuses the import pipeline's SSRF/redirect/timeout/size controls and validates the
retrieved document ([`docs/discovery.md`](discovery.md) §3, §6).

**R6.2 — Version-aware metadata (IMPLEMENTED for the supported shapes).** Sphereon ships
metadata builders/clients for two OID4VCI draft generations (v1.0 and 1.15); the discovery
adapter MUST be version-aware and not assume one metadata shape. #43 reads the OpenID4VCI 1.0
`credential_configurations_supported` object and the earlier `credentials_supported` array or
object, and reports the detected shape. Signed/JWT-secured metadata and other draft shapes are
reported invalid or unmatched rather than guessed.

**R6.3 — Extract configurations, formats, type identifiers, schema refs (IMPLEMENTED in
#43).** Extract `credential_configurations_supported`, credential format, type identifier
(`vct`/`doctype`/legacy `type`) and exposed schema references (`vct` and recognized extension
schema members), under bounded counts and string lengths.

**R6.4 — Rulebook association & manual mapping (PARTIALLY IMPLEMENTED in #43).** #43
associates configurations with exact published/historical rulebook versions by format and
frozen schema-reference URI, reports unmatched and ambiguous configurations, and pins
`rulebookId`, `version`, `contentDigest` and `specVersion`. Explicit manual mapping needs a
persistence decision and is not implemented.

**R6.5 — Not authoritative (IMPLEMENTED boundary).** Issuer metadata MUST NOT be treated
as an authoritative Attestation Rulebook. The discovery result states this in its
`limitations` and exposes candidates only; no conformance, trust or authorisation result is
derived from metadata.

### Security controls (import/discovery-relevant subset of specification section 15)

**SR-1 — SSRF protection (DESIGN).** URL import, sync and issuer discovery fetch remote
resources; restrict to `https`, validate and resolve DNS, and block
private/link-local/loopback/cloud-metadata ranges. Redirects MUST be re-validated.

**SR-2 — Safe URL validation (DESIGN).** Reject non-`https` schemes and malformed URLs
before any network I/O.

**SR-3 — Network timeouts & response size limits (DESIGN).** Enforce per-request timeouts
and maximum response sizes. FIDES `aggregated.json` is ~1.4 MB; SIROS VCTM payloads embed
large `data:` URI logos — impose parse limits and strip/reject oversized inline images.

**SR-4 — JSON parsing limits & JSON Schema reference controls (DESIGN).** Bound JSON depth/
node counts; restrict remote `$ref` resolution (same-origin only by default) and bound
recursive-reference depth. Never execute imported documents.

**SR-5 — Resource consumption & secret redaction (DESIGN).** Bound concurrent fetches and
total import cost; do not log raw metadata responses, tokens, or embedded URIs.

## 3. Requirements-to-evidence traceability (summary)

| Requirement | Source | Evidence | Status |
|---|---|---|---|
| R4.4 no assumed TS11 | SIROS, FIDES, EUDI | observed conformance signals | VERIFIED need |
| R5.1 conditional fetch | SIROS | `ETag`/`Last-Modified`, `max-age=600` | VERIFIED |
| R5.5 signature verification | FIDES (live JWS + JWKS), SIROS (documented only) | decoded JWS; JWKS 404 | VERIFIED / DOCUMENTED |
| R6.1 OID4VCI discovery | EUDIPLO, Sphereon | source tree; bounded discovery in `src/discovery/` | IMPLEMENTED (#43) |
| R6.2 version-aware | Sphereon | v1.0 + 1.15 builders/clients; 1.0 and legacy shape tests | IMPLEMENTED for supported shapes (#43) |
| R6.3 extraction | spec FR-006 | format/type/schema extraction tests | IMPLEMENTED (#43) |
| R6.4 association | spec FR-006 | pinned-version, ambiguous and unmatched tests | PARTIAL: manual mapping not implemented |
| ETSI v0.0.7 migration assessment | spec §3, Phase 6 | [`docs/etsi-interoperability.md`](etsi-interoperability.md); `src/standards/interoperability.test.ts` | ASSESSED (#54): comparison and gaps recorded; no ETSI profile implemented |

The normative-clause and requirements-to-test mappings are in
[`docs/traceability.md`](traceability.md); the implementation decisions and Phase 1 order
are in [`docs/implementation-plan.md`](implementation-plan.md).
