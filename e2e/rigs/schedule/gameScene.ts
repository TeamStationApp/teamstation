import { expect } from 'chai'

import type { TeamStationClient } from '../../../src/common/api'
import type { FixtureAccount, FixtureManifest } from '../../core/fixtures'
import type { MotionPage } from '../../core/motion'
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

/** A person or a division's administrator proposing a game through the API. */
interface Proposed {
  id: string
  status: string
  gameId: string | null
}

/**
 * Proposes a game through the API, `days` after the scenarios' own date, as
 * Create Game sends it: accepted at once, or waiting for the other team.
 */
export async function propose(
  api: StackApi,
  world: FixtureManifest,
  sender: { kind: 'team' | 'division'; id: string },
  sides: { home: string | null; away: string | null },
  key: string,
  days = 0
): Promise<Proposed> {
  const start = new Date(`${gameDate()}T18:30:00-07:00`)
  start.setUTCDate(start.getUTCDate() + days)
  return await api.client.proposeGame({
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
}

/** A game proposed through the API, answered at once: its id. */
export async function proposed(
  ...args: Parameters<typeof propose>
): Promise<string> {
  const made = await propose(...args)
  expect(made.status, 'accepted at once').equals('accepted')
  return made.gameId!
}

/**
 * Names an open side of a division's game through the API, as Game Settings
 * sends the change for the division's administrator: accepted at once.
 */
export async function nameSide(
  api: StackApi,
  world: FixtureManifest,
  gameId: string,
  named: { homeTeamId?: string; awayTeamId?: string }
): Promise<void> {
  const loaded = await api.client.gameScheduling(gameId)
  const made = await api.client.proposeGame({
    sender: { kind: 'division', id: world.ids.division },
    gameId,
    expected: loaded.version,
    idempotencyKey: `name-${Object.keys(named).join('-')}-${gameId}`,
    game: { ...loaded.game, ...named }
  })
  expect(made.status, 'the side named at once').equals('accepted')
}

/** The field's positions, each made-up player's in batting order. */
const POSITIONS = ['P', 'C', '1B', '2B', 'SS', '3B', 'LF', 'CF', 'RF'] as const

/**
 * Gives a side nine guests and a lineup of them through the API, as the
 * scoring screen saves it, and answers the side's team.
 */
export async function lineUpGuests(
  api: StackApi,
  gameId: string,
  side: 'home' | 'away',
  name: string
): Promise<string | null> {
  const guests = []
  for (const [i, position] of POSITIONS.entries())
    guests.push(
      await api.client.createGuestPlayer(gameId, side, {
        firstName: name,
        lastName: String(i + 1),
        jersey: String(i + 1),
        positions: [position],
        bats: 'right',
        throws: 'right'
      })
    )
  const read = await api.client.gameLineups(gameId)
  const saved = await api.client.saveLineups(gameId, {
    side,
    base: read.digest,
    players: guests.map(guest => ({
      gumboId: guest.gumboId,
      fullName: guest.shortName,
      jersey: guest.jersey ?? ''
    })),
    battingOrder: guests.map((_, i) => i),
    defense: Object.fromEntries(POSITIONS.map((position, i) => [position, i]))
  })
  return saved[side].teamId
}

/**
 * Scores the game's first plate appearance through the API, a walk, and the
 * next batter's first pitch, which closes it, as the scoring screen saves
 * them: in one save that carries their scoring record.
 */
export async function scoreWalk(api: StackApi, gameId: string): Promise<void> {
  const { ScoringSession } = await import('../../../src/common/scoring/session')
  const { startingSetup, teamsOf } =
    await import('../../../src/common/scoring/startingSetup')
  const { withNamedSides } = await import('../../../src/common/openSides')
  const { client } = api
  const game = withNamedSides(await client.game(gameId))
  const [away, home] = await Promise.all([
    client.roster(game.awayTeamId),
    client.roster(game.homeTeamId)
  ])
  const session = await ScoringSession.open(
    {
      load: async id => await client.gameEvents(id),
      save: async (id, change) => await client.saveGameEvents(id, change)
    },
    gameId,
    {
      gamePk: gameId,
      teams: teamsOf(game),
      setup: startingSetup(game, away, home),
      fenceDistanceFt: game.fenceDistanceFt
    },
    { setTimer: () => null, clearTimer: () => undefined }
  )
  try {
    for (let i = 0; i < 5; i++)
      expect(session.apply({ type: 'pitch', call: 'B' }).problems).deep.equals(
        []
      )
    await session.flush()
    if (session.problem != null) throw new Error(session.problem)
  } finally {
    session.close()
  }
}

/** A phone-width Chromium signed in as `role` through the password form. */
export async function signedIn(
  ctx: E2eContext,
  role: string
): Promise<WebSession> {
  const session = await ctx.browser(PHONE_WINDOW)
  await session.m.openLink({ link: ctx.stack.origin })
  await ctx.signIn(role, session.m)
  return session
}

/** Waits for `predicate`, run in the page, to answer true; `what` names it when it never does. */
export async function until<A extends unknown[]>(
  session: WebSession,
  what: string,
  timeout: number,
  predicate: (...args: A) => boolean | Promise<boolean>,
  ...args: A
): Promise<void> {
  try {
    await session.web.waitFor(predicate, { timeout }, ...args)
  } catch (error) {
    const said = error instanceof Error ? error.message : String(error)
    throw new Error(`Never came: ${what}. ${said}`)
  }
}

export async function bodyText(session: WebSession): Promise<string> {
  return await session.web.evaluate(() => document.body.innerText)
}

export async function sees(
  session: WebSession,
  text: string,
  timeout = 30_000
): Promise<void> {
  await until(
    session,
    `"${text}" on the page`,
    timeout,
    (wanted: string) => document.body.innerText.includes(wanted),
    text
  )
}

/** Waits for `text` to be nowhere on the page. */
export async function lost(
  session: WebSession,
  text: string,
  timeout = 20_000
): Promise<void> {
  await until(
    session,
    `"${text}" gone from the page`,
    timeout,
    (wanted: string) => !document.body.innerText.includes(wanted),
    text
  )
}

/**
 * Waits for the page to be drawn as it will stay: its fonts and images
 * loaded, no web animation running, and two frames painted since.
 */
export async function painted(session: WebSession): Promise<void> {
  await until(
    session,
    'the page drawn and still',
    15_000,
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
}

/**
 * Waits for the element at `css` to be on the page and in place: at the same
 * spot across two painted frames, so a sheet or scene sliding in has stopped.
 */
export async function inPlace(
  session: WebSession,
  css: string,
  timeout = 20_000
): Promise<void> {
  await until(
    session,
    `${css} on the page and in place`,
    timeout,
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
}

/**
 * Waits for the element at `css` to be in place and to take a tap: rows take
 * none until an answer that brings or pushes them has settled (`Settling`).
 */
export async function takesTap(
  session: WebSession,
  css: string,
  timeout = 20_000
): Promise<void> {
  await until(
    session,
    `${css} taking a tap`,
    timeout,
    (selector: string) => {
      const node = document.querySelector(selector)
      return node != null && getComputedStyle(node).pointerEvents !== 'none'
    },
    css
  )
  await inPlace(session, css, timeout)
}

/**
 * Waits for a zone's row in Find time zone to take a tap, once the city
 * search of what was typed, which pushes the zones down, has been answered.
 */
export async function zoneReady(
  session: WebSession,
  zone: string
): Promise<void> {
  await gone(session, '[data-testid="zone-loading"]')
  await takesTap(
    session,
    `[aria-label=${JSON.stringify(`Use time zone ${zone}`)}]`
  )
}

/** Waits for something on the page to match `css`. */
export async function present(
  session: WebSession,
  css: string,
  timeout = 20_000
): Promise<void> {
  await until(
    session,
    `${css} on the page`,
    timeout,
    (selector: string) => document.querySelector(selector) != null,
    css
  )
}

/** Waits for nothing on the page to match `css`. */
export async function gone(
  session: WebSession,
  css: string,
  timeout = 20_000
): Promise<void> {
  await until(
    session,
    `${css} gone`,
    timeout,
    (selector: string) => document.querySelector(selector) == null,
    css
  )
}

/** Opens `path` on the stack and waits for `title` as a heading. */
export async function open(
  ctx: E2eContext,
  session: WebSession,
  path: string,
  title?: string
): Promise<void> {
  await session.m.openLink({ link: `${ctx.stack.origin}${path}` })
  if (title == null) return
  await until(
    session,
    `the heading "${title}"`,
    30_000,
    (wanted: string) =>
      [...document.querySelectorAll('[role="heading"],[aria-level]')].some(
        node => node.textContent === wanted
      ),
    title
  )
}

/** Taps the element at `css` where it stands, once it is in place. */
export async function tapStill(
  session: WebSession,
  css: string,
  timeout = 20_000
): Promise<void> {
  await inPlace(session, css, timeout)
  await session.m.tapOn({ css, timeout: 15_000 })
}

/** Scrolls the element at `css` to the middle of the window, and waits there. */
export async function centred(session: WebSession, css: string): Promise<void> {
  await present(session, css)
  await session.m.evalBrowserScript({
    script: `const target = document.querySelector(${scriptLiteral(css)})
      if (target != null) target.scrollIntoView({ block: 'center' })`
  })
  await inPlace(session, css)
}

/** Taps the element at `css` once it is scrolled to the middle of the window. */
export async function tapCss(session: WebSession, css: string): Promise<void> {
  await centred(session, css)
  await session.m.tapOn({ css, timeout: 15_000 })
}

export const labelled = (label: string): string =>
  `[aria-label=${JSON.stringify(label)}]`

/**
 * A selector for the button reading `label` inside `within`, once it is
 * there: the app's own button has no accessible name but its text, which a
 * selector cannot ask for, so the element is marked. Of several, the last,
 * which is drawn over the others.
 */
export async function button(
  session: WebSession,
  within: string,
  label: string
): Promise<string> {
  await until(
    session,
    `the ${label} button in ${within}`,
    30_000,
    (scope: string, wanted: string) => {
      const found = [
        ...document.querySelectorAll(`${scope} [role="button"]`)
      ].filter(node => node.textContent === wanted)
      const last = found[found.length - 1]
      if (last == null) return false
      for (const node of document.querySelectorAll('[data-e2e-button]'))
        node.removeAttribute('data-e2e-button')
      last.setAttribute('data-e2e-button', wanted)
      return true
    },
    within,
    label
  )
  return `[data-e2e-button=${JSON.stringify(label)}]`
}

/** Taps the button reading `label`, once it is in the middle of the window. */
export async function tapButton(
  session: WebSession,
  label: string
): Promise<void> {
  await session.m.evalBrowserScript({
    script: `const target = [...document.querySelectorAll('[role="button"]')]
        .find(node => node.textContent === ${scriptLiteral(label)})
      if (target != null) target.scrollIntoView({ block: 'center' })`
  })
  await session.m.tapOn({ text: label, role: 'button', timeout: 15_000 })
}

/** Whether the button reading `label` is disabled. */
export async function disabled(
  session: WebSession,
  label: string
): Promise<boolean> {
  return await session.web.evaluate((wanted: string) => {
    const node = [...document.querySelectorAll('[role="button"]')].find(
      each => each.textContent === wanted
    )
    if (node == null) throw new Error(`no ${wanted} button`)
    return node.getAttribute('aria-disabled') === 'true'
  }, label)
}

/** Types `text` into the field labelled `label`, replacing what it held. */
export async function fill(
  session: WebSession,
  label: string,
  text: string
): Promise<void> {
  const css = `input${labelled(label)}`
  await tapCss(session, css)
  await session.m.evalBrowserScript({
    script: `const input = document.querySelector(${scriptLiteral(css)}); input.focus(); input.select()`
  })
  await session.m.eraseText()
  await session.m.inputText({ text })
  await until(
    session,
    `${label} reading "${text}"`,
    10_000,
    (selector: string, wanted: string) => {
      const input = document.querySelector(selector)
      return input instanceof HTMLInputElement && input.value === wanted
    },
    css,
    text
  )
}

/**
 * The scene scrolled to its top, so a picture frames its Home and Away rows
 * the same way on every run.
 */
export async function toTop(session: WebSession): Promise<void> {
  await session.m.evalBrowserScript({
    script: `window.scrollTo(0, 0); for (const node of document.querySelectorAll('div')) if (node.scrollTop > 0) node.scrollTop = 0`
  })
  await until(session, 'the scene at its top', 10_000, () =>
    [...document.querySelectorAll('div')].every(node => node.scrollTop <= 0)
  )
  await painted(session)
}

/** The sheet that asks before scoring, or a lineup, of a game with an open side. */
export const GATE = '[data-testid="openSideGate"]'

/** One of the sheet's own choices: its scrim is a Cancel button too. */
export const gateChoice = (label: string): string =>
  `${GATE} ${labelled(label)}`

/** Waits for the sheet to stand where it stays, reading `title`. */
export async function gateUp(
  session: WebSession,
  title: string,
  timeout = 60_000
): Promise<void> {
  await until(
    session,
    `the sheet reading "${title}"`,
    timeout,
    (css: string, wanted: string) => {
      const sheet = document.querySelector(css)
      return sheet != null && String(sheet.textContent).includes(wanted)
    },
    GATE,
    title
  )
  await inPlace(session, GATE)
}

const HERO = '[data-testid="game-hero-actions"]'

/** Taps the hero's button `label` on the game's page. */
export async function tapHero(
  session: WebSession,
  label: string
): Promise<void> {
  await tapStill(session, `${HERO} ${labelled(label)}`, 45_000)
}

/** Waits for the game's page to offer exactly `labels`, as its buttons read. */
export async function heroOffers(
  session: WebSession,
  labels: string[]
): Promise<void> {
  await until(
    session,
    `the hero offering ${labels.join(', ')} alone`,
    45_000,
    (css: string, wanted: string) => {
      const shown = [...document.querySelectorAll(`${css} [role="button"]`)]
        .filter(node => getComputedStyle(node).visibility === 'visible')
        .map(node => node.getAttribute('aria-label'))
      return JSON.stringify(shown) === wanted
    },
    HERO,
    JSON.stringify(labels)
  )
}

/** From the game's page, Score and then Full game scoring, as a person scores. */
export async function tapScoring(session: WebSession): Promise<void> {
  await tapHero(session, 'Score')
  await sees(session, 'Full game scoring')
  await painted(session)
  await tapButton(session, 'Full game scoring')
}

/**
 * The page as `checkMotion` samples it, over the browser's own scripts: a
 * Mason browser has no puppeteer page, so no frame strip either.
 */
export function motionPage(m: {
  evalBrowserScript: (step: { script: string }) => Promise<unknown>
}): MotionPage {
  return {
    evaluate: async script => {
      const reply = (await m.evalBrowserScript({
        script: `return JSON.stringify({ value: (${script}) })`
      })) as { data?: unknown }
      if (typeof reply.data !== 'string')
        throw new Error(`the page answered ${JSON.stringify(reply.data)}`)
      return (JSON.parse(reply.data) as { value?: unknown }).value
    }
  }
}

/**
 * Opens `path` as it loads for a viewer whose system asks for Reduce Motion,
 * a setting the mesh's browsers lack (mason#79). A plain page of the same
 * origin is opened first and its `matchMedia` made to answer yes to that one
 * question; the app's own page is then written into it, so the app has the
 * answer from its first line on. Styles that ask by a media query are not
 * reached; the app has its motion from this answer alone
 * (`useMotionPreference`).
 */
export async function openReduced(
  ctx: E2eContext,
  session: WebSession,
  path: string
): Promise<void> {
  await session.m.openLink({ link: `${ctx.stack.origin}/health` })
  await session.web.evaluate(async (to: string) => {
    const lists = MediaQueryList.prototype
    const real = Object.getOwnPropertyDescriptor(lists, 'matches') as {
      get: (this: MediaQueryList) => boolean
    }
    Object.defineProperty(lists, 'matches', {
      configurable: true,
      get(this: MediaQueryList) {
        return (
          this.media.includes('prefers-reduced-motion') || real.get.call(this)
        )
      }
    })
    const page = await (await fetch(to)).text()
    history.replaceState({}, '', to)
    document.open()
    document.write(page)
    document.close()
  }, path)
}

/** The date `value`, a day of next month, in the scene's date picker. */
export async function chooseDate(
  session: WebSession,
  value: string
): Promise<void> {
  await tapCss(session, '[data-testid="event-schedule-date"]')
  await tapCss(session, labelled('Next month'))
  await tapCss(session, labelled(`Choose ${value}`))
  await tapButton(session, 'Use date')
}

/** 6:30 PM, on the time picker's wheels. */
async function chooseTime(session: WebSession): Promise<void> {
  await tapCss(session, '[data-testid="event-schedule-time"]')
  for (const [column, option, index] of [
    ['hour', 6, 5],
    ['minute', 30, 6],
    ['period', 1, 1]
  ] as const) {
    await session.m.evalBrowserScript({
      script: `document.querySelector('[data-testid="event-time-${column}-wheel"]').scrollTo({top:${index * 44},behavior:'instant'})`
    })
    await session.m.assertVisible({
      id: `event-time-${column}-${option}`,
      timeout: 5000
    })
    await session.m.tapOn({ id: `event-time-${column}-${option}` })
  }
  await tapButton(session, 'Use time')
}

/** The world's one field, from the registry. */
export async function chooseField(
  session: WebSession,
  world: FixtureManifest
): Promise<void> {
  await tapCss(session, labelled('Field: none chosen'))
  await fill(session, 'Search venues', world.ids.venueName)
  await tapCss(
    session,
    `[aria-label^=${JSON.stringify(`${world.ids.venueName},`)}]`
  )
  // The venue has one field, so choosing the venue chooses it.
  await sees(session, `${world.ids.venueName}/Field 1`, 15_000)
}

/** The date, time and field every scenario's game has. */
export async function details(
  session: WebSession,
  world: FixtureManifest
): Promise<void> {
  await chooseDate(session, gameDate())
  await chooseTime(session)
  await chooseField(session, world)
}

/**
 * Opens the side's row in the scene, and waits for its team selector to have
 * slid in and loaded its suggestions, so its rows stay where they are.
 */
export async function openSide(
  session: WebSession,
  rowLabel: string
): Promise<void> {
  await tapCss(session, `[aria-label^=${JSON.stringify(rowLabel)}]`)
  await selectorLoaded(session)
}

/**
 * Waits for the team selector to have slid in and loaded its suggestions: a
 * row takes no tap while they push it.
 */
export async function selectorLoaded(session: WebSession): Promise<void> {
  await until(session, 'the selector open and loaded', 30_000, () => {
    const scene = document.querySelector('[data-testid="team-selector"]')
    return scene != null && !String(scene.textContent).includes('Loading teams')
  })
  await inPlace(session, '[data-testid="team-selector"]')
}

export async function selectorClosed(session: WebSession): Promise<void> {
  await gone(session, '[data-testid="team-selector"]', 15_000)
}

/** The selector's TBD row, which leaves the side open. */
export async function chooseTbd(session: WebSession): Promise<void> {
  await takesTap(session, '[data-testid="team-tbd"]')
  await tapCss(session, '[data-testid="team-tbd"]')
  await selectorClosed(session)
}

/** A team found by name in the selector's search. */
export async function chooseTeam(
  session: WebSession,
  name: string,
  id: string
): Promise<void> {
  await fill(session, 'Search all teams', name)
  // A team already suggested moves when the search is answered.
  await gone(session, '[data-testid="team-suggested"]')
  const row = `[data-testid="team-result-${id}"]`
  await takesTap(session, row)
  await tapCss(session, row)
  await selectorClosed(session)
}

/** Saves the scene, and returns the game it landed on, from the page's address. */
export async function saveToGame(
  session: WebSession,
  notice: string
): Promise<string> {
  await tapButton(session, 'Save')
  await sees(session, notice)
  const path = await session.web.waitFor(() =>
    /^\/games\/[^/]+$/.test(location.pathname) ? location.pathname : ''
  )
  return decodeURIComponent(path.slice('/games/'.length))
}

/** Create Game from the Ravens page with Away left as TBD, through to its game page. */
export async function ravensGameWithAwayTbd(
  ctx: E2eContext,
  session: WebSession,
  world: FixtureManifest,
  shot?: string
): Promise<string> {
  const { ravens, ravensName } = world.ids
  await open(
    ctx,
    session,
    `/groups/team/${encodeURIComponent(ravens)}/create-game`,
    'Create Game'
  )
  await details(session, world)
  await openSide(session, 'Choose Away Team')
  await chooseTbd(session)
  await sees(session, 'Away · Team to be decided')
  expect(await disabled(session, 'Save'), 'Save with Away TBD').equals(false)
  if (shot != null) {
    await toTop(session)
    await session.m.takeScreenshot({ path: ctx.artifact(`${shot}.png`) })
  }
  return await saveToGame(session, `Game scheduled: ${ravensName} vs ${TBD}`)
}
