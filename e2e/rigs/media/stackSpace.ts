import { BlockedError } from '../../core/result'
import type { HarnessContext, StackControl } from '../../core/spec'
import type { PatternPixels } from '../playback/testPattern'

/**
 * The media work a recording scenario needs done on the stack itself, where
 * the API, its database and its Space are: each is one call to the stack's
 * `remux` control route, which runs it there and answers what it did. A
 * test never reaches the stack's droplet, database or Space keys itself.
 *
 * The route takes `{ action, ... }`:
 *
 *   programme   { seconds, path }      encodes a test programme (HEVC with
 *                                      sound, keyed every 2 s) and serves it
 *                                      on the pages stand-in at `path`
 *                                      → { path, bytes }
 *   single-file { videoId, gameId, title, startAt, seconds }
 *                                      a programme remuxed to one video.mp4
 *                                      under videos/<videoId>/, and its row,
 *                                      as every upload before segments was
 *                                      → { videoId }
 *   segment     { args }               `segmentSpaceVideos` with `args`
 *                                      → { output }
 *   objects     { prefix }             the Space's objects under `prefix`
 *                                      → { objects: [{ key, size }] }
 *   play        { gameId, battingTeamId, videoId, secondsIn, atBatIndex }
 *                                      a play `secondsIn` into the video's
 *                                      own clock, so the game lists it as a
 *                                      highlight → { eventId }
 *   machine     {}                     the droplet's size → { vcpus, memGiB }
 *   take        { seconds, path }      a short H.264 take with no B-frames
 *                                      and no sound, on the pages stand-in,
 *                                      and what ffprobe reads of it
 *                                      → { path, bytes, streams, firstDts }
 *   broadcast   { url, script?, stamped?, duration, outages?, stalls?,
 *                 jumps?, lead?, size?, fps?, sound? }
 *                                      the fake broadcaster, on the stack,
 *                                      publishing into its own ingest at the
 *                                      camera URL's app and key, answered
 *                                      once it has planned its start
 *                                      → { id, t0, events }
 *   broadcast-group { broadcasts: [{ url, duration, ... }, ...] }
 *                                      a game's cameras, each as `broadcast`
 *                                      takes it, sharing one T0 however the
 *                                      encode queue orders their encodes
 *                                      → { t0, lead, broadcasts: [...] }
 *   broadcast-status { id }            what it has printed since, whether
 *                                      it waits for an encode slot, and its
 *                                      exit code once it has ended
 *                                      → { events, stderr, queued, exit }
 *   broadcast-stop   { id }            stops it → { events, exit }
 *   ingest-files { videoId }           the ingest's own disk for a live
 *                                      video, and its live settings
 *                                      → { live, names, master }
 *   test-pattern { gameId, label, startAt, title?, seconds?, layout?, wait? }
 *                                      one angle of the test pattern, copied
 *                                      from the media catalogue (never encoded
 *                                      on the stack) and its program video row;
 *                                      a ready one of the game's of that title
 *                                      is answered as it is
 *                                      → TestPatternVideo, or { job }
 *   test-pattern-live { url, label, seconds, mode?, codec?, size?, fps?, flv? }
 *                                      the angle sent live to the camera's
 *                                      app and key; `broadcast-status` and
 *                                      `broadcast-stop` take its id
 *                                      → { id, mode, label, t0, events, ... }
 *   copy-video   { videoId, toVideoId, wait? }
 *                                      a video's objects copied to another
 *                                      video row's place in the stack's Space
 *                                      → { videoId, copied }, or { job }
 *   recording    { gameId, title, startAt, seconds, wait? }
 *                                      the catalogue's 640x360 recording cut
 *                                      to `seconds` and taken in by the app's
 *                                      own ingest, as an upload is
 *                                      → { videoId, durationSec, bytes }, or { job }
 *   media-job    { id }                a `wait: false` action's progress
 *                                      → MediaJob
 *   still        { width, height, source, path }   a PNG, on the pages stand-in
 *   clip         { width, height, fps, seconds, path, sound? }   an H.264 MP4
 *   blob         { bytes, path }       that many zero bytes
 *                                      each → { path, bytes }
 *
 * The long ones (`test-pattern`, `recording`) are asked for with `wait:
 * false` here and polled through `media-job` until they end, so no control
 * call waits on a copy: the wait is on the job moving, not on a clock.
 */
export interface StackMedia {
  programme: (options: {
    seconds: number
    path: string
  }) => Promise<{ path: string; bytes: number }>
  singleFile: (options: {
    videoId: string
    gameId: string
    title: string
    startAt: string
    seconds: number
  }) => Promise<{ videoId: string }>
  segment: (args: string[]) => Promise<string>
  objects: (prefix: string) => Promise<Array<{ key: string; size: number }>>
  play: (options: {
    gameId: string
    battingTeamId: string
    videoId: string
    secondsIn: number
    atBatIndex: number
  }) => Promise<string>
  machine: () => Promise<{ vcpus: number; memGiB: number }>
  /** A take as Director's upload client sends one, made on the stack and served on its pages stand-in. */
  take: (options: { seconds: number; path: string }) => Promise<{
    path: string
    bytes: number
    /** `<type>/<codec>` per stream, as ffprobe names them. */
    streams: string[]
    /** The first packet's decode time, null when ffprobe read none. */
    firstDts: number | null
  }>
  /**
   * The fake broadcaster (`scripts/e2e/scoreboardLog/fakeBroadcaster.mjs`, or
   * with `script: 'outage'` `scripts/e2e/liveOutage/fakeBroadcaster.mjs`)
   * run on the stack, a camera publishing into the stack's own ingest. It
   * answers once the broadcaster has planned its start, T0.
   */
  broadcast: (options: BroadcastOptions) => Promise<Broadcast>
  /**
   * Several broadcasts, a game's angles, whose pictures all start at one T0
   * and so play together, though the stack's encode queue encodes only a
   * few at once. It answers once every member that started has planned.
   */
  broadcastGroup: (options: BroadcastOptions[]) => Promise<BroadcastGroup>
  /** What a broadcast has printed so far, and its exit code once it is over. */
  broadcastStatus: (id: string) => Promise<BroadcastStatus>
  /**
   * Stops a broadcast that is still publishing. With `drop`, a
   * `testPatternLive` is killed: its connection closes with no RTMP goodbye.
   */
  broadcastStop: (
    id: string,
    options?: { drop?: boolean }
  ) => Promise<BroadcastStatus>
  /** What the ingest keeps on its own disk for a live video. */
  ingestFiles: (videoId: string) => Promise<IngestFiles>
  /**
   * One angle of the test pattern as a program video of the game, copied
   * into the stack's Space from the media catalogue and polled until done.
   */
  testPattern: (options: TestPatternOptions) => Promise<TestPatternVideo>
  /**
   * The angle sent live to a camera's `rtmp://` URL for `seconds`, answered
   * once it has sent its first pictures. Stop it with `broadcastStop`.
   */
  testPatternLive: (options: TestPatternLiveOptions) => Promise<Broadcast>
  /** A recording of the game taken in by the app's own ingest, as an upload is. */
  recording: (options: RecordingOptions) => Promise<RecordedVideo>
  /**
   * A video's objects copied within the stack's Space to another video
   * row's place, so that row plays the same recording; polled until done.
   */
  copyVideo: (options: {
    videoId: string
    toVideoId: string
  }) => Promise<{ videoId: string; copied: number }>
  /** A long action's progress. */
  mediaJob: (id: string) => Promise<MediaJob>
  /** A PNG of a lavfi source, on the pages stand-in. */
  still: (options: {
    width: number
    height: number
    source: string
    path: string
  }) => Promise<Served>
  /** An H.264 MP4 of the moving pattern, on the pages stand-in. */
  clip: (options: {
    width: number
    height: number
    fps: number
    seconds: number
    path: string
    sound?: boolean
  }) => Promise<Served>
  /** A file of `bytes` zero bytes, on the pages stand-in. */
  blob: (options: { bytes: number; path: string }) => Promise<Served>
}

/** A file the stack made, served on its pages stand-in at `path`. */
export interface Served {
  path: string
  bytes: number
}

export interface TestPatternOptions {
  gameId: string
  /** The angle: one of `ANGLES` (`rigs/playback/testPattern.ts`). */
  label: string
  /** ISO time the recording began. */
  startAt: string
  /** The video's title; the label unless given. */
  title?: string
  /** `segments` (an upload's today, the default) or `single-file`. */
  layout?: 'segments' | 'single-file'
}

export interface TestPatternVideo {
  videoId: string
  layout: 'segments' | 'single-file'
  durationSec: number
  bytes: number
  objects: number
  /** A ready video of that game and title was there already. */
  reused: boolean
  /** Catalogue objects this call first copied into the stack's Space. */
  staged: number
  /** Objects copied for this video. */
  copied: number
}

export interface TestPatternLiveOptions {
  /** The camera's `rtmp://` URL as the API answered it. */
  url: string
  label: string
  seconds: number
  /** `copy` (the catalogue's 1080p60 HEVC angle as it is, the default) or `encode` (on the stack). */
  mode?: 'copy' | 'encode'
  /** An encode's codec: `h264` unless given, the one a stack encodes in real time. */
  codec?: 'h264' | 'hevc'
  /** An encode's `<width>x<height>` and rate: 1280x720 at 30 unless given; the ingest refuses less than 720p. */
  size?: string
  fps?: number
  /** An encode's pixel format: `yuv420p` unless given; the ingest refuses H.264 in any other. */
  pixels?: PatternPixels
  /** An H.264 encode's form on the wire: FFmpeg's `classic` FLV, or `enhanced` RTMP (`avc1`). */
  flv?: 'classic' | 'enhanced'
}

export interface RecordingOptions {
  gameId: string
  title: string
  startAt: string
  seconds: number
}

export interface RecordedVideo {
  videoId: string
  durationSec: number
  bytes: number
}

export interface MediaJob {
  id: string
  action: string
  state: 'running' | 'done' | 'failed'
  done: number
  total: number
  result?: unknown
  error?: string
  startedAt: number
  /** When it last moved. */
  updatedAt: number
}

/** How long a job may stand still (no step done) before the wait gives up. */
export const MEDIA_JOB_STALL_MS = 5 * 60_000

/**
 * Polls a media job until it is done, answering its result, or throws
 * naming `what` when it fails or stops moving: its `updatedAt` unchanged
 * for `stallMs`. A long copy that keeps moving is waited for, however long.
 */
export async function untilMediaJob(
  media: Pick<StackMedia, 'mediaJob'>,
  id: string,
  what: string,
  options: { stallMs?: number; everyMs?: number } = {}
): Promise<unknown> {
  const stallMs = options.stallMs ?? MEDIA_JOB_STALL_MS
  let last: { updatedAt: number; seenAt: number } | undefined
  for (;;) {
    const job = await media.mediaJob(id)
    if (job.state === 'done') return job.result
    if (job.state === 'failed') {
      throw new Error(
        `${what} failed on the stack: ${job.error ?? 'no reason'}`
      )
    }
    const now = Date.now()
    if (last?.updatedAt !== job.updatedAt) {
      last = { updatedAt: job.updatedAt, seenAt: now }
    } else if (now - last.seenAt >= stallMs) {
      throw new Error(
        `${what} stopped moving on the stack: ${job.done} of ${job.total} done, nothing for ${Math.round(stallMs / 1000)} s`
      )
    }
    await new Promise(resolve => setTimeout(resolve, options.everyMs ?? 2000))
  }
}

/** A stretch of a broadcast: `at` seconds in, for `seconds`. */
export interface BroadcastStretch {
  at: number
  seconds: number
}

/** The fake broadcaster's options, as its command line names them. */
export interface BroadcastOptions {
  /** The camera's `rtmp://` URL as the API answered it; its app and key are kept. */
  url: string
  /** `scoreboard` (the default) or `outage`, the broadcaster's two copies. */
  script?: 'scoreboard' | 'outage'
  stamped?: boolean
  duration: number
  outages?: BroadcastStretch[]
  stalls?: BroadcastStretch[]
  jumps?: BroadcastStretch[]
  lead?: number
  /** `<width>x<height>`. */
  size?: string
  fps?: number
  sound?: boolean
}

/** One line the broadcaster printed: `{ at, event, ... }`. */
export interface BroadcastEvent {
  at: number
  event: string
  [key: string]: unknown
}

export interface BroadcastStatus {
  events: BroadcastEvent[]
  /** The broadcaster's standard error, when the stack sends it. */
  stderr?: string[]
  /** Null while it runs. */
  exit: number | null
  /** Still waiting for one of the stack's encode slots. */
  queued?: boolean
}

export interface Broadcast extends BroadcastStatus {
  id: string
  /** The wall time, in ms, its picture's clock starts at. */
  t0: number
  /**
   * The lead it was given, in seconds: the one asked for, or more when the
   * stack's encode queue plans its T0 later.
   */
  lead?: number
}

/** A group of broadcasts sharing one start. */
export interface BroadcastGroup {
  /** The wall time, in ms, every member's picture's clock starts at. */
  t0: number
  /** Seconds from the request to `t0`. */
  lead: number
  /** Each member, in the order asked, every one's `t0` the group's. */
  broadcasts: Broadcast[]
}

export interface IngestFiles {
  /** The stack's `live` server settings as configured; unset ones take the server's defaults. */
  live: Record<string, unknown>
  /** The file names in the video's live directory, `[]` when it has none. */
  names: string[]
  /** Each of those files' length in bytes. */
  sizes: Record<string, number>
  /** Its `master.m3u8`, `''` when it has none. */
  master: string
}

/** Polls a broadcast until `done` holds of its status, or throws naming `what`. */
export async function untilBroadcast(
  media: Pick<StackMedia, 'broadcastStatus'>,
  id: string,
  what: string,
  done: (status: BroadcastStatus) => boolean,
  options: { timeoutMs?: number; everyMs?: number } = {}
): Promise<BroadcastStatus> {
  const deadline = Date.now() + (options.timeoutMs ?? 600_000)
  for (;;) {
    const status = await media.broadcastStatus(id)
    if (done(status)) return status
    if (status.exit != null) {
      throw new Error(
        `the broadcast ended (exit ${status.exit}) before ${what}: ${JSON.stringify(status.events.slice(-3))}${status.stderr == null || status.stderr.length === 0 ? '' : `; it said: ${status.stderr.slice(0, 10).join(' | ')}`}`
      )
    }
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise(resolve => setTimeout(resolve, options.everyMs ?? 1000))
  }
}

/** The stack's control routes, or blocked: these scenarios need them. */
export function stackControl(ctx: HarnessContext): StackControl {
  const control = ctx.stack.control
  if (control == null) {
    throw new BlockedError('this stack has no control routes for its media')
  }
  return control
}

/** The stack's API, where the apps send their uploads. */
export function stackApi(ctx: HarnessContext): string {
  return `${ctx.stack.origin.replace(/\/+$/, '')}/api/v1`
}

/**
 * The media actions above, over the stack's `remux` route. A media job is
 * polled every `jobEveryMs` (2 s).
 */
export function stackMedia(
  control: Pick<StackControl, 'remux'>,
  options: { jobEveryMs?: number } = {}
): StackMedia {
  const every = { everyMs: options.jobEveryMs ?? 2000 }
  const call = async (action: string, body: object): Promise<any> =>
    await control.remux({ action, ...body })
  const media: StackMedia = {
    programme: async options => await call('programme', options),
    singleFile: async options => await call('single-file', options),
    segment: async args =>
      ((await call('segment', { args })) as { output: string }).output,
    objects: async prefix =>
      (
        (await call('objects', { prefix })) as {
          objects: Array<{ key: string; size: number }>
        }
      ).objects,
    play: async options =>
      ((await call('play', options)) as { eventId: string }).eventId,
    machine: async () => await call('machine', {}),
    take: async options => await call('take', options),
    broadcast: async options => await call('broadcast', options),
    broadcastGroup: async broadcasts =>
      await call('broadcast-group', { broadcasts }),
    broadcastStatus: async id => await call('broadcast-status', { id }),
    broadcastStop: async (id, options = {}) =>
      await call('broadcast-stop', { id, ...options }),
    ingestFiles: async videoId => await call('ingest-files', { videoId }),
    testPattern: async options => {
      const { job } = (await call('test-pattern', {
        ...options,
        wait: false
      })) as { job: string }
      return (await untilMediaJob(
        media,
        job,
        `the test pattern's ${options.label}`,
        every
      )) as TestPatternVideo
    },
    testPatternLive: async options => await call('test-pattern-live', options),
    recording: async options => {
      const { job } = (await call('recording', {
        ...options,
        wait: false
      })) as { job: string }
      return (await untilMediaJob(
        media,
        job,
        `the recording ${options.title}`,
        every
      )) as RecordedVideo
    },
    copyVideo: async options => {
      const { job } = (await call('copy-video', {
        ...options,
        wait: false
      })) as { job: string }
      return (await untilMediaJob(
        media,
        job,
        `the copy of ${options.videoId}`,
        every
      )) as { videoId: string; copied: number }
    },
    mediaJob: async id => await call('media-job', { id }),
    still: async options => await call('still', options),
    clip: async options => await call('clip', options),
    blob: async options => await call('blob', options)
  }
  return media
}
