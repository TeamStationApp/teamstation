import { createHmac } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { basename, dirname, join, relative, sep } from 'node:path'

import type { Selectable } from 'kysely'

import { conflict, type HttpError, unavailable } from '../../common/errors'
import type { VideosTable } from '../db/database'
import { MASTER_PLAYLIST, VIDEO_FILE } from './ffmpeg'
import {
  hostReader,
  type JoinedRecording,
  joinPieces,
  type NotJoined,
  piecesOf,
  spaceReader
} from './joinedRecording'
import { locateVideo, locateVideoFile, type VideoLocation } from './locations'
import { mediaUrlPath, signQueryToken, verifyQueryToken } from './mediaTokens'
import { isReadOnlySourceKey, presignGetUrl } from './presign'
import { fragmentAt } from './spaceFrames'
import {
  mediaVariant,
  spaceConfigured,
  spaceKey,
  type SpacePlayback,
  type SpaceSettings
} from './spacesHls'
import {
  eachInFlight,
  lengthFromContentRange,
  listSpaceObjectEntries,
  OBJECTS_IN_FLIGHT
} from './spacesVideo'
import { videoPrefix } from './videoPrefix'

/** How long a download's URL is good for. A transfer begun in it runs on. */
export const DOWNLOAD_URL_TTL_SEC = 10 * 60

/** How long the Space may take to answer for one byte of a file. */
const BYTE_TIMEOUT_MS = 5000

/** How long it may take to list a thousand of a video's objects. */
const LIST_TIMEOUT_MS = 10_000

export interface DownloadDeps {
  mediaRoot: string
  mediaSecret: string
  publicUrl: string
  space: SpaceSettings
  /** Reads a video's playlists from the Space. */
  playlists: Pick<SpacePlayback, 'get'>
  /** Swapped out in tests. */
  fetch?: typeof fetch
  /** For a test: how a failed read of a piece waits to be tried again. */
  sleep?: (ms: number) => Promise<void>
}

/** What a download reads of a video's row. */
export interface DownloadableVideo {
  id: string
  title: string
  storage: VideosTable['storage']
  status: Selectable<VideosTable>['status']
  spaceSecret: string | null
  /** Its Space playlist is final, so it may be kept. */
  verified: boolean
}

/** `GET /videos/:videoId/download`'s answer. */
export interface VideoDownload {
  videoId: string
  url: string
  expiresAt: string
  filename: string
  sizeBytes: number
}

/**
 * What a joined recording's token is signed against: this one, asked for by
 * this account, and no other.
 */
const downloadSubject = (videoId: string, by: string): string =>
  `download:${videoId}:${by}`

/**
 * The path and query a joined recording is sent from. A browser fetches it
 * without signing in, so it names who asked for it: by a mark that is the same
 * in each of the account's links, and says nothing of whose it is.
 */
export function joinedPath(
  mediaSecret: string,
  videoId: string,
  userId: string,
  now: number
): string {
  const by = createHmac('sha256', mediaSecret)
    .update(`downloads by:${userId}`)
    .digest('base64url')
    .slice(0, 22)
  const token = signQueryToken(
    mediaSecret,
    downloadSubject(videoId, by),
    now,
    DOWNLOAD_URL_TTL_SEC
  )
  return `/api/v1/videos/${videoId}/download/file?by=${by}&t=${token}`
}

/** Whose link to this video a request came by, while the link is good. */
export function downloadedBy(
  mediaSecret: string,
  videoId: string,
  { by, t }: { by?: unknown; t?: unknown },
  now: number
): string | undefined {
  return typeof by === 'string' &&
    verifyQueryToken(mediaSecret, downloadSubject(videoId, by), t, now)
    ? by
    : undefined
}

/**
 * Where `userId`, already let in, downloads `video` as one file.
 *
 * One stored as a file is fetched from where it is: a presigned URL to its
 * `video.mp4` in the Space, or the signed `/media` path of the file on this
 * host. One stored as segments, as nearly all are, is joined by the API while
 * it is sent (`joinedRecording`), at a signed URL of its own.
 *
 * Refused with 409, and the reason, while the video is live or being
 * processed, for one with no files, and for one whose camera changed how it
 * recorded part way, which is not one file however it is joined. A Space that
 * fails to answer is 503: only its own 404 means that a file is not there.
 */
export async function videoDownload(
  deps: DownloadDeps,
  video: DownloadableVideo,
  userId: string,
  now: number
): Promise<VideoDownload> {
  const found = await sourceOf(deps, video, now)
  const url =
    'url' in found
      ? found.url
      : deps.publicUrl + joinedPath(deps.mediaSecret, video.id, userId, now)
  return {
    videoId: video.id,
    url,
    // Every signature counts whole seconds.
    expiresAt: new Date(
      (Math.floor(now / 1000) + DOWNLOAD_URL_TTL_SEC) * 1000
    ).toISOString(),
    filename: downloadName(video),
    sizeBytes: found.sizeBytes
  }
}

/**
 * The recording behind a joined download's URL, and what to call it. Refused
 * as `videoDownload` refuses it, and for one that is a file of its own by now.
 */
export async function joinedDownload(
  deps: DownloadDeps,
  video: DownloadableVideo,
  now: number
): Promise<{ recording: JoinedRecording; filename: string }> {
  const found = await sourceOf(deps, video, now)
  if ('url' in found) throw noFile()
  return { recording: found, filename: downloadName(video) }
}

async function sourceOf(
  deps: DownloadDeps,
  video: DownloadableVideo,
  now: number
): Promise<DownloadFile | JoinedRecording> {
  if (video.status === 'live') throw conflict('This video is still live.')
  if (video.status === 'processing')
    throw conflict('This video is still being processed.')
  if (video.status !== 'ready') throw noFile()
  return video.storage === 'spaces'
    ? await spaceSource(deps, video, now)
    : await hostSource(deps, video, now)
}

const noFile = (): HttpError => conflict('This video has no file to download.')
const notJoined = (why: NotJoined): HttpError => {
  if (why === 'open') return conflict('This video is still being processed.')
  if (why === 'changes')
    return conflict(
      'The camera changed its video format during this recording, so it cannot be downloaded as one file.'
    )
  return noFile()
}
const unreadable = (): HttpError =>
  unavailable('The recording could not be read. Please try again')

interface DownloadFile {
  url: string
  sizeBytes: number
}

/**
 * Asks the Space for one byte of a video's file: its answer says whether the
 * file is there, and how long the whole of it is.
 */
async function firstByte(
  deps: DownloadDeps,
  video: DownloadableVideo,
  file: string,
  now: number
): Promise<{ url: string; response: Response }> {
  const url = presignGetUrl({
    ...deps.space,
    key: spaceKey(video, file),
    expiresSec: DOWNLOAD_URL_TTL_SEC,
    now: new Date(now)
  })
  const response = await (deps.fetch ?? globalThis.fetch)(url, {
    headers: { range: 'bytes=0-0' },
    signal: AbortSignal.timeout(BYTE_TIMEOUT_MS)
  }).catch(() => {
    // The failure may name the URL, which is not for a log.
    throw unreadable()
  })
  await response.body?.cancel()
  if (response.status === 404) throw noFile()
  return { url, response }
}

/**
 * One of a video's playlists. The shared cache answers nothing for one it
 * could not read as for one that is not there, so the Space is asked which.
 */
async function playlistOf(
  deps: DownloadDeps,
  video: DownloadableVideo,
  file: string,
  now: number
): Promise<string> {
  const playlist = await deps.playlists
    .get(video, file, video.verified)
    .catch(() => {
      throw unreadable()
    })
  if (playlist != null) return playlist
  await firstByte(deps, video, file, now)
  throw unreadable()
}

async function spaceSource(
  deps: DownloadDeps,
  video: DownloadableVideo,
  now: number
): Promise<DownloadFile | JoinedRecording> {
  if (!spaceConfigured(deps.space)) throw noFile()
  const variant = mediaVariant(
    await playlistOf(deps, video, MASTER_PLAYLIST, now)
  )
  if (variant == null) throw noFile()
  const playlist = await playlistOf(deps, video, variant, now)
  const first = fragmentAt(playlist, 0)
  if (first?.initFile !== VIDEO_FILE || first.segmentFile !== VIDEO_FILE)
    return await spacePieces(deps, video, playlist)

  const { url, response } = await firstByte(deps, video, VIDEO_FILE, now)
  const sizeBytes = lengthFromContentRange(
    response.headers.get('content-range') ?? ''
  )
  if (!response.ok || sizeBytes == null) throw unreadable()
  return { url, sizeBytes }
}

/**
 * The segments a playlist in the Space lists. Their lengths come from a
 * listing, a page for every thousand, rather than a request for each.
 */
async function spacePieces(
  deps: DownloadDeps,
  video: DownloadableVideo,
  playlist: string
): Promise<JoinedRecording> {
  const files = piecesOf(playlist)
  if (typeof files === 'string') throw notJoined(files)
  const prefix = videoPrefix(video)
  // A server lent another's recordings reads them, and lists them, there.
  const lent = isReadOnlySourceKey(deps.space, prefix + files[0])
  const listed = await listSpaceObjectEntries(
    (lent ? deps.space.readOnlySource : undefined) ?? deps.space,
    prefix,
    { timeoutMs: LIST_TIMEOUT_MS, fetch: deps.fetch }
  ).catch(() => {
    // The failure may name the secret path, which is not for a log.
    throw unreadable()
  })
  const sizes = new Map(listed.map(({ key, size }) => [key, size]))
  const pieces = files.map(file => {
    const size = sizes.get(prefix + file)
    if (size == null) throw noFile()
    return { file, size }
  })
  return joinPieces(
    pieces,
    spaceReader({
      space: deps.space,
      video,
      fetch: deps.fetch,
      sleep: deps.sleep
    })
  )
}

async function hostSource(
  deps: DownloadDeps,
  video: DownloadableVideo,
  now: number
): Promise<DownloadFile | JoinedRecording> {
  const where = {
    mediaRoot: deps.mediaRoot,
    storage: video.storage,
    videoId: video.id
  }
  const path = await locateVideoFile(where)
  if (path == null) return await hostPieces(deps, await locateVideo(where))
  const { size } = await stat(path)
  const dir = relative(deps.mediaRoot, dirname(path)).split(sep).join('/')
  return {
    url:
      deps.publicUrl +
      mediaUrlPath(
        deps.mediaSecret,
        dir,
        basename(path),
        now,
        DOWNLOAD_URL_TTL_SEC
      ),
    sizeBytes: size
  }
}

/** The segments a recording on this host is, in the directory it is in. */
async function hostPieces(
  deps: DownloadDeps,
  location: VideoLocation | undefined
): Promise<JoinedRecording> {
  if (location == null) throw noFile()
  const dir = join(deps.mediaRoot, location.dir)
  const read = async (file: string): Promise<string> =>
    await readFile(join(dir, file), 'utf8').catch(() => {
      throw noFile()
    })
  const variant = mediaVariant(await read(location.master))
  if (variant == null) throw noFile()
  const files = piecesOf(await read(variant))
  if (typeof files === 'string') throw notJoined(files)
  const sizes = new Map<string, number>()
  await eachInFlight(files, OBJECTS_IN_FLIGHT, async file => {
    const info = await stat(join(dir, file)).catch(() => {
      throw noFile()
    })
    sizes.set(file, info.size)
  })
  return joinPieces(
    files.map(file => ({ file, size: sizes.get(file) ?? 0 })),
    hostReader(file => join(dir, file))
  )
}

/** The title as a file's name, without what a file system refuses in one. */
function downloadName(video: DownloadableVideo): string {
  const name = video.title
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f"*/:<>?\\|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[. ]+/, '')
  const short = Array.from(name).slice(0, 100).join('').trim()
  return `${short === '' ? video.id : short}.mp4`
}
