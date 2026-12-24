import type { Kysely, Selectable, Transaction } from 'kysely'

import { badRequest, conflict, forbidden, notFound } from '../../common/errors'
import {
  type DraftState,
  type DraftTeam,
  teamOnTurn
} from '../../common/leagueDrafts'
import type { SeasonRef } from '../../common/seasons'
import { lockPlayerEdits } from '../admin/people'
import { expectedVersion } from '../assessments/access'
import { draftTeamEligible } from '../assessments/candidates'
import type { Actor } from '../auth/sessions'
import { lockKeysShared } from '../db/advisoryLocks'
import { anyOf } from '../db/anyOf'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import { currentActor, requireGroupAdmin } from '../groups/rights'
import {
  inSeason,
  lockSeasonPicks,
  passClaim,
  pickedInSeason
} from '../seasons/players'
import { activeHeadCoaches } from '../teams/teamHeadCoach'
import { survivorsOf } from '../users/survivors'

export type DraftRow = Selectable<Database['league_drafts']>

/** The draft as it stands, holding nobody up: for a read that writes nothing. */
export async function readDraft(
  db: Kysely<Database>,
  leagueId: string,
  id: string
): Promise<DraftRow> {
  const record = await db
    .selectFrom('league_drafts')
    .selectAll()
    .where('league_id', '=', leagueId)
    .where('id', '=', id)
    .executeTakeFirst()
  if (record == null) throw notFound()
  return record
}

export async function lockedDraft(
  trx: Transaction<Database>,
  leagueId: string,
  id: string,
  write = false
): Promise<DraftRow> {
  const query = trx
    .selectFrom('league_drafts')
    .selectAll()
    .where('league_id', '=', leagueId)
    .where('id', '=', id)
  const record = await (
    write ? query.forUpdate() : query.forShare()
  ).executeTakeFirst()
  if (record == null) throw notFound()
  return record
}

export async function draftTeams(
  trx: Kysely<Database>,
  draft: DraftRow,
  lockManagers = false
): Promise<Array<DraftTeam & { affiliated: boolean }>> {
  const rows = await trx
    .selectFrom('draft_teams as dt')
    .innerJoin('teams as t', 't.id', 'dt.team_id')
    .select(['dt.team_id as teamId', 't.name', 'dt.allow_proxy as allowProxy'])
    .where('dt.draft_id', '=', draft.id)
    .orderBy('dt.position')
    .execute()
  if (rows.length === 0) return []
  const eligible = new Set(
    (
      await trx
        .selectFrom('teams')
        .select('id')
        .where('id', '=', anyOf(rows.map(t => t.teamId)))
        .where(draftTeamEligible(draft.league_id, draft.season_id))
        .execute()
    ).map(t => t.id)
  )
  if (lockManagers) {
    // A revocation must serialize with the accepted pick of the grant holder.
    await trx
      .selectFrom('scope_roles')
      .select('id')
      .where('scope_type', '=', 'team')
      .where(
        'scope_id',
        'in',
        rows.map(t => t.teamId)
      )
      .where('is_head_coach', '=', true)
      .orderBy('id')
      .forShare()
      .execute()
  }
  const managers = await activeHeadCoaches(trx, [...eligible])
  return rows.map(team => {
    const manager = managers.get(team.teamId)
    return {
      ...team,
      affiliated: eligible.has(team.teamId),
      name: eligible.has(team.teamId) ? team.name : 'Unavailable team',
      managerId: manager?.userId ?? null,
      managerName: manager?.name ?? null
    }
  })
}

function requireAffiliated(
  teams: ReadonlyArray<{ affiliated: boolean }>
): void {
  if (teams.some(t => !t.affiliated))
    throw conflict(
      'A participating team has left this season. Review the team order.'
    )
}

export async function poolIds(
  trx: Transaction<Database>,
  id: string
): Promise<string[]> {
  const rows = await trx
    .selectFrom('draft_players')
    .select('user_id')
    .where('draft_id', '=', id)
    .orderBy('user_id')
    .execute()
  return rows.map(row => row.user_id)
}

/** The persisted row used for a person's picks, including pools containing only a predecessor. */
export function representativeRows(
  survivors: Map<string, string>
): Map<string, string> {
  const rows = new Map<string, string>()
  for (const [id, person] of survivors) {
    if (!rows.has(person) || id === person) rows.set(person, id)
  }
  return new Map([...survivors].map(([id, person]) => [id, rows.get(person)!]))
}

/** Who of a draft's pool can be picked, and why the others cannot, by pool row. */
export interface PoolStanding {
  /**
   * One row a person, the survivor's own where there is one: open accounts,
   * still in the draft's season, picked neither here nor in another draft of
   * it.
   */
  available: Set<string>
  /** The season's other draft they stand picked in. */
  pickedIn: Map<string, SeasonRef>
  /** In the season no longer: off its teams, or taken out of it. */
  left: Set<string>
}

export async function poolStanding(
  trx: Transaction<Database>,
  draft: Pick<DraftRow, 'id' | 'season_id'>,
  pool: string[],
  picked: string[],
  reserve = false
): Promise<PoolStanding> {
  await lockPlayerEdits(trx)
  const survivors = await survivorsOf(trx, pool)
  const query = trx
    .selectFrom('users')
    .select('id')
    .where('id', '=', anyOf([...new Set(survivors.values())]))
    .where('disabled_at', 'is', null)
    .where('deleted_at', 'is', null)
    .orderBy('id')
  const live = new Set(
    (await (reserve ? query.forShare() : query).execute()).map(row => row.id)
  )
  for (const id of picked) live.delete(survivors.get(id)!)
  const elsewhere = await pickedInSeason(trx, draft.season_id, pool, draft.id)
  const present = await inSeason(trx, draft.season_id, pool)
  const standing: PoolStanding = {
    available: new Set(),
    pickedIn: new Map(),
    left: new Set()
  }
  for (const [id, row] of representativeRows(survivors)) {
    if (!live.has(survivors.get(id)!)) continue
    const other = elsewhere.get(id)
    if (other != null) standing.pickedIn.set(row, other)
    else if (!present.has(id)) standing.left.add(row)
    else standing.available.add(row)
  }
  return standing
}

export async function activePicks(
  trx: Transaction<Database>,
  id: string
): Promise<Array<Selectable<Database['draft_picks']>>> {
  return await trx
    .selectFrom('draft_picks')
    .selectAll()
    .where('draft_id', '=', id)
    .where('undone_at', 'is', null)
    .orderBy('turn')
    .execute()
}

export async function advanceDraft(
  trx: Transaction<Database>,
  draft: DraftRow,
  state: DraftState
): Promise<{ version: number; state: DraftState }> {
  const version = draft.version + 1
  await trx
    .updateTable('league_drafts')
    .set({ version, state })
    .where('id', '=', draft.id)
    .execute()
  return { version, state }
}

export async function changeDraftState(
  db: Kysely<Database>,
  actor: Actor,
  leagueId: string,
  id: string,
  data: Record<string, unknown>
): Promise<{ version: number; state: DraftState }> {
  return await atomic(db, async trx => {
    await lockKeysShared(trx, ['creation:parent-graph'])
    await requireGroupAdmin(trx, actor, { kind: 'league', id: leagueId })
    const draft = await lockedDraft(trx, leagueId, id, true)
    expectedVersion(data.version, draft.version)
    switch (data.action) {
      case 'start': {
        if (draft.state !== 'setup')
          throw conflict('Only a setup draft can start')
        const teams = await draftTeams(trx, draft, true)
        requireAffiliated(teams)
        if (
          teams.length === 0 ||
          (await poolStanding(trx, draft, await poolIds(trx, id), [], true))
            .available.size === 0
        )
          throw conflict('Add at least one team and one available player')
        if (teams.some(t => t.managerId == null && !t.allowProxy))
          throw conflict(
            'Assign a Manager/Head Coach or choose an admin proxy for each team'
          )
        return await advanceDraft(trx, draft, 'live')
      }
      case 'pause':
        if (draft.state !== 'live')
          throw conflict('Only a running draft can pause')
        return await advanceDraft(trx, draft, 'paused')
      case 'resume':
        if (draft.state !== 'paused')
          throw conflict('Only a paused draft can resume')
        return await advanceDraft(trx, draft, 'live')
      case 'finish':
        if (draft.state !== 'live' && draft.state !== 'paused')
          throw conflict('Start this draft before finishing it')
        return await advanceDraft(trx, draft, 'finished')
      case 'undo': {
        if (!['live', 'paused', 'finished'].includes(draft.state))
          throw conflict('Picks cannot be undone in this draft state')
        const picks = await activePicks(trx, id)
        const latest = picks.at(-1)
        if (latest == null || latest.id !== data.pickId)
          throw conflict('Only the latest accepted pick can be undone')
        await lockSeasonPicks(trx, draft.season_id)
        await lockPlayerEdits(trx)
        await trx
          .updateTable('draft_picks')
          .set({
            undone_at: new Date(),
            undone_by: actor.userId,
            season_id: null
          })
          .where('draft_id', '=', id)
          .where('id', '=', latest.id)
          .execute()
        await passClaim(trx, draft.season_id, latest.player_id)
        return await advanceDraft(
          trx,
          draft,
          draft.state === 'finished' ? 'paused' : draft.state
        )
      }
      default:
        throw badRequest('Unknown draft action')
    }
  })
}

export async function confirmPick(
  db: Kysely<Database>,
  actor: Actor,
  leagueId: string,
  id: string,
  data: Record<string, unknown>
): Promise<{ version: number; state: DraftState }> {
  if (
    typeof data.pickId !== 'string' ||
    !/^[a-zA-Z0-9_-]{1,100}$/.test(data.pickId) ||
    typeof data.playerId !== 'string' ||
    typeof data.teamId !== 'string' ||
    (data.proxy != null && typeof data.proxy !== 'boolean')
  )
    throw badRequest(
      'Send a pick ID, player and team for the turn being confirmed'
    )
  const { pickId, playerId, teamId } = data
  const proxy = data.proxy === true
  return await atomic(db, async trx => {
    await lockKeysShared(trx, ['creation:parent-graph'])
    const draft = await lockedDraft(trx, leagueId, id, true)
    await currentActor(trx, actor)
    const teams = await draftTeams(trx, draft, true)
    if (proxy) {
      await requireGroupAdmin(trx, actor, { kind: 'league', id: leagueId })
    } else if (
      !teams.some(
        team => team.teamId === teamId && team.managerId === actor.userId
      )
    ) {
      throw forbidden(
        'The designated Manager/Head Coach confirms this team’s pick'
      )
    }
    requireAffiliated(teams)
    const retry = await trx
      .selectFrom('draft_picks')
      .selectAll()
      .where('draft_id', '=', id)
      .where('id', '=', pickId)
      .executeTakeFirst()
    if (retry != null) {
      if (
        retry.actor_id !== actor.userId ||
        retry.team_id !== teamId ||
        retry.player_id !== playerId ||
        retry.proxy !== proxy ||
        retry.undone_at != null
      )
        throw conflict('Pick ID already used')
      return { version: draft.version, state: draft.state }
    }
    expectedVersion(data.version, draft.version)
    if (draft.state !== 'live')
      throw conflict('The draft is not accepting picks')
    const picks = await activePicks(trx, id)
    if (teamOnTurn(teams, picks.length, draft.pick_order)?.teamId !== teamId)
      throw conflict('It is another team’s turn')
    const pool = await poolIds(trx, id)
    await lockSeasonPicks(trx, draft.season_id)
    const { available, pickedIn, left } = await poolStanding(
      trx,
      draft,
      pool,
      picks.map(p => p.player_id),
      true
    )
    if (!available.has(playerId)) {
      const other = pickedIn.get(playerId)
      throw conflict(
        other != null
          ? `Picked in ${other.name}`
          : left.has(playerId)
            ? 'No longer in this season'
            : 'This player is unavailable'
      )
    }
    await trx
      .insertInto('draft_picks')
      .values({
        draft_id: id,
        season_id: draft.season_id,
        id: pickId,
        team_id: teamId,
        player_id: playerId,
        turn: picks.length + 1,
        actor_id: actor.userId,
        proxy
      })
      .execute()
    return await advanceDraft(
      trx,
      draft,
      available.size === 1 ? 'finished' : 'live'
    )
  })
}
