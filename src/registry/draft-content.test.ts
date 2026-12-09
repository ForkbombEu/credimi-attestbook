// Draft working-copy replacement tests (issue #40).
//
// The editor replaces the whole draft document in one authorized transaction.
// These tests cover persistence and normalization, provider ownership, the
// draft-only rule, the "previous working copy survives an invalid write"
// guarantee and the requirement that published version artifacts never change.

import { afterEach, describe, expect, test } from 'bun:test'

import { provisionProvider } from './bootstrap'
import { isRegistryError, RegistryError, type RegistryErrorCode } from './errors'
import type { Registry } from './registry'
import { createRegistryFixture, type RegistryFixture } from './test-support'
import type { AuthenticatedActor, DraftAttestationInput, Rulebook } from './types'

let fixture: RegistryFixture | undefined

afterEach(() => {
  fixture?.cleanup()
  fixture = undefined
})

function setup(): RegistryFixture {
  fixture = createRegistryFixture()
  return fixture
}

function expectRegistryError(action: () => unknown, code: RegistryErrorCode): void {
  let caught: unknown
  try {
    action()
  } catch (error) {
    caught = error
  }
  expect(caught).toBeInstanceOf(RegistryError)
  expect(isRegistryError(caught) ? caught.code : undefined).toBe(code)
}

function provision(suffix: string) {
  if (fixture === undefined) {
    throw new Error('test fixture is not initialized')
  }
  return provisionProvider(fixture.database, {
    name: `Provider ${suffix}`,
    publicationAuthority: `account-${suffix}`,
  })
}

function seedDraft(registry: Registry, actor: AuthenticatedActor): Rulebook {
  return registry.createRulebook(actor, {
    name: 'Original draft',
    description: 'Original description',
    sourceUrl: 'https://issuer.example.org/rulebooks/original',
    applicableSpec: 'ts11@1.0.1',
    provenance: { importedFrom: 'fixture' },
    attestations: [
      {
        name: 'Original Attestation',
        attestationLoS: 'iso_18045_high',
        bindingType: 'key',
        supportedFormats: ['dc+sd-jwt'],
      },
    ],
  })
}

function replacementAttestations(): readonly DraftAttestationInput[] {
  return [
    {
      name: 'Person Identification Data',
      attestationLoS: 'iso_18045_high',
      bindingType: 'cryptographic',
      supportedFormats: ['dc+sd-jwt', 'mso_mdoc'],
      schemaReferences: [
        {
          formatIdentifier: 'dc+sd-jwt',
          uri: 'https://issuer.example.org/schemas/pid',
          integrity: 'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=',
        },
      ],
    },
    {
      name: 'Proof of Age',
      attestationLoS: 'iso_18045_moderate',
      bindingType: 'claim',
      supportedFormats: ['dc+sd-jwt'],
    },
  ]
}

const REPLACEMENT = {
  name: 'Edited draft',
  description: 'Edited description',
  sourceUrl: 'https://issuer.example.org/rulebooks/edited',
  applicableSpec: 'ts11@1.0.1',
  attestations: replacementAttestations(),
  schemaReferences: [
    {
      formatIdentifier: 'vc+sd-jwt',
      uri: 'https://issuer.example.org/schemas/rulebook',
    },
  ],
} as const

describe('draft working-copy replacement', () => {
  test('persists metadata, attestation types and schema references', () => {
    const { registry } = setup()
    const provider = provision('one')
    const rulebook = seedDraft(registry, provider.actor)

    const content = registry.replaceDraftContent(provider.actor, rulebook.id, REPLACEMENT)

    expect(content.rulebook.name).toBe('Edited draft')
    expect(content.rulebook.description).toBe('Edited description')
    expect(content.rulebook.sourceUrl).toBe('https://issuer.example.org/rulebooks/edited')
    expect(content.rulebook.publicationStatus).toBe('draft')
    expect(content.rulebook.providerId).toBe(provider.provider.id)
    expect(content.attestations.map((attestation) => attestation.name)).toEqual([
      'Person Identification Data',
      'Proof of Age',
    ])
    expect(content.attestations[0]?.supportedFormats).toEqual(['dc+sd-jwt', 'mso_mdoc'])
    expect(content.schemaReferences).toHaveLength(2)
    expect(
      content.schemaReferences.filter((reference) => reference.attestationId !== null),
    ).toHaveLength(1)
    expect(
      content.schemaReferences.find((reference) => reference.attestationId === null),
    ).toMatchObject({
      formatIdentifier: 'vc+sd-jwt',
      uri: 'https://issuer.example.org/schemas/rulebook',
    })

    const reread = registry.getDraftContent(rulebook.id)
    expect(reread.rulebook).toEqual(content.rulebook)
    expect(reread.attestations).toEqual(content.attestations)
    expect(reread.schemaReferences).toEqual(content.schemaReferences)
    expect(registry.listAttestations(rulebook.id)).toHaveLength(2)
  })

  test('normalizes omitted description and source URL for a full replacement', () => {
    const { registry } = setup()
    const provider = provision('one')
    const rulebook = seedDraft(registry, provider.actor)

    const content = registry.replaceDraftContent(provider.actor, rulebook.id, {
      name: 'Minimal draft',
      applicableSpec: 'ts11@1.0.1',
    })

    expect(content.rulebook.description).toBe('')
    expect(content.rulebook.sourceUrl).toBeNull()
    expect(content.attestations).toEqual([])
    expect(content.schemaReferences).toEqual([])
  })

  test('requires a valid bearer token and provider ownership', () => {
    const { registry } = setup()
    const owner = provision('owner')
    const other = provision('other')
    const rulebook = seedDraft(registry, owner.actor)

    expectRegistryError(() => registry.authenticateBearer('att_unknown'), 'unauthorized')
    expectRegistryError(
      () => registry.replaceDraftContent(other.actor, rulebook.id, REPLACEMENT),
      'forbidden',
    )
    expectRegistryError(
      () => registry.replaceDraftContent(owner.actor, 'missing-rulebook', REPLACEMENT),
      'not_found',
    )
    expect(registry.getDraftContent(rulebook.id).rulebook.name).toBe('Original draft')
  })

  test('refuses published and historical rulebooks without changing them', () => {
    const { registry } = setup()
    const provider = provision('one')
    const rulebook = seedDraft(registry, provider.actor)
    registry.createRulebookVersion(provider.actor, rulebook.id, { version: '1.0' })
    registry.publishRulebookVersion(provider.actor, rulebook.id, '1.0')

    expectRegistryError(
      () => registry.replaceDraftContent(provider.actor, rulebook.id, REPLACEMENT),
      'immutable',
    )
    expect(registry.getRulebook(rulebook.id)?.publicationStatus).toBe('published')
    expect(registry.getDraftContent(rulebook.id).rulebook.name).toBe('Original draft')

    registry.createRulebookVersion(provider.actor, rulebook.id, { version: '1.1' })
    expect(registry.getRulebook(rulebook.id)?.publicationStatus).toBe('draft')
    const replaced = registry.replaceDraftContent(provider.actor, rulebook.id, REPLACEMENT)
    expect(replaced.rulebook.name).toBe('Edited draft')
    expect(registry.getRulebookVersion(rulebook.id, '1.0')?.status).toBe('published')
  })

  test('never mutates a published version artifact or digest', () => {
    const { registry } = setup()
    const provider = provision('one')
    const rulebook = seedDraft(registry, provider.actor)
    const created = registry.createRulebookVersion(provider.actor, rulebook.id, {
      version: '1.0',
    })
    const published = registry.publishRulebookVersion(provider.actor, rulebook.id, '1.0')
    expect(published.contentDigest).toBe(created.contentDigest)
    const before = registry.getRulebookVersionContent(rulebook.id, '1.0')
    if (before === null) {
      throw new Error('expected the published version content')
    }
    const beforeBytes = Buffer.from(before.bytes).toString('utf8')

    registry.createRulebookVersion(provider.actor, rulebook.id, { version: '2.0' })
    registry.replaceDraftContent(provider.actor, rulebook.id, REPLACEMENT)

    const after = registry.getRulebookVersionContent(rulebook.id, '1.0')
    expect(after?.version).toEqual(published)
    expect(after?.version.contentDigest).toBe(published.contentDigest)
    expect(Buffer.from(after?.bytes ?? new Uint8Array()).toString('utf8')).toBe(beforeBytes)
    expect(registry.getRulebookVersion(rulebook.id, '2.0')?.status).toBe('draft')
    expect(registry.getRulebook(rulebook.id)?.publicationStatus).toBe('draft')
  })

  test('keeps a renamed attestation identity through an explicit draft id', () => {
    setup()
    const owner = provision('rename')
    const rulebook = seedDraft(fixture!.registry, owner.actor)
    const before = fixture!.registry.getDraftContent(rulebook.id).attestations[0]
    if (before === undefined) {
      throw new Error('expected the seeded attestation type')
    }

    const saved = fixture!.registry.replaceDraftContent(owner.actor, rulebook.id, {
      name: rulebook.name,
      description: rulebook.description,
      sourceUrl: rulebook.sourceUrl,
      applicableSpec: rulebook.applicableSpec,
      attestations: [
        {
          id: before.id,
          name: 'Renamed Attestation',
          attestationLoS: before.attestationLoS,
          bindingType: before.bindingType,
          supportedFormats: [...before.supportedFormats],
          schemaReferences: [
            { formatIdentifier: 'dc+sd-jwt', uri: 'https://issuer.example.org/schemas/pid' },
          ],
        },
      ],
    })
    expect(saved.attestations[0]?.id).toBe(before.id)
    expect(saved.attestations[0]?.name).toBe('Renamed Attestation')

    // The frozen snapshot carries the same public schema identity.
    fixture!.registry.createRulebookVersion(owner.actor, rulebook.id, { version: '1.0.0' })
    const content = fixture!.registry.getRulebookVersionContent(rulebook.id, '1.0.0')
    if (content === null) {
      throw new Error('expected the frozen snapshot')
    }
    const snapshot = JSON.parse(Buffer.from(content.bytes).toString('utf8')) as {
      attestations: { name: string; schemaId?: string }[]
    }
    expect(snapshot.attestations[0]?.name).toBe('Renamed Attestation')
    expect(snapshot.attestations[0]?.schemaId).toBe(before.id)

    // A caller cannot mint a public identity by supplying an unknown id.
    expectRegistryError(
      () =>
        fixture!.registry.replaceDraftContent(owner.actor, rulebook.id, {
          name: rulebook.name,
          description: rulebook.description,
          sourceUrl: rulebook.sourceUrl,
          applicableSpec: rulebook.applicableSpec,
          attestations: [
            {
              id: '00000000-0000-4000-8000-000000000000',
              name: 'Forged Identity',
              attestationLoS: before.attestationLoS,
              bindingType: before.bindingType,
              supportedFormats: [...before.supportedFormats],
            },
          ],
        }),
      'invalid_input',
    )
  })

  test('renames by id and adds a new type under the old name in one save', () => {
    setup()
    const owner = provision('rename-and-add')

    const run = (reverse: boolean) => {
      const rulebook = seedDraft(fixture!.registry, owner.actor)
      const before = fixture!.registry.getDraftContent(rulebook.id).attestations[0]
      if (before === undefined) {
        throw new Error('expected the seeded attestation type')
      }
      fixture!.registry.addSchemaReference(owner.actor, rulebook.id, {
        formatIdentifier: 'dc+sd-jwt',
        uri: 'https://issuer.example.org/schemas/original',
        attestationId: before.id,
      })
      const originalReference = fixture!.registry
        .listSchemaReferences(rulebook.id)
        .find((reference) => reference.attestationId === before.id)
      if (originalReference === undefined) {
        throw new Error('expected the seeded schema reference')
      }

      const renamed = {
        id: before.id,
        name: 'Renamed Attestation',
        attestationLoS: before.attestationLoS,
        bindingType: before.bindingType,
        supportedFormats: [...before.supportedFormats],
        schemaReferences: [
          {
            formatIdentifier: 'dc+sd-jwt',
            uri: 'https://issuer.example.org/schemas/original',
          },
        ],
      }
      const added = {
        name: 'Original Attestation',
        attestationLoS: 'iso_18045_moderate',
        bindingType: 'claim',
        supportedFormats: [...before.supportedFormats],
        schemaReferences: [
          {
            formatIdentifier: 'dc+sd-jwt',
            uri: 'https://issuer.example.org/schemas/added',
          },
        ],
      }
      const saved = fixture!.registry.replaceDraftContent(owner.actor, rulebook.id, {
        name: rulebook.name,
        description: rulebook.description,
        sourceUrl: rulebook.sourceUrl,
        applicableSpec: rulebook.applicableSpec,
        attestations: reverse ? [added, renamed] : [renamed, added],
      })

      const savedRenamed = saved.attestations.find(
        (attestation) => attestation.name === 'Renamed Attestation',
      )
      const savedAdded = saved.attestations.find(
        (attestation) => attestation.name === 'Original Attestation',
      )
      expect(savedRenamed?.id).toBe(before.id)
      expect(savedAdded?.id).toBeDefined()
      expect(savedAdded?.id).not.toBe(before.id)

      // The new type gets its own schema-reference row; it must not reuse the
      // renamed type's reference just because the old name matched.
      const addedReference = saved.schemaReferences.find(
        (reference) => reference.attestationId === savedAdded?.id,
      )
      expect(addedReference?.uri).toBe('https://issuer.example.org/schemas/added')
      expect(addedReference?.id).not.toBe(originalReference.id)

      fixture!.registry.createRulebookVersion(owner.actor, rulebook.id, { version: '1.0.0' })
      const content = fixture!.registry.getRulebookVersionContent(rulebook.id, '1.0.0')
      if (content === null) {
        throw new Error('expected the frozen snapshot')
      }
      const snapshot = JSON.parse(Buffer.from(content.bytes).toString('utf8')) as {
        attestations: { name: string; schemaId?: string }[]
      }
      const schemaIds = snapshot.attestations.map((attestation) => attestation.schemaId)
      expect(schemaIds).toContain(before.id)
      expect(new Set(schemaIds).size).toBe(2)
    }

    run(false)
    run(true)
  })

  test('preserves unchanged internal metadata and row identity across a save', () => {
    const { registry } = setup()
    const provider = provision('one')
    const rulebook = registry.createRulebook(provider.actor, {
      name: 'Imported draft',
      applicableSpec: 'ts11@1.0.1',
      attestations: [
        {
          name: 'Imported attestation',
          attestationLoS: 'iso_18045_high',
          bindingType: 'key',
          supportedFormats: ['dc+sd-jwt'],
          metadata: { profile: 'ts11@1.0.1', conformance: 'conformant_subset' },
          schemaReferences: [
            {
              formatIdentifier: 'dc+sd-jwt',
              uri: 'https://issuer.example.org/schemas/pid',
              metadata: { meta: { vct: 'eu.example.pid' }, unknownMembers: { u: 2 } },
            },
          ],
        },
        {
          name: 'Unchanged attestation',
          attestationLoS: 'iso_18045_moderate',
          bindingType: 'key',
          supportedFormats: ['mso_mdoc'],
          metadata: { profile: 'ts11@1.0.1', conformance: 'partial' },
          schemaReferences: [
            {
              formatIdentifier: 'mso_mdoc',
              uri: 'https://issuer.example.org/schemas/mdl',
              metadata: { meta: { doctype_value: 'eu.example.mdl' } },
            },
          ],
        },
      ],
      schemaReferences: [
        {
          formatIdentifier: 'vc+sd-jwt',
          uri: 'https://issuer.example.org/schemas/rulebook',
          metadata: { meta: { r: 1 } },
        },
      ],
    })
    const before = registry.getDraftContent(rulebook.id)
    const attestation = before.attestations[0]
    const rulebookReference = before.schemaReferences.find(
      (reference) => reference.attestationId === null,
    )
    if (attestation === undefined || rulebookReference === undefined) {
      throw new Error('expected the seeded draft content')
    }

    const replacement = {
      name: before.rulebook.name,
      description: before.rulebook.description,
      sourceUrl: before.rulebook.sourceUrl,
      applicableSpec: before.rulebook.applicableSpec,
      attestations: before.attestations.map((candidate) => ({
        name: candidate.name,
        attestationLoS: candidate.attestationLoS,
        bindingType: candidate.bindingType,
        supportedFormats: [...candidate.supportedFormats],
        schemaReferences: before.schemaReferences
          .filter((reference) => reference.attestationId === candidate.id)
          .map((reference) => ({
            formatIdentifier: reference.formatIdentifier,
            uri: reference.uri,
            ...(reference.integrity === null ? {} : { integrity: reference.integrity }),
          })),
      })),
      schemaReferences: before.schemaReferences
        .filter((reference) => reference.attestationId === null)
        .map((reference) => ({
          formatIdentifier: reference.formatIdentifier,
          uri: reference.uri,
          ...(reference.integrity === null ? {} : { integrity: reference.integrity }),
        })),
    }

    const saved = registry.replaceDraftContent(provider.actor, rulebook.id, replacement)

    expect(saved.attestations[0]).toMatchObject({
      id: attestation.id,
      metadata: { profile: 'ts11@1.0.1', conformance: 'conformant_subset' },
    })
    expect(
      saved.schemaReferences.find((reference) => reference.attestationId === null),
    ).toMatchObject({
      id: rulebookReference.id,
      metadata: { meta: { r: 1 } },
    })
    expect(
      saved.schemaReferences.find((reference) => reference.attestationId === attestation.id),
    ).toMatchObject({
      metadata: { meta: { vct: 'eu.example.pid' }, unknownMembers: { u: 2 } },
    })

    // Changing an entry clears only that entry's internal metadata.
    const changed = registry.replaceDraftContent(provider.actor, rulebook.id, {
      ...replacement,
      attestations: [
        {
          ...replacement.attestations[0]!,
          name: 'Renamed attestation',
        },
        replacement.attestations[1]!,
      ],
      schemaReferences: [
        {
          ...replacement.schemaReferences[0]!,
          uri: 'https://issuer.example.org/schemas/rulebook-v2',
        },
      ],
    })
    expect(changed.attestations[0]).toMatchObject({
      name: 'Renamed attestation',
      metadata: {},
    })
    expect(changed.attestations[0]?.id).not.toBe(attestation.id)
    expect(
      changed.schemaReferences.find((reference) => reference.attestationId === null),
    ).toMatchObject({ metadata: {} })
    const unchangedAttestation = changed.attestations.find(
      (attestation) => attestation.name === 'Unchanged attestation',
    )
    expect(unchangedAttestation).toMatchObject({
      metadata: { profile: 'ts11@1.0.1', conformance: 'partial' },
    })
    expect(
      changed.schemaReferences.find(
        (reference) => reference.attestationId === unchangedAttestation?.id,
      ),
    ).toMatchObject({
      metadata: { meta: { doctype_value: 'eu.example.mdl' } },
    })
  })

  test('leaves the previous working copy intact when validation fails', () => {
    const { registry } = setup()
    const provider = provision('one')
    const rulebook = seedDraft(registry, provider.actor)
    const before = registry.getDraftContent(rulebook.id)

    expectRegistryError(
      () =>
        registry.replaceDraftContent(provider.actor, rulebook.id, {
          ...REPLACEMENT,
          name: '   ',
        }),
      'invalid_input',
    )
    expectRegistryError(
      () =>
        registry.replaceDraftContent(provider.actor, rulebook.id, {
          ...REPLACEMENT,
          attestations: [
            { name: 'Repeated', attestationLoS: 'iso_18045_high', bindingType: 'key' },
            { name: 'Repeated', attestationLoS: 'iso_18045_high', bindingType: 'key' },
          ],
        }),
      'invalid_input',
    )
    expectRegistryError(
      () =>
        registry.replaceDraftContent(provider.actor, rulebook.id, {
          ...REPLACEMENT,
          schemaReferences: [{ formatIdentifier: 'dc+sd-jwt', uri: 'not-a-url' }],
        }),
      'invalid_input',
    )

    const after = registry.getDraftContent(rulebook.id)
    expect(after.rulebook).toEqual(before.rulebook)
    expect(after.attestations).toEqual(before.attestations)
    expect(after.schemaReferences).toEqual(before.schemaReferences)
  })

  test('writes audit rows for replaced content', () => {
    const { registry, database } = setup()
    const provider = provision('one')
    const rulebook = seedDraft(registry, provider.actor)
    registry.replaceDraftContent(provider.actor, rulebook.id, REPLACEMENT)

    const actions = database
      .query<{ action: string }, [string]>(
        'SELECT action FROM audit_log WHERE entity_id IN (SELECT id FROM attestations WHERE rulebook_id = ?1) ORDER BY id',
      )
      .all(rulebook.id)
      .map((row) => row.action)
    expect(actions).toEqual(['attestation.create', 'attestation.create'])

    const rulebookUpdates = database
      .query<{ count: number }, [string]>(
        "SELECT COUNT(*) AS count FROM audit_log WHERE action = 'rulebook.update' AND entity_id = ?1",
      )
      .get(rulebook.id)
    expect(rulebookUpdates?.count).toBe(1)

    const replacements = database
      .query<{ count: number }, []>(
        "SELECT COUNT(*) AS count FROM audit_log WHERE action = 'attestation.delete' AND detail_json LIKE '%draft.replace%'",
      )
      .get()
    expect(replacements?.count).toBe(1)
  })
})
