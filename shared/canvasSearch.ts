/**
 * Where a string appears in one document, for `search_canvas` (#646).
 *
 * A rename used to mean reading every frame's whole document with `get_frame`
 * (up to 270 KB each) because nothing could answer "which frames hold this
 * text?". Frame HTML alone is not the whole answer either: text sits in text
 * nodes, an input's `value` or an image's `alt` sits in an attribute, and an
 * instance's override sits as JSON inside `data-doop-overrides`, so a search
 * for `Ada Lovelace` finds nothing in a frame whose stored value reads
 * `{\"parts\":{\"name\":{\"value\":\"Ada Lovelace\"}}}` until it is decoded.
 *
 * Pure over one document's HTML: the tool walks the canvas and calls this.
 */

import { parse as parse5Html, type DefaultTreeAdapterTypes as Tree } from 'parse5'
import { DOOP_ATTR } from './doopAttrs.ts'

type Element = Tree.Element

/** Where the value lives, so a caller knows what changing it would mean. */
export type MatchKind = 'text' | 'attribute' | 'instance_prop' | 'override' | 'component_default'

export interface CanvasMatch {
  kind: MatchKind
  /** the element's stable id (DOOP_ATTR.id), when it has one */
  element?: string
  /** the attribute name, or the prop/part key inside the decoded JSON */
  field?: string
  /** the match with a little of the value around it, marked «» */
  snippet: string
}

/** Not shown as a design: their content is code or a control's own text. */
const SKIPPED = new Set(['script', 'style', 'noscript', 'template', 'title', 'textarea'])

/** Doop's own bookkeeping, which a person neither reads nor sets as content.
 *  The two that hold authored values (props, overrides) are decoded instead. */
const DOOP_PREFIX = 'data-doop-'

/** How it is styled, not what it says. */
const STYLE_ATTRS = new Set(['style', 'class', 'srcset', 'sizes'])

const CONTEXT = 30

/** `query`'s offsets in `value`, matched by a case-insensitive regular
 *  expression rather than by lower-casing both sides: lower-casing can change
 *  a string's length (İ becomes i plus a dot), which would shift every offset
 *  after it. */
function offsetsIn(value: string, query: string, matchCase: boolean): number[] {
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), matchCase ? 'gu' : 'giu')
  return [...value.matchAll(pattern)].map((match) => match.index ?? 0)
}

/** The match with `CONTEXT` characters either side, marked with «». */
function snippetOf(value: string, at: number, length: number): string {
  const start = Math.max(0, at - CONTEXT)
  const end = Math.min(value.length, at + length + CONTEXT)
  const before = value.slice(start, at)
  const after = value.slice(at + length, end)
  return `${start > 0 ? '…' : ''}${before}«${value.slice(at, at + length)}»${after}${end < value.length ? '…' : ''}`
}

function safeParse(raw: string): unknown {
  try {
    return JSON.parse(raw)
  } catch {
    return undefined
  }
}

/** Every string value inside a decoded JSON object, with its path.
 *
 *  Recurse into a string that is itself JSON: an instance's stored override is
 *  one level of JSON whose value is the override as an escaped string, so
 *  decoding once would report `{"value":"Ada"}` where `Ada` is what a person
 *  sees. */
function jsonStrings(value: unknown, path: string[] = []): [string, string][] {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    const nested = trimmed.startsWith('{') || trimmed.startsWith('[') ? safeParse(value) : undefined
    if (nested && typeof nested === 'object') return jsonStrings(nested, path)
    return [[path.join('.'), value]]
  }
  if (Array.isArray(value)) return value.flatMap((entry: unknown, i) => jsonStrings(entry, [...path, String(i)]))
  if (value && typeof value === 'object')
    return Object.entries(value as Record<string, unknown>).flatMap(([key, entry]) =>
      jsonStrings(entry, [...path, key]),
    )
  return []
}

/** The stored form nests an override under the element's own id and an `attrs`
 *  record, so the path is trimmed back to what a person named: `parts.name.value`,
 *  not `ltpw.attrs.data-doop-overrides.parts.name.value`. */
function readablePath(path: string): string {
  return path
    .split('.')
    .filter((part) => part && part !== 'attrs' && !part.startsWith(DOOP_PREFIX) && !/^[a-z0-9]{6}$/.test(part))
    .join('.')
}

/** Whether the source holds `query` at all, compared as the parsed read does. */
function rawHolds(html: string, query: string, matchCase: boolean): boolean {
  return (matchCase ? html : html.toLowerCase()).includes(matchCase ? query : query.toLowerCase())
}

function attrOf(el: Element, name: string): string | undefined {
  return el.attrs.find((attr) => attr.name === name)?.value
}

const idOf = (el: Element) => attrOf(el, DOOP_ATTR.id)

/** The element a text node sits in, so a caller can select it. */
function parentId(node: Tree.Node): string | undefined {
  const parent = 'parentNode' in node ? (node.parentNode as Tree.ParentNode | null) : null
  return parent && 'tagName' in parent ? idOf(parent as Element) : undefined
}

export interface SearchOptions {
  matchCase?: boolean
  /** Matches to build; the count is exact regardless, so a canvas holding the
   *  word in every cell does not build a million snippets to throw away. */
  limit?: number
  /** Epoch ms after which the walk stops early, `complete` false. Counting a
   *  match means parsing the document, which on a 124 MB canvas is ~15 s
   *  against a few hundred ms for a normal one: a caller gets a bounded
   *  answer with the work it did, never a silent hang. */
  deadline?: number
}

export interface DocumentMatches {
  matches: CanvasMatch[]
  count: number
  /** false when `deadline` stopped the walk: `count` is a floor, not a total */
  complete: boolean
}

/**
 * Matches of `query` in one frame's (or one component's) HTML: its text, the
 * values a person reads from attributes, and the prop/override JSON decoded
 * back into what it says.
 */
export function searchHtml(html: string, query: string, options: SearchOptions = {}): DocumentMatches {
  const matchCase = options.matchCase === true
  const limit = options.limit ?? Infinity

  /* A document that cannot hold the text is not parsed. Parsing a 270 KB frame
     costs tens of milliseconds, and a search over hundreds of them would spend
     minutes proving absent words absent, while this scan is linear. Only an
     escaping character in the query can hide a match from it: HTML escaping
     adds `&`, `<`, `>` and quotes, never the letters of the words searched. */
  if (!/[&<>"']/.test(query) && !rawHolds(html, query, matchCase)) return { matches: [], count: 0, complete: true }

  const out: CanvasMatch[] = []
  let count = 0
  const push = (build: () => CanvasMatch) => {
    count += 1
    if (out.length < limit) out.push(build())
  }

  const stack: Tree.Node[] = [...parse5Html(html).childNodes]
  let complete = true
  let visited = 0
  while (stack.length) {
    /* the check is every 512 nodes: Date.now() per node would cost more than
       the walk it is bounding */
    if (++visited % 512 === 0 && options.deadline !== undefined && Date.now() > options.deadline) {
      complete = false
      break
    }
    const node = stack.pop()!
    if ('tagName' in node) {
      const el = node as Element
      if (SKIPPED.has(el.tagName)) continue

      for (const attr of el.attrs) {
        if (attr.name.startsWith(DOOP_PREFIX) || STYLE_ATTRS.has(attr.name)) continue
        for (const at of offsetsIn(attr.value, query, matchCase))
          push(() => ({
            kind: 'attribute',
            element: idOf(el),
            field: attr.name,
            snippet: snippetOf(attr.value, at, query.length),
          }))
      }

      /* an instance's authored values are JSON, not readable text: decode
         them, so a name stored escaped is found as it reads (#646) */
      const jsonSources: [string, MatchKind][] = [
        [DOOP_ATTR.props, 'instance_prop'],
        [DOOP_ATTR.overrides, 'override'],
      ]
      for (const [name, kind] of jsonSources) {
        const raw = attrOf(el, name)
        const decoded = raw ? safeParse(raw) : undefined
        if (!decoded || typeof decoded !== 'object') continue
        for (const [path, value] of jsonStrings(decoded)) {
          for (const at of offsetsIn(value, query, matchCase))
            push(() => ({
              kind,
              element: idOf(el),
              field: readablePath(path),
              snippet: snippetOf(value, at, query.length),
            }))
        }
      }
    } else if ('value' in node && typeof node.value === 'string') {
      for (const at of offsetsIn(node.value, query, matchCase))
        push(() => ({ kind: 'text', element: parentId(node), snippet: snippetOf(node.value, at, query.length) }))
    }
    if ('childNodes' in node) stack.push(...node.childNodes)
  }
  return { matches: out, count, complete }
}
