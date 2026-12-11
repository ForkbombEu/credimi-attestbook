// Real bounded HTTP transport tests for the Publisher suggestion source (#165).
//
// Every server here binds a disposable literal loopback port; the suite makes
// no request beyond loopback. These cases exercise the controls the injected
// transport in `publisher.test.ts` deliberately bypasses: redirect refusal, the
// streamed byte cap, the wall-clock timeout (before and after the headers), the
// typed non-2xx mapping and connection failure.

import { afterEach, describe, expect, test } from 'bun:test'
import type { Server } from 'bun'

import { provisionProvider } from '../registry/bootstrap'
import { createRegistryFixture, type RegistryFixture } from '../registry/test-support'

import {
  PublisherCatalogSource,
  createDefaultPublisherTransport,
  type PublisherHttpRequest,
  type PublisherHttpResponse,
} from './publisher'
import { TrustListSuggestionService } from './service'

const servers: Server<unknown>[] = []
let fixture: RegistryFixture | undefined

afterEach(() => {
  for (const server of servers.splice(0)) {
    void server.stop(true)
  }
  fixture?.cleanup()
  fixture = undefined
})

interface RunningServer {
  readonly port: number
  readonly paths: readonly string[]
}

function startServer(handler: (request: Request) => Response | Promise<Response>): RunningServer {
  const paths: string[] = []
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      paths.push(new URL(request.url).pathname)
      return handler(request)
    },
  })
  servers.push(server)
  if (server.port === undefined) {
    throw new Error('the disposable test server has no port')
  }
  return { port: server.port, paths }
}

function requestFor(
  port: number,
  path: string,
  overrides: Partial<PublisherHttpRequest> = {},
): PublisherHttpRequest {
  return {
    url: `http://127.0.0.1:${String(port)}${path}`,
    timeoutMs: 2_000,
    maxBytes: 256 * 1024,
    ...overrides,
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

describe('createDefaultPublisherTransport', () => {
  test('returns the bounded bytes and status of a JSON response', async () => {
    const body = JSON.stringify({ lists: [] })
    const { port } = startServer(
      () =>
        new Response(body, {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    )
    const response: PublisherHttpResponse = await createDefaultPublisherTransport()(
      requestFor(port, '/ok'),
    )
    expect(response.status).toBe(200)
    expect(response.contentType).toContain('application/json')
    expect(Buffer.from(response.bytes).toString('utf8')).toBe(body)
  })

  test('refuses a redirect instead of following it', async () => {
    const { port, paths } = startServer(
      () =>
        new Response(null, {
          status: 302,
          headers: { location: 'http://169.254.169.254/latest/meta-data' },
        }),
    )
    expect(
      await rejectionOf(createDefaultPublisherTransport()(requestFor(port, '/redirect'))),
    ).toMatchObject({ reason: 'unexpected_redirect' })
    // The only request the server saw is the original path.
    expect(paths).toEqual(['/redirect'])
  })

  test('caps a streamed body at maxBytes', async () => {
    const { port } = startServer(() => {
      const chunk = new Uint8Array(16 * 1024)
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            for (let index = 0; index < 40; index += 1) {
              controller.enqueue(chunk)
            }
            controller.close()
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    })
    expect(
      await rejectionOf(
        createDefaultPublisherTransport()(requestFor(port, '/big', { maxBytes: 256 * 1024 })),
      ),
    ).toMatchObject({ reason: 'response_too_large' })
  })

  test('times out before the headers arrive', async () => {
    const { port } = startServer(async () => {
      await Bun.sleep(3_000)
      return Response.json({ lists: [] })
    })
    const started = performance.now()
    expect(
      await rejectionOf(
        createDefaultPublisherTransport()(requestFor(port, '/stall-headers', { timeoutMs: 200 })),
      ),
    ).toMatchObject({ reason: 'timeout' })
    expect(performance.now() - started).toBeLessThan(1_500)
  })

  test('times out after the headers when the body stalls', async () => {
    const { port } = startServer(
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            async start(controller) {
              controller.enqueue(new TextEncoder().encode('{'))
              await Bun.sleep(3_000)
              controller.close()
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    )
    const started = performance.now()
    expect(
      await rejectionOf(
        createDefaultPublisherTransport()(requestFor(port, '/stall-body', { timeoutMs: 200 })),
      ),
    ).toMatchObject({ reason: 'timeout' })
    expect(performance.now() - started).toBeLessThan(1_500)
  })

  test('maps a non-2xx response to a typed status failure', async () => {
    const { port } = startServer(() => Response.json({ error: 'not_found' }, { status: 404 }))
    expect(
      await rejectionOf(createDefaultPublisherTransport()(requestFor(port, '/missing'))),
    ).toMatchObject({ reason: 'unexpected_status', status: 404 })
  })

  test('reports a closed port as unreachable', async () => {
    const { port } = startServer(() => Response.json({ lists: [] }))
    // The port was bound and released before the request, so no catalogue
    // endpoint is reachable there.
    const running = servers.pop()
    await running?.stop(true)
    expect(
      await rejectionOf(createDefaultPublisherTransport()(requestFor(port, '/api/v1/lists'))),
    ).toMatchObject({ reason: 'not_reachable' })
  })

  test('reads only the documented list, detail and manifest endpoints', async () => {
    const { port, paths } = startServer((request) => {
      const path = new URL(request.url).pathname
      if (path === '/api/v1/lists') {
        return Response.json({
          lists: [{ listKey: 'fixture_xml', versionCount: 0, latestSequenceNumber: null }],
        })
      }
      if (path === '/api/v1/lists/fixture_xml') {
        return Response.json({
          listKey: 'fixture_xml',
          standard: 'TS 119 612',
          versions: [{ sequenceNumber: 1, format: 'xml' }],
        })
      }
      if (path === '/api/v1/lists/fixture_xml/versions/1/manifest') {
        return Response.json({
          standard: 'TS 119 612',
          artifactFormat: 'XML / XAdES-B-B',
          trustedList: { schemeName: 'Disposable XML Trusted List' },
        })
      }
      return Response.json({ error: 'not_found' }, { status: 404 })
    })
    const catalog = new PublisherCatalogSource({
      origin: `http://127.0.0.1:${String(port)}`,
      transport: createDefaultPublisherTransport(),
    })
    const suggestions = await catalog.list()

    expect(suggestions).toHaveLength(1)
    expect(suggestions[0]).toMatchObject({
      label: 'Disposable XML Trusted List',
      url: `http://127.0.0.1:${String(port)}/lists/fixture_xml/latest/trusted-list.xml`,
      kind: 'etsi_ts119612_tl',
      source: 'publisher',
      testSource: true,
      fixture: false,
    })
    expect(paths).toEqual([
      '/api/v1/lists',
      '/api/v1/lists/fixture_xml',
      '/api/v1/lists/fixture_xml/versions/1/manifest',
    ])
  })

  test('a slow default-transport Publisher degrades to local suggestions', async () => {
    fixture = createRegistryFixture()
    const owner = provisionProvider(fixture.database, {
      name: 'Slow Publisher Fallback Provider',
      publicationAuthority: 'slow-publisher-fallback',
    })
    const rulebook = fixture.registry.createRulebook(owner.actor, {
      name: 'Local Fallback Rulebook',
      description: 'Published reference that survives a slow Publisher',
      applicableSpec: 'ts11@1.0.1',
      attestations: [
        {
          name: 'EAA',
          attestationLoS: 'iso_18045_high',
          bindingType: 'key',
          supportedFormats: ['dc+sd-jwt'],
          trustedAuthorities: [
            {
              frameworkType: 'etsi_tl',
              value: 'https://lists.example/local-fallback.xml',
              isLOTE: false,
            },
          ],
        },
      ],
    })
    fixture.registry.createRulebookVersion(owner.actor, rulebook.id, { version: '1.0' })
    fixture.registry.publishRulebookVersion(owner.actor, rulebook.id, '1.0')

    const { port } = startServer(async () => {
      await Bun.sleep(3_000)
      return Response.json({ lists: [] })
    })
    const publisher = new PublisherCatalogSource({
      origin: `http://127.0.0.1:${String(port)}`,
      transport: createDefaultPublisherTransport(),
      requestTimeoutMs: 200,
      totalTimeoutMs: 400,
    })
    const service = new TrustListSuggestionService({ registry: fixture.registry, publisher })

    const started = performance.now()
    const result = await service.suggest(owner.actor, { query: '', limit: 10 })
    expect(performance.now() - started).toBeLessThan(1_500)
    expect(result.publisherStatus).toBe('unavailable')
    expect(result.suggestions.map((suggestion) => suggestion.url)).toContain(
      'https://lists.example/local-fallback.xml',
    )
  })
})
