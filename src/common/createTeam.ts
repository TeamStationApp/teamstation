/**
 * The body and answer of `POST /api/v1/teams`, which makes a team, puts it in
 * a division when one is asked for, and records the ids another system knows it
 * by. Shared by the server and any client, so both refuse the same bodies
 * with the same words.
 */

import { asExternalIdAt, type ExternalIdBody } from './externalIds'

/** A team's name is at most this long, after trimming. */
export const TEAM_NAME_MAX = 100

/** A division's name is at most this long, after trimming. */
export const DIVISION_NAME_MAX = 100

/** At most this many external ids per team. */
export const CREATE_TEAM_EXTERNAL_IDS_MAX = 20

export type CreateTeamDivision = { id: string } | { name: string; year: number }

export type CreateTeamExternalId = ExternalIdBody

export interface CreateTeamBody {
  name: string
  /** None for a standalone team, in no division. */
  division?: CreateTeamDivision
  externalIds: CreateTeamExternalId[]
}

/** The division a new team was put in, and whether this call made it. */
export interface CreatedTeamDivision {
  id: string
  name: string
  year: number
  created: boolean
}

/**
 * 201 when the team was made, with its division, or `division: null` for a
 * standalone team; 200, with `division: null`, when one of the external ids
 * already named a team, which is then the one answered.
 */
export type CreateTeamResponse =
  | {
      id: string
      name: string
      created: true
      division: CreatedTeamDivision | null
    }
  | { id: string; name: string; created: false; division: null }

function isRecord(raw: unknown): raw is Record<string, unknown> {
  return typeof raw === 'object' && raw != null && !Array.isArray(raw)
}

function fail(message: string): never {
  throw new TypeError(message)
}

function asTrimmed(raw: unknown, field: string, max: number): string {
  if (typeof raw !== 'string') fail(`${field} must be a string`)
  const value = raw.trim()
  if (value.length < 1 || value.length > max) {
    fail(`${field} must be 1-${max} characters`)
  }
  return value
}

function asDivision(raw: unknown): CreateTeamDivision {
  if (!isRecord(raw)) fail('division must be an object')
  const hasId = raw.id !== undefined
  const hasName = raw.name !== undefined || raw.year !== undefined
  if (hasId === hasName) {
    fail('division needs either id, or name and year')
  }
  if (hasId) {
    if (typeof raw.id !== 'string' || raw.id.trim() === '') {
      fail('division.id must be a non-empty string')
    }
    return { id: raw.id.trim() }
  }
  const name = asTrimmed(raw.name, 'division.name', DIVISION_NAME_MAX)
  const { year } = raw
  if (
    typeof year !== 'number' ||
    !Number.isInteger(year) ||
    year < 1900 ||
    year > 2200
  ) {
    fail('division.year must be a whole year from 1900 to 2200')
  }
  return { name, year }
}

/** The body, or a `TypeError` naming the field that is wrong. */
export function asCreateTeamBody(raw: unknown): CreateTeamBody {
  if (!isRecord(raw)) fail('The body must be an object')
  const name = asTrimmed(raw.name, 'name', TEAM_NAME_MAX)
  const division = raw.division == null ? undefined : asDivision(raw.division)
  let externalIds: CreateTeamExternalId[] = []
  if (raw.externalIds !== undefined) {
    if (!Array.isArray(raw.externalIds)) fail('externalIds must be an array')
    if (raw.externalIds.length > CREATE_TEAM_EXTERNAL_IDS_MAX) {
      fail(`externalIds holds at most ${CREATE_TEAM_EXTERNAL_IDS_MAX} ids`)
    }
    externalIds = raw.externalIds.map((one, index) =>
      asExternalIdAt(one, `externalIds[${index}]`)
    )
  }
  return division == null
    ? { name, externalIds }
    : { name, division, externalIds }
}
