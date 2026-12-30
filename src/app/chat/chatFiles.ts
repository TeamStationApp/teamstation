import {
  MAX_ATTACHMENTS,
  MAX_POSTER_BYTES,
  MAX_POSTER_SIDE
} from '../../common/chatContent'
import { attachmentProblem } from './chatComposeModel'
import {
  contentTypeOf,
  type PickedFile,
  type PickSource
} from './chatFileTypes'
import type { OutgoingPoster } from './engine/send'

/**
 * Attachments in a browser: picking through an `<input type="file">`, and
 * opened bytes shown, played or saved through a `Blob` and its URL. The
 * phones' twin is `chatFiles.native.ts`.
 */

/** Both choices use the browser's file picker, with a media filter for Photos. */
export const PICK_SOURCES: PickSource[] = ['photos', 'files']

/** The pixel size of an image's bytes, where the browser can tell. */
async function imageSize(
  file: Blob
): Promise<{ width: number; height: number } | undefined> {
  if (typeof createImageBitmap !== 'function') return undefined
  try {
    const bitmap = await createImageBitmap(file)
    const size = { width: bitmap.width, height: bitmap.height }
    bitmap.close()
    return size
  } catch {
    return undefined
  }
}

/** How long a video's size, its length and its poster are waited for, together. */
export const VIDEO_META_MS = 3000

/** How a poster is encoded, the next way when the one before is too large. */
const POSTER_WAYS = [
  { side: MAX_POSTER_SIDE, quality: 0.7 },
  { side: MAX_POSTER_SIDE, quality: 0.5 },
  { side: 360, quality: 0.5 }
]

/** The frame a video stands at, as a small JPEG. */
async function drawPoster(
  video: HTMLVideoElement,
  canvas: HTMLCanvasElement
): Promise<OutgoingPoster | undefined> {
  const { videoWidth, videoHeight } = video
  for (const { side, quality } of POSTER_WAYS) {
    const scale = Math.min(1, side / Math.max(videoWidth, videoHeight))
    const width = Math.max(1, Math.round(videoWidth * scale))
    const height = Math.max(1, Math.round(videoHeight * scale))
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')
    if (context == null) return undefined
    context.drawImage(video, 0, 0, width, height)
    const blob = await new Promise<Blob | null>(resolve => {
      canvas.toBlob(resolve, 'image/jpeg', quality)
    })
    if (blob?.type !== 'image/jpeg') return undefined
    if (blob.size <= MAX_POSTER_BYTES)
      return {
        bytes: new Uint8Array(await blob.arrayBuffer()),
        contentType: blob.type,
        width,
        height
      }
  }
  return undefined
}

type VideoMeta = Pick<PickedFile, 'width' | 'height' | 'durationMs' | 'poster'>

/**
 * A video's pixel size, its length and a frame of it for its poster, as far as
 * the browser has read them within `waitMs`.
 */
async function readVideo(
  file: Blob,
  waitMs: number,
  signal?: AbortSignal
): Promise<VideoMeta | undefined> {
  if (typeof document === 'undefined') return undefined
  if (typeof URL.createObjectURL !== 'function') return undefined
  const url = URL.createObjectURL(file)
  try {
    return await readVideoAt(url, waitMs, signal)
  } finally {
    URL.revokeObjectURL(url)
  }
}

/** A frame of an opened video, for one that was sent without a poster. */
export async function framePoster(
  uri: string
): Promise<Uint8Array | undefined> {
  return (await readVideoAt(uri, VIDEO_META_MS))?.poster?.bytes
}

async function readVideoAt(
  url: string,
  waitMs: number,
  signal?: AbortSignal
): Promise<VideoMeta | undefined> {
  const doc = document
  const video = doc.createElement('video')
  video.preload = 'auto'
  video.muted = true
  video.playsInline = true
  let timer: ReturnType<typeof setTimeout> | undefined
  let meta: VideoMeta | undefined
  try {
    await new Promise<void>(resolve => {
      const stop = (): void => {
        resolve()
      }
      timer = setTimeout(stop, waitMs)
      video.addEventListener('error', stop)
      signal?.addEventListener('abort', stop)
      video.addEventListener('loadedmetadata', () => {
        if (video.videoWidth === 0) {
          stop()
          return
        }
        const seconds = Number.isFinite(video.duration) ? video.duration : 0
        meta = {
          width: video.videoWidth,
          height: video.videoHeight,
          durationMs: Math.round(seconds * 1000)
        }
        // Its first frame is often black.
        video.currentTime = seconds > 0 ? Math.min(1, seconds / 2) : 1
      })
      video.addEventListener('seeked', () => {
        drawPoster(video, doc.createElement('canvas'))
          .then(poster => {
            if (poster != null) meta = { ...meta, poster }
          })
          .catch(() => undefined)
          .finally(stop)
      })
      video.src = url
    })
    return meta
  } finally {
    clearTimeout(timer)
    // What it still reads or decodes is of no more use.
    video.removeAttribute('src')
    video.load()
  }
}

/** How many files are read at once. */
const READ_AT_ONCE = 3

/**
 * Reads the files an input was given, as the engine sends them, and answers
 * them in their order. Told to stop, it reads no further one.
 */
export async function readPicked(
  files: Iterable<File>,
  waitMs = VIDEO_META_MS,
  remaining = MAX_ATTACHMENTS,
  signal?: AbortSignal
): Promise<PickedFile[]> {
  const chosen = Array.from(files)
  const problem = attachmentProblem(
    chosen.map(file => ({ fileName: file.name, size: file.size })),
    remaining
  )
  if (problem != null) throw new Error(problem)
  const picked: PickedFile[] = []
  let next = 0
  let failed = false
  const reader = async (): Promise<void> => {
    while (next < chosen.length && !failed) {
      signal?.throwIfAborted()
      const at = next++
      picked[at] = await readOne(chosen[at], waitMs, signal).catch(
        (error: unknown) => {
          failed = true
          throw error
        }
      )
    }
  }
  await Promise.all(Array.from({ length: READ_AT_ONCE }, reader))
  return picked
}

async function readOne(
  file: File,
  waitMs: number,
  signal: AbortSignal | undefined
): Promise<PickedFile> {
  const contentType = contentTypeOf(file.name, file.type)
  const bytes = new Uint8Array(await file.arrayBuffer())
  signal?.throwIfAborted()
  const size = contentType.startsWith('image/')
    ? await imageSize(file)
    : contentType.startsWith('video/')
      ? await readVideo(file, waitMs, signal)
      : undefined
  return { bytes, contentType, fileName: file.name, ...(size ?? {}) }
}

/**
 * Opens the browser's file picker and answers on change or the browser's
 * cancel event. Cancellation returns no files and releases the composer's
 * queued preparation guard; the temporary input is removed either way.
 */
export async function pickFiles(
  source: PickSource,
  remaining = MAX_ATTACHMENTS,
  signal?: AbortSignal,
  doc: Document = document
): Promise<PickedFile[]> {
  const input = doc.createElement('input')
  input.type = 'file'
  if (source === 'photos') input.accept = 'image/*,video/*'
  input.style.display = 'none'
  doc.body.appendChild(input)
  try {
    const files = await new Promise<File[]>(resolve => {
      input.addEventListener('change', () => {
        resolve(Array.from(input.files ?? []))
      })
      input.addEventListener('cancel', () => {
        resolve([])
      })
      signal?.addEventListener('abort', () => {
        resolve([])
      })
      input.click()
    })
    return await readPicked(files, undefined, remaining, signal)
  } finally {
    input.remove()
  }
}

/** The URLs that still open something, and what they open. */
const open = new Map<string, Blob>()

/** A URL the page can show or play opened bytes from. */
export async function bytesUri(
  bytes: Uint8Array,
  contentType: string,
  _fileName: string
): Promise<string> {
  const file = new Blob([bytes], { type: contentType })
  const url = URL.createObjectURL(file)
  open.set(url, file)
  return url
}

/** What a URL from `bytesUri` opens. The page's own policy lets it read none. */
export function openedFile(uri: string): Blob {
  const file = open.get(uri)
  if (file == null) throw new Error('No longer open')
  return file
}

/** Lets a URL from `bytesUri` go. */
export async function releaseUri(uri: string): Promise<void> {
  open.delete(uri)
  if (uri.startsWith('blob:')) URL.revokeObjectURL(uri)
}

/**
 * Lets every one of them go, as the person signs out. A download's own URL is
 * not among them: the browser may still be reading it.
 */
export async function releaseAllUris(): Promise<void> {
  for (const url of [...open.keys()]) await releaseUri(url)
}

/** A page keeps nothing opened from the last one. */
export async function sweepOpened(): Promise<void> {}

/**
 * Saves opened bytes as a download with the file's own name, if they still
 * `may` be handed over by then.
 */
export async function saveFile(
  bytes: Uint8Array,
  contentType: string,
  fileName: string,
  may: () => boolean = () => true,
  doc: Document = document
): Promise<void> {
  if (!may()) return
  downloadFile(new Blob([bytes], { type: contentType }), fileName, doc)
}

/**
 * Gives a file to the browser as a download. Its URL is its own: the browser
 * may read it, or ask the person first, long after the click.
 */
export function downloadFile(
  file: Blob,
  fileName: string,
  doc: Document = document
): void {
  const url = URL.createObjectURL(file)
  const link = doc.createElement('a')
  link.href = url
  link.download = fileName
  link.style.display = 'none'
  doc.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => {
    URL.revokeObjectURL(url)
  }, 60000)
}
