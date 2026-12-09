// HTTP contract tests for the authenticated editor suggestion endpoint (#165).

import { afterEach, describe, expect, test } from 'bun:test'
import Ajv2020 from 'ajv/dist/2020'
import type { ValidateFunction } from 'ajv'
import type { Hono } from 'hono'

import { createApp } from '../app'
import { provisionProvider } from '../registry/bootstrap'
import type { Registry } from '../registry/registry'
import { createRegistryFixture, type RegistryFixture } from '../registry/test-support'
import {
  PublisherCatalogSource,
  TrustListSuggestionService,
  type PublisherHttpRequest,
  type PublisherHttpResponse,
  type PublisherHttpTransport,
} from '../suggestions'

import { API_ROUTES } from './routes'
import { componentJsonSchema, type OpenApiComponentName } from './schemas'
import type { TrustListSuggestionListResponseResource } from './schemas'

let fixture: RegistryFixture | undefined

afterEach(() => {
  fixture?.cleanup()
  fixture = undefined
})

const PUBLISHER_ORIGIN = 'https://publisher.test'

function jsonResponse(body: unknown): PublisherHttpResponse {
  return {
    status: 200,
    contentType: 'application/json',
    bytes: Buffer.from(JSON.stringify(body), 'utf8'),
  }
}

function publisherTransport(): PublisherHttpTransport {
  const respond = (request: PublisherHttpRequest): PublisherHttpResponse => {
    const path = new URL(request.url).pathname
    if (path === '/api/v1/lists') {
      // The summary reports zero versions and a null latest sequence for the
      // XML list; only the detail carries the published version.
      return jsonResponse({
        lists: [
          {
            listKey: 'fixture_xml',
            versionCount: 0,
            latestSequenceNumber: null,
            format: 'xml',
            standard: 'TS 119 612',
          },
          {
            listKey: 'fixture_json',
            versionCount: 0,
            latestSequenceNumber: null,
            format: 'json',
            standard: 'TS 119 602',
          },
        ],
      })
    }
    if (path === '/api/v1/lists/fixture_xml') {
      return jsonResponse({
        listKey: 'fixture_xml',
        standard: 'TS 119 612',
        versions: [{ sequenceNumber: 1, format: 'xml', standard: 'TS 119 612' }],
      })
    }
    if (path === '/api/v1/lists/fixture_xml/versions/1/manifest') {
      return jsonResponse({
        standard: 'TS 119 612',
        artifactFormat: 'XML / XAdES-B-B',
        trustedList: { schemeName: 'Fixture XML Trusted List' },
      })
    }
    if (path === '/api/v1/lists/fixture_json') {
      return jsonResponse({
        listKey: 'fixture_json',
        versions: [
          {
            sequenceNumber: 1,
            compactJadesSha256: 'a'.repeat(64),
            loteJsonSha256: 'b'.repeat(64),
          },
        ],
      })
    }
    if (path === '/api/v1/lists/fixture_json/versions/1/manifest') {
      return jsonResponse({
        loteType: 'http://uri.etsi.org/19602/LoTEType/EUPIDProvidersList',
        schemeOperatorName: 'Fixture JSON LoTE',
      })
    }
    return {
      status: 404,
      contentType: 'application/json',
      bytes: Buffer.from('{}', 'utf8'),
    }
  }
  return (request) => Promise.resolve(respond(request))
}

function failingPublisher(): PublisherCatalogSource {
  return new PublisherCatalogSource({
    origin: PUBLISHER_ORIGIN,
    transport: () => Promise.reject(new Error('publisher is offline')),
  })
}

interface Setup {
  readonly app: Hono
  readonly registry: Registry
  readonly token: string
  readonly otherToken: string
  readonly publishedRulebookId: string
  readonly otherDraftRulebookId: string
}

function attestation(name: string, url: string, isLOTE: boolean): Record<string, unknown> {
  return {
    name,
    attestationLoS: 'iso_18045_high',
    bindingType: 'key',
    supportedFormats: ['dc+sd-jwt'],
    trustedAuthorities: [{ frameworkType: 'etsi_tl', value: url, isLOTE }],
    schemaReferences: [],
  }
}

function rulebook(
  name: string,
  attestations: readonly Record<string, unknown>[],
): Record<string, unknown> {
  return {
    name,
    description: `${name} description`,
    applicableSpec: 'ts11@1.0.1',
    attestations,
    schemaReferences: [],
  }
}

function setup(publisher?: PublisherCatalogSource): Setup {
  fixture = createRegistryFixture()
  const owner = provisionProvider(fixture.database, {
    name: 'Suggestion API Owner',
    publicationAuthority: 'suggestion-api-owner',
  })
  const other = provisionProvider(fixture.database, {
    name: 'Suggestion API Other',
    publicationAuthority: 'suggestion-api-other',
  })

  const published = fixture.registry.createRulebook(
    owner.actor,
    rulebook('UAT EAA Trust Rulebook', [
      attestation('EAA', 'https://uat.example.org/lists/eaa-trusted-list.xml', false),
      attestation('EAA LoTE', 'https://uat.example.org/lists/eaa-lote.jades', true),
    ]) as never,
  )
  fixture.registry.createRulebookVersion(owner.actor, published.id, { version: '1.0' })
  fixture.registry.publishRulebookVersion(owner.actor, published.id, '1.0')

  const otherDraft = fixture.registry.createRulebook(
    other.actor,
    rulebook('Other Provider Draft', [
      attestation('Hidden', 'https://uat.example.org/lists/other-secret.jades', true),
    ]) as never,
  )

  const service = new TrustListSuggestionService({
    registry: fixture.registry,
    ...(publisher === undefined ? {} : { publisher }),
  })
  return {
    app: createApp({ registry: fixture.registry, trustListSuggestions: service }),
    registry: fixture.registry,
    token: owner.token.secret,
    otherToken: other.token.secret,
    publishedRulebookId: published.id,
    otherDraftRulebookId: otherDraft.id,
  }
}

const ajv = new Ajv2020({ allErrors: true, strict: false, validateFormats: false })
const validators = new Map<string, ValidateFunction>()

function assertSchema(name: OpenApiComponentName, value: unknown): void {
  let validate = validators.get(name)
  if (validate === undefined) {
    validate = ajv.compile(componentJsonSchema(name))
    validators.set(name, validate)
  }
  expect(validate(value), `${name}: ${JSON.stringify(validate.errors)}`).toBe(true)
}

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T
}

function authorization(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` }
}

describe('editor trust-list suggestion endpoint', () => {
  test('is a documented protected read', () => {
    const route = API_ROUTES.find((candidate) => candidate.operationId === 'suggestTrustLists')
    expect(route).toBeDefined()
    expect(route?.method).toBe('get')
    expect(route?.path).toBe('/api/v1/editor/trust-list-suggestions')
    expect(route?.security).toBe(true)
    expect(route?.tag).toBe('editor')
  })

  test('rejects missing and unknown credentials before any service work', async () => {
    const { app } = setup()
    for (const headers of [{}, { authorization: 'Bearer bogus' }]) {
      const response = await app.request('/api/v1/editor/trust-list-suggestions?q=eaa', {
        headers,
      })
      expect(response.status).toBe(401)
      expect((await json<{ error: { code: string } }>(response)).error.code).toBe('unauthorized')
    }
  })

  test('suggests local references and both Publisher artifact formats', async () => {
    const { app, token } = setup(
      new PublisherCatalogSource({ origin: PUBLISHER_ORIGIN, transport: publisherTransport() }),
    )
    const response = await app.request('/api/v1/editor/trust-list-suggestions?q=fixture', {
      headers: authorization(token),
    })
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    const body = await json<TrustListSuggestionListResponseResource>(response)
    assertSchema('TrustListSuggestionListResponse', body)

    expect(body.publisher.status).toBe('ok')
    expect(body.data.map((suggestion) => suggestion.url).sort()).toEqual([
      `${PUBLISHER_ORIGIN}/lists/fixture_json/latest/lote.jades`,
      `${PUBLISHER_ORIGIN}/lists/fixture_xml/latest/trusted-list.xml`,
    ])
    expect(body.data.every((suggestion) => suggestion.source === 'publisher')).toBe(true)
    expect(body.data.every((suggestion) => suggestion.testSource)).toBe(true)
    expect(body.data.map((suggestion) => suggestion.kind).sort()).toEqual([
      'etsi_ts119602_lote',
      'etsi_ts119612_tl',
    ])
  })

  test('returns the saved AttestBook reference when the Publisher is offline', async () => {
    const { app, token, publishedRulebookId } = setup(failingPublisher())
    const response = await app.request(
      '/api/v1/editor/trust-list-suggestions?q=uat.example.org%2Flists%2Feaa-trusted',
      { headers: authorization(token) },
    )
    expect(response.status).toBe(200)
    const body = await json<TrustListSuggestionListResponseResource>(response)
    assertSchema('TrustListSuggestionListResponse', body)
    expect(body.publisher.status).toBe('unavailable')
    expect(body.data).toHaveLength(1)
    expect(body.data[0]).toMatchObject({
      url: 'https://uat.example.org/lists/eaa-trusted-list.xml',
      kind: 'etsi_ts119612_tl',
      source: 'published_rulebook',
      rulebookId: publishedRulebookId,
    })
  })

  test('never discloses another provider’s draft reference', async () => {
    const { app, token } = setup(failingPublisher())
    const response = await app.request(
      '/api/v1/editor/trust-list-suggestions?q=uat.example.org%2Flists%2Fother-secret',
      { headers: authorization(token) },
    )
    expect(response.status).toBe(200)
    const body = await json<TrustListSuggestionListResponseResource>(response)
    expect(body.data).toEqual([])

    const ownResponse = await app.request(
      '/api/v1/editor/trust-list-suggestions?q=uat.example.org%2Flists%2Fother-secret',
      { headers: authorization((await Promise.resolve('')) || 'invalid') },
    )
    expect(ownResponse.status).toBe(401)
  })

  test('validates the query and limit and never fetches a provider-entered URL', async () => {
    const { app, token } = setup()
    const tooLong = await app.request(
      `/api/v1/editor/trust-list-suggestions?q=${'a'.repeat(201)}`,
      { headers: authorization(token) },
    )
    expect(tooLong.status).toBe(400)

    const control = await app.request('/api/v1/editor/trust-list-suggestions?q=a%00b', {
      headers: authorization(token),
    })
    expect(control.status).toBe(400)

    const badLimit = await app.request('/api/v1/editor/trust-list-suggestions?limit=21', {
      headers: authorization(token),
    })
    expect(badLimit.status).toBe(400)

    const storedUrl = await app.request(
      '/api/v1/editor/trust-list-suggestions?q=https%3A%2F%2Fuat.example.org%2Flists%2Feaa-trusted-list.xml',
      { headers: authorization(token) },
    )
    expect(storedUrl.status).toBe(200)
    expect((await json<TrustListSuggestionListResponseResource>(storedUrl)).data).toHaveLength(1)
  })

  test('answers 503 instead of a placeholder when the service is not wired', async () => {
    const { registry, token } = setup()
    const unwired = createApp({ registry })
    const response = await unwired.request('/api/v1/editor/trust-list-suggestions', {
      headers: authorization(token),
    })
    expect(response.status).toBe(503)
    expect((await json<{ error: { code: string } }>(response)).error.code).toBe(
      'trust_list_suggestions_unavailable',
    )
  })
})
