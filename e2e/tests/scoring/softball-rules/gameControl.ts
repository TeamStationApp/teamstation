import { expect } from 'chai'

import { eventually } from '../../../core/readback'
import {
  board,
  type GameKey,
  type SoftballField,
  type SoftballWorld
} from './softballField'

/**
 * What the specs of a softball game's length and its short lineups share: a
 * half brought to its last out through the API, and that out made by hand on
 * the screen.
 */

/** A strikeout under iPride: the count starts at one strike, so two more. */
export const STRIKEOUT: Array<{ type: 'pitch'; call: 'C' }> = [
  { type: 'pitch', call: 'C' },
  { type: 'pitch', call: 'C' }
]

export const END_HALF = { type: 'gameFlow', kind: 'endHalf' } as const

const FINISH = 'Finish at-bat'

/**
 * Taps `label` once and waits until `changed` says the server has it. The
 * pitch buttons stand disabled for a moment after a pitch: a tap refused as
 * not actionable pressed nothing, so it is made again.
 */
export async function pitchByHand(
  f: SoftballField,
  label: string,
  changed: () => Promise<boolean>
): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await f.tap(label)
      break
    } catch (error) {
      if (attempt >= 5) throw error
      await new Promise(resolve => setTimeout(resolve, 1000))
    }
  }
  await eventually(async () => {
    expect(await changed(), `${label} stored`).equals(true)
  }, 20000)
}

/**
 * Finishes the play another device left on the screen, when it is there. A
 * game opened just after another device scored shows that device's last play
 * with Finish at-bat, and its pitch buttons stay off until it is tapped.
 */
async function finishFollowedPlay(f: SoftballField): Promise<boolean> {
  if (!(await f.showing(FINISH))) return false
  await f.tap(FINISH)
  await f.gone(FINISH)
  return true
}

/** Strikes the batter out on the screen, for the half's last out. */
export async function strikeOutTheSide(
  sw: SoftballWorld,
  f: SoftballField,
  game: GameKey
): Promise<void> {
  const before = await board(sw, game)
  expect(before.outs, 'one out to go').equals(2)
  // A strikeout stays the open at-bat, at three strikes, until the next pitch:
  // the next batter's first, on top of the one he starts with, is his second.
  const strike = async (): Promise<void> => {
    await pitchByHand(
      f,
      'Called Strike',
      async () => (await board(sw, game)).strikes === 2
    )
  }
  await finishFollowedPlay(f)
  try {
    await strike()
  } catch (error) {
    // The other device's play can come up after the look for it: the tap then
    // met a button that was off, and is made again once the play is finished.
    if (!(await finishFollowedPlay(f))) throw error
    await strike()
  }
  await pitchByHand(
    f,
    'Called Strike',
    async () => (await board(sw, game)).half !== before.half
  )
}

/** Clears the rules card a game opens with. */
export async function dismissRules(f: SoftballField): Promise<void> {
  await f.shown('All rules', 45000)
  await f.tap('Dismiss')
  await f.gone('All rules')
}
