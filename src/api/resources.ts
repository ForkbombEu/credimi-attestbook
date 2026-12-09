// Public projections of registry, import and validation results (issue #34).
//
// The service modules expose internal fields that must never leave the HTTP
// boundary: rulebook provenance, rulebook/attestation/schema-reference metadata
// and the import identity (`importKey`) are registry-internal product data (see
// docs/registry.md §4). Every response is built through these projections and
// parsed with the shared Zod schema, so an accidental extra field is stripped
// and a missing or mistyped field becomes a server error instead of a silent
// contract drift.

import type {
  ImportPreview,
  ImportResult,
  ImportEntryPreview,
  ImportDiagnostic,
  ImportedSchemaReference,
} from '../import'
import type {
  CaptureCorrelationResult,
  CaptureExplorerDetail,
  CaptureExplorerPage,
  CaptureExplorerSummary,
} from '../capture'
import type { HeadlessWalletComparisonReport } from '../comparison'
import type { ConformanceResult } from '../conformance'
import type { IssuerDiscoveryResult } from '../discovery'
import type { IssuerFixtureResult } from '../fixtures'
import { isJsonObject, isJsonValue } from '../fixtures/sandbox'
import type { PublicationReadiness, VersionContentDiff } from '../lifecycle'
import type { PublicationExportManifest } from '../publication'
import type {
  AttestationType,
  CredentialSchemaDocument,
  DraftContent,
  Provider,
  PublicationEvent,
  Rulebook,
  RulebookVersion,
  SchemaReference,
  TrustAuthority,
} from '../registry/types'
import type { RulebookVersionDocument } from '../registry/versioning'
import { credentialSchemaDocumentUrl, sha256Sri } from '../public-urls'
import type { CredentialValidationResult } from '../validation'
import type {
  RegisteredSubscription,
  Subscription,
  WebhookDeliveryStatusPage,
} from '../subscriptions'
import type { VerifierConstraintsResult } from '../verifier'

import {
  attestationDetailSchema,
  captureCorrelationResultSchema,
  credentialSchemaDocumentSchema,
  captureExplorerDetailSchema,
  captureExplorerPageSchema,
  captureExplorerSummarySchema,
  conformanceResultSchema,
  credentialValidationResultSchema,
  draftRulebookSchema,
  headlessWalletComparisonSchema,
  hostedSchemaReferenceSchema,
  importPreviewSchema,
  importResultSchema,
  issuerDiscoveryResultSchema,
  issuerFixtureSchema,
  providerSchema,
  publicationEventSchema,
  publicationExportManifestSchema,
  publicationReadinessSchema,
  rulebookSchema,
  rulebookVersionDocumentSchema,
  rulebookVersionSchema,
  rulebookVersionSchemaReferencesSchema,
  registeredSubscriptionSchema,
  schemaReferenceSchema,
  subscriptionDeliveryPageSchema,
  subscriptionSchema,
  verifierConstraintsResultSchema,
  versionDiffSchema,
  type HostedSchemaReferenceResource,
  type IssuerFixtureResource,
  type VerifierConstraintsResource,
} from './schemas'

/** Resolves a reference URI to its stored-document projection, when one exists. */
export type HostedSchemaLookup = (uri: string) => HostedSchemaReferenceResource | null

/** No stored-document association is available to this projection. */
export function noHostedSchemas(): HostedSchemaLookup {
  return () => null
}

/**
 * Public projection of one stored credential schema document (#98). The
 * canonical URL is composed from the trusted deployment origin, so request
 * headers cannot influence a permanent hosted-schema URI.
 */
export function toCredentialSchemaDocumentResource(
  document: CredentialSchemaDocument,
  publicBaseUrl: string,
) {
  return credentialSchemaDocumentSchema.parse({
    id: document.id,
    kind: document.kind,
    mediaType: document.mediaType,
    contentDigest: document.contentDigest,
    integrity: sha256Sri(document.contentDigest),
    url: credentialSchemaDocumentUrl(publicBaseUrl, document.id),
    createdAt: document.createdAt,
  })
}

/**
 * Public provenance of one stored schema document attached to a reference
 * (#103). It carries only fields the public document route already exposes, so
 * the owner, provenance and tokens stay internal.
 */
export function toHostedSchemaResource(
  document: CredentialSchemaDocument,
  publicBaseUrl: string,
): HostedSchemaReferenceResource {
  return hostedSchemaReferenceSchema.parse(
    toCredentialSchemaDocumentResource(document, publicBaseUrl),
  )
}

/** Public catalogue projection of a provider; authority and metadata stay internal. */
export function toProviderResource(provider: Provider) {
  return providerSchema.parse({
    id: provider.id,
    name: provider.name,
    createdAt: provider.createdAt,
  })
}

/**
 * Public projection of one anonymous subscription. Neither the management
 * token nor its hash is part of a readable resource; the callback URL is only
 * returned through the subscription's own management token.
 */
export function toSubscriptionResource(subscription: Subscription) {
  return subscriptionSchema.parse({
    id: subscription.id,
    rulebookId: subscription.rulebookId,
    callbackUrl: subscription.callbackUrl,
    state: subscription.state,
    createdAt: subscription.createdAt,
    updatedAt: subscription.updatedAt,
  })
}

/**
 * Registration projection: the plaintext management token, and the derived
 * webhook verification secret when delivery is configured, are returned once.
 */
export function toRegisteredSubscriptionResource(subscription: RegisteredSubscription) {
  return registeredSubscriptionSchema.parse({
    ...toSubscriptionResource(subscription),
    managementToken: subscription.managementToken,
    ...(subscription.webhookSecret === undefined
      ? {}
      : { webhookSecret: subscription.webhookSecret }),
  })
}

/**
 * Sanitized delivery-status page of one authenticated subscription. The store
 * selects only the event id, status, attempts, timestamps and terminal reason,
 * so no callback URL, token, response body or address can reach the projection.
 */
export function toSubscriptionDeliveryPageResource(
  page: WebhookDeliveryStatusPage,
  limit: number,
  offset: number,
) {
  return subscriptionDeliveryPageSchema.parse({
    data: page.entries.map((entry) => ({
      eventId: entry.eventId,
      status: entry.status,
      attempts: entry.attempts,
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt,
      nextAttemptAt: entry.nextAttemptAt,
      lastAttemptAt: entry.lastAttemptAt,
      lastErrorCategory: entry.lastErrorCategory,
      terminalReason: entry.terminalReason,
      deliveredAt: entry.deliveredAt,
      failedAt: entry.failedAt,
    })),
    pagination: { limit, offset, total: page.total },
  })
}

export function toRulebookResource(rulebook: Rulebook) {
  return rulebookSchema.parse({
    id: rulebook.id,
    providerId: rulebook.providerId,
    name: rulebook.name,
    description: rulebook.description,
    sourceUrl: rulebook.sourceUrl,
    applicableSpec: rulebook.applicableSpec,
    publicationStatus: rulebook.publicationStatus,
    createdAt: rulebook.createdAt,
    updatedAt: rulebook.updatedAt,
  })
}

export function toSchemaReferenceResource(
  reference: SchemaReference,
  hostedFor: HostedSchemaLookup = noHostedSchemas(),
) {
  return schemaReferenceSchema.parse({
    id: reference.id,
    rulebookId: reference.rulebookId,
    attestationId: reference.attestationId,
    formatIdentifier: reference.formatIdentifier,
    uri: reference.uri,
    integrity: reference.integrity,
    hostedSchema: hostedFor(reference.uri),
    createdAt: reference.createdAt,
  })
}

/** Public projection of one trust-authority declaration (#163). */
export function toTrustAuthorityResource(authority: TrustAuthority) {
  return authority.frameworkType === 'etsi_tl'
    ? { frameworkType: 'etsi_tl' as const, value: authority.value, isLOTE: authority.isLOTE }
    : { frameworkType: authority.frameworkType, value: authority.value }
}

export function toAttestationResource(
  attestation: AttestationType,
  schemaReferences: readonly SchemaReference[],
  hostedFor: HostedSchemaLookup = noHostedSchemas(),
) {
  return attestationDetailSchema.parse({
    id: attestation.id,
    rulebookId: attestation.rulebookId,
    name: attestation.name,
    attestationLoS: attestation.attestationLoS,
    bindingType: attestation.bindingType,
    supportedFormats: [...attestation.supportedFormats],
    trustedAuthorities: attestation.trustedAuthorities.map(toTrustAuthorityResource),
    createdAt: attestation.createdAt,
    schemaReferences: schemaReferences.map((reference) =>
      toSchemaReferenceResource(reference, hostedFor),
    ),
  })
}

/** Public editable projection of one draft working copy (#40). */
export function toDraftRulebookResource(
  content: DraftContent,
  hostedFor: HostedSchemaLookup = noHostedSchemas(),
) {
  const { rulebook, attestations, schemaReferences } = content
  const referencesByAttestation = new Map<string, SchemaReference[]>()
  const rulebookLevel: SchemaReference[] = []
  for (const reference of schemaReferences) {
    if (reference.attestationId === null) {
      rulebookLevel.push(reference)
      continue
    }
    const existing = referencesByAttestation.get(reference.attestationId)
    if (existing === undefined) {
      referencesByAttestation.set(reference.attestationId, [reference])
    } else {
      existing.push(reference)
    }
  }
  return draftRulebookSchema.parse({
    id: rulebook.id,
    providerId: rulebook.providerId,
    name: rulebook.name,
    description: rulebook.description,
    sourceUrl: rulebook.sourceUrl,
    applicableSpec: rulebook.applicableSpec,
    publicationStatus: rulebook.publicationStatus,
    attestations: attestations.map((attestation) => ({
      name: attestation.name,
      attestationLoS: attestation.attestationLoS,
      bindingType: attestation.bindingType,
      supportedFormats: [...attestation.supportedFormats],
      trustedAuthorities: attestation.trustedAuthorities.map((authority) =>
        authority.frameworkType === 'etsi_tl'
          ? { frameworkType: 'etsi_tl', value: authority.value, isLOTE: authority.isLOTE }
          : { frameworkType: authority.frameworkType, value: authority.value },
      ),
      schemaReferences: (referencesByAttestation.get(attestation.id) ?? []).map((reference) =>
        toDraftSchemaReferenceResource(reference, hostedFor),
      ),
    })),
    schemaReferences: rulebookLevel.map((reference) =>
      toDraftSchemaReferenceResource(reference, hostedFor),
    ),
    createdAt: rulebook.createdAt,
    updatedAt: rulebook.updatedAt,
  })
}

function toDraftSchemaReferenceResource(reference: SchemaReference, hostedFor: HostedSchemaLookup) {
  return {
    formatIdentifier: reference.formatIdentifier,
    uri: reference.uri,
    integrity: reference.integrity,
    hostedSchema: hostedFor(reference.uri),
  }
}

function toVersionSchemaReferenceResource(
  reference: RulebookVersionDocument['schemaReferences'][number],
  hostedFor: HostedSchemaLookup,
) {
  return {
    formatIdentifier: reference.formatIdentifier,
    uri: reference.uri,
    integrity: reference.integrity,
    hostedSchema: hostedFor(reference.uri),
  }
}

/**
 * Public inspection projection of one exact frozen snapshot (#103/#164). The
 * snapshot's persisted members are copied unchanged; only the derived
 * hosted-document association is added for display. Trust-authority
 * declarations are frozen bytes, so an attestation without the member is
 * projected as an empty collection rather than as a missing field.
 */
export function toRulebookVersionSchemaReferencesResource(
  version: RulebookVersion,
  document: RulebookVersionDocument,
  hostedFor: HostedSchemaLookup = noHostedSchemas(),
) {
  return rulebookVersionSchemaReferencesSchema.parse({
    version: version.version,
    contentDigest: version.contentDigest,
    status: version.status,
    publishedAt: version.publishedAt,
    attestations: document.attestations.map((attestation) => ({
      name: attestation.name,
      trustedAuthorities: (attestation.trustedAuthorities ?? []).map(toTrustAuthorityResource),
      schemaReferences: attestation.schemaReferences.map((reference) =>
        toVersionSchemaReferenceResource(reference, hostedFor),
      ),
    })),
    schemaReferences: document.schemaReferences.map((reference) =>
      toVersionSchemaReferenceResource(reference, hostedFor),
    ),
  })
}

export function toRulebookVersionResource(version: RulebookVersion) {
  return rulebookVersionSchema.parse({
    id: version.id,
    rulebookId: version.rulebookId,
    version: version.version,
    status: version.status,
    contentDigest: version.contentDigest,
    specVersion: version.specVersion,
    createdAt: version.createdAt,
    publishedAt: version.publishedAt,
  })
}

/**
 * Public projection of one durable publication event (#116). It intentionally
 * carries only feed identity and immutable-version provenance: no provider,
 * working-copy content or audit metadata.
 */
export function toPublicationEventResource(event: PublicationEvent) {
  return publicationEventSchema.parse({
    id: event.id,
    format: event.format,
    type: event.type,
    rulebookId: event.rulebookId,
    version: event.version,
    contentDigest: event.contentDigest,
    publishedAt: event.publishedAt,
  })
}

/** Public projection of a deterministic comparison of two versions (#41). */
export function toVersionDiffResource(
  from: RulebookVersion,
  to: RulebookVersion,
  diff: VersionContentDiff,
) {
  return versionDiffSchema.parse({
    from: toRulebookVersionResource(from),
    to: toRulebookVersionResource(to),
    identical: diff.identical,
    changes: diff.changes.map((change) => ({
      path: change.path,
      kind: change.kind,
      ...(change.before === undefined ? {} : { before: change.before }),
      ...(change.after === undefined ? {} : { after: change.after }),
    })),
    summary: { ...diff.summary },
  })
}

/** Public projection of a publication-readiness assessment (#41). */
export function toPublicationReadinessResource(
  version: RulebookVersion,
  readiness: PublicationReadiness,
) {
  return publicationReadinessSchema.parse({
    version: toRulebookVersionResource(version),
    ready: readiness.ready,
    checks: readiness.checks.map((check) => ({
      id: check.id,
      status: check.status,
      message: check.message,
    })),
    limitations: [...readiness.limitations],
  })
}

/** Public projection of a publication export manifest (#42). */
export function toPublicationExportManifestResource(manifest: PublicationExportManifest) {
  return publicationExportManifestSchema.parse({
    format: manifest.format,
    rulebookId: manifest.rulebookId,
    providerId: manifest.providerId,
    version: manifest.version,
    status: manifest.status,
    name: manifest.name,
    sourceUrl: manifest.sourceUrl,
    specVersion: manifest.specVersion,
    mediaType: manifest.mediaType,
    contentDigest: manifest.contentDigest,
    byteLength: manifest.byteLength,
    createdAt: manifest.createdAt,
    publishedAt: manifest.publishedAt,
    provenance: { ...manifest.provenance },
    integrity: {
      algorithm: manifest.integrity.algorithm,
      verified: manifest.integrity.verified,
    },
    signature: {
      status: manifest.signature.status,
      reason: manifest.signature.reason,
    },
    limitations: [...manifest.limitations],
  })
}

/**
 * Validates that stored snapshot bytes still match the documented version
 * document shape. The bytes themselves are returned unchanged: re-serializing
 * them would invalidate the content digest.
 */
export function assertVersionDocument(bytes: Uint8Array): void {
  const text = new TextDecoder().decode(bytes)
  rulebookVersionDocumentSchema.parse(JSON.parse(text))
}

function toImportDiagnosticResource(diagnostic: ImportDiagnostic) {
  return {
    kind: diagnostic.kind,
    code: diagnostic.code,
    message: diagnostic.message,
    ...(diagnostic.path === undefined ? {} : { path: diagnostic.path }),
  }
}

function toImportedSchemaReferenceResource(reference: ImportedSchemaReference) {
  return {
    formatIdentifier: reference.formatIdentifier,
    uri: reference.uri,
    ...(reference.integrity === undefined ? {} : { integrity: reference.integrity }),
    ...(reference.metadata === undefined ? {} : { metadata: reference.metadata }),
  }
}

function toImportEntryPreviewResource(entry: ImportEntryPreview) {
  return {
    index: entry.index,
    structuralStatus: entry.structuralStatus,
    compatible: entry.compatible,
    profile: entry.profile,
    conformance: entry.conformance,
    sourceConformance:
      entry.sourceConformance === null
        ? null
        : {
            level: entry.sourceConformance.level,
            ...(entry.sourceConformance.missing === undefined
              ? {}
              : { missing: [...entry.sourceConformance.missing] }),
          },
    diagnostics: entry.diagnostics.map(toImportDiagnosticResource),
    schemaReferences: entry.schemaReferences.map(toImportedSchemaReferenceResource),
    name: entry.name,
    description: entry.description,
    id: entry.id,
    version: entry.version,
  }
}

/**
 * Returns the preview without the importer-internal canonical document. The
 * canonical document is derived data used only to commit an import; echoing it
 * would duplicate the whole source in every preview response.
 */
export function toImportPreviewResource(preview: ImportPreview) {
  return importPreviewSchema.parse({
    source: {
      adapter: preview.source.adapter,
      url: preview.source.url,
      requestedUrl: preview.source.requestedUrl,
      name: preview.source.name,
      retrievedAt: preview.source.retrievedAt,
      contentType: preview.source.contentType,
      status: preview.source.status,
      byteLength: preview.source.byteLength,
      contentDigest: preview.source.contentDigest,
      redirects: [...preview.source.redirects],
      envelope: {
        kind: preview.source.envelope.kind,
        member: preview.source.envelope.member,
        metadata: { ...preview.source.envelope.metadata },
      },
    },
    entries: preview.entries.map(toImportEntryPreviewResource),
    compatibility: {
      ...preview.compatibility,
      limitations: [...preview.compatibility.limitations],
    },
    diagnostics: preview.diagnostics.map(toImportDiagnosticResource),
  })
}

/** Projects an import result; imported rulebooks lose their internal fields. */
export function toImportResultResource(result: ImportResult) {
  return importResultSchema.parse({
    preview: toImportPreviewResource(result.preview),
    entries: result.entries.map((entry) => ({
      index: entry.index,
      disposition: entry.disposition,
      rulebookId: entry.rulebookId,
      entryKey: entry.entryKey,
      name: entry.name,
      sourceId: entry.sourceId,
      sourceVersion: entry.sourceVersion,
      contentFingerprint: entry.contentFingerprint,
      conflict:
        entry.conflict === null
          ? null
          : {
              code: entry.conflict.code,
              message: entry.conflict.message,
              rulebookId: entry.conflict.rulebookId,
              publishedVersions: [...entry.conflict.publishedVersions],
              locallyModified: entry.conflict.locallyModified,
              existingContentFingerprint: entry.conflict.existingContentFingerprint,
              incomingContentFingerprint: entry.conflict.incomingContentFingerprint,
              existingSourceVersion: entry.conflict.existingSourceVersion,
              incomingSourceVersion: entry.conflict.incomingSourceVersion,
            },
    })),
    rulebooks: result.rulebooks.map(toRulebookResource),
    conflicts: result.conflicts.map((conflict) => ({
      code: conflict.code,
      message: conflict.message,
      rulebookId: conflict.rulebookId,
      publishedVersions: [...conflict.publishedVersions],
      locallyModified: conflict.locallyModified,
      existingContentFingerprint: conflict.existingContentFingerprint,
      incomingContentFingerprint: conflict.incomingContentFingerprint,
      existingSourceVersion: conflict.existingSourceVersion,
      incomingSourceVersion: conflict.incomingSourceVersion,
    })),
    diagnostics: result.diagnostics.map(toImportDiagnosticResource),
  })
}

/**
 * Validates the validation engine's result against the published response
 * schema, so the engine and the OpenAPI contract cannot drift silently.
 */
export function toCredentialValidationResource(result: CredentialValidationResult) {
  return credentialValidationResultSchema.parse(result)
}

/**
 * Projects a reproducible conformance result and validates it against the
 * published response schema, so a drift between the builder and the OpenAPI
 * contract becomes a server error instead of a silently different shape.
 */
export function toConformanceResultResource(result: ConformanceResult) {
  return conformanceResultSchema.parse(result)
}

/**
 * Projections of the mock-backed capture explorer (#48). The explorer already
 * returns metadata-only read models: an inline artifact is represented only by
 * its redacted default-policy projection, never by the segregated raw bytes.
 * Parsing with the shared schemas turns a projection drift into a server error.
 */
export function toCaptureExplorerSummaryResource(summary: CaptureExplorerSummary) {
  return captureExplorerSummarySchema.parse(summary)
}

export function toCaptureExplorerDetailResource(detail: CaptureExplorerDetail) {
  return captureExplorerDetailSchema.parse(detail)
}

export function toCaptureExplorerPageResource(page: CaptureExplorerPage) {
  return captureExplorerPageSchema.parse({
    data: page.captures.map((capture) => toCaptureExplorerSummaryResource(capture)),
    pagination: { limit: page.limit, offset: page.offset, total: page.total },
  })
}

export function toCaptureCorrelationResource(result: CaptureCorrelationResult) {
  return captureCorrelationResultSchema.parse({
    captureId: result.captureId,
    correlationId: result.correlationId,
    testExecutionRef: result.testExecutionRef,
    rulebook: result.rulebook,
    validation: result.validation,
  })
}

/**
 * Projects the headless-wallet comparison report and validates it against the
 * published response schema, so a drift between the builder and the OpenAPI
 * contract becomes a server error instead of a silently different shape.
 */
export function toHeadlessWalletComparisonResource(report: HeadlessWalletComparisonReport) {
  return headlessWalletComparisonSchema.parse(report)
}

/**
 * Projects a discovery result. The result already contains only bounded,
 * public fields (no raw metadata bytes and no internal registry rows); this
 * projection copies them explicitly so a future internal field cannot leak.
 */
export function toIssuerDiscoveryResource(result: IssuerDiscoveryResult) {
  return issuerDiscoveryResultSchema.parse({
    source: {
      issuerIdentifier: result.source.issuerIdentifier,
      metadataUrl: result.source.metadataUrl,
      requestedUrl: result.source.requestedUrl,
      finalUrl: result.source.finalUrl,
      retrievedAt: result.source.retrievedAt,
      contentType: result.source.contentType,
      status: result.source.status,
      byteLength: result.source.byteLength,
      contentDigest: result.source.contentDigest,
      redirects: [...result.source.redirects],
      metadataShape: result.source.metadataShape,
    },
    issuer: {
      credentialIssuer: result.issuer.credentialIssuer,
      credentialEndpoint: result.issuer.credentialEndpoint,
      authorizationServers: [...result.issuer.authorizationServers],
    },
    configurations: result.configurations.map((configuration) => ({
      configurationId: configuration.configurationId,
      format: configuration.format,
      displayName: configuration.displayName,
      typeIdentifiers: configuration.typeIdentifiers.map((identifier) => ({
        kind: identifier.kind,
        value: identifier.value,
      })),
      schemaReferences: configuration.schemaReferences.map((reference) => ({
        formatIdentifier: reference.formatIdentifier,
        uri: reference.uri,
        source: reference.source,
      })),
      mapping: {
        status: configuration.mapping.status,
        candidates: configuration.mapping.candidates.map((candidate) => ({
          rulebookId: candidate.rulebookId,
          rulebookName: candidate.rulebookName,
          version: candidate.version,
          contentDigest: candidate.contentDigest,
          specVersion: candidate.specVersion,
        })),
        reason: configuration.mapping.reason,
      },
    })),
    summary: { ...result.summary },
    diagnostics: result.diagnostics.map((entry) => ({
      code: entry.code,
      message: entry.message,
      ...(entry.path === undefined ? {} : { path: entry.path }),
    })),
    limitations: [...result.limitations],
  })
}

/**
 * Projects a fixture result. The generator already returns only public fields
 * (no schema-document body, provider metadata or token); parsing with the
 * shared schema turns contract drift into a server error.
 */
export function toIssuerFixtureResource(result: IssuerFixtureResult): IssuerFixtureResource {
  // `z.record` rebuilds objects with ordinary assignment, which silently drops a
  // claim named `__proto__`. Parse the contract for every other field, then put
  // the verified JSON objects back unchanged so a claim is never lost.
  if (!isJsonObject(result.payload)) {
    throw new Error('the generated fixture payload is not a JSON object')
  }
  for (const negativeCase of result.negativeCases) {
    if (!isJsonObject(negativeCase.payload)) {
      throw new Error('a generated negative fixture payload is not a JSON object')
    }
  }
  for (const override of result.overrides) {
    if (!isJsonValue(override.value)) {
      throw new Error('an applied override value is not a JSON value')
    }
  }
  const parsed = issuerFixtureSchema.parse(result)
  return {
    ...parsed,
    payload: result.payload,
    overrides: result.overrides.map((override) => ({
      path: override.path,
      value: override.value,
      applied: true,
    })),
    negativeCases: result.negativeCases.map((negativeCase) => ({
      ...negativeCase,
      payload: negativeCase.payload,
    })),
  } as unknown as IssuerFixtureResource
}

/**
 * Projects a verifier-constraint result. The resolver already returns only
 * public fields; parsing with the shared schema turns contract drift into a
 * server error instead of a silently changed mapping.
 */
export function toVerifierConstraintsResource(
  result: VerifierConstraintsResult,
): VerifierConstraintsResource {
  return verifierConstraintsResultSchema.parse(result)
}
