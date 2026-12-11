# AttestBook API security model — authentication, provider authorization and secret handling

**Status:** Phase 1 implementation and verification of the write-API security model for
[issue #35](https://github.com/ForkbombEu/credimi-attestbook/issues/35), reviewed by the Phase 6
security audit in [issue #52](https://github.com/ForkbombEu/credimi-attestbook/issues/52). It
documents what the server enforces, not a future design. It is **not** a TS11 normative
authorisation mechanism: TS11 §5.2.2 leaves that unspecified, so AttestBook uses the
provisional product model of decision D-10. The cross-cutting threat model, SSRF/recursion
verification, retention policy and residual-risk register are in
[`docs/security-threat-model.md`](security-threat-model.md).

**Authoritative spec:** [`docs/specification.md`](specification.md) §13 (public API) and §15
(security requirements).
**Related:** [`docs/api.md`](api.md) (HTTP contract and error table),
[`docs/registry.md`](registry.md) §5 (service-layer ownership),
[`docs/architecture.md`](architecture.md) §6 (authorization and ownership design) and
[`docs/implementation-plan.md`](implementation-plan.md) D-10 (provisional bearer
authentication).
**Implementation:** `src/api/routes.ts` (one route table and the central bearer check),
`src/api/errors.ts` (typed error mapping), `src/app.ts` (HTTP assembly),
`src/registry/registry.ts` (ownership enforcement), `src/registry/bootstrap.ts` (operator
provisioning), `src/registry/tokens.ts` (token primitives), `src/auth/` (environment
administrator login, sessions, rate limiting and origin checks),
`migrations/0004_admin_sessions.sql` (hashed session rows) and `src/subscriptions/`
(anonymous pending registrations, hashed per-subscription management tokens and challenge
hashes, callback verification and their abuse bounds).

## 1. Trust boundaries and actors

| Actor | Credentials | Authority |
| --- | --- | --- |
| Anonymous reader | none | Public catalogue, attestation, schema-reference, version, snapshot, stored credential-schema metadata/content, health and generated OpenAPI contract-document reads; structural credential validation. |
| Anonymous subscriber | none to register; a per-subscription management token (`Authorization: Bearer ats_…`) to manage and verify that one subscription | Register one **pending** webhook subscription for a publicly published rulebook, read or revoke it, and explicitly verify its callback before it becomes active, all through its own management token (issues #117 and #118). Registration, management and verification grant no provider or publication authority, never expose another subscriber's callback URL, and never trigger an outbound request except the explicit verification handshake. |
| Provider account | Provider bearer token (`Authorization: Bearer att_…`) | Create and mutate only the rulebooks owned by that provider; import drafts owned by that provider; preview imports; discover issuer metadata. |
| Administrator (browser) | Environment-configured username and Argon2id password hash; opaque session cookie plus its session-bound CSRF token | Authorize the same protected provider write routes a bearer token authorizes, as the bound **existing** provider (issue #89). The session resolves to the same trusted actor as a token; every state-changing cookie request must echo `X-CSRF-Token`. It does not create a provider or mint or expose a bearer token. |
| Operator | Out-of-band deployment access | Provision a provider and its first token, configure the optional administrator login, audit inspection and deployment configuration. Nothing in the HTTP API performs provider administration. |
| Remote import or issuer source | none | Untrusted input; bounded and validated by the import/discovery pipelines, never trusted for provider identity or publication authority. |

Writes are authenticated; reads are deliberately public, mirroring TS11's public-read
expectation. Provider identity is never inferred from a remote URL, a `rulebookURI`, an
import source, issuer metadata or a request body. Anonymous subscription registration is the
one deliberate unauthenticated write: it creates only an inert, pending subscription record
owned by no provider, and it neither reads nor changes registry content.

## 2. Authentication

Provider bearer tokens and the administrator browser session are two credential paths to the
same provider actor (issue #89). Both are resolved once per request, before any handler runs,
and the result is an `AuthenticatedActor` bound to one provider; the registry service accepts
only that actor and never a raw token. A request resolves its actor as follows:

- A present `Authorization` header is authoritative. A valid bearer token resolves to its
  provider with `authMethod: "bearer"`. A malformed, unknown or revoked bearer answers `401`
  and **never** falls back to a cookie session, so a client that supplies a token cannot
  accidentally act as the browser's logged-in user.
- Otherwise, a valid `attestbook_admin_session` cookie resolves to the configured provider
  with `authMethod: "session"`. A state-changing request must also echo the session-bound
  CSRF token in `X-CSRF-Token` (see §2.1); a missing or wrong token answers `403 csrf_failed`
  and changes nothing.
- With neither credential the protected route answers `401`.

The protected-route set, ownership checks, provider attribution and audit semantics are the
same for both paths: the session only changes how the actor is proved, never what it may do.

- A write request presents `Authorization: Bearer <token>`. The scheme is case-insensitive;
  exactly one non-empty token is accepted. No token is accepted from a query string, cookie
  or body.
- Tokens are generated by the operator-only `provisionProvider` path (or `issueToken` for an
  authenticated provider) with the `att_` prefix and 256 random bits. Only a SHA-256 hash is
  stored in `auth_tokens`; the raw secret is returned exactly once and cannot be recovered
  from the database or the API. The API never echoes a token.
- `authenticate` resolves the hash, rejects an unknown or revoked token, and returns an actor
  bound to the token's provider. Missing, malformed, unknown and revoked credentials are
  indistinguishable: every protected route answers `401` with the `unauthorized` envelope and
  `WWW-Authenticate: Bearer realm="attestbook"`. This avoids a token-validity oracle.
- Token revocation is idempotent and provider-scoped. Token expiry and a rotation policy are
  not implemented in Phase 1 (§8).

### 2.1 Administrator browser session

The optional single-administrator login (issue #88) keeps its own credential path in
`src/auth/` and `admin_sessions`; it never creates a provider, mints a bearer token, stores an
API token in the session or changes the bearer checks above.

- **Configuration.** `ADMIN_USERNAME`, `ADMIN_PASSWORD_HASH` and `ADMIN_PROVIDER_ID` must be
  set together. The hash must be an Argon2id PHC string with at least 19 MiB of memory and
  two passes; a plaintext password is never accepted. The provider id must identify an
  existing provider and is re-checked on every login attempt. A missing, partial, invalid or
  unresolvable configuration leaves the login endpoints answering `503 auth_unavailable` while
  the public API and bearer writes continue to work. Startup logs the non-secret reason only.
- **Verification and non-enumeration.** The username is compared in constant time and the
  Argon2id verification always runs, so an unknown username and a wrong password take the same
  path. Both answer the same generic `401 unauthorized` body and neither logs the submitted
  values. Passwords longer than 1024 characters are rejected without hashing.
- **Opaque server-side sessions.** Login mints 256 random bits, sets them in the
  `attestbook_admin_session` cookie and stores only their SHA-256 hash in `admin_sessions`.
  Cookie attributes are `HttpOnly`, `SameSite=Lax`, `Path=/`, an eight-hour absolute
  `Max-Age`, and `Secure` when the request is HTTPS directly or through a proxy that sets
  `X-Forwarded-Proto: https`. The identifier is never accepted from a URL or request body and
  is never returned in a response body.
- **Bounded lifetime, revocation and rotation.** `expires_at` is an absolute bound checked on
  every read. Logout sets `revoked_at` server-side, so replaying the cookie fails even if a
  client keeps it; repeated logout is idempotent. Every successful login mints a new
  identifier and revokes the session the browser presented, which defends against session
  fixation. Each session also stores an `auth_fingerprint` over the configured username,
  provider and password hash, so rotating any of those invalidates outstanding sessions.
- **CSRF and cross-origin.** `SameSite=Lax` withholds the cookie from cross-site POSTs. Login
  and logout also require a missing `Sec-Fetch-Site` or `same-origin`/`none`, and a missing
  `Origin` or one equal to the effective request origin (forwarded headers honoured); they
  answer `403` otherwise. Login accepts only `Content-Type: application/json`, which a
  cross-site HTML form cannot send without a CORS preflight. The login and logout endpoints
  add no audit rows (neither successes nor failures).
- **Session-bound CSRF token for writes (issue #89).** Every login mints a 256-bit random CSRF
  token, returned once in the login body as `csrfToken` and stored on the session row; a fresh
  login always mints a fresh token with the fresh session. `GET /api/v1/auth/me` also returns
  the live token so a reloaded page keeps working. Every state-changing request that
  authenticates with the cookie must send that token in `X-CSRF-Token`; the check is a
  constant-time comparison and a missing or wrong value answers `403 csrf_failed` without
  touching the database. The token is not an authenticator on its own — it is accepted only
  together with the cookie, which another site cannot read — and it is never put in a cookie,
  URL or log. It is stored on the session row (rather than hashed) because `GET /auth/me` must
  return it to a cookie-authenticated caller; on its own it grants no authority. Logout
  requires it when a live session cookie is present while remaining idempotent when there is
  nothing to revoke. A session row created before the column existed is backfilled with a
  random token that `/auth/me` returns, so it keeps working. Login itself (environment
  credentials, JSON body, same-origin) and its rotation path keep the origin and content-type
  controls rather than a bound token, because the credential being proved is in the body, not
  the cookie.
- **Rate limiting and parallel attempts.** Login failures are bounded in-process: five per
  account and twenty per client address in a fifteen-minute sliding window, answering
  `429 rate_limited` with `Retry-After`. An attempt reserves its failure slot before the
  Argon2id check in one synchronous step, so overlapping requests cannot all pass the bound
  before any of them is counted. At most four password checks run concurrently; further
  concurrent attempts answer `429` without touching the CPU or memory of a hash. A successful
  login clears both keys; the account key is case-folded so case variants do not reset the
  budget. The limiter is not persisted and resets on restart, and it does not rate-limit
  bearer-token API traffic.
- **Provider binding only.** `/api/v1/auth/me` returns the public provider projection
  (`id`, `name`, `createdAt`), the session expiry and the session CSRF token. It exposes no
  publication authority, metadata, password hash or bearer token. The browser stores no
  session identifier or password in `localStorage`/`sessionStorage`; the cookie is the only
  client-side credential, and the CSRF token only accompanies it.
- **Browser UI transport (issue #91).** The catalogue, rulebook detail, playground and
  capture explorer stay anonymous. The rulebook editor's create/save and lifecycle actions
  and the protected capture correlation use only the session cookie and `X-CSRF-Token`; the
  UI never asks for, stores or sends a provider bearer token for them. An anonymous deep link
  renders a sign-in panel whose validated same-origin `next` target returns to that view. A
  `401` or a `403 csrf_failed` from a write keeps the editor or correlation form mounted and
  requests re-authentication inline rather than discarding the unsaved state; a `403
  forbidden` ownership refusal shows the server's message instead, because re-signing in
  cannot grant access to another provider's resource. Headless clients keep the bearer
  transport described above.

### 2.2 Anonymous subscription management token

Anonymous webhook subscriptions (issue #117) are the one unauthenticated write and have their
own management credential, deliberately separate from provider authentication:

- **Registration needs no credential.** `POST /api/v1/rulebooks/{rulebookId}/subscriptions`
  accepts only a bounded `callbackUrl`, requires the rulebook to have a published or historical
  version, and stores a `pending` subscription. The route does not read an `Authorization`
  header or a cookie, and the provider transport is neither weakened nor reused. The request
  must use `Content-Type: application/json`; this forces a CORS preflight for a cross-site form
  or no-cors fetch, so another site cannot make a visitor's browser register for it (the
  application sends no CORS headers). A body of another content type, or none, answers `400`.
- **The token is the only key to one subscription.** Registration mints 256 random bits with
  the `ats_` prefix and returns the plaintext exactly once; only its SHA-256 hash is stored
  (`subscriptions.management_token_hash`). `GET`, `DELETE`, `POST …/verify` and
  `GET …/deliveries` on `/api/v1/subscriptions/{id}` require
  `Authorization: Bearer <managementToken>` through their own handler check, not the central
  provider middleware. The delivery-status route is scoped to that one subscription and
  returns only sanitized bookkeeping. A provider bearer token,
  administrator session cookie or CSRF token has no authority there, and a management token
  has no authority on any registry route.
- **No valid subscription oracle.** A missing, malformed, invalid or foreign token and an
  unknown subscription id all answer the same `401 unauthorized` without a provider bearer
  challenge; the comparison is constant-time and an unknown id performs the same hash work. A
  revoked subscription answers `404` only to its own token holder.
- **Verification is explicit and bounded.** Registration and management never resolve or
  contact the callback host. `POST /api/v1/subscriptions/{id}/verify` is the only
  subscriber-initiated outbound request, and only the management-token holder can initiate it.
  Each initiation mints a fresh single-use challenge (stored only as its SHA-256 hash) and
  charges a durable per-subscription attempt window (five initiations per ten minutes by
  default); exceeding it answers `429` with `Retry-After`. A concurrent handshake for the same
  subscription answers `409 conflict` instead of minting a second challenge. A challenge and an
  attempt are consumed by any outcome other than success.
- **Publication delivery is derived, signed and asynchronous.** A new publication durably
  enqueues one signed `POST` job for each active, verified subscription of its rulebook that was
  registered under the current deployment key (§2.4), and the publish response returns without
  waiting on a callback. The bounded SQLite outbox is the delivery record; an in-process
  dispatcher leases due jobs and retries transient failures with bounded exponential backoff and
  jitter, capped attempts/age and a terminal status. A crash recovers an expired lease and a
  reconciliation cursor over the immutable event feed, never a second permanent job. Delivery
  is at-least-once: the event id, body fields and subscriber secret are identical across
  attempts, so the subscriber deduplicates by event id. Each subscription's verification secret
  is derived with HMAC-SHA-256 from the deployment-configured
  `SUBSCRIPTION_WEBHOOK_SIGNING_KEY` and its id, so it is stable across restarts, independent
  per subscription and never stored; only the derived secret is returned, once, by registration,
  and the row keeps a truncated non-secret key fingerprint. The exact body plus timestamp and
  event id are signed with HMAC-SHA-256 under that secret
  (`X-AttestBook-Signature: v1=<hex>`), so a callback can verify authenticity and integrity. A
  missing key disables delivery and issues no secret instead of falling back to a generated or
  committed one; a malformed key fails at startup. Rotating the key invalidates every issued
  secret, so it is a deployment-stable secret.
- **Deletion is a revocation, not a hard delete.** The row and its token binding are retained,
  so a repeated authenticated delete is an idempotent `204`, while the state change removes
  delivery eligibility immediately. A revoked row can never return to `pending` or `active`
  (a SQLite trigger enforces this).
- **No token or challenge is readable later.** No management response returns the token or its
  hash, no response or error returns the verification challenge, and the registration and
  verification responses are `Cache-Control: no-store`. Tokens, challenge values and callback
  URLs are never logged or included in an error message.

### 2.3 Webhook callback network safety

A callback URL is untrusted even after the subscriber registered it. Registration applies a
static policy (public `https`, no credentials, no fragment, no loopback/private literal); the
verification handshake repeats the policy and adds the checks that only a connection can
enforce:

- **One resolution, pinned connection.** The callback hostname is resolved once, every answer
  must be public, and the transport connects to that validated address. HTTPS presents the
  original hostname only as SNI and `Host`, so a second DNS answer cannot redirect the
  connection. A mixed public/private answer is refused rather than choosing the first record.
- **Redirects are never followed.** A `3xx` answer fails the handshake, so there is no second
  hop that could escape the address checks and no redirect chain to bound.
- **Every non-public form is refused.** Loopback, private, link-local, carrier-grade NAT,
  multicast, documentation, reserved, cloud-metadata, IPv4-mapped, IPv4-compatible and NAT64
  forms are blocked through the same `isBlockedAddress` classifier the import pipeline uses.
  Request headers (`X-Forwarded-For`, `Host`, forwarding metadata) are never consulted.
- **Bounded transfer.** The DNS lookup, connection and request share a five-second budget, the
  response body is capped at 8 KiB, and only a `200` JSON object with the exact challenge is
  accepted.
- **Test-loopback is a separate configuration.** A literal `127.0.0.1`/`::1` `http` target is
  accepted only when `SUBSCRIPTIONS_ALLOW_LOOPBACK_HTTP=1`, which the production wiring leaves
  unset and the local UAT start script sets for a disposable callback server. Even then a DNS
  name may not resolve to loopback, so the flag cannot turn a hostname into an SSRF primitive.
- **Delivery repeats every check.** A publication notification resolves and validates the stored
  callback again at send time, refuses a non-public answer, pins the connection, never follows a
  redirect and applies the same five-second deadline and 8 KiB response cap. A delivery failure
  is typed (`blocked_target`, `dns_failure`, `network_failure`, `timeout`, `redirect_not_followed`,
  `response_too_large`, `unexpected_status`) and never a success. Delivery is asynchronous and
  durable: an in-process dispatcher leases and retries jobs from a bounded SQLite outbox, and
  each attempt repeats the destination checks before connecting. A revoked or stale-key
  subscription is re-read immediately before the attempt and is never contacted.

### 2.4 Publication webhook signing

A subscriber must be able to prove that a notification came from AttestBook and that its body
was not altered. The delivery contract is defined in [`docs/api.md`](api.md) §3.15.2:

- **One derived secret per subscription.** `SUBSCRIPTION_WEBHOOK_SIGNING_KEY` is the deployment
  key; the secret is `HMAC-SHA-256(key, "attestbook.subscription.webhook-secret@1\n" + id)`
  rendered as `atw_` + base64url. It is a 256-bit key per subscription, stable across restarts
  and independent across subscriptions. Nothing is stored, so the database contains no
  plaintext secret and a dump cannot forge a notification. Each row stores only a truncated
  HMAC fingerprint of the deployment key (`webhook_key_id`), which is neither the key nor the
  secret and cannot be reversed; delivery selects only rows whose fingerprint matches the
  current key, so subscriptions registered without a key or under a rotated key are never sent
  a notification they cannot verify. A missing key disables delivery and issues no secret, never
  a generated fallback; a malformed key fails at startup.
- **Exact-body signature.** The canonical input is the versioned context line, the delivery
  timestamp, the event id and the lowercase hex SHA-256 of the exact request body, joined by a
  single LF. `HMAC-SHA-256` of that input is sent as `X-AttestBook-Signature: v1=<hex>` together
  with `X-AttestBook-Event-Id`, `X-AttestBook-Event-Type` and `X-AttestBook-Timestamp`.
  `verifyWebhookSignature` compares in constant time; the fixed vector in `docs/api.md` pins the
  contract. A subscriber should also apply a small clock tolerance to the timestamp.
- **Bounded, public event data only.** The body is the stored event projection bounded to
  16 KiB: id, format, type, rulebook id, exact immutable version label, content digest and
  publication timestamp. It never contains draft content, provider identity, credentials,
  personal data or audit metadata.
- **Durable at-least-once, no false success.** A `2xx` answer is success; a `3xx`, a `4xx`, an
  otherwise unexpected status, a timeout, an unreachable endpoint or an oversized response is a
  typed failure. A transient failure (`timeout`, `dns_failure`, `network_failure` or `5xx`) is
  retried with bounded exponential backoff and jitter until the attempt or age cap makes it
  terminal; a non-retryable answer is terminal immediately. A signed event id remains the
  subscriber's deduplication key across attempts. Subscriber failures never change the
  publication response, and the event stays on the public feed for reconciliation.

### 2.5 TS11 catalogue response signing and key publication

The TS11 catalogue list/detail responses are signed over an outer `{ iss, iat, data }`
envelope, which the pinned OWF package does not implement. Issue #169 adds that outer signing
with the maintained `jose` library while keeping the supported bare OWF-profile
`SchemaMeta` JWS in its existing boundary ([`docs/standards-adapter.md`](standards-adapter.md)
§6). The signing contract is in [`docs/api.md`](api.md) §3.16, and the public list/detail
reads that use it are in §3.18. Those reads project only published snapshots, so an anonymous
request can never read a draft, and an invalid query or path identifier is rejected before any
registry read.

- **Private key only from deployment configuration.** `CATALOG_SIGNING_JWKS` is an RFC 7517
  JWK Set supplied through the environment. It contains exactly one EC P-256 private key,
  which signs, plus optional public-only keys retained during a rotation overlap. The server
  never generates a key, never writes one to disk, never includes private material in a
  response or a log, and never echoes a key value in a configuration error. A missing
  variable disables signing and leaves the rest of the application usable; malformed JSON, an
  unsupported curve or algorithm, a second private key, a duplicate `kid` or a private/public
  mismatch fails startup.
- **ES256 and a stable `kid`.** The protected header is exactly `alg: ES256`, `typ: JWT` and
  the configured `kid`. A signed response advertises the canonical JWKS URL in `x-jku-url`.
  AttestBook publishes every configured public key with that stable `kid`, `alg: ES256` and
  `use: sig`; the JWK is rebuilt from the exported public components, so a private member
  (`d`, `p`, `q`, `dp`, `dq`, `qi`) cannot leak even if a future JWK shape carries it.
- **Origin is configuration, not a request.** `iss` and the `x-jku-url` value are fixed when
  the signer is created from the trusted `PUBLIC_BASE_URL`. No signing function accepts
  request headers, and `Host`, `Forwarded`, `X-Forwarded-Host` or `X-Forwarded-Proto` cannot
  influence them. Enabling signing without `PUBLIC_BASE_URL` is an explicit startup failure.
- **Rotation overlap.** Generate the next ES256 key with a new stable `kid`, add its public
  key to the set, deploy, switch the private key and keep the previous public key published
  until clients have refreshed the JWKS (the endpoint caps caching at five minutes). Remove
  the retired public key afterwards. Never reuse a `kid` for different key material.
- **Typed unavailability.** A deployment without a configured signer answers
  `503 catalog_signing_unavailable` on the verification-key endpoint, and catalogue routes
  consume the same typed unavailable result; unsigned `SchemaMeta` data is never returned as
  a TS11 success. The public JWKS contains no provider identity, token, request header or
  personal data.

### 2.6 Publisher catalog read for editor suggestions

Issue #165 reads the Credimi Publisher catalog to seed editor Trusted List and LoTE
suggestions. The destination is operator configuration, not caller input, and the read is a
bounded metadata lookup, never an artifact fetch.

- **Configured origin only.** `TRUST_LIST_PUBLISHER_ORIGIN` is validated at startup as a
  credential-free, path-free origin. It must use `https`; plain `http` is accepted only for a
  literal loopback host with the test-only `TRUST_LIST_PUBLISHER_ALLOW_LOOPBACK_HTTP` opt-in
  used by the disposable local UAT fixture. Request headers and provider-entered URLs never
  select a destination.
- **Fixed metadata endpoints.** The client constructs only
  `GET /api/v1/lists`, `GET /api/v1/lists/{listKey}` and
  `GET /api/v1/lists/{listKey}/versions/{sequence}/manifest`. A summary `listKey` must match a
  bounded path-segment pattern before use, so a hostile catalog value cannot escape the
  configured origin's path. Redirects are rejected, never followed.
- **Bounded transfer and fan-out.** Each response is capped at 256 KiB under a 2 s
  per-request timeout and one 4 s total deadline; at most 24 keys are read with concurrency 6,
  and a successful catalog is cached for 5 s (a failed read for 5 s) so editor typing does not
  become an upstream call per keystroke. The client shares one in-flight refresh between
  concurrent requests.
- **Untrusted catalog data.** Catalog JSON is parsed defensively; unsupported pilot profiles,
  mixed families, missing details or manifests and unknown fields are skipped. A slow,
  unavailable, oversized or malformed catalog leaves local AttestBook suggestions available
  and is reported as `publisher.status: unavailable`; `testSource: true` and the documented
  manifest fixture metadata (`fixture.fixtureMode`) mark publisher data as a test source that
  establishes no signer trust.
- **No caller URL is fetched.** Stored trust-authority values and the caller's query string
  are never used as a network destination. The route is authenticated, cookie-authenticated
  reads are same-origin checked, and the response is `Cache-Control: no-store` because it may
  contain the caller's own unpublished draft references.

## 3. Authorization and provider ownership

Every mutation loads the stored resource and requires
`rulebook.provider_id === actor.providerId`. The check is in the registry service, so it
applies to every caller and cannot be forgotten by a route handler; the HTTP layer does not
accept an ownership claim from the request. A denied mutation answers `403` with the
`forbidden` envelope and leaves the database unchanged.

The following rules implement that model:

- **Create.** `POST /api/v1/rulebooks` has no `providerId` member. The handler projects a
  whitelist of public fields and the service attributes the rulebook to the authenticated
  actor. `metadata`, `provenance` and `importKey` cannot be injected through the API.
- **Version mutations.** Creating, refreshing and publishing a version first requires the
  actor to own the stored rulebook. The publish handler additionally authenticates and checks
  ownership **before** its idempotent replay check and before looking a version up, so a
  foreign provider cannot obtain a replay success or probe version existence.
- **Imports.** `RulebookImporter.import` authenticates before any network fetch and scopes the
  deterministic import identity and `findImportedRulebook` to the authenticated provider.
  Imported drafts are owned by the importing provider; another provider importing the same
  source gets its own rows and cannot read or mutate the first provider's internal import
  identity.
- **Public reads.** Provider, rulebook, attestation, schema-reference, version, snapshot,
  digest, publication-export, export-manifest and capture-explorer reads need no token,
  including working drafts, by design. The read-shaped routes that require authentication are
  the import preview and issuer discovery (both perform a bounded outbound fetch under the
  untrusted-input controls), capture correlation (it overwrites the correlation every reader
  sees) and the editor Trusted List and LoTE suggestions (it reads the caller's own drafts and
  performs the bounded Publisher metadata read).
- **Provider administration.** Provider creation, token issuance for a provider without a
  token and audit inspection are operator actions. No HTTP route exposes
  `provisionProvider`.

### 3.1 Operation matrix

| Operation | Auth | Ownership rule | Denial |
| --- | --- | --- | --- |
| `GET /health` | no | n/a | n/a |
| `GET /openapi.json` | no | n/a; serves the generated contract document, never a deployment credential | n/a |
| `POST /api/v1/auth/login` | environment credentials | Binds the configured existing provider; never creates a provider or mints a token; returns the session CSRF token | `401` generic; `403` cross-origin; `429` rate limited; `503` unconfigured |
| `GET /api/v1/auth/me` | session cookie | Resolves only its own live session; returns the public provider projection and the session CSRF token | `401` for missing, expired or revoked sessions |
| `POST /api/v1/auth/logout` | session cookie + CSRF token | Revokes its own session; idempotent; a live session requires its CSRF token, an absent one needs none | `403` cross-origin or `csrf_failed`; `204` when there is nothing to revoke |
| `GET /api/v1/rulebooks`, `GET /api/v1/rulebooks/{id}` | no | n/a | `404` for an unknown id |
| `GET /api/v1/schema-documents`, `GET /api/v1/schema-documents/{documentId}` | no | Public stored-schema metadata only; canonical URL built from configured `PUBLIC_BASE_URL`; provider ownership, provenance and tokens never returned | `404` for an unknown id; `503 public_base_url_unavailable` without a configured origin; `400` for invalid pagination |
| `GET /api/v1/schema-documents/{documentId}/content` | no | Public exact immutable bytes; `Content-Digest`/`ETag` integrity evidence; no write method registered | `404` for an unknown id; `400` for an invalid identifier |
| `POST /api/v1/schema-documents` | bearer or session+CSRF | The owning provider is derived from the verified actor, never from the body; the body is bounded, strictly parsed and content-addressed; the canonical URL is issued only when a public origin is configured | `401` without a credential; `403 csrf_failed` for a cookie without its CSRF token; `400` for malformed, unsupported or unsafe input; `409` for a contradictory profile or the per-provider limit; `413` over 256 KiB; `503 public_base_url_unavailable` before any write |
| `GET …/attestations`, `…/schema-references`, `…/versions`, `…/versions/{version}`, `…/content` | no | n/a | `404` for an unknown resource |
| `POST /api/v1/rulebooks` | bearer or session+CSRF | New rulebook is owned by the actor; the body cannot set its provider | `401`; `400` for invalid input |
| `GET /api/v1/rulebooks/{id}/draft` | no | Public working-copy projection; no internal metadata | `404` for an unknown id |
| `PUT /api/v1/rulebooks/{id}/draft` | bearer or session+CSRF | Actor must own the stored rulebook and its working copy must be `draft` | `401`; `403` when foreign; `409 immutable` for published/historical; `400` for invalid input |
| `POST /api/v1/rulebooks/validate-draft` | no | Read-only, pure validation; writes nothing | `400` for a non-JSON body; `413` over the body limit |
| `POST …/versions` | bearer or session+CSRF | Actor must own the stored rulebook | `401`; `403` when foreign; `409` for a duplicate label or immutable state |
| `POST …/versions/{version}/publish` | bearer or session+CSRF | Actor must own the stored rulebook; ownership is checked before replay and version lookup. After the transaction commits, one signed notification is sent to each active, verified subscription of the rulebook | `401`; `403` when foreign; `404` only for the owner; `409` for stale or immutable state; delivery failures never change the response |
| `POST /api/v1/imports/preview` | bearer or session+CSRF | No write; the token gates the outbound fetch | `401`; `400`/`422`/`502` for the source |
| `POST /api/v1/imports` | bearer or session+CSRF | Import identity and created drafts are scoped to the actor's provider | `401`; `422` for a refused source |
| `POST /api/v1/issuers/discover` | bearer or session+CSRF | No write and no stored issuer state; the token gates the bounded outbound fetch | `401`; `400`/`422`/`502` for the URL or metadata |
| `POST /api/v1/credentials/validate` | no | Read-only, public by design | `400`/`404`/`503` |
| `GET /api/v1/captures`, `GET /api/v1/captures/{id}` | no | Mock-backed read; normalized metadata plus the redacted projection only, never the raw artifact | n/a |
| `POST /api/v1/captures/{id}/validate` | bearer or session+CSRF | Records an in-memory rulebook correlation visible to every reader; writes no registry data | `401`; `400`; `404`; `409` for evidence that cannot be validated |
| `POST /api/v1/rulebooks/{id}/subscriptions` | no | Anonymous pending registration for an existing rulebook with a published/historical version; stores only a normalized callback URL, a random id and a hashed management token; no outbound request | `400` for an unsafe/malformed URL; `404` for an unknown rulebook; `409` for an unpublished rulebook or the per-rulebook bound; `413`/`429` |
| `GET /api/v1/subscriptions/{id}` | subscription token | Returns that one subscription's callback URL and state; never a token/hash or another subscriber's data | `401` uniformly for a missing/invalid/foreign token or unknown id; `404` for a revoked one |
| `DELETE /api/v1/subscriptions/{id}` | subscription token | Revokes that one subscription immediately and idempotently; writes no registry data | `401` uniformly for a missing/invalid/foreign token or unknown id |
| `POST /api/v1/subscriptions/{id}/verify` | subscription token | Explicitly proves control of that one callback and activates the subscription; the only subscriber-initiated outbound request, bounded and pinned | `401` uniformly for a missing/invalid/foreign token or unknown id; `404` for a revoked record; `409`/`502`/`429` for a failed, unreachable or over-bound handshake |

Every row marked `bearer or session+CSRF` accepts exactly one of the two credentials; the
session path adds the CSRF header but not a wider authority, so the ownership rule and the
denial statuses are identical. Requesting a protected route with no credential answers `401`
whether the intended credential was a token or a cookie, and the response never says whether a
cookie existed. The subscription rows are not provider-protected routes: their HTTP method and
the subscription-specific token are checked in their own handlers, and they grant no provider
authority.

The browser editor and the capture correlation form currently hold a provider token: it lives
in the app's React memory for the current page session only, is sent only in the
`Authorization` header of the write request, and is cleared by a full page reload. It is never
placed in a URL, request body, browser storage, log or rendered document. A browser session is
an alternative transport for the same routes; the UI does not use it yet. Draft validation and
credential validation stay public because they write nothing; capture correlation requires a
token because it records server state that every reader sees.

## 4. How protection is enforced

- `src/api/routes.ts` declares every operation once in `API_ROUTES`. Its `security` flag is
  the only list of **provider-protected** operations; `registerApiRoutes` wraps each protected
  handler with one central check that resolves the trusted actor (bearer token or session
  cookie) before the handler can read a request body or start an outbound fetch. The declared
  HTTP method decides whether a cookie request also needs its CSRF token, so there is no second
  list of secured endpoints that could drift. The subscription registration, management and
  verification routes are not provider-protected: they carry the `subscriptionAuth`
  declaration and verify the subscription's own token in their handler, so a provider
  credential cannot authorize them.
- The resolved actor is stored on the request context and read by handlers; no handler parses
  a credential, takes a provider id from input or constructs an actor. The registry service
  exposes `authenticateBearer` for the transport and accepts the already-verified actor
  everywhere else; it never mints or accepts a synthetic token for a browser session.
- The handler map is typed `Record<ApiOperationId, ApiHandler>`, so a declared operation
  without a handler fails the typecheck. The generated OpenAPI document is built from the same
  table, and tests compare it with the routes Hono actually registered.
- Ownership is checked again inside the service (`requireOwnedRulebook`) for every mutation.
  Route-level authentication and service-level authorization are independent layers.
- The shared 4 MiB body limit on `/api/*` runs before route authentication, so a request
  whose declared body exceeds it is rejected with `413` without being read or authenticated.
- Canonical hosted-schema URLs are built only from the operator-configured
  `PUBLIC_BASE_URL` (`src/public-urls.ts`). The request's `Host`, `Forwarded`,
  `X-Forwarded-Host` and `X-Forwarded-Proto` headers are never used to compose a stored,
  published or returned URL, so an attacker cannot make AttestBook mint a URL that later
  appears in a rulebook or snapshot. The configuration accepts only an HTTPS origin (plain
  HTTP only for loopback hosts) without credentials, path, query or fragment, and an invalid
  value fails startup. A missing origin leaves the content route working but makes the
  metadata routes answer an explicit `503 public_base_url_unavailable`.
- The hosted/external provenance added to detail, draft and exact-version reads (#103) is a
  read-time projection over the public document metadata. It includes the document id, kind,
  media type, digest, SRI pin, URL and creation time only; provider ownership, registration
  provenance and tokens remain registry-internal. A reference is recognised only by the exact
  canonical content URL, so a look-alike host, extra path or header-derived URL stays
  external; snapshot bytes are parsed, never rewritten.
- Credential validation recognises an AttestBook-hosted reference only by the exact canonical
  content URL of that configured origin, and resolves it from the immutable local store
  (`src/validation/hosted-schema.ts`). It never performs an HTTP request to the URL, never
  classifies a reference from a string prefix or look-alike origin, and rejects an identifier
  longer than the registry's 128-character bound so an untrusted rulebook reference cannot
  make the store throw. It recomputes the SHA-256 of
  the stored bytes and requires it to equal the recorded digest and the pinned `sha256-...`
  SRI before applying the document. Missing or changed stored bytes are explicit `NOT_TESTED`
  or `FAIL` evidence, and caller-supplied `schemaDocuments` cannot override a hosted
  reference.

## 5. Error consistency

Every failure uses the `{ "error": { "code", "message", "details"? } }` envelope. The security
relevant mapping is:

| Condition | HTTP | `error.code` | Additional signal |
| --- | --- | --- | --- |
| Missing, malformed, unknown or revoked bearer token | `401` | `unauthorized` | `WWW-Authenticate: Bearer realm="attestbook"` |
| Missing, unknown, expired or revoked session cookie | `401` | `unauthorized` | the same uniform body and bearer challenge as a failed token |
| Cookie-authenticated protected write without its CSRF token, or with a foreign `Origin`/cross-site `Sec-Fetch-Site` | `403` | `csrf_failed` | none; nothing is written |
| Logout of a live session without its CSRF token | `403` | `csrf_failed` | none; the session is not revoked and the cookie is not expired |
| Cross-origin login or logout (foreign `Origin`/cross-site `Sec-Fetch-Site`) | `403` | `forbidden` | refused before any session is created or revoked |
| Authenticated but not the owning provider | `403` | `forbidden` | none |
| Unknown resource (for the owner) | `404` | `not_found` | none |
| Invalid create/query/body input | `400` | `invalid_request` | none |
| Unsafe or malformed subscription callback URL | `400` | `invalid_request` | none; no subscription is created |
| Missing, malformed, invalid or foreign subscription management token, or unknown subscription id | `401` | `unauthorized` | no provider bearer challenge; the same body for every failure |
| Rulebook without a published version, or per-rulebook subscription bound | `409` | `conflict` | none |
| Registration over the per-client quota | `429` | `rate_limited` | `Retry-After` and `details.retryAfterSeconds` |
| Callback verification: wrong/expired challenge, redirect, non-`200` status, invalid or oversized acknowledgement, or a refused non-public target | `409` | `verification_failed` | the subscription stays `pending`; `details.reason` names the safe cause, never the challenge |
| Callback verification: another handshake already in progress | `409` | `conflict` | none; the record stays `pending` |
| Callback verification: DNS, connection or timeout failure | `502` | `callback_unreachable` | the subscription stays `pending`; `details.reason` names the safe cause |
| Callback verification over the per-subscription attempt bound | `429` | `rate_limited` | `Retry-After` and `details.retryAfterSeconds`; no request is made |
| Duplicate label, stale draft, immutable state | `409` | `conflict` / `immutable` | none |
| Body over the limit | `413` | `payload_too_large` | none |
| Unexpected failure | `500` | `internal_error` | none; no internal detail is returned |

Messages are safe to display and never contain bearer tokens, token hashes, subscription
management tokens, verification challenges, credential material, personal attributes or remote
document bytes. The challenge header is documented in the OpenAPI responses of every protected
operation. A protected route answers `401` with the same body and challenge whether the
attempted credential was a bearer token or a cookie, so the response cannot be used to learn
which credential path failed; the session-only `/auth/me` route and the subscription-management
and verification routes answer `401` without the provider bearer challenge.

## 6. Secret and sensitive-data handling

- Raw bearer tokens are generated once, never persisted in plaintext and never written to an
  error message, response body or log. The database stores only their SHA-256 hash.
- Subscription management tokens follow the same rule: 256 random bits with the `ats_` prefix,
  returned exactly once by registration, stored only as a SHA-256 hash and compared in
  constant time. Management responses never include the token or its hash, the registration
  response is `Cache-Control: no-store`, and a failing check never echoes the presented value.
  The normalized callback URL is stored because the subscriber supplied it and needs it back;
  it is returned only to the holder of that subscription's token and is never logged. No IP
  address, forwarding header or provider identity is stored with a subscription; the
  per-client registration quota keeps only a bounded in-memory socket-address key.
- Webhook verification secrets follow the derived-secret rule (§2.4): they are computed from
  `SUBSCRIPTION_WEBHOOK_SIGNING_KEY` and the subscription id, returned exactly once by
  registration, never stored, never returned by a readable projection, and never logged or
  echoed in an error. The deployment key itself is supplied only through the environment, never
  committed, and is never part of an API response. Delivery signatures are sent only in the
  `X-AttestBook-Signature` request header to the subscriber's callback.
- TS11 catalogue signing keys follow the same rule (§2.5): `CATALOG_SIGNING_JWKS` is supplied
  only through the environment, never committed and never logged. The public JWKS is rebuilt
  from exported public components, so it contains only `kty`, `crv`, `x`, `y`, `kid`, `alg`
  and `use`; private members and key operations never reach a response. The signing key is
  imported and pair-checked at startup; it is not written to the database, a file or an
  error message.
- Request headers, bodies and URLs are not logged by the HTTP pipeline. The only request-scoped
  server log is the unhandled-error record in `src/app.ts`, which contains the method, path and
  error class name — never headers, payloads, exception messages or stacks.
- Errors expose stable codes and safe messages only; they do not echo the token that failed
  authentication or any request content.
- The audit trail stores identifiers, actions, field names, version labels and content digests.
  It does not store raw tokens, token hashes, credential material or personal attributes.
- Hosted credential schema metadata is a public projection: identifier, kind, media type,
  SHA-256 digest, SRI pin, creation time and canonical URL. Provider ownership, provenance and
  every token stay registry-internal. The exact document bytes are public by design, because
  the permanent URL is referenced from published rulebooks; they are served without
  re-serialization and never logged. Registration is write-only through the authenticated
  provider boundary and does not log the uploaded body, its member names or its digest beyond
  the audit row's content digest.
- The publication export manifest is public, so it carries only a bounded projection of the
  version provenance (`adapter`, `sourceUrl`, `contentDigest`, `retrievedAt`, `profile`,
  `conformance`, `importedAt`). Import-internal redirect chains, optional source labels and
  untrusted envelope metadata are excluded (§15 personal-data minimisation).
- Credential validation is synchronous and nothing is persisted; supplied credentials and
  schema documents are not logged or retained. A hosted schema document is read from the
  local immutable store and is never fetched or logged during validation.
- Capture artifacts are untrusted evidence. Normalization segregates an inline artifact out of
  the metadata envelope, the capture explorer never returns those raw bytes (only the redacted
  default-policy projection), and the correlation route refuses an external reference it has not
  fetched as well as non-credential evidence. Correlation requires a provider bearer token
  because it records a correlation every reader sees; the record does not carry the acting
  provider. The source-redacted refusal remains a defensive check that normalization currently
  makes unreachable. The mock explorer keeps evidence and correlations in memory only, logs
  nothing and persists nothing.
- Operator provisioning returns the raw token once to the provisioning call and stores only
  its hash; it is deployment tooling, not an API response, and no secret is committed to the
  repository or CI.

## 7. Audit logging of writes

Privileged mutations write an `audit_log` row with the acting provider (`actor_provider_id`,
`null` for operator provisioning), the action, the entity and safe detail. Rulebook creates,
attestation/schema changes, version creation, version refresh and publication are covered.
Publication records the version, content digest, profile and superseded versions, satisfying
the specification §15 audit requirement for publication operations. Export is a read of an
artifact that was already public; it writes nothing and is not an audited mutation. The audit
trail is not exposed over HTTP; it is read by operators from the database.

## 8. Limitations and non-goals

- **No general HTTP rate limiting.** Login failures are rate limited (§2.1), anonymous
  subscription registrations have their own per-client quota (§2.2) and verification
  initiations have a durable per-subscription window (§2.2, §2.3), but an authenticated
  provider can repeat a bounded import fetch or a write at the network level. The import
  pipeline still applies its own timeout, size, redirect and fan-out limits. Rate limiting for
  the remaining routes remains future hardening work.
- **The subscription registration quota is in-process.** It resets on restart, counts only
  successful registrations and keys on the socket's remote address. Behind a reverse proxy all
  clients therefore share the proxy's address, and forwarding headers are deliberately not
  trusted; a distributed deployment would need a shared store or a trusted-proxy configuration.
  IPv4 is keyed per address and IPv6 per /64, because one host normally controls a whole /64;
  an IPv4-mapped IPv6 address is keyed as its IPv4 address, so it is never put in a shared /64
  bucket. The limiter tracks at most 10,000 keys and drops the oldest insertion-order key beyond
  that, so a client able to present very many keys could displace its own entry. The
  per-rulebook bound is durable, but it is a service-level count-and-insert, not a database
  constraint, so a multi-process deployment sharing one SQLite file could race it. Pending
  subscriptions do not expire and there is no operator cleanup, so a full per-rulebook bound
  stays full until subscribers revoke rows; only the challenge lifetime and the verification
  attempt window are time-bounded. The per-subscription attempt window is a service-level
  read-then-update, so a multi-process deployment could race it; the activation transition
  itself is guarded by a conditional update on the stored challenge hash.
- **Delivery is durable but at-least-once, not exactly-once.** A publication enqueues one signed
  POST per eligible subscription in a bounded SQLite outbox after the transaction commits; an
  in-process dispatcher leases, retries and records the outcome. A subscriber can therefore
  receive a retry after a response was lost and must deduplicate by event id. Enqueues beyond
  the outbox bound are dropped with a count-only warning and terminal rows are pruned after the
  retention window. The dispatcher is one process on the documented single-writer SQLite
  deployment, not a broker or multi-node scheduler; an expired lease and the reconciliation
  cursor make a restart safe, and the lease makes an accidental concurrent claim safe. Delivery
  reuses the verification resolver and pinned transport at send time rather than trusting the
  registration-time check. Deleting a subscription ends eligibility immediately, and the
  delivery component re-reads the row before contacting it, so a revocation between listing and
  sending is not delivered. A subscription registered without the key, or under a key that has
  since been rotated, is never contacted; it must re-register under the current key.
- **No token expiry or rotation policy.** Tokens and the deployment webhook signing key are
  rotated only by changing configuration; a key rotation invalidates previously issued webhook
  secrets.
- **No fine-grained scopes or roles.** Every token of a provider has the provider's full write
  authority; there are no read-only or per-rulebook tokens.
- **Single administrator, no MFA or password change endpoint.** The administrator is one
  environment-configured account; rotating the password means changing `ADMIN_PASSWORD_HASH`
  and restarting (outstanding sessions then fail the fingerprint check). There is no
  self-service password reset, second factor or account management API.
- **The account failure bound can be used for a temporary lockout.** Because the account key
  is the submitted username, anyone who knows it can spend the five-attempt budget every
  fifteen-minute window and keep the single administrator from logging in. This availability
  trade-off is accepted for a single-account deployment; there is no separate unlock path or
  per-client account budget.
- **Behind a reverse proxy the client budget is shared.** The client key is the socket's
  remote address; in a proxy deployment every browser presents the proxy's address, so the
  twenty-attempt client window is effectively global. `X-Forwarded-For` is deliberately not
  trusted as a limiter key.
- **A credential revoked during an import fetch is not re-checked.** The actor is resolved once
  when a protected request enters the route and is passed to the importer, which writes after
  its bounded outbound fetch. Before issue #89 the importer re-authenticated the raw token at
  write time, so a token revoked mid-fetch stopped that write; the actor boundary trades that
  for the request-scoped guarantee. The window is bounded by the fetch timeout (15 s of total
  redirect budget by default), and a token revoked mid-fetch still stops every subsequent
  request. Re-validating the credential before the commit would need a revalidation seam on the
  actor and is deferred.
- **Provider administration is operator-only.** The API does not expose provider provisioning,
  token issuance for a new provider, or provider deletion.
- **Denied attempts are not audited.** The audit trail records successful mutations and token
  lifecycle events, not rejected requests, failed logins or administrator login/logout events.
- **Transport security is deployment-owned.** AttestBook serves HTTP; a deployment must
  terminate TLS in front of it and set `PUBLIC_BASE_URL` to that HTTPS origin. Bearer tokens
  and the session cookie are not meaningful over plaintext transport beyond the documented
  loopback test mode. If the origin is wrong or unset, hosted-schema metadata is unavailable
  rather than silently derived from request headers.
- **The cross-cutting audit is separate.** SSRF and schema recursion, artifact retention,
  the full security test matrix and the residual-risk register are recorded in
  [`docs/security-threat-model.md`](security-threat-model.md); this document covers the
  write-API authentication, provider authorization, error and secret-handling model asked for
  by issue #35. The audit leaves three limitations open and explicit: no general HTTP rate
  limiting (login failure limiting is now separate), no token expiry/rotation and no audit row
  for denied attempts.

## 9. Verification

- `src/api/security.test.ts` exercises the real Hono application and a temporary SQLite
  registry: the exact protected operation set; missing, malformed, unknown and revoked tokens
  on every protected route (`401`, challenge header, no write, no audit event); cross-provider
  version creation and publication (`403`, unchanged state, no version-existence probe);
  provider attribution and internal-field projection on create; public reads and public
  credential validation; no credential in `401` bodies, unhandled-error logs or audit rows.
- `src/registry/authorization.test.ts` covers service-level public reads, cross-provider
  mutation denial for every registry resource, token scoping and unauthorized writes that leave
  the database unchanged.
- `src/api/routes.test.ts` and `src/api/openapi.test.ts` cover the HTTP error envelope,
  auth-before-body-read, cross-provider publish denial and the generated security contract.
- `src/auth/admin-auth.test.ts` covers configuration validation, Argon2id hash acceptance and
  rejection, opaque sessions hashed at rest, provider binding, generic unknown-user versus
  wrong-password outcomes, missing/invalid configuration and missing providers, expiry,
  logout revocation and idempotency, configuration rotation invalidation, login session
  rotation, the failure limiter's parallel reservation and concurrent-check cap, and the
  same-origin/proxy checks.
- `src/api/auth.test.ts` exercises the real Hono application: login, the hardened cookie
  attributes (`HttpOnly`, `SameSite`, `Path`, `Max-Age`, conditional `Secure`), `/auth/me`,
  logout revocation, expiry, both rate-limited and cross-origin refusals, absence of bearer
  token issuance, and public reads plus bearer writes staying available without the login
  configuration. Its logout CSRF tests pin the negative branch: a missing, wrong or
  session-foreign `X-CSRF-Token` answers `403 csrf_failed` without revoking the session or
  expiring the cookie, and a logout with no live session needs no token and answers `204`.
- `src/auth/admin-auth.test.ts` covers the session CSRF binding directly: only the token
  minted with the live session matches, empty and over-long values are refused, an unknown or
  revoked session is `session_missing`, and the session resolves to the same provider actor a
  bearer token resolves to.
- `src/api/schema-documents.test.ts` covers the public hosted-schema surface: exact bytes and
  canonical media types without authentication, `Content-Digest`/`ETag`/immutable caching,
  conditional `304`, 404 for unknown and 400 for oversized identifiers, rejection of mutation
  methods and oversized bodies, metadata/listing URLs that ignore attacker-controlled
  `Host`/`Forwarded` headers, the explicit `503` without a configured public origin, no
  provider/provenance leakage, and byte-identical content after a database reopen.
  `src/public-urls.test.ts` and `src/config.test.ts` cover canonical URL composition, SRI
  computation and origin validation (HTTPS, loopback-only HTTP, no credentials/path/query).
- `src/api/schema-registration.test.ts` covers the write boundary: anonymous and invalid-bearer
  registration answers `401` before any write, a cookie without its CSRF token answers `403`,
  the owning provider is derived from the actor for both transports, identical content is
  idempotent (`200`) with one stored artifact, another provider gets a separate association,
  malformed/unsafe/oversized/conflicting input maps to typed `400`/`409`/`413`, a missing public
  origin answers `503` before any write, no replace/delete route exists, and the returned
  URI/SRI pair round-trips through an ordinary `schemaReferences` entry and version snapshot
  while an external HTTPS reference is preserved without an upload.
  `src/registry/schema-documents.test.ts` covers the 100-association per-provider bound and
  proves an idempotent replay still succeeds at the limit.
- `src/validation/hosted-schema.test.ts` covers strict hosted-URL recognition (look-alike
  origins, extra paths, query/fragment and userinfo are rejected) and local-store resolution
  (missing document, changed bytes, invalid UTF-8). `src/validation/hosted-schema-validation.test.ts`
  and `src/api/hosted-schema-validation.test.ts` cover engine and HTTP validation: a hosted
  schema applies without `schemaDocuments`, produces real positive/negative findings, cannot be
  overridden by caller bytes, and reports an unpinned/mismatched/missing/corrupt document as
  `NOT_TESTED`/`FAIL`; external-only and mixed versions keep the caller-supplied flow.
- `src/fixtures/hosted-schema.test.ts` and `src/api/hosted-fixtures.test.ts` cover the same
  boundary for issuer fixtures: a canonical hosted reference grounds a fixture without caller
  bytes, caller content cannot override it, and a missing, corrupt, unpinned or mismatched
  hosted document aborts generation with an explicit `400` instead of an ungrounded fixture;
  external-only and mixed versions keep the caller-supplied document flow, and hosted Type
  Metadata is never used as a JSON Schema.
- `src/api/session-writes.test.ts` covers the dual transport end to end: a session creates,
  edits, versions, publishes, imports and correlates; a cookie write without its CSRF token, a
  wrong or foreign token and a cross-origin write all answer `403 csrf_failed` and write
  nothing; every protected state-changing route in the route table is checked for that refusal;
  a legacy bearer still works; an explicit invalid bearer plus a valid cookie answers `401` and
  never falls back; an explicit bearer wins over a cookie; expiry and logout revocation answer
  `401`; a session cannot mutate another provider's rulebook (`403`) or forge a provider id
  through the body; audit rows are attributed to the session's provider; public reads stay
  anonymous.
- `src/api/discovery.test.ts` verifies that issuer discovery authenticates before any
  discovery work, maps the shared bounded-fetch failures and validates its response against
  the generated contract; `src/discovery/discover.test.ts` covers the SSRF, size,
  content-type, redirect and metadata-validation controls with an offline transport.
- `src/subscriptions/url.test.ts` covers the callback-URL policy: HTTPS-only public hosts,
  rejected userinfo, fragments, backslashes, control characters, single-label and blocked
  hostnames, blocked IP ranges, the test-only loopback opt-in, normalization and the absence of
  any lookup. `src/subscriptions/token.test.ts` covers token shape and hash-only comparison.
  `src/subscriptions/rate-limit.test.ts` covers IPv4 per-address keys, IPv6 per-/64 aggregation,
  IPv4-mapped IPv6 normalization and the bounded fallback key.
  `src/subscriptions/subscriptions.test.ts` covers anonymous registration, the one-time token,
  management-token-only reads and idempotent revocation, cross-subscriber refusal, the
  per-rulebook and per-client bounds, IPv6 /64 quota aggregation, invalid-attempt quota
  behaviour, restart persistence and the absence of a stored client address; a patched `fetch`
  proves registration performs no network request. `src/subscriptions/verification.test.ts`
  injects a fake resolver and transport and covers successful activation, a wrong, expired,
  malformed, non-JSON, oversized, redirected and non-`200` answer, a concurrent handshake, the
  attempt bound, a DNS failure and timeout, private/mixed/mapped resolved answers, DNS
  rebinding (one resolution, pinned address), token-only access, revocation, activation
  finality at the schema level and the loopback test opt-in. `src/subscriptions/verification-http.test.ts`
  exercises the real transport against a disposable loopback server for the successful
  handshake, a wrong challenge, a redirect, a timeout and the response cap.
  `src/api/subscriptions.test.ts` covers the same boundary through the real Hono application,
  including UAT-1, UAT-2, verification activation and typed failures, `401` uniformity
  without a provider bearer challenge, `404` after revocation, the JSON content-type refusal,
  `429` with `Retry-After`, `409` at the rulebook bound and `503` when the service is not
  wired.
- Run `bun run check` and `bun run openapi:check` from the repository root.

- **Capture explorer and correlation.** `src/capture/explorer.test.ts` and
  `src/api/captures.test.ts` cover the redacted-only projection, explicit evidence gaps, refusal
  of external/non-credential evidence, the required correlation token and a real
  structural-engine correlation against a seeded pinned version; `ui/src/CapturesPage.test.tsx`,
  `ui/src/CaptureDetailPage.test.tsx`, `ui/src/capture.test.ts` and `ui/e2e/captures.spec.ts`
  cover the UI, the correlation flow, axe-core scans and the responsive layout.

## 10. References

- [Specification §13 and §15](specification.md)
- [Security threat model, retention policy and Phase 6 audit](security-threat-model.md)
- [API contract and error table](api.md)
- [Issuer discovery contract](discovery.md)
- [Registry authorization and ownership](registry.md)
- [Architecture §6](architecture.md)
- [Decision D-10](implementation-plan.md)
- [Issue #35](https://github.com/ForkbombEu/credimi-attestbook/issues/35) and the Phase 6
  audit in [issue #52](https://github.com/ForkbombEu/credimi-attestbook/issues/52)
- [Issue #88](https://github.com/ForkbombEu/credimi-attestbook/issues/88) for the
  environment-configured administrator login and server-side browser session
- [Issue #117](https://github.com/ForkbombEu/credimi-attestbook/issues/117) for anonymous
  webhook subscription registration and management
- [Issue #118](https://github.com/ForkbombEu/credimi-attestbook/issues/118) for callback
  verification, activation and callback network-safety validation
- [Issue #119](https://github.com/ForkbombEu/credimi-attestbook/issues/119) for signed,
  single-attempt publication webhook delivery
- [Issue #120](https://github.com/ForkbombEu/credimi-attestbook/issues/120) for the durable
  delivery outbox, bounded retries and the management-token-protected delivery-status view
