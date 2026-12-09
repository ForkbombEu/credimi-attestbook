// Bounded Trusted List and LoTE suggestion service (#165).
//
// The service merges the public AttestBook references, the caller's own drafts
// and the optional Credimi Publisher catalog, then matches on display label and
// exact URL, deduplicates equivalent URL/kind pairs, puts explicitly broken
// fixtures behind regular matches and returns a small bounded set.
//
// It is read-only and never fetches a provider-entered URL: only the Publisher
// catalog metadata is contacted, through the configured server-side origin.

import type { Registry } from '../registry/registry'
import type { AuthenticatedActor } from '../registry/types'

import { collectOwnDraftSuggestions, collectPublishedSuggestions } from './local'
import type { PublisherSuggestion } from './publisher'
import {
  MAX_TRUST_LIST_SUGGESTION_LIMIT,
  MAX_TRUST_LIST_SUGGESTION_QUERY_LENGTH,
  type PublisherSuggestionStatus,
  type TrustListSuggestion,
  type TrustListSuggestionSearch,
  type TrustListSuggestionSearchResult,
  type TrustListSuggestionSource,
} from './types'

const SOURCE_ORDER: Readonly<Record<TrustListSuggestionSource, number>> = {
  // A public AttestBook reference is the most useful and least surprising
  // entry; the caller's own draft is next; the Publisher catalog test source
  // comes last. Deduplication keeps the first entry of an equivalent pair.
  published_rulebook: 0,
  own_draft: 1,
  publisher: 2,
}

/**
 * Minimal read seam over the Publisher catalog. The concrete source bounds and
 * caches the upstream read; an injected implementation is used by tests.
 */
export interface PublisherSuggestionCatalog {
  list(): Promise<readonly PublisherSuggestion[]>
}

export interface TrustListSuggestionServiceOptions {
  readonly registry: Registry
  /** Absent when no publisher origin is configured; local suggestions still work. */
  readonly publisher?: PublisherSuggestionCatalog
}

function matchesQuery(suggestion: TrustListSuggestion, query: string): boolean {
  if (query === '') {
    return true
  }
  return (
    suggestion.label.toLowerCase().includes(query) || suggestion.url.toLowerCase().includes(query)
  )
}

function compareSuggestions(left: TrustListSuggestion, right: TrustListSuggestion): number {
  // Explicitly broken fixtures never outrank a regular match.
  if (left.fixture !== right.fixture) {
    return left.fixture ? 1 : -1
  }
  const bySource = SOURCE_ORDER[left.source] - SOURCE_ORDER[right.source]
  if (bySource !== 0) {
    return bySource
  }
  const byLabel = left.label.toLowerCase().localeCompare(right.label.toLowerCase())
  if (byLabel !== 0) {
    return byLabel
  }
  const byUrl = left.url.localeCompare(right.url)
  if (byUrl !== 0) {
    return byUrl
  }
  const byKind = left.kind.localeCompare(right.kind)
  return byKind !== 0 ? byKind : left.source.localeCompare(right.source)
}

/** Stable dedupe over the equivalent `(exact URL, kind)` pair. */
function dedupeSorted(suggestions: readonly TrustListSuggestion[]): TrustListSuggestion[] {
  const seen = new Set<string>()
  const deduped: TrustListSuggestion[] = []
  for (const suggestion of suggestions) {
    const key = `${suggestion.kind}\u0000${suggestion.url}`
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    deduped.push(suggestion)
  }
  return deduped
}

/**
 * Merges the sources for one authenticated caller. The Publisher read failure
 * is contained here: a slow, unavailable or malformed catalog leaves every
 * local suggestion available and is reported as `unavailable`.
 */
export class TrustListSuggestionService {
  private readonly registry: Registry
  private readonly publisher: PublisherSuggestionCatalog | undefined

  constructor(options: TrustListSuggestionServiceOptions) {
    this.registry = options.registry
    this.publisher = options.publisher
  }

  async suggest(
    actor: AuthenticatedActor,
    search: TrustListSuggestionSearch,
  ): Promise<TrustListSuggestionSearchResult> {
    const query = search.query.trim().toLowerCase()
    const limit = Math.min(Math.max(1, search.limit), MAX_TRUST_LIST_SUGGESTION_LIMIT)
    if (query.length > MAX_TRUST_LIST_SUGGESTION_QUERY_LENGTH) {
      throw new RangeError(
        `the suggestion query must be at most ${MAX_TRUST_LIST_SUGGESTION_QUERY_LENGTH} characters`,
      )
    }

    let publisherStatus: PublisherSuggestionStatus = 'not_configured'
    let publisherSuggestions: readonly PublisherSuggestion[] = []
    if (this.publisher !== undefined) {
      try {
        publisherSuggestions = await this.publisher.list()
        publisherStatus = 'ok'
      } catch {
        // Any catalog failure — unreachable, slow, oversized, malformed or an
        // implementation fault — degrades to the local suggestions instead of
        // failing the editor request.
        publisherStatus = 'unavailable'
      }
    }

    const merged = [
      ...collectPublishedSuggestions(this.registry),
      ...collectOwnDraftSuggestions(this.registry, actor),
      ...publisherSuggestions,
    ]
      .filter((suggestion) => matchesQuery(suggestion, query))
      .sort(compareSuggestions)

    return {
      suggestions: dedupeSorted(merged).slice(0, limit),
      publisherStatus,
    }
  }
}
