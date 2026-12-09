// HTTP integration tests for the signed TS11 catalogue list/detail reads (#170).
//
// Every test uses a real temporary SQLite registry, the real projection and the
// real response signer. The response JWT is verified with exactly the public
// JWKS the application advertises in `x-jku-url`, so the tests exercise the
// independent-client path rather than trusting the in-memory signer object.

import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { createLocalJWKSet, jwtVerify, type JWK } from 'jose'
import type { Hono } from 'hono'

import { createApp } from '../app'
import {
  CATALOG_JWKS_PATH,
  CATALOG_SIGNING_UNAVAILABLE_CODE,
  createCatalogSigning,
  type AvailableCatalogSigning,
  type CatalogJwks,
} from '../catalog'
import {
  createTestCatalogSigning,
  TEST_CATALOG_KID,
  TEST_CATALOG_ORIGIN,
} from '../catalog/test/fixtures'
import { provisionProvider } from '../registry/bootstrap'
import type { Registry } from '../registry/registry'
import { createRegistryFixture, type RegistryFixture } from '../registry/test-support'
import type { ProvisionedProvider, TrustAuthorityInput } from '../registry/types'

import type { ErrorEnvelope } from './errors'
import { buildOpenApiDocument } from './openapi'

const PUBLIC_BASE_URL = 'https://attestbook.example'
const FIXED_NOW = 1_767_225_600

const TL = 'https://lists.example.org/tl.xml'
const LOTE = 'https://lists.example.org/lote.jws'
const FEDERATION = 'https://federation.example.org/entities/issuer'
const AKI = 'AAECAwQFBgcICQoLDA0ODw'
const SRI = 'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU='

interface AttestationSpec {
  readonly name: string
  readonly attestationLoS: string
  readonly bindingType: string
  readonly supportedFormats: readonly string[]
  readonly trustedAuthorities?: readonly TrustAuthorityInput[]
  readonly schemaReferences: readonly {
    readonly formatIdentifier: string
    readonly uri: string
    readonly integrity?: string
  }[]
}

interface PublishedFixture {
  readonly rulebookId: string
  readonly schemaId: string
  readonly rulebookURI: string
}

interface Setup {
  readonly app: Hono
  readonly registry: Registry
  readonly fixture: RegistryFixture
  readonly owner: ProvisionedProvider
  readonly signing: AvailableCatalogSigning
}

let current: Setup | undefined

beforeEach(async () => {
  const fixture = createRegistryFixture()
  const { config } = await createTestCatalogSigning()
  const signing = await createCatalogSigning(config, { now: () => FIXED_NOW })
  if (!signing.available) {
    throw new Error('expected the catalogue test signer to be available')
  }
  const owner = provisionProvider(fixture.database, {
    name: 'Catalogue Test Provider',
    publicationAuthority: 'catalogue-test-provider',
  })
  current = {
    fixture,
    registry: fixture.registry,
    owner,
    signing,
    app: createApp({
      registry: fixture.registry,
      catalogSigning: signing,
      publicBaseUrl: PUBLIC_BASE_URL,
    }),
  }
})

afterEach(() => {
  current?.fixture.cleanup()
  current = undefined
})

function setup(): Setup {
  if (current === undefined) {
    throw new Error('catalogue test fixture is not initialized')
  }
  return current
}

function sourceUrl(name: string): string {
  return `https://issuer.example.org/rulebooks/${name.toLowerCase().replaceAll(' ', '-')}`
}

/** Publishes one rulebook with one attestation type and returns its schema UUID. */
function publish(spec: AttestationSpec, version = '1.0.0'): PublishedFixture {
  const { registry, owner } = setup()
  const rulebookURI = sourceUrl(spec.name)
  const rulebook = registry.createRulebook(owner.actor, {
    name: `${spec.name} Rulebook`,
    description: 'Disposable catalogue test rulebook.',
    sourceUrl: rulebookURI,
    applicableSpec: 'ts11@1.0.1',
    attestations: [
      {
        name: spec.name,
        attestationLoS: spec.attestationLoS,
        bindingType: spec.bindingType,
        supportedFormats: [...spec.supportedFormats],
        ...(spec.trustedAuthorities === undefined
          ? {}
          : { trustedAuthorities: [...spec.trustedAuthorities] }),
        schemaReferences: [...spec.schemaReferences],
      },
    ],
  })
  const attestation = registry
    .listAttestations(rulebook.id)
    .find((candidate) => candidate.name === spec.name)
  if (attestation === undefined) {
    throw new Error('expected the created attestation type')
  }
  registry.createRulebookVersion(owner.actor, rulebook.id, { version })
  registry.publishRulebookVersion(owner.actor, rulebook.id, version)
  return { rulebookId: rulebook.id, schemaId: attestation.id, rulebookURI }
}

const PID: AttestationSpec = {
  name: 'Person Identification Data',
  attestationLoS: 'iso_18045_high',
  bindingType: 'key',
  supportedFormats: ['dc+sd-jwt'],
  trustedAuthorities: [
    { frameworkType: 'etsi_tl', value: TL, isLOTE: false },
    { frameworkType: 'openid_federation', value: FEDERATION },
  ],
  schemaReferences: [
    {
      formatIdentifier: 'dc+sd-jwt',
      uri: 'https://issuer.example.org/schemas/pid.json',
      integrity: SRI,
    },
  ],
}

const MDL: AttestationSpec = {
  name: 'Mobile Driving Licence',
  attestationLoS: 'iso_18045_moderate',
  bindingType: 'biometric',
  supportedFormats: ['mso_mdoc'],
  trustedAuthorities: [
    { frameworkType: 'etsi_tl', value: TL, isLOTE: false },
    { frameworkType: 'aki', value: AKI },
  ],
  schemaReferences: [
    { formatIdentifier: 'mso_mdoc', uri: 'https://issuer.example.org/schemas/mdl.mdoc.json' },
  ],
}

const EAA: AttestationSpec = {
  name: 'Employment Attestation',
  attestationLoS: 'iso_18045_basic',
  bindingType: 'claim',
  supportedFormats: ['dc+sd-jwt', 'mso_mdoc'],
  trustedAuthorities: [{ frameworkType: 'etsi_tl', value: FEDERATION, isLOTE: false }],
  schemaReferences: [
    { formatIdentifier: 'dc+sd-jwt', uri: 'https://issuer.example.org/schemas/eaa.vctm.json' },
    { formatIdentifier: 'mso_mdoc', uri: 'https://issuer.example.org/schemas/eaa.mdoc.json' },
  ],
}

/** A URL with correctly percent-encoded query values. */
function listUrl(query: Readonly<Record<string, string | number>> = {}): string {
  const params = new URLSearchParams()
  for (const [name, value] of Object.entries(query)) {
    params.set(name, String(value))
  }
  const suffix = params.size === 0 ? '' : `?${params.toString()}`
  return `/api/v1/schemas${suffix}`
}

interface DecodedListPage {
  readonly total: number
  readonly limit: number
  readonly offset: number
  readonly data: readonly Record<string, unknown>[]
}

/** Verifies one signed catalogue response with the application's own JWKS. */
async function verifiedPayload(response: Response): Promise<Record<string, unknown>> {
  const { app, signing } = setup()
  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toBe('application/jwt')
  expect(response.headers.get('x-jku-url')).toBe(signing.jkuUrl)

  const jwksResponse = await app.request(CATALOG_JWKS_PATH)
  expect(jwksResponse.status).toBe(200)
  const jwks = (await jwksResponse.json()) as CatalogJwks
  expect(jwks.keys.map((key) => key.kid)).toEqual([TEST_CATALOG_KID])

  const { payload } = await jwtVerify(
    await response.text(),
    createLocalJWKSet({ keys: jwks.keys as unknown as JWK[] }),
    { issuer: TEST_CATALOG_ORIGIN, algorithms: ['ES256'] },
  )
  return payload
}

function pageOf(payload: Record<string, unknown>): DecodedListPage {
  return payload['data'] as DecodedListPage
}

function idsOf(page: DecodedListPage): readonly string[] {
  return page.data.map((entry) => String(entry['id']))
}

async function list(
  query: Readonly<Record<string, string | number>> = {},
): Promise<DecodedListPage> {
  const { app } = setup()
  return pageOf(await verifiedPayload(await app.request(listUrl(query))))
}

describe('GET /api/v1/schemas', () => {
  test('serves a signed empty page with total 0 before anything is published', async () => {
    const { app } = setup()
    const response = await app.request(listUrl())
    const payload = await verifiedPayload(response)

    expect(payload['iss']).toBe(TEST_CATALOG_ORIGIN)
    expect(payload['iat']).toBe(FIXED_NOW)
    const page = pageOf(payload)
    expect(page).toMatchObject({ total: 0, limit: 20, offset: 0, data: [] })
  })

  test('binds the signed issuer and JWKS header to configuration, not request headers', async () => {
    const { app, signing } = setup()
    const response = await app.request(listUrl(), {
      headers: {
        Host: 'attacker.example',
        Forwarded: 'host=attacker.example;proto=https',
        'X-Forwarded-Host': 'attacker.example',
        'X-Forwarded-Proto': 'http',
      },
    })
    const payload = await verifiedPayload(response)
    expect(payload['iss']).toBe(TEST_CATALOG_ORIGIN)
    expect(response.headers.get('x-jku-url')).toBe(signing.jkuUrl)
    expect(JSON.stringify(payload)).not.toContain('attacker.example')
  })

  test('paginates matching records with a stable order and a matching total', async () => {
    const published = [publish(PID), publish(MDL), publish(EAA)]
    const expected = published.map((entry) => entry.schemaId).sort()

    const first = await list({ limit: 2 })
    expect(first.total).toBe(3)
    expect(first.limit).toBe(2)
    expect(first.offset).toBe(0)
    expect(first.data).toHaveLength(2)

    const second = await list({ limit: 2, offset: 2 })
    expect(second.total).toBe(3)
    expect(second.data).toHaveLength(1)

    expect([...idsOf(first), ...idsOf(second)]).toEqual(expected)
    expect(first.data.every((entry) => entry['id'] === entry['id'])).toBe(true)
  })

  test('filters by id, formats, level of security and binding type', async () => {
    const pid = publish(PID)
    const mdl = publish(MDL)
    publish(EAA)

    expect(idsOf(await list({ id: pid.schemaId }))).toEqual([pid.schemaId])
    // At least one requested format: EAA supports both, so both values match.
    expect(idsOf(await list({ supportedFormats: 'dc+sd-jwt,mso_mdoc' }))).toHaveLength(3)
    expect(idsOf(await list({ supportedFormats: 'mso_mdoc' }))).toHaveLength(2)
    expect(idsOf(await list({ attestationLoS: 'iso_18045_moderate' }))).toEqual([mdl.schemaId])
    expect(idsOf(await list({ bindingType: 'claim' }))).toHaveLength(1)
    expect((await list({ bindingType: 'none' })).total).toBe(0)
  })

  test('matches both authority filters against the same authority object', async () => {
    const pid = publish(PID)
    const mdt = publish(MDL)
    const eaa = publish(EAA)

    // All three declare one of the two filters, but only EAA has an `etsi_tl`
    // authority whose value is the federation entity identifier; PID has an
    // `openid_federation` authority with that value and an `etsi_tl` authority
    // with a different one.
    expect(idsOf(await list({ trustedAuthoritiesFrameworkType: 'etsi_tl' }))).toHaveLength(3)
    expect(idsOf(await list({ trustedAuthoritiesValue: FEDERATION }))).toHaveLength(2)
    expect(
      idsOf(
        await list({
          trustedAuthoritiesFrameworkType: 'etsi_tl',
          trustedAuthoritiesValue: FEDERATION,
        }),
      ),
    ).toEqual([eaa.schemaId])
    expect(idsOf(await list({ trustedAuthoritiesFrameworkType: 'openid_federation' }))).toEqual([
      pid.schemaId,
    ])
    expect(idsOf(await list({ trustedAuthoritiesFrameworkType: 'aki' }))).toEqual([mdt.schemaId])
  })

  test('filters by schema URI with or without its integrity pin and by exact rulebook URI', async () => {
    const pid = publish(PID)
    publish(MDL)

    const pinless = 'https://issuer.example.org/schemas/pid.json'
    expect(idsOf(await list({ schemaUri: pinless }))).toEqual([pid.schemaId])
    expect(idsOf(await list({ schemaUri: `${pinless}#integrity=${SRI}` }))).toEqual([pid.schemaId])
    expect(idsOf(await list({ rulebookUri: pid.rulebookURI }))).toEqual([pid.schemaId])
    expect((await list({ rulebookUri: `${pid.rulebookURI}/` })).total).toBe(0)
  })

  test('rejects invalid query parameters with a typed 400', async () => {
    const { app } = setup()
    const invalid: readonly string[] = [
      listUrl({ id: 'not-a-uuid' }),
      listUrl({ supportedFormats: 'not-a-format' }),
      listUrl({ attestationLoS: 'iso_99999' }),
      listUrl({ bindingType: 'password' }),
      listUrl({ trustedAuthoritiesFrameworkType: 'x509' }),
      listUrl({ schemaUri: 'relative/path' }),
      listUrl({ limit: 0 }),
      listUrl({ limit: 101 }),
      listUrl({ offset: -1 }),
      '/api/v1/schemas?limit=1&limit=2',
    ]
    for (const url of invalid) {
      const response = await app.request(url)
      expect(response.status, url).toBe(400)
      const body = (await response.json()) as ErrorEnvelope
      expect(body.error.code).toBe('invalid_request')
    }
  })
})

describe('GET /api/v1/schemas/{schemaId}', () => {
  test('returns the signed single entry for a published schema UUID', async () => {
    const { app } = setup()
    const published = publish(PID)

    const response = await app.request(`/api/v1/schemas/${published.schemaId}`)
    const payload = await verifiedPayload(response)
    expect(payload['iss']).toBe(TEST_CATALOG_ORIGIN)
    const entry = payload['data'] as Record<string, unknown>
    expect(entry['id']).toBe(published.schemaId)
    expect(entry['version']).toBe('1.0.0')
    expect(entry['rulebookURI']).toBe(published.rulebookURI)
    expect(entry['attestationLoS']).toBe('iso_18045_high')
    expect(entry['bindingType']).toBe('key')
    expect(entry['supportedFormats']).toEqual(['dc+sd-jwt'])
    // The trustedAuthorities array is preserved, never flattened to the
    // singleton the upstream OpenAPI references.
    expect(entry['trustedAuthorities']).toEqual(PID.trustedAuthorities)
    expect(entry['schemaURIs']).toEqual([
      {
        formatIdentifier: 'dc+sd-jwt',
        uri: `https://issuer.example.org/schemas/pid.json#integrity=${SRI}`,
      },
    ])
  })

  test('accepts an upper-case UUID and returns the canonical published entry', async () => {
    const { app } = setup()
    const published = publish(PID)
    const payload = await verifiedPayload(
      await app.request(`/api/v1/schemas/${published.schemaId.toUpperCase()}`),
    )
    expect((payload['data'] as Record<string, unknown>)['id']).toBe(published.schemaId)
  })

  test('answers 404 for a well-formed unknown UUID and 400 for invalid syntax', async () => {
    const { app } = setup()
    const unknown = await app.request('/api/v1/schemas/00000000-0000-4000-8000-000000000000')
    expect(unknown.status).toBe(404)
    expect(((await unknown.json()) as ErrorEnvelope).error.code).toBe('not_found')

    for (const value of ['not-a-uuid', '1234']) {
      const invalid = await app.request(`/api/v1/schemas/${value}`)
      expect(invalid.status, value).toBe(400)
      expect(((await invalid.json()) as ErrorEnvelope).error.code).toBe('invalid_request')
    }
  })

  test('never discloses an unpublished draft through list or detail', async () => {
    const { app, registry, owner } = setup()
    const draft = registry.createRulebook(owner.actor, {
      name: 'Hidden Draft Rulebook',
      description: 'Unpublished attestation type.',
      sourceUrl: 'https://issuer.example.org/rulebooks/hidden-draft',
      applicableSpec: 'ts11@1.0.1',
      attestations: [
        {
          name: 'Hidden Draft Type',
          attestationLoS: 'iso_18045_high',
          bindingType: 'key',
          supportedFormats: ['dc+sd-jwt'],
          trustedAuthorities: [{ frameworkType: 'etsi_tl', value: LOTE, isLOTE: true }],
          schemaReferences: [
            {
              formatIdentifier: 'dc+sd-jwt',
              uri: 'https://issuer.example.org/schemas/hidden-draft.json',
            },
          ],
        },
      ],
    })
    const hidden = registry
      .listAttestations(draft.id)
      .find((candidate) => candidate.name === 'Hidden Draft Type')
    if (hidden === undefined) {
      throw new Error('expected the draft attestation type')
    }

    expect((await list()).total).toBe(0)
    expect(idsOf(await list())).not.toContain(hidden.id)

    const detail = await app.request(`/api/v1/schemas/${hidden.id}`)
    expect(detail.status).toBe(404)
    expect(((await detail.json()) as ErrorEnvelope).error.code).toBe('not_found')
  })

  test('rolls over to the newest published version while keeping the schema UUID', async () => {
    const { app, registry, owner } = setup()
    const published = publish(PID)

    registry.createRulebookVersion(owner.actor, published.rulebookId, { version: '1.1.0' })
    registry.replaceDraftContent(owner.actor, published.rulebookId, {
      name: 'Person Identification Data Rulebook',
      description: 'Disposable catalogue test rulebook.',
      sourceUrl: published.rulebookURI,
      applicableSpec: 'ts11@1.0.1',
      attestations: [
        {
          id: published.schemaId,
          name: PID.name,
          attestationLoS: PID.attestationLoS,
          bindingType: PID.bindingType,
          supportedFormats: [...PID.supportedFormats],
          trustedAuthorities: [...(PID.trustedAuthorities ?? [])],
          schemaReferences: [
            {
              formatIdentifier: 'dc+sd-jwt',
              uri: 'https://issuer.example.org/schemas/pid-v2.json',
            },
          ],
        },
      ],
    })
    registry.refreshDraftRulebookVersion(owner.actor, published.rulebookId, '1.1.0')
    registry.publishRulebookVersion(owner.actor, published.rulebookId, '1.1.0')

    const page = await list()
    expect(page.total).toBe(1)
    expect(idsOf(page)).toEqual([published.schemaId])

    const detail = (
      await verifiedPayload(await app.request(`/api/v1/schemas/${published.schemaId}`))
    )['data'] as Record<string, unknown>
    expect(detail['version']).toBe('1.1.0')
    expect(detail['schemaURIs']).toEqual([
      { formatIdentifier: 'dc+sd-jwt', uri: 'https://issuer.example.org/schemas/pid-v2.json' },
    ])
  })
})

describe('catalogue signing availability', () => {
  test('answers a typed 503 for the list and detail reads when signing is unavailable', async () => {
    const { registry } = setup()
    const published = publish(PID)
    const unavailable = await createCatalogSigning(null)

    for (const app of [
      createApp({ registry, publicBaseUrl: PUBLIC_BASE_URL }),
      createApp({ registry, catalogSigning: null, publicBaseUrl: PUBLIC_BASE_URL }),
      createApp({ registry, catalogSigning: unavailable, publicBaseUrl: PUBLIC_BASE_URL }),
    ]) {
      for (const url of ['/api/v1/schemas', `/api/v1/schemas/${published.schemaId}`]) {
        const response = await app.request(url)
        expect(response.status, url).toBe(503)
        expect(((await response.json()) as ErrorEnvelope).error.code).toBe(
          CATALOG_SIGNING_UNAVAILABLE_CODE,
        )
      }
    }
  })
})

describe('schema-document API boundary', () => {
  test('the existing credential schema document reads are unchanged', async () => {
    const { app, registry, owner } = setup()
    const bytes = new TextEncoder().encode(
      JSON.stringify({
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        type: 'object',
        properties: { family_name: { type: 'string' } },
      }),
    )
    const document = await registry.registerCredentialSchemaDocument(owner.actor, {
      kind: 'json_schema_2020_12',
      bytes,
    })

    const listResponse = await app.request('/api/v1/schema-documents')
    expect(listResponse.status).toBe(200)
    const listBody = (await listResponse.json()) as { data: { id: string }[] }
    expect(listBody.data.map((entry) => entry.id)).toContain(document.id)

    const detailResponse = await app.request(`/api/v1/schema-documents/${document.id}`)
    expect(detailResponse.status).toBe(200)

    const contentResponse = await app.request(`/api/v1/schema-documents/${document.id}/content`)
    expect(contentResponse.status).toBe(200)
    expect(new Uint8Array(await contentResponse.arrayBuffer())).toEqual(bytes)
  })
})

describe('OpenAPI catalogue contract', () => {
  const document = buildOpenApiDocument()

  test('documents both public read operations and their upstream filter spellings', () => {
    const list = document.paths['/api/v1/schemas']?.['get']
    const detail = document.paths['/api/v1/schemas/{schemaId}']?.['get']
    expect(list?.['operationId']).toBe('listCatalogSchemas')
    expect(detail?.['operationId']).toBe('getCatalogSchema')
    expect(list?.['tags']).toEqual(['catalog'])
    expect(detail?.['tags']).toEqual(['catalog'])
    expect(list?.['security']).toBeUndefined()
    expect(detail?.['security']).toBeUndefined()

    const parameters = (list?.['parameters'] ?? []) as readonly Record<string, unknown>[]
    expect(parameters.map((parameter) => parameter['name'])).toEqual([
      'id',
      'supportedFormats',
      'attestationLoS',
      'bindingType',
      'trustedAuthoritiesFrameworkType',
      'trustedAuthoritiesValue',
      'schemaUri',
      'rulebookUri',
      'limit',
      'offset',
    ])
    const formats = parameters.find((parameter) => parameter['name'] === 'supportedFormats')
    expect(formats?.['style']).toBe('form')
    expect(formats?.['explode']).toBe(false)

    const detailParameters = (detail?.['parameters'] ?? []) as readonly Record<string, unknown>[]
    const schemaIdParameter = detailParameters.find((parameter) => parameter['name'] === 'schemaId')
    expect(schemaIdParameter).toMatchObject({ in: 'path', required: true })

    for (const [operation, status] of [
      [list, '200'],
      [detail, '200'],
    ] as const) {
      const responses = operation?.['responses'] as Record<string, Record<string, unknown>>
      expect(responses[status]?.['content']).toEqual({
        'application/jwt': { schema: { $ref: '#/components/schemas/CatalogJwt' } },
      })
      const headers = responses[status]?.['headers'] as Record<string, unknown>
      expect(headers).toHaveProperty('x-jku-url')
    }
  })

  test('documents the decoded signed payloads and the SchemaMeta boundary', () => {
    const schemas = document.components['schemas'] as Record<string, Record<string, unknown>>
    for (const name of [
      'CatalogJwt',
      'CatalogSchemaMeta',
      'CatalogSignedSchemaListPayload',
      'CatalogSignedSchemaDetailPayload',
    ]) {
      expect(schemas[name], name).toBeDefined()
    }
    expect(schemas['CatalogSchemaMeta']?.['properties']).toHaveProperty('schemaURIs')
    expect(JSON.stringify(schemas['CatalogSignedSchemaListPayload'])).toContain('"attestationLoS"')
    expect(JSON.stringify(schemas['CatalogSignedSchemaDetailPayload'])).toContain('"rulebookURI"')
    const description = JSON.stringify(document.paths['/api/v1/schemas']?.['get'])
    expect(description).toContain('schema-documents')
  })
})
