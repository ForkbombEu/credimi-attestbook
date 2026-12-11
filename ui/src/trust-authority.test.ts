// Unit tests for the trust-authority authoring helpers (#164).
//
// They cover the three TS11 v1.0.1 models, both list kinds, manual values,
// editing and removal, model switching, duplicate refusal and the server
// finding grouping the editor renders by row.

import { describe, expect, test } from 'vitest'

import {
  addTrustAuthority,
  isBase64Url,
  removeTrustAuthority,
  replaceTrustAuthority,
  trustAuthorityDraft,
  trustAuthorityFindings,
  trustAuthorityListKindForSuggestion,
  trustAuthorityPayload,
  trustAuthorityRows,
  trustAuthorityTypeLabel,
  trustListSuggestionKindLabel,
  trustListSuggestionSourceLabel,
  validateTrustAuthorityDraft,
  type TrustAuthorityDraft,
} from './trust-authority'
import type { DraftAttestation, DraftTrustAuthority } from './types'

const LOTE: DraftTrustAuthority = {
  frameworkType: 'etsi_tl',
  value: 'https://lists.example.org/pid-lote',
  isLOTE: true,
}

const TRUSTED_LIST: DraftTrustAuthority = {
  frameworkType: 'etsi_tl',
  value: 'https://lists.example.org/pid-tl',
  isLOTE: false,
}

const AKI: DraftTrustAuthority = {
  frameworkType: 'aki',
  value: 'AAECAwQFBgcICQoLDA0ODw',
}

const FEDERATION: DraftTrustAuthority = {
  frameworkType: 'openid_federation',
  value: 'https://federation.example.org/entities/issuer',
}

function draft(overrides: Partial<TrustAuthorityDraft> = {}): TrustAuthorityDraft {
  return {
    frameworkType: 'etsi_tl',
    value: 'https://lists.example.org/pid',
    listKind: 'tl',
    ...overrides,
  }
}

function documentText(authorities: readonly DraftTrustAuthority[] = []): string {
  return JSON.stringify(
    {
      name: 'PID Rulebook',
      attestations: [
        {
          name: 'Person Identification Data',
          attestationLoS: 'iso_18045_high',
          bindingType: 'key',
          supportedFormats: ['dc+sd-jwt'],
          trustedAuthorities: authorities,
          schemaReferences: [],
        },
      ],
      schemaReferences: [],
    },
    null,
    2,
  )
}

describe('trust-authority payloads', () => {
  test('sends the explicit list kind for both ETSI list kinds', () => {
    expect(trustAuthorityPayload(draft({ listKind: 'tl' }))).toEqual({
      frameworkType: 'etsi_tl',
      value: 'https://lists.example.org/pid',
      isLOTE: false,
    })
    expect(trustAuthorityPayload(draft({ listKind: 'lote' }))).toEqual({
      frameworkType: 'etsi_tl',
      value: 'https://lists.example.org/pid',
      isLOTE: true,
    })
  })

  test('drops the obsolete list flag when the model changes', () => {
    const aki = trustAuthorityPayload(draft({ frameworkType: 'aki', value: AKI.value }))
    expect(aki).toEqual({ frameworkType: 'aki', value: AKI.value })
    expect('isLOTE' in aki).toBe(false)

    const federation = trustAuthorityPayload(
      draft({ frameworkType: 'openid_federation', value: FEDERATION.value, listKind: 'lote' }),
    )
    expect(federation).toEqual({ frameworkType: 'openid_federation', value: FEDERATION.value })
    expect('isLOTE' in federation).toBe(false)
  })

  test('editing an existing declaration keeps its list kind', () => {
    expect(trustAuthorityDraft(LOTE)).toEqual({
      frameworkType: 'etsi_tl',
      value: LOTE.value,
      listKind: 'lote',
    })
    expect(trustAuthorityDraft(AKI)).toEqual({
      frameworkType: 'aki',
      value: AKI.value,
      listKind: 'tl',
    })
  })
})

describe('trust-authority validation', () => {
  test('accepts manually entered values for all three models', () => {
    expect(validateTrustAuthorityDraft(draft({ value: TRUSTED_LIST.value })).payload).toEqual(
      TRUSTED_LIST,
    )
    expect(
      validateTrustAuthorityDraft(draft({ value: LOTE.value, listKind: 'lote' })).payload,
    ).toEqual(LOTE)
    expect(
      validateTrustAuthorityDraft(draft({ frameworkType: 'aki', value: AKI.value })).payload,
    ).toEqual(AKI)
    expect(
      validateTrustAuthorityDraft(
        draft({ frameworkType: 'openid_federation', value: FEDERATION.value }),
      ).payload,
    ).toEqual(FEDERATION)
  })

  test('refuses an empty or oversized value', () => {
    expect(validateTrustAuthorityDraft(draft({ value: '   ' })).errors.value).toContain(
      'Trusted List URL is required',
    )
    expect(
      validateTrustAuthorityDraft(draft({ value: `https://lists.example.org/${'a'.repeat(2048)}` }))
        .errors.value,
    ).toContain('at most 2048 characters')
  })

  test('requires a base64url Authority Key Identifier', () => {
    expect(isBase64Url(AKI.value)).toBe(true)
    expect(isBase64Url('AAECAwQFBgcICQoLDA0ODw==')).toBe(true)
    expect(isBase64Url('A')).toBe(false)
    expect(isBase64Url('AAECAwQFBgcICQoLDA0ODw=')).toBe(false)
    expect(
      validateTrustAuthorityDraft(draft({ frameworkType: 'aki', value: 'not base64!' })).errors
        .value,
    ).toContain('base64url')
  })

  test('requires an https Entity Identifier without a query or fragment', () => {
    for (const value of [
      'http://federation.example.org/entities/issuer',
      'https://federation.example.org/entities/issuer?x=1',
      'https://federation.example.org/entities/issuer#anchor',
      'https://user@federation.example.org/entities/issuer',
      'https:///entities/issuer',
    ]) {
      expect(
        validateTrustAuthorityDraft(draft({ frameworkType: 'openid_federation', value })).errors
          .value,
      ).toBeDefined()
    }
  })

  test('requires an absolute http(s) Trusted List URL with a host', () => {
    for (const value of [
      'lists.example.org/pid',
      'ftp://lists.example.org/pid',
      'https:///pid',
      'https://user:secret@lists.example.org/pid',
    ]) {
      expect(validateTrustAuthorityDraft(draft({ value })).errors.value).toBeDefined()
    }
  })

  test('refuses a declaration another row already makes', () => {
    const other = draft({ value: 'https://lists.example.org/pid' })
    const current = draft({ value: 'https://lists.example.org/pid' })
    expect(validateTrustAuthorityDraft(current, [other]).errors.value).toContain(
      'duplicates another trust authority',
    )
  })
})

describe('trust-authority document edits', () => {
  test('adds, replaces and removes declarations without dropping other members', () => {
    const initial = JSON.stringify({
      name: 'PID Rulebook',
      unknownMember: { keep: true },
      attestations: [
        {
          name: 'Person Identification Data',
          attestationLoS: 'iso_18045_high',
          bindingType: 'key',
          supportedFormats: ['dc+sd-jwt'],
          unknownAttestationMember: 'keep',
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
    })

    const added = addTrustAuthority(initial, 0, TRUSTED_LIST)
    expect(added.ok).toBe(true)
    if (!added.ok) {
      return
    }
    // An attestation without the member gains an explicit array.
    const parsed = JSON.parse(added.text) as {
      readonly unknownMember: { readonly keep: boolean }
      readonly attestations: readonly {
        readonly unknownAttestationMember: string
        readonly trustedAuthorities: readonly DraftTrustAuthority[]
      }[]
    }
    expect(parsed.unknownMember).toEqual({ keep: true })
    expect(parsed.attestations[0]?.unknownAttestationMember).toBe('keep')
    expect(parsed.attestations[0]?.trustedAuthorities).toEqual([TRUSTED_LIST])

    const withLote = addTrustAuthority(added.text, 0, LOTE)
    expect(withLote.ok).toBe(true)
    if (!withLote.ok) {
      return
    }

    const replaced = replaceTrustAuthority(withLote.text, 0, 0, AKI)
    expect(replaced.ok).toBe(true)
    if (!replaced.ok) {
      return
    }
    expect(
      (JSON.parse(replaced.text) as { attestations: { trustedAuthorities: unknown }[] })
        .attestations[0]?.trustedAuthorities,
    ).toEqual([AKI, LOTE])

    const removed = removeTrustAuthority(replaced.text, 0, 1)
    expect(removed.ok).toBe(true)
    if (!removed.ok) {
      return
    }
    expect(
      (JSON.parse(removed.text) as { attestations: { trustedAuthorities: unknown }[] })
        .attestations[0]?.trustedAuthorities,
    ).toEqual([AKI])
  })

  test('preserves the two list kinds through an edit', () => {
    const added = addTrustAuthority(documentText(), 0, TRUSTED_LIST)
    expect(added.ok).toBe(true)
    if (!added.ok) {
      return
    }
    const withLote = addTrustAuthority(added.text, 0, LOTE)
    expect(withLote.ok).toBe(true)
    if (!withLote.ok) {
      return
    }
    const authorities = trustAuthorityRows(
      (JSON.parse(withLote.text) as { attestations: readonly DraftAttestation[] }).attestations[0]!,
    )
    expect(authorities.map((authority) => authority.isLOTE)).toEqual([false, true])
    expect(trustAuthorityTypeLabel(TRUSTED_LIST)).toBe('Trusted List (ETSI TS 119 612)')
    expect(trustAuthorityTypeLabel(LOTE)).toBe('List of Trusted Entities (ETSI TS 119 602)')
  })

  test('refuses to edit a malformed authority collection', () => {
    const malformed = JSON.stringify({
      attestations: [{ name: 'PID', trustedAuthorities: 'not-an-array' }],
      schemaReferences: [],
    })
    expect(addTrustAuthority(malformed, 0, AKI)).toMatchObject({ ok: false })
    expect(removeTrustAuthority(malformed, 0, 0)).toMatchObject({ ok: false })
  })

  test('rejects a row that is no longer in the document', () => {
    expect(replaceTrustAuthority(documentText([AKI]), 0, 4, LOTE)).toMatchObject({ ok: false })
    expect(removeTrustAuthority(documentText([AKI]), 0, 4)).toMatchObject({ ok: false })
  })

  test('projects the rows and skips malformed entries', () => {
    const attestation = {
      name: 'PID',
      attestationLoS: 'iso_18045_high',
      bindingType: 'key',
      supportedFormats: ['dc+sd-jwt'],
      trustedAuthorities: [
        TRUSTED_LIST,
        { frameworkType: 'unsupported', value: 'x' },
        { frameworkType: 'aki' },
        AKI,
      ],
      schemaReferences: [],
    } as unknown as DraftAttestation
    expect(trustAuthorityRows(attestation)).toEqual([
      { index: 0, frameworkType: 'etsi_tl', value: TRUSTED_LIST.value, isLOTE: false },
      { index: 3, frameworkType: 'aki', value: AKI.value },
    ])
  })
})

describe('Trusted List and LoTE suggestion labels (#167)', () => {
  test('maps a suggestion kind to the explicit list kind it selects', () => {
    expect(trustAuthorityListKindForSuggestion('etsi_ts119612_tl')).toBe('tl')
    expect(trustAuthorityListKindForSuggestion('etsi_ts119602_lote')).toBe('lote')
    expect(trustListSuggestionKindLabel('etsi_ts119612_tl')).toBe('Trusted List (ETSI TS 119 612)')
    expect(trustListSuggestionKindLabel('etsi_ts119602_lote')).toBe(
      'List of Trusted Entities (ETSI TS 119 602)',
    )
  })

  test('names the source without turning a Publisher test entry into a trust claim', () => {
    expect(
      trustListSuggestionSourceLabel({
        source: 'published_rulebook',
        testSource: false,
        fixture: false,
      }),
    ).toBe('AttestBook · published rulebook')
    expect(
      trustListSuggestionSourceLabel({ source: 'own_draft', testSource: false, fixture: false }),
    ).toBe('AttestBook · your saved draft')
    expect(
      trustListSuggestionSourceLabel({ source: 'publisher', testSource: true, fixture: false }),
    ).toBe('Credimi Publisher · test catalog')
    expect(
      trustListSuggestionSourceLabel({ source: 'publisher', testSource: true, fixture: true }),
    ).toBe('Credimi Publisher · broken test fixture')
    expect(
      trustListSuggestionSourceLabel({ source: 'publisher', testSource: false, fixture: false }),
    ).toBe('Credimi Publisher')
  })
})

describe('server findings by row', () => {
  test('splits collection and per-row findings', () => {
    const findings = trustAuthorityFindings(
      [
        {
          severity: 'error',
          code: 'invalid_member_value',
          message: 'collection finding',
          path: 'attestations.0.trustedAuthorities',
        },
        {
          severity: 'error',
          code: 'invalid_member_value',
          message: 'row 1 value finding',
          path: 'attestations.0.trustedAuthorities.1.value',
        },
        {
          severity: 'error',
          code: 'invalid_member_value',
          message: 'other attestation',
          path: 'attestations.1.trustedAuthorities.0.value',
        },
      ],
      0,
    )
    expect(findings.collection.map((finding) => finding.message)).toEqual(['collection finding'])
    expect(findings.rows.get(1)?.map((finding) => finding.message)).toEqual(['row 1 value finding'])
    expect(findings.rows.has(0)).toBe(false)
  })
})
