import { makeId } from '../../../common/ids'
import { kindsOf, type ScopeKind } from '../../chat/audiences'
import { reconcileScope } from '../../chat/reconciler'
import {
  createAccount,
  type FixtureAccount,
  type FixtureManifest,
  type Person,
  type WorldContext
} from './accounts'
import { runChatLeague } from './chatLeague'

/** The two people the native chat scenarios add to the chat league. */
const ADDED: Record<'songkeeper' | 'divisionAdmin', Person> = {
  // Hs: Hawks' songkeeper, an adult the coach shares the Members chat with.
  songkeeper: { first: 'Odell', last: 'Brackwater' },
  // S: the division's administrator, who posts its announcements.
  divisionAdmin: { first: 'Sabine', last: 'Thorncastle' }
}

/**
 * The chat league (`chat-league`) with Hawks' songkeeper and the division's
 * administrator added, every scope chat brought to its roster again: the
 * people the native chat scenarios name by the legacy chat seed's keys, Hc
 * (the coach, whose phone is under test), Ha, Hs and A (adults the coach
 * may message), P (a player of fifteen), L (the league's administrator) and
 * S (the division's). Nothing is encrypted: each scenario's chat engines and
 * the phone make every message themselves.
 */
export async function runNativeChat(
  context: WorldContext
): Promise<FixtureManifest> {
  const { db } = context
  const world = 'native-chat'
  const league = await runChatLeague(context)
  const now = new Date()
  const added: Record<string, FixtureAccount> = {}
  for (const [role, person] of Object.entries(ADDED)) {
    const account = await createAccount(context, world, role, person)
    await db
      .updateTable('users')
      .set({ is_adult: true, age_source: 'self', age_set_at: now })
      .where('id', '=', account.userId as never)
      .execute()
    added[role] = account
  }
  await db
    .insertInto('memberships')
    .values({
      id: makeId('membership'),
      user_id: added.songkeeper.userId as never,
      team_id: league.ids.hawks,
      role: 'member',
      is_player: false
    })
    .execute()
  await db
    .insertInto('scope_roles')
    .values([
      {
        id: makeId('scopeRole'),
        user_id: added.songkeeper.userId,
        scope_type: 'team',
        scope_id: league.ids.hawks,
        role: 'songkeeper'
      },
      {
        id: makeId('scopeRole'),
        user_id: added.divisionAdmin.userId,
        scope_type: 'division',
        scope_id: league.ids.division,
        role: 'admin'
      }
    ])
    .execute()
  const scopes: Array<[ScopeKind, string]> = [
    ...kindsOf('team').map(
      kind => [kind, league.ids.hawks] as [ScopeKind, string]
    ),
    ...kindsOf('division').map(
      kind => [kind, league.ids.division] as [ScopeKind, string]
    )
  ]
  const ids: Record<string, string> = { ...league.ids }
  for (const [kind, scopeId] of scopes) {
    const { conversationId } = await reconcileScope(db, kind, scopeId)
    if (kind === 'divisionAnnouncements')
      ids.divisionAnnouncements = conversationId ?? ''
  }
  if (ids.divisionAnnouncements === '')
    throw new Error('The division has no announcements chat')
  const accounts: Record<string, FixtureAccount> = {
    Hc: league.accounts.hawksCoach,
    Ha: league.accounts.hawksAdmin,
    A: league.accounts.parentAlex,
    P: league.accounts.player,
    L: league.accounts.leagueAdmin,
    Hs: added.songkeeper,
    S: added.divisionAdmin
  }
  return {
    world,
    nonce: context.nonce,
    accounts: Object.fromEntries(
      Object.entries(accounts).map(([key, account]) => [
        key,
        { ...account, role: key }
      ])
    ),
    ids
  }
}
