/**
 * `search_canvas`: where a string appears on a canvas, in one call (#646).
 *
 * Without it, a rename meant `get_frame` over every frame (up to 270 KB each)
 * — and one agent worked around the gap by reading its MCP client's OAuth
 * token off disk and scripting those calls. The answer has to cover more than
 * frame text: a component's placeholder lives in its template and its prop
 * defaults, and an instance can override a part without the frame showing it.
 */

import { DOOP_ATTR } from '../shared/doopAttrs.ts'
import { activeComponents } from '../shared/components.ts'
import { holdsQuery, searchHtml, type CanvasMatch } from '../shared/canvasSearch.ts'
import { canvasPages, framePageId } from '../shared/pages.ts'
import type { ComponentDef } from '../shared/components.ts'
import type { Canvas } from '../shared/types.ts'
import { usageByComponent } from './componentUsage.ts'

export interface CanvasSearchHit extends CanvasMatch {
  frame_id?: string
  frame_name?: string
  page_id?: string
  page_name?: string
  component_id?: string
  component_name?: string
  /** instances of the component, so a caller can weigh the blast radius */
  instances?: number
}

export interface CanvasSearchResult {
  matches: CanvasSearchHit[]
  /** every match, including those past the limit; a floor when `complete` is false */
  total: number
  /** false when the deadline stopped the walk before every frame was read */
  complete: boolean
  /** what was actually read: a deadline that stopped the walk counts only the
   *  frames and components it reached */
  searched: { frames: number; components: number }
  /** frames still unread when the deadline stopped it (zero when complete) */
  skipped: number
  /** component templates still unread when the deadline stopped it */
  components_skipped: number
}

/** How long one call may spend: a 124 MB canvas takes ~15 s to scan, which is
 *  more than a tool call should hold a request open for. */
export const SEARCH_BUDGET_MS = 8_000

export interface CanvasSearchInput {
  query: string
  matchCase?: boolean
  pageId?: string
  limit?: number
}

/** A component main is searched once, as its template. The frame that hosts one
 *  can hold other screens' worth of content — create_component turns one element
 *  of an existing screen into a component — so only the main's subtree is
 *  skipped, never the whole frame. */
const mainIdsByFrame = (components: ComponentDef[]) => {
  const byFrame = new Map<string, Set<string>>()
  for (const def of components) {
    if (!def.mainFrameId) continue
    const ids = byFrame.get(def.mainFrameId) ?? new Set<string>()
    ids.add(def.id)
    byFrame.set(def.mainFrameId, ids)
  }
  return byFrame
}

/** The element that carries a `data-doop-*` attribute, for the skip test. */
const markedWith = (el: { attrs: { name: string; value: string }[] }, name: string) =>
  el.attrs.find((attr) => attr.name === name)?.value

/** The matches, with names and the page each frame is on. */
export function searchCanvas(canvas: Canvas, input: CanvasSearchInput): CanvasSearchResult {
  const matchCase = input.matchCase === true
  const pageNames = new Map(canvasPages(canvas).map((page) => [page.id, page.name]))
  const components = activeComponents(canvas.components)
  const usage = usageByComponent(canvas)
  const mains = mainIdsByFrame(components)
  const frames = canvas.frames.filter((frame) => !frame.demo)
  const onPage = input.pageId ? frames.filter((frame) => framePageId(canvas, frame) === input.pageId) : frames

  const matches: CanvasSearchHit[] = []
  let total = 0
  const deadline = Date.now() + SEARCH_BUDGET_MS
  let skipped = 0
  const keep = (hit: CanvasSearchHit) => {
    if (matches.length < (input.limit ?? Infinity)) matches.push(hit)
  }

  /* each document builds only the matches still wanted: the total is counted
     exactly, and a canvas holding the word in every cell does not make the
     search build a million snippets to throw away */
  const room = () => Math.max(0, (input.limit ?? Infinity) - matches.length)
  let complete = true
  let searchedComponents = 0
  let componentsSkipped = 0
  const stopAt = (index: number) => {
    complete = false
    skipped = onPage.length - index
    componentsSkipped = components.length
  }
  for (const [index, frame] of onPage.entries()) {
    if (Date.now() > deadline) {
      stopAt(index)
      break
    }
    const pageId = framePageId(canvas, frame)
    const page = { page_id: pageId, page_name: pageNames.get(pageId) }
    const main = mains.get(frame.id)
    const found = searchHtml(frame.html, input.query, {
      matchCase,
      limit: room(),
      deadline,
      skip: main ? (el) => main.has(markedWith(el, DOOP_ATTR.component) ?? '') : undefined,
    })
    total += found.count
    for (const match of found.matches) keep({ ...match, frame_id: frame.id, frame_name: frame.name, ...page })
    if (!found.complete) {
      stopAt(index + 1)
      break
    }
  }

  /* component templates cost the same per document as a frame, so they get the
     same deadline instead of running unbounded after the frames are done */
  for (const [index, def] of components.entries()) {
    if (Date.now() > deadline) {
      complete = false
      componentsSkipped = components.length - index
      break
    }
    const who = { component_id: def.id, component_name: def.name, instances: usage.get(def.id)?.instances ?? 0 }
    const found = searchHtml(def.template, input.query, { matchCase, limit: room(), deadline })
    searchedComponents += 1
    total += found.count
    for (const match of found.matches) keep({ ...match, kind: 'component_default', ...who })
    /* a text prop's default is the template's own content, already searched;
       an enum's or a boolean's is not in the markup at all */
    if (!found.complete) {
      complete = false
      componentsSkipped = components.length - searchedComponents
      /* its props were not read either: this template stopped part way */
      break
    }
    for (const prop of def.props) {
      if (prop.default && holdsQuery(prop.default, input.query, matchCase)) {
        total += 1
        keep({ kind: 'component_default', field: `props.${prop.name}`, snippet: prop.default, ...who })
      }
    }
  }

  return {
    matches,
    total,
    complete,
    searched: { frames: onPage.length - skipped, components: searchedComponents },
    skipped,
    components_skipped: componentsSkipped,
  }
}

/**
 * What a stopped search did not reach, in one sentence. Says which part stopped
 * — frames, components, or both — because "the total is a minimum" without
 * naming the gap leaves an agent unable to tell whether templates were covered.
 */
export function edgeNote(found: CanvasSearchResult): string {
  const parts: string[] = []
  if (found.skipped)
    parts.push(`only ${found.searched.frames} of ${found.searched.frames + found.skipped} frames were searched`)
  if (found.components_skipped)
    parts.push(
      `only ${found.searched.components} of ${
        found.searched.components + found.components_skipped
      } component templates were searched`,
    )
  const gap = parts.length ? parts.join(' and ') : 'the walk was cut short'
  return `This canvas is larger than one call can read: ${gap}, so the total is a minimum and a match may be in what was not read. Narrow the search with page_id, or search again for the part still missing.`
}
