import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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

const OWNER = 'owner-1'
const REVIEW_NUDGE = 'You have not seen this design yet.'
const TEXT_EDIT_NOTE = 'Text-only edit: nothing visible changed'

let client: Client

type ToolResponse = { content: { type: string; text?: string }[]; isError?: boolean }

async function callText(name: string, args: Record<string, unknown>): Promise<string> {
  const response = (await client.callTool({ name, arguments: { agent_name: 'Tester', ...args } })) as ToolResponse
  await propagation.whenIdle()
  expect(response.isError).toBeFalsy()
  return response.content.flatMap((block) => (block.type === 'text' ? [block.text ?? ''] : [])).join('\n')
}

/** The JSON block of a result, which is the first one: a nudge may follow it. */
async function callJson(name: string, args: Record<string, unknown>): Promise<{ frame: { id: string } }> {
  const response = (await client.callTool({ name, arguments: { agent_name: 'Tester', ...args } })) as ToolResponse
  await propagation.whenIdle()
  expect(response.isError).toBeFalsy()
  const first = response.content.find((block) => block.type === 'text')?.text ?? ''
  return JSON.parse(first)
}

async function framed(canvasId: string, body: string) {
  const data = await callJson('create_frame', {
    canvas_id: canvasId,
    name: 'Screen',
    html: `<!doctype html><html><head><style>.price{color:#111}</style></head><body>${body}</body></html>`,
  })
  return data.frame.id as string
}

beforeEach(async () => {
  for (const c of store.allCanvases()) store.canvases.delete(c.id)
  const server = buildMcpServer('Owner', OWNER)
  client = new Client({ name: 'edit-nudge-test', version: '1.0.0' })
  const [a, b] = InMemoryTransport.createLinkedPair()
  await server.connect(b)
  await client.connect(a)
})

afterEach(async () => {
  await client.close()
  vi.restoreAllMocks()
})

/* The screenshot nudge fires on every edit_frame_html, including a rename that
   cannot change the rendering — the noise that teaches agents to skip it (#648). */
describe('the post-edit screenshot nudge', () => {
  it('is left out of a text-only edit', async () => {
    const canvas = store.createCanvas('Canvas', OWNER)
    const frameId = await framed(canvas.id, '<p class="price">Jane Doe</p>')

    const text = await callText('edit_frame_html', { frame_id: frameId, old_str: 'Jane Doe', new_str: 'Alex Rivera' })
    expect(text).toContain(TEXT_EDIT_NOTE)
    expect(text).not.toContain(REVIEW_NUDGE)
  })

  it('stays for an edit that changes a style, because the frame may now look wrong', async () => {
    const canvas = store.createCanvas('Canvas', OWNER)
    const frameId = await framed(canvas.id, '<p class="price">Jane Doe</p>')

    const text = await callText('edit_frame_html', {
      frame_id: frameId,
      old_str: 'color:#111',
      new_str: 'color:#c00',
    })
    expect(text).toContain(REVIEW_NUDGE)
    expect(text).not.toContain(TEXT_EDIT_NOTE)
  })

  it('stays when only a value changes inside CSS, because the colour changed', async () => {
    const canvas = store.createCanvas('Canvas', OWNER)
    const frameId = await framed(canvas.id, '<p class="price">Jane Doe</p>')

    /* the find is a bare value: no property name in either string to classify */
    const text = await callText('edit_frame_html', { frame_id: frameId, old_str: '#111', new_str: '#c00' })
    expect(text).toContain(REVIEW_NUDGE)
    expect(text).not.toContain(TEXT_EDIT_NOTE)
  })

  it('stays when a text edit grows the markup around it', async () => {
    const canvas = store.createCanvas('Canvas', OWNER)
    const frameId = await framed(canvas.id, '<p class="price">Jane Doe</p>')

    const text = await callText('edit_frame_html', {
      frame_id: frameId,
      old_str: 'Jane Doe',
      new_str: '<strong>Jane Doe</strong>',
    })
    expect(text).toContain(REVIEW_NUDGE)
  })
})
