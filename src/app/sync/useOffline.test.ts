import { expect } from 'chai'

import { type RosterEntry, TeamStationClient } from '../../common/api'
import { HttpError, isRefusal, isTransient } from '../../common/errors'
import type { GamePlan } from '../../common/gamePlan'
import {
  gameRosterEntries,
  reconcileRoster
} from '../../common/scoring/rosterAvailability'
import { type GameState, setupOf } from '../../common/scoring/state'
import type { Unrostered } from '../../common/unroster'
import { userIdOfGumbo } from '../../common/userId'
import { scoringRoster, scoringSession } from '../../test/scoringSession'
import { onSteadyClock } from '../../test/steadyClock'
import { gameFixture } from '../scoring/isUnscoredGame.test'
import { editRosterRows } from '../scoring/scoringRosterEdit'
import { NO_PLAYERS_MADE, type PlayersMade } from './cacheStore'
import { CachingClient, OFFLINE_CREATE_MESSAGE } from './cachingClient'
import { EDITS_PLACE } from './editsPlace'
import {
  DEAD_GAME_FALLBACK,
  editCount,
  heldEditKey,
  heldEditRetries,
  heldEdits,
  heldEditText,
  heldGameText,
  OFFLINE_BANNER,
  offlineBannerText,
  offlineCreateFailure,
  PARKED_GAME_MESSAGE,
  planForServer,
  planRowsIn,
  planWaits,
  readPlayerWithRetry,
  readRosterRow,
  rostersFor,
  serverUserId,
  switchedOffFor
} from './useOffline'

const queue = (
  count: number,
  held: 'game' | 'team' | undefined = undefined
): Parameters<typeof offlineBannerText>[1] => ({
  count,
  chains: {},
  games: held === 'game' ? { g1: { state: 'parked', message: 'stale' } } : {},
  teams: held === 'team' ? { t1: { state: 'dead', message: 'No' } } : {}
})

describe('what the phone says offline', function () {
  it('counts edits', function () {
    expect(editCount(1)).equals('1 edit')
    expect(editCount(2)).equals('2 edits')
  })

  it('puts the waiting count on the offline banner, and says nothing once the queue is empty online', function () {
    expect(offlineBannerText(true, undefined)).equals(OFFLINE_BANNER)
    expect(offlineBannerText(true, queue(0))).equals(OFFLINE_BANNER)
    expect(offlineBannerText(true, queue(2))).equals(
      `${OFFLINE_BANNER} · 2 edits waiting`
    )
    expect(offlineBannerText(false, undefined)).equals(undefined)
    expect(offlineBannerText(false, queue(0))).equals(undefined)
    expect(offlineBannerText(false, queue(1))).equals('Sending 1 edit…')
    expect(offlineBannerText(false, queue(3, 'game'))).equals(
      '3 edits not sent'
    )
    expect(offlineBannerText(false, queue(1, 'team'))).equals('1 edit not sent')
  })

  it("says a parked game's server copy changed, and a refused one in the server's words", function () {
    expect(heldGameText(undefined)).equals(undefined)
    expect(heldGameText({ state: 'parked', message: 'stale' })).equals(
      PARKED_GAME_MESSAGE
    )
    expect(
      heldGameText({ state: 'dead', message: 'That inning is closed.' })
    ).equals('Not sent: That inning is closed.')
    expect(heldGameText({ state: 'dead', message: null })).equals(
      `Not sent: ${DEAD_GAME_FALLBACK}`
    )
    for (const state of ['parked', 'dead'] as const)
      expect(
        heldGameText({ state, message: 'No number.', cause: 'noSource' })
      ).equals('Not sent: No number.')
  })

  it('lists every held game, then every held team, each in id order', function () {
    expect(heldEdits(undefined)).deep.equals([])
    expect(heldEdits(queue(0))).deep.equals([])
    const dead = { state: 'dead' as const, message: 'No' }
    const listed = heldEdits({
      count: 4,
      chains: {},
      games: { g2: dead, g1: { state: 'parked', message: 'stale' } },
      teams: { t9: dead, t1: dead }
    })
    expect(listed.map(heldEditKey)).deep.equals([
      'game:g1',
      'game:g2',
      'team:t1',
      'team:t9'
    ])
  })

  it('offers Try Again for every held game, and for a team only once refused', function () {
    const held = (
      state: 'dead' | 'parked'
    ): { state: 'dead' | 'parked'; message: null } => ({ state, message: null })
    expect(
      heldEditRetries({ kind: 'game', id: 'g1', held: held('dead') })
    ).equals(true)
    expect(
      heldEditRetries({ kind: 'game', id: 'g1', held: held('parked') })
    ).equals(true)
    expect(
      heldEditRetries({ kind: 'team', id: 't1', held: held('dead') })
    ).equals(true)
    expect(
      heldEditRetries({ kind: 'team', id: 't1', held: held('parked') })
    ).equals(false)
  })

  it("says what each held queue is in the server's words", function () {
    const game = (held: Parameters<typeof heldGameText>[0]): string =>
      heldEditText({ kind: 'game', id: 'g1', held: held! })
    expect(game({ state: 'dead', message: 'That inning is closed.' })).equals(
      'Not sent: That inning is closed.'
    )
    expect(game({ state: 'parked', message: 'stale' })).equals(
      PARKED_GAME_MESSAGE
    )
    expect(
      game({ state: 'parked', message: 'Only staff', cause: 'player' })
    ).equals('Not sent: Only staff')
    const team = (message: string | null): string =>
      heldEditText({ kind: 'team', id: 't1', held: { state: 'dead', message } })
    expect(team('Only staff')).equals(
      `A player added ${EDITS_PLACE.on} was not saved: Only staff`
    )
    expect(team(null)).equals(
      `A player added ${EDITS_PLACE.on} was not saved: ${DEAD_GAME_FALLBACK}`
    )
  })

  it("gives a create's form the offline sentence on the phone only", function () {
    const offline = new HttpError('offline', 'Cannot reach TeamStation.')
    const phone = new CachingClient({
      baseUrl: 'http://x/api/v1',
      openCache: async () => {
        throw new Error('no file')
      }
    })
    const web = new TeamStationClient({ baseUrl: 'http://x/api/v1' })
    expect(offlineCreateFailure(phone, offline)).equals(OFFLINE_CREATE_MESSAGE)
    expect(offlineCreateFailure(web, offline)).equals(undefined)
    expect(
      offlineCreateFailure(phone, new HttpError('conflict', 'Taken'))
    ).equals(undefined)
    expect(offlineCreateFailure(phone, new Error('x'))).equals(undefined)
  })

  it('tells each change of offline once, until unsubscribed', function () {
    const client = new TeamStationClient({ baseUrl: 'http://x/api/v1' })
    const heard: boolean[] = []
    const stop = client.subscribeOffline(value => heard.push(value))
    client.offline = true
    client.offline = true
    client.offline = false
    stop()
    client.offline = true
    expect(heard).deep.equals([true, false])
    expect(client.offline).equals(true)
  })
})

describe('a player this phone made (U8)', function () {
  /** The ids the phone and the server give him. */
  const TEMP = 5001
  const SERVER = 901
  const cardId = userIdOfGumbo(TEMP)
  const WAITING: PlayersMade = new Map([
    [TEMP, { serverId: null, userId: null, cardId }]
  ])
  const LANDED: PlayersMade = new Map([
    [TEMP, { serverId: SERVER, userId: userIdOfGumbo(SERVER), cardId }]
  ])
  const NOBODY_OFF: Unrostered = { away: [], home: [] }

  const him = (gumboId: number, jersey = '50'): RosterEntry => ({
    ...scoringRoster(1)[0],
    userId: userIdOfGumbo(gumboId),
    gumboId,
    shortName: 'Mookie B',
    jersey
  })

  /** A game whose Owls list `players` of his ids, and that holds `held`. */
  const gameWith = (players: number[], held: number[]): GameState => {
    const state = scoringSession(gameFixture)
    for (const player of Object.values(state.gameData.players))
      player.local = false
    for (const id of held)
      state.gameData.players[id] = {
        ...state.gameData.players[1],
        id,
        fullName: 'Mookie B',
        jersey: '50'
      }
    state.liveData.boxscore.teams.away.players.push(...players)
    return state
  }

  describe('rostersFor', function () {
    const roster = scoringRoster(1)
    const game = gameWith([], [])

    it('gives the rosters back as given with nobody made or created', function () {
      const rosters = { away: roster }
      expect(rostersFor(rosters, {}, NO_PLAYERS_MADE, game)).equals(rosters)
      expect(rostersFor(undefined, {}, NO_PLAYERS_MADE)).equals(undefined)
    })

    it('lists a created player beside those read, under the phone’s id until he lands, on whichever team', function () {
      for (const teamId of ['away', 'home', 'elsewhere']) {
        const joined = rostersFor(
          { [teamId]: roster },
          { [teamId]: [him(TEMP)] },
          WAITING,
          game
        )!
        expect(joined[teamId]).has.length(10)
        for (const [at, row] of roster.entries())
          expect(joined[teamId][at]).equals(row)
        expect(joined[teamId][9]).deep.equals(him(TEMP))
      }
      // With no roster read, who was created is what there is.
      expect(
        rostersFor(undefined, { away: [him(TEMP)] }, WAITING, game)
      ).deep.equals({ away: [him(TEMP)] })
    })

    it('has one row for him once he is read, with what was read, everybody else’s the same objects', function () {
      const read = [...roster, him(SERVER, '7')]
      const joined = rostersFor(
        { away: read, home: roster },
        { away: [him(TEMP)] },
        LANDED,
        gameWith([TEMP], [TEMP])
      )!
      expect(joined.home).equals(roster)
      expect(joined.away).has.length(10)
      for (const [at, row] of roster.entries())
        expect(joined.away[at]).equals(row)
      expect(joined.away[9]).deep.equals({
        ...him(SERVER, '7'),
        gumboId: TEMP
      })
      // Read under both ids, the first stands.
      expect(
        rostersFor(
          { away: [him(SERVER, '7'), him(TEMP)] },
          {},
          LANDED,
          gameWith([SERVER], [SERVER])
        )!.away
      ).deep.equals([him(SERVER, '7')])
    })

    describe('an existing person added here', function () {
      const AGAIN = 5002
      const person = userIdOfGumbo(SERVER)
      const added = (gumboId: number): RosterEntry => ({
        ...him(gumboId),
        userId: person
      })
      const madeAs = (
        ...entries: Array<[number, number | null]>
      ): PlayersMade =>
        new Map(
          entries.map(([localId, serverId]) => [
            localId,
            {
              serverId,
              userId: serverId == null ? null : person,
              cardId: person
            }
          ])
        )
      const rowsOf = (
        made: PlayersMade,
        game: GameState,
        created: RosterEntry[]
      ): RosterEntry[] => {
        const rows = rostersFor(
          { away: [...roster, him(SERVER, '7')] },
          { away: created },
          made,
          game
        )!.away.slice(9)
        // One card, whichever id it has.
        expect(
          editRosterRows(rows, game, 'away', made).map(row => row.key)
        ).deep.equals([`player:${person}`])
        return [...rows]
      }

      it('has one row while the add waits and the server lists them already, by the id the game has', function () {
        const waiting = madeAs([TEMP, null])
        for (const [held, id] of [
          [[], SERVER],
          [[SERVER], SERVER],
          [[TEMP], TEMP]
        ] as const)
          expect(
            rowsOf(waiting, gameWith([...held], [...held]), [added(TEMP)])
          ).deep.equals([{ ...him(SERVER, '7'), gumboId: id }])
      })

      it('has the row by the id the game has, of the two they were added by', function () {
        const both = madeAs([TEMP, SERVER], [AGAIN, SERVER])
        for (const id of [TEMP, AGAIN, SERVER]) {
          const game = gameWith([id], [id])
          for (const created of [[], [added(TEMP)], [added(AGAIN)]])
            expect(rowsOf(both, game, created)).deep.equals([
              { ...him(SERVER, '7'), gumboId: id }
            ])
          // Held, and on neither list.
          expect(rowsOf(both, gameWith([], [id]), [])).deep.equals([
            { ...him(SERVER, '7'), gumboId: id }
          ])
          expect(
            switchedOffFor({ away: [SERVER], home: [] }, both, game)
          ).deep.equals({ away: [id], home: [] })
        }
      })

      it('has the row by the second add’s id while only the first has landed', function () {
        expect(
          rowsOf(
            madeAs([TEMP, SERVER], [AGAIN, null]),
            gameWith([AGAIN], [AGAIN]),
            [added(AGAIN)]
          )
        ).deep.equals([{ ...him(SERVER, '7'), gumboId: AGAIN }])
      })
    })

    it('lists somebody else created once, and one with no gumbo id as he is', function () {
      const guest = { ...him(33), gumboId: null }
      const joined = rostersFor(
        { away: [...roster, guest] },
        { away: [guest, him(44), him(44)] },
        LANDED,
        game
      )!
      expect(joined.away.map(row => row.userId).slice(9)).deep.equals([
        userIdOfGumbo(33),
        userIdOfGumbo(44)
      ])
    })
  })

  it('gives the server’s user id for one who has landed, and any other id as it is', function () {
    expect(serverUserId(LANDED, cardId)).equals(userIdOfGumbo(SERVER))
    expect(serverUserId(WAITING, cardId)).equals(cardId)
    expect(serverUserId(NO_PLAYERS_MADE, cardId)).equals(cardId)
    for (const other of [userIdOfGumbo(SERVER), userIdOfGumbo(3), 'usr_one'])
      expect(serverUserId(LANDED, other)).equals(other)
  })

  it('names him in a plan by the server’s id once he has landed, says when he waits, and finds him by the id a game’s order has', function () {
    const plan = (...ids: Array<number | null>): GamePlan => ({
      enabled: false,
      innings: 1,
      rows: ids.map(gumboId => ({
        player: { gumboId, fullName: 'Mookie B', jersey: '50' },
        cells: ['']
      }))
    })
    const mixed = plan(3, TEMP, null)
    expect(planForServer(mixed, LANDED)).deep.equals(plan(3, SERVER, null))
    for (const made of [WAITING, NO_PLAYERS_MADE])
      expect(planForServer(mixed, made)).equals(mixed)
    const others = plan(3, SERVER, null)
    expect(planForServer(others, LANDED)).equals(others)
    expect(planWaits(mixed, WAITING)).equals(true)
    expect(planWaits(mixed, LANDED)).equals(false)
    expect(planWaits(others, WAITING)).equals(false)
    for (const [read, order, own] of [
      [SERVER, [3, TEMP], TEMP],
      [TEMP, [3, SERVER], SERVER],
      [SERVER, [3, SERVER], SERVER],
      // Not in the order: as the plan has him.
      [SERVER, [3], SERVER]
    ] as const)
      expect(planRowsIn(plan(3, read, null).rows, LANDED, order)).deep.equals(
        plan(3, own, null).rows
      )
  })

  it('finds his row by the server’s id once he has landed, fails until then as something to try again, and finds nobody for one who is not there', async function () {
    const phone = new CachingClient({
      baseUrl: 'http://x/api/v1',
      openCache: async () => {
        throw new Error('no file')
      }
    })
    let made = WAITING
    phone.playersMade = () => made
    let rows = [him(3), him(SERVER)]
    phone.roster = async () => rows
    const rowOf = async (userId: string): Promise<RosterEntry | undefined> =>
      await readRosterRow(phone, 't1', userId)
    expect(await rowOf(userIdOfGumbo(3))).equals(rows[0])
    let failure: unknown
    try {
      await rowOf(cardId)
    } catch (error) {
      failure = error
    }
    expect(failure).deep.include({
      code: 'unavailable',
      message: 'Cannot load this player.'
    })
    expect(isRefusal(failure)).equals(false)
    expect(isTransient(failure)).equals(true)
    made = LANDED
    expect(await rowOf(cardId)).equals(rows[1])
    expect(await rowOf(userIdOfGumbo(4))).equals(undefined)
    const web = new TeamStationClient({ baseUrl: 'http://x/api/v1' })
    web.roster = async () => rows
    expect(await readRosterRow(web, 't1', cardId)).equals(undefined)
    rows = rows.slice(0, 1)
    expect(await rowOf(cardId)).equals(undefined)
  })

  describe('a read of a player, asked again once he has landed', function () {
    onSteadyClock()
    const listeners = new Set<() => void>()
    let made: PlayersMade
    let phone: CachingClient
    let said: string[]
    let asked: string[]
    let stop: () => void
    beforeEach(function () {
      listeners.clear()
      made = WAITING
      said = []
      asked = []
      phone = new CachingClient({
        baseUrl: 'http://x/api/v1',
        openCache: async () => {
          throw new Error('no file')
        }
      })
      phone.playersMade = () => made
      phone.subscribeOutbox = listener => {
        const told = (): void => {
          listener(undefined as never)
        }
        listeners.add(told)
        return () => {
          listeners.delete(told)
        }
      }
    })
    const read = (
      client: TeamStationClient,
      answer: () => Promise<string>
    ): void => {
      stop = readPlayerWithRetry(
        client,
        cardId,
        async id => {
          asked.push(id)
          return await answer()
        },
        {
          loaded: value => {
            said.push(value)
          },
          failed: (_error, unmade) => {
            said.push(unmade ? 'failed, waiting' : 'failed')
          }
        },
        { once: true }
      )
    }
    const refuse = async (): Promise<string> => {
      throw new HttpError('notFound', 'Not found')
    }
    const settle = async (): Promise<void> => {
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    const land = async (): Promise<void> => {
      made = LANDED
      for (const listener of [...listeners]) listener()
      await settle()
    }

    it('asks once more by the server’s id, and no more after that, though it fails again', async function () {
      read(phone, refuse)
      await settle()
      for (const listener of [...listeners]) listener()
      await settle()
      expect(asked, 'told of something else').deep.equals([cardId])
      await land()
      await land()
      expect(asked).deep.equals([cardId, userIdOfGumbo(SERVER)])
      expect(said).deep.equals(['failed, waiting', 'failed'])
      expect(listeners.size).equals(0)
    })

    it('leaves one that was answered as it is', async function () {
      read(phone, async () => 'his')
      await settle()
      await land()
      expect(asked).deep.equals([cardId])
      expect(said).deep.equals(['his'])
    })

    it('asks at once for one whose failure comes after he landed', async function () {
      let fail: (error: Error) => void = () => undefined
      let late = true
      read(phone, async () => {
        if (!late) return 'his'
        late = false
        return await new Promise<string>((_resolve, reject) => {
          fail = reject
        })
      })
      await land()
      fail(new HttpError('notFound', 'Not found'))
      await settle()
      expect(asked).deep.equals([cardId, userIdOfGumbo(SERVER)])
      expect(said).deep.equals(['failed, waiting', 'his'])
    })

    it('asks nothing more once it is stopped, or of a client that makes nobody', async function () {
      read(phone, refuse)
      await settle()
      stop()
      expect(listeners.size).equals(0)
      await land()
      expect(asked).deep.equals([cardId])
      const web = new TeamStationClient({ baseUrl: 'http://x/api/v1' })
      read(web, refuse)
      await settle()
      expect(asked).deep.equals([cardId, cardId])
      expect(said).deep.equals(['failed, waiting', 'failed'])
    })
  })

  describe('his row’s id as he is switched off and on', function () {
    interface Case {
      name: string
      made: PlayersMade
      /** The id the roster the phone holds has him by. */
      listed: number
      /** His side's `players`, and the ids the game holds of him. */
      players: number[]
      held: number[]
      /** The lists as the editor is given them. */
      off?: number[]
      /** The id each answer switching him off names him by. */
      answers: number[]
      row: number
      /** The game's ids of him once he is on again, when others. */
      heldOn?: number[]
    }
    const CASES: Case[] = [
      {
        name: '1. made in it, and not landed',
        made: WAITING,
        listed: TEMP,
        players: [TEMP],
        held: [TEMP],
        answers: [TEMP],
        row: TEMP
      },
      {
        name: '2. made in it, and landed since',
        made: LANDED,
        listed: SERVER,
        players: [TEMP],
        held: [TEMP],
        answers: [SERVER],
        row: TEMP
      },
      {
        name: '3. landed, and the game read again',
        made: LANDED,
        listed: SERVER,
        players: [SERVER],
        held: [SERVER],
        answers: [SERVER],
        row: SERVER
      },
      {
        name: '4. after a refused save, the game holding him by both ids',
        made: LANDED,
        listed: SERVER,
        players: [TEMP],
        held: [SERVER, TEMP],
        answers: [SERVER],
        row: TEMP
      },
      {
        name: '5. made in an earlier session, and still waiting',
        made: WAITING,
        listed: TEMP,
        players: [TEMP],
        held: [TEMP],
        answers: [TEMP],
        row: TEMP
      },
      {
        name: '6. made in an earlier session, and landed',
        made: new Map([
          [
            TEMP,
            {
              serverId: SERVER,
              userId: userIdOfGumbo(SERVER),
              cardId: userIdOfGumbo(TEMP)
            }
          ]
        ]),
        listed: SERVER,
        players: [SERVER],
        held: [SERVER],
        answers: [SERVER],
        row: SERVER
      },
      {
        name: '7. landed, and the game opened from queued plays that name him by the phone’s id',
        made: LANDED,
        listed: SERVER,
        players: [SERVER],
        held: [SERVER, TEMP],
        answers: [SERVER],
        row: SERVER
      },
      {
        name: '8. a game that never held him',
        made: LANDED,
        listed: SERVER,
        players: [],
        held: [],
        answers: [SERVER, TEMP],
        row: TEMP,
        heldOn: [TEMP]
      },
      {
        name: '9. read while he is off, the game still holding him',
        made: LANDED,
        listed: SERVER,
        players: [],
        held: [SERVER],
        off: [SERVER],
        answers: [SERVER],
        row: SERVER
      },
      {
        name: '9. read while he is off, the game without him',
        made: LANDED,
        listed: SERVER,
        players: [],
        held: [],
        off: [SERVER],
        answers: [SERVER],
        row: TEMP,
        heldOn: [TEMP]
      }
    ]

    for (const each of CASES)
      it(each.name, function () {
        const { made, row } = each
        const rosters = {
          away: [...scoringRoster(1), him(each.listed)],
          home: scoringRoster(10)
        }
        let game = gameWith(each.players, each.held)
        let off = switchedOffFor({ away: each.off ?? [], home: [] }, made, game)
        const joined = (): Readonly<Record<string, readonly RosterEntry[]>> =>
          rostersFor(rosters, {}, made, game, off)!
        /** His one row's gumbo id. */
        const his = (): number => {
          const rows = joined().away.filter(
            each => each.gumboId === TEMP || each.gumboId === SERVER
          )
          expect(rows).has.length(1)
          expect(rows[0].userId).equals(
            made === WAITING ? cardId : userIdOfGumbo(SERVER)
          )
          return rows[0].gumboId!
        }
        const ids = (among: number[]): number[] =>
          among.filter(id => id === TEMP || id === SERVER)
        const stands = (): [number[], number[], number[]] => [
          ids(game.liveData.boxscore.teams.away.players),
          ids(Object.keys(game.gameData.players).map(Number)),
          ids(off.away)
        ]
        /** As the editor's `applyAvailability`. */
        const apply = (lists: Unrostered): void => {
          const rows = joined()
          const setup = reconcileRoster(
            setupOf(game),
            game.gameData.teams,
            { away: rows.away, home: rows.home },
            {
              away: gameRosterEntries(game, 'away', true),
              home: gameRosterEntries(game, 'home', true)
            },
            lists
          )
          const next = structuredClone(game)
          next.gameData.players = setup.players
          next.liveData.boxscore.teams.away = setup.sides.away
          next.liveData.boxscore.teams.home = setup.sides.home
          game = next
          off = lists
        }
        const answered = (away: number[]): void => {
          apply(switchedOffFor({ away, home: [] }, made, game, off))
        }

        expect(his(), 'before').equals(row)
        const held = [...each.held].sort((a, b) => a - b)
        if (each.off == null) {
          expect(stands()).deep.equals([each.players, held, []])
          apply({ ...off, away: [his()] })
        }
        expect(stands(), 'switched off').deep.equals([[], held, [row]])
        expect(his(), 'switched off').equals(row)
        for (const answer of each.answers) {
          answered([answer])
          expect(stands(), `answered ${answer}`).deep.equals([[], held, [row]])
          expect(his(), `answered ${answer}`).equals(row)
        }
        // Another player switched: at once, then as answered.
        apply({ ...off, away: [...off.away, 3] })
        expect(stands(), 'another').deep.equals([[], held, [row]])
        answered([3, each.answers[0]])
        expect(stands(), 'another answered').deep.equals([[], held, [row]])
        expect(off.away).has.members([3, row])
        expect(his(), 'another').equals(row)
        // On again: at once, then as answered.
        const on = [[row], each.heldOn ?? held, []]
        apply({ ...off, away: off.away.filter(id => id !== his()) })
        expect(stands(), 'on again').deep.equals(on)
        expect(his(), 'on again').equals(row)
        answered([3])
        expect(stands(), 'on again, answered').deep.equals(on)
        expect(his(), 'on again, answered').equals(row)
      })

    it('puts one the game never held on the side by the phone’s id when another player is switched', function () {
      const rosters = {
        away: [...scoringRoster(1), him(SERVER)],
        home: scoringRoster(10)
      }
      const game = gameWith([], [])
      const rows = rostersFor(rosters, {}, LANDED, game, NOBODY_OFF)!
      const setup = reconcileRoster(
        setupOf(game),
        game.gameData.teams,
        { away: rows.away, home: rows.home },
        { away: [], home: [] },
        { away: [3], home: [] }
      )
      expect(setup.sides.away.players).includes(TEMP)
      expect(setup.sides.away.players).not.includes(SERVER)
    })

    it('takes a list naming him by both ids once, and everybody else’s as it is', function () {
      const game = gameWith([SERVER], [SERVER])
      expect(
        switchedOffFor({ away: [TEMP, 3, SERVER], home: [10] }, LANDED, game)
      ).deep.equals({ away: [SERVER, 3], home: [10] })
      const lists = { away: [3], home: [] }
      expect(switchedOffFor(lists, NO_PLAYERS_MADE, game)).equals(lists)
    })
  })
})
