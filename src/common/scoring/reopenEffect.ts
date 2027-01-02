import type { GumboPlay } from '../gumboPlay'
import { storedRecordOf } from './gumbo'

/**
 * What reopening a finished game does to it, decided once for the server and
 * the game settings, from its stored plays and the at-bat in progress as
 * readers see it (`atBatOf`, so saved pregame lineups count as one):
 *
 * - `undo`: TeamStation scored something in it. End Game is undone, and
 *   scoring continues where it stood.
 * - `deletePlays`: it holds plays, none of them scored in TeamStation nor
 *   converted to its records. They are archived and deleted, and the score is
 *   carried into scoring (`carriedScore`).
 * - `scoreOnly`: it holds a score and no play. The score is carried.
 *
 * Lineup changes alone are nothing scored: undoing End Game over them would
 * leave a scheduled game with no score.
 */
export type ReopenEffect = 'undo' | 'scoreOnly' | 'deletePlays'

const REOPEN_EFFECTS: readonly ReopenEffect[] = [
  'undo',
  'scoreOnly',
  'deletePlays'
]

export function reopenEffect(stored: {
  plays: readonly unknown[]
  currentPlay: unknown
}): ReopenEffect {
  if ([...stored.plays, stored.currentPlay].some(scoredHere)) return 'undo'
  return stored.plays.every(isFinalScore) ? 'scoreOnly' : 'deletePlays'
}

/**
 * A reopen effect as a server sent it: one this app does not know is none,
 * as from a server that sends none.
 */
export function asReopenEffect(raw: unknown): ReopenEffect | undefined {
  return REOPEN_EFFECTS.find(effect => effect === raw)
}

/** Whether a play holds a TeamStation record of more than lineup changes. */
function scoredHere(play: unknown): boolean {
  return (
    storedRecordOf(play)?.actions.some(action => action.type !== 'lineup') ===
    true
  )
}

function isFinalScore(play: unknown): boolean {
  return (
    (play as { result?: { eventType?: unknown } } | null)?.result?.eventType ===
    'final_score'
  )
}

/** One half-inning of a stored line score, and the runs it scored. */
interface CarriedHalf {
  inning: number
  half: 'top' | 'bottom'
  runs: number
}

/**
 * A stored score as the plays that carry it into scoring: one
 * `score_correction`, a score put right and no turn at bat, for each
 * half-inning of the line score, with the score after that half. The last
 * holds the game's own totals and leaves nobody out, so scoring opens in it.
 * A game with no line score opens in the top of the 1st.
 *
 * Only runs carry. The line score is worked out again from the plays, so its
 * hits, errors and other totals count again from the first thing scored.
 */
export function carriedScore(game: {
  linescore: unknown
  awayScore: number | null
  homeScore: number | null
}): GumboPlay[] {
  const read = halvesOf(game.linescore)
  const halves: CarriedHalf[] =
    read.length === 0 ? [{ inning: 1, half: 'top', runs: 0 }] : read
  const score = { away: 0, home: 0 }
  return halves.map(({ inning, half, runs }, index) => {
    const last = index === halves.length - 1
    if (last) {
      score.away = game.awayScore ?? 0
      score.home = game.homeScore ?? 0
    } else score[half === 'top' ? 'away' : 'home'] += runs
    return {
      about: {
        atBatIndex: index,
        inning,
        halfInning: half,
        isTopInning: half === 'top',
        isComplete: true,
        halfOuts: last ? 0 : 3
      },
      result: {
        eventType: 'score_correction',
        awayScore: Math.max(0, score.away),
        homeScore: Math.max(0, score.home),
        rbi: 0,
        // Ours, where an import can have a correction too (`isCarriedScore`).
        carried: true
      }
    }
  })
}

/**
 * The half-innings a stored line score says were played, in order. Written
 * since `innings` was added, each entry is an inning, and a side with no
 * `runs` in it did not bat. Written before, entry n of a side's `runs` is
 * inning n, and at most one entry a side is a total alone.
 */
function halvesOf(linescore: unknown): CarriedHalf[] {
  const line = linescore as {
    innings?: unknown
    away?: { runs?: unknown }
    home?: { runs?: unknown }
  } | null
  if (Array.isArray(line?.innings))
    return line.innings
      .map(
        (
          entry: {
            num?: unknown
            away?: { runs?: unknown }
            home?: { runs?: unknown }
          } | null,
          index
        ) => ({
          inning: typeof entry?.num === 'number' ? entry.num : index + 1,
          away: entry?.away?.runs,
          home: entry?.home?.runs
        })
      )
      .sort((a, b) => a.inning - b.inning)
      .flatMap(halvesPlayed)
  const away: unknown[] = Array.isArray(line?.away?.runs) ? line.away.runs : []
  const home: unknown[] = Array.isArray(line?.home?.runs) ? line.home.runs : []
  if (away.length <= 1 && home.length <= 1) return []
  return Array.from(
    { length: Math.max(away.length, home.length) },
    (_, index) => ({
      inning: index + 1,
      away: away[index],
      home: home[index]
    })
  ).flatMap(halvesPlayed)
}

function halvesPlayed(entry: {
  inning: number
  away: unknown
  home: unknown
}): CarriedHalf[] {
  const { inning, away, home } = entry
  return [
    ...(typeof away === 'number'
      ? [{ inning, half: 'top' as const, runs: away }]
      : []),
    ...(typeof home === 'number'
      ? [{ inning, half: 'bottom' as const, runs: home }]
      : [])
  ]
}
