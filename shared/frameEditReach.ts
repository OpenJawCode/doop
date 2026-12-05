/**
 * Whether an `edit_frame_html` find/replace can change how a frame looks, and
 * so whether the agent is asked to screenshot it afterwards.
 *
 * Screenshotting every edit is the guidance, but the nudge that demands it is
 * not free: on a canvas-wide rename an agent made ~45 edits that only swapped
 * a name or a slug, got 45 identical instructions to review fit and contrast,
 * and learned to skip them (#648). The nudge earns its tokens only when the
 * edit could have changed the rendering.
 *
 * Most of that is visible in the strings — a tag, a `style=` attribute, a CSS
 * declaration. The case strings cannot answer on their own is a bare value:
 * `#111` → `#c00` is a colour change inside `color:#111` and a copy edit
 * inside a paragraph. So when the frame's document is passed in, where the text
 * sits decides: inside a `<style>` block or a `style` attribute, a value is
 * styling even without a property name beside it. The document is read after
 * the edit, when the new text is the one in the frame, so a find that matched
 * a different byte form (entities, pasted markup) does not lose its context.
 */

/** How much the edit can change what the frame looks like. */
export type EditReach = 'visual' | 'text'

/** Tags, and anything else that changes the document's structure. */
const MARKUP = /[<>]/
/** An attribute whose change restyles the element or the page. */
const STYLE_ATTRIBUTE = /\b(?:style|class|id)\s*=/
/** A declaration, which needs a property name AND its colon: `Top stories` is
 *  prose, `top: 0` is styling. */
const CSS_DECLARATION =
  /\b(?:color|background|border|outline|box-shadow|text-shadow|font|line-height|letter-spacing|text-align|text-decoration|opacity|display|position|inset|top|right|bottom|left|z-index|width|height|min|max|margin|padding|gap|flex|grid|transform|transition|animation|overflow|cursor|fill|stroke|content|filter|backdrop|aspect-ratio|scale|rotate|translate)\s*:/i
/** `margin-inline-start: 0`, and other property names the spec grows. */
const HYPHENATED_DECLARATION = /(?:^|[\s;"'{])[a-z]+(?:-[a-z]+)+\s*:\s*\S/i

function insideStyleBlock(html: string, index: number): boolean {
  const open = html.lastIndexOf('<style', index)
  if (open < 0) return false
  return html.lastIndexOf('</style', index) < open
}

/** A `style="..."` (or single-quoted) attribute whose value spans `index`. */
function insideStyleAttribute(html: string, index: number): boolean {
  const tagStart = html.lastIndexOf('<', index)
  const tagEnd = html.indexOf('>', index)
  if (tagStart < 0 || tagEnd < 0) return false
  const tag = html.slice(tagStart, tagEnd)
  const offset = index - tagStart
  for (const match of tag.matchAll(/\bstyle\s*=\s*(["'])([\s\S]*?)\1/gi)) {
    const valueStart = (match.index ?? 0) + match[0].indexOf(match[1]!) + 1
    const valueEnd = valueStart + match[2]!.length
    if (offset >= valueStart && offset < valueEnd) return true
  }
  return false
}

/** `visual` when either side of the edit carries markup, a style/class
 *  attribute or CSS, or when the match sits inside CSS in `htmlBefore`; `text`
 *  when the edit is a value shown in the document. */
export function editReach(find: string, replace: string, htmlAfter?: string): EditReach {
  for (const side of [find, replace]) {
    if (
      MARKUP.test(side) ||
      STYLE_ATTRIBUTE.test(side) ||
      CSS_DECLARATION.test(side) ||
      HYPHENATED_DECLARATION.test(side)
    )
      return 'visual'
  }
  if (htmlAfter) {
    /* the replacement is in the document now; the find may not be, verbatim */
    for (const [needle, html] of [
      [replace, htmlAfter],
      [find, htmlAfter],
    ] as const) {
      if (!needle) continue
      const at = html.indexOf(needle)
      if (at >= 0 && (insideStyleBlock(html, at) || insideStyleAttribute(html, at))) return 'visual'
    }
  }
  return 'text'
}
