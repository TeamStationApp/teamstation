import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  BASEBALL_GAME_RULES,
  type GameRulesForGame,
  rulesForGame
} from '../../common/gameRules/forGame'
import type { PresetId } from '../../common/gameRules/presets'
import { resolveGameRules } from '../../common/gameRules/resolve'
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
import { RELEASED_LOCK, rulesChanged, storesScoring } from './lock'

const gameOf = (presetId: PresetId): GameRulesForGame => {
  const chain = resolveGameRules([
    { level: 'division', stored: { preset: presetId } }
  ])
  return rulesForGame({ homeRules: chain, awayRules: chain })
}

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
      const locked = gameOf('ipride.C')
      expect(rulesChanged(locked, gameOf('ipride.C'))).equals(false)
      expect(rulesChanged(locked, reversed(locked) as GameRulesForGame)).equals(
        false
      )
    })

    it('is false for rules that differ only in what folds nothing', function () {
      const snapshot: GameRulesForGame = {
        ...BASEBALL_GAME_RULES,
        divisions: {
          home: { id: 'div_a', class: 'A' },
          away: { id: 'div_b', class: 'B' }
        }
      }
      // What a session that opens on Baseball posts to a game locked with its snapshot.
      expect(rulesChanged(snapshot, BASEBALL_GAME_RULES)).equals(false)
      for (const posted of [
        {
          ...BASEBALL_GAME_RULES,
          presetId: 'usaSoftball.slowpitch.mens.A' as const
        },
        { ...BASEBALL_GAME_RULES, exhibition: true },
        { ...BASEBALL_GAME_RULES, choices: { homeRuns: 'lower' as const } }
      ])
        expect(rulesChanged(BASEBALL_GAME_RULES, posted)).equals(false)
    })

    it('is false for rules that differ only in what folds no play: the forfeit score, decisions', function () {
      const posted = {
        ...BASEBALL_GAME_RULES,
        rules: {
          ...BASEBALL_GAME_RULES.rules,
          forfeitScore: { winner: 7, loser: 0 },
          decisions: 'ncaa' as const
        }
      }
      expect(rulesChanged(BASEBALL_GAME_RULES, posted)).equals(false)
    })

    it('is true for rules that fold otherwise', function () {
      const locked = BASEBALL_GAME_RULES
      for (const posted of [
        { ...locked, rules: { ...locked.rules, stealing: false } },
        { ...locked, homeRunLimit: { home: 2, away: null } },
        { ...locked, homeRunLimit: { home: null, away: 2 } },
        {
          ...locked,
          runsPerHalfInning: {
            runs: 5,
            innings: 'all' as const,
            exemptLastAndExtra: false
          }
        },
        { ...locked, pending: ['homeRuns' as const] }
      ])
        expect(rulesChanged(locked, posted)).equals(true)
      // Home-run limits 1 and 5.
      expect(rulesChanged(gameOf('ipride.C'), gameOf('ipride.A'))).equals(true)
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

  it('releases exactly the six lock columns', function () {
    expect(RELEASED_LOCK).deep.equals({
      locked_rules: null,
      locked_at: null,
      home_division_id: null,
      away_division_id: null,
      home_division_class: null,
      away_division_class: null
    })
  })
})
