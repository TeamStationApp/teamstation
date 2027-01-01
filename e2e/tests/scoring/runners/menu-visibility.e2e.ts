import { expect } from 'chai'

import type { HarnessContext } from '../../../core/spec'
import { defineHarness } from '../../../core/spec'
import { frames, videoSize } from '../../../core/video'
import { settledScript } from '../../../rigs/scoring/port/controls-and-layout-a'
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
import { plateOf, recorded, smoothly } from './runnerObservations'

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
  const { m } = field
  const page = field.page!
  // Once nothing moves it: the menu's rows grow into place.
  const centre = async (label: string): Promise<Point> => {
    const css = `[aria-label="${label}"]`
    await page.waitForFunction(settledScript(css))
    return (await page.evaluate(
      `(() => { const r = document.querySelector('${css}').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`
    )) as Point
  }
  // Mason holds the pointer at whole pixels.
  const at = ({ x, y }: Point): Point => ({
    x: Math.round(x),
    y: Math.round(y)
  })
  const swing = await centre('Swing in Play')
  await m.pointerDown(at(swing))
  await m.pointerMove({ ...at({ x: swing.x, y: swing.y - 60 }), steps: 6 })
  await field.shown('Single')
  await menuStands(field, 'Single')
  await field.m.takeScreenshot({ path: ctx.artifact('swing-dragged-open.png') })
  await field.shown('Double Play')
  const row = await centre('Double Play')
  await m.pointerMove({ ...at(row), steps: 12 })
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
  await m.pointerUp()
  await field.shown('Ball')
  expect(
    await field.showing('Undo Double Play 6-4-3'),
    'nothing chosen'
  ).equals(false)
}
/**
 * On the web, chooses `row` and follows the menu's panels frame by frame
 * until they have gone: each stays where it stood, inside the controls lifted
 * above the compact toast that asks for the trajectory.
 */
async function leavesAboveToast(
  field: ScoringField,
  row: string
): Promise<void> {
  const seen = (await field.page!.evaluate(`(async () => {
    const panels = [...document.querySelectorAll('[role="menu"]')]
    const place = node => { const r = node.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].join() }
    const lifted = node => {
      for (let at = node.parentElement; at != null; at = at.parentElement)
        if (getComputedStyle(at).zIndex === '2') return true
      return false
    }
    const before = panels.map(place)
    const frames = []
    document.querySelector('[data-outcome="${row}"]').click()
    for (let count = 0; count < 120; count++) {
      await new Promise(resolve => requestAnimationFrame(resolve))
      const drawn = panels.filter(node => node.isConnected)
      if (drawn.length === 0) return { gone: true, frames }
      frames.push({
        toast: document.body.innerText.includes('Drag up and down for ball trajectory.'),
        still: drawn.every(node => place(node) === before[panels.indexOf(node)]),
        lifted: drawn.every(lifted)
      })
    }
    return { gone: false, frames }
  })()`)) as {
    gone: boolean
    frames: Array<{ toast: boolean; still: boolean; lifted: boolean }>
  }
  expect(seen.gone, 'the panels left').equals(true)
  expect(
    seen.frames.some(frame => frame.toast),
    'the toast shows while they leave'
  ).equals(true)
  expect(
    seen.frames.every(frame => frame.still),
    'the panels stay in place'
  ).equals(true)
  expect(
    seen.frames.every(frame => frame.lifted),
    'the panels stay above the toast'
  ).equals(true)
}

/**
 * In a phone's recording of a menu opening and closing over `area`, how many
 * frames show its panel part-way in, and part-way out.
 */
async function partWay(
  file: string,
  screen: { width: number },
  area: { x: number; y: number; width: number; height: number }
): Promise<{ opening: number; closing: number }> {
  const scale = videoSize(file).width / screen.width
  const even = (value: number): number => Math.floor((value * scale) / 2) * 2
  const strips = await frames(file, {
    x: even(area.x),
    y: even(area.y),
    width: even(area.width),
    height: even(area.height)
  })
  const [closed] = strips
  const away = strips.map(({ data }) => {
    let sum = 0
    for (let at = 0; at < data.length; at++)
      sum += Math.abs(data[at] - closed.data[at])
    return sum / data.length
  })
  const open = Math.max(...away)
  const isOpen = (value: number): boolean => value >= 0.85 * open
  const between = away.map(value => value > 0.15 * open && !isOpen(value))
  const first = away.findIndex(isOpen)
  const last = away.length - 1 - [...away].reverse().findIndex(isOpen)
  return {
    opening: between.slice(0, first).filter(Boolean).length,
    closing: between.slice(last).filter(Boolean).length
  }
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

  // A walk behind him: 1st and 2nd occupied, so 5-4 joins the ground plays.
  await field.seed(WALK)
  await field.reopen()
  await field.shown('Ball')
  expect(await openDoublePlays(field), 'Double Play').equals(true)
  await field.m.takeScreenshot({ path: ctx.artifact('menu-two-on.png') })
  await ctx.checkpoint('runners-on-first-and-second', {
    expect: [{ text: '5-4' }, { text: 'Caught out' }],
    readBack: async () => {
      expect(await rowsShown(field)).deep.equals([
        ...GROUND,
        '5-4',
        'Caught out'
      ])
    }
  })
  await dismissOutcomes(field)

  // Another: the bases loaded, so 1-2-3 joins them too.
  await field.seed(WALK)
  await field.reopen()
  await field.shown('Ball')
  const { file } = await recorded(ctx, field, 'menu-opening', async () => {
    for (const [row, shows] of [
      ['Swing in Play', 'Double Play'],
      ['Double Play', 'Caught out'],
      ['Batter Out', 'Ball Caught'],
      ['Double Play', 'Caught out']
    ]) {
      await field.tap(row)
      await field.shown(shows)
    }
    // Chosen, both leave as the trajectory's toast comes.
    if (field.web) await leavesAboveToast(field, '5-4')
    else await field.tap('5-4')
    await field.shown('Drag up and down for ball trajectory.')
  })
  await field.tap('Undo Double Play 5-4')
  await field.shown('Ball')
  if (!field.web) {
    await field.tap('Swing in Play')
    const rows = await Promise.all(
      ['Single', 'Error'].map(async label => await field.app.find(label))
    )
    const [top, foot] = rows.map(node => node!.bounds!)
    const { rect } = await field.field()
    const shown = await partWay(
      file,
      { width: rect.width },
      { ...top, height: foot.y + foot.height - top.y }
    )
    expect(shown.opening, 'frames part-way open').at.least(1)
    expect(shown.closing, 'frames part-way closed').at.least(1)
    await dismissOutcomes(field)
  }
  expect(await openDoublePlays(field), 'Double Play').equals(true)
  await field.m.takeScreenshot({ path: ctx.artifact('menu-loaded.png') })
  await ctx.checkpoint('bases-loaded', {
    expect: [{ text: '1-2-3' }, { text: '5-4' }],
    readBack: async () => {
      expect(await rowsShown(field)).deep.equals([
        ...GROUND,
        '1-2-3',
        '5-4',
        'Caught out'
      ])
    }
  })
  await smoothly(ctx, field, 'menu closes', 'Double Play', async () => {
    await dismissOutcomes(field)
  })
  for (const [label, row, shows] of [
    ['outcomes open', 'Swing in Play', 'Double Play'],
    ['double plays open', 'Double Play', 'Caught out'],
    ['batter out takes over', 'Batter Out', 'Ball Caught'],
    ['double plays take over', 'Double Play', 'Caught out']
  ])
    await smoothly(ctx, field, label, shows, async () => {
      await field.tap(row)
      await field.shown(shows)
    })
  await dismissOutcomes(field)

  // Two outs: no Double Play.
  await field.seed([...STRIKEOUT, ...STRIKEOUT])
  await field.reopen()
  await field.shown('Ball')
  // The last strikeout leaves the runners to confirm where they stand.

  if ((await field.labels(/^Finish at-bat$/)).length > 0)
    await field.tap('Finish at-bat')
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
    'src/app/scoring/ScoringMenuPanel.tsx',
    'src/app/scoring/ScoringMenuAppearance.tsx',
    'src/app/components/BaseDiamond.tsx',
    'src/app/scoring/dropMenu.ts',
    'src/app/scoring/DropMenuView.tsx',
    'src/app/components/GrowPresence.tsx',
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
  minutes: 15,
  guards: [],
  faults: ['api-500', 'hidden-element'],
  manual: false,
  sendsNoMail: true,
  scenarios: { 'menu-visibility': menuVisibility }
})
