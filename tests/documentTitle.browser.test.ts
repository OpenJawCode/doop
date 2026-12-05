import { beforeEach, describe, expect, it } from 'vitest'
import type { Page } from 'puppeteer-core'
import { DEFAULT_TITLE } from '../src/lib/documentTitle'
import { canvasFrame, openCanvasPage } from './canvasPageFixture'
import { pagePerTest } from './browser'

/* #777: every browser tab read "Doop — designed by Agents & Humans", so a
   canvas could not be found in history or told apart from another tab. These
   drive the real canvas page, with the room's socket stubbed, and read the
   browser's own title. */

const frame = (id: string, pageId?: string) => ({
  ...canvasFrame({ id, name: id, x: 0, y: 0, width: 400, height: 300 }),
  pageId,
})

describe('the browser tab title', () => {
  const pages = pagePerTest()
  let page: Page

  beforeEach(async () => {
    page = await pages.open()
  })

  it('names the open canvas', async () => {
    await openCanvasPage(page, [frame('one')], '', { name: 'Acme landing' })
    expect(await page.title()).toBe('Acme landing — Doop')
  })

  it('puts the open page first when the canvas has more than one', async () => {
    const canvas = {
      name: 'Acme',
      pages: [
        { id: 'c:page1', name: 'Overview' },
        { id: 'c:page2', name: 'Pricing' },
      ],
    }
    await openCanvasPage(page, [frame('one', 'c:page1'), frame('two', 'c:page2')], '?page=c:page2', canvas)
    expect(await page.title()).toBe('Pricing · Acme — Doop')
  })

  it('restores the default title when the canvas page unmounts', async () => {
    await openCanvasPage(page, [frame('one')], '', { name: 'Acme' })
    expect(await page.title()).toBe('Acme — Doop')
    await page.evaluate(() => window.canvasPageHarness.unmount())
    expect(await page.title()).toBe(DEFAULT_TITLE)
  })

  it('follows a rename while the canvas is open', async () => {
    await openCanvasPage(page, [frame('one')], '', { name: 'Before' })
    expect(await page.title()).toBe('Before — Doop')
    await page.evaluate(() => window.canvasPageHarness.seed([], { name: 'After' }))
    await page.waitForFunction(() => document.title === 'After — Doop', undefined, { timeout: 5000 })
  })
})
