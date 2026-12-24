import { readFileSync, writeFileSync } from 'fs'
import { mkdir, readdir, readFile, rm, stat } from 'fs/promises'
import { type Kysely, type RawBuilder, sql } from 'kysely'
import { join } from 'path'

import { canFilm, roleScopesForUsers } from '../access'
import { hashToken } from '../auth/tokens'
import type { ChangeFeed, FeedSubscription } from '../changeFeed/feed'
import { anyOf } from '../db/anyOf'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import { freeBytes, isNoRoom, NO_ROOM, roomToRecord } from '../media/diskSpace'
import { ffprobeFor, probeDuration } from '../media/ffmpeg'
import { ValkeyPlaylistSink } from '../media/livePlaylists'
import { posterSecond } from '../media/posters'
import { presignGetUrl } from '../media/presign'
import type { SpaceSettings } from '../media/spacesHls'
import { spaceConfigured, spaceKey } from '../media/spacesHls'
import {
  deleteSpaceKeys,
  deleteSpacePrefix,
  deleteVideoFromSpace,
  listSpaceObjects,
  uploadVideoDirectory,
  verifyVideoDirectory
} from '../media/spacesVideo'
import { ensureStill, type FrameSource } from '../media/stills'
import {
  checkTrackStarts,
  isSoundStepProblem,
  soundStepProblem
} from '../media/trackStarts'
import {
  newSpaceSecret,
  oldVideoPrefix,
  videoPrefix
} from '../media/videoPrefix'
import { parseMediaPlaylist } from '../media/wallClockScan'
import { storeWallPoints } from '../media/wallTimeline'
import type { ScoreboardClient } from '../scoreboard/scoreboardStore'
import type { LiveSettings } from '../serverConfig'
import { LIVE_LOCAL_TAIL_SEC, LIVE_RESYNC_MS } from '../serverConfigSchema'
import { noteGameFigures, noteScopeChange } from '../socket/syncRevision'
import { assignGameLogos } from '../sponsors/logos'
import {
  moveWallPoints,
  RECORDING_DIR,
  type RecordingShape,
  recordingShape,
  recordingSpanSec,
  replaceAnchorsFromRecording,
  SINGLE_FILE_RECORDING,
  toRecording
} from './finishVideo'
import { OriginPublisher } from './originPublisher'
import {
  quietStreamCanEnd,
  quietStreamEndsAt,
  streamReceivedAt
} from './quietStream'
import { openSecret } from './secrets'
import { listedSegments, segmentNumber } from './segmentClock'
import { spacePartReader } from './spacePieceReader'
import {
  absorbLastWriter,
  clearLive,
  clearLiveSettled,
  configureIngest,
  type FinalPieces,
  finalSegments,
  ingestBound,
  LIVE_PLAYLIST_NAME,
  type LiveEvent,
  type LiveSpec,
  type LiveStatus,
  setLive,
  startIngest,
  statusFor,
  stopIngest
} from './splitter'
import { placeByFrameWall } from './streamKeys'
import {
  resumeScan,
  type ScanCursor,
  scanNewSegments,
  SEGMENTS_PER_SCAN
} from './wallAnchors'

/**
 * What keeps the ingest and the database in step.
 *
 * The ingest holds no opinions and asks no questions: it is told which keys may
 * publish and where their video goes, and it says what happened. Everything
 * else — who owns the key, whether the window is open, what the video row
 * should say — lives here, and reaches the ingest through one short
 * synchronisation, `sync()`.
 *
 * That is also how the API talks to a stream. Nothing calls the ingest
 * directly: an endpoint writes the row, the row's trigger sends a
 * `live_changes` notice when the write commits, and the sync it wakes acts on
 * it. It means rotating a key or revoking one behaves the same whether the
 * API is one process or eight, and there is no channel between them to go
 * wrong. A sync also runs at the earliest moment a row said something will
 * change on its own (a window closing, the reconnect grace running out, a
 * quiet stream's end), after a gap in the change feed, when notices may have
 * gone unheard, and every `live.resyncMs` whatever happened, for what no
 * notice covers: an account disabled, a role taken away.
 *
 * Between syncs, a local timer that reads no stream's row keeps the uploads
 * going, scans each stream's new segments for their wall clock and writes the
 * status reports the ingest gathered, all of them in one statement.
 */

/** The local timer's period. */
const LOCAL_TICK_MS = 1000
/** How long a sync waits after a notice, so a burst of them is one sync. */
const NOTICE_COALESCE_MS = 100
/**
 * How long the listing of an old video's prefix may take before the video
 * stays on that path, as if it could not be listed.
 */
const ORIGIN_LIST_TIMEOUT_MS = 5000
/** How far past a row's deadline its sync runs, so the deadline has passed. */
const DEADLINE_SLACK_MS = 5
/** Why a stream whose recording an upload replaced was closed. */
export const REPLACED_BY_UPLOAD =
  'the recording uploaded from the phone replaced it'
/**
 * How long a publisher may be away before its viewers are told the stream
 * has finished.
 *
 * The writer never closes the playlist itself, because every player — hls.js,
 * Safari and AVPlayer, ExoPlayer — reads `EXT-X-ENDLIST` as the end of the
 * broadcast and stops asking for more, for good: a phone that lost its signal
 * for twenty seconds froze everybody watching it, even after it was back.
 * So while the publisher may yet come back the playlist stays open, and the
 * players wait at the end of it.
 *
 * Past this — eight minutes — the playlist is closed so the people watching
 * are not left waiting on a stream that has stopped. It is not the end of the
 * stream: the key still works, a publisher coming back reopens the playlist
 * and carries on in it, and the web player, which knows the video is still
 * live, picks it up again. The stream itself finishes when somebody ends it,
 * or after ten quiet minutes once the scheduled game end is ten minutes past.
 */
export const RECONNECT_GRACE_MS = 8 * 60 * 1000
/**
 * How long a video's files stay on this machine after the Space has them.
 *
 * As long as a playback token lasts, because a token already in somebody's
 * player points here. Deleting sooner would stop a game somebody is watching.
 */
const LOCAL_GRACE_MS = 6 * 3_600_000
/** How often the local copies of videos that are safely away are swept. */
const SWEEP_INTERVAL_MS = 5 * 60_000
/** How long a recording waits before the Space is tried again. */
const RETRY_AFTER_MS = 15 * 60_000

/** What a live copy's row says when its remux failed. */
const COULD_NOT_PACK = 'This recording could not be packed up'

/** How often a live stream's status snapshot is written down. */
const STATUS_WRITE_MS = 2000

export interface LiveControllerOptions {
  db: Kysely<Database>
  live: LiveSettings
  ffmpegPath: string
  /** the media root. Live HLS is written under `work/videos/<videoId>`. */
  mediaRoot: string
  /** Where stills are kept, which is where the app looks for a poster. */
  workDir: string
  sessionSecret: string
  /** Where a finished recording goes. Absent in development, and then it stays. */
  space?: SpaceSettings
  log?: (message: string) => void
  /**
   * How much room is left where recordings are written.
   *
   * Swapped out in tests, like `doFetch` on the API client. It was read
   * straight from the disk with no seam, so `sync` asked the **host** how full
   * it was — and a machine that filled up while an unrelated build was running
   * made four assertions here fail with nothing in the message to say the code
   * was fine. A test that takes the developer's free space as an input will do
   * that again.
   */
  freeBytes?: (path: string) => Promise<number>
  /**
   * Where `live_changes` notices come from. Without one (a test, a script)
   * a sync runs only at a row's deadline and on the safety resync.
   */
  feed?: ChangeFeed
  /** The Valkey connection the ingest's playlist sink writes through. */
  playlistClient?: ScoreboardClient
  /**
   * The key prefix the playlist sink writes under,
   * `scoreboardPrefix(redis.prefix, databaseUrl)`. With no client and prefix,
   * playlists go to the Space alone.
   */
  playlistPrefix?: string
  /** The local timer's period: a test runs it faster. */
  tickMs?: number
  /** How long the listing that decides an old video's secret may take. */
  listTimeoutMs?: number
  /**
   * Gives the game its sponsor logos once a recording of it has begun:
   * `assignGameLogos`, unless a test swaps it.
   */
  assignLogos?: (
    db: Kysely<Database>,
    gameId: string,
    startedAt: Date
  ) => Promise<unknown>
}

interface Tracked {
  key: string
  videoId: string | null
  /** When a publisher's lookup added it, which a running tick cannot know of. */
  lookedUpAt?: number
}

/** The local timer, which reads no stream's row. */
let timer: NodeJS.Timeout | undefined
let sweepTimer: NodeJS.Timeout | undefined
let options: LiveControllerOptions | undefined
/** The sync still running, so a slow one is never overlapped by the next. */
let syncing: Promise<void> | undefined
/** The local tick still running, which the next one skips for. */
let ticking: Promise<void> | undefined
/** When a local tick last wrote the status reports, which sets the next. */
let statusWrittenAt = 0
/** What runs a sync when nothing asked for one: present while started. */
let scheduler: { log: (message: string) => void; resyncMs: number } | undefined
/** The one timer waiting to run the next sync, and when it fires. */
let syncTimer: NodeJS.Timeout | undefined
let syncAt = Infinity
/** Somebody asked for a sync while one was running: one more follows it. */
let syncAgain = false
/** The earliest moment the last sync's rows said something will change. */
let nextDeadline = Infinity
/** The videos the last sync's rows named, whose own notices wake a sync. */
let syncedVideos = new Set<string>()
let feedSubscription: FeedSubscription | undefined
/** The local-copy sweep still running, for a stop to wait on. */
let sweeping: Promise<void> | undefined
/** Live stream id → what the ingest was last told, so it can be untold. */
const tracked = new Map<string, Tracked>()
/**
 * Live stream id → its newest status report since the last write, and when
 * a report last said it was publishing.
 */
const pendingStatus = new Map<
  string,
  { status: LiveStatus; at: Date; publishedAt: Date | null }
>()
/**
 * Video id → its playlist's size and modification time when its wall clock
 * was last scanned to its end, so an unchanged playlist is not read again.
 */
const scannedPlaylists = new Map<string, { size: number; mtimeMs: number }>()
/** How many wall-clock scans have run, for a test to see one did not. */
let wallScans = 0
/** Received bytes newer than a sync's database snapshot or status flush. */
const receivedActivity = new Map<string, number>()
/** In-flight key lookups must not restore a key removed while they awaited. */
let finalizationRevision = 0
const finalizingStreams = new Map<string, number>()
/**
 * Live stream id → the absence its playlist was closed for, as the
 * `last_published_at` it was measured from, so one absence closes it once.
 */
const closedAfterGrace = new Map<string, number>()
/** One chain per stream, so two events for one stream cannot interleave. */
const work = new Map<string, Promise<void>>()
/** Video id → how far its live wall-clock scan has got. */
const anchorCursors = new Map<string, ScanCursor>()
/** What the controller last read of an origin's video row. */
interface OriginVideo {
  /**
   * Where its objects go, fixed when the origin starts: one recording never
   * spans two prefixes, so a secret the row gains later is not taken up.
   */
  spaceSecret: string | null
}
interface PublishingOrigin extends OriginVideo {
  publisher: OriginPublisher
  current: LiveControllerOptions
  queued: boolean
  /** Its video has gone, and its objects are being removed. */
  removing: boolean
  refreshFinal: () => void
}
const origins = new Map<string, PublishingOrigin>()
let originGeneration = 0
/** One sink per Valkey client, so each list's expected length is known once. */
const sinks = new WeakMap<ScoreboardClient, ValkeyPlaylistSink>()

/** Where published bodies go besides the Space: Valkey, when configured. */
function playlistSinkOf(
  current: LiveControllerOptions
): ValkeyPlaylistSink | undefined {
  const { playlistClient: client, playlistPrefix: prefix } = current
  if (client == null || prefix == null) return undefined
  let sink = sinks.get(client)
  if (sink == null) {
    sink = new ValkeyPlaylistSink(client, prefix, current.log ?? console.log)
    sinks.set(client, sink)
  }
  return sink
}

function startOrigin(
  current: LiveControllerOptions,
  videoId: string,
  liveStreamId: string,
  video: OriginVideo
): PublishingOrigin | undefined {
  const { space, db } = current
  if (space == null || !spaceConfigured(space)) return undefined
  const held = origins.get(videoId)
  if (held != null) return held
  let final: FinalPieces | undefined
  const publisher = new OriginPublisher({
    space,
    videoId,
    spaceSecret: video.spaceSecret,
    dir: liveVideoDir(current.mediaRoot, videoId),
    ffmpegPath: current.ffmpegPath,
    isFinal: name => final?.has(name) ?? true,
    localTailSec: current.live.localTailSec ?? LIVE_LOCAL_TAIL_SEC,
    scanned: () => anchorCursors.get(videoId),
    playlistSink: playlistSinkOf(current),
    onFirstSegment: async probe => {
      await db
        .updateTable('videos')
        .set({
          storage: 'spaces',
          width: probe.width ?? null,
          height: probe.height ?? null,
          codecs: probe.codecTag,
          updated_at: new Date()
        })
        .where('id', '=', videoId)
        .where('kind', '=', 'live')
        .where('spaces_verified_at', 'is', null)
        .execute()
    },
    onLargestPicture: async ({ width, height }) => {
      await db
        .updateTable('videos')
        .set({ width, height, updated_at: new Date() })
        .where('id', '=', videoId)
        .where('kind', '=', 'live')
        .where('spaces_verified_at', 'is', null)
        .execute()
    },
    log: message => {
      ;(current.log ?? console.log)(message)
    }
  })
  const origin = {
    ...video,
    publisher,
    current,
    queued: false,
    removing: false,
    refreshFinal: () => {
      final = finalSegments(liveStreamId)
    }
  }
  origins.set(videoId, origin)
  return origin
}

/**
 * The secret a video's origin publishes under. A row with one keeps it. A row
 * from before secrets gets one here, only when nothing is listed under its
 * old prefix `videos/<id>/`: one with objects there keeps publishing there,
 * with no secret, so one recording never spans two prefixes, and the move
 * script moves it later. A row that has gone, or a Space that cannot be
 * asked, leaves it as it is.
 */
async function originSecret(
  current: LiveControllerOptions,
  videoId: string,
  held: string | null
): Promise<string | null> {
  const { db, space } = current
  if (held != null || space == null || !spaceConfigured(space)) return held
  // A Space that cannot be listed leaves it on its old path, as it was; so
  // does one that does not answer in time, which would otherwise hold the
  // start (every stream's restore waits on it) or the reconnect for minutes.
  const listed = await listSpaceObjects(space, oldVideoPrefix(videoId), {
    timeoutMs: current.listTimeoutMs ?? ORIGIN_LIST_TIMEOUT_MS
  }).catch((error: unknown) => {
    ;(current.log ?? console.log)(
      `live: ${videoId} stays on its old path: ${String(error)}`
    )
    return undefined
  })
  // Stills stay under the old prefix whatever the secret, as the move script
  // leaves them: only media there would split the recording.
  if (
    listed == null ||
    listed.some(key => !key.startsWith(`${oldVideoPrefix(videoId)}stills/`))
  )
    return null
  const filled = await sql<{ space_secret: string | null }>`
    update videos set space_secret = ${newSpaceSecret()}
     where id = ${videoId} and space_secret is null
    returning space_secret`.execute(db)
  if (filled.rows.length > 0) return filled.rows[0].space_secret
  // Somebody else gave it one first, or the row has gone.
  const row = await db
    .selectFrom('videos')
    .select('space_secret')
    .where('id', '=', videoId)
    .executeTakeFirst()
  return row?.space_secret ?? null
}

function stopOrigin(videoId: string): void {
  origins.get(videoId)?.publisher.stop()
  origins.delete(videoId)
}

function queueOrigin(videoId: string, origin: PublishingOrigin): void {
  if (origin.queued) return
  origin.queued = true
  const generation = originGeneration
  queue(`publish:${videoId}`, async () => {
    try {
      if (generation !== originGeneration) return
      if (origin.publisher.closing || origin.removing) return
      origin.refreshFinal()
      await origin.publisher.flush()
    } finally {
      origin.queued = false
    }
  })
}

/**
 * A video the last sync found gone: its publisher stops now, and once any
 * upload in flight has finished — the same queue — everything it put in the
 * Space is removed. That runs after the last upload, so an object uploaded
 * while the API was deleting the video goes too. A removal that fails leaves
 * the origin held, and the next sync tries it again.
 */
function removeDeletedVideo(
  current: LiveControllerOptions,
  videoId: string
): void {
  const origin = origins.get(videoId)
  if (origin == null || origin.removing) return
  origin.removing = true
  origin.publisher.stop()
  queue(`publish:${videoId}`, async () => {
    try {
      await removeDeletedOrigin(current, videoId)
    } finally {
      origin.removing = false
    }
  })
}

/** Settles one video's origin without holding the normal controller tick. */
export async function drainPublishForTest(videoId: string): Promise<void> {
  const origin = origins.get(videoId)
  if (origin != null) queueOrigin(videoId, origin)
  await work.get(`publish:${videoId}`)
}

export function liveVideoDir(mediaRoot: string, videoId: string): string {
  return join(mediaRoot, 'work', 'videos', videoId)
}

/** How long a start waits for the RTMP port before it gives up. */
const BIND_TIMEOUT_MS = 10_000

/**
 * Starts the ingest and what keeps it in step with the database.
 *
 * Nothing is touched until this process holds the RTMP port. A port somebody
 * else holds — a leftover server, another seat — means somebody else's
 * streams: resetting their rows, syncing beside them or sweeping their copies
 * would break games this process has never seen, and under a service manager
 * that retries a failed start it would do so every few seconds.
 */
export async function startLiveController(
  next: LiveControllerOptions,
  bindTimeoutMs: number = BIND_TIMEOUT_MS
): Promise<boolean> {
  options = next
  const generation = originGeneration
  const log =
    next.log ??
    ((message: string) => {
      console.log(message)
    })

  configureIngest({
    ffmpegPath: next.ffmpegPath,
    bindHost: next.live.bindHost,
    port: next.live.port,
    app: next.live.app,
    segmentSeconds: next.live.segmentSeconds,
    log,
    resolve: async key => await resolveKey(key),
    onEvent: event => {
      // A report is only held for the next batched write: nothing to wait
      // behind.
      if (event.type === 'status') {
        if (generation === originGeneration) gatherStatus(event.status)
        return
      }
      queue(event.key, async () => {
        if (generation === originGeneration) await handle(event)
      })
    }
  })

  // Taken before the port opens: a publisher that connects the moment it
  // does stamps its row's `last_published_at` after this, and that row is
  // its own, not a leftover. Only a publish writes that column; the API
  // writes `updated_at` on rows nobody is publishing to.
  const startedAt = new Date()
  if (!startIngest()) return false
  if (!(await ingestBound(bindTimeoutMs))) {
    log(`live ingest did not bind ${next.live.bindHost}:${next.live.port}`)
    stopIngest()
    return false
  }

  // Nothing can still be publishing to a process that has only just started.
  // A row left saying so is from the last one — a deploy, a crash — and would
  // otherwise sit there claiming a stream this ingest has never seen.
  await next.db
    .updateTable('live_streams')
    .set({ state: 'idle', updated_at: new Date() })
    .where('state', '=', 'publishing')
    .where(eb =>
      eb.or([
        eb('last_published_at', 'is', null),
        eb('last_published_at', '<', startedAt)
      ])
    )
    .execute()
    .catch((error: unknown) => {
      log(`live: ${String(error)}`)
    })

  const restoring = await next.db
    .selectFrom('live_streams')
    .innerJoin('videos', 'videos.id', 'live_streams.video_id')
    .select([
      'live_streams.id',
      'videos.id as videoId',
      'videos.space_secret as spaceSecret'
    ])
    .where('live_streams.ended_at', 'is', null)
    .where('videos.spaces_verified_at', 'is', null)
    .execute()
  // Every stream's secret at once: a Space slow to list holds the start for
  // one listing, not one per stream. The origins then start in order.
  const secrets = await Promise.all(
    restoring.map(async row =>
      (await hasMedia(next.mediaRoot, row.videoId))
        ? await originSecret(next, row.videoId, row.spaceSecret)
        : undefined
    )
  )
  for (const [index, row] of restoring.entries()) {
    const spaceSecret = secrets[index]
    if (spaceSecret === undefined) continue
    if (generation !== originGeneration) break
    const origin = startOrigin(next, row.videoId, row.id, { spaceSecret })
    if (origin != null) queueOrigin(row.videoId, origin)
  }

  if (generation !== originGeneration) return false
  // Listening before the first sync, so nothing committed between that
  // sync's read and the channel being in place goes unheard.
  if (next.feed != null) {
    feedSubscription = next.feed.subscribe('live_changes', {
      onPayload: payload => {
        if (wantsSync(payload)) scheduleSync(Date.now() + NOTICE_COALESCE_MS)
      },
      onListening: first => {
        if (!first) scheduleSync(Date.now())
      }
    })
    await feedSubscription.listening
    if (generation !== originGeneration) return false
  }
  scheduler = { log, resyncMs: next.live.resyncMs ?? LIVE_RESYNC_MS }
  statusWrittenAt = Date.now()
  timer = setInterval(() => {
    localTick(next, generation, log)
  }, next.tickMs ?? LOCAL_TICK_MS)
  timer.unref?.()
  scheduleSync(Date.now())

  // Once on the way up as well as on the timer: a machine that was off for a
  // day comes back with a day's worth of copies to let go of, and waiting five
  // minutes to start is five minutes of disk nobody needed.
  const sweep = (): void => {
    // One at a time, like the sync: a sweep uploading a whole game over a
    // slow link outlives the tick, and a second beside it would work the
    // same rows — and be one the drain could not see.
    if (sweeping != null) return
    sweeping = sweepLocalCopies()
      .catch((error: unknown) => {
        log(`live: ${String(error)}`)
      })
      .finally(() => {
        sweeping = undefined
      })
  }
  sweep()
  sweepTimer = setInterval(sweep, SWEEP_INTERVAL_MS)
  sweepTimer.unref?.()
  return true
}

/**
 * Waits for what the controller already set going — each key's queued work,
 * a sync and a sweep in flight — so a stop does not close the database under
 * a write. Call after `stopLiveController`, which stops anything new from
 * starting.
 */
export async function drainLiveController(): Promise<void> {
  // Again until nothing is left: what is being waited on can queue more — a
  // finish from a sync or a sweep, an event from a writer that has just
  // exited.
  const inHand = (): Array<Promise<void>> =>
    [syncing, ticking, sweeping, ...work.values()].filter(
      (p): p is Promise<void> => p != null
    )
  for (let pending = inHand(); pending.length > 0; pending = inHand()) {
    await Promise.all(pending)
  }
}

/** Test seam: whether the local timer, a sync's or the sweep's is set. */
export function liveTimersRunningForTest(): boolean {
  return timer != null || syncTimer != null || sweepTimer != null
}

/**
 * Whether a `live_changes` payload asks for a sync: any stream or game
 * notice, and a video's only when that video is one of the last sync's rows
 * or has an origin here. Every other video's change — a programme's, an
 * upload's — is somebody else's business. A payload that does not read is
 * taken as a reason to look.
 */
function wantsSync(payload: string | undefined): boolean {
  let notice: unknown
  try {
    notice = JSON.parse(payload ?? '')
  } catch {
    return true
  }
  if (notice == null || typeof notice !== 'object') return true
  const { s, g, v } = notice as { s?: unknown; g?: unknown; v?: unknown }
  if (s !== undefined || g !== undefined) return true
  if (typeof v !== 'string') return true
  return syncedVideos.has(v) || origins.has(v)
}

/**
 * Runs a sync at `at`, or sooner if one is already due sooner. One timer
 * holds the earliest: a notice's, a deadline's or the safety resync's.
 */
function scheduleSync(at: number): void {
  if (scheduler == null || at >= syncAt) return
  clearTimeout(syncTimer)
  syncAt = at
  syncTimer = setTimeout(
    () => {
      syncTimer = undefined
      syncAt = Infinity
      runSync()
    },
    Math.max(0, at - Date.now())
  )
  syncTimer.unref?.()
}

/**
 * A sync now, and then the next one at the earliest of the deadlines it found
 * and the safety resync. Asked for while one runs, another follows it at
 * once: the running one may have read before what it was asked about
 * committed.
 */
function runSync(): void {
  const running = scheduler
  if (running == null) return
  if (syncing != null) {
    syncAgain = true
    return
  }
  syncOnce(running.log)
    .then(() => {
      if (scheduler !== running) {
        // Stopped while it ran, and started again without a drain: the new
        // start's sync, asked for while this one ran, follows it now, since
        // nothing else will ask without a feed.
        if (scheduler != null && syncAgain) {
          syncAgain = false
          scheduleSync(Date.now())
        }
        return
      }
      if (syncAgain) {
        syncAgain = false
        scheduleSync(Date.now())
      }
      scheduleSync(Math.min(Date.now() + running.resyncMs, nextDeadline))
    })
    .catch(() => {})
}

/**
 * One sync, unless the last one is still running. Under load a sync can take
 * a while, and two at once each read the ingest before the other wrote — the
 * second then took a stream the first had just opened for one that was no
 * longer open, and dropped its first publisher. The caller asks again once
 * the running one has settled.
 */
export async function syncOnce(
  log: (message: string) => void,
  run: () => Promise<void> = sync
): Promise<void> {
  if (syncing != null) return
  syncing = run()
    .catch((error: unknown) => {
      // A failed sync found no deadline. The one that woke it has passed, and
      // kept, it would schedule the next sync at once, which fails the same
      // way for as long as the database does: the next waits for the resync
      // or a notice instead.
      nextDeadline = Infinity
      log(`live: ${String(error)}`)
    })
    .finally(() => {
      syncing = undefined
    })
  await syncing
}

/**
 * Deletes the local copy of a recording the Space has, all but the pieces its
 * playlist does not list: they could not be placed (`absorbLastWriter`), so
 * this disk has the only copy. They stay, with the playlists and the init
 * segments that say what they are, until the video itself is deleted.
 */
async function removeLocalCopy(
  current: LiveControllerOptions,
  videoId: string
): Promise<void> {
  const dir = liveVideoDir(current.mediaRoot, videoId)
  const playlist = await readFile(join(dir, LIVE_PLAYLIST_NAME), 'utf8').catch(
    (error: unknown) => {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      return ''
    }
  )
  const listed = new Set(listedSegments(playlist).map(piece => piece.name))
  // One that lists no pieces is not a live playlist: a recording packed into
  // one file has its own in that place.
  const kept =
    listed.size === 0
      ? []
      : (await readdir(dir)).filter(
          name => segmentNumber(name) != null && !listed.has(name)
        )
  if (kept.length === 0) {
    await rm(dir, { recursive: true, force: true })
    return
  }
  for (const name of [...listed, RECORDING_DIR]) {
    await rm(join(dir, name), { recursive: true, force: true })
  }
  ;(current.log ?? console.log)(
    `live: ${videoId}: ${kept.join(', ')} kept in ${dir}: the recording does not list them`
  )
}

/**
 * Deletes the local copy of a video the Space has, once the grace is up.
 *
 * Only ever a video that is `spaces` **and** verified **and** past its
 * deadline: three conditions, because this is the one place that removes
 * something nobody can get back. The row's `local_delete_after` is cleared
 * afterwards, so the same directory is never swept twice.
 */
export async function sweepLocalCopies(
  /** The running controller's, except in a test that has its own. */
  current: LiveControllerOptions | undefined = options
): Promise<void> {
  if (current == null) return
  const generation = originGeneration
  const { db } = current
  const log =
    current.log ??
    ((message: string) => {
      console.log(message)
    })
  const now = new Date()

  const rows = await db
    .selectFrom('videos')
    .select(['id'])
    .where('storage', '=', 'spaces')
    .where('spaces_verified_at', 'is not', null)
    .where('local_delete_after', '<=', now)
    .limit(20)
    .execute()

  for (const row of rows) {
    try {
      await removeLocalCopy(current, row.id)
    } catch (error) {
      // Its deadline stays, so the next sweep tries again, and this one goes on.
      log(`live: local copy of ${row.id} not deleted: ${String(error)}`)
      continue
    }
    await db
      .updateTable('videos')
      .set({ local_delete_after: null, updated_at: now })
      .where('id', '=', row.id)
      .execute()
    log(`live: local copy of ${row.id} deleted; the Space has it`)
  }

  await retryTheSpace(current)
  await retryTheClose(current, generation)
}

/**
 * Tries again for a recording the Space never took.
 *
 * One a round, because the reason it failed is usually the network and there
 * is no sense in ten of them finding that out at once. A recording that is
 * still `local` an hour after it finished is one nobody is going to notice by
 * hand until the disk is full.
 */
async function retryTheSpace(current: LiveControllerOptions): Promise<void> {
  const { db, mediaRoot, space } = current
  if (space == null || !spaceConfigured(space)) return

  const stale = new Date(Date.now() - RETRY_AFTER_MS)
  // A handful rather than one, and the first of them that is actually packed
  // up. A recording the remux could not finish is left out by its message:
  // it stays `local` for ever with an `updated_at` that never moves, so it
  // would sit at the head of this order for good.
  //
  // A live copy an upload replaced is not waiting for the Space at all: it
  // was finished already replaced, so it stays here in its segments for the
  // month the replacement may be undone, with an `updated_at` that never
  // moves. Left in, five of them would fill this window for that month.
  const rows = await db
    .selectFrom('videos')
    .select(['id', 'space_secret'])
    .where('kind', '=', 'live')
    .where('status', '=', 'ready')
    .where('storage', '=', 'local')
    .where('replaced_by', 'is', null)
    .where(eb =>
      eb.or([
        eb('status_message', 'is', null),
        eb('status_message', '<>', COULD_NOT_PACK)
      ])
    )
    .where('updated_at', '<', stale)
    .orderBy('updated_at', 'asc')
    .limit(5)
    .execute()

  // Still in its segments: never packed up at all. That is a copy finished
  // while an upload replaced it whose upload has since been deleted, which
  // brings it back, or one whose packing a restart cut short. It gets the
  // whole of what a finished stream gets, once nothing packed is waiting.
  let unpacked: string | undefined
  for (const row of rows) {
    const dir = liveVideoDir(mediaRoot, row.id)
    const shape = await recordingShape(dir)
    if (shape == null) {
      unpacked ??= row.id
      continue
    }
    // Behind any finish of the same video still sending it: two uploads of
    // one recording at once would each take the other's objects for stale.
    // Waited for, so the sweep that sends it is the only one running until
    // it ends, and the next one cannot queue the same row behind it.
    const videoId = row.id
    await queued(`publish:${videoId}`, async () => {
      const still = await db
        .selectFrom('videos')
        .select(['space_secret'])
        .where('id', '=', videoId)
        .where('storage', '=', 'local')
        .where('replaced_by', 'is', null)
        .executeTakeFirst()
      if (still == null) return
      const now = await recordingShape(dir)
      if (now != null)
        await sendRecording(current, videoId, still.space_secret, dir, now)
    })
    return
  }
  if (unpacked == null) return
  const videoId = unpacked
  // Behind any finish of the same video still running, and only if nothing
  // has replaced it or sent it in the meantime.
  queue(`publish:${videoId}`, async () => {
    const still = await db
      .selectFrom('videos')
      .select(['id', 'space_secret'])
      .where('id', '=', videoId)
      .where('storage', '=', 'local')
      .where('replaced_by', 'is', null)
      .executeTakeFirst()
    if (still != null) await putAway(current, videoId, still.space_secret)
  })
}

export function stopLiveController(): void {
  originGeneration++
  for (const origin of origins.values()) origin.publisher.stop()
  origins.clear()
  scheduler = undefined
  feedSubscription?.stop()
  feedSubscription = undefined
  if (syncTimer != null) {
    clearTimeout(syncTimer)
    syncTimer = undefined
  }
  syncAt = Infinity
  syncAgain = false
  nextDeadline = Infinity
  syncedVideos = new Set()
  if (timer != null) {
    clearInterval(timer)
    timer = undefined
  }
  if (sweepTimer != null) {
    clearInterval(sweepTimer)
    sweepTimer = undefined
  }
  stopIngest()
  tracked.clear()
  pendingStatus.clear()
  scannedPlaylists.clear()
  receivedActivity.clear()
  anchorCursors.clear()
  closedAfterGrace.clear()
}

/**
 * One key's work, in order.
 *
 * A publish that starts and stops inside a second is not hypothetical — an
 * encoder pointed at the wrong codec does exactly that — and the two writes
 * must not race, or the row ends up saying `publishing` about a stream that
 * has already gone.
 */
function queue(key: string, task: () => Promise<void>): void {
  queued(key, task).catch(() => undefined)
}

/** {@link queue}, with a promise that settles once this task has run. */
async function queued(key: string, task: () => Promise<void>): Promise<void> {
  const previous = work.get(key) ?? Promise.resolve()
  const next: Promise<void> = previous
    .then(task)
    .catch((error: unknown) => {
      console.error(`live: ${String(error)}`)
    })
    .finally(() => {
      // The ingest lives across deploys now, for weeks: a key whose work is
      // done is let go rather than kept for ever.
      if (work.get(key) === next) work.delete(key)
    })
  work.set(key, next)
  await next
}

/** Test seam: one key's work, queued as the controller queues it. */
export function queueLiveWorkForTest(
  key: string,
  task: () => Promise<void>
): void {
  queue(key, task)
}

/** Test seam: settles whatever the events set going. */
export async function settleLiveWork(): Promise<void> {
  await Promise.all([...work.values()])
}

/**
 * Test seam: one event from the ingest, handled as the running controller
 * handles it, against `current`.
 */
export async function handleLiveEventForTest(
  event: LiveEvent,
  current: LiveControllerOptions
): Promise<void> {
  await handle(event, current)
}

async function handle(
  event: LiveEvent,
  current: LiveControllerOptions | undefined = options
): Promise<void> {
  if (current == null) return
  const { db } = current

  if (event.type === 'status') {
    gatherStatus(event.status)
    return
  }

  if (event.type === 'rejected') {
    // Why a stream was turned away, written where the person holding the
    // encoder can see it. From their end every refusal looks the same — the
    // connection simply drops — so this is the only place the reason exists.
    // An encoder turned away tries again every few seconds: the same reason
    // again is not news.
    if (event.key === '') return
    await sayWhy(
      db,
      { keyHash: hashToken(event.key) },
      event.reason,
      new Date()
    )
    return
  }

  if (event.type === 'publishStarted') {
    await beganPublishing(current, event.liveStreamId, event.codecTag)
    return
  }
  if (event.type === 'publisherPlaced') {
    await placeByFrameWall(db, event.liveStreamId, event.startedAt)
    return
  }
  await stoppedPublishing(current, event.liveStreamId, event.reason)
}

/** Holds a stream's newest report for the next batched write. */
function gatherStatus(status: LiveStatus): void {
  const received = status.ingress.lastReceivedAt
  if (received != null && Number.isFinite(received))
    receivedActivity.set(
      status.liveStreamId,
      Math.max(receivedActivity.get(status.liveStreamId) ?? -Infinity, received)
    )
  const at = new Date()
  const held = pendingStatus.get(status.liveStreamId)
  pendingStatus.set(status.liveStreamId, {
    status: {
      ...status,
      ingress: {
        ...status.ingress,
        lastReceivedAt:
          receivedActivity.get(status.liveStreamId) ??
          status.ingress.lastReceivedAt
      }
    },
    at,
    publishedAt: status.ingress.publishing ? at : (held?.publishedAt ?? null)
  })
}

/**
 * Freeze a legacy clock before connection timestamps move, and preserve it
 * across new ingest entries and delayed status writes. JSON null means this
 * stream has never received bytes; an absent field is an older snapshot.
 *
 * Every write of `live_streams.status` goes through this, or the byte clock
 * moves back or is lost. `publishing` is what a row with no report yet says
 * until the ingest's first report lands.
 */
function statusWithReceiveClock(
  report?: RawBuilder<unknown>,
  publishing = false
): RawBuilder<unknown> {
  const previous = sql`coalesce(
    live_streams.status #> '{ingress,lastReceivedAt}',
    to_jsonb(extract(epoch from live_streams.last_published_at) * 1000),
    'null'::jsonb)`
  const snapshot =
    report ??
    sql`coalesce(live_streams.status,
    jsonb_build_object('liveStreamId', live_streams.id,
      'ingress', jsonb_build_object('publishing', ${sql.lit(publishing)},
        'receivingPackets', false, 'bytesReceived', 0, 'bytesPerSecond', 0),
      'outputs', '[]'::jsonb))`
  return sql`jsonb_set(${snapshot}, '{ingress,lastReceivedAt}',
    greatest(${snapshot} #> '{ingress,lastReceivedAt}', ${previous}))`
}

/**
 * Writes every report gathered since the last write, in one statement.
 *
 * Every report of every stream would be a write a second for a whole game.
 * A snapshot is only ever two seconds stale, which is well inside how long a
 * person takes to read it. These columns send no `live_changes` notice, so
 * the ingest does not wake itself with them.
 *
 * `last_published_at` retains the connection/reconnect-grace clock. The
 * independent byte clock is merged monotonically into status, so a delayed
 * report or a new runtime entry cannot erase already observed activity. Any
 * other writer of `status` must use `statusWithReceiveClock` too.
 */
async function writeStatuses(db: Kysely<Database>): Promise<void> {
  if (pendingStatus.size === 0) return
  const reports = [...pendingStatus.entries()]
  const values = reports.map(
    ([, report]) =>
      sql`(${report.status.liveStreamId}, ${JSON.stringify(report.status)}::jsonb, ${report.at}::timestamptz, ${report.publishedAt}::timestamptz)`
  )
  await sql`update live_streams set status = ${statusWithReceiveClock(sql`v.status`)}, status_at = v.at,
  last_published_at = greatest(v.published_at, live_streams.last_published_at)
from (values ${sql.join(values)}) as v(id, status, at, published_at)
where live_streams.id = v.id`.execute(db)
  // Only once written, and only the reports this wrote: a write that failed
  // leaves them for the next, and a report gathered while it ran is newer
  // than the one it wrote and waits for the next write as well.
  for (const [liveStreamId, report] of reports)
    if (pendingStatus.get(liveStreamId) === report)
      pendingStatus.delete(liveStreamId)
}

/**
 * The local timer: no stream's row is read here. Each tick queues every
 * origin's flush, writes the gathered status reports every
 * `STATUS_WRITE_MS`, and scans the wall clock of every stream whose playlist
 * has changed. A tick still running when the next is due is not overlapped.
 */
function localTick(
  current: LiveControllerOptions,
  generation: number,
  log: (message: string) => void
): void {
  if (ticking != null || generation !== originGeneration) return
  // Due by the time since the last write, not by which tick this is: a tick
  // that outlasts its interval makes the next one skip, and every tick that
  // runs could then be one a count of ticks says is not due. A write that
  // came due during a skipped tick is the next running tick's. Half a tick
  // early counts, for the timer's jitter. A test's faster tick writes as many
  // ticks apart as production's.
  const tickMs = current.tickMs ?? LOCAL_TICK_MS
  const now = Date.now()
  const statusDue =
    now - statusWrittenAt >=
    (STATUS_WRITE_MS / LOCAL_TICK_MS) * tickMs - tickMs / 2
  if (statusDue) statusWrittenAt = now
  ticking = (async () => {
    for (const [videoId, origin] of origins) queueOrigin(videoId, origin)
    if (statusDue) {
      try {
        await writeStatuses(current.db)
      } catch (error) {
        log(`live: status: ${String(error)}`)
      }
    }
    await scanWallClocks(current, generation)
  })()
    .catch((error: unknown) => {
      log(`live: ${String(error)}`)
    })
    .finally(() => {
      ticking = undefined
    })
}

/** Test seam: how many wall-clock scans have run in this process. */
export function wallScansForTest(): number {
  return wallScans
}

/** Test seam: the received-byte time held in memory for a stream. */
export function receivedActivityForTest(
  liveStreamId: string
): number | undefined {
  return receivedActivity.get(liveStreamId)
}

/** Test seam: one local tick, statuses included, settled. */
export async function localTickForTest(
  current: LiveControllerOptions
): Promise<void> {
  await ticking
  for (const [videoId, origin] of origins) queueOrigin(videoId, origin)
  await writeStatuses(current.db)
  await scanWallClocks(current, originGeneration)
}

/**
 * Scans the new segments of every stream the ingest holds a video for, with
 * a Space or without one, whose playlist's size or modification time moved
 * since its last scan to the end. A scan that failed, or stopped at
 * `SEGMENTS_PER_SCAN` with more to read, is tried again on the next tick
 * whatever the playlist says.
 */
async function scanWallClocks(
  current: LiveControllerOptions,
  generation: number
): Promise<void> {
  const seen = new Set<string>()
  for (const { videoId } of [...tracked.values()]) {
    if (videoId == null || seen.has(videoId)) continue
    if (generation !== originGeneration) return
    seen.add(videoId)
    const dir = liveVideoDir(current.mediaRoot, videoId)
    const info = await stat(join(dir, LIVE_PLAYLIST_NAME)).catch(
      () => undefined
    )
    if (info == null) continue
    const held = scannedPlaylists.get(videoId)
    if (
      held?.size === info.size &&
      held.mtimeMs === info.mtimeMs &&
      anchorCursors.has(videoId)
    )
      continue
    scannedPlaylists.delete(videoId)
    if (await recordWallPoints(current, videoId, dir))
      scannedPlaylists.set(videoId, {
        size: info.size,
        mtimeMs: info.mtimeMs
      })
  }
  for (const videoId of [...scannedPlaylists.keys()])
    if (!seen.has(videoId)) scannedPlaylists.delete(videoId)
}

/**
 * Video has started arriving.
 *
 * The video the stream writes into already exists — it is made with the key,
 * because the ingest has to know the directory before anything connects — so
 * this is the moment it stops being a placeholder and becomes something people
 * can watch.
 */
export async function beganPublishing(
  current: LiveControllerOptions,
  liveStreamId: string,
  /**
   * The recording's sample-entry tag (`avc1`, `hvc1`), from the publish the
   * ingest has just accepted onto it: the players decide from it whether this
   * browser can play the video, and on local storage nothing else writes it
   * until the recording finishes.
   */
  codecTag?: string
): Promise<void> {
  const generation = originGeneration
  const { db } = current
  const now = new Date()
  const row = await db
    .selectFrom('live_streams')
    .leftJoin('videos', 'videos.id', 'live_streams.video_id')
    .select([
      'live_streams.video_id as videoId',
      'live_streams.first_published_at as firstPublishedAt',
      'live_streams.user_id as userId',
      'live_streams.game_id as gameId',
      'live_streams.team_id as teamId',
      'videos.space_secret as videoSpaceSecret'
    ])
    .where('live_streams.id', '=', liveStreamId)
    .executeTakeFirst()
  if (row == null) return
  if (!(await mayPublish(db, row))) {
    await revokePublishing(db, liveStreamId, now)
    return
  }

  // The stream and its video go live together, and home and the game's
  // event hear of it from this transaction's last statements.
  const began = await atomic(db, async trx => {
    const updated = await trx
      .updateTable('live_streams')
      .set({
        state: 'publishing',
        status: statusWithReceiveClock(undefined, true),
        first_published_at: row.firstPublishedAt ?? now,
        last_published_at: now,
        last_error: null,
        updated_at: now
      })
      .where('id', '=', liveStreamId)
      .where('state', 'in', ['idle', 'publishing'])
      .executeTakeFirst()

    if (updated.numUpdatedRows === 0n) return
    // Its video is live, and counts on its division's row from now.
    await noteGameFigures(trx, row.gameId)
    if (row.videoId == null) return
    const video = await trx
      .updateTable('videos')
      .set(eb => ({
        status: 'live',
        hidden: false,
        // A reconnect keeps the first start: the video is one recording of
        // one game, and its clock began when the first frame did. So does a
        // start its publisher has already given (`placeByPublisher`), which
        // can land before this does.
        start_at: eb.fn.coalesce('start_at', eb.val(now)),
        start_at_source: eb.fn.coalesce(
          'start_at_source',
          eb.val<'liveSession'>('liveSession')
        ),
        // The ingest takes only a publish in the recording's codec, so this is
        // always right. A tag already there may be from a publish that left
        // before it recorded anything.
        ...(codecTag == null ? {} : { codecs: codecTag }),
        updated_at: now
      }))
      .where('id', '=', row.videoId)
      .returning('start_at')
      .executeTakeFirst()
    return { startAt: video?.start_at ?? now }
  })
  // The game's sponsor logos, from when its recording began, once that is
  // committed. Never in the way of going live: a failure is only said.
  const logos =
    began != null && row.gameId != null
      ? (current.assignLogos ?? assignGameLogos)(
          db,
          row.gameId,
          new Date(began.startAt)
        ).catch((error: unknown) => {
          current.log?.(
            `live: sponsor logos for game ${row.gameId}: ${String(error)}`
          )
        })
      : null
  if (began != null && row.videoId != null && generation === originGeneration) {
    const videoId = row.videoId
    const spaceSecret = origins.has(videoId)
      ? null
      : await originSecret(current, videoId, row.videoSpaceSecret)
    if (generation !== originGeneration) return
    const origin = startOrigin(current, videoId, liveStreamId, {
      spaceSecret
    })
    if (origin != null) queueOrigin(videoId, origin)
  }
  await logos
}

/**
 * The stream has gone.
 *
 * It may be back: an encoder at a ball field drops out for twenty seconds at a
 * time, and the key stays open for hours. So this closes the *state*, not the
 * video — the video is finished when its window closes or somebody ends it,
 * which is [finishStream].
 */
async function stoppedPublishing(
  current: LiveControllerOptions,
  liveStreamId: string,
  reason: string
): Promise<void> {
  const { db, mediaRoot } = current
  const now = new Date()
  const row = await db
    .selectFrom('live_streams')
    .select(['video_id as videoId', 'game_id as gameId'])
    .where('id', '=', liveStreamId)
    .executeTakeFirst()
  // Looked at before the transaction, so it holds no row across the disk.
  const empty =
    row?.videoId != null && !(await hasMedia(mediaRoot, row.videoId))

  await atomic(db, async trx => {
    const stopped = await trx
      .updateTable('live_streams')
      .set({
        state: 'idle',
        status: statusWithReceiveClock(),
        last_published_at: now,
        last_error: reason,
        updated_at: now
      })
      .where('id', '=', liveStreamId)
      .where('state', '=', 'publishing')
      .executeTakeFirst()
    if (row == null) return
    if (stopped.numUpdatedRows > 0n)
      noteScopeChange(trx, { gameId: row.gameId })

    // A publish that dropped before anything was written leaves a video row
    // that was made visible the moment it connected and holds no video at
    // all. It goes back to being a placeholder, rather than sitting on the
    // home screen as a live game nobody can watch.
    if (row.videoId == null || !empty) return
    const hidden = await trx
      .updateTable('videos')
      .set({ status: 'processing', hidden: true, updated_at: now })
      .where('id', '=', row.videoId)
      .where('status', '=', 'live')
      .executeTakeFirst()
    if (hidden.numUpdatedRows > 0n) await noteGameFigures(trx, row.gameId)
  })
}

/** Whether anything was ever written for this video. */
async function hasMedia(mediaRoot: string, videoId: string): Promise<boolean> {
  try {
    await stat(join(liveVideoDir(mediaRoot, videoId), LIVE_PLAYLIST_NAME))
    return true
  } catch {
    return false
  }
}

/**
 * One key, looked up the moment somebody tries to use it.
 *
 * The sync below keeps the ingest's set of keys current, but a stream created
 * a moment ago may not be in it yet — and that is exactly when a URL gets used,
 * because the person was just handed it. So a key the ingest does not know is
 * checked against the database once, rather than refused.
 *
 * The check is the same one the sync makes: the key exists, it has not been
 * revoked or finished, and now is inside its window.
 */
export async function resolveKey(
  key: string,
  /** The running controller's, except in a test that has its own. */
  current: LiveControllerOptions | undefined = options
): Promise<LiveSpec | string | undefined> {
  if (current == null) return undefined
  const { db, mediaRoot } = current
  const now = new Date()
  const revision = finalizationRevision

  const row = await db
    .selectFrom('live_streams')
    .leftJoin('videos', 'videos.id', 'live_streams.video_id')
    .select([
      'live_streams.id as id',
      'live_streams.user_id as userId',
      'live_streams.team_id as teamId',
      'live_streams.game_id as gameId',
      'live_streams.state as state',
      'live_streams.opens_at as opensAt',
      'live_streams.closes_at as closesAt',
      'live_streams.video_id as videoId',
      'videos.start_at as videoStartAt'
    ])
    .where('live_streams.key_hash', '=', hashToken(key))
    // `ended` and `revoked` are looked up too, so that a key which *was* ours
    // is answered with what became of it rather than with `unknown key`.
    .executeTakeFirst()
  if (row == null) return undefined
  if (row.state === 'ended') {
    return 'This game’s stream has already finished.'
  }
  if (row.state === 'revoked') {
    return 'This key has been replaced. Ask for the game’s stream URL again.'
  }
  if (!(await mayPublish(db, row))) {
    await revokePublishing(db, row.id, now)
    return 'This account no longer has permission to stream this game.'
  }
  if (row.videoId == null) return undefined
  // A real key, at the wrong time. Saying so is the difference between an
  // operator checking their clock and an operator hunting for a key they
  // already have — and `unknown key`, which is what this used to answer, sends
  // them hunting.
  //
  // Only the closing end refuses now. A key is open from the moment it is
  // issued, so it can be tried before the day.
  // A key works before, during and after the game until somebody ends it
  // or sync finalizes it after both the quiet and scheduled-end clocks.
  if (row.closesAt != null && now >= new Date(row.closesAt)) {
    return 'This stream was ended. Ask for a new key.'
  }

  // The same floor the loop applies, because this is the door most first
  // publishes come through: a key issued a moment ago is not in the ingest's
  // hands yet, so it arrives here, and a stream let in this way would fill the
  // volume the loop was refusing to let anything fill. The sentence goes back
  // to the ingest rather than onto the row, so that what the operator reads is
  // why this was refused and not the generic `unknown key` that would land on
  // top of it a moment later.
  const room = roomToRecord(
    await (current.freeBytes ?? freeBytes)(mediaRoot),
    current.live.freeDiskFloorGb * 1_000_000_000
  )
  if (!room.ok) return room.reason ?? 'there is no room to record'

  const hlsDir = liveVideoDir(mediaRoot, row.videoId)
  await mkdir(hlsDir, { recursive: true })
  if (finalizingStreams.has(row.id))
    return 'This game’s stream has already finished.'
  // Any finish during the lookup invalidates its snapshot. Retry against the
  // database once that finish has committed; unrelated finishes are harmless.
  // No await remains between this check and handing back the specification.
  if (revision !== finalizationRevision) return await resolveKey(key, current)
  const known = tracked.get(row.id)
  if (known != null && known.key !== key)
    clearLive(known.key, 'the key was replaced')
  tracked.set(row.id, { key, videoId: row.videoId, lookedUpAt: Date.now() })
  return {
    liveStreamId: row.id,
    hlsDir,
    destinations: [],
    videoStartMs: millisOf(row.videoStartAt)
  }
}

/** A row's timestamp in milliseconds, or undefined when it has none. */
function millisOf(value: Date | string | null | undefined): number | undefined {
  if (value == null) return undefined
  const ms = new Date(value).getTime()
  return Number.isFinite(ms) ? ms : undefined
}

/**
 * Hands the ingest the keys that may publish now, takes away the ones that may
 * not, and closes anything whose window has run out. Notes the earliest
 * moment a row says that will change by itself, for the next sync to run
 * then, and removes what a video that has gone left in the Space.
 */
export async function sync(
  /** The running controller's, except in a test that has its own. */
  current: LiveControllerOptions | undefined = options
): Promise<void> {
  if (current == null) return
  const generation = originGeneration
  const { db, mediaRoot, sessionSecret } = current
  const now = new Date()

  const rows = await db
    .selectFrom('live_streams')
    .leftJoin('videos', 'videos.id', 'live_streams.video_id')
    .leftJoin('games', 'games.id', 'live_streams.game_id')
    .select([
      'live_streams.id as id',
      'live_streams.user_id as userId',
      'live_streams.team_id as teamId',
      'live_streams.game_id as gameId',
      'live_streams.key_cipher as keyCipher',
      'live_streams.state as state',
      'live_streams.opens_at as opensAt',
      'live_streams.closes_at as closesAt',
      'live_streams.video_id as videoId',
      'live_streams.last_published_at as lastPublishedAt',
      'live_streams.status as status',
      'live_streams.last_error as lastError',
      'live_streams.local_recording as localRecording',
      'games.start_at as gameStartAt',
      'games.end_at as gameEndAt',
      'videos.start_at as videoStartAt'
    ])
    .where(eb =>
      eb.or([
        eb('live_streams.state', 'in', ['idle', 'publishing']),
        // Stopped without being finished: a key taken away, or a stream its
        // upload replaced. The playlist still has to be closed.
        eb.and([
          eb('live_streams.state', 'in', ['revoked', 'ended']),
          eb('live_streams.ended_at', 'is', null)
        ])
      ])
    )
    // In a fixed order, so one tick goes through the streams as the last did.
    .orderBy('live_streams.id')
    .execute()

  // A stream deleted, or finished elsewhere, no longer needs its bytes.
  const open = new Set(rows.map(row => row.id))
  for (const id of receivedActivity.keys())
    if (!open.has(id)) receivedActivity.delete(id)

  // One syscall a sync, and only asked at all when there is something that
  // might want to start.
  const measure = current.freeBytes ?? freeBytes
  const room =
    rows.length === 0
      ? { ok: true }
      : roomToRecord(
          await measure(mediaRoot),
          current.live.freeDiskFloorGb * 1_000_000_000
        )

  const wanted = new Set<string>()
  // Streams being finished, side by side rather than one after another: each
  // waits for its own writer to exit, and angles ended together should not
  // hold up every other stream's tick for the sum of those waits.
  //
  // Each is caught the moment it starts, and what it threw is kept: one that
  // fails while a later row is still being looked at would otherwise be a
  // rejection nobody is waiting on yet, and Node ends the whole server for
  // that.
  const finishing: Array<Promise<{ error: unknown } | undefined>> = []
  const finish = (liveStreamId: string, reason: string): void => {
    finishing.push(
      finishStream(current, liveStreamId, reason, generation).then(
        () => undefined,
        (error: unknown) => ({ error })
      )
    )
  }
  let failure: { error: unknown } | undefined
  // The moments a row says something will change with nobody writing it.
  let soonest = Infinity
  const changesAt = (at: number | undefined): void => {
    if (at != null && at > now.getTime() && at < soonest) soonest = at
  }
  // A moment that has come but whose action waits on the ingest (work in
  // flight, a publisher still reported) writes no row and sends no notice:
  // asked again a tick from now, not at the next resync.
  const deferred = (): void => {
    soonest = Math.min(soonest, Date.now() + LOCAL_TICK_MS)
  }
  try {
    const authorized = await publishingAuthority(
      db,
      rows.filter(row => row.state !== 'revoked')
    )
    for (const row of rows) {
      if (row.state === 'revoked' || row.state === 'ended') {
        finish(
          row.id,
          row.localRecording === 'uploaded'
            ? REPLACED_BY_UPLOAD
            : (row.lastError ?? 'streaming permission was removed')
        )
        continue
      }
      if (!authorized.has(row.id)) {
        await revokePublishing(db, row.id, now)
        finish(row.id, 'streaming permission was removed')
        continue
      }
      // `closes_at` is now the moment somebody ended it rather than a window
      // shutting on its own, so this is what End stream, a rotation and a
      // removal all come through.
      const closesAt = row.closesAt == null ? null : new Date(row.closesAt)
      if (closesAt != null && now >= closesAt) {
        finish(row.id, 'the stream was ended')
        continue
      }
      // A byte may arrive while the snapshot's permission/disk checks await.
      // Observe the ingest now, including bytes not sampled or persisted yet.
      const observedKey = tracked.get(row.id)?.key
      const ingress =
        observedKey == null ? undefined : statusFor(observedKey)?.ingress
      const stored = streamReceivedAt(row.status, row.lastPublishedAt)
      const received = [
        stored,
        receivedActivity.get(row.id),
        ingress?.lastReceivedAt
      ].filter((at): at is number => Number.isFinite(at))
      const quietRow = {
        ...row,
        lastReceivedAt: received.length === 0 ? null : Math.max(...received)
      }
      changesAt(millisOf(row.opensAt))
      changesAt(millisOf(row.closesAt))
      changesAt(quietStreamEndsAt(quietRow))
      if (row.state === 'idle' && row.lastPublishedAt != null)
        changesAt((millisOf(row.lastPublishedAt) ?? 0) + RECONNECT_GRACE_MS + 1)
      if (quietStreamCanEnd(quietRow, now)) {
        if (observedKey == null || !work.has(observedKey)) {
          finish(row.id, 'the stream was quiet after the scheduled game end')
          continue
        }
        deferred()
      }
      if (row.videoId == null) continue
      if (await closeAfterGrace(current, row, now)) deferred()

      // A stream already running is left alone: cutting a game off part way
      // through is worse than letting it use the last of the disk, and ffmpeg
      // will say so itself if it truly runs out.
      if (!room.ok && row.state !== 'publishing') {
        await sayOnce(db, row.id, row.lastError, room.reason ?? null, now)
        continue
      }

      let key: string
      try {
        key = openSecret(sessionSecret, row.keyCipher)
      } catch {
        // The server's secret changed under a key that was already issued. Say
        // so on the row rather than leaving a stream that can never be used.
        await sayOnce(
          db,
          row.id,
          row.lastError,
          'This key cannot be read any more. Rotate it.',
          now
        )
        continue
      }

      // A key that has been rotated is a key somebody wanted stopped — that is
      // the whole point of rotating one — so the old key goes now, taking any
      // stream publishing with it, rather than lasting until the game ends. The
      // sweep below cannot do it: this row's entry is about to be overwritten
      // with the new key, and the old one would never be looked at again.
      const known = tracked.get(row.id)
      if (known != null && known.key !== key) {
        clearLive(known.key, 'the key was replaced')
      }

      const hlsDir = liveVideoDir(mediaRoot, row.videoId)
      await mkdir(hlsDir, { recursive: true })
      setLive(key, {
        liveStreamId: row.id,
        hlsDir,
        destinations: [],
        videoStartMs: millisOf(row.videoStartAt)
      })
      tracked.set(row.id, { key, videoId: row.videoId })
      wanted.add(key)
    }

    // Anything the ingest still holds that this pass did not ask for: a revoked
    // key, a rotated one, a window that closed. A key looked up since this
    // pass read the rows is a camera too new for it to have seen, publishing
    // the moment it was made, and the next pass will know of it.
    for (const [liveStreamId, entry] of tracked) {
      if (wanted.has(entry.key)) continue
      if ((entry.lookedUpAt ?? 0) >= now.getTime()) continue
      clearLive(entry.key, 'no longer open')
      tracked.delete(liveStreamId)
    }

    await settleOrigins(current, rows, generation)
    nextDeadline = soonest + DEADLINE_SLACK_MS
  } catch (error) {
    failure = { error }
  }

  // Every finish runs to its end before the tick does, even a tick that
  // failed part way, so nothing it started is left running unwatched. The
  // tick's own failure is the one it reports, and otherwise the first
  // finish's, as it was when they ran in turn.
  const finished = await Promise.all(finishing)
  failure ??= finished.find(one => one != null)
  if (failure != null) throw failure.error
}

/**
 * What a sync's rows say about the origins held here. A video not among them
 * is looked up, all of them in one read, and one whose row has gone is
 * removed from the Space. The rows' videos are the ones whose own notices
 * wake a sync.
 *
 * The row's `space_secret` is not taken up by an origin already publishing:
 * its objects stay under the prefix it started on (its `spaceSecret`), and
 * only the move script, run while no game is live, moves a video.
 */
async function settleOrigins(
  current: LiveControllerOptions,
  rows: ReadonlyArray<{ videoId: string | null }>,
  generation: number
): Promise<void> {
  const listed = new Set<string>()
  for (const row of rows) {
    if (row.videoId == null) continue
    listed.add(row.videoId)
  }
  syncedVideos = listed
  const unlisted = [...origins.keys()].filter(videoId => !listed.has(videoId))
  if (unlisted.length === 0 || generation !== originGeneration) return
  const present = await current.db
    .selectFrom('videos')
    .select('id')
    .where('id', '=', anyOf(unlisted))
    .execute()
  if (generation !== originGeneration) return
  const still = new Set(present.map(row => row.id))
  for (const videoId of unlisted)
    if (!still.has(videoId)) removeDeletedVideo(current, videoId)
}

/**
 * Closes the playlist of a stream whose publisher has been away for longer
 * than `RECONNECT_GRACE_MS`, once per absence.
 *
 * Measured from `last_published_at`, which moves while video arrives and is
 * stamped when the publisher goes, so it holds across a restart of this
 * process too. A stream the ingest says is publishing again is left alone
 * whatever the row says: the row learns of a reconnect a moment after the
 * ingest does, and closing the playlist then would put an `ENDLIST` under a
 * writer that has just started appending to it. Says whether the close is
 * due and waits on that, so the sync asks again soon.
 */
async function closeAfterGrace(
  current: LiveControllerOptions,
  row: {
    id: string
    state: string
    videoId: string | null
    lastPublishedAt: Date | string | null
  },
  now: Date
): Promise<boolean> {
  if (row.state !== 'idle' || row.lastPublishedAt == null) {
    closedAfterGrace.delete(row.id)
    return false
  }
  const leftAt = new Date(row.lastPublishedAt).getTime()
  if (now.getTime() - leftAt <= RECONNECT_GRACE_MS) return false
  if (closedAfterGrace.get(row.id) === leftAt) return false
  const key = tracked.get(row.id)?.key
  const away = (): boolean =>
    key == null || statusFor(key)?.ingress.publishing !== true
  // Due, but the ingest still reports the publisher: the caller asks again.
  if (!away()) return true
  if (row.videoId == null) return false
  closedAfterGrace.set(row.id, leftAt)
  await closePlaylist(
    current.mediaRoot,
    row.videoId,
    current.log ?? console.log,
    away
  )
  return false
}

/**
 * Adds the wall-clock points of the segments the stream has written since the
 * last scan. Says whether the scan reached the end of the playlist.
 *
 * Idle streams too, not only publishing ones: the writer finishes the last
 * segment of a publish after the publisher has gone, and a segment found only
 * after the reconnect would be placed by an arrival twenty seconds late. A
 * failure is said and tried again on the next tick, from the same place,
 * rather than stopping the loop that keeps every other stream going; but a
 * segment that cannot be read as video is said once and passed over, as
 * trying it again would only fail again (`scanNewSegments`). A stream
 * this server has no cursor for, as after a restart, carries on after the
 * points already stored (`resumeScan`), and one look reads a few segments at
 * most (`SEGMENTS_PER_SCAN`), so neither a long stream nor a backlog holds the
 * tick up. The scan reads the clock itself, once it has read the playlist:
 * a `now` taken before the tick's disk work, which can take seconds on a busy
 * machine, would date segments listed meanwhile too early.
 */
async function recordWallPoints(
  current: LiveControllerOptions,
  videoId: string,
  hlsDir: string
): Promise<boolean> {
  const say = current.log ?? console.log
  wallScans++
  try {
    const cursor =
      anchorCursors.get(videoId) ??
      (await resumeScan(current.db, videoId, hlsDir))
    const scanned = await scanNewSegments(hlsDir, cursor)
    await storeWallPoints(current.db, videoId, scanned.points)
    anchorCursors.set(videoId, scanned.cursor)
    for (const problem of scanned.unreadable)
      say(`live: wall clock of ${videoId}: passed over ${problem}`)
    return scanned.cursor.segments - cursor.segments < SEGMENTS_PER_SCAN
  } catch (error) {
    say(`live: wall clock of ${videoId}: ${String(error)}`)
    return false
  }
}

/** A key belongs to an active account filming a current side of this game. */
async function mayPublish(
  db: Kysely<Database>,
  row: { userId: string; gameId: string; teamId: string }
): Promise<boolean> {
  const may = await publishingAuthority(db, [{ ...row, id: 'this row' }])
  return may.has('this row')
}

/**
 * The ids of those rows whose key may publish now, in one set of reads however
 * many rows there are: each sync asks about all of them.
 */
export async function publishingAuthority(
  db: Kysely<Database>,
  rows: ReadonlyArray<{
    id: string
    userId: string
    gameId: string
    teamId: string
  }>
): Promise<Set<string>> {
  const authorized = new Set<string>()
  if (rows.length === 0) return authorized
  const users = await db
    .selectFrom('users')
    .select('id')
    .where('id', '=', anyOf([...new Set(rows.map(row => row.userId))]))
    .where('disabled_at', 'is', null)
    .where('merged_into', 'is', null)
    .where('login_enabled', '=', true)
    .execute()
  const active = new Set(users.map(user => user.id))
  const ofActive = rows.filter(row => active.has(row.userId))
  if (ofActive.length === 0) return authorized

  const games = await db
    .selectFrom('games')
    .select(['id', 'home_team_id', 'away_team_id'])
    .where('id', '=', anyOf([...new Set(ofActive.map(row => row.gameId))]))
    .execute()
  const sides = new Map(
    games.map(game => [game.id, [game.home_team_id, game.away_team_id]])
  )
  const onASide = ofActive.filter(
    row => sides.get(row.gameId)?.includes(row.teamId) === true
  )
  if (onASide.length === 0) return authorized

  const scopes = await roleScopesForUsers(
    db,
    onASide.map(row => row.userId)
  )
  for (const row of onASide)
    if (canFilm(scopes.get(row.userId)!, row.teamId)) authorized.add(row.id)
  return authorized
}

/** Lost authority permanently invalidates the old key, even if later restored. */
async function revokePublishing(
  db: Kysely<Database>,
  id: string,
  now: Date
): Promise<void> {
  const known = tracked.get(id)
  if (known != null) {
    clearLive(known.key, 'streaming permission was removed')
    tracked.delete(id)
  }
  await atomic(db, async trx => {
    const revoked = await trx
      .updateTable('live_streams')
      .set({
        state: 'revoked',
        closes_at: now,
        updated_at: now,
        last_error:
          'Streaming permission was removed. Ask for a new stream URL.'
      })
      .where('id', '=', id)
      .where('state', 'in', ['idle', 'publishing'])
      .returning('game_id as gameId')
      .executeTakeFirst()
    if (revoked != null) noteScopeChange(trx, { gameId: revoked.gameId })
  })
}

/**
 * Writes on a stream's row why it cannot publish, and tells the pages open on
 * its game, whose camera row says it; does neither when the row says it
 * already. A shortage of disk is one reason however much is free: its figure
 * changes at every look, and each change would have every open page read again.
 */
async function sayWhy(
  db: Kysely<Database>,
  stream: { id: string } | { keyHash: string },
  reason: string | null,
  now: Date
): Promise<void> {
  await atomic(db, async trx => {
    const told = await trx
      .updateTable('live_streams')
      .set({ last_error: reason, updated_at: now })
      .where(eb =>
        'id' in stream
          ? eb('id', '=', stream.id)
          : eb('key_hash', '=', stream.keyHash)
      )
      .where(eb =>
        isNoRoom(reason)
          ? eb(
              eb.fn.coalesce('last_error', eb.val('')),
              'not like',
              `${NO_ROOM}%`
            )
          : eb('last_error', 'is distinct from', reason)
      )
      .returning('game_id as gameId')
      .executeTakeFirst()
    if (told != null) noteScopeChange(trx, { gameId: told.gameId })
  })
}

/**
 * Writes a reason on a stream's row, but only when it is news.
 *
 * The sync runs many times a day, and a condition it reports — no disk, a key
 * it cannot read — lasts until somebody does something about it. Writing the
 * same sentence every sync would say nothing new, and would move
 * `updated_at` each time.
 */
async function sayOnce(
  db: Kysely<Database>,
  liveStreamId: string,
  current: string | null,
  reason: string | null,
  now: Date
): Promise<void> {
  if (current === reason || (isNoRoom(current) && isNoRoom(reason))) return
  await sayWhy(db, { id: liveStreamId }, reason, now)
}

/**
 * Ends a stream for good: the key stops working, the playlist is closed, and
 * the video becomes an ordinary recording of the game.
 */
export async function finishStream(
  current: LiveControllerOptions,
  liveStreamId: string,
  reason: string,
  generation = originGeneration
): Promise<void> {
  finalizationRevision++
  finalizingStreams.set(
    liveStreamId,
    (finalizingStreams.get(liveStreamId) ?? 0) + 1
  )
  let finished = false
  try {
    await finishStreamRecording(current, liveStreamId, reason, generation)
    finished = true
  } finally {
    // A lookup can begin after the start revision but read before the commit.
    finalizationRevision++
    const remaining = finalizingStreams.get(liveStreamId)! - 1
    if (remaining === 0) finalizingStreams.delete(liveStreamId)
    else finalizingStreams.set(liveStreamId, remaining)
    // A finish that failed leaves the stream open, judged on these bytes.
    if (finished && remaining === 0) receivedActivity.delete(liveStreamId)
  }
}

async function finishStreamRecording(
  current: LiveControllerOptions,
  liveStreamId: string,
  reason: string,
  generation: number
): Promise<void> {
  const { db, mediaRoot, ffmpegPath } = current
  const entry = tracked.get(liveStreamId)
  closedAfterGrace.delete(liveStreamId)
  if (entry != null) {
    tracked.delete(liveStreamId)
    // The writer's last segment and its last playlist land before the
    // playlist is closed below, not on top of it.
    await clearLiveSettled(entry.key, reason)
  }

  const now = new Date()
  // Claim finalization once. A revoked key remains revoked while its recording
  // follows the same retained-media lifecycle as an ordinarily ended stream,
  // and a stream its upload ended is finished here like any other.
  const row = await atomic(db, async trx => {
    const claimed = await trx
      .updateTable('live_streams')
      .set({
        state: sql`case when state = 'revoked' then 'revoked' else 'ended' end`,
        ended_at: now,
        last_error: reason,
        updated_at: now
      })
      .where('id', '=', liveStreamId)
      .where('state', 'in', ['idle', 'publishing', 'revoked', 'ended'])
      .where('ended_at', 'is', null)
      .returning([
        'video_id as videoId',
        'first_published_at as firstPublishedAt',
        'game_id as gameId'
      ])
      .executeTakeFirst()
    if (claimed != null) await noteGameFigures(trx, claimed.gameId)
    return claimed
  })

  if (row?.videoId == null) {
    // The camera's video went while the ingest still held its key: a lookup
    // can have made the folder again behind it, and this is the last anybody
    // will hear of that folder.
    if (row != null && entry?.videoId != null) {
      await forgetRemovedVideo(current, entry.videoId)
    }
    return
  }
  const { gameId } = row
  // Each way the video ends is one write and the clock, in one transaction.
  // The disk is read between them, outside any.
  const settle = async (
    write: (trx: Kysely<Database>) => Promise<unknown>
  ): Promise<void> => {
    await atomic(db, async trx => {
      await write(trx)
      // A finished video counts on its division's row.
      await noteGameFigures(trx, gameId)
    })
  }

  // A key nobody ever used, or used only by something that was turned away,
  // leaves nothing behind. Deleting the placeholder is what keeps "we gave
  // this game a stream URL once" from showing up in the game's videos for ever
  // as a recording that does not exist.
  if (
    row.firstPublishedAt == null ||
    !(await hasMedia(mediaRoot, row.videoId))
  ) {
    const videoId = row.videoId
    anchorCursors.delete(videoId)
    origins.get(videoId)?.publisher.stop()
    await settle(
      async trx =>
        await trx.deleteFrom('videos').where('id', '=', videoId).execute()
    )
    queue(`publish:${videoId}`, async () => {
      await removeDeletedOrigin(current, videoId)
    })
    return
  }

  // Nothing more leaves the disk: what is there now is what the close probes,
  // and the tail's next flush could otherwise delete pieces under ffprobe.
  const holding = origins.get(row.videoId)
  if (holding != null) holding.publisher.holdPieces = true
  await closePlaylist(mediaRoot, row.videoId, current.log ?? console.log)
  const dir = liveVideoDir(mediaRoot, row.videoId)
  // Once the disk tail has deleted pieces, what is left here cannot be
  // probed: the closed playlist's own lengths are the duration, and the
  // sound check and the span of a recording in parts read the deleted pieces
  // from the Space.
  const tailed = await tailedRecording(current, dir)
  // What the disk tail deleted, read back from the Space.
  const fromSpace =
    tailed && current.space != null
      ? spacePartReader(current.space, {
          id: row.videoId,
          spaceSecret: await publishedSecret(current, row.videoId)
        })
      : undefined
  const probedSec = await (
    tailed
      ? playlistDuration(join(dir, LIVE_PLAYLIST_NAME))
      : probeDuration(ffprobeFor(ffmpegPath), join(dir, LIVE_PLAYLIST_NAME))
  ).catch(() => null)
  const durationSec =
    probedSec == null
      ? null
      : Math.max(
          probedSec,
          (await recordingSpanSec(
            dir,
            await readFile(join(dir, LIVE_PLAYLIST_NAME), 'utf8'),
            fromSpace
          ).catch(() => undefined)) ?? 0
        )

  if (durationSec == null) {
    const videoId = row.videoId
    anchorCursors.delete(videoId)
    stopOrigin(videoId)
    await settle(
      async trx =>
        await trx
          .updateTable('videos')
          .set({
            status: 'error',
            status_message: 'The finished stream could not be read',
            published_at: now,
            updated_at: now
          })
          .where('id', '=', videoId)
          .execute()
    )
    return
  }

  // A sound track stamped away from the picture it arrived with plays out of
  // step for the whole recording. The video is still ready — the picture is
  // whole — but the row and the log say so.
  const soundProblem = soundStepProblem(
    await checkTrackStarts(
      join(dir, LIVE_PLAYLIST_NAME),
      fromSpace == null ? {} : { readPart: fromSpace }
    ).catch(() => undefined)
  )
  if (soundProblem != null) {
    ;(current.log ?? console.log)(`live: ${row.videoId}: ${soundProblem}`)
  }

  // Watchable at once, from this machine, while the rest happens.
  const finished = row.videoId
  await settle(
    async trx =>
      await trx
        .updateTable('videos')
        .set({
          status: 'ready',
          status_message: soundProblem ?? null,
          duration_sec: durationSec,
          published_at: now,
          updated_at: now
        })
        .where('id', '=', finished)
        .execute()
  )

  queueOriginClose(current, row.videoId, liveStreamId, generation)
}

/** Finish work shares the publisher queue, behind any first-segment callback. */
function queueOriginClose(
  current: LiveControllerOptions,
  videoId: string,
  liveStreamId: string,
  generation: number
): void {
  if (generation !== originGeneration) return
  const held = origins.get(videoId)
  if (held != null) held.publisher.closing = true
  queue(`publish:${videoId}`, async () => {
    if (generation !== originGeneration) return
    const row = await current.db
      .selectFrom('videos')
      .select([
        'storage',
        'replaced_by',
        'spaces_verified_at',
        'duration_sec',
        'space_secret'
      ])
      .where('id', '=', videoId)
      .executeTakeFirst()
    // Shutdown may have stopped and removed this publisher during the lookup.
    if (generation !== originGeneration) return
    if (row == null) {
      await removeDeletedOrigin(current, videoId)
      return
    }
    if (row.storage === 'spaces') {
      if (row.spaces_verified_at == null)
        await closeOrigin(current, videoId, liveStreamId, {
          durationSec: row.duration_sec ?? 0,
          spaceSecret: row.space_secret
        })
      return
    }
    stopOrigin(videoId)
    anchorCursors.delete(videoId)
    if (row.replaced_by == null)
      await putAway(current, videoId, row.space_secret)
  })
}

/**
 * Whether the disk tail has deleted pieces of this closed recording: a Space
 * is configured and a piece the playlist lists is no longer here.
 */
async function tailedRecording(
  current: LiveControllerOptions,
  dir: string
): Promise<boolean> {
  if (current.space == null || !spaceConfigured(current.space)) return false
  let text: string
  try {
    text = await readFile(join(dir, LIVE_PLAYLIST_NAME), 'utf8')
  } catch {
    return false
  }
  for (const segment of parseMediaPlaylist(text).segments) {
    const held = await stat(join(dir, segment.uri)).catch(() => undefined)
    if (held == null) return true
  }
  return false
}

/**
 * A closed playlist's length, the sum of its `EXTINF`s, as ffprobe adds them
 * up: each to the microsecond, truncated.
 */
export async function playlistDuration(path: string): Promise<number> {
  const playlist = parseMediaPlaylist(await readFile(path, 'utf8'))
  if (playlist.segments.length === 0) throw new Error(`No duration in ${path}`)
  let micros = 0
  for (const segment of playlist.segments)
    micros += Math.trunc(segment.durationSec * 1_000_000)
  return micros / 1_000_000
}

/**
 * The secret a live video's pieces were published under: its held origin's,
 * or, with none held, the row's.
 */
async function publishedSecret(
  current: LiveControllerOptions,
  videoId: string
): Promise<string | null> {
  const held = origins.get(videoId)
  if (held != null) return held.spaceSecret
  const row = await current.db
    .selectFrom('videos')
    .select('space_secret')
    .where('id', '=', videoId)
    .executeTakeFirst()
  return row?.space_secret ?? null
}

async function removeDeletedOrigin(
  current: LiveControllerOptions,
  videoId: string
): Promise<void> {
  // Stop writing now, but keep the origin discoverable by sync until both
  // cleanup operations succeed. The deleted database row cannot drive retries.
  origins.get(videoId)?.publisher.stop()
  await rm(liveVideoDir(current.mediaRoot, videoId), {
    recursive: true,
    force: true
  })
  // The row has gone, so the secret is the origin's. With no origin held (a
  // close retried after a restart) nobody knows it, and the Space is asked.
  if (current.space != null && spaceConfigured(current.space))
    await deleteVideoFromSpace({
      space: current.space,
      videoId,
      spaceSecret: origins.get(videoId)?.spaceSecret
    })
  stopOrigin(videoId)
  anchorCursors.delete(videoId)
  await playlistSinkOf(current)?.forget(videoId)
}

/** Clears up behind a video whose row has gone, if it has. */
async function forgetRemovedVideo(
  current: LiveControllerOptions,
  videoId: string
): Promise<void> {
  const held = await current.db
    .selectFrom('videos')
    .select('id')
    .where('id', '=', videoId)
    .executeTakeFirst()
  if (held != null) return
  queue(`publish:${videoId}`, async () => {
    await removeDeletedOrigin(current, videoId)
  })
}

async function closeOrigin(
  current: LiveControllerOptions,
  videoId: string,
  liveStreamId: string,
  closing: { durationSec: number; spaceSecret: string | null }
): Promise<void> {
  const { db, space } = current
  const { durationSec } = closing
  const dir = liveVideoDir(current.mediaRoot, videoId)
  try {
    // A held origin keeps the prefix it published under; one retried after a
    // restart publishes under the row's.
    const origin = startOrigin(current, videoId, liveStreamId, {
      spaceSecret: closing.spaceSecret
    })
    if (origin == null || space == null)
      throw new Error('No Space configured for live recording')
    const video = { id: videoId, spaceSecret: origin.spaceSecret }
    origin.publisher.closing = true
    await closePlaylist(current.mediaRoot, videoId, current.log ?? console.log)
    // Each pass stays bounded. A failed scan advances nothing and ends the drain.
    for (;;) {
      const before = anchorCursors.get(videoId)?.segments ?? -1
      await recordWallPoints(current, videoId, dir)
      const after = anchorCursors.get(videoId)?.segments ?? -1
      if (after <= before) break
    }
    // Pieces the disk tail deleted are read back from the Space, so the
    // anchors come from the whole recording.
    await replaceAnchorsFromRecording(
      db,
      videoId,
      dir,
      LIVE_PLAYLIST_NAME,
      spacePartReader(space, video)
    )
    anchorCursors.delete(videoId)
    origin.refreshFinal()
    const result = await origin.publisher.flush({ close: true })
    if (!result.complete || result.body == null)
      throw new Error('Live origin is not fully acknowledged')
    const response = await fetch(
      presignGetUrl({
        ...space,
        key: spaceKey(video, 'index.m3u8'),
        expiresSec: 300
      })
    )
    if (!response.ok) {
      await response.body?.cancel()
      throw new Error(`Closed playlist answered ${response.status}`)
    }
    if ((await response.text()) !== result.body)
      throw new Error('Closed playlist came back different')
    // The poster second is usually no longer on this disk.
    await keepAPicture(current, videoId, durationSec, {
      kind: 'space',
      space,
      videoId,
      spaceSecret: origin.spaceSecret,
      verified: true
    })
    const row = await db
      .selectFrom('videos')
      .select('status_message')
      .where('id', '=', videoId)
      .executeTakeFirst()
    if (row == null) {
      await removeDeletedOrigin(current, videoId)
      return
    }
    const now = new Date()
    await db
      .updateTable('videos')
      .set({
        spaces_verified_at: now,
        local_delete_after: now,
        status_message: isSoundStepProblem(row.status_message)
          ? row.status_message
          : null,
        updated_at: now
      })
      .where('id', '=', videoId)
      .execute()
    // Viewers read the closed body from the Space from here on.
    await playlistSinkOf(current)?.forget(videoId)
    // The durable cleanup marker survives a crash or a failed removal.
    stopOrigin(videoId)
    await removeLocalCopy(current, videoId)
    await db
      .updateTable('videos')
      .set({ local_delete_after: null })
      .where('id', '=', videoId)
      .execute()
  } catch (error) {
    ;(current.log ?? console.log)(
      `live: ${videoId} close failed: ${String(error)}`
    )
    await db
      .updateTable('videos')
      .set({
        status_message: 'Not yet copied off this machine',
        updated_at: new Date()
      })
      .where('id', '=', videoId)
      .where('spaces_verified_at', 'is', null)
      .execute()
  }
}

async function retryTheClose(
  current: LiveControllerOptions,
  generation: number
): Promise<void> {
  if (generation !== originGeneration) return
  const rows = await current.db
    .selectFrom('videos')
    .leftJoin('live_streams', 'live_streams.video_id', 'videos.id')
    .select(['videos.id', 'live_streams.id as streamId'])
    .where('videos.kind', '=', 'live')
    .where('videos.status', '=', 'ready')
    .where('videos.storage', '=', 'spaces')
    .where('videos.spaces_verified_at', 'is', null)
    .where('videos.updated_at', '<', new Date(Date.now() - RETRY_AFTER_MS))
    .orderBy('videos.updated_at', 'asc')
    .limit(5)
    .execute()
  for (const row of rows)
    queueOriginClose(current, row.id, row.streamId ?? '', generation)
}

/**
 * The end of a recording's life as a live stream: one file instead of two
 * thousand, then the Space, then the local copy goes.
 *
 * Deliberately after the video has been marked `ready`, and deliberately
 * off the path that ends the stream: a game that has just finished is a game
 * somebody is about to watch, and they should not wait on a remux and an
 * upload to do it.
 */
async function putAway(
  current: LiveControllerOptions,
  videoId: string,
  /** The row's: the recording goes under its prefix, and this never sets it. */
  spaceSecret: string | null
): Promise<void> {
  const { db, ffmpegPath, mediaRoot, space } = current
  const log =
    current.log ??
    ((message: string) => {
      console.log(message)
    })
  const dir = liveVideoDir(mediaRoot, videoId)

  // Already packed up: this is a second attempt, because the Space could not
  // be reached the first time. The remux is not repeated — it is the same
  // recording, and doing it again would rewrite what somebody may be
  // watching. A recording the release before this one packed into one file
  // is sent in that shape, and `segmentSpaceVideos` repackages it.
  const shape = await recordingShape(dir)
  if (shape != null) {
    await sendRecording(current, videoId, spaceSecret, dir, shape)
    return
  }

  let recording
  try {
    recording = await toRecording(ffmpegPath, dir)
  } catch (error) {
    // The segments are still there and still play. Saying so on the row beats
    // a video that silently never becomes ordinary.
    log(`live: could not remux ${videoId}: ${String(error)}`)
    await db
      .updateTable('videos')
      .set({
        status_message: COULD_NOT_PACK,
        updated_at: new Date()
      })
      .where('id', '=', videoId)
      .execute()
    return
  }

  // The recording's own timeline, which is where the points belong now.
  try {
    await moveWallPoints(db, videoId, recording.moved)
    await replaceAnchorsFromRecording(db, videoId, join(dir, RECORDING_DIR))
  } catch (error) {
    log(`live: wall clock of ${videoId} not rescanned: ${String(error)}`)
  }

  await db
    .updateTable('videos')
    .set({
      duration_sec: recording.durationSec,
      width: recording.width ?? null,
      height: recording.height ?? null,
      codecs: recording.codecTag,
      updated_at: new Date()
    })
    .where('id', '=', videoId)
    .execute()

  await keepAPicture(current, videoId, recording.durationSec, {
    kind: 'dir',
    dir: join(dir, RECORDING_DIR)
  })

  if (space == null || !spaceConfigured(space)) {
    // Development, or a Space not configured yet. The recording stays here and
    // is served from here, which is a working answer rather than a broken one.
    log(`live: ${videoId} packed up; no Space configured, keeping it local`)
    return
  }

  await toTheSpace(
    current,
    videoId,
    spaceSecret,
    join(dir, RECORDING_DIR),
    recording.files
  )
}

/**
 * Cuts the frame a list will ask for, while the file is still here.
 *
 * A still can be had from the Space afterwards, so this is no longer the only
 * chance at one. It is still the cheap chance: the file is on this disk for
 * another six hours, and one local seek now saves the first person to open a
 * list from waiting on a fragment coming back over the network.
 */
async function keepAPicture(
  current: LiveControllerOptions,
  videoId: string,
  durationSec: number,
  source: FrameSource
): Promise<void> {
  try {
    if (current.space == null) return
    await ensureStill({
      ffmpegPath: current.ffmpegPath,
      source,
      space: current.space,
      videoId,
      atSec: posterSecond(durationSec)
    })
  } catch {
    // A missing thumbnail is a plate, not a failure worth reporting. The
    // recording itself is what matters here and it is already written.
  }
}

/**
 * Sends a packed recording as it lies: `recording/`'s files, or the single
 * file and its playlists the release before this one packed.
 */
async function sendRecording(
  current: LiveControllerOptions,
  videoId: string,
  spaceSecret: string | null,
  dir: string,
  shape: RecordingShape
): Promise<void> {
  if (shape === 'single-file') {
    await toTheSpace(current, videoId, spaceSecret, dir, [
      ...SINGLE_FILE_RECORDING
    ])
    return
  }
  const recording = join(dir, RECORDING_DIR)
  const files = (await readdir(recording))
    .filter(name => !name.startsWith('.'))
    .sort()
  await toTheSpace(current, videoId, spaceSecret, recording, files)
}

/**
 * Copies a finished recording to the Space, and only says so once the Space
 * agrees it has it.
 *
 * A failure here is not final: the recording is still on this machine and
 * still plays, the row says why it has not gone yet, and the sweep tries again
 * on its next round. The alternative — giving up quietly — leaves a game on a
 * disk that is being cleared to make room for the next one.
 */
async function toTheSpace(
  current: LiveControllerOptions,
  videoId: string,
  spaceSecret: string | null,
  dir: string,
  files: string[]
): Promise<void> {
  const { db, space } = current
  const log =
    current.log ??
    ((message: string) => {
      console.log(message)
    })
  if (space == null || !spaceConfigured(space)) return

  // A copy that does not become the row's is nobody's, and is taken back out
  // on every way this can end short of that: one made under a fresh secret
  // always, and one made under the row's own secret when the row is gone —
  // its delete took only what was there when it ran. Says what it did.
  let fresh: string | undefined
  const takeBack = async (): Promise<string> => {
    let prefix: string
    if (fresh != null) {
      prefix = videoPrefix({ id: videoId, spaceSecret: fresh })
    } else {
      const row = await db
        .selectFrom('videos')
        .select('id')
        .where('id', '=', videoId)
        .executeTakeFirst()
        .catch(() => null)
      if (row !== undefined) return 'what was sent is left under its prefix'
      prefix = videoPrefix({ id: videoId, spaceSecret })
    }
    try {
      await deleteSpacePrefix(space, prefix)
      return fresh != null
        ? 'the copy under a new secret is deleted'
        : 'it was deleted meanwhile, and so is what was sent'
    } catch (error) {
      return `what was sent could not be deleted: ${String(error)}`
    }
  }

  try {
    // An origin that ran before this stream fell back here, or an earlier
    // attempt, may have left objects under the row's prefix, and the
    // recording's pieces carry the origin's own names: `seg000000.m4s`
    // there is a live piece a CDN edge may still hold for ten minutes. So a
    // prefix with anything in it is not reused: the recording goes under a
    // new secret, the row moves there once it is verified, and what was left
    // is deleted after.
    const prefix = videoPrefix({ id: videoId, spaceSecret })
    const stale = (await listSpaceObjects(space, prefix)).filter(
      key => !key.startsWith(`${prefix}stills/`)
    )
    if (stale.length > 0) fresh = newSpaceSecret()
    const secret = fresh ?? spaceSecret
    if (stale.length > 0)
      log(
        `live: ${videoId}'s prefix already holds ${stale.length} objects; ` +
          'the recording goes under a new secret'
      )
    const uploaded = await uploadVideoDirectory({
      space,
      videoId,
      spaceSecret: secret,
      dir,
      files
    })
    const verified = await verifyVideoDirectory({
      space,
      videoId,
      spaceSecret: secret,
      dir,
      files: uploaded.files
    })
    if (!verified.ok) {
      log(
        `live: ${videoId} did not verify in the Space: ${verified.reason}; ` +
          (await takeBack())
      )
      await db
        .updateTable('videos')
        .set({
          status_message: `Not yet copied off this machine: ${verified.reason}`,
          updated_at: new Date()
        })
        .where('id', '=', videoId)
        .execute()
      return
    }

    // What the finished stream's check said about its sound stays on the row.
    // It cannot be found again in the recording: a remux of sound stamped from
    // 0 s puts it at the start, where it looks like any other.
    const before = await db
      .selectFrom('videos')
      .select('status_message as message')
      .where('id', '=', videoId)
      .executeTakeFirst()
    const soundProblem = isSoundStepProblem(before?.message)
      ? before?.message
      : null
    const now = new Date()
    // Only the row this attempt started from: still here, still local, still
    // on the secret it began with. Anything else means another attempt or a
    // delete got there first, and this copy is not the one the row names.
    const moved = await db
      .updateTable('videos')
      .set({
        storage: 'spaces',
        space_secret: secret,
        status_message: soundProblem ?? null,
        spaces_verified_at: now,
        // The grace is for playback tokens already in somebody's player, which
        // point at this machine. They last six hours; so does the copy.
        local_delete_after: new Date(now.getTime() + LOCAL_GRACE_MS),
        updated_at: now
      })
      .where('id', '=', videoId)
      .where('storage', '=', 'local')
      .where(eb =>
        spaceSecret == null
          ? eb('space_secret', 'is', null)
          : eb('space_secret', '=', spaceSecret)
      )
      .executeTakeFirst()
    if (moved.numUpdatedRows === 0n) {
      log(
        `live: ${videoId} changed while it was being sent; ` +
          (await takeBack())
      )
      return
    }
    log(
      `live: ${videoId} is in the Space (${uploaded.files.length} files, ` +
        `${uploaded.bytes} bytes), local copy goes in six hours`
    )
    if (stale.length > 0) {
      await deleteSpaceKeys(space, stale).catch((error: unknown) => {
        log(`live: ${videoId}'s old objects were not deleted: ${String(error)}`)
      })
    }
  } catch (error) {
    log(
      `live: ${videoId} could not be copied to the Space: ${String(error)}; ` +
        (await takeBack())
    )
    await db
      .updateTable('videos')
      .set({
        status_message: 'Not yet copied off this machine',
        updated_at: new Date()
      })
      .where('id', '=', videoId)
      .execute()
  }
}

/**
 * Writes `EXT-X-ENDLIST`, once.
 *
 * The writer never does (`omit_endlist`): a publisher going away is not the
 * end of the game. This is, at the end of a stream and past the reconnect
 * grace. A playlist without it keeps every player waiting for a segment that
 * is never coming, and the video is unseekable to its own end.
 */
async function closePlaylist(
  mediaRoot: string,
  videoId: string,
  log: (message: string) => void,
  /**
   * Whether the publisher is still away. Asked again at the last moment,
   * when it may have come back while the playlist was being read.
   */
  stillAway: () => boolean = () => true
): Promise<void> {
  const dir = liveVideoDir(mediaRoot, videoId)
  const path = join(dir, LIVE_PLAYLIST_NAME)
  let playlist: string
  try {
    playlist = await readFile(path, 'utf8')
  } catch {
    return
  }
  // The last writer's segments, when one went down with this process. Placed
  // and listed with nothing awaited after the look, as the end is below.
  if (stillAway()) {
    const heldBack = absorbLastWriter(dir)
    if (heldBack != null) log(`live: ${videoId}: ${heldBack}`)
  }
  if (playlist.includes('#EXT-X-ENDLIST')) return
  // The last look, the read and the write happen together, with nothing
  // awaited between them. A publisher coming back reopens the playlist the
  // same way (`reopenPlaylist`), so it either came back before this, which
  // the look sees, or comes back after, and finds an `ENDLIST` to take off.
  // An awaited write here could land after the new writer had started
  // appending, and put the `ENDLIST` back under it.
  if (!stillAway()) return
  try {
    playlist = readFileSync(path, 'utf8')
  } catch {
    return
  }
  if (playlist.includes('#EXT-X-ENDLIST')) return
  const ended = playlist.endsWith('\n')
    ? `${playlist}#EXT-X-ENDLIST\n`
    : `${playlist}\n#EXT-X-ENDLIST\n`
  writeFileSync(path, ended)
}
