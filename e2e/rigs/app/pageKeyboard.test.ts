import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  actionKeyPoint,
  between,
  clearOf,
  columnOf,
  contrastOf,
  fadeRead,
  fieldsOf,
  iphoneKeyboardTop,
  keyboardFrame,
  keyboardGone,
  leftToGo,
  named,
  pathOf,
  type Picture,
  placesBetween,
  pngSize,
  pressActionKey,
  scaledFrame,
  screenBoxOf,
  shiftBetween,
  shownFrame,
  wentBack,
  withoutMotion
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

  it('waits for it to go', async () => {
    const answers = [shown, { data: { visible: false } }]
    const device = {
      keyboardVisible: async () => answers.shift(),
      hierarchy: async () => ({}),
      screenshot: async () => png(1, 1)
    }
    await keyboardGone(device)
    expect(answers).length(0)
    let failed: unknown
    try {
      await keyboardGone({ ...device, keyboardVisible: async () => shown }, 0)
    } catch (error) {
      failed = error
    }
    expect(String(failed)).contains('stayed up')
  })

  it('counts a box clear when it, and the space asked, ends at its top', () => {
    expect(clearOf(box(0, 1400, 10, 100), frame)).equals(true)
    expect(clearOf(box(0, 1402, 10, 100), frame)).equals(false)
    expect(clearOf(box(0, 1300, 10, 100), frame, 126)).equals(false)
    expect(clearOf(box(0, 1274, 10, 100), frame, 126)).equals(true)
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

describe('what a phone’s tree says of a page', function () {
  it('finds the screen, the fields from the top, and a node by its words', () => {
    const nodes: any[] = [
      { type: 'Root' },
      { type: 'FrameLayout', bounds: box(0, 0, 1080, 173) },
      { type: 'FrameLayout', bounds: box(0, 0, 1080, 2424) },
      { type: 'EditText', bounds: box(0, 900, 100, 50) },
      { type: 'EditText', bounds: box(0, 200, 100, 50) },
      { type: 'EditText', bounds: box(0, 100, 100, 0) },
      { type: 'TextView', text: 'Demo', bounds: box(0, 10, 5, 5) },
      { type: 'Button', accessibilityText: 'Send', bounds: box(1, 1, 5, 5) }
    ]
    expect(screenBoxOf(nodes).height).equals(2424)
    expect(fieldsOf(nodes).map(({ y }) => y)).deep.equals([200, 900])
    expect(named(nodes, 'Demo')?.y).equals(10)
    expect(named(nodes, 'Send')?.y).equals(1)
    expect(named(nodes, 'Nothing')).equals(undefined)
    expect(() => screenBoxOf([])).to.throw('no boxes')
  })
})

describe('a phone with its animations removed', function () {
  const phone = (
    fail?: (name: string) => Error | undefined
  ): { calls: string[]; command: (n: string, a: object) => Promise<void> } => {
    const calls: string[] = []
    return {
      calls,
      command: async (name, args) => {
        calls.push(`${name} ${JSON.stringify(args)}`)
        const error = fail?.(name)
        if (error != null) throw error
      }
    }
  }
  const SET =
    'setDeviceEmulation {"mediaFeatures":{"prefers-reduced-motion":"reduce"}}'
  const RESET = 'resetDeviceEmulation {}'
  const thrownBy = async (run: Promise<void>): Promise<unknown> =>
    await run.then(
      () => undefined,
      (error: unknown) => error
    )

  it('has them removed for the action, and put back after it', async () => {
    const m = phone()
    await withoutMotion(m, async () => {
      m.calls.push('action')
    })
    expect(m.calls).deep.equals([SET, 'action', RESET])
  })
  it('puts them back after an action, or a setting, that failed', async () => {
    const m = phone()
    const lost = new Error('lost')
    const failed = withoutMotion(m, async () => {
      throw lost
    })
    expect(await thrownBy(failed)).equals(lost)
    expect(m.calls).deep.equals([SET, RESET])
    const late = new Error('timed out')
    const slow = phone(name =>
      name === 'setDeviceEmulation' ? late : undefined
    )
    const unset = withoutMotion(slow, async () => {
      slow.calls.push('action')
    })
    expect(await thrownBy(unset)).equals(late)
    expect(slow.calls).deep.equals([SET, RESET])
  })
  it('says so when they were not put back', async () => {
    const stuck = new Error('stuck')
    const m = phone(name =>
      name === 'resetDeviceEmulation' ? stuck : undefined
    )
    expect(await thrownBy(withoutMotion(m, async () => undefined))).equals(
      stuck
    )
  })
})

describe('what a page did in a recording', function () {
  const ROWS = { top: 20, bottom: 220 }
  /** A page of uneven stripes, scrolled `up` rows, `shown` of its contrast. */
  const picture = (up: number, shown = 1, at = 0): Picture => ({
    at,
    columns: [0, 1].map(
      n =>
        new Uint8Array(
          Array.from({ length: 240 }, (_, y) => {
            const row = y + up
            const dark = (row * row + n * 7) % 1009 < 330
            return Math.round(200 - (dark ? 120 : 0) * shown)
          })
        )
    )
  })

  it('takes a column of a frame as the mean about it', () => {
    const data = new Uint8Array([0, 10, 20, 30, 40, 50, 60, 70, 80, 90])
    const frame = { width: 5, height: 2, data }
    expect([...columnOf(frame, 0.5)]).deep.equals([20, 70])
    expect([...columnOf(frame, 0, 1)]).deep.equals([10, 60])
  })

  it('follows the page by what its rows show', () => {
    expect(shiftBetween(picture(0), picture(0), ROWS, 30)).equals(0)
    expect(shiftBetween(picture(0), picture(9), ROWS, 30)).equals(9)
    expect(shiftBetween(picture(9), picture(0), ROWS, 30)).equals(-9)
    const path = pathOf(
      [0, 0, 10, 25, 31, 31].map(up => picture(up)),
      ROWS
    )
    expect(path).deep.equals([0, 0, 10, 25, 31, 31])
    expect(placesBetween(path)).deep.equals([10, 25])
    expect(placesBetween([0, 0, 31])).deep.equals([])
  })

  it('says how far a page had to go, by the frames that show where it ends', () => {
    // What the rows showed first is nowhere in the last frame.
    const other: Picture = {
      at: 0,
      columns: [0, 1].map(() => new Uint8Array(240).fill(40))
    }
    const moves = [100, 30, 4, 0, 0].map(up => picture(up))
    expect(leftToGo([other, other, ...moves], ROWS)).deep.equals([
      -100, -30, -4, 0, 0
    ])
    expect(leftToGo([other, other, picture(0)], ROWS)).deep.equals([0])
  })

  it('says how far a path went back', () => {
    expect(wentBack([0, 10, 20], 1)).equals(0)
    expect(wentBack([0, 10, 4, 20], 1)).equals(6)
    expect(wentBack([20, 10, 0], -1)).equals(0)
    expect(wentBack([20, 0, 12], -1)).equals(12)
  })

  const read = (...frames: Picture[]): ReturnType<typeof fadeRead> =>
    fadeRead(frames, ROWS)
  const out = picture(0, 0)

  it('reads a fade between two places', () => {
    expect(contrastOf(out, ROWS)).equals(0)
    expect(
      read(picture(0), picture(0, 0.5), out, picture(30, 0.5), picture(30))
    ).deep.equals({ faded: 3, least: 0, astray: [] })
  })

  it('says a page that snaps, or snaps half faded, was never out', () => {
    expect(read(picture(0), picture(30)).least).equals(1)
    const half = read(
      picture(0),
      picture(0, 0.6),
      picture(30, 0.6),
      picture(30)
    )
    expect(half.least).within(0.5, 0.7)
  })

  it('finds a slide, whole or part of the way out or in', () => {
    const whole = read(...[0, 10, 20, 30].map(up => picture(up)))
    expect(whole.least).greaterThan(0.9)
    expect(whole.astray).not.deep.equals([])
    expect(
      read(picture(0), picture(10, 0.5), out, picture(30, 0.5), picture(30))
        .astray
    ).deep.equals([1])
    expect(
      read(picture(0), picture(0, 0.5), out, picture(20, 0.5), picture(30))
        .astray
    ).deep.equals([3])
    expect(
      read(picture(0), picture(0, 0.5), out, picture(15), picture(30)).astray
    ).deep.equals([3])
  })

  it('leaves out the frames at a place where the rows show nothing', () => {
    const faint = picture(0, 0.02)
    // The page's own colour, not that of the band the rows are in.
    const other: Picture = {
      at: 0,
      columns: picture(0, 0.01).columns.map(column => column.map(v => v - 20))
    }
    expect(
      read(faint, other, out, picture(30, 0.5), picture(30)).astray
    ).deep.equals([])
    expect(
      read(faint, other, out, picture(20, 0.5), picture(30)).astray
    ).deep.equals([3])
    // What little is left of them as the page is out says nothing of the fade.
    const rest = picture(0, 0.01)
    expect(contrastOf(rest, ROWS)).greaterThan(contrastOf(faint, ROWS) / 10)
    expect(read(faint, rest, picture(30, 0.5), picture(30)).least).lessThan(0.1)
    expect(read(picture(30), rest, faint).least).lessThan(0.1)
    // Nothing at first: the way in is held against the page when it is out.
    const gone: Picture = {
      at: 0,
      columns: other.columns.map(column => column.map(v => v - 60))
    }
    const back: Picture = {
      at: 0,
      columns: picture(30).columns.map((column, i) =>
        column.map((v, y) => Math.round((v + gone.columns[i][y]) / 2))
      )
    }
    expect(read(out, out, gone, back, picture(30)).astray).deep.equals([])
  })

  it('finds a page that comes back where it was, and then snaps', () => {
    expect(
      read(picture(0), out, picture(0, 0.5), picture(0), picture(30)).astray
    ).deep.equals([2, 3])
  })

  it('takes a place with more in it, on its way in, as that place', () => {
    const first = picture(0, 0.5)
    expect(read(first, out, picture(30, 0.7), picture(30))).deep.equals({
      faded: 2,
      least: 0,
      astray: []
    })
    expect(read(first, out, picture(15, 0.7), picture(30)).astray).deep.equals([
      2
    ])
  })

  it('takes the frames between two times', () => {
    const all = [0, 1, 2, 3].map(at => picture(0, 1, at))
    expect(between(all, 1, 2).map(({ at }) => at)).deep.equals([1, 2])
  })
})
