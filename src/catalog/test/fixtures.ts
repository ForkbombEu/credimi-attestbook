// Test-only key material and TS11 documents for the catalogue signer (#169).
//
// The keys are generated in memory for one test run. Nothing here is a
// production identity and nothing is committed as a usable signing key.

import { exportJWK } from 'jose'

import { parseCatalogSigningJwks, type CatalogSigningConfig } from '../signing'

export const TEST_CATALOG_ORIGIN = 'https://catalog.example'
export const TEST_CATALOG_KID = 'catalog-test-2026-01'

export interface CatalogTestKey {
  readonly kid: string
  readonly privateJwk: Readonly<Record<string, unknown>>
  readonly publicJwk: Readonly<Record<string, unknown>>
}

/** Generates one disposable ES256 (P-256) key pair. */
export async function createCatalogTestKey(
  kid: string = TEST_CATALOG_KID,
): Promise<CatalogTestKey> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])
  const privateJwk = (await exportJWK(pair.privateKey)) as Readonly<Record<string, unknown>>
  const publicJwk = (await exportJWK(pair.publicKey)) as Readonly<Record<string, unknown>>
  return { kid, privateJwk, publicJwk }
}

/** A private JWK entry carrying the stable `kid`. */
export function privateEntry(
  key: CatalogTestKey,
  overrides: Readonly<Record<string, unknown>> = {},
): Record<string, unknown> {
  return { ...key.privateJwk, kid: key.kid, ...overrides }
}

/** A public JWK entry carrying the stable `kid`. */
export function publicEntry(
  key: CatalogTestKey,
  overrides: Readonly<Record<string, unknown>> = {},
): Record<string, unknown> {
  return { ...key.publicJwk, kid: key.kid, ...overrides }
}

/** Serializes a JWK Set for `CATALOG_SIGNING_JWKS`. */
export function jwksJson(entries: readonly Readonly<Record<string, unknown>>[]): string {
  return JSON.stringify({ keys: entries })
}

export interface TestCatalogSigning {
  readonly config: CatalogSigningConfig
  readonly key: CatalogTestKey
  readonly jwksJson: string
}

/**
 * Builds a parsed configuration from a disposable signing key plus optional
 * public-only rotation keys.
 */
export async function createTestCatalogSigning(
  options: {
    readonly kid?: string
    readonly origin?: string
    readonly additionalPublicKeys?: readonly CatalogTestKey[]
  } = {},
): Promise<TestCatalogSigning> {
  const key = await createCatalogTestKey(options.kid)
  const entries = [
    privateEntry(key),
    ...(options.additionalPublicKeys ?? []).map((entry) => publicEntry(entry)),
  ]
  const json = jwksJson(entries)
  const config = parseCatalogSigningJwks(json, options.origin ?? TEST_CATALOG_ORIGIN)
  if (config === null) {
    throw new Error('expected a catalogue signing configuration')
  }
  return { config, key, jwksJson: json }
}

/**
 * A TS11 v1.0.1 `SchemaMeta` with two trust authorities and a preserved unknown
 * member. The signer must embed it without re-serializing or flattening it.
 */
export function testTs11SchemaMeta(): Record<string, unknown> {
  return {
    id: '0f8fad5b-d9cb-469f-a165-70867728950e',
    version: '1.0.0',
    rulebookURI: 'https://example.com/rulebooks/gym-membership/1.0.0.md',
    trustedAuthorities: [
      {
        frameworkType: 'etsi_tl',
        value: 'https://example.com/trust-lists/gym-members.jws',
        isLOTE: true,
      },
      {
        frameworkType: 'openid_federation',
        value: 'https://federation.example/entity',
      },
    ],
    attestationLoS: 'iso_18045_basic',
    bindingType: 'key',
    supportedFormats: ['dc+sd-jwt', 'mso_mdoc'],
    schemaURIs: [
      {
        formatIdentifier: 'dc+sd-jwt',
        uri: 'https://example.com/schemas/gym-membership.vctm.json',
      },
      {
        formatIdentifier: 'mso_mdoc',
        uri: 'https://example.com/schemas/gym-membership.mdoc.json',
      },
    ],
    'x-future-member': { retained: true },
  }
}
