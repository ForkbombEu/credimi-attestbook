// Merge, match, dedupe and isolation rules of Trusted List suggestions (#165).

import { afterEach, describe, expect, test } from 'bun:test'

import { provisionProvider } from '../registry/bootstrap'
import type { Registry } from '../registry/registry'
import { createRegistryFixture, type RegistryFixture } from '../registry/test-support'
import type { AuthenticatedActor } from '../registry/types'

import type { PublisherSuggestion } from './publisher'
import { TrustListSuggestionService, type PublisherSuggestionCatalog } from './service'

let fixture: RegistryFixture | undefined

afterEach(() => {
  fixture?.cleanup()
  fixture = undefined
})

interface Setup {
  readonly registry: Registry
  readonly actor: AuthenticatedActor
  readonly otherActor: AuthenticatedActor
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

function setup(): Setup {
  fixture = createRegistryFixture()
  const owner = provisionProvider(fixture.database, {
    name: 'Suggestion Owner',
    publicationAuthority: 'suggestion-owner',
  })
  const other = provisionProvider(fixture.database, {
    name: 'Suggestion Other',
    publicationAuthority: 'suggestion-other',
  })
  return {
    registry: fixture.registry,
    actor: owner.actor,
    otherActor: other.actor,
  }
}

function publisherReturning(
  suggestions: readonly PublisherSuggestion[],
): PublisherSuggestionCatalog {
  return { list: () => Promise.resolve(suggestions) }
}

describe('TrustListSuggestionService', () => {
  test('includes published and still-public historical versions across providers', async () => {
    const { registry, actor, otherActor } = setup()
    const first = registry.createRulebook(
      actor,
      rulebook('Public EAA Registry', [
        attestation('EAA', 'https://lists.example/eaa-v1.xml', false),
      ]) as never,
    )
    registry.createRulebookVersion(actor, first.id, { version: '1.0' })
    registry.publishRulebookVersion(actor, first.id, '1.0')
    // Reopen the working copy with a different reference and publish the next
    // version, so version 1.0 is historical but still publicly readable.
    registry.createRulebookVersion(actor, first.id, { version: '2.0' })
    registry.replaceDraftContent(actor, first.id, {
      ...rulebook('Public EAA Registry', [
        attestation('EAA', 'https://lists.example/eaa-v2.xml', false),
      ]),
      applicableSpec: 'ts11@1.0.1',
    } as never)
    registry.refreshDraftRulebookVersion(actor, first.id, '2.0')
    registry.publishRulebookVersion(actor, first.id, '2.0')

    const other = registry.createRulebook(
      otherActor,
      rulebook('Other Provider Registry', [
        attestation('PID', 'https://lists.example/pid-lote.jades', true),
      ]) as never,
    )
    registry.createRulebookVersion(otherActor, other.id, { version: '1.0' })
    registry.publishRulebookVersion(otherActor, other.id, '1.0')

    const service = new TrustListSuggestionService({ registry })
    const result = await service.suggest(actor, { query: 'eaa', limit: 10 })

    expect(result.publisherStatus).toBe('not_configured')
    expect(result.suggestions).toHaveLength(2)
    expect(result.suggestions.map((suggestion) => suggestion.url).sort()).toEqual([
      'https://lists.example/eaa-v1.xml',
      'https://lists.example/eaa-v2.xml',
    ])
    expect(result.suggestions[0]).toMatchObject({
      label: 'Public EAA Registry — EAA',
      kind: 'etsi_ts119612_tl',
      source: 'published_rulebook',
      testSource: false,
      fixture: false,
      rulebookId: first.id,
      rulebookName: 'Public EAA Registry',
    })

    const all = await service.suggest(actor, { query: 'list', limit: 10 })
    expect(all.suggestions.map((suggestion) => suggestion.url).sort()).toEqual([
      'https://lists.example/eaa-v1.xml',
      'https://lists.example/eaa-v2.xml',
      'https://lists.example/pid-lote.jades',
    ])
  })

  test('includes the caller’s own draft but never another provider’s draft', async () => {
    const { registry, actor, otherActor } = setup()
    const ownDraft = registry.createRulebook(
      actor,
      rulebook('Own Draft Rulebook', [
        attestation('Own EAA Draft', 'https://lists.example/own-draft.xml', false),
      ]) as never,
    )
    const otherDraft = registry.createRulebook(
      otherActor,
      rulebook('Other Draft Rulebook', [
        attestation('Other EAA Draft', 'https://lists.example/other-draft.xml', false),
      ]) as never,
    )

    const service = new TrustListSuggestionService({ registry })
    const result = await service.suggest(actor, { query: 'draft', limit: 10 })

    expect(result.suggestions).toHaveLength(1)
    expect(result.suggestions[0]).toEqual({
      label: 'Own EAA Draft (saved draft)',
      url: 'https://lists.example/own-draft.xml',
      kind: 'etsi_ts119612_tl',
      source: 'own_draft',
      testSource: false,
      fixture: false,
    })
    // No rulebook or provider ownership metadata leaves a draft row.
    expect(result.suggestions[0]).not.toHaveProperty('rulebookId')
    expect(result.suggestions[0]).not.toHaveProperty('rulebookName')
    expect(result.suggestions[0]?.url).not.toBe(`https://lists.example/other-draft.xml`)

    const adminView = await service.suggest(otherActor, { query: 'draft', limit: 10 })
    expect(adminView.suggestions.map((suggestion) => suggestion.url)).toEqual([
      'https://lists.example/other-draft.xml',
    ])
    expect(ownDraft.id).not.toBe(otherDraft.id)
  })

  test('matches display label and URL case-insensitively and bounds the result', async () => {
    const { registry, actor } = setup()
    const rulebookRecord = registry.createRulebook(
      actor,
      rulebook('Mixed Case Registry', [
        attestation('PID', 'https://lists.example/PID-Trusted-List.xml', false),
        attestation('EAA', 'https://lists.example/EAA-LoTE.jades', true),
      ]) as never,
    )
    registry.createRulebookVersion(actor, rulebookRecord.id, { version: '1.0' })
    registry.publishRulebookVersion(actor, rulebookRecord.id, '1.0')

    const service = new TrustListSuggestionService({ registry })
    expect(
      (await service.suggest(actor, { query: 'mixed case', limit: 10 })).suggestions,
    ).toHaveLength(2)
    expect(
      (await service.suggest(actor, { query: 'pid-trusted', limit: 10 })).suggestions.map(
        (suggestion) => suggestion.kind,
      ),
    ).toEqual(['etsi_ts119612_tl'])
    expect(
      (await service.suggest(actor, { query: 'eaa-lote', limit: 10 })).suggestions.map(
        (suggestion) => suggestion.kind,
      ),
    ).toEqual(['etsi_ts119602_lote'])

    const bounded = await service.suggest(actor, { query: '', limit: 1 })
    expect(bounded.suggestions).toHaveLength(1)
  })

  test('deduplicates equivalent URL/kind pairs and prefers the public reference', async () => {
    const { registry, actor } = setup()
    const published = registry.createRulebook(
      actor,
      rulebook('Published Registry', [
        attestation('EAA', 'https://lists.example/shared.xml', false),
      ]) as never,
    )
    registry.createRulebookVersion(actor, published.id, { version: '1.0' })
    registry.publishRulebookVersion(actor, published.id, '1.0')
    registry.createRulebook(
      actor,
      rulebook('Draft Registry', [
        attestation('EAA', 'https://lists.example/shared.xml', false),
      ]) as never,
    )

    const publisher = publisherReturning([
      {
        label: 'Shared XML',
        url: 'https://lists.example/shared.xml',
        kind: 'etsi_ts119612_tl',
        source: 'publisher',
        testSource: true,
        fixture: false,
      },
    ])
    const service = new TrustListSuggestionService({ registry, publisher })
    const result = await service.suggest(actor, { query: 'shared', limit: 10 })

    expect(result.suggestions).toHaveLength(1)
    expect(result.suggestions[0]).toMatchObject({
      source: 'published_rulebook',
      rulebookName: 'Published Registry',
    })
  })

  test('puts explicitly broken fixtures behind regular matches', async () => {
    const { registry, actor } = setup()
    registry.createRulebook(
      actor,
      rulebook('Regular Registry', [
        attestation('EAA', 'https://lists.example/regular.xml', false),
      ]) as never,
    )
    const publisher = publisherReturning([
      {
        label: 'Broken Regular (test fixture)',
        url: 'https://lists.example/regular-fixture.xml',
        kind: 'etsi_ts119612_tl',
        source: 'publisher',
        testSource: true,
        fixture: true,
      },
      {
        label: 'Regular Publisher List',
        url: 'https://lists.example/regular-publisher.xml',
        kind: 'etsi_ts119612_tl',
        source: 'publisher',
        testSource: true,
        fixture: false,
      },
    ])
    const service = new TrustListSuggestionService({ registry, publisher })
    const result = await service.suggest(actor, { query: 'regular', limit: 10 })

    expect(result.publisherStatus).toBe('ok')
    expect(result.suggestions.map((suggestion) => suggestion.fixture)).toEqual([false, false, true])
    expect(result.suggestions.at(-1)?.url).toBe('https://lists.example/regular-fixture.xml')
  })

  test('contains a Publisher failure and still returns local suggestions', async () => {
    const { registry, actor } = setup()
    registry.createRulebook(
      actor,
      rulebook('Local Registry', [
        attestation('EAA', 'https://lists.example/local.xml', false),
      ]) as never,
    )

    const publisher: PublisherSuggestionCatalog = {
      list: () => Promise.reject(new Error('network down')),
    }
    const service = new TrustListSuggestionService({ registry, publisher })
    const result = await service.suggest(actor, { query: 'local', limit: 10 })

    expect(result.publisherStatus).toBe('unavailable')
    expect(result.suggestions.map((suggestion) => suggestion.url)).toEqual([
      'https://lists.example/local.xml',
    ])
  })

  test('is deterministic across calls for an unchanged state', async () => {
    const { registry, actor } = setup()
    const repeatable = registry.createRulebook(
      actor,
      rulebook('Repeatable Registry', [
        attestation('Zeta', 'https://lists.example/zeta.xml', false),
        attestation('Alpha', 'https://lists.example/alpha.xml', false),
      ]) as never,
    )
    registry.createRulebookVersion(actor, repeatable.id, { version: '1.0' })
    registry.publishRulebookVersion(actor, repeatable.id, '1.0')
    const service = new TrustListSuggestionService({ registry })
    const first = await service.suggest(actor, { query: 'repeatable', limit: 10 })
    const second = await service.suggest(actor, { query: 'repeatable', limit: 10 })
    expect(second.suggestions).toEqual(first.suggestions)
    expect(first.suggestions.map((suggestion) => suggestion.label)).toEqual([
      'Repeatable Registry — Alpha',
      'Repeatable Registry — Zeta',
    ])
  })
})
