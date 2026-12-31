import type { TessChange, TessChatAsk, TessScreen } from '../../common/api'
import {
  badRequest,
  HttpError,
  tooLarge,
  unavailable
} from '../../common/errors'
import { modelSettingLabel } from '../../common/modelSettings'
import {
  ownedAttachments,
  pendingRegistrationPages,
  pruneAttachments
} from './attachments'
import {
  clearExpiredChanges,
  expirePendingChanges,
  restoreExpiredChanges,
  runChange,
  runChanges
} from './changes'
import type { ChatApp } from './chatAsks'
import { ChatRead, chatRead, idsOf } from './chatTools'
import {
  compact,
  contextLimits,
  describeAttachments,
  estimateTokens,
  fitPictures,
  summarizeBefore
} from './compaction'
import {
  appendMessages,
  attachmentIdsOf,
  attachmentsById,
  callModel,
  contextTokensOf,
  loadConversation,
  type ModelDeps,
  requestMessages,
  saveContextTokens,
  type StoredBlock,
  TOOL_LIMIT_NOTICE,
  withoutPrivateDates
} from './conversation'
import { whileLive } from './liveUser'
import type { Credentials } from './loopback'
import {
  type ContentBlock,
  countTokens,
  isTooLarge,
  isTooLong,
  isUnknownModel,
  MAX_TOKENS,
  type MessageParam,
  type MessagesRequest,
  type MessagesResponse,
  type MessagesStreamEvent,
  type SystemBlock,
  TessStopped,
  type TextBlock,
  type ToolResultBlock,
  type ToolUseBlock
} from './messagesApi'
import { systemBlocks } from './prompt'
import { Secrets, secretsGiven } from './secrets'
import { openSourceIndex, sourceIndexPath } from './sourceTools'
import { stepLabel } from './stepLabels'
import { runTool, type ToolOutcome, TOOLS } from './tools'
import { withTurn } from './turns'
import { userContext } from './userContext'

/**
 * One turn of a conversation with Tess: the person's message stored, the
 * model called, each tool it asks for run and its result sent back, until it
 * answers in text. Every request and response is stored as it goes, a tool
 * call always with its result, so the stored conversation is always one the
 * model accepts next time.
 *
 * Chat is encrypted between the person's devices, so once a turn has read one
 * (`chat_read`) it stores nothing that may quote it: the messages, what she
 * writes and thinks from then on, what she asks tools and what they answer
 * are all in this worker's memory alone, for the rest of the turn
 * (`unquoted`, `storedResult`).
 */

/** How many responses of one turn may ask for tools. */
export const MAX_TOOL_ROUNDS = 20

export const TOOL_LIMIT = 'Tool limit reached; answer with what you have'
export { TOOL_LIMIT_NOTICE }
export const TOO_LARGE_NOW =
  'That answer is too large for the conversation now. Ask for less, or answer with what you have.'
/** The result of a tool call left unrun when the person stopped the turn. */
export const STOPPED_BEFORE_RUN = 'Not run: the person stopped Tess first'

export interface TessDeps extends ModelDeps {
  /** This server's own origin, read when a tool runs: see `loopback.ts`. */
  origin: () => string
  /** Optional index override for isolated tests. */
  sourceIndex?: string
}

/** Who Tess is answering, and the credentials her tools act with. */
export interface TessUser {
  userId: string
  isAdmin: boolean
  credentials: Credentials
  /**
   * Set when their app does what Tess asks of their chats and has this
   * turn's stream open: aborted when that stream closes.
   */
  chat?: AbortSignal
}

/**
 * What a turn tells as it happens, for the app to show: each piece of the
 * summary of Tess's thinking and of her text, a separate block's starting
 * on a new paragraph; each tool call as a step, labelled (`stepLabels.ts`),
 * when it starts and when it ends, with the chat it reads; what the app is
 * asked to do with the person's chats (`chatAsks.ts`); once the person's
 * message (or the note of the changes they confirmed) is stored, the id it
 * was stored with, and the change, or the batch of changes, as each ended;
 * before the message is stored, `preparing` when the conversation is to be
 * made fit for it first (pictures described, or the conversation compacted),
 * model calls that may take a while, and before a batch of changes runs, its
 * requests one after another; and,
 * when the turn fails before anything of her answer is stored, `takenBack`
 * once the stored message is deleted again, just before the turn throws.
 */
export type TurnEvent =
  | { type: 'thinking'; delta: string }
  | { type: 'text'; delta: string }
  | {
      type: 'step'
      /** The tool call's id. */
      id: string
      label: string
      status: 'running' | 'done' | 'failed'
      conversationId?: string
    }
  | ({ type: 'chatAsk' } & TessChatAsk)
  | {
      type: 'stored'
      fromId: number
      change?: TessChange
      changes?: TessChange[]
    }
  | { type: 'preparing' }
  | { type: 'takenBack' }

/**
 * Told each `TurnEvent`; the turn waits for what it answers to `stored`,
 * `preparing`, `step`, `chatAsk` and `takenBack`.
 */
export type TurnEvents = (event: TurnEvent) => void | Promise<void>

export interface TurnInput {
  text: string
  attachmentIds?: readonly string[]
  /** The page beside the chat, from a wide screen. */
  screen?: TessScreen
  /** The app's id for the message, shown on it. */
  clientId?: string
}

/**
 * The person says something. While another of their turns is running it is
 * refused with 409. Their uploads no message names that are a day old are
 * cleared, but for this message's. The conversation is compacted first when
 * it needs to be; their pending changes expire, since they have moved on; then
 * Tess answers. A message with attachments that would take the conversation
 * over the ceiling is refused with 413 and not kept. Its attachments are, so
 * the app can send it again, as it gives the draft back, without the one
 * that is too large. When Tess fails before she has stored anything of her
 * answer (the model is down or out of time), the message is taken back and
 * the changes it expired are pending again, as the app shows them: the app
 * gives the draft back to send again, and a resend is then the only copy.
 * A turn the person stops (by its `clientId`) is not a failure: the
 * message stays, with the reply as far as it was stored and a note that it
 * was stopped. Answers the id of the stored message.
 */
export async function runTurn(
  deps: TessDeps,
  user: TessUser,
  input: TurnInput,
  onEvent?: TurnEvents
): Promise<number> {
  const text = input.text.trim()
  const attachments = await ownedAttachments(
    deps.db,
    user.userId,
    input.attachmentIds ?? []
  )
  if (text === '' && attachments.length === 0)
    throw badRequest('Say something to Tess')
  try {
    return await withTurn(
      deps.db,
      user.userId,
      input.clientId,
      async (signal, startedAt, owner) =>
        await turn(
          deps,
          user,
          input,
          text,
          attachments,
          { signal, startedAt, chat: chatAppOf(user, owner, signal, onEvent) },
          onEvent
        )
    )
  } catch (error) {
    if (!isUnknownModel(error)) throw error
    throw unavailable(
      user.isAdmin
        ? `Anthropic does not know the model slug "${deps.settings.model}". Change "${modelSettingLabel('tessSlug')}" on Node administration.`
        : 'Tess is unavailable right now'
    )
  }
}

/** The claim a turn runs under: what stops it, and when it began. */
interface Claim {
  signal: AbortSignal
  startedAt: string
  /** The app streaming it, when it can do chat. */
  chat?: ChatApp
  /** It answers a confirmation, which is never taken back. */
  confirms?: boolean
}

/** The app a turn may ask about the person's chats: the one streaming it. */
function chatAppOf(
  user: TessUser,
  turn: string,
  stopped: AbortSignal,
  onEvent: TurnEvents | undefined
): ChatApp | undefined {
  return user.chat == null || onEvent == null
    ? undefined
    : {
        turn,
        closed: user.chat,
        stopped,
        send: async ask => {
          await onEvent({ type: 'chatAsk', ...ask })
        }
      }
}

async function turn(
  deps: TessDeps,
  user: TessUser,
  input: TurnInput,
  text: string,
  attachments: ReadonlyArray<{ id: string }>,
  claim: Claim,
  onEvent?: TurnEvents
): Promise<number> {
  await pruneAttachments(
    deps.db,
    user.userId,
    attachments.map(row => row.id)
  )
  const content: StoredBlock[] = [
    ...(text === '' ? [] : [{ type: 'text' as const, text }]),
    ...attachments.map(row => ({ type: 'attachment' as const, id: row.id })),
    {
      type: 'moment',
      sentAt: (deps.now?.() ?? new Date()).toISOString(),
      ...(input.screen == null ? {} : { screen: input.screen }),
      ...(input.clientId == null ? {} : { clientId: input.clientId })
    }
  ]
  const system = await systemFor(deps, user)
  await guard(deps, user.userId, system, content, onEvent)
  const expired = await expirePendingChanges(deps.db, user.userId)
  const [id] = await appendMessages(deps.db, user.userId, [
    { role: 'user', content }
  ])
  // Once the message stands, what it expired stays so. The sweep clears what
  // this could not.
  const clear = async (): Promise<void> => {
    await clearExpiredChanges(deps.db, user.userId, expired).catch(
      () => undefined
    )
  }
  try {
    await onEvent?.({ type: 'stored', fromId: id })
    await respond(deps, user, system, claim, onEvent)
  } catch (error) {
    if (await takeBack(deps, user.userId, id)) {
      await restoreExpiredChanges(deps.db, user.userId, expired)
      await onEvent?.({ type: 'takenBack' })
    } else await clear()
    throw error
  }
  await clear()
  return id
}

/**
 * Deletes the person's message `id` when nothing has been stored after it,
 * and answers whether it did. Once a tool round is stored the message stays
 * with it, since the round answers it.
 */
async function takeBack(
  deps: TessDeps,
  userId: string,
  id: number
): Promise<boolean> {
  const later = await deps.db
    .selectFrom('tess_messages')
    .select('id')
    .where('user_id', '=', userId)
    .where('id', '>', id)
    .limit(1)
    .executeTakeFirst()
  if (later != null) return false
  await deps.db
    .deleteFrom('tess_messages')
    .where('user_id', '=', userId)
    .where('id', '=', id)
    .execute()
  return true
}

/**
 * The person held Confirm on a change. While another of their turns is
 * running it is refused with 409, and does not run. It runs once, then Tess
 * is told what the server answered and reports it. Her report failing does not undo the
 * change, which has run: the answer is still the change. Stopping the turn
 * (by its `clientId`) stops only her report: the change has run by then.
 * Answers the change and the id the report's messages start from.
 */
export async function confirmTurn(
  deps: TessDeps,
  user: TessUser,
  changeId: string,
  onEvent?: TurnEvents,
  clientId?: string
): Promise<{ change: TessChange; fromId: number }> {
  return await withTurn(
    deps.db,
    user.userId,
    clientId,
    async (signal, startedAt, owner) => {
      const chat = chatAppOf(user, owner, signal, onEvent)
      const { change, note } = await runChange(
        { ...deps, chat },
        user.userId,
        user.credentials,
        changeId
      )
      const [fromId] = await appendMessages(deps.db, user.userId, [
        {
          role: 'user',
          content: [{ type: 'confirmation', changeId, text: note }]
        }
      ])
      try {
        await onEvent?.({ type: 'stored', fromId, change })
        await respond(
          deps,
          user,
          await systemFor(deps, user),
          { signal, startedAt, chat, confirms: true },
          onEvent
        )
      } catch (error) {
        if (!(error instanceof HttpError)) throw error
      }
      return { change, fromId }
    }
  )
}

/**
 * The person held Confirm under a reply's changes: the batch of them still
 * pending, in the order the table shows them. As with one change, while
 * another of their turns runs it is refused with 409 and nothing runs; the
 * batch is checked whole before any of it runs (`runChanges`), so a change
 * not theirs, or no longer pending, refuses it all. Each then runs once, one
 * failing leaving the rest to run, and one message of the person's stores a
 * confirmation note for each, so Tess is told them together and reports
 * once. Her report failing, or being stopped, undoes none of them. It
 * tells `preparing` once the turn is claimed, before the batch is checked,
 * so a stream is open while the changes run, and a refusal of the batch is
 * then its `error` event. Answers the changes as they ended, and the id the
 * report's messages start from.
 */
export async function confirmAllTurn(
  deps: TessDeps,
  user: TessUser,
  changeIds: readonly string[],
  onEvent?: TurnEvents,
  clientId?: string
): Promise<{ changes: TessChange[]; fromId: number }> {
  return await withTurn(
    deps.db,
    user.userId,
    clientId,
    async (signal, startedAt, owner) => {
      const chat = chatAppOf(user, owner, signal, onEvent)
      // Up to `MAX_BATCH` requests run before the note is stored: the stream
      // opens first, so its keep-alive covers them.
      await onEvent?.({ type: 'preparing' })
      const ran = await runChanges(
        { ...deps, chat },
        user.userId,
        user.credentials,
        changeIds
      )
      const changes = ran.map(({ change }) => change)
      const [fromId] = await appendMessages(deps.db, user.userId, [
        {
          role: 'user',
          content: ran.map(({ change, note }) => ({
            type: 'confirmation' as const,
            changeId: change.id,
            text: note
          }))
        }
      ])
      try {
        await onEvent?.({ type: 'stored', fromId, changes })
        await respond(
          deps,
          user,
          await systemFor(deps, user),
          { signal, startedAt, chat, confirms: true },
          onEvent
        )
      } catch (error) {
        if (!(error instanceof HttpError)) throw error
      }
      return { changes, fromId }
    }
  )
}

async function systemFor(
  deps: TessDeps,
  user: TessUser
): Promise<SystemBlock[]> {
  return systemBlocks({
    user: await userContext(deps.db, user.userId, user.isAdmin),
    source: openSourceIndex(deps.sourceIndex ?? sourceIndexPath())
  })
}

/**
 * The request for the stored conversation, with `extra` as a last message,
 * or with `alone`, for that message and nothing before it. The conversation
 * is cached up to its last block, since every tool round and the next turn
 * send it again. `whole` has, by message, what the turn running holds of its
 * own messages that was not stored.
 */
async function buildRequest(
  deps: TessDeps,
  userId: string,
  system: SystemBlock[],
  extra?: StoredBlock[],
  alone = false,
  whole?: ReadonlyMap<number, StoredBlock[]>
): Promise<MessagesRequest> {
  const conversation = alone
    ? { summary: null, messages: [] }
    : await loadConversation(deps.db, userId)
  const known = conversation.messages.map(message => ({
    role: message.role,
    content: whole?.get(message.id) ?? message.content
  }))
  const messages = await withoutPrivateDates(
    deps.db,
    userId,
    extra == null
      ? known
      : [...known, { role: 'user' as const, content: extra }]
  )
  const summary = conversation.summary
  const resume =
    summary == null ? '' : await pendingRegistrationPages(deps.db, userId)
  return {
    system,
    messages: requestMessages(
      resume === '' ? summary : summary + '\n' + resume,
      messages,
      await attachmentsById(deps.db, userId, attachmentIdsOf(messages))
    ),
    tools: TOOLS,
    cacheMessages: true
  }
}

/**
 * Before a message is stored. The pictures the request will carry are kept
 * to what one message may hold, older ones giving way to their
 * descriptions, so its bytes stay under the provider's limit. Then one with
 * attachments is measured with
 * `count_tokens`; one without is taken at the size the last request and its
 * answer had, with the message's own at its most, and measured when that
 * exceeds the threshold. Above that the conversation is compacted
 * first, down to nothing but the message when it must be; still too large
 * with the message, it is refused. Compaction cannot make the message
 * itself smaller, so it is measured alone first: one that would not fit
 * beside the summary compaction leaves, an answer long at most, is refused
 * at once, and the conversation is left as it was. `onEvent` is told
 * `preparing`, once, before pictures are described or the conversation
 * compacted.
 */
async function guard(
  deps: TessDeps,
  userId: string,
  system: SystemBlock[],
  content: StoredBlock[],
  onEvent?: TurnEvents
): Promise<void> {
  const { compactAbove, inputCeiling } = contextLimits(
    deps.settings.contextTokens
  )
  let told = false
  const preparing = async (): Promise<void> => {
    if (told) return
    told = true
    await onEvent?.({ type: 'preparing' })
  }
  await fitPictures(deps, userId, content, preparing)
  const measure = async (): Promise<number> =>
    await countTokens(
      deps.settings,
      await buildRequest(deps, userId, system, content),
      { fetch: deps.fetch }
    )
  const ids = attachmentIdsOf([{ content }])
  let tokens =
    ids.length > 0
      ? await measure()
      : (await contextTokensOf(deps.db, userId)) +
        estimateTokens(JSON.stringify(content))
  if (ids.length === 0 && tokens > compactAbove) tokens = await measure()
  const refused = (): HttpError =>
    tooLarge(
      ids.length > 0
        ? 'That attachment is too large for the conversation'
        : 'The conversation is too long to go on'
    )
  if (tokens > compactAbove) {
    const alone = await countTokens(
      deps.settings,
      await buildRequest(deps, userId, system, content, true),
      { fetch: deps.fetch }
    )
    if (alone + (tokens > alone ? MAX_TOKENS : 0) > inputCeiling)
      throw refused()
    await preparing()
    tokens = await compact(deps, userId, measure, { keepNone: true })
  }
  if (tokens <= inputCeiling) return
  throw refused()
}

/**
 * Tess answers the stored conversation: call, run the tools asked for, call
 * again, until she answers in text. After MAX_TOOL_ROUNDS tool batches, the
 * next call permits no tools and asks for her final answer. Any tool calls
 * returned despite that choice receive an error. A call the provider refuses
 * for its length is sent again after the conversation is compacted, and once
 * more with only this turn kept; one it refuses for its bytes, once, after
 * its attachments are described. The size of the last request and its answer
 * is saved; above the threshold the conversation is compacted; a compaction
 * that fails then leaves the answer as it is, to be tried again before the
 * next message. When she fails after storing a round, the size it had is
 * saved, so the next message is measured against it. Each call is streamed,
 * and what it tells goes to `onEvent` with each step.
 *
 * The person can stop her (`signal`): a call out is given up at once, and
 * the signal is looked at before each call and after each tool. A tool
 * running finishes, and is stored with its result; the calls of its round
 * not yet run are answered as not run. What she was saying when stopped is
 * dropped, and a reply that is only the mark of a stop takes its place, so
 * the turn ends as one that answered, and is never taken back.
 *
 * A code or a key she proposes a change with, refused or not, is in the
 * requests of this turn alone: what is stored of it has it hidden
 * (`secrets.ts`). So is whatever may quote a chat she read (`chatTools.ts`).
 */
async function respond(
  deps: TessDeps,
  user: TessUser,
  system: SystemBlock[],
  { signal, startedAt, chat, confirms }: Claim,
  onEvent?: TurnEvents
): Promise<void> {
  const { db, settings } = deps
  const { compactAbove } = contextLimits(settings.contextTokens)
  const { userId } = user
  const relay = relayOf(onEvent)
  const step = async (
    call: ToolUseBlock,
    status: 'running' | 'done' | 'failed'
  ): Promise<void> => {
    const conversationId = chatRead(call)
    await onEvent?.({
      type: 'step',
      id: call.id,
      label: stepLabel(call),
      status,
      ...(conversationId == null ? {} : { conversationId })
    })
  }
  // The turn's own messages whole, by id, where less of them was stored.
  const whole = new Map<number, StoredBlock[]>()
  const build = async (): Promise<MessagesRequest> =>
    await buildRequest(deps, userId, system, undefined, false, whole)
  const measure = async (): Promise<number> =>
    await countTokens(settings, await build(), { fetch: deps.fetch })
  let request = await build()
  // What the stored conversation comes to, once a round of it is stored.
  let known = 0
  let compacted = false
  const stopIfAsked = (): void => {
    if (signal.aborted) throw new TessStopped()
  }
  const once = async (
    toolChoice?: MessagesRequest['toolChoice']
  ): Promise<MessagesResponse> => {
    stopIfAsked()
    return await callModel(
      deps,
      userId,
      { ...request, toolChoice },
      relay(),
      signal
    )
  }
  const call = async (
    toolChoice?: MessagesRequest['toolChoice']
  ): Promise<MessagesResponse> => {
    try {
      return await once(toolChoice)
    } catch (error) {
      if (compacted || !(isTooLong(error) || isTooLarge(error))) throw error
      compacted = true
      if (isTooLong(error)) {
        known = await compact(deps, userId, measure)
        request = await build()
        try {
          return await once(toolChoice)
        } catch (still) {
          // The model's window is smaller than the context size set, which
          // compaction measures by: everything before this turn goes too.
          if (!isTooLong(still) || !(await summarizeBefore(deps, userId, 1)))
            throw still
          known = await measure()
        }
      } else await describeAttachments(deps, userId)
      request = await build()
      return await once(toolChoice)
    }
  }
  let last: MessagesResponse
  // The changes the turn has proposed, which one hold confirms together.
  const proposals = { count: 0 }
  const secrets = new Secrets()
  const read = new ChatRead()
  const source = openSourceIndex(deps.sourceIndex ?? sourceIndexPath())
  // However the turn ends: a change that was refused stored nothing, so it
  // hid nothing. Until then she may try again with what the person gave.
  // Failing, it changes nothing of how the turn ended.
  const hideGiven = async (): Promise<void> => {
    if (secrets.empty) return
    await whileLive(db, userId, async trx => {
      await secrets.hideStored(trx, userId)
    }).catch((error: unknown) => {
      // By its name alone: a database's words may quote what it was sent.
      console.error(
        `Tess could not hide what a turn was given: ${error instanceof Error ? error.name : 'unknown'}`
      )
    })
  }
  try {
    for (let round = 1; ; round += 1) {
      const response = await call(round > MAX_TOOL_ROUNDS ? 'none' : undefined)
      last = response
      const calls = response.content.filter(
        (block): block is ToolUseBlock => block.type === 'tool_use'
      )
      // Of every call, run or not, since every call is stored.
      secrets.add(calls.flatMap(secretsGiven))
      if (response.stopReason !== 'tool_use' || calls.length === 0) {
        await storeAnswer(deps, userId, response, secrets, read)
        break
      }
      if (round > MAX_TOOL_ROUNDS) {
        // Defend against a provider returning tool calls despite toolChoice:none.
        const results: ToolResultBlock[] = calls.map(call => ({
          type: 'tool_result',
          tool_use_id: call.id,
          content: TOOL_LIMIT,
          is_error: true
        }))
        for (const call of calls) await step(call, 'failed')
        await appendMessages(db, userId, [
          {
            role: 'assistant',
            content: storedContent(response.content, secrets, read.used)
          },
          {
            role: 'user',
            content: results.map((result, at) =>
              storedResult(calls[at], result, { quotes: read.used })
            )
          }
        ])
        known = sizeAfter(response, results)
        request = withExchange(request, response.content, results)
        const closing = await call('none')
        last = closing
        await storeAnswer(deps, userId, closing, secrets, read)
        break
      }
      const context = {
        db,
        userId,
        credentials: user.credentials,
        origin: deps.origin(),
        now: deps.now?.() ?? new Date(),
        proposals,
        startedAt,
        source,
        chat,
        read
      }
      // Written once a chat had been read, so it may quote one.
      const quotes = read.used
      const outcomes: Array<ToolOutcome & { quotes: boolean }> = []
      for (const call of calls) {
        if (signal.aborted) {
          // Every call is answered, so the stored round stays one the model
          // accepts.
          outcomes.push({
            quotes: read.used,
            result: {
              type: 'tool_result',
              tool_use_id: call.id,
              content: STOPPED_BEFORE_RUN,
              is_error: true
            }
          })
          await step(call, 'failed')
          continue
        }
        await step(call, 'running')
        const before = read.used
        const outcome = await runTool(context, call)
        outcomes.push({ ...outcome, quotes: before })
        await step(call, outcome.result.is_error === true ? 'failed' : 'done')
      }
      const results = await fitted(
        deps,
        request,
        response,
        outcomes.map(outcome => outcome.result)
      )
      // A result too large to keep failed after all.
      for (const [at, result] of results.entries()) {
        if (result.content === TOO_LARGE_NOW) await step(calls[at], 'failed')
      }
      const changes: StoredBlock[] = outcomes.flatMap(outcome =>
        outcome.changeId == null
          ? []
          : [{ type: 'change' as const, id: outcome.changeId }]
      )
      // After the last tool round she is told why the next call has no tools.
      // It is stored as a mark, so a summary never credits it to the person.
      const closing = round === MAX_TOOL_ROUNDS
      const limit = closing ? [{ type: 'tool_limit' as const }] : []
      const [askedId, answeredId] = await appendMessages(db, userId, [
        {
          role: 'assistant',
          content: [
            ...storedContent(response.content, secrets, quotes),
            ...changes
          ]
        },
        {
          role: 'user',
          content: [
            ...secrets.hideBlocks(
              results.map((result, at) =>
                storedResult(calls[at], result, outcomes[at])
              )
            ),
            ...limit
          ]
        }
      ])
      if (read.used) {
        whole.set(askedId, secrets.hideBlocks(response.content))
        whole.set(answeredId, [...secrets.hideBlocks(results), ...limit])
      }
      known = sizeAfter(response, results)
      request = withExchange(
        request,
        response.content,
        closing
          ? [...results, { type: 'text', text: TOOL_LIMIT_NOTICE }]
          : results
      )
    }
  } catch (error) {
    // A message no round of which was stored is handed back as it was, its
    // files too.
    if (error instanceof TessStopped || known > 0 || confirms === true)
      await hideGiven()
    // Still too long once compacted: the next message compacts again first.
    const size = isTooLong(error) ? Math.max(known, compactAbove + 1) : known
    if (size > 0) await saveContextTokens(db, userId, size)
    if (!(error instanceof TessStopped)) throw error
    await appendMessages(db, userId, [
      { role: 'assistant', content: [{ type: 'stopped' }] }
    ])
    return
  }
  // The next turn is sent what was stored, and no more.
  whole.clear()
  await hideGiven()
  const tokens = inputOf(last) + last.usage.outputTokens
  await saveContextTokens(db, userId, tokens)
  if (tokens <= compactAbove) return
  try {
    await compact(deps, userId, measure)
  } catch (error) {
    // The answer is stored, and the saved size has the next message
    // compact first.
    if (!(error instanceof HttpError)) throw error
  }
}

/**
 * A relay of each call's stream to `onEvent`, made anew for each call: a
 * thinking or text block after the first of its kind in the turn starts on
 * a new paragraph, as the app joins them once they are stored. A stream's
 * events are told as they come, without waiting.
 */
function relayOf(
  onEvent: TurnEvents | undefined
): () => (event: MessagesStreamEvent) => void {
  const told = { thinking: false, text: false }
  return () => {
    const block = { thinking: -1, text: -1 }
    return event => {
      if (onEvent == null) return
      let delta = event.delta
      if (block[event.type] !== event.index) {
        block[event.type] = event.index
        if (told[event.type]) delta = `\n\n${delta}`
      }
      told[event.type] = true
      const answered = onEvent({ type: event.type, delta })
      if (answered != null) answered.catch(() => undefined)
    }
  }
}

/**
 * Stores a final answer. A tool call in an answer that did not stop for
 * tools (one cut off by the token limit) is left out, since nothing answers
 * it; an answer with nothing left is not stored.
 */
async function storeAnswer(
  deps: TessDeps,
  userId: string,
  response: MessagesResponse,
  secrets: Secrets,
  read: ChatRead
): Promise<void> {
  const content = storedContent(
    response.content.filter(
      block =>
        block.type !== 'tool_use' &&
        !(block.type === 'text' && block.text.trim() === '')
    ),
    secrets,
    read.used
  )
  if (content.length === 0) return
  await appendMessages(deps.db, userId, [{ role: 'assistant', content }])
}

/**
 * What is stored of what she wrote: its secrets hidden or, when it `quotes`,
 * nothing that may repeat a chat message.
 */
function storedContent(
  content: readonly ContentBlock[],
  secrets: Secrets,
  quotes: boolean
): StoredBlock[] {
  return quotes ? unquoted(content) : secrets.hideBlocks(content)
}

/**
 * What she wrote once she had read a chat, as it is stored: one mark in place
 * of her words, none of her thinking, which is signed and so never altered,
 * and of each tool call its ids and action alone.
 */
export function unquoted(content: readonly ContentBlock[]): StoredBlock[] {
  const spoke = content.some(
    block => block.type === 'text' && block.text.trim() !== ''
  )
  return [
    ...(spoke ? [{ type: 'notKept' as const }] : []),
    ...content.flatMap((block): StoredBlock[] =>
      block.type === 'tool_use' ? [{ ...block, input: idsOf(block.input) }] : []
    )
  ]
}

/**
 * A tool's result as it is stored. A chat's messages have a placeholder.
 * After one was read, any other result may repeat what she sent, so its
 * tool's name and HTTP status are kept, and whether it failed.
 */
export function storedResult(
  call: ToolUseBlock,
  result: ToolResultBlock,
  { stored, status, quotes }: Partial<ToolOutcome> & { quotes: boolean }
): ToolResultBlock {
  if (stored != null) return { ...result, content: stored }
  if (!quotes) return result
  return {
    ...result,
    content: status == null ? call.name : `${call.name}: HTTP ${status}`
  }
}

/**
 * The request with one more exchange: Tess's tool calls and their results.
 * A text block of nothing but white space is left out, as the stored
 * conversation leaves it out, since the Messages API refuses one.
 */
function withExchange(
  request: MessagesRequest,
  calls: ContentBlock[],
  results: Array<ToolResultBlock | TextBlock>
): MessagesRequest {
  const messages: MessageParam[] = [
    ...request.messages,
    {
      role: 'assistant',
      content: calls.filter(
        block => !(block.type === 'text' && block.text.trim() === '')
      )
    },
    { role: 'user', content: results }
  ]
  return { ...request, messages }
}

/** Everything a call read: fresh input, and what it wrote to and read from the cache. */
function inputOf(response: MessagesResponse): number {
  const { usage } = response
  return (
    usage.inputTokens +
    usage.cacheCreationInputTokens +
    usage.cacheReadInputTokens
  )
}

/** The size of the next request after a round, at most. */
function sizeAfter(
  response: MessagesResponse,
  results: ToolResultBlock[]
): number {
  return (
    inputOf(response) +
    response.usage.outputTokens +
    results.reduce((sum, result) => sum + estimateTokens(contentOf(result)), 0)
  )
}

function contentOf(result: ToolResultBlock): string {
  return typeof result.content === 'string'
    ? result.content
    : JSON.stringify(result.content)
}

/**
 * Tool results that keep the next request, `request` with this round, under
 * the ceiling: a result that would not fit at its estimate is replaced by a
 * note asking for less. Above the threshold the round is counted,
 * and the largest results give way until it fits.
 */
async function fitted(
  deps: TessDeps,
  request: MessagesRequest,
  response: MessagesResponse,
  results: ToolResultBlock[]
): Promise<ToolResultBlock[]> {
  const { compactAbove, inputCeiling } = contextLimits(
    deps.settings.contextTokens
  )
  const tooLarge = (result: ToolResultBlock): ToolResultBlock => ({
    ...result,
    content: TOO_LARGE_NOW,
    is_error: true
  })
  let room = inputCeiling - inputOf(response) - response.usage.outputTokens
  const kept = results.map(result => {
    const tokens = estimateTokens(contentOf(result))
    if (tokens <= room) {
      room -= tokens
      return result
    }
    return tooLarge(result)
  })
  if (inputCeiling - room <= compactAbove) return kept
  for (;;) {
    const tokens = await countTokens(
      deps.settings,
      withExchange(request, response.content, kept),
      { fetch: deps.fetch }
    )
    if (tokens <= inputCeiling) return kept
    let largest = -1
    kept.forEach((result, at) => {
      if (
        result.content !== TOO_LARGE_NOW &&
        (largest < 0 ||
          contentOf(result).length > contentOf(kept[largest]).length)
      )
        largest = at
    })
    if (largest < 0) return kept
    kept[largest] = tooLarge(kept[largest])
  }
}
