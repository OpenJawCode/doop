import { beforeEach, describe, expect, it, vi } from 'vitest'

/* The folder store without a database: every write this module queues would
   go to Postgres, so the connection is a stub that accepts one and answers an
   empty read. What is under test is the nesting, the access rules and the
   summary it hands the tools, not the rows. */
vi.mock('../server/db/index.ts', () => ({
  db: {
    select: () => ({ from: async () => [] }),
    insert: () => ({ values: () => ({ onConflictDoUpdate: async () => {} }) }),
    delete: () => ({ where: async () => {} }),
  },
}))

/* A workspace is its id here: creating a real one writes to the database. Its
   membership, roles and plan state are the switchable answers below. */
const world = vi.hoisted(() => ({ members: new Map<string, string[]>(), admins: new Set<string>(), active: true }))
vi.mock('../server/workspaces.ts', async (original) => ({
  ...(await original<typeof import('../server/workspaces.ts')>()),
  getWorkspace: (id: string) => (world.members.has(id) ? { id, name: `Team ${id}` } : undefined),
  isActive: () => world.active,
  isWorkspaceMember: (workspaceId: string, userId: string | undefined) =>
    !!userId && (world.members.get(workspaceId)?.includes(userId) ?? false),
  hasRole: (workspaceId: string, userId: string | undefined, atLeast: 'owner' | 'admin' | 'member') => {
    if (!userId || !(world.members.get(workspaceId)?.includes(userId) ?? false)) return false
    return atLeast === 'member' ? true : world.admins.has(`${workspaceId}/${userId}`)
  },
}))

import * as folders from '../server/folders.ts'
import type { Canvas } from '../shared/types.ts'

const WS = 'ws-1'
const OWNER = 'user-owner'
const ADMIN = 'user-admin'
const MEMBER = 'user-member'
const OUTSIDER = 'user-outsider'

/** A canvas as far as filing is concerned: its id and the folder it sits in. */
const canvas = (id: string, folderId?: string) => ({ id, folderId }) as Canvas

beforeEach(async () => {
  /* the store's own reset path: hydration replaces what it holds with the rows
     in the database, which the stub above reports as none */
  await folders.hydrateFolders()
  world.members.clear()
  world.admins.clear()
  world.active = true
  world.members.set(WS, [OWNER, ADMIN, MEMBER])
  world.admins.add(`${WS}/${OWNER}`)
  world.admins.add(`${WS}/${ADMIN}`)
})

describe('folders: who may file what', () => {
  it('gives a member edit and an admin approve', () => {
    expect(folders.roleInFolder(WS, MEMBER)).toBe('edit')
    expect(folders.roleInFolder(WS, ADMIN)).toBe('approve')
    expect(folders.roleInFolder(WS, OUTSIDER)).toBeNull()
    expect(folders.roleInFolder(WS, undefined)).toBeNull()
  })

  it('lets any member create, and refuses someone outside the workspace', () => {
    expect(folders.createProblem(WS, null, MEMBER)).toBeNull()
    expect(folders.createProblem(WS, null, OUTSIDER)).toMatch(/no workspace/)
    expect(folders.createProblem(WS, null, undefined)).toMatch(/no workspace/)
  })

  it('refuses a workspace that is not live', () => {
    world.active = false
    expect(folders.createProblem(WS, null, OWNER)).toMatch(/Team plan/)
  })
})

describe('folders: nesting', () => {
  it('counts depth from the top-level folder at 1', () => {
    const a = folders.createFolder({ workspaceId: WS, name: 'A', userId: OWNER })
    const b = folders.createFolder({ workspaceId: WS, parentId: a.id, name: 'B', userId: OWNER })
    const c = folders.createFolder({ workspaceId: WS, parentId: b.id, name: 'C', userId: OWNER })
    expect(folders.depthOf(a)).toBe(1)
    expect(folders.depthOf(b)).toBe(2)
    expect(folders.depthOf(c)).toBe(3)
    expect(folders.descendants(a.id).map((f) => f.name)).toEqual(['B', 'C'])
  })

  it('refuses a subfolder past the maximum depth', () => {
    let parent: folders.FolderRecord | null = null
    for (let i = 1; i <= 10; i++) {
      parent = folders.createFolder({ workspaceId: WS, parentId: parent?.id ?? null, name: `L${i}`, userId: OWNER })
      expect(parent).toBeDefined()
    }
    expect(folders.depthOf(parent!)).toBe(10)
    expect(folders.createProblem(WS, parent!.id, OWNER)).toMatch(/levels deep/)
  })

  it('refuses a parent folder from another workspace', () => {
    world.members.set('ws-2', [OWNER])
    const elsewhere = folders.createFolder({ workspaceId: 'ws-2', name: 'Other', userId: OWNER })
    expect(folders.createProblem(WS, elsewhere.id, OWNER)).toMatch(/no folder with id/)
  })

  it('survives a parent cycle without looping', () => {
    const a = folders.createFolder({ workspaceId: WS, name: 'A', userId: OWNER })
    const b = folders.createFolder({ workspaceId: WS, parentId: a.id, name: 'B', userId: OWNER })
    a.parentId = b.id // not reachable through the tools, but a corrupt row could say it
    expect(folders.depthOf(b)).toBeLessThanOrEqual(3)
    expect(folders.descendants(a.id).length).toBeLessThanOrEqual(2)
  })
})

describe('folders: listing and summary', () => {
  it('reports the caller role, depth and the canvases filed directly in it', () => {
    const f = folders.createFolder({ workspaceId: WS, name: 'Brand', userId: OWNER })
    const all = [canvas('c1', f.id), canvas('c2', f.id), canvas('c3')]
    expect(folders.toSummary(f, MEMBER, all)).toMatchObject({
      id: f.id,
      name: 'Brand',
      workspaceId: WS,
      depth: 1,
      role: 'edit',
      canvasCount: 2,
    })
    expect(folders.toSummary(f, MEMBER, all).parentId).toBeUndefined()
    expect(folders.toSummary(f, ADMIN, all).role).toBe('approve')
  })

  it('lists only the workspaces it was asked for, shallowest first', () => {
    const top = folders.createFolder({ workspaceId: WS, name: 'Zeta', userId: OWNER })
    folders.createFolder({ workspaceId: WS, parentId: top.id, name: 'Alpha', userId: OWNER })
    world.members.set('ws-3', [OWNER])
    folders.createFolder({ workspaceId: 'ws-3', name: 'Elsewhere', userId: OWNER })
    expect(folders.listFolders([WS]).map((f) => f.name)).toEqual(['Zeta', 'Alpha'])
  })

  it('renames and removes', () => {
    const f = folders.createFolder({ workspaceId: WS, name: 'Old', userId: OWNER })
    expect(folders.renameFolder(f, 'New').name).toBe('New')
    folders.deleteFolder(f)
    expect(folders.getFolder(f.id)).toBeUndefined()
  })
})
