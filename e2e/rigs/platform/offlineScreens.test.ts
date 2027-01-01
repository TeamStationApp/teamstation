import { expect } from 'chai'
import { describe, it } from 'mocha'
import { PNG } from 'pngjs'

import { STATUS_BAR_VARIES } from './existingPlayerNative'
import {
  clearOfKeyboard,
  CLOCK_TEXTS,
  enterPlayerName,
  LINE_BAND,
  offlineGolden,
  offlineLineLit,
  OfflinePhone,
  PIN_SWIPES,
  pinRosterEnd
} from './offlineScreens'

/** A phone 393×852 whose one row sits at `ys[n]` after `n` swipes, over a footer. */
function phoneWith(
  ys: Array<number | null>,
  platform: 'ios' | 'android',
  footer: number
): {
  phone: OfflinePhone
  swipes: () => number
} {
  let swiped = 0
  const m = {
    hierarchy: async () => {
      const y = ys[Math.min(swiped, ys.length - 1)]
      return {
        bounds: { x: 0, y: 0, width: 393, height: 852 },
        children: [
          ...(y == null
            ? []
            : [
                {
                  text: 'Create Player',
                  bounds: { x: 20, y, width: 353, height: 78 }
                }
              ]),
          {
            text: 'Save Rosters',
            bounds: { x: 202, y: footer, width: 175, height: 36 }
          }
        ]
      }
    },
    swipe: async () => {
      swiped++
    }
  }
  const phone = new OfflinePhone({} as any, m, 'app', platform, {} as any)
  return { phone, swipes: () => swiped }
}

describe('the offline screens rig', function () {
  describe('revealAboveFooter', function () {
    // The rig's footer stands at 726, as on an iPhone 15 (393x852).
    it('swipes a row whose centre lies under the footer clear of it', async function () {
      // Its top is above 82% of the screen (698), its centre in the footer.
      const { phone, swipes } = phoneWith([690, 500], 'ios', 726)
      const row = await phone.revealAboveFooter('Create Player')
      expect(row?.bounds?.y).equals(500)
      expect(swipes()).equals(1)
    })

    it('leaves a row already in reach where it is', async function () {
      const { phone, swipes } = phoneWith([500], 'ios', 726)
      expect(await phone.revealAboveFooter('Create Player')).not.equals(
        undefined
      )
      expect(swipes()).equals(0)
    })

    it('swipes on Android for a row its tree lacks below the fold', async function () {
      const { phone, swipes } = phoneWith([null, null, 500], 'android', 726)
      expect(await phone.revealAboveFooter('Create Player')).not.equals(
        undefined
      )
      expect(swipes()).equals(2)
    })

    it('answers none for a row that never clears it', async function () {
      const { phone } = phoneWith([700], 'ios', 726)
      expect(await phone.revealAboveFooter('Create Player')).equals(undefined)
    })
  })

  describe('enterPlayerName', function () {
    it("types each name into its field through the sheet rig's input", async function () {
      const typed: Array<[string, string]> = []
      await enterPlayerName(
        {
          input: async (label: string, value: string) => {
            typed.push([label, value])
          }
        },
        { first: 'Jackie', last: 'Robinson' }
      )
      expect(typed).deep.equals([
        ['First Name', 'Jackie'],
        ['Last Name', 'Robinson']
      ])
    })
  })

  describe('clearOfKeyboard', function () {
    // As the tag editor reads on a 393×852 phone (#539): Save tag at
    // y 441–485 once the keyboard lifts the sheet, y 742–786 before.
    const keyboard = {
      type: 'Keyboard',
      bounds: { x: 0, y: 568, width: 393, height: 284 }
    }
    const save = (y: number): Record<string, unknown> => ({
      type: 'Button',
      text: 'Save tag',
      bounds: { x: 33, y, width: 327, height: 44 }
    })

    it('takes a button the keyboard has lifted above it', function () {
      const lifted = save(441)
      expect(clearOfKeyboard([keyboard, lifted], lifted, 852)).equals(true)
    })

    it('refuses a frame from before the keyboard lifted the sheet', function () {
      const stale = save(742)
      expect(clearOfKeyboard([keyboard, stale], stale, 852)).equals(false)
    })

    it('refuses a button the keyboard overlaps at all', function () {
      const overlapped = save(530)
      expect(clearOfKeyboard([keyboard, overlapped], overlapped, 852)).equals(
        false
      )
    })

    it('refuses a read with the keyboard still sliding in (#539)', function () {
      // The sheet not yet lifted, the keyboard's top still below Save tag.
      const sliding = {
        type: 'Keyboard',
        bounds: { x: 0, y: 800, width: 393, height: 284 }
      }
      const stale = save(742)
      expect(clearOfKeyboard([sliding, stale], stale, 852)).equals(false)
    })

    it('refuses a read that shows no keyboard', function () {
      const lifted = save(441)
      expect(clearOfKeyboard([lifted], lifted, 852)).equals(false)
    })
  })

  describe('waitAboveKeyboard', function () {
    /** A phone whose reads give, in turn, Save tag at `saves[n]` and the keyboard at `keyboards[n]`. */
    function reading(
      saves: number[],
      keyboards: number[]
    ): {
      phone: OfflinePhone
      reads: () => number
    } {
      let read = 0
      const m = {
        hierarchy: async () => {
          const n = Math.min(read++, saves.length - 1)
          return {
            bounds: { x: 0, y: 0, width: 393, height: 852 },
            children: [
              {
                type: 'Button',
                text: 'Save tag',
                bounds: { x: 33, y: saves[n], width: 327, height: 44 }
              },
              {
                type: 'Keyboard',
                bounds: { x: 0, y: keyboards[n], width: 393, height: 226 }
              }
            ]
          }
        }
      }
      const phone = new OfflinePhone({} as any, m, 'app', 'ios', {} as any)
      return { phone, reads: () => read }
    }

    it('waits for Save tag to stop moving above the keyboard (#539)', async function () {
      // The keyboard sliding in, then settled with the sheet not yet
      // lifted, then the sheet lifted and still.
      const { phone, reads } = reading(
        [742, 742, 441, 441],
        [852, 568, 568, 568]
      )
      const save = await phone.waitAboveKeyboard(/^Save tag$/, 10000, 0)
      expect(save?.bounds?.y).equals(441)
      expect(reads()).equals(4)
    })

    it('presses nothing while the keyboard is still sliding in', async function () {
      const { phone } = reading([742], [800])
      expect(await phone.waitAboveKeyboard(/^Save tag$/, 1000, 0)).equals(
        undefined
      )
    })
  })

  describe('tapTopButton', function () {
    it("presses the sheet's button, not the row of the same name behind it", async function () {
      const taps: Array<{ point: string }> = []
      const button = (y: number, height: number): Record<string, unknown> => ({
        type: 'Button',
        text: 'Create Player',
        bounds: { x: 17, y, width: 359, height }
      })
      const m = {
        // As Set Team Rosters' sheet reads on a 393×852 phone: the roster's
        // row first, the sheet over it after, and the sheet's title.
        hierarchy: async () => ({
          bounds: { x: 0, y: 0, width: 393, height: 852 },
          children: [
            button(572, 78),
            {
              type: 'StaticText',
              text: 'Create Player',
              bounds: { x: 17, y: 64, width: 281, height: 29 }
            },
            button(535, 48)
          ]
        }),
        tapOnPoint: async (point: { point: string }) => {
          taps.push(point)
        }
      }
      const phone = new OfflinePhone({} as any, m, 'app', 'ios', {} as any)
      await phone.tapTopButton(/^Create Player$/)
      expect(taps).deep.equals([{ point: '197,559' }])
    })
  })

  describe('offlineLineLit', function () {
    /** A screenshot of 200×1000, the line's fill where `lit` says. */
    const shot = (lit: (x: number, y: number) => boolean): Buffer => {
      const image = new PNG({ width: 200, height: 1000 })
      for (let y = 0; y < image.height; y++)
        for (let x = 0; x < image.width; x++)
          image.data.set(
            lit(x, y) ? [0xff, 0xd3, 0x4d, 255] : [16, 24, 20, 255],
            (y * image.width + x) * 4
          )
      return PNG.sync.write(image)
    }
    const inBand = (x: number, y: number): boolean =>
      y >= 1000 * LINE_BAND.top &&
      y < 1000 * LINE_BAND.bottom &&
      x >= 200 * LINE_BAND.left &&
      x < 200 * LINE_BAND.right

    it('reads the fill across the band, and only there', function () {
      expect(offlineLineLit(shot(inBand))).equals(1)
      expect(offlineLineLit(shot(() => false))).equals(0)
      expect(offlineLineLit(shot((x, y) => !inBand(x, y)))).equals(0)
    })
  })

  describe('offlineGolden', function () {
    const nonce = 'q7k2'
    const tree = (children: unknown[]): { m: any } => ({
      m: {
        hierarchy: async () => ({
          bounds: { x: 0, y: 0, width: 393, height: 852 },
          children
        })
      }
    })

    it('masks each varying node the screen draws, once, and allows for the status bar (G1)', async function () {
      const golden = await offlineGolden(
        tree([
          { text: `Offline Falcons ${nonce}` },
          { id: 'emblem' },
          { text: '7:05 PM' },
          { text: 'Save Rosters' }
        ]),
        nonce
      )
      expect(golden).deep.equals({
        mask: [
          { text: `.*${nonce}.*`, index: '0' },
          { text: CLOCK_TEXTS[0].source, index: '0' },
          { id: 'emblem', index: '0' }
        ],
        excludeIosStatusBar: true,
        maxDifferingPercent: 0.5,
        reason: STATUS_BAR_VARIES.reason
      })
    })

    it('masks what the caller says is never still, where it is drawn', async function () {
      const still = [{ text: 'Box score' }]
      const live = [...still, { id: 'game-hero-replay' }]
      const masks = async (children: unknown[]): Promise<unknown> =>
        (await offlineGolden(tree(children), nonce, ['game-hero-replay'])).mask
      expect(await masks(live)).deep.equals([
        { id: 'game-hero-replay', index: '0' }
      ])
      expect(await masks(still)).deep.equals([])
    })

    it('asks for no mask on a screen that draws nothing varying (G2)', async function () {
      const golden = await offlineGolden(
        tree([{ text: 'Ball' }, { text: 'Open scoring menu' }]),
        nonce
      )
      expect(golden).deep.equals({
        mask: [],
        excludeIosStatusBar: true,
        ...STATUS_BAR_VARIES
      })
    })

    it("keeps cached-screens' three clock patterns, unchanged (G3)", function () {
      expect(CLOCK_TEXTS.map(pattern => pattern.source)).deep.equals([
        '\\d{1,2}:\\d{2}.*',
        '.*\\b(Mon(day)?|Tue(s|sday)?|Wed(nesday)?|Thu(rs|rsday)?|Fri(day)?|Sat(urday)?|Sun(day)?)\\b.*',
        '.*\\b(Jan(uary)?|Feb(ruary)?|Mar(ch)?|Apr(il)?|May|June?|July?|Aug(ust)?|Sept?(ember)?|Oct(ober)?|Nov(ember)?|Dec(ember)?)\\b.*'
      ])
      expect(CLOCK_TEXTS.map(pattern => pattern.flags)).deep.equals([
        '',
        '',
        ''
      ])
    })
  })

  describe('pinRosterEnd', function () {
    const LIST = { x: 16, y: 180, width: 361, height: 540 }
    const fast = { settleMs: 0, stillMs: 0, loadMs: 0 }

    interface Swipe {
      startX: number
      startY: number
      endX: number
      endY: number
      duration: number
    }

    /**
     * A 393×852 phone whose Add Existing Player sits at `ys[n]` after `n`
     * swipes (null: not in the tree), in the Roster list unless `list` is
     * false (still loading).
     */
    function roster(
      ys: Array<number | null>,
      {
        list = true,
        platform = 'ios'
      }: { list?: boolean; platform?: 'ios' | 'android' } = {}
    ): { phone: OfflinePhone; swipes: Swipe[]; reads: () => number } {
      const swipes: Swipe[] = []
      let reads = 0
      const m = {
        hierarchy: async () => {
          reads++
          const y = ys[Math.min(swipes.length, ys.length - 1)]
          const end =
            y == null
              ? []
              : [
                  {
                    text: 'Add Existing Player',
                    bounds: { x: 16, y, width: 361, height: 78 }
                  }
                ]
          return {
            bounds: { x: 0, y: 0, width: 393, height: 852 },
            children: list
              ? [{ id: 'Edit roster players', bounds: LIST, children: end }]
              : []
          }
        },
        swipe: async (swipe: Swipe) => {
          swipes.push(swipe)
        }
      }
      const phone = new OfflinePhone({} as any, m, 'app', platform, {} as any)
      return { phone, swipes, reads: () => reads }
    }

    it('swipes while the last row moves and stops once two reads agree (G4)', async function () {
      const { phone, swipes } = roster([900, 760, 642, 642])
      await pinRosterEnd(phone, fast)
      expect(swipes.length).equals(3)
    })

    it('never swipes more than four times on a list that keeps moving (G5)', async function () {
      const { phone, swipes } = roster([900, 850, 800, 750, 700, 650, 600])
      await pinRosterEnd(phone, fast)
      expect(swipes.length).equals(PIN_SWIPES)
      expect(PIN_SWIPES).equals(4)
    })

    it('leaves a list that does not scroll after the one swipe that shows it (G6)', async function () {
      const { phone, swipes } = roster([512])
      await pinRosterEnd(phone, fast)
      expect(swipes.length).equals(1)
    })

    it("swipes slowly, inside the list's bounds (G7)", async function () {
      const { phone, swipes } = roster([900, 760, 642, 642])
      await pinRosterEnd(phone, fast)
      expect(swipes.length).greaterThan(0)
      for (const swipe of swipes) {
        expect(swipe.duration).equals(1000)
        for (const [x, y] of [
          [swipe.startX, swipe.startY],
          [swipe.endX, swipe.endY]
        ]) {
          expect(x).within(LIST.x, LIST.x + LIST.width)
          expect(y).within(LIST.y, LIST.y + LIST.height)
        }
        // Up: the content moves toward its end.
        expect(swipe.endY).lessThan(swipe.startY)
      }
    })

    it('reads a list still loading again, then gives up without throwing (G8)', async function () {
      const { phone, swipes, reads } = roster([642], { list: false })
      await pinRosterEnd(phone, { ...fast, loads: 3 })
      expect(swipes.length).equals(0)
      expect(reads()).equals(3)
    })

    it('waits out loading, then settles the list once it shows (G8)', async function () {
      let read = 0
      const swipes: Swipe[] = []
      const m = {
        hierarchy: async () => ({
          bounds: { x: 0, y: 0, width: 393, height: 852 },
          children:
            read++ < 2
              ? []
              : [
                  {
                    id: 'Edit roster players',
                    bounds: LIST,
                    children: [
                      {
                        text: 'Add Existing Player',
                        bounds: { x: 16, y: 600, width: 361, height: 78 }
                      }
                    ]
                  }
                ]
        }),
        swipe: async (swipe: Swipe) => {
          swipes.push(swipe)
        }
      }
      const phone = new OfflinePhone({} as any, m, 'app', 'ios', {} as any)
      await pinRosterEnd(phone, fast)
      expect(swipes.length).equals(1)
    })

    it('on Android swipes the last row up into the tree, then until two reads agree, within the four (G9)', async function () {
      const { phone, swipes } = roster([null, null, 700, 642, 642], {
        platform: 'android'
      })
      await pinRosterEnd(phone, fast)
      expect(swipes.length).equals(4)
    })

    it('on Android stops at four swipes for a row that never shows (G9)', async function () {
      const { phone, swipes } = roster([null], { platform: 'android' })
      await pinRosterEnd(phone, fast)
      expect(swipes.length).equals(PIN_SWIPES)
    })
  })
})
