import type { GameRules } from './types'

const plural = (count: number, word: string): string =>
  `${count} ${word}${count === 1 ? '' : 's'}`

/**
 * The short list the screens and Tess show: the headline rules that differ
 * from Baseball, such as "Count starts 1-1 · 1 courtesy foul · No stealing
 * · HR limit 1, extra HR ends the inning · 10 fielders".
 */
export function rulesSummary(rules: GameRules): string {
  const parts: string[] = []
  if (rules.startBalls !== 0 || rules.startStrikes !== 0) {
    parts.push(`Count starts ${rules.startBalls}-${rules.startStrikes}`)
  }
  if (rules.ballsForWalk !== 4) {
    parts.push(`Walk on ${plural(rules.ballsForWalk, 'ball')}`)
  }
  if (rules.strikesForOut !== 3) {
    parts.push(`Out on ${plural(rules.strikesForOut, 'strike')}`)
  }
  const foul = rules.twoStrikeFoul
  if (foul === 'out') parts.push('Two-strike foul is an out')
  else if (foul !== 'stays') {
    parts.push(plural(foul.courtesyFouls, 'courtesy foul'))
  }
  if (!rules.stealing) parts.push('No stealing')
  if (rules.homeRunLimit != null) {
    const extra =
      rules.overLimit === 'inningEndingOut' ? 'ends the inning' : 'is an out'
    parts.push(`HR limit ${rules.homeRunLimit}, extra HR ${extra}`)
  }
  if (rules.fielders !== 9) parts.push(`${rules.fielders} fielders`)
  return parts.length === 0 ? 'Baseball rules' : parts.join(' · ')
}

/** The switches stat columns read. */
export type StatFlags = Pick<
  GameRules,
  | 'stealing'
  | 'hitBatter'
  | 'infraction'
  | 'bunting'
  | 'sacrificeSlap'
  | 'mba'
  | 'eraInnings'
  | 'decisions'
>

export const statFlags = (rules: GameRules): StatFlags => ({
  stealing: rules.stealing,
  hitBatter: rules.hitBatter,
  infraction: rules.infraction,
  bunting: rules.bunting,
  sacrificeSlap: rules.sacrificeSlap,
  mba: rules.mba,
  eraInnings: rules.eraInnings,
  decisions: rules.decisions
})
