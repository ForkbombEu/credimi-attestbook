# Standards adapter: OWF-backed TS11 handling

**Status:** Phase 1 implementation for
[issue #27](https://github.com/ForkbombEu/credimi-attestbook/issues/27). This document
describes what the adapter actually does and does not claim TS11, ETSI or cryptographic
conformance beyond the checks listed here.

**Authoritative context:** [`docs/specification.md`](specification.md) §2–§3 and §18;
[`docs/standards.md`](standards.md) (OWF audit and TS11 field comparison);
[`docs/architecture.md`](architecture.md) §7 (canonical model); decisions D-1–D-5 in
[`docs/implementation-plan.md`](implementation-plan.md) §3.

## 1. Scope and code layout

`src/standards/` is the narrow, version-aware boundary between wire documents and the
canonical AttestBook model. It is not the registry, the HTTP API or the credential
validation engine (those arrive in later slices).

| File | Responsibility |
| --- | --- |
| `src/standards/model.ts` | Canonical model, profile identifiers and separate product metadata |
| `src/standards/profiles.ts` | Profile detection and pinned baseline enumerated values |
| `src/standards/owf.ts` | OWF 0.5.4 codec; validation and serialization delegated to the real package |
| `src/standards/ts11.ts` | TS11 v1.0.1 translation extension (OWF cannot parse this shape) |
| `src/standards/codec.ts` | Profile detection, parse/validate/serialize orchestration |
| `src/standards/jose.ts` | Strict JOSE policy around OWF `signSchemaMeta`/`verifySchemaMeta` |
| `src/catalog/signing.ts` | TS11 catalogue outer-envelope signing and JWKS publication with `jose` (#169); never re-serializes the supplied `SchemaMeta` |
| `src/catalog/projection.ts` | Published-snapshot read model that builds each catalogue `SchemaMeta` with `serializeTs11SchemaMeta` (#168); reads no draft state and fetches no reference |
| `src/standards/references.ts` | SRI reference-resolution boundary around OWF `resolveSchemaReferences` |
| `src/standards/diagnostics.ts` | Structured diagnostics and their `invalid_input` / `unsupported_operation` split |

Production code imports from `src/standards/index.ts`. That barrel also re-exports
the low-level codecs for tests and later slices, but consumers should normally use
`parseSchemaMetaDocument`, `serializeSchemaMeta`, `signSchemaMetaJws`,
`verifySchemaMetaJws`, `resolveSchemaMetaReferences` and the diagnostics types; the
wire modules remain an implementation detail.

## 2. Operations

| Operation | TS11 v1.0.1 | OWF 0.5.4 | Evidence |
| --- | --- | --- | --- |
| Profile detection | adapter-owned | adapter-owned | `src/standards/profiles.test.ts` |
| Structural parsing and validation | adapter-owned translation extension | real package `validateSchemaMeta` | `ts11-codec.test.ts`, `owf-codec.test.ts` |
| Serialization | adapter-owned translation extension | real package validation after building | `serializeTs11SchemaMeta`, `serializeOwfSchemaMeta` |
| Strict baseline validation | `validateSchemaMetaDocument` rejects additions | OWF validates, then the adapter baseline-strict check rejects unknown top-level members | `ts11-codec.test.ts`, `owf-codec.test.ts` |
| Bare `SchemaMeta` JWS | not the TS11 catalogue response form | real `signSchemaMeta` behind the JOSE policy | `jose.test.ts` |
| TS11 catalogue response JWS (outer `{ iss, iat, data }` envelope) | supported by `src/catalog/signing.ts` (#169): ES256, stable `kid`, configured issuer and JWKS URL | **not provided**; implemented outside OWF with the pinned `jose` package | `src/catalog/signing.test.ts`, `src/api/catalog-jwks.test.ts` |
| SRI reference resolution | only for OWF-representable documents, sha256 only; disabling verification is reported `not_tested` | real `resolveSchemaReferences` | `references.test.ts` |

The tests execute the real pinned package under Bun. Browser-style mocks are not used for
`validateSchemaMeta`, `signSchemaMeta`, `verifySchemaMeta` or `resolveSchemaReferences`. The
catalogue-envelope tests execute `jose` and verify each compact JWT independently with the
published public JWKS.

### 2.1 OWF public API used by production code

| OWF export | Used for |
| --- | --- |
| `validateSchemaMeta` | OWF structural validation, both on parse and after serialization |
| `signSchemaMeta` | OWF-profile compact JWS creation |
| `verifySchemaMeta` | OWF-profile signature and payload verification |
| `resolveSchemaReferences` | SRI verification, Type Metadata `extends` handling and JSON Schema parsing |
| `SchemaMeta`, `SchemaURI`, `TrustAuthority`, `SignOptions`, `VerifyOptions`, `ResolvedSchemaReference`, `AttestationFormat` types | typed adapter boundary |

`@owf/crypto` is a **dev dependency only**: tests generate a real ES256 key pair, while
production callers inject OWF `Signer`/`Verifier` functions. The production adapter never
creates keys or certificates.

## 3. Canonical model and product metadata

The canonical model (see `model.ts`) holds the union AttestBook needs:
`id`, `iat`, `version`, `rulebookURI`/`rulebookIntegrity`, `trustedAuthorities`,
`attestationLoS`, `bindingType`, `supportedFormats`, `schemaURIs`, `issuanceProfile`,
and preserved unknown members.

Rules:

- Enumerated values are stored as **strings**, not closed TypeScript unions, so a future
  value is preserved and reported rather than rejected or coerced (decision D-5).
- `parseSchemaMetaDocument` preserves unknown top-level and nested members and reports a
  `preserved` diagnostic. `validateSchemaMetaDocument` is the strict baseline variant and
  rejects them. For OWF 0.5.4 the nested `schemaURIs` entries are non-strict and their
  unknown members are preserved; `trustedAuthorities`, `meta` and `issuanceProfile` remain
  strict in the package, so nested preservation there applies to TS11 v1.0.1 only.
- OWF `supportedFormats` does not exist; the canonical value is derived from the unique
  `schemaURIs[*].formatIdentifier` values.
- The authoring projection for live draft validation includes the attestation type's
  authored `trustedAuthorities`, so the TS11 codec checks the framework vocabulary and the
  sub-qualifier rule. `isLoTE`/`isLOTE` is accepted only on `etsi_tl`; the TS11 wire key is
  `isLOTE` (the prose spells it `isLoTE`). The product snapshot keeps the same declarations
  as product data and never serializes an OWF `verificationMethod` or `x509` anchor.
- The published-catalogue projection (#168) builds each `SchemaMeta` from a frozen snapshot
  through this same TS11 codec. It supplies the frozen `schemaId`, version, rulebook URI,
  attestation values, `trustedAuthorities` and schema references, and an incomplete entry
  makes the codec fail, so the catalogue omits it rather than emitting a partial document.
  The projection is not a second authoring model: it reads no draft row and fetches no
  reference. A two-component registry label such as `1.0` is projected as canonical SemVer
  `1.0.0` because TS11 requires a SemVer.

Product metadata is a **separate type** (`ProductMetadata`) and a separate wrapper
(`AttestBookSchemaMeta`). Serializers take only `CanonicalSchemaMeta`; the
`serializeAttestBookSchemaMeta` helper deliberately passes only `.schemaMeta`, so
`rulebookId`, `providerId`, `publicationStatus` and `sourceUrl` can never appear in a
standards document. `productMetadataLeaks` guards a canonical object against accidental
field merging. A test asserts that internal values do not appear in serialized output.

## 4. Diagnostics

Every finding has `kind`, a stable `code`, a message and, where known, a `path`.
`formatDiagnostics` renders the kind explicitly.

| Kind | Meaning | Consumer reaction |
| --- | --- | --- |
| `invalid_input` | The provided document, value or canonical model is malformed or invalid for the requested operation | reject the request with a validation error |
| `unsupported_operation` | The adapter, the pinned OWF package or a profile cannot perform the requested operation | report the capability gap; do not retry as if the input were malformed |
| `not_tested` | The operation ran but a dimension was not checked (currently x5c chain, trust anchor and `trustedAuthorities`) | report `NOT_TESTED`, never PASS |
| `preserved` | Forward-compatible data was kept instead of dropped | keep and surface, do not coerce |

Representative codes:

- invalid input: `invalid_schema_meta`, `missing_required_member`, `invalid_member_value`,
  `invalid_ts11_id`, `unknown_profile`, `ambiguous_profile`, `invalid_jose_header`,
  `invalid_signature`, `synthetic_iat`, `invalid_signing_certificate`, `signing_failed`,
  `invalid_reference`, `integrity_mismatch`.
- unsupported operation: `unsupported_profile`, `unsupported_ts11_envelope`,
  `unsupported_format`,
  `unsupported_trust_authority`, `unsupported_sri_algorithm`,
  `unsupported_schema_meta_member`, `unsupported_jose_algorithm`.
- not tested: `trust_not_tested`, `integrity_not_verified`.
- preserved: `preserved_unknown_member`, `preserved_unknown_value`,
  `signing_time_stamped`.

A serialization that fails because the target profile requires a member the source profile
does not carry is `unsupported_operation`, not `invalid_input`; a canonical document missing
a member that both profiles require is `invalid_input`.

## 5. Directional translation limits

The two profiles are not drop-in equivalent (see [`docs/standards.md`](standards.md) §6).
The adapter never silently drops data; it reports the reason.

| Conversion | Result |
| --- | --- |
| TS11 → canonical → TS11 | supported, including unknown-member preservation |
| OWF → canonical → OWF | supported, including unknown top-level members and unknown members inside `schemaURIs` entries; OWF validates the rebuilt document |
| TS11 → OWF | supported only when the TS11 document can satisfy OWF requirements |
| OWF → TS11 | supported only when the OWF document uses TS11-representable values |

Concrete unsupported cases:

| Cause | Diagnostic | Path example |
| --- | --- | --- |
| OWF `SchemaURI.meta` has no TS11 member | `unsupported_schema_meta_member` | `schemaURIs.0.meta` |
| OWF `issuanceProfile` has no TS11 member | `unsupported_schema_meta_member` | `issuanceProfile` |
| OWF `iat` has no TS11 `SchemaMeta` member | `unsupported_schema_meta_member` | `iat` |
| OWF `x509` direct anchor is not a TS11 framework | `unsupported_trust_authority` | `trustedAuthorities.0.frameworkType` |
| `x509` framework inside a TS11 document | `invalid_member_value` | `trustedAuthorities.0.frameworkType` |
| OWF `verificationMethod` has no TS11 member | `unsupported_trust_authority` | `trustedAuthorities.0.verificationMethod` |
| OWF requires per-schema `integrity`/`meta`, TS11 does not carry them | `unsupported_schema_meta_member` | `schemaURIs.0.integrity`, `schemaURIs.0.meta` |
| OWF requires `rulebookIntegrity`, TS11 allows a fragment-free URI | `unsupported_schema_meta_member` | `rulebookIntegrity` |
| OWF requires an `X509Certificate` verification method for `etsi_tl` | `unsupported_trust_authority` | `trustedAuthorities.0.verificationMethod` |
| OWF `isLOTE` has no OWF member | `unsupported_trust_authority` | `trustedAuthorities.0.isLOTE` |
| TS11 format not supported by OWF (`jwt_vc_json`, `jwt_vc_json-ld`, `ldp_vc`) | `unsupported_format` | `schemaURIs.0.formatIdentifier` |
| TS11 `aki`/`openid_federation` trust framework | `unsupported_trust_authority` | `trustedAuthorities.0.frameworkType` |
| `sha384`/`sha512` SRI | `unsupported_sri_algorithm` | `schemaURIs.0.integrity` |
| TS11 catalogue envelope or signed bare TS11 document | `unsupported_ts11_envelope` / `unsupported_profile` | `payload` |
| OWF URL `id` exported as TS11 | `unsupported_schema_meta_member` | `id` |
| Malformed canonical `id` (neither UUID nor URL) | `invalid_ts11_id` | `id` |
| OWF requires a URL `id`; TS11 marks `id` optional or carries a UUID | `unsupported_schema_meta_member` | `id` |

## 6. Strict JOSE policy

OWF `verifySchemaMeta` does not authenticate `typ`, `alg`, `kid` or `x5c`, and it synthesises
`iat` from the verifier clock when the payload lacks one or has `iat: 0`
([`docs/standards.md`](standards.md) §5.4). AttestBook therefore applies this policy on top
of the real package:

| Check | Behaviour |
| --- | --- |
| Algorithm allowlist | `ES256`, `ES384`, `ES512`, `RS256`, `RS384`, `RS512`; ES256 is the default. Other values are `unsupported_operation`. |
| Key binding | The header `alg` must equal the algorithm the caller expects and the header `kid` must equal the expected key id; signing uses a single caller-declared algorithm for both key and header. |
| `typ` | Must be `attestation-schema+jwt`. |
| `x5c` | Signing requires one PEM certificate per entry; verification requires a non-empty chain of non-empty entries. |
| Header extensions | `crit`, `b64`, `jwk`, `jku` and `x5u` are rejected. |
| `iat` | Must be a positive integer present in the signed payload and equal to the value OWF returns. A synthesised value is rejected (`synthetic_iat`). |
| Signature | Delegated to OWF `verifySchemaMeta`; a failure is `invalid_signature` or `invalid_schema_meta`. |
| `iat` on signing | OWF `signSchemaMeta` always stamps the current time and replaces a canonical `iat`; the replacement is reported with `signing_time_stamped` (`preserved`), not hidden. |
| Trust | x5c chain, trust anchor and `trustedAuthorities` are **not** validated; every successful verification carries `trust_not_tested`. |

TS11 catalogue response signing uses a `{ iss, iat, data }` list envelope that OWF does not
implement. The bare OWF-profile `SchemaMeta` JWS above is unchanged and still rejects a TS11
envelope payload as an unsupported operation. The outer envelope has its own module and
policy (§6.1); it is not a second verification of the OWF profile. On OWF verification, the
package checks the signature first. The header policy then runs, and only when the signature
and header are acceptable is a rejected payload checked for the TS11 envelope shape and then
for an explicit `supportedFormats` discriminator: those cases return
`unsupported_ts11_envelope` or `unsupported_profile`, while a payload that matches neither
remains `invalid_schema_meta`. A forged signature or forbidden header is always
`invalid_input`, never an unsupported operation.

### 6.1 TS11 catalogue response JWS (#169)

The catalogue read envelope is implemented in `src/catalog/signing.ts` with the maintained
`jose` package, because the mandatory OWF package signs only a bare OWF-profile
`SchemaMeta`. The module does not parse, validate, re-serialize or translate the supplied
TS11 `SchemaMeta`; it embeds the object exactly as given. In particular a
`trustedAuthorities` array keeps all entries even though the upstream catalogue OpenAPI
references a single object.

| Check | Behaviour |
| --- | --- |
| Envelope | List: `{ iss, iat, data: { total, limit, offset, data: SchemaMeta[] } }`. Detail: the documented single-entry `{ iss, iat, data: SchemaMeta }`, because TS11 §5.3.1 defines the detail read in prose and the upstream OpenAPI omits it. |
| Algorithm | ES256 over P-256 only; the protected header is `alg: ES256`, `typ: JWT`, `kid`. |
| Key id | The configured stable `kid`; the signing JWK must carry a unique non-empty `kid`. |
| Issuer | The trusted `PUBLIC_BASE_URL` origin. `Host`, `Forwarded` and `X-Forwarded-*` are never consulted. |
| Key discovery | `x-jku-url` is `<PUBLIC_BASE_URL>/api/v1/.well-known/jwks.json`; the public JWKS contains all configured verification keys during a rotation overlap. |
| Private material | `CATALOG_SIGNING_JWKS` is environment-only; the published JWK is rebuilt from exported public components, so `d`, CRT members, `key_ops` and `ext` never appear. |
| Disabled signing | The signer is a typed unavailable result; catalogue routes answer `503 catalog_signing_unavailable`, never unsigned success. The rest of the application keeps working. |
| Invalid enabled signing | Malformed JSON, an unsupported key type/curve/algorithm/use, a missing or duplicate `kid`, a wrong private-key count or a private/public mismatch fails startup. |
| Not claimed | The JWS protects catalogue metadata only. It does not validate `trustedAuthorities`, certificate chains or trust anchors, and its tests do not claim TS11 conformance. |

## 7. Unsupported functions

The following are explicitly out of scope or unsupported, and are reported rather than
silently approximated:

- The OWF package's own catalogue support: `signSchemaMeta`/`verifySchemaMeta` handle only a
  bare OWF-profile `SchemaMeta` and do not provide the TS11 `{ iss, iat, data }` catalogue
  envelope. AttestBook implements that missing outer envelope in `src/catalog/signing.ts`
  (§6.1). The publication export (#42, [`docs/api.md`](api.md) §3.4) still reports
  `signature.status: "unsupported"`: a version snapshot is not a catalogue `SchemaMeta`
  response, and signing it with `signSchemaMeta` or the catalogue envelope would invent
  semantics neither standard defines. Export integrity remains the SHA-256 digest of the
  exact bytes.
- Certificate-chain, trust-anchor, trusted-list and `trustedAuthorities` verification
  (reported `trust_not_tested`).
- `sha384`/`sha512` SRI verification or resolution through OWF (sha256 only). The SRI
  parser accepts one `sha256-`/`sha384-`/`sha512-` base64 digest and does not implement W3C
  SRI options or multiple-digest lists; those are unknown limits for a later slice.
- Network access through OWF. The adapter performs no fetches itself: callers pass the
  `resolve` callback to OWF. That callback **must** enforce the untrusted-input controls
  required by specification §15 and AGENTS.md — scheme allowlist, SSRF protection, redirect
  policy, response-size and time limits. The import slice (#30,
  [`docs/import.md`](import.md)) provides those controls for the imported catalog document
  and leaves schema-reference resolution opt-in with a caller-supplied resolver.
- Fetching or verifying `rulebookURI` or the schema reference bytes. The adapter parses and
  round-trips `rulebookURI#integrity=` and per-reference SRI, but the #30 import slice does
  not fetch those documents and reports the unresolved references `not_tested`.
- Credential parsing, credential schema validation, credential cryptography, protocol
  conformance and interoperability (later slices; OWF has no credential validator).
- Registry persistence, publication lifecycle and provider ownership.
- DCQL generation and OID4VCI issuer-metadata helpers, although OWF exposes them; they are
  not part of this adapter yet.
- The OWF `0.6.0-alpha` prerelease. The adapter is pinned to 0.5.4 and validated against
  only that version.

## 8. Verification evidence

`bun test src/standards` covers:

- TS11 positive, negative and round-trip cases, including malformed URIs, SRI values, UUIDs,
  duplicate formats, cross-member format consistency, unknown members and unknown enum
  values;
- OWF parsing/serialization through the real package, agreement with `validateSchemaMeta`
  on valid and invalid documents, real-package validation errors, baseline-strict unknown
  members, `__proto__` rejection and preserved-member collisions, and lossless round trips
  for unknown top-level members and unknown `schemaURIs` entry members (including through
  signing/verification);
- JOSE positive and negative flows with a real ES256 key: tampered signature, wrong key,
  wrong `kid`, wrong algorithm, missing `x5c`, wrong `typ`, `crit`/`b64`/`jwk`/`jku`/`x5u`,
  multi-certificate entries, `alg: none`, a synthesised `iat` that OWF accepts but the
  adapter rejects, a signed TS11 catalogue envelope and a signed bare TS11 document
  reported as unsupported, forged signatures over TS11/envelope payloads and forbidden
  headers reported as invalid input, and an invalid OWF payload reported as
  `invalid_schema_meta`;
- SRI resolution through OWF: matching content, mismatching content, `verifyIntegrity:
  false` reported `not_tested`, the `maxExtendsDepth` ceiling, sha384 unsupported,
  unsupported formats and resolver failures;
- diagnostics that separate `invalid_input` from `unsupported_operation`, and product
  metadata that never reaches a serialized document.

`src/catalog/projection.test.ts` additionally executes the published-snapshot projection
through this codec for multi-attestation rulebooks, all trust-authority models, hosted and
external references with SRI, draft exclusion, version rollover, restart stability, legacy
mapping and incomplete-entry omission. It is a projection test, not a TS11 conformance
claim.

The suite runs under the CI Bun version pinned in
`.github/workflows/ci.yml`. No TS11, ETSI EN 319 482-3,
trust, protocol or interoperability conformance is claimed from these tests.
