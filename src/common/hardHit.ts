import { asNumber, asObject, asString } from 'cleaners'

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
  if (
    typeof raw !== 'number' ||
    !Number.isInteger(raw) ||
    raw < MIN_HARD_HIT_MPH ||
    raw > MAX_HARD_HIT_MPH
  )
    throw new TypeError(
      `Choose a whole number of mph from ${MIN_HARD_HIT_MPH} to ${MAX_HARD_HIT_MPH}.`
    )
  return raw
}

/**
 * Which of a page's own choices a speed sent is: the page it was made on, and
 * its place among that page's, from 1. A page that closes sends its last
 * choice beside a save still on its way, and either may arrive first: the
 * server keeps the later choice.
 */
export interface HardHitChoice {
  page: string
  nth: number
}

const asChoice = asObject({ page: asString, nth: asNumber })

export const asHardHitChoice = (raw: unknown): HardHitChoice => {
  const choice = asChoice(raw)
  if (choice.page === '' || choice.page.length > 64)
    throw new TypeError('Expected a page of 1 to 64 characters')
  if (!Number.isInteger(choice.nth) || choice.nth < 1 || choice.nth > 1e9)
    throw new TypeError('Expected a choice counted from 1')
  return choice
}
