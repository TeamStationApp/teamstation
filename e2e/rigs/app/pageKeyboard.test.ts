import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  actionKeyPoint,
  iphoneKeyboardTop,
  keyboardFrame,
  pngSize,
  pressActionKey,
  scaledFrame,
  screenBoxOf,
  shownFrame
} from './pageKeyboard'

const box = (x: number, y: number, width: number, height: number): any => ({
  x,
  y,
  width,
  height
})
const png = (width: number, height: number): Uint8Array => {
  const bytes = new Uint8Array(32)
  const view = new DataView(bytes.buffer)
  view.setUint32(16, width)
  view.setUint32(20, height)
  return bytes
}

describe('the keyboard a phone says it shows', function () {
  const frame = box(0, 1500, 1080, 924)
  const shown = { data: { visible: true, state: 'shown', frame } }

  it('scales its frame from the screen’s pixels to the hierarchy’s units', () => {
    expect(
      scaledFrame(frame, { width: 1080, height: 2424 }, box(0, 0, 540, 1212))
    ).deep.equals(box(0, 750, 540, 462))
  })

  it('reads a frame only of a keyboard at rest', () => {
    expect(shownFrame(shown)).deep.equals(frame)
    expect(shownFrame(shown.data)).deep.equals(frame)
    expect(shownFrame({ data: { ...shown.data, state: 'animating' } })).equals(
      undefined
    )
    expect(shownFrame({ data: { visible: true, state: 'shown' } })).equals(
      undefined
    )
    expect(shownFrame(null)).equals(undefined)
  })

  it('waits for two frames alike, and fails without one', async () => {
    const answers = [
      { data: { state: 'animating' } },
      { data: { state: 'shown', frame: box(0, 1900, 1080, 924) } },
      shown,
      shown
    ]
    const device = {
      keyboardVisible: async () => answers.shift() ?? shown,
      hierarchy: async () => ({ bounds: box(0, 0, 1080, 2424) }),
      screenshot: async () => png(1080, 2424)
    }
    expect(await keyboardFrame(device)).deep.equals(frame)
    expect(answers).length(0)
    let failed: unknown
    try {
      await keyboardFrame(
        { ...device, keyboardVisible: async () => ({ visible: true }) },
        0
      )
    } catch (error) {
      failed = error
    }
    expect(String(failed)).contains('no frame')
  })

  it('takes the app’s box for the screen, else the largest of the tree', () => {
    expect(
      screenBoxOf([
        { type: 'Application', bounds: box(0, 0, 393, 852) },
        { type: 'Other', bounds: box(0, -900, 393, 3000) }
      ])
    ).deep.equals(box(0, 0, 393, 852))
    expect(
      screenBoxOf([
        { type: 'Root' },
        { bounds: box(0, 0, 1080, 173) },
        { bounds: box(0, 0, 1080, 2424) },
        { bounds: box(0, 2300, 1080, 124) }
      ])
    ).deep.equals(box(0, 0, 1080, 2424))
    expect(() => screenBoxOf([{ type: 'Root' }])).throws('no boxes')
  })

  it('taps the action key at the right end of the lowest row', async () => {
    const keyboard = box(0, 1612, 1080, 788)
    // Gboard's key is 147 by 125 pixels here, its middle at 994,2159.
    expect(actionKeyPoint(keyboard, box(0, 0, 1080, 2400))).equals(
      '92.0%,90.0%'
    )
    const taps: unknown[] = []
    await pressActionKey({
      keyboardVisible: async () => ({
        data: { state: 'shown', frame: keyboard }
      }),
      // A tree in other units than the picture's pixels.
      hierarchy: async () => ({ bounds: box(0, 0, 540, 1200) }),
      screenshot: async () => png(1080, 2400),
      tapOn: async options => {
        taps.push(options)
      }
    })
    expect(taps).deep.equals([
      { point: '92.0%,90.0%', retryTapIfNoChange: false }
    ])
  })

  it('reads a PNG’s size', () => {
    expect(pngSize(png(1080, 2424))).deep.equals({ width: 1080, height: 2424 })
  })
})

describe('the keyboard in an iPhone’s tree', function () {
  const app = { type: 'Application', bounds: box(0, 0, 393, 852) }
  const keys = { type: 'Keyboard', bounds: box(0, 568, 393, 284) }

  it('starts at its whole frame, over its keys', () => {
    for (const whole of [
      { type: 'inputView', bounds: box(0, 551, 393, 301) },
      { type: 'Other', id: 'inputView', bounds: box(0, 551, 393, 301) }
    ])
      expect(iphoneKeyboardTop([app, keys, whole])).equals(551)
  })

  it('starts at its keys where the tree has no whole frame', () => {
    expect(iphoneKeyboardTop([app, keys])).equals(568)
    // An `inputView` parked below the window is a closed keyboard's.
    expect(
      iphoneKeyboardTop([
        app,
        { type: 'inputView', bounds: box(0, 869, 393, 301) },
        keys
      ])
    ).equals(568)
  })

  it('fails with none on the screen, naming what it looked for', () => {
    expect(() => iphoneKeyboardTop([app])).throws(
      'no inputView and no Keyboard'
    )
    expect(() =>
      iphoneKeyboardTop([
        app,
        { type: 'Keyboard', bounds: box(0, 869, 393, 284) }
      ])
    ).throws('no inputView and no Keyboard')
  })
})
