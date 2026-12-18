import { makeId } from '../../../common/ids'
import type { Role } from '../../../common/roles'
import { kindsOf } from '../../chat/audiences'
import { reconcileScope } from '../../chat/reconciler'
import { linkGuardian } from '../../people/guardians'
import {
  createAccount,
  type FixtureAccount,
  type FixtureManifest,
  type Person,
  type WorldContext
} from './accounts'
import { runChatLeague } from './chatLeague'

/** The people the web chat scenarios add to the chat league. */
const ADDED: Array<
  Person & {
    role: string
    on: 'team' | 'division' | 'guardian'
    scopeRole?: Role
  }
> = [
  // Hs: Hawks' songkeeper, the second adult on the team's staff.
  {
    role: 'hawksSongs',
    first: 'Hugo',
    last: 'Songs',
    on: 'team',
    scopeRole: 'songkeeper'
  },
  // S: the division's administrator, on no team.
  {
    role: 'divisionAdmin',
    first: 'Sam',
    last: 'Division',
    on: 'division',
    scopeRole: 'admin'
  },
  // G: the fifteen-year-old player's guardian.
  { role: 'guardian', first: 'Gale', last: 'Guardian', on: 'guardian' }
]

/**
 * The chat league (`chatLeague.ts`) with the three people the web chat
 * scenarios name beside it: Hawks' songkeeper Hugo Songs, the division's
 * administrator Sam Division, and Gale Guardian, the Hawks player's guardian.
 * Each is an adult by their own word. Every scope chat with an audience is
 * brought to its roster again once they are on it, as the reconciler's sweep
 * would. Nothing is encrypted: the scenarios' chat engines make each
 * person's keys and every message.
 */
export async function runWebChat(
  context: WorldContext
): Promise<FixtureManifest> {
  const { db } = context
  const world = 'web-chat'
  const league = await runChatLeague(context)
  const { hawks, eagles, division } = league.ids
  const accounts: Record<string, FixtureAccount> = { ...league.accounts }
  const now = new Date()
  for (const person of ADDED) {
    const account = await createAccount(context, world, person.role, person)
    await db
      .updateTable('users')
      .set({ is_adult: true, age_source: 'self', age_set_at: now })
      .where('id', '=', account.userId as never)
      .execute()
    if (person.on === 'team') {
      await db
        .insertInto('memberships')
        .values({
          id: makeId('membership'),
          user_id: account.userId as never,
          team_id: hawks,
          role: 'member',
          is_player: false
        })
        .execute()
    }
    if (person.scopeRole != null) {
      await db
        .insertInto('scope_roles')
        .values({
          id: makeId('scopeRole'),
          user_id: account.userId,
          scope_type: person.on === 'team' ? 'team' : 'division',
          scope_id: person.on === 'team' ? hawks : division,
          role: person.scopeRole
        })
        .execute()
    }
    if (person.on === 'guardian') {
      await linkGuardian(
        db,
        accounts.player.userId,
        account.userId,
        hawks,
        null
      )
    }
    accounts[person.role] = account
  }
  const ids: Record<string, string> = { ...league.ids }
  for (const [type, scopeIds] of [
    ['team', [hawks, eagles]],
    ['division', [division]],
    ['league', [league.ids.league]]
  ] as const) {
    for (const scopeId of scopeIds) {
      for (const kind of kindsOf(type)) {
        const { conversationId } = await reconcileScope(db, kind, scopeId)
        if (scopeId === division && conversationId != null)
          ids[kind] = conversationId
      }
    }
  }
  return { world, nonce: context.nonce, accounts, ids }
}
