/**
 * A game's official result: a forfeit or a double forfeit an administrator
 * entered, with the official scores it counts for. It is served and counted
 * only while its game is final, and wins over the played scores in every
 * list, the standings and the records; the game's own detail carries both.
 */

export type OfficialResultKind = 'forfeit' | 'doubleForfeit'

export interface OfficialResult {
  kind: OfficialResultKind
  /** The team that forfeited; null for a double forfeit. */
  forfeitingTeamId: string | null
  homeScore: number
  awayScore: number
  /** How a double forfeit counts, from the game's locked rules; null for a single forfeit. */
  doubleForfeit: 'lossForBoth' | 'noResult' | null
}

const isRecord = (raw: unknown): raw is Record<string, unknown> =>
  typeof raw === 'object' && raw !== null && !Array.isArray(raw)

const isScore = (raw: unknown): raw is number =>
  typeof raw === 'number' && Number.isInteger(raw) && raw >= 0

/**
 * An official result read leniently: null for an absent or unreadable one,
 * so an older or newer server never breaks a list.
 */
export function asOfficialResult(raw: unknown): OfficialResult | null {
  if (!isRecord(raw)) return null
  const { kind, forfeitingTeamId, homeScore, awayScore, doubleForfeit } = raw
  if (kind !== 'forfeit' && kind !== 'doubleForfeit') return null
  if (!isScore(homeScore) || !isScore(awayScore)) return null
  if (kind === 'forfeit') {
    if (typeof forfeitingTeamId !== 'string' || forfeitingTeamId === '')
      return null
    return { kind, forfeitingTeamId, homeScore, awayScore, doubleForfeit: null }
  }
  return {
    kind,
    forfeitingTeamId: null,
    homeScore,
    awayScore,
    doubleForfeit: doubleForfeit === 'noResult' ? 'noResult' : 'lossForBoth'
  }
}

/** `POST /games/:gameId/forfeit`'s body: one side forfeits, or both do. */
export type ForfeitBody = { forfeitingTeamId: string } | { both: true }

/** The body cleaned strictly: a `TypeError` naming the bad field is a 400. */
export function checkForfeitBody(raw: unknown): ForfeitBody {
  if (!isRecord(raw)) throw new TypeError('body is not an object')
  for (const key of Object.keys(raw))
    if (key !== 'forfeitingTeamId' && key !== 'both')
      throw new TypeError(`${key} is not a field here`)
  const team = raw.forfeitingTeamId
  const both = raw.both
  if (team !== undefined && both !== undefined)
    throw new TypeError('forfeitingTeamId and both cannot both be sent')
  if (both !== undefined) {
    if (both !== true) throw new TypeError('both must be true')
    return { both: true }
  }
  if (typeof team !== 'string' || team === '')
    throw new TypeError('forfeitingTeamId is required')
  return { forfeitingTeamId: team }
}

/** What both forfeit routes answer. */
export interface ForfeitAnswer {
  status: string
  officialResult: OfficialResult | null
}

/** The routes' answer, cleaned strictly. */
export function asForfeitAnswer(raw: unknown): ForfeitAnswer {
  if (!isRecord(raw) || typeof raw.status !== 'string')
    throw new TypeError('Expected a forfeit answer')
  if (raw.officialResult == null)
    return { status: raw.status, officialResult: null }
  const officialResult = asOfficialResult(raw.officialResult)
  if (officialResult == null) throw new TypeError('Expected an official result')
  return { status: raw.status, officialResult }
}

/**
 * A team's outcome under an official result: the forfeiter loses and the
 * other team wins; a double forfeit is a loss for both under `lossForBoth`
 * and counts for nobody (null) under `noResult`.
 */
export function officialOutcome(
  result: OfficialResult,
  teamId: string
): 'w' | 'l' | null {
  if (result.kind === 'forfeit')
    return result.forfeitingTeamId === teamId ? 'l' : 'w'
  return result.doubleForfeit === 'noResult' ? null : 'l'
}
