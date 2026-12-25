import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import type { HarnessContext } from '../../../core/spec'
import { STILL_MS } from '../../../core/typeInto'
import { recordScreen } from '../../../core/video'
import { withReduceMotion } from '../../../rigs/app/tabBarMotion'
import {
  enterPlayerName,
  label,
  type Node,
  OFFLINE_LINE,
  OFFLINE_MASK,
  offlineLineLit,
  type OfflinePhone,
  openOfflinePhone,
  pauseMs,
  type Rect
} from '../../../rigs/platform/offlineScreens'
import {
  apiRequests,
  NAMES,
  offlineSpec,
  offlineWorld,
  scoringOnline,
  swapSides,
  untilQuiet
} from '../../../rigs/platform/offlineSpec'
import {
  clear,
  drop,
  stall,
  whileShaped
} from '../../../rigs/platform/phoneNetwork'
import {
  gameWrites,
  type WriteKind,
  writeOrder
} from '../../../rigs/platform/requestLog'
import { recordedSwap } from '../../../rigs/platform/swapTiming'
import {
  DRAIN_MS,
  EXIT_MS,
  type LineSample,
  stallDeadline,
  SWAP_MS,
  withinBudget
} from '../../../rigs/platform/timing'
import { scorerOn } from '../../../rigs/scoring/scorerSheets'
import { tapPoint } from '../../../rigs/tapPoint'

/**
 * The scorer on a stalled link: the phone's traffic held 30 s each way
 * (maestro-d traffic shaping), well past the app's 10 s request deadline.
 * Scoring's own offline line waits for the deadline; Confirm Swap, the
 * defensive sheet's Refresh and leaving scoring never wait on the network;
 * and once the link is back, everything queued reaches the stack with the
 * app left in front. Each scenario opens scoring on a fresh world's
 * upcoming game online first, and clears the link whatever happens.
 */

const golden = { mask: OFFLINE_MASK }
const names = { opened: NAMES.opened, opponent: NAMES.opponent }

/** The player roster-status-line creates under Reduce Motion. */
const JOINER = { first: 'Larry', last: 'Doby' }
/** His card, by the start of its label: the sheet may draw him short. */
const JOINER_CARD = /^Larry D(oby)?,/
/** A number that sorts him to the list's top, past the cards above him. */
const JOINER_JERSEY = '0'

/** Set Team Rosters' tab `name` (Roster, Lineup, Defense), in the sheet's header. */
async function rosterTab(phone: OfflinePhone, name: string): Promise<void> {
  await phone.tap(new RegExp(`^${name}$`), 10000, phone.upper(0.45))
}

/** Waits for `name`'s node to read the same frame on two reads `STILL_MS` apart. */
async function heldStill(
  phone: OfflinePhone,
  name: RegExp,
  timeout = 15000
): Promise<void> {
  const end = Date.now() + timeout
  let last: string | undefined
  while (Date.now() < end) {
    const frame = JSON.stringify((await phone.find(name))?.bounds ?? null)
    if (frame === last) return
    last = frame
    await pauseMs(STILL_MS)
  }
}

/** A team player's card on the Roster tab, which opens his Settings. */
async function teamCard(phone: OfflinePhone): Promise<void> {
  const card = (await phone.nodes()).find(
    n =>
      (n.type ?? '').includes('Button') &&
      label(n).endsWith('edit settings') &&
      !label(n).includes('game-only player') &&
      phone.onScreen(n) &&
      phone.aboveTabBar(n)
  )
  if (card == null)
    throw new Error('no team player card on the Roster tab to open')
  await phone.tapNode(card)
}

/** Create Player on the Roster tab with the iPhone's keyboard; his card joins. */
async function createJoiner(
  ctx: HarnessContext,
  phone: OfflinePhone
): Promise<void> {
  const { m } = phone
  await phone.reveal(/^Create Player$/)
  await phone.tap(/^Create Player$/)
  const sheet = scorerOn(m, ctx.surface, ctx.stack.origin, name =>
    ctx.artifact(name)
  )
  await enterPlayerName(sheet, JOINER)
  // Return moves on to the jersey, whose number pad only its Done closes.
  await m.pressKey({ key: 'Enter' })
  await m.tapOn({ text: 'Done' })
  await phone.tapTopButton(/^Create Player$/)
  if ((await phone.waitFor(JOINER_CARD, 15000)) == null)
    throw new Error(`${JOINER.first} ${JOINER.last}'s card did not join`)
}

/** His card, Edit Player, a number that moves him up; Save Player. */
async function renumberJoiner(
  ctx: HarnessContext,
  phone: OfflinePhone
): Promise<void> {
  await phone.tap(JOINER_CARD)
  const sheet = scorerOn(phone.m, ctx.surface, ctx.stack.origin, name =>
    ctx.artifact(name)
  )
  await sheet.input('Jersey Number', JOINER_JERSEY)
  await phone.m.tapOn({ text: 'Done' })
  await phone.tapTopButton(/^Save Player$/)
  if ((await phone.gone(/^Edit Player$/, 10000)) == null)
    throw new Error('Edit Player did not close on Save Player')
}

/** `text` as a pattern of itself. */
const literal = (text: string): string =>
  text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Whether `n`'s centre lies inside `box`. */
const inside =
  (box: Node) =>
  (n: Node): boolean => {
    const a = box.bounds
    const b = n.bounds
    if (a == null || b == null || n === box) return false
    const x = b.x + b.width / 2
    const y = b.y + b.height / 2
    return x >= a.x && x <= a.x + a.width && y >= a.y && y <= a.y + a.height
  }

/** Lineup's Roster column, and the cards in it. */
const ROSTER_COLUMN = /^Roster players$/
const ADD_TO_LINEUP = /^Add (.+) to Lineup$/
/** Defense's roster grid (a test id), and any card in it: his full name. */
const DEFENSE_GRID = /^Defense roster grid$/
const GRID_CARD = /^(.+)$/
/** The field's P position, empty or filled. */
const FIELD_P = /^((Clear|Assign) P(, .*)?|P, Unassigned)$/

/**
 * A card on screen in `column` whose label `card` matches, and the player it
 * names (`card`'s first group). Undefined when the column has none.
 */
async function cardIn(
  phone: OfflinePhone,
  column: RegExp,
  card: RegExp
): Promise<{ node: Node; name: string; column: Node } | undefined> {
  const all = await phone.nodes()
  const box = all.find(
    n => (column.test(label(n)) || column.test(n.id ?? '')) && phone.onScreen(n)
  )
  if (box == null) return undefined
  const found = all.find(
    n =>
      card.test(label(n)) &&
      !column.test(label(n)) &&
      phone.onScreen(n) &&
      phone.aboveTabBar(n) &&
      inside(box)(n)
  )
  const name = found == null ? undefined : card.exec(label(found))?.[1]
  return found == null || name == null
    ? undefined
    : { node: found, name, column: box }
}

/**
 * Swipes a card from its grip, the three bars at its left, to `to` over a
 * second: the grip lifts the card at once, with no hold.
 */
async function swipeFromGrip(
  phone: OfflinePhone,
  card: Node,
  to: { x: number; y: number }
): Promise<void> {
  const b = card.bounds!
  await phone.m.swipe({
    startX: Math.round(b.x + 14),
    startY: Math.round(b.y + b.height / 2),
    endX: Math.round(to.x),
    endY: Math.round(to.y),
    duration: 1000
  })
}

/**
 * Before drag-after-fade's films: a card on Lineup's Roster column and one in
 * Defense's grid, for its two drags. Nine a side start in the order and on
 * the field, so a lineup player is removed and P cleared where none shows.
 */
async function freeCards(phone: OfflinePhone): Promise<void> {
  await rosterTab(phone, 'Lineup')
  await phone.waitFor(/^Batting lineup$/, 10000)
  if ((await cardIn(phone, ROSTER_COLUMN, ADD_TO_LINEUP)) == null)
    await phone.tap(/^Remove /, 10000)
  await rosterTab(phone, 'Defense')
  await phone.waitFor(DEFENSE_GRID, 10000)
  if ((await cardIn(phone, DEFENSE_GRID, GRID_CARD)) == null)
    await phone.tap(/^Clear P(, .*)?$/, 10000)
  await rosterTab(phone, 'Roster')
}

/** What roster-notice-overlay reads under the notice on every tab. */
const UNDER_NOTICE: Record<string, RegExp> = {
  sheet: /^Scoring sheet$/,
  bar: /^Roster footer bar$/,
  cancel: /^Cancel$/,
  save: /^Save Rosters$/,
  mic: /^Roster mic$/
}
/** And the lists of each tab. */
const TAB_LISTS: Record<string, Record<string, RegExp>> = {
  Roster: { list: /^Edit roster players$/ },
  Lineup: { lineup: /^Batting lineup$/, column: ROSTER_COLUMN },
  Defense: { grid: DEFENSE_GRID }
}
/** The footer's parts, whose lowest edge must clear the notice strip. */
const FOOTER_PARTS = ['bar', 'cancel', 'save', 'mic']

/**
 * The bounds of what lies under the notice on `tab`, from one hierarchy:
 * the last match of each, as the sheet comes after the screen it covers.
 */
async function boundsUnder(
  phone: OfflinePhone,
  tab: string,
  /** Told whether the offline line was on screen in the same hierarchy. */
  seen?: { line: boolean }
): Promise<Record<string, Rect>> {
  const all = await phone.nodes()
  if (seen != null)
    seen.line = all.some(n => label(n) === OFFLINE_LINE && phone.onScreen(n))
  const read: Record<string, Rect> = {}
  for (const [key, name] of Object.entries({
    ...UNDER_NOTICE,
    ...TAB_LISTS[tab]
  })) {
    const found = all
      .filter(
        n => (name.test(label(n)) || name.test(n.id ?? '')) && phone.onScreen(n)
      )
      .at(-1)
    if (found?.bounds != null) read[key] = found.bounds
  }
  return read
}

/**
 * The offline notice strip's top: the narrowest full-width node holding the
 * notice's line, or the line's own top where the hierarchy has no such node.
 */
async function stripTop(
  phone: OfflinePhone
): Promise<{ top: number; from: string } | undefined> {
  const all = await phone.nodes()
  const line = all.find(n => label(n) === OFFLINE_LINE && phone.onScreen(n))
  const l = line?.bounds
  if (l == null) return undefined
  const strip = all
    .filter(n => {
      const b = n.bounds
      return (
        b != null &&
        n !== line &&
        b.width >= phone.screen.width * 0.9 &&
        b.height < phone.screen.height * 0.2 &&
        b.y <= l.y &&
        b.y + b.height >= l.y + l.height
      )
    })
    .sort((a, b) => a.bounds!.height - b.bounds!.height)[0]
  return strip?.bounds == null
    ? { top: l.y, from: 'line' }
    : { top: strip.bounds.y, from: strip.id ?? strip.type ?? 'strip' }
}

/** Where `read` differs from `before` by more than a pixel, by name. */
function moved(
  before: Record<string, Rect>,
  read: Record<string, Rect>
): string[] {
  return Object.entries(before)
    .filter(([key, was]) => {
      const now = read[key]
      return (
        now == null ||
        (['x', 'y', 'width', 'height'] as const).some(
          edge => Math.abs(now[edge] - was[edge]) > 1
        )
      )
    })
    .map(([key]) => key)
}

/**
 * Opens Set Team Rosters from the scoring menu and goes to `tab`. A narrow
 * phone opens the sheet as tabs; a wide one on Roster too.
 */
async function openRostersOn(
  phone: OfflinePhone,
  tab: string,
  /** Run with the menu open, just before the sheet is asked for. */
  beforeOpen?: () => Promise<void>
): Promise<void> {
  await phone.tap(/^Open scoring menu$/)
  await beforeOpen?.()
  await phone.tap(/^Set Team Rosters$/)
  await phone.waitFor(/^Save Rosters$/, 30000)
  if ((await phone.find(new RegExp(`^${tab}$`), phone.upper(0.45))) != null)
    await rosterTab(phone, tab)
}

/**
 * One tab's reads: the sheet online, then, opened over a dropped link,
 * before the notice, with it, and once it has gone.
 */
interface NoticeReads {
  tab: string
  online?: Record<string, Rect>
  /** Whether the offline line already showed when `before` was read. */
  early?: boolean
  before: Record<string, Rect>
  showing?: Record<string, Rect>
  strip?: { top: number; from: string }
  after?: Record<string, Rect>
}

export default offlineSpec({
  id: 'platform/offline/stalled-link',
  title:
    'On a stalled link scoring waits only for its deadline, Confirm Swap, Refresh and leaving scoring never wait, and the queue drains without a relaunch',
  fixtures: ['offline-cache'],
  minutes: 15,
  // The scenarios that shape the phone's link through Mason (phoneNetwork).
  scenarioNeeds: {
    'stall-deadline': ['network-shaping'],
    'swap-stalled': ['network-shaping'],
    'refresh-stalled': ['network-shaping'],
    'exit-stalled': ['network-shaping'],
    'drain-without-relaunch': ['network-shaping'],
    'roster-notice-overlay': ['network-shaping'],
    // It also turns the iPhone's Reduce Motion on and back (withReduceMotion).
    'roster-status-line': ['network-shaping', 'appearance']
  },
  // withReduceMotion drives the iPhone's Settings app; Android has no path.
  scenarioOn: {
    'roster-status-line': ['ios-app'],
    'roster-notice-overlay': ['ios-app', 'android-app']
  },
  scenarios: {
    'stall-deadline': async ctx => {
      await offlineWorld(ctx)
      const phone = await openOfflinePhone(ctx, 'scorer')
      await whileShaped(phone.m, async () => {
        await scoringOnline(phone)
        // From a quiet phone: a request in flight when the link stalls would
        // reach its own deadline first.
        const since = Date.now()
        let online = 1
        for (let i = 0; i < 120 && online >= 0.3; i++) {
          online = offlineLineLit(await phone.png())
          if (online >= 0.3) await pauseMs(1000)
        }
        await untilQuiet(ctx, since)
        const ball = await phone.waitFor(
          /^Ball$/,
          15000,
          n => (n.type ?? '').includes('Button') || phone.platform === 'android'
        )
        if (ball == null)
          throw new Error('no Ball button for the stalled pitch')
        await stall(phone.m)
        const stalledAt = Date.now()
        await phone.tapNode(ball)
        const pitchedAt = Date.now()
        const samples: LineSample[] = []
        while (Date.now() - stalledAt < 45000) {
          const at = Date.now()
          const lit = offlineLineLit(await phone.png())
          samples.push({ stall: at - stalledAt, pitch: at - pitchedAt, lit })
          const first = samples.find(sample => sample.lit > 0.5)
          if (first != null && at - stalledAt > first.stall + 2000) break
        }
        const verdict = stallDeadline(samples)
        const line = (await phone.nodes()).find(
          n =>
            phone.inTabBar(n) &&
            (label(n) === OFFLINE_LINE || n.id === 'scoringNotice')
        )
        await ctx.checkpoint(
          'offline-line-stalled',
          {
            readBack: async () => {
              expect(online, 'the line is gone online first').lessThan(0.3)
              expect(
                verdict.absentEarly,
                `scoring's offline line is absent until 9 s after the stall: ${verdict.detail}`
              ).equals(true)
              expect(
                verdict.shownInTime,
                `it shows by 13 s after the pitch: ${verdict.detail}`
              ).equals(true)
              expect(line, "the lit band is scoring's own line").not.equals(
                undefined
              )
            },
            golden
          },
          phone.m
        )
      })
    },

    'swap-stalled': async ctx => {
      await offlineWorld(ctx)
      const phone = await openOfflinePhone(ctx, 'scorer')
      await whileShaped(phone.m, async () => {
        await scoringOnline(phone)
        await stall(phone.m)
        // The measured swap puts the opened team up to bat: bring the
        // opponent onto the field first when it is not there.
        if ((await phone.battingFirst(names)) === NAMES.opened) {
          await phone.pitch()
          const first = await recordedSwap(phone, 'swap-stalled-first')
          expect(
            first?.exchanged,
            'the first stalled swap exchanged the sides'
          ).equals(true)
        }
        await phone.pitch()
        const read = await recordedSwap(phone, 'swap-stalled', async () => {
          await ctx.checkpoint('swap-stalled-midway', { golden }, phone.m)
        })
        const after = await phone.battingFirst(names)
        await ctx.checkpoint(
          'swap-stalled',
          {
            expect: [{ text: 'Open scoring menu' }],
            readBack: async () => {
              expect(read, 'the sheet offers Confirm Swap').not.equals(
                undefined
              )
              expect(
                withinBudget(read?.timing.ms, SWAP_MS),
                `the swap is drawn without waiting on the link (within ${SWAP_MS} ms of the tap): ${read?.timing.detail}`
              ).equals(true)
              expect(
                read?.sheetOpenMidway,
                'the sheet is closed 2 s after the tap'
              ).equals(false)
              expect(
                read?.painted,
                'the scorer stays drawn, not "Loading game"'
              ).equals(true)
              expect(
                read?.exchanged,
                `the other side is fielding: ${read?.before.join(', ')} -> ${read?.after.join(', ')}`
              ).equals(true)
              expect(after, `${NAMES.opened} bat first after the swap`).equals(
                NAMES.opened
              )
            },
            golden
          },
          phone.m
        )
      })
    },

    'refresh-stalled': async ctx => {
      await offlineWorld(ctx)
      const phone = await openOfflinePhone(ctx, 'scorer')
      await whileShaped(phone.m, async () => {
        await scoringOnline(phone)
        await stall(phone.m)
        const fielder = phone.fielderNodes(await phone.nodes())[0]
        if (fielder == null)
          throw new Error('no fielder nameplate to open the defensive sheet')
        await phone.tapNode(fielder)
        const sheet = await phone.waitFor(
          /^Assign (pitcher|catcher|first base|second base|shortstop|third base|left field|center field|right field)$/,
          10000
        )
        if (sheet?.bounds == null)
          throw new Error('the defensive sheet did not open')
        // Create Player, cancelled, reads the game again behind the sheet. On
        // iOS that sheet over a sheet is not in the hierarchy; its backdrop at
        // the top of the screen cancels it as its Cancel does.
        await phone.tap(
          /^Create Player$/,
          10000,
          n => (n.bounds?.y ?? 0) > phone.screen.height * 0.5
        )
        await pauseMs(1500)
        const nested = (await phone.nodes()).find(
          n =>
            label(n) === 'Cancel' &&
            phone.onScreen(n) &&
            Math.abs((n.bounds?.y ?? 0) - sheet.bounds!.y) > 30
        )
        if (nested != null) await phone.tapNode(nested)
        else
          await phone.m.tapOnPoint(
            tapPoint({
              x: phone.screen.width / 2,
              y: phone.screen.height * 0.12
            })
          )
        await pauseMs(1500)
        const all = await phone.nodes()
        const refreshing = all.some(n =>
          /^Refreshing game\.\.\.$/.test(label(n))
        )
        const choices = all.filter(
          n =>
            label(n).startsWith('Assign ') &&
            (n.type ?? '').includes('Button') &&
            phone.onScreen(n)
        )
        const create = all.find(
          n => label(n) === 'Create Player' && (n.type ?? '').includes('Button')
        )
        await ctx.checkpoint(
          'refresh-stalled',
          {
            expect: [{ text: 'Refreshing game\\.\\.\\.', absent: true }],
            readBack: async () => {
              expect(refreshing, '"Refreshing game..." is not shown').equals(
                false
              )
              expect(choices.length, 'the fielder choices').greaterThan(0)
              expect(
                choices.filter(n => n.enabled === false).length,
                'every fielder choice stays on'
              ).equals(0)
              expect(create?.enabled, 'Create Player stays on').not.equals(
                false
              )
              expect(create, 'Create Player is there').not.equals(undefined)
            },
            golden
          },
          phone.m
        )
      })
    },

    'exit-stalled': async ctx => {
      await offlineWorld(ctx)
      const phone = await openOfflinePhone(ctx, 'scorer')
      await whileShaped(phone.m, async () => {
        await scoringOnline(phone)
        await stall(phone.m)
        await phone.pitch()
        const exited = await phone.exitScoring()
        // tryTap waits 700 ms after its tap; the event screen is asked for
        // from then and must be there at once, painted from the phone.
        const asked = Date.now()
        const left = await phone.waitFor(/^Score$/, 10000)
        const leftMs = left == null ? undefined : Date.now() - asked + 700
        await ctx.checkpoint(
          'exit-stalled',
          {
            expect: [{ text: 'Score' }],
            readBack: async () => {
              expect(exited, 'Exit Current Game').equals(true)
              expect(
                withinBudget(leftMs, EXIT_MS),
                `the event screen shows at once, painted from the phone (${leftMs} ms)`
              ).equals(true)
            },
            golden
          },
          phone.m
        )
        expect(
          await phone.openScoring(),
          'scoring reopens on the stalled link'
        ).equals(true)
        await phone.tap(/^Open scoring menu$/)
        await phone.tap(/^Set Team Rosters$/)
        await pauseMs(1000)
        await phone.rosterSide(NAMES.opened)
        await phone.revealAddExisting()
        const roster = await phone.nodes()
        const addExisting = roster.find(n => label(n) === 'Add Existing Player')
        const createPlayer = roster.find(n => label(n) === 'Create Player')
        await ctx.checkpoint(
          'add-existing-stalled',
          {
            expect: [
              { text: 'Add Existing Player' },
              { text: 'Create Player' }
            ],
            readBack: async () => {
              expect(addExisting?.enabled, 'Add Existing is on').not.equals(
                false
              )
              expect(createPlayer?.enabled, 'Create Player is on').not.equals(
                false
              )
            },
            golden
          },
          phone.m
        )
      })
    },

    'drain-without-relaunch': async ctx => {
      const world = await offlineWorld(ctx)
      const phone = await openOfflinePhone(ctx, 'scorer')
      const entered: WriteKind[] = []
      await whileShaped(phone.m, async () => {
        await scoringOnline(phone)
        await stall(phone.m)
        await phone.pitch()
        entered.push('pitch')
        await swapSides(phone)
        entered.push('swap')
        await drop(phone.m)
        await phone.pitch()
        entered.push('pitch')
        await swapSides(phone)
        entered.push('swap')
        await phone.pitch()
        entered.push('pitch')
        // The app stays in front: the queue must go out on its own.
        const clearedAt = Date.now()
        await clear(phone.m)
        let kinds: WriteKind[] = []
        let quietSince = Date.now()
        while (Date.now() - clearedAt < 90000) {
          const writes = gameWrites(
            await apiRequests(ctx, clearedAt),
            world.upcomingGame
          )
          const now = writes
            .map(row => row.kind)
            .filter((kind): kind is WriteKind => kind !== 'other')
          if (now.length !== kinds.length) {
            kinds = now
            quietSince = Date.now()
          }
          const swaps = kinds.filter(kind => kind === 'swap').length
          if (
            swaps >= 2 &&
            kinds.at(-1) === 'pitch' &&
            Date.now() - quietSince >= 6000
          )
            break
          await pauseMs(3000)
        }
        const rows = gameWrites(
          await apiRequests(ctx, clearedAt),
          world.upcomingGame
        )
        const last =
          rows.length === 0
            ? Infinity
            : Math.max(...rows.map(row => row.at)) - clearedAt
        const order = writeOrder(
          entered,
          rows
            .map(row => row.kind)
            .filter((kind): kind is WriteKind => kind !== 'other')
        )
        await ctx.checkpoint(
          'drained-without-relaunch',
          {
            expect: [{ text: 'Open scoring menu' }],
            readBack: async () => {
              expect(
                order.ok,
                `every queued write, in the order entered: ${order.detail}`
              ).equals(true)
              expect(
                last,
                'the last queued write reaches the stack within 45 s of the clear: a stalled connection is replaced, not waited out'
              ).lessThanOrEqual(DRAIN_MS)
            }
          },
          phone.m
        )
      })
    },

    // The scorekeeper's Set Team Rosters, filmed for review (no golden): a
    // details refresh on a stalled link, the spinner collapsing as it ends;
    // a team switch and a tab return cross-fading; Lineup <-> Defense and a
    // team switch on Lineup cross-fading, and a drag straight after each;
    // then, under the iPhone's Reduce Motion, a card joining, one re-sorted,
    // a team switch and Lineup <-> Defense.
    'roster-status-line': async ctx => {
      await offlineWorld(ctx)
      const phone = await openOfflinePhone(ctx, 'scorer')
      let spinner = false
      let rested = false
      let switched = false
      let returned = false
      let paneled = false
      let intoLineup = false
      let ontoP = false
      let joined = false
      await whileShaped(phone.m, async () => {
        await scoringOnline(phone)
        await phone.tap(/^Open scoring menu$/)
        await phone.tap(/^Set Team Rosters$/)
        await pauseMs(1000)
        await phone.rosterSide(NAMES.opened)
        // A narrow phone opens the sheet as tabs; a wide one on Roster too.
        if ((await phone.find(/^Roster$/, phone.upper(0.45))) != null)
          await rosterTab(phone, 'Roster')
        // Under the app's 10 s request deadline: the refresh ends on its own.
        await stall(phone.m, 4000)
        await recordScreen(
          phone.m,
          ctx.runDir,
          'roster-status-line-ios',
          async () => {
            // Back from a player's Settings the scoring screen is active
            // again and refreshes the game's details, the list's spinner on.
            await teamCard(phone)
            await phone.tap(/^Back$/, 15000)
            spinner =
              (await phone.waitFor(/^Loading team roster$/, 10000)) != null
            await clear(phone.m)
            rested = (await phone.gone(/^Loading team roster$/, 30000)) != null
            await heldStill(phone, /^Create Player$/)
          }
        )
        await recordScreen(
          phone.m,
          ctx.runDir,
          'roster-side-switch-ios',
          async () => {
            await phone.tap(/^Home Team$/)
            switched =
              (await phone.waitFor(/^Edit roster players$/, 10000)) != null
            await pauseMs(1000)
            await phone.tap(/^Away Team$/)
            await pauseMs(1000)
            await rosterTab(phone, 'Lineup')
            await phone.waitFor(/^Batting lineup$/, 10000)
            await pauseMs(1000)
            await rosterTab(phone, 'Roster')
            returned =
              (await phone.waitFor(/^Edit roster players$/, 10000)) != null
            await pauseMs(1000)
          }
        )
        await freeCards(phone)
        await recordScreen(
          phone.m,
          ctx.runDir,
          'roster-lineup-defense-ios',
          async () => {
            await rosterTab(phone, 'Lineup')
            const lined = await phone.waitFor(/^Batting lineup$/, 10000)
            await pauseMs(1000)
            await rosterTab(phone, 'Defense')
            const fielded = await phone.waitFor(DEFENSE_GRID, 10000)
            await pauseMs(1000)
            await rosterTab(phone, 'Lineup')
            const back = await phone.waitFor(/^Batting lineup$/, 10000)
            await pauseMs(1000)
            await phone.tap(/^Home Team$/)
            const home = await phone.waitFor(/^Batting lineup$/, 10000)
            await pauseMs(1000)
            await phone.tap(/^Away Team$/)
            paneled = [lined, fielded, back, home].every(one => one != null)
          }
        )
        await recordScreen(
          phone.m,
          ctx.runDir,
          'roster-drag-after-fade-ios',
          async () => {
            // Straight after the Away layer's fade: a card into the lineup.
            const card = await cardIn(phone, ROSTER_COLUMN, ADD_TO_LINEUP)
            const lineup = await phone.find(/^Batting lineup$/)
            if (card == null || lineup?.bounds == null)
              throw new Error('no Roster card or Batting lineup on Lineup')
            const l = lineup.bounds
            await swipeFromGrip(phone, card.node, {
              x: l.x + l.width / 2,
              y: l.y + l.height * 0.75
            })
            const name = literal(card.name)
            const added = await phone.waitFor(
              new RegExp(`^Reorder ${name}$`),
              10000
            )
            const left = await phone.gone(
              new RegExp(`^Add ${name} to Lineup$`),
              10000
            )
            intoLineup = added != null && left != null
            // Defense, and at once, the Lineup still leaving, a card onto P.
            const defense = await phone.find(/^Defense$/, phone.upper(0.45))
            if (defense == null) throw new Error('no Defense tab')
            await phone.tapNode(defense)
            await phone.waitFor(DEFENSE_GRID, 10000)
            const fielder = await cardIn(phone, DEFENSE_GRID, GRID_CARD)
            const p = (await phone.find(FIELD_P))?.bounds
            if (fielder == null || p == null)
              throw new Error(
                'no card in the Defense grid, or no P on the field'
              )
            await swipeFromGrip(phone, fielder.node, {
              x: p.x + p.width / 2,
              y: p.y + p.height / 2
            })
            const placed = new RegExp(`^${literal(fielder.name)}$`)
            const moved = await phone.gone(
              placed,
              10000,
              inside(fielder.column)
            )
            const filled = await phone.find(/^Clear P(, .*)?$/)
            ontoP = moved != null && filled != null
            await rosterTab(phone, 'Roster')
          }
        )
        await withReduceMotion(phone.m, phone.appId, async () => {
          await recordScreen(
            phone.m,
            ctx.runDir,
            'roster-motion-ios-reduced',
            async () => {
              await createJoiner(ctx, phone)
              joined = true
              await pauseMs(1000)
              await renumberJoiner(ctx, phone)
              await heldStill(phone, JOINER_CARD)
              await phone.tap(/^Home Team$/)
              await pauseMs(1000)
              await phone.tap(/^Away Team$/)
              await pauseMs(1000)
              for (const tab of ['Lineup', 'Defense', 'Lineup']) {
                await rosterTab(phone, tab)
                await pauseMs(1000)
              }
            }
          )
        })
        await ctx.checkpoint(
          'roster-status-line',
          {
            expect: [{ text: 'Save Rosters' }],
            readBack: async () => {
              expect(
                spinner,
                'back from Settings on the stalled link, the Roster list shows its spinner'
              ).equals(true)
              expect(rested, 'the spinner goes once the link clears').equals(
                true
              )
              expect(switched, "Home Team draws Home's list").equals(true)
              expect(returned, 'Lineup → Roster draws the list again').equals(
                true
              )
              expect(
                paneled,
                "Lineup → Defense → Lineup and Home on Lineup draw each tab's panel"
              ).equals(true)
              expect(
                intoLineup,
                'straight after a team switch on Lineup, a roster card dragged into the lineup lands there'
              ).equals(true)
              expect(
                ontoP,
                'straight after Lineup → Defense, a grid card dragged onto P lands there'
              ).equals(true)
              expect(
                joined,
                `${JOINER.first} ${JOINER.last}'s card joins under Reduce Motion`
              ).equals(true)
            }
          },
          phone.m
        )
      })
    },

    // The offline notice arrives over the open Set Team Rosters sheet and
    // leaves, on Roster, Lineup and Defense: it lies over the sheet's
    // bottom, nothing under it moves or resizes, and the footer stays
    // wholly above it.
    'roster-notice-overlay': async ctx => {
      await offlineWorld(ctx)
      const phone = await openOfflinePhone(ctx, 'scorer')
      const reads: NoticeReads[] = []
      await whileShaped(phone.m, async () => {
        await scoringOnline(phone)
        await recordScreen(
          phone.m,
          ctx.runDir,
          `roster-notice-overlay-${phone.platform}`,
          async () => {
            const tabs = ['Roster', 'Lineup', 'Defense']
            for (const tab of tabs) {
              // Online: the sheet as it rests with the server answering,
              // the microphone drawn once dictation's health check answers.
              await openRostersOn(phone, tab)
              await pauseMs(1500)
              await heldStill(phone, /^Save Rosters$/)
              const online = await boundsUnder(phone, tab)
              await phone.tap(/^Cancel$/)
              await phone.gone(/^Save Rosters$/, 15000)
              // An open sheet asks the server nothing by itself, so a link
              // dropped under it goes unnoticed. Opening it is what asks:
              // the roles, rosters and game read behind it and dictation's
              // health check, each given up at the request deadline (10 s),
              // which brings the offline notice in over the open sheet. A
              // read behind the sheet that the network kept from answering
              // keeps what it had, so nothing on the sheet changes with it.
              // `before` is read in that window, with the microphone still
              // waiting for its health check, as it waits under the notice.
              await openRostersOn(phone, tab, async () => {
                await drop(phone.m)
              })
              await pauseMs(1500)
              const seen = { line: false }
              const read: NoticeReads = {
                tab,
                online,
                before: await boundsUnder(phone, tab, seen)
              }
              read.early = seen.line
              reads.push(read)
              const line = new RegExp(`^${literal(OFFLINE_LINE)}$`)
              if ((await phone.waitFor(line, 60000)) != null) {
                await heldStill(phone, line)
                read.showing = await boundsUnder(phone, tab)
                read.strip = await stripTop(phone)
              }
              await clear(phone.m)
              // Nothing on the sheet asks again by itself either: in front
              // again, the app asks the failed health check again, whose
              // answer ends the offline state and draws the microphone.
              await phone.m.pressKey({ key: 'home' })
              await pauseMs(2000)
              await phone.m.launchApp({ appId: phone.appId, stopApp: false })
              await phone.gone(line, 60000)
              // The strip slides away after its line leaves the hierarchy.
              await pauseMs(1500)
              await heldStill(phone, /^Save Rosters$/)
              read.after = await boundsUnder(phone, tab)
              // The last tab's sheet stays open, so the checkpoint's
              // screenshot shows it at rest once the notice has gone.
              if (tab !== tabs[tabs.length - 1]) {
                await phone.tap(/^Cancel$/)
                await phone.gone(/^Save Rosters$/, 15000)
              }
            }
          }
        )
        writeFileSync(
          ctx.artifact('roster-notice-overlay-bounds.log'),
          JSON.stringify({ platform: phone.platform, reads }, null, 2)
        )
        await ctx.checkpoint(
          'roster-notice-overlay',
          {
            expect: [{ text: 'Save Rosters' }],
            readBack: async () => {
              expect(
                reads.map(read => read.tab),
                'Roster, Lineup and Defense are each read'
              ).deep.equals(['Roster', 'Lineup', 'Defense'])
              for (const read of reads) {
                const { tab, before } = read
                for (const key of ['sheet', 'cancel', 'save'])
                  expect(before[key], `${tab}: ${key} is read`).not.equals(
                    undefined
                  )
                expect(
                  read.early,
                  `${tab}: the sheet is read before the offline notice comes`
                ).equals(false)
                expect(
                  read.showing,
                  `${tab}: the offline notice shows over the sheet`
                ).not.equals(undefined)
                expect(
                  moved(before, read.showing!),
                  `${tab}: nothing under the notice moves or resizes as it comes`
                ).deep.equals([])
                // The microphone comes back with the server's answer that
                // ends the offline state: once the notice has gone, the
                // sheet is the one drawn online.
                expect(
                  moved(read.online ?? {}, read.after ?? {}),
                  `${tab}: once it has gone the sheet is as it was online`
                ).deep.equals([])
                const footer = FOOTER_PARTS.flatMap(key => {
                  const b = read.showing![key]
                  return b == null ? [] : [b.y + b.height]
                })
                expect(read.strip, `${tab}: the strip is read`).not.equals(
                  undefined
                )
                expect(
                  Math.max(...footer),
                  `${tab}: the footer ends at or above the strip's top (${read.strip!.from})`
                ).at.most(read.strip!.top + 1)
                // Its buttons keep their gap over the strip, never touching it.
                for (const key of ['cancel', 'save']) {
                  const b = read.showing![key]
                  expect(
                    b.y + b.height,
                    `${tab}: ${key} ends clear above the strip's top`
                  ).lessThan(read.strip!.top - 1)
                }
              }
            }
          },
          phone.m
        )
      })
    }
  }
})
