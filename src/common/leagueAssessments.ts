import type { RatingDefinition } from './assessmentRubric'
import { compareIds, compareText } from './nameOrder'
import type { SeasonRef } from './seasons'

export type AssessmentState = 'setup' | 'open' | 'closed'
/** Every state, in order: the values the list's `state` filter takes. */
export const assessmentStates: readonly AssessmentState[] = [
  'setup',
  'open',
  'closed'
]

export interface AssessmentSummary {
  id: string
  leagueId: string
  season: SeasonRef
  name: string
  state: AssessmentState
  version: number
  createdAt: string
  closedAt: string | null
  closedBy: string | null
  playerCount: number
  assessorCount: number
  /**
   * On the list: whether the signed-in person is one of its assessors and may
   * still rate (`eligibleAssessorOne`), as the detail's `assigned` says.
   */
  assigned?: boolean
}

/** A league's assessments, or one season's: `season`, when it was asked for. */
export interface AssessmentList {
  canAdmin: boolean
  season?: SeasonRef
  assessments: AssessmentSummary[]
}

export interface AssessmentPerson {
  userId: string
  name: string
}

export interface AssessmentPlayer extends AssessmentPerson {
  firstName: string
  lastName: string
  number: number | null
}

export interface AssessmentDetail extends AssessmentSummary {
  rubric: RatingDefinition[]
  rubricLocked: boolean
  canAdmin: boolean
  assigned: boolean
  myRatedPlayerCount?: number
  started: boolean
  lastPlayerId: string | null
  lastRatingId: string | null
  players: AssessmentPlayer[]
  assessors: AssessmentPerson[]
}

/**
 * A player's or assessor's picture and associations line, as the Search
 * screen draws them, for the Add players and Add assessors pages only.
 */
export interface AssessmentPersonDetail {
  userId: string
  avatarUrl: string | null
  associations: string
}

export type AssessmentScores = Record<
  string,
  { value: number | null; reason?: 'missing' | 'zero' }
>

export interface AssessorObservation {
  assessorId: string
  included: boolean
  inclusionVersion: number
  scores: AssessmentScores
  note: string | null
  versions: Record<string, number>
}

export interface CombinedReading {
  value: number | null
  contributors: number
}

export interface AssessmentResult extends AssessmentPlayer {
  observed: number
  combined: Record<string, CombinedReading>
  observations: AssessorObservation[]
}

export function assessmentReadingText(
  reading?: AssessmentScores[string]
): string {
  if (reading?.value != null) return String(reading.value)
  return reading?.reason === 'zero' ? 'N/A · divisor is zero' : 'N/A'
}

export function combinedReadingText(
  player: AssessmentResult,
  ratingId: string,
  assessorId?: string
): string {
  const value = player.combined[ratingId]?.value
  if (value != null) return String(Number(value.toFixed(3)))
  const zero = player.observations.find(
    observation =>
      (assessorId == null
        ? observation.included
        : observation.assessorId === assessorId) &&
      observation.scores[ratingId]?.reason === 'zero'
  )
  return assessmentReadingText(zero?.scores[ratingId])
}

export interface AssessmentResults {
  assessment: AssessmentDetail
  players: AssessmentResult[]
}

export type CoverageFilter = 'all' | 'complete' | 'partial' | 'unrated'
// The API accepts older bare rating IDs. New callers qualify them so a
// rubric can contain a rating named "number" alongside the player number.
export function resultColumnKey(key: string): string {
  return ['rank', 'number', 'firstName', 'lastName', 'observed'].includes(
    key
  ) || key.includes('/')
    ? key
    : 'rating/' + key
}

export interface ResultQuery {
  search?: string
  coverage?: CoverageFilter
  /** number, firstName, lastName, observed, rating/<rubric ID>, or count/<rubric ID>. */
  sort?: string
  descending?: boolean
  mine?: string
}

export function assessmentResultsView(
  result: AssessmentResults,
  query: ResultQuery = {}
): {
  rows: Array<AssessmentResult & { rank: number | null }>
  counts: Record<Exclude<CoverageFilter, 'all'>, number>
} {
  const { rubric } = result.assessment
  const numeric = rubric.filter(
    row => row.type === 'integer' || row.type === 'decimal'
  )
  const find = query.search?.trim().toLowerCase() ?? ''
  const sort = resultColumnKey(query.sort ?? 'number')
  const ratingId = sort.startsWith('rating/') ? sort.slice(7) : undefined
  const metric = rubric.some(row => row.id === ratingId && row.type !== 'text')
  const counts = { complete: 0, partial: 0, unrated: 0 }
  const rows = result.players
    .map(player => {
      if (query.mine == null) return player
      const own = player.observations.find(obs => obs.assessorId === query.mine)
      const combined: Record<string, CombinedReading> = Object.create(null)
      for (const rating of rubric) {
        if (rating.type === 'text') continue
        const value = own?.scores[rating.id]?.value ?? null
        combined[rating.id] = { value, contributors: value == null ? 0 : 1 }
      }
      return {
        ...player,
        combined,
        observed: numeric.filter(r => combined[r.id].value != null).length
      }
    })
    .filter(player => {
      const coverage =
        player.observed === 0
          ? 'unrated'
          : player.observed === numeric.length
            ? 'complete'
            : 'partial'
      counts[coverage]++
      return (
        (query.coverage == null ||
          query.coverage === 'all' ||
          query.coverage === coverage) &&
        (find === '' ||
          [
            player.firstName,
            player.lastName,
            player.name,
            player.number?.toString()
          ].some(v => v?.toLowerCase().includes(find) === true))
      )
    })
  const value = (row: AssessmentResult): number | string | null => {
    if (
      sort === 'firstName' ||
      sort === 'lastName' ||
      sort === 'number' ||
      sort === 'observed'
    )
      return row[sort]
    if (sort.startsWith('count/'))
      return row.combined[sort.slice(6)]?.contributors ?? 0
    return ratingId == null ? null : (row.combined[ratingId]?.value ?? null)
  }
  rows.sort((a, b) => {
    const left = value(a)
    const right = value(b)
    if (left == null || right == null) {
      if (left !== right) return left == null ? 1 : -1
    } else {
      const cmp =
        typeof left === 'number' && typeof right === 'number'
          ? left - right
          : compareText(String(left), String(right))
      if (cmp !== 0) return query.descending === true ? -cmp : cmp
    }
    return compareIds(a.userId, b.userId)
  })
  let previous: number | string | null = null
  let rank: number | null = null
  const ranked = rows.map((row, index) => {
    const current = value(row)
    if (metric && current != null && current !== previous) rank = index + 1
    previous = current
    return { ...row, rank: metric && current != null ? rank : null }
  })
  return { rows: ranked, counts }
}

/** Filtered and ranked rows for callers that only need the table or export. */
export function selectAssessmentResults(
  result: AssessmentResults,
  query: ResultQuery = {}
): Array<AssessmentResult & { rank: number | null }> {
  return assessmentResultsView(result, query).rows
}
