import {
  BASEBALL_GAME_RULES,
  type GameRulesForGame
} from '../gameRules/forGame'

export { BASEBALL_GAME_RULES, type GameRulesForGame }

/**
 * The rules a game is played under. A state built by hand, or kept as JSON
 * before games carried rules, has none and is played as baseball.
 */
export function rulesOf(state: {
  gameData: { rules?: GameRulesForGame }
}): GameRulesForGame {
  return state.gameData.rules ?? BASEBALL_GAME_RULES
}
