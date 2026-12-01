import { useEffect, useMemo } from 'react'

import { GuideNavigation } from './components/GuideNavigation'
import { PageHero, SiteFooter, SiteHeader, SkipLink } from './components/Layout'
import { GuideMarkdown } from './GuideMarkdown'
import { findGuide, GUIDE_DOCUMENTS } from './guide'
import { outlineMarkdown, type MarkdownSection } from './markdown'
import { AppLink, DOCS_PATH, GUIDE_PATH, guidePath } from './router'

interface GuidePageProps {
  readonly onNavigate: (path: string) => void
}

/**
 * The documentation landing page: the bundled guides as navigation cards, with
 * a separate panel for the standalone API reference. The page list is derived
 * from `GUIDE_DOCUMENTS`, so a later guide-only change adds one registry entry
 * and appears here without touching this component.
 */
export function GuideIndexPage({ onNavigate }: GuidePageProps) {
  useEffect(() => {
    document.title = 'Product guide · AttestBook'
  }, [])

  return (
    <div className="app-shell">
      <SkipLink href="#guide-content">Skip to the product guide</SkipLink>

      <SiteHeader section="Product guide" onNavigate={onNavigate} />

      <main className="page-main" id="main-content">
        <PageHero title="AttestBook product guide">
          <p>
            Short, task-focused guides for finding rulebooks, validating credentials and reading the
            public product API. Every page is public and bundled with the application.
          </p>
        </PageHero>

        <div className="page">
          <div className="guide-landing">
            <div className="guide-landing__main">
              <div id="guide-content" tabIndex={-1}>
                <h2 className="guide-section-title" id="guide-pages">
                  Product guides
                </h2>
                <ul className="guide-index link-cards" aria-labelledby="guide-pages">
                  {GUIDE_DOCUMENTS.map((guide) => (
                    <li key={guide.slug}>
                      <AppLink
                        className="link-card"
                        href={guidePath(guide.slug)}
                        onNavigate={onNavigate}
                      >
                        <h3>{guide.title}</h3>
                        <p className="guide-index__description">{guide.description}</p>
                      </AppLink>
                    </li>
                  ))}
                </ul>
              </div>
            </div>

            <aside className="guide-landing__aside" aria-labelledby="guide-api-reference">
              <div className="guide-reference">
                <p className="eyebrow">Reference</p>
                <h2 id="guide-api-reference">API reference</h2>
                <p className="guide-reference__detail">
                  Every operation and schema of the public product API, rendered from the canonical
                  OpenAPI contract. It is a separate reference page, not part of this guide.
                </p>
                <a className="btn btn-primary btn-md" href={DOCS_PATH}>
                  Open the API reference
                  <span aria-hidden="true"> ↗</span>
                </a>
              </div>
            </aside>
          </div>
        </div>
      </main>

      <SiteFooter onNavigate={onNavigate} />
    </div>
  )
}

interface GuideEntryPageProps extends GuidePageProps {
  readonly slug: string
}

/**
 * The long-page contents bar (DESIGN.md §12 Long page): one pill per `##`
 * section, in page order, sticky under the topbar.
 */
function GuideContents({ sections }: { readonly sections: readonly MarkdownSection[] }) {
  return (
    <nav className="page-toc" aria-label="On this page">
      <div className="container">
        <span className="page-toc-label">On this page:</span>
        {sections.map((section) => (
          <a key={section.id} href={`#${section.id}`}>
            {section.title}
          </a>
        ))}
      </div>
    </nav>
  )
}

/**
 * One bundled guide, or an explicit not-found view for a slug that no bundled
 * document answers. The guide is a long page: a contents bar under the hero,
 * then the sidebar and the article. The sidebar is the article navigation: it
 * lists every registered page, marks the current one with `aria-current`, and
 * keeps the separate API reference one full page load away. A missing page
 * never falls back to the catalog.
 */
export function GuideEntryPage({ slug, onNavigate }: GuideEntryPageProps) {
  const guide = findGuide(slug)
  const outline = useMemo(() => (guide === null ? null : outlineMarkdown(guide.markdown)), [guide])
  const contents = useMemo(
    () =>
      outline === null
        ? []
        : [...outline.sections.values()].filter((section) => section.level === 2),
    [outline],
  )

  useEffect(() => {
    document.title =
      guide === null ? 'Guide page not found · AttestBook' : `${guide.title} · AttestBook`
  }, [guide])

  // The article renders after the browser's own fragment scroll on load, so a
  // copied section link is resolved once the guide's headings exist. Section
  // ids are plain ASCII, so the fragment needs no decoding.
  useEffect(() => {
    if (outline !== null && window.location.hash.length > 1) {
      document.getElementById(window.location.hash.slice(1))?.scrollIntoView()
    }
  }, [outline])

  return (
    <div className="app-shell">
      <SkipLink href={guide === null ? '#main-content' : '#guide-content'}>
        Skip to the product guide
      </SkipLink>

      <SiteHeader section="Product guide" onNavigate={onNavigate} />

      <main className="page-main" id="main-content">
        <PageHero
          title={guide === null ? 'Guide page not found' : guide.title}
          alert={guide === null}
          {...(guide === null
            ? {
                actions: (
                  <AppLink
                    className="btn btn-lg btn-on-primary"
                    href={GUIDE_PATH}
                    onNavigate={onNavigate}
                  >
                    Back to the product guide
                  </AppLink>
                ),
              }
            : {})}
        >
          {guide === null ? (
            <p>
              No bundled product guide matches this address. The guide pages are fixed Markdown
              files shipped with the application, so a mistyped or removed slug has no page.
            </p>
          ) : (
            <p>{guide.description}</p>
          )}
        </PageHero>

        {contents.length === 0 ? null : <GuideContents sections={contents} />}

        <div className="page">
          <div className="guide-layout">
            <aside className="guide-sidebar">
              <GuideNavigation
                state={guide === null ? { kind: 'not-found' } : { kind: 'page', slug: guide.slug }}
                onNavigate={onNavigate}
              />
            </aside>

            {outline === null ? null : (
              <div className="guide-content">
                <div id="guide-content" tabIndex={-1}>
                  <GuideMarkdown outline={outline} onNavigate={onNavigate} />
                </div>
              </div>
            )}
          </div>
        </div>
      </main>

      <SiteFooter onNavigate={onNavigate} />
    </div>
  )
}
