import { makeId } from '../../../common/ids'
import { reconcileScope } from '../../chat/reconciler'
import {
  createAccount,
  type FixtureAccount,
  type FixtureManifest,
  type Person,
  type WorldContext
} from './accounts'

/**
 * The chat history recovery scenarios' people, by the keys the scenarios
 * use: holders Ha (the team's owner), Hs and Hk, coach Hc, league admin L,
 * player P (15) and parent B. Hs and Hk coach, so a direct conversation
 * with P keeps the pair rule (every other member is a minor's staff).
 */
type TeamPlace = 'owner' | 'coach' | 'player' | 'parent'

const PEOPLE: Record<string, Person & { team?: TeamPlace }> = {
  Ha: { first: 'Harlan', last: 'Pruett', team: 'owner' },
  Hs: { first: 'Odessa', last: 'Quarles', team: 'coach' },
  Hk: { first: 'Marisol', last: 'Ventry', team: 'coach' },
  Hc: { first: 'Thaddeus', last: 'Brumley', team: 'coach' },
  L: { first: 'Ingrid', last: 'Calloway' },
  P: { first: 'Rowan', last: 'Fitzgerald-Hale', team: 'player' },
  B: { first: 'Delphine', last: 'Okonkwo-Hale', team: 'parent' }
}

/** How old the player is, in years, on the day the world is seeded. */
export const PLAYER_AGE_YEARS = 15

/**
 * A league with one division and one team in it, and the people above on
 * that team, under this run's nonce; the team's Members chat, the division's
 * announcements (which a parent may read and not answer) and the league's
 * organisers' chat are brought to their rosters, as the reconciler would.
 * Everybody but P is an adult by their own word, so chat's age gate lets
 * them through; P was born fifteen years and a month before this month.
 * Nothing here is encrypted: each scenario's browsers enroll through the
 * application and make every message themselves.
 */
export async function runChatRecovery(
  context: WorldContext
): Promise<FixtureManifest> {
  const { db, nonce } = context
  const world = 'chat-recovery'
  const leagueId = makeId('league')
  await db
    .insertInto('leagues')
    .values({ id: leagueId, name: `Fairhaven League ${nonce}` })
    .execute()
  const divisionId = makeId('division')
  await db
    .insertInto('divisions')
    .values({
      id: divisionId,
      league_id: leagueId,
      name: 'Spring 2027',
      year: 2027,
      starts_on: '2027-03-01',
      ends_on: '2027-05-31',
      term: 'Spring'
    })
    .execute()
  const teamId = makeId('team')
  await db
    .insertInto('teams')
    .values({ id: teamId, name: `Herons ${nonce}` })
    .execute()
  await db
    .insertInto('division_teams')
    .values({ division_id: divisionId, team_id: teamId })
    .execute()

  const now = new Date()
  const accounts: Record<string, FixtureAccount> = {}
  for (const [key, person] of Object.entries(PEOPLE)) {
    const account = await createAccount(context, world, key.toLowerCase(), {
      first: person.first,
      last: person.last
    })
    accounts[key] = { ...account, role: key }
    if (key === 'P') {
      const months =
        now.getUTCFullYear() * 12 +
        now.getUTCMonth() -
        PLAYER_AGE_YEARS * 12 -
        1
      await db
        .updateTable('users')
        .set({
          birth_year: Math.floor(months / 12),
          birth_month: (months % 12) + 1,
          is_adult: false,
          age_source: 'self',
          age_set_at: now
        })
        .where('id', '=', account.userId as never)
        .execute()
    } else {
      await db
        .updateTable('users')
        .set({ is_adult: true, age_source: 'self', age_set_at: now })
        .where('id', '=', account.userId as never)
        .execute()
    }
    if (person.team != null) {
      await db
        .insertInto('memberships')
        .values({
          id: makeId('membership'),
          user_id: account.userId as never,
          team_id: teamId,
          role: person.team === 'owner' ? 'owner' : 'member',
          is_player: person.team === 'player'
        })
        .execute()
    }
    if (person.team === 'coach') {
      await db
        .insertInto('scope_roles')
        .values({
          id: makeId('scopeRole'),
          user_id: account.userId as never,
          scope_type: 'team',
          scope_id: teamId,
          role: 'coach'
        })
        .execute()
    }
  }
  await db
    .insertInto('scope_roles')
    .values({
      id: makeId('scopeRole'),
      user_id: accounts.L.userId as never,
      scope_type: 'league',
      scope_id: leagueId,
      role: 'admin'
    })
    .execute()

  const members = await reconcileScope(db, 'teamMembers', teamId)
  const announcements = await reconcileScope(
    db,
    'divisionAnnouncements',
    divisionId
  )
  const organisers = await reconcileScope(db, 'leagueOrg', leagueId)
  return {
    world,
    nonce,
    accounts,
    ids: {
      league: leagueId,
      division: divisionId,
      team: teamId,
      members: members.conversationId ?? '',
      announcements: announcements.conversationId ?? '',
      organisers: organisers.conversationId ?? ''
    }
  }
}
