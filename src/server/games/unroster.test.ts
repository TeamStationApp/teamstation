import { expect } from 'chai'
import { describe, it } from 'mocha'

import { HttpError } from '../../common/errors'
import { BASEBALL_GAME_RULES } from '../../common/gameRules/forGame'
import type { CurrentPlay, GumboPlay } from '../../common/gumboPlay'
import type { ScoringAction } from '../../common/scoring/actions'
import {
  appearedIn,
  reconcileRoster,
  type ScoringRosterEntry
} from '../../common/scoring/rosterAvailability'
import {
  type EventStore,
  type SaveChange,
  ScoringSession,
  type StoredGame
} from '../../common/scoring/session'
import { setupOf } from '../../common/scoring/state'
import { withNames } from '../../common/scoring/storedNames'
import { game, TEAMS } from '../../test/scoringGames'
import { reconcileGameRoster } from './unroster'

/** The game's plays, kept in memory as the server keeps them. */
class MemoryStore implements EventStore {
  plays = new Map<number, GumboPlay>()
  current: CurrentPlay | null = null
  posts: SaveChange[] = []
  private readonly names = new Map<number, string>()

  async load(): Promise<StoredGame> {
    return {
      plays: [...this.plays.values()],
      currentPlay: this.current
    }
  }

  async save(_gameId: string, change: SaveChange): Promise<StoredGame> {
    this.posts.push(JSON.parse(JSON.stringify(change)) as SaveChange)
    // Stored without names, and named back from the accounts when read.
    for (const [id, name] of Object.entries(change.names ?? {}))
      this.names.set(Number(id), name)
    for (const index of change.remove) this.plays.delete(index)
    for (const play of change.plays)
      this.plays.set(play.about.atBatIndex, withNames(play, this.names))
    if (change.currentPlay !== undefined)
      this.current = withNames(change.currentPlay, this.names)
    return await this.load()
  }
}

const context = {
  gamePk: 'g1',
  teams: TEAMS,
  setup: setupOf(game()),
  rules: BASEBALL_GAME_RULES
}
const ball: ScoringAction = { type: 'pitch', call: 'B' }
const close: ScoringAction = { type: 'gameFlow', kind: 'closePlay' }
const walk = [ball, ball, ball, ball]
const hitByPitch: ScoringAction = { type: 'result', eventType: 'hit_by_pitch' }

/** Both teams' rosters as the fixture's players: 1-9 away, 10-18 home. */
const roster = (start: number): ScoringRosterEntry[] =>
  Array.from({ length: 9 }, (_, i) => ({
    gumboId: start + i,
    isPlayer: true,
    shortName: `Player ${i + 1}`,
    jersey: String(i + 1),
    positions: [],
    bats: 'right',
    throws: null
  }))
const availability = {
  roster: { away: roster(1), home: roster(10) },
  guestPlayers: { away: [], home: [] }
}
/** The visitors' ninth batter, who has not batted, is left out. */
const leftOut = { away: [9], home: [] }

/** A scorer's device scores `actions` and saves them. */
async function scored(...actions: ScoringAction[]): Promise<MemoryStore> {
  const store = new MemoryStore()
  const session = await opened(store)
  for (const action of actions)
    expect(session.apply(action).problems, JSON.stringify(action)).deep.equals(
      []
    )
  await session.flush()
  return store
}

async function opened(store: MemoryStore): Promise<ScoringSession> {
  return await ScoringSession.open(store, 'g1', context, {
    setTimer: () => null,
    clearTimer: () => undefined
  })
}

async function refusal(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run()
  } catch (error) {
    return error
  }
  return undefined
}

describe('reconcileGameRoster', function () {
  for (const [award, actions] of [
    ['walk', walk],
    ['hit by pitch', [hitByPitch]]
  ] as const)
    it(`refuses a ${award} still waiting for its close, and saves nothing`, async () => {
      const store = await scored(...actions)
      expect((await opened(store)).playUnderWay).equals(true)
      const posts = store.posts.length
      const stored = JSON.stringify(await store.load())
      const error = await refusal(async () => {
        await reconcileGameRoster(store, 'g1', context, availability, leftOut)
      })
      expect(error).instanceOf(HttpError)
      expect(error).property('code', 'conflict')
      expect(error).property('message', 'Finish the current play first')
      expect(store.posts.length).equals(posts)
      expect(JSON.stringify(await store.load())).equals(stored)
      // The award still waits for its scorer's close, with nobody left out.
      const after = await opened(store)
      expect(after.playUnderWay).equals(true)
      expect(after.actions).deep.equals(actions)
      expect(after.state.liveData.boxscore.teams.away.battingOrder).to.include(
        9
      )
    })

  it('refuses a ball in play waiting for its result, and saves nothing', async () => {
    const actions: ScoringAction[] = [{ type: 'ballInPlay', contact: 'swing' }]
    const store = await scored(...actions)
    const posts = store.posts.length
    const error = await refusal(async () => {
      await reconcileGameRoster(store, 'g1', context, availability, leftOut)
    })
    expect(error).property('message', 'Finish the current play first')
    expect(store.posts.length).equals(posts)
    expect((await opened(store)).actions).deep.equals(actions)
  })

  it('saves the rosters once the scorer closed the award, closing nothing', async () => {
    const actions = [...walk, close]
    const store = await scored(...actions)
    const posts = store.posts.length
    await reconcileGameRoster(store, 'g1', context, availability, leftOut)
    expect(store.posts.length).equals(posts + 1)
    const after = await opened(store)
    expect(after.playUnderWay).equals(false)
    expect(after.actions.slice(0, -1)).deep.equals(actions)
    expect(after.actions.at(-1)).deep.include({
      type: 'lineup',
      kind: 'roster'
    })
    expect(
      after.state.liveData.boxscore.teams.away.battingOrder
    ).not.to.include(9)
  })

  it('leaves the pitch before it the scorer’s next Undo, and the player out', async () => {
    const store = await scored(ball)
    await reconcileGameRoster(store, 'g1', context, availability, leftOut)
    // The scorer's device reconciles with the same rosters as it opens.
    const session = await ScoringSession.open(store, 'g1', context, {
      setTimer: () => null,
      clearTimer: () => undefined,
      reconcileSetup: (setup, state) =>
        reconcileRoster(
          setup,
          TEAMS,
          availability.roster,
          availability.guestPlayers,
          leftOut,
          appearedIn(state)
        )
    })
    expect(session.actions).has.length(2)
    const order = (): number[] =>
      session.state.liveData.boxscore.teams.away.battingOrder
    expect(session.state.liveData.linescore.balls).equals(1)
    expect(order()).not.to.include(9)
    expect(session.undo().problems).deep.equals([])
    expect(session.state.liveData.linescore.balls).equals(0)
    expect(order()).not.to.include(9)
    expect(session.undo().problems.map(problem => problem.message)).deep.equals(
      ['Nothing to undo']
    )
    expect(order()).not.to.include(9)
  })
})
