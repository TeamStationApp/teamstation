import { expect } from 'chai'

import { eventually } from '../../../core/readback'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { END_HALF, pitchByHand, STRIKEOUT } from './gameControl'
import {
  board,
  frameName,
  moves,
  noticeOf,
  openGameReduced,
  openSoftballField,
  softballWorld
} from './softballField'

/**
 * A lineup one short under iPride C, where a full one is ten and a missing
 * batter is an automatic out: the visitors bat nine, the scorekeeper accepts
 * them, and the ninth's strikeout brings the empty spot up. Its out is
 * recorded with a notice that leaves by itself; Undo takes both back. Every
 * change is read back from the server.
 */

const SHORT = 'Only nine players in lineup. The empty spot is an automatic out.'
const NOTICE = noticeOf('Empty spot — automatic out. 2 outs.')
/** The notice's strip and words, judged apart from the field a pitch moves. */
const OF_NOTICE = /^scoringRuleNotice$|^Empty spot/
/** The empty spot of a stored batting order. */
const EMPTY = -1

async function automaticOut(ctx: HarnessContext): Promise<void> {
  const sw = await softballWorld(ctx)
  const nine = (
    await sw.state('cVsC')
  ).liveData.boxscore.teams.away.battingOrder.slice(0, 9)
  expect(nine, 'nine batters').to.have.length(9)
  await sw.seed('cVsC', [
    { type: 'lineup', kind: 'battingOrder', side: 'away', order: nine }
  ])

  // Step 1: nine accepted for ten.
  const f = await openSoftballField(sw, 'scorekeeper', 'cVsC')
  await f.shown(SHORT, 45000)
  await ctx.checkpoint('short-lineup-prompt', {
    expect: [
      { text: '^Only nine players in lineup\\. The empty spot is an.*' },
      { text: '^Accept Lineup$' }
    ]
  })
  await f.frame(frameName(ctx, 'short-lineup-prompt-after.png'))
  await moves(
    f,
    'short-lineup-accepted',
    async () => {
      await f.tap('Accept Lineup')
      await f.gone(SHORT)
    },
    { renamed: ['Undo Last play', 'Undo Set team roster'] }
  )
  await eventually(async () => {
    expect(
      (await sw.state('cVsC')).liveData.boxscore.teams.away.battingOrder,
      'the tenth spot is empty'
    ).deep.equals([...nine, EMPTY])
  }, 20000)

  // Eight have struck out and nobody is on, as another device would score it.
  await f.openGame('cVsA')
  await sw.seed('cVsC', [
    ...STRIKEOUT,
    ...STRIKEOUT,
    ...STRIKEOUT,
    END_HALF,
    ...STRIKEOUT,
    ...STRIKEOUT,
    ...STRIKEOUT,
    END_HALF,
    ...STRIKEOUT,
    ...STRIKEOUT,
    END_HALF,
    END_HALF
  ])
  await f.openGame('cVsC')

  const placed = await f.bounds('Ball')
  // Step 2: the ninth strikes out, and the empty spot is the second out.
  await pitchByHand(
    f,
    'Called Strike',
    async () => (await board(sw, 'cVsC')).strikes === 2
  )
  await pitchByHand(
    f,
    'Called Strike',
    async () => (await board(sw, 'cVsC')).outs === 2
  )
  // It stands five seconds: its picture is taken before anything else.
  await f.shown(NOTICE)
  await f.m.takeScreenshot({
    path: ctx.artifact(frameName(ctx, 'automatic-out-notice-after.png'))
  })
  expect(await f.bounds('Ball'), 'the pitch buttons stay').deep.equals(placed)
  await moves(
    f,
    'notice-leaves',
    async () => {
      await f.gone(NOTICE)
    },
    { of: OF_NOTICE }
  )
  await ctx.checkpoint('automatic-out', {
    expect: [{ text: '^Empty spot — automatic out.*', absent: true }],
    readBack: async () => {
      const state = await sw.state('cVsC')
      expect(state.liveData.plays.allPlays.at(-1)?.result.eventType).equals(
        'ts_automatic_out'
      )
      expect(state.liveData.linescore.outs).equals(2)
      expect(
        state.liveData.linescore.offense.batter?.id,
        'the leadoff man is up'
      ).equals(nine[0])
    }
  })

  // Step 3: Undo takes the out back with the strikeout.
  await f.tapMatching(/^Undo /)
  await eventually(async () => {
    expect(await board(sw, 'cVsC')).deep.include({ outs: 0, strikes: 2 })
  }, 20000)

  // Made again, it is said again, and Undo takes a notice on show with it.
  await pitchByHand(
    f,
    'Called Strike',
    async () => (await board(sw, 'cVsC')).outs === 2
  )
  await f.shown(NOTICE)
  await f.tapMatching(/^Undo /)
  await eventually(async () => {
    expect(await board(sw, 'cVsC')).deep.include({ outs: 0, strikes: 2 })
  }, 20000)
  expect(await f.showing(NOTICE), 'the notice went with its out').equals(false)

  // Its coming, drawn frame by frame: in a browser, with less motion too.
  if (!f.web) return
  for (const reducedMotion of [false, true]) {
    if (reducedMotion) await openGameReduced(f, 'cVsC')
    await moves(
      f,
      reducedMotion ? 'reduced-notice-comes' : 'notice-comes',
      async () => {
        await pitchByHand(
          f,
          'Called Strike',
          async () => (await board(sw, 'cVsC')).outs === 2
        )
      },
      { reducedMotion, of: OF_NOTICE }
    )
    await f.tapMatching(/^Undo /)
    await eventually(async () => {
      expect(await board(sw, 'cVsC')).deep.include({ outs: 0, strikes: 2 })
    }, 20000)
  }
}

export default defineHarness({
  id: 'scoring/softball-rules/short-lineup',
  title:
    'Nine batters accepted for ten, and the empty spot’s automatic out with a notice that leaves by itself',
  kind: 'e2e',
  covers: [
    'src/app/scoring/currentSetup.ts',
    'src/app/scoring/InstructionToast.tsx',
    'src/app/scoring/ScoringScreen.tsx',
    'src/app/scoring/scoringNotice.ts',
    'src/app/scoring/ScoringNoticeBar.tsx',
    'src/common/scoring/lineup.ts',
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
  minutes: 12,
  guards: [],
  faults: ['api-500', 'hidden-element', 'not-saved'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'automatic-out': automaticOut
  }
})
