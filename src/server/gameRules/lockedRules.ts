import {
  BASEBALL_GAME_RULES,
  checkGameRulesForGame,
  type GameRulesForGame,
  type PendingChoice
} from '../../common/gameRules/forGame'
import { SET_SETTINGS } from '../../common/gameRules/sets'
import { isHomeRunAnswer } from '../../common/gameRules/stored'
import {
  cleanSetting,
  type GameRules,
  isPlainObject,
  isRuleSet,
  isSoftballSet,
  ownValue,
  SETTING_KEYS
} from '../../common/gameRules/types'

/**
 * A game's lock as it is read: locked rules are never resolved again, even
 * once this release no longer reads them strictly.
 */

/** A game row's lock columns, as a caller read them. */
export interface LockColumns {
  locked_rules: unknown
  locked_at: unknown
}

/**
 * Whether the game is locked. Every lock writes both columns and every
 * release clears both, so either one set is a lock.
 */
export const isLocked = (row: LockColumns): boolean =>
  row.locked_at != null || row.locked_rules != null

/** What still reads of a lock's rules: its set's own value for the rest, and Baseball with no set. */
function rulesLeft(raw: unknown): GameRules {
  const given = isPlainObject(raw) ? raw : {}
  const set = ownValue(given, 'set')
  if (!isRuleSet(set) || !isSoftballSet(set)) return { set: 'baseball' }
  const settings: Record<string, unknown> = { ...SET_SETTINGS[set] }
  for (const key of SETTING_KEYS) {
    const value = cleanSetting(key, ownValue(given, key))
    if (value !== undefined) settings[key] = value
  }
  const rules: unknown = { set, ...settings }
  return rules as GameRules
}

/**
 * A stored lock, read so that it never stops being one: the lock itself
 * when it checks strictly, else every part of it that still reads, with what
 * did not check. A value that is not an object is Baseball whole.
 */
export function readLock(raw: unknown): {
  rules: GameRulesForGame
  problem?: string
} {
  try {
    return { rules: checkGameRulesForGame(raw) }
  } catch (error) {
    const problem = error instanceof Error ? error.message : String(error)
    if (!isPlainObject(raw)) return { rules: BASEBALL_GAME_RULES, problem }
    const limits = isPlainObject(raw.homeRunLimit) ? raw.homeRunLimit : {}
    const limit = (side: 'home' | 'away'): number | null =>
      cleanSetting('homeRunLimit', ownValue(limits, side)) ?? null
    const asks: PendingChoice[] =
      Array.isArray(raw.pending) && raw.pending.includes('homeRuns')
        ? ['homeRuns']
        : []
    const answer = ownValue(raw, 'answer')
    return {
      rules: {
        rules: rulesLeft(raw.rules),
        homeRunLimit: { home: limit('home'), away: limit('away') },
        pending: asks,
        answer: isHomeRunAnswer(answer) ? answer : null
      },
      problem
    }
  }
}

/** The games whose lock did not check, told once each in this process. */
const reported = new Set<string>()

/**
 * The game's locked rules (`readLock`), or null while it is not locked. A
 * lock that did not check strictly is logged, once a game, so a release that
 * no longer reads its locks is seen rather than folding them otherwise.
 */
export function lockedRulesOf(
  gameId: string,
  row: LockColumns
): GameRulesForGame | null {
  if (!isLocked(row)) return null
  const { rules, problem } = readLock(row.locked_rules)
  if (problem != null && !reported.has(gameId)) {
    reported.add(gameId)
    console.error(
      `game rules: game ${gameId}'s locked rules do not check (${problem}); folding with what still reads`
    )
  }
  return rules
}
