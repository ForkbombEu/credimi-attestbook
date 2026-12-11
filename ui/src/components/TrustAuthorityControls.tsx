// Trust-authority controls for the rulebook draft editor (#164).
//
// Each attestation type lists the trust-authority declarations the typed draft
// API stores. A declaration names how the attestation type identifies its
// trusted issuers; it is product-authored reference data, so the editor never
// fetches a value and never presents it as issuer validation or an approved
// list. The List URL field offers the separate autocomplete slice (#167) for
// the "Trusted List or LoTE" model only; the two other models keep their plain
// typed entry control.

import { useId, useState } from 'react'

import type { EditorApi } from '../api'
import {
  addTrustAuthority,
  EMPTY_TRUST_AUTHORITY,
  removeTrustAuthority,
  replaceTrustAuthority,
  TRUST_AUTHORITY_FRAMEWORK_TYPES,
  trustAuthorityDraft,
  trustAuthorityFindings,
  trustAuthorityListKindForSuggestion,
  trustAuthorityModelLabel,
  trustAuthorityRows,
  trustAuthorityTypeLabel,
  trustAuthorityValueLabel,
  validateTrustAuthorityDraft,
  type TrustAuthorityDraft,
} from '../trust-authority'
import type {
  DraftAttestation,
  DraftDiagnostic,
  DraftTrustAuthority,
  TrustListSuggestion,
} from '../types'
import { Alert } from './Alert'
import { TrustListSuggestionCombobox } from './TrustListSuggestionCombobox'

interface TrustAuthorityControlsProps {
  readonly attestation: DraftAttestation
  readonly attestationIndex: number
  readonly documentText: string
  readonly disabled: boolean
  /** Live validation findings; server errors are surfaced by row. */
  readonly diagnostics: readonly DraftDiagnostic[]
  /** Editor client used only for the same-origin suggestion read (#167). */
  readonly api: EditorApi
  readonly onDocumentChange: (text: string) => void
}

interface TrustAuthorityFormProps {
  readonly initial: TrustAuthorityDraft | null
  /** The other declarations of this attestation, for duplicate detection. */
  readonly others: readonly TrustAuthorityDraft[]
  /** Server findings for the declaration being edited, if any. */
  readonly serverFindings: readonly DraftDiagnostic[]
  readonly disabled: boolean
  readonly api: EditorApi
  readonly onSave: (authority: DraftTrustAuthority) => void
  readonly onCancel: () => void
}

function valueHint(frameworkType: TrustAuthorityDraft['frameworkType']): string {
  if (frameworkType === 'etsi_tl') {
    return 'The List URL is stored exactly as written. AttestBook does not fetch it or check that the list approves an issuer.'
  }
  if (frameworkType === 'aki') {
    return 'The X.509 Authority Key Identifier as base64url: A–Z, a–z, 0–9, hyphen and underscore, with optional "=" padding.'
  }
  return 'An absolute https Entity Identifier with a host, stored exactly as written. Query and fragment components are not allowed.'
}

function valuePlaceholder(frameworkType: TrustAuthorityDraft['frameworkType']): string {
  if (frameworkType === 'etsi_tl') {
    return 'https://lists.example.org/lote.jws'
  }
  if (frameworkType === 'aki') {
    return 'AAECAwQFBgcICQoLDA0ODw'
  }
  return 'https://federation.example.org/entities/issuer'
}

function TrustAuthorityForm({
  initial,
  others,
  serverFindings,
  disabled,
  api,
  onSave,
  onCancel,
}: TrustAuthorityFormProps) {
  const fieldId = useId()
  const prefix = `trust-authority-form-${fieldId.replaceAll(':', '')}`
  const [draft, setDraft] = useState<TrustAuthorityDraft>(initial ?? EMPTY_TRUST_AUTHORITY)
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({})

  const valueLabel = trustAuthorityValueLabel(draft.frameworkType)
  const serverFindingId = `${prefix}-server-findings`
  const errorId = `${prefix}-value-error`
  const hintId = `${prefix}-value-hint`
  const describedBy =
    errors.value === undefined
      ? serverFindings.length === 0
        ? hintId
        : `${hintId} ${serverFindingId}`
      : serverFindings.length === 0
        ? `${hintId} ${errorId}`
        : `${hintId} ${errorId} ${serverFindingId}`

  const clearValueError = () => {
    setErrors((current) => {
      const next = { ...current }
      delete next.value
      return next
    })
  }

  /** Typing only edits the value: it never chooses or changes the list kind. */
  const handleValueChange = (value: string) => {
    setDraft((current) => ({ ...current, value }))
    clearValueError()
  }

  /** Only an explicit option choice writes the URL and its list kind. */
  const handleSuggestionSelect = (suggestion: TrustListSuggestion) => {
    setDraft((current) => ({
      ...current,
      value: suggestion.url,
      listKind: trustAuthorityListKindForSuggestion(suggestion.kind),
    }))
    clearValueError()
  }

  const handleSubmit = () => {
    const validation = validateTrustAuthorityDraft(draft, others)
    setErrors(validation.errors)
    if (validation.payload !== null) {
      onSave(validation.payload)
    }
  }

  return (
    <div
      className="trust-authority-form"
      onKeyDown={(event) => {
        if (
          event.key === 'Enter' &&
          event.target instanceof HTMLInputElement &&
          event.target.type !== 'radio'
        ) {
          event.preventDefault()
          handleSubmit()
        }
      }}
    >
      <div className="editor-grid">
        <div className="field">
          <label htmlFor={`${prefix}-model`}>Authority model</label>
          <select
            id={`${prefix}-model`}
            value={draft.frameworkType}
            onChange={(event) => {
              const frameworkType = event.target.value as TrustAuthorityDraft['frameworkType']
              setDraft((current) => ({
                ...current,
                frameworkType,
                // The list flag belongs to `etsi_tl` only; the value payload is
                // rebuilt from the model, so switching never leaks it.
                listKind: frameworkType === 'etsi_tl' ? current.listKind : 'tl',
              }))
              setErrors({})
            }}
            disabled={disabled}
          >
            {TRUST_AUTHORITY_FRAMEWORK_TYPES.map((frameworkType) => (
              <option key={frameworkType} value={frameworkType}>
                {trustAuthorityModelLabel(frameworkType)}
              </option>
            ))}
          </select>
          <p className="field-hint">
            A declaration only: AttestBook stores and displays it, and never evaluates issuer trust.
          </p>
        </div>

        <div className="field">
          <label htmlFor={`${prefix}-value`}>{valueLabel}</label>
          {draft.frameworkType === 'etsi_tl' ? (
            <TrustListSuggestionCombobox
              id={`${prefix}-value`}
              value={draft.value}
              disabled={disabled}
              required
              placeholder={valuePlaceholder(draft.frameworkType)}
              describedBy={describedBy}
              invalid={errors.value !== undefined}
              api={api}
              onChange={handleValueChange}
              onSelect={handleSuggestionSelect}
            />
          ) : (
            <input
              id={`${prefix}-value`}
              name="trust-authority-value"
              value={draft.value}
              onChange={(event) => handleValueChange(event.target.value)}
              placeholder={valuePlaceholder(draft.frameworkType)}
              autoComplete="off"
              spellCheck={false}
              required
              disabled={disabled}
              aria-invalid={errors.value !== undefined}
              aria-describedby={describedBy}
            />
          )}
          <p className="field-hint" id={hintId}>
            {valueHint(draft.frameworkType)}
          </p>
          {errors.value === undefined ? null : (
            <p className="field-error" id={errorId}>
              {errors.value}
            </p>
          )}
          {serverFindings.length === 0 ? null : (
            <ul className="trust-authority-findings" id={serverFindingId}>
              {serverFindings.map((finding, index) => (
                <li key={`${finding.code}-${finding.path ?? ''}-${index}`}>
                  {finding.message} <span className="muted">[{finding.code}]</span>
                </li>
              ))}
            </ul>
          )}
        </div>

        {draft.frameworkType === 'etsi_tl' ? (
          <fieldset className="field trust-authority-form__list-kind editor-grid__wide">
            <legend>List kind</legend>
            <div className="trust-authority-form__list-options">
              <label>
                <input
                  type="radio"
                  name={`${prefix}-list-kind`}
                  value="tl"
                  checked={draft.listKind === 'tl'}
                  onChange={() => setDraft((current) => ({ ...current, listKind: 'tl' }))}
                  disabled={disabled}
                />
                <span>Trusted List (ETSI TS 119 612)</span>
              </label>
              <label>
                <input
                  type="radio"
                  name={`${prefix}-list-kind`}
                  value="lote"
                  checked={draft.listKind === 'lote'}
                  onChange={() => setDraft((current) => ({ ...current, listKind: 'lote' }))}
                  disabled={disabled}
                />
                <span>List of Trusted Entities (ETSI TS 119 602)</span>
              </label>
            </div>
          </fieldset>
        ) : null}
      </div>

      <div className="editor-actions trust-authority-form__actions">
        <button
          type="button"
          className="btn btn-primary btn-sm"
          onClick={handleSubmit}
          disabled={disabled}
        >
          Save trust authority
        </button>
        <button type="button" className="btn btn-outline btn-sm" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  )
}

export function TrustAuthorityControls({
  attestation,
  attestationIndex,
  documentText,
  disabled,
  diagnostics,
  api,
  onDocumentChange,
}: TrustAuthorityControlsProps) {
  const fieldId = useId()
  const prefix = `trust-authority-${fieldId.replaceAll(':', '')}`
  const rows = trustAuthorityRows(attestation)
  const findings = trustAuthorityFindings(diagnostics, attestationIndex)
  const [adding, setAdding] = useState(false)
  const [editing, setEditing] = useState<number | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [formError, setFormError] = useState<string | null>(null)

  const applyEdit = (edit: ReturnType<typeof addTrustAuthority>, message: string) => {
    if (!edit.ok) {
      setFormError(edit.message)
      return
    }
    onDocumentChange(edit.text)
    setFormError(null)
    setAdding(false)
    setEditing(null)
    setNotice(message)
  }

  const handleAdd = (authority: DraftTrustAuthority) => {
    applyEdit(
      addTrustAuthority(documentText, attestationIndex, authority),
      `Added a trust authority to ${attestation.name}. Save the draft to keep the change.`,
    )
  }

  const handleReplace = (index: number, authority: DraftTrustAuthority) => {
    applyEdit(
      replaceTrustAuthority(documentText, attestationIndex, index, authority),
      `Updated the trust authority on ${attestation.name}. Save the draft to keep the change.`,
    )
  }

  const handleRemove = (index: number) => {
    applyEdit(
      removeTrustAuthority(documentText, attestationIndex, index),
      `Removed the trust authority from ${attestation.name}. Save the draft to keep the change.`,
    )
  }

  const otherDrafts = (except: number | null): readonly TrustAuthorityDraft[] =>
    rows.filter((row) => row.index !== except).map((row) => trustAuthorityDraft(row))

  const openEdit = (index: number) => {
    setEditing(index)
    setAdding(false)
    setNotice(null)
    setFormError(null)
  }

  const openAdd = () => {
    setAdding(true)
    setEditing(null)
    setNotice(null)
    setFormError(null)
  }

  const showAddButton = !adding && (editing === null || !rows.some((row) => row.index === editing))

  return (
    <div className="trust-authorities" aria-labelledby={`${prefix}-heading`}>
      <h4 id={`${prefix}-heading`}>Trust authorities</h4>
      <p className="field-hint trust-authorities__intro">
        Each declaration names how this attestation type identifies its trusted issuers. AttestBook
        stores and displays it as authored; it never fetches the value, approves a list or checks
        whether an issuer is trusted.
      </p>

      {disabled ? (
        <p className="field-hint">
          Read-only: trust authorities can be changed only while the rulebook is a draft.
        </p>
      ) : null}

      {notice === null ? null : (
        <Alert variant="info" role="status">
          <p>{notice}</p>
        </Alert>
      )}
      {formError === null ? null : (
        <Alert variant="destructive" role="alert" title="The trust authority was not changed">
          <p>{formError}</p>
        </Alert>
      )}
      {findings.collection.length === 0 ? null : (
        <ul className="trust-authority-findings" role="alert">
          {findings.collection.map((finding, index) => (
            <li key={`${finding.code}-${finding.path ?? ''}-${index}`}>
              {finding.message} <span className="muted">[{finding.code}]</span>
            </li>
          ))}
        </ul>
      )}

      {rows.length === 0 ? (
        <p className="field-hint">No trust authorities are declared for this attestation type.</p>
      ) : (
        <div className="trust-authority-rows">
          {rows.map((row) => {
            const rowFindings = findings.rows.get(row.index) ?? []
            const rowFindingId = `${prefix}-authority-${row.index}-findings`
            return (
              <div className="trust-authority-row" key={row.index}>
                <div className="trust-authority-row__details">
                  <p className="trust-authority-row__type">{trustAuthorityTypeLabel(row)}</p>
                  <p className="trust-authority-row__value">
                    <span className="data">{row.value}</span>
                  </p>
                  {rowFindings.length === 0 ? null : (
                    <ul className="trust-authority-findings" id={rowFindingId}>
                      {rowFindings.map((finding, index) => (
                        <li key={`${finding.code}-${finding.path ?? ''}-${index}`}>
                          {finding.message} <span className="muted">[{finding.code}]</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                <div className="schema-row__actions">
                  <button
                    type="button"
                    className="btn btn-outline btn-sm"
                    onClick={() => openEdit(row.index)}
                    disabled={disabled}
                    aria-describedby={rowFindings.length === 0 ? undefined : rowFindingId}
                    aria-label={`Edit trust authority ${row.index + 1} for ${attestation.name}`}
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    className="btn btn-outline btn-sm"
                    onClick={() => handleRemove(row.index)}
                    disabled={disabled}
                    aria-describedby={rowFindings.length === 0 ? undefined : rowFindingId}
                    aria-label={`Remove trust authority ${row.index + 1} for ${attestation.name}`}
                  >
                    Remove
                  </button>
                </div>
                {editing === row.index ? (
                  <TrustAuthorityForm
                    key={`edit-authority-${row.index}`}
                    initial={trustAuthorityDraft(row)}
                    others={otherDrafts(row.index)}
                    serverFindings={rowFindings}
                    disabled={disabled}
                    api={api}
                    onSave={(authority) => handleReplace(row.index, authority)}
                    onCancel={() => setEditing(null)}
                  />
                ) : null}
              </div>
            )
          })}
        </div>
      )}

      {adding ? (
        <TrustAuthorityForm
          key="new-trust-authority"
          initial={null}
          others={otherDrafts(null)}
          serverFindings={[]}
          disabled={disabled}
          api={api}
          onSave={handleAdd}
          onCancel={() => setAdding(false)}
        />
      ) : null}

      {showAddButton ? (
        <button
          type="button"
          className="btn btn-outline btn-md trust-authority-add"
          onClick={openAdd}
          disabled={disabled}
        >
          Add trust authority
        </button>
      ) : null}
    </div>
  )
}
