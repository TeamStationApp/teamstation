import { makeId } from '../../../common/ids'
import { createInvite } from '../../invites/invites'
import { createTeam } from '../../teams/createTeam'
import {
  createAccount,
  type FixtureManifest,
  type WorldContext
} from './accounts'

/** Invented people, with MLB players' names. */
const PEOPLE = {
  admin: { first: 'Derek', last: 'Jeter' },
  second: { first: 'Mariano', last: 'Rivera' }
}

/** What the world calls itself, as `ctx.fixture` names it. */
export const OBSERVABILITY_FUNNEL = 'observability-funnel'

/**
 * What the observability and analytics scenarios need, under this run's
 * nonce: a node administrator (`admin`, who sends the test error, reads the
 * analytics and, as node administrator, runs both teams) and a second account (`second`, a
 * player on the creator team, who signs in last and watches the game's
 * video); the creator team, where the administrator makes an event; the
 * join team, which the signed-up account finds, follows and joins through
 * its invite code; and a finished game between them, which a scenario gives
 * a video through the stack's `remux` route.
 */
export async function runObservabilityFunnel(
  context: WorldContext
): Promise<FixtureManifest> {
  const { db, nonce } = context
  const world = OBSERVABILITY_FUNNEL
  const admin = await createAccount(context, world, 'admin', PEOPLE.admin, {
    isAdmin: true
  })
  const second = await createAccount(context, world, 'second', PEOPLE.second)
  const creator = { userId: admin.userId, isAdmin: true }
  const creatorTeam = await createTeam(
    db,
    { name: `Funnel Creators ${nonce}`, externalIds: [] },
    creator
  )
  const joinTeam = await createTeam(
    db,
    { name: `Funnel Joiners ${nonce}`, externalIds: [] },
    creator
  )
  await db
    .insertInto('memberships')
    .values({
      id: makeId('membership'),
      user_id: second.userId as never,
      team_id: creatorTeam.id,
      role: 'member',
      is_player: true
    })
    .execute()
  const invite = await createInvite(db, {
    scopeType: 'team',
    scopeId: joinTeam.id,
    createdBy: admin.userId,
    label: `Funnel ${nonce}`
  })
  const game = makeId('game')
  await db
    .insertInto('games')
    .values({
      id: game,
      division_id: null,
      home_team_id: creatorTeam.id,
      away_team_id: joinTeam.id,
      start_at: new Date(Date.now() - 2 * 3_600_000),
      venue: 'Funnel Field',
      status: 'final',
      home_score: 3,
      away_score: 2,
      linescore: null
    })
    .execute()
  return {
    world,
    nonce,
    accounts: { admin, second },
    ids: {
      creatorTeam: creatorTeam.id,
      joinTeam: joinTeam.id,
      joinTeamName: `Funnel Joiners ${nonce}`,
      joinCode: invite.code,
      game
    }
  }
}
