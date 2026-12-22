import { createHash } from 'node:crypto'
import {
  createWriteStream,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream as WebReadableStream } from 'node:stream/web'

import { makeId } from '../../src/common/ids'
import { makeDatabase } from '../../src/server/db/database'
import {
  copyObject,
  putObjectFile,
  SpaceRefusal,
  type UploadAccess
} from '../../src/server/media/images'
import { ingestVideoFile } from '../../src/server/media/ingestFile'
import { presignGetUrl } from '../../src/server/media/presign'
import type { SpaceSettings } from '../../src/server/media/spacesHls'
import {
  contentTypeFor,
  eachInFlight,
  listSpaceObjectEntries,
  type SpaceObjectEntry,
  withSpaceRetry
} from '../../src/server/media/spacesVideo'
import {
  newSpaceSecret,
  uploadHeadersFor,
  videoPrefix
} from '../../src/server/media/videoPrefix'
import type { StackDatabase } from './database'
import { RemuxError } from './remux'

/**
 * The stack's media made from the catalogue: media encoded once, on a Mac,
 * kept public in the dev Space under a prefix named for its index's sha256
 * (`e2e/faults/mediaCatalogue.json` names it; `stackMediaCatalogue.ts` makes
 * it), and copied into the stack's own Space when a scenario asks, so a
 * stack never encodes a long recording itself (S20: ten FFmpegs on a stack
 * starved Caddy and the API). Actions of the fault server's `remux` route
 * (`remux.ts`); `e2e/rigs/media/stackSpace.ts` is their client.
 *
 *   test-pattern { gameId, label, startAt, title?, seconds?, layout?,
 *                  videoId?, wait? }
 *                one angle of the test pattern (`rigs/playback/testPattern.ts`:
 *                1080p60 HEVC, the frame counter, the angle's name and the
 *                media clock burned in) as a program video of the game:
 *                its objects copied into the stack's Space and its row
 *                written. `layout` is `segments` (an upload's today, under a
 *                secret path) or `single-file` (one video.mp4, the uploads'
 *                shape before segments). Idempotent: a ready program video
 *                of the game with that title is answered as it is.
 *                → { videoId, layout, durationSec, bytes, objects, reused,
 *                    staged, copied }
 *   recording    { gameId, title, startAt, seconds, wait? }
 *                the catalogue's recording (640x360 30 fps H.264 and sound,
 *                the sponsor scenarios' clip) cut to `seconds` without
 *                encoding, then taken in by the app's own `ingestVideoFile`
 *                as an upload is: remuxed, put in the Space, verified, its
 *                row written and the game's sponsor logos assigned
 *                → { videoId, durationSec, bytes }
 *   copy-video   { videoId, toVideoId, wait? }
 *                a video's objects copied within the stack's Space to
 *                another video's place (its own id and secret), pieces
 *                first, then the playlists that list them, with the access
 *                headers an upload's have: a second game's row of the same
 *                recording (`rigs/scoring/importV1.ts`) then plays it
 *                → { videoId, copied }
 *   media-job    { id }   a long action asked for with `wait: false`
 *                → { id, action, state, done, total, result?, error?,
 *                    startedAt, updatedAt }
 *
 * Copies. The catalogue's objects are copied once per stack into the
 * stack's Space under `e2e-media/<index sha256's first 16>/`, by a
 * CopyObject across buckets when the stack's key may read the dev Space,
 * else by reading each public object and putting it; each video's objects
 * are then copied within the stack's Space, which its key always may, with
 * the access headers an upload's have.
 *
 * `wait: false` answers `{ job }` at once and the work goes on; the client
 * polls `media-job` until it is done, so no control call waits on a copy
 * (S16: a flat 120 s cut a long remux).
 */

/**
 * Where the catalogue's objects are: `mediaCatalogue.json`, and the dev Space's
 * bucket, which no commit may name (a cloud resource's name), from the fault
 * server's environment, `E2E_MEDIA_BUCKET`, which teamstation-devops writes
 * into the stack's `faults.env`.
 */
export interface MediaCatalogue {
  version: 1
  source: {
    endpoint: string
    bucket: string
    /** No trailing slash: `e2e-fixtures/stack-media/<index sha256>`. */
    prefix: string
    /** Bucket in the path, for a stand-in on localhost. */
    pathStyle?: boolean
  }
  index: { sha256: string; bytes: number }
}

export type MediaLayout = 'segments' | 'single-file'
export const LAYOUTS: readonly MediaLayout[] = ['segments', 'single-file']

/** One packaged angle: its playlist's length, its objects by name and size. */
export interface PackagedLayout {
  durationSec: number
  bytes: number
  files: Array<[name: string, bytes: number]>
}

/** What the catalogue holds: `index.json` beside its objects. */
export interface MediaIndex {
  testPattern: {
    width: number
    height: number
    fps: number
    codecs: string
    /** The length each angle was encoded at, before packaging. */
    durationSec: number
    angles: Record<string, Partial<Record<MediaLayout, PackagedLayout>>>
  }
  recording: {
    name: string
    bytes: number
    durationSec: number
    width: number
    height: number
    fps: number
    codecs: string
  }
}

/** An object's key relative to the catalogue's prefix. */
export function patternKey(
  label: string,
  layout: MediaLayout,
  name: string
): string {
  return `test-pattern/${label}/${layout}/${name}`
}

export function recordingKey(name: string): string {
  return `recording/${name}`
}

/** The public URL of an object of the dev Space's catalogue. */
export function publicUrl(
  source: MediaCatalogue['source'],
  key: string
): string {
  const endpoint = new URL(source.endpoint)
  const path = `${source.prefix}/${key}`
    .split('/')
    .map(encodeURIComponent)
    .join('/')
  return source.pathStyle === true
    ? `${endpoint.origin}/${source.bucket}/${path}`
    : `${endpoint.protocol}//${source.bucket}.${endpoint.host}/${path}`
}

/** Where a stack keeps its copy of the catalogue, under its own Space. */
export function stagedPrefix(catalogue: MediaCatalogue): string {
  return `e2e-media/${catalogue.index.sha256.slice(0, 16)}/`
}

/** A long action's state, as `media-job` answers it. */
export interface MediaJob {
  id: string
  action: string
  state: 'running' | 'done' | 'failed'
  /** Objects copied (or steps done) out of `total`. */
  done: number
  total: number
  result?: unknown
  error?: string
  startedAt: number
  /** When it last moved: a client waits while this keeps changing. */
  updatedAt: number
}

/** What a job's work reports as it goes. */
export interface Progress {
  add: (total: number) => void
  step: () => void
}

export interface StackMediaDeps {
  /** The checkout's catalogue, `e2e/faults/mediaCatalogue.json`. */
  catalogue: () => MediaCatalogue
  /** Its index, `indexReader`'s. */
  index: () => Promise<MediaIndex>
  /** The stack's own Space, from its server config. */
  space: () => SpaceSettings | undefined
  database?: StackDatabase
  /** For the catalogue's public objects. */
  fetch: typeof fetch
  /** A CopyObject across buckets: false when the stack's key may not read the source. */
  copyAcross: (options: {
    space: SpaceSettings
    sourceBucket: string
    sourceKey: string
    key: string
    contentType: string
  }) => Promise<boolean>
  /** A CopyObject within the stack's Space, `copyObject`. */
  copyWithin: (
    options: {
      space: SpaceSettings
      sourceKey: string
      key: string
      contentType: string
      size: number
    } & UploadAccess
  ) => Promise<void>
  putFile: (options: {
    space: SpaceSettings
    key: string
    path: string
    contentType: string
  }) => Promise<void>
  list: (space: SpaceSettings, prefix: string) => Promise<SpaceObjectEntry[]>
  /** A Space call again on a transient failure, `withSpaceRetry`. */
  retry: <T>(work: () => Promise<T>) => Promise<T>
  /** FFmpeg's path and a niced run of it. */
  ffmpeg: () => string
  run: (file: string, args: string[]) => Promise<{ stdout: string }>
  /** The app's `ingestVideoFile`, on the stack's database and Space. */
  ingest?: (options: {
    space: SpaceSettings
    file: string
    gameId: string
    title: string
    startAt: Date
  }) => Promise<{ videoId: string; bytes: number; durationSec: number }>
  scratch: string
  makeVideoId: () => string
  makeSecret: () => string
  makeJobId: () => string
  now: () => number
  log: (line: string) => void
}

/** Copies running at once, across and within the stack's Space. */
export const COPIES_IN_FLIGHT = 16

const ID = /^[A-Za-z0-9_-]{1,64}$/
const LABEL = /^[A-Za-z0-9 ._-]{1,32}$/
/** How far a test pattern's `seconds` may be from the encoded length. */
const SECONDS_SLACK = 1
/** The most a recording's cut may be, in seconds: the source's length rules below that. */
const MAX_RECORDING_SECONDS = 4 * 3600
/** Finished jobs are forgotten after this many. */
const KEPT_JOBS = 200

function bad(message: string): never {
  throw new RemuxError(400, message)
}

function text(
  body: Record<string, unknown>,
  name: string,
  shape: RegExp = ID
): string {
  const value = body[name]
  if (typeof value !== 'string' || !shape.test(value)) {
    bad(`${name} is not a valid ${name}`)
  }
  return value
}

function time(body: Record<string, unknown>, name: string): Date {
  const at = new Date(String(body[name]))
  if (body[name] == null || Number.isNaN(at.getTime())) bad(`${name} is a time`)
  return at
}

function wanted(body: Record<string, unknown>): boolean {
  if (body.wait != null && typeof body.wait !== 'boolean') {
    bad('wait is true or false')
  }
  return body.wait !== false
}

const sha256 = (bytes: Uint8Array): string =>
  createHash('sha256').update(bytes).digest('hex')

/** The catalogue actions over `deps`, by action name. */
export function stackMediaActions(
  deps: StackMediaDeps
): Record<string, (body: Record<string, unknown>) => Promise<unknown>> {
  const jobs = new Map<string, MediaJob>()
  /** Work in flight by what it makes, so a second ask joins the first. */
  const making = new Map<string, Promise<unknown>>()
  /** Whether the stack's key was refused a copy across buckets. */
  let acrossRefused = false
  /** The catalogue's objects already in the stack's Space, by key, with their sizes: listed once. */
  let staged: Promise<Map<string, number>> | undefined
  /** The recording's source on this machine, fetched once. */
  let recordingFile: Promise<string> | undefined

  const space = (): SpaceSettings => {
    const found = deps.space()
    if (found?.bucket == null || found.bucket === '') {
      throw new RemuxError(501, 'the stack has no Space configured')
    }
    return found
  }
  const database = (): StackDatabase => {
    if (deps.database == null) {
      throw new RemuxError(
        501,
        'this fault server has no database: start it with DATABASE_URL'
      )
    }
    return deps.database
  }

  const theIndex = deps.index

  /** `work` once for `key` at a time: a second ask while it runs joins it. */
  const once = async <T>(key: string, work: () => Promise<T>): Promise<T> => {
    const running = making.get(key)
    if (running != null) return (await running) as T
    const started = work().finally(() => {
      making.delete(key)
    })
    making.set(key, started)
    return await started
  }

  /**
   * Puts the catalogue's objects at `keys` (relative, with their sizes) into
   * the stack's Space under `stagedPrefix`, unless already there at that
   * size. Answers how many it copied.
   */
  const stage = async (
    target: SpaceSettings,
    keys: Array<[key: string, bytes: number]>,
    progress: Progress
  ): Promise<number> => {
    const catalogue = deps.catalogue()
    const prefix = stagedPrefix(catalogue)
    staged ??= deps
      .retry(async () => await deps.list(target, prefix))
      .then(listed => new Map(listed.map(entry => [entry.key, entry.size])))
      .catch((error: unknown) => {
        staged = undefined
        throw error
      })
    const held = await staged
    const missing = keys.filter(
      ([key, bytes]) => held.get(prefix + key) !== bytes
    )
    progress.add(missing.length)
    await eachInFlight(missing, COPIES_IN_FLIGHT, async ([key, bytes]) => {
      await deps.retry(async () => {
        await copyIn(target, catalogue, key, prefix + key)
      })
      held.set(prefix + key, bytes)
      progress.step()
    })
    return missing.length
  }

  /** One catalogue object into the stack's Space at `to`. */
  const copyIn = async (
    target: SpaceSettings,
    catalogue: MediaCatalogue,
    key: string,
    to: string
  ): Promise<void> => {
    const contentType = contentTypeFor(key)
    if (!acrossRefused) {
      const copied = await deps.copyAcross({
        space: target,
        sourceBucket: catalogue.source.bucket,
        sourceKey: `${catalogue.source.prefix}/${key}`,
        key: to,
        contentType
      })
      if (copied) return
      // Copies in flight learn it together; it is said once.
      if (!acrossRefused) {
        deps.log(
          'stack media: the stack’s key may not copy from the dev Space, so each object is read and put'
        )
      }
      acrossRefused = true
    }
    const dir = mkdtempSync(join(deps.scratch, 'stage-'))
    try {
      const file = join(dir, 'object')
      await download(publicUrl(catalogue.source, key), file)
      await deps.putFile({ space: target, key: to, path: file, contentType })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  /** A public object to `file`. */
  const download = async (url: string, file: string): Promise<void> => {
    const response = await deps.fetch(url)
    if (!response.ok || response.body == null) {
      await response.body?.cancel()
      throw new RemuxError(502, `${url} answered ${response.status}`)
    }
    await pipeline(
      Readable.fromWeb(response.body as WebReadableStream),
      createWriteStream(file)
    )
  }

  /** A job for `work`, answered as `{ job }` or, when `wait`, as its result. */
  const asJob = async (
    action: string,
    wait: boolean,
    work: (progress: Progress) => Promise<unknown>
  ): Promise<unknown> => {
    const job: MediaJob = {
      id: deps.makeJobId(),
      action,
      state: 'running',
      done: 0,
      total: 0,
      startedAt: deps.now(),
      updatedAt: deps.now()
    }
    jobs.set(job.id, job)
    for (const id of jobs.keys()) {
      if (jobs.size <= KEPT_JOBS) break
      if (jobs.get(id)?.state !== 'running') jobs.delete(id)
    }
    const progress: Progress = {
      add: total => {
        job.total += total
        job.updatedAt = deps.now()
      },
      step: () => {
        job.done++
        job.updatedAt = deps.now()
      }
    }
    const finished = work(progress).then(
      result => {
        job.state = 'done'
        job.result = result
        job.updatedAt = deps.now()
        return result
      },
      (error: unknown) => {
        job.state = 'failed'
        job.error = error instanceof Error ? error.message : String(error)
        job.updatedAt = deps.now()
        deps.log(`stack media: ${action} ${job.id} failed: ${job.error}`)
        throw error
      }
    )
    if (wait) return await finished
    finished.catch(() => undefined)
    return { job: job.id }
  }

  const testPattern = async (
    body: Record<string, unknown>,
    progress: Progress
  ): Promise<unknown> => {
    const gameId = text(body, 'gameId')
    const label = text(body, 'label', LABEL)
    const title = body.title == null ? label : text(body, 'title', LABEL)
    const startAt = time(body, 'startAt')
    const layout = (body.layout ?? 'segments') as MediaLayout
    if (!LAYOUTS.includes(layout)) bad(`layout is ${LAYOUTS.join(' or ')}`)
    const videoId = body.videoId == null ? undefined : text(body, 'videoId')
    const target = space()
    const db = database()
    const found = await theIndex()
    const angle = found.testPattern.angles[label]
    if (angle == null) {
      bad(`label is one of ${Object.keys(found.testPattern.angles).join(', ')}`)
    }
    const packaged = angle[layout]
    if (packaged == null) {
      throw new RemuxError(501, `the catalogue has no ${layout} ${label}`)
    }
    if (body.seconds != null) {
      const seconds = body.seconds
      if (
        typeof seconds !== 'number' ||
        Math.abs(seconds - found.testPattern.durationSec) > SECONDS_SLACK
      ) {
        bad(
          `seconds is the catalogue's length, ${found.testPattern.durationSec}: a test pattern is copied, never encoded on the stack`
        )
      }
    }
    return await once(`test-pattern\n${gameId}\n${title}`, async () => {
      const existing = await db.query(
        `SELECT id, duration_sec, size_bytes FROM videos
          WHERE game_id = $1 AND title = $2 AND kind = 'program'
            AND status = 'ready' AND hidden = false
            ${videoId == null ? '' : 'AND id = $3'}
          ORDER BY created_at LIMIT 1`,
        videoId == null ? [gameId, title] : [gameId, title, videoId]
      )
      const row = existing.rows[0]
      if (row != null) {
        return {
          videoId: String(row.id),
          layout,
          durationSec: Number(row.duration_sec),
          bytes: Number(row.size_bytes),
          objects: packaged.files.length,
          reused: true,
          staged: 0,
          copied: 0
        }
      }
      const relative = packaged.files.map(([name, bytes]): [string, number] => [
        patternKey(label, layout, name),
        bytes
      ])
      const stagedNow = await once(
        `stage\n${label}\n${layout}`,
        async () => await stage(target, relative, progress)
      )
      const id = videoId ?? deps.makeVideoId()
      const secret = layout === 'segments' ? deps.makeSecret() : null
      const video = { id, spaceSecret: secret }
      const prefix = stagedPrefix(deps.catalogue())
      progress.add(packaged.files.length)
      // Pieces first, then the playlists that list them, as an upload puts them.
      const copy = async ([name, bytes]: [string, number]): Promise<void> => {
        await deps.retry(async () => {
          await deps.copyWithin({
            space: target,
            sourceKey: prefix + patternKey(label, layout, name),
            key: `${videoPrefix(video)}${name}`,
            contentType: contentTypeFor(name),
            size: bytes,
            ...uploadHeadersFor(secret, name)
          })
        })
        progress.step()
      }
      const playlist = ([name]: [string, number]): boolean =>
        name.endsWith('.m3u8')
      await eachInFlight(
        packaged.files.filter(file => !playlist(file)),
        COPIES_IN_FLIGHT,
        copy
      )
      await eachInFlight(
        packaged.files.filter(playlist),
        COPIES_IN_FLIGHT,
        copy
      )
      const listed = await deps.retry(
        async () => await deps.list(target, videoPrefix(video))
      )
      const sizes = new Map(listed.map(entry => [entry.key, entry.size]))
      const short = packaged.files.filter(
        ([name, bytes]) => sizes.get(`${videoPrefix(video)}${name}`) !== bytes
      )
      if (short.length > 0) {
        throw new RemuxError(
          502,
          `${short.length} of ${packaged.files.length} objects of ${label} did not arrive whole, ${short[0][0]} first`
        )
      }
      await db.query(
        `INSERT INTO videos (id, game_id, kind, title, storage, status, start_at,
           start_at_source, duration_sec, width, height, codecs, num_cameras,
           hidden, size_bytes, spaces_verified_at, space_secret, created_at,
           updated_at)
         VALUES ($1, $2, 'program', $3, 'spaces', 'ready', $4, 'distributor',
           $5, $6, $7, $8, 1, false, $9, now(), $10, now(), now())
         ON CONFLICT (id) DO NOTHING`,
        [
          id,
          gameId,
          title,
          startAt.toISOString(),
          packaged.durationSec,
          found.testPattern.width,
          found.testPattern.height,
          found.testPattern.codecs,
          String(packaged.bytes),
          secret
        ]
      )
      return {
        videoId: id,
        layout,
        durationSec: packaged.durationSec,
        bytes: packaged.bytes,
        objects: packaged.files.length,
        reused: false,
        staged: stagedNow,
        copied: packaged.files.length
      }
    })
  }

  /** The recording's source on this machine, fetched once and checked for length. */
  const recordingSource = async (found: MediaIndex): Promise<string> => {
    recordingFile ??= (async () => {
      const catalogue = deps.catalogue()
      const dir = join(deps.scratch, 'recording')
      mkdirSync(dir, { recursive: true })
      const file = join(dir, found.recording.name)
      await download(
        publicUrl(catalogue.source, recordingKey(found.recording.name)),
        file
      )
      const size = statSync(file).size
      if (size !== found.recording.bytes) {
        throw new RemuxError(
          502,
          `the catalogue's recording is ${size} bytes, not ${found.recording.bytes}`
        )
      }
      return file
    })().catch((error: unknown) => {
      recordingFile = undefined
      throw error
    })
    return await recordingFile
  }

  const recording = async (
    body: Record<string, unknown>,
    progress: Progress
  ): Promise<unknown> => {
    const gameId = text(body, 'gameId')
    const title = text(body, 'title', LABEL)
    const startAt = time(body, 'startAt')
    const seconds = body.seconds
    if (
      typeof seconds !== 'number' ||
      !Number.isFinite(seconds) ||
      seconds < 1 ||
      seconds > MAX_RECORDING_SECONDS
    ) {
      bad(`seconds is a number of seconds, 1 to ${MAX_RECORDING_SECONDS}`)
    }
    const target = space()
    if (deps.ingest == null) {
      throw new RemuxError(
        501,
        'this fault server has no database: start it with DATABASE_URL'
      )
    }
    const found = await theIndex()
    if (seconds > found.recording.durationSec) {
      bad(
        `seconds is at most the catalogue's recording, ${found.recording.durationSec}`
      )
    }
    progress.add(3)
    const source = await recordingSource(found)
    progress.step()
    const dir = mkdtempSync(join(deps.scratch, 'recording-'))
    try {
      const cut = join(dir, `${title.replace(/\W+/g, '-').toLowerCase()}.mp4`)
      await deps.run(deps.ffmpeg(), cutArgs(source, seconds, cut))
      progress.step()
      const ingested = await deps.ingest({
        space: target,
        file: cut,
        gameId,
        title,
        startAt
      })
      progress.step()
      return ingested
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  /** One video's objects to another's place, as `copy-video` asks. */
  const copyVideo = async (
    body: Record<string, unknown>,
    progress: Progress
  ): Promise<unknown> => {
    const from = text(body, 'videoId')
    const to = text(body, 'toVideoId')
    if (from === to) bad('toVideoId is another video')
    const target = space()
    const db = database()
    const { rows } = await db.query(
      'SELECT id, space_secret FROM videos WHERE id = ANY($1)',
      [[from, to]]
    )
    const pathOf = (id: string): { id: string; spaceSecret: string | null } => {
      const row = rows.find(one => one.id === id)
      if (row == null) throw new RemuxError(404, `no video ${id}`)
      return {
        id,
        spaceSecret: (row.space_secret as string | null) ?? null
      }
    }
    const source = pathOf(from)
    const copy = pathOf(to)
    const prefix = videoPrefix(source)
    const listed = await deps.retry(async () => await deps.list(target, prefix))
    progress.add(listed.length)
    const one = async (entry: SpaceObjectEntry): Promise<void> => {
      const name = entry.key.slice(prefix.length)
      await deps.retry(async () => {
        await deps.copyWithin({
          space: target,
          sourceKey: entry.key,
          key: `${videoPrefix(copy)}${name}`,
          contentType: contentTypeFor(name),
          size: entry.size,
          ...uploadHeadersFor(copy.spaceSecret, name)
        })
      })
      progress.step()
    }
    const playlist = (entry: SpaceObjectEntry): boolean =>
      entry.key.endsWith('.m3u8')
    await eachInFlight(
      listed.filter(entry => !playlist(entry)),
      COPIES_IN_FLIGHT,
      one
    )
    await eachInFlight(listed.filter(playlist), COPIES_IN_FLIGHT, one)
    return { videoId: to, copied: listed.length }
  }

  return {
    'copy-video': async body =>
      await asJob(
        'copy-video',
        wanted(body),
        async progress => await copyVideo(body, progress)
      ),

    'test-pattern': async body =>
      await asJob(
        'test-pattern',
        wanted(body),
        async progress => await testPattern(body, progress)
      ),

    recording: async body =>
      await asJob(
        'recording',
        wanted(body),
        async progress => await recording(body, progress)
      ),

    'media-job': async body => {
      const id = text(body, 'id')
      const job = jobs.get(id)
      if (job == null) throw new RemuxError(404, `no media job ${id}`)
      return { ...job }
    }
  }
}

/**
 * The catalogue's index, read from the dev Space once and checked against
 * the sha256 the catalogue names; read again after a failure.
 */
export function indexReader(
  catalogue: () => MediaCatalogue,
  fetchFn: typeof fetch
): () => Promise<MediaIndex> {
  let index: Promise<MediaIndex> | undefined
  const read = async (): Promise<MediaIndex> => {
    const { source, index: named } = catalogue()
    const url = publicUrl(source, 'index.json')
    const response = await fetchFn(url)
    if (!response.ok) {
      await response.body?.cancel()
      throw new RemuxError(
        502,
        `the media catalogue's index answered ${response.status} at ${url}`
      )
    }
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (sha256(bytes) !== named.sha256) {
      throw new RemuxError(
        502,
        `the media catalogue's index at ${url} is not the one mediaCatalogue.json names`
      )
    }
    return JSON.parse(Buffer.from(bytes).toString('utf8')) as MediaIndex
  }
  return async () => {
    index ??= read().catch((error: unknown) => {
      index = undefined
      throw error
    })
    return await index
  }
}

/** The first `seconds` of `source`, copied, never encoded, with its index first. */
export function cutArgs(
  source: string,
  seconds: number,
  out: string
): string[] {
  return [
    ...['-hide_banner', '-loglevel', 'error', '-y', '-i', source],
    ...['-t', String(seconds), '-map', '0', '-c', 'copy'],
    ...['-movflags', '+faststart', out]
  ]
}

/** What `mediaCatalogue.json` holds: the catalogue without its bucket. */
export type CommittedCatalogue = Omit<MediaCatalogue, 'source'> & {
  source: Omit<MediaCatalogue['source'], 'bucket'>
}

/**
 * The checkout's catalogue in the dev Space's `bucket`, or a 501 naming
 * what the stack lacks when its fault server was given none.
 */
export function readCatalogue(
  checkout: string,
  bucket: string | undefined
): MediaCatalogue {
  if (bucket == null || bucket === '') {
    throw new RemuxError(
      501,
      'this stack names no media catalogue: its fault server has no E2E_MEDIA_BUCKET (teamstation-devops writes the dev Space’s bucket into faults.env)'
    )
  }
  const committed = JSON.parse(
    readFileSync(join(checkout, 'e2e', 'faults', 'mediaCatalogue.json'), 'utf8')
  ) as CommittedCatalogue
  return { ...committed, source: { ...committed.source, bucket } }
}

/**
 * A CopyObject from another bucket into `space`, signed with `space`'s key.
 * False when the key may not read the source (403, AccessDenied); a
 * refusal of any other kind throws, a 5xx as a `SpaceRefusal` a retry takes.
 */
export async function copyAcrossBuckets(
  options: {
    space: SpaceSettings
    sourceBucket: string
    sourceKey: string
    key: string
    contentType: string
  },
  fetchFn: typeof fetch = fetch
): Promise<boolean> {
  const { space, sourceBucket, sourceKey, key, contentType } = options
  const headers = {
    'x-amz-copy-source': `/${sourceBucket}/${sourceKey
      .split('/')
      .map(encodeURIComponent)
      .join('/')}`,
    'x-amz-metadata-directive': 'REPLACE'
  }
  const url = presignGetUrl({
    method: 'PUT',
    endpoint: space.endpoint,
    region: space.region,
    bucket: space.bucket,
    accessKeyId: space.accessKeyId,
    secretAccessKey: space.secretAccessKey,
    key,
    expiresSec: 300,
    pathStyle: space.pathStyle,
    signedHeaders: headers
  })
  const response = await fetchFn(url, {
    method: 'PUT',
    headers: { 'content-type': contentType, ...headers }
  })
  // A copy can fail after the 200 has gone out, with the error in the body.
  const detail = await response.text().catch(() => '')
  if (response.status === 403 || detail.includes('<Code>AccessDenied</Code>')) {
    return false
  }
  if (!response.ok || detail.includes('<Error>')) {
    throw new SpaceRefusal(
      `Copy of ${sourceKey} to ${key} answered ${response.status} ${detail.slice(0, 200)}`,
      response.ok ? 500 : response.status
    )
  }
  return true
}

/** The catalogue actions a stack's fault server runs, on its own checkout, database and Space. */
export function stackCatalogueMedia(options: {
  catalogue: () => MediaCatalogue
  config: () => { space?: SpaceSettings; ffmpegPath?: string }
  database?: StackDatabase
  databaseUrl?: string
  index: () => Promise<MediaIndex>
  run: (file: string, args: string[]) => Promise<{ stdout: string }>
}): ReturnType<typeof stackMediaActions> {
  const { config, databaseUrl } = options
  const ffmpeg = (): string => config().ffmpegPath ?? 'ffmpeg'
  return stackMediaActions({
    catalogue: options.catalogue,
    index: options.index,
    space: () => config().space,
    ...(options.database == null ? {} : { database: options.database }),
    fetch: async (input, init) => await fetch(input, init),
    copyAcross: async copy => await copyAcrossBuckets(copy),
    copyWithin: copyObject,
    putFile: putObjectFile,
    list: async (space, prefix) => await listSpaceObjectEntries(space, prefix),
    retry: async work => await withSpaceRetry(work),
    ffmpeg,
    run: options.run,
    ...(databaseUrl == null
      ? {}
      : {
          ingest: async ({ space, file, gameId, title, startAt }) => {
            const db = makeDatabase(databaseUrl)
            try {
              const ingested = await ingestVideoFile({
                db,
                space,
                ffmpegPath: ffmpeg(),
                file,
                gameId,
                kind: 'program',
                title,
                startAt,
                startAtSource: 'manual',
                log: line => {
                  console.error(`stack media: ${line}`)
                }
              })
              return {
                videoId: ingested.videoId,
                bytes: ingested.bytes,
                durationSec: ingested.probed.durationSec
              }
            } finally {
              await db.destroy()
            }
          }
        }),
    scratch: mkdtempSync(join(tmpdir(), 'e2e-stack-media-')),
    makeVideoId: () => makeId('video'),
    makeSecret: newSpaceSecret,
    makeJobId: () =>
      `mj${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
    now: Date.now,
    log: line => {
      console.error(line)
    }
  })
}
