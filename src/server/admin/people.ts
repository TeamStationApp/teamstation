import { type Kysely, type RawBuilder, sql, type Transaction } from 'kysely'

import { conflict } from '../../common/errors'
import type { GroupRef } from '../../common/groupCreation'
import type { PlayerAddTerms } from '../../common/notifications'
import { signOutEverywhere } from '../auth/sessions'
import { lockBlockPolicy } from '../chat/blocks'
import { mergeChats } from '../chat/dms'
import { notifyChatUser } from '../chat/membershipLog'
import { lockKeys } from '../db/advisoryLocks'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import { effectiveAdminIds, requireAdministrator } from '../groups/adminGuard'
import { MAX_MERGE_DEPTH, peopleOf } from '../openAdds'
import {
  assertMergeScoringSafe,
  assertMergeStillSafe,
  lookAtMerge
} from '../scoring/mergeConflicts'
import { notifyLiveGamesRenamed } from '../socket/gameChanges'
import { noteScopeChange } from '../socket/syncRevision'
import { rowsOfPeople } from '../teams/teamStaff'
import { ensureGumboId } from '../users/insertUser'
import { survivorsOf, UnresolvedAccount } from '../users/survivors'

/**
 * Every row that is one person.
 *
 * A merged account is closed rather than deleted — `users.merged_into` points
 * at whoever it became — and nothing moves underneath it: the plays, the stat
 * lines and the team memberships stay where they were written, under the id
 * that was current at the time. That is deliberate, because an id already
 * handed out has to keep resolving and because a merge has to be undoable.
 *
 * It means a read that wants everything a person has done cannot ask about one
 * id. It has to ask about all of them, which is what this is for: the survivor,
 * and every row that has been merged into them, however long the chain.
 *
 * Jordan Pujols is why. An import issues a player id per team, so five teams
 * over two years made five people out of one child, and each of his pages knew
 * about one fifth of him.
 */
export interface OnePerson {
  /** The row still open, which is the one to answer as. */
  userId: string
  /** That row and every one closed into it, for a query to sum over. */
  userIds: string[]
}

/**
 * Every row of each of these people, in one query however long their chains:
 * each row asked about, keyed by itself, as the open row it is now and every
 * row closed into that one, the open row first.
 *
 * This is `peopleOf`, the walk open adds and name formats read, so that every
 * reader resolves a merged person the same way. It lives beside open adds
 * because migrations read name formats and must not load the server.
 */
export async function onePeople(
  db: Kysely<Database>,
  userIds: readonly string[]
): Promise<Map<string, OnePerson>> {
  return await peopleOf(db, userIds)
}

/** `onePeople` of one row. */
export async function onePerson(
  db: Kysely<Database>,
  userId: string
): Promise<OnePerson> {
  const people = await onePeople(db, [userId])
  return people.get(userId)!
}

/**
 * The open row that `userId` is now: itself when it is open, otherwise the row
 * at the end of its chain of merges.
 *
 * Undefined when the walk does not reach an open row within `MAX_MERGE_DEPTH`
 * steps — a loop, or a chain too long to be anything but a mistake — and when
 * there is no such row at all. Signing in follows this, so a row it cannot
 * settle is answered as nobody rather than as a closed row.
 */
export async function openRowOf(
  db: Kysely<Database>,
  userId: string
): Promise<string | undefined> {
  let at = userId
  for (let step = 0; step <= MAX_MERGE_DEPTH; step += 1) {
    const row = await db
      .selectFrom('users')
      .select(['merged_into'])
      .where('id', '=', at)
      .executeTakeFirst()
    if (row == null) return undefined
    if (row.merged_into == null) return at
    at = row.merged_into
  }
  return undefined
}

/**
 * Closes one row into another: the merge itself.
 *
 * The closing row is signed out of everything at the same moment
 * (`signOutEverywhere`): every device signed in as it has to sign in again,
 * and the address it signs in with, either row's, lands on the row kept. Its
 * addresses stay where they are — a merge moves no data — and sign-in follows
 * `merged_into` from the address to the open row instead.
 *
 * The memberships move with it. A membership is a person on a team — the
 * jersey, the positions, the role — and leaving it under a closed row is what
 * took 31 children off six rosters the first time this ran: every roster asks
 * for people who are still open, so a child whose surviving row belonged to
 * another team simply vanished from the team they actually play for.
 *
 * Where the survivor is already on that team, the two rows are one row: the
 * survivor's is kept, and anything only the closing row had — a jersey, the
 * positions, being a player at all — is copied onto it first. Two rows for one
 * child on one team is the thing being undone, and a number nobody typed twice
 * should not be what it costs.
 *
 * Nothing is written when `keeping` has already been closed into `closing`,
 * directly or through other rows. The two are one person already, and closing
 * `closing` too would leave no row open: each would name the other, and every
 * walk up the chain would stop on whichever row it reached second. Doing
 * nothing rather than throwing, because every caller runs many merges one after
 * another, and `tidyClosedRows` has to pass by a loop that is already in the
 * data rather than stop the run it is part of.
 *
 * Each merge is one transaction holding one lock that every merge takes, so the
 * check and the writes cannot be split by another merge: two run at once in
 * opposite directions each passed the check and wrote the loop between them.
 * One lock for all merges rather than one per row, because a loop can run
 * through rows neither merge names.
 *
 * A caller already in a transaction has its own used, and it must be read
 * committed: under a stricter level the transaction's snapshot predates the
 * lock, the check reads the chain as it was before another merge committed,
 * and the loop is written anyway. Anything else is refused with an error. The
 * lock is then held until the caller's transaction ends, so every other merge
 * waits for it.
 *
 * `closed` says whether the row was closed: false for a row closed into itself
 * and for a merge refused because it would close a loop. `moved` counts the
 * team rows that went with it.
 */
export async function closeInto(
  db: Kysely<Database>,
  closing: string,
  keeping: string,
  options: MergeOptions = {}
): Promise<Merge> {
  const nothing: Merge = { closed: false, moved: 0 }
  if (closing === keeping) return nothing
  const merge = async (trx: Transaction<Database>): Promise<Merge> => {
    const look =
      options.bounded === true
        ? await lookAtMerge(
            trx,
            (await onePerson(trx, closing)).userIds,
            (await onePerson(trx, keeping)).userIds
          )
        : undefined
    await lockKeys(trx, [
      'creation:parent-graph',
      'node:administration',
      MERGE_LOCK
    ])
    await lockBlockPolicy(trx, true)
    if (await closedInto(trx, keeping, closing)) return nothing
    await options.afterLocks?.(trx)
    const user = await trx
      .selectFrom('users')
      .select(['login_enabled', 'disabled_at', 'merged_into', 'is_admin'])
      .where('id', '=', closing)
      .executeTakeFirst()
    const active =
      user?.login_enabled === true &&
      user.disabled_at == null &&
      user.merged_into == null
    const roles = active
      ? await trx
          .selectFrom('scope_roles')
          .select(['scope_type', 'scope_id'])
          .where('user_id', '=', closing)
          .where('role', '=', 'admin')
          .execute()
      : []
    const owners = active
      ? await trx
          .selectFrom('memberships')
          .select('team_id')
          .where('user_id', '=', closing)
          .where('role', 'in', ['owner', 'manager'])
          .execute()
      : []
    const refs: GroupRef[] = [
      ...roles.map(row => ({ kind: row.scope_type, id: row.scope_id })),
      ...owners.map(row => ({ kind: 'team' as const, id: row.team_id }))
    ]
    const target = await trx
      .selectFrom('users')
      .select(['login_enabled', 'disabled_at', 'merged_into'])
      .where('id', '=', keeping)
      .executeTakeFirst()
    const targetActive =
      target?.login_enabled === true &&
      target.disabled_at == null &&
      target.merged_into == null
    // Refuse before writing so callers may safely catch a refusal inside an
    // existing read-committed transaction without committing an orphaned group.
    for (const ref of refs) {
      if (
        ref.kind === 'team' &&
        (
          await trx
            .selectFrom('teams')
            .select('kind')
            .where('id', '=', ref.id)
            .executeTakeFirst()
        )?.kind === 'external'
      )
        continue
      if ((await effectiveAdminIds(trx, ref)).some(id => id !== closing))
        continue
      const retainedOwner =
        targetActive &&
        ref.kind === 'team' &&
        owners.some(row => row.team_id === ref.id) &&
        (await trx
          .selectFrom('memberships')
          .select('id')
          .where('user_id', '=', keeping)
          .where('team_id', '=', ref.id)
          .executeTakeFirst()) == null
      if (!retainedOwner)
        throw conflict(
          'Add another active administrator before merging the last one'
        )
    }
    if (
      active &&
      user.is_admin &&
      (
        await trx
          .selectFrom('users')
          .select('id')
          .where('is_admin', '=', true)
          .where('login_enabled', '=', true)
          .where('disabled_at', 'is', null)
          .where('merged_into', 'is', null)
          .where('id', '!=', closing)
          .execute()
      ).length === 0
    )
      throw conflict(
        'Add another active node administrator before merging the last one'
      )
    const final = (await survivorsOf(trx, [keeping])).get(keeping)!
    const closingIds = (await onePerson(trx, closing)).userIds
    const keepingIds = (await onePerson(trx, final)).userIds
    const collision = await trx
      .selectFrom('umpire_assignments as closing')
      .innerJoin(
        'umpire_assignments as keeping',
        'keeping.game_id',
        'closing.game_id'
      )
      .select('closing.game_id')
      .whereRef('closing.slot', '!=', 'keeping.slot')
      .where('closing.user_id', 'in', closingIds)
      .where('keeping.user_id', 'in', keepingIds)
      .executeTakeFirst()
    if (collision != null)
      throw conflict(
        'Remove one umpire assignment before merging people assigned to the same game'
      )
    if (look == null) await assertMergeScoringSafe(trx, closingIds, keepingIds)
    else await assertMergeStillSafe(trx, closingIds, keepingIds, look)
    await trx
      .selectFrom('users')
      .select('id')
      .where('id', 'in', [...new Set([...closingIds, keeping, final])])
      .orderBy('id')
      .forUpdate()
      .execute()
    const inherited = await trx
      .selectFrom('gumbo_ids')
      .select('gumbo_id')
      .where('user_id', 'in', closingIds)
      .executeTakeFirst()
    if (inherited != null) await ensureGumboId(trx, final)
    const moved = await moveAndClose(trx, closing, keeping)
    // Ordinary role grants stay on the account that held them. Carry the
    // designation only where the surviving account already coaches the team.
    // Redirecting an alias moves its descendants, while its previous survivor stays open.
    const movedUsers =
      user?.merged_into == null
        ? closingIds
        : await rowsOfPeople(trx, [closing])
    const designated = await trx
      .updateTable('scope_roles')
      .set({ is_head_coach: false })
      .where('user_id', 'in', movedUsers)
      .where('is_head_coach', '=', true)
      .returning('scope_id')
      .execute()
    if (designated.length > 0) {
      await trx
        .updateTable('scope_roles')
        .set({ is_head_coach: true })
        .where('scope_type', '=', 'team')
        .where(
          'scope_id',
          'in',
          designated.map(row => row.scope_id)
        )
        .where('role', '=', 'coach')
        .where(
          'user_id',
          'in',
          trx
            .selectFrom('users')
            .select('id')
            .where('id', '=', final)
            .where('disabled_at', 'is', null)
            .where('login_enabled', '=', true)
        )
        .execute()
      for (const row of designated)
        noteScopeChange(trx, { teamId: row.scope_id })
    }
    for (const ref of refs) await requireAdministrator(trx, ref)
    if (
      active &&
      user.is_admin &&
      (
        await trx
          .selectFrom('users')
          .select('id')
          .where('is_admin', '=', true)
          .where('login_enabled', '=', true)
          .where('disabled_at', 'is', null)
          .where('merged_into', 'is', null)
          .execute()
      ).length === 0
    )
      throw conflict(
        'Add another active node administrator before merging the last one'
      )
    // Their teams are the kept person's now: both homes read them again.
    if (moved > 0) {
      noteScopeChange(trx, { userId: keeping })
      noteScopeChange(trx, { userId: closing })
    }
    // A merge changes the historical sender ids covered by personal blocks.
    // Refresh only their owners; the person being blocked receives no event.
    const identities = await rowsOfPeople(trx, [final])
    const blockOwners = await trx
      .selectFrom('chat_user_blocks')
      .select('blocker_user_id')
      .where(eb =>
        eb.or([
          eb('blocker_user_id', 'in', identities),
          eb('blocked_user_id', 'in', identities)
        ])
      )
      .execute()
    const ownersNow = await survivorsOf(
      trx,
      blockOwners.map(row => row.blocker_user_id)
    )
    for (const owner of new Set(ownersNow.values()))
      await notifyChatUser(trx, owner, 'blocks')
    return { closed: true, moved }
  }
  // Opened here, the merge's last statement announces it; inside a
  // caller's transaction, the caller's opener does.
  if (!db.isTransaction) return await atomic(db, merge)

  const level = await sql<{
    level: string
  }>`select current_setting('transaction_isolation') as level`.execute(db)
  if (level.rows[0]?.level !== 'read committed') {
    throw new Error(
      `closeInto needs a read committed transaction, not ${level.rows[0]?.level}`
    )
  }
  return await merge(db as Transaction<Database>)
}

/** How a merge a request asked for differs from an operator's. */
export interface MergeOptions {
  /**
   * Checks only the games the two people can be in, and most of them before
   * the locks every scoring post waits for (`lookAtMerge`). Without it, every
   * game on the node is checked, under the locks.
   */
  bounded?: boolean
  /**
   * Runs once the locks are held and before anything is checked or written,
   * in the merge's transaction: to ask again whatever was asked before them,
   * and to write what must go with the merge. Throwing refuses the merge.
   */
  afterLocks?: (trx: Transaction<Database>) => Promise<void>
}

/** What one `closeInto` did. */
export interface Merge {
  /** Whether the row was closed: false when it was refused or a no-op. */
  closed: boolean
  /** The team rows that moved with it. */
  moved: number
}

/** The advisory lock every merge holds while it checks and writes. */
export const MERGE_LOCK = 'users.closeInto'

/**
 * Roster writers take this before reading identities or locking any rows.
 * They may run together, but a person merge (`closeInto`) must finish moving
 * a person's rows before another writer chooses their surviving account and
 * membership. A team merge takes its own two teams' keys instead
 * (`lockTeams`, `lockGameTeams`), which these writers take next.
 */
export async function lockPlayerEdits(
  trx: Transaction<Database>
): Promise<void> {
  await sql`select pg_advisory_xact_lock_shared(hashtextextended(${MERGE_LOCK}, 0))`.execute(
    trx
  )
}

interface MergedRow {
  id: string
  jersey: string | null
  positions: string[]
  is_player: boolean
}

/**
 * What a roster add on one of two rows folded into one comes to, as a team
 * merge decides it (`mergeTeams`). A player's row that no add made has them
 * anyway, so an add on the row that stays ends. An add made them a player on
 * the row that goes: it stands on the row that stays, and with an add there
 * too the later answers; on a row of somebody else's, it undoes the playing
 * alone.
 */
async function foldOpenAdds(
  db: Kysely<Database>,
  going: MergedRow,
  kept: MergedRow
): Promise<void> {
  const addOn = async (id: string): Promise<{ terms: unknown } | undefined> =>
    await db
      .selectFrom('group_requests')
      .select('terms')
      .where('kind', '=', 'playerAdd')
      .where('status', '=', 'applied')
      .where('expires_at', '>', new Date())
      .where(sql<string>`terms->>'membershipId'`, '=', id)
      .executeTakeFirst()
  const addOnGoing = await addOn(going.id)
  const addOnKept = await addOn(kept.id)
  const onGoing = sql`kind = 'playerAdd' and status = 'applied'
    and terms->>'membershipId' = ${going.id}`
  const previousOf = (row: MergedRow): RawBuilder<unknown> =>
    sql`jsonb_build_object(
      'jersey', ${row.jersey}::text,
      'positions', to_jsonb(${row.positions}::text[]))`
  if (going.is_player && addOnGoing == null && addOnKept != null)
    await sql`update group_requests set status = 'superseded', resolved_at = now()
      where kind = 'playerAdd' and status = 'applied'
        and terms->>'membershipId' = ${kept.id}`.execute(db)
  else if (addOnGoing != null && addOnKept != null) {
    // A row that predates the add on it predates the other add too, and the
    // row that stays stands for both.
    const predating = (other: { terms: unknown }): RawBuilder<unknown> => {
      const { createdMembership, previous } = other.terms as PlayerAddTerms
      return createdMembership === true
        ? sql`terms`
        : sql`(terms - 'createdMembership') || jsonb_build_object(
            'previous', ${JSON.stringify(previous ?? null)}::jsonb)`
    }
    await sql`update group_requests set terms = ${predating(addOnGoing)}
      where kind = 'playerAdd' and status = 'applied'
        and terms->>'membershipId' = ${kept.id}`.execute(db)
    await sql`update group_requests set terms = ${predating(addOnKept)}
        || jsonb_build_object('membershipId', ${kept.id}::text)
      where ${onGoing}`.execute(db)
  } else if (going.is_player && !kept.is_player)
    await sql`update group_requests set terms = (terms - 'createdMembership')
        || jsonb_build_object(
          'membershipId', ${kept.id}::text, 'previous', ${previousOf(kept)})
      where ${onGoing}`.execute(db)
  else if (!going.is_player && addOnKept != null)
    // A place on the team from before the add: no rejection may take it.
    await sql`update group_requests set terms = (terms - 'createdMembership')
        || jsonb_build_object('previous', ${previousOf(going)})
      where kind = 'playerAdd' and status = 'applied'
        and terms->>'membershipId' = ${kept.id}
        and terms->>'createdMembership' = 'true'`.execute(db)
}

/** The merge itself, once `closeInto` has the lock and has ruled out a loop. */
async function moveAndClose(
  db: Kysely<Database>,
  closing: string,
  keeping: string
): Promise<number> {
  const theirs = await db
    .selectFrom('memberships')
    .select(['id', 'team_id', 'jersey', 'positions', 'is_player'])
    .where('user_id', '=', closing)
    .execute()
  const already = new Map(
    (
      await db
        .selectFrom('memberships')
        .select(['id', 'team_id', 'jersey', 'positions', 'is_player'])
        .where('user_id', '=', keeping)
        .execute()
    ).map(row => [row.team_id, row])
  )

  let moved = 0
  for (const membership of theirs) {
    moved += 1
    const kept = already.get(membership.team_id)
    if (kept != null) {
      // One row out of two, and nothing only one of them knew is thrown away.
      const filled: {
        jersey?: string | null
        positions?: string[]
        is_player?: boolean
      } = {}
      // An empty string is a number nobody typed, the same as null: testing
      // only for null left `Dominic Smith` with `''` and threw away the #12
      // on the row that closed.
      const blank = (jersey: string | null): boolean =>
        jersey == null || jersey.trim() === ''
      if (blank(kept.jersey) && !blank(membership.jersey)) {
        filled.jersey = membership.jersey
      }
      if (kept.positions.length === 0 && membership.positions.length > 0) {
        filled.positions = membership.positions
      }
      if (!kept.is_player && membership.is_player) filled.is_player = true
      await foldOpenAdds(db, membership, kept)
      if (Object.keys(filled).length > 0) {
        await db
          .updateTable('memberships')
          .set(filled)
          .where('id', '=', kept.id)
          .execute()
      }
      await db
        .deleteFrom('memberships')
        .where('id', '=', membership.id)
        .execute()
      continue
    }
    await db
      .updateTable('memberships')
      .set({ user_id: keeping })
      .where('id', '=', membership.id)
      .execute()
    already.set(membership.team_id, {
      id: membership.id,
      team_id: membership.team_id,
      jersey: membership.jersey,
      positions: membership.positions,
      is_player: membership.is_player
    })
  }

  await keepSignIns(db, closing, keeping)
  await moveFollows(db, closing, keeping)
  await moveReminders(db, closing, keeping)
  await moveUmpireNotifications(db, closing, keeping)
  await moveAssessorPlaces(db, closing, keeping)
  await keepTheFullerName(db, closing, keeping)
  // Keys never move between user ids: the closed row's sessions and chat
  // devices are revoked, and the survivor takes its place in its open DMs.
  await mergeChats(db, closing, keeping)

  // A player add they were asked to answer waits for them under the account
  // that stays, unless it was asked of that one too. Other requests compare
  // a side with ids their terms hold, and keep the row they named.
  const playerAdds = sql`select id from group_requests where kind = 'playerAdd'`
  await sql`update group_request_sides closed set scope_id = ${keeping}
    where closed.scope_type = 'user' and closed.scope_id = ${closing}
      and closed.request_id in (${playerAdds})
      and not exists (
        select 1 from group_request_sides kept
        where kept.request_id = closed.request_id
          and kept.scope_type = 'user' and kept.scope_id = ${keeping})`.execute(
    db
  )
  await sql`delete from group_request_sides
    where scope_type = 'user' and scope_id = ${closing}
      and request_id in (${playerAdds})`.execute(db)

  await db
    .updateTable('users')
    .set({ merged_into: keeping })
    .where('id', '=', closing)
    .execute()
  // Plays naming either now name the survivor, perhaps by the fuller name:
  // the games in progress either plays in are read again by their viewers.
  await notifyLiveGamesRenamed(db, { users: [closing, keeping] })
  await signOutEverywhere(db, closing)
  return moved
}

/**
 * Whether `row` has been closed into `into`, however many rows lie between.
 *
 * Followed to the end with no count of steps: a cap would let a chain longer
 * than it close a loop. A row seen twice ends the walk, so a loop already in
 * the data cannot hang it.
 */
async function closedInto(
  db: Kysely<Database>,
  row: string,
  into: string
): Promise<boolean> {
  const seen = new Set<string>([row])
  let at = row
  while (true) {
    const found = await db
      .selectFrom('users')
      .select(['merged_into'])
      .where('id', '=', at)
      .executeTakeFirst()
    const next = found?.merged_into
    if (next == null || seen.has(next)) return false
    if (next === into) return true
    seen.add(next)
    at = next
  }
}

/**
 * The closed row keeps its addresses and its password: signing in through
 * either reaches the survivor, because sign-in follows the merge
 * (`findUserByEmail` answers as the open row at the end of the chain), and
 * undoing the merge gives the closed row back able to sign in as it was.
 *
 * A survivor that cannot sign in but absorbs a row that could (a roster
 * import's row taking in the person's own account, most often) is switched
 * on, so the person signs in to it.
 */
async function keepSignIns(
  db: Kysely<Database>,
  closing: string,
  keeping: string
): Promise<void> {
  const rows = await db
    .selectFrom('users')
    .select(['id', 'login_enabled'])
    .where('id', 'in', [closing, keeping])
    .execute()
  const from = rows.find(row => row.id === closing)
  const to = rows.find(row => row.id === keeping)
  if (from?.login_enabled === true && to?.login_enabled === false)
    await db
      .updateTable('users')
      .set({ login_enabled: true, updated_at: new Date() })
      .where('id', '=', keeping)
      .execute()
}

/**
 * The teams, divisions and leagues the closing row follows, followed by the
 * survivor, once each.
 */
async function moveFollows(
  db: Kysely<Database>,
  closing: string,
  keeping: string
): Promise<void> {
  const follows = await db
    .selectFrom('follows')
    .select(['group_type', 'group_id', 'created_at'])
    .where('user_id', '=', closing)
    .execute()
  if (follows.length === 0) return
  await db
    .insertInto('follows')
    .values(follows.map(follow => ({ ...follow, user_id: keeping })))
    .onConflict(oc =>
      oc.columns(['user_id', 'group_type', 'group_id']).doNothing()
    )
    .execute()
  await db.deleteFrom('follows').where('user_id', '=', closing).execute()
}

/**
 * The closing row's RSVP reminders go to the survivor. A reminder written
 * down under either row stays written down, once, under the survivor, so an
 * event start is never reminded of twice.
 */
async function moveReminders(
  db: Kysely<Database>,
  closing: string,
  keeping: string
): Promise<void> {
  await sql`insert into push_reminders_sent
      (event_kind, event_id, user_id, start_at, sent_at)
    select event_kind, event_id, ${keeping}, start_at, sent_at
      from push_reminders_sent where user_id = ${closing}
    on conflict do nothing`.execute(db)
  await db
    .deleteFrom('push_reminders_sent')
    .where('user_id', '=', closing)
    .execute()
}

/**
 * The closing row's Umpire Management Notifications go to the survivor,
 * league by league; where the survivor chose their own for a league, theirs
 * stay and the closing row's go.
 */
async function moveUmpireNotifications(
  db: Kysely<Database>,
  closing: string,
  keeping: string
): Promise<void> {
  await sql`insert into league_umpire_notifications
      (league_id, user_id, missing_slots, days_before, sign_ups, withdrawals,
       updated_at)
    select league_id, ${keeping}, missing_slots, days_before, sign_ups,
           withdrawals, updated_at
      from league_umpire_notifications where user_id = ${closing}
    on conflict do nothing`.execute(db)
  await db
    .deleteFrom('league_umpire_notifications')
    .where('user_id', '=', closing)
    .execute()
}

/**
 * The closing row's places as an assessor go to the survivor, with every
 * rating, note and inclusion entered in them, so whoever signs in from now on
 * goes on rating where they were. Where the survivor assesses too, both may
 * have rated one player on one skill: the closing row keeps its place and all
 * it entered, and nothing entered is dropped.
 *
 * What names either as a player (their ratings, tryout numbers, draft pool
 * rows, picks and registrations) stays under the row it was written with, as
 * plays do: the readers of those resolve a merged person themselves.
 */
async function moveAssessorPlaces(
  db: Kysely<Database>,
  closing: string,
  keeping: string
): Promise<void> {
  const moved = (
    await sql<{ id: string }>`insert into assessment_assessors
        (assessment_id, user_id, last_player_id, last_rating_id, started)
      select closed.assessment_id, ${keeping}, closed.last_player_id,
             closed.last_rating_id, closed.started
        from assessment_assessors closed
        where closed.user_id = ${closing}
      on conflict do nothing
      returning assessment_id as id`.execute(db)
  ).rows.map(row => row.id)
  if (moved.length === 0) return
  for (const table of ['assessment_entries', 'assessment_inclusions'] as const)
    await db
      .updateTable(table)
      .set({ assessor_id: keeping })
      .where('assessment_id', 'in', moved)
      .where('assessor_id', '=', closing)
      .execute()
  await db
    .deleteFrom('assessment_assessors')
    .where('assessment_id', 'in', moved)
    .where('user_id', '=', closing)
    .execute()
  // An administrator who has the old list open reads it again before a change.
  await db
    .updateTable('league_assessments')
    .set(eb => ({ version: eb('version', '+', 1) }))
    .where('id', 'in', moved)
    .execute()
}

/**
 * The surviving row takes the better of the two names.
 *
 * Which row survives is decided by how much history is on it, and the row a
 * scorer used all season is usually the one somebody typed as a bare first
 * name. So the fuller history and the fuller name are often on different rows,
 * and closing one into the other turned `Carson Kelly` into `Carson` on eight
 * children at once.
 *
 * Fuller means a longer surname that actually reads as one. `Lance (pool
 * Player)` is longer than `Lance` and is not a better name for a child.
 */
/** Whether one row's name is the better of the two to keep. */
export function isFullerName(
  from: { last_name: string | null },
  to: { last_name: string | null }
): boolean {
  const surname = (row: { last_name: string | null }): string => {
    const name = (row.last_name ?? '').trim()
    // Letters, and what a name is allowed to have in it. A bracket or a digit
    // means somebody left a note in the field rather than a surname.
    return /^\p{L}[\p{L}\s'’-]*$/u.test(name) ? name : ''
  }
  return surname(from).length > surname(to).length
}

export async function keepTheFullerName(
  db: Kysely<Database>,
  closing: string,
  keeping: string
): Promise<boolean> {
  const rows = await db
    .selectFrom('users')
    .select(['id', 'display_name', 'first_name', 'last_name'])
    .where('id', 'in', [closing, keeping])
    .execute()
  const from = rows.find(row => row.id === closing)
  const to = rows.find(row => row.id === keeping)
  if (from == null || to == null) return false

  if (!isFullerName(from, to)) return false

  await db
    .updateTable('users')
    .set({
      display_name: from.display_name,
      first_name: from.first_name,
      last_name: from.last_name,
      updated_at: new Date()
    })
    .where('id', '=', keeping)
    .execute()
  return true
}

/**
 * Moves what a merge left behind.
 *
 * Idempotent, and run every time the merge tool runs: rows closed before the
 * memberships moved with them are the reason a roster can be missing a child,
 * and there is no way to tell from the row itself whether it was tidied.
 *
 * Passes repeat until one moves nothing. A team row can land on a row that is
 * itself closed: `peopleOf`'s walk stops after `MAX_MERGE_DEPTH` steps, and another
 * merge can close the row a walk ended on before `closeInto` takes its lock.
 * The next pass moves it on. Every move goes up a chain that does not lead back
 * to the row it left (`closeInto` refuses that), so the passes end.
 *
 * `stranded` is what `strandedRows` finds afterwards: rows in, or closed into,
 * a `merged_into` loop, which `closeInto` will not add to and this does not
 * repair.
 */
export async function tidyClosedRows(
  db: Kysely<Database>
): Promise<{ moved: number; stranded: string[] }> {
  let moved = 0
  while (true) {
    let pass = 0
    for (const userId of await closedRowsHoldingTeams(db)) {
      // Through the chain, not one step: a row can be closed into a row that
      // was itself closed later.
      const person = await onePerson(db, userId)
      pass += (await closeInto(db, userId, person.userId)).moved
    }
    moved += pass
    if (pass === 0) break
  }
  return { moved, stranded: await strandedRows(db) }
}

/**
 * Closed rows that hold team rows a tidy cannot move: their chain, followed to
 * its end, reaches no open row. Read-only, so a dry run can show them too.
 * Each keeps a person off every roster until somebody opens the loop by hand.
 */
export async function strandedRows(db: Kysely<Database>): Promise<string[]> {
  const stranded: string[] = []
  for (const userId of await closedRowsHoldingTeams(db)) {
    if ((await openEnd(db, userId)) == null) stranded.push(userId)
  }
  return stranded.sort()
}

/** Every closed row that still holds a team row. */
async function closedRowsHoldingTeams(db: Kysely<Database>): Promise<string[]> {
  const rows = await db
    .selectFrom('memberships')
    .innerJoin('users', 'users.id', 'memberships.user_id')
    .select(['memberships.user_id as userId'])
    .where('users.merged_into', 'is not', null)
    .distinct()
    .execute()
  return rows.map(row => row.userId)
}

/**
 * The open row at the end of `row`'s chain, followed with no count of steps,
 * or undefined when the chain comes back on itself before reaching one.
 */
async function openEnd(
  db: Kysely<Database>,
  row: string
): Promise<string | undefined> {
  const seen = new Set<string>([row])
  let at = row
  while (true) {
    const found = await db
      .selectFrom('users')
      .select(['merged_into'])
      .where('id', '=', at)
      .executeTakeFirst()
    const next = found?.merged_into
    if (next == null) return at
    if (seen.has(next)) return undefined
    seen.add(next)
    at = next
  }
}

/** The line a merge tool prints for the rows `strandedRows` finds. */
export function strandedNote(stranded: string[]): string | undefined {
  if (stranded.length === 0) return undefined
  const one = stranded.length === 1
  return (
    `${stranded.length} closed ${one ? 'row still holds' : 'rows still hold'} ` +
    `team rows, in a merge loop that leaves no row open: ` +
    `${stranded.join(', ')}. ` +
    `${one ? 'That person is' : 'Those people are'} on no roster until the ` +
    'loop is opened by hand.'
  )
}

export { survivorsOf, UnresolvedAccount }

/**
 * Splits a group of rows into the fewest people who were never in a game
 * together.
 *
 * One pair sharing a game does not make every row in the group a stranger.
 * `Casey` and one `Casey Mize` both played on 11 April, which makes two
 * boys — but the other two `Casey Mize` rows share a game with nobody and
 * wear #10 and #4 on the same two teams as each other, and taking the whole
 * group apart turned one boy into three.
 *
 * Greedy and ordered by how much history each row carries, so the fullest row
 * anchors the first person and the rest join whoever they can. A row that
 * clashes with everybody ends up alone, which is what it should be.
 */
export function splitByClash(
  rows: Array<{ userId: string; weight: number }>,
  clashes: Set<string>
): string[][] {
  const order = [...rows].sort((a, b) => b.weight - a.weight)
  const people: string[][] = []
  for (const row of order) {
    const home = people.find(
      person => !person.some(held => clashes.has(`${held}|${row.userId}`))
    )
    if (home == null) people.push([row.userId])
    else home.push(row.userId)
  }
  return people
}
