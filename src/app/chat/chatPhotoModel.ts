import type { AttachmentRef } from '../../common/chatContent'
import type { MessageView } from './engine/apply'

/** What the message menu does with a message's photos. */
export type PhotoAction = 'savePhotos' | 'copyPhoto' | 'downloadPhotos'

/** A message's photos, in its order: no video and no other file. */
export const photosOf = (
  message: Pick<MessageView, 'attachments'>
): AttachmentRef[] =>
  message.attachments.filter(({ contentType }) =>
    contentType.startsWith('image/')
  )

/** The extensions a type goes by, the usual one first. */
const EXTENSIONS: Record<string, readonly string[]> = {
  'image/jpeg': ['jpg', 'jpeg', 'jpe'],
  'image/png': ['png'],
  'image/gif': ['gif'],
  'image/webp': ['webp'],
  'image/heic': ['heic', 'heif'],
  'image/heif': ['heif', 'heic'],
  'image/avif': ['avif'],
  'image/bmp': ['bmp'],
  'image/tiff': ['tiff', 'tif'],
  'image/svg+xml': ['svg'],
  'video/mp4': ['mp4', 'm4v'],
  'video/quicktime': ['mov', 'qt'],
  'video/webm': ['webm'],
  'video/3gpp': ['3gp'],
  'video/x-matroska': ['mkv'],
  'video/x-m4v': ['m4v']
}

/** The longest name, in UTF-8 bytes, that every file system here takes. */
const MOST_BYTES = 200

const bytesIn = (text: string): number => new TextEncoder().encode(text).length

/**
 * The name a photo or video is handed over by: its own, with nothing in it
 * that would leave its folder, and with its type's extension, which is all
 * that some apps, and Android's own provider, go by.
 */
export function mediaFileName(
  attachment: Pick<AttachmentRef, 'fileName' | 'contentType'>
): string {
  const type = attachment.contentType.split(';')[0].trim().toLowerCase()
  const known = EXTENSIONS[type]
  // eslint-disable-next-line no-control-regex -- What a name may not hold.
  let name = attachment.fileName.replace(/[/\u0000-\u001f\u007f]/g, '_').trim()
  if (/^\.*$/.test(name)) name = type.startsWith('video/') ? 'Video' : 'Photo'
  const own = /\.([a-z0-9]{1,8})$/i.exec(name)?.[1]
  const fits =
    known == null
      ? own != null
      : own != null && known.includes(own.toLowerCase())
  const extension = fits ? `.${own}` : known == null ? '' : `.${known[0]}`
  let stem = fits ? name.slice(0, -extension.length) : name
  if (bytesIn(stem + extension) > MOST_BYTES) {
    const letters = Array.from(stem)
    while (bytesIn(letters.join('') + extension) > MOST_BYTES) letters.pop()
    stem = letters.join('')
  }
  return stem + extension
}
