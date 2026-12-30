import { expect, it } from 'vitest'
import { matchFrameEdit, type FrameForms } from '../shared/frameCommands.ts'
import type { ComponentDef } from '../shared/components.ts'

const button = {
  id: 'cbutton001',
  name: 'Button',
  props: [
    { name: 'label', type: 'text' },
    { name: 'tone', type: 'enum', options: ['solid', 'ghost'], default: 'solid' },
  ],
} as unknown as ComponentDef

const forms = (compact: string): FrameForms => ({ stored: compact, compact, composed: compact })
const replacement = '<doop-use component="Button" label="Paired" tone="ghost" id="abc123"></doop-use>'

it('finds a <doop-use> whose attributes were reordered and given an id', () => {
  const result = matchFrameEdit(
    forms('<doop-use component="Button" id="abc123" label="Pair"></doop-use>'),
    '<doop-use label="Pair" component="Button"></doop-use>',
    replacement,
    [button],
  )
  expect(result).toEqual({ ok: true, html: replacement })
})

it('finds a <doop-use> whose default prop was left out of the rewritten markup', () => {
  const result = matchFrameEdit(
    forms('<doop-use component="Button" id="abc123" label="Pair"></doop-use>'),
    '<doop-use component="Button" tone="solid" label="Pair"></doop-use>',
    replacement,
    [button],
  )
  expect(result).toEqual({ ok: true, html: replacement })
})

it('finds an opening <doop-use> tag quoted without its closing tag', () => {
  const result = matchFrameEdit(
    forms('<doop-use component="Button" id="abc123" label="Pair"></doop-use>'),
    '<doop-use tone="solid" label="Pair" component="Button">',
    '<doop-use tone="ghost" label="Paired" component="Button">',
    [button],
  )
  expect(result).toEqual({
    ok: true,
    html: '<doop-use tone="ghost" label="Paired" component="Button"></doop-use>',
  })
})

it('does not match a <doop-use> with another prop value or an extra non-default prop', () => {
  const wrongValue = matchFrameEdit(
    forms('<doop-use component="Button" id="abc123" label="Pair" tone="ghost"></doop-use>'),
    '<doop-use component="Button" tone="solid" label="Pair"></doop-use>',
    replacement,
    [button],
  )
  expect(wrongValue).toEqual({ ok: false, problem: { problem: 'not_found' } })
  const extra = matchFrameEdit(
    forms('<doop-use component="Button" id="abc123" label="Pair" tone="solid" other="x"></doop-use>'),
    '<doop-use component="Button" tone="solid" label="Pair"></doop-use>',
    replacement,
    [button],
  )
  expect(extra).toEqual({ ok: false, problem: { problem: 'not_found' } })
})

it('reports two matching <doop-use> tags as ambiguous', () => {
  const html =
    '<doop-use component="Button" id="one234" label="Pair"></doop-use><doop-use component="Button" id="two345" label="Pair"></doop-use>'
  const result = matchFrameEdit(forms(html), '<doop-use label="Pair" component="Button"></doop-use>', replacement, [
    button,
  ])
  expect(result).toEqual({ ok: false, problem: { problem: 'ambiguous', count: 2 } })
})
