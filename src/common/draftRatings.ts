import { type RatingDefinition, ratingOrigin } from './assessmentRubric'
import type {
  AssessmentPerson,
  AssessmentResults,
  AssessmentScores,
  AssessmentState,
  CombinedReading
} from './leagueAssessments'

export interface DraftMetricSource {
  assessmentId: string
  assessmentName: string
  rating: RatingDefinition
  definitionKey?: string
}

/** A mapping names the source definition chosen as its equivalent, never a display label. */
export interface DraftMetricMapping {
  assessmentId: string
  ratingId: string
  targetAssessmentId: string
  targetRatingId: string
  sourceDefinition?: string
  targetDefinition?: string
}

export interface DraftMetric {
  id: string
  name: string
  sources: DraftMetricSource[]
}

export interface DraftPlayerRatings extends AssessmentPerson {
  leagueAge?: number | null
  sources: Array<{
    assessmentId: string
    assessmentName: string
    sourcePlayerId?: string
    number: number | null
    state?: AssessmentState
    observations: Array<{
      assessorId: string
      author: string
      included: boolean
      scores: AssessmentScores
    }>
  }>
  notes: Array<{
    sourcePlayerId?: string
    assessmentId: string
    assessorId: string
    author: string
    text: string
    included: boolean
  }>
  combined: Record<string, CombinedReading>
}

export interface DraftRatings {
  metrics: DraftMetric[]
  players: DraftPlayerRatings[]
  mappingWarnings?: string[]
  editableSources: Array<{ id: string; name: string }>
}

/** Copies with changed bounds or changed formulas need a deliberate mapping, even if their IDs match. */
function definitionKeys(
  assessmentId: string,
  rating: RatingDefinition,
  rubric: RatingDefinition[]
): { column: string; snapshot: string } {
  // Include each reachable definition once, in formula reference order. A
  // repeated reference affects the expression without duplicating its subtree.
  const pending = [rating]
  const seen = new Set([rating.id])
  const key: Array<string | number | null> = []
  const origins: string[] = []
  for (const row of pending) {
    origins.push(ratingOrigin(assessmentId, row))
    const expression =
      row.type === 'formula'
        ? row.formula
            ?.toUpperCase()
            .replace(/\s+/g, '')
            .replace(/[A-Z]/g, letter => {
              const dependency = rubric.find(item => item.letter === letter)
              if (dependency != null && !seen.has(dependency.id)) {
                seen.add(dependency.id)
                pending.push(dependency)
              }
              return JSON.stringify(dependency?.id ?? letter)
            })
        : null
    key.push(
      row.id,
      row.type,
      row.minimum ?? null,
      row.maximum ?? null,
      expression ?? null
    )
  }
  const column = JSON.stringify([origins, ...key])
  // Older reviewed mappings already name each assessment and local field.
  // Preserve their original snapshot only while every dependency is historical.
  const snapshot = origins.every(origin => origin.startsWith('legacy:'))
    ? JSON.stringify(key)
    : column
  return { column, snapshot }
}

const sourceKey = (assessmentId: string, ratingId: string): string =>
  JSON.stringify([assessmentId, ratingId])

/** Every source argument is read under the viewer's identity, restricted to the IDs they imported. */
export function draftRatings(
  pool: readonly AssessmentPerson[],
  sourceResults: ReadonlyArray<
    AssessmentResults & { importedPlayerIds?: readonly string[] }
  >,
  mappings: readonly DraftMetricMapping[] = [],
  options: {
    representatives?: ReadonlyMap<string, string>
    reviewConflicts?: boolean
  } = {}
): DraftRatings {
  const players = new Map<string, DraftPlayerRatings>(
    pool.map(person => [
      person.userId,
      {
        ...person,
        sources: [],
        notes: [],
        combined: {}
      }
    ])
  )
  const unique = new Map(
    sourceResults.map(source => [source.assessment.id, source])
  )
  const sources = [...unique.values()].filter(source =>
    (source.importedPlayerIds ?? source.players.map(row => row.userId)).some(
      id => players.has(options.representatives?.get(id) ?? id)
    )
  )
  const definitions = new Map<string, { column: string; snapshot: string }>()
  for (const { assessment } of sources) {
    for (const rating of assessment.rubric) {
      if (rating.type !== 'text')
        definitions.set(
          sourceKey(assessment.id, rating.id),
          definitionKeys(assessment.id, rating, assessment.rubric)
        )
    }
  }
  const mapped = new Map(
    [...definitions].map(([key, field]) => [key, field.column])
  )
  const mappingWarnings: string[] = []
  for (const mapping of mappings) {
    const key = sourceKey(mapping.assessmentId, mapping.ratingId)
    const target = definitions.get(
      sourceKey(mapping.targetAssessmentId, mapping.targetRatingId)
    )
    const original = definitions.get(key)
    if (original == null) continue
    if (
      options.reviewConflicts === true &&
      (target == null ||
        mapping.sourceDefinition !== original.snapshot ||
        mapping.targetDefinition !== target.snapshot)
    ) {
      const source = unique.get(mapping.assessmentId)!.assessment
      const field = source.rubric.find(row => row.id === mapping.ratingId)!
      mapped.set(key, key)
      mappingWarnings.push(
        source.name + ': review the mapping for ' + field.name
      )
      continue
    }
    if (target != null) mapped.set(key, target.column)
  }
  for (const { assessment } of sources) {
    const used = new Map<string, string>()
    const previousWarnings = mappingWarnings.length
    for (const rating of assessment.rubric) {
      const key = mapped.get(sourceKey(assessment.id, rating.id))
      if (key == null) continue
      const earlier = used.get(key)
      if (earlier != null) {
        if (options.reviewConflicts !== true)
          throw new Error(
            'Two ratings from the same assessment cannot share a draft column'
          )
        mappingWarnings.push(
          assessment.name + ': ' + earlier + ' and ' + rating.name
        )
      }
      used.set(key, rating.name)
    }
    // Preserve the separate original readings of the affected day until its mappings are reconciled.
    if (mappingWarnings.length > previousWarnings) {
      for (const rating of assessment.rubric) {
        const key = sourceKey(assessment.id, rating.id)
        const original = definitions.get(key)
        if (original != null && mapped.get(key) !== key)
          mapped.set(key, original.column)
      }
    }
  }
  const metrics = new Map<string, DraftMetric>()
  // Each player's sums by draft column, made into `combined` once complete.
  const totals = new Map<DraftPlayerRatings, Map<string, CombinedReading>>()
  const editableSources = []
  for (const { assessment, players: rows, importedPlayerIds } of sources) {
    if (assessment.state === 'open' || assessment.state === 'completed')
      editableSources.push({ id: assessment.id, name: assessment.name })
    for (const rating of assessment.rubric) {
      const id = mapped.get(sourceKey(assessment.id, rating.id))
      if (id == null) continue
      const metric = metrics.get(id) ?? { id, name: rating.name, sources: [] }
      metric.sources.push({
        assessmentId: assessment.id,
        assessmentName: assessment.name,
        definitionKey: definitions.get(sourceKey(assessment.id, rating.id))
          ?.snapshot,
        rating
      })
      metrics.set(id, metric)
    }
    const authors = new Map(
      assessment.assessors.map(person => [person.userId, person.name])
    )
    const byPlayer = new Map(rows.map(row => [row.userId, row]))
    for (const id of new Set(importedPlayerIds ?? byPlayer.keys())) {
      const player = players.get(options.representatives?.get(id) ?? id)
      const row = byPlayer.get(id)
      if (player == null) continue
      player.sources.push({
        assessmentId: assessment.id,
        assessmentName: assessment.name,
        sourcePlayerId: id,
        number: row?.number ?? null,
        state: assessment.state,
        observations: (row?.observations ?? []).map(o => ({
          assessorId: o.assessorId,
          author: authors.get(o.assessorId) ?? '',
          included: o.included,
          scores: o.scores
        }))
      })
      if (row == null) continue
      for (const observation of row.observations) {
        if (observation.note != null && observation.note !== '')
          player.notes.push({
            ...(options.representatives != null && { sourcePlayerId: id }),
            assessmentId: assessment.id,
            assessorId: observation.assessorId,
            author: authors.get(observation.assessorId) ?? '',
            text: observation.note,
            included: observation.included
          })
      }
      for (const [ratingId, reading] of Object.entries(row.combined)) {
        const id = mapped.get(sourceKey(assessment.id, ratingId))
        if (id == null || reading.value == null || reading.contributors === 0)
          continue
        const sums = totals.get(player) ?? new Map<string, CombinedReading>()
        totals.set(player, sums)
        const metric = sums.get(id) ?? { value: null, contributors: 0 }
        // Source results already evaluate formulas separately for each included assessor.
        // Weight their means by the actual number of nonmissing observations.
        metric.value =
          (metric.value ?? 0) + reading.value * reading.contributors
        metric.contributors += reading.contributors
        sums.set(id, metric)
      }
    }
  }
  for (const player of players.values()) {
    const sums = totals.get(player) ?? new Map<string, CombinedReading>()
    for (const id of metrics.keys()) {
      const total = sums.get(id)
      if (total?.value != null) total.value /= total.contributors
      else sums.set(id, { value: null, contributors: 0 })
    }
    player.combined = Object.fromEntries(sums)
  }
  return {
    metrics: [...metrics.values()],
    players: [...players.values()],
    mappingWarnings,
    editableSources
  }
}

export function editableRatingsMessage(
  sources: DraftRatings['editableSources'],
  started: boolean
): string | null {
  if (sources.length === 0) return null
  const names = sources.map(source => source.name).join(', ')
  return started
    ? `Ratings can still change while ${names} ${sources.length === 1 ? 'is' : 'are'} open.`
    : `Ratings can still change. We recommend closing ${names} before starting the draft.`
}
