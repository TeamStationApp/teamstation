import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'

import {
  browserFor,
  browserWindowSize,
  deviceMetricsResizer,
  openAtRequestedSize,
  resizeViewport
} from './browserCdp'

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

  it('keeps a phone’s layout at every size', async function () {
    const { sent, page } = recorder()
    await deviceMetricsResizer(page, { phoneLayout: true })({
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

describe('the window a harness browser opens at', function () {
  it('opens at the requested size unless the session names a wider one', function () {
    expect(browserWindowSize({ width: 390, height: 844 })).equals('390x844')
    expect(
      browserWindowSize(
        { width: 390, height: 844 },
        { widest: { width: 1440, height: 900 } }
      )
    ).equals('1440x900')
    expect(
      browserWindowSize(
        { width: 390, height: 3000 },
        { widest: { width: 1440, height: 900 } }
      )
    ).equals('1440x3000')
  })

  const recorder = (): {
    sent: Array<[string, unknown]>
    page: Parameters<typeof openAtRequestedSize>[0]
  } => {
    const sent: Array<[string, unknown]> = []
    return {
      sent,
      page: {
        createCDPSession: async () => ({
          send: async (method, params) => {
            sent.push([method, params])
          }
        })
      }
    }
  }

  it('shrinks a session that names its widest size to the size it opened at', async function () {
    const { sent, page } = recorder()
    await openAtRequestedSize(
      page,
      { width: 390, height: 844 },
      { widest: { width: 1440, height: 900 } }
    )
    expect(sent).deep.equals([
      [
        'Emulation.setDeviceMetricsOverride',
        { width: 390, height: 844, deviceScaleFactor: 1, mobile: false }
      ]
    ])
  })

  it('lays a session out as a phone’s when it asks for that, widest or not', async function () {
    for (const widest of [undefined, { width: 1440, height: 900 }]) {
      const { sent, page } = recorder()
      await openAtRequestedSize(
        page,
        { width: 390, height: 844 },
        { widest, phoneLayout: true }
      )
      expect(sent).deep.equals([
        [
          'Emulation.setDeviceMetricsOverride',
          { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }
        ]
      ])
    }
  })

  it('leaves every other session, and a touch session, as it opened', async function () {
    const { sent, page } = recorder()
    await openAtRequestedSize(page, { width: 390, height: 844 })
    await openAtRequestedSize(
      page,
      { width: 390, height: 844 },
      {
        widest: { width: 1440, height: 900 },
        touch: { width: 390, height: 844 }
      }
    )
    expect(sent).deep.equals([])
  })
})
