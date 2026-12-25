import { expect } from 'chai'

import { eventually } from '../../../core/readback'
import {
  defineHarness,
  type HarnessContext,
  type HarnessScenario
} from '../../../core/spec'
import { recordScreen } from '../../../core/video'
import type { Bounds, Node } from '../../../rigs/scoring/phoneScorer'
import {
  openScoringField,
  type ScoringField,
  WALK
} from '../runners/runnerField'

/**
 * The phone app's scoring menus under one press: the finger goes down on
 * More, or on Swing in Play, is dragged up into the menu that opens under
 * it, onto the row that opens a submenu, then diagonally across the menu's
 * other rows into that submenu, and lets go on an option there. The release
 * chooses it: More's Put Batter on Base puts the batter on the base
 * (its Undo strip shows), Swing in Play's Batter Out asks where the ball
 * was fielded, and its Double Play, with a runner on 1st, starts the
 * double play chosen. Each stroke is one Mason `dragPath`, never a tap, and
 * the screen is recorded around it.
 */

interface Point {
  x: number
  y: number
}

const middle = (b: Bounds): Point => ({
  x: b.x + b.width / 2,
  y: b.y + b.height / 2
})

const at = ({ x, y }: Point): string => `${Math.round(x)},${Math.round(y)}`

/** The bounds of the control or row the screen labels `label`, now. */
/** Where `label` is drawn, once two reads agree: a menu grows as it opens. */
async function boundsOf(field: ScoringField, label: string): Promise<Bounds> {
  let last: Bounds | undefined
  await eventually(async () => {
    const found: Node | undefined = await field.app.find(label)
    const before = last
    last = found?.bounds
    expect(last, `${label} on screen`).not.equals(undefined)
    expect(last, `${label} at rest`).deep.equals(before)
  }, 15000)
  return last!
}

/** Waits until the menu or row `label` has gone back into its button. */
async function closed(field: ScoringField, label: string): Promise<void> {
  await eventually(async () => {
    expect(await field.showing(label), `${label} closed`).equals(false)
  }, 5000)
}

/**
 * Closes the open menu with a tap on the backdrop above it and its
 * submenu: the backdrop fills the screen, but its centre can fall on a
 * panel, where a tap would choose instead.
 */
async function dismiss(
  field: ScoringField,
  above: number,
  label: string
): Promise<void> {
  const backdrop = await boundsOf(field, label)
  await field.app.point(
    backdrop.x + backdrop.width / 2,
    backdrop.y + (above - backdrop.y) / 2
  )
  await field.shown('Ball')
}

/**
 * Presses at `points[0]`, moves through the others and lets go at the last,
 * as one unbroken stroke, with the screen recorded as `<name>.mp4`.
 */
async function stroke(
  ctx: HarnessContext,
  field: ScoringField,
  name: string,
  points: Point[]
): Promise<void> {
  await recordScreen(field.m, ctx.runDir, name, async () => {
    await field.m.dragPath({
      points: points.map(at),
      // A short press: a long one reads as a hold before the drag.
      holdDuration: 100,
      duration: 2400
    })
  })
}

/**
 * The menu's rows on screen, top to bottom, and the vertical span they
 * fill: the panel's own edges, less its border.
 */
async function rowsOf(
  field: ScoringField,
  labels: readonly string[]
): Promise<{ rows: Map<string, Bounds>; top: number; bottom: number }> {
  const rows = new Map<string, Bounds>()
  for (const label of labels) {
    const node = await field.app.find(label)
    if (node?.bounds != null) rows.set(label, node.bounds)
  }
  const spans = [...rows.values()]
  expect(spans.length, `rows of ${labels.join(', ')}`).greaterThan(0)
  return {
    rows,
    top: Math.min(...spans.map(b => b.y)),
    bottom: Math.max(...spans.map(b => b.y + b.height))
  }
}

/**
 * More, dragged up to Put Batter on Base, then diagonally down across the
 * rows under it onto the furthest base in its submenu, released there.
 */
async function moreToBase(ctx: HarnessContext): Promise<void> {
  const field = await openScoringField(ctx, [])
  await field.shown('Ball')
  // Where the menu and its submenu draw, read from a tap first: More's
  // panel lists the same rows in the same order whether a tap or a drag
  // opened it, and the submenu opens level with its row.
  const more = middle(await boundsOf(field, 'More'))
  await field.tap('More')
  const parent = await boundsOf(field, 'Put Batter on Base')
  await field.tap('Put Batter on Base')
  await boundsOf(field, 'First')
  const bases = await rowsOf(field, ['First', 'Second', 'Third'])
  const furthest = [...bases.rows.entries()].sort(
    ([, a], [, b]) => Math.abs(b.y - parent.y) - Math.abs(a.y - parent.y)
  )[0]
  const [base, target] = furthest
  await field.m.takeScreenshot({ path: ctx.artifact('more-tapped-open.png') })
  await dismiss(field, Math.min(parent.y, bases.top), 'Dismiss More')
  await closed(field, 'Put Batter on Base')

  const row = middle(parent)
  const leaf = middle(target)
  await stroke(ctx, field, 'more-put-batter-on-base', [
    more,
    { x: more.x, y: more.y - 24 },
    { x: row.x, y: (more.y + row.y) / 2 },
    row,
    { x: row.x + 2, y: row.y },
    // Diagonally across the panel's other rows to the submenu's edge.
    {
      x: parent.x + parent.width + (target.x - parent.x - parent.width) / 2,
      y: (row.y + leaf.y) / 2
    },
    leaf
  ])

  await ctx.checkpoint('put-batter-on-base', {
    expect: [{ text: '^Undo Put Batter on Base$' }],
    readBack: async () => {
      expect(
        await field.labels(/^Undo /),
        `the release on ${base} chose it`
      ).deep.equals(['Undo Put Batter on Base'])
      await closed(field, 'Batter base')
    }
  })
  await field.tap('Undo Put Batter on Base')
  await field.shown('Ball')
}

const PRIMARY = [
  'Batter Out',
  'Single',
  'Double',
  'Triple',
  'Home Run',
  "Fielder's Choice",
  'Error'
] as const
const OUTS = [
  'Ground Out',
  'Out at First',
  'Ball Caught',
  'Batter Interference'
] as const

/**
 * Swing in Play, dragged up onto Batter Out, then diagonally up and left
 * across the rows above it into its submenu, released on Ground Out.
 */
async function swingToOut(ctx: HarnessContext): Promise<void> {
  const field = await openScoringField(ctx, [])
  await field.shown('Ball')
  // A tap lists Swing in Play's outcomes top to bottom from Batter Out; a
  // drag lists them the other way up, nearest the finger first, in the
  // same panel, and its Batter Out submenu then rests on the panel's foot.
  // Both are read from a tap and turned over.
  const swing = middle(await boundsOf(field, 'Swing in Play'))
  await field.tap('Swing in Play')
  await boundsOf(field, 'Batter Out')
  const panel = await rowsOf(field, PRIMARY)
  await field.tap('Batter Out')
  await boundsOf(field, 'Ground Out')
  const outs = await rowsOf(field, OUTS)
  await field.m.takeScreenshot({ path: ctx.artifact('swing-tapped-open.png') })
  await dismiss(field, Math.min(panel.top, outs.top), 'Dismiss outcomes')

  const tapped = panel.rows.get('Batter Out')!
  const parent = middle(tapped)
  const turned = { x: parent.x, y: panel.top + panel.bottom - parent.y }
  const ground = middle(outs.rows.get('Ground Out')!)
  const leaf = { x: ground.x, y: ground.y + (panel.bottom - outs.bottom) }
  await stroke(ctx, field, 'swing-batter-out', [
    swing,
    { x: swing.x, y: swing.y - 24 },
    { x: turned.x, y: (swing.y + turned.y) / 2 },
    turned,
    { x: turned.x - 2, y: turned.y },
    // Diagonally up and left across the rows above Batter Out.
    {
      x: tapped.x - (tapped.x - leaf.x) / 4,
      y: turned.y - (turned.y - leaf.y) / 3
    },
    leaf
  ])

  const prompt = /^Tap or drag a player to where the ball was fielded/
  await field.shown(prompt)
  await ctx.checkpoint('ground-out', {
    expect: [{ text: prompt.source }],
    readBack: async () => {
      await closed(field, 'Batter Out options')
      await closed(field, 'Swing in Play outcomes')
    }
  })
}

const GROUND = ['6-4-3', '4-6-3', '5-4-3', '3-6-3', '1-6-3', '1-4-3'] as const

/**
 * A runner on 1st: Swing in Play, dragged up through its outcomes onto
 * Double Play, at their top in a drag, then left into its submenu, released
 * on 6-4-3. The double play starts: its fielder holds the ball for the
 * trajectory to be dragged, and Undo takes back Double Play 6-4-3.
 */
async function swingToDoublePlay(ctx: HarnessContext): Promise<void> {
  const field = await openScoringField(ctx, WALK)
  await field.shown('Ball')
  // A tap lists Double Play last, after Error, its submenu resting on the
  // panel's foot; a drag lists it first, its submenu level with it unless
  // that would run below the panel. Both are read from a tap and turned.
  const swing = middle(await boundsOf(field, 'Swing in Play'))
  await field.tap('Swing in Play')
  await field.shown('Single')
  await field.m.takeScreenshot({
    path: ctx.artifact('swing-tapped-open-runner-on-first.png')
  })
  await boundsOf(field, 'Double Play')
  const panel = await rowsOf(field, [...PRIMARY, 'Double Play'])
  await field.tap('Double Play')
  await boundsOf(field, '6-4-3')
  const plays = await rowsOf(field, [...GROUND, 'Caught out'])
  await field.m.takeScreenshot({
    path: ctx.artifact('swing-double-play-tapped-open.png')
  })
  await dismiss(field, Math.min(panel.top, plays.top), 'Dismiss outcomes')

  const tapped = panel.rows.get('Double Play')!
  const turnedTop = panel.top + panel.bottom - (tapped.y + tapped.height)
  const turned = {
    x: tapped.x + tapped.width / 2,
    y: turnedTop + tapped.height / 2
  }
  // The submenu's top in a drag: level with the row, but not below the
  // panel's foot, where the tap left it.
  const shift = Math.min(turnedTop, plays.top) - plays.top
  const row = middle(plays.rows.get('6-4-3')!)
  const leaf = { x: row.x, y: row.y + shift }
  await stroke(ctx, field, 'swing-double-play', [
    swing,
    { x: swing.x, y: swing.y - 24 },
    { x: turned.x, y: (swing.y + turned.y) / 2 },
    turned,
    { x: turned.x - 2, y: turned.y },
    // Left, and a little down, into the submenu.
    {
      x: tapped.x - (tapped.x - leaf.x) / 3,
      y: turned.y + (leaf.y - turned.y) / 3
    },
    leaf
  ])

  const trajectory = 'Drag up and down for ball trajectory.'
  await field.shown(trajectory)
  await ctx.checkpoint('double-play-643', {
    expect: [{ text: trajectory }, { text: 'Undo Double Play 6-4-3' }],
    readBack: async () => {
      await closed(field, 'Double play')
      await closed(field, 'Swing in Play outcomes')
    }
  })
  await field.tap('Undo Double Play 6-4-3')
  await field.shown('Ball')
}

const scenarios: Record<string, HarnessScenario> = {
  'more-put-batter-on-base': moreToBase,
  'swing-batter-out': swingToOut,
  'swing-double-play': swingToDoublePlay
}

export default defineHarness({
  id: 'scoring/native-drag-menus/submenu-one-drag',
  title:
    'One press dragged through More or Swing in Play and into a submenu chooses where it is let go',
  kind: 'e2e',
  covers: [
    'src/app/scoring/dropMenu.ts',
    'src/app/scoring/DropMenuView.tsx',
    'src/app/scoring/menuAim.ts',
    'src/app/scoring/MoreMenu.native.tsx',
    'src/app/scoring/OutcomePicker.native.tsx',
    'src/app/scoring/doublePlay.ts'
  ],
  stack: 'isolated',
  fixtures: ['coach-game'],
  exclusive: false,
  surfaces: {
    // The scoring screen draws in 3D (gpu): a physical phone.
    'ios-app': {
      devices: [
        { role: 'phone', needs: ['ios-phone', 'gpu'], simulator: 'never' }
      ]
    },
    'android-app': {
      devices: [
        { role: 'phone', needs: ['android-phone', 'gpu'], simulator: 'never' }
      ]
    }
  },
  services: [],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 8,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios
})
