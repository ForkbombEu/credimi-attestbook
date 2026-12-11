// Generated OpenAPI 3.1 document for the versioned product API (issue #34).
//
// The document is derived from the same `API_ROUTES` table that registers the
// Hono handlers (./routes.ts) and from the shared Zod schemas (./schemas.ts),
// so a route and its documented operation cannot drift. `bun run openapi:check`
// validates the generated document against the official OpenAPI 3.1 schema and
// the contract tests compare it with the routes Hono actually registered.

import { API_ROUTES, type ApiOperationId, type ApiRouteSpec } from './routes'
import { OPENAPI_COMPONENTS, componentJsonSchema } from './schemas'

/** OpenAPI specification version produced by this module. */
export const OPENAPI_VERSION = '3.1.0'

/** Version of the API contract document itself. */
export const API_CONTRACT_VERSION = '1.21.0'

/** URL prefix that carries the product API's major version. */
export const API_VERSION_PREFIX = '/api/v1'

/**
 * Public, unversioned path that serves this generated document as JSON. It is
 * deliberately outside `API_ROUTES`: the documentation endpoint describes the
 * contract, while `/api/v1` carries the product API's major version.
 */
export const OPENAPI_DOCUMENT_PATH = '/openapi.json'

type JsonObject = Record<string, unknown>

export interface OpenApiDocument {
  readonly openapi: string
  readonly info: JsonObject
  readonly servers: readonly JsonObject[]
  readonly tags: readonly JsonObject[]
  readonly paths: Record<string, Record<string, JsonObject>>
  readonly components: JsonObject
}

const TAG_DESCRIPTIONS: readonly { readonly name: string; readonly description: string }[] = [
  {
    name: 'service',
    description: 'Unversioned operational endpoints. Not part of the versioned resource API.',
  },
  {
    name: 'providers',
    description: 'Public provider identities referenced by catalogue rulebooks.',
  },
  {
    name: 'auth',
    description:
      'Environment-configured administrator browser login and opaque server-side sessions. A live session resolves to the same provider actor as a provider bearer token; both authorize the protected write routes.',
  },
  { name: 'rulebooks', description: 'Stable rulebook identity, content and schema references.' },
  { name: 'versions', description: 'Immutable rulebook snapshots, digests and publication.' },
  {
    name: 'schemas',
    description:
      'Provider-authorized registration of immutable credential schema documents and public, unauthenticated retrieval of their exact bytes at permanent URLs built from the configured public origin.',
  },
  {
    name: 'imports',
    description: 'Bounded import previews and idempotent draft import from URL or JSON sources.',
  },
  {
    name: 'issuers',
    description:
      'Bounded OpenID4VCI credential issuer metadata discovery, candidate rulebook association and rulebook-driven unsigned issuer fixtures.',
  },
  {
    name: 'credentials',
    description: 'Structural credential validation with explicit per-dimension evidence.',
  },
  {
    name: 'conformance',
    description:
      'Reproducible continuous-conformance evidence: a stable result reference and machine-readable structural evidence for external orchestration. No execution is scheduled or observed.',
  },
  {
    name: 'captures',
    description:
      'Mock-backed normalized capture evidence, redacted artifact projection and pinned-rulebook correlation. No live capture component is integrated.',
  },
  {
    name: 'verifiers',
    description:
      'Typed verifier constraints and explicitly partial OpenID4VP-aware policy mappings of pinned rulebook versions.',
  },
  {
    name: 'catalog',
    description:
      'EC TS11 v1.0.1 catalogue of attestations. The public, unauthenticated list and detail reads return a signed `SchemaMeta` response as `application/jwt`; the response `x-jku-url` header names the public JSON Web Key Set used to verify it. The signing module fixes `iss` and the JWKS URL to the configured public origin; request host and forwarding headers never select them. `SchemaMeta` is the catalogue descriptor, not the credential schema document bytes served by `/api/v1/schema-documents`; catalogue write/delete methods and the Commission registration workflow are separate work.',
  },
  {
    name: 'editor',
    description:
      'Authenticated, same-origin editor affordances that help a provider author a rulebook. Trusted List and LoTE suggestions merge public published references, the caller’s own draft references and the configured Credimi Publisher test catalog under server-side time, size, fan-out and cache bounds; they are references only and never fetch a provider-entered URL or establish signer trust.',
  },
  {
    name: 'subscriptions',
    description:
      'Anonymous webhook-subscription registration for publicly published rulebooks, management with a per-subscription token, an explicit callback verification handshake, a durable at-least-once publication-delivery outbox and a bounded management-token-protected delivery-status view. Registration stores a pending subscription only; the management-token authenticated verification initiation contacts the callback endpoint, and publication delivery runs asynchronously in the in-process dispatcher after the publication transaction commits.',
  },
]

function toOpenApiPath(path: string): string {
  return path.replace(/:([A-Za-z0-9_]+)/g, '{$1}')
}

function pathParameterNames(path: string): readonly string[] {
  return [...path.matchAll(/:([A-Za-z0-9_]+)/g)]
    .map((match) => match[1])
    .filter((name): name is string => name !== undefined)
}

function parameterObject(parameter: {
  readonly name: string
  readonly in: 'query' | 'path'
  readonly required: boolean
  readonly description: string
  readonly schema: Readonly<Record<string, unknown>>
  readonly example?: unknown
  readonly style?: 'form'
  readonly explode?: boolean
}): JsonObject {
  return {
    name: parameter.name,
    in: parameter.in,
    required: parameter.required,
    description: parameter.description,
    ...(parameter.style === undefined ? {} : { style: parameter.style }),
    ...(parameter.explode === undefined ? {} : { explode: parameter.explode }),
    schema: parameter.schema,
    ...(parameter.example === undefined ? {} : { example: parameter.example }),
  }
}

/**
 * The CSRF header a cookie-authenticated state change must present. It is
 * optional for the bearer path, so it is documented on every protected
 * non-GET operation exactly as the route table derives the check.
 */
function csrfHeaderParameter(route: ApiRouteSpec): JsonObject | null {
  // Every state-changing operation that can authenticate with the session
  // cookie needs CSRF evidence: the protected write routes and logout.
  if ((!route.security && !route.sessionAuth) || route.method === 'get') {
    return null
  }
  return {
    name: 'X-CSRF-Token',
    in: 'header',
    required: false,
    description:
      'Required when the request authenticates with the administrator browser-session cookie. Value: the `csrfToken` returned by POST /api/v1/auth/login or GET /api/v1/auth/me. A missing or wrong token answers 403 csrf_failed.',
    schema: { type: 'string' },
  }
}

function operationParameters(route: ApiRouteSpec): readonly JsonObject[] {
  const declared = new Set((route.parameters ?? []).map((parameter) => parameter.name))
  const implicitPathParameters = pathParameterNames(route.path)
    .filter((name) => !declared.has(name))
    .map((name) =>
      parameterObject({
        name,
        in: 'path',
        required: true,
        description: 'Path parameter.',
        schema: { type: 'string' },
      }),
    )
  const csrf = csrfHeaderParameter(route)
  return [
    ...(route.parameters ?? []).map(parameterObject),
    ...implicitPathParameters,
    ...(csrf === null ? [] : [csrf]),
  ]
}

function responseObject(response: ApiRouteSpec['responses'][number]): JsonObject {
  return {
    description: response.description,
    ...(response.schema === undefined
      ? {}
      : {
          content: {
            [response.mediaType ?? 'application/json']: {
              schema: { $ref: `#/components/schemas/${response.schema}` },
            },
          },
        }),
    ...(response.headers === undefined
      ? {}
      : {
          headers: Object.fromEntries(
            response.headers.map((header) => [
              header.name,
              { description: header.description, schema: { type: 'string' } },
            ]),
          ),
        }),
  }
}

function operationObject(route: ApiRouteSpec): JsonObject {
  const parameters = operationParameters(route)
  const responses: JsonObject = {}
  for (const response of route.responses) {
    responses[String(response.status)] = responseObject(response)
  }

  return {
    operationId: route.operationId,
    summary: route.summary,
    description: route.description,
    tags: [route.tag],
    ...(route.security
      ? // Alternative requirements: either credential authenticates the actor.
        { security: [{ bearerAuth: [] }, { sessionAuth: [] }] }
      : route.sessionAuth
        ? { security: [{ sessionAuth: [] }] }
        : route.subscriptionAuth
          ? // A per-subscription management token, never a provider credential.
            { security: [{ subscriptionTokenAuth: [] }] }
          : {}),
    ...(parameters.length === 0 ? {} : { parameters }),
    ...(route.request === undefined
      ? {}
      : {
          requestBody: {
            required: route.request.required,
            description: route.request.description,
            content: {
              [route.request.mediaType]: {
                schema: { $ref: `#/components/schemas/${route.request.schema}` },
              },
            },
          },
        }),
    responses,
  }
}

/** Builds the OpenAPI 3.1 document from the shared route and schema definitions. */
export function buildOpenApiDocument(): OpenApiDocument {
  const paths: Record<string, Record<string, JsonObject>> = {}
  for (const route of API_ROUTES) {
    const path = toOpenApiPath(route.path)
    const pathItem = (paths[path] ??= {})
    pathItem[route.method] = operationObject(route)
  }

  const schemas: JsonObject = {}
  for (const name of Object.keys(OPENAPI_COMPONENTS) as (keyof typeof OPENAPI_COMPONENTS)[]) {
    schemas[name] = componentJsonSchema(name)
  }

  return {
    openapi: OPENAPI_VERSION,
    info: {
      title: 'AttestBook product API',
      version: API_CONTRACT_VERSION,
      summary: 'Versioned REST contract for the implemented AttestBook capabilities.',
      description: [
        'This is the product REST API described by docs/specification.md §13. It also documents the implemented EC TS11 v1.0.1 catalogue read routes (`GET /api/v1/schemas` and `GET /api/v1/schemas/{schemaId}`) and their verification-key endpoint; catalogue writes and Commission registration are not implemented.',
        'The major version is carried in the URL under `/api/v1`. Within v1 only additive, backwards-compatible',
        'changes are made. Successful responses use a `{ "data": ... }` envelope (lists add `pagination`);',
        'failures use `{ "error": { "code", "message", "details"? } }`. Reads are public; writes accept either an',
        'AttestBook provider bearer token or the administrator browser-session cookie, both resolving to the same',
        'provider actor. A state-changing cookie request must also echo the session-bound `X-CSRF-Token`; a present',
        'but invalid bearer never falls back to a cookie session. See docs/api.md for the versioning, idempotency',
        'and error policy.',
      ].join(' '),
      license: { name: 'Apache-2.0' },
    },
    servers: [{ url: '/', description: 'Same-origin deployment.' }],
    tags: TAG_DESCRIPTIONS.map((tag) => ({ ...tag })),
    paths,
    components: {
      schemas,
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          description:
            'AttestBook provider write token. Tokens are issued by operator provisioning, are never returned by the API and are sent only in the Authorization header.',
        },
        sessionAuth: {
          type: 'apiKey',
          in: 'cookie',
          name: 'attestbook_admin_session',
          description:
            'Opaque administrator browser-session identifier bound to an existing provider. Set HttpOnly and SameSite=Lax by POST /api/v1/auth/login, revoked by POST /api/v1/auth/logout, never accepted from a URL or request body. Every state-changing request that uses it must also send the session `csrfToken` in X-CSRF-Token; GET /api/v1/auth/me returns the current token.',
        },
        subscriptionTokenAuth: {
          type: 'http',
          scheme: 'bearer',
          description:
            'Per-subscription management token returned exactly once by POST /api/v1/rulebooks/{rulebookId}/subscriptions. It authorizes only that one subscription; it is not a provider bearer token and the administrator session cookie has no authority on these routes. Only its SHA-256 hash is stored.',
        },
      },
    },
  }
}

/** Operation ids in the OpenAPI document, for contract checks. */
export function documentedOperationIds(): readonly ApiOperationId[] {
  return Object.values(buildOpenApiDocument().paths).flatMap((pathItem) =>
    Object.values(pathItem)
      .map((operation) => operation['operationId'])
      .filter((id): id is ApiOperationId => typeof id === 'string'),
  )
}
