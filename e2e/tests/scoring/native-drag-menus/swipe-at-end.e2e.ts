import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { masonCommand } from '../../../core/masonGap'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { recordScreen } from '../../../core/video'
import {
  type Bounds,
  centre,
  pointOf,
  sleep
} from '../../../rigs/scoring/phoneScorer'
import { windowOf } from '../../../rigs/scoring/scorerSheets'
import {
  openScoringField,
  type ScoringField,
  WALK
} from '../runners/runnerField'

/**
 * The iPhone app's scoring menus at the largest standard text size. Their
 * lists fit there, so none scrolls: iOS starts no scroll, and a finger that
 * swipes stays on one row all the way. Such a swipe chooses nothing and leaves
 * the menu up, at the top and the foot of the submenu's list and at the foot
 * of the outcomes' own and More's. A tap on a row still chooses it.
 */

/** The largest outside the accessibility sizes, which the app does not support. */
const LARGEST = 'extraExtraExtraLarge'
const TEXT_SIZE = { commands: ['setTextSize', 'resetTextSize'] }
const FIRST = '6-4-3'
const LAST = 'Caught out'
/** The submenu's own label; its row in the outcomes is Double Play. */
const SUBMENU = 'Double play'
/** How far a swipe goes, in points: too far for a tap, and within one row. */
const SWIPE = 30

/** The place of what the screen labels `label` exactly, if it is there. */
async function placeOf(
  field: ScoringField,
  label: string
): Promise<Bounds | undefined> {
  const all = (await field.app.nodes()).filter(
    node =>
      node.bounds != null &&
      [node.text, node.accessibilityText, node.id].includes(label)
  )
  return (all.filter(node => node.type === 'Button').at(-1) ?? all.at(-1))
    ?.bounds
}

async function mustPlace(field: ScoringField, label: string): Promise<Bounds> {
  const bounds = await placeOf(field, label)
  if (bounds == null) throw new Error(`${label} is not on screen`)
  return bounds
}

/** One finger, down at `y`, moved `by` and lifted, over `duration` ms. */
async function swipe(
  field: ScoringField,
  x: number,
  y: number,
  by: number,
  duration: number
): Promise<void> {
  await field.m.dragPath({
    points: [pointOf({ x, y }), pointOf({ x, y: y + by })],
    holdDuration: 30,
    duration
  })
  await sleep(1200)
}

/** What was scored: the Undo strip's words, less the seed's. */
async function scored(field: ScoringField): Promise<string[]> {
  return await field.labels(/^Undo (?!Last play$)/)
}

async function openOutcomes(field: ScoringField): Promise<Bounds> {
  await field.tap('Swing in Play')
  await field.shown('Single')
  await sleep(600)
  return await mustPlace(field, 'Swing in Play outcomes')
}

/** The Double Play submenu, opened by taps from a fresh at-bat. */
async function openSubmenu(field: ScoringField): Promise<Bounds> {
  await openOutcomes(field)
  const { x, y } = centre(await mustPlace(field, 'Double Play'))
  await field.app.point(x, y)
  await sleep(1500)
  return await mustPlace(field, SUBMENU)
}

/** Takes back whatever was scored and starts again from the at-bat. */
async function startOver(field: ScoringField): Promise<void> {
  const [undo] = await scored(field)
  if (undo != null) await field.tap(undo)
  await sleep(1500)
  if (await field.showing(/^Dismiss (outcomes|More)$/)) {
    // Low on the backdrop: every menu ends above its button.
    const window = windowOf(await field.app.nodes())!
    await field.app.point(window.width / 2, window.height - 60)
    await sleep(800)
  }
  await field.reopen()
}

interface Swiped {
  name: string
  /** Whether the finger went down and up on the one row. */
  onRow: boolean
  /** How far below its panel the row ends: none, where the list fits. */
  below: number
  scored: string[]
  /** Whether the menu it was made in is still up. */
  open: boolean
}

async function swipeInMenus(ctx: HarnessContext): Promise<void> {
  const field = await openScoringField(ctx, [...WALK, ...WALK, ...WALK])
  const { m } = field
  const swipes: Swiped[] = []
  let tapped: string[] = []
  const save = (): void => {
    writeFileSync(
      ctx.artifact('swipes.json'),
      JSON.stringify({ swipes, tapped }, null, 1)
    )
  }
  /**
   * Swipes along `row` of `menu`, which is up, and notes what came of it: up
   * from its foot, or down from its top.
   */
  const swipeOn = async (
    name: string,
    row: string,
    menu: string,
    way: 'up' | 'down',
    duration: number
  ): Promise<void> => {
    const panel = await mustPlace(field, menu)
    const { x, y, width, height } = await mustPlace(field, row)
    const [from, by] = way === 'up' ? [y + height - 6, -SWIPE] : [y + 6, SWIPE]
    await recordScreen(m, ctx.runDir, name, async () => {
      await swipe(field, x + width / 2, from, by, duration)
    })
    swipes.push({
      name,
      onRow: height >= SWIPE + 12,
      below: Math.max(0, y + height - (panel.y + panel.height)),
      scored: await scored(field),
      open: await field.showing(menu)
    })
    save()
  }

  try {
    const set = await masonCommand(
      'text-size',
      TEXT_SIZE,
      async () =>
        await m.setTextSize({
          size: LARGEST,
          appId: ctx.app('teamstation-ios')
        })
    )
    writeFileSync(ctx.artifact('text-size.json'), JSON.stringify(set, null, 1))
    await field.reopen()

    for (const [name, row, way, duration] of [
      ['foot-300', LAST, 'up', 300],
      ['foot-700', LAST, 'up', 700],
      ['top-300', FIRST, 'down', 300]
    ] as const) {
      await openSubmenu(field)
      await swipeOn(name, row, SUBMENU, way, duration)
      await startOver(field)
    }

    // A tap still chooses.
    await openSubmenu(field)
    const { x, y } = centre(await mustPlace(field, LAST))
    await field.app.point(x, y)
    await sleep(2500)
    tapped = await scored(field)
    save()
    await startOver(field)

    // The outcomes and More are lists of the same rows.
    await openOutcomes(field)
    await swipeOn(
      'outcomes-foot',
      'Double Play',
      'Swing in Play outcomes',
      'up',
      300
    )
    const opened = await field.showing(SUBMENU)
    await startOver(field)
    await field.tap('More')
    await sleep(1200)
    // More's last row, with no strikes on the batter.
    await swipeOn(
      'more-foot',
      "Catcher's Interference",
      'More scoring actions',
      'up',
      300
    )
    await m.takeScreenshot({ path: ctx.artifact('after-swipes.png') })

    await ctx.checkpoint('chosen-by-tap-alone', {
      readBack: async () => {
        for (const { name, onRow, below, scored, open } of swipes) {
          expect(onRow, `${name}: the finger stays on its row`).equals(true)
          expect(below, `${name}: the list fits its panel`).lessThan(2)
          expect(scored, name).deep.equals([])
          expect(open, `${name}: the menu stays up`).equals(true)
        }
        expect(opened, 'the swipe on Double Play opened it').equals(false)
        expect(tapped).deep.equals(['Undo Double Play: caught out'])
      }
    })
  } catch (error) {
    // Before the text size is put back, which relaunches the app.
    await m.takeScreenshot({ path: ctx.artifact('failed-at.png') })
    throw error
  } finally {
    const reset = await masonCommand(
      'text-size',
      TEXT_SIZE,
      async () => await m.resetTextSize()
    )
    writeFileSync(
      ctx.artifact('text-size-reset.json'),
      JSON.stringify(reset, null, 1)
    )
  }
}

export default defineHarness({
  id: 'scoring/native-drag-menus/swipe-at-end',
  title:
    'At the largest standard text size a swipe along a row of a scoring menu chooses nothing',
  kind: 'e2e',
  covers: ['src/app/scoring/DropMenuView.tsx', 'src/app/scoring/dropMenu.ts'],
  stack: 'isolated',
  fixtures: ['coach-game'],
  exclusive: false,
  surfaces: {
    // The scoring screen draws in 3D (gpu): a physical phone. Mason sets the
    // text size on iOS alone.
    'ios-app': {
      devices: [
        { role: 'phone', needs: ['ios-phone', 'gpu'], simulator: 'never' }
      ]
    }
  },
  services: [],
  apps: ['teamstation-ios'],
  secrets: [],
  costUsd: 0,
  minutes: 10,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: { 'largest-text': swipeInMenus }
})
