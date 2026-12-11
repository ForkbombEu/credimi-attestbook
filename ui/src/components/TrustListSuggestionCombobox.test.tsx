// Component tests for the List URL autocomplete (#167).
//
// The field is a free-text combo box whose same-origin suggestion read is
// injected here, so every interaction is deterministic: keyboard and pointer
// selection, an empty result set, a failed request, a still-loading request and
// a stale answer that arrives after a newer query.

import { useState } from 'react'

import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, test, vi } from 'vitest'

import type { EditorApi } from '../api'
import type { TrustListSuggestion, TrustListSuggestionSearchResult } from '../types'
import { TrustListSuggestionCombobox } from './TrustListSuggestionCombobox'

type SuggestionApi = Pick<EditorApi, 'listTrustListSuggestions'>

const PUBLISHER_LOTE: TrustListSuggestion = {
  label: 'UAT Fixture JSON LoTE',
  url: 'https://publisher.example.org/lists/uat_fixture_json_lote/latest/lote.jades',
  kind: 'etsi_ts119602_lote',
  source: 'publisher',
  testSource: true,
  fixture: false,
}

const ATTESTBOOK_TL: TrustListSuggestion = {
  label: 'UAT EAA Trust Rulebook — EAA',
  url: 'https://uat.example.org/lists/eaa-trusted-list.xml',
  kind: 'etsi_ts119612_tl',
  source: 'published_rulebook',
  testSource: false,
  fixture: false,
  rulebookId: 'rulebook-1',
  rulebookName: 'UAT EAA Trust Rulebook',
}

const OWN_DRAFT_LOTE: TrustListSuggestion = {
  label: 'EAA (saved draft)',
  url: 'https://uat.example.org/lists/eaa-lote.jades',
  kind: 'etsi_ts119602_lote',
  source: 'own_draft',
  testSource: false,
  fixture: false,
}

interface Deferred<T> {
  readonly promise: Promise<T>
  readonly resolve: (value: T) => void
  readonly reject: (reason: unknown) => void
}

function deferred<T>(): Deferred<T> {
  let resolve: ((value: T) => void) | undefined
  let reject: ((reason: unknown) => void) | undefined
  const promise = new Promise<T>((settle, fail) => {
    resolve = settle
    reject = fail
  })
  return {
    promise,
    resolve: (value) => resolve?.(value),
    reject: (reason) => reject?.(reason),
  }
}

function result(suggestions: readonly TrustListSuggestion[]): TrustListSuggestionSearchResult {
  return { suggestions, publisherStatus: 'ok' }
}

function Harness({
  api,
  initialValue = '',
}: {
  readonly api: SuggestionApi
  readonly initialValue?: string
}) {
  const [value, setValue] = useState(initialValue)
  const [kind, setKind] = useState<'tl' | 'lote'>('tl')
  return (
    <>
      <label htmlFor="list-url">List URL</label>
      <TrustListSuggestionCombobox
        id="list-url"
        value={value}
        disabled={false}
        required
        placeholder="https://lists.example.org/lote.jws"
        invalid={false}
        api={api}
        onChange={setValue}
        onSelect={(suggestion) => {
          setValue(suggestion.url)
          setKind(suggestion.kind === 'etsi_ts119602_lote' ? 'lote' : 'tl')
        }}
      />
      <p data-testid="selection">{`${value}|${kind}`}</p>
    </>
  )
}

function apiReturning(search: TrustListSuggestionSearchResult) {
  return { listTrustListSuggestions: vi.fn(async () => search) }
}

describe('TrustListSuggestionCombobox', () => {
  test('debounces typing, shows name, list kind and source, and selects with the keyboard', async () => {
    const api = apiReturning(result([PUBLISHER_LOTE]))
    const user = userEvent.setup()
    render(<Harness api={api} />)

    const input = screen.getByLabelText('List URL')
    fireEvent.change(input, { target: { value: '  uat  ' } })
    input.focus()
    await waitFor(() => expect(api.listTrustListSuggestions).toHaveBeenCalledTimes(1))
    expect(api.listTrustListSuggestions).toHaveBeenCalledWith('uat', expect.any(AbortSignal))

    const option = await screen.findByRole('option', { name: /UAT Fixture JSON LoTE/ })
    expect(option).toHaveTextContent('List of Trusted Entities (ETSI TS 119 602)')
    expect(option).toHaveTextContent('Credimi Publisher · test catalog')
    // Opening the list is not a selection: the typed text is still the value.
    expect(screen.getByLabelText('List URL')).toHaveValue('  uat  ')

    await user.keyboard('{ArrowDown}{Enter}')
    expect(screen.getByTestId('selection')).toHaveTextContent(`${PUBLISHER_LOTE.url}|lote`)
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  })

  test('selects an AttestBook reference with a pointer press and its TS 119 612 kind', async () => {
    const api = apiReturning(result([ATTESTBOOK_TL, OWN_DRAFT_LOTE]))
    const user = userEvent.setup()
    render(<Harness api={api} />)

    await user.type(screen.getByLabelText('List URL'), 'eaa')
    const option = await screen.findByRole('option', { name: /UAT EAA Trust Rulebook/ })
    expect(option).toHaveTextContent('Trusted List (ETSI TS 119 612)')
    expect(option).toHaveTextContent('AttestBook · published rulebook')
    await user.click(option)

    expect(screen.getByTestId('selection')).toHaveTextContent(
      'https://uat.example.org/lists/eaa-trusted-list.xml|tl',
    )
  })

  test('dismisses with Escape or a blur and keeps the typed text and list kind', async () => {
    const api = apiReturning(result([PUBLISHER_LOTE]))
    const user = userEvent.setup()
    render(<Harness api={api} />)

    const input = screen.getByLabelText('List URL')
    await user.type(input, 'https://manual.example.org/list.xml')
    await screen.findByRole('listbox')
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    expect(input).toHaveValue('https://manual.example.org/list.xml')
    expect(screen.getByTestId('selection')).toHaveTextContent(
      'https://manual.example.org/list.xml|tl',
    )

    await user.type(input, 'x')
    await screen.findByRole('listbox')
    await user.tab()
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    expect(input).toHaveValue('https://manual.example.org/list.xmlx')
  })

  test('shows a readable empty state and keeps the typed text', async () => {
    const api = apiReturning(result([]))
    const user = userEvent.setup()
    render(<Harness api={api} />)

    const input = screen.getByLabelText('List URL')
    await user.type(input, 'no-such-list')
    expect(
      await screen.findByText('No matching suggestions. Keep typing to enter the URL directly.'),
    ).toBeVisible()
    expect(input).toHaveValue('no-such-list')
    expect(screen.queryByRole('option')).not.toBeInTheDocument()
    expect(screen.getByTestId('selection')).toHaveTextContent('no-such-list|tl')
  })

  test('words the Publisher status correctly when the catalog is not configured', async () => {
    const api = {
      listTrustListSuggestions: vi.fn(async () => ({
        suggestions: [ATTESTBOOK_TL],
        publisherStatus: 'not_configured' as const,
      })),
    }
    const user = userEvent.setup()
    render(<Harness api={api} />)

    await user.type(screen.getByLabelText('List URL'), 'eaa')
    expect(await screen.findByRole('option', { name: /UAT EAA Trust Rulebook/ })).toBeVisible()
    expect(screen.queryByText(/catalog is unavailable/)).not.toBeInTheDocument()
    expect(
      screen.getByText(
        'The Credimi Publisher catalog is not configured; showing AttestBook references only.',
      ),
    ).toBeVisible()
  })

  test('skips an oversized query and keeps the typed URL', async () => {
    const api = apiReturning(result([PUBLISHER_LOTE]))
    render(<Harness api={api} />)

    const input = screen.getByLabelText('List URL')
    const longUrl = `https://example.org/${'a'.repeat(200)}`
    fireEvent.change(input, { target: { value: longUrl } })
    await new Promise((resolve) => setTimeout(resolve, 400))

    expect(api.listTrustListSuggestions).not.toHaveBeenCalled()
    expect(input).toHaveValue(longUrl)
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    expect(screen.getByTestId('selection')).toHaveTextContent(`${longUrl}|tl`)
  })

  test('does not open an empty listbox on ArrowDown in an empty field', async () => {
    const api = apiReturning(result([PUBLISHER_LOTE]))
    render(<Harness api={api} />)

    fireEvent.keyDown(screen.getByLabelText('List URL'), { key: 'ArrowDown' })
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    expect(api.listTrustListSuggestions).not.toHaveBeenCalled()
  })

  test('keeps the typed URL when the suggestion request fails', async () => {
    const api = {
      listTrustListSuggestions: vi.fn(async () => {
        throw new Error('network down')
      }),
    }
    const user = userEvent.setup()
    render(<Harness api={api} />)

    const input = screen.getByLabelText('List URL')
    await user.type(input, 'https://manual.example.org/list.xml')
    expect(
      await screen.findByText('Suggestions are unavailable. Your typed URL is kept.'),
    ).toBeVisible()
    expect(input).toHaveValue('https://manual.example.org/list.xml')
    expect(screen.getByTestId('selection')).toHaveTextContent(
      'https://manual.example.org/list.xml|tl',
    )
  })

  test('shows a readable loading state until the response arrives', async () => {
    const pending = deferred<TrustListSuggestionSearchResult>()
    const api = { listTrustListSuggestions: vi.fn(() => pending.promise) }
    const user = userEvent.setup()
    render(<Harness api={api} />)

    await user.type(screen.getByLabelText('List URL'), 'uat')
    expect(
      await screen.findByText('Searching AttestBook and Credimi Publisher suggestions…'),
    ).toBeVisible()

    pending.resolve(result([PUBLISHER_LOTE]))
    expect(await screen.findByRole('option', { name: /UAT Fixture JSON LoTE/ })).toBeVisible()
  })

  test('ignores a stale answer after the author types a newer query', async () => {
    const older = deferred<TrustListSuggestionSearchResult>()
    const newer = deferred<TrustListSuggestionSearchResult>()
    const api = {
      listTrustListSuggestions: vi.fn((query: string) =>
        query === 'older' ? older.promise : newer.promise,
      ),
    }
    const user = userEvent.setup()
    render(<Harness api={api} />)

    const input = screen.getByLabelText('List URL')
    await user.type(input, 'older')
    await waitFor(() =>
      expect(api.listTrustListSuggestions).toHaveBeenCalledWith('older', expect.any(AbortSignal)),
    )
    await user.clear(input)
    await user.type(input, 'newer')
    await waitFor(() =>
      expect(api.listTrustListSuggestions).toHaveBeenCalledWith('newer', expect.any(AbortSignal)),
    )

    newer.resolve(result([OWN_DRAFT_LOTE]))
    expect(await screen.findByRole('option', { name: /EAA \(saved draft\)/ })).toBeVisible()

    older.resolve(result([PUBLISHER_LOTE]))
    await waitFor(() => expect(screen.queryByText('UAT Fixture JSON LoTE')).not.toBeInTheDocument())
    expect(screen.getByRole('option', { name: /EAA \(saved draft\)/ })).toBeVisible()
  })

  test('aborts the in-flight search when the field unmounts on a model switch', async () => {
    const pending = deferred<TrustListSuggestionSearchResult>()
    const api = {
      listTrustListSuggestions: vi.fn((_query: string, _signal?: AbortSignal) => pending.promise),
    }
    const user = userEvent.setup()
    const { unmount } = render(<Harness api={api} />)

    await user.type(screen.getByLabelText('List URL'), 'uat')
    await waitFor(() => expect(api.listTrustListSuggestions).toHaveBeenCalledTimes(1))
    const signal = api.listTrustListSuggestions.mock.calls[0]?.[1] as AbortSignal
    expect(signal.aborted).toBe(false)

    unmount()
    expect(signal.aborted).toBe(true)
  })

  test('does not select anything on Enter when no result has been highlighted', async () => {
    const api = apiReturning(result([PUBLISHER_LOTE]))
    const user = userEvent.setup()
    render(<Harness api={api} />)

    await user.type(screen.getByLabelText('List URL'), 'uat')
    await screen.findByRole('option', { name: /UAT Fixture JSON LoTE/ })
    await user.keyboard('{Enter}')
    expect(screen.getByTestId('selection')).toHaveTextContent('uat|tl')
  })
})
