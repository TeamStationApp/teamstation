import { expect } from 'chai'

import type { HarnessContext } from '../../../core/spec'
import { defineHarness } from '../../../core/spec'
import {
  chooseDoublePlay,
  doubledOff,
  dragTrajectory,
  lastStored,
  outsShown,
  placeCatch,
  runnerDrawn,
  storedPlays,
  STRIKEOUT,
  waitForOuts
} from './doublePlayScenarios'
import { openScoringField, WALK } from './runnerField'
import { recorded, stealing } from './runnerObservations'
async function caughtOneRunner(ctx: HarnessContext): Promise<void> {
  // A walk: a runner on 1st, nobody out.
  const field = await openScoringField(ctx, WALK)
  const before = (await storedPlays(field)).plays.length
  await recorded(ctx, field, 'caught-out-one', async () => {
    await chooseDoublePlay(field, 'Caught out')
    // The center fielder runs back for it.
    await placeCatch(field, 'CF', 40)
    await dragTrajectory(field, 30)
    // His throw to 1B doubles the runner off: two out, nobody on, no window.
    await waitForOuts(field, 2)
  })
  await ctx.checkpoint('thrown-to-first', {
    // The scoreboard and scoring buttons return after the second out.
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
    expect: [{ text: 'Ball' }],
    readBack: async () => {
      expect(await outsShown(field)).equals(2)
      expect(await field.showing('Time to edit play')).equals(false)
      if (field.web)
        for (const base of [1, 2, 3])
          expect(await runnerDrawn(field, base), `runner on ${base}`).equals(
            false
          )
      await lastStored(ctx, field, before, play => {
        expect(doubledOff(play, '1B')).deep.equals([
          'f_assist CF',
          'f_putout 1B'
        ])
      })
    }
  })

  // The next half: a third out, a walk and two steals put a runner on 3rd.
  await field.seed([...STRIKEOUT, ...WALK])
  await field.seed(stealing(1))
  await field.seed(stealing(2))
  await field.reopen()
  await waitForOuts(field, 0)
  const second = (await storedPlays(field)).plays.length
  await chooseDoublePlay(field, 'Caught out')
  // The third baseman catches it a step from where he stands: his own tag.
  await placeCatch(field, '3B', 6, -4)
  await dragTrajectory(field, 60)
  await waitForOuts(field, 2)
  await ctx.checkpoint('tagged-at-third', {
    expect: [{ text: 'Ball' }],
    readBack: async () => {
      expect(await outsShown(field)).equals(2)
      expect(await field.showing('Time to edit play')).equals(false)
      await lastStored(ctx, field, second, play => {
        expect(doubledOff(play, '3B')).deep.equals(['f_putout 3B'])
      })
    }
  })
}

export default defineHarness({
  id: 'scoring/runners/caught-one-runner',
  title: 'A caught ball doubles off the lone runner by a throw or tag',
  kind: 'e2e',
  covers: [
    'src/app/scoring/scoringFlow.ts',
    'src/app/scoring/doublePlay.ts',
    'src/app/scoring/battedBall.ts'
  ],
  stack: 'isolated',
  fixtures: ['coach-game'],
  exclusive: false,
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
  scenarios: { 'caught-one-runner': caughtOneRunner }
})
