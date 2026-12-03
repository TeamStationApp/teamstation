import {
  BASEBALL_GAME_RULES,
  checkGameRulesForGame,
  type GameDivision,
  type GameRulesForGame,
  type PendingChoice
} from '../../common/gameRules/forGame'
import { isPresetId } from '../../common/gameRules/presets'
import { asGameChoices } from '../../common/gameRules/stored'
import {
  cleanRule,
  GAME_RULE_KEYS,
  type GameRules,
  isPlainObject,
  ownValue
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

/** A part of a lock that still reads, else Baseball's; a null reads. */
function orBaseball<T>(value: T | undefined, baseball: T): T {
  if (value === undefined) return baseball
  return value
}

const divisionOf = (raw: unknown): GameDivision | null =>
  isPlainObject(raw) &&
  typeof raw.id === 'string' &&
  raw.id !== '' &&
  typeof raw.class === 'string'
    ? { id: raw.id, class: raw.class }
    : null

/**
 * A stored lock, read so that it never stops being one: the lock itself
 * when it checks strictly, else every part of it that still reads and
 * Baseball's for the rest, with what did not check. A switch added after
 * the lock was written did not exist when its plays were folded, which
 * folded them as Baseball does there; a value that does not read at all
 * (not an object) is Baseball whole.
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
    const baseball = BASEBALL_GAME_RULES
    const given = isPlainObject(raw.rules) ? raw.rules : {}
    const rules: Partial<Record<keyof GameRules, unknown>> = {}
    for (const key of GAME_RULE_KEYS)
      rules[key] = orBaseball(
        cleanRule(key, ownValue(given, key)),
        baseball.rules[key]
      )
    const limits = isPlainObject(raw.homeRunLimit) ? raw.homeRunLimit : {}
    const divisions = isPlainObject(raw.divisions) ? raw.divisions : {}
    const pending = Array.isArray(raw.pending)
      ? [
          ...new Set(
            raw.pending.filter(
              (item): item is PendingChoice =>
                item === 'homeRuns' || item === 'runLimit'
            )
          )
        ]
      : baseball.pending
    const presetId = ownValue(raw, 'presetId')
    const exhibition = ownValue(raw, 'exhibition')
    return {
      rules: checkGameRulesForGame({
        presetId: isPresetId(presetId) ? presetId : baseball.presetId,
        rules,
        homeRunLimit: {
          home: orBaseball(
            cleanRule('homeRunLimit', ownValue(limits, 'home')),
            baseball.homeRunLimit.home
          ),
          away: orBaseball(
            cleanRule('homeRunLimit', ownValue(limits, 'away')),
            baseball.homeRunLimit.away
          )
        },
        runsPerHalfInning: orBaseball(
          cleanRule('runsPerHalfInning', ownValue(raw, 'runsPerHalfInning')),
          baseball.runsPerHalfInning
        ),
        exhibition:
          typeof exhibition === 'boolean' ? exhibition : baseball.exhibition,
        pending,
        choices: asGameChoices(ownValue(raw, 'choices')),
        divisions: {
          home: divisionOf(ownValue(divisions, 'home')),
          away: divisionOf(ownValue(divisions, 'away'))
        }
      }),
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
      `game rules: game ${gameId}'s locked rules do not check (${problem}); folding with what still reads, and Baseball's for the rest`
    )
  }
  return rules
}
