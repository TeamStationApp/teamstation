import { createHash } from 'node:crypto'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

import type { Request, Response } from 'express'

import { unavailable } from '../../common/errors'
import { SpaceRefusal } from './images'
import { presignGetUrl } from './presign'
import { spaceKey, type SpaceSettings } from './spacesHls'
import { withSpaceRetry } from './spacesVideo'
import { type VideoPath, withoutSecrets } from './videoPrefix'
import { readPart } from './wallClockScan'

/**
 * A recording kept as segments, sent as the one file they make.
 *
 * Its init segment and then each segment, end to end, are a fragmented MP4,
 * so nothing is remuxed and nothing is stored: the pieces are read as they
 * are sent, one at a time. Their lengths are known before the first is read,
 * so the answer has a length and takes a range, and a transfer that broke off
 * goes on from where it was.
 */

/** One object of the recording, and how long it is. */
export interface RecordingPiece {
  file: string
  size: number
}

export interface JoinedRecording {
  /** The init segment, then every segment in the playlist's order. */
  pieces: readonly RecordingPiece[]
  sizeBytes: number
  /** Changes whenever the bytes could. */
  etag: string
  /** Reads `length` bytes of a piece, from `offset`. */
  read: (
    piece: RecordingPiece,
    range: { offset: number; length: number },
    signal: AbortSignal
  ) => Promise<Uint8Array>
}

/** Why a playlist's pieces do not make one file. */
export type NotJoined =
  /** It is not closed yet, so there is more to come. */
  | 'open'
  /**
   * The camera changed how it recorded part way. The two parts have an init
   * segment each, and one MP4 describes only one.
   */
  | 'changes'
  /** It does not list a recording's segments. */
  | 'unknown'

/**
 * The files a media playlist lists, its init segment first.
 *
 * A discontinuity does not stop them making one file. A camera that came back
 * goes on under the same init segment, and its segments were moved on to
 * where the recording's clock had got to (`placeSegmentOnTimeline`).
 */
export function piecesOf(playlist: string): string[] | NotJoined {
  let init: string | undefined
  const segments: string[] = []
  let closed = false
  for (const raw of playlist.split('\n')) {
    const line = raw.trim()
    if (line.startsWith('#EXT-X-MAP:')) {
      const file = /URI="(init(?:\d{6,})?\.mp4)"/.exec(line)?.[1]
      if (file == null || line.includes('BYTERANGE')) return 'unknown'
      if (init != null && file !== init) return 'changes'
      init = file
    } else if (line.startsWith('#EXT-X-BYTERANGE:')) return 'unknown'
    else if (line === '#EXT-X-ENDLIST') closed = true
    else if (line !== '' && !line.startsWith('#')) {
      if (!/^seg\d{6,}\.m4s$/.test(line)) return 'unknown'
      segments.push(line)
    }
  }
  if (init == null || segments.length === 0) return closed ? 'unknown' : 'open'
  return closed ? [init, ...segments] : 'open'
}

/** The recording `pieces` make, each read with `read`. */
export function joinPieces(
  pieces: readonly RecordingPiece[],
  read: JoinedRecording['read']
): JoinedRecording {
  const listed = pieces.map(({ file, size }) => `${file} ${size}`).join('\n')
  return {
    pieces,
    sizeBytes: pieces.reduce((sum, { size }) => sum + size, 0),
    etag: `"${createHash('sha256').update(listed).digest('hex').slice(0, 32)}"`,
    read
  }
}

/** How long a piece's URL is good for: a try at it follows at once. */
const PIECE_URL_TTL_SEC = 300

/**
 * The most read at once. A piece is a few megabytes as a rule, but one is cut
 * only at a keyframe, so an uploaded file with few of them has pieces of any
 * length.
 */
const STRETCH_BYTES = 4 * 1024 * 1024

/** How long one try at a stretch may take. */
const STRETCH_TIMEOUT_MS = 60_000

/**
 * How long the first stretch may take, all its tries together: nothing has
 * been answered until it is read. So a try that hears nothing is the last, and
 * the client asks again. A later stretch may take all its tries.
 */
const FIRST_LIMIT_MS = 20_000

/**
 * How long a transfer may stand with nothing moving before it is cut. A client
 * that stops reading and stays connected, as a paused download does, would
 * otherwise hold its place for ever. It can go on by range while its link is
 * good. A slow transfer that still moves is never cut. It is longer than all
 * the tries at a stretch, so a store that stays silent ends as its own failure,
 * and is logged as one.
 */
const IDLE_LIMIT_MS = 7 * 60_000

/** Reads a piece out of the Space, trying again past a passing failure. */
export function spaceReader(options: {
  space: SpaceSettings
  video: VideoPath
  fetch?: typeof fetch
  /** For a test: how the retries wait. */
  sleep?: (ms: number) => Promise<void>
}): JoinedRecording['read'] {
  const { space, video, sleep } = options
  return async ({ file, size }, { offset, length }, signal) => {
    const whole = offset === 0 && length === size
    return await withSpaceRetry(async () => {
      signal.throwIfAborted()
      const response = await (options.fetch ?? globalThis.fetch)(
        presignGetUrl({
          ...space,
          key: spaceKey(video, file),
          expiresSec: PIECE_URL_TTL_SEC
        }),
        {
          headers: whole
            ? {}
            : { range: `bytes=${offset}-${offset + length - 1}` },
          signal: AbortSignal.any([
            signal,
            AbortSignal.timeout(STRETCH_TIMEOUT_MS)
          ])
        }
      )
      if (response.status !== (whole ? 200 : 206)) {
        await response.body?.cancel()
        throw new SpaceRefusal(
          `${file} answered ${response.status}`,
          response.status
        )
      }
      return exactly(file, new Uint8Array(await response.arrayBuffer()), length)
    }, sleep)
  }
}

/** Reads a piece from the recording's directory on this host. */
export function hostReader(
  pathOf: (file: string) => string
): (
  piece: RecordingPiece,
  range: { offset: number; length: number }
) => Promise<Uint8Array> {
  return async ({ file }, range) =>
    exactly(file, await readPart(pathOf(file), range), range.length)
}

/** The length is already promised, so no other can be sent. */
function exactly(file: string, bytes: Uint8Array, length: number): Uint8Array {
  if (bytes.length !== length)
    throw new Error(`${file} is not the length it was`)
  return bytes
}

/** Bytes `start` to `end` of the recording, both included, in stretches. */
export async function* joinedBytes(
  recording: JoinedRecording,
  start: number,
  end: number,
  signal: AbortSignal
): AsyncGenerator<Uint8Array, void, undefined> {
  let at = 0
  for (const piece of recording.pieces) {
    if (at > end) return
    const stop = Math.min(end - at + 1, piece.size)
    for (
      let offset = Math.max(start - at, 0);
      offset < stop;
      offset += STRETCH_BYTES
    ) {
      const length = Math.min(STRETCH_BYTES, stop - offset)
      yield await recording.read(piece, { offset, length }, signal)
    }
    at += piece.size
  }
}

/**
 * Answers a request with the recording, or the one range of it asked for.
 *
 * The first stretch is read before anything is sent, so a store that cannot be
 * read is a 503. One that fails later cuts the transfer short of its promised
 * length, which a client sees as broken off and goes on from.
 */
export async function sendJoined(
  req: Request,
  res: Response,
  recording: JoinedRecording,
  filename: string,
  /** For a test: how long the first read, and one that stands still, may take. */
  { firstMs = FIRST_LIMIT_MS, idleMs = IDLE_LIMIT_MS } = {}
): Promise<void> {
  // The client left while the recording was being looked up.
  if (res.destroyed) return
  const { sizeBytes, etag } = recording
  const range = rangeOf(req, sizeBytes, etag)
  if (range === 'outside') {
    res.set('content-range', `bytes */${sizeBytes}`)
    res.status(416).end()
    return
  }
  const { start, end } = range ?? { start: 0, end: sizeBytes - 1 }

  // The client may go at any time, and what is being read for it goes too.
  const gone = new AbortController()
  res.once('close', () => {
    gone.abort()
  })
  // One that stays and stops reading goes the same way.
  res.setTimeout(idleMs, () => {
    res.destroy()
  })
  const reading = async <T>(work: Promise<T>): Promise<T> => {
    try {
      return await work
    } catch (error) {
      // Said here: once the headers have gone there is nobody else to tell.
      if (!res.destroyed)
        console.error(
          `a recording's download failed: ${withoutSecrets(String(error))}`
        )
      throw error
    }
  }
  const bytes = joinedBytes(recording, start, end, gone.signal)
  const first =
    req.method === 'HEAD'
      ? undefined
      : await reading(
          within(firstMs, bytes.next(), () => {
            gone.abort()
          })
        ).catch(() => {
          throw unavailable('The recording could not be read. Please try again')
        })

  res.attachment(filename)
  res.set({
    'accept-ranges': 'bytes',
    'cache-control': 'private, no-store',
    'content-length': String(end - start + 1),
    'content-type': 'video/mp4',
    etag
  })
  if (range != null) {
    res.status(206)
    res.set('content-range', `bytes ${start}-${end}/${sizeBytes}`)
  }
  if (first == null) {
    res.end()
    return
  }
  const sent = async function* (): AsyncGenerator<Uint8Array> {
    for (
      let next = first;
      next.done !== true;
      next = await reading(bytes.next())
    )
      yield next.value
  }
  // Failing, it has ended the response already.
  await pipeline(Readable.from(sent()), res).catch(() => undefined)
}

/** `work`, or a failure once `ms` have passed, when `stop` ends it. */
async function within<T>(
  ms: number,
  work: Promise<T>,
  stop: () => void
): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`nothing could be read in ${ms} ms`))
      stop()
    }, ms)
  })
  try {
    return await Promise.race([work, late])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * The one range a request asks for. A request for several, for one that makes
 * no sense, or on a condition the recording no longer meets, gets it all.
 */
function rangeOf(
  req: Request,
  size: number,
  etag: string
): { start: number; end: number } | 'outside' | undefined {
  const condition = req.get('if-range')
  if (condition != null && condition !== etag) return undefined
  const ranges = req.range(size)
  if (ranges === -1) return 'outside'
  if (ranges == null || ranges === -2 || ranges.type !== 'bytes')
    return undefined
  return ranges.length === 1 ? ranges[0] : undefined
}
