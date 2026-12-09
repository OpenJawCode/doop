import { describe, expect, it } from 'vitest'
import { DOOP_ATTR } from '../shared/doopAttrs.ts'
import { type DesignToken } from '../shared/designTokens.ts'
import { composeFrame, sharedDependencies, stripSharedBlocks, syncUiSdkHead } from '../shared/frameCompose.ts'
import { UI_SDK_BASE, UI_SDK_VERSION, stripUiSdkBlocks, uiSdkTagsUsed } from '../shared/uiSdk.ts'

/**
 * The UI SDK (`@ui-sdk/web`): a document that names a `ui-*` tag is composed with the
 * SDK's stylesheet, a bridge from the canvas's tokens to the SDK's `--ui-*` roles, and
 * a static import of exactly the element modules its tags need — never the lazy
 * loader, which loses the race against a screenshot. A document that names none is
 * untouched.
 */

const frame = (body: string, head = '') => `<!doctype html><html><head>${head}</head><body>${body}</body></html>`

const resources = (tokens: DesignToken[]) => ({ tokens, themes: ['light'], components: [] })

function token(name: string, value: string, order = 0): DesignToken {
  return { name, type: 'color', value, order, updatedAt: 0, updatedBy: 'test' }
}

describe('uiSdkTagsUsed', () => {
  it('maps tags to element modules, longest family first', () => {
    expect(uiSdkTagsUsed('<ui-button>Save</ui-button>')).toEqual(['button'])
    expect(uiSdkTagsUsed('<ui-select><ui-select-item value="a">A</ui-select-item></ui-select>')).toEqual(['select'])
    /* `ui-alert-dialog-title` is the alert-dialog family, not a `dialog` one */
    expect(uiSdkTagsUsed('<ui-alert-dialog-title>T</ui-alert-dialog-title>')).toEqual(['alert-dialog'])
    /* the singular of a plural module resolves to the module's own file */
    expect(uiSdkTagsUsed('<ui-tab value="a">A</ui-tab>')).toEqual(['tabs'])
  })

  it('finds nothing in a document without a ui- tag', () => {
    expect(uiSdkTagsUsed('<div class="ui-button">not a tag</div>')).toEqual([])
  })

  it('ignores a tag the SDK does not ship', () => {
    expect(uiSdkTagsUsed('<ui-nonexistent>')).toEqual([])
  })
})

describe('syncUiSdkHead', () => {
  it('leaves a document that names no ui- tag exactly as it was', () => {
    const html = frame('<p>plain</p>')
    expect(syncUiSdkHead(html, [])).toBe(html)
  })

  it('puts the stylesheet, the token bridge and one import per module in the head', () => {
    const html = syncUiSdkHead(frame('<ui-switch></ui-switch><ui-button>Go</ui-button>'), [
      token('--accent', '#f00'),
      token('--surface', '#fff'),
    ])
    expect(html).toContain(
      `<link rel="stylesheet" ${DOOP_ATTR.uiSdk}="css" href="${UI_SDK_BASE}/web.css?v=${UI_SDK_VERSION}">`,
    )
    expect(html).toContain(`import '${UI_SDK_BASE}/web/button.js?`)
    expect(html).toContain(`import '${UI_SDK_BASE}/web/switch.js?`)
    /* the bridge is aliases to the canvas's tokens, so resolution stays per theme */
    expect(html).toContain('--ui-primary:var(--accent)')
    expect(html).toContain('--ui-background:var(--surface)')
  })

  it('never doubles a block it put in, and takes a stale one out', () => {
    const once = syncUiSdkHead(frame('<ui-switch></ui-switch>'), [])
    const twice = syncUiSdkHead(once, [])
    expect(twice).toBe(once)
    /* a document that no longer names a tag loses the SDK again */
    const withoutTag = syncUiSdkHead(once.replace('<ui-switch></ui-switch>', '<p>x</p>'), [])
    expect(withoutTag).not.toContain(DOOP_ATTR.uiSdk)
  })

  it('does not override a canvas that already defines an SDK property', () => {
    const html = syncUiSdkHead(frame('<ui-button>Go</ui-button>'), [
      token('--ui-primary', '#f00'),
      token('--accent', '#0f0'),
    ])
    expect(html).toContain(`<style ${DOOP_ATTR.uiSdk}="tokens">`)
    expect(html).not.toContain('--ui-primary:var(--accent)')
  })
})

describe('composeFrame with the SDK', () => {
  it('composes and strips back to the source', () => {
    const source = frame('<ui-checkbox default-checked></ui-checkbox>')
    const composed = composeFrame(source, resources([token('accent', '#f00')]))
    expect(composed.html).toContain(`import '${UI_SDK_BASE}/web/checkbox.js?`)
    expect(stripSharedBlocks(composed.html)).toBe(source)
  })

  it('counts a token the bridge reads as a dependency', () => {
    const deps = sharedDependencies(frame('<ui-button>Go</ui-button>'), resources([token('accent', '#f00')]))
    expect(deps.tokens).toContain('--accent')
  })

  it('composes the same document from a source and from a composed one', () => {
    const source = frame('<ui-switch default-checked></ui-switch>')
    const res = resources([token('accent', '#f00')])
    const once = composeFrame(source, res).html
    expect(composeFrame(once, res).html).toBe(once)
  })
})

describe('stripUiSdkBlocks', () => {
  it('is a no-op on a document without blocks', () => {
    const html = frame('<ui-button>Go</ui-button>')
    expect(stripUiSdkBlocks(html)).toBe(html)
  })

  it('names the pinned SDK version the imports are relative to', () => {
    expect(UI_SDK_VERSION).toMatch(/^0\.1\.0-beta\.\d+$/)
  })
})
