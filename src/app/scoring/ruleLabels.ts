import { type GameRules, isSoftball } from '../../common/gameRules/types'
import { rulesOf } from '../../common/scoring/gameRules'
import { countAfterPitch, type MoreAction } from '../../common/scoring/rules'
import type { GameState } from '../../common/scoring/state'
import { lstrings } from '../locales/strings'

/**
 * The words the scoring screen shows for a game's rules: the pitch buttons'
 * faces and the More menu's names where a rule renames a row.
 */

/** The four pitch buttons, by the kind `PITCH_CONTROLS` names them. */
export type PitchButtonKind = 'ball' | 'called' | 'swing' | 'foul'

export interface PitchLabel {
  /** What the button is called: its accessibility label. */
  label: string
  /** The face drawn in place of the kind's own words, when a rule changes them. */
  face?: string
}

const BASEBALL_PITCH_LABELS: Readonly<Record<PitchButtonKind, PitchLabel>> = {
  ball: { label: 'Ball' },
  called: { label: 'Called Strike' },
  swing: { label: 'Swing and Miss' },
  foul: { label: 'Foul Ball' }
}

/**
 * What each pitch button is called now. With two strikes a foul that strikes
 * the batter out reads "Foul — Out", and one that spends the free foul
 * reads "Free Foul"; otherwise every button keeps its Baseball name.
 */
export function pitchLabels(
  state: GameState
): Readonly<Record<PitchButtonKind, PitchLabel>> {
  const rules = rulesOf(state).rules
  const { strikes, courtesyFoulsUsed } = state.liveData.linescore
  const foul = countAfterPitch({ strikes, courtesyFoulsUsed }, 'F', rules)
  if (foul.detail === 'foulOut')
    return {
      ...BASEBALL_PITCH_LABELS,
      foul: {
        label: lstrings.scoring_pitch_foul_out,
        face: lstrings.scoring_control_foul_out
      }
    }
  if (foul.courtesyFoulUsed === true)
    return {
      ...BASEBALL_PITCH_LABELS,
      foul: {
        label: lstrings.scoring_pitch_courtesy_foul,
        face: lstrings.scoring_control_courtesy_foul
      }
    }
  return BASEBALL_PITCH_LABELS
}

/** The own-ball row, which the engine's `MoreAction` does not name. */
export const OWN_BALL = 'Batter Hit by Own Ball'

/**
 * A More menu row's name under the game's rules: softball's hit batter, who
 * takes a ball or a strike rather than first base, reads "Pitch Hit Batter".
 */
export function moreLabel(
  action: MoreAction | typeof OWN_BALL,
  rules: GameRules
): string {
  if (action === 'Hit by Pitch' && isSoftball(rules))
    return lstrings.scoring_more_pitch_hit_batter
  return action
}
