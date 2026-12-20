import { expect } from 'chai'

import { launchAppFresh } from '../../../core/cloudPhone'
import { eventually } from '../../../core/readback'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { recordScreen } from '../../../core/video'
import {
  appLink,
  openInApp,
  pointAtStack
} from '../../../rigs/app/pointAtStack'
import { proof } from '../../../rigs/league/assessmentPeople'
import {
  atRest,
  centreOf,
  motion,
  type MotionDay,
  motionDay,
  readings,
  recordMotion,
  savedAs,
  SHEET,
  sheetGone,
  sheetSettled,
  wheelNow,
  wheelOf
} from '../../../rigs/league/entryMotion'
import {
  flatten,
  type HierarchyNode,
  label
} from '../../../rigs/people/pinnedHeadLogic'
import { NARROW, signedIn, WIDE } from '../../../rigs/umpires/session'
import { until } from '../../../rigs/umpires/web'

/**
 * The wheel's on-screen step between numbers (half its logical 40-point
 * pitch, which its offset and snapping keep) and its visible width, the
 * same on every screen.
 */
const PITCH = 20
const WHEEL_WIDTH = 7 * PITCH
/** The direct entry dialog's hint for a 0 to 10 station. */
const ENTRY_HINT = '^0 – 10 · Whole numbers$'

/**
 * At one browser width: a mouse drag of Billy's Hitting wheel glides on
 * after the release, snaps to a number and saves once, while that row and
 * the list keep their height through Saving, Saved and its fade; then the
 * station header's sheet slides up, is dragged off, and leaves after a
 * rating is tapped, the station switching once it has gone. Answers the
 * wheel's width.
 */
async function atWidth(
  ctx: HarnessContext,
  web: WebSession,
  day: MotionDay,
  tag: string
): Promise<number> {
  await web.m.tapOn({ text: '^Do player assessments(,.*)?$', timeout: 15000 })
  await web.m.assertVisible({ text: 'Rating station, Hitting', timeout: 15000 })
  await atRest(web, 'Hitting', 'Billy Lee')
  const before = await wheelNow(web, 'Hitting', 'Billy Lee')
  expect(before.text, 'the wheel starts on N/A').eq('N/A')
  await proof(ctx, web, 'wheel-width-' + tag + '.png')
  await recordMotion(web, 'Hitting', 'Billy Lee')

  // A quick drag two and a half numbers to the left, let go between two
  // numbers: the wheel must glide on to one of them.
  await web.m.dragPath({
    points: [
      `${Math.round(before.x)}, ${Math.round(before.y)}`,
      `${Math.round(before.x - 2.5 * PITCH)}, ${Math.round(before.y)}`
    ],
    duration: 220
  })
  await atRest(web, 'Hitting', 'Billy Lee')
  const rest = await wheelNow(web, 'Hitting', 'Billy Lee')
  await until(web, () => {
    const seen = (window as unknown as Record<string, any>).__e2eMotion
    const texts: string[] = seen.status.map((s: { text: string }) => s.text)
    return texts.some(text => text.includes('Saved'))
  })
  await proof(ctx, web, 'entry-saved-' + tag + '.png')
  // "Saved" fades two seconds on; the row keeps its height all along.
  await until(web, () => {
    const seen = (window as unknown as Record<string, any>).__e2eMotion
    const texts: string[] = seen.status.map((s: { text: string }) => s.text)
    const saved = texts.findIndex(text => text.includes('Saved'))
    return saved >= 0 && texts.slice(saved + 1).some(text => text === '')
  })
  const seen = await motion(web)
  await ctx.checkpoint(
    'drag-glides-snaps-saves-once-' + tag,
    {
      expect: [{ text: 'Rating station, Hitting' }],
      readBack: async () => {
        const up = seen.ups[seen.ups.length - 1]
        expect(up, 'the drag let go').to.be.a('number')
        expect(
          seen.moves.filter(t => t > up).length,
          'frames the wheel moved after the release'
        ).to.be.at.least(3)
        // Each value the wheel commits starts the row saving: once, and
        // only once the wheel has stopped.
        const saving = seen.status.filter(s => s.text === 'saving')
        expect(saving.length, 'the drag saved once').eq(1)
        expect(saving[0].t, 'committed after the release').gt(up)
        expect(
          seen.moves.filter(t => t > saving[0].t + 50),
          'the wheel no longer moving when it committed'
        ).deep.eq([])
        expect(Math.abs(rest.off), 'snapped to a number').lt(1)
        expect(rest.now, 'at least the two numbers dragged').to.be.at.least(
          before.now + 2
        )
        await savedAs(ctx, day, 'hit', day.billy, Number(rest.text), 1)
        const saved = seen.status.findIndex(s => s.text.includes('Saved'))
        const faded = seen.status.findIndex(
          (s, i) => i > saved && s.text === ''
        )
        expect(
          seen.status[faded].t - seen.status[saved].t,
          '"Saved" shows for about two seconds'
        ).to.be.within(1500, 6000)
        expect(
          new Set(seen.rows).size,
          `row heights ${seen.rows.join(', ')}`
        ).eq(1)
        expect(
          new Set(seen.lists).size,
          `list heights ${seen.lists.join(', ')}`
        ).eq(1)
      }
    },
    web.m
  )

  // The station header's sheet.
  await recordMotion(web, 'Hitting', 'Billy Lee')
  await web.m.tapOn({ text: 'Rating station, Hitting' })
  await sheetSettled(web)
  await proof(ctx, web, 'rating-sheet-' + tag + '.png')
  const opened = await motion(web)
  await ctx.checkpoint(
    'sheet-slides-up-' + tag,
    {
      expect: [{ id: 'assessment-station-sheet' }, { text: 'Ratings' }],
      readBack: async () => {
        const tops = opened.sheet.map(s => s.top)
        expect(tops.length, 'frames of the sheet rising').to.be.at.least(3)
        expect(tops[0], 'from lower down').gt(tops[tops.length - 1])
      }
    },
    web.m
  )
  const handle = await centreOf(
    web,
    '[data-testid="assessment-station-sheet-handle"]'
  )
  const sheet = await centreOf(web, SHEET)
  await recordMotion(web, 'Hitting', 'Billy Lee')
  await web.m.dragPath({
    points: [
      `${handle.x}, ${handle.y}`,
      `${handle.x}, ${Math.round(handle.y + sheet.height * 0.6)}`
    ],
    duration: 400
  })
  await sheetGone(web)
  const dragged = await motion(web)
  await ctx.checkpoint(
    'sheet-dragged-off-' + tag,
    {
      expect: [
        { id: 'assessment-station-sheet', absent: true },
        { text: 'Rating station, Hitting' }
      ],
      readBack: async () => {
        expect(dragged.sheetGone.length, 'the sheet left').eq(1)
        const tops = dragged.sheet.map(s => s.top)
        expect(tops.length, 'frames of the sheet going').to.be.at.least(3)
        expect(tops[tops.length - 1], 'downwards').gt(tops[0])
        expect(
          dragged.header.map(h => h.label),
          'the station stays'
        ).deep.eq(['Rating station, Hitting'])
      }
    },
    web.m
  )
  await web.m.tapOn({ text: 'Rating station, Hitting' })
  await sheetSettled(web)
  await recordMotion(web, 'Hitting', 'Billy Lee')
  await web.m.tapOn({ css: SHEET + ' [aria-label="Throwing"]' })
  await sheetGone(web)
  await web.m.assertVisible({
    text: 'Rating station, Throwing',
    timeout: 15000
  })
  const chosen = await motion(web)
  await ctx.checkpoint(
    'rating-tap-slides-off-and-switches-' + tag,
    {
      expect: [
        { id: 'assessment-station-sheet', absent: true },
        { text: 'Rating station, Throwing' }
      ],
      readBack: async () => {
        const tops = chosen.sheet.map(s => s.top)
        expect(tops.length, 'frames of the sheet going').to.be.at.least(3)
        expect(tops[tops.length - 1], 'downwards').gt(tops[0])
        const switched = chosen.header.find(
          h => h.label === 'Rating station, Throwing'
        )
        expect(switched, 'the station switched').not.eq(undefined)
        expect(chosen.sheetGone.length, 'the sheet left').eq(1)
        expect(switched!.t, 'once the sheet had gone').to.be.at.least(
          chosen.sheetGone[0]
        )
        await until(
          web,
          (css: string) => document.querySelector(css) !== null,
          wheelOf('Throwing', 'Billy Lee')
        )
      }
    },
    web.m
  )
  return before.width
}

async function onTheWeb(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  const widths: Record<string, number> = {}
  let last: WebSession | undefined
  for (const [tag, size] of [
    ['1440', WIDE],
    ['390', NARROW]
  ] as const) {
    const day = await motionDay(ctx, world, 'Motion tryouts ' + tag)
    last = await signedIn(ctx, world, 'uma', size, {
      clock: false,
      path: day.path
    })
    widths[tag] = await atWidth(ctx, last, day, tag)
  }
  await ctx.checkpoint(
    'same-wheel-width',
    {
      readBack: async () => {
        expect(widths['390'], 'the wheel at 390 px').eq(WHEEL_WIDTH)
        expect(widths['1440'], 'the wheel at 1440 px').eq(WHEEL_WIDTH)
      }
    },
    last!.m
  )
}

/** A node's box in the hierarchy by its accessible name or id. */
async function box(
  m: { hierarchy: () => Promise<HierarchyNode> },
  match: (node: HierarchyNode) => boolean,
  what: string
): Promise<{ x: number; y: number; width: number; height: number }> {
  const found = flatten(await m.hierarchy()).find(
    node =>
      match(node) &&
      node.bounds != null &&
      node.bounds.width > 0 &&
      node.bounds.height > 0
  )
  if (found?.bounds == null) throw new Error('Nothing on screen for ' + what)
  return found.bounds
}

/**
 * The box of the wheel a screen reader calls `name`, in the row of
 * `player`. Android's hierarchy names an adjustable view by its value: the
 * dump gives a `SeekBar` its range's current value ("0.0") as its text, in
 * place of its content description, so there the wheel is the first
 * `SeekBar` after the player's name.
 */
function phoneWheel(
  nodes: Array<HierarchyNode & { type?: string }>,
  name: string,
  player: string
): { x: number; y: number; width: number; height: number } {
  const shown = (node: HierarchyNode): boolean =>
    node.bounds != null && node.bounds.width > 0 && node.bounds.height > 0
  const named = nodes.find(node => label(node) === name && shown(node))
  if (named?.bounds != null) return named.bounds
  const row = nodes.findIndex(node => label(node) === player && shown(node))
  const seek =
    row < 0
      ? undefined
      : nodes
          .slice(row + 1)
          .find(node => node.type === 'SeekBar' && shown(node))
  if (seek?.bounds == null)
    throw new Error(`Nothing on screen for ${player}'s ${name} wheel`)
  return seek.bounds
}

/**
 * On a physical Android phone, with its screen recorded: a flick
 * of the wheel coasts to one save, a 100 ms hold on its centre opens direct
 * entry, a tap on a side number glides it in and saves it, and the station
 * sheet is dragged off and then left by a tap on a rating.
 */
async function onThePhone(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  const day = await motionDay(ctx, world, 'Motion tryouts')
  const appId = ctx.app('teamstation-android')
  const m = await ctx.attach('phone', { platform: 'android', appId })
  await launchAppFresh(m, { appId })
  await pointAtStack(m, ctx.stack.origin, appId)
  await ctx.signIn('uma', m)
  await openInApp(m, appId, appLink(day.path))
  await m.tapOn({ text: '^Do player assessments(,.*)?$', timeout: 20000 })
  await m.assertVisible({ text: 'Rating station, Hitting', timeout: 15000 })
  await recordScreen(m, ctx.runDir, 'wheel-and-sheet-android', async () => {
    const wheel = phoneWheel(
      flatten(await m.hierarchy()),
      'Hitting for Billy Lee',
      'Billy Lee'
    )
    // The largest node: the first with bounds is the status bar, 173 px
    // tall, which sent the sheet's stroke up to y 165 instead of down.
    const root = flatten(await m.hierarchy())
      .map(node => node.bounds)
      .filter((b): b is NonNullable<typeof b> => b != null)
      .reduce((a, b) => (b.width * b.height > a.width * a.height ? b : a))
    // Seven numbers on any phone at least 312 points wide, else five.
    const cells = (root.width * WHEEL_WIDTH) / wheel.width >= 312 ? 7 : 5
    const pitch = wheel.width / cells
    const cx = Math.round(wheel.x + wheel.width / 2)
    const cy = Math.round(wheel.y + wheel.height / 2)

    // A flick: released moving, it coasts on and saves once, at rest.
    await m.swipe({
      startX: Math.round(cx + 1.5 * pitch),
      startY: cy,
      endX: Math.round(cx - 1.5 * pitch),
      endY: cy,
      duration: 120
    })
    let flicked = 0
    await ctx.checkpoint(
      'flick-saves-once',
      {
        expect: [{ text: 'Rating station, Hitting' }],
        readBack: async () => {
          await eventually(async () => {
            const rows = await readings(ctx, day, 'hit', day.billy)
            expect(rows.length, 'a reading saved').eq(1)
            expect(rows[0].reading, 'a reading saved').not.eq(null)
          }, 15000)
          const rows = await readings(ctx, day, 'hit', day.billy)
          expect(rows, 'one save').deep.eq([
            { reading: rows[0].reading, version: 1 }
          ])
          flicked = rows[0].reading!
          expect(flicked, 'past the three numbers swiped').to.be.at.least(2)
        }
      },
      m
    )

    // A 100 ms hold on the centre opens direct entry. A hold at a point is
    // holdOn: Android's longPressOn takes only an element's selector.
    await m.holdOn({ point: `${cx},${cy}`, duration: 250 })
    await ctx.checkpoint(
      'hold-opens-entry',
      { expect: [{ text: ENTRY_HINT, timeout: 10000 }] },
      m
    )
    // The field takes the focus with its text selected.
    await m.eraseText({ characters: 4 })
    await m.inputText({ text: '3' })
    await m.tapOn({ text: '^Done$' })
    await ctx.checkpoint(
      'entered-three',
      {
        expect: [{ text: ENTRY_HINT, absent: true, timeout: 10000 }],
        readBack: async () => {
          // A second write here would have made this the third.
          await savedAs(ctx, day, 'hit', day.billy, 3, 2)
        }
      },
      m
    )

    // A tap two numbers right glides that number in and saves it.
    await m.tapOn({ point: `${Math.round(cx + 2 * pitch)},${cy}` })
    await ctx.checkpoint(
      'side-tap-commits',
      {
        expect: [{ text: ENTRY_HINT, absent: true }],
        readBack: async () => {
          await savedAs(ctx, day, 'hit', day.billy, 5, 3)
        }
      },
      m
    )

    // The station sheet: up from the header, dragged off, then a tap.
    await m.tapOn({ text: 'Rating station, Hitting' })
    await m.assertVisible({ id: 'assessment-station-sheet', timeout: 10000 })
    const handle = await box(
      m,
      node => node.id?.endsWith('assessment-station-sheet-handle') === true,
      'the sheet handle'
    )
    const hx = Math.round(handle.x + handle.width / 2)
    const hy = Math.round(handle.y + handle.height / 2)
    // Down by most of the sheet, more than the third that dismisses it, and
    // never past the screen's foot: a stroke that ends off the screen is
    // not drawn on Android, and the sheet stays up.
    await m.swipe({
      startX: hx,
      startY: hy,
      endX: hx,
      endY: Math.round(
        Math.min(hy + root.height * 0.45, root.y + root.height - 8)
      ),
      duration: 400
    })
    await ctx.checkpoint(
      'sheet-dragged-off',
      {
        expect: [
          { id: 'assessment-station-sheet', absent: true, timeout: 10000 },
          { text: 'Rating station, Hitting' }
        ]
      },
      m
    )
    await m.tapOn({ text: 'Rating station, Hitting' })
    await m.assertVisible({ id: 'assessment-station-sheet', timeout: 10000 })
    await m.tapOn({ text: '^Throwing$' })
    await ctx.checkpoint(
      'rating-tap-switches',
      {
        expect: [
          { id: 'assessment-station-sheet', absent: true, timeout: 10000 },
          { text: 'Rating station, Throwing', timeout: 10000 }
        ],
        readBack: async () => {
          // Choosing a station writes nothing.
          expect(await readings(ctx, day, 'arm', day.billy)).deep.eq([])
        }
      },
      m
    )
  })
}

export default defineHarness({
  id: 'league/assessments/entry-motion',
  title:
    'The rating wheel glides and snaps to one save without moving its row, and the rating sheet slides up, is dragged off and leaves on a choice',
  kind: 'e2e',
  covers: [
    'src/app/components/HorizontalWheel.tsx',
    'src/app/components/wheelTouch.ts',
    'src/app/components/DragSheet.tsx',
    'src/app/assessments/AssessmentEntry.tsx',
    'src/app/assessments/AssessmentWheel.tsx'
  ],
  stack: 'isolated',
  fixtures: ['umpire-league'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } },
    'android-app': {
      devices: [
        {
          role: 'phone',
          needs: ['android-phone'],
          simulator: 'never'
        }
      ]
    }
  },
  services: [],
  apps: ['teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 8,
  guards: [],
  faults: ['layout-shift', 'not-saved'],
  manual: false,
  scenarios: {
    'wheel-and-sheet': async ctx => {
      if (ctx.surface === 'android-app') await onThePhone(ctx)
      else await onTheWeb(ctx)
    }
  }
})
