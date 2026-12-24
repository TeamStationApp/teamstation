import { randomUUID } from 'node:crypto'

import { expect } from 'chai'

import type { FixtureManifest } from '../../core/fixtures'
import type { HarnessContext } from '../../core/spec'
import { stackSql } from '../umpires/seed'
import { api, element, literal, script, until, type Web } from '../umpires/web'

/**
 * A season's assessments and drafts, on the `season-players` world: Spring
 * 2027's Majors (Hawks, Owls) and Minors (Bears, Foxes), and the players in
 * it on no team, whom its drafts offer.
 */
export const SEASON_WORLD = 'season-players'

/** The rows at the bottom of the Season screen. */
export const PROGRAMS = '[data-testid="season-programs"]'

/** What the Season screen's last card offers, top to bottom. */
export async function programRows(web: Web): Promise<string[]> {
  return await web.web.evaluate(
    (css: string) =>
      [
        ...document.querySelectorAll<HTMLElement>(
          '[data-scene-role="top"] ' + css + ' [role="button"]'
        )
      ].map(row => String(row.getAttribute('aria-label'))),
    PROGRAMS
  )
}

/** Opens one of the season's last rows from its Season screen. */
export async function openProgram(web: Web, name: string): Promise<void> {
  const css = `${PROGRAMS} [role="button"][aria-label=${literal(name)}]`
  await element(web, css)
  await script(
    web,
    `document.querySelector(${literal(css)}).scrollIntoView({ block: 'center' })`
  )
  await web.m.tapOn({ css, timeout: 15000 })
}

/** The switch of `name`'s row on Add players from the season. */
export function offerOf(name: string): string {
  return `[data-testid="season-pool-list"] input[role="switch"][aria-label=${literal('Add ' + name)}]`
}

/**
 * Every name Add players from the season offers, scrolling its list to the
 * end: the list draws only the rows near the screen.
 */
export async function offeredNames(web: Web): Promise<string[]> {
  await element(web, offerOf('everybody'))
  return await web.web.evaluate(async () => {
    const list = document.querySelector<HTMLElement>(
      '[data-testid="season-pool-list"]'
    )
    const names = new Set<string>()
    if (list === null) return []
    list.scrollTop = 0
    let still = 0
    while (still < 5) {
      const before = names.size
      for (const row of list.querySelectorAll('input[role="switch"]'))
        names.add(String(row.getAttribute('aria-label')).replace(/^Add /, ''))
      const end = list.scrollTop + list.clientHeight >= list.scrollHeight - 2
      list.scrollTop += list.clientHeight / 2
      await new Promise(resolve => setTimeout(resolve, 120))
      still = end && names.size === before ? still + 1 : 0
    }
    list.scrollTop = 0
    names.delete('everybody')
    return [...names]
  })
}

/** Turns `name`'s switch over on Add players from the season. */
export async function turnOffer(
  web: Web,
  name: string,
  on: boolean
): Promise<void> {
  const css = offerOf(name)
  await element(web, '[data-testid="season-pool-list"]')
  // The list draws only the rows near the screen: down to the row's own.
  await web.web.evaluate(async (selector: string) => {
    const list = document.querySelector<HTMLElement>(
      '[data-testid="season-pool-list"]'
    )
    if (list === null) return
    for (let step = 0; step < 60; step++) {
      const row = document.querySelector(selector)
      if (row !== null) {
        row.scrollIntoView({ block: 'center' })
        return
      }
      list.scrollTop += list.clientHeight / 2
      await new Promise(resolve => setTimeout(resolve, 120))
    }
  }, css)
  await web.m.tapOn({ css, timeout: 15000 })
  await until(
    web,
    (selector: string, wanted: boolean) => {
      const node = document.querySelector<HTMLInputElement>(selector)
      return node !== null && node.checked === wanted
    },
    css,
    on
  )
}

/** The API's answer as the signed-in page, which must be a success. */
export async function done(
  web: Web,
  method: string,
  path: string,
  body?: unknown
): Promise<any> {
  const answer = await api(web, method, path, body)
  expect(
    answer.status,
    `${method} ${path}: ${JSON.stringify(answer.body)}`
  ).within(200, 299)
  return answer.body
}

/** Adds last fall's players straight to Spring 2027, on no team of it. */
export async function addToSeason(
  web: Web,
  world: FixtureManifest,
  keys: string[]
): Promise<void> {
  for (const key of keys)
    await done(web, 'POST', `/seasons/${world.ids.spring2027}/players`, {
      userId: world.ids[key]
    })
}

/**
 * A live draft of Spring 2027 between Hawks and Bears, either of whose picks
 * an administrator may make, with `keys` in its pool; as the administrator
 * signed in on `web`.
 */
export async function liveDraft(
  web: Web,
  world: FixtureManifest,
  name: string,
  keys: string[]
): Promise<{ id: string; path: string; route: string }> {
  const { harbor, spring2027, hawks, bears } = world.ids
  const id = randomUUID()
  await done(web, 'POST', `/leagues/${harbor}/drafts`, {
    id,
    name,
    seasonId: spring2027
  })
  const route = `/leagues/${harbor}/drafts/${id}`
  const { version } = await done(web, 'GET', route)
  const teams = await done(web, 'PATCH', route, {
    action: 'teams',
    version,
    teamIds: [hawks, bears],
    proxyTeamIds: [hawks, bears]
  })
  const pool = await done(web, 'PATCH', route, {
    action: 'addFromSeason',
    version: teams.version,
    playerIds: keys.map(key => world.ids[key])
  })
  expect(pool.added, `${name}: its pool`).eq(keys.length)
  await done(web, 'POST', `${route}/state`, {
    action: 'start',
    version: pool.version
  })
  return { id, route, path: `/groups/league/${harbor}/drafts/${id}` }
}

/** Makes the world's coach Hawks's head coach. */
export async function makeHeadCoach(
  ctx: HarnessContext,
  world: FixtureManifest
): Promise<void> {
  await stackSql(ctx)(
    "update scope_roles set is_head_coach=true where scope_type='team' and scope_id=$1 and user_id=$2",
    [world.ids.hawks, world.accounts.coach.userId]
  )
}
