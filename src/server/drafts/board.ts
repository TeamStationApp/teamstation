import type { Kysely, Transaction } from 'kysely'

import {
  type DraftMetricMapping,
  type DraftRatings,
  draftRatings
} from '../../common/draftRatings'
import { notFound } from '../../common/errors'
import {
  type DraftBoard,
  type DraftSummary,
  teamOnTurn
} from '../../common/leagueDrafts'
import { readDraftSource } from '../assessments/results'
import type { Actor } from '../auth/sessions'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import { canAdminister } from '../groups/rights'
import { shortNamesOf } from '../users/nameBook'
import { readerOf } from '../users/readerNames'
import {
  availablePoolIds,
  type DraftRow,
  draftTeams,
  lockedDraft
} from './turns'

function summary(draft: DraftRow): DraftSummary {
  return {
    id: draft.id,
    leagueId: draft.league_id,
    seasonId: draft.season_id,
    name: draft.name,
    state: draft.state,
    version: draft.version
  }
}

export async function listDrafts(
  db: Kysely<Database>,
  actor: Actor,
  leagueId: string
): Promise<{ canAdmin: boolean; drafts: DraftSummary[] }> {
  return await atomic(db, async trx => {
    const canAdmin = await canAdminister(trx, actor, {
      kind: 'league',
      id: leagueId
    })
    const records = await trx
      .selectFrom('league_drafts')
      .selectAll()
      .where('league_id', '=', leagueId)
      .orderBy('created_at', 'desc')
      .orderBy('id')
      .execute()
    const drafts: DraftSummary[] = []
    for (const record of records) {
      if (
        canAdmin ||
        (await draftTeams(trx, record.id)).some(
          team => team.managerId === actor.userId
        )
      )
        drafts.push(summary(record))
    }
    if (!canAdmin && drafts.length === 0) throw notFound()
    return { canAdmin, drafts }
  })
}

export async function projectPool(
  trx: Transaction<Database>,
  actor: Actor,
  draft: DraftRow,
  mappings: DraftMetricMapping[] = draft.mappings
): Promise<DraftRatings> {
  const ids = await trx
    .selectFrom('draft_players')
    .select('user_id')
    .where('draft_id', '=', draft.id)
    .orderBy('user_id')
    .execute()
  const names = await shortNamesOf(
    trx,
    ids.map(row => row.user_id),
    { reader: readerOf(actor) }
  )
  const pool = ids.map(({ user_id: userId }) => ({
    userId,
    name: names.get(userId) ?? ''
  }))
  const links = await trx
    .selectFrom('draft_player_sources')
    .select(['assessment_id', 'user_id'])
    .where('draft_id', '=', draft.id)
    .orderBy('assessment_id')
    .orderBy('user_id')
    .execute()
  const bySource = new Map<string, string[]>()
  for (const row of links) {
    const players = bySource.get(row.assessment_id) ?? []
    players.push(row.user_id)
    bySource.set(row.assessment_id, players)
  }
  const sources = []
  for (const [id, importedPlayerIds] of bySource) {
    const current = await readDraftSource(
      trx,
      actor,
      draft.league_id,
      id,
      importedPlayerIds
    )
    sources.push({ ...current, importedPlayerIds })
  }
  return draftRatings(pool, sources, mappings)
}

export async function readDraftBoard(
  db: Kysely<Database>,
  actor: Actor,
  leagueId: string,
  id: string
): Promise<DraftBoard> {
  return await atomic(db, async trx => {
    const draft = await lockedDraft(trx, leagueId, id)
    const canAdmin = await canAdminister(trx, actor, {
      kind: 'league',
      id: leagueId
    })
    const teams = await draftTeams(trx, id)
    if (!canAdmin && !teams.some(team => team.managerId === actor.userId))
      throw notFound()
    const pool = await projectPool(trx, actor, draft)
    const history = await trx
      .selectFrom('draft_picks')
      .selectAll()
      .where('draft_id', '=', id)
      .orderBy('created_at')
      .orderBy('turn')
      .execute()
    const picks = history.map(p => ({
      id: p.id,
      teamId: p.team_id,
      playerId: p.player_id,
      turn: p.turn,
      actorId: p.actor_id,
      proxy: p.proxy,
      at: p.created_at.toISOString(),
      undoneAt: p.undone_at?.toISOString() ?? null,
      undoneBy: p.undone_by
    }))
    const ids = pool.players.map(p => p.userId)
    const pickedIds = new Set(
      picks.filter(p => p.undoneAt == null).map(p => p.playerId)
    )
    const available = await availablePoolIds(trx, ids, [...pickedIds])
    const unavailablePlayerIds = ids.filter(
      id => !available.has(id) && !pickedIds.has(id)
    )
    const season = await trx
      .selectFrom('seasons')
      .select('name')
      .where('id', '=', draft.season_id)
      .executeTakeFirstOrThrow()
    const nextTeamId = ['published', 'finished'].includes(draft.state)
      ? null
      : (teamOnTurn(teams, picks.filter(p => p.undoneAt == null).length)
          ?.teamId ?? null)
    return {
      ...summary(draft),
      ...pool,
      unavailablePlayerIds,
      canAdmin,
      seasonName: season.name,
      teams,
      picks,
      nextTeamId,
      mappings: draft.mappings
    }
  })
}
