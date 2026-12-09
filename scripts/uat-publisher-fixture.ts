#!/usr/bin/env bun
// Disposable Credimi Publisher fixture for the local Trusted List and LoTE
// suggestion UAT (#165).
//
// `scripts/uat-start.sh` starts this file before the application and configures
// `TRUST_LIST_PUBLISHER_ORIGIN` to its loopback origin. It serves only the three
// catalog metadata endpoints the suggestion client reads, with the observed
// summary/detail mismatch: the summary reports zero versions and a null latest
// sequence number for every key, while each detail lists one published version.
//
// A UAT that needs an unreachable Publisher can toggle availability without
// process control:
//
//   curl --fail --request POST http://127.0.0.1:3011/__control/offline
//   curl --fail --request POST http://127.0.0.1:3011/__control/online
//
// Nothing here is part of the production server; both listeners bind loopback
// only, the data is disposable test data, and no real credential is used.

const HOST = '127.0.0.1'
const PORT = Number(process.env.UAT_PUBLISHER_PORT ?? '3011')
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65_535) {
  throw new Error(`invalid UAT_PUBLISHER_PORT "${process.env.UAT_PUBLISHER_PORT ?? ''}"`)
}

interface FixtureList {
  readonly listKey: string
  readonly kind: 'xml' | 'json'
  readonly label: string
  readonly fixture: boolean
}

const LISTS: readonly FixtureList[] = [
  {
    listKey: 'uat_fixture_xml_tl',
    kind: 'xml',
    label: 'UAT Fixture XML Trusted List',
    fixture: false,
  },
  {
    listKey: 'uat_fixture_json_lote',
    kind: 'json',
    label: 'UAT Fixture JSON LoTE',
    fixture: false,
  },
  {
    listKey: 'uat_fixture_broken_tl',
    kind: 'xml',
    label: 'UAT Broken Fixture Trusted List',
    fixture: true,
  },
]

let online = true

function summaryFor(list: FixtureList): Record<string, unknown> {
  return {
    listKey: list.listKey,
    // Deliberately wrong counters: the client must read the detail instead.
    versionCount: 0,
    latestSequenceNumber: null,
    latestIssueDate: '2026-01-01T00:00:00.000Z',
    latestNextUpdate: '2027-01-01T00:00:00.000Z',
    format: list.kind,
    standard: list.kind === 'xml' ? 'TS 119 612' : 'TS 119 602',
  }
}

function detailFor(list: FixtureList): Record<string, unknown> {
  return {
    listKey: list.listKey,
    ...(list.kind === 'xml' ? { standard: 'TS 119 612' } : {}),
    versions: [
      list.kind === 'xml'
        ? {
            sequenceNumber: 1,
            format: 'xml',
            standard: 'TS 119 612',
            issueDate: '2026-01-01T00:00:00.000Z',
            nextUpdateDate: '2027-01-01T00:00:00.000Z',
            signatureValid: true,
            schemaValid: true,
          }
        : {
            sequenceNumber: 1,
            issueDate: '2026-01-01T00:00:00.000Z',
            nextUpdateDate: '2027-01-01T00:00:00.000Z',
            compactJadesSha256: 'a'.repeat(64),
            loteJsonSha256: 'b'.repeat(64),
            signatureValid: true,
            etsiSchemaValid: true,
          },
    ],
  }
}

function manifestFor(list: FixtureList): Record<string, unknown> {
  const fixture = list.fixture
    ? { fixtureMode: 'intentionally-broken', selectedDefects: ['scheme_name_without_territory'] }
    : undefined
  if (list.kind === 'xml') {
    return {
      manifestVersion: 1,
      standard: 'TS 119 612',
      artifactFormat: 'XML / XAdES-B-B',
      listKey: list.listKey,
      sequenceNumber: 1,
      trustedList: { schemeName: list.label },
      ...(fixture === undefined ? {} : { fixture }),
    }
  }
  return {
    manifestVersion: 1,
    listKey: list.listKey,
    sequenceNumber: 1,
    loteType: 'http://uri.etsi.org/19602/LoTEType/EUPIDProvidersList',
    schemeOperatorName: list.label,
    ...(fixture === undefined ? {} : { fixture }),
  }
}

function json(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: { 'cache-control': 'no-store' },
  })
}

const server = Bun.serve({
  hostname: HOST,
  port: PORT,
  fetch(request) {
    const url = new URL(request.url)

    if (url.pathname === '/__control/offline' && request.method === 'POST') {
      online = false
      return json({ status: 'offline' })
    }
    if (url.pathname === '/__control/online' && request.method === 'POST') {
      online = true
      return json({ status: 'online' })
    }
    if (url.pathname === '/__control/status') {
      return json({ status: online ? 'online' : 'offline' })
    }
    if (!online) {
      return json({ error: 'unavailable', message: 'the disposable Publisher fixture is offline' }, 503)
    }

    if (url.pathname === '/api/v1/lists') {
      return json({ lists: LISTS.map(summaryFor) })
    }

    const detail = /^\/api\/v1\/lists\/([^/]+)$/.exec(url.pathname)
    if (detail !== null) {
      const list = LISTS.find((candidate) => candidate.listKey === detail[1])
      return list === undefined ? json({ error: 'not_found' }, 404) : json(detailFor(list))
    }

    const manifest =
      /^\/api\/v1\/lists\/([^/]+)\/versions\/(\d+)\/manifest$/.exec(url.pathname)
    if (manifest !== null) {
      const list = LISTS.find((candidate) => candidate.listKey === manifest[1])
      if (list === undefined || manifest[2] !== '1') {
        return json({ error: 'not_found' }, 404)
      }
      return json(manifestFor(list))
    }

    return json({ error: 'not_found' }, 404)
  },
})

console.log(`disposable Publisher fixture listening on http://${HOST}:${String(server.port)}`)
