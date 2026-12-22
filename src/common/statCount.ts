import { asNumber } from 'cleaners'

/** Missing source detail is unknown, including rows awaiting a rebuild. */
export function asStatCount(raw: unknown): number | null {
  if (raw == null) return null
  const value = asNumber(raw)
  if (!Number.isSafeInteger(value) || value < 0)
    throw new TypeError('Expected a nonnegative statistic')
  return value
}
