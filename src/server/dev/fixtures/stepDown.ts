/**
 * The `step-down` world (`runStepDown`): `league-pair` (`leaguePair.ts`, whose top
 * comment lists its people and groups) plus the team, division and league roles the
 * step-down checks give up, granted as the legacy check's `POST
 * /manage/<level>/<id>/people` did, by Demo League A's administrator, through the
 * server's own `addPersonByAddress` (with no mailer, so nothing is sent).
 *
 * Accounts beside `league-pair`'s (each an alias of one of them, or new):
 * - `scorekeeper` [`teamOnly`, Ichiro]: Demo Hawks' scorekeeper (which brings the
 *   songkeeper's work with it), and a member of Demo Regular.
 * - `songkeeper` [`standaloneAdmin`, Mike Trout]: Demo Hawks' songkeeper, and Demo
 *   Regular's videographer.
 * - `videographer` [`emptyHome`, Tim Raines]: Demo Hawks' videographer, and Demo
 *   League A's videographer.
 * - `playerScorekeeper` [new, Kirby Puckett]: what the legacy check made of Ichiro
 *   half way through, as data: Demo Hawks' scorekeeper and one of its players
 *   (`is_player`), and a member of Demo Regular.
 * - `coach` [new, Cal Ripken]: Demo Hawks' coach.
 *
 * Ids are `league-pair`'s (`teamA`, `divisionA`, `leagueA`, … and their `<key>Name`),
 * plus `playerMembership`, the player's Demo Hawks membership.
 */
import type { Actor } from '../../auth/sessions'
import { addPersonByAddress } from '../../invites/personRequests'
import {
  createAccount,
  type FixtureAccount,
  type FixtureManifest,
  type Person,
  type WorldContext
} from './accounts'
import { seedLeaguePair } from './leaguePair'

const WORLD = 'step-down'

/** `league-pair`'s people who take the step-down roles, by their role here. */
const ALIASES: Record<string, string> = {
  scorekeeper: 'teamOnly',
  songkeeper: 'standaloneAdmin',
  videographer: 'emptyHome'
}

const NEW_PEOPLE: Record<string, Person> = {
  playerScorekeeper: { first: 'Kirby', last: 'Puckett' },
  coach: { first: 'Cal', last: 'Ripken' }
}

/** Who gets what, in the legacy check's order: role, level id key, flags. */
const GRANTS: Array<{
  role: string
  level: 'league' | 'division' | 'team'
  of: string
  flags: string[]
}> = [
  { role: 'scorekeeper', level: 'team', of: 'teamA', flags: ['scorekeeper'] },
  { role: 'videographer', level: 'team', of: 'teamA', flags: ['videographer'] },
  { role: 'songkeeper', level: 'team', of: 'teamA', flags: ['songkeeper'] },
  { role: 'scorekeeper', level: 'division', of: 'divisionA', flags: [] },
  {
    role: 'songkeeper',
    level: 'division',
    of: 'divisionA',
    flags: ['videographer']
  },
  {
    role: 'videographer',
    level: 'league',
    of: 'leagueA',
    flags: ['videographer']
  },
  {
    role: 'playerScorekeeper',
    level: 'team',
    of: 'teamA',
    flags: ['scorekeeper']
  },
  { role: 'playerScorekeeper', level: 'division', of: 'divisionA', flags: [] },
  { role: 'coach', level: 'team', of: 'teamA', flags: ['coach'] }
]

/** `step-down`: `league-pair` with the roles the step-down checks give up. */
export async function runStepDown(
  context: WorldContext
): Promise<FixtureManifest> {
  const { db, nonce } = context
  const { accounts, ids } = await seedLeaguePair(context, WORLD)
  for (const [role, of] of Object.entries(ALIASES))
    accounts[role] = { ...accounts[of], role }
  for (const [role, who] of Object.entries(NEW_PEOPLE)) {
    const account: FixtureAccount = await createAccount(context, WORLD, role, {
      first: who.first,
      last: `${who.last} ${nonce}`
    })
    // Verified, as `league-pair`'s are, so adding the address adds the account.
    await db
      .updateTable('user_emails')
      .set({ verified_at: new Date() })
      .where('user_id', '=', account.userId)
      .execute()
    accounts[role] = account
  }
  const admin: Actor = {
    userId: accounts.leagueAdmin.userId,
    isAdmin: false,
    scopes: []
  }
  for (const grant of GRANTS) {
    const label = grant.flags.length === 0 ? 'member' : grant.flags.join('-')
    const result = await addPersonByAddress(
      db,
      admin,
      { kind: grant.level, id: ids[grant.of] },
      {
        email: accounts[grant.role].email,
        admin: false,
        flags: grant.flags,
        idempotencyKey: `${WORLD}-${nonce}-${grant.role}-${grant.level}-${label}`
      }
    )
    if (!('applied' in result))
      throw new Error(`${grant.role} was invited to ${grant.of}, not added`)
  }
  const player = await db
    .updateTable('memberships')
    .set({ is_player: true })
    .where('user_id', '=', accounts.playerScorekeeper.userId)
    .where('team_id', '=', ids.teamA)
    .returning('id')
    .executeTakeFirstOrThrow()
  ids.playerMembership = player.id
  return { world: WORLD, nonce, accounts, ids }
}
