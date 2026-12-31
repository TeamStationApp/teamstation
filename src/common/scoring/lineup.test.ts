import { expect } from 'chai'
import { describe, it } from 'mocha'

import { after, game, TEAMS, walk } from '../../test/scoringGames'
import { applyAction } from './apply'
import { BASEBALL_GAME_RULES } from './gameRules'
import { replayPlays } from './gumbo'
import {
  addPlayer,
  applyOverride,
  applyRoster,
  freshGame,
  newSetup,
  overrideOf,
  pitchThrown,
  placesTaken,
  recordsOverrideReplacement,
  startAppearance,
  validateRoster
} from './lineup'
import { carriedScore } from './reopenEffect'
import { applyRosterCommands, rosterSituation } from './rosterCommands'
import { type GameState, type PlayEvent, setupOf } from './state'

describe('the lineups of a game reopened with its score alone', function () {
  for (const half of ['top', 'bottom'] as const) {
    const side = half === 'top' ? 'away' : 'home'
    /** A game whose carried score was made in the `half` of the second. */
    const carried = (): GameState => {
      const start = game()
      const replayed = replayPlays(
        {
          plays: carriedScore({
            linescore: {
              innings: [
                { num: 1, away: { runs: 2 }, home: { runs: 1 } },
                {
                  num: 2,
                  away: { runs: 1 },
                  home: { runs: half === 'top' ? null : 0 }
                }
              ]
            },
            awayScore: 3,
            homeScore: 1
          }),
          currentPlay: null
        },
        {
          gamePk: start.gamePk,
          teams: TEAMS,
          setup: setupOf(start),
          rules: BASEBALL_GAME_RULES
        }
      )
      expect(replayed.problems).deep.equals([])
      const line = replayed.state.liveData.linescore
      expect([line.currentInning, line.isTopInning]).deep.equals([
        2,
        half === 'top'
      ])
      return replayed.state
    }

    it(`are the ones it starts with until something is scored, in the ${half} of an inning`, function () {
      const state = carried()
      const setup = setupOf(state)
      const team = setup.sides[side]
      const [first, second, third, ...rest] = team.battingOrder
      const { P: pitcher, C: catcher } = team.defense
      team.defense.P = catcher
      team.defense.C = pitcher
      // One man out of the order and two in, and another to bat first.
      const extra = [31, 32]
      for (const id of extra)
        setup.players[id] = {
          ...setup.players[third],
          id,
          fullName: `Player ${id}`
        }
      team.players.push(...extra)
      setup.tagOrder.push(...extra)
      team.battingOrder = [second, first, ...extra, ...rest]
      const set = applyAction(state, { type: 'lineup', kind: 'roster', setup })
      expect(set.problems).deep.equals([])
      const batting = set.state.liveData.boxscore.teams[side]
      expect(batting.battingOrder[batting.battingIndex]).equals(second)
      expect(rosterSituation(set.state).live).equals(false)
      const pitched = applyAction(set.state, { type: 'pitch', call: 'B' }).state
      const play = pitched.liveData.plays.currentPlay!
      expect(play.matchup.batter.id).equals(second)
      expect(play.playEvents.map(event => event.details.code)).deep.equals([
        'B'
      ])
      expect(rosterSituation(pitched).live).equals(true)
    })
  }
})

describe('pending lineup roles and selected pregame turns', function () {
  it('drops a removed player’s waiting event before later pregame roster edits', function () {
    const state = game()
    state.overrideLineupSetup = true
    state.liveData.boxscore.teams.away.battingOrder.pop()
    state.liveData.boxscore.teams.away.defense.RF = null
    state.liveData.boxscore.teams.home.defense.P = null
    state.pendingLineupEvents = [
      {
        index: 0,
        isPitch: false,
        type: 'action',
        isSubstitution: true,
        details: { code: 'defensive_switch', description: 'Defensive switch' },
        position: 'RF',
        count: { balls: 0, strikes: 0, outs: 0 },
        player: { id: 9, fullName: 'Player 9' }
      }
    ]
    const setup = setupOf(state)
    delete setup.players[9]
    setup.sides.away.players = setup.sides.away.players.filter(id => id !== 9)
    const removed = applyAction(state, {
      type: 'lineup',
      kind: 'roster',
      setup
    })
    expect(removed.problems).deep.equals([])
    expect(removed.state.pendingLineupEvents).equals(undefined)
    expect(recordsOverrideReplacement(removed.state)).equals(false)
    const later = setupOf(removed.state)
    later.sides.home.defense.P = 10
    later.sides.away.defense.C = null
    later.sides.away.defense.SS = 2
    const edited = applyAction(removed.state, {
      type: 'lineup',
      kind: 'roster',
      setup: later
    })
    expect(edited.problems).deep.equals([])
    expect(edited.state.pendingLineupEvents).equals(undefined)
    expect(edited.state.liveData.plays.currentPlay!.playEvents).deep.equals([])
  })

  it('treats late-start defensive assignments as setup until scoring begins', function () {
    let state = applyAction(game(), {
      type: 'gameFlow',
      kind: 'override',
      inning: 3,
      top: false,
      batter: 10,
      balls: 1,
      clearPitcher: true
    }).state
    const setup = setupOf(state)
    setup.sides.away.defense.P = 2
    setup.sides.away.defense.C = 1
    const repaired = applyAction(state, {
      type: 'lineup',
      kind: 'roster',
      setup
    })
    expect(repaired.problems).deep.equals([])
    state = repaired.state
    expect(state.pendingLineupEvents).equals(undefined)
    const pitched = applyAction(state, { type: 'pitch', call: 'B' })
    expect(pitched.problems).deep.equals([])
    expect(
      pitched.state.liveData.plays.currentPlay!.playEvents.map(
        event => event.details.code
      )
    ).deep.equals(['B'])
  })

  for (const context of ['legacy', 'override', 'pending'])
    it(`preserves legacy cross-team attribution except in new setup context: ${context}`, function () {
      const state = applyAction(game(), { type: 'pitch', call: 'B' }).state
      state.liveData.boxscore.teams.home.defense.C = null
      const previous: PlayEvent = {
        index: 1,
        isPitch: false,
        type: 'action',
        isSubstitution: true,
        details: {
          code: 'defensive_switch',
          description: 'Defensive switch',
          fromPosition: 'C'
        },
        position: 'SS',
        count: { balls: 1, strikes: 0, outs: 0 },
        player: { id: 2, fullName: 'Player 2' }
      }
      if (context === 'pending') state.pendingLineupEvents = [previous]
      else state.liveData.plays.currentPlay!.playEvents.push(previous)
      if (context === 'override') state.overrideLineupSetup = true
      const setup = setupOf(state)
      setup.sides.home.defense['1B'] = null
      setup.sides.home.defense.C = 12
      const changed = applyAction(state, {
        type: 'lineup',
        kind: 'roster',
        setup
      })
      expect(changed.problems).deep.equals([])
      const replacement =
        changed.state.liveData.plays.currentPlay!.playEvents.find(
          event => event.player.id === 12
        )
      expect(replacement?.position).equals('C')
      expect(replacement?.replacedPlayer?.id).equals(
        context === 'legacy' ? 2 : undefined
      )
    })
  it('keeps chained defensive changes ordered across pitcher repair, with the same attribution as an open play', function () {
    const change = (
      state: ReturnType<typeof game>,
      first: boolean
    ): ReturnType<typeof game> => {
      const setup = setupOf(state)
      if (first) {
        setup.sides.home.defense.C = null
        setup.sides.home.defense.SS = 11
      } else {
        setup.sides.home.defense['1B'] = null
        setup.sides.home.defense.C = 12
      }
      const result = applyAction(state, {
        type: 'lineup',
        kind: 'roster',
        setup
      })
      expect(result.problems).deep.equals([])
      return result.state
    }
    const opened = applyAction(game(), { type: 'pitch', call: 'B' }).state
    const baseline = change(change(opened, true), false)
      .liveData.plays.currentPlay!.playEvents.filter(
        event => event.isSubstitution === true
      )
      .map((event, index) => ({ ...event, index }))
    let state = applyAction(opened, {
      type: 'gameFlow',
      kind: 'override',
      top: false,
      batter: 10,
      balls: 1,
      clearPitcher: true
    }).state
    state = change(state, true)
    expect(
      state.pendingLineupEvents?.map(event => event.player.id)
    ).deep.equals([11])
    const setup = setupOf(state)
    setup.sides.away.defense.P = 1
    state = applyAction(state, { type: 'lineup', kind: 'roster', setup }).state
    state = change(state, false)
    expect(state.liveData.plays.currentPlay!.playEvents).deep.equals([])
    expect(state.pendingLineupEvents).deep.equals(baseline)
    expect(state.pendingLineupEvents?.[1].replacedPlayer?.id).equals(11)
    state = applyAction(state, {
      type: 'gameFlow',
      kind: 'override',
      top: true,
      batter: 1,
      clearPitcher: true
    }).state
    const repair = setupOf(state)
    repair.sides.home.defense.P = 10
    state = applyAction(state, {
      type: 'lineup',
      kind: 'roster',
      setup: repair
    }).state
    expect(state.liveData.plays.currentPlay!.playEvents).deep.equals(baseline)
    expect(state.pendingLineupEvents).equals(undefined)
  })
  it('keeps the other opening team at its new leadoff slot', function () {
    let state = game()
    state = applyAction(state, {
      type: 'gameFlow',
      kind: 'override',
      batter: 4,
      batterIndex: 3
    }).state
    const setup = setupOf(state)
    setup.sides.home.battingOrder = [11, 10, 12, 13, 14, 15, 16, 17, 18]
    const changed = applyAction(state, {
      type: 'lineup',
      kind: 'roster',
      setup
    })
    expect(changed.problems).deep.equals([])
    expect(changed.state.liveData.boxscore.teams.home.battingIndex).equals(0)
    expect(changed.state.liveData.boxscore.teams.away.battingIndex).equals(3)
  })
  it('waits for each team’s offensive or defensive half and tolerates a missing event player', function () {
    const state = game()
    const event = (id: number, code: string, position?: string): PlayEvent => ({
      index: 0,
      isPitch: false,
      type: 'action',
      isSubstitution: true,
      details: { description: 'Lineup change', code },
      position,
      count: { balls: 0, strikes: 0, outs: 0 },
      player: { id, fullName: 'Player' }
    })
    state.pendingLineupEvents = [
      event(2, 'defensive_switch', 'SS'),
      event(11, 'defensive_switch', 'SS'),
      event(3, 'offensive_substitution', 'PH'),
      event(12, 'offensive_substitution', 'PR'),
      event(4, 'ts_batting_order'),
      event(999, 'defensive_switch', 'RF')
    ]
    startAppearance(state)
    expect(
      state.liveData.plays.currentPlay!.playEvents.map(event => event.player.id)
    ).deep.equals([11, 3, 4])
    expect(state.pendingLineupEvents.map(event => event.player.id)).deep.equals(
      [2, 12]
    )
    state.liveData.linescore.isTopInning = false
    startAppearance(state)
    expect(
      state.liveData.plays.currentPlay!.playEvents.map(event => event.player.id)
    ).deep.equals([2, 12])
    expect(state.pendingLineupEvents).equals(undefined)
  })

  for (const { order, selected, removed, expected } of [
    { order: [1, 2, 3, 4, 5], selected: 3, removed: 1, expected: 2 },
    { order: [1, 2, 1, 3], selected: 2, removed: 1, expected: 1 },
    { order: [1, 2, 3, 4, 5], selected: 3, removed: 3, expected: 3 }
  ])
    it(`follows a selected pregame occurrence through removal: ${order.join(',')}/${selected}/${removed}`, function () {
      let state = game()
      state.liveData.boxscore.teams.away.battingOrder = order
      const selectedResult = applyAction(state, {
        type: 'gameFlow',
        kind: 'override',
        batter: order[selected],
        batterIndex: selected
      })
      expect(selectedResult.problems).deep.equals([])
      state = selectedResult.state
      const setup = setupOf(state)
      setup.sides.away.battingOrder.splice(removed, 1)
      const changed = applyAction(state, {
        type: 'lineup',
        kind: 'roster',
        setup
      })
      expect(changed.problems).deep.equals([])
      expect(changed.state.liveData.boxscore.teams.away.battingIndex).equals(
        expected
      )
      expect(changed.state.liveData.linescore.offense.batter?.id).equals(
        setup.sides.away.battingOrder[expected]
      )
    })
})

describe('player identities', function () {
  it('keeps sparse persistent identities and rejects invalid or duplicate guests', function () {
    const state = game()
    const id = Number.MAX_SAFE_INTEGER
    expect(addPlayer(state, 'away', id, 'Babe Ruth')).equals(id)
    expect(state.gameData.players[id].id).equals(id)
    expect(state.meta.tagOrder.at(-1)).equals(id)
    const before = structuredClone(state)
    for (const invalid of [id, 0, -1, 1.5, Infinity, id + 1])
      expect(() => addPlayer(state, 'home', invalid, 'Willie Mays')).throws()
    expect(state).deep.equals(before)
  })
})

describe('a new game from two rosters', function () {
  it('keeps only persisted players and fills their available positions', function () {
    const setup = newSetup(TEAMS, {
      away: [
        {
          gumboId: 501,
          shortName: 'Albert P',
          positions: ['SS', 'P'],
          bats: 'left',
          throws: 'left',
          jersey: '7'
        },
        { gumboId: 502, shortName: 'Cat C', positions: ['C'] }
      ],
      home: []
    })
    const away = setup.sides.away
    expect(away.players).deep.equals([501, 502])
    expect(setup.players[501]).includes({
      id: 501,
      fullName: 'Albert P',
      bats: 'left',
      local: false
    })
    expect(setup.players[3]).equals(undefined)
    expect(away.defense.P).equals(501)
    expect(away.defense.C).equals(502)
    expect(away.defense['1B']).equals(null)
    expect(away.defense.SS).equals(null)
    const state = freshGame('g2', TEAMS, setup, undefined, BASEBALL_GAME_RULES)
    expect(state.liveData.linescore.offense.batter!.id).equals(501)
    expect(state.liveData.plays.currentPlay).equals(null)
    expect(state.liveData.linescore.defense.P).equals(null)
  })

  it('refuses a player listed twice', function () {
    expect(() =>
      newSetup(TEAMS, {
        away: [
          { gumboId: 1, shortName: 'A' },
          { gumboId: 1, shortName: 'A' }
        ],
        home: []
      })
    ).to.throw('Player appears more than once in the game roster')
  })
})

describe('roster checks', function () {
  it('retains merged historical turns and positions without permitting new duplicates', function () {
    const state = after(game(), { type: 'pitch', call: 'B' })
    const away = state.liveData.boxscore.teams.away
    away.battingOrder[1] = 1
    away.defense.C = away.defense.P
    away.battingIndex = 1
    const setup = setupOf(state)
    const applied = applyRoster(state, setup)
    expect(applied.error).equals(undefined)
    expect(applied.state!.liveData.boxscore.teams.away.battingIndex).equals(1)
    expect(
      applied.state!.liveData.boxscore.teams.away.battingOrder
    ).deep.equals(away.battingOrder)
    expect(applied.state!.liveData.boxscore.teams.away.defense).deep.equals(
      away.defense
    )
    // The exception is bounded by existing occurrences on this same side.
    const extraTurn = structuredClone(setup)
    extraTurn.sides.away.battingOrder[2] = 1
    expect(applyRoster(state, extraTurn).error).includes('duplicate lineup')
    const extraPosition = structuredClone(setup)
    extraPosition.sides.away.defense['1B'] = away.defense.P
    expect(applyRoster(state, extraPosition).error).includes(
      'duplicate defender'
    )
    const opposite = structuredClone(setup)
    opposite.sides.home.battingOrder[1] = opposite.sides.home.battingOrder[0]
    expect(applyRoster(state, opposite).error).includes('duplicate lineup')
    // Starting a new game still requires a unique order and defense.
    expect(validateRoster(state)).includes('duplicate lineup')
    const corrected = structuredClone(setup)
    corrected.sides.away.battingOrder = [...new Set(away.battingOrder)]
    corrected.sides.away.defense.C = null
    const correction = applyRoster(state, corrected)
    expect(correction.error).equals(undefined)
    expect(correction.state!.liveData.boxscore.teams.away.battingIndex).equals(
      0
    )
  })

  it('updates a current batter’s edited hand before the first pitch without rewriting pitched appearances or manual choices', function () {
    const state = game()
    const setup = setupOf(state)
    setup.players[1].bats = 'left'
    const edited = applyAction(state, { type: 'lineup', kind: 'roster', setup })
    expect(edited.problems).deep.equals([])
    expect(edited.state.gameData.players[1].bats).equals('left')
    expect(
      edited.state.liveData.plays.currentPlay!.matchup.batSide.code
    ).equals('L')
    const pitched = after(state, { type: 'pitch', call: 'B' })
    const events = structuredClone(
      pitched.liveData.plays.currentPlay!.playEvents
    )
    const afterPitch = applyAction(pitched, {
      type: 'lineup',
      kind: 'roster',
      setup
    })
    expect(afterPitch.problems).deep.equals([])
    expect(afterPitch.state.gameData.players[1].bats).equals('left')
    expect(
      afterPitch.state.liveData.plays.currentPlay!.matchup.batSide.code
    ).equals('R')
    expect(afterPitch.state.liveData.plays.currentPlay!.playEvents).deep.equals(
      events
    )
    state.gameData.players[1].bats = 'switch'
    const switched = after(state, {
      type: 'lineup',
      kind: 'batterSide',
      batSide: 'L'
    })
    const unrelated = setupOf(switched)
    unrelated.players[2].jersey = '00'
    expect(
      applyRoster(switched, unrelated).state!.liveData.plays.currentPlay!
        .matchup.batSide.code
    ).equals('L')
    unrelated.players[1].bats = 'right'
    expect(
      applyRoster(switched, unrelated).state!.liveData.plays.currentPlay!
        .matchup.batSide.code
    ).equals('R')
  })
  it('says what is wrong with a lineup', function () {
    const check = (
      edit: (setup: ReturnType<typeof setupOf>) => void
    ): string | undefined => {
      const setup = setupOf(game())
      edit(setup)
      return validateRoster({
        gameData: { teams: TEAMS, players: setup.players },
        liveData: { boxscore: { teams: setup.sides } }
      })
    }
    expect(check(() => undefined)).equals(undefined)
    expect(check(s => (s.sides.away.battingOrder = []))).equals(
      'Visitors needs a lineup.'
    )
    expect(check(s => s.sides.away.battingOrder.push(1))).equals(
      'Visitors has an invalid or duplicate lineup player.'
    )
    expect(check(s => (s.sides.home.defense.P = null))).equals(
      'Hosts needs a pitcher.'
    )
    expect(check(s => (s.sides.home.defense.C = 3))).equals(
      'Hosts has an invalid or duplicate defender.'
    )
  })

  it('keeps the batter due, or finds the next one still in the order', function () {
    const state = game()
    const setup = setupOf(state)
    setup.sides.away.battingOrder = [2, 3, 4, 5, 6, 7, 8, 9]
    const applied = applyRoster(state, setup)
    expect(applied.state!.liveData.linescore.offense.batter!.id).equals(2)
    expect(applied.state!.liveData.plays.currentPlay!.matchup.batter.id).equals(
      2
    )
  })

  it('bats each side from the top of its new order before the game has begun', function () {
    const state = game()
    const setup = setupOf(state)
    setup.sides.away.battingOrder = [2, 3, 1, 4, 5, 6, 7, 8, 9]
    setup.sides.home.battingOrder = [12, 10, 11, 13, 14, 15, 16, 17, 18]
    const applied = applyAction(state, {
      type: 'lineup',
      kind: 'roster',
      setup
    })
    expect(applied.problems).deep.equals([])
    const teams = applied.state.liveData.boxscore.teams
    expect(teams.away.battingIndex).equals(0)
    expect(teams.home.battingIndex).equals(0)
    expect(applied.state.liveData.linescore.offense.batter!.id).equals(2)
    expect(applied.state.liveData.plays.currentPlay!.matchup.batter.id).equals(
      2
    )
  })

  it('bats whoever leads off once the old leadoff is replaced before the game', function () {
    const state = game()
    const draft = structuredClone(state)
    const bench = addPlayer(draft, 'away', 19, 'Lindor')
    const order = draft.liveData.boxscore.teams.away.battingOrder
    order[0] = bench
    const due = (): number =>
      applyRoster(state, setupOf(draft)).state!.liveData.linescore.offense
        .batter!.id
    expect(due()).equals(bench)
    // The man who took the leadoff's place bats fifth: the new leadoff is due.
    order.splice(0, 1)
    order.splice(4, 0, bench)
    expect(order.slice(0, 5)).deep.equals([2, 3, 4, 5, bench])
    expect(due()).equals(2)
  })

  it('keeps the batter due through a reorder once the first pitch is thrown', function () {
    const state = after(game(), { type: 'pitch', call: 'B' })
    const setup = setupOf(state)
    setup.sides.away.battingOrder = [2, 3, 1, 4, 5, 6, 7, 8, 9]
    const applied = applyAction(state, {
      type: 'lineup',
      kind: 'roster',
      setup
    })
    expect(applied.problems).deep.equals([])
    expect(applied.state.liveData.linescore.offense.batter!.id).equals(1)
    expect(applied.state.liveData.boxscore.teams.away.battingIndex).equals(2)
  })

  it('bats the leadoff of a lineup dictated and saved before the game (R1, R3, R6)', function () {
    const state = game()
    const situation = rosterSituation(state)
    const fourth = applyRosterCommands(
      state,
      [
        {
          type: 'placeInLineup',
          side: 'away',
          places: [{ player: 1, slot: 4 }]
        }
      ],
      situation
    )
    if ('problem' in fourth) throw new Error(fourth.problem)
    expect(fourth.draft.liveData.boxscore.teams.away.battingOrder).deep.equals([
      2, 3, 4, 1, 5, 6, 7, 8, 9
    ])
    const nine = applyRosterCommands(
      fourth.draft,
      [{ type: 'setLineup', side: 'away', order: [3, 2, 1, 4, 5, 6, 7, 8, 9] }],
      situation
    )
    if ('problem' in nine) throw new Error(nine.problem)
    const saved = applyAction(state, {
      type: 'lineup',
      kind: 'roster',
      setup: setupOf(nine.draft)
    })
    expect(saved.problems).deep.equals([])
    expect(saved.state.liveData.linescore.offense.batter!.id).equals(3)
    expect(saved.state.liveData.plays.currentPlay!.matchup.batter.id).equals(3)
    const pitched = after(saved.state, { type: 'pitch', call: 'B' })
    expect(pitched.liveData.plays.currentPlay!.matchup.batter.id).equals(3)
  })

  it('takes a whole new order before the game, however many come in or leave', function () {
    const order = (state: ReturnType<typeof game>): number[] =>
      Array.from({ length: 11 }, (_, n) =>
        addPlayer(state, 'away', 900 + n, `New ${n + 1}`, '')
      )
    // Nine men out and eleven in, as a lineup read from another app is:
    // nobody can be said to have taken anybody's place.
    const state = game()
    const eleven = order(state)
    const setup = setupOf(state)
    setup.sides.away.battingOrder = eleven
    const applied = applyRoster(state, setup)
    expect(applied.error).equals(undefined)
    expect(
      applied.state!.liveData.boxscore.teams.away.battingOrder
    ).deep.equals(setup.sides.away.battingOrder)
    expect(applied.takers!.away.size).equals(0)
    // Once the game has begun, the same change is still refused.
    const begun = after(game(), { type: 'pitch', call: 'B' })
    const late = order(begun)
    const later = setupOf(begun)
    later.sides.away.battingOrder = late
    expect(applyRoster(begun, later).error).matches(/^Put only one man in/)
  })

  it('refuses a next batter who is already on base', function () {
    const state = walk(game())
    const setup = setupOf(state)
    setup.sides.away.battingOrder = [1]
    expect(applyRoster(state, setup).error).equals(
      'Choose a next batter in the lineup who is not already on base.'
    )
  })

  it('opens a play for a batter when there was none', function () {
    const state = game()
    state.liveData.plays.currentPlay = null
    const applied = applyRoster(state, setupOf(state))
    expect(applied.state!.liveData.plays.currentPlay!.matchup.batter.id).equals(
      1
    )
  })
})

describe('the first pitch (U24, U25)', function () {
  it('is thrown only once a pitch is, not by a lineup, a defense change or a substitution', function () {
    let state = game()
    expect(pitchThrown(state)).equals(false)
    state = after(state, {
      type: 'lineup',
      kind: 'roster',
      setup: setupOf(state)
    })
    expect(pitchThrown(state)).equals(false)
    state = after(state, {
      type: 'lineup',
      kind: 'position',
      side: 'home',
      position: 'LF',
      player: 18
    })
    expect(pitchThrown(state)).equals(false)
    const bench = addPlayer(state, 'away', 19, 'Lindor')
    state = after(state, {
      type: 'lineup',
      kind: 'substitute',
      side: 'away',
      player: bench,
      replaces: 9
    })
    expect(pitchThrown(state)).equals(false)
    state = after(state, { type: 'pitch', call: 'B' })
    expect(pitchThrown(state)).equals(true)
    // A finished play keeps its pitches.
    expect(pitchThrown(walk(game()))).equals(true)
  })

  it('keeps the batting slot through a swap when the save says so', function () {
    // Two walks: the third batter is due, with a ball on him.
    const state = after(walk(walk(game())), { type: 'pitch', call: 'B' })
    expect(state.liveData.boxscore.teams.away.battingIndex).equals(2)
    const setup = setupOf(state)
    setup.sides.away.battingOrder = [1, 2, 4, 3, 5, 6, 7, 8, 9]
    const kept = applyAction(state, {
      type: 'lineup',
      kind: 'roster',
      setup,
      keepSlot: true
    })
    expect(kept.problems).deep.equals([])
    expect(kept.state.liveData.boxscore.teams.away.battingIndex).equals(2)
    expect(kept.state.liveData.linescore.offense.batter!.id).equals(4)
    expect(kept.state.liveData.plays.currentPlay!.matchup.batter.id).equals(4)
    // Without it the man due follows his slot, as stored games did.
    const followed = applyAction(state, {
      type: 'lineup',
      kind: 'roster',
      setup
    })
    expect(followed.problems).deep.equals([])
    expect(followed.state.liveData.boxscore.teams.away.battingIndex).equals(3)
    expect(followed.state.liveData.linescore.offense.batter!.id).equals(3)
  })

  it('follows the man due when a save that keeps the slot shortens the order', function () {
    // Four walks: the first man has scored, the fifth is due with a ball.
    const state = after(walk(walk(walk(walk(game())))), {
      type: 'pitch',
      call: 'B'
    })
    expect(state.liveData.boxscore.teams.away.battingIndex).equals(4)
    const roster = (order: number[]): ReturnType<typeof applyAction> => {
      const setup = setupOf(state)
      setup.sides.away.battingOrder = order
      return applyAction(state, {
        type: 'lineup',
        kind: 'roster',
        setup,
        keepSlot: true
      })
    }
    // A man above him is taken out: he still bats.
    const above = roster([2, 3, 4, 5, 6, 7, 8, 9])
    expect(above.problems).deep.equals([])
    expect(above.state.liveData.linescore.offense.batter!.id).equals(5)
    expect(above.state.liveData.boxscore.teams.away.battingIndex).equals(3)
    // He is taken out himself: the man after his slot bats.
    const himself = roster([1, 2, 3, 4, 6, 7, 8, 9])
    expect(himself.problems).deep.equals([])
    expect(himself.state.liveData.linescore.offense.batter!.id).equals(6)
  })

  it('bats the top of the order when the last batter is taken out while he is due', function () {
    let state = game()
    for (let i = 0; i < 8; i++) state = walk(state)
    expect(state.liveData.boxscore.teams.away.battingIndex).equals(8)
    state = after(state, { type: 'pitch', call: 'B' })
    const setup = setupOf(state)
    setup.sides.away.battingOrder = [1, 2, 3, 4, 5, 6, 7, 8]
    const applied = applyAction(state, {
      type: 'lineup',
      kind: 'roster',
      setup,
      keepSlot: true
    })
    expect(applied.problems).deep.equals([])
    expect(applied.state.liveData.boxscore.teams.away.battingIndex).equals(0)
    expect(applied.state.liveData.linescore.offense.batter!.id).equals(1)
  })

  it('refuses a kept slot that would bat a runner, and wraps a shorter order to the top', function () {
    const state = after(walk(walk(game())), { type: 'pitch', call: 'B' })
    const onBase = setupOf(state)
    onBase.sides.away.battingOrder = [1, 3, 2, 4, 5, 6, 7, 8, 9]
    expect(applyRoster(state, onBase, undefined, {}, false, true).error).equals(
      'Choose a next batter in the lineup who is not already on base.'
    )
    // The fielding side's slot past the end of a shorter order is its last.
    const home = state.liveData.boxscore.teams.home
    home.battingIndex = 8
    const shorter = setupOf(state)
    shorter.sides.home.battingOrder = [10, 11, 12, 13, 14, 15, 16, 17]
    const applied = applyRoster(state, shorter, undefined, {}, false, true)
    expect(applied.error).equals(undefined)
    expect(applied.state!.liveData.boxscore.teams.home.battingIndex).equals(0)
  })
})

describe('correcting the game state by hand', function () {
  it('sets the half, the score, the count, the batter, the pitcher and the bases', function () {
    const state = game()
    const draft = {
      ...overrideOf(state),
      inning: 4,
      top: false,
      awayScore: 3,
      homeScore: 1,
      balls: 2,
      strikes: 1,
      outs: 2,
      batter: 12,
      pitcher: 2,
      bases: [13, null, 14]
    }
    const next = applyOverride(state, draft).state!
    const line = next.liveData.linescore
    expect(line).includes({
      currentInning: 4,
      currentInningOrdinal: '4th',
      inningState: 'Bottom',
      balls: 2,
      strikes: 1,
      outs: 2
    })
    expect(line.offense.batter!.id).equals(12)
    expect(line.offense.first!.id).equals(13)
    expect(line.defense.P!.id).equals(2)
    expect(next.liveData.boxscore.teams.away.defense.P).equals(2)
    expect(next.liveData.boxscore.teams.away.defense.C).equals(null)
    expect(next.liveData.plays.currentPlay!.matchup.batter.id).equals(12)
  })

  it('keeps the play when only the count and the batter change', function () {
    const state = after(game(), { type: 'pitch', call: 'B' })
    const next = applyOverride(state, {
      ...overrideOf(state),
      strikes: 2,
      batter: 5
    }).state!
    const play = next.liveData.plays.currentPlay!
    expect(play.playEvents).length(1)
    expect(play.count).deep.equals({ balls: 1, strikes: 2, outs: 0 })
    expect(play.matchup.batter.id).equals(5)
  })

  it('says what a correction may not do', function () {
    const state = game()
    const base = overrideOf(state)
    expect(applyOverride(state, { ...base, balls: 4 }).error).includes(
      'balls 0–3'
    )
    expect(applyOverride(state, { ...base, batter: 12 }).error).equals(
      'Choose a batter from the batting team lineup.'
    )
    expect(
      applyOverride(state, { ...base, bases: [1, null, null] }).error
    ).includes('cannot include the batter')
    expect(applyOverride(state, { ...base, pitcher: 3 }).error).equals(
      'Choose a pitcher from the fielding team.'
    )
  })

  it('is a game-flow action', function () {
    const state = after(game(), {
      type: 'gameFlow',
      kind: 'override',
      awayScore: 5,
      bases: [2]
    })
    expect(state.liveData.linescore.teams.away.runs).equals(5)
    expect(state.liveData.linescore.offense.first!.id).equals(2)
    expect(
      applyAction(game(), {
        type: 'gameFlow',
        kind: 'override',
        pitcher: 3
      }).problems[0].message
    ).equals('Choose a pitcher from the fielding team.')
  })
})

describe('explicit merged-turn replacements', function () {
  it('keeps the legacy taker map unless occurrence replacement is explicit', function () {
    const before = [1, 2, 1, 3]
    const after = [1, 2, 9, 3]
    const legacy = placesTaken(before, after, { replaced: { 1: 9 } })
    const explicit = placesTaken(before, after, {
      replaced: { 1: 9 },
      replaceOccurrence: true
    })
    if ('error' in legacy) throw new Error(legacy.error)
    if ('error' in explicit) throw new Error(explicit.error)
    expect([...legacy.takers]).deep.equals([])
    expect([...explicit.takers]).deep.equals([[1, 9]])
    expect(legacy.order).deep.equals(after)
  })
})
