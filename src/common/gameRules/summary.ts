import type { GameRules } from './types'

const plural = (count: number, word: string): string =>
  `${count} ${word}${count === 1 ? '' : 's'}`

/**
 * The short list the screens and Tess show: the headline rules that differ
 * from Baseball, such as "Count starts 1-1 · 1 courtesy foul · No stealing
 * · HR limit 1, extra HR ends the inning · 10 fielders". A game's summary
 * passes both teams' home-run limits: where they differ it names each
 * side's, "HR limit 2 home, 5 away" ("none" for a side without one), since
 * one number would read as the game's.
 */
export function rulesSummary(
  rules: GameRules,
  limits: { home: number | null; away: number | null } = {
    home: rules.homeRunLimit,
    away: rules.homeRunLimit
  }
): string {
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
  if (limits.home != null || limits.away != null) {
    const extra =
      rules.overLimit === 'inningEndingOut' ? 'ends the inning' : 'is an out'
    const limit =
      limits.home === limits.away
        ? String(limits.home)
        : `${limits.home ?? 'none'} home, ${limits.away ?? 'none'} away`
    parts.push(`HR limit ${limit}, extra HR ${extra}`)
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
