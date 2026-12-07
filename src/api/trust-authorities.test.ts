// HTTP contract tests for per-attestation trust authorities (#163): the draft
// read/write slice, validation paths, authorization, frozen-version content,
// legacy byte-exact reads/exports and version change detection.

import { afterEach, describe, expect, test } from 'bun:test'
import Ajv2020 from 'ajv/dist/2020'
import type { ValidateFunction } from 'ajv'
import type { Hono } from 'hono'

import { createApp } from '../app'
import { provisionProvider } from '../registry/bootstrap'
import { sha256Hex } from '../registry/digest'
import type { Registry } from '../registry/registry'
import { createRegistryFixture, type RegistryFixture } from '../registry/test-support'
import type { TrustAuthority, TrustAuthorityInput } from '../registry/types'
import { parseRulebookVersionDocument } from '../registry/versioning'

import { componentJsonSchema, type OpenApiComponentName } from './schemas'
import type {
  AttestationDetailResource,
  DraftRulebookResource,
  RulebookVersionDocumentResource,
  RulebookVersionResource,
} from './schemas'

let fixture: RegistryFixture | undefined

afterEach(() => {
  fixture?.cleanup()
  fixture = undefined
})

interface Setup {
  readonly app: Hono
  readonly registry: Registry
  readonly database: RegistryFixture['database']
  readonly token: string
  readonly otherToken: string
  readonly rulebookId: string
}

const LOTE: TrustAuthority = {
  frameworkType: 'etsi_tl',
  value: 'https://lists.example.org/lote.jws',
  isLOTE: true,
}

const TRUSTED_LIST: TrustAuthority = {
  frameworkType: 'etsi_tl',
  value: 'https://lists.example.org/trusted-list.xml',
  isLOTE: false,
}

const AKI: TrustAuthority = {
  frameworkType: 'aki',
  value: 'AAECAwQFBgcICQoLDA0ODw',
}

const FEDERATION: TrustAuthority = {
  frameworkType: 'openid_federation',
  value: 'https://federation.example.org/entities/issuer',
}

function draft(attestations: readonly Record<string, unknown>[]): Record<string, unknown> {
  return {
    name: 'Trust Authority Rulebook',
    description: 'Draft with declared trust authorities.',
    sourceUrl: 'https://issuer.example.org/rulebooks/trust',
    applicableSpec: 'ts11@1.0.1',
    attestations,
    schemaReferences: [],
  }
}

function attestation(
  name: string,
  trustedAuthorities?: readonly TrustAuthorityInput[],
): Record<string, unknown> {
  return {
    name,
    attestationLoS: 'iso_18045_high',
    bindingType: 'key',
    supportedFormats: ['dc+sd-jwt'],
    ...(trustedAuthorities === undefined ? {} : { trustedAuthorities }),
    schemaReferences: [
      {
        formatIdentifier: 'dc+sd-jwt',
        uri: 'https://issuer.example.org/schemas/trust',
      },
    ],
  }
}

function setup(): Setup {
  fixture = createRegistryFixture()
  const owner = provisionProvider(fixture.database, {
    name: 'Trust API Provider',
    publicationAuthority: 'trust-api-provider',
  })
  const other = provisionProvider(fixture.database, {
    name: 'Other API Provider',
    publicationAuthority: 'other-api-provider',
  })
  const rulebook = fixture.registry.createRulebook(
    owner.actor,
    draft([attestation('PID')]) as never,
  )
  return {
    app: createApp({ registry: fixture.registry }),
    registry: fixture.registry,
    database: fixture.database,
    token: owner.token.secret,
    otherToken: other.token.secret,
    rulebookId: rulebook.id,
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

function jsonHeaders(token?: string): Record<string, string> {
  return {
    'content-type': 'application/json',
    ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
  }
}

async function request(
  app: Hono,
  method: string,
  path: string,
  body: unknown,
  token?: string,
): Promise<Response> {
  return app.request(path, {
    method,
    headers: jsonHeaders(token),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

interface DataBody<T> {
  readonly data: T
}

describe('draft trust-authority API', () => {
  test('creates a rulebook with a different set on each attestation type', async () => {
    const { app, token } = setup()
    const response = await request(
      app,
      'POST',
      '/api/v1/rulebooks',
      draft([attestation('PID', [LOTE, AKI, FEDERATION]), attestation('Badge', [TRUSTED_LIST])]),
      token,
    )
    expect(response.status).toBe(201)
    const created = await json<DataBody<{ id: string }>>(response)

    const read = await app.request(`/api/v1/rulebooks/${created.data.id}/draft`)
    expect(read.status).toBe(200)
    const body = await json<DataBody<DraftRulebookResource>>(read)
    assertSchema('DraftRulebook', body.data)
    expect(body.data.attestations[0]?.trustedAuthorities).toEqual([LOTE, AKI, FEDERATION])
    expect(body.data.attestations[1]?.trustedAuthorities).toEqual([TRUSTED_LIST])

    const attestations = await app.request(`/api/v1/rulebooks/${created.data.id}/attestations`)
    const attestationBody = await json<DataBody<readonly AttestationDetailResource[]>>(attestations)
    assertSchema('AttestationListResponse', attestationBody)
    expect(attestationBody.data[0]?.trustedAuthorities).toEqual([LOTE, AKI, FEDERATION])
  })

  test('replaces the draft working copy and round-trips all models and flags', async () => {
    const { app, token, rulebookId } = setup()
    const save = await request(
      app,
      'PUT',
      `/api/v1/rulebooks/${rulebookId}/draft`,
      draft([attestation('PID', [LOTE, TRUSTED_LIST, AKI, FEDERATION]), attestation('Badge')]),
      token,
    )
    expect(save.status).toBe(200)
    const saved = await json<DataBody<DraftRulebookResource>>(save)
    assertSchema('DraftRulebook', saved.data)
    expect(saved.data.attestations[0]?.trustedAuthorities).toEqual([
      LOTE,
      TRUSTED_LIST,
      AKI,
      FEDERATION,
    ])
    expect(saved.data.attestations[1]?.trustedAuthorities).toEqual([])

    const read = await app.request(`/api/v1/rulebooks/${rulebookId}/draft`)
    const body = await json<DataBody<DraftRulebookResource>>(read)
    expect(body.data.attestations).toEqual(saved.data.attestations)
  })

  test('stores an Entity Identifier verbatim and rejects invalid Entity Identifier syntax', async () => {
    const { app, token, rulebookId } = setup()
    const exact = 'https://federation.example.org'
    const save = await request(
      app,
      'PUT',
      `/api/v1/rulebooks/${rulebookId}/draft`,
      draft([attestation('PID', [{ frameworkType: 'openid_federation', value: exact }])]),
      token,
    )
    expect(save.status).toBe(200)
    const saved = await json<DataBody<DraftRulebookResource>>(save)
    expect(saved.data.attestations[0]?.trustedAuthorities).toEqual([
      { frameworkType: 'openid_federation', value: exact },
    ])

    const freeze = await request(
      app,
      'POST',
      `/api/v1/rulebooks/${rulebookId}/versions`,
      { version: '1.0' },
      token,
    )
    expect(freeze.status).toBe(201)
    const content = await app.request(`/api/v1/rulebooks/${rulebookId}/versions/1.0/content`)
    const text = await content.text()
    expect(text).toContain(`"value":"${exact}"`)
    expect(text).not.toContain(`"value":"${exact}/"`)

    const invalid = await request(
      app,
      'PUT',
      `/api/v1/rulebooks/${rulebookId}/draft`,
      draft([
        attestation('PID', [
          { frameworkType: 'openid_federation', value: 'http://federation.example.org' },
        ]),
      ]),
      token,
    )
    expect(invalid.status).toBe(400)
    const error = await json<{ error: { message: string } }>(invalid)
    expect(error.error.message).toContain('attestations[0].trustedAuthorities[0].value')

    const emptyQuery = await request(
      app,
      'PUT',
      `/api/v1/rulebooks/${rulebookId}/draft`,
      draft([
        attestation('PID', [
          { frameworkType: 'openid_federation', value: 'https://federation.example.org?' },
        ]),
      ]),
      token,
    )
    expect(emptyQuery.status).toBe(400)
    const emptyQueryError = await json<{ error: { message: string } }>(emptyQuery)
    expect(emptyQueryError.error.message).toContain('attestations[0].trustedAuthorities[0].value')
  })

  test('reports a structural authority error on the validation endpoint and refuses the save', async () => {
    const { app, token, rulebookId } = setup()
    const invalid = draft([
      attestation('PID', [{ frameworkType: 'aki', value: AKI.value, isLOTE: true }]),
    ])

    const validation = await request(app, 'POST', '/api/v1/rulebooks/validate-draft', invalid)
    expect(validation.status).toBe(200)
    const report = await json<DataBody<{ valid: boolean; diagnostics: unknown[] }>>(validation)
    expect(report.data.valid).toBe(false)
    expect(
      report.data.diagnostics.some(
        (finding) =>
          (finding as { path?: string }).path === 'attestations.0.trustedAuthorities.0.isLOTE',
      ),
    ).toBe(true)

    const save = await request(app, 'PUT', `/api/v1/rulebooks/${rulebookId}/draft`, invalid, token)
    expect(save.status).toBe(400)
    const error = await json<{ error: { message: string } }>(save)
    expect(error.error.message).toContain('attestations[0].trustedAuthorities[0].isLOTE')
  })

  test('denies another provider writing the authority set', async () => {
    const { app, token, otherToken, rulebookId } = setup()
    const save = await request(
      app,
      'PUT',
      `/api/v1/rulebooks/${rulebookId}/draft`,
      draft([attestation('PID', [LOTE])]),
      token,
    )
    expect(save.status).toBe(200)

    const denied = await request(
      app,
      'PUT',
      `/api/v1/rulebooks/${rulebookId}/draft`,
      draft([attestation('PID', [FEDERATION])]),
      otherToken,
    )
    expect(denied.status).toBe(403)
  })

  test('freezes, publishes and inherits authorities without changing the old bytes', async () => {
    const { app, token, rulebookId } = setup()
    const save = await request(
      app,
      'PUT',
      `/api/v1/rulebooks/${rulebookId}/draft`,
      draft([attestation('PID', [LOTE, AKI, FEDERATION])]),
      token,
    )
    expect(save.status).toBe(200)

    const freeze = await request(
      app,
      'POST',
      `/api/v1/rulebooks/${rulebookId}/versions`,
      {
        version: '1.0',
      },
      token,
    )
    expect(freeze.status).toBe(201)
    const firstVersion = await json<DataBody<RulebookVersionResource>>(freeze)

    const publish = await request(
      app,
      'POST',
      `/api/v1/rulebooks/${rulebookId}/versions/1.0/publish`,
      undefined,
      token,
    )
    expect(publish.status).toBe(200)

    const oldContent = await app.request(`/api/v1/rulebooks/${rulebookId}/versions/1.0/content`)
    expect(oldContent.status).toBe(200)
    const oldBytes = new Uint8Array(await oldContent.arrayBuffer())
    expect(sha256Hex(oldBytes)).toBe(firstVersion.data.contentDigest)
    const oldDocument = JSON.parse(new TextDecoder().decode(oldBytes)) as {
      attestations: { trustedAuthorities?: readonly TrustAuthority[] }[]
    }
    expect(oldDocument.attestations[0]?.trustedAuthorities).toEqual([LOTE, AKI, FEDERATION])

    const next = await request(
      app,
      'POST',
      `/api/v1/rulebooks/${rulebookId}/versions`,
      {
        version: '1.1',
      },
      token,
    )
    expect(next.status).toBe(201)
    const nextDraft = await app.request(`/api/v1/rulebooks/${rulebookId}/draft`)
    const nextBody = await json<DataBody<DraftRulebookResource>>(nextDraft)
    expect(nextBody.data.attestations[0]?.trustedAuthorities).toEqual([LOTE, AKI, FEDERATION])

    const removeOne = await request(
      app,
      'PUT',
      `/api/v1/rulebooks/${rulebookId}/draft`,
      draft([attestation('PID', [LOTE, AKI])]),
      token,
    )
    expect(removeOne.status).toBe(200)

    const unchanged = await app.request(`/api/v1/rulebooks/${rulebookId}/versions/1.0/content`)
    const unchangedBytes = new Uint8Array(await unchanged.arrayBuffer())
    expect(unchangedBytes).toEqual(oldBytes)
    expect(sha256Hex(unchangedBytes)).toBe(firstVersion.data.contentDigest)

    const exported = await app.request(`/api/v1/rulebooks/${rulebookId}/versions/1.0/export`)
    expect(new Uint8Array(await exported.arrayBuffer())).toEqual(oldBytes)
  })

  test('compares authority changes between frozen versions', async () => {
    const { app, token, rulebookId } = setup()
    await request(
      app,
      'PUT',
      `/api/v1/rulebooks/${rulebookId}/draft`,
      draft([attestation('PID', [LOTE])]),
      token,
    )
    await request(
      app,
      'POST',
      `/api/v1/rulebooks/${rulebookId}/versions`,
      { version: '1.0' },
      token,
    )
    await request(
      app,
      'POST',
      `/api/v1/rulebooks/${rulebookId}/versions/1.0/publish`,
      undefined,
      token,
    )
    await request(
      app,
      'POST',
      `/api/v1/rulebooks/${rulebookId}/versions`,
      { version: '1.1' },
      token,
    )
    await request(
      app,
      'PUT',
      `/api/v1/rulebooks/${rulebookId}/draft`,
      draft([attestation('PID', [TRUSTED_LIST])]),
      token,
    )
    const frozen = await request(
      app,
      'POST',
      `/api/v1/rulebooks/${rulebookId}/versions`,
      { version: '1.2' },
      token,
    )
    expect(frozen.status).toBe(201)

    const compare = await app.request(`/api/v1/rulebooks/${rulebookId}/versions/1.0/compare?to=1.2`)
    expect(compare.status).toBe(200)
    const body = await json<DataBody<{ changes: readonly { path: string }[] }>>(compare)
    expect(body.data.changes.map((change) => change.path)).toContain(
      '/attestations/0/trustedAuthorities/0/isLOTE',
    )
    const frozenBody = await json<DataBody<RulebookVersionResource>>(frozen)
    expect(frozenBody.data.version).toBe('1.2')
  })

  test('reads and exports a pre-feature snapshot byte-for-byte and opens an empty next version', async () => {
    const { app, database, registry, token, rulebookId } = setup()
    // Build exactly the pre-#163 snapshot shape: an attestation with no
    // `trustedAuthorities` member.
    const legacyDocument: RulebookVersionDocumentResource = {
      format: 'attestbook.rulebook-version@1',
      rulebookId,
      version: '0.9',
      specVersion: 'ts11@1.0.1',
      name: 'Trust Authority Rulebook',
      description: 'Draft with declared trust authorities.',
      sourceUrl: 'https://issuer.example.org/rulebooks/trust',
      attestations: [
        {
          name: 'PID',
          attestationLoS: 'iso_18045_high',
          bindingType: 'key',
          supportedFormats: ['dc+sd-jwt'],
          schemaReferences: [],
        },
      ],
      schemaReferences: [],
    }
    const legacyBytes = Buffer.from(JSON.stringify(legacyDocument), 'utf8')
    const legacyDigest = sha256Hex(legacyBytes)
    const versionId = 'legacy-version-1'
    const now = '2026-01-01T00:00:00.000Z'
    database
      .query('INSERT INTO artifacts (digest, media_type, bytes, created_at) VALUES (?, ?, ?, ?)')
      .run(
        legacyDigest,
        'application/vnd.attestbook.rulebook-version+json',
        new Uint8Array(legacyBytes),
        now,
      )
    database
      .query(
        `INSERT INTO rulebook_versions (
          id, rulebook_id, version, status, content_digest, spec_version,
          provenance_json, created_at, published_at
        ) VALUES (?, ?, ?, 'published', ?, 'ts11@1.0.1', '{}', ?, ?)`,
      )
      .run(versionId, rulebookId, '0.9', legacyDigest, now, now)
    database
      .query("UPDATE rulebooks SET publication_status = 'published' WHERE id = ?")
      .run(rulebookId)

    const content = await app.request(`/api/v1/rulebooks/${rulebookId}/versions/0.9/content`)
    expect(content.status).toBe(200)
    const contentBytes = new Uint8Array(await content.arrayBuffer())
    expect(contentBytes).toEqual(new Uint8Array(legacyBytes))
    expect(content.headers.get('content-digest')).toBe(
      `sha-256=:${Buffer.from(legacyDigest, 'hex').toString('base64')}:`,
    )

    const exported = await app.request(`/api/v1/rulebooks/${rulebookId}/versions/0.9/export`)
    expect(new Uint8Array(await exported.arrayBuffer())).toEqual(new Uint8Array(legacyBytes))
    const manifest = await json<DataBody<{ contentDigest: string; byteLength: number }>>(
      await app.request(`/api/v1/rulebooks/${rulebookId}/versions/0.9/export/manifest`),
    )
    expect(manifest.data.contentDigest).toBe(legacyDigest)
    expect(manifest.data.byteLength).toBe(legacyBytes.byteLength)

    expect(parseRulebookVersionDocument(contentBytes).attestations[0]?.trustedAuthorities).toEqual(
      [],
    )

    // Starting the next version from the legacy working copy opens an empty
    // editable authority collection and does not rewrite the frozen bytes.
    const next = await request(
      app,
      'POST',
      `/api/v1/rulebooks/${rulebookId}/versions`,
      {
        version: '1.0',
      },
      token,
    )
    expect(next.status).toBe(201)
    const nextDraft = await app.request(`/api/v1/rulebooks/${rulebookId}/draft`)
    const nextBody = await json<DataBody<DraftRulebookResource>>(nextDraft)
    expect(nextBody.data.attestations[0]?.trustedAuthorities).toEqual([])

    const again = await app.request(`/api/v1/rulebooks/${rulebookId}/versions/0.9/content`)
    expect(new Uint8Array(await again.arrayBuffer())).toEqual(new Uint8Array(legacyBytes))
    expect(registry.verifyRulebookVersionDigest(rulebookId, '0.9')?.verified).toBe(true)
  })
})
