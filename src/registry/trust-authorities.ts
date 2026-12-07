// Per-attestation trust-authority authoring model and validation (#163).
//
// A trust authority is a declaration of how an attestation type identifies its
// trusted issuers. It is product-authored data: the registry validates and
// stores it, the standards adapter projects it into TS11 `trustedAuthorities`,
// and nothing in this module retrieves a URL or performs trust evaluation.
//
// The TS11 v1.0.1 `TrustAuthority` sub-class (EC TS11 §4.3.3) defines three
// framework types. `etsi_tl` points at a Trusted List URI and carries the
// explicit `isLOTE` sub-qualifier (`true` for an ETSI TS 119 602 List of Trusted
// Entities, `false` for an ETSI TS 119 612 Trusted List). `aki` carries an
// X.509 Authority Key Identifier encoded as base64url. `openid_federation`
// carries an OpenID Federation Entity Identifier. The sub-qualifier is
// forbidden on the two other framework types.

import { invalidInput } from './errors'
import {
  TRUST_AUTHORITY_FRAMEWORK_TYPES,
  type TrustAuthority,
  type TrustAuthorityFrameworkType,
} from './types'
import {
  MAX_NAME_LENGTH,
  MAX_URL_LENGTH,
  assertArray,
  assertObject,
  requireAbsoluteHttpUrl,
  requireText,
} from './validation'

/** Resource bound for authorities authored on one attestation type. */
export const MAX_TRUST_AUTHORITIES_PER_ATTESTATION = 32

/** Upper bound for the longest authority value (a URL or a base64url AKI). */
export const MAX_TRUST_AUTHORITY_VALUE_LENGTH = MAX_URL_LENGTH

const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+={0,2}$/

/**
 * Accepts unpadded base64url and the padded RFC 4648 §5 form. Padding is only
 * allowed at the end and must complete a four-character group; a length of
 * `4n+1` cannot be produced by base64url encoding.
 */
export function isBase64Url(value: string): boolean {
  if (!BASE64URL_PATTERN.test(value)) {
    return false
  }
  const unpadded = value.replace(/=+$/, '')
  if (unpadded.length % 4 === 1) {
    return false
  }
  return value.length === unpadded.length || value.length % 4 === 0
}

function duplicateKey(authority: TrustAuthority): string {
  // The framework and the reference identify the declaration; `isLOTE` is a
  // sub-qualifier of the same `etsi_tl` reference, so the same URI may not be
  // declared twice with different list kinds.
  return `${authority.frameworkType}\u0000${authority.value}`
}

/**
 * Validates and normalizes the `trustedAuthorities` array of one attestation
 * type. An omitted array is an empty collection, so existing clients that do
 * not know the member keep working. Every error names the entry's path:
 * `frameworkType`, `value`, `isLOTE` or the duplicate entry itself.
 */
export function requireTrustAuthorities(value: unknown, field: string): readonly TrustAuthority[] {
  if (value === undefined) {
    return []
  }
  assertArray(value, field, MAX_TRUST_AUTHORITIES_PER_ATTESTATION)

  const authorities: TrustAuthority[] = []
  const seen = new Map<string, number>()
  value.forEach((entry, index) => {
    const path = `${field}[${index}]`
    assertObject(entry, path)
    const record = entry as Record<string, unknown>

    const frameworkType = requireText(
      record.frameworkType,
      `${path}.frameworkType`,
      MAX_NAME_LENGTH,
    )
    if (!(TRUST_AUTHORITY_FRAMEWORK_TYPES as readonly string[]).includes(frameworkType)) {
      throw invalidInput(
        `${path}.frameworkType must be one of ${TRUST_AUTHORITY_FRAMEWORK_TYPES.join(', ')}`,
      )
    }
    const typedFramework = frameworkType as TrustAuthorityFrameworkType

    let normalizedValue: string
    if (typedFramework === 'aki') {
      const raw = requireText(record.value, `${path}.value`, MAX_TRUST_AUTHORITY_VALUE_LENGTH)
      if (!isBase64Url(raw)) {
        throw invalidInput(`${path}.value must be a base64url X.509 Authority Key Identifier`)
      }
      normalizedValue = raw
    } else {
      normalizedValue = requireAbsoluteHttpUrl(record.value, `${path}.value`)
    }

    let authority: TrustAuthority
    if (typedFramework === 'etsi_tl') {
      if (typeof record.isLOTE !== 'boolean') {
        throw invalidInput(
          `${path}.isLOTE must be an explicit boolean: true for an ETSI TS 119 602 LoTE and false for an ETSI TS 119 612 Trusted List`,
        )
      }
      authority = {
        frameworkType: 'etsi_tl',
        value: normalizedValue,
        isLOTE: record.isLOTE,
      }
    } else {
      if (record.isLOTE !== undefined) {
        throw invalidInput(`${path}.isLOTE is only allowed for frameworkType "etsi_tl"`)
      }
      authority = { frameworkType: typedFramework, value: normalizedValue }
    }
    const key = duplicateKey(authority)
    const firstIndex = seen.get(key)
    if (firstIndex !== undefined) {
      throw invalidInput(
        `${path} duplicates trustedAuthorities[${firstIndex}]; remove one of the repeated entries`,
      )
    }
    seen.set(key, index)
    authorities.push(authority)
  })

  return authorities
}
