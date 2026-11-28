import { expect } from 'chai'

import type { HarnessContext } from '../../../core/spec'
import { defineHarness } from '../../../core/spec'
import {
  dismissMore,
  GROUND,
  openDoublePlays,
  rowsShown,
  stealSecond,
  STRIKEOUT,
  subtextShown
} from './doublePlayScenarios'
import { openScoringField, WALK } from './runnerField'
import { plateOf } from './runnerObservations'
async function menuVisibility(ctx: HarnessContext): Promise<void> {
  const field = await openScoringField(ctx, [])
  await field.shown('Ball')
  // Bases empty: no Double Play.
  await field.tap('More')
  await field.shown('Hit by Pitch')

  await ctx.checkpoint('bases-empty', {
    expect: [{ text: 'Hit by Pitch' }],
    readBack: async () => {
      expect(await field.showing('Double Play'), 'Double Play').equals(false)
    }
  })
  await dismissMore(field)

  // A runner on 1st: all seven rows, to the right of the menu.
  await field.seed(WALK)
  await field.reopen()
  await field.shown('Ball')
  await field.tap('More')
  await field.shown('Hit by Pitch')

  if (await field.showing('Double Play')) {
    await field.tap('Double Play')
    await field.shown('Caught out')
  }
  await field.m.takeScreenshot({ path: ctx.artifact('more-menu.png') })
  await ctx.checkpoint('runner-on-first', {
    golden: {},
    expect: [{ text: 'Double Play' }, { text: 'Caught out' }],
    readBack: async () => {
      expect(await rowsShown(field)).deep.equals([...GROUND, 'Caught out'])
      expect(
        await subtextShown(field, ctx.artifact('more-menu.png')),
        'Did not tag'
      ).equals(true)
    }
  })
  // 6-4-3: the shortstop, where he stands, holds the ball for the trajectory.
  const shortstop = field.web ? await plateOf(field, 'SS') : null
  await field.tap('6-4-3')
  await field.shown('Drag up and down for ball trajectory.')

  await field.m.takeScreenshot({
    path: ctx.artifact('double-play-trajectory.png')
  })
  await ctx.checkpoint('trajectory', {
    expect: [{ text: 'Drag up and down for ball trajectory.' }],
    readBack: async () => {
      expect(await field.labels(/^Undo /)).deep.equals([
        'Undo Double Play 6-4-3'
      ])
      if (field.web) {
        expect(shortstop, 'the shortstop’s plate').not.equals(null)
        const now = await plateOf(field, 'SS')
        expect(now, 'the shortstop’s plate now').not.equals(null)
        expect(
          Math.hypot(now!.x - shortstop!.x, now!.y - shortstop!.y),
          'the shortstop moved'
        ).lessThan(4)
      }
    }
  })
  await field.tap('Undo Double Play 6-4-3')
  await field.shown('Ball')

  // The runner stole 2nd: only Caught out.
  await field.seed(stealSecond)
  await field.reopen()
  await field.shown('Ball')
  const second = await openDoublePlays(field)
  await ctx.checkpoint('runner-on-second', {
    expect: [{ text: 'Caught out' }],
    readBack: async () => {
      expect(second, 'Double Play').equals(true)
      expect(await rowsShown(field)).deep.equals(['Caught out'])
    }
  })
  await dismissMore(field)

  // Two outs: no Double Play.
  await field.seed([...STRIKEOUT, ...STRIKEOUT])
  await field.reopen()
  await field.shown('Ball')
  // The last strikeout leaves the runner on 2nd to confirm where he stands.

  if (await field.showing('Finish at-bat')) await field.tap('Finish at-bat')
  await field.tap('More')
  await field.shown('Hit by Pitch')

  await ctx.checkpoint('two-outs', {
    expect: [{ text: 'Hit by Pitch' }],
    readBack: async () => {
      expect(await field.showing('Double Play'), 'Double Play').equals(false)
    }
  })
  await dismissMore(field)
}

export default defineHarness({
  id: 'scoring/runners/menu-visibility',
  title: 'The bases and outs determine which double plays More offers',
  kind: 'e2e',
  covers: [
    'src/app/scoring/MoreMenu*.tsx',
    'src/app/scoring/dropMenu.ts',
    'src/app/scoring/DropMenuView.tsx',
    'src/app/scoring/moreActions.ts',
    'src/app/scoring/doublePlay.ts'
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
  scenarios: { 'menu-visibility': menuVisibility }
})
