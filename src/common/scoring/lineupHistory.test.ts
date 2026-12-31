import { expect } from 'chai'
import { describe, it } from 'mocha'

import { softballGame } from '../../test/softballRules'
import type { CurrentPlay, GumboPlay } from '../gumboPlay'
import { userIdOfGumbo } from '../userId'
import type { ScoringAction } from './actions'
import { applyAction } from './apply'
import { BASEBALL_GAME_RULES } from './gameRules'
import { recordOf } from './gumbo'
import { addPlayer, freshGame, newSetup } from './lineup'
import {
  asLineup,
  asSideLineups,
  asStoredDefaultLineup,
  confirmedSides,
  type Lineup,
  type LineupChange,
  lineupHistory,
  lineupOf,
  type LineupPerson,
  placeholderSidesOf,
  readLineups,
  reconcileShownLineup,
  sameArrangement,
  undoLength,
  unseenLineup
} from './lineupHistory'
import {
  type EventStore,
  type SaveChange,
  ScoringSession,
  type StoredGame
} from './session'
import { type GameSetup, lineupsOf, type Position, POSITIONS } from './state'
import { withNames } from './storedNames'
import { recordByTeam, type TeamSetup } from './teamRecord'

/**
 * Two teams of real players: the visitors are users 101-110, session ids
 * 1-10, with 110 on the bench; the hosts are users 201-209, session ids
 * 11-19, fielding P 11, C 12, 1B 13, 2B 14, SS 15, 3B 16, LF 17, CF 18,
 * RF 19.
 */
const TEAMS = {
  away: { id: 'team-away', name: 'Visitors' },
  home: { id: 'team-home', name: 'Hosts' }
}
const roster = (
  first: number,
  count: number
): Array<{
  userId: string
  gumboId: number
  shortName: string
  jersey: string
}> =>
  Array.from({ length: count }, (_, i) => ({
    userId: userIdOfGumbo(first + i),
    gumboId: first + i,
    shortName: `Player ${first + i}`,
    jersey: String(i + 1)
  }))
function setup(): GameSetup {
  const made = newSetup(TEAMS, {
    away: roster(101, 10),
    home: roster(201, 9)
  })
  made.sides.away.battingOrder = made.sides.away.battingOrder.slice(0, 9)
  return made
}
const context = {
  gamePk: 'g1',
  teams: TEAMS,
  setup: setup(),
  rules: BASEBALL_GAME_RULES
}

/**
 * A server in memory, as the session sees one: it keeps the stored forms a
 * session sends, and answers them named, here from the names sent beside.
 */
function store(): EventStore & { game: StoredGame } {
  const kept: { game: StoredGame } = { game: { plays: [], currentPlay: null } }
  const names = new Map<number, string>()
  const named = (): StoredGame => ({
    plays: kept.game.plays.map(play => withNames(play, names)),
    currentPlay:
      kept.game.currentPlay == null
        ? null
        : withNames(kept.game.currentPlay, names)
  })
  return {
    get game() {
      return named()
    },
    load: async () => named(),
    save: async (_gameId: string, change: SaveChange) => {
      for (const [id, name] of Object.entries(change.names ?? {}))
        names.set(Number(id), name)
      const plays = new Map(
        kept.game.plays.map(play => [play.about.atBatIndex, play])
      )
      for (const index of change.remove) plays.delete(index)
      for (const play of change.plays)
        plays.set(
          play.about.atBatIndex,
          JSON.parse(JSON.stringify(play)) as GumboPlay
        )
      kept.game = {
        plays: [...plays.values()].sort(
          (a, b) => a.about.atBatIndex - b.about.atBatIndex
        ),
        currentPlay:
          change.currentPlay === undefined
            ? kept.game.currentPlay
            : (JSON.parse(
                JSON.stringify(change.currentPlay)
              ) as CurrentPlay | null)
      }
      return named()
    }
  }
}

const ball: ScoringAction = { type: 'pitch', call: 'B' }
const strike: ScoringAction = { type: 'pitch', call: 'C' }
const close: ScoringAction = { type: 'gameFlow', kind: 'closePlay' }
const K = [strike, strike, strike, close]
const single: ScoringAction[] = [
  { type: 'ballInPlay', contact: 'swing', fielder: 208 },
  { type: 'result', eventType: 'single' }
]

async function scored(
  actions: ScoringAction[]
): Promise<{ session: ScoringSession; kept: ReturnType<typeof store> }> {
  const kept = store()
  const session = await ScoringSession.open(kept, 'g1', context)
  for (const action of actions)
    expect(session.apply(action).problems, JSON.stringify(action)).deep.equals(
      []
    )
  await session.flush()
  return { session, kept }
}

const users = (lineup: Lineup | null): Array<number | string | null> =>
  lineup?.batters.map(person => person.gumboId ?? person.name) ?? []
const summary = (change: LineupChange): string =>
  [
    change.atBatIndex,
    change.side,
    change.eventType,
    change.position,
    change.battingOrder,
    change.player.gumboId ?? change.player.name,
    change.replaced?.gumboId ?? change.replaced?.name ?? '-'
  ].join(' ')

describe('lineup history (U9)', function () {
  it('reads the arranged lineup as the start only once the game has begun, announcing nothing', async function () {
    const { session, kept } = await scored([
      {
        type: 'lineup',
        kind: 'battingOrder',
        side: 'away',
        order: [102, 101, 103, 104, 105, 106, 107, 108, 109]
      },
      {
        type: 'lineup',
        kind: 'position',
        side: 'home',
        player: 205,
        position: 'P'
      }
    ])
    let read = readLineups(kept.game, context)
    expect(read.begun).equals(false)
    expect(read.sides.away.start).equals(null)
    expect(read.sides.home.start).equals(null)
    expect(read.sides.away.changes).deep.equals([])
    expect(users(read.sides.away.current)).deep.equals([
      102, 101, 103, 104, 105, 106, 107, 108, 109
    ])
    expect(read.sides.home.current?.defense.P?.gumboId).equals(205)
    expect(read.sides.home.current?.defense.SS).equals(null)

    session.apply(ball)
    await session.flush()
    read = readLineups(kept.game, context)
    expect(read.begun).equals(true)
    expect(users(read.sides.away.start)).deep.equals([
      102, 101, 103, 104, 105, 106, 107, 108, 109
    ])
    expect(read.sides.home.start?.defense.P).deep.equals({
      gumboId: 205,
      name: 'Player 205',
      jersey: '5'
    })
    expect([
      ...read.sides.away.changes,
      ...read.sides.home.changes
    ]).deep.equals([])
    expect(
      sameArrangement(read.sides.away.start!, read.sides.away.current!)
    ).equals(true)
  })

  it('announces a pinch hitter for the batter due at once, in the current play', async function () {
    const { kept } = await scored([
      ...K,
      {
        type: 'lineup',
        kind: 'substitute',
        side: 'away',
        player: 110,
        replaces: 102
      }
    ])
    const sides = lineupHistory(kept.game, context)
    expect(sides.away.changes.map(summary)).deep.equals([
      '1 away offensive_substitution PH 201 110 102'
    ])
    expect(kept.game.currentPlay?.about.atBatIndex).equals(1)
    const [change] = sides.away.changes
    expect(change).deep.include({ inning: 1, half: 'top' })
    expect(change.player).deep.equals({
      gumboId: 110,
      name: 'Player 110',
      jersey: '10'
    })
    expect(change.description).includes('Pinch-hitter')
    expect(users(sides.away.current)[1]).equals(110)
    // The start is the lineup the game began with.
    expect(users(sides.away.start)[1]).equals(102)
  })

  it('keeps a pinch hitter for a later slot out of the changes until he bats', async function () {
    const bench: ScoringAction = {
      type: 'lineup',
      kind: 'addPlayer',
      player: 9000000,
      side: 'away',
      name: 'Away Bench',
      jersey: '44'
    }
    const early = await scored([
      bench,
      ball,
      {
        type: 'lineup',
        kind: 'substitute',
        side: 'away',
        player: 9000000,
        replaces: 103
      }
    ])
    let sides = lineupHistory(early.kept.game, context)
    expect(users(sides.away.current)[2]).equals(9000000)
    expect(sides.away.current?.batters[2].jersey).equals('44')
    expect(sides.away.changes).deep.equals([])
    // The next batter up is not him: still nothing announced.
    for (const action of K)
      expect(early.session.apply(action).problems).deep.equals([])
    await early.session.flush()
    expect(lineupHistory(early.kept.game, context).away.changes).deep.equals([])
    // Then he is up: announced in the play he bats in.
    for (const action of K)
      expect(early.session.apply(action).problems).deep.equals([])
    await early.session.flush()
    sides = lineupHistory(early.kept.game, context)
    expect(sides.away.changes.map(summary)).deep.equals([
      '2 away offensive_substitution PH 301 9000000 103'
    ])
    expect(sides.away.changes[0].player.jersey).equals('44')
  })

  it('announces a pinch runner where he takes the base', async function () {
    const { kept } = await scored([
      ...single,
      {
        type: 'lineup',
        kind: 'pinchRunner',
        side: 'away',
        base: '1B',
        player: 110
      }
    ])
    const sides = lineupHistory(kept.game, context)
    expect(sides.away.changes.map(summary)).deep.equals([
      '1 away offensive_substitution PR 101 110 101'
    ])
    expect(users(sides.away.current)[0]).equals(110)
  })

  it('lists no change for a pinch runner who keeps the batting order (U4)', async function () {
    const { kept } = await scored([
      ...single,
      {
        type: 'lineup',
        kind: 'runner',
        side: 'away',
        base: '1B',
        player: 110
      },
      ...K
    ])
    const stored = kept.game.plays.flatMap(play => play.playEvents ?? [])
    expect(
      stored.some(
        event =>
          (event as { details?: { eventType?: string } }).details?.eventType ===
          'ts_courtesy_runner'
      )
    ).equals(true)
    const sides = lineupHistory(kept.game, context)
    expect([...sides.away.changes, ...sides.home.changes]).deep.equals([])
    expect(users(sides.away.current)).deep.equals([
      101, 102, 103, 104, 105, 106, 107, 108, 109
    ])
  })

  it("writes a side's fielding changes when it next takes the field, and a reorder at once", async function () {
    const swap: ScoringAction = {
      type: 'lineup',
      kind: 'position',
      side: 'away',
      player: 106,
      position: 'P'
    }
    const { session, kept } = await scored([ball, swap])
    let sides = lineupHistory(kept.game, context)
    // The side at bat moved its fielders: current at once, announced later.
    expect(sides.away.current?.defense.P?.gumboId).equals(106)
    expect(sides.away.changes).deep.equals([])
    for (const action of [...K, ...K, ...K, ball])
      expect(session.apply(action).problems).deep.equals([])
    // The hosts change pitchers and reorder while in the field.
    for (const action of [
      {
        type: 'lineup',
        kind: 'position',
        side: 'home',
        player: 209,
        position: 'P'
      },
      {
        type: 'lineup',
        kind: 'battingOrder',
        side: 'home',
        order: [202, 201, 203, 204, 205, 206, 207, 208, 209]
      }
    ] satisfies ScoringAction[])
      expect(session.apply(action).problems, action.kind).deep.equals([])
    await session.flush()
    sides = lineupHistory(kept.game, context)
    // The visitors take the field at play 3 and announce their change there;
    // the hosts, now at bat, reorder at once and change pitchers for later.
    expect(sides.away.changes.map(summary)).deep.equals([
      '3 away pitching_substitution P  106 -'
    ])
    expect(sides.home.changes.map(summary)).deep.equals([
      '3 home ts_batting_order   202 -'
    ])
    expect(sides.home.current?.defense.P?.gumboId).equals(209)
    expect(users(sides.home.current).slice(0, 2)).deep.equals([202, 201])
  })

  it('shows a change undone before it is announced nowhere', async function () {
    const { session, kept } = await scored([
      ...K,
      {
        type: 'lineup',
        kind: 'substitute',
        side: 'away',
        player: 110,
        replaces: 102
      }
    ])
    session.undo()
    await session.flush()
    const sides = lineupHistory(kept.game, context)
    expect(sides.away.changes).deep.equals([])
    expect(users(sides.away.current)).not.includes(110)
  })

  it("reads an imported game's substitutions, with no start or current lineup", function () {
    const imported = {
      about: { atBatIndex: 0, inning: 1, halfInning: 'bottom' },
      result: { eventType: 'single', awayScore: 0, homeScore: 0 },
      playEvents: [
        {
          isSubstitution: true,
          details: {
            eventType: 'pitching_substitution',
            description: 'Pitching Change: Ann replaces Bo.'
          },
          player: { id: 301, fullName: 'Ann' },
          position: 'P'
        },
        {
          isSubstitution: true,
          details: { eventType: 'offensive_substitution' },
          player: { fullName: 'Cy' },
          position: { abbreviation: 'PH' },
          battingOrder: '301',
          replacedPlayer: { id: 302, fullName: 'Di' }
        },
        { isSubstitution: true, details: { eventType: 'something_else' } },
        { isPitch: true, details: { eventType: 'ball' } },
        'nonsense'
      ]
    } as unknown as GumboPlay
    const read = readLineups(
      { plays: [imported], currentPlay: null },
      {
        gamePk: 'g1',
        teams: TEAMS,
        rules: BASEBALL_GAME_RULES
      }
    )
    expect(read.begun).equals(true)
    expect(read.sides.away.start).equals(null)
    expect(read.sides.away.current).equals(null)
    expect(read.sides.home.current).equals(null)
    expect(read.sides.away.changes.map(summary)).deep.equals([
      '0 away pitching_substitution P  301 -'
    ])
    expect(read.sides.home.changes.map(summary)).deep.equals([
      '0 home offensive_substitution PH 301 Cy 302'
    ])
    expect(read.sides.away.changes[0].description).equals(
      'Pitching Change: Ann replaces Bo.'
    )
    expect(read.sides.home.changes[0].description).equals('')
    // Nothing stored at all has not begun.
    expect(
      readLineups(
        { plays: [], currentPlay: null },
        { gamePk: 'g1', teams: TEAMS, rules: BASEBALL_GAME_RULES }
      ).begun
    ).equals(false)
  })

  it('gives no start and no current lineup for a record that no longer replays', async function () {
    const { kept } = await scored([...K, ball])
    // An action that no longer applies.
    const refused = JSON.parse(JSON.stringify(kept.game)) as StoredGame
    const record = (
      refused.currentPlay as unknown as { teamStation: { actions: unknown[] } }
    ).teamStation
    record.actions = [
      {
        type: 'lineup',
        kind: 'substitute',
        side: 'away',
        player: 99,
        replaces: 101
      }
    ]
    let read = readLineups(refused, context)
    expect(read.problem).not.equals(null)
    expect(read.begun).equals(null)
    expect(read.sides.away.start).equals(null)
    expect(read.sides.away.current).equals(null)
    // A setup the game cannot start from.
    const broken = JSON.parse(JSON.stringify(kept.game)) as StoredGame
    for (const play of [...broken.plays, broken.currentPlay]) {
      const setupBefore = (
        play as unknown as { teamStation: { setupBefore: TeamSetup } }
      ).teamStation.setupBefore
      setupBefore.teams[context.teams.away.id].battingOrder = []
    }
    read = readLineups(broken, context)
    expect(read.problem).includes('batter')
    expect(read.sides.home.current).equals(null)
  })

  it('compares arrangements by user id, and placeholders by name', function () {
    const person = (userId: number | null, name: string): LineupPerson => ({
      gumboId: userId,
      name,
      jersey: ''
    })
    const empty = Object.fromEntries(
      POSITIONS.map(position => [position, null])
    ) as Record<Position, LineupPerson | null>
    const a: Lineup = {
      batters: [person(1, 'Ann'), person(null, 'Guest')],
      defense: { ...empty, P: person(1, 'Ann') }
    }
    expect(
      sameArrangement(a, {
        batters: [person(1, 'Ann B'), person(null, 'Guest')],
        defense: { ...empty, P: { ...person(1, 'Ann'), jersey: '9' } }
      })
    ).equals(true)
    expect(
      sameArrangement(a, {
        ...a,
        batters: [person(1, 'Ann'), person(null, 'Other')]
      })
    ).equals(false)
    expect(sameArrangement(a, { ...a, batters: [person(1, 'Ann')] })).equals(
      false
    )
    expect(
      sameArrangement(a, { ...a, defense: { ...empty, C: person(1, 'Ann') } })
    ).equals(false)
    expect(asLineup(JSON.parse(JSON.stringify(a)))).deep.equals(a)
    expect(() => asLineup({ batters: [{ userId: 'x' }] })).throws()
  })

  it('cleans a lineup and a stored default with SF, and a baseball one with only the nine', function () {
    const person = (userId: number | null, name: string): LineupPerson => ({
      gumboId: userId,
      name,
      jersey: '4'
    })
    const empty = Object.fromEntries(
      POSITIONS.map(position => [position, null])
    ) as Record<Position, LineupPerson | null>
    const nine: Lineup = {
      batters: [person(1, 'Ann')],
      defense: { ...empty, P: person(1, 'Ann') }
    }
    const read = asLineup(JSON.parse(JSON.stringify(nine)))
    expect(read).deep.equals(nine)
    expect(Object.keys(read.defense).sort()).deep.equals([...POSITIONS].sort())
    const softball = {
      ...nine,
      defense: { ...nine.defense, SF: person(2, 'Bo') }
    }
    expect(asLineup(JSON.parse(JSON.stringify(softball)))).deep.equals(softball)

    // A stored default names a placeholder only; a player's absent name
    // reads back absent, as an undefined key, as it always has.
    const stored = {
      lineup: {
        batters: [{ gumboId: 1, jersey: '4' }],
        defense: { ...empty, P: { gumboId: 1, jersey: '4' } }
      },
      fromGameId: null,
      setAt: null
    }
    const kept = asStoredDefaultLineup(JSON.parse(JSON.stringify(stored)))
    const player = { gumboId: 1, name: undefined, jersey: '4' }
    expect(kept).deep.equals({
      ...stored,
      lineup: {
        batters: [player],
        defense: { ...stored.lineup.defense, P: player }
      }
    })
    expect(Object.keys(kept.lineup!.defense).sort()).deep.equals(
      [...POSITIONS].sort()
    )
    const withSF = {
      ...stored,
      lineup: {
        ...stored.lineup,
        defense: {
          ...stored.lineup.defense,
          SF: { gumboId: null, name: 'Guest', jersey: '' }
        }
      }
    }
    expect(
      asStoredDefaultLineup(JSON.parse(JSON.stringify(withSF))).lineup!.defense
        .SF
    ).deep.equals({ gumboId: null, name: 'Guest', jersey: '' })
  })

  it('names each person of an engine lineup as the game knows him', function () {
    const made = setup()
    const lineups = {
      away: {
        battingOrder: made.sides.away.battingOrder,
        defense: made.sides.away.defense
      },
      home: {
        battingOrder: made.sides.home.battingOrder,
        defense: made.sides.home.defense
      }
    }
    const lineup = lineupOf(lineups, 'home', made.players)
    expect(lineup.batters[0]).deep.equals({
      gumboId: 201,
      name: 'Player 201',
      jersey: '1'
    })
    expect(lineup.defense.RF?.gumboId).equals(209)
    // A session id the game does not know is nobody in particular.
    expect(
      lineupOf(
        { ...lineups, home: { ...lineups.home, battingOrder: [99] } },
        'home',
        made.players
      ).batters
    ).deep.equals([{ gumboId: null, name: '', jersey: '' }])
    expect(lineupsOf).a('function')
  })
})

describe('a side a save arranged', function () {
  const rosters = { away: roster(101, 9), home: roster(201, 9) }
  const inOrder = (): GameSetup => newSetup(TEAMS, rosters)
  /** The visitors in the order of a default that is not their roster's. */
  const byDefault = (): GameSetup => {
    const made = inOrder()
    made.sides.away.battingOrder.reverse()
    return made
  }
  const moved = (made: GameSetup, side: 'away' | 'home'): GameSetup => {
    const order = made.sides[side].battingOrder
    made.sides[side].battingOrder = [order[1], order[0], ...order.slice(2)]
    return made
  }
  /** Each side's `arranged`, once a game opened on `opening` saves `saved`. */
  const arranged = async (
    opening: GameSetup,
    saved: GameSetup,
    more: ScoringAction[] = [],
    rules = context.rules
  ): Promise<Array<boolean | undefined>> => {
    const kept = store()
    const session = await ScoringSession.open(kept, 'g1', {
      ...context,
      setup: opening,
      rules
    })
    const save: ScoringAction = {
      type: 'lineup',
      kind: 'roster',
      setup: saved,
      confirmed: ['away', 'home']
    }
    for (const action of [save, ...more])
      expect(session.apply(action).problems).deep.equals([])
    await session.flush()
    const { sides } = readLineups(kept.game, { ...context, rules })
    return [sides.away, sides.home].map(
      side => asSideLineups(JSON.parse(JSON.stringify(side))).arranged
    )
  }

  it('tells a roster order its saver chose from one he was shown', async function () {
    // Shown the default, he puts the visitors in roster order.
    const chosen = await arranged(byDefault(), inOrder())
    expect(chosen).deep.equals([true, undefined])
    // Not shown it, he leaves them so, and changes the hosts alone.
    const left = await arranged(inOrder(), moved(inOrder(), 'home'))
    expect(left).deep.equals([undefined, undefined])
  })

  it('says so of any other order, and still once the game has begun', async function () {
    const saved = moved(byDefault(), 'away')
    const said = await arranged(byDefault(), saved, [ball])
    expect(said).deep.equals([true, undefined])
  })

  it('says nothing of a default the save left as it was', async function () {
    const said = await arranged(byDefault(), moved(byDefault(), 'home'))
    expect(said).deep.equals([undefined, undefined])
  })

  it('counts the roster order of the positions the game fields', async function () {
    const rules = softballGame()
    const ten = (): GameSetup =>
      newSetup(
        TEAMS,
        { away: roster(101, 10), home: roster(201, 10) },
        false,
        rules.rules
      )
    expect(ten().sides.away.defense.SF).equals(110)
    // Left so by somebody not shown the default, and then changed.
    const left = await arranged(ten(), moved(ten(), 'away'), [], rules)
    expect(left).deep.equals([undefined, undefined])
  })

  it('counts a game-only player out of the roster order', async function () {
    const withGuest = (made: GameSetup): GameSetup => {
      addPlayer(
        {
          gameData: { teams: TEAMS, players: made.players },
          liveData: { boxscore: { teams: made.sides } },
          meta: { tagOrder: made.tagOrder }
        },
        'away',
        901,
        'Guest',
        '90'
      )
      return made
    }
    const changed = withGuest(moved(inOrder(), 'away'))
    const left = await arranged(withGuest(inOrder()), changed)
    expect(left).deep.equals([undefined, undefined])
    const chosen = await arranged(withGuest(byDefault()), withGuest(inOrder()))
    expect(chosen).deep.equals([true, undefined])
  })
})

describe('what of a side its lineup does not show', function () {
  type Said = Record<'away' | 'home', string | null>
  const unshown = (kept: ReturnType<typeof store>): Said =>
    readLineups(kept.game, context).unshown!
  const saving = (
    change: (setup: GameSetup) => void,
    more: Partial<Extract<ScoringAction, { type: 'lineup' }>> = {}
  ): ScoringAction => {
    const made = setup()
    change(made)
    return { type: 'lineup', kind: 'roster', setup: made, ...more }
  }
  const benchHim = (made: GameSetup): void => {
    made.sides.away.battingOrder.pop()
  }

  it('is nothing for a game nobody has saved, and for a lineup changed', async function () {
    expect(unshown(store())).deep.equals({ away: null, home: null })
    // A batter moved to the bench shows in the lineup.
    const { kept } = await scored([saving(benchHim)])
    expect(unshown(kept)).deep.equals({ away: null, home: null })
  })

  it('tells a player taken off a team or given another number, of that team, and not one who only joined', async function () {
    const joins =
      (jersey: string) =>
      (made: GameSetup): void => {
        made.players[250] = { ...made.players[201], id: 250, jersey }
        made.sides.home.players.push(250)
        made.tagOrder.push(250)
      }
    const said = async (...actions: ScoringAction[]): Promise<Said> =>
      unshown((await scored(actions)).kept)
    const joined = saving(joins('50'))
    expect(await said(joined)).deep.equals({ away: null, home: null })
    // Taken off again, though the record opened without him.
    const without = saving(() => undefined)
    const gone = await said(joined, without)
    expect(gone.away).equals(null)
    expect(gone.home).includes('250')
    // Back once more, he is one who joined: nothing more is told.
    expect(await said(joined, without, joined)).deep.equals(gone)
    const numbered = await said(joined, saving(joins('51')))
    expect(numbered.away).equals(null)
    expect(numbered.home).includes('51')
    // One the record opened with, from the bench.
    const benched = await said(
      saving(made => {
        made.sides.away.players = made.sides.away.players.filter(
          id => id !== 110
        )
      })
    )
    expect(benched.away).includes('110')
    expect(benched.home).equals(null)
  })

  it('tells a lineup held until the play ends of the side it names, and not its names', async function () {
    const held = async (name?: string): Promise<Said> => {
      const { kept } = await scored([
        ball,
        saving(
          made => {
            made.sides.home.battingOrder.reverse()
            if (name != null) made.players[201].fullName = name
          },
          { effectiveAtBat: 1, effectiveSides: ['home'] }
        )
      ])
      return unshown(kept)
    }
    const { away, home } = await held()
    expect(away).equals(null)
    expect(home).a('string')
    expect((await held('Mookie Betts')).home).equals(home)
  })

  it('tells a pinch runner who keeps the order, and the batter due out of turn, of the side at bat', async function () {
    const walk = [ball, ball, ball, ball, close]
    const { kept } = await scored([
      ...walk,
      { type: 'lineup', kind: 'runner', side: 'away', base: '1B', player: 110 }
    ])
    const { away, home } = unshown(kept)
    expect(away).includes('110')
    expect(home).equals(null)
    const waiting = await scored([
      saving(made => {
        made.sides.away.battingOrder = [101]
      }),
      ...walk
    ])
    const due = unshown(waiting.kept)
    expect(due.away).includes('true')
    expect(due.home).equals(null)
  })

  it('is read back as sent, and absent when it was not', function () {
    const side = { start: null, changes: [], current: null }
    expect(asSideLineups(side)).deep.equals(side)
    for (const unshown of [null, 'digest'])
      expect(asSideLineups({ ...side, unshown })).deep.equals({
        ...side,
        unshown
      })
  })
})

describe('a side left unseen', function () {
  const rosterOrder = (): ScoringAction => ({
    type: 'lineup',
    kind: 'roster',
    setup: setup(),
    unseen: ['away'],
    confirmed: ['home']
  })
  const swapped = (): GameSetup => {
    const made = setup()
    const order = made.sides.away.battingOrder
    made.sides.away.battingOrder = [order[1], order[0], ...order.slice(2)]
    return made
  }

  it('keeps the side when a later save confirms the same order', function () {
    const again = setup()
    expect([
      ...placeholderSidesOf([
        rosterOrder(),
        {
          type: 'lineup',
          kind: 'roster',
          setup: again,
          confirmed: ['away', 'home']
        }
      ])
    ]).deep.equals(['away'])
    expect(unseenLineup([rosterOrder()], 'away')).not.equals(null)
    expect(unseenLineup([rosterOrder()], 'home')).equals(null)
  })

  it('drops the side when a later save confirms a different order', function () {
    expect([
      ...placeholderSidesOf([
        rosterOrder(),
        {
          type: 'lineup',
          kind: 'roster',
          setup: swapped(),
          confirmed: ['away', 'home']
        }
      ])
    ]).deep.equals([])
  })

  it('confirms a side only once the save is no longer that order', function () {
    expect(confirmedSides([rosterOrder()], setup())).deep.equals(['home'])
    expect(confirmedSides([rosterOrder()], swapped())).deep.equals([
      'away',
      'home'
    ])
    expect(confirmedSides([], setup())).deep.equals(['away', 'home'])
  })

  it('keeps the side when a later save does not confirm it', function () {
    expect([
      ...placeholderSidesOf([
        rosterOrder(),
        { type: 'lineup', kind: 'roster', setup: swapped() }
      ])
    ]).deep.equals(['away'])
  })

  it('replays a shown roster only for a side still on the unseen order', function () {
    const start = freshGame(
      'g1',
      TEAMS,
      setup(),
      undefined,
      BASEBALL_GAME_RULES
    )
    const blind = rosterOrder()
    const held = applyAction(start, blind)
    expect(held.problems).deep.equals([])
    const coachSetup = swapped()
    const coach: ScoringAction = {
      type: 'lineup',
      kind: 'roster',
      setup: coachSetup
    }
    const moved = applyAction(held.state, coach)
    expect(moved.problems).deep.equals([])
    const shownSetup = setup()
    const order = shownSetup.sides.away.battingOrder
    shownSetup.sides.away.battingOrder = [...order].reverse()
    const shown: ScoringAction = {
      type: 'lineup',
      kind: 'roster',
      setup: shownSetup,
      confirmed: ['away'],
      shown: true
    }
    // The visitors' coach already replaced that side, so the snapshot adds nothing.
    expect(reconcileShownLineup(shown, [blind, coach], moved.state)).equals(
      null
    )
    const open = reconcileShownLineup(shown, [blind], held.state)
    if (open?.type !== 'lineup' || open.setup == null) throw new Error('shown')
    expect(open.setup.sides.away.battingOrder).deep.equals(
      shownSetup.sides.away.battingOrder
    )
    expect(open.setup.sides.home.battingOrder).deep.equals(
      held.state.liveData.boxscore.teams.home.battingOrder
    )
    const { shown: _shown, ...sheet } = shown
    expect(reconcileShownLineup(sheet, [blind, coach], moved.state)).equals(
      sheet
    )
    const homeSetup = setup()
    const homeOrder = homeSetup.sides.home.battingOrder
    homeSetup.sides.home.battingOrder = [
      homeOrder[1],
      homeOrder[0],
      ...homeOrder.slice(2)
    ]
    const homeCoach: ScoringAction = {
      type: 'lineup',
      kind: 'roster',
      setup: homeSetup
    }
    const homeMoved = applyAction(held.state, homeCoach)
    expect(homeMoved.problems).deep.equals([])
    const bench = addPlayer(
      homeMoved.state,
      'home',
      9000000,
      'Home Bench',
      '99'
    )
    const kept = reconcileShownLineup(
      shown,
      [blind, homeCoach],
      homeMoved.state
    )
    if (kept?.type !== 'lineup' || kept.setup == null) throw new Error('kept')
    expect(kept.setup.sides.away.battingOrder).deep.equals(
      shownSetup.sides.away.battingOrder
    )
    expect(kept.setup.sides.home.battingOrder).deep.equals(
      homeSetup.sides.home.battingOrder
    )
    expect(kept.setup.sides.home.players).includes(bench)
    expect(kept.setup.players[bench].fullName).equals('Home Bench')
    expect(kept.confirmed).deep.equals(['away'])
  })
})

describe('how far back an Undo reaches', function () {
  type LineupAction = Extract<ScoringAction, { type: 'lineup' }>
  const saved = (marks: Partial<LineupAction> = {}): LineupAction => ({
    type: 'lineup',
    kind: 'roster',
    setup: setup(),
    ...marks
  })
  const reconciled = saved()
  /** `actions` stored under their teams and read back, as a game is opened. */
  const reopened = (actions: ScoringAction[]): ScoringAction[] => {
    const record = recordByTeam(
      { version: 2, setupBefore: setup(), actions },
      TEAMS
    )
    const read = recordOf(
      { teamStation: JSON.parse(JSON.stringify(record)) as unknown },
      TEAMS
    )
    if (read == null) throw new Error('The record does not read back')
    return read.actions
  }

  const writers: Array<[string, LineupAction, boolean]> = [
    ['a read or the server reconciling the rosters', reconciled, false],
    [
      'a pitch recording the lineup it showed',
      saved({ confirmed: ['away'], shown: true }),
      true
    ],
    ['an inning plan', saved({ keepSlot: true }), true],
    [
      'Set Team Rosters before the first pitch',
      saved({ confirmed: ['away', 'home'] }),
      true
    ],
    [
      'Set Team Rosters after a pitch',
      saved({ confirmed: ['away', 'home'], keepSlot: true }),
      true
    ],
    [
      'Set Team Rosters naming the next batter',
      saved({ confirmed: ['away'], keepSlot: true, nextBatter: 2 }),
      true
    ],
    [
      'a pinch hitter',
      saved({ player: 10, replaces: 1, nextBatter: 10 }),
      true
    ],
    ['a coach’s save', saved({ side: 'home' }), true],
    [
      'a coach’s save that could not see the other team',
      saved({ side: 'home', unseen: ['away'], confirmed: ['home'] }),
      true
    ],
    [
      'a coach’s save after a pitch',
      saved({ side: 'home', keepSlot: true, nextBatter: 11 }),
      true
    ]
  ]
  for (const [writer, action, isStep] of writers)
    it(`${isStep ? 'takes back' : 'passes over'} the roster of ${writer}, also once stored`, function () {
      const log = [ball, action]
      const read = reopened(log)
      expect(read).has.length(2)
      expect(undoLength(log)).equals(isStep ? 2 : 1)
      expect(undoLength(read)).equals(isStep ? 2 : 1)
    })

  it('passes over a reconciled roster a rebase gave a time and sides', function () {
    for (const when of [
      { effectiveAtBat: 3 },
      { effectiveSides: ['away'] },
      { effectiveAtBat: 3, effectiveSides: ['away', 'home'] }
    ] as Array<Partial<LineupAction>>)
      expect(undoLength([ball, saved(when)]), JSON.stringify(when)).equals(1)
  })

  it('takes back a roster with any one mark of a person', function () {
    for (const mark of [
      { confirmed: [] },
      { confirmed: ['away'] },
      { unseen: ['away'] },
      { shown: true },
      { keepSlot: true },
      { nextBatter: 2 },
      { player: 10 },
      { replaces: 1 },
      { side: 'away' }
    ] as Array<Partial<LineupAction>>) {
      const what = JSON.stringify(mark)
      expect(undoLength([ball, saved(mark)]), what).equals(2)
      expect(
        undoLength([ball, saved({ ...mark, effectiveAtBat: 3 })]),
        what
      ).equals(2)
    }
  })

  it('counts a field with no value as no mark', function () {
    expect(
      undoLength([ball, saved({ keepSlot: undefined, side: undefined })])
    ).equals(1)
  })

  it('takes back every action that is no roster', function () {
    const actions: ScoringAction[] = [
      { type: 'lineup', kind: 'battingOrder', side: 'away', order: [1, 2] },
      {
        type: 'lineup',
        kind: 'position',
        side: 'away',
        player: 1,
        position: 'P'
      },
      { type: 'lineup', kind: 'addPlayer', side: 'away', name: 'Babe Ruth' },
      {
        type: 'lineup',
        kind: 'substitute',
        side: 'away',
        player: 10,
        replaces: 1
      },
      {
        type: 'lineup',
        kind: 'pinchRunner',
        side: 'away',
        player: 10,
        base: '1B'
      },
      { type: 'lineup', kind: 'batterSide', batSide: 'L' },
      { type: 'lineup', kind: 'runner', side: 'away', player: 1, base: '1B' },
      ball,
      close
    ]
    for (const action of actions)
      expect(undoLength([ball, action]), JSON.stringify(action)).equals(2)
  })

  it('passes over every reconciled roster at the end, and no other', function () {
    const many = Array.from({ length: 20 }, () => saved())
    const marked = saved({ keepSlot: true })
    expect(undoLength([])).equals(0)
    expect(undoLength(many)).equals(0)
    expect(undoLength([ball, ...many])).equals(1)
    expect(undoLength([reconciled, ball])).equals(2)
    expect(undoLength([ball, marked, reconciled])).equals(2)
  })

  it('never passes over the step a screen says it took last, a roster with no mark or not', function () {
    expect(undoLength([ball, reconciled], 1), 'the step').equals(2)
    expect(undoLength([ball, reconciled, saved()], 1)).equals(3)
    expect(undoLength([ball, reconciled], 0), 'after the step').equals(1)
    expect(undoLength([ball, close, reconciled], 0)).equals(2)
    expect(undoLength([reconciled, ball], 1)).equals(2)
  })
})
