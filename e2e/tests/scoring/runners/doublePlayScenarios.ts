import { expect } from 'chai'

import type { ScoringAction } from '../../../../src/common/scoring/actions'
import type { GameState } from '../../../../src/common/scoring/state'
import { screenshotText } from '../../../core/video'
import type { ScoringField } from './runnerField'

export const GROUND = ['6-4-3', '4-6-3', '5-4-3', '3-6-3', '1-6-3', '1-4-3']

const ROWS = /^(6-4-3|4-6-3|5-4-3|3-6-3|1-6-3|1-4-3|Caught out)$/

const CALLED: ScoringAction = { type: 'pitch', call: 'C' }

export const STRIKEOUT: ScoringAction[] = [CALLED, CALLED, CALLED]

/** The steal of 2nd by the runner on 1st, through the API: the seed. */
export function stealSecond(game: GameState): ScoringAction[] {
  return [
    {
      type: 'runnerMovement',
      runner: game.liveData.linescore.offense.first!.id,
      to: '2B',
      reason: 'Steal'
    }
  ]
}

/** Whether Caught out reads "Did not tag" under its label. */
export async function subtextShown(
  field: ScoringField,
  capture: string
): Promise<boolean> {
  if (!field.web) {
    if (await field.showing(/Did not tag/)) return true
    const [{ lines }] = screenshotText([capture])
    return /Did not tag/i.test(lines.join(' '))
  }
  return (await field.app.web!.page.evaluate(
    `(() => { const n = document.querySelector('[aria-label="Caught out"]'); return n != null && n.textContent.includes('Did not tag') })()`
  )) as boolean
}

/** Opens More and, when it is there, its Double Play submenu. */
export async function openDoublePlays(field: ScoringField): Promise<boolean> {
  await field.tap('More')
  await field.shown('Hit by Pitch')

  if (!(await field.showing('Double Play'))) return false
  await field.tap('Double Play')
  await field.shown('Caught out')

  return true
}

export async function dismissMore(field: ScoringField): Promise<void> {
  await field.tap('Dismiss More')
  await field.shown('Ball')
}

/** The Double Play submenu's rows on screen, in screen order. */
export async function rowsShown(field: ScoringField): Promise<string[]> {
  const rows = await field.labels(ROWS)
  expect(rows, 'Double Play submenu for occupied bases').to.include(
    'Caught out'
  )
  return rows
}
