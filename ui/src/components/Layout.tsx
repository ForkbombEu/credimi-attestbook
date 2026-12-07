import { useState, type ReactNode } from 'react'

import { currentPath, loginPath } from '../auth'
import {
  AppLink,
  CAPTURES_PATH,
  CATALOG_PATH,
  DOCS_PATH,
  GUIDE_PATH,
  PLAYGROUND_PATH,
} from '../router'
import { useSession } from '../session'

const CREDIMI_URL = 'https://credimi.io'
const FORKBOMB_URL = 'https://forkbomb.solutions/'
const REPOSITORY_URL = 'https://github.com/ForkbombEu/credimi-attestbook'

export function SkipLink({
  href,
  children,
}: {
  readonly href: string
  readonly children: ReactNode
}) {
  return (
    <a className="skip-link" href={href}>
      {children}
    </a>
  )
}

/**
 * The fixed Credimi Extras banner (DESIGN.md §13). The top strip sits above the
 * topbar; the footer strip closes the indigo footer. Only the trailing word or
 * wordmark is a link.
 */
function CredimiExtrasBanner({ variant }: { readonly variant?: 'footer' }) {
  const footer = variant === 'footer'
  const content = (
    <p>
      {footer ? null : (
        <img
          className="credimi-banner__mark"
          src="/brand/logos/credimi_logo.svg"
          alt=""
          width={16}
          height={16}
        />
      )}
      This app is part of <strong>Credimi Extras</strong>. Automate all your EUDI testing with{' '}
      {footer ? (
        <a href={CREDIMI_URL} target="_blank" rel="noopener noreferrer">
          <img
            className="credimi-banner__wordmark"
            src="/brand/logos/credimi_logo-transp_white.svg"
            alt="Credimi"
            width={77}
            height={16}
          />
        </a>
      ) : (
        <a href={CREDIMI_URL} target="_blank" rel="noopener noreferrer">
          Credimi
        </a>
      )}
    </p>
  )

  if (footer) {
    return <div className="credimi-banner credimi-banner--footer">{content}</div>
  }
  return (
    <aside className="credimi-banner" aria-label="Credimi Extras">
      {content}
    </aside>
  )
}

interface SiteHeaderProps {
  /** The current view; it selects the navigation item marked `aria-current`. */
  readonly section: string
  readonly onNavigate: (path: string) => void
}

/**
 * Session controls in the shared footer (issue #90). An anonymous visitor gets
 * a sign-in link that preserves the current path; an authenticated
 * administrator sees the provider identity and a sign-out action. The session
 * endpoint is authoritative, so a missing or expired cookie renders anonymous
 * instead of claiming an identity.
 */
function SessionControls({
  onNavigate,
  showLoginLink,
}: {
  readonly onNavigate: (path: string) => void
  readonly showLoginLink: boolean
}) {
  const session = useSession()
  const [signingOut, setSigningOut] = useState(false)
  const [signOutError, setSignOutError] = useState<string | null>(null)

  if (session.status === 'loading') {
    // The login page renders its own session status in the card; elsewhere the
    // footer says what it is waiting for.
    return showLoginLink ? (
      <div className="site-session" role="group" aria-label="Administrator session">
        <span className="site-session__status">Checking session…</span>
      </div>
    ) : null
  }

  if (session.status === 'authenticated' && session.session !== null) {
    const providerName = session.session.provider.name
    const handleSignOut = async () => {
      if (signingOut) {
        return
      }
      setSignOutError(null)
      setSigningOut(true)
      try {
        await session.signOut()
      } catch {
        setSignOutError('Sign-out failed.')
      } finally {
        setSigningOut(false)
      }
    }

    return (
      <div className="site-session" role="group" aria-label="Administrator session">
        <span className="site-session__identity" title={`Signed in as ${providerName}`}>
          <span className="site-session__label">Signed in:</span>
          <span className="site-session__provider">{providerName}</span>
        </span>
        <button
          className="btn btn-outline btn-sm"
          type="button"
          disabled={signingOut}
          onClick={() => {
            void handleSignOut()
          }}
        >
          {signingOut ? 'Signing out…' : 'Log out'}
        </button>
        {signOutError === null ? null : (
          <span className="site-session__error" role="alert">
            {signOutError}
          </span>
        )}
      </div>
    )
  }

  if (!showLoginLink) {
    return null
  }

  return (
    <div className="site-session" role="group" aria-label="Administrator session">
      <AppLink
        className="btn btn-outline btn-sm"
        href={loginPath(currentPath())}
        onNavigate={onNavigate}
      >
        Log in
      </AppLink>
    </div>
  )
}

/**
 * The shared header with the product views. `section` names the current view
 * and only selects the navigation item marked `aria-current`.
 *
 * The product guide is an in-app view, so `Guides` uses the client router and
 * carries `aria-current` on its routes. The API docs are a separate server
 * document at `/docs`, so that item is an ordinary anchor with a full page
 * load, styled like the other items (issue #131).
 */
export function SiteHeader({ section, onNavigate }: SiteHeaderProps) {
  return (
    <>
      <CredimiExtrasBanner />
      <header className="site-header">
        <div className="site-header__inner">
          {/* DESIGN.md §8 topbar identity: the 32px Credimi mark with the product
              title; neither wordmark appears in the topbar. */}
          <AppLink className="topbar-brand" href={CATALOG_PATH} onNavigate={onNavigate}>
            <img
              className="topbar-logo"
              src="/brand/logos/credimi_logo.svg"
              alt="Credimi"
              width={32}
              height={32}
            />
            <span className="topbar-project-title">AttestBook</span>
          </AppLink>
          <nav className="site-nav" aria-label="Primary">
            <AppLink
              href={CATALOG_PATH}
              onNavigate={onNavigate}
              {...(section === 'Rulebook catalog' || section === 'Rulebook detail'
                ? { 'aria-current': 'page' as const }
                : {})}
            >
              Catalog
            </AppLink>
            <AppLink
              href={PLAYGROUND_PATH}
              onNavigate={onNavigate}
              {...(section === 'Credential playground' ? { 'aria-current': 'page' as const } : {})}
            >
              Validation playground
            </AppLink>
            <AppLink
              href={CAPTURES_PATH}
              onNavigate={onNavigate}
              {...(section === 'Capture explorer' || section === 'Capture detail'
                ? { 'aria-current': 'page' as const }
                : {})}
            >
              Capture explorer
            </AppLink>
            <AppLink
              href={GUIDE_PATH}
              onNavigate={onNavigate}
              {...(section === 'Product guide' ? { 'aria-current': 'page' as const } : {})}
            >
              Guides
            </AppLink>
            <a href={DOCS_PATH}>API docs</a>
          </nav>
        </div>
      </header>
    </>
  )
}

/** One flow card of a landing page's hero: its input, its check or its output. */
export interface HeroFlowStep {
  readonly title: string
  /** Formats, protocols or standards, joined by ` · `. */
  readonly detail: string
  /** The 24px Lucide glyph's children, drawn on the 24×24 grid. */
  readonly icon: ReactNode
  /** Tints the icon tile and the detail in a role's colours; lavender and indigo without. */
  readonly role?: 'wallet' | 'issuer' | 'verifier' | 'credential'
}

/** One labelled fact of the hero's fact strip. */
export interface HeroFact {
  readonly term: string
  readonly value: ReactNode
}

/**
 * The page title band every view opens with (DESIGN.md §8): the indigo hero
 * band carrying the page's only `h1` and its description, then the page's
 * actions (`.btn-on-primary` first, `.btn-outline-on-primary` second) and an
 * optional meta line. A landing page adds the flow cards on the right and the
 * fact strip under both. Navigation lives in the topbar only. A view whose
 * whole content is a state (a not-found address) passes `alert` so the intro
 * itself is announced.
 */
export function PageHero({
  title,
  badge,
  alert = false,
  actions,
  meta,
  flow,
  facts,
  children,
}: {
  readonly title: ReactNode
  /** A status chip set right beside the title. */
  readonly badge?: ReactNode
  readonly alert?: boolean
  /** One or two `lg` buttons, the main action first. */
  readonly actions?: ReactNode
  /** The 13px line under the actions: owner, versions, last update. */
  readonly meta?: ReactNode
  readonly flow?: readonly HeroFlowStep[]
  readonly facts?: readonly HeroFact[]
  readonly children?: ReactNode
}) {
  // A `header` cannot take the alert role, so an announced intro is a `div`.
  const Intro = alert ? 'div' : 'header'
  const intro = (
    <>
      <Intro className="section-intro" {...(alert ? { role: 'alert' } : {})}>
        <div className="section-intro-heading">
          <h1 className="section-intro-title" id="page-title">
            {title}
          </h1>
          {badge}
        </div>
        {children === undefined || children === null ? null : (
          <div className="section-intro-description">{children}</div>
        )}
      </Intro>
      {actions === undefined ? null : <div className="action-row">{actions}</div>}
      {meta === undefined ? null : <p className="hero-meta">{meta}</p>}
    </>
  )
  return (
    <section className="hero-band" aria-labelledby="page-title">
      <div className="hero-inner">
        {flow === undefined ? (
          intro
        ) : (
          <div className="hero-grid">
            <div>{intro}</div>
            <ol className="hero-flow" aria-label="How it works">
              {flow.map((step) => (
                <li
                  key={step.title}
                  {...(step.role === undefined ? {} : { className: `hero-flow-${step.role}` })}
                >
                  <span className="hero-flow-icon" aria-hidden="true">
                    <svg
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={2}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      focusable="false"
                    >
                      {step.icon}
                    </svg>
                  </span>
                  <div>
                    <p className="hero-flow-title">{step.title}</p>
                    <p className="hero-flow-detail">{step.detail}</p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        )}
        {facts === undefined ? null : (
          <dl className="hero-facts">
            {facts.map((fact) => (
              <div key={fact.term}>
                <dt>{fact.term}</dt>
                <dd>{fact.value}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>
    </section>
  )
}

/**
 * The indigo footer: the product disclaimer beside the source-repository link
 * and the administrator session controls, then the two translucent sub-bars of
 * DESIGN.md §8 — the ForkBomb attribution, then the Credimi Extras strip.
 */
export function SiteFooter({
  onNavigate,
  showLoginLink = true,
}: {
  readonly onNavigate: (path: string) => void
  /** The login page hides the anonymous sign-in link that would target itself. */
  readonly showLoginLink?: boolean
}) {
  return (
    <footer className="site-footer">
      <div className="site-footer__inner">
        <div className="site-footer__about">
          <img
            className="site-footer__logo"
            src="/brand/logos/credimi_logo_negative.svg"
            alt="Credimi"
            width={32}
            height={32}
          />
          <p>
            Structural credential validation runs per credential against a pinned rulebook version.
            AttestBook does not test or claim trust, interoperability or standards conformance.
          </p>
        </div>
        <div className="site-footer__aside">
          <nav className="site-footer__repository" aria-label="Project links">
            <a href={REPOSITORY_URL} target="_blank" rel="noopener noreferrer">
              GitHub repository
            </a>
          </nav>
          <SessionControls onNavigate={onNavigate} showLoginLink={showLoginLink} />
        </div>
      </div>
      <div className="footer-sub-bar site-footer__attribution">
        <p>
          Proudly developed by{' '}
          <a href={FORKBOMB_URL} target="_blank" rel="noopener noreferrer">
            ForkBomb BV
          </a>
        </p>
      </div>
      <CredimiExtrasBanner variant="footer" />
    </footer>
  )
}
