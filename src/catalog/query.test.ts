// TS11 catalogue query parsing, filtering and pagination tests (#170).
//
// These tests use hand-built published entries so each filter and every
// rejection branch is exercised without a database. The HTTP integration tests
// in `src/api/catalog-schemas.test.ts` exercise the same rules through the real
// projection, signer and registry.

import { describe, expect, test } from 'bun:test'

import type { PublishedSchemaCatalog, PublishedSchemaMetaEntry } from './projection'
import {
  DEFAULT_CATALOG_PAGE_LIMIT,
  MAX_CATALOG_PAGE_LIMIT,
  listCatalogPage,
  parseCatalogListQuery,
  parseCatalogSchemaId,
  type CatalogQueryParameters,
} from './query'

function params(values: Readonly<Record<string, readonly string[]>> = {}): CatalogQueryParameters {
  return { getAll: (name) => values[name] ?? [] }
}

function entry(
  schemaId: string,
  meta: Readonly<Record<string, unknown>>,
): PublishedSchemaMetaEntry {
  return {
    schemaId,
    rulebookId: `rulebook-${schemaId}`,
    version: '1.0.0',
    attestationName: `type-${schemaId}`,
    schemaMeta: meta,
  }
}

const PID = '0f8fad5b-d9cb-469f-a165-70867728950e'
const MDL = '1b9fad5b-d9cb-469f-a165-70867728950e'
const EAA = '2c9fad5b-d9cb-469f-a165-70867728950e'

function schemaMeta(overrides: Readonly<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    id: PID,
    version: '1.0.0',
    rulebookURI: 'https://issuer.example.org/rulebooks/pid',
    attestationLoS: 'iso_18045_high',
    bindingType: 'key',
    supportedFormats: ['dc+sd-jwt'],
    schemaURIs: [
      {
        formatIdentifier: 'dc+sd-jwt',
        uri: 'https://issuer.example.org/schemas/pid.json#integrity=sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=',
      },
    ],
    ...overrides,
  }
}

function catalog(): PublishedSchemaCatalog {
  return {
    format: 'attestbook.ts11-schema-catalog@1',
    entries: [
      entry(PID, schemaMeta()),
      entry(
        MDL,
        schemaMeta({
          id: MDL,
          rulebookURI: 'https://issuer.example.org/rulebooks/mdl',
          attestationLoS: 'iso_18045_moderate',
          bindingType: 'biometric',
          supportedFormats: ['mso_mdoc'],
          schemaURIs: [
            {
              formatIdentifier: 'mso_mdoc',
              uri: 'https://issuer.example.org/schemas/mdl.mdoc.json',
            },
          ],
          trustedAuthorities: [
            { frameworkType: 'etsi_tl', value: 'https://lists.example.org/tl.xml', isLOTE: false },
            { frameworkType: 'aki', value: 'AAECAwQFBgcICQoLDA0ODw' },
          ],
        }),
      ),
      entry(
        EAA,
        schemaMeta({
          id: EAA,
          rulebookURI: 'https://issuer.example.org/rulebooks/eaa',
          attestationLoS: 'iso_18045_basic',
          bindingType: 'claim',
          supportedFormats: ['dc+sd-jwt', 'mso_mdoc'],
          schemaURIs: [
            {
              formatIdentifier: 'dc+sd-jwt',
              uri: 'https://issuer.example.org/schemas/eaa.vctm.json',
            },
            {
              formatIdentifier: 'mso_mdoc',
              uri: 'https://issuer.example.org/schemas/eaa.mdoc.json',
            },
          ],
          trustedAuthorities: [
            { frameworkType: 'etsi_tl', value: 'https://lists.example.org/tl.xml', isLOTE: false },
            { frameworkType: 'openid_federation', value: 'https://federation.example.org' },
          ],
        }),
      ),
    ],
    issues: [],
    limitations: [],
  }
}

function ids(query: ReturnType<typeof parseCatalogListQuery>): readonly string[] {
  return listCatalogPage(catalog(), query).entries.map((item) => item.schemaId)
}

describe('parseCatalogListQuery', () => {
  test('defaults to the TS11 page size and offset with no filters', () => {
    const query = parseCatalogListQuery(params())
    expect(query).toEqual({ limit: DEFAULT_CATALOG_PAGE_LIMIT, offset: 0 })
  })

  test('accepts the published OpenAPI parameter spellings', () => {
    const query = parseCatalogListQuery(
      params({
        id: [PID],
        supportedFormats: ['dc+sd-jwt,mso_mdoc'],
        attestationLoS: ['iso_18045_high'],
        bindingType: ['key'],
        trustedAuthoritiesFrameworkType: ['etsi_tl'],
        trustedAuthoritiesValue: ['https://lists.example.org/tl.xml'],
        schemaUri: ['https://issuer.example.org/schemas/pid.json'],
        rulebookUri: ['https://issuer.example.org/rulebooks/pid'],
        limit: ['5'],
        offset: ['10'],
      }),
    )
    expect(query).toMatchObject({
      id: PID,
      supportedFormats: ['dc+sd-jwt', 'mso_mdoc'],
      attestationLoS: 'iso_18045_high',
      bindingType: 'key',
      trustedAuthoritiesFrameworkType: 'etsi_tl',
      trustedAuthoritiesValue: 'https://lists.example.org/tl.xml',
      schemaUri: 'https://issuer.example.org/schemas/pid.json',
      rulebookUri: 'https://issuer.example.org/rulebooks/pid',
      limit: 5,
      offset: 10,
    })
  })

  test('normalizes an unescaped plus in the comma-separated format filter', () => {
    // URLSearchParams decodes a literal `+` to a space; the TS11 identifier
    // contains a `+`, so the parser restores it. `%2B` decodes to `+` directly.
    expect(
      parseCatalogListQuery(params({ supportedFormats: ['dc sd-jwt, mso_mdoc'] })).supportedFormats,
    ).toEqual(['dc+sd-jwt', 'mso_mdoc'])
    expect(
      parseCatalogListQuery(params({ supportedFormats: ['dc+sd-jwt'] })).supportedFormats,
    ).toEqual(['dc+sd-jwt'])
  })

  test('deduplicates a repeated format and accepts repeated parameters', () => {
    expect(
      parseCatalogListQuery(params({ supportedFormats: ['dc+sd-jwt', 'dc+sd-jwt,mso_mdoc'] }))
        .supportedFormats,
    ).toEqual(['dc+sd-jwt', 'mso_mdoc'])
  })

  test('rejects invalid identifiers, enums, URIs and pagination', () => {
    const invalid: readonly CatalogQueryParameters[] = [
      params({ id: ['not-a-uuid'] }),
      params({ supportedFormats: ['unknown-format'] }),
      params({ supportedFormats: ['dc+sd-jwt,'] }),
      params({ attestationLoS: ['iso_99999'] }),
      params({ bindingType: ['password'] }),
      params({ trustedAuthoritiesFrameworkType: ['x509'] }),
      params({ trustedAuthoritiesValue: [''] }),
      params({ schemaUri: ['/relative'] }),
      params({ rulebookUri: ['not a uri'] }),
      params({ limit: ['0'] }),
      params({ limit: ['101'] }),
      params({ limit: ['-1'] }),
      params({ limit: ['1.5'] }),
      params({ offset: ['abc'] }),
      params({ limit: ['1', '2'] }),
    ]
    for (const value of invalid) {
      expect(() => parseCatalogListQuery(value)).toThrow()
    }
  })

  test('bounds the page size to the documented maximum', () => {
    expect(parseCatalogListQuery(params({ limit: [String(MAX_CATALOG_PAGE_LIMIT)] })).limit).toBe(
      MAX_CATALOG_PAGE_LIMIT,
    )
    expect(() =>
      parseCatalogListQuery(params({ limit: [String(MAX_CATALOG_PAGE_LIMIT + 1)] })),
    ).toThrow()
  })
})

describe('parseCatalogSchemaId', () => {
  test('accepts a UUID and normalizes its case', () => {
    expect(parseCatalogSchemaId(PID.toUpperCase())).toBe(PID)
  })

  test('rejects a syntactically invalid identifier', () => {
    expect(() => parseCatalogSchemaId('not-a-uuid')).toThrow()
    expect(() => parseCatalogSchemaId('')).toThrow()
  })
})

describe('listCatalogPage', () => {
  test('filters by id before pagination', () => {
    expect(ids(parseCatalogListQuery(params({ id: [MDL] })))).toEqual([MDL])
  })

  test('matches a schema supporting at least one requested format', () => {
    expect(
      ids(parseCatalogListQuery(params({ supportedFormats: ['dc+sd-jwt,mso_mdoc'] }))),
    ).toEqual([PID, MDL, EAA])
    expect(ids(parseCatalogListQuery(params({ supportedFormats: ['mso_mdoc'] })))).toEqual([
      MDL,
      EAA,
    ])
  })

  test('matches the level of security and binding type', () => {
    expect(ids(parseCatalogListQuery(params({ attestationLoS: ['iso_18045_moderate'] })))).toEqual([
      MDL,
    ])
    expect(ids(parseCatalogListQuery(params({ bindingType: ['claim'] })))).toEqual([EAA])
  })

  test('requires both authority filters to match the same authority object', () => {
    // EAA has an etsi_tl authority and an openid_federation authority, but no
    // single authority that is both. MDL has the matching etsi_tl object.
    expect(
      ids(
        parseCatalogListQuery(
          params({
            trustedAuthoritiesFrameworkType: ['etsi_tl'],
            trustedAuthoritiesValue: ['https://federation.example.org'],
          }),
        ),
      ),
    ).toEqual([])
    expect(
      ids(
        parseCatalogListQuery(
          params({
            trustedAuthoritiesFrameworkType: ['etsi_tl'],
            trustedAuthoritiesValue: ['https://lists.example.org/tl.xml'],
          }),
        ),
      ),
    ).toEqual([MDL, EAA])
  })

  test('matches a schema URI with or without its integrity pin', () => {
    expect(
      ids(
        parseCatalogListQuery(
          params({ schemaUri: ['https://issuer.example.org/schemas/pid.json'] }),
        ),
      ),
    ).toEqual([PID])
    expect(
      ids(
        parseCatalogListQuery(
          params({
            schemaUri: [
              'https://issuer.example.org/schemas/pid.json#integrity=sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=',
            ],
          }),
        ),
      ),
    ).toEqual([PID])
  })

  test('matches the rulebook URI exactly', () => {
    expect(
      ids(
        parseCatalogListQuery(
          params({ rulebookUri: ['https://issuer.example.org/rulebooks/eaa'] }),
        ),
      ),
    ).toEqual([EAA])
    expect(
      ids(
        parseCatalogListQuery(
          params({ rulebookUri: ['https://issuer.example.org/rulebooks/eaa/'] }),
        ),
      ),
    ).toEqual([])
  })

  test('applies pagination after filtering and preserves the stable order', () => {
    const first = listCatalogPage(catalog(), parseCatalogListQuery(params({ limit: ['2'] })))
    expect(first.entries.map((item) => item.schemaId)).toEqual([PID, MDL])
    expect(first.total).toBe(3)

    const second = listCatalogPage(
      catalog(),
      parseCatalogListQuery(params({ limit: ['2'], offset: ['2'] })),
    )
    expect(second.entries.map((item) => item.schemaId)).toEqual([EAA])
    expect(second.total).toBe(3)

    const beyond = listCatalogPage(
      catalog(),
      parseCatalogListQuery(params({ limit: ['2'], offset: ['3'] })),
    )
    expect(beyond.entries).toEqual([])
    expect(beyond.total).toBe(3)
  })

  test('returns an empty matching set without an error', () => {
    const page = listCatalogPage(
      catalog(),
      parseCatalogListQuery(params({ bindingType: ['none'] })),
    )
    expect(page.entries).toEqual([])
    expect(page.total).toBe(0)
  })
})
