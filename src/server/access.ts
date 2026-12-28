import {
  type AliasedSelectQueryBuilder,
  type Expression,
  type ExpressionBuilder,
  type Kysely,
  type Selectable,
  sql,
  type SqlBool
} from 'kysely'

import { IMPLIED_ROLES, type Role, ROLES } from '../common/roles'
import { onePeople, type OnePerson, onePerson } from './admin/people'
import { anyOf } from './db/anyOf'
import type { Database, GamesTable } from './db/database'
import { rolesReadIn } from './db/readOnce'
import { openAddsOf, openAddTeams, openArrivalsOf } from './openAdds'

export {
  heldByOpenAdd,
  openAdds,
  openAddsOf,
  openAddTeams,
  openArrivalsOf
} from './openAdds'

/**
 * What one person is allowed to see, worked out once per request.
 *
 * Membership at any level, genuine management roles and a guardian's child's
 * current teams grant team visibility. A member is the same at every level:
 * a division's member is a member of every team in the division, and a league's
 * of every team in the league and in its divisions, as roles flow down.
 * Competition membership and raw game invitations grant no private scope.
 * Public summaries are separate from these private permissions.
 */
export interface VisibleScopes {
  /** Membership and guardian teams before management roles broaden visibility. */
  memberTeamIds?: ReadonlySet<string>
  /**
   * Teams the user is a member of — directly, or through a division or league
   * they are a member of — or holds a role on, or their guarded child plays
   * on now.
   */
  teamIds: Set<string>
  /** The divisions they are a member of or hold a role on, and their leagues'. */
  divisionIds: Set<string>
  /**
   * The single games they were let into (`game_access`), by a shared
   * highlight's link or a game's invite: each as a member sees it, and
   * nothing else of its teams. Read for one game only, this holds that game
   * or nothing (`visibleScopesForUsers`).
   */
  gameIds: ReadonlySet<string>
  /** True for a site administrator, who sees everything. */
  isAdmin: boolean
  /**
   * The open rows of everybody this person guards, read once with the rest,
   * so a route that asks `guardsPerson` reads them no second time. Absent
   * from scopes made by hand.
   */
  guardedIds?: ReadonlySet<string>
}

/**
 * Everybody this person is a parent of — a `user_links` row of kind
 * `guardian` or `family` — each as every row they are.
 *
 * Read across every row of both people, as `mayEditName` reads them: a link
 * names the rows the two had when it was made, and either may since have been
 * closed into another.
 */
async function guardedPeople(
  db: Kysely<Database>,
  userId: string
): Promise<OnePerson[]> {
  const actor = await onePerson(db, userId)
  const guarded = await guardedPeopleOfEach(db, new Map([[userId, actor]]))
  return guarded.get(userId)!
}

/**
 * `guardedPeople` of each of these people at once, by the key each came under:
 * one read of the links for all of their rows, one of the merges of everybody
 * linked.
 */
export async function guardedPeopleOfEach(
  db: Kysely<Database>,
  actors: ReadonlyMap<string, OnePerson>
): Promise<Map<string, OnePerson[]>> {
  const rows = new Set([...actors.values()].flatMap(actor => actor.userIds))
  const links = await db
    .selectFrom('user_links')
    .select(['user_id', 'related_user_id'])
    .where('user_id', '=', anyOf([...rows]))
    .where('kind', 'in', ['guardian', 'family'])
    .execute()
  const related = new Map<string, string[]>()
  for (const link of links)
    listUnder(related, link.user_id, link.related_user_id)
  const linked = await onePeople(
    db,
    links.map(link => link.related_user_id)
  )
  const guarded = new Map<string, OnePerson[]>()
  for (const [key, actor] of actors) {
    const own = new Set(actor.userIds)
    const people = new Map<string, OnePerson>()
    for (const row of actor.userIds)
      for (const relatedId of related.get(row) ?? []) {
        const child = linked.get(relatedId)!
        // Somebody closed into the asker is the asker, not their child.
        if (child.userIds.some(id => own.has(id))) continue
        people.set(child.userId, child)
      }
    guarded.set(
      key,
      [...people.values()].sort((a, b) => a.userId.localeCompare(b.userId))
    )
  }
  return guarded
}

/**
 * Every row of everybody this person is a guardian of, as a guardian
 * request's terms may name them, in no particular order.
 */
export async function guardedRows(
  db: Kysely<Database>,
  userId: string
): Promise<string[]> {
  return (await guardedPeople(db, userId)).flatMap(child => child.userIds)
}

/**
 * The players this person is a guardian of, by the row each signs in as:
 * every person a `guardian` or `family` link relates to any of the asker's
 * rows, in user id order.
 */
export async function guardedPlayers(
  db: Kysely<Database>,
  userId: string
): Promise<string[]> {
  return (await guardedPeople(db, userId)).map(child => child.userId)
}

/**
 * The guardians of these players, by the row each signs in as: everybody
 * whose `guardian` or `family` link relates them to any row of any of the
 * players, in user id order. The reverse of `guardedPlayers`, read the same
 * way: a link from a row closed into the player is the player, not a parent.
 * A disabled account is nobody's guardian here. With `signsIn`, neither is
 * an account that cannot sign in (`login_enabled` false, as a roster import
 * makes a parent with no address) or that is closed into another: see
 * `guardiansWhoCanAct`.
 *
 * A handful of queries however many players there are: the players' merges,
 * the links to all of their rows, and the merges of everybody linked, each
 * read once for the whole set.
 */
export async function guardiansOf(
  db: Kysely<Database>,
  playerUserIds: readonly string[],
  options: { signsIn?: boolean } = {}
): Promise<string[]> {
  return [...(await guardiansOfEach(db, playerUserIds, options)).keys()]
}

/**
 * `guardiansOf`, with the players each one guards: guardian to the players,
 * each by the row they sign in as, in the order they were asked for. The
 * guardians are in user id order.
 */
export async function guardiansOfEach(
  db: Kysely<Database>,
  playerUserIds: readonly string[],
  { signsIn = false }: { signsIn?: boolean } = {},
  known: ReadonlyMap<string, OnePerson> = new Map()
): Promise<Map<string, string[]>> {
  const missing = await onePeople(
    db,
    playerUserIds.filter(id => known.get(id)?.userIds.includes(id) !== true)
  )
  const players = [...new Set(playerUserIds)].map(id =>
    known.get(id)?.userIds.includes(id) === true
      ? known.get(id)!
      : missing.get(id)!
  )
  if (players.length === 0) return new Map()
  const links = await db
    .selectFrom('user_links')
    .select(['user_id', 'related_user_id'])
    .where(
      'related_user_id',
      '=',
      anyOf(players.flatMap(player => player.userIds))
    )
    .where('kind', 'in', ['guardian', 'family'])
    .execute()
  if (links.length === 0) return new Map()
  const parentIds = [...new Set(links.map(link => link.user_id))]
  const missingParents = await onePeople(
    db,
    parentIds.filter(id => known.get(id)?.userIds.includes(id) !== true)
  )
  const parents = new Map(
    parentIds.map(id => [
      id,
      known.get(id)?.userIds.includes(id) === true
        ? known.get(id)!
        : missingParents.get(id)!
    ])
  )
  const guardians = new Map<string, string[]>()
  for (const player of players)
    for (const link of links) {
      if (!player.userIds.includes(link.related_user_id)) continue
      const parent = parents.get(link.user_id)!
      if (parent.userIds.some(id => player.userIds.includes(id))) continue
      const guarded = guardians.get(parent.userId) ?? []
      if (!guarded.includes(player.userId)) guarded.push(player.userId)
      guardians.set(parent.userId, guarded)
    }
  if (guardians.size === 0) return new Map()
  const enabled = await db
    .selectFrom('users')
    .select('id')
    .where('id', '=', anyOf([...guardians.keys()]))
    .where('disabled_at', 'is', null)
    .$if(signsIn, query =>
      query.where('login_enabled', '=', true).where('merged_into', 'is', null)
    )
    .orderBy(sql`id collate "C"`)
    .execute()
  return new Map(enabled.map(row => [row.id, guardians.get(row.id)!]))
}

/**
 * The guardians who hold the say over who else becomes one of these players'
 * guardians: `guardiansOf` counting only accounts that can sign in to invite
 * or approve. A parent a roster import made without an address is listed
 * among the family but takes no say from the team's staff; nor does anybody
 * else who cannot sign in.
 */
export async function guardiansWhoCanAct(
  db: Kysely<Database>,
  playerUserIds: readonly string[]
): Promise<string[]> {
  return await guardiansOf(db, playerUserIds, { signsIn: true })
}

/**
 * `guardsPlayer` for a route that has the asker's `visibleScopes` and the
 * player as `onePerson` read them: from the guarded people already read.
 */
export async function guardsPerson(
  db: Kysely<Database>,
  scopes: VisibleScopes,
  actorUserId: string,
  player: OnePerson
): Promise<boolean> {
  const guarded =
    scopes.guardedIds ?? new Set(await guardedPlayers(db, actorUserId))
  return guarded.has(player.userId)
}

/** Whether `actorUserId` is a guardian of any row of `playerUserId`. */
export async function guardsPlayer(
  db: Kysely<Database>,
  actorUserId: string,
  playerUserId: string
): Promise<boolean> {
  const player = await onePerson(db, playerUserId)
  const guarded = await guardedPlayers(db, actorUserId)
  return guarded.includes(player.userId)
}

/**
 * Whether somebody may change a player's details: the jersey and positions
 * on a team, how they bat and throw, and their walk-up song.
 *
 * A site administrator, and a guardian of the player wherever they are
 * asked. With a team, whoever manages that team's roster — a coach,
 * assistant or scorekeeper of it, or its administrator (`canManageRoster`);
 * without one, whoever manages the roster of any team the player plays on,
 * by any of their rows.
 */
export async function mayManagePlayer(
  db: Kysely<Database>,
  actor: { userId: string; isAdmin: boolean },
  playerUserId: string,
  teamId: string | null
): Promise<boolean> {
  if (actor.isAdmin) return true
  if (await guardsPlayer(db, actor.userId, playerUserId)) return true
  const scopes = await roleScopes(db, actor.userId, actor.isAdmin)
  if (teamId != null) return canManageRoster(scopes, teamId)
  const player = await onePerson(db, playerUserId)
  // A team holding them only by an open add manages what is the team's, by
  // the route with its id: not what is the person's.
  const plays = await settledTeams(db, player.userIds)
  return plays.some(team => canManageRoster(scopes, team))
}

/**
 * The teams any of these rows plays on now: a player's membership of a team
 * that has not been merged into another, each team once, in no particular
 * order. The one reading of "plays on now" that guardian visibility, player
 * management, guardian invitations and a player's `current` teams share.
 */
export async function teamsPlayedOnNow(
  db: Kysely<Database>,
  userIds: readonly string[]
): Promise<string[]> {
  const byRow = await teamsPlayedOnNowByRow(db, userIds)
  return [...new Set([...byRow.values()].flat())]
}

/** `teamsPlayedOnNow` in one read, with the teams each row plays on. */
export async function teamsPlayedOnNowByRow(
  db: Kysely<Database>,
  userIds: readonly string[]
): Promise<Map<string, string[]>> {
  const teams = new Map<string, string[]>()
  if (userIds.length === 0) return teams
  const plays = await db
    .selectFrom('memberships')
    .innerJoin('teams', 'teams.id', 'memberships.team_id')
    .select(['memberships.user_id', 'memberships.team_id'])
    .where('memberships.user_id', '=', anyOf(userIds))
    .where('memberships.is_player', '=', true)
    .where('teams.merged_into', 'is', null)
    .execute()
  for (const row of plays) listUnder(teams, row.user_id, row.team_id)
  return teams
}

export interface AdminScopes {
  leagueIds: Set<string>
  divisionIds: Set<string>
  teamIds: Set<string>
  isAdmin: boolean
}

export async function visibleScopes(
  db: Kysely<Database>,
  userId: string,
  _isAdmin: boolean
): Promise<VisibleScopes> {
  const scopes = await visibleScopesForUsers(db, [userId])
  return scopes.get(userId)!
}

/**
 * `visibleScopes` of each of these people at once, with an answer for each,
 * in the same few reads however many there are: what one person takes, for
 * all of their rows together, with each person's sets then worked out here.
 * The one definition of who sees what; `visibleScopes` is this with one id.
 *
 * With `gameId`, their single games are read for that game alone, so many
 * people who each hold many are one row at most for each of their rows. The
 * answer then holds for that game and no other: ask it nothing else, and
 * never keep it.
 */
export async function visibleScopesForUsers(
  db: Kysely<Database>,
  userIds: readonly string[],
  { gameId }: { gameId?: string } = {}
): Promise<Map<string, VisibleScopes>> {
  const answers = new Map<string, VisibleScopes>()
  for (const userId of userIds)
    answers.set(userId, {
      teamIds: new Set(),
      divisionIds: new Set(),
      gameIds: new Set(),
      isAdmin: false,
      guardedIds: new Set()
    })
  if (answers.size === 0) return answers
  const users = await db
    .selectFrom('users')
    .select(['id', 'is_admin', 'disabled_at', 'merged_into'])
    .where('id', '=', anyOf([...answers.keys()]))
    .execute()
  const open = users.filter(
    user => user.disabled_at == null && user.merged_into == null
  )
  if (open.length === 0) return answers
  const openIds = open.map(user => user.id)

  const memberships = await db
    .selectFrom('memberships')
    .select(['user_id', 'team_id'])
    .where('user_id', '=', anyOf(openIds))
    .execute()

  // A member of a division or a league is the same member a team has, of every
  // team below it, carried down as a role is: a league's divisions and teams,
  // each division's teams. Read as the teams there now rather than stored, so a
  // division created next spring is in the league the moment it exists. Read
  // across every row of the person, because a merge moves team memberships
  // onto the row kept but leaves these where they were written.
  const actors = await onePeople(db, openIds)
  const everyRow = [
    ...new Set([...actors.values()].flatMap(actor => actor.userIds))
  ]
  const divisionMemberships = await db
    .selectFrom('division_members')
    .select(['user_id', 'division_id'])
    .where('user_id', '=', anyOf(everyRow))
    .execute()
  // The two that need only the rows, asked together. A single game is let in
  // for the row that opened it, so it is read across a merge as they are.
  const [leagueMemberships, gameAccess] = await Promise.all([
    db
      .selectFrom('league_members')
      .select(['user_id', 'league_id'])
      .where('user_id', '=', anyOf(everyRow))
      .execute(),
    db
      .selectFrom('game_access')
      .select(['user_id', 'game_id'])
      .where('user_id', '=', anyOf(everyRow))
      .$if(gameId != null, query => query.where('game_id', '=', gameId!))
      .execute()
  ])

  // Only actual memberships and true management roles supply private scopes.
  // Competition links never widen a member's access, even when a host opens
  // itself. The roles are carried down in the same pass as the membership,
  // as `roleScopes` carries them.
  const directs = await directRolesOfEach(db, openIds)
  const leaguesOfRow = new Map<string, string[]>()
  for (const row of leagueMemberships)
    listUnder(leaguesOfRow, row.user_id, row.league_id)
  const divisionsOfRow = new Map<string, string[]>()
  for (const row of divisionMemberships)
    listUnder(divisionsOfRow, row.user_id, row.division_id)
  const gamesOfRow = new Map<string, string[]>()
  for (const row of gameAccess) listUnder(gamesOfRow, row.user_id, row.game_id)
  const members = new Map<string, ScopeSet>()
  for (const userId of openIds) {
    const rows = actors.get(userId)!.userIds
    members.set(userId, {
      leagueIds: new Set(rows.flatMap(row => leaguesOfRow.get(row) ?? [])),
      divisionIds: new Set(rows.flatMap(row => divisionsOfRow.get(row) ?? [])),
      teamIds: new Set()
    })
  }
  await inheritSets(db, [
    ...members.values(),
    ...[...directs.values()].flatMap(direct => ROLES.map(role => direct[role]))
  ])

  // A guardian is a member of every team their child plays on, for as long
  // as the child does: read from the child's memberships now, never written
  // down, so leaving a team takes it away again unless the guardian belongs
  // to it themselves.
  const guarded = await guardedPeopleOfEach(
    db,
    new Map(openIds.map(id => [id, actors.get(id)!]))
  )
  const childTeams = await teamsPlayedOnNowByRow(db, [
    ...new Set([...guarded.values()].flat().flatMap(child => child.userIds))
  ])

  const teamsOfUser = new Map<string, string[]>()
  for (const row of memberships)
    listUnder(teamsOfUser, row.user_id, row.team_id)

  for (const user of open) {
    const member = members.get(user.id)!
    const direct = directs.get(user.id)!
    const children = guarded.get(user.id)!
    const teamIds = new Set(member.teamIds)
    for (const teamId of teamsOfUser.get(user.id) ?? []) teamIds.add(teamId)
    for (const child of children)
      for (const row of child.userIds)
        for (const teamId of childTeams.get(row) ?? []) teamIds.add(teamId)
    const memberTeamIds = new Set(teamIds)
    // Every role's sets, unioned. The implied roles are not added first: they
    // only copy their givers' sets, which this union already holds.
    const divisionIds = new Set(member.divisionIds)
    for (const role of ROLES) {
      for (const teamId of direct[role].teamIds) teamIds.add(teamId)
      for (const divisionId of direct[role].divisionIds)
        divisionIds.add(divisionId)
    }
    answers.set(user.id, {
      teamIds,
      memberTeamIds,
      divisionIds,
      gameIds: new Set(
        actors.get(user.id)!.userIds.flatMap(row => gamesOfRow.get(row) ?? [])
      ),
      isAdmin: user.is_admin,
      guardedIds: new Set(children.map(child => child.userId))
    })
  }
  return answers
}

/** The leagues, divisions and teams one role reaches, inherited downwards. */
export interface ScopeSet {
  leagueIds: Set<string>
  divisionIds: Set<string>
  teamIds: Set<string>
}

/**
 * Where one person holds each role, worked out once per request.
 *
 * Every flag's sets already include the administrator's, because an admin
 * holds every flag without having one set, so a check reads one set and
 * never two. A site administrator holds every role everywhere, which the
 * sets cannot list: `isAdmin` says so, and `hasRole` reads it first.
 */
export type RoleScopes = Record<Role, ScopeSet> & { isAdmin: boolean }

function emptyScopes(): ScopeSet {
  return { leagueIds: new Set(), divisionIds: new Set(), teamIds: new Set() }
}

/** Whether the ownership cutover has fixed every team's permission parents. */
export async function hierarchyReady(db: Kysely<Database>): Promise<boolean> {
  const ready = await db
    .selectFrom('system_settings')
    .select('value')
    .where('key', '=', 'creation.hierarchyReady')
    .executeTakeFirst()
  return ready?.value === true
}

/**
 * Which divisions a team's roles come down from, as `division_id`/`team_id` rows.
 *
 * The flag and selected edges use one statement snapshot: schema upgrade
 * preserves legacy access until explicit ownership classification commits.
 * New competition writers are gated by that same atomic cutover.
 */
function permissionParents(
  db: Kysely<Database>
): AliasedSelectQueryBuilder<
  { division_id: string; team_id: string },
  'permission_parents'
> {
  const ready = db
    .selectFrom('system_settings')
    .select('key')
    .where('key', '=', 'creation.hierarchyReady')
    .where(sql<boolean>`value = 'true'::jsonb`)
  return db
    .selectFrom('division_team_parents')
    .select(['division_id', 'team_id'])
    .where(eb => eb.exists(ready))
    .unionAll(
      db
        .selectFrom('division_teams')
        .select(['division_id', 'team_id'])
        .where(eb => eb.not(eb.exists(ready)))
    )
    .as('permission_parents')
}

/**
 * Each role's rows, carried down: a league's to its divisions and their teams,
 * a division's to its teams. Never upwards.
 *
 * One query per level for every role at once, whatever the number of roles:
 * the divisions of every league anybody holds anything on, then the teams of
 * every division. The sets are filled in place, and returned.
 */
export async function inheritScopes<K extends string>(
  db: Kysely<Database>,
  direct: Record<K, ScopeSet>
): Promise<Record<K, ScopeSet>> {
  await inheritSets(db, Object.values<ScopeSet>(direct))
  return direct
}

/** Adds `value` to the list under `key`. */
function listUnder(
  lists: Map<string, string[]>,
  key: string,
  value: string
): void {
  const list = lists.get(key)
  if (list == null) lists.set(key, [value])
  else list.push(value)
}

/**
 * `inheritScopes` over any number of sets, however many people they belong to:
 * the links of the union of their ids are read once, then each set is filled
 * from them here.
 */
async function inheritSets(
  db: Kysely<Database>,
  sets: readonly ScopeSet[]
): Promise<void> {
  const leagueIds = new Set(sets.flatMap(set => [...set.leagueIds]))
  if (leagueIds.size > 0) {
    const divisions = await db
      .selectFrom('divisions')
      .select(['id', 'league_id'])
      .where('league_id', '=', anyOf([...leagueIds]))
      .execute()
    const leagueTeams = await db
      .selectFrom('teams')
      .select(['id', 'league_id'])
      .where('league_id', '=', anyOf([...leagueIds]))
      .execute()
    const divisionsOf = new Map<string, string[]>()
    const teamsOf = new Map<string, string[]>()
    for (const row of divisions) listUnder(divisionsOf, row.league_id!, row.id)
    for (const row of leagueTeams) listUnder(teamsOf, row.league_id!, row.id)
    for (const set of sets)
      for (const leagueId of set.leagueIds) {
        for (const id of divisionsOf.get(leagueId) ?? [])
          set.divisionIds.add(id)
        for (const id of teamsOf.get(leagueId) ?? []) set.teamIds.add(id)
      }
  }
  const divisionIds = new Set(sets.flatMap(set => [...set.divisionIds]))
  if (divisionIds.size > 0) {
    const links = await db
      .selectFrom(permissionParents(db))
      .select(['division_id', 'team_id'])
      .where('division_id', '=', anyOf([...divisionIds]))
      .execute()
    const teamsOf = new Map<string, string[]>()
    for (const row of links) listUnder(teamsOf, row.division_id, row.team_id)
    for (const set of sets)
      for (const divisionId of set.divisionIds)
        for (const id of teamsOf.get(divisionId) ?? []) set.teamIds.add(id)
  }
}

/**
 * The teams a division or league reaches, as membership and roles flow down to
 * them: a division's teams through its parent links, a league's divisions' teams
 * and the teams in the league. A team reaches itself.
 */
export async function teamsUnder(
  db: Kysely<Database>,
  ref: { kind: 'league' | 'division' | 'team'; id: string }
): Promise<Set<string>> {
  if (ref.kind === 'team') return new Set([ref.id])
  const { under } = await inheritScopes(db, {
    under: {
      leagueIds: new Set(ref.kind === 'league' ? [ref.id] : []),
      divisionIds: new Set(ref.kind === 'division' ? [ref.id] : []),
      teamIds: new Set<string>()
    }
  })
  return under.teamIds
}

/**
 * Every role this person holds, and where.
 *
 * The `scope_roles` rows, plus a team's owner or manager as that team's
 * administrator, so there is one place to look rather than two. Then each
 * role is carried downwards, and each role's sets are added to those of the
 * roles it brings with it (`IMPLIED_ROLES`): the administrator's to every
 * flag's, and the scorekeeper's to the songkeeper's.
 *
 * These are the roles a person may **use**. The roles they were **given**,
 * which is what a list of staff shows, are `givenRolesOnTeam`.
 */
export async function roleScopes(
  db: Kysely<Database>,
  userId: string,
  _isAdmin: boolean
): Promise<RoleScopes> {
  const scopes = await roleScopesForUsers(db, [userId])
  return scopes.get(userId)!
}

/**
 * `roleScopes` of each of these rows at once, in one set of reads however many
 * there are, each answer as though it had been asked for alone. Somebody who
 * has no open row holds nothing. Inside `withRolesRead`, a row read before is
 * not read again.
 */
export async function roleScopesForUsers(
  db: Kysely<Database>,
  userIds: readonly string[]
): Promise<Map<string, RoleScopes>> {
  const read = rolesReadIn<RoleScopes>(db)
  if (read == null) return await readRoleScopes(db, userIds)
  const unread = userIds.filter(id => !read.has(id))
  if (unread.length > 0)
    for (const [id, scopes] of await readRoleScopes(db, unread))
      read.set(id, scopes)
  return new Map(userIds.map(id => [id, read.get(id)!]))
}

async function readRoleScopes(
  db: Kysely<Database>,
  userIds: readonly string[]
): Promise<Map<string, RoleScopes>> {
  const answers = new Map<string, RoleScopes>()
  for (const userId of userIds)
    answers.set(userId, { ...noRoles(), isAdmin: false })
  if (answers.size === 0) return answers

  const users = await db
    .selectFrom('users')
    .select(['id', 'is_admin', 'disabled_at', 'merged_into'])
    .where('id', '=', anyOf([...answers.keys()]))
    .execute()
  const open = users.filter(
    user => user.disabled_at == null && user.merged_into == null
  )
  if (open.length === 0) return answers

  const directs = await directRolesOfEach(
    db,
    open.map(user => user.id)
  )
  await inheritSets(
    db,
    [...directs.values()].flatMap(roles => Object.values<ScopeSet>(roles))
  )
  for (const user of open) {
    const inherited = directs.get(user.id)!
    addImpliedRoles(inherited)
    answers.set(user.id, { ...inherited, isAdmin: user.is_admin })
  }
  return answers
}

function noRoles(): Record<Role, ScopeSet> {
  return Object.fromEntries(ROLES.map(role => [role, emptyScopes()])) as Record<
    Role,
    ScopeSet
  >
}

/**
 * Where each of these rows was given each role, before it is carried down: the
 * `scope_roles` rows, and a team's owner or manager as its administrator. Two
 * reads however many rows there are.
 */
async function directRolesOfEach(
  db: Kysely<Database>,
  userIds: readonly string[]
): Promise<Map<string, Record<Role, ScopeSet>>> {
  const directs = new Map(userIds.map(id => [id, noRoles()]))
  const rows = await db
    .selectFrom('scope_roles')
    .select(['user_id', 'scope_type', 'scope_id', 'role'])
    .where('user_id', '=', anyOf(userIds))
    .execute()
  for (const row of rows) {
    const set = directs.get(row.user_id)![row.role]
    if (row.scope_type === 'league') set.leagueIds.add(row.scope_id)
    if (row.scope_type === 'division') set.divisionIds.add(row.scope_id)
    if (row.scope_type === 'team') set.teamIds.add(row.scope_id)
  }

  const owned = await db
    .selectFrom('memberships')
    .select(['user_id', 'team_id'])
    .where('user_id', '=', anyOf(userIds))
    .where('role', 'in', ['owner', 'manager'])
    .execute()
  for (const row of owned)
    directs.get(row.user_id)!.admin.teamIds.add(row.team_id)
  return directs
}

/**
 * Adds each role's sets, once carried down, to those of the roles it brings
 * with it (`IMPLIED_ROLES`), in place.
 */
function addImpliedRoles(inherited: Record<Role, ScopeSet>): void {
  for (const [flag, giver] of ROLES.flatMap(giver =>
    IMPLIED_ROLES[giver].map(flag => [flag, giver] as const)
  )) {
    for (const key of ['leagueIds', 'divisionIds', 'teamIds'] as const) {
      for (const id of inherited[giver][key]) inherited[flag][key].add(id)
    }
  }
}

/**
 * Where this user may change things, including what they inherit downwards.
 *
 * Administrator rows only: a flag grants what it names and never what an
 * administrator may do, so no flag ever widens this.
 */
export async function adminScopes(
  db: Kysely<Database>,
  userId: string,
  isAdmin: boolean
): Promise<AdminScopes> {
  const scopes = await roleScopes(db, userId, isAdmin)
  return { ...scopes.admin, isAdmin: scopes.isAdmin }
}

/** Whether these scopes hold `role` on `teamId`. A site admin holds all. */
export function hasRole(
  scopes: RoleScopes,
  role: Role,
  teamId: string
): boolean {
  return scopes.isAdmin || scopes[role].teamIds.has(teamId)
}

/** Scores the team's games: Score Game, and posting plays and lineups. */
export function canScore(scopes: RoleScopes, teamId: string): boolean {
  return hasRole(scopes, 'scorekeeper', teamId)
}

/** Sets the team's walk-up songs and DJs its games; every scorekeeper does. */
export function canKeepSongs(scopes: RoleScopes, teamId: string): boolean {
  return hasRole(scopes, 'songkeeper', teamId)
}

/**
 * Coaches the team: a coach or an assistant, who may do everything a coach
 * may. Editing the team's players' settings and seeing their whole names
 * reaches scorekeepers too: see `canManageRoster`.
 */
export function canCoach(scopes: RoleScopes, teamId: string): boolean {
  return (
    hasRole(scopes, 'coach', teamId) || hasRole(scopes, 'assistant', teamId)
  )
}

/**
 * The teams of a game whose lineups these scopes may save: both, for a
 * scorekeeper of either team; otherwise each team they coach or assist.
 * Whoever may save a side's lineup is answered its players' first and last
 * names: he may correct a game-only player's, and his tools export the
 * lineup and match spoken names by them.
 */
export function lineupTeams(
  scopes: RoleScopes,
  game: { home_team_id: string; away_team_id: string }
): string[] {
  const teams = [game.away_team_id, game.home_team_id]
  if (teams.some(teamId => canScore(scopes, teamId))) return teams
  return teams.filter(teamId => canCoach(scopes, teamId))
}

/**
 * The teams of a game whose coaching plans this person may read and save:
 * each one they were given the coach or the assistant flag on, on the team,
 * a division it belongs to or its league, head coach or not.
 *
 * Unlike `roleScopes`, nothing an administrator holds counts: not the flags
 * `admin` implies, not a team's owner or manager, and not a site
 * administrator. An administrator who wants the plan is given the coach or
 * the assistant flag, which the team's people show. A disabled or merged account holds
 * nothing.
 */
export async function planTeams(
  db: Kysely<Database>,
  userId: string,
  game: { home_team_id: string; away_team_id: string }
): Promise<string[]> {
  const open = await db
    .selectFrom('users')
    .select('id')
    .where('id', '=', userId)
    .where('disabled_at', 'is', null)
    .where('merged_into', 'is', null)
    .executeTakeFirst()
  if (open == null) return []
  // The coach and assistant flags as given: not the flags an administrator
  // implies, and not the administrator a team's owner or manager is.
  const { coach, assistant } = (await directRolesOfEach(db, [userId])).get(
    userId
  )!
  await inheritSets(db, [coach, assistant])
  return [game.away_team_id, game.home_team_id].filter(
    teamId => coach.teamIds.has(teamId) || assistant.teamIds.has(teamId)
  )
}

/**
 * The teams where this person was given `role` as such: on the team, on a
 * division it belongs to or on its league, carried down. As `planTeams` reads
 * the coach flag, nothing an administrator holds counts: not the flags
 * `admin` implies, not a team's owner or manager, and not a site
 * administrator. The rows merged into this person count as theirs; a
 * disabled account holds nothing.
 */
export async function explicitRoleTeams(
  db: Kysely<Database>,
  userIds: readonly string[],
  role: Role
): Promise<Set<string>> {
  const open = await db
    .selectFrom('users')
    .select('id')
    .where('id', '=', anyOf(userIds))
    .where('disabled_at', 'is', null)
    .execute()
  if (open.length === 0) return new Set()
  const directs = await directRolesOfEach(
    db,
    open.map(row => row.id)
  )
  const given = [...directs.values()].map(roles => roles[role])
  await inheritSets(db, given)
  return new Set(given.flatMap(set => [...set.teamIds]))
}

/** Scorekeepers can edit player settings and view full names because they
 * may be the only person responsible for maintaining the team roster.
 * This intentional roster-management exception must survive broader
 * permission changes; it does not grant unrelated coaching operations.
 */
export function canManageRoster(scopes: RoleScopes, teamId: string): boolean {
  return canCoach(scopes, teamId) || canScore(scopes, teamId)
}

/** Films and streams the team's games, live or uploaded afterwards. */
export function canFilm(scopes: RoleScopes, teamId: string): boolean {
  return hasRole(scopes, 'videographer', teamId)
}

/**
 * The roles these scopes hold on one team, administrator first: every role
 * the person may use there, so an administrator lists every flag and a
 * scorekeeper lists songkeeper too.
 */
export function rolesOnTeam(scopes: RoleScopes, teamId: string): Role[] {
  return ROLES.filter(role => hasRole(scopes, role, teamId))
}

/**
 * The roles each person was **given** on one team, keyed by user id, each
 * list in `ROLES` order: their `scope_roles` rows on the team, on the divisions
 * it belongs to and on its league, and `admin` for its owner or manager.
 *
 * Unlike `rolesOnTeam`, nothing is implied: an administrator is listed as
 * `admin` alone and a scorekeeper as `scorekeeper` alone, which is what a
 * list of a team's staff shows. Disabled and merged accounts are left out,
 * as they hold no role at all. A site administrator is not listed for
 * holding every role everywhere.
 */
export async function givenRolesOnTeam(
  db: Kysely<Database>,
  teamId: string
): Promise<Map<string, Role[]>> {
  const levels = await givenRoleLevelsOnTeam(db, teamId)
  return new Map(
    [...levels].map(([userId, held]) => [userId, [...held.keys()]])
  )
}

/**
 * `givenRolesOnTeam` for many teams in a fixed handful of queries, for a
 * list that names each team's staff: the roles given on each team (with its
 * owner's or manager's `admin`), its divisions and their leagues.
 */
export async function givenRolesOnTeams(
  db: Kysely<Database>,
  teamIds: string[]
): Promise<Map<string, Map<string, Role[]>>> {
  const result = new Map<string, Map<string, Role[]>>(
    teamIds.map(id => [id, new Map()])
  )
  if (teamIds.length === 0) return result
  const divisions = await db
    .selectFrom(permissionParents(db))
    .innerJoin('divisions', 'divisions.id', 'permission_parents.division_id')
    .select([
      'permission_parents.team_id as teamId',
      'divisions.id as divisionId',
      'divisions.league_id as leagueId'
    ])
    .where('permission_parents.team_id', 'in', teamIds)
    .execute()
  const teams = await db
    .selectFrom('teams')
    .select(['id', 'league_id'])
    .where('id', 'in', teamIds)
    .execute()
  const levels = new Map(
    teamIds.map(id => [
      id,
      { divisionIds: new Set<string>(), leagueIds: new Set<string>() }
    ])
  )
  for (const team of teams)
    if (team.league_id != null)
      levels.get(team.id)!.leagueIds.add(team.league_id)
  for (const row of divisions) {
    const level = levels.get(row.teamId)!
    level.divisionIds.add(row.divisionId)
    if (row.leagueId != null) level.leagueIds.add(row.leagueId)
  }
  const divisionIds = [...new Set(divisions.map(row => row.divisionId))]
  const leagueIds = [
    ...new Set([...levels.values()].flatMap(level => [...level.leagueIds]))
  ]
  const rows = await db
    .selectFrom('scope_roles')
    .innerJoin('users', 'users.id', 'scope_roles.user_id')
    .select([
      'scope_roles.user_id',
      'scope_roles.role',
      'scope_roles.scope_type',
      'scope_roles.scope_id'
    ])
    .where('users.disabled_at', 'is', null)
    .where('users.merged_into', 'is', null)
    .where(eb =>
      eb.or([
        eb.and([
          eb('scope_roles.scope_type', '=', 'team'),
          eb('scope_roles.scope_id', 'in', teamIds)
        ]),
        ...(divisionIds.length === 0
          ? []
          : [
              eb.and([
                eb('scope_roles.scope_type', '=', 'division'),
                eb('scope_roles.scope_id', 'in', divisionIds)
              ])
            ]),
        ...(leagueIds.length === 0
          ? []
          : [
              eb.and([
                eb('scope_roles.scope_type', '=', 'league'),
                eb('scope_roles.scope_id', 'in', leagueIds)
              ])
            ])
      ])
    )
    .execute()
  const owners = await db
    .selectFrom('memberships')
    .innerJoin('users', 'users.id', 'memberships.user_id')
    .select(['memberships.user_id', 'memberships.team_id'])
    .where('memberships.team_id', 'in', teamIds)
    .where('memberships.role', 'in', ['owner', 'manager'])
    .where('users.disabled_at', 'is', null)
    .where('users.merged_into', 'is', null)
    .execute()
  for (const teamId of teamIds) {
    const level = levels.get(teamId)!
    const held = new Map<string, Set<Role>>()
    const give = (userId: string, role: Role): void => {
      held.set(userId, (held.get(userId) ?? new Set<Role>()).add(role))
    }
    for (const row of rows)
      if (
        (row.scope_type === 'team' && row.scope_id === teamId) ||
        (row.scope_type === 'division' &&
          level.divisionIds.has(row.scope_id)) ||
        (row.scope_type === 'league' && level.leagueIds.has(row.scope_id))
      )
        give(row.user_id, row.role)
    for (const row of owners)
      if (row.team_id === teamId) give(row.user_id, 'admin')
    result.set(
      teamId,
      new Map(
        [...held].map(([userId, roles]) => [
          userId,
          ROLES.filter(role => roles.has(role))
        ])
      )
    )
  }
  return result
}

/** Where a role was given, from the team up. */
export type RoleLevel = 'team' | 'division' | 'league'

/**
 * The divisions a team's roles and members come down from, and their leagues
 * with the team's own: the other side of what `inheritScopes` carries down.
 */
export async function levelsAboveTeam(
  db: Kysely<Database>,
  teamId: string
): Promise<{ divisionIds: string[]; leagueIds: string[] }> {
  const divisions = await db
    .selectFrom(permissionParents(db))
    .innerJoin('divisions', 'divisions.id', 'permission_parents.division_id')
    .select(['divisions.id', 'divisions.league_id'])
    .where('permission_parents.team_id', '=', teamId)
    .execute()
  const team = await db
    .selectFrom('teams')
    .select('league_id')
    .where('id', '=', teamId)
    .executeTakeFirst()
  const leagueIds = new Set<string>()
  if (team?.league_id != null) leagueIds.add(team.league_id)
  for (const division of divisions)
    if (division.league_id != null) leagueIds.add(division.league_id)
  return {
    divisionIds: divisions.map(division => division.id),
    leagueIds: [...leagueIds]
  }
}

/**
 * The members of these divisions and leagues: for a team, those above it
 * (`levelsAboveTeam`), everybody `visibleScopes` makes a member of it from
 * their side. Keyed by the row each signs in as, with the highest level that
 * holds them: a member of both the division and its league is a league member.
 * A membership written under a row since closed into another is the open
 * row's; a disabled account is left out.
 */
export async function membersOfLevels(
  db: Kysely<Database>,
  { divisionIds, leagueIds }: { divisionIds: string[]; leagueIds: string[] }
): Promise<Map<string, Exclude<RoleLevel, 'team'>>> {
  const rows = [
    ...(divisionIds.length === 0
      ? []
      : (
          await db
            .selectFrom('division_members')
            .select('user_id')
            .where('division_id', 'in', divisionIds)
            .execute()
        ).map(row => ({ userId: row.user_id, level: 'division' as const }))),
    ...(leagueIds.length === 0
      ? []
      : (
          await db
            .selectFrom('league_members')
            .select('user_id')
            .where('league_id', 'in', leagueIds)
            .execute()
        ).map(row => ({ userId: row.user_id, level: 'league' as const })))
  ]
  const people = await onePeople(
    db,
    rows.map(row => row.userId)
  )
  const survivors = [...new Set([...people.values()].map(p => p.userId))]
  const open =
    survivors.length === 0
      ? new Set<string>()
      : new Set(
          (
            await db
              .selectFrom('users')
              .select('id')
              .where('id', 'in', survivors)
              .where('disabled_at', 'is', null)
              .where('merged_into', 'is', null)
              .execute()
          ).map(row => row.id)
        )
  const members = new Map<string, Exclude<RoleLevel, 'team'>>()
  for (const row of rows) {
    const userId = people.get(row.userId)?.userId ?? row.userId
    if (!open.has(userId)) continue
    if (members.get(userId) !== 'league') members.set(userId, row.level)
  }
  return members
}

const LEVEL_RANK: Record<RoleLevel, number> = {
  team: 0,
  division: 1,
  league: 2
}

/**
 * `givenRolesOnTeam` with, for each role, the highest level that gives it:
 * a coach of the team who also coaches its league is a league coach here.
 * Each person's roles are in `ROLES` order. An owner's or manager's `admin`
 * is the team's.
 */
export async function givenRoleLevelsOnTeam(
  db: Kysely<Database>,
  teamId: string
): Promise<Map<string, Map<Role, RoleLevel>>> {
  return await givenRoleLevelsAt(db, {
    teamId,
    ...(await levelsAboveTeam(db, teamId))
  })
}

/**
 * `givenRoleLevelsOnTeam` for any set of levels: the roles given on this
 * team (with its owner's or manager's `admin`), these divisions and these
 * leagues, each at the highest level that gives it. A division's people list
 * asks for the division and its league, with no team.
 */
export async function givenRoleLevelsAt(
  db: Kysely<Database>,
  {
    teamId,
    divisionIds,
    leagueIds
  }: { teamId?: string; divisionIds: string[]; leagueIds: string[] }
): Promise<Map<string, Map<Role, RoleLevel>>> {
  const rows = await db
    .selectFrom('scope_roles')
    .innerJoin('users', 'users.id', 'scope_roles.user_id')
    .select([
      'scope_roles.user_id',
      'scope_roles.role',
      'scope_roles.scope_type'
    ])
    .where('users.disabled_at', 'is', null)
    .where('users.merged_into', 'is', null)
    .where(eb =>
      eb.or([
        ...(teamId == null
          ? []
          : [
              eb.and([
                eb('scope_roles.scope_type', '=', 'team'),
                eb('scope_roles.scope_id', '=', teamId)
              ])
            ]),
        ...(divisionIds.length === 0
          ? []
          : [
              eb.and([
                eb('scope_roles.scope_type', '=', 'division'),
                eb('scope_roles.scope_id', 'in', divisionIds)
              ])
            ]),
        ...(leagueIds.length === 0
          ? []
          : [
              eb.and([
                eb('scope_roles.scope_type', '=', 'league'),
                eb('scope_roles.scope_id', 'in', leagueIds)
              ])
            ])
      ])
    )
    .execute()
  const owners =
    teamId == null
      ? []
      : await db
          .selectFrom('memberships')
          .innerJoin('users', 'users.id', 'memberships.user_id')
          .select('memberships.user_id')
          .where('memberships.team_id', '=', teamId)
          .where('memberships.role', 'in', ['owner', 'manager'])
          .where('users.disabled_at', 'is', null)
          .where('users.merged_into', 'is', null)
          .execute()

  const held = new Map<string, Map<Role, RoleLevel>>()
  const give = (userId: string, role: Role, level: RoleLevel): void => {
    const roles = held.get(userId) ?? new Map<Role, RoleLevel>()
    const before = roles.get(role)
    if (before == null || LEVEL_RANK[level] > LEVEL_RANK[before])
      roles.set(role, level)
    held.set(userId, roles)
  }
  for (const row of rows) give(row.user_id, row.role, row.scope_type)
  for (const row of owners) give(row.user_id, 'admin', 'team')
  return new Map(
    [...held].map(([userId, roles]) => [
      userId,
      new Map(
        ROLES.flatMap(role => {
          const level = roles.get(role)
          return level == null ? [] : [[role, level] as const]
        })
      )
    ])
  )
}

export interface GameScope {
  gameId: string
  homeTeamId: string
  awayTeamId: string
  divisionId: string | null
  /** The away team's division, for a crossover that counts in both. */
  crossDivisionId?: string | null
}

/** The `games` columns `gameScope` reads. */
export const GAME_SCOPE_COLUMNS = [
  'games.id',
  'home_team_id',
  'away_team_id',
  'division_id',
  'cross_division_id',
  'counts_in_both'
] as const

/** A `games` row's scope. */
export function gameScope(
  game: Pick<
    Selectable<GamesTable>,
    | 'id'
    | 'home_team_id'
    | 'away_team_id'
    | 'division_id'
    | 'cross_division_id'
    | 'counts_in_both'
  >
): GameScope {
  return {
    gameId: game.id,
    homeTeamId: game.home_team_id,
    awayTeamId: game.away_team_id,
    divisionId: game.division_id,
    crossDivisionId: game.counts_in_both ? game.cross_division_id : null
  }
}

/** A `GameScope`'s `crossDivisionId`, in a statement that reads `games`. */
export const crossDivisionScope = sql<
  string | null
>`case when games.counts_in_both then games.cross_division_id end`

/** Whether a game, and so its videos, events and stats, may be seen. */
export function canSeeGame(scopes: VisibleScopes, game: GameScope): boolean {
  if (scopes.isAdmin) return true
  if (scopes.teamIds.has(game.homeTeamId)) return true
  if (scopes.teamIds.has(game.awayTeamId)) return true
  if (scopes.gameIds.has(game.gameId)) return true
  // A crossover that counts in both divisions is on both their schedules.
  return [game.divisionId, game.crossDivisionId].some(
    id => id != null && scopes.divisionIds.has(id)
  )
}

/**
 * `canSeeGame` as a condition on `games`, for a query that lists games rather
 * than checking one. Undefined for an administrator, who sees every game, and
 * a condition that matches nothing for somebody with no team, no division and
 * no single game.
 */
export function visibleGamesWhere(
  scopes: VisibleScopes
):
  | ((eb: ExpressionBuilder<Database, 'games'>) => Expression<SqlBool>)
  | undefined {
  if (scopes.isAdmin) return undefined
  const teamIds = [...scopes.teamIds]
  const divisionIds = [...scopes.divisionIds]
  const gameIds = [...scopes.gameIds]
  return eb =>
    eb.or([
      ...(teamIds.length === 0
        ? []
        : [
            eb('games.home_team_id', 'in', teamIds),
            eb('games.away_team_id', 'in', teamIds)
          ]),
      ...(divisionIds.length === 0
        ? []
        : [
            eb('games.division_id', 'in', divisionIds),
            eb.and([
              eb('games.cross_division_id', 'in', divisionIds),
              eb('games.counts_in_both', '=', true)
            ])
          ]),
      // One parameter: nothing bounds how many games a person is let into.
      ...(gameIds.length === 0 ? [] : [eb('games.id', '=', anyOf(gameIds))])
    ])
}

/**
 * These scopes by membership and roles alone, without the single games: for
 * what a game's teams keep to their own people even from somebody let into
 * the game (its attendance), and for figures over many games, where one game
 * would read as all a player did.
 */
export function asMember(scopes: VisibleScopes): VisibleScopes {
  return scopes.gameIds.size === 0 ? scopes : { ...scopes, gameIds: new Set() }
}

export function canSeeTeam(scopes: VisibleScopes, teamId: string): boolean {
  return scopes.isAdmin || scopes.teamIds.has(teamId)
}

/**
 * Whether this caller reads a team in the non-member view: signed in, unable
 * to see the team as a member does, and the team still there under its own
 * name (not merged into another). Following it makes no difference. A member
 * never is; signed out, nobody is, and keeps the public page.
 */
export async function nonMemberTeam(
  db: Kysely<Database>,
  actor: { userId: string } | null | undefined,
  scopes: VisibleScopes,
  teamId: string
): Promise<boolean> {
  if (actor == null || canSeeTeam(scopes, teamId)) return false
  const team = await db
    .selectFrom('teams')
    .select('id')
    .where('id', '=', teamId)
    .where('merged_into', 'is', null)
    .executeTakeFirst()
  return team != null
}

/** A team a person played for, in the division they played for it. */
export interface PlayedFor {
  teamId: string
  divisionId: string | null
  /** A team they played for only as a pool player: it opens nobody's page. */
  viaPool?: boolean
}

/**
 * Which of these people this viewer could open the page of, as `GET
 * /players/:id` answers it, for a whole box score or division table at once:
 * themselves, anybody they guard, and anybody on a team they can see, by
 * membership or by a stat line that is neither a pool game's nor a
 * withdrawn game's.
 */
export async function openablePeople(
  db: Kysely<Database>,
  scopes: VisibleScopes,
  viewerUserId: string,
  userIds: readonly string[]
): Promise<Set<string>> {
  const asked = [...new Set(userIds)]
  if (scopes.isAdmin) return new Set(asked)
  if (asked.length === 0) return new Set()
  // A person's lines and memberships may sit on rows merged into them, as
  // `teamsOf` counts them: each row answers for the person asked about.
  const rows = await sql<{ id: string; person: string }>`
    with recursive family as (
      select id, id as person from users where id in (${sql.join(asked)})
      union
      select u.id, f.person from users u
        join family f on u.merged_into = f.id
    )
    select id, person from family`.execute(db)
  const personOf = new Map(rows.rows.map(row => [row.id, row.person]))
  const ids = [...personOf.keys()]
  // Themselves, and anybody they guard: their page is theirs to open
  // wherever the line is from.
  const guarded =
    scopes.guardedIds ?? new Set(await guardedPlayers(db, viewerUserId))
  const open = new Set(
    ids
      .filter(id => id === viewerUserId || guarded.has(id))
      .map(id => personOf.get(id)!)
  )
  const teams = [...scopes.teamIds]
  if (teams.length === 0) return open
  // As `teamsOf` counts the teams a person played for: a player's
  // membership, on a team not merged away.
  const members = await db
    .selectFrom('memberships')
    .innerJoin('teams', 'teams.id', 'memberships.team_id')
    .select('memberships.user_id')
    .distinct()
    .where('memberships.user_id', 'in', ids)
    .where('memberships.team_id', 'in', teams)
    .where('memberships.is_player', '=', true)
    .where('teams.merged_into', 'is', null)
    .execute()
  for (const row of members) open.add(personOf.get(row.user_id)!)
  const played = await db
    .selectFrom('game_player_stats')
    .innerJoin('gumbo_ids', 'gumbo_ids.gumbo_id', 'game_player_stats.gumbo_id')
    .select(['gumbo_ids.user_id', 'game_player_stats.game_id'])
    .distinct()
    .where('gumbo_ids.user_id', 'in', ids)
    .where('game_player_stats.team_id', 'in', teams)
    .execute()
  // A game they played as a pool player, or were withdrawn from, opens
  // nothing, on whichever of their rows it is held.
  const pool = await db
    .selectFrom('game_guest_details')
    .select(['user_id', 'game_id'])
    .where('user_id', 'in', ids)
    .where('pool', '=', true)
    .execute()
  const withdrawn = await db
    .selectFrom('game_withdrawn_players')
    .select(['user_id', 'game_id'])
    .where('user_id', 'in', ids)
    .execute()
  const key = (row: { user_id: string; game_id: string }): string =>
    `${row.game_id} ${personOf.get(row.user_id)}`
  const closed = new Set([...pool, ...withdrawn].map(key))
  for (const row of played)
    if (!closed.has(key(row))) open.add(personOf.get(row.user_id)!)
  return open
}

/** Whether a team a person played for is one this viewer can see. */
export function canSeePlayedFor(
  scopes: VisibleScopes,
  team: PlayedFor
): boolean {
  return (
    scopes.isAdmin || (team.viaPool !== true && scopes.teamIds.has(team.teamId))
  )
}

/**
 * Whether a person may be seen: by themselves, and by anybody who can see a
 * private team they have played for. Membership at any level reaches the
 * player pages of the teams below it: a member of a division or a league sees
 * the players of its teams as a member of the team does, as does a guardian
 * of a player on it. A division a team only competes in reaches none of its
 * players.
 */
export function canSeePerson(
  scopes: VisibleScopes,
  isSelf: boolean,
  teams: PlayedFor[]
): boolean {
  return (
    scopes.isAdmin ||
    isSelf ||
    teams.some(team => canSeePlayedFor(scopes, team))
  )
}

/**
 * Whether somebody reads a level's people list with its photos: a team's
 * members (`canSeeTeam`), a division's (and so its league's) members and role
 * holders, a league's members and role holders, and a site administrator.
 */
export async function seesPeopleOf(
  db: Kysely<Database>,
  actor: { userId: string; isAdmin: boolean },
  ref: { kind: 'league' | 'division' | 'team'; id: string }
): Promise<boolean> {
  const visible = await visibleScopes(db, actor.userId, actor.isAdmin)
  if (visible.isAdmin) return true
  if (ref.kind === 'team') return visible.teamIds.has(ref.id)
  if (ref.kind === 'division') return visible.divisionIds.has(ref.id)
  const roles = await roleScopes(db, actor.userId, actor.isAdmin)
  if (ROLES.some(role => roles[role].leagueIds.has(ref.id))) return true
  const member = await db
    .selectFrom('league_members')
    .select('id')
    .where('league_id', '=', ref.id)
    .where('user_id', 'in', (await onePerson(db, actor.userId)).userIds)
    .executeTakeFirst()
  return member != null
}

export function canManageTeam(scopes: AdminScopes, teamId: string): boolean {
  return scopes.isAdmin || scopes.teamIds.has(teamId)
}

/**
 * Whether somebody may see and **change** a player's whole name.
 *
 * A site administrator, a parent — a `user_links` row of kind `guardian` or
 * `family` — the player themselves, whose own name is their own business,
 * and whoever manages the roster of a team the person plays for: an
 * administrator, coach, assistant or scorekeeper of it, set on the team or
 * carried down from its division or league, and its owner or manager. A
 * scorekeeper may be the only person keeping the roster, so keeps this
 * (`canManageRoster`). A songkeeper or videographer holds a role on the team
 * but does not read its players' whole names.
 *
 * The whole name is read through `GET /players/:userId/name`, which this
 * guards, and a roster read with `includeFullNames` (`canManageRoster`).
 * Everything else — the ordinary roster, the player page, the box score —
 * carries `Jordan P` alone.
 *
 * A parent's link and the player's team rows are read across every row of
 * each person, not one id each. A merge closes a row into another and leaves
 * what was written about it where it was, so a parent's link names the row
 * their child had when it was made, and may hang from a row of the parent's
 * own that has since been closed into the one they sign in as. Asking about
 * one id each cost `Mookie Betts`'s parents his name the day the placeholder
 * row they were linked to was merged into his real one. Asked across every
 * row, undoing a merge takes the parent's answer back with it: no link was
 * copied that would have to be found and removed. Team rows are another
 * matter: `closeInto` moves them onto the row it keeps, and a split leaves them
 * there, so the staff answer stays where the merge put it.
 *
 * That makes the name follow a merge, right or wrong. A merge says two rows
 * are one person, and while a wrong one stands both sides of it are one:
 *
 * - Two boys called `Nolan` on one team: the parents of each can read the
 *   other's surname, as every other read already treats the two as one, until
 *   `repair-people` splits them at a game they both played in.
 * - Two parents who share a name, closed together by `same-person`: each can
 *   read the names of the other's children, and a father closed together with
 *   a son of the same name is taken for the son himself. Adults have no plays,
 *   so `repair-people` never finds the clash; such a merge is undone by hand.
 *
 * The staff's roles are still read from the row the asker is signed in as, the
 * way every other rule here reads them.
 *
 * A caller that has already gathered the player's rows passes them as
 * `known.player`, so a page does not walk the same chain twice. Rows that do
 * not include `playerUserId` are somebody else's and are not used.
 */
export async function mayEditName(
  db: Kysely<Database>,
  actorUserId: string,
  playerUserId: string,
  about: { isAdmin: boolean },
  known: { player?: OnePerson } = {}
): Promise<boolean> {
  return (
    await mayEditNames(
      db,
      actorUserId,
      [playerUserId],
      about,
      known.player == null ? new Map() : new Map([[playerUserId, known.player]])
    )
  ).has(playerUserId)
}

/** The same name authority for a batch, with shared identity and role reads. */
export async function mayEditNames(
  db: Kysely<Database>,
  actorUserId: string,
  playerUserIds: readonly string[],
  about: { isAdmin: boolean },
  known: ReadonlyMap<string, OnePerson> = new Map()
): Promise<Set<string>> {
  return (await nameAuthority(db, actorUserId, playerUserIds, about, known))
    .allowed
}

/**
 * `mayEditNames`, with the reads it made on the way for a caller that goes on
 * to ask more of the same people: each person's rows it gathered (`people`),
 * and the asker's roles, when it read them (`roles`).
 */
async function nameAuthority(
  db: Kysely<Database>,
  actorUserId: string,
  playerUserIds: readonly string[],
  about: { isAdmin: boolean },
  known: ReadonlyMap<string, OnePerson>,
  grants?: FullNameGrants
): Promise<{
  allowed: Set<string>
  people: ReadonlyMap<string, OnePerson>
  roles?: RoleScopes
}> {
  const allowed = new Set<string>()
  if (about.isAdmin)
    return { allowed: new Set(playerUserIds), people: new Map() }
  const asked = [...new Set(playerUserIds)]
  if (asked.includes(actorUserId)) allowed.add(actorUserId)
  const others = asked.filter(id => id !== actorUserId)
  if (others.length === 0) return { allowed, people: new Map() }
  const gathered = await onePeople(db, [
    ...(grants == null ? [actorUserId] : []),
    ...others.filter(id => known.get(id)?.userIds.includes(id) !== true)
  ])
  const players = new Map(
    others.map(id => [
      id,
      known.get(id)?.userIds.includes(id) === true
        ? known.get(id)!
        : gathered.get(id)!
    ])
  )
  const children =
    grants?.children ??
    (await readerChildren(db, gathered.get(actorUserId)!.userIds))
  for (const [id, player] of players)
    if (
      player.userIds.includes(actorUserId) ||
      player.userIds.some(row => children.has(row))
    )
      allowed.add(id)
  const remaining = [...players].filter(([id]) => !allowed.has(id))
  if (remaining.length === 0) return { allowed, people: players }
  const scopes = grants?.roles ?? (await roleScopes(db, actorUserId, false))
  const staffOf = grants?.staffOf ?? staffTeams(scopes)
  if (staffOf.length === 0) return { allowed, people: players, roles: scopes }
  const rows = remaining.flatMap(([, player]) => player.userIds)
  const [plays, held] = await Promise.all([
    db
      .selectFrom('memberships')
      .select(['user_id', 'team_id'])
      .where('user_id', '=', anyOf(rows))
      .where('is_player', '=', true)
      .where('team_id', '=', anyOf(staffOf))
      .execute(),
    grants?.staffHeld ?? openAddsOf(db, staffOf)
  ])
  const teamsByRow = new Map<string, string[]>()
  for (const play of plays) listUnder(teamsByRow, play.user_id, play.team_id)
  for (const [id, player] of remaining)
    if (
      player.userIds.some(row =>
        (teamsByRow.get(row) ?? []).some(
          team =>
            !player.userIds.some(other => held.get(team)?.has(other) === true)
        )
      )
    )
      allowed.add(id)
  return { allowed, people: players, roles: scopes }
}

/** The rows these rows are a guardian or family of, as linked. */
async function readerChildren(
  db: Kysely<Database>,
  rows: readonly string[]
): Promise<Set<string>> {
  const links = await db
    .selectFrom('user_links')
    .select('related_user_id')
    .where('user_id', '=', anyOf(rows))
    .where('kind', 'in', ['guardian', 'family'])
    .execute()
  return new Set(links.map(row => row.related_user_id))
}

/** The teams a reader's staff roles reach, whose players they name in full. */
function staffTeams(scopes: RoleScopes): string[] {
  return [
    ...new Set(
      (['admin', 'coach', 'assistant', 'scorekeeper'] as const).flatMap(
        role => [...scopes[role].teamIds]
      )
    )
  ]
}

/**
 * What `mayViewFullNames` reads about the reader alone, whoever it is asked
 * about: their rows, the people they are a guardian or family of, their
 * roles, the teams they are staff of and those teams' open adds, and whether
 * their own account is open. A caller that names many lists for one reader
 * in a short while (the search socket) reads these once with
 * `fullNameGrants` and hands them back in; they are as fresh as that read.
 */
export interface FullNameGrants {
  readerUserId: string
  reader: OnePerson
  children: ReadonlySet<string>
  roles: RoleScopes
  staffOf: readonly string[]
  staffHeld: ReadonlyMap<string, Set<string>>
  /** Open, not closed into another, and able to sign in. */
  standing: boolean
}

/** `FullNameGrants` for this reader, in two round trips after their roles. */
export async function fullNameGrants(
  db: Kysely<Database>,
  readerUserId: string
): Promise<FullNameGrants> {
  const [people, roles, standing] = await Promise.all([
    onePeople(db, [readerUserId]),
    roleScopes(db, readerUserId, false),
    readerStanding(db, readerUserId)
  ])
  const reader = people.get(readerUserId)!
  const staffOf = staffTeams(roles)
  const [children, staffHeld] = await Promise.all([
    readerChildren(db, reader.userIds),
    staffOf.length === 0
      ? new Map<string, Set<string>>()
      : openAddsOf(db, staffOf)
  ])
  return {
    readerUserId,
    reader,
    children,
    roles,
    staffOf,
    staffHeld,
    standing
  }
}

/** Whether a reader's own account is open, not closed into another, and signs in. */
async function readerStanding(
  db: Kysely<Database>,
  readerUserId: string
): Promise<boolean> {
  const standing = await db
    .selectFrom('users')
    .select(['disabled_at', 'merged_into', 'login_enabled'])
    .where('id', '=', readerUserId)
    .executeTakeFirst()
  return (
    standing != null &&
    standing.disabled_at == null &&
    standing.merged_into == null &&
    standing.login_enabled
  )
}

/**
 * Whether this reader may **see** this person's full name: `mayViewFullNames`
 * of one.
 */
export async function mayViewFullName(
  db: Kysely<Database>,
  readerUserId: string,
  userId: string,
  about: { isAdmin: boolean },
  known?: ReadonlyMap<string, OnePerson>
): Promise<boolean> {
  return (await mayViewFullNames(db, readerUserId, [userId], about, known)).has(
    userId
  )
}

/**
 * Whether this reader may **see** each person's full name: whoever may change
 * it (`mayEditNames`), and whoever manages the people (`canManagePeople`) of
 * a level whose people list shows the person. Seeing never grants changing:
 * everything that changes a name, or reads its halves to change them, asks
 * `mayEditName(s)`.
 *
 * The level rule is the person profile's: a level's administrators, coaches
 * and assistants (`roleScopes`, carried down from league to division to team)
 * read in full everybody they may open as a person from it (`onPeopleList`:
 * its people list, and on a division or league also the players of its teams,
 * whom that list leaves out):
 *
 * - its members (a team's memberships, player or not; `division_members`;
 *   `league_members`), its role holders (`scope_roles`) and its followers;
 * - the players of its teams and their guardians and family (a `guardian` or
 *   `family` link), through the teams the players play on now;
 * - on a team's list, the members and role holders of the divisions and league
 *   above it, and on a division's, its league's;
 * - for a league administrator, the league's umpires, whose profile they open.
 *
 * A team that holds a person, or the player they guard, only by an open add
 * does not put them on its list. A disabled person stays on a list only as a
 * team's member or a player. An external team's people are its custodian's
 * administrators', as `canAdminister` says. A reader whose own account is
 * disabled, closed into another or unable to sign in gets the `mayEditNames`
 * answer alone.
 *
 * A fixed number of queries whatever the length of the list; `known` is
 * passed through to `mayEditNames`, and the rows and roles it read on the way
 * are reused. `grants`, this reader's `fullNameGrants`, saves reading what
 * depends on the reader alone.
 */
export async function mayViewFullNames(
  db: Kysely<Database>,
  readerUserId: string,
  userIds: readonly string[],
  about: { isAdmin: boolean },
  known: ReadonlyMap<string, OnePerson> = new Map(),
  grants?: FullNameGrants
): Promise<Set<string>> {
  // Another reader's grants are nobody's here.
  const own = grants?.readerUserId === readerUserId ? grants : undefined
  // With the reader's grants in hand, whether the level rule can say yes is
  // known before anybody is read: if it can, the people's levels are read
  // while their edit rights are, for everybody but the reader, rather than
  // after for whoever those leave.
  let people = known
  let speculated: ReturnType<typeof peopleListLevels> | undefined
  const others = [...new Set(userIds)].filter(id => id !== readerUserId)
  if (
    own != null &&
    !about.isAdmin &&
    own.standing &&
    managesAny(own.roles) &&
    others.length > 0
  ) {
    const gathered = await onePeople(
      db,
      others.filter(id => known.get(id)?.userIds.includes(id) !== true)
    )
    people = new Map([...gathered, ...known])
    speculated = peopleListLevels(db, others, people)
    speculated.catch(() => undefined)
  }
  const edit = await nameAuthority(
    db,
    readerUserId,
    userIds,
    about,
    people,
    own
  )
  const { allowed } = edit
  const asked = [...new Set(userIds)].filter(id => !allowed.has(id))
  if (asked.length === 0) return allowed

  if (!(own?.standing ?? (await readerStanding(db, readerUserId))))
    return allowed
  const roles =
    own?.roles ?? edit.roles ?? (await roleScopes(db, readerUserId, false))
  if (!managesAny(roles)) return allowed
  const manages = managedScopes(roles)

  const { levels, external } = await (speculated ??
    peopleListLevels(db, asked, new Map([...edit.people, ...known])))
  const administers = (custodian: Custodian): boolean =>
    custodian.type === 'league'
      ? roles.admin.leagueIds.has(custodian.id)
      : custodian.type === 'division'
        ? roles.admin.divisionIds.has(custodian.id)
        : roles.admin.teamIds.has(custodian.id)
  for (const [id, level] of levels) {
    const managed =
      [...level.leagueIds].some(league => manages.leagueIds.has(league)) ||
      [...level.divisionIds].some(division =>
        manages.divisionIds.has(division)
      ) ||
      [...level.teamIds].some(team => {
        if (manages.teamIds.has(team)) return true
        const custodian = external.get(team)
        return custodian != null && administers(custodian)
      }) ||
      [...level.umpireLeagueIds].some(league =>
        roles.admin.leagueIds.has(league)
      )
    if (managed) allowed.add(id)
  }
  return allowed
}

/** The leagues, divisions and teams a reader manages people on. */
function managedScopes(roles: RoleScopes): ScopeSet {
  const manages = emptyScopes()
  for (const role of ['admin', 'coach', 'assistant'] as const)
    for (const key of ['leagueIds', 'divisionIds', 'teamIds'] as const)
      for (const id of roles[role][key]) manages[key].add(id)
  return manages
}

/** Whether a reader manages people anywhere. */
function managesAny(roles: RoleScopes): boolean {
  const manages = managedScopes(roles)
  return (
    manages.leagueIds.size > 0 ||
    manages.divisionIds.size > 0 ||
    manages.teamIds.size > 0
  )
}

/**
 * Which of these readers may **see** this one person's full name: each
 * reader's own `mayViewFullNames` of that person, asked the other way round
 * so that many readers take a fixed number of queries, not a set each. The
 * person's rows, the teams they play on, their open adds and the levels whose
 * people lists hold them are read once; the readers' rows, guardian and family
 * links, standing and roles are read for all of them together.
 */
export async function mayViewFullNameOf(
  db: Kysely<Database>,
  userId: string,
  readers: ReadonlyArray<{ userId: string; isAdmin: boolean }>
): Promise<Set<string>> {
  const allowed = new Set<string>()
  // `nameAuthority`: a site admin, and the person themself.
  for (const reader of readers)
    if (reader.isAdmin || reader.userId === userId) allowed.add(reader.userId)
  let rest = [
    ...new Set(
      readers.map(reader => reader.userId).filter(id => !allowed.has(id))
    )
  ]
  if (rest.length === 0) return allowed
  const gathered = await onePeople(db, [userId, ...rest])
  const person = gathered.get(userId)!
  const rowsOf = (id: string): string[] => gathered.get(id)?.userIds ?? [id]
  // Another of their own rows, or a guardian or family of one of them.
  for (const id of rest) if (person.userIds.includes(id)) allowed.add(id)
  rest = rest.filter(id => !allowed.has(id))
  if (rest.length === 0) return allowed
  const linked = new Set(
    (
      await db
        .selectFrom('user_links')
        .select('user_id')
        .where('related_user_id', '=', anyOf(person.userIds))
        .where('kind', 'in', ['guardian', 'family'])
        .where('user_id', '=', anyOf(rest.flatMap(rowsOf)))
        .execute()
    ).map(row => row.user_id)
  )
  for (const id of rest)
    if (rowsOf(id).some(row => linked.has(row))) allowed.add(id)
  rest = rest.filter(id => !allowed.has(id))
  if (rest.length === 0) return allowed

  const roles = await roleScopesForUsers(db, rest)
  // Staff of a team the person plays on, unless an open add alone holds them
  // there.
  const plays = await db
    .selectFrom('memberships')
    .select('team_id')
    .where('user_id', '=', anyOf(person.userIds))
    .where('is_player', '=', true)
    .execute()
  const playTeams = [...new Set(plays.map(play => play.team_id))]
  const held = await openAddsOf(db, playTeams)
  const settled = new Set(
    playTeams.filter(
      team => !person.userIds.some(row => held.get(team)?.has(row) === true)
    )
  )
  for (const id of rest)
    if (
      (['admin', 'coach', 'assistant', 'scorekeeper'] as const).some(role =>
        [...roles.get(id)![role].teamIds].some(team => settled.has(team))
      )
    )
      allowed.add(id)
  rest = rest.filter(id => !allowed.has(id))
  if (rest.length === 0) return allowed

  // `mayViewFullNames`: managers of a level whose people list holds them, if
  // their own account stands.
  const standing = new Set(
    (
      await db
        .selectFrom('users')
        .select('id')
        .where('id', '=', anyOf(rest))
        .where('disabled_at', 'is', null)
        .where('merged_into', 'is', null)
        .where('login_enabled', '=', true)
        .execute()
    ).map(row => row.id)
  )
  const manages = new Map<string, ScopeSet>()
  for (const id of rest) {
    if (!standing.has(id)) continue
    const scopes = emptyScopes()
    for (const role of ['admin', 'coach', 'assistant'] as const)
      for (const key of ['leagueIds', 'divisionIds', 'teamIds'] as const)
        for (const level of roles.get(id)![role][key]) scopes[key].add(level)
    if (
      scopes.leagueIds.size > 0 ||
      scopes.divisionIds.size > 0 ||
      scopes.teamIds.size > 0
    )
      manages.set(id, scopes)
  }
  if (manages.size === 0) return allowed
  const level = (
    await peopleListLevels(db, [userId], new Map([[userId, person]]))
  ).levels.get(userId)!
  const external = await externalCustodians(db, [...level.teamIds])
  for (const [id, scopes] of manages) {
    const admin = roles.get(id)!.admin
    const administers = (custodian: Custodian): boolean =>
      custodian.type === 'league'
        ? admin.leagueIds.has(custodian.id)
        : custodian.type === 'division'
          ? admin.divisionIds.has(custodian.id)
          : admin.teamIds.has(custodian.id)
    if (
      [...level.leagueIds].some(league => scopes.leagueIds.has(league)) ||
      [...level.divisionIds].some(division =>
        scopes.divisionIds.has(division)
      ) ||
      [...level.teamIds].some(team => {
        if (scopes.teamIds.has(team)) return true
        const custodian = external.get(team)
        return custodian != null && administers(custodian)
      }) ||
      [...level.umpireLeagueIds].some(league => admin.leagueIds.has(league))
    )
      allowed.add(id)
  }
  return allowed
}

/**
 * Everybody this reader might read in full (`mayViewFullNames`), and maybe
 * more, but never fewer: what a search over every account narrows to before
 * it asks, so that the asking is bounded by the reader's own reach and not
 * the site's. Undefined for a site admin, who reads everybody.
 *
 * Read after the reader's roles in one query: the reader and the people they
 * are a guardian or family of; and on every level any role of theirs reaches
 * (carried down, as `roleScopes` carries it, with the external teams such a
 * level keeps, the teams closed into those, and the divisions and leagues above
 * them), the members,
 * division and league members, role holders, followers and umpires, with
 * anybody a guardian or family link joins to one of them, through every row
 * closed into another, each by the open row.
 *
 * With `among`, only those of them it holds: the query returns the
 * intersection, not the whole reach.
 *
 * Planned without JIT (`withoutJit`): its recursive unions estimate millions
 * of rows, so Postgres compiled the read, which takes a millisecond, for
 * 1.8 s a call, and for over a minute on a loaded machine.
 */
export async function fullNameReach(
  db: Kysely<Database>,
  readerUserId: string,
  about: { isAdmin: boolean },
  among?: readonly string[]
): Promise<Set<string> | undefined> {
  if (about.isAdmin) return undefined
  if (among?.length === 0) return new Set()
  const narrowed =
    among == null ? sql`` : sql`where id = any(${[...among]}::text[])`
  const roles = await roleScopes(db, readerUserId, false)
  const ids = (key: keyof ScopeSet): string[] => [
    ...new Set(ROLES.flatMap(role => [...roles[role][key]]))
  ]
  const leagues = ids('leagueIds')
  const divisions = ids('divisionIds')
  const teams = ids('teamIds')
  const levels = [...leagues, ...divisions, ...teams]
  const reachQuery = sql<{ id: string }>`
    with recursive
    parents as (
      select division_id, team_id from division_teams
      union
      select division_id, team_id from division_team_parents
    ),
    role_divisions as (
      select unnest(${divisions}::text[]) as id
      union
      select id from divisions where league_id = any(${leagues}::text[])
    ),
    role_teams as (
      select unnest(${teams}::text[]) as id
      union
      select team_id from parents
        where division_id in (select id from role_divisions)
      union
      select id from teams where league_id = any(${leagues}::text[])
      union
      select id from teams
        where kind = 'external' and custodian_id = any(${levels}::text[])
    ),
    -- With every team closed into one of them, whose people it took.
    level_teams as (
      select id from role_teams
      union
      select t.id from teams t join level_teams l on t.merged_into = l.id
    ),
    level_divisions as (
      select id from role_divisions
      union
      select division_id from parents
        where team_id in (select id from level_teams)
    ),
    level_leagues as (
      select unnest(${leagues}::text[]) as id
      union
      select league_id from teams
        where id in (select id from level_teams) and league_id is not null
      union
      select league_id from divisions
        where id in (select id from level_divisions) and league_id is not null
    ),
    level_ids as (
      select id from level_teams
      union select id from level_divisions
      union select id from level_leagues
    ),
    seed as (
      select ${readerUserId}::text as id
      union
      select user_id from memberships
        where team_id in (select id from level_teams)
      union
      select user_id from division_members
        where division_id in (select id from level_divisions)
      union
      select user_id from league_members
        where league_id in (select id from level_leagues)
      union
      select user_id from scope_roles
        where scope_id in (select id from level_ids)
      union
      select user_id from follows where group_id in (select id from level_ids)
      union
      select user_id from league_umpires
        where league_id in (select id from level_leagues)
    ),
    up as (
      select id from seed
      union
      select u.merged_into from users u join up on u.id = up.id
        where u.merged_into is not null
    ),
    rows_of as (
      select id from up
      union
      select u.id from users u join rows_of r on u.merged_into = r.id
    ),
    linked as (
      select id from rows_of
      union
      select related_user_id from user_links
        where kind in ('guardian', 'family')
          and user_id in (select id from rows_of)
      union
      select user_id from user_links
        where kind in ('guardian', 'family')
          and related_user_id in (select id from rows_of)
    ),
    reach as (
      select id from linked
      union
      select u.merged_into from users u join reach r on u.id = r.id
        where u.merged_into is not null
    )
    select id from reach ${narrowed}`
  const { rows } = await withoutJit(
    db,
    async trx => await reachQuery.execute(trx)
  )
  return new Set(rows.map(row => row.id))
}

/**
 * Runs `read` with the planner's JIT off: in a transaction of its own, or in
 * the caller's, whose setting it puts back once `read` has finished. A read
 * that fails leaves the caller's transaction to roll back, setting and all.
 * Local to a transaction, it holds through a transaction-mode pooler, where a
 * session's setting would not.
 */
export async function withoutJit<T>(
  db: Kysely<Database>,
  read: (db: Kysely<Database>) => Promise<T>
): Promise<T> {
  if (!db.isTransaction)
    return await db.transaction().execute(async trx => {
      await sql`select set_config('jit', 'off', true)`.execute(trx)
      return await read(trx)
    })
  const { rows } = await sql<{ jit: string }>`
    select current_setting('jit') as jit, set_config('jit', 'off', true)
  `.execute(db)
  const result = await read(db)
  await sql`select set_config('jit', ${rows[0].jit}, true)`.execute(db)
  return result
}

/** The levels whose people lists hold one person, as `peopleListLevels` reads them. */
interface ListLevels extends ScopeSet {
  /** The leagues they umpire for, whose administrators open their profile. */
  umpireLeagueIds: Set<string>
}

/**
 * Every level each of these people may be opened from (`onPeopleList`: its
 * people list, or for a division or league, playing on a team it reaches),
 * keyed by the id asked about, in a fixed number of reads however many there
 * are: each person's rows (`onePeople`), the players they guard
 * (`guardedPeopleOfEach`), their memberships and those players', their division
 * and league memberships, roles, follows and umpiring, which of them are
 * disabled, the open adds of the teams they and their players are members
 * of or follow, and the levels above the teams they and their players play
 * on and below the levels they belong to. A team an open add brought a person
 * to (`openArrivalsOf`) is on none of their levels, however a division or league
 * above it would carry them down, unless something the add did not bring put
 * them on it: a role on it, or a settled player of it they guard. Somebody
 * the add found on the team already stays where they were.
 *
 * With them, the custodian of each external team any of those levels holds
 * (`externalCustodians`), and maybe of a few more.
 */
async function peopleListLevels(
  db: Kysely<Database>,
  asked: readonly string[],
  known: ReadonlyMap<string, OnePerson>
): Promise<{
  levels: Map<string, ListLevels>
  external: Map<string, Custodian>
}> {
  const gathered = await onePeople(
    db,
    asked.filter(id => known.get(id)?.userIds.includes(id) !== true)
  )
  const people = new Map(
    asked.map(id => [
      id,
      known.get(id)?.userIds.includes(id) === true
        ? known.get(id)!
        : gathered.get(id)!
    ])
  )
  const guarded = await guardedPeopleOfEach(db, people)
  const ownRows = [...people.values()].flatMap(person => person.userIds)
  const childRows = [...guarded.values()].flatMap(children =>
    children.flatMap(child => child.userIds)
  )
  const [
    memberships,
    divisionMembers,
    leagueMembers,
    roleRows,
    followRows,
    umpireRows,
    disabledRows
  ] = await Promise.all([
    db
      .selectFrom('memberships')
      .select(['user_id', 'team_id', 'is_player'])
      .where('user_id', '=', anyOf([...ownRows, ...childRows]))
      .execute(),
    db
      .selectFrom('division_members')
      .select(['user_id', 'division_id'])
      .where('user_id', '=', anyOf(ownRows))
      .execute(),
    db
      .selectFrom('league_members')
      .select(['user_id', 'league_id'])
      .where('user_id', '=', anyOf(ownRows))
      .execute(),
    db
      .selectFrom('scope_roles')
      .select(['user_id', 'scope_type', 'scope_id'])
      .where('user_id', '=', anyOf(ownRows))
      .execute(),
    db
      .selectFrom('follows')
      .select(['user_id', 'group_type', 'group_id'])
      .where('user_id', '=', anyOf(ownRows))
      .execute(),
    db
      .selectFrom('league_umpires')
      .select(['user_id', 'league_id'])
      .where('user_id', '=', anyOf(ownRows))
      .execute(),
    db
      .selectFrom('users')
      .select('id')
      .where(
        'id',
        '=',
        anyOf([...new Set([...people.values()].map(person => person.userId))])
      )
      .where('disabled_at', 'is not', null)
      .execute()
  ])
  const disabled = new Set(disabledRows.map(row => row.id))
  const byRow = <T extends { user_id: string }>(
    rows: readonly T[]
  ): Map<string, T[]> => {
    const map = new Map<string, T[]>()
    for (const row of rows) {
      const list = map.get(row.user_id)
      if (list == null) map.set(row.user_id, [row])
      else list.push(row)
    }
    return map
  }
  const membershipsOf = byRow(memberships)
  const divisionMembersOf = byRow(divisionMembers)
  const leagueMembersOf = byRow(leagueMembers)
  const rolesOf = byRow(roleRows)
  const followsOf = byRow(followRows)
  const umpiresOf = byRow(umpireRows)
  const of = <T>(map: Map<string, T[]>, rows: readonly string[]): T[] =>
    rows.flatMap(row => map.get(row) ?? [])

  // What the levels a person belongs to carry down: a division's members and
  // role holders are on its teams' lists, a league's on its divisions' and
  // teams' too.
  const belongs = new Map<string, ScopeSet>()
  for (const [id, person] of people) {
    const set = emptyScopes()
    if (!disabled.has(person.userId)) {
      for (const row of of(divisionMembersOf, person.userIds))
        set.divisionIds.add(row.division_id)
      for (const row of of(leagueMembersOf, person.userIds))
        set.leagueIds.add(row.league_id)
      for (const row of of(rolesOf, person.userIds)) {
        if (row.scope_type === 'league') set.leagueIds.add(row.scope_id)
        if (row.scope_type === 'division') set.divisionIds.add(row.scope_id)
        if (row.scope_type === 'team') set.teamIds.add(row.scope_id)
      }
    }
    belongs.set(id, set)
  }
  // Carried down while the teams below are read: `belongs` is filled in
  // place, and read only once both are done.
  const inherited = inheritSets(db, [...belongs.values()])
  inherited.catch(() => undefined)

  const followedTeams = followRows
    .filter(row => row.group_type === 'team')
    .map(row => row.group_id)
  // Only the teams memberships settle people on and the teams they follow are
  // read, with their open adds; the teams a division or league carries down
  // count for the comparison alone.
  const teamIds = [
    ...new Set([...memberships.map(row => row.team_id), ...followedTeams])
  ]
  // The levels above every team a membership names are read with the
  // teams: those they play on are among them.
  const [teams, parents] =
    teamIds.length === 0
      ? [[], []]
      : await Promise.all([
          db
            .selectFrom('teams')
            .select(['id', 'league_id', 'merged_into'])
            .where('id', '=', anyOf(teamIds))
            .execute(),
          db
            .selectFrom(permissionParents(db))
            .innerJoin(
              'divisions',
              'divisions.id',
              'permission_parents.division_id'
            )
            .select([
              'permission_parents.team_id',
              'permission_parents.division_id',
              'divisions.league_id'
            ])
            .where('permission_parents.team_id', '=', anyOf(teamIds))
            .execute()
        ])
  const teamOf = new Map(teams.map(team => [team.id, team]))
  const openTeams = teams
    .filter(team => team.merged_into == null)
    .map(team => team.id)
  await inherited
  // Every open add keeps its membership from settling them, and so what it
  // carries up and to their family; only the adds that brought somebody to a
  // team take it off their levels: one who was on it already, in another
  // role, stays where they were (`openArrivalsOf`). The custodians are read
  // beside them, of every team a level could hold: the teams carried down,
  // the teams read here and the teams those were closed into.
  const [held, arrived, external] = await Promise.all([
    openAddsOf(db, openTeams),
    openArrivalsOf(db, openTeams),
    externalCustodians(db, [
      ...new Set([
        ...[...belongs.values()].flatMap(set => [...set.teamIds]),
        ...teamIds,
        ...teams.flatMap(team => team.merged_into ?? [])
      ])
    ])
  ])
  const holds = (
    by: ReadonlyMap<string, Set<string>>,
    team: string,
    rows: readonly string[]
  ): boolean => rows.some(row => by.get(team)?.has(row) === true)
  /** The open teams these rows' memberships settle them on, players only or not. */
  const settledOn = (rows: readonly string[], players: boolean): string[] =>
    of(membershipsOf, rows)
      .filter(row => !players || row.is_player)
      .map(row => row.team_id)
      .filter(
        team =>
          teamOf.has(team) &&
          teamOf.get(team)!.merged_into == null &&
          !holds(held, team, rows)
      )

  /** The teams an open add brought these rows to. */
  const heldOn = (rows: readonly string[]): string[] =>
    of(membershipsOf, rows)
      .map(row => row.team_id)
      .filter(team => holds(arrived, team, rows))

  // The players' teams, and their children's, reach the levels above them.
  const playing = new Map<string, { own: string[]; children: string[] }>()
  for (const [id, person] of people) {
    const children = disabled.has(person.userId)
      ? []
      : (guarded.get(id) ?? []).flatMap(child => settledOn(child.userIds, true))
    playing.set(id, { own: settledOn(person.userIds, true), children })
  }
  const above = new Map<string, Array<(typeof parents)[number]>>()
  for (const row of parents) {
    const list = above.get(row.team_id)
    if (list == null) above.set(row.team_id, [row])
    else list.push(row)
  }

  const levels = new Map<string, ListLevels>()
  for (const [id, person] of people) {
    const level: ListLevels = {
      ...belongs.get(id)!,
      umpireLeagueIds: new Set()
    }
    for (const team of settledOn(person.userIds, false)) level.teamIds.add(team)
    const { own, children } = playing.get(id)!
    for (const team of [...own, ...children]) {
      level.teamIds.add(team)
      const league = teamOf.get(team)?.league_id
      if (league != null) level.leagueIds.add(league)
      for (const row of above.get(team) ?? []) {
        level.divisionIds.add(row.division_id)
        if (row.league_id != null) level.leagueIds.add(row.league_id)
      }
    }
    if (!disabled.has(person.userId))
      for (const row of of(followsOf, person.userIds)) {
        if (row.group_type === 'league') level.leagueIds.add(row.group_id)
        if (row.group_type === 'division') level.divisionIds.add(row.group_id)
        if (row.group_type === 'team') {
          // A follow of a team since merged follows the team it became.
          const team = teamOf.get(row.group_id)
          level.teamIds.add(team?.merged_into ?? row.group_id)
        }
      }
    for (const row of of(umpiresOf, person.userIds))
      level.umpireLeagueIds.add(row.league_id)
    // A team an open add brought them to is on none of their levels by that
    // add, by a follow of it, or by a division or league carried down to it.
    // It stays when something the add did not bring put them there: a role
    // on it, or a settled player of it they guard.
    const kept = new Set([
      ...children,
      ...(disabled.has(person.userId)
        ? []
        : of(rolesOf, person.userIds)
            .filter(row => row.scope_type === 'team')
            .map(row => row.scope_id))
    ])
    for (const team of heldOn(person.userIds))
      if (!kept.has(team)) level.teamIds.delete(team)
    levels.set(id, level)
  }
  return { levels, external }
}

/** Whose administrators manage an external team's people. */
interface Custodian {
  type: 'league' | 'division' | 'team'
  id: string
}

/**
 * The custodian of each external team among these, as `canAdminister` reads
 * it: a division, a league, or a full team; a placeholder kept by another
 * placeholder, or by nobody, has none. Two reads however many teams.
 */
async function externalCustodians(
  db: Kysely<Database>,
  teamIds: readonly string[]
): Promise<Map<string, Custodian>> {
  const custodians = new Map<string, Custodian>()
  if (teamIds.length === 0) return custodians
  const external = await db
    .selectFrom('teams')
    .select(['id', 'custodian_type', 'custodian_id'])
    .where('id', '=', anyOf(teamIds))
    .where('kind', '=', 'external')
    .execute()
  const keptByTeams = external
    .filter(team => team.custodian_type === 'team' && team.custodian_id != null)
    .map(team => team.custodian_id!)
  const full = new Set(
    keptByTeams.length === 0
      ? []
      : (
          await db
            .selectFrom('teams')
            .select('id')
            .where('id', '=', anyOf(keptByTeams))
            .where('kind', '=', 'full')
            .execute()
        ).map(team => team.id)
  )
  for (const team of external) {
    if (team.custodian_type == null || team.custodian_id == null) continue
    if (team.custodian_type === 'team' && !full.has(team.custodian_id)) continue
    custodians.set(team.id, {
      type: team.custodian_type,
      id: team.custodian_id
    })
  }
  return custodians
}

/**
 * The teams a person plays on that stand to them as theirs: `teamsPlayedOnNow`
 * less those holding them only by an open add. What a right over the person
 * themself reads, so a new one is safe without knowing about adds.
 */
export async function settledTeams(
  db: Kysely<Database>,
  userIds: readonly string[]
): Promise<string[]> {
  const [plays, held] = await Promise.all([
    teamsPlayedOnNow(db, userIds),
    openAddTeams(db, userIds)
  ])
  return plays.filter(team => !held.includes(team))
}

/** Legacy team-follow listing, separate from private team visibility. */
export async function canReadFollowedTeam(
  db: Kysely<Database>,
  userId: string,
  teamId: string
): Promise<boolean> {
  const row = await db
    .selectFrom('team_follows')
    .select('team_id')
    .where('user_id', '=', userId)
    .where('team_id', '=', teamId)
    .executeTakeFirst()
  return row != null
}
