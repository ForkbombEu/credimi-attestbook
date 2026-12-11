// Trusted List and LoTE autocomplete for the editor's List URL field (#167).
//
// The field stays a free-text input. While the author types under the
// "Trusted List or LoTE" model, a debounced same-origin search offers published
// AttestBook references, the author's own saved draft references and the
// configured Credimi Publisher test catalog. The drop-down is an ARIA combobox
// and listbox: Arrow keys move the active option, Enter selects it, Escape
// dismisses it, and a pointer press selects it. Typing, opening, loading or
// dismissing never changes the draft; only an explicit selection writes the
// value and its list kind, and the author can always save a typed URL instead.

import { useEffect, useId, useState, type KeyboardEvent } from 'react'

import type { EditorApi } from '../api'
import { isAbortError } from '../api'
import type { PublisherSuggestionStatus, TrustListSuggestion } from '../types'
import { trustListSuggestionKindLabel, trustListSuggestionSourceLabel } from '../trust-authority'

/** Debounce before a typed query reaches the suggestion endpoint. */
export const TRUST_LIST_SUGGESTION_DEBOUNCE_MS = 250

/** Server bound on `q`; a longer pasted URL is not worth a rejected request. */
const MAX_SUGGESTION_QUERY_LENGTH = 200

type SuggestionStatus = 'idle' | 'loading' | 'ready' | 'error'

interface TrustListSuggestionComboboxProps {
  readonly id: string
  readonly value: string
  readonly disabled: boolean
  readonly required: boolean
  readonly placeholder: string
  readonly describedBy?: string
  readonly invalid: boolean
  /** The editor client; only its same-origin suggestion read is used. */
  readonly api: Pick<EditorApi, 'listTrustListSuggestions'>
  /** Updates the free-text value only. Never changes the list kind. */
  readonly onChange: (value: string) => void
  /** Writes the selected URL and its list kind; called only on a real choice. */
  readonly onSelect: (suggestion: TrustListSuggestion) => void
}

export function TrustListSuggestionCombobox({
  id,
  value,
  disabled,
  required,
  placeholder,
  describedBy,
  invalid,
  api,
  onChange,
  onSelect,
}: TrustListSuggestionComboboxProps) {
  const fieldId = useId()
  const prefix = `trust-list-suggestions-${fieldId.replaceAll(':', '')}`
  const listboxId = `${prefix}-listbox`
  const instructionsId = `${prefix}-instructions`
  const [open, setOpen] = useState(false)
  const [status, setStatus] = useState<SuggestionStatus>('idle')
  const [suggestions, setSuggestions] = useState<readonly TrustListSuggestion[]>([])
  const [publisherStatus, setPublisherStatus] = useState<PublisherSuggestionStatus | null>(null)
  const [activeIndex, setActiveIndex] = useState(-1)
  const publisherUnavailable = publisherStatus === 'unavailable'
  const publisherNotConfigured = publisherStatus === 'not_configured'

  const describedByIds = [describedBy, instructionsId].filter(
    (candidate): candidate is string => candidate !== undefined && candidate !== '',
  )

  // Debounced search. Every value change or model switch aborts the previous
  // request and marks it inactive, so a late answer can never replace the
  // suggestions for a newer query.
  useEffect(() => {
    const query = value.trim()
    if (!open || disabled || query === '') {
      setSuggestions([])
      setStatus('idle')
      setActiveIndex(-1)
      return
    }
    if (query.length > MAX_SUGGESTION_QUERY_LENGTH) {
      // The endpoint rejects an oversized q with 400; keep the typed URL and
      // do not turn a long manual value into a misleading network error.
      setSuggestions([])
      setStatus('idle')
      setActiveIndex(-1)
      setOpen(false)
      return
    }
    let active = true
    const controller = new AbortController()
    setStatus('loading')
    setSuggestions([])
    setActiveIndex(-1)
    const timer = window.setTimeout(() => {
      api
        .listTrustListSuggestions(query, controller.signal)
        .then((result) => {
          if (!active) {
            return
          }
          setSuggestions(result.suggestions)
          setPublisherStatus(result.publisherStatus)
          setStatus('ready')
        })
        .catch((error: unknown) => {
          if (!active || isAbortError(error)) {
            return
          }
          setSuggestions([])
          setPublisherStatus(null)
          setStatus('error')
        })
    }, TRUST_LIST_SUGGESTION_DEBOUNCE_MS)
    return () => {
      active = false
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [api, disabled, open, value])

  useEffect(() => {
    if (!open || activeIndex < 0) {
      return
    }
    const option = document.getElementById(`${listboxId}-option-${activeIndex}`)
    option?.scrollIntoView?.({ block: 'nearest' })
  }, [activeIndex, listboxId, open])

  const close = () => {
    setOpen(false)
    setSuggestions([])
    setStatus('idle')
    setActiveIndex(-1)
  }

  const select = (suggestion: TrustListSuggestion) => {
    onSelect(suggestion)
    close()
  }

  const handleChange = (next: string) => {
    onChange(next)
    if (next.trim() === '') {
      close()
      return
    }
    setOpen(true)
    setActiveIndex(-1)
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      if (!open) {
        if (value.trim() !== '') {
          setOpen(true)
        }
        return
      }
      if (suggestions.length === 0) {
        return
      }
      setActiveIndex((current) => (current < 0 ? 0 : (current + 1) % suggestions.length))
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      if (!open) {
        if (value.trim() !== '') {
          setOpen(true)
        }
        return
      }
      if (suggestions.length === 0) {
        return
      }
      setActiveIndex((current) =>
        current < 0
          ? suggestions.length - 1
          : (current - 1 + suggestions.length) % suggestions.length,
      )
      return
    }
    if (event.key === 'Enter') {
      if (open && activeIndex >= 0) {
        const suggestion = suggestions[activeIndex]
        if (suggestion !== undefined) {
          // The form treats Enter on the input as "save trust authority"; a
          // highlighted option is the explicit choice instead.
          event.preventDefault()
          event.stopPropagation()
          select(suggestion)
        }
      }
      return
    }
    if (event.key === 'Escape' && open) {
      event.preventDefault()
      event.stopPropagation()
      close()
      return
    }
    if (event.key === 'Tab') {
      close()
    }
  }

  const activeOptionId =
    open && activeIndex >= 0 && suggestions[activeIndex] !== undefined
      ? `${listboxId}-option-${activeIndex}`
      : undefined

  return (
    <div className="trust-list-suggestion-field">
      <div className="trust-list-suggestion-field__control">
        <input
          id={id}
          name="trust-authority-list-url"
          // The ARIA combobox pattern: the input owns the listbox and points at
          // the active option while the author moves through the results.
          role="combobox"
          aria-expanded={open}
          aria-controls={open ? listboxId : undefined}
          aria-autocomplete="list"
          aria-activedescendant={activeOptionId}
          aria-describedby={describedByIds.length === 0 ? undefined : describedByIds.join(' ')}
          aria-invalid={invalid}
          value={value}
          onChange={(event) => handleChange(event.target.value)}
          onKeyDown={handleKeyDown}
          onBlur={() => setOpen(false)}
          placeholder={placeholder}
          autoComplete="off"
          spellCheck={false}
          required={required}
          disabled={disabled}
        />
        {open ? (
          <div className="trust-list-suggestions">
            <ul
              className="trust-list-suggestions__list"
              id={listboxId}
              role="listbox"
              aria-label="Trusted List and LoTE suggestions"
            >
              {suggestions.map((suggestion, index) => (
                <li
                  key={`${suggestion.source}-${suggestion.kind}-${suggestion.url}`}
                  id={`${listboxId}-option-${index}`}
                  role="option"
                  aria-selected={index === activeIndex}
                  className={
                    index === activeIndex
                      ? 'trust-list-suggestion trust-list-suggestion--active'
                      : 'trust-list-suggestion'
                  }
                  onPointerDown={(event) => {
                    // Keep focus on the input: the option is not a tab stop
                    // and a blur would close the list before the press landed.
                    event.preventDefault()
                    select(suggestion)
                  }}
                >
                  <span className="trust-list-suggestion__label">{suggestion.label}</span>
                  <span className="trust-list-suggestion__meta">
                    <span>{trustListSuggestionKindLabel(suggestion.kind)}</span>
                    <span aria-hidden="true"> · </span>
                    <span>{trustListSuggestionSourceLabel(suggestion)}</span>
                  </span>
                </li>
              ))}
            </ul>
            <p className="trust-list-suggestions__status" role="status">
              {status === 'loading'
                ? publisherNotConfigured
                  ? 'Searching AttestBook suggestions…'
                  : 'Searching AttestBook and Credimi Publisher suggestions…'
                : status === 'error'
                  ? 'Suggestions are unavailable. Your typed URL is kept.'
                  : status === 'ready' && suggestions.length === 0
                    ? 'No matching suggestions. Keep typing to enter the URL directly.'
                    : null}
            </p>
            {status === 'ready' && suggestions.length > 0 && publisherUnavailable ? (
              <p className="trust-list-suggestions__note">
                The Credimi Publisher catalog is unavailable; showing AttestBook references only.
              </p>
            ) : null}
            {status === 'ready' && suggestions.length > 0 && publisherNotConfigured ? (
              <p className="trust-list-suggestions__note">
                The Credimi Publisher catalog is not configured; showing AttestBook references only.
              </p>
            ) : null}
          </div>
        ) : null}
      </div>
      <p className="sr-only" id={instructionsId}>
        Start typing for published AttestBook and Credimi Publisher suggestions. Use the arrow keys
        to review them, Enter to choose one, or Escape to keep your typed URL. Choosing a suggestion
        fills its exact URL and list kind.
      </p>
    </div>
  )
}
