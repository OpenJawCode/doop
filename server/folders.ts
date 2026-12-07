import { nanoid } from 'nanoid'
import { eq } from 'drizzle-orm'
import { db } from './db/index.ts'
import { swallow } from './db/persist.ts'
import * as t from './db/schema.ts'
import { afterCommit } from './journal.ts'
import * as workspaces from './workspaces.ts'
import { MAX_FOLDER_DEPTH, type FolderRole, type WorkspaceFolder } from '../shared/folders.ts'
import type { Canvas } from '../shared/types.ts'

/**
 * Workspace folders: the nesting a workspace's canvases are filed in (the
 * list_folders / create_folder / update_folder / delete_folder / move_canvas
 * tools in server/mcp.ts).
 *
 * A folder belongs to exactly one workspace and nests at most MAX_FOLDER_DEPTH
 * levels deep (a top-level folder is level 1). A subfolder lives in its
 * parent's workspace, so `workspaceId` is on every row and `parentId` only on
 * a subfolder; the canvas's own `folderId` is the other half of the link.
 * Personal canvases are never in a folder.
 *
 * Access is the workspace's: a folder is shared exactly as its workspace is,
 * so every member sees it and may file canvases in it. Folder-level sharing
 * (the hosted product's view/comment/edit/approve roles) is app furniture this
 * self-hosted build does not have; nothing here narrows a folder below the
 * workspace.
 */

export interface FolderRecord {
  id: string
  workspaceId: string
  /** null on a top-level folder */
  parentId: string | null
  name: string
  createdBy: string
  createdAt: number
  updatedAt: number
}

const records = new Map<string, FolderRecord>()

/* `swallow` comes from db/persist.ts: a folder write nobody awaits is still
   one the process must not exit ahead of, so it joins that module's pending set
   (`flush` drains it) rather than carrying a local copy that shutdown ignores. */

export async function hydrateFolders(): Promise<void> {
  const rows = await db.select().from(t.canvasFolders)
  records.clear()
  for (const r of rows) {
    records.set(r.id, {
      id: r.id,
      workspaceId: r.workspaceId,
      parentId: r.parentId ?? null,
      name: r.name,
      createdBy: r.createdBy,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    })
  }
}

function saveLater(f: FolderRecord) {
  afterCommit(() => {
    if (records.get(f.id) !== f) return
    swallow(
      db
        .insert(t.canvasFolders)
        .values(f)
        .onConflictDoUpdate({
          target: t.canvasFolders.id,
          set: { parentId: f.parentId, name: f.name, updatedAt: f.updatedAt },
        }),
    )
  }, `folder:${f.id}`)
}

export function getFolder(id: string): FolderRecord | undefined {
  return records.get(id)
}

export function listFolders(workspaceIds: readonly string[]): FolderRecord[] {
  const allowed = new Set(workspaceIds)
  const out: FolderRecord[] = []
  for (const f of records.values()) if (allowed.has(f.workspaceId)) out.push(f)
  out.sort((a, b) => depthOf(a) - depthOf(b) || a.createdAt - b.createdAt)
  return out
}

/** A folder's depth with a top-level folder at 1; 0 when it does not exist. */
export function depthOf(folder: FolderRecord): number {
  let depth = 1
  let cursor = folder.parentId
  const seen = new Set<string>([folder.id])
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor)
    const parent = records.get(cursor)
    if (!parent) break
    depth++
    cursor = parent.parentId
  }
  return depth
}

/** Every folder below `id`, itself excluded (deleting a folder needs them). */
export function descendants(id: string): FolderRecord[] {
  const out: FolderRecord[] = []
  const seen = new Set<string>([id])
  const queue = [id]
  while (queue.length) {
    const parentId = queue.shift()!
    for (const child of records.values()) {
      if (child.parentId !== parentId || seen.has(child.id)) continue
      seen.add(child.id)
      out.push(child)
      queue.push(child.id)
    }
  }
  return out
}

/** The role a user holds in a folder: the workspace's, as the hosted folder
 *  roles call it — every member may edit, the owner and admins approve. */
export function roleInFolder(workspaceId: string, userId: string | undefined): FolderRole | null {
  if (!workspaces.isWorkspaceMember(workspaceId, userId)) return null
  return workspaces.hasRole(workspaceId, userId, 'admin') ? 'approve' : 'edit'
}

/** Why this user may not create a folder (or file a canvas) here, or null. */
export function createProblem(
  workspaceId: string,
  parentId: string | null | undefined,
  userId: string | undefined,
): string | null {
  const ws = workspaces.getWorkspace(workspaceId)
  if (!ws || !workspaces.isWorkspaceMember(ws.id, userId)) return 'no workspace with that id for this account'
  if (!workspaces.isActive(ws)) return `workspace "${ws.name}" needs a Team plan before canvases can be added`
  if (parentId) {
    const parent = records.get(parentId)
    if (!parent || parent.workspaceId !== workspaceId) return `no folder with id ${parentId} in that workspace`
    if (depthOf(parent) >= MAX_FOLDER_DEPTH)
      return `folders nest ${MAX_FOLDER_DEPTH} levels deep at most, and "${parent.name}" is already at the limit`
  }
  return null
}

export function createFolder(input: {
  workspaceId: string
  parentId?: string | null
  name: string
  userId: string
}): FolderRecord {
  const now = Date.now()
  const f: FolderRecord = {
    id: nanoid(10),
    workspaceId: input.workspaceId,
    parentId: input.parentId ?? null,
    name: input.name,
    createdBy: input.userId,
    createdAt: now,
    updatedAt: now,
  }
  records.set(f.id, f)
  saveLater(f)
  return f
}

export function renameFolder(folder: FolderRecord, name: string): FolderRecord {
  folder.name = name
  folder.updatedAt = Date.now()
  saveLater(folder)
  return folder
}

export function deleteFolder(folder: FolderRecord): void {
  records.delete(folder.id)
  afterCommit(() => {
    swallow(db.delete(t.canvasFolders).where(eq(t.canvasFolders.id, folder.id)))
  }, `folder:${folder.id}`)
}

/** A folder as list_folders reports one. `canvases` is the whole instance's,
 *  so the count does not depend on who is asking. */
export function toSummary(f: FolderRecord, userId: string | undefined, canvases: readonly Canvas[]): WorkspaceFolder {
  return {
    id: f.id,
    name: f.name,
    workspaceId: f.workspaceId,
    ...(f.parentId ? { parentId: f.parentId } : {}),
    depth: depthOf(f),
    role: roleInFolder(f.workspaceId, userId) ?? 'edit',
    canvasCount: canvases.filter((c) => c.folderId === f.id).length,
  }
}
