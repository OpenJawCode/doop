import { expect, it } from 'vitest'
import { editNeedsReview } from '../server/agents/mcp/editReview.ts'

const page = (body: string) =>
  `<!doctype html><html><head><style>.lead { color: red }</style></head><body>${body}</body></html>`

it('does not ask for a review when only text or ordinary attribute values change', () => {
  expect(editNeedsReview(page('<h1>Launch</h1>'), page('<h1>Summer sale</h1>'))).toBe(false)
  expect(
    editNeedsReview(
      page('<a href="/old-slug" data-doop-id="abc123" placeholder="Your name">Go</a>'),
      page('<a href="/new-slug" data-doop-id="def456" placeholder="Full name">Go</a>'),
    ),
  ).toBe(false)
  expect(editNeedsReview(page('<input value="Ada Lovelace">'), page('<input value="Ada Byron">'))).toBe(false)
})

it('asks for a review for structural and style changes', () => {
  expect(editNeedsReview(page('<h1>Launch</h1>'), page('<section><h1>Launch</h1></section>'))).toBe(true)
  expect(editNeedsReview(page('<h1 class="a">Launch</h1>'), page('<h1 class="b">Launch</h1>'))).toBe(true)
  expect(editNeedsReview(page('<h1 style="color:red">Launch</h1>'), page('<h1 style="color:blue">Launch</h1>'))).toBe(
    true,
  )
  expect(
    editNeedsReview(page('<h1 data-doop-theme="dark">Launch</h1>'), page('<h1 data-doop-theme="light">Launch</h1>')),
  ).toBe(true)
  expect(editNeedsReview(page('<h1>Launch</h1>'), page('<h1 hidden>Launch</h1>'))).toBe(true)
  expect(
    editNeedsReview(
      `<!doctype html><style>.lead { color: red }</style><p class="lead">Hi</p>`,
      `<!doctype html><style>.lead { color: blue }</style><p class="lead">Hi</p>`,
    ),
  ).toBe(true)
  expect(editNeedsReview(page('<h1>Launch</h1>'), page('<h1>Launch</h1><p>More</p>'))).toBe(true)
})
