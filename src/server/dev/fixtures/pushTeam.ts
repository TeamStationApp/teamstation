import { makeId } from '../../../common/ids'
import { createDm } from '../../chat/dms'
import { reconcileScope } from '../../chat/reconciler'
import { createTeam } from '../../teams/createTeam'
import {
  createAccount,
  type FixtureAccount,
  type FixtureManifest,
  type WorldContext
} from './accounts'

/** Invented people, with MLB players' names. */
const PEOPLE = {
  sender: { first: 'Max', last: 'Muncy' },
  coach: { first: 'Will', last: 'Smith' },
  scorekeeper: { first: 'Tommy', last: 'Edman' },
  fresh: { first: 'Gavin', last: 'Lux' },
  refusing: { first: 'Miguel', last: 'Rojas' },
  rsvper: { first: 'Andy', last: 'Pages' }
}

/** How far ahead of the seed the world's team event starts: inside the reminder window. */
export const PUSH_TEAM_EVENT_LEAD_MS = 100 * 60 * 1000

/** The event's zone, whose clock its reminder's body reads. */
export const PUSH_TEAM_EVENT_ZONE = 'America/Los_Angeles'

/**
 * The notification scenarios' team, under this run's nonce: `sender`, the
 * team's admin, who writes from a chat client of a test's own; `coach`, the
 * team's coach, whose browser or phone is notified; `scorekeeper`, who would
 * hear of RSVPed events and answers none; and three players no device has
 * asked about notifications yet: `fresh` (answers Not Now), `refusing`
 * (whose browser refuses) and `rsvper` (asked by an RSVP). All are adults by
 * their own word, so the chat's age gate lets them through. The team's
 * Members chat is brought to its roster, as the reconciler would once it
 * heard of the roster, and the direct conversation between sender and coach
 * is made. Nobody's chat keys are made here: a device makes its own the
 * first time it opens chat. `event` is a team practice, "Batting cage",
 * starting `PUSH_TEAM_EVENT_LEAD_MS` after the seed, nobody RSVPed.
 */
export async function runPushTeam(
  context: WorldContext,
  now: Date = new Date()
): Promise<FixtureManifest> {
  const { db, nonce } = context
  const world = 'push-team'
  const accounts: Record<string, FixtureAccount> = {}
  for (const [role, person] of Object.entries(PEOPLE)) {
    const account = await createAccount(context, world, role, person)
    await db
      .updateTable('users')
      .set({ is_adult: true, age_source: 'self', age_set_at: now })
      .where('id', '=', account.userId as never)
      .execute()
    accounts[role] = account
  }
  const team = await createTeam(
    db,
    { name: `Eagles ${nonce}`, externalIds: [] },
    { userId: accounts.sender.userId, isAdmin: false }
  )
  for (const role of ['coach', 'scorekeeper', 'fresh', 'refusing', 'rsvper']) {
    await db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: accounts[role].userId as never,
        team_id: team.id,
        role: 'member',
        is_player: role !== 'coach' && role !== 'scorekeeper'
      })
      .execute()
  }
  await db
    .insertInto('scope_roles')
    .values({
      id: makeId('scopeRole'),
      user_id: accounts.coach.userId,
      scope_type: 'team',
      scope_id: team.id,
      role: 'coach',
      granted_by: accounts.sender.userId,
      granted_at: now
    })
    .execute()
  const members = await reconcileScope(db, 'teamMembers', team.id, now)
  if (members.conversationId == null)
    throw new Error('push-team: the team has no Members chat')
  const { conversationId: dm } = await createDm(
    db,
    accounts.sender.userId,
    [accounts.coach.userId],
    now
  )
  const event = makeId('teamEvent')
  await db
    .insertInto('team_events')
    .values({
      id: event,
      team_id: team.id,
      title: 'Batting cage',
      start_at: new Date(now.getTime() + PUSH_TEAM_EVENT_LEAD_MS),
      timezone: PUSH_TEAM_EVENT_ZONE,
      status: 'scheduled'
    })
    .execute()
  return {
    world,
    nonce,
    accounts,
    ids: {
      team: team.id,
      teamName: `Eagles ${nonce}`,
      members: members.conversationId,
      dm,
      event
    }
  }
}
