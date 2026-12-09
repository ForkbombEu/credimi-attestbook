// TS11 catalogue projection tests (#168).
//
// Every test uses a real temporary SQLite registry: publication, immutability,
// digests, working-copy edits, restarts and the legacy mapping are exercised
// through the product services and the store, never through a mock.

import { afterEach, describe, expect, test } from 'bun:test'
import { rmSync } from 'node:fs'

import { openDatabase } from '../db/database'
import { applyMigrations } from '../db/migrations'
import { provisionProvider } from '../registry/bootstrap'
import { sha256Hex } from '../registry/digest'
import { Registry } from '../registry/registry'
import { createClock, createRegistryFixture, type RegistryFixture } from '../registry/test-support'
import type { AuthenticatedActor, CreateRulebookInput } from '../registry/types'
import {
  RULEBOOK_VERSION_FORMAT,
  RULEBOOK_VERSION_MEDIA_TYPE,
  serializeRulebookVersion,
  type RulebookVersionDocument,
} from '../registry/versioning'
import { SchemaCatalogProjection, projectRulebookVersion } from './projection'

const PUBLIC_BASE_URL = 'https://attestbook.example'

let fixture: RegistryFixture | undefined

afterEach(() => {
  fixture?.cleanup()
  fixture = undefined
})

function setup(): RegistryFixture {
  fixture = createRegistryFixture()
  return fixture
}

function provider(suffix: string) {
  if (fixture === undefined) {
    throw new Error('test fixture is not initialized')
  }
  return provisionProvider(fixture.database, {
    name: `Provider ${suffix}`,
    publicationAuthority: `account-${suffix}`,
  })
}

function publish(
  registry: Registry,
  actor: AuthenticatedActor,
  input: CreateRulebookInput,
  version = '1.0.0',
) {
  const rulebook = registry.createRulebook(actor, input)
  registry.createRulebookVersion(actor, rulebook.id, { version })
  registry.publishRulebookVersion(actor, rulebook.id, version)
  return rulebook
}

function catalog(publicBaseUrl: string | null = PUBLIC_BASE_URL) {
  if (fixture === undefined) {
    throw new Error('test fixture is not initialized')
  }
  return new SchemaCatalogProjection(fixture.registry, { publicBaseUrl })
}

function rulebookInput(overrides: Partial<CreateRulebookInput> = {}): CreateRulebookInput {
  return {
    name: 'PID Rulebook',
    description: 'Person identification data.',
    sourceUrl: 'https://issuer.example.org/rulebooks/pid',
    applicableSpec: 'ts11@1.0.1',
    attestations: [
      {
        name: 'Person Identification Data',
        attestationLoS: 'iso_18045_high',
        bindingType: 'key',
        supportedFormats: ['dc+sd-jwt'],
        trustedAuthorities: [
          { frameworkType: 'etsi_tl', value: 'https://lists.example.org/lote.jws', isLOTE: true },
          { frameworkType: 'etsi_tl', value: 'https://lists.example.org/tl.xml', isLOTE: false },
          { frameworkType: 'aki', value: 'AAECAwQFBgcICQoLDA0ODw' },
          { frameworkType: 'openid_federation', value: 'https://federation.example.org' },
        ],
        schemaReferences: [
          {
            formatIdentifier: 'dc+sd-jwt',
            uri: 'https://issuer.example.org/schemas/pid.json',
            integrity: 'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=',
          },
        ],
      },
    ],
    ...overrides,
  }
}

describe('published TS11 schema catalogue projection', () => {
  test('projects one complete SchemaMeta per published attestation type', () => {
    setup()
    const owner = provider('one')
    const rulebook = publish(fixture!.registry, owner.actor, {
      ...rulebookInput(),
      attestations: [
        rulebookInput().attestations![0]!,
        {
          name: 'Mobile Driving Licence',
          attestationLoS: 'iso_18045_moderate',
          bindingType: 'claim',
          supportedFormats: ['mso_mdoc'],
          schemaReferences: [
            {
              formatIdentifier: 'mso_mdoc',
              uri: 'https://issuer.example.org/schemas/mdl',
            },
          ],
        },
      ],
      schemaReferences: [
        {
          formatIdentifier: 'vc+sd-jwt',
          uri: 'https://issuer.example.org/schemas/rulebook-level',
        },
      ],
    })

    const result = catalog().list()

    expect(result.format).toBe('attestbook.ts11-schema-catalog@1')
    expect(result.issues).toEqual([])
    expect(result.entries).toHaveLength(2)

    const pid = result.entries.find(
      (entry) => entry.attestationName === 'Person Identification Data',
    )
    const mdl = result.entries.find((entry) => entry.attestationName === 'Mobile Driving Licence')
    expect(pid).toBeDefined()
    expect(mdl).toBeDefined()
    if (pid === undefined || mdl === undefined) {
      throw new Error('expected both projected entries')
    }

    expect(pid.schemaMeta.id).toBe(pid.schemaId)
    expect(pid.rulebookId).toBe(rulebook.id)
    expect(pid.version).toBe('1.0.0')
    expect(pid.schemaMeta).toEqual({
      id: pid.schemaId,
      version: '1.0.0',
      rulebookURI: 'https://issuer.example.org/rulebooks/pid',
      trustedAuthorities: [
        { frameworkType: 'etsi_tl', value: 'https://lists.example.org/lote.jws', isLOTE: true },
        { frameworkType: 'etsi_tl', value: 'https://lists.example.org/tl.xml', isLOTE: false },
        { frameworkType: 'aki', value: 'AAECAwQFBgcICQoLDA0ODw' },
        { frameworkType: 'openid_federation', value: 'https://federation.example.org' },
      ],
      attestationLoS: 'iso_18045_high',
      bindingType: 'key',
      supportedFormats: ['dc+sd-jwt'],
      schemaURIs: [
        {
          formatIdentifier: 'dc+sd-jwt',
          uri: 'https://issuer.example.org/schemas/pid.json#integrity=sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=',
        },
      ],
    })
    expect(mdl.schemaId).not.toBe(pid.schemaId)
    expect(mdl.schemaMeta).toMatchObject({
      attestationLoS: 'iso_18045_moderate',
      bindingType: 'claim',
      supportedFormats: ['mso_mdoc'],
      schemaURIs: [{ formatIdentifier: 'mso_mdoc', uri: 'https://issuer.example.org/schemas/mdl' }],
    })
    // Rulebook-level references are not a TS11 attestation schema member.
    expect(JSON.stringify(pid.schemaMeta)).not.toContain('rulebook-level')

    // Stable order: sorted by the public UUID.
    expect(result.entries.map((entry) => entry.schemaId)).toEqual(
      [...result.entries.map((entry) => entry.schemaId)].sort(),
    )
  })

  test('carries hosted and external schema URIs with their exact integrity pins', () => {
    setup()
    const owner = provider('refs')
    const hostedUri =
      'https://attestbook.example/api/v1/schema-documents/8c1e0e0e-0000-4000-8000-000000000000/content'
    const hostedIntegrity = 'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU='
    const externalUri = 'https://schemas.example.org/external/pid.json'
    const externalIntegrity = 'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='

    publish(fixture!.registry, owner.actor, {
      ...rulebookInput(),
      attestations: [
        {
          name: 'PID',
          attestationLoS: 'iso_18045_high',
          bindingType: 'key',
          supportedFormats: ['dc+sd-jwt', 'mso_mdoc'],
          schemaReferences: [
            {
              formatIdentifier: 'dc+sd-jwt',
              uri: hostedUri,
              integrity: hostedIntegrity,
            },
            {
              formatIdentifier: 'mso_mdoc',
              uri: externalUri,
              integrity: externalIntegrity,
            },
          ],
        },
      ],
    })

    const [entry] = catalog().list().entries
    expect(entry?.schemaMeta.schemaURIs).toEqual([
      { formatIdentifier: 'dc+sd-jwt', uri: `${hostedUri}#integrity=${hostedIntegrity}` },
      { formatIdentifier: 'mso_mdoc', uri: `${externalUri}#integrity=${externalIntegrity}` },
    ])
  })

  test('excludes unpublished drafts and rolls forward to the newest published version', () => {
    setup()
    const owner = provider('rollover')
    const rulebook = publish(fixture!.registry, owner.actor, rulebookInput())
    const [pid] = fixture!.registry.listAttestations(rulebook.id)
    if (pid === undefined) {
      throw new Error('expected the seeded attestation type')
    }

    // A working draft with an extra attestation must not appear in the public
    // catalogue, and the published entry keeps its original identity.
    fixture!.registry.createRulebookVersion(owner.actor, rulebook.id, { version: '1.1.0' })
    fixture!.registry.replaceDraftContent(owner.actor, rulebook.id, {
      name: rulebook.name,
      description: rulebook.description,
      sourceUrl: rulebook.sourceUrl,
      applicableSpec: rulebook.applicableSpec,
      attestations: [
        {
          id: pid.id,
          name: pid.name,
          attestationLoS: pid.attestationLoS,
          bindingType: pid.bindingType,
          supportedFormats: [...pid.supportedFormats],
          schemaReferences: [
            { formatIdentifier: 'dc+sd-jwt', uri: 'https://issuer.example.org/schemas/pid.json' },
          ],
        },
        {
          name: 'Draft Only Type',
          attestationLoS: 'iso_18045_basic',
          bindingType: 'none',
          supportedFormats: ['mso_mdoc'],
          schemaReferences: [
            { formatIdentifier: 'mso_mdoc', uri: 'https://issuer.example.org/schemas/draft-only' },
          ],
        },
      ],
    })
    const beforePublish = catalog().list()
    expect(beforePublish.entries).toHaveLength(1)
    expect(beforePublish.entries[0]?.attestationName).toBe('Person Identification Data')
    expect(beforePublish.entries[0]?.schemaId).toBe(pid.id)
    expect(beforePublish.entries[0]?.schemaMeta.version).toBe('1.0.0')

    // Refresh and publish the new version: the same type keeps its UUID and the
    // catalogue now serves the newest published snapshot only.
    fixture!.registry.refreshDraftRulebookVersion(owner.actor, rulebook.id, '1.1.0')
    fixture!.registry.publishRulebookVersion(owner.actor, rulebook.id, '1.1.0')
    const afterPublish = catalog().list()
    expect(afterPublish.entries).toHaveLength(2)
    const ids = afterPublish.entries.map((entry) => entry.schemaId)
    expect(ids).toContain(pid.id)
    expect(new Set(ids).size).toBe(2)
    expect(afterPublish.entries.every((entry) => entry.version === '1.1.0')).toBe(true)
    expect(afterPublish.entries.map((entry) => entry.attestationName)).toContain('Draft Only Type')
    // The superseded version is historical and never projected again.
    expect(afterPublish.entries.some((entry) => entry.version === '1.0.0')).toBe(false)
  })

  test('keeps the same schema UUID and URL across a registry restart', () => {
    const current = createRegistryFixture()
    fixture = current
    const owner = provider('restart')
    const rulebook = publish(current.registry, owner.actor, rulebookInput())
    const before = new SchemaCatalogProjection(current.registry, {
      publicBaseUrl: PUBLIC_BASE_URL,
    }).list()
    expect(before.entries).toHaveLength(1)

    current.database.close()
    const databasePath = current.databasePath
    const directory = current.directory
    fixture = undefined
    const database = openDatabase(databasePath)
    applyMigrations(database)
    const reopened = new Registry({ database, now: createClock() })
    try {
      const after = new SchemaCatalogProjection(reopened, {
        publicBaseUrl: PUBLIC_BASE_URL,
      }).list()
      expect(after.entries.map((entry) => entry.schemaId)).toEqual(
        before.entries.map((entry) => entry.schemaId),
      )
      expect(after.entries.map((entry) => entry.schemaMeta.rulebookURI)).toEqual(
        before.entries.map((entry) => entry.schemaMeta.rulebookURI),
      )
      expect(after.entries[0]?.rulebookId).toBe(rulebook.id)
    } finally {
      database.close()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  test('uses a version-bound hosted rulebook view when no source URL exists', () => {
    setup()
    const owner = provider('hosted-view')
    const rulebook = publish(fixture!.registry, owner.actor, {
      ...rulebookInput(),
      sourceUrl: null,
    })

    const [entry] = catalog().list().entries
    expect(entry?.schemaMeta.rulebookURI).toBe(
      `${PUBLIC_BASE_URL}/rulebooks/${encodeURIComponent(rulebook.id)}?version=1.0.0`,
    )

    const withoutOrigin = catalog(null).list()
    expect(withoutOrigin.entries).toEqual([])
    expect(withoutOrigin.issues.map((issue) => issue.code)).toContain('rulebook_view_unavailable')
  })

  test('omits a snapshot that is not authored against the TS11 profile', () => {
    setup()
    const owner = provider('profile')
    publish(fixture!.registry, owner.actor, {
      ...rulebookInput(),
      applicableSpec: 'owf@0.5.4',
    })

    const result = catalog().list()
    expect(result.entries).toEqual([])
    expect(result.issues.map((issue) => issue.code)).toContain('unsupported_profile')
  })

  test('leaves a draft-only rulebook out of the public catalogue', () => {
    setup()
    const owner = provider('draft-only')
    fixture!.registry.createRulebook(owner.actor, rulebookInput())

    const result = catalog().list()
    expect(result.entries).toEqual([])
    expect(result.issues).toEqual([])
  })

  test('maps a legacy snapshot to the durable schema UUID of the same attestation', () => {
    setup()
    const owner = provider('legacy')
    const rulebook = fixture!.registry.createRulebook(owner.actor, rulebookInput())
    const [attestation] = fixture!.registry.listAttestations(rulebook.id)
    if (attestation === undefined) {
      throw new Error('expected the seeded attestation type')
    }
    insertLegacyPublishedVersion(fixture!, rulebook.id, '1.0.0', {
      name: attestation.name,
      attestationLoS: attestation.attestationLoS,
      bindingType: attestation.bindingType,
      supportedFormats: [...attestation.supportedFormats],
      schemaReferences: [
        {
          formatIdentifier: 'dc+sd-jwt',
          uri: 'https://issuer.example.org/schemas/pid.json',
          integrity: null,
        },
      ],
    })

    expect(catalog().list().entries).toEqual([])

    const backfill = fixture!.registry.backfillLegacySchemaIdentities()
    expect(backfill).toEqual({ mapped: 1, unmapped: 0 })

    const first = catalog().list()
    expect(first.entries).toHaveLength(1)
    expect(first.entries[0]?.schemaId).toBe(attestation.id)
    expect(first.entries[0]?.schemaMeta.rulebookURI).toBe(
      'https://issuer.example.org/rulebooks/pid',
    )
    // A second read is stable and does not add another identity.
    expect(catalog().list().entries).toEqual(first.entries)

    // Restart stability: the durable mapping survives the reopen.
    const databasePath = fixture!.databasePath
    const directory = fixture!.directory
    fixture!.database.close()
    fixture = undefined
    const database = openDatabase(databasePath)
    applyMigrations(database)
    const reopened = new Registry({ database, now: createClock() })
    try {
      const after = new SchemaCatalogProjection(reopened, {
        publicBaseUrl: PUBLIC_BASE_URL,
      }).list()
      expect(after.entries).toEqual(first.entries)
      expect(reopened.backfillLegacySchemaIdentities()).toEqual({
        mapped: 1,
        unmapped: 0,
      })
    } finally {
      database.close()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  test('omits an ambiguous legacy snapshot instead of guessing an identity', () => {
    setup()
    const owner = provider('legacy-ambiguous')
    const rulebook = fixture!.registry.createRulebook(owner.actor, rulebookInput())
    insertLegacyPublishedVersion(fixture!, rulebook.id, '1.0.0', {
      name: 'Renamed Legacy Type',
      attestationLoS: 'iso_18045_high',
      bindingType: 'key',
      supportedFormats: ['dc+sd-jwt'],
      schemaReferences: [
        {
          formatIdentifier: 'dc+sd-jwt',
          uri: 'https://issuer.example.org/schemas/pid.json',
          integrity: null,
        },
      ],
    })

    expect(fixture!.registry.backfillLegacySchemaIdentities()).toEqual({
      mapped: 0,
      unmapped: 1,
    })
    const result = catalog().list()
    expect(result.entries).toEqual([])
    expect(result.issues.map((issue) => issue.code)).toContain('missing_schema_identity')
  })

  test('keeps other entries when one legacy identity lookup is rejected', () => {
    setup()
    const owner = provider('legacy-lookup')
    publish(fixture!.registry, owner.actor, rulebookInput())
    const legacyRulebook = fixture!.registry.createRulebook(owner.actor, {
      name: 'Legacy Rulebook',
      applicableSpec: 'ts11@1.0.1',
    })
    insertLegacyPublishedVersion(fixture!, legacyRulebook.id, '1.0.0', {
      // A stored name longer than the registry bound makes the durable lookup
      // itself reject it; the other published rulebook must still be served.
      name: 'X'.repeat(201),
      attestationLoS: 'iso_18045_high',
      bindingType: 'key',
      supportedFormats: ['dc+sd-jwt'],
      schemaReferences: [
        {
          formatIdentifier: 'dc+sd-jwt',
          uri: 'https://issuer.example.org/schemas/legacy.json',
          integrity: null,
        },
      ],
    })

    const result = catalog().list()
    expect(result.entries).toHaveLength(1)
    expect(result.entries[0]?.attestationName).toBe('Person Identification Data')
    expect(result.issues.map((issue) => issue.code)).toContain('legacy_identity_lookup_failed')
  })

  test('findById only returns a published entry for a valid UUID', () => {
    setup()
    const owner = provider('lookup')
    publish(fixture!.registry, owner.actor, rulebookInput())
    const projection = catalog()
    const [entry] = projection.list().entries
    if (entry === undefined) {
      throw new Error('expected one projected entry')
    }

    expect(projection.getBySchemaId(entry.schemaId)).toEqual(entry)
    expect(projection.getBySchemaId('not-a-uuid')).toBeNull()
    expect(projection.getBySchemaId('00000000-0000-4000-8000-000000000000')).toBeNull()
  })

  test('reports an incomplete published attestation and leaves it out', () => {
    setup()
    const owner = provider('incomplete')
    publish(fixture!.registry, owner.actor, {
      ...rulebookInput(),
      attestations: [
        {
          name: 'Incomplete Type',
          attestationLoS: 'iso_18045_high',
          bindingType: 'key',
          supportedFormats: ['dc+sd-jwt'],
          // No schema reference: the TS11 entry cannot be complete.
        },
      ],
    })

    const result = catalog().list()
    expect(result.entries).toEqual([])
    expect(result.issues.map((issue) => issue.code)).toContain('missing_required_member')
    expect(result.issues.every((issue) => issue.attestationName === 'Incomplete Type')).toBe(true)
  })
})

describe('pure version projection', () => {
  test('projects a two-component frozen label as canonical SemVer and keeps the frozen label', () => {
    const document: RulebookVersionDocument = {
      format: RULEBOOK_VERSION_FORMAT,
      rulebookId: 'rulebook-1',
      version: '1.0',
      specVersion: 'ts11@1.0.1',
      name: 'PID Rulebook',
      description: 'PID.',
      sourceUrl: 'https://issuer.example.org/rulebooks/pid',
      attestations: [
        {
          name: 'PID',
          schemaId: '6f0e2c1a-3b7d-4c8e-9f10-123456789abc',
          attestationLoS: 'iso_18045_high',
          bindingType: 'key',
          supportedFormats: ['dc+sd-jwt'],
          schemaReferences: [
            {
              formatIdentifier: 'dc+sd-jwt',
              uri: 'https://issuer.example.org/schemas/pid',
              integrity: null,
            },
          ],
        },
      ],
      schemaReferences: [],
    }
    const result = projectRulebookVersion({
      version: {
        id: 'version-1',
        rulebookId: 'rulebook-1',
        version: '1.0',
        status: 'published',
        contentDigest: 'a'.repeat(64),
        specVersion: 'ts11@1.0.1',
        provenance: {},
        createdAt: '2026-01-01T00:00:00.000Z',
        publishedAt: '2026-01-02T00:00:00.000Z',
      },
      document,
      publicBaseUrl: null,
      legacySchemaId: () => null,
    })

    expect(result.issues).toEqual([])
    expect(result.entries[0]?.version).toBe('1.0')
    expect(result.entries[0]?.schemaMeta.version).toBe('1.0.0')
  })
})

function insertLegacyPublishedVersion(
  current: RegistryFixture,
  rulebookId: string,
  version: string,
  attestation: Omit<RulebookVersionDocument['attestations'][number], 'schemaId'>,
): void {
  const document: RulebookVersionDocument = {
    format: RULEBOOK_VERSION_FORMAT,
    rulebookId,
    version,
    specVersion: 'ts11@1.0.1',
    name: 'PID Rulebook',
    description: 'PID.',
    sourceUrl: 'https://issuer.example.org/rulebooks/pid',
    attestations: [attestation],
    schemaReferences: [],
  }
  const bytes = serializeRulebookVersion(document)
  const digest = sha256Hex(bytes)
  current.database
    .query('INSERT INTO artifacts (digest, media_type, bytes, created_at) VALUES (?, ?, ?, ?)')
    .run(digest, RULEBOOK_VERSION_MEDIA_TYPE, bytes, '2026-01-02T00:00:00.000Z')
  current.database
    .query(
      `INSERT INTO rulebook_versions (
        id, rulebook_id, version, status, content_digest, spec_version,
        provenance_json, created_at, published_at
      ) VALUES (?, ?, ?, 'published', ?, ?, '{}', ?, ?)`,
    )
    .run(
      `legacy-${version}`,
      rulebookId,
      version,
      digest,
      'ts11@1.0.1',
      '2026-01-02T00:00:00.000Z',
      '2026-01-02T00:00:00.000Z',
    )
  current.database
    .query("UPDATE rulebooks SET publication_status = 'published', updated_at = ? WHERE id = ?")
    .run('2026-01-02T00:00:00.000Z', rulebookId)
}
