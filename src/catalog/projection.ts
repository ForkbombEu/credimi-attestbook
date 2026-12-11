// TS11 SchemaMeta projection for the public attestation-schema catalogue (#168).
//
// The catalogue read model turns each *published* attestation type into one
// complete EC TS11 v1.0.1 `SchemaMeta` entry. It reads only frozen publication
// state and content:
//
//   * the version row's `published` status and immutable artifact bytes;
//   * the snapshot's frozen attestation content and `attestations[].schemaId`;
//   * a durable mapping for snapshots published before schema identity existed.
//
// It never reads the mutable rulebook working copy, never picks a draft version
// and never fetches a referenced rulebook or schema document. A reference is
// carried exactly as frozen: an external URI keeps its URI and optional SRI pin,
// and a hosted AttestBook document keeps its canonical `/schema-documents/...`
// URL, so the bytes stay available at their existing permanent location.
//
// The catalogue links the human-readable rulebook. An existing frozen source
// URL is used as-is; otherwise the entry points at AttestBook's own rulebook
// view for that exact frozen version, composed from the configured public
// origin (never from request headers).

import type { Registry } from '../registry'
import type { RulebookVersion, TrustAuthority } from '../registry/types'
import {
  parseRulebookVersionDocument,
  type RulebookVersionAttestation,
  type RulebookVersionDocument,
} from '../registry/versioning'
import { sha256Hex } from '../registry/digest'
import { rulebookVersionViewUrl } from '../public-urls'
import {
  serializeTs11SchemaMeta,
  TS11_PROFILE,
  type CanonicalSchemaMeta,
  type CanonicalSchemaReference,
  type CanonicalTrustAuthority,
} from '../standards'

/** Stable identifier of this projection contract. */
export const SCHEMA_META_PROJECTION_FORMAT = 'attestbook.ts11-schema-catalog@1'

/**
 * One projected published attestation type. `schemaMeta` is the complete TS11
 * wire object that catalogue list/detail reads return; the remaining fields are
 * the product identity the projection used to build it.
 */
export interface PublishedSchemaMetaEntry {
  /** Stable server-assigned schema UUID; equals `schemaMeta.id`. */
  readonly schemaId: string
  readonly rulebookId: string
  /** Frozen SemVer label of the published version that supplied the entry. */
  readonly version: string
  /** Attestation type name in that frozen snapshot (display only). */
  readonly attestationName: string
  readonly schemaMeta: Readonly<Record<string, unknown>>
}

/** Why one published attestation type could not be projected. */
export interface SchemaMetaProjectionIssue {
  /** Stable machine-readable code, for authoring/readiness diagnostics. */
  readonly code: string
  readonly message: string
  readonly rulebookId: string
  readonly version: string
  readonly attestationName?: string
  /** Dotted path inside the frozen snapshot when one is known. */
  readonly path?: string
}

export interface PublishedSchemaCatalog {
  readonly format: typeof SCHEMA_META_PROJECTION_FORMAT
  /** Entries sorted by `schemaId`, the stable public order. */
  readonly entries: readonly PublishedSchemaMetaEntry[]
  readonly issues: readonly SchemaMetaProjectionIssue[]
  /** Explicit boundaries of the read model; never a conformance claim. */
  readonly limitations: readonly string[]
}

const LIMITATIONS: readonly string[] = [
  'The catalogue projects frozen published snapshots only; it does not fetch a rulebook or schema document and does not validate their current availability.',
  'An external source URL is carried as frozen; AttestBook cannot prove that it is still reachable or human-readable.',
  'A hosted rulebook view URL identifies the exact frozen version but is not a content integrity pin.',
  'Legacy snapshots without a frozen schema identity are mapped only through the durable conservative mapping; ambiguous types are omitted.',
  'A two-component frozen label such as "1.0" is projected as the canonical SemVer "1.0.0"; the entry product fields keep the exact frozen label.',
]

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

/** True for a UUID accepted by the TS11 `SchemaMeta.id` member. */
export function isSchemaId(value: unknown): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value)
}

/**
 * The canonical three-component SemVer form of a registry version label.
 * The registry accepts `1.0` and `1.0.1`; TS11 `SchemaMeta.version` requires a
 * SemVer, so a two-component label is completed with `.0` for the wire value.
 * The frozen label itself is kept in the entry's product fields.
 */
function toSchemaMetaVersion(version: string): string {
  return /^\d+\.\d+$/.test(version) ? `${version}.0` : version
}

function isAbsoluteHttpUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || url.protocol === 'http:'
  } catch {
    return false
  }
}

function toCanonicalReference(
  reference: RulebookVersionAttestation['schemaReferences'][number],
): CanonicalSchemaReference {
  return {
    formatIdentifier: reference.formatIdentifier,
    uri: reference.uri,
    ...(reference.integrity === null ? {} : { integrity: reference.integrity }),
  }
}

function toCanonicalAuthority(authority: TrustAuthority): CanonicalTrustAuthority {
  return authority.frameworkType === 'etsi_tl'
    ? { frameworkType: 'etsi_tl', value: authority.value, isLOTE: authority.isLOTE }
    : { frameworkType: authority.frameworkType, value: authority.value }
}

export interface ProjectVersionInput {
  readonly version: RulebookVersion
  readonly document: RulebookVersionDocument
  /** Configured public origin, or `null` when the deployment has none. */
  readonly publicBaseUrl: string | null
  /**
   * Durable schema identity of a legacy frozen attestation, or `null` when no
   * unambiguous mapping exists. Never derived from the working copy here.
   */
  readonly legacySchemaId: (attestationName: string) => string | null
}

/**
 * Projects one frozen snapshot into `SchemaMeta` entries. The function is pure:
 * the caller supplies the exact frozen document and the durable legacy mapping
 * lookup, so the same inputs always produce the same entries.
 */
export function projectRulebookVersion(input: ProjectVersionInput): {
  readonly entries: readonly PublishedSchemaMetaEntry[]
  readonly issues: readonly SchemaMetaProjectionIssue[]
} {
  const { version, document, publicBaseUrl, legacySchemaId } = input
  const issues: SchemaMetaProjectionIssue[] = []
  const entries: PublishedSchemaMetaEntry[] = []

  const base = { rulebookId: version.rulebookId, version: version.version }

  if (document.specVersion !== TS11_PROFILE) {
    issues.push({
      ...base,
      code: 'unsupported_profile',
      message: `The published snapshot uses profile "${document.specVersion}"; the TS11 catalogue only projects "${TS11_PROFILE}".`,
      path: 'specVersion',
    })
    return { entries, issues }
  }

  let rulebookURI: string | null = null
  if (document.sourceUrl !== null) {
    if (!isAbsoluteHttpUrl(document.sourceUrl)) {
      issues.push({
        ...base,
        code: 'invalid_rulebook_uri',
        message:
          'The frozen source URL is not an absolute http(s) URI, so the rulebook cannot be linked.',
        path: 'sourceUrl',
      })
    } else {
      rulebookURI = document.sourceUrl
    }
  } else if (publicBaseUrl !== null) {
    rulebookURI = rulebookVersionViewUrl(publicBaseUrl, version.rulebookId, version.version)
  } else {
    issues.push({
      ...base,
      code: 'rulebook_view_unavailable',
      message:
        'The snapshot has no source URL and the deployment has no configured public origin, so no usable rulebook URI can be composed.',
      path: 'sourceUrl',
    })
  }

  if (rulebookURI === null) {
    return { entries, issues }
  }

  for (const attestation of document.attestations) {
    let schemaId: string | null
    try {
      schemaId = attestation.schemaId ?? legacySchemaId(attestation.name)
    } catch {
      // A malformed stored name or another rejected lookup input must not hide
      // every other rulebook's published entries.
      issues.push({
        ...base,
        attestationName: attestation.name,
        code: 'legacy_identity_lookup_failed',
        message:
          'The durable legacy schema identity could not be looked up for this attestation type, so it is left out of the public catalogue.',
        path: 'attestations',
      })
      continue
    }
    if (schemaId === null || !isSchemaId(schemaId)) {
      issues.push({
        ...base,
        attestationName: attestation.name,
        code: 'missing_schema_identity',
        message:
          'The frozen attestation type has no unambiguous server-assigned schema UUID, so it is left out of the public catalogue.',
        path: 'attestations',
      })
      continue
    }

    const canonical: CanonicalSchemaMeta = {
      id: schemaId,
      version: toSchemaMetaVersion(document.version),
      rulebookURI,
      trustedAuthorities: (attestation.trustedAuthorities ?? []).map(toCanonicalAuthority),
      attestationLoS: attestation.attestationLoS,
      bindingType: attestation.bindingType,
      supportedFormats: [...attestation.supportedFormats],
      schemaURIs: attestation.schemaReferences.map(toCanonicalReference),
      unknownMembers: {},
    }
    const serialized = serializeTs11SchemaMeta(canonical)
    if (!serialized.ok) {
      for (const diagnostic of serialized.diagnostics) {
        issues.push({
          ...base,
          attestationName: attestation.name,
          code: diagnostic.code,
          message: diagnostic.message,
          ...(diagnostic.path === undefined ? {} : { path: diagnostic.path }),
        })
      }
      continue
    }

    entries.push({
      schemaId,
      rulebookId: version.rulebookId,
      version: version.version,
      attestationName: attestation.name,
      schemaMeta: serialized.value,
    })
  }

  return { entries, issues }
}

export interface PublishedSchemaCatalogOptions {
  /** Configured public origin used only for generated rulebook-view URLs. */
  readonly publicBaseUrl: string | null
}

/**
 * Read model over the registry's currently published versions.
 *
 * `list()` reads every published version's frozen artifact exactly once and
 * verifies its digest before parsing. A corrupt or unparseable artifact is
 * reported as an issue and contributes no entry; it is never served.
 */
export class SchemaCatalogProjection {
  constructor(
    private readonly registry: Registry,
    private readonly options: PublishedSchemaCatalogOptions,
  ) {}

  list(): PublishedSchemaCatalog {
    const entries: PublishedSchemaMetaEntry[] = []
    const issues: SchemaMetaProjectionIssue[] = []
    const seen = new Set<string>()

    // The publication transaction demotes the previous version, so an ordinary
    // registry has one published version per rulebook. If a store was edited
    // outside that transaction, serve only the newest publication of each
    // rulebook rather than two entries for one type.
    const newestByRulebook = new Map<string, RulebookVersion>()
    for (const version of this.registry.listPublishedRulebookVersions()) {
      const current = newestByRulebook.get(version.rulebookId)
      if (current === undefined || (version.publishedAt ?? '') > (current.publishedAt ?? '')) {
        newestByRulebook.set(version.rulebookId, version)
      }
    }

    for (const version of newestByRulebook.values()) {
      const content = this.registry.getRulebookVersionContent(version.rulebookId, version.version)
      if (content === null) {
        issues.push({
          rulebookId: version.rulebookId,
          version: version.version,
          code: 'missing_snapshot',
          message: 'The published version has no stored snapshot artifact.',
        })
        continue
      }
      const actualDigest = sha256Hex(content.bytes)
      if (actualDigest !== version.contentDigest) {
        issues.push({
          rulebookId: version.rulebookId,
          version: version.version,
          code: 'snapshot_digest_mismatch',
          message:
            'The stored snapshot bytes do not match the published content digest, so the version is not projected.',
        })
        continue
      }

      let document: RulebookVersionDocument
      try {
        document = parseRulebookVersionDocument(content.bytes)
      } catch {
        issues.push({
          rulebookId: version.rulebookId,
          version: version.version,
          code: 'unparseable_snapshot',
          message: 'The published snapshot artifact is not a readable rulebook version document.',
        })
        continue
      }

      const projected = projectRulebookVersion({
        version,
        document,
        publicBaseUrl: this.options.publicBaseUrl,
        legacySchemaId: (attestationName) =>
          this.registry.getLegacySchemaIdentity(version.id, attestationName),
      })
      issues.push(...projected.issues)
      for (const entry of projected.entries) {
        if (seen.has(entry.schemaId)) {
          issues.push({
            rulebookId: entry.rulebookId,
            version: entry.version,
            attestationName: entry.attestationName,
            code: 'duplicate_schema_identity',
            message: `The schema UUID "${entry.schemaId}" is already used by another published entry; this duplicate is omitted.`,
          })
          continue
        }
        seen.add(entry.schemaId)
        entries.push(entry)
      }
    }

    entries.sort((left, right) =>
      left.schemaId < right.schemaId ? -1 : left.schemaId > right.schemaId ? 1 : 0,
    )

    return {
      format: SCHEMA_META_PROJECTION_FORMAT,
      entries,
      issues,
      limitations: LIMITATIONS,
    }
  }

  /**
   * One published entry by its stable schema UUID. A syntactically invalid id
   * is never a published id and yields `null`; it cannot disclose a draft.
   */
  getBySchemaId(schemaId: string): PublishedSchemaMetaEntry | null {
    if (!isSchemaId(schemaId)) {
      return null
    }
    return this.list().entries.find((entry) => entry.schemaId === schemaId) ?? null
  }
}
