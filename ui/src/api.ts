// Typed client for the public AttestBook product API (issues #36–#38).
//
// The UI is a client of the same versioned API the server exposes; it never
// bypasses the API to read the registry. Error messages are the stable, safe
// messages of the API error envelope, so a credential or claim value can never
// be echoed back through the client.

import { ADMIN_CSRF_HEADER } from './auth'
import type {
  Attestation,
  CaptureCorrelationResult,
  CaptureExplorerDetail,
  CaptureExplorerPage,
  CorrelateCaptureRequest,
  CredentialSchemaDocument,
  CredentialSchemaKind,
  CredentialValidationResult,
  DraftRulebook,
  DraftValidationReport,
  Provider,
  PublicationReadiness,
  Rulebook,
  RulebookPage,
  RulebookVersion,
  SaveDraftRequest,
  SchemaReference,
  TrustListSuggestionSearchResult,
  ValidateCredentialRequest,
  VersionDiff,
  VersionSchemaReferences,
} from './types'

/** Hard cap of the catalogue API page size (`limit` maximum). */
export const CATALOG_PAGE_LIMIT = 100

/** The product-API path that runs structural credential validation. */
export const CREDENTIAL_VALIDATION_PATH = '/api/v1/credentials/validate'

/** The public path that runs live validation of an unsaved draft document. */
export const DRAFT_VALIDATION_PATH = '/api/v1/rulebooks/validate-draft'

/** The mock-backed capture explorer list path (issue #48). */
export const CAPTURES_PATH = '/api/v1/captures'

/** Hard cap of the capture explorer API page size (`limit` maximum). */
export const CAPTURE_PAGE_LIMIT = 100

/**
 * Same-origin editor path that suggests Trusted List and LoTE URLs (#165).
 * The input is only ever sent here; the editor never searches a remote origin.
 */
export const TRUST_LIST_SUGGESTIONS_PATH = '/api/v1/editor/trust-list-suggestions'

export interface CatalogApi {
  listProviders(signal?: AbortSignal): Promise<readonly Provider[]>
  listRulebooks(signal?: AbortSignal): Promise<RulebookPage>
  getRulebook(rulebookId: string, signal?: AbortSignal): Promise<Rulebook>
  listAttestations(rulebookId: string, signal?: AbortSignal): Promise<readonly Attestation[]>
  listSchemaReferences(
    rulebookId: string,
    signal?: AbortSignal,
  ): Promise<readonly SchemaReference[]>
  listVersions(rulebookId: string, signal?: AbortSignal): Promise<readonly RulebookVersion[]>
  /**
   * Reads the schema references frozen in one exact version snapshot, with the
   * public hosted-document association the server derived from its store
   * (#103). The version label and digest pin which snapshot was inspected.
   */
  getVersionSchemaReferences(
    rulebookId: string,
    version: string,
    signal?: AbortSignal,
  ): Promise<VersionSchemaReferences>
  getVersionDiff(
    rulebookId: string,
    fromVersion: string,
    toVersion: string,
    signal?: AbortSignal,
  ): Promise<VersionDiff>
}

/**
 * The editor writes with the administrator browser session (issue #91). The
 * browser sends the HttpOnly session cookie automatically and the client echoes
 * the session-bound CSRF token in `X-CSRF-Token`; no provider bearer token is
 * read, entered or sent. It is a separate interface so the read-only catalog
 * views never depend on the mutating paths, and tests can provide a fake editor
 * without faking catalog reads.
 */
export interface EditorApi {
  getDraft(rulebookId: string, signal?: AbortSignal): Promise<DraftRulebook>
  replaceDraft(
    rulebookId: string,
    request: SaveDraftRequest,
    csrfToken: string,
    signal?: AbortSignal,
  ): Promise<DraftRulebook>
  createDraft(request: SaveDraftRequest, csrfToken: string, signal?: AbortSignal): Promise<Rulebook>
  validateDraft(request: SaveDraftRequest, signal?: AbortSignal): Promise<DraftValidationReport>
  /**
   * Registers a hosted schema document through the administrator session and
   * returns its canonical URI and SRI pin (#100). The body is the exact pasted
   * or uploaded text; the server computes the digest over those bytes.
   */
  registerSchemaDocument(
    kind: CredentialSchemaKind,
    documentText: string,
    csrfToken: string,
    signal?: AbortSignal,
  ): Promise<CredentialSchemaDocument>
  /**
   * Reads the exact stored bytes of a hosted schema document from its public,
   * same-origin content route, so the editor can load it for editing.
   */
  getSchemaDocumentContent(documentId: string, signal?: AbortSignal): Promise<string>
  /**
   * Reads bounded Trusted List and LoTE suggestions from the same-origin editor
   * endpoint (#165). It sends only the typed query, never a tenant or token.
   */
  listTrustListSuggestions(
    query: string,
    signal?: AbortSignal,
  ): Promise<TrustListSuggestionSearchResult>
  /** Draft lifecycle reads used by the editor's publication panel (#41). */
  listVersions(rulebookId: string, signal?: AbortSignal): Promise<readonly RulebookVersion[]>
  getPublicationReadiness(
    rulebookId: string,
    version: string,
    signal?: AbortSignal,
  ): Promise<PublicationReadiness>
  createVersion(
    rulebookId: string,
    version: string,
    csrfToken: string,
    signal?: AbortSignal,
  ): Promise<RulebookVersion>
  refreshVersion(
    rulebookId: string,
    version: string,
    csrfToken: string,
    signal?: AbortSignal,
  ): Promise<RulebookVersion>
  publishVersion(
    rulebookId: string,
    version: string,
    csrfToken: string,
    signal?: AbortSignal,
  ): Promise<RulebookVersion>
}

export function rulebookDraftPath(rulebookId: string): string {
  return `/api/v1/rulebooks/${encodeURIComponent(rulebookId)}/draft`
}

/**
 * The validation endpoint used by the playground. It is separate from
 * `CatalogApi` so the read-only catalog views do not depend on the mutating
 * request path, and tests can provide a fake validator without faking reads.
 */
export interface ValidationApi {
  validateCredential(
    input: ValidateCredentialRequest,
    signal?: AbortSignal,
  ): Promise<CredentialValidationResult>
}

export class CatalogApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** Machine-readable `error.code` of the API envelope, when present. */
    readonly code: string | null = null,
  ) {
    super(message)
    this.name = 'CatalogApiError'
  }
}

/**
 * A write rejected because the browser session is missing, expired or lost its
 * CSRF binding. A `403 forbidden` is an ownership refusal, not a session
 * problem, so it must surface the server's message instead of a sign-in prompt.
 */
export function isSessionAuthError(error: unknown): boolean {
  return (
    error instanceof CatalogApiError &&
    (error.status === 401 || (error.status === 403 && error.code === 'csrf_failed'))
  )
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

interface ErrorEnvelope {
  readonly error?: {
    readonly message?: unknown
    readonly code?: unknown
  }
}

async function readError(
  response: Response,
  label = 'catalog',
): Promise<{ readonly message: string; readonly code: string | null }> {
  try {
    const body = (await response.json()) as ErrorEnvelope
    const message =
      typeof body.error?.message === 'string' && body.error.message !== ''
        ? body.error.message
        : `The ${label} request failed with HTTP ${response.status}.`
    const code =
      typeof body.error?.code === 'string' && body.error.code !== '' ? body.error.code : null
    return { message, code }
  } catch {
    // A non-JSON error body must not replace the request failure.
  }
  return { message: `The ${label} request failed with HTTP ${response.status}.`, code: null }
}

function singleData<T>(body: unknown, label = 'catalog'): T {
  if (typeof body !== 'object' || body === null || !('data' in body)) {
    throw new CatalogApiError(`The ${label} returned an unexpected response.`, 0)
  }
  return (body as { readonly data: T }).data
}

async function getJson<T>(fetchImpl: FetchLike, path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetchImpl(path, {
    headers: { accept: 'application/json' },
    ...(signal === undefined ? {} : { signal }),
  })
  if (!response.ok) {
    const failure = await readError(response)
    throw new CatalogApiError(failure.message, response.status, failure.code)
  }
  return (await response.json()) as T
}

/** Builds the HTTP client; `fetchImpl` is injectable for tests. */
export function createHttpCatalogApi(
  fetchImpl: FetchLike = (input, init) => fetch(input, init),
): CatalogApi {
  const rulebookPath = (rulebookId: string) => `/api/v1/rulebooks/${encodeURIComponent(rulebookId)}`
  return {
    async listProviders(signal) {
      const body = await getJson<unknown>(fetchImpl, '/api/v1/providers', signal)
      return singleData<readonly Provider[]>(body)
    },
    listRulebooks(signal) {
      const path = `/api/v1/rulebooks?limit=${CATALOG_PAGE_LIMIT}&offset=0`
      return getJson<RulebookPage>(fetchImpl, path, signal)
    },
    async getRulebook(rulebookId, signal) {
      const body = await getJson<unknown>(fetchImpl, rulebookPath(rulebookId), signal)
      return singleData<Rulebook>(body)
    },
    async listAttestations(rulebookId, signal) {
      const path = `${rulebookPath(rulebookId)}/attestations`
      const body = await getJson<unknown>(fetchImpl, path, signal)
      return singleData<readonly Attestation[]>(body)
    },
    async listSchemaReferences(rulebookId, signal) {
      const path = `${rulebookPath(rulebookId)}/schema-references`
      const body = await getJson<unknown>(fetchImpl, path, signal)
      return singleData<readonly SchemaReference[]>(body)
    },
    async listVersions(rulebookId, signal) {
      const path = `${rulebookPath(rulebookId)}/versions`
      const body = await getJson<unknown>(fetchImpl, path, signal)
      return singleData<readonly RulebookVersion[]>(body)
    },
    async getVersionSchemaReferences(rulebookId, version, signal) {
      const path = versionSchemaReferencesPath(rulebookId, version)
      const body = await getJson<unknown>(fetchImpl, path, signal)
      return singleData<VersionSchemaReferences>(body, 'version schema references')
    },
    async getVersionDiff(rulebookId, fromVersion, toVersion, signal) {
      const query = new URLSearchParams({ to: toVersion })
      const path = `${rulebookPath(rulebookId)}/versions/${encodeURIComponent(fromVersion)}/compare?${query.toString()}`
      const body = await getJson<unknown>(fetchImpl, path, signal)
      return singleData<VersionDiff>(body, 'version comparison')
    },
  }
}

/**
 * The public API path of a version snapshot's exact bytes. The link is an
 * export: the response carries `Content-Digest` and an `ETag` so a consumer can
 * verify it against the digest shown in the version history.
 */
export function versionContentPath(rulebookId: string, version: string): string {
  return `/api/v1/rulebooks/${encodeURIComponent(rulebookId)}/versions/${encodeURIComponent(version)}/content`
}

/** Public path of one exact version's schema references and hosted provenance. */
export function versionSchemaReferencesPath(rulebookId: string, version: string): string {
  return `/api/v1/rulebooks/${encodeURIComponent(rulebookId)}/versions/${encodeURIComponent(version)}/schema-references`
}

/**
 * Builds the HTTP client for `POST /api/v1/credentials/validate`. The credential
 * is sent in the request body only; it never appears in a URL, the result or an
 * error message.
 */
export function createHttpValidationApi(
  fetchImpl: FetchLike = (input, init) => fetch(input, init),
): ValidationApi {
  return {
    async validateCredential(input, signal) {
      const response = await fetchImpl(CREDENTIAL_VALIDATION_PATH, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify(input),
        ...(signal === undefined ? {} : { signal }),
      })
      if (!response.ok) {
        const failure = await readError(response, 'validation')
        throw new CatalogApiError(failure.message, response.status, failure.code)
      }
      let body: unknown
      try {
        body = await response.json()
      } catch {
        throw new CatalogApiError('The validation returned an unexpected response.', 0)
      }
      return singleData<CredentialValidationResult>(body, 'validation')
    },
  }
}

/**
 * Builds the HTTP client for the draft editor. A write sends the same-origin
 * session cookie and its CSRF token only; validation is public and read-only.
 */
export function createHttpEditorApi(
  fetchImpl: FetchLike = (input, init) => fetch(input, init),
): EditorApi {
  async function readBody(response: Response, label: string): Promise<unknown> {
    if (!response.ok) {
      const failure = await readError(response, label)
      throw new CatalogApiError(failure.message, response.status, failure.code)
    }
    try {
      return await response.json()
    } catch {
      throw new CatalogApiError(`The ${label} returned an unexpected response.`, 0)
    }
  }

  async function readData<T>(response: Response, label: string): Promise<T> {
    return singleData<T>(await readBody(response, label), label)
  }

  async function writeJson<T>(
    path: string,
    body: unknown,
    csrfToken: string | undefined,
    method: 'POST' | 'PUT',
    signal: AbortSignal | undefined,
    label: string,
  ): Promise<T> {
    const response = await fetchImpl(path, {
      method,
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        ...(csrfToken === undefined ? {} : { [ADMIN_CSRF_HEADER]: csrfToken }),
      },
      credentials: 'same-origin',
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      ...(signal === undefined ? {} : { signal }),
    })
    return readData<T>(response, label)
  }

  async function postJson<T>(
    path: string,
    request: SaveDraftRequest,
    csrfToken: string | undefined,
    method: 'POST' | 'PUT',
    signal: AbortSignal | undefined,
    label: string,
  ): Promise<T> {
    return writeJson<T>(path, request, csrfToken, method, signal, label)
  }

  const versionPath = (rulebookId: string, version: string) =>
    `/api/v1/rulebooks/${encodeURIComponent(rulebookId)}/versions/${encodeURIComponent(version)}`

  return {
    async getDraft(rulebookId, signal) {
      const response = await fetchImpl(rulebookDraftPath(rulebookId), {
        headers: { accept: 'application/json' },
        ...(signal === undefined ? {} : { signal }),
      })
      return readData<DraftRulebook>(response, 'draft')
    },
    replaceDraft(rulebookId, request, csrfToken, signal) {
      return postJson<DraftRulebook>(
        rulebookDraftPath(rulebookId),
        request,
        csrfToken,
        'PUT',
        signal,
        'draft save',
      )
    },
    createDraft(request, csrfToken, signal) {
      return postJson<Rulebook>(
        '/api/v1/rulebooks',
        request,
        csrfToken,
        'POST',
        signal,
        'draft create',
      )
    },
    validateDraft(request, signal) {
      return postJson<DraftValidationReport>(
        DRAFT_VALIDATION_PATH,
        request,
        undefined,
        'POST',
        signal,
        'draft validation',
      )
    },
    async registerSchemaDocument(kind, documentText, csrfToken, signal) {
      const response = await fetchImpl(
        `/api/v1/schema-documents?kind=${encodeURIComponent(kind)}`,
        {
          method: 'POST',
          headers: {
            accept: 'application/json',
            'content-type': 'application/schema+json',
            [ADMIN_CSRF_HEADER]: csrfToken,
          },
          credentials: 'same-origin',
          body: documentText,
          ...(signal === undefined ? {} : { signal }),
        },
      )
      return readData<CredentialSchemaDocument>(response, 'schema registration')
    },
    async getSchemaDocumentContent(documentId, signal) {
      // The path is same-origin on purpose: the canonical URL carries the
      // configured public origin, which need not be the one the browser uses.
      const response = await fetchImpl(
        `/api/v1/schema-documents/${encodeURIComponent(documentId)}/content`,
        {
          headers: { accept: 'application/schema+json, application/json' },
          ...(signal === undefined ? {} : { signal }),
        },
      )
      if (!response.ok) {
        const failure = await readError(response, 'stored schema')
        throw new CatalogApiError(failure.message, response.status, failure.code)
      }
      return response.text()
    },
    async listTrustListSuggestions(query, signal) {
      const search = new URLSearchParams({ q: query })
      const response = await fetchImpl(`${TRUST_LIST_SUGGESTIONS_PATH}?${search.toString()}`, {
        headers: { accept: 'application/json' },
        credentials: 'same-origin',
        ...(signal === undefined ? {} : { signal }),
      })
      const body = await readBody(response, 'trust list suggestions')
      if (
        typeof body !== 'object' ||
        body === null ||
        !Array.isArray((body as { readonly data?: unknown }).data)
      ) {
        throw new CatalogApiError('The trust list suggestions returned an unexpected response.', 0)
      }
      const result = body as {
        readonly data: TrustListSuggestionSearchResult['suggestions']
        readonly publisher?: { readonly status?: unknown }
      }
      const status = result.publisher?.status
      return {
        suggestions: result.data,
        publisherStatus:
          status === 'ok' || status === 'unavailable' || status === 'not_configured'
            ? status
            : 'unavailable',
      }
    },
    async listVersions(rulebookId, signal) {
      const response = await fetchImpl(
        `/api/v1/rulebooks/${encodeURIComponent(rulebookId)}/versions`,
        {
          headers: { accept: 'application/json' },
          ...(signal === undefined ? {} : { signal }),
        },
      )
      return readData<readonly RulebookVersion[]>(response, 'version history')
    },
    async getPublicationReadiness(rulebookId, version, signal) {
      const response = await fetchImpl(
        `${versionPath(rulebookId, version)}/publication-readiness`,
        {
          headers: { accept: 'application/json' },
          ...(signal === undefined ? {} : { signal }),
        },
      )
      return readData<PublicationReadiness>(response, 'publication readiness')
    },
    createVersion(rulebookId, version, csrfToken, signal) {
      return writeJson<RulebookVersion>(
        `/api/v1/rulebooks/${encodeURIComponent(rulebookId)}/versions`,
        { version },
        csrfToken,
        'POST',
        signal,
        'version create',
      )
    },
    refreshVersion(rulebookId, version, csrfToken, signal) {
      return writeJson<RulebookVersion>(
        `${versionPath(rulebookId, version)}/refresh`,
        {},
        csrfToken,
        'POST',
        signal,
        'version refresh',
      )
    },
    publishVersion(rulebookId, version, csrfToken, signal) {
      return writeJson<RulebookVersion>(
        `${versionPath(rulebookId, version)}/publish`,
        {},
        csrfToken,
        'POST',
        signal,
        'version publish',
      )
    },
  }
}

/** The public path of the capture explorer API for one capture. */
export function capturePath(captureId: string): string {
  return `${CAPTURES_PATH}/${encodeURIComponent(captureId)}`
}

/**
 * Read interface of the mock-backed capture explorer. Every capture is served
 * by the deterministic local mock source. Correlation runs the structural
 * credential engine and records the correlation server-side, so it requires an
 * authenticated administrator session; the browser sends its session cookie
 * and the client echoes the session-bound CSRF token.
 */
export interface CaptureExplorerApi {
  listCaptures(signal?: AbortSignal): Promise<CaptureExplorerPage>
  getCapture(captureId: string, signal?: AbortSignal): Promise<CaptureExplorerDetail>
  correlateCapture(
    captureId: string,
    request: CorrelateCaptureRequest,
    csrfToken: string,
    signal?: AbortSignal,
  ): Promise<CaptureCorrelationResult>
}

/** Builds the HTTP client for the capture explorer API. */
export function createHttpCaptureApi(
  fetchImpl: FetchLike = (input, init) => fetch(input, init),
): CaptureExplorerApi {
  async function readData<T>(response: Response, label: string): Promise<T> {
    if (!response.ok) {
      const failure = await readError(response, label)
      throw new CatalogApiError(failure.message, response.status, failure.code)
    }
    let body: unknown
    try {
      body = await response.json()
    } catch {
      throw new CatalogApiError(`The ${label} returned an unexpected response.`, 0)
    }
    return singleData<T>(body, label)
  }

  return {
    async listCaptures(signal) {
      const response = await fetchImpl(`${CAPTURES_PATH}?limit=${CAPTURE_PAGE_LIMIT}&offset=0`, {
        headers: { accept: 'application/json' },
        ...(signal === undefined ? {} : { signal }),
      })
      if (!response.ok) {
        const failure = await readError(response, 'capture')
        throw new CatalogApiError(failure.message, response.status, failure.code)
      }
      return (await response.json()) as CaptureExplorerPage
    },
    async getCapture(captureId, signal) {
      const response = await fetchImpl(capturePath(captureId), {
        headers: { accept: 'application/json' },
        ...(signal === undefined ? {} : { signal }),
      })
      return readData<CaptureExplorerDetail>(response, 'capture')
    },
    async correlateCapture(captureId, request, csrfToken, signal) {
      const response = await fetchImpl(`${capturePath(captureId)}/validate`, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          [ADMIN_CSRF_HEADER]: csrfToken,
        },
        credentials: 'same-origin',
        body: JSON.stringify(request),
        ...(signal === undefined ? {} : { signal }),
      })
      return readData<CaptureCorrelationResult>(response, 'capture validation')
    },
  }
}

export function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === 'AbortError') ||
    (error instanceof Error && error.name === 'AbortError')
  )
}
