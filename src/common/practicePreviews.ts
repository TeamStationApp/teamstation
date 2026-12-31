import {
  asArray,
  asBoolean,
  asNumber,
  asObject,
  asOptional,
  asString,
  asUnknown
} from 'cleaners'

import { asLiteral } from './asLiteral'
import { asCalendarDate } from './groupCreation'
import type {
  PracticeInput,
  PracticeResult,
  PracticeShortfall
} from './practiceScheduler/types'

export type { PracticeResult } from './practiceScheduler/types'

const asInstant = (raw: unknown): string => {
  const text = asString(raw)
  const instant = Date.parse(text)
  if (!Number.isFinite(instant) || !/T.*(?:Z|[+-]\d\d:\d\d)$/.test(text))
    throw new TypeError('Choose an exact time for the practice')
  return new Date(instant).toISOString()
}
const asPlacement = asObject({
  key: asString,
  divisionId: asString,
  teamId: asString,
  fieldId: asString,
  startAt: asInstant,
  endAt: asInstant
})
const readShortfall = asObject({
  divisionId: asString,
  teamId: asString,
  weekOf: asCalendarDate,
  part: asLiteral('weekdays', 'weekend'),
  wanted: asNumber,
  placed: asNumber,
  cause: asLiteral('blackout', 'noFieldTime', 'teamBusy'),
  timeLimit: asOptional(asBoolean, false)
})
/** `timeLimit` is there only when set, so a stored result reads back the same. */
const asShortfall = (raw: unknown): PracticeShortfall => {
  const { timeLimit, ...line } = readShortfall(raw)
  return timeLimit ? { ...line, timeLimit } : line
}
const readResult = asObject({
  practices: asArray(asPlacement),
  shortfalls: asArray(asShortfall)
})

const readStored = asObject({
  practices: asArray(
    asObject({
      key: asString,
      divisionId: asString,
      teamId: asString,
      fieldId: asString,
      startAt: asString,
      endAt: asString
    })
  ),
  shortfalls: asArray(
    asObject({
      divisionId: asString,
      teamId: asString,
      weekOf: asString,
      part: asLiteral('weekdays', 'weekend'),
      wanted: asNumber,
      placed: asNumber,
      cause: asLiteral('blackout', 'noFieldTime', 'teamBusy'),
      timeLimit: asOptional(asBoolean)
    })
  )
})

/**
 * A result as the server answers it, read as plain fields, as its games are:
 * the server checked it with `asPracticeResult` before it stored it, and there
 * may be thousands of practices.
 */
export function asStoredPracticeResult(raw: unknown): PracticeResult {
  const { practices, shortfalls } = readStored(raw)
  return {
    practices,
    shortfalls: shortfalls.map(({ timeLimit, ...line }) =>
      timeLimit === true ? { ...line, timeLimit } : line
    )
  }
}

/** A result from a device, which nothing has checked. */
export function asPracticeResult(raw: unknown): PracticeResult {
  const result = readResult(raw)
  const keys = new Set<string>()
  for (const p of result.practices) {
    if (p.key === '' || keys.has(p.key) || p.startAt >= p.endAt)
      throw new TypeError('Choose distinct practices that end after they start')
    keys.add(p.key)
  }
  for (const line of result.shortfalls) {
    if (
      !Number.isInteger(line.placed) ||
      !Number.isInteger(line.wanted) ||
      line.placed < 0 ||
      line.placed >= line.wanted ||
      line.wanted > (line.part === 'weekdays' ? 7 : 2)
    )
      throw new TypeError('Choose valid weekly practice counts')
  }
  return result
}

export interface PracticePreparation {
  id: string
  input: PracticeInput
}
export interface PracticePreview extends PracticeResult {
  id: string
  leagueId: string
  status: 'open' | 'published' | 'discarded'
  teamNames: Record<string, string>
  divisionNames: Record<string, string>
  fieldNames: Record<string, string>
  timezones: Record<string, string>
  /**
   * For each placed practice, by its key, that joins a published practice of
   * its division in the same slot: the teams of those published practices.
   * A server from before shared slots leaves it out.
   */
  joinedTeamIds?: Record<string, string[]>
  /**
   * For each placed practice, by its key, booked over another league's game
   * or practice because no free or shared time was left: that league's name
   * and what it booked. A server from before owners' priority leaves it out.
   */
  bookedOver?: Record<string, PracticeBookedOver>
}

/** Another league's booking a practice was placed over. */
export interface PracticeBookedOver {
  league: string
  kind: 'game' | 'practice'
}

/** The input comes from this league's authorized calendar, as for a game preparation. */
export const asPracticePreparation = asObject({
  id: asString,
  input: (raw: unknown): PracticeInput => asUnknown(raw) as PracticeInput
})
const previewInfo = asObject({
  id: asString,
  leagueId: asString,
  status: asLiteral('open', 'published', 'discarded'),
  teamNames: asObject(asString),
  divisionNames: asObject(asString),
  fieldNames: asObject(asString),
  timezones: asObject(asString),
  joinedTeamIds: asOptional(asObject(asArray(asString)), {}),
  bookedOver: asOptional(
    asObject(
      asObject({ league: asString, kind: asLiteral('game', 'practice') })
    ),
    {}
  )
})
export function asPracticePreview(raw: unknown): PracticePreview {
  return { ...previewInfo(raw), ...asPracticeResult(raw) }
}
