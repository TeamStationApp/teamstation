import { cacheStyles, type Theme } from '../theme/ThemeContext'

/**
 * The card that warns of a schedule: the Auto-Scheduler's early warnings, a
 * division group that can't pair up, and what a preview couldn't meet. Solid
 * yellow with dark text in every theme, like a game's field warnings.
 */
export const warningCardStyles = cacheStyles((theme: Theme) => ({
  card: {
    backgroundColor: '#FFD54F',
    borderRadius: theme.rem(0.75),
    padding: theme.rem(0.75),
    gap: theme.rem(0.5)
  },
  text: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.9375),
    color: '#211B00'
  },
  detail: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875),
    color: '#211B00'
  }
}))
