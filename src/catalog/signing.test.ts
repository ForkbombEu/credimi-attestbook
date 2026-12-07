// Unit tests for TS11 catalogue response signing and key publication (#169).
//
// The tests generate disposable ES256 keys, sign real TS11 `SchemaMeta`
// documents and verify the compact JWT independently with the public JWKS that
// the signer publishes. They also cover tampering, a wrong key, the typed
// unavailable result, key redaction, the pinned issuer and field preservation.

import { describe, expect, test } from 'bun:test'
import { createLocalJWKSet, decodeJwt, decodeProtectedHeader, jwtVerify, type JWK } from 'jose'

import {
  CATALOG_JWKS_PATH,
  CATALOG_SIGNING_ALGORITHM,
  CATALOG_SIGNING_JWKS_ENV,
  CATALOG_SIGNING_UNAVAILABLE_CODE,
  CatalogResponseError,
  catalogResponseHeaders,
  createCatalogSigning,
  parseCatalogSigningJwks,
  signCatalogEntry,
  signCatalogList,
  type CatalogJwks,
  type CatalogListPage,
  type CatalogSigning,
  type CatalogSigningConfig,
  type AvailableCatalogSigning,
} from './signing'
import {
  createCatalogTestKey,
  createTestCatalogSigning,
  jwksJson,
  privateEntry,
  publicEntry,
  testTs11SchemaMeta,
  TEST_CATALOG_KID,
  TEST_CATALOG_ORIGIN,
} from './test/fixtures'

const FIXED_NOW = 1_767_225_600

function available(signing: CatalogSigning): AvailableCatalogSigning {
  if (!signing.available) {
    throw new Error(`expected a configured signer, got ${signing.code}`)
  }
  return signing
}

function configOrThrow(config: CatalogSigningConfig | null): CatalogSigningConfig {
  if (config === null) {
    throw new Error('expected a catalogue signing configuration')
  }
  return config
}

function listPage(): CatalogListPage {
  return {
    total: 3,
    limit: 2,
    offset: 0,
    data: [testTs11SchemaMeta()],
  }
}

async function verifyWith(
  jwt: string,
  jwks: CatalogJwks,
  options: { readonly issuer?: string } = {},
): Promise<Record<string, unknown>> {
  const verified = await jwtVerify(
    jwt,
    createLocalJWKSet({ keys: jwks.keys as unknown as JWK[] }),
    {
      issuer: options.issuer ?? TEST_CATALOG_ORIGIN,
      algorithms: [CATALOG_SIGNING_ALGORITHM],
    },
  )
  return verified.payload
}

/** Runs an operation expected to reject and returns the thrown value. */
async function rejection(action: () => Promise<unknown>): Promise<unknown> {
  try {
    await action()
  } catch (error) {
    return error
  }
  throw new Error('expected the operation to reject')
}

async function rejectionMessage(action: () => Promise<unknown>): Promise<string> {
  const error = await rejection(action)
  return error instanceof Error ? error.message : String(error)
}

describe('parseCatalogSigningJwks', () => {
  test('treats an absent or blank value as disabled signing', () => {
    expect(parseCatalogSigningJwks(undefined, TEST_CATALOG_ORIGIN)).toBeNull()
    expect(parseCatalogSigningJwks('', TEST_CATALOG_ORIGIN)).toBeNull()
    expect(parseCatalogSigningJwks('   ', TEST_CATALOG_ORIGIN)).toBeNull()
  })

  test('reads one private signing key and binds the issuer to the configured origin', async () => {
    const key = await createCatalogTestKey()
    const config = configOrThrow(
      parseCatalogSigningJwks(jwksJson([privateEntry(key)]), TEST_CATALOG_ORIGIN),
    )

    expect(config.issuer).toBe(TEST_CATALOG_ORIGIN)
    expect(config.publicJwksUrl).toBe(`${TEST_CATALOG_ORIGIN}${CATALOG_JWKS_PATH}`)
    expect(config.signingKeyId).toBe(TEST_CATALOG_KID)
    expect(config.keys).toHaveLength(1)
    expect(config.keys[0]?.private).toBe(true)
  })

  test('accepts public-only rotation keys alongside the one signing key', async () => {
    const signingKey = await createCatalogTestKey('signing-2026-01')
    const previousKey = await createCatalogTestKey('signing-2025-12')
    const config = configOrThrow(
      parseCatalogSigningJwks(
        jwksJson([privateEntry(signingKey), publicEntry(previousKey)]),
        TEST_CATALOG_ORIGIN,
      ),
    )

    expect(config.signingKeyId).toBe('signing-2026-01')
    expect(config.keys.map((key) => key.kid)).toEqual(['signing-2026-01', 'signing-2025-12'])
    expect(config.keys.map((key) => key.private)).toEqual([true, false])
  })

  test('fails explicitly when signing is enabled without a trusted public origin', async () => {
    const key = await createCatalogTestKey()
    expect(() => parseCatalogSigningJwks(jwksJson([privateEntry(key)]), null)).toThrow(
      `invalid ${CATALOG_SIGNING_JWKS_ENV}`,
    )
    expect(() => parseCatalogSigningJwks(jwksJson([privateEntry(key)]), null)).toThrow(
      'PUBLIC_BASE_URL',
    )
  })

  test.each([
    ['malformed JSON', '{"keys":['],
    ['a non-object root', '[]'],
    ['a missing keys array', '{}'],
    ['an empty keys array', '{"keys":[]}'],
    ['a non-object key', '{"keys":["nope"]}'],
  ])('rejects %s', (_label, value) => {
    expect(() => parseCatalogSigningJwks(value, TEST_CATALOG_ORIGIN)).toThrow(
      `invalid ${CATALOG_SIGNING_JWKS_ENV}`,
    )
  })

  test('rejects unsupported algorithms, curves, key uses and private-key counts', async () => {
    const first = await createCatalogTestKey('first')
    const second = await createCatalogTestKey('second')

    const cases: readonly Record<string, unknown>[] = [
      privateEntry(first, { alg: 'RS256' }),
      privateEntry(first, { crv: 'P-384' }),
      privateEntry(first, { kty: 'RSA' }),
      privateEntry(first, { use: 'enc' }),
      privateEntry(first, { key_ops: ['encrypt'] }),
      publicEntry(first, { key_ops: ['sign'] }),
      privateEntry(first, { kid: '' }),
    ]
    for (const entry of cases) {
      expect(() => parseCatalogSigningJwks(jwksJson([entry]), TEST_CATALOG_ORIGIN)).toThrow(
        `invalid ${CATALOG_SIGNING_JWKS_ENV}`,
      )
    }

    expect(() =>
      parseCatalogSigningJwks(jwksJson([publicEntry(first)]), TEST_CATALOG_ORIGIN),
    ).toThrow('exactly one key must carry a private "d" member')
    expect(() =>
      parseCatalogSigningJwks(
        jwksJson([privateEntry(first), privateEntry(second)]),
        TEST_CATALOG_ORIGIN,
      ),
    ).toThrow('exactly one key must carry a private "d" member')
    expect(() =>
      parseCatalogSigningJwks(
        jwksJson([privateEntry(first), publicEntry(first)]),
        TEST_CATALOG_ORIGIN,
      ),
    ).toThrow('duplicate "kid"')
  })

  test('never echoes a key value in a configuration error', async () => {
    const key = await createCatalogTestKey()
    const secretLookingValue = 'SUPERSECRETKEYMATERIAL'
    let message = ''
    try {
      parseCatalogSigningJwks(
        jwksJson([privateEntry(key, { crv: secretLookingValue })]),
        TEST_CATALOG_ORIGIN,
      )
    } catch (error) {
      message = error instanceof Error ? error.message : ''
    }
    expect(message).toContain(`invalid ${CATALOG_SIGNING_JWKS_ENV}`)
    expect(message).not.toContain(secretLookingValue)
  })
})

describe('createCatalogSigning', () => {
  test('returns the typed unavailable result when signing is disabled', async () => {
    const signing = await createCatalogSigning(null)
    expect(signing.available).toBe(false)
    if (signing.available) {
      throw new Error('expected disabled signing')
    }
    expect(signing.code).toBe(CATALOG_SIGNING_UNAVAILABLE_CODE)

    const list = await signCatalogList(signing, listPage())
    expect(list).toEqual({
      kind: 'unavailable',
      code: CATALOG_SIGNING_UNAVAILABLE_CODE,
      message: signing.message,
    })
    const entry = await signCatalogEntry(signing, testTs11SchemaMeta())
    expect(entry.kind).toBe('unavailable')
  })

  test('signs the list envelope with a pinned ES256 header and configured issuer', async () => {
    const { config } = await createTestCatalogSigning()
    const signing = available(await createCatalogSigning(config, { now: () => FIXED_NOW }))

    expect(signing.algorithm).toBe(CATALOG_SIGNING_ALGORITHM)
    expect(signing.keyId).toBe(TEST_CATALOG_KID)
    expect(signing.issuer).toBe(TEST_CATALOG_ORIGIN)
    expect(signing.jkuUrl).toBe(`${TEST_CATALOG_ORIGIN}${CATALOG_JWKS_PATH}`)

    const page = listPage()
    const signed = await signing.signList(page)
    expect(signed.jkuUrl).toBe(signing.jkuUrl)
    expect(decodeProtectedHeader(signed.jwt)).toEqual({
      alg: 'ES256',
      typ: 'JWT',
      kid: TEST_CATALOG_KID,
    })

    const payload = decodeJwt(signed.jwt)
    expect(payload['iss']).toBe(TEST_CATALOG_ORIGIN)
    expect(payload['iat']).toBe(FIXED_NOW)
    expect(payload['data']).toEqual({
      total: 3,
      limit: 2,
      offset: 0,
      data: [testTs11SchemaMeta()],
    })

    const verified = await verifyWith(signed.jwt, signing.publicJwks())
    expect(verified).toEqual(payload)
  })

  test('preserves every TS11 SchemaMeta member, including trustedAuthorities', async () => {
    const { config } = await createTestCatalogSigning()
    const signing = available(await createCatalogSigning(config))
    const schemaMeta = testTs11SchemaMeta()

    const signed = await signing.signEntry(schemaMeta)
    const payload = await verifyWith(signed.jwt, signing.publicJwks())
    expect(payload['data']).toEqual(schemaMeta)

    const data = payload['data'] as Record<string, unknown>
    expect(Array.isArray(data['trustedAuthorities'])).toBe(true)
    expect(data['trustedAuthorities']).toHaveLength(2)
    expect(data['x-future-member']).toEqual({ retained: true })
  })

  test('signs the documented single-entry detail envelope', async () => {
    const { config } = await createTestCatalogSigning()
    const signing = available(await createCatalogSigning(config, { now: () => FIXED_NOW }))
    const schemaMeta = testTs11SchemaMeta()

    const signed = await signing.signEntry(schemaMeta)
    const payload = decodeJwt(signed.jwt)
    expect(Object.keys(payload).sort()).toEqual(['data', 'iat', 'iss'])
    expect(payload['data']).toEqual(schemaMeta)
    expect(payload['iss']).toBe(TEST_CATALOG_ORIGIN)
    expect(payload['iat']).toBe(FIXED_NOW)
  })

  test('ignores a claimed issuer inside the supplied SchemaMeta', async () => {
    const { config } = await createTestCatalogSigning()
    const signing = available(await createCatalogSigning(config, { now: () => FIXED_NOW }))
    const schemaMeta = { ...testTs11SchemaMeta(), iss: 'https://attacker.example' }

    const signed = await signing.signEntry(schemaMeta)
    const payload = decodeJwt(signed.jwt)
    expect(payload['iss']).toBe(TEST_CATALOG_ORIGIN)
    expect((payload['data'] as Record<string, unknown>)['iss']).toBe('https://attacker.example')
  })

  test('publishes a stable kid and identical public JWKS across signer restarts', async () => {
    const { config } = await createTestCatalogSigning()
    const first = available(await createCatalogSigning(config))
    const second = available(await createCatalogSigning(config))

    expect(second.keyId).toBe(first.keyId)
    expect(second.publicJwks()).toEqual(first.publicJwks())
    const firstHeader = decodeProtectedHeader((await first.signEntry(testTs11SchemaMeta())).jwt)
    const secondHeader = decodeProtectedHeader((await second.signEntry(testTs11SchemaMeta())).jwt)
    expect(firstHeader['kid']).toBe(secondHeader['kid'])
  })

  test('publishes only public key material and redacts every private member', async () => {
    const { config, key } = await createTestCatalogSigning()
    const signing = available(await createCatalogSigning(config))
    const jwks = signing.publicJwks()

    expect(jwks.keys).toHaveLength(1)
    expect(jwks.keys[0]).toEqual({
      kty: 'EC',
      crv: 'P-256',
      x: String(key.publicJwk['x']),
      y: String(key.publicJwk['y']),
      kid: TEST_CATALOG_KID,
      alg: 'ES256',
      use: 'sig',
    })
    const serialized = JSON.stringify(jwks)
    expect(serialized).not.toContain(String(key.privateJwk['d']))
    expect(serialized).not.toContain('"d"')
    expect(serialized).not.toContain('private')
  })

  test('publishes previous public keys for rotation overlap', async () => {
    const previous = await createCatalogTestKey('signing-2025-12')
    const { config } = await createTestCatalogSigning({ additionalPublicKeys: [previous] })
    const signing = available(await createCatalogSigning(config))

    const jwks = signing.publicJwks()
    expect(jwks.keys.map((key) => key.kid)).toEqual([TEST_CATALOG_KID, 'signing-2025-12'])
    expect(JSON.stringify(jwks)).not.toContain(String(previous.privateJwk['d']))
    expect(jwks.keys.every((key) => !('d' in key))).toBe(true)

    // A JWT signed with the current key verifies against the full set, which is
    // what a client gets during the rotation window.
    const signed = await signing.signEntry(testTs11SchemaMeta())
    const verified = await verifyWith(signed.jwt, jwks)
    expect(verified['iss']).toBe(TEST_CATALOG_ORIGIN)
  })

  test('rejects a tampered payload and a signature from the wrong key', async () => {
    const { config } = await createTestCatalogSigning()
    const signing = available(await createCatalogSigning(config))
    const signed = await signing.signList(listPage())
    const jwks = signing.publicJwks()

    const [header, payload, signature] = signed.jwt.split('.')
    const decoded = JSON.parse(Buffer.from(payload ?? '', 'base64url').toString('utf8')) as {
      data: { total: number }
    }
    decoded.data.total = 999
    const tampered = `${header ?? ''}.${Buffer.from(JSON.stringify(decoded)).toString('base64url')}.${signature ?? ''}`
    expect(await rejectionMessage(() => verifyWith(tampered, jwks))).not.toBe('')

    const otherKey = await createCatalogTestKey('other-key')
    const otherSigning = available(
      await createCatalogSigning(
        configOrThrow(
          parseCatalogSigningJwks(jwksJson([privateEntry(otherKey)]), TEST_CATALOG_ORIGIN),
        ),
      ),
    )
    expect(
      await rejectionMessage(() => verifyWith(signed.jwt, otherSigning.publicJwks())),
    ).not.toBe('')

    // The wrong JWKS must still reject even when it contains a key with the
    // same kid, because the signature itself is not from that key.
    const sameKidOther = available(
      await createCatalogSigning(
        configOrThrow(
          parseCatalogSigningJwks(
            jwksJson([privateEntry(otherKey, { kid: TEST_CATALOG_KID })]),
            TEST_CATALOG_ORIGIN,
          ),
        ),
      ),
    )
    expect(
      await rejectionMessage(() => verifyWith(signed.jwt, sameKidOther.publicJwks())),
    ).not.toBe('')
  })

  test('refuses an enabled configuration whose private key does not match its public key', async () => {
    const first = await createCatalogTestKey('mismatched')
    const second = await createCatalogTestKey('mismatched-public')
    const config = configOrThrow(
      parseCatalogSigningJwks(
        jwksJson([privateEntry(first, { y: second.publicJwk['y'] })]),
        TEST_CATALOG_ORIGIN,
      ),
    )

    expect(await rejectionMessage(() => createCatalogSigning(config))).toContain(
      `invalid ${CATALOG_SIGNING_JWKS_ENV}`,
    )
  })

  test('rejects invalid list data and an unusable signing clock', async () => {
    const { config } = await createTestCatalogSigning()
    const signing = available(await createCatalogSigning(config))

    expect(
      await rejection(() => signing.signList({ total: -1, limit: 2, offset: 0, data: [] })),
    ).toBeInstanceOf(CatalogResponseError)
    expect(
      await rejection(() => signing.signList({ total: 1, limit: 2.5, offset: 0, data: [] })),
    ).toBeInstanceOf(CatalogResponseError)
    expect(await signing.signList({ total: 1, limit: 1, offset: 0, data: [] })).toBeDefined()

    const brokenClock = available(await createCatalogSigning(config, { now: () => 0 }))
    expect(await rejection(() => brokenClock.signEntry(testTs11SchemaMeta()))).toBeInstanceOf(
      CatalogResponseError,
    )
  })

  test('exposes the configured x-jku-url header independent of any request', async () => {
    const { config } = await createTestCatalogSigning()
    const signing = available(await createCatalogSigning(config))

    expect(catalogResponseHeaders(signing)).toEqual({
      'x-jku-url': `${TEST_CATALOG_ORIGIN}${CATALOG_JWKS_PATH}`,
    })
  })
})
