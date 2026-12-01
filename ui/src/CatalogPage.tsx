import { useCallback, useEffect, useMemo, useState } from 'react'

import type { CatalogApi } from './api'
import type { CatalogSnapshot, CatalogFilters as Filters } from './catalog'
import { EMPTY_FILTERS, filterEntries, isFiltering, loadCatalog, providerOptions } from './catalog'
import { Alert } from './components/Alert'
import { CatalogFilterBar } from './components/CatalogFilters'
import { CatalogTable } from './components/CatalogTable'
import { EmptyState, ErrorState, LoadingState } from './components/CatalogStates'
import { PageHero, SiteFooter, SiteHeader, SkipLink, type HeroFlowStep } from './components/Layout'
import { AppLink, GUIDE_PATH, NEW_RULEBOOK_PATH, PLAYGROUND_PATH } from './router'
import { useSession } from './session'

interface CatalogPageProps {
  readonly api: CatalogApi
  readonly onNavigate: (path: string) => void
}

/**
 * What AttestBook does, at a glance (DESIGN.md §8 Hero band): a credential is
 * checked against a pinned rulebook version, and the result is a report over
 * every evaluation dimension. Each card has its own tint: the credential role,
 * the default lavender for the rulebook, and the verifier role for the check's
 * result. Icons are Lucide `id-card`, `book-open` and `clipboard-check`.
 */
const HERO_FLOW: readonly HeroFlowStep[] = [
  {
    title: 'Credential',
    detail: 'dc+sd-jwt · mso_mdoc',
    role: 'credential',
    icon: (
      <>
        <path d="M13 19a4 4 0 0 0-8 0" />
        <path d="M16 10h2" />
        <path d="M16 14h2" />
        <circle cx="9" cy="12" r="3" />
        <rect x="2" y="5" width="20" height="14" rx="2" />
      </>
    ),
  },
  {
    title: 'Pinned rulebook version',
    detail: 'EC TS11 · JSON Schema 2020-12',
    icon: (
      <>
        <path d="M12 5v16" />
        <path d="M20 19a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2h-4a5 5 0 0 0-4 2 5 5 0 0 0-4-2H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4a5 5 0 0 1 4 2 5 5 0 0 1 4-2z" />
      </>
    ),
  },
  {
    title: 'Validation report',
    detail: '8 evaluation dimensions · JSON',
    role: 'verifier',
    icon: (
      <>
        <rect width="8" height="4" x="8" y="2" rx="1" ry="1" />
        <path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" />
        <path d="m9 14 2 2 4-4" />
      </>
    ),
  },
]

const HERO_FACTS = [
  { term: 'Baseline', value: 'EC TS11 v1.0.1' },
  { term: 'Credential formats', value: 'dc+sd-jwt · mso_mdoc' },
  { term: 'Schema model', value: 'OWF EUDI attestation schema' },
  { term: 'Interface', value: 'REST · OpenAPI 3.1' },
] as const

type LoadState =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly snapshot: CatalogSnapshot }
  | { readonly status: 'error'; readonly message: string }

export function CatalogPage({ api, onNavigate }: CatalogPageProps) {
  const session = useSession()
  const canAuthor = session.status === 'authenticated'
  const [state, setState] = useState<LoadState>({ status: 'loading' })
  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS)
  const [reloadToken, setReloadToken] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    setState({ status: 'loading' })

    loadCatalog(api, controller.signal)
      .then((snapshot) => {
        if (!controller.signal.aborted) {
          setState({ status: 'ready', snapshot })
        }
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) {
          return
        }
        setState({
          status: 'error',
          message:
            error instanceof Error && error.message !== ''
              ? error.message
              : 'The catalog request failed.',
        })
      })

    return () => controller.abort()
  }, [api, reloadToken])

  const reload = useCallback(() => setReloadToken((token) => token + 1), [])
  const clearFilters = useCallback(() => setFilters(EMPTY_FILTERS), [])

  const providers = useMemo(
    () =>
      state.status === 'ready'
        ? providerOptions(state.snapshot.entries, state.snapshot.providers)
        : [],
    [state],
  )
  const filtering = isFiltering(filters)
  const filteredEntries = useMemo(
    () => (state.status === 'ready' ? filterEntries(state.snapshot.entries, filters) : []),
    [state, filters],
  )

  return (
    <div className="app-shell">
      <SkipLink href="#catalog-results">Skip to catalog results</SkipLink>

      <SiteHeader section="Rulebook catalog" onNavigate={onNavigate} />

      <main className="page-main" id="main-content">
        <PageHero
          title="Rulebook catalog"
          actions={
            canAuthor ? (
              <>
                <AppLink
                  className="btn btn-lg btn-on-primary"
                  href={NEW_RULEBOOK_PATH}
                  onNavigate={onNavigate}
                >
                  New rulebook
                </AppLink>
                <AppLink
                  className="btn btn-lg btn-outline-on-primary"
                  href={PLAYGROUND_PATH}
                  onNavigate={onNavigate}
                >
                  Validate a credential
                </AppLink>
              </>
            ) : (
              <>
                <AppLink
                  className="btn btn-lg btn-on-primary"
                  href={PLAYGROUND_PATH}
                  onNavigate={onNavigate}
                >
                  Validate a credential
                </AppLink>
                <AppLink
                  className="btn btn-lg btn-outline-on-primary"
                  href={GUIDE_PATH}
                  onNavigate={onNavigate}
                >
                  Read the guides
                </AppLink>
              </>
            )
          }
          flow={HERO_FLOW}
          facts={HERO_FACTS}
        >
          <p>
            Browse attestation rulebooks by provider, version, publication status and attestation
            type. Every entry comes from the public AttestBook API.
          </p>
        </PageHero>

        <div className="page">
          {state.status === 'ready' ? (
            <CatalogFilterBar
              filters={filters}
              providers={providers}
              resultCount={filteredEntries.length}
              totalCount={state.snapshot.entries.length}
              catalogTotal={state.snapshot.total}
              onChange={setFilters}
              onClear={clearFilters}
            />
          ) : null}

          <section
            className="results"
            id="catalog-results"
            aria-label="Catalog results"
            aria-busy={state.status === 'loading'}
          >
            {state.status === 'ready' && state.snapshot.truncated ? (
              <Alert variant="info">
                <p>
                  Showing the first {state.snapshot.entries.length} of {state.snapshot.total}{' '}
                  rulebooks; search and filters apply only to these {state.snapshot.entries.length}.
                </p>
              </Alert>
            ) : null}

            {state.status === 'loading' ? <LoadingState /> : null}

            {state.status === 'error' ? (
              <ErrorState message={state.message} onRetry={reload} />
            ) : null}

            {state.status === 'ready' ? (
              state.snapshot.entries.length === 0 ? (
                <EmptyState filtering={false} onClear={clearFilters} />
              ) : filteredEntries.length === 0 ? (
                <EmptyState
                  filtering={filtering}
                  partial={state.snapshot.truncated}
                  onClear={clearFilters}
                />
              ) : (
                <CatalogTable entries={filteredEntries} onNavigate={onNavigate} />
              )
            ) : null}
          </section>
        </div>
      </main>

      <SiteFooter onNavigate={onNavigate} />
    </div>
  )
}
