import { makeId } from '../../../common/ids'
import { insertUser } from '../../users/insertUser'
import { joinTeam } from '../lineupFixture'
import {
  createAccount,
  type FixtureManifest,
  type WorldContext
} from './accounts'

/** Invented people, with MLB players' names. */
const PEOPLE = {
  ravensCoach: { first: 'Brandon', last: 'Hyde' },
  ravensScorekeeper: { first: 'Cal', last: 'Ripken' },
  heronsCoach: { first: 'Bob', last: 'Melvin' },
  divisionAdmin: { first: 'Theo', last: 'Epstein' },
  divisionScorekeeper: { first: 'Vin', last: 'Scully' }
}

/** The field's positions, in batting order: each team's nine players play them. */
const POSITIONS = ['P', 'C', '1B', '2B', 'SS', '3B', 'LF', 'CF', 'RF']

/**
 * What the TBD-opponent scenarios need, made only of tables a server without
 * open sides already has, so the same world seeds a stack of the base and one
 * of the branch: a league; the teams `Ravens` (a coach and a scorekeeper) and
 * `Herons` (a coach); the division `Valley Spring`, in which both teams are
 * active and which is the parent of both; the division's administrator and its
 * scorekeeper, who hold no team role; the scorekeeper and the Herons coach as
 * the division's members; and one field at a venue the league claims. Each team has nine players, wearing 1 to 9 and playing P to RF,
 * so a game of theirs can be scored. Every name ends in the nonce, so two runs on one stack never share
 * a team a search could find. It writes no game: the scenarios schedule
 * their own.
 */
export async function runTbdOpponent(
  context: WorldContext
): Promise<FixtureManifest> {
  const { db, nonce } = context
  const world = 'tbd-opponent'
  const ravensCoach = await createAccount(
    context,
    world,
    'ravensCoach',
    PEOPLE.ravensCoach
  )
  const ravensScorekeeper = await createAccount(
    context,
    world,
    'ravensScorekeeper',
    PEOPLE.ravensScorekeeper
  )
  const heronsCoach = await createAccount(
    context,
    world,
    'heronsCoach',
    PEOPLE.heronsCoach
  )
  const divisionAdmin = await createAccount(
    context,
    world,
    'divisionAdmin',
    PEOPLE.divisionAdmin
  )
  const divisionScorekeeper = await createAccount(
    context,
    world,
    'divisionScorekeeper',
    PEOPLE.divisionScorekeeper
  )
  const now = new Date()
  const year = now.getUTCFullYear()

  const ids = await db.transaction().execute(async trx => {
    const league = makeId('league')
    await trx
      .insertInto('leagues')
      .values({ id: league, name: `Valley League ${nonce}` })
      .execute()
    const ravens = makeId('team')
    const herons = makeId('team')
    await trx
      .insertInto('teams')
      .values(
        [
          { id: ravens, name: `Ravens ${nonce}` },
          { id: herons, name: `Herons ${nonce}` }
        ].map(team => ({
          ...team,
          league_id: league,
          kind: 'full' as const,
          created_from: 'manual'
        }))
      )
      .execute()
    await joinTeam(trx, ravensCoach.userId, ravens, 'coach')
    await joinTeam(trx, ravensScorekeeper.userId, ravens, 'scorekeeper')
    await joinTeam(trx, heronsCoach.userId, herons, 'coach')
    for (const [team, name] of [
      [ravens, 'Raven'],
      [herons, 'Heron']
    ] as const)
      for (const [i, position] of POSITIONS.entries()) {
        const userId = await insertUser(trx, {
          display_name: `${name} ${i + 1}`,
          first_name: name,
          last_name: String(i + 1),
          bats: 'right',
          throws: 'right'
        })
        await trx
          .insertInto('memberships')
          .values({
            id: makeId('membership'),
            user_id: userId,
            team_id: team,
            role: 'member',
            is_player: true,
            jersey: String(i + 1),
            positions: [position]
          })
          .execute()
      }

    const division = makeId('division')
    await trx
      .insertInto('divisions')
      .values({
        id: division,
        league_id: league,
        name: `Valley Spring ${nonce}`,
        timezone: 'America/Los_Angeles',
        year,
        term: 'Spring',
        starts_on: `${year}-01-01`,
        ends_on: `${year + 1}-12-31`
      })
      .execute()
    await trx
      .insertInto('division_teams')
      .values(
        [ravens, herons].map(team => ({
          division_id: division,
          team_id: team,
          active: true
        }))
      )
      .execute()
    await trx
      .insertInto('division_team_parents')
      .values(
        [ravens, herons].map(team => ({ division_id: division, team_id: team }))
      )
      .execute()
    for (const [account, role] of [
      [divisionAdmin, 'admin'],
      [divisionScorekeeper, 'scorekeeper']
    ] as const)
      await trx
        .insertInto('scope_roles')
        .values({
          id: makeId('scopeRole'),
          user_id: account.userId,
          scope_type: 'division',
          scope_id: division,
          role,
          granted_by: null,
          granted_at: now
        })
        .execute()

    // Neither is on a team of the division's own: the Herons coach follows its
    // games before Herons is in them, and its scorekeeper stays one of its
    // people while the role is taken away. A membership gives no role.
    await trx
      .insertInto('division_members')
      .values(
        [heronsCoach, divisionScorekeeper].map(account => ({
          id: makeId('divisionMember'),
          division_id: division,
          user_id: account.userId,
          joined_at: now
        }))
      )
      .execute()

    // One field, at a park the league claims, so the field picker lists it.
    const venue = makeId('venue')
    await trx
      .insertInto('venues')
      .values({
        id: venue,
        google_place_id: `fixture:${world}:${nonce}`,
        name: `Valley Park ${nonce}`,
        address: '1 Valley Park Way',
        latitude: 37.3,
        longitude: -121.9,
        timezone: 'America/Los_Angeles',
        default_hours: JSON.stringify([]),
        default_windows: JSON.stringify([]),
        default_blackouts: []
      })
      .execute()
    await trx
      .insertInto('venue_claims')
      .values({
        id: makeId('venueClaim'),
        venue_id: venue,
        league_id: league,
        kind: 'claim',
        requested_by: divisionAdmin.userId,
        status: 'approved',
        requested_at: new Date(now.getTime() - 7 * 86_400_000),
        approves_at: now,
        decided_by: divisionAdmin.userId,
        decided_at: now
      })
      .execute()
    const field = makeId('venueField')
    await trx
      .insertInto('venue_fields')
      .values({
        id: field,
        venue_id: venue,
        name: 'Field 1',
        sizes: ['60/90'],
        pin_latitude: null,
        pin_longitude: null,
        starts_on: null,
        ends_on: null,
        hours: null,
        windows: null,
        blackouts: []
      })
      .execute()
    return { league, ravens, herons, division, venue, field }
  })

  return {
    world,
    nonce,
    accounts: {
      ravensCoach,
      ravensScorekeeper,
      heronsCoach,
      divisionAdmin,
      divisionScorekeeper
    },
    ids: {
      ...ids,
      ravensName: `Ravens ${nonce}`,
      heronsName: `Herons ${nonce}`,
      divisionName: `Valley Spring ${nonce}`,
      venueName: `Valley Park ${nonce}`
    }
  }
}
