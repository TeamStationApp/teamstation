/* eslint-disable @typescript-eslint/prefer-nullish-coalescing -- Serialized page callbacks cannot capture Sucrase's generated helper functions. */
import { appendFileSync } from 'node:fs'

import { expect } from 'chai'

import { TeamStationClient } from '../../../../src/common/api'
import type { ScoringAction } from '../../../../src/common/scoring/actions'
import { BASEBALL_GAME_RULES } from '../../../../src/common/scoring/gameRules'
import { newSetup } from '../../../../src/common/scoring/lineup'
import {
  type EventStore,
  ScoringSession
} from '../../../../src/common/scoring/session'
import type { FixtureManifest } from '../../../core/fixtures'
import { eventually } from '../../../core/readback'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { api, type Reply, tokenOf } from '../../../rigs/eventWeb'
import { holding, signedIn, tap, visit } from './divisionWeb'

/**
 * A game between teams of two divisions of one season counts in either
 * team's division, chosen in Game Settings until the first pitch, on the
 * `packed-league` world in a browser at 1280×800, as its league `admin`:
 *
 * 0. S1 and S2 join one season, and an S2 Team 1 vs S1 Team 1 game is filed
 *    in S2 through a game request; each team gets nine players.
 * 1. Game Settings shows Counts in, S2 chosen and S1 offered; choosing S1
 *    moves the game there.
 * 2. Choosing S2 moves it back.
 * 3. A saved swap of home and away asks whether the game follows the new
 *    home team, S1 Team 1, to S1; Move to S1 moves it.
 * 4. One pitch is stored through the API, as the scoring screen posts it.
 * 5. Counts in is read-only, and saying why; the API refuses a move.
 *
 * Every API call the scenario makes is written to `counts-in-api.log`.
 */

const WORLD = 'packed-league'
const SIZE = { width: 1280, height: 800 }
const STEP_MS = 30_000
/** The game's first pitch, inside the season the scenario makes. */
const START = '2027-03-06T18:00:00.000Z'
/** The row's label, in capitals as the form's other labels are. */
const LABEL = 'COUNTS IN'
const LOCKED = 'Counts in can change only before the first pitch.'
const REFUSED =
  'A game can move to another division only before the first pitch'

/** A player of the game, as the scoring lineup takes one. */
interface Player {
  userId: string
  gumboId: number
  shortName: string
  jersey: string
}

/** Where a game counts, as `GET /games/:gameId/division` answers it. */
interface CountsIn {
  divisionId: string | null
  options: Array<{ divisionId: string; name: string; teamId: string }>
  canMove: boolean
  movable: boolean
}

interface Run {
  ctx: HarnessContext
  world: FixtureManifest
  gameId: string
  s1Team: string
  s2Team: string
  players: Record<'S1' | 'S2', Player[]>
  /** The API as the league's admin, each call written to the log. */
  call: (method: string, path: string, body?: unknown) => Promise<Reply>
  /** A line of the log. */
  note: (line: string) => void
}

/** The world, with S1 and S2 in one season and their game filed in S2. */
async function begin(ctx: HarnessContext): Promise<Run> {
  const world = await ctx.fixture(WORLD)
  const { ids } = world
  const file = ctx.artifact('counts-in-api.log')
  const note = (line: string): void => {
    appendFileSync(file, `${line}\n`)
  }
  const call = async (
    method: string,
    path: string,
    body?: unknown
  ): Promise<Reply> => {
    note(
      `$ ${method} /api/v1${path}${body === undefined ? '' : ` ${JSON.stringify(body)}`}`
    )
    const reply = await api(ctx, world.accounts.admin, method, path, body)
    note(`${reply.status} ${JSON.stringify(reply.body)}`)
    return reply
  }

  const season = await call('POST', '/seasons', {
    leagueId: ids.league,
    name: `Counts in ${world.nonce}`,
    startsOn: '2027-03-01',
    endsOn: '2027-06-30',
    timezone: 'UTC',
    idempotencyKey: `counts-in-season-${world.nonce}`
  })
  expect(season.status, 'the season is made').equals(201)
  for (const division of [ids.S1, ids.S2]) {
    const joined = await call('PUT', `/groups/division/${division}`, {
      seasonId: season.body.id
    })
    expect(joined.status, 'the division joins the season').equals(200)
  }
  const request = await call('POST', '/game-requests', {
    sender: { kind: 'division', id: ids.S2 },
    game: {
      homeTeamId: ids.tem_s2t1,
      awayTeamId: ids.tem_s1t1,
      divisionId: ids.S2,
      startAt: START,
      status: 'scheduled'
    },
    idempotencyKey: `counts-in-${world.nonce}`
  })
  expect(request.status, 'the game request').equals(201)
  expect(request.body.status, 'the game is made at once').equals('accepted')
  const gameId: unknown = request.body.gameId
  expect(gameId, 'the game').a('string')

  const players: Record<'S1' | 'S2', Player[]> = { S1: [], S2: [] }
  for (const [division, team] of [
    ['S1', ids.tem_s1t1],
    ['S2', ids.tem_s2t1]
  ] as const)
    for (let n = 1; n <= 9; n++) {
      const made = await call('POST', `/teams/${team}/roster-players`, {
        firstName: `${division} Player`,
        lastName: String(n),
        jersey: String(n),
        positions: [],
        bats: null,
        throws: null
      })
      expect(made.status, `${division} player ${n}`).equals(201)
      expect(made.body.gumboId, `${division} player ${n}`).a('number')
      players[division].push({
        userId: String(made.body.userId),
        gumboId: Number(made.body.gumboId),
        shortName: `${division} ${n}`,
        jersey: String(n)
      })
    }
  return {
    ctx,
    world,
    gameId: gameId as string,
    s1Team: `S1 Team 1 ${world.nonce}`,
    s2Team: `S2 Team 1 ${world.nonce}`,
    players,
    call,
    note
  }
}

/** Where the game counts now, read through the API. */
async function countsIn(run: Run): Promise<CountsIn> {
  const read = await run.call('GET', `/games/${run.gameId}/division`)
  expect(read.status, 'the division answer').equals(200)
  return read.body as CountsIn
}

/** Game Settings of the game, once Counts in has drawn. */
async function openSettings(run: Run, web: WebSession): Promise<void> {
  await visit(run.ctx, web, `/games/${run.gameId}/settings`)
  await shows(web, LABEL)
}

/** Waits until the page shows `text`. */
async function shows(web: WebSession, text: string): Promise<void> {
  await web.page.waitForFunction(
    (wanted: string) => document.body.innerText.includes(wanted),
    { timeout: STEP_MS },
    text
  )
}

/** Each Counts in choice by its division's name: whether chosen, whether it takes a tap. */
async function choices(
  web: WebSession
): Promise<Record<string, { checked: boolean; disabled: boolean }>> {
  return await web.page.evaluate(() => {
    const found: Record<string, { checked: boolean; disabled: boolean }> = {}
    for (const node of Array.from(
      document.querySelectorAll('[role="radio"]')
    )) {
      const named = node.getAttribute('aria-label')
      const label = named === null ? '' : named
      if (!label.startsWith('Counts in ')) continue
      found[label.slice('Counts in '.length)] = {
        checked: node.getAttribute('aria-checked') === 'true',
        disabled: node.getAttribute('aria-disabled') === 'true'
      }
    }
    return found
  })
}

/** Chooses `division` under Counts in, and waits for the form to show it chosen. */
async function choose(web: WebSession, division: string): Promise<void> {
  const css = `[role="radio"][aria-label="Counts in ${division}"]`
  await web.m.tapOn({ css, timeout: STEP_MS })
  await web.page.waitForFunction(
    (selector: string) => {
      const node = document.querySelector(selector)
      return node !== null && node.getAttribute('aria-checked') === 'true'
    },
    { timeout: STEP_MS },
    css
  )
}

/** One called ball, stored as the scoring screen stores a pitch. */
async function pitch(run: Run): Promise<void> {
  const { ctx, world, gameId } = run
  const read = await run.call('GET', `/games/${gameId}`)
  expect(read.status, 'the game').equals(200)
  const home = String(read.body.homeTeamId)
  const away = String(read.body.awayTeamId)
  const playersOf = (team: string): Player[] =>
    team === world.ids.tem_s1t1 ? run.players.S1 : run.players.S2
  const nameOf = (team: string): string =>
    team === world.ids.tem_s1t1 ? run.s1Team : run.s2Team
  const teams = {
    away: { id: away, name: nameOf(away) },
    home: { id: home, name: nameOf(home) }
  }
  const client = new TeamStationClient({
    baseUrl: `${ctx.stack.origin}/api/v1`,
    token: await tokenOf(ctx, world.accounts.admin)
  })
  const store: EventStore = {
    load: async id => {
      run.note(`$ GET /api/v1/games/${id}/events`)
      const loaded = await client.gameEvents(id)
      run.note(`200 ${JSON.stringify(loaded)}`)
      return loaded
    },
    save: async (id, change, handoff) => {
      run.note(
        `$ POST /api/v1/games/${id}/events?answer=edits ${JSON.stringify(change)}`
      )
      const saved = await client.saveGameEvents(id, change, handoff)
      run.note(`200 ${JSON.stringify(saved)}`)
      return saved
    }
  }
  const session = await ScoringSession.open(
    store,
    gameId,
    {
      gamePk: gameId,
      teams,
      setup: newSetup(teams, {
        away: playersOf(away),
        home: playersOf(home)
      }),
      rules: BASEBALL_GAME_RULES
    },
    { setTimer: () => null, clearTimer: () => undefined }
  )
  const ball: ScoringAction = { type: 'pitch', call: 'B' }
  const applied = session.apply(ball)
  expect(
    applied.problems.map(problem => problem.message),
    'the pitch'
  ).deep.equals([])
  await session.flush()
  expect(session.problem, 'the pitch is stored').equals(null)
}

async function moveBeforeFirstPitch(ctx: HarnessContext): Promise<void> {
  // 0. The season, the game in S2 and both teams' players.
  const run = await begin(ctx)
  const { ids } = run.world
  const web = await signedIn(ctx, 'admin', SIZE)

  // 1. Counts in shows both divisions, S2 chosen; choosing S1 moves it.
  await openSettings(run, web)
  await ctx.checkpoint('counts-in-shown', {
    expect: [
      { text: LABEL },
      { text: 'S2' },
      { text: 'S1' },
      { text: 'Swap home and away' }
    ],
    readBack: async () => {
      const answer = await countsIn(run)
      expect(answer.divisionId).equals(ids.S2)
      expect(answer.options.map(option => option.divisionId)).deep.equals([
        ids.S2,
        ids.S1
      ])
      expect(answer).deep.include({ canMove: true, movable: true })
      expect(await choices(web)).deep.equals({
        S2: { checked: true, disabled: false },
        S1: { checked: false, disabled: false }
      })
    }
  })
  await web.m.takeScreenshot(ctx.artifact('counts-in-after.png'))
  await choose(web, 'S1')
  await ctx.checkpoint('counts-in-moved', {
    expect: [{ text: LABEL }, { text: 'S1' }],
    readBack: async () => {
      expect((await countsIn(run)).divisionId).equals(ids.S1)
      expect((await choices(web)).S1.checked).equals(true)
    }
  })

  // 2. And back to S2.
  await choose(web, 'S2')
  await ctx.checkpoint('counts-in-moved-back', {
    expect: [{ text: LABEL }, { text: 'S2' }],
    readBack: async () => {
      expect((await countsIn(run)).divisionId).equals(ids.S2)
      expect((await choices(web)).S2.checked).equals(true)
    }
  })

  // 3. A saved swap asks whether the game follows S1 Team 1 to S1.
  await web.m.tapOn({
    css: '[aria-label="Swap home and away"]',
    timeout: STEP_MS
  })
  await tap(web, 'Save')
  const prompt = `Move this game to ${run.s1Team}'s division too?`
  await shows(web, prompt)
  await ctx.checkpoint('move-prompt', {
    expect: [
      { text: holding(prompt) },
      { text: 'Move to S1' },
      { text: 'Not now' }
    ],
    readBack: async () => {
      const game = await run.call('GET', `/games/${run.gameId}`)
      expect(game.body.homeTeamId, 'the swap is saved').equals(ids.tem_s1t1)
      expect((await countsIn(run)).divisionId).equals(ids.S2)
    }
  })
  await web.m.scrollUntilVisible({
    element: { text: holding(prompt) },
    centerElement: true,
    timeout: STEP_MS
  })
  await web.m.takeScreenshot(ctx.artifact('move-prompt.png'))
  await tap(web, 'Move to S1')
  // The form closes on the game, saying so for a few seconds.
  await shows(
    web,
    `Home and away swapped: ${run.s1Team} vs ${run.s2Team}. Counts in S1.`
  )
  await ctx.checkpoint('moved-with-swap', {
    expect: [{ text: holding(run.s1Team) }, { text: holding(run.s2Team) }],
    readBack: async () => {
      const game = await run.call('GET', `/games/${run.gameId}`)
      expect(game.body.homeTeamId).equals(ids.tem_s1t1)
      expect(game.body.awayTeamId).equals(ids.tem_s2t1)
      expect((await countsIn(run)).divisionId).equals(ids.S1)
    }
  })
  await openSettings(run, web)
  await ctx.checkpoint('counts-in-after-swap', {
    expect: [{ text: LABEL }, { text: 'S1' }],
    readBack: async () => {
      expect(await choices(web)).deep.equals({
        S1: { checked: true, disabled: false },
        S2: { checked: false, disabled: false }
      })
    }
  })

  // 4. The first pitch.
  await pitch(run)

  // 5. Counts in is read-only now, and the API refuses a move.
  await openSettings(run, web)
  await shows(web, LOCKED)
  const refused = await run.call('PUT', `/games/${run.gameId}/division`, {
    divisionId: ids.S2
  })
  expect(refused.status, 'a move after the first pitch').equals(409)
  expect(refused.body.message).equals(REFUSED)
  await ctx.checkpoint('counts-in-locked', {
    expect: [{ text: LABEL }, { text: LOCKED }],
    readBack: async () => {
      await eventually(async () => {
        expect(await countsIn(run)).deep.include({
          divisionId: ids.S1,
          movable: false
        })
      })
      expect(await choices(web)).deep.equals({
        S1: { checked: true, disabled: true },
        S2: { checked: false, disabled: true }
      })
    }
  })
  await web.m.takeScreenshot(ctx.artifact('counts-in-locked.png'))
}

export default defineHarness({
  id: 'schedule/divisions/counts-in',
  title:
    "A game between teams of two divisions counts in either team's division, chosen in Game Settings until the first pitch",
  kind: 'e2e',
  covers: [
    'src/app/screens/GameFormScreen.tsx',
    'src/server/routes/schedule.ts'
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
  minutes: 6,
  guards: [],
  faults: [
    'api-500',
    'not-saved',
    'wrong-data',
    'hidden-element',
    'blank-screen'
  ],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'move-before-first-pitch': moveBeforeFirstPitch
  }
})
