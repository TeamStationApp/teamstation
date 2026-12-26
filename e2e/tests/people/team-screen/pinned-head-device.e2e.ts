import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import { defineHarness } from '../../../core/spec'
import { expectedGap } from '../../../rigs/app-shell/listEndLogic'
import {
  anchoredUnder,
  atOrPastEnd,
  barScale,
  cardOf,
  cardsOf,
  type DeviceLayout,
  dragLine,
  FIRST_ROW,
  gapAbove,
  highlightMarks,
  label,
  LAST_ROW,
  navTop,
  near,
  NEXT_ROW,
  phonePageEnd,
  pillNamed,
  PLAYER_CARD_LINE,
  PREVIOUS_ROW,
  rowsRose,
  TEAM_NAME,
  teamPath,
  topsOf
} from '../../../rigs/people/pinnedHeadLogic'
import {
  check,
  nodesOf,
  onPhone,
  open,
  pause,
  type Phone,
  read,
  settled,
  tapAt
} from '../../../rigs/people/pinnedHeadPhone'

/**
 * The phone app's team screen on the `team-schedule` world: the section
 * pills pin under the header, every tab starts under them, and the schedule
 * opens at the next game. The `member` reads the teams; the `coach` reads a
 * player's page, which offers them Walk-up. The scenario signs in on the
 * app the runner launched for it, and opens each screen by the develop
 * build's own link. The nav bar's schedule rows, an iOS check, are
 * `people/team-screen/pinned-head-device-ios`.
 *
 * Whether the header shows the name was read from a screenshot with OCR; it
 * is now a `compare: 'ai'` checkpoint. Positions are read from the
 * hierarchy, in points on iOS and pixels on Android.
 */

/**
 * A slow drag of `dy` points: positive moves the content down (toward the
 * top of the list), negative moves it up. iOS draws it as one touch along
 * a path at about 125 points a second; Android swipes over a second and a
 * half, as the legacy module did.
 */
async function drag(phone: Phone, dy: number): Promise<DeviceLayout> {
  const { x, from, to } = dragLine(phone.width, phone.height, dy, phone.scale)
  if (phone.ios)
    await phone.m.dragPath({
      points: [`${x},${from}`, `${x},${to}`],
      duration: Math.max(800, Math.round(Math.abs(dy) * 8))
    })
  else
    await phone.m.swipe({
      startX: x,
      startY: from,
      endX: x,
      endY: to,
      duration: 1500
    })
  return await settled(phone)
}

async function dragToEnd(phone: Phone, dy: number): Promise<DeviceLayout> {
  let last = JSON.stringify(await read(phone))
  for (let i = 0; i < 20; i++) {
    const now = await drag(phone, dy)
    if (JSON.stringify(now) === last) return now
    last = JSON.stringify(now)
  }
  expect.fail('The screen kept scrolling')
}

async function tapPill(phone: Phone, name: string): Promise<DeviceLayout> {
  const strip = (await read(phone)).pill
  check(phone, strip.y >= 0, `the ${name} pill is on screen to tap`)
  let target = pillNamed(await nodesOf(phone), name, strip, phone.width)
  // The strip scrolls sideways to show the pill chosen last, and Android
  // lists only the pills on screen: the others are looked for either way.
  const y = Math.round(strip.y + strip.height / 2)
  for (const [from, to] of [
    [0.3, 0.8],
    [0.8, 0.3],
    [0.8, 0.3]
  ]) {
    if (target != null) break
    await phone.m.swipe({
      startX: Math.round(phone.width * from),
      startY: y,
      endX: Math.round(phone.width * to),
      endY: y,
      duration: 500
    })
    await settled(phone)
    target = pillNamed(await nodesOf(phone), name, strip, phone.width)
  }
  if (target == null) expect.fail(`the ${name} pill is not on screen`)
  await tapAt(phone, target)
  await pause(800)
  return await settled(phone)
}

/**
 * Whether the header shows `who`: a measured check no longer, since the
 * header's copy of the name is in the hierarchy whether it shows or not.
 */
async function header(
  phone: Phone,
  id: string,
  who: string,
  shows: boolean
): Promise<void> {
  await phone.ctx.checkpoint(id, {
    expect: [{ text: 'Stats' }],
    compare: 'ai',
    // The app's header row, not the phone's status bar above it: "the bar at
    // the very top" was read as the status bar, and a pinned frame whose
    // header plainly read the name scored 0.12 on a cloud Pixel. Below the
    // pills is whatever the section draws: Stats opens on a figures card,
    // and "list rows fill the screen" scored a plain pinned Stats 0.07.
    prompt: shows
      ? `Ignore the phone's status bar (clock, Wi-Fi, battery) at the very top. Just under it is the app's header row, with a back arrow at its left and usually a round avatar at its right. That header row shows ${who} as text beside the arrow. Directly under the header row is a row of section pills that includes Stats, and no large card titled with the name is on screen: the section's own content (rows, a figures card or a table) fills the screen below the pills.`
      : `Ignore the phone's status bar (clock, Wi-Fi, battery) at the very top. Just under it is the app's header row, with a back arrow at its left and usually a round avatar at its right; that header row does not show ${who}. The name appears instead as the title of a large card below the header row, and the card sits above a row of section pills that includes Stats.`
  })
}

const THE_TEAM = `the team name "${TEAM_NAME}"`
const THE_PLAYER = 'the player’s name, which starts "Mookie"'

const playerPath = (world: FixtureManifest): string =>
  `players/${world.ids.player}?onTeam=${world.ids.normalTeam}`

/** How far below the pills a tab's content starts, at rest. */
const leadOf = (rest: DeviceLayout): number =>
  (rest.content?.y ?? rest.pill.y + rest.pill.height) - rest.pill.y

/** A player's page at rest, after checking its four pills are offered. */
async function openPlayer(
  phone: Phone,
  world: FixtureManifest
): Promise<DeviceLayout> {
  const player = await open(phone, playerPath(world), PLAYER_CARD_LINE)
  const offered = (await nodesOf(phone)).map(label)
  phone.lines.push(
    `player pills: ${offered.filter(t => /^[A-Z][a-z-]+$/.test(t)).join(', ')}`
  )
  check(
    phone,
    ['Videos', 'Stats', 'Walk-up', 'Teams'].every(t => offered.includes(t)),
    'P1: Videos, Stats, Walk-up, Teams are offered'
  )
  return player
}

export default defineHarness({
  id: 'people/team-screen/pinned-head-device',
  title:
    'On a phone, the team and player screens pin their pills under the header, and every tab starts under them, the schedule at its next game',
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
  costUsd: 0.1,
  minutes: 9,
  guards: [],
  faults: ['api-500', 'api-hang', 'wrong-data', 'app-crash'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    // E1–E6: the schedule opens at the next game, and the pills pin.
    'anchor-and-pin': async ctx => {
      await onPhone(ctx, 'anchor-and-pin', 'member', async (phone, world) => {
        const { tolerance } = phone
        const near2 = (a?: number, b?: number): boolean => near(a, b, tolerance)
        // E1 — the card in full, the pills under it, no name in the header.
        const rest = await open(phone, teamPath(world))
        const lead = leadOf(rest)
        const start = (layout: DeviceLayout): number => layout.pill.y + lead
        check(
          phone,
          rest.card != null && rest.card.y + rest.card.height <= rest.pill.y,
          'E1: the card is above the pills'
        )
        await header(phone, 'arrive', THE_TEAM, false)

        // E2 — Schedule opens at the next game.
        const anchored = await tapPill(phone, 'Schedule')
        phone.lines.push(`rows: ${Object.keys(anchored.rows).join(', ')}`)
        check(
          phone,
          anchored.rowTexts.length > 0 &&
            anchored.rowTexts.every(text => !text.includes(TEAM_NAME)),
          'E2: no row repeats the team’s own name'
        )
        check(
          phone,
          near2(anchored.rows[NEXT_ROW]?.y, start(anchored)),
          `E2: ${NEXT_ROW} starts right under the pills`
        )
        const previous = anchored.rows[PREVIOUS_ROW]
        check(
          phone,
          previous == null ||
            previous.y < anchored.pill.y + anchored.pill.height,
          `E2: ${PREVIOUS_ROW} is under the head`
        )
        check(
          phone,
          near2(anchored.card?.y, rest.card?.y) &&
            near2(anchored.pill.y, rest.pill.y),
          'E2: the card and pills have not moved'
        )
        await header(phone, 'schedule', THE_TEAM, false)

        // E3 — dragging down shows the earlier games, the card held still.
        const down = await drag(phone, 300)
        check(
          phone,
          (down.rows[PREVIOUS_ROW]?.y ?? -1) >= down.pill.y + down.pill.height,
          `E3: ${PREVIOUS_ROW} is below the pills`
        )
        check(
          phone,
          near2(down.card?.y, rest.card?.y) && near2(down.pill.y, rest.pill.y),
          'E3: the card and pills have not moved'
        )
        await header(phone, 'drag-down', THE_TEAM, false)

        // E4 — all the way to the top of the list.
        const top = await dragToEnd(phone, 400)
        check(
          phone,
          near2(top.content?.y, start(top)),
          'E4: the schedule’s heading is back under the pills'
        )
        check(
          phone,
          (top.rows[FIRST_ROW]?.y ?? -1) > (top.content?.y ?? Infinity),
          `E4: ${FIRST_ROW} is directly below the heading`
        )
        check(
          phone,
          near2(top.card?.y, rest.card?.y) && near2(top.pill.y, rest.pill.y),
          'E4: the card and pills have still not moved'
        )
        await header(phone, 'list-top', THE_TEAM, false)

        // E5 — drag up: everything rises together, then the pills pin.
        let before = top
        let pinned: DeviceLayout | undefined
        for (let step = 1; step <= 12; step++) {
          const now = await drag(phone, -250)
          if (
            now.pill.y >= 0 &&
            near2(now.pill.y, before.pill.y) &&
            rowsRose(topsOf(before.rows), topsOf(now.rows), tolerance)
          ) {
            pinned = now
            break
          }
          check(
            phone,
            now.pill.y < before.pill.y - tolerance,
            `E5: step ${step}, the pills rise with the rows`
          )
          before = now
        }
        check(phone, pinned != null, 'E5: the pills pin and the rows go on')
        check(
          phone,
          pinned != null &&
            (pinned.card == null ||
              pinned.card.y + pinned.card.height <= pinned.pill.y),
          'E5: the card has gone under the header'
        )
        await header(phone, 'pinned', THE_TEAM, true)

        // E6 — drag down while pinned: the list returns to its top before
        // the card comes back.
        let topBack = false
        for (let i = 0; i < 20; i++) {
          const last = JSON.stringify(await read(phone))
          const now = await drag(phone, 300)
          if (near2(now.content?.y, start(now))) topBack = true
          const cardShowing =
            now.card != null && now.card.y > (pinned?.pill.y ?? 0)
          if (cardShowing && !topBack)
            check(phone, false, 'E6: the card came back before the list’s top')
          if (JSON.stringify(now) === last) break
        }
        const back = await settled(phone)
        check(phone, topBack, 'E6: the list came back to its top first')
        check(
          phone,
          near2(back.card?.y, rest.card?.y) && near2(back.pill.y, rest.pill.y),
          'E6: at rest the card and pills are where they started'
        )
      })
    },

    // E7 — every tab pins, and each tap starts that tab under the pills.
    'tabs-pin': async ctx => {
      await onPhone(ctx, 'tabs-pin', 'member', async (phone, world) => {
        const { tolerance } = phone
        const rest = await open(phone, teamPath(world))
        const lead = leadOf(rest)
        await tapPill(phone, 'Team')
        let pinned = await read(phone)
        for (let i = 0; i < 8; i++) {
          const now = await drag(phone, -250)
          if (now.pill.y >= 0 && near(now.pill.y, pinned.pill.y, tolerance))
            break
          pinned = now
        }
        pinned = await settled(phone)
        check(
          phone,
          pinned.pill.y >= 0 && pinned.pill.y < rest.pill.y - tolerance,
          'E7: the pills pin on Team'
        )
        await header(phone, 'team-pinned', THE_TEAM, true)
        for (const name of ['Stats', 'Videos', 'Schedule']) {
          const now = await tapPill(phone, name)
          check(
            phone,
            near(now.pill.y, pinned.pill.y, tolerance),
            `E7: ${name} leaves the pills pinned where they were`
          )
          await header(phone, `${name.toLowerCase()}-pinned`, THE_TEAM, true)
          const top =
            name === 'Schedule' ? now.rows[NEXT_ROW]?.y : now.content?.y
          check(
            phone,
            near(top, now.pill.y + lead, tolerance),
            `E7: ${name} starts directly under the pills`
          )
        }
      })
    },

    // E8 — opened on the schedule by its address.
    'schedule-tab': async ctx => {
      await onPhone(ctx, 'schedule-tab', 'member', async (phone, world) => {
        const { tolerance } = phone
        const rest = await open(phone, teamPath(world))
        const now = await open(phone, `${teamPath(world)}?tab=schedule`)
        check(
          phone,
          near(now.rows[NEXT_ROW]?.y, now.pill.y + leadOf(rest), tolerance),
          `E8: ${NEXT_ROW} starts right under the pills`
        )
        check(
          phone,
          near(now.card?.y, rest.card?.y, tolerance),
          'E8: the card is showing'
        )
      })
    },

    // E13 — from the anchor, a drag up still pins the pills, with the
    // anchored game right under them, unless the page ends first; a finished
    // division opens at its last game, and its page stops there rather than
    // scroll that game away.
    'drag-from-anchor': async ctx => {
      await onPhone(ctx, 'drag-from-anchor', 'member', async (phone, world) => {
        const { tolerance, scale } = phone
        for (const division of ['normal', 'over']) {
          const rest = await open(phone, teamPath(world, division))
          const lead = leadOf(rest)
          const start = (layout: DeviceLayout): number => layout.pill.y + lead
          let before = await open(
            phone,
            `${teamPath(world, division)}?tab=schedule`
          )
          let pinned: DeviceLayout | undefined
          let after: DeviceLayout | undefined
          for (let step = 0; step < 12 && pinned == null; step++) {
            const now = await drag(phone, -100)
            if (now.pill.y >= 0 && near(now.pill.y, before.pill.y, tolerance)) {
              pinned = before
              after = now
            }
            before = now
          }
          const nodes = await nodesOf(phone)
          const nav = navTop(nodes, phone.height)
          // Units per point as the phone draws them: its capsule's height,
          // which a phone with display zoom draws larger than its width says.
          const units = barScale(nodes) ?? scale
          // With too little schedule after its row to pin them, the page
          // opens at its own end and stops there, with no room added under
          // the last row (62800d56b, after the legacy device check was
          // written; the browser twin reads the same): the drag moves
          // nothing, and the card still shows.
          // An iPhone lists a game by words inside its card: the room under
          // the page is under the cards. iOS's compact bar stands lower.
          const opened =
            pinned != null && after != null
              ? phonePageEnd(
                  pinned,
                  after,
                  nav,
                  units,
                  tolerance,
                  cardsOf(nodes),
                  expectedGap(nodes, phone.width)
                )
              : undefined
          const ended = opened != null && opened.atEnd && opened.spacer <= 1
          check(
            phone,
            (pinned != null && pinned.pill.y < rest.pill.y - tolerance) ||
              ended,
            `E13 ${division}: dragging up from the anchor pins the pills, or the page ends first`
          )
          const anchor = division === 'over' ? LAST_ROW : NEXT_ROW
          const row = pinned?.rows[anchor]?.y
          // In points as the phone draws them (its capsule's scale).
          const slack = (tolerance / scale) * units
          const below =
            row != null && pinned != null && row >= start(pinned) - slack
          const atStart =
            row != null &&
            pinned != null &&
            (ended
              ? below
              : row <= start(pinned) + slack &&
                row >= start(pinned) - 100 * units - slack)
          // A finished division's last game cannot reach the content start:
          // where the pills pin before the page ends (an iPhone's slower
          // drags), the last game stands at, or still below, the place the
          // page's end puts it, and the checks below judge it at that end. A
          // last game stopped higher, room left under it, fails here.
          const lastAtEnd =
            row != null &&
            pinned != null &&
            atOrPastEnd(
              cardOf(nodes, pinned.rows[anchor]) ?? pinned.rows[anchor],
              nav,
              units,
              expectedGap(nodes, phone.width),
              tolerance / scale
            )
          check(
            phone,
            atStart || (division === 'over' && below && !ended && lastAtEnd),
            `E13 ${division}: ${anchor} is at the content start under the pinned pills, or showing below them at the page's end`
          )
          // The name is in the header, unless the page ended with the card
          // still showing.
          await header(phone, `${division}-anchor-pinned`, THE_TEAM, !ended)
          // A division too short to fill the screen stops at its own end, with
          // no room under its last row. A full one goes on scrolling, so its
          // last games can be reached.
          const end = await dragToEnd(phone, -200)
          if (division === 'over') {
            // The bar as it stands at the end: iOS's compact bar is lower.
            const endNodes = await nodesOf(phone)
            const endNav = navTop(endNodes, phone.height)
            const expected = expectedGap(endNodes, phone.width)
            check(
              phone,
              anchoredUnder(
                // dragToEnd returns once a drag moved nothing.
                {
                  atEnd: true,
                  spacer: phonePageEnd(
                    end,
                    end,
                    endNav,
                    units,
                    undefined,
                    cardsOf(endNodes),
                    expected
                  ).spacer
                },
                end.rows[anchor]?.y,
                start(end),
                tolerance
              ),
              `E13 over: the page stops with ${anchor} under the pinned pills, or at its own end with no room under it`
            )
            // Its last game's card sits one card margin above the bar
            // (#532): the screen and what it measures are kept before the
            // check.
            const last = cardOf(endNodes, end.rows[anchor]) ?? end.rows[anchor]
            const gap = gapAbove(endNav, last, units)
            await phone.m.takeScreenshot(phone.ctx.artifact('gap.png'))
            writeFileSync(
              phone.ctx.artifact('gap.txt'),
              `${phone.ctx.surface}: ${anchor}'s card bottom ${last == null ? 'none' : last.y + last.height}, ` +
                `tab bar top ${endNav}, ${units} units a point, gap ${gap?.toFixed(1)} pt (expected ${expected})\n`
            )
            check(
              phone,
              gap != null && Math.abs(gap - expected) <= 2,
              `E13 over: ${anchor} ends ${expected} ± 2 pt above the tab bar (read ${gap?.toFixed(1)} pt)`
            )
          } else {
            const last = end.rows[LAST_ROW]
            check(
              phone,
              last != null &&
                last.y >= end.pill.y + end.pill.height &&
                last.y + last.height <= phone.height,
              `E13 normal: a full season scrolls on to its last game, ${LAST_ROW}`
            )
          }
        }
      })
    },

    // P1–P3 — a player's page: the card in full, its pills, which pin.
    'player-pills': async ctx => {
      await onPhone(ctx, 'player-pills', 'coach', async (phone, world) => {
        const { tolerance } = phone
        // P1 — the card in full, the four pills under it.
        const player = await openPlayer(phone, world)
        check(
          phone,
          player.card != null &&
            player.card.y + player.card.height <= player.pill.y,
          'P1: the card is above the pills'
        )
        const lead = leadOf(player)
        const playerStart = (layout: DeviceLayout): number =>
          layout.pill.y + lead
        await header(phone, 'player-arrive', THE_PLAYER, false)

        // P2 — drag up: the card and pills rise with the videos, then the
        // pills pin and the name is in the header.
        let before = player
        let beforeMarks = highlightMarks(await nodesOf(phone))
        let pinned: DeviceLayout | undefined
        for (let step = 1; step <= 12; step++) {
          const now = await drag(phone, -250)
          const nowMarks = highlightMarks(await nodesOf(phone))
          const moved = Object.entries(nowMarks).some(
            ([key, y]) =>
              beforeMarks[key] != null && y < beforeMarks[key] - tolerance
          )
          if (
            now.pill.y >= 0 &&
            near(now.pill.y, before.pill.y, tolerance) &&
            moved
          ) {
            pinned = now
            break
          }
          check(
            phone,
            now.pill.y < before.pill.y - tolerance,
            `P2: step ${step}, the pills rise with the videos`
          )
          before = now
          beforeMarks = nowMarks
        }
        check(phone, pinned != null, 'P2: the pills pin and the videos go on')
        const rose = player.pill.y - (pinned?.pill.y ?? player.pill.y)
        check(
          phone,
          pinned != null &&
            rose > tolerance &&
            // Android leaves out what is off screen; iOS keeps the card.
            (pinned.card == null
              ? !phone.ios
              : pinned.card.y + pinned.card.height <= pinned.pill.y &&
                pinned.card.y <= (player.card?.y ?? 0) - rose + tolerance),
          'P2: the card has gone under the header'
        )
        await header(phone, 'player-pinned', THE_PLAYER, true)

        // P3 — each pill leaves the pills pinned and starts its tab under
        // them.
        for (const name of ['Stats', 'Walk-up', 'Teams', 'Videos']) {
          const now = await tapPill(phone, name)
          check(
            phone,
            near(now.pill.y, pinned?.pill.y, tolerance),
            `P3: ${name} leaves the pills pinned where they were`
          )
          check(
            phone,
            near(now.content?.y, playerStart(now), tolerance),
            `P3: ${name} starts directly under the pills`
          )
          if (name === 'Stats')
            await ctx.checkpoint('player-stats', {
              expect: [{ text: 'Walk-up' }]
            })
        }
        const home = await dragToEnd(phone, 400)
        check(
          phone,
          near(home.card?.y, player.card?.y, tolerance) &&
            near(home.pill.y, player.pill.y, tolerance),
          'P3: dragged back down, the card and pills are where they began'
        )
      })
    },

    // P5 — Stats, pinned, then a division with no pitching: the tab is shorter
    // where it is, and the pills stay pinned with Stats under them.
    'shrinking-tab': async ctx => {
      await onPhone(ctx, 'shrinking-tab', 'coach', async (phone, world) => {
        const { tolerance } = phone
        const player = await openPlayer(phone, world)
        const lead = leadOf(player)
        let up = await read(phone)
        for (let i = 0; i < 12; i++) {
          const now = await drag(phone, -250)
          if (now.pill.y >= 0 && near(now.pill.y, up.pill.y, tolerance)) break
          up = now
        }
        const stats = await tapPill(phone, 'Stats')
        check(
          phone,
          stats.pill.y < player.pill.y - tolerance,
          'P5: Stats opens with the pills pinned'
        )
        const press = async (words: string): Promise<void> => {
          const target = (await nodesOf(phone)).find(
            n => n.bounds != null && label(n).startsWith(words)
          )?.bounds
          if (target == null) expect.fail(`${words} is not on screen`)
          await tapAt(phone, target)
          await pause(800)
        }
        await press('Filter')
        await press('Spring')
        await press('Show these')
        for (let i = 0; i < 20; i++) {
          if (!(await nodesOf(phone)).some(n => label(n) === 'Pitching')) break
          await pause(250)
        }
        const shrunk = await settled(phone)
        phone.lines.push(`P5 shrunk: ${JSON.stringify(shrunk)}`)
        await ctx.checkpoint('player-shrunk', {
          expect: [{ text: 'Pitching', absent: true }]
        })
        check(
          phone,
          near(shrunk.pill.y, stats.pill.y, tolerance),
          'P5: the pills stay pinned'
        )
        check(
          phone,
          near(shrunk.content?.y, shrunk.pill.y + lead, tolerance),
          'P5: Stats still starts right under the pills'
        )
      })
    }
  }
})
