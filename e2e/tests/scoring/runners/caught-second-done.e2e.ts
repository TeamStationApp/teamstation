import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { eventually } from '../../../core/readback'
import { BlockedError } from '../../../core/result'
import type { HarnessContext } from '../../../core/spec'
import { defineHarness } from '../../../core/spec'
import { stackSql } from '../../../rigs/coach/coachApp'
import {
  chooseDoublePlay,
  doubledOff,
  dragTrajectory,
  lastStored,
  NEXT_DEFENDER,
  outsShown,
  placeCatch,
  storedPlays,
  STRIKEOUT,
  tapFielder,
  waitForOuts
} from './doublePlayScenarios'
import { disabled, openScoringField, WALK } from './runnerField'
import { stealing } from './runnerObservations'
async function caughtSecondDone(ctx: HarnessContext): Promise<void> {
  // A walk and a steal: a runner on 2nd, nobody out.
  const field = await openScoringField(ctx, WALK)
  await field.seed(stealing(1))
  await field.reopen()
  await waitForOuts(field, 0)
  const before = (await storedPlays(field)).plays.length
  await chooseDoublePlay(field, 'Caught out')
  await placeCatch(field, 'LF', 20)
  await dragTrajectory(field, 30)
  await field.shown(NEXT_DEFENDER, 60000)

  // The prompt appears while the catch is still animating. Capture it
  // once the scorer can actually choose Done or the next defender.
  await eventually(async () => {
    expect(await disabled(field, 'Finish defensive play')).equals(false)
  })
  await field.m.takeScreenshot({ path: ctx.artifact('caught-out-second.png') })
  await ctx.checkpoint('next-defender', {
    ...(field.web
      ? {
          golden: {
            mask: [
              { id: 'scoring-control-label-viewport' },
              { id: 'scoring-undo-description-viewport' }
            ]
          }
        }
      : {}),
    expect: [{ text: NEXT_DEFENDER }],
    readBack: async () => {
      // No timer while he is asked.
      expect(await field.showing('Time to edit play')).equals(false)
    }
  })
  // The shortstop took the throw at 2nd: that is the out, nobody else asked.
  await tapFielder(field, 'SS')
  await waitForOuts(field, 2)

  await ctx.checkpoint('thrown-to-second', {
    expect: [{ text: 'Ball' }],
    readBack: async () => {
      expect(await field.showing(NEXT_DEFENDER)).equals(false)
      expect(await outsShown(field)).equals(2)
      await lastStored(ctx, field, before, play => {
        expect(doubledOff(play, '2B')).deep.equals([
          'f_assist LF',
          'f_putout SS'
        ])
      })
    }
  })

  // The next half: a third out, a walk and a steal; Done this time.
  await field.seed([...STRIKEOUT, ...WALK])
  await field.seed(stealing(1))
  await field.reopen()
  await waitForOuts(field, 0)
  const second = (await storedPlays(field)).plays.length
  await chooseDoublePlay(field, 'Caught out')
  await placeCatch(field, 'LF', 20)
  await dragTrajectory(field, 30)
  await field.shown(NEXT_DEFENDER, 60000)

  await field.tap('Finish defensive play')
  await waitForOuts(field, 2)
  await ctx.checkpoint('done', {
    expect: [{ text: 'Ball' }],
    readBack: async () => {
      expect(await field.showing(NEXT_DEFENDER)).equals(false)
      await lastStored(ctx, field, second, play => {
        // The left fielder ran it in and tagged 2nd himself.
        expect(doubledOff(play, '2B')).deep.equals(['f_putout LF'])
      })
    }
  })
}

/** A scorer finishes a catch while the double-play save cannot reach the book. */
async function saveAfterOutage(ctx: HarnessContext): Promise<void> {
  const control = ctx.stack.control
  if (control == null) throw new BlockedError('Needs an isolated fault server')
  // The runner activates proxy faults before sign-in. This case isolates the
  // scoring write: both arms reach the same defender prompt on a healthy API.
  const inject = ctx.fault === 'api-500'
  if (inject) await control.setFault(null)

  const field = await openScoringField(ctx, WALK)
  await field.seed(stealing(1))
  await field.reopen()
  await waitForOuts(field, 0)
  const game = field.world.ids.game
  const before = (await storedPlays(field)).plays.length
  await chooseDoublePlay(field, 'Caught out')
  await placeCatch(field, 'LF', 20)
  await dragTrajectory(field, 30)
  await field.shown(NEXT_DEFENDER, 60000)
  await ctx.checkpoint('ready-to-finish', {
    expect: [
      { text: NEXT_DEFENDER },
      { text: '^(Done|Finish defensive play)$' }
    ]
  })

  const countStored = async (): Promise<number> => {
    const { rows } = await stackSql(
      ctx,
      'select count(*)::int as count from events where "gameId" = $1',
      [game]
    )
    return Number(rows[0].count)
  }
  const committed = await countStored()
  const since = Date.now()
  let refused: { method: string; status: number } | undefined
  let storedDuringFault: number | undefined
  if (inject) await control.setFault('api-500')
  try {
    await field.tap('Finish defensive play')
    await waitForOuts(field, 2)
    if (inject) {
      await eventually(async () => {
        const errors = await control.serverLog(since)
        refused = errors.find(
          error =>
            error.status === 500 &&
            error.method === 'POST' &&
            error.path.split('?')[0] === `/api/v1/games/${game}/events`
        )
        expect(refused, 'the real scoring save received HTTP 500').not.to.equal(
          undefined
        )
      }, 30000)
      storedDuringFault = await countStored()
      expect(storedDuringFault, 'completed plays during the outage').equals(
        committed
      )
    }
  } finally {
    if (inject) await control.setFault(null)
  }

  const readRecovery = async (): Promise<void> => {
    const saved = await lastStored(ctx, field, before, play => {
      expect(doubledOff(play, '2B')).deep.equals(['f_putout LF'])
    })
    const { plays } = await storedPlays(field)
    // The seeded walk can remain the current play until the catch closes it.
    // Exactly the walk and the double play must be in the finished book.
    const events = plays.map(play => play.result.eventType)
    expect(events).deep.equals(['walk', 'double_play'])
    const outs = await outsShown(field)
    expect(outs).equals(2)
    if (refused != null) {
      writeFileSync(
        ctx.artifact('scoring-save-recovery.json'),
        JSON.stringify(
          {
            method: refused.method,
            status: refused.status,
            storedDuringFault,
            completedBefore: before,
            events,
            outs,
            credits: doubledOff(saved, '2B')
          },
          null,
          2
        )
      )
    }
  }
  // An expected API error makes the final invariant fail before its
  // readBack. Preserve independent evidence that the scorer recovered.
  if (inject) await readRecovery()
  await ctx.checkpoint('double-play-saved', {
    expect: [{ text: 'Ball' }],
    readBack: readRecovery
  })
}

export default defineHarness({
  id: 'scoring/runners/caught-second-done',
  title: 'One defender or Done doubles the runner off second',
  kind: 'e2e',
  covers: [
    'src/app/scoring/scoringFlow.ts',
    'src/app/scoring/doublePlay.ts',
    'src/app/scoring/battedBallField.ts'
  ],
  stack: 'isolated',
  fixtures: ['coach-game'],
  exclusive: true,
  surfaces: {
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['gpu'] }
    },
    'ios-app': {
      devices: [
        { role: 'phone', needs: ['ios-phone', 'gpu'], simulator: 'never' }
      ]
    }
  },
  services: [],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 20,
  guards: [],
  faults: ['api-500', 'hidden-element'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'caught-second-done': caughtSecondDone,
    'save-after-outage': saveAfterOutage
  }
})
