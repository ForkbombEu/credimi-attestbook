import type { ReactNode } from 'react'

import { CODE_OUTPUT_CLASS } from './components/CodeOutput'
import { parseInline, type InlineToken, type MarkdownOutline } from './markdown'
import { AppLink, isClientRoute } from './router'

/**
 * Renders the supported Markdown subset as React elements. There is no
 * `dangerouslySetInnerHTML`: raw HTML in a document is displayed as text, and
 * an unsafe link destination stays literal text instead of an anchor.
 */
function inlineNodes(
  tokens: readonly InlineToken[],
  onNavigate: (path: string) => void,
  keyPrefix: string,
): ReactNode[] {
  return tokens.map((token, index) => {
    const key = `${keyPrefix}-${index}`
    switch (token.type) {
      case 'text':
        return token.text
      case 'code':
        return <code key={key}>{token.text}</code>
      case 'strong':
        return <strong key={key}>{token.text}</strong>
      case 'emphasis':
        return <em key={key}>{token.text}</em>
      case 'link':
        if (token.href.startsWith('/')) {
          // Only routes the SPA draws use the in-app router. Server documents
          // such as `/docs` and `/openapi.json` must get a full page load.
          if (isClientRoute(token.href)) {
            return (
              <AppLink key={key} href={token.href} onNavigate={onNavigate}>
                {token.text}
              </AppLink>
            )
          }
          return (
            <a key={key} href={token.href}>
              {token.text}
            </a>
          )
        }
        if (token.href.startsWith('#')) {
          return (
            <a key={key} href={token.href}>
              {token.text}
            </a>
          )
        }
        return (
          <a key={key} href={token.href} target="_blank" rel="noopener noreferrer">
            {token.text}
          </a>
        )
      default:
        return null
    }
  })
}

interface GuideMarkdownProps {
  readonly outline: MarkdownOutline
  readonly onNavigate: (path: string) => void
}

/**
 * The guide article as long-page prose (DESIGN.md §12 Long page). Each `##`
 * and `###` heading carries its section's fragment id and ends with a `#`
 * heading anchor, so a reader can copy a link to the section. The heading is
 * named by its text alone (`aria-labelledby`), so the anchor's label does not
 * repeat in a screen reader's heading list. Section ids never contain `_`, so
 * the `_title` suffix cannot collide with another section.
 */
export function GuideMarkdown({ outline, onNavigate }: GuideMarkdownProps) {
  return (
    <article className="guide-article prose">
      {outline.blocks.map((block, index) => {
        const key = `block-${index}`
        if (block.type === 'heading') {
          const HeadingTag = `h${block.level}` as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6'
          const section = outline.sections.get(index)
          const content = inlineNodes(parseInline(block.text), onNavigate, key)
          if (section === undefined) {
            return <HeadingTag key={key}>{content}</HeadingTag>
          }
          return (
            <HeadingTag key={key} id={section.id} aria-labelledby={`${section.id}_title`}>
              <span id={`${section.id}_title`}>{content}</span>
              <a
                className="heading-anchor"
                href={`#${section.id}`}
                aria-label="Link to this section"
              >
                #
              </a>
            </HeadingTag>
          )
        }
        if (block.type === 'paragraph') {
          return <p key={key}>{inlineNodes(parseInline(block.text), onNavigate, key)}</p>
        }
        if (block.type === 'list') {
          const ListTag = block.ordered ? 'ol' : 'ul'
          return (
            <ListTag key={key}>
              {block.items.map((item, itemIndex) => {
                const itemKey = `${key}-${itemIndex}`
                return <li key={itemKey}>{inlineNodes(parseInline(item), onNavigate, itemKey)}</li>
              })}
            </ListTag>
          )
        }
        return (
          // A code block can scroll horizontally on a narrow screen; making it
          // focusable keeps that overflow reachable from the keyboard.
          <pre key={key} className={CODE_OUTPUT_CLASS} tabIndex={0}>
            <code {...(block.language === null ? {} : { className: `language-${block.language}` })}>
              {block.code}
            </code>
          </pre>
        )
      })}
    </article>
  )
}
