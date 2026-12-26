import { expect } from 'chai'
import { describe, it } from 'mocha'

import { type MapRun, tapInMapFrame } from './mapFrames'

describe('mapFrames', function () {
  it('taps an element inside the map frame at its point on the screen', async function () {
    const taps: unknown[] = []
    const frame = {
      url: () => 'http://stack.test/mapFrame.html',
      frameElement: async () => ({
        evaluate: async () => true,
        boundingBox: async () => ({ x: 10, y: 200, width: 390, height: 300 })
      }),
      evaluate: async () => ({ x: 40.4, y: 60.6 })
    }
    const run = {
      page: { frames: () => [frame] },
      m: {
        tapOnPoint: async (args: unknown) => {
          taps.push(args)
        }
      }
    } as unknown as MapRun
    await tapInMapFrame(run, '[data-google-maps-stub] [data-lat]')
    expect(taps).deep.equals([{ point: '50,261' }])
  })
})
