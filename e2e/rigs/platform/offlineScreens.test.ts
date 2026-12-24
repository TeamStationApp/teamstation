import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  clearOfKeyboard,
  enterPlayerName,
  OFFLINE_MASK,
  offlineGolden,
  offlineMasks,
  OfflinePhone
} from './offlineScreens'

/** A phone 393×852 whose one row sits at `ys[n]` after `n` swipes. */
function phoneWith(
  ys: Array<number | null>,
  platform: 'ios' | 'android' = 'ios'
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
        children:
          y == null
            ? []
            : [
                {
                  text: 'Create Player',
                  bounds: { x: 20, y, width: 353, height: 44 }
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
  describe('reveal', function () {
    it('swipes a row below the screen up into reach', async function () {
      const { phone, swipes } = phoneWith([900, 500])
      await phone.reveal(/^Create Player$/)
      expect(swipes()).equals(1)
    })

    it('leaves a row already in reach where it is', async function () {
      const { phone, swipes } = phoneWith([500])
      await phone.reveal(/^Create Player$/)
      expect(swipes()).equals(0)
    })

    it('does not swipe for a row the screen does not hold', async function () {
      const { phone, swipes } = phoneWith([null])
      await phone.reveal(/^Create Player$/)
      expect(swipes()).equals(0)
    })

    it('swipes on Android for a row its tree lacks below the fold', async function () {
      const { phone, swipes } = phoneWith([null, null, 500], 'android')
      await phone.reveal(/^Create Player$/)
      expect(swipes()).equals(2)
    })

    it('stops swiping on Android after five tries for a row never shown', async function () {
      const { phone, swipes } = phoneWith([null], 'android')
      await phone.reveal(/^Create Player$/)
      expect(swipes()).equals(5)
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

  describe('offline goldens', function () {
    const CLOCK = String(OFFLINE_MASK[0].text)
    const DAY = String(OFFLINE_MASK[1].text)
    const MONTH = String(OFFLINE_MASK[2].text)
    const at = (
      y: number
    ): { x: number; y: number; width: number; height: number } => ({
      x: 16,
      y,
      width: 200,
      height: 20
    })

    it('masks each varying text where it is drawn, and asks for none that is not', function () {
      // An iPhone's tree: no status bar, the game's day on screen twice and
      // its month only below the screen, in the scroll view.
      const root = {
        bounds: { x: 0, y: 0, width: 393, height: 852 },
        children: [
          { text: 'Sat 6:30 PM vs Herons', bounds: at(200) },
          { accessibilityText: 'Sat, Dec 12', bounds: at(400) },
          { text: 'Dec 19 at Owls', bounds: at(1200) },
          { text: 'Ball', bounds: at(600) }
        ]
      }
      expect(offlineMasks(root)).deep.equals([
        { text: DAY, index: '0' },
        { text: DAY, index: '1' },
        { text: MONTH, index: '0' }
      ])
    })

    it('masks the clock where the tree has a status bar, and every node of a root that has no bounds', function () {
      expect(
        offlineMasks({
          children: [{ text: '9:41' }, { text: 'Thu' }]
        })
      ).deep.equals([
        { text: CLOCK, index: '0' },
        { text: DAY, index: '0' }
      ])
      expect(
        offlineMasks({
          bounds: { x: 0, y: 0, width: 393, height: 852 },
          children: [
            { text: '9:41' },
            { text: '9:42', bounds: { x: 0, y: 0, width: 0, height: 0 } }
          ]
        })
      ).deep.equals([])
    })

    it("reads the device's screen, and lets the status bar's clock differ", async function () {
      const golden = await offlineGolden({
        hierarchy: async () => ({
          bounds: { x: 0, y: 0, width: 393, height: 852 },
          children: [{ text: '10:05', bounds: at(10) }]
        })
      })
      expect(golden.mask).deep.equals([{ text: CLOCK, index: '0' }])
      expect(golden.maxDifferingPercent).equals(0.5)
      expect(golden.reason).contains('status bar')
    })
  })
})
