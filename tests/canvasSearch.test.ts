import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../server/db/persist.ts', () => ({
  saveCanvas: () => {},
  refreshAssetRefs: () => {},
  saveFrame: () => {},
  saveActivity: () => {},
  saveFrameVersion: () => {},
  saveTask: () => {},
  saveComponent: () => {},
  deleteComponent: () => {},
}))

import { buildMcpServer } from '../server/mcp.ts'
import { store } from '../server/store.ts'
import * as propagation from '../server/propagation.ts'
import { searchHtml } from '../shared/canvasSearch.ts'
import { edgeNote, searchCanvas, SEARCH_BUDGET_MS } from '../server/canvasSearch.ts'
import type { Canvas } from '../shared/types.ts'

const OWNER = 'owner-1'

let client: Client

type ToolResponse = { content: { type: string; text?: string }[]; isError?: boolean }

type Hit = {
  kind: string
  element?: string
  field?: string
  snippet: string
  frame_id?: string
  frame_name?: string
  page_id?: string
  page_name?: string
  component_id?: string
  component_name?: string
  instances?: number
}

type SearchData = { matches: Hit[]; total: number; searched: { frames: number; components: number }; note?: string }

async function callJson(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const response = (await client.callTool({ name, arguments: { agent_name: 'Tester', ...args } })) as ToolResponse
  await propagation.whenIdle()
  expect(response.isError).toBeFalsy()
  const first = response.content.find((block) => block.type === 'text')?.text ?? ''
  return JSON.parse(first) as Record<string, unknown>
}

async function search(canvasId: string, args: Record<string, unknown>): Promise<SearchData> {
  return (await callJson('search_canvas', { canvas_id: canvasId, ...args })) as SearchData
}

const PAGE = (body: string) => `<!doctype html><html><head></head><body>${body}</body></html>`

beforeEach(async () => {
  for (const c of store.allCanvases()) store.canvases.delete(c.id)
  const server = buildMcpServer('Owner', OWNER)
  client = new Client({ name: 'canvas-search-test', version: '1.0.0' })
  const [a, b] = InMemoryTransport.createLinkedPair()
  await server.connect(b)
  await client.connect(a)
})

/* #646: nothing could answer "which frames hold this text?", so an agent read
   every frame (up to 270 KB each) or scripted the calls with a token it found
   on disk. The search has to cover what the rendered page actually shows,
   including the places a text-only find misses. */
describe('search_canvas', () => {
  it('finds text, an attribute value and a component default in one answer', async () => {
    const canvas = store.createCanvas('Canvas', OWNER)
    await callJson('create_frame', {
      canvas_id: canvas.id,
      name: 'Profile',
      html: PAGE(
        '<p>Signed in as Jane Doe</p><input placeholder="Jane Doe" /><img alt="Jane Doe at the desk" src="x.png" />',
      ),
    })
    await callJson('create_frame', {
      canvas_id: canvas.id,
      name: 'Settings',
      html: PAGE('<p>Nobody here</p>'),
    })
    await callJson('create_component', {
      canvas_id: canvas.id,
      name: 'Card',
      description: 'A record',
      html: '<div class="card"><span class="name">Jane Doe</span></div>',
    })

    const found = await search(canvas.id, { query: 'Jane Doe' })
    /* two frames the test wrote, plus the component's own main frame: only its
       main element is skipped, not everything else the frame holds */
    expect(found.searched.frames).toBe(3)
    expect(found.searched.components).toBe(1)

    const kinds = new Set(found.matches.map((match) => match.kind))
    expect(kinds).toContain('text')
    expect(kinds).toContain('attribute')
    expect(kinds).toContain('component_default')
    /* the frames that do not hold it are not in the answer */
    expect(found.matches.some((match) => match.frame_name === 'Settings')).toBe(false)
    expect(found.matches.find((match) => match.frame_name === 'Profile')?.page_name).toBeDefined()
    expect(found.matches.find((match) => match.component_name === 'Card')?.instances).toBe(0)
  })

  it('decodes an instance override, so the value is found as it reads not as JSON', async () => {
    const canvas = store.createCanvas('Canvas', OWNER)
    const made = await callJson('create_component', {
      canvas_id: canvas.id,
      name: 'Person',
      html: '<div class="person"><span class="name">Nobody</span></div>',
      props: [{ name: 'initials', type: 'text' }],
    })
    const componentId = (made.component as { id: string }).id
    await callJson('create_frame', {
      canvas_id: canvas.id,
      name: 'Team',
      html: PAGE(
        `<doop-use component="${componentId}" data-doop-overrides='{"parts":{"name":{"value":"Ada Lovelace"}}}'></doop-use>`,
      ),
    })

    const found = await search(canvas.id, { query: 'Ada Lovelace' })
    const override = found.matches.find((match) => match.kind === 'override')
    expect(override).toBeDefined()
    expect(override?.field).toContain('name')
    expect(override?.element).toBeDefined()
  })

  it('matches case only when asked, and counts every match even past the limit', async () => {
    const canvas = store.createCanvas('Canvas', OWNER)
    const many = Array.from({ length: 8 }, (_, i) => `<p>Ada ${i}</p>`).join('')
    await callJson('create_frame', { canvas_id: canvas.id, name: 'Team', html: PAGE(many) })

    expect((await search(canvas.id, { query: 'ada' })).total).toBe(8)
    expect((await search(canvas.id, { query: 'ada', match_case: true })).total).toBe(0)
    const capped = await search(canvas.id, { query: 'Ada', limit: 3 })
    expect(capped.matches).toHaveLength(3)
    expect(capped.total).toBe(8)
  })

  it('skips styling and script content, which shows nowhere on the page', async () => {
    const canvas = store.createCanvas('Canvas', OWNER)
    await callJson('create_frame', {
      canvas_id: canvas.id,
      name: 'Scripted',
      html: `<!doctype html><html><head><style>.a{color:red}</style></head><body><script>const name = "Jane"</script><p>Hello</p></body></html>`,
    })
    expect((await search(canvas.id, { query: 'Jane' })).total).toBe(0)
    expect((await search(canvas.id, { query: 'color' })).total).toBe(0)
  })

  it('names the page it only searched when a page_id narrows it', async () => {
    const canvas = store.createCanvas('Canvas', OWNER)
    await callJson('create_canvas_page', { canvas_id: canvas.id, name: 'Second' })
    const pages = (await callJson('get_canvas', { canvas_id: canvas.id })).pages as { id: string; name: string }[]
    expect(pages.length).toBe(2)
    const second = pages[1]!
    await callJson('create_frame', { canvas_id: canvas.id, name: 'One', html: PAGE('<p>Ada here</p>') })
    await callJson('create_frame', {
      canvas_id: canvas.id,
      name: 'Two',
      pageId: second.id,
      html: PAGE('<p>Ada there</p>'),
    })

    const all = await search(canvas.id, { query: 'Ada' })
    expect(all.total).toBe(2)
    const narrowed = await search(canvas.id, { query: 'Ada', page_id: second.id })
    expect(narrowed.total).toBe(1)
    expect(narrowed.matches[0]?.page_name).toBe('Second')
    expect(narrowed.searched.frames).toBe(1)
  })

  it('says what it looked at when nothing matches, instead of an empty answer', async () => {
    const canvas = store.createCanvas('Canvas', OWNER)
    await callJson('create_frame', { canvas_id: canvas.id, name: 'Empty', html: PAGE('<p>Nothing</p>') })
    const found = await search(canvas.id, { query: 'Jane Doe' })
    expect(found.total).toBe(0)
    expect(found.note).toMatch(/Nothing on this canvas holds that text/)
  })
})

describe('the review findings on #809', () => {
  it('finds a value stored with a non-breaking space, entity or literal', async () => {
    const canvas = store.createCanvas('Canvas', OWNER)
    await callJson('create_frame', {
      canvas_id: canvas.id,
      name: 'Entity',
      html: PAGE('<p>Ada&nbsp;Lovelace</p><p>Ada\u00a0Lovelace</p>'),
    })
    /* a query with none of the escape characters must still reach both forms */
    expect((await search(canvas.id, { query: 'Ada Lovelace' })).total).toBe(2)
  })

  it('never skips a document that only holds the query encoded', () => {
    const one = (html: string) => searchHtml(`<body>${html}</body>`, 'Ada Lovelace').count
    expect(one('Ada&nbsp;Lovelace')).toBe(1)
    expect(one('Ada&#160;Lovelace')).toBe(1)
    expect(one('Ada&#xA0;Lovelace')).toBe(1)
    expect(one('Ada\u00a0Lovelace')).toBe(1)
    expect(one('AdaLovelace')).toBe(0)
    /* a tab or newline in the query may be stored as an entity: parsed, not scanned */
    expect(searchHtml('<body><p>a\tb</p></body>', 'a\tb').count).toBe(1)
    expect(searchHtml('<body><p>a&#9;b</p></body>', 'a\tb').count).toBe(1)
  })

  it('still searches the rest of a frame that hosts a component main', async () => {
    const canvas = store.createCanvas('Canvas', OWNER)
    const made = await callJson('create_component', {
      canvas_id: canvas.id,
      name: 'Badge',
      html: '<div class="badge">New</div>',
    })
    const mainFrameId = made.main_frame_id as string | undefined
    expect(mainFrameId).toBeDefined()
    /* other content lands in the same frame after the main was made: a screen
       turned partly into a component still holds the rest of its text */
    const frame = store.getFrame(mainFrameId!)!
    await callJson('edit_frame_html', {
      frame_id: frame.id,
      old_str: '</body>',
      new_str: '<p>Ada elsewhere</p></body>',
    })

    const found = await search(canvas.id, { query: 'Ada' })
    expect(found.total).toBe(1)
    expect(found.matches[0]?.frame_id).toBe(frame.id)
    /* and the main's own text is reported once, as the template */
    expect(
      (await search(canvas.id, { query: 'New' })).matches.filter((m) => m.kind === 'component_default').length,
    ).toBe(1)
  })

  it('names the field a prop lives under instead of dropping it', async () => {
    const canvas = store.createCanvas('Canvas', OWNER)
    const made = await callJson('create_component', {
      canvas_id: canvas.id,
      name: 'Avatar',
      /* the props must be bound to a part, or the engine records neither */
      html: '<div class="a" data-doop-part="card"><span data-doop-part="s" data-doop-prop="status">x</span><span data-doop-part="p" data-doop-prop="avatar">y</span></div>',
      props: [
        { name: 'status', type: 'text' },
        { name: 'avatar', type: 'text' },
      ],
    })
    const id = (made.component as { id: string }).id
    await callJson('create_frame', {
      canvas_id: canvas.id,
      name: 'Header',
      html: PAGE(`<doop-use component="${id}" status="Away" avatar="calm"></doop-use>`),
    })
    /* `status` and `avatar` are six letters: a rule that drops segments by
       their shape erases exactly these and hands back an empty field */
    expect((await search(canvas.id, { query: 'Away' })).matches[0]?.field).toBe('status')
    expect((await search(canvas.id, { query: 'calm' })).matches[0]?.field).toBe('avatar')
  })

  it('reads a nested override as the attribute it sets, not its part key', () => {
    /* the shape a prop set on an instance takes in storage: its part key, an
       `attrs` record, and the attribute the value really belongs to */
    const html = `<div data-doop-instance="abc" data-doop-overrides='{"kypo":{"attrs":{"data-doop-props":"{\\"status\\":\\"Away\\"}"}}}'></div>`
    const hits = searchHtml(html, 'Away').matches
    expect(hits).toHaveLength(1)
    expect(hits[0]?.field).toBe('status')
    /* a part key with an ordinary attribute override keeps the attribute */
    const part = `<div data-doop-instance="abc" data-doop-overrides='{"hero":{"attrs":{"title":"Away"}}}'></div>`
    expect(searchHtml(part, 'Away').matches[0]?.field).toBe('title')
  })

  it('says how many component templates it read when it stops early', () => {
    const frame = (id: string) => ({
      id,
      name: id,
      pageId: 'p',
      x: 0,
      y: 0,
      width: 1,
      height: 1,
      html: PAGE('<p>Nothing</p>'),
    })
    const def = (id: string) => ({
      id,
      name: id,
      status: 'active',
      template: PAGE('<p>Ada</p>'),
      props: [],
      mainFrameId: null,
    })
    const canvas = {
      id: 'c1',
      name: 'Big',
      pages: [{ id: 'p', name: 'Page 1' }],
      frames: [frame('f1')],
      components: [def('d1'), def('d2'), def('d3')],
    } as unknown as Canvas

    /* the frame reads; the first component's template starts; the budget is
       spent inside the second one */
    const now = Date.now()
    let calls = 0
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => (calls++ < 3 ? now : now + SEARCH_BUDGET_MS + 1))
    try {
      const found = searchCanvas(canvas, { query: 'Ada' })
      expect(found.complete).toBe(false)
      expect(found.searched.frames).toBe(1)
      expect(found.components_skipped).toBeGreaterThan(0)
      expect(found.searched.components + found.components_skipped).toBe(3)
      expect(edgeNote(found)).toMatch(/component templates were searched/)
    } finally {
      spy.mockRestore()
    }
  })
})

describe('searchCanvas', () => {
  it('stops at its budget and says so, instead of holding the call open', () => {
    const frame = (id: string) => ({
      id,
      name: id,
      pageId: 'p',
      x: 0,
      y: 0,
      width: 1,
      height: 1,
      html: PAGE('<p>Ada</p>'),
    })
    const canvas = {
      id: 'c1',
      name: 'Big',
      pages: [{ id: 'p', name: 'Page 1' }],
      frames: [frame('f1'), frame('f2'), frame('f3')],
      components: [],
    } as unknown as Canvas

    /* the first frame reads, then the budget is spent: two calls set the
       deadline and pass its first check, every later one is past it */
    const now = Date.now()
    let calls = 0
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => (calls++ < 2 ? now : now + SEARCH_BUDGET_MS + 1))
    try {
      const found = searchCanvas(canvas, { query: 'Ada' })
      expect(found.complete).toBe(false)
      expect(found.skipped).toBe(2)
      expect(found.searched.frames).toBe(1)
      expect(found.total).toBe(1)
    } finally {
      spy.mockRestore()
    }
  })
})

describe('searchHtml', () => {
  it('reads a value inside a style or class attribute as neither', () => {
    /* markup a person wrote to be changed, not the frame's own theme */
    const { matches } = searchHtml('<div class="hero Jane">x</div>', 'hero')
    expect(matches).toHaveLength(0)
  })

  it('does not report Doop bookkeeping attributes a person cannot see', () => {
    expect(searchHtml('<div data-doop-id="abc123" data-doop-rev="4">x</div>', 'abc123').matches).toHaveLength(0)
  })
})
