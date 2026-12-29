import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  BASEBALL_GAME_RULES,
  type GameRulesForGame
} from '../../common/gameRules/forGame'
import type { CurrentPlay } from '../../common/gumboPlay'
import type { ScoringAction } from '../../common/scoring/actions'
import {
  type EventStore,
  type SaveChange,
  ScoringSession,
  type StoredGame
} from '../../common/scoring/session'
import { setupOf } from '../../common/scoring/state'
import { game, TEAMS } from '../../test/scoringGames'
import { softballGame } from '../../test/softballRules'
import { RELEASED_LOCK, rulesChanged, storesScoring } from './lock'

const C = softballGame({ homeRunLimit: 1 })

/** The at-bat a session leaves open after these actions. */
async function scored(actions: ScoringAction[]): Promise<CurrentPlay> {
  let current: CurrentPlay | null = null
  const store: EventStore = {
    async load(): Promise<StoredGame> {
      return { plays: [], currentPlay: current }
    },
    async save(_gameId: string, change: SaveChange): Promise<StoredGame> {
      if (change.currentPlay !== undefined) current = change.currentPlay
      return { plays: [], currentPlay: current }
    }
  }
  const session = await ScoringSession.open(store, 'g1', {
    gamePk: 'g1',
    teams: TEAMS,
    setup: setupOf(game()),
    rules: BASEBALL_GAME_RULES
  })
  for (const action of actions)
    expect(session.apply(action).problems, JSON.stringify(action)).deep.equals(
      []
    )
  await session.flush()
  return current!
}

/** The same value with every object's keys written in reverse order. */
const reversed = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(reversed)
    : value != null && typeof value === 'object'
      ? Object.fromEntries(
          Object.entries(value)
            .reverse()
            .map(([key, item]) => [key, reversed(item)])
        )
      : value

const roster: ScoringAction = {
  type: 'lineup',
  kind: 'roster',
  setup: setupOf(game()),
  confirmed: ['away', 'home']
}

describe('the rules lock', function () {
  describe('rulesChanged', function () {
    it('is false for equal rules, whatever the order of their keys', function () {
      expect(rulesChanged(C, softballGame({ homeRunLimit: 1 }))).equals(false)
      expect(rulesChanged(C, reversed(C) as GameRulesForGame)).equals(false)
    })

    it('is false for rules that differ only in what folds nothing', function () {
      // Two answers that come to the same limits.
      expect(rulesChanged(C, { ...C, answer: 'lower' })).equals(false)
      // What a session that opens on Baseball posts.
      expect(
        rulesChanged(
          { ...BASEBALL_GAME_RULES, homeRunLimit: { home: 2, away: null } },
          BASEBALL_GAME_RULES
        )
      ).equals(false)
    })

    it('is true for rules that fold otherwise', function () {
      for (const posted of [
        BASEBALL_GAME_RULES,
        softballGame({ homeRunLimit: 5 }),
        softballGame({ homeRunLimit: 1, twoStrikeFoul: 'out' }),
        { ...C, homeRunLimit: { home: 1, away: 2 } },
        { ...C, pending: ['homeRuns' as const] }
      ])
        expect(rulesChanged(C, posted)).equals(true)
    })
  })

  describe('storesScoring', function () {
    it('is false with no play and an at-bat before the first pitch', async function () {
      expect(storesScoring([], null)).equals(false)
      expect(storesScoring([], undefined)).equals(false)
      expect(storesScoring([], await scored([roster]))).equals(false)
    })

    it('is true with a play, a pitch, or an at-bat TeamStation did not score', async function () {
      expect(storesScoring([{}], null)).equals(true)
      const pitched = await scored([roster, { type: 'pitch', call: 'B' }])
      expect(storesScoring([], pitched)).equals(true)
      const lineups = await scored([roster])
      expect(storesScoring([], { ...lineups, playEvents: [{}] })).equals(true)
      const { teamStation: _record, ...outside } = lineups as CurrentPlay & {
        teamStation?: unknown
      }
      expect(storesScoring([], outside)).equals(true)
    })
  })

  it('releases exactly the four lock columns', function () {
    expect(RELEASED_LOCK).deep.equals({
      locked_rules: null,
      locked_at: null,
      home_division_id: null,
      away_division_id: null
    })
  })
})
