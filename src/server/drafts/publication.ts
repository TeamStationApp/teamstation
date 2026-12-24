import { createHash } from 'node:crypto'

import type { Kysely, Transaction } from 'kysely'

import { badRequest, conflict } from '../../common/errors'
import { makeId } from '../../common/ids'
import type { PlayerAddTerms } from '../../common/notifications'
import { guardiansWhoCanAct } from '../access'
import { lockPlayerEdits } from '../admin/people'
import { expectedVersion } from '../assessments/access'
import type { Actor } from '../auth/sessions'
import { lockKeys, lockKeysShared, lockTeams } from '../db/advisoryLocks'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import {
  applyPlayerAdd,
  personOf,
  playerAddApprovers,
  playerAddKey,
  playerAddPolicy
} from '../groups/noticePolicy'
import { realClock } from '../groups/requests'
import { currentActor, requireGroupAdmin } from '../groups/rights'
import { adminReadsInFull, pickedInSeason } from '../seasons/players'
import { addByPolicy, reviewPlayerAdd } from '../teams/addExistingPlayer'
import { shortNamesOf } from '../users/nameBook'
import { readerOf } from '../users/readerNames'
import { survivorsOf } from '../users/survivors'
import {
  activePicks,
  advanceDraft,
  type DraftRow,
  draftTeams,
  lockedDraft,
  poolIds,
  poolStanding
} from './turns'

type Trx = Transaction<Database>
type Mode = 'publish' | 'announce'
interface Row {
  pickId: string
  playerId: string
  playerName: string
  teamId: string
  teamName: string
  status: 'existing' | 'approval' | 'add'
  newIdentity: boolean
  recipients: Array<{ id: string; name: string; sent: boolean }>
}
export interface PlacementReview {
  version: number
  token: string
  unpicked: number
  rows: Row[]
}

async function family(
  trx: Trx,
  actor: Actor,
  playerId: string,
  userIds: string[],
  draftId: string,
  pickIds: string[]
): Promise<Row['recipients']> {
  const player = await trx
    .selectFrom('users')
    .select('login_enabled')
    .where('id', '=', playerId)
    .executeTakeFirstOrThrow()
  const ids = await guardiansWhoCanAct(trx, userIds)
  if (player.login_enabled) ids.push(playerId)
  const names = await shortNamesOf(trx, ids, { reader: readerOf(actor) })
  const deliveries = await trx
    .selectFrom('draft_announcements')
    .select('recipient_id')
    .where('draft_id', '=', draftId)
    .where('pick_id', 'in', pickIds)
    .execute()
  const sent = new Set(
    (
      await survivorsOf(
        trx,
        deliveries.map(r => r.recipient_id)
      )
    ).values()
  )
  return [...new Set(ids)]
    .sort()
    .map(id => ({ id, name: names.get(id) ?? '', sent: sent.has(id) }))
}

async function reviewRows(
  trx: Trx,
  actor: Actor,
  draft: DraftRow,
  mode: Mode
): Promise<PlacementReview> {
  const active = await activePicks(trx, draft.id)
  const teams = (await draftTeams(trx, draft)).filter(t => t.affiliated)
  const teamNames = new Map(teams.map(t => [t.teamId, t.name]))
  const picks = active.filter(p => teamNames.has(p.team_id))
  if (mode === 'publish' && active.length !== picks.length)
    throw conflict(
      'A picked team has left this season. Review its picks before publishing.'
    )
  await lockPlayerEdits(trx)
  await lockTeams(
    trx,
    teams.map(t => t.teamId)
  )
  const persons = await Promise.all(
    picks.map(async p => await personOf(trx, p.player_id))
  )
  await lockKeys(
    trx,
    persons.map(p => playerAddKey(p.userId))
  )
  if (
    mode === 'publish' &&
    new Set(persons.map(p => p.userId)).size !== persons.length
  )
    throw conflict(
      'Two drafted players have merged. Review the picks before publishing.'
    )
  const names = await shortNamesOf(
    trx,
    persons.map(p => p.userId),
    { reader: readerOf(actor), readsFull: adminReadsInFull }
  )
  if (mode === 'publish') {
    // Accounts merged since they were picked, or picks made before a
    // season's drafts shared its players: one person is placed once.
    const elsewhere = await pickedInSeason(
      trx,
      draft.season_id,
      persons.map(p => p.userId),
      draft.id
    )
    const [twice] = elsewhere
    if (twice != null)
      throw conflict(
        `${names.get(twice[0]) ?? 'A drafted player'} is also picked in ${twice[1].name}. Undo one of the picks before publishing.`
      )
  }
  const samePlacement = new Map<string, string[]>()
  for (const [i, pick] of picks.entries()) {
    const key = JSON.stringify([persons[i].userId, pick.team_id])
    const group = samePlacement.get(key) ?? []
    group.push(pick.id)
    samePlacement.set(key, group)
  }
  const rows: Row[] = []
  for (const [index, pick] of picks.entries()) {
    const person = persons[index]
    const group = samePlacement.get(
      JSON.stringify([person.userId, pick.team_id])
    )!
    if (mode === 'announce' && pick.id !== group[0]) continue
    const user = await trx
      .selectFrom('users')
      .select(['login_enabled', 'disabled_at', 'deleted_at'])
      .where('id', '=', person.userId)
      .forShare()
      .executeTakeFirstOrThrow()
    if (user.disabled_at != null || user.deleted_at != null) {
      if (mode === 'announce') continue
      throw conflict('A drafted player is no longer active.')
    }
    const memberships = await trx
      .selectFrom('memberships')
      .select('team_id')
      .where('user_id', 'in', person.userIds)
      .where('is_player', '=', true)
      .forShare()
      .execute()
    const playing = memberships.some(m => m.team_id === pick.team_id)
    if (mode === 'announce' && !playing) continue
    let status: Row['status'] = 'existing'
    let newIdentity = false
    if (!playing) {
      if (
        !user.login_enabled &&
        memberships.length === 0 &&
        (await playerAddApprovers(trx, person.userId, pick.team_id)).userIds
          .length === 0 &&
        (await playerAddPolicy(trx, person.userId, pick.team_id)) === 'notice'
      ) {
        newIdentity =
          (await trx
            .selectFrom('league_pool_identities')
            .select('user_id')
            .where('user_id', 'in', person.userIds)
            .where('league_id', '=', draft.league_id)
            .executeTakeFirst()) != null
      }
      const decision = await reviewPlayerAdd(
        trx,
        actor,
        rosterTerms(person.userId, pick.team_id, teamNames.get(pick.team_id)!),
        realClock,
        newIdentity
      )
      if (decision.kind === 'blocked')
        throw conflict('Nobody can approve this roster placement.')
      status = decision.kind === 'approval' ? 'approval' : 'add'
    }
    rows.push({
      pickId: pick.id,
      playerId: person.userId,
      playerName: names.get(person.userId) ?? '',
      teamId: pick.team_id,
      teamName: teamNames.get(pick.team_id)!,
      status,
      newIdentity,
      recipients:
        mode === 'announce'
          ? await family(
              trx,
              actor,
              person.userId,
              person.userIds,
              draft.id,
              group
            )
          : []
    })
  }
  const unpicked = (
    await poolStanding(
      trx,
      draft,
      await poolIds(trx, draft.id),
      active.map(p => p.player_id)
    )
  ).available.size
  // Not how many were not picked: a pick in another draft changes that, and
  // neither the placements nor the recipients.
  const token = createHash('sha256')
    .update(JSON.stringify([draft.id, draft.version, mode, rows]))
    .digest('hex')
  return { version: draft.version, token, unpicked, rows }
}

function rosterTerms(
  userId: string,
  teamId: string,
  teamName: string
): PlayerAddTerms {
  return {
    kind: 'playerAdd',
    mode: 'roster',
    userId,
    teamId,
    teamName,
    jersey: null,
    positions: []
  }
}

async function publish(
  trx: Trx,
  actor: Actor,
  draftId: string,
  rows: Row[]
): Promise<void> {
  for (const row of rows) {
    let outcome: 'existing' | 'added' | 'pending' = 'existing'
    let requestId: string | null = null
    if (row.status !== 'existing') {
      const terms = rosterTerms(row.playerId, row.teamId, row.teamName)
      if (row.newIdentity) {
        // A new league-created identity with no guardian, account or roster yet.
        await applyPlayerAdd(trx, terms)
        outcome = 'added'
      } else {
        const applied = await addByPolicy(trx, actor, terms, realClock)
        if ((applied.kind === 'pending') !== (row.status === 'approval'))
          throw conflict('Roster approval changed. Review placements again.')
        outcome = applied.kind
        requestId = applied.requestId
      }
    }
    await trx
      .insertInto('draft_placements')
      .values({
        draft_id: draftId,
        pick_id: row.pickId,
        outcome,
        request_id: requestId
      })
      .execute()
  }
}

async function announce(
  trx: Trx,
  actor: Actor,
  draftId: string,
  rows: Row[]
): Promise<void> {
  for (const row of rows) {
    for (const recipient of row.recipients) {
      if (recipient.sent) continue
      const eventId = makeId('audit')
      await trx
        .insertInto('draft_announcements')
        .values({
          draft_id: draftId,
          pick_id: row.pickId,
          recipient_id: recipient.id
        })
        .execute()
      await trx
        .insertInto('notification_events')
        .values({
          id: eventId,
          source_type: 'draftPlacement',
          source_id: eventId,
          revision: 1,
          actor_id: actor.userId,
          metadata: {
            title: 'Team placement',
            playerId: row.playerId,
            teamName: row.teamName,
            teamId: row.teamId
          },
          recorded_recipients: [recipient.id]
        })
        .execute()
    }
  }
}

export async function placementAction(
  db: Kysely<Database>,
  actor: Actor,
  leagueId: string,
  id: string,
  mode: Mode,
  confirmation?: Record<string, unknown>
): Promise<PlacementReview | { version: number }> {
  return await atomic(db, async trx => {
    await lockKeysShared(trx, ['creation:parent-graph'])
    const fresh = await currentActor(trx, actor)
    await requireGroupAdmin(trx, fresh, { kind: 'league', id: leagueId })
    const draft = await lockedDraft(trx, leagueId, id, confirmation != null)
    if (confirmation != null) {
      if (
        typeof confirmation.token !== 'string' ||
        !Number.isInteger(confirmation.version)
      )
        throw badRequest('Confirm the reviewed version and token.')
      const receipt = await trx
        .selectFrom('draft_confirmations')
        .select('version')
        .where('draft_id', '=', id)
        .where('mode', '=', mode)
        .where('token', '=', confirmation.token)
        .executeTakeFirst()
      if (receipt != null && receipt.version === confirmation.version)
        return { version: draft.version }
      expectedVersion(confirmation.version, draft.version)
    }
    if (draft.state !== (mode === 'publish' ? 'finished' : 'published'))
      throw conflict(
        mode === 'publish'
          ? 'Finish drafting before publishing.'
          : 'Publish placements before sending announcements.'
      )
    const review = await reviewRows(trx, fresh, draft, mode)
    if (confirmation == null) return review
    if (confirmation.token !== review.token)
      throw conflict('The placements or recipients changed. Review them again.')
    let version = draft.version
    if (mode === 'publish') {
      await publish(trx, fresh, id, review.rows)
      version = (await advanceDraft(trx, draft, 'published')).version
    } else await announce(trx, fresh, id, review.rows)
    await trx
      .insertInto('draft_confirmations')
      .values({
        draft_id: id,
        mode,
        version: review.version,
        token: review.token
      })
      .execute()
    return { version }
  })
}
