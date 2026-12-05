/**
 * `search_canvas`: where a string appears on a canvas, in one call (#646).
 *
 * Without it, a rename meant `get_frame` over every frame (up to 270 KB each)
 * — and one agent worked around the gap by reading its MCP client's OAuth
 * token off disk and scripting those calls. The answer has to cover more than
 * frame text: a component's placeholder lives in its template and its prop
 * defaults, and an instance can override a part without the frame showing it.
 */

import { activeComponents } from '../shared/components.ts'
import { searchHtml, type CanvasMatch } from '../shared/canvasSearch.ts'
import { canvasPages, framePageId } from '../shared/pages.ts'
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
  searched: { frames: number; components: number }
  /** frames still unread when the deadline stopped it (zero when complete) */
  skipped: number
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

const contains = (value: string, query: string, matchCase: boolean) =>
  (matchCase ? value : value.toLowerCase()).includes(matchCase ? query : query.toLowerCase())

/** The matches, with names and the page each frame is on. Component mains are
 *  not also reported as frames: their markup is the template, and one match
 *  reported twice reads as two things to change. */
export function searchCanvas(canvas: Canvas, input: CanvasSearchInput): CanvasSearchResult {
  const matchCase = input.matchCase === true
  const pageNames = new Map(canvasPages(canvas).map((page) => [page.id, page.name]))
  const components = activeComponents(canvas.components)
  const usage = usageByComponent(canvas)
  const mainFrames = new Set(components.flatMap((def) => (def.mainFrameId ? [def.mainFrameId] : [])))
  const frames = canvas.frames.filter((frame) => !frame.demo && !mainFrames.has(frame.id))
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
  const stopAt = (index: number) => {
    complete = false
    skipped = onPage.length - index
  }
  for (const [index, frame] of onPage.entries()) {
    if (Date.now() > deadline) {
      stopAt(index)
      break
    }
    const pageId = framePageId(canvas, frame)
    const page = { page_id: pageId, page_name: pageNames.get(pageId) }
    const found = searchHtml(frame.html, input.query, { matchCase, limit: room(), deadline })
    total += found.count
    for (const match of found.matches) keep({ ...match, frame_id: frame.id, frame_name: frame.name, ...page })
    if (!found.complete) {
      stopAt(index + 1)
      break
    }
  }

  for (const def of complete ? components : []) {
    const who = { component_id: def.id, component_name: def.name, instances: usage.get(def.id)?.instances ?? 0 }
    const found = searchHtml(def.template, input.query, { matchCase, limit: room() })
    total += found.count
    for (const match of found.matches) keep({ ...match, kind: 'component_default', ...who })
    /* a text prop's default is the template's own content, already searched;
       an enum's or a boolean's is not in the markup at all */
    for (const prop of def.props) {
      if (prop.default && contains(prop.default, input.query, matchCase)) {
        total += 1
        keep({ kind: 'component_default', field: `props.${prop.name}`, snippet: prop.default, ...who })
      }
    }
  }

  return {
    matches,
    total,
    complete,
    searched: { frames: complete ? onPage.length : onPage.length - skipped, components: components.length },
    skipped,
  }
}
