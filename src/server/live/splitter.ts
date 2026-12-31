import type { ChildProcess } from 'child_process'
import { spawn } from 'child_process'
import type { FSWatcher } from 'fs'
import {
  existsSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  watch,
  writeFileSync
} from 'fs'
import type { Server } from 'net'

import { STREAM_REFUSAL_PREFIXES } from '../../common/api'
import { codecsFromInit } from '../media/codecString'
import { KEEP_STREAM_TIMES } from '../media/ffmpeg'
import { segmentPictureSec } from '../media/trackStarts'
import {
  avcHeaderOf,
  type CodecFamily,
  configurationOfInit,
  type DecoderConfiguration,
  headerConfiguration,
  type HeardPublish,
  hevcHeaderOf,
  publishDiffers,
  silenceFor,
  type SilentSound,
  soundHeaderOf
} from './decoderConfig'
import {
  type AvcFormat,
  avcFormatOf,
  formatRefusal,
  type PictureSize,
  pictureSizeOf,
  sizeName,
  sizeRefusal
} from './pictureSize'
import { playlistTail, type PlaylistView } from './playlistTail'
import {
  FIRST_INIT,
  firstProgramDateMs,
  type FrameWall,
  listedSegments,
  listedTimelineEndSec,
  ownInitName,
  placedBelowOnDisk,
  readFrameWall,
  readLeadingBoxesSync,
  recordPlacedBelow,
  recoverUnstampedSegments,
  segmentName,
  segmentNumber,
  segmentsFrom,
  stampNewSegments,
  timelineStartSec,
  writeStamped
} from './segmentClock'
import { type JumpDetector, jumpDetector } from './timestampJump'

/**
 * The RTMP ingest, and the split.
 *
 * One stream arrives — from TS Director, or from anything else that was given
 * the URL — and goes into TeamStation's own HLS on this machine, and on to any
 * further RTMP destination it is given. Every leg is `-c copy`, so nothing is
 * ever re-encoded and whatever the Director sent is what everybody receives.
 * The one thing ever encoded is silence, for a publish with no sound, so that
 * a recording always has a sound track (`silenceFor`).
 *
 * The process handling here is the splitter TeamStation 1.0 has been running
 * for a year (`src/server/rtmp/splitter.ts` at 25f9496e), brought across deliberately
 * unchanged in the parts that look strange. Every one of them is a production
 * failure that was paid for once: ffmpeg children Node reports as exited while
 * the OS still has them, publishers whose TCP peer died without a FIN so the
 * server never learned the stream was gone, SIGTERM ignored during a blocking
 * write. Tidying those away re-buys the bugs.
 *
 * What is new here is authentication and the HLS leg. The ingest never asks
 * the database anything: the controller hands it the keys that are allowed to
 * publish right now, and it tells the controller what happened. A publish with
 * a key it was not given is closed on arrival.
 */

/** A session as node-media-server hands it to us. */
interface NmsSession {
  id: string
  streamApp?: string
  streamName?: string
  streamPath?: string
  inBytes?: number
  isPublisher?: boolean
  /**
   * What the publisher said it is sending, from the stream's metadata. Not
   * known when the publish starts, since it arrives a moment later, and only a
   * word ahead of the sequence header that shows it (`judge`).
   *
   * A number is a classic FLV codec id (7 is H.264, 12 is HEVC); enhanced RTMP
   * sends a four-character code instead.
   */
  videoCodec?: number | string
  /**
   * The sound codec its metadata names, or 0 or a blank when it says it has
   * none. A session starts at 0, and metadata leaving the field out empties it.
   */
  audioCodec?: number | string
  // RtmpSession.close() ends the underlying TCP socket, which (when the socket
  // is healthy) cascades through onClose -> broadcast.donePublish -> our
  // donePublish handler, releasing the "already has a publisher" lock.
  close?: () => void
  // The raw net.Socket, for the case where close() is a no-op because the
  // socket is already half-closed and only destroy() makes Node fire close.
  socket?: { destroy?: () => void }
  // The BroadcastServer node-media-server attaches to a publishing session.
  // Calling donePublish on it releases the publisher lock even when the
  // socket-close path never fires. Idempotent: it checks the session first.
  //
  // `subscribers` are the sessions reading this stream, which here are our own
  // ffmpeg children and nothing else — viewers watch the HLS, not the RTMP.
  broadcast?: NmsBroadcast
}

/** A packet of the publish, as node-media-server passes it on (`AVPacket`). */
interface NmsPacket {
  /**
   * 0 the audio header, 1 audio, 2 the video header, 3 a video keyframe, 4
   * any other video, 5 metadata.
   */
  flags: number
  /** Milliseconds, on the publisher's clock. */
  dts: number
  /** When the picture is shown, on the same clock. */
  pts?: number
  /**
   * What a video packet says it carries, read as `videoCodec` is. Nought when
   * node-media-server could not read it.
   */
  codec_id?: number
  /** The FLV tag's body, and whatever follows it in the server's buffer. */
  data?: Buffer
  /** How much of `data` is this packet's. */
  size?: number
}

/**
 * node-media-server's `BroadcastServer`: one per stream path, kept for the
 * life of the process, so a reconnect on the same key is handed the same one.
 */
interface NmsBroadcast {
  /** The session publishing now, as node-media-server keeps it: null for none. */
  publisher?: NmsSession | null
  donePublish?: (session: NmsSession) => void
  broadcastMessage?: (packet: NmsPacket) => void
  /**
   * The sessions reading this stream, which here are our own FFmpeg children
   * and nothing else: viewers watch the HLS, not the RTMP. The HLS writer
   * says so in its address (`?writer=hls`).
   */
  subscribers?: Map<
    string,
    { close?: () => void; streamQuery?: Record<string, unknown> }
  >
  /** What a new reader is sent first: everything since the last keyframe. */
  flvGopCache?: { clear: () => void } | null
  rtmpGopCache?: { clear: () => void } | null
}
/** One of node-media-server's own listening sockets. */
type NmsListener = Pick<
  Server,
  'once' | 'off' | 'close' | 'listening' | 'address'
>
interface NmsInstance {
  on: (event: string, listener: (session: NmsSession) => void) => void
  run: () => void
  rtmpServer?: { tcpServer?: NmsListener; tlsServer?: NmsListener }
}
type NmsCtor = new (config: Record<string, unknown>) => NmsInstance

export type OutputState =
  'idle' | 'connecting' | 'connected' | 'error' | 'stopped'

export interface OutputStatus {
  /** `hls` writes this machine's own copy; `rtmp` pushes somebody else's. */
  kind: 'hls' | 'rtmp'
  /** The destination, with any stream key removed. Safe to show and to log. */
  label: string
  state: OutputState
  lastError?: string
  bytesWritten: number
  bytesPerSecond: number
  /**
   * How much video this output has written, in seconds.
   *
   * The measure that means something for the HLS leg, which writes a file per
   * segment and so has no single size — ffmpeg reports `total_size=N/A` for it.
   * "Three minutes and forty-one seconds recorded" is what an operator wanted
   * to know from the byte counter anyway.
   */
  recordedSec?: number
  restartCount: number
}

export interface IngressStatus {
  /** Last observed incoming byte, independent of connection state. */
  lastReceivedAt?: number | null
  publishing: boolean
  receivingPackets: boolean
  bytesReceived: number
  bytesPerSecond: number
}

export interface LiveStatus {
  liveStreamId: string
  ingress: IngressStatus
  outputs: OutputStatus[]
}

/** What the ingest is told to do with one key. */
export interface LiveSpec {
  liveStreamId: string
  /** Where the HLS goes. The directory is created before the stream starts. */
  hlsDir: string
  /** Onward RTMP destinations, keys and all. Never logged, never shown. */
  destinations: string[]
  /**
   * The video's `start_at`, in milliseconds: the moment its timeline's zero
   * stands for, which a returning publish's frame wall clocks are measured
   * from. Absent until the video has a start.
   */
  videoStartMs?: number
}

export type LiveEvent =
  | {
      type: 'publishStarted'
      key: string
      liveStreamId: string
      /**
       * The sample-entry tag the writer gives the recording (`writerTag`),
       * which the live video row is given at once: a recording keeps the
       * codec it began with, so the tag never changes under a live row.
       */
      codecTag: VideoTag
    }
  | {
      type: 'publishEnded'
      key: string
      liveStreamId: string
      reason: string
    }
  | { type: 'rejected'; key: string; reason: string }
  /**
   * A first writer's frame wall clocks say when the picture at its
   * timeline's zero was captured, on the server's clock: where the video
   * starts.
   */
  | {
      type: 'publisherPlaced'
      key: string
      liveStreamId: string
      startedAt: Date
    }
  | { type: 'status'; key: string; status: LiveStatus }

export interface IngestConfig {
  ffmpegPath: string
  bindHost: string
  port: number
  app: string
  segmentSeconds: number
  onEvent: (event: LiveEvent) => void
  log: (message: string) => void
  /**
   * Looks a key up that the ingest has not been told about.
   *
   * The keys it holds are refreshed on a timer, so a stream created seconds
   * ago is not in that set yet — and somebody who has just been handed a URL
   * is exactly the person about to use it. Rather than refuse them and make
   * them try again, the ingest asks once. `undefined` means the key is not
   * one of ours; a **string** means it is, and this publish is still refused,
   * for the reason the string gives.
   */
  resolve?: (key: string) => Promise<LiveSpec | string | undefined>
}

interface OutputRuntime {
  kind: 'hls' | 'rtmp'
  /** The full ffmpeg target: an RTMP URL with its key, or a playlist path. */
  target: string
  label: string
  state: OutputState
  lastError?: string
  bytesWritten: number
  bytesPerSecond: number
  bytesAtLastTick: number
  recordedSec?: number
  restartCount: number
  /** When the current child started, for judging whether it settled. */
  startedAt?: number
  /** The child this runtime currently considers its own. */
  child?: ChildProcess
  /**
   * Every child spawned for this output that is not OS-confirmed dead.
   *
   * Node cannot be fully trusted to fire `exit` only when the process is
   * really gone: a SIGCHLD reap race has been observed to report an exit for
   * an ffmpeg that was still running and still pushing to a destination. Every
   * child stays here until the sampler sees its PID disappear, so a stop can
   * reliably signal the survivors.
   */
  spawned: Set<ChildProcess>
  restartTimer?: NodeJS.Timeout
  /** ffmpeg can ignore SIGTERM during a blocking write, so a SIGKILL follows. */
  killEscalationTimer?: NodeJS.Timeout
  /**
   * Retired. A restart timer or an in-flight exit handler from an earlier
   * generation still holds this object, and must not spawn anything.
   */
  released: boolean
  /**
   * Where an HLS writer continuing a recording carries on from: the number
   * of its first segment, and how many seconds of video the recording
   * already holds.
   */
  continuation?: Continuation
  hlsRestarted?: boolean
  /**
   * Finishing of its own accord rather than being killed.
   *
   * When the publisher goes, the HLS writer is left alone for a moment: it
   * sees the end of the stream and flushes the segment it was part way
   * through. Killing it there costs the last few seconds of every recording —
   * the whole point being that the video runs as long as the game did.
   *
   * It does **not** close the playlist (`omit_endlist`). A publisher that has
   * gone is usually back within seconds, and every player that reads an
   * `EXT-X-ENDLIST` takes the game to be over and stops asking for more, for
   * good. The controller closes the playlist when the stream really has
   * finished: its publisher stayed away past `RECONNECT_GRACE_MS`, or
   * somebody ended it.
   */
  draining?: boolean
  drainTimer?: NodeJS.Timeout
  /** The publisher came back while the last writer was still finishing. */
  pendingRespawn?: boolean
  /**
   * Cut at a jump in the publish (`cutAtJump`): the next writer starts at the
   * next keyframe, and nothing else starts one meanwhile.
   */
  respawnAtKeyframe?: boolean
  /**
   * Since when a writer has waited to hear what the publish is, in
   * milliseconds (`mustKnowPublish`). The publish saying so starts it.
   */
  awaitingCodecSince?: number
  /** The segment number that wait was for. */
  awaitingNext?: number
  /**
   * Since when that writer, its publish accepted, has waited for the first
   * picture. `CONFIGURATION_WAIT_MS` counts from here, not from the connection,
   * so a publish slow to show its sequence header still gets to show the rest.
   */
  awaitingHeadersSince?: number
  /**
   * Whether that writer follows a part with no sound track, read once for the
   * wait: packets ask many times a second (`soundMayFollow`).
   */
  followsNoSound?: boolean
  /**
   * The init segment of a writer that cannot share `init.mp4`, or undefined
   * for one that can: see `absorbWriterPlaylist`.
   */
  ownInit?: string
  /**
   * The file FFmpeg writes this writer's init segment to when it is not
   * `init.mp4`: `ownInit` for a writer with one of its own, `WRITER_INIT_NAME`
   * for one continuing a recording with its init segment. Such a writer lists
   * its segments in a playlist of its own, which the ingest carries onto the
   * recording's.
   */
  writerInit?: string
  /** What this writer adds as a sound track, for a publish with none. */
  silence?: SilentSound
  /** This writer leaves out sound, on an older recording that has none. */
  pictureOnly?: boolean
  /** A start is reading the playlist before its ffmpeg exists. */
  preparing?: boolean
  /** Another start arrived while that read was in progress. */
  spawnAgain?: boolean
  /**
   * How many times this output has been stopped. A start that is still
   * reading the playlist samples it and does not spawn once it has moved:
   * the stop ran while there was no process yet to kill.
   */
  stopGeneration: number
  /** Moves segments this writer has closed onto the programme clock. */
  stampSegments?: () => void
  /** Where the current writer's segments go; see `WriterPlacement`. */
  placement?: WriterPlacement
  /** The codec of the publish that `child` was started on. */
  writes?: CodecFamily
  /** First number owned by the writer being prepared or currently running. */
  firstSegmentNumber?: number
  /** What `finalSegments` last answered, and what that answer rested on. */
  finalRead?: FinalRead
  /** Stops watching for those segments, after moving the last one. */
  stopStamp?: () => void
}

/**
 * Where one writer's segments go on the video's timeline, from the wall clock
 * its pictures carry (`FrameWall`, the wall-clock SEI on every frame).
 *
 * The wall anchors (`wallAnchors.ts`) map the playlist's time to the wall
 * clock for the scoreboard, but take the playlist as written: where a return's
 * segments sit on the video's timeline, the hole for the absence, and where
 * the video starts are decided here, and the multi-camera view lines a game's
 * angles up by that start and that timeline.
 *
 * A first writer, on an empty playlist, says where the video starts, from the
 * first segment whose pictures carry one. A writer continuing a playlist — a
 * publisher that came back, or this server restarted — goes where its pictures
 * were captured. The wall clock trails the capture by the publisher's picture
 * queue, the network and the writer's own start, which put every return
 * earlier than the first publish and than the publisher's recording.
 *
 * A continuing writer is placed once, by the first of its closed segments
 * anyone looks at, before any of them is stamped or listed: a player may have
 * fetched whatever is listed, so a segment never moves after that. With no
 * usable clock in that look it goes by the server's wall clock, for the rest
 * of the publish.
 *
 * A first publisher that sends none on the server's clock, an older build or
 * one that has not measured that clock, is placed by the time it reports
 * (`placeByPublisher`). Its clocks are looked for until `FRAME_WALL_WAIT_MS`
 * after the writer started.
 */
interface WriterPlacement {
  /** When the writer started, in milliseconds. */
  startedAt: number
  /** The init segment its segments are read with. */
  init: string
  /** Continuing a playlist, rather than starting one. */
  continuing: boolean
  /** The end of the timeline already listed. A continuation never starts before it. */
  floorSec: number
  /**
   * Where this writer's segments are stamped: the wall clock's estimate until
   * the placement is settled, and fixed from then on. Nought for a first writer.
   */
  offsetSec: number
  /** Where the wall clock puts them. */
  wallClockSec: number
  /** Placed, or no longer looking. Nothing of a continuation is stamped before. */
  settled: boolean
  /**
   * The segments read, while it was not settled, without a wall clock to
   * place it by. None is read for one again.
   */
  clockless: Set<string>
  /** One of those had a wall clock, only not a usable one. */
  clocked: boolean
  /** The segments this writer has stamped, all at `offsetSec`. */
  stamped: Set<string>
}

/**
 * The playlist's size and modification time when `finalSegments` last read
 * it, the writer and placement it judged by, and its answer. While none of
 * them has changed the answer stands, and the playlist is not read again.
 */
interface FinalRead {
  size: number
  mtimeMs: number
  first: number
  placement: WriterPlacement | undefined
  /** `placement.stamped` only grows, so its size says whether it changed. */
  stamped: number
  names: FinalPieces
}

interface IngressRuntime {
  lastReceivedAt: number | null
  /** Separate from rate sampling so status reads cannot consume its delta. */
  bytesObserved: number
  publishing: boolean
  /**
   * The path the publisher actually used, which is not always the canonical
   * one: software that asks for a server and a key in two boxes sends the
   * whole address as the app, with no stream name at all. The readers have to
   * subscribe to the same path or they sit waiting for a stream that is being
   * published under a different name.
   */
  path?: string
  receivingPackets: boolean
  bytesReceived: number
  bytesPerSecond: number
  bytesAtLastTick: number
  session?: NmsSession
  /**
   * The publish now on this key has shown it may be recorded (`judge`), and the
   * controller has heard of it. Until then it is only somebody connected:
   * nothing is said of it, because a publish the ingest goes on to refuse was
   * never a publish.
   */
  accepted?: boolean
  /**
   * The codec of the recording the publish would join, as last read off the
   * disk (`readRecording`), and once the publish is accepted, its own.
   * Undefined for a recording with nothing in it, or none that can be read.
   */
  recording?: CodecFamily
  /**
   * Consecutive one-second ticks of "publishing, but no bytes". At
   * STALE_INGRESS_TICKS the publisher is taken to be a corpse whose socket
   * never closed, and it is cleared by force — otherwise every reconnect is
   * refused with "already has a publisher" until somebody restarts the server.
   */
  zeroByteTicks: number
}

interface LiveEntry {
  key: string
  liveStreamId: string
  hlsDir: string
  destinations: string[]
  videoStartMs?: number
  ingress: IngressRuntime
  outputs: OutputRuntime[]
}

/**
 * What the live playlist is called.
 *
 * `master.m3u8` because that is the name every local video is looked up by
 * (`locateVideo`), and a live stream must be playable through exactly the same
 * path as a finished one — the row's storage says `local` in both cases, and
 * the only difference is whether the playlist has ended yet.
 */
export const LIVE_PLAYLIST_NAME = 'master.m3u8'

/**
 * What a writer continuing a recording lists its segments in, beside the
 * playlist. A dot file, so it is not sent to the Space with the recording.
 */
export const WRITER_PLAYLIST_NAME = '.writer.m3u8'

/**
 * Where a writer continuing a recording with the recording's own init segment
 * has FFmpeg write that init segment. FFmpeg empties its init file as it
 * starts and fills it only when its first segment closes, seconds later, so it
 * never writes `init.mp4` of a recording that lists segments: this file is
 * renamed over `init.mp4` once it is whole (`promoteWriterInit`). A dot file,
 * and not an init segment's name (`isInitName`), so nothing publishes it.
 */
export const WRITER_INIT_NAME = '.writer-init.mp4'

const SAMPLE_INTERVAL_MS = 1000
const BACKOFF_STEPS_MS = [1000, 2000, 5000, 10000]
/** How long a writer must have run for its next failure to count as the first. */
const SETTLED_MS = 60_000

/**
 * How long a writer waits before it is started again, and what that leaves
 * the count at.
 *
 * Failures close together escalate — an ffmpeg that cannot start at all
 * should not be spawned a thousand times a minute. Failures an hour apart do
 * not: a writer that ran for a minute before it died was working, and a
 * network blip in the first over must not cost ten seconds of every
 * reconnection for the rest of a three-hour game.
 */
export function restartDelay(
  restartCount: number,
  ranForMs: number
): { delayMs: number; nextCount: number } {
  const count = ranForMs > SETTLED_MS ? 0 : restartCount
  const delayMs = BACKOFF_STEPS_MS[Math.min(count, BACKOFF_STEPS_MS.length - 1)]
  return { delayMs, nextCount: count + 1 }
}
/**
 * How long a child gets between SIGTERM and SIGKILL. Short on purpose: until
 * it is gone it may still hold the destination's stream key, and most services
 * allow one publisher per key.
 */
const SIGKILL_GRACE_MS = 3000
/** How often a child Node reported gone, but the OS still has, is looked at again. */
const PHANTOM_POLL_MS = 100
/**
 * Settles once a child's exit handling has run: its writer off the books and
 * its stamper stopped, which for a phantom exit is well after Node's `exit`.
 */
const exitHandledFor = new WeakMap<ChildProcess, Promise<void>>()
/**
 * How long the HLS writer gets to finish by itself after the stream ends.
 * Long enough to flush a segment and close the playlist, short enough that a
 * wedged one does not hold a reconnect up.
 */
const HLS_DRAIN_MS = 10_000
const STALE_INGRESS_TICKS = 30
/**
 * How long a writer on a recording, once its publish has been accepted on its
 * sequence header, H.264 or HEVC, waits for the first picture before it goes
 * ahead on an init segment of its own (`mustKnowPublish`). Everything that says
 * how the publish is configured comes ahead of that picture, within a moment of
 * the publish. What is written under the writer's own name cannot harm the
 * recording. A publish that never shows a sequence header never gets this far.
 */
export const CONFIGURATION_WAIT_MS = 3000
/**
 * How long a publish's pictures may arrive with no sequence header before it
 * is refused (`streamRefusal`). A header comes ahead of the first picture, so
 * one that has not come by now is not coming, and nothing can decode the
 * pictures without it.
 */
export const HEADER_WAIT_MS = 5000
/**
 * How long after its first picture a publish that has shown no sound has to
 * show some (`soundMayFollow`). After this it is taken to have none, and gets a
 * silent track: from the start on a first publish, in a part of its own on a
 * recording.
 *
 * Most publishers send their sound header ahead of their first picture and
 * never meet this. A phone sends it once its first AAC packet is ready, a
 * moment behind the picture. It stays under the two-second GOP those publishers
 * use, so a writer that waits it out still starts from the first picture: the
 * server replays only what has gone since the last keyframe.
 */
export const SOUND_WAIT_MS = 1000
/**
 * Silent ticks after which a publisher gives way to a new publish on its key.
 *
 * An encoder whose network dropped redials the moment it is back, while its
 * old connection, dead without a FIN, still holds the key. Waiting out
 * STALE_INGRESS_TICKS for that corpse kept a phone off the air for half a
 * minute after a twenty-second cut. A publisher that has sent nothing for
 * this long is not the stream any more, so the newcomer replaces it at once;
 * one still sending keeps the key, and the newcomer is refused as before.
 */
const TAKEOVER_SILENT_TICKS = 2

const entries = new Map<string, LiveEntry>()
let config: IngestConfig | undefined
let nmsInstance: NmsInstance | undefined
let pollTimer: NodeJS.Timeout | undefined
/**
 * node-media-server keeps its event listeners on a module-wide emitter, not
 * on the instance: what a start adds outlives the instance, and a second start
 * in one process would hear every publish twice. A stop takes them off again.
 */
let publishEmitter:
  | { off: (event: string, listener: (session: NmsSession) => void) => void }
  | undefined
/**
 * How the RTMP listener's bind went: `undefined` until it has said, then
 * `true`, or the error it failed with. Replaced on every start.
 */
let bound: Promise<true | Error> | undefined

/**
 * A publish path segment we are willing to look up.
 *
 * Nothing but our own key alphabet gets through, because the value ends up in
 * an ffmpeg argument and in a file path.
 */
export function isPublishableKey(value: string | undefined): value is string {
  return value != null && /^[A-Za-z0-9_-]{8,128}$/.test(value)
}

/** An RTMP URL with its key replaced, for logs and for anything on a screen. */
export function hideKey(url: string): string {
  const at = url.lastIndexOf('/')
  if (at < 0) return url
  return `${url.slice(0, at + 1)}…`
}

function requireConfig(): IngestConfig {
  if (config == null) throw new Error('The live ingest is not configured')
  return config
}

export function configureIngest(next: IngestConfig): void {
  config = next
}

function makeIngress(): IngressRuntime {
  return {
    lastReceivedAt: null,
    bytesObserved: 0,
    publishing: false,
    receivingPackets: false,
    bytesReceived: 0,
    bytesPerSecond: 0,
    bytesAtLastTick: 0,
    zeroByteTicks: 0
  }
}

function makeOutput(
  kind: 'hls' | 'rtmp',
  target: string,
  label: string
): OutputRuntime {
  return {
    kind,
    target,
    label,
    state: 'idle',
    bytesWritten: 0,
    bytesPerSecond: 0,
    bytesAtLastTick: 0,
    restartCount: 0,
    spawned: new Set<ChildProcess>(),
    released: false,
    stopGeneration: 0
  }
}

function outputsFor(spec: LiveSpec): OutputRuntime[] {
  const outputs = [
    makeOutput('hls', `${spec.hlsDir}/${LIVE_PLAYLIST_NAME}`, 'TeamStation')
  ]
  for (const url of spec.destinations) {
    outputs.push(makeOutput('rtmp', url, hideKey(url)))
  }
  return outputs
}

function isPidAlive(pid: number | undefined): boolean {
  if (pid == null || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/**
 * Signals a PID directly rather than through the ChildProcess wrapper, which
 * sets an internal `killed` flag after the first call and may then refuse to
 * signal a process that is demonstrably still alive.
 */
function killByPid(pid: number | undefined, signal: NodeJS.Signals): void {
  if (pid == null || pid <= 0) return
  try {
    process.kill(pid, signal)
  } catch {
    // Already gone, which is the outcome we wanted.
  }
}

/**
 * Observe even between sampler ticks, before deciding whether a key expires.
 * Only an accepted publish counts: until its sequence header has shown it may
 * be recorded, its bytes may be the handshake or a refused stream's, and they
 * count once it is accepted.
 */
function observeReceivedBytes(ingress: IngressRuntime): void {
  if (ingress.session == null || ingress.accepted !== true) return
  const bytes = ingress.session.inBytes ?? 0
  if (bytes > ingress.bytesObserved) ingress.lastReceivedAt = Date.now()
  ingress.bytesObserved = bytes
}

function toStatus(entry: LiveEntry): LiveStatus {
  observeReceivedBytes(entry.ingress)
  return {
    liveStreamId: entry.liveStreamId,
    ingress: {
      lastReceivedAt: entry.ingress.lastReceivedAt,
      publishing: entry.ingress.publishing,
      receivingPackets: entry.ingress.receivingPackets,
      bytesReceived: entry.ingress.bytesReceived,
      bytesPerSecond: entry.ingress.bytesPerSecond
    },
    outputs: entry.outputs.map(output => ({
      kind: output.kind,
      label: output.label,
      state: output.state,
      lastError: output.lastError,
      bytesWritten: output.bytesWritten,
      bytesPerSecond: output.bytesPerSecond,
      recordedSec: output.recordedSec,
      restartCount: output.restartCount
    }))
  }
}

function report(entry: LiveEntry): void {
  if (entry.ingress.publishing && entry.ingress.accepted !== true) return
  requireConfig().onEvent({
    type: 'status',
    key: entry.key,
    status: toStatus(entry)
  })
}

/**
 * Public surface ------------------------------------------------------------
 */

/**
 * Allows a key to publish, and says where its stream goes.
 *
 * Called again for the same key whenever the game's destinations change —
 * an onward destination switched on or off mid-game is exactly this — and then
 * the outputs are **reconciled** rather than replaced: an output whose target
 * is still wanted is left running, one that is no longer wanted is retired,
 * and one that is new is started. Replacing them all cost seconds of the
 * recording and a discontinuity in its playlist every time somebody touched
 * an onward switch, which is not what that switch is about.
 *
 * Retiring is still the only way an unwanted output ends: `released` is what
 * stops a restart timer from an old generation coming back later and pushing
 * to a destination that was turned off.
 */
export function setLive(key: string, spec: LiveSpec): void {
  if (!isPublishableKey(key)) throw new Error('Not a publishable key')
  let entry = entries.get(key)
  if (entry == null) {
    entry = {
      key,
      liveStreamId: spec.liveStreamId,
      hlsDir: spec.hlsDir,
      destinations: [...spec.destinations],
      ingress: makeIngress(),
      outputs: []
    }
    entries.set(key, entry)
  }
  entry.videoStartMs = spec.videoStartMs
  const unchanged =
    entry.outputs.length > 0 &&
    entry.hlsDir === spec.hlsDir &&
    entry.destinations.length === spec.destinations.length &&
    entry.destinations.every((url, at) => url === spec.destinations[at])
  if (unchanged) return

  entry.liveStreamId = spec.liveStreamId
  entry.hlsDir = spec.hlsDir
  entry.destinations = [...spec.destinations]

  const wanted = outputsFor(spec)
  const keep: OutputRuntime[] = []
  for (const output of entry.outputs) {
    const still = wanted.some(
      next => next.kind === output.kind && next.target === output.target
    )
    if (still) {
      keep.push(output)
      continue
    }
    output.released = true
    stopOutput(output)
    requireConfig().log(
      `[live:${entry.liveStreamId}] ${output.label} retired (reconfigured)`
    )
  }

  const fresh = wanted.filter(
    next =>
      !keep.some(held => held.kind === next.kind && held.target === next.target)
  )
  entry.outputs = [...keep, ...fresh]
  if (entry.ingress.publishing) {
    for (const output of fresh) spawnOutput(entry, output)
  }
  report(entry)
}

/**
 * Takes a key away: nothing more may publish with it, and anything publishing
 * now is disconnected. The window closing, a rotation and a revocation all
 * land here.
 */
export function clearLive(key: string, reason: string): void {
  const entry = entries.get(key)
  if (entry == null) return
  const wasPublishing = entry.ingress.publishing
  if (entry.ingress.publishing || entry.ingress.session != null) {
    forceCloseIngress(entry, reason)
  }
  releaseOutputs(entry, reason)
  entries.delete(key)
  report(entry)
  // Somebody was publishing and now is not, and nothing else will say so: the
  // session was closed from this side, so the server's own done-publish hook
  // has nothing left to match it against. Without this the row goes on saying
  // `publishing` about a stream that was cut off — which is what a rotation
  // and a revocation both are.
  if (wasPublishing) {
    requireConfig().onEvent({
      type: 'publishEnded',
      key,
      liveStreamId: entry.liveStreamId,
      reason
    })
  }
}

/**
 * `clearLive`, and then waits for the key's ffmpeg children to be gone.
 *
 * A writer told to stop flushes the segment it was part way through and
 * writes its playlist one last time on the way out, so whatever closes the
 * playlist after this — the end of a game — must not run until it has: the
 * writer's last word would land on top of the close.
 *
 * It waits for each child's exit handling, not Node's `exit` event: after a
 * phantom exit that event has long gone while the writer's stamper has yet to
 * stamp its last segment. Bounded by the SIGKILL that follows a writer
 * ignoring the SIGTERM.
 */
export async function clearLiveSettled(
  key: string,
  reason: string
): Promise<void> {
  const children = childrenOf(entries.get(key))
  clearLive(key, reason)
  await exitsHandled(children)
}

/**
 * Everything of a key's that may still be running. A child leaves `spawned`
 * when its exit handling runs. The sampler may drop a phantom whose PID has
 * gone before the poll finishes its exit, but the output still holds it as its
 * writer until then.
 */
function childrenOf(entry: LiveEntry | undefined): Set<ChildProcess> {
  return new Set(
    entry == null
      ? []
      : entry.outputs.flatMap(output =>
          output.child == null
            ? [...output.spawned]
            : [...output.spawned, output.child]
        )
  )
}

async function exitsHandled(children: Set<ChildProcess>): Promise<void> {
  // A child that never got a process has no exit to wait for.
  const exited = [...children].flatMap(child => {
    const handled = child.pid == null ? undefined : exitHandledFor.get(child)
    return handled == null ? [] : [handled]
  })
  if (exited.length === 0) return
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([
    Promise.all(exited),
    new Promise<void>(resolve => {
      timer = setTimeout(resolve, SIGKILL_GRACE_MS + 1000)
    })
  ])
  clearTimeout(timer)
}

export function statusFor(key: string): LiveStatus | undefined {
  const entry = entries.get(key)
  return entry == null ? undefined : toStatus(entry)
}

export function liveKeys(): string[] {
  return [...entries.keys()]
}

/**
 * Outputs -------------------------------------------------------------------
 */

function ingressUrl(entry: LiveEntry, output: OutputRuntime): string {
  const { bindHost, port, app } = requireConfig()
  const path = entry.ingress.path ?? `${app}/${entry.key}`
  // Always the loopback, whatever the ingest binds: this child is on the same
  // machine, and reading from a public address would leave the split at the
  // mercy of the host's own firewall.
  const host = bindHost === '0.0.0.0' ? '127.0.0.1' : bindHost
  // The HLS writer says which reader it is, so a cut at a jump can end its
  // input and leave an onward destination's alone.
  const marker = output.kind === 'hls' ? '?writer=hls' : ''
  return `rtmp://${host}:${port === 0 ? ingestPort() : port}/${path}${marker}`
}

/**
 * How much sooner than a whole segment the HLS writer may cut, in seconds.
 *
 * FFmpeg cuts at the first keyframe at or after each multiple of
 * `-hls_time` from the start. Publishers key on their own clocks, and a
 * keyframe due on a four-second mark can arrive a frame early: the Director
 * iPad's measured 123.994 s against a 124 s mark. That keyframe is passed over
 * and the segment runs on to the next one, six seconds in all — and FFmpeg
 * then raises the playlist's `EXT-X-TARGETDURATION` from 4 to 6 in the middle
 * of the game, which an HLS playlist must never do. Asking for 3.95 s cuts on
 * the early keyframe. Re-cut from a real game's own segments: the target
 * stayed 4 and three segments in 121 came out at two seconds instead of one
 * at six.
 */
export const SPLIT_EARLY_SEC = 0.05

/** The `-hls_time` handed to FFmpeg for a segment length. */
export function splitSeconds(segmentSeconds: number): number {
  return Math.max(1, segmentSeconds - SPLIT_EARLY_SEC)
}

function argsFor(entry: LiveEntry, output: OutputRuntime): string[] {
  const base = [
    '-hide_banner',
    '-loglevel',
    'info',
    // How many bytes have actually gone out, read from ffmpeg's own
    // machine-readable progress rather than from the line it draws for a
    // person. That line is not printed at all when stderr is a pipe in newer
    // builds, which is why an output that was working reported nought bytes a
    // second for ever. `total_size` has meant the same thing for a decade.
    '-progress',
    'pipe:1',
    '-stats_period',
    '1',
    '-i',
    ingressUrl(entry, output)
  ]
  if (output.kind === 'rtmp') {
    return [
      ...base,
      '-c',
      'copy',
      '-f',
      'flv',
      '-reconnect',
      '1',
      '-reconnect_streamed',
      '1',
      '-reconnect_delay_max',
      '10',
      output.target
    ]
  }

  // The HLS leg. `temp_file` so a half-written segment is never served,
  // `program_date_time` so every segment says when it was written, and
  // `omit_endlist` because the end of a game is the controller's to declare,
  // not the end of one connection's (see `draining`).
  //
  // A writer continuing a recording that lists segments writes a playlist and
  // an init segment of its own (`writerInit`), and the ingest carries its
  // segments across (`absorbWriterPlaylist`), behind an
  // `EXT-X-DISCONTINUITY`: the publisher's encoder started again, and a player
  // told so resets its decoder instead of decoding across the gap. FFmpeg
  // empties the init file it is given as it starts and writes it only when its
  // first segment closes, so it is never given `init.mp4` of a recording that
  // lists segments: a crash, an End or an upload in those seconds would find
  // the recording's init segment empty.
  //
  // A restart onto a playlist that lists nothing adds `append_list`, so the
  // stream continues the playlist it already has rather than starting a new
  // one, which also marks the join with an `EXT-X-DISCONTINUITY`.
  // `discont_start` is left off, because on top of that it writes another one
  // above the first segment on each restart, which changes the playlist above
  // segments a player already has, and an `EVENT` playlist may only grow at
  // the end.
  //
  // Two numbers make the continuation a player that kept the playlist can
  // follow:
  //
  // - `-start_number`. A writer with a playlist of its own gets the next free
  //   number, and its segments are named from it. An `append_list` writer
  //   gets the playlist's own first sequence number, not the next free one:
  //   FFmpeg writes `EXT-X-MEDIA-SEQUENCE` from it and names the new segments
  //   after it plus the segments already listed. Handing that writer the next
  //   free number renumbered every segment already in the playlist, and a
  //   player that held it took them for new ones and played the start of the
  //   game again after the break.
  // - The continuation offset is where the new segments sit on the wall clock,
  //   measured from the playlist's first program date time. That is the
  //   length of the media already listed, plus the time since the last
  //   segment's program date time. The absence is a hole: no pictures, and
  //   the last frame is not stretched across it. A return with no measurable
  //   absence keeps the offset at the end of the media, so an immediate
  //   restart does not invent a hole. A playlist with no program date time
  //   keeps the sum of its durations. The offset is applied to each new
  //   segment after ffmpeg closes it. Asking the muxer to apply it rewrites
  //   the init segment and moves the parts already listed onto the new time.
  //
  // A writer with an init segment of its own writes a playlist of its own for
  // one more reason: FFmpeg's `append_list` keeps one `EXT-X-MAP`, naming the
  // writer's init segment, at the head of everything it found listed, and on
  // the game's own playlist that would hand every earlier segment the wrong
  // init segment.
  const flags = [
    'independent_segments',
    'temp_file',
    'program_date_time',
    'omit_endlist'
  ]
  const restart = output.hlsRestarted === true
  if (restart) flags.push('append_list')
  const directory = output.target.slice(
    0,
    output.target.length - LIVE_PLAYLIST_NAME.length - 1
  )
  const writerInit = output.writerInit
  const silence = output.silence
  return [
    ...base,
    // The silence runs for ever, and `-shortest` ends it with the picture. It
    // starts at 0: the encoder's priming frame would otherwise start it early,
    // and the muxer would move the picture late to make room.
    ...(silence == null
      ? ['-c', 'copy', ...(output.pictureOnly === true ? ['-an'] : [])]
      : [
          '-f',
          'lavfi',
          '-i',
          `anullsrc=r=${String(silence.sampleRate)}:cl=${silence.channelLayout}`,
          '-map',
          '0:v',
          '-map',
          '1:a',
          '-c:v',
          'copy',
          '-c:a',
          'aac',
          '-bsf:a',
          'setts=ts=TS-STARTPTS',
          '-shortest'
        ]),
    // Safari refuses HEVC tagged `hev1`, which is what a copy from RTMP is
    // tagged by default, so an HEVC track here is tagged `hvc1`, and an H.264
    // one `avc1`.
    '-tag:v',
    writerTag(entry),
    '-f',
    'hls',
    '-hls_time',
    String(splitSeconds(requireConfig().segmentSeconds)),
    '-hls_playlist_type',
    'event',
    '-hls_segment_type',
    'fmp4',
    '-hls_fmp4_init_filename',
    writerInit ?? FIRST_INIT,
    // A sound track that starts after the picture keeps its RTMP time rather
    // than being stamped from 0 s.
    ...KEEP_STREAM_TIMES,
    '-hls_flags',
    flags.join('+'),
    '-start_number',
    String(output.continuation?.startNumber ?? 0),
    '-hls_segment_filename',
    `${directory}/seg%06d.m4s`,
    writerInit == null ? output.target : `${directory}/${WRITER_PLAYLIST_NAME}`
  ]
}

const CONNECTED_LINE_RE = /Output\s+#0,\s*(flv|hls),\s*to\s+'/
const PROGRESS_LINE_RE = /\bframe=\s*\d+/
const ERROR_LINE_RE =
  /(Connection refused|Connection timed out|No route to host|I\/O error|Server returned|Failed to update header|RTMP_Connect|TLS_send|Unknown error|HTTP error|Invalid data found|does not contain any stream)/i

/** `size=  1024KiB` and its older spellings, in bytes. */
function parseSize(token: string, unit: string): number {
  const n = parseInt(token, 10)
  if (!Number.isFinite(n)) return 0
  switch (unit.toLowerCase()) {
    case 'kb':
    case 'kib':
      return n * 1024
    case 'mb':
    case 'mib':
      return n * 1024 * 1024
    case 'gb':
    case 'gib':
      return n * 1024 * 1024 * 1024
    default:
      return n
  }
}

function spawnOutput(entry: LiveEntry, output: OutputRuntime): void {
  if (output.preparing === true) {
    output.spawnAgain = true
    return
  }
  output.preparing = true
  spawnPrepared(entry, output)
    .catch((error: unknown) => {
      requireConfig().log(
        `[live:${entry.liveStreamId}] ${output.label} failed to start: ${String(error)}`
      )
    })
    .finally(() => {
      output.preparing = false
      if (
        output.spawnAgain === true &&
        !output.released &&
        output.child == null &&
        entry.ingress.publishing
      ) {
        output.spawnAgain = false
        spawnOutput(entry, output)
      } else {
        output.spawnAgain = false
      }
    })
}

async function spawnPrepared(
  entry: LiveEntry,
  output: OutputRuntime
): Promise<void> {
  const { ffmpegPath, log } = requireConfig()
  const generation = output.stopGeneration
  // The publisher can leave, or the game can be ended, while the playlist is
  // being read. That stop finds no process, so it has to be visible here.
  const stoppedDuringRead = (): boolean =>
    output.released ||
    !entry.ingress.publishing ||
    output.stopGeneration !== generation
  if (output.restartTimer != null) {
    clearTimeout(output.restartTimer)
    output.restartTimer = undefined
  }
  if (output.released || !entry.ingress.publishing) return
  // A writer whose exit has not been handled keeps the playlist, whether or
  // not its process is still there: after a phantom exit the PID goes before
  // the poll that finishes the exit, and its stamper still holds the
  // segments it has not stamped. This start is recorded and runs when that
  // exit handling does, including after a stop the writer has not answered
  // yet. The escalation that will kill it, and the stamper, stay until this
  // start actually goes ahead. A child that never got a process has no exit
  // to wait for.
  const deferIfWriterAlive = (): boolean => {
    const child = output.child
    if (child?.pid == null) return false
    output.pendingRespawn = true
    return true
  }
  if (deferIfWriterAlive()) return

  // A writer starting where one has already been must continue that playlist,
  // not start it again. Read from the directory rather than remembered,
  // because the writer before it may have ended in any of several ways — the
  // publisher dropping, a crash, this whole process being restarted — and the
  // segments on disk are the one account of what happened that survives all
  // of them. Getting this wrong silently overwrites the first half of a game
  // with the second.
  let installStamp: (() => void) | undefined
  let wallClock = (): number => Date.now()
  if (output.kind === 'hls') {
    // The last writer is gone, so what the recording holds is settled now.
    readRecording(entry)
    if (showsItself(entry) && judge(entry)) return
    const next = nextSegmentNumber(entry.hlsDir)
    output.awaitingNext = next
    if (mustKnowPublish(entry, output, next)) {
      output.awaitingCodecSince ??= Date.now()
      return
    }
    // A wait for the codec is not an absence: this writer goes on the wall
    // clock where it would have gone had it not waited.
    const waitedMs = Date.now() - (output.awaitingCodecSince ?? Date.now())
    if (output.awaitingCodecSince != null) {
      log(
        `[live:${entry.liveStreamId}] the HLS writer waited ${String(waitedMs)} ms for the publish to say what it is`
      )
    }
    output.awaitingCodecSince = undefined
    output.awaitingHeadersSince = undefined
    output.followsNoSound = undefined
    wallClock = () => Date.now() - waitedMs
    output.firstSegmentNumber = next
    output.ownInit = undefined
    output.writerInit = undefined
    output.silence = undefined
    output.pictureOnly = undefined
    let placement: WriterPlacement | undefined
    if (next > 0) {
      output.hlsRestarted = true
      retireWriterPlaylist(entry.hlsDir, log, entry.liveStreamId)
      reopenPlaylist(entry.hlsDir)
      settleLastSegment(entry.hlsDir)
      const playlist = readPlaylist(entry.hlsDir)
      const listed = listedSegments(playlist ?? '')
      const lastInit = listed.at(-1)?.init ?? FIRST_INIT
      const held = readConfiguration(entry, lastInit)
      // A browser keeps the buffers it opened for a recording: hls.js cannot
      // go from a picture on its own to a muxed picture and sound any more
      // than the other way round. A recording made before every recording had
      // a sound track has none to carry sound on, and keeps to pictures.
      output.pictureOnly =
        listed.length > 0 && held != null && held.sound == null
      if (needsOwnInit(entry, listed.at(-1)?.init)) {
        output.ownInit = ownInitName(next)
        output.writerInit = output.ownInit
        output.hlsRestarted = false
        output.silence = silenceFor(held, heardOf(entry)?.heard ?? {})
        log(
          `[live:${entry.liveStreamId}] this publish cannot share the recording's init segment: it carries on under ${output.ownInit}${output.silence == null ? '' : ', with a silent sound track'}`
        )
      } else {
        if (listed.length === 0 || held == null) {
          output.silence = firstSilence(entry)
        }
        // A recording that lists segments keeps its init segment whole: this
        // writer's goes over it once FFmpeg has finished writing it.
        if (listed.length > 0) {
          output.writerInit = WRITER_INIT_NAME
          output.hlsRestarted = false
        }
      }
      // FFmpeg numbers a writer with a playlist of its own from here, with
      // nothing to append.
      const continueAt = (now: Date): Continuation => {
        const continuation = playlistContinuation(playlist, next, now)
        return output.writerInit == null
          ? continuation
          : { ...continuation, startNumber: next }
      }
      if (listed.length === 0) {
        // Segments on disk and none listed: whatever emptied the playlist,
        // the game before this point is about to drop out of the recording.
        log(
          `[live:${entry.liveStreamId}] playlist lists nothing but ${String(next)} segments are on disk: the recording before this will be missing`
        )
      }
      output.continuation = continueAt(new Date(wallClock()))
      const offsetSec = output.continuation.offsetSec
      // A writer with a playlist of its own always has a stamper: it is what
      // lists its segments.
      if (offsetSec > 0 || output.writerInit != null) {
        // A segment an earlier release listed before it was stamped is still
        // on the publisher's clock. Move it onto its programme date; every
        // name listed is then on that clock and stays there. This release
        // lists none before that (`absorbLastWriter`).
        await recoverUnstampedSegments(entry.hlsDir, playlist, offsetSec)
        if (stoppedDuringRead()) return
        if (deferIfWriterAlive()) return
        // The end of what is listed, read off the last segment's own stamp;
        // failing that, where a return with no absence would carry on.
        const floorSec =
          (await listedTimelineEndSec(entry.hlsDir, playlist)) ??
          playlistContinuation(playlist, next, new Date(0)).offsetSec
        if (stoppedDuringRead()) return
        if (deferIfWriterAlive()) return
        // Both reads yield, and late in a game after this server restarts
        // they take a while. The wall clock the writer starts at is now, with
        // nothing awaited between here and the spawn: measured before them,
        // a return with no frame wall clocks went early by that long.
        output.continuation = continueAt(new Date(wallClock()))
        // Never before the end of what is listed, as for a frame wall clock.
        // The program dates run behind the timeline by the first writer's
        // capture-to-start lag, so a quick return after a part its frame
        // wall clocks placed, or after a backlog sent faster than real time,
        // can date itself inside the pictures already there.
        const wallClockSec = Math.max(output.continuation.offsetSec, floorSec)
        placement = {
          startedAt: wallClock(),
          init: output.ownInit ?? FIRST_INIT,
          continuing: true,
          floorSec,
          offsetSec: wallClockSec,
          wallClockSec,
          settled: false,
          clockless: new Set<string>(),
          clocked: false,
          stamped: new Set<string>()
        }
      }
    } else {
      output.silence = firstSilence(entry)
      placement = {
        startedAt: wallClock(),
        init: FIRST_INIT,
        continuing: false,
        floorSec: 0,
        offsetSec: 0,
        wallClockSec: 0,
        settled: false,
        clockless: new Set<string>(),
        clocked: false,
        stamped: new Set<string>()
      }
    }
    if (placement != null) {
      const held = placement
      const writerInit = output.writerInit
      installStamp = () => {
        held.startedAt = wallClock()
        // Every segment on disk now is placed, or recovered above. This
        // writer's are numbered from `next` on, closed in order, so the
        // stamper looks only past the lowest one it has not handled yet:
        // it runs on every watch event and every progress line for the rest
        // of the game. Below that number, beside the playlist, is what the
        // next continuation leaves alone, in this process or the next.
        let cursor = next
        const handled = new Set<string>()
        const unhandled = (): string[] =>
          segmentsFrom(entry.hlsDir, cursor).filter(name => !handled.has(name))
        const handle = (name: string): void => {
          handled.add(name)
          const was = cursor
          while (handled.delete(segmentName(cursor))) cursor += 1
          if (held.continuing && cursor !== was) {
            recordPlacedBelow(entry.hlsDir, cursor)
          }
        }
        // One a close has listed already is passed over, never moved: a
        // revocation finishes the recording without waiting for this writer
        // to end. The close recorded a number past what it listed
        // (`absorbLastWriter`), so the playlist is read only then.
        const unlisted = (names: string[]): string[] => {
          if (writerInit == null || names.length === 0) return names
          const lowest = segmentNumber(names[0]) ?? cursor
          if (lowest >= placedBelowOnDisk(entry.hlsDir)) return names
          const listed = new Set(
            listedSegments(readPlaylist(entry.hlsDir) ?? '').map(
              segment => segment.name
            )
          )
          for (const name of names) if (listed.has(name)) handle(name)
          return names.filter(name => !listed.has(name))
        }
        recordPlacedBelow(
          entry.hlsDir,
          held.continuing ? cursor : Number.POSITIVE_INFINITY
        )
        let promoted = false
        // The writer has ended unplaced, and this look has to place it.
        let lastLook = false
        // What the last carry onto the recording saw: nothing new can be
        // listed until the cursor or the writer's playlist moves on, and the
        // carry's own write to the recording's playlist is a watch event too.
        let carried = ''
        const placed = (name: string): boolean =>
          (segmentNumber(name) ?? cursor) < cursor
        const stamp = (): void => {
          const owesInit = writerInit === WRITER_INIT_NAME && !promoted
          if (held.settled && held.offsetSec <= 0 && !owesInit) return
          // The only look at what is closed, for placing the writer and for
          // stamping: a segment stamped without its clock having been read
          // could not be moved once that was known. One that closes from
          // here on waits for the next stamp.
          const fresh = unlisted(unhandled())
          // After that look, and before any of those segments is read with
          // `init.mp4`: FFmpeg closes the init segment before its first
          // segment, so theirs is whole by now. One that still cannot be
          // renamed leaves them for the next stamp.
          if (owesInit) {
            promoted = promoteWriterInit(entry.hlsDir)
            if (
              !promoted &&
              fresh.length > 0 &&
              existsSync(`${entry.hlsDir}/${WRITER_INIT_NAME}`)
            ) {
              if (!lastLook) return
              // Not waited for any longer: they are read with it where it is.
              held.init = WRITER_INIT_NAME
            }
          }
          if (!held.settled) placeFromFrameWalls(entry, held, fresh, lastLook)
          if (held.offsetSec <= 0) {
            for (const name of fresh) handle(name)
            return
          }
          // Once stamped and listed a segment stays put, so not before that.
          if (!held.settled) return
          for (const name of stampNewSegments(
            entry.hlsDir,
            held.offsetSec,
            fresh,
            held.init
          )) {
            handle(name)
            held.stamped.add(name)
          }
          // Listed once on the programme clock, unlike FFmpeg's own: nothing
          // lists a segment of this writer's until that is done.
          if (writerInit == null) return
          const carry = `${String(cursor)} ${fileStamp(`${entry.hlsDir}/${WRITER_PLAYLIST_NAME}`)}`
          if (carry === carried) return
          // One held back by the rename is tried again on the next event.
          if (absorbWriterPlaylist(entry.hlsDir, placed)) carried = carry
          // Once this writer has a segment, its init segment was written
          // before it: gone from beside the playlist means renamed.
          if (writerInit === WRITER_INIT_NAME && !promoted && cursor > next) {
            promoted = !existsSync(`${entry.hlsDir}/${WRITER_INIT_NAME}`)
          }
        }
        let watcher: FSWatcher | undefined
        try {
          watcher = watch(entry.hlsDir, stamp)
          watcher.on('error', () => {
            // The progress lines stamp the same files.
          })
        } catch {
          watcher = undefined
        }
        output.stopStamp = () => {
          watcher?.close()
          stamp()
          // A file that could not be read or renamed left the writer
          // unplaced, or a segment unstamped, and there is no later event to
          // look again on. The close lists only what is placed, so they are
          // stamped now.
          if (!held.settled || unhandled().length > 0) {
            lastLook = true
            stamp()
          }
          // One that look could not stamp is still on the writer's own clock:
          // listed here, it would be at zero. The next writer's start places
          // it, or the close (`absorbLastWriter`).
          if (writerInit != null) absorbWriterPlaylist(entry.hlsDir, placed)
          output.stampSegments = undefined
          output.stopStamp = undefined
          output.placement = undefined
        }
        output.stampSegments = stamp
        output.placement = held
      }
    }
  }

  if (stoppedDuringRead()) return
  if (deferIfWriterAlive()) return

  // The previous writer is gone, or was never there. Its stamper flushes, and
  // the escalation queued for it must not kill the process about to start.
  output.stopStamp?.()
  installStamp?.()
  if (output.killEscalationTimer != null) {
    clearTimeout(output.killEscalationTimer)
    output.killEscalationTimer = undefined
  }
  if (output.child != null) {
    output.spawned.delete(output.child)
    output.child = undefined
  }

  const args = argsFor(entry, output)
  log(`[live:${entry.liveStreamId}] ffmpeg → ${output.label}`)
  let child: ChildProcess
  try {
    child = spawn(ffmpegPath, args, { stdio: ['ignore', 'pipe', 'pipe'] })
  } catch (error) {
    output.state = 'error'
    output.lastError = `failed to spawn ffmpeg: ${String(error)}`
    report(entry)
    return
  }
  output.child = child
  output.writes = publishFamily(entry)
  output.spawned.add(child)
  let exitHandlingRan = (): void => {}
  exitHandledFor.set(
    child,
    new Promise<void>(resolve => {
      exitHandlingRan = resolve
    })
  )
  output.state = 'connecting'
  output.startedAt = Date.now()
  output.lastError = undefined
  report(entry)

  let buffer = ''
  const onLine = (line: string): void => {
    if (line.length === 0) return
    if (
      output.state !== 'connected' &&
      (CONNECTED_LINE_RE.test(line) || PROGRESS_LINE_RE.test(line))
    ) {
      output.state = 'connected'
      output.lastError = undefined
      report(entry)
    }
    // `total_size=12345` and `out_time_us=…` from `-progress`, which is the
    // whole point of it. An HLS output answers `N/A` to the first, because it
    // writes a file per segment, and the second is what says it is advancing.
    const trimmed = line.trim()
    const progress = /^total_size=(\d+)$/.exec(trimmed)
    if (progress != null) {
      output.bytesWritten = Number.parseInt(progress[1], 10)
    }
    const written = /^out_time_us=(\d+)$/.exec(trimmed)
    if (written != null) {
      output.recordedSec = Number.parseInt(written[1], 10) / 1_000_000
    }
    if (progress != null || written != null) output.stampSegments?.()
    if ((progress != null || written != null) && output.state !== 'connected') {
      output.state = 'connected'
      output.lastError = undefined
      report(entry)
    }

    // And the human line as well, for a build that still draws one. Every
    // `size=` in it, not the first: ffmpeg overwrites that line with a
    // carriage return, so one read can hold several updates and only the last
    // is current.
    let lastSize: number | undefined
    const sizeRe = /size=\s*(\d+)([kKMG]?i?B)/g
    let match: RegExpExecArray | null
    while ((match = sizeRe.exec(line)) != null) {
      lastSize = parseSize(match[1], match[2])
    }
    if (lastSize != null && progress == null) output.bytesWritten = lastSize
    if (ERROR_LINE_RE.test(line)) {
      output.state = 'error'
      output.lastError = line.trim().slice(0, 256)
      report(entry)
    }
  }
  const onData = (chunk: Buffer): void => {
    buffer += chunk.toString('utf8')
    let at = buffer.search(/[\r\n]/)
    while (at !== -1) {
      onLine(buffer.slice(0, at))
      buffer = buffer.slice(at + 1)
      at = buffer.search(/[\r\n]/)
    }
  }
  child.stderr?.on('data', onData)
  child.stdout?.on('data', onData)

  let exitHandled = false
  child.on('exit', (code, signal) => {
    // Node has been seen to emit `exit` more than once for one child. The
    // first is canonical; the rest would double-count a restart.
    if (exitHandled) return
    exitHandled = true
    const pid = child.pid
    log(
      `[live:${entry.liveStreamId}] ffmpeg for ${output.label} exited code=${String(code)} signal=${String(signal)}`
    )

    // Node says it died; the OS says otherwise. Kill it, and finish the exit
    // once the OS agrees. Node has had its say and emits no second `exit`,
    // so the PID is watched instead. Until it goes, the writer stays on the
    // books, and a publisher that comes back waits for it rather than
    // starting a second writer on the same playlist.
    if (isPidAlive(pid)) {
      log(`[live:${entry.liveStreamId}] phantom exit pid=${String(pid)}`)
      killByPid(pid, 'SIGKILL')
      report(entry)
      const whenGone = (): void => {
        if (isPidAlive(pid)) {
          setTimeout(whenGone, PHANTOM_POLL_MS)
          return
        }
        exited(code)
      }
      whenGone()
      return
    }
    exited(code)
  })
  const exited = (code: number | null): void => {
    try {
      handleExit(code)
    } finally {
      exitHandlingRan()
    }
  }
  const handleExit = (code: number | null): void => {
    output.spawned.delete(child)
    // An older child's exit, arriving after a newer one took over. Stop
    // tracking it, but leave the state machine to the current child.
    if (output.child !== child) {
      report(entry)
      return
    }
    output.child = undefined
    output.stopStamp?.()

    if (output.draining === true) {
      output.draining = false
      if (output.drainTimer != null) {
        clearTimeout(output.drainTimer)
        output.drainTimer = undefined
      }
    }

    // The publisher came back while this writer was still alive, including
    // one a stop had already signalled. The state says stopped because that
    // is what the stop recorded. The return is what says the next part is
    // wanted, and it starts now that the playlist has one writer again.
    if (
      output.pendingRespawn === true &&
      !output.released &&
      entry.ingress.publishing
    ) {
      output.pendingRespawn = false
      spawnOutput(entry, output)
      return
    }
    output.pendingRespawn = false

    // Cut at a jump: the next writer waits for the next keyframe.
    if (output.respawnAtKeyframe === true) {
      report(entry)
      return
    }
    if (output.released || output.state === 'stopped') {
      report(entry)
      return
    }
    if (!entry.ingress.publishing) {
      output.state = 'stopped'
      report(entry)
      return
    }
    if (code !== 0 && (output.lastError == null || output.lastError === '')) {
      output.lastError = `ffmpeg exited with code ${String(code)}`
    }
    const again = restartDelay(
      output.restartCount,
      Date.now() - (output.startedAt ?? 0)
    )
    output.restartCount = again.nextCount
    output.state = 'connecting'
    report(entry)
    output.restartTimer = setTimeout(() => {
      spawnOutput(entry, output)
    }, again.delayMs)
  }
  child.on('error', error => {
    output.state = 'error'
    output.lastError = `spawn error: ${String(error)}`
    report(entry)
  })
}

/**
 * Whether the HLS writer has to wait to hear what this publish carries.
 *
 * A writer is not harmless to a recording while it decides: starting one takes
 * the playlist's end off and corrects its last line, its init segment goes over
 * `init.mp4` once written and the origin can carry that to the Space, and
 * leaving lists a part-made segment. In a codec the recording cannot hold,
 * that loses every picture already here, and only the publish's sequence header
 * says which codec it is, some moments in. So a publish that has not been
 * accepted on its header (`judge`) writes nothing, which leaves nothing to undo
 * if it is refused or this process dies first.
 *
 * In the recording's codec, a publish configured differently does the same
 * damage, and the only thing that tells them apart is its sequence headers:
 * so a writer continuing a recording waits for the publish's first picture,
 * which the picture's headers come before. That ends in `needsOwnInit`, and
 * `CONFIGURATION_WAIT_MS` bounds it. That limit bounds only this second wait: a
 * publish that never shows a codec records nothing, however long it stays. A
 * first publish has no `init.mp4` to compare with, so it waits for the first
 * picture only while it has not said whether it has sound.
 *
 * Sound is one more thing to wait for, a first publish included. Every recording
 * has a sound track, and FFmpeg writes the init segment from what reaches it, so
 * a writer has to know whether to add one, and a sound header can follow the
 * first picture: see `soundMayFollow`.
 *
 * A publish loses no pictures by it. Its metadata arrives within a
 * moment, often before the key has been looked up, and any wait ends there
 * rather than at the sampler. The server replays its headers and everything
 * since the last keyframe to a reader that joins late, which leaves out only
 * sound sent before the first keyframe, and `spawnPrepared` takes the wait off
 * the writer's wall clock.
 */
function mustKnowPublish(
  entry: LiveEntry,
  output: OutputRuntime,
  next: number
): boolean {
  if (entry.ingress.session == null) return false
  if (entry.ingress.accepted !== true) return true
  const heard = heardOf(entry)
  if (heard?.firstPictureAt != null) return soundMayFollow(entry, output, heard)
  if (next === 0 && (heard == null || soundIsKnown(heard.heard))) return false
  output.awaitingHeadersSince ??= Date.now()
  return Date.now() - output.awaitingHeadersSince < CONFIGURATION_WAIT_MS
}

/** Whether a publish has said it has sound, or that it has none. */
function soundIsKnown(heard: HeardPublish): boolean {
  return heard.soundHeader != null || heard.says?.noSound === true
}

/**
 * Whether a publish past its first picture may yet show sound. It ends as soon
 * as a sound header arrives or metadata says there is none, so a publish that
 * has shown either costs nothing, and `SOUND_WAIT_MS` bounds the rest. Metadata
 * naming sound does not end it: only the header can be compared, and some
 * publishers name sound they never send. Sound that arrives after the bound is
 * left out of this part, because its writer has started on silence. The next
 * writer on this publish uses it.
 */
function soundMayFollow(
  entry: LiveEntry,
  output: OutputRuntime,
  { heard, firstPictureAt = 0 }: PublishHeard
): boolean {
  if (soundIsKnown(heard)) return false
  if (Date.now() - firstPictureAt >= SOUND_WAIT_MS) return false
  output.followsNoSound ??= lastPartHasNoSound(entry)
  return !output.followsNoSound
}

/**
 * Whether the part a new writer would follow has no sound track. Only an older
 * recording's can: see `silenceFor`.
 */
function lastPartHasNoSound(entry: LiveEntry): boolean {
  const last = listedSegments(readPlaylist(entry.hlsDir) ?? '').at(-1)
  if (last == null) return false
  const held = readConfiguration(entry, last.init)
  return held != null && held.sound == null
}

/** The silence for a writer with no part to follow, and a publish to hear. */
function firstSilence(entry: LiveEntry): SilentSound | undefined {
  const heard = heardOf(entry)
  return heard == null ? undefined : silenceFor(undefined, heard.heard)
}

/**
 * Judges the publish on a key: refuses it, accepts it, or leaves it undecided.
 * Whether it refused.
 *
 * A publish is judged by the codec, the picture size and the colour format its
 * latest video sequence header carries, against the codec of the recording it
 * would join (`streamRefusal`), and only a header gets it accepted. Its metadata
 * is no more than an early word: naming a codec known to be another
 * (`OTHER_CODECS`) it is refused without waiting, and anything else is left for
 * the header to say.
 *
 * It is asked whenever one of those can have changed: at a packet of a publish
 * still undecided, at every sequence header unlike the last one, accepted or
 * not, as the publish gets its key, and before each of its writers starts. The
 * last two are also the only times the recording is read off the disk
 * (`readRecording`), because only a writer changes what it holds. Everything
 * else asked here is in memory, so what a publisher sends, however many
 * headers, never costs a read.
 */
function judge(entry: LiveEntry): boolean {
  const { ingress } = entry
  if (ingress.session == null || !ingress.publishing) return false
  const refusal = streamRefusal(entry)
  if (refusal != null) {
    refusePublish(entry, ingress.session, refusal)
    return true
  }
  if (ingress.accepted !== true && showsItself(entry) && !followsUnread(entry))
    acceptPublish(entry)
  return false
}

/**
 * Tells the controller of a publish, once it has shown it may be recorded.
 *
 * The publish connected a moment ago, but this is when it counts: what stamps
 * the camera as published, puts it on the air and starts its video's clock.
 * A refused publish never gets here, so there is nothing to take back and a
 * camera that only ever refused reads as never published. The recording is in
 * its codec from here on, so a header in the other one is refused.
 */
function acceptPublish(entry: LiveEntry): void {
  const { ingress } = entry
  ingress.accepted = true
  ingress.recording = publishFamily(entry)
  requireConfig().onEvent({
    type: 'publishStarted',
    key: entry.key,
    liveStreamId: entry.liveStreamId,
    codecTag: writerTag(entry)
  })
  report(entry)
}

/**
 * Turns the publish on a key away with its message. One that was being recorded
 * leaves its writer to finish the segment it was part way through, as a publish
 * that ends does.
 */
function refusePublish(
  entry: LiveEntry,
  session: NmsSession,
  refusal: string
): void {
  const { log, onEvent } = requireConfig()
  log(`[live:${entry.liveStreamId}] ${refusal}`)
  onEvent({ type: 'rejected', key: entry.key, reason: refusal })
  endSubscribers(session)
  forceCloseIngress(entry, refusal)
  stopOutputs(entry, refusal, entry.ingress.accepted === true)
  onEvent({
    type: 'publishEnded',
    key: entry.key,
    liveStreamId: entry.liveStreamId,
    reason: refusal
  })
  report(entry)
}

/**
 * Whether the publish on a key has shown what it is: a sequence header of the
 * codec its packets carry. One with no broadcast to hear has no header to wait
 * for, as in `mustKnowPublish`, and its metadata is all there is.
 */
function showsItself(entry: LiveEntry): boolean {
  const heard = heardOf(entry)
  if (heard == null) return publishFamily(entry) != null
  return heard.heard.hevcHeader != null || heard.heard.avcHeader != null
}

/**
 * Whether the writer before this publish is still finishing a recording in the
 * other codec, one that cannot be read yet: FFmpeg opens `init.mp4` empty and
 * fills it as its first segment closes, or leaves nothing. The publish is judged
 * once that writer has gone, which is when its own is started
 * (`spawnPrepared`). One in the same codec may join whichever it turns out.
 */
function followsUnread(entry: LiveEntry): boolean {
  const hls = hlsOutputOf(entry)
  return (
    entry.ingress.recording == null &&
    hls?.child?.pid != null &&
    hls.writes !== publishFamily(entry)
  )
}

/**
 * Reads the codec a recording is in off its `init.mp4`'s video sample entry, so
 * that it outlives this process. An accepted publish whose recording says
 * nothing yet keeps it to its own.
 */
function readRecording(entry: LiveEntry): void {
  const { ingress } = entry
  const own = ingress.accepted === true ? ingress.recording : undefined
  let init: Buffer
  try {
    init = readFileSync(`${entry.hlsDir}/${FIRST_INIT}`)
  } catch {
    ingress.recording = own
    return
  }
  try {
    const video = codecsFromInit(init).find(track => track.kind === 'video')
    ingress.recording =
      video == null ? own : (familyOf(video.codec.slice(0, 4)) ?? own)
  } catch {
    ingress.recording = own
  }
}

/** The codec the publish on a key is in, by its packets, else its metadata. */
function publishFamily(entry: LiveEntry): CodecFamily | undefined {
  const codec = heardOf(entry)?.codec ?? entry.ingress.session?.videoCodec
  return codec == null || codec === '' ? undefined : familyOf(codec)
}

/**
 * Why the publish on a key may not be recorded, or `null`: its codec, against
 * the recording's (`refusalOf`), then its picture size (`sizeRefusal`), then an
 * H.264 one's colour format (`formatRefusal`), all by its packets. A header
 * whose SPS cannot be read is not refused for it: FFmpeg decides what it can
 * record. Until its packets name a codec there is only its metadata's word,
 * which is not held against the recording: an encoder that misnames its own
 * codec there would be shut out of the recording it began. Nor is a word not
 * known here, which may be another spelling of either codec.
 *
 * Last, pictures that have gone on for `HEADER_WAIT_MS` with no header at all.
 * It is measured from picture to picture, so a publish that has stopped sending
 * is left to `STALE_INGRESS_TICKS`.
 */
function streamRefusal(entry: LiveEntry): string | null {
  const heard = heardOf(entry)
  const said = entry.ingress.session?.videoCodec
  const refusal =
    heard != null && heard.codec == null
      ? OTHER_CODECS.has(codecName(said ?? 0))
        ? refusalOf(said, undefined)
        : null
      : refusalOf(heard?.codec ?? said, entry.ingress.recording)
  if (refusal != null || heard == null) return refusal
  const pictures =
    (heard.size == null ? null : sizeRefusal(heard.size)) ??
    (heard.format == null ? null : formatRefusal(heard.format))
  if (pictures != null) return pictures
  if ((heard.headerlessMs ?? 0) < HEADER_WAIT_MS || showsItself(entry)) {
    return null
  }
  return `${STREAM_REFUSAL_PREFIXES[3]} Restart the camera or the encoder and try again.`
}

/** A recording's sample-entry tag, as the HLS writer is told it. */
export type VideoTag = 'avc1' | 'hvc1'

/** The HLS writer's `-tag:v`, for the codec of the publish it writes. */
function writerTag(entry: LiveEntry): VideoTag {
  return publishFamily(entry) === 'h264' ? 'avc1' : 'hvc1'
}

/**
 * Whether the writer about to start needs an init segment of its own.
 * `lastInit` is the init segment of the last segment listed. Once a writer has
 * had one of its own, each one after does too, whatever it carries and whether
 * or not there is a publisher to ask: only the last of them could be compared,
 * a name no segment uses yet cannot hurt anything, and segments listed after
 * that part would otherwise sit under its map.
 *
 * An init segment that cannot be read has nothing left to protect, and the
 * writer's own, renamed over it (`promoteWriterInit`), is all that can mend
 * it. With no publisher to ask, as for a test's forced publish, a writer after
 * an `init.mp4` part shares `init.mp4`.
 */
function needsOwnInit(entry: LiveEntry, lastInit: string | undefined): boolean {
  if (lastInit == null) return false
  if (lastInit !== FIRST_INIT) return true
  if (entry.ingress.session == null) return false
  const held = readConfiguration(entry, FIRST_INIT)
  if (held == null) return false
  return publishDiffers(held, heardOf(entry)?.heard ?? {})
}

/** What an init segment of a recording configures, if it can be read. */
function readConfiguration(
  entry: LiveEntry,
  init: string
): DecoderConfiguration | undefined {
  try {
    return configurationOfInit(readFileSync(`${entry.hlsDir}/${init}`))
  } catch {
    return undefined
  }
}

/** Classic FLV's number for HEVC. */
const FLV_CODEC_HEVC = 12

/** `avc1` read as a big-endian number, as Enhanced RTMP's fourcc reaches us. */
export const FOURCC_AVC = 0x61766331

/**
 * Says which packets of a classic FLV HEVC publish are its header and its
 * keyframes.
 *
 * node-media-server reads those for H.264 and Enhanced RTMP. Any other codec
 * is all ordinary video to it, so it replays neither to a reader that joins
 * late: a writer that joined after the header, as one held for the codec
 * always does, gets a stream it cannot read, and FFmpeg empties its init file
 * on its way out.
 */
function classifyClassicHevc(packet: NmsPacket): void {
  if (packet.codec_id !== FLV_CODEC_HEVC || packet.data == null) return
  if (packet.data[1] === 0) packet.flags = 2
  else if (packet.data[0] >> 4 === 1) packet.flags = 3
}

/**
 * Says what an Enhanced RTMP H.264 packet is.
 *
 * node-media-server reads the Enhanced fourccs `av01`, `vp09` and `hvc1`, and
 * leaves an `avc1` packet as nothing it knows: no codec, and the flags of a
 * sound header, which it would keep as the stream's. Here it gets what the
 * server gives the others: the fourcc as its codec, flags 2 for its sequence
 * header and 3 or 4 for a keyframe or another picture, and for coded frames
 * that carry a composition time, that time on its presentation time. Anything
 * else, its metadata or the end of its sequence, gets 6, the flags the server
 * gives HEVC's metadata and keeps nothing of.
 */
export function classifyEnhancedAvc(packet: NmsPacket): void {
  const data = packet.data
  if (data == null || data.length < 5 || (data[0] & 0x80) === 0) return
  if (data.toString('latin1', 1, 5) !== 'avc1') return
  const packetType = data[0] & 0x0f
  const keyframe = ((data[0] >> 4) & 0x07) === 1
  if (packetType === 0) {
    packet.codec_id = FOURCC_AVC
    packet.flags = 2
  } else if (packetType === 1 || packetType === 3) {
    packet.codec_id = FOURCC_AVC
    packet.flags = keyframe ? 3 : 4
    if (packetType === 1 && data.length >= 8) {
      packet.pts = packet.dts + data.readIntBE(5, 3)
    }
  } else {
    packet.codec_id = FOURCC_AVC
    packet.flags = 6
  }
}

/**
 * Keeps what a publish's packets say about it, for the ingest judging it and
 * the writer deciding. Whether the packet is a video sequence header that says
 * something the last one did not.
 */
function hearPublish(watch: JumpWatch, packet: NmsPacket): boolean {
  const { heard } = watch.heard
  // A packet's body is the server's own chunk buffer, as long as the longest
  // message so far and read into again by the next: this message is the first
  // `size` bytes of it, and they are copied.
  const body =
    packet.size == null ? packet.data : packet.data?.subarray(0, packet.size)
  if (packet.flags === 2) return hearVideoHeader(watch.heard, packet, body)
  if (packet.flags === 0) {
    const sound = soundHeaderOf(body)
    if (sound != null) heard.soundHeader = Buffer.from(sound)
  } else if (packet.flags === 3 || packet.flags === 4) {
    // The codec of a publish that has shown no header yet.
    if (packet.codec_id != null && packet.codec_id !== 0) {
      watch.heard.codec ??= codecName(packet.codec_id)
    }
    if (packet.flags === 3) watch.heard.firstPictureAt ??= Date.now()
    if (heard.hevcHeader == null && heard.avcHeader == null) {
      watch.heard.headerlessSince ??= Date.now()
      watch.heard.headerlessMs = Date.now() - watch.heard.headerlessSince
    }
  }
  return false
}

/**
 * Keeps a video sequence header: its codec, its parameter sets, its picture size
 * and an H.264 one's colour format. One that repeats the last is known by its
 * bytes and costs nothing more. One too short to configure anything still names
 * its codec, and takes the place of a header in the other.
 */
function hearVideoHeader(
  told: PublishHeard,
  packet: NmsPacket,
  body: Buffer | undefined
): boolean {
  const { heard } = told
  const hevc = hevcHeaderOf(body)
  const record = hevc ?? avcHeaderOf(body)
  if (record == null) {
    if (packet.codec_id == null || packet.codec_id === 0) return false
    const codec = codecName(packet.codec_id)
    if (codec === told.codec) return false
    told.codec = codec
    told.size = undefined
    told.format = undefined
    heard.hevcHeader = undefined
    heard.avcHeader = undefined
    return true
  }
  const last = hevc == null ? heard.avcHeader : heard.hevcHeader
  if (last?.equals(record) === true) return false
  const kept = Buffer.from(record)
  told.codec = hevc == null ? 'avc1' : 'hvc1'
  told.size = pictureSizeOf(hevc == null ? 'h264' : 'hevc', kept)
  told.format = hevc == null ? avcFormatOf(kept) : undefined
  heard.hevcHeader = hevc == null ? undefined : kept
  heard.avcHeader = hevc == null ? kept : undefined
  told.configuration = headerConfiguration(heard) ?? told.configuration
  return true
}

/** Starts a waiting writer once it has heard what it waited for. */
function startIfKnown(entry: LiveEntry): void {
  const hls = hlsOutputOf(entry)
  if (hls?.awaitingCodecSince == null) return
  if (!mustKnowPublish(entry, hls, hls.awaitingNext ?? 0)) {
    spawnOutput(entry, hls)
  }
}

/**
 * What a packet passed on settles: a publish still undecided is judged by it,
 * and a writer waiting to hear what the publish carries starts.
 */
function packetHeard(entry: LiveEntry): void {
  if (entry.ingress.session == null) return
  if (entry.ingress.accepted !== true && judge(entry)) return
  startIfKnown(entry)
}

/**
 * The segment number to carry on from, read off the directory rather than
 * remembered, so a restart of the server itself still appends in order.
 */
export function nextSegmentNumber(directory: string): number {
  try {
    let highest = -1
    for (const name of readdirSync(directory)) {
      const match = /^seg(\d+)\.m4s$/.exec(name)
      if (match == null) continue
      highest = Math.max(highest, parseInt(match[1], 10))
    }
    return highest + 1
  } catch {
    return 0
  }
}

/** Where a writer appending to a playlist carries on from. */
export interface Continuation {
  /** What `-start_number` must be for the playlist's numbering to hold. */
  startNumber: number
  /**
   * Where the new timestamps start, in seconds from the programme's first
   * picture. The media already listed, plus the wall-clock absence since the
   * last segment when that absence is measurable.
   */
  offsetSec: number
}

/**
 * Where a writer appending to `playlist` carries on from.
 *
 * FFmpeg's `append_list` writes `EXT-X-MEDIA-SEQUENCE` as `-start_number` and
 * names each new segment `-start_number` plus the segments it found listed,
 * so the start number that keeps the numbering is the playlist's own media
 * sequence. A playlist whose numbering an older writer already broke (the
 * segment names running ahead of their sequence numbers) gets the smallest
 * start that still names every new segment after the last one listed:
 * overwriting a listed segment would lose part of the game, which is worse
 * than a jump in the numbering.
 *
 * With no playlist, or one listing nothing, it starts after the segments on
 * the disk, `nextOnDisk`, as it always did.
 */
export function playlistContinuation(
  playlist: string | undefined,
  nextOnDisk: number,
  now: Date = new Date()
): Continuation {
  if (playlist == null) return { startNumber: nextOnDisk, offsetSec: 0 }
  let mediaSequence = 0
  for (const raw of playlist.split('\n')) {
    const sequence = /^#EXT-X-MEDIA-SEQUENCE:(\d+)$/.exec(raw.trim())
    if (sequence != null) mediaSequence = Number.parseInt(sequence[1], 10)
  }
  const segments = listedSegments(playlist)
  const listed = segments.length
  const firstPdtMs = firstProgramDateMs(segments)
  let highest = -1
  let mediaSec = 0
  let timelineEndMs: number | undefined
  for (const segment of segments) {
    mediaSec += segment.durationSec
    const start = segment.programDateMs ?? timelineEndMs
    if (start != null) timelineEndMs = start + segment.durationSec * 1000
    highest = Math.max(highest, segmentNumber(segment.name) ?? -1)
  }
  if (listed === 0) return { startNumber: nextOnDisk, offsetSec: 0 }
  const startNumber = Math.max(mediaSequence, highest + 1 - listed)
  // To the microsecond, as FFmpeg writes the durations.
  const round = (seconds: number): number =>
    Math.round(seconds * 1_000_000) / 1_000_000
  if (firstPdtMs == null || timelineEndMs == null) {
    return { startNumber, offsetSec: round(mediaSec) }
  }
  const wallEndMs = timelineEndMs
  const absenceSec = (now.getTime() - wallEndMs) / 1000
  // Under a millisecond is the clock landing on the segment's end.
  const offsetSec =
    absenceSec > 0.001
      ? (now.getTime() - firstPdtMs) / 1000
      : (wallEndMs - firstPdtMs) / 1000
  return { startNumber, offsetSec: round(offsetSec) }
}

/**
 * How long after a first writer starts its segments are looked at for a frame
 * wall clock on the server's clock. A publisher that sends them stamps every
 * frame, so the first segment has one unless the publisher had not yet
 * measured the server's clock; past this, the publisher sends none. A return
 * is placed by the first segments looked at, however late they close.
 */
export const FRAME_WALL_WAIT_MS = 20_000
/**
 * How long before its writer started the picture at a writer's zero may have
 * been captured: the pictures a publisher holds while it dials, half a minute
 * of them at most.
 */
export const CAPTURE_LEAD_MAX_MS = 30_000
/**
 * How long after: a publisher whose first picture follows the publish by a
 * moment, and the two clocks' disagreement.
 */
export const CAPTURE_LAG_MAX_MS = 2_000
/**
 * How far before the end of what is already listed a frame wall clock may
 * place a continuation, the clocks' disagreement: it then goes at that end, never on
 * top of the pictures before it. Further back, it is not believed.
 */
export const CONTINUATION_OVERLAP_MAX_SEC = 0.5

/**
 * When the picture at a writer's zero was captured, from one of its segments'
 * frame wall clocks, or undefined for a time that cannot be that picture's:
 * too long before the writer started, or after it.
 */
export function writerZeroCapturedAt(
  wall: FrameWall,
  writerStartedAt: number
): number | undefined {
  const zero = wall.capturedAtMs - wall.pictureSec * 1000
  if (!Number.isFinite(zero)) return undefined
  const lead = writerStartedAt - zero
  if (lead > CAPTURE_LEAD_MAX_MS || lead < -CAPTURE_LAG_MAX_MS) return undefined
  return zero
}

/**
 * Where a continuing writer's segments start, in seconds from the video's
 * start, from when the picture at the writer's zero was captured: never
 * before the end of the timeline already listed. Undefined with no video
 * start, or for a time well inside what is already listed.
 */
export function continuationFromCapture(
  floorSec: number,
  zeroCapturedAtMs: number,
  videoStartMs: number | undefined
): number | undefined {
  if (videoStartMs == null || !Number.isFinite(videoStartMs)) return undefined
  const offsetSec = (zeroCapturedAtMs - videoStartMs) / 1000
  if (!(offsetSec > floorSec - CONTINUATION_OVERLAP_MAX_SEC)) return undefined
  return Math.round(Math.max(offsetSec, floorSec) * 1_000_000) / 1_000_000
}

/** {@link readFrameWall}, or undefined for bytes that do not parse. */
function parsedFrameWall(init: Buffer, segment: Buffer): FrameWall | undefined {
  try {
    return readFrameWall(init, segment)
  } catch {
    return undefined
  }
}

/**
 * Places a writer by the first of `fresh`, its newly closed segments, that
 * carries a believable wall clock on the server's clock. A first writer tells
 * the controller where the video starts. A continuing one goes where its
 * pictures were captured or, with no such clock in `fresh`, where the wall
 * clock puts it: either way it is settled by the first segments looked at,
 * before any is stamped, and stays there. Only a file that cannot be read
 * leaves it for the next look: the init segment, or a segment whose clock may
 * be the only one. That look reads only what no look has read yet, however
 * long the fault lasts. A segment whose bytes do not parse has no clock.
 *
 * `lastLook` is a look with none after it, the writer having ended: a segment
 * that cannot be read then no longer keeps the others from the wall clock.
 */
function placeFromFrameWalls(
  entry: LiveEntry,
  placement: WriterPlacement,
  fresh: string[],
  lastLook: boolean
): void {
  const { log, onEvent } = requireConfig()
  const estimated = placement.continuing && placement.offsetSec > 0
  const settleByWallClock = (reason: string): void => {
    placement.settled = true
    if (!placement.continuing) return
    log(
      `[live:${entry.liveStreamId}] continuation placed at ${placement.offsetSec.toFixed(3)} s by the wall clock: ${reason}`
    )
  }
  if (!estimated && Date.now() - placement.startedAt > FRAME_WALL_WAIT_MS) {
    settleByWallClock('no frame wall clocks')
    return
  }
  if (fresh.length === 0) return
  let init: Buffer
  try {
    init = readFileSync(`${entry.hlsDir}/${placement.init}`)
  } catch {
    return
  }
  let unread = false
  for (const name of fresh) {
    if (placement.clockless.has(name)) continue
    const path = `${entry.hlsDir}/${name}`
    let wall: FrameWall | undefined
    try {
      wall = parsedFrameWall(init, readLeadingBoxesSync(path))
      // A phone app relaunched mid-game measures the server's clock while its
      // first segment is being filled, past those opening bytes.
      if (wall == null && placement.continuing) {
        wall = parsedFrameWall(init, readFileSync(path))
      }
    } catch {
      unread = true
      continue
    }
    // A usable clock settles the placement below, and ends the looking.
    placement.clockless.add(name)
    if (wall == null) continue
    placement.clocked = true
    const zero = writerZeroCapturedAt(wall, placement.startedAt)
    if (zero == null) continue
    if (!placement.continuing) {
      placement.settled = true
      log(
        `[live:${entry.liveStreamId}] placed by its frame wall clocks: starts ${new Date(zero).toISOString()}`
      )
      onEvent({
        type: 'publisherPlaced',
        key: entry.key,
        liveStreamId: entry.liveStreamId,
        startedAt: new Date(zero)
      })
      return
    }
    const offsetSec = continuationFromCapture(
      placement.floorSec,
      zero,
      entry.videoStartMs
    )
    if (offsetSec == null) continue
    placement.settled = true
    placement.offsetSec = offsetSec
    log(
      `[live:${entry.liveStreamId}] continuation placed at ${offsetSec.toFixed(3)} s by its frame wall clocks (wall clock ${placement.wallClockSec.toFixed(3)} s)`
    )
    return
  }
  if (estimated && (lastLook || !unread)) {
    settleByWallClock(
      placement.clocked
        ? 'none of its frame wall clocks usable'
        : 'no frame wall clocks'
    )
  }
}

/**
 * Lists the playlist's last segment at its true length.
 *
 * FFmpeg lists the last segment a writer closes as running to the start of
 * its last picture, a frame short of its end. Appended to as it stands, the
 * next part starts a frame early, under that last picture: a player that
 * loads the playlist afresh puts the next part where the playlist says, one
 * that played up to the break puts it after the picture it already has, and
 * the two disagree by a frame for the rest of the game. Measured from the
 * segment itself, the length is the same for both, and the new part's
 * timestamps start exactly where it ends.
 *
 * Only a small correction is made, to the last segment, and only once its
 * samples have been read; anything it cannot read is left as it is.
 */
export function settleLastSegment(directory: string): void {
  const path = `${directory}/${LIVE_PLAYLIST_NAME}`
  try {
    const lines = readFileSync(path, 'utf8').split('\n')
    let segmentAt = -1
    for (let at = lines.length - 1; at >= 0 && segmentAt < 0; at--) {
      if (/^seg\d+\.m4s$/.test(lines[at].trim())) segmentAt = at
    }
    let durationAt = -1
    for (let at = segmentAt - 1; at >= 0 && durationAt < 0; at--) {
      if (lines[at].startsWith('#EXTINF:')) durationAt = at
    }
    if (durationAt < 0) return
    const listed = Number.parseFloat(lines[durationAt].slice('#EXTINF:'.length))
    const init = listedSegments(lines.join('\n')).at(-1)?.init ?? FIRST_INIT
    const real = segmentPictureSec(
      readFileSync(`${directory}/${init}`),
      readFileSync(`${directory}/${lines[segmentAt].trim()}`)
    )
    if (real == null || real <= 0) return
    const off = Math.abs(real - listed)
    if (off < 0.0005 || off > 1) return
    lines[durationAt] = `#EXTINF:${real.toFixed(6)},`
    writeFileSync(path, lines.join('\n'))
  } catch {
    // No playlist, or no segment to read: nothing to correct.
  }
}

function readPlaylist(directory: string): string | undefined {
  try {
    return readFileSync(`${directory}/${LIVE_PLAYLIST_NAME}`, 'utf8')
  } catch {
    return undefined
  }
}

/**
 * Takes the `EXT-X-ENDLIST` off a playlist that is about to be written to
 * again.
 *
 * The controller closed the playlist, because the publisher had stayed away
 * past the reconnect grace — and now it is back. A player reading a playlist
 * with an `ENDLIST` in the middle stops there, so the rest of the game would
 * exist on disk and be unwatchable.
 */
export function reopenPlaylist(directory: string): void {
  const path = `${directory}/${LIVE_PLAYLIST_NAME}`
  try {
    const playlist = readFileSync(path, 'utf8')
    if (!playlist.includes('#EXT-X-ENDLIST')) return
    writeFileSync(
      path,
      playlist.replace(/#EXT-X-ENDLIST\s*$/, '').replace(/\n+$/, '\n')
    )
  } catch {
    // No playlist, or no permission to rewrite it. The spawn that follows will
    // say so far more loudly than this could.
  }
}

/**
 * Carries a writer's segments from its own playlist onto the recording's.
 *
 * A writer continuing a recording writes a playlist of its own, and this is
 * what puts its segments on the end of the one everybody reads, behind a
 * discontinuity the first time it has one to list. A writer whose init segment
 * cannot be the recording's lists them under an `EXT-X-MAP` naming that init
 * segment. One sharing `init.mp4` lists them under the map already there,
 * once its init segment has been renamed over `init.mp4`
 * (`promoteWriterInit`). Nothing already listed changes, and an `EVENT`
 * playlist may only grow at the end anyway. An end the controller has closed
 * the playlist with stays the end.
 *
 * `ready` says which segments may be listed yet, stopping at the first that
 * may not, so they go on in order. Those in `leftOut` are passed over, the
 * ones after them behind a discontinuity for the hole. One passed over before
 * a segment that is listed stays out: its place is no longer the end. The
 * target duration rises as FFmpeg's does for a segment longer than it, which a
 * later camera's keyframes can make.
 *
 * Whatever the writer left listed gets here, in this process or the next,
 * before anything reads the recording's end (`absorbLastWriter`). No segment
 * listed in only the writer's playlist is lost to a crash; a player just cannot
 * have it until then. Only one that cannot be put on the recording's clock is
 * left out.
 *
 * False when a sharing writer's init segment could not go over `init.mp4`
 * yet, so nothing of its was listed; true otherwise, whether or not there was
 * anything to list.
 */
export function absorbWriterPlaylist(
  directory: string,
  ready: (name: string) => boolean = () => true,
  leftOut: ReadonlySet<string> = new Set()
): boolean {
  let written: string
  try {
    written = readFileSync(`${directory}/${WRITER_PLAYLIST_NAME}`, 'utf8')
  } catch {
    return true
  }
  const recording = readPlaylist(directory)
  const mapped = /^#EXT-X-MAP:URI="([^"]+)"/m.exec(written)?.[1]
  if (recording == null || mapped == null) return true
  const shares = mapped === WRITER_INIT_NAME
  // Its segments go under `init.mp4` only once their init segment is there.
  if (
    shares &&
    existsSync(`${directory}/${WRITER_INIT_NAME}`) &&
    !promoteWriterInit(directory)
  ) {
    return false
  }
  const init = shares ? FIRST_INIT : mapped
  const known = new Set(listedSegments(recording).map(segment => segment.name))
  const own = listedSegments(written).map(segment => segment.name)
  const lastKnown = own.reduce((at, name, i) => (known.has(name) ? i : at), -1)
  const passed = new Set([...own.slice(0, lastKnown + 1), ...known])
  const joined = shares
    ? lastKnown >= 0
    : recording.includes(`#EXT-X-MAP:URI="${init}"`)
  let hole = false
  const added: string[] = []
  let targetSec = 0
  let entry: string[] = []
  let inMedia = false
  for (const raw of written.split('\n')) {
    const line = raw.trim()
    if (line.startsWith('#EXT-X-MAP:')) {
      inMedia = true
    } else if (inMedia && line.startsWith('#')) {
      if (line !== '#EXT-X-ENDLIST') entry.push(line)
    } else if (inMedia && line !== '') {
      if (leftOut.has(line)) {
        hole = true
      } else if (passed.has(line)) {
        hole = false
      } else {
        if (!ready(line)) break
        // At the writer's first listed segment, `opening` says it already.
        if (hole && (joined || added.length > 0)) {
          added.push('#EXT-X-DISCONTINUITY')
        }
        hole = false
        const listed = listedSegments(`${entry.join('\n')}\n${line}`).at(0)
        targetSec = Math.max(targetSec, Math.round(listed?.durationSec ?? 0))
        added.push(...entry, line)
      }
      entry = []
    }
  }
  if (added.length === 0) return true
  const end = '#EXT-X-ENDLIST'
  const closed = recording.includes(end)
  const opening = joined
    ? []
    : ['#EXT-X-DISCONTINUITY', ...(shares ? [] : [`#EXT-X-MAP:URI="${init}"`])]
  const body = recording
    .replace(/#EXT-X-ENDLIST\s*$/, '')
    .replace(/\n*$/, '\n')
    .replace(/^#EXT-X-TARGETDURATION:(\d+)$/m, (_line, held: string) => {
      return `#EXT-X-TARGETDURATION:${String(Math.max(Number(held), targetSec))}`
    })
  writeStamped(
    `${directory}/${LIVE_PLAYLIST_NAME}`,
    Buffer.from(
      `${body}${[...opening, ...added, ...(closed ? [end] : [])].join('\n')}\n`
    )
  )
  return true
}

/**
 * Renames a continuing writer's init segment over `init.mp4`, once FFmpeg has
 * written all of it. A rename within a directory is atomic, so whoever opens
 * `init.mp4` gets the init segment the recording had or this one, never an
 * empty or part-written file. FFmpeg writes the whole init segment, and closes
 * it, before it writes its first segment, so this succeeds the first time
 * the writer has a segment for anybody to read.
 *
 * A file that is missing, empty or not yet a whole init segment is left where
 * it is, and so is `init.mp4`. Whether it was renamed.
 */
export function promoteWriterInit(directory: string): boolean {
  const scratch = `${directory}/${WRITER_INIT_NAME}`
  let bytes: Buffer
  try {
    bytes = readFileSync(scratch)
  } catch {
    return false
  }
  if (!isWholeInit(bytes)) return false
  try {
    renameSync(scratch, `${directory}/${FIRST_INIT}`)
    return true
  } catch {
    return false
  }
}

/**
 * Whether these bytes are a whole init segment: top-level boxes that end
 * exactly at the end of the file, one of them a `moov` that configures H.264 or
 * HEVC.
 */
function isWholeInit(bytes: Buffer): boolean {
  let at = 0
  let moov = false
  while (at < bytes.length) {
    if (bytes.length - at < 8) return false
    const size = bytes.readUInt32BE(at)
    if (size < 8 || at + size > bytes.length) return false
    if (bytes.toString('latin1', at + 4, at + 8) === 'moov') moov = true
    at += size
  }
  return moov && configurationOfInit(bytes) != null
}

/**
 * Absorbs what the last writer left, and takes its playlist away: the next
 * writer continuing the recording starts a new one, and its init segment goes
 * to the same name.
 *
 * An init segment of the last writer's still beside them is, almost always,
 * one no segment was written with, from a writer that died before closing its
 * first: `absorbWriterPlaylist` has renamed any that was whole. One that held
 * the carry back, not whole or not renamable, leaves its segments unlisted.
 * What stays unlisted is said before the playlist goes.
 */
function retireWriterPlaylist(
  directory: string,
  log: (message: string) => void,
  liveStreamId: string
): void {
  const scratch = `${directory}/${WRITER_INIT_NAME}`
  const heldBack = absorbLastWriter(directory)
  if (heldBack != null) log(`[live:${liveStreamId}] ${heldBack}`)
  rmSync(`${directory}/${WRITER_PLAYLIST_NAME}`, { force: true })
  rmSync(scratch, { force: true })
}

/**
 * The segments a writer's own playlist names that the recording's does not:
 * what is left unlisted when its init segment cannot go over `init.mp4`.
 */
function unlistedWriterSegments(directory: string): string[] {
  let written: string
  try {
    written = readFileSync(`${directory}/${WRITER_PLAYLIST_NAME}`, 'utf8')
  } catch {
    return []
  }
  const listed = new Set(
    listedSegments(readPlaylist(directory) ?? '').map(one => one.name)
  )
  return listedSegments(written)
    .map(one => one.name)
    .filter(name => !listed.has(name))
}

/**
 * What is said of segments left unlisted: because their writer's init segment
 * never went over `init.mp4`, or because they were never `placed`.
 */
function heldBackMessage(unlisted: string[], why: 'init' | 'placed'): string {
  const reason =
    why === 'init'
      ? `the last writer's init segment never went over ${FIRST_INIT}`
      : "the last writer's segments were not all put on the recording's clock"
  return `${reason}; ${unlisted.join(', ')} stay unlisted`
}

/**
 * Puts the last writer's segments that nothing placed on the recording's
 * clock, and answers the ones it could not. Only segments in no published
 * playlist are moved: whoever reads the recording has not been told of them.
 *
 * Which those are is judged from the disk alone: the process that ran the
 * writer may be gone. Those below the number recorded beside the playlist are
 * placed (`recordPlacedBelow`). Of the rest, the writer's own playlist says
 * where a segment is on the writer's clock, which starts at zero. One that was
 * placed starts later than that by at least what was listed before the writer,
 * one that was not starts there, and halfway tells them apart. The segment's
 * start against the recording's end would not: a long enough writer's own
 * clock runs past that. One whose start cannot be read is not known to be
 * placed, and stays as it is.
 *
 * They all move by one offset, as their writer's clock is one: what puts the
 * first of them where it follows a placed segment of the same writer, or, with
 * none to read, at its program date. Never before the end of what is listed.
 *
 * Each keeps the modification time its writer left: it is when a segment with
 * no frame wall clock arrived (`scanNewSegments`). Nothing that tells a
 * changed file by that time has seen one of these, as none is listed yet.
 */
function placeLeftSegments(directory: string): Set<string> {
  const left = new Set<string>()
  let written: string
  try {
    written = readFileSync(`${directory}/${WRITER_PLAYLIST_NAME}`, 'utf8')
  } catch {
    return left
  }
  const own = listedSegments(written)
  const names = new Set(own.map(segment => segment.name))
  const playlist = readPlaylist(directory)
  const recording = listedSegments(playlist ?? '')
  const listed = new Set(recording.map(segment => segment.name))
  const beforeSec = recording
    .filter(segment => !names.has(segment.name))
    .reduce((sum, segment) => sum + segment.durationSec, 0)
  const below = placedBelowOnDisk(directory)
  const init = writerInitOnDisk(directory, own.at(0)?.init)
  // `atSec` is where a segment is on its writer's own clock.
  const isPlaced = (startSec: number, atSec: number): boolean =>
    beforeSec === 0 || startSec - atSec >= beforeSec / 2
  const placed: Array<{ name: string; atSec: number }> = []
  let movable: Array<{
    name: string
    atSec: number
    startSec: number
    programDateMs?: number
  }> = []
  let ownSec = 0
  for (const { name, durationSec, programDateMs } of own) {
    const atSec = ownSec
    ownSec += durationSec
    // One before a listed one can no longer be listed itself.
    if (listed.has(name)) movable = []
    if (listed.has(name) || (segmentNumber(name) ?? 0) < below) {
      placed.push({ name, atSec })
      continue
    }
    const startSec = segmentStart(directory, init, name)
    if (startSec != null && isPlaced(startSec, atSec)) {
      placed.push({ name, atSec })
      continue
    }
    left.add(name)
    if (startSec != null) movable.push({ name, atSec, startSec, programDateMs })
  }
  const first = movable.at(0)
  if (first == null || init == null) return left

  let targetSec: number | undefined
  for (const { name, atSec } of placed.reverse()) {
    const startSec = segmentStart(directory, init, name)
    if (startSec == null || !isPlaced(startSec, atSec)) continue
    targetSec = startSec + first.atSec - atSec
    break
  }
  targetSec ??= playlistContinuation(
    playlist,
    0,
    new Date(first.programDateMs ?? 0)
  ).offsetSec
  const last = recording.at(-1)
  const lastSec =
    last == null ? undefined : segmentStart(directory, last.init, last.name)
  const endSec =
    last == null || lastSec == null
      ? playlistContinuation(playlist, 0, new Date(0)).offsetSec
      : lastSec + last.durationSec
  const writtenAt = new Map(
    movable.map(({ name }) => [
      name,
      statSync(`${directory}/${name}`, { throwIfNoEntry: false })?.mtime
    ])
  )
  for (const name of stampNewSegments(
    directory,
    Math.max(targetSec, endSec) - first.startSec,
    movable.map(segment => segment.name),
    init
  )) {
    left.delete(name)
    const at = writtenAt.get(name)
    try {
      if (at != null) utimesSync(`${directory}/${name}`, at, at)
    } catch {
      // It is placed, only with a later arrival.
    }
  }
  return left
}

/**
 * The file that holds a writer's init segment, once it is whole. A sharing
 * writer's may be over `init.mp4` already.
 */
function writerInitOnDisk(
  directory: string,
  init: string = FIRST_INIT
): string | undefined {
  const name = [init, FIRST_INIT].find(file =>
    existsSync(`${directory}/${file}`)
  )
  try {
    return name != null && isWholeInit(readFileSync(`${directory}/${name}`))
      ? name
      : undefined
  } catch {
    return undefined
  }
}

/** Where a segment starts, as it stands; undefined if unreadable. */
function segmentStart(
  directory: string,
  init: string | undefined,
  name: string
): number | undefined {
  if (init == null) return undefined
  try {
    return timelineStartSec(
      readFileSync(`${directory}/${init}`),
      readLeadingBoxesSync(`${directory}/${name}`)
    )
  } catch {
    return undefined
  }
}

/**
 * Carries what the last writer left onto the recording, as the next writer
 * starts or the recording is closed. The ones its stamper did not get to, as
 * when this process died under it, are placed first (`placeLeftSegments`):
 * listed, a segment never moves. One that cannot be read or stamped is left
 * out: it would play over the recording's start. Its file outlives the local
 * copy (`removeLocalCopy`). What to say of any left unlisted.
 *
 * Nothing is awaited here, so no writer can start part way through.
 */
export function absorbLastWriter(directory: string): string | undefined {
  const owed = unlistedWriterSegments(directory)
  if (owed.length === 0) return undefined
  const carried = absorbWriterPlaylist(
    directory,
    undefined,
    placeLeftSegments(directory)
  )
  const unlisted = unlistedWriterSegments(directory)
  const last = listedSegments(readPlaylist(directory) ?? '').at(-1)
  if (last != null && unlisted.length < owed.length) {
    // Listed, they stay put: `recoverUnstampedSegments` judges none of them
    // by its program date.
    recordPlacedBelow(directory, (segmentNumber(last.name) ?? -1) + 1)
  }
  if (unlisted.length === 0) return undefined
  return heldBackMessage(unlisted, carried ? 'placed' : 'init')
}

/** A file's identity and last change, or empty when there is none. */
function fileStamp(path: string): string {
  try {
    const info = statSync(path)
    return `${String(info.ino)} ${String(info.size)} ${String(info.mtimeMs)}`
  } catch {
    return ''
  }
}

function startOutputs(entry: LiveEntry): void {
  for (const output of entry.outputs) spawnOutput(entry, output)
}

/**
 * Stops the outputs, letting the HLS writer close its own playlist when the
 * stream simply ended. A revocation or a reconfigure passes `drain: false`,
 * because there the point is that nothing more is written at all.
 */
function stopOutputs(entry: LiveEntry, reason: string, drain = false): void {
  for (const output of entry.outputs) {
    if (drain && output.kind === 'hls' && output.child != null) {
      drainOutput(output)
      continue
    }
    stopOutput(output)
  }
  requireConfig().log(
    `[live:${entry.liveStreamId}] outputs stopped (${reason})`
  )
}

/**
 * Lets a writer finish. Its state says `stopped` so nothing restarts it, and a
 * timer takes it if the end of the stream never reaches it — which happens
 * when the publisher's socket died rather than closed.
 */
function drainOutput(output: OutputRuntime): void {
  if (output.restartTimer != null) {
    clearTimeout(output.restartTimer)
    output.restartTimer = undefined
  }
  output.state = 'stopped'
  output.bytesPerSecond = 0
  output.draining = true
  if (output.drainTimer != null) clearTimeout(output.drainTimer)
  output.drainTimer = setTimeout(() => {
    output.drainTimer = undefined
    if (output.draining !== true) return
    output.draining = false
    stopOutput(output)
  }, HLS_DRAIN_MS)
  output.drainTimer.unref?.()
}

/**
 * The children this process has already sent a SIGTERM.
 *
 * FFmpeg aborts every write once it has had a second signal (its interrupt
 * callback is `received_nb_signals > transcode_init_done`), and the HLS
 * writer's last playlist is one of those writes: it renames an empty file
 * over the game's playlist. One SIGTERM lets it finish; the SIGKILL that
 * follows a writer that will not, cannot truncate anything.
 */
const terminated = new WeakSet<ChildProcess>()

/**
 * `signal: false` leaves the children alone: the end of their input, or a
 * SIGTERM that has already reached them from elsewhere, finishes them.
 */
function stopOutput(output: OutputRuntime, signal = true): void {
  output.stopGeneration += 1
  output.awaitingCodecSince = undefined
  output.awaitingHeadersSince = undefined
  output.followsNoSound = undefined
  if (output.restartTimer != null) {
    clearTimeout(output.restartTimer)
    output.restartTimer = undefined
  }
  if (output.drainTimer != null) {
    clearTimeout(output.drainTimer)
    output.drainTimer = undefined
  }
  output.draining = false
  // A return recorded while this writer was finishing has to survive the
  // stop. Clearing it here dropped the next part on the floor: the process
  // had not exited, and nothing else would start one.
  output.state = 'stopped'
  output.bytesPerSecond = 0
  if (!signal) return
  // SIGTERM every tracked child, not only the current one: a phantom exit may
  // have left survivors that nothing else can reach. Once each.
  for (const child of output.spawned) {
    if (terminated.has(child)) continue
    terminated.add(child)
    try {
      child.kill('SIGTERM')
    } catch {
      // Already gone.
    }
  }
  // Snapshot now. If a publisher reconnects between the SIGTERM and the
  // escalation, the new child must not be killed by this timer.
  const toEscalate = [...output.spawned]
  if (output.killEscalationTimer != null) {
    clearTimeout(output.killEscalationTimer)
  }
  output.killEscalationTimer = setTimeout(() => {
    output.killEscalationTimer = undefined
    for (const child of toEscalate) {
      if (isPidAlive(child.pid)) killByPid(child.pid, 'SIGKILL')
    }
  }, SIGKILL_GRACE_MS)
  output.killEscalationTimer.unref?.()
}

/**
 * Retires the current outputs for good. Anything still holding one of these
 * objects — a restart timer, an exit handler — will find it released and do
 * nothing, which is what keeps a turned-off destination turned off.
 */
function releaseOutputs(
  entry: LiveEntry,
  reason: string,
  signalHls = true
): void {
  for (const output of entry.outputs) {
    output.released = true
    stopOutput(output, signalHls || output.kind !== 'hls')
  }
  if (entry.outputs.length > 0) {
    requireConfig().log(
      `[live:${entry.liveStreamId}] outputs released (${reason})`
    )
  }
}

/**
 * Clears a publisher without waiting for node-media-server to notice it has
 * gone, in three layered attempts: end the socket, destroy the socket, then
 * tell the broadcast server directly. Our own state is reset *first*, so the
 * donePublish that any of the three may trigger is already a no-op.
 *
 * Outbounds are deliberately not touched here. The stale-publisher path wants
 * them merely stopped, so a reconnect brings them straight back; a revocation
 * wants them released. Deciding that here would make the two indistinguishable.
 */
function forceCloseIngress(entry: LiveEntry, reason: string): void {
  const session = entry.ingress.session
  observeReceivedBytes(entry.ingress)
  entry.ingress.publishing = false
  entry.ingress.receivingPackets = false
  entry.ingress.bytesPerSecond = 0
  entry.ingress.zeroByteTicks = 0
  entry.ingress.session = undefined
  if (session == null) return
  requireConfig().log(
    `[live:${entry.liveStreamId}] closing publisher ${session.id} (${reason})`
  )
  try {
    session.close?.()
  } catch {
    // Each step is tried regardless of what the last one did.
  }
  try {
    session.socket?.destroy?.()
  } catch {
    // As above.
  }
  try {
    session.broadcast?.donePublish?.(session)
  } catch {
    // As above.
  }
}

/**
 * One second of housekeeping: byte rates, dead children swept, and the
 * publisher that stopped sending anything at all.
 */
function pollSampler(): void {
  for (const entry of entries.values()) {
    const ingress = entry.ingress
    let dirty = false
    observeReceivedBytes(ingress)
    const currentInBytes = ingress.session?.inBytes ?? 0
    if (ingress.publishing) {
      // Refused, accepted, or not shown enough yet, and the next packet or
      // tick will look again.
      if (judge(entry)) continue
      startIfKnown(entry)
      const delta = currentInBytes - ingress.bytesAtLastTick
      ingress.bytesPerSecond = delta > 0 ? delta : 0
      ingress.bytesAtLastTick = currentInBytes
      ingress.bytesReceived = currentInBytes
      const receiving = ingress.bytesPerSecond > 0
      if (receiving !== ingress.receivingPackets) {
        ingress.receivingPackets = receiving
        dirty = true
      }
      if (ingress.bytesPerSecond > 0) {
        dirty = true
        ingress.zeroByteTicks = 0
      } else {
        ingress.zeroByteTicks += 1
        if (ingress.zeroByteTicks >= STALE_INGRESS_TICKS) {
          requireConfig().log(
            `[live:${entry.liveStreamId}] publisher sent nothing for ${ingress.zeroByteTicks}s; closing it`
          )
          // Stopped, not released: when the encoder reconnects — which is what
          // usually happens next — the same outputs pick straight back up.
          if (ingress.session != null) endSubscribers(ingress.session)
          forceCloseIngress(entry, 'stale publisher')
          stopOutputs(entry, 'stale publisher', true)
          requireConfig().onEvent({
            type: 'publishEnded',
            key: entry.key,
            liveStreamId: entry.liveStreamId,
            reason: 'The stream stopped sending video'
          })
          report(entry)
          continue
        }
      }
    } else if (
      ingress.bytesPerSecond !== 0 ||
      ingress.receivingPackets ||
      ingress.zeroByteTicks !== 0
    ) {
      ingress.bytesPerSecond = 0
      ingress.receivingPackets = false
      ingress.zeroByteTicks = 0
      dirty = true
    }

    for (const output of entry.outputs) {
      // The canonical place a phantom-exit survivor is finally forgotten.
      for (const child of output.spawned) {
        if (!isPidAlive(child.pid)) output.spawned.delete(child)
      }
      const delta = output.bytesWritten - output.bytesAtLastTick
      const rate = delta > 0 ? delta : 0
      output.bytesAtLastTick = output.bytesWritten
      if (rate !== output.bytesPerSecond) {
        output.bytesPerSecond = rate
        if (rate > 0) dirty = true
      }
    }
    if (dirty) report(entry)
  }
}

/**
 * Bootstrap -----------------------------------------------------------------
 */

/**
 * Why a publish in `codec` may not be recorded onto a recording that began in
 * `recording` (undefined for one with nothing on disk yet), or `null` when it
 * may.
 *
 * TeamStation stores H.264 and HEVC, and both legs of the split are a copy, so
 * a stream in another codec cannot be salvaged downstream, and the only kind
 * thing to do is say so at once. A recording keeps the codec it began with:
 * every part of it plays in the one player, and a reconnect or a camera
 * swapped onto the same angle in the other codec is turned away rather than
 * written beside it.
 */
export function refusalOf(
  codec: number | string | undefined,
  recording: CodecFamily | undefined
): string | null {
  if (codec == null || codec === 0 || codec === '') return null
  const name = codecName(codec)
  const family = familyOf(name)
  if (family == null) {
    return `${STREAM_REFUSAL_PREFIXES[0]} This stream is ${name}, which it cannot store.`
  }
  if (recording != null && recording !== family) {
    return `${STREAM_REFUSAL_PREFIXES[1]} ${FAMILY_NAMES[recording]} and therefore must be streamed with the same codec. End the stream and start a new stream to switch codecs.`
  }
  return null
}

/** How a refusal names each codec. */
const FAMILY_NAMES: Record<CodecFamily, string> = {
  hevc: 'HEVC',
  h264: 'H.264'
}

/** The names each codec goes by: its sample entries, and the words for it. */
const FAMILY_OF = new Map<string, CodecFamily>([
  ['hvc1', 'hevc'],
  ['hev1', 'hevc'],
  ['hevc', 'hevc'],
  ['h265', 'hevc'],
  ['avc1', 'h264'],
  ['avc3', 'h264'],
  ['h264', 'h264']
])

/** What metadata calls the codecs that are neither, as `codecName` folds it. */
const OTHER_CODECS = new Set([
  'av01',
  'av1',
  'vp08',
  'vp8',
  'vp09',
  'vp9',
  'vvc1',
  'vvc',
  'h266'
])

/** Which of the two codecs a publish or a sample entry names, if either. */
export function familyOf(codec: number | string): CodecFamily | undefined {
  return FAMILY_OF.get(codecName(codec))
}

/**
 * What a stream says it is carrying, as a four-character code.
 *
 * Three spellings reach us for the same fact. Classic FLV numbers a handful of
 * codecs — 7 is H.264, 12 is HEVC. Enhanced RTMP replaced that with a
 * four-character code, which arrives here as the **integer those four bytes
 * make**: HEVC is 1752589105, which is `hvc1` read as a big-endian number. And
 * some publishers send the characters themselves.
 *
 * Reading that number as a small codec id is what turned a perfectly good
 * HEVC stream away, so every form is folded into one here.
 */
export function codecName(codec: number | string): string {
  if (typeof codec === 'string') return codec.trim().toLowerCase()
  if (codec === 7) return 'avc1'
  if (codec === 12) return 'hvc1'
  if (codec > 0xffff) {
    return String.fromCharCode(
      (codec >>> 24) & 0xff,
      (codec >>> 16) & 0xff,
      (codec >>> 8) & 0xff,
      codec & 0xff
    ).toLowerCase()
  }
  return `codec ${String(codec)}`
}

/**
 * Ends the sessions reading a stream. Ours are the ffmpeg children; there is
 * never anybody else on the RTMP side.
 */
function endSubscribers(session: NmsSession): void {
  const subscribers = session.broadcast?.subscribers
  if (subscribers == null) return
  for (const subscriber of subscribers.values()) {
    try {
      subscriber.close?.()
    } catch {
      // The drain timer takes anything that will not go.
    }
  }
}

/**
 * Whether the publisher on a key has stopped being the stream: nothing has
 * arrived for TAKEOVER_SILENT_TICKS, and nothing since the last tick either.
 */
function hasGoneQuiet(ingress: IngressRuntime): boolean {
  const session = ingress.session
  if (session == null) return true
  if ((session.inBytes ?? 0) > ingress.bytesAtLastTick) return false
  return ingress.zeroByteTicks >= TAKEOVER_SILENT_TICKS
}

/**
 * Lets a new publish on a key replace a publisher that has gone quiet.
 *
 * Runs inside node-media-server's `postPublish`, which it fires *before* its
 * own "already has a publisher" check: the quiet publisher is released here,
 * so that check finds the key free and lets the newcomer through. The outputs
 * are stopped rather than released, exactly as for a stale publisher, so the
 * newcomer's accept brings the same HLS writer back and the video goes on in
 * the same playlist.
 *
 * The release has to happen before the newcomer's key is resolved, since
 * resolving reads the database and node-media-server's check does not wait.
 * So a newcomer that is then refused — a key revoked in the last second, a
 * disk under the floor — has still evicted the quiet publisher, and two
 * stalled encoders on one key can take it from each other. What bounds it:
 * the entry exists only for a key the last sync found open and authorized,
 * and the publisher evicted had sent nothing for two ticks.
 */
function replaceQuietPublisher(entry: LiveEntry, session: NmsSession): void {
  const ingress = entry.ingress
  const old = ingress.session
  if (old == null || old === session || !ingress.publishing) return
  if (!hasGoneQuiet(ingress)) return
  const { log, onEvent } = requireConfig()
  log(
    `[live:${entry.liveStreamId}] publisher ${old.id} sent nothing for ${ingress.zeroByteTicks}s; ${session.id} replaces it`
  )
  endSubscribers(old)
  forceCloseIngress(entry, 'replaced by a new publish')
  stopOutputs(entry, 'publisher replaced', true)
  onEvent({
    type: 'publishEnded',
    key: entry.key,
    liveStreamId: entry.liveStreamId,
    reason: 'The camera reconnected'
  })
  report(entry)
}

/** What the publisher on a broadcast has shown of itself. */
interface PublishHeard {
  heard: HeardPublish
  /**
   * The codec its video packets carry (`codecName`): its latest sequence
   * header's, or before any, its first picture's.
   */
  codec?: string
  /** The picture size in its latest sequence header, where it can be read. */
  size?: PictureSize
  /** The colour format in it, for H.264, where it can be read. */
  format?: AvcFormat
  /** The parameter sets of its latest sequence header that had any to read. */
  configuration?: string
  /** When its first keyframe arrived: its picture's headers are all in. */
  firstPictureAt?: number
  /** When its first picture with no sequence header before it arrived. */
  headerlessSince?: number
  /** How long such pictures have gone on, as of the latest of them. */
  headerlessMs?: number
}

/** What the ingest keeps beside each broadcast it has wrapped. */
interface JumpWatch {
  /** node-media-server's own, which every session on the path is handed. */
  broadcast: NmsBroadcast
  detector: JumpDetector
  /** The stream whose publisher is on it now, once a key says which. */
  entry?: LiveEntry
  heard: PublishHeard
  /** Takes a packet of its publisher's (`openLine`). */
  hear: (packet: NmsPacket) => void
}
const WRAPPED = Symbol('jump watch')
type WatchedBroadcast = NmsBroadcast & { [WRAPPED]?: JumpWatch }

/**
 * Watches a broadcast's packets for a jump (`timestampJump.ts`), and cuts the
 * HLS writer there.
 *
 * Wrapped once per broadcast: node-media-server keeps one per stream path for
 * the life of the process, and hands a reconnect on the same key the same one.
 * Its `donePublish` is wrapped too, because every publisher's end passes
 * through it — a clean end, the forced close of a stale or replaced publisher,
 * and a socket that closed — and there the detector is reset and a pending
 * respawn forgotten, as they are on every accept. So a reconnect's first
 * packet, whose clock starts again from nought however long the outage was,
 * meets an empty detector, even when it flows before its key has resolved.
 */
function watchForJumps(entry: LiveEntry, raw: NmsBroadcast | undefined): void {
  if (raw == null) return
  const known = wrapBroadcast(raw)
  known.entry = entry
  known.detector.reset()
  forgetCut(entry)
}

/** What a stream's publisher has shown of itself, once it is watched. */
function heardOf(entry: LiveEntry): PublishHeard | undefined {
  const broadcast: WatchedBroadcast | undefined =
    entry.ingress.session?.broadcast
  return broadcast?.[WRAPPED]?.heard
}

function makeHeard(): PublishHeard {
  return { heard: {} }
}

/**
 * Wraps a broadcast the moment a publish arrives, ahead of looking its key up:
 * a publisher's sequence headers can follow within that look-up, and it sends
 * them once. A classic HEVC header left unread is one a late reader never
 * gets, and a recording with no header to compare has only a guess to go on.
 *
 * From here on the broadcast takes no packet itself. node-media-server hands
 * every session on a path the same one, and passes on whatever each sends: a
 * second encoder's packets after it has been told the key is taken, and a
 * reader's too. Only the publisher has a way in (`openLine`), so nobody else's
 * header, picture or sound is judged as its, recorded, or kept for a reader.
 */
function wrapBroadcast(raw: NmsBroadcast): JumpWatch {
  const broadcast = raw as WatchedBroadcast
  const known = broadcast[WRAPPED]
  if (known != null) return known
  const watch: JumpWatch = {
    broadcast,
    detector: jumpDetector(requireConfig().segmentSeconds * 1000),
    heard: makeHeard(),
    hear: () => undefined
  }
  broadcast[WRAPPED] = watch
  const pass = broadcast.broadcastMessage?.bind(broadcast)
  const done = broadcast.donePublish?.bind(broadcast)
  const passOn = (packet: NmsPacket): void => {
    const publisher = packet.flags === 5 ? broadcast.publisher : undefined
    if (publisher == null) {
      pass?.(packet)
      return
    }
    // Its metadata is read there, for a publisher it knows as publishing. A
    // session's `audioCodec` starts at 0 whatever it sends, and a data message
    // that is not metadata leaves it be, so it is emptied first: only what this
    // message wrote counts. A field left out writes nothing, and says nothing:
    // only 0 or a blank says there is no sound.
    const before = publisher.audioCodec
    publisher.audioCodec = undefined
    pass?.(packet)
    const sound = publisher.audioCodec
    if (sound == null) {
      publisher.audioCodec = before
      return
    }
    watch.heard.heard.says = { noSound: sound === 0 || sound === '' }
  }
  broadcast.broadcastMessage = () => undefined
  watch.hear = packet => {
    classifyClassicHevc(packet)
    classifyEnhancedAvc(packet)
    const { size, configuration } = watch.heard
    const newHeader = hearPublish(watch, packet)
    const entry = watch.entry
    if (entry == null) {
      passOn(packet)
      return
    }
    if (newHeader) {
      if (judge(entry)) return
      cutAtNewConfiguration(
        entry,
        broadcast,
        { size, configuration },
        watch.heard
      )
    }
    const video = packet.flags === 3 || packet.flags === 4
    const jump = watch.detector.feed({
      video,
      dtsMs: packet.dts,
      arrivalMs: Date.now()
    })
    if (jump) cutAtJump(entry, broadcast, packet)
    const hls = hlsOutputOf(entry)
    if (packet.flags === 3 && hls?.respawnAtKeyframe === true) {
      // The new writer's first picture is this keyframe: node-media-server
      // replays it to a reader from its cache, which it starts again here.
      hls.respawnAtKeyframe = false
      if (entry.ingress.publishing && !hls.released) {
        spawnOutput(entry, hls)
      }
    }
    passOn(packet)
    // After passing it on, which is where its metadata is read.
    packetHeard(entry)
  }
  broadcast.donePublish = session => {
    // As node-media-server's own: only the session publishing ends the
    // publish. One it has already replaced, its socket closing late, must not
    // call off the cut its successor's writer is waiting on — the playlist
    // would stand still for the rest of the publish.
    const current = broadcast.publisher
    if (current == null || session === current) {
      watch.detector.reset()
      watch.heard = makeHeard()
      if (watch.entry != null) forgetCut(watch.entry)
      // The next publish here is the stream's once its key says so. One on
      // another spelling of the same key may never be, and must not cut the
      // writer of the publish that is.
      watch.entry = undefined
    }
    done?.(session)
  }
  return watch
}

/**
 * Gives a publish its way into the broadcast on its path: a view of it that
 * takes this session's packets, for as long as this session is its publisher.
 * What a publisher just closed had still sent in the same read goes nowhere,
 * or the server would keep it for the next publish on the key.
 */
function openLine(session: NmsSession, raw: NmsBroadcast): void {
  const watch = wrapBroadcast(raw)
  const line = Object.create(watch.broadcast) as NmsBroadcast
  line.broadcastMessage = packet => {
    if (watch.broadcast.publisher === session) watch.hear(packet)
  }
  session.broadcast = line
}

function hlsOutputOf(entry: LiveEntry): OutputRuntime | undefined {
  return entry.outputs.find(output => output.kind === 'hls')
}

/** A publisher has ended or arrived: a cut waiting for its keyframe is off. */
function forgetCut(entry: LiveEntry): void {
  const hls = hlsOutputOf(entry)
  if (hls != null) hls.respawnAtKeyframe = false
}

/** Ends the HLS writer at a jump, before the packet after the gap reaches it. */
function cutAtJump(
  entry: LiveEntry,
  broadcast: NmsBroadcast,
  packet: NmsPacket
): void {
  cutWriter(
    entry,
    broadcast,
    `the publish jumped at ${String(packet.dts)} ms: the HLS writer is cut there`
  )
}

/**
 * Ends the HLS writer where a publish changes how its picture is encoded
 * without reconnecting, its size or anything else in its parameter sets, before
 * the new sequence header reaches it. Its init segment holds the old parameter
 * sets, which the pictures to come cannot be decoded with. The next writer sees
 * a publish configured differently and starts a part of its own, as for one
 * that reconnected (`needsOwnInit`).
 *
 * Only the parameter sets count, as they do there: a header that lists them in
 * another order, or changes only its SEI, cuts nothing, and neither does one
 * with none to read. A camera that changes them again and again gets at most
 * one part per keyframe, whatever it sends between two: a writer already cut
 * is not cut again, and the next starts at a keyframe, once the last has exited.
 *
 * Pictures of the old header are never replayed behind the new one. A writer
 * being started on the old header is started again, and one whose FFmpeg has
 * yet to read a packet is ended outright: it has written nothing, and would
 * read the new header.
 */
function cutAtNewConfiguration(
  entry: LiveEntry,
  broadcast: NmsBroadcast,
  from: Pick<PublishHeard, 'configuration' | 'size'>,
  to: PublishHeard
): void {
  if (from.configuration == null || from.configuration === to.configuration) {
    return
  }
  broadcast.flvGopCache?.clear()
  broadcast.rtmpGopCache?.clear()
  const hls = hlsOutputOf(entry)
  if (hls?.preparing === true && hls.child == null) {
    hls.stopGeneration += 1
    hls.spawnAgain = true
    return
  }
  const sizes = [from, to].map(({ size }) =>
    size == null ? 'an unknown size' : sizeName(size)
  )
  const readers = cutWriter(
    entry,
    broadcast,
    sizes[0] === sizes[1]
      ? `the encoding of the picture changed, still ${sizes[1]}: the HLS writer is cut there`
      : `the picture changed from ${sizes[0]} to ${sizes[1]}: the HLS writer is cut there`
  )
  if (hls != null && readers === 0) stopOutput(hls)
}

/**
 * Ends the HLS writer, for the next to start at the next keyframe. How many
 * readers it had, or undefined with no writer to cut.
 *
 * Its reader alone is closed, so its FFmpeg reads the end of its input at the
 * last picture before the cut, closes the segment that ends there and exits;
 * an onward destination reads on. The output drains as it does when its
 * publisher goes, and waits for the next keyframe to start the next writer,
 * which carries the playlist on behind a discontinuity at the wall clock
 * (`playlistContinuation`, `placeFromFrameWalls`). The pictures between the
 * cut and that keyframe are not written. A writer that is already finishing,
 * or not running, has nothing to cut.
 */
function cutWriter(
  entry: LiveEntry,
  broadcast: NmsBroadcast,
  why: string
): number | undefined {
  const hls = hlsOutputOf(entry)
  if (
    hls == null ||
    hls.released ||
    hls.child == null ||
    hls.draining === true ||
    hls.respawnAtKeyframe === true ||
    hls.state === 'stopped' ||
    !entry.ingress.publishing
  ) {
    return undefined
  }
  requireConfig().log(`[live:${entry.liveStreamId}] ${why}`)
  let readers = 0
  const subscribers = broadcast.subscribers
  for (const [id, subscriber] of subscribers ?? []) {
    if (subscriber.streamQuery?.writer !== 'hls') continue
    readers += 1
    try {
      subscriber.close?.()
    } catch {
      // The drain timer takes a writer that will not go.
    }
    // Closed now, not when its socket says so: the packet after the cut
    // must not reach it.
    subscribers?.delete(id)
  }
  drainOutput(hls)
  hls.respawnAtKeyframe = true
  broadcast.flvGopCache?.clear()
  broadcast.rtmpGopCache?.clear()
  report(entry)
  return readers
}

/**
 * Takes a publisher on.
 *
 * A second encoder on the same address never gets here (`publishArrived`). One
 * that spells the address another way has a broadcast to itself, and does.
 * Keeping the first one is what stops two sets of ffmpeg children fighting over
 * one destination key. A first one that had gone quiet was already replaced by
 * `replaceQuietPublisher`.
 */
function accept(entry: LiveEntry, session: NmsSession): void {
  const { log } = requireConfig()
  if (entry.ingress.session != null && entry.ingress.publishing) {
    log(`[live:${entry.liveStreamId}] second publisher ignored`)
    return
  }
  log(`[live:${entry.liveStreamId}] publisher connected`)
  entry.ingress.path = publishPath(session)
  entry.ingress.session = session
  entry.ingress.bytesObserved = 0
  entry.ingress.publishing = true
  entry.ingress.accepted = false
  entry.ingress.bytesAtLastTick = session.inBytes ?? 0
  entry.ingress.bytesReceived = session.inBytes ?? 0
  entry.ingress.receivingPackets = false
  entry.ingress.bytesPerSecond = 0
  entry.ingress.zeroByteTicks = 0
  watchForJumps(entry, session.broadcast)
  readRecording(entry)
  // Its header may have come while its key was looked up.
  if (showsItself(entry) && judge(entry)) return
  startOutputs(entry)
}

/**
 * Turns a publisher away: an unknown key, a revoked one, or one whose window
 * has closed. Said out loud once, because from the encoder's end every refusal
 * looks the same as a network fault.
 */
function refuse(
  session: NmsSession,
  key: string,
  reason = 'unknown key'
): void {
  const { log, onEvent } = requireConfig()
  log(`[live] refused a publish: ${reason}`)
  onEvent({ type: 'rejected', key, reason })
  try {
    session.close?.()
  } catch {
    // Nothing more to do about it.
  }
  try {
    session.socket?.destroy?.()
  } catch {
    // As above.
  }
}

/**
 * The key, however the encoder spelled the address.
 *
 * TS Director and ffmpeg publish to `rtmp://host:port/live/<key>`, which
 * arrives as the app `live` and the stream `<key>`. Streaming software that
 * asks for a **server** and a **key** in two boxes — OBS, most of them —
 * leaves somebody who was handed one URL pasting the whole thing into the
 * server box and nothing into the other, and that arrives as the app
 * `live/<key>` with no stream name at all. It is the same intention, and
 * answering one of them with silence is how an operator loses an afternoon.
 *
 * `undefined` means the publish is not ours to answer for at all.
 */
/**
 * The path the stream is actually published under, exactly as the server has
 * it — trailing slash and all.
 *
 * Not tidied: a reader has to ask for the same string the publisher used, and
 * `/live/<key>/` and `/live/<key>` are two different streams to an RTMP
 * server. `streamPath` is what it matched on, so it is what to subscribe to.
 */
function publishPath(session: NmsSession): string | undefined {
  const path = session.streamPath ?? ''
  if (path !== '') return path.replace(/^\/+/, '')
  const app = session.streamApp ?? ''
  const name = session.streamName ?? ''
  if (app === '') return undefined
  return name === '' ? app : `${app}/${name}`
}

export function keyFromSession(
  session: { streamApp?: string; streamName?: string },
  app: string
): string | undefined {
  const streamApp = (session.streamApp ?? '').replace(/\/+$/, '')
  const name = (session.streamName ?? '').replace(/\/+$/, '')
  if (streamApp === app) return name
  if (!streamApp.startsWith(`${app}/`)) return undefined
  // `live/<key>` with the key box left empty. Anything deeper than that is an
  // address we do not understand, and guessing at it would be worse.
  return name === '' ? streamApp.slice(app.length + 1) : undefined
}

/**
 * node-media-server's `postPublish`: a publish has started on some path.
 *
 * Synchronous up to the lookup, because the server checks for a publisher
 * already on the path the moment this returns: a quiet one has to be released
 * before then for the newcomer to get through. A newcomer that finds one still
 * there is about to be rejected, and is left at that: its key is not looked up,
 * so nothing is said on the row of the camera that holds it.
 */
function publishArrived(session: NmsSession): void {
  const { app, log } = requireConfig()
  const key = keyFromSession(session, app)
  if (key == null) return
  if (!isPublishableKey(key)) {
    refuse(session, '')
    return
  }
  const entry = entries.get(key)
  if (entry != null) replaceQuietPublisher(entry, session)
  if (session.broadcast != null) {
    const { publisher } = session.broadcast
    if (publisher != null && publisher !== session) {
      const stream = entry == null ? '' : `:${entry.liveStreamId}`
      log(`[live${stream}] second publisher ignored`)
      return
    }
    openLine(session, session.broadcast)
  }
  const resolve = requireConfig().resolve
  // Cached keys also need current authority before each new connection.
  if (entry != null && resolve == null) {
    accept(entry, session)
    return
  }
  if (resolve == null) {
    refuse(session, key)
    return
  }
  // Resolve both fresh and cached keys; the controller checks current authority.
  resolve(key).then(
    spec => {
      if (spec == null) {
        refuse(session, key)
        return
      }
      // A sentence rather than a stream: the key is real and this publish is
      // still not allowed — no room on the disk, most likely — and the
      // person holding the encoder is owed the reason.
      if (typeof spec === 'string') {
        refuse(session, key, spec)
        return
      }
      setLive(key, spec)
      const resolved = entries.get(key)
      if (resolved == null) {
        refuse(session, key)
        return
      }
      // It left while its key was looked up. Taken on now, it would hold the
      // key against the camera that came back in the meantime.
      if (
        session.broadcast != null &&
        session.broadcast.publisher !== session
      ) {
        log(
          `[live:${resolved.liveStreamId}] the publisher left while its key was looked up`
        )
        return
      }
      accept(resolved, session)
    },
    (error: unknown) => {
      log(`[live] could not look a key up: ${String(error)}`)
      refuse(session, key)
    }
  )
}

/**
 * node-media-server's `prePlay`: a reader is about to join a broadcast, which
 * may have had no publish yet. Wrapped, it takes nothing the reader sends.
 */
function readerArrived(session: NmsSession): void {
  if (session.broadcast != null) wrapBroadcast(session.broadcast)
}

/** node-media-server's `donePublish`: the publisher on a path has gone. */
function publishGone(session: NmsSession): void {
  const { app, log } = requireConfig()
  const key = keyFromSession(session, app)
  const entry =
    key != null && isPublishableKey(key) ? entries.get(key) : undefined
  if (entry == null) return
  if (entry.ingress.session !== session) return
  log(`[live:${entry.liveStreamId}] publisher disconnected`)
  // The server keeps a reader connected after its publisher has gone, so
  // ffmpeg would sit waiting for video that is never coming and have to be
  // killed — losing the segment it was part way through, which is the last
  // few seconds of the game. Ending the reader gives it the end of the
  // stream instead, and it closes its own playlist.
  endSubscribers(session)
  observeReceivedBytes(entry.ingress)
  entry.ingress.publishing = false
  entry.ingress.receivingPackets = false
  entry.ingress.bytesPerSecond = 0
  entry.ingress.zeroByteTicks = 0
  entry.ingress.session = undefined
  stopOutputs(entry, 'publisher disconnected', true)
  requireConfig().onEvent({
    type: 'publishEnded',
    key: entry.key,
    liveStreamId: entry.liveStreamId,
    reason: 'The stream ended'
  })
  report(entry)
}

export function startIngest(): boolean {
  const { bindHost, port, app, log } = requireConfig()
  if (nmsInstance != null) return true

  let NodeMediaServer: NmsCtor
  try {
    NodeMediaServer = require('node-media-server') as NmsCtor
  } catch (error) {
    log(
      `live ingest disabled: node-media-server did not load: ${String(error)}`
    )
    return false
  }

  try {
    // NMS tests the port for truthiness when constructing its listener.
    // Create that listener, then let listen(0) allocate the test's free port.
    const rtmp = { port: port === 0 ? 1 : port }
    nmsInstance = new NodeMediaServer({ bind: bindHost, rtmp })
    rtmp.port = port
  } catch (error) {
    log(`live ingest disabled: ${String(error)}`)
    return false
  }

  nmsInstance.on('prePlay', readerArrived)
  nmsInstance.on('postPublish', publishArrived)
  nmsInstance.on('donePublish', publishGone)
  publishEmitter = (
    require('node-media-server/src/core/context.js') as {
      eventEmitter: NonNullable<typeof publishEmitter>
    }
  ).eventEmitter

  // node-media-server listens without an `error` listener of its own, so a
  // port somebody else holds would be an uncaught exception. Held here, it is
  // the answer `ingestBound` gives instead.
  const listener = nmsInstance.rtmpServer?.tcpServer
  bound =
    listener == null
      ? Promise.resolve(new Error('no RTMP listener was created'))
      : new Promise(resolve => {
          const onListening = (): void => {
            listener.off('error', onError)
            resolve(true)
          }
          const onError = (error: Error): void => {
            listener.off('listening', onListening)
            log(
              `live ingest failed to bind ${bindHost}:${port}: ${String(error)}`
            )
            resolve(error)
          }
          listener.once('listening', onListening)
          listener.once('error', onError)
        })

  try {
    nmsInstance.run()
  } catch (error) {
    log(`live ingest failed to start: ${String(error)}`)
    publishEmitter.off('prePlay', readerArrived)
    publishEmitter.off('postPublish', publishArrived)
    publishEmitter.off('donePublish', publishGone)
    publishEmitter = undefined
    nmsInstance = undefined
    bound = undefined
    return false
  }

  pollTimer = setInterval(pollSampler, SAMPLE_INTERVAL_MS)
  pollTimer.unref?.()
  log(`live ingest on rtmp://${bindHost}:${port}/${app}/{key}`)
  return true
}

/**
 * Whether this process's own RTMP listener is accepting.
 *
 * Its own: a TCP connect to the port would be answered by whoever holds it,
 * which is exactly the case — a leftover server, another seat — that has to
 * read as not listening.
 */
export function rtmpBound(): boolean {
  return nmsInstance?.rtmpServer?.tcpServer?.listening === true
}

/** The actual port, including a listener allocated with port zero. */
export function ingestPort(): number | undefined {
  const address = nmsInstance?.rtmpServer?.tcpServer?.address()
  return address != null && typeof address !== 'string'
    ? address.port
    : undefined
}

/**
 * Listed fragments that the current writer has placed on the timeline.
 *
 * The uploader asks on every tick, for every stream. One `stat` answers while
 * the playlist, the writer and its placement are as they were at the last
 * read; a change reads only what the playlist added (`playlistTail`), and the
 * answer is a view of it, so no change costs more late in a game than early.
 */
export function finalSegments(liveStreamId: string): FinalPieces | undefined {
  const entry = [...entries.values()].find(
    entry => entry.liveStreamId === liveStreamId
  )
  const output = entry?.outputs.find(output => output.kind === 'hls')
  if (
    entry == null ||
    output == null ||
    (output.child == null && output.preparing !== true)
  )
    return undefined
  const first = output.firstSegmentNumber ?? 0
  const placement = output.placement
  const stamped = placement?.stamped.size ?? 0
  let info: { size: number; mtimeMs: number } | undefined
  try {
    info = statSync(`${entry.hlsDir}/${LIVE_PLAYLIST_NAME}`)
  } catch {
    info = undefined
  }
  const held = output.finalRead
  if (
    info != null &&
    held?.size === info.size &&
    held.mtimeMs === info.mtimeMs &&
    held.first === first &&
    held.placement === placement &&
    held.stamped === stamped
  )
    return held.names
  // Read after the stat: a playlist written in between is newer than the
  // stamp held for it, so the next call reads it again.
  let view: PlaylistView | undefined
  try {
    view = playlistTail(`${entry.hlsDir}/${LIVE_PLAYLIST_NAME}`).read()
  } catch {
    view = undefined
  }
  const names = new FinalPieces(
    view,
    first,
    placement == null ? undefined : stampedOrder(placement),
    stamped
  )
  output.finalRead =
    info == null
      ? undefined
      : {
          size: info.size,
          mtimeMs: info.mtimeMs,
          first,
          placement,
          stamped,
          names
        }
  return names
}

/**
 * The order `placement.stamped` took each name in, read on from where it was
 * last read: the set only grows, and its iterator goes on to the names added
 * after it was made, so long as it is never run to its end.
 */
const stampOrders = new WeakMap<
  WriterPlacement,
  { names: Iterator<string>; order: Map<string, number> }
>()

function stampedOrder(placement: WriterPlacement): ReadonlyMap<string, number> {
  let held = stampOrders.get(placement)
  if (held == null) {
    held = { names: placement.stamped.values(), order: new Map() }
    stampOrders.set(placement, held)
  }
  while (held.order.size < placement.stamped.size) {
    const next = held.names.next()
    if (next.done === true) break
    held.order.set(next.value, held.order.size)
  }
  return held.order
}

/**
 * The listed pieces a writer had placed when `finalSegments` was asked: those
 * of an earlier writer (numbered below `first`), and those this one had
 * stamped by then, or every one for a first writer. Asking costs the same
 * however long the playlist is, and the answer stays what it was when given.
 */
export class FinalPieces implements Iterable<string> {
  constructor(
    private readonly view: PlaylistView | undefined,
    private readonly first: number,
    private readonly stampOrder: ReadonlyMap<string, number> | undefined,
    private readonly stamped: number
  ) {}

  has(name: string): boolean {
    if (this.view?.listedAt(name) == null) return false
    if (this.first === 0 || Number(name.slice(3, -4)) < this.first) return true
    const at = this.stampOrder?.get(name)
    return at != null && at < this.stamped
  }

  *[Symbol.iterator](): Iterator<string> {
    const view = this.view
    if (view == null) return
    for (let index = 0; index < view.listedCount; index++) {
      const { name } = view.listed(index)
      if (view.listedAt(name) === index && this.has(name)) yield name
    }
  }
}

/**
 * Waits for the RTMP listener's bind: `true` once it is listening, `false` if
 * it failed, if it has not said within `timeoutMs`, or if nothing was started.
 */
export async function ingestBound(timeoutMs: number): Promise<boolean> {
  const pending = bound
  if (pending == null || nmsInstance == null) return false
  if (rtmpBound()) return true
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<false>(resolve => {
    timer = setTimeout(() => {
      resolve(false)
    }, timeoutMs)
  })
  try {
    const outcome = await Promise.race([pending, late])
    return outcome === true && rtmpBound()
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Stops the ingest and lets go of every child.
 *
 * A process killed outright rather than stopped does not run this — and does
 * not need to. Every child reads from this process's own RTMP port, so the
 * moment it dies their input dies with it and they exit on the end of the
 * stream. That is what keeps a `kill -9` from leaving two writers on one
 * playlist when the server comes back.
 */
export function stopIngest(): void {
  if (pollTimer != null) {
    clearInterval(pollTimer)
    pollTimer = undefined
  }
  // The HLS writer is not signalled. A restart under systemd has already
  // sent it a SIGTERM (KillMode=control-group signals the whole unit), and a
  // second makes FFmpeg write an empty playlist on its way out: the next
  // process then appends to nothing and the game before the restart drops
  // out of the recording. Ending its input finishes it as a publisher
  // leaving does; this process exiting does the same.
  for (const entry of entries.values()) {
    if (entry.ingress.session != null) endSubscribers(entry.ingress.session)
    releaseOutputs(entry, 'shutdown', false)
  }
  entries.clear()
  // node-media-server has no `stop`: its sockets stay bound until they are
  // closed here, and a stopped ingest that still held the port would refuse
  // the next one.
  for (const listener of [
    nmsInstance?.rtmpServer?.tcpServer,
    nmsInstance?.rtmpServer?.tlsServer
  ]) {
    if (listener?.listening === true) {
      listener.close(() => undefined)
    }
  }
  publishEmitter?.off('prePlay', readerArrived)
  publishEmitter?.off('postPublish', publishArrived)
  publishEmitter?.off('donePublish', publishGone)
  publishEmitter = undefined
  nmsInstance = undefined
  bound = undefined
}

/**
 * Test hooks ----------------------------------------------------------------
 *
 * The state machine is the part worth testing and the RTMP server is not, so
 * these drive it directly: a tick of the sampler without a second of real
 * time, a publisher without a socket, and a session without a network.
 */

export function tickSamplerForTest(): void {
  pollSampler()
  // The directory watch and ffmpeg's progress lines call the stamper on a
  // running ingest. A test drives the tick itself, and lists a segment when
  // that watch delivers nothing.
  for (const entry of entries.values()) {
    for (const output of entry.outputs) output.stampSegments?.()
  }
}

export function attachSessionForTest(
  key: string,
  session: {
    id: string
    inBytes?: number
    videoCodec?: number
    close?: () => void
    socket?: { destroy?: () => void }
    broadcast?: {
      donePublish?: (session: unknown) => void
      subscribers?: Map<string, { close?: () => void }>
    }
  }
): void {
  const entry = entries.get(key)
  if (entry == null) return
  entry.ingress.session = session
}

/** A session as node-media-server reports it, for the hooks below. */
export interface TestSession {
  id: string
  streamApp?: string
  streamName?: string
  streamPath?: string
  inBytes?: number
  videoCodec?: number | string
  audioCodec?: number | string
  close?: () => void
  socket?: { destroy?: () => void }
  broadcast?: {
    publisher?: unknown
    donePublish?: (session: never) => void
    broadcastMessage?: (packet: {
      flags: number
      dts: number
      codec_id?: number
      data?: Buffer
      size?: number
    }) => void
    subscribers?: Map<
      string,
      { close?: () => void; streamQuery?: Record<string, unknown> }
    >
    flvGopCache?: { clear: () => void } | null
    rtmpGopCache?: { clear: () => void } | null
  }
}

/** node-media-server's `postPublish`, without the server. */
export function publishArrivedForTest(session: TestSession): void {
  publishArrived(session as NmsSession)
}

/** node-media-server's `donePublish`, without the server. */
export function publishGoneForTest(session: TestSession): void {
  publishGone(session as NmsSession)
}

/**
 * Test seam: what the ingest reports of a key's publisher, and nothing else:
 * no event, no writer. A controller deciding by the report sees this.
 */
export function reportPublishingForTest(
  key: string,
  publishing: boolean
): void {
  const entry = entries.get(key)
  if (entry != null) entry.ingress.publishing = publishing
}

export function forcePublishForTest(key: string, publishing: boolean): void {
  const entry = entries.get(key)
  if (entry == null) return
  if (publishing && !entry.ingress.publishing) {
    entry.ingress.publishing = true
    entry.ingress.accepted = true
    entry.ingress.bytesAtLastTick = 0
    entry.ingress.bytesReceived = 0
    entry.ingress.receivingPackets = false
    entry.ingress.bytesPerSecond = 0
    entry.ingress.zeroByteTicks = 0
    requireConfig().onEvent({
      type: 'publishStarted',
      key: entry.key,
      liveStreamId: entry.liveStreamId,
      codecTag: writerTag(entry)
    })
    startOutputs(entry)
  } else if (!publishing && entry.ingress.publishing) {
    entry.ingress.publishing = false
    entry.ingress.receivingPackets = false
    entry.ingress.bytesPerSecond = 0
    entry.ingress.zeroByteTicks = 0
    stopOutputs(entry, 'test publisher disconnected', true)
    requireConfig().onEvent({
      type: 'publishEnded',
      key: entry.key,
      liveStreamId: entry.liveStreamId,
      reason: 'The stream ended'
    })
  }
}

/** Test-only: the HLS writer a key's output holds now, if any. */
export function writerForTest(key: string): ChildProcess | undefined {
  return entries.get(key)?.outputs.find(output => output.kind === 'hls')?.child
}

/** Test-only: forget everything, so one test cannot see another's streams. */
export function resetForTest(): void {
  for (const entry of entries.values()) {
    releaseOutputs(entry, 'test reset')
    // Its writers go later, and each reports as it does. A publish that was
    // never accepted is one `report` says nothing of.
    entry.ingress.publishing = true
    entry.ingress.accepted = false
  }
  entries.clear()
  if (pollTimer != null) {
    clearInterval(pollTimer)
    pollTimer = undefined
  }
}
