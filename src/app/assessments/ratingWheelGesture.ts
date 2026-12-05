import type { RatingDefinition } from '../../common/assessmentRubric'

/** Index zero is N/A. Only the numbers near the centre are ever rendered. */
export function wheelLimit(row: RatingDefinition): number {
  const units = row.type === 'decimal' ? 10 : 1
  const span = ((row.maximum ?? 0) - (row.minimum ?? 0)) * units
  return Math.min(
    Number.MAX_SAFE_INTEGER,
    1 +
      Math.floor(
        span + Math.min(1e-8, Number.EPSILON * Math.max(1, Math.abs(span)) * 8)
      )
  )
}

export function wheelIndex(
  row: RatingDefinition,
  value: number | null
): number {
  if (value == null) return 0
  return (
    1 +
    Math.round((value - (row.minimum ?? 0)) * (row.type === 'decimal' ? 10 : 1))
  )
}

export function wheelValue(
  row: RatingDefinition,
  index: number
): number | null {
  if (index === 0) return null
  const minimum = row.minimum ?? 0
  if (index === 1) return minimum
  const n = minimum + (index - 1) / (row.type === 'decimal' ? 10 : 1)
  return Number(n.toPrecision(15))
}
