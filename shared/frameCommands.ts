import { findInComparable } from './attrAngles.ts'
import { compactDocument, escapeAttr, hostParsers, slotsOf, type EngineContext } from './componentEngine.ts'
import type { ComponentDef, ComponentIssue } from './components.ts'
import { withTokenBlock, type DesignToken } from './designTokens.ts'
import { editElement, type ElementChange, type ElementLeft } from './elementEdit.ts'
import { isElementId } from './elementId.ts'
import { decodeEscapedHtml, looksEscapedHtml } from './escapedHtml.ts'
import { withFontFaces, type CustomFont } from './fonts.ts'
import { htmlTokens } from './htmlTokens.ts'
import { hostIconLinks } from './hostedIcons.ts'
import { readValue } from './quotedValues.ts'
import { withoutSlotKeys } from './slotKeys.ts'
import { componentsUsedBy, composeFrameHtml, sourceOf, syncComponentHead } from './frameCompose.ts'
import { contextFor, type FrameWriteStore, type PreparedHtml, type PrepareOptions } from './framePipeline.ts'
import { fieldsAfter, isDesignChange, newFrameFields, type FrameFields, type PlacedFrame } from './frameFields.ts'
import { restingHtml } from './frameRest.ts'
import { newInlineData, type Existing, type InlineData, type Surface } from './inlineData.ts'
import type { StreamStore } from './streamCommands.ts'
import type { Frame } from './types.ts'
import { withWebFontLinks } from './webFonts.ts'
import { WriteRefusedError } from './writeRefusal.ts'

/**
 * The frame HTML commands of the canvas write entry (server/canvas/canvasWrites.ts: `create-frame`,
 * `write-frame`, `edit-frame-html`, `edit-element`), as every host that keeps a canvas runs them over a
 * store: what the command reads, the order it checks things in, and the frame it leaves. A canvas
 * actor runs them over its rows (actors/actorCommandStore.ts), the server over its memory
 * (server/canvas/actions/frames.ts).
 *
 * A large document the server works out on a worker first (server/canvas/frames/frameChange/editFrame.ts), from
 * the pieces this is made of: the forms an edit is matched in (`frameForms`, `matchFrameEdit`),
 * what a surface counts as already in a frame (`heldText`), what the canvas supplies to a written
 * document (`withCanvasSupplies`) and the prepared document itself (`prepareFrameDocument`,
 * shared/framePipeline.ts). The command then runs here with that document in place of its own
 * (`FrameCommandStore.prepareWhole`).
 */

/** What a canvas supplies to every frame a write finishes: its design tokens and their
 *  themes, and the fonts of the library it designs with (a workspace's, or its owner's). */
export interface CanvasSupplies {
  tokens: readonly DesignToken[]
  themes: readonly string[]
  fonts: readonly CustomFont[]
  /** where Doop serves its copies of Iconify icons (shared/hostedIcons.ts): a write points the
   *  frame's hotlinks there. Left out, hotlinks stay as written */
  iconOrigin?: string
}

/** A prepared document with what the canvas supplies to it: the values of the design tokens it
 *  names (shared/designTokens.ts), the @font-face rules for the library fonts it uses
 *  (shared/fonts.ts) and the stylesheet link for the hosted fonts it names (shared/webFonts.ts).
 *  Tokens first: a family named only through a font token is then in the document for the font
 *  scan to find. Its Iconify hotlinks point at `iconOrigin` when the supplies name one. */
export function withCanvasSupplies(html: string, supplies: CanvasSupplies): string {
  const withTokens = withTokenBlock(html, supplies.tokens, supplies.themes)
  const supplied = withWebFontLinks(withFontFaces(withTokens, supplies.fonts), supplies.fonts)
  return supplies.iconOrigin ? hostIconLinks(supplied, supplies.iconOrigin) : supplied
}

/** A document composed with the stylesheets of the components it uses and what the canvas
 *  supplies: what a frame of a canvas with these definitions and supplies is finished with
 *  (a stream's close, shared/streamCommands.ts `streamClosing`). Its stored form is `storedForm`
 *  (shared/frameCompose.ts). */
export function composeWithSupplies(
  html: string,
  components: readonly ComponentDef[],
  supplies: CanvasSupplies,
): string {
  return withCanvasSupplies(syncComponentHead(html, componentsUsedBy(html, components)), supplies)
}

/** A frame's HTML in each form an agent may have read it in: as memory holds it (`stored`:
 *  its source, instances written out), the compact form a plain read shows (instances as
 *  `<doop-use>`, nothing the canvas supplies), and the composed document (`get_frame` with
 *  `expand_components`). */
export interface FrameForms {
  stored: string
  compact: string
  composed: string
}

/** What a frame's forms are read against: the canvas's definitions, tokens and themes. */
export interface FormsSource {
  components: readonly ComponentDef[]
  tokens: readonly DesignToken[]
  themes: readonly string[]
}

export function frameForms(stored: string, source: FormsSource, ctx: EngineContext): FrameForms {
  return {
    stored,
    compact: sourceOf(compactDocument(stored, ctx), source.components),
    composed: composeFrameHtml(stored, source),
  }
}

/** What an agent may carry over without adding it, by the surface it writes through: over MCP
 *  every form it may have read the frame in, for the resident the frame as held alone. */
export function heldText(forms: FrameForms): string[] {
  return [forms.stored, forms.compact, forms.composed]
}

export type FrameEdit =
  | { html: string }
  | { problem: 'not_found' }
  | { problem: 'ambiguous'; count: number }
  /** the text is in what the canvas supplies to the frame, and the edit changed nothing else */
  | { problem: 'supplied' }

/**
 * One exact find-and-replace in a frame, tried in each form an agent may have copied the
 * text from: the compact form (what a plain read shows), the stored source, and the composed
 * document (the full form). The result is written as any HTML is, so it is stored as source;
 * an edit that only changed what the canvas supplies (a component's stylesheet, the token
 * block) would be dropped there, and is refused instead.
 */
function editInForms(forms: FrameForms, find: string, replace: string, components: readonly ComponentDef[]): FrameEdit {
  const { compact, stored, composed } = forms
  const all = new Set([compact, stored, composed])
  for (const form of all) {
    const count = form.split(find).length - 1
    if (count > 1) return { problem: 'ambiguous', count }
    if (count === 0) continue
    const html = form.replace(find, () => replace)
    const lost = form === composed && sourceOf(html, components) === sourceOf(form, components)
    return lost && find !== replace ? { problem: 'supplied' } : { html }
  }
  /* not there as written: the text may hold `<` and `>` in an attribute value where the frame
     holds `&lt;` and `&gt;` (copied before the markup was serialized again, or typed as the
     class is written in code). The same markup, so it is found (shared/attrAngles.ts) */
  for (const form of all) {
    const found = findInComparable(form, find)
    if (!found) continue
    if (found.count > 1) return { problem: 'ambiguous', count: found.count }
    const html = form.slice(0, found.start) + replace + form.slice(found.end)
    const lost = form === composed && sourceOf(html, components) === sourceOf(form, components)
    return lost && find !== replace ? { problem: 'supplied' } : { html }
  }
  /* an agent's own `<doop-use>` text: Doop adds an id, sorts its props and may leave out a
     default, so the exact tag it wrote is no longer a substring of the rewritten one */
  for (const form of all) {
    const edit = editUseTag(form, form === composed, find, replace, components)
    if (edit) return edit
  }
  return { problem: 'not_found' }
}

type UseTagSpan = { start: number; end: number; openEnd: number; closeStart: number }

function useTagSpans(html: string): UseTagSpan[] {
  const spans: UseTagSpan[] = []
  const open: { start: number; openEnd: number }[] = []
  for (const token of htmlTokens(html)) {
    if (token.kind !== 'tag' || token.name !== 'doop-use') continue
    if (!token.closing) {
      if (html[token.end - 2] === '/') {
        spans.push({ start: token.start, end: token.end, openEnd: token.end, closeStart: token.end })
      } else {
        open.push({ start: token.start, openEnd: token.end })
      }
      continue
    }
    const started = open.pop()
    if (started) spans.push({ ...started, end: token.end, closeStart: token.start })
  }
  return spans
}

type UseAttr = { name: string; value: string }

function decodeAttr(raw: string): string {
  return readValue(raw) ?? raw
}

function tagAttrs(openTag: string, tag: string): UseAttr[] {
  const body = openTag.replace(new RegExp(`^<${tag}\\b`, 'i'), '').replace(/\/?>$/, '')
  const attrs: UseAttr[] = []
  const pattern = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g
  for (const match of body.matchAll(pattern))
    attrs.push({ name: match[1]!.toLowerCase(), value: decodeAttr(match[2] ?? match[3] ?? match[4] ?? '') })
  return attrs
}

function useAttrs(openTag: string): UseAttr[] {
  return tagAttrs(openTag, 'doop-use')
}

const AUTO_USE_ATTRS = new Set(['id', 'data-doop-id', 'data-doop-part'])

function componentOfUse(attrs: UseAttr[], components: readonly ComponentDef[]) {
  const name = attrs.find((attr) => attr.name === 'component')?.value
  if (!name) return undefined
  return components.find((def) => def.name === name || def.id === name)
}

/** The slot pocket of an inner string, with slot keys dropped, or the unnamed content. */
function splitInner(inner: string): { slots: Map<string, string>; unnamed: string } {
  const tokens = [...htmlTokens(inner)]
  const slots = new Map<string, string>()
  let unnamed = ''
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!
    if (token.kind === 'text' && !inner.slice(token.start, token.end).trim()) continue
    if (token.kind === 'tag' && !token.closing && token.name === 'template') {
      const open = inner.slice(token.start, token.end)
      const attrs = tagAttrs(open, 'template')
      const slotName = attrs.find((attr) => attr.name === 'slot')?.value
      if (slotName !== undefined) {
        let depth = 1
        let j = i + 1
        for (; j < tokens.length; j++) {
          const next = tokens[j]!
          if (next.kind !== 'tag' || next.name !== 'template') continue
          if (inner.slice(next.start, next.end).match(/\/\s*>$/)) continue
          if (next.closing) depth--
          else depth++
          if (depth === 0) break
        }
        if (j < tokens.length) {
          const close = tokens[j]!
          const content = inner.slice(token.end, close.start)
          slots.set(slotName, (slots.get(slotName) ?? '') + content)
          i = j
          continue
        }
      }
    }
    unnamed += inner.slice(token.start, token.end)
  }
  return { slots, unnamed }
}

function sameInner(findInner: string, candidateInner: string, def: ComponentDef | undefined): boolean {
  const find = splitInner(findInner)
  const candidate = splitInner(candidateInner)
  if (find.unnamed || candidate.unnamed) {
    if (find.unnamed && candidate.unnamed) {
      if (withoutSlotKeys(find.unnamed) !== withoutSlotKeys(candidate.unnamed)) return false
    } else if (find.unnamed) {
      const fallback = def ? slotsOf(def.template)[0]?.[1] : undefined
      const key =
        fallback !== undefined && candidate.slots.has(fallback)
          ? fallback
          : candidate.slots.size === 1
            ? [...candidate.slots.keys()][0]
            : undefined
      if (key === undefined) return false
      if (withoutSlotKeys(find.unnamed) !== withoutSlotKeys(candidate.slots.get(key)!)) return false
      candidate.slots.delete(key)
    } else {
      const fallback = def ? slotsOf(def.template)[0]?.[1] : undefined
      const key =
        fallback !== undefined && find.slots.has(fallback)
          ? fallback
          : find.slots.size === 1
            ? [...find.slots.keys()][0]
            : undefined
      if (key === undefined) return false
      if (withoutSlotKeys(find.slots.get(key)!) !== withoutSlotKeys(candidate.unnamed)) return false
      find.slots.delete(key)
    }
  }
  if (find.slots.size !== candidate.slots.size) return false
  for (const [name, content] of find.slots) {
    const other = candidate.slots.get(name)
    if (other === undefined || withoutSlotKeys(content) !== withoutSlotKeys(other)) return false
  }
  return true
}

/** Whether the two `<doop-use>` tags mean the same instance: same component, every prop the
 *  agent wrote present with the same value (or left at its default), no differing extras. */
function sameUse(
  find: UseAttr[],
  candidate: UseAttr[],
  components: readonly ComponentDef[],
  findInner: string,
  candidateInner: string,
) {
  const findDef = componentOfUse(find, components)
  const candidateDef = componentOfUse(candidate, components)
  if (!findDef || findDef.id !== candidateDef?.id) return false
  const findId = find.find((attr) => attr.name === 'id' || attr.name === 'data-doop-id')?.value
  const candidateId = candidate.find((attr) => attr.name === 'id' || attr.name === 'data-doop-id')?.value
  if (findId !== undefined && candidateId !== findId) return false
  const findAttrs = new Map(
    find.filter((attr) => !AUTO_USE_ATTRS.has(attr.name)).map((attr) => [attr.name, attr.value]),
  )
  const candidateAttrs = new Map(
    candidate.filter((attr) => !AUTO_USE_ATTRS.has(attr.name)).map((attr) => [attr.name, attr.value]),
  )
  if (findAttrs.get('component') !== candidateAttrs.get('component')) {
    const named = (value: string | undefined) => components.find((def) => def.name === value || def.id === value)?.id
    if (named(findAttrs.get('component')) !== named(candidateAttrs.get('component'))) return false
  }
  for (const [name, value] of findAttrs) {
    if (name === 'component' || candidateAttrs.get(name) === value) continue
    if (candidateAttrs.has(name)) return false
    const prop = findDef.props.find((candidate) => candidate.name === name)
    if (!prop || prop.default !== value) return false
  }
  for (const [name, value] of candidateAttrs) {
    if (name === 'component' || findAttrs.has(name)) continue
    const prop = findDef.props.find((candidate) => candidate.name === name)
    if (!prop || prop.default !== value) return false
  }
  return sameInner(findInner, candidateInner, findDef)
}

function preserveUseId(replace: string, id: UseAttr): string {
  const first = [...htmlTokens(replace)][0]
  if (!first || first.kind !== 'tag' || first.closing || first.name !== 'doop-use' || first.start !== 0) return replace
  const attrs = useAttrs(replace.slice(0, first.end))
  if (attrs.some((attr) => attr.name === 'id' || attr.name === 'data-doop-id')) return replace
  const open = replace.slice(0, first.end)
  const body = open.slice(0, -1)
  const selfClosing = /\/\s*$/.test(body)
  const base = (selfClosing ? body.replace(/\/\s*$/, '') : body).replace(/\s*$/, '')
  const added = `${base} ${id.name}="${escapeAttr(id.value)}"${selfClosing ? ' /' : ''}>`
  return added + replace.slice(first.end)
}

function editUseTag(
  form: string,
  fromComposed: boolean,
  find: string,
  replace: string,
  components: readonly ComponentDef[],
): FrameEdit | undefined {
  const first = [...htmlTokens(find)][0]
  if (!first || first.kind !== 'tag' || first.closing || first.name !== 'doop-use' || first.start !== 0)
    return undefined
  const openEnd = first.end
  const whole = useTagSpans(find).find((candidate) => candidate.start === 0 && candidate.end === find.length)
  if (!whole && find.length !== openEnd) return undefined
  const findAttrs = useAttrs(find.slice(0, openEnd))
  const findInner = whole ? find.slice(openEnd, whole.closeStart) : ''
  const matches = useTagSpans(form).filter((candidate) => {
    const candidateInner = whole ? form.slice(candidate.openEnd, candidate.closeStart) : ''
    return sameUse(
      findAttrs,
      useAttrs(form.slice(candidate.start, candidate.openEnd)),
      components,
      findInner,
      candidateInner,
    )
  })
  if (!matches.length) return undefined
  if (matches.length > 1) return { problem: 'ambiguous', count: matches.length }
  const at = matches[0]!
  const id = useAttrs(form.slice(at.start, at.openEnd)).find(
    (attr) => attr.name === 'id' || attr.name === 'data-doop-id',
  )
  const replacement = id ? preserveUseId(replace, id) : replace
  const html = whole
    ? form.slice(0, at.start) + replacement + form.slice(at.end)
    : form.slice(0, at.start) + replacement + form.slice(at.openEnd)
  const lost = fromComposed && sourceOf(html, components) === sourceOf(form, components)
  return lost && find !== replacement ? { problem: 'supplied' } : { html }
}

/* ------------------------------------------------------------------ */
/* The commands, over a store                                          */
/* ------------------------------------------------------------------ */

export type { FrameFields } from './frameFields.ts'

/** What a write may change of a frame (actions.updateFrame). */
export type FramePatchFields = Partial<
  Pick<Frame, 'name' | 'pageId' | 'x' | 'y' | 'width' | 'height' | 'html' | 'hidden' | 'locked' | 'z' | 'rotation'>
>

/** A new frame (actions.createFrame): on the canvas's first page unless `pageId` names one. */
export interface NewFrameFields {
  name: string
  pageId?: string
  x?: number
  y?: number
  width?: number
  height?: number
  html?: string
  demo?: boolean
  hidden?: boolean
  locked?: boolean
  z?: number
  rotation?: number
}

/** The frame HTML commands, as a host that keeps the canvas takes them. `by` is the writer's
 *  name, and `agent` says that it is one (an older server names only its surface); `inline` is
 *  the surface an agent's write came through, which refuses inline data; `keepInline` a document
 *  whose inline data stays: one a person's editor sent (server/canvas/frames/frameAssets.ts `keep`), or one
 *  checked before.
 *  `create-frame` carries the id the server minted for the frame. */
export type FrameHtmlCommand =
  | {
      type: 'create-frame'
      frameId: string
      input: NewFrameFields
      by: string
      agent?: boolean
      inline?: Surface
      keepInline?: boolean
    }
  | {
      type: 'write-frame'
      frameId: string
      patch: FramePatchFields
      by: string
      agent?: boolean
      /** a deliberate whole-document write, which may replace a design another agent streams */
      replace?: boolean
      ifUpdatedAt?: number
      inline?: Surface
      keepInline?: boolean
    }
  | {
      type: 'edit-frame-html'
      frameId: string
      find: string
      replace: string
      by: string
      agent?: boolean
      inline: Surface
    }
  | ({ type: 'edit-element'; frameId: string; by: string; agent?: boolean } & ElementChange)

/** What a frame HTML command reads and writes of one canvas: the write pipeline's store, and
 *  the frames' fields and open streams, the canvas's pages and what it supplies. Synchronous, as the
 *  pipeline is. */
export interface FrameCommandStore extends FrameWriteStore, Pick<StreamStore, 'stream'> {
  /** a frame's fields, or undefined when the canvas has no such frame */
  frame(frameId: string): FrameFields | undefined
  /** is this id a frame's already? A host with many canvases asks them all */
  frameIdTaken(frameId: string): boolean
  /** a frame's HTML as memory holds it (as a reader is shown it): what an edit is matched in
   *  and a write compared with, never what anything is derived from */
  readHtml(frameId: string): string | undefined
  /** the canvas's pages, in order: the first is where a frame with no page of its own is */
  pages(): readonly string[]
  /** the frames on a page (those with no page of their own on the first), for placing and
   *  stacking a frame there */
  pageFrames(pageId: string): readonly PlacedFrame[]
  supplies(): CanvasSupplies
  /** The whole-document pass any write gets (`prepareFrameDocument`), finished with what the canvas
   *  supplies and in the form memory holds it. `frameId` is '' for a frame that is not made yet;
   *  `carried` are issues said before, reported with its own. The server hands over here what a
   *  worker made of the same command. */
  prepareWhole(
    frameId: string,
    html: string,
    prior: string,
    by: string,
    carried: readonly ComponentIssue[],
    options?: PrepareOptions,
  ): PreparedHtml
  /** keep a new frame, its HTML as memory holds it and as it is stored */
  insertFrame(frame: FrameFields, html: WrittenHtml): void
  /** keep a frame's fields, and with `html` its HTML; without, the HTML it has stays */
  updateFrame(frame: FrameFields, html?: WrittenHtml): void
  /** Close the stream open into the frame, if there is one (shared/streamCommands.ts
   *  `streamClosing`), the frame holding `html`: the HTML the close writes and who writes it
   *  (the stream's writer), when that changes what is stored. Left out by a host that keeps no
   *  streams. */
  closeStream?(frameId: string, html: string): { html: string; by: string } | undefined
}

/** A document a command wrote: as memory holds it, lined up by `map` where it was prepared from what
 *  it changes, and as it is stored. */
export type WrittenHtml = Pick<PreparedHtml, 'html' | 'map'> & { stored: string }

/** What a command did: the frame it wrote, or why it wrote nothing. */
export type FrameCommandOutcome =
  | {
      ok: true
      /** the frame as memory would hold it, with its HTML when the write touched it */
      frame: FrameFields & { html?: string }
      /** its HTML as stored; null when the write did not touch the HTML */
      stored: string | null
      issues: ComponentIssue[]
      /** components whose main this write changed, and whose main only moved */
      changed: ComponentDef[]
      moved: ComponentDef[]
      /** the HTML arrived escaped and was decoded (shared/escapedHtml.ts) */
      repaired: boolean
    }
  /** no such frame, or a page the canvas does not have (the server's store answers both alike) */
  | { ok: false; missing: true }
  /** a create of a frame whose id the canvas already holds: an id is never minted twice */
  | { ok: false; exists: true }
  /** the frame has moved past the command's `ifUpdatedAt` */
  | { ok: false; conflict: FrameFields }
  /** the HTML adds inline data the frame did not hold, for the caller to word for its surface */
  | { ok: false; inline: InlineData[] }
  | { ok: false; problem: Exclude<FrameEdit, { html: string }> }
  | { ok: false; element: ElementRefusal }

/** Why an element edit was refused. */
export type ElementRefusal = Exclude<ElementLeft, 'same'>

/** A command that is not one of these, or not of its shape: refused before anything runs. */
export class InvalidCommandError extends Error {
  constructor(why: string) {
    super(`Invalid command: ${why}`)
    this.name = 'InvalidCommandError'
  }
}

/** An object (not an array, not null): what a command and its parts arrive as. */
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** A command as it arrives, before anything looks at its type: an object with a string
 *  `type`, or an `InvalidCommandError`. Every host's check of a command starts here. */
export function checkCommandObject(command: unknown): asserts command is Record<string, unknown> & { type: string } {
  if (!isRecord(command)) throw new InvalidCommandError('not an object')
  if (typeof command.type !== 'string') throw new InvalidCommandError('no type')
}

/** Run a frame HTML command over a store. `now` is when it runs. Nothing is rolled back here:
 *  whoever runs it runs it in a transaction, which a refusal writes nothing to anyway. The
 *  command is checked first (`checkFrameHtmlCommand`). */
export function runFrameCommand(
  store: FrameCommandStore,
  command: FrameHtmlCommand,
  now: () => number = Date.now,
): FrameCommandOutcome {
  checkFrameHtmlCommand(command)
  if (command.type === 'create-frame') return createFrame(store, command, now)
  if (command.type === 'write-frame') return writeFrame(store, command, now)
  return command.type === 'edit-element' ? changeElement(store, command, now) : editFrameHtml(store, command, now)
}

function createFrame(
  store: FrameCommandStore,
  command: Extract<FrameHtmlCommand, { type: 'create-frame' }>,
  now: () => number,
): FrameCommandOutcome {
  const { frameId, input, by } = command
  const found = input.html && !command.keepInline ? newInlineData(input.html) : []
  if (found.length) return { ok: false, inline: found }
  if (store.frameIdTaken(frameId)) return { ok: false, exists: true }
  const pages = store.pages()
  const pageId = input.pageId ?? pages[0]
  if (pageId === undefined || !pages.includes(pageId)) return { ok: false, missing: true }
  /* no id yet as the pass sees it: a main marker arriving in a new frame is a copy of that main */
  const refuseUnclosed = refusesUnclosed(store, command, now())
  const written = input.html === undefined ? EMPTY : prepare(store, '', input.html, '', by, { refuseUnclosed })
  const made = { id: frameId, canvasId: store.canvasId, pageId }
  const fields = newFrameFields(input, made, store.pageFrames(pageId), by, now())
  store.insertFrame(fields, written)
  return { ...written, ok: true, frame: { ...fields, html: written.html } }
}

function writeFrame(
  store: FrameCommandStore,
  command: Extract<FrameHtmlCommand, { type: 'write-frame' }>,
  now: () => number,
): FrameCommandOutcome {
  const { frameId, patch, by, ifUpdatedAt } = command
  const before = store.frame(frameId)
  if (before && ifUpdatedAt !== undefined && before.updatedAt !== ifUpdatedAt) return { ok: false, conflict: before }
  // Browser socket edits can reach this writer without the app server.
  // A refusal sends the browser through the API, which can store files.
  if (patch.html && !command.keepInline) {
    /* a frame that is not there holds nothing: the check never depends on the lookup */
    const held: Existing = before ? () => heldBy(store, frameId, command.inline ?? 'resident') : ''
    const found = newInlineData(patch.html, held)
    if (found.length) return { ok: false, inline: found }
  }
  if (!before) return { ok: false, missing: true }
  const refuseUnclosed = patch.html !== undefined && refusesUnclosed(store, command, now(), command.replace)
  return applyWrite(store, before, patch, by, now, { refuseUnclosed })
}

function editFrameHtml(
  store: FrameCommandStore,
  command: Extract<FrameHtmlCommand, { type: 'edit-frame-html' }>,
  now: () => number,
): FrameCommandOutcome {
  const { frameId, find, replace, by } = command
  const before = store.frame(frameId)
  const held = before && store.readHtml(frameId)
  if (!before || held === undefined) return { ok: false, missing: true }
  const refuseUnclosed = refusesUnclosed(store, command, now())
  const edit = matchFrameEdit(formsOf(store, held), find, replace, store.components())
  if (!edit.ok) return edit
  return applyWrite(store, before, { html: edit.html }, by, now, { refuseUnclosed })
}

/** An element that reads as asked already is a save sent twice: nothing is written. */
function changeElement(
  store: FrameCommandStore,
  command: Extract<FrameHtmlCommand, { type: 'edit-element' }>,
  now: () => number,
): FrameCommandOutcome {
  const { frameId, by } = command
  const before = store.frame(frameId)
  const held = before && store.readHtml(frameId)
  if (!before || held === undefined) return { ok: false, missing: true }
  const refuseUnclosed = refusesUnclosed(store, command, now())
  const edit = editElement(held, command, hostParsers)
  if (edit.ok) return applyWrite(store, before, { html: edit.html }, by, now, { refuseUnclosed })
  return edit.left === 'same' ? { ...EMPTY, ok: true, frame: before, stored: null } : { ok: false, element: edit.left }
}

const STREAM_IDLE_MS = 30_000

/** Has this stream gone so long without a chunk that none will come: its agent died, or never sent the last one? */
export function isAbandoned({ lastActivity }: { lastActivity: number }, now: number): boolean {
  return now - lastActivity > STREAM_IDLE_MS
}

/** Whether this write of a frame's document is refused, rather than saved with a note, when it leaves a
 *  `<doop-use>` open: an agent's whole write. A frame mid-stream holds its stream's waiting tags:
 *  the streaming agent's own edit of it is not whole (its next chunks close them), another
 *  agent's is refused outright unless it replaces the design (set_frame_html), waiting tags and all.
 *  An abandoned stream holds nobody up, but the tags it left are not this agent's to answer for: the
 *  refusal names it (`abandoned`), and the write entry settles it and sends the write again
 *  (server/canvas/canvasWrites.ts). */
export function refusesUnclosed(
  store: Pick<FrameCommandStore, 'stream'>,
  {
    frameId,
    by,
    inline,
    agent = inline !== undefined,
  }: { frameId: string; by: string; agent?: boolean; inline?: Surface },
  now: number,
  replace = false,
): boolean {
  if (!agent) return false
  if (replace) return true
  const stream = store.stream(frameId)
  if (!stream) return true
  const streamer = stream.actor.name
  const refusal = `Refused, nothing was written: ${streamer} is streaming this frame. Wait for its stream to finish, or replace the whole design with set_frame_html.`
  if (isAbandoned(stream, now)) throw new WriteRefusedError(refusal, { frameId, lastActivity: stream.lastActivity })
  if (streamer === by) return false
  throw new WriteRefusedError(refusal)
}

/** Match the agent's edit and check its result against every form it could have read. */
export function matchFrameEdit(forms: FrameForms, find: string, replace: string, components: readonly ComponentDef[]) {
  /* in whichever form the text was copied from: compact, stored, or the full form */
  const edit = editInForms(forms, find, replace, components)
  if ('problem' in edit) return { ok: false, problem: edit } as const
  /* the edited document, so a URI completed across the replacement's edges is caught too.
     Every form it may have been made in counts as what the frame already held */
  const found = newInlineData(edit.html, () => heldText(forms))
  if (found.length) return { ok: false, inline: found } as const
  return { ok: true, html: edit.html } as const
}

/** A frame's fields and HTML written as given: its HTML through the pipeline, sign-off sent back
 *  to review by a design change, and a version past the one it had. A move to a page the canvas
 *  does not have writes nothing (`missing`). A write of fields alone neither reads the document nor
 *  answers it. `repair: false`: the HTML is a document the canvas held before (a restored version),
 *  prepared as it is, not decoded as escaped markup an agent sent. Every frame command that writes
 *  a frame's fields goes through this (shared/frameMetaCommands.ts too). */
export function applyWrite(
  store: FrameCommandStore,
  before: FrameFields,
  { html: incoming, ...fields }: FramePatchFields,
  by: string,
  now: () => number,
  {
    repair = true,
    closing = 'after',
    refuseUnclosed = false,
  }: { repair?: boolean; closing?: 'before' | 'after'; refuseUnclosed?: boolean } = {},
): FrameCommandOutcome {
  if (fields.pageId !== undefined && !store.pages().includes(fields.pageId)) return { ok: false, missing: true }
  if (incoming === undefined) {
    const next = fieldsAfter(store, before, fields, by, now, isDesignChange(fields, { ...before, html: '' }))
    store.updateFrame(next)
    return { ...EMPTY, ok: true, frame: next, stored: null }
  }
  const prior = store.readHtml(before.id) ?? ''
  const written = prepare(store, before.id, incoming, prior, by, { repair, refuseUnclosed })
  /* a restore takes over before it writes: an open stream is closed on the frame it replaces */
  const held = closing === 'before' ? closeOpenStream(store, before, prior, now) : { before, html: prior }
  const designChanged = isDesignChange({ ...fields, html: written.html }, { ...held.before, html: held.html })
  const next = fieldsAfter(store, held.before, fields, by, now, designChanged)
  store.updateFrame(next, written)
  /* a write that changed the HTML ends an open stream, as the server does where it files the write */
  const closed =
    closing === 'after' && written.html !== prior ? closeOpenStream(store, next, written.html, now) : undefined
  return {
    ...written,
    ok: true,
    frame: { ...(closed?.before ?? next), html: closed?.html ?? written.html },
    stored: closed?.stored ?? written.stored,
  }
}

/** The frame's open stream closed (`closeStream`), the frame holding `html`: written again,
 *  under the stream's writer, when the close changes what is stored. */
function closeOpenStream(
  store: FrameCommandStore,
  before: FrameFields,
  html: string,
  now: () => number,
): { before: FrameFields; html: string; stored?: string } {
  const closing = store.closeStream?.(before.id, html)
  if (!closing) return { before, html }
  const designChanged = isDesignChange({ html: closing.html }, { ...before, html })
  const next = fieldsAfter(store, before, {}, closing.by, now, designChanged)
  const stored = atRest(store, closing.html)
  store.updateFrame(next, { html: closing.html, stored })
  return { before: next, html: closing.html, stored }
}

/** The incoming HTML prepared, in the forms it is held and stored in. */
function prepare(
  store: FrameCommandStore,
  frameId: string,
  incoming: string,
  prior: string,
  by: string,
  { repair = true, refuseUnclosed }: { repair?: boolean; refuseUnclosed: boolean },
) {
  const repaired = repair && looksEscapedHtml(incoming)
  const document = repaired ? decodeEscapedHtml(incoming) : incoming
  const written = store.prepareWhole(frameId, document, prior, by, [], { refuseUnclosed })
  return { ...written, stored: atRest(store, written.html), repaired }
}

const EMPTY = { html: '', stored: '', issues: [], changed: [], moved: [], repaired: false }

function atRest(store: FrameCommandStore, html: string): string {
  return store.compactFrames ? restingHtml(html, store.components()) : html
}

function formsOf(store: FrameCommandStore, stored: string): FrameForms {
  const { tokens, themes } = store.supplies()
  return frameForms(stored, { components: store.components(), tokens, themes }, contextFor(store))
}

/** What the surface counts as already in the frame. */
function heldBy(store: FrameCommandStore, frameId: string, surface: Surface): string | string[] {
  const stored = store.readHtml(frameId) ?? ''
  return surface === 'mcp' ? heldText(formsOf(store, stored)) : stored
}

/* ------------------------------------------------------------------ */
/* A command's shape, checked where it arrives                         */
/* ------------------------------------------------------------------ */

/** The surfaces an agent's write can come through (shared/inlineData.ts `Surface`). */
export const SURFACES: readonly unknown[] = ['mcp', 'resident']
const FIELD_KINDS = {
  name: 'string',
  pageId: 'string',
  x: 'number',
  y: 'number',
  width: 'number',
  height: 'number',
  html: 'string',
  demo: 'boolean',
  hidden: 'boolean',
  locked: 'boolean',
  z: 'number',
  rotation: 'number',
} as const
const PATCH_FIELDS = ['name', 'pageId', 'x', 'y', 'width', 'height', 'html', 'hidden', 'locked', 'z', 'rotation']

/** Each field of `fields` one of `allowed`, of its kind (a number finite), or absent. */
function checkFields(fields: Record<string, unknown>, allowed: readonly string[], what: string) {
  for (const [key, value] of Object.entries(fields)) {
    if (!allowed.includes(key)) throw new InvalidCommandError(`${what} has no field ${key}`)
    if (value === undefined) continue
    const kind = FIELD_KINDS[key as keyof typeof FIELD_KINDS]
    if (typeof value !== kind || (kind === 'number' && !Number.isFinite(value)))
      throw new InvalidCommandError(`${what}.${key} is not a ${kind === 'number' ? 'finite number' : kind}`)
  }
}

/** A frame HTML command as it arrives (over the network, as JSON): one of these, of its shape,
 *  or an `InvalidCommandError` saying what is wrong, before anything is read or written. */
export function checkFrameHtmlCommand(command: unknown): asserts command is FrameHtmlCommand {
  if (!isRecord(command)) throw new InvalidCommandError('not an object')
  if (typeof command.frameId !== 'string' || !command.frameId) throw new InvalidCommandError('no frame id')
  if (typeof command.by !== 'string') throw new InvalidCommandError('no writer')
  if (command.inline !== undefined && !SURFACES.includes(command.inline))
    throw new InvalidCommandError('unknown surface')
  for (const flag of ['agent', 'keepInline'] as const)
    if (command[flag] !== undefined && typeof command[flag] !== 'boolean')
      throw new InvalidCommandError(`${flag} is not a boolean`)
  if (command.type === 'create-frame') {
    if (!isRecord(command.input)) throw new InvalidCommandError('create-frame has no input')
    checkFields(command.input, Object.keys(FIELD_KINDS), 'input')
    if (typeof command.input.name !== 'string') throw new InvalidCommandError('input has no name')
    return
  }
  if (command.type === 'write-frame') {
    if (!isRecord(command.patch)) throw new InvalidCommandError('write-frame has no patch')
    checkFields(command.patch, PATCH_FIELDS, 'patch')
    if (command.ifUpdatedAt !== undefined && !Number.isFinite(command.ifUpdatedAt))
      throw new InvalidCommandError('ifUpdatedAt is not a finite number')
    if (command.replace !== undefined && typeof command.replace !== 'boolean')
      throw new InvalidCommandError('replace is not a boolean')
    return
  }
  if (command.type === 'edit-frame-html') {
    if (typeof command.find !== 'string' || !command.find) throw new InvalidCommandError('find is empty')
    if (typeof command.replace !== 'string') throw new InvalidCommandError('replace is not a string')
    if (command.inline === undefined) throw new InvalidCommandError('edit-frame-html names no surface')
    return
  }
  if (command.type === 'edit-element') {
    if (!isElementId(command.element)) throw new InvalidCommandError('element is not an element id')
    if (typeof command.html !== 'string') throw new InvalidCommandError('html is not a string')
    if (command.was !== undefined && typeof command.was !== 'string')
      throw new InvalidCommandError('was is not a string')
    return
  }
  throw new InvalidCommandError(`unknown type ${String(command.type)}`)
}
