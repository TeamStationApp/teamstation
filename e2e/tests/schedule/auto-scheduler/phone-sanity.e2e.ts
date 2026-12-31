import { copyFileSync, writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'

import { expect } from 'chai'

import type { CrossGroup } from '../../../../src/common/divisionScheduling'
import type {
  LatestPreview,
  SchedulePreview
} from '../../../../src/common/schedulePreviews'
import { launchAppFresh } from '../../../core/cloudPhone'
import type { FixtureManifest } from '../../../core/fixtures'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  eachGrayFrame,
  frameTimes,
  recordScreen,
  videoSize
} from '../../../core/video'
import {
  type Box,
  boxOf,
  flatten,
  measure,
  type Node,
  proveLog
} from '../../../rigs/app/keyboardDock'
import { easeReach } from '../../../rigs/app/keyboardMotion'
import {
  appLink,
  openInApp,
  pointAtStack
} from '../../../rigs/app/pointAtStack'
import { apiAs } from '../../../rigs/platform/existingPlayerNative'
import { BUILDING } from '../../../rigs/schedule/autoScheduler'
import {
  literal,
  refuseLocation,
  sqlRows
} from '../../../rigs/schedule/divisionStages'
import { steer } from '../../../rigs/schedule/gridOnPhone'
import { previewPillsShow } from '../../../rigs/schedule/previewPills'
import {
  divisionOf,
  keepPractices,
  type LeagueKey,
  leagueOf,
  majorsGroup,
  schedulerPath,
  WORLD
} from '../../../rigs/schedule/runWorld'

/**
 * The Auto-Scheduler's screens in the phone apps, on the `run-leagues` world:
 * each opens once, whole, and is photographed. The web specs prove the rest.
 * The build's log is read on a longer build, the `packed-league` world's.
 */

/** The app on the phone, signed in as the leagues' admin. */
interface Phone {
  m: any
  world: FixtureManifest
  platform: 'ios' | 'android'
  /** Opens a page of the app from a stopped app. */
  open: (path: string) => Promise<void>
  /** Keeps the screen as the scenario's proof. */
  photograph: (screen: string) => Promise<void>
}

async function phoneOf(ctx: HarnessContext, named = WORLD): Promise<Phone> {
  const platform = ctx.surface === 'android-app' ? 'android' : 'ios'
  const world = await ctx.fixture(named)
  const appId = ctx.app(`teamstation-${platform}`)
  const m = await ctx.attach('phone', { platform, appId })
  if (platform === 'android') {
    await launchAppFresh(m, { appId })
    await pointAtStack(m, ctx.stack.origin, appId)
  } else {
    await m.launchApp({ appId, stopApp: true, permissions: { all: 'unset' } })
  }
  await ctx.signIn('admin', m)
  return {
    m,
    world,
    platform,
    open: async path => {
      await openInApp(m, appId, appLink(path))
      // At once: an alert left standing is accepted, which opens Settings.
      if (platform === 'ios') await refuseLocation(m, 4000)
      await m.waitForAnimationToEnd()
    },
    photograph: async screen => {
      await m.waitForAnimationToEnd()
      await m.takeScreenshot(ctx.artifact(`phone-${platform}-${screen}.png`))
    }
  }
}

/** Westside's divisions, which the scenarios with practices give them to. */
const westside = (world: FixtureManifest): string[] => [
  divisionOf(world, 'westside', 'Majors'),
  divisionOf(world, 'westside', 'Minors')
]

/** Keeps Westside's run in the stack's database, as its screens save it. */
async function keptRun(
  ctx: HarnessContext,
  world: FixtureManifest,
  added: LeagueKey[],
  groups: CrossGroup[] = []
): Promise<void> {
  await sqlRows(
    ctx,
    'update league_schedule_setups set cross_schedule = $1 where league_id = $2',
    [
      JSON.stringify({
        leagues: added.map(key => ({
          leagueId: leagueOf(world, key),
          seasonId: world.ids[`${key}CurrentSeason`]
        })),
        groups,
        countInBoth: true
      }),
      leagueOf(world, 'westside')
    ]
  )
}

async function autoSchedulerSteps(ctx: HarnessContext): Promise<void> {
  const { m, world, open, photograph } = await phoneOf(ctx)
  await keptRun(
    ctx,
    world,
    ['eastside'],
    [majorsGroup(world, ['westside', 'eastside'], 3)]
  )
  await open(schedulerPath(world))
  await ctx.checkpoint(
    'steps',
    {
      expect: [
        { text: '.*Step 1:.*', timeout: 30_000 },
        { text: `.*${literal(`Eastside ${world.nonce}`)}.*` }
      ]
    },
    m
  )
  await photograph('auto-scheduler-steps')
  await m.scrollUntilVisible({
    element: { text: '.*Step 10:.*' },
    timeout: 120_000,
    maxScrolls: 30
  })
  await m.scrollUntilVisible({ element: { text: 'Build Schedule' } })
  await warningSwaps(ctx, m, world, open)
}

/**
 * A division with no games, taken out of the run and put back, with the page's
 * one warning in sight: its card and "No early warnings." take each other's
 * place. By its box, not by typing a number: a phone's keyboard goes as the
 * page is dragged, which takes the number before the warnings are in sight.
 */
async function warningSwaps(
  ctx: HarnessContext,
  m: any,
  world: FixtureManifest,
  open: Phone['open']
): Promise<void> {
  const NONE = 'No early warnings.'
  const WARNS = '.*Minors.* has no games or practices to schedule\\..*'
  const BOX = 'Auto-schedule Minors'
  await sqlRows(
    ctx,
    'update division_schedule_settings set regular_games = 0 where division_id = $1',
    [divisionOf(world, 'westside', 'Minors')]
  )
  await keptRun(ctx, world, [])
  await open(schedulerPath(world))
  await m.scrollUntilVisible({
    element: { text: BOX },
    timeout: 120_000,
    maxScrolls: 30
  })
  await m.waitForAnimationToEnd()
  const { height: tall } = await screenOf(m)
  const middle = async (): Promise<number> => {
    const { y, height } = await boxNamed(m, BOX)
    return (y + height / 2) / tall
  }
  // Just under the top bar, the last row of the grid leaves room for the
  // warnings over the tab bar.
  const placed = await steer(
    m,
    'y',
    0.03,
    async () => {
      const at = await middle()
      return at >= 0.128 && at <= 0.16 ? 0 : at - 0.144
    },
    20
  )
  if (!placed) throw new Error('The box was not brought under the top bar')
  await m.assertVisible({ text: WARNS })
  const { x, y, width, height } = await boxNamed(m, BOX)
  // Its lower part, clear of the bar.
  const point = `${Math.round(x + width / 2)},${Math.round(y + height * 0.8)}`
  const tells = async (count: string, builds: boolean): Promise<void> => {
    await m.waitForAnimationToEnd()
    const nodes: Array<Node & { enabled?: boolean }> = flatten(
      await m.hierarchy()
    )
    const named = (name: string): typeof nodes =>
      nodes.filter(node => (node.text ?? node.accessibilityText) === name)
    const heading = boxOf(named('Early warnings')[0])!
    const beside = named(count).filter(node => {
      const box = boxOf(node)
      return box != null && box.y < footOf(heading) && footOf(box) > heading.y
    })
    expect(beside.length, `counts ${count} beside its heading`).greaterThan(0)
    const buttons = named('Build Schedule')
    expect(buttons.length, 'Build Schedule buttons').greaterThan(0)
    expect(
      buttons.every(node => node.enabled !== false),
      'Build Schedule can be pressed'
    ).equals(builds)
  }
  await tells('1', false)
  const { file } = await recordScreen(
    m,
    ctx.runDir,
    'early-warnings-phone',
    async () => {
      await delay(1000)
      for (const comes of [NONE, WARNS]) {
        await m.tapOnPoint({ point })
        await m.assertVisible({ text: comes, timeout: 15_000 })
        await delay(1500)
      }
    }
  )
  copyFileSync(file, ctx.artifact('early-warnings-phone.mp4'))
  await m.tapOnPoint({ point })
  await m.assertVisible({ text: NONE, timeout: 15_000 })
  await tells('0', true)
}

async function leagueSearch(ctx: HarnessContext): Promise<void> {
  const { m, world, open, photograph } = await phoneOf(ctx)
  await open(schedulerPath(world))
  await m.tapOn({ id: 'search-leagues', timeout: 30_000 })
  await m.waitForAnimationToEnd()
  // Docked on a phone, the field takes the keyboard only once it is tapped.
  await m.tapOn({ id: 'search-field-input', timeout: 15_000 })
  const add = `Add Eastside ${world.nonce}`
  await m.inputText({ text: `Eastside ${world.nonce}` })
  // Found with the keyboard up, the field docked above it.
  await ctx.checkpoint(
    'found',
    { expect: [{ text: `.*${literal(add)}.*`, timeout: 30_000 }] },
    m
  )
  await photograph('league-search')
}

async function groupDivisions(ctx: HarnessContext): Promise<void> {
  const { m, world, platform, open, photograph } = await phoneOf(ctx)
  await keptRun(
    ctx,
    world,
    ['eastside', 'northside'],
    [majorsGroup(world, ['westside', 'eastside'], 3)]
  )
  await open(schedulerPath(world, '/groups'))
  await ctx.checkpoint(
    'grid',
    {
      expect: [
        { text: '.*Minors.*', timeout: 30_000 },
        { text: '.*Majors.*' },
        { text: '.*How it works.*' }
      ]
    },
    m
  )
  await photograph('group-divisions')

  // A second of Westside's joins the group, whose rows and name's box grow,
  // then leaves it.
  const cell = (key: LeagueKey, division: 'Majors' | 'Minors'): string =>
    `group-division-${divisionOf(world, key, division)}`
  const { y, height } = await boxNamed(m, cell('westside', 'Majors'))
  const { height: tall } = await screenOf(m)
  const row = `${Math.round((100 * (y + height / 2)) / tall)}%`
  // Eastside's rows, which make room for it, beside the names.
  const toEastside = async (): Promise<void> => {
    await m.swipe({ start: `90%,${row}`, end: `55%,${row}`, duration: 500 })
    await m.waitForAnimationToEnd()
  }
  const rowsFilmed = async (
    way: string,
    act: () => Promise<void>
  ): Promise<void> => {
    const name = await boxNamed(m, 'group-name-cell-grp_majors')
    const beside = await boxNamed(m, cell('eastside', 'Majors'))
    const { width: wide } = await screenOf(m)
    const { file } = await recordScreen(
      m,
      ctx.runDir,
      `phone-${platform}-group-name-box-${way}`,
      async () => {
        await delay(1500)
        await act()
        await delay(2500)
      }
    )
    const apart = await rowsApart(file, wide, name, beside)
    proveLog(
      ctx,
      `phone-${platform}-group-name-box-${way}.log`,
      apart
        .map(
          ({ ms, line, gap }) =>
            `${Math.round(ms)} ms: a row's line at ${line.toFixed(1)}, the name's ${gap.toFixed(1)} from it`
        )
        .join('\n') + '\n'
    )
    expect(apart.length, `the rows filmed as the group ${way}`).greaterThan(0)
    expect(
      Math.max(...apart.map(({ gap }) => gap)),
      `a name's row and its league's, as the group ${way}, in points`
    ).lessThan(2)
  }
  await m.tapOn({ id: cell('westside', 'Majors') })
  await m.tapOn({ id: cell('westside', 'Minors') })
  await toEastside()
  await rowsFilmed('grows', async () => {
    await m.tapOn({ text: 'Group Divisions' })
  })
  await m.swipe({ start: `55%,${row}`, end: `95%,${row}`, duration: 500 })
  await m.waitForAnimationToEnd()
  await m.tapOn({ id: cell('westside', 'Minors') })
  await toEastside()
  await rowsFilmed('shrinks', async () => {
    await m.tapOn({ text: 'Ungroup' })
  })
}

/** Step 6 opens whole, scrolls sideways, and takes and shares a number. */
async function interleagueGames(ctx: HarnessContext): Promise<void> {
  const { m, world, platform, open } = await phoneOf(ctx)
  const majors = divisionOf(world, 'westside', 'Majors')
  await keptRun(
    ctx,
    world,
    ['eastside', 'northside'],
    [
      majorsGroup(world, ['westside', 'eastside', 'northside'], 2),
      {
        ...majorsGroup(world, ['westside', 'eastside'], 2),
        id: 'grp_minors',
        name: 'Minors',
        tint: '#B91C1C',
        divisionIds: [
          divisionOf(world, 'westside', 'Minors'),
          divisionOf(world, 'eastside', 'Minors')
        ],
        interleagueGames: {
          [divisionOf(world, 'westside', 'Minors')]: 2,
          [divisionOf(world, 'eastside', 'Minors')]: 2
        }
      }
    ]
  )
  await open(schedulerPath(world))
  const cell = `interleague-cell-${majors}-interleague`
  await m.scrollUntilVisible({
    element: { text: '.*Step 7:.*' },
    timeout: 120_000,
    maxScrolls: 30
  })
  await m.waitForAnimationToEnd()
  const league = { text: literal(`Westside ${world.nonce}`), index: 0 }
  const step = await boxNamed(m, 'interleague-table')
  const { width, height } = await screenOf(m)
  expect(step.y, 'the table’s top, in sight').greaterThan(0)
  expect(step.x + step.width, 'the table’s right edge').lessThan(width)
  // Its columns scroll under a league column that stays.
  const names = await boxNamed(m, `interleague-cell-${majors}-games`)
  const row = `${Math.round((100 * (names.y + names.height / 2)) / height)}%`
  const slide = async (start: string, end: string): Promise<void> => {
    await m.swipe({
      start: `${start},${row}`,
      end: `${end},${row}`,
      duration: 500
    })
    await m.waitForAnimationToEnd()
  }
  // The group's name stays where it is, over whichever of its columns show.
  const title = await boxNamed(m, 'spreadsheet-band-grp_majors')
  // An iPhone reads out the group's name before it.
  const heading = flatten(await m.hierarchy())
    .filter(({ text }) => /# teams$/i.test(text ?? ''))
    .map(node => boxOf(node))
    .find(box => box != null && box.y > footOf(title))
  if (heading == null) throw new Error('no heading under the group’s name')
  const { file } = await recordScreen(
    m,
    ctx.runDir,
    `phone-${platform}-step-6-name-stays`,
    async () => {
      await delay(1500)
      await slide('90%', '50%')
      await delay(1000)
    }
  )
  const places = await wordEdges(file, width, title, heading)
  proveLog(
    ctx,
    `phone-${platform}-step-6-name.log`,
    places
      .map(
        ({ ms, left, right, scrolled }) =>
          `${Math.round(ms)} ms: ${left.toFixed(1)} to ${right.toFixed(1)}, columns ${scrolled.toFixed(1)}`
      )
      .join('\n') + '\n'
  )
  // Its right end tells how far it went: its left one goes behind the leagues.
  const off = places.map(({ left, right }) =>
    Math.max(Math.abs(left - places[0].left), Math.abs(right - places[0].right))
  )
  const late = places.flatMap(({ ms, scrolled }, n) =>
    off[n] < 2 ? [] : [{ n, ms: Math.round(ms), off: off[n], scrolled }]
  )
  const moved = `the frames the group’s name moved in: ${JSON.stringify(late)}`
  expect(late.length, moved).equals(0)
  expect(
    (await boxNamed(m, cell)).x,
    'the first group’s last column, scrolled'
  ).lessThan(names.x + names.width)
  await m.assertVisible(league)
  // To the next group, whose own name takes the place its last one left.
  await recordScreen(
    m,
    ctx.runDir,
    `phone-${platform}-step-6-name-next`,
    async () => {
      await delay(1000)
      for (let slides = 0; slides < 3; slides++) await slide('90%', '45%')
      await delay(1000)
    }
  )
  const next = await boxNamed(m, 'spreadsheet-band-grp_minors')
  expect(next.x, 'the next group’s name, at its columns’ left').greaterThan(
    title.x - 2
  )
  expect(next.x + next.width, 'and its end').lessThan(width)
  await m.takeScreenshot(ctx.artifact(`step-6-${platform}-next-group.png`))
  // From the columns: the leagues' names beside them do not scroll.
  for (let slides = 0; slides < 4; slides++) await slide('60%', '95%')
  await slide('90%', '50%')
  // Pressed key by key, as a person does: Android would otherwise be handed
  // the whole text, whatever was selected.
  const typed = async (games: string): Promise<void> => {
    await m.inputText({ text: games, keyPress: platform === 'android' })
    // An iPhone tells a field's name, not what is in it: `closed` checks both.
    if (platform === 'ios') return
    const field = flatten(await m.hierarchy()).find(
      node => node.id === `${cell}-input`
    )
    expect(field?.text, 'the number typed, in place of the last').equals(games)
  }
  const closed = async (games: string): Promise<void> => {
    await m.pressKey({ key: 'Enter' })
    await m.assertNotVisible({ id: `${cell}-input`, timeout: 10_000 })
    await m.assertVisible({
      text: `Westside ${literal(world.nonce)} Majors, interleague games: ${games}`,
      timeout: 10_000
    })
  }
  // Typed in as soon as the cell is open.
  const retyped = async (games: string): Promise<void> => {
    await m.tapOn({ id: cell })
    await m.assertVisible({ id: `${cell}-input`, timeout: 10_000 })
    await typed(games)
    await closed(games)
  }
  await recordScreen(
    m,
    ctx.runDir,
    `phone-${platform}-step-6-cell-opens`,
    async () => {
      // The cell still closed, for the film to tell how soon the keyboard is up.
      await delay(500)
      await m.tapOn({ id: cell })
      await m.assertVisible({ id: `${cell}-input`, timeout: 10_000 })
      await m.waitForAnimationToEnd()
      await typed('4')
    }
  )
  const field = await boxNamed(m, `${cell}-input`)
  // Above the keyboard, which takes at least the last third of the screen.
  expect(field.y + field.height, 'the open cell’s foot').lessThan(height * 0.67)
  await m.takeScreenshot(ctx.artifact(`step-6-${platform}-typed.png`))
  await closed('4')
  for (const games of ['2', '4', '2', '4', '2']) await retyped(games)
  // More than there are games for: the step warns of it, until it is put right.
  await retyped('24')
  const warnings = { id: 'interleague-warnings' }
  await m.scrollUntilVisible({ element: warnings, maxScrolls: 30 })
  await m.waitForAnimationToEnd()
  await m.assertVisible(warnings)
  await m.takeScreenshot(ctx.artifact(`step-6-${platform}-warned.png`))
  // To the step's title: the cell alone could be in sight yet under the
  // page's header, which would take the tap.
  await m.scrollUntilVisible({
    element: { text: '.*Step 6:.*' },
    direction: 'UP',
    maxScrolls: 30
  })
  await m.waitForAnimationToEnd()
  await retyped('4')
  await m.assertNotVisible({ ...warnings, timeout: 10_000 })
  // Whole and in sight, wherever the columns are scrolled to.
  const auto = '.*Auto-calculate interleague games.*'
  for (const [start, end] of [
    ['60%', '95%'],
    ['90%', '20%']
  ]) {
    await slide(start, end)
    await m.scrollUntilVisible({ element: { text: auto } })
    const button = await boxNamed(m, 'spreadsheet-foot')
    expect(button.x, 'the button’s left edge').greaterThan(0)
    expect(button.x + button.width, 'its right edge').lessThan(width)
  }
  await m.assertVisible({
    text: `.*Eastside ${literal(world.nonce)} Majors 4 · Northside ${literal(world.nonce)} Majors 4.*`
  })
  await m.takeScreenshot(ctx.artifact(`step-6-${platform}.png`))
  await m.tapOn({ text: auto })
  await m.assertNotVisible({ text: auto, timeout: 10_000 })
  await ctx.checkpoint(
    'shared',
    {
      readBack: async () => {
        const deadline = Date.now() + 15_000
        let saved: Record<string, number> = {}
        while (Date.now() < deadline) {
          const [found] = await sqlRows(
            ctx,
            'select cross_schedule from league_schedule_setups where league_id = $1',
            [leagueOf(world, 'westside')]
          )
          saved = (found.cross_schedule as { groups: CrossGroup[] }).groups[0]
            .interleagueGames
          if (Object.values(saved).every(games => games === 4)) return
          await delay(500)
        }
        expect(Object.values(saved)).deep.equals([4, 4, 4])
      }
    },
    m
  )
}

/**
 * Where the white word of a box starts and ends across the screen, in points,
 * in each frame of a film, and how far the headings of the columns under it,
 * dark on white, have moved left since the frame before.
 */
async function wordEdges(
  file: string,
  wide: number,
  box: Box,
  heading: Box
): Promise<
  Array<{ ms: number; left: number; right: number; scrolled: number }>
> {
  const size = videoSize(file)
  const scale = size.width / wide
  const point = size.width / 393
  const from = Math.max(0, Math.round(box.x * scale + 2 * point))
  const to = Math.round((box.x + box.width) * scale)
  const top = Math.round(box.y * scale)
  const foot = Math.round((box.y + box.height) * scale)
  const times = frameTimes(file).map(seconds => seconds * 1000)
  const seen: Array<{
    ms: number
    left: number
    right: number
    scrolled: number
  }> = []
  // How much is drawn in each of the headings' pixel columns.
  const reach = Math.round(size.width * 0.95) - from
  const headTop = Math.round(heading.y * scale)
  const headFoot = Math.round(footOf(heading) * scale)
  let headings: number[] = []
  await eachGrayFrame(file, size, ({ data, width }, n) => {
    // Not there at all: as far off as it can be.
    let left = to
    let right = from
    for (let y = top; y < foot; y++)
      for (let x = from; x < to; x++)
        if (data[y * width + x] > 170) {
          left = Math.min(left, x)
          right = Math.max(right, x)
        }
    const drawn = Array.from({ length: reach }, (_, x) => {
      let dark = 0
      for (let y = headTop; y < headFoot; y++)
        dark += 255 - data[y * width + from + x]
      return dark
    })
    const scrolled = headings.length === 0 ? 0 : slidBy(headings, drawn)
    headings = drawn
    seen.push({
      ms: times[n],
      left: left / point,
      right: right / point,
      scrolled: scrolled / point
    })
  })
  return seen
}

/**
 * How far left a row of pixels has slid: where what stays of it fits best, or
 * not at all where nothing fits, so that no miss passes for a long way.
 */
function slidBy(before: number[], after: number[]): number {
  let best = { by: 0, miss: Infinity }
  for (let by = 0; by < before.length * 0.6; by++) {
    let miss = 0
    for (let x = by; x < before.length; x++)
      miss += Math.abs(before[x] - after[x - by])
    miss /= before.length - by
    if (miss < best.miss) best = { by, miss }
  }
  const drawn = before.reduce((sum, dark) => sum + dark, 0) / before.length
  return best.miss < drawn / 2 ? best.by : 0
}

/** The lines across a strip of a film's frame, top to bottom, in its pixels. */
function linesIn(
  { data, width }: { data: Uint8Array; width: number },
  strip: { from: number; to: number },
  top: number,
  foot: number,
  reach: number
): number[] {
  const shade: number[] = []
  for (let y = top; y < foot; y++) {
    let sum = 0
    for (let x = strip.from; x < strip.to; x++) sum += data[y * width + x]
    shade.push(sum / (strip.to - strip.from))
  }
  const lines: number[] = []
  for (let y = reach; y < shade.length - reach; y++) {
    // Darker than the cells on both sides of it.
    const drop = Math.min(shade[y - reach], shade[y + reach]) - shade[y]
    const near = shade.slice(y - reach, y + reach + 1)
    if (drop < 8 || shade[y] > Math.min(...near)) continue
    // One two pixels high is one line.
    if (lines.length === 0 || top + y - lines.at(-1)! > reach)
      lines.push(top + y)
  }
  return lines
}

/**
 * How far the lines between the rows of a league stand from those of the names
 * beside them, in points, in each frame of a film in which they are on their
 * way: `name` is the group's name's box and `beside` a division of that
 * league's in the group's first row, on a screen this `wide`.
 */
async function rowsApart(
  file: string,
  wide: number,
  name: Box,
  beside: Box
): Promise<Array<{ ms: number; line: number; gap: number }>> {
  const size = videoSize(file)
  const scale = size.width / wide
  // A point in the film's pixels: Android's boxes are in the phone's own.
  const point = size.width / 393
  const strip = (from: number, to: number): { from: number; to: number } => ({
    from: Math.round(from),
    to: Math.round(to)
  })
  // Beside the name's box, and short of a division's name.
  const names = strip(name.x * scale - 4 * point, name.x * scale - point)
  const rows = strip(beside.x * scale + 2 * point, beside.x * scale + 7 * point)
  const top = Math.round((beside.y + beside.height * 1.1) * scale)
  // Short of the table's last row, and so of the card's round corners.
  const foot = Math.round((beside.y + beside.height * 2.9) * scale)
  const past = Math.round(4 * point)
  const times = frameTimes(file).map(seconds => seconds * 1000)
  const seen: Array<{ ms: number; lines: number[]; named: number[] }> = []
  await eachGrayFrame(file, size, (frame, n) => {
    const reach = Math.max(2, Math.round(point))
    seen.push({
      ms: times[n],
      lines: linesIn(frame, rows, top, foot, reach),
      // A little past both ends: a name's line just outside them is still the
      // one beside a row's just inside.
      named: linesIn(frame, names, top - past, foot + past, reach)
    })
  })
  // The swipe before can still be settling as the film starts, a second and a
  // half before the press.
  const settled = seen.filter(({ ms }) => ms < 1000).at(-1) ?? seen[0]
  const still = [settled, seen.at(-1)!].flatMap(({ lines }) => lines)
  const moving = seen.filter(({ ms }) => ms >= 1000)
  return moving.flatMap(({ ms, lines, named }) =>
    lines
      .filter(line => still.every(at => Math.abs(at - line) > 2 * point))
      .map(line => ({
        ms,
        line: line / point,
        gap: Math.min(...named.map(at => Math.abs(at - line))) / point
      }))
  )
}

async function fieldRanks(ctx: HarnessContext): Promise<void> {
  const { m, world, open, photograph } = await phoneOf(ctx)
  await open(
    schedulerPath(
      world,
      `/ranks/games/${encodeURIComponent(leagueOf(world, 'westside'))}`
    )
  )
  await ctx.checkpoint(
    'table',
    {
      expect: [{ text: '.*Majors.*', timeout: 30_000 }, { text: '.*Field 1.*' }]
    },
    m
  )
  await photograph('field-ranks')
}

async function practiceSteps(ctx: HarnessContext): Promise<void> {
  const { m, world, open, photograph } = await phoneOf(ctx)
  await open(
    schedulerPath(
      world,
      `/divisions/${encodeURIComponent(divisionOf(world, 'westside', 'Majors'))}/practices`
    )
  )
  await ctx.checkpoint(
    'steps',
    { expect: [{ text: '.*Step 1:.*', timeout: 30_000 }] },
    m
  )
  // The last step is the table of teams by weekdays.
  await m.scrollUntilVisible({
    element: { text: '.*Westside Foxes.*' },
    timeout: 60_000,
    maxScrolls: 20,
    centerElement: true
  })
  await photograph('practice-steps')
}

/**
 * The build's window over the scheduler, then the preview it opens, whose
 * chosen tabs can be read.
 */
async function buildWindow(ctx: HarnessContext): Promise<void> {
  const { m, world, platform, open, photograph } = await phoneOf(ctx)
  await keepPractices(ctx, westside(world))
  await open(schedulerPath(world))
  await m.scrollUntilVisible({
    element: { text: 'Build Schedule' },
    timeout: 60_000,
    maxScrolls: 30
  })
  await m.tapOn({ text: 'Build Schedule' })
  await m.assertVisible({ text: BUILDING, timeout: 15_000 })
  await photograph('build-window')
  await ctx.checkpoint(
    'built',
    { expect: [{ text: 'Schedule preview', timeout: 180_000 }] },
    m
  )
  await previewPillsShow(m, ['Majors', 'Minors'], strip =>
    ctx.artifact(`phone-${platform}-preview-${strip}.png`)
  )
}

/** A game's ✕ on a phone's screen. */
interface Cross {
  name: string
  box: Box
}

/**
 * A game's ✕ in the calendar of a built preview, pressed for real: each press
 * asks whether to reject the game, the second as the first, and the answer
 * takes it out. An iPhone once took a press back as the ✕ went faint. The
 * rejection is read from what stays, the page and the server's preview: the
 * toast is gone before an iPhone's tree of the whole calendar has been read.
 */
async function rejectsGame(ctx: HarnessContext): Promise<void> {
  const { m, world, open, photograph } = await phoneOf(ctx)
  await keepPractices(ctx, westside(world))
  await open(schedulerPath(world))
  await m.scrollUntilVisible({
    element: { text: 'Build Schedule' },
    timeout: 60_000,
    maxScrolls: 30
  })
  await m.tapOn({ text: 'Build Schedule' })
  await m.assertVisible({ text: 'Fairness', timeout: 180_000 })
  await m.waitForAnimationToEnd()
  const { width: wide, height: tall } = await screenOf(m)
  /** Each game's ✕ on the page, named for its teams and its time. */
  const crosses = async (): Promise<Cross[]> =>
    flatten(await m.hierarchy()).flatMap(node => {
      const name = node.accessibilityText ?? node.text ?? ''
      const box = boxOf(node)
      return box != null && name.startsWith('Reject ') && name.includes(' at ')
        ? [{ name, box }]
        : []
    })
  /** One wholly in sight, clear of the pinned rows and of the bar. */
  const inSight = async (): Promise<Cross | undefined> =>
    (await crosses()).find(
      ({ box }) =>
        box.width >= 24 &&
        box.height >= 24 &&
        box.x > 0 &&
        box.x + box.width < wide &&
        box.y > tall * 0.4 &&
        footOf(box) < tall * 0.75
    )
  let found: Cross | undefined
  for (let screen = 0; screen < 6 && found == null; screen++) {
    // By the page's edge, which no week's own scroller takes.
    await m.swipe({ start: '3%,72%', end: '3%,42%', duration: 500 })
    await m.waitForAnimationToEnd()
    found = await inSight()
    // The week's later days are past the edge: there, or back again.
    const [start, end] =
      screen % 2 === 0 ? ['85%,58%', '30%,58%'] : ['30%,58%', '85%,58%']
    for (let days = 0; days < 4 && found == null; days++) {
      await m.swipe({ start, end, duration: 500 })
      await m.waitForAnimationToEnd()
      found = await inSight()
    }
  }
  if (found == null) throw new Error('No game’s ✕ was brought in sight')
  const { name, box } = found
  const point = `${Math.round(box.x + box.width / 2)},${Math.round(box.y + box.height / 2)}`
  const asked = { text: 'Reject this game\\?', timeout: 10_000 }
  await m.tapOnPoint({ point })
  await m.assertVisible(asked)
  await photograph('reject-question')
  await m.tapOn({ text: 'Keep this game' })
  await m.assertNotVisible(asked)
  await m.waitForAnimationToEnd()
  await m.tapOnPoint({ point })
  await m.assertVisible(asked)
  await m.waitForAnimationToEnd()
  await m.tapOn({ text: 'Reject' })
  // The question first: an iPhone has nothing of the page while it stands.
  await m.assertNotVisible(asked)
  await ctx.checkpoint(
    'rejected',
    {
      expect: [{ text: literal(name), absent: true, timeout: 20_000 }],
      readBack: async () => {
        // That one alone: the page is there, with the other games' own.
        const left = (await crosses()).map(cross => cross.name)
        expect(left, 'the other games’ ✕').not.deep.equals([])
        expect(left).not.includes(name)
        const read = await apiAs(ctx, world.accounts.admin)
        const league = encodeURIComponent(leagueOf(world, 'westside'))
        const latest = (await read(
          `/leagues/${league}/schedule-previews/latest`
        )) as LatestPreview
        const { edits, options, teams } = (await read(
          `/schedule-previews/${encodeURIComponent(latest.id)}`
        )) as SchedulePreview
        const teamOf = (id: string): string | undefined =>
          teams.find(team => team.id === id)?.name
        const rejected = options[edits.option].games
          .filter(({ key }) => edits.rejectedGameKeys.includes(key))
          .map(
            ({ awayTeamId, homeTeamId }) =>
              `Reject ${teamOf(awayTeamId)} at ${teamOf(homeTeamId)}`
          )
        expect(edits.rejectedGameKeys, 'the games rejected').length(1)
        expect(rejected, 'the game rejected').deep.equals([
          name.slice(0, name.indexOf(','))
        ])
      }
    },
    m
  )
}

/** A build long enough on a phone to read its log, a line every few seconds. */
const LONG_BUILD = 'packed-league'

/**
 * The build's log, scrolled up while a step runs, stays there until the next
 * line comes, and then scrolls smoothly back to its foot.
 */
async function buildLogScrolledUp(ctx: HarnessContext): Promise<void> {
  const { m, world, platform, open } = await phoneOf(ctx, LONG_BUILD)
  await open(`groups/league/${encodeURIComponent(world.ids.league)}/scheduler`)
  // The grid is a phone's screen down the page; its last row brings them all.
  for (const text of ['Auto-schedule S6', 'Build Schedule'])
    await m.scrollUntilVisible({
      element: { text },
      timeout: 60_000,
      maxScrolls: 30
    })
  await m.tapOn({ text: 'Build Schedule' })
  await m.assertVisible({ text: '.*Finding a schedule.*', timeout: 60_000 })
  // The box smoothly at its foot after the first steps' lines.
  await delay(1000)
  const box = await boxNamed(m, 'schedule-build-log')
  const { width: wide, height: tall } = await screenOf(m)
  const across = `${Math.round((100 * (box.x + box.width / 2)) / wide)}%`
  const down = (part: number): string =>
    `${across},${Math.round((100 * (box.y + box.height * part)) / tall)}%`
  const { file } = await recordScreen(
    m,
    ctx.runDir,
    `phone-${platform}-build-log`,
    async () => {
      await delay(500)
      // Slowly, so that it stops where the finger does: three lines up.
      await m.swipe({ start: down(0.1), end: down(1), duration: 800 })
      await m.assertVisible({
        text: '.*Found a schedule with.*',
        timeout: 120_000
      })
      await delay(1500)
    }
  )
  await m.tapOn({ text: 'Cancel' })
  const seen = await logIn(file, wide, box)
  const line = box.height / 4
  const { up, stood, left, moved, between } = wayBack(seen, line)
  proveLog(
    ctx,
    `phone-${platform}-build-log.log`,
    `a line is ${line.toFixed(1)}, scrolled up by ${up.toFixed(1)}, stood ${Math.round(stood)} ms, ${between} frames in between\n` +
      seen
        .slice(left, left + 40)
        .map(({ ms, top }) => `${Math.round(ms)} ms: ${top.toFixed(1)}`)
        .join('\n') +
      '\n'
  )
  expect(up, 'the log scrolled up').greaterThan(line)
  expect(stood, 'how long it stays there, in ms').greaterThan(1000)
  expect(seen.at(-1)!.top, 'the log back at its foot').lessThan(line / 2)
  // A jump shows neither, and a fade where it stands no line on its way. An
  // Android phone's film can have as few as 15 frames a second.
  expect(moved, 'its first line seen on the way back').equals(true)
  expect(between, 'the frames on the way back').greaterThan(1)
}

/** The log in one frame: where its first line in sight starts, and its words. */
interface LogFrame {
  ms: number
  /** How far below the box's top the first line starts. */
  top: number
  /** How dark the words are in each row of the box's pixels. */
  words: number[]
}

/**
 * How the log, scrolled up, came back: how far `up` it was and how long it
 * `stood` there, up to the frame it `left`; whether its first line is seen to
 * have `moved` before it is at the foot; and the frames in `between` that show
 * neither the log as it stood nor as it ends.
 */
function wayBack(
  seen: LogFrame[],
  line: number
): {
  up: number
  stood: number
  left: number
  moved: boolean
  between: number
} {
  const up = Math.max(...seen.map(({ top }) => top))
  const isUp = ({ top }: LogFrame): boolean => top > up - line / 10
  const left = seen.findLastIndex(isUp)
  const apart = (a: LogFrame, b: LogFrame): number =>
    a.words.reduce((sum, dark, y) => sum + Math.abs(dark - b.words[y]), 0)
  const stand = seen[left]
  const end = seen.at(-1)!
  const other = apart(stand, end) / 4
  const back = seen.slice(left + 1)
  return {
    up,
    stood: stand.ms - seen.find(isUp)!.ms,
    left,
    moved: back.some(({ top }) => top > line / 2),
    between: back.filter(
      frame => apart(frame, stand) > other && apart(frame, end) > other
    ).length
  }
}

/** The log's `box` in each frame of a film of a screen this `wide`. */
async function logIn(
  file: string,
  wide: number,
  box: Box
): Promise<LogFrame[]> {
  const size = videoSize(file)
  const scale = size.width / wide
  const x = (part: number): number =>
    Math.round((box.x + box.width * part) * scale)
  const head = Math.round(box.y * scale)
  const end = Math.round((box.y + box.height) * scale)
  const times = frameTimes(file).map(seconds => seconds * 1000)
  const seen: LogFrame[] = []
  await eachGrayFrame(file, size, ({ data, width }, n) => {
    const row = (y: number, from: number, to: number): Uint8Array =>
      data.subarray(y * width + x(from), y * width + x(to))
    // Where every line has its time or its words.
    const inked = (y: number): boolean => {
      const dots = row(y, 0, 0.3)
      return Math.max(...dots) - Math.min(...dots) > 60
    }
    let first = head
    while (first < end && !inked(first)) first++
    const words: number[] = []
    // Past the times, whose seconds go on, and short of the scroll bar.
    for (let y = head; y < end; y++)
      words.push(row(y, 0.2, 0.6).reduce((sum, dot) => sum + 255 - dot, 0))
    seen.push({ ms: times[n], top: (first - head) / scale, words })
  })
  return seen
}

/**
 * The whole screen's size. Android's tree has no box at its root, and cuts
 * the others to the screen; an iPhone's goes on past it.
 */
async function screenOf(m: any): Promise<{ width: number; height: number }> {
  const nodes = flatten(await m.hierarchy())
  const root = boxOf(nodes[0])
  if (root != null) return root
  const boxes = nodes
    .map(node => boxOf(node))
    .filter((box): box is Box => box != null)
  return {
    width: Math.max(...boxes.map(({ x, width }) => x + width)),
    height: Math.max(...boxes.map(footOf))
  }
}

/** The box of the one element on the screen with this id or these words. */
async function boxNamed(m: any, name: string): Promise<Box> {
  const found = flatten(await m.hierarchy()).find(
    node =>
      node.id === name || node.text === name || node.accessibilityText === name
  )
  const box = boxOf(found)
  if (box == null) throw new Error(`${name} is not on the screen`)
  return box
}

const FIELD_BOX = 'Field Manager search field'
const footOf = ({ y, height }: Box): number => y + height

/**
 * Field Manager's search on a phone: it floats at the foot of the screen,
 * rides the keyboard up and down again, and the last venue scrolls clear of
 * it.
 */
async function fieldManager(ctx: HarnessContext): Promise<void> {
  const { m, world, platform, open, photograph } = await phoneOf(ctx)
  await open(schedulerPath(world, '/fields'))
  await m.assertVisible({ text: 'Field Manager', timeout: 30_000 })
  const own = `Open Westside Park ${world.nonce}`
  await m.assertVisible({ text: literal(own), timeout: 30_000 })
  await photograph('field-manager')
  const rest = await boxNamed(m, FIELD_BOX)
  const screen = await screenOf(m)
  expect(rest.y, 'the field at rest, in the lower half').greaterThan(
    screen.height / 2
  )
  const moved = await measure(
    ctx,
    m,
    'field-manager',
    async () => {
      await m.tapOn({ id: 'search-field-input' })
      await delay(1500)
      await m.hideKeyboard()
    },
    async device => await boxNamed(device, FIELD_BOX)
  )
  if (moved != null) expect(moved).deep.equals({ up: true, down: true })
  await m.tapOn({ id: 'search-field-input' })
  await m.inputText({ text: `Park ${world.nonce}` })
  // The first venue found that was not listed before: a tall keyboard covers
  // the next.
  await m.assertVisible({
    text: literal(`Open Eastside Park ${world.nonce}`),
    timeout: 30_000
  })
  await m.waitForAnimationToEnd()
  const raised = await boxNamed(m, FIELD_BOX)
  expect(raised.y, 'the field over the keyboard').lessThan(rest.y - 50)
  await m.takeScreenshot(
    ctx.artifact(`phone-${platform}-field-manager-typed.png`)
  )
  // A drag of the list, over the raised field, puts the keyboard away.
  for (let drags = 0; drags < 4; drags++)
    await m.swipe({ start: '50%,45%', end: '50%,15%', duration: 400 })
  await m.waitForAnimationToEnd()
  const field = await boxNamed(m, FIELD_BOX)
  expect(field.y, 'the field at rest again').closeTo(rest.y, 2)
  const last = Math.max(
    ...flatten(await m.hierarchy())
      .filter(node =>
        /^Open .+/.test(node.accessibilityText ?? node.text ?? '')
      )
      .map(node => boxOf(node))
      .filter((box): box is Box => box != null && box.height > 0)
      .map(footOf)
  )
  expect(last, 'the last venue, over the field').lessThan(field.y)
  await photograph('field-manager-end')
}

/** The least the screen stands between two turns, in ms: more than a stall. */
const APART_MS = 700

/** What a film shows of a pill as its page turns. */
interface Turn {
  /**
   * How long the page is seen sliding sideways, in ms: from the first frame
   * that differs to the one with the pill back within 10 points of its side.
   */
  slideMs: number
  /** The longest the screen stands while the pill is on its way, in ms. */
  heldMs: number
  /** Each new place of the pill, in points, and its time in the film. */
  places: Array<{ x: number; y: number; ms: number }>
}

/**
 * Follows the widest pill of a film, by the line of its own shade most of its
 * width long, through each turn of its page: a change after the screen stood
 * still. `pill` is its box in the film's first frame, on a screen this `wide`.
 * The places are in points of a phone 393 wide: Android's boxes are in its own
 * pixels.
 */
async function turnsIn(file: string, wide: number, pill: Box): Promise<Turn[]> {
  const size = videoSize(file)
  const scale = size.width / 393
  const points = (length: number): number => (length * 393) / wide
  const rest = {
    x: points(pill.x),
    y: points(pill.y),
    width: points(pill.width),
    height: points(pill.height)
  }
  const least = rest.width * 0.55 * scale
  // Short of the pills over it.
  const from = Math.round((rest.y - 100) * scale)
  const to = Math.round((rest.y + 60) * scale)
  const times = frameTimes(file).map(seconds => seconds * 1000)
  let shade: number | undefined
  let last: Uint8Array | undefined
  const turns: Array<{
    began: number
    /** It was seen further off its side than where a slide ends. */
    left: boolean
    ended: number
    drawn: number[]
    places: Turn['places']
  }> = []
  let moved = -Infinity
  let place: Turn['places'][number] | undefined
  await eachGrayFrame(file, size, ({ data, width }, n) => {
    const ms = times[n]
    // A little in from its round end, before its words.
    shade ??=
      data[
        Math.round((rest.y + rest.height * 0.5) * scale) * width +
          Math.round((rest.x + 8) * scale)
      ]
    let changed = 0
    if (last != null)
      for (let i = from * width; i < data.length; i += 7)
        if (Math.abs(data[i] - last[i]) > 12) changed++
    if (changed > 400) {
      if (ms - moved > APART_MS)
        turns.push({
          began: ms,
          left: false,
          ended: NaN,
          drawn: [],
          places: place == null ? [] : [{ ...place, ms }]
        })
      moved = ms
    }
    const turn = turns.at(-1)
    if (changed > 40) turn?.drawn.push(ms)
    for (let y = from; y < to; y++) {
      let run = 0
      let x = 0
      for (; x < width && run < least; x++)
        run = Math.abs(data[y * width + x] - shade) <= 14 ? run + 1 : 0
      if (run < least) continue
      // Cut short by the screen's edge, its first line this long can be some
      // way down its round end: its top is over the middle of that line.
      const middle = x - Math.round(run / 2)
      let top = y
      while (
        top > from &&
        Math.abs(data[(top - 1) * width + middle] - shade) <= 14
      )
        top--
      // The line starts within the pill's round end.
      const next = { x: (x - run) / scale, y: top / scale, ms }
      if (turn != null && (place?.x !== next.x || place.y !== next.y))
        turn.places.push(next)
      place = next
      const aside = Math.abs(next.x - rest.x - rest.height / 2)
      const near = aside < 10 + rest.height / 2
      if (turn != null && !near) turn.left = true
      // The page that goes takes its first small steps by its side.
      if (turn != null && near && turn.left && Number.isNaN(turn.ended))
        turn.ended = ms
      break
    }
    last = data.slice()
  })
  return turns.map(({ began, ended, drawn, places }) => {
    const end = places.at(-1)
    const rests =
      places.find(({ y }, i) => i > 0 && Math.abs(y - end!.y) <= 2)?.ms ?? ended
    const held = drawn
      .slice(1)
      .map((ms, i) => (drawn[i] < rests ? ms - drawn[i] : 0))
    return {
      slideMs: ended - began,
      heldMs: Math.max(0, ...held),
      places
    }
  })
}

/** The preview's tabs in the order they are turned to, from All Events. */
const TURNS = ['Games', 'Practices', 'Fairness', 'All Events']

/**
 * A preview's turns, All Events to each other tab and back, and its end as
 * Publish goes, each filmed from the phone's own screen.
 */
async function previewTurns(ctx: HarnessContext): Promise<void> {
  const { m, world, platform, open } = await phoneOf(ctx)
  await keepPractices(ctx, westside(world))
  await open(schedulerPath(world))
  await m.scrollUntilVisible({
    element: { text: 'Build Schedule' },
    timeout: 60_000,
    maxScrolls: 30
  })
  await m.tapOn({ text: 'Build Schedule' })
  await m.assertVisible({ text: 'Fairness', timeout: 180_000 })
  await m.waitForAnimationToEnd()
  const { y: stripY } = await boxNamed(m, 'Fairness')
  const drawn = flatten(await m.hierarchy())
  // The bottom bar may have a tab of the same name.
  const strip = TURNS.map(name => {
    const box = drawn
      .filter(node => (node.accessibilityText ?? node.text) === name)
      .map(node => boxOf(node))
      .find(found => found != null && Math.abs(found.y - stripY) < 4)
    if (box == null) throw new Error(`The preview has no ${name} tab`)
    return { name, box }
  })
  const pointOf = ({ x, y, width, height }: Box): { point: string } => ({
    point: `${Math.round(x + width / 2)},${Math.round(y + height / 2)}`
  })
  const at: Record<string, number> = {}
  const film = async (
    name: string,
    act: () => Promise<void>
  ): Promise<string> => {
    const { file, startedAtMs } = await recordScreen(
      m,
      ctx.runDir,
      `phone-${platform}-${name}`,
      act
    )
    at[`${name} started`] = startedAtMs
    writeFileSync(
      ctx.artifact(`phone-${platform}-preview-taps.json`),
      JSON.stringify(at, null, 2)
    )
    return file
  }
  const options = await boxNamed(m, 'Option 1 · Recommended')
  const { width: wide } = await screenOf(m)
  const turning = await film('preview-turns', async () => {
    await delay(1500)
    for (const { name, box } of strip) {
      at[name] = Date.now()
      await m.tapOnPoint(pointOf(box))
      await delay(2000)
    }
  })
  // Flung by its edge, past weeks a sideways scroller would catch: reading
  // the page's hundreds of boxes between scrolls takes longer than they do.
  let last: Box | undefined
  for (let batch = 0; batch < 12; batch++) {
    for (let flings = 0; flings < 5; flings++)
      await m.swipe({ start: '3%,72%', end: '3%,42%', duration: 150 })
    await m.waitForAnimationToEnd()
    const now = await boxNamed(m, 'Publish this option').catch(() => undefined)
    if (now != null && last != null && Math.abs(now.y - last.y) < 1) break
    last = now
  }
  await m.assertVisible({ text: 'Publish this option', timeout: 10_000 })
  await film('preview-end', async () => {
    await delay(1500)
    at.publish = Date.now()
    await m.tapOn({ text: 'Publish this option' })
    await delay(4000)
  })
  const turns = await turnsIn(turning, wide, options)
  proveLog(
    ctx,
    `phone-${platform}-preview-turns.log`,
    turns
      .map(
        ({ slideMs, heldMs, places }, i) =>
          `${TURNS[i]}: slid ${Math.round(slideMs)} ms, held ${Math.round(heldMs)} ms, x/y@ms: ${places
            .map(
              ({ x, y, ms }) =>
                `${x.toFixed(1)}/${y.toFixed(1)}@${Math.round(ms)}`
            )
            .join(' ')}`
      )
      .join('\n') + '\n'
  )
  expect(turns.length, 'the turns filmed').equal(TURNS.length)
  const [toGames, toPractices, away, back] = turns
  // Fairness has fewer pinned rows: the pill goes up, then down again.
  const places = back.places.map(({ y }) => y)
  const way = places.at(-1)! - places[0]
  expect(way, 'the way back down').greaterThan(40)
  const steps = places.slice(1).map((y, i) => y - places[i])
  expect(Math.min(...steps), 'a step back up').greaterThan(-1.5)
  if (platform === 'ios') {
    // Filmed at 60 frames a second, one of which it can miss: no step is
    // longer than two frames'.
    expect(Math.max(...steps), 'the longest step').lessThan(
      easeReach(way, 2 / 60)
    )
    // With every week drawn at once the page is there in its first frame.
    for (const [i, { slideMs }] of turns.entries())
      expect(
        slideMs,
        `the slide to ${TURNS[i]} that is seen, in ms`
      ).greaterThan(50)
    // Drawing the weeks holds it no more than the turn to Fairness is held.
    for (const [name, { heldMs }] of [
      ['Games', toGames],
      ['Practices', toPractices],
      ['All Events', back]
    ] as const)
      expect(heldMs, `the longest stand on the way to ${name}, in ms`).lessThan(
        away.heldMs + 50
      )
  }
}

export default defineHarness({
  id: 'schedule/auto-scheduler/phone-sanity',
  title: 'Each new screen of the Auto-Scheduler opens whole in the phone apps',
  kind: 'e2e',
  covers: [
    'src/app/screens/AutoSchedulerScreen.tsx',
    'src/app/screens/LeagueSearchScreen.tsx',
    'src/app/screens/FieldManagerScreen.tsx',
    'src/app/screens/SearchFieldDock.tsx',
    'src/app/screens/GroupDivisionsScreen.tsx',
    'src/app/screens/InterleagueGamesTable.tsx',
    'src/app/screens/FieldRanksScreen.tsx',
    'src/app/screens/DivisionPracticesScreen.tsx',
    'src/app/components/ScheduleBuildModal.tsx',
    'src/app/screens/SchedulePreviewScreen.tsx',
    'src/app/components/EasedHolds.tsx',
    'src/app/components/InPlaceFade.tsx',
    'src/app/components/Reveal.tsx',
    'src/app/components/usePinnedHead.native.ts',
    'src/app/components/CardSwap.tsx'
  ],
  stack: 'isolated',
  fixtures: [WORLD, LONG_BUILD],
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
  minutes: 8,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'auto-scheduler-steps': autoSchedulerSteps,
    'league-search': leagueSearch,
    'group-divisions': groupDivisions,
    'interleague-games': interleagueGames,
    'field-ranks': fieldRanks,
    'practice-steps': practiceSteps,
    'build-window': buildWindow,
    'reject-game': rejectsGame,
    'build-log-scrolled-up': buildLogScrolledUp,
    'field-manager': fieldManager,
    'preview-turns': previewTurns
  }
})
