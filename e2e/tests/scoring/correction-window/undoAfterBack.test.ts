import { expect } from 'chai'
import { JSDOM } from 'jsdom'
import { afterEach, describe, it } from 'mocha'

import { stubGlobal } from '../../../rigs/scoring/port/stubGlobal'
import {
  assertPressClosed,
  assertRanOut,
  watchCountdown
} from './undo-after-back.e2e'

type Watched = Parameters<typeof watchCountdown>[0]

const restores: Array<() => void> = []

/** The scoring page with the window open at five seconds. */
function open(): { page: Watched; shows: (left: number | null) => void } {
  const { window } = new JSDOM(
    '<div aria-label="Time to edit play" aria-valuenow="5"></div>'
  )
  restores.push(
    stubGlobal('window', window),
    stubGlobal('document', window.document)
  )
  const bar = window.document.querySelector('div')!
  return {
    page: {
      evaluate: async (run: (...args: unknown[]) => unknown, ...args: any[]) =>
        run(...args)
    } as unknown as Watched,
    shows: left => {
      if (left == null) bar.remove()
      else bar.setAttribute('aria-valuenow', String(left))
    }
  }
}

const pause = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

describe('the correction window’s countdown, followed in the page', function () {
  afterEach(function () {
    while (restores.length > 0) restores.pop()!()
  })

  it('gives every number shown and the closing, read long after', async function () {
    const { page, shows } = open()
    const countdown = await watchCountdown(page)
    for (const left of [4, 3, 2, 1, null]) {
      await pause(200)
      shows(left)
    }
    await pause(300)
    const seen = await countdown()
    expect(seen).deep.equals({ shown: [5, 4, 3, 2, 1], closed: true })
    assertRanOut(seen)
  })

  it('fails a window that stands still', async function () {
    const { page, shows } = open()
    const seen = await (await watchCountdown(page))(300)
    expect(seen).deep.equals({ shown: [5], closed: false })
    expect(() => {
      assertRanOut(seen)
    }).throws('closed by itself')
    shows(null)
    await pause(100)
  })

  it('fails a window that closes early, never counts or starts over', function () {
    for (const shown of [[], [1], [5, 4, 3], [5, 4, 5, 4, 3, 2, 1]])
      expect(() => {
        assertRanOut({ shown, closed: true })
      }, shown.join()).throws('the countdown read')
  })

  it('tells a window a press closed from one that closed by itself', async function () {
    const { page, shows } = open()
    const countdown = await watchCountdown(page)
    await pause(100)
    shows(null)
    const seen = await countdown()
    expect(seen).deep.equals({ shown: [5], closed: true })
    assertPressClosed(seen)
    assertPressClosed({ shown: [5, 4, 3, 2], closed: true })
    for (const shown of [[], [5, 4, 3, 2, 1], [5, 4, 3, 2, 1, 0]])
      expect(() => {
        assertPressClosed({ shown, closed: true })
      }, shown.join()).throws('closed by the press')
  })

  it('fails a window still standing after the press', function () {
    expect(() => {
      assertPressClosed({ shown: [5, 4, 3], closed: false })
    }).throws('the window closed')
  })
})
