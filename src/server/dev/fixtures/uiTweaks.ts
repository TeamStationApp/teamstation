import { makeId } from '../../../common/ids'
import type { Role } from '../../../common/roles'
import { createGroup } from '../../groups/createGroup'
import type { MediaContext } from '../../media/mediaContext'
import {
  createAccount,
  type FixtureAccount,
  type FixtureManifest,
  type WorldContext
} from './accounts'

const PEOPLE = {
  admin: { first: 'Babe', last: 'Ruth' },
  rival: { first: 'Lou', last: 'Gehrig' },
  nonmember: { first: 'Mike', last: 'Trout' },
  player: { first: 'Ichiro', last: 'Suzuki' }
}

const LOCALITY = {
  city: 'Demo City',
  region: 'Demo Region',
  country: 'US',
  placeId: null,
  timezone: 'UTC'
}

/** No group here has a picture, so nothing reads the media settings. */
const NO_MEDIA = {
  mediaRoot: '',
  ffmpegPath: '',
  mediaSecret: '',
  publicUrl: '',
  space: {}
} as unknown as MediaContext

/** The day of the division's events and of its scheduled and final games. */
const GAME_DAY = '2027-04-10T19:00:00Z'
const GAME_END = '2027-04-10T21:00:00Z'

/** The staff roles the reader holds on the Wolves besides administering them. */
export const READER_ROLES: Role[] = ['scorekeeper', 'coach']

/**
 * What the public pages, the settings cards and a game's playback read.
 *
 * Babe Ruth (`admin`, a site administrator) runs the Willow Woods league,
 * whose Winter Weekends (2027) and Spring Playoffs (2028) divisions both hold
 * his Winter Wolves; he is also their scorekeeper and coach. Lou Gehrig
 * runs another league whose tournament holds the Orchard Owls, and Mike
 * Trout (`nonmember`) belongs to no team here and owns a standalone one.
 * Ichiro plays for the Wolves. The Wolves have a practice and a team
 * meeting, and three games against the Owls: scheduled, live (begun an hour
 * before the seed, nobody has scored it) and final (4–2, with private notes,
 * a linescore and a ready video whose files are not there, which only
 * members may ask to play).
 *
 * The live game has no video: a scenario that plays one adds it through the
 * stack's media route, which makes the files as well as the row.
 */
export async function runUiTweaks(
  context: WorldContext
): Promise<FixtureManifest> {
  const { db, nonce } = context
  const world = 'ui-tweaks'
  const admin = await createAccount(context, world, 'admin', PEOPLE.admin, {
    isAdmin: true
  })
  const rival = await createAccount(context, world, 'rival', PEOPLE.rival)
  const nonmember = await createAccount(
    context,
    world,
    'nonmember',
    PEOPLE.nonmember
  )
  const player = await createAccount(context, world, 'player', PEOPLE.player)
  let key = 0
  const group = async (
    by: FixtureAccount,
    kind: 'league' | 'division' | 'team',
    name: string,
    dates: { startsOn: string; endsOn: string },
    parent?: { kind: 'league' | 'division'; id: string }
  ): Promise<string> => {
    const id = (
      await createGroup(
        db,
        { userId: by.userId, isAdmin: false, scopes: [] },
        {
          kind,
          name,
          idempotencyKey: `ui-tweaks-${nonce}-${++key}`,
          locality: LOCALITY,
          ...dates,
          timezone: 'UTC',
          ...(parent == null ? {} : { parent })
        },
        NO_MEDIA
      )
    ).id
    // An existing direct affiliation, as a group made under a parent has.
    await db
      .insertInto('scope_roles')
      .values({
        id: makeId('scopeRole'),
        user_id: by.userId,
        scope_type: kind,
        scope_id: id,
        role: 'admin',
        granted_by: by.userId
      })
      .onConflict(oc =>
        oc.columns(['user_id', 'scope_type', 'scope_id', 'role']).doNothing()
      )
      .execute()
    return id
  }
  const regular = { startsOn: '2027-03-01', endsOn: '2027-05-31' }
  const league = await group(admin, 'league', `Willow Woods ${nonce}`, regular)
  const division = await group(admin, 'division', 'Winter Weekends', regular, {
    kind: 'league',
    id: league
  })
  const playoffs = await group(
    admin,
    'division',
    'Spring Playoffs',
    { startsOn: '2028-03-01', endsOn: '2028-05-31' },
    { kind: 'league', id: league }
  )
  const rivalLeague = await group(
    rival,
    'league',
    `Demo League B ${nonce}`,
    regular
  )
  const rivalDivision = await group(
    rival,
    'division',
    'Demo Tournament',
    regular,
    {
      kind: 'league',
      id: rivalLeague
    }
  )
  const wolves = await group(admin, 'team', `Winter Wolves ${nonce}`, regular, {
    kind: 'division',
    id: division
  })
  const owls = await group(rival, 'team', `Orchard Owls ${nonce}`, regular, {
    kind: 'division',
    id: rivalDivision
  })
  const standalone = await group(
    nonmember,
    'team',
    `Demo Visitors ${nonce}`,
    regular
  )
  for (const divisionId of [division, playoffs])
    await db
      .insertInto('division_teams')
      .values({
        division_id: divisionId,
        team_id: wolves,
        joined_at: new Date('2027-01-01T00:00:00Z'),
        active: true
      })
      .onConflict(oc =>
        oc.columns(['division_id', 'team_id']).doUpdateSet({ active: true })
      )
      .execute()
  for (const role of READER_ROLES)
    await db
      .insertInto('scope_roles')
      .values({
        id: makeId('scopeRole'),
        user_id: admin.userId,
        scope_type: 'team',
        scope_id: wolves,
        role,
        granted_by: admin.userId
      })
      .execute()
  await db
    .insertInto('memberships')
    .values({
      id: makeId('membership'),
      user_id: player.userId,
      team_id: wolves,
      is_player: true
    })
    .execute()
  for (const type of ['practice', 'other'] as const)
    await db
      .insertInto('team_events')
      .values({
        id: makeId('teamEvent'),
        team_id: wolves,
        event_type: type,
        title: type === 'practice' ? 'Practice' : 'Team meeting',
        start_at: new Date(GAME_DAY),
        end_at: new Date(GAME_END),
        timezone: 'UTC',
        venue: 'Demo Field'
      })
      .execute()
  const games = {
    scheduledGame: makeId('game'),
    liveGame: makeId('game'),
    finalGame: makeId('game')
  }
  const now = Date.now()
  await db
    .insertInto('games')
    .values([
      {
        id: games.scheduledGame,
        home_team_id: wolves,
        away_team_id: owls,
        division_id: division,
        start_at: new Date(GAME_DAY),
        end_at: new Date(GAME_END),
        timezone: 'UTC',
        venue: 'Demo Field',
        status: 'scheduled'
      },
      {
        id: games.liveGame,
        home_team_id: wolves,
        away_team_id: owls,
        division_id: division,
        start_at: new Date(now - 3600_000),
        end_at: new Date(now + 3600_000),
        timezone: 'UTC',
        venue: 'Demo Field',
        status: 'inProgress'
      },
      {
        id: games.finalGame,
        home_team_id: wolves,
        away_team_id: owls,
        division_id: division,
        start_at: new Date(GAME_DAY),
        end_at: new Date(GAME_END),
        timezone: 'UTC',
        venue: 'Demo Field',
        status: 'final',
        home_score: 4,
        away_score: 2,
        notes: 'Private team notes',
        linescore: JSON.stringify({
          away: { runs: [1, 1], r: 2, h: 5, e: 1 },
          home: { runs: [3, 1], r: 4, h: 7, e: 0 }
        })
      }
    ])
    .execute()
  const finalVideo = makeId('video')
  await db
    .insertInto('videos')
    .values({
      id: finalVideo,
      game_id: games.finalGame,
      title: 'Demo recording',
      kind: 'program',
      status: 'ready',
      storage: 'local',
      duration_sec: 90,
      width: 640,
      height: 360,
      codecs: 'h264'
    })
    .execute()
  return {
    world,
    nonce,
    accounts: { admin, rival, nonmember, player },
    ids: {
      league,
      division,
      playoffs,
      rivalLeague,
      rivalDivision,
      wolves,
      owls,
      standalone,
      ...games,
      finalVideo
    }
  }
}
