import { asNumber } from 'cleaners'

/**
 * The exit velocity, in mph, at which a radar-read ball counts as hard hit
 * where its division sets no speed of its own (`divisions.hard_hit_mph`).
 */
export const DEFAULT_HARD_HIT_MPH = 50

/** The speeds a division may set. */
export const MIN_HARD_HIT_MPH = 30
export const MAX_HARD_HIT_MPH = 120

/** A division's own hard-hit speed: a whole number of mph in its range. */
export const asHardHitMph = (raw: unknown): number => {
  const mph = asNumber(raw)
  if (
    !Number.isInteger(mph) ||
    mph < MIN_HARD_HIT_MPH ||
    mph > MAX_HARD_HIT_MPH
  )
    throw new TypeError(
      `Expected a whole number from ${MIN_HARD_HIT_MPH} to ${MAX_HARD_HIT_MPH}`
    )
  return mph
}
