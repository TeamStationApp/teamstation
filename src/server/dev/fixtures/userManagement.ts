import { makeId } from '../../../common/ids'
import { hashToken, makeToken } from '../../auth/tokens'
import type { FixtureManifest, WorldContext } from './accounts'
import { testAddress } from './address'
import { seedGroupHierarchy } from './groupHierarchy'

const WORLD = 'user-management'

/** When the newest seeded login happened: after any real one. */
export const LOGINS_NEWEST = Date.UTC(2030, 0, 1, 12)

/** How many logins the world seeds, a minute apart. */
export const LOGINS_SEEDED = 120

/** User agents of the shapes TeamStation's sign-ins send; versions made up. */
export const USER_AGENTS = {
  iPhoneSafari:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  iPadSafari:
    'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  androidWithModel:
    'Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP2A.000000.000) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36',
  macChrome:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
  nativeApple: 'TeamStation/1 CFNetwork/1500.0.0 Darwin/24.0.0'
} as const

/** The label of the outsider's second address: `<mailbox>+<label>@…`. */
export function secondAddressLabel(nonce: string): string {
  return `${WORLD}-outsider-second-${nonce}`
}

/**
 * Node administration's User Management on the `group-hierarchy` tree
 * (`seedGroupHierarchy`), under this run's nonce.
 *
 * Accounts: the tree's. `nodeAdmin`, José Alvarez, is the node's
 * administrator; `leagueAdmin`, Babe Ruth, is not one. `outsider`, Tim
 * Raines, has a second, unverified address
 * (`secondAddressLabel(nonce)` on the mailbox), is head coach of Demo Hawks,
 * a member of Demo Regular, and follows Demo League A.
 *
 * Logins: 120 sign-ins a minute apart, the newest at `LOGINS_NEWEST`, after
 * any real one, so they lead Recent Logins: the first three Babe Ruth's,
 * then in turn Lou Gehrig's, Mike Trout's, Ichiro Suzuki's and José
 * Alvarez's, from an iPhone, an Android phone, a Mac and the iPad app.
 *
 * Ids: the tree's (`leagueA`, `divisionA`, `teamA`, …).
 */
export async function runUserManagement(
  context: WorldContext
): Promise<FixtureManifest> {
  const { db, mailbox, nonce } = context
  const { accounts, ids } = await seedGroupHierarchy(context, WORLD)
  const turn = [
    accounts.leagueBAdmin,
    accounts.standaloneAdmin,
    accounts.bystander,
    accounts.nodeAdmin
  ]
  const agents = [
    USER_AGENTS.iPhoneSafari,
    USER_AGENTS.androidWithModel,
    USER_AGENTS.macChrome,
    USER_AGENTS.nativeApple
  ]
  await db
    .insertInto('auth_sessions')
    .values(
      Array.from({ length: LOGINS_SEEDED }, (_, i) => ({
        id: makeId('authSession'),
        user_id: (i < 3 ? accounts.leagueAdmin : turn[i % 4]).userId,
        token_hash: hashToken(makeToken()),
        user_agent: agents[i % 4],
        device_name: i % 4 === 3 ? 'iPad' : null,
        created_at: new Date(LOGINS_NEWEST - i * 60_000),
        expires_at: new Date(LOGINS_NEWEST + 365 * 86_400_000)
      }))
    )
    .execute()
  const raines = accounts.outsider.userId as never
  const now = new Date()
  await db
    .insertInto('user_emails')
    .values({
      id: makeId('userEmail'),
      user_id: raines,
      email: testAddress(mailbox, secondAddressLabel(nonce)),
      is_primary: false,
      verified_at: null,
      created_at: now
    })
    .execute()
  await db
    .insertInto('scope_roles')
    .values({
      id: makeId('scopeRole'),
      user_id: raines,
      scope_type: 'team',
      scope_id: ids.teamA,
      role: 'coach',
      is_head_coach: true,
      granted_by: null,
      granted_at: now
    })
    .execute()
  await db
    .insertInto('division_members')
    .values({
      id: makeId('divisionMember'),
      user_id: raines,
      division_id: ids.divisionA,
      joined_at: now
    })
    .execute()
  await db
    .insertInto('follows')
    .values({ user_id: raines, group_type: 'league', group_id: ids.leagueA })
    .execute()
  return { world: WORLD, nonce, accounts, ids: { ...ids } }
}
