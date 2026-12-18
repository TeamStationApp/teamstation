import { makeId } from '../../../common/ids'
import type { Role } from '../../../common/roles'
import { createTeam } from '../../teams/createTeam'
import {
  createAccount,
  type FixtureAccount,
  type FixtureManifest,
  type Person,
  type WorldContext
} from './accounts'

/**
 * Each hero role, the person who holds it on the home team and the team
 * roles given to them there. `admin` makes both teams, so is their
 * administrator and nothing else.
 */
export const HERO_ROLES: Record<string, { person: Person; roles: Role[] }> = {
  scorer: {
    person: { first: 'Walker', last: 'Buehler' },
    roles: ['admin', 'scorekeeper']
  },
  member: { person: { first: 'Clayton', last: 'Kershaw' }, roles: [] },
  coach: { person: { first: 'Dave', last: 'Roberts' }, roles: ['coach'] },
  songkeeper: {
    person: { first: 'Max', last: 'Muncy' },
    roles: ['songkeeper']
  },
  videographer: {
    person: { first: 'Chris', last: 'Taylor' },
    roles: ['videographer']
  },
  admin: { person: { first: 'Babe', last: 'Ruth' }, roles: [] },
  all: {
    person: { first: 'Mookie', last: 'Betts' },
    roles: ['coach', 'scorekeeper', 'songkeeper', 'videographer']
  }
}

/** The scheduled game's start: a Sunday, so its hero line is known. */
export const SCHEDULED_START = '2027-10-03T18:00:00Z'
/** The final game: the Badgers won at home, 14 to 5. */
export const FINAL_START = '2026-09-27T18:00:00Z'
export const FINAL_SCORE = { home: 14, away: 5 }

/**
 * The game page's hero, as every role sees it: the Badgers' scheduled game
 * against Monument Trails at Amber Gardens, which nobody has scored, and
 * their final against the same side, with a linescore that carries each
 * side's team stats. One account per hero role on the Badgers (`HERO_ROLES`),
 * each a member of the team. Neither game is in a division, so the record the
 * hero shows beside Home and Away is the divisionless one: the final alone
 * (Badgers 1–0, Monument Trails 0–1).
 */
export async function runGameHero(
  context: WorldContext
): Promise<FixtureManifest> {
  const { db, nonce } = context
  const world = 'game-hero'
  const accounts: Record<string, FixtureAccount> = {}
  for (const [role, { person }] of Object.entries(HERO_ROLES))
    accounts[role] = await createAccount(context, world, role, person)
  const owner = { userId: accounts.admin.userId, isAdmin: false }
  const home = await createTeam(
    db,
    { name: `Badgers ${nonce}`, externalIds: [] },
    owner
  )
  const away = await createTeam(
    db,
    { name: `Monument Trails ${nonce}`, externalIds: [] },
    owner
  )
  for (const [role, { roles }] of Object.entries(HERO_ROLES)) {
    if (role === 'admin') continue
    const userId = accounts[role].userId
    await db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: userId,
        team_id: home.id,
        role: 'member'
      })
      .execute()
    for (const given of roles)
      await db
        .insertInto('scope_roles')
        .values({
          id: makeId('scopeRole'),
          user_id: userId,
          scope_type: 'team',
          scope_id: home.id,
          role: given,
          granted_by: accounts.admin.userId
        })
        .execute()
  }
  const scheduledGame = makeId('game')
  const finalGame = makeId('game')
  await db
    .insertInto('games')
    .values([
      {
        id: scheduledGame,
        home_team_id: home.id,
        away_team_id: away.id,
        start_at: new Date(SCHEDULED_START),
        end_at: new Date(Date.parse(SCHEDULED_START) + 2 * 3600_000),
        timezone: 'UTC',
        venue: 'Amber Gardens',
        status: 'scheduled'
      },
      {
        id: finalGame,
        home_team_id: home.id,
        away_team_id: away.id,
        start_at: new Date(FINAL_START),
        end_at: new Date(Date.parse(FINAL_START) + 2 * 3600_000),
        timezone: 'UTC',
        venue: 'Amber Gardens',
        status: 'final',
        home_score: FINAL_SCORE.home,
        away_score: FINAL_SCORE.away,
        linescore: JSON.stringify({
          away: {
            runs: [1, 0, 2, 0, 0, 2],
            r: FINAL_SCORE.away,
            h: 8,
            e: 3,
            bb: 4,
            k: 6,
            hr: 1,
            hbp: 0
          },
          home: {
            runs: [3, 4, 0, 5, 2, 0],
            r: FINAL_SCORE.home,
            h: 15,
            e: 1,
            bb: 6,
            k: 3,
            hr: 2,
            hbp: 1
          }
        })
      }
    ])
    .execute()
  return {
    world,
    nonce,
    accounts,
    ids: {
      homeTeam: home.id,
      homeTeamName: home.name,
      awayTeam: away.id,
      awayTeamName: away.name,
      scheduledGame,
      scheduledStart: SCHEDULED_START,
      finalGame,
      venue: 'Amber Gardens',
      // What each account holds on the home team, for the specs to expect
      // its actions from: `scorerRoles` is "admin,scorekeeper".
      ...Object.fromEntries(
        Object.entries(HERO_ROLES).map(([role, { roles }]) => [
          `${role}Roles`,
          roles.join(',')
        ])
      )
    }
  }
}
