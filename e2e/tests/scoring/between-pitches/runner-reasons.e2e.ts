import { writeFile } from 'node:fs/promises'

import { expect } from 'chai'

import {
  BASES,
  createPlayers,
  type GroundPoint
} from '../../../../src/app/field/fieldModel'
import {
  defineHarness,
  type HarnessContext,
  type HarnessScenario
} from '../../../core/spec'
import { recordScreen } from '../../../core/video'
import {
  dragFielderTo,
  dropOfferedRunner,
  emptySpots,
  expectRunHome,
  fielderPlace,
  hideOffBag,
  placeOffered,
  runnerAt,
  tapFielder,
  watchFielder
} from '../../../rigs/fieldPointer'
import { SAVED_PLAY, type Settlement } from '../../../rigs/scoring/gameWrites'
import {
  type FieldGame,
  finishDefense,
  literal,
  openFieldGame,
  overrideBases,
  undo,
  waitReady
} from '../../../rigs/scoring/port/scoring-port-home-runs-b'
import type { WebScorer } from '../../../rigs/scoring/webScorer'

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
 *
 * `fielders-go-home-after-caught-stealing`: the same runner caught stealing,
 * the catcher's throw taken by the second baseman on second base. Once the
 * out is recorded he runs back to his place, and every fielder is in his own:
 * after the out, after the next Ball, after its Undo, after the game is
 * opened again, and after the out's Undo.
 *
 * `fielder-goes-on-home-after-a-pause`: the same out, and the page is hidden
 * while the second baseman runs. He stops where he is, also once the page is
 * shown with the scoring menu open, and runs on home when the menu closes.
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

/**
 * What the plays moved once the page has sent `saved` saves: an at-bat still
 * going, so no score is stored yet, with one Ball and `outs`.
 */
function settlement(
  scorer: WebScorer,
  outs: number,
  saved: number
): Settlement {
  return {
    writes: [scorer.game.saves(saved)],
    changes: {
      ...SAVED_PLAY,
      'events.currentPlay': after => {
        expect(after.about.atBatIndex).equals(0)
        expect(after.count).include({ balls: 1, strikes: 0, outs })
      }
    }
  }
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
        await scorer.game.settle(settlement(scorer, outs, 3))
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
        await scorer.game.settle(settlement(scorer, 0, 4))
      }
    },
    game.m
  )
  await scorer.finished()
}

/**
 * A runner on first after one Ball is caught stealing: the catcher's throw is
 * taken by the second baseman on second base, and the out waits for Finish.
 */
async function throwToSecond(game: FieldGame): Promise<void> {
  const { scorer, page, field } = game
  await overrideBases(game, [['First base', 'Player 6']])
  await scorer.click('Ball')
  await waitReady(page)
  await dropOfferedRunner(field, 'Out', true)
  await scorer.click('Caught Stealing')
  await page.waitForSelector(
    '[aria-label^="Tap or drag a player to where the ball was fielded."]'
  )
  await tapFielder(field, 'C')
  await page.waitForSelector('[aria-label^="Tap or drag the next defender"]')
  await dragFielderTo(field, '2B', BASES[2])
}

async function fieldersGoHome(ctx: HarnessContext): Promise<void> {
  const game = await openFieldGame(ctx, undefined, false, {
    watchWrites: true
  })
  const { scorer, page, field, m } = game
  /** The screen shows `count`, and no fielder is away from his place. */
  const everyoneHome = async (count: string, after: string): Promise<void> => {
    await page.waitForSelector(`[aria-label*="${count}"]`)
    await waitReady(page)
    expect(await emptySpots(field), `places empty after ${after}`).deep.equals(
      []
    )
  }
  await throwToSecond(game)
  const out = '1 balls 0 strikes 1 outs · Pitches 1'
  await recordScreen(m, ctx.runDir, 'fielder-runs-home', async () => {
    const samples = await watchFielder(field, '2B')
    await finishDefense(game)
    await everyoneHome(out, 'the out')
    expectRunHome(await samples(), '2B', BASES[2])
    await scorer.click('Ball')
    await everyoneHome('2 balls 0 strikes 1 outs · Pitches 2', 'the pitch')
  })
  await writeFile(ctx.artifact('fielders-home.png'), await m.screenshot())
  await undo(game)
  await everyoneHome(out, "the pitch's Undo")
  // The override, the Ball, the out, the second Ball and its Undo.
  await scorer.game.settle(settlement(scorer, 1, 5))
  await scorer.go(scorer.game.score)
  await everyoneHome(out, 'the game is opened again')
  await undo(game)
  await everyoneHome('1 balls 0 strikes 0 outs · Pitches 1', "the out's Undo")
  // Fails with no runner near first.
  await runnerAt(field, 1)
  await scorer.game.settle(settlement(scorer, 0, 1))
  await scorer.finished()
}

async function goesOnAfterPause(ctx: HarnessContext): Promise<void> {
  const game = await openFieldGame(ctx, undefined, false, {
    watchWrites: true
  })
  const { scorer, page, field, m } = game
  await throwToSecond(game)
  const home = createPlayers().find(player => player.id === '2B')!.position
  const from = async (point: GroundPoint): Promise<number> => {
    const at = await fielderPlace(field, '2B')
    return Math.hypot(at.x - point.x, at.z - point.z)
  }
  /** He stands between the bag and his place, and stays there for a second. */
  const stopped = async (when: string): Promise<number> => {
    const left = await from(home)
    expect(left, `metres to his place ${when}`).greaterThan(1)
    expect(await from(BASES[2]), `metres off the bag ${when}`).greaterThan(1)
    await new Promise(resolve => setTimeout(resolve, 1000))
    expect(await from(home), `metres to his place ${when}, later`).closeTo(
      left,
      0.01
    )
    return left
  }
  await recordScreen(m, ctx.runDir, 'fielder-goes-on', async () => {
    const tab = await hideOffBag(field, '2B', BASES[2])
    await finishDefense(game)
    await tab.hidden()
    const left = await stopped('with the page hidden')
    await scorer.click('Open scoring menu')
    await page.waitForSelector('[aria-label="Overrides"]')
    await tab.show()
    expect(await stopped('with the menu open')).closeTo(left, 0.5)
    await writeFile(
      ctx.artifact('stopped-under-menu.png'),
      await m.screenshot()
    )
    await scorer.key('Escape')
    await page.waitForSelector('[aria-label="Overrides"]', { hidden: true })
    expect(await emptySpots(field), 'places empty').deep.equals([])
  })
  await writeFile(ctx.artifact('went-on-home.png'), await m.screenshot())
  // The override, the Ball and the out.
  await scorer.game.settle(settlement(scorer, 1, 3))
  await scorer.finished()
}

const scenarios: Record<string, HarnessScenario> = {
  'fielders-go-home-after-caught-stealing': fieldersGoHome,
  'fielder-goes-on-home-after-a-pause': goesOnAfterPause
}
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
