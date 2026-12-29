import { type GameRules, isSoftball } from './types'

/**
 * What the engine reads of a game's rules beyond asking `isSoftball`: each
 * figure as Baseball has it, or as the softball setting says.
 */

/** Four balls walk a batter and three strikes put him out, in every game. */
export const BALLS_FOR_WALK = 4
export const STRIKES_FOR_OUT = 3

/** The count each plate appearance starts from. */
export const startCountOf = (
  rules: GameRules
): { balls: number; strikes: number } =>
  isSoftball(rules) && rules.startCount === '1-1'
    ? { balls: 1, strikes: 1 }
    : { balls: 0, strikes: 0 }

/** The fielders a team plays, who are also a full batting order. */
export const fieldersOf = (rules: GameRules): 9 | 10 =>
  isSoftball(rules) ? rules.fielders : 9

/** Whether a batter has one free foul with two strikes. */
export const freeFoulOf = (rules: GameRules): boolean =>
  isSoftball(rules) && rules.twoStrikeFoul === 'oneFree'

/** Whether an empty spot in the batting order is kept, and is an out. */
export const emptySpotIsOut = (rules: GameRules): boolean =>
  isSoftball(rules) && rules.missingBatter === 'out'

/** Softball's games run seven innings, which its ERA divides by. */
export const SOFTBALL_ERA_INNINGS = 7

/** What a forfeit scores, for the team that didn't. */
export const forfeitScoreOf = (
  rules: GameRules
): { winner: number; loser: number } => ({
  winner: isSoftball(rules) ? 7 : 9,
  loser: 0
})
