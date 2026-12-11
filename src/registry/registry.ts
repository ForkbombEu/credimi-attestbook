// AttestBook registry service (issues #28, #29 and #89).
//
// This service is the authenticated write path into the registry database.
// Operator-only provider provisioning lives in `bootstrap.ts`. The service
// combines:
//   * a trusted provider actor, resolved by the transport from a bearer token
//     or the administrator browser session (D-10) — never a raw credential;
//   * service-level ownership enforcement for every mutation;
//   * draft rulebook mutation, with an immutable draft→published→historical
//     version lifecycle and content-addressed, digest-verified snapshots (#29);
//   * transactional writes with an audit trail.
//
// Public reads need no token. The HTTP API that exposes these operations is
// added by issue #34/#35; this module is intentionally transport-independent.

import type { Database } from 'bun:sqlite'
import { randomUUID } from 'node:crypto'

import { sha256Hex } from './digest'
import {
  conflict,
  forbidden,
  immutable,
  invalidInput,
  isUniqueConstraintError,
  notFound,
  unauthorized,
} from './errors'
import {
  assertCredentialSchemaDocumentCompiles,
  assertCredentialSchemaDocumentStructure,
  credentialSchemaMediaType,
  MAX_CREDENTIAL_SCHEMA_DOCUMENTS_PER_PROVIDER,
  requireCredentialSchemaDocumentBytes,
  requireCredentialSchemaKind,
} from './schema-documents'
import { RegistryStore } from './store'
import {
  DEFAULT_PUBLICATION_EVENT_PAGE_LIMIT,
  decodePublicationEventCursor,
  encodePublicationEventCursor,
  MAX_PUBLICATION_EVENT_PAGE_LIMIT,
} from './events'
import { generateBearerToken, hashBearerToken } from './tokens'
import { assertRulebookTransition, assertVersionTransition } from './transitions'
import { requireTrustAuthorities } from './trust-authorities'
import type {
  AttestationType,
  AuthenticatedActor,
  AuthTokenRecord,
  CreateAttestationInput,
  CreateRulebookInput,
  CreateRulebookSchemaReferenceInput,
  CreateRulebookVersionInput,
  CreateSchemaReferenceInput,
  CreateAttestationSchemaReferenceInput,
  CredentialSchemaDocument,
  CredentialSchemaDocumentContent,
  CredentialSchemaDocumentDigestVerification,
  DraftContent,
  IssuedToken,
  ListPublicationEventsOptions,
  Provider,
  PublicationEvent,
  PublicationEventPage,
  RegisterCredentialSchemaDocumentInput,
  ReplaceDraftContentInput,
  Rulebook,
  RulebookFilter,
  RulebookVersion,
  RulebookVersionContent,
  SchemaReference,
  UpdateAttestationInput,
  UpdateProviderInput,
  UpdateRulebookInput,
  UpdateSchemaReferenceInput,
  VersionDigestVerification,
} from './types'
import { PUBLICATION_EVENT_FORMAT, PUBLICATION_EVENT_TYPE } from './types'
import {
  assertArray,
  assertObject,
  MAX_ATTESTATIONS_PER_RULEBOOK,
  MAX_SCHEMA_REFERENCES_PER_ATTESTATION,
  MAX_RULEBOOKS_PER_BATCH,
  MAX_NAME_LENGTH,
  MAX_SPEC_LENGTH,
  requireAbsoluteHttpUrl,
  requireDescription,
  requireIdentifier,
  requireIntegrity,
  requireJsonObject,
  requireLabel,
  requireSemanticVersion,
  requireSha256Digest,
  requireStringArray,
  requireText,
} from './validation'
import {
  buildRulebookVersionDocument,
  parseRulebookVersionDocument,
  RULEBOOK_VERSION_MEDIA_TYPE,
  serializeRulebookVersion,
  type RulebookVersionDocument,
} from './versioning'
import type { SchemaSandboxLimits } from '../validation/schema-sandbox'

export interface RegistryOptions {
  readonly database: Database
  /** Clock used for record timestamps; injectable for deterministic tests. */
  readonly now?: () => string
  /** Identifier generator; injectable for deterministic tests. */
  readonly generateId?: () => string
  /** Resource bounds for compiling untrusted JSON Schema documents (#97). */
  readonly schemaSandboxLimits?: SchemaSandboxLimits
}

const MAX_BEARER_TOKEN_LENGTH = 256

/** A validated, normalized rulebook and children that a write would insert. */
export interface PreparedRulebook {
  readonly rulebook: Rulebook
  readonly attestations: readonly AttestationType[]
  readonly schemaReferences: readonly SchemaReference[]
}

/** Immutable list of changed domain fields, used only in audit detail. */
function changedFields(previous: object, next: object): readonly string[] {
  const previousRecord = previous as Record<string, unknown>
  const nextRecord = next as Record<string, unknown>
  return Object.keys(nextRecord).filter(
    (key) => JSON.stringify(previousRecord[key]) !== JSON.stringify(nextRecord[key]),
  )
}

/** Byte-exact comparison for content-addressed documents. */
function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) {
    return false
  }
  for (let index = 0; index < left.byteLength; index += 1) {
    if (left[index] !== right[index]) {
      return false
    }
  }
  return true
}

export class Registry {
  private readonly database: Database
  private readonly store: RegistryStore
  private readonly now: () => string
  private readonly generateId: () => string
  private readonly schemaSandboxLimits: SchemaSandboxLimits | undefined

  constructor(options: RegistryOptions) {
    this.database = options.database
    this.store = new RegistryStore(options.database)
    this.now = options.now ?? (() => new Date().toISOString())
    this.generateId = options.generateId ?? (() => randomUUID())
    this.schemaSandboxLimits = options.schemaSandboxLimits
  }

  // ---------------------------------------------------------------- providers

  /**
   * Resolves a bearer token to its provider actor; unknown and revoked tokens
   * are indistinguishable. The transport layer calls this once per request and
   * passes the verified actor to the write methods, so a session-authenticated
   * request never needs a minted or synthetic bearer token.
   */
  authenticateBearer(rawToken: string): AuthenticatedActor {
    if (
      typeof rawToken !== 'string' ||
      rawToken === '' ||
      rawToken.length > MAX_BEARER_TOKEN_LENGTH
    ) {
      throw unauthorized()
    }
    const row = this.store.findTokenByHash(hashBearerToken(rawToken))
    if (row === null || row.revoked_at !== null) {
      throw unauthorized()
    }
    return { providerId: row.provider_id, authMethod: 'bearer', tokenId: row.id }
  }

  getProvider(id: string): Provider | null {
    return this.store.getProvider(requireIdentifier(id, 'providerId'))
  }

  listProviders(): readonly Provider[] {
    return this.store.listProviders()
  }

  updateProvider(actor: AuthenticatedActor, input: UpdateProviderInput): Provider {
    assertObject(input, 'provider')
    const existing = this.store.getProvider(actor.providerId)
    if (existing === null) {
      throw notFound('The provider account no longer exists.')
    }

    const updated: Provider = {
      ...existing,
      name:
        input.name === undefined ? existing.name : requireText(input.name, 'name', MAX_NAME_LENGTH),
      metadata:
        input.metadata === undefined
          ? existing.metadata
          : requireJsonObject(input.metadata, 'metadata'),
    }

    const changed = changedFields(existing, updated)
    if (changed.length === 0) {
      return existing
    }

    this.transaction(() => {
      this.store.updateProvider(updated)
      this.store.insertAudit({
        at: this.now(),
        actorProviderId: actor.providerId,
        action: 'provider.update',
        entityType: 'provider',
        entityId: updated.id,
        detail: { fields: changed },
      })
    })()

    return updated
  }

  deleteProvider(actor: AuthenticatedActor): void {
    if (this.store.getProvider(actor.providerId) === null) {
      throw notFound('The provider account no longer exists.')
    }
    if (this.store.countRulebooks(actor.providerId) > 0) {
      throw conflict('The provider still owns rulebooks; delete them first.')
    }
    if (this.store.countCredentialSchemaDocuments(actor.providerId) > 0) {
      throw conflict('The provider still owns credential schema documents.')
    }

    const at = this.now()
    this.transaction(() => {
      this.store.deleteProvider(actor.providerId)
      this.store.insertAudit({
        at,
        actorProviderId: actor.providerId,
        action: 'provider.delete',
        entityType: 'provider',
        entityId: actor.providerId,
        detail: null,
      })
    })()
  }

  // ------------------------------------------------------------------- tokens

  issueToken(actor: AuthenticatedActor, label?: string): IssuedToken {
    const tokenLabel = requireLabel(label, 'label')
    const tokenId = this.generateId()
    const createdAt = this.now()
    const secret = generateBearerToken()

    const token: IssuedToken = {
      id: tokenId,
      providerId: actor.providerId,
      label: tokenLabel,
      createdAt,
      revokedAt: null,
      secret,
    }

    this.transaction(() => {
      this.store.insertToken(
        tokenId,
        actor.providerId,
        hashBearerToken(secret),
        tokenLabel,
        createdAt,
      )
      this.store.insertAudit({
        at: createdAt,
        actorProviderId: actor.providerId,
        action: 'token.issue',
        entityType: 'auth_token',
        entityId: tokenId,
        detail: tokenLabel === null ? null : { label: tokenLabel },
      })
    })()

    return token
  }

  /** Revocation is idempotent; only tokens of the authenticated provider exist for it. */
  revokeToken(actor: AuthenticatedActor, tokenId: string): void {
    const targetId = requireIdentifier(tokenId, 'tokenId')
    const token = this.store.findTokenById(targetId)
    if (token === null || token.provider_id !== actor.providerId) {
      throw notFound('The token does not exist for the authenticated provider.')
    }
    if (token.revoked_at !== null) {
      return
    }

    const at = this.now()
    this.transaction(() => {
      this.store.revokeToken(targetId, at)
      this.store.insertAudit({
        at,
        actorProviderId: actor.providerId,
        action: 'token.revoke',
        entityType: 'auth_token',
        entityId: targetId,
        detail: null,
      })
    })()
  }

  listTokens(actor: AuthenticatedActor): readonly AuthTokenRecord[] {
    return this.store.listTokens(actor.providerId)
  }

  // ---------------------------------------------------------------- rulebooks

  listRulebooks(filter: RulebookFilter = {}): readonly Rulebook[] {
    assertObject(filter, 'filter')
    const providerId =
      filter.providerId === undefined
        ? undefined
        : requireIdentifier(filter.providerId, 'providerId')
    return this.store.listRulebooks(providerId)
  }

  getRulebook(id: string): Rulebook | null {
    return this.store.getRulebook(requireIdentifier(id, 'rulebookId'))
  }

  /**
   * Looks up the rulebook created from one external import entry identity
   * (#31). Scoped to the authenticated provider, so one provider cannot
   * discover another provider's import identities. Import-internal; the public
   * read API remains `getRulebook`/`listRulebooks`.
   */
  findImportedRulebook(actor: AuthenticatedActor, importKey: string): Rulebook | null {
    return this.store.findRulebookByImportKey(
      actor.providerId,
      requireSha256Digest(importKey, 'importKey'),
    )
  }

  /**
   * Validates and normalizes a create input exactly as `createRulebooks` would,
   * without writing (#31). Import uses it so its content fingerprint describes
   * the stored form (trimmed text, parsed URL form, bounded arrays) instead of
   * the raw caller input. A caller-visible validation failure reuses the same
   * `RegistryError` contract as a real write.
   */
  normalizeRulebookInput(actor: AuthenticatedActor, input: CreateRulebookInput): PreparedRulebook {
    return this.prepareRulebook(actor, input, this.now())
  }

  // ------------------------------------------------------- draft working copy

  /**
   * Reads one rulebook's draft working copy as a single editable document
   * (#40). This is a public projection of the same rows the per-resource reads
   * expose; it adds no new data and needs no bearer token.
   */
  getDraftContent(rulebookId: string): DraftContent {
    const rulebook = this.requireRulebook(rulebookId)
    return {
      rulebook,
      attestations: this.store.listAttestations(rulebook.id),
      schemaReferences: this.store.listSchemaReferences(rulebook.id),
    }
  }

  /**
   * Replaces a draft rulebook's working copy in one transaction (#40).
   *
   * Only a rulebook whose working-copy status is `draft` can be changed, so a
   * published or historical rulebook answers `immutable`. Already-frozen
   * version snapshots and their content-addressed artifacts are never touched:
   * a later publish of a stale draft version still fails until it is refreshed
   * (#41), and the editor cannot mutate released bytes.
   *
   * The full content is validated and built before the transaction, so an
   * invalid document leaves the previous working copy intact.
   */
  replaceDraftContent(
    actor: AuthenticatedActor,
    rulebookId: string,
    input: ReplaceDraftContentInput,
  ): DraftContent {
    assertObject(input, 'rulebook')
    const existing = this.requireOwnedDraft(actor, rulebookId)
    const at = this.now()

    const name = requireText(input.name, 'name', MAX_NAME_LENGTH)
    const description =
      input.description === undefined ? '' : requireDescription(input.description, 'description')
    const sourceUrl =
      input.sourceUrl === undefined || input.sourceUrl === null
        ? null
        : requireAbsoluteHttpUrl(input.sourceUrl, 'sourceUrl')
    const applicableSpec = requireText(input.applicableSpec, 'applicableSpec', MAX_SPEC_LENGTH)

    const previousAttestations = this.store.listAttestations(existing.id)
    const previousReferences = this.store.listSchemaReferences(existing.id)
    const previousAttestationsByName = new Map(
      previousAttestations.map((attestation) => [attestation.name, attestation]),
    )
    const previousAttestationsById = new Map(
      previousAttestations.map((attestation) => [attestation.id, attestation]),
    )
    const referenceKey = (attestationId: string | null, formatIdentifier: string, uri: string) =>
      `${attestationId ?? ''}\u0000${formatIdentifier}\u0000${uri}`
    const previousReferencesByKey = new Map(
      previousReferences.map((reference) => [
        referenceKey(reference.attestationId, reference.formatIdentifier, reference.uri),
        reference,
      ]),
    )

    const attestationInputs = input.attestations ?? []
    assertArray(attestationInputs, 'attestations', MAX_ATTESTATIONS_PER_RULEBOOK)
    // Resolve explicit identities in a first pass. A type renamed away by id is
    // then unavailable to the name fallback of another input, so the same save
    // can add a new type under the old name without colliding with the renamed
    // one. The returned normalized id is reused by the mapping pass.
    const claimedIdsByIndex = new Map<number, string>()
    const claimedAttestationIds = new Set<string>()
    attestationInputs.forEach((attestationInput, index) => {
      if (attestationInput.id === undefined) {
        return
      }
      const providedId = requireIdentifier(attestationInput.id, `attestations[${index}].id`)
      if (claimedAttestationIds.has(providedId)) {
        throw invalidInput(`attestations[${index}].id repeats the attestation id "${providedId}"`)
      }
      if (!previousAttestationsById.has(providedId)) {
        throw invalidInput(
          `attestations[${index}].id does not identify an attestation type in this rulebook`,
        )
      }
      claimedAttestationIds.add(providedId)
      claimedIdsByIndex.set(index, providedId)
    })

    const previousAttestationIds: Array<string | undefined> = []
    const attestations = attestationInputs.map((attestationInput, index) => {
      const built = this.buildAttestation(existing.id, attestationInput, index, at)
      // An explicit id names an existing attestation type in this rulebook and
      // keeps its identity across a rename (#168). It can never select or mint
      // a new public schema id: an unknown or foreign id is invalid input.
      let previous: AttestationType | undefined
      const providedId = claimedIdsByIndex.get(index)
      if (providedId !== undefined) {
        previous = previousAttestationsById.get(providedId)
      } else {
        const byName = previousAttestationsByName.get(built.name)
        // A type explicitly claimed by id elsewhere in this request (for
        // example, renamed away) is not available to the name fallback; this
        // input is a new type and receives a fresh identity.
        previous =
          byName !== undefined && !claimedAttestationIds.has(byName.id) ? byName : undefined
      }
      previousAttestationIds[index] = previous?.id
      if (previous === undefined) {
        return built
      }
      // Internal metadata is not part of the editable document, so an unchanged
      // save must keep the row's metadata (and identity) instead of resetting it.
      // The importer stores the source profile/conformance and OWF meta here.
      //
      // `trustedAuthorities` is newer than the rest of the document. A legacy
      // client that does not know the member omits it; preserving the stored
      // collection for the attestation matched by name avoids silent data loss,
      // while an explicit array (including `[]`) replaces it.
      return {
        ...built,
        id: previous.id,
        createdAt: previous.createdAt,
        ...(attestationInput.trustedAuthorities === undefined
          ? { trustedAuthorities: previous.trustedAuthorities }
          : {}),
        ...(attestationInput.metadata === undefined ? { metadata: previous.metadata } : {}),
      }
    })

    const names = new Set<string>()
    const resultingIds = new Set<string>()
    for (const attestation of attestations) {
      if (names.has(attestation.name)) {
        throw invalidInput(`attestations must not repeat the name "${attestation.name}"`)
      }
      names.add(attestation.name)
      if (resultingIds.has(attestation.id)) {
        throw invalidInput(
          `attestations must not resolve to the same attestation id "${attestation.id}"`,
        )
      }
      resultingIds.add(attestation.id)
    }

    const schemaReferences: SchemaReference[] = []
    attestationInputs.forEach((attestationInput, index) => {
      const attestation = attestations[index]
      if (attestation === undefined) {
        return
      }
      const referenceInputs = attestationInput.schemaReferences ?? []
      assertArray(
        referenceInputs,
        `attestations[${index}].schemaReferences`,
        MAX_SCHEMA_REFERENCES_PER_ATTESTATION,
      )
      const formats = new Set<string>()
      referenceInputs.forEach((referenceInput, referenceIndex) => {
        const built = this.buildAttestationSchemaReference(
          attestation,
          referenceInput,
          at,
          `attestations[${index}].schemaReferences[${referenceIndex}]`,
        )
        if (formats.has(built.formatIdentifier)) {
          throw invalidInput(
            `attestations[${index}].schemaReferences must not repeat the formatIdentifier "${built.formatIdentifier}"`,
          )
        }
        formats.add(built.formatIdentifier)
        // A renamed attestation keeps matching its own references because the
        // previous row is looked up through the previous attestation id.
        const previousAttestationId = previousAttestationIds[index] ?? attestation.id
        const previous = previousReferencesByKey.get(
          referenceKey(previousAttestationId, built.formatIdentifier, built.uri),
        )
        schemaReferences.push(
          previous === undefined || referenceInput.metadata !== undefined
            ? built
            : {
                ...built,
                id: previous.id,
                metadata: previous.metadata,
                createdAt: previous.createdAt,
              },
        )
      })
    })

    const rulebookReferenceInputs = input.schemaReferences ?? []
    assertArray(rulebookReferenceInputs, 'schemaReferences', MAX_SCHEMA_REFERENCES_PER_ATTESTATION)
    const rulebookLevelFormats = new Set<string>()
    rulebookReferenceInputs.forEach((referenceInput, index) => {
      const path = `schemaReferences[${index}]`
      const built = this.buildRulebookSchemaReference(existing.id, referenceInput, at, path)
      if (rulebookLevelFormats.has(built.formatIdentifier)) {
        throw invalidInput(
          `schemaReferences must not repeat the formatIdentifier "${built.formatIdentifier}"`,
        )
      }
      rulebookLevelFormats.add(built.formatIdentifier)
      const previous = previousReferencesByKey.get(
        referenceKey(null, built.formatIdentifier, built.uri),
      )
      schemaReferences.push(
        previous === undefined || referenceInput.metadata !== undefined
          ? built
          : {
              ...built,
              id: previous.id,
              metadata: previous.metadata,
              createdAt: previous.createdAt,
            },
      )
    })

    const candidate: Rulebook = {
      ...existing,
      name,
      description,
      sourceUrl,
      applicableSpec,
    }
    const changed = changedFields(existing, candidate)
    const updated: Rulebook = { ...candidate, updatedAt: at }

    this.transaction(() => {
      for (const reference of previousReferences) {
        this.deleteSchemaReferenceWithAudit(actor, reference, at, 'explicit')
      }
      for (const attestation of previousAttestations) {
        this.store.deleteAttestation(attestation.id)
        this.store.insertAudit({
          at,
          actorProviderId: actor.providerId,
          action: 'attestation.delete',
          entityType: 'attestation',
          entityId: attestation.id,
          detail: { rulebookId: existing.id, name: attestation.name, reason: 'draft.replace' },
        })
      }

      this.store.updateRulebook(updated)
      if (changed.length > 0) {
        this.store.insertAudit({
          at,
          actorProviderId: actor.providerId,
          action: 'rulebook.update',
          entityType: 'rulebook',
          entityId: updated.id,
          detail: { fields: changed },
        })
      }
      for (const attestation of attestations) {
        this.store.insertAttestation(attestation)
        this.store.insertAudit({
          at,
          actorProviderId: actor.providerId,
          action: 'attestation.create',
          entityType: 'attestation',
          entityId: attestation.id,
          detail: { rulebookId: updated.id, name: attestation.name, reason: 'draft.replace' },
        })
      }
      for (const reference of schemaReferences) {
        this.store.insertSchemaReference(reference)
        this.store.insertAudit({
          at,
          actorProviderId: actor.providerId,
          action: 'schema_ref.create',
          entityType: 'schema_ref',
          entityId: reference.id,
          detail: {
            rulebookId: updated.id,
            attestationId: reference.attestationId,
            formatIdentifier: reference.formatIdentifier,
            reason: 'draft.replace',
          },
        })
      }
    })()

    return { rulebook: updated, attestations, schemaReferences }
  }

  listAttestations(rulebookId: string): readonly AttestationType[] {
    const id = requireIdentifier(rulebookId, 'rulebookId')
    this.requireRulebook(id)
    return this.store.listAttestations(id)
  }

  listSchemaReferences(rulebookId: string): readonly SchemaReference[] {
    const id = requireIdentifier(rulebookId, 'rulebookId')
    this.requireRulebook(id)
    return this.store.listSchemaReferences(id)
  }

  createRulebook(actor: AuthenticatedActor, input: CreateRulebookInput): Rulebook {
    const rulebooks = this.createRulebooks(actor, [input])
    const rulebook = rulebooks[0]
    if (rulebook === undefined) {
      throw new Error('createRulebooks returned no rulebook')
    }
    return rulebook
  }

  /**
   * Creates several rulebooks in one transaction, so a catalog import either
   * writes every entry or none (#30). Validation and identifier generation run
   * before the transaction; any failure there leaves the database untouched.
   */
  createRulebooks(
    actor: AuthenticatedActor,
    inputs: readonly CreateRulebookInput[],
  ): readonly Rulebook[] {
    assertArray(inputs, 'rulebooks', MAX_RULEBOOKS_PER_BATCH)
    const createdAt = this.now()
    const prepared = inputs.map((input) => this.prepareRulebook(actor, input, createdAt))

    this.transaction(() => {
      for (const item of prepared) {
        this.insertPreparedRulebook(actor, item)
      }
    })()

    return prepared.map((item) => item.rulebook)
  }

  updateRulebook(
    actor: AuthenticatedActor,
    rulebookId: string,
    input: UpdateRulebookInput,
  ): Rulebook {
    assertObject(input, 'rulebook')
    const existing = this.requireOwnedDraft(actor, rulebookId)

    const sourceUrl =
      input.sourceUrl === undefined
        ? existing.sourceUrl
        : input.sourceUrl === null
          ? null
          : requireAbsoluteHttpUrl(input.sourceUrl, 'sourceUrl')

    const candidate: Rulebook = {
      ...existing,
      name:
        input.name === undefined ? existing.name : requireText(input.name, 'name', MAX_NAME_LENGTH),
      description:
        input.description === undefined
          ? existing.description
          : requireDescription(input.description, 'description'),
      sourceUrl,
      provenance:
        input.provenance === undefined
          ? existing.provenance
          : requireJsonObject(input.provenance, 'provenance'),
      applicableSpec:
        input.applicableSpec === undefined
          ? existing.applicableSpec
          : requireText(input.applicableSpec, 'applicableSpec', MAX_SPEC_LENGTH),
      metadata:
        input.metadata === undefined
          ? existing.metadata
          : requireJsonObject(input.metadata, 'metadata'),
    }

    const changed = changedFields(existing, candidate)
    if (changed.length === 0) {
      return existing
    }

    const updated: Rulebook = { ...candidate, updatedAt: this.now() }

    this.transaction(() => {
      this.store.updateRulebook(updated)
      this.store.insertAudit({
        at: updated.updatedAt,
        actorProviderId: actor.providerId,
        action: 'rulebook.update',
        entityType: 'rulebook',
        entityId: updated.id,
        detail: { fields: changed },
      })
    })()

    return updated
  }

  deleteRulebook(actor: AuthenticatedActor, rulebookId: string): void {
    const existing = this.requireOwnedDraft(actor, rulebookId)
    // A rulebook reopened for a next draft can still have published versions.
    // Deleting the rulebook would delete those immutable rows, so refuse it.
    if (this.store.countNonDraftRulebookVersions(existing.id) > 0) {
      throw immutable('The rulebook has published or historical versions and cannot be deleted.')
    }
    const attestations = this.store.listAttestations(existing.id)
    const references = this.store.listSchemaReferences(existing.id)

    this.transaction(() => {
      const at = this.now()
      for (const reference of references) {
        this.deleteSchemaReferenceWithAudit(actor, reference, at, 'rulebook.delete')
      }
      for (const attestation of attestations) {
        this.store.deleteAttestation(attestation.id)
        this.store.insertAudit({
          at,
          actorProviderId: actor.providerId,
          action: 'attestation.delete',
          entityType: 'attestation',
          entityId: attestation.id,
          detail: { rulebookId: existing.id, name: attestation.name, reason: 'rulebook.delete' },
        })
      }
      this.store.deleteRulebook(existing.id)
      this.store.insertAudit({
        at,
        actorProviderId: actor.providerId,
        action: 'rulebook.delete',
        entityType: 'rulebook',
        entityId: existing.id,
        detail: { name: existing.name },
      })
    })()
  }

  // -------------------------------------------------------------- attestations

  addAttestation(
    actor: AuthenticatedActor,
    rulebookId: string,
    input: CreateAttestationInput,
  ): AttestationType {
    assertObject(input, 'attestation')
    const rulebook = this.requireOwnedDraft(actor, rulebookId)
    const attestation = this.buildAttestation(rulebook.id, input, 0, this.now())

    if (this.store.findAttestationByName(rulebook.id, attestation.name) !== null) {
      throw conflict(`An attestation type named "${attestation.name}" already exists.`)
    }

    this.transaction(() => {
      this.store.insertAttestation(attestation)
      this.store.insertAudit({
        at: attestation.createdAt,
        actorProviderId: actor.providerId,
        action: 'attestation.create',
        entityType: 'attestation',
        entityId: attestation.id,
        detail: { rulebookId: rulebook.id, name: attestation.name },
      })
      this.store.touchRulebook(rulebook.id, attestation.createdAt)
    })()

    return attestation
  }

  updateAttestation(
    actor: AuthenticatedActor,
    rulebookId: string,
    attestationId: string,
    input: UpdateAttestationInput,
  ): AttestationType {
    assertObject(input, 'attestation')
    const rulebook = this.requireOwnedDraft(actor, rulebookId)
    const existing = this.requireAttestation(rulebook.id, attestationId)

    const name =
      input.name === undefined ? existing.name : requireText(input.name, 'name', MAX_NAME_LENGTH)
    const updated: AttestationType = {
      ...existing,
      name,
      attestationLoS:
        input.attestationLoS === undefined
          ? existing.attestationLoS
          : requireText(input.attestationLoS, 'attestationLoS', MAX_NAME_LENGTH),
      bindingType:
        input.bindingType === undefined
          ? existing.bindingType
          : requireText(input.bindingType, 'bindingType', MAX_NAME_LENGTH),
      supportedFormats:
        input.supportedFormats === undefined
          ? existing.supportedFormats
          : requireStringArray(input.supportedFormats, 'supportedFormats'),
      trustedAuthorities:
        input.trustedAuthorities === undefined
          ? existing.trustedAuthorities
          : requireTrustAuthorities(input.trustedAuthorities, 'trustedAuthorities'),
      metadata:
        input.metadata === undefined
          ? existing.metadata
          : requireJsonObject(input.metadata, 'metadata'),
    }

    if (name !== existing.name) {
      const collision = this.store.findAttestationByName(rulebook.id, name)
      if (collision !== null && collision.id !== existing.id) {
        throw conflict(`An attestation type named "${name}" already exists.`)
      }
    }

    const changed = changedFields(existing, updated)
    if (changed.length === 0) {
      return existing
    }

    const at = this.now()
    this.transaction(() => {
      this.store.updateAttestation(updated)
      this.store.insertAudit({
        at,
        actorProviderId: actor.providerId,
        action: 'attestation.update',
        entityType: 'attestation',
        entityId: updated.id,
        detail: { fields: changed },
      })
      this.store.touchRulebook(rulebook.id, at)
    })()

    return updated
  }

  removeAttestation(actor: AuthenticatedActor, rulebookId: string, attestationId: string): void {
    const rulebook = this.requireOwnedDraft(actor, rulebookId)
    const existing = this.requireAttestation(rulebook.id, attestationId)
    const attachedReferences = this.store
      .listSchemaReferences(rulebook.id)
      .filter((reference) => reference.attestationId === existing.id)

    this.transaction(() => {
      const at = this.now()
      for (const reference of attachedReferences) {
        this.deleteSchemaReferenceWithAudit(actor, reference, at, 'attestation.delete')
      }
      this.store.deleteAttestation(existing.id)
      this.store.insertAudit({
        at,
        actorProviderId: actor.providerId,
        action: 'attestation.delete',
        entityType: 'attestation',
        entityId: existing.id,
        detail: { rulebookId: rulebook.id, name: existing.name },
      })
      this.store.touchRulebook(rulebook.id, at)
    })()
  }

  // ----------------------------------------------------------- schema refs

  addSchemaReference(
    actor: AuthenticatedActor,
    rulebookId: string,
    input: CreateSchemaReferenceInput,
  ): SchemaReference {
    assertObject(input, 'schemaReference')
    const rulebook = this.requireOwnedDraft(actor, rulebookId)
    const reference = this.buildSchemaReference(rulebook.id, input, this.now())

    if (
      this.store.findSchemaReferenceByFormat(
        rulebook.id,
        reference.attestationId,
        reference.formatIdentifier,
      ) !== null
    ) {
      throw conflict(
        `A schema reference with formatIdentifier "${reference.formatIdentifier}" already exists in this scope.`,
      )
    }

    this.transaction(() => {
      this.store.insertSchemaReference(reference)
      this.store.insertAudit({
        at: reference.createdAt,
        actorProviderId: actor.providerId,
        action: 'schema_ref.create',
        entityType: 'schema_ref',
        entityId: reference.id,
        detail: { rulebookId: rulebook.id, formatIdentifier: reference.formatIdentifier },
      })
      this.store.touchRulebook(rulebook.id, reference.createdAt)
    })()

    return reference
  }

  updateSchemaReference(
    actor: AuthenticatedActor,
    rulebookId: string,
    schemaReferenceId: string,
    input: UpdateSchemaReferenceInput,
  ): SchemaReference {
    assertObject(input, 'schemaReference')
    const rulebook = this.requireOwnedDraft(actor, rulebookId)
    const existing = this.requireSchemaReference(rulebook.id, schemaReferenceId)

    const attestationId =
      input.attestationId === undefined
        ? existing.attestationId
        : input.attestationId === null
          ? null
          : this.requireAttestation(rulebook.id, input.attestationId).id

    const integrity =
      input.integrity === undefined
        ? existing.integrity
        : input.integrity === null
          ? null
          : requireIntegrity(input.integrity, 'integrity')

    const updated: SchemaReference = {
      ...existing,
      attestationId,
      formatIdentifier:
        input.formatIdentifier === undefined
          ? existing.formatIdentifier
          : requireText(input.formatIdentifier, 'formatIdentifier', MAX_NAME_LENGTH),
      uri: input.uri === undefined ? existing.uri : requireAbsoluteHttpUrl(input.uri, 'uri'),
      integrity,
      metadata:
        input.metadata === undefined
          ? existing.metadata
          : requireJsonObject(input.metadata, 'metadata'),
    }

    const collision = this.store.findSchemaReferenceByFormat(
      rulebook.id,
      updated.attestationId,
      updated.formatIdentifier,
    )
    if (collision !== null && collision.id !== existing.id) {
      throw conflict(
        `A schema reference with formatIdentifier "${updated.formatIdentifier}" already exists in this scope.`,
      )
    }

    const changed = changedFields(existing, updated)
    if (changed.length === 0) {
      return existing
    }

    const at = this.now()
    this.transaction(() => {
      this.store.updateSchemaReference(updated)
      this.store.insertAudit({
        at,
        actorProviderId: actor.providerId,
        action: 'schema_ref.update',
        entityType: 'schema_ref',
        entityId: updated.id,
        detail: { fields: changed },
      })
      this.store.touchRulebook(rulebook.id, at)
    })()

    return updated
  }

  removeSchemaReference(
    actor: AuthenticatedActor,
    rulebookId: string,
    schemaReferenceId: string,
  ): void {
    const rulebook = this.requireOwnedDraft(actor, rulebookId)
    const existing = this.requireSchemaReference(rulebook.id, schemaReferenceId)

    this.transaction(() => {
      const at = this.now()
      this.deleteSchemaReferenceWithAudit(actor, existing, at, 'explicit')
      this.store.touchRulebook(rulebook.id, at)
    })()
  }

  // ---------------------------------------------------- versions and artifacts

  /** Public catalogue read of a rulebook's versions in creation order. */
  listRulebookVersions(rulebookId: string): readonly RulebookVersion[] {
    const id = requireIdentifier(rulebookId, 'rulebookId')
    this.requireRulebook(id)
    return this.store.listRulebookVersions(id)
  }

  /**
   * Every currently published version across the registry (#168). Historical
   * versions are superseded and excluded; the catalogue links only the newest
   * published version of each rulebook, even while a draft exists.
   */
  listPublishedRulebookVersions(): readonly RulebookVersion[] {
    return this.store.listPublishedRulebookVersions()
  }

  /**
   * Durable schema identity of one legacy frozen attestation, or `null` when no
   * unambiguous mapping was established. Public catalogue reads use this table
   * only; they never derive identity from the mutable working copy.
   */
  getLegacySchemaIdentity(versionId: string, attestationName: string): string | null {
    return this.store.getLegacySchemaIdentity(
      requireIdentifier(versionId, 'versionId'),
      requireText(attestationName, 'attestationName', MAX_NAME_LENGTH),
    )
  }

  /**
   * Establishes the durable schema identity of published snapshots that predate
   * the frozen `attestations[].schemaId` member (#168).
   *
   * A legacy attestation is mapped only when exactly one attestation type with
   * the same name still exists in the rulebook's working copy. A renamed,
   * removed or duplicated legacy type is ambiguous and stays unmapped; the
   * catalogue then omits it with a diagnostic instead of guessing a public
   * identity. The mapping is insert-once, so repeated starts and concurrent
   * backfills cannot change an identity already served.
   *
   * This is a one-time repair, not part of a catalogue query.
   */
  backfillLegacySchemaIdentities(): {
    readonly mapped: number
    readonly unmapped: number
  } {
    let mapped = 0
    let unmapped = 0
    const now = this.now()

    for (const version of this.store.listPublishedRulebookVersions()) {
      const content = this.getRulebookVersionContent(version.rulebookId, version.version)
      if (content === null) {
        continue
      }
      const actualDigest = sha256Hex(content.bytes)
      if (actualDigest !== version.contentDigest) {
        // A corrupt artifact is not a reason to invent an identity; the public
        // projection reports the integrity failure and omits the entry.
        continue
      }
      let document: RulebookVersionDocument
      try {
        document = parseRulebookVersionDocument(content.bytes)
      } catch {
        // A malformed stored snapshot is a server fault reported by the public
        // projection; the backfill must not prevent the application starting.
        continue
      }
      const currentAttestations = this.store.listAttestations(version.rulebookId)
      for (const attestation of document.attestations) {
        if (attestation.schemaId !== undefined) {
          continue
        }
        const existing = this.store.getLegacySchemaIdentity(version.id, attestation.name)
        if (existing !== null) {
          mapped += 1
          continue
        }
        const matches = currentAttestations.filter(
          (candidate) => candidate.name === attestation.name,
        )
        const match = matches.length === 1 ? matches[0] : undefined
        if (match === undefined) {
          unmapped += 1
          continue
        }
        const inserted = this.store.insertLegacySchemaIdentity({
          rulebook_version_id: version.id,
          attestation_name: attestation.name,
          schema_id: match.id,
          created_at: now,
        })
        if (inserted) {
          mapped += 1
        } else if (this.store.getLegacySchemaIdentity(version.id, attestation.name) !== null) {
          mapped += 1
        } else {
          unmapped += 1
        }
      }
    }

    return { mapped, unmapped }
  }

  getRulebookVersion(rulebookId: string, version: string): RulebookVersion | null {
    const id = requireIdentifier(rulebookId, 'rulebookId')
    return this.store.getRulebookVersion(id, requireSemanticVersion(version, 'version'))
  }

  /** Retrieval by content digest, e.g. to look up the exact bytes a run used. */
  findRulebookVersionsByDigest(digest: string): readonly RulebookVersion[] {
    return this.store.findRulebookVersionsByDigest(requireSha256Digest(digest, 'digest'))
  }

  /** A version's exact stored snapshot bytes; `null` when it does not exist. */
  getRulebookVersionContent(rulebookId: string, version: string): RulebookVersionContent | null {
    const record = this.getRulebookVersion(rulebookId, version)
    if (record === null) {
      return null
    }
    const artifact = this.store.getArtifact(record.contentDigest)
    if (artifact === null) {
      // The foreign key makes this unreachable; treat it as a server fault
      // rather than a caller-visible not-found.
      throw new Error('rulebook version references a missing artifact')
    }
    return { version: record, mediaType: artifact.mediaType, bytes: artifact.bytes }
  }

  /**
   * Recomputes the digest over the stored bytes and compares it with the
   * version's recorded digest (FR-002, D-6). `null` when the version does not
   * exist.
   */
  verifyRulebookVersionDigest(
    rulebookId: string,
    version: string,
  ): VersionDigestVerification | null {
    const content = this.getRulebookVersionContent(rulebookId, version)
    if (content === null) {
      return null
    }
    const actualDigest = sha256Hex(content.bytes)
    return {
      version: content.version,
      expectedDigest: content.version.contentDigest,
      actualDigest,
      verified: actualDigest === content.version.contentDigest,
    }
  }

  /**
   * Inputs for a publication-readiness assessment, built exactly as
   * `publishRulebookVersion` builds them: the stored artifact, the rulebook
   * that owns it and the bytes the current working copy would freeze under the
   * same label. Readiness and publication therefore read the same state and
   * cannot disagree about what publish would do.
   */
  getPublicationCandidate(
    rulebookId: string,
    version: string,
  ): {
    readonly rulebook: Rulebook
    readonly content: RulebookVersionContent
    readonly currentBytes: Uint8Array
  } | null {
    const content = this.getRulebookVersionContent(rulebookId, version)
    if (content === null) {
      return null
    }
    const rulebook = this.requireRulebook(content.version.rulebookId)
    return {
      rulebook,
      content,
      currentBytes: this.buildVersionBytes(
        rulebook,
        content.version.version,
        rulebook.applicableSpec,
      ),
    }
  }

  /**
   * Freezes the rulebook's current draft content as a new draft version. When
   * the rulebook was published, this reopens the working copy for the next
   * version; every already-published version stays immutable.
   */
  createRulebookVersion(
    actor: AuthenticatedActor,
    rulebookId: string,
    input: CreateRulebookVersionInput,
  ): RulebookVersion {
    assertObject(input, 'version')
    const rulebook = this.requireOwnedRulebook(actor, rulebookId)
    if (rulebook.publicationStatus === 'historical') {
      throw immutable('The rulebook is historical; a new version cannot be created for it.')
    }
    if (rulebook.publicationStatus === 'published') {
      // Creating the next version reopens the working copy. The version rows
      // themselves stay immutable; only the rulebook status changes.
      assertRulebookTransition(rulebook.publicationStatus, 'draft')
    }

    const version = requireSemanticVersion(input.version, 'version')
    if (this.store.getRulebookVersion(rulebook.id, version) !== null) {
      throw conflict(`Version "${version}" already exists for this rulebook.`)
    }

    const specVersion = rulebook.applicableSpec
    const bytes = this.buildVersionBytes(rulebook, version, specVersion)
    const contentDigest = sha256Hex(bytes)
    const createdAt = this.now()
    const record: RulebookVersion = {
      id: this.generateId(),
      rulebookId: rulebook.id,
      version,
      status: 'draft',
      contentDigest,
      specVersion,
      provenance:
        input.provenance === undefined
          ? rulebook.provenance
          : requireJsonObject(input.provenance, 'provenance'),
      createdAt,
      publishedAt: null,
    }

    this.transaction(() => {
      this.store.insertArtifactIfAbsent({
        digest: contentDigest,
        mediaType: RULEBOOK_VERSION_MEDIA_TYPE,
        bytes,
        createdAt,
      })
      this.store.insertRulebookVersion(record)
      if (rulebook.publicationStatus === 'published') {
        this.store.setRulebookPublicationStatus(rulebook.id, 'draft', createdAt)
      }
      this.store.insertAudit({
        at: createdAt,
        actorProviderId: actor.providerId,
        action: 'version.create',
        entityType: 'rulebook_version',
        entityId: record.id,
        detail: { rulebookId: rulebook.id, version, contentDigest, specVersion },
      })
    })()

    return record
  }

  /**
   * Re-snapshots the rulebook's current content into an existing draft version.
   * Published and historical versions are immutable and cannot be refreshed.
   */
  refreshDraftRulebookVersion(
    actor: AuthenticatedActor,
    rulebookId: string,
    version: string,
  ): RulebookVersion {
    const rulebook = this.requireOwnedRulebook(actor, rulebookId)
    const label = requireSemanticVersion(version, 'version')
    const existing = this.store.getRulebookVersion(rulebook.id, label)
    if (existing === null) {
      throw notFound('The rulebook version does not exist.')
    }
    if (existing.status !== 'draft') {
      throw immutable(`The version is ${existing.status}; only a draft version can be refreshed.`)
    }

    const specVersion = rulebook.applicableSpec
    const bytes = this.buildVersionBytes(rulebook, label, specVersion)
    const contentDigest = sha256Hex(bytes)
    if (contentDigest === existing.contentDigest && specVersion === existing.specVersion) {
      return existing
    }

    const at = this.now()
    const updated: RulebookVersion = { ...existing, contentDigest, specVersion }
    this.transaction(() => {
      this.store.insertArtifactIfAbsent({
        digest: contentDigest,
        mediaType: RULEBOOK_VERSION_MEDIA_TYPE,
        bytes,
        createdAt: at,
      })
      this.store.updateDraftRulebookVersionContent(existing.id, contentDigest, specVersion)
      this.store.insertAudit({
        at,
        actorProviderId: actor.providerId,
        action: 'version.refresh',
        entityType: 'rulebook_version',
        entityId: existing.id,
        detail: {
          rulebookId: rulebook.id,
          version: label,
          previousDigest: existing.contentDigest,
          contentDigest,
        },
      })
    })()

    return updated
  }

  /**
   * Publishes a draft version after proving its stored snapshot still matches
   * the rulebook's current content. Any previously published version of the
   * same rulebook becomes historical.
   */
  publishRulebookVersion(
    actor: AuthenticatedActor,
    rulebookId: string,
    version: string,
  ): RulebookVersion {
    const rulebook = this.requireOwnedRulebook(actor, rulebookId)
    if (rulebook.publicationStatus === 'historical') {
      throw immutable('The rulebook is historical; its versions cannot be published.')
    }

    const label = requireSemanticVersion(version, 'version')
    const existing = this.store.getRulebookVersion(rulebook.id, label)
    if (existing === null) {
      throw notFound('The rulebook version does not exist.')
    }
    assertVersionTransition(existing.status, 'published')

    // Publishing must not silently freeze content that changed after the draft
    // snapshot was taken; the provider refreshes the draft explicitly.
    const currentBytes = this.buildVersionBytes(rulebook, existing.version, rulebook.applicableSpec)
    if (sha256Hex(currentBytes) !== existing.contentDigest) {
      throw conflict('The draft version content is stale; refresh it before publishing.')
    }
    assertRulebookTransition(rulebook.publicationStatus, 'published')

    const supersededVersions = this.store
      .listRulebookVersions(rulebook.id)
      .filter((candidate) => candidate.status === 'published' && candidate.id !== existing.id)
      .map((candidate) => candidate.version)
    const publishedAt = this.now()

    this.transaction(() => {
      this.store.demotePublishedRulebookVersions(rulebook.id)
      this.store.publishRulebookVersion(existing.id, publishedAt)
      this.store.setRulebookPublicationStatus(rulebook.id, 'published', publishedAt)
      // The public feed entry is part of the publication transaction: a failed
      // publication leaves no event, and an event can never exist for a version
      // this transaction did not publish.
      this.store.insertPublicationEvent({
        id: this.generateId(),
        format: PUBLICATION_EVENT_FORMAT,
        type: PUBLICATION_EVENT_TYPE,
        rulebookId: rulebook.id,
        versionId: existing.id,
        version: existing.version,
        contentDigest: existing.contentDigest,
        publishedAt,
      })
      this.store.insertAudit({
        at: publishedAt,
        actorProviderId: actor.providerId,
        action: 'version.publish',
        entityType: 'rulebook_version',
        entityId: existing.id,
        detail: {
          rulebookId: rulebook.id,
          version: existing.version,
          contentDigest: existing.contentDigest,
          specVersion: existing.specVersion,
          supersededVersions,
        },
      })
    })()

    return { ...existing, status: 'published', publishedAt }
  }

  /**
   * Public, unauthenticated feed of durable publication events (#116). It reads
   * only the append-only event rows, in ascending feed order with an opaque
   * cursor, so supersession, new drafts and process restarts never hide or
   * reorder history. An unknown rulebook is reported as not found.
   */
  listRulebookPublicationEvents(
    rulebookId: string,
    options: ListPublicationEventsOptions = {},
  ): PublicationEventPage {
    const rulebook = this.requireRulebook(rulebookId)
    const limit = options.limit ?? DEFAULT_PUBLICATION_EVENT_PAGE_LIMIT
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PUBLICATION_EVENT_PAGE_LIMIT) {
      throw invalidInput(
        `limit must be an integer between 1 and ${String(MAX_PUBLICATION_EVENT_PAGE_LIMIT)}`,
      )
    }
    const afterSequence =
      options.cursor === undefined ? 0 : decodePublicationEventCursor(options.cursor)
    const rows = this.store.listPublicationEvents(rulebook.id, afterSequence, limit + 1)
    const hasMore = rows.length > limit
    const page = hasMore ? rows.slice(0, limit) : rows
    const last = page[page.length - 1]
    return {
      events: page.map((row) => row.event),
      limit,
      nextCursor:
        hasMore && last !== undefined ? encodePublicationEventCursor(last.sequence) : null,
      hasMore,
    }
  }

  /**
   * Returns the durable event one published version produced, or `null` for a
   * draft version, an unknown version or an unknown rulebook. Publication
   * webhook dispatch (#119) resolves the just-published version to the exact
   * stored event, so the notification ID and fields are the ones the public
   * feed serves rather than a second reconstruction.
   */
  getPublicationEvent(rulebookId: string, version: string): PublicationEvent | null {
    const rulebook = this.getRulebook(rulebookId)
    if (rulebook === null) {
      return null
    }
    return this.store.getPublicationEvent(rulebook.id, version)
  }

  // ------------------------------------------------ credential schema documents

  /**
   * Registers a provider-owned, immutable credential schema document (#97).
   * The exact bytes are copied, strictly parsed and stored once in the
   * content-addressed artifact store; the association row records the stable
   * document identity, media type and creation provenance. Registering the same
   * content again for the same provider returns the existing document
   * unchanged. Another provider registering the same content gets its own
   * association, while the bytes are shared.
   */
  async registerCredentialSchemaDocument(
    actor: AuthenticatedActor,
    input: RegisterCredentialSchemaDocumentInput,
  ): Promise<CredentialSchemaDocument> {
    assertObject(input, 'schemaDocument')
    if (this.store.getProvider(actor.providerId) === null) {
      throw notFound('The provider account no longer exists.')
    }

    const kind = requireCredentialSchemaKind(input.kind)
    const bytes = requireCredentialSchemaDocumentBytes(input.bytes)
    const provenance =
      input.provenance === undefined ? {} : requireJsonObject(input.provenance, 'provenance')
    const contentDigest = sha256Hex(bytes)
    if (input.expectedDigest !== undefined) {
      const expectedDigest = requireSha256Digest(input.expectedDigest, 'expectedDigest')
      if (expectedDigest !== contentDigest) {
        throw invalidInput('expectedDigest does not match the exact document bytes.')
      }
    }
    const mediaType = credentialSchemaMediaType(kind)

    const existing = this.store.findCredentialSchemaDocumentByProviderAndDigest(
      actor.providerId,
      contentDigest,
    )
    if (existing !== null) {
      if (existing.kind !== kind || existing.mediaType !== mediaType) {
        throw conflict('The same content is already registered under a different schema profile.')
      }
      this.requireStoredSchemaArtifact(contentDigest, mediaType, bytes)
      return existing
    }

    // Bound how many associations one provider may create (#99). A replayed
    // registration of existing content returned above, so the limit never locks
    // a provider out of documents it already owns.
    this.requireSchemaDocumentQuota(actor.providerId)

    const artifact = this.store.getArtifact(contentDigest)
    if (artifact !== null) {
      if (artifact.mediaType !== mediaType) {
        throw conflict('The same content is already stored with a different media type.')
      }
      // A digest that resolves to different bytes would be a hash collision or
      // a corrupted store; never associate a document with those bytes.
      if (!bytesEqual(artifact.bytes, bytes)) {
        throw new Error('stored artifact bytes do not match their content digest')
      }
    }

    const document = assertCredentialSchemaDocumentStructure(bytes, kind)

    if (kind === 'json_schema_2020_12') {
      await assertCredentialSchemaDocumentCompiles(document, this.schemaSandboxLimits)
    }

    const createdAt = this.now()
    const record: CredentialSchemaDocument = {
      id: this.generateId(),
      providerId: actor.providerId,
      contentDigest,
      kind,
      mediaType,
      provenance,
      createdAt,
    }

    // A concurrent registration of the same provider/content may have won the
    // race after the pre-check above. Re-read inside the transaction and return
    // that document without writing anything.
    let winner: CredentialSchemaDocument | null = null
    try {
      this.transaction(() => {
        const raced = this.store.findCredentialSchemaDocumentByProviderAndDigest(
          actor.providerId,
          contentDigest,
        )
        if (raced !== null) {
          if (raced.kind !== kind || raced.mediaType !== mediaType) {
            throw conflict(
              'The same content is already registered under a different schema profile.',
            )
          }
          winner = raced
          return
        }
        // Authoritative quota check: a concurrent registration may have used
        // the last slot after the pre-check above.
        this.requireSchemaDocumentQuota(actor.providerId)
        this.store.insertArtifactIfAbsent({
          digest: contentDigest,
          mediaType,
          bytes,
          createdAt,
        })
        // Re-read inside the write transaction: if another connection stored
        // different bytes under this digest, abort instead of associating them.
        this.requireStoredSchemaArtifact(contentDigest, mediaType, bytes)
        this.store.insertCredentialSchemaDocument(record)
        this.store.insertAudit({
          at: createdAt,
          actorProviderId: actor.providerId,
          action: 'schema_document.create',
          entityType: 'credential_schema_document',
          entityId: record.id,
          detail: { kind, contentDigest, mediaType },
        })
      })()
    } catch (error) {
      // A trigger/unique conflict can still surface if another connection won
      // between this transaction's snapshot and its write. Return the stored
      // document when it is the same association, otherwise rethrow.
      const raced = this.store.findCredentialSchemaDocumentByProviderAndDigest(
        actor.providerId,
        contentDigest,
      )
      if (raced !== null && raced.kind === kind && raced.mediaType === mediaType) {
        this.requireStoredSchemaArtifact(contentDigest, mediaType, bytes)
        return raced
      }
      throw error
    }

    if (winner !== null) {
      this.requireStoredSchemaArtifact(contentDigest, mediaType, bytes)
      return winner
    }
    return record
  }

  /** Public metadata read by stable document id; `null` when it does not exist. */
  getCredentialSchemaDocument(id: string): CredentialSchemaDocument | null {
    return this.store.getCredentialSchemaDocument(requireIdentifier(id, 'documentId'))
  }

  /**
   * Returns the provider's existing association for exact content without
   * writing anything (#99). The registration HTTP route uses it only to answer
   * an idempotent replay with `200` instead of `201`; the write path re-checks
   * everything itself.
   */
  findCredentialSchemaDocumentByContent(
    actor: AuthenticatedActor,
    bytes: Uint8Array,
  ): CredentialSchemaDocument | null {
    const digest = sha256Hex(requireCredentialSchemaDocumentBytes(bytes))
    return this.store.findCredentialSchemaDocumentByProviderAndDigest(actor.providerId, digest)
  }

  /** Public read of a document's exact stored UTF-8 bytes. */
  getCredentialSchemaDocumentContent(id: string): CredentialSchemaDocumentContent | null {
    const document = this.getCredentialSchemaDocument(id)
    if (document === null) {
      return null
    }
    const artifact = this.store.getArtifact(document.contentDigest)
    if (artifact === null) {
      // The foreign key makes this unreachable; treat it as a server fault
      // rather than a caller-visible not-found.
      throw new Error('credential schema document references a missing artifact')
    }
    if (artifact.mediaType !== document.mediaType) {
      throw new Error('credential schema document media type disagrees with its artifact')
    }
    return { document, bytes: artifact.bytes }
  }

  /** Public list of document associations, optionally scoped to one provider. */
  listCredentialSchemaDocuments(providerId?: string): readonly CredentialSchemaDocument[] {
    return this.store.listCredentialSchemaDocuments(
      providerId === undefined ? undefined : requireIdentifier(providerId, 'providerId'),
    )
  }

  /**
   * Recomputes the digest over the stored bytes and compares it with the
   * document's recorded digest; `null` when the document does not exist.
   */
  verifyCredentialSchemaDocumentDigest(
    id: string,
  ): CredentialSchemaDocumentDigestVerification | null {
    const content = this.getCredentialSchemaDocumentContent(id)
    if (content === null) {
      return null
    }
    const actualDigest = sha256Hex(content.bytes)
    return {
      document: content.document,
      expectedDigest: content.document.contentDigest,
      actualDigest,
      verified: actualDigest === content.document.contentDigest,
    }
  }

  // ------------------------------------------------------------------ helpers

  /** Validates and builds one rulebook and its children without writing. */
  private prepareRulebook(
    actor: AuthenticatedActor,
    input: CreateRulebookInput,
    createdAt: string,
  ): PreparedRulebook {
    assertObject(input, 'rulebook')

    const name = requireText(input.name, 'name', MAX_NAME_LENGTH)
    const description =
      input.description === undefined ? '' : requireDescription(input.description, 'description')
    const sourceUrl =
      input.sourceUrl === undefined || input.sourceUrl === null
        ? null
        : requireAbsoluteHttpUrl(input.sourceUrl, 'sourceUrl')
    const provenance =
      input.provenance === undefined ? {} : requireJsonObject(input.provenance, 'provenance')
    const applicableSpec = requireText(input.applicableSpec, 'applicableSpec', MAX_SPEC_LENGTH)
    const importKey =
      input.importKey === undefined ? null : requireSha256Digest(input.importKey, 'importKey')
    const metadata =
      input.metadata === undefined ? {} : requireJsonObject(input.metadata, 'metadata')

    const rulebookId = this.generateId()
    const attestationInputs = input.attestations ?? []
    assertArray(attestationInputs, 'attestations', MAX_ATTESTATIONS_PER_RULEBOOK)
    const attestations = attestationInputs.map((attestation, index) =>
      this.buildAttestation(rulebookId, attestation, index, createdAt),
    )

    const names = new Set<string>()
    for (const attestation of attestations) {
      if (names.has(attestation.name)) {
        throw invalidInput(`attestations must not repeat the name "${attestation.name}"`)
      }
      names.add(attestation.name)
    }

    // Imported rulebooks arrive with their schema references attached to one
    // attestation type (#30). Build and validate them before any write so the
    // whole create is refused without a partial rulebook.
    const schemaReferences: SchemaReference[] = []
    attestationInputs.forEach((attestationInput, index) => {
      const attestation = attestations[index]
      if (attestation === undefined) {
        return
      }
      const referenceInputs = attestationInput.schemaReferences ?? []
      assertArray(
        referenceInputs,
        `attestations[${index}].schemaReferences`,
        MAX_SCHEMA_REFERENCES_PER_ATTESTATION,
      )
      const formats = new Set<string>()
      referenceInputs.forEach((referenceInput, referenceIndex) => {
        const reference = this.buildAttestationSchemaReference(
          attestation,
          referenceInput,
          createdAt,
          `attestations[${index}].schemaReferences[${referenceIndex}]`,
        )
        if (formats.has(reference.formatIdentifier)) {
          throw invalidInput(
            `attestations[${index}].schemaReferences must not repeat the formatIdentifier "${reference.formatIdentifier}"`,
          )
        }
        formats.add(reference.formatIdentifier)
        schemaReferences.push(reference)
      })
    })

    // Rulebook-level references (#40) are owned by no attestation type and are
    // validated before any write, like every other create input.
    const rulebookReferenceInputs = input.schemaReferences ?? []
    assertArray(rulebookReferenceInputs, 'schemaReferences', MAX_SCHEMA_REFERENCES_PER_ATTESTATION)
    const rulebookLevelFormats = new Set<string>()
    rulebookReferenceInputs.forEach((referenceInput, index) => {
      const path = `schemaReferences[${index}]`
      const reference = this.buildRulebookSchemaReference(
        rulebookId,
        referenceInput,
        createdAt,
        path,
      )
      if (rulebookLevelFormats.has(reference.formatIdentifier)) {
        throw invalidInput(
          `schemaReferences must not repeat the formatIdentifier "${reference.formatIdentifier}"`,
        )
      }
      rulebookLevelFormats.add(reference.formatIdentifier)
      schemaReferences.push(reference)
    })

    const rulebook: Rulebook = {
      id: rulebookId,
      providerId: actor.providerId,
      name,
      description,
      sourceUrl,
      importKey,
      provenance,
      applicableSpec,
      publicationStatus: 'draft',
      metadata,
      createdAt,
      updatedAt: createdAt,
    }

    return { rulebook, attestations, schemaReferences }
  }

  /** Inserts one prepared rulebook and its children; caller owns the transaction. */
  private insertPreparedRulebook(actor: AuthenticatedActor, prepared: PreparedRulebook): void {
    const { rulebook, attestations, schemaReferences } = prepared
    this.store.insertRulebook(rulebook)
    this.store.insertAudit({
      at: rulebook.createdAt,
      actorProviderId: actor.providerId,
      action: 'rulebook.create',
      entityType: 'rulebook',
      entityId: rulebook.id,
      detail: { name: rulebook.name, applicableSpec: rulebook.applicableSpec },
    })
    for (const attestation of attestations) {
      this.store.insertAttestation(attestation)
      this.store.insertAudit({
        at: attestation.createdAt,
        actorProviderId: actor.providerId,
        action: 'attestation.create',
        entityType: 'attestation',
        entityId: attestation.id,
        detail: { rulebookId: rulebook.id, name: attestation.name },
      })
    }
    for (const reference of schemaReferences) {
      this.store.insertSchemaReference(reference)
      this.store.insertAudit({
        at: reference.createdAt,
        actorProviderId: actor.providerId,
        action: 'schema_ref.create',
        entityType: 'schema_ref',
        entityId: reference.id,
        detail: {
          rulebookId: rulebook.id,
          attestationId: reference.attestationId,
          formatIdentifier: reference.formatIdentifier,
        },
      })
    }
  }

  private deleteSchemaReferenceWithAudit(
    actor: AuthenticatedActor,
    reference: SchemaReference,
    at: string,
    reason: 'explicit' | 'attestation.delete' | 'rulebook.delete',
  ): void {
    this.store.deleteSchemaReference(reference.id)
    this.store.insertAudit({
      at,
      actorProviderId: actor.providerId,
      action: 'schema_ref.delete',
      entityType: 'schema_ref',
      entityId: reference.id,
      detail: {
        rulebookId: reference.rulebookId,
        formatIdentifier: reference.formatIdentifier,
        reason,
      },
    })
  }

  /**
   * Runs a write transaction and keeps the typed error contract if a
   * uniqueness pre-check races with another connection.
   */
  private transaction(action: () => void): () => void {
    return () => {
      try {
        this.database.transaction(action)()
      } catch (error) {
        if (isUniqueConstraintError(error)) {
          throw conflict('A registry value must be unique and already exists.')
        }
        throw error
      }
    }
  }

  private requireRulebook(id: string): Rulebook {
    const rulebook = this.store.getRulebook(requireIdentifier(id, 'rulebookId'))
    if (rulebook === null) {
      throw notFound('The rulebook does not exist.')
    }
    return rulebook
  }

  private requireOwnedRulebook(actor: AuthenticatedActor, id: string): Rulebook {
    const rulebook = this.requireRulebook(id)
    if (rulebook.providerId !== actor.providerId) {
      throw forbidden()
    }
    return rulebook
  }

  private requireOwnedDraft(actor: AuthenticatedActor, id: string): Rulebook {
    const rulebook = this.requireOwnedRulebook(actor, id)
    if (rulebook.publicationStatus !== 'draft') {
      throw immutable(
        `The rulebook is ${rulebook.publicationStatus}; only draft rulebooks can be changed.`,
      )
    }
    return rulebook
  }

  /**
   * Enforces the per-provider document quota (#99). The check is repeated
   * inside the write transaction so concurrent registrations cannot exceed it.
   */
  private requireSchemaDocumentQuota(providerId: string): void {
    if (
      this.store.countCredentialSchemaDocuments(providerId) >=
      MAX_CREDENTIAL_SCHEMA_DOCUMENTS_PER_PROVIDER
    ) {
      throw conflict(
        `The provider has reached the limit of ${MAX_CREDENTIAL_SCHEMA_DOCUMENTS_PER_PROVIDER} stored schema documents.`,
      )
    }
  }

  /**
   * Proves a schema document's artifact still has the expected media type and
   * that its bytes really hash to the digest that identifies it. A mismatch is
   * a corrupted or colliding store, never a caller-visible validation result.
   */
  private requireStoredSchemaArtifact(
    contentDigest: string,
    mediaType: string,
    expectedBytes: Uint8Array,
  ): void {
    const artifact = this.store.getArtifact(contentDigest)
    if (artifact === null) {
      throw new Error('credential schema document references a missing artifact')
    }
    if (artifact.mediaType !== mediaType) {
      throw new Error('stored artifact media type disagrees with its schema document profile')
    }
    if (sha256Hex(artifact.bytes) !== contentDigest) {
      throw new Error('stored artifact bytes do not match their content digest')
    }
    if (!bytesEqual(artifact.bytes, expectedBytes)) {
      throw new Error('stored artifact bytes do not match the supplied document')
    }
  }

  /** Builds the deterministic snapshot bytes for a rulebook at one version. */
  private buildVersionBytes(rulebook: Rulebook, version: string, specVersion: string): Uint8Array {
    const document = buildRulebookVersionDocument({
      rulebook,
      version,
      specVersion,
      attestations: this.store.listAttestations(rulebook.id),
      schemaReferences: this.store.listSchemaReferences(rulebook.id),
    })
    return serializeRulebookVersion(document)
  }

  private requireAttestation(rulebookId: string, attestationId: string): AttestationType {
    const id = requireIdentifier(attestationId, 'attestationId')
    const attestation = this.store.getAttestation(id)
    if (attestation === null || attestation.rulebookId !== rulebookId) {
      throw notFound('The attestation type does not exist in this rulebook.')
    }
    return attestation
  }

  private requireSchemaReference(rulebookId: string, referenceId: string): SchemaReference {
    const id = requireIdentifier(referenceId, 'schemaReferenceId')
    const reference = this.store.getSchemaReference(id)
    if (reference === null || reference.rulebookId !== rulebookId) {
      throw notFound('The schema reference does not exist in this rulebook.')
    }
    return reference
  }

  private buildAttestation(
    rulebookId: string,
    input: CreateAttestationInput | undefined,
    index: number,
    createdAt: string,
  ): AttestationType {
    assertObject(input, `attestations[${index}]`)
    return {
      id: this.generateId(),
      rulebookId,
      name: requireText(input.name, `attestations[${index}].name`, MAX_NAME_LENGTH),
      attestationLoS: requireText(
        input.attestationLoS,
        `attestations[${index}].attestationLoS`,
        MAX_NAME_LENGTH,
      ),
      bindingType: requireText(
        input.bindingType,
        `attestations[${index}].bindingType`,
        MAX_NAME_LENGTH,
      ),
      supportedFormats:
        input.supportedFormats === undefined
          ? []
          : requireStringArray(input.supportedFormats, `attestations[${index}].supportedFormats`),
      trustedAuthorities: requireTrustAuthorities(
        input.trustedAuthorities,
        `attestations[${index}].trustedAuthorities`,
      ),
      metadata:
        input.metadata === undefined
          ? {}
          : requireJsonObject(input.metadata, `attestations[${index}].metadata`),
      createdAt,
    }
  }

  private buildSchemaReference(
    rulebookId: string,
    input: CreateSchemaReferenceInput,
    createdAt: string,
  ): SchemaReference {
    assertObject(input, 'schemaReference')
    const attestationId =
      input.attestationId === undefined
        ? null
        : this.requireAttestation(rulebookId, input.attestationId).id

    return {
      id: this.generateId(),
      rulebookId,
      attestationId,
      formatIdentifier: requireText(input.formatIdentifier, 'formatIdentifier', MAX_NAME_LENGTH),
      uri: requireAbsoluteHttpUrl(input.uri, 'uri'),
      integrity:
        input.integrity === undefined ? null : requireIntegrity(input.integrity, 'integrity'),
      metadata: input.metadata === undefined ? {} : requireJsonObject(input.metadata, 'metadata'),
      createdAt,
    }
  }

  /** Builds a rulebook-level schema reference (owned by no attestation type). */
  private buildRulebookSchemaReference(
    rulebookId: string,
    input: CreateRulebookSchemaReferenceInput,
    createdAt: string,
    path: string,
  ): SchemaReference {
    assertObject(input, path)
    return {
      id: this.generateId(),
      rulebookId,
      attestationId: null,
      formatIdentifier: requireText(
        input.formatIdentifier,
        `${path}.formatIdentifier`,
        MAX_NAME_LENGTH,
      ),
      uri: requireAbsoluteHttpUrl(input.uri, `${path}.uri`),
      integrity:
        input.integrity === undefined
          ? null
          : requireIntegrity(input.integrity, `${path}.integrity`),
      metadata:
        input.metadata === undefined ? {} : requireJsonObject(input.metadata, `${path}.metadata`),
      createdAt,
    }
  }

  /** Builds a schema reference for an attestation created in the same call. */
  private buildAttestationSchemaReference(
    attestation: AttestationType,
    input: CreateAttestationSchemaReferenceInput,
    createdAt: string,
    path: string,
  ): SchemaReference {
    assertObject(input, path)
    return {
      id: this.generateId(),
      rulebookId: attestation.rulebookId,
      attestationId: attestation.id,
      formatIdentifier: requireText(
        input.formatIdentifier,
        `${path}.formatIdentifier`,
        MAX_NAME_LENGTH,
      ),
      uri: requireAbsoluteHttpUrl(input.uri, `${path}.uri`),
      integrity:
        input.integrity === undefined
          ? null
          : requireIntegrity(input.integrity, `${path}.integrity`),
      metadata:
        input.metadata === undefined ? {} : requireJsonObject(input.metadata, `${path}.metadata`),
      createdAt,
    }
  }
}
