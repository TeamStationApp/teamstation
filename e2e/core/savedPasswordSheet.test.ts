import { expect } from 'chai'

import {
  closeSavedPasswordSheet,
  savedPasswordSheet
} from './savedPasswordSheet'
import {
  BUBBLE_CLOSE_BOX,
  CLOSE_BOX,
  FILL_BOX,
  flatTree,
  SAVED_ACCOUNT,
  savedPasswordBubbleNode,
  savedPasswordSheetNode,
  tapIn
} from './savedPasswordSheetFakes'
import type { FocusNode } from './typeInto'

const PAGE: FocusNode = {
  type: 'WebView',
  children: [
    {
      id: 'Password',
      type: 'SecureTextField',
      bounds: { x: 32, y: 404, width: 326, height: 48 }
    }
  ]
}

describe('savedPasswordSheet', function () {
  it("gives the bounds of the sheet's Close", function () {
    expect(
      savedPasswordSheet(flatTree([PAGE, savedPasswordSheetNode()]))
    ).deep.equals(CLOSE_BOX)
  })

  it('gives nothing without the sheet, without either of its buttons, or with it parked below the screen', function () {
    const pageClose: FocusNode = {
      id: 'xmark',
      type: 'Button',
      bounds: { x: 340, y: 60, width: 32, height: 32 }
    }
    const keyboard: FocusNode = {
      type: 'Keyboard',
      bounds: { x: 0, y: 568, width: 390, height: 226 }
    }
    for (const children of [
      [],
      [PAGE, pageClose],
      [PAGE, keyboard],
      [pageClose, savedPasswordSheetNode(0, ['xmark'])],
      [savedPasswordSheetNode(0, ['FillPasswordButton'])],
      [savedPasswordSheetNode(366)]
    ])
      expect(savedPasswordSheet(flatTree(children))).equals(undefined)
    expect(savedPasswordSheet([])).equals(undefined)
    expect(
      savedPasswordSheet(
        flatTree([pageClose, savedPasswordSheetNode(), pageClose])
      )
    ).deep.equals(CLOSE_BOX)
  })

  it("gives the bounds of the Close of iOS 26's bubble, and nothing for a page's own node of that name", function () {
    const bubble = savedPasswordBubbleNode()
    expect(savedPasswordSheet(flatTree([PAGE, bubble]))).deep.equals(
      BUBBLE_CLOSE_BOX
    )
    expect(savedPasswordSheet(flatTree([{ ...bubble, inPage: true }]))).equals(
      undefined
    )
  })

  it('gives nothing for a Close listed without a size, and its place where the tree does not say how large the screen is', function () {
    const sheet = savedPasswordSheetNode()
    const [head, ...rest] = sheet.children ?? []
    const sizeless: FocusNode = {
      ...sheet,
      children: [
        {
          ...head,
          children: [
            { id: 'xmark', bounds: { x: 0, y: 0, width: 0, height: 0 } }
          ]
        },
        ...rest
      ]
    }
    expect(savedPasswordSheet(flatTree([sizeless]))).equals(undefined)
    expect(savedPasswordSheet([{ children: [sheet] }, sheet])).deep.equals(
      CLOSE_BOX
    )
  })
})

describe('closeSavedPasswordSheet', function () {
  /** Long enough that no wait ends by the clock on a busy machine. */
  const LONG_MS = 15_000

  /**
   * A phone whose tree is `before(look)` until something is tapped, and
   * `after(look)` from then on, the looks counted from 0 in each.
   */
  function phone(
    before: (look: number) => FocusNode[],
    after: (look: number) => FocusNode[] = () => flatTree([PAGE])
  ): {
    device: any
    look: () => Promise<FocusNode[]>
    taps: Array<{ point?: string }>
    looks: () => number
  } {
    const taps: Array<{ point?: string }> = []
    let looks = 0
    let sinceTap = 0
    return {
      device: {
        tapOn: async (selector: { point?: string }) => {
          taps.push(selector)
        }
      },
      look: async () => {
        looks++
        return taps.length === 0 ? before(looks - 1) : after(sinceTap++)
      },
      taps,
      looks: () => looks
    }
  }

  const sheetAt = (lower: number): FocusNode[] =>
    flatTree([PAGE, savedPasswordSheetNode(lower)])

  async function failure(work: Promise<unknown>): Promise<string | undefined> {
    try {
      await work
    } catch (error) {
      return (error as Error).message
    }
    return undefined
  }

  it("taps once, at Close's centre and never on the button that fills the password, and answers yes once the sheet has gone", async function () {
    const { device, look, taps, looks } = phone(
      () => sheetAt(0),
      // Two looks still show it, and one cannot be read.
      at => (at < 2 ? sheetAt(at * 100) : at === 2 ? [] : flatTree([PAGE]))
    )
    expect(
      await closeSavedPasswordSheet(device, 'Password', look, LONG_MS)
    ).equals(true)
    expect(taps).deep.equals([{ point: '352,510' }])
    expect(tapIn(taps[0], CLOSE_BOX)).equals(true)
    expect(tapIn(taps[0], FILL_BOX)).equals(false)
    expect(looks()).equals(6)
  })

  it("closes iOS 26's bubble by its own Close, never by the account it offers", async function () {
    const { device, look, taps } = phone(() =>
      flatTree([PAGE, savedPasswordBubbleNode()])
    )
    expect(
      await closeSavedPasswordSheet(device, 'Password', look, LONG_MS)
    ).equals(true)
    expect(taps.map(tap => tapIn(tap, BUBBLE_CLOSE_BOX))).deep.equals([true])
  })

  it("closes the sheet that iOS 26 raises at the bubble's Close, and fails if the bubble then comes back", async function () {
    for (const [last, outcome] of [
      [flatTree([PAGE]), undefined],
      [
        flatTree([PAGE, savedPasswordBubbleNode()]),
        "Password never took focus: iOS's saved-password sheet did not close"
      ]
    ] as const) {
      const taps: Array<{ point?: string }> = []
      // What is up after no tap, one and two, the sheet rising at first.
      const screens = [
        () => flatTree([PAGE, savedPasswordBubbleNode()]),
        (at: number) => sheetAt(at === 0 ? 200 : 0),
        () => last
      ]
      let since = 0
      const device = {
        tapOn: async (selector: { point?: string }) => {
          taps.push(selector)
          since = 0
        }
      }
      const closing = closeSavedPasswordSheet(
        device,
        'Password',
        async () => screens[taps.length](since++),
        outcome == null ? LONG_MS : 150
      )
      if (outcome == null) expect(await closing).equals(true)
      else expect(await failure(closing)).equals(outcome)
      expect(taps).has.length(2)
      expect(tapIn(taps[0], BUBBLE_CLOSE_BOX)).equals(true)
      expect(tapIn(taps[1], CLOSE_BOX)).equals(true)
    }
  })

  it('closes a sheet that comes up a moment after the bubble has gone', async function () {
    const taps: Array<{ point?: string }> = []
    // What is up after no tap, one and two: nothing at all in between.
    const screens = [
      () => flatTree([PAGE, savedPasswordBubbleNode()]),
      (at: number) => (at < 3 ? flatTree([PAGE]) : sheetAt(0)),
      () => flatTree([PAGE])
    ]
    let since = 0
    const device = {
      tapOn: async (selector: { point?: string }) => {
        taps.push(selector)
        since = 0
      }
    }
    expect(
      await closeSavedPasswordSheet(
        device,
        'Password',
        async () => screens[taps.length](since++),
        LONG_MS
      )
    ).equals(true)
    expect(taps).has.length(2)
    expect(tapIn(taps[1], CLOSE_BOX)).equals(true)
  })

  it('taps a sheet still rising only once its Close is at rest', async function () {
    const { device, look, taps, looks } = phone(at =>
      // Close passes over the place of the button that fills the password.
      at === 2 ? [] : sheetAt([300, 200, 0, 100][at] ?? 0)
    )
    expect(
      await closeSavedPasswordSheet(device, 'Password', look, LONG_MS)
    ).equals(true)
    expect(taps).deep.equals([{ point: '352,510' }])
    // 300, 200, unread, 100, 0, 0, then one after the tap.
    expect(looks()).equals(7)
  })

  it('fails naming the field alone when the sheet never rests, tapping nothing, or never goes', async function () {
    const restless = phone(at => sheetAt(at % 2))
    const stays = phone(
      () => sheetAt(0),
      () => sheetAt(0)
    )
    for (const [{ device, look, taps }, tapped] of [
      [restless, 0],
      [stays, 1]
    ] as const) {
      const message = await failure(
        closeSavedPasswordSheet(device, 'Password', look, 150)
      )
      expect(message).equals(
        "Password never took focus: iOS's saved-password sheet did not close"
      )
      expect(message).not.contains(SAVED_ACCOUNT)
      expect(message).not.contains('example.test')
      expect(taps).has.length(tapped)
    }
  })

  it('looks once more after a look that took all the time', async function () {
    const { device, look, taps } = phone(
      at => sheetAt(at === 0 ? 100 : 0),
      at => (at === 0 ? sheetAt(0) : flatTree([PAGE]))
    )
    const slow = async (): Promise<FocusNode[]> => {
      await new Promise(resolve => setTimeout(resolve, 40))
      return await look()
    }
    expect(await closeSavedPasswordSheet(device, 'Password', slow, 20)).equals(
      true
    )
    expect(taps).deep.equals([{ point: '352,510' }])
  })

  it('taps nothing when the sheet goes away by itself', async function () {
    const { device, look, taps } = phone(at =>
      at === 0 ? sheetAt(0) : flatTree([PAGE])
    )
    expect(
      await closeSavedPasswordSheet(device, 'Password', look, LONG_MS)
    ).equals(false)
    expect(taps).deep.equals([])
  })

  it('without a sheet taps nothing, and looks no further than the tree it was given', async function () {
    const { device, look, taps, looks } = phone(() => flatTree([PAGE]))
    expect(
      await closeSavedPasswordSheet(
        device,
        'Password',
        look,
        LONG_MS,
        flatTree([PAGE])
      )
    ).equals(false)
    expect(looks()).equals(0)
    expect(
      await closeSavedPasswordSheet(device, 'Password', look, LONG_MS)
    ).equals(false)
    expect(looks()).equals(1)
    expect(taps).deep.equals([])
  })
})
