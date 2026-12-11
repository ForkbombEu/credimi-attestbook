// Trust-authority authoring helpers for the rulebook draft editor (#164).
//
// A trust authority is authored product data, not a trust decision: these
// helpers only shape, validate and place the declaration the typed draft API
// stores. They never fetch a value, resolve an issuer or evaluate a list. The
// local checks mirror the registry's structural bounds closely enough to give
// immediate feedback; the server remains authoritative, and its findings are
// surfaced by row.

import type {
  DraftAttestation,
  DraftDiagnostic,
  DraftTrustAuthority,
  TrustListSuggestion,
  TrustListSuggestionKind,
  TrustListSuggestionSource,
} from './types'

/** The three TS11 v1.0.1 `TrustAuthority` framework types the editor offers. */
export const TRUST_AUTHORITY_FRAMEWORK_TYPES = ['etsi_tl', 'aki', 'openid_federation'] as const

export type TrustAuthorityFrameworkType = (typeof TRUST_AUTHORITY_FRAMEWORK_TYPES)[number]

/** The list-kind choice an `etsi_tl` declaration requires. */
export const TRUST_AUTHORITY_LIST_KINDS = ['tl', 'lote'] as const

export type TrustAuthorityListKind = (typeof TRUST_AUTHORITY_LIST_KINDS)[number]

/** Name of the authority model in the picker and on a saved row. */
export function trustAuthorityModelLabel(frameworkType: string): string {
  if (frameworkType === 'etsi_tl') {
    return 'Trusted List or LoTE'
  }
  if (frameworkType === 'aki') {
    return 'X.509 Authority Key Identifier'
  }
  if (frameworkType === 'openid_federation') {
    return 'OpenID Federation'
  }
  return `${frameworkType} (outside TS11 v1.0.1)`
}

/** Label of the value the model requires, used by the field and the saved row. */
export function trustAuthorityValueLabel(frameworkType: string): string {
  if (frameworkType === 'etsi_tl') {
    return 'List URL'
  }
  if (frameworkType === 'aki') {
    return 'Authority Key Identifier'
  }
  if (frameworkType === 'openid_federation') {
    return 'Entity Identifier URL'
  }
  return 'Value'
}

/**
 * Explicit list-kind label. `isLOTE` is part of the declaration, so the saved
 * row and the public version view name the ETSI standard rather than leaving
 * the reader to infer it.
 */
export function trustAuthorityTypeLabel(authority: {
  readonly frameworkType: string
  readonly isLOTE?: boolean
}): string {
  if (authority.frameworkType === 'etsi_tl') {
    return authority.isLOTE === true
      ? 'List of Trusted Entities (ETSI TS 119 602)'
      : 'Trusted List (ETSI TS 119 612)'
  }
  return trustAuthorityModelLabel(authority.frameworkType)
}

/**
 * The explicit list kind a suggestion selects (#165). A suggestion is only a
 * reference: the editor still lets the author change either list kind and never
 * treats the suggestion as a signer-trust statement.
 */
export function trustAuthorityListKindForSuggestion(
  kind: TrustListSuggestionKind,
): TrustAuthorityListKind {
  return kind === 'etsi_ts119602_lote' ? 'lote' : 'tl'
}

/** Label of a suggestion's list kind, matching the explicit list-kind choices. */
export function trustListSuggestionKindLabel(kind: TrustListSuggestionKind): string {
  return kind === 'etsi_ts119602_lote'
    ? 'List of Trusted Entities (ETSI TS 119 602)'
    : 'Trusted List (ETSI TS 119 612)'
}

/**
 * Where a suggestion came from, shown beside its name so a Publisher test
 * entry is never mistaken for an AttestBook record or an issuer-trust claim.
 */
export function trustListSuggestionSourceLabel(
  suggestion: Pick<TrustListSuggestion, 'source' | 'testSource' | 'fixture'>,
): string {
  const source: TrustListSuggestionSource = suggestion.source
  if (source === 'published_rulebook') {
    return 'AttestBook · published rulebook'
  }
  if (source === 'own_draft') {
    return 'AttestBook · your saved draft'
  }
  if (suggestion.fixture) {
    return 'Credimi Publisher · broken test fixture'
  }
  if (suggestion.testSource) {
    return 'Credimi Publisher · test catalog'
  }
  return 'Credimi Publisher'
}

/** Form state of one authority row. */
export interface TrustAuthorityDraft {
  readonly frameworkType: TrustAuthorityFrameworkType
  readonly value: string
  /** Only meaningful for `etsi_tl`; the payload clears it for other models. */
  readonly listKind: TrustAuthorityListKind
}

/** The default form state for a new declaration. */
export const EMPTY_TRUST_AUTHORITY: TrustAuthorityDraft = {
  frameworkType: 'etsi_tl',
  value: '',
  listKind: 'tl',
}

/** Form state for editing an existing declaration. */
export function trustAuthorityDraft(authority: DraftTrustAuthority): TrustAuthorityDraft {
  return {
    frameworkType: authority.frameworkType,
    value: authority.value,
    listKind: authority.isLOTE === true ? 'lote' : 'tl',
  }
}

/**
 * Builds the payload for one form state. Switching the model to `aki` or
 * `openid_federation` drops the obsolete `isLOTE` flag; only `etsi_tl` carries
 * the explicit boolean.
 */
export function trustAuthorityPayload(draft: TrustAuthorityDraft): DraftTrustAuthority {
  const value = draft.value.trim()
  if (draft.frameworkType === 'etsi_tl') {
    return {
      frameworkType: 'etsi_tl',
      value,
      isLOTE: draft.listKind === 'lote',
    }
  }
  return { frameworkType: draft.frameworkType, value }
}

/** Resource bound the registry enforces on one authority value. */
export const MAX_TRUST_AUTHORITY_VALUE_LENGTH = 2048

const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+={0,2}$/
const URI_CHARACTERS = /^[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+$/
const BAD_PERCENT = /%(?![0-9A-Fa-f]{2})/
const HIERARCHICAL_URI = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/([^/?#]*)([^?#]*)(\?[^#]*)?(#.*)?$/
const REG_NAME = /^(?:[A-Za-z0-9\-._~!$&'()*+,;=]|%[0-9A-Fa-f]{2})+$/
const IP_LITERAL = /^\[[0-9A-Fa-f:.]+\]$/
const HOST_AND_PORT = /^(\[[^\]]*\]|[^:]*)(?::(\d*))?$/

/**
 * Accepts unpadded base64url and the padded RFC 4648 §5 form. Padding is only
 * allowed at the end and must complete a four-character group; a length of
 * `4n+1` cannot be produced by base64url encoding.
 */
export function isBase64Url(value: string): boolean {
  if (!BASE64URL_PATTERN.test(value)) {
    return false
  }
  const unpadded = value.replace(/=+$/, '')
  if (unpadded.length % 4 === 1) {
    return false
  }
  return value.length === unpadded.length || value.length % 4 === 0
}

interface UriCheck {
  readonly httpsOnly: boolean
  readonly allowQueryAndFragment: boolean
}

/**
 * Validates an absolute URI without rewriting it: the authored reference is
 * stored verbatim, so this inspects the string itself instead of trusting
 * `new URL`, which repairs some malformed input.
 */
function isVerbatimUri(value: string, options: UriCheck): boolean {
  if (
    !URI_CHARACTERS.test(value) ||
    BAD_PERCENT.test(value) ||
    value.length > MAX_TRUST_AUTHORITY_VALUE_LENGTH
  ) {
    return false
  }
  const match = HIERARCHICAL_URI.exec(value)
  if (match === null) {
    return false
  }
  const [, scheme = '', authority = '', , query, fragment] = match
  const lowerScheme = scheme.toLowerCase()
  const schemeOk = options.httpsOnly
    ? lowerScheme === 'https'
    : lowerScheme === 'http' || lowerScheme === 'https'
  if (!schemeOk || authority.includes('@')) {
    return false
  }
  const hostAndPort = HOST_AND_PORT.exec(authority)
  const host = hostAndPort?.[1] ?? ''
  if (hostAndPort === null || host === '' || !(REG_NAME.test(host) || IP_LITERAL.test(host))) {
    return false
  }
  if (!options.allowQueryAndFragment && (query !== undefined || fragment !== undefined)) {
    return false
  }
  try {
    new URL(value)
  } catch {
    return false
  }
  return true
}

/** Local form errors of one declaration, keyed by field. */
export interface TrustAuthorityValidation {
  readonly errors: { readonly value?: string }
  readonly payload: DraftTrustAuthority | null
}

/**
 * Validates one declaration against the registry's structural rules. It also
 * refuses a declaration another row of the same attestation already makes,
 * because the registry identifies a declaration by framework and reference.
 */
export function validateTrustAuthorityDraft(
  draft: TrustAuthorityDraft,
  others: readonly TrustAuthorityDraft[] = [],
): TrustAuthorityValidation {
  const value = draft.value.trim()
  let message: string | null = null
  if (value === '') {
    message =
      draft.frameworkType === 'etsi_tl'
        ? 'A Trusted List URL is required.'
        : draft.frameworkType === 'aki'
          ? 'An Authority Key Identifier is required.'
          : 'An Entity Identifier URL is required.'
  } else if (value.length > MAX_TRUST_AUTHORITY_VALUE_LENGTH) {
    message = `The value must be at most ${MAX_TRUST_AUTHORITY_VALUE_LENGTH} characters.`
  } else if (draft.frameworkType === 'aki') {
    if (!isBase64Url(value)) {
      message =
        'Enter the X.509 Authority Key Identifier as base64url (A–Z, a–z, 0–9, "-" and "_", optional "=" padding).'
    }
  } else if (draft.frameworkType === 'openid_federation') {
    if (!isVerbatimUri(value, { httpsOnly: true, allowQueryAndFragment: false })) {
      message =
        'Enter an absolute https Entity Identifier URL with a host and no query or fragment.'
    }
  } else if (!isVerbatimUri(value, { httpsOnly: false, allowQueryAndFragment: true })) {
    message = 'Enter an absolute http:// or https:// Trusted List URL with a host.'
  }

  if (message === null) {
    const duplicate = others.some(
      (other) =>
        other !== draft &&
        other.frameworkType === draft.frameworkType &&
        other.value.trim() === value,
    )
    if (duplicate) {
      message = 'This declaration duplicates another trust authority in this attestation type.'
    }
  }

  return message === null
    ? { errors: {}, payload: trustAuthorityPayload(draft) }
    : { errors: { value: message }, payload: null }
}

/** One trust-authority declaration as the editor presents it. */
export interface TrustAuthorityRow {
  readonly index: number
  readonly frameworkType: TrustAuthorityFrameworkType
  readonly value: string
  readonly isLOTE?: boolean
}

/**
 * Projects the serialized document's authorities into rows. Malformed members
 * are skipped here: the live validation report names them, and an insertion
 * refuses to rewrite the array they belong to.
 */
export function trustAuthorityRows(attestation: DraftAttestation): readonly TrustAuthorityRow[] {
  const raw = (attestation as unknown as { readonly trustedAuthorities?: unknown })
    .trustedAuthorities
  if (!Array.isArray(raw)) {
    return []
  }
  const rows: TrustAuthorityRow[] = []
  raw.forEach((entry, index) => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      return
    }
    const record = entry as Record<string, unknown>
    if (typeof record.frameworkType !== 'string' || typeof record.value !== 'string') {
      return
    }
    if (!(TRUST_AUTHORITY_FRAMEWORK_TYPES as readonly string[]).includes(record.frameworkType)) {
      return
    }
    rows.push({
      index,
      frameworkType: record.frameworkType as TrustAuthorityFrameworkType,
      value: record.value,
      ...(typeof record.isLOTE === 'boolean' ? { isLOTE: record.isLOTE } : {}),
    })
  })
  return rows
}

export type TrustAuthorityEdit =
  { readonly ok: true; readonly text: string } | { readonly ok: false; readonly message: string }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readDocumentForEdit(
  documentText: string,
): { readonly root: Record<string, unknown>; readonly attestations: unknown[] } | null {
  let root: unknown
  try {
    root = JSON.parse(documentText)
  } catch {
    return null
  }
  if (!isRecord(root) || !Array.isArray(root.attestations)) {
    return null
  }
  return { root, attestations: root.attestations }
}

function readAttestationForEdit(
  attestations: readonly unknown[],
  index: number,
): Record<string, unknown> | null {
  if (!Number.isInteger(index) || index < 0 || index >= attestations.length) {
    return null
  }
  const attestation = attestations[index]
  return isRecord(attestation) ? attestation : null
}

/**
 * Reads the existing declarations as raw copies so members the form does not
 * model survive an edit. A malformed collection is refused instead of being
 * silently replaced.
 */
function readAuthoritiesForEdit(
  attestation: Record<string, unknown>,
): Record<string, unknown>[] | null {
  if (attestation.trustedAuthorities === undefined) {
    return []
  }
  if (!Array.isArray(attestation.trustedAuthorities)) {
    return null
  }
  const authorities: Record<string, unknown>[] = []
  for (const raw of attestation.trustedAuthorities) {
    if (!isRecord(raw)) {
      return null
    }
    authorities.push(raw)
  }
  return authorities
}

/** Appends one declaration to an attestation type. */
export function addTrustAuthority(
  documentText: string,
  attestationIndex: number,
  authority: DraftTrustAuthority,
): TrustAuthorityEdit {
  const document = readDocumentForEdit(documentText)
  if (document === null) {
    return { ok: false, message: 'The draft document could not be read; add the authority again.' }
  }
  const attestation = readAttestationForEdit(document.attestations, attestationIndex)
  if (attestation === null) {
    return { ok: false, message: 'That attestation is no longer in the draft.' }
  }
  const authorities = readAuthoritiesForEdit(attestation)
  if (authorities === null) {
    return {
      ok: false,
      message:
        'Fix the attestation trustedAuthorities array in the draft before adding a trust authority.',
    }
  }
  attestation.trustedAuthorities = [...authorities, authority]
  return { ok: true, text: JSON.stringify(document.root, null, 2) }
}

/** Replaces one declaration of an attestation type. */
export function replaceTrustAuthority(
  documentText: string,
  attestationIndex: number,
  authorityIndex: number,
  authority: DraftTrustAuthority,
): TrustAuthorityEdit {
  const document = readDocumentForEdit(documentText)
  if (document === null) {
    return { ok: false, message: 'The draft document could not be read.' }
  }
  const attestation = readAttestationForEdit(document.attestations, attestationIndex)
  if (attestation === null) {
    return { ok: false, message: 'That attestation is no longer in the draft.' }
  }
  const authorities = readAuthoritiesForEdit(attestation)
  if (authorities === null || authorityIndex < 0 || authorityIndex >= authorities.length) {
    return { ok: false, message: 'That trust authority is no longer in the draft.' }
  }
  authorities[authorityIndex] = authority as unknown as Record<string, unknown>
  attestation.trustedAuthorities = authorities
  return { ok: true, text: JSON.stringify(document.root, null, 2) }
}

/** Removes one declaration of an attestation type. */
export function removeTrustAuthority(
  documentText: string,
  attestationIndex: number,
  authorityIndex: number,
): TrustAuthorityEdit {
  const document = readDocumentForEdit(documentText)
  if (document === null) {
    return { ok: false, message: 'The draft document could not be read.' }
  }
  const attestation = readAttestationForEdit(document.attestations, attestationIndex)
  if (attestation === null) {
    return { ok: false, message: 'That attestation is no longer in the draft.' }
  }
  const authorities = readAuthoritiesForEdit(attestation)
  if (authorities === null || authorityIndex < 0 || authorityIndex >= authorities.length) {
    return { ok: false, message: 'That trust authority is no longer in the draft.' }
  }
  authorities.splice(authorityIndex, 1)
  attestation.trustedAuthorities = authorities
  return { ok: true, text: JSON.stringify(document.root, null, 2) }
}

/** Splits live-validation findings into collection-wide and per-row buckets. */
export interface TrustAuthorityFindings {
  readonly collection: readonly DraftDiagnostic[]
  readonly rows: ReadonlyMap<number, readonly DraftDiagnostic[]>
}

/**
 * Groups the live report's findings for one attestation's authorities. The
 * editor renders a row's findings beside that row, so a server-rejected value
 * is not hidden in the page-wide diagnostics table.
 */
export function trustAuthorityFindings(
  diagnostics: readonly DraftDiagnostic[],
  attestationIndex: number,
): TrustAuthorityFindings {
  const base = `attestations.${attestationIndex}.trustedAuthorities`
  const collection: DraftDiagnostic[] = []
  const rows = new Map<number, DraftDiagnostic[]>()
  for (const diagnostic of diagnostics) {
    const path = diagnostic.path
    if (path === undefined) {
      continue
    }
    if (path === base) {
      collection.push(diagnostic)
      continue
    }
    if (!path.startsWith(`${base}.`)) {
      continue
    }
    const rest = path.slice(base.length + 1)
    const match = /^(\d+)(?:\.|$)/.exec(rest)
    if (match === null) {
      collection.push(diagnostic)
      continue
    }
    const index = Number(match[1])
    const existing = rows.get(index)
    if (existing === undefined) {
      rows.set(index, [diagnostic])
    } else {
      existing.push(diagnostic)
    }
  }
  return { collection, rows }
}
