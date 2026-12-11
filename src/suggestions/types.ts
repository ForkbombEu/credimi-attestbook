// Trusted List and LoTE suggestion model (#165).
//
// The editor offers a short, bounded list of Trusted List and List of Trusted
// Entities URLs. A suggestion is a reference, never a trust decision: the
// Publisher catalog metadata does not establish signer trust, and no URL in a
// suggestion is fetched by this feature.

/** List kinds an editor may store as an `etsi_tl` trust authority. */
export const TRUST_LIST_SUGGESTION_KINDS = ['etsi_ts119612_tl', 'etsi_ts119602_lote'] as const

export type TrustListSuggestionKind = (typeof TRUST_LIST_SUGGESTION_KINDS)[number]

/**
 * Where a suggestion came from. `published_rulebook` reads immutable public
 * version snapshots, `own_draft` reads only the authenticated provider's own
 * working copy, and `publisher` reads the configured Credimi Publisher catalog.
 */
export const TRUST_LIST_SUGGESTION_SOURCES = [
  'published_rulebook',
  'own_draft',
  'publisher',
] as const

export type TrustListSuggestionSource = (typeof TRUST_LIST_SUGGESTION_SOURCES)[number]

/**
 * One suggested exact list URL. `testSource` marks publisher catalog entries:
 * catalog metadata is test data and never a signer-trust statement. `fixture`
 * marks an explicitly broken publisher fixture. A draft-derived suggestion
 * never carries rulebook or provider ownership metadata.
 */
export interface TrustListSuggestion {
  readonly label: string
  readonly url: string
  readonly kind: TrustListSuggestionKind
  readonly source: TrustListSuggestionSource
  readonly testSource: boolean
  readonly fixture: boolean
  /** Public published rulebook the reference came from; never a draft. */
  readonly rulebookId?: string
  /** Public published rulebook display name; never a draft. */
  readonly rulebookName?: string
}

/** Outcome of the optional publisher catalog read for one request. */
export const PUBLISHER_SUGGESTION_STATUSES = ['ok', 'unavailable', 'not_configured'] as const

export type PublisherSuggestionStatus = (typeof PUBLISHER_SUGGESTION_STATUSES)[number]

export interface TrustListSuggestionSearch {
  /** Trimmed, case-insensitive match against the display label and the URL. */
  readonly query: string
  readonly limit: number
}

export interface TrustListSuggestionSearchResult {
  readonly suggestions: readonly TrustListSuggestion[]
  readonly publisherStatus: PublisherSuggestionStatus
}

export const DEFAULT_TRUST_LIST_SUGGESTION_LIMIT = 10
export const MAX_TRUST_LIST_SUGGESTION_LIMIT = 20
export const MAX_TRUST_LIST_SUGGESTION_QUERY_LENGTH = 200
export const MAX_TRUST_LIST_SUGGESTION_LABEL_LENGTH = 200
export const MAX_TRUST_LIST_SUGGESTION_URL_LENGTH = 2_048

/** Display label for one reference from a published rulebook snapshot. */
export function publishedSuggestionLabel(rulebookName: string, attestationName: string): string {
  return boundLabel(`${rulebookName} — ${attestationName}`)
}

/** Display label for one reference from the caller's own draft working copy. */
export function draftSuggestionLabel(attestationName: string): string {
  return boundLabel(`${attestationName} (saved draft)`)
}

/** Truncates a display label to the documented bound without throwing. */
export function boundLabel(label: string): string {
  return label.length <= MAX_TRUST_LIST_SUGGESTION_LABEL_LENGTH
    ? label
    : label.slice(0, MAX_TRUST_LIST_SUGGESTION_LABEL_LENGTH)
}

/** Maps an `etsi_tl` authority's `isLOTE` qualifier to a suggestion kind. */
export function suggestionKindForList(isLOTE: boolean): TrustListSuggestionKind {
  return isLOTE ? 'etsi_ts119602_lote' : 'etsi_ts119612_tl'
}
