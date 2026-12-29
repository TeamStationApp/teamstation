import type { ChatMessage, ChatMessageEnvelope } from '../../../common/api'
import {
  type AttachmentRef,
  type ChatContent,
  encodeContent,
  MAX_ATTACHMENT_SIZE,
  MAX_CIPHERTEXT,
  type PosterRef
} from '../../../common/chatContent'
import { newMessageId } from '../../../common/chatCrypto/messageIds'
import { type EnvelopeKind, sealMessage } from '../../../common/chatCrypto/seal'
import {
  openAttachment,
  sealAttachment
} from '../../../common/chatCrypto/stream'
import {
  type ChatLinkPreview,
  contentWithPreview,
  withoutThumbnail
} from '../../../common/chatLinkPreview'
import { b64, epochKeyOf, unb64 } from '../keyRecord'
import {
  ChatEngineError,
  type EngineContext,
  uncertainDelivery
} from './context'
import { reasonOf } from './links'
import { epochForSend } from './rotate'
import { stateOf } from './sync'

/**
 * Sealing and posting: a message under the chat's current epoch (made
 * first by `rotate.ts` when one is due), and attachments sealed, sent up in
 * parts and checked by digest.
 */

/** Refusals that mean "read the chat's keys again, then try once more". */
const RETRY = new Set(['staleEpoch', 'locked', 'staleIdentity'])

export interface PostAttempt {
  candidate?: { envelope: ChatMessageEnvelope; preview?: ChatLinkPreview }
  /** The post it was to take the place of had been stored. */
  stands?: boolean
}

interface PostOptions {
  targetIds?: string[]
  attachmentIds?: string[]
  posterAttachmentIds?: string[]
  preview?: ChatLinkPreview
  /**
   * The id of an earlier post that may have been stored, which this one takes
   * the place of: the server keeps one message under it, never two.
   */
  replaces?: string
}

async function preparePost(
  ctx: EngineContext,
  conversationId: string,
  kind: EnvelopeKind,
  content: ChatContent,
  options: PostOptions,
  id: string,
  preview?: ChatLinkPreview
): Promise<NonNullable<PostAttempt['candidate']>> {
  const plaintext = encodeContent(content)
  const epoch = await epochForSend(ctx, conversationId)
  const record = ctx.keys.record
  const identity = record.identity
  const epochKey = epochKeyOf(record, conversationId, epoch)
  if (identity == null || epochKey == null) {
    throw new ChatEngineError('notReady', 'This device is not linked')
  }
  const fields = {
    conversationId,
    epoch,
    messageId: id,
    senderUserId: ctx.userId,
    kind,
    epochKey,
    identitySecretKey: identity.keys.secretKey
  }
  let sealed = sealMessage({
    ...fields,
    plaintext:
      preview == null
        ? plaintext
        : contentWithPreview(content, preview, fields, epochKey)
  })
  if (preview != null && sealed.ciphertext.length > MAX_CIPHERTEXT) {
    preview = undefined
    sealed = sealMessage({ ...fields, plaintext })
  }
  const envelope: ChatMessageEnvelope = {
    id,
    epoch,
    kind,
    senderIdentityId: identity.id,
    ...(options.targetIds == null ? {} : { targetIds: options.targetIds }),
    ...(options.attachmentIds == null
      ? {}
      : { attachmentIds: options.attachmentIds }),
    ...(options.posterAttachmentIds == null
      ? {}
      : { posterAttachmentIds: options.posterAttachmentIds }),
    ...(preview?.thumbnail == null
      ? {}
      : { previewAttachmentId: preview.thumbnail.id }),
    nonce: b64(sealed.nonce),
    ciphertext: b64(sealed.ciphertext),
    signature: b64(sealed.signature)
  }
  return { envelope, preview }
}

/**
 * Seals `content` as one message of envelope `kind` and posts it. A post
 * refused because the epoch moved on, or the keys changed, is tried once
 * more after reading them again. Answers the stored envelope.
 */
export async function postContent(
  ctx: EngineContext,
  conversationId: string,
  kind: EnvelopeKind,
  content: ChatContent,
  options: PostOptions = {},
  attempt: PostAttempt = {}
): Promise<ChatMessage> {
  const id =
    attempt.candidate?.envelope.id ?? options.replaces ?? newMessageId()
  let preview = options.preview
  let retryEpoch = true
  for (;;) {
    const candidate =
      attempt.candidate ??
      (await preparePost(
        ctx,
        conversationId,
        kind,
        content,
        options,
        id,
        preview
      ))
    const { envelope } = candidate
    preview = candidate.preview
    attempt.candidate = candidate
    try {
      // Asked once. Without an answer it may be stored, and has held the
      // chat's queue for a deadline: `UnconfirmedChatPost` keeps the replay.
      const stored = await ctx.client.postChatMessage(conversationId, envelope)
      if (
        options.replaces != null &&
        stored.ciphertext !== envelope.ciphertext
      ) {
        // The earlier one, as the server has it: the caller reads it.
        attempt.stands = true
        return stored
      }
      const state = await stateOf(ctx, conversationId)
      state.envelopes.set(stored.seq, stored)
      state.opened.set(stored.id, {
        status: 'ok',
        content,
        ...(preview == null ? {} : { preview }),
        replacedIdentity: false
      })
      return stored
    } catch (error) {
      if (uncertainDelivery(error)) throw error
      delete attempt.candidate
      const reason = reasonOf(error)
      if (reason === 'attachment' && preview?.thumbnail != null) {
        preview = withoutThumbnail(preview)
        continue
      }
      if (!retryEpoch || reason == null || !RETRY.has(reason)) throw error
      retryEpoch = false
      if (reason === 'staleIdentity') await ctx.refreshKeys()
    }
  }
}

/** A file to send, as the pickers hand it over. */
export interface OutgoingFile {
  bytes: Uint8Array
  contentType: string
  fileName: string
  width?: number
  height?: number
  durationMs?: number
  /** A frame of a video, small enough to be loaded with its message. */
  poster?: OutgoingPoster
}

export interface OutgoingPoster {
  bytes: Uint8Array
  contentType: string
  width: number
  height: number
}

/**
 * Seals a file under a key of its own, sends the blob up in the parts the
 * server asks for, and completes it. Answers the reference a message
 * carries (its key included).
 */
export async function uploadAttachment(
  ctx: EngineContext,
  conversationId: string,
  file: OutgoingFile
): Promise<AttachmentRef> {
  if (file.bytes.length > MAX_ATTACHMENT_SIZE) {
    throw new ChatEngineError('attachment', 'The file is too large')
  }
  const sealed = sealAttachment(file.bytes)
  const digest = b64(sealed.digest)
  let upload = await ctx.client.createChatAttachment({
    conversationId,
    size: sealed.blob.length,
    digest
  })
  for (let round = 0; round < 3 && !upload.completed; round++) {
    for (const index of upload.missing) {
      const start = index * upload.partSize
      await ctx.client.putChatAttachmentPart(
        upload.id,
        index,
        sealed.blob.slice(start, start + upload.partSize)
      )
    }
    try {
      upload = await ctx.client.completeChatAttachment(upload.id)
    } catch (error) {
      if (reasonOf(error) !== 'partsMissing') throw error
      upload = await ctx.client.chatAttachment(upload.id)
    }
  }
  if (!upload.completed) {
    throw new ChatEngineError('attachment', 'The upload did not complete')
  }
  return {
    id: upload.id,
    key: b64(sealed.key),
    digest,
    size: file.bytes.length,
    contentType: file.contentType,
    fileName: file.fileName,
    ...(file.width == null ? {} : { width: file.width }),
    ...(file.height == null ? {} : { height: file.height }),
    ...(file.durationMs == null ? {} : { durationMs: file.durationMs })
  }
}

/**
 * Sends up a video's poster, sealed under a key of its own, as an attachment
 * beside the video's. Answers the reference the video's own then carries.
 */
export async function uploadPoster(
  ctx: EngineContext,
  conversationId: string,
  poster: OutgoingPoster
): Promise<PosterRef> {
  const { width, height } = poster
  const {
    fileName: _,
    durationMs: __,
    ...ref
  } = await uploadAttachment(ctx, conversationId, {
    ...poster,
    fileName: 'poster.jpg'
  })
  return { ...ref, width, height }
}

/** Fetches a blob by URL, until told that nobody wants it any more. */
export type FetchBytes = (
  url: string,
  signal?: AbortSignal
) => Promise<Uint8Array>

export const fetchBytes: FetchBytes = async (url, signal) => {
  const response = await fetch(url, { signal })
  if (!response.ok)
    throw new Error(`Fetching an attachment: ${response.status}`)
  return new Uint8Array(await response.arrayBuffer())
}

/** Fetches an attachment's blob, checks its digest, and opens it. */
export async function downloadAttachment(
  ctx: EngineContext,
  ref: AttachmentRef,
  fetchBlob: FetchBytes,
  signal?: AbortSignal
): Promise<Uint8Array> {
  const found = await ctx.client.chatAttachment(ref.id)
  if (signal?.aborted === true)
    throw new ChatEngineError('attachment', 'Cancelled')
  if (!found.completed || found.url == null) {
    throw new ChatEngineError('attachment', 'The attachment is not there')
  }
  const blob = await fetchBlob(found.url, signal)
  try {
    return openAttachment(unb64(ref.key), blob, unb64(ref.digest))
  } catch {
    throw new ChatEngineError('attachment', 'The attachment does not open')
  }
}
