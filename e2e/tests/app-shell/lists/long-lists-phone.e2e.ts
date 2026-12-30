import { appendFileSync } from 'node:fs'

import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import { BlockedError } from '../../../core/result'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { recordScreen } from '../../../core/video'
import {
  acrossScreen,
  byId,
  centre,
  columnsSide,
  contentOf,
  datesOnScreen,
  divisionOrder,
  gameAt,
  gripOf,
  grips,
  heroCounts,
  highest,
  idsWith,
  leastPlace,
  openingRow,
  percentOf,
  pillsBottom,
  PINNED_SLACK,
  placeOf,
  readsCertification,
  rowBelow,
  rowDistance,
  rowsOf,
  scaleOf,
  screenOf,
  slidesTo,
  strokesTo,
  THEN_BY,
  travel,
  travelPoints,
  type ViewNode,
  within
} from '../../../rigs/app-shell/longListsLogic'
import {
  all,
  choose,
  drag,
  fling,
  glance,
  openPath,
  openPhone,
  pause,
  type Phone,
  progress,
  readCounts,
  settled,
  settledOn,
  shown,
  signInPerson,
  tap,
  tapAt,
  tapPill,
  turnColumn,
  visible
} from '../../../rigs/app-shell/longListsPhone'
import { notificationsOn } from '../../../rigs/app-shell/notificationsPhone'
import { personApi } from '../../../rigs/app-shell/personApi'
import { turnWheel, wheelAt, type WheelNode } from '../../../rigs/iosWheel'

/**
 * The long lists on a phone, against the `long-lists` world, signed in as its
 * person through the app's form: a team's schedule that opens at its next
 * game and keeps the reader's row while older rows land, a division's When
 * pills and hero, the notification pages, a player's and a game's
 * highlights, and the umpire schedule, its sorts and the division priorities.
 * E1–E4 and E8 of the legacy module are `app-shell/lists/list-screens`';
 * the offline schedule is `long-lists-offline-phone`'s and the notification
 * asks `long-lists-asks-phone`'s. Converted from
 * `src/app/screens/longListsNative.e2e.ts`.
 *
 * What the legacy read from its own fixture's request log (which pages the
 * phone fetched) is read here from the screen: rows past what one page holds
 * are on it, and what the phone saved is read back from the stack.
 */

/** A drag that leaves no fling, and what a drag's start takes from it. */
const DRAG_POINTS = 350
const DRAG_SLACK = 24
/** More than a row or two settling: a page of rows. */
const ROWS_LANDED = 2000
const FLING_POINTS = 420
const FLING_MS = 90
/** A fling over a read goes this share of a plain one, or to the list's top. */
const MOMENTUM_KEPT = 0.7
/**
 * How many times its finger's travel a plain fling carries the page, so that
 * it is known to carry momentum before a fling over a read is held to it.
 */
const FLUNG = 2
/** The section title and its space, from the pills to the first row. */
const MOST_BELOW_PILLS = 110
/** Where a row is clear of the tab bar, in points. */
const LOWEST_ROW = 700
/** The rows a list's first page holds, and swipes that pass them. */
const PAGE_ROWS = 50
/**
 * The rows a schedule's first page holds before the row it opens on: a page
 * read `around=next` holds `limit / 2` rows before it
 * (`src/server/schedule/scheduleCursor.ts`).
 */
const FIRST_PAGE_BEFORE = PAGE_ROWS / 2
const SWIPES_PAST_A_PAGE = 24
/**
 * Looks at the umpire table on the way to a row from anywhere it is read: its
 * furthest, 110 rows down, is about a dozen strokes of most of a screen each,
 * and some looks go to the waits for a page. Each is followed by one stroke on
 * Android, and by up to four on an iPhone.
 */
const LOOKS_FOR_A_ROW = 30
/**
 * The umpire table's headings before its positions (Plate, Field) and after
 * them (the world's note types, and Conflicts), by `UmpireScheduleScreen.tsx`
 * and the `long-lists` world. `Field` is both a column and a position, so it
 * says nothing either way.
 */
const BEFORE_POSITIONS = [
  'Date',
  'Division',
  'Home team',
  'Away team',
  'Venue',
  'Notes'
]
const AFTER_POSITIONS = ['Uniform', 'Field contact', 'Conflicts']
/** A division hero read whole: both its figures drawn. */
const HERO_READ = /^\d+ games, \d+ videos$/

interface Run {
  ctx: HarnessContext
  phone: Phone
  world: FixtureManifest
}

/** Seeds the world, attaches the phone and signs the person in. */
async function begin(ctx: HarnessContext): Promise<Run> {
  const world = await ctx.fixture('long-lists')
  const phone = await openPhone(ctx)
  await signInPerson(ctx, phone)
  return { ctx, phone, world }
}

/** A team's schedule opens at its next game, and its older rows land above the reader. */
async function teamSchedule({ ctx, phone, world }: Run): Promise<void> {
  const { m, android } = phone
  const { ids } = world
  const prefix = ids.gamePrefix
  // Eight games at one start, which have no seeded place: an Android move
  // across them passes them too.
  const tie = {
    place: Number(ids.tiedPlace),
    games: ids.tiedGames.split(',').length
  }
  const scale = scaleOf(await all(m))
  const openTeam = async (): Promise<void> => {
    await openPath(phone, `teams/${ids.team}?tab=schedule`)
    await visible(m, 'Stats')
    await pause(2500)
  }
  const nextControl = `schedule-rsvp-control-${ids.nextGame}`
  /**
   * The next item's row starts right under the pills. That is the next game,
   * or the week's practice when one falls just before it.
   */
  const onNextGame = async (step: string): Promise<void> => {
    // Rows may yet be on their way, on a phone with much else to do.
    let opening = openingRow(
      await settled(m),
      nextControl,
      android,
      PINNED_SLACK * scale
    )
    for (let wait = 0; wait < 30 && opening == null; wait++) {
      await pause(1000)
      opening = openingRow(
        await settled(m),
        nextControl,
        android,
        PINNED_SLACK * scale
      )
    }
    expect(opening, `${step}: the next game's row is drawn`).not.equals(
      undefined
    )
    const { under } = opening!
    expect(under, `${step}: the row stands ${under} under the pills`).within(
      -PINNED_SLACK * scale,
      MOST_BELOW_PILLS * scale
    )
  }
  await openTeam()
  await onNextGame('opens at the next game')
  await tapPill(m, 'Videos')
  await pause(800)
  await tapPill(m, 'Schedule')
  await pause(800)
  await onNextGame('anchors again from Videos')
  await ctx.checkpoint('team-schedule-next-game', {
    expect: [{ text: 'Stats' }]
  })

  // Drags that leave no fling, so that where a row should be is known: up
  // the page until older rows have landed above it. An Android tree holds
  // only what is on the screen, so that a row can be followed only over a
  // shorter drag, and there the games drawn tell the pages read: the first
  // page holds FIRST_PAGE_BEFORE rows before the next game, so a game older
  // than that came with an older page.
  const dragPoints = android ? DRAG_POINTS / 2 : DRAG_POINTS
  const keyOf = (row: { name: string | undefined; words: string }): string =>
    row.name ?? row.words
  const oldestFirstPage = Number(ids.nextGamePlace) - FIRST_PAGE_BEFORE
  let landed = 0
  for (let step = 0; step < 40 && landed === 0; step++) {
    const start = await settled(m)
    const rows = rowsOf(start, android)
    const row = rows.find(
      found => found.y >= pillsBottom(start) && keyOf(found) !== ''
    )
    expect(row, 'a row under the pills').not.equals(undefined)
    await drag(phone, dragPoints, 1600)
    const end = await settled(m)
    const after = rowsOf(end, android).find(
      found => keyOf(found) === keyOf(row!)
    )
    const past = (dragPoints + DRAG_SLACK) * scale
    // An emulator now and then flings an injected drag, which says nothing
    // of a row that no read could have moved.
    if (android && (after == null || after.y - row!.y > past)) continue
    expect(after, `${keyOf(row!)} is still drawn`).not.equals(undefined)
    const moved = after!.y - row!.y
    expect(
      Math.abs(moved - dragPoints * scale),
      `${keyOf(row!)} moved ${moved} on a drag of ${dragPoints * scale}`
    ).lessThanOrEqual(DRAG_SLACK * scale)
    if (android) {
      const least = leastPlace(end, 'schedule-rsvps-', prefix)
      landed = least < oldestFirstPage ? oldestFirstPage - least : 0
    } else {
      const grew = contentOf(end).height - contentOf(start).height
      landed = grew > ROWS_LANDED * scale ? grew : 0
    }
  }
  expect(landed, 'older rows arrived above the reader').greaterThan(0)

  // A fling over rows already there, then flings up through the places where
  // the next older pages are read: each keeps its momentum.
  const before = await settled(m)
  await fling(phone, -FLING_POINTS, FLING_MS)
  const flung = await settled(m)
  const plain = travel(before, flung, android, prefix, tie)
  const plainPoints = travelPoints(before, flung, android, prefix, scale)
  expect(
    plainPoints,
    `a plain fling carries momentum: ${plainPoints} pt for a finger's ${FLING_POINTS}`
  ).greaterThanOrEqual(FLUNG * FLING_POINTS)
  let measured = 0
  for (let step = 0; step < 6; step++) {
    const from = await settled(m)
    const room = android ? Infinity : pillsBottom(from) - contentOf(from).y
    await fling(phone, FLING_POINTS, FLING_MS)
    // On Android, where the page stands while the fling still runs: a read
    // takes long enough that it lands mid-fling, and a page that went and
    // then came back reads otherwise than one that never went.
    const moving = android ? await all(m) : undefined
    const to = await settled(m)
    const went = travel(to, from, android, prefix, tie)
    if (Number.isNaN(went)) continue
    measured++
    const bar = MOMENTUM_KEPT * Math.min(plain, room)
    appendFileSync(
      ctx.artifact('flings.txt'),
      `fling ${step}: ${went} of ${plain} (bar ${bar.toFixed(1)}), from game ${gameAt(from, prefix, true)} to ${gameAt(to, prefix, true)}\n`
    )
    let seen = ''
    if (went < bar && moving != null) {
      // What the page does under a finger going the same way, slowly: the
      // finger's own travel alone passes two or three games.
      await drag(phone, FLING_POINTS, 1600)
      const dragged = travel(await settled(m), to, android, prefix, tie)
      seen = `; ${travel(moving, from, android, prefix, tie)} while it ran, and a ${FLING_POINTS} pt drag after it went ${dragged}`
    }
    expect(
      went,
      `fling ${step} kept its momentum: ${went} of ${plain}, ${Math.round(room)} to the list's top${seen}`
    ).greaterThanOrEqual(bar)
  }
  expect(measured, 'flings measured').greaterThan(0)
  await ctx.checkpoint('team-older-rows', { expect: [{ text: 'Stats' }] })
}

/** A division's When pills keep their rows, and its hero its counts. */
async function divisionPills({ ctx, phone, world }: Run): Promise<void> {
  const { m, android } = phone
  await openPath(phone, `divisions/${world.ids.division}`)
  await visible(m, 'Stats')
  await pause(1500)
  /**
   * What the hero says, whatever is on the screen. The hero scrolls away
   * with the page, and an Android tree holds only what is on the screen:
   * there the page goes back up until the hero reads, as what is asked of it
   * is its counts after the rows read below, not where the page stands.
   */
  const hero = async (): Promise<string> => {
    let read = heroCounts(await all(m))
    if (!android) return read
    for (let step = 0; step < 12 && !HERO_READ.test(read); step++) {
      await fling(phone, FLING_POINTS, FLING_MS)
      read = heroCounts(await settled(m))
    }
    return read
  }
  const counts = await hero()
  await tapPill(m, 'Schedule')
  await tap(m, 'Past')
  await pause(1000)
  for (let step = 0; step < 3; step++)
    await fling(phone, -FLING_POINTS, FLING_MS)
  await settled(m)
  expect(await hero(), 'at depth').equals(counts)
  // The pills are in the page's flow, and scroll away with it.
  const toPills = async (): Promise<void> => {
    for (let step = 0; step < 12; step++) {
      const nodes = await settled(m)
      const screen = screenOf(nodes)
      const scale = scaleOf(nodes)
      const pill = nodes.find(node => node.text === 'Upcoming')?.bounds
      if (
        pill != null &&
        pill.y > screen.y + 120 * scale &&
        pill.y < screen.y + 700 * scale
      )
        return
      await fling(phone, FLING_POINTS, FLING_MS)
    }
    throw new Error('The pills never came back')
  }
  await toPills()
  for (const [pill, kept] of [
    ['Upcoming', false],
    ['Past', true],
    ['All', false],
    ['Past', true],
    ['Upcoming', true]
  ] as const) {
    await toPills()
    await tap(m, pill)
    await pause(kept ? 100 : 1500)
    const rows = datesOnScreen(await all(m))
    if (kept) expect(rows, `${pill} comes back with rows`).greaterThan(0)
    await settled(m)
    expect(await hero(), `on ${pill}`).equals(counts)
  }
  await tapPill(m, 'Videos')
  await pause(1500)
  expect(await hero(), 'on Videos').equals(counts)
  await tapPill(m, 'Schedule')
  await pause(600)
  expect(
    datesOnScreen(await all(m)),
    'Schedule comes back with rows'
  ).greaterThan(0)
  await ctx.checkpoint('division-kept', { expect: [{ text: 'Stats' }] })
}

/** Pending, Sent and History each read to their ends with no Load more. */
async function notificationPages({ ctx, phone, world }: Run): Promise<void> {
  const { m } = phone
  const { ids } = world
  const ROW = 'notification-row-'
  const rowsOnShow = async (): Promise<string[]> => idsWith(await all(m), ROW)
  /** Up until the mode pills stand on the screen, not just in the tree. */
  const toPills = async (): Promise<void> => {
    for (let swipe = 0; swipe < 80; swipe++) {
      const nodes = await all(m)
      const screen = screenOf(nodes)
      const scale = scaleOf(nodes)
      const pill = nodes.find(
        node => node.text === 'Pending' && node.bounds != null
      )?.bounds
      if (
        pill != null &&
        pill.y > screen.y + 90 * scale &&
        pill.y < screen.y + 700 * scale
      )
        return
      await m.swipe({ start: '50%, 25%', end: '50%, 85%', duration: 200 })
    }
    throw new Error('The mode pills never came back')
  }
  /** Down the list to its end, from the top. */
  const readDown = async (): Promise<Set<string>> => {
    await toPills()
    await pause(800)
    const seen = new Set<string>()
    for (let still = 0; still < 3;) {
      const before = seen.size
      for (const row of await rowsOnShow()) seen.add(row)
      expect(await shown(m, 'Load more', 300), 'no Load more').equals(false)
      await m.swipe({ start: '50%, 70%', end: '50%, 30%', duration: 800 })
      await pause(800)
      still = seen.size === before ? still + 1 : 0
    }
    return seen
  }

  await openPath(phone, 'notifications')
  await visible(m, 'Pending')
  const firstReminder = `${ROW}${ids.firstReminder}`
  await m.assertVisible({ id: firstReminder, timeout: 30000 })
  const opening = await rowsOnShow()
  expect(opening[0], `reminders come first, in ${opening.join(' ')}`).equals(
    firstReminder
  )
  // The title is drawn once: on the page at its top, in the header once the
  // page has scrolled a little, and there still when another list replaces
  // the one shown. How it fades between the two is judged from the recording.
  const { title, pills, change, scrollTitleAway } = notificationsOn(m)
  await recordScreen(m, ctx.runDir, 'notifications-title', async () => {
    expect(await title(), 'at rest').equals('page')
    const place = await scrollTitleAway()
    // Each list is longer than the screen, so the page has no cause to move.
    for (const mode of ['History', 'Sent', 'Pending']) {
      await change(mode)
      expect(await pills(), `the page’s place on ${mode}`).closeTo(place, 1)
      expect(await title(), `${mode}, pressed while scrolled`).equals('header')
    }
    await m.swipe({ start: '50%, 40%', end: '50%, 70%', duration: 400 })
    await m.assertVisible({ id: firstReminder, timeout: 30000 })
    expect(await title(), 'back at the top').equals('page')
    await tap(m, 'Dismiss')
    await pause(1200)
    expect(await title(), 'a reminder dismissed').equals('page')
  })
  expect(await rowsOnShow(), 'the dismissed row leaves').not.includes(
    opening[0]
  )
  await ctx.checkpoint('notifications-pending', {
    expect: [{ text: 'Pending' }]
  })
  // Every row of the world's, which is more than a page: read as the list
  // scrolled, with no button.
  const pending = await readDown()
  expect(pending.size, 'Pending').equals(
    Number(ids.pendingNotices) + Number(ids.reminders) - 1
  )
  expect(pending.has(opening[0]), 'it stays gone').equals(false)

  await toPills()
  await tap(m, 'Sent')
  await pause(1200)
  const sent = await readDown()
  expect(sent.size, 'Sent').equals(Number(ids.sentNotices))

  await toPills()
  await tap(m, 'History')
  await pause(1200)
  const history = await readDown()
  expect(history.has(opening[0]), 'dismissed, it is in History').equals(true)
  expect(
    history.size,
    'History shows every resolved notice and the dismissed one'
  ).greaterThanOrEqual(Number(ids.historyNotices) + 1)
  // At the list's end the History pill has scrolled away, and an Android
  // tree holds only what is on the screen: the pills come back for its mark.
  await toPills()
  await ctx.checkpoint('notifications-history', {
    expect: [{ text: 'History' }]
  })
}

/** A player's highlights read to the last, page by page, with no button. */
async function playerHighlights({ ctx, phone, world }: Run): Promise<void> {
  const { m } = phone
  const { ids } = world
  // What the person may see of the player, as the API pages it.
  const api = await personApi(ctx.stack.origin, world.accounts.person)
  let total = 0
  let pages = 0
  for (let before = ''; ; pages++) {
    const path = `/players/${ids.player}/highlights?limit=50${
      before === '' ? '' : `&before=${encodeURIComponent(before)}`
    }`
    const { status, text } = await api.get(path)
    expect(status, text).equals(200)
    const page = JSON.parse(text) as {
      highlights: unknown[]
      nextBefore?: string | null
    }
    total += page.highlights.length
    if (page.nextBefore == null) {
      pages++
      break
    }
    before = page.nextBefore
  }
  expect(pages, 'more than a page of highlights').greaterThan(1)

  const ROW = 'player-highlight-'
  await openPath(phone, `players/${ids.player}`)
  await visible(m, 'Player sections')
  await pause(1500)
  const seen = new Set<string>()
  for (let still = 0; still < 3;) {
    const before = seen.size
    for (const id of idsWith(await settled(m), ROW)) seen.add(id)
    expect(await shown(m, 'Show more', 300), 'no Show more').equals(false)
    await m.swipe({ start: '50%, 70%', end: '50%, 30%', duration: 800 })
    await pause(800)
    still = seen.size === before ? still + 1 : 0
  }
  expect(seen.size, 'the last one').equals(total)
  await ctx.checkpoint('player-videos', {
    expect: [{ text: 'Player sections' }]
  })
}

/** A game's 300 highlights under a picture that stays put, upright and beside. */
async function gameHighlights({ ctx, phone, world }: Run): Promise<void> {
  const { m, platform } = phone
  const ROW = 'game-highlight-'
  const picture = (nodes: ViewNode[]): number => {
    const found = byId(nodes, 'event-pegged-video')
    if (found == null) throw new Error('No picture on the screen')
    return found.bounds!.y
  }
  /** To the list's end, holding the picture where it pins. */
  const readDown = async (
    layout: string,
    from: string,
    to: string
  ): Promise<void> => {
    await m.swipe({ start: from, end: to, duration: 800 })
    await pause(800)
    const pinned = picture(await settled(m))
    const seen = new Set<string>()
    let most = 0
    for (let still = 0; still < 3;) {
      const before = seen.size
      const nodes = await settled(m)
      const rows = idsWith(nodes, ROW)
      most = Math.max(most, rows.length)
      for (const row of rows) seen.add(row)
      expect(
        Math.abs(picture(nodes) - pinned),
        `${layout}: the picture moved from ${pinned}`
      ).lessThanOrEqual(PINNED_SLACK * scaleOf(nodes))
      await m.swipe({ start: from, end: to, duration: 800 })
      await pause(600)
      still = seen.size === before ? still + 1 : 0
    }
    expect(seen.size, layout).equals(Number(world.ids.highlights))
    expect(most, `${layout}: rows drawn at once`).lessThan(seen.size)
  }
  /** A tap opens the full-screen player; closing it leaves the picture. */
  const playRow = async (layout: string): Promise<void> => {
    const nodes = await settled(m)
    const screen = screenOf(nodes)
    const edge = 60 * scaleOf(nodes)
    // On the screen and clear of the picture, the first in the tree being
    // any row the list holds.
    const frame = byId(nodes, 'event-pegged-video')!.bounds!
    const row = nodes.find(
      ({ id, bounds }) =>
        id?.startsWith(ROW) === true &&
        bounds != null &&
        bounds.y > screen.y + edge &&
        bounds.y + bounds.height < screen.y + screen.height - edge &&
        (bounds.y >= frame.y + frame.height ||
          bounds.x >= frame.x + frame.width)
    )
    expect(row?.bounds, `${layout}: a row to tap`).not.equals(undefined)
    const place = picture(nodes)
    await tapAt(m, row!.bounds!)
    await visible(m, 'Close')
    // The ✕ fades with the controls three seconds after they come up, and a
    // press where it was only brings them back. So each press goes at once
    // after one on a top-centre square, which only shows the controls and
    // never closes.
    const open = (seen: ViewNode[]): boolean =>
      seen.some(
        ({ id, text }) =>
          id === 'sheet-grabber' ||
          text === 'Close' ||
          text?.endsWith(' angle') === true
      )
    let exit: ViewNode['bounds']
    for (let press = 0; ; press++) {
      const seen = await all(m)
      if (!open(seen)) break
      expect(press, `${layout}: the player closes`).lessThan(5)
      exit =
        seen.find(({ text, bounds }) => text === 'Close' && bounds != null)
          ?.bounds ?? exit
      const whole = screenOf(seen)
      const across = exit == null ? undefined : exit.y + exit.height / 2
      await m.tapOnPoint({
        point: `${Math.round(whole.x + whole.width / 2)},${Math.round(across ?? whole.y + whole.height * 0.12)}`
      })
      if (exit != null)
        await m.tapOnPoint({
          point: `${Math.round(exit.x + exit.width / 2)},${Math.round(across!)}`
        })
      await pause(800)
    }
    const after = await settled(m)
    expect(
      Math.abs(picture(after) - place),
      `${layout}: the picture stays`
    ).lessThanOrEqual(PINNED_SLACK * scaleOf(after))
    await ctx.checkpoint(`game-highlight-${layout}`, {
      expect: [{ id: 'event-pegged-video' }]
    })
  }
  await openPath(phone, `games/${world.ids.highlightsGame}`)
  await visible(m, 'Game sections')
  // The section pill, in Box score's row, not the tab bar's Videos.
  const sections = await all(m)
  const line = sections.find(node => node.text === 'Box score')?.bounds?.y
  const pill = sections.find(
    ({ text, bounds }) =>
      text === 'Videos' &&
      bounds != null &&
      line != null &&
      Math.abs(bounds.y - line) < 20 * scaleOf(sections)
  )
  expect(pill?.bounds, 'a Videos pill').not.equals(undefined)
  await tapAt(m, pill!.bounds!)
  await pause(1500)
  await readDown('page', '50%, 75%', '50%, 45%')
  await playRow('page')
  // An iPhone stands upright on every screen but the camera and the
  // full-screen sheet, and the app holds every Android device upright (its
  // activity is portrait in AndroidManifest.xml), so side by side is an
  // iPad's.
  const upright = await all(m)
  if (platform !== 'ios' || screenOf(upright).width < 700 * scaleOf(upright))
    return
  await m.setOrientation({ orientation: 'LANDSCAPE_LEFT' })
  try {
    await pause(1500)
    await readDown('beside', '85%, 75%', '85%, 25%')
    await playRow('beside')
  } finally {
    await m.setOrientation({ orientation: 'PORTRAIT' })
    await pause(1000)
  }
}

/**
 * The umpire schedule opens on its next game under the sticky header, keeps
 * the reader's row while older rows land, scrolls sideways header and all,
 * saves a typed note when a drag takes the keyboard, and signs the person up
 * and off again without moving the page.
 */
async function umpireSchedule({ ctx, phone, world }: Run): Promise<void> {
  const { m } = phone
  const { ids } = world
  const ROW = 'umpire-game-'
  const STACK = 'umpire-sticky-stack'
  const gameId = ids.umpireSignupGame
  const noteType = ids.uniformNoteType
  const noteId = `umpire-note-${gameId}-${noteType}`
  const leftOf = (nodes: ViewNode[], text: string): number => {
    const heading = nodes.find(
      node => node.text === text && node.bounds != null
    )
    if (heading == null) throw new Error(`No heading ${text}`)
    return heading.bounds!.x
  }
  const stackBottom = (nodes: ViewNode[]): number => {
    const { y, height } = byId(nodes, STACK)!.bounds!
    return y + height
  }
  const lowest = (nodes: ViewNode[]): number =>
    screenOf(nodes).y + LOWEST_ROW * scaleOf(nodes)
  const slack = (nodes: ViewNode[]): number => PINNED_SLACK * scaleOf(nodes)
  const onRow = (nodes: ViewNode[], node: ViewNode): boolean =>
    within(byId(nodes, `${ROW}${gameId}`)?.bounds, node.bounds)
  const onScreen = (nodes: ViewNode[], node: ViewNode): boolean =>
    node.bounds != null && acrossScreen(node.bounds, screenOf(nodes))
  const nearest = (
    nodes: ViewNode[],
    cells: ViewNode[]
  ): ViewNode | undefined => {
    const screen = screenOf(nodes)
    const off = ({ bounds }: ViewNode): number =>
      Math.abs(bounds!.x + bounds!.width / 2 - screen.x - screen.width / 2)
    return [...cells].sort((one, other) => off(one) - off(other))[0]
  }
  /**
   * Up or down until `id` is on the screen, under the sticky header: each
   * stroke goes toward its row by the rows drawn (`rowDistance`), most of a
   * screen at a time while it is far and only what is left once it is near,
   * the finger between the header and the tab bar. An iPhone, slow to read
   * the page, makes several strokes toward a far row between two reads. While
   * no row is drawn (a page loading) it waits instead. It starts from `seen`,
   * the page as just read, where the caller has it.
   */
  const scrollTo = async (
    id: string,
    seen?: ViewNode[]
  ): Promise<ViewNode[]> => {
    const target = placeOf(id, ids.gamePrefix)
    let read = seen
    for (let look = 0; look < LOOKS_FOR_A_ROW; look++) {
      progress(`look ${look + 1} for ${id}`)
      let nodes: ViewNode[] = read ?? (await glance(phone))
      read = undefined
      const top = stackBottom(nodes)
      const bottom = lowest(nodes)
      const dy = rowDistance(nodes, ROW, ids.gamePrefix, target, top, bottom)
      if (dy === 0) {
        nodes = await settledOn(phone, { id }, nodes)
        const rest = rowDistance(
          nodes,
          ROW,
          ids.gamePrefix,
          target,
          stackBottom(nodes),
          lowest(nodes)
        )
        if (rest === 0) return nodes
        read = nodes
        continue
      }
      if (Number.isNaN(dy)) {
        await pause(1000)
        continue
      }
      const reach = (bottom - top) * 0.9
      const least = 40 * scaleOf(nodes)
      const move =
        Math.sign(dy) * Math.max(least, Math.min(reach, Math.abs(dy)))
      const from = move > 0 ? bottom : top + (bottom - top) * 0.05
      const screen = screenOf(nodes)
      const x = screen.x + screen.width / 2
      const strokes = phone.android ? 1 : strokesTo(dy, reach)
      for (let stroke = 0; stroke < strokes; stroke++)
        await m.swipe({
          start: percentOf(x, from, screen),
          end: percentOf(x, from - move, screen),
          duration: 800
        })
    }
    throw new Error(`Never reached ${id}`)
  }
  /** A pill by its name, above the tab bar's item of the same name. */
  const tapHighest = async (text: string, seen?: ViewNode[]): Promise<void> => {
    const found = highest(seen ?? (await all(m)), text)
    if (found == null) throw new Error(`No ${text}`)
    await tapAt(m, found.bounds!)
    await pause(700)
  }
  /**
   * Sideways toward a cell of the row: all the way at once where the tree has
   * its place, as an iPhone's has off the screen too, else by `slide`.
   */
  const slideTo = async (
    nodes: ViewNode[],
    cell: ViewNode | undefined,
    slide: { start: string; end: string }
  ): Promise<ViewNode[]> => {
    const slides =
      phone.android || cell?.bounds == null
        ? [slide]
        : slidesTo(cell.bounds, screenOf(nodes))
    for (const { start, end } of slides)
      await m.swipe({ start, end, duration: 600 })
    return await settledOn(phone, { id: `${ROW}${gameId}` })
  }
  /**
   * The page as read, or as read again where what is awaited is not on it yet:
   * a look at a slow stack may come before its answer. Nothing is touched.
   */
  const awaited = async (
    nodes: ViewNode[],
    shows: (nodes: ViewNode[]) => boolean,
    read: () => Promise<ViewNode[]>
  ): Promise<ViewNode[]> => {
    for (let look = 0; look < 3 && !shows(nodes); look++) {
      await pause(1000)
      nodes = await read()
    }
    return nodes
  }

  progress('opening the umpire schedule')
  await openPath(phone, `umpires/${ids.league}`)
  await visible(m, 'Umpire')
  await pause(1500)
  progress('reading the page it opens on')
  const opened = await settledOn(phone, { id: `${ROW}${ids.nextGame}` })
  const anchor = byId(opened, `${ROW}${ids.nextGame}`)
  expect(anchor, "opens on the rule's game").not.equals(undefined)
  expect(
    Math.abs(anchor!.bounds!.y - stackBottom(opened)),
    `the row is at ${anchor!.bounds!.y}, the header ends at ${stackBottom(opened)}`
  ).lessThanOrEqual(slack(opened))
  progress('checkpoint umpire-table')
  await ctx.checkpoint('umpire-table', { expect: [{ text: 'Umpire' }] })

  // Up past the rows the first page holds: the reader's row stays put as
  // each older page lands above it.
  const next = Number(ids.nextGamePlace)
  let least = leastPlace(opened, ROW, ids.gamePrefix)
  let latest = opened
  for (
    let swipe = 0;
    swipe < SWIPES_PAST_A_PAGE * 3 && !(least <= next - PAGE_ROWS);
    swipe++
  ) {
    progress(`swipe ${swipe + 1} up to the older rows, read from ${least}`)
    await m.swipe({ start: '50%, 40%', end: '50%, 75%', duration: 600 })
    const passing = await glance(phone)
    const under = rowBelow(passing, ROW, stackBottom(passing))?.id
    const moving =
      under == null
        ? await settled(m)
        : await settledOn(phone, { id: under }, passing)
    const reader = rowBelow(moving, ROW, stackBottom(moving))
    expect(reader, 'a row under the sticky header').not.equals(undefined)
    await pause(1500)
    const later = await settledOn(phone, { id: reader!.id! })
    latest = later
    const landed = byId(later, reader!.id!)
    expect(landed, 'the reader kept their row').not.equals(undefined)
    expect(
      Math.abs(landed!.bounds!.y - reader!.bounds!.y),
      `the reader's row moved from ${reader!.bounds!.y} to ${landed!.bounds!.y}`
    ).lessThanOrEqual(slack(later))
    const seen = leastPlace(later, ROW, ids.gamePrefix)
    if (!Number.isNaN(seen))
      least = Number.isNaN(least) ? seen : Math.min(least, seen)
  }
  expect(least, 'older rows are read').lessThanOrEqual(next - PAGE_ROWS)

  // Down past the first page's end, then sideways, header and all.
  const atSignup = await scrollTo(`${ROW}${gameId}`, latest)
  // Home team stands left of Away team, which a narrow phone has not on
  // screen yet (Android lists only what is).
  const headed = leftOf(atSignup, 'Home team')
  progress('sliding the table sideways')
  await m.swipe({ start: '80%, 60%', end: '30%, 60%', duration: 600 })
  const across = await settledOn(phone, { id: `${ROW}${gameId}` })
  expect(leftOf(across, 'Away team'), 'Away team comes on screen').lessThan(
    screenOf(across).x + screenOf(across).width
  )
  if (across.some(node => node.text === 'Home team' && node.bounds != null))
    expect(
      leftOf(across, 'Home team'),
      'the header goes with the table'
    ).lessThan(headed)
  progress('checkpoint umpire-sideways')
  await ctx.checkpoint('umpire-sideways', { expect: [{ text: 'Away team' }] })

  // Typed, and dragged away from: the drag takes the keyboard, which saves.
  progress('typing a note')
  let atNote = across
  for (let look = 0; look < 6; look++) {
    const cell = byId(atNote, noteId)
    if (cell != null && onScreen(atNote, cell)) break
    atNote = await slideTo(atNote, cell, { start: '80%, 60%', end: '30%, 60%' })
  }
  await m.tapOn({ id: noteId, timeout: 15000 })
  await m.inputText({ text: 'Demo stripes' })
  await pause(600)
  // Above the keyboard: a drag that starts on it does not reach the page.
  for (let swipe = 0; swipe < 4; swipe++)
    await m.swipe({ start: '50%, 55%', end: '50%, 30%', duration: 300 })
  // Looked for before anything else moves the page: another drag would close it.
  const editor = (nodes: ViewNode[]): ViewNode | undefined =>
    byId(nodes, `umpire-note-input-${gameId}-${noteType}`)
  const dragged = await awaited(
    await glance(phone),
    nodes => editor(nodes) == null,
    async () => await glance(phone)
  )
  expect(
    editor(dragged),
    'the drag took the keyboard and closed the editor'
  ).equals(undefined)
  // The open editor's field has its own id, so go by the row.
  let atRow = await scrollTo(`${ROW}${gameId}`, dragged)
  // A saved cell's words are not in the tree: what the server holds is read.
  const control = ctx.stack.control
  if (control == null)
    throw new BlockedError(
      'the stack has no control route to read the note back'
    )
  progress('checkpoint umpire-note-saved')
  await ctx.checkpoint('umpire-note-saved', {
    expect: [{ id: `${ROW}${gameId}` }],
    readBack: async () => {
      let value: unknown
      for (let wait = 0; wait < 20 && value !== 'Demo stripes'; wait++) {
        const { rows } = await control.sql(
          'select value from game_umpire_notes where game_id = $1 and note_type_id = $2',
          [gameId, noteType]
        )
        value = rows[0]?.value
        if (value !== 'Demo stripes') await pause(500)
      }
      expect(value, 'the drag saved the note').equals('Demo stripes')
    }
  })

  // A sign-up on that row, which leaves the page where it is.
  progress('signing up')
  for (let look = 0; look < 12; look++) {
    const nodes = atRow
    const buttons = nodes.filter(
      node =>
        node.text === 'Sign Up' && node.bounds != null && onRow(nodes, node)
    )
    const button = buttons.find(node => onScreen(nodes, node))
    if (button != null) {
      const before = byId(nodes, `${ROW}${gameId}`)!.bounds!.y
      await tapAt(m, button.bounds!)
      await tap(m, 'Confirm')
      await pause(1000)
      atRow = await settledOn(phone, { id: `${ROW}${gameId}` })
      const after = byId(atRow, `${ROW}${gameId}`)
      expect(after, 'the row stays drawn').not.equals(undefined)
      expect(
        Math.abs(after!.bounds!.y - before),
        'the page stays where it is'
      ).lessThanOrEqual(slack(nodes))
      break
    }
    expect(look, 'a Sign Up on the row').not.equals(11)
    atRow = await slideTo(atRow, nearest(nodes, buttons), {
      start: '30%, 60%',
      end: '80%, 60%'
    })
  }
  progress('opening the leaderboard')
  await tapHighest('Leaderboard', atRow)
  await visible(m, 'SCHEDULED AND COMPLETED GAMES')
  progress('checkpoint umpire-leaderboard')
  await ctx.checkpoint('umpire-leaderboard', {
    expect: [{ text: 'SCHEDULED AND COMPLETED GAMES' }]
  })
  await tapHighest('Schedule')
  atRow = await scrollTo(`${ROW}${gameId}`)

  // And taken off again, the same way.
  progress('taking the sign-up off')
  const signedUp = (
    nodes: ViewNode[]
  ): { nodes: ViewNode[]; named: ViewNode | undefined } => ({
    nodes,
    named: nodes.find(
      node =>
        node.text?.includes(', uty_') === true &&
        node.text.startsWith('Babe R') &&
        onRow(nodes, node)
    )
  })
  // The Leaderboard pill unmounts the table, so it comes back at its left
  // edge, the positions off to the right. An iOS tree holds the name there
  // and goes by its place; an Android tree holds only the cells on the
  // screen, so there the header's drawn headings say which way they lie.
  let found = signedUp(atRow)
  for (
    let swipe = 0;
    swipe < 12 && !(found.named != null && onScreen(found.nodes, found.named));
    swipe++
  ) {
    const side =
      found.named?.bounds == null
        ? columnsSide(
            found.nodes,
            'umpire-table-header',
            BEFORE_POSITIONS,
            AFTER_POSITIONS
          )
        : found.named.bounds.x > screenOf(found.nodes).x
          ? 'later'
          : 'earlier'
    if (side == null) {
      await pause(1000)
      found = signedUp(await settledOn(phone, { id: `${ROW}${gameId}` }))
      continue
    }
    found = signedUp(
      await slideTo(
        found.nodes,
        found.named,
        side === 'later'
          ? { start: '80%, 60%', end: '45%, 60%' }
          : { start: '45%, 60%', end: '80%, 60%' }
      )
    )
  }
  expect(found.named?.bounds, 'the sign-up shows on its row').not.equals(
    undefined
  )
  expect(
    onScreen(found.nodes, found.named!),
    'the sign-up is on the screen'
  ).equals(true)
  await tapAt(m, found.named!.bounds!)
  await choose(phone, 'Remove assignment')
  await pause(1000)
  const signUpBack = (nodes: ViewNode[]): boolean =>
    nodes.some(node => node.text === 'Sign Up' && onRow(nodes, node))
  // The game's other places say Sign Up all along, so the name must go too.
  const takenOff = (nodes: ViewNode[]): boolean =>
    signedUp(nodes).named == null && signUpBack(nodes)
  const atRemoved = async (): Promise<ViewNode[]> =>
    await settledOn(phone, { id: `${ROW}${gameId}` })
  const removed = await awaited(await atRemoved(), takenOff, atRemoved)
  expect(
    byId(removed, `${ROW}${gameId}`),
    'the page stays where it is'
  ).not.equals(undefined)
  expect(signedUp(removed).named?.text, 'the sign-up is off the row').equals(
    undefined
  )
  expect(signUpBack(removed), 'Sign Up is back').equals(true)
  const reads = readCounts(m)
  progress(
    `done: ${reads.whole} whole reads and ${reads.parts} of one part, the checkpoints' not counted`
  )
}

/** The umpire schedule's sorts: on one line, the Then by sheet, Cancel and Remove sort. */
async function umpireSort({ ctx, phone, world }: Run): Promise<void> {
  const { m, platform, android } = phone
  const middle = (node: ViewNode): number =>
    node.bounds!.y + node.bounds!.height / 2
  /**
   * Up to the filter row above the table, which opens on its next game far
   * down: a tap on the status bar scrolls the page to its top, and a drag
   * down after it if the rows read above moved it. Android has no tap on the
   * status bar to go to the top, so there the page is flung up through every
   * older page, about 200 rows of the world's above its next game.
   */
  const toRow = async (): Promise<ViewNode[]> => {
    for (let turn = 0; turn < (android ? 60 : 12); turn++) {
      const nodes = await settled(m)
      const row = byId(nodes, 'umpire-sort-1')
      const screen = screenOf(nodes)
      if (
        row != null &&
        row.bounds!.y >= screen.y &&
        row.bounds!.y < screen.y + LOWEST_ROW * scaleOf(nodes)
      )
        return nodes
      if (!android && turn % 3 === 0) await m.tapOnPoint({ point: '50%, 1%' })
      else await m.swipe({ start: '50%, 30%', end: '50%, 85%', duration: 200 })
      await pause(1200)
    }
    throw new Error('Never reached the filter row')
  }
  /** Taps a node by its test id, at its middle. */
  const tapId = async (id: string): Promise<void> => {
    if (/^umpire-sort-(1|2|add)$/.test(id)) await toRow()
    let found: ViewNode | undefined
    for (let read = 0; read < 10 && found == null; read++) {
      found = byId(await all(m), id)
      if (found == null) await pause(500)
    }
    if (found == null) throw new Error(`No ${id}`)
    await tapAt(m, found.bounds!)
    await pause(900)
  }

  // 1. Filters, then the Date and Division sorts, on one line; Division after
  //    Date in the sticky header.
  await openPath(phone, `umpires/${world.ids.league}`)
  await visible(m, 'Umpire')
  await pause(1500)
  const opened = await toRow()
  const slack = PINNED_SLACK * scaleOf(opened)
  const first = byId(opened, 'umpire-sort-1')
  const second = byId(opened, 'umpire-sort-2')
  expect(first != null && second != null, 'both sort pills').equals(true)
  expect(byId(opened, 'umpire-sort-add')).equals(undefined)
  expect(byId(opened, 'umpire-save-sort'), 'no sort of its own yet').equals(
    undefined
  )
  // A labelled control reads as its label in the tree.
  const filter = opened.find(
    node =>
      (node.text === 'Schedule filters' ||
        node.text?.startsWith('Filter') === true) &&
      node.bounds != null
  )
  expect(filter, 'the filter button').not.equals(undefined)
  for (const pill of [first!, second!])
    expect(
      Math.abs(middle(pill) - middle(filter!)),
      `${pill.id} at ${middle(pill)}, the filter at ${middle(filter!)}`
    ).lessThanOrEqual(slack)
  expect(first!.bounds!.x, 'sorts after Filters').greaterThan(filter!.bounds!.x)
  expect(second!.bounds!.x, 'Division after Date').greaterThan(first!.bounds!.x)
  const division = opened.find(
    node => node.text === 'Division' && node.bounds != null
  )
  expect(division, 'a Division heading').not.equals(undefined)
  // The heading, not the Date sort pill: the Date nearest Division's line.
  const date = opened
    .filter(node => node.text === 'Date' && node.bounds != null)
    .sort(
      (a, b) =>
        Math.abs(middle(a) - middle(division!)) -
        Math.abs(middle(b) - middle(division!))
    )[0]
  expect(date, 'a Date heading').not.equals(undefined)
  expect(division!.bounds!.x, 'Division follows Date').greaterThan(
    date.bounds!.x
  )
  expect(
    Math.abs(middle(division!) - middle(date)),
    'Division on the Date heading’s line'
  ).lessThanOrEqual(slack)
  await ctx.checkpoint('umpire-sort-row', {
    expect: [{ id: 'umpire-sort-1' }, { id: 'umpire-sort-2' }]
  })

  // 2. The second pill slides up "Then by", a wheel, Done, Remove sort and
  //    Cancel. iOS's wheel is the system's; Android's a column of rows.
  await tapId('umpire-sort-2')
  await visible(m, 'Then by')
  const sheet = await settled(m)
  for (const id of [
    'umpire-sort-done',
    'umpire-sort-remove',
    'umpire-sort-cancel'
  ])
    expect(byId(sheet, id), `${id} on the sheet`).not.equals(undefined)
  if (platform === 'ios') {
    const wheel = await wheelAt(m)
    expect(wheel.text ?? '', `the wheel reads ${wheel.text}`).satisfy(
      (text: string) => text.startsWith(THEN_BY[0])
    )
  } else {
    const row = byId(sheet, 'umpire-sort-wheel-0')
    expect(row, 'the wheel’s first row').not.equals(undefined)
    if ((row!.text ?? '') !== '') expect(row!.text).includes(THEN_BY[0])
  }
  await ctx.checkpoint('umpire-sort-sheet', { expect: [{ text: 'Then by' }] })

  // 3. Turned a row at a time to Certification A→Z, and Done.
  const certification = 'Certification · A to Z'
  if (platform === 'ios')
    await turnWheel(
      m,
      async (): Promise<WheelNode> => await wheelAt(m),
      certification,
      THEN_BY
    )
  else {
    // A column of three rows, from the first: Certification is brought up a
    // row at a time.
    await turnColumn(
      m,
      'umpire-sort-wheel',
      THEN_BY.map((label, index) => String(index)),
      String(THEN_BY.indexOf(certification))
    )
    await pause(300)
  }
  await tapId('umpire-sort-done')
  expect(byId(await settled(m), 'umpire-sort-done'), 'closed').equals(undefined)
  // A new sort opens the table on its next game again, far down: an Android
  // tree holds only what is on the screen, so the row is brought back first.
  const chosen = await toRow()
  expect(
    readsCertification(chosen),
    'the second pill reads Certification'
  ).equals(true)
  // The page now reads in a sort of its own: a league administrator is
  // offered to save it.
  // A narrow phone's row runs past its right edge, so it is slid along to it.
  const line = Math.round(middle(byId(chosen, 'umpire-sort-2')!))
  const { x: left, width } = screenOf(chosen)
  const slide = async (from: number, to: number): Promise<void> => {
    await m.swipe({
      start: `${Math.round(left + width * from)},${line}`,
      end: `${Math.round(left + width * to)},${line}`,
      duration: 600
    })
    await pause(800)
  }
  let offered = false
  let slid = false
  for (let wait = 0; wait < 20; wait++) {
    const save = byId(await all(m), 'umpire-save-sort')?.bounds
    offered = save != null && save.x + save.width / 2 < left + width
    if (offered) break
    if (save != null || wait >= 6) {
      await slide(0.8, 0.3)
      slid = true
    } else await pause(500)
  }
  expect(offered, 'the page reads Date, then Certification').equals(true)
  await ctx.checkpoint('umpire-sort-chosen', {
    expect: [{ id: 'umpire-save-sort' }]
  })
  if (slid) await slide(0.3, 0.9)

  // 4. Cancel changes nothing; Remove sort brings back + Sort.
  await tapId('umpire-sort-2')
  await visible(m, 'Then by')
  await tapId('umpire-sort-cancel')
  expect(byId(await settled(m), 'umpire-sort-cancel')).equals(undefined)
  const kept = await toRow()
  expect(readsCertification(kept), 'Cancel keeps Certification').equals(true)
  await tapId('umpire-sort-2')
  await visible(m, 'Then by')
  await tapId('umpire-sort-remove')
  const removed = await toRow()
  expect(byId(removed, 'umpire-sort-add'), '+ Sort is back').not.equals(
    undefined
  )
  expect(byId(removed, 'umpire-sort-2')).equals(undefined)
  await ctx.checkpoint('umpire-sort-removed', {
    expect: [{ id: 'umpire-sort-add' }]
  })
}

/** The division priorities: Sort, a drag, Cancel, Save, and Division 1→9 follows. */
async function umpireRequirements({ ctx, phone, world }: Run): Promise<void> {
  const { m } = phone
  const league = world.ids.league
  const requirements = `groups/league/${league}/umpire-requirements`
  const order = async (): Promise<string[]> => divisionOrder(await settled(m))
  const tapId = async (id: string): Promise<void> => {
    let found: ViewNode | undefined
    for (let read = 0; read < 10 && found == null; read++) {
      found = byId(await all(m), id)
      if (found == null) await pause(500)
    }
    if (found == null) throw new Error(`No ${id}`)
    await tapAt(m, found.bounds!)
    await pause(900)
  }
  /** Into reorder mode: Sort, then a grip by each division. */
  const reorder = async (): Promise<ViewNode[]> => {
    await tapId('division-priority-sort')
    for (let read = 0; read < 10; read++) {
      const nodes = await settled(m)
      if (grips(nodes).length === 2) return nodes
      await pause(500)
    }
    expect.fail('No grips after Sort')
  }
  /** Demo Regular, by its grip, onto the top edge of the first row. */
  const dragRegularUp = async (): Promise<void> => {
    const nodes = await settled(m)
    const grip = gripOf(nodes, 'Demo Regular')
    const rows = nodes
      .filter(
        node =>
          node.id?.startsWith('division-priority-row-') === true &&
          node.bounds != null
      )
      .sort((a, b) => a.bounds!.y - b.bounds!.y)
    expect(grip != null && rows.length === 2, 'a grip and rows').equals(true)
    const top = rows[0].bounds!
    await m.dragAndDrop({
      from: { point: centre(grip!.bounds!) },
      to: {
        point: `${Math.round(top.x + top.width / 2)},${Math.round(top.y + 4 * scaleOf(nodes))}`
      },
      holdDuration: 1000,
      duration: 1500
    })
    await pause(1200)
  }
  const api = await personApi(ctx.stack.origin, world.accounts.person)
  /** The division of the schedule's top row under Division 1→9. */
  const topDivision = async (): Promise<string> => {
    const path = `/leagues/${league}/umpire-schedule?sort=divisionPriority&paged=1&limit=1`
    const { status, text } = await api.get(path)
    expect(status, text).equals(200)
    // A paged answer holds its rows in `items`.
    const body = JSON.parse(text) as { items: Array<{ divisionName: string }> }
    expect(body.items.length, 'a top row').greaterThan(0)
    return body.items[0].divisionName
  }

  // 1. Sort at the list's upper right; reorder mode shows grips, a red
  //    Cancel and Save, and no checkbox. The list reads by name.
  await openPath(phone, requirements)
  await visible(m, 'Set Umpire Requirements')
  await visible(m, 'Demo Regular')
  const read = await order()
  expect(read).deep.equals(['Demo Playoffs', 'Demo Regular'])
  const before = await topDivision()
  expect(before, 'Division 1→9 reads by name').equals('Demo Playoffs')
  const opened = await settled(m)
  const sort = byId(opened, 'division-priority-sort')
  const list = byId(opened, 'division-priority-list')
  expect(sort != null && list != null, 'Sort and the list').equals(true)
  expect(
    sort!.bounds!.y + sort!.bounds!.height,
    'Sort above the list'
  ).lessThanOrEqual(list!.bounds!.y + 1)
  expect(
    Math.abs(
      sort!.bounds!.x +
        sort!.bounds!.width -
        (list!.bounds!.x + list!.bounds!.width)
    ),
    'Sort at the right'
  ).lessThanOrEqual(4 * scaleOf(opened))
  const reordering = await reorder()
  expect(
    byId(reordering, 'division-priority-sort')?.text,
    'Sort reads Cancel'
  ).equals('Cancel sorting divisions')
  expect(byId(reordering, 'division-priority-save'), 'Save').not.equals(
    undefined
  )
  expect(
    reordering.some(node => node.text?.startsWith('Select Demo') === true),
    'no checkbox in reorder mode'
  ).equals(false)
  await ctx.checkpoint('requirements-reorder', {
    expect: [{ id: 'division-priority-save' }]
  })

  // 2. A touch drag of Demo Regular above Demo Playoffs, then Cancel.
  await dragRegularUp()
  expect(await order(), 'the drag moved Demo Regular up').deep.equals([
    'Demo Regular',
    'Demo Playoffs'
  ])
  await tapId('division-priority-sort')
  // The grips leave the page once they have gone.
  let left = grips(await settled(m)).length
  for (let look = 0; look < 10 && left > 0; look++) {
    await pause(300)
    left = grips(await settled(m)).length
  }
  expect(left, 'Cancel left').equals(0)
  expect(await order(), 'Cancel restored the order').deep.equals(read)
  await ctx.checkpoint('requirements-cancel', {
    expect: [{ id: 'division-priority-sort' }]
  })

  // 3. The drag again, and Save.
  await reorder()
  await dragRegularUp()
  expect(await order()).deep.equals(['Demo Regular', 'Demo Playoffs'])
  await tapId('division-priority-save')
  for (let wait = 0; wait < 20; wait++) {
    if (grips(await all(m)).length === 0) break
    await pause(500)
  }
  const saved = await order()
  expect(saved).deep.equals(['Demo Regular', 'Demo Playoffs'])
  expect(saved, 'the saved order is not the read').not.deep.equals(read)
  await ctx.checkpoint('requirements-reordered', {
    expect: [{ text: 'Demo Regular' }]
  })
  await openPath(phone, requirements)
  await visible(m, 'Demo Regular')
  await pause(1500)
  expect(await order(), 'the server keeps the order').deep.equals([
    'Demo Regular',
    'Demo Playoffs'
  ])

  // 4. Division 1→9 follows it.
  const after = await topDivision()
  expect(after, 'Division 1→9 follows the order').equals('Demo Regular')
  expect(after).not.equals(before)
  await openPath(phone, `umpires/${league}?sort=divisionPriority`)
  await visible(m, 'Division', 30000)
}

const scenario =
  (run: (given: Run) => Promise<void>) =>
  async (ctx: HarnessContext): Promise<void> => {
    await run(await begin(ctx))
  }

export default defineHarness({
  id: 'app-shell/lists/long-lists-phone',
  title:
    'Long lists on a phone page as they scroll, open at the next game and keep the reader’s row',
  kind: 'e2e',
  covers: ['src/app/screens/**', 'src/app/umpires/**', 'src/app/components/**'],
  stack: 'isolated',
  fixtures: ['long-lists'],
  exclusive: false,
  surfaces: {
    'ios-app': {
      devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'allowed' }]
    },
    'android-app': {
      devices: [
        { role: 'phone', needs: ['android-phone'], simulator: 'allowed' }
      ]
    }
  },
  services: [],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 40,
  guards: [],
  faults: ['api-500', 'wrong-data', 'not-saved'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'team-schedule': scenario(teamSchedule),
    'division-pills': scenario(divisionPills),
    'notification-pages': scenario(notificationPages),
    'player-highlights': scenario(playerHighlights),
    'game-highlights': scenario(gameHighlights),
    'umpire-schedule': scenario(umpireSchedule),
    'umpire-sort': scenario(umpireSort),
    'umpire-requirements': scenario(umpireRequirements)
  }
})
