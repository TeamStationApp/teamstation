import type { Transaction } from 'kysely'

import { badRequest, conflict } from '../../common/errors'
import { isRecord } from '../../common/groupCreation'
import { asRegistrationBirthDate } from '../../common/leagueAge'
import { asPlayerSettingsName } from '../../common/playerSettings'
import { lockPlayerEdits } from '../admin/people'
import type { Actor } from '../auth/sessions'
import { lockKeys } from '../db/advisoryLocks'
import type { Database } from '../db/database'
import { inSeason } from '../seasons/players'
import { createPlayerIdentity } from '../teams/addPlayers'
import { expectedVersion } from './access'
import { registrationMatches } from './candidates'
import { savePlayerRegistration } from './playerRegistrations'

/** A player entered by name, with the birth date for the league's registration. */
export type NewPlayerName = ReturnType<typeof asPlayerSettingsName> & {
  birthDate?: string | null
}

/** What an administrator chose once shown the players who have that name. */
export interface NewPlayerChoice {
  matchUserId?: string
  createDistinct?: true
  registrationVersion?: number
}

export function newPlayerName(value: unknown): NewPlayerName {
  let name
  try {
    name = asPlayerSettingsName(value)
  } catch {
    throw badRequest('Enter a player name')
  }
  return isRecord(value) && value.birthDate !== undefined
    ? { ...name, birthDate: asRegistrationBirthDate(value.birthDate) }
    : name
}

/** The choice a request makes, or undefined for one that makes none. */
export function newPlayerChoice(
  data: Record<string, unknown>
): NewPlayerChoice | undefined {
  const { matchUserId, createDistinct, registrationVersion } = data
  const chosen = matchUserId !== undefined || createDistinct !== undefined
  if (
    chosen &&
    (data.operationId == null ||
      (createDistinct !== undefined && createDistinct !== true) ||
      (matchUserId !== undefined &&
        (typeof matchUserId !== 'string' ||
          matchUserId.length === 0 ||
          createDistinct === true)))
  )
    throw badRequest(
      'Choose one matching player or create a distinct player with an operation key.'
    )
  if (
    registrationVersion !== undefined &&
    (typeof matchUserId !== 'string' ||
      !Number.isSafeInteger(registrationVersion) ||
      Number(registrationVersion) < 0)
  )
    throw badRequest('Supply a valid version for a selected registration.')
  if (!chosen) return
  const choice: NewPlayerChoice = {
    matchUserId,
    createDistinct,
    registrationVersion: registrationVersion as number | undefined
  }
  return choice
}

/**
 * The player a league's administrator entered by name: the match they chose,
 * or a new identity in the league's pool. A name the league already has is a
 * 409 that lists who has it, until one is chosen or a distinct player is
 * asked for; with `seasonId` each says whether they are in that season. The
 * birth date is saved to the league's private registration.
 */
export async function matchedOrNewPlayer(
  trx: Transaction<Database>,
  actor: Actor,
  leagueId: string,
  name: NewPlayerName,
  { matchUserId, createDistinct, registrationVersion }: NewPlayerChoice = {},
  seasonId?: string
): Promise<string> {
  await lockPlayerEdits(trx)
  await lockKeys(trx, ['assessment-enrollment:' + leagueId])
  const found = await registrationMatches(trx, actor, leagueId, name)
  const held =
    seasonId == null
      ? undefined
      : await inSeason(
          trx,
          seasonId,
          found.map(match => match.userId)
        )
  const matches = found.map(match => ({
    ...match,
    ...(held != null && { enrolled: held.has(match.userId) })
  }))
  let userId: string
  if (matchUserId !== undefined) {
    const selected = matches.find(row => row.userId === matchUserId)
    if (selected == null)
      throw conflict('Review the current matching players.', { matches })
    if (name.birthDate !== undefined || registrationVersion !== undefined)
      expectedVersion(registrationVersion, selected.registrationVersion, {
        matches
      })
    userId = selected.userId
  } else {
    if (matches.length > 0 && createDistinct !== true)
      throw conflict('Choose a matching player or create a distinct player.', {
        matches
      })
    userId = await createPlayerIdentity(trx, name, leagueId)
  }
  if (name.birthDate !== undefined)
    await savePlayerRegistration(trx, leagueId, userId, name.birthDate)
  return userId
}
