import { readFileSync, writeFileSync } from 'fs'
import { join } from 'path'

import { GAME_SOCKET_PROTOCOL, PROTOCOL_HEADER } from '../../common/gameSocket'
import type { GumboPlay } from '../../common/gumboPlay'
import type { Destination, ScoringAction } from '../../common/scoring/actions'
import {
  importBodyOf,
  type ImportBodyV1,
  type ImportedFromV1
} from '../../common/scoring/importBody'
import {
  baseIds,
  newSetup,
  type Override,
  overrideOf
} from '../../common/scoring/lineup'
import { nextDecision } from '../../common/scoring/rules'
import { ScoringSession } from '../../common/scoring/session'
import {
  type FielderRef,
  type GameState,
  type Position,
  POSITIONS,
  type Side
} from '../../common/scoring/state'
import { asGumboId } from '../../common/userId'
import type { PlayerGameLine } from '../stats/gumboStats'

/**
 * The scorebook game (`stats/fixtures/scorebookGame.json`) stored on a game
 * through import API v1, with the stat lines it should build:
 *
 *   npm run stats-fixture -- --game <id> --url <server> --cookie <ts_session>
 *
 * Its placeholders are mapped onto the game's rosters, each play said again
 * as the actions a scorer takes and played through a `ScoringSession`, and
 * the game sent whole (`PUT /api/import/v1/games/<id>/plays`). The lines it
 * should build are written to `<id>.expected.json`.
 */

/** The outside app the fixture's imports name as their source. */
export const STATS_FIXTURE_SYSTEM = 'statsFixture'

export interface FixtureFile {
  plays: GumboPlay[]
  expected: Array<Omit<PlayerGameLine, 'gumboId'> & { userId: number }>
  finalScore: { away: number; home: number }
}

export interface RosterPlayer {
  userId: string
  gumboId: number | null
  isPlayer: boolean
}

export interface FixtureOptions {
  innings?: number
  noScores?: boolean
  drop?: string
}

export interface MappedFixture {
  plays: GumboPlay[]
  expected: PlayerGameLine[]
  idMap: Map<number, number>
}

/** What the fixture imported: the body sent, and its notes. */
export interface PostedFixture extends MappedFixture {
  body: ImportBodyV1
  /** The plays the import stores. */
  scored: number
  /** What the scoring put right, or the engine refused. */
  notes: string[]
}

/**
 * Map scorebook placeholders 1–10 to away players and 11–19 to home players.
 * Placeholder 20 stays without an id. Dual-roster people are skipped on home.
 */
export function mapScorebookFixture(
  fixture: FixtureFile,
  awayRoster: RosterPlayer[],
  homeRoster: RosterPlayer[],
  teams: { awayTeamId: string; homeTeamId: string },
  options: FixtureOptions = {}
): MappedFixture {
  const awayPlayers = awayRoster
    .filter(row => row.isPlayer)
    .sort((a, b) => asGumboId(a.gumboId) - asGumboId(b.gumboId))
  const awayIds = new Set(awayPlayers.map(row => row.userId))
  const homePlayers = homeRoster
    .filter(row => row.isPlayer && !awayIds.has(row.userId))
    .sort((a, b) => asGumboId(a.gumboId) - asGumboId(b.gumboId))

  if (awayPlayers.length < 10) {
    throw new Error(
      `Away roster needs 10 isPlayer entries, has ${awayPlayers.length}`
    )
  }
  if (homePlayers.length < 9) {
    throw new Error(
      `Home roster needs 9 isPlayer entries after dual-roster skip, has ${homePlayers.length}`
    )
  }

  const idMap = new Map<number, number>()
  for (let i = 0; i < 10; i++)
    idMap.set(i + 1, asGumboId(awayPlayers[i].gumboId))
  for (let i = 0; i < 9; i++)
    idMap.set(i + 11, asGumboId(homePlayers[i].gumboId))

  let plays = structuredClone(fixture.plays)
  if (options.innings != null) {
    plays = plays.filter(
      play =>
        typeof play.about?.inning === 'number' &&
        play.about.inning <= options.innings!
    )
  }
  if (options.noScores === true) {
    for (const play of plays) {
      if (play.result != null) {
        play.result.awayScore = null
        play.result.homeScore = null
      }
    }
  }
  if (options.drop != null) {
    const at = options.drop.lastIndexOf('@')
    if (at < 0) throw new Error(`Bad --drop value: ${options.drop}`)
    const path = options.drop.slice(0, at)
    const index = Number(options.drop.slice(at + 1))
    if (!Number.isInteger(index)) {
      throw new Error(`Bad --drop atBatIndex: ${options.drop}`)
    }
    const play = plays.find(p => p.about?.atBatIndex === index)
    if (play == null) throw new Error(`No play at atBatIndex ${index}`)
    dropPath(play, path)
  }

  remapIds(plays, idMap)

  const expected = fixture.expected
    .filter(line => idMap.has(line.userId))
    .map(({ userId, ...line }) => ({
      ...line,
      gumboId: idMap.get(userId)!,
      teamId:
        line.teamId === 'away'
          ? teams.awayTeamId
          : line.teamId === 'home'
            ? teams.homeTeamId
            : line.teamId
    }))

  return { plays, expected, idMap }
}

function dropPath(root: Record<string, unknown>, path: string): void {
  const parts = path.split('.')
  let cursor: unknown = root
  for (let i = 0; i < parts.length - 1; i++) {
    if (cursor == null || typeof cursor !== 'object' || Array.isArray(cursor)) {
      throw new Error(
        `Cannot drop ${path}: missing ${parts.slice(0, i + 1).join('.')}`
      )
    }
    cursor = (cursor as Record<string, unknown>)[parts[i]]
  }
  if (cursor == null || typeof cursor !== 'object' || Array.isArray(cursor)) {
    throw new Error(`Cannot drop ${path}`)
  }
  Reflect.deleteProperty(cursor, parts[parts.length - 1])
}

function remapIds(plays: GumboPlay[], idMap: Map<number, number>): void {
  const remapPlayer = (player: { id?: number | null } | undefined): void => {
    if (player?.id == null) return
    if (player.id === 20) {
      delete player.id
      return
    }
    const next = idMap.get(player.id)
    if (next != null) player.id = next
  }

  const fields = new Set([
    'batter',
    'pitcher',
    'runner',
    'responsiblePitcher',
    'fielder',
    'player',
    'replacedPlayer'
  ])
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(visit)
      return
    }
    if (value == null || typeof value !== 'object') return
    for (const [key, child] of Object.entries(value)) {
      if (fields.has(key) && child != null && typeof child === 'object')
        remapPlayer(child)
      if (key === 'creditUserId' && typeof child === 'number') {
        ;(value as Record<string, unknown>)[key] = idMap.get(child) ?? null
      } else visit(child)
    }
  }
  visit(plays)
}

export function loadScorebookFixture(): FixtureFile {
  return JSON.parse(
    readFileSync(
      join(__dirname, '../stats/fixtures/scorebookGame.json'),
      'utf8'
    )
  ) as FixtureFile
}

export function parseFixtureArgs(argv: string[]): {
  game: string
  url: string
  cookie: string
  options: FixtureOptions
} {
  let game: string | undefined
  let url: string | undefined
  let cookie: string | undefined
  const options: FixtureOptions = {}
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--game') game = argv[++i]
    else if (arg === '--url') url = argv[++i]
    else if (arg === '--cookie') cookie = argv[++i]
    else if (arg === '--innings') {
      const innings = Number(argv[++i])
      if (!Number.isInteger(innings) || innings < 1) {
        throw new Error('--innings must be a positive integer')
      }
      options.innings = innings
    } else if (arg === '--no-scores') options.noScores = true
    else if (arg === '--drop') options.drop = argv[++i]
  }
  if (game == null || url == null || cookie == null) {
    throw new Error(
      'Usage: stats-fixture --game <id> --url <server> --cookie <ts_session> [--innings n] [--no-scores] [--drop path@index]'
    )
  }
  return { game, url, cookie, options }
}

export async function postStatsFixture(input: {
  game: string
  url: string
  cookie: string
  options?: FixtureOptions
  fixture?: FixtureFile
  fetchImpl?: typeof fetch
  writeExpected?: (path: string, body: string) => void
}): Promise<PostedFixture> {
  const fetchImpl = input.fetchImpl ?? fetch
  const base = input.url.replace(/\/$/, '')
  const headers = {
    cookie: `ts_session=${input.cookie}`,
    'content-type': 'application/json',
    [PROTOCOL_HEADER]: String(GAME_SOCKET_PROTOCOL)
  }

  const gameRes = await fetchImpl(`${base}/api/v1/games/${input.game}`, {
    headers
  })
  if (!gameRes.ok) {
    throw new Error(
      `GET game failed: ${gameRes.status} ${await gameRes.text()}`
    )
  }
  const game = (await gameRes.json()) as {
    homeTeamId: string
    awayTeamId: string
    startAt?: string | null
  }

  const [awayRoster, homeRoster] = await Promise.all([
    fetchRoster(fetchImpl, base, headers, game.awayTeamId),
    fetchRoster(fetchImpl, base, headers, game.homeTeamId)
  ])

  const fixture = input.fixture ?? loadScorebookFixture()
  const mapped = mapScorebookFixture(
    fixture,
    awayRoster,
    homeRoster,
    { awayTeamId: game.awayTeamId, homeTeamId: game.homeTeamId },
    input.options ?? {}
  )

  // A batter the scorebook names with no id is seated as a guest of the
  // game, so the import can name him.
  const unnamed = unnamedBatters(mapped.plays)
  const guests = new Map<string, { gumboId: number; userId: string }>()
  if (unnamed.size > 0) {
    const keys = [...unnamed.keys()]
    const seatRes = await fetchImpl(
      `${base}/api/import/v1/games/${input.game}/people`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          people: keys.map(key => ({
            side: unnamed.get(key)!.side,
            externalId: {
              system: STATS_FIXTURE_SYSTEM,
              kind: 'player',
              id: key
            },
            firstName: unnamed.get(key)!.name
          }))
        })
      }
    )
    if (!seatRes.ok) {
      throw new Error(
        `POST people failed: ${seatRes.status} ${await seatRes.text()}`
      )
    }
    const seated = (
      (await seatRes.json()) as {
        people: Array<{ userId?: string; gumboId?: number; refused?: string }>
      }
    ).people
    keys.forEach((key, i) => {
      const person = seated[i]
      if (person?.userId == null || person.gumboId == null)
        throw new Error(
          `Seating ${unnamed.get(key)!.name} failed: ${person?.refused ?? 'no account'}`
        )
      guests.set(key, { gumboId: person.gumboId, userId: person.userId })
    })
  }

  const userIds = new Map<number, string>()
  for (const row of [...awayRoster, ...homeRoster])
    if (row.gumboId != null) userIds.set(asGumboId(row.gumboId), row.userId)
  const notes: string[] = []
  const { body, plays } = await scorebookImportBody(
    mapped.plays,
    scorebookLineups(
      mapped.idMap,
      { awayTeamId: game.awayTeamId, homeTeamId: game.homeTeamId },
      userIds,
      new Map(
        [...guests].map(([key, guest]) => [
          guest.gumboId,
          { userId: guest.userId, side: unnamed.get(key)!.side }
        ])
      )
    ),
    { system: STATS_FIXTURE_SYSTEM, eventId: input.game },
    {
      gameId: input.game,
      start: game.startAt == null ? new Date() : new Date(game.startAt),
      batterOf: play => {
        const key = unnamedKeyOf(play)
        return key == null ? null : (guests.get(key)?.gumboId ?? null)
      },
      onProblem: note => notes.push(note)
    }
  )
  for (const note of notes) console.warn(`stats-fixture: ${note}`)

  const putRes = await fetchImpl(
    `${base}/api/import/v1/games/${input.game}/plays`,
    { method: 'PUT', headers, body: JSON.stringify(body) }
  )
  if (!putRes.ok) {
    throw new Error(`PUT plays failed: ${putRes.status} ${await putRes.text()}`)
  }

  const outPath = `${input.game}.expected.json`
  const write = input.writeExpected ?? writeFileSync
  write(outPath, JSON.stringify(mapped.expected, null, 2) + '\n')
  return { ...mapped, body, scored: plays.length, notes }
}

/**
 * The key a batter the scorebook names with no id is seated by: his side
 * and his name. None for a play whose batter has an id, or that has none.
 */
function unnamedKeyOf(play: GumboPlay): string | null {
  const batter = play.matchup?.batter as
    { id?: number; fullName?: string } | null | undefined
  if (batter == null || batter.id != null) return null
  const side = play.about.halfInning === 'top' ? 'away' : 'home'
  return `${side}-${(batter.fullName ?? 'unnamed').toLowerCase()}`
}

/** Every batter the scorebook names with no id, by his key. */
function unnamedBatters(
  plays: readonly GumboPlay[]
): Map<string, { side: Side; name: string }> {
  const found = new Map<string, { side: Side; name: string }>()
  for (const play of plays) {
    const key = unnamedKeyOf(play)
    if (key == null || found.has(key)) continue
    const name =
      (play.matchup?.batter as { fullName?: string } | undefined)?.fullName ??
      'Unnamed'
    found.set(key, {
      side: play.about.halfInning === 'top' ? 'away' : 'home',
      name
    })
  }
  return found
}

/**
 * The scorebook's lineups on the game's rosters: the visitors' placeholders
 * 1 to 9 bat in order and 10 pitches; the home side's 12 to 19 bat, then
 * its guests, and 11 pitches.
 */
export function scorebookLineups(
  idMap: ReadonlyMap<number, number>,
  teams: { awayTeamId: string; homeTeamId: string },
  userIds: ReadonlyMap<number, string>,
  guests: ReadonlyMap<number, { userId: string; side: Side }> = new Map()
): ScorebookLineups {
  const ids = (from: number, to: number): number[] =>
    Array.from({ length: to - from + 1 }, (_, i) => idMap.get(from + i)).filter(
      (id): id is number => id != null
    )
  const accounts = new Map(userIds)
  const guestSides = new Map<number, Side>()
  for (const [id, guest] of guests) {
    accounts.set(id, guest.userId)
    guestSides.set(id, guest.side)
  }
  const guestsOf = (side: Side): number[] =>
    [...guestSides].filter(([, at]) => at === side).map(([id]) => id)
  return {
    teams: {
      away: { id: teams.awayTeamId, name: 'Away' },
      home: { id: teams.homeTeamId, name: 'Home' }
    },
    battingOrder: {
      away: [...ids(1, 9), ...guestsOf('away')],
      home: [...ids(12, 19), ...guestsOf('home')]
    },
    pitcher: { away: idMap.get(10)!, home: idMap.get(11)! },
    userIds: accounts,
    guests: guestSides
  }
}

async function fetchRoster(
  fetchImpl: typeof fetch,
  base: string,
  headers: Record<string, string>,
  teamId: string
): Promise<RosterPlayer[]> {
  const res = await fetchImpl(`${base}/api/v1/teams/${teamId}/roster`, {
    headers
  })
  if (!res.ok) {
    throw new Error(`GET roster failed: ${res.status} ${await res.text()}`)
  }
  const rows = (await res.json()) as Array<{
    userId: string
    gumboId: number | null
    isPlayer: boolean
  }>
  return rows.map(row => ({
    userId: row.userId,
    gumboId: row.gumboId,
    isPlayer: row.isPlayer
  }))
}

// ---------------------------------------------------------------------------
// Scoring the scorebook

/**
 * Each scorebook play said again as the actions a scorer takes, played
 * through `ScoringSession` on a clock of its own. Whatever the engine still
 * disagrees with the scorebook about after a play (the outs, the score) is
 * put right with the override a scorer uses for that, so the stored game
 * ends every play where the scorebook does.
 */

/** The game's sides, its players by session id, and their accounts. */
export interface ScorebookLineups {
  teams: Record<Side, { id: string; name: string }>
  /** Each side's batters, in order. */
  battingOrder: Record<Side, number[]>
  /** Each side's starting pitcher. */
  pitcher: Record<Side, number>
  /** Each player's user id, by session id: roster players and guests. */
  userIds: ReadonlyMap<number, string>
  /** The side each guest plays for, by session id. */
  guests?: ReadonlyMap<number, Side>
}

/** Plays that stand for no turn at bat: a score put right, the final score. */
const PLACEHOLDERS = new Set([
  'score_correction',
  'final_score',
  'game_advisory'
])

interface Movement {
  runner: number | null
  start: Destination
  end: Destination
  out: boolean
  eventType: string
}

const BASES: Destination[] = ['1B', '2B', '3B']

function destinationOf(raw: unknown, fallback: Destination): Destination {
  if (raw === 'score') return 'home'
  return raw === '1B' || raw === '2B' || raw === '3B' ? raw : fallback
}

function idOf(raw: unknown): number | null {
  const id = (raw as { id?: unknown } | null | undefined)?.id
  return typeof id === 'number' ? id : null
}

/** The scorebook's runners, each a move from one base to another. */
function movementsOf(play: GumboPlay): Movement[] {
  return (play.runners ?? []).map(raw => {
    const movement = (raw.movement ?? {}) as {
      start?: unknown
      end?: unknown
      isOut?: unknown
    }
    const start = destinationOf(movement.start, 'batter')
    return {
      runner: idOf(raw.details?.runner),
      start,
      end: destinationOf(movement.end, start),
      out: movement.isOut === true,
      eventType:
        typeof raw.details?.eventType === 'string' ? raw.details.eventType : ''
    }
  })
}

/** The base after `base`, where a runner put out was headed. */
function nextBase(base: Destination): Destination {
  const at = ['batter', '1B', '2B', '3B', 'home'].indexOf(base)
  return (['1B', '2B', '3B', 'home', 'home'] as const)[at]
}

/** The runner on `base` now, by session id. */
function runnerOn(state: GameState, base: Destination): number | null {
  const at = BASES.indexOf(base)
  return at < 0 ? null : (baseIds(state)[at] ?? null)
}

/** Where `runner` stands now: a base, or nowhere. */
function baseOf(state: GameState, runner: number): Destination | null {
  const at = baseIds(state).indexOf(runner)
  return at < 0 ? null : BASES[at]
}

const RUNNER_ONLY =
  /^(stolen_base|caught_stealing|balk|wild_pitch|passed_ball|other_out|pickoff)/

/**
 * The import v1 body of a scorebook's plays, scored through a session from
 * `lineups`, its first action at `start` and each one 20 seconds on.
 * `batterOf` names a batter the scorebook gives no id (a guest's session
 * id), or none.
 */
export async function scorebookImportBody(
  plays: readonly GumboPlay[],
  lineups: ScorebookLineups,
  importedFrom: ImportedFromV1,
  options: {
    gameId: string
    start: Date
    batterOf?: (play: GumboPlay) => number | null
    onProblem?: (note: string) => void
  }
): Promise<{ body: ImportBodyV1; plays: GumboPlay[] }> {
  const roster = (
    side: Side
  ): Array<{
    gumboId: number
    shortName: string
  }> => {
    const ids = [
      lineups.pitcher[side],
      ...lineups.battingOrder[side].filter(id => id !== lineups.pitcher[side])
    ]
    for (const [id, guestSide] of lineups.guests ?? [])
      if (guestSide === side && !ids.includes(id)) ids.push(id)
    return ids.map(id => ({ gumboId: id, shortName: `Player ${id}` }))
  }
  const setup = newSetup(lineups.teams, {
    away: roster('away'),
    home: roster('home')
  })
  for (const side of ['away', 'home'] as const) {
    const held = setup.sides[side]
    held.battingOrder = [...lineups.battingOrder[side]]
    held.battingIndex = 0
    const fielders = held.battingOrder.filter(
      id => id !== lineups.pitcher[side]
    )
    for (const [i, position] of POSITIONS.entries())
      held.defense[position] =
        position === 'P' ? lineups.pitcher[side] : (fielders[i - 1] ?? null)
  }

  let clock = options.start.getTime()
  const time = (): string => new Date(clock).toISOString()
  const session = await ScoringSession.open(
    {
      load: async () => ({ plays: [], currentPlay: null }),
      save: async () => {
        throw new Error('The scorebook is scored in memory')
      }
    },
    options.gameId,
    { gamePk: options.gameId, teams: lineups.teams, setup },
    {
      now: () => new Date(clock),
      setTimer: () => null,
      clearTimer: () => undefined
    }
  )
  const problem = options.onProblem ?? (() => undefined)
  /** Takes an action, or drops it when the engine refuses it. */
  const take = (action: ScoringAction): boolean => {
    clock += 20_000
    const problems = session.apply(action, { time: time() }).problems
    if (problems.length === 0) return true
    problem(`${JSON.stringify(action)}: ${problems[0].message}`)
    return false
  }
  const line = (): GameState['liveData']['linescore'] =>
    session.state.liveData.linescore
  /** Whoever plays `position` for the fielding side. */
  const fielderAt = (position: Position): FielderRef => {
    const side = line().isTopInning ? 'home' : 'away'
    return (
      session.state.liveData.boxscore.teams[side].defense[position] ?? position
    )
  }
  /** An override of the fields given, the rest as the game stands. */
  const override = (fields: Partial<Override>): ScoringAction => {
    const { batterIndex: _index, ...now } = overrideOf(session.state)
    const want = { ...now, ...fields }
    return {
      type: 'gameFlow',
      kind: 'override',
      inning: want.inning,
      top: want.top,
      awayScore: want.awayScore,
      homeScore: want.homeScore,
      balls: want.balls,
      strikes: want.strikes,
      outs: want.outs,
      ...(want.batter == null ? {} : { batter: want.batter }),
      ...(want.pitcher == null ? {} : { pitcher: want.pitcher }),
      bases: want.bases
    }
  }

  try {
    for (const play of plays) {
      const type = play.result?.eventType ?? ''
      if (PLACEHOLDERS.has(type)) continue
      const movements = movementsOf(play)
      const runnerOf = (movement: Movement): number | null =>
        movement.runner ?? runnerOn(session.state, movement.start)
      const batter = idOf(play.matchup?.batter) ?? options.batterOf?.(play)
      const pitcher = idOf(play.matchup?.pitcher)

      // The half, the pitcher and the batter the scorebook names.
      const top = play.about.halfInning === 'top'
      if (
        line().currentInning !== play.about.inning ||
        line().isTopInning !== top
      )
        problem(
          `play ${play.about.atBatIndex}: the session is in ${line().currentInning} ${line().isTopInning ? 'top' : 'bottom'}`
        )
      const runnerPlay = batter == null || RUNNER_ONLY.test(type)
      // A new pitcher takes over with a batter's turn not yet begun: one
      // begun stays the pitcher's who began it, as the scorebook charges it.
      const begun =
        (session.state.liveData.plays.currentPlay?.playEvents.length ?? 0) > 0
      if (
        pitcher != null &&
        line().defense.P?.id !== pitcher &&
        !runnerPlay &&
        !begun
      )
        take(override({ pitcher }))
      if (!runnerPlay && line().offense.batter?.id !== batter)
        take(override({ batter }))

      // What runners did before the ball was put in play.
      const before = movements.filter(
        movement =>
          movement.start !== 'batter' &&
          (runnerPlay || RUNNER_ONLY.test(movement.eventType))
      )
      for (const movement of before) {
        const runner = runnerOf(movement)
        if (runner == null) continue
        const kind = movement.eventType
        if (kind.startsWith('stolen_base'))
          take({ type: 'baseRunning', kind: 'steal', runner, to: movement.end })
        else if (kind.startsWith('caught_stealing'))
          take({
            type: 'baseRunning',
            kind: 'caught_stealing',
            runner,
            to: nextBase(movement.start)
          })
        else if (kind.startsWith('pickoff') || kind === 'other_out')
          take({ type: 'baseRunning', kind: 'pickoff', runner })
        else if (
          kind === 'balk' ||
          kind === 'wild_pitch' ||
          kind === 'passed_ball'
        ) {
          // One that moved nobody says nothing an engine can take.
          if (movement.end === movement.start) continue
          // A wild pitch or a passed ball is a pitch's: a ball, then.
          if (kind !== 'balk') take({ type: 'pitch', call: 'B' })
          take({
            type: 'batteryEvent',
            kind,
            advances: [{ runner, to: movement.end }]
          })
        }
      }
      if (runnerPlay) {
        settle(play)
        continue
      }

      // The batter's turn. Each runner is known by where he started.
      const runners = new Map(
        movements.map(movement => [movement, runnerOf(movement)])
      )
      for (const action of batterActions(type, fielderAt)) take(action)
      // A ground ball's batter is thrown out at first.
      if (nextDecision(session.state) === 'batterOut')
        take({
          type: 'runnerMovement',
          runner: batter,
          to: '1B',
          out: true,
          reason: 'Out at First',
          fielders: [fielderAt('SS'), fielderAt('1B')]
        })
      const after = movements
        .filter(movement => !before.includes(movement))
        .sort((a, b) => BASES.indexOf(b.start) - BASES.indexOf(a.start))
      for (const movement of after) {
        if (movement.start === 'batter') continue
        const runner = runners.get(movement)
        if (runner == null) continue
        const at = baseOf(session.state, runner)
        if (movement.out) {
          if (at != null)
            take({
              type: 'runnerMovement',
              runner,
              to: nextBase(movement.start),
              out: true
            })
        } else if (
          at !== movement.end &&
          (at != null || session.state.homeQueue.includes(runner))
        )
          take({ type: 'runnerMovement', runner, to: movement.end })
      }
      // Where the batter ended, when the play leaves it open.
      const batterMove = movements.find(m => m.start === 'batter')
      if (
        nextDecision(session.state) === 'resolveBatter' &&
        batterMove != null &&
        batter != null
      )
        take({
          type: 'runnerMovement',
          runner: batter,
          to: batterMove.out ? '1B' : batterMove.end,
          ...(batterMove.out ? { out: true } : {})
        })
      const decision = nextDecision(session.state)
      if (decision === 'close') take({ type: 'gameFlow', kind: 'closePlay' })
      else if (decision !== 'ready' && decision !== 'awaitingBatter')
        problem(`play ${play.about.atBatIndex}: left at ${decision}`)
      settle(play)
    }
    if (plays.at(-1)?.result?.eventType === 'final_score')
      take({ type: 'gameFlow', kind: 'endGame' })

    const picture = session.picture()
    const scored = [...picture.plays.values()]
    return {
      plays: scored,
      body: importBodyOf(
        [...scored, ...(picture.current == null ? [] : [picture.current])],
        id => {
          const userId = lineups.userIds.get(id)
          if (userId == null) throw new Error(`No account for player ${id}`)
          return userId
        },
        importedFrom,
        lineups.teams
      )
    }
  } finally {
    session.close()
  }

  /** Puts the outs and the score right where the scorebook says otherwise. */
  function settle(play: GumboPlay): void {
    const outs = play.count?.outs
    const want: Partial<Override> = {}
    if (typeof outs === 'number' && outs < 3 && line().outs !== outs)
      want.outs = outs
    const away = play.result.awayScore
    const home = play.result.homeScore
    if (typeof away === 'number' && line().teams.away.runs !== away)
      want.awayScore = away
    if (typeof home === 'number' && line().teams.home.runs !== home)
      want.homeScore = home
    if (Object.keys(want).length > 0) {
      problem(
        `play ${play.about.atBatIndex}: put right ${JSON.stringify(want)}`
      )
      take(override(want))
    }
  }
}

/**
 * A batter's turn as a scorer takes it, by the scorebook's event type: a
 * ground ball to short, a fly ball to center.
 */
function batterActions(
  type: string,
  fielderAt: (position: Position) => FielderRef
): ScoringAction[] {
  const inPlay = (
    eventType: 'single' | 'double' | 'triple' | 'home_run' | 'fielders_choice'
  ): ScoringAction[] => [
    { type: 'ballInPlay', contact: 'swing', fielder: fielderAt('CF') },
    { type: 'result', eventType }
  ]
  switch (type) {
    case 'single':
    case 'double':
    case 'triple':
    case 'home_run':
    case 'fielders_choice':
      return inPlay(type)
    case 'field_error':
      return [
        {
          type: 'ballInPlay',
          contact: 'swing',
          trajectory: 'ground_ball',
          fielder: fielderAt('SS')
        },
        { type: 'result', eventType: 'field_error' },
        {
          type: 'fieldingPlay',
          fielders: [fielderAt('SS')],
          error: fielderAt('SS')
        }
      ]
    case 'fielders_choice_out':
    case 'force_out':
      return inPlay('fielders_choice')
    case 'sac_fly':
      return [
        {
          type: 'ballInPlay',
          contact: 'swing',
          trajectory: 'fly_ball',
          fielder: fielderAt('CF')
        },
        { type: 'result', eventType: 'field_out', outBy: 'catch' }
      ]
    case 'sac_bunt':
      return [
        {
          type: 'ballInPlay',
          contact: 'bunt',
          trajectory: 'ground_ball',
          fielder: fielderAt('3B')
        },
        { type: 'result', eventType: 'field_out', outBy: 'first' }
      ]
    case 'strikeout':
      return [
        { type: 'pitch', call: 'S' },
        { type: 'pitch', call: 'S' },
        { type: 'pitch', call: 'S' }
      ]
    case 'walk':
      return [
        { type: 'pitch', call: 'B' },
        { type: 'pitch', call: 'B' },
        { type: 'pitch', call: 'B' },
        { type: 'pitch', call: 'B' }
      ]
    case 'intent_walk':
    case 'hit_by_pitch':
    case 'catcher_interference':
      return [{ type: 'result', eventType: type }]
    case 'catcher_interf':
      return [{ type: 'result', eventType: 'catcher_interference' }]
    default:
      return [
        {
          type: 'ballInPlay',
          contact: 'swing',
          trajectory: 'ground_ball',
          fielder: fielderAt('SS')
        },
        { type: 'result', eventType: 'field_out', outBy: 'first' }
      ]
  }
}

export async function runFixtureMain(argv: string[]): Promise<void> {
  const args = parseFixtureArgs(argv)
  await postStatsFixture({
    game: args.game,
    url: args.url,
    cookie: args.cookie,
    options: args.options
  })
}

/* c8 ignore start */
if (require.main === module) {
  runFixtureMain(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error)
    process.exit(1)
  })
}
/* c8 ignore stop */
