import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, test, vi } from 'vitest'

import type { AdminSession, AuthApi } from '../auth'
import { SessionProvider } from '../session'
import { expectNoA11yViolations } from '../test/a11y'
import { SiteFooter, SiteHeader } from './Layout'

const noop = () => {}

const PROVIDER = {
  id: 'provider-admin',
  name: 'E2E Administrator',
  createdAt: '2026-01-01T00:00:00.000Z',
}
const SESSION: AdminSession = {
  provider: PROVIDER,
  expiresAt: '2026-07-01T08:00:00.000Z',
  csrfToken: 'csrf-token-value',
}

function fakeApi(overrides: Partial<AuthApi> = {}): AuthApi {
  return {
    getSession: async () => null,
    login: async () => SESSION,
    logout: async () => undefined,
    ...overrides,
  }
}

afterEach(() => {
  window.history.replaceState({}, '', '/')
})

describe('Credimi Extras chrome', () => {
  test('renders the top banner before the header and links only the trailing word', () => {
    render(<SiteHeader section="Rulebook catalog" onNavigate={noop} />)

    const strip = screen.getByRole('complementary', { name: 'Credimi Extras' })
    expect(strip.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      'This app is part of Credimi Extras. Automate all your EUDI testing with Credimi',
    )

    const links = within(strip).getAllByRole('link')
    expect(links).toHaveLength(1)
    const link = links[0]!
    expect(link).toHaveTextContent('Credimi')
    expect(link).toHaveAttribute('href', 'https://credimi.io')
    expect(link).toHaveAttribute('target', '_blank')
    expect(link.getAttribute('rel')).toContain('noopener')

    const header = screen.getByRole('banner')
    expect(strip.compareDocumentPosition(header) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // DESIGN.md §8: the topbar pairs the 32px mark with the product title,
    // never a wordmark, and the pair links home.
    const brand = within(header).getByRole('link', { name: /^Credimi\s*AttestBook$/ })
    expect(brand).toHaveAttribute('href', '/')
    expect(within(brand).getByRole('img', { name: 'Credimi' })).toHaveAttribute(
      'src',
      '/brand/logos/credimi_logo.svg',
    )
    expect(within(header).getByRole('link', { name: 'Catalog' })).toHaveAttribute(
      'aria-current',
      'page',
    )
  })

  test('closes the footer with the ForkBomb attribution, then the Credimi Extras strip', () => {
    render(<SiteFooter onNavigate={noop} />)

    const footer = screen.getByRole('contentinfo')
    expect(footer).toHaveTextContent('AttestBook does not test or claim trust')

    const [repository, login, forkbomb, credimi, ...rest] = within(footer).getAllByRole('link')
    expect(rest).toHaveLength(0)

    // The source repository (issue #166): visible text, exact destination and
    // the shared external-link behaviour.
    expect(repository).toHaveAccessibleName('GitHub repository')
    expect(repository).toHaveAttribute('href', 'https://github.com/ForkbombEu/credimi-attestbook')
    expect(repository).toHaveAttribute('target', '_blank')
    expect(repository!.getAttribute('rel')).toContain('noopener')
    expect(repository!.getAttribute('rel')).toContain('noreferrer')

    expect(login).toHaveTextContent('Log in')

    expect(forkbomb).toHaveTextContent('ForkBomb BV')
    expect(forkbomb!.closest('p')).toHaveTextContent(/^Proudly developed by ForkBomb BV$/)
    expect(forkbomb).toHaveAttribute('href', 'https://forkbomb.solutions/')
    expect(forkbomb).toHaveAttribute('target', '_blank')
    expect(forkbomb!.getAttribute('rel')).toContain('noopener')

    expect(credimi).toHaveAccessibleName('Credimi')
    expect(credimi).toHaveAttribute('href', 'https://credimi.io')
    expect(credimi).toHaveAttribute('target', '_blank')
    expect(credimi!.getAttribute('rel')).toContain('noopener')
    expect(within(credimi!).getByRole('img')).toHaveAttribute(
      'src',
      '/brand/logos/credimi_logo-transp_white.svg',
    )
  })

  test('keeps the repository link keyboard reachable in the footer', async () => {
    const user = userEvent.setup()
    render(<SiteFooter onNavigate={noop} />)

    await user.tab()

    expect(screen.getByRole('link', { name: 'GitHub repository' })).toHaveFocus()
  })

  test('has no detectable accessibility violations', async () => {
    render(
      <>
        <SiteHeader section="Capture explorer" onNavigate={noop} />
        <main />
        <SiteFooter onNavigate={noop} />
      </>,
    )

    await expectNoA11yViolations(document.body)
  })
})

describe('documentation navigation in the shared topbar', () => {
  test('links to the in-app guides and the separate API docs', async () => {
    const user = userEvent.setup()
    const onNavigate = vi.fn()
    render(<SiteHeader section="Rulebook catalog" onNavigate={onNavigate} />)

    const guides = screen.getByRole('link', { name: 'Guides' })
    expect(guides).toHaveAttribute('href', '/guide')
    expect(guides).not.toHaveAttribute('aria-current')

    const reference = screen.getByRole('link', { name: 'API docs' })
    expect(reference).toHaveAttribute('href', '/docs')
    expect(reference).not.toHaveAttribute('aria-current')

    await user.click(guides)
    expect(onNavigate).toHaveBeenCalledWith('/guide')

    // `/docs` is a separate server document: the SPA router must not handle it.
    await user.click(reference)
    expect(onNavigate).toHaveBeenCalledTimes(1)
  })

  test('marks Guides current on product-guide views only', () => {
    const { rerender } = render(<SiteHeader section="Rulebook catalog" onNavigate={noop} />)

    expect(screen.getByRole('link', { name: 'Catalog' })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('link', { name: 'Guides' })).not.toHaveAttribute('aria-current')

    rerender(<SiteHeader section="Credential playground" onNavigate={noop} />)
    expect(screen.getByRole('link', { name: 'Guides' })).not.toHaveAttribute('aria-current')

    rerender(<SiteHeader section="Product guide" onNavigate={noop} />)
    expect(screen.getByRole('link', { name: 'Guides' })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('link', { name: 'Catalog' })).not.toHaveAttribute('aria-current')
  })
})

describe('administrator session in the footer', () => {
  test('links an anonymous visitor to sign in while preserving the current path', async () => {
    window.history.replaceState({}, '', '/playground')
    render(
      <SessionProvider api={fakeApi()}>
        <SiteHeader section="Credential playground" onNavigate={noop} />
        <SiteFooter onNavigate={noop} />
      </SessionProvider>,
    )

    const footer = screen.getByRole('contentinfo')
    await waitFor(() =>
      expect(within(footer).getByRole('link', { name: 'Log in' })).toHaveAttribute(
        'href',
        '/login?next=%2Fplayground',
      ),
    )
    // The topbar carries navigation only, not the session controls.
    expect(within(screen.getByRole('banner')).queryByRole('link', { name: 'Log in' })).toBeNull()
  })

  test('shows the authenticated provider identity and signs out', async () => {
    const user = userEvent.setup()
    const logout = vi.fn(async () => undefined)
    render(
      <SessionProvider api={fakeApi({ getSession: async () => SESSION, logout })}>
        <SiteFooter onNavigate={noop} />
      </SessionProvider>,
    )

    const footer = screen.getByRole('contentinfo')
    const identity = await within(footer).findByTitle('Signed in as E2E Administrator')
    expect(identity).toBeVisible()
    await user.click(within(footer).getByRole('button', { name: 'Log out' }))

    await waitFor(() => expect(within(footer).getByRole('link', { name: 'Log in' })).toBeVisible())
    expect(logout).toHaveBeenCalledTimes(1)
    expect(logout).toHaveBeenCalledWith('csrf-token-value')
    expect(screen.queryByText('E2E Administrator')).not.toBeInTheDocument()
  })

  test('the login page can hide the anonymous sign-in link', async () => {
    render(
      <SessionProvider api={fakeApi()}>
        <SiteFooter onNavigate={noop} showLoginLink={false} />
      </SessionProvider>,
    )

    await waitFor(() => expect(screen.queryByText('Checking session…')).not.toBeInTheDocument())
    expect(screen.queryByRole('link', { name: 'Log in' })).not.toBeInTheDocument()
  })
})
