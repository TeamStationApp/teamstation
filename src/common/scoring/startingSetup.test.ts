import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  after,
  ball,
  close,
  game as scoredGame,
  strike,
  strikeout,
  walk
} from '../../test/scoringGames'
import {
  asGameDetail,
  asRosterEntry,
  type Lineup,
  type LineupPerson,
  type RosterEntry
} from '../api'
import { asGumboId, userIdOfGumbo } from '../userId'
import type { ScoringAction } from './actions'
import { BASEBALL_GAME_RULES } from './gameRules'
import { freshGame } from './lineup'
import { lineupOf } from './lineupHistory'
import {
  appearedBySide,
  appearedIn,
  gameRosterEntries,
  reconcileRoster
} from './rosterAvailability'
import {
  defaultPending,
  shownWithDefault,
  startingSetup,
  teamsOf,
  unsavedLineups,
  withVisibleDefaults
} from './startingSetup'
import {
  type GameSetup,
  type GameState,
  lineupsOf,
  type Position,
  POSITIONS,
  setupOf,
  type Side
} from './state'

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

function roster(userIds: number[]): RosterEntry[] {
  return userIds.map(userId =>
    asRosterEntry({
      userId: userIdOfGumbo(userId),
      gumboId: userId,
      shortName: `Player ${userId}`,
      jersey: String(userId % 100),
      positions: [],
      isPlayer: true,
      role: 'member',
      section: 'player',
      staffRoles: [],
      inheritedFrom: null
    })
  )
}
const person = (userId: number | null, name?: string): LineupPerson => ({
  gumboId: userId,
  name: name ?? `Player ${userId}`,
  jersey: userId == null ? '0' : String(userId % 100)
})
const noDefense = (): Record<Position, LineupPerson | null> =>
  Object.fromEntries(POSITIONS.map(position => [position, null])) as Record<
    Position,
    LineupPerson | null
  >

/** The order by user id or name, and the fielders by position. */
function arranged(
  setup: GameSetup,
  side: Side
): { order: Array<number | string>; defense: Record<string, number | string> } {
  const who = (id: number): number | string =>
    setup.players[id].id ?? setup.players[id].fullName
  const team = setup.sides[side]
  const defense: Record<string, number | string> = {}
  for (const position of POSITIONS) {
    const id = team.defense[position]
    if (id != null) defense[position] = who(id)
  }
  return { order: team.battingOrder.map(who), defense }
}

describe('the lineups a game starts from (U4b)', function () {
  const away = roster([101, 102, 103, 104, 105, 106, 107, 108, 109, 110])
  const home = roster([201, 202, 203, 204, 205, 206, 207, 208, 209])

  it('omits unrostered players from defaults and keeps guests unplaced unless named', () => {
    const changed = {
      ...game,
      unrostered: { away: [101], home: [] },
      guestPlayers: { away: roster([901]), home: [] }
    }
    const initial = startingSetup(changed, away, home)
    expect(initial.sides.away.players).not.includes(101)
    expect(initial.sides.away.battingOrder).not.includes(101)
    expect(Object.values(initial.sides.away.defense)).not.includes(101)
    expect(initial.sides.away.players).includes(901)
    expect(initial.sides.away.battingOrder).not.includes(901)
    expect(initial.players[901].local).equals(true)
    const setup = startingSetup(changed, away, home, {
      away: {
        batters: [person(101), person(102), person(901)],
        defense: { ...noDefense(), P: person(101), C: person(102) }
      }
    })
    expect(setup.sides.away.battingOrder).deep.equals([102, 901])
    expect(setup.sides.away.defense.P).equals(null)
    expect(setup.sides.away.defense.C).equals(102)
    expect(setup.sides.away.players).includes(110)
  })

  it('keeps the public label beside a roster name full only for its reader, as a guest’s', () => {
    const full = (
      row: RosterEntry,
      name: string,
      compact: string
    ): RosterEntry => ({
      ...row,
      shortName: name,
      nameFormat: 'full',
      compactName: compact
    })
    const named = [full(away[0], 'Mookie Betts', 'Mookie B'), ...away.slice(1)]
    const setup = startingSetup(game, named, home)
    expect(setup.players[101]).include({
      fullName: 'Mookie Betts',
      nameFormat: 'full',
      compactName: 'Mookie B'
    })
    expect(setup.players[102]).not.have.property('compactName')
    const guest = full(roster([901])[0], 'Shohei Ohtani', 'Shohei O')
    const next = reconcileRoster(
      setup,
      teamsOf(game),
      { away: named, home },
      { away: [guest], home: [] },
      { away: [], home: [] }
    )
    expect(next.players[901]).include({
      fullName: 'Shohei Ohtani',
      compactName: 'Shohei O',
      local: true
    })
  })

  it('keeps the public label of a guest named in full when an availability change moves him', () => {
    const guest: RosterEntry = {
      ...roster([901])[0],
      shortName: 'Shohei Ohtani',
      nameFormat: 'full',
      compactName: 'Shohei O'
    }
    const held = startingSetup(
      { ...game, guestPlayers: { away: [guest], home: [] } },
      away,
      home
    )
    const state = freshGame(
      'g1',
      teamsOf(game),
      held,
      undefined,
      BASEBALL_GAME_RULES
    )
    const guests = gameRosterEntries(state, 'away', true)
    expect(guests).deep.equals([
      {
        gumboId: 901,
        shortName: 'Shohei Ohtani',
        nameFormat: 'full',
        compactName: 'Shohei O',
        jersey: '1',
        positions: [],
        bats: 'right',
        throws: null,
        isPlayer: true
      }
    ])
    // The roster players, read back with no roster to hand, are not guests.
    expect(gameRosterEntries(state, 'away', false).map(row => row.gumboId))
      .length(away.length)
      .and.not.include(901)
    // Fielded by the other side now, he is rebuilt from his entry there.
    const moved = reconcileRoster(
      setupOf(state),
      teamsOf(game),
      { away, home },
      { away: [], home: guests },
      { away: [], home: [] }
    )
    expect(moved.players[901]).include({
      teamId: teamsOf(game).home.id,
      fullName: 'Shohei Ohtani',
      nameFormat: 'full',
      compactName: 'Shohei O',
      local: true
    })
    // A guest held by his public label alone carries no format or label.
    const plain = startingSetup(
      { ...game, guestPlayers: { away: roster([902]), home: [] } },
      away,
      home
    )
    expect(
      gameRosterEntries(
        freshGame('g1', teamsOf(game), plain, undefined, BASEBALL_GAME_RULES),
        'away',
        true
      )[0]
    ).not.have.any.keys('nameFormat', 'compactName')
  })

  it('reconciles a saved subset, removes unavailable placements and preserves the due batter', () => {
    const held = startingSetup(game, away.slice(0, 3), home)
    held.sides.away.battingIndex = 2
    const before = JSON.stringify(held)
    const next = reconcileRoster(
      held,
      teamsOf(game),
      { away, home },
      { away: roster([901]), home: [] },
      { away: [101], home: [] }
    )
    expect(next.sides.away.players).deep.equals([
      102, 103, 104, 105, 106, 107, 108, 109, 110, 901
    ])
    expect(next.sides.away.battingOrder).deep.equals([102, 103])
    expect(next.sides.away.battingIndex).equals(1)
    expect(next.sides.away.defense.P).equals(null)
    expect(next.sides.away.defense.C).equals(102)
    expect(JSON.stringify(held)).equals(before)
    const returned = reconcileRoster(
      next,
      teamsOf(game),
      { away, home },
      { away: roster([901, 102]), home: [] },
      { away: [], home: [] }
    )
    expect(returned.sides.away.players.at(-1)).equals(101)
    expect(returned.sides.away.players.filter(id => id === 102)).length(1)
    expect(returned.players[102].local).equals(false)
    expect(returned.sides.away.battingOrder).deep.equals([102, 103])
    const empty = reconcileRoster(
      held,
      teamsOf(game),
      { away: [], home },
      { away: [], home: [] },
      { away: [], home: [] }
    )
    expect(empty.sides.away.battingIndex).equals(0)
    // Fielded by both sides, a player already in the game stays on their team.
    const both = reconcileRoster(
      held,
      teamsOf(game),
      { away, home },
      { away: [], home: roster([101]) },
      { away: [], home: [] }
    )
    expect(both.sides.away.players).includes(101)
    expect(both.sides.home.players).not.includes(101)
  })

  it('retains merged historical turns and fielding assignments until that player is unavailable', () => {
    const held = startingSetup(game, away, home)
    held.sides.away.battingOrder[1] = 101
    held.sides.away.defense.C = 101
    held.sides.away.battingIndex = 2
    const available = { away: away.filter((_, index) => index !== 1), home }
    const next = reconcileRoster(
      held,
      teamsOf(game),
      available,
      { away: [], home: [] },
      { away: [], home: [] }
    )
    expect(next.sides.away.battingOrder).deep.equals(
      held.sides.away.battingOrder
    )
    expect(next.sides.away.battingIndex).equals(2)
    expect(next.sides.away.defense.P).equals(101)
    expect(next.sides.away.defense.C).equals(101)
    const removed = reconcileRoster(
      next,
      teamsOf(game),
      available,
      { away: [], home: [] },
      { away: [101], home: [] }
    )
    expect(removed.sides.away.battingOrder).deep.equals(
      held.sides.away.battingOrder.filter(id => id !== 101)
    )
    expect(removed.sides.away.battingIndex).equals(0)
    expect(removed.sides.away.defense.P).equals(null)
    expect(removed.sides.away.defense.C).equals(null)
  })

  it('moves a saved entry to the side fielding them, unless they have been in the game', function () {
    const held = startingSetup(game, away, home)
    const id = 101
    const joined = {
      away: away.filter(row => asGumboId(row.gumboId) !== id),
      home: [...home, ...away.filter(row => asGumboId(row.gumboId) === id)]
    }
    const none = { away: [], home: [] }
    const moved = reconcileRoster(held, teamsOf(game), joined, none, none)
    expect(moved.players[id].teamId).equals(teamsOf(game).home.id)
    expect(moved.sides.home.players).includes(id)
    expect(moved.sides.away.players).not.includes(id)
    const played = reconcileRoster(
      held,
      teamsOf(game),
      joined,
      none,
      none,
      new Set([id])
    )
    expect(played.players[id].teamId).equals(teamsOf(game).away.id)
    expect(played.sides.home.players).not.includes(id)
    // Still fielded by the side the entry names, it stays there.
    const both = reconcileRoster(
      held,
      teamsOf(game),
      { away, home: joined.home },
      none,
      none
    )
    expect(both.players[id].teamId).equals(teamsOf(game).away.id)
    expect(both.sides.home.players).not.includes(id)
  })

  it('counts as appeared who batted or pitched, and a play under way once pitched to', function () {
    const play = (batter: number, playEvents: unknown[]): unknown => ({
      about: { halfInning: 'top' },
      matchup: { batter: { id: batter }, pitcher: { id: 9 } },
      runners: [],
      playEvents
    })
    const pitch = { details: { code: 'B' } }
    const change = { isSubstitution: true, details: { code: 'pinch' } }
    const state = (currentPlay: unknown): GameState =>
      ({
        liveData: { plays: { allPlays: [play(1, [pitch])], currentPlay } }
      }) as unknown as GameState
    expect([...appearedIn(state(null))]).members([1, 9])
    expect([...appearedIn(state(play(2, [])))]).members([1, 9])
    expect([...appearedIn(state(play(2, [pitch])))]).members([1, 2, 9])
    // A lineup change is no pitch: somebody announced has not appeared.
    expect([...appearedIn(state(play(2, [change])))]).members([1, 9])
  })

  describe('with a lineup change', function () {
    const add = (side: Side, player: number): ScoringAction => ({
      type: 'lineup',
      kind: 'addPlayer',
      side,
      player,
      name: `Bench ${player}`
    })
    const onBase = (
      kind: 'pinchRunner' | 'runner',
      player = 19
    ): ScoringAction => ({
      type: 'lineup',
      kind,
      side: 'away',
      base: '1B',
      player
    })
    const fielder: ScoringAction = {
      type: 'lineup',
      kind: 'substitute',
      side: 'home',
      player: 20,
      replaces: 16
    }
    const walked = (): GameState =>
      after(
        walk(scoredGame()),
        add('away', 19),
        add('away', 21),
        add('home', 20)
      )
    const { away, home } = {
      away: (state: GameState) => [...appearedBySide(state).away],
      home: (state: GameState) => [...appearedBySide(state).home]
    }

    it('counts somebody who stood on base through plays that never moved them', function () {
      for (const kind of ['pinchRunner', 'runner'] as const) {
        const stood = strikeout(
          strikeout(strikeout(after(walked(), onBase(kind))))
        )
        expect(away(stood)).includes(19)
      }
    })

    it('counts no runner or fielder until a pitch finds them there', function () {
      for (const kind of ['pinchRunner', 'runner'] as const) {
        expect(away(after(walked(), onBase(kind)))).members([1])
        expect(away(after(walked(), onBase(kind), ball))).includes(19)
      }
      expect(home(after(walked(), fielder))).not.includes(20)
      expect(home(after(walked(), ball, fielder))).not.includes(20)
      expect(home(after(walked(), ball, fielder, ball))).includes(20)
    })

    it('counts a fielder who came in during the at-bat that ended the half', function () {
      const last = strikeout(strikeout(walked()))
      const over = after(last, ball, fielder, strike, strike, strike, close)
      expect(over.liveData.plays.currentPlay!.about.halfInning).equals('bottom')
      expect(home(over)).includes(20)
    })

    it('counts nobody replaced before a pitch found them', function () {
      const swapped = after(
        walked(),
        onBase('pinchRunner'),
        onBase('pinchRunner', 21),
        ball
      )
      expect(away(swapped)).includes(21)
      expect(away(swapped)).not.includes(19)
    })

    it('counts no substitute waiting in the order or fielding for the side at bat', function () {
      const waiting: ScoringAction = {
        type: 'lineup',
        kind: 'substitute',
        side: 'away',
        player: 19,
        replaces: 5
      }
      expect(away(after(walked(), waiting, ball))).not.includes(19)
      const fieldingLater: ScoringAction = {
        type: 'lineup',
        kind: 'position',
        side: 'away',
        position: 'SS',
        player: 19
      }
      const later = after(walked(), ball, fieldingLater, ball)
      expect(away(later)).not.includes(19)
      expect(home(later)).not.includes(19)
    })

    it('counts a batter and a pitcher replaced after a pitch, and their replacements once pitched to', function () {
      const batter: ScoringAction = {
        type: 'lineup',
        kind: 'substitute',
        side: 'away',
        player: 19,
        replaces: 2
      }
      const pitcher: ScoringAction = {
        type: 'lineup',
        kind: 'substitute',
        side: 'home',
        player: 20,
        replaces: 10
      }
      const changed = after(walked(), ball, batter, pitcher)
      expect(away(changed)).includes(2)
      expect(away(changed)).not.includes(19)
      expect(home(changed)).includes(10)
      expect(home(changed)).not.includes(20)
      const faced = after(changed, ball)
      expect(away(faced)).includes(19)
      expect(home(faced)).includes(20)
      const out = after(walked(), ball, batter, strike, strike, strike, close)
      expect(away(out)).members([1, 2, 19])
    })

    it('counts a batter and a pitcher replaced before any pitch as neither', function () {
      const swapped = after(
        walked(),
        {
          type: 'lineup',
          kind: 'substitute',
          side: 'away',
          player: 19,
          replaces: 2
        },
        ball
      )
      expect(away(swapped)).includes(19)
      expect(away(swapped)).not.includes(2)
    })

    it('counts the batter and pitcher of a closed play with no pitch in it', function () {
      const skipped = after(
        walked(),
        { type: 'result', eventType: 'intent_walk' },
        close
      )
      expect(away(skipped)).includes(2)
    })

    it('counts no change of the hosts off the field', function () {
      const state = after(walked(), ball)
      state.liveData.plays.currentPlay!.playEvents.unshift({
        ...state.liveData.plays.currentPlay!.playEvents[0],
        isSubstitution: true,
        position: 'DH',
        player: { id: 20, fullName: 'Bench 20' }
      })
      expect(home(state)).not.includes(20)
    })
  })

  it('names each side apart, for who a stand-in play lists too', function () {
    const state = {
      liveData: {
        plays: {
          allPlays: [
            {
              about: { halfInning: 'bottom' },
              matchup: { batter: { id: 0 }, pitcher: { id: 0 } },
              runners: [],
              playEvents: [],
              appeared: { batting: [1, 5], fielding: [10] }
            }
          ],
          currentPlay: null
        }
      }
    } as unknown as GameState
    const { away, home } = appearedBySide(state)
    expect([...home]).members([1, 5])
    expect([...away]).members([10])
  })

  it('counts a fielder and a runner of a play as appeared, and not the side at bat', function () {
    const state = {
      liveData: {
        plays: {
          allPlays: [
            {
              about: { halfInning: 'top' },
              matchup: { batter: { id: 1 }, pitcher: { id: 9 } },
              runners: [{ details: { runner: { id: 3 } } }],
              playEvents: [],
              lineups: {
                began: {
                  home: { defense: { C: 7, LF: null } },
                  away: { defense: { C: 8 } }
                }
              }
            }
          ],
          currentPlay: null
        }
      }
    } as unknown as GameState
    expect([...appearedIn(state)]).members([1, 9, 3, 7])
  })

  it('keeps roster order without a default', function () {
    const setup = startingSetup(game, away, home)
    expect(arranged(setup, 'away').order).deep.equals([
      101, 102, 103, 104, 105, 106, 107, 108, 109, 110
    ])
    expect(startingSetup(game, away, home, { away: null })).deep.equals(setup)
  })

  it('fills the order and the defence from the default', function () {
    const lineup: Lineup = {
      batters: [109, 108, 107, 106, 105, 104, 103, 102, 101].map(id =>
        person(id)
      ),
      defense: {
        ...noDefense(),
        P: person(105),
        C: person(104),
        SS: person(101)
      }
    }
    const setup = startingSetup(game, away, home, { away: lineup })
    expect(arranged(setup, 'away')).deep.equals({
      order: [109, 108, 107, 106, 105, 104, 103, 102, 101],
      defense: { P: 105, C: 104, SS: 101 }
    })
    // The roster player the default leaves out sits on the bench.
    const bench = setup.sides.away.players.map(id => setup.players[id].id)
    expect(bench).includes(110)
    // The other side is built from its roster.
    expect(arranged(setup, 'home').order).deep.equals([
      201, 202, 203, 204, 205, 206, 207, 208, 209
    ])
  })

  it('drops departed and unpersisted default players and benches newcomers', function () {
    const lineup: Lineup = {
      batters: [
        person(101),
        person(null, 'Guest'),
        person(999),
        person(102),
        person(null, 'Guest')
      ],
      defense: {
        ...noDefense(),
        P: person(null, 'Guest'),
        C: person(999),
        '1B': person(101),
        SS: person(101)
      }
    }
    // 999 has left; 103 is new; the roster is short, so it would top up.
    const setup = startingSetup(game, roster([101, 102, 103]), home, {
      away: lineup
    })
    expect(arranged(setup, 'away')).deep.equals({
      order: [101, 102],
      defense: { '1B': 101 }
    })
    const team = setup.sides.away
    expect(team.players).deep.equals([101, 102, 103])
    expect(
      Object.values(setup.players).filter(p => p.teamId === 'away')
    ).length(3)
    expect(setup.sides.away.battingIndex).equals(0)
  })

  it('keeps a short roster without inventing players', function () {
    const short = roster([101, 102, 103])
    const filled = startingSetup(game, short, home)
    expect(arranged(filled, 'away').order).deep.equals([101, 102, 103])
    const kept = startingSetup(game, short, home, {}, false)
    expect(arranged(kept, 'away').order).deep.equals([101, 102, 103])
    expect(arranged(kept, 'away').defense).deep.equals({
      P: 101,
      C: 102,
      '1B': 103
    })
  })

  it('starts an empty roster with nobody', function () {
    const empty = startingSetup(game, [], home, {}, false)
    expect(empty.sides.away).deep.include({
      players: [],
      battingOrder: [],
      battingIndex: 0
    })
    expect(
      Object.values(empty.sides.away.defense).every(id => id == null)
    ).equals(true)
    const made = startingSetup(game, [], [])
    expect(made.sides.away.battingOrder).length(0)
    expect(made.sides.home.battingOrder).length(0)
    expect(
      made.sides.home.battingOrder.every(id => made.players[id].local)
    ).equals(true)
    // Staff and anyone else who does not play is left off.
    const staff = asRosterEntry({
      userId: userIdOfGumbo(300),
      gumboId: 300,
      shortName: 'Coach',
      jersey: '',
      positions: [],
      isPlayer: false,
      role: 'coach',
      section: 'staff',
      staffRoles: [],
      inheritedFrom: null
    })
    expect(
      startingSetup(game, [staff], home, {}, false).sides.away.players
    ).deep.equals([])
  })

  it("names each side's team from the game", function () {
    expect(teamsOf(game)).deep.equals({
      away: { id: 'away', name: 'Owls', logoUrl: game.awayLogoUrl },
      home: { id: 'home', name: 'Hawks', logoUrl: game.homeLogoUrl }
    })
  })

  it('keeps incomplete defaults visible for lineup and defensive setup', function () {
    const gone: Lineup = {
      batters: [person(998), person(999)],
      defense: { ...noDefense(), P: person(101) }
    }
    const empty = startingSetup(game, away, home, { away: gone })
    expect(empty.sides.away.battingOrder).deep.equals([])
    expect(empty.sides.away.defense.P).not.equals(null)
    const noPitcher: Lineup = {
      batters: [person(101)],
      defense: { ...noDefense(), P: person(999) }
    }
    const incomplete = startingSetup(game, away, home, { away: noPitcher })
    expect(incomplete.sides.away.battingOrder).has.length(1)
    expect(incomplete.sides.away.defense.P).equals(null)
  })
})

describe('a reader who can see a side left unseen', function () {
  const away = roster([101, 102, 103, 104, 105, 106, 107, 108, 109])
  const home = roster([201, 202, 203, 204, 205, 206, 207, 208, 209])
  const stored = startingSetup(game, away, home)
  const state = freshGame(
    'g1',
    teamsOf(game),
    stored,
    undefined,
    BASEBALL_GAME_RULES
  )
  const reversed: Lineup = {
    batters: [109, 108, 107, 106, 105, 104, 103, 102, 101].map(id =>
      person(id)
    ),
    defense: noDefense()
  }
  const blind: ScoringAction = {
    type: 'lineup',
    kind: 'roster',
    setup: stored,
    unseen: ['away'],
    confirmed: ['home']
  }

  it('shows the default while the stored order is still that roster order', function () {
    const shown = shownWithDefault(state, [blind], 'away', reversed)
    expect(arranged(setupOf(shown), 'away').order).deep.equals([
      109, 108, 107, 106, 105, 104, 103, 102, 101
    ])
    expect(arranged(setupOf(state), 'away').order[0]).equals(101)
    expect(shownWithDefault(state, [blind], 'home', reversed)).equals(state)
    expect(shownWithDefault(state, [blind], 'away', null)).equals(state)
    expect(defaultPending(state, [blind], 'away', reversed)).equals(true)
    expect(defaultPending(state, [blind], 'home', reversed)).equals(false)
    expect(defaultPending(state, [blind], 'away', null)).equals(false)
    const both = withVisibleDefaults(state, [blind], {
      away: reversed,
      home: reversed
    })
    expect(arranged(setupOf(both), 'away').order[0]).equals(109)
    expect(arranged(setupOf(both), 'home').order[0]).equals(201)
    // A default that is the stored order has nothing to apply.
    const stands = lineupOf(lineupsOf(state), 'away', state.gameData.players)
    expect(defaultPending(state, [blind], 'away', stands)).equals(false)
  })

  it('names the lineups a first save may give a side: the one it opened with, and roster order', function () {
    const shown = shownWithDefault(state, [blind], 'away', reversed)
    // A game-only player is never in the roster order a save leaves.
    const { players } = shown.gameData
    const team = shown.liveData.boxscore.teams.away
    players[901] = { ...players[101], id: 901, local: true }
    team.players = [901, ...team.players]
    const orders = (side: Side): Array<Array<number | null>> =>
      unsavedLineups(shown, side).map(({ batters }) =>
        batters.map(({ gumboId }) => gumboId)
      )
    const rosterOrder = [101, 102, 103, 104, 105, 106, 107, 108, 109]
    expect(orders('away')).deep.equals([
      [...rosterOrder].reverse(),
      rosterOrder
    ])
    // Everybody fields in the second as a save of the bare roster has it.
    expect(unsavedLineups(shown, 'away')[1]).deep.equals(
      lineupOf(stored.sides, 'away', stored.players)
    )
    const [opened, inOrder] = unsavedLineups(shown, 'home')
    expect(opened).deep.equals(inOrder)
    // A save that arranged the side was shown another order than the roster's.
    expect(unsavedLineups(shown, 'away', true)).deep.equals([
      unsavedLineups(shown, 'away')[0]
    ])
  })

  it('shows the stored lineup once it is no longer that order', function () {
    const changed = setupOf(state)
    const order = changed.sides.away.battingOrder
    changed.sides.away.battingOrder = [order[1], order[0], ...order.slice(2)]
    const next = freshGame(
      'g1',
      teamsOf(game),
      changed,
      undefined,
      BASEBALL_GAME_RULES
    )
    const shown = shownWithDefault(
      next,
      [blind, { type: 'lineup', kind: 'roster', setup: changed }],
      'away',
      reversed
    )
    expect(shown).equals(next)
    expect(arranged(setupOf(shown), 'away').order[0]).equals(102)
  })
  it('leaves somebody on both rosters off both, until a coach leaves them out of one', function () {
    const roster = (id: number, name: string): RosterEntry =>
      asRosterEntry({
        userId: userIdOfGumbo(id),
        gumboId: id,
        shortName: name,
        jersey: null,
        positions: [],
        bats: 'right',
        throws: 'right',
        isPlayer: true,
        role: 'player',
        section: 'player',
        staffRoles: [],
        inheritedFrom: null
      })
    const both = roster(70, 'Both Sides')
    const game = {
      awayTeamId: 'tem_a',
      awayTeamName: 'Falcons',
      awayLogoUrl: null,
      homeTeamId: 'tem_h',
      homeTeamName: 'Owls',
      homeLogoUrl: null
    }
    const away = [both, roster(71, 'Only Away')]
    const home = [both, roster(72, 'Only Home')]
    const setup = startingSetup(game, away, home, {}, false)
    expect(setup.players[70]).equals(undefined)
    expect(setup.sides.away.players).deep.equals([71])
    expect(setup.sides.home.players).deep.equals([72])
    // Left out of one side, they play for the other.
    const chosen = startingSetup(
      { ...game, unrostered: { away: [70], home: [] } },
      away,
      home,
      {},
      false
    )
    expect(chosen.sides.away.players).deep.equals([71])
    expect(chosen.sides.home.players).has.members([70, 72])
    // Somebody who has played stays with the team they played for.
    const held = reconcileRoster(
      chosen,
      teamsOf(game),
      { away, home },
      { away: [], home: [] },
      { away: [], home: [] }
    )
    expect(held.sides.home.players).includes(70)
    expect(held.sides.away.players).not.includes(70)
  })
})
