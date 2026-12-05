/**
 * Whether an `edit_frame_html` find/replace can change how a frame looks, and
 * so whether the agent is asked to screenshot it afterwards.
 *
 * Screenshotting every edit is the guidance, but the nudge that demands it is
 * not free: on a canvas-wide rename an agent made ~45 edits that only swapped
 * a name or a slug, got 45 identical instructions to review fit and contrast,
 * and learned to skip them (#648). The nudge earns its tokens only when the
 * edit could have changed the rendering — a tag, a style attribute, a class, a
 * CSS declaration or a CSS block. A string that appears as text or as an
 * attribute value does not.
 */

/** How much the edit can change what the frame looks like. */
export type EditReach = 'visual' | 'text'

/** Tags, and anything else that changes the document's structure. */
const MARKUP = /[<>]/
/** An attribute whose change restyles the element or the page. `=` alone is
 *  not a signal: an input's `value` or an image's `alt` is text on screen. */
const STYLE_ATTRIBUTE = /\b(?:style|class|id)\s*=/
/** Everything inside <style> or an inline style is CSS. */
const CSS_BLOCK = /[{}]/
/** A declaration lifted out of its block keeps its property name, which is
 *  what tells a colour change from a renamed person. */
const CSS_PROPERTY =
  /(?:^|[\s;"'{])(?:color|background|border|outline|box-shadow|text-shadow|font|line-height|letter-spacing|text-align|text-decoration|opacity|display|position|inset|top|right|bottom|left|z-index|width|height|min-|max-|margin|padding|gap|flex|grid|transform|transition|animation|overflow|cursor|fill|stroke|content|filter|backdrop|aspect-ratio|scale|rotate|translate)\b/i

/** `visual` when either side of the edit carries markup, a style/class
 *  attribute, or CSS; `text` when it is a value shown in the document. */
export function editReach(find: string, replace: string): EditReach {
  for (const side of [find, replace]) {
    if (MARKUP.test(side) || STYLE_ATTRIBUTE.test(side) || CSS_BLOCK.test(side) || CSS_PROPERTY.test(side))
      return 'visual'
    /* `margin-inline-start:` and friends: property names grow with the spec */
    if (/(?:^|[\s;"'{])(?:[a-z]+-){1,3}[a-z]+\s*:\s*\S/i.test(side)) return 'visual'
  }
  return 'text'
}
