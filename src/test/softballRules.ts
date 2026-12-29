import {
  type GameRulesForGame,
  rulesForGame
} from '../common/gameRules/forGame'
import { SET_SETTINGS } from '../common/gameRules/sets'
import type { SoftballRules, SoftballSettings } from '../common/gameRules/types'

/** iPride's rules, with `settings` over the set's own. */
export const ipride = (
  settings: Partial<SoftballSettings> = {}
): SoftballRules => ({
  set: 'ipride',
  ...SET_SETTINGS.ipride,
  ...settings
})

/** USA Softball's rules, with `settings` over the set's own. */
export const usaSoftball = (
  settings: Partial<SoftballSettings> = {}
): SoftballRules => ({
  set: 'usaSoftball',
  ...SET_SETTINGS.usaSoftball,
  ...settings
})

/** An iPride game with the same `settings` for both teams. */
export const softballGame = (
  settings: Partial<SoftballSettings> = {}
): GameRulesForGame => gameOf(ipride(settings))

/** A game whose two teams play under the same rules. */
export const gameOf = (rules: SoftballRules): GameRulesForGame =>
  rulesForGame({ homeRules: rules, awayRules: rules })
