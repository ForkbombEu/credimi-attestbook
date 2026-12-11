// Deterministic serialization of a rulebook version snapshot (issue #29).
//
// A version's content digest is SHA-256 over the exact bytes produced here
// (decision D-6). The snapshot is generated from the registry's product model,
// not from a TS11/OWF wire type: it deliberately excludes mutable internal
// metadata, provenance and product state, so the same semantic rulebook content
// produces the same bytes and the digest stays reproducible. Provenance,
// publication state and timestamps live on the version row, never inside the
// snapshot.
//
// The document is only an internal, content-addressed artifact. It is not a
// standards document and makes no TS11/OWF conformance claim; import (#30) and
// the API/UI slices (#34, #37) decide what bytes are published and exported.

import type { AttestationType, Rulebook, SchemaReference, TrustAuthority } from './types'

/** Format marker carried inside the snapshot so a stored artifact is self-describing. */
export const RULEBOOK_VERSION_FORMAT = 'attestbook.rulebook-version@1'

/** Media type recorded with the snapshot artifact. */
export const RULEBOOK_VERSION_MEDIA_TYPE = 'application/vnd.attestbook.rulebook-version+json'

/** A schema reference as carried by a version snapshot; no internal metadata. */
export interface RulebookVersionSchemaReference {
  readonly formatIdentifier: string
  readonly uri: string
  readonly integrity: string | null
}

/** An attestation type as carried by a version snapshot; no internal metadata. */
export interface RulebookVersionAttestation {
  readonly name: string
  /**
   * Stable, server-assigned schema UUID for this attestation type (#168).
   *
   * New snapshots always freeze it, so a published type keeps the same public
   * TS11 `SchemaMeta.id` across a rulebook rename, a later publication of the
   * same type and a process restart. The member is optional only because a
   * snapshot published before this feature has no identity; such a legacy
   * snapshot is resolved through the durable mapping in
   * `legacy_schema_identities` instead of rewriting its bytes.
   */
  readonly schemaId?: string
  readonly attestationLoS: string
  readonly bindingType: string
  readonly supportedFormats: readonly string[]
  /**
   * Frozen trust-authority declarations (#163). The member is omitted when the
   * attestation has none, so a snapshot without authorities keeps the exact
   * pre-feature bytes and digest. A legacy snapshot read through
   * `parseRulebookVersionDocument` is normalized to an empty collection.
   */
  readonly trustedAuthorities?: readonly TrustAuthority[]
  readonly schemaReferences: readonly RulebookVersionSchemaReference[]
}

/** The exact JSON document stored as a rulebook version's artifact. */
export interface RulebookVersionDocument {
  readonly format: typeof RULEBOOK_VERSION_FORMAT
  readonly rulebookId: string
  readonly version: string
  readonly specVersion: string
  readonly name: string
  readonly description: string
  readonly sourceUrl: string | null
  readonly attestations: readonly RulebookVersionAttestation[]
  /** Rulebook-level schema references, outside any attestation type. */
  readonly schemaReferences: readonly RulebookVersionSchemaReference[]
}

export interface BuildRulebookVersionDocumentInput {
  readonly rulebook: Rulebook
  /** Version label the snapshot is frozen under. */
  readonly version: string
  /** Profile the snapshot is authored against, e.g. `ts11@1.0.1`. */
  readonly specVersion: string
  readonly attestations: readonly AttestationType[]
  readonly schemaReferences: readonly SchemaReference[]
}

function toSnapshotReference(reference: SchemaReference): RulebookVersionSchemaReference {
  // Property order is fixed so serialization is deterministic.
  return {
    formatIdentifier: reference.formatIdentifier,
    uri: reference.uri,
    integrity: reference.integrity,
  }
}

function toSnapshotTrustAuthority(authority: TrustAuthority): TrustAuthority {
  // Property order is fixed so serialization is deterministic.
  return authority.frameworkType === 'etsi_tl'
    ? { frameworkType: 'etsi_tl', value: authority.value, isLOTE: authority.isLOTE }
    : { frameworkType: authority.frameworkType, value: authority.value }
}

/**
 * Builds the snapshot document for a rulebook at one version. Field order and
 * array order are deterministic for a given stored state: attestations are
 * listed in registry order and references follow their attestation.
 */
export function buildRulebookVersionDocument(
  input: BuildRulebookVersionDocumentInput,
): RulebookVersionDocument {
  const { rulebook, version, specVersion, attestations, schemaReferences } = input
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

  return {
    format: RULEBOOK_VERSION_FORMAT,
    rulebookId: rulebook.id,
    version,
    specVersion,
    name: rulebook.name,
    description: rulebook.description,
    sourceUrl: rulebook.sourceUrl,
    // Fixed key order: the snapshot bytes must be stable for the same content.
    attestations: attestations.map((attestation) => ({
      name: attestation.name,
      // Identity is frozen next to the content so a later rename, edit, draft
      // or publication cannot change the public schema UUID.
      schemaId: attestation.id,
      attestationLoS: attestation.attestationLoS,
      bindingType: attestation.bindingType,
      supportedFormats: [...attestation.supportedFormats],
      // Omitted when empty: a snapshot with no authorities is byte-identical
      // to the pre-#163 shape, so legacy digests and exports stay unchanged.
      ...(attestation.trustedAuthorities.length === 0
        ? {}
        : {
            trustedAuthorities: attestation.trustedAuthorities.map(toSnapshotTrustAuthority),
          }),
      schemaReferences: (referencesByAttestation.get(attestation.id) ?? []).map(
        toSnapshotReference,
      ),
    })),
    schemaReferences: rulebookLevel.map(toSnapshotReference),
  }
}

/** Serializes a snapshot document to the exact UTF-8 bytes that are digested. */
export function serializeRulebookVersion(document: RulebookVersionDocument): Uint8Array {
  return Buffer.from(JSON.stringify(document), 'utf8')
}

/**
 * Parses stored snapshot bytes back into the document that was serialized.
 * The registry only stores bytes it produced (and protects their digest), so a
 * parse failure is a server fault rather than caller-visible input.
 */
function isAttestationArray(value: unknown): value is readonly RulebookVersionAttestation[] {
  return Array.isArray(value)
}

export function parseRulebookVersionDocument(bytes: Uint8Array): RulebookVersionDocument {
  const parsed = JSON.parse(new TextDecoder().decode(bytes)) as unknown
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('a stored rulebook version snapshot is not a JSON object')
  }
  const document = parsed as RulebookVersionDocument
  const attestations = document.attestations
  if (!isAttestationArray(attestations)) {
    throw new Error('a stored rulebook version snapshot has no attestations array')
  }
  // A pre-#163 snapshot has no `trustedAuthorities` member and a pre-#168
  // snapshot has no `schemaId`. The read model presents the former as an empty
  // collection and leaves the latter absent for the durable legacy mapping,
  // without rewriting the stored bytes. The schema UUID is validated by the
  // TS11 projection, which omits an invalid entry instead of making the whole
  // frozen snapshot unreadable.
  return {
    ...document,
    attestations: attestations.map((attestation) => {
      const authorities = attestation.trustedAuthorities
      if (authorities !== undefined && !Array.isArray(authorities)) {
        throw new Error('a stored trust-authority collection is not an array')
      }
      return { ...attestation, trustedAuthorities: authorities ?? [] }
    }),
  }
}
