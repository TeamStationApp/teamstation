import {
  type DocumentPickerResponse,
  keepLocalCopy,
  pick
} from '@react-native-documents/picker'
import { PermissionsAndroid, Platform } from 'react-native'
import ReactNativeBlobUtil from 'react-native-blob-util'
import {
  type Asset,
  type ImagePickerResponse,
  launchCamera,
  launchImageLibrary
} from 'react-native-image-picker'
import { fromByteArray, toByteArray } from 'react-native-quick-base64'

import { MAX_ATTACHMENTS } from '../../common/chatContent'
import { lstrings } from '../locales/strings'
import { attachmentProblem } from './chatComposeModel'
import {
  contentTypeOf,
  type PickedFile,
  type PickSource,
  safeFileName
} from './chatFileTypes'
import { forgetCopies } from './chatShareCopies'
import NativeChatVideoPoster from './NativeChatVideoPoster'

/**
 * Attachments on a phone: photos and videos from the library through
 * `react-native-image-picker`, any file through `@react-native-documents/
 * picker`, and bytes read and written through `react-native-blob-util`.
 * Opened bytes are written to the app's cache to be shown, played or
 * shared, and deleted when the screen lets them go. The web's twin is
 * `chatFiles.ts`.
 */

export const PICK_SOURCES: PickSource[] = ['photos', 'camera', 'files']

const pathOf = (uri: string): string =>
  decodeURIComponent(uri.replace(/^file:\/\//, ''))

/** A local file's bytes. */
async function readBytes(uri: string, fileName: string): Promise<Uint8Array> {
  const size = Number((await ReactNativeBlobUtil.fs.stat(pathOf(uri))).size)
  if (!Number.isFinite(size) || size < 0)
    throw new Error('File size unavailable')
  const problem = attachmentProblem([{ fileName, size }])
  if (problem != null) throw new Error(problem)
  const base64 = (await ReactNativeBlobUtil.fs.readFile(
    pathOf(uri),
    'base64'
  )) as string
  return toByteArray(base64)
}

/** How long a picked video waits for its poster. */
export const POSTER_WAIT_MS = 3000

/** The poster of a picked video, if the phone makes one in time. */
async function withPoster(
  uri: string,
  contentType: string,
  signal: AbortSignal | undefined
): Promise<Pick<PickedFile, 'poster'>> {
  if (!contentType.startsWith('video/') || NativeChatVideoPoster == null)
    return {}
  let over = false
  const made = NativeChatVideoPoster.make(uri)
    .then(async ({ uri: file, width, height }) => {
      try {
        if (over) return undefined
        const bytes = await readBytes(file, 'poster.jpg')
        return { bytes, contentType: 'image/jpeg', width, height }
      } finally {
        await releaseUri(file)
      }
    })
    .catch(() => undefined)
  let end = (): void => {}
  const timeOut = new Promise<undefined>(resolve => {
    end = () => {
      over = true
      resolve(undefined)
    }
  })
  const timer = setTimeout(end, POSTER_WAIT_MS)
  signal?.addEventListener('abort', end)
  try {
    const poster = await Promise.race([made, timeOut])
    return poster == null ? {} : { poster }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', end)
  }
}

/** A frame of an opened video, for one that was sent without a poster. */
export async function framePoster(
  uri: string
): Promise<Uint8Array | undefined> {
  return (await withPoster(uri, 'video/mp4', undefined)).poster?.bytes
}

/**
 * What a picker names a file whose own name it does not tell: the iPhone's an
 * identifier, Android's the number of its row in the library.
 */
const MADE_UP =
  /^(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|\d+)(\.[a-z0-9]+)?$/i

/**
 * What a picked photo or video is called: its own name, or "Photo" or "Video"
 * where the picker has none. iOS would tell a photo's name only to an app that
 * may read the whole library.
 */
function nameOf({ fileName, type, duration }: Asset): string {
  const madeUp = fileName == null ? undefined : MADE_UP.exec(fileName)
  if (fileName != null && madeUp == null) return fileName
  const video = type?.startsWith('video/') === true || duration != null
  return `${video ? lstrings.chat_video_label : lstrings.chat_photo_label}${madeUp?.[1] ?? ''}`
}

async function pickedMedia(
  answer: ImagePickerResponse,
  remaining: number,
  signal: AbortSignal | undefined
): Promise<PickedFile[]> {
  if (answer.didCancel === true) return []
  if (answer.errorCode != null)
    throw new Error(answer.errorMessage ?? answer.errorCode)
  if (answer.assets == null) return []
  const problem = attachmentProblem(
    answer.assets
      .filter(asset => asset.uri != null)
      .map(asset => ({
        fileName: nameOf(asset),
        size: asset.fileSize ?? 0
      })),
    remaining
  )
  if (problem != null) throw new Error(problem)
  const picked: PickedFile[] = []
  for (const asset of answer.assets) {
    if (signal?.aborted === true) return []
    if (asset.uri == null) continue
    if (asset.uri.trim() === '')
      throw new Error(lstrings.chat_attachment_failed)
    const fileName = nameOf(asset)
    const contentType = contentTypeOf(fileName, asset.type)
    picked.push({
      bytes: await readBytes(asset.uri, fileName),
      contentType,
      fileName,
      ...(asset.width == null ? {} : { width: asset.width }),
      ...(asset.height == null ? {} : { height: asset.height }),
      ...(asset.duration == null
        ? {}
        : { durationMs: Math.round(asset.duration * 1000) }),
      ...(await withPoster(asset.uri, contentType, signal))
    })
  }
  return picked
}

async function fromFiles(
  remaining: number,
  signal: AbortSignal | undefined
): Promise<PickedFile[]> {
  let documents: DocumentPickerResponse[]
  try {
    documents = await pick({ allowMultiSelection: false })
  } catch (error) {
    // Cancelling the picker is an answer of nothing, not a failure.
    if ((error as { code?: string }).code === 'OPERATION_CANCELED') return []
    throw error
  }
  const problem = attachmentProblem(
    documents.map(document => ({
      fileName: document.name ?? 'file',
      size: document.size ?? 0
    })),
    remaining
  )
  if (problem != null) throw new Error(problem)
  const picked: PickedFile[] = []
  for (const document of documents) {
    if (signal?.aborted === true) return []
    const fileName = document.name ?? 'file'
    const [copy] = await keepLocalCopy({
      files: [{ uri: document.uri, fileName: safeFileName(fileName) }],
      destination: 'cachesDirectory'
    })
    if (copy.status !== 'success') throw new Error(copy.copyError)
    const contentType = contentTypeOf(fileName, document.type)
    try {
      picked.push({
        bytes: await readBytes(copy.localUri, fileName),
        contentType,
        fileName,
        ...(await withPoster(copy.localUri, contentType, signal))
      })
    } finally {
      await ReactNativeBlobUtil.fs.unlink(pathOf(copy.localUri)).catch(() => {})
    }
  }
  return picked
}

/** Opens Photos, Camera or File and returns an empty list on cancellation. */
export async function pickFiles(
  source: PickSource,
  remaining = MAX_ATTACHMENTS,
  signal?: AbortSignal
): Promise<PickedFile[]> {
  if (source === 'files') return await fromFiles(remaining, signal)
  if (source === 'photos') {
    const result = await launchImageLibrary({
      mediaType: 'mixed',
      selectionLimit: 1
    })
    return await pickedMedia(result, remaining, signal)
  }
  if (Platform.OS === 'android') {
    const permission = await PermissionsAndroid.request(
      PermissionsAndroid.PERMISSIONS.CAMERA
    )
    if (permission !== PermissionsAndroid.RESULTS.GRANTED)
      throw new Error(lstrings.chat_camera_permission)
  }
  const result = await launchCamera({ mediaType: 'photo', saveToPhotos: false })
  if (result.errorCode === 'permission')
    throw new Error(lstrings.chat_camera_permission)
  if (result.errorCode === 'camera_unavailable')
    throw new Error(lstrings.chat_camera_unavailable)
  const captured = await pickedMedia(result, remaining, signal)
  if (
    result.didCancel !== true &&
    signal?.aborted !== true &&
    (captured.length !== 1 || captured[0].bytes.length === 0)
  )
    throw new Error(lstrings.chat_attachment_failed)
  return captured
}

/** What has been opened, and the copies handed to other apps. */
const folders = (): { open: string; share: string } => {
  const { CacheDir } = ReactNativeBlobUtil.fs.dirs
  return { open: `${CacheDir}/chat-open`, share: `${CacheDir}/chat-share` }
}

/**
 * How long the one file that Android's clipboard points at outlives the app: a
 * paste reads it then.
 */
const CLIP_MS = 24 * 60 * 60 * 1000

const drop = async (path: string): Promise<void> => {
  await ReactNativeBlobUtil.fs.unlink(path).catch(() => undefined)
}

async function sweep(): Promise<void> {
  const { fs } = ReactNativeBlobUtil
  const { open, share } = folders()
  await drop(open)
  // A video's frame that was written, and not yet read (`ChatVideoPoster`).
  const cached = await fs.ls(fs.dirs.CacheDir).catch((): string[] => [])
  for (const name of cached)
    if (name.startsWith('chat-poster-'))
      await drop(`${fs.dirs.CacheDir}/${name}`)
  const made = await fs.ls(share).catch((): string[] => [])
  for (const name of made) if (name !== 'clip') await drop(`${share}/${name}`)
  for (const name of await fs.ls(`${share}/clip`).catch((): string[] => [])) {
    const path = `${share}/clip/${name}`
    const at = await fs.stat(path).then(
      ({ lastModified }) => Number(lastModified),
      () => 0
    )
    if (!(Date.now() - at < CLIP_MS)) await drop(path)
  }
}

let swept: Promise<void> | undefined

/**
 * Deletes, once, what an app that was killed left open. Nothing is opened or
 * shared before it is done.
 */
export async function sweepOpened(): Promise<void> {
  swept ??= sweep()
  await swept
}

/** Deletes everything opened or handed over, as the person signs out. */
export async function releaseAllUris(): Promise<void> {
  const { open, share } = folders()
  forgetCopies()
  await drop(open)
  await drop(share)
}

let written = 0

/** Writes opened bytes to the cache and answers its `file://` URL. */
export async function bytesUri(
  bytes: Uint8Array,
  _contentType: string,
  fileName: string
): Promise<string> {
  await sweepOpened()
  written += 1
  const path = `${folders().open}/chat-${Date.now()}-${written}-${safeFileName(fileName)}`
  await ReactNativeBlobUtil.fs.writeFile(path, fromByteArray(bytes), 'base64')
  return `file://${path}`
}

/** Deletes a file `bytesUri` wrote. */
export async function releaseUri(uri: string): Promise<void> {
  if (!uri.startsWith('file://')) return
  await ReactNativeBlobUtil.fs.unlink(pathOf(uri)).catch(() => {})
}

/**
 * Offers opened bytes to the system: the share sheet on iOS (Save to
 * Files, AirDrop, Mail), and an app that opens the type on Android. Writing
 * them is slow, so `may` is asked after it: one that may no longer be handed
 * over is deleted, and offered to nobody.
 */
export async function saveFile(
  bytes: Uint8Array,
  contentType: string,
  fileName: string,
  may: () => boolean = () => true
): Promise<void> {
  const uri = await bytesUri(bytes, contentType, fileName)
  if (!may()) {
    await releaseUri(uri)
    return
  }
  const path = pathOf(uri)
  if (Platform.OS === 'ios') {
    ReactNativeBlobUtil.ios.presentOptionsMenu(path)
    return
  }
  await ReactNativeBlobUtil.android.actionViewIntent(path, contentType)
}
