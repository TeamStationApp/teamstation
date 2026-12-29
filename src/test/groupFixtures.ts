import { expect } from 'chai'

import { type ApiKeyPermission, normalizePermissions } from '../common/apiKeys'
import { makeId } from '../common/ids'
import { userIdOfGumbo } from '../common/userId'
import type { Actor } from '../server/auth/sessions'
import { createSession, USER_API_KEY_PREFIX } from '../server/auth/sessions'
import { hashToken, makeToken } from '../server/auth/tokens'
import type { Clock } from '../server/groups/requests'
import type { GooglePlaces } from '../server/location/googlePlaces'
import type { eventInfoRoutes } from '../server/routes/eventInfo'
import type { AccountHarness, MountExtra } from './accountHarness'
import { creationHarness } from './creationHarness'
import { insertFixtureUsers } from './insertFixtureUsers'

export const demoLocality = {
  city: 'Demo City',
  region: 'Demo Region',
  country: 'US',
  placeId: null,
  timezone: 'UTC'
}
export const actor = (userId: number): Actor => ({
  userId: userIdOfGumbo(userId),
  isAdmin: false,
  scopes: []
})

export interface GroupFixture {
  h: AccountHarness
  clock: Clock
  advance: (milliseconds: number) => void
  leagueA: string
  leagueB: string
  divisionA: string
  playoffs: string
  divisionB: string
  teamA: string
  teamB: string
  standaloneDivision: string
  standaloneTeam: string
}

/** An API key of somebody's, holding these permissions: its id and secret. */
export async function addApiKey(
  f: Pick<GroupFixture, 'h'>,
  person: number,
  permissions: ApiKeyPermission[]
): Promise<{ id: string; secret: string }> {
  const id = makeId('userApiKey')
  const secret = USER_API_KEY_PREFIX + makeToken()
  await f.h.db
    .insertInto('user_api_keys')
    .values({
      id,
      user_id: userIdOfGumbo(person),
      name: `Key of ${person}`,
      token_hash: hashToken(secret),
      secret_sealed: 'sealed',
      permissions: normalizePermissions(permissions),
      created_at: new Date()
    })
    .execute()
  return { id, secret }
}

/** The season `seasonOfLeagueA` makes. */
export const DEMO_SEASON = 'szn_demo_spring'

/**
 * A season of league A, Demo Spring, holding its two divisions, for a test
 * that needs somewhere to put an assessment or a draft. Answers its id.
 */
export async function seasonOfLeagueA(
  f: Pick<GroupFixture, 'h' | 'leagueA' | 'divisionA' | 'playoffs'>,
  id = DEMO_SEASON
): Promise<string> {
  await f.h.db
    .insertInto('seasons')
    .values({
      id,
      league_id: f.leagueA,
      name: 'Demo Spring',
      starts_on: '2027-03-01',
      ends_on: '2027-05-31',
      timezone: 'UTC'
    })
    .execute()
  await f.h.db
    .updateTable('divisions')
    .set({ season_id: id })
    .where('id', 'in', [f.divisionA, f.playoffs])
    .execute()
  return id
}

export async function groupFixture(
  webRoot?: string,
  bindHost?: string,
  mountExtra?: MountExtra,
  cityLookup?: GooglePlaces,
  eventOptions: Parameters<typeof eventInfoRoutes>[2] = {},
  venueOptions: Parameters<typeof creationHarness>[6] = {},
  scoreboard?: Parameters<typeof creationHarness>[7]
): Promise<GroupFixture> {
  // Public readers and sign-in use the real clock. Start the controllable
  // fixture clock alongside it so newly created requests are not already expired.
  let timestamp = Date.now()
  let key = 0
  const clock = { now: () => new Date(timestamp) }
  const h = await creationHarness(
    webRoot,
    clock,
    bindHost,
    mountExtra,
    cityLookup,
    eventOptions,
    venueOptions,
    scoreboard
  )
  try {
    await h.db
      .updateTable('memberships')
      .set({ role: 'manager' })
      .where('team_id', '=', 'tem_account')
      .execute()
    for (const [id, name] of [
      [103, 'Mike Trout'],
      [104, 'Ichiro'],
      [105, 'José Alvarez'],
      [106, 'Tim Raines']
    ] as const) {
      await insertFixtureUsers(h.db, {
        id,
        legacyId: `usr_creation_${id}`,
        display_name: name,
        first_name: name.split(' ')[0],
        last_name: name.split(' ').slice(1).join(' '),
        login_enabled: true,
        is_admin: id === 105,
        email: `fixture${id}@example.com`,
        emailId: `email_creation_${id}`
      })
      h.tokens.set(
        id,
        (await createSession(h.db, userIdOfGumbo(id), 'creation-fixture')).token
      )
    }
    const create = async (
      kind: 'league' | 'division' | 'team',
      name: string,
      userId: number,
      parent?: { kind: 'league' | 'division'; id: string }
    ): Promise<string> => {
      const result = await h.request(
        'POST',
        `/${kind === 'league' ? 'leagues' : kind === 'division' ? 'divisions' : 'teams'}`,
        {
          name,
          idempotencyKey: `fixture-${++key}`,
          locality: demoLocality,
          startsOn: '2027-03-01',
          endsOn: '2027-05-31',
          timezone: 'UTC',
          parent
        },
        userId
      )
      expect(result.status).equals(201)
      const id = ((await result.json()) as { id: string }).id
      // These shared fixtures represent existing direct affiliations. Fresh
      // creation behavior is asserted separately, before any fixture grants.
      if (parent != null)
        await h.db
          .insertInto('scope_roles')
          .values({
            id: makeId('scopeRole'),
            user_id: userIdOfGumbo(userId),
            scope_type: kind,
            scope_id: id,
            role: 'admin',
            granted_by: userIdOfGumbo(userId)
          })
          .onConflict(oc =>
            oc
              .columns(['user_id', 'scope_type', 'scope_id', 'role'])
              .doNothing()
          )
          .execute()
      return id
    }
    const leagueA = await create('league', 'Demo League A', 101)
    const leagueB = await create('league', 'Demo League B', 102)
    const divisionA = await create('division', 'Demo Regular', 101, {
      kind: 'league',
      id: leagueA
    })
    const playoffs = await create('division', 'Demo Playoffs', 101, {
      kind: 'league',
      id: leagueA
    })
    const divisionB = await create('division', 'Demo Tournament', 102, {
      kind: 'league',
      id: leagueB
    })
    const teamA = await create('team', 'Demo Hawks', 101, {
      kind: 'division',
      id: divisionA
    })
    const teamB = await create('team', 'Demo Eagles', 102, {
      kind: 'division',
      id: divisionB
    })
    const standaloneDivision = await create('division', 'Demo Standalone', 103)
    const standaloneTeam = await create('team', 'Demo Visitors', 103)
    return {
      h,
      clock,
      advance: ms => {
        timestamp += ms
      },
      leagueA,
      leagueB,
      divisionA,
      playoffs,
      divisionB,
      teamA,
      teamB,
      standaloneDivision,
      standaloneTeam
    }
  } catch (error) {
    await h.close()
    throw error
  }
}
