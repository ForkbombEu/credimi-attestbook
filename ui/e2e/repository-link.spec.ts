// The public site links its source repository from the shared footer on every
// product page, and from the standalone API reference's own navigation
// (issue #166). The link must carry the same external-link contract as the
// rest of the chrome, stay visible on a phone, and be reachable from the
// keyboard.

import { expect, test, type Locator, type Page } from '@playwright/test'

const REPOSITORY_URL = 'https://github.com/ForkbombEu/credimi-attestbook'
const PUBLIC_ROUTES = ['/', '/guide', '/playground'] as const

function repositoryLink(page: Page): Locator {
  return page.getByRole('link', { name: 'GitHub repository', exact: true })
}

async function expectRepositoryLink(page: Page): Promise<Locator> {
  const link = repositoryLink(page)
  await expect(link).toBeVisible()
  await expect(link).toHaveAccessibleName('GitHub repository')
  await expect(link).toHaveAttribute('href', REPOSITORY_URL)
  await expect(link).toHaveAttribute('target', '_blank')
  const rel = await link.getAttribute('rel')
  expect(rel).toContain('noopener')
  expect(rel).toContain('noreferrer')
  return link
}

/** Presses Tab until the target has focus, so the link's tab order is tested. */
async function tabTo(page: Page, target: Locator, maxPresses = 250): Promise<void> {
  for (let press = 0; press < maxPresses; press += 1) {
    await page.keyboard.press('Tab')
    if (await target.evaluate((element) => element === document.activeElement)) {
      return
    }
  }
  await expect(target).toBeFocused()
}

async function openRulebook(page: Page): Promise<void> {
  await page.goto('/')
  await page.getByRole('link', { name: 'PID Rulebook' }).click()
  await expect(page.getByRole('heading', { name: 'PID Rulebook', level: 1 })).toBeVisible()
}

test.describe('repository link in the shared footer', () => {
  for (const path of PUBLIC_ROUTES) {
    test(`is visible and correct on ${path}`, async ({ page }) => {
      await page.goto(path)
      await expectRepositoryLink(page)
    })
  }

  test('is visible and correct on a rulebook page', async ({ page }) => {
    await openRulebook(page)
    await expectRepositoryLink(page)
  })

  test('is keyboard reachable on every public page at desktop width', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 })

    for (const path of PUBLIC_ROUTES) {
      await page.goto(path)
      const link = await expectRepositoryLink(page)
      await tabTo(page, link)
      await expect(link).toBeFocused()
    }

    await openRulebook(page)
    const rulebookLink = await expectRepositoryLink(page)
    await tabTo(page, rulebookLink)
    await expect(rulebookLink).toBeFocused()
  })

  test('stays visible and keyboard reachable at 390 px', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })

    for (const path of PUBLIC_ROUTES) {
      await page.goto(path)
      const link = await expectRepositoryLink(page)
      await tabTo(page, link)
      await expect(link).toBeFocused()
      await expect(link).toBeInViewport()
    }

    await openRulebook(page)
    const rulebookLink = await expectRepositoryLink(page)
    await tabTo(page, rulebookLink)
    await expect(rulebookLink).toBeFocused()
    await expect(rulebookLink).toBeInViewport()
  })
})

test.describe('repository link on the standalone API reference', () => {
  test('sits in its own documentation navigation', async ({ page }) => {
    await page.goto('/docs')

    const documentation = page.getByRole('navigation', { name: 'Documentation' })
    const link = documentation.getByRole('link', { name: 'GitHub repository', exact: true })
    await expect(link).toBeVisible()
    await expect(link).toHaveAttribute('href', REPOSITORY_URL)
    await expect(link).toHaveAttribute('target', '_blank')
    const rel = await link.getAttribute('rel')
    expect(rel).toContain('noopener')
    expect(rel).toContain('noreferrer')
  })

  test('stays visible and keyboard reachable at 390 px', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/docs')
    await expect(page.getByRole('heading', { name: 'AttestBook product API' })).toBeVisible()

    const link = repositoryLink(page)
    await expect(link).toBeVisible()
    await tabTo(page, link)
    await expect(link).toBeFocused()
    await expect(link).toBeInViewport()
  })
})
