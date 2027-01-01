import { appendFileSync } from 'node:fs'

import { expect } from 'chai'

import type { GameRulesForGame } from '../../../../src/common/gameRules/forGame'
import {
  GAME_SOCKET_PROTOCOL,
  PROTOCOL_HEADER
} from '../../../../src/common/gameSocket'
import {
  type PitchAction,
  type PitchCall,
  SCORING_FEATURES
} from '../../../../src/common/scoring/actions'
import { SCORING_FEATURE_HEADER } from '../../../../src/common/scoring/teamRecord'
import type { FixtureManifest } from '../../../core/fixtures'
import type { HarnessContext } from '../../../core/spec'
import { clearSignInLimits } from '../../../rigs/coach/coachApp'
import { tokenOf } from '../../../rigs/eventWeb'

/**
 * What the Game Rules scenarios share: the `scoring-game` world on the
 * stack with its scorer (a site administrator who keeps score for the
 * division) and its viewer (a member of the home team) signed in, requests
 * to the stack's API as either, and a scoring session opened the app's way.
 * Every request and its answer, the session's included, goes to one log in
 * the run directory as `$ <METHOD> /api/v1/<path> <body>`, then the status
 * and the JSON answer. Server code loads only inside a scenario.
 */

/** One request the log holds, and its answer. */
export interface Exchange {
  method: string
  path: string
  body: any
  status: number
  answer: any
}

export interface Reply {
  status: number
  body: any
}

export type Person = 'scorer' | 'viewer'

export interface RulesWorld {
  world: FixtureManifest
  league: string
  division: string
  homeTeam: string
  games: string[]
  /** Every request made so far, in order. */
  exchanges: Exchange[]
  /** A request as `who`, naming this checkout's protocol unless `protocol` says otherwise. */
  call: (
    who: Person,
    method: string,
    path: string,
    body?: unknown,
    protocol?: number
  ) => Promise<Reply>
  /** The logging fetch every request goes through, for a client. */
  fetch: typeof fetch
  token: (who: Person) => string
  apiBase: string
}

const ADDRESS = /[^\s"@]+@[^\s"@]+\.[a-z]{2,}/gi

/** The log's text for a value: JSON, with any mail address left out. */
const shown = (value: unknown): string =>
  (typeof value === 'string' ? value : JSON.stringify(value)).replace(
    ADDRESS,
    '<address>'
  )

const parsed = (text: string): unknown => {
  if (text === '') return null
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

/** The path a request names, from `/api/v1` on, with its query. */
const pathOf = (url: string): string => {
  const at = url.indexOf('/api/v1')
  return at < 0 ? url : url.slice(at)
}

/**
 * Seeds this scenario's `scoring-game` world, signs both people in, and
 * logs every request made through it to `log` in the run directory.
 */
export async function rulesWorld(
  ctx: HarnessContext,
  log: string
): Promise<RulesWorld> {
  const file = ctx.artifact(log)
  appendFileSync(file, `# ${ctx.scenarioId} on ${ctx.surface}\n`)
  const world = await ctx.fixture('scoring-game')
  await clearSignInLimits(ctx)
  const tokens: Record<Person, string> = {
    scorer: await tokenOf(ctx, world.accounts.scorer),
    viewer: await tokenOf(ctx, world.accounts.viewer)
  }
  const apiBase = `${ctx.stack.origin.replace(/\/+$/, '')}/api/v1`
  const exchanges: Exchange[] = []
  const logging: typeof fetch = async (input, init) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input.url
    const method = (
      init?.method ?? (input instanceof Request ? input.method : 'GET')
    ).toUpperCase()
    const sent = typeof init?.body === 'string' ? parsed(init.body) : undefined
    appendFileSync(
      file,
      `$ ${method} ${pathOf(url)}${sent === undefined ? '' : ` ${shown(sent)}`}\n`
    )
    const response = await fetch(input, init)
    const answer = parsed(await response.clone().text())
    appendFileSync(file, `${response.status}\n${shown(answer)}\n`)
    exchanges.push({
      method,
      path: pathOf(url),
      body: sent,
      status: response.status,
      answer
    })
    return response
  }
  const ids = world.ids
  const games = (ids.games ?? '').split(',').filter(id => id !== '')
  expect(games, 'scoring-game schedules two games').length(2)
  for (const name of ['league', 'division', 'homeTeam'])
    expect(ids[name], `scoring-game names its ${name}`).a('string')
  return {
    world,
    league: ids.league,
    division: ids.division,
    homeTeam: ids.homeTeam,
    games,
    exchanges,
    apiBase,
    token: who => tokens[who],
    fetch: logging,
    call: async (who, method, path, body, protocol = GAME_SOCKET_PROTOCOL) => {
      const response = await logging(`${apiBase}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${tokens[who]}`,
          [PROTOCOL_HEADER]: String(protocol),
          [SCORING_FEATURE_HEADER]: SCORING_FEATURES,
          ...(body === undefined ? {} : { 'content-type': 'application/json' })
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
      })
      return { status: response.status, body: parsed(await response.text()) }
    }
  }
}

/** Checks a game's rules are iPride's, with `limit` home runs for each team. */
export function expectIpride(
  rules: GameRulesForGame | undefined,
  limit: number,
  what: string
): void {
  expect(rules?.rules.set, `${what}: the set`).equals('ipride')
  expect(rules?.homeRunLimit, `${what}: the limits`).deep.equals({
    home: limit,
    away: limit
  })
}

/**
 * The game's rules and detail read back, checked: its rules answer and its
 * detail are iPride's with `limit` home runs for each team, `locked` is as
 * given, and the detail names the world's two teams (`Hosts …` at home,
 * `Visitors …` away), which a corrupted answer would not.
 */
export async function readBack(
  world: RulesWorld,
  gameId: string,
  want: { limit: number; locked: boolean },
  who: Person = 'scorer'
): Promise<void> {
  const rules = await world.call(who, 'GET', `/games/${gameId}/rules`)
  expect(rules.status, 'the game rules read').equals(200)
  expect(rules.body.locked, 'locked').equals(want.locked)
  expectIpride(rules.body.rules, want.limit, 'the rules read')
  expect(rules.body.summary, 'the rules summary').a('string')
  const game = await world.call(who, 'GET', `/games/${gameId}`)
  expect(game.status, 'the game read').equals(200)
  expectIpride(game.body.rules, want.limit, "the game detail's rules")
  expect(game.body.homeTeamName, 'the home team').match(/^Hosts /)
  expect(game.body.awayTeamName, 'the away team').match(/^Visitors /)
}

/** Sets the league to iPride with a limit of `homeRunLimit`, as its administrator. */
export async function setLeagueLimit(
  world: RulesWorld,
  homeRunLimit: number
): Promise<void> {
  const put = await world.call(
    'scorer',
    'PUT',
    `/groups/league/${world.league}`,
    { gameRules: { set: 'ipride', homeRunLimit } }
  )
  expect(put.status, `the league's limit set to ${homeRunLimit}`).equals(200)
}

export interface RulesSession {
  /** Applies one pitch, `B` a ball. */
  pitch: (call: PitchCall) => void
  /** Takes the last action back. */
  undo: () => void
  /** Saves everything applied, and checks nothing was left unsaved. */
  flush: () => Promise<void>
  /** The rules the session's game folds with now. */
  rules: () => GameRulesForGame | undefined
}

/** A scoring session on the game, read and opened now. */
export async function openSession(
  world: RulesWorld,
  gameId: string
): Promise<RulesSession> {
  const open = await readForSession(world, gameId)
  return await open()
}

/**
 * Reads the game now, the way the app opens one to score: its detail through
 * the client, each side's roster, the starting lineups fielding the positions
 * of the game's rules, and those rules. What it returns opens a session on
 * that read and the plays as they stand then, so one opened after the rules
 * changed still holds the ones it read. Its store reads the game again on
 * every later load, as the app's does, so a rebase after a refusal folds with
 * the rules the game serves then.
 */
export async function readForSession(
  world: RulesWorld,
  gameId: string
): Promise<() => Promise<RulesSession>> {
  const { TeamStationClient } = await import('../../../../src/common/api')
  const { BASEBALL_GAME_RULES } =
    await import('../../../../src/common/gameRules/forGame')
  const { ScoringSession } =
    await import('../../../../src/common/scoring/session')
  const { startingSetup, teamsOf } =
    await import('../../../../src/common/scoring/startingSetup')
  const client = new TeamStationClient({
    baseUrl: world.apiBase,
    token: world.token('scorer'),
    fetch: world.fetch
  })
  const contextOf = async (): Promise<
    Parameters<typeof ScoringSession.open>[2]
  > => {
    const game = await client.game(gameId)
    const [away, home] = await Promise.all([
      client.roster(game.awayTeamId),
      client.roster(game.homeTeamId)
    ])
    const rules = game.rules ?? BASEBALL_GAME_RULES
    return {
      gamePk: gameId,
      teams: teamsOf(game),
      setup: startingSetup(game, away, home, {}, true, rules.rules),
      rules
    }
  }
  const read = await contextOf()
  return async () => {
    let loads = 0
    const session = await ScoringSession.open(
      {
        load: async id => ({
          ...(await client.gameEvents(id)),
          context: loads++ === 0 ? read : await contextOf()
        }),
        save: async (id, change) => await client.saveGameEvents(id, change)
      },
      gameId,
      read,
      { setTimer: () => null, clearTimer: () => undefined }
    )
    return {
      pitch: call => {
        const action: PitchAction = { type: 'pitch', call }
        const problems = session.apply(action).problems
        if (problems.length > 0) throw new Error(problems[0].message)
      },
      undo: () => {
        const problems = session.undo().problems
        if (problems.length > 0) throw new Error(problems[0].message)
      },
      flush: async () => {
        await session.flush()
        expect(session.saveFailure, 'the session saved').equals(null)
        expect(session.pending, 'nothing left unsaved').equals(0)
      },
      rules: () => session.state.gameData.rules
    }
  }
}
