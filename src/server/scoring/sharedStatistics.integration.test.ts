import { randomBytes } from 'node:crypto'

import { expect } from 'chai'
import { Kysely, PostgresDialect, sql, type UpdateObject } from 'kysely'
import { after, afterEach, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import { batterActions, randomFrom } from '../../../tools/dbLoad/scoredGames'
import {
  BASEBALL_GAME_RULES,
  type GameRulesForGame
} from '../../common/gameRules/forGame'
import type {
  GameStatistics,
  StatisticsQuery
} from '../../common/gameStatistics'
import * as commonStatistics from '../../common/gameStatistics'
import { asPostEventsBody, type GumboPlay } from '../../common/gumboPlay'
import { makeId } from '../../common/ids'
import { formatName } from '../../common/names'
import { NO_OVERRIDES } from '../../common/scoreboard'
import type { ScoringAction } from '../../common/scoring/actions'
import { ScoringSession } from '../../common/scoring/session'
import type { GameSetup } from '../../common/scoring/state'
import { withoutNames } from '../../common/scoring/storedNames'
import { userIdOfGumbo } from '../../common/userId'
import { deepFreeze } from '../../test/deepFreeze'
import {
  type Account,
  NAME_KINDS,
  withVersion1Record
} from '../../test/readerNameFixtures'
import {
  asImported,
  AWAY_PLAYERS,
  finalGame,
  HOME_PLAYERS,
  MemoryStore,
  type Player,
  REPLAY_TEAMS,
  replaySetup,
  scored,
  SHORT_FIELDER,
  TEN_FIELDER_RULES
} from '../../test/replayGameFixture'
import {
  addGame,
  addPerson,
  addScorableTeams,
  directStore,
  type Person,
  scoreDirectly,
  scratchDatabase,
  until
} from '../../test/scoreboardKit'
import { closeInto } from '../admin/people'
import type { Database } from '../db/database'
import { REPLAY_SEED, type ReplaySeed, seedReplay } from '../dev/replaySeed'
import { postGamePlays, readPlays } from '../events/postPlays'
import { refreshRadarSpeeds } from '../events/radarSpeeds'
import * as gameRules from '../gameRules/loadGameRules'
import {
  lockGameRules,
  releaseGameRules,
  writeLockedRules
} from '../gameRules/lock'
import * as loop from '../loopTurn'
import * as boardTimelines from '../scoreboard/boardTimeline'
import { logScoreboard } from '../scoreboard/scoreboardLog'
import { type Reader, runSpoken } from '../users/readerNames'
import {
  directStatistics,
  gameStatistics,
  playbackBoard,
  playbackLine
} from './gameStatistics'
import * as historical from './historicalStatistics'
import { keptReplays, type Lane } from './keptReplays'
import * as lineTimelines from './lineTimeline'
import * as openRow from './openRow'
import * as readerBoxesModule from './readerBoxes'
import { playbackBuilds } from './sharedStatistics'

type Db = Kysely<Database>

const strike: ScoringAction = { type: 'pitch', call: 'C' }
const ball: ScoringAction = { type: 'pitch', call: 'B' }
const close: ScoringAction = { type: 'gameFlow', kind: 'closePlay' }
const strikeout: ScoringAction[] = [strike, strike, strike, close]

/** What a build with a coach's names asked when it replayed every play. */
const QUERIES_OF_A_BUILD = 76

describe('one playback build for a game’s viewers', function () {
  this.timeout(600000)
  let db: Db
  let url: string
  let drop: () => Promise<void>
  let seed: ReplaySeed
  let setup: GameSetup
  /** Each player of the two replay teams, by his gumbo id. */
  const players = new Map<number, Player & { home: boolean; userId: string }>()
  let homeCoach: Reader
  let awayCoach: Reader
  let himself: Reader
  let himselfId: number
  let stranger: Reader
  let admin: Reader
  const nobody = undefined

  const readerOf = (person: Person, isAdmin = false): Reader => ({
    userId: person.userId,
    isAdmin
  })
  const coaches = async (reader: Reader, teamId: string): Promise<void> => {
    await db
      .insertInto('scope_roles')
      .values({
        id: makeId('scopeRole'),
        user_id: reader.userId,
        scope_type: 'team',
        scope_id: teamId,
        role: 'coach'
      })
      .execute()
  }
  const idNamed = (last: string): number =>
    [...players].find(([, player]) => player.last === last)![0]
  /** The account of a player of the two replay teams. */
  const accountOf = (id: number): string => players.get(id)!.userId
  const setFormat = async (
    teamId: string,
    format: string | null
  ): Promise<void> => {
    await db
      .updateTable('teams')
      .set({ player_name_privacy: format })
      .where('id', '=', teamId)
      .execute()
  }

  /** Takes a player out of a game, as rejecting the add of him does. */
  const withdraw = async (
    gameId: string,
    userId: string,
    { side, label }: { side: 'away' | 'home'; label: string }
  ): Promise<void> => {
    const request = `grq_${makeId('scopeRole').slice(4)}`
    await db
      .insertInto('group_requests')
      .values({
        id: request,
        kind: 'playerAdd',
        sender_id: stranger.userId,
        sender_scope_type: 'team',
        sender_scope_id: REPLAY_TEAMS[side].id,
        terms: JSON.stringify({ kind: 'playerAdd', mode: 'pool' }),
        status: 'declined',
        sent_at: new Date(),
        expires_at: new Date(Date.now() + 86_400_000),
        initiating_team_id: REPLAY_TEAMS[side].id
      })
      .execute()
    await db
      .insertInto('game_withdrawn_players')
      .values({
        game_id: gameId,
        user_id: userId,
        side,
        request_id: request,
        label
      })
      .execute()
  }

  // ---- Reading ----

  const shared = async (
    gameId: string,
    reader: Reader | undefined,
    query: StatisticsQuery = {},
    from: Db = db
  ): Promise<GameStatistics> =>
    await gameStatistics(from, gameId, query, { reader })
  const direct = async (
    gameId: string,
    reader: Reader | undefined,
    query: StatisticsQuery = {}
  ): Promise<GameStatistics> =>
    await directStatistics(db, gameId, query, { reader })
  /** The two answers are the same bytes; it gives the shared one's. */
  const sameAsDirect = async (
    gameId: string,
    reader: Reader | undefined,
    query: StatisticsQuery = {},
    which = ''
  ): Promise<string> => {
    const answer = await shared(gameId, reader, query)
    const today = await direct(gameId, reader, query)
    const text = JSON.stringify(answer)
    if (text !== JSON.stringify(today)) {
      expect(answer, which).deep.equals(today)
      throw new Error(`${which}: the keys come in another order`)
    }
    return text
  }
  /** Moves the game with a write that changes nothing in it. */
  const cool = async (gameId: string): Promise<void> => {
    await db
      .updateTable('games')
      .set({ updated_at: new Date() })
      .where('id', '=', gameId)
      .execute()
  }

  // ---- Watching ----

  const restores: Array<() => void> = []
  /** Puts `make(real)` in a module's place, as its importers reach it. */
  const wrap = <M extends object, K extends keyof M>(
    module: M,
    key: K,
    make: (real: M[K]) => M[K]
  ): void => {
    const real = module[key]
    Object.assign(module, { [key]: make(real) })
    restores.push(() => Object.assign(module, { [key]: real }))
  }
  const unwrap = (): void => {
    for (const restore of restores.splice(0).reverse()) restore()
  }
  /** Counts the shared builds begun from here; a direct read makes none. */
  const countBuilds = (
    each: (count: number) => Promise<void> = async () => undefined
  ): { count: number } => {
    const builds = { count: 0 }
    wrap(lineTimelines, 'readLineTimeline', real => async (trx, gameId) => {
      const read = await real(trx, gameId)
      await each(++builds.count)
      return read
    })
    return builds
  }

  // ---- Games ----

  const newGame = async (
    teams: { home: { id: string }; away: { id: string } } = REPLAY_TEAMS
  ): Promise<string> =>
    await addGame(db, {
      homeTeamId: teams.home.id,
      awayTeamId: teams.away.id,
      startAt: new Date('2026-05-01T18:00:00Z')
    })
  const score = async (
    gameId: string,
    ...actions: ScoringAction[]
  ): Promise<void> => {
    await scoreDirectly(db, gameId, { teams: REPLAY_TEAMS, setup }, actions)
  }
  const importPlays = async (
    gameId: string,
    plays: GumboPlay[]
  ): Promise<void> => {
    await postGamePlays(
      db,
      gameId,
      asPostEventsBody({
        plays: plays.map(play => withoutNames(play)),
        mode: 'replace',
        source: { system: 'importer' }
      })
    )
  }
  /** Imported plays, some of which a game has any number of. */
  let importable: GumboPlay[]
  const imported = async (count = 6): Promise<string> => {
    const gameId = await newGame()
    await importPlays(
      gameId,
      Array.from({ length: count }, (_, atBatIndex) => {
        const play = structuredClone(importable[atBatIndex % 6])
        return { ...play, about: { ...play.about, atBatIndex } }
      })
    )
    return gameId
  }
  /**
   * Plays the server makes no records of, because one of them names nobody:
   * only the game's `event_players` say whom each player plays for.
   */
  const outcomesOnly = async (): Promise<string> => {
    const gameId = await newGame()
    await importPlays(
      gameId,
      importable
        .slice(0, 6)
        .map(({ about, result, matchup }, index) =>
          index < 5 ? { about, result, matchup } : { about, result }
        )
    )
    for (const row of await readPlays(db, gameId))
      expect(row.gumbo).not.have.property('teamStation')
    return gameId
  }

  before(async () => {
    ;({ db, url, drop } = await scratchDatabase('shared_statistics'))
    seed = await seedReplay(db, { password: randomBytes(20).toString('hex') })
    const rows = await db
      .selectFrom('users')
      .innerJoin('gumbo_ids', 'gumbo_ids.user_id', 'users.id')
      .innerJoin('memberships', 'memberships.user_id', 'users.id')
      .select([
        'gumbo_ids.gumbo_id',
        'gumbo_ids.user_id',
        'users.first_name',
        'users.last_name',
        'memberships.team_id'
      ])
      .where('is_player', '=', true)
      .execute()
    for (const row of rows) {
      const home = row.team_id === REPLAY_TEAMS.home.id
      const player = (home ? HOME_PLAYERS : AWAY_PLAYERS).find(
        one => one.first === row.first_name && one.last === row.last_name
      )
      if (player != null)
        players.set(Number(row.gumbo_id), {
          ...player,
          home,
          userId: row.user_id
        })
    }
    const idOf = (player: Player): number => idNamed(player.last)
    setup = replaySetup(idOf)
    importable = (await finalGame(setup)).plays.map(asImported)
    homeCoach = readerOf(await addPerson(db, 'home-coach'))
    awayCoach = readerOf(await addPerson(db, 'away-coach'))
    stranger = readerOf(await addPerson(db, 'stranger'))
    admin = readerOf(await addPerson(db, 'admin', { isAdmin: true }), true)
    himselfId = idNamed('Betts')
    himself = { userId: accountOf(himselfId), isAdmin: false }
    await coaches(homeCoach, REPLAY_TEAMS.home.id)
    await coaches(awayCoach, REPLAY_TEAMS.away.id)
    // The league's format reaches the teams it manages.
    await db
      .updateTable('teams')
      .set({ league_id: REPLAY_SEED.leagueId })
      .where('id', 'in', [REPLAY_TEAMS.home.id, REPLAY_TEAMS.away.id])
      .execute()
  })
  afterEach(unwrap)
  after(async () => {
    await drop?.()
  })

  describe('each reader’s own names', () => {
    const fullOf = (id: number): string => {
      const { first, last } = players.get(id)!
      return `${first} ${last}`
    }
    const everyone = (): number[] => [...players.keys()]
    const side = (home: boolean): number[] =>
      everyone().filter(id => players.get(id)!.home === home)
    /** Whom an answer names in full, anywhere in `part` of it. */
    const namedIn = (part: unknown): string[] => {
      const text = JSON.stringify(part)
      return everyone()
        .map(fullOf)
        .filter(name => text.includes(name))
        .sort()
    }
    const readers = (): Array<[string, Reader | undefined, number[]]> => [
      ['the home coach', homeCoach, side(true)],
      ['the away coach', awayCoach, side(false)],
      ['a player', himself, [himselfId]],
      ['a site admin', admin, everyone()],
      ['a stranger', stranger, []],
      ['nobody', nobody, []]
    ]

    /** The answer names in full whom `ids` lists, and nobody else. */
    const expectNames = (answer: GameStatistics, ids: number[]): void => {
      const { readerNames, ...rest } = answer
      const named = Object.entries(readerNames ?? {})
      for (const [id, name] of named) {
        expect(ids).include(Number(id))
        expect(name).equals(fullOf(Number(id)))
      }
      expect(named.length > 0).equals(ids.length > 0)
      if (ids.length === 0) expect(answer).not.have.property('readerNames')
      expect(namedIn(rest.source)).deep.equals([])
      expect(namedIn([rest.board, rest.line])).deep.equals([])
      const allowed = ids.map(fullOf)
      let boxes = 0
      for (const box of [answer.initial, ...answer.boxes.map(one => one.box)]) {
        const names = namedIn(box)
        for (const name of names) expect(allowed).include(name)
        // Every row of a player he may read is in full.
        for (const { away, home } of box == null ? [] : [box])
          for (const row of [
            ...away.batting,
            ...away.pitching,
            ...home.batting,
            ...home.pitching
          ])
            expect(row.name === fullOf(row.id)).equals(ids.includes(row.id))
        boxes += names.length
      }
      expect(boxes > 0).equals(ids.length > 0)
    }

    it('gives each his names and nobody else’s, whoever warmed the build', async () => {
      const gameId = seed.games.final
      for (const list of [readers(), readers().reverse()]) {
        await cool(gameId)
        const builds = countBuilds()
        for (const [who, reader, ids] of list) {
          const answer = await shared(gameId, reader)
          expectNames(answer, ids)
          console.log(
            `${who}: ${Object.keys(answer.readerNames ?? {}).length} in full; last box ${[
              ...new Set(
                answer.boxes
                  .at(-1)!
                  .box!.home.batting.slice(0, 2)
                  .map(row => row.name)
              )
            ].join(', ')}`
          )
          // Nothing private is in what is kept, after any of them.
          expect(namedIn(playbackBuilds.kept(gameId))).deep.equals([])
        }
        expect(builds.count).equals(1)
        unwrap()
      }
    })

    it('answers a coach whose role has ended as the public, with no new build', async () => {
      const gameId = seed.games.final
      expectNames(await shared(gameId, homeCoach), side(true))
      const kept = playbackBuilds.kept(gameId)
      try {
        await db
          .deleteFrom('scope_roles')
          .where('user_id', '=', homeCoach.userId)
          .execute()
        expectNames(await sharedAndDirect(gameId, homeCoach), [])
      } finally {
        await coaches(homeCoach, REPLAY_TEAMS.home.id)
      }
      expectNames(await shared(gameId, homeCoach), side(true))
      expect(playbackBuilds.kept(gameId)).equals(kept)
    })
    const sharedAndDirect = async (
      gameId: string,
      reader: Reader | undefined
    ): Promise<GameStatistics> =>
      JSON.parse(await sameAsDirect(gameId, reader)) as GameStatistics

    it('gives a model no surname, and neither reads a build for it nor leaves one', async () => {
      const gameId = await newGame()
      await score(gameId, ...strikeout, strike)
      // A format that shows everybody's surname to the public.
      await setFormat(REPLAY_TEAMS.home.id, 'initialLast')
      const surnames = (answer: unknown): string[] =>
        HOME_PLAYERS.map(player => player.last).filter(last =>
          JSON.stringify(answer).includes(last)
        )
      try {
        const spoken = async (): Promise<GameStatistics> =>
          await runSpoken(async () => await shared(gameId, homeCoach))
        const cold = await spoken()
        expect(surnames(cold)).deep.equals([])
        expect(cold).not.have.property('readerNames')
        expect(playbackBuilds.kept(gameId)).equals(undefined)
        expect(surnames(await shared(gameId, nobody)).length).greaterThan(5)
        const kept = playbackBuilds.kept(gameId)
        expect(await spoken()).deep.equals(cold)
        expect(playbackBuilds.kept(gameId)).equals(kept)
      } finally {
        await setFormat(REPLAY_TEAMS.home.id, null)
      }
    })
  })

  describe('never an old entry', () => {
    /** One input of the answer: the game it is in, and writes that move it. */
    interface Case {
      input: string
      game: () => Promise<string>
      /** Makes the change; `turn` 1 makes another than 0. */
      write: (gameId: string, turn: number) => Promise<unknown>
      /** Puts back what another game reads too. */
      undo?: () => Promise<unknown>
    }
    const native = async (): Promise<string> => {
      const gameId = await newGame()
      await score(gameId, ...strikeout, strike)
      return gameId
    }
    const beforeFirstPitch = async (): Promise<string> => {
      const gameId = await newGame()
      await score(gameId, {
        type: 'lineup',
        kind: 'substitute',
        side: 'away',
        player: idNamed('Stanton'),
        replaces: idNamed('Judge')
      })
      return gameId
    }
    const setGame = async (
      gameId: string,
      values: UpdateObject<Database, 'games'>
    ): Promise<void> => {
      await db
        .updateTable('games')
        .set(values)
        .where('id', '=', gameId)
        .execute()
    }
    const setUser = async (
      id: number,
      values: { first_name: string; last_name: string }
    ): Promise<void> => {
      await db
        .updateTable('users')
        .set(values)
        .where('id', '=', accountOf(id))
        .execute()
    }
    const leagueRules = async (rules: unknown): Promise<void> => {
      await db
        .updateTable('leagues')
        .set({ game_rules: rules == null ? null : JSON.stringify(rules) })
        .where('id', '=', REPLAY_SEED.leagueId)
        .execute()
    }
    /** Every version the scoreboard log has been given. */
    let logged = 0

    const CASES: Case[] = [
      {
        input: 'a new play',
        game: native,
        // The at-bat has a strike at first, and a ball after a new play.
        write: async (gameId, turn) => {
          await score(
            gameId,
            ...(turn === 0 ? [strike, strike, close] : strikeout),
            ball
          )
        }
      },
      {
        input: 'a corrected earlier play',
        game: imported,
        write: async (gameId, turn) => {
          const plays = (await readPlays(db, gameId)).map(row =>
            structuredClone(row.gumbo as GumboPlay)
          )
          plays[1].result.awayScore = 5 + turn
          await setGame(gameId, { status: 'inProgress' })
          await importPlays(gameId, plays)
        }
      },
      {
        input: 'an undone play',
        game: imported,
        write: async gameId => {
          await db
            .deleteFrom('events')
            .where('id', '=', (await readPlays(db, gameId)).at(-1)!.id)
            .execute()
        }
      },
      {
        input: 'the at-bat in progress',
        game: native,
        write: async gameId => {
          await score(gameId, ball)
        }
      },
      {
        input: 'the pregame lineups',
        game: beforeFirstPitch,
        write: async (gameId, turn) => {
          const [side, player, replaces] = (
            [
              ['away', 'Gil', 'Soto'],
              ['home', 'Phillips', 'Pell']
            ] as const
          )[turn]
          await score(gameId, {
            type: 'lineup',
            kind: 'substitute',
            side,
            player: idNamed(player),
            replaces: idNamed(replaces)
          })
        }
      },
      {
        input: 'its start',
        game: async () => {
          const gameId = await newGame()
          await importPlays(
            gameId,
            importable.slice(0, 3).map(play => ({
              ...play,
              about: { ...play.about, startTime: undefined, endTime: undefined }
            }))
          )
          return gameId
        },
        write: async (gameId, turn) => {
          await setGame(gameId, {
            start_at: new Date(`2026-05-0${turn + 2}T18:00:00Z`)
          })
        }
      },
      {
        input: 'its sides',
        game: imported,
        write: async (gameId, turn) => {
          await setGame(gameId, {
            home_team_id: REPLAY_TEAMS[turn === 0 ? 'away' : 'home'].id,
            away_team_id: REPLAY_TEAMS[turn === 0 ? 'home' : 'away'].id
          })
        }
      },
      {
        input: 'its play generation',
        game: native,
        write: async (gameId, turn) => {
          await setGame(gameId, { play_generation: 90 + turn })
        }
      },
      {
        input: 'the scoreboard log',
        game: native,
        write: async (gameId, turn) => {
          await logScoreboard(db, {
            gameId,
            version: ++logged,
            at: Date.now(),
            cause: 'dashboard',
            actorId: null,
            publisher: undefined,
            overrides:
              turn === 0
                ? {
                    ...NO_OVERRIDES,
                    overrideCountEnabled: true,
                    overrideCount: { balls: 3, strikes: 2, outs: 1 }
                  }
                : NO_OVERRIDES
          })
        }
      },
      {
        input: 'a late exit reading, logged under an older version',
        game: async () => {
          const gameId = await native()
          await logScoreboard(db, {
            gameId,
            version: 1000,
            at: Date.now(),
            cause: 'publisher',
            actorId: null,
            publisher: { state: { balls: 2 }, receivedAt: Date.now() },
            overrides: NO_OVERRIDES
          })
          return gameId
        },
        write: async (gameId, turn) => {
          await logScoreboard(db, {
            gameId,
            version: 500 + turn,
            at: Date.now(),
            cause: 'publisher',
            actorId: null,
            publisher: { state: { balls: 2 }, receivedAt: Date.now() },
            radar: { exitVelocity: 71 + turn },
            overrides: NO_OVERRIDES
          })
        }
      },
      {
        input: 'a reset of the board',
        game: async () => {
          const gameId = await native()
          await logScoreboard(db, {
            gameId,
            version: 1,
            at: Date.now(),
            cause: 'publisher',
            actorId: null,
            publisher: {
              state: { balls: 3, strikes: 1 },
              receivedAt: Date.now()
            },
            overrides: NO_OVERRIDES
          })
          return gameId
        },
        write: async (gameId, turn) => {
          await logScoreboard(db, {
            gameId,
            version: 2 + turn,
            at: Date.now(),
            cause: turn === 0 ? 'reset' : 'publisher',
            actorId: null,
            publisher:
              turn === 0
                ? undefined
                : { state: { balls: 1 }, receivedAt: Date.now() },
            overrides: NO_OVERRIDES
          })
        }
      },
      {
        input: 'a team’s name',
        game: native,
        write: async (_, turn) => {
          await db
            .updateTable('teams')
            .set({ name: `Renamed Pines ${turn}` })
            .where('id', '=', REPLAY_TEAMS.home.id)
            .execute()
        },
        undo: async () => {
          await db
            .updateTable('teams')
            .set({ name: REPLAY_TEAMS.home.name })
            .where('id', '=', REPLAY_TEAMS.home.id)
            .execute()
        }
      },
      {
        input: 'a player’s name',
        game: native,
        write: async (_, turn) => {
          await setUser(idNamed('Glasnow'), {
            first_name: `Walker${turn}`,
            last_name: 'Buehler'
          })
        },
        undo: async () => {
          await setUser(idNamed('Glasnow'), {
            first_name: 'Tyler',
            last_name: 'Glasnow'
          })
        }
      },
      {
        input: 'a name format of the league',
        game: native,
        write: async (_, turn) => {
          await db
            .updateTable('leagues')
            .set({ player_name_privacy: turn === 0 ? 'initials' : null })
            .where('id', '=', REPLAY_SEED.leagueId)
            .execute()
        }
      },
      {
        input: 'a rejected add',
        game: native,
        write: async (gameId, turn) => {
          await withdraw(
            gameId,
            accountOf(idNamed(turn === 0 ? 'Rizzo' : 'Bader')),
            { side: 'away', label: `Harbor Hawks Player ${turn + 1}` }
          )
        }
      },
      {
        input: 'rules an administrator applies again',
        game: async () => await tenFielders(),
        write: async (gameId, turn) => {
          await writeLockedRules(
            db,
            gameId,
            turn === 0 ? BASEBALL_GAME_RULES : TEN_FIELDER_RULES
          )
        }
      },
      {
        input: 'a league’s rules, before the first pitch of a game',
        game: beforeFirstPitch,
        write: async (_, turn) => {
          await leagueRules(turn === 0 ? { preset: 'ipride.C' } : null)
        }
      },
      {
        input: 'a league’s rules, over an imported game never locked',
        game: async () => {
          const gameId = await newGame()
          const [batter, sub] = [idNamed('Soto'), idNamed('Stanton')]
          const { matchup, about } = importable[0]
          // He comes in at one strike and strikes out: charged to whom he
          // replaced only where two strikes are an out.
          await importPlays(gameId, [
            {
              about,
              count: { outs: 1 },
              result: { eventType: 'strikeout', awayScore: 0, homeScore: 0 },
              matchup: { ...matchup, batter: { id: sub } },
              runners: [
                {
                  details: { runner: { id: sub }, eventType: 'strikeout' },
                  movement: { start: null, end: null, isOut: true }
                }
              ],
              playEvents: [
                {
                  index: 0,
                  isPitch: true,
                  details: { call: { code: 'C' }, code: 'C' },
                  count: { balls: 0, strikes: 1, outs: 0 }
                },
                {
                  index: 1,
                  isPitch: false,
                  details: {
                    code: 'offensive_substitution',
                    eventType: 'offensive_substitution'
                  },
                  player: { id: sub },
                  replacedPlayer: { id: batter },
                  count: { balls: 0, strikes: 1, outs: 0 }
                },
                {
                  index: 2,
                  isPitch: true,
                  details: { call: { code: 'S' }, code: 'S' },
                  count: { balls: 0, strikes: 2, outs: 0 }
                }
              ]
            } as unknown as GumboPlay
          ])
          // As a game imported before games kept their rules is.
          await releaseGameRules(db, gameId)
          return gameId
        },
        write: async (_, turn) => {
          await leagueRules(
            turn === 0 ? { overrides: { strikesForOut: 2 } } : null
          )
        }
      },
      {
        input: 'the team a game’s players row holds',
        game: async () => {
          await setFormat(REPLAY_TEAMS.home.id, 'initials')
          return await outcomesOnly()
        },
        write: async (gameId, turn) => {
          const written = await db
            .updateTable('event_players')
            .set({ team_id: REPLAY_TEAMS[turn === 0 ? 'home' : 'away'].id })
            .where('gumbo_id', '=', idNamed('Soto'))
            .where('event_id', 'in', eb =>
              eb.selectFrom('events').select('id').where('gameId', '=', gameId)
            )
            .executeTakeFirst()
          expect(Number(written.numUpdatedRows)).greaterThan(0)
        },
        undo: async () => {
          await setFormat(REPLAY_TEAMS.home.id, null)
        }
      }
    ]
    for (const { input, game, write, undo } of CASES)
      it(`builds again after ${input}`, async () => {
        const gameId = await game()
        try {
          for (const [turn, [warmer, reader]] of [
            [nobody, homeCoach] as const,
            [awayCoach, nobody] as const
          ].entries()) {
            // Warmed by one reader, then read by another before and after.
            await shared(gameId, warmer)
            const earlier = await sameAsDirect(gameId, reader, {}, 'before')
            const kept = playbackBuilds.kept(gameId)
            expect(await sameAsDirect(gameId, reader)).equals(earlier)
            expect(playbackBuilds.kept(gameId)).equals(kept)
            await write(gameId, turn)
            const later = await sameAsDirect(gameId, reader, {}, 'after')
            expect(later === earlier, 'the answer moved').equals(false)
            expect(playbackBuilds.kept(gameId)).not.equals(kept)
          }
        } finally {
          await undo?.()
        }
      })

    it('builds again after a merge of two accounts', async () => {
      const world = await addScorableTeams(db, { home: 'Owls', away: 'Herons' })
      const gameId = await newGame(world.teams)
      await scoreDirectly(db, gameId, world, [...strikeout, strike])
      for (const [turn, reader] of [nobody, admin].entries()) {
        const into = await addPerson(db, `Survivor ${turn} Ruth`)
        await shared(gameId, turn === 0 ? admin : nobody)
        const earlier = await sameAsDirect(gameId, reader, {}, 'before')
        const batter = world.setup.sides.away.battingOrder[turn]
        const merge = await closeInto(db, userIdOfGumbo(batter), into.userId)
        expect(merge.closed).equals(true)
        const later = await sameAsDirect(gameId, reader, {}, 'after')
        expect(later).not.equals(earlier)
        expect(later).include(String(into.gumboId))
        expect(later).not.include(`"id":${batter},`)
      }
    })
  })

  /** A game scored and locked under ten fielders, its catch at short field. */
  const tenFielders = async (): Promise<string> => {
    const ten = replaySetup(
      player => idNamed(player.last),
      TEN_FIELDER_RULES.rules
    )
    const fielder = idNamed(SHORT_FIELDER.last)
    ten.sides.home.battingOrder.push(fielder)
    ten.sides.home.defense.SF = fielder
    const game = await scored(
      [
        {
          type: 'ballInPlay',
          contact: 'swing',
          launchAngle: 30,
          location: { x: 6, z: -70 },
          fielder
        },
        { type: 'result', eventType: 'field_out', outBy: 'catch' },
        close
      ],
      ten,
      new MemoryStore(),
      TEN_FIELDER_RULES
    )
    const gameId = await newGame()
    await storeUnder(gameId, game.plays, TEN_FIELDER_RULES)
    return gameId
  }
  /** Posts a scorer's plays to a game whose own rules are `rules`' preset. */
  const storeUnder = async (
    gameId: string,
    plays: GumboPlay[],
    rules: GameRulesForGame
  ): Promise<void> => {
    await writeLockedRules(db, gameId, rules)
    await postGamePlays(
      db,
      gameId,
      asPostEventsBody({
        plays: plays.map(play => withoutNames(play)),
        mode: 'live',
        source: { system: 'teamstation' }
      }),
      undefined,
      undefined,
      { answer: 'all' }
    )
  }

  describe('one build, and what a hit costs', () => {
    let pool: Pool
    let narrow: Db
    /** The statements sent through `narrow`, in order. */
    let sent: string[]
    const used = (): number => pool.totalCount - pool.idleCount
    /** Every read asked for has checked, but for the `building` that hold on. */
    const allWaiting = async (building: number): Promise<void> => {
      let quiet = 0
      await until(`${building} connections in use`, () => {
        quiet = used() === building && pool.waitingCount === 0 ? quiet + 1 : 0
        return quiet > 5
      })
    }
    const connect = (max: number): void => {
      pool = new Pool({ connectionString: url, max })
      sent = []
      narrow = new Kysely<Database>({
        dialect: new PostgresDialect({ pool }),
        log: event => {
          if (event.level === 'query') sent.push(event.query.sql)
        }
      })
    }
    afterEach(async () => {
      await narrow?.destroy()
    })
    const five = (): Array<Reader | undefined> => [
      homeCoach,
      awayCoach,
      himself,
      stranger,
      nobody
    ]
    /** Twenty reads at once by the five readers, and each one's reader. */
    const twenty = (gameId: string): Array<Promise<string>> =>
      Array.from({ length: 20 }, async (_, i) =>
        JSON.stringify(await shared(gameId, five()[i % 5], {}, narrow))
      )
    /** What each of the twenty is answered by a build of his own. */
    const today = async (gameId: string): Promise<string[]> => {
      const own: string[] = []
      for (const reader of five())
        own.push(JSON.stringify(await direct(gameId, reader)))
      return Array.from({ length: 20 }, (_, i) => own[i % 5])
    }
    const scoredGame = async (): Promise<string> => {
      const gameId = await newGame()
      await score(gameId, ...strikeout, strike)
      return gameId
    }

    it('answers twenty reads at once from one build, on two connections', async () => {
      connect(2)
      const gameId = seed.games.importedThenScored
      await cool(gameId)
      const expected = await today(gameId)
      const builds = countBuilds()
      const answers = await Promise.all(twenty(gameId))
      expect(builds.count).equals(1)
      expect(answers.every((answer, i) => answer === expected[i])).equals(true)
    })

    it('leaves a play posted after a request’s check to the next answer', async () => {
      connect(2)
      const gameId = await scoredGame()
      const before = JSON.stringify(await direct(gameId, homeCoach))
      let posted = false
      wrap(gameRules, 'gameRulesState', real => async (trx, id) => {
        const state = await real(trx, id)
        if (!posted) {
          posted = true
          await score(gameId, ball)
        }
        return state
      })
      const answer = JSON.stringify(await shared(gameId, homeCoach, {}, narrow))
      expect(posted).equals(true)
      expect(answer).equals(before)
      const next = await sameAsDirect(gameId, homeCoach)
      expect(next).not.equals(before)
    })

    it('makes one build a state when the game moves during two builds in a row', async () => {
      connect(8)
      const gameId = await scoredGame()
      const gates: Array<() => void> = []
      const builds = countBuilds(async () => {
        await new Promise<void>(resolve => {
          gates.push(resolve)
        })
      })
      const reads: Array<Promise<string>> = []
      const expected: string[] = []
      for (let state = 1; state <= 3; state++) {
        expected.push(...(await today(gameId)))
        reads.push(...twenty(gameId))
        await until(`build ${state} held`, () => builds.count === state)
        await allWaiting(state)
        expect(builds.count).equals(state)
        if (state < 3) await score(gameId, ball)
      }
      expect(new Set([0, 20, 40].map(i => expected[i])).size).equals(3)
      for (const open of gates) open()
      const answers = await Promise.all(reads)
      expect(builds.count).equals(3)
      expect(answers.every((answer, i) => answer === expected[i])).equals(true)
    })

    it('makes three builds when two fail, and keeps neither of those', async () => {
      connect(4)
      const gameId = await scoredGame()
      const expected = await today(gameId)
      const builds = countBuilds(async count => {
        if (count <= 2) throw new Error('lost')
        await Promise.resolve()
      })
      const outcomes = await Promise.allSettled(twenty(gameId))
      expect(builds.count).equals(3)
      const failed = outcomes.filter(one => one.status === 'rejected')
      expect(failed.map(one => (one.reason as Error).message)).deep.equals([
        'lost',
        'lost'
      ])
      for (const [i, one] of outcomes.entries())
        if (one.status === 'fulfilled')
          expect(one.value === expected[i]).equals(true)
      unwrap()

      const other = await scoredGame()
      const again = countBuilds(async count => {
        if (count === 1) throw new Error('lost')
        await Promise.resolve()
      })
      const error = await shared(other, nobody).catch(
        (error: unknown) => (error as Error).message
      )
      expect(error).equals('lost')
      expect(playbackBuilds.kept(other)).equals(undefined)
      await sameAsDirect(other, nobody)
      expect(again.count).equals(2)
    })

    it('answers a coach whose role ends while he waits as the public', async () => {
      connect(4)
      const gameId = await scoredGame()
      let open: () => void = () => undefined
      const builds = countBuilds(async () => {
        await new Promise<void>(resolve => {
          open = resolve
        })
      })
      const first = shared(gameId, stranger, {}, narrow)
      await until('the build held', () => builds.count === 1)
      await allWaiting(1)
      const waiting = shared(gameId, homeCoach, {}, narrow)
      await allWaiting(1)
      try {
        await db
          .deleteFrom('scope_roles')
          .where('user_id', '=', homeCoach.userId)
          .execute()
        open()
        const answer = await waiting
        expect(answer).not.have.property('readerNames')
        expect(JSON.stringify(answer)).equals(JSON.stringify(await first))
        expect(builds.count).equals(1)
      } finally {
        await coaches(homeCoach, REPLAY_TEAMS.home.id)
      }
    })

    it('replays, folds, cuts and names with no connection in hand', async () => {
      connect(2)
      const gameId = seed.games.importedThenScored
      await cool(gameId)
      /** Each piece of work, the connections in use and the queries sent. */
      const work: Array<[string, number, number]> = []
      const note = (what: string): void => {
        work.push([what, used(), sent.length])
      }
      wrap(boardTimelines, 'replayBoardTimeline', real => (...given) => {
        note('board')
        return real(...given)
      })
      wrap(lineTimelines, 'replayLineTimeline', real => (...given) => {
        note('line')
        return real(...given)
      })
      wrap(historical, 'historicalStatistics', real => (...given) => {
        note('fold')
        return real(...given)
      })
      wrap(readerBoxesModule, 'nameReachOf', real => (...given) => {
        note('placeholder')
        return real(...given)
      })
      wrap(readerBoxesModule, 'readerBoxes', real => (...given) => {
        note('names')
        return real(...given)
      })
      wrap(commonStatistics, 'statisticsWindow', real => (...given) => {
        note('cut')
        return real(...given)
      })
      await shared(gameId, nobody, {}, narrow)
      expect(work.map(([what]) => what)).deep.equals([
        'board',
        'line',
        'fold',
        'cut',
        'cut',
        'cut'
      ])
      // Nothing is asked once its transaction has ended.
      for (const [what, connections, queries] of work) {
        expect(connections, what).equals(0)
        expect(queries, what).equals(sent.length)
      }
      work.length = 0
      await shared(gameId, homeCoach, {}, narrow)
      expect(new Set(work.map(([what]) => what))).deep.equals(
        new Set(['cut', 'placeholder', 'fold', 'names'])
      )
      for (const [what, connections, queries] of work) {
        expect(connections, what).equals(0)
        expect(queries, what).equals(sent.length)
      }
      // The placeholder fold is made once.
      work.length = 0
      await shared(gameId, awayCoach, {}, narrow)
      expect(work.map(([what]) => what)).not.include('fold')
    })

    /** Each stage of a build and its first reader's names, as it is made. */
    const watchStages = (note: (stage: string) => void): void => {
      wrap(boardTimelines, 'replayBoardTimeline', real => (...given) => {
        note('board')
        return real(...given)
      })
      wrap(lineTimelines, 'replayLineTimeline', real => (...given) => {
        note('line')
        return real(...given)
      })
      wrap(historical, 'historicalStatistics', real => (...given) => {
        note('fold')
        return real(...given)
      })
      wrap(readerBoxesModule, 'nameReachOf', real => (...given) => {
        note('names')
        return real(...given)
      })
    }

    it('lets other work run between the replays, the fold and the names', async () => {
      const gameId = await scoredGame()
      const work: string[] = []
      watchStages(stage => {
        work.push(stage)
        setImmediate(() => work.push('other'))
      })
      await shared(gameId, homeCoach)
      // The names are found with a fold of their own, in one stage.
      expect(work.slice(0, 8)).deep.equals([
        'board',
        'other',
        'line',
        'other',
        'fold',
        'other',
        'names',
        'fold'
      ])
    })

    it('joins who asks during a turn of a build, and keeps a play posted then for the next', async () => {
      connect(4)
      const gameId = await scoredGame()
      const expected = await today(gameId)
      const builds = countBuilds()
      const turns: Array<() => void> = []
      wrap(loop, 'loopTurn', real => async () => {
        await new Promise<void>(resolve => {
          turns.push(resolve)
        })
        await real()
      })
      const first = shared(gameId, homeCoach, {}, narrow)
      for (let stage = 1; stage <= 3; stage++) {
        await until(`turn ${stage}`, () => turns.length === stage)
        expect(used(), 'no connection is held over a turn').equals(0)
        if (stage < 3) turns[stage - 1]()
      }
      // In the build's last turn: twenty more, then a play, then one more.
      const joined = twenty(gameId)
      await allWaiting(0)
      expect(builds.count).equals(1)
      await score(gameId, ball)
      const after = shared(gameId, homeCoach, {}, narrow)
      await until('the next build', () => turns.length === 4)
      expect(builds.count).equals(2)
      unwrap()
      for (const go of turns) go()
      expect(JSON.stringify(await first)).equals(expected[0])
      const answers = await Promise.all(joined)
      expect(answers.every((answer, i) => answer === expected[i])).equals(true)
      const next = JSON.stringify(await after)
      expect(next).not.equals(expected[0])
      expect(next).equals(JSON.stringify(await direct(gameId, homeCoach)))
    })

    it('finds a build’s names once for readers who ask together, and again after a failure', async () => {
      connect(4)
      const gameId = await scoredGame()
      const expected = await today(gameId)
      await shared(gameId, nobody)
      let found = 0
      wrap(readerBoxesModule, 'nameReachOf', real => (...given) => {
        if (++found === 1) throw new Error('lost')
        return real(...given)
      })
      let held: Array<() => void> = []
      wrap(loop, 'loopTurn', real => async () => {
        await new Promise<void>(resolve => {
          held.push(resolve)
        })
        await real()
      })
      for (const failing of [true, false]) {
        const reads = Promise.allSettled(twenty(gameId))
        await until('the turn before the names', () => held.length === 1)
        await allWaiting(0)
        expect(held, 'one finds them for all').length(1)
        held[0]()
        held = []
        for (const [i, one] of (await reads).entries())
          if (one.status === 'fulfilled')
            expect(one.value === expected[i]).equals(true)
          else expect(failing && one.reason.message === 'lost').equals(true)
        expect(found).equals(failing ? 1 : 2)
      }
    })

    it('reads no play for a hit, and asks as much of a long game as of a short one', async () => {
      connect(2)
      const counts: number[] = []
      for (const length of [5, 75]) {
        const gameId = await imported(length)
        expect(await readPlays(db, gameId)).length(length)
        await shared(gameId, homeCoach, {}, narrow)
        expect(sent.some(sql => sql.includes('"gumbo"'))).equals(true)
        sent.length = 0
        await shared(gameId, homeCoach, {}, narrow)
        expect(sent.filter(sql => sql.includes('"gumbo"'))).deep.equals([])
        counts.push(sent.length)
        sent.length = 0
      }
      console.log(`queries of a hit, 5 plays and 75: ${counts.join(' and ')}`)
      expect(counts[1]).equals(counts[0])
      expect(counts[0]).lessThan(45)
    })

    it('asks as much for a build a play later as for a first one, of a long game as of a short one (I4)', async () => {
      connect(2)
      const counts: number[] = []
      for (const batters of [4, 60]) {
        const gameId = await newGame()
        const { take, bat } = await scorerOf(gameId, {
          teams: REPLAY_TEAMS,
          setup
        })
        await bat(batters)
        expect((await readPlays(db, gameId)).length).equals(batters)
        for (const kept of [false, true]) {
          if (kept) await take(strike)
          else keptReplays.clear()
          sent.length = 0
          await shared(gameId, homeCoach, {}, narrow)
          counts.push(sent.length)
          expect(sent.filter(sql => sql.includes('"gumbo"'))).length(3)
        }
      }
      console.log(
        `queries of a build, first and a play later, 4 plays and 60: ${counts.join(', ')}`
      )
      expect(new Set(counts).size).equals(1)
      // As many as before replays were kept.
      expect(counts[0]).most(QUERIES_OF_A_BUILD)
    })
  })

  describe('the board and line already held', () => {
    /** The reads and replays a playback build makes itself, in order. */
    const watchBuild = (): string[] => {
      const made: string[] = []
      wrap(boardTimelines, 'readBoardTimeline', real => async (...given) => {
        made.push('read board')
        return await real(...given)
      })
      wrap(lineTimelines, 'readLineTimeline', real => async (...given) => {
        made.push('read line')
        return await real(...given)
      })
      wrap(boardTimelines, 'replayBoardTimeline', real => (...given) => {
        made.push('replay board')
        return real(...given)
      })
      wrap(lineTimelines, 'replayLineTimeline', real => (...given) => {
        made.push('replay line')
        return real(...given)
      })
      return made
    }
    const BOTH = ['read board', 'read line', 'replay board', 'replay line']
    const scoredGame = async (): Promise<string> => {
      const gameId = await newGame()
      await score(gameId, ...strikeout, strike)
      return gameId
    }
    /** Reads the two views as live viewers do, so that both are held. */
    const watchViews = async (gameId: string): Promise<void> => {
      const board = await playbackBoard(db, gameId, {})
      const line = await playbackLine(db, gameId, {})
      expect(Object.keys(board)).deep.equals(['version', 'steps'])
      expect(Object.keys(line)).deep.equals(['version', 'teams', 'steps'])
    }
    /** What a build makes, its answer being the direct path's. */
    const builtWith = async (
      gameId: string,
      reader?: Reader
    ): Promise<string[]> => {
      const made = watchBuild()
      const kept = playbackBuilds.kept(gameId)
      await sameAsDirect(gameId, reader)
      expect(playbackBuilds.kept(gameId)).not.equals(kept)
      unwrap()
      return made
    }

    it('takes both when they are its snapshot’s, for every kind of locked game', async () => {
      for (const gameId of [
        seed.games.final,
        seed.games.importedThenScored,
        await tenFielders(),
        await scoredGame()
      ]) {
        await cool(gameId)
        await watchViews(gameId)
        expect(await builtWith(gameId, homeCoach), gameId).deep.equals([])
        // They are what the views go on answering, whole.
        const answer = await shared(gameId, nobody)
        expect(answer.board).deep.equals(await playbackBoard(db, gameId, {}))
        expect(answer.line).deep.equals(await playbackLine(db, gameId, {}))
        // A cut playback read leaves them as they are.
        await sameAsDirect(gameId, nobody, { at: answer.line.steps.at(-1)?.at })
        expect(await playbackBoard(db, gameId, {})).deep.equals(answer.board)
      }
    })

    it('makes both when none is held, and the one that is not', async () => {
      const cold = await scoredGame()
      expect(await builtWith(cold)).deep.equals(BOTH)
      const boardOnly = await scoredGame()
      await playbackBoard(db, boardOnly, {})
      expect(await builtWith(boardOnly)).deep.equals([
        'read line',
        'replay line'
      ])
      const lineOnly = await scoredGame()
      await playbackLine(db, lineOnly, {})
      expect(await builtWith(lineOnly)).deep.equals([
        'read board',
        'replay board'
      ])
    })

    it('makes both when those held are of another version', async () => {
      const gameId = await scoredGame()
      await watchViews(gameId)
      await score(gameId, ball)
      expect(await builtWith(gameId)).deep.equals(BOTH)
    })

    it('makes the board when only a name has moved since', async () => {
      const gameId = await scoredGame()
      await watchViews(gameId)
      const id = idNamed('Glasnow')
      const rename = async (first: string): Promise<void> => {
        await db
          .updateTable('users')
          .set({ first_name: first })
          .where('id', '=', accountOf(id))
          .execute()
      }
      try {
        await rename('Walker')
        expect(await builtWith(gameId)).deep.equals([
          'read board',
          'replay board'
        ])
      } finally {
        await rename('Tyler')
      }
    })

    it('makes both when those held are of other rows at the same version', async () => {
      const gameId = await scoredGame()
      await watchViews(gameId)
      const version = await boardTimelines.timelineVersion(db, gameId)
      // A write that moves no version: a play's row alone.
      await db
        .updateTable('events')
        .set({ gumbo: sql`gumbo` })
        .where('gameId', '=', gameId)
        .execute()
      expect(await boardTimelines.timelineVersion(db, gameId)).equals(version)
      expect(await builtWith(gameId)).deep.equals(BOTH)
    })

    it('makes both while the game’s rules are not locked', async () => {
      const gameId = await imported()
      await releaseGameRules(db, gameId)
      await watchViews(gameId)
      expect(await builtWith(gameId)).deep.equals(BOTH)
      await lockGameRules(db, gameId, null)
      await cool(gameId)
      await watchViews(gameId)
      expect(await builtWith(gameId)).deep.equals([])
    })

    it('makes both while those of the views are being built', async () => {
      const gameId = await scoredGame()
      const gates: Array<() => void> = []
      const hold = async (): Promise<void> => {
        await new Promise<void>(resolve => {
          gates.push(resolve)
        })
      }
      // The first naming is the board view's, and the first unnamed read of
      // the documents the line view's.
      let boards = 0
      wrap(
        openRow,
        'namedScoringGame',
        real =>
          (async (...given: Parameters<typeof real>) => {
            if (++boards === 1) await hold()
            return await real(...given)
          }) as typeof real
      )
      let lines = 0
      wrap(
        openRow,
        'resolveScoringGame',
        real =>
          (async (...given: Parameters<typeof real>) => {
            if (++lines === 1) await hold()
            return await real(...given)
          }) as typeof real
      )
      const views = [
        playbackBoard(db, gameId, {}),
        playbackLine(db, gameId, {})
      ]
      await until('both views building', () => gates.length === 2)
      const made = watchBuild()
      await sameAsDirect(gameId, nobody)
      expect(made).deep.equals(BOTH)
      for (const open of gates) open()
      const [board] = await Promise.all(views)
      expect(board).deep.equals((await shared(gameId, nobody)).board)
    })
  })

  /** A scorer of a game, whose saves go straight to the database. */
  const scorerOf = async (
    gameId: string,
    world: { teams: typeof REPLAY_TEAMS; setup: GameSetup },
    clock: { now: number } = { now: Date.now() }
  ): Promise<{
    session: ScoringSession
    take: (...actions: ScoringAction[]) => Promise<void>
    /** Scores this many batters, in one save. */
    bat: (batters: number) => Promise<void>
  }> => {
    const session = await ScoringSession.open(
      directStore(db),
      gameId,
      { gamePk: gameId, rules: BASEBALL_GAME_RULES, ...world },
      {
        now: () => new Date(clock.now),
        setTimer: () => null,
        clearTimer: () => undefined
      }
    )
    const take = async (...actions: ScoringAction[]): Promise<void> => {
      for (const action of actions) {
        clock.now += 1000
        expect(session.apply(action).problems).deep.equals([])
      }
      await session.flush()
      expect(session.problem).equals(null)
    }
    const random = randomFrom(5)
    return {
      session,
      take,
      bat: async batters => {
        for (let i = 0; i < batters; i++)
          for (const action of batterActions(session.state, random)) {
            clock.now += 1000
            expect(session.apply(action).problems).deep.equals([])
          }
        await take(ball)
      }
    }
  }

  describe('replays that go on from what is kept', () => {
    const LANES: Lane[] = ['board', 'line', 'box', 'placeholder']

    /** A game between teams of their own, whose players have full names. */
    const privateWorld = async (): Promise<{
      gameId: string
      world: Awaited<ReturnType<typeof addScorableTeams>>
      /** Every full name, which only some readers may see, by player. */
      full: Map<number, string>
    }> => {
      const world = await addScorableTeams(
        db,
        { home: 'Larks', away: 'Terns' },
        1
      )
      const full = new Map<number, string>()
      for (const side of ['away', 'home'] as const)
        for (const [i, id] of world.setup.sides[side].players.entries()) {
          const letter = String.fromCharCode(97 + i)
          const last = `${side === 'away' ? 'Tern' : 'Lark'}${letter}son`
          await db
            .updateTable('users')
            .set({ first_name: `Walt${letter}`, last_name: last })
            .where('id', '=', userIdOfGumbo(id))
            .execute()
          await db
            .insertInto('memberships')
            .values({
              id: makeId('membership'),
              user_id: userIdOfGumbo(id),
              team_id: world.teams[side].id,
              role: 'member',
              is_player: true
            })
            .execute()
          full.set(id, `Walt${letter} ${last}`)
        }
      await coaches(homeCoach, world.teams.home.id)
      return { gameId: await newGame(world.teams), world, full }
    }

    it('gives the direct answer’s bytes after every kind of change to one game (I1)', async () => {
      const { gameId, world } = await privateWorld()
      const clock = { now: Date.parse('2026-05-01T18:05:00Z') }
      const { session, take, bat } = await scorerOf(gameId, world, clock)
      const home = world.setup.sides.home
      const member = readerOf(await addPerson(db, 'a member'))
      await db
        .insertInto('memberships')
        .values({
          id: makeId('membership'),
          user_id: member.userId,
          team_id: world.teams.home.id,
          role: 'member',
          is_player: false
        })
        .execute()
      const readers: Array<[string, Reader | undefined]> = [
        ['the public', nobody],
        [
          'a player',
          { userId: userIdOfGumbo(home.battingOrder[0]), isAdmin: false }
        ],
        ['his coach', homeCoach],
        ['a member', member]
      ]
      let version = 0
      const row = async (
        cause: 'dashboard' | 'publisher',
        rest: Partial<Parameters<typeof logScoreboard>[1]>
      ): Promise<void> => {
        await logScoreboard(db, {
          gameId,
          version: ++version,
          at: clock.now,
          cause,
          actorId: null,
          publisher: undefined,
          overrides: NO_OVERRIDES,
          ...rest
        })
      }
      const changes: Array<[string, () => Promise<unknown>]> = [
        [
          'a game of twelve batters',
          async () => {
            await bat(12)
          }
        ],
        [
          'a pitch',
          async () => {
            await take(strike)
          }
        ],
        [
          'a ball in play',
          async () => {
            await take({ type: 'ballInPlay', contact: 'swing' })
          }
        ],
        [
          'its result',
          async () => {
            await take({ type: 'result', eventType: 'single' })
          }
        ],
        [
          'a close',
          async () => {
            await take(close, ball)
          }
        ],
        [
          'an undo',
          async () => {
            session.undo()
            await session.flush()
          }
        ],
        [
          'a correction of the 3rd play',
          async () => {
            const play = (await readPlays(db, gameId))[2]
            const gumbo = structuredClone(play.gumbo) as {
              teamStation: { actions: ScoringAction[] }
            }
            const { actions } = gumbo.teamStation
            const at = actions.findIndex(action => action.type === 'pitch')
            expect(actions[at]).not.deep.equals(actions[at + 1])
            actions.splice(at, 2, actions[at + 1], actions[at])
            await db
              .updateTable('events')
              .set({ gumbo: JSON.stringify(gumbo) })
              .where('id', '=', play.id)
              .execute()
            await cool(gameId)
          }
        ],
        [
          'a substitution',
          async () => {
            const side = session.state.liveData.linescore.isTopInning
              ? 'home'
              : 'away'
            const team = world.setup.sides[side]
            await take({
              type: 'lineup',
              kind: 'substitute',
              side,
              player: team.players[9],
              replaces: team.defense.P!,
              position: 'P'
            })
          }
        ],
        [
          'a radar speed',
          async () => {
            await take(strike)
            await shared(gameId, homeCoach)
            await row('publisher', {
              radar: { pitchSpeed: 82 },
              publisher: {
                state: { pitchSpeed: 82 },
                receivedAt: clock.now
              }
            })
            await refreshRadarSpeeds(db, gameId)
          }
        ],
        [
          'a scoreboard override',
          async () => {
            await row('dashboard', {
              overrides: {
                ...NO_OVERRIDES,
                overrideCountEnabled: true,
                overrideCount: { balls: 3, strikes: 2, outs: 1 }
              }
            })
          }
        ],
        [
          'a rename',
          async () => {
            await db
              .updateTable('users')
              .set({ first_name: 'Rube' })
              .where('id', '=', userIdOfGumbo(home.battingOrder[3]))
              .execute()
          }
        ],
        [
          'a merge of two accounts',
          async () => {
            const into = await addPerson(db, 'Survivor Ruth')
            const merge = await closeInto(
              db,
              userIdOfGumbo(home.battingOrder[1]),
              into.userId
            )
            expect(merge.closed).equals(true)
          }
        ],
        [
          'other rules',
          async () => {
            await writeLockedRules(db, gameId, TEN_FIELDER_RULES)
          }
        ],
        [
          'the first rules again',
          async () => {
            await writeLockedRules(db, gameId, BASEBALL_GAME_RULES)
          }
        ]
      ]
      let before = ''
      console.log('the shared answer against the direct one, after:')
      for (const [what, change] of changes) {
        await change()
        const answers = new Set<string>()
        let compared = 0
        for (const [who, reader] of readers) {
          const which = `${what}, ${who}`
          const whole = await sameAsDirect(gameId, reader, {}, which)
          answers.add(whole)
          const times = (JSON.parse(whole) as GameStatistics).boxes.map(
            step => step.at
          )
          const middle = times[Math.floor(times.length / 2)]
          for (const cut of [
            { at: middle },
            { fromMs: times[3], toMs: middle }
          ])
            await sameAsDirect(gameId, reader, cut, which)
          compared += 3
        }
        const [first] = answers
        expect(first, `${what} moves the answer`).not.equals(before)
        expect(answers.size, 'readers with names of their own').least(3)
        before = first
        // The game replays only part of the way with ten fielders.
        for (const lane of LANES)
          expect(
            keptReplays.kept(gameId, lane)?.plays.length,
            `${what}: ${lane}`
          ).above(what === 'other rules' ? 1 : 9)
        console.log(`  ${what}: ${compared} answers the same`)
      }
    })

    it('keeps no private name, and none for a coach whose role has ended (I2)', async () => {
      const { gameId, world, full } = await privateWorld()
      const { take, bat } = await scorerOf(gameId, world)
      await bat(12)
      const namedIn = (part: unknown): string[] => {
        const text = JSON.stringify(part)
        return [...full.values()].filter(name => text.includes(name))
      }
      const player = {
        userId: userIdOfGumbo(world.setup.sides.away.battingOrder[0]),
        isAdmin: false
      }
      const counts: Record<string, number> = {}
      for (const change of [ball, strike]) {
        await take(change)
        await playbackBoard(db, gameId, {})
        await playbackLine(db, gameId, {})
        for (const [who, reader, names] of [
          ['a coach', homeCoach, 10],
          ['a player', player, 1],
          ['a site admin', admin, 20]
        ] as const) {
          const answer = await shared(gameId, reader)
          expect(namedIn(answer.readerNames), who).length(names)
          counts[who] = namedIn(answer.boxes).length
          expect(counts[who], who).above(0)
          for (const lane of LANES) {
            const kept = keptReplays.kept(gameId, lane)
            expect(kept?.plays.length, lane).above(9)
            expect(namedIn(kept), `${lane}, after ${who}`).deep.equals([])
          }
        }
      }
      // A label is in every lane but the one of placeholders.
      const labels = (await shared(gameId, nobody)).boxes
        .at(-1)!
        .box!.home.batting.map(one => one.name)
      expect(JSON.stringify(keptReplays.kept(gameId, 'box'))).include(labels[0])
      expect(JSON.stringify(keptReplays.kept(gameId, 'placeholder'))).include(
        JSON.stringify(`\u0000${world.setup.sides.home.battingOrder[0]}`)
      )
      await db
        .deleteFrom('scope_roles')
        .where('user_id', '=', homeCoach.userId)
        .where('scope_id', '=', world.teams.home.id)
        .execute()
      const ended = await shared(gameId, homeCoach)
      expect(ended).not.have.property('readerNames')
      expect(namedIn(ended)).deep.equals([])
      await take(ball)
      expect(namedIn(await shared(gameId, homeCoach))).deep.equals([])
      console.log(
        `full names in the boxes: ${JSON.stringify(counts)}; in the lanes ${LANES.join(', ')}: none; in the boxes of a coach whose role has ended: none`
      )
    })
  })

  describe('the same answer', () => {
    /** Teams of their own, whose players have every kind of name. */
    const kindsWorld = async (): Promise<{
      gameId: string
      world: Awaited<ReturnType<typeof addScorableTeams>>
    }> => {
      const world = await addScorableTeams(db, { home: 'Owls', away: 'Herons' })
      const ids = Object.keys(world.setup.players).map(Number)
      const { battingOrder } = world.setup.sides.home
      for (const id of ids) {
        // The home side's nine have the first kinds, the away side's the rest.
        const home = battingOrder.indexOf(id)
        const away = world.setup.sides.away.battingOrder.indexOf(id)
        const kind: Account =
          NAME_KINDS[home < 0 ? (away + 9) % NAME_KINDS.length : home]
        await db
          .updateTable('users')
          .set({
            first_name: kind.firstName ?? null,
            last_name: kind.lastName ?? null,
            display_name: kind.displayName
          })
          .where('id', '=', userIdOfGumbo(id))
          .execute()
        await db
          .insertInto('memberships')
          .values({
            id: makeId('membership'),
            user_id: userIdOfGumbo(id),
            team_id: world.teams[home < 0 ? 'away' : 'home'].id,
            role: 'member',
            is_player: true
          })
          .execute()
      }
      const gameId = await newGame(world.teams)
      await scoreDirectly(db, gameId, world, [
        ...strikeout,
        { type: 'ballInPlay', contact: 'swing' },
        { type: 'result', eventType: 'single' },
        close,
        strike
      ])
      await coaches(homeCoach, world.teams.home.id)
      return { gameId, world }
    }

    it('is the direct answer’s bytes for every kind of game, reader, format and cut', async () => {
      const games: Array<[string, string]> = Object.entries(seed.games)
      const kinds = await kindsWorld()
      games.push(['every kind of name', kinds.gameId])

      const merged = await kindsWorld()
      const into = await addPerson(db, 'Babe Didrikson')
      const batter = merged.world.setup.sides.home.battingOrder[2]
      expect(
        (await closeInto(db, userIdOfGumbo(batter), into.userId)).closed
      ).equals(true)
      games.push(['a merged account', merged.gameId])

      const withdrawn = await kindsWorld()
      await withdraw(
        withdrawn.gameId,
        userIdOfGumbo(withdrawn.world.setup.sides.home.battingOrder[0]),
        { side: 'home', label: 'Owls Player 1' }
      )
      games.push(['a withdrawn player', withdrawn.gameId])

      games.push(['rules of its own', await tenFielders()])

      const pregame = await newGame()
      await score(pregame, {
        type: 'lineup',
        kind: 'substitute',
        side: 'home',
        player: idNamed('Phillips'),
        replaces: idNamed('Pell')
      })
      games.push(['before its first pitch', pregame])
      games.push(['nothing stored', await newGame()])
      games.push(['outcomes only', await outcomesOnly()])

      const old = await newGame()
      await score(old, ...strikeout, ...strikeout, strike)
      const [first] = await readPlays(db, old)
      await db
        .updateTable('events')
        .set({
          gumbo: JSON.stringify(withVersion1Record(first.gumbo, REPLAY_TEAMS))
        })
        .where('id', '=', first.id)
        .execute()
      games.push(['a version 1 record', old])

      let answers = 0
      for (const format of [null, 'initialLast', 'initials']) {
        await db
          .updateTable('teams')
          .set({ player_name_privacy: format })
          .execute()
        for (const [title, gameId] of games) {
          const which = `${title}, ${format ?? 'the default format'}`
          const whole = await sameAsDirect(gameId, nobody, {}, which)
          // Nothing below may write to what is kept.
          const kept = deepFreeze(playbackBuilds.kept(gameId)!)
          const first = kept.boxes.at(-1)?.box?.home.batting[0]?.id
          const player = {
            userId:
              first == null || players.has(first)
                ? accountOf(first ?? himselfId)
                : userIdOfGumbo(first),
            isAdmin: false
          }
          for (const reader of [homeCoach, player, admin])
            await sameAsDirect(gameId, reader, {}, which)
          const times = kept.boxes.map(step => step.at)
          const start = times[0] ?? 1000
          const end = times.at(-1) ?? 2000
          const middle = times[Math.floor(times.length / 2)] ?? 1500
          const cuts: StatisticsQuery[] = [
            { at: start - 1 },
            { at: start },
            { at: middle },
            { at: end + 1 },
            { fromMs: middle },
            { toMs: middle },
            { fromMs: start, toMs: middle },
            { fromMs: end + 1 }
          ]
          // One format's cuts are every format's; each reader's in turn.
          for (const [index, cut] of (format == null ? cuts : []).entries())
            await sameAsDirect(
              gameId,
              [homeCoach, nobody, admin][index % 3],
              cut,
              `${which} ${JSON.stringify(cut)}`
            )
          expect(JSON.stringify(await shared(gameId, nobody))).equals(whole)
          expect(playbackBuilds.kept(gameId)).equals(kept)
          answers += 5
        }
      }
      expect(answers).greaterThan(160)
      await db.updateTable('teams').set({ player_name_privacy: null }).execute()
      // The names a full name could not be told from its label by.
      const full = formatName({ id: 1, ...NAME_KINDS[1] }, 'full')
      const answer = await shared(kinds.gameId, homeCoach)
      const names = answer.boxes.at(-1)!.box!.home.batting.map(row => row.name)
      expect(Object.values(answer.readerNames ?? {})).include(full)
      expect(names).not.include(full)
      expect(names).include('Mary S')
    })

    it('does not move with a division’s fence', async () => {
      const gameId = seed.games.final
      const earlier = await sameAsDirect(gameId, homeCoach)
      const kept = playbackBuilds.kept(gameId)
      await db
        .updateTable('divisions')
        .set({ fence_distance_ft: 250 })
        .where('id', '=', REPLAY_SEED.divisionId)
        .execute()
      expect(await sameAsDirect(gameId, homeCoach)).equals(earlier)
      expect(playbackBuilds.kept(gameId)).equals(kept)
    })

    it('answers 404 for no such game, and a caller’s own transaction from itself', async () => {
      const missing = await shared('gam_missing', nobody).catch(
        (error: unknown) => error
      )
      expect(missing).include({ status: 404 })
      const gameId = seed.games.final
      const kept = playbackBuilds.kept(gameId)
      const inside = await db
        .transaction()
        .execute(async trx => await shared(gameId, nobody, {}, trx))
      expect(JSON.stringify(inside)).equals(
        JSON.stringify(await direct(gameId, nobody))
      )
      expect(playbackBuilds.kept(gameId)).equals(kept)
    })
  })
})
