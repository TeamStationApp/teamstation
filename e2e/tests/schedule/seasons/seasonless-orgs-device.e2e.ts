import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { BlockedError } from '../../../core/result'
import type { HarnessContext } from '../../../core/spec'
import { defineHarness } from '../../../core/spec'
import {
  contactSheet,
<<<<<<< origin/develop
  frames,
  type GrayFrame,
=======
  decodeFirstFrame,
  eachGrayFrame,
  frameTimes,
>>>>>>> paul/schedulingImprovements
  recordScreen,
  STRIP,
  videoSize
} from '../../../core/video'
<<<<<<< origin/develop
import { pillBehind } from '../../../rigs/app/tabPillPhone'
import { tapAt } from '../../../rigs/app-shell/longListsPhone'
=======
import {
  type Band,
  lineLevels,
  restRow,
  rowMove,
  rowPicture,
  rowShows,
  rowTopPerFrame
} from '../../../rigs/app/keyboardMotion'
>>>>>>> paul/schedulingImprovements
import {
  type Bounds,
  flatten,
  type HierarchyNode,
  label,
  navTop
} from '../../../rigs/people/pinnedHeadLogic'
import { pause } from '../../../rigs/people/pinnedHeadPhone'
import { bringClear } from '../../../rigs/schedule/seasonsPhone'
import { apiAs } from '../divisions/divisionWeb'

/**
 * The Division and Team Orgs tabs on the phone app over the
 * `seasonless-league` world, the device half of
 * `schedule/seasons/seasonless-divisions#orgs-tabs` (whose web half draws
 * the motion): 12U's Orgs tab is the strip's last, reached by scrolling the
 * strip, and lists Parent League Riverside LL and Parent Season Spring 2027;
 * Majors' lists the league alone; the Labor Day Classic has no Orgs tab; the
 * Tigers' lists the league, then 12U above Minors. Each screen is opened by
 * the develop build's own link, as `leagueAdmin`. On iOS, Riverside LL's,
 * 12U's and the Tigers' strips, and Majors' opened from its league, each draw
 * the pill behind their first tab, read from a screenshot before any tap on
 * the strip. A page opened from another shows Loading… first, and iOS never
 * draws glass made in a page that fades in from nothing.
 *
 * `season-row-joins`: on Spring 2027, Add Division, Add existing division,
 * Majors under "In Riverside LL": back on the season, Majors grows in below
<<<<<<< origin/develop
 * 12U. The phone's screen is recorded around the tap, and Majors' emblem,
 * read back from where it rests, comes in over frames, from its top down:
 * never in one.
=======
 * 12U and the Auto-Scheduler row moves down with it. The phone's screen is
 * recorded around the tap, and the row, known in every frame by how it
 * looked before, passes through at least three places between where it stood
 * and where it rests, none farther from the next than the app's ease goes in
 * the time between them: never one jump. A recording that cannot tell blocks
 * the scenario.
>>>>>>> paul/schedulingImprovements
 *
 * `copy-picks-season`: on a season with no divisions, Add Division, Copy
 * divisions from a previous season: the season picker comes up as the sheet
 * goes (iOS drops a modal presented over one still going down), and choosing
 * Spring 2027 copies its 12U in.
 */

/** The develop build's link scheme (`rigs/app/pointAtStack.ts`'s `PHONE_SCHEME`). */
const SCHEME = 'teamstation-develop'
const SPRING = 'Spring 2027'
/** Each page's strip from its left, the tab it opens on first. */
const LEAGUE_TABS = ['Seasons', 'Divisions', 'Teams']
const DIVISION_TABS = ['Standings', 'Schedule', 'Stats']
const TEAM_TABS = ['Videos', 'Schedule', 'Team']

interface Phone {
  ctx: HarnessContext
  m: any
  appId: string
  lines: string[]
}

/** A regular expression matching `text` exactly. */
const exactly = (text: string): string =>
  `^${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`

/** A regular expression matching a label that holds `text`. */
const holding = (text: string): string =>
  `.*${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}.*`

/** A section title, drawn in capitals: either case. */
const title = (text: string): string =>
  `(${holding(text)}|${holding(text.toUpperCase())})`

function check(phone: Phone, ok: boolean, message: string): void {
  phone.lines.push(`${ok ? 'ok' : 'FAIL'}: ${message}`)
  expect(ok, message).equals(true)
}

async function nodesOf(phone: Phone): Promise<HierarchyNode[]> {
  return flatten((await phone.m.hierarchy()) as HierarchyNode)
}

async function seen(
  phone: Phone,
  text: string,
  timeout = 20000
): Promise<boolean> {
  return await phone.m.assertVisible({ text, timeout }).then(
    () => true,
    () => false
  )
}

/** Opens a page by its link from a stopped app, and waits for `text`. */
async function open(phone: Phone, path: string, text: string): Promise<void> {
  const { m, appId } = phone
  await m.stopApp({ appId })
  await m.openLink({ link: `${SCHEME}://${path.replace(/^\//, '')}` })
  // iOS may ask once whether to open the link in the app.
  if (await seen(phone, '^Open$', 2500)) await m.tapOn({ text: '^Open$' })
  check(phone, await seen(phone, holding(text), 30000), `${path} shows ${text}`)
  await pause(1500)
}

/** The box of the strip's tab named `name`, if the hierarchy has it. */
async function tabBox(phone: Phone, name: string): Promise<Bounds | undefined> {
  // The bottom bar holds Videos and Schedule too: the strip's tab is the
  // highest of them.
  return (await nodesOf(phone))
    .filter(node => label(node) === name && node.bounds != null)
    .map(node => node.bounds!)
    .sort((a, b) => a.y - b.y)[0]
}

/** On iOS, the strip has its pill, behind the first of its tabs, as a page opens. */
async function pillShows(
  phone: Phone,
  page: string,
  names: string[]
): Promise<void> {
  if (phone.ctx.surface !== 'ios-app') return
  const file = phone.ctx.artifact(
    `pill-${page.replace(/\W+/g, '-').toLowerCase()}.png`
  )
  const pill = await pillBehind(phone.m, names, file)
  check(phone, pill === names[0], `${page}: the pill is behind ${names[0]}`)
}

/**
 * Brings the strip's Orgs tab into view: a phone's strip can hold it past
 * its right edge, so the strip is swiped left along its own row until Orgs
 * shows, then Orgs is tapped.
 */
async function chooseOrgs(phone: Phone): Promise<void> {
  for (let i = 0; i < 4 && !(await seen(phone, '^Orgs$', 1500)); i++) {
    let strip: Bounds | undefined
    for (const name of ['Standings', 'Stats', 'Schedule', 'Videos', 'People']) {
      strip = await tabBox(phone, name)
      if (strip != null) break
    }
    if (strip == null) break
    const y = Math.round(strip.y + strip.height / 2)
    const info = (await phone.m.platformInfo().catch(() => ({}))) as {
      screenWidth?: number
    }
    const width = info.screenWidth ?? strip.x + strip.width * 3
    await phone.m.swipe({
      start: `${Math.round(width * 0.8)},${y}`,
      end: `${Math.round(width * 0.2)},${y}`,
      duration: 600
    })
    await pause(800)
  }
  check(phone, await seen(phone, '^Orgs$', 5000), 'the strip reaches Orgs')
  await phone.m.tapOn({ text: '^Orgs$' })
  await pause(1000)
}

/**
 * The screen's height in points: the hierarchy's root (the window), else
 * what its nodes reach. Content scrolled past the window's foot reaches
 * further than the screen does.
 */
function screenHeight(nodes: HierarchyNode[]): number {
  const root = nodes[0]?.bounds
  if (root != null && root.height > 0) return root.y + root.height
  return Math.max(
    0,
    ...nodes.map(node =>
      node.bounds == null ? 0 : node.bounds.y + node.bounds.height
    )
  )
}

/** The box of the first node whose label starts with `start`. */
function boxStarting(
  nodes: HierarchyNode[],
  start: string
): Bounds | undefined {
  return nodes.find(
    node => label(node).startsWith(start) && node.bounds != null
  )?.bounds
}

/**
<<<<<<< origin/develop
 * How a row's emblem came into the picture, in the frames just before it
 * rests (the last ones): how dark a band near its top and one near its foot
 * are, of what each is at rest. Read back until neither is there, so the
 * page sliding in before is not counted.
 */
function emblemArrives(
  film: GrayFrame[],
  row: { y: number; height: number }
): Array<{ top: number; foot: number }> {
  const dark = (frame: GrayFrame, from: number): number => {
    const start = Math.round(row.y + from * row.height) * frame.width
    const end = Math.round(row.y + (from + 0.1) * row.height) * frame.width
    let sum = 0
    for (let i = start; i < end; i++) sum += 255 - frame.data[i]
    return sum / (end - start)
  }
  const rest = film.at(-1)!
  const arriving: Array<{ top: number; foot: number }> = []
  for (const frame of [...film].reverse()) {
    const top = dark(frame, 0.3) / dark(rest, 0.3)
    const foot = dark(frame, 0.6) / dark(rest, 0.6)
    if (top < 0.2 && foot < 0.2) break
    const last = arriving.at(-1)
    if (top > 0.97 && foot > 0.97) continue
    // A film sampled above the phone's own frames repeats each of them.
    if (last?.top !== top || last.foot !== foot) arriving.push({ top, foot })
  }
  return arriving
=======
 * Scrolls the page up where the row whose label starts with `start` is under
 * the tab bar, or would be once another row as tall as `above`'s joins above
 * it: as far as that, or as the page goes.
 */
async function clearOfTabBar(
  phone: Phone,
  start: string,
  above?: string
): Promise<void> {
  const nodes = await nodesOf(phone)
  const row = boxStarting(nodes, start)
  const joining = above == null ? undefined : boxStarting(nodes, above)
  if (row == null) return
  const screen = screenHeight(nodes)
  const over =
    row.y + row.height + (joining?.height ?? 0) - navTop(nodes, screen)
  if (over <= 0) return
  const x = Math.round(row.x + row.width / 2)
  const from = Math.round(screen * 0.6)
  await phone.m.swipe({
    start: `${x},${from}`,
    end: `${x},${Math.round(from - Math.min(over + screen * 0.02, screen * 0.4))}`,
    duration: 600
  })
  await pause(1500)
>>>>>>> paul/schedulingImprovements
}

export default defineHarness({
  id: 'schedule/seasons/seasonless-orgs-device',
  title:
    'The Division and Team Orgs tabs are reachable on the phone app and list the parent league and season',
  kind: 'e2e',
  covers: [
    'src/app/components/InPlaceFade.tsx',
    'src/app/screens/LeaguePage.tsx',
    'src/app/screens/OrgsTab.tsx',
    'src/app/screens/SeasonScreen.tsx',
    'src/app/screens/SeasonPicker.tsx',
    'src/app/components/ChoiceSheet.tsx',
    'src/app/screens/GroupLinkScreen.tsx',
    'src/app/screens/teamOrgs.ts',
    'src/app/screens/DivisionPresentation.tsx',
    'src/app/screens/TeamScreen.tsx',
    'src/app/screens/TeamPage.tsx',
    'src/app/screens/GroupScreen.tsx',
    'src/app/components/PillTabs.tsx',
    'src/app/components/KindPill.tsx',
    'src/server/dev/fixtures/seasonlessLeague.ts'
  ],
  stack: 'isolated',
  fixtures: ['seasonless-league'],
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
  minutes: 8,
  guards: [],
  faults: ['api-500', 'wrong-data', 'app-crash'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'orgs-tabs': async ctx => {
      const world = await ctx.fixture('seasonless-league')
      const ids = world.ids
      const n = (name: string): string => `${name} ${world.nonce}`
      const ios = ctx.surface === 'ios-app'
      const m = ctx.attached('phone')
      const phone: Phone = {
        ctx,
        m,
        appId: ctx.app(ios ? 'teamstation-ios' : 'teamstation-android'),
        lines: []
      }
      try {
        await ctx.signIn('leagueAdmin', m)

        // 12U: the Division pill; Orgs, the strip's last, lists the league
        // and the season.
        await open(phone, `/divisions/${ids.twelveU}`, n('12U'))
        check(
          phone,
          await seen(phone, '^Division$'),
          '12U has the Division pill'
        )
        check(
          phone,
          // The row reads "Spring 2027 • Season"; iOS names it by its label.
          await seen(
            phone,
            `(${holding(`${SPRING} • Season`)}|${exactly(`Open season ${SPRING}`)})`
          ),
          '12U shows its season row'
        )
        await pillShows(phone, '12U', DIVISION_TABS)
        await chooseOrgs(phone)
        check(phone, await seen(phone, title('Parent League')), 'Parent League')
        check(phone, await seen(phone, title('Parent Season')), 'Parent Season')
        check(
          phone,
          await seen(phone, holding(n('Riverside LL'))),
          '12U’s league is Riverside LL'
        )
        check(
          phone,
          await seen(phone, holding(`${SPRING}, Season`)),
          '12U’s season is Spring 2027'
        )
        await m.takeScreenshot(
          ctx.artifact(`division-orgs-${ios ? 'ios' : 'android'}.png`)
        )
        await m.tapOn({ text: holding(n('Riverside LL')) })
        check(
          phone,
          await seen(phone, exactly('Divisions'), 20000),
          'the league row opens Riverside LL'
        )
        await pause(1500)
        await pillShows(phone, 'Riverside LL', LEAGUE_TABS)
        // A division opened from another page shows Loading… first, as one
        // opened by its link may not.
        await m.tapOn({ text: exactly('Divisions') })
        check(
          phone,
          await seen(phone, holding(n('Majors'))),
          'Riverside LL lists Majors'
        )
        // The bottom bar may lie over it on a short phone.
        await tapAt(
          m,
          await bringClear(
            { phone, lines: phone.lines },
            new RegExp(`^(Open )?${n('Majors')}`)
          )
        )
        check(
          phone,
          await seen(phone, exactly('Standings'), 20000),
          'the row opens Majors'
        )
        await pause(1500)
        await pillShows(phone, 'Majors from its league', DIVISION_TABS)

        // Majors: the league alone.
        await open(phone, `/divisions/${ids.majors}`, n('Majors'))
        await chooseOrgs(phone)
        check(
          phone,
          await seen(phone, title('Parent League')),
          'Majors: Parent League'
        )
        check(
          phone,
          !(await seen(phone, title('Parent Season'), 2000)),
          'Majors: no Parent Season'
        )

        // The Labor Day Classic: no Orgs tab.
        await open(
          phone,
          `/groups/division/${ids.laborDay}`,
          n('Labor Day Classic')
        )
        check(
          phone,
          !(await seen(phone, '^Orgs$', 2000)) &&
            (await tabBox(phone, 'Orgs')) == null,
          'the Labor Day Classic has no Orgs tab'
        )

        // Tigers: the Team pill; Orgs lists the league, then 12U above
        // Minors.
        await open(phone, `/teams/${ids.tigers}`, n('Tigers'))
        check(
          phone,
          await seen(phone, '^Team$'),
          'the Tigers have the Team pill'
        )
        await pillShows(phone, 'Tigers', TEAM_TABS)
        await chooseOrgs(phone)
        check(
          phone,
          await seen(phone, title('Parent League')),
          'Tigers: Parent League'
        )
        const twelve = (await nodesOf(phone)).find(node =>
          label(node).startsWith(n('12U'))
        )?.bounds
        const minors = (await nodesOf(phone)).find(node =>
          label(node).startsWith(n('Minors'))
        )?.bounds
        check(
          phone,
          twelve != null && minors != null && twelve.y < minors.y,
          'Tigers: 12U above Minors'
        )
        await m.takeScreenshot(
          ctx.artifact(`team-orgs-${ios ? 'ios' : 'android'}.png`)
        )
      } finally {
        writeFileSync(
          ctx.artifact('orgs-tabs.txt'),
          phone.lines.join('\n') + '\n'
        )
      }
    },

    'copy-picks-season': async ctx => {
      const world = await ctx.fixture('seasonless-league')
      const ids = world.ids
      const n = (name: string): string => `${name} ${world.nonce}`
      const ios = ctx.surface === 'ios-app'
      const platform = ios ? 'ios' : 'android'
      const m = ctx.attached('phone')
      const phone: Phone = {
        ctx,
        m,
        appId: ctx.app(ios ? 'teamstation-ios' : 'teamstation-android'),
        lines: []
      }
      const copy = 'Copy divisions from a previous season'
      try {
        const made = await apiAs(
          ctx,
          world,
          'leagueAdmin',
          'POST',
          '/seasons',
          {
            leagueId: ids.riverside,
            name: 'Fall 2027',
            startsOn: '2027-09-01',
            endsOn: '2027-11-30',
            timezone: 'UTC',
            idempotencyKey: `${world.nonce}-copy-fall-2027`
          }
        )
        expect(made.status, JSON.stringify(made.body)).equals(201)
        await ctx.signIn('leagueAdmin', m)
        await open(
          phone,
          `/seasons/${(made.body as { id: string }).id}`,
          'No divisions yet'
        )
        /** Opens the picker from the sheet, the way every time. */
        const openPicker = async (time: string): Promise<void> => {
          await m.tapOn({ text: exactly('Add Division') })
          check(phone, await seen(phone, holding(copy)), `${time}: the sheet`)
          await m.tapOn({ text: holding(copy) })
          check(
            phone,
            (await seen(phone, exactly('Copy divisions from'))) &&
              (await seen(phone, holding(SPRING))),
            `${time}: the picker comes up with Spring 2027`
          )
        }
        await openPicker('first')
        await m.takeScreenshot(ctx.artifact(`copy-picker-${platform}.png`))
        // Cancel, and again: the sheet and the picker each come back.
        await m.tapOn({ text: exactly('Cancel') })
        check(
          phone,
          await seen(phone, holding('No divisions yet')),
          'Cancel goes back to the season, nothing copied'
        )
        await pause(1000)
        await openPicker('second')
        await m.tapOn({ text: holding(SPRING) })
        check(
          phone,
          await seen(phone, holding(`Open ${n('12U')}`), 30000),
          'Fall 2027 lists the 12U copied from Spring 2027'
        )
        await m.takeScreenshot(ctx.artifact(`copy-picked-${platform}.png`))
      } finally {
        writeFileSync(
          ctx.artifact(`copy-picks-season-${platform}.txt`),
          phone.lines.join('\n') + '\n'
        )
      }
    },

    'season-row-joins': async ctx => {
      const world = await ctx.fixture('seasonless-league')
      const ids = world.ids
      const n = (name: string): string => `${name} ${world.nonce}`
      const ios = ctx.surface === 'ios-app'
      const platform = ios ? 'ios' : 'android'
      const m = ctx.attached('phone')
      const phone: Phone = {
        ctx,
        m,
        appId: ctx.app(ios ? 'teamstation-ios' : 'teamstation-android'),
        lines: []
      }
      try {
        await ctx.signIn('leagueAdmin', m)
        await open(phone, `/seasons/${ids.spring2027}`, n('12U'))
        check(
          phone,
          await seen(phone, holding('Auto-Scheduler')),
          'Spring 2027 shows its Auto-Scheduler row'
        )
<<<<<<< origin/develop
=======
        await clearOfTabBar(phone, 'Auto-Scheduler', `Open ${n('12U')}`)
        const before = await nodesOf(phone)
        const twelve = boxStarting(before, `Open ${n('12U')}`)
        const standing = boxStarting(before, 'Auto-Scheduler')
        check(
          phone,
          twelve != null && standing != null,
          'the 12U and Auto-Scheduler rows are on screen'
        )
        // How the row looks with nothing over it, to know it by afterwards.
        const still = ctx.artifact(`row-stands-${platform}.png`)
        await m.takeScreenshot(still)
>>>>>>> paul/schedulingImprovements
        await m.tapOn({ text: exactly('Add Division') })
        check(
          phone,
          await seen(phone, holding('Add existing division')),
          'Add Division offers Add existing division'
        )
        await m.tapOn({ text: holding('Add existing division') })
        check(
          phone,
          (await seen(phone, holding(`In ${n('Riverside LL')}`), 30000)) &&
            (await seen(phone, holding(`Add ${n('Majors')}`), 30000)),
          'the search lists Majors under In Riverside LL'
        )
        await pause(1000)
        // Under the tab bar, a tap on the row would open a tab.
        await clearOfTabBar(phone, `Add ${n('Majors')}`)
        let file: string
        let message: Bounds | undefined
        try {
          file = (
            await recordScreen(
              m,
              ctx.runDir,
              `season-row-joins-${platform}`,
              async () => {
                await m.tapOn({ text: holding(`Add ${n('Majors')}`) })
                check(
                  phone,
                  await seen(phone, holding(`Open ${n('Majors')}`), 30000),
                  'back on Spring 2027, Majors joins its list'
                )
                message = (await nodesOf(phone)).find(
                  node => node.id === 'notice-toast'
                )?.bounds
                // The row's whole move, and its rest after.
                await pause(2500)
              }
            )
          ).file
        } catch (error) {
          if (!/CAPTURE_UNAVAILABLE|capture unavailable/i.test(String(error)))
            throw error
          throw new BlockedError(
            'maestro-d cannot record this phone’s screen: the move is not proven'
          )
        }
        const nodes = await nodesOf(phone)
        const majors = boxStarting(nodes, `Open ${n('Majors')}`)
        const twelveNow = boxStarting(nodes, `Open ${n('12U')}`)
        check(
          phone,
          majors != null && twelveNow != null,
          'the Majors and 12U rows are on screen'
        )
        check(phone, majors!.y > twelveNow!.y, 'Majors is listed below 12U')
        const size = videoSize(file)
        contactSheet(
          file,
          ctx.artifact(`season-row-joins-${platform}-strip.png`)
        )
        const screen = screenHeight(nodes)
<<<<<<< origin/develop
        // Majors' own emblem, which nothing stands over (the notice that it
        // was added floats over the row below), down the middle of it: it
        // stands as far in from the row's edge as from its top.
        const scale = size.height / screen
        const film = await frames(file, {
          x: Math.round((majors!.x + majors!.height / 2) * scale) - STRIP / 2,
          y: 0,
          width: STRIP,
          height: size.height
        })
        const arriving = emblemArrives(film, {
          y: majors!.y * scale,
          height: majors!.height * scale
        })
        const percent = (part: number): number => Math.round(part * 100)
        phone.lines.push(
          `Majors' emblem before it rests, last first (top/foot, % of its rest): ${arriving.map(({ top, foot }) => `${percent(top)}/${percent(foot)}`).join(' ')}`
        )
        // An Android phone's film of 10 to 20 frames a second has two or
        // three of the fifth of a second this takes.
        check(
          phone,
          arriving.length >= (ios ? 3 : 2),
          'Majors comes in over frames, never in one'
=======
        const lines = (points: number): number =>
          Math.round((points * size.height) / screen)
        const rest = restRow(auto!.y, screen, size.height)
        const stood = restRow(standing!.y, screen, size.height)
        const data = await decodeFirstFrame(still, { pixFmt: 'gray', ...size })
        if (data == null) throw new Error(`no picture in ${still}`)
        const picture = rowPicture(
          lineLevels({ ...size, data }),
          stood,
          lines(standing!.height),
          // The page's gap over the row, short of the list above it.
          lines((standing!.y - twelve!.y - twelve!.height) * 0.7)
        )
        // What floats over the page, with its shadow: the message that
        // Majors was added, and the tab bar.
        const hidden: Band[] = [{ top: navTop(nodes, screen), bottom: screen }]
        if (message != null)
          hidden.push({
            top: message.y,
            bottom: message.y + message.height
          })
        const bands = hidden.map(band => ({
          top: lines(band.top) - 4,
          bottom: lines(band.bottom) + 4
        }))
        const levels: Float64Array[] = []
        await eachGrayFrame(file, size, frame => {
          levels.push(lineLevels(frame))
        })
        const times = frameTimes(file)
        const tops = rowTopPerFrame(levels, picture, stood, rest, bands)
        const move = rowMove(tops, times, stood, rest, {
          restHidden: !rowShows(picture, rest, bands)
        })
        phone.lines.push(
          `Auto-Scheduler top per frame, at ms: ${tops
            .map((y, i) => `${y ?? '-'}@${Math.round(times[i] * 1000)}`)
            .join(' ')}`,
          `stood ${stood}, rests ${rest}, hidden ${bands
            .map(band => `${band.top}-${band.bottom}`)
            .join(' ')}: ${move.verdict}, ${move.why}`
        )
        if (move.verdict === 'unproven')
          throw new BlockedError(`the row’s move is not proven: ${move.why}`)
        check(
          phone,
          move.verdict === 'moved',
          `the Auto-Scheduler row moves down over frames, never in one: ${move.why}`
>>>>>>> paul/schedulingImprovements
        )
        // Its height grows too, from its top down: a row whose height jumps
        // only fades, its emblem's top and foot alike.
        if (ios)
          check(
            phone,
            arriving.some(({ top, foot }) => top - foot > 0.2),
            'Majors grows in from its top down'
          )
      } finally {
        writeFileSync(
          ctx.artifact(`season-row-joins-${platform}.txt`),
          phone.lines.join('\n') + '\n'
        )
      }
    }
  }
})
