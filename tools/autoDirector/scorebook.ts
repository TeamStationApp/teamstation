/**
 * The corpus games' scorebooks, read from production with one SELECT.
 *
 * Every labeled frame is told the game's state at that moment (inning, outs,
 * count, runners, the last play, the pitches either side), which the Python
 * `gamestate` works out from these rows. Only what it needs leaves the
 * database: each play's times and nudge, its inning and score, the outs after
 * it, its runners' moves, and each pitch's tap time and count. The Node's
 * `highlights.lagSec` comes along, because every tap is corrected by it.
 */

export interface Pitch {
  startTime: string | null
  endTime: string | null
  balls: number | null
  strikes: number | null
}

export interface RunnerMove {
  start: string | null
  end: string | null
  isOut: boolean | null
}

export interface Play {
  gameId: string
  atBatIndex: number
  eventType: string | null
  startTime: string | null
  endTime: string | null
  timeNudgeSec: number
  inning: number | null
  halfInning: string | null
  awayScore: number | null
  homeScore: number | null
  outs: number | null
  runners: RunnerMove[]
  pitches: Pitch[]
}

export interface Scorebook {
  lagSec: number | null
  plays: Play[]
}

const GAME_ID = /^gam_[A-Za-z0-9_-]+$/

/** A JSON array of the GUMBO list at `path`, or `[]` when it is not one. */
function list(path: string): string {
  return (
    `case when jsonb_typeof(e.gumbo::jsonb -> '${path}') = 'array' ` +
    `then e.gumbo::jsonb -> '${path}' else '[]'::jsonb end`
  )
}

export function eventsSql(gameIds: string[]): string {
  if (gameIds.length === 0) throw new Error('no games to read')
  for (const id of gameIds) {
    if (!GAME_ID.test(id)) throw new Error(`refusing game id ${JSON.stringify(id)}`)
  }
  const games = gameIds.map(id => `'${id}'`).join(', ')
  return [
    'select json_build_object(',
    `'lagSec', (select value from system_settings where key = 'highlights.lagSec'),`,
    `'plays', coalesce((select json_agg(json_build_object(`,
    `'gameId', e."gameId", 'atBatIndex', e."atBatIndex", 'eventType', e."eventType",`,
    `'startTime', e."startTime", 'endTime', e."endTime", 'timeNudgeSec', e."timeNudgeSec",`,
    `'inning', e.inning, 'halfInning', e."halfInning",`,
    `'awayScore', e."awayScore", 'homeScore', e."homeScore",`,
    `'outs', (e.gumbo::jsonb -> 'count' ->> 'outs')::int,`,
    `'runners', (select coalesce(json_agg(json_build_object(`,
    `'start', r -> 'movement' ->> 'start', 'end', r -> 'movement' ->> 'end',`,
    `'isOut', (r -> 'movement' ->> 'isOut')::boolean)), '[]'::json)`,
    `from jsonb_array_elements(${list('runners')}) r),`,
    `'pitches', (select coalesce(json_agg(json_build_object(`,
    `'startTime', pe ->> 'startTime', 'endTime', pe ->> 'endTime',`,
    `'balls', (pe -> 'count' ->> 'balls')::int, 'strikes', (pe -> 'count' ->> 'strikes')::int)), '[]'::json)`,
    `from jsonb_array_elements(${list('playEvents')}) pe where (pe ->> 'isPitch') = 'true')`,
    `) order by e."gameId", e."atBatIndex")`,
    `from events e where e."gameId" in (${games}) and not coalesce(e.hidden, false)), '[]'::json))`
  ].join(' ')
}

/** The remote command: psql, read-only, with the URL from the deployed config. */
export function eventsCommand(configPath: string, gameIds: string[]): string {
  if (!/^[A-Za-z0-9_./-]+$/.test(configPath)) {
    throw new Error(`refusing config path ${JSON.stringify(configPath)}`)
  }
  return [
    `PGOPTIONS='-c default_transaction_read_only=on -c statement_timeout=60000'`,
    `psql "$(jq -r .databaseUrl ${configPath})" -At -v ON_ERROR_STOP=1`,
    `-c '${eventsSql(gameIds).replace(/'/g, `'\\''`)}'`
  ].join(' ')
}

export function parseScorebook(output: string): Scorebook {
  const text = output.trim()
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error(
      `the events query did not answer JSON (${text.slice(0, 80)})`
    )
  }
  const book = parsed as { lagSec?: unknown; plays?: unknown }
  if (book == null || !Array.isArray(book.plays))
    throw new Error('the events query did not answer a list of plays')
  const lag = Number(book.lagSec)
  return {
    lagSec: book.lagSec == null || !Number.isFinite(lag) ? null : lag,
    plays: book.plays as Play[]
  }
}

/** Plays and timed pitches per game, for the run's report. */
export function scorebookReport(
  book: Scorebook,
  gameIds: string[]
): Record<string, { plays: number; timedPitches: number }> {
  const out: Record<string, { plays: number; timedPitches: number }> = {}
  for (const id of gameIds) out[id] = { plays: 0, timedPitches: 0 }
  for (const play of book.plays) {
    const row = (out[play.gameId] ??= { plays: 0, timedPitches: 0 })
    row.plays++
    row.timedPitches += play.pitches.filter(
      pitch => (pitch.startTime ?? '') !== ''
    ).length
  }
  return out
}
