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
const escapePattern = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** A non-breaking space reads as a space here: a person searching for
 *  `Ada Lovelace` means the value written `Ada&nbsp;Lovelace` too. One character
 *  for one, so offsets into the original stay valid. */
const plainSpace = (value: string) => value.replace(/\u00a0/g, ' ')

/** Whether `value` holds `query`, read the same way as a full search reads it:
 *  a non-breaking space is a space. */
export function holdsQuery(value: string, query: string, matchCase: boolean): boolean {
  const pattern = new RegExp(escapePattern(plainSpace(query)), matchCase ? 'u' : 'iu')
  return pattern.test(plainSpace(value))
}

function offsetsIn(value: string, query: string, matchCase: boolean): number[] {
  const pattern = new RegExp(escapePattern(plainSpace(query)), matchCase ? 'gu' : 'giu')
  return [...plainSpace(value).matchAll(pattern)].map((match) => match.index ?? 0)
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

/**
 * The field a decoded value lives under, as a person would name it.
 *
 * A stored value is nested in wrappers that are not part of its name: the
 * `parts` record, and — for an attribute override on the instance's root — a
 * part key paired with an `attrs` record, which holds the real attribute name
 * one level down (`kypo.attrs.data-doop-props`). What is left is `status`: the
 * prop a person set. Dropping a segment by its shape would erase real props
 * (`status`, `avatar` are six letters), so only the wrappers go, at the
 * positions they appear.
 */
function readablePath(path: string): string {
  const segments = path.split('.').filter(Boolean)
  const kept: string[] = []
  for (const [i, segment] of segments.entries()) {
    if (segment === 'parts') continue
    /* a part key followed by its `attrs` record: neither is the field's name */
    if (segment === 'attrs') {
      kept.pop()
      continue
    }
    if (segment.startsWith(DOOP_PREFIX)) {
      /* `data-doop-props` holds the instance's own prop record: the field is
         one level further in, and the wrapper is not part of it */
      const rest = segments.slice(i + 1)
      if (rest.length) return rest.join('.')
      continue
    }
    kept.push(segment)
  }
  return kept.join('.')
}

/** Characters escaping can turn into an entity, and the ones a serializer
 *  escapes: a query holding one may sit in the source in another form. */
const ESCAPABLE = /[&<>"']/

/** A query character outside printable ASCII: any of them may be held as an
 *  entity (`&eacute;`) or a JSON `\u` escape, and whitespace other than a
 *  plain space as `&#9;` or `&#10;`. Such a query is always parsed. */
const UNPLAIN = /[^\x20-\x7e]/

/** What may stand between two words of the query in the source: whitespace,
 *  and the entity spellings of a space. `\\s` already covers the literal
 *  characters, the non-breaking one included. */
const WORD_GAP = '(?:\\s|&nbsp;|&#0*160;|&#[xX]0*a0;|&#0*32;|&#[xX]0*20;|\\\\u00[aA]0)+'

/**
 * Whether the raw source could hold `query`, cheaply enough to skip parsing a
 * document it cannot hold.
 *
 * An absent word across 300 frames of 414 KB is ~15 s of parse5 work against
 * ~100 ms of scanning, which is the whole reason this exists. It may only ever
 * say "no" when no reading of the document could match, so anything the
 * serializer might have rewritten — an escapable character, a non-ASCII one, a
 * tab or newline — makes it answer yes and the document gets parsed. Spaces are
 * the gap it models, because `&nbsp;` is how a non-breaking one is stored and
 * both read as a space; every spelling of one is in WORD_GAP.
 *
 * The escape this cannot see is a `\\u`-escaped JSON string, which nothing here
 * writes: JSON.stringify escapes no printable ASCII, so an instance's own prop
 * values sit in the source as themselves.
 */
function rawMayHold(html: string, query: string, matchCase: boolean): boolean {
  if (ESCAPABLE.test(query) || UNPLAIN.test(query)) return true
  /* leading or trailing space: the words are not the whole of the value */
  if (query !== query.trim()) return true
  const words = query.split(/ +/).filter(Boolean)
  if (!words.length) return true
  const pattern = new RegExp(words.map(escapePattern).join(WORD_GAP), matchCase ? 'u' : 'iu')
  return pattern.test(html)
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
  /** Elements not to read or descend into, so a component's main is not
   *  reported a second time as frame content (its template is searched once). */
  skip?: (el: Element) => boolean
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

  /* A document that cannot hold the text is not parsed: see rawMayHold. */
  if (!rawMayHold(html, query, matchCase)) return { matches: [], count: 0, complete: true }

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
      if (options.skip?.(el)) continue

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
