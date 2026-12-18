import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { WebSession } from '../../../core/spec'
import { longPress } from './boardPage'

describe('scoreboard boardPage', function () {
  it('holds a long press on a control in the point form the device driver acts on', async function () {
    const taps: unknown[] = []
    const session = {
      page: {
        waitForSelector: async () => ({
          boundingBox: async () => ({ x: 30, y: 100, width: 90, height: 40 })
        })
      },
      m: {
        tapOnPoint: async (args: unknown) => {
          taps.push(args)
        }
      }
    } as unknown as WebSession
    await longPress(session, 'Undo')
    expect(taps).deep.equals([
      { point: '60,120', longPress: true, duration: 800 }
    ])
  })
})
