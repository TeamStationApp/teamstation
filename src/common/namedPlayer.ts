import { badRequest } from './errors'
import { isRecord } from './groupCreation'
import { asRegistrationBirthDate } from './leagueAge'
import { asPlayerSettingsName } from './playerName'

/**
 * A player named rather than chosen by id, as draft setup's Add player
 * manually and a season's Players send one: the name, a private birth date
 * for the league's registration when one was entered, and what the person
 * chose when the league already has somebody of that name.
 */
export interface NamedPlayer {
  firstName: string
  lastName: string
  /** Absent leaves the registration as it is; null clears it. */
  birthDate?: string | null
}

/** One of the matches shown, or somebody else of the same name. */
export interface NamedPlayerChoice {
  matchUserId?: string
  /** That match's version, when the birth date is sent. */
  registrationVersion?: number
  createDistinct?: true
}

/** A name that a new player may have, with the birth date sent beside it. */
export function asNamedPlayer(raw: unknown): NamedPlayer {
  let name
  try {
    name = asPlayerSettingsName(raw)
  } catch {
    throw badRequest('Enter a player name')
  }
  return isRecord(raw) && raw.birthDate !== undefined
    ? { ...name, birthDate: asRegistrationBirthDate(raw.birthDate) }
    : name
}

/** The choice a request makes among the matches, or `{}` for none yet. */
export function asNamedPlayerChoice(
  raw: Record<string, unknown>
): NamedPlayerChoice {
  const { matchUserId, createDistinct, registrationVersion } = raw
  if (
    (createDistinct !== undefined && createDistinct !== true) ||
    (matchUserId !== undefined &&
      (typeof matchUserId !== 'string' ||
        matchUserId.length === 0 ||
        createDistinct === true))
  )
    throw badRequest(
      'Choose one matching player or create a distinct player with an operation key.'
    )
  if (
    registrationVersion !== undefined &&
    (matchUserId === undefined ||
      !Number.isSafeInteger(registrationVersion) ||
      Number(registrationVersion) < 0)
  )
    throw badRequest('Supply a valid version for a selected registration.')
  return {
    ...(typeof matchUserId === 'string' && { matchUserId }),
    ...(registrationVersion !== undefined && {
      registrationVersion: Number(registrationVersion)
    }),
    ...(createDistinct === true && { createDistinct })
  }
}

/** The key a create is retried with: the same one never makes two players. */
export function isOperationId(raw: unknown): raw is string {
  return typeof raw === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(raw)
}
