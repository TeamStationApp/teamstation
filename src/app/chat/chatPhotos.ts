import type { AttachmentRef } from '../../common/chatContent'
import { downloadFile, openedFile } from './chatFiles'
import { mediaFileName, type PhotoAction } from './chatPhotoModel'
import { isFinePointer } from './chatWebInteractions'

/**
 * A chat's photos and videos handed to the system. A browser has no share
 * sheet to depend on, so it shares none; it downloads photos, and beside a
 * mouse copies one. The phones' twin is `chatPhotos.native.ts`.
 */

/** Whether the viewer has Share here. */
export const canShareMedia: boolean = false

export interface MediaShare {
  attachment: Pick<AttachmentRef, 'fileName' | 'contentType' | 'size'>
  /** Where the opened file is. It is copied, so it may be let go after. */
  uri: string
  /** The pressed button's place in the window. */
  anchor: { x: number; y: number; width: number; height: number }
  /** Asked right before the sheet opens, after everything that takes time. */
  may: () => boolean
  /** Runs right after that, as the sheet is about to open. */
  onOpens: () => void
}

/** What a platform's twin does, for the viewer to be given another's. */
export interface MediaSharing {
  canShareMedia: boolean
  shareMedia: (media: MediaShare) => Promise<boolean>
  shareClosed: () => Promise<void>
  allowCopy: (allowed: boolean) => void
}

/** Opens the share sheet, and answers whether it did. */
export async function shareMedia(_media: MediaShare): Promise<boolean> {
  throw new Error('A browser shares nothing')
}

/** Answers when the sheet has gone. */
export async function shareClosed(): Promise<void> {}

/** Whether the app's own Copy, in the sheet of an Android phone, copies. */
export function allowCopy(_allowed: boolean): void {}

/** A message's photos, handed over all together or not at all. */
export interface PhotoWork {
  photos: AttachmentRef[]
  /** Opens them all, and answers each one's URI, in the same order. */
  open: () => Promise<string[]>
  /** Asked right before each hand-over, after everything that takes time. */
  may: () => boolean
}

/**
 * What came of it. `stopped` is one that may no longer be handed over, though
 * a browser may have been given some of the photos by then.
 */
export type HandedOver = 'done' | 'refused' | 'stopped'

/** What a platform's twin does, for the screen to be given another's. */
export interface PhotoSaving {
  photoActions: () => readonly PhotoAction[]
  savePhotos: (work: PhotoWork) => Promise<HandedOver>
  downloadPhotos: (work: PhotoWork) => Promise<HandedOver>
  copyPhoto: (work: PhotoWork) => Promise<HandedOver>
}

const DESKTOP: readonly PhotoAction[] = ['copyPhoto', 'downloadPhotos']
const TOUCH: readonly PhotoAction[] = ['downloadPhotos']

/** What the message menu does with photos here, in its order. */
export function photoActions(): readonly PhotoAction[] {
  return isFinePointer() ? DESKTOP : TOUCH
}

/** Adds photos to the phone's library. */
export async function savePhotos(_work: PhotoWork): Promise<HandedOver> {
  throw new Error('A browser has no photo library')
}

/** Between two downloads: a browser may drop those that start together. */
export const DOWNLOAD_GAP_MS = 500

/** Downloads photos, each by its own name. */
export async function downloadPhotos(work: PhotoWork): Promise<HandedOver> {
  const files = (await work.open()).map(openedFile)
  for (const [at, file] of files.entries()) {
    if (at > 0)
      await new Promise<void>(resolve => setTimeout(resolve, DOWNLOAD_GAP_MS))
    if (!work.may()) return 'stopped'
    downloadFile(file, mediaFileName(work.photos[at]))
  }
  return 'done'
}

/** A photo as a PNG of its full size, the one picture every browser copies. */
async function pngOf(uri: string): Promise<Blob> {
  const file = openedFile(uri)
  if (file.type === 'image/png') return file
  const image = document.createElement('img')
  image.src = uri
  await image.decode()
  const canvas = document.createElement('canvas')
  canvas.width = image.naturalWidth
  canvas.height = image.naturalHeight
  canvas.getContext('2d')?.drawImage(image, 0, 0)
  const png = await new Promise<Blob | null>(resolve => {
    canvas.toBlob(resolve, 'image/png')
  })
  if (png?.type !== 'image/png') throw new Error('No picture to copy')
  return png
}

/**
 * Puts one photo on the clipboard. It asks for the clipboard at once, inside
 * the click, and gives it the picture once that is there.
 */
export async function copyPhoto(work: PhotoWork): Promise<HandedOver> {
  if (typeof ClipboardItem !== 'function' || navigator.clipboard?.write == null)
    throw new Error('This browser copies no pictures')
  const make = async (): Promise<Blob> => {
    const [uri] = await work.open()
    const png = await pngOf(uri)
    if (!work.may()) throw new Error('No longer available')
    return png
  }
  const png = make()
  // The clipboard may refuse before it is there, and nobody else hears it fail.
  png.catch(() => undefined)
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })])
  return 'done'
}
