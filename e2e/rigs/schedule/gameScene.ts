import { expect } from 'chai'

import type { TeamStationClient } from '../../../src/common/api'
import type { FixtureAccount, FixtureManifest } from '../../core/fixtures'
import { eventually } from '../../core/readback'
import { BlockedError } from '../../core/result'
import type { E2eContext, WebSession } from '../../core/spec'
import { clearSignInLimits, PHONE_WINDOW } from '../coach/coachApp'
import { scriptLiteral } from '../pageScript'

/**
 * Create Game and Game Settings on the web, and the stack's API as the
 * world's people read it, for the scenarios that schedule and score games
 * whose sides may be TBD (`tbd-opponent` world). Every read of what the
 * server holds goes through the API, as the person named.
 */

export const TBD = 'TBD'

export function onWeb(ctx: E2eContext): void {
  if (ctx.surface !== 'web-chromium')
    throw new BlockedError(`runs on web-chromium, not ${ctx.surface}`)
}

/** The 15th of next month: always ahead, and the same day for every run this month. */
export function gameDate(now = new Date()): string {
  const next = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 15)
  )
  return next.toISOString().slice(0, 10)
}

/** The scenario's own copy of the world, with sign-in limits cleared. */
export async function seeded(ctx: E2eContext): Promise<FixtureManifest> {
  // Every scenario signs in several times on one stack: earlier runs' password
  // attempts must not lock this one out.
  await clearSignInLimits(ctx)
  return await ctx.fixture('tbd-opponent')
}

/** The stack's API as one of the world's people, signed in with a password. */
export interface StackApi {
  /** The API's root on the stack, for a request the client has no call for. */
  base: string
  token: string
  client: TeamStationClient
}

export async function apiAs(
  ctx: E2eContext,
  account: FixtureAccount
): Promise<StackApi> {
  const { TeamStationClient } = await import('../../../src/common/api')
  const { signInTestAccount } =
    await import('../../../src/test/passwordFixtures')
  const base = `${ctx.stack.origin.replace(/\/+$/, '')}/api/v1`
  const token = await signInTestAccount(base, account)
  return {
    base,
    token,
    client: new TeamStationClient({ baseUrl: base, token })
  }
}

/** A game's two sides as the API answers them, null for an open side. */
export async function sides(
  api: StackApi,
  gameId: string
): Promise<{ home: string | null; away: string | null }> {
  const game = await api.client.game(gameId)
  return { home: game.homeTeamId, away: game.awayTeamId }
}

/** A division's teams by id: those under it, and those competing in it. */
export async function divisionTeams(
  api: StackApi,
  division: string
): Promise<{ children: string[]; competing: string[] }> {
  const detail = await api.client.group({ kind: 'division', id: division })
  return {
    children: detail.children.map(team => team.id).sort(),
    competing: detail.competingTeams.map(team => team.id).sort()
  }
}

/**
 * A team as its public page reads: its name, whether it is a placeholder,
 * who keeps it, and the divisions it is under and competes in.
 */
export async function teamFacts(
  api: StackApi,
  teamId: string
): Promise<{
  id: string
  name: string
  external: boolean
  custodian: { kind: string; id: string } | null
  parentDivisions: string[]
  competesIn: string[]
}> {
  const detail = await api.client.group({ kind: 'team', id: teamId })
  return {
    id: detail.group.id,
    name: detail.group.name,
    external: detail.group.external,
    custodian:
      detail.custodian == null
        ? null
        : { kind: detail.custodian.kind, id: detail.custodian.id },
    parentDivisions: detail.parents
      .filter(group => group.kind === 'division')
      .map(group => group.id),
    competesIn: detail.participatingDivisions.map(group => group.id)
  }
}

/** The pitches the server holds for the game, played and in play. */
export async function pitchesOn(
  api: StackApi,
  gameId: string
): Promise<number> {
  const stored = await api.client.gameEvents(gameId)
  const count = (value: unknown): number =>
    [...JSON.stringify(value ?? null).matchAll(/"isPitch":true/g)].length
  return count(stored.plays) + count(stored.currentPlay)
}

/** Which half of an inning each stored play was in: `top` is Away batting. */
export async function playHalves(
  api: StackApi,
  gameId: string
): Promise<string[]> {
  const stored = await api.client.gameEvents(gameId)
  return [
    ...JSON.stringify(stored.plays).matchAll(/"halfInning":"(top|bottom)"/g)
  ].map(found => found[1])
}

/** Sends `body` to `path` as the API's person, and returns its answer. */
export async function apiSend(
  api: StackApi,
  method: 'POST' | 'PUT',
  path: string,
  body: unknown
): Promise<{ status: number; answer: unknown }> {
  const response = await fetch(`${api.base}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${api.token}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify(body)
  })
  return { status: response.status, answer: await response.json() }
}

/** Reads `path` as the API's person. */
export async function apiGet(api: StackApi, path: string): Promise<unknown> {
  const response = await fetch(`${api.base}${path}`, {
    headers: { authorization: `Bearer ${api.token}` }
  })
  expect(response.status, `GET ${path}`).equals(200)
  return await response.json()
}

/** A game proposed through the API, answered at once. */
export async function proposed(
  api: StackApi,
  world: FixtureManifest,
  sender: { kind: 'team' | 'division'; id: string },
  sides: { home: string | null; away: string | null },
  key: string
): Promise<string> {
  const start = new Date(`${gameDate()}T18:30:00-07:00`)
  const { status, answer } = await apiSend(api, 'POST', '/game-requests', {
    sender,
    ...(sender.kind === 'team' ? { initiatingTeamId: sender.id } : {}),
    idempotencyKey: `${key}-${world.nonce}`,
    game: {
      homeTeamId: sides.home,
      awayTeamId: sides.away,
      divisionId: sender.kind === 'division' ? sender.id : null,
      startAt: start.toISOString(),
      timezone: 'America/Los_Angeles',
      venue: world.ids.venueName,
      outsideTournament: null,
      exhibition: sender.kind !== 'division',
      status: 'scheduled'
    }
  })
  expect(status, JSON.stringify(answer)).equals(201)
  const made = answer as { status: string; gameId: string }
  expect(made.status, 'accepted at once').equals('accepted')
  return made.gameId
}

/** A phone-width Chromium signed in as `role` through the password form. */
export async function signedIn(
  ctx: E2eContext,
  role: string
): Promise<WebSession> {
  const web = await ctx.browser(PHONE_WINDOW)
  await web.m.openLink({ link: ctx.stack.origin })
  await ctx.signIn(role, web.m)
  return web
}

export async function bodyText(web: WebSession): Promise<string> {
  return await web.page.evaluate(() => document.body.innerText)
}

export async function sees(
  web: WebSession,
  text: string,
  timeout = 30_000
): Promise<void> {
  await eventually(async () => {
    expect(await bodyText(web), `"${text}" on the page`).includes(text)
  }, timeout)
}

/**
 * Waits for the page to be drawn as it will stay: its fonts and images
 * loaded, no web animation running, and two frames painted since.
 */
export async function painted(web: WebSession): Promise<void> {
  await eventually(async () => {
    const settled = await web.page.evaluate(
      async () =>
        await new Promise<boolean>(resolve => {
          const still = (): boolean =>
            document.fonts.status === 'loaded' &&
            [...document.images].every(image => image.complete) &&
            document
              .getAnimations()
              .every(animation => animation.playState !== 'running')
          if (!still()) {
            resolve(false)
            return
          }
          requestAnimationFrame(() => {
            requestAnimationFrame(() => {
              resolve(still())
            })
          })
        })
    )
    expect(settled, 'the page drawn and still').equals(true)
  }, 15_000)
}

/**
 * Waits for the element at `css` to be on the page and in place: at the same
 * spot across two painted frames, so a sheet or scene sliding in has stopped.
 */
export async function inPlace(
  web: WebSession,
  css: string,
  timeout = 20_000
): Promise<void> {
  await eventually(async () => {
    const still = await web.page.evaluate(
      async (selector: string) =>
        await new Promise<boolean>(resolve => {
          const where = (): string => {
            const node = document.querySelector(selector)
            if (node == null) return ''
            const rect = node.getBoundingClientRect()
            return [rect.x, rect.y, rect.width, rect.height].join(',')
          }
          const before = where()
          requestAnimationFrame(() => {
            requestAnimationFrame(() => {
              resolve(before !== '' && where() === before)
            })
          })
        }),
      css
    )
    expect(still, `${css} on the page and in place`).equals(true)
  }, timeout)
}

/** Waits for nothing on the page to match `css`. */
export async function gone(
  web: WebSession,
  css: string,
  timeout = 20_000
): Promise<void> {
  await eventually(async () => {
    const present = await web.page.evaluate(
      (selector: string) => document.querySelector(selector) != null,
      css
    )
    expect(present, `${css} gone`).equals(false)
  }, timeout)
}

/** Opens `path` on the stack and waits for `title` as a heading. */
export async function open(
  ctx: E2eContext,
  web: WebSession,
  path: string,
  title?: string
): Promise<void> {
  await web.m.openLink({ link: `${ctx.stack.origin}${path}` })
  if (title == null) return
  await eventually(async () => {
    const found = await web.page.evaluate(
      (wanted: string) =>
        [...document.querySelectorAll('[role="heading"],[aria-level]')].some(
          node => node.textContent === wanted
        ),
      title
    )
    expect(found, `the heading "${title}"`).equals(true)
  }, 30_000)
}

/** Taps the element at `css` once it is scrolled to the middle of the window. */
export async function tapCss(web: WebSession, css: string): Promise<void> {
  await eventually(async () => {
    const present = await web.page.evaluate(
      (selector: string) => document.querySelector(selector) != null,
      css
    )
    expect(present, css).equals(true)
  }, 20_000)
  await web.m.evalBrowserScript({
    script: `const target = document.querySelector(${scriptLiteral(css)})
      if (target != null) target.scrollIntoView({ block: 'center' })`
  })
  await inPlace(web, css)
  await web.m.tapOn({ css, timeout: 15_000 })
}

export const labelled = (label: string): string =>
  `[aria-label=${JSON.stringify(label)}]`

/** Taps the button reading `label`, once it is in the middle of the window. */
export async function tapButton(web: WebSession, label: string): Promise<void> {
  await web.m.evalBrowserScript({
    script: `const target = [...document.querySelectorAll('[role="button"]')]
        .find(node => node.textContent === ${scriptLiteral(label)})
      if (target != null) target.scrollIntoView({ block: 'center' })`
  })
  await web.m.tapOn({ text: label, role: 'button', timeout: 15_000 })
}

/** Whether the button reading `label` is disabled. */
export async function disabled(
  web: WebSession,
  label: string
): Promise<boolean> {
  return await web.page.evaluate((wanted: string) => {
    const node = [...document.querySelectorAll('[role="button"]')].find(
      each => each.textContent === wanted
    )
    if (node == null) throw new Error(`no ${wanted} button`)
    return node.getAttribute('aria-disabled') === 'true'
  }, label)
}

/** Types `text` into the field labelled `label`, replacing what it held. */
export async function fill(
  web: WebSession,
  label: string,
  text: string
): Promise<void> {
  const css = `input${labelled(label)}`
  await tapCss(web, css)
  await web.m.evalBrowserScript({
    script: `const input = document.querySelector(${scriptLiteral(css)}); input.focus(); input.select()`
  })
  await web.m.eraseText()
  await web.m.inputText({ text })
  await eventually(async () => {
    const value = await web.page.evaluate((selector: string) => {
      const input = document.querySelector<HTMLInputElement>(selector)
      return input == null ? '' : input.value
    }, css)
    expect(value).equals(text)
  }, 10_000)
}

/**
 * The scene scrolled to its top, so a picture frames its Home and Away rows
 * the same way on every run.
 */
export async function toTop(web: WebSession): Promise<void> {
  await web.m.evalBrowserScript({
    script: `window.scrollTo(0, 0); for (const node of document.querySelectorAll('div')) if (node.scrollTop > 0) node.scrollTop = 0`
  })
  await eventually(async () => {
    const scrolled = await web.page.evaluate(() =>
      [...document.querySelectorAll('div')].some(node => node.scrollTop > 0)
    )
    expect(scrolled, 'scrolled to the top').equals(false)
  }, 10_000)
  await painted(web)
}

/**
 * Pictures the form's foot, the button labelled `label` scrolled into view,
 * with the floating tab bar hidden for the picture: at the foot of a
 * scrolled form it sits over that button. The bar is shown again after.
 */
export async function footShot(
  web: WebSession,
  label: string,
  path: string
): Promise<void> {
  const bar = (visibility: string): string =>
    `for (const node of document.querySelectorAll('[data-testid="tab-bar-capsule"]')) node.style.visibility = '${visibility}'`
  await web.m.evalBrowserScript({
    script: `for (const node of document.querySelectorAll('[role="button"]')) if (node.textContent === ${scriptLiteral(label)}) { node.scrollIntoView({ block: 'end', behavior: 'instant' }); break }; ${bar('hidden')}`
  })
  await eventually(async () => {
    const framed = await web.page.evaluate((wanted: string) => {
      const node = [...document.querySelectorAll('[role="button"]')].find(
        each => each.textContent === wanted
      )
      if (node == null) return false
      const rect = node.getBoundingClientRect()
      return (
        rect.top >= 0 &&
        rect.bottom <= window.innerHeight &&
        [
          ...document.querySelectorAll<HTMLElement>(
            '[data-testid="tab-bar-capsule"]'
          )
        ].every(bar => getComputedStyle(bar).visibility === 'hidden')
      )
    }, label)
    expect(framed, `${label} in view with the tab bar hidden`).equals(true)
  }, 10_000)
  await painted(web)
  await web.m.takeScreenshot({ path })
  await web.m.evalBrowserScript({ script: bar('') })
}

/** The date `value`, a day of next month, in the scene's date picker. */
async function chooseDate(web: WebSession, value: string): Promise<void> {
  await tapCss(web, '[data-testid="event-schedule-date"]')
  await tapCss(web, labelled('Next month'))
  await tapCss(web, labelled(`Choose ${value}`))
  await tapButton(web, 'Use date')
}

/** 6:30 PM, on the time picker's wheels. */
async function chooseTime(web: WebSession): Promise<void> {
  await tapCss(web, '[data-testid="event-schedule-time"]')
  for (const [column, option, index] of [
    ['hour', 6, 5],
    ['minute', 30, 6],
    ['period', 1, 1]
  ] as const) {
    await web.m.evalBrowserScript({
      script: `document.querySelector('[data-testid="event-time-${column}-wheel"]').scrollTo({top:${index * 44},behavior:'instant'})`
    })
    await web.m.assertVisible({
      id: `event-time-${column}-${option}`,
      timeout: 5000
    })
    await web.m.tapOn({ id: `event-time-${column}-${option}` })
  }
  await tapButton(web, 'Use time')
}

/** The world's one field, from the registry. */
async function chooseField(
  web: WebSession,
  world: FixtureManifest
): Promise<void> {
  await tapCss(web, labelled('Field: none chosen'))
  await fill(web, 'Search venues', world.ids.venueName)
  await tapCss(
    web,
    `[aria-label^=${JSON.stringify(`${world.ids.venueName},`)}]`
  )
  // The venue has one field, so choosing the venue chooses it.
  await eventually(async () => {
    expect(await bodyText(web)).includes(`${world.ids.venueName}/Field 1`)
  }, 15_000)
}

/** The date, time and field every scenario's game has. */
export async function details(
  web: WebSession,
  world: FixtureManifest
): Promise<void> {
  await chooseDate(web, gameDate())
  await chooseTime(web)
  await chooseField(web, world)
}

/**
 * Opens the side's row in the scene, and waits for its team selector to have
 * slid in and loaded its suggestions, so its rows stay where they are.
 */
export async function openSide(
  web: WebSession,
  rowLabel: string
): Promise<void> {
  await tapCss(web, `[aria-label^=${JSON.stringify(rowLabel)}]`)
  await eventually(async () => {
    // The page has no helpers for `?.` or `??`.
    const loading = await web.page.evaluate(() => {
      const scene = document.querySelector('[data-testid="team-selector"]')
      return (
        scene == null || String(scene.textContent).includes('Loading teams')
      )
    })
    expect(loading, 'the selector is open and loaded').equals(false)
  }, 30_000)
  await inPlace(web, '[data-testid="team-selector"]')
}

async function selectorClosed(web: WebSession): Promise<void> {
  await eventually(async () => {
    const closed = await web.page.evaluate(
      () => document.querySelector('[data-testid="team-selector"]') == null
    )
    expect(closed, 'the selector closed').equals(true)
  }, 15_000)
}

/** The selector's TBD row, which leaves the side open. */
export async function chooseTbd(web: WebSession): Promise<void> {
  await tapCss(web, '[data-testid="team-tbd"]')
  await selectorClosed(web)
}

/** A team found by name in the selector's search. */
export async function chooseTeam(
  web: WebSession,
  name: string,
  id: string
): Promise<void> {
  await fill(web, 'Search all teams', name)
  await tapCss(web, `[data-testid="team-result-${id}"]`)
  await selectorClosed(web)
}

/** Saves the scene, and returns the game it landed on, from the page's address. */
export async function saveToGame(
  web: WebSession,
  notice: string
): Promise<string> {
  await tapButton(web, 'Save')
  await sees(web, notice)
  let gameId = ''
  await eventually(async () => {
    const path = new URL(web.page.url()).pathname
    const match = /^\/games\/([^/]+)$/.exec(path)
    expect(match, `a game page, not ${path}`).not.equals(null)
    gameId = decodeURIComponent(match![1])
  }, 30_000)
  return gameId
}

/** Create Game from the Ravens page with Away left as TBD, through to its game page. */
export async function ravensGameWithAwayTbd(
  ctx: E2eContext,
  web: WebSession,
  world: FixtureManifest,
  shot?: string
): Promise<string> {
  const { ravens, ravensName } = world.ids
  await open(
    ctx,
    web,
    `/groups/team/${encodeURIComponent(ravens)}/create-game`,
    'Create Game'
  )
  await details(web, world)
  await openSide(web, 'Choose Away Team')
  await chooseTbd(web)
  await sees(web, 'Away · Team to be decided')
  expect(await disabled(web, 'Save'), 'Save with Away TBD').equals(false)
  if (shot != null) {
    // The Away row, then the form's foot with Save enabled.
    await toTop(web)
    await web.m.takeScreenshot({ path: ctx.artifact(`${shot}.png`) })
    await footShot(web, 'Save', ctx.artifact(`${shot}-save.png`))
  }
  return await saveToGame(web, `Game scheduled: ${ravensName} vs ${TBD}`)
}
