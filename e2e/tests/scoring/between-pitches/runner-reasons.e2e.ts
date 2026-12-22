import { expect } from 'chai'

import {
  defineHarness,
  type HarnessContext,
  type HarnessScenario
} from '../../../core/spec'
import { dropOfferedRunner, placeOffered } from '../../../rigs/fieldPointer'
import { SAVED_PLAY, type Settlement } from '../../../rigs/scoring/gameWrites'
import {
  finishDefense,
  literal,
  openFieldGame,
  overrideBases,
  undo,
  waitReady
} from '../../../rigs/scoring/port/scoring-port-home-runs-b'

/**
 * A runner on first between pitches, after one Ball: dragged on to second
 * or held on first, dropped on Safe or Out, and the move credited to each
 * reason the screen offers for it. A reason that names a pitch takes the
 * Ball just thrown; an error asks who made it; an out asks who fielded the
 * ball and who took the throw, and ends the play once no runner is left.
 * The count keeps its one Ball and one pitch, the out is counted, Jordan K.
 * stays at bat with no play left to edit, and Undo takes the move back to
 * the Ball. The scoring screen sends one save for each press that scores,
 * and nothing else.
 */

type Decision = 'Safe' | 'Out'

const CASES: Array<[Decision, boolean, string[]]> = [
  [
    'Safe',
    true,
    [
      'Steal',
      'Wild Pitch',
      'Passed Ball',
      'Throwing Error',
      'Fielding Error',
      'Defensive Indifference',
      'Other'
    ]
  ],
  [
    'Out',
    true,
    ['Caught Stealing', 'Offensive Interference', 'Out on Appeal', 'Other']
  ],
  [
    'Out',
    false,
    ['Picked Off', 'Offensive Interference', 'Out on Appeal', 'Other']
  ]
]

function name(decision: Decision, advance: boolean, reason: string): string {
  return `${advance ? 'advanced' : 'stationary'} ${decision} ${reason}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
}

async function recordsBetweenPitches(
  ctx: HarnessContext,
  decision: Decision,
  advance: boolean,
  reason: string
): Promise<void> {
  const game = await openFieldGame(ctx, undefined, false, {
    watchWrites: true
  })
  const { scorer, page, field } = game
  await overrideBases(game, [['First base', 'Player 6']])
  await scorer.click('Ball')
  await waitReady(page)
  await dropOfferedRunner(field, decision, advance)
  await scorer.click(reason)
  if (reason === 'Wild Pitch')
    await scorer.click('Use previous pitch as wild pitch')
  else if (reason === 'Passed Ball') await scorer.click('YES')
  else if (reason === 'Throwing Error' || reason === 'Fielding Error')
    await placeOffered(field)
  if (decision === 'Out') {
    await page.waitForSelector(
      '[aria-label^="Tap or drag a player to where the ball was fielded."]'
    )
    await placeOffered(field)
    await page.waitForSelector('[aria-label^="Tap or drag the next defender"]')
    await placeOffered(field, 1)
    // The out with no runner left ends the play by itself.
    await finishDefense(game)
  }
  await waitReady(page)
  /** What the plays moved: an at-bat still going, so no score is stored yet. */
  const settlement = (out: number, saved: number): Settlement => ({
    writes: [scorer.game.saves(saved)],
    changes: {
      ...SAVED_PLAY,
      'events.currentPlay': after => {
        expect(after.about.atBatIndex).equals(0)
        expect(after.count).include({ balls: 1, strikes: 0, outs: out })
      }
    }
  })
  const outs = decision === 'Out' ? 1 : 0
  const count = `1 balls 0 strikes ${outs} outs · Pitches 1`
  await page.waitForSelector(`[aria-label*="${count}"]`)
  await page.waitForSelector('[aria-label*="Batter Jordan K"]')
  await ctx.checkpoint(
    'recorded',
    {
      expect: [
        { text: literal(count) },
        { text: 'Batter Jordan K' },
        { text: '^Time to edit play$', absent: true }
      ],
      readBack: async () => {
        expect(
          await page.$('[aria-label="Time to edit play"]'),
          'no play left to edit'
        ).equals(null)
        // The override, the Ball and the move.
        await scorer.game.settle(settlement(outs, 3))
      }
    },
    game.m
  )
  await undo(game)
  await page.waitForSelector('[aria-label="Undo Ball"]')
  const ball = '1 balls 0 strikes 0 outs · Pitches 1'
  await page.waitForSelector(`[aria-label*="${ball}"]`)
  await ctx.checkpoint(
    'undone',
    {
      expect: [{ text: '^Undo Ball$' }, { text: literal(ball) }],
      readBack: async () => {
        // Those and the Undo.
        await scorer.game.settle(settlement(0, 4))
      }
    },
    game.m
  )
  await scorer.finished()
}

const scenarios: Record<string, HarnessScenario> = {}
for (const [decision, advance, reasons] of CASES)
  for (const reason of reasons)
    scenarios[name(decision, advance, reason)] = async ctx => {
      await recordsBetweenPitches(ctx, decision, advance, reason)
    }

export default defineHarness({
  id: 'scoring/between-pitches/runner-reasons',
  title: 'A runner moved between pitches, credited to each reason',
  kind: 'e2e',
  covers: ['src/app/scoring/**', 'src/app/field/**'],
  stack: 'isolated',
  fixtures: ['scoring-field'],
  exclusive: false,
  surfaces: {
    // The field draws in 3D: a GPU, so the Mac's Chrome.
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['gpu'] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 5,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios
})
