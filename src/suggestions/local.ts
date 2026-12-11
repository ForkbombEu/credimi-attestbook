// Local AttestBook sources for Trusted List and LoTE suggestions (#165).
//
// Two collections are read:
//  - every immutable published or historical version snapshot across the
//    deployment, which stays public after supersession;
//  - the authenticated provider's own draft working copy only.
//
// Provider isolation is enforced by comparing the actor's provider id, never by
// request input. Draft-derived suggestions deliberately carry no rulebook id,
// rulebook name or provider ownership metadata.

import type { Registry } from '../registry/registry'
import type { AuthenticatedActor, TrustAuthority } from '../registry/types'
import { parseRulebookVersionDocument } from '../registry/versioning'

import {
  draftSuggestionLabel,
  publishedSuggestionLabel,
  suggestionKindForList,
  type TrustListSuggestion,
} from './types'

function etsiListAuthorities(
  authorities: readonly TrustAuthority[],
): readonly { readonly url: string; readonly isLOTE: boolean }[] {
  const lists: { url: string; isLOTE: boolean }[] = []
  for (const authority of authorities) {
    if (authority.frameworkType === 'etsi_tl') {
      lists.push({ url: authority.value, isLOTE: authority.isLOTE })
    }
  }
  return lists
}

/**
 * Public references from every published and still-public historical version
 * across the deployment. Published artifacts are immutable, so this reads only
 * stored snapshots and never a provider-entered URL.
 */
export function collectPublishedSuggestions(source: Registry): readonly TrustListSuggestion[] {
  const suggestions: TrustListSuggestion[] = []
  for (const rulebook of source.listRulebooks()) {
    for (const version of source.listRulebookVersions(rulebook.id)) {
      if (version.status === 'draft') {
        continue
      }
      const content = source.getRulebookVersionContent(rulebook.id, version.version)
      if (content === null) {
        continue
      }
      const document = parseRulebookVersionDocument(content.bytes)
      for (const attestation of document.attestations) {
        for (const list of etsiListAuthorities(attestation.trustedAuthorities ?? [])) {
          suggestions.push({
            label: publishedSuggestionLabel(document.name, attestation.name),
            url: list.url,
            kind: suggestionKindForList(list.isLOTE),
            source: 'published_rulebook',
            testSource: false,
            fixture: false,
            rulebookId: document.rulebookId,
            rulebookName: document.name,
          })
        }
      }
    }
  }
  return suggestions
}

/**
 * The caller's own draft working copies. A published rulebook reopened for its
 * next version is a draft rulebook, so its unpublished edits are included here
 * for its owner and never for another provider.
 */
export function collectOwnDraftSuggestions(
  source: Registry,
  actor: AuthenticatedActor,
): readonly TrustListSuggestion[] {
  const suggestions: TrustListSuggestion[] = []
  for (const rulebook of source.listRulebooks()) {
    if (rulebook.providerId !== actor.providerId) {
      continue
    }
    if (rulebook.publicationStatus !== 'draft') {
      continue
    }
    for (const attestation of source.listAttestations(rulebook.id)) {
      for (const list of etsiListAuthorities(attestation.trustedAuthorities)) {
        // No rulebook id, name or provider ownership metadata belongs on a
        // draft-derived suggestion.
        suggestions.push({
          label: draftSuggestionLabel(attestation.name),
          url: list.url,
          kind: suggestionKindForList(list.isLOTE),
          source: 'own_draft',
          testSource: false,
          fixture: false,
        })
      }
    }
  }
  return suggestions
}
