import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { EventWeb } from '../../../rigs/eventWeb'
import { tapIn } from './games'

describe('player-layouts games', function () {
  it('taps inside a box in the point form the device driver acts on', async function () {
    const taps: unknown[] = []
    const web = {
      m: {
        tapOnPoint: async (args: unknown) => {
          taps.push(args)
        }
      }
    } as unknown as EventWeb
    await tapIn(web, { x: 10, y: 20, w: 100, h: 50 })
    await tapIn(web, { x: 10, y: 20, w: 100, h: 50 }, 0.25, 0.9)
    expect(taps).deep.equals([
      { point: '60,45', waitToSettleTimeoutMs: 0 },
      { point: '35,65', waitToSettleTimeoutMs: 0 }
    ])
  })

  it('taps again as x and y a point Mason refuses past the opening window', async function () {
    const taps: unknown[] = []
    const web = {
      m: {
        tapOnPoint: async (args: { point?: string }) => {
          taps.push(args)
          if (args.point != null)
            throw new Error('x coordinate 600 out of screen bounds (0-402)')
        }
      },
      page: {
        evaluate: async () => ({ width: 874, height: 402 })
      }
    } as unknown as EventWeb
    await tapIn(web, { x: 500, y: 100, w: 200, h: 100 })
    expect(taps).deep.equals([
      { point: '600,150', waitToSettleTimeoutMs: 0 },
      { x: 600, y: 150, waitToSettleTimeoutMs: 0 }
    ])
  })

  it('fails a refused point off the page', async function () {
    const web = {
      m: {
        tapOnPoint: async () => {
          throw new Error('x coordinate 900 out of screen bounds (0-402)')
        }
      },
      page: {
        evaluate: async () => ({ width: 874, height: 402 })
      }
    } as unknown as EventWeb
    const error = await tapIn(web, { x: 850, y: 100, w: 100, h: 100 }).then(
      () => null,
      (thrown: unknown) => thrown
    )
    expect(String(error)).match(/out of screen bounds/)
  })
})
