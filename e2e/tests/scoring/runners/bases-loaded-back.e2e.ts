import { expect } from 'chai'

import { eventually } from '../../../core/readback'
import type { HarnessContext } from '../../../core/spec'
import { defineHarness } from '../../../core/spec'
import {
  caughtStealing,
  dropRunner,
  gameEvents,
  moves
} from './runnerChainScenarios'
import { disabled, openScoringField, WALK } from './runnerField'
import { plateOf, recorded } from './runnerObservations'
async function basesLoadedBack(ctx: HarnessContext): Promise<void> {
  const field = await openScoringField(ctx, [...WALK, ...WALK, ...WALK])
  const { second: thirdRunner, third: homeRunner } = await field.readOffense()
  const toThird = thirdRunner!.fullName
  const toHome = homeRunner!.fullName
  await recorded(ctx, field, 'chain-back', async () => {
    await dropRunner(field, 1, 'Out')
    await caughtStealing(field, '2B')
    await field.shown(/^Safe /)
    const pushed = await field.labels(/^Safe /)
    expect(pushed, 'two pushed runners, to third and home').length(2)
    expect(pushed).to.have.members(
      [toThird, toHome].map(name => `Safe ${name}`)
    )
    await field.m.takeScreenshot({ path: ctx.artifact('chain-popups.png') })
    await ctx.checkpoint('two-pop-ups', {
      golden: { excludeIosStatusBar: true },
      expect: [{ text: 'Back' }],
      readBack: async () => {
        expect(await disabled(field, `Back ${toHome}`), 'home Back').equals(
          true
        )
      }
    })
    // Back for the runner headed home does nothing yet.
    await field.tap(`Out ${toThird}`)
    await caughtStealing(field, '3B')
    await field.shown(/^Safe /)
    await ctx.checkpoint('home-back-enabled', {
      golden: { excludeIosStatusBar: true },
      expect: [{ text: 'Back' }],
      readBack: async () => {
        expect(await field.labels(/^Safe /)).deep.equals([`Safe ${toHome}`])
        expect(await disabled(field, `Back ${toHome}`), 'home Back').equals(
          false
        )
      }
    })
    await field.tap(`Back ${toHome}`)
    await field.shown('Ball')
  })
  await ctx.checkpoint('one-runner-on-third', {
    expect: [{ text: 'Ball' }],
    readBack: async () => {
      await eventually(async () => {
        const { first, second, third } = await field.readOffense()
        expect([first, second].filter(Boolean)).to.have.length(0)
        expect(third?.fullName).to.equal(toHome)
      })
      if (field.web) {
        expect(await plateOf(field, 'R3')).not.equals(null)
        expect(await plateOf(field, 'R1')).equals(null)
        expect(await plateOf(field, 'R2')).equals(null)
      }
      await eventually(async () => {
        const recorded = moves(await gameEvents(field))
        // Lead runner first: the runner pushed to third, then the
        // dragged runner at second; the runner who went back, nothing.
        expect(recorded).length(2)
        expect(recorded[0]).match(/caught_stealing\S* 2B-.* out$/)
        expect(recorded[1]).match(/caught_stealing\S* 1B-.* out$/)
      }, 20000)
    }
  })
}

export default defineHarness({
  id: 'scoring/runners/bases-loaded-back',
  title: 'A pushed runner can retreat after the trailing runner is out',
  kind: 'e2e',
  covers: [
    'src/app/scoring/runnerChain.ts',
    'src/app/scoring/RunnerControls.tsx',
    'src/app/scoring/scoringMotion.ts',
    'src/app/scoring/scoringTypes.ts',
    'src/app/field/FieldScene.tsx'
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
  minutes: 10,
  guards: [],
  faults: ['api-500', 'hidden-element'],
  manual: false,
  sendsNoMail: true,
  scenarios: { 'bases-loaded-back': basesLoadedBack }
})
