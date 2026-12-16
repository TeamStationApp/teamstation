import { type Kysely, type RawBuilder, sql } from 'kysely'

import { conflict } from '../../common/errors'
import type { GameRulesForGame } from '../../common/gameRules/forGame'
import {
  mostRestrictive,
  type PlayerNamePrivacy
} from '../../common/playerNamePrivacy'
import { hierarchyReady, settledTeams } from '../access'
import { lockKeys, teamKey } from '../db/advisoryLocks'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import {
  holdingEventChildren,
  rebuildEventChildren
} from '../events/eventChildren'
import { writeLockedRules } from '../gameRules/lock'
import { readLock } from '../gameRules/lockedRules'
import { noteUnlockedGamesBelow } from '../gameRules/unlockedGames'
import { recordNamesTeam, retargetGameTeams } from '../games/retargetTeams'
import { requireAdministrator } from '../groups/adminGuard'
import { freeLabel, namesOnSide } from '../groups/noticePolicy'
import { teamFormats } from '../groups/playerNamePrivacy'
import { mergeParents } from '../groups/teamMerge'
import { withDivisionConflict } from '../seasons/divisionConflict'
import { notifyLiveGamesRenamed } from '../socket/gameChanges'
import { noteScopeChange } from '../socket/syncRevision'
import { requestGamesStats } from '../statsBuilder/request'
import { refreshFieldWarnings } from '../venues/fieldWarnings'
import { onePerson } from './people'

/**
 * Joining two rows that are one real team.
 *
 * A scorekeeping service gives every club its own account and each club types
 * its opponents in by hand, so a team exists once as itself and again inside
 * every opponent's account under whatever name they used. `Alta Hawks` and `NP5
 * Houser` are the same children.
 *
 * The important part is not the duplicate name, it is that **the two copies
 * hold different halves of the same game**. The club that kept score has the
 * plays; the club that filmed it has the video. Merging the teams is what lets
 * one game row have both.
 *
 * Identity is never inferred. Two teams playing at the same minute are usually
 * two different fixtures in the same league, and guessing would silently join
 * unrelated games. The caller names the pair.
 */

export interface MergeTeamsInput {
  /** The duplicate, usually the `external` one. */
  fromTeamId: string
  /** The team it really is. */
  intoTeamId: string
  /** Nothing is written unless this is true. */
  apply?: boolean
}

export interface MergedFixture {
  startAt: string
  /** The game that survives, because it knows the most. */
  keptGameId: string
  keptEvents: number
  /** The game folded into it. */
  retiredGameId: string
  retiredEvents: number
  /** How the two disagreed about who was at home, when they did. */
  orientationDiffers: boolean
  videosMoved: number
  externalIdsMoved: number
}

export interface MergeTeamsReport {
  fromTeamName: string
  intoTeamName: string
  applied: boolean
  /** Rows repointed at the surviving team, by table. */
  repointed: Record<string, number>
  fixtures: MergedFixture[]
  /** Events discarded with a retired game. Non-zero deserves a look. */
  eventsDiscarded: number
}

interface GameRow {
  id: string
  division_id: string | null
  home_team_id: string
  away_team_id: string
  start_at: Date
  events: number
}

/**
 * The same fixture, however the two clubs wrote it down.
 *
 * Same division, same minute, same two teams — **as an unordered pair**, because
 * the two accounts routinely disagree about who was at home. On 2026-05-20 one
 * said Hawks away at Bay Widows and the other said Bay Widows away at NP5
 * Houser, which is the same game seen from two dugouts.
 */
function fixtureKey(game: GameRow): string {
  const pair = [game.home_team_id, game.away_team_id].sort().join('|')
  return `${game.division_id ?? ''}|${game.start_at.toISOString()}|${pair}`
}

/**
 * Merges the source team's exhibition flags into the kept team's, division by
 * division. Where both take part (a `division_teams` or `division_team_parents`
 * row), the kept team is an exhibition team only if both were, so it stays a
 * participant if either side was one; a missing flag row reads as not an
 * exhibition team. Where the kept team does not take part, the source's
 * flag moves to it. Where only the kept team takes part, its flag stays.
 */
async function mergeDivisionFlags(
  trx: Kysely<Database>,
  fromTeamId: string,
  intoTeamId: string
): Promise<void> {
  const takesPart = (teamId: string): RawBuilder<unknown> =>
    sql`select division_id from division_teams where team_id = ${teamId}
      union select division_id from division_team_parents where team_id = ${teamId}`
  await sql`with both_part as (
      (${takesPart(fromTeamId)}) intersect (${takesPart(intoTeamId)})
    )
    insert into division_team_flags (division_id, team_id, exhibition)
    select b.division_id, ${intoTeamId},
      coalesce(t.exhibition, false) and coalesce(s.exhibition, false)
    from both_part b
    left join division_team_flags t on t.division_id = b.division_id and t.team_id = ${intoTeamId}
    left join division_team_flags s on s.division_id = b.division_id and s.team_id = ${fromTeamId}
    where t.division_id is not null or s.division_id is not null
    on conflict (division_id, team_id) do update set exhibition = excluded.exhibition`.execute(
    trx
  )
  await sql`insert into division_team_flags (division_id, team_id, exhibition)
    select s.division_id, ${intoTeamId}, s.exhibition from division_team_flags s
    where s.team_id = ${fromTeamId}
      and s.division_id not in (${takesPart(intoTeamId)})
    on conflict (division_id, team_id) do update set exhibition = excluded.exhibition`.execute(
    trx
  )
  await trx
    .deleteFrom('division_team_flags')
    .where('team_id', '=', fromTeamId)
    .execute()
}

/**
 * Refuses a merge of two teams that play each other: in a game, or in a
 * game the Auto-Scheduler proposed that is still waiting for approval, which
 * becomes one once it is accepted. Each would be left with one team on both
 * sides, and a game keeps its lineups, guests and players left off under its
 * two teams' ids. A proposal declined, withdrawn or expired becomes no game,
 * so it does not stand in the way.
 */
async function refuseGamesBetween(
  db: Kysely<Database>,
  from: { id: string; name: string },
  into: { id: string; name: string }
): Promise<void> {
  const pairs = [
    [from.id, into.id],
    [into.id, from.id]
  ] as const
  const games = await db
    .selectFrom('games')
    .select('id')
    .where(expression =>
      expression.or(
        pairs.map(([home, away]) =>
          expression.and([
            expression('home_team_id', '=', home),
            expression('away_team_id', '=', away)
          ])
        )
      )
    )
    .orderBy('id')
    .execute()
  const proposed = await db
    .selectFrom('schedule_preview_games')
    .innerJoin(
      'group_requests',
      'group_requests.id',
      'schedule_preview_games.request_id'
    )
    .select('group_requests.id as id')
    .where('schedule_preview_games.game_id', 'is', null)
    .where('group_requests.status', '=', 'pending')
    .where('group_requests.expires_at', '>', new Date())
    .where(expression =>
      expression.or(
        pairs.map(([home, away]) =>
          expression.and([
            expression('schedule_preview_games.home_team_id', '=', home),
            expression('schedule_preview_games.away_team_id', '=', away)
          ])
        )
      )
    )
    .orderBy('group_requests.id')
    .execute()
  const named = [
    ...games.map(game => game.id),
    ...proposed.map(request => `proposal ${request.id}`)
  ]
  if (named.length > 0)
    throw new Error(
      `${from.name} and ${into.name} play each other in ${named.join(', ')}; merged, each game would have one team on both sides`
    )
}

/**
 * Refuses a merge that would leave the surviving team in two divisions of
 * one season: it plays in every division either team plays in or is managed
 * by, as the merge below joins their rows. It names one the survivor is in,
 * where there is one.
 */
async function refuseTwoDivisionsOfASeason(
  db: Kysely<Database>,
  fromTeamId: string,
  intoTeamId: string
): Promise<void> {
  const { rows } = await sql<{ name: string }>`
    with held as (
      select division_id, bool_or(team_id = ${intoTeamId}) as survivors
      from (
        select division_id, team_id from division_teams
        where active and team_id in (${fromTeamId}, ${intoTeamId})
        union all
        select division_id, team_id from division_team_parents
        where team_id in (${fromTeamId}, ${intoTeamId})
      ) as every_division
      group by division_id
    )
    select division.name
    from held
    join divisions division on division.id = held.division_id
    where exists (
      select 1 from held other
      join divisions beside on beside.id = other.division_id
      where beside.season_id = division.season_id
        and beside.id <> division.id
    )
    order by held.survivors desc, division.name, division.id
    limit 1`.execute(db)
  const shared = rows.at(0)
  if (shared != null)
    throw conflict(`This team already plays in ${shared.name} this season`)
}

/**
 * A retired fixture's withdrawals onto the game that stays, each on the side
 * of its team and under a placeholder nobody on that side holds there.
 */
async function carryWithdrawals(
  trx: Kysely<Database>,
  retiredGameId: string,
  keptGameId: string
): Promise<void> {
  const carried = await trx
    .selectFrom('game_withdrawn_players')
    .selectAll()
    .where('game_id', '=', retiredGameId)
    .execute()
  if (carried.length === 0) return
  const retired = await trx
    .selectFrom('games')
    .select('home_team_id')
    .where('id', '=', retiredGameId)
    .executeTakeFirstOrThrow()
  const kept = await trx
    .selectFrom('games')
    .innerJoin('teams as home', 'home.id', 'games.home_team_id')
    .innerJoin('teams as away', 'away.id', 'games.away_team_id')
    .select([
      'games.id',
      'games.guests',
      'games.home_team_id',
      'games.away_team_id',
      'home.name as homeName',
      'away.name as awayName'
    ])
    .where('games.id', '=', keptGameId)
    .executeTakeFirstOrThrow()
  const flipped = retired.home_team_id !== kept.home_team_id
  const names = {
    away: await namesOnSide(trx, kept, 'away'),
    home: await namesOnSide(trx, kept, 'home')
  }
  const taken = new Set(
    (
      await trx
        .selectFrom('game_withdrawn_players')
        .select('user_id')
        .where('game_id', '=', keptGameId)
        .execute()
    ).map(row => row.user_id)
  )
  for (const row of carried) {
    if (taken.has(row.user_id)) continue
    const side = flipped === (row.side === 'home') ? 'away' : 'home'
    // A rejection took back the team that goes, not a team they play for.
    const { userIds } = await onePerson(trx, row.user_id)
    if (
      (await settledTeams(trx, userIds)).includes(
        side === 'home' ? kept.home_team_id : kept.away_team_id
      )
    )
      continue
    const label = names[side].has(row.label.toLowerCase())
      ? freeLabel(side === 'home' ? kept.homeName : kept.awayName, names[side])
      : row.label
    names[side].add(label.toLowerCase())
    await trx
      .insertInto('game_withdrawn_players')
      .values({ ...row, game_id: keptGameId, side, label })
      .execute()
  }
}

/**
 * A game's rules with home and away exchanged: each team's home-run limit
 * (and the home one the shared switches carry) and each division, so they
 * stay with their teams on a game whose sides are the other way round.
 */
function mirroredRules(rules: GameRulesForGame): GameRulesForGame {
  return {
    ...rules,
    rules: { ...rules.rules, homeRunLimit: rules.homeRunLimit.away },
    homeRunLimit: {
      home: rules.homeRunLimit.away,
      away: rules.homeRunLimit.home
    },
    divisions: { home: rules.divisions.away, away: rules.divisions.home }
  }
}

/**
 * A retired fixture's official result onto the game that stays, when that
 * game holds none and is not cancelled: final, the same forfeit, each
 * official score on the side of its team, and how a double forfeit counts.
 * A kept game with no lock takes the rules the result was entered under,
 * turned to its own sides; a locked one keeps the rules its plays were
 * folded with and takes only the double forfeit's switch, which folds no
 * play. The kept game's own result wins when both hold one. Its own status
 * until now is the one undoing the result gives back.
 */
async function carryOfficialResult(
  trx: Kysely<Database>,
  retiredGameId: string,
  keptGameId: string
): Promise<void> {
  interface Held {
    home_team_id: string
    status: string
    official_result: 'forfeit' | 'doubleForfeit' | null
    forfeiting_team_id: string | null
    official_home_score: number | null
    official_away_score: number | null
    locked_rules: unknown
    locked_at: Date | null
  }
  const read = async (id: string): Promise<Held> =>
    await trx
      .selectFrom('games')
      .select([
        'home_team_id',
        'status',
        'official_result',
        'forfeiting_team_id',
        'official_home_score',
        'official_away_score',
        'locked_rules',
        'locked_at'
      ])
      .where('id', '=', id)
      .executeTakeFirstOrThrow()
  const retired = await read(retiredGameId)
  if (retired.official_result == null) return
  const kept = await read(keptGameId)
  if (kept.official_result != null || kept.status === 'cancelled') return
  const flipped = retired.home_team_id !== kept.home_team_id
  await trx
    .updateTable('games')
    .set({
      status: 'final',
      status_before_forfeit: kept.status as
        'scheduled' | 'inProgress' | 'final',
      official_result: retired.official_result,
      forfeiting_team_id: retired.forfeiting_team_id,
      official_home_score: flipped
        ? retired.official_away_score
        : retired.official_home_score,
      official_away_score: flipped
        ? retired.official_home_score
        : retired.official_away_score
    })
    .where('id', '=', keptGameId)
    .execute()
  // Read as every reader of the result reads it (`readLock`).
  const carried =
    retired.locked_rules == null ? null : readLock(retired.locked_rules).rules
  if (kept.locked_rules == null && kept.locked_at == null) {
    if (carried != null)
      await writeLockedRules(
        trx,
        keptGameId,
        flipped ? mirroredRules(carried) : carried,
        { unlockedOnly: true }
      )
    return
  }
  if (retired.official_result !== 'doubleForfeit') return
  const counts = carried?.rules.doubleForfeit ?? 'lossForBoth'
  if (readLock(kept.locked_rules).rules.rules.doubleForfeit === counts) return
  await trx
    .updateTable('games')
    .set({
      locked_rules: sql`jsonb_set(locked_rules, '{rules,doubleForfeit}', ${JSON.stringify(counts)}::jsonb)`
    })
    .where('id', '=', keptGameId)
    .execute()
}

export async function mergeTeams(
  db: Kysely<Database>,
  input: MergeTeamsInput
): Promise<MergeTeamsReport> {
  const { fromTeamId, intoTeamId, apply = false } = input
  if (fromTeamId === intoTeamId) {
    throw new Error('A team cannot be merged into itself')
  }

  const teams = await db
    .selectFrom('teams')
    .select(['id', 'name', 'merged_into'])
    .where('id', 'in', [fromTeamId, intoTeamId])
    .execute()
  const from = teams.find(team => team.id === fromTeamId)
  const into = teams.find(team => team.id === intoTeamId)
  if (from == null) throw new Error(`No team ${fromTeamId}`)
  if (into == null) throw new Error(`No team ${intoTeamId}`)
  if (into.merged_into != null) {
    throw new Error(
      `${into.name} has itself been merged into ${into.merged_into}; merge into that instead`
    )
  }

  await refuseGamesBetween(db, from, into)
  await refuseTwoDivisionsOfASeason(db, fromTeamId, intoTeamId)

  const report: MergeTeamsReport = {
    fromTeamName: from.name,
    intoTeamName: into.name,
    applied: apply,
    repointed: {},
    fixtures: [],
    eventsDiscarded: 0
  }
  await mergeParents(db, fromTeamId, intoTeamId)

  // Everything that names a team. A team's record is counted from the games
  // on every read, so it follows them here; the stat lines' team is rewritten
  // by the stats builder, which each moved game is sent to below.
  const references: Array<[string, string]> = [
    ['division_teams', 'team_id'],
    ['division_team_flags', 'team_id'],
    ['memberships', 'team_id'],
    ['team_events', 'team_id'],
    ['games', 'home_team_id'],
    ['games', 'away_team_id'],
    ['games', 'withdrawn_by_team_id'],
    ['games', 'forfeiting_team_id'],
    ['schedule_preview_games', 'home_team_id'],
    ['schedule_preview_games', 'away_team_id'],
    ['events', 'battingTeamId'],
    ['event_players', 'team_id'],
    ['game_plans', 'team_id']
  ]

  for (const [table, column] of references) {
    const counted = await db
      .selectFrom(table as 'games')
      .select(expression => [expression.fn.countAll<string>().as('n')])
      .where(column as 'home_team_id', '=', fromTeamId)
      .executeTakeFirst()
    const n = Number(counted?.n ?? 0)
    if (n > 0) report.repointed[`${table}.${column}`] = n
  }
  // Follows move too, but not by the update below: two rows of one person
  // would collide on the key, so they are copied and the old ones dropped.
  const follows = await db
    .selectFrom('team_follows')
    .select(expression => [expression.fn.countAll<string>().as('n')])
    .where('team_id', '=', fromTeamId)
    .executeTakeFirst()
  const followCount = Number(follows?.n ?? 0)
  if (followCount > 0) report.repointed['team_follows.team_id'] = followCount

  const fixtures = await planFixtures(db, fromTeamId, intoTeamId)
  report.fixtures = fixtures
  report.eventsDiscarded = fixtures.reduce(
    (total, fixture) => total + fixture.retiredEvents,
    0
  )

  if (!apply) return report

  // `atomic`: its last statement tells the screens of both teams and of
  // every game moved, once this transaction commits.
  await atomic(db, async trx => {
    // The two teams' keys, exclusively: their roster and game writers take
    // them shared before any row, so they wait for this merge, and writers
    // of every other team do not.
    await lockKeys(trx, [
      'creation:parent-graph',
      `group:team:${fromTeamId}`,
      `group:team:${intoTeamId}`,
      teamKey(fromTeamId),
      teamKey(intoTeamId)
    ])
    // Both teams' people before any membership, in id order, as the
    // membership allocation trigger (`ts_ensure_gumbo_id`) and the player
    // imports lock them: a writer of another team holding one of them
    // finishes first, and none waits on a membership this merge holds.
    await sql`select id from users where id in (
        select user_id from memberships where team_id in (${fromTeamId}, ${intoTeamId})
      ) order by id for no key update`.execute(trx)
    // Again under the teams' locks: a game between them may have been
    // scheduled since the report.
    await refuseGamesBetween(trx, from, into)
    await refuseTwoDivisionsOfASeason(trx, fromTeamId, intoTeamId)
    // The flags and privacy first, while both teams' divisions still read as
    // they were: `mergeParents` is about to move the source's parent rows.
    await mergeDivisionFlags(trx, fromTeamId, intoTeamId)
    const stricter = await stricterOfTeams(trx, fromTeamId, intoTeamId)
    // Behind the check above, the one-division-per-season trigger.
    await withDivisionConflict(async () => {
      await mergeParents(trx, fromTeamId, intoTeamId, true)
    })
    await keepPrivacy(trx, intoTeamId, stricter)
    // The survivor keeps its own Playing Time Rules. With none of its own it
    // takes the other team's override, which the games moved to it were
    // judged by, rather than falling back to a division's.
    await sql`update teams target set playing_time_rules = source.playing_time_rules
      from teams source
      where target.id = ${intoTeamId} and source.id = ${fromTeamId}
        and target.playing_time_rules is null`.execute(trx)
    // Its Game Rules likewise, whatever its Playing Time Rules: with none of
    // its own it takes the other team's, so the unlocked games moved to it
    // keep resolving the team level they had. Locked games keep theirs.
    const tookGameRules = await sql<{ id: string }>`update teams target
      set game_rules = source.game_rules
      from teams source
      where target.id = ${intoTeamId} and source.id = ${fromTeamId}
        and target.game_rules is null and source.game_rules is not null
      returning target.id`.execute(trx)
    // A player add is the team's: its rejection undoes it there, and the
    // team's next add reads what became of the last.
    // Unless the other team had the person anyway, on any row of theirs, in
    // either direction: the add made nothing there, and rejecting it must not
    // take them off their own team. As a player, it has nothing left to undo;
    // as anything else, it undoes the playing and leaves the row as it was,
    // and follows the row that stays. A row itself held by an open add is no
    // such thing: both adds stand, on the row that stays, and the later of
    // them answers for it as it would on one team.
    await sql`with recursive family(request_id, id) as (
        select id, terms->>'userId' from group_requests
          where kind = 'playerAdd' and status = 'applied'
            and initiating_team_id in (${fromTeamId}, ${intoTeamId})
            and terms->>'mode' = 'roster'
        union
        select f.request_id, related.id from family f
          join users u on u.id = f.id
          join users related
            on related.id = u.merged_into or related.merged_into = u.id
      ),
      held as (
        select distinct on (f.request_id) f.request_id,
            m.id, m.is_player, m.jersey, m.positions, o.terms as open_terms
          from family f
          join group_requests asked on asked.id = f.request_id
          join memberships m on m.user_id = f.id and m.team_id = case
            when asked.initiating_team_id = ${fromTeamId} then ${intoTeamId}
            else ${fromTeamId} end
          left join group_requests o on o.kind = 'playerAdd'
            and o.status = 'applied' and o.expires_at > now()
            and o.terms->>'mode' = 'roster' and o.terms->>'membershipId' = m.id
          order by f.request_id, m.is_player desc
      )
      update group_requests r set
        status = case when held.is_player and held.open_terms is null
          then 'superseded' else r.status end,
        resolved_at = case when held.is_player and held.open_terms is null
          then now() else r.resolved_at end,
        terms = case
          when held.open_terms is not null then
            case when held.open_terms->>'createdMembership' = 'true' then r.terms
              else (r.terms - 'createdMembership') || jsonb_build_object(
                'previous', held.open_terms->'previous') end
            || case when r.initiating_team_id = ${fromTeamId}
              then jsonb_build_object('membershipId', held.id)
              else '{}'::jsonb end
          when held.is_player then r.terms
          else (r.terms - 'createdMembership') || jsonb_build_object(
            'previous', jsonb_build_object(
              'jersey', held.jersey, 'positions', to_jsonb(held.positions)))
            || case when r.initiating_team_id = ${fromTeamId}
              then jsonb_build_object('membershipId', held.id)
              else '{}'::jsonb end
          end
      from held where held.request_id = r.id`.execute(trx)
    await sql`update group_requests set
      initiating_team_id = ${intoTeamId},
      sender_scope_id = ${intoTeamId},
      terms = jsonb_set(
        jsonb_set(terms, '{teamId}', to_jsonb(${intoTeamId}::text)),
        '{teamName}', to_jsonb(${into.name}::text))
      where kind = 'playerAdd' and initiating_team_id = ${fromTeamId}`.execute(
      trx
    )
    // Merge overlapping rows before repointing, so unique constraints remain valid.
    await sql`update memberships target set
      role = case when target.role = 'owner' or source.role = 'owner' then 'owner'
        when target.role = 'manager' or source.role = 'manager' then 'manager' else 'member' end,
      is_player = target.is_player or source.is_player
      from memberships source where target.team_id = ${intoTeamId} and source.team_id = ${fromTeamId} and target.user_id = source.user_id`.execute(
      trx
    )
    await sql`delete from memberships source using memberships target where source.team_id = ${fromTeamId} and target.team_id = ${intoTeamId} and source.user_id = target.user_id`.execute(
      trx
    )
    await withDivisionConflict(
      async () =>
        await sql`update division_teams target set active = target.active or source.active, joined_at = least(target.joined_at, source.joined_at)
      from division_teams source where target.team_id = ${intoTeamId} and source.team_id = ${fromTeamId} and target.division_id = source.division_id`.execute(
          trx
        )
    )
    await sql`delete from division_teams source using division_teams target where source.team_id = ${fromTeamId} and target.team_id = ${intoTeamId} and source.division_id = target.division_id`.execute(
      trx
    )
    const movedGames = await trx
      .selectFrom('games')
      .select('id')
      .where(expression =>
        expression.or([
          expression('home_team_id', '=', fromTeamId),
          expression('away_team_id', '=', fromTeamId)
        ])
      )
      .execute()

    // A game plan is one per team in a game: where the survivor already has
    // one, it stays and the other team's goes, as a follow does.
    await sql`delete from game_plans retired using game_plans kept
      where retired.team_id = ${fromTeamId} and kept.team_id = ${intoTeamId}
        and retired.game_id = kept.game_id`.execute(trx)
    // Games, plays and the plays' children each have their own turn below.
    for (const [table, column] of references) {
      if (table === 'games' || table === 'events' || table === 'event_players')
        continue
      await withDivisionConflict(
        async () =>
          await trx
            .updateTable(table as 'games')
            .set(Object.fromEntries([[column, intoTeamId]]) as never)
            .where(column as 'home_team_id', '=', fromTeamId)
            .execute()
      )
    }
    // A play whose record will not be rewritten moves now, with its children
    // rebuilt below; one whose record will is left for that rewrite, so each
    // play's children are built once, under the merged game.
    const movedIds = movedGames.map(game => game.id)
    const moved = await holdingEventChildren(
      trx,
      async () =>
        await sql<{ id: string }>`
          update events set "battingTeamId" = ${intoTeamId}
          where id in (
            select e.id from events e
            cross join lateral (select e.gumbo->'teamStation' offset 0) as one(record)
            where e."battingTeamId" = ${fromTeamId}
              and not (e."gameId" = any(${movedIds}::text[])
                and ${recordNamesTeam(fromTeamId, sql.ref('one.record'))})
          )
          returning id
        `.execute(trx)
    )
    // Update opponents, withdrawal and forfeit identity in one statement so
    // each remains attributed to an opponent throughout the merge.
    await sql`update games set
      home_team_id = case when home_team_id = ${fromTeamId} then ${intoTeamId} else home_team_id end,
      away_team_id = case when away_team_id = ${fromTeamId} then ${intoTeamId} else away_team_id end,
      withdrawn_by_team_id = case when withdrawn_by_team_id = ${fromTeamId} then ${intoTeamId} else withdrawn_by_team_id end,
      forfeiting_team_id = case when forfeiting_team_id = ${fromTeamId} then ${intoTeamId} else forfeiting_team_id end
      where home_team_id = ${fromTeamId} or away_team_id = ${fromTeamId}`.execute(
      trx
    )
    // After the games: a play's pitcher is on the team its game has opposite the
    // batting team, which can only be told once the game names the kept team.
    await rebuildEventChildren(
      trx,
      moved.rows.map(play => play.id)
    )
    // A game about to be folded into its fixture's kept game needs no rewrite.
    const retired = new Set(fixtures.map(fixture => fixture.retiredGameId))
    const surviving = movedIds.filter(id => !retired.has(id))
    await retargetGameTeams(trx, surviving, fromTeamId, intoTeamId, {
      rebuildChildren: true
    })
    // After the rebuilds, which write no old team: what is left is rows no
    // record speaks for.
    await trx
      .updateTable('event_players')
      .set({ team_id: intoTeamId })
      .where('team_id', '=', fromTeamId)
      .execute()
    if (await hierarchyReady(trx))
      await requireAdministrator(trx, { kind: 'team', id: intoTeamId })

    // `memberships` and `division_teams` can now hold the same person or team
    // twice, and both have a unique constraint, so the duplicates go rather
    // than being left to fail the next insert. Only the kept team gained
    // rows, so only its rows are looked at. Plain SQL: a delete keyed on a
    // grouped minimum reads far better this way round than through the
    // builder, and it is the same statement either way.
    await sql`
      delete from memberships where team_id = ${intoTeamId} and id not in (
        select min(id) from memberships where team_id = ${intoTeamId}
        group by user_id
      )
    `.execute(trx)
    // A fan of the closed team follows the survivor: one row each, so a
    // person who followed both keeps the one they already had there.
    await sql`
      insert into follows (user_id, group_type, group_id, created_at)
      select user_id, 'team', ${intoTeamId}, created_at
      from follows
      where group_type = 'team' and group_id = ${fromTeamId}
      on conflict (user_id, group_type, group_id) do nothing
    `.execute(trx)
    await trx
      .deleteFrom('follows')
      .where('group_type', '=', 'team')
      .where('group_id', '=', fromTeamId)
      .execute()
    // `division_teams` has no id of its own — it is the pair — so the duplicate
    // is removed by keeping the earliest row for each pair instead.
    await sql`
      delete from division_teams a using division_teams b
      where a.division_id = b.division_id
        and a.team_id = b.team_id
        and a.joined_at > b.joined_at
    `.execute(trx)

    for (const fixture of fixtures) {
      const withdrawal = await trx
        .selectFrom('games')
        .select([
          'withdrawn_by_team_id',
          'withdrawn_by_user_id',
          'withdrawn_at'
        ])
        .where('id', 'in', [fixture.keptGameId, fixture.retiredGameId])
        .where('cancellation_reason', '=', 'withdrawal')
        .orderBy('withdrawn_at')
        .orderBy('id')
        .executeTakeFirst()
      if (withdrawal != null)
        await trx
          .updateTable('games')
          .set({
            ...withdrawal,
            status: 'cancelled',
            cancellation_reason: 'withdrawal'
          })
          .where('id', '=', fixture.keptGameId)
          .execute()
      await trx
        .updateTable('group_requests')
        .set({ status: 'superseded', resolved_at: new Date() })
        .where('status', '=', 'pending')
        .where('game_id', 'in', [fixture.keptGameId, fixture.retiredGameId])
        .execute()
      // A pool add's guest goes with the game they were added to, and the
      // add with them: nothing is left for its side to reject. A withdrawal
      // of a game already played stays, on the side of the team it was for.
      await trx
        .updateTable('group_requests')
        .set({ status: 'superseded', resolved_at: new Date() })
        .where('kind', '=', 'playerAdd')
        .where('status', '=', 'applied')
        .where('game_id', '=', fixture.retiredGameId)
        .execute()
      await carryWithdrawals(trx, fixture.retiredGameId, fixture.keptGameId)
      await carryOfficialResult(trx, fixture.retiredGameId, fixture.keptGameId)
      await trx
        .updateTable('group_requests')
        .set({ game_id: fixture.keptGameId })
        .where('game_id', '=', fixture.retiredGameId)
        .execute()
      await sql`update group_requests set
        terms = jsonb_set(terms, '{gameId}', to_jsonb(${fixture.keptGameId}::text))
        where kind = 'playerAdd' and game_id = ${fixture.keptGameId}`.execute(
        trx
      )
      // The video is the whole point: it lives on the game that was never
      // scored, and the plays live on the one that was never filmed.
      await trx
        .updateTable('videos')
        .set({ game_id: fixture.keptGameId })
        .where('game_id', '=', fixture.retiredGameId)
        .execute()

      await trx
        .updateTable('external_ids')
        .set({ entity_id: fixture.keptGameId })
        .where('entity_type', '=', 'game')
        .where('entity_id', '=', fixture.retiredGameId)
        .execute()

      // Its own events go with it. They are the thinner record by definition —
      // that is how the survivor was chosen — and keeping both would double
      // every play in the box score. Where the table of archived responses
      // still exists, the retired game's rows are kept with no game rather
      // than moved to the kept one (036).
      // Location and attendance belong to the shared fixture too. Preserve
      // the survivor's location and each person's most recent answer.
      await sql`update games target set
        address = coalesce(target.address, source.address),
        notes = coalesce(target.notes, source.notes),
        arrival_time_delta = coalesce(target.arrival_time_delta, source.arrival_time_delta),
        latitude = case when target.address is null then source.latitude else target.latitude end,
        longitude = case when target.address is null then source.longitude else target.longitude end,
        end_at = coalesce(target.end_at, source.end_at),
        field_id = case when target.field_id is null then source.field_id else target.field_id end,
        field_size = case when target.field_id is null then source.field_size else target.field_size end,
        schedule_preview_id = coalesce(target.schedule_preview_id, source.schedule_preview_id)
        from games source where target.id = ${fixture.keptGameId} and source.id = ${fixture.retiredGameId}`.execute(
        trx
      )
      await sql`insert into game_rsvps(event_id, user_id, response, updated_by, updated_at)
        select ${fixture.keptGameId}, user_id, response, updated_by, updated_at
        from game_rsvps where event_id = ${fixture.retiredGameId}
        on conflict(event_id, user_id) do update set
          response = excluded.response, updated_by = excluded.updated_by, updated_at = excluded.updated_at
        where game_rsvps.updated_at < excluded.updated_at`.execute(trx)
      await sql`insert into umpire_assignments(game_id, slot, user_id, assigned_by, credit_team_id, created_at)
        select ${fixture.keptGameId}, a.slot, a.user_id, a.assigned_by, a.credit_team_id, a.created_at
        from umpire_assignments a join games g on g.id = ${fixture.keptGameId}
        where a.game_id = ${fixture.retiredGameId}
          and g.status <> 'cancelled' and g.withdrawn_at is null
        on conflict do nothing`.execute(trx)
      await trx
        .deleteFrom('umpire_assignments')
        .where('game_id', '=', fixture.retiredGameId)
        .execute()
      await sql`insert into game_umpire_notes(game_id, note_type_id, value)
        select ${fixture.keptGameId}, n.note_type_id, n.value
        from game_umpire_notes n join umpire_note_types t on t.id=n.note_type_id
        join games g on g.id=${fixture.keptGameId} join divisions s on s.id=g.division_id
        where n.game_id=${fixture.retiredGameId} and t.league_id=s.league_id
        on conflict do nothing`.execute(trx)
      // A coach's plan goes to the kept game, unless his team has one there.
      await sql`update game_plans retired set game_id = ${fixture.keptGameId}
        where retired.game_id = ${fixture.retiredGameId}
          and not exists (select 1 from game_plans kept
            where kept.game_id = ${fixture.keptGameId}
              and kept.team_id = retired.team_id)`.execute(trx)
      // A game the Auto-Scheduler published is the kept game now.
      await trx
        .updateTable('schedule_preview_games')
        .set({ game_id: fixture.keptGameId })
        .where('game_id', '=', fixture.retiredGameId)
        .execute()
      // Its warnings go with it (they cascade); the kept game's field is
      // looked at again once the retired game is gone.
      const fields = await trx
        .selectFrom('games')
        .select('field_id')
        .where('id', 'in', [fixture.keptGameId, fixture.retiredGameId])
        .execute()
      await trx
        .deleteFrom('games')
        .where('id', '=', fixture.retiredGameId)
        .execute()
      await refreshFieldWarnings(
        trx,
        fields.map(row => row.field_id),
        undefined,
        [fixture.keptGameId]
      )
    }

    await trx
      .updateTable('umpire_assignments')
      .set({ credit_team_id: intoTeamId })
      .where('credit_team_id', '=', fromTeamId)
      .execute()

    await trx
      .updateTable('teams')
      .set({ merged_into: intoTeamId })
      .where('id', '=', fromTeamId)
      .execute()

    // A merge changes a game's teams, so the team_id on its stat rows must be
    // rebuilt. Retired fixture games are gone; poke every survivor we moved.
    await requestGamesStats(trx, surviving)
    noteScopeChange(trx, { teamId: fromTeamId })
    noteScopeChange(trx, { teamId: intoTeamId })
    for (const game of movedGames) noteScopeChange(trx, { gameId: game.id })
    // The survivor's own games not locked yet resolve the Game Rules it took
    // now: their screens, and the copies phones keep of them, read them
    // again, as a team's rules write tells them. Its team scope alone does
    // not.
    if (tookGameRules.rows.length > 0)
      await noteUnlockedGamesBelow(
        trx,
        { kind: 'team', id: intoTeamId },
        new Date()
      )
    // The games moved name their players by the survivor now, and its
    // privacy may be the stricter one: the viewers of every game in progress
    // that it plays read their plays again.
    await notifyLiveGamesRenamed(trx, { teams: [intoTeamId] })
  })

  return report
}

/** Which fixtures exist twice once the two teams are treated as one. */
async function planFixtures(
  db: Kysely<Database>,
  fromTeamId: string,
  intoTeamId: string
): Promise<MergedFixture[]> {
  const rows = await db
    .selectFrom('games')
    .select(expression => [
      'games.id as id',
      'games.division_id as division_id',
      'games.home_team_id as home_team_id',
      'games.away_team_id as away_team_id',
      'games.start_at as start_at',
      expression
        .selectFrom('events')
        .select(inner => inner.fn.countAll<string>().as('n'))
        .whereRef('events.gameId', '=', 'games.id')
        .as('events'),
      expression
        .selectFrom('videos')
        .select(inner => inner.fn.countAll<string>().as('n'))
        .whereRef('videos.game_id', '=', 'games.id')
        .as('videos'),
      'games.away_score as away_score'
    ])
    .where(expression =>
      expression.or([
        expression('home_team_id', 'in', [fromTeamId, intoTeamId]),
        expression('away_team_id', 'in', [fromTeamId, intoTeamId])
      ])
    )
    .execute()

  // Group as the fixture would look *after* the merge.
  const asMerged = rows.map(row => ({
    id: row.id,
    division_id: row.division_id,
    home_team_id:
      row.home_team_id === fromTeamId ? intoTeamId : row.home_team_id,
    away_team_id:
      row.away_team_id === fromTeamId ? intoTeamId : row.away_team_id,
    start_at: new Date(row.start_at),
    events: Number(row.events ?? 0),
    videos: Number(row.videos ?? 0),
    scored: row.away_score != null,
    originalHome: row.home_team_id
  }))

  const groups = new Map<string, typeof asMerged>()
  for (const game of asMerged) {
    const key = fixtureKey(game)
    const list = groups.get(key) ?? []
    list.push(game)
    groups.set(key, list)
  }

  const duplicated = [...groups.values()].flatMap(list =>
    list.length < 2 ? [] : list.map(game => game.id)
  )
  const videosOf = await videoCounts(db, duplicated)
  const externalIdsOf = await externalIdCounts(db, duplicated)

  const fixtures: MergedFixture[] = []
  for (const list of groups.values()) {
    if (list.length < 2) continue

    // The richest record wins, and what counts as rich is decided here rather
    // than left to whatever order the rows arrived in.
    //
    // Events first: a game somebody actually scored is the one worth keeping,
    // and the orientation of its plays is the orientation the surviving row
    // must have — every event carries the score from its own game's point of
    // view, so adopting the other row's sides would mean rewriting all of them.
    //
    // Then videos, which decides the case that actually occurs: on 2026-05-16
    // both clubs scored the same game, 64 events each, and only one of them
    // filmed it. Equal records, so keep the one the highlights can be placed
    // on. Then a score, then the id, so the same input always gives the same
    // answer.
    const ordered = [...list].sort((a, b) => {
      if (a.events !== b.events) return b.events - a.events
      if (a.videos !== b.videos) return b.videos - a.videos
      if (a.scored !== b.scored) return a.scored ? -1 : 1
      return a.id.localeCompare(b.id)
    })
    const kept = ordered[0]
    for (const retired of ordered.slice(1)) {
      fixtures.push({
        startAt: kept.start_at.toISOString(),
        keptGameId: kept.id,
        keptEvents: kept.events,
        retiredGameId: retired.id,
        retiredEvents: retired.events,
        orientationDiffers: kept.originalHome !== retired.originalHome,
        videosMoved: videosOf.get(retired.id) ?? 0,
        externalIdsMoved: externalIdsOf.get(retired.id) ?? 0
      })
    }
  }

  fixtures.sort((a, b) => a.startAt.localeCompare(b.startAt))
  return fixtures
}

async function videoCounts(
  db: Kysely<Database>,
  gameIds: string[]
): Promise<Map<string, number>> {
  if (gameIds.length === 0) return new Map()
  const rows = await db
    .selectFrom('videos')
    .select(expression => [
      'game_id as id',
      expression.fn.countAll<string>().as('n')
    ])
    .where('game_id', 'in', gameIds)
    .groupBy('game_id')
    .execute()
  return new Map(rows.map(row => [row.id ?? '', Number(row.n)]))
}

async function externalIdCounts(
  db: Kysely<Database>,
  gameIds: string[]
): Promise<Map<string, number>> {
  if (gameIds.length === 0) return new Map()
  const rows = await db
    .selectFrom('external_ids')
    .select(expression => [
      'entity_id as id',
      expression.fn.countAll<string>().as('n')
    ])
    .where('entity_type', '=', 'game')
    .where('entity_id', 'in', gameIds)
    .groupBy('entity_id')
    .execute()
  return new Map(rows.map(row => [row.id, Number(row.n)]))
}

/**
 * The stricter of two teams' formats, read while each still has its own
 * parents: what a merge of them must not read wider than.
 */
export async function stricterOfTeams(
  trx: Kysely<Database>,
  fromTeamId: string,
  intoTeamId: string
): Promise<PlayerNamePrivacy | undefined> {
  const formats = await teamFormats(trx, [fromTeamId, intoTeamId])
  const held = [...formats.values()]
  return held.length === 0 ? undefined : mostRestrictive(held)
}

/**
 * The merged team's players and games read as the survivor's from now on, and
 * the survivor has taken on its parents, so a merge can widen either side. The
 * survivor stores `stricter` when it would otherwise read wider.
 */
export async function keepPrivacy(
  trx: Kysely<Database>,
  intoTeamId: string,
  stricter: PlayerNamePrivacy | undefined
): Promise<void> {
  const reads = (await teamFormats(trx, [intoTeamId])).get(intoTeamId)
  if (stricter == null || reads == null) return
  if (mostRestrictive([reads, stricter]) === reads) return
  await trx
    .updateTable('teams')
    .set({ player_name_privacy: stricter })
    .where('id', '=', intoTeamId)
    .execute()
}
