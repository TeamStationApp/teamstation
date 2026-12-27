import {
  asArray,
  asBoolean,
  asNumber,
  asObject,
  asOptional,
  asString,
  asUnknown,
  type Cleaner
} from 'cleaners'
import { base64url } from 'rfc4648'

import { fromUtf8, utf8 } from './chatCrypto/bytes'
import { isMessageId } from './chatCrypto/messageIds'
import { asUserId, type UserId, userIdOfGumbo } from './userId'

/**
 * What is inside a chat message, once it is opened.
 *
 * Content is JSON, UTF-8, sealed by `chatCrypto/seal.ts`; the server never
 * sees any of it. These cleaners run on every message a device opens, so a
 * member's client that sends something malformed or oversized is refused by
 * every reader, not trusted by one.
 */

/** The longest body, in characters (Unicode code points). */
export const MAX_BODY = 8000
/** Maximum ciphertext bytes in a posted message envelope. */
export const MAX_CIPHERTEXT = 64 * 1024
/** The most attachments one message holds. */
export const MAX_ATTACHMENTS = 10
/** The largest attachment, in bytes before encryption. */
export const MAX_ATTACHMENT_SIZE = 100 * 1024 * 1024
/** The largest poster of a video, in bytes before encryption, and its longest side. */
export const MAX_POSTER_BYTES = 96 * 1024
export const MAX_POSTER_SIDE = 480
/** The longest reaction, in UTF-16 units: room for any emoji sequence. */
export const MAX_EMOJI = 64
/** The longest file name or content type. */
const MAX_LABEL = 255

export interface AttachmentRef {
  id: string
  /** The attachment's own key, base64url (32 bytes). */
  key: string
  /** SHA-256 of the encrypted blob, base64url. */
  digest: string
  /** Bytes before encryption. */
  size: number
  contentType: string
  fileName: string
  width?: number
  height?: number
  durationMs?: number
  /** A frame of a video, an attachment of its own. */
  poster?: PosterRef
}

/** A video's poster, as its reference carries it. */
export interface PosterRef {
  id: string
  /** The poster's own key, base64url (32 bytes). */
  key: string
  /** SHA-256 of the encrypted blob, base64url. */
  digest: string
  /** Bytes before encryption. */
  size: number
  contentType: string
  width: number
  height: number
}

export interface ChatQuote {
  id: string
  authorId: UserId
  snippet: string
}

export type ChatContent =
  | {
      type: 'text'
      body: string
      mentions: UserId[]
      quote?: ChatQuote
      attachments: AttachmentRef[]
    }
  | { type: 'reaction'; targetId: string; emoji: string; remove: boolean }
  | { type: 'edit'; targetId: string; body: string; mentions: UserId[] }
  | { type: 'delete'; targetId: string }

const asWhole =
  (low: number, high: number): Cleaner<number> =>
  raw => {
    const value = asNumber(raw)
    if (!Number.isSafeInteger(value) || value < low || value > high) {
      throw new TypeError(`Expected a whole number from ${low} to ${high}`)
    }
    return value
  }

const asText =
  (most: number): Cleaner<string> =>
  raw => {
    const text = asString(raw)
    // Code points, so an emoji counts once, whatever its UTF-16 length.
    if (text.length > most && Array.from(text).length > most) {
      throw new TypeError(`Longer than ${most} characters`)
    }
    return text
  }

const asLabel: Cleaner<string> = raw => {
  const text = asString(raw)
  if (text === '' || text.length > MAX_LABEL) {
    throw new TypeError(`Expected 1 to ${MAX_LABEL} characters`)
  }
  return text
}

const asMessageIdText: Cleaner<string> = raw => {
  if (!isMessageId(raw)) throw new TypeError('Expected a message id')
  return raw
}

const asKey32: Cleaner<string> = raw => {
  const text = asString(raw)
  let bytes: Uint8Array
  try {
    bytes = base64url.parse(text, { loose: true })
  } catch {
    throw new TypeError('Expected base64url')
  }
  if (bytes.length !== 32) throw new TypeError('Expected 32 bytes')
  return text
}

const asMentions = asArray(asUserId)

const asAttachmentFields = asObject({
  id: asLabel,
  key: asKey32,
  digest: asKey32,
  size: asWhole(0, MAX_ATTACHMENT_SIZE),
  contentType: asLabel,
  fileName: asLabel,
  width: asOptional(asWhole(0, 100000)),
  height: asOptional(asWhole(0, 100000)),
  durationMs: asOptional(asWhole(0, Number.MAX_SAFE_INTEGER)),
  poster: asUnknown
})

const asPosterFields = asObject({
  id: asLabel,
  key: asKey32,
  digest: asKey32,
  size: asWhole(0, MAX_ATTACHMENT_SIZE),
  contentType: asLabel,
  width: asWhole(0, 100000),
  height: asWhole(0, 100000)
})

/** Whether a video's poster is one that every device may load and draw. */
export function isVideoPoster(
  poster: Pick<PosterRef, 'size' | 'contentType' | 'width' | 'height'>
): boolean {
  const fits = (side: number): boolean => side >= 1 && side <= MAX_POSTER_SIDE
  return (
    poster.contentType === 'image/jpeg' &&
    poster.size > 0 &&
    poster.size <= MAX_POSTER_BYTES &&
    fits(poster.width) &&
    fits(poster.height)
  )
}

/** A video's poster, or none: a damaged one never keeps its message shut. */
function posterOf(raw: unknown): PosterRef | undefined {
  if (raw == null) return undefined
  try {
    const poster = asPosterFields(raw)
    return isVideoPoster(poster) ? poster : undefined
  } catch {
    return undefined
  }
}

/** One attachment reference, with absent dimensions left out rather than undefined. */
export const asAttachmentRef: Cleaner<AttachmentRef> = raw => {
  const {
    width,
    height,
    durationMs,
    poster: given,
    ...rest
  } = asAttachmentFields(raw)
  const poster = rest.contentType.startsWith('video/')
    ? posterOf(given)
    : undefined
  return {
    ...rest,
    ...(width == null ? {} : { width }),
    ...(height == null ? {} : { height }),
    ...(durationMs == null ? {} : { durationMs }),
    ...(poster == null ? {} : { poster })
  }
}

const asAttachments: Cleaner<AttachmentRef[]> = raw => {
  const list = asArray(asAttachmentRef)(raw)
  if (list.length > MAX_ATTACHMENTS) {
    throw new TypeError(`More than ${MAX_ATTACHMENTS} attachments`)
  }
  return list
}

const asQuote: Cleaner<ChatQuote> = asObject({
  id: asMessageIdText,
  authorId: asUserId,
  snippet: asText(MAX_BODY)
})

const asEmoji: Cleaner<string> = raw => {
  const text = asString(raw)
  if (text === '' || text.length > MAX_EMOJI) {
    throw new TypeError('Expected an emoji')
  }
  return text
}

const asTextContent = asObject({
  type: asString,
  body: asText(MAX_BODY),
  mentions: asMentions,
  quote: asOptional(asQuote),
  attachments: asAttachments
})

const asReactionContent = asObject({
  type: asString,
  targetId: asMessageIdText,
  emoji: asEmoji,
  remove: asBoolean
})

const asEditContent = asObject({
  type: asString,
  targetId: asMessageIdText,
  body: asText(MAX_BODY),
  mentions: asMentions
})

const asDeleteContent = asObject({ type: asString, targetId: asMessageIdText })

/** One message's content. Anything else, or anything over a limit, throws. */
export const asChatContent: Cleaner<ChatContent> = raw => {
  const type = asObject({ type: asString })(raw).type
  switch (type) {
    case 'text': {
      const { body, mentions, quote, attachments } = asTextContent(raw)
      return quote == null
        ? { type, body, mentions, attachments }
        : { type, body, mentions, quote, attachments }
    }
    case 'reaction': {
      const { targetId, emoji, remove } = asReactionContent(raw)
      return { type, targetId, emoji, remove }
    }
    case 'edit': {
      const { targetId, body, mentions } = asEditContent(raw)
      return { type, targetId, body, mentions }
    }
    case 'delete':
      return { type, targetId: asDeleteContent(raw).targetId }
    default:
      throw new TypeError(`Unknown content type ${type}`)
  }
}

/** Keep the exact bytes of existing reports. Remove only the optional private field. */
export function originalReportContent(plaintext: string): string {
  let content: unknown
  try {
    content = JSON.parse(plaintext)
  } catch {
    return plaintext
  }
  if (
    content == null ||
    typeof content !== 'object' ||
    Array.isArray(content) ||
    !Object.prototype.hasOwnProperty.call(content, 'sealedPreview')
  )
    return plaintext
  const original: Record<string, unknown> = { ...content }
  delete original.sealedPreview
  return JSON.stringify(original)
}

/** Content as the bytes `sealMessage` takes: checked, then UTF-8 JSON. */
export function encodeContent(content: ChatContent): Uint8Array {
  return utf8(JSON.stringify(asChatContent(content)))
}

/** The bytes `openMessage` returns, back to checked content. */
export function decodeContent(bytes: Uint8Array): ChatContent {
  // Only authenticated plaintext reaches this reader. The bytes signed and
  // encrypted by an older sender remain untouched; normalize their IDs here.
  const raw = asObject(asUnknown)(JSON.parse(fromUtf8(bytes)))
  const openedId: Cleaner<UserId> = value =>
    typeof value === 'number' ? userIdOfGumbo(value) : asUserId(value)
  if (raw.type === 'text' || raw.type === 'edit') {
    raw.mentions = asArray(openedId)(raw.mentions)
    if (raw.type === 'text' && raw.quote != null) {
      const quote = asObject(asUnknown)(raw.quote)
      raw.quote = { ...quote, authorId: openedId(quote.authorId) }
    }
  }
  return asChatContent(raw)
}
