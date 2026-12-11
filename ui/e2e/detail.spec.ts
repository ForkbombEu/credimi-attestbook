import { AxeBuilder } from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'

async function pidDetail(page: Page): Promise<string> {
  await page.goto('/')
  const link = page.getByRole('link', { name: 'PID Rulebook' })
  const href = await link.getAttribute('href')
  expect(href).not.toBeNull()
  return href!
}

test.describe('rulebook detail against the real API', () => {
  test('opens from the catalog and summarizes the rulebook, attestations and references', async ({
    page,
  }) => {
    await page.goto('/')
    await page.getByRole('link', { name: 'PID Rulebook' }).click()

    await expect(page).toHaveURL(/\/rulebooks\/[0-9a-f-]+$/)
    await expect(page.getByRole('heading', { name: 'PID Rulebook', level: 1 })).toBeVisible()

    // Status, provider, specification and source sit in the hero; there is no
    // separate metadata or provenance section.
    const hero = page.getByRole('region', { name: 'PID Rulebook', exact: true })
    await expect(hero).toContainText('Example Issuer')
    await expect(hero.locator('.badge--draft')).toHaveText('Draft')
    await expect(hero).toContainText('ts11@1.0.1')
    await expect(hero).toContainText('Last updated')
    await expect(
      hero.getByRole('link', { name: /https:\/\/issuer\.example\.org\/rulebooks\/pid/ }),
    ).toHaveAttribute('href', 'https://issuer.example.org/rulebooks/pid')
    await expect(page.getByRole('region', { name: 'Rulebook metadata' })).toHaveCount(0)
    await expect(page.getByRole('region', { name: 'Source provenance' })).toHaveCount(0)

    const attestations = page.getByRole('region', { name: 'Attestation types' })
    await expect(attestations).toContainText('Person Identification Data')
    await expect(attestations).toContainText('iso_18045_high')
    await expect(attestations).toContainText('cryptographic')
    await expect(attestations).toContainText('dc+sd-jwt')

    // Schema references live with their attestation type; there is no repeated section.
    await expect(page.getByRole('region', { name: 'Schema references' })).toHaveCount(0)
    const references = attestations
    await expect(
      references.getByRole('link', { name: /https:\/\/issuer\.example\.org\/schemas\/pid/ }),
    ).toHaveAttribute('href', 'https://issuer.example.org/schemas/pid')
    await expect(references).toContainText('sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=')
  })

  test('shows version history newest first with statuses, digests and exports', async ({
    page,
  }) => {
    await page.goto(await pidDetail(page))

    const versions = page.getByRole('region', { name: 'Version history' })
    await expect(versions).toContainText('1.1')
    await expect(versions).toContainText('1.0')
    await expect(versions).toContainText('Draft')
    await expect(versions).toContainText('Published')
    await expect(versions).toContainText('Latest')
    await expect(versions).toContainText('Not published')

    const exportLink = versions.getByRole('link', { name: 'Export version 1.0 snapshot' })
    await expect(exportLink).toHaveAttribute('href', /\/versions\/1\.0\/content$/)
    await expect(exportLink).toHaveAttribute('download', /rulebook-.*-1\.0\.json/)
  })

  test('reports rulebook-level compatibility as not tested', async ({ page }) => {
    await page.goto(await pidDetail(page))

    const compatibility = page.getByRole('region', { name: 'Standards compatibility' })
    await expect(compatibility).toContainText('Rulebook-level compatibility: not tested.')
    await expect(compatibility).toContainText('No rulebook-level compatibility result is recorded.')
    await expect(compatibility.getByRole('table')).toHaveCount(0)

    await compatibility.getByRole('link', { name: 'Validation playground' }).click()
    await expect(page).toHaveURL('/playground')
    const support = page.getByRole('region', { name: 'What this playground checks' })
    await expect(support).toContainText('Cryptographic verification')
    await expect(support).toContainText('Issuer and trust-policy validation')
    await expect(support).toContainText('Protocol conformance')
    await expect(support).toContainText('End-to-end interoperability')
    await expect(support.getByText('Not tested', { exact: true })).toHaveCount(2)
    await expect(support.getByText('Not applicable', { exact: true })).toHaveCount(2)
  })

  test('keeps a deep-linked detail page after a reload and returns to the catalog', async ({
    page,
  }) => {
    const detailUrl = await pidDetail(page)
    await page.goto(detailUrl)
    await expect(page.getByRole('heading', { name: 'PID Rulebook', level: 1 })).toBeVisible()

    await page.reload()
    await expect(page.getByRole('heading', { name: 'PID Rulebook', level: 1 })).toBeVisible()

    await page
      .getByRole('navigation', { name: 'Primary' })
      .getByRole('link', { name: 'Catalog' })
      .click()
    await expect(page).toHaveURL('/')
    await expect(page.getByRole('heading', { name: 'Rulebook catalog', level: 1 })).toBeVisible()
  })

  test('shows the not-found state for an unknown rulebook', async ({ page }) => {
    await page.goto('/rulebooks/00000000-0000-4000-8000-000000000000')

    const alert = page.getByRole('alert')
    await expect(alert).toContainText('Rulebook not found')
    await expect(alert).toContainText('No rulebook matches this address.')

    await page.getByRole('button', { name: 'Back to the catalog' }).click()
    await expect(page).toHaveURL('/')
    await expect(page.getByRole('heading', { name: 'Rulebook catalog', level: 1 })).toBeVisible()
  })

  test('shows a loading state and an API error that retries successfully', async ({ page }) => {
    const detailUrl = await pidDetail(page)

    await page.route('**/api/v1/rulebooks/*', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 350))
      await route.continue()
    })
    await page.goto(detailUrl)
    await expect(page.getByRole('status').first()).toContainText('Loading rulebook…')
    await expect(page.getByRole('heading', { name: 'PID Rulebook', level: 1 })).toBeVisible()
    await page.unroute('**/api/v1/rulebooks/*')

    await page.route('**/api/v1/rulebooks/*', async (route) => {
      await route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({
          error: {
            code: 'registry_unavailable',
            message: 'The rulebook registry is not configured on this server.',
          },
        }),
      })
    })
    await page.goto(detailUrl)

    const alert = page.getByRole('alert')
    await expect(alert).toContainText('The rulebook could not be loaded.')
    await expect(alert).toContainText('The rulebook registry is not configured on this server.')

    await page.unroute('**/api/v1/rulebooks/*')
    await page.getByRole('button', { name: 'Retry' }).click()
    await expect(page.getByRole('heading', { name: 'PID Rulebook', level: 1 })).toBeVisible()
  })

  test('downloads hosted schema references and links external ones anonymously', async ({
    page,
    request,
  }) => {
    await page.goto(await pidDetail(page))

    const references = page.getByRole('region', { name: 'Attestation types' })

    const externalLink = references.getByRole('link', {
      name: /https:\/\/issuer\.example\.org\/schemas\/pid/,
    })
    await expect(externalLink.first()).toHaveAttribute(
      'href',
      'https://issuer.example.org/schemas/pid',
    )

    const download = references
      .getByRole('link', { name: /Download the JSON Schema 2020-12 document for mso_mdoc/ })
      .first()
    const href = await download.getAttribute('href')
    expect(href).not.toBeNull()
    expect(href).toMatch(/\/api\/v1\/schema-documents\/[^/]+\/content$/)
    expect(await download.getAttribute('download')).toMatch(/^attestbook-json-schema-.*\.json$/)

    const response = await request.get(href!)
    expect(response.status()).toBe(200)
    expect(response.headers()['content-type']).toContain('application/schema+json')
    expect(response.headers()['content-digest']).toMatch(/^sha-256=:/)
    expect(response.headers()['cache-control']).toContain('immutable')
    expect(await response.json()).toMatchObject({ type: 'object', required: ['family_name'] })
  })

  test('inspects a previously published version with hosted and external references', async ({
    page,
  }) => {
    await page.goto(await pidDetail(page))

    await page.getByRole('button', { name: 'Inspect references for version 1.0' }).click()

    const panel = page.locator('.version-references')
    await expect(panel.getByRole('heading', { name: 'References in version 1.0' })).toBeVisible()
    await expect(panel.getByText(/Exact frozen version/)).toBeVisible()
    // The frozen snapshot's trust-authority declarations are shown read-only,
    // with the explicit ETSI list kind; they are declarations, not a trust
    // evaluation.
    await expect(panel.getByRole('heading', { name: 'Trust authorities', level: 5 })).toBeVisible()
    await expect(panel.getByText('List of Trusted Entities (ETSI TS 119 602)')).toBeVisible()
    await expect(panel.getByText('https://lists.example.org/pid-lote')).toBeVisible()
    await expect(panel.getByText(/does not fetch them/)).toBeVisible()
    await expect(
      panel
        .getByRole('link', { name: /Download the JSON Schema 2020-12 document for mso_mdoc/ })
        .first(),
    ).toHaveAttribute('href', /\/api\/v1\/schema-documents\/[^/]+\/content$/)
  })

  test('has no detectable accessibility violations', async ({ page }) => {
    await page.goto(await pidDetail(page))
    await expect(page.getByRole('heading', { name: 'PID Rulebook', level: 1 })).toBeVisible()
    await expect(page.getByRole('region', { name: 'Version history' })).toBeVisible()

    const results = await new AxeBuilder({ page }).analyze()
    expect(
      results.violations.map(
        (violation) =>
          `${violation.id}: ${violation.help} (${violation.nodes
            .map((node) => node.target.join(' '))
            .join(', ')})`,
      ),
    ).toEqual([])
  })
})

test('keeps every badge label inside its pill', async ({ page }) => {
  await page.goto(await pidDetail(page))
  await expect(page.locator('.badge').first()).toBeVisible()

  const overflowing = await page
    .locator('.badge')
    .evaluateAll((elements) =>
      elements
        .filter((element) => element.scrollHeight > element.clientHeight + 1)
        .map((element) => element.textContent),
    )
  expect(overflowing).toEqual([])
})

test.describe('responsive rulebook detail', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test('keeps the detail readable without horizontal scrolling', async ({ page }) => {
    await page.goto(await pidDetail(page))
    await expect(page.getByRole('heading', { name: 'PID Rulebook', level: 1 })).toBeVisible()
    await expect(page.getByRole('region', { name: 'Version history' })).toBeVisible()

    const hasHorizontalOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1,
    )
    expect(hasHorizontalOverflow).toBe(false)
  })
})
