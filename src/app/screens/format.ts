/**
 * Turning stored values into the words on the screen.
 *
 * Gathered in one file because a date written two ways on two screens looks
 * like two different dates, and because these are the parts worth testing
 * without a browser.
 */

import { eventName } from '../../common/eventInfo'
import {
  officialOutcome,
  type OfficialResult
} from '../../common/officialResult'
import type { EventTabState } from './eventTabPolicy'

export interface ScoredGame extends EventTabState {
  startAt: string | null
  status: string
  homeScore: number | null
  awayScore: number | null
  /** A forfeit or double forfeit; it counts only while the game is final. */
  officialResult?: OfficialResult | null
}

/** The official result a game counts, or null when it has none or is not final. */
function countedResult(game: ScoredGame): OfficialResult | null {
  return game.status === 'final' ? (game.officialResult ?? null) : null
}

/**
 * `Forfeit: 7–0`, the winner's official runs first whichever side won, or
 * `Double forfeit`.
 */
export function officialLine(result: OfficialResult): string {
  if (result.kind === 'doubleForfeit') return 'Double forfeit'
  const high = Math.max(result.homeScore, result.awayScore)
  const low = Math.min(result.homeScore, result.awayScore)
  return `Forfeit: ${high}\u2013${low}`
}

/** `Wed, May 20` — a date a parent recognises, in their own time zone. */
export function shortDate(iso: string | null): string {
  if (iso == null) return 'Date to be confirmed'
  const when = new Date(iso)
  if (Number.isNaN(when.getTime())) return 'Date to be confirmed'
  return when.toLocaleDateString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric'
  })
}

/**
 * `May 20`, without the weekday.
 *
 * On a phone the row has about 140px for its third line, and `Sun, Sep 13 ·
 * 12:30 PM · 3 videos` needs 212. The weekday is the part a reader can most
 * afford to lose: the date is right there beside it.
 */
export function shortDateNoWeekday(iso: string | null): string {
  if (iso == null) return 'Date to be confirmed'
  const when = new Date(iso)
  if (Number.isNaN(when.getTime())) return 'Date to be confirmed'
  return when.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric'
  })
}

/**
 * `May 20, 2026` — a date on a record rather than on a fixture.
 *
 * With the year, and an em dash for nothing: "when was this account made" and
 * "when did they last sign in" are answered across years, and a missing
 * answer means never rather than "to be confirmed".
 */
export function calendarDate(iso: string | null): string {
  if (iso == null) return '\u2014'
  const when = new Date(iso)
  if (Number.isNaN(when.getTime())) return '\u2014'
  return when.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric'
  })
}

/** `10:00 AM`, or nothing when the game has no time. */
export function shortTime(iso: string | null): string {
  if (iso == null) return ''
  const when = new Date(iso)
  if (Number.isNaN(when.getTime())) return ''
  return when.toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit'
  })
}

/**
 * The date column and time on a schedule row. Always en-US, so a phone set to
 * another language still reads `Oct` and `4:45 PM`.
 */
export function scheduleDate(iso: string | null): {
  month: string
  day: string
  weekday: string
  time: string
  when: string
} {
  if (iso == null)
    return { month: '\u2014', day: '', weekday: '', time: '', when: '' }
  const when = new Date(iso)
  if (Number.isNaN(when.getTime()))
    return { month: '\u2014', day: '', weekday: '', time: '', when: '' }
  const weekday = when.toLocaleDateString('en-US', { weekday: 'short' })
  const time = when.toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit'
  })
  return {
    month: when.toLocaleDateString('en-US', { month: 'short' }),
    day: when.toLocaleDateString('en-US', { day: '2-digit' }),
    weekday,
    time,
    when: `${weekday} \u00b7 ${time}`
  }
}

/**
 * What to write across the middle of a scoreboard.
 *
 * A game with no score is not 0–0, it is a game that has not happened, so it
 * says when it is instead. A game under way already has a score, and that
 * score is not a final one: the numbers sit on either side, and the middle
 * says the game is still live.
 */
export function gameStatusLine(game: ScoredGame): string {
  const official = countedResult(game)
  if (official != null) return officialLine(official)
  if (game.isGameLive === true) return 'LIVE'
  if (game.status === 'inProgress') return 'IN PROGRESS'
  if (game.awayScore == null || game.homeScore == null) {
    const time = shortTime(game.startAt)
    return time === '' ? game.status.toUpperCase() : time.toUpperCase()
  }
  return 'FINAL'
}

/**
 * The game page's header: `Final 4–9 · Forfeit: 7–0` when a forfeited game
 * was also played (its played runs, away–home), else the official line alone.
 * A game with no official result reads as `gameStatusLine` says.
 */
export function headerStatusLine(game: ScoredGame): string {
  const official = countedResult(game)
  if (official == null) return gameStatusLine(game)
  const { awayScore, homeScore } = game
  if (awayScore == null || homeScore == null) return officialLine(official)
  return `Final ${awayScore}\u2013${homeScore} \u00b7 ${officialLine(official)}`
}

/**
 * Which side won, or undefined for a tie, a game still being played, or one
 * not yet played. A forfeit is won by the side that did not forfeit, and a
 * double forfeit by nobody.
 */
export function winnerOf(
  game: ScoredGame & { homeTeamId: string }
): 'away' | 'home' | undefined {
  if (game.status !== 'final') return undefined
  const official = countedResult(game)
  if (official != null) {
    if (official.kind !== 'forfeit') return undefined
    return official.forfeitingTeamId === game.homeTeamId ? 'away' : 'home'
  }
  const { awayScore, homeScore } = game
  if (awayScore == null || homeScore == null) return undefined
  if (awayScore > homeScore) return 'away'
  if (homeScore > awayScore) return 'home'
  return undefined
}

/**
 * `W 4–0` from the point of view of one team, or nothing when the game is
 * not final.
 *
 * An en dash, not a hyphen: it is a score, not a range of numbers, and the
 * hyphen is visibly too short beside the numerals at this weight. A game
 * still being played has a score and no winner yet, so it gets no result.
 */
export function resultFor(
  game: ScoredGame & { homeTeamId: string; awayTeamId: string },
  teamId: string
): { label: string; tone: 'win' | 'loss' | 'neutral' } | undefined {
  if (game.status !== 'final') return undefined
  const official = countedResult(game)
  if (official != null) return officialResultFor(official, game, teamId)
  const { awayScore, homeScore } = game
  if (awayScore == null || homeScore == null) return undefined
  const isHome = game.homeTeamId === teamId
  const ours = isHome ? homeScore : awayScore
  const theirs = isHome ? awayScore : homeScore
  if (ours === theirs) return { label: `T ${ours}–${theirs}`, tone: 'neutral' }
  return ours > theirs
    ? { label: `W ${ours}–${theirs}`, tone: 'win' }
    : { label: `L ${ours}–${theirs}`, tone: 'loss' }
}

/**
 * A pill for a game an official result decides: `W 7–0 · Forfeit`,
 * `L 0–7 · Forfeit`, `L · Double forfeit` when a double forfeit is a loss for
 * both, and a neutral `Double forfeit` when it counts for nobody.
 */
function officialResultFor(
  result: OfficialResult,
  game: { homeTeamId: string },
  teamId: string
): { label: string; tone: 'win' | 'loss' | 'neutral' } {
  const outcome = officialOutcome(result, teamId)
  if (result.kind === 'doubleForfeit') {
    return outcome === 'l'
      ? { label: 'L \u00b7 Double forfeit', tone: 'loss' }
      : { label: 'Double forfeit', tone: 'neutral' }
  }
  const isHome = game.homeTeamId === teamId
  const ours = isHome ? result.homeScore : result.awayScore
  const theirs = isHome ? result.awayScore : result.homeScore
  return outcome === 'w'
    ? { label: `W ${ours}\u2013${theirs} \u00b7 Forfeit`, tone: 'win' }
    : { label: `L ${ours}\u2013${theirs} \u00b7 Forfeit`, tone: 'loss' }
}

/** `1h 24m`, `58m`, or nothing. */
export function duration(seconds: number | null): string {
  if (seconds == null || seconds <= 0) return ''
  const total = Math.round(seconds)
  const hours = Math.floor(total / 3600)
  const minutes = Math.round((total % 3600) / 60)
  return hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`
}

/** `1:24:10` — a position within a video. */
export function clock(seconds: number): string {
  const total = Math.max(0, Math.round(seconds))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const secs = total % 60
  const pad = (value: number): string => String(value).padStart(2, '0')
  return hours > 0
    ? `${hours}:${pad(minutes)}:${pad(secs)}`
    : `${minutes}:${pad(secs)}`
}

export function matchupTitle(lines: { first: string; second: string }): string {
  return [lines.first, lines.second].filter(Boolean).join(' ')
}

/**
 * How the two teams of a game are written on one row.
 *
 * `@` means the home side is second; `vs` means the first side is at home.
 * That is how a score is read aloud, and it saves a reader from having to
 * already know that the away team conventionally comes first.
 *
 * With a `fromTeamId` the row is written from that team's point of view, which
 * is what a team's own page wants. Without one — the all-divisions feed, the
 * schedule — there is no side to take, so it states the fixture: away first.
 *
 * One helper rather than a format at each call site, because that is how the
 * same game ends up written two ways on two screens.
 */
export function matchupLines(
  game: {
    homeTeamId: string
    awayTeamId: string
    homeTeamName: string
    awayTeamName: string
    eventKind?: 'game' | 'event'
    eventType?: string | null
    title?: string | null
  },
  fromTeamId?: string
): { first: string; second: string } {
  // A practice or another event is named in place of its teams.
  const name = eventName(game)
  if (name != null) return { first: name, second: '' }
  if (fromTeamId === game.homeTeamId) {
    return { first: game.homeTeamName, second: `vs ${game.awayTeamName}` }
  }
  if (fromTeamId === game.awayTeamId) {
    return { first: game.awayTeamName, second: `@ ${game.homeTeamName}` }
  }
  return { first: game.awayTeamName, second: `@ ${game.homeTeamName}` }
}

/**
 * How a player bats and throws, the way a scorecard writes it: `B: R · T: L`.
 *
 * A switch hitter is `B: L/R`. Half-known is half-shown — `B: L` on its own is
 * true, and padding it out with `T: —` is not. Nothing known at all returns
 * undefined, and the line is not drawn: a dash says somebody looked and found
 * nothing, which is not what an empty column means.
 */
export function battingLine(person: {
  bats?: 'left' | 'right' | 'switch' | null
  throws?: 'left' | 'right' | null
}): string | undefined {
  const parts: string[] = []
  if (person.bats != null) parts.push(`B: ${handLabel(person.bats)}`)
  if (person.throws != null) parts.push(`T: ${handLabel(person.throws)}`)
  return parts.length === 0 ? undefined : parts.join(' · ')
}

function handLabel(hand: 'left' | 'right' | 'switch'): string {
  if (hand === 'switch') return 'L/R'
  return hand === 'left' ? 'L' : 'R'
}

/**
 * A date and the exact time of day, to the second: `Sat, Jun 22 2026 · 4:47:13 PM`.
 *
 * The seconds are the point. A highlight list is a list of moments, and two
 * plays in the same at-bat are a minute apart; a time without seconds makes
 * them look like the same one.
 */
export function exactDateTime(iso: string | null): string {
  if (iso == null) return ''
  const when = new Date(iso)
  if (Number.isNaN(when.getTime())) return ''
  const day = when.toLocaleDateString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric'
  })
  const time = when.toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit'
  })
  return `${day} · ${time}`
}
