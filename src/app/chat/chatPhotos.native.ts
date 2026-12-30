import ReactNativeBlobUtil from 'react-native-blob-util'

import { sweepOpened } from './chatFiles.native'
import { mediaFileName, type PhotoAction } from './chatPhotoModel'
import type { HandedOver, MediaShare, PhotoWork } from './chatPhotos'
import { addCopy, copiesToDrop, dropCopy } from './chatShareCopies'
import NativeChatPhotos from './NativeChatPhotos'

/**
 * A chat's photo or video handed to the phone's share sheet, and its photos
 * added to the phone's library. The sheet, and the app chosen in it, read a
 * copy of the file: the one on show is let go whenever the viewer no longer
 * needs it.
 */

export const canShareMedia: boolean = true

const pathOf = (uri: string): string =>
  decodeURIComponent(uri.replace(/^file:\/\//, ''))

let made = 0

const remove = async (folder: string): Promise<void> => {
  dropCopy(folder)
  await ReactNativeBlobUtil.fs.unlink(folder).catch(() => undefined)
}

/**
 * Copies the file on the disk alone, whatever its size, and opens the sheet on
 * the copy. One that may not be handed over by then is deleted, and so is one
 * that fails.
 */
export async function shareMedia(media: MediaShare): Promise<boolean> {
  const module = NativeChatPhotos
  if (module == null) throw new Error('This build cannot share')
  const { attachment, anchor } = media
  const { fs } = ReactNativeBlobUtil
  await sweepOpened()
  for (const old of copiesToDrop(attachment.size)) await remove(old)
  const folder = `${fs.dirs.CacheDir}/chat-share/${Date.now()}${++made}`
  const path = `${folder}/${mediaFileName(attachment)}`
  addCopy(folder, attachment.size)
  try {
    await fs.mkdir(folder)
    await fs.cp(pathOf(media.uri), path)
    if (!media.may()) {
      await remove(folder)
      return false
    }
    media.onOpens()
    module.allowCopy(true)
    const { x, y, width, height } = anchor
    await module.share(path, attachment.contentType, x, y, width, height)
    return true
  } catch (error) {
    await remove(folder)
    throw error
  }
}

export async function shareClosed(): Promise<void> {
  await NativeChatPhotos?.shareClosed()
}

export function allowCopy(allowed: boolean): void {
  NativeChatPhotos?.allowCopy(allowed)
}

const SAVES: readonly PhotoAction[] = ['savePhotos']

/** What the message menu does with photos here. */
export const photoActions = (): readonly PhotoAction[] => SAVES

/**
 * Adds photos to the phone's library, the files that were sent, by their own
 * names. An iPhone asks the person the first time, before anything is opened.
 */
export async function savePhotos(work: PhotoWork): Promise<HandedOver> {
  const module = NativeChatPhotos
  if (module == null) throw new Error('This build cannot save')
  if (!(await module.requestSave())) return 'refused'
  const uris = await work.open()
  if (!work.may()) return 'stopped'
  await module.savePhotos(
    work.photos.map((photo, at) => ({
      path: pathOf(uris[at]),
      name: mediaFileName(photo),
      contentType: photo.contentType
    }))
  )
  return 'done'
}

export async function downloadPhotos(_work: PhotoWork): Promise<HandedOver> {
  throw new Error('A phone saves to its library')
}

export async function copyPhoto(_work: PhotoWork): Promise<HandedOver> {
  throw new Error('A phone copies from the share sheet')
}
