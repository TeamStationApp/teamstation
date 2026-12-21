import { expect } from 'chai'

import type { HarnessContext } from '../../../core/spec'
import { defineHarness } from '../../../core/spec'
import {
  dismissOutcomes,
  GROUND,
  menuStands,
  openDoublePlays,
  rowsShown,
  stealSecond,
  STRIKEOUT,
  subtextShown
} from './doublePlayScenarios'
import { openScoringField, type ScoringField, WALK } from './runnerField'
import { plateOf } from './runnerObservations'

interface Point {
  x: number
  y: number
}

/**
 * On the web, Swing in Play dragged open: its rows turn over, nearest the
 * pointer first, so Double Play heads them, and holding on it opens its
 * submenu. Let go on Double Play itself, nothing is chosen.
 */
async function draggedOpen(
  ctx: HarnessContext,
  field: ScoringField
): Promise<void> {
  const page = field.app.web!.page
  const centre = async (label: string): Promise<Point> =>
    (await page.evaluate(
      `(() => { const r = document.querySelector('[aria-label="${label}"]').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`
    )) as Point
  const swing = await centre('Swing in Play')
  await page.mouse.move(swing.x, swing.y)
  await page.mouse.down()
  await page.mouse.move(swing.x, swing.y - 60, { steps: 6 })
  await field.shown('Single')
  await menuStands(field, 'Single')
  await field.m.takeScreenshot({ path: ctx.artifact('swing-dragged-open.png') })
  await field.shown('Double Play')
  const row = await centre('Double Play')
  await page.mouse.move(row.x, row.y, { steps: 12 })
  await field.shown('Caught out')
  await menuStands(field, 'Caught out')
  await field.m.takeScreenshot({
    path: ctx.artifact('swing-dragged-open-double-play.png')
  })
  const order = (await page.evaluate(
    `[...document.querySelector('[aria-label="Swing in Play outcomes"]').querySelectorAll('[data-outcome]')].map(n => n.getAttribute('aria-label'))`
  )) as string[]
  await ctx.checkpoint('dragged-open', {
    expect: [{ text: 'Double Play' }, { text: 'Caught out' }],
    readBack: async () => {
      expect(order[0], 'the top row in a drag').equals('Double Play')
      expect(order.at(-1), 'the row nearest the pointer').equals('Batter Out')
    }
  })
  await page.mouse.up()
  await field.shown('Ball')
  expect(
    await field.showing('Undo Double Play 6-4-3'),
    'nothing chosen'
  ).equals(false)
}
async function menuVisibility(ctx: HarnessContext): Promise<void> {
  const field = await openScoringField(ctx, [])
  await field.shown('Ball')
  // Bases empty: no Double Play.
  await field.tap('Swing in Play')
  await field.shown('Single')
  await menuStands(field, 'Single')

  await ctx.checkpoint('bases-empty', {
    expect: [{ text: 'Single' }],
    readBack: async () => {
      expect(await field.showing('Double Play'), 'Double Play').equals(false)
    }
  })
  await dismissOutcomes(field)

  // A runner on 1st: all seven rows, to the left of the menu.
  await field.seed(WALK)
  await field.reopen()
  await field.shown('Ball')
  if (field.web) await draggedOpen(ctx, field)
  await field.tap('Swing in Play')
  await field.shown('Single')
  await menuStands(field, 'Single')
  await field.m.takeScreenshot({ path: ctx.artifact('swing-tapped-open.png') })

  if (await field.showing('Double Play')) {
    await field.tap('Double Play')
    await field.shown('Caught out')
    await menuStands(field, 'Caught out')
  }
  await field.m.takeScreenshot({ path: ctx.artifact('swing-menu.png') })
  await ctx.checkpoint('runner-on-first', {
    golden: {},
    expect: [{ text: 'Double Play' }, { text: 'Caught out' }],
    readBack: async () => {
      expect(await rowsShown(field)).deep.equals([...GROUND, 'Caught out'])
      expect(
        await subtextShown(field, ctx.artifact('swing-menu.png')),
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
  await dismissOutcomes(field)

  // Two outs: no Double Play.
  await field.seed([...STRIKEOUT, ...STRIKEOUT])
  await field.reopen()
  await field.shown('Ball')
  // The last strikeout leaves the runner on 2nd to confirm where he stands.

  if (await field.showing('Finish at-bat')) await field.tap('Finish at-bat')
  await field.tap('Swing in Play')
  await field.shown('Single')
  await menuStands(field, 'Single')

  await ctx.checkpoint('two-outs', {
    expect: [{ text: 'Single' }],
    readBack: async () => {
      expect(await field.showing('Double Play'), 'Double Play').equals(false)
    }
  })
  await dismissOutcomes(field)
}

export default defineHarness({
  id: 'scoring/runners/menu-visibility',
  title: 'The bases and outs determine which double plays Swing in Play offers',
  kind: 'e2e',
  covers: [
    'src/app/scoring/OutcomePicker*.tsx',
    'src/app/scoring/ScoringMenuAppearance.tsx',
    'src/app/components/BaseDiamond.tsx',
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
