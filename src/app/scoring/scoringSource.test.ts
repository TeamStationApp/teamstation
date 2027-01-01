import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  asGameDetail,
  asRosterEntry,
  type DefaultLineup,
  type GameDetail,
  type LineupPerson,
  type RosterEntry,
  TeamStationClient
} from '../../common/api'
import { HttpError } from '../../common/errors'
import { answeredRules, rulesForGame } from '../../common/gameRules/forGame'
import type { ScoringAction } from '../../common/scoring/actions'
import { BASEBALL_GAME_RULES, rulesOf } from '../../common/scoring/gameRules'
import {} from '../../common/scoring/gumbo'
import {
  type SaveChange,
  ScoringSession,
  type SessionLog
} from '../../common/scoring/session'
import {
  appearedIn,
  type DefaultLineups,
  reconcileRoster
} from '../../common/scoring/startingSetup'
import {
  type Position,
  POSITIONS,
  setupOf,
  type Side
} from '../../common/scoring/state'
import { userIdOfGumbo } from '../../common/userId'
import { ipride, softballGame } from '../../test/softballRules'
import { deviceStorage } from '../platform/deviceStorage'
import { startingSetup, teamsOf } from './developmentSession'
import {
  DEFAULT_LINEUP_WAIT_MS,
  defaultsOf,
  DevelopmentScoringSource,
  type GameReads,
  memoryStore,
  rebuildGameEvents,
  ServerScoringSource
} from './scoringSource'
import { ServerClock } from './serverClock'

const game = asGameDetail({
  nonMemberView: false,
  id: 'g1',
  awayTeamId: 'away',
  homeTeamId: 'home',
  awayTeamName: 'Owls',
  homeTeamName: 'Hawks',
  divisionId: null,
  startAt: null,
  venue: null,
  status: 'scheduled',
  homeScore: null,
  awayScore: null,
  ingestStatus: 'pending',
  ingestMessage: null,
  canScore: true,
  videos: []
})
const roster = (first: number): RosterEntry[] =>
  Array.from({ length: 9 }, (_, i) =>
    asRosterEntry({
      userId: userIdOfGumbo(first + i),
      gumboId: first + i,
      shortName: `Player ${first + i}`,
      jersey: String(i + 1),
      positions: [],
      isPlayer: true,
      role: 'member',
      section: 'player',
      staffRoles: [],
      inheritedFrom: null
    })
  )
const away = roster(101)
const home = roster(201)
const person = (userId: number): LineupPerson => ({
  gumboId: userId,
  name: `Player ${userId}`,
  jersey: ''
})
/** The visitors' default: the roster backwards, 101 pitching. */
const reversed: DefaultLineup = {
  lineup: {
    batters: [109, 108, 107, 106, 105, 104, 103, 102, 101].map(person),
    defense: {
      ...(Object.fromEntries(
        POSITIONS.map(position => [position, null])
      ) as Record<Position, LineupPerson | null>),
      P: person(101)
    }
  },
  fromGameId: 'g0',
  setAt: '2026-09-28T12:00:00.000Z'
}
const none: DefaultLineup = { lineup: null, fromGameId: null, setAt: null }

function client(
  defaults: (teamId: string) => Promise<DefaultLineup>,
  store = memoryStore()
): { client: TeamStationClient; asked: string[] } {
  const made = new TeamStationClient({ baseUrl: '/api/v1' })
  const asked: string[] = []
  made.defaultLineup = async teamId => {
    asked.push(teamId)
    return await defaults(teamId)
  }
  made.game = async () => game
  made.roster = async id => (id === game.awayTeamId ? away : home)
  made.gameEvents = async gameId => await store.load(gameId)
  made.saveGameEvents = async (gameId, change) =>
    await store.save(gameId, change)
  return { client: made, asked }
}
const order = (session: ScoringSession, side: 'away' | 'home'): unknown[] =>
  session.state.liveData.boxscore.teams[side].battingOrder.map(
    id => session.state.gameData.players[id].id
  )

describe('the server scoring source with default lineups (U12)', function () {
  it('passes no storedOrNothing on an open that does not ask for it: Coach Game’s, and the outbox’s older-save rebuild (#358)', async () => {
    const store = memoryStore()
    await ScoringSession.open(store, game.id, {
      gamePk: game.id,
      teams: teamsOf(game),
      setup: startingSetup(game, away, home),
      rules: BASEBALL_GAME_RULES
    })
    const { client: fake } = client(async () => none, store)
    const options: unknown[] = []
    const defaultLineup = fake.defaultLineup.bind(fake)
    fake.defaultLineup = async (teamId, read) => {
      options.push(read)
      return await defaultLineup(teamId, read)
    }
    const gameEvents = fake.gameEvents.bind(fake)
    fake.gameEvents = async (gameId, read) => {
      options.push(read)
      return await gameEvents(gameId, read)
    }
    // Coach Game opens with `OFFLINE_FIRST` only.
    await new ServerScoringSource(fake).open(game, away, home, undefined, {
      offlineFirst: true
    })
    // The rebuild reads the server's defaults as `defaultsOf(this, game)`.
    await defaultsOf(fake, game)
    expect(options.length).greaterThan(0)
    for (const read of options)
      expect(read ?? {}).not.to.have.property('storedOrNothing')
  })

  it('reconciles the resumed lineup after an unfinished play without writing it on read', async () => {
    const store = memoryStore()
    const first = await ScoringSession.open(store, game.id, {
      gamePk: game.id,
      teams: teamsOf(game),
      setup: startingSetup(game, away, home),
      rules: BASEBALL_GAME_RULES
    })
    expect(
      first.apply({ type: 'ballInPlay', contact: 'swing', fielder: 206 })
        .problems
    ).deep.equals([])
    await first.flush()
    const saved = JSON.stringify(store.games.get(game.id))
    const { client: fake } = client(async () => none, store)
    const current = { ...game, unrostered: { away: [109], home: [] } }
    const opened = await new ServerScoringSource(fake).open(current, away, home)
    const resumed = opened.resumable()
    expect(resumed.state.pending).equals(null)
    expect(resumed.state.liveData.boxscore.teams.away.players).not.includes(109)
    expect(opened.pending).equals(0)
    await opened.flush()
    expect(JSON.stringify(store.games.get(game.id))).equals(saved)
    expect(opened.sync(resumed.actions)).deep.equals([])
    expect(opened.undo().problems[0].message).equals('Nothing to undo')
  })

  it('reconciles saved options on read without writing, retains placements and keeps Undo on scoring actions', async () => {
    const store = memoryStore()
    const first = await ScoringSession.open(store, game.id, {
      gamePk: game.id,
      teams: teamsOf(game),
      setup: startingSetup(game, away.slice(0, 3), home),
      rules: BASEBALL_GAME_RULES
    })
    first.apply({ type: 'pitch', call: 'B' })
    await first.flush()
    const saved = JSON.stringify(store.games.get(game.id))
    const { client: fake } = client(async () => none, store)
    const guest = asRosterEntry({
      ...away[0],
      userId: userIdOfGumbo(901),
      gumboId: 901,
      shortName: 'Babe Ruth'
    })
    const current = {
      ...game,
      unrostered: { away: [102], home: [] },
      guestPlayers: { away: [guest], home: [] }
    }
    fake.game = async () => current
    const opened = await new ServerScoringSource(fake).open(current, away, home)
    expect(opened.state.liveData.boxscore.teams.away.players).deep.equals([
      101, 103, 104, 105, 106, 107, 108, 109, 901
    ])
    expect(order(opened, 'away')).deep.equals([101, 103])
    expect(opened.state.liveData.boxscore.teams.away.defense.C).equals(null)
    expect(opened.pending).equals(0)
    await opened.flush()
    expect(JSON.stringify(store.games.get(game.id))).equals(saved)
    expect(await opened.reload()).equals(false)
    expect(opened.undo().problems).deep.equals([])
    expect(opened.state.liveData.linescore.balls).equals(0)
    expect(opened.state.liveData.boxscore.teams.away.players).not.includes(102)
    expect(opened.undo().problems[0].message).equals('Nothing to undo')
    await opened.flush()
    const again = await new ServerScoringSource(fake).open(current, away, home)
    expect(again.state.liveData.boxscore.teams.away.players).includes(901)
  })

  it('keeps a stand-in side as its records field it at open, and reconciles it with the roster once a reload reads it (#358)', async () => {
    const store = memoryStore()
    const first = await ScoringSession.open(store, game.id, {
      gamePk: game.id,
      teams: teamsOf(game),
      setup: startingSetup(game, away, home),
      rules: BASEBALL_GAME_RULES
    })
    first.apply({ type: 'pitch', call: 'B' })
    await first.flush()
    const { client: fake } = client(async () => none, store)
    // 102 has left the visitors' roster since the records were scored.
    fake.roster = async id =>
      id === game.awayTeamId
        ? away.filter(entry => entry.gumboId !== 102)
        : home
    // Nothing stored for the visitors' roster: the side stands in.
    const opened = await new ServerScoringSource(fake).open(
      game,
      [],
      home,
      undefined,
      { standInSides: ['away'] }
    )
    expect(opened.state.liveData.boxscore.teams.away.players).includes(102)
    // A reload reads the roster: the side is reconciled with it as today.
    await opened.reload()
    expect(opened.state.liveData.boxscore.teams.away.players).not.includes(102)
  })

  it('takes up rules answered with no connection on the rosters it has, and leaves any other read that finds no roster to the connection', async () => {
    const asked = rulesForGame({
      homeRules: ipride({ homeRunLimit: 5 }),
      awayRules: ipride({ homeRunLimit: 3 }),
      between: 'choose'
    })
    const store = memoryStore()
    const { client: fake } = client(async () => none, store)
    let read: GameDetail = { ...game, rules: asked }
    fake.game = async () => read
    fake.scoredRules = async () => undefined
    let failure: Error | undefined
    fake.roster = async id => {
      if (failure != null) throw failure
      return id === game.awayTeamId ? away : home
    }
    const session = await new ServerScoringSource(fake).open(read, away, home)
    const lineups = [order(session, 'away'), order(session, 'home')]
    const pendingNow = (): unknown => rulesOf(session.state).pending
    const failed = async (): Promise<unknown> =>
      await session.reload().then(
        () => undefined,
        (error: unknown) => error
      )
    expect(pendingNow()).deep.equals(['homeRuns'])

    // The rules as they were: nothing here waits for the read.
    failure = new HttpError('offline', 'No signal')
    expect(await failed()).equals(failure)

    // Answered: a server's refusal still fails the read, no signal does not.
    read = { ...read, rules: answeredRules(asked, 'lower') }
    failure = new HttpError('internal', 'Down')
    expect(await failed()).equals(failure)
    expect(pendingNow()).deep.equals(['homeRuns'])
    failure = new HttpError('offline', 'No signal')
    expect(await session.reload()).equals(true)
    expect(pendingNow()).deep.equals([])
    expect([order(session, 'away'), order(session, 'home')]).deep.equals(
      lineups
    )
    expect(session.apply({ type: 'pitch', call: 'B' }).problems).deep.equals([])
  })

  describe('the scorer’s own answer, on a link that is up and answers nothing', () => {
    const asked = rulesForGame({
      homeRules: ipride({ homeRunLimit: 5 }),
      awayRules: ipride({ homeRunLimit: 3 }),
      between: 'choose'
    })
    const chosen = answeredRules(asked, 'lower')
    const opened = async (): Promise<{
      session: ScoringSession
      read: { game: GameDetail; hangs: boolean; asked: number }
    }> => {
      const { client: fake } = client(async () => none, memoryStore())
      const read = { game: { ...game, rules: asked }, hangs: false, asked: 0 }
      fake.game = async () => {
        read.asked++
        return read.hangs ? await new Promise(() => undefined) : read.game
      }
      fake.scoredRules = async () => undefined
      fake.roster = async id => (id === game.awayTeamId ? away : home)
      const session = await new ServerScoringSource(fake).open(
        read.game,
        away,
        home
      )
      return { session, read }
    }

    it('is in the session at once, with its lineups, and a pitch is taken before the read ends', async () => {
      const { session, read } = await opened()
      const lineups = [order(session, 'away'), order(session, 'home')]
      read.hangs = true
      const reading = session.reload()
      expect(session.takeRules(chosen)).equals(true)
      expect(rulesOf(session.state)).deep.equals(chosen)
      expect([order(session, 'away'), order(session, 'home')]).deep.equals(
        lineups
      )
      expect(session.apply({ type: 'pitch', call: 'B' }).problems).deep.equals(
        []
      )
      await session.flush()
      expect(session.pending).equals(0)
      expect(read.asked).equals(1)
      expect(
        await Promise.race([reading, Promise.resolve('still reading')])
      ).equals('still reading')
    })

    it('stays when the read says the same, and gives way when another scorer answered first', async () => {
      const { session, read } = await opened()
      expect(session.takeRules(chosen)).equals(true)
      read.game = { ...read.game, rules: chosen }
      expect(await session.reload()).equals(false)
      expect(rulesOf(session.state)).deep.equals(chosen)
      const theirs = answeredRules(asked, 'higher')
      read.game = { ...read.game, rules: theirs }
      expect(await session.reload()).equals(true)
      expect(rulesOf(session.state)).deep.equals(theirs)
    })

    it('asks again when the server never took it', async () => {
      const { session } = await opened()
      expect(session.takeRules(chosen)).equals(true)
      expect(await session.reload()).equals(true)
      expect(rulesOf(session.state)).deep.equals(asked)
    })
  })

  it('passes over a stored roster nobody scored, before a stand-in side’s roster is read and after', async () => {
    const store = memoryStore()
    const { client: fake } = client(async () => none, store)
    const grown = [
      ...away,
      asRosterEntry({
        ...away[0],
        userId: userIdOfGumbo(110),
        gumboId: 110,
        shortName: 'Babe Ruth'
      })
    ]
    const first = await new ServerScoringSource(fake).open(game, away, home)
    for (const call of ['B', 'B'] as const)
      expect(first.apply({ type: 'pitch', call }).problems).deep.equals([])
    await first.flush()
    // The visitors take on 110: a read adds him, and the save after an Undo
    // stores that roster on top of the Ball left.
    fake.roster = async id => (id === game.awayTeamId ? grown : home)
    expect(await first.reload()).equals(true)
    expect(first.undo().problems).deep.equals([])
    await first.flush()

    const opened = await new ServerScoringSource(fake).open(
      game,
      [],
      home,
      undefined,
      { standInSides: ['away'] }
    )
    expect(
      opened.actions.map(action =>
        action.type === 'lineup' ? action.kind : action.type
      )
    ).deep.equals(['pitch', 'roster'])
    const nothingToUndo = (): void => {
      expect(
        opened.undo().problems.map(problem => problem.message)
      ).deep.equals(['Nothing to undo'])
    }
    expect(opened.undo().problems).deep.equals([])
    expect(opened.state.liveData.linescore.balls).equals(0)
    nothingToUndo()
    await opened.flush()
    await opened.reload()
    expect(opened.state.liveData.boxscore.teams.away.players).includes(110)
    nothingToUndo()
  })

  describe('an Undo over a stored roster nobody scored, with sides standing in', function () {
    const joins = (gumboId: number): RosterEntry =>
      asRosterEntry({
        ...away[0],
        userId: userIdOfGumbo(gumboId),
        gumboId,
        shortName: gumboId === 110 ? 'Babe Ruth' : 'Lou Gehrig'
      })
    const without = (entries: RosterEntry[], gumboId: number): RosterEntry[] =>
      entries.filter(entry => entry.gumboId !== gumboId)
    /** On each side the second player has left, and a tenth has joined. */
    const since: Record<Side, RosterEntry[]> = {
      away: [...without(away, 102), joins(110)],
      home: [...without(home, 202), joins(210)]
    }
    const close: ScoringAction = { type: 'gameFlow', kind: 'closePlay' }

    /**
     * A game that stores `scored` and then a roster for each of `reads`, as a
     * read found them, opened where the rosters of `standInSides` cannot be
     * read. `reopen` opens it so again.
     */
    async function opened(
      standInSides: Side[],
      scored: (writer: ScoringSession) => ScoringAction[],
      reads = [since]
    ): Promise<{
      session: ScoringSession
      reopen: () => Promise<ScoringSession>
    }> {
      const store = memoryStore()
      const { client: fake } = client(async () => none, store)
      const writer = await new ServerScoringSource(fake).open(game, away, home)
      const kept = scored(writer)
      const apply = (action: ScoringAction): void => {
        expect(writer.apply(action).problems).deep.equals([])
      }
      kept.forEach(apply)
      for (const found of reads) {
        // A read saves nothing: the Undo of a pitch stores its roster.
        apply({ type: 'pitch', call: 'B' })
        await writer.flush()
        fake.roster = async id =>
          id === game.awayTeamId ? found.away : found.home
        expect(await writer.reload()).equals(true)
        expect(writer.undo().problems).deep.equals([])
      }
      await writer.flush()
      const read = (side: Side): RosterEntry[] =>
        standInSides.includes(side)
          ? []
          : (reads.at(-1) ?? { away, home })[side]
      const reopen = async (): Promise<ScoringSession> =>
        await new ServerScoringSource(fake).open(
          game,
          read('away'),
          read('home'),
          undefined,
          { standInSides }
        )
      const session = await reopen()
      expect(session.actions.slice(0, kept.length)).deep.equals(kept)
      expect(session.actions.at(-1)).deep.include({ kind: 'roster' })
      return { session, reopen }
    }
    const players = (session: ScoringSession, side: Side): number[] =>
      [...session.state.liveData.boxscore.teams[side].players].sort(
        (a, b) => a - b
      )
    function expectSince(session: ScoringSession, when: string): void {
      expect(players(session, 'away'), when).deep.equals([
        101, 103, 104, 105, 106, 107, 108, 109, 110
      ])
      expect(players(session, 'home'), when).deep.equals([
        201, 203, 204, 205, 206, 207, 208, 209, 210
      ])
      for (const side of ['away', 'home'] as const)
        expect(order(session, side), when).not.includes(
          side === 'away' ? 102 : 202
        )
    }

    for (const standInSides of [['away'], ['away', 'home']] as Side[][]) {
      const which = standInSides.join(' and ')
      it(`keeps who left out and who joined in, with ${which} standing in`, async () => {
        const { session } = await opened(standInSides, () => [
          { type: 'pitch', call: 'B' }
        ])
        expectSince(session, 'as opened')
        expect(session.undo().problems).deep.equals([])
        expect(session.state.liveData.linescore.balls).equals(0)
        expectSince(session, 'after the Undo')
        expect(
          session.undo().problems.map(problem => problem.message)
        ).deep.equals(['Nothing to undo'])
        expectSince(session, 'with nothing left to undo')
        expect(
          session.apply({ type: 'pitch', call: 'C' }).problems
        ).deep.equals([])
        expect(session.undo().problems).deep.equals([])
        expectSince(session, 'after another pitch and its Undo')
      })

      it(`waits for a play the Undo opens again to be over, with ${which} standing in`, async () => {
        const { session } = await opened(standInSides, () => [
          { type: 'result', eventType: 'hit_by_pitch' },
          close
        ])
        expect(session.undo().problems).deep.equals([])
        expect(session.playUnderWay).equals(true)
        expect(players(session, 'away')).includes(102)
        expect(session.apply(close).problems).deep.equals([])
        expectSince(session, 'once it is over')
      })
    }

    it('puts who left and who joined back from the rosters once a play the Undo opened again is over, after leaving the game too', async () => {
      const { session, reopen } = await opened([], () => [
        { type: 'result', eventType: 'hit_by_pitch' },
        close
      ])
      expect(session.undo().problems).deep.equals([])
      expect(session.playUnderWay).equals(true)
      await session.flush()
      const again = await reopen()
      expect(again.playUnderWay).equals(true)
      expect(players(again, 'away')).includes(102)
      expect(again.apply(close).problems).deep.equals([])
      expectSince(again, 'once it is over')
      await again.flush()
      expectSince(await reopen(), 'opened once more')
    })

    for (const standInSides of [[], ['away']] as Side[][])
      it(`returns a player marked out and back in after the step to his place, not the bench, with ${standInSides.length === 0 ? 'no side' : 'away'} standing in`, async () => {
        const { session } = await opened(
          standInSides,
          writer => {
            expect(order(writer, 'away')[1]).equals(102)
            return [{ type: 'pitch', call: 'B' }]
          },
          [
            { away: without(away, 102), home },
            { away, home }
          ]
        )
        const fielded = (): boolean =>
          Object.values(
            session.state.liveData.boxscore.teams.away.defense
          ).includes(102)
        expect(players(session, 'away')).includes(102)
        expect(order(session, 'away')).not.includes(102)
        expect(fielded()).equals(false)
        expect(session.undo().problems).deep.equals([])
        expect(order(session, 'away')).deep.equals([
          101, 102, 103, 104, 105, 106, 107, 108, 109
        ])
        expect(fielded()).equals(true)
        expect(
          session.undo().problems.map(problem => problem.message)
        ).deep.equals(['Nothing to undo'])
      })

    it('takes a player who left out also when the roster that says so still waits for its at-bat', async () => {
      const { session } = await opened(
        ['away'],
        writer => {
          const setup = setupOf(writer.state)
          for (const team of [setup.sides.away, setup.sides.home]) {
            const gone = team === setup.sides.away ? 102 : 202
            team.players = team.players.filter(id => id !== gone)
            team.battingOrder = team.battingOrder.filter(id => id !== gone)
            for (const position of POSITIONS)
              if (team.defense[position] === gone) team.defense[position] = null
          }
          return [
            { type: 'pitch', call: 'B' },
            {
              type: 'lineup',
              kind: 'roster',
              setup,
              effectiveAtBat: 1,
              effectiveSides: ['away']
            }
          ]
        },
        []
      )
      expect(order(session, 'away')).includes(102)
      expect(session.undo().problems).deep.equals([])
      expect(session.state.liveData.linescore.balls).equals(0)
      expect(players(session, 'away')).not.includes(102)
      expect(order(session, 'away')).not.includes(102)
      // It said nothing of the home side.
      expect(order(session, 'home')).includes(202)
      for (const action of [
        { type: 'result', eventType: 'hit_by_pitch' } as const,
        close
      ])
        expect(session.apply(action).problems).deep.equals([])
      expect(order(session, 'away')).not.includes(102)
    })

    it('takes back a corrected jersey, though the roster above it changed that player too', async () => {
      const { session } = await opened([], writer => {
        const added: ScoringAction = {
          type: 'lineup',
          kind: 'addPlayer',
          side: 'away',
          player: 110,
          name: 'Babe Ruth',
          jersey: '3'
        }
        const setup = setupOf(writer.state)
        setup.players[110] = {
          ...setup.players[101],
          id: 110,
          fullName: 'Babe Ruth',
          jersey: '42',
          local: true
        }
        setup.sides.away.players.push(110)
        setup.tagOrder.push(110)
        return [
          added,
          { type: 'lineup', kind: 'roster', setup, keepSlot: true }
        ]
      })
      expect(session.state.gameData.players[110]).deep.include({
        jersey: '42',
        local: false
      })
      expect(session.undo().problems).deep.equals([])
      expect(session.state.gameData.players[110]).deep.include({
        jersey: '3',
        local: false
      })
      expectSince(session, 'after the Undo')
    })

    it('takes back the scorer’s own order, and no more', async () => {
      const { session } = await opened(['away'], writer => {
        const setup = setupOf(writer.state)
        setup.sides.away.battingOrder.reverse()
        return [{ type: 'lineup', kind: 'roster', setup, keepSlot: true }]
      })
      const first = [101, 103, 104, 105, 106, 107, 108, 109]
      expect(order(session, 'away')).deep.equals([...first].reverse())
      expect(session.undo().problems).deep.equals([])
      expect(order(session, 'away')).deep.equals(first)
      expectSince(session, 'after the Undo')
    })
  })

  it('keeps actual rosters without manufactured players on ordinary scoring entry', async function () {
    const { client: fake } = client(async () => none)
    for (const count of [0, 8]) {
      const session = await new ServerScoringSource(fake).open(
        game,
        away,
        home.slice(0, count)
      )
      expect(session.state.liveData.boxscore.teams.home.players).has.length(
        count
      )
      expect(
        Object.values(session.state.gameData.players).some(
          player => player.local
        )
      ).equals(false)
      // Eight take the field with a stand-in at the ninth position; none
      // leave nobody to pitch.
      expect(
        session
          .apply({ type: 'pitch', call: 'B' })
          .problems.map(problem => problem.message)
      ).deep.equals(count === 0 ? ['Missing pitcher'] : [])
    }
    const session = await new ServerScoringSource(fake).open(game, [], home)
    expect(session.state.liveData.linescore.offense.batter).equals(null)
    expect(
      session.apply({ type: 'pitch', call: 'B' }).problems[0].message
    ).equals('No players in lineup')
  })
  it('opens a new game from each team’s default', async function () {
    const { client: fake, asked } = client(async teamId =>
      teamId === 'away' ? reversed : none
    )
    const session = await new ServerScoringSource(fake).open(game, away, home)
    expect(asked.sort()).deep.equals(['away', 'home'])
    expect(order(session, 'away')).deep.equals([
      109, 108, 107, 106, 105, 104, 103, 102, 101
    ])
    expect(order(session, 'home')).deep.equals([
      201, 202, 203, 204, 205, 206, 207, 208, 209
    ])
    const pitcher = session.state.liveData.boxscore.teams.away.defense.P
    expect(session.state.gameData.players[pitcher!].id).equals(101)
  })

  it('folds with the rules this device’s unsent plays were scored under, whichever read it is, and with the game’s once they are sent', async function () {
    const theirs = softballGame({ homeRunLimit: 3 })
    const ours = softballGame({ homeRunLimit: 5 })
    const store = memoryStore()
    const { client: fake } = client(async () => none, store)
    const current = { ...game, rules: theirs }
    fake.game = async () => current
    let unsent: typeof ours | undefined = ours
    fake.scoredRules = async () => unsent
    // Opened again on a copy that already has the other scorer's answer.
    const session = await new ServerScoringSource(fake).open(
      current,
      away,
      home
    )
    expect(session.state.gameData.rules).deep.equals(ours)
    // Read again, as another scorer's notice or a reconnect makes it.
    await session.reload()
    expect(session.state.gameData.rules).deep.equals(ours)
    unsent = undefined
    await session.reload()
    expect(session.state.gameData.rules).deep.equals(theirs)
  })

  it('starts a side from its roster when its default fails to load', async function () {
    const { client: fake } = client(async teamId => {
      if (teamId === 'away') throw new HttpError('internal', 'down')
      return none
    })
    const session = await new ServerScoringSource(fake).open(game, away, home)
    expect(order(session, 'away')).deep.equals([
      101, 102, 103, 104, 105, 106, 107, 108, 109
    ])
  })

  it('rebuilds a game that has records from them, whatever the default', async function () {
    const store = memoryStore()
    const first = await ScoringSession.open(store, 'g1', {
      gamePk: 'g1',
      teams: teamsOf(game),
      setup: startingSetup(game, away, home),
      rules: BASEBALL_GAME_RULES
    })
    expect(first.apply({ type: 'pitch', call: 'B' }).problems).deep.equals([])
    await first.flush()
    const { client: fake } = client(async () => reversed, store)
    const session = await new ServerScoringSource(fake).open(game, away, home)
    expect(order(session, 'away')).deep.equals([
      101, 102, 103, 104, 105, 106, 107, 108, 109
    ])
    expect(session.state.liveData.linescore.balls).equals(1)
  })
  it('routes server tag operations and retains development tags through reopening', async () => {
    const serverClient = new TeamStationClient({ baseUrl: '/api/v1' })
    serverClient.tagChoices = async () => ({
      recent: ['great pitch'],
      popular: []
    })
    serverClient.saveEventTag = async (_gameId, targetId, tag) => ({
      targetId,
      tag,
      revision: '1'
    })
    const server = new ServerScoringSource(serverClient)
    expect((await server.tagChoices()).recent).deep.equals(['great pitch'])
    const source = new DevelopmentScoringSource()
    const session = await source.open(game, away, home)
    session.apply({ type: 'pitch', call: 'B' })
    await session.flush()
    const target = session.eventTargets[0]
    expect(await server.saveTag(session, target.id, 'great pitch')).deep.equals(
      { targetId: target.id, tag: 'great pitch', revision: '1' }
    )
    const saved = await source.saveTag(
      session,
      target.id,
      'Great Pitch',
      'actor'
    )
    session.setEventTag(saved.targetId, saved.tag)
    expect((await source.tagChoices('actor')).recent).deep.equals([
      'great pitch'
    ])
    const reopened = await source.open(game, away, home)
    expect(reopened.eventTargets[0].tag).equals('great pitch')
    reopened.undo()
    await reopened.flush()
    expect((await source.tagChoices('actor')).popular).deep.equals([])
    expect((await source.tagChoices('actor')).recent).deep.equals([
      'great pitch'
    ])
    const empty = await source.open(game, away, home)
    await source.saveTag(empty, 'missing_target', null, 'actor')
  })
})

describe('a new game opened before a roster is read', function () {
  const BACKWARDS = [109, 108, 107, 106, 105, 104, 103, 102, 101]
  const LISTED = [101, 102, 103, 104, 105, 106, 107, 108, 109]
  const HOME = [201, 202, 203, 204, 205, 206, 207, 208, 209]
  const pitcher = (session: ScoringSession, side: Side): number | undefined =>
    session.state.liveData.boxscore.teams[side].defense.P ?? undefined

  /** The game opened with the visitors standing in, on `defaults`. */
  async function openedLate(
    fake: TeamStationClient,
    defaults: DefaultLineups,
    told: DefaultLineups[] = []
  ): Promise<ScoringSession> {
    const session = await new ServerScoringSource(fake).open(
      game,
      [],
      home,
      undefined,
      {
        standInSides: ['away'],
        defaults,
        onDefaults: read => {
          told.push(read)
        }
      }
    )
    expect(order(session, 'away')).deep.equals([])
    expect(order(session, 'home')).deep.equals(HOME)
    return session
  }

  it('fills the side from its default lineup once its roster is read (U1)', async function () {
    const { client: fake } = client(async teamId =>
      teamId === 'away' ? reversed : none
    )
    const session = await openedLate(fake, {
      away: reversed.lineup,
      home: null
    })
    const homeBefore = setupOf(session.state).sides.home
    expect(await session.reload()).equals(true)
    expect(order(session, 'away')).deep.equals(BACKWARDS)
    expect(pitcher(session, 'away')).equals(101)
    expect(setupOf(session.state).sides.home).deep.equals(homeBefore)
    expect(session.actions).deep.equals([])
    expect(session.pending).equals(0)
  })

  it('fills the side in its roster’s order when it has no default (U2)', async function () {
    const { client: fake } = client(async () => none)
    const session = await openedLate(fake, { away: null, home: null })
    expect(await session.reload()).equals(true)
    expect(order(session, 'away')).deep.equals(LISTED)
    expect(order(session, 'home')).deep.equals(HOME)
    expect(session.actions).deep.equals([])
  })

  it('fills the side on the next read when the plays failed after the rosters were read (U3)', async function () {
    const { client: fake } = client(async teamId =>
      teamId === 'away' ? reversed : none
    )
    const session = await openedLate(fake, { away: null, home: null })
    let down = true
    fake.gameEvents = async () => {
      if (down) throw new HttpError('unavailable', 'down')
      return { plays: [], currentPlay: null }
    }
    let failure: unknown
    await session.reload().catch((caught: unknown) => {
      failure = caught
    })
    expect(failure).instanceOf(HttpError)
    expect(order(session, 'away')).deep.equals([])
    down = false
    expect(await session.reload()).equals(true)
    expect(order(session, 'away')).deep.equals(BACKWARDS)
  })

  it('fills the side from the default read at the open when it fails to load again, and reads it no more (U4)', async function () {
    const { client: fake, asked } = client(async () => {
      throw new HttpError('unavailable', 'down')
    })
    const session = await openedLate(fake, {
      away: reversed.lineup,
      home: null
    })
    expect(asked).deep.equals([])
    expect(await session.reload()).equals(true)
    expect(order(session, 'away')).deep.equals(BACKWARDS)
    expect(pitcher(session, 'away')).equals(101)
    expect([...asked].sort()).deep.equals(['away', 'home'])
    expect(await session.reload()).equals(false)
    expect(asked.length).equals(2)
  })

  it('gives the defaults it filled a side from once, on that read alone (U6)', async function () {
    const { client: fake } = client(async teamId =>
      teamId === 'away' ? reversed : none
    )
    const told: DefaultLineups[] = []
    const session = await openedLate(fake, { away: null, home: null }, told)
    expect(told).deep.equals([])
    await session.reload()
    expect(told).deep.equals([{ away: reversed.lineup, home: null }])
    await session.reload()
    expect(told.length).equals(1)
  })

  it('reads no defaults again when no side stood in (U6)', async function () {
    const { client: fake, asked } = client(async () => reversed)
    const told: DefaultLineups[] = []
    const session = await new ServerScoringSource(fake).open(
      game,
      away,
      home,
      undefined,
      {
        defaults: { away: null, home: null },
        onDefaults: read => {
          told.push(read)
        }
      }
    )
    expect(await session.reload()).equals(false)
    expect(told).deep.equals([])
    expect(asked).deep.equals([])
    expect(order(session, 'away')).deep.equals(LISTED)
  })

  it('fills a game handed over unfilled on its next read, though no side stands in (U6)', async function () {
    const { client: fake, asked } = client(async teamId =>
      teamId === 'away' ? reversed : none
    )
    const told: DefaultLineups[] = []
    const session = await new ServerScoringSource(fake).open(
      game,
      away,
      home,
      {
        events: { plays: [], currentPlay: null },
        defaults: { away: null, home: null },
        partial: true
      },
      {
        onDefaults: read => {
          told.push(read)
        }
      }
    )
    expect(order(session, 'away')).deep.equals(LISTED)
    expect(asked).deep.equals([])
    expect(told).deep.equals([])
    expect(await session.reload()).equals(true)
    expect(order(session, 'away')).deep.equals(BACKWARDS)
    expect(told).deep.equals([{ away: reversed.lineup, home: null }])
  })
})

describe('a late side’s default lineup', function () {
  const BACKWARDS = [109, 108, 107, 106, 105, 104, 103, 102, 101]
  const LISTED = [101, 102, 103, 104, 105, 106, 107, 108, 109]

  /** Opened with the visitors standing in, and what it was told since. */
  async function openedLate(
    fake: TeamStationClient,
    away: DefaultLineups['away'] = null
  ): Promise<{
    session: ScoringSession
    told: Array<[DefaultLineups, boolean]>
  }> {
    const told: Array<[DefaultLineups, boolean]> = []
    const session = await new ServerScoringSource(fake).open(
      game,
      [],
      home,
      undefined,
      {
        standInSides: ['away'],
        defaults: { away, home: null },
        onDefaults: (defaults, partial) => {
          told.push([defaults, partial])
        }
      }
    )
    return { session, told }
  }

  it('fills the side from its roster when nobody answers for its default, and takes that up once it is read', async function () {
    let down = true
    const { client: fake, asked } = client(async teamId => {
      if (down) throw new HttpError('unavailable', 'down')
      return teamId === 'away' ? reversed : none
    })
    const { session, told } = await openedLate(fake)
    expect(await session.reload()).equals(true)
    expect(order(session, 'away')).deep.equals(LISTED)
    expect(told).deep.equals([[{ away: null, home: null }, true]])
    down = false
    expect(await session.reload()).equals(true)
    expect(order(session, 'away')).deep.equals(BACKWARDS)
    expect(told[1]).deep.equals([{ away: reversed.lineup, home: null }, false])
    const reads = asked.length
    expect(await session.reload()).equals(false)
    expect(asked.length, 'not asked for again').equals(reads)
  })

  it('takes a refusal for none, and does not ask again', async function () {
    const { client: fake, asked } = client(async () => {
      throw new HttpError('forbidden', 'not yours')
    })
    const { session, told } = await openedLate(fake)
    expect(await session.reload()).equals(true)
    expect(order(session, 'away')).deep.equals(LISTED)
    expect(told).deep.equals([[{ away: null, home: null }, false]])
    await session.reload()
    expect(asked.length).equals(2)
  })

  it('leaves out a default cleared since the open', async function () {
    const { client: fake } = client(async () => none)
    const { session } = await openedLate(fake, reversed.lineup)
    expect(await session.reload()).equals(true)
    expect(order(session, 'away')).deep.equals(LISTED)
  })

  it('asks for the defaults beside the rosters, and waits for a stalled one no longer than the open does', async function () {
    const { client: fake, asked } = client(
      async () => await new Promise<never>(() => undefined)
    )
    const { session, told } = await openedLate(fake)
    const roster = fake.roster.bind(fake)
    let give = (): void => undefined
    const held = new Promise<void>(resolve => {
      give = resolve
    })
    fake.roster = async (...args: Parameters<typeof roster>) => {
      await held
      return await roster(...args)
    }
    const reading = session.reload()
    for (let turn = 0; turn < 5; turn++)
      await new Promise(resolve => setTimeout(resolve, 0))
    expect([...asked].sort(), 'before a roster is read').deep.equals([
      'away',
      'home'
    ])
    give()
    expect(await reading).equals(true)
    expect(order(session, 'away')).deep.equals(LISTED)
    expect(told).deep.equals([[{ away: null, home: null }, true]])
  })

  it('neither waits for a default nor asks again once the game has begun', async function () {
    const store = memoryStore()
    const { client: fake, asked } = client(
      async () => await new Promise<never>(() => undefined),
      store
    )
    const { session } = await openedLate(fake)
    // Another device scores the first pitch.
    const other = await ScoringSession.open(store, game.id, {
      gamePk: game.id,
      teams: teamsOf(game),
      setup: startingSetup(game, away, home),
      rules: BASEBALL_GAME_RULES
    })
    other.apply({ type: 'pitch', call: 'B' })
    await other.flush()
    const waited = new Promise<string>(resolve => {
      setTimeout(() => {
        resolve('waited')
      }, DEFAULT_LINEUP_WAIT_MS - 200)
    })
    expect(await Promise.race([session.reload(), waited])).equals(true)
    expect(order(session, 'away')).deep.equals(LISTED)
    expect(session.state.liveData.linescore.balls).equals(1)
    const reads = asked.length
    other.apply({ type: 'pitch', call: 'B' })
    await other.flush()
    expect(await session.reload()).equals(true)
    expect(session.state.liveData.linescore.balls).equals(2)
    expect(asked.length).equals(reads)
  })

  it('leaves the lineup alone when the scorer plays while its default is waited for', async function () {
    const late: { answer?: () => Promise<typeof reversed> } = {}
    const { client: fake, asked } = client(async teamId => {
      if (teamId !== 'away') return none
      if (late.answer == null) throw new HttpError('unavailable', 'down')
      return await late.answer()
    })
    const { session, told } = await openedLate(fake)
    await session.reload()
    expect(order(session, 'away')).deep.equals(LISTED)
    let give = (): void => undefined
    const held = new Promise<typeof reversed>(resolve => {
      give = () => {
        resolve(reversed)
      }
    })
    late.answer = async () => await held
    const save = fake.saveGameEvents.bind(fake)
    let refusals = 1
    fake.saveGameEvents = async (...args: Parameters<typeof save>) => {
      if (refusals-- > 0)
        throw new HttpError('conflict', 'Scoring changed', { stale: true })
      return await save(...args)
    }
    const reads = asked.length
    const reloading = session.reload()
    while (asked.length === reads)
      await new Promise(resolve => setTimeout(resolve, 1))
    // Past the rosters and the plays, only the default is still out.
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(session.apply({ type: 'pitch', call: 'B' }).problems).deep.equals([])
    give()
    await reloading
    await session.flush()
    expect(refusals).equals(-1)
    expect(order(session, 'away')).deep.equals(LISTED)
    expect(session.state.liveData.linescore.balls).equals(1)
    expect(told.length).equals(1)
  })

  for (const swapped of [false, true])
    it(`never changes the lineup under a play not saved yet${swapped ? ', after a swap of its own' : ''}`, async function () {
      let down = true
      const { client: fake } = client(async teamId => {
        if (down) throw new HttpError('unavailable', 'down')
        return teamId === 'away' ? reversed : none
      })
      const opened = await openedLate(fake)
      await opened.session.reload()
      const { told } = opened
      // A swap hands the side on as it is: its roster's order, with its default
      // still wanted.
      const session = swapped
        ? await new ServerScoringSource(fake).open(game, away, home, {
            events: { plays: [], currentPlay: null },
            defaults: { away: null, home: null },
            partial: true
          })
        : opened.session
      down = false
      // The first save is refused, and the session reads the game again under
      // the pitch it still holds.
      const save = fake.saveGameEvents.bind(fake)
      let refusals = 1
      fake.saveGameEvents = async (...args: Parameters<typeof save>) => {
        if (refusals-- > 0)
          throw new HttpError('conflict', 'Scoring changed', { stale: true })
        return await save(...args)
      }
      expect(session.apply({ type: 'pitch', call: 'B' }).problems).deep.equals(
        []
      )
      await session.flush()
      expect(refusals).equals(-1)
      expect(order(session, 'away')).deep.equals(LISTED)
      expect(session.state.liveData.linescore.balls).equals(1)
      expect(told.length).equals(1)
    })
})

describe('the server scoring source’s clock (U43)', function () {
  /** Both sides' own rosters as their defaults: a game ready to score. */
  const ready = async (teamId: string): Promise<DefaultLineup> => {
    const rows = teamId === 'away' ? away : home
    return {
      lineup: {
        batters: rows.map(row => person(row.gumboId!)),
        defense: Object.fromEntries(
          POSITIONS.map((position, i) => [position, person(rows[i].gumboId!)])
        )
      },
      fromGameId: 'g0',
      setAt: '2026-09-28T12:00:00.000Z'
    }
  }

  it('stamps every action with its clock, and keeps that clock while asked', async function () {
    const { client: fake } = client(ready)
    const timers = new Set<unknown>()
    const clock = new ServerClock(
      async () => Date.parse('2026-09-28T18:00:30.000Z'),
      deviceStorage,
      {
        local: () => Date.parse('2026-09-28T18:00:00.000Z'),
        whenBack: () => {
          const timer = {}
          timers.add(timer)
          return () => timers.delete(timer)
        }
      }
    )
    const source = new ServerScoringSource(fake, clock)
    const stop = source.keepTime()
    expect(timers.size).equals(1)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(clock.offset).equals(30_000)
    const session = await source.open(game, away, home)
    expect(session.apply({ type: 'pitch', call: 'B' }).problems).deep.equals([])
    expect(
      (session.picture().current?.teamStation as { actionTimes?: string[] })
        .actionTimes
    ).deep.equals(['2026-09-28T18:00:30.000Z'])
    stop()
    expect(timers.size).equals(0)
  })

  it('reads the server’s clock through its client by default', async function () {
    const { client: fake } = client(ready)
    fake.serverTime = async () => Date.now() + 12_000
    const source = new ServerScoringSource(fake)
    await source.clock.measure()
    expect(source.clock.offset).within(11_000, 13_000)
  })
})

describe('the server scoring source after a swap of home and away', function () {
  it('replays on the new teams from any read after they change, reading their defaults once', async function () {
    const store = memoryStore()
    const { client: fake, asked } = client(async () => none, store)
    const session = await new ServerScoringSource(fake).open(game, away, home)
    expect(
      session.apply({
        type: 'lineup',
        kind: 'roster',
        setup: setupOf(session.state),
        confirmed: ['away', 'home']
      }).problems
    ).deep.equals([])
    await session.flush()
    const opened = asked.length

    // Read again with nothing changed: no new teams, no defaults read.
    await session.reload()
    expect(asked).length(opened)
    expect(session.state.gameData.teams.home.id).equals('home')

    // The server swaps the game: the game reads with its teams exchanged,
    // and the record on its new sides.
    const swapped = {
      ...game,
      homeTeamId: game.awayTeamId,
      awayTeamId: game.homeTeamId,
      homeTeamName: game.awayTeamName,
      awayTeamName: game.homeTeamName,
      unrostered: { away: [], home: [109] }
    }
    fake.game = async () => swapped
    const stored = store.games.get(game.id)!
    store.games.set(game.id, {
      ...stored,
      currentPlay: {
        ...stored.currentPlay!,
        teamStation: (stored.currentPlay as { teamStation?: unknown })
          .teamStation
      }
    })
    // A read the session throws away first, as a tag read does: the next
    // read still replays on the new teams.
    expect(await session.readEventTag('nothing')).equals(undefined)
    expect(await session.reload()).equals(true)
    expect(session.readOnly).equals(false)
    expect(session.state.gameData.teams.home).deep.include({
      id: 'away',
      name: 'Owls'
    })
    expect(session.state.liveData.linescore.offense.batter?.id).equals(201)
    // The new teams' defaults were read for the context, once.
    expect(asked.slice(opened)).members(['away', 'home'])
    await session.reload()
    expect(asked).length(opened + 2)
    expect(session.readOnly).equals(false)
  })

  it('reads the game and its plays again when a swap lands between them', async function () {
    const store = memoryStore()
    const { client: fake } = client(async () => none, store)
    const session = await new ServerScoringSource(fake).open(game, away, home)
    session.apply({
      type: 'lineup',
      kind: 'roster',
      setup: setupOf(session.state),
      confirmed: ['away', 'home']
    })
    await session.flush()
    const swapped = {
      ...game,
      homeTeamId: game.awayTeamId,
      awayTeamId: game.homeTeamId,
      homeTeamName: game.awayTeamName,
      awayTeamName: game.homeTeamName
    }
    // The reload reads the game with its old teams; the swap then commits
    // before its plays are read.
    let reads = 0
    fake.game = async () => {
      reads++
      if (reads > 1) return swapped
      const stored = store.games.get(game.id)!
      store.games.set(game.id, {
        ...stored,
        currentPlay: {
          ...stored.currentPlay!,
          teamStation: (stored.currentPlay as { teamStation?: unknown })
            .teamStation
        }
      })
      return game
    }
    expect(await session.reload()).equals(true)
    expect(session.readOnly).equals(false)
    expect(session.state.gameData.teams.home.id).equals('away')
    expect(session.state.liveData.linescore.offense.batter?.id).equals(201)
  })
})

describe('the server scoring source on a swap of its own', function () {
  it('opens on the swapped documents unread, and saves as the session built the change', async function () {
    const store = memoryStore()
    const seed = await ScoringSession.open(store, game.id, {
      gamePk: game.id,
      teams: teamsOf(game),
      setup: startingSetup(game, away, home),
      rules: BASEBALL_GAME_RULES
    })
    seed.apply({
      type: 'lineup',
      kind: 'roster',
      setup: setupOf(seed.state),
      confirmed: ['away', 'home']
    })
    await seed.flush()
    const { client: fake, asked } = client(async () => none, store)
    let reads = 0
    const saves: Array<Record<string, unknown>> = []
    fake.gameEvents = async gameId => {
      reads++
      return await store.load(gameId)
    }
    fake.saveGameEvents = async (gameId, change) => {
      saves.push(change as unknown as Record<string, unknown>)
      return await store.save(gameId, change)
    }
    // The documents the queue wrote swapped (`CachingClient.queueSwap`),
    // which sends each save behind the swap itself.
    const session = await new ServerScoringSource(fake).open(game, away, home, {
      events: {
        ...store.games.get(game.id)!,
        lineupsDigest: 'queued:1',
        generation: 2
      },
      defaults: { away: null, home: null }
    })
    // Nothing read: not the plays, not the defaults.
    expect(reads).equals(0)
    expect(asked).deep.equals([])
    expect(session.generation).equals(2)
    expect(session.apply({ type: 'pitch', call: 'B' }).problems).deep.equals([])
    await session.flush()
    expect(saves).to.have.length(1)
    expect(saves[0]).deep.include({ lineupsBase: 'queued:1', generation: 2 })
    expect(reads).equals(0)
  })
})

describe('the in-memory store', function () {
  it('keeps a game unnamed with its names beside it, and reopens it named', async () => {
    const store = memoryStore()
    const first = await ScoringSession.open(store, game.id, {
      gamePk: game.id,
      teams: teamsOf(game),
      setup: startingSetup(game, away, home),
      rules: BASEBALL_GAME_RULES
    })
    for (const call of ['S', 'S', 'S'] as const)
      expect(first.apply({ type: 'pitch', call }).problems).deep.equals([])
    first.apply({ type: 'gameFlow', kind: 'closePlay' })
    await first.flush()
    // Kept as a session sends it: nobody's name in the documents.
    const kept = JSON.stringify(store.games.get(game.id))
    expect(kept).not.include('Player 101')
    expect(store.names.get(game.id)?.get(101)).equals('Player 101')
    const loaded = await store.load(game.id)
    expect(loaded.plays[0].matchup?.batter).deep.equals({
      id: 101,
      fullName: 'Player 101'
    })
    const again = await ScoringSession.open(store, game.id, {
      gamePk: game.id,
      teams: teamsOf(game),
      setup: startingSetup(game, away, home),
      rules: BASEBALL_GAME_RULES
    })
    expect(again.state.gameData.players[101].fullName).equals('Player 101')
    expect(
      again.state.liveData.plays.allPlays[0].matchup.batter.fullName
    ).equals('Player 101')
    // A game it never kept reads empty.
    expect(await store.load('nothing')).deep.equals({
      plays: [],
      currentPlay: null
    })
  })
})

describe('the server scoring source and the game’s rules', function () {
  const iprideC = softballGame({ homeRunLimit: 1 })
  const iprideA = softballGame({ homeRunLimit: 5 })
  /** Ten players, for a game with ten fielders. */
  const tenOf = (first: number): RosterEntry[] => [
    ...roster(first),
    asRosterEntry({
      ...roster(first)[0],
      userId: userIdOfGumbo(first + 9),
      gumboId: first + 9,
      shortName: `Player ${first + 9}`
    })
  ]
  const away10 = tenOf(101)
  const home10 = tenOf(201)
  /** A client whose game is `served`, recording each change it is asked to save. */
  function ruled(
    served: () => typeof game,
    defaults: (teamId: string) => Promise<DefaultLineup> = async () => none
  ): { fake: TeamStationClient; saved: SaveChange[] } {
    const store = memoryStore()
    const { client: fake } = client(defaults, store)
    const saved: SaveChange[] = []
    fake.game = async () => served()
    fake.roster = async id => (id === game.awayTeamId ? away10 : home10)
    fake.saveGameEvents = async (gameId, change) => {
      saved.push(change)
      return await store.save(gameId, change)
    }
    return { fake, saved }
  }

  it('folds with the rules its game detail serves, and posts them', async function () {
    const detail = { ...game, rules: iprideC }
    const { fake, saved } = ruled(() => detail)
    const session = await new ServerScoringSource(fake).open(
      detail,
      away10,
      home10
    )
    expect(session.state.gameData.rules).deep.equals(iprideC)
    expect(session.apply({ type: 'pitch', call: 'B' }).problems).deep.equals([])
    await session.flush()
    expect(saved).not.have.length(0)
    for (const change of saved) expect(change.rules).deep.equals(iprideC)
  })

  it('opens a ten-fielder game with the default’s SF in the setup, and folds a Baseball game without one', async function () {
    const tenth: DefaultLineup = {
      lineup: {
        batters: [101, 102, 103, 104, 105, 106, 107, 108, 109, 110].map(person),
        defense: {
          P: person(101),
          C: person(102),
          '1B': person(103),
          '2B': person(104),
          '3B': person(105),
          SS: person(106),
          LF: person(107),
          CF: person(108),
          RF: person(109),
          SF: person(110)
        }
      },
      fromGameId: 'g0',
      setAt: '2026-09-28T12:00:00.000Z'
    }
    const defaults = async (teamId: string): Promise<DefaultLineup> =>
      teamId === game.awayTeamId ? tenth : none
    const detail = { ...game, rules: iprideC }
    const { fake } = ruled(() => detail, defaults)
    const session = await new ServerScoringSource(fake).open(
      detail,
      away10,
      home10
    )
    const defense = session.state.liveData.boxscore.teams.away
      .defense as Record<string, number | null>
    expect(defense.SF).equals(110)
    // Folded as Baseball, nine fielders: there is no SF.
    const { fake: plain } = ruled(() => game, defaults)
    const baseball = await new ServerScoringSource(plain).open(
      game,
      away10,
      home10
    )
    expect(
      baseball.state.liveData.boxscore.teams.away.defense
    ).not.to.have.property('SF')
  })

  it('folds a detail with no rules as Baseball, and posts no rules for it', async function () {
    const { fake, saved } = ruled(() => game)
    const session = await new ServerScoringSource(fake).open(game, away, home)
    expect(session.state.gameData.rules).deep.equals(BASEBALL_GAME_RULES)
    expect(session.apply({ type: 'pitch', call: 'B' }).problems).deep.equals([])
    await session.flush()
    expect(saved).not.have.length(0)
    for (const change of saved) expect(change).not.to.have.property('rules')
  })

  it('rebases on the rules a refusal names: re-reads the game, folds with its rules and posts them', async function () {
    let detail = { ...game, rules: iprideC }
    const { fake, saved } = ruled(() => detail)
    const session = await new ServerScoringSource(fake).open(
      detail,
      away10,
      home10
    )
    expect(session.apply({ type: 'pitch', call: 'B' }).problems).deep.equals([])
    await session.flush()
    // An admin re-applies the rules under the session: the game now serves
    // iPride A, and the next save is refused as stale.
    detail = { ...game, rules: iprideA }
    const save = fake.saveGameEvents.bind(fake)
    let refused = 0
    fake.saveGameEvents = async (gameId, change, handoff) => {
      if (refused === 0) {
        refused++
        saved.push(change)
        throw new HttpError(
          'conflict',
          "This game's rules changed since it was opened",
          { stale: true, reason: 'rulesChanged', rules: iprideA }
        )
      }
      return await save(gameId, change, handoff)
    }
    expect(session.apply({ type: 'pitch', call: 'C' }).problems).deep.equals([])
    await session.flush()
    expect(refused).equals(1)
    expect(saved.at(-2)?.rules).deep.equals(iprideC)
    expect(saved.at(-1)?.rules).deep.equals(iprideA)
    expect(session.state.gameData.rules).deep.equals(iprideA)
    // Both pitches are kept, the second played again on the re-read game.
    expect(session.actions).deep.equals([
      { type: 'pitch', call: 'B' },
      { type: 'pitch', call: 'C' }
    ])
    expect(session.pending).equals(0)
  })

  it('takes the refusal of a save with no rules, from a detail served without them, as one of rules: re-reads the game, folds with its rules and posts them', async function () {
    // The phone's stored detail is from before Game Rules: no rules, so the
    // session folds as Baseball and its saves carry none. The game is
    // iPride C now, and the server refuses such a save with its rules.
    let detail = game
    const { fake, saved } = ruled(() => detail)
    const session = await new ServerScoringSource(fake).open(
      game,
      away10,
      home10
    )
    expect(session.state.gameData.rules).deep.equals(BASEBALL_GAME_RULES)
    detail = { ...game, rules: iprideC }
    const save = fake.saveGameEvents.bind(fake)
    let refused = 0
    fake.saveGameEvents = async (gameId, change, handoff) => {
      if (change.rules === undefined) {
        refused++
        saved.push(change)
        throw new HttpError(
          'conflict',
          "This game's rules changed since it was opened",
          { stale: true, reason: 'rulesChanged', rules: iprideC }
        )
      }
      return await save(gameId, change, handoff)
    }
    expect(session.apply({ type: 'pitch', call: 'B' }).problems).deep.equals([])
    await session.flush()
    expect(refused).greaterThan(0)
    expect(saved[0]).not.to.have.property('rules')
    expect(saved.at(-1)?.rules).deep.equals(iprideC)
    expect(session.state.gameData.rules).deep.equals(iprideC)
    // The pitch is kept, played again on the re-read game.
    expect(session.actions).deep.equals([{ type: 'pitch', call: 'B' }])
    expect(session.problem).equals(null)
    expect(session.pending).equals(0)
  })

  it('rebuilds plays at the times they were scored under rules it is given, else now, never before the stored ones', async function () {
    const time = (minute: number): string =>
      new Date(Date.UTC(2026, 3, 1, 18, minute)).toISOString()
    let now = time(0)
    const context = {
      gamePk: game.id,
      teams: teamsOf(game),
      setup: startingSetup(game, away, home),
      rules: BASEBALL_GAME_RULES
    }
    const options = { now: () => new Date(now) }
    const server = memoryStore()
    const scorer = await ScoringSession.open(server, game.id, context, options)
    const log: SessionLog = { actions: [], times: [] }
    const walk: ScoringAction[] = [
      ...Array.from(
        { length: 4 },
        () => ({ type: 'pitch', call: 'B' }) as const
      ),
      { type: 'gameFlow', kind: 'closePlay' }
    ]
    /** A walk, an action a minute. */
    const walks = (session: ScoringSession, from: number): void => {
      for (const [index, action] of walk.entries()) {
        now = time(from + index)
        expect(session.apply(action).problems).deep.equals([])
        log.actions.push(action)
        log.times.push(now)
      }
    }
    walks(scorer, 0)
    await scorer.flush()
    const served = await server.load(game.id)
    // Opened again twenty minutes on: a player more is on each team by then,
    // which the open puts in the log ahead of the second walk.
    now = time(20)
    const again = await ScoringSession.open(server, game.id, context, {
      ...options,
      reconcileSetup: (setup, state) =>
        reconcileRoster(
          setup,
          teamsOf(game),
          { away: away10, home: home10 },
          { away: [], home: [] },
          { away: [], home: [] },
          appearedIn(state)
        )
    })
    expect(again.actions.map(action => action.type)).deep.equals([
      'pitch',
      'pitch',
      'pitch',
      'pitch',
      'gameFlow',
      'lineup'
    ])
    log.actions.push(again.actions[5])
    log.times.push(now)
    walks(again, 21)
    const reads: GameReads = {
      game: async () => game,
      roster: async teamId => (teamId === game.awayTeamId ? away10 : home10),
      defaults: async () => ({}),
      server: async () => served
    }
    /** When each action plays. */
    const played = (change: SaveChange | null): string[] =>
      [...(change?.plays ?? []), change?.currentPlay].flatMap(play => {
        const stamp = (
          play as {
            teamStation?: { actionTimes?: string[]; playbackTimes?: string[] }
          } | null
        )?.teamStation
        return stamp?.playbackTimes ?? stamp?.actionTimes ?? []
      })
    const started = Date.now()
    const plain = played(await rebuildGameEvents(game.id, log, reads))
    expect(plain.slice(0, 5)).deep.equals(log.times.slice(0, 5))
    expect(plain).length(11)
    for (const at of plain.slice(5)) expect(Date.parse(at)).at.least(started)
    const given = await rebuildGameEvents(
      game.id,
      log,
      reads,
      BASEBALL_GAME_RULES
    )
    expect(played(given)).deep.equals(log.times)
    // All but the tag identities each fold gives its events afresh.
    const scored = (change: SaveChange | null): string =>
      JSON.stringify([change?.plays, change?.currentPlay], (key, value) =>
        key === 'tagTargets' ? undefined : value
      )
    expect(
      scored(await rebuildGameEvents(game.id, log, reads, BASEBALL_GAME_RULES))
    ).equals(scored(given))
  })

  it('rebuilds a queued log under the rules it is given, else the copy’s, and posts none when neither has any', async function () {
    // The server's copy holds a ball, scored on this build.
    const server = memoryStore()
    const scorer = await ScoringSession.open(server, game.id, {
      gamePk: game.id,
      teams: teamsOf(game),
      setup: startingSetup(game, away, home),
      rules: BASEBALL_GAME_RULES
    })
    expect(scorer.apply({ type: 'pitch', call: 'B' }).problems).deep.equals([])
    await scorer.flush()
    const served = await server.load(game.id)
    const log: SessionLog = {
      actions: [
        { type: 'pitch', call: 'B' },
        { type: 'pitch', call: 'C' }
      ],
      times: [null, null]
    }
    const reads = (detail: typeof game): GameReads => ({
      game: async () => detail,
      roster: async (teamId: string) =>
        teamId === game.awayTeamId ? away : home,
      defaults: async () => ({}),
      server: async () => served
    })
    const given = await rebuildGameEvents(
      game.id,
      log,
      reads({ ...game, rules: iprideC }),
      iprideA
    )
    expect(given?.rules).deep.equals(iprideA)
    expect(given?.currentPlay?.playEvents).length(2)
    const copy = await rebuildGameEvents(
      game.id,
      log,
      reads({ ...game, rules: iprideC })
    )
    expect(copy?.rules).deep.equals(iprideC)
    const bare = await rebuildGameEvents(game.id, log, reads(game))
    expect(bare).not.equals(null)
    expect(bare).not.to.have.property('rules')
    // Given rules on a copy that carries none are posted.
    expect(
      (await rebuildGameEvents(game.id, log, reads(game), BASEBALL_GAME_RULES))
        ?.rules
    ).deep.equals(BASEBALL_GAME_RULES)
  })
})
