import type { TessChangeDetail } from '../../common/api'
import {
  enrollmentDecisions,
  type EnrollmentReview
} from '../../common/assessmentEnrollment'
import { isRecord } from '../../common/groupCreation'
import { asRegistrationBirthDate } from '../../common/leagueAge'
import type { DraftSummary } from '../../common/leagueDrafts'
import { asPlayerSettingsName } from '../../common/playerSettings'
import { asSeasonDetail } from '../../common/seasons'
import type { ApiMethod } from './denyList'
import { apiCall, type Credentials } from './loopback'

interface Caller {
  origin: string
  credentials: Credentials
}

function dated(
  player: string,
  action: string,
  birthDate: unknown
): TessChangeDetail[] {
  const value = asRegistrationBirthDate(birthDate) ?? 'Clear saved birth date'
  if (player.trim() === '')
    throw Error('Review the player identity before confirming.')
  return [
    { label: 'Player', value: player },
    { label: 'Action', value: action },
    { label: 'Birth date', value }
  ]
}

function newPlayerName(input: unknown): string {
  const { firstName, lastName } = asPlayerSettingsName(input)
  return [firstName, lastName].filter(Boolean).join(' ')
}

/** What confirming does to a player given by name. */
interface NamedActions {
  create: string
  distinct: string
  match: string
}

/**
 * The details of a player added by name with a birth date: the league's
 * players of that name are read again, so what is confirmed is what the
 * server will take.
 */
async function namedPlayerDetails(
  caller: Caller,
  leagueId: string,
  body: Record<string, unknown>,
  actions: NamedActions
): Promise<TessChangeDetail[]> {
  const name = asPlayerSettingsName(body.name)
  const { birthDate } = body.name as Record<string, unknown>
  const lookup = await apiCall(
    caller.origin,
    caller.credentials,
    'GET',
    '/users',
    {
      poolLeague: leagueId,
      poolRole: 'player',
      registrationFirstName: name.firstName,
      registrationLastName: name.lastName
    }
  )
  if (lookup.status !== 200)
    throw Error('Review the eligible player matches before confirming.')
  const { matches } = JSON.parse(lookup.body) as {
    matches: Array<{
      userId: string
      name: string
      registrationVersion: number
    }>
  }
  if (body.matchUserId !== undefined) {
    const match = matches.find(m => m.userId === body.matchUserId)
    if (
      match === undefined ||
      body.createDistinct === true ||
      match.registrationVersion !== body.registrationVersion
    )
      throw Error(
        'The selected player or registration changed. Review the eligible matches again.'
      )
    return dated(match.name, actions.match, birthDate)
  }
  if (matches.length > 0 && body.createDistinct !== true)
    throw Error(
      'An eligible player already matches. Ask the organizer to select one or to create a distinct player.'
    )
  return dated(
    newPlayerName(name),
    body.createDistinct === true ? actions.distinct : actions.create,
    birthDate
  )
}

/** Use the same authenticated API and name policy as the organizer's Tess session. */
export async function registrationConfirmation(
  caller: Caller,
  method: ApiMethod,
  path: string,
  raw: unknown
): Promise<TessChangeDetail[] | undefined> {
  const body = isRecord(raw) ? raw : {}
  const registration = /^\/leagues\/[^/]+\/player-registrations\/[^/]+\/?$/i
  const enrollment =
    /^\/leagues\/[^/]+\/assessments\/[^/]+\/enrollment\/commit\/?$/i
  const draft = /^(\/leagues\/[^/]+\/drafts)\/([^/]+)\/?$/i.exec(path)
  const season = /^(\/seasons\/[^/]+)\/players\/?$/i.exec(path)
  if (
    method === 'PUT' &&
    registration.test(path) &&
    body.birthDate !== undefined
  ) {
    const response = await apiCall(
      caller.origin,
      caller.credentials,
      'GET',
      path,
      { include: 'player' }
    )
    if (response.status !== 200)
      throw Error('You cannot review that league registration.')
    const current = JSON.parse(response.body) as {
      version: number
      playerName: string
    }
    if (current.version !== body.version)
      throw Error('The registration changed. Read it again before confirming.')
    return dated(
      current.playerName,
      body.birthDate === null
        ? 'Clear registration birth date'
        : 'Set registration birth date',
      body.birthDate
    )
  }
  if (
    method === 'PATCH' &&
    draft != null &&
    body.action === 'addPlayer' &&
    isRecord(body.name) &&
    body.name.birthDate !== undefined
  ) {
    const response = await apiCall(
      caller.origin,
      caller.credentials,
      'GET',
      draft[1],
      undefined,
      undefined,
      { completeResponse: true }
    )
    if (response.status !== 200)
      throw Error('You cannot review that league draft.')
    const list = JSON.parse(response.body) as {
      canAdmin: boolean
      drafts: DraftSummary[]
    }
    const selected = list.drafts.find(
      d => d.id === decodeURIComponent(draft[2])
    )
    if (
      !list.canAdmin ||
      selected?.state !== 'setup' ||
      selected.version !== body.version
    )
      throw Error(
        'Read the current editable draft as a league administrator before confirming.'
      )
    return await namedPlayerDetails(caller, selected.leagueId, body, {
      create: 'Create player and add to draft pool',
      distinct: 'Create a different player and add to draft pool',
      match: 'Add existing player to draft pool'
    })
  }
  if (
    method === 'POST' &&
    season != null &&
    isRecord(body.name) &&
    body.name.birthDate !== undefined
  ) {
    const response = await apiCall(
      caller.origin,
      caller.credentials,
      'GET',
      season[1],
      undefined,
      undefined,
      { completeResponse: true }
    )
    const current =
      response.status === 200
        ? asSeasonDetail(JSON.parse(response.body))
        : undefined
    if (current?.canManage !== true)
      throw Error('You cannot review that season’s players.')
    return await namedPlayerDetails(caller, current.league.id, body, {
      create: 'Create player and add to season',
      distinct: 'Create a different player and add to season',
      match: 'Add existing player to season'
    })
  }
  if (method !== 'POST' || !enrollment.test(path)) return
  if (!Array.isArray(body.rows) || body.rows.length !== 1)
    throw Error(
      'Propose each reviewed player as one row the organizer can confirm'
    )
  const [row] = body.rows as unknown[]
  if (!isRecord(row) || row.birthDate === undefined) return
  const [decision] = enrollmentDecisions([row])
  if (decision.birthDate === undefined) return
  const response = await apiCall(
    caller.origin,
    caller.credentials,
    'POST',
    path.replace(/commit\/?$/i, 'preview'),
    undefined,
    { rows: [decision] }
  )
  if (response.status !== 200)
    throw Error('You cannot review that assessment registration.')
  const [fresh] = (JSON.parse(response.body) as { rows: EnrollmentReview[] })
    .rows
  if (fresh.review !== decision.review)
    throw Error('The reviewed registration changed. Preview it again.')
  const match = fresh.matches.find(
    m => m.userId === (decision.userId ?? decision.candidateId)
  )
  if (decision.action === 'match' && match == null)
    throw Error('Select a reviewed player before confirming.')
  const player = match?.name ?? newPlayerName(fresh)
  const action =
    decision.action === 'skip'
      ? 'Skip this registration (no changes)'
      : decision.action === 'create'
        ? 'Create player and enroll in assessment'
        : match?.enrolled === true
          ? 'Update enrolled player registration'
          : 'Enroll existing player in assessment'
  const details = dated(player, action, decision.birthDate)
  if (decision.action === 'skip') details[2].label = 'Submitted birth date'
  if (fresh.number !== null)
    details.push({ label: 'Tryout number', value: String(fresh.number) })
  return details
}
