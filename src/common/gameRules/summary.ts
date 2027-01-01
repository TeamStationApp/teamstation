import type { HomeRunLimits } from './forGame'
import { type GameRules, isSoftball } from './types'

const SET_NAMES = {
  baseball: 'Baseball',
  usaSoftball: 'USA Softball',
  ipride: 'iPride'
} as const

/**
 * A game's rules in one line, as Tess and the dictation model are told them:
 * the set and its six settings, "iPride · Count starts 1-1 · One free foul
 * with two strikes · HR limit 1, extra HR ends the inning · 10 fielders ·
 * Missing batter is an out". A game passes both teams' home run limits:
 * where they differ it names each side's, "HR limit 2 home, 5 away" ("none"
 * for a side without one), since one number would read as the game's.
 */
export function rulesSummary(rules: GameRules, limits?: HomeRunLimits): string {
  if (!isSoftball(rules)) return 'Baseball rules'
  const { home, away } = limits ?? {
    home: rules.homeRunLimit,
    away: rules.homeRunLimit
  }
  const parts: string[] = [
    SET_NAMES[rules.set],
    `Count starts ${rules.startCount}`,
    rules.twoStrikeFoul === 'out'
      ? 'Two-strike foul is an out'
      : 'One free foul with two strikes'
  ]
  if (home != null || away != null) {
    const limit =
      home === away
        ? String(home)
        : `${home ?? 'none'} home, ${away ?? 'none'} away`
    const extra =
      rules.overLimit === 'endsInning' ? 'ends the inning' : 'is an out'
    parts.push(`HR limit ${limit}, extra HR ${extra}`)
  }
  parts.push(
    `${rules.fielders} fielders`,
    rules.missingBatter === 'out'
      ? 'Missing batter is an out'
      : 'Missing batter is skipped'
  )
  return parts.join(' · ')
}
