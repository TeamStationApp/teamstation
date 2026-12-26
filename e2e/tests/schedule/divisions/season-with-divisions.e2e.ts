/* eslint-disable @typescript-eslint/prefer-nullish-coalescing -- Serialized page callbacks cannot capture Sucrase's generated helper functions. */
import { expect } from 'chai'

import { presetOf } from '../../../../src/common/seasonTimeFrames'
import { eventually } from '../../../core/readback'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { scriptLiteral } from '../../../rigs/pageScript'
import {
  apiAs,
  type Division,
  divisionOf,
  fill,
  holding,
  pathMatches,
  pathOf,
  rows,
  scrollTo,
  signedIn,
  tap,
  visit,
  WORLD
} from './divisionWeb'

/**
 * A league's seasons group its divisions (`two-divisions`, E2), on the
 * `division-refinements` world, in a browser at 1280×800, as its `admin`:
 *
 * - Its admin makes two seasons through the API (`POST /seasons`), each
 *   named and dated as Demo Regular or Demo Playoffs, and moves that
 *   division into it (`PUT /groups/division/:id`), as counts-in does: a
 *   league division is made in no season. Demo League A opens on its Seasons
 *   tab, which lists those two seasons with Create Season and no Add.
 * - Create Season asks a name and dates and makes Spring 2027. Its Season
 *   screen's Add Division menu creates divisions C and B with only a name
 *   step (no dates, no photo: they take the season's and the league's); they list
 *   by name, B then C, until Sort, a drag and Done put C first.
 * - Demo Hawks join C, and Summer 2027 copies Spring 2027's divisions.
 *   Spring 2027's Season screen, the umpire priority screen, the League
 *   page's Divisions tab (with the league's Auto-Scheduler row) and Teams
 *   tab, Home and C's hero card all show one order and each division's season, and the season routes read the same.
 * - A season date edit reaches C's dates, "From the season", until C
 *   overrides them; then a second edit reaches B and leaves C its own.
 * - A season with divisions cannot be deleted; an empty one can. The
 *   `visitors`' league-less Demo Standalone has no season line or row.
 *
 * The screens the plan's after frames name are saved at their steps.
 */

const SIZE = { width: 1280, height: 800 }

const DAY_MS = 86_400_000

/**
 * The seasons E2 makes, by days after the world's seeding day: each ends
 * after the world's divisions (2027-05-31), so every one stays current.
 */
const SPRING = { name: 'Spring 2027', starts: 120, ends: 210 }
const SUMMER = { name: 'Summer 2027', starts: 240, ends: 330 }
const EMPTY = { name: 'Fall 2027', starts: 360, ends: 450 }
/** Spring 2027's first and second end-date edits, and C's own dates. */
const FIRST_EDIT = 200
const SECOND_EDIT = 205
const OVERRIDE = { starts: 130, ends: 190 }

/** The Season screen's add pill, by its label and accessible name. */
const SEASON_MENU = ['Add Division']

const AUTO_SCHEDULER = 'Auto-Scheduler, Fields, division settings and schedules'

/** `path` and nothing else, as a pattern for `pathMatches`. */
function exactly(path: string): RegExp {
  return new RegExp(`^${path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`)
}

/** The world's seeding day moved by `days`, as a calendar day. */
function dayOf(s: Division, days: number): string {
  return new Date(Date.parse(`${s.ids.referenceDay}T00:00:00Z`) + days * DAY_MS)
    .toISOString()
    .slice(0, 10)
}

/** What a button or tab is matched on: its label or its text, any case. */
interface Named {
  exact?: string[]
  startsWith?: string[]
  endsWith?: string[]
}

/**
 * The page function that finds the last shown button or tab, outside the
 * navigation sidebar, named as `named` says: a menu or a sheet is drawn after
 * the screen it covers. Plain ES5, as maestro-d runs it as given.
 */
const FIND_NAMED = `function (named) {
  var lower = function (list) {
    return (list || []).map(function (s) { return s.toLowerCase() })
  }
  var exact = lower(named.exact)
  var starts = lower(named.startsWith)
  var ends = lower(named.endsWith)
  var fits = function (name) {
    return exact.indexOf(name) >= 0 ||
      starts.some(function (s) { return name.indexOf(s) === 0 }) ||
      ends.some(function (s) {
        return name.length >= s.length && name.slice(name.length - s.length) === s
      })
  }
  var nodes = document.querySelectorAll('[role="button"], [role="tab"]')
  var found = null
  for (var i = 0; i < nodes.length; i++) {
    var node = nodes[i]
    if (node.getClientRects().length === 0) continue
    if (node.closest('[data-testid="navigation-sidebar"]') !== null) continue
    // A screen beneath the one on show (Home's own season rows) takes no tap.
    if (window.getComputedStyle(node).pointerEvents === 'none') continue
    var label = (node.getAttribute('aria-label') || '').trim().toLowerCase()
    var text = String(node.innerText).trim().toLowerCase()
    if (fits(label) || fits(text)) found = node
  }
  return found
}`

/** Waits for the button `named` describes, and presses it through maestro-d. */
async function press(web: WebSession, named: Named): Promise<void> {
  const find = `(${FIND_NAMED})(${scriptLiteral(named)})`
  await web.page.waitForFunction(`${find} !== null`, { timeout: 15000 })
  await web.m.evalBrowserScript({
    script: `var node = ${find}
      if (node !== null) node.setAttribute('data-e2e-tap', 'named')`
  })
  try {
    await web.m.tapOn({ css: '[data-e2e-tap="named"]', timeout: 15000 })
  } finally {
    await web.m.evalBrowserScript({
      script: `for (const n of document.querySelectorAll('[data-e2e-tap]')) n.removeAttribute('data-e2e-tap')`
    })
  }
}

/** A shown button or tab on the screen on top. */
interface Shown {
  label: string
  text: string
  disabled: boolean
}

/** The shown buttons and tabs on the screen on top, outside the sidebar, in page order. */
async function shownButtons(web: WebSession): Promise<Shown[]> {
  return await web.page.evaluate(() => {
    const top = document.querySelector('[data-scene-role="top"]')
    const root = top === null ? document.body : top
    return Array.from(root.querySelectorAll('[role="button"], [role="tab"]'))
      .filter(
        node =>
          node.getClientRects().length > 0 &&
          node.closest('[data-testid="navigation-sidebar"]') === null
      )
      .map(node => {
        const label = node.getAttribute('aria-label')
        return {
          label: label === null ? '' : label,
          text: String((node as HTMLElement).innerText).trim(),
          disabled: node.getAttribute('aria-disabled') === 'true'
        }
      })
  })
}

/** Whether a shown button is named `name`, by its label or its text, any case. */
function named(button: Shown, name: string): boolean {
  const wanted = name.toLowerCase()
  return (
    button.label.toLowerCase() === wanted ||
    button.text.toLowerCase() === wanted
  )
}

/** Waits for a shown element labelled exactly `label`. */
async function labelShown(web: WebSession, label: string): Promise<void> {
  await web.page.waitForFunction(
    (wanted: string) =>
      Array.from(document.querySelectorAll('[aria-label]')).some(
        node =>
          node.getAttribute('aria-label') === wanted &&
          node.getClientRects().length > 0
      ),
    { timeout: 30000 },
    label
  )
}

/** Waits until the labels among `wanted` on the screen on top read `order`. */
async function ordered(
  web: WebSession,
  wanted: string[],
  order: string[]
): Promise<void> {
  await web.page.waitForFunction(
    (labels: string[], expected: string[]) => {
      const top = document.querySelector('[data-scene-role="top"]')
      const root = top === null ? document.body : top
      const shown = Array.from(root.querySelectorAll('[aria-label]'))
        .filter(node => node.getClientRects().length > 0)
        .map(node => String(node.getAttribute('aria-label')))
        .filter(label => labels.includes(label))
      return shown.join('\n') === expected.join('\n')
    },
    { timeout: 30000 },
    wanted,
    order
  )
}

/** Waits for `text` among what the screen on top shows. */
async function shows(
  web: WebSession,
  text: string,
  not = false
): Promise<void> {
  await web.page.waitForFunction(
    (wanted: string, negate: boolean) => {
      const top = document.querySelector('[data-scene-role="top"]')
      const root = top === null ? document.body : top
      return (root as HTMLElement).innerText.includes(wanted) !== negate
    },
    { timeout: 30000 },
    text,
    not
  )
}

/** Waits for an enabled shown button on the screen on top named `name`. */
async function enabled(web: WebSession, name: string): Promise<void> {
  await web.page.waitForFunction(
    (wanted: string) => {
      const top = document.querySelector('[data-scene-role="top"]')
      const root = top === null ? document.body : top
      return Array.from(root.querySelectorAll('[role="button"]')).some(
        node =>
          node.getClientRects().length > 0 &&
          node.getAttribute('aria-disabled') !== 'true' &&
          (String(node.getAttribute('aria-label')).toLowerCase() === wanted ||
            String((node as HTMLElement).innerText)
              .trim()
              .toLowerCase() === wanted)
      )
    },
    { timeout: 15000 },
    name.toLowerCase()
  )
}

/**
 * Whether the last shown element on top labelled `name`, or the last button
 * reading it, lies whole inside the window and every scroller around it:
 * whether a screenshot taken now holds it, for each of `names`.
 */
async function drawnWhole(
  web: WebSession,
  names: string[]
): Promise<boolean[]> {
  return await web.page.evaluate((wanted: string[]) => {
    const top = document.querySelector('[data-scene-role="top"]')
    const root = top === null ? document.body : top
    const shown = Array.from(
      root.querySelectorAll('[aria-label], [role="button"]')
    ).filter(node => node.getClientRects().length > 0)
    return wanted.map(name => {
      const last = shown
        .filter(
          node =>
            node.getAttribute('aria-label') === name ||
            (node.getAttribute('role') === 'button' &&
              String((node as HTMLElement).innerText).trim() === name)
        )
        .pop()
      if (last === undefined) return false
      let upper = 0
      let lower = window.innerHeight
      for (let up = last.parentElement; up !== null; up = up.parentElement) {
        const overflow = getComputedStyle(up).overflowY
        if (
          (overflow === 'auto' || overflow === 'scroll') &&
          up.scrollHeight > up.clientHeight
        ) {
          const frame = up.getBoundingClientRect()
          upper = Math.max(upper, frame.top)
          lower = Math.min(lower, frame.bottom)
        }
      }
      const box = last.getBoundingClientRect()
      return box.top >= upper && box.bottom <= lower
    })
  }, names)
}

/** The texts of the tabs on the screen on top, and which is selected. */
async function tabsOnTop(
  web: WebSession
): Promise<{ names: string[]; selected: string[] }> {
  return await web.page.evaluate(() => {
    const names: string[] = []
    const selected: string[] = []
    for (const node of Array.from(
      document.querySelectorAll('[data-scene-role="top"] [role="tab"]')
    )) {
      const name = String(node.textContent).trim()
      names.push(name)
      if (node.getAttribute('aria-selected') === 'true') selected.push(name)
    }
    return { names, selected }
  })
}

/**
 * Pages the open calendar (`DateRangePicker`) to `day`'s month, by its
 * Next and Previous month buttons.
 */
async function calendarTo(web: WebSession, day: string): Promise<void> {
  for (let step = 0; step < 36; step++) {
    const shown = await web.page.evaluate(() => {
      for (const node of Array.from(
        document.querySelectorAll('[role="button"][aria-label]')
      )) {
        const label = String(node.getAttribute('aria-label'))
        if (
          /^\d{4}-\d{2}-\d{2}$/.test(label) &&
          node.getClientRects().length > 0
        )
          return label
      }
      return null
    })
    expect(shown, 'an open calendar').not.equals(null)
    const month = day.slice(0, 7)
    if (shown!.slice(0, 7) === month) return
    await web.m.tapOn({
      text: shown!.slice(0, 7) < month ? 'Next month' : 'Previous month',
      role: 'button',
      timeout: 10000
    })
    await web.page.waitForFunction(
      (was: string) =>
        document.querySelector(`[role="button"][aria-label="${was}"]`) === null,
      { timeout: 10000 },
      shown!
    )
  }
  expect.fail(`the calendar never reached ${day}`)
}

/** Chooses `startsOn` to `endsOn` on the open calendar, and uses the range. */
async function pickRange(
  web: WebSession,
  startsOn: string,
  endsOn: string
): Promise<void> {
  for (const day of [startsOn, endsOn]) {
    await calendarTo(web, day)
    await web.m.tapOn({ text: day, role: 'button', timeout: 10000 })
  }
  await web.m.tapOn({ text: 'Use this range', role: 'button', timeout: 10000 })
}

/**
 * How the app names a date range (`seasonPeriodLabel`): a preset's name, or
 * the dates in the page's own locale.
 */
async function periodShown(
  web: WebSession,
  startsOn: string,
  endsOn: string
): Promise<string> {
  const preset = presetOf(startsOn, endsOn)
  if (preset != null) return `${preset.season} ${preset.year}`
  return await web.page.evaluate(
    (start: string, end: string) => {
      const format = (day: string): string =>
        new Date(day + 'T12:00:00Z').toLocaleDateString(undefined, {
          year: 'numeric',
          month: 'short',
          day: 'numeric',
          timeZone: 'UTC'
        })
      return start === end ? format(start) : `${format(start)} – ${format(end)}`
    },
    startsOn,
    endsOn
  )
}

/** The label of the first shown button on top whose label ends with `end`. */
async function labelEnding(web: WebSession, end: string): Promise<string> {
  await web.page.waitForFunction(
    (wanted: string) =>
      Array.from(
        document.querySelectorAll('[data-scene-role="top"] [role="button"]')
      ).some(node => String(node.getAttribute('aria-label')).endsWith(wanted)),
    { timeout: 30000 },
    end
  )
  const found = (await shownButtons(web)).find(button =>
    button.label.endsWith(end)
  )
  expect(found, `a row ending "${end}"`).not.equals(undefined)
  return found!.label
}

/**
 * Drags the division card named `moving` by its grip onto the top edge of
 * the one named `onto` (`RosterDrag` in Sort mode).
 */
async function dragAbove(
  web: WebSession,
  moving: string,
  onto: string
): Promise<void> {
  const points = await web.page.evaluate(
    (from: string, to: string) => {
      const top = document.querySelector('[data-scene-role="top"]')
      const root = top === null ? document.body : top
      const card = (name: string): Element | undefined =>
        Array.from(root.querySelectorAll('[data-roster-target]')).find(
          node =>
            node.querySelector(`[aria-label="Open ${name}"]`) !== null ||
            String((node as HTMLElement).innerText)
              .split('\n')
              .map(line => line.trim())
              .includes(name)
        )
      const lifted = card(from)
      const target = card(to)
      if (lifted === undefined || target === undefined) return null
      const grip = lifted.querySelector('[data-roster-grip]')
      if (grip === null) return null
      const g = grip.getBoundingClientRect()
      const t = target.getBoundingClientRect()
      return {
        from: [g.x + g.width / 2, g.y + g.height / 2],
        to: [t.x + t.width / 2, t.y + 3]
      }
    },
    moving,
    onto
  )
  expect(points, `grips for ${moving} and ${onto}`).not.equals(null)
  await web.m.dragAndDrop({
    from: { point: points!.from.map(Math.round).join(',') },
    to: { point: points!.to.map(Math.round).join(',') },
    holdDuration: 200,
    duration: 1000
  })
  await web.page.waitForFunction(
    () =>
      document.querySelector('[data-testid="Roster dragged card"]') === null,
    { timeout: 15000 }
  )
}

/** A season as `GET /seasons/:seasonId` answers it. */
interface Season {
  id: string
  name: string
  startsOn: string
  endsOn: string
  divisions: Array<{ id: string; name: string; teams: number }>
}

/** The league's seasons as the admin reads them, newest-ending first. */
async function leagueSeasons(
  s: Division
): Promise<{ seasons: Season[]; more: boolean }> {
  const reply = await apiAs(
    s.ctx,
    s.world,
    'admin',
    'GET',
    `/seasons?league=${s.ids.league}&limit=50`
  )
  expect(reply.status, JSON.stringify(reply.body)).equals(200)
  return reply.body
}

async function season(s: Division, id: string): Promise<Season> {
  const reply = await apiAs(s.ctx, s.world, 'admin', 'GET', `/seasons/${id}`)
  expect(reply.status, JSON.stringify(reply.body)).equals(200)
  return reply.body
}

/** A division as its detail answers it: its dates, override and season. */
async function divisionDates(
  s: Division,
  id: string
): Promise<{
  startsOn: string
  endsOn: string
  datesOverridden: boolean
  season: { id: string; name: string } | null
}> {
  const reply = await apiAs(s.ctx, s.world, 'admin', 'GET', `/divisions/${id}`)
  expect(reply.status, JSON.stringify(reply.body)).equals(200)
  const { startsOn, endsOn, datesOverridden, season } = reply.body.group
  return { startsOn, endsOn, datesOverridden, season }
}

/** The season named `name` in the league, once the server lists it. */
async function seasonNamed(s: Division, name: string): Promise<Season> {
  let found: Season | undefined
  await eventually(async () => {
    found = (await leagueSeasons(s)).seasons.find(row => row.name === name)
    expect(found, `${name} among the league's seasons`).not.equals(undefined)
  }, 15000)
  return found!
}

/** Creates a season through the API, as the admin. */
async function createSeason(
  s: Division,
  made: { name: string; starts: number; ends: number }
): Promise<Season> {
  const reply = await apiAs(s.ctx, s.world, 'admin', 'POST', '/seasons', {
    leagueId: s.ids.league,
    name: made.name,
    startsOn: dayOf(s, made.starts),
    endsOn: dayOf(s, made.ends),
    timezone: 'UTC',
    idempotencyKey: `${s.world.nonce}-${made.name.replace(/\W+/g, '-')}`
  })
  expect(reply.status, JSON.stringify(reply.body)).equals(201)
  return reply.body
}

/**
 * Creates a division from the Season screen's Add Division menu: its name
 * is the only step. In a season it takes the season's dates, so no date
 * step; made in a league it shows the league's picture, so no photo step.
 * `frame` is that step, its name typed and Create Division ready.
 */
async function createDivision(
  ctx: HarnessContext,
  web: WebSession,
  seasonPath: string,
  name: string,
  frame?: string
): Promise<void> {
  await visit(ctx, web, seasonPath)
  await press(web, { exact: SEASON_MENU })
  await press(web, { exact: ['Create division'] })
  await pathMatches(web, /^\/create\/division$/)
  await fill(web, 'Division name', name)
  await enabled(web, 'Create Division')
  if (frame != null) {
    await web.m.waitForAnimationToEnd()
    await ctx.checkpoint(frame, {
      expect: [
        { text: 'Create Division' },
        { text: 'Use initials', absent: true },
        { text: 'Custom time frame', absent: true }
      ],
      readBack: async () => {
        // The name is the first step and the last: no date or photo step.
        const buttons = await shownButtons(web)
        expect(
          buttons.some(b => named(b, 'Create Division') && !b.disabled)
        ).equals(true)
        expect(buttons.some(b => named(b, 'Cancel'))).equals(true)
        expect(buttons.some(b => named(b, 'Continue'))).equals(false)
      }
    })
    await web.m.takeScreenshot(ctx.artifact(`${frame}-after.png`))
  }
  await press(web, { exact: ['Create Division'] })
  await pathMatches(web, /^\/create\//, true)
}

/** Edits a season's dates from its settings' dates row, by its calendar. */
async function editSeasonDates(
  ctx: HarnessContext,
  web: WebSession,
  seasonPath: string,
  startsOn: string,
  endsOn: string
): Promise<void> {
  await visit(ctx, web, `${seasonPath}/settings`)
  // Its dates are a row of its settings, whose calendar saves them.
  await press(web, { startsWith: ['time frame: '] })
  await pickRange(web, startsOn, endsOn)
  await pathMatches(web, exactly(`${seasonPath}/settings`))
}

async function twoDivisions(ctx: HarnessContext): Promise<void> {
  const s = await divisionOf(ctx)
  const { names, ids } = s
  const playoffs = `Demo Playoffs ${s.world.nonce}`
  const standalone = `Demo Standalone ${s.world.nonce}`
  const leaguePath = `/groups/league/${ids.league}`
  // The world's two seasons: each named and dated as its division, which
  // the admin moves into it.
  for (const [division, seasonName] of [
    [ids.division, names.regular],
    [ids.playoffs, playoffs]
  ]) {
    const [dates] = await rows(
      ctx,
      `select to_char(starts_on, 'YYYY-MM-DD') as "startsOn",
              to_char(ends_on, 'YYYY-MM-DD') as "endsOn", timezone
         from divisions where id = $1`,
      [division]
    )
    const made = await apiAs(ctx, s.world, 'admin', 'POST', '/seasons', {
      leagueId: ids.league,
      name: seasonName,
      startsOn: dates.startsOn,
      endsOn: dates.endsOn,
      timezone: dates.timezone,
      idempotencyKey: `${s.world.nonce}-world-${division}`
    })
    expect(made.status, JSON.stringify(made.body)).equals(201)
    const joined = await apiAs(
      ctx,
      s.world,
      'admin',
      'PUT',
      `/groups/division/${division}`,
      { seasonId: made.body.id }
    )
    expect(joined.status, `${seasonName} joins its season`).equals(200)
  }
  const web = await signedIn(ctx, 'admin', SIZE)
  // Home is up, so what follows looks at a drawn screen.
  await labelShown(web, names.leagueA)
  await ctx.checkpoint('home-signed-in', {})

  // 1. Demo League A, from Home, opens on its Seasons tab.
  await scrollTo(web, names.leagueA)
  await tap(web, names.leagueA)
  await pathMatches(web, exactly(leaguePath))
  await shows(web, playoffs)
  await shows(web, names.regular)
  // Home's list beside the League page names the same seasons, so wait for
  // the League page itself: its tab bar comes once the league has loaded.
  await web.page.waitForFunction(
    () =>
      document.querySelectorAll('[data-scene-role="top"] [role="tab"]').length >
      0,
    { timeout: 30000 }
  )
  const leagueTabs = await tabsOnTop(web)
  expect(leagueTabs.names).deep.equals([
    'Seasons',
    'Divisions',
    'Teams',
    'Chats',
    'People'
  ])
  expect(leagueTabs.selected).deep.equals(['Seasons'])
  const seasonsTab = await shownButtons(web)
  expect(seasonsTab.some(b => named(b, 'Create Season'))).equals(true)
  expect(
    seasonsTab.filter(b => named(b, 'Add') || named(b, 'Add season')),
    'no Add on the Seasons tab'
  ).deep.equals([])
  await web.m.waitForAnimationToEnd()
  await ctx.checkpoint('league-page', {
    expect: [
      { text: 'Seasons' },
      { text: holding(names.regular) },
      { text: holding(playoffs) }
    ],
    readBack: async () => {
      const page = await leagueSeasons(s)
      expect(page.seasons.map(row => row.name)).deep.equals([
        playoffs,
        names.regular
      ])
      expect(page.more).equals(false)
    }
  })
  await web.m.takeScreenshot(ctx.artifact('league-page-after.png'))

  // 2. Create Season asks a name, then dates: Spring 2027.
  await press(web, { exact: ['Create Season'] })
  await pathMatches(web, /^\/create\/season$/)
  await web.page.waitForSelector('input[aria-label]', { timeout: 15000 })
  const nameField = await web.page.evaluate(() => {
    const top = document.querySelector('[data-scene-role="top"]')
    const root = top === null ? document.body : top
    const input = root.querySelector('input[aria-label]')
    return input === null ? null : input.getAttribute('aria-label')
  })
  expect(nameField, "the season's name field").not.equals(null)
  await fill(web, nameField!, SPRING.name)
  await enabled(web, 'Continue')
  await web.m.waitForAnimationToEnd()
  await ctx.checkpoint('create-group', {
    expect: [{ text: 'Create Season' }, { text: 'Continue' }],
    readBack: async () => {
      // The name is the first step, not the last, and holds Spring 2027.
      const buttons = await shownButtons(web)
      expect(buttons.some(b => named(b, 'Cancel'))).equals(true)
      expect(buttons.some(b => named(b, 'Continue'))).equals(true)
      const typed = await web.page.evaluate(
        (label: string) =>
          Array.from(document.querySelectorAll('input'))
            .filter(input => input.getAttribute('aria-label') === label)
            .map(input => input.value),
        nameField!
      )
      expect(typed).includes(SPRING.name)
    }
  })
  await web.m.takeScreenshot(ctx.artifact('create-group-after.png'))
  await tap(web, 'Continue')
  // The dates step: the year's seasons, and a Dates row for any other range.
  await labelShown(web, 'Dates: Not set')
  await web.m.waitForAnimationToEnd()
  await ctx.checkpoint('create-group-dates', {
    expect: [{ text: 'Create Season' }, { text: 'Dates' }],
    readBack: async () => {
      // The dates are the last step, a row of their own, and ask no timezone.
      const buttons = await shownButtons(web)
      expect(buttons.some(b => named(b, 'Create Season'))).equals(true)
      expect(buttons.some(b => named(b, 'Dates: Not set'))).equals(true)
      expect(buttons.some(b => /time ?zone/i.test(b.label))).equals(false)
    }
  })
  await web.m.takeScreenshot(ctx.artifact('create-group-dates-after.png'))
  await web.m.tapOn({ css: '[aria-label="Dates: Not set"]', timeout: 10000 })
  await pickRange(web, dayOf(s, SPRING.starts), dayOf(s, SPRING.ends))
  await press(web, { exact: ['Create Season'] })
  await pathMatches(web, /^\/create\//, true)
  const spring = await seasonNamed(s, SPRING.name)
  const springPath = `/seasons/${spring.id}`

  // The Add Division menu's Create division: C, then B, name only.
  await createDivision(ctx, web, springPath, 'C', 'create-division-in-season')
  await createDivision(ctx, web, springPath, 'B')
  const springRows = ['Open B', 'Open C']
  await visit(ctx, web, springPath)
  // Neither holds a position yet: by name.
  await ordered(web, springRows, ['Open B', 'Open C'])

  // Sort, C dragged above B, Done: C then B, an order no name sort gives.
  await press(web, { exact: ['Sort'] })
  await web.page.waitForFunction(
    () => document.querySelectorAll('[data-roster-grip]').length === 2,
    { timeout: 15000 }
  )
  // The grips slide in as Sort starts: one still narrow is not under its press.
  await web.m.waitForAnimationToEnd()
  await dragAbove(web, 'C', 'B')
  await press(web, { exact: ['Done'] })
  await web.page.waitForFunction(
    () => document.querySelectorAll('[data-roster-grip]').length === 0,
    { timeout: 15000 }
  )
  await ordered(web, springRows, ['Open C', 'Open B'])
  await ctx.checkpoint('season-sorted', {
    expect: [{ text: 'Open C' }, { text: 'Open B' }],
    readBack: async () => {
      await eventually(async () => {
        expect(
          (await season(s, spring.id)).divisions.map(row => row.name)
        ).deep.equals(['C', 'B'])
      }, 15000)
    }
  })
  const sorted = await season(s, spring.id)
  const [springC, springB] = sorted.divisions.map(row => row.id)

  // 3. Demo Hawks join C (both sides confirmed by the admin's rights), and
  // Summer 2027 copies Spring 2027's divisions from its Add Division menu.
  const joined = await apiAs(
    ctx,
    s.world,
    'admin',
    'POST',
    '/relationship-requests',
    {
      kind: 'participation',
      sender: { kind: 'division', id: springC },
      teamId: ids.Hawks,
      divisionId: springC,
      confirmBoth: true,
      idempotencyKey: `${s.world.nonce}-hawks-c`
    }
  )
  expect(joined.status, JSON.stringify(joined.body)).lessThan(300)
  expect(joined.body.status).equals('accepted')
  const summer = await createSeason(s, SUMMER)
  const summerPath = `/seasons/${summer.id}`
  await visit(ctx, web, summerPath)
  await shows(web, 'No divisions yet')
  await press(web, { exact: SEASON_MENU })
  await press(web, { exact: ['Copy divisions from a previous season'] })
  await press(web, { startsWith: [SPRING.name] })
  await ordered(web, springRows, ['Open C', 'Open B'])
  await ctx.checkpoint('divisions-copied', {
    expect: [{ text: 'Open C' }, { text: 'Open B' }],
    readBack: async () => {
      await eventually(async () => {
        const copied = await season(s, summer.id)
        expect(copied.divisions.map(row => row.name)).deep.equals(['C', 'B'])
        // Settings, never teams.
        expect(copied.divisions.map(row => row.teams)).deep.equals([0, 0])
      }, 15000)
    }
  })
  const [summerC, summerB] = (await season(s, summer.id)).divisions.map(
    row => row.id
  )

  // 4. Spring 2027's Season screen: hero, Parent League, C then B, and the
  // Auto-Scheduler card last.
  await visit(ctx, web, springPath)
  await ordered(web, springRows, ['Open C', 'Open B'])
  await labelShown(web, AUTO_SCHEDULER)
  await web.m.scrollUntilVisible({
    element: { text: AUTO_SCHEDULER },
    timeout: 15000
  })
  await web.m.waitForAnimationToEnd()
  await ctx.checkpoint('season-screen', {
    expect: [
      { text: holding(SPRING.name) },
      { text: 'Season settings' },
      { text: holding(names.leagueA) },
      { text: AUTO_SCHEDULER }
    ],
    readBack: async () => {
      const shown = await web.page.evaluate((label: string) => {
        const text = document.body.innerText.toLowerCase()
        const row = document.querySelector(`[aria-label="${label}"]`)!
        const last = Array.from(
          document.querySelectorAll('[aria-label="Open B"]')
        ).pop()!
        return {
          parentLeague: text.includes('parent league'),
          after: Boolean(
            last.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING
          )
        }
      }, AUTO_SCHEDULER)
      expect(shown).deep.equals({ parentLeague: true, after: true })
      const read = await season(s, spring.id)
      expect(read.startsOn).equals(dayOf(s, SPRING.starts))
      expect(read.endsOn).equals(dayOf(s, SPRING.ends))
    }
  })
  await web.m.takeScreenshot(ctx.artifact('season-screen-after.png'))

  // The umpire priority screen: Spring 2027's C and B, Summer 2027's copies
  // after them, then the world's two with no position, by name.
  const order = [springC, springB, summerC, summerB, ids.playoffs, ids.division]
  await visit(ctx, web, `${leaguePath}/umpire-requirements`)
  await web.page.waitForFunction(
    () =>
      document.querySelectorAll('[data-testid^="division-requirements-"]')
        .length >= 6,
    { timeout: 30000 }
  )
  const umpireRows = await web.page.evaluate(() =>
    Array.from(
      document.querySelectorAll<HTMLElement>(
        '[data-testid^="division-requirements-"]'
      )
    )
      .sort(
        (a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top
      )
      .map(node =>
        String(node.getAttribute('data-testid')).slice(
          'division-requirements-'.length
        )
      )
  )
  await ctx.checkpoint('umpire-order', {
    expect: [{ text: holding(names.regular) }],
    readBack: async () => {
      expect(umpireRows).deep.equals(order)
      const reply = await apiAs(
        ctx,
        s.world,
        'admin',
        'GET',
        `/leagues/${ids.league}/umpire-requirements`
      )
      expect(reply.status).equals(200)
      const priorities = new Map<string, number | null>(
        (
          reply.body.divisions as Array<{ id: string; priority: number | null }>
        ).map(row => [row.id, row.priority])
      )
      expect(order.map(id => priorities.get(id))).deep.equals([
        1,
        2,
        3,
        4,
        null,
        null
      ])
    }
  })

  // The League page's Divisions tab: a pill per season, newest-ending
  // first, all four on show, with nothing more to see.
  const pills = [SUMMER.name, SPRING.name, playoffs, names.regular].map(
    name => `Open season ${name}`
  )
  await visit(ctx, web, leaguePath)
  await tap(web, 'Divisions', 'tab')
  await labelShown(web, pills[0])
  await ordered(
    web,
    [...pills, ...springRows],
    [
      pills[0],
      'Open C',
      'Open B',
      pills[1],
      'Open C',
      'Open B',
      pills[2],
      pills[3]
    ]
  )
  const divisionsTab = await shownButtons(web)
  expect(divisionsTab.some(b => named(b, 'See more'))).equals(false)
  for (const name of ['Create Division', 'Add Division'])
    expect(
      divisionsTab.some(b => named(b, name)),
      `${name} on the Divisions tab`
    ).equals(true)
  // The league's Auto-Scheduler, for its admins, under the tab's list.
  expect(divisionsTab.some(b => b.label === AUTO_SCHEDULER)).equals(true)
  expect((await tabsOnTop(web)).selected).deep.equals(['Divisions'])
  // Down to the third season, with both pills above it still in the frame.
  await web.m.scrollUntilVisible({
    element: { text: pills[2] },
    timeout: 15000
  })
  await web.m.waitForAnimationToEnd()
  await ctx.checkpoint('league-divisions', {
    expect: [{ text: pills[0] }, { text: pills[1] }, { text: pills[2] }],
    readBack: async () => {
      // The frame holds both pills, Spring 2027's rows (the last C and B)
      // and the season after it.
      await eventually(async () => {
        expect(
          await drawnWhole(web, [
            pills[0],
            pills[1],
            'Open C',
            'Open B',
            pills[2]
          ])
        ).deep.equals([true, true, true, true, true])
      }, 5000)
    }
  })
  await web.m.takeScreenshot(ctx.artifact('league-divisions-after.png'))

  // Below the list, the league's Auto-Scheduler row, after its divisions.
  await web.m.scrollUntilVisible({
    element: { text: AUTO_SCHEDULER },
    timeout: 15000
  })
  await web.m.waitForAnimationToEnd()
  await ctx.checkpoint('league-auto-scheduler', {
    expect: [{ text: AUTO_SCHEDULER }],
    readBack: async () => {
      const after = await web.page.evaluate((label: string) => {
        const row = document.querySelector(`[aria-label="${label}"]`)!
        const last = Array.from(
          document.querySelectorAll('[aria-label="Open B"]')
        ).pop()!
        return Boolean(
          last.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING
        )
      }, AUTO_SCHEDULER)
      expect(after).equals(true)
    }
  })

  // Its Teams tab: Demo Hawks' chip names C with its season; Demo Regular's
  // season is named as it, so its chips name it alone.
  const hawksChip = `${SPRING.name} · C`
  await tap(web, 'Teams', 'tab')
  await labelShown(web, `Open ${hawksChip}`)
  await shows(web, hawksChip)
  await shows(web, `${names.regular} · `, true)
  await web.m.waitForAnimationToEnd()
  await ctx.checkpoint('league-teams', {
    expect: [
      { text: holding(names.Hawks) },
      { text: `Open ${hawksChip}` },
      { text: `Open ${names.regular}` }
    ],
    readBack: async () => {
      const [joinedRow] = await rows(
        ctx,
        `select active from division_teams where division_id = $1 and team_id = $2`,
        [springC, ids.Hawks]
      )
      expect(joinedRow).deep.equals({ active: true })
    }
  })
  await web.m.takeScreenshot(ctx.artifact('league-teams-after.png'))

  // Home: six division rows in the server's order, five drawn until More.
  const homeRows = [
    `B, ${SUMMER.name}`,
    `C, ${SUMMER.name}`,
    `B, ${SPRING.name}`,
    `C, ${SPRING.name}`,
    playoffs,
    names.regular
  ]
  await visit(ctx, web, '/')
  await labelShown(web, homeRows[0])
  await ordered(web, homeRows, homeRows.slice(0, 5))
  await press(web, { exact: ['More divisions'] })
  await ordered(web, homeRows, homeRows)
  await scrollTo(web, homeRows[2])
  await web.m.waitForAnimationToEnd()
  await ctx.checkpoint('home', {
    expect: [
      { text: 'DIVISIONS' },
      { text: `C, ${SPRING.name}` },
      { text: names.regular },
      { text: 'Less divisions' }
    ]
  })
  await web.m.takeScreenshot(ctx.artifact('home-after.png'))

  // C's hero card names its season, and opens its Season screen.
  await visit(ctx, web, `/groups/division/${springC}`)
  await labelShown(web, `Open season ${SPRING.name}`)
  await web.m.waitForAnimationToEnd()
  await ctx.checkpoint('division-hero', {
    expect: [{ text: 'C' }, { text: `Open season ${SPRING.name}` }],
    readBack: async () => {
      expect((await divisionDates(s, springC)).season).deep.equals({
        id: spring.id,
        name: SPRING.name
      })
    }
  })
  await web.m.takeScreenshot(ctx.artifact('division-hero-after.png'))
  await press(web, { exact: [`Open season ${SPRING.name}`] })
  await pathMatches(web, exactly(springPath))
  await ordered(web, springRows, ['Open C', 'Open B'])

  // The season routes read the same order.
  await ctx.checkpoint('season-reads', {
    readBack: async () => {
      const page = await leagueSeasons(s)
      expect(page.seasons.map(row => row.name)).deep.equals([
        SUMMER.name,
        SPRING.name,
        playoffs,
        names.regular
      ])
      const [summerRead, springRead] = page.seasons
      expect(
        springRead.divisions.map(row => [row.name, row.teams])
      ).deep.equals([
        ['C', 1],
        ['B', 0]
      ])
      expect(
        summerRead.divisions.map(row => [row.name, row.teams])
      ).deep.equals([
        ['C', 0],
        ['B', 0]
      ])
    }
  })

  // 5. Spring 2027's end date, edited in its settings, reaches C.
  const edited = dayOf(s, FIRST_EDIT)
  await editSeasonDates(ctx, web, springPath, dayOf(s, SPRING.starts), edited)
  const springSettings = `/groups/division/${springC}/settings`
  await visit(ctx, web, springSettings)
  const period = await periodShown(web, dayOf(s, SPRING.starts), edited)
  const timeFrame = await labelEnding(web, `: ${period}`)
  expect(timeFrame).equals(`Time frame: ${period}`)
  await shows(web, 'From the season')
  await web.m.waitForAnimationToEnd()
  await ctx.checkpoint('division-dates', {
    expect: [{ text: holding('From the season') }],
    readBack: async () => {
      await eventually(async () => {
        expect(await divisionDates(s, springC)).deep.include({
          startsOn: dayOf(s, SPRING.starts),
          endsOn: edited,
          datesOverridden: false
        })
      }, 15000)
    }
  })
  await web.m.takeScreenshot(ctx.artifact('division-dates-after.png'))

  // C overrides them with dates of its own from its Time frame row; a second
  // season edit then reaches B and leaves C its own dates.
  await press(web, { exact: [timeFrame] })
  await pickRange(web, dayOf(s, OVERRIDE.starts), dayOf(s, OVERRIDE.ends))
  await shows(web, 'Use the season’s dates')
  await eventually(async () => {
    expect((await divisionDates(s, springC)).datesOverridden).equals(true)
  }, 15000)
  const again = dayOf(s, SECOND_EDIT)
  await editSeasonDates(ctx, web, springPath, dayOf(s, SPRING.starts), again)
  await ctx.checkpoint('override-kept', {
    readBack: async () => {
      await eventually(async () => {
        expect(await divisionDates(s, springB)).deep.include({
          startsOn: dayOf(s, SPRING.starts),
          endsOn: again,
          datesOverridden: false
        })
      }, 15000)
      expect(await divisionDates(s, springC)).deep.include({
        startsOn: dayOf(s, OVERRIDE.starts),
        endsOn: dayOf(s, OVERRIDE.ends),
        datesOverridden: true
      })
    }
  })

  // 6. A season with divisions cannot be deleted; an empty one can.
  await visit(ctx, web, `${springPath}/settings`)
  await shows(web, 'Move or remove its divisions first')
  const blocked = (await shownButtons(web)).find(b => named(b, 'Delete season'))
  await ctx.checkpoint('delete-blocked', {
    expect: [{ text: 'Move or remove its divisions first' }],
    readBack: async () => {
      expect(blocked, 'Delete season').not.equals(undefined)
      expect(blocked!.disabled).equals(true)
      expect((await season(s, spring.id)).divisions).length(2)
    }
  })
  const empty = await createSeason(s, EMPTY)
  await visit(ctx, web, `/seasons/${empty.id}/settings`)
  await press(web, { exact: ['Delete season'] })
  // A confirmation, where the app asks one, says Delete again.
  await web.page.waitForFunction(
    (league: string) =>
      location.pathname === league ||
      document.querySelector(
        '[role="dialog"] [role="button"], [role="alertdialog"] [role="button"]'
      ) !== null,
    { timeout: 15000 },
    leaguePath
  )
  if ((await pathOf(web)) !== leaguePath)
    await press(web, { exact: ['Delete', 'Delete season'] })
  await pathMatches(web, exactly(leaguePath))
  await shows(web, SUMMER.name)
  await shows(web, EMPTY.name, true)
  await ctx.checkpoint('season-deleted', {
    expect: [
      { text: holding(SUMMER.name) },
      { text: holding(EMPTY.name), absent: true }
    ],
    readBack: async () => {
      const gone = await apiAs(
        ctx,
        s.world,
        'admin',
        'GET',
        `/seasons/${empty.id}`
      )
      expect(gone.status).equals(404)
      expect(
        (await leagueSeasons(s)).seasons.map(row => row.name)
      ).not.includes(EMPTY.name)
    }
  })

  // A league-less division: no season line on Home, no season row.
  const visitors = await signedIn(ctx, 'visitors', SIZE)
  await scrollTo(visitors, standalone)
  await labelShown(visitors, standalone)
  await tap(visitors, standalone)
  await pathMatches(visitors, /^\/(groups\/division|divisions)\//)
  await shows(visitors, standalone)
  await ctx.checkpoint(
    'standalone-no-season',
    {
      expect: [{ text: holding(standalone) }],
      readBack: async () => {
        const labels = (await shownButtons(visitors)).map(b => b.label)
        expect(
          labels.filter(label => label.startsWith('Open season '))
        ).deep.equals([])
        const reply = await apiAs(
          ctx,
          s.world,
          'visitors',
          'GET',
          `/divisions/${ids.standaloneDivision}`
        )
        expect(reply.status).equals(200)
        expect(reply.body.group.season).equals(null)
      }
    },
    visitors.m
  )
}

export default defineHarness({
  id: 'schedule/divisions/season-with-divisions',
  title:
    "A league's seasons group its divisions: created, sorted and copied, with their dates, and shown on Home, the League page, the hero and the umpire order, on the web",
  kind: 'e2e',
  covers: [
    'src/server/routes/seasons.ts',
    'src/server/seasons/**',
    'src/migrate/migrations/157thinSeasons.ts',
    'src/app/screens/SeasonScreen.tsx',
    'src/app/screens/SeasonSettingsScreen.tsx',
    'src/app/screens/LeaguePage.tsx',
    'src/app/screens/HomeScreen.tsx',
    'src/app/screens/DivisionPresentation.tsx',
    'src/app/screens/CreateGroupScreen.tsx'
  ],
  stack: 'isolated',
  fixtures: [WORLD],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 15,
  guards: [],
  faults: ['api-500', 'wrong-data', 'hidden-element', 'blank-screen'],
  manual: false,
  scenarios: {
    'two-divisions': twoDivisions
  }
})
