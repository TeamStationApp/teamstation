// Run by `timedOutBody.integration.test.ts` alone, in a mocha of its own with
// the repository's setup: two of these tests are meant to run out of time.
// With TIMED_OUT_BODY_CONTROL=1 mocha goes on at once, as it does by itself.
import { expect } from 'chai'
import Mocha, { afterEach, describe, it } from 'mocha'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'

if (process.env.TIMED_OUT_BODY_CONTROL === '1') {
  Reflect.deleteProperty(Mocha.Test.prototype, 'run')
}

const LIMIT_MS = 200

const later = async (ms: number): Promise<void> => {
  await new Promise<void>(resolve => setTimeout(resolve, ms))
}

describe('drawing', () => {
  let root: Root
  let host: HTMLElement

  async function draw(text: string): Promise<void> {
    host = document.createElement('div')
    root = createRoot(host)
    await act(async () => {
      root.render(createElement('p', null, text))
    })
  }

  // As long as the act that runs out of time: when mocha goes on at once, that
  // one ends inside this one, and React is left counting an act still open.
  afterEach(async () => {
    await act(async () => {
      root.unmount()
      await later(LIMIT_MS * 4)
    })
  })

  it('runs out of time inside act', async function () {
    await draw('first')
    this.timeout(LIMIT_MS)
    await act(async () => {
      await later(LIMIT_MS * 4)
    })
  })

  it('draws after it', async () => {
    await draw('second')
    expect(host.textContent).equals('second')
  })
})

describe('late skip and throw', () => {
  it('runs out of time, then skips and throws', async function () {
    this.timeout(LIMIT_MS)
    setTimeout(() => {
      this.skip()
    }, LIMIT_MS * 2)
    setTimeout(() => {
      throw new Error('late throw')
    }, LIMIT_MS * 3)
    await later(LIMIT_MS * 4)
  })

  it('passes after it', async () => {
    await later(1)
  })
})
