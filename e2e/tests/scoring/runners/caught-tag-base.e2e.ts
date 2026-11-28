import { expect } from 'chai'

import { eventually } from '../../../core/readback'
import type { HarnessContext } from '../../../core/spec'
import { defineHarness } from '../../../core/spec'
import {
  boundsOf,
  chooseDoublePlay,
  doubledOff,
  dragTrajectory,
  lastStored,
  outsShown,
  placeCatch,
  point,
  runnerDrawn,
  storedPlays,
  STRIKEOUT,
  TAG_INSTRUCTION,
  waitForOuts
} from './doublePlayScenarios'
import { openScoringField, WALK } from './runnerField'
import { recorded, saveFrames, stealing } from './runnerObservations'
async function caughtTagBase(ctx: HarnessContext): Promise<void> {
  // A walk, two steals and a walk: runners on 1st and 3rd, nobody out.
  const field = await openScoringField(ctx, WALK)
  await field.seed(stealing(1))
  await field.seed(stealing(2))
  await field.seed(WALK)
  await field.reopen()
  await waitForOuts(field, 0)
  const before = (await storedPlays(field)).plays.length
  const {
    file: video,
    result: { reached, window }
  } = await recorded(ctx, field, 'caught-out-tag', async recorded => {
    await chooseDoublePlay(field, 'Caught out')
    await placeCatch(field, 'RF', 20)
    await dragTrajectory(field, 30)
    await field.shown(TAG_INSTRUCTION, 60000)

    const shape = await field.field()
    const first = shape.base(1, 0)
    const third = shape.base(3, 0)
    await ctx.checkpoint('tag-a-base', {
      golden: {},
      expect: [
        { text: TAG_INSTRUCTION },
        { text: 'Tag 1st' },
        { text: 'Tag 3rd' }
      ],
      readBack: async () => {
        expect(await field.showing('Tag 2nd'), 'Tag 2nd').equals(false)
        expect(await field.showing('Time to edit play')).equals(false)
        // "Tag 1st" right of 1st, "Tag 3rd" left of 3rd.
        const right = await boundsOf(field, 'Tag 1st')
        const left = await boundsOf(field, 'Tag 3rd')
        expect(right, 'Tag 1st').not.equals(null)
        expect(left, 'Tag 3rd').not.equals(null)
        expect(right!.x, 'Tag 1st right of 1st').greaterThan(first.x)
        expect(left!.x + left!.width, 'Tag 3rd left of 3rd').lessThan(third.x)
      }
    })
    // One slow stroke: the first baseman onto 1st and on to the empty 2nd,
    // let go there. The frame at 1st shows the diamonds; the drop is refused.
    const from = shape.fielder('1B', 5)
    // A mouse keeps the figure's original grab offset. A finger places
    // its marker on the ground, 3.048 m beyond the contact within the 6 m tag radius.
    const releaseHeight = field.web ? 5 : 0
    const atFirst = shape.base(1, releaseHeight)
    const atSecond = shape.base(2, releaseHeight)
    const points = [from, atFirst, atSecond]
    const holdDuration = 300
    const duration = 6000
    const legs = [
      Math.hypot(atFirst.x - from.x, atFirst.y - from.y),
      Math.hypot(atSecond.x - atFirst.x, atSecond.y - atFirst.y)
    ]
    const start = (Date.now() - recorded) / 1000
    await field.m.dragPath({
      points: points.map(point),
      holdDuration,
      duration
    })
    // A moment after the stroke reaches 1st, so the diamonds are drawn there.
    const reached =
      start +
      (holdDuration + (duration * (legs[0] + 2)) / (legs[0] + legs[1])) / 1000

    await ctx.checkpoint('refused-on-second', {
      expect: [{ text: TAG_INSTRUCTION }],
      readBack: async () => {
        expect(await field.showing(TAG_INSTRUCTION)).equals(true)
        expect(await field.showing('Tag 1st')).equals(true)
        // Nothing logged: no runner on base is out, in the play stored so far.
        const { plays, currentPlay } = await storedPlays(field)
        for (const play of [...plays.slice(before), currentPlay])
          expect(
            (play?.runners ?? []).some(
              runner => runner.movement.start != null && runner.movement.isOut
            ),
            'a runner out'
          ).equals(false)
      }
    })
    // Onto 1st: the right fielder's throw to 1B doubles the runner off.
    await field.m.dragPath({
      points: [point(from), point(atFirst)],
      holdDuration: 100,
      duration: 800
    })
    await field.shown('Time to edit play', 60000)
    const window = await field.countdown()
    await eventually(async () => {
      expect(await field.showing('Time to edit play')).equals(false)
    }, 30000)
    return { reached, window }
  })
  saveFrames(video, [
    { at: reached, path: ctx.artifact('caught-tag-base-after.png') }
  ])
  await ctx.checkpoint('tagged-first', {
    expect: [{ text: 'Ball' }],
    readBack: async () => {
      // The runner on 3rd had the five-second window, then the play closed.
      expect(window, 'the window').not.equals(null)
      if (window!.max != null) expect(window!.max).equals(5)
      if (window!.now != null) expect(window!.now).within(1, 5)
      expect(await outsShown(field)).equals(2)
      expect(await field.showing('Tag 1st')).equals(false)
      if (field.web) {
        expect(await runnerDrawn(field, 1), 'runner on 1st').equals(false)
        expect(await runnerDrawn(field, 3), 'runner on 3rd').equals(true)
      }
      await lastStored(ctx, field, before, play => {
        expect(doubledOff(play, '1B')).deep.equals([
          'f_assist RF',
          'f_putout 1B'
        ])
      })
    }
  })
  // Start the next half with all three bases occupied, then tag second.
  await field.seed([...STRIKEOUT, ...WALK, ...WALK, ...WALK])
  await field.reopen()
  const secondRunner = (await field.readOffense()).second!
  const loadedCount = (await storedPlays(field)).plays.length
  await chooseDoublePlay(field, 'Caught out')
  await placeCatch(field, 'RF', 20)
  await dragTrajectory(field, 30)
  await field.shown(TAG_INSTRUCTION, 60000)
  const loaded = await field.field()
  const second = loaded.base(2, 0)
  await ctx.checkpoint('all-three-tag-diamonds', {
    golden: {},
    expect: [{ text: 'Tag 1st' }, { text: 'Tag 2nd' }, { text: 'Tag 3rd' }],
    readBack: async () => {
      const label = await boundsOf(field, 'Tag 2nd')
      expect(label, 'Tag 2nd bounds').not.equals(null)
      expect(label!.y + label!.height, 'Tag 2nd above second').lessThan(
        second.y
      )
      expect(second.x, 'Tag 2nd spans second').within(
        label!.x,
        label!.x + label!.width
      )
      expect((await field.readOffense()).second?.id).equals(secondRunner.id)
    }
  })
  await field.m.dragPath({
    points: [
      point(loaded.fielder('2B', 5)),
      point(loaded.base(2, field.web ? 5 : 0))
    ],
    holdDuration: 100,
    duration: 800
  })
  await waitForOuts(field, 2)
  await ctx.checkpoint('tagged-second', {
    expect: [{ text: 'Ball' }],
    readBack: async () => {
      await lastStored(ctx, field, loadedCount, play => {
        expect(doubledOff(play, '2B')).deep.equals([
          'f_assist RF',
          'f_putout 2B'
        ])
        expect(
          play.runners.find(runner => runner.movement.start === '2B')!.details
            .runner.id
        ).equals(secondRunner.id)
      })
    }
  })
}

export default defineHarness({
  id: 'scoring/runners/caught-tag-base',
  title: 'A tag-base drag doubles off a runner on an occupied base',
  kind: 'e2e',
  covers: [
    'src/app/scoring/doublePlay.ts',
    'src/app/scoring/TagBaseLabels.tsx',
    'src/app/scoring/battedBallField.ts',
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
  minutes: 20,
  guards: [],
  faults: ['api-500', 'hidden-element'],
  manual: false,
  sendsNoMail: true,
  scenarios: { 'caught-tag-base': caughtTagBase }
})
