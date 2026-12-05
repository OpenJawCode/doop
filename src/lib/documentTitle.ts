/** The browser tab's title, which `index.html` sets once and nothing updated
 *  (#777): every Doop tab read "Doop — designed by Agents & Humans", so
 *  history, tab search and several open tabs were indistinguishable. The
 *  desktop shell already labels its tabs from the canvas name (`ensureTab`);
 *  this is the browser's half.
 *
 *  Kept as pure functions over the store's state so the title a given state
 *  produces is testable without a DOM. */

import { canvasPages } from '../../shared/pages'
import type { Canvas } from '../../shared/types'

type Named = Pick<Canvas, 'id' | 'name'> & Partial<Pick<Canvas, 'pages'>>

/** What `index.html` ships: the title every screen that is not a canvas keeps. */
export const DEFAULT_TITLE = 'Doop — designed by Agents & Humans'

/**
 * The title for an open canvas. `<Canvas> — Doop`, and with more than one page
 * `<Page> · <Canvas> — Doop`, because the page is what a person switches
 * between and two pages of one canvas must not read the same in history.
 *
 * A store whose canvas is not this canvas yet (the brief lag after navigating)
 * leaves the default title alone rather than naming the previous canvas.
 */
export function canvasDocumentTitle(
  canvas: Named | null,
  activePageId: string | null | undefined,
  openCanvasId: string,
): string {
  if (!canvas || canvas.id !== openCanvasId) return DEFAULT_TITLE
  const name = canvas.name.trim() || 'Untitled canvas'
  const pages = canvasPages(canvas as Canvas)
  if (pages.length < 2) return `${name} — Doop`
  const page = pages.find((candidate) => candidate.id === activePageId) ?? pages[0]!
  return `${page.name} · ${name} — Doop`
}
