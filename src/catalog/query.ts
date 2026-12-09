// TS11 catalogue query parsing, filtering and pagination (#170).
//
// EC TS11 v1.0.1 §5.3.1 defines the list query, and its companion OpenAPI fixes
// the parameter spellings. The prose uses lower-case spellings
// (`supportedformat`, `attestationlos`, `bindingtype`, `schemauri`,
// `rulebookuri`); the published OpenAPI uses `supportedFormats`,
// `attestationLoS`, `bindingType`, `schemaUri` and `rulebookUri`. This module
// accepts the OpenAPI spellings, which are the ones the public contract
// documents.
//
// Filtering happens entirely over the published read model. Neither a filter
// nor a detail lookup can read a draft: the caller passes only entries that
// `SchemaCatalogProjection` already restricted to published attestation types.

import { invalidInput } from '../registry/errors'
import {
  TS11_ATTESTATION_LOS_VALUES,
  TS11_BINDING_TYPE_VALUES,
  TS11_FORMAT_VALUES,
  TS11_FRAMEWORK_TYPE_VALUES,
} from '../standards'

import {
  isSchemaId,
  type PublishedSchemaCatalog,
  type PublishedSchemaMetaEntry,
} from './projection'

/** TS11 OpenAPI default page size. */
export const DEFAULT_CATALOG_PAGE_LIMIT = 20

/**
 * AttestBook page-size ceiling. The upstream OpenAPI declares no maximum, so
 * this is a local bound that keeps a public read cheap and refuses unbounded
 * pagination instead of silently truncating a request.
 */
export const MAX_CATALOG_PAGE_LIMIT = 100

/** Upper bound on one free-text filter value, including a URI. */
const MAX_FILTER_LENGTH = 2_048

/** Upper bound on the comma-separated format filter, after deduplication. */
const MAX_FORMAT_FILTERS = 16

/**
 * Read-only query accessor. `getAll` returns every occurrence of a parameter,
 * so a repeated singleton parameter is rejected instead of silently taking the
 * first value. The HTTP layer adapts Hono's request to this interface.
 */
export interface CatalogQueryParameters {
  getAll(name: string): readonly string[]
}

/** One validated list query. Every optional member is present only when sent. */
export interface CatalogListQuery {
  readonly id?: string
  readonly supportedFormats?: readonly string[]
  readonly attestationLoS?: string
  readonly bindingType?: string
  readonly trustedAuthoritiesFrameworkType?: string
  readonly trustedAuthoritiesValue?: string
  readonly schemaUri?: string
  readonly rulebookUri?: string
  readonly limit: number
  readonly offset: number
}

/** One page of matching published entries, plus the filtered total. */
export interface CatalogSchemaPage {
  readonly entries: readonly PublishedSchemaMetaEntry[]
  readonly total: number
  readonly limit: number
  readonly offset: number
}

function singleValue(params: CatalogQueryParameters, name: string): string | undefined {
  const values = params.getAll(name)
  if (values.length === 0) {
    return undefined
  }
  if (values.length > 1) {
    throw invalidInput(`${name} must be provided at most once`)
  }
  const value = values[0]
  if (value === undefined || value === '') {
    throw invalidInput(`${name} must not be empty`)
  }
  if (value.length > MAX_FILTER_LENGTH) {
    throw invalidInput(`${name} must be at most ${MAX_FILTER_LENGTH} characters`)
  }
  return value
}

function enumerated(
  params: CatalogQueryParameters,
  name: string,
  allowed: readonly string[],
): string | undefined {
  const value = singleValue(params, name)
  if (value === undefined) {
    return undefined
  }
  if (!allowed.includes(value)) {
    throw invalidInput(`${name} must be one of ${allowed.map((entry) => `"${entry}"`).join(', ')}`)
  }
  return value
}

function absoluteHttpUri(params: CatalogQueryParameters, name: string): string | undefined {
  const value = singleValue(params, name)
  if (value === undefined) {
    return undefined
  }
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    throw invalidInput(`${name} must be an absolute URI`)
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw invalidInput(`${name} must be an absolute http(s) URI`)
  }
  return value
}

function pageInteger(
  params: CatalogQueryParameters,
  name: string,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  const raw = singleValue(params, name)
  if (raw === undefined) {
    return fallback
  }
  if (!/^(0|[1-9]\d*)$/.test(raw)) {
    throw invalidInput(`${name} must be an integer`)
  }
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw invalidInput(`${name} must be an integer between ${minimum} and ${maximum}`)
  }
  return value
}

/**
 * Parses the upstream comma-separated `supportedFormats` value.
 *
 * The TS11 format identifiers contain `+` (for example `dc+sd-jwt`). A query
 * encoded as `application/x-www-form-urlencoded` decodes a literal `+` to a
 * space, so both a percent-encoded `%2B` and an unescaped `+` are normalized to
 * the identifier's `+`. Whitespace around a value is ignored.
 */
function formats(params: CatalogQueryParameters): readonly string[] | undefined {
  const rawValues = params.getAll('supportedFormats')
  if (rawValues.length === 0) {
    return undefined
  }

  const formats: string[] = []
  for (const raw of rawValues) {
    if (raw.length > MAX_FILTER_LENGTH) {
      throw invalidInput(`supportedFormats must be at most ${MAX_FILTER_LENGTH} characters`)
    }
    for (const part of raw.split(',')) {
      const token = part.trim().replaceAll(' ', '+')
      if (token === '') {
        throw invalidInput('supportedFormats must not contain an empty format identifier')
      }
      if (!(TS11_FORMAT_VALUES as readonly string[]).includes(token)) {
        throw invalidInput(`supportedFormats must contain only ${TS11_FORMAT_VALUES.join(', ')}`)
      }
      if (!formats.includes(token)) {
        formats.push(token)
      }
    }
  }

  if (formats.length === 0) {
    throw invalidInput('supportedFormats must contain at least one format identifier')
  }
  if (formats.length > MAX_FORMAT_FILTERS) {
    throw invalidInput(`supportedFormats must contain at most ${MAX_FORMAT_FILTERS} formats`)
  }
  return formats
}

/** Parses and validates one list query. Invalid values throw a typed 400. */
export function parseCatalogListQuery(params: CatalogQueryParameters): CatalogListQuery {
  const idValue = singleValue(params, 'id')
  if (idValue !== undefined && !isSchemaId(idValue)) {
    throw invalidInput('id must be a UUID')
  }

  const supportedFormats = formats(params)
  const attestationLoS = enumerated(params, 'attestationLoS', TS11_ATTESTATION_LOS_VALUES)
  const bindingType = enumerated(params, 'bindingType', TS11_BINDING_TYPE_VALUES)
  const trustedAuthoritiesFrameworkType = enumerated(
    params,
    'trustedAuthoritiesFrameworkType',
    TS11_FRAMEWORK_TYPE_VALUES,
  )
  const trustedAuthoritiesValue = singleValue(params, 'trustedAuthoritiesValue')
  const schemaUri = absoluteHttpUri(params, 'schemaUri')
  const rulebookUri = absoluteHttpUri(params, 'rulebookUri')

  return {
    ...(idValue === undefined ? {} : { id: idValue.toLowerCase() }),
    ...(supportedFormats === undefined ? {} : { supportedFormats }),
    ...(attestationLoS === undefined ? {} : { attestationLoS }),
    ...(bindingType === undefined ? {} : { bindingType }),
    ...(trustedAuthoritiesFrameworkType === undefined ? {} : { trustedAuthoritiesFrameworkType }),
    ...(trustedAuthoritiesValue === undefined ? {} : { trustedAuthoritiesValue }),
    ...(schemaUri === undefined ? {} : { schemaUri }),
    ...(rulebookUri === undefined ? {} : { rulebookUri }),
    limit: pageInteger(params, 'limit', DEFAULT_CATALOG_PAGE_LIMIT, 1, MAX_CATALOG_PAGE_LIMIT),
    offset: pageInteger(params, 'offset', 0, 0, Number.MAX_SAFE_INTEGER),
  }
}

/**
 * Validates a detail path identifier. A syntactically invalid UUID is a
 * request error (400), while a valid but unknown UUID is a 404 decided by the
 * caller after lookup. The value is normalized because the server-assigned
 * identity is lower-case.
 */
export function parseCatalogSchemaId(raw: string): string {
  if (!isSchemaId(raw)) {
    throw invalidInput('schemaId must be a UUID')
  }
  return raw.toLowerCase()
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stringArray(value: unknown): readonly string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : []
}

function recordArray(value: unknown): readonly Record<string, unknown>[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is Record<string, unknown> => isRecord(entry))
    : []
}

/**
 * A schema URI is published with its optional `#integrity` SRI pin appended.
 * The pin protects the referenced bytes; it is not part of the document
 * identity a caller filters by, so the URI matches either exactly or without
 * its integrity fragment.
 */
function schemaUriMatches(published: string, requested: string): boolean {
  if (published === requested) {
    return true
  }
  return published.split('#', 1)[0] === requested.split('#', 1)[0]
}

function entryMatches(entry: PublishedSchemaMetaEntry, query: CatalogListQuery): boolean {
  const meta = entry.schemaMeta

  if (query.id !== undefined && entry.schemaId !== query.id) {
    return false
  }
  if (query.supportedFormats !== undefined) {
    const supported = stringArray(meta['supportedFormats'])
    // A schema matches when it supports at least one requested format. The
    // upstream filter is a disjunction over "one or more supported formats".
    if (!query.supportedFormats.some((format) => supported.includes(format))) {
      return false
    }
  }
  if (query.attestationLoS !== undefined && meta['attestationLoS'] !== query.attestationLoS) {
    return false
  }
  if (query.bindingType !== undefined && meta['bindingType'] !== query.bindingType) {
    return false
  }

  const authorities = recordArray(meta['trustedAuthorities'])
  if (query.trustedAuthoritiesFrameworkType !== undefined) {
    if (
      !authorities.some(
        (authority) => authority['frameworkType'] === query.trustedAuthoritiesFrameworkType,
      )
    ) {
      return false
    }
  }
  if (query.trustedAuthoritiesValue !== undefined) {
    if (!authorities.some((authority) => authority['value'] === query.trustedAuthoritiesValue)) {
      return false
    }
  }
  // When both authority filters are present they must match the same authority
  // object, not merely two different entries of the same schema.
  if (
    query.trustedAuthoritiesFrameworkType !== undefined &&
    query.trustedAuthoritiesValue !== undefined &&
    !authorities.some(
      (authority) =>
        authority['frameworkType'] === query.trustedAuthoritiesFrameworkType &&
        authority['value'] === query.trustedAuthoritiesValue,
    )
  ) {
    return false
  }

  if (query.schemaUri !== undefined) {
    const references = recordArray(meta['schemaURIs'])
    if (
      !references.some(
        (reference) =>
          typeof reference['uri'] === 'string' &&
          schemaUriMatches(reference['uri'], query.schemaUri as string),
      )
    ) {
      return false
    }
  }
  if (query.rulebookUri !== undefined && meta['rulebookURI'] !== query.rulebookUri) {
    return false
  }

  return true
}

/**
 * Applies every filter, then paginates. `total` is the count of matching
 * published entries, not the page length. The projection's schema-id order is
 * preserved, so repeated pages are stable while the published set is unchanged.
 */
export function listCatalogPage(
  catalog: PublishedSchemaCatalog,
  query: CatalogListQuery,
): CatalogSchemaPage {
  const matching = catalog.entries.filter((entry) => entryMatches(entry, query))
  return {
    entries: matching.slice(query.offset, query.offset + query.limit),
    total: matching.length,
    limit: query.limit,
    offset: query.offset,
  }
}
