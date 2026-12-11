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
})
