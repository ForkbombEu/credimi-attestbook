// Public surface of the AttestBook registry module (issues #28 and #29).
//
// See docs/registry.md for the stable-identifier, standards-metadata-boundary,
// authorization and version-immutability rules that this module implements.

export { Registry, type PreparedRulebook, type RegistryOptions } from './registry'

export { provisionProvider, type ProvisioningOptions } from './bootstrap'

export { AUTH_TOKEN_HASH_LENGTH, generateBearerToken, hashBearerToken } from './tokens'

export { SHA256_HEX_PATTERN, sha256Hex } from './digest'

export {
  DEFAULT_PUBLICATION_EVENT_PAGE_LIMIT,
  MAX_PUBLICATION_EVENT_PAGE_LIMIT,
  decodePublicationEventCursor,
  encodePublicationEventCursor,
} from './events'

export {
  MAX_CREDENTIAL_SCHEMA_DOCUMENT_BYTES,
  MAX_CREDENTIAL_SCHEMA_DOCUMENT_DEPTH,
  MAX_CREDENTIAL_SCHEMA_DOCUMENT_NODES,
  MAX_CREDENTIAL_SCHEMA_DOCUMENTS_PER_PROVIDER,
  requireCredentialSchemaKind,
} from './schema-documents'

export {
  RULEBOOK_VERSION_FORMAT,
  RULEBOOK_VERSION_MEDIA_TYPE,
  type RulebookVersionAttestation,
  type RulebookVersionDocument,
  type RulebookVersionSchemaReference,
} from './versioning'

export {
  conflict,
  forbidden,
  immutable,
  invalidInput,
  isRegistryError,
  notFound,
  RegistryError,
  unauthorized,
  type RegistryErrorCode,
} from './errors'

export {
  AUDIT_ACTIONS,
  CREDENTIAL_SCHEMA_KINDS,
  CREDENTIAL_SCHEMA_MEDIA_TYPES,
  PUBLICATION_EVENT_FORMAT,
  PUBLICATION_EVENT_TYPE,
  PUBLICATION_STATUSES,
  TRUST_AUTHORITY_FRAMEWORK_TYPES,
  type ActorAuthMethod,
  type AttestationType,
  type AuditAction,
  type AuditEntry,
  type AuthenticatedActor,
  type AuthTokenRecord,
  type CreateAttestationInput,
  type CreateAttestationSchemaReferenceInput,
  type CreateRulebookInput,
  type CreateRulebookSchemaReferenceInput,
  type CreateRulebookVersionInput,
  type CreateSchemaReferenceInput,
  type CredentialSchemaDocument,
  type CredentialSchemaDocumentContent,
  type CredentialSchemaDocumentDigestVerification,
  type CredentialSchemaKind,
  type CredentialSchemaMediaType,
  type DraftAttestationInput,
  type DraftContent,
  type DraftSchemaReferenceInput,
  type IssuedToken,
  type JsonObject,
  type ListPublicationEventsOptions,
  type Provider,
  type ProvisionedProvider,
  type ProvisionProviderInput,
  type PublicationEvent,
  type PublicationEventFormat,
  type PublicationEventPage,
  type PublicationEventType,
  type PublicationStatus,
  type RegisterCredentialSchemaDocumentInput,
  type ReplaceDraftContentInput,
  type Rulebook,
  type RulebookFilter,
  type RulebookVersion,
  type RulebookVersionContent,
  type SchemaReference,
  type TrustAuthority,
  type TrustAuthorityFrameworkType,
  type TrustAuthorityInput,
  type UpdateAttestationInput,
  type UpdateProviderInput,
  type UpdateRulebookInput,
  type UpdateSchemaReferenceInput,
  type VersionDigestVerification,
} from './types'

export {
  MAX_TRUST_AUTHORITIES_PER_ATTESTATION,
  MAX_TRUST_AUTHORITY_VALUE_LENGTH,
  isBase64Url,
  requireTrustAuthorities,
} from './trust-authorities'

export {
  MAX_ATTESTATIONS_PER_RULEBOOK,
  MAX_SCHEMA_REFERENCES_PER_ATTESTATION,
  MAX_RULEBOOKS_PER_BATCH,
  MAX_DESCRIPTION_LENGTH,
  MAX_ID_LENGTH,
  MAX_INTEGRITY_LENGTH,
  MAX_LABEL_LENGTH,
  MAX_METADATA_BYTES,
  MAX_NAME_LENGTH,
  MAX_SPEC_LENGTH,
  MAX_STRING_ARRAY_ITEMS,
  MAX_TEXT_LENGTH,
  MAX_URL_LENGTH,
  MAX_VERSION_LENGTH,
} from './validation'
