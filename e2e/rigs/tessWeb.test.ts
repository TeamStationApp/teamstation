import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { Emulation } from '../core/browserCdp'
import { BlockedError } from '../core/result'
import { PINNED_CLOCK, tessBrowser } from './tessWeb'

describe('Tess in a browser', function () {
  /** Hands out leased Mason browsers, whose own page is Blocked. */
  function masonBrowsers(): {
    ctx: Parameters<typeof tessBrowser>[0]
    asked: Array<{ size: unknown; emulation: Emulation }>
  } {
    const asked: Array<{ size: unknown; emulation: Emulation }> = []
    const ctx = {
      browser: async (size: unknown, emulation: Emulation) => {
        asked.push({ size, emulation })
        return {
          m: {},
          web: {},
          get page() {
            throw new BlockedError('no page')
          }
        }
      }
    } as unknown as Parameters<typeof tessBrowser>[0]
    return { ctx, asked }
  }

  it('pins the clock unless it runs live, and asks for video only when it plays', async function () {
    const { ctx, asked } = masonBrowsers()
    await tessBrowser(ctx)
    await tessBrowser(ctx, {
      width: 1024,
      height: 700,
      liveClock: true,
      video: true
    })
    const [pinned, live] = asked
    expect(pinned.size).deep.equals({ width: 1536, height: 900 })
    expect(pinned.emulation.clock).equals(PINNED_CLOCK)
    expect(pinned.emulation).not.to.have.property('h264')
    expect(live.size).deep.equals({ width: 1024, height: 700 })
    expect(live.emulation).not.to.have.property('clock')
    expect(live.emulation.h264).equals(true)
    for (const { emulation } of asked) {
      expect(emulation.timeZone).equals('America/Los_Angeles')
      expect(emulation.beforeLoad).includes('caret-color: transparent')
      expect(emulation.beforeLoad).includes('getUserMedia')
    }
  })

  it('reads the page through Mason only for a scenario that asks', async function () {
    const { ctx } = masonBrowsers()
    const read = await tessBrowser(ctx, { masonPage: true })
    expect(typeof read.page.evaluate).equals('function')
    const kept = await tessBrowser(ctx)
    expect(() => kept.page).throws(BlockedError)
  })
})
