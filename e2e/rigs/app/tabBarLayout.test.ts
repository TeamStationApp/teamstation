import { expect } from 'chai'
import { describe, it } from 'mocha'

import { verifyWebTabLabels } from './tabBarLayout'

describe('the web tab labels check', function () {
  it('steps the width through device metrics only, then restores the caller’s viewport', async function () {
    const sent: Array<[string, unknown]> = []
    const page = {
      viewport: () => ({
        width: 402,
        height: 874,
        deviceScaleFactor: 1,
        hasTouch: true,
        isMobile: true
      }),
      setViewport: async () => {
        throw new Error('setViewport would send setTouchEmulationEnabled')
      },
      evaluate: async () => undefined,
      waitForFunction: async () => undefined,
      createCDPSession: async () => ({
        send: async (method: string, params: unknown) => {
          sent.push([method, params])
        }
      })
    }
    await verifyWebTabLabels(page as any)
    expect(sent.map(([method]) => method)).deep.equals(
      Array(4).fill('Emulation.setDeviceMetricsOverride')
    )
    expect(sent.map(([, params]) => params)).deep.equals(
      [393, 320, 280, 402].map(width => ({
        width,
        height: 874,
        deviceScaleFactor: 1,
        mobile: true
      }))
    )
  })
})
