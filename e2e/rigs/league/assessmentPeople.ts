import { expect } from 'chai'

import { mintUserId } from '../../../src/server/users/mintUserId'
import type { FixtureManifest } from '../../core/fixtures'
import type { HarnessContext, WebSession } from '../../core/spec'
import { insert, newId, type Sql, stackSql } from '../umpires/seed'
import { literal, script, until, type Web } from '../umpires/web'
import { assessmentDay } from './assessmentDay'

/**
 * The people an assessment's Players and Assessors screens and its Add
 * screens show, seeded on the `umpire-league` world. Every name is an
 * invented or MLB player's.
 *
 * - The assessment holds Billy Lee (#10, rated by Uma Lee, its assessor) and
 *   Ernie Banks, unnumbered.
 * - Willie Mays and Willie McCovey play for Demo Hawks, a team Demo League
 *   owns: league players, with no e-mail and no sign-in, so never assessors.
 * - Willie Randolph plays for Demo Eagles, Demo Visitors' team, which plays in
 *   Demo League's divisions: one of its players while it does.
 * - Willie Keeler plays for Demo Owls, Demo Visitors' team in no division. Ada
 *   Lee is made an administrator of Demo Visitors too, so Ada reaches this
 *   Willie: only the league filter keeps them out.
 */
export interface PeopleWorld {
  id: string
  /** The assessment's overview, under `/groups/league/<league>`. */
  path: string
  /** The API's assessment route, under `/api/v1`. */
  route: string
  ids: { billy: string; banks: string; mays: string; mccovey: string }
}

/** A player of `team` with no account: no e-mail, no sign-in. */
export async function player(
  sql: Sql,
  first: string,
  last: string,
  team: string
): Promise<string> {
  const id = mintUserId()
  await insert(sql, 'users', {
    id,
    first_name: first,
    last_name: last,
    display_name: first + ' ' + last,
    login_enabled: false
  })
  await insert(sql, 'memberships', {
    id: newId('membership'),
    team_id: team,
    user_id: id,
    is_player: true,
    role: 'member'
  })
  return id
}

export async function seedPeople(
  ctx: HarnessContext,
  world: FixtureManifest
): Promise<PeopleWorld> {
  const sql = stackSql(ctx)
  const { league, hawks, eagles, visitors } = world.ids
  const id = await assessmentDay(ctx, world, 'Spring tryouts')
  const banks = await player(sql, 'Ernie', 'Banks', hawks)
  const mays = await player(sql, 'Willie', 'Mays', hawks)
  const mccovey = await player(sql, 'Willie', 'McCovey', hawks)
  await player(sql, 'Willie', 'Randolph', eagles)
  const owls = newId('team')
  await insert(sql, 'teams', {
    id: owls,
    name: 'Demo Owls',
    kind: 'full',
    league_id: visitors
  })
  await player(sql, 'Willie', 'Keeler', owls)
  await insert(sql, 'scope_roles', {
    id: newId('scopeRole'),
    user_id: world.accounts.ada.userId,
    scope_type: 'league',
    scope_id: visitors,
    role: 'admin',
    granted_by: world.accounts.lou.userId
  })
  await insert(sql, 'assessment_players', {
    assessment_id: id,
    user_id: banks,
    number: null
  })
  await insert(sql, 'assessment_entries', {
    assessment_id: id,
    player_id: world.accounts.billy.userId,
    assessor_id: world.accounts.uma.userId,
    rating_id: 'arm',
    reading: 3,
    version: 1
  })
  return {
    id,
    path: '/groups/league/' + league + '/assessments/' + id,
    route: '/leagues/' + league + '/assessments/' + id,
    ids: { billy: world.accounts.billy.userId, banks, mays, mccovey }
  }
}

/** The assessment's players, by user id, with their tryout numbers. */
export async function playerNumbers(
  ctx: HarnessContext,
  id: string
): Promise<Record<string, number | null>> {
  const { rows } = await stackSql(ctx)(
    'select user_id, number from assessment_players where assessment_id=$1',
    [id]
  )
  return Object.fromEntries(
    rows.map(row => [
      String(row.user_id),
      row.number == null ? null : Number(row.number)
    ])
  )
}

/** The assessment's assessors' user ids, sorted. */
export async function assessorIds(
  ctx: HarnessContext,
  id: string
): Promise<string[]> {
  const { rows } = await stackSql(ctx)(
    'select user_id from assessment_assessors where assessment_id=$1 order by user_id',
    [id]
  )
  return rows.map(row => String(row.user_id))
}

/** The open target of `name`'s pool row, in the scene on top. */
export function rowTarget(name: string): string {
  const row = '[data-scene-role="top"] [data-testid="search-result-row"] '
  return (
    `${row}[role="button"][aria-label=${literal(name)}], ` +
    `${row}[role="button"][aria-label^=${literal(name + ', ')}]`
  )
}

/**
 * The switch a pool row draws, on, for `name` once it is added or staged:
 * labelled "Remove <name>", where an unadded row's reads "Add <name>".
 */
export function removeOf(name: string): string {
  return `[data-scene-role="top"] input[role="switch"][aria-label=${literal('Remove ' + name)}]`
}

/** The switch a pool row draws, off, for `name` while it is not added. */
export function addOf(name: string): string {
  return `[data-scene-role="top"] input[role="switch"][aria-label=${literal('Add ' + name)}]`
}

/**
 * Waits for the page's finite animations to end: a pool row fading or
 * growing in, a dialog scaling in, and the copy Reanimated draws of a row
 * that is leaving. That copy keeps the row's label, test id and
 * `aria-selected` while it fades, so a query made before it has gone can
 * find the row that left, and a row measured or tapped while it enters is
 * not yet where it settles. Gives up after `ms`.
 */
export async function still(web: Web, ms = 5000): Promise<void> {
  await web.web.evaluate(async (limit: number) => {
    const deadline = Date.now() + limit
    for (;;) {
      const running = document.getAnimations().filter(animation => {
        if (animation.playState !== 'running' || animation.effect === null)
          return false
        return Number.isFinite(
          Number(animation.effect.getComputedTiming().endTime)
        )
      })
      if (running.length === 0 || Date.now() > deadline) return
      await Promise.race([
        Promise.allSettled(running.map(async one => await one.finished)),
        new Promise(resolve => setTimeout(resolve, 250))
      ])
    }
  }, ms)
}

/**
 * Waits until the Players or Assessors card has drawn its people's pictures
 * and lines: they arrive after the names, and the card cross-fades to rows
 * drawn afresh, so a row found before then is not the one that stays. The
 * same rows for 800 ms are the last.
 */
export async function peopleDrawn(web: Web): Promise<void> {
  await until(web, () => {
    const w = window as unknown as { __rows?: Element; __rowsAt?: number }
    const all = document.querySelectorAll(
      '[data-testid="assessment-people-rows"]'
    )
    if (all.length !== 1 || w.__rows !== all[0]) {
      w.__rows = all.length === 1 ? all[0] : undefined
      w.__rowsAt = Date.now()
      return false
    }
    return Date.now() - Number(w.__rowsAt) >= 800
  })
}

/**
 * Waits until `name`'s pool row is listed and added, its switch on and
 * labelled "Remove <name>", or listed and not added, its switch off and
 * labelled "Add <name>", as `on` says.
 */
export async function addedIs(
  web: Web,
  name: string,
  on: boolean
): Promise<void> {
  const listed = async (): Promise<void> => {
    await until(
      web,
      (target: string, toggle: string, other: string, wanted: boolean) => {
        const node = document.querySelector<HTMLInputElement>(toggle)
        return (
          document.querySelector(target) !== null &&
          node !== null &&
          node.checked === wanted &&
          document.querySelector(other) === null
        )
      },
      rowTarget(name),
      on ? removeOf(name) : addOf(name),
      on ? addOf(name) : removeOf(name),
      on
    )
  }
  // A leaving row's copy is not the row: wait it out, then for the row, and
  // for the row to settle.
  await still(web)
  await listed()
  await still(web)
  await listed()
}

/** Waits until `name` has no pool row listed. */
export async function unlisted(web: Web, name: string): Promise<void> {
  await until(
    web,
    (target: string) => document.querySelector(target) === null,
    rowTarget(name)
  )
}

/**
 * Taps `name`'s row, which is not added yet, to add it: the field clears,
 * and `name` is listed among those added.
 */
export async function add(web: Web, name: string): Promise<void> {
  await addedIs(web, name, false)
  await web.m.tapOn({ css: rowTarget(name), timeout: 15000 })
  await addedIs(web, name, true)
}

/**
 * Turns `name`'s switch off: with the field empty its row leaves the list,
 * and with a search it stays, no longer added, its switch off.
 */
export async function remove(web: Web, name: string): Promise<void> {
  await still(web)
  await web.m.tapOn({ css: removeOf(name), timeout: 15000 })
  await still(web)
  await until(
    web,
    (selector: string) => document.querySelector(selector) === null,
    removeOf(name)
  )
}

/** Waits until the header's Save is enabled, or disabled, as `on` says. */
export async function saveIs(web: Web, on: boolean): Promise<void> {
  await until(
    web,
    (wanted: boolean) => {
      const scene = document.querySelector('[data-scene-role="top"]')
      if (scene === null) return false
      // Save draws a disabled idle face under the live button, hidden from
      // assistive tech; only the live one says whether Save is enabled.
      const save = [...scene.querySelectorAll('[role="button"]')].find(
        node =>
          String(node.textContent).trim() === 'Save' &&
          node.closest('[aria-hidden="true"]') === null
      )
      if (save === undefined) return false
      return (save.getAttribute('aria-disabled') !== 'true') === wanted
    },
    on
  )
}

/** What a pool row draws, as the page lays it out. */
export interface PoolRow {
  label: string
  height: number
  /** The avatar's or emblem's box. */
  emblem: { width: number; height: number }
  kindPill: boolean
  /** A switch besides the row's own, as a kind toggle. */
  toggle: boolean
  /** The row's switch is on, labelled "Remove <name>": added. */
  remove: boolean
  /** The row's switch is off, labelled "Add <name>": not added. */
  addSwitch: boolean
  /** The lines under the name: each one line tall. */
  lines: number[]
  /** The associations ticker: its clip's height, and its text's width. */
  ticker: { height: number; textWidth: number; clipWidth: number } | null
}

/** Every pool row in the scene on top, as `PoolRow`s. */
export async function poolRows(web: Web): Promise<PoolRow[]> {
  // Measured where they settle, and without a leaving row's copy.
  await still(web)
  return await web.web.evaluate(() =>
    [
      ...document.querySelectorAll<HTMLElement>(
        '[data-scene-role="top"] [data-testid="search-result-row"]'
      )
    ].map(card => {
      const target = card.querySelector('[role="button"][aria-label]')
      const name = card.querySelector('[data-testid="search-result-name"]')
      // The row's content: the emblem, the text column, and the trailing slot.
      // Run in the page: no `?.` or `??`, which the spec's compiler turns
      // into helpers the page lacks.
      const top = name === null ? null : name.parentElement
      const text = top === null ? null : top.parentElement
      const content = text === null ? null : text.parentElement
      const first = content === null ? null : content.firstElementChild
      const emblem = first === null ? null : first.getBoundingClientRect()
      const lines = card.querySelector('[data-testid="search-result-lines"]')
      const clip = card.querySelector(
        '[data-testid="search-result-associations-viewport"]'
      )
      const line = card.querySelector(
        '[data-testid="search-result-associations"]'
      )
      const pills = card.querySelector('[data-testid="search-result-pills"]')
      const label =
        target === null ? '' : String(target.getAttribute('aria-label'))
      // The add/remove switch, in the card's corner.
      const found = card.querySelectorAll<HTMLInputElement>(
        'input[role="switch"]'
      )
      const own = found.length === 0 ? null : found[0]
      const switchLabel =
        own === null ? '' : String(own.getAttribute('aria-label'))
      return {
        label,
        height: card.getBoundingClientRect().height,
        emblem: {
          width: emblem === null ? 0 : emblem.width,
          height: emblem === null ? 0 : emblem.height
        },
        kindPill:
          pills !== null &&
          /^(Person|Team|Division|League)/.test(String(pills.textContent)),
        toggle: found.length > 1,
        remove:
          own !== null && own.checked && switchLabel.startsWith('Remove '),
        addSwitch:
          own !== null && !own.checked && switchLabel.startsWith('Add '),
        lines:
          lines === null
            ? []
            : [...lines.children].map(
                child => child.getBoundingClientRect().height
              ),
        ticker:
          clip === null || line === null
            ? null
            : {
                height: clip.getBoundingClientRect().height,
                textWidth: (line as HTMLElement).scrollWidth,
                clipWidth: clip.getBoundingClientRect().width
              }
      }
    })
  )
}

/**
 * Checks every pool row draws as Search's, one kind only: an avatar or
 * emblem, its associations on one ticker line, no kind pill and no switch
 * but its own add or remove switch, and those with as many lines (a city line, the associations) all of one
 * height. Returns the rows.
 */
export async function oneLineRows(web: Web): Promise<PoolRow[]> {
  const rows = await poolRows(web)
  expect(rows.length, 'pool rows').to.be.at.least(1)
  for (const row of rows) {
    expect(row.emblem.width, `${row.label}: its avatar or emblem`).gt(20)
    expect(row.emblem.height, `${row.label}: its avatar or emblem`).gt(20)
    expect(row.kindPill, `${row.label}: no kind pill`).eq(false)
    expect(row.toggle, `${row.label}: no switch but its own`).eq(false)
    for (const height of row.lines)
      expect(height, `${row.label}: each line one line tall`).lt(26)
    if (row.ticker !== null)
      expect(row.ticker.height, `${row.label}: the associations one line`).lt(
        26
      )
  }
  // A row with a city line as well as its associations is one line taller;
  // rows with as many lines are one height, however long their lines.
  for (const count of new Set(rows.map(row => row.lines.length))) {
    const alike = rows.filter(row => row.lines.length === count)
    const heights = alike.map(row => row.height)
    expect(
      Math.max(...heights) - Math.min(...heights),
      `every row of ${count} line(s) one height, however long its associations: ` +
        JSON.stringify(alike.map(row => [row.label, row.height]))
    ).lte(1)
  }
  return rows
}

/**
 * Where the round Create player button sits against the search field: its
 * gap from the field's right edge, and the differences of their tops and
 * bottoms, with its fill.
 */
export async function createBesideField(web: Web): Promise<{
  gap: number
  top: number
  bottom: number
  width: number
  height: number
  fill: string
}> {
  const box = await web.web.evaluate(() => {
    const create = document.querySelector(
      '[data-scene-role="top"] [role="button"][aria-label="Create player"]'
    )
    const field = document.querySelector(
      '[data-scene-role="top"] [data-testid="pool-search"]'
    )
    if (create === null || field === null) return null
    const a = field.getBoundingClientRect()
    const b = create.getBoundingClientRect()
    return {
      gap: b.left - a.right,
      top: b.top - a.top,
      bottom: b.bottom - a.bottom,
      width: b.width,
      height: b.height,
      fill: getComputedStyle(create).backgroundColor
    }
  })
  if (box === null) throw new Error('No Create player button beside a field')
  return box
}

/** The Add screen's search field, in the scene on top. */
async function searchField(web: Web, label: string): Promise<string> {
  const top = `[data-scene-role="top"] input[aria-label=${literal(label)}]`
  // The screen has loaded and slid in once its field is in the top scene.
  await until(
    web,
    (selector: string) => document.querySelector(selector) !== null,
    top
  )
  return top
}

/**
 * Types `text` into the Add screen's search field `label` (`Search
 * players`, `Search assessors`), first emptying it with its Clear search
 * button; an empty `text` only empties it.
 */
export async function search(
  web: Web,
  label: string,
  text: string
): Promise<void> {
  const css = await searchField(web, label)
  const value = async (): Promise<string> =>
    await web.web.evaluate(
      (selector: string) =>
        document.querySelector<HTMLInputElement>(selector)!.value,
      css
    )
  if ((await value()) !== '') {
    await web.m.tapOn({ text: 'Clear search', role: 'button', timeout: 10000 })
    await until(
      web,
      (selector: string) =>
        document.querySelector<HTMLInputElement>(selector)!.value === '',
      css
    )
  }
  if (text === '') return
  await web.m.tapOn({ css, timeout: 15000 })
  await web.m.inputText({ text, css })
  await until(
    web,
    (selector: string, wanted: string) =>
      document.querySelector<HTMLInputElement>(selector)!.value === wanted,
    css,
    text
  )
}

/** Waits until the scene on top shows `text`. */
export async function onTop(web: Web, text: string): Promise<void> {
  // Not the copy of a row that is leaving: the scene's own rows, settled.
  await still(web)
  await until(
    web,
    (wanted: string) => {
      const scene = document.querySelector<HTMLElement>(
        '[data-scene-role="top"]'
      )
      if (scene === null) return false
      return scene.innerText.includes(wanted)
    },
    text
  )
  await still(web)
}

/** Waits until the page's address ends with `path`. */
export async function at(web: Web, path: string): Promise<void> {
  await until(web, (wanted: string) => location.pathname.endsWith(wanted), path)
}

/**
 * The vertical gap, in CSS pixels, between the block holding `above` and
 * the block holding `below`: the children of their nearest shared parent.
 */
export async function gapBetween(
  web: Web,
  above: string,
  below: string
): Promise<number> {
  const gap = await script(
    web,
    `const a = document.querySelector(${literal(above)})
    const b = document.querySelector(${literal(below)})
    if (a === null || b === null) return 'missing'
    let shared = a.parentElement
    while (shared !== null && !shared.contains(b)) shared = shared.parentElement
    const childOf = n => { let c = n; while (c.parentElement !== shared) c = c.parentElement; return c }
    return String(childOf(b).getBoundingClientRect().top - childOf(a).getBoundingClientRect().bottom)`
  )
  if (gap === 'missing') throw new Error(`No ${above} or ${below} to measure`)
  return Number(gap)
}

/** The colour, as [r, g, b], of the text `text` exactly reads on the page. */
export async function textColour(
  web: Web,
  text: string
): Promise<[number, number, number]> {
  const colour = await script(
    web,
    `const wanted = ${literal(text)}
    const all = [...document.querySelectorAll('div, span')].filter(n =>
      n.children.length === 0 && String(n.textContent).trim() === wanted &&
      n.getBoundingClientRect().width > 0)
    if (all.length === 0) return 'missing'
    return getComputedStyle(all[all.length - 1]).color`
  )
  const parts = /rgba?\((\d+), (\d+), (\d+)/.exec(colour)
  if (parts == null) throw new Error(`No "${text}" with a colour: ${colour}`)
  return [Number(parts[1]), Number(parts[2]), Number(parts[3])]
}

/**
 * The colour, as [r, g, b], of the button whose label reads `text`: its
 * fill when it has one, else its text's.
 */
export async function buttonColour(
  web: Web,
  text: string
): Promise<[number, number, number]> {
  const colour = await script(
    web,
    `const wanted = ${literal(text)}
    const leaves = [...document.querySelectorAll('div, span')].filter(n =>
      n.children.length === 0 && String(n.textContent).trim() === wanted &&
      n.getBoundingClientRect().width > 0)
    if (leaves.length === 0) return 'missing'
    const leaf = leaves[leaves.length - 1]
    const button = leaf.closest('[role="button"]')
    const clear = c => c === 'rgba(0, 0, 0, 0)' || c === 'transparent'
    if (button !== null) {
      const fill = [button, ...button.querySelectorAll('div')]
        .map(n => getComputedStyle(n).backgroundColor).find(c => !clear(c))
      if (fill !== undefined) return fill
    }
    return getComputedStyle(leaf).color`
  )
  const parts = /rgba?\((\d+), (\d+), (\d+)/.exec(colour)
  if (parts == null) throw new Error(`No "${text}" button: ${colour}`)
  return [Number(parts[1]), Number(parts[2]), Number(parts[3])]
}

/** Whether a colour reads as the danger red: red well above green and blue. */
export function isRed([r, g, b]: [number, number, number]): boolean {
  return r >= 150 && r - Math.max(g, b) >= 60
}

/**
 * Waits for the page's own CSS transitions and animations to finish, then
 * takes the proving screenshot `<runDir>/<name>`.
 */
export async function proof(
  ctx: HarnessContext,
  web: WebSession,
  name: string
): Promise<void> {
  await web.web.evaluate(async () => {
    await document.fonts.ready
    await Promise.allSettled(
      document
        .getAnimations()
        .filter(
          a =>
            a.effect !== null &&
            a.effect.getComputedTiming().endTime !== Infinity
        )
        .map(async a => await a.finished)
    )
  })
  await web.m.takeScreenshot({ path: ctx.artifact(name) })
}
