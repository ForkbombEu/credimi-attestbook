// Read-only client for the Credimi Publisher catalog (#165).
//
// The publisher origin is deployment configuration, never caller input. This
// module contacts only the three documented catalog metadata endpoints
// (`/api/v1/lists`, `/api/v1/lists/{listKey}` and the latest version manifest),
// never a provider-entered URL and never an artifact. Every response is read
// under a byte cap, a per-request timeout and one total deadline; a short cache
// keeps typing in the editor from turning into an upstream call per keystroke.
//
// The catalog is a *test source*. Its metadata never establishes signer trust,
// so every publisher suggestion carries `testSource: true`, and an explicitly
// broken publication is labelled as a fixture from the documented manifest
// metadata (`fixture.fixtureMode === "intentionally-broken"`).

import {
  MAX_TRUST_LIST_SUGGESTION_LABEL_LENGTH,
  MAX_TRUST_LIST_SUGGESTION_URL_LENGTH,
  boundLabel,
  type TrustListSuggestion,
} from './types'

/** Documented catalog path that lists every published list key. */
export const PUBLISHER_LISTS_PATH = '/api/v1/lists'

export const DEFAULT_PUBLISHER_REQUEST_TIMEOUT_MS = 2_000
export const DEFAULT_PUBLISHER_TOTAL_TIMEOUT_MS = 4_000
export const DEFAULT_PUBLISHER_CACHE_TTL_MS = 5_000
export const DEFAULT_PUBLISHER_FAILURE_CACHE_TTL_MS = 5_000
export const DEFAULT_PUBLISHER_MAX_LISTS = 24
export const DEFAULT_PUBLISHER_CONCURRENCY = 6
export const DEFAULT_PUBLISHER_MAX_RESPONSE_BYTES = 256 * 1024

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', 'localhost', '[::1]'])
const LIST_KEY_PATTERN = /^[A-Za-z0-9._-]{1,128}$/

/** A publisher suggestion is a catalog projection with no owned rulebook. */
export type PublisherSuggestion = TrustListSuggestion & {
  readonly source: 'publisher'
  readonly testSource: true
}

/** One bounded JSON request handed to the transport. */
export interface PublisherHttpRequest {
  readonly url: string
  readonly timeoutMs: number
  readonly maxBytes: number
}

/** A bounded HTTP response; redirects are rejected, never followed. */
export interface PublisherHttpResponse {
  readonly status: number
  readonly contentType: string | null
  readonly bytes: Uint8Array
}

/** Injectable transport, so tests never depend on the live publisher. */
export type PublisherHttpTransport = (
  request: PublisherHttpRequest,
) => Promise<PublisherHttpResponse>

/** Typed catalog failure; the API degrades to local suggestions instead. */
export class PublisherUnavailableError extends Error {
  readonly reason: string
  readonly status: number | null

  constructor(reason: string, message: string, status: number | null = null) {
    super(message)
    this.name = 'PublisherUnavailableError'
    this.reason = reason
    this.status = status
  }
}

export interface ParsePublisherOriginOptions {
  /**
   * Test-only opt-in that permits a literal loopback plain-HTTP origin, used by
   * the disposable local UAT fixture publisher. Production keeps it off.
   */
  readonly allowLoopbackHttp: boolean
}

/**
 * Parses and validates the configured publisher origin. Returns `null` when
 * the variable is absent or blank, so a deployment without a publisher still
 * serves local suggestions. Any other malformed value fails fast: a silent
 * fallback would hide a misconfigured test source.
 */
export function parsePublisherOrigin(
  raw: string | undefined,
  options: ParsePublisherOriginOptions,
): string | null {
  const trimmed = raw?.trim() ?? ''
  if (trimmed === '') {
    return null
  }

  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    throw new Error(
      'invalid TRUST_LIST_PUBLISHER_ORIGIN: expected an absolute URL such as "https://lote.credimi.io"',
    )
  }

  const loopback = LOOPBACK_HOSTS.has(url.hostname)
  const plainLoopbackAllowed = options.allowLoopbackHttp && loopback
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && plainLoopbackAllowed)) {
    throw new Error(
      'invalid TRUST_LIST_PUBLISHER_ORIGIN: a publisher origin must use https (plain http is allowed only for a literal loopback host with the test-only opt-in)',
    )
  }
  if (url.username !== '' || url.password !== '') {
    throw new Error(
      'invalid TRUST_LIST_PUBLISHER_ORIGIN: credentials must not be part of the origin',
    )
  }
  if (url.pathname !== '/' || url.search !== '' || url.hash !== '') {
    throw new Error(
      'invalid TRUST_LIST_PUBLISHER_ORIGIN: expected only an origin, without a path, query or fragment',
    )
  }
  if (url.hostname === '0.0.0.0' || url.hostname === '::' || url.hostname === '[::]') {
    throw new Error(
      'invalid TRUST_LIST_PUBLISHER_ORIGIN: expected a reachable host, not a wildcard',
    )
  }

  return url.origin
}

function isJsonContentType(contentType: string | null): boolean {
  if (contentType === null || contentType.trim() === '') {
    return true
  }
  const mediaType = contentType.split(';')[0]?.trim().toLowerCase() ?? ''
  return (
    mediaType === 'application/json' || mediaType === 'text/json' || mediaType.endsWith('+json')
  )
}

async function readBoundedBody(response: Response, maxBytes: number): Promise<Uint8Array> {
  const body = response.body
  if (body === null) {
    return new Uint8Array()
  }
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const result:
      | { readonly done: true; readonly value?: undefined }
      | { readonly done: false; readonly value: Uint8Array } = await reader.read()
    if (result.done) {
      break
    }
    const chunk = result.value
    if (chunk === undefined) {
      continue
    }
    total += chunk.byteLength
    if (total > maxBytes) {
      await reader.cancel()
      throw new PublisherUnavailableError(
        'response_too_large',
        `the publisher response exceeds the ${maxBytes}-byte limit`,
      )
    }
    chunks.push(chunk)
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

/**
 * Default bounded transport. It rejects redirects (the catalog answers must
 * stay on the configured origin) and reports the HTTP status so the caller can
 * skip a missing list without treating it as a catalog outage.
 */
export function createDefaultPublisherTransport(): PublisherHttpTransport {
  return async (request) => {
    let response: Response
    try {
      response = await fetch(request.url, {
        method: 'GET',
        redirect: 'manual',
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(request.timeoutMs),
      })
    } catch (error) {
      const timedOut = error instanceof Error && error.name === 'TimeoutError'
      throw new PublisherUnavailableError(
        timedOut ? 'timeout' : 'not_reachable',
        timedOut ? 'the publisher request timed out' : 'the publisher could not be reached',
      )
    }

    if (response.status >= 300 && response.status < 400) {
      throw new PublisherUnavailableError(
        'unexpected_redirect',
        'the publisher catalog redirected; redirects are not followed',
      )
    }
    if (response.status < 200 || response.status > 299) {
      throw new PublisherUnavailableError(
        'unexpected_status',
        `the publisher catalog returned HTTP status ${response.status}`,
        response.status,
      )
    }

    let bytes: Uint8Array
    try {
      bytes = await readBoundedBody(response, request.maxBytes)
    } catch (error) {
      // A stall after the headers is a timeout, not a malformed response. An
      // already typed failure (for example the streamed byte cap) passes
      // through unchanged.
      if (error instanceof PublisherUnavailableError) {
        throw error
      }
      const timedOut =
        error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
      throw new PublisherUnavailableError(
        timedOut ? 'timeout' : 'not_reachable',
        timedOut ? 'the publisher request timed out' : 'the publisher response could not be read',
      )
    }
    return {
      status: response.status,
      contentType: response.headers.get('content-type'),
      bytes,
    }
  }
}

type JsonRecord = Record<string, unknown>

function asRecord(value: unknown): JsonRecord | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as JsonRecord)
    : null
}

function textField(record: JsonRecord, key: string): string | null {
  const value = record[key]
  return typeof value === 'string' && value.trim() !== '' ? value : null
}

function integerField(record: JsonRecord, key: string): number | null {
  const value = record[key]
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null
}

function parseJsonBytes(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(bytes)) as unknown
  } catch {
    throw new PublisherUnavailableError(
      'malformed_response',
      'the publisher response is not valid JSON',
    )
  }
}

type PublisherListStandard = 'etsi_ts119612_tl' | 'etsi_ts119602_lote' | null

function pilotField(record: JsonRecord): boolean {
  const publicationProfile = record['publicationProfile']
  const mediaType = record['mediaType']
  return (
    (typeof publicationProfile === 'string' && publicationProfile.trim() !== '') ||
    (typeof mediaType === 'string' && mediaType.trim() !== '')
  )
}

/**
 * Identifies the list family from detail and manifest fields, never from the
 * summary counters or a list-key name. The live summary reports XML lists with
 * `versionCount: 0` and `latestSequenceNumber: null`, so the detail response is
 * authoritative for the versions and the manifest corroborates the artifact.
 * An ambiguous or mixed key is unsupported and left out.
 */
function classifyStandard(
  detail: JsonRecord,
  versions: readonly JsonRecord[],
  manifest: JsonRecord,
): PublisherListStandard {
  const detailStandard = textField(detail, 'standard')
  const versionXml = versions.some(
    (version) =>
      textField(version, 'standard') === 'TS 119 612' || textField(version, 'format') === 'xml',
  )
  const versionLote = versions.some(
    (version) =>
      textField(version, 'standard') === 'TS 119 602' ||
      textField(version, 'format') === 'json' ||
      textField(version, 'compactJadesSha256') !== null ||
      textField(version, 'loteJsonSha256') !== null,
  )
  const detailXml = detailStandard === 'TS 119 612' || versionXml
  const detailLote = detailStandard === 'TS 119 602' || versionLote

  const manifestStandard = textField(manifest, 'standard')
  const artifactFormat = textField(manifest, 'artifactFormat')?.toLowerCase() ?? ''
  const manifestXml =
    manifestStandard === 'TS 119 612' ||
    artifactFormat.includes('xml') ||
    asRecord(manifest['trustedList']) !== null
  const manifestLote =
    manifestStandard === 'TS 119 602' ||
    textField(manifest, 'loteType') !== null ||
    textField(manifest, 'loteIdentifier') !== null

  if ((detailXml && detailLote) || (manifestXml && manifestLote)) {
    return null
  }
  if (detailXml || manifestXml) {
    return 'etsi_ts119612_tl'
  }
  if (detailLote || manifestLote) {
    return 'etsi_ts119602_lote'
  }
  return null
}

function labelForCandidate(
  kind: 'etsi_ts119612_tl' | 'etsi_ts119602_lote',
  manifest: JsonRecord,
  listKey: string,
  fixture: boolean,
): string {
  const trustedList = asRecord(manifest['trustedList'])
  const schemeName = trustedList === null ? null : textField(trustedList, 'schemeName')
  const operator = textField(manifest, 'schemeOperatorName')
  const loteType = textField(manifest, 'loteType') ?? textField(manifest, 'loteIdentifier')
  const raw =
    kind === 'etsi_ts119612_tl'
      ? (schemeName ?? operator ?? loteType)
      : (operator ?? loteType ?? schemeName)
  const label = raw?.trim() === undefined || raw?.trim() === '' ? listKey : raw.trim()
  return boundLabel(fixture ? `${label} (test fixture)` : label)
}

function artifactUrl(
  origin: string,
  listKey: string,
  kind: 'etsi_ts119612_tl' | 'etsi_ts119602_lote',
): string {
  const artifact = kind === 'etsi_ts119612_tl' ? 'trusted-list.xml' : 'lote.jades'
  return `${origin}/lists/${encodeURIComponent(listKey)}/latest/${artifact}`
}

export interface PublisherCatalogSourceOptions {
  /** Normalized origin without a trailing slash path. */
  readonly origin: string
  readonly transport?: PublisherHttpTransport
  readonly requestTimeoutMs?: number
  readonly totalTimeoutMs?: number
  readonly cacheTtlMs?: number
  readonly failureCacheTtlMs?: number
  readonly maxLists?: number
  readonly concurrency?: number
  readonly maxResponseBytes?: number
  /** Monotonic clock in milliseconds; injectable for deterministic tests. */
  readonly now?: () => number
}

interface PublisherCacheEntry {
  readonly expiresAt: number
  readonly candidates: readonly PublisherSuggestion[]
}

interface PublisherFailureEntry {
  readonly expiresAt: number
  readonly error: PublisherUnavailableError
}

/**
 * Cached, bounded read of the public Publisher catalog. One refresh fans out
 * over at most `maxLists` keys with a fixed concurrency; concurrent callers
 * share the in-flight refresh, and a successful catalog is cached for a short
 * TTL so a keystroke never maps to an upstream request.
 */
export class PublisherCatalogSource {
  private readonly origin: string
  private readonly transport: PublisherHttpTransport
  private readonly requestTimeoutMs: number
  private readonly totalTimeoutMs: number
  private readonly cacheTtlMs: number
  private readonly failureCacheTtlMs: number
  private readonly maxLists: number
  private readonly concurrency: number
  private readonly maxResponseBytes: number
  private readonly now: () => number

  private cache: PublisherCacheEntry | null = null
  private failure: PublisherFailureEntry | null = null
  private inflight: Promise<readonly PublisherSuggestion[]> | null = null

  constructor(options: PublisherCatalogSourceOptions) {
    this.origin = normalizeOrigin(options.origin)
    this.transport = options.transport ?? createDefaultPublisherTransport()
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_PUBLISHER_REQUEST_TIMEOUT_MS
    this.totalTimeoutMs = options.totalTimeoutMs ?? DEFAULT_PUBLISHER_TOTAL_TIMEOUT_MS
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_PUBLISHER_CACHE_TTL_MS
    this.failureCacheTtlMs = options.failureCacheTtlMs ?? DEFAULT_PUBLISHER_FAILURE_CACHE_TTL_MS
    this.maxLists = options.maxLists ?? DEFAULT_PUBLISHER_MAX_LISTS
    this.concurrency = options.concurrency ?? DEFAULT_PUBLISHER_CONCURRENCY
    this.maxResponseBytes = options.maxResponseBytes ?? DEFAULT_PUBLISHER_MAX_RESPONSE_BYTES
    this.now = options.now ?? (() => Date.now())
  }

  /** Candidate keys in summary order, never the live artifact bytes. */
  async list(): Promise<readonly PublisherSuggestion[]> {
    const now = this.now()
    if (this.cache !== null && now < this.cache.expiresAt) {
      return this.cache.candidates
    }
    if (this.failure !== null && now < this.failure.expiresAt) {
      throw this.failure.error
    }
    if (this.inflight !== null) {
      return this.inflight
    }

    this.inflight = this.load()
      .then((candidates) => {
        this.cache = { expiresAt: this.now() + this.cacheTtlMs, candidates }
        this.failure = null
        return candidates
      })
      .catch((error: unknown) => {
        const unavailable =
          error instanceof PublisherUnavailableError
            ? error
            : new PublisherUnavailableError(
                'malformed_response',
                'the publisher catalog could not be read',
              )
        this.failure = { expiresAt: this.now() + this.failureCacheTtlMs, error: unavailable }
        throw unavailable
      })
      .finally(() => {
        this.inflight = null
      })
    return this.inflight
  }

  private async load(): Promise<readonly PublisherSuggestion[]> {
    const deadline = this.now() + this.totalTimeoutMs
    const summary = asRecord(await this.fetchJson(PUBLISHER_LISTS_PATH, deadline))
    const lists = summary?.['lists']
    if (!Array.isArray(lists)) {
      throw new PublisherUnavailableError(
        'malformed_response',
        'the publisher catalog did not return a lists array',
      )
    }

    const entries: { readonly listKey: string; readonly summary: JsonRecord }[] = []
    for (const value of lists.slice(0, this.maxLists)) {
      const record = asRecord(value)
      const listKey = record === null ? null : textField(record, 'listKey')
      if (record === null || listKey === null || !LIST_KEY_PATTERN.test(listKey)) {
        continue
      }
      entries.push({ listKey, summary: record })
    }

    const candidates = await mapWithConcurrency(entries, this.concurrency, async (entry) =>
      this.readList(entry.listKey, entry.summary, deadline),
    )
    return candidates.filter((candidate): candidate is PublisherSuggestion => candidate !== null)
  }

  private async readList(
    listKey: string,
    summary: JsonRecord,
    deadline: number,
  ): Promise<PublisherSuggestion | null> {
    const detail = await this.fetchOptionalJson(
      `${PUBLISHER_LISTS_PATH}/${encodeURIComponent(listKey)}`,
      deadline,
    )
    if (detail === null) {
      return null
    }
    if (pilotField(detail) || pilotField(summary)) {
      return null
    }

    const versionsValue = detail['versions']
    const versions = Array.isArray(versionsValue)
      ? versionsValue.map(asRecord).filter((version): version is JsonRecord => version !== null)
      : []
    if (versions.length === 0) {
      return null
    }
    if (versions.some((version) => pilotField(version))) {
      return null
    }
    const latestSequence = versions.reduce<number | null>((latest, version) => {
      const sequence = integerField(version, 'sequenceNumber')
      return sequence === null ? latest : latest === null ? sequence : Math.max(latest, sequence)
    }, null)
    if (latestSequence === null) {
      return null
    }

    const manifest = await this.fetchOptionalJson(
      `${PUBLISHER_LISTS_PATH}/${encodeURIComponent(listKey)}/versions/${String(latestSequence)}/manifest`,
      deadline,
    )
    if (manifest === null || pilotField(manifest)) {
      return null
    }

    const kind = classifyStandard(detail, versions, manifest)
    if (kind === null) {
      return null
    }
    const fixtureRecord = asRecord(manifest['fixture'])
    const fixture = fixtureRecord?.['fixtureMode'] === 'intentionally-broken'
    const url = artifactUrl(this.origin, listKey, kind)
    if (url.length > MAX_TRUST_LIST_SUGGESTION_URL_LENGTH) {
      return null
    }

    return {
      label: labelForCandidate(kind, manifest, listKey, fixture),
      url,
      kind,
      source: 'publisher',
      testSource: true,
      fixture,
    }
  }

  /** One JSON GET; a missing resource (HTTP 404) returns `null`. */
  private async fetchOptionalJson(path: string, deadline: number): Promise<JsonRecord | null> {
    try {
      return asRecord(await this.fetchJson(path, deadline))
    } catch (error) {
      if (error instanceof PublisherUnavailableError && error.status === 404) {
        return null
      }
      throw error
    }
  }

  private async fetchJson(path: string, deadline: number): Promise<unknown> {
    const remaining = deadline - this.now()
    if (remaining <= 0) {
      throw new PublisherUnavailableError('timeout', 'the publisher catalog exceeded its deadline')
    }
    const response = await this.transport({
      url: `${this.origin}${path}`,
      timeoutMs: Math.min(this.requestTimeoutMs, remaining),
      maxBytes: this.maxResponseBytes,
    })
    if (response.bytes.byteLength > this.maxResponseBytes) {
      throw new PublisherUnavailableError(
        'response_too_large',
        `the publisher response exceeds the ${this.maxResponseBytes}-byte limit`,
      )
    }
    if (!isJsonContentType(response.contentType)) {
      throw new PublisherUnavailableError(
        'unsupported_content_type',
        'the publisher response is not JSON',
      )
    }
    return parseJsonBytes(response.bytes)
  }
}

function normalizeOrigin(origin: string): string {
  let url: URL
  try {
    url = new URL(origin)
  } catch {
    throw new Error('invalid publisher origin')
  }
  if (url.origin !== origin) {
    throw new Error(
      'invalid publisher origin: expected a normalized origin without a trailing slash',
    )
  }
  return origin
}

/** Runs tasks with a fixed concurrency, preserving input order in the result. */
async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  task: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  const workers = Array.from(
    { length: Math.min(Math.max(1, concurrency), items.length) },
    async () => {
      for (;;) {
        const index = next
        next += 1
        if (index >= items.length) {
          return
        }
        results[index] = await task(items[index] as T)
      }
    },
  )
  await Promise.all(workers)
  return results
}

/** Bound on a display label, used by callers that build local labels too. */
export const MAX_PUBLISHER_LABEL_LENGTH = MAX_TRUST_LIST_SUGGESTION_LABEL_LENGTH
