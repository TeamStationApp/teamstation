/* eslint-disable @typescript-eslint/prefer-nullish-coalescing -- Serialized page callbacks cannot capture Sucrase's generated helper functions. */
import { AssertionError } from 'node:assert'

import { expect } from 'chai'

import type { FixtureAccount, FixtureManifest } from '../../../core/fixtures'
import { isWaitTimeout } from '../../../core/masonPage'
import type { HarnessContext, WebSession } from '../../../core/spec'
import { waitForCss } from '../../../core/webReads'
import { api, type Reply, sql } from '../../../rigs/eventWeb'
import { scriptLiteral } from '../../../rigs/pageScript'

/**
 * The `division-refinements` world on the web, for the `schedule/divisions/*`
 * specs: its names (each the legacy one with the world's nonce), its dates
 * (the legacy ones moved by whole days to the day it was seeded), signed-in
 * browsers, and the steps the legacy modules took, each a maestro-d command.
 * The page is only read, through the session's `web`: what it shows and where
 * it is. A function sent to it closes over nothing and uses no `?.` or `??`.
 */

export const WORLD = 'division-refinements'

/** The legacy fixture's names, each carrying the world's nonce. */
export interface Names {
  Hawks: string
  Eagles: string
  Visitors: string
  Comets: string
  Owls: string
  Foxes: string
  Unscheduled: string
  leagueA: string
  regular: string
}

export function namesOf(world: Pick<FixtureManifest, 'nonce'>): Names {
  const named = (name: string): string => `${name} ${world.nonce}`
  return {
    Hawks: named('Demo Hawks'),
    Eagles: named('Demo Eagles'),
    Visitors: named('Demo Visitors'),
    Comets: named('Demo Comets'),
    Owls: named('Demo Owls'),
    Foxes: named('Demo Foxes'),
    Unscheduled: named('Demo Unscheduled'),
    leagueA: named('Demo League A'),
    regular: named('Demo Regular')
  }
}

/** The day the legacy dates were written for, which the world moves to its own day. */
const REFERENCE_DAY = '2026-10-06'

/** A legacy date, moved as the world moved its own (`ids.referenceDay`). */
export function dateOf(world: Pick<FixtureManifest, 'ids'>, iso: string): Date {
  const offset =
    Date.parse(`${world.ids.referenceDay}T00:00:00Z`) -
    Date.parse(`${REFERENCE_DAY}T00:00:00Z`)
  return new Date(Date.parse(iso) + offset)
}

/** `dateOf`'s calendar day, as the date pickers take it. */
export function dayOf(
  world: Pick<FixtureManifest, 'ids'>,
  day: string
): string {
  return dateOf(world, `${day}T00:00:00Z`).toISOString().slice(0, 10)
}

/** `text` as a maestro-d pattern matching an element whose text holds it. */
export function holding(text: string): string {
  return `.*${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}.*`
}

/** One of the world's people. */
export function person(world: FixtureManifest, role: string): FixtureAccount {
  const account = world.accounts[role]
  if (account == null) throw new Error(`the world has no ${role}`)
  return account
}

/** Asks the stack's API as one of the world's people. */
export async function apiAs(
  ctx: HarnessContext,
  world: FixtureManifest,
  role: string,
  method: string,
  path: string,
  body?: unknown
): Promise<Reply> {
  return await api(ctx, person(world, role), method, path, body)
}

/** A statement on the stack's own database: a setup step or a read-back. */
export async function rows(
  ctx: HarnessContext,
  text: string,
  values: unknown[] = []
): Promise<Array<Record<string, any>>> {
  return await sql(ctx, text, values)
}

/** The seeded world, as a division scenario reads it. */
export interface Division {
  ctx: HarnessContext
  world: FixtureManifest
  ids: Record<string, string>
  names: Names
  /** A legacy calendar day, moved as the world moved its dates. */
  day: (iso: string) => string
  divisionPath: string
}

/** Seeds the world for a scenario. */
export async function divisionOf(ctx: HarnessContext): Promise<Division> {
  const world = await ctx.fixture(WORLD)
  return {
    ctx,
    world,
    ids: world.ids,
    names: namesOf(world),
    day: iso => dayOf(world, iso),
    divisionPath: `/groups/division/${world.ids.division}`
  }
}

/** The world's teams and requests, for counts no parallel scenario moves. */
export async function worldCounts(
  s: Division
): Promise<{ teams: number; requests: number; games: number }> {
  const teamIds = Object.keys(s.names)
    .filter(key => s.ids[key] != null)
    .map(key => s.ids[key])
  const [teams] = await rows(
    s.ctx,
    `select count(*)::int as n from teams
     where id = any($1) or (custodian_type = 'team' and custodian_id = any($1))
       or (custodian_type = 'division' and custodian_id = $2)`,
    [teamIds, s.ids.division]
  )
  const [requests] = await rows(
    s.ctx,
    `select count(*)::int as n from group_requests
     where kind = 'game' and sender_scope_id = any($1)`,
    [[...teamIds, s.ids.division, s.ids.divisionB]]
  )
  const [games] = await rows(
    s.ctx,
    'select count(*)::int as n from games where home_team_id = any($1) or away_team_id = any($1)',
    [teamIds]
  )
  return {
    teams: Number(teams.n),
    requests: Number(requests.n),
    games: Number(games.n)
  }
}

/** The game row as it is stored now. */
export async function gameRow(
  ctx: HarnessContext,
  id: string
): Promise<Record<string, any>> {
  const [row] = await rows(ctx, 'select * from games where id = $1', [id])
  if (row == null) throw new Error(`no game ${id}`)
  return row
}

/**
 * A game row read through the stack's `sql`, with its times as dates again,
 * as the server's own game helpers take it.
 */
export function storedGame(row: Record<string, any>): any {
  return {
    ...row,
    start_at: new Date(row.start_at),
    end_at: row.end_at == null ? null : new Date(row.end_at),
    withdrawn_at: row.withdrawn_at == null ? null : new Date(row.withdrawn_at)
  }
}

/** A browser of `size`, signed in through the password form as `role`. */
export async function signedIn(
  ctx: HarnessContext,
  role: string,
  size: { width: number; height: number }
): Promise<WebSession> {
  const web = await ctx.browser(size)
  await web.m.openLink({ link: ctx.stack.origin })
  await ctx.signIn(role, web.m)
  return web
}

/** Opens a route of the stack's web app. */
export async function visit(
  ctx: HarnessContext,
  web: WebSession,
  path: string
): Promise<void> {
  await web.m.openLink({ link: ctx.stack.origin + path })
}

/** Waits for `text` among what the page shows (its innerText). */
export async function contains(web: WebSession, text: string): Promise<void> {
  try {
    await web.web.waitFor(
      (wanted: string) => document.body.innerText.includes(wanted),
      { timeout: 30000 },
      text
    )
  } catch (error) {
    // Only the wait running out on a page that answered is a check that
    // failed: a page that never answered, or a broken predicate, is the test
    // breaking, as it came.
    if (!isWaitTimeout(error) || error.lastError !== undefined) throw error
    // Which text never came, and what the page showed instead.
    const shown = await pageText(web).catch(() => '')
    // Text that never showed is a check that failed, not the test breaking.
    throw new AssertionError({
      message: `"${text}" never showed: ${String(error)}\n${shown.slice(0, 1500)}`
    })
  }
}

/** `text` is nowhere in the page, shown or not. */
export async function absent(web: WebSession, text: string): Promise<void> {
  const content = await web.web.evaluate(() => document.body.textContent)
  expect(String(content), `"${text}" on the page`).not.includes(text)
}

/** Everything the page shows, as text. */
export async function pageText(web: WebSession): Promise<string> {
  return await web.web.evaluate(() => document.body.innerText)
}

/** The page's path now. */
export async function pathOf(web: WebSession): Promise<string> {
  return new URL(await web.web.url()).pathname
}

/** Waits for the page's path to match `pattern`, or not to with `not`. */
export async function pathMatches(
  web: WebSession,
  pattern: RegExp,
  not = false
): Promise<void> {
  await web.web.waitFor(
    (source: string, flags: string, negate: boolean) =>
      new RegExp(source, flags).test(location.pathname) !== negate,
    { timeout: 30000 },
    pattern.source,
    pattern.flags,
    not
  )
}

/** The label of the first element of `role` whose label passes `test`. */
export async function labelWhere(
  web: WebSession,
  test: { startsWith?: string; includes?: string[] },
  role = 'button'
): Promise<string | undefined> {
  const found = await web.web.evaluate(
    (kind: string, start: string, parts: string[]) => {
      for (const node of Array.from(
        document.querySelectorAll('[role="' + kind + '"]')
      )) {
        const label = node.getAttribute('aria-label')
        if (label === null) continue
        if (start !== '' && !label.startsWith(start)) continue
        if (parts.every(part => label.includes(part))) return label
      }
      return null
    },
    role,
    test.startsWith === undefined ? '' : test.startsWith,
    test.includes === undefined ? [] : test.includes
  )
  return found === null ? undefined : found
}

/** Scrolls until an element whose text is `text` is in the middle. */
export async function scrollTo(web: WebSession, text: string): Promise<void> {
  await web.m.scrollUntilVisible({
    element: { text },
    centerElement: true,
    timeout: 15000
  })
}

/**
 * Taps the `role` element named `text`. Wide, the navigation sidebar's tabs
 * share their names with a page's own (Home, Videos, Schedule…): where both
 * are on screen, the page's is the one meant, so it is marked through
 * maestro-d and tapped by that mark.
 */
export async function tap(
  web: WebSession,
  text: string,
  role = 'button'
): Promise<void> {
  const both = await web.web.evaluate(
    (label: string, kind: string) => {
      const all = Array.from(
        document.querySelectorAll('[role="' + kind + '"]')
      ).filter(
        n =>
          n.getAttribute('aria-label') === label ||
          String(n.textContent).trim() === label
      )
      const inSidebar = (n: Element): boolean =>
        n.closest('[data-testid="navigation-sidebar"]') !== null
      return (
        all.some(inSidebar) &&
        all.some(n => !inSidebar(n) && n.getBoundingClientRect().width > 0)
      )
    },
    text,
    role
  )
  if (!both) {
    await web.m.tapOn({ text, role, timeout: 15000 })
    return
  }
  await web.m.evalBrowserScript({
    script: `const label = ${scriptLiteral(text)}
      const own = Array.from(document.querySelectorAll(${scriptLiteral(`[role="${role}"]`)})).find(n =>
        (n.getAttribute('aria-label') === label || String(n.textContent).trim() === label) &&
        n.closest('[data-testid="navigation-sidebar"]') === null &&
        n.getBoundingClientRect().width > 0)
      own.setAttribute('data-e2e-tap', 'page')`
  })
  try {
    await web.m.tapOn({ css: '[data-e2e-tap="page"]', timeout: 15000 })
  } finally {
    await web.m.evalBrowserScript({
      script: `for (const n of document.querySelectorAll('[data-e2e-tap]')) n.removeAttribute('data-e2e-tap')`
    })
  }
}

/**
 * Types `value` into the field labelled `label`, on the screen on top
 * (a covered screen keeps its fields), clearing what it held first.
 */
export async function fill(
  web: WebSession,
  label: string,
  value: string
): Promise<void> {
  const bare = `[aria-label="${label}"]:is(input, textarea)`
  const top = `[data-scene-role="top"] ${bare}`
  const onTop = await waitForCss(web, top, { timeout: 10000 })
    .then(() => true)
    .catch(() => false)
  const selector = onTop ? top : bare
  await web.m.tapOn({ css: selector, timeout: 10000 })
  const current = await web.web.evaluate(
    (css: string) => document.querySelector<HTMLInputElement>(css)!.value,
    selector
  )
  if (current !== '') {
    await web.m.tapOn({
      // The app's search field names its own button plainly.
      css: `${onTop ? '[data-scene-role="top"] ' : ''}:is([aria-label="Clear ${label}"], [aria-label="Clear search"])`,
      timeout: 10000
    })
    await web.web.waitFor(
      (css: string) => {
        const input = document.querySelector<HTMLInputElement>(css)
        return input !== null && input.value === ''
      },
      {},
      selector
    )
    await web.m.tapOn({ css: selector, timeout: 10000 })
  }
  await web.m.inputText({ text: value, css: selector })
  await web.web.waitFor(
    (css: string, wanted: string) => {
      const input = document.querySelector<HTMLInputElement>(css)
      return input !== null && input.value === wanted
    },
    { timeout: 10000 },
    selector,
    value
  )
  // Places are suggested under a venue as it is typed, and push down what is
  // below as they arrive: a press made meanwhile would miss.
  if (label === 'Venue name (optional)' && value.trim().length >= 2)
    await web.web.waitFor(
      () => {
        const shown = document.body.innerText
        return (
          !shown.includes('Finding places…') &&
          [
            'Powered by Google',
            'OpenStreetMap contributors',
            'No suggestions.',
            'Suggestions unavailable.'
          ].some(words => shown.includes(words))
        )
      },
      { timeout: 15000 }
    )
}

/** The value of the field labelled `label`, or undefined. */
export async function fieldValue(
  web: WebSession,
  label: string
): Promise<string | undefined> {
  const value = await web.web.evaluate((name: string) => {
    const node = document.querySelector<HTMLInputElement>(
      'input[aria-label="' + name + '"]'
    )
    return node === null ? null : node.value
  }, label)
  return value === null ? undefined : value
}

/**
 * The new-game form's schedule rows (`event-schedule-*`): the date picked
 * from its calendar by year, month and day.
 */
export async function pickDate(web: WebSession, day: string): Promise<void> {
  await web.m.tapOn({ id: 'event-schedule-date' })
  await fill(web, 'Year', day.slice(0, 4))
  await web.m.tapOn({ css: '[aria-label^="Choose month:"]' })
  const month = new Date(`${day}T12:00:00Z`).toLocaleString('en-US', {
    month: 'long',
    timeZone: 'UTC'
  })
  await tap(web, month)
  await tap(web, `Choose ${day}`)
  await tap(web, 'Use date')
}

/** The time (HH:MM, 24-hour, minutes in fives) on its three wheels. */
export async function pickTime(web: WebSession, time: string): Promise<void> {
  await web.m.tapOn({ id: 'event-schedule-time' })
  const [hour, minute] = time.split(':').map(Number)
  for (const [column, option, index] of [
    [
      'hour',
      hour % 12 === 0 ? 12 : hour % 12,
      (hour % 12 === 0 ? 12 : hour % 12) - 1
    ],
    ['minute', minute, minute / 5],
    ['period', hour < 12 ? 0 : 1, hour < 12 ? 0 : 1]
  ] as const) {
    await web.m.evalBrowserScript({
      script: `document.querySelector(${scriptLiteral(`[data-testid="event-time-${column}-wheel"]`)}).scrollTo({top:${scriptLiteral(index * 44)},behavior:'instant'})`
    })
    await web.m.tapOn({ id: `event-time-${column}-${option}` })
  }
  await tap(web, 'Use time')
}

/** The time zone, from the new-game form's zone list. */
export async function pickZone(web: WebSession, zone: string): Promise<void> {
  await web.m.tapOn({ id: 'event-schedule-timezone' })
  await tap(web, `Use time zone ${zone}`)
}

/** The value a game settings schedule row shows, from its label `<field>: <value>`. */
async function scheduleValue(web: WebSession, field: string): Promise<string> {
  const css = `[data-scene-role="top"] [role="button"][aria-label^="${field}: "]`
  await waitForCss(web, css, { timeout: 15000 })
  const label = await web.web.evaluate(
    (selector: string) =>
      document.querySelector(selector)!.getAttribute('aria-label'),
    css
  )
  return String(label).slice(field.length + 2)
}

/** Waits for the row `field` to show `value`, and the picker to close. */
async function rowShows(
  web: WebSession,
  field: string,
  value: string
): Promise<void> {
  await waitForCss(
    web,
    `[data-scene-role="top"] [role="button"][aria-label="${field}: ${value}"]`,
    { timeout: 15000 }
  )
  await web.m.waitForAnimationToEnd()
}

/** Picks `date` (YYYY-MM-DD) for a game settings row, month by month. */
export async function chooseDate(
  web: WebSession,
  field: string,
  date: string
): Promise<void> {
  const shown = await scheduleValue(web, field)
  const months = (value: string): number =>
    Number(value.slice(0, 4)) * 12 + Number(value.slice(5, 7))
  await web.m.tapOn({
    text: `${field}: ${shown}`,
    role: 'button',
    timeout: 15000
  })
  await web.m.waitForAnimationToEnd()
  const delta = months(date) - months(shown)
  for (let i = 0; i < Math.abs(delta); i++) {
    await web.m.tapOn({
      text: delta > 0 ? 'Next month' : 'Previous month',
      role: 'button',
      timeout: 10000
    })
    await web.m.waitForAnimationToEnd()
  }
  await web.m.tapOn({ text: `Choose ${date}`, role: 'button', timeout: 10000 })
  await web.m.tapOn({ text: 'Use date', role: 'button', timeout: 10000 })
  await rowShows(web, field, date)
}

/** Picks `time` (HH:MM, 24-hour) for a game settings row on its wheels. */
export async function chooseTime(
  web: WebSession,
  field: string,
  time: string
): Promise<void> {
  const shown = await scheduleValue(web, field)
  const [hour, minute] = time.split(':').map(Number)
  await web.m.tapOn({
    text: `${field}: ${shown}`,
    role: 'button',
    timeout: 15000
  })
  await web.m.waitForAnimationToEnd()
  const twelve = hour % 12 === 0 ? 12 : hour % 12
  for (const option of [
    `Hour ${String(twelve).padStart(2, '0')}`,
    `Minute ${String(minute).padStart(2, '0')}`,
    `Period ${hour < 12 ? 'AM' : 'PM'}`
  ])
    await web.m.tapOn({ text: option, role: 'button', timeout: 10000 })
  await web.m.tapOn({ text: 'Use time', role: 'button', timeout: 10000 })
  await rowShows(
    web,
    field,
    `${twelve}:${String(minute).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'}`
  )
}

/** Picks the IANA `zone` for a game settings row by searching for it. */
export async function chooseTimezone(
  web: WebSession,
  zone: string
): Promise<void> {
  const shown = await scheduleValue(web, 'Time zone')
  await web.m.tapOn({
    text: `Time zone: ${shown}`,
    role: 'button',
    timeout: 15000
  })
  await web.m.waitForAnimationToEnd()
  await fill(web, 'Find time zone', zone)
  // The cities found come in above the zones and move them down, so a tap
  // made before they come may land on a city.
  await web.web.waitFor(
    () => {
      const picker = document.querySelector('[data-testid="timezone-picker"]')
      return (
        picker !== null &&
        !String(picker.textContent).includes('Looking up city…')
      )
    },
    { timeout: 15000 }
  )
  await web.m.tapOn({
    text: `Use time zone ${zone}`,
    role: 'button',
    timeout: 10000
  })
  await rowShows(web, 'Time zone', zone.replace(/_/g, ' '))
}
