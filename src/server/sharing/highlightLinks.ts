import { randomBytes } from 'node:crypto'

import type { Kysely } from 'kysely'

import { forbidden, notFound } from '../../common/errors'
import { highlightLinkUrl } from '../../common/shareLinks'
import { base58Of } from '../../common/userId'
import type { Actor } from '../auth/sessions'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import {
  type GameVideo,
  type Highlight,
  highlightsOfVideo
} from '../highlights'
import type { MediaContext } from '../media/mediaContext'
import {
  type PlaybackAnswer,
  playbackAnswer,
  type PlaybackVideo
} from '../media/playbackAnswer'
import type { PlaylistCache } from '../media/spacesHls'
import { stillUrl } from '../media/stills'
import { highlightSettings } from '../settings'
import { grantGame } from './gameAccess'
import { mayShareGame } from './mayShare'

/**
 * Links that play one highlight for whoever has them, signed in or not, until
 * they expire. A link names the play by its index in the game, and where it
 * plays is worked out each time it is opened, as the game's own list is, so a
 * nudged play or a re-synced video moves both together.
 */

const DAY_MS = 24 * 60 * 60 * 1000

/** One answer for every link that plays nothing, whatever the reason. */
const EXPIRED = 'This highlight link has expired or is not valid.'

/** A link as the person who made it is answered. */
export interface MadeHighlightLink {
  key: string
  url: string
  expiresAt: string
}

/**
 * What a link plays, as anybody reads it. It names no person, team, score or
 * game: the addresses name the video, and nothing else does.
 */
export interface SharedHighlight {
  startOffsetSec: number
  endOffsetSec: number
  stillUrl: string
  playback: PlaybackAnswer
  expiresAt: string
}

/** A link that is good, with its video and the highlight it plays. */
interface OpenLink {
  video: LinkedVideo
  highlight: Highlight
  expiresAt: Date
}

interface LinkedVideo extends GameVideo, PlaybackVideo {
  ingestStatus: string
}

/** A `LinkedVideo`, read from `videos` joined to its game. */
const VIDEO_COLUMNS = [
  'videos.id as id',
  'games.id as gameId',
  'videos.storage as storage',
  'videos.kind as kind',
  'videos.space_secret as spaceSecret',
  'videos.codecs as codecs',
  'videos.start_at as startAt',
  'videos.sync_offset_sec as syncOffsetSec',
  'videos.duration_sec as durationSec',
  'games.ingest_status as ingestStatus'
] as const

/**
 * The play at `atBatIndex` as this video's highlight list shows it, or
 * undefined where the list does not: a hidden play, one it drops, and any
 * play of a game whose plays did not add up.
 */
async function shownHighlight(
  db: Kysely<Database>,
  video: LinkedVideo,
  atBatIndex: number
): Promise<Highlight | undefined> {
  if (video.ingestStatus === 'scoreMismatch') return undefined
  return (await highlightsOfVideo(db, video, { atBatIndex })).highlights[0]
}

/** The link's video and play, or the one 404 for a link that plays nothing. */
async function openLink(db: Kysely<Database>, key: string): Promise<OpenLink> {
  const video = await db
    .selectFrom('highlight_links')
    .innerJoin('videos', 'videos.id', 'highlight_links.video_id')
    .innerJoin('games', join =>
      join
        .onRef('games.id', '=', 'videos.game_id')
        .onRef('games.id', '=', 'highlight_links.game_id')
    )
    .select([
      ...VIDEO_COLUMNS,
      'highlight_links.at_bat_index as atBatIndex',
      'highlight_links.expires_at as expiresAt'
    ])
    .where('highlight_links.key', '=', key)
    .where('highlight_links.expires_at', '>', new Date())
    .where('videos.hidden', '=', false)
    .executeTakeFirst()
  if (video == null) throw notFound(EXPIRED)
  const highlight = await shownHighlight(db, video, video.atBatIndex)
  if (highlight == null) throw notFound(EXPIRED)
  return { video, highlight, expiresAt: video.expiresAt }
}

/**
 * Makes a link to one highlight of one of the game's videos, good for the
 * node's days from now. Every call makes a new one, so each has its full days,
 * and the days are read afresh: a setting saved through another worker holds
 * for the next link.
 */
export async function makeHighlightLink(
  db: Kysely<Database>,
  publicUrl: string,
  actor: Actor,
  gameId: string,
  play: { videoId: string; atBatIndex: number }
): Promise<MadeHighlightLink> {
  const game = await db
    .selectFrom('games')
    .select(['home_team_id as homeTeamId', 'away_team_id as awayTeamId'])
    .where('id', '=', gameId)
    .executeTakeFirst()
  if (game == null) throw notFound()
  if (!(await mayShareGame(db, actor, game)))
    throw forbidden(
      'Only the players, guardians and staff of these teams may share this game'
    )
  const video = await db
    .selectFrom('videos')
    .innerJoin('games', 'games.id', 'videos.game_id')
    .select(VIDEO_COLUMNS)
    .where('videos.id', '=', play.videoId)
    .where('videos.hidden', '=', false)
    .where('games.id', '=', gameId)
    .executeTakeFirst()
  if (
    video == null ||
    (await shownHighlight(db, video, play.atBatIndex)) == null
  )
    throw notFound()

  const { shareDays } = await highlightSettings(db, true)
  const key = base58Of(BigInt('0x' + randomBytes(16).toString('hex')))
  const expiresAt = new Date(Date.now() + shareDays * DAY_MS)
  await db
    .insertInto('highlight_links')
    .values({
      key,
      game_id: gameId,
      video_id: video.id,
      at_bat_index: play.atBatIndex,
      created_by: actor.userId,
      expires_at: expiresAt
    })
    .execute()
  return {
    key,
    url: highlightLinkUrl(publicUrl, key),
    expiresAt: expiresAt.toISOString()
  }
}

/**
 * What the link plays, and the video and moment to cut its still from once
 * the answer has gone.
 */
export async function readHighlightLink(
  db: Kysely<Database>,
  media: MediaContext,
  playlists: PlaylistCache,
  key: string
): Promise<{
  answer: SharedHighlight
  video: PlaybackVideo
  highlight: Highlight
}> {
  const { video, highlight, expiresAt } = await openLink(db, key)
  const now = Date.now()
  return {
    answer: {
      startOffsetSec: highlight.startOffsetSec,
      endOffsetSec: highlight.endOffsetSec,
      stillUrl: stillUrl(media, video.id, highlight.playOffsetSec, now),
      playback: await playbackAnswer({ ...media, playlists }, video, now),
      expiresAt: expiresAt.toISOString()
    },
    video,
    highlight
  }
}

/**
 * Lets whoever is signed in into the link's game, as its members see it and
 * for good, and answers where in it the highlight starts. Opening a link again
 * grants nothing new.
 */
export async function viewHighlightLink(
  db: Kysely<Database>,
  actor: Actor,
  key: string
): Promise<{ gameId: string; videoId: string; startOffsetSec: number }> {
  const { video, highlight } = await openLink(db, key)
  await atomic(
    db,
    async trx => await grantGame(trx, video.gameId, actor.userId)
  )
  return {
    gameId: video.gameId,
    videoId: video.id,
    startOffsetSec: highlight.startOffsetSec
  }
}
