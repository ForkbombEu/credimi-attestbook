import { describe, expect, test } from 'bun:test'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

import { createCatalogTestKey, jwksJson, privateEntry } from './catalog/test/fixtures'
import {
  DEFAULT_DATABASE_PATH,
  DEFAULT_HOSTNAME,
  DEFAULT_PORT,
  DEFAULT_SCHEMA_SANDBOX_CONCURRENCY,
  DEFAULT_SCHEMA_SANDBOX_MAX_RSS_MB,
  DEFAULT_SCHEMA_SANDBOX_TIMEOUT_MS,
  DEFAULT_VALIDATION_CACHE_MAX_ENTRIES,
  DEFAULT_VALIDATION_CACHE_MAX_MB,
  loadConfig,
  resolveSchemaSandboxTempDir,
} from './config'
import { SANDBOX_TEMP_DIRECTORY_NAME } from './sandbox-temp'

const DEFAULTS = {
  hostname: DEFAULT_HOSTNAME,
  port: DEFAULT_PORT,
  databasePath: DEFAULT_DATABASE_PATH,
  publicBaseUrl: null,
  catalogSigning: null,
  schemaSandboxTimeoutMs: DEFAULT_SCHEMA_SANDBOX_TIMEOUT_MS,
  schemaSandboxMaxRssMb: DEFAULT_SCHEMA_SANDBOX_MAX_RSS_MB,
  schemaSandboxConcurrency: DEFAULT_SCHEMA_SANDBOX_CONCURRENCY,
  schemaSandboxTempDir: join(dirname(resolve(DEFAULT_DATABASE_PATH)), SANDBOX_TEMP_DIRECTORY_NAME),
  validationCacheMaxEntries: DEFAULT_VALIDATION_CACHE_MAX_ENTRIES,
  validationCacheMaxMb: DEFAULT_VALIDATION_CACHE_MAX_MB,
  subscriptionsAllowLoopbackHttp: false,
  subscriptionWebhookSigningKey: null,
  trustListPublisherOrigin: null,
  trustListPublisherAllowLoopbackHttp: false,
}

describe('loadConfig', () => {
  test('uses the documented defaults', () => {
    expect(loadConfig({})).toEqual(DEFAULTS)
  })

  test('reads PORT, HOST, DATABASE_PATH and sandbox overrides', () => {
    expect(
      loadConfig({
        PORT: '8080',
        HOST: '127.0.0.1',
        DATABASE_PATH: '/tmp/attestbook.sqlite',
        PUBLIC_BASE_URL: 'https://attestbook.example',
        SCHEMA_SANDBOX_TIMEOUT_MS: '1500',
        SCHEMA_SANDBOX_MAX_RSS_MB: '128',
        SCHEMA_SANDBOX_CONCURRENCY: '1',
        SANDBOX_TEMP_DIR: '/data/sandbox-scratch',
        VALIDATION_CACHE_MAX_ENTRIES: '8',
        VALIDATION_CACHE_MAX_MB: '4',
      }),
    ).toEqual({
      hostname: '127.0.0.1',
      port: 8080,
      databasePath: '/tmp/attestbook.sqlite',
      publicBaseUrl: 'https://attestbook.example',
      catalogSigning: null,
      schemaSandboxTimeoutMs: 1500,
      schemaSandboxMaxRssMb: 128,
      schemaSandboxConcurrency: 1,
      schemaSandboxTempDir: '/data/sandbox-scratch',
      validationCacheMaxEntries: 8,
      validationCacheMaxMb: 4,
      subscriptionsAllowLoopbackHttp: false,
      subscriptionWebhookSigningKey: null,
      trustListPublisherOrigin: null,
      trustListPublisherAllowLoopbackHttp: false,
    })
  })

  test('enables the test-only subscription loopback opt-in only when asked', () => {
    for (const value of ['1', 'true', 'TRUE', ' true ']) {
      expect(
        loadConfig({ SUBSCRIPTIONS_ALLOW_LOOPBACK_HTTP: value }).subscriptionsAllowLoopbackHttp,
      ).toBe(true)
    }
    for (const value of ['', '0', 'false', '  ']) {
      expect(
        loadConfig({ SUBSCRIPTIONS_ALLOW_LOOPBACK_HTTP: value }).subscriptionsAllowLoopbackHttp,
      ).toBe(false)
    }
    expect(() => loadConfig({ SUBSCRIPTIONS_ALLOW_LOOPBACK_HTTP: 'yes' })).toThrow(
      'invalid SUBSCRIPTIONS_ALLOW_LOOPBACK_HTTP',
    )
  })

  test('reads the configured Publisher suggestion origin', () => {
    expect(
      loadConfig({ TRUST_LIST_PUBLISHER_ORIGIN: 'https://lote.credimi.io/' })
        .trustListPublisherOrigin,
    ).toBe('https://lote.credimi.io')
    expect(loadConfig({ TRUST_LIST_PUBLISHER_ORIGIN: '  ' }).trustListPublisherOrigin).toBeNull()
  })

  test('allows a loopback plain-http Publisher origin only with the test opt-in', () => {
    expect(
      loadConfig({
        TRUST_LIST_PUBLISHER_ORIGIN: 'http://127.0.0.1:3011',
        TRUST_LIST_PUBLISHER_ALLOW_LOOPBACK_HTTP: '1',
      }),
    ).toMatchObject({
      trustListPublisherOrigin: 'http://127.0.0.1:3011',
      trustListPublisherAllowLoopbackHttp: true,
    })
    expect(() => loadConfig({ TRUST_LIST_PUBLISHER_ORIGIN: 'http://127.0.0.1:3011' })).toThrow(
      'invalid TRUST_LIST_PUBLISHER_ORIGIN',
    )
  })

  test.each([
    'ftp://lote.credimi.io',
    'lote.credimi.io',
    'https://lote.credimi.io/api',
    'https://user:secret@lote.credimi.io',
    'https://lote.credimi.io?query=1',
    'https://lote.credimi.io#fragment',
    'http://lote.credimi.io',
    'http://0.0.0.0:3011',
  ])('rejects invalid TRUST_LIST_PUBLISHER_ORIGIN=%p', (value) => {
    expect(() =>
      loadConfig({
        TRUST_LIST_PUBLISHER_ORIGIN: value,
        TRUST_LIST_PUBLISHER_ALLOW_LOOPBACK_HTTP: '1',
      }),
    ).toThrow('invalid TRUST_LIST_PUBLISHER_ORIGIN')
  })

  test('rejects an invalid Publisher loopback opt-in flag', () => {
    expect(() => loadConfig({ TRUST_LIST_PUBLISHER_ALLOW_LOOPBACK_HTTP: 'yes' })).toThrow(
      'invalid TRUST_LIST_PUBLISHER_ALLOW_LOOPBACK_HTTP',
    )
  })

  test('derives the sandbox temporary directory from the database directory', () => {
    expect(loadConfig({ DATABASE_PATH: '/data/attestbook.sqlite' }).schemaSandboxTempDir).toBe(
      join('/data', SANDBOX_TEMP_DIRECTORY_NAME),
    )
    expect(loadConfig({ DATABASE_PATH: 'relative/attestbook.sqlite' }).schemaSandboxTempDir).toBe(
      join(resolve('relative'), SANDBOX_TEMP_DIRECTORY_NAME),
    )
    expect(loadConfig({ DATABASE_PATH: ':memory:' }).schemaSandboxTempDir).toBe(
      join(tmpdir(), SANDBOX_TEMP_DIRECTORY_NAME),
    )
  })

  test('resolves and validates the SANDBOX_TEMP_DIR override', () => {
    expect(
      resolveSchemaSandboxTempDir({ SANDBOX_TEMP_DIR: '/var/tmp/attestbook' }, '/data/db.sqlite'),
    ).toBe('/var/tmp/attestbook')
    expect(
      resolveSchemaSandboxTempDir({ SANDBOX_TEMP_DIR: 'relative/dir' }, '/data/db.sqlite'),
    ).toBe(resolve('relative/dir'))
    expect(resolveSchemaSandboxTempDir({ SANDBOX_TEMP_DIR: '   ' }, '/data/db.sqlite')).toBe(
      join('/data', SANDBOX_TEMP_DIRECTORY_NAME),
    )
    expect(() =>
      resolveSchemaSandboxTempDir({ SANDBOX_TEMP_DIR: 'bad\0path' }, '/data/db.sqlite'),
    ).toThrow('invalid SANDBOX_TEMP_DIR')
  })

  test('falls back to the default hostname for a blank HOST', () => {
    expect(loadConfig({ HOST: '   ' }).hostname).toBe(DEFAULT_HOSTNAME)
  })

  test('reads and validates the trusted public base URL', () => {
    expect(loadConfig({ PUBLIC_BASE_URL: 'https://AttestBook.Example:443/' }).publicBaseUrl).toBe(
      'https://attestbook.example',
    )
    expect(loadConfig({ PUBLIC_BASE_URL: '  ' }).publicBaseUrl).toBeNull()
  })

  test.each([
    'ftp://attestbook.example',
    'attestbook.example',
    '/schemas',
    'https://user:secret@attestbook.example',
    'https://attestbook.example/prefix',
    'https://attestbook.example?query=1',
    'https://attestbook.example#fragment',
    'http://attestbook.example',
    'http://0.0.0.0:3000',
  ])('rejects invalid PUBLIC_BASE_URL=%p', (value) => {
    expect(() => loadConfig({ PUBLIC_BASE_URL: value })).toThrow('invalid PUBLIC_BASE_URL')
  })

  test('allows plain http only for a loopback public base URL', () => {
    expect(loadConfig({ PUBLIC_BASE_URL: 'http://127.0.0.1:3000' }).publicBaseUrl).toBe(
      'http://127.0.0.1:3000',
    )
    expect(loadConfig({ PUBLIC_BASE_URL: 'http://localhost:3000/' }).publicBaseUrl).toBe(
      'http://localhost:3000',
    )
  })

  test('reads a valid webhook signing key and disables delivery without one', () => {
    const raw = Buffer.alloc(32, 7).toString('base64url')
    expect(
      loadConfig({ SUBSCRIPTION_WEBHOOK_SIGNING_KEY: raw }).subscriptionWebhookSigningKey,
    ).toEqual(Buffer.alloc(32, 7))
    expect(
      loadConfig({ SUBSCRIPTION_WEBHOOK_SIGNING_KEY: '  ' }).subscriptionWebhookSigningKey,
    ).toBeNull()
  })

  test('reads catalogue signing keys and derives the issuer from the public origin', async () => {
    const key = await createCatalogTestKey()
    const config = loadConfig({
      PUBLIC_BASE_URL: 'https://catalog.example',
      CATALOG_SIGNING_JWKS: jwksJson([privateEntry(key)]),
    })

    expect(config.catalogSigning?.issuer).toBe('https://catalog.example')
    expect(config.catalogSigning?.publicJwksUrl).toBe(
      'https://catalog.example/api/v1/.well-known/jwks.json',
    )
    expect(config.catalogSigning?.signingKeyId).toBe(key.kid)
    expect(config.catalogSigning?.keys).toHaveLength(1)
  })

  test('fails fast when catalogue signing is enabled without a public origin', async () => {
    const key = await createCatalogTestKey()
    expect(() => loadConfig({ CATALOG_SIGNING_JWKS: jwksJson([privateEntry(key)]) })).toThrow(
      'invalid CATALOG_SIGNING_JWKS: PUBLIC_BASE_URL must be configured',
    )
  })

  test.each([
    'not-a-key',
    'short_key',
    `${Buffer.alloc(16, 1).toString('base64url')}`,
    `${Buffer.alloc(32, 1).toString('base64url')}=`,
    `${Buffer.alloc(32, 1).toString('base64')}+/`,
  ])('rejects a malformed webhook signing key %p', (value) => {
    expect(() => loadConfig({ SUBSCRIPTION_WEBHOOK_SIGNING_KEY: value })).toThrow(
      'invalid SUBSCRIPTION_WEBHOOK_SIGNING_KEY',
    )
  })

  test('falls back to the default database path for a blank DATABASE_PATH', () => {
    expect(loadConfig({ DATABASE_PATH: '   ' }).databasePath).toBe(DEFAULT_DATABASE_PATH)
    expect(loadConfig({ DATABASE_PATH: ':memory:' }).databasePath).toBe(':memory:')
  })

  test('rejects a DATABASE_PATH with a NUL character', () => {
    expect(() => loadConfig({ DATABASE_PATH: 'bad\0path' })).toThrow('invalid DATABASE_PATH')
  })

  test('falls back to sandbox defaults for a blank value', () => {
    expect(loadConfig({ SCHEMA_SANDBOX_TIMEOUT_MS: '   ' })).toEqual(DEFAULTS)
  })

  test.each([
    ['SCHEMA_SANDBOX_TIMEOUT_MS', '0'],
    ['SCHEMA_SANDBOX_TIMEOUT_MS', '-1'],
    ['SCHEMA_SANDBOX_TIMEOUT_MS', '1.5'],
    ['SCHEMA_SANDBOX_TIMEOUT_MS', 'abc'],
    ['SCHEMA_SANDBOX_MAX_RSS_MB', '0'],
    ['SCHEMA_SANDBOX_MAX_RSS_MB', '12.5'],
    ['SCHEMA_SANDBOX_CONCURRENCY', '0'],
    ['SCHEMA_SANDBOX_CONCURRENCY', 'x'],
    ['VALIDATION_CACHE_MAX_ENTRIES', '0'],
    ['VALIDATION_CACHE_MAX_ENTRIES', '2.5'],
    ['VALIDATION_CACHE_MAX_MB', '0'],
    ['VALIDATION_CACHE_MAX_MB', 'x'],
  ])('rejects invalid %s=%p', (name, value) => {
    expect(() => loadConfig({ [name]: value })).toThrow(`invalid ${name}`)
  })

  test.each(['0', '65536', 'abc', '', '3000.5', '-1', '00080'])(
    'rejects invalid PORT=%p',
    (port) => {
      expect(() => loadConfig({ PORT: port })).toThrow('invalid PORT')
    },
  )
})
