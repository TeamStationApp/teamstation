import { readFileSync, statSync } from 'node:fs'

import { expect } from 'chai'

import { TeamStationClient } from '../../../src/common/api'
import { BASEBALL_GAME_RULES } from '../../../src/common/gameRules/forGame'
import type { ScoringAction } from '../../../src/common/scoring/actions'
import { newSetup } from '../../../src/common/scoring/lineup'
import {
  type EventStore,
  ScoringSession
} from '../../../src/common/scoring/session'
import { REEL_MAX_BITRATE } from '../../../src/common/sponsors/limits'
import type { GameSponsors } from '../../../src/common/sponsors/types'
import type { FixtureManifest } from '../../core/fixtures'
import { eventually } from '../../core/readback'
import { BlockedError, HarnessError } from '../../core/result'
import type { HarnessContext, StackControl } from '../../core/spec'
import { toolPath } from '../../core/tools'
import { runFfmpeg } from '../../core/video'
import { apiToken } from '../media/recordingSeek'
import { syntheticClipArgs } from '../media/sponsorRecordings'
import { stackApi, stackMedia } from '../media/stackSpace'
import { still } from './sponsorMedia'

/**
 * The sponsor scenarios' game on a pool stack (#220), made through the
 * stack's own routes rather than a publisher droplet: the `sponsors` world's
 * Yankees @ Red Sox, a recording of it taken in by the `remux` route's
 * `recording` action (the app's own ingest, which assigns the game's sponsor
 * logo as an upload's is), marked live while the AL admin scores a half-inning
 * through the API as the scoring screen does, so the reel sweep places the
 * American League's 12-second reel after it, and ready again once the reel
 * has played. The reel and logo are the route's generated media
 * (`sponsorMedia.ts`).
 */

export const REEL_MS = 12_000

export interface SponsorSetup {
  world: FixtureManifest
  league: string
  gameId: string
  /** The AL admin (who uploads and scores) and the Yankees player. */
  admin: TeamStationClient
  player: TeamStationClient
  control: StackControl
}

/** The world, its two clients and the stack's control routes. */
export async function sponsorSetup(ctx: HarnessContext): Promise<SponsorSetup> {
  const control = ctx.stack.control
  if (control == null)
    throw new BlockedError('this stack has no control routes')
  const world = await ctx.fixture('sponsors')
  const api = stackApi(ctx)
  return {
    world,
    league: world.ids.americanLeague,
    gameId: world.ids.yankeesAtRedSox,
    admin: new TeamStationClient({
      baseUrl: api,
      token: await apiToken(api, world.accounts.alAdmin)
    }),
    player: new TeamStationClient({
      baseUrl: api,
      token: await apiToken(api, world.accounts.yankeesPlayer)
    }),
    control
  }
}

/** A client for any account of the world, on the stack's API. */
export async function clientFor(
  ctx: HarnessContext,
  account: { email: string; password: string }
): Promise<TeamStationClient> {
  const api = stackApi(ctx)
  return new TeamStationClient({
    baseUrl: api,
    token: await apiToken(api, account)
  })
}

/** Makes `userId` a node administrator, or not, for the scenario only. */
export async function setNodeAdmin(
  setup: SponsorSetup,
  userId: string,
  isAdmin: boolean
): Promise<void> {
  await setup.control.sql('update users set is_admin = $1 where id = $2', [
    isAdmin,
    userId
  ])
}

/**
 * The AL admin accepts a 12-second 640 × 360 reel of 100 broadcasts: the
 * synthetic pattern with its own tone, encoded here with the reel's capped
 * rate (`syntheticClipArgs`) through the run's FFmpeg (`runFfmpeg`).
 * The stack's generated clips cap only at 6 Mbit/s, which a reel's 1.7 does
 * not allow.
 */
export async function acceptReel(
  ctx: HarnessContext,
  setup: SponsorSetup
): Promise<string> {
  const file = ctx.artifact('reel.mp4')
  await runFfmpeg(syntheticClipArgs(REEL_MS / 1000, file, 880))
  // The server refuses a reel over REEL_MAX_BITRATE; an encode that came out
  // over it is the harness's, said here rather than as the app's refusal.
  const bitRate = (statSync(file).size * 8 * 1000) / REEL_MS
  if (bitRate > REEL_MAX_BITRATE) {
    throw new HarnessError(
      `the generated reel is ${Math.round(bitRate / 1000)} kbit/s, over the ${REEL_MAX_BITRATE / 1000} kbit/s a reel may be: check the ffmpeg the run uses (${toolPath('ffmpeg')})`
    )
  }
  const media = await setup.admin.uploadSponsorMedia(
    setup.league,
    'reel',
    'video/mp4',
    new Uint8Array(readFileSync(file))
  )
  const state = await setup.admin.addSponsorReel(setup.league, {
    mediaId: media.mediaId,
    name: 'Harbor Bank 12s',
    allocation: 100
  })
  const reel = state.reels.find(one => one.name === 'Harbor Bank 12s')
  expect(reel, 'the accepted reel').not.equals(undefined)
  return reel!.id
}

/** The AL admin accepts a 480 × 120 logo of 50 games. */
export async function acceptLogo(
  ctx: HarnessContext,
  setup: SponsorSetup
): Promise<string> {
  const bytes = await still(ctx, {
    width: 480,
    height: 120,
    source: 'color=c=yellow',
    name: 'logo.png'
  })
  const media = await setup.admin.uploadSponsorMedia(
    setup.league,
    'logo',
    'image/png',
    bytes
  )
  const state = await setup.admin.addSponsorLogo(setup.league, {
    mediaId: media.mediaId,
    name: 'Harbor Bank',
    allocation: 50
  })
  const logo = state.logos.find(one => one.name === 'Harbor Bank')
  expect(logo, 'the accepted logo').not.equals(undefined)
  return logo!.id
}

/** A team's first nine players with their scoring ids, as a lineup takes them. */
async function rosterOf(
  setup: SponsorSetup,
  teamId: string,
  label: string
): Promise<
  Array<{ userId: string; gumboId: number; shortName: string; jersey: string }>
> {
  const { rows } = await setup.control.sql(
    `select m.user_id, g.gumbo_id from memberships m
       join gumbo_ids g on g.user_id = m.user_id
      where m.team_id = $1 and m.is_player
      order by m.user_id limit 9`,
    [teamId]
  )
  expect(rows, `nine ${label} players`).length(9)
  return rows.map((row, i) => ({
    userId: String(row.user_id),
    gumboId: Number(row.gumbo_id),
    shortName: `${label} ${i + 1}`,
    jersey: String(i + 1)
  }))
}

/** Three strikeouts by the AL admin's scoring session: the top half ends. */
async function endHalf(setup: SponsorSetup): Promise<void> {
  const { admin, gameId, world } = setup
  const game = await admin.game(gameId)
  const teams = {
    away: { id: world.ids.yankees, name: game.awayTeamName ?? 'Yankees' },
    home: { id: world.ids.redSox, name: game.homeTeamName ?? 'Red Sox' }
  }
  const lineup = newSetup(teams, {
    away: await rosterOf(setup, world.ids.yankees, 'Yankees'),
    home: await rosterOf(setup, world.ids.redSox, 'Red Sox')
  })
  const store: EventStore = {
    load: async id => await admin.gameEvents(id),
    save: async (id, change, handoff) =>
      await admin.saveGameEvents(id, change, handoff)
  }
  const session = await ScoringSession.open(
    store,
    gameId,
    { gamePk: gameId, teams, setup: lineup, rules: BASEBALL_GAME_RULES },
    { setTimer: () => null, clearTimer: () => undefined }
  )
  const strike: ScoringAction = { type: 'pitch', call: 'C' }
  const close: ScoringAction = { type: 'gameFlow', kind: 'closePlay' }
  const atBat: ScoringAction[] = [strike, strike, strike, close]
  for (let batter = 0; batter < 3; batter++)
    for (const action of atBat) {
      const applied = session.apply(action)
      // A close the session made itself already is no problem.
      if (applied.problems.length > 0 && action !== close)
        throw new Error(applied.problems[0].message)
      await session.flush()
      if (session.problem != null) throw new Error(String(session.problem))
    }
}

/** The game's reels as its player reads them, once there are `count`. */
async function reelsRead(
  setup: SponsorSetup,
  count: number,
  withinMs: number
): Promise<GameSponsors> {
  let answer: GameSponsors | undefined
  await eventually(async () => {
    answer = await setup.player.gameSponsors(setup.gameId)
    expect(answer.reels.length, `${count} reels placed`).at.least(count)
  }, withinMs)
  return answer!
}

/** How long before now the recorded reel game's recording begins. */
export const REEL_LEAD_MS = 60_000

/**
 * When the recorded reel game's recording begins: a minute before `nowMs`,
 * but never before the league's logo was accepted (`acceptedAtMs`), since
 * the ingest assigns only a logo accepted by the time the recording began
 * (`src/server/sponsors/logos.ts`, `accepted_at <= began`). A second after
 * the acceptance when that is later: the ingest dates the recording from
 * its first frame, the clip's pre-roll before the start it is given
 * (`src/server/media/ingestFile.ts`), and that is a fraction of a second.
 */
export function reelStart(nowMs: number, acceptedAtMs?: number): number {
  const lead = nowMs - REEL_LEAD_MS
  return acceptedAtMs == null ? lead : Math.max(lead, acceptedAtMs + 1000)
}

/**
 * The recorded reel game's five-minute recording, taken in by the stack's
 * `recording` action from `reelStart`: the latest accepted logo of the
 * setup's league, if any, read first. Answers the video and its start.
 */
export async function reelRecording(
  setup: {
    control: Pick<StackControl, 'sql' | 'remux'>
    gameId: string
    league: string
  },
  nowMs: number
): Promise<{ videoId: string; startAt: number }> {
  const { rows } = await setup.control.sql(
    'select max(accepted_at) as accepted_at from sponsor_logos where league_id = $1',
    [setup.league]
  )
  const accepted = rows[0]?.accepted_at
  const startAt = reelStart(
    nowMs,
    accepted == null ? undefined : new Date(accepted as string | Date).getTime()
  )
  // A logo accepted a moment ago: no recording begins in the future.
  const ahead = startAt - Date.now()
  if (ahead > 0) await new Promise(resolve => setTimeout(resolve, ahead))
  const { videoId } = await stackMedia(setup.control).recording({
    gameId: setup.gameId,
    title: 'Sponsor camera',
    startAt: new Date(startAt).toISOString(),
    seconds: 300
  })
  return { videoId, startAt }
}

/**
 * The recorded reel game: a five-minute recording begun a minute ago (or
 * just after its logo was accepted, `reelStart`), live
 * while the top half ends, so the sweep places the reel ten seconds later,
 * then ready once the reel has played out. Answers the recording's id, the
 * reel's placement and where it starts in the recording, in seconds.
 */
export async function recordedReelGame(
  ctx: HarnessContext,
  setup: SponsorSetup
): Promise<{
  video: string
  placement: { id: string; reelId: string; startMs: number }
  startSec: number
}> {
  // An hour off, so no pre-game reel is due while it is live.
  await setup.control.sql('update games set start_at = $1 where id = $2', [
    new Date(Date.now() + 3_600_000).toISOString(),
    setup.gameId
  ])
  const { videoId, startAt } = await reelRecording(setup, Date.now())
  let placement: { id: string; reelId: string; startMs: number }
  await setup.control.sql("update videos set status = 'live' where id = $1", [
    videoId
  ])
  try {
    await endHalf(setup)
    placement = (await reelsRead(setup, 1, 60_000)).reels[0]
    const left = placement.startMs + REEL_MS + 5000 - Date.now()
    if (left > 0) await new Promise(resolve => setTimeout(resolve, left))
  } finally {
    await setup.control.sql(
      "update videos set status = 'ready' where id = $1",
      [videoId]
    )
  }
  return {
    video: videoId,
    placement: placement!,
    startSec: (placement!.startMs - startAt) / 1000
  }
}
