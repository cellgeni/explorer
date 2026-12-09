import { createElement, type ReactNode } from 'react'
import type { SvgChild } from './svgMarkup'

// Renders a plot's SVG tree (plan 22-D9). React names SVG attributes in
// camelCase, except ARIA and data attributes; `class` is `className`.
export function SvgTree({ node }: { readonly node: SvgChild }): ReactNode {
  return renderSvgChild(node, 0, false)
}

// The groups of marks in an img figure are hidden on screen, so the
// accessibility tree holds its title and description, not each mark (a11y-ui
// review ISS-128); a mark's own title still shows as the pointer rests on it.
// Exports keep them as they are.
function renderSvgChild(node: SvgChild, key: number, hidden: boolean): ReactNode {
  if (typeof node === 'string') return node

  const props: Record<string, string | number> = { key }
  for (const [name, value] of Object.entries(node.attrs ?? {})) {
    if (value !== undefined) props[reactAttributeName(name)] = value
  }
  if (hidden) props['aria-hidden'] = 'true'
  const hideGroups = node.tag === 'svg' && node.attrs?.role === 'img'

  return createElement(
    node.tag,
    props,
    ...(node.children ?? []).map((child, index) =>
      renderSvgChild(
        child,
        index,
        hideGroups && typeof child !== 'string' && child.tag === 'g',
      ),
    ),
  )
}

function reactAttributeName(name: string): string {
  if (name === 'class') return 'className'
  if (name.startsWith('aria-') || name.startsWith('data-')) return name
  return name.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase())
}
