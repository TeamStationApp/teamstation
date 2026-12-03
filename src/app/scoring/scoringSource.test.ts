import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  asGameDetail,
  asRosterEntry,
  type DefaultLineup,
  type LineupPerson,
  type RosterEntry,
  TeamStationClient
} from '../../common/api'
import { HttpError } from '../../common/errors'
import {
  type GameRulesForGame,
  rulesForGame
} from '../../common/gameRules/forGame'
import { type PresetId, PRESETS } from '../../common/gameRules/presets'
import type { ScoringAction } from '../../common/scoring/actions'
import { BASEBALL_GAME_RULES } from '../../common/scoring/gameRules'
import {} from '../../common/scoring/gumbo'
import {
  type SaveChange,
  ScoringSession,
  type SessionLog
} from '../../common/scoring/session'
import {
  type Position,
  POSITIONS,
  setupOf,
  type Side
} from '../../common/scoring/state'
import { userIdOfGumbo } from '../../common/userId'
import { deviceStorage } from '../platform/deviceStorage'
import { startingSetup, teamsOf } from './developmentSession'
import {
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
  const rulesOf = (presetId: PresetId): GameRulesForGame =>
    rulesForGame({
      homeRules: { presetId, rules: PRESETS[presetId].rules },
      awayRules: { presetId, rules: PRESETS[presetId].rules }
    })
  const iprideC = rulesOf('ipride.C')
  const iprideA = rulesOf('ipride.A')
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
