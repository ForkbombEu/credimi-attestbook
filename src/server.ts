import { existsSync } from 'node:fs'

import { createApp } from './app'
import { AdminAuth, loadAdminLoginConfig } from './auth'
import { createMockCaptureExplorer } from './capture'
import { createCatalogSigning, type CatalogSigning } from './catalog'
import { loadConfig } from './config'
import { openDatabase } from './db/database'
import { applyMigrations } from './db/migrations'
import { IssuerFixtureGenerator } from './fixtures'
import { Registry } from './registry'
import { SubscriptionService, WebhookOutboxDispatcher } from './subscriptions'
import { PublisherCatalogSource, TrustListSuggestionService } from './suggestions'
import { CredentialValidator, RulebookSnapshotCache } from './validation'

/** Vite writes the built web UI here; `bun run build` produces it. */
const UI_DIST_PATH = './dist/ui'

const config = loadConfig()

// TS11 catalogue response signing is optional: without CATALOG_SIGNING_JWKS the
// standalone application still serves every configured route, but no catalogue
// response or key set is issued. A malformed enabled configuration fails here,
// before the listener starts, instead of generating a disposable identity.
let catalogSigning: CatalogSigning
try {
  catalogSigning = await createCatalogSigning(config.catalogSigning)
} catch (error) {
  console.error(error instanceof Error ? error.message : 'invalid catalogue signing configuration')
  process.exit(1)
}
if (!catalogSigning.available) {
  console.warn(
    'CATALOG_SIGNING_JWKS is not set: TS11 catalogue response signing and public key publication are unavailable',
  )
}

const database = openDatabase(config.databasePath)
applyMigrations(database)

// Schema registration and every other sandbox consumer share these bounds and
// the one private writable base directory for the sandbox child.
const schemaSandbox = {
  timeoutMs: config.schemaSandboxTimeoutMs,
  maxRssBytes: config.schemaSandboxMaxRssMb * 1024 * 1024,
  maxConcurrent: config.schemaSandboxConcurrency,
  tempDir: config.schemaSandboxTempDir,
}
const registry = new Registry({ database, schemaSandboxLimits: schemaSandbox })
// A snapshot published before #168 has no frozen schema identity. Backfill the
// durable conservative mapping once, before the public catalogue can read it;
// a renamed or removed legacy type stays unmapped and is omitted with a
// diagnostic instead of being given a guessed identity.
try {
  const legacy = registry.backfillLegacySchemaIdentities()
  if (legacy.unmapped > 0) {
    console.warn(
      `TS11 catalogue: ${String(legacy.unmapped)} legacy published attestation type(s) have no unambiguous schema identity and are omitted`,
    )
  }
} catch (error) {
  console.error(
    'TS11 catalogue: the legacy schema identity backfill failed; ambiguous entries stay omitted',
    error instanceof Error ? error.message : error,
  )
}
// Anonymous webhook subscriptions stay inert until the subscriber explicitly
// verifies its callback. Production keeps the test-only loopback HTTP opt-in
// off, so only public HTTPS callback URLs are accepted and contacted; the local
// UAT start script enables it for a disposable loopback callback server.
// Publication delivery derives the per-subscription signing secret from
// SUBSCRIPTION_WEBHOOK_SIGNING_KEY. A deployment that does not configure the key
// still serves the registry and subscriptions but performs no delivery and
// issues no webhook secret, instead of falling back to a generated key.
if (config.subscriptionWebhookSigningKey === null) {
  console.warn(
    'SUBSCRIPTION_WEBHOOK_SIGNING_KEY is not set: publication webhook delivery is disabled and registrations receive no webhook secret',
  )
}
// The durable outbox and its in-process dispatcher need no broker or extra
// service. Enqueue is a bounded SQLite write after the publication transaction
// commits; retries and restart recovery are durable.
const webhookOutbox = new WebhookOutboxDispatcher({
  database,
  signingKey: config.subscriptionWebhookSigningKey,
  allowLoopbackHttp: config.subscriptionsAllowLoopbackHttp,
})
webhookOutbox.start()
const subscriptions = new SubscriptionService({
  database,
  source: registry,
  allowLoopbackHttp: config.subscriptionsAllowLoopbackHttp,
  webhookSigningKey: config.subscriptionWebhookSigningKey,
})
// Trusted List and LoTE suggestions always serve local references. The
// Credimi Publisher catalog is an optional, operator-configured test source; a
// missing origin keeps the endpoint local-only instead of failing startup.
const trustListPublisher =
  config.trustListPublisherOrigin === null
    ? undefined
    : new PublisherCatalogSource({ origin: config.trustListPublisherOrigin })
const trustListSuggestions = new TrustListSuggestionService({
  registry,
  ...(trustListPublisher === undefined ? {} : { publisher: trustListPublisher }),
})
if (config.trustListPublisherOrigin === null) {
  console.warn(
    'TRUST_LIST_PUBLISHER_ORIGIN is not set: Trusted List and LoTE suggestions use local AttestBook references only',
  )
}
// Administrator login is optional: a missing or invalid group leaves it
// unavailable without stopping the public API or provider bearer writes.
const adminLoginConfig = loadAdminLoginConfig()
const adminAuth = new AdminAuth({ database, registry, config: adminLoginConfig })
if (adminLoginConfig.status !== 'configured') {
  console.warn(`administrator browser login is unavailable: ${adminLoginConfig.reason}`)
} else if (registry.getProvider(adminLoginConfig.providerId) === null) {
  console.warn(
    'administrator browser login is unavailable: ADMIN_PROVIDER_ID does not identify an existing provider',
  )
}
const validation = new CredentialValidator({
  source: registry,
  sandbox: schemaSandbox,
  snapshotCache: new RulebookSnapshotCache({
    maxEntries: config.validationCacheMaxEntries,
    maxBytes: config.validationCacheMaxMb * 1024 * 1024,
  }),
  // A canonical hosted URL exists only when the deployment configured its
  // origin; without it every reference keeps the caller-supplied flow.
  ...(config.publicBaseUrl === null
    ? {}
    : { hostedSchemas: { publicBaseUrl: config.publicBaseUrl, store: registry } }),
})
const issuerFixtures = new IssuerFixtureGenerator({
  source: registry,
  sandbox: schemaSandbox,
  // A fixture may ground a canonical hosted reference in the immutable schema
  // store; without a configured origin every reference keeps the caller flow.
  ...(config.publicBaseUrl === null
    ? {}
    : { hostedSchemas: { publicBaseUrl: config.publicBaseUrl, store: registry } }),
})
// UI-006 is deliberately mock-backed: the explorer is seeded from the
// deterministic local mock source and labels every capture `transport: mock`.
const captures = createMockCaptureExplorer({ validation })
if (config.publicBaseUrl === null) {
  console.warn(
    'PUBLIC_BASE_URL is not set: hosted credential schema URLs and their metadata are unavailable',
  )
}
const app = createApp({
  registry,
  validation,
  issuerFixtures,
  captures,
  subscriptions,
  webhookOutbox,
  adminAuth,
  catalogSigning,
  trustListSuggestions,
  publicBaseUrl: config.publicBaseUrl,
  ...(existsSync(UI_DIST_PATH) ? { uiRoot: UI_DIST_PATH } : {}),
})

const server = Bun.serve({
  hostname: config.hostname,
  port: config.port,
  fetch: app.fetch,
})

console.log(`AttestBook listening on http://${server.hostname}:${server.port}`)

function shutdown(signal: 'SIGINT' | 'SIGTERM'): void {
  console.log(`received ${signal}, shutting down`)
  server
    .stop()
    .then(async () => {
      // Let the current dispatch cycle record its outcome before closing the
      // database. Any job still queued (including its next retry) is durable in
      // SQLite and resumes when the next process starts, so shutdown never
      // waits for a full retry schedule.
      await webhookOutbox.stop()
      database.close()
      process.exit(0)
    })
    .catch((error: unknown) => {
      console.error('failed to stop the HTTP server cleanly', error)
      process.exit(1)
    })
}

process.once('SIGINT', () => shutdown('SIGINT'))
process.once('SIGTERM', () => shutdown('SIGTERM'))
