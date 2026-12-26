import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import { eventually } from '../../../core/readback'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { expression } from '../../../core/webReads'
import { scriptLiteral } from '../../../rigs/pageScript'
import {
  anchoredUnder,
  FIRST_ROW,
  LAST_ROW,
  near,
  NEXT_ROW,
  PLAYER_NAME,
  PREVIOUS_ROW,
  rowsRose,
  TEAM_NAME,
  TOLERANCE
} from '../../../rigs/people/pinnedHeadLogic'

/**
 * The team screen's pinned pills and its schedule, in Chromium, on the
 * `team-schedule` world: the card scrolls away and the section pills pin
 * under the header, which takes the team's (or player's) name; every tab
 * starts directly under the pills, the schedule at its next game.
 *
 * Each scenario runs at phone size, with touch, and at desktop size, except
 * where the legacy module ran it at phone size alone (`schedule-tab`,
 * `navbar-rows`, `batting-sideways`, `division-states`, `drag-from-anchor`).
 * The `member` reads the teams; the `coach` reads the gear and a player's
 * page, as the fixture's coach did. A scroll is maestro-d's own wheel turn,
 * 300 pixels at the middle of the window.
 */

interface Size {
  name: 'phone' | 'desktop'
  width: number
  height: number
  touch: boolean
}

const PHONE: Size = { name: 'phone', width: 393, height: 852, touch: true }
const DESKTOP: Size = {
  name: 'desktop',
  width: 1440,
  height: 900,
  touch: false
}
const BOTH = [PHONE, DESKTOP]

/** How far one wheel turn of maestro-d's `scroll` moves the page. */
const WHEEL = 300

interface Box {
  top: number
  bottom: number
}
interface Layout {
  card?: Box
  pill: Box
  /** The selected tab's content (`teamTabContent`, `playerTabContent`). */
  content?: Box
  /** Each schedule row by its team line: `vs Falcons`, `@ Owls`. */
  rows: Record<string, Box>
  /** Everything written in each `scheduleGame` card. */
  rowTexts: string[]
  /** The header's copy of the team's (or player's) name, 0 hidden to 1 shown. */
  name: number
  /** The room after the tab's content, and whether the page is at its end. */
  spacer: number
  atEnd: boolean
}

/** One window of the scenario, signed in, and what it has seen. */
interface Screen {
  ctx: HarnessContext
  size: Size
  session: WebSession
  at: string
  lines: string[]
}

/**
 * The page-side half of `read`, as plain JavaScript in a string: the test
 * file is compiled by sucrase, which turns `??` and `?.` into calls to
 * helpers that do not exist inside the page. A player's page names the
 * player as its header's hand-off slot does.
 */
const READ_IN_PAGE = `(function (teamName, playerName) {
  var player = document.querySelector('[data-testid="playerTabContent"]')
  var content = player || document.querySelector('[data-testid="teamTabContent"]')
  var leaves = Array.prototype.filter.call(
    document.querySelectorAll('div, span'),
    function (node) { return node.childElementCount === 0 }
  )
  function box(node) {
    if (node == null) return undefined
    var rect = node.getBoundingClientRect()
    return { top: rect.top, bottom: rect.bottom }
  }
  var stats = Array.prototype.find.call(
    document.querySelectorAll('[role="tab"]'),
    function (tab) { return (tab.textContent || '').indexOf('Stats') === 0 }
  )
  if (stats == null) throw new Error('the pills are not on the page')
  var cards = Array.prototype.slice.call(
    document.querySelectorAll('[data-testid="scheduleGame"]')
  )
  var spacerNode = document.querySelector('[data-testid="pinnedSpacer"]')
  var spacer = spacerNode == null ? 0 : spacerNode.getBoundingClientRect().height
  var page = content
  while (page != null && !/(auto|scroll)/.test(getComputedStyle(page).overflowY))
    page = page.parentElement
  var atEnd = page != null && page.scrollTop + page.clientHeight >= page.scrollHeight - 1
  var rows = {}
  leaves.forEach(function (leaf) {
    var text = leaf.textContent || ''
    if (!/^(@|vs) /.test(text)) return
    var card = cards.find(function (c) { return c.contains(leaf) })
    rows[text] = box(card || leaf)
  })
  // The header's copy is the one in its hand-off slot, and its opacity is
  // the product of every ancestor's; every other drawing of the name is the
  // card's, wherever the card has scrolled to.
  var slot = document.querySelector('[data-testid="headerHandoff"], #headerHandoff')
  var inHeader = function (leaf) { return slot != null && slot.contains(leaf) }
  if (player != null) {
    var said = leaves.find(function (leaf) {
      return inHeader(leaf) && (leaf.textContent || '').trim() !== ''
    })
    teamName = said != null ? said.textContent : playerName
  }
  var named = leaves.filter(function (leaf) {
    return leaf.textContent === teamName
  })
  var copies = named
    .filter(function (leaf) { return !inHeader(leaf) })
    .sort(function (a, b) {
      return a.getBoundingClientRect().top - b.getBoundingClientRect().top
    })
  var header = named.find(inHeader)
  var name = 0
  if (header != null) {
    name = 1
    for (var node = header; node != null; node = node.parentElement) {
      name *= Number(getComputedStyle(node).opacity)
    }
  }
  return {
    // The card's own title: the lowest drawing of the name above the pills.
    card: box(
      copies
        .filter(function (leaf) {
          return leaf.getBoundingClientRect().top < stats.getBoundingClientRect().top
        })
        .pop()
    ),
    pill: box(stats),
    content: box(content),
    rows: rows,
    rowTexts: cards.map(function (card) { return card.textContent || '' }),
    name: name,
    spacer: spacer,
    atEnd: atEnd
  }
})`

/** Records a check and fails the scenario on it. */
function check(screen: Screen, ok: boolean, message: string): void {
  screen.lines.push(`${ok ? 'ok' : 'FAIL'}: ${screen.at} ${message}`)
  expect(ok, `${screen.at} ${message}`).equals(true)
}

/** A window of `size`, with `role` signed in through the password form. */
async function signedIn(
  ctx: HarnessContext,
  size: Size,
  role: 'member' | 'coach',
  lines: string[]
): Promise<Screen> {
  const window = { width: size.width, height: size.height }
  const session = await ctx.browser(
    window,
    size.touch ? { touch: window } : undefined
  )
  await session.m.openLink({ link: `${ctx.stack.origin}/` })
  await ctx.signIn(role, session.m)
  return { ctx, size, session, at: size.name, lines }
}

/** Every rectangle the checks read, in one pass over the page. */
async function read(screen: Screen): Promise<Layout> {
  return await expression<Layout>(
    screen.session,
    `${READ_IN_PAGE}(${scriptLiteral(TEAM_NAME)}, ${scriptLiteral(PLAYER_NAME)})`
  )
}

/** Waits until the layout stops changing, so smooth scrolling has ended. */
async function settle(screen: Screen): Promise<Layout> {
  let last = JSON.stringify(await read(screen))
  for (let i = 0; i < 30; i++) {
    await new Promise(resolve => setTimeout(resolve, 150))
    const now = JSON.stringify(await read(screen))
    if (now === last) return JSON.parse(now) as Layout
    last = now
  }
  expect.fail(`${screen.at}: the page never settled`)
}

/** Opens `path` in the window, and waits for the pills and the data under them. */
async function open(screen: Screen, path: string): Promise<Layout> {
  const { session } = screen
  await session.m.openLink({ link: `${screen.ctx.stack.origin}${path}` })
  await eventually(async () => {
    const ready = await expression<boolean>(
      session,
      `document.querySelector('[role="tab"]') != null &&
        !document.body.innerText.includes('Loading…')`
    )
    expect(ready, `${path} shows its pills and its data`).equals(true)
  }, 30000)
  return await settle(screen)
}

/**
 * One turn of the wheel under the pointer: `DOWN` moves the page on toward
 * its end (a drag up), `UP` back toward its top (a drag down).
 */
async function scroll(
  screen: Screen,
  direction: 'UP' | 'DOWN'
): Promise<Layout> {
  await screen.session.m.scroll({ direction })
  return await settle(screen)
}

/** Turns the wheel until nothing moves any more. */
async function scrollToEnd(
  screen: Screen,
  direction: 'UP' | 'DOWN'
): Promise<Layout> {
  let last = JSON.stringify(await read(screen))
  for (let i = 0; i < 30; i++) {
    const now = await scroll(screen, direction)
    if (JSON.stringify(now) === last) return now
    last = JSON.stringify(now)
  }
  expect.fail(`${screen.at}: the page kept scrolling`)
}

/** Where the middle of the first element `finder` names is, or null. */
async function pointOf(
  screen: Screen,
  finder: string,
  label: string
): Promise<string | null> {
  const target = await expression<{ x: number; y: number } | null>(
    screen.session,
    `(function (label) {
    var found = ${finder}
    if (found == null) return null
    var rect = found.getBoundingClientRect()
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
  })(${scriptLiteral(label)})`
  )
  return target == null
    ? null
    : `${Math.round(target.x)},${Math.round(target.y)}`
}

/** Taps the pill whose words start with `name`, and waits for its page. */
async function tab(screen: Screen, name: string): Promise<Layout> {
  const pill = `Array.prototype.find.call(
      document.querySelectorAll('[role="tab"]'),
      function (node) { return (node.textContent || '').indexOf(label) === 0 }
    )`
  // On a phone the strip is wider than the screen: a pill off its edge is
  // brought on first.
  await expression<boolean>(
    screen.session,
    `(function (label) {
    var found = ${pill}
    if (found == null) return false
    var rect = found.getBoundingClientRect()
    if (rect.left < 0 || rect.right > window.innerWidth)
      found.scrollIntoView({ block: 'nearest', inline: 'center' })
    return true
  })(${scriptLiteral(name)})`
  )
  const point = await pointOf(screen, pill, name)
  if (point == null) expect.fail(`${screen.at}: no ${name} pill`)
  await screen.session.m.tapOnPoint({ point })
  // A page slides in before it is drawn: the layout holds still meanwhile.
  await eventually(async () => {
    const sliding = await expression<boolean>(
      screen.session,
      `document.querySelector('[data-page-role="incoming"], [data-page-role="outgoing"]') !== null`
    )
    expect(sliding, 'a page is sliding in').equals(false)
  }, 5000)
  return await settle(screen)
}

/** Taps the button, radio or tab whose words are `label`. */
async function press(screen: Screen, label: string): Promise<void> {
  const point = await pointOf(
    screen,
    `Array.prototype.find.call(
      document.querySelectorAll('[role="button"], [role="radio"], [role="tab"]'),
      function (node) {
        return (
          (node.textContent || '').trim().indexOf(label) === 0 ||
          node.getAttribute('aria-label') === label
        )
      }
    )`,
    label
  )
  if (point == null)
    expect.fail(`${screen.at}: nothing to press reads ${label}`)
  await screen.session.m.tapOnPoint({ point })
  await settle(screen)
}

/** How far below the pills a tab's content starts, at rest. */
const leadOf = (rest: Layout): number =>
  (rest.content?.top ?? rest.pill.bottom) - rest.pill.top

/**
 * Runs `body` at each size, in a window of its own, and keeps what was
 * seen as the scenario's log.
 */
async function atSizes(
  ctx: HarnessContext,
  scenario: string,
  sizes: Size[],
  role: 'member' | 'coach',
  body: (screen: Screen, world: FixtureManifest) => Promise<void>
): Promise<void> {
  const world = await ctx.fixture('team-schedule')
  const lines: string[] = []
  try {
    for (const size of sizes) {
      const screen = await signedIn(ctx, size, role, lines)
      try {
        await body(screen, world)
      } finally {
        await screen.session.close()
      }
    }
  } finally {
    writeFileSync(ctx.artifact(`${scenario}.txt`), lines.join('\n') + '\n')
  }
}

const teamPath = (world: FixtureManifest, division = 'normal'): string =>
  `/teams/${world.ids[`${division}Team`]}`
const playerPath = (world: FixtureManifest, query = ''): string =>
  `/players/${world.ids.player}?onTeam=${world.ids.normalTeam}${query}`

export default defineHarness({
  id: 'people/team-screen/pinned-head',
  title:
    'The team and player screens pin their pills under the header, and every tab starts under them, the schedule at its next game',
  kind: 'e2e',
  covers: [
    'src/app/screens/TeamScreen.tsx',
    'src/app/screens/PlayerScreen.tsx',
    'src/app/components/PinnedBands.tsx',
    'src/app/components/HandoffView.tsx',
    'src/app/components/usePinnedHead.ts',
    'src/app/components/pageScroll.ts',
    'src/server/routes/teams.ts',
    'src/server/routes/players.ts'
  ],
  stack: 'isolated',
  fixtures: ['team-schedule'],
  exclusive: false,
  surfaces: { 'web-chromium': { devices: [] } },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 8,
  guards: [],
  faults: [
    'api-500',
    'api-hang',
    'api-garbage',
    'wrong-data',
    'hidden-element',
    'blank-screen'
  ],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    // E1–E6: the schedule opens at the next game, and the pills pin.
    'anchor-and-pin': async ctx => {
      await atSizes(ctx, 'anchor-and-pin', BOTH, 'member', async (s, world) => {
        // E1
        const rest = await open(s, teamPath(world))
        const lead = leadOf(rest)
        const contentStart = (layout: Layout): number => layout.pill.top + lead
        check(
          s,
          rest.card != null && rest.card.bottom <= rest.pill.top,
          'E1: the card is above the pills'
        )
        check(s, rest.name < 0.1, 'E1: the header shows no name')
        await ctx.checkpoint(`${s.at}-arrive`, {
          expect: [{ text: TEAM_NAME }]
        })

        // E2
        const anchored = await tab(s, 'Schedule')
        s.lines.push(`${s.at} rows: ${Object.keys(anchored.rows).join(', ')}`)
        check(
          s,
          anchored.rowTexts.length === 14 &&
            anchored.rowTexts.every(text => !text.includes(TEAM_NAME)),
          'E2: no row repeats the team’s own name'
        )
        check(
          s,
          anchoredUnder(
            anchored,
            anchored.rows[NEXT_ROW]?.top,
            contentStart(anchored)
          ),
          `E2: ${NEXT_ROW} starts right under the pills, or as near as the schedule after it allows`
        )
        check(
          s,
          (anchored.rows[PREVIOUS_ROW]?.top ?? 0) < anchored.pill.bottom,
          `E2: ${PREVIOUS_ROW} is under the head`
        )
        check(
          s,
          near(anchored.card?.top, rest.card?.top) &&
            near(anchored.pill.top, rest.pill.top),
          'E2: the card and pills have not moved'
        )
        check(s, anchored.name < 0.1, 'E2: the header shows no name')
        await ctx.checkpoint(`${s.at}-schedule`, {
          expect: [{ text: NEXT_ROW }]
        })

        // E3
        const down = await scroll(s, 'UP')
        check(
          s,
          (down.rows[PREVIOUS_ROW]?.top ?? -1) >= down.pill.bottom,
          `E3: ${PREVIOUS_ROW} is below the pills`
        )
        check(
          s,
          near(down.card?.top, rest.card?.top) &&
            near(down.pill.top, rest.pill.top),
          'E3: the card and pills have not moved'
        )
        check(s, down.name < 0.1, 'E3: the header shows no name')
        await ctx.checkpoint(`${s.at}-drag-down`, {
          expect: [{ text: PREVIOUS_ROW }]
        })

        // E4
        const top = await scrollToEnd(s, 'UP')
        check(
          s,
          near(top.content?.top, contentStart(top)),
          "E4: the schedule's heading is back under the pills"
        )
        check(
          s,
          (top.rows[FIRST_ROW]?.top ?? -1) > (top.content?.top ?? Infinity),
          `E4: ${FIRST_ROW} is directly below the heading`
        )
        check(
          s,
          near(top.card?.top, rest.card?.top) &&
            near(top.pill.top, rest.pill.top),
          'E4: the card and pills have still not moved'
        )
        check(s, top.name < 0.1, 'E4: the header shows no name')

        // E5
        let previous = top
        let pinned: Layout | undefined
        for (let step = 1; step <= 15; step++) {
          const now = await scroll(s, 'DOWN')
          if (
            near(now.pill.top, previous.pill.top) &&
            rowsRose(previous.rows, now.rows)
          ) {
            pinned = now
            break
          }
          check(
            s,
            now.pill.top < previous.pill.top - TOLERANCE,
            `E5: step ${step}, the pills rise with the rows`
          )
          previous = now
        }
        check(s, pinned != null, 'E5: the pills pin and the rows go on')
        check(
          s,
          pinned != null &&
            (pinned.card == null || pinned.card.bottom <= pinned.pill.top),
          'E5: the card has gone under the header'
        )
        check(s, (pinned?.name ?? 0) > 0.9, 'E5: the name is in the header')
        await ctx.checkpoint(`${s.at}-pinned`, {
          expect: [{ text: TEAM_NAME }]
        })

        // E6
        let topBack = false
        for (let i = 0; i < 30; i++) {
          const before = JSON.stringify(await read(s))
          const now = await scroll(s, 'UP')
          if (near(now.content?.top, contentStart(now))) topBack = true
          const cardShowing =
            now.card != null && now.card.top > (pinned?.pill.top ?? 0)
          if (cardShowing && !topBack)
            check(s, false, 'E6: the card came back before the list’s top')
          if (JSON.stringify(now) === before) break
        }
        const back = await read(s)
        check(s, topBack, 'E6: the list came back to its top first')
        check(
          s,
          near(back.card?.top, rest.card?.top) &&
            near(back.pill.top, rest.pill.top),
          'E6: at rest the card and pills are where they started'
        )
      })
    },

    // E7: every tab pins and starts under the pills.
    'tabs-pin': async ctx => {
      await atSizes(ctx, 'tabs-pin', BOTH, 'member', async (s, world) => {
        const rest = await open(s, teamPath(world))
        const lead = leadOf(rest)
        await tab(s, 'Team')
        let pinned = await read(s)
        for (let i = 0; i < 8; i++) {
          const now = await scroll(s, 'DOWN')
          if (near(now.pill.top, pinned.pill.top)) break
          pinned = now
        }
        pinned = await read(s)
        check(
          s,
          pinned.pill.top > 0 &&
            pinned.pill.top < rest.pill.top - TOLERANCE &&
            pinned.name > 0.9,
          'E7: the pills pin on Team, the name in the header'
        )
        for (const name of ['Stats', 'Videos', 'Schedule']) {
          const now = await tab(s, name)
          check(
            s,
            near(now.pill.top, pinned.pill.top),
            `E7: ${name} leaves the pills pinned where they were`
          )
          check(s, now.name > 0.9, `E7: ${name} keeps the name in the header`)
          const start =
            name === 'Schedule' ? now.rows[NEXT_ROW]?.top : now.content?.top
          check(
            s,
            name === 'Schedule'
              ? anchoredUnder(now, start, now.pill.top + lead)
              : near(start, now.pill.top + lead),
            `E7: ${name} starts directly under the pills`
          )
          if (name === 'Videos')
            await ctx.checkpoint(`${s.at}-tabs`, {
              expect: [{ text: TEAM_NAME }]
            })
        }
      })
    },

    // E8: ?tab=schedule opens at the next game.
    'schedule-tab': async ctx => {
      await atSizes(
        ctx,
        'schedule-tab',
        [PHONE],
        'member',
        async (s, world) => {
          const rest = await open(s, teamPath(world))
          const now = await open(s, `${teamPath(world)}?tab=schedule`)
          const lead = leadOf(rest)
          check(
            s,
            anchoredUnder(now, now.rows[NEXT_ROW]?.top, now.pill.top + lead),
            `E8: ${NEXT_ROW} starts right under the pills, or as near as the schedule after it allows`
          )
          check(
            s,
            near(now.card?.top, rest.card?.top),
            'E8: the card is showing'
          )
          const search = new URL(await s.session.web.url()).search
          check(
            s,
            search === '?tab=schedule',
            'E8: the address still says ?tab=schedule'
          )
        }
      )
    },

    // E9: the manage gear on a held card, the coach's.
    'manage-gear': async ctx => {
      await atSizes(ctx, 'manage-gear', BOTH, 'coach', async (s, world) => {
        await open(s, teamPath(world))
        await tab(s, 'Schedule')
        const { m, web } = s.session
        const gear = await expression<boolean>(
          s.session,
          `document.querySelector('[aria-label="Manage"]') != null`
        )
        check(s, gear, 'E9: the gear is on the card')
        await m.tapOn({ css: '[aria-label="Manage"]' })
        const settings = `/groups/team/${world.ids.normalTeam}/settings`
        await eventually(async () => {
          expect(new URL(await web.url()).pathname).equals(settings)
        }, 5000).catch(() => undefined)
        check(
          s,
          new URL(await web.url()).pathname === settings,
          "E9: the gear opens the team's Settings"
        )
      })
    },

    // E10: the nav bar's schedule still has two lines a row.
    'navbar-rows': async ctx => {
      await atSizes(ctx, 'navbar-rows', [PHONE], 'member', async (s, world) => {
        await open(s, teamPath(world))
        await s.session.m.openLink({ link: `${ctx.stack.origin}/schedule` })
        await eventually(async () => {
          const shown = await expression<boolean>(
            s.session,
            `document.body.innerText.includes('@ ')`
          )
          expect(shown, 'the schedule lists games').equals(true)
        }, 30000)
        const lines = await expression<string[]>(
          s.session,
          `Array.prototype.map.call(
          document.querySelectorAll('[role="button"]'),
          // The date column's weekday, month and day, then the two teams.
          function (node) { return node.innerText.split('\\n').slice(0, 5).join(' | ') }
        )`
        )
        s.lines.push(`${s.at} feed rows: ${lines.slice(0, 4).join(' / ')}`)
        check(
          s,
          lines.some(
            line => line.includes('Falcons') && line.includes(`@ ${TEAM_NAME}`)
          ),
          `E10: Falcons / @ ${TEAM_NAME}`
        )
        check(
          s,
          lines.some(
            line => line.includes(TEAM_NAME) && line.includes('@ Pelicans')
          ),
          `E10: ${TEAM_NAME} / @ Pelicans`
        )
        await ctx.checkpoint(`${s.at}-navbar-schedule`, {
          expect: [{ text: `.*@ ${TEAM_NAME}.*` }]
        })
      })
    },

    // E11: the batting table scrolls sideways under pinned pills.
    'batting-sideways': async ctx => {
      await atSizes(
        ctx,
        'batting-sideways',
        [PHONE],
        'member',
        async (s, world) => {
          await open(s, teamPath(world))
          await tab(s, 'Stats')
          // The legacy module's six turns of 250 pixels.
          for (let i = 0; i < 5; i++) await scroll(s, 'DOWN')
          const pinned = await read(s)
          const { m } = s.session
          // The table's Player heading, in the names column beside the
          // scroller; the scroller is set where the legacy module set it.
          const playerCell = `Array.prototype.find.call(
            document.querySelectorAll('[data-testid="frozen-names"] div'),
            function (node) {
              return node.childElementCount === 0 && node.textContent === 'Player'
            }
          )`
          /**
           * Scrolls the table sideways to `left` and says where the name
           * column and the first number column are: the names stay where
           * they are, beside the scroller, while the numbers move inside it.
           */
          const sideways = async (
            left: number
          ): Promise<{
            name: number
            first: number
            scrolled: number
          } | null> => {
            await m.evalBrowserScript({
              script: `var name = ${playerCell}
                if (name != null) {
                  var scroller = name.closest('[data-testid="frozen-names"]').nextElementSibling
                  if (scroller != null) scroller.scrollLeft = ${left}
                }`
            })
            await settle(s)
            return await expression<{
              name: number
              first: number
              scrolled: number
            } | null>(
              s.session,
              `(function () {
              var name = ${playerCell}
              if (name == null) return null
              var column = name.closest('[data-testid="frozen-names"]')
              var scroller = column.nextElementSibling
              if (scroller == null || scroller.scrollWidth <= scroller.clientWidth)
                return null
              var head = scroller.firstElementChild.firstElementChild.firstElementChild
              var first = head == null ? null : head.firstElementChild
              return {
                name: column.getBoundingClientRect().left,
                first: first == null ? 0 : first.getBoundingClientRect().left,
                scrolled: scroller.scrollLeft
              }
            })()`
            )
          }
          const part = await sideways(100)
          const more = await sideways(200)
          const now = await read(s)
          check(
            s,
            part != null &&
              more != null &&
              more.scrolled > part.scrolled &&
              near(more.name, part.name) &&
              more.first < part.first - TOLERANCE,
            'E11: the name column stays put while the numbers scroll under it'
          )
          check(
            s,
            near(now.pill.top, pinned.pill.top),
            'E11: the pills stay pinned'
          )
        }
      )
    },

    // E12: a live game, a division over and no games.
    'division-states': async ctx => {
      await atSizes(
        ctx,
        'division-states',
        [PHONE],
        'member',
        async (s, world) => {
          const lead = leadOf(await open(s, teamPath(world)))
          const cases: Array<[string, string, string | undefined]> = [
            ['live', 'live', PREVIOUS_ROW],
            ['over', 'division-over', LAST_ROW],
            ['empty', 'empty', undefined]
          ]
          for (const [division, name, row] of cases) {
            // Where the card sits for this division: without standings it is a
            // line shorter.
            const restCard = (await open(s, teamPath(world, division))).card
            const now = await open(
              s,
              `${teamPath(world, division)}?tab=schedule`
            )
            const top = row == null ? now.content?.top : now.rows[row]?.top
            check(
              s,
              row == null
                ? near(top, now.pill.top + lead)
                : anchoredUnder(now, top, now.pill.top + lead),
              `E12 ${division}: ${row ?? 'the heading'} starts right under the pills, or as near as the schedule after it allows`
            )
            if (division === 'empty') {
              const empty = await expression<boolean>(
                s.session,
                `document.body.innerText.includes('No games scheduled.')`
              )
              check(s, empty, 'E12 empty: the schedule says it has no games')
            }
            check(
              s,
              near(now.card?.top, restCard?.top),
              `E12 ${division}: the card is showing`
            )
            await ctx.checkpoint(`${s.at}-${name}`, {
              expect: [{ text: row ?? 'No games scheduled.' }]
            })
          }
        }
      )
    },

    // E13: a drag up from the anchor pins the pills.
    'drag-from-anchor': async ctx => {
      await atSizes(
        ctx,
        'drag-from-anchor',
        [PHONE],
        'member',
        async (s, world) => {
          const rest = await open(s, teamPath(world))
          const lead = leadOf(rest)
          const cases: Array<[string, string | undefined]> = [
            ['normal', NEXT_ROW],
            ['over', LAST_ROW],
            ['empty', undefined]
          ]
          for (const [division, row] of cases) {
            let before = await open(
              s,
              `${teamPath(world, division)}?tab=schedule`
            )
            let pinned: Layout | undefined
            for (let step = 0; step < 12 && pinned == null; step++) {
              const now = await scroll(s, 'DOWN')
              if (near(now.pill.top, before.pill.top)) pinned = before
              before = now
            }
            // With too little schedule after its row to pin them, the page
            // stops at its own end instead: no room is added under the last
            // row.
            const ended =
              pinned != null &&
              pinned.atEnd &&
              pinned.spacer <= 1 &&
              row != null
            check(
              s,
              (pinned != null &&
                pinned.pill.top > 0 &&
                pinned.pill.top < rest.pill.top - TOLERANCE) ||
                ended,
              `E13 ${division}: dragging up from the anchor pins the pills, or the page ends first`
            )
            const top =
              row == null ? pinned?.content?.top : pinned?.rows[row]?.top
            const start = pinned == null ? undefined : pinned.pill.top + lead
            // At most one wheel turn past the content start: the turn the
            // pills pinned on.
            check(
              s,
              top != null &&
                start != null &&
                (ended
                  ? top >= start - TOLERANCE
                  : top <= start + TOLERANCE &&
                    top >= start - WHEEL - TOLERANCE),
              `E13 ${division}: ${row ?? 'the heading'} is at the content start under the pinned pills, or showing below them at the page's end`
            )
            check(
              s,
              (pinned?.name ?? 0) > 0.9 || ended,
              `E13 ${division}: the name is in the header, unless the page ended with the card still showing`
            )
            // A division too short to fill the screen stops at its own end,
            // with no room under its last row; a full one goes on scrolling,
            // so its last games can be reached.
            const end = await scrollToEnd(s, 'DOWN')
            if (division === 'normal') {
              const last = end.rows[LAST_ROW]
              check(
                s,
                last != null &&
                  last.top >= end.pill.bottom &&
                  last.bottom <= s.size.height,
                `E13 normal: a full season scrolls on to its last game, ${LAST_ROW}`
              )
              continue
            }
            const endTop = row == null ? end.content?.top : end.rows[row]?.top
            check(
              s,
              row == null
                ? near(endTop, end.pill.top + lead)
                : anchoredUnder(end, endTop, end.pill.top + lead),
              `E13 ${division}: the page stops with ${row ?? 'the heading'} under the pinned pills, or at its own end with no room under it`
            )
            if (division === 'over')
              await ctx.checkpoint(`${s.at}-division-over-pinned`, {
                expect: [{ text: LAST_ROW }]
              })
          }
        }
      )
    },

    // P1–P3: a player's pills pin and every tab starts under them.
    'player-pills': async ctx => {
      await atSizes(ctx, 'player-pills', BOTH, 'coach', async (s, world) => {
        const rest = await open(s, playerPath(world))
        const labels = await expression<string[]>(
          s.session,
          `Array.prototype.map.call(
          document.querySelectorAll('[role="tab"]'),
          function (node) { return node.textContent || '' }
        )`
        )
        s.lines.push(`${s.at} player pills: ${labels.join(', ')}`)
        check(
          s,
          ['Videos', 'Stats', 'Walk-up', 'Teams'].every(label =>
            labels.some(text => text.startsWith(label))
          ),
          'P1: Videos, Stats, Walk-up, Teams are offered'
        )

        // P1
        s.lines.push(`${s.at} player at rest: ${JSON.stringify(rest)}`)
        const lead = leadOf(rest)
        const contentStart = (layout: Layout): number => layout.pill.top + lead
        check(
          s,
          rest.card != null && rest.card.bottom <= rest.pill.top,
          'P1: the card is above the pills'
        )
        check(s, rest.name < 0.1, 'P1: the header shows no name')
        await ctx.checkpoint(`${s.at}-player-arrive`, {
          expect: [{ text: 'Walk-up' }]
        })

        // P2
        let previous = rest
        let pinned: Layout | undefined
        for (let step = 1; step <= 15; step++) {
          const now = await scroll(s, 'DOWN')
          const contentMoved =
            (now.content?.top ?? 0) < (previous.content?.top ?? 0) - TOLERANCE
          if (near(now.pill.top, previous.pill.top) && contentMoved) {
            pinned = now
            break
          }
          check(
            s,
            now.pill.top < previous.pill.top - TOLERANCE,
            `P2: step ${step}, the pills rise with the videos`
          )
          previous = now
        }
        check(s, pinned != null, 'P2: the pills pin and the videos go on')
        // The card went up with the pills, at least as far as they did.
        const rose = rest.pill.top - (pinned?.pill.top ?? rest.pill.top)
        check(
          s,
          pinned?.card != null &&
            rose > TOLERANCE &&
            pinned.card.bottom <= pinned.pill.top &&
            pinned.card.top <= (rest.card?.top ?? 0) - rose + TOLERANCE,
          'P2: the card has gone under the header'
        )
        check(s, (pinned?.name ?? 0) > 0.9, 'P2: the name is in the header')
        await ctx.checkpoint(`${s.at}-player-pinned`, {
          expect: [{ text: 'Walk-up' }]
        })

        // P3
        for (const label of ['Stats', 'Walk-up', 'Teams', 'Videos']) {
          const shown = await tab(s, label)
          check(
            s,
            near(shown.pill.top, pinned?.pill.top),
            `P3: ${label}, the pills stay pinned`
          )
          check(
            s,
            near(shown.content?.top, contentStart(shown)),
            `P3: ${label} starts right under the pills`
          )
          if (label === 'Stats')
            await ctx.checkpoint(`${s.at}-player-stats`, {
              expect: [{ text: 'Filter stats' }]
            })
        }
        const back = await scrollToEnd(s, 'UP')
        check(
          s,
          near(back.card?.top, rest.card?.top) &&
            near(back.pill.top, rest.pill.top),
          'P3: dragged back down, the card and pills are where they began'
        )
      })
    },

    // P4: Back to a tab starts it under the pinned pills.
    'back-to-tab': async ctx => {
      await atSizes(ctx, 'back-to-tab', BOTH, 'coach', async (s, world) => {
        // Opened on Stats by its address, so Back has a Stats to return to.
        const rest = await open(s, playerPath(world, '&tab=stats'))
        const lead = leadOf(rest)
        // Videos, then far down it: the page is now well past where Stats
        // would start, so Stats can only start under the pills if Back
        // anchors it.
        await tab(s, 'Videos')
        const deep = await scrollToEnd(s, 'DOWN')
        check(
          s,
          deep.pill.top < rest.pill.top - TOLERANCE &&
            (deep.content?.top ?? 0) < deep.pill.top - 400,
          'P4: deep in Videos with the pills pinned'
        )
        // Back is not a tap: the address takes the page back to Stats.
        await s.session.m.back()
        await eventually(async () => {
          const { search } = new URL(await s.session.web.url())
          expect(search).includes('tab=stats')
        }, 5000)
        const back = await settle(s)
        s.lines.push(`${s.at} P4 back: ${JSON.stringify(back)}`)
        check(
          s,
          near(back.pill.top, deep.pill.top),
          'P4: the pills stay pinned'
        )
        check(
          s,
          near(back.content?.top, back.pill.top + lead),
          'P4: Stats starts right under the pills'
        )
      })
    },

    // P5: a tab that shrinks where it is leaves the pills pinned.
    'shrinking-tab': async ctx => {
      await atSizes(ctx, 'shrinking-tab', BOTH, 'coach', async (s, world) => {
        const rest = await open(s, playerPath(world))
        const lead = leadOf(rest)
        const pinned = await scrollToEnd(s, 'DOWN')
        const stats = await tab(s, 'Stats')
        check(
          s,
          stats.pill.top < rest.pill.top - TOLERANCE &&
            near(stats.pill.top, pinned.pill.top),
          'P5: Stats opens with the pills pinned'
        )
        // A division with no pitching: the pitching card goes, and the tab is
        // shorter than it was, where it is.
        await press(s, 'Filter stats')
        await press(s, 'Spring')
        await press(s, 'Show these')
        await eventually(async () => {
          const pitching = await expression<boolean>(
            s.session,
            `document.body.innerText.includes('Pitching')`
          )
          expect(pitching, 'the pitching card has gone').equals(false)
        }, 15000)
        const shrunk = await settle(s)
        s.lines.push(`${s.at} P5 shrunk: ${JSON.stringify(shrunk)}`)
        check(
          s,
          near(shrunk.pill.top, stats.pill.top),
          'P5: the pills stay pinned'
        )
        check(
          s,
          near(shrunk.content?.top, shrunk.pill.top + lead),
          'P5: Stats still starts right under the pills'
        )
      })
    }
  }
})
