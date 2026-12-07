// TS11 catalogue response signing and verification-key publication (issue #169).
//
// The pinned OWF package signs and verifies a bare OWF-profile `SchemaMeta`
// (`src/standards/jose.ts`). EC TS11 v1.0.1 §5.3.1 instead requires the
// catalogue read responses to be a JWS over an outer envelope:
//
//   list:   { iss, iat, data: { total, limit, offset, data: SchemaMeta[] } }
//   detail: { iss, iat, data: SchemaMeta }
//
// The detail envelope is documented here because the upstream OpenAPI omits the
// detail read that the TS11 prose defines. This module signs only that outer
// envelope with the maintained `jose` library; it never re-serializes the
// supplied TS11 `SchemaMeta` members, so `trustedAuthorities` stays the array
// the TS11 model requires even though the upstream OpenAPI references a single
// object.
//
// The signing key and the published verification keys are deployment
// configuration only. Nothing here derives an origin from a request, and no
// function accepts request headers: `iss` and the `x-jku-url` value are fixed
// when the signer is created, so `Host`, `Forwarded` and `X-Forwarded-*` cannot
// influence them.

import { SignJWT, createLocalJWKSet, exportJWK, importJWK, jwtVerify, type JWK } from 'jose'

import { PUBLIC_BASE_URL_ENV } from '../public-urls'

/** Environment variable that carries the deployed JWK Set (RFC 7517). */
export const CATALOG_SIGNING_JWKS_ENV = 'CATALOG_SIGNING_JWKS'

/** Pinned asymmetric algorithm; the only one this module accepts. */
export const CATALOG_SIGNING_ALGORITHM = 'ES256' as const

/** Path, relative to the configured public origin, of the public JWKS. */
export const CATALOG_JWKS_PATH = '/api/v1/.well-known/jwks.json'

/** Stable machine-readable code when no signer is configured. */
export const CATALOG_SIGNING_UNAVAILABLE_CODE = 'catalog_signing_unavailable'

const CATALOG_SIGNING_UNAVAILABLE_MESSAGE =
  'TS11 catalogue response signing is not configured on this server.'

const MAX_SIGNING_KEYS = 32
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/

/** One public verification key as published by the JWKS endpoint. */
export interface CatalogJwk {
  readonly kty: 'EC'
  readonly crv: 'P-256'
  readonly x: string
  readonly y: string
  readonly kid: string
  readonly alg: typeof CATALOG_SIGNING_ALGORITHM
  readonly use: 'sig'
}

/** Public JSON Web Key Set returned by the catalogue verification-key route. */
export interface CatalogJwks {
  readonly keys: readonly CatalogJwk[]
}

/** One validated configured key. Only the signing key carries `d`. */
export interface CatalogSigningKeyConfig {
  readonly kid: string
  readonly private: boolean
  readonly jwk: {
    readonly kty: 'EC'
    readonly crv: 'P-256'
    readonly x: string
    readonly y: string
    readonly d?: string
  }
}

/**
 * Validated deployment configuration. The issuer and the canonical JWKS URL are
 * derived from the trusted public origin, never from a request.
 */
export interface CatalogSigningConfig {
  readonly issuer: string
  readonly publicJwksUrl: string
  readonly signingKeyId: string
  readonly keys: readonly CatalogSigningKeyConfig[]
}

/** The paginated list `data` member of the TS11 list envelope. */
export interface CatalogListPage {
  readonly total: number
  readonly limit: number
  readonly offset: number
  readonly data: readonly Readonly<Record<string, unknown>>[]
}

/** A signed catalogue response: the compact JWT and its JWKS discovery URL. */
export interface CatalogSignedResponse {
  readonly jwt: string
  readonly jkuUrl: string
}

/** A configured signer. */
export interface AvailableCatalogSigning {
  readonly available: true
  readonly algorithm: typeof CATALOG_SIGNING_ALGORITHM
  readonly keyId: string
  readonly issuer: string
  readonly jkuUrl: string
  signList(page: CatalogListPage): Promise<CatalogSignedResponse>
  signEntry(schemaMeta: Readonly<Record<string, unknown>>): Promise<CatalogSignedResponse>
  publicJwks(): CatalogJwks
}

/**
 * The typed unavailable result. Catalogue routes must map this to `503`; they
 * must never answer unsigned `SchemaMeta` data as a TS11 success.
 */
export interface UnavailableCatalogSigning {
  readonly available: false
  readonly code: typeof CATALOG_SIGNING_UNAVAILABLE_CODE
  readonly message: string
}

export type CatalogSigning = AvailableCatalogSigning | UnavailableCatalogSigning

/** A route-ready result that carries the unavailable case explicitly. */
export type CatalogSigningOutcome =
  | { readonly kind: 'signed'; readonly jwt: string; readonly jkuUrl: string }
  | {
      readonly kind: 'unavailable'
      readonly code: typeof CATALOG_SIGNING_UNAVAILABLE_CODE
      readonly message: string
    }

/** Invalid catalogue data passed to the signer (not a configuration error). */
export class CatalogResponseError extends Error {
  readonly code = 'invalid_catalog_response'

  constructor(message: string) {
    super(message)
    this.name = 'CatalogResponseError'
  }
}

export interface CreateCatalogSigningOptions {
  /** Injectable clock; returns Unix seconds. Defaults to the wall clock. */
  readonly now?: () => number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function invalid(reason: string): Error {
  // Never echo a member value: the value may be private key material.
  return new Error(`invalid ${CATALOG_SIGNING_JWKS_ENV}: ${reason}`)
}

function requiredBase64Url(record: Record<string, unknown>, member: string): string {
  const value = record[member]
  if (typeof value !== 'string' || !BASE64URL_PATTERN.test(value)) {
    throw invalid(`"${member}" must be a non-empty base64url string`)
  }
  return value
}

function optionalBase64Url(record: Record<string, unknown>, member: string): string | undefined {
  if (record[member] === undefined) {
    return undefined
  }
  return requiredBase64Url(record, member)
}

function keyOperations(record: Record<string, unknown>): readonly string[] | undefined {
  const value = record['key_ops']
  if (value === undefined) {
    return undefined
  }
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === 'string')) {
    throw invalid('"key_ops" must be an array of strings when present')
  }
  return value
}

function parseKey(value: unknown, index: number): CatalogSigningKeyConfig {
  if (!isRecord(value)) {
    throw invalid(`"keys[${index}]" must be a JSON object`)
  }
  if (value['kty'] !== 'EC') {
    throw invalid(`"keys[${index}].kty" must be "EC"`)
  }
  if (value['crv'] !== 'P-256') {
    throw invalid(`"keys[${index}].crv" must be "P-256"`)
  }
  if (value['alg'] !== undefined && value['alg'] !== CATALOG_SIGNING_ALGORITHM) {
    throw invalid(`"keys[${index}].alg" must be "${CATALOG_SIGNING_ALGORITHM}"`)
  }
  if (value['use'] !== undefined && value['use'] !== 'sig') {
    throw invalid(`"keys[${index}].use" must be "sig"`)
  }

  const kid = value['kid']
  if (typeof kid !== 'string' || kid.trim() === '') {
    throw invalid(`"keys[${index}].kid" must be a non-empty stable key id`)
  }

  const x = requiredBase64Url(value, 'x')
  const y = requiredBase64Url(value, 'y')
  const d = optionalBase64Url(value, 'd')
  const operations = keyOperations(value)
  const privateKey = d !== undefined

  if (operations !== undefined) {
    if (privateKey && !operations.includes('sign')) {
      throw invalid(`"keys[${index}].key_ops" must allow "sign" for the private key`)
    }
    if (!privateKey && !operations.includes('verify')) {
      throw invalid(`"keys[${index}].key_ops" must allow "verify" for a public key`)
    }
  }

  return {
    kid,
    private: privateKey,
    jwk: {
      kty: 'EC',
      crv: 'P-256',
      x,
      y,
      ...(d === undefined ? {} : { d }),
    },
  }
}

/**
 * Parses `CATALOG_SIGNING_JWKS`, a RFC 7517 JWK Set.
 *
 * An absent or blank value disables catalogue signing and returns `null`.
 * Every other invalid value throws before the server starts, rather than
 * serving unsigned data or generating a disposable identity.
 *
 * The set contains exactly one private key, which signs. Further public-only
 * keys are published for rotation overlap, so a client holding the previous
 * public key can still verify responses issued before the switch.
 */
export function parseCatalogSigningJwks(
  value: string | undefined,
  publicBaseUrl: string | null,
): CatalogSigningConfig | null {
  const raw = value?.trim() ?? ''
  if (raw === '') {
    return null
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw invalid('expected a JSON Web Key Set object')
  }
  if (!isRecord(parsed) || !Array.isArray(parsed['keys'])) {
    throw invalid('expected a JSON Web Key Set object with a "keys" array')
  }
  const entries = parsed['keys']
  if (entries.length === 0) {
    throw invalid('"keys" must contain at least the signing key')
  }
  if (entries.length > MAX_SIGNING_KEYS) {
    throw invalid(`"keys" may contain at most ${MAX_SIGNING_KEYS} keys`)
  }

  const keys = entries.map(parseKey)
  const kids = new Set<string>()
  for (const key of keys) {
    if (kids.has(key.kid)) {
      throw invalid(`duplicate "kid" ${JSON.stringify(key.kid)}`)
    }
    kids.add(key.kid)
  }

  const signingKeys = keys.filter((key) => key.private)
  if (signingKeys.length !== 1) {
    throw invalid('exactly one key must carry a private "d" member')
  }
  const signingKey = signingKeys[0]
  if (signingKey === undefined) {
    throw invalid('exactly one key must carry a private "d" member')
  }

  if (publicBaseUrl === null) {
    throw invalid(`${PUBLIC_BASE_URL_ENV} must be configured when catalogue signing is enabled`)
  }

  return {
    issuer: publicBaseUrl,
    publicJwksUrl: `${publicBaseUrl}${CATALOG_JWKS_PATH}`,
    signingKeyId: signingKey.kid,
    keys,
  }
}

interface EcJwkForImport {
  readonly kty: 'EC'
  readonly crv: 'P-256'
  readonly x: string
  readonly y: string
  readonly d?: string
}

function jwkForImport(key: CatalogSigningKeyConfig): EcJwkForImport {
  const { kty, crv, x, y, d } = key.jwk
  return {
    kty,
    crv,
    x,
    y,
    ...(d === undefined ? {} : { d }),
  }
}

function publicJwkForImport(key: CatalogSigningKeyConfig): EcJwkForImport {
  const { kty, crv, x, y } = key.jwk
  return { kty, crv, x, y }
}

async function importSigningKey(key: CatalogSigningKeyConfig): Promise<CryptoKey> {
  try {
    return await importJWK(jwkForImport(key), CATALOG_SIGNING_ALGORITHM)
  } catch {
    throw invalid('the signing key could not be imported')
  }
}

async function publishPublicJwk(key: CatalogSigningKeyConfig): Promise<CatalogJwk> {
  let imported: CryptoKey
  try {
    imported = await importJWK(publicJwkForImport(key), CATALOG_SIGNING_ALGORITHM)
  } catch {
    throw invalid(`the public key "${key.kid}" could not be imported`)
  }

  let exported: JWK
  try {
    exported = await exportJWK(imported)
  } catch {
    throw invalid(`the public key "${key.kid}" could not be exported`)
  }
  if (typeof exported.x !== 'string' || typeof exported.y !== 'string') {
    throw invalid(`the public key "${key.kid}" is not a usable EC public key`)
  }

  // Build the published JWK from the exported public components only. This is
  // what guarantees that `d` and every other private member stay out of the
  // JWKS response, even if a future JWK shape carries extra private fields.
  return {
    kty: 'EC',
    crv: 'P-256',
    x: exported.x,
    y: exported.y,
    kid: key.kid,
    alg: CATALOG_SIGNING_ALGORITHM,
    use: 'sig',
  }
}

/**
 * Proves that the private key and its configured public components belong to
 * the same pair. A mismatched `d` would otherwise import successfully and fail
 * only on the first real response.
 */
async function verifyKeyPair(signingKey: CryptoKey, publicJwk: CatalogJwk): Promise<void> {
  let probe: string
  try {
    probe = await new SignJWT({ probe: true })
      .setProtectedHeader({ alg: CATALOG_SIGNING_ALGORITHM, typ: 'JWT', kid: publicJwk.kid })
      .sign(signingKey)
  } catch {
    throw invalid('the signing key could not produce a signature')
  }
  try {
    await jwtVerify(probe, createLocalJWKSet({ keys: [publicJwk as unknown as JWK] }), {
      algorithms: [CATALOG_SIGNING_ALGORITHM],
    })
  } catch {
    throw invalid('the signing key does not match its published public key')
  }
}

function assertNonNegativeInteger(value: unknown, member: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new CatalogResponseError(`the list "${member}" must be a non-negative integer`)
  }
  return value
}

function assertListPage(page: CatalogListPage): void {
  assertNonNegativeInteger(page.total, 'total')
  assertNonNegativeInteger(page.limit, 'limit')
  assertNonNegativeInteger(page.offset, 'offset')
  if (!Array.isArray(page.data)) {
    throw new CatalogResponseError('the list "data" member must be an array of SchemaMeta objects')
  }
}

function assertSchemaMeta(schemaMeta: Readonly<Record<string, unknown>>): void {
  if (!isRecord(schemaMeta)) {
    throw new CatalogResponseError('the detail "data" member must be one SchemaMeta object')
  }
}

function unavailable(): UnavailableCatalogSigning {
  return {
    available: false,
    code: CATALOG_SIGNING_UNAVAILABLE_CODE,
    message: CATALOG_SIGNING_UNAVAILABLE_MESSAGE,
  }
}

/**
 * Builds the catalogue signer from validated deployment configuration.
 *
 * `config` is `null` when signing is disabled; that is a supported deployment
 * and yields the typed unavailable result. A non-null but unusable
 * configuration throws, so a deployment that enabled signing cannot start with
 * an identity it cannot use.
 */
export async function createCatalogSigning(
  config: CatalogSigningConfig | null,
  options: CreateCatalogSigningOptions = {},
): Promise<CatalogSigning> {
  if (config === null) {
    return unavailable()
  }
  const signingConfig = config

  const signingKeyConfig = signingConfig.keys.find((key) => key.private)
  if (signingKeyConfig === undefined) {
    throw invalid('exactly one key must carry a private "d" member')
  }

  const now = options.now ?? (() => Math.floor(Date.now() / 1000))
  const signingKey = await importSigningKey(signingKeyConfig)
  const publicKeys = await Promise.all(signingConfig.keys.map(publishPublicJwk))
  const signingPublicKey = publicKeys.find((key) => key.kid === signingConfig.signingKeyId)
  if (signingPublicKey === undefined) {
    throw invalid('the signing key has no published public key')
  }
  await verifyKeyPair(signingKey, signingPublicKey)

  async function sign(data: unknown): Promise<CatalogSignedResponse> {
    const iat = Math.floor(now())
    if (!Number.isSafeInteger(iat) || iat <= 0) {
      throw new CatalogResponseError('the signing clock must produce a positive integer second')
    }
    const jwt = await new SignJWT({ iss: signingConfig.issuer, iat, data })
      .setProtectedHeader({
        alg: CATALOG_SIGNING_ALGORITHM,
        typ: 'JWT',
        kid: signingConfig.signingKeyId,
      })
      .sign(signingKey)
    return { jwt, jkuUrl: signingConfig.publicJwksUrl }
  }

  return {
    available: true,
    algorithm: CATALOG_SIGNING_ALGORITHM,
    keyId: signingConfig.signingKeyId,
    issuer: signingConfig.issuer,
    jkuUrl: signingConfig.publicJwksUrl,
    async signList(page: CatalogListPage): Promise<CatalogSignedResponse> {
      assertListPage(page)
      // The supplied SchemaMeta entries are embedded as-is. In particular a
      // trustedAuthorities array keeps every entry; nothing here flattens it to
      // the singleton the upstream OpenAPI erroneously references.
      return sign({
        total: page.total,
        limit: page.limit,
        offset: page.offset,
        data: page.data,
      })
    },
    async signEntry(schemaMeta: Readonly<Record<string, unknown>>): Promise<CatalogSignedResponse> {
      assertSchemaMeta(schemaMeta)
      return sign(schemaMeta)
    },
    publicJwks(): CatalogJwks {
      return { keys: publicKeys.map((key) => ({ ...key })) }
    },
  }
}

function unavailableOutcome(signing: UnavailableCatalogSigning): CatalogSigningOutcome {
  return { kind: 'unavailable', code: signing.code, message: signing.message }
}

/**
 * Signs the TS11 list envelope, or returns the typed unavailable result that a
 * catalogue route maps to `503`.
 */
export async function signCatalogList(
  signing: CatalogSigning,
  page: CatalogListPage,
): Promise<CatalogSigningOutcome> {
  if (!signing.available) {
    return unavailableOutcome(signing)
  }
  return { kind: 'signed', ...(await signing.signList(page)) }
}

/**
 * Signs the documented single-entry detail envelope `{ iss, iat, data }`, where
 * `data` is the matching `SchemaMeta` object. The upstream OpenAPI omits the
 * detail read that TS11 §5.3.1 defines in prose; this is the AttestBook
 * envelope for it, using the same issuer, key and algorithm policy.
 */
export async function signCatalogEntry(
  signing: CatalogSigning,
  schemaMeta: Readonly<Record<string, unknown>>,
): Promise<CatalogSigningOutcome> {
  if (!signing.available) {
    return unavailableOutcome(signing)
  }
  return { kind: 'signed', ...(await signing.signEntry(schemaMeta)) }
}

/**
 * Response headers a signed catalogue response carries. The value comes from
 * the configured public origin; no request header participates.
 */
export function catalogResponseHeaders(
  signing: AvailableCatalogSigning,
): Readonly<Record<string, string>> {
  return { 'x-jku-url': signing.jkuUrl }
}
