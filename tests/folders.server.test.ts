import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Client, startServer, type Server } from './harness.ts'

/**
 * The folder and canvas lifecycle tools against the REAL server (see
 * ./harness.ts): a real workspace, a real PGlite database with migration 0067
 * applied, real MCP calls over /mcp, and a reboot to prove the filing and the
 * thumbnail outlive the process.
 *
 * What these add to the hosted product's tool set is the point: list_folders,
 * create_folder, update_folder, delete_folder, move_canvas, delete_canvas and
 * set_canvas_thumbnail did not exist on a self-host before this.
 */

let server: Server
let owner: Client
let mate: Client
let stranger: Client
let ownerKey = ''
let mateKey = ''
let strangerKey = ''
let workspaceId = ''
let personalCanvasId = ''

interface ToolResult {
  isError: boolean
  text: string
  data?: unknown
}

const NEEDS_AGENT = new Set([
  'create_canvas',
  'create_frame',
  'move_canvas',
  'delete_canvas',
  'set_canvas_thumbnail',
  'update_canvas',
])

async function call(
  secret: string,
  name: string,
  args: Record<string, unknown> = {},
  { raw = false }: { raw?: boolean } = {},
): Promise<ToolResult> {
  if (!raw && NEEDS_AGENT.has(name) && !('agent_name' in args)) args = { agent_name: 'Tester', ...args }
  const res = await fetch(`${server.base}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${secret}`,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  })
  expect(res.status, `tools/call ${name} answered ${res.status}`).toBe(200)
  const body = (await res.json()) as {
    result: { isError?: boolean; content: { type: string; text?: string }[] }
  }
  const blocks = body.result.content.map((block) => block.text ?? '')
  const text = blocks.join('\n')
  /* the first block is the tool's own JSON; the rest are the nudge notes it
     adds after the result (review reminders, component hints) */
  let data: unknown
  for (const block of blocks) {
    try {
      data = JSON.parse(block)
      break
    } catch {
      /* not the JSON block */
    }
  }
  return { isError: !!body.result.isError, text, data }
}

async function ok(secret: string, name: string, args: Record<string, unknown> = {}) {
  const result = await call(secret, name, args)
  expect(result.isError, `${name} failed: ${result.text}`).toBe(false)
  return result
}

beforeAll(async () => {
  server = await startServer()
  owner = await new Client(server).signUp('folders-owner@test.dev', 'Owner')
  mate = await new Client(server).signUp('folders-mate@test.dev', 'Mate')
  stranger = await new Client(server).signUp('folders-stranger@test.dev', 'Stranger')

  ownerKey = ((await (await owner.post('/api/agent-keys', { name: 'owner' })).json()) as { secret: string }).secret
  mateKey = ((await (await mate.post('/api/agent-keys', { name: 'mate' })).json()) as { secret: string }).secret
  strangerKey = ((await (await stranger.post('/api/agent-keys', { name: 'stranger' })).json()) as { secret: string })
    .secret

  const ws = (await (await owner.post('/api/workspaces', { name: 'Studio' })).json()) as { id: string }
  workspaceId = ws.id
  const added = await owner.post(`/api/workspaces/${workspaceId}/members`, {
    email: 'folders-mate@test.dev',
    role: 'member',
  })
  expect(added.status, `adding the member failed: ${await added.text()}`).toBe(200)
  personalCanvasId = ((await (await owner.post('/api/canvases', { name: 'Personal' })).json()) as { id: string }).id
}, 90_000)

afterAll(() => server?.stop())

describe('folders over MCP', () => {
  let folderId = ''
  let subId = ''

  it('starts with no folders and creates one in a workspace', async () => {
    const before = await ok(ownerKey, 'list_folders')
    expect(before.data).toEqual([])

    const made = await ok(ownerKey, 'create_folder', { name: 'Campaigns', workspace_id: workspaceId })
    const folder = made.data as { id: string; name: string; workspaceId: string; depth: number; role: string }
    expect(folder).toMatchObject({ name: 'Campaigns', workspaceId, depth: 1 })
    expect(folder.role).toBe('approve')
    folderId = folder.id

    const listed = (await ok(ownerKey, 'list_folders', { workspace_id: workspaceId })).data as { id: string }[]
    expect(listed.map((f) => f.id)).toEqual([folderId])
  })

  it('nests a subfolder and reports depth', async () => {
    const made = await ok(ownerKey, 'create_folder', { parent_id: folderId, name: 'Q1' })
    const sub = made.data as { id: string; depth: number; parentId: string; workspaceId: string }
    expect(sub).toMatchObject({ depth: 2, parentId: folderId, workspaceId })
    subId = sub.id

    const listed = (await ok(ownerKey, 'list_folders')).data as { id: string; depth: number }[]
    expect(listed.map((f) => [f.id, f.depth])).toEqual([
      [folderId, 1],
      [subId, 2],
    ])
  })

  it('a member of the workspace may create and see folders; a stranger may not', async () => {
    const byMate = await ok(mateKey, 'create_folder', { name: 'Mate folder', workspace_id: workspaceId })
    expect((byMate.data as { role: string }).role).toBe('edit')

    const strangerList = (await ok(strangerKey, 'list_folders')).data as unknown[]
    expect(strangerList).toEqual([])

    const refused = await call(strangerKey, 'create_folder', { name: 'Nope', workspace_id: workspaceId })
    expect(refused.isError).toBe(true)
    expect(refused.text).toMatch(/no workspace/)
  })

  it('refuses a folder in a workspace that does not exist', async () => {
    const refused = await call(ownerKey, 'create_folder', { name: 'Ghost', workspace_id: 'ws-missing' })
    expect(refused.isError).toBe(true)
    expect(refused.text).toMatch(/no workspace/)
  })

  it('renames a folder', async () => {
    const renamed = await ok(ownerKey, 'update_folder', { folder_id: subId, name: 'Q1 launch' })
    expect((renamed.data as { name: string }).name).toBe('Q1 launch')
  })

  it('files a new canvas straight into a folder, and counts it there', async () => {
    const made = await ok(ownerKey, 'create_canvas', { name: 'Spring push', folder_id: folderId })
    expect((made.data as { folder_id: string }).folder_id).toBe(folderId)

    const summaries = (await ok(ownerKey, 'list_folders', { workspace_id: workspaceId })).data as {
      id: string
      canvasCount: number
    }[]
    expect(summaries.find((f) => f.id === folderId)?.canvasCount).toBe(1)
    expect(summaries.find((f) => f.id === subId)?.canvasCount).toBe(0)
  })

  it('moves an existing workspace canvas into a folder and back out', async () => {
    const canvas = (await ok(ownerKey, 'create_canvas', { name: 'Loose', workspace_id: workspaceId })).data as {
      id: string
    }

    const filed = await ok(ownerKey, 'move_canvas', { canvas_id: canvas.id, folder_id: subId })
    expect((filed.data as { folder_id: string }).folder_id).toBe(subId)

    const back = await ok(ownerKey, 'move_canvas', { canvas_id: canvas.id, folder_id: null })
    expect((back.data as { folder_id: null }).folder_id).toBeNull()

    const canvasNow = (await (await owner.get(`/api/canvases/${canvas.id}`)).json()) as { folderId?: string }
    expect(canvasNow.folderId).toBeUndefined()
  })

  it("refuses to file a personal canvas, or into another workspace's folder", async () => {
    const personal = await call(ownerKey, 'move_canvas', { canvas_id: personalCanvasId, folder_id: folderId })
    expect(personal.isError).toBe(true)
    expect(personal.text).toMatch(/personal/)

    const otherWs = (await (await mate.post('/api/workspaces', { name: 'Mate team' })).json()) as { id: string }
    const otherFolder = (await ok(mateKey, 'create_folder', { name: 'Elsewhere', workspace_id: otherWs.id })).data as {
      id: string
    }
    const canvas = (await ok(ownerKey, 'create_canvas', { name: 'Mine', workspace_id: workspaceId })).data as {
      id: string
    }
    const refused = await call(ownerKey, 'move_canvas', { canvas_id: canvas.id, folder_id: otherFolder.id })
    expect(refused.isError).toBe(true)
    expect(refused.text).toMatch(/another workspace|no folder/)
  })

  it('refuses to delete a folder that still holds a canvas or a subfolder', async () => {
    const held = await call(ownerKey, 'delete_folder', { folder_id: folderId })
    expect(held.isError).toBe(true)
    expect(held.text).toMatch(/still holds/)

    const subOnly = await call(ownerKey, 'update_folder', { folder_id: subId, name: 'Q1 launch' })
    expect(subOnly.isError).toBe(false)
  })

  it('clears the filing when a canvas leaves the workspace, whichever way it leaves', async () => {
    /* a filed canvas, listed: list_canvases must report where it was filed, or
       a folder's contents are only reachable one full canvas read per id */
    const filed = (await ok(ownerKey, 'create_canvas', { name: 'Filed', folder_id: subId })).data as { id: string }
    const listed = (await owner.get('/api/canvases')).json() as Promise<{ id: string; folderId?: string }[]>
    expect((await listed).find((c) => c.id === filed.id)?.folderId).toBe(subId)

    /* out to personal space */
    const personal = await owner.put(`/api/canvases/${filed.id}/workspace`, { workspaceId: null })
    expect(personal.status).toBe(200)
    const afterPersonal = (await (await owner.get(`/api/canvases/${filed.id}`)).json()) as { folderId?: string }
    expect(afterPersonal.folderId).toBeUndefined()

    /* and straight from one workspace into another: it cannot stay filed in the
       first one's folder, which would count a canvas it no longer holds */
    const home = await owner.put(`/api/canvases/${filed.id}/workspace`, { workspaceId })
    expect(home.status).toBe(200)
    const again = (await ok(ownerKey, 'move_canvas', { canvas_id: filed.id, folder_id: subId })).data as {
      folder_id: string
    }
    expect(again.folder_id).toBe(subId)
    const other = (await (await owner.post('/api/workspaces', { name: 'Second team' })).json()) as { id: string }
    const moved = await owner.put(`/api/canvases/${filed.id}/workspace`, { workspaceId: other.id })
    expect(moved.status).toBe(200)
    const afterMove = (await (await owner.get(`/api/canvases/${filed.id}`)).json()) as {
      folderId?: string
      workspaceId?: string
    }
    expect(afterMove.workspaceId).toBe(other.id)
    expect(afterMove.folderId).toBeUndefined()
  })
})

describe('canvas lifecycle over MCP', () => {
  it('sets and clears a canvas thumbnail, and the preview follows it', async () => {
    const canvas = (await ok(ownerKey, 'create_canvas', { name: 'Cover', workspace_id: workspaceId })).data as {
      id: string
    }
    const frameA = (
      await ok(ownerKey, 'create_frame', {
        canvas_id: canvas.id,
        name: 'First',
        html: '<p>first</p>',
        width: 800,
        height: 600,
        x: 0,
        y: 0,
      })
    ).data as { frame: { id: string } }
    const frameB = (
      await ok(ownerKey, 'create_frame', {
        canvas_id: canvas.id,
        name: 'Second',
        html: '<p>second</p>',
        width: 800,
        height: 600,
        x: 900,
        y: 0,
      })
    ).data as { frame: { id: string } }

    const chosen = await ok(ownerKey, 'set_canvas_thumbnail', { canvas_id: canvas.id, frame_id: frameA.frame.id })
    expect((chosen.data as { frame_id: string }).frame_id).toBe(frameA.frame.id)

    /* the tool promises get_canvas reports the choice, so read it back there */
    const seen = await ok(ownerKey, 'get_canvas', { canvas_id: canvas.id })
    expect((seen.data as { thumbnailFrameId?: string }).thumbnailFrameId).toBe(frameA.frame.id)

    /* GET /api/canvases answers the dashboard rows as a bare array */
    const meta = (await (await owner.get('/api/canvases')).json()) as {
      id: string
      previewFrameId?: string
      thumbnailFrameId?: string
    }[]
    const row = meta.find((c) => c.id === canvas.id)
    expect(row?.previewFrameId).toBe(frameA.frame.id)
    expect(row?.thumbnailFrameId).toBe(frameA.frame.id)

    // the newest frame is B; clearing the thumbnail must fall back to it
    const cleared = await ok(ownerKey, 'set_canvas_thumbnail', { canvas_id: canvas.id, frame_id: null })
    expect((cleared.data as { frame_id: null }).frame_id).toBeNull()
    const after = (await (await owner.get('/api/canvases')).json()) as {
      id: string
      previewFrameId?: string
      thumbnailFrameId?: string
    }[]
    const rowAfter = after.find((c) => c.id === canvas.id)
    expect(rowAfter?.thumbnailFrameId).toBeUndefined()
    expect(rowAfter?.previewFrameId).toBe(frameB.frame.id)
  })

  it('refuses a thumbnail frame from another canvas', async () => {
    const canvasA = (await ok(ownerKey, 'create_canvas', { name: 'A', workspace_id: workspaceId })).data as {
      id: string
    }
    const canvasB = (await ok(ownerKey, 'create_canvas', { name: 'B', workspace_id: workspaceId })).data as {
      id: string
    }
    const frameOfB = (
      await ok(ownerKey, 'create_frame', {
        canvas_id: canvasB.id,
        name: 'B frame',
        html: '<p>b</p>',
        width: 400,
        height: 300,
        x: 0,
        y: 0,
      })
    ).data as { frame: { id: string } }

    const refused = await call(ownerKey, 'set_canvas_thumbnail', {
      canvas_id: canvasA.id,
      frame_id: frameOfB.frame.id,
    })
    expect(refused.isError).toBe(true)
    expect(refused.text).toMatch(/no frame/)
  })

  it('deletes a canvas for its owner and refuses a stranger', async () => {
    const canvas = (await ok(ownerKey, 'create_canvas', { name: 'Doomed', workspace_id: workspaceId })).data as {
      id: string
    }
    const refused = await call(strangerKey, 'delete_canvas', { canvas_id: canvas.id })
    expect(refused.isError).toBe(true)

    const deleted = await ok(ownerKey, 'delete_canvas', { canvas_id: canvas.id })
    expect((deleted.data as { ok: boolean }).ok).toBe(true)
    expect((await owner.get(`/api/canvases/${canvas.id}`)).status).toBe(404)
  })
})

describe('the filing survives a restart', () => {
  it('rehydrates folders and the canvases filed in them', async () => {
    const made = await ok(ownerKey, 'create_folder', { name: 'Persisted', workspace_id: workspaceId })
    const folderId = (made.data as { id: string }).id
    const canvas = (await ok(ownerKey, 'create_canvas', { name: 'Filed', folder_id: folderId })).data as {
      id: string
    }

    const dataDir = server.dataDir
    await server.settleWrites()
    await server.stop({ keepData: true })
    server = await startServer({}, dataDir)
    await new Promise((r) => setTimeout(r, 250))

    // the owner's key survives the reboot (same database), so a fresh call sees the same tree
    const listed = (await ok(ownerKey, 'list_folders', { workspace_id: workspaceId })).data as {
      id: string
      name: string
      canvasCount: number
    }[]
    const persisted = listed.find((f) => f.id === folderId)
    expect(persisted?.name).toBe('Persisted')
    expect(persisted?.canvasCount).toBe(1)

    const canvasNow = (await (await owner.get(`/api/canvases/${canvas.id}`)).json()) as { folderId?: string }
    expect(canvasNow.folderId).toBe(folderId)
  }, 90_000)
})
