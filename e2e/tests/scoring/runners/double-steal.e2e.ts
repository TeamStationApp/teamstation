import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { eventually } from '../../../core/readback'
import type { HarnessContext } from '../../../core/spec'
import { defineHarness } from '../../../core/spec'
import {
  dropRunner,
  gameEvents,
  moves,
  sampleAt,
  share,
  stroke
} from './runnerChainScenarios'
import { disabled, openScoringField, WALK } from './runnerField'
import {
  plateOf,
  recorded,
  saveFrames,
  stealing,
  undo
} from './runnerObservations'
async function doubleSteal(ctx: HarnessContext): Promise<void> {
  // Two walks: runners on first and second, nobody out.
  const field = await openScoringField(ctx, [...WALK, ...WALK])
  const shape = await field.field()
  const first = shape.base(1, 3)
  const second = shape.base(2, 3)
  const halfway = {
    x: (first.x + second.x) / 2,
    y: (first.y + second.y) / 2
  }
  const plateBefore = field.web ? await plateOf(field, 'R2') : null
  // Halfway to second, on to second, and back to first, where it cancels.
  const { file: video, result: pushing } = await recorded(
    ctx,
    field,
    'chain-drag',
    async recorded =>
      await stroke(field, [first, halfway, second, first], recorded, 'R2')
  )

  writeFileSync(
    ctx.artifact('chain-drag-samples.json'),
    JSON.stringify({ plateBefore, ...pushing }, null, 1)
  )
  saveFrames(video, [
    { at: pushing.at[1], path: ctx.artifact('chain-drag-halfway.png') },
    { at: pushing.at[2], path: ctx.artifact('chain-drag-after.png') }
  ])
  await ctx.checkpoint('drag-cancelled', {
    expect: [{ text: 'Ball' }],
    readBack: async () => {
      if (field.web) {
        // Halfway, the runner on second had come halfway to third.
        const third = shape.base(3, 3)
        const mid = sampleAt(pushing.samples, pushing.at[1])
        expect(mid, 'the runner on second’s plate halfway').not.equals(null)
        const moved = share(
          plateBefore!,
          {
            x: plateBefore!.x + (third.x - second.x),
            y: plateBefore!.y + (third.y - second.y)
          },
          mid!
        )
        expect(moved, 'how far toward third he was pushed')
          .greaterThan(0.25)
          .and.lessThan(0.75)
        // Released back at first: both back where they stood.
        const after = await plateOf(field, 'R2')
        expect(
          Math.hypot(after!.x - plateBefore!.x, after!.y - plateBefore!.y)
        ).lessThan(4)
      }
      expect(moves(await gameEvents(field))).deep.equals([])
    }
  })
  // On to Safe: Steal; then the runner pushed to third answers.
  await dropRunner(field, 1, 'Safe')
  await field.shown('Steal')
  await field.tap('Steal')
  await field.shown(/^Safe /)
  const pushed = await field.labels(/^Safe /)
  expect(pushed, 'one pushed runner').length(1)
  const name = pushed[0].replace(/^Safe /, '')
  await ctx.checkpoint('pop-up', {
    golden: {},
    expect: [{ text: 'Safe' }, { text: 'Out' }, { text: 'Back' }],
    readBack: async () => {
      expect(await disabled(field, `Back ${name}`), 'Back').equals(true)
    }
  })
  await field.tap(`Safe ${name}`)
  await field.shown('Steal')
  await field.tap('Steal')
  await field.shown('Ball')
  await ctx.checkpoint('both-stole', {
    expect: [{ text: 'Ball' }],
    readBack: async () => {
      expect(await field.labels(/^Safe /)).deep.equals([])
      await eventually(async () => {
        expect(moves(await gameEvents(field))).deep.equals([
          'r_stolen_base_3b 2B-3B',
          'r_stolen_base_2b 1B-2B'
        ])
      }, 20000)
    }
  })
  await undo(field)
  await field.shown(/^Safe /)
  await undo(field)

  await ctx.checkpoint('undone', {
    expect: [{ text: 'Ball' }],
    readBack: async () => {
      expect(await field.labels(/^Safe /)).deep.equals([])
      await eventually(async () => {
        expect(moves(await gameEvents(field))).deep.equals([])
      }, 20000)
    }
  })
  // Runners on first and third: the same stroke pushes nobody.
  await field.seed(stealing(2))
  await field.reopen()
  const corners = await field.field()
  const plate3 = field.web ? await plateOf(field, 'R3') : null
  const a = corners.base(1, 3)
  const b = corners.base(2, 3)
  const { file: video2, result: still } = await recorded(
    ctx,
    field,
    'chain-drag-corners',
    async recorded2 =>
      await stroke(
        field,
        [a, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, a],
        recorded2,
        'R3'
      )
  )

  saveFrames(video2, [
    { at: still.at[1], path: ctx.artifact('chain-drag-corners.png') }
  ])
  await ctx.checkpoint('corners-not-pushed', {
    expect: [{ text: 'Ball' }],
    readBack: async () => {
      if (field.web) {
        const mid = sampleAt(still.samples, still.at[1])
        expect(mid, 'the runner on third’s plate').not.equals(null)
        expect(Math.hypot(mid!.x - plate3!.x, mid!.y - plate3!.y)).lessThan(4)
      }
    }
  })
}

export default defineHarness({
  id: 'scoring/runners/double-steal',
  title:
    'A double steal advances both runners and Undo restores the last answer',
  kind: 'e2e',
  covers: [
    'src/app/scoring/runnerChain.ts',
    'src/app/scoring/scoringMachine.ts',
    'src/app/scoring/runnerDrag.ts',
    'src/app/scoring/RunnerControls.tsx',
    'src/app/scoring/scoringFlow.ts',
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
  scenarios: { 'double-steal': doubleSteal }
})
