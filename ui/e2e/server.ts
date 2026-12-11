// End-to-end server for the catalog and playground UI tests (issues #36–#38).
//
// It runs the real AttestBook HTTP application with the real registry, the real
// validation engine and the built UI, so the browser tests search, filter and
// validate actual API data rather than a mock. Data is seeded in an in-memory
// SQLite database at startup; the signed credential fixture is real SD-JWT VC
// output from a throwaway test key and is written to a temporary file for the
// browser tests to paste or upload.

import { writeFileSync } from 'node:fs'

import { createApp } from '../../src/app'
import { AdminAuth } from '../../src/auth'
import { createMockCaptureExplorer } from '../../src/capture'
import { openDatabase } from '../../src/db/database'
import { applyMigrations } from '../../src/db/migrations'
import { Registry } from '../../src/registry'
import { provisionProvider } from '../../src/registry/bootstrap'
import { sha256Hex } from '../../src/registry/digest'
import type { AuthenticatedActor, CreateRulebookInput } from '../../src/registry/types'
import { credentialSchemaDocumentUrl, sha256Sri } from '../../src/public-urls'
import { TrustListSuggestionService } from '../../src/suggestions'
import { CredentialValidator } from '../../src/validation'
import { issueTestCredential, seedPublishedRulebook } from '../../src/validation/test-support'

import {
  AUTHORITY_TOKEN_FIXTURE,
  E2E_ADMIN_PASSWORD,
  E2E_ADMIN_USERNAME,
  EDITOR_TOKEN_FIXTURE,
  PID_CREDENTIAL_FIXTURE,
} from './fixtures'

const port = Number(Bun.env.E2E_PORT ?? '4173')
// The same loopback origin the application is configured with, so a seeded
// hosted document has a canonical URL the browser can fetch anonymously.
const publicBaseUrl = `http://127.0.0.1:${port}`
const database = openDatabase(':memory:')
applyMigrations(database)
const registry = new Registry({ database })

const issuer = provisionProvider(database, {
  name: 'Example Issuer',
  publicationAuthority: 'example-issuer',
})
const lab = provisionProvider(database, {
  name: 'Wallet Lab',
  publicationAuthority: 'wallet-lab',
})
const authority = provisionProvider(database, {
  name: 'Digital Identity Authority',
  publicationAuthority: 'digital-identity-authority',
})
// The disposable administrator exists only for the browser tests. It is bound
// to the seeded `Example Issuer` provider so the rulebook editor can exercise
// provider-scoped writes through the session. Its password hash is generated
// for this process and is never a committed secret.
const adminAuth = new AdminAuth({
  database,
  registry,
  config: {
    status: 'configured',
    username: E2E_ADMIN_USERNAME,
    passwordHash: await Bun.password.hash(E2E_ADMIN_PASSWORD, { algorithm: 'argon2id' }),
    providerId: issuer.provider.id,
  },
})

// One disposable hosted JSON Schema document. Its canonical loopback URL is
// written into the PID rulebook next to the pre-existing external reference, so
// the detail and version views are exercised against real stored bytes and a
// real stored-document association.
const hostedSchemaText = JSON.stringify({
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  title: 'PID mDoc schema',
  type: 'object',
  required: ['family_name'],
  properties: {
    family_name: { type: 'string', minLength: 1, maxLength: 40 },
  },
  additionalProperties: false,
})
const hostedSchemaDocument = await registry.registerCredentialSchemaDocument(issuer.actor, {
  kind: 'json_schema_2020_12',
  bytes: new TextEncoder().encode(hostedSchemaText),
  provenance: { source: 'e2e-server' },
})
const hostedSchemaUri = credentialSchemaDocumentUrl(publicBaseUrl, hostedSchemaDocument.id)
const hostedSchemaIntegrity = sha256Sri(hostedSchemaDocument.contentDigest)

/**
 * A pinned, published rulebook for the playground. Its TS11 binding type is
 * valid so a real credential with an issuer-signed `cnf` claim passes the
 * structural dimensions; cryptography, schema validation (no document supplied)
 * and issuer trust stay explicitly not tested.
 */
const playgroundRulebook = seedPublishedRulebook(database, registry, {
  authority: 'playground-authority',
  rulebookName: 'Validator Sandbox Rulebook',
  attestationName: 'Sandbox Credential',
  schemaUri: 'https://example.org/vct/pid',
})

const pidCredential = await issueTestCredential()
writeFileSync(PID_CREDENTIAL_FIXTURE, pidCredential, 'utf8')
writeFileSync(EDITOR_TOKEN_FIXTURE, issuer.token.secret, 'utf8')
writeFileSync(AUTHORITY_TOKEN_FIXTURE, authority.token.secret, 'utf8')

function createPublished(
  actor: AuthenticatedActor,
  input: CreateRulebookInput,
  version: string,
): string {
  const rulebook = registry.createRulebook(actor, input)
  registry.createRulebookVersion(actor, rulebook.id, { version })
  registry.publishRulebookVersion(actor, rulebook.id, version)
  return rulebook.id
}

const pid = registry.createRulebook(issuer.actor, {
  name: 'PID Rulebook',
  description: 'Person identification data rulebook maintained by the example issuer.',
  sourceUrl: 'https://issuer.example.org/rulebooks/pid',
  applicableSpec: 'ts11@1.0.1',
  attestations: [
    {
      name: 'Person Identification Data',
      attestationLoS: 'iso_18045_high',
      bindingType: 'cryptographic',
      supportedFormats: ['dc+sd-jwt', 'mso_mdoc'],
      trustedAuthorities: [
        {
          frameworkType: 'etsi_tl',
          value: 'https://lists.example.org/pid-trusted-list',
          isLOTE: false,
        },
        {
          frameworkType: 'etsi_tl',
          value: 'https://lists.example.org/pid-lote',
          isLOTE: true,
        },
        {
          frameworkType: 'aki',
          value: 'AAECAwQFBgcICQoLDA0ODw',
        },
        {
          frameworkType: 'openid_federation',
          value: 'https://federation.example.org/entities/pid-issuer',
        },
      ],
      schemaReferences: [
        {
          formatIdentifier: 'dc+sd-jwt',
          uri: 'https://issuer.example.org/schemas/pid',
          integrity: 'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=',
        },
      ],
    },
  ],
})
const pidAttestation = registry.listAttestations(pid.id)[0]
if (pidAttestation === undefined) {
  throw new Error('e2e setup did not create the PID attestation type')
}
registry.addSchemaReference(issuer.actor, pid.id, {
  formatIdentifier: 'mso_mdoc',
  uri: hostedSchemaUri,
  integrity: hostedSchemaIntegrity,
  attestationId: pidAttestation.id,
})
registry.createRulebookVersion(issuer.actor, pid.id, { version: '1.0' })
registry.publishRulebookVersion(issuer.actor, pid.id, '1.0')
const pidId = pid.id
registry.createRulebookVersion(issuer.actor, pidId, { version: '1.1' })

createPublished(
  authority.actor,
  {
    name: 'Mobile Driving Licence Rulebook',
    description: 'Driving licence attestation rulebook published by the identity authority.',
    sourceUrl: 'https://dida.example.org/rulebooks/mdl',
    applicableSpec: 'ts11@1.0.1',
    attestations: [
      {
        name: 'Mobile Driving Licence',
        attestationLoS: 'iso_18045_high',
        bindingType: 'cryptographic',
        supportedFormats: ['mso_mdoc'],
      },
    ],
  },
  '2.0',
)

createPublished(
  authority.actor,
  {
    name: 'Health Insurance Card Rulebook',
    description: 'Health insurance attestation rulebook for the national health service.',
    sourceUrl: 'https://dida.example.org/rulebooks/health-insurance',
    applicableSpec: 'ts11@1.0.1',
    attestations: [
      {
        name: 'Health Insurance Card',
        attestationLoS: 'iso_18045_moderate',
        bindingType: 'cryptographic',
        supportedFormats: ['mso_mdoc'],
      },
    ],
  },
  '1.2',
)

registry.createRulebook(lab.actor, {
  name: 'Age Verification Rulebook',
  description: 'Proof-of-age rulebook maintained by Wallet Lab.',
  applicableSpec: 'ts11@1.0.1',
  attestations: [
    {
      name: 'Proof of Age',
      attestationLoS: 'iso_18045_moderate',
      bindingType: 'cryptographic',
      supportedFormats: ['dc+sd-jwt'],
    },
  ],
})

const payment = registry.createRulebook(issuer.actor, {
  name: 'Payment Account Rulebook',
  description: 'Payment account access and account details rulebook.',
  sourceUrl: 'https://issuer.example.org/rulebooks/payment',
  applicableSpec: 'ts11@1.0.1',
  attestations: [
    {
      name: 'Payment Account',
      attestationLoS: 'iso_18045_high',
      bindingType: 'cryptographic',
      supportedFormats: ['dc+sd-jwt'],
      trustedAuthorities: [
        {
          frameworkType: 'etsi_tl',
          value: 'https://lists.example.org/payment-trusted-list',
          isLOTE: false,
        },
        {
          frameworkType: 'etsi_tl',
          value: 'https://lists.example.org/payment-lote',
          isLOTE: true,
        },
        {
          frameworkType: 'aki',
          value: 'AAECAwQFBgcICQoLDA0ODw',
        },
        {
          frameworkType: 'openid_federation',
          value: 'https://federation.example.org/entities/payment-issuer',
        },
      ],
    },
  ],
})
registry.createRulebookVersion(issuer.actor, payment.id, { version: '0.1' })

registry.createRulebook(lab.actor, {
  name: 'Loyalty Card Rulebook',
  description: 'Loyalty programme attestation rulebook used for local testing.',
  applicableSpec: 'ts11@1.0.1',
  attestations: [
    {
      name: 'Loyalty Card',
      attestationLoS: 'iso_18045_low',
      bindingType: 'cryptographic',
      supportedFormats: ['dc+sd-jwt'],
    },
  ],
})

const validation = new CredentialValidator({ source: registry })
// Local-only suggestions from the seeded published snapshots and drafts. The
// browser tests intercept the endpoint when they need a Publisher fixture; the
// service also keeps the endpoint exercised end to end without a Publisher.
const trustListSuggestions = new TrustListSuggestionService({ registry })

/**
 * A mock capture whose inline artifact is the real signed SD-JWT VC. It is
 * opaque (non-JSON), so the explorer shows it only as a fully redacted
 * projection, while the segregated original bytes let the capture correlation
 * run the real structural validation engine against the playground rulebook.
 */
const captureCredentialBytes = new TextEncoder().encode(pidCredential)
const realCredentialCapture = {
  kind: 'attestbook.capture-artifact@1',
  envelopeVersion: 1,
  captureId: 'e2e-issued-credential-capture',
  correlationId: 'credimi-e2e-correlation-48',
  sourceComponent: 'capture-issuer',
  sourceVersion: '0.0.0-mock',
  capturedAt: '2026-11-05T09:48:23Z',
  interactionType: 'issuance',
  protocol: 'openid4vci',
  credentialFormat: 'dc+sd-jwt',
  artifactType: 'issued-credential',
  artifact: {
    mediaType: 'application/vc+sd-jwt',
    encoding: 'utf8',
    content: pidCredential,
    byteLength: captureCredentialBytes.byteLength,
  },
  integrity: { algorithm: 'sha256', digest: sha256Hex(captureCredentialBytes) },
  party: {
    role: 'issuer',
    identifier: 'https://issuer.example.test',
    name: 'Example Issuer (mock)',
  },
  testExecutionRef: 'credimi-e2e-execution-48',
  metadata: { environment: 'mock', synthetic: true },
}

const captures = createMockCaptureExplorer({
  validation,
  additionalIssuerEnvelopes: [realCredentialCapture],
})

// The browser suite registers hosted schemas through the real API. A loopback
// public origin is the same test-only configuration the UAT setup uses, and it
// keeps the canonical URL fetchable from the test browser.
const app = createApp({
  registry,
  validation,
  captures,
  adminAuth,
  trustListSuggestions,
  uiRoot: './dist/ui',
  publicBaseUrl,
})

const server = Bun.serve({
  hostname: '127.0.0.1',
  port,
  fetch: app.fetch,
})

console.log(
  `AttestBook E2E server listening on http://${server.hostname}:${server.port} ` +
    `(playground rulebook ${playgroundRulebook.rulebookId})`,
)
