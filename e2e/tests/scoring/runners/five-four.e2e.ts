import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { BASES, createPlayers } from '../../../../src/app/field/fieldModel'
import { eventually } from '../../../core/readback'
import type { HarnessContext } from '../../../core/spec'
import { defineHarness } from '../../../core/spec'
import {
  chooseDoublePlay,
  doublePlayStored,
  dragTrajectory,
  lastStored,
  outsOf,
  storedPlays,
  tapFielder,
  waitForOuts
} from './doublePlayScenarios'
import { openScoringField, WALK } from './runnerField'
import {
  AT_BASE,
  cameBack,
  fieldDuring,
  ranBetween,
  recorded,
  undo
} from './runnerObservations'

const OUTS = [
  [1, ['f_putout 3B']],
  [2, ['f_assist 3B', 'f_putout 2B']]
]

/**
 * A 5-4 with runners on 1st and 2nd, off a bunt: the third baseman tags 3rd
 * and throws to 2nd, and the batter is on 1st.
 */
async function twoOn(ctx: HarnessContext): Promise<void> {
  const field = await openScoringField(ctx, [...WALK, ...WALK])
  const before = (await storedPlays(field)).plays.length
  const runners = await field.readOffense()
  await field.tap('Bunt in Play')
  await field.shown('Double Play')
  await field.tap('Double Play')
  await field.shown('5-4')
  await field.tap('5-4')
  await dragTrajectory(field)
  await waitForOuts(field, 2)
  const play = await doublePlayStored(ctx, field, before)
  await ctx.checkpoint('batter-on-first', {
    readBack: async () => {
      expect(outsOf(play)).deep.equals(OUTS)
      const batter = play.matchup.batter.id
      expect([runners.first!.id, runners.second!.id]).not.includes(batter)
      await eventually(async () => {
        const offense = await field.readOffense()
        expect(offense.first?.id).equals(batter)
        expect(offense.second == null).equals(true)
        expect(offense.third == null).equals(true)
      }, 30000)
    }
  })
}

/**
 * A 5-4 with the bases loaded: the runner from 3rd runs home and answers.
 * Safe scores him, Back returns him to 3rd, and Out, thrown to the catcher,
 * ends the half; Undo brings him back to be asked again each time.
 */
async function basesLoaded(ctx: HarnessContext): Promise<void> {
  const field = await openScoringField(ctx, [...WALK, ...WALK, ...WALK])
  const { first, third } = await field.readOffense()
  const runner = third!.fullName
  const before = (await storedPlays(field)).plays.length
  await recorded(ctx, field, 'five-four-loaded', async () => {
    await chooseDoublePlay(field, '5-4')
    const relay = async (): Promise<void> => {
      await dragTrajectory(field)
      await field.shown(`Safe ${runner}`, 60000)
    }
    if (field.web) {
      const path = await fieldDuring(field, relay, 0)
      const second = createPlayers().find(player => player.id === '2B')!
      expect(
        ranBetween(path, second.position, BASES[2]),
        'the second baseman to the bag'
      ).at.least(1)
      expect(
        ranBetween(path, BASES[1], BASES[2], AT_BASE),
        'the runner from 1st'
      ).at.least(1)
      expect(cameBack(path, BASES[3]), 'walked off third twice').equals(0)
    } else await relay()
    await field.tap(`Safe ${runner}`)
    await field.shown('Time to edit play', 30000)
    const scored = await doublePlayStored(ctx, field, before)
    writeFileSync(
      ctx.artifact('five-four-stored.log'),
      JSON.stringify(scored, null, 1) + '\n'
    )
    await ctx.checkpoint('scored', {
      readBack: async () => {
        expect(outsOf(scored)).deep.equals(OUTS)
        expect(
          scored.runners.some(
            found =>
              found.movement.start === '3B' && found.movement.end === 'score'
          ),
          'the run'
        ).equals(true)
        const batter = scored.matchup.batter.id
        expect(batter).not.equals(first!.id)
        await eventually(async () => {
          expect((await field.readOffense()).first?.id).equals(batter)
        }, 30000)
      }
    })
    if (field.web) {
      const path = await fieldDuring(field, async () => await undo(field))
      const dugouts = [32, -32].map(x => ({ x, z: 6 }))
      expect(
        dugouts.some(from => ranBetween(path, from, BASES[0], AT_BASE) > 0),
        'the runner back to home'
      ).equals(true)
    } else await undo(field)
    await field.shown(`Back ${runner}`, 30000)
    if (field.web) {
      const path = await fieldDuring(
        field,
        async () => {
          await field.tap(`Back ${runner}`)
        },
        2500
      )
      expect(
        ranBetween(path, BASES[0], BASES[3], AT_BASE),
        'the runner back to 3rd'
      ).at.least(1)
    } else await field.tap(`Back ${runner}`)
    await field.shown('Time to edit play', 30000)
    await ctx.checkpoint('went-back', {
      readBack: async () => {
        await eventually(async () => {
          expect((await field.readOffense()).third?.fullName).equals(runner)
        }, 30000)
      }
    })
    if (field.web) {
      const path = await fieldDuring(field, async () => await undo(field))
      expect(
        ranBetween(path, BASES[3], BASES[0], AT_BASE),
        'the runner home again'
      ).at.least(1)
    } else await undo(field)
    await field.shown(`Out ${runner}`, 30000)
    await field.tap(`Out ${runner}`)
    await field.shown(/^Tap or drag the next defender/)
    await tapFielder(field, 'C')
    await field.shown('Finish defensive play')
    await field.tap('Finish defensive play')
    // Long enough to see him walk off.
    await new Promise(resolve => setTimeout(resolve, 3000))
  })
  await lastStored(ctx, field, before, play => {
    expect(
      play.runners.some(found => found.movement.outNumber === 3),
      'the third out'
    ).equals(true)
  })
  await ctx.checkpoint('half-over', {
    expect: [{ text: 'Ball' }],
    readBack: async () => {
      expect((await field.readOffense()).first == null).equals(true)
    }
  })
}

export default defineHarness({
  id: 'scoring/runners/five-four',
  title: 'A 5-4 double play is out at third and second, the batter safe',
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
  scenarios: { 'two-on': twoOn, 'bases-loaded': basesLoaded }
})
