// Test-only provisioning for the user acceptance tests of issues #88 and #89.
//
// This script is run by the sandbox's `uat:setup` task, never by the production
// server. It creates a disposable SQLite database, provisions the *existing*
// test provider the administrator is bound to and a second, unrelated writer
// provider, generates a fresh Argon2id hash for the fixed test password and
// writes the environment file that `scripts/uat-start.sh` sources. Nothing here
// is a committed secret or a production credential.
//
// `dist/uat/fixtures.json` exposes the same disposable values to a local test
// client: the administrator test credentials and provider id (the session is
// bound to provider A) plus provider B's id and bearer token (used to prove that
// the legacy bearer path still works). The file is git-ignored together with
// the rest of `dist/`.
//
// The UAT client runs outside this sandbox's filesystem, so the writer
// provider's bearer token cannot be read from `fixtures.json`. It is therefore
// a fixed, disposable test value (like the fixed test password above), valid
// only in the throwaway database this script creates. It is never written by
// the production server and no production configuration reads it.

import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { randomBytes, randomUUID } from 'node:crypto'
import { join, resolve } from 'node:path'

import { openDatabase } from '../src/db/database'
import { applyMigrations } from '../src/db/migrations'
import { credentialSchemaDocumentUrl, sha256Sri } from '../src/public-urls'
import { Registry } from '../src/registry/registry'
import { provisionProvider } from '../src/registry/bootstrap'
import { RegistryStore } from '../src/registry/store'
import { hashBearerToken } from '../src/registry/tokens'

const UAT_ADMIN_USERNAME = 'uat-admin'
const UAT_ADMIN_PASSWORD = 'uat-test-password'
const UAT_PROVIDER_NAME = 'UAT Administrator Provider'
const UAT_PUBLICATION_AUTHORITY = 'uat-administrator-provider'
const UAT_WRITER_PROVIDER_NAME = 'UAT Writer Provider'
const UAT_WRITER_PUBLICATION_AUTHORITY = 'uat-writer-provider'

/**
 * Fixed bearer token of the disposable writer provider. It is a test fixture,
 * not a production credential: it exists only in the sandbox database created
 * here, is documented as a UAT test value, and is never emitted by the
 * application. A UAT client uses it to exercise the legacy bearer transport
 * without access to the sandbox filesystem.
 */
const UAT_WRITER_BEARER_TOKEN = 'att_uat_writer_disposable_test_token_only'
const UAT_WRITER_TOKEN_LABEL = 'uat-writer-fixed-test-token'

/**
 * Disposable Trusted List and LoTE references seeded for the suggestion UAT
 * (#165). They are test data only, never fetched by the application: the
 * suggestion feature treats every stored authority as a reference.
 */
const UAT_PUBLIC_LIST_URL = 'https://uat.example.org/lists/eaa-trusted-list.xml'
const UAT_PUBLIC_LOTE_URL = 'https://uat.example.org/lists/eaa-lote.jades'
const UAT_HIDDEN_DRAFT_URL = 'https://uat.example.org/lists/eaa-hidden-draft.jades'

/**
 * Disposable fixtures for the TS11 catalogue read UAT (#170).
 *
 * The trusted-list rulebook above gains a hosted schema reference so it is a
 * complete published `SchemaMeta`. A second published rulebook declares an
 * OpenID Federation authority, so the two published types exercise different
 * authority filters. The unpublished hidden draft also carries a complete
 * attestation type and is therefore a meaningful draft-isolation control.
 */
const UAT_FEDERATION_ENTITY = 'https://federation.uat.example.org/entities/eaa-issuer'
const UAT_CATALOGUE_MDL_SCHEMA_URI = 'https://issuer.uat.example.org/schemas/catalogue-mdl.json'
const UAT_CATALOGUE_HIDDEN_DRAFT_SCHEMA_URI =
  'https://issuer.uat.example.org/schemas/catalogue-hidden-draft.json'

/**
 * Disposable catalogue response-signing identity (#170). The key pair is
 * generated for this sandbox only, written to the ignored `dist/uat/admin.env`
 * with mode 0600 and published by the application's JWKS route. It is never a
 * committed secret and never a production identity.
 */
const UAT_CATALOG_SIGNING_KID = 'uat-catalog-2026-01'

/**
 * Disposable local origin used to build the permanent hosted-schema URL of the
 * seeded document (#98). It is a loopback origin, so the configuration allows
 * plain http for this sandbox only; production deployments configure their
 * public HTTPS origin. No request header can override it.
 */
const UAT_PUBLIC_BASE_URL = 'http://127.0.0.1:3000'

/**
 * Disposable deployment key for publication webhook signing (#119). It is
 * generated per sandbox setup, written only to the ignored `dist/uat/admin.env`
 * with mode 0600 and reused by the supervisor across a restart, so derived
 * per-subscription secrets stay stable. It is never a committed or production
 * credential and is never returned by an API listing or log.
 */
const UAT_WEBHOOK_SIGNING_KEY = randomBytes(32).toString('base64url')

/**
 * Test-only JSON Schema document seeded so the UAT can retrieve a registered
 * schema document through its public URL. It is disposable test data, not a
 * committed secret, and it lives only in the throwaway sandbox database.
 */
const UAT_HOSTED_SCHEMA_TEXT = JSON.stringify({
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  type: 'object',
  required: ['family_name'],
  properties: {
    family_name: { type: 'string', minLength: 1, maxLength: 40 },
  },
  additionalProperties: false,
})

const outputDirectory = resolve(process.cwd(), 'dist', 'uat')
const databasePath = join(outputDirectory, 'attestbook.sqlite')
const environmentPath = join(outputDirectory, 'admin.env')
const fixturesPath = join(outputDirectory, 'fixtures.json')

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`
}

mkdirSync(outputDirectory, { recursive: true })
for (const suffix of ['', '-shm', '-wal']) {
  rmSync(`${databasePath}${suffix}`, { force: true })
}
rmSync(fixturesPath, { force: true })

const database = openDatabase(databasePath)
try {
  applyMigrations(database)
  const administrator = provisionProvider(database, {
    name: UAT_PROVIDER_NAME,
    publicationAuthority: UAT_PUBLICATION_AUTHORITY,
  })
  // A second provider whose bearer token is independent of the administrator
  // session. UAT-3 uses it to prove that explicit bearer writes keep working
  // and are attributed to the token's provider.
  const writer = provisionProvider(database, {
    name: UAT_WRITER_PROVIDER_NAME,
    publicationAuthority: UAT_WRITER_PUBLICATION_AUTHORITY,
    tokenLabel: 'uat-writer',
  })
  // The fixed fixture credential for the writer provider. It is inserted next
  // to the random token provisioning issued, so both are valid in this
  // disposable database.
  new RegistryStore(database).insertToken(
    randomUUID(),
    writer.provider.id,
    hashBearerToken(UAT_WRITER_BEARER_TOKEN),
    UAT_WRITER_TOKEN_LABEL,
    new Date().toISOString(),
  )

  // Seed one immutable hosted schema document through the real registry
  // service, so the public UAT URL serves the same exact bytes, digest and
  // media type that a provider registration (#99) will produce.
  const registry = new Registry({ database })
  const hostedSchema = await registry.registerCredentialSchemaDocument(writer.actor, {
    kind: 'json_schema_2020_12',
    bytes: new TextEncoder().encode(UAT_HOSTED_SCHEMA_TEXT),
    provenance: { source: 'uat-setup' },
  })
  const hostedSchemaUri = credentialSchemaDocumentUrl(UAT_PUBLIC_BASE_URL, hostedSchema.id)

  // Generate the disposable ES256 catalogue signing identity for this sandbox.
  // Only the public components are ever served; the private JWK lives only in
  // the ignored environment file sourced by `scripts/uat-start.sh`.
  const catalogueSigningPair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  )
  const catalogueSigningJwk = await crypto.subtle.exportKey(
    'jwk',
    catalogueSigningPair.privateKey,
  )
  if (
    typeof catalogueSigningJwk.x !== 'string' ||
    typeof catalogueSigningJwk.y !== 'string' ||
    typeof catalogueSigningJwk.d !== 'string'
  ) {
    throw new Error('UAT setup could not export the disposable catalogue signing key')
  }
  const catalogueSigningJwks = JSON.stringify({
    keys: [
      {
        kty: 'EC',
        crv: 'P-256',
        x: catalogueSigningJwk.x,
        y: catalogueSigningJwk.y,
        d: catalogueSigningJwk.d,
        kid: UAT_CATALOG_SIGNING_KID,
        alg: 'ES256',
        use: 'sig',
      },
    ],
  })

  // Seed a published rulebook version whose attestation references the hosted
  // schema, so the issuer-fixture UAT can request a fixture without supplying
  // `schemaDocuments`. The reference carries the sha256 SRI of the stored bytes.
  const hostedRulebook = registry.createRulebook(writer.actor, {
    name: 'UAT Hosted Schema Rulebook',
    description: 'Disposable published rulebook version grounded in a hosted JSON Schema',
    applicableSpec: 'ts11@1.0.1',
    attestations: [
      {
        name: 'PID',
        attestationLoS: 'iso_18045_high',
        bindingType: 'key',
        supportedFormats: ['dc+sd-jwt'],
      },
    ],
  })
  const hostedAttestation = registry
    .listAttestations(hostedRulebook.id)
    .find((candidate) => candidate.name === 'PID')
  if (hostedAttestation === undefined) {
    throw new Error('UAT setup failed to create the hosted-schema attestation type')
  }
  registry.addSchemaReference(writer.actor, hostedRulebook.id, {
    formatIdentifier: 'dc+sd-jwt',
    uri: hostedSchemaUri,
    integrity: sha256Sri(hostedSchema.contentDigest),
    attestationId: hostedAttestation.id,
  })
  const hostedVersion = registry.createRulebookVersion(writer.actor, hostedRulebook.id, {
    version: '1.0',
  })
  registry.publishRulebookVersion(writer.actor, hostedRulebook.id, '1.0')

  // Seed a published snapshot that has the pre-#163 shape: one attestation
  // type and no `trustedAuthorities` member in its frozen bytes. It is owned by
  // the writer provider so a local UAT can open its next version with the fixed
  // writer bearer token and observe the legacy-compatible empty set without a
  // session-cookie/CSRF exchange in every evidence command.
  const preFeatureRulebook = registry.createRulebook(writer.actor, {
    name: 'UAT Pre-Feature Snapshot Rulebook',
    description: 'Disposable published snapshot without trust-authority declarations',
    applicableSpec: 'ts11@1.0.1',
    attestations: [
      {
        name: 'PID',
        attestationLoS: 'iso_18045_high',
        bindingType: 'key',
        supportedFormats: ['dc+sd-jwt'],
      },
    ],
  })
  const preFeatureAttestation = registry
    .listAttestations(preFeatureRulebook.id)
    .find((candidate) => candidate.name === 'PID')
  if (preFeatureAttestation === undefined) {
    throw new Error('UAT setup failed to create the pre-feature attestation type')
  }
  registry.addSchemaReference(writer.actor, preFeatureRulebook.id, {
    formatIdentifier: 'dc+sd-jwt',
    uri: 'https://issuer.example.org/schemas/uat-pre-feature',
    attestationId: preFeatureAttestation.id,
  })
  const preFeatureVersion = registry.createRulebookVersion(writer.actor, preFeatureRulebook.id, {
    version: '1.0',
  })
  registry.publishRulebookVersion(writer.actor, preFeatureRulebook.id, '1.0')

  // Seed the local side of the Trusted List and LoTE suggestion UAT (#165): a
  // public published rulebook with both list kinds, owned by the administrator
  // provider, and an unpublished draft owned by the independent writer provider.
  // A session signed in as the administrator must never see the writer's draft.
  const suggestionRulebook = registry.createRulebook(administrator.actor, {
    name: 'UAT EAA Trust Rulebook',
    description: 'Disposable published rulebook with Trusted List and LoTE references',
    applicableSpec: 'ts11@1.0.1',
    attestations: [
      {
        name: 'EAA',
        attestationLoS: 'iso_18045_high',
        bindingType: 'key',
        supportedFormats: ['dc+sd-jwt'],
        trustedAuthorities: [
          { frameworkType: 'etsi_tl', value: UAT_PUBLIC_LIST_URL, isLOTE: false },
          { frameworkType: 'etsi_tl', value: UAT_PUBLIC_LOTE_URL, isLOTE: true },
        ],
      },
    ],
  })
  const suggestionAttestation = registry
    .listAttestations(suggestionRulebook.id)
    .find((candidate) => candidate.name === 'EAA')
  if (suggestionAttestation === undefined) {
    throw new Error('UAT setup failed to create the trust-list suggestion attestation type')
  }
  // A complete TS11 SchemaMeta needs at least one schema URI; the catalogue
  // read UAT (#170) serves this rulebook through the signed list/detail reads.
  registry.addSchemaReference(administrator.actor, suggestionRulebook.id, {
    formatIdentifier: 'dc+sd-jwt',
    uri: hostedSchemaUri,
    integrity: sha256Sri(hostedSchema.contentDigest),
    attestationId: suggestionAttestation.id,
  })
  const suggestionVersion = registry.createRulebookVersion(
    administrator.actor,
    suggestionRulebook.id,
    { version: '1.0' },
  )
  registry.publishRulebookVersion(administrator.actor, suggestionRulebook.id, '1.0')

  const hiddenDraftRulebook = registry.createRulebook(writer.actor, {
    name: 'UAT EAA Hidden Draft',
    description: 'Disposable unpublished draft that another provider must not see',
    applicableSpec: 'ts11@1.0.1',
    attestations: [
      {
        name: 'Hidden EAA Draft',
        attestationLoS: 'iso_18045_high',
        bindingType: 'key',
        supportedFormats: ['dc+sd-jwt'],
        trustedAuthorities: [
          { frameworkType: 'etsi_tl', value: UAT_HIDDEN_DRAFT_URL, isLOTE: true },
        ],
      },
    ],
  })
  const hiddenDraftAttestation = registry
    .listAttestations(hiddenDraftRulebook.id)
    .find((candidate) => candidate.name === 'Hidden EAA Draft')
  if (hiddenDraftAttestation === undefined) {
    throw new Error('UAT setup failed to create the hidden draft attestation type')
  }
  // The draft is a complete SchemaMeta candidate, so its absence from the
  // signed list/detail reads proves the publication filter, not a missing URI.
  registry.addSchemaReference(writer.actor, hiddenDraftRulebook.id, {
    formatIdentifier: 'dc+sd-jwt',
    uri: UAT_CATALOGUE_HIDDEN_DRAFT_SCHEMA_URI,
    attestationId: hiddenDraftAttestation.id,
  })

  // A second published attestation type with a different authority framework,
  // so the catalogue UAT can filter by authority and compare two records.
  const catalogueFederationRulebook = registry.createRulebook(writer.actor, {
    name: 'UAT Catalogue Federation Rulebook',
    description: 'Disposable published rulebook with an OpenID Federation trust authority',
    sourceUrl: 'https://issuer.uat.example.org/rulebooks/catalogue-federation',
    applicableSpec: 'ts11@1.0.1',
    attestations: [
      {
        name: 'Mobile Driving Licence',
        attestationLoS: 'iso_18045_moderate',
        bindingType: 'biometric',
        supportedFormats: ['mso_mdoc'],
        trustedAuthorities: [
          { frameworkType: 'openid_federation', value: UAT_FEDERATION_ENTITY },
        ],
        schemaReferences: [
          { formatIdentifier: 'mso_mdoc', uri: UAT_CATALOGUE_MDL_SCHEMA_URI },
        ],
      },
    ],
  })
  const catalogueFederationAttestation = registry
    .listAttestations(catalogueFederationRulebook.id)
    .find((candidate) => candidate.name === 'Mobile Driving Licence')
  if (catalogueFederationAttestation === undefined) {
    throw new Error('UAT setup failed to create the catalogue federation attestation type')
  }
  const catalogueFederationVersion = registry.createRulebookVersion(
    writer.actor,
    catalogueFederationRulebook.id,
    { version: '1.0' },
  )
  registry.publishRulebookVersion(writer.actor, catalogueFederationRulebook.id, '1.0')

  const passwordHash = await Bun.password.hash(UAT_ADMIN_PASSWORD, { algorithm: 'argon2id' })
  const environment: readonly (readonly [string, string])[] = [
    ['DATABASE_PATH', databasePath],
    ['HOST', '127.0.0.1'],
    ['PORT', '3000'],
    ['PUBLIC_BASE_URL', UAT_PUBLIC_BASE_URL],
    ['ADMIN_USERNAME', UAT_ADMIN_USERNAME],
    ['ADMIN_PASSWORD_HASH', passwordHash],
    ['ADMIN_PROVIDER_ID', administrator.provider.id],
    ['SUBSCRIPTION_WEBHOOK_SIGNING_KEY', UAT_WEBHOOK_SIGNING_KEY],
    ['CATALOG_SIGNING_JWKS', catalogueSigningJwks],
  ]

  writeFileSync(
    environmentPath,
    `${environment.map(([name, value]) => `${name}=${shellQuote(value)}`).join('\n')}\n`,
    { mode: 0o600 },
  )
  writeFileSync(
    fixturesPath,
    `${JSON.stringify(
      {
        administrator: {
          username: UAT_ADMIN_USERNAME,
          password: UAT_ADMIN_PASSWORD,
          providerId: administrator.provider.id,
        },
        writer: {
          providerId: writer.provider.id,
          bearerToken: UAT_WRITER_BEARER_TOKEN,
        },
        hostedSchema: {
          id: hostedSchema.id,
          kind: hostedSchema.kind,
          mediaType: hostedSchema.mediaType,
          contentDigest: hostedSchema.contentDigest,
          url: hostedSchemaUri,
          metadataUrl: `${UAT_PUBLIC_BASE_URL}/api/v1/schema-documents/${hostedSchema.id}`,
        },
        hostedFixtureRulebook: {
          rulebookId: hostedRulebook.id,
          rulebookName: hostedRulebook.name,
          version: hostedVersion.version,
          attestationType: hostedAttestation.name,
          format: 'dc+sd-jwt',
        },
        preFeatureSnapshotRulebook: {
          rulebookId: preFeatureRulebook.id,
          rulebookName: preFeatureRulebook.name,
          version: preFeatureVersion.version,
          attestationType: preFeatureAttestation.name,
          format: 'dc+sd-jwt',
        },
        trustListSuggestions: {
          publishedRulebook: {
            rulebookId: suggestionRulebook.id,
            rulebookName: suggestionRulebook.name,
            version: suggestionVersion.version,
            attestationType: 'EAA',
            trustedListUrl: UAT_PUBLIC_LIST_URL,
            loteUrl: UAT_PUBLIC_LOTE_URL,
          },
          hiddenDraft: {
            rulebookId: hiddenDraftRulebook.id,
            providerId: writer.provider.id,
            loteUrl: UAT_HIDDEN_DRAFT_URL,
          },
        },
        catalogSchemas: {
          jwksUrl: `${UAT_PUBLIC_BASE_URL}/api/v1/.well-known/jwks.json`,
          issuer: UAT_PUBLIC_BASE_URL,
          signingKeyId: UAT_CATALOG_SIGNING_KID,
          published: {
            etsiTl: {
              rulebookId: suggestionRulebook.id,
              rulebookName: suggestionRulebook.name,
              version: suggestionVersion.version,
              attestationType: 'EAA',
              schemaId: suggestionAttestation.id,
              trustedAuthoritiesFrameworkType: 'etsi_tl',
              trustedAuthoritiesValue: UAT_PUBLIC_LIST_URL,
              schemaUri: hostedSchemaUri,
              schemaIntegrity: sha256Sri(hostedSchema.contentDigest),
              supportedFormats: ['dc+sd-jwt'],
            },
            openidFederation: {
              rulebookId: catalogueFederationRulebook.id,
              rulebookName: catalogueFederationRulebook.name,
              version: catalogueFederationVersion.version,
              attestationType: 'Mobile Driving Licence',
              schemaId: catalogueFederationAttestation.id,
              trustedAuthoritiesFrameworkType: 'openid_federation',
              trustedAuthoritiesValue: UAT_FEDERATION_ENTITY,
              schemaUri: UAT_CATALOGUE_MDL_SCHEMA_URI,
              supportedFormats: ['mso_mdoc'],
            },
          },
          hiddenDraft: {
            rulebookId: hiddenDraftRulebook.id,
            providerId: writer.provider.id,
            attestationType: 'Hidden EAA Draft',
            schemaId: hiddenDraftAttestation.id,
            schemaUri: UAT_CATALOGUE_HIDDEN_DRAFT_SCHEMA_URI,
          },
        },
      },
      null,
      2,
    )}\n`,
    { mode: 0o600 },
  )

  console.log(
    `UAT fixtures provisioned: administrator provider ${administrator.provider.id}, writer provider ${writer.provider.id}, hosted schema document ${hostedSchema.id}, hosted fixture rulebook ${hostedRulebook.id} (test credentials only; writer token is the fixed UAT fixture value)`,
  )
} finally {
  database.close()
}
