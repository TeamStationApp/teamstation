import { expect } from 'chai'

import { eventually } from '../../../core/readback'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  dismissRules,
  END_HALF,
  STRIKEOUT,
  strikeOutTheSide
} from './gameControl'
import {
  board,
  frameName,
  openSoftballField,
  type SoftballField,
  type SoftballWorld,
  softballWorld,
  WALK
} from './softballField'

/**
 * How long a softball game lasts, scored by the `softball-game` world's
 * scorekeeper: on `cVsC` (iPride C, 20 ahead after three innings) the
 * third inning's last out brings the run-ahead question, which Play On
 * answers, Undo asks again and End Game ends; on `ownRules`, given an
 * extra-inning runner from the eighth, both halves of the eighth start with
 * the batter before the leadoff man on second, each with its notice, and
 * the run he scores is on the box score's Team line. Every change is read
 * back from the server.
 */

const QUESTION =
  'Visitors C lead by 20. The run-ahead rule ends the game at a lead of 20 after 3 innings.'
const RUNNER = /^Extra-inning runner — .+ on second\.$/

/** Step 1: the run-ahead question, and the End Game sheet's regulation text. */
async function runAhead(
  ctx: HarnessContext,
  sw: SoftballWorld,
  f: SoftballField
): Promise<void> {
  await dismissRules(f)
  await strikeOutTheSide(sw, f, 'cVsC')
  await f.shown(QUESTION)
  await ctx.checkpoint('run-ahead-prompt', {
    expect: [
      { text: '^Run-ahead rule$' },
      { text: '^Visitors C lead by 20\\..*' },
      { text: '^End Game$' },
      { text: '^Play On$' }
    ],
    readBack: async () => {
      expect(await board(sw, 'cVsC')).deep.include({
        inning: 4,
        half: 'Top',
        runs: { away: 20, home: 0 }
      })
    }
  })
  await f.frame(frameName(ctx, 'run-ahead-prompt-after.png'))

  await f.tap('Play On')
  await f.gone(QUESTION)
  await eventually(async () => {
    const { meta } = await sw.state('cVsC')
    expect(meta.runAheadDismissed, 'played on').deep.equals({
      inning: 4,
      top: true
    })
  }, 20000)
  await f.tap('Open scoring menu')
  await f.tap('End Game')
  await f.shown('Not yet a regulation game.')
  await ctx.checkpoint('end-game-regulation', {
    expect: [
      { text: '^Not yet a regulation game\\.$' },
      { text: '^Confirm End Game$' }
    ]
  })
  await f.frame(frameName(ctx, 'end-game-after.png'))
  await f.tap('Cancel')
  await f.gone('Not yet a regulation game.')
  if (await f.showing('Close scoring menu')) await f.tap('Close scoring menu')

  await f.tapMatching(/^Undo /)
  await f.shown(QUESTION)
  await f.tap('End Game')
  await f.gone(QUESTION)
  await eventually(async () => {
    expect((await sw.state('cVsC')).final, 'the game is over').equals(true)
  }, 20000)
}

/** The half that has just begun: its runner's notice, and he is on second. */
async function runnerPlaced(
  ctx: HarnessContext,
  sw: SoftballWorld,
  f: SoftballField,
  half: 'Top' | 'Bottom'
): Promise<void> {
  await f.shown(RUNNER)
  const name = `auto-runner-${half.toLowerCase()}`
  await ctx.checkpoint(name, {
    expect: [
      { text: '^Extra-inning runner — .+ on second\\.$' },
      { id: 'scoring-rule-notice-done' }
    ],
    readBack: async () => {
      const state = await sw.state('ownRules')
      const { battingOrder, battingIndex } =
        state.liveData.boxscore.teams[half === 'Top' ? 'away' : 'home']
      const before =
        battingOrder[
          (battingIndex + battingOrder.length - 1) % battingOrder.length
        ]
      expect(await board(sw, 'ownRules')).deep.include({ inning: 8, half })
      expect(
        state.liveData.linescore.offense.second?.id,
        'the batter before the leadoff man'
      ).equals(before)
    }
  })
}

/** Step 2: the runner of each half of the eighth, and his run. */
async function extraRunner(
  ctx: HarnessContext,
  sw: SoftballWorld,
  f: SoftballField
): Promise<void> {
  const set = await sw.call(
    'leagueAdmin',
    'PUT',
    `/games/${sw.ids.ownRules}/rules`,
    {
      gameRules: {
        preset: 'ipride.C',
        overrides: { extraInningRunner: { fromInning: 8 } }
      }
    }
  )
  expect(set.status, JSON.stringify(set.body)).equals(200)
  // Seven innings with no run, but for the last out of the seventh.
  await sw.seed('ownRules', [
    ...Array.from({ length: 13 }, () => END_HALF),
    ...STRIKEOUT,
    ...STRIKEOUT
  ])
  await f.openGame('ownRules')
  await dismissRules(f)
  await strikeOutTheSide(sw, f, 'ownRules')
  await runnerPlaced(ctx, sw, f, 'Top')
  await f.frame(frameName(ctx, 'auto-runner-notice-after.png'))
  await f.app.m.tapOn({ id: 'scoring-rule-notice-done' })
  await f.gone(RUNNER)

  // He scores, and the side is two out, as another device would score it.
  await f.openGame('cVsC')
  await sw.seed('ownRules', state => [
    {
      type: 'runnerMovement',
      runner: state.liveData.linescore.offense.second!.id,
      to: 'home'
    },
    ...STRIKEOUT,
    ...STRIKEOUT
  ])
  await f.openGame('ownRules')
  if (await f.showing('All rules')) await dismissRules(f)
  await strikeOutTheSide(sw, f, 'ownRules')
  await runnerPlaced(ctx, sw, f, 'Bottom')

  await f.app.open(`games/${sw.ids.ownRules}?tab=boxScore`)
  // The pitching table is below the fold, where a phone lists nothing.
  await f.shown(/^Batting — Hosts C/, 45000)
  for (const text of ['^Pitching — Hosts C.*', '^Team$'])
    await f.app.m.scrollUntilVisible({
      element: { text },
      direction: 'DOWN',
      centerElement: true
    })
  await ctx.checkpoint('team-line', {
    expect: [{ text: '^Team$' }],
    readBack: async () => {
      await eventually(async () => {
        const box = await sw.call(
          'scorekeeper',
          'GET',
          `/games/${sw.ids.ownRules}/box-score`
        )
        expect(box.status).equals(200)
        expect(box.body.teamLines, "the runner's run").to.have.length(1)
        expect(box.body.teamLines[0]).deep.include({ r: 1, er: 0 })
      }, 30000)
    }
  })
  await f.frame(frameName(ctx, 'team-line-after.png'))
}

async function runAheadAndRunner(ctx: HarnessContext): Promise<void> {
  const sw = await softballWorld(ctx)
  // 23 walks force 20 runs in; then three innings, but for their last out.
  await sw.seed('cVsC', [
    ...Array.from({ length: 23 }, () => WALK).flat(),
    ...Array.from({ length: 5 }, () => END_HALF),
    ...STRIKEOUT,
    ...STRIKEOUT
  ])
  const f = await openSoftballField(sw, 'scorekeeper', 'cVsC')
  await runAhead(ctx, sw, f)
  await extraRunner(ctx, sw, f)
}

export default defineHarness({
  id: 'scoring/softball-rules/game-control',
  title:
    'The run-ahead question and the regulation text, and the extra-inning runner in both halves with his run on the Team line',
  kind: 'e2e',
  covers: [
    'src/app/scoring/RunAheadSheet.tsx',
    'src/app/scoring/EndGameConfirmation.tsx',
    'src/app/scoring/ScoringScreen.tsx',
    'src/app/scoring/scoringNotice.ts',
    'src/app/scoring/ScoringNoticeBar.tsx',
    'src/app/screens/BoxScore.tsx',
    'src/common/scoring/gameLength.ts',
    'src/common/scoring/apply.ts',
    'src/server/dev/fixtures/softballGame.ts'
  ],
  stack: 'isolated',
  fixtures: ['softball-game'],
  exclusive: false,
  surfaces: {
    // The scoring screen draws in 3D: a GPU on every role, so the Mac's
    // Chrome and physical phones.
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['gpu'] }
    },
    'ios-app': {
      devices: [
        { role: 'phone', needs: ['ios-phone', 'gpu'], simulator: 'never' }
      ]
    },
    'android-app': {
      devices: [
        { role: 'phone', needs: ['android-phone', 'gpu'], simulator: 'never' }
      ]
    }
  },
  services: [],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 15,
  guards: [],
  faults: ['api-500', 'hidden-element', 'not-saved'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'run-ahead-and-runner': runAheadAndRunner
  }
})
