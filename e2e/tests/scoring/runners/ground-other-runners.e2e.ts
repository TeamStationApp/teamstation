import { expect } from 'chai'

import { eventually } from '../../../core/readback'
import type { HarnessContext } from '../../../core/spec'
import { defineHarness } from '../../../core/spec'
import {
  chooseDoublePlay,
  dragTrajectory,
  outsShown,
  runnerDrawn,
  storedPlays,
  STRIKEOUT,
  tapFielder,
  waitForOuts
} from './doublePlayScenarios'
import { disabled, openScoringField, WALK } from './runnerField'
import { recorded, stealing } from './runnerObservations'
async function groundOtherRunners(ctx: HarnessContext): Promise<void> {
  // iOS exposes the whole Undo button as one accessibility element.
  // The trajectory scenario separately verifies its history text.
  const popupGolden =
    ctx.surface === 'web-chromium'
      ? {
          mask: [
            { id: 'scoring-control-label-viewport' },
            { id: 'scoring-undo-description-viewport' }
          ]
        }
      : { mask: [{ text: '^Undo .+' }] }
  // A walk, two steals and a walk: runners on 1st and 3rd, nobody out.
  const field = await openScoringField(ctx, WALK)
  await field.seed(stealing(1))
  await field.seed(stealing(2))
  await field.seed(WALK)
  await field.reopen()
  await waitForOuts(field, 0)
  await recorded(ctx, field, 'double-play-other-runners', async () => {
    await chooseDoublePlay(field, '4-6-3')
    await dragTrajectory(field)
    await field.shown(/^Safe /, 60000)
    const popups = await field.labels(/^Safe /)
    expect(popups).length(1)
    const name = popups[0].replace(/^Safe /, '')
    expect(await disabled(field, `Back ${name}`), 'Back').equals(false)
    await ctx.checkpoint('home-pop-up', {
      golden: popupGolden,
      expect: [
        { text: `Safe ${name}` },
        { text: `Out ${name}` },
        { text: `Back ${name}` },
        { text: 'Time to edit play', absent: true }
      ]
    })
    await field.tap(`Safe ${name}`)
    await field.shown('Ball', 30000)
    await ctx.checkpoint('scored', {
      expect: [{ text: 'Ball' }],
      readBack: async () => {
        expect(await outsShown(field)).equals(2)
        expect(await field.labels(/^Safe /)).deep.equals([])
        // He scored and the bases are empty: the play closes with no window.
        expect(await field.showing('Time to edit play')).equals(false)
        await eventually(async () => {
          const last = (await storedPlays(field)).plays.at(-1)!
          expect(last.result.eventType).equals('grounded_into_double_play')
          expect(
            last.runners.some(
              runner =>
                runner.movement.start === '3B' &&
                runner.movement.end === 'score'
            ),
            'the run'
          ).equals(true)
        }, 30000)
      }
    })

    // The next half: two walks, runners on 1st and 2nd, nobody out.
    await field.seed([...STRIKEOUT, ...WALK, ...WALK])
    await field.reopen()
    await waitForOuts(field, 0)
    await chooseDoublePlay(field, '6-4-3')
    await dragTrajectory(field)
    await field.shown(/^Safe /, 60000)
    const [third] = await field.labels(/^Safe /)
    const runner = third.replace(/^Safe /, '')

    await ctx.checkpoint('third-pop-up', {
      golden: popupGolden,
      expect: [{ text: 'Back' }],
      readBack: async () => {
        expect(await field.showing('Time to edit play')).equals(false)
        expect(await disabled(field, `Back ${runner}`), 'Back').equals(false)
      }
    })
    await field.tap(`Back ${runner}`)
    // Back opens the window; it may close before the checkpoint's own reads.
    await field.shown('Time to edit play', 30000)
    await ctx.checkpoint('went-back', {
      readBack: async () => {
        if (field.web) {
          expect(await outsShown(field)).equals(2)
          expect(await runnerDrawn(field, 2), 'runner on 2nd').equals(true)
          expect(await runnerDrawn(field, 3), 'runner on 3rd').equals(false)
        }
      }
    })
  })
  await waitForOuts(field, 2)

  // The other runner must answer before an Out can end a loaded half.
  await eventually(async () => {
    expect((await storedPlays(field)).plays.at(-1)?.result.eventType).to.equal(
      'grounded_into_double_play'
    )
    expect((await field.readOffense()).second?.id).to.be.a('number')
  })
  await field.seed([...STRIKEOUT, ...WALK, ...WALK, ...WALK])
  const loaded = await field.readOffense()
  const second = loaded.second!.fullName
  const home = loaded.third!.fullName
  await field.reopen()
  await chooseDoublePlay(field, '6-4-3')
  await dragTrajectory(field)
  await field.shown(/^Safe /)
  await ctx.checkpoint('loaded-out-waits', {
    golden: popupGolden,
    expect: [{ text: `Out ${second}` }, { text: `Safe ${home}` }],
    readBack: async () => {
      expect(await disabled(field, `Out ${second}`)).to.equal(true)
      expect(await disabled(field, `Safe ${home}`)).to.equal(false)
    }
  })
  await field.tap(`Safe ${home}`)
  await field.shown(`Safe ${second}`)
  expect(await disabled(field, `Out ${second}`)).to.equal(false)
  await field.tap(`Out ${second}`)
  await field.shown(/^Tap or drag the next defender/)
  await tapFielder(field, '3B')
  await field.shown('Finish defensive play')
  await field.tap('Finish defensive play')
  await ctx.checkpoint('loaded-third-out', {
    expect: [{ text: 'Ball' }],
    readBack: async () => {
      await eventually(async () => {
        const last = (await storedPlays(field)).plays.at(-1)!
        expect(
          last.runners.some(
            r => r.movement.start === '3B' && r.movement.end === 'score'
          )
        ).to.equal(true)
        expect(
          last.runners.some(
            r => r.movement.start === '2B' && r.movement.outNumber === 3
          )
        ).to.equal(true)
      })
    }
  })
}

export default defineHarness({
  id: 'scoring/runners/ground-other-runners',
  title: 'Other runners answer before the ground double play closes',
  kind: 'e2e',
  covers: [
    'src/app/scoring/scoringFlow.ts',
    'src/app/scoring/doublePlay.ts',
    'src/app/scoring/runnerChain.ts',
    'src/app/scoring/RunnerControls.tsx'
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
  scenarios: { 'ground-other-runners': groundOtherRunners }
})
