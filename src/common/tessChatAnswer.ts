import {
  asArray,
  asBoolean,
  asNumber,
  asObject,
  asOptional,
  asString,
  type Cleaner
} from 'cleaners'

import { fromUtf8, join, lp, utf8 } from './chatCrypto/bytes'
import { hpkeOpen, hpkeSeal } from './chatCrypto/hpke'
import { identityBytes } from './chatCrypto/userId'
import type { UserId } from './userId'

/**
 * What the person's app answers Tess about their chats, and how it is sealed
 * on its way to her. The app reads the chat with the keys on that device and
 * seals the answer to a key made for the one question, whose secret half the
 * worker running her turn holds in memory. The database, which carries the
 * answer from one worker to another, holds only the sealed box.
 */

/** The most chats one list answers. */
export const TESS_CHAT_LIST = 100
/** The most messages one read answers. */
export const TESS_CHAT_PAGE = 50
/** The most characters of messages, as JSON, that one read answers. */
export const TESS_CHAT_CHARS = 60000
/**
 * The largest sealed answer, in bytes: the most characters, each of three
 * bytes, with room for what is around them.
 */
export const MAX_TESS_CHAT_BOX = 256 * 1024

/** One of the person's chats, without a word of what was said in it. */
export const asTessChatItem = asObject({
  id: asString,
  title: asString,
  kind: asString,
  unread: asNumber
})
export type TessChatItem = ReturnType<typeof asTessChatItem>

export interface TessChatList {
  chats: TessChatItem[]
  /** How many there are, when more than are here. */
  total?: number
}
export const asTessChatList: Cleaner<TessChatList> = asObject({
  chats: asArray(asTessChatItem),
  total: asOptional(asNumber)
})

/**
 * One message as Tess reads it. An attachment is its name and type, never
 * its key, which the cleaner would drop.
 */
export interface TessChatMessage {
  id: string
  from: string
  mine?: boolean
  at: string
  text: string
  edited?: boolean
  /** The id of the message it replies to. */
  replyTo?: string
  attachments?: Array<{ name: string; type: string }>
  /** Each emoji, with how many reacted with it. */
  reactions?: string[]
  /** Why there is no text: it was deleted, or this device cannot open it. */
  missing?: string
}
export const asTessChatMessage: Cleaner<TessChatMessage> = asObject({
  id: asString,
  from: asString,
  mine: asOptional(asBoolean),
  at: asString,
  text: asString,
  edited: asOptional(asBoolean),
  replyTo: asOptional(asString),
  attachments: asOptional(
    asArray(asObject({ name: asString, type: asString }))
  ),
  reactions: asOptional(asArray(asString)),
  missing: asOptional(asString)
})

export const asTessChatPage = asObject({
  title: asString,
  /** Oldest first, newest last. */
  messages: asArray(asTessChatMessage),
  /** There are older ones, which a read `before` the first of these gives. */
  earlier: asOptional(asBoolean, false)
})
export type TessChatPage = ReturnType<typeof asTessChatPage>

/**
 * The newest of `messages` that one read may answer: at most
 * `TESS_CHAT_PAGE`, and `TESS_CHAT_CHARS` characters as JSON.
 */
export function newestThatFit(
  messages: readonly TessChatMessage[]
): TessChatMessage[] {
  const kept: TessChatMessage[] = []
  let chars = 2
  for (const message of messages.slice(-TESS_CHAT_PAGE).reverse()) {
    chars += JSON.stringify(message).length + 1
    if (chars > TESS_CHAT_CHARS) break
    kept.push(message)
  }
  return kept.reverse()
}

const LABEL = 'teamstation/tess-chat-answer/v1'

/**
 * What an answer is bound to beside its key: this use of the box, the one
 * question it answers and the person asked. The label's own length comes
 * first, so it can never be read as the data of a chat's grant, which starts
 * with a conversation's id.
 */
function answerAad(askId: string, userId: UserId): Uint8Array {
  return join(lp(LABEL), lp(askId), identityBytes(userId))
}

/** Seals an answer to the key its question came with. */
export function sealTessChatAnswer(
  publicKey: Uint8Array,
  askId: string,
  userId: UserId,
  answer: TessChatList | TessChatPage
): Uint8Array {
  return hpkeSeal(
    'grant',
    publicKey,
    answerAad(askId, userId),
    utf8(JSON.stringify(answer))
  )
}

/**
 * Opens an answer. One sealed to another key, for another question or by
 * another person's app throws, and so does one that is not JSON.
 */
export function openTessChatAnswer(
  secretKey: Uint8Array,
  askId: string,
  userId: UserId,
  box: Uint8Array
): unknown {
  return JSON.parse(
    fromUtf8(hpkeOpen('grant', secretKey, answerAad(askId, userId), box))
  ) as unknown
}
