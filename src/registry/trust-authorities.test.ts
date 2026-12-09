// Per-attestation trust authorities in the draft working copy and frozen
// versions (#163). These tests exercise the real service and SQLite storage:
// validation with entry paths, per-attestation isolation, ownership, restart
// persistence, version inheritance and legacy-compatible snapshots.

import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Registry } from './registry'
import { provisionProvider } from './bootstrap'
import { isRegistryError, RegistryError } from './errors'
import { openMigratedDatabase, createRegistryFixture, type RegistryFixture } from './test-support'
import { sha256Hex } from './digest'
import type {
  CreateAttestationInput,
  DraftAttestationInput,
  ReplaceDraftContentInput,
  TrustAuthority,
} from './types'
import { parseRulebookVersionDocument } from './versioning'

let fixture: RegistryFixture | undefined

afterEach(() => {
  fixture?.cleanup()
  fixture = undefined
})

function setup(): RegistryFixture {
  fixture = createRegistryFixture()
  return fixture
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

function attestation(
  name: string,
  trustedAuthorities?: readonly TrustAuthority[],
): CreateAttestationInput {
  return {
    name,
    attestationLoS: 'iso_18045_high',
    bindingType: 'key',
    supportedFormats: ['dc+sd-jwt'],
    ...(trustedAuthorities === undefined ? {} : { trustedAuthorities }),
  }
}

function content(
  attestations: readonly CreateAttestationInput[],
  overrides: Partial<ReplaceDraftContentInput> = {},
): ReplaceDraftContentInput {
  return {
    name: 'Trust Authority Rulebook',
    description: 'Draft with declared trust authorities.',
    sourceUrl: 'https://issuer.example.org/rulebooks/trust',
    applicableSpec: 'ts11@1.0.1',
    attestations,
    schemaReferences: [],
    ...overrides,
  }
}

function draftAttestations(input: ReplaceDraftContentInput): DraftAttestationInput[] {
  return (input.attestations ?? []).map((entry) => ({
    name: entry.name,
    attestationLoS: entry.attestationLoS,
    bindingType: entry.bindingType,
    ...(entry.supportedFormats === undefined ? {} : { supportedFormats: entry.supportedFormats }),
    ...(entry.trustedAuthorities === undefined
      ? {}
      : { trustedAuthorities: entry.trustedAuthorities }),
    ...(entry.schemaReferences === undefined ? {} : { schemaReferences: entry.schemaReferences }),
  }))
}

function registryError(action: () => unknown): RegistryError {
  try {
    action()
  } catch (error) {
    expect(error).toBeInstanceOf(RegistryError)
    if (isRegistryError(error)) {
      return error
    }
  }
  throw new Error('expected a RegistryError')
}

describe('trust authorities in the draft working copy', () => {
  test('isolates a different authority set per attestation type', () => {
    const { registry } = setup()
    const { actor } = provisionProvider(fixture!.database, {
      name: 'Authority Provider',
      publicationAuthority: 'authority-provider',
    })

    const rulebook = registry.createRulebook(
      actor,
      content([
        attestation('PID', [LOTE, AKI, FEDERATION]),
        attestation('Badge', [TRUSTED_LIST]),
        attestation('Plain'),
      ]),
    )
    const draft = registry.getDraftContent(rulebook.id)

    expect(draft.attestations.map((entry) => entry.name)).toEqual(['PID', 'Badge', 'Plain'])
    expect(draft.attestations[0]?.trustedAuthorities).toEqual([LOTE, AKI, FEDERATION])
    expect(draft.attestations[1]?.trustedAuthorities).toEqual([TRUSTED_LIST])
    expect(draft.attestations[2]?.trustedAuthorities).toEqual([])
    expect(registry.listAttestations(rulebook.id)[1]?.trustedAuthorities).toEqual([TRUSTED_LIST])
  })

  test('accepts both list flags and all three framework types', () => {
    const { registry } = setup()
    const { actor } = provisionProvider(fixture!.database, {
      name: 'Flags Provider',
      publicationAuthority: 'flags-provider',
    })
    const rulebook = registry.createRulebook(
      actor,
      content([attestation('PID', [LOTE, TRUSTED_LIST, AKI, FEDERATION])]),
    )

    expect(registry.getDraftContent(rulebook.id).attestations[0]?.trustedAuthorities).toEqual([
      LOTE,
      TRUSTED_LIST,
      AKI,
      FEDERATION,
    ])
  })

  test('stores authority URIs exactly as authored and freezes the exact values', () => {
    const { registry } = setup()
    const { actor } = provisionProvider(fixture!.database, {
      name: 'Verbatim Provider',
      publicationAuthority: 'verbatim-provider',
    })
    const federation = {
      frameworkType: 'openid_federation' as const,
      value: 'https://federation.example.org',
    }
    const trustedList = {
      frameworkType: 'etsi_tl' as const,
      value: 'HTTPS://Lists.Example.org/tl.xml',
      isLOTE: false,
    }
    const federationWithPort = {
      frameworkType: 'openid_federation' as const,
      value: 'https://federation.example.org:8443/entities/issuer',
    }
    const federationWithIpv6 = {
      frameworkType: 'openid_federation' as const,
      value: 'https://[2001:db8::1]/e',
    }
    const trustedListWithQuery = {
      frameworkType: 'etsi_tl' as const,
      value: 'https://lists.example.org/tl.xml?x=1#f',
      isLOTE: true,
    }
    const trustedListWithEscape = {
      frameworkType: 'etsi_tl' as const,
      value: 'https://lists.example.org/a%20b',
      isLOTE: false,
    }
    const authorities = [
      federation,
      trustedList,
      federationWithPort,
      federationWithIpv6,
      trustedListWithQuery,
      trustedListWithEscape,
    ]
    const rulebook = registry.createRulebook(actor, content([attestation('PID', authorities)]))

    expect(registry.getDraftContent(rulebook.id).attestations[0]?.trustedAuthorities).toEqual(
      authorities,
    )

    registry.createRulebookVersion(actor, rulebook.id, { version: '1.0' })
    const frozen = registry.getRulebookVersionContent(rulebook.id, '1.0')
    if (frozen === null) {
      throw new Error('the frozen version must be readable')
    }
    expect(parseRulebookVersionDocument(frozen.bytes).attestations[0]?.trustedAuthorities).toEqual(
      authorities,
    )
    expect(new TextDecoder().decode(frozen.bytes)).toContain(
      '"value":"https://federation.example.org"',
    )
    expect(new TextDecoder().decode(frozen.bytes)).not.toContain(
      '"value":"https://federation.example.org/"',
    )
  })

  test('rejects invalid entries with the path of the invalid entry', () => {
    const { registry } = setup()
    const { actor } = provisionProvider(fixture!.database, {
      name: 'Invalid Provider',
      publicationAuthority: 'invalid-provider',
    })
    const cases: readonly {
      readonly name: string
      readonly authorities: readonly unknown[]
      readonly path: string
    }[] = [
      {
        name: 'unsupported framework',
        authorities: [{ frameworkType: 'x509', value: 'https://example.org/aki' }],
        path: 'trustedAuthorities[0].frameworkType',
      },
      {
        name: 'missing value',
        authorities: [{ frameworkType: 'aki' }],
        path: 'trustedAuthorities[0].value',
      },
      {
        name: 'missing explicit list flag',
        authorities: [{ frameworkType: 'etsi_tl', value: 'https://lists.example.org/tl' }],
        path: 'trustedAuthorities[0].isLOTE',
      },
      {
        name: 'non-boolean list flag',
        authorities: [
          { frameworkType: 'etsi_tl', value: 'https://lists.example.org/tl', isLOTE: 'true' },
        ],
        path: 'trustedAuthorities[0].isLOTE',
      },
      {
        name: 'list flag on AKI',
        authorities: [{ frameworkType: 'aki', value: AKI.value, isLOTE: false }],
        path: 'trustedAuthorities[0].isLOTE',
      },
      {
        name: 'list flag on Federation',
        authorities: [
          { frameworkType: 'openid_federation', value: FEDERATION.value, isLOTE: true },
        ],
        path: 'trustedAuthorities[0].isLOTE',
      },
      {
        name: 'non-absolute Trusted List URI',
        authorities: [{ frameworkType: 'etsi_tl', value: 'not-a-url', isLOTE: false }],
        path: 'trustedAuthorities[0].value',
      },
      {
        name: 'Trusted List URI with a space',
        authorities: [
          { frameworkType: 'etsi_tl', value: 'https://lists.example.org/a b', isLOTE: false },
        ],
        path: 'trustedAuthorities[0].value',
      },
      {
        name: 'Trusted List URI with non-ASCII characters',
        authorities: [
          { frameworkType: 'etsi_tl', value: 'https://lists.exämple.org/tl', isLOTE: false },
        ],
        path: 'trustedAuthorities[0].value',
      },
      {
        name: 'Trusted List URI with a non-http scheme',
        authorities: [
          { frameworkType: 'etsi_tl', value: 'ftp://lists.example.org/tl', isLOTE: false },
        ],
        path: 'trustedAuthorities[0].value',
      },
      {
        name: 'Federation Entity Identifier over http',
        authorities: [
          {
            frameworkType: 'openid_federation',
            value: 'http://federation.example.org/entity',
          },
        ],
        path: 'trustedAuthorities[0].value',
      },
      {
        name: 'Federation Entity Identifier with a query',
        authorities: [
          {
            frameworkType: 'openid_federation',
            value: 'https://federation.example.org/entity?x=1',
          },
        ],
        path: 'trustedAuthorities[0].value',
      },
      {
        name: 'Federation Entity Identifier with an empty query',
        authorities: [
          {
            frameworkType: 'openid_federation',
            value: 'https://federation.example.org?',
          },
        ],
        path: 'trustedAuthorities[0].value',
      },
      {
        name: 'Federation Entity Identifier with a fragment',
        authorities: [
          {
            frameworkType: 'openid_federation',
            value: 'https://federation.example.org/entity#f',
          },
        ],
        path: 'trustedAuthorities[0].value',
      },
      {
        name: 'Federation Entity Identifier with an empty fragment',
        authorities: [
          {
            frameworkType: 'openid_federation',
            value: 'https://federation.example.org/e#',
          },
        ],
        path: 'trustedAuthorities[0].value',
      },
      {
        name: 'Federation Entity Identifier with empty query and fragment',
        authorities: [
          {
            frameworkType: 'openid_federation',
            value: 'https://federation.example.org/e?#',
          },
        ],
        path: 'trustedAuthorities[0].value',
      },
      {
        name: 'Federation Entity Identifier without a host',
        authorities: [
          {
            frameworkType: 'openid_federation',
            value: 'https:///federation.example.org',
          },
        ],
        path: 'trustedAuthorities[0].value',
      },
      {
        name: 'Federation Entity Identifier with empty userinfo',
        authorities: [
          {
            frameworkType: 'openid_federation',
            value: 'https://@federation.example.org/e',
          },
        ],
        path: 'trustedAuthorities[0].value',
      },
      {
        name: 'Federation Entity Identifier with embedded credentials',
        authorities: [
          {
            frameworkType: 'openid_federation',
            value: 'https://user:pw@federation.example.org/entity',
          },
        ],
        path: 'trustedAuthorities[0].value',
      },
      {
        name: 'Federation Entity Identifier with a malformed percent escape',
        authorities: [
          {
            frameworkType: 'openid_federation',
            value: 'https://federation.example.org/%zz',
          },
        ],
        path: 'trustedAuthorities[0].value',
      },
      {
        name: 'Federation Entity Identifier with a bare percent',
        authorities: [
          {
            frameworkType: 'openid_federation',
            value: 'https://federation.example.org/%',
          },
        ],
        path: 'trustedAuthorities[0].value',
      },
      {
        name: 'Trusted List URI without a host',
        authorities: [
          {
            frameworkType: 'etsi_tl',
            value: 'https:///lists.example.org/tl.xml',
            isLOTE: false,
          },
        ],
        path: 'trustedAuthorities[0].value',
      },
      {
        name: 'Trusted List URI with a malformed percent escape',
        authorities: [
          {
            frameworkType: 'etsi_tl',
            value: 'https://lists.example.org/%zz',
            isLOTE: false,
          },
        ],
        path: 'trustedAuthorities[0].value',
      },
      {
        name: 'invalid base64url AKI',
        authorities: [{ frameworkType: 'aki', value: 'not base64url!' }],
        path: 'trustedAuthorities[0].value',
      },
      {
        name: 'exact duplicate',
        authorities: [LOTE, LOTE],
        path: 'trustedAuthorities[1]',
      },
      {
        name: 'same Trusted List URI with a different list flag',
        authorities: [LOTE, { ...LOTE, isLOTE: false }],
        path: 'trustedAuthorities[1]',
      },
    ]

    for (const testCase of cases) {
      const error = registryError(() =>
        registry.createRulebook(
          actor,
          content([
            attestation(`Invalid ${testCase.name}`, testCase.authorities as TrustAuthority[]),
          ]),
        ),
      )
      expect(error.code).toBe('invalid_input')
      expect(error.message).toContain(`attestations[0].${testCase.path}`)
    }
  })

  test('rejects a non-array collection and too many entries', () => {
    const { registry } = setup()
    const { actor } = provisionProvider(fixture!.database, {
      name: 'Bounds Provider',
      publicationAuthority: 'bounds-provider',
    })

    const notArray = registryError(() =>
      registry.createRulebook(actor, {
        ...content([attestation('PID')]),
        attestations: [
          {
            ...attestation('PID'),
            trustedAuthorities: 'not-an-array',
          } as unknown as CreateAttestationInput,
        ],
      }),
    )
    expect(notArray.message).toContain('trustedAuthorities must be an array')

    const tooMany = registryError(() =>
      registry.createRulebook(
        actor,
        content([
          attestation(
            'PID',
            Array.from({ length: 33 }, () => ({ ...AKI })),
          ),
        ]),
      ),
    )
    expect(tooMany.message).toContain('at most 32 items')
  })

  test('keeps authorities when a legacy-shaped draft replacement omits the member', () => {
    const { registry } = setup()
    const { actor } = provisionProvider(fixture!.database, {
      name: 'Omit Provider',
      publicationAuthority: 'omit-provider',
    })
    const rulebook = registry.createRulebook(actor, content([attestation('PID', [LOTE])]))
    const replace = content([attestation('PID', undefined), attestation('Badge', [TRUSTED_LIST])])

    const saved = registry.replaceDraftContent(actor, rulebook.id, replace)
    expect(saved.attestations[0]?.trustedAuthorities).toEqual([LOTE])
    expect(saved.attestations[1]?.trustedAuthorities).toEqual([TRUSTED_LIST])

    const cleared = registry.replaceDraftContent(
      actor,
      rulebook.id,
      content([attestation('PID', [])]),
    )
    expect(cleared.attestations[0]?.trustedAuthorities).toEqual([])
  })

  test('updates one attestation authority set and omits changes when unchanged', () => {
    const { registry } = setup()
    const { actor } = provisionProvider(fixture!.database, {
      name: 'Update Provider',
      publicationAuthority: 'update-provider',
    })
    const rulebook = registry.createRulebook(actor, content([attestation('PID', [LOTE])]))
    const [created] = registry.listAttestations(rulebook.id)
    if (created === undefined) {
      throw new Error('the fixture must create an attestation type')
    }

    const updated = registry.updateAttestation(actor, rulebook.id, created.id, {
      trustedAuthorities: [AKI, FEDERATION],
    })
    expect(updated.trustedAuthorities).toEqual([AKI, FEDERATION])
    expect(registry.getDraftContent(rulebook.id).attestations[0]?.trustedAuthorities).toEqual([
      AKI,
      FEDERATION,
    ])

    const unchanged = registry.updateAttestation(actor, rulebook.id, created.id, { name: 'PID' })
    expect(unchanged.trustedAuthorities).toEqual([AKI, FEDERATION])
  })

  test('denies cross-provider authority writes', () => {
    const { registry, database } = setup()
    const owner = provisionProvider(database, {
      name: 'Owner Provider',
      publicationAuthority: 'owner-provider',
    })
    const other = provisionProvider(database, {
      name: 'Other Provider',
      publicationAuthority: 'other-provider',
    })
    const rulebook = registry.createRulebook(owner.actor, content([attestation('PID', [LOTE])]))
    const [created] = registry.listAttestations(rulebook.id)
    if (created === undefined) {
      throw new Error('the fixture must create an attestation type')
    }

    const replaceError = registryError(() =>
      registry.replaceDraftContent(
        other.actor,
        rulebook.id,
        content([attestation('PID', [FEDERATION])]),
      ),
    )
    expect(replaceError.code).toBe('forbidden')

    const updateError = registryError(() =>
      registry.updateAttestation(other.actor, rulebook.id, created.id, {
        trustedAuthorities: [FEDERATION],
      }),
    )
    expect(updateError.code).toBe('forbidden')

    expect(registry.getDraftContent(rulebook.id).attestations[0]?.trustedAuthorities).toEqual([
      LOTE,
    ])
  })

  test('persists authorities across a database reopen', () => {
    const directory = mkdtempSync(join(tmpdir(), 'attestbook-trust-authorities-'))
    const databasePath = join(directory, 'attestbook.sqlite')
    let database = openMigratedDatabase(databasePath)
    try {
      const registry = new Registry({ database })
      const { actor } = provisionProvider(database, {
        name: 'Restart Provider',
        publicationAuthority: 'restart-provider',
      })
      const rulebook = registry.createRulebook(
        actor,
        content([attestation('PID', [LOTE, AKI, FEDERATION])]),
      )
      database.close()

      database = openMigratedDatabase(databasePath)
      const reopened = new Registry({ database })
      expect(reopened.getDraftContent(rulebook.id).attestations[0]?.trustedAuthorities).toEqual([
        LOTE,
        AKI,
        FEDERATION,
      ])
    } finally {
      try {
        database.close()
      } catch {
        // Already closed by the assertion path.
      }
      rmSync(directory, { recursive: true, force: true })
    }
  })
})

describe('trust authorities in frozen versions', () => {
  test('freezes authorities deterministically in the applicable attestation type only', () => {
    const { registry } = setup()
    const { actor } = provisionProvider(fixture!.database, {
      name: 'Version Provider',
      publicationAuthority: 'version-provider',
    })
    const rulebook = registry.createRulebook(
      actor,
      content([attestation('PID', [LOTE, AKI]), attestation('Badge', [FEDERATION])]),
    )
    const version = registry.createRulebookVersion(actor, rulebook.id, { version: '1.0' })
    const contentRead = registry.getRulebookVersionContent(rulebook.id, '1.0')
    if (contentRead === null) {
      throw new Error('the frozen version must be readable')
    }

    expect(sha256Hex(contentRead.bytes)).toBe(version.contentDigest)
    const document = parseRulebookVersionDocument(contentRead.bytes)
    expect(document.attestations[0]?.trustedAuthorities).toEqual([LOTE, AKI])
    expect(document.attestations[1]?.trustedAuthorities).toEqual([FEDERATION])

    const repeated = registry.getRulebookVersionContent(rulebook.id, '1.0')
    expect(repeated?.bytes).toEqual(contentRead.bytes)
  })

  test('omits an empty authority member so legacy snapshot bytes are unchanged', () => {
    const { registry } = setup()
    const { actor } = provisionProvider(fixture!.database, {
      name: 'Empty Version Provider',
      publicationAuthority: 'empty-version-provider',
    })
    const rulebook = registry.createRulebook(actor, content([attestation('PID')]))
    registry.createRulebookVersion(actor, rulebook.id, { version: '1.0' })
    const contentRead = registry.getRulebookVersionContent(rulebook.id, '1.0')
    if (contentRead === null) {
      throw new Error('the frozen version must be readable')
    }
    const serialized = new TextDecoder().decode(contentRead.bytes)
    expect(serialized).not.toContain('trustedAuthorities')
    expect(
      parseRulebookVersionDocument(contentRead.bytes).attestations[0]?.trustedAuthorities,
    ).toEqual([])
  })

  test('inherits the published values into the next editable copy without mutating frozen bytes', () => {
    const { registry } = setup()
    const { actor } = provisionProvider(fixture!.database, {
      name: 'Inherit Provider',
      publicationAuthority: 'inherit-provider',
    })
    const rulebook = registry.createRulebook(
      actor,
      content([attestation('PID', [LOTE, AKI, FEDERATION])]),
    )
    const first = registry.createRulebookVersion(actor, rulebook.id, { version: '1.0' })
    registry.publishRulebookVersion(actor, rulebook.id, '1.0')
    const frozenBytes = registry.getRulebookVersionContent(rulebook.id, '1.0')?.bytes
    if (frozenBytes === undefined) {
      throw new Error('the published version must be readable')
    }

    registry.createRulebookVersion(actor, rulebook.id, { version: '1.1' })
    expect(registry.getDraftContent(rulebook.id).attestations[0]?.trustedAuthorities).toEqual([
      LOTE,
      AKI,
      FEDERATION,
    ])

    const current = content([attestation('PID', [LOTE, AKI, FEDERATION])])
    const edited: ReplaceDraftContentInput = {
      ...current,
      attestations: draftAttestations({
        ...current,
        attestations: [
          {
            ...attestation('PID', [LOTE, AKI]),
          },
        ],
      }),
    }
    registry.replaceDraftContent(actor, rulebook.id, edited)
    expect(registry.getDraftContent(rulebook.id).attestations[0]?.trustedAuthorities).toEqual([
      LOTE,
      AKI,
    ])

    const publishedAgain = registry.getRulebookVersionContent(rulebook.id, '1.0')
    expect(publishedAgain?.bytes).toEqual(frozenBytes)
    expect(registry.verifyRulebookVersionDigest(rulebook.id, '1.0')?.verified).toBe(true)
    expect(registry.getRulebookVersion(rulebook.id, '1.0')?.contentDigest).toBe(first.contentDigest)
  })
})
