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
 * - Willie Randolph plays for Demo Eagles, Demo Visitors' team, which only
 *   plays in Demo League's seasons. Ada Lee is made an administrator of Demo
 *   Visitors too, so she reaches him: only the league filter keeps him out.
 */
export interface PeopleWorld {
  id: string
  /** The assessment's overview, under `/groups/league/<league>`. */
  path: string
  /** The API's assessment route, under `/api/v1`. */
  route: string
  ids: { billy: string; banks: string; mays: string; mccovey: string }
}

/** A person with no account: no e-mail, no sign-in. */
async function player(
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

/** The switch a pool search row draws for `name`. */
export function switchOf(name: string): string {
  return `input[role="switch"][aria-label=${literal('Add ' + name)}]`
}

/** Waits until `name`'s switch is drawn, on or off as `on` says. */
export async function switchIs(
  web: Web,
  name: string,
  on: boolean
): Promise<void> {
  await until(
    web,
    (selector: string, wanted: boolean) => {
      const node = document.querySelector<HTMLInputElement>(selector)
      if (node === null) return false
      return node.checked === wanted
    },
    switchOf(name),
    on
  )
}

/** Flips `name`'s switch, and waits for it to read `on`. */
export async function flip(web: Web, name: string, on: boolean): Promise<void> {
  await switchIs(web, name, !on)
  await web.m.tapOn({ css: switchOf(name), timeout: 15000 })
  await switchIs(web, name, on)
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
    await web.page.evaluate(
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
  await web.page.evaluate(async () => {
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
