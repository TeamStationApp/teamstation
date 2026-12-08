/**
 * The `guardians` world: guardians, roles, the non-member view, membership
 * and Home cards, as `src/test/guardianFixture.ts` builds them on
 * `groupFixture`'s leagues, divisions and teams, under ids of its own so two
 * seeds on one stack never meet. Every league, division and team name ends in
 * the nonce; people keep the legacy fixture's invented names.
 *
 * Demo Hawks (`teamA`, in Demo Regular of Demo League A) has six players:
 * Alfonso Soriano (#7, SS 2B), Ben Chapman (#12, P 1B; Ben's account signs
 * in), Cody Decker (#23, C), Drew Ellis (#4, CF LF), Elijah Dukes (#15, 3B)
 * and Frank Thomas (#31, RF). Tim Raines is Alfonso's guardian, with no
 * membership of his own. Demo Regular has a coach (Mike Trout); the team has
 * a coach (Ichiro), an assistant (Owen Miller) and a scorekeeper (Nick
 * Punto), each a member who does not play. Gil Hodges, Ivan Rodriguez and
 * Jorge Posada are members of the Hawks with no role. Grant Hartwig and
 * Felipe Alou follow the team and belong to nothing; Sandy Leon is a member
 * of Demo Regular and Leo Gomez of Demo League A. Alfonso also plays for
 * Demo Comets (#9, P), in Demo Playoffs, which nobody else belongs to, and
 * played one Comets game. Hank Majeski runs Demo Rookies, a standalone team,
 * and nothing else. Jason Kipnis and Freddie Freeman belong to nothing.
 *
 * The Hawks compete in Demo Regular (2026), so it has a table, and the
 * Comets in Demo Playoffs (2027). Two final games of the Hawks in Demo
 * Regular: game 1, Hawks 6 Visitors 3 on 20 September 2026, with a line
 * score; game 2, Hawks 5 at Eagles 2 on 13 September. Each has a ready
 * two-hour program video and credited plays, so highlights list (four in
 * game 1, three of them Alfonso's; two in game 2). Every still those lists
 * and the schedule's posters point at is kept in the stack's Space before a
 * page asks, as the legacy fixture kept them (`ids.stillsKept` counts them;
 * `0` where the stack has no Space). Alfonso has a picture path, which a
 * non-member is never sent. Jorge has three guardian requests declined by
 * those with a say eight days ago: the block they started has ended.
 *
 * Accounts (each signs in with its password through `ctx.signIn(role)`):
 *
 *   admin        Babe Ruth: created and administers Demo League A, Demo
 *                Regular, Demo Playoffs, the Hawks and the Comets
 *   teamCoach    Ichiro (display name only): coach of the Hawks
 *   assistant    Owen Miller: assistant of the Hawks
 *   scorekeeper  Nick Punto: scorekeeper of the Hawks
 *   guardian     Tim Raines: guardian of Alfonso, no membership
 *   follower     Grant Hartwig: follows the Hawks, belongs to nothing
 *   oneTeam      Hank Majeski: runs Demo Rookies and nothing else
 *   ben          Ben Chapman: a Hawks player who signs in
 *   invitee      Freddie Freeman: belongs to nothing; a guardian invites him
 *   asker        Gil Hodges: Hawks member with no role, who asks
 *   declined     Ivan Rodriguez: Hawks member with no role, who is declined
 *   lapsed       Jorge Posada: Hawks member with no role, three declines
 *                eight days old
 *   first        Jason Kipnis: belongs to nothing; a coach invites him
 *
 * Ids (`manifest.ids`, all strings):
 *
 *   leagueA, leagueB, divisionA (Demo Regular), playoffs (Demo Playoffs),
 *   divisionB (Demo Tournament), standaloneDivision, teamA (Demo Hawks), teamB
 *   (Demo Eagles), standaloneTeam (Demo Visitors), secondTeam (Demo
 *   Comets), rookies (Demo Rookies): the groups. Their names, ending in
 *   the nonce: leagueAName, divisionAName, playoffsName, teamAName,
 *   teamBName, standaloneTeamName, secondTeamName, rookiesName.
 *   alfonso, cody, drew, elijah, frank (players who cannot sign in), sandy,
 *   leo, felipe, divisionCoach, leagueBAdmin: user ids of people with no
 *   account (an account's id is `accounts.<role>.userId`). alfonsoGumbo:
 *   Alfonso's scoring id, as credits and stat lines name him.
 *   game1, game2, video1, video2: the Hawks' two final games and their
 *   videos; cometsGame: the Comets' final, Alfonso's only game there.
 *   videoSeconds: each video's length. stillsKept: how many stills the
 *   world put in the Space.
 */
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

import { makeId } from '../../../common/ids'
import type { Role } from '../../../common/roles'
import { createGroup } from '../../groups/createGroup'
import type { MediaContext } from '../../media/mediaContext'
import { posterSecond } from '../../media/posters'
import type { SpaceSettings } from '../../media/spacesHls'
import { stillKey, stillSecond } from '../../media/stills'
import { highlightSettings } from '../../settings'
import { ensureGumboId, insertUser } from '../../users/insertUser'
import {
  createAccount,
  type FixtureAccount,
  type FixtureManifest,
  type Person,
  type WorldContext
} from './accounts'

const WORLD = 'guardians'

/** Puts one still in the Space: its key and its JPEG. */
export type StillKeeper = (key: string, body: Buffer) => Promise<void>

/** How long each video is, in seconds: a two-hour game, as the legacy fixture's. */
export const VIDEO_SECONDS = 7200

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

const ACCOUNTS: Record<string, Person> = {
  admin: { first: 'Babe', last: 'Ruth' },
  teamCoach: { first: 'Ichiro', last: '' },
  assistant: { first: 'Owen', last: 'Miller' },
  scorekeeper: { first: 'Nick', last: 'Punto' },
  guardian: { first: 'Tim', last: 'Raines' },
  follower: { first: 'Grant', last: 'Hartwig' },
  oneTeam: { first: 'Hank', last: 'Majeski' },
  ben: { first: 'Ben', last: 'Chapman' },
  invitee: { first: 'Freddie', last: 'Freeman' },
  asker: { first: 'Gil', last: 'Hodges' },
  declined: { first: 'Ivan', last: 'Rodriguez' },
  lapsed: { first: 'Jorge', last: 'Posada' },
  first: { first: 'Jason', last: 'Kipnis' }
}

/** The Hawks' players, in the legacy fixture's order; Ben's is an account. */
const PLAYERS = [
  {
    key: 'alfonso',
    first: 'Alfonso',
    last: 'Soriano',
    jersey: '7',
    positions: ['SS', '2B']
  },
  {
    key: 'ben',
    first: 'Ben',
    last: 'Chapman',
    jersey: '12',
    positions: ['P', '1B']
  },
  {
    key: 'cody',
    first: 'Cody',
    last: 'Decker',
    jersey: '23',
    positions: ['C']
  },
  {
    key: 'drew',
    first: 'Drew',
    last: 'Ellis',
    jersey: '4',
    positions: ['CF', 'LF']
  },
  {
    key: 'elijah',
    first: 'Elijah',
    last: 'Dukes',
    jersey: '15',
    positions: ['3B']
  },
  {
    key: 'frank',
    first: 'Frank',
    last: 'Thomas',
    jersey: '31',
    positions: ['RF']
  }
] as const

/**
 * Seeds the world. `keepStill` puts the pages' stills in the Space; left
 * out, the stack's own Space is used (`stackSpace`), when it has one.
 */
export async function runGuardians(
  context: WorldContext,
  options: { keepStill?: StillKeeper | null } = {}
): Promise<FixtureManifest> {
  const { db, nonce } = context
  const named = (name: string): string => `${name} ${nonce}`
  const ids: Record<string, string> = {}

  const accounts: Record<string, FixtureAccount> = {}
  for (const [role, person] of Object.entries(ACCOUNTS))
    accounts[role] = await createAccount(context, WORLD, role, person)
  // Every account's address is verified, as the legacy fixture's were: an
  // administrator who adds one by address adds that account at once.
  await db
    .updateTable('user_emails')
    .set({ verified_at: new Date() })
    .where(
      'user_id',
      'in',
      Object.values(accounts).map(account => account.userId as never)
    )
    .execute()
  // Ichiro goes by one name, as the legacy fixture had him.
  await db
    .updateTable('users')
    .set({ display_name: 'Ichiro', last_name: '' })
    .where('id', '=', accounts.teamCoach.userId as never)
    .execute()
  accounts.teamCoach = { ...accounts.teamCoach, displayName: 'Ichiro' }

  /**
   * Somebody with no account: a player, or an adult a page lists. `creates`
   * marks one who makes groups here: creating a group asks for a person who
   * may sign in (as `groupFixture`'s were), though with no password or
   * address nobody can sign in as them.
   */
  const plain = async (
    first: string,
    last: string,
    creates = false
  ): Promise<string> =>
    await insertUser(db, {
      display_name: `${first} ${last}`,
      first_name: first,
      last_name: last,
      login_enabled: creates,
      onboarding_step: 'complete',
      onboarding_completed_at: new Date()
    })
  ids.leagueBAdmin = await plain('Lou', 'Gehrig', true)
  ids.divisionCoach = await plain('Mike', 'Trout', true)

  let key = 0
  /**
   * A group as `POST /groups` makes it, with its creator an administrator of
   * it even where a parent's administration would cover them, as
   * `groupFixture` holds it.
   */
  const group = async (
    by: string,
    kind: 'league' | 'division' | 'team',
    name: string,
    parent?: { kind: 'league' | 'division'; id: string }
  ): Promise<string> => {
    const { id } = await createGroup(
      db,
      { userId: by, isAdmin: false, scopes: [] },
      {
        kind,
        name,
        idempotencyKey: `${WORLD}-${nonce}-${++key}`,
        locality: LOCALITY,
        startsOn: '2027-03-01',
        endsOn: '2027-05-31',
        timezone: 'UTC',
        ...(parent == null ? {} : { parent })
      },
      NO_MEDIA
    )
    await role(by, kind, id, 'admin', by)
    return id
  }
  const role = async (
    userId: string,
    scopeType: 'league' | 'division' | 'team',
    scopeId: string,
    name: Role,
    grantedBy = accounts.admin.userId
  ): Promise<void> => {
    await db
      .insertInto('scope_roles')
      .values({
        id: makeId('scopeRole'),
        user_id: userId as never,
        scope_type: scopeType,
        scope_id: scopeId,
        role: name,
        granted_by: grantedBy as never,
        granted_at: new Date()
      })
      .onConflict(oc =>
        oc.columns(['user_id', 'scope_type', 'scope_id', 'role']).doNothing()
      )
      .execute()
  }

  const babe = accounts.admin.userId
  ids.leagueA = await group(babe, 'league', named('Demo League A'))
  ids.leagueB = await group(ids.leagueBAdmin, 'league', named('Demo League B'))
  ids.divisionA = await group(babe, 'division', named('Demo Regular'), {
    kind: 'league',
    id: ids.leagueA
  })
  ids.playoffs = await group(babe, 'division', named('Demo Playoffs'), {
    kind: 'league',
    id: ids.leagueA
  })
  ids.divisionB = await group(
    ids.leagueBAdmin,
    'division',
    named('Demo Tournament'),
    { kind: 'league', id: ids.leagueB }
  )
  ids.teamA = await group(babe, 'team', named('Demo Hawks'), {
    kind: 'division',
    id: ids.divisionA
  })
  ids.teamB = await group(ids.leagueBAdmin, 'team', named('Demo Eagles'), {
    kind: 'division',
    id: ids.divisionB
  })
  ids.standaloneDivision = await group(
    ids.divisionCoach,
    'division',
    named('Demo Standalone')
  )
  ids.standaloneTeam = await group(
    ids.divisionCoach,
    'team',
    named('Demo Visitors')
  )
  ids.secondTeam = await group(babe, 'team', named('Demo Comets'), {
    kind: 'division',
    id: ids.playoffs
  })
  ids.rookies = await group(
    accounts.oneTeam.userId,
    'team',
    named('Demo Rookies')
  )
  for (const [field, name] of [
    ['divisionAName', 'Demo Regular'],
    ['playoffsName', 'Demo Playoffs'],
    ['leagueAName', 'Demo League A'],
    ['teamAName', 'Demo Hawks'],
    ['teamBName', 'Demo Eagles'],
    ['standaloneTeamName', 'Demo Visitors'],
    ['secondTeamName', 'Demo Comets'],
    ['rookiesName', 'Demo Rookies']
  ])
    ids[field] = named(name)
  // Demo Regular is this year's and Demo Playoffs next year's, so a player's
  // Teams tab has an order to show.
  await db
    .updateTable('divisions')
    .set({ year: 2026 })
    .where('id', '=', ids.divisionA)
    .execute()
  // The Hawks compete in Demo Regular, so it has a table; the Comets in
  // Demo Playoffs.
  await db
    .insertInto('division_teams')
    .values([
      { division_id: ids.divisionA, team_id: ids.teamA },
      { division_id: ids.playoffs, team_id: ids.secondTeam }
    ])
    .onConflict(oc => oc.doNothing())
    .execute()

  // The players: Ben's account, everybody else nobody signs in as.
  const playerIds: Record<string, string> = {}
  for (const player of PLAYERS) {
    playerIds[player.key] =
      player.key === 'ben'
        ? accounts.ben.userId
        : await insertUser(db, {
            display_name: `${player.first} ${player.last}`,
            first_name: player.first,
            last_name: player.last,
            login_enabled: false
          })
    if (player.key !== 'ben') ids[player.key] = playerIds[player.key]
    await db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: playerIds[player.key] as never,
        team_id: ids.teamA,
        role: 'member',
        is_player: true,
        jersey: player.jersey,
        positions: [...player.positions]
      })
      .execute()
  }
  const alfonso = playerIds.alfonso
  const gumbo = await ensureGumboId(db, alfonso)
  ids.alfonsoGumbo = String(gumbo)
  const gumbos: Record<string, number> = { alfonso: gumbo }
  for (const key of ['ben', 'cody'])
    gumbos[key] = await ensureGumboId(db, playerIds[key])
  // Alfonso's picture: a non-member is never sent it.
  await db
    .updateTable('users')
    .set({ avatar_path: `avatars/${WORLD}-${nonce}` })
    .where('id', '=', alfonso as never)
    .execute()
  // Alfonso is #9 and pitches for the Comets too.
  await db
    .insertInto('memberships')
    .values({
      id: makeId('membership'),
      user_id: alfonso as never,
      team_id: ids.secondTeam,
      role: 'member',
      is_player: true,
      jersey: '9',
      positions: ['P']
    })
    .execute()

  await db
    .insertInto('user_links')
    .values({
      id: makeId('userLink'),
      user_id: accounts.guardian.userId as never,
      related_user_id: alfonso as never,
      kind: 'guardian',
      can_manage: true,
      created_at: new Date()
    })
    .execute()

  await role(ids.divisionCoach, 'division', ids.divisionA, 'coach')
  await role(accounts.teamCoach.userId, 'team', ids.teamA, 'coach')
  await role(accounts.assistant.userId, 'team', ids.teamA, 'assistant')
  await role(accounts.scorekeeper.userId, 'team', ids.teamA, 'scorekeeper')
  for (const member of [
    'teamCoach',
    'assistant',
    'scorekeeper',
    'asker',
    'declined',
    'lapsed'
  ])
    await db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: accounts[member].userId as never,
        team_id: ids.teamA,
        role: 'member',
        is_player: false
      })
      .execute()

  // The roster's spectators and followers beyond the team's own.
  ids.sandy = await plain('Sandy', 'Leon')
  ids.leo = await plain('Leo', 'Gomez')
  ids.felipe = await plain('Felipe', 'Alou')
  await db
    .insertInto('division_members')
    .values({
      id: makeId('divisionMember'),
      user_id: ids.sandy as never,
      division_id: ids.divisionA
    })
    .execute()
  await db
    .insertInto('league_members')
    .values({
      id: makeId('leagueMember'),
      user_id: ids.leo as never,
      league_id: ids.leagueA
    })
    .execute()
  for (const follower of [accounts.follower.userId, ids.felipe])
    await db
      .insertInto('follows')
      .values({
        user_id: follower as never,
        group_type: 'team',
        group_id: ids.teamA
      })
      .execute()

  // The Hawks' two finals in Demo Regular, each with a ready video.
  const games = [
    {
      key: 'game1',
      home: ids.teamA,
      away: ids.standaloneTeam,
      startAt: new Date('2026-09-20T18:00:00Z'),
      homeScore: 6,
      awayScore: 3,
      // Innings 1–3 and the totals the non-member view shows, bar the hits.
      linescore: {
        away: { runs: [1, 0, 2], r: 3, h: 6, e: 2, bb: 1, k: 4, hr: 0, hbp: 1 },
        home: { runs: [2, 1, 3], r: 6, h: 9, e: 0, bb: 3, k: 2, hr: 1, hbp: 0 }
      }
    },
    {
      key: 'game2',
      home: ids.teamB,
      away: ids.teamA,
      startAt: new Date('2026-09-13T18:00:00Z'),
      homeScore: 2,
      awayScore: 5,
      linescore: null
    }
  ]
  for (const [index, g] of games.entries()) {
    const gameId = makeId('game')
    const videoId = makeId('video')
    ids[g.key] = gameId
    ids[`video${index + 1}`] = videoId
    await db
      .insertInto('games')
      .values({
        id: gameId,
        home_team_id: g.home,
        away_team_id: g.away,
        division_id: ids.divisionA,
        start_at: g.startAt,
        venue: 'Demo Field',
        status: 'final',
        home_score: g.homeScore,
        away_score: g.awayScore,
        timezone: 'UTC',
        ...(g.linescore == null
          ? {}
          : { linescore: JSON.stringify(g.linescore) })
      })
      .execute()
    await db
      .insertInto('videos')
      .values({
        id: videoId,
        game_id: gameId,
        kind: 'program',
        title: 'Demo game video',
        storage: 'spaces',
        status: 'ready',
        start_at: g.startAt,
        duration_sec: VIDEO_SECONDS
      })
      .execute()
  }
  ids.videoSeconds = String(VIDEO_SECONDS)

  // The credited plays the highlights list, all the Hawks' at bat.
  const plays = [
    {
      game: 0,
      minutes: 12,
      player: 'alfonso',
      type: 'single',
      label: 'Single'
    },
    {
      game: 0,
      minutes: 25,
      player: 'ben',
      type: 'strikeout',
      label: 'Strikeout'
    },
    {
      game: 0,
      minutes: 41,
      player: 'alfonso',
      type: 'double',
      label: 'Double'
    },
    {
      game: 0,
      minutes: 58,
      player: 'alfonso',
      type: 'home_run',
      label: 'Home run'
    },
    {
      game: 1,
      minutes: 18,
      player: 'alfonso',
      type: 'triple',
      label: 'Triple'
    },
    { game: 1, minutes: 33, player: 'cody', type: 'single', label: 'Single' }
  ]
  const shortName: Record<string, string> = {
    alfonso: 'Alfonso S',
    ben: 'Ben C',
    cody: 'Cody D'
  }
  const playSeconds: number[][] = [[], []]
  for (const [index, play] of plays.entries()) {
    const g = games[play.game]
    const gameId = ids[g.key]
    const at = new Date(g.startAt.getTime() + play.minutes * 60_000)
    playSeconds[play.game].push(play.minutes * 60)
    const name = shortName[play.player]
    await db
      .insertInto('events')
      .values({
        id: `evt_${WORLD}_${nonce}_${index}`,
        gameId,
        startTime: at.toISOString(),
        battingTeamId: ids.teamA,
        gumbo: {
          about: {
            atBatIndex: index,
            inning: index + 1,
            halfInning: g.home === ids.teamA ? 'bottom' : 'top',
            isScoringPlay: false,
            startTime: at.toISOString()
          },
          result: { eventType: play.type, awayScore: 0, homeScore: 0 },
          credits: [
            {
              eventType: play.type,
              label: `${play.label}: ${name}`,
              teamId: ids.teamA,
              creditUserId: gumbos[play.player],
              credit: { name, role: 'batter', position: null }
            }
          ]
        }
      })
      .execute()
  }

  // The Comets' final, where Alfonso played: the team stays on his page
  // after he leaves it.
  ids.cometsGame = makeId('game')
  await db
    .insertInto('games')
    .values({
      id: ids.cometsGame,
      home_team_id: ids.secondTeam,
      away_team_id: ids.standaloneTeam,
      division_id: ids.playoffs,
      start_at: new Date('2026-09-27T18:00:00Z'),
      venue: 'Demo Field',
      status: 'final',
      home_score: 4,
      away_score: 1,
      timezone: 'UTC'
    })
    .execute()

  // Jorge's three requests, declined eight days ago by Tim for Alfonso and
  // by the coach for Drew and Frank, who have no guardian.
  const day = 24 * 3600 * 1000
  const decided = Date.now() - 8 * day
  for (const [index, [player, decider]] of [
    [alfonso, accounts.guardian.userId],
    [playerIds.drew, accounts.teamCoach.userId],
    [playerIds.frank, accounts.teamCoach.userId]
  ].entries())
    await db
      .insertInto('group_requests')
      .values({
        id: makeId('invite'),
        kind: 'guardian',
        sender_id: accounts.lapsed.userId,
        sender_scope_type: null,
        sender_scope_id: null,
        terms: {
          kind: 'guardian',
          playerUserId: player,
          guardian: { userId: accounts.lapsed.userId }
        },
        status: 'declined',
        sent_at: new Date(decided - day + index * 60_000),
        expires_at: new Date(decided + 6 * day + index * 60_000),
        resolved_at: new Date(decided + index * 60_000),
        resolved_by: decider
      })
      .execute()

  const keep =
    options.keepStill === undefined
      ? await stackSpaceKeeper()
      : options.keepStill
  let kept = 0
  if (keep != null) {
    const still = await readFile(
      resolve(__dirname, '../../../test/fixtures/still.jpg')
    )
    // The highlight list's moment for each play, as `withDropped` works it
    // out: the tap, less the lag the node is set to, into the video.
    const { lagSec } = await highlightSettings(db, true)
    for (const [index, seconds] of playSeconds.entries()) {
      const videoId = ids[`video${index + 1}`]
      const moments = new Set([
        stillSecond(posterSecond(VIDEO_SECONDS)),
        ...seconds.map(at => stillSecond(Math.round((at - lagSec) * 10) / 10))
      ])
      for (const second of moments) {
        await keep(stillKey(videoId, second), still)
        kept += 1
      }
    }
  }
  ids.stillsKept = String(kept)

  return { world: WORLD, nonce, accounts, ids }
}

/**
 * The server config of the checkout this file is in: on a pool stack, the
 * one the stack's API runs on, which names the stack's own Space.
 */
const CHECKOUT_CONFIG = resolve(__dirname, '../../../../serverConfig.json')

/** Puts stills in the stack's Space, if it has one. */
async function stackSpaceKeeper(): Promise<StillKeeper | null> {
  const { serverConfig } = await import('../../serverConfig')
  const space = await stackSpace(serverConfig.space, CHECKOUT_CONFIG)
  if (space == null) return null
  const { putObject } = await import('../../media/images')
  return async (key, body) => {
    await putObject({ space, key, body, contentType: 'image/jpeg' })
  }
}

/**
 * The Space the stills go in: `configured`, the one this process's server
 * config names, when it has a bucket and keys; else the one the server config
 * at `checkoutConfig` names; else null. A seed on a pool stack runs from a
 * scratch directory whose config names only the database (the fault server's
 * seed route writes it), while the stack's API runs on its checkout's own
 * config, where its Space is. Nothing about that config is logged: it holds
 * the Space's secret key.
 */
export async function stackSpace(
  configured: SpaceSettings,
  checkoutConfig: string
): Promise<SpaceSettings | null> {
  const { spaceConfigured } = await import('../../media/spacesHls')
  if (spaceConfigured(configured)) return configured
  let space: SpaceSettings
  try {
    const { asServerConfig } = await import('../../serverConfigSchema')
    const text = await readFile(checkoutConfig, 'utf8')
    // The Space alone, with the schema's defaults for what it leaves out.
    space = asServerConfig({
      space: (JSON.parse(text) as { space?: unknown }).space
    }).space
  } catch {
    // No such file, or not a config: its contents stay out of the error.
    return null
  }
  return spaceConfigured(space) ? space : null
}
