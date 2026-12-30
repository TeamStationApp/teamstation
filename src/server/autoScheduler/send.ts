import { type Insertable, type Kysely, sql, type Transaction } from 'kysely'

import { badRequest } from '../../common/errors'
import type { GameRequestTerms } from '../../common/gameApprovals'
import { compareNames } from '../../common/nameOrder'
import type { Actor } from '../auth/sessions'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import { withRolesRead } from '../db/readOnce'
import { runsOf } from '../db/runs'
import { isOpenSideTeam, isTbdPlaceholder } from '../games/namedSides'
import { type Clock, realClock } from '../groups/requests'
import { schedulingRecipients } from '../groups/rights'
import { frozenNamesOf } from '../notifications/requestInformation'
import { senderName, sentNotice } from '../schedule/gameApprovals'
import { noteProposalScheduleScopes } from '../schedule/supersedeGameRequests'
import { divisionRows } from '../scheduler/setup'
import { type Notice, recordNotices } from '../venues/venueNotices'
import { lockLeaguesForWrite } from './previews'
import { markSchedulesChanged } from './scheduleChanges'

type Db = Kysely<Database>
interface TeamDivisionSummary {
  team_id: string
  team_name: string
  division_id: string
  division_name: string
  games: number
  awaiting: number
  practices: number
  first_day: string | null
  last_day: string | null
  /** The other teams of the division in one of its practice slots, by name. */
  shared_with: string[] | null
}

/**
 * Each participant's current numbers, including the zeroes of an emptied
 * division. A crossover's away team counts it in its own division, whichever
 * league filed it, once its home division has been sent: until then the
 * proposal is held, and nobody is told of it.
 */
async function summaries(
  db: Db,
  ids: string[],
  now: Date
): Promise<TeamDivisionSummary[]> {
  const result = await sql<TeamDivisionSummary>`
    with pending as (
      select distinct on (logical_id)
        coalesce(r.game_id, r.terms->>'gameId', r.terms->>'proposedGameId', r.id) as logical_id,
        s.id as division_id, r.terms->>'crossDivisionId' as cross_division_id,
        r.terms->'game' as game, s.timezone
      from group_requests r
      join divisions s on s.id = r.terms->'game'->>'divisionId'
      where (s.id = any(${ids}::text[]) or r.terms->>'crossDivisionId' = any(${ids}::text[]))
        and r.kind = 'game' and r.status = 'pending' and not r.held
        and r.expires_at > ${now}
      order by logical_id, r.sent_at desc, r.id desc
    ), calendar as (
      select side.division_id, side.team_id,
        (g.start_at at time zone coalesce(g.timezone, s.timezone, 'UTC'))::date as day,
        'game' as kind
      from games g
      join divisions s on s.id = g.division_id
      cross join lateral (values (g.home_team_id, g.division_id),
        (g.away_team_id, coalesce(g.cross_division_id, g.division_id))
      ) side(team_id, division_id)
      where (g.division_id = any(${ids}::text[]) or g.cross_division_id = any(${ids}::text[]))
        and side.division_id = any(${ids}::text[]) and g.status <> 'cancelled'
        and not exists (select 1 from pending p where p.logical_id = g.id and p.game->>'status' <> 'cancelled')

      union all
      select side.division_id, side.team_id,
        ((p.game->>'startAt')::timestamptz at time zone
          coalesce(p.game->>'timezone', p.timezone, 'UTC'))::date,
        'awaiting'
      from pending p
      cross join lateral (values
        (p.game->>'homeTeamId', p.division_id),
        (p.game->>'awayTeamId', coalesce(p.cross_division_id, p.division_id))
      ) side(team_id, division_id)
      where p.game->>'status' <> 'cancelled' and side.division_id = any(${ids}::text[])

      union all
      select side.division_id, side.team_id, null::date, 'cancellation'
      from pending p
      join games g on g.id = p.logical_id and g.status <> 'cancelled' and g.division_id = p.division_id
      cross join lateral (values (g.home_team_id, g.division_id),
        (g.away_team_id, coalesce(g.cross_division_id, g.division_id))
      ) side(team_id, division_id)
      where p.game->>'status' = 'cancelled' and side.division_id = any(${ids}::text[])

      union all
      select e.division_id, e.team_id, (e.start_at at time zone e.timezone)::date, 'practice'
      from team_events e
      where e.division_id = any(${ids}::text[]) and e.event_type = 'practice' and e.status = 'scheduled'
    ), members as (
      select division_id, team_id from division_teams
      where active and division_id = any(${ids}::text[])
      union
      select p.division_id, p.team_id from division_team_parents p
      join teams t on t.id = p.team_id and t.merged_into is null
        and not ${isOpenSideTeam('t')}
      where p.division_id = any(${ids}::text[])
      union
      select division_id, team_id from pending_schedule_summary_teams
      where division_id = any(${ids}::text[])
      union
      select division_id, team_id from calendar
    ), shared as (
      -- The other teams of the division holding one of a team's practice
      -- slots: a practice of the division at the same field and start.
      select pair.division_id, pair.team_id,
        array_agg(t.name order by t.name, t.id) as shared_with
      from (
        select distinct e.division_id, e.team_id, o.team_id as other_id
        from team_events e
        join team_events o on o.field_id = e.field_id and o.start_at = e.start_at
          and o.division_id = e.division_id and o.team_id <> e.team_id
          and o.event_type = 'practice' and o.status = 'scheduled'
        where e.division_id = any(${ids}::text[]) and e.event_type = 'practice'
          and e.status = 'scheduled' and e.field_id is not null
      ) pair
      join teams t on t.id = pair.other_id
      group by pair.division_id, pair.team_id
    )
    select m.team_id, t.name as team_name, m.division_id, s.name as division_name,
      count(*) filter (where c.kind in ('game', 'awaiting'))::int as games,
      count(*) filter (where c.kind in ('awaiting','cancellation'))::int as awaiting,
      count(*) filter (where c.kind = 'practice')::int as practices,
      min(c.day)::text as first_day, max(c.day)::text as last_day,
      sh.shared_with
    from members m
    join teams t on t.id = m.team_id
    join divisions s on s.id = m.division_id
    left join shared sh on sh.team_id = m.team_id and sh.division_id = m.division_id
    left join calendar c on c.team_id = m.team_id and c.division_id = m.division_id
    where not ${isTbdPlaceholder('t')}
    group by m.team_id, t.name, m.division_id, s.name, sh.shared_with
    order by t.name, m.team_id, m.division_id
  `.execute(db)
  return result.rows
}
const dayLabel = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC',
  month: 'short',
  day: 'numeric'
})
function describeSummary(row: TeamDivisionSummary): string {
  const waiting =
    row.awaiting === 0 ? '' : ` (${row.awaiting} awaiting approval)`
  const dates =
    row.first_day == null || row.last_day == null
      ? ''
      : ', ' +
        [...new Set([row.first_day, row.last_day])]
          .map(d => dayLabel.format(new Date(d + 'T12:00:00Z')))
          .join(' – ')
  const shared =
    row.shared_with == null || row.shared_with.length === 0
      ? ''
      : ` (shared with ${row.shared_with.join(', ')})`
  return `${row.division_name}: ${row.games} game${row.games === 1 ? '' : 's'}${waiting}, ${row.practices} practice${row.practices === 1 ? '' : 's'}${shared}${dates}`
}
/**
 * Lets the divisions' held proposals go to those who approve them. A
 * crossover's visitors count it from now on (`summaries`): their division has
 * a change to send, unless it is sent here as well.
 */
async function release(
  trx: Transaction<Database>,
  ids: string[],
  now: Date
): Promise<number> {
  const rows = await trx
    .updateTable('group_requests')
    .set({
      held: false,
      sent_at: now,
      expires_at: new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000)
    })
    .where('kind', '=', 'game')
    .where('status', '=', 'pending')
    .where('held', '=', true)
    .where('sender_scope_type', '=', 'division')
    .where('sender_scope_id', 'in', ids)
    .returningAll()
    .execute()
  await markSchedulesChanged(
    trx,
    rows.flatMap(row => {
      const { crossDivisionId } = row.terms as GameRequestTerms
      return crossDivisionId == null || ids.includes(crossDivisionId)
        ? []
        : [crossDivisionId]
    }),
    now
  )
  await withRolesRead(trx, async () => {
    const notices: Array<Insertable<Database['notification_events']>> = []
    for (const row of rows) {
      noteProposalScheduleScopes(trx, row.terms as GameRequestTerms)
      const name = await senderName(trx, {
        kind: 'division',
        id: row.sender_scope_id!
      })
      const notice = sentNotice({ userId: row.sender_id }, row.id, name, now)
      notices.push({
        ...notice,
        metadata: {
          ...(notice.metadata as object),
          frozen: await frozenNamesOf(trx, row)
        }
      })
    }
    for (const run of runsOf(notices))
      await trx.insertInto('notification_events').values(run).execute()
  })
  return rows.length
}

/** Tell each team's scheduling staff once, combining its selected divisions. */
async function noticeTeams(
  trx: Transaction<Database>,
  actor: Actor,
  ids: string[],
  now: Date
): Promise<number> {
  const teams = new Map<string, TeamDivisionSummary[]>()
  for (const row of await summaries(trx, ids, now)) {
    const records = teams.get(row.team_id)
    if (records === undefined) teams.set(row.team_id, [row])
    else records.push(row)
  }
  return await withRolesRead(trx, async () => {
    const notices: Notice[] = []
    for (const [teamId, rows] of teams) {
      const recipients = await schedulingRecipients(trx, [
        { kind: 'team', id: teamId }
      ])
      if (recipients.length === 0) continue
      notices.push({
        type: 'schedulePublished',
        actorId: actor.userId,
        recipients,
        title: 'Schedule for ' + rows[0].team_name,
        description: rows
          .toSorted((a, b) => compareNames(a.division_name, b.division_name))
          .map(describeSummary)
          .join('\n'),
        metadata: {
          teamId,
          ...(rows.length === 1 ? { divisionId: rows[0].division_id } : {})
        }
      })
    }
    await recordNotices(trx, notices)
    return notices.length
  })
}

/**
 * Sends the divisions' summaries and releases their waiting approvals: a
 * league's own, or with `runLeagueIds` also those of the leagues scheduled
 * with it. The person administers every league whose divisions are sent.
 */
export async function sendSchedules(
  db: Db,
  actor: Actor,
  leagueId: string,
  divisionIds: string[],
  clock: Clock = realClock,
  runLeagueIds: readonly string[] = []
): Promise<{ teams: number; released: number }> {
  return await atomic(db, async trx => {
    const ids = [...new Set(divisionIds)].sort()
    // Which of the run's leagues to lock, read before the lock; the
    // divisions are read again under it.
    const named = new Set(
      runLeagueIds.length === 0
        ? []
        : (await divisionRows(trx, ids)).map(division => division.league_id)
    )
    const leagueIds = [leagueId, ...runLeagueIds.filter(id => named.has(id))]
    await lockLeaguesForWrite(trx, actor, leagueIds)
    const divisions = await divisionRows(trx, ids)
    const sending = new Set<string | null>(leagueIds)
    if (
      ids.length === 0 ||
      divisions.length !== ids.length ||
      divisions.some(division => !sending.has(division.league_id))
    )
      throw badRequest(
        runLeagueIds.length === 0
          ? 'Choose divisions of this league'
          : 'Choose divisions of this run.'
      )
    const now = clock.now()
    const released = await release(trx, ids, now)
    const teams = await noticeTeams(trx, actor, ids, now)
    await trx
      .deleteFrom('pending_schedule_summary_teams')
      .where('division_id', 'in', ids)
      .execute()
    for (const run of runsOf(ids))
      await trx
        .insertInto('division_schedule_sends')
        .values(
          run.map(divisionId => ({ division_id: divisionId, sent_at: now }))
        )
        .onConflict(oc =>
          oc.column('division_id').doUpdateSet({ sent_at: now })
        )
        .execute()
    return { teams, released }
  })
}
