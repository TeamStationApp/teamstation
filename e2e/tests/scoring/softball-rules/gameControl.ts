import { expect } from 'chai'

import { eventually } from '../../../core/readback'
import type { SoftballField } from './softballField'

/**
 * What the specs of a softball game's short lineups share: strikeouts and a
 * half's end sent through the API, and a pitch made by hand on the screen.
 */

/** A strikeout under iPride: the count starts at one strike, so two more. */
export const STRIKEOUT: Array<{ type: 'pitch'; call: 'C' }> = [
  { type: 'pitch', call: 'C' },
  { type: 'pitch', call: 'C' }
]

export const END_HALF = { type: 'gameFlow', kind: 'endHalf' } as const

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

/** Clears the rules card a game opens with. */
export async function dismissRules(f: SoftballField): Promise<void> {
  await f.shown('All rules', 45000)
  await f.tap('Dismiss')
  await f.gone('All rules')
}
