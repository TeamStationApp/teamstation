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
 * The iPhone app's scoring menus at the largest text size, where their rows
 * are too tall to fit and the lists scroll. A swipe chooses nothing: not one
 * that scrolls the list, and not one more once the list is at its end, where
 * iOS starts no scroll and the finger stays on one row all the way. A tap on
 * a row still chooses it, and so does one press dragged from the button,
 * straight to a row or held at a list's foot until the last row comes up: the
 * submenu's, the outcomes' own and More's.
 */

const LARGEST = 'accessibilityExtraExtraExtraLarge'
const TEXT_SIZE = { commands: ['setTextSize', 'resetTextSize'] }
const FIRST = '6-4-3'
const LAST = 'Caught out'
/** The submenu's own label; its row in the outcomes is Double Play. */
const SUBMENU = 'Double play'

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

/** Swipes the list `panel` holds until `row` moves no more. */
async function toEnd(
  field: ScoringField,
  panel: Bounds,
  row: string,
  end: 'top' | 'foot'
): Promise<void> {
  const { x, y } = centre(panel)
  const by = end === 'foot' ? -200 : 200
  let last = (await mustPlace(field, row)).y
  for (let i = 0; i < 14; i++) {
    // From row to row: this one may not choose either.
    await swipe(field, x, y - by / 2, by, 500)
    const now = (await mustPlace(field, row)).y
    if (now === last) return
    last = now
  }
  throw new Error(`${row} never came to rest`)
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
  const outcomes = await openOutcomes(field)
  const { x, y } = centre(outcomes)
  const foot = outcomes.y + outcomes.height
  // Its row, the last, is taller than the panel at this size: enough of it
  // to press will do.
  for (let i = 0; i < 14; i++) {
    if ((await mustPlace(field, 'Double Play')).y < foot - 120) break
    await swipe(field, x, y + 100, -200, 500)
  }
  // Lit, the row wraps its words anew and can slip from under the finger.
  for (let i = 0; i < 4; i++) {
    const row = await mustPlace(field, 'Double Play')
    await field.app.point(x, (Math.max(row.y, outcomes.y) + foot) / 2)
    await sleep(1500)
    const panel = await placeOf(field, SUBMENU)
    if (panel != null) return panel
  }
  throw new Error('Double Play did not open its submenu')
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
  from: string
  by: number
  duration: number
  /** How far the row moved under the finger. */
  scrolled: number
  scored: string[]
  /** Whether the menu it was made in is still up. */
  open: boolean
}

async function swipeAtEnds(ctx: HarnessContext): Promise<void> {
  const field = await openScoringField(ctx, [...WALK, ...WALK, ...WALK])
  const { m } = field
  const swipes: Swiped[] = []
  const chosen: Record<string, string[]> = {}
  const save = (): void => {
    writeFileSync(
      ctx.artifact('swipes.json'),
      JSON.stringify({ swipes, chosen }, null, 1)
    )
  }
  /** Swipes on `row`, in a menu that is up, and notes what came of it. */
  const swipeOn = async (
    name: string,
    row: string,
    menu: string,
    from: number,
    by: number,
    duration: number
  ): Promise<Swiped> => {
    const before = await mustPlace(field, row)
    await recordScreen(m, ctx.runDir, name, async () => {
      await swipe(field, centre(before).x, from, by, duration)
    })
    const after = await placeOf(field, row)
    const swiped: Swiped = {
      from: row,
      by,
      duration,
      scrolled: (after?.y ?? NaN) - before.y,
      scored: await scored(field),
      open: await field.showing(menu)
    }
    swipes.push(swiped)
    save()
    return swiped
  }

  /** One press through `points`, and what it chose. */
  const press = async (
    name: string,
    points: Array<{ x: number; y: number }>,
    duration: number
  ): Promise<void> => {
    await recordScreen(m, ctx.runDir, name, async () => {
      await m.dragPath({
        points: points.map(pointOf),
        holdDuration: 100,
        duration
      })
    })
    await sleep(2500)
    chosen[name] = await scored(field)
    save()
    await startOver(field)
  }
  /** To and fro near a foot: the time is shared out by distance. */
  const heldAt = (x: number, y: number): Array<{ x: number; y: number }> =>
    Array.from({ length: 26 }, (_, i) => ({
      x: x + (i % 2 === 0 ? -50 : 50),
      y
    }))
  /** Up off a button into the menu that opens over it. */
  const upFrom = (button: Bounds): Array<{ x: number; y: number }> => {
    const { x } = centre(button)
    return [
      { x, y: button.y + 30 },
      { x, y: button.y - 30 }
    ]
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

    // Mid-list the swipe scrolls it.
    let panel = await openSubmenu(field)
    const foot = panel.y + panel.height
    await swipeOn('mid-list', FIRST, SUBMENU, centre(panel).y, -60, 300)

    // At its foot, 60 to 150 points more, all on the last row.
    for (const [by, duration] of [
      [-60, 300],
      [-150, 300],
      [-150, 700]
    ]) {
      await toEnd(field, panel, LAST, 'foot')
      const name = `foot${by}-${duration}`
      const { open } = await swipeOn(
        name,
        LAST,
        SUBMENU,
        foot - 30,
        by,
        duration
      )
      if (!open) {
        await startOver(field)
        panel = await openSubmenu(field)
      }
    }
    await toEnd(field, panel, FIRST, 'top')
    await swipeOn('top', FIRST, SUBMENU, panel.y + 30, 100, 300)
    await m.takeScreenshot({ path: ctx.artifact('after-swipes.png') })

    // A tap still chooses, at the list's end.
    await startOver(field)
    panel = await openSubmenu(field)
    await toEnd(field, panel, LAST, 'foot')
    await field.app.point(centre(panel).x, foot - 60)
    await sleep(2500)
    chosen.tap = await scored(field)
    save()
    await startOver(field)

    // One press from the button: a drag lists Double Play at the top.
    const button = await mustPlace(field, 'Swing in Play')
    const x = centre(panel).x
    const bx = centre(button).x
    const over = panel.y + 90
    const into = [
      ...upFrom(button),
      { x: bx, y: over },
      { x: bx - 3, y: over + 1 },
      { x, y: over + 1 }
    ]
    await press('one-press', [...into, { x: x - 12, y: over + 1 }], 4000)
    await press('held-press', [...into, ...heldAt(x, foot - 15)], 9000)

    // The outcomes and More are lists of the same rows.
    const outcomes = await openOutcomes(field)
    // Double Play's row fills the panel here: any swipe starts and ends on it.
    for (let i = 0; i < 6; i++)
      await swipe(field, bx, centre(outcomes).y + 100, -200, 300)
    await swipeOn(
      'outcomes-foot',
      'Double Play',
      'Swing in Play outcomes',
      outcomes.y + outcomes.height - 30,
      -100,
      300
    )
    const opened = await field.showing(SUBMENU)
    await startOver(field)
    await field.tap('More')
    await sleep(1200)
    const more = await mustPlace(field, 'More scoring actions')
    const moreButton = await mustPlace(field, 'More')
    // More's last row, with no strikes on the batter.
    const lowest = "Catcher's Interference"
    await toEnd(field, more, lowest, 'foot')
    await swipeOn(
      'more-foot',
      lowest,
      'More scoring actions',
      more.y + more.height - 30,
      -100,
      300
    )

    // Held at the foot of each menu's own list. A drag lists the outcomes the
    // other way up, so Batter Out comes up last: only then is there a submenu
    // beside it, to be held at its own foot in turn.
    await startOver(field)
    const low = outcomes.y + outcomes.height - 15
    await press(
      'held-outcomes',
      [
        ...upFrom(button),
        ...heldAt(centre(outcomes).x, low),
        ...heldAt(x, low)
      ],
      16000
    )
    await press(
      'held-more',
      [
        ...upFrom(moreButton),
        ...heldAt(centre(more).x, more.y + more.height - 15)
      ],
      9000
    )

    await ctx.checkpoint('chosen-by-tap-alone', {
      readBack: async () => {
        const [mid, ...ends] = swipes
        expect(mid.scrolled, 'mid-list the list moves').lessThan(-20)
        for (const { from, by, scrolled } of ends)
          // Double Play's row changes height while it is lit.
          if (from !== 'Double Play')
            expect(scrolled, `${from} at its end, by ${by}`).equals(0)
        for (const swiped of swipes) {
          const { from, by, duration } = swiped
          const what = `${from}, ${by} points in ${duration} ms`
          expect(swiped.scored, what).deep.equals([])
          expect(swiped.open, `${what}: the menu stays up`).equals(true)
        }
        expect(opened, 'the swipe on Double Play opened it').equals(false)
        expect(chosen).deep.equals({
          tap: ['Undo Double Play: caught out'],
          'one-press': ['Undo Double Play 6-4-3'],
          'held-press': ['Undo Double Play: caught out'],
          'held-outcomes': ['Undo Batter Interference'],
          'held-more': ["Undo Catcher's Interference"]
        })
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
    'At the largest text size a swipe in a scoring menu chooses nothing, at the end of its list too',
  kind: 'e2e',
  covers: [
    'src/app/scoring/DropMenuView.tsx',
    'src/app/scoring/dropMenu.ts',
    'src/app/scoring/menuEdgeScroll.ts'
  ],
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
  minutes: 17,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: { 'largest-text': swipeAtEnds }
})
