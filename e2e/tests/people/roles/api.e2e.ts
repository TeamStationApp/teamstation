import { expect } from 'chai'

import { eventually } from '../../../core/readback'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  apiAs,
  guardiansWorld,
  needStills,
  sqlRows
} from '../../../rigs/people/guardianPages'

/** A walk-up song as the app's picker would send it. */
const SONG = {
  provider: 'appleMusic',
  providerId: '1000000001',
  isrc: null,
  title: 'Demo Walk-up',
  artist: 'Demo Band',
  album: null,
  artworkUrl: null,
  durationMs: 180000,
  startMs: 30000,
  endMs: 45000
}

/** A person's roles on a team, read back from the stack's database. */
async function teamRoles(
  ctx: HarnessContext,
  userId: string,
  teamId: string
): Promise<string[]> {
  return (
    await sqlRows(
      ctx,
      "SELECT role FROM scope_roles WHERE user_id = $1 AND scope_type = 'team' AND scope_id = $2",
      [userId, teamId]
    )
  )
    .map(row => String(row.role))
    .sort()
}

/**
 * Assistant equals Coach, Scorekeeper includes Songkeeper, and only the
 * roster managers (admin, coach, assistant, scorekeeper) read a full name.
 * Then the people API: an add by address that applies at once, the
 * notification it leaves, leaving, a coach refused Admin, and the division's
 * people.
 */
async function apiRoles(ctx: HarnessContext): Promise<void> {
  const world = await guardiansWorld(ctx)
  const { accounts, ids } = world
  const as = async (role: string): Promise<Awaited<ReturnType<typeof apiAs>>> =>
    await apiAs(ctx, accounts[role])

  const assistant = await as('assistant')
  const scorekeeper = await as('scorekeeper')
  const follower = await as('follower')
  const admin = await as('admin')
  const coach = await as('teamCoach')
  const hank = await as('oneTeam')

  const settings = await assistant(
    'PUT',
    `/teams/${ids.teamA}/players/${ids.alfonso}/settings`,
    { jersey: '8', positions: ['SS', 'CF'] }
  )
  expect(settings.status).equals(200)
  expect(settings.body).deep.include({ jersey: '8', positions: ['SS', 'CF'] })

  const song = await scorekeeper(
    'PUT',
    `/teams/${ids.teamA}/players/${accounts.ben.userId}/walk-up-song`,
    SONG
  )
  expect(song.status).equals(200)
  expect(song.body).deep.include({ title: 'Demo Walk-up' })

  const hidden = await follower('GET', `/players/${ids.alfonso}/name`)
  expect(hidden.status).equals(404)
  for (const reader of [scorekeeper, assistant]) {
    const named = await reader('GET', `/players/${ids.alfonso}/name`)
    expect(named.status).equals(200)
    expect(named.body).deep.include({
      firstName: 'Alfonso',
      lastName: 'Soriano'
    })
  }

  const assistantRoles = await assistant('GET', '/me/roles')
  expect(assistantRoles.status).equals(200)
  expect(assistantRoles.body.teams[ids.teamA]).deep.equals(['assistant'])
  const scorekeeperRoles = await scorekeeper('GET', '/me/roles')
  expect(scorekeeperRoles.body.teams[ids.teamA]).deep.equals([
    'scorekeeper',
    'songkeeper'
  ])
  const adminRoles = await admin('GET', '/me/roles')
  expect(adminRoles.body.teams[ids.teamA]).includes('assistant')

  // The admin adds Hank Majeski, who has an account, as Scorekeeper of the
  // Hawks by his address: no invitation.
  const added = await admin('POST', `/manage/team/${ids.teamA}/people`, {
    email: accounts.oneTeam.email,
    flags: ['scorekeeper'],
    idempotencyKey: `people-add-hank-${world.nonce}`
  })
  expect(added.status).equals(201)
  expect(added.body.added).equals(true)
  await eventually(async () => {
    expect(
      await teamRoles(ctx, accounts.oneTeam.userId, ids.teamA)
    ).deep.equals(['scorekeeper'])
  })
  // A grant is History from the start, and lights no bell.
  const pending = await hank('GET', '/me/notifications')
  expect(pending.body.hasPending).equals(false)
  expect(
    (pending.body.items as Array<{ type: string }>).some(
      item => item.type === 'grant'
    )
  ).equals(false)
  const told = await hank('GET', '/me/notifications?history=1')
  const grant = (
    told.body.items as Array<{ type: string; title: string; leave: unknown }>
  ).find(item => item.type === 'grant')
  expect(grant?.title).equals(
    `Babe Ruth added you as Scorekeeper of ${ids.teamAName}`
  )
  expect(grant?.leave).deep.equals({
    kind: 'team',
    id: ids.teamA,
    name: ids.teamAName
  })
  // Hank leaves the Hawks himself.
  const left = await hank('DELETE', `/me/groups/team/${ids.teamA}`)
  expect(left.body).deep.equals({ removed: true })
  expect(await teamRoles(ctx, accounts.oneTeam.userId, ids.teamA)).deep.equals(
    []
  )

  // Ichiro, coach of the Hawks, may give Grant Hartwig any role but Admin.
  const grant2 = `/manage/team/${ids.teamA}/people/${accounts.follower.userId}/roles`
  const refused = await coach('PUT', `${grant2}/admin`, {})
  expect(refused.status).equals(403)
  const given = await coach('PUT', `${grant2}/videographer`, {})
  expect(given.body).deep.equals({
    userId: accounts.follower.userId,
    roles: ['videographer'],
    member: true
  })
  // Grant steps down as videographer.
  const down = await follower(
    'DELETE',
    `/me/groups/team/${ids.teamA}/roles/videographer`
  )
  expect(down.body.roles).deep.equals([])
  // Demo Regular's people, by section.
  const division = await admin('GET', `/divisions/${ids.divisionA}/people`)
  expect(division.status).equals(200)
  expect(division.body.manages).equals(true)
}

/**
 * Every route the non-member view touches, as the follower, somebody
 * signed in who follows nothing, nobody signed in, and a member. The two
 * signed in who are not members read the same answers, following or not.
 */
async function nonMemberApi(ctx: HarnessContext): Promise<void> {
  const world = await guardiansWorld(ctx)
  // A member's answer to the still route is the still the world kept.
  needStills(world)
  const { accounts, ids } = world
  const { posterSecond } = await import('../../../../src/server/media/posters')
  const routes = [
    `/teams/${ids.teamA}`,
    `/teams/${ids.teamA}/roster`,
    `/teams/${ids.teamA}/games`,
    `/teams/${ids.teamA}/stats`,
    `/teams/${ids.teamA}/stats?kind=pitching`,
    `/divisions/${ids.divisionA}/standings`,
    `/games/${ids.game1}`,
    `/games/${ids.game1}/box-score`,
    `/videos/${ids.video1}/highlights`,
    `/videos/${ids.video1}/playback`,
    `/videos/${ids.video1}/still?t=${posterSecond(Number(ids.videoSeconds))}`
  ]
  const expected: number[][] = [
    // follower, stranger, nobody, member
    [200, 200, 200, 200],
    [200, 200, 401, 200],
    [200, 200, 401, 200],
    [403, 403, 401, 200],
    [403, 403, 401, 200],
    [200, 200, 401, 200],
    // Games are public: anybody signed out gets the non-member view.
    [200, 200, 200, 200],
    [403, 403, 401, 200],
    // Anybody signed in reads a game's highlights, which name its players.
    [200, 200, 401, 200],
    [403, 403, 401, 200],
    [403, 403, 401, 200]
  ]
  const readers = [
    { name: 'follower', call: await apiAs(ctx, accounts.follower) },
    { name: 'stranger', call: await apiAs(ctx, accounts.oneTeam) },
    { name: 'nobody', call: await apiAs(ctx, null) },
    { name: 'member', call: await apiAs(ctx, accounts.teamCoach) }
  ]
  for (const [at, { name, call }] of readers.entries()) {
    // The follower and the stranger, the two signed in who are not members.
    const outside = at < 2
    for (const [index, route] of routes.entries()) {
      const answer = await call('GET', route)
      expect(answer.status, `${route} as ${name}`).equals(expected[index][at])
      if (answer.status === 403)
        expect(answer.body).deep.equals({
          code: 'membersOnly',
          message: 'You need to be a member of one of the teams to see this.'
        })
      if (index === 0) expect(answer.body.nonMemberView).equals(outside)
      if (index === 6 && answer.status === 200) {
        const nonMember = name !== 'member'
        expect(answer.body.nonMemberView).equals(nonMember)
        expect(answer.body.linescore.home.h).equals(nonMember ? null : 9)
      }
      if (index === 1 && answer.status === 200) {
        const alfonso = (
          answer.body as Array<{ userId: string; avatarUrl: string | null }>
        ).find(row => row.userId === ids.alfonso)
        expect(alfonso?.avatarUrl == null, name).equals(outside)
      }
    }
  }
}

export default defineHarness({
  id: 'people/roles/api',
  title:
    'Team roles and the non-member view through the API: who may change what, and what an outsider is given',
  kind: 'e2e',
  covers: [
    'src/server/routes/teamMembers.ts',
    'src/server/routes/walkUpSongs.ts',
    'src/server/routes/users.ts',
    'src/server/routes/manage.ts',
    'src/server/routes/groups.ts',
    'src/server/routes/people.ts',
    'src/server/routes/teams.ts',
    'src/server/routes/media.ts',
    'src/server/routes/stats.ts',
    'src/server/routes/divisions.ts',
    'src/server/groups/**',
    'src/server/notifications/**'
  ],
  stack: 'isolated',
  fixtures: ['guardians'],
  exclusive: false,
  surfaces: { 'web-chromium': { devices: [] } },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 3,
  guards: [],
  faults: ['api-500', 'api-garbage', 'wrong-data', 'not-saved'],
  manual: false,
  scenarios: {
    'api-roles': apiRoles,
    'non-member-api': nonMemberApi
  }
})
