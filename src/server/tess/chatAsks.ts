import { randomUUID } from 'node:crypto'

import { type Kysely, sql } from 'kysely'

import type {
  TessChatAsk,
  TessChatOutcome,
  TessChatRequest
} from '../../common/api'
import { newBoxKeyPair } from '../../common/chatCrypto/keys'
import { notFound } from '../../common/errors'
import { openTessChatAnswer } from '../../common/tessChatAnswer'
import { asUserId } from '../../common/userId'
import { b64 } from '../chat/wire'
import type { Database } from '../db/database'
import { isUuid } from './attachments'
import { whileLive } from './liveUser'

/**
 * What Tess's turn asks the person's app to do with their chats. A chat's
 * keys never leave the person's devices, so the server can neither read one
 * nor write in it: the app that is streaming the turn does, and answers.
 *
 * Each ask is a row and an event on that turn's own stream, so no other app
 * of the person's hears of it. The answer may reach any worker, so it goes
 * into the row, sealed to a key made for the one ask whose secret half stays
 * in the memory of the worker that asked. That worker looks at its row until
 * the answer is there, opens it and deletes the row. Nothing here logs an
 * answer or puts one in an error.
 */

/** How long the app has to answer: as long as a request of Tess's own has. */
export const CHAT_ASK_MS = 30000
/** How often a turn looks for its answer. */
export const CHAT_ASK_POLL_MS = 250

/** The app streaming a turn, and what ends the wait for its answer. */
export interface ChatApp {
  /** The turn, as its claim on the conversation names it. */
  turn: string
  /** Sends one ask down the turn's stream. */
  send: (ask: TessChatAsk) => void | Promise<void>
  /** Aborted when that stream closes. */
  closed: AbortSignal
  /** Aborted when the person stops the turn. */
  stopped: AbortSignal
  /** How often to look, and how long for, replaced in tests. */
  pollMs?: number
  limitMs?: number
}

/** How an ask ended: as the app said, or without an answer of its. */
export type AskOutcome =
  | TessChatOutcome
  /** The app's stream closed before it answered. */
  | 'closed'
  /** The person stopped the turn before it answered. */
  | 'stopped'
  /** No answer in time. */
  | 'silent'

export interface AskAnswer {
  outcome: AskOutcome
  /** What the app sealed, opened: only with `done`, and not yet checked. */
  answer?: unknown
}

export const NEEDS_APP =
  'Chat needs an up-to-date TeamStation app open. The person can update TeamStation, keep it open and ask again.'

/** Whether the turn's app can be asked anything now. */
export function canAsk(app: ChatApp | undefined): app is ChatApp {
  return app != null && !app.closed.aborted
}

/** Waits `ms`, or until one of `signals` is aborted. */
async function pause(
  ms: number,
  signals: readonly AbortSignal[]
): Promise<void> {
  if (signals.some(signal => signal.aborted)) return
  await new Promise<void>(resolve => {
    const done = (): void => {
      clearTimeout(timer)
      for (const signal of signals) signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    for (const signal of signals) signal.addEventListener('abort', done)
  })
}

/**
 * Asks the app for one thing and waits for its answer: until it comes, the
 * time is up, the app's stream closes or the person stops the turn. An
 * answer that arrived meanwhile is taken even then. The row is deleted with
 * the answer or without one. A failed look is tried again at the next.
 */
export async function askApp(
  db: Kysely<Database>,
  userId: string,
  app: ChatApp,
  ask: TessChatRequest
): Promise<AskAnswer> {
  const id = randomUUID()
  const key = newBoxKeyPair()
  const limitMs = app.limitMs ?? CHAT_ASK_MS
  await whileLive(db, userId, async trx => {
    await trx
      .insertInto('tess_chat_asks')
      .values({
        id,
        user_id: userId,
        turn: app.turn,
        expires_at: sql<Date>`now() + make_interval(secs => ${limitMs / 1000})`
      })
      .execute()
  })
  const until = performance.now() + limitMs
  await app.send({ id, publicKey: b64(key.publicKey), ask })
  for (;;) {
    await pause(app.pollMs ?? CHAT_ASK_POLL_MS, [app.closed, app.stopped])
    const over: AskOutcome | undefined = app.closed.aborted
      ? 'closed'
      : app.stopped.aborted
        ? 'stopped'
        : performance.now() >= until
          ? 'silent'
          : undefined
    const row = await db
      .deleteFrom('tess_chat_asks')
      .where('id', '=', id)
      .$if(over == null, query => query.where('outcome', 'is not', null))
      .returning(['outcome', 'box'])
      .executeTakeFirst()
      .catch(() => undefined)
    if (row?.outcome != null) {
      const outcome = row.outcome as TessChatOutcome
      if (outcome !== 'done' || row.box == null) return { outcome }
      try {
        return {
          outcome,
          answer: openTessChatAnswer(
            key.secretKey,
            id,
            asUserId(userId),
            row.box
          )
        }
      } catch {
        // Sealed by somebody else, or to another key.
        return { outcome: 'failed' }
      }
    }
    if (over != null) return { outcome: over }
  }
}

/**
 * Takes the app's answer to one of the person's asks, once: an ask that is
 * unknown, somebody else's, past its time or already answered is not found.
 */
export async function answerAsk(
  db: Kysely<Database>,
  userId: string,
  askId: string,
  outcome: TessChatOutcome,
  box: Uint8Array | undefined
): Promise<void> {
  const taken = isUuid(askId)
    ? await db
        .updateTable('tess_chat_asks')
        .set({ outcome, box: box == null ? null : Buffer.from(box) })
        .where('id', '=', askId)
        .where('user_id', '=', userId)
        .where('expires_at', '>', sql<Date>`now()`)
        .where('outcome', 'is', null)
        .returning('id')
        .executeTakeFirst()
    : undefined
  if (taken == null) throw notFound('Tess is not waiting for this answer')
}

/** Deletes what a turn that died left behind, once past its time. */
export async function deletePastAsks(db: Kysely<Database>): Promise<number> {
  const { numDeletedRows } = await db
    .deleteFrom('tess_chat_asks')
    .where('expires_at', '<', sql<Date>`now()`)
    .executeTakeFirstOrThrow()
  return Number(numDeletedRows)
}

/** Why the app read nothing, as the model is told it. */
const UNREAD: Readonly<Record<AskOutcome, string>> = {
  done: 'The app gave an answer that could not be read. Try once more.',
  unknown: 'The app could not read it. Try once more.',
  noIdentity:
    'This device cannot read their chats yet. Send the person to [Chat devices](/chat/devices) to link it.',
  opening:
    'Chat is still opening in their app. Try once more; if it is still opening, say so.',
  locked:
    'This device cannot open that chat yet. It unlocks when another member opens TeamStation.',
  tooYoung:
    'Chat is not open to this person: it needs an age of at least 13 on their account.',
  notFound: 'The person is in no such chat. Find its id with chat_list.',
  noMessage:
    'That message was not found among the recent ones. Read the chat again with chat_read.',
  notTheirs: 'That is not a message of theirs.',
  readOnly: 'The person may only read that chat.',
  refused: 'The server refused to let them read that chat.',
  failed: 'The app could not read it. Try once more, then say so.',
  closed: 'The app was closed before it answered. The person can ask again.',
  stopped: 'Not finished: the person stopped Tess first.',
  silent:
    'The app gave no answer in time. The person can ask again with TeamStation open.'
}

export function unreadReason(outcome: AskOutcome): string {
  return UNREAD[outcome]
}

/** How a confirmed change to a chat ended. */
export interface ChatChangeEnd {
  status: 'done' | 'failed' | 'unknown'
  /** What the model is told after the change's name. */
  words: string
}

const MAYBE_SENT: ChatChangeEnd = {
  status: 'unknown',
  words:
    'no answer came from the app, so it may or may not have been sent. It is not sent again by itself. Tell them to look in the chat before asking for it again.'
}

const NOT_SENT: Readonly<
  Record<Exclude<TessChatOutcome, 'done' | 'unknown'>, string>
> = {
  noIdentity:
    'this device cannot use their chats yet. Say so, and send them to [Chat devices](/chat/devices) to link it.',
  opening: 'chat was still opening in their app. You may propose it again.',
  locked:
    'this device cannot write in that chat yet. It unlocks when another member opens TeamStation.',
  tooYoung:
    'chat is not open to this person: it needs an age of at least 13 on their account.',
  notFound: 'the person is in no such chat.',
  noMessage: 'that message was not found in the chat.',
  notTheirs: 'it is not a message of theirs, so they may not change it.',
  readOnly: 'the chat is closed, or the person may only read it.',
  refused: 'the server refused it.',
  failed: 'the app could not reach TeamStation.'
}

/** What becomes of a confirmed change to a chat, by how its ask ended. */
export function chatChangeEnd(outcome: AskOutcome): ChatChangeEnd {
  switch (outcome) {
    case 'done':
      return { status: 'done', words: 'it was done.' }
    case 'unknown':
    case 'closed':
    case 'stopped':
    case 'silent':
      return MAYBE_SENT
    default:
      return {
        status: 'failed',
        words: `nothing was sent: ${NOT_SENT[outcome]}`
      }
  }
}
