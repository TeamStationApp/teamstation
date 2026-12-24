import { expect } from 'chai'

import { BASES, createPlayers } from '../../../../src/app/field/fieldModel'
import { eventually } from '../../../core/readback'
import type { HarnessContext } from '../../../core/spec'
import { defineHarness } from '../../../core/spec'
import {
  asked,
  chooseDoublePlay,
  doublePlayStored,
  dragTrajectory,
  outsOf,
  storedPlays,
  waitForOuts
} from './doublePlayScenarios'
import { disabled, openScoringField, WALK } from './runnerField'
import {
  AT_BASE,
  AT_PLATE,
  cameBack,
  fieldDuring,
  ranBetween,
  recorded,
  smoothly,
  undo
} from './runnerObservations'

const standing = (position: string): { x: number; z: number } =>
  createPlayers().find(player => player.id === position)!.position

/**
 * A 1-2-3 with the bases loaded: the pitcher throws home for the runner from
 * 3rd, the catcher to 1st for the batter. The runners from 1st and 2nd then
 * answer; only the one from 1st can go back. Undo gives the answers back, and
 * the fielders run to the play, home from it, and back into it.
 */
async function oneTwoThree(ctx: HarnessContext): Promise<void> {
  const field = await openScoringField(ctx, [...WALK, ...WALK, ...WALK])
  const { first, second } = await field.readOffense()
  const [from1, from2] = [first!.fullName, second!.fullName]
  const before = (await storedPlays(field)).plays.length
  const relay = async (): Promise<void> => {
    await dragTrajectory(field)
    await field.shown(`Safe ${from1}`, 60000)
    await field.shown(`Safe ${from2}`)
  }
  await recorded(ctx, field, 'one-two-three', async () => {
    await chooseDoublePlay(field, '1-2-3')
    if (field.web) {
      const path = await fieldDuring(field, relay, 0)
      expect(
        ranBetween(path, standing('C'), BASES[0], AT_PLATE),
        'the catcher to the plate'
      ).at.least(1)
      expect(
        ranBetween(path, standing('1B'), BASES[1]),
        'the first baseman to the bag'
      ).at.least(1)
      expect(cameBack(path, BASES[0]), 'walked off home twice').equals(0)
    } else await relay()
    await ctx.checkpoint('both-asked', {
      expect: [{ text: `Safe ${from1}` }, { text: `Safe ${from2}` }],
      readBack: async () => {
        expect(await disabled(field, `Back ${from1}`)).equals(false)
        expect(await disabled(field, `Back ${from2}`)).equals(true)
      }
    })
    await field.tap(`Safe ${from2}`)
    await field.tap(`Safe ${from1}`)
    await field.shown('Time to edit play', 30000)
    // The scoreboard is read out again once nobody is asked about.
    await waitForOuts(field, 2)
    await undo(field)
    await undo(field)
    await field.shown(`Safe ${from1}`)
    await field.shown(`Safe ${from2}`)
    await field.tap(`Back ${from1}`)
    await ctx.checkpoint('one-went-back', {
      expect: [{ text: `Safe ${from2}` }],
      readBack: async () => {
        expect(await asked(field)).deep.equals([from2])
        expect(await disabled(field, `Back ${from2}`)).equals(true)
      }
    })
    await field.tap(`Safe ${from2}`)
    await field.shown('Time to edit play', 30000)
    // Closed by its window, the fielders run back.
    const closes = async (): Promise<void> => {
      await eventually(async () => {
        expect(await field.showing('Time to edit play')).equals(false)
      }, 30000)
    }
    if (field.web) {
      const home = await fieldDuring(field, closes)
      expect(
        ranBetween(home, BASES[1], standing('1B')),
        'the first baseman back to his position'
      ).at.least(1)
      expect(
        ranBetween(home, BASES[0], standing('C'), AT_PLATE),
        'the catcher back to his position'
      ).at.least(1)
    } else await closes()
    const play = await doublePlayStored(ctx, field, before)
    await ctx.checkpoint('stored', {
      readBack: async () => {
        expect(outsOf(play)).deep.equals([
          [1, ['f_assist P', 'f_putout C']],
          [2, ['f_assist C', 'f_putout 1B']]
        ])
        await eventually(async () => {
          const offense = await field.readOffense()
          expect(offense.first?.fullName).equals(from1)
          expect(offense.second == null).equals(true)
          expect(offense.third?.fullName).equals(from2)
        }, 30000)
      }
    })
    if (field.web) {
      // Reopened, the fielders return.
      const again = await fieldDuring(field, async () => await undo(field))
      expect(
        ranBetween(again, standing('1B'), BASES[1]),
        'the first baseman back to the bag'
      ).at.least(1)
      expect(
        ranBetween(again, standing('C'), BASES[0], AT_PLATE),
        'the catcher back to the plate'
      ).at.least(1)
    }
    // Everything taken back: three on, nobody out.
    const relayBack = async (): Promise<void> => {
      while (!(await field.showing(/^Drag up and down for ball trajectory/)))
        await undo(field)
    }
    if (field.web) {
      const path = await fieldDuring(field, relayBack)
      expect(
        ranBetween(path, BASES[1], standing('1B')),
        'the first baseman after the Undo'
      ).at.least(1)
      expect(
        ranBetween(path, BASES[3], BASES[2], AT_BASE),
        'the runner from 2nd after the Undo'
      ).at.least(1)
    } else await relayBack()
  })
  expect(await undo(field)).equals('Undo Double Play 1-2-3')
  await waitForOuts(field, 0)
  await ctx.checkpoint('undone', {
    expect: [{ text: 'Ball' }],
    readBack: async () => {
      await eventually(async () => {
        const offense = await field.readOffense()
        expect(offense.first?.fullName).equals(from1)
        expect(offense.second?.fullName).equals(from2)
        expect(offense.third).not.equals(null)
      }, 30000)
    }
  })
  if (field.web) {
    // Played again: answered, a pop-up leaves as it came.
    await chooseDoublePlay(field, '1-2-3')
    await relay()
    await smoothly(
      ctx,
      field,
      'back leaves alone',
      `Safe ${from1}`,
      async () => {
        await field.tap(`Back ${from1}`)
      },
      // He runs back to 1st with his nameplate, and Undo's long name scrolls.
      [from1, /^#\d+$/, /^scoring-undo-description/]
    )
  }
}

export default defineHarness({
  id: 'scoring/runners/one-two-three',
  title: 'A 1-2-3 double play is out at home and first, and its runners answer',
  kind: 'e2e',
  covers: [
    'src/app/scoring/doublePlay.ts',
    'src/app/scoring/scoringFlow.ts',
    'src/app/scoring/scoringMotion.ts',
    'src/app/scoring/RunnerControls.tsx',
    'src/app/components/GrowPresence.tsx',
    'src/app/field/PlayAnimation.tsx'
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
  minutes: 15,
  guards: [],
  faults: ['api-500', 'hidden-element'],
  manual: false,
  sendsNoMail: true,
  scenarios: { 'one-two-three': oneTwoThree }
})
