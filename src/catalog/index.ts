// TS11 catalogue response signing and public verification keys (#169).
//
// Production callers use `parseCatalogSigningJwks`, `createCatalogSigning`,
// `signCatalogList`, `signCatalogEntry` and `catalogResponseHeaders`. The
// signed payload embeds the supplied TS11 `SchemaMeta` members unchanged; this
// module never re-serializes them (see `src/catalog/signing.ts`).

export {
  CATALOG_JWKS_PATH,
  CATALOG_SIGNING_ALGORITHM,
  CATALOG_SIGNING_JWKS_ENV,
  CATALOG_SIGNING_UNAVAILABLE_CODE,
  CatalogResponseError,
  catalogResponseHeaders,
  createCatalogSigning,
  parseCatalogSigningJwks,
  signCatalogEntry,
  signCatalogList,
} from './signing'

export type {
  AvailableCatalogSigning,
  CatalogJwk,
  CatalogJwks,
  CatalogListPage,
  CatalogSignedResponse,
  CatalogSigning,
  CatalogSigningConfig,
  CatalogSigningKeyConfig,
  CatalogSigningOutcome,
  CreateCatalogSigningOptions,
  UnavailableCatalogSigning,
} from './signing'

export {
  isSchemaId,
  projectRulebookVersion,
  SCHEMA_META_PROJECTION_FORMAT,
  SchemaCatalogProjection,
  type ProjectVersionInput,
  type PublishedSchemaCatalog,
  type PublishedSchemaCatalogOptions,
  type PublishedSchemaMetaEntry,
  type SchemaMetaProjectionIssue,
} from './projection'

// TS11 catalogue list/detail query parsing, filtering and pagination (#170).
export {
  DEFAULT_CATALOG_PAGE_LIMIT,
  MAX_CATALOG_PAGE_LIMIT,
  listCatalogPage,
  parseCatalogListQuery,
  parseCatalogSchemaId,
  type CatalogSchemaPage,
  type CatalogListQuery,
  type CatalogQueryParameters,
} from './query'
