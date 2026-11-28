import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { eventually } from '../../../core/readback'
import type { HarnessContext } from '../../../core/spec'
import { defineHarness } from '../../../core/spec'
import { screenshotText } from '../../../core/video'
import {
  chooseDoublePlay,
  DOUBLE_PLAY,
  doublePlayStored,
  dragTrajectory,
  holdRunnerOut,
  normalized,
  outsShown,
  point,
  runnerDrawn,
  storedPlays,
  STRIKEOUT,
  tapFielder,
  waitForOuts
} from './doublePlayScenarios'
import { openScoringField, WALK } from './runnerField'
import { recorded, undo } from './runnerObservations'
async function sixFourThree(ctx: HarnessContext): Promise<void> {
  // A walk: a runner on 1st, nobody out.
  const field = await openScoringField(ctx, WALK)
  const before = (await storedPlays(field)).plays.length
  const batter = (await field.readOffense()).batter!.id
  await recorded(ctx, field, 'double-play-643', async () => {
    await chooseDoublePlay(field, '6-4-3')
    await field.shown(/45° Fly Ball/)
    await field.m.takeScreenshot({
      path: ctx.artifact('ground-trajectory-history.png')
    })
    await ctx.checkpoint('pending-trajectory', {
      expect: [
        { text: '45° Fly Ball' },
        { text: field.web ? 'Play changed' : 'Undo Double Play 6-4-3' }
      ],
      readBack: async () => {
        if (!field.web) {
          // The native Undo button exposes the play's command as its label.
          // Read the history description actually drawn inside that button.
          const [{ lines }] = screenshotText([
            ctx.artifact('ground-trajectory-history.png')
          ])
          expect(lines.join(' ')).to.match(/Play changed/i)
        }
        // Opening the menu can finalize the seed walk. No runner or batter
        // can be retired by the new play until the scorer sets its trajectory.
        const { plays } = await storedPlays(field)
        expect(
          plays
            .slice(before)
            .some(
              play =>
                play.result.eventType === DOUBLE_PLAY ||
                play.runners.some(runner => runner.movement.isOut)
            )
        ).equals(false)
      }
    })
    await dragTrajectory(field)
    // SS to 2B, the runner out at 2nd, 2B to 1B, the batter out: on its own.
    await waitForOuts(field, 2)
  })
  const menu = await doublePlayStored(ctx, field, before)
  writeFileSync(
    ctx.artifact('double-play-menu.json'),
    JSON.stringify(menu, null, 1)
  )
  await ctx.checkpoint('relayed', {
    expect: [{ text: 'Ball' }],
    readBack: async () => {
      expect(await outsShown(field)).equals(2)
      expect(await field.showing('Time to edit play')).equals(false)
      expect((await field.readOffense()).batter!.id).not.equals(batter)
      if (field.web)
        for (const base of [1, 2, 3])
          expect(await runnerDrawn(field, base), `runner on ${base}`).equals(
            false
          )
      expect(menu.result.eventType).equals('grounded_into_double_play')
      // SS assists and 2B puts out the runner from 1st; 2B assists and 1B
      // puts out the batter.
      expect(
        menu.runners.map(runner => [
          runner.details.movementReason ?? null,
          runner.movement.outNumber,
          runner.credits.map(
            credit => `${credit.credit} ${credit.position?.abbreviation}`
          )
        ])
      ).deep.equals([
        ['r_force_out', 1, ['f_assist SS', 'f_putout 2B']],
        [null, 2, ['f_assist 2B', 'f_putout 1B']]
      ])
    }
  })
  // Undo takes back the trajectory, relay and all; then the menu choice.
  expect(await undo(field)).matches(/^Undo \d+° /)
  await field.shown(/^Drag up and down for ball trajectory/)
  expect(await undo(field)).equals('Undo Double Play 6-4-3')
  await field.shown('Ball')
  await ctx.checkpoint('undone', {
    expect: [{ text: 'Ball' }],
    readBack: async () => {
      expect(await outsShown(field)).equals(0)
      if (field.web)
        expect(await runnerDrawn(field, 1), 'runner on 1st').equals(true)
      await eventually(async () => {
        const { plays } = await storedPlays(field)
        expect(plays.at(-1)?.result.eventType).not.equals(DOUBLE_PLAY)
      }, 30000)
    }
  })
  // Again, to the end.
  await chooseDoublePlay(field, '6-4-3')
  await dragTrajectory(field)
  await waitForOuts(field, 2)
  const again = await doublePlayStored(ctx, field, before)

  // The same play scored by hand, in the next half: a third out, a walk.
  await field.seed([...STRIKEOUT, ...WALK])
  await field.reopen()
  await waitForOuts(field, 0)
  const handCount = (await storedPlays(field)).plays.length
  await field.tap('Swing in Play')
  await field.tap('Batter Out')
  await field.tap('Ground Out')
  await field.shown(/^Tap or drag a player to where the ball was fielded/)

  const shortstop = (await field.field()).fielder('SS', 5)
  await field.m.dragPath({
    points: [point(shortstop), point({ x: shortstop.x, y: shortstop.y - 4 })],
    holdDuration: 100,
    duration: 500
  })
  await dragTrajectory(field)
  await field.shown(/^Tap or drag the next defender/)
  await tapFielder(field, '2B')

  await holdRunnerOut(field, 2)
  await field.shown(/^Undo Force out /, 30000)
  await tapFielder(field, '1B')

  await field.shown('Finish defensive play')
  await field.tap('Finish defensive play')
  await waitForOuts(field, 2)
  const hand = await doublePlayStored(ctx, field, handCount)
  const difference =
    JSON.stringify(normalized(again)) === JSON.stringify(normalized(hand))
      ? ''
      : `menu:  ${JSON.stringify(normalized(again))}\nhand:  ${JSON.stringify(normalized(hand))}`
  writeFileSync(
    ctx.artifact('double-play-credits.log'),
    [
      'Persisted plays read as the scorekeeper from the same game, in successive halves.',
      `GET ${ctx.stack.origin}/api/v1/games/${field.world.ids.game}/events`,
      'Menu 6-4-3, top half',
      JSON.stringify(again, null, 1),
      `GET ${ctx.stack.origin}/api/v1/games/${field.world.ids.game}/events`,
      'Hand-scored 6-4-3, bottom half',
      JSON.stringify(hand, null, 1),
      'Normalized result, runner movements, out numbers and credits by position',
      JSON.stringify(normalized(again)),
      JSON.stringify(normalized(hand)),
      'Difference',
      difference,
      ''
    ].join('\n')
  )
  await ctx.checkpoint('hand-scored', {
    expect: [{ text: 'Ball' }],
    readBack: async () => {
      expect(normalized(hand)).deep.equals(normalized(again))
    }
  })
}

export default defineHarness({
  id: 'scoring/runners/six-four-three',
  title: 'The 6-4-3 menu relay credits the same outs as a hand-scored relay',
  kind: 'e2e',
  covers: [
    'src/app/scoring/scoringFlow.ts',
    'src/app/scoring/doublePlay.ts',
    'src/app/scoring/scoringMachine.ts',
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
  scenarios: { 'six-four-three': sixFourThree }
})
