import { expect } from 'chai'
import { describe, it } from 'mocha'

import { game, TEAMS } from '../../test/scoringGames'
import type { CurrentPlay, GumboPlay } from '../gumboPlay'
import type { ScoringAction } from './actions'
import { BASEBALL_GAME_RULES } from './gameRules'
import { FINAL_INDEX } from './gumbo'
import {
  asSwapEffect,
  playsLost,
  playsLostText,
  resetsPlays,
  resetWarning,
  SWAP_SCORED_ELSEWHERE,
  swapEffect
} from './playsLost'
import {
  type EventStore,
  type SaveChange,
  ScoringSession,
  type StoredGame
} from './session'
import { setupOf } from './state'

/** A server in memory, holding what the session saves. */
class Store implements EventStore {
  plays: GumboPlay[] = []
  current: CurrentPlay | null = null

  async load(): Promise<StoredGame> {
    return { plays: this.plays, currentPlay: this.current }
  }

  async save(_gameId: string, change: SaveChange): Promise<StoredGame> {
    const kept = new Map(
      this.plays.map(play => [play.about.atBatIndex, play] as const)
    )
    for (const index of change.remove ?? []) kept.delete(index)
    for (const play of change.plays) kept.set(play.about.atBatIndex, play)
    this.plays = [...kept.values()]
    if (change.currentPlay !== undefined) this.current = change.currentPlay
    return await this.load()
  }
}

const context = {
  gamePk: 'g1',
  teams: TEAMS,
  setup: setupOf(game()),
  rules: BASEBALL_GAME_RULES
}
const roster: ScoringAction = {
  type: 'lineup',
  kind: 'roster',
  setup: setupOf(game()),
  confirmed: ['away', 'home']
}
const strike: ScoringAction = { type: 'pitch', call: 'C' }
/** Three called strikes: one strikeout. */
const strikeout = [strike, strike, strike]
/** Three strikeouts: a half-inning. */
const half = [...strikeout, ...strikeout, ...strikeout]

async function scored(actions: ScoringAction[]): Promise<Store> {
  const store = new Store()
  const session = await ScoringSession.open(store, 'g1', context)
  for (const action of [roster, ...actions])
    expect(session.apply(action).problems, JSON.stringify(action)).deep.equals(
      []
    )
  await session.flush()
  return store
}

describe('the plays a reset loses', function () {
  it('counts nothing before the first pitch', async function () {
    const store = await scored([])
    expect(playsLost(await store.load())).deep.equals({ atBats: 0, innings: 0 })
  })

  it('counts an at-bat in progress once it holds a pitch', async function () {
    const store = await scored([{ type: 'pitch', call: 'B' }])
    expect(store.plays).deep.equals([])
    expect(playsLost(await store.load())).deep.equals({ atBats: 1, innings: 1 })
  })

  it('counts completed plate appearances, and the at-bat after them only once it begins', async function () {
    // The strikeout is still the at-bat in progress until the next begins.
    const store = await scored(strikeout)
    expect(store.plays).deep.equals([])
    expect(playsLost(await store.load())).deep.equals({ atBats: 1, innings: 1 })
    const pitched = await scored([...strikeout, strike])
    expect(pitched.plays).has.length(1)
    expect(playsLost(await pitched.load())).deep.equals({
      atBats: 2,
      innings: 1
    })
  })

  it('counts two half-innings as one inning, and into the 2nd as two', async function () {
    const first = await scored([...half, ...half])
    expect(first.plays).has.length(5)
    expect(playsLost(await first.load())).deep.equals({ atBats: 6, innings: 1 })
    const second = await scored([...half, ...half, strike])
    expect(playsLost(await second.load())).deep.equals({
      atBats: 7,
      innings: 2
    })
  })

  it('counts no at-bat for a record of lineup changes or game flow only', function () {
    const lineupOnly = {
      about: { atBatIndex: 3, inning: 2 },
      teamStation: {
        version: 2,
        setupBefore: setupOf(game()),
        actions: [roster]
      }
    }
    const flowOnly = {
      about: { atBatIndex: 3, inning: 2 },
      teamStation: {
        version: 2,
        setupBefore: setupOf(game()),
        actions: [{ type: 'gameFlow', kind: 'closePlay' }]
      }
    }
    expect(playsLost({ plays: [], currentPlay: lineupOnly })).deep.equals({
      atBats: 0,
      innings: 0
    })
    expect(playsLost({ plays: [], currentPlay: flowOnly })).deep.equals({
      atBats: 0,
      innings: 0
    })
  })

  it("leaves out the game's final entry, and counts an at-bat scored elsewhere by its events", function () {
    const plays = [
      { about: { atBatIndex: 0, inning: 1 } },
      { about: { atBatIndex: FINAL_INDEX, inning: 1 } }
    ]
    expect(
      playsLost({
        plays,
        currentPlay: { about: { atBatIndex: 1, inning: 1 }, playEvents: [{}] }
      })
    ).deep.equals({ atBats: 2, innings: 1 })
    expect(
      playsLost({
        plays,
        currentPlay: { about: { atBatIndex: 1, inning: 1 }, playEvents: [] }
      })
    ).deep.equals({ atBats: 1, innings: 1 })
    expect(playsLost({ plays: [{}], currentPlay: 'none' })).deep.equals({
      atBats: 1,
      innings: 0
    })
  })

  it('counts an at-bat an undo reopened once, though its row is kept', async function () {
    // A strikeout, the next batter's first pitch, then that pitch undone:
    // the strikeout is the at-bat in progress again, its row still stored.
    const store = new Store()
    const session = await ScoringSession.open(store, 'g1', context)
    for (const action of [roster, ...strikeout, strike])
      expect(session.apply(action).problems).deep.equals([])
    await session.flush()
    session.undo()
    session.undo()
    await session.flush()
    const stored = await store.load()
    expect(stored.plays.map(play => play.about.atBatIndex)).deep.equals([0])
    expect(stored.currentPlay?.about.atBatIndex).equals(0)
    expect(playsLost(stored)).deep.equals({ atBats: 1, innings: 1 })
  })

  it('says a swap resets a game with anything but its lineups, at-bats lost or not', async function () {
    expect(resetsPlays(await (await scored([])).load())).equals(false)
    expect(
      resetsPlays(await (await scored([{ type: 'pitch', call: 'B' }])).load())
    ).equals(true)
    const override = await scored([
      { type: 'gameFlow', kind: 'override', balls: 1 }
    ])
    const stored = await override.load()
    expect(playsLost(stored)).deep.equals({ atBats: 0, innings: 0 })
    expect(resetsPlays(stored)).equals(true)
    // A game ended with no at-bat stores only its final entry.
    const final = {
      plays: [{ about: { atBatIndex: FINAL_INDEX, inning: 1 } }],
      currentPlay: null
    }
    expect(playsLost(final)).deep.equals({ atBats: 0, innings: 0 })
    expect(resetsPlays(final)).equals(true)
    expect(
      resetsPlays({ plays: [], currentPlay: { playEvents: [{}] } })
    ).equals(true)
    expect(resetsPlays({ plays: [], currentPlay: { playEvents: [] } })).equals(
      false
    )
    expect(resetsPlays({ plays: [], currentPlay: 'none' })).equals(false)
    // A record of lineups whose document holds pitches has begun.
    const lineupsOnly = (await (await scored([])).load()).currentPlay!
    expect(resetsPlays({ plays: [], currentPlay: lineupsOnly })).equals(false)
    expect(
      resetsPlays({
        plays: [],
        currentPlay: { ...lineupsOnly, playEvents: [{}] }
      })
    ).equals(true)
    expect(resetWarning({ atBats: 0, innings: 0 })).equals(
      'Resets all game plays.'
    )
    expect(resetWarning({ atBats: 2, innings: 1 })).equals(
      'Resets all game plays: 2 at-bats in 1 inning will be lost.'
    )
  })

  it('says a swap only swaps before the first pitch, resets after it, and refuses a game scored elsewhere', async function () {
    const on = (status: string): { status: string; withdrawn: boolean } => ({
      status,
      withdrawn: false
    })
    const lineups = await (await scored([])).load()
    expect(swapEffect(lineups, on('scheduled'))).equals('swap')
    expect(
      swapEffect({ plays: [], currentPlay: null }, on('scheduled'))
    ).equals('swap')
    const pitched = await (await scored([strike])).load()
    expect(swapEffect(pitched, on('scheduled'))).equals('reset')
    expect(swapEffect(pitched, on('inProgress'))).equals('reset')
    const ended = await (await scored(strikeout)).load()
    expect(swapEffect(ended, on('final'))).equals('reset')
    // Marked under way or final with only lineups: scored somewhere else.
    expect(swapEffect(lineups, on('final'))).equals('scoredElsewhere')
    expect(
      swapEffect({ plays: [], currentPlay: null }, on('inProgress'))
    ).equals('scoredElsewhere')
    // A play or an at-bat with no TeamStation record.
    expect(
      swapEffect(
        { plays: [{ about: { atBatIndex: 0, inning: 1 } }], currentPlay: null },
        on('scheduled')
      )
    ).equals('scoredElsewhere')
    expect(
      swapEffect(
        {
          plays: ended.plays,
          currentPlay: { about: { atBatIndex: 1, inning: 1 }, playEvents: [{}] }
        },
        on('inProgress')
      )
    ).equals('scoredElsewhere')
    // Withdrawn, a game is not swapped whatever it holds.
    expect(
      swapEffect(lineups, { status: 'cancelled', withdrawn: true })
    ).equals('withdrawn')
    expect(swapEffect(ended, { status: 'final', withdrawn: true })).equals(
      'withdrawn'
    )
  })

  it('refuses a forfeit with no plays without saying it was scored outside TeamStation', function () {
    expect(
      swapEffect(
        { plays: [], currentPlay: null },
        { status: 'final', withdrawn: false }
      )
    ).equals('scoredElsewhere')
    expect(SWAP_SCORED_ELSEWHERE).equals(
      "This game's result was not scored play by play in TeamStation, so home and away cannot be swapped here."
    )
    expect(SWAP_SCORED_ELSEWHERE).does.not.contain('scored outside')
  })

  it('reads a swap effect a server sent, and none it does not know', function () {
    for (const effect of ['swap', 'reset', 'scoredElsewhere', 'withdrawn'])
      expect(asSwapEffect(effect)).equals(effect)
    expect(asSwapEffect('sideways')).equals(undefined)
    expect(asSwapEffect(undefined)).equals(undefined)
    expect(asSwapEffect(null)).equals(undefined)
  })

  it('says it in the singular for one', function () {
    expect(playsLostText({ atBats: 1, innings: 1 })).equals(
      '1 at-bat in 1 inning'
    )
    expect(playsLostText({ atBats: 5, innings: 2 })).equals(
      '5 at-bats in 2 innings'
    )
  })
})
