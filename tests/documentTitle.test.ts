import { describe, expect, it } from 'vitest'
import { canvasDocumentTitle, DEFAULT_TITLE } from '../src/lib/documentTitle'

const canvas = (name: string, pages: { id: string; name: string }[] = [], id = 'c1') => ({ id, name, pages })

describe('canvasDocumentTitle', () => {
  it('names the canvas, then Doop, so a tab and a history entry can be found', () => {
    expect(canvasDocumentTitle(canvas('Acme landing'), null, 'c1')).toBe('Acme landing — Doop')
  })

  it('puts the open page first when the canvas has more than one', () => {
    const pages = [
      { id: 'p1', name: 'Overview' },
      { id: 'p2', name: 'Pricing' },
    ]
    expect(canvasDocumentTitle(canvas('Acme', pages), 'p2', 'c1')).toBe('Pricing · Acme — Doop')
  })

  it('leaves a single-page canvas as the canvas alone, named or not', () => {
    const pages = [{ id: 'p1', name: 'Page 1' }]
    expect(canvasDocumentTitle(canvas('Acme', pages), 'p1', 'c1')).toBe('Acme — Doop')
  })

  it('falls back to the first page when the open page is not known yet', () => {
    const pages = [
      { id: 'p1', name: 'Overview' },
      { id: 'p2', name: 'Pricing' },
    ]
    expect(canvasDocumentTitle(canvas('Acme', pages), undefined, 'c1')).toBe('Overview · Acme — Doop')
  })

  it('keeps the default title while the store still holds the previous canvas', () => {
    expect(canvasDocumentTitle(canvas('Previous', [], 'c0'), null, 'c1')).toBe(DEFAULT_TITLE)
    expect(canvasDocumentTitle(null, null, 'c1')).toBe(DEFAULT_TITLE)
  })

  it('never leaves a nameless tab for a canvas that was not named', () => {
    expect(canvasDocumentTitle(canvas('   '), null, 'c1')).toBe('Untitled canvas — Doop')
  })
})
