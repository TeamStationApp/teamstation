import { expect } from 'chai'
import { describe, it } from 'mocha'

import { enterPlayerName, OfflinePhone } from './offlineScreens'

/** A phone 393×852 whose one row sits at `ys[n]` after `n` swipes. */
function phoneWith(ys: Array<number | null>): {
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
  const phone = new OfflinePhone({} as any, m, 'app', 'ios', {} as any)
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

  describe('tapTopButton', function () {
    it("presses the sheet's button, not the row of the same name behind it", async function () {
      const taps: Array<{ x: number; y: number }> = []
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
        tapOnPoint: async (point: { x: number; y: number }) => {
          taps.push(point)
        }
      }
      const phone = new OfflinePhone({} as any, m, 'app', 'ios', {} as any)
      await phone.tapTopButton(/^Create Player$/)
      expect(taps).deep.equals([{ x: 197, y: 559 }])
    })
  })
})
