import { DOOP_ATTR } from './doopAttrs.ts'

/**
 * The UI SDK (`@ui-sdk/web`, vercel-labs/ui): around 60 unstyled, light-DOM Web Components
 * that carry behaviour, keyboard handling and ARIA — `<ui-switch>`, `<ui-select>`,
 * `<ui-dialog>`, `<ui-tabs>`. A frame builds with the tags and keeps owning the look:
 * the components ship no design of their own, and the canvas's tokens are what they
 * are told to paint with.
 *
 * What a document using them needs is composed in from here, the way a component's
 * stylesheet is (`shared/frameCompose.ts`):
 *
 *  - `<link data-doop-ui-sdk="css">` — the SDK's stylesheet, a token layer plus the
 *    `[data-slot]` display rules its behaviour assumes
 *  - `<style data-doop-ui-sdk="tokens">` — the canvas's design tokens mapped onto the
 *    SDK's `--ui-*` custom properties, so a component looks designed by default
 *  - `<script type="module" data-doop-ui-sdk="elements">` — imports exactly the element
 *    modules the document writes tags for
 *
 * and `stripUiSdkBlocks` takes them out again. A document with no `ui-*` tag gets
 * nothing at all. The tags are upgraded synchronously by those imports, which is what
 * makes a frame screenshot show them rendered rather than as plain text: the SDK's own
 * loader (`web.js`) discovers tags and fetches their module lazily, which loses every
 * race against a capture.
 */

/** Pinned in `package.json`; the version is part of what a frame renders. */
export const UI_SDK_VERSION = '0.1.0-beta.24'

/** Where `server/index.ts` mounts `node_modules/@ui-sdk/web/browser`. */
export const UI_SDK_BASE = '/ui-sdk'

/** `browser/web/`, one module per tag family, exactly the SDK's loader's own list —
 *  `ui-select-item` is part of `select`, and `core.js` is brought by them. */
const UI_SDK_MODULES = [
  'accordion',
  'alert-dialog',
  'autocomplete',
  'avatar',
  'button',
  'calendar',
  'carousel',
  'checkbox',
  'collapsible',
  'color-picker',
  'combobox',
  'command',
  'date-input',
  'date-picker',
  'dialog',
  'drawer',
  'field',
  'file-input',
  'hover-card',
  'image-cropper',
  'input',
  'label',
  'listbox',
  'menu',
  'menubar',
  'meter',
  'navigation-menu',
  'number-input',
  'otp-input',
  'overlays',
  'pagination',
  'password-input',
  'popover',
  'preferences',
  'progress',
  'radio',
  'rating',
  'resizable',
  'scroll-area',
  'segmented-control',
  'select',
  'separator',
  'slider',
  'switch',
  'tabs',
  'textarea',
  'time-input',
  'timeline',
  'toast',
  'toggle',
  'token-input',
  'toolbar',
  'tooltip',
  'tree',
  'trigger-menu',
  'waterfall',
] as const

/** The SDK's own rule: a tag belongs to the longest family it starts with, so
 *  `ui-select-item` loads `select` and `ui-alert-dialog-title` loads `alert-dialog`.
 *  The family's plural form is the module's file name (`ui-tab` → `tabs.js`). */
function moduleOf(tag: string): string | undefined {
  let bestForm = ''
  let best: string | undefined
  for (const name of UI_SDK_MODULES) {
    for (const form of [name, name.replace(/s$/, '')]) {
      if (tag !== form && !tag.startsWith(`${form}-`)) continue
      if (form.length <= bestForm.length) continue
      bestForm = form
      best = name
    }
  }
  return best
}

/** The element modules this document's tags need, in the order they sort. */
export function uiSdkTagsUsed(html: string): string[] {
  if (!html.includes('<ui-')) return []
  const used = new Set<string>()
  for (const match of html.matchAll(/<(ui-[a-z0-9]+(?:-[a-z0-9]+)*)/gi)) {
    const name = moduleOf(match[1]!.toLowerCase().slice(3))
    if (name) used.add(name)
  }
  return [...used].sort()
}

/**
 * The canvas token each `--ui-*` role is filled from, best name first. An alias, not a
 * copy of the value: `var(--accent)` resolves per theme, so a dark frame and a light
 * frame pass the same block. A canvas that already names the SDK's property wins over it.
 */
const TOKEN_ROLES: readonly (readonly [string, ...string[]])[] = [
  ['--ui-background', '--surface', '--background', '--bg', '--canvas'],
  ['--ui-foreground', '--ink', '--foreground', '--text', '--fg'],
  ['--ui-muted', '--surface-sunken', '--surface-muted', '--muted', '--bg-muted'],
  ['--ui-muted-foreground', '--ink-muted', '--muted-foreground', '--text-muted'],
  ['--ui-border', '--line', '--border', '--border-color'],
  ['--ui-input', '--line', '--input', '--border'],
  ['--ui-primary', '--accent', '--primary', '--brand'],
  ['--ui-primary-foreground', '--accent-ink', '--on-accent', '--primary-foreground'],
  ['--ui-destructive', '--danger', '--destructive', '--error', '--red'],
  ['--ui-ring', '--focus-ring', '--ring', '--accent'],
  ['--ui-radius', '--radius-control', '--radius', '--radius-md'],
  ['--ui-spacing', '--space-1', '--spacing'],
  ['--ui-font-sans', '--font-ui', '--font-sans', '--font-body'],
  ['--ui-font-mono', '--font-mono', '--font-code'],
  ['--ui-font-size', '--text-sm', '--font-size'],
  ['--ui-line-height', '--leading', '--line-height'],
]

/** The bridge between the canvas's tokens and the SDK's, as custom-property aliases. */
function tokenBridge(names: ReadonlySet<string>): string {
  /* a canvas token is stored bare (`accent`); the block names it `--accent` */
  const bare = new Set([...names].map((name) => name.replace(/^--/, '')))
  const pairs: string[] = []
  for (const [role, ...candidates] of TOKEN_ROLES) {
    if (bare.has(role.replace(/^--/, ''))) continue
    const source = candidates.find((name) => bare.has(name.replace(/^--/, '')))
    if (source) pairs.push(`${role}:var(--${source.replace(/^--/, '')})`)
  }
  return pairs.length ? `:root{${pairs.join(';')}}` : ''
}

/** The SDK's blocks for this document, ready to put in a head, or '' when it names
 *  no `ui-*` tag. `frameCompose` strips first, so stale blocks never double. */
export function uiSdkHeadBlocks(html: string, tokenNames: Iterable<string>): string {
  const tags = uiSdkTagsUsed(stripUiSdkBlocks(html))
  if (!tags.length) return ''
  const bridge = tokenBridge(new Set(tokenNames))
  /* the version is in every URL: a pinned SDK upgrade is a new cache key, so a
     frame cannot be served a stylesheet or module from the one before it */
  return [
    `<link rel="stylesheet" ${DOOP_ATTR.uiSdk}="css" href="${UI_SDK_BASE}/web.css?v=${UI_SDK_VERSION}">`,
    ...(bridge ? [`<style ${DOOP_ATTR.uiSdk}="tokens">\n${bridge}\n</style>`] : []),
    `<script type="module" ${DOOP_ATTR.uiSdk}="elements">\n${tags
      .map((tag) => `import '${UI_SDK_BASE}/web/${tag}.js?v=${UI_SDK_VERSION}'`)
      .join('\n')}\n</script>`,
  ].join('\n')
}

const UI_SDK_BLOCKS = new RegExp(
  `<link[^>]*\\s${DOOP_ATTR.uiSdk}(?:="[^"]*")?[^>]*>\\n?` +
    `|<style[^>]*\\s${DOOP_ATTR.uiSdk}(?:="[^"]*")?[^>]*>[\\s\\S]*?</style>\\n?` +
    `|<script[^>]*\\s${DOOP_ATTR.uiSdk}(?:="[^"]*")?[^>]*>[\\s\\S]*?</script>\\n?`,
  'gi',
)

/** The document without the SDK's blocks: its source, as a canvas stores it. */
export function stripUiSdkBlocks(html: string): string {
  return html.includes(DOOP_ATTR.uiSdk) ? html.replace(UI_SDK_BLOCKS, '') : html
}
