import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'

import { browserFor, deviceMetricsResizer, resizeViewport } from './browserCdp'

describe('the browser a scenario opens', function () {
  const was = process.env.TS_E2E_H264_CHROME
  afterEach(() => {
    if (was === undefined) delete process.env.TS_E2E_H264_CHROME
    else process.env.TS_E2E_H264_CHROME = was
  })

  it('opens the Chrome TS_E2E_H264_CHROME names for H.264, and Chromium otherwise', async function () {
    process.env.TS_E2E_H264_CHROME = __filename
    expect(await browserFor({ h264: true })).equals(__filename)
    expect(await browserFor({})).equals('chromium')
  })
})

describe('resizing a web session', function () {
  const recorder = (): {
    sent: Array<[string, unknown]>
    sessions: () => number
    page: Parameters<typeof deviceMetricsResizer>[0]
  } => {
    const sent: Array<[string, unknown]> = []
    let opened = 0
    return {
      sent,
      sessions: () => opened,
      page: {
        createCDPSession: async () => {
          opened++
          return {
            send: async (method, params) => {
              sent.push([method, params])
            }
          }
        }
      }
    }
  }

  it('sets device metrics only, never touch emulation, on one session it keeps', async function () {
    const { sent, sessions, page } = recorder()
    const resize = deviceMetricsResizer(page)
    await resize({ width: 1200, height: 780 })
    await resize({ width: 390, height: 780 })
    expect(sent).deep.equals([
      [
        'Emulation.setDeviceMetricsOverride',
        { width: 1200, height: 780, deviceScaleFactor: 1, mobile: false }
      ],
      [
        'Emulation.setDeviceMetricsOverride',
        { width: 390, height: 780, deviceScaleFactor: 1, mobile: false }
      ]
    ])
    expect(sessions()).equals(1)
  })

  it('shares the one session among every resize of a page, and passes scale and mobile', async function () {
    const { sent, sessions, page } = recorder()
    await deviceMetricsResizer(page)({ width: 800, height: 600 })
    await resizeViewport(page, {
      width: 402,
      height: 874,
      deviceScaleFactor: 2,
      mobile: true
    })
    expect(sessions()).equals(1)
    expect(sent[1]).deep.equals([
      'Emulation.setDeviceMetricsOverride',
      { width: 402, height: 874, deviceScaleFactor: 2, mobile: true }
    ])
    await resizeViewport(recorder().page, { width: 1, height: 1 })
    expect(sessions()).equals(1)
  })

  it('keeps a touch session mobile', async function () {
    const { sent, page } = recorder()
    await deviceMetricsResizer(page, { touch: { width: 390, height: 844 } })({
      width: 430,
      height: 932
    })
    expect(sent).deep.equals([
      [
        'Emulation.setDeviceMetricsOverride',
        { width: 430, height: 932, deviceScaleFactor: 1, mobile: true }
      ]
    ])
  })
})
