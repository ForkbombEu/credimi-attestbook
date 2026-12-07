// HTTP tests for the public TS11 catalogue verification-key route (#169).
//
// The key set is public and anonymous. A client uses its canonical URL in the
// `x-jku-url` response header of a signed catalogue response, then verifies the
// compact JWT with these keys. The origin comes from deployment configuration,
// so a spoofed `Host` or forwarding header cannot change either the advertised
// URL or the signed issuer.

import { describe, expect, test } from 'bun:test'
import { createLocalJWKSet, decodeJwt, jwtVerify, type JWK } from 'jose'

import { createApp, type ErrorEnvelope } from '../app'
import {
  CATALOG_JWKS_PATH,
  CATALOG_SIGNING_UNAVAILABLE_CODE,
  catalogResponseHeaders,
  createCatalogSigning,
  parseCatalogSigningJwks,
  signCatalogList,
  type CatalogJwks,
  type CatalogSigning,
  type CatalogSigningConfig,
} from '../catalog'
import {
  createCatalogTestKey,
  createTestCatalogSigning,
  jwksJson,
  privateEntry,
  testTs11SchemaMeta,
  TEST_CATALOG_KID,
  TEST_CATALOG_ORIGIN,
} from '../catalog/test/fixtures'

const FIXED_NOW = 1_767_225_600

function configOrThrow(config: CatalogSigningConfig | null): CatalogSigningConfig {
  if (config === null) {
    throw new Error('expected a catalogue signing configuration')
  }
  return config
}

async function signingForTest(): Promise<CatalogSigning> {
  const { config } = await createTestCatalogSigning()
  return createCatalogSigning(config, { now: () => FIXED_NOW })
}

function available(signing: CatalogSigning) {
  if (!signing.available) {
    throw new Error('expected a configured signer')
  }
  return signing
}

describe(`GET ${CATALOG_JWKS_PATH}`, () => {
  test('serves the public keys anonymously for an independent JWT verification', async () => {
    const signing = available(await signingForTest())
    const app = createApp({ catalogSigning: signing })

    const response = await app.request(CATALOG_JWKS_PATH)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('application/json')
    expect(response.headers.get('cache-control')).toBe('public, max-age=300')

    const body = (await response.json()) as CatalogJwks
    expect(body).toEqual(signing.publicJwks())
    expect(body.keys.map((key) => key.kid)).toEqual([TEST_CATALOG_KID])
    expect(JSON.stringify(body)).not.toContain('"d"')

    // Sign through the same service and verify with exactly the key set the
    // HTTP response published, not with the in-memory signer object.
    const outcome = await signCatalogList(signing, {
      total: 1,
      limit: 20,
      offset: 0,
      data: [testTs11SchemaMeta()],
    })
    if (outcome.kind !== 'signed') {
      throw new Error('expected a signed catalogue response')
    }
    const verified = await jwtVerify(
      outcome.jwt,
      createLocalJWKSet({ keys: body.keys as unknown as JWK[] }),
      { issuer: TEST_CATALOG_ORIGIN, algorithms: ['ES256'] },
    )
    expect(verified.payload['iss']).toBe(TEST_CATALOG_ORIGIN)
    expect(verified.payload['iat']).toBe(FIXED_NOW)
    expect((verified.payload['data'] as Record<string, unknown>)['total']).toBe(1)
  })

  test('binds the issuer and JWKS URL to configuration when request headers are spoofed', async () => {
    const { config } = await createTestCatalogSigning()
    const signing = available(await createCatalogSigning(config, { now: () => FIXED_NOW }))
    const app = createApp({ catalogSigning: signing })

    const response = await app.request(CATALOG_JWKS_PATH, {
      headers: {
        Host: 'attacker.example',
        Forwarded: 'host=attacker.example;proto=https',
        'X-Forwarded-Host': 'attacker.example',
        'X-Forwarded-Proto': 'http',
      },
    })
    expect(response.status).toBe(200)

    const body = await response.text()
    expect(body).not.toContain('attacker.example')
    expect(signing.issuer).toBe(TEST_CATALOG_ORIGIN)
    expect(signing.jkuUrl).toBe(`${TEST_CATALOG_ORIGIN}${CATALOG_JWKS_PATH}`)
    expect(catalogResponseHeaders(signing)).toEqual({
      'x-jku-url': `${TEST_CATALOG_ORIGIN}${CATALOG_JWKS_PATH}`,
    })

    const outcome = await signCatalogList(signing, { total: 0, limit: 20, offset: 0, data: [] })
    if (outcome.kind !== 'signed') {
      throw new Error('expected a signed catalogue response')
    }
    expect(outcome.jkuUrl).toBe(`${TEST_CATALOG_ORIGIN}${CATALOG_JWKS_PATH}`)
    expect(decodeJwt(outcome.jwt)['iss']).toBe(TEST_CATALOG_ORIGIN)
    expect(decodeJwt(outcome.jwt)['iss']).not.toContain('attacker.example')
  })

  test('never publishes a private key when the configuration contains one', async () => {
    const { config, key } = await createTestCatalogSigning()
    const app = createApp({ catalogSigning: available(await createCatalogSigning(config)) })

    const serialized = await (await app.request(CATALOG_JWKS_PATH)).text()
    expect(serialized).not.toContain(String(key.privateJwk['d']))
    expect(serialized).not.toContain('"key_ops"')
    expect(serialized).not.toContain('"ext"')
  })

  test('answers a typed 503 when signing is not configured', async () => {
    for (const app of [createApp(), createApp({ catalogSigning: null })]) {
      const response = await app.request(CATALOG_JWKS_PATH)
      expect(response.status).toBe(503)
      const body = (await response.json()) as ErrorEnvelope
      expect(body.error.code).toBe(CATALOG_SIGNING_UNAVAILABLE_CODE)
      expect(body.error.message).not.toContain('key')
    }
  })

  test('answers a typed 503 for the unavailable signer result', async () => {
    const unavailable = await createCatalogSigning(null)
    const app = createApp({ catalogSigning: unavailable })

    const response = await app.request(CATALOG_JWKS_PATH)
    expect(response.status).toBe(503)
    expect((await response.json()) as ErrorEnvelope).toMatchObject({
      error: { code: CATALOG_SIGNING_UNAVAILABLE_CODE },
    })
  })

  test('still validates the enabled configuration at the API boundary', async () => {
    const { key } = await createTestCatalogSigning()
    const previous = await createCatalogTestKey('previous-key')
    // The route must expose exactly the configured key set, including a
    // rotation key, and nothing else.
    const rotationConfig = configOrThrow(
      parseCatalogSigningJwks(
        jwksJson([privateEntry(key), { ...previous.publicJwk, kid: previous.kid }]),
        TEST_CATALOG_ORIGIN,
      ),
    )
    const signing = available(await createCatalogSigning(rotationConfig))
    const response = await createApp({ catalogSigning: signing }).request(CATALOG_JWKS_PATH)
    const body = (await response.json()) as CatalogJwks
    expect(body.keys.map((entry) => entry.kid)).toEqual([TEST_CATALOG_KID, 'previous-key'])
  })
})
