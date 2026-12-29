import type { DefaultTreeAdapterTypes as Tree } from 'parse5'
import { parse } from '../../canvas/workBudget.ts'
import { DOOP_ATTR } from '../../../shared/doopAttrs.ts'

/* Values that change how the frame looks or lays out. Other attributes (href, data-* metadata,
   a component prop such as a label) are treated as copy/metadata: changing only their value
   does not ask for a fresh visual review. */
const VISUAL_ATTRS = new Set([
  'style',
  'class',
  'width',
  'height',
  'viewbox',
  'd',
  'fill',
  'stroke',
  'stroke-width',
  'stroke-dasharray',
  'stroke-linecap',
  'stroke-linejoin',
  'opacity',
  'fill-opacity',
  'stroke-opacity',
  'transform',
  'cx',
  'cy',
  'r',
  'rx',
  'ry',
  'x',
  'y',
  'x1',
  'y1',
  'x2',
  'y2',
  'points',
  'offset',
  'stop-color',
  'stop-opacity',
  'src',
  'srcset',
  'poster',
  'dir',
  'hidden',
  'open',
  'checked',
  'selected',
  'disabled',
  'multiple',
  'span',
  'colspan',
  'rowspan',
  'font-size',
  'font-weight',
  'font-family',
  'size',
  'color',
  'bgcolor',
  'component',
])

const NON_VISUAL_DOOP_ATTRS = new Set<string>([DOOP_ATTR.id, DOOP_ATTR.name, DOOP_ATTR.locked])

/** Text in these elements is code or styles, not copy: a change there can change the look. */
const RAW_TEXT = new Set(['style', 'script'])

function visualValue(name: string): boolean {
  const attr = name.toLowerCase()
  if (VISUAL_ATTRS.has(attr)) return true
  return attr.startsWith('data-doop-') && !NON_VISUAL_DOOP_ATTRS.has(attr)
}

function signature(html: string): string {
  const parts: string[] = []
  const walk = (node: Tree.Node, parentTag?: string) => {
    if (node.nodeName === '#text') {
      /* ordinary text is copy: replacing a label does not change structure or style */
      if (parentTag && RAW_TEXT.has(parentTag)) parts.push('text', JSON.stringify((node as Tree.TextNode).value))
      return
    }
    if (node.nodeName === '#comment' || node.nodeName === '#documentType') return
    const element = node as Tree.Element
    if (element.tagName) {
      parts.push('<', element.tagName)
      const attrs = [...(element.attrs ?? [])].sort((a, b) => a.name.localeCompare(b.name))
      for (const attr of attrs) {
        parts.push(' ', attr.name)
        if (visualValue(attr.name)) parts.push('=', JSON.stringify(attr.value))
      }
      parts.push('>')
    }
    const children =
      node.nodeName === 'template'
        ? ((node as Tree.Template).content?.childNodes ?? [])
        : 'childNodes' in node
          ? (node as Tree.Document).childNodes
          : []
    for (const child of children) walk(child, element.tagName)
    if (element.tagName) parts.push('</', element.tagName, '>')
  }
  walk(parse(html))
  return parts.join('')
}

/**
 * Does an edit between these two frame documents need a fresh visual review? Only structural
 * changes (elements or attributes added, removed or replaced) and style changes (stylesheets,
 * inline styles, classes, layout/visual attributes) do. Changing text content or the values of
 * ordinary attributes (href, data-* metadata, a component prop label) does not.
 */
export function editNeedsReview(beforeHtml: string, afterHtml: string): boolean {
  if (beforeHtml === afterHtml) return false
  try {
    return signature(beforeHtml) !== signature(afterHtml)
  } catch {
    /* parsing is already charged to the operation; if that budget is spent, ask for the review
       rather than fail an edit that has already landed */
    return true
  }
}
