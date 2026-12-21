import { expect } from 'chai'

import { launchAppFresh } from '../../../core/cloudPhone'
import type { FixtureManifest } from '../../../core/fixtures'
import { eventually } from '../../../core/readback'
import { BlockedError } from '../../../core/result'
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
import {
  boxOf,
  holdRequests,
  type MotionRoster,
  motionRoster,
  offsetsOf,
  scrollOf,
  scrollStill
} from '../../../rigs/league/assessmentMotion'
import { proof } from '../../../rigs/league/assessmentPeople'
import {
  bothModes,
  eased,
  type MotionRun
} from '../../../rigs/league/draftMotion'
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
import { insert, stackSql } from '../../../rigs/umpires/seed'
import { NARROW, signedIn, WIDE } from '../../../rigs/umpires/session'
import { contains, element, until } from '../../../rigs/umpires/web'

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
        // The list fades out under the leaving sheet and the station's name
        // cross-fades once its rows are unseen, so the name may switch
        // before the sheet has quite gone, never before it starts to go.
        expect(switched!.t, 'once the sheet had started to go').to.be.at.least(
          chosen.sheet[0].t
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

/**
 * The shared search field's Clear button pops in and narrows the input as
 * the first letter is typed: older than this branch, tracked in #686.
 */
const SEARCH_FIELD = ['Clear search', 'close', 'search-field-input']
/**
 * The station sheet (the shared `DragSheet`) leaves its last frame at full
 * opacity on the web: older than this branch, tracked in #686. Its rows
 * repeat each station's description, which the station card then shows, so
 * the sampler follows one label from the sliding sheet to the card.
 */
const STATION_SHEET = [
  '[dialog]',
  'assessment-station-sheet',
  'Close ratings',
  / at the tryout$/
]
/**
 * Under Reduce Motion that sheet closes in one frame on the web (tracked in
 * #686): its handle, body, title and station rows leave with it.
 */
const STATION_SHEET_REDUCED = [
  ...STATION_SHEET,
  /^assessment-station-sheet/,
  'Ratings',
  'Hitting',
  'Throwing',
  'Running',
  'Fielding'
]

/**
 * The wheel glides to the saved value, then re-centres its strip around it
 * in one frame: its numbers stay where they are and only the strip's own box
 * moves, so the strip box is skipped where the wheel moves. On a slow first
 * frame the glide's first step also moves its numbers by most of a number's
 * width at once, and a number grows as it nears the centre. Older than this
 * branch, tracked in #686.
 */
const WHEEL_STRIP = ['wheel-strip', /^wheel-number-\d+$/, /^\d+$/]

const SPEC = 'e2e/tests/league/assessments/entry-motion.e2e.ts'
const LIST = 'assessment-entry-list'
const CARD = '[data-testid="assessment-station-card"]'
const SEARCH =
  '[data-testid="assessment-field-search"] [data-testid="search-field-input"]'

/** The new motion scenarios run in a browser only. */
function webOnly(ctx: HarnessContext): void {
  if (ctx.surface !== 'web-chromium')
    throw new BlockedError(`runs on web-chromium, not ${ctx.surface}`)
}

/** A fresh roster's entry page, opened by Uma, one of its assessors. */
async function entryOf(
  ctx: HarnessContext,
  world: FixtureManifest,
  reduced: boolean,
  log: string[],
  file: string,
  name: string,
  rated = true
): Promise<{ run: MotionRun; roster: MotionRoster }> {
  const roster = await motionRoster(ctx, world, name, 30, rated)
  const web = await signedIn(ctx, world, 'uma', NARROW, {
    clock: false,
    path: roster.path + '/entry',
    reducedMotion: reduced
  })
  await web.m.assertVisible({ text: 'Rating station, Hitting', timeout: 20000 })
  await element(web, `[data-testid="${LIST}"]`)
  return { run: { ctx, web, reduced, log, file, sweep: null }, roster }
}

/**
 * The player whose `station` wheel is the first in the list's window: the
 * row at the list's top.
 */
async function topPlayer(web: WebSession, station: string): Promise<string> {
  const name = await web.web.evaluate(
    (list: string, prefix: string) => {
      const top = document.querySelector(list)!.getBoundingClientRect().top
      let best: { name: string; top: number } | null = null
      for (const wheel of document.querySelectorAll(
        `[aria-label^="${prefix}"]`
      )) {
        const box = wheel.getBoundingClientRect()
        if (box.bottom <= top) continue
        if (best === null || box.top < best.top)
          best = {
            name: String(wheel.getAttribute('aria-label')).slice(prefix.length),
            top: box.top
          }
      }
      return best === null ? null : best.name
    },
    `[data-testid="${LIST}"]`,
    station + ' for '
  )
  expect(name, 'a row at the list top').not.eq(null)
  return name!
}

/** Scrolls the entry list ten rows down, and answers its offset. */
async function tenRowsDown(web: WebSession): Promise<number> {
  const step = await web.web.evaluate(() => {
    const wheels = [
      ...document.querySelectorAll('[aria-label^="Hitting for "]')
    ].map(n => n.getBoundingClientRect().top)
    return wheels[1] - wheels[0]
  })
  expect(step, 'a row height').gt(0)
  await scrollOf(web, LIST, { top: 10 * step })
  await scrollStill(web, LIST)
  const { top } = await offsetsOf(web, LIST)
  expect(top, 'the list scrolled down').gt(0)
  return top
}

/** The list's offset is still `top`. */
async function offsetKept(
  web: WebSession,
  top: number,
  what: string
): Promise<void> {
  await scrollStill(web, LIST)
  expect((await offsetsOf(web, LIST)).top, what + ': the list offset').eq(top)
}

/**
 * A # sort, a name sort, and a search keystroke and its erase, each fading
 * the list as one view, with the list scrolled ten rows down and kept there.
 */
async function entrySort(ctx: HarnessContext): Promise<void> {
  webOnly(ctx)
  const world = await ctx.fixture('umpire-league')
  await bothModes(
    ctx,
    SPEC,
    'sort',
    'entry-sort',
    async (reduced, log, file) => {
      const { run } = await entryOf(
        ctx,
        world,
        reduced,
        log,
        file,
        reduced ? 'Quiet sort' : 'Moving sort'
      )
      const web = run.web
      const top = await tenRowsDown(web)
      await eased(run, 'entry sort by number', async () => {
        await web.m.tapOn({ css: '[aria-label^="Player number"]' })
        await element(web, '[aria-label="Player number descending"]')
      })
      await offsetKept(web, top, 'after the # sort')
      await eased(run, 'entry sort by name', async () => {
        await web.m.tapOn({ css: '[aria-label^="Player name"]' })
        await element(web, '[aria-label="Player name ascending"]')
      })
      await offsetKept(web, top, 'after the name sort')
      // Every name holds an "a": the search keeps every row, so the offset
      // has nothing to clamp to.
      await eased(
        run,
        'entry search typed',
        async () => {
          await web.page.type(SEARCH, 'a')
        },
        { ignore: SEARCH_FIELD }
      )
      await offsetKept(web, top, 'after the search')
      await eased(
        run,
        'entry search cleared',
        async () => {
          await web.page.focus(SEARCH)
          await web.page.keyboard.press('Backspace')
        },
        { ignore: SEARCH_FIELD }
      )
      await ctx.checkpoint(
        'entry-sort-keeps-place' + (reduced ? '-reduced' : ''),
        {
          readBack: async () => {
            await offsetKept(web, top, 'after the search cleared')
          }
        },
        web.m
      )
      await web.close()
    }
  )
}

/**
 * A save refused because another device saved first grows its failure
 * under the row, moving the rows below down; "Use saved value" collapses
 * it and they move back.
 */
async function entrySaveFailure(ctx: HarnessContext): Promise<void> {
  webOnly(ctx)
  const world = await ctx.fixture('umpire-league')
  await bothModes(
    ctx,
    SPEC,
    'save-failure',
    'entry-save-failure',
    async (reduced, log, file) => {
      const name = reduced ? 'Quiet save' : 'Moving save'
      const sql = stackSql(ctx)
      const roster = await motionRoster(ctx, world, name, 30, false)
      const [first, second] = roster.players
      await insert(sql, 'assessment_entries', {
        assessment_id: roster.id,
        player_id: first.id,
        assessor_id: world.accounts.uma.userId,
        rating_id: 'hit',
        reading: 4,
        version: 1
      })
      const web = await signedIn(ctx, world, 'uma', NARROW, {
        clock: false,
        path: roster.path + '/entry',
        reducedMotion: reduced
      })
      const run: MotionRun = { ctx, web, reduced, log, file, sweep: null }
      await web.m.assertVisible({
        text: 'Rating station, Hitting',
        timeout: 20000
      })
      await atRest(web, 'Hitting', first.name)
      // Another device saves 9 first: this page still holds version 1, and
      // its drag lands on 6 or 7, so the save is refused.
      await sql(
        "update assessment_entries set reading=9, version=2 where assessment_id=$1 and player_id=$2 and rating_id='hit'",
        [roster.id, first.id]
      )
      const saves = await holdRequests(web, '*/entries/*')
      try {
        const wheel = await wheelNow(web, 'Hitting', first.name)
        await web.m.dragPath({
          points: [
            `${Math.round(wheel.x)}, ${Math.round(wheel.y)}`,
            `${Math.round(wheel.x - 2.5 * PITCH)}, ${Math.round(wheel.y)}`
          ],
          duration: 220
        })
        await atRest(web, 'Hitting', first.name)
        await saves.caught()
        const below = (await boxOf(web, wheelOf('Hitting', second.name)))!
        await eased(
          run,
          'entry save fails',
          async () => {
            await saves.release()
            await element(web, '[data-testid="assessment-save-failure"]')
            await contains(web, 'Use saved value')
          },
          { pushedBy: ['[data-testid="assessment-save-failure"]'] }
        )
        await ctx.checkpoint(
          'save-failure-grows' + (reduced ? '-reduced' : ''),
          {
            expect: [{ text: '^Current saved value · 9$' }],
            readBack: async () => {
              const moved = (await boxOf(web, wheelOf('Hitting', second.name)))!
              expect(moved.top, 'the row below moved down').gt(below.top)
            }
          },
          web.m
        )
        await eased(
          run,
          'entry use saved value',
          async () => {
            await web.m.tapOn({ text: '^Use saved value$' })
            await element(web, '[data-testid="assessment-save-failure"]', true)
          },
          {
            ignore: WHEEL_STRIP,
            pushedBy: ['[data-testid="assessment-save-failure"]']
          }
        )
        await ctx.checkpoint(
          'save-failure-collapses' + (reduced ? '-reduced' : ''),
          {
            readBack: async () => {
              const back = (await boxOf(web, wheelOf('Hitting', second.name)))!
              expect(back.top, 'the row below moved back').eq(below.top)
              expect((await wheelNow(web, 'Hitting', first.name)).text).eq('9')
            }
          },
          web.m
        )
      } finally {
        await saves.stop()
      }
      await web.close()
    }
  )
}

/**
 * A row's number fades to a spinner while its rating saves, the spinner to
 * a green check, and the check back to the number. The checked save is a
 * retry of one that failed, so no wheel moves under a finger in its check.
 */
async function entrySaveMark(ctx: HarnessContext): Promise<void> {
  webOnly(ctx)
  const world = await ctx.fixture('umpire-league')
  await bothModes(
    ctx,
    SPEC,
    'save-mark',
    'entry-save-mark',
    async (reduced, log, file) => {
      const { run, roster } = await entryOf(
        ctx,
        world,
        reduced,
        log,
        file,
        reduced ? 'Quiet mark' : 'Moving mark',
        false
      )
      const web = run.web
      const { name } = roster.players[0]
      await atRest(web, 'Hitting', name)
      const saves = await holdRequests(web, '*/entries/*')
      const mark = (label: string): string =>
        `[data-testid="assessment-save-status"] [aria-label="${label}"]`
      try {
        const wheel = await wheelNow(web, 'Hitting', name)
        await web.m.dragPath({
          points: [
            `${Math.round(wheel.x)}, ${Math.round(wheel.y)}`,
            `${Math.round(wheel.x - 2.5 * PITCH)}, ${Math.round(wheel.y)}`
          ],
          duration: 220
        })
        await atRest(web, 'Hitting', name)
        await saves.caught()
        await saves.fail('Connection interrupted')
        await contains(web, 'Retry save')
        await eased(
          run,
          'entry save starts',
          async () => {
            await web.m.tapOn({ text: '^Retry save$' })
            await saves.caught()
            await element(web, mark('Saving'))
            await element(web, '[data-testid="assessment-save-failure"]', true)
          },
          { pushedBy: ['[data-testid="assessment-save-failure"]'] }
        )
        // The check goes by itself, two seconds after it came.
        await eased(run, 'entry save shows its check, then not', async () => {
          await saves.release()
          await element(web, mark('Saved'))
          await element(web, mark('Saving'), true)
          await element(web, mark('Saved'), true)
        })
      } finally {
        await saves.stop()
      }
      await web.close()
    }
  )
}

/**
 * Another station, chosen in the sheet and then with the arrow key, fades
 * the list as one view and cross-fades the station card, the list kept ten
 * rows down with the same player at its top.
 */
async function entryStation(ctx: HarnessContext): Promise<void> {
  webOnly(ctx)
  const world = await ctx.fixture('umpire-league')
  await bothModes(
    ctx,
    SPEC,
    'station',
    'entry-station',
    async (reduced, log, file) => {
      const { run } = await entryOf(
        ctx,
        world,
        reduced,
        log,
        file,
        reduced ? 'Quiet station' : 'Moving station'
      )
      const web = run.web
      const top = await tenRowsDown(web)
      const first = await topPlayer(web, 'Hitting')
      await web.m.tapOn({ text: 'Rating station, Hitting' })
      await sheetSettled(web)
      await eased(
        run,
        'entry station from the sheet',
        async () => {
          await web.m.tapOn({ css: SHEET + ' [aria-label="Throwing"]' })
          await sheetGone(web)
          await web.m.assertVisible({
            text: 'Rating station, Throwing',
            timeout: 15000
          })
          await element(web, wheelOf('Throwing', first))
        },
        { ignore: reduced ? STATION_SHEET_REDUCED : STATION_SHEET }
      )
      await ctx.checkpoint(
        'station-sheet-keeps-place' + (reduced ? '-reduced' : ''),
        {
          readBack: async () => {
            await offsetKept(web, top, 'after the sheet')
            expect(await topPlayer(web, 'Throwing')).eq(first)
          }
        },
        web.m
      )
      await web.page.focus(CARD)
      await eased(run, 'entry station by arrow key', async () => {
        await web.page.keyboard.press('ArrowDown')
        await web.m.assertVisible({
          text: 'Rating station, Running',
          timeout: 15000
        })
        await element(web, wheelOf('Running', first))
      })
      await ctx.checkpoint(
        'station-arrow-keeps-place' + (reduced ? '-reduced' : ''),
        {
          readBack: async () => {
            await offsetKept(web, top, 'after the arrow key')
            expect(await topPlayer(web, 'Running')).eq(first)
          }
        },
        web.m
      )
      await web.close()
    }
  )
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
    'src/app/assessments/AssessmentWheel.tsx',
    'src/app/components/Expanding.tsx'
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
  // These four read the page's own frames, which only a browser gives.
  scenarioOn: {
    sort: ['web-chromium'],
    'save-failure': ['web-chromium'],
    'save-mark': ['web-chromium'],
    station: ['web-chromium']
  },
  scenarios: {
    'wheel-and-sheet': async ctx => {
      if (ctx.surface === 'android-app') await onThePhone(ctx)
      else await onTheWeb(ctx)
    },
    sort: entrySort,
    'save-failure': entrySaveFailure,
    'save-mark': entrySaveMark,
    station: entryStation
  }
})
