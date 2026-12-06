/** Folders group a workspace's canvases: dashboard furniture, never design
 *  content. A folder belongs to exactly one workspace — a top-level folder
 *  names it, a subfolder inherits its parent's — and nests at most
 *  MAX_FOLDER_DEPTH levels deep (a top-level folder is level 1). */

/** The hosted limit: deep enough for any real filing, shallow enough that
 *  the sidebar stays a sidebar. */
export const MAX_FOLDER_DEPTH = 10

export const MAX_FOLDER_NAME = 100

/** What the caller may do in a folder. The hosted product shares a folder
 *  with view / comment / edit / approve; self-hosted folders are shared
 *  exactly as their workspace is, so a member edits and the workspace's
 *  owner or admins approve. Both may file canvases in it. */
export type FolderRole = 'edit' | 'approve'

/** A folder as list_folders reports one. */
export interface WorkspaceFolder {
  id: string
  name: string
  /** the workspace every folder of the tree belongs to */
  workspaceId: string
  /** unset on a top-level folder */
  parentId?: string
  /** 1 for a top-level folder */
  depth: number
  /** the caller's role in it */
  role: FolderRole
  /** canvases filed directly in it, not in its subfolders */
  canvasCount: number
}
