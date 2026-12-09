// Bounded Publisher catalog reads for editor suggestions (#165).
//
// Every case uses an injected transport, so the suite never depends on the
// live Publisher. The fixtures reproduce the observed contract: the summary
// reports XML lists with zero versions and a null latest sequence number while
// the detail identifies the standard and lists the published versions.

import { describe, expect, test } from 'bun:test'

import {
  DEFAULT_PUBLISHER_MAX_RESPONSE_BYTES,
  PublisherCatalogSource,
  PublisherUnavailableError,
  parsePublisherOrigin,
  type PublisherHttpRequest,
  type PublisherHttpResponse,
  type PublisherHttpTransport,
} from './publisher'

const ORIGIN = 'https://publisher.test'

function jsonResponse(body: unknown): PublisherHttpResponse {
  return {
    status: 200,
    contentType: 'application/json',
    bytes: Buffer.from(JSON.stringify(body), 'utf8'),
  }
}

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise
  } catch (error) {
    return error
  }
  throw new Error('expected the Promise to reject')
}

function routeFixture(routes: Readonly<Record<string, unknown>>): {
  readonly transport: PublisherHttpTransport
  readonly calls: string[]
} {
  const calls: string[] = []
  const respond = (request: PublisherHttpRequest): PublisherHttpResponse => {
    calls.push(request.url)
    const path = new URL(request.url).pathname
    if (!(path in routes)) {
      return {
        status: 404,
        contentType: 'application/json',
        bytes: Buffer.from('{}', 'utf8'),
      }
    }
    return jsonResponse(routes[path])
  }
  return { calls, transport: (request) => Promise.resolve(respond(request)) }
}

const XML_SUMMARY = {
  listKey: 'uat_fixture_xml',
  versionCount: 0,
  latestSequenceNumber: null,
  format: 'xml',
  standard: 'TS 119 612',
}

const XML_DETAIL = {
  listKey: 'uat_fixture_xml',
  standard: 'TS 119 612',
  versions: [{ sequenceNumber: 1, format: 'xml', standard: 'TS 119 612' }],
}

const XML_MANIFEST = {
  manifestVersion: 1,
  standard: 'TS 119 612',
  artifactFormat: 'XML / XAdES-B-B',
  listKey: 'uat_fixture_xml',
  sequenceNumber: 1,
  trustedList: { schemeName: 'UAT XML Trusted List' },
}

const LOTE_SUMMARY = {
  listKey: 'uat_fixture_json',
  versionCount: 0,
  latestSequenceNumber: null,
  format: 'json',
  standard: 'TS 119 602',
}

const LOTE_DETAIL = {
  listKey: 'uat_fixture_json',
  versions: [
    {
      sequenceNumber: 2,
      compactJadesSha256: 'a'.repeat(64),
      loteJsonSha256: 'b'.repeat(64),
      signatureValid: true,
    },
  ],
}

const LOTE_MANIFEST = {
  manifestVersion: 1,
  listKey: 'uat_fixture_json',
  sequenceNumber: 2,
  loteType: 'http://uri.etsi.org/19602/LoTEType/EUPIDProvidersList',
  schemeOperatorName: 'UAT JSON LoTE',
}

function source(
  transport: PublisherHttpTransport,
  overrides: Partial<ConstructorParameters<typeof PublisherCatalogSource>[0]> = {},
): PublisherCatalogSource {
  return new PublisherCatalogSource({
    origin: ORIGIN,
    transport,
    now: () => 1_000,
    cacheTtlMs: 60_000,
    failureCacheTtlMs: 1_000,
    ...overrides,
  })
}

describe('parsePublisherOrigin', () => {
  test('accepts an https origin and normalizes a trailing slash', () => {
    expect(parsePublisherOrigin('https://lote.credimi.io/', { allowLoopbackHttp: false })).toBe(
      'https://lote.credimi.io',
    )
    expect(parsePublisherOrigin('  ', { allowLoopbackHttp: false })).toBeNull()
  })

  test('rejects unsafe or multi-segment origins', () => {
    for (const raw of [
      'ftp://publisher.test',
      'http://publisher.test',
      'https://publisher.test/api',
      'https://user:secret@publisher.test',
      'https://publisher.test?x=1',
      'https://publisher.test#x',
      'http://0.0.0.0:3011',
    ]) {
      expect(() => parsePublisherOrigin(raw, { allowLoopbackHttp: true })).toThrow(
        'invalid TRUST_LIST_PUBLISHER_ORIGIN',
      )
    }
  })
})

describe('PublisherCatalogSource', () => {
  test('discovers an XML list from detail despite a zero-count summary', async () => {
    const { transport, calls } = routeFixture({
      '/api/v1/lists': { lists: [XML_SUMMARY] },
      '/api/v1/lists/uat_fixture_xml': XML_DETAIL,
      '/api/v1/lists/uat_fixture_xml/versions/1/manifest': XML_MANIFEST,
    })
    const suggestions = await source(transport).list()

    expect(suggestions).toEqual([
      {
        label: 'UAT XML Trusted List',
        url: `${ORIGIN}/lists/uat_fixture_xml/latest/trusted-list.xml`,
        kind: 'etsi_ts119612_tl',
        source: 'publisher',
        testSource: true,
        fixture: false,
      },
    ])
    expect(calls).toHaveLength(3)
    // The detail response, not the summary, supplied the version.
    expect(calls).toContain(`${ORIGIN}/api/v1/lists/uat_fixture_xml`)
  })

  test('discovers a signed JSON LoTE and uses the latest JAdES URL', async () => {
    const { transport } = routeFixture({
      '/api/v1/lists': { lists: [LOTE_SUMMARY] },
      '/api/v1/lists/uat_fixture_json': LOTE_DETAIL,
      '/api/v1/lists/uat_fixture_json/versions/2/manifest': LOTE_MANIFEST,
    })
    const suggestions = await source(transport).list()

    expect(suggestions).toHaveLength(1)
    expect(suggestions[0]).toMatchObject({
      label: 'UAT JSON LoTE',
      url: `${ORIGIN}/lists/uat_fixture_json/latest/lote.jades`,
      kind: 'etsi_ts119602_lote',
      source: 'publisher',
      testSource: true,
      fixture: false,
    })
  })

  test('labels an intentionally broken publication as a fixture', async () => {
    const { transport } = routeFixture({
      '/api/v1/lists': { lists: [XML_SUMMARY] },
      '/api/v1/lists/uat_fixture_xml': XML_DETAIL,
      '/api/v1/lists/uat_fixture_xml/versions/1/manifest': {
        ...XML_MANIFEST,
        fixture: { fixtureMode: 'intentionally-broken', selectedDefects: ['x'] },
      },
    })
    const [suggestion] = await source(transport).list()
    expect(suggestion?.fixture).toBe(true)
    expect(suggestion?.label).toBe('UAT XML Trusted List (test fixture)')
  })

  test('leaves out an unsupported pilot profile and an ambiguous key', async () => {
    const { transport } = routeFixture({
      '/api/v1/lists': {
        lists: [
          { ...XML_SUMMARY, publicationProfile: 'pilot' },
          { ...LOTE_SUMMARY, listKey: 'mixed' },
        ],
      },
      '/api/v1/lists/uat_fixture_xml': { ...XML_DETAIL, publicationProfile: 'pilot' },
      '/api/v1/lists/mixed': {
        listKey: 'mixed',
        standard: 'TS 119 612',
        versions: [{ sequenceNumber: 1, format: 'json', compactJadesSha256: 'a'.repeat(64) }],
      },
      '/api/v1/lists/mixed/versions/1/manifest': { loteType: 'x' },
    })
    expect(await source(transport).list()).toEqual([])
  })

  test('skips a missing list detail without failing the catalog', async () => {
    const { transport } = routeFixture({
      '/api/v1/lists': { lists: [XML_SUMMARY] },
    })
    expect(await source(transport).list()).toEqual([])
  })

  test('reports an unreachable or malformed summary as unavailable', async () => {
    const unreachable: PublisherHttpTransport = () =>
      Promise.reject(new PublisherUnavailableError('not_reachable', 'down'))
    expect(await rejectionOf(source(unreachable).list())).toBeInstanceOf(PublisherUnavailableError)

    const malformed = source(() =>
      Promise.resolve({
        status: 200,
        contentType: 'application/json',
        bytes: Buffer.from('{not json', 'utf8'),
      }),
    )
    expect(await rejectionOf(malformed.list())).toMatchObject({ reason: 'malformed_response' })
  })

  test('rejects a non-JSON or oversized summary', async () => {
    const html = source(() =>
      Promise.resolve({
        status: 200,
        contentType: 'text/html',
        bytes: Buffer.from('<html></html>', 'utf8'),
      }),
    )
    expect(await rejectionOf(html.list())).toMatchObject({
      reason: 'unsupported_content_type',
    })

    const oversized = source(() =>
      Promise.resolve({
        status: 200,
        contentType: 'application/json',
        bytes: new Uint8Array(DEFAULT_PUBLISHER_MAX_RESPONSE_BYTES + 1),
      }),
    )
    expect(await rejectionOf(oversized.list())).toMatchObject({ reason: 'response_too_large' })
  })

  test('caches a successful catalog so a keystroke does not hit the network', async () => {
    const { transport, calls } = routeFixture({
      '/api/v1/lists': { lists: [XML_SUMMARY] },
      '/api/v1/lists/uat_fixture_xml': XML_DETAIL,
      '/api/v1/lists/uat_fixture_xml/versions/1/manifest': XML_MANIFEST,
    })
    const catalog = source(transport)
    await catalog.list()
    const callsAfterFirst = calls.length
    await catalog.list()
    await catalog.list()
    expect(calls).toHaveLength(callsAfterFirst)
  })

  test('bounds the number of keys and validates list-key path segments', async () => {
    const lists = Array.from({ length: 5 }, (_, index) => ({
      ...XML_SUMMARY,
      listKey: `list_${String(index)}`,
    }))
    lists.push({ ...XML_SUMMARY, listKey: '../escape' })
    const { transport, calls } = routeFixture({
      '/api/v1/lists': { lists },
    })
    const suggestions = await source(transport, { maxLists: 2 }).list()
    expect(suggestions).toEqual([])
    // Only the first two safe keys were read; the unsafe key is dropped.
    expect(calls).toHaveLength(3)
    expect(calls.slice(1)).toEqual([
      `${ORIGIN}/api/v1/lists/list_0`,
      `${ORIGIN}/api/v1/lists/list_1`,
    ])
  })

  test('shares one in-flight refresh between concurrent callers', async () => {
    let releases = 0
    const transport: PublisherHttpTransport = async (request: PublisherHttpRequest) => {
      const path = new URL(request.url).pathname
      if (path === '/api/v1/lists') {
        releases += 1
        await Bun.sleep(10)
        return jsonResponse({ lists: [] })
      }
      return jsonResponse({})
    }
    const catalog = source(transport)
    await Promise.all([catalog.list(), catalog.list(), catalog.list()])
    expect(releases).toBe(1)
  })

  test('does not cache a failure beyond its short negative TTL', async () => {
    let fail = true
    let attempt = 0
    const transport: PublisherHttpTransport = () => {
      attempt += 1
      return fail
        ? Promise.reject(new PublisherUnavailableError('not_reachable', 'down'))
        : Promise.resolve(jsonResponse({ lists: [] }))
    }
    let now = 1_000
    const catalog = new PublisherCatalogSource({
      origin: ORIGIN,
      transport,
      now: () => now,
      cacheTtlMs: 60_000,
      failureCacheTtlMs: 5_000,
    })

    expect(await rejectionOf(catalog.list())).toBeInstanceOf(PublisherUnavailableError)
    expect(await rejectionOf(catalog.list())).toBeInstanceOf(PublisherUnavailableError)
    expect(attempt).toBe(1)

    fail = false
    now += 5_001
    expect(await catalog.list()).toEqual([])
    expect(attempt).toBe(2)
  })
})
