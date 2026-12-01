import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

import { makeId } from '../../../common/ids'
import { remuxToHls } from '../../media/ffmpeg'
import type { SpaceSettings } from '../../media/spacesHls'
import {
  uploadVideoDirectory,
  verifyVideoDirectory
} from '../../media/spacesVideo'
import { ensureGumboId, insertUser } from '../../users/insertUser'
import {
  createAccount,
  type FixtureManifest,
  type WorldContext
} from './accounts'

const run = promisify(execFile)

/**
 * The names the offline scenarios read on the phone. They carry no nonce:
 * each scenario's scorer sees only its own world's teams, and a fixed name
 * keeps the screens' goldens the same from run to run.
 */
export const OFFLINE_NAMES = {
  league: 'Offline Demo League',
  season: 'Offline Fall Demo',
  opened: 'Offline Falcons',
  unopened: 'Offline Herons',
  opponent: 'Offline Owls',
  candidates: 'Offline Bears',
  venue: 'Offline Demo Park'
}

/** The Add Existing candidate: plays for the fourth team only. */
export const OFFLINE_CANDIDATE = { first: 'Satchel', last: 'Paige' }

/** Invented rosters, with MLB players' names. */
const ROSTERS = {
  opened: [
    'Buster Posey',
    'Will Clark',
    'Matt Williams',
    'Robby Thompson',
    'Kevin Mitchell',
    'Barry Bonds',
    'Jeff Kent',
    'Rich Aurilia',
    'Hunter Pence'
  ],
  opponent: [
    'Ozzie Smith',
    'Lou Brock',
    'Bob Gibson',
    'Stan Musial',
    'Red Schoendienst',
    'Curt Flood',
    'Ted Simmons',
    'Keith Hernandez',
    'Willie McGee'
  ],
  candidates: ['Josh Gibson', 'Buck Leonard']
}

const SCORER = { first: 'Bruce', last: 'Bochy' }

/** How long the past game's video runs, in seconds. */
export const OFFLINE_VIDEO_SECONDS = 30

/** What the world asks of whoever puts the past game's video in the Space. */
export interface OfflineVideo {
  videoId: string
  seconds: number
}

/** Puts a video's files in the Space; the world writes its row after. */
export type PutVideo = (video: OfflineVideo) => Promise<void>

/** The objects a single-file video is, as the remux writes them. */
export const SINGLE_FILE_OBJECTS = ['master.m3u8', 'video.m3u8', 'video.mp4']

/** A test programme in HEVC with sound, as a take is encoded. */
export function hevcProgrammeArgs(seconds: number, file: string): string[] {
  return [
    ...['-hide_banner', '-loglevel', 'error', '-y'],
    ...['-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30'],
    ...['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000'],
    ...['-t', String(seconds), '-c:v', 'libx265', '-preset', 'ultrafast'],
    ...['-x265-params', 'log-level=none:keyint=60', '-tag:v', 'hvc1'],
    ...['-pix_fmt', 'yuv420p', '-c:a', 'aac', file]
  ]
}

/**
 * The server's own way to put a video in the Space: an HEVC programme
 * encoded with its FFmpeg, remuxed to one `video.mp4`, uploaded under
 * `videos/<id>/` and checked there, as `importVideoFile` does.
 */
export function putVideoInSpace(media: {
  ffmpegPath: string
  space: SpaceSettings
}): PutVideo {
  return async ({ videoId, seconds }) => {
    const dir = await mkdtemp(join(tmpdir(), 'offlineCache-'))
    try {
      const source = join(dir, 'programme.mp4')
      await run(media.ffmpegPath, hevcProgrammeArgs(seconds, source))
      const out = join(dir, 'single')
      await mkdir(out)
      await remuxToHls(media.ffmpegPath, {
        input: source,
        outDir: out,
        layout: 'single-file'
      })
      const files = SINGLE_FILE_OBJECTS
      const where = { space: media.space, videoId, spaceSecret: null }
      await uploadVideoDirectory({ ...where, dir: out, files })
      const verified = await verifyVideoDirectory({ ...where, dir: out, files })
      if (!verified.ok) throw new Error(`the video is not in the Space`)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }
}

/** The configured server's FFmpeg and Space, read only when a world is run. */
async function configuredVideo(): Promise<PutVideo> {
  const { serverConfig } = await import('../../serverConfig')
  return putVideoInSpace({
    ffmpegPath: serverConfig.ffmpegPath,
    space: serverConfig.space
  })
}

/**
 * What the offline cache scenarios open on a phone, then open again with
 * its traffic dropped or stalled:
 *
 * - the scorer, a member of the opened team and of a team the scenarios
 *   never open, and admin, coach and scorekeeper of the opened team, so
 *   Score Game and Set Team Rosters open;
 * - a league and its season, both on the scorer's Home, with four teams:
 *   the opened team, the unopened team, the opponent, and a fourth team
 *   whose player is the Add Existing candidate;
 * - nine players a side for the opened team and the opponent;
 * - a final game three days ago and an upcoming game in three days, the
 *   opened team at home;
 * - a 30 s HEVC video on the past game, put in the Space by the server's
 *   own media code before its row is written.
 */
export async function runOfflineCache(
  context: WorldContext,
  putVideo?: PutVideo
): Promise<FixtureManifest> {
  const { db, nonce } = context
  const world = 'offline-cache'
  const scorer = await createAccount(context, world, 'scorer', SCORER)
  const ids: Record<string, string> = {
    league: makeId('league'),
    season: makeId('season'),
    openedTeam: makeId('team'),
    unopenedTeam: makeId('team'),
    opponentTeam: makeId('team'),
    candidatesTeam: makeId('team'),
    pastGame: makeId('game'),
    upcomingGame: makeId('game'),
    video: makeId('video')
  }
  const now = Date.now()
  const day = (offset: number): Date => {
    const at = new Date(now + offset * 86_400_000)
    // 6pm Pacific the evening before, as a weeknight game is.
    at.setUTCHours(1, 0, 0, 0)
    return at
  }
  const date = (offset: number): string =>
    new Date(now + offset * 86_400_000).toISOString().slice(0, 10)
  const pastStart = day(-3)

  await db.transaction().execute(async trx => {
    await trx
      .insertInto('leagues')
      .values({ id: ids.league, name: OFFLINE_NAMES.league })
      .execute()
    await trx
      .insertInto('seasons')
      .values({
        id: ids.season,
        league_id: ids.league,
        name: OFFLINE_NAMES.season,
        year: Number(date(0).slice(0, 4)),
        starts_on: date(-30),
        ends_on: date(90),
        timezone: 'America/Los_Angeles'
      })
      .execute()
    const teams: Array<[string, string]> = [
      [ids.openedTeam, OFFLINE_NAMES.opened],
      [ids.unopenedTeam, OFFLINE_NAMES.unopened],
      [ids.opponentTeam, OFFLINE_NAMES.opponent],
      [ids.candidatesTeam, OFFLINE_NAMES.candidates]
    ]
    await trx
      .insertInto('teams')
      .values(teams.map(([id, name]) => ({ id, name, league_id: ids.league })))
      .execute()
    await trx
      .insertInto('season_teams')
      .values(teams.map(([id]) => ({ season_id: ids.season, team_id: id })))
      .execute()

    const user = scorer.userId
    for (const teamId of [ids.openedTeam, ids.unopenedTeam]) {
      await trx
        .insertInto('memberships')
        .values({
          id: makeId('membership'),
          user_id: user,
          team_id: teamId,
          role: 'member'
        })
        .execute()
    }
    for (const role of ['admin', 'coach', 'scorekeeper'] as const) {
      await trx
        .insertInto('scope_roles')
        .values({
          id: makeId('scopeRole'),
          user_id: user,
          scope_type: 'team',
          scope_id: ids.openedTeam,
          role
        })
        .execute()
    }
    await trx
      .insertInto('league_members')
      .values({
        id: makeId('leagueMember'),
        user_id: user,
        league_id: ids.league
      })
      .execute()
    await trx
      .insertInto('season_members')
      .values({
        id: makeId('seasonMember'),
        user_id: user,
        season_id: ids.season
      })
      .execute()

    const player = async (
      teamId: string,
      name: string,
      jersey: number
    ): Promise<string> => {
      const [first, ...rest] = name.split(' ')
      const userId = await insertUser(trx, {
        display_name: name,
        first_name: first,
        last_name: rest.join(' '),
        bats: 'right',
        throws: 'right'
      })
      await trx
        .insertInto('memberships')
        .values({
          id: makeId('membership'),
          user_id: userId,
          team_id: teamId,
          role: 'member',
          is_player: true,
          jersey: String(jersey)
        })
        .execute()
      await ensureGumboId(trx, userId)
      return userId
    }
    for (const [i, name] of ROSTERS.opened.entries())
      await player(ids.openedTeam, name, i + 1)
    for (const [i, name] of ROSTERS.opponent.entries())
      await player(ids.opponentTeam, name, i + 11)
    for (const [i, name] of ROSTERS.candidates.entries())
      await player(ids.candidatesTeam, name, i + 21)
    ids.candidate = await player(
      ids.candidatesTeam,
      `${OFFLINE_CANDIDATE.first} ${OFFLINE_CANDIDATE.last}`,
      27
    )

    const game = (
      id: string,
      start: Date,
      extra: { status: string; home_score?: number; away_score?: number }
    ): Record<string, unknown> => ({
      id,
      home_team_id: ids.openedTeam,
      away_team_id: ids.opponentTeam,
      season_id: ids.season,
      start_at: start,
      end_at: new Date(start.getTime() + 2 * 3_600_000),
      venue: OFFLINE_NAMES.venue,
      timezone: 'America/Los_Angeles',
      ...extra
    })
    await trx
      .insertInto('games')
      .values([
        game(ids.pastGame, pastStart, {
          status: 'final',
          home_score: 5,
          away_score: 3
        }),
        game(ids.upcomingGame, day(3), { status: 'scheduled' })
      ] as never)
      .execute()
  })

  // The bytes first, the row last, so a row never names bytes not there.
  await (putVideo ?? (await configuredVideo()))({
    videoId: ids.video,
    seconds: OFFLINE_VIDEO_SECONDS
  })
  await db
    .insertInto('videos')
    .values({
      id: ids.video,
      game_id: ids.pastGame,
      kind: 'program',
      title: `${OFFLINE_NAMES.opened} vs ${OFFLINE_NAMES.opponent}`,
      storage: 'spaces',
      status: 'ready',
      start_at: pastStart,
      start_at_source: 'manual',
      duration_sec: OFFLINE_VIDEO_SECONDS,
      codecs: 'hvc1',
      width: 1280,
      height: 720,
      spaces_verified_at: new Date()
    })
    .execute()

  return { world, nonce, accounts: { scorer }, ids }
}
