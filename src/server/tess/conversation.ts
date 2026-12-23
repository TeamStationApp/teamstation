import { type Kysely, sql } from 'kysely'

import type { TessChange, TessMessage } from '../../common/api'
import { isRecord } from '../../common/groupCreation'
import type { Database } from '../db/database'
import {
  attachmentBlock,
  type AttachmentContent,
  type AttachmentInfo,
  PLAYS_HEAD_BYTES,
  undescribedNote
} from './attachments'
import {
  administeredLeagues,
  leaguesOf,
  type RegistrationPlace
} from './changes'
import { chatRead } from './chatTools'
import { apiPathOf } from './denyList'
import { holdLiveUser, whileLive } from './liveUser'
import {
  type ContentBlock,
  createMessage,
  type MessageParam,
  type MessagesRequest,
  type MessagesResponse,
  type MessagesStreamEvent,
  streamMessage,
  type TessSettings,
  TessStopped,
  type TextBlock,
  type ThinkingBlock,
  type ToolUseBlock
} from './messagesApi'
import { linkPlayers, type PlayerNames, playerNamesOf } from './playerLinks'
import { type Moment, momentText } from './prompt'
import { stepLabel } from './stepLabels'
import { recordUsage } from './usage'

/**
 * One person's conversation with Tess as it is stored, and what it becomes:
 * the Messages API request it is sent as, and the messages the app shows.
 *
 * Messages are stored as Anthropic content blocks, as sent and received,
 * with seven blocks of Tess's own that never reach the model as they are:
 * an attachment by id, expanded to its content when a request is built; a
 * change Tess proposed, by id, on the assistant message that proposed it,
 * which the app draws as a row of a table and the model never sees; the
 * note a confirmed change leaves (one block per change, a batch's together
 * in one message), sent as text and not shown; the moment a message of the
 * person's was sent, with the page beside the chat, sent as text at its end
 * and not shown; the mark of a reply the person
 * stopped, the whole of the message Tess stores in its place, sent as a
 * note (`STOPPED_NOTE`) and shown as "Stopped"; the mark that takes the place
 * of what she wrote once she had read a chat (`NotKeptMark`); and the mark of
 * her tool limit. Stored with the message, the
 * moment reads the same in every later request, so the conversation stays
 * cached.
 */

export interface AttachmentRef {
  type: 'attachment'
  id: string
}
export interface ChangeRef {
  type: 'change'
  id: string
}
export interface ConfirmationNote {
  type: 'confirmation'
  changeId: string
  text: string
}
export interface MomentNote extends Moment {
  type: 'moment'
  /** The id the app sent the message with, which the model never sees. */
  clientId?: string
}
/** Tess's reply, stopped by the person before she finished it. */
export interface StoppedMark {
  type: 'stopped'
}
/**
 * What Tess wrote after she had read a chat, which may quote a message: this
 * is stored in its place. The model reads it as `NOT_KEPT_NOTE`, and the app
 * shows a note of its own.
 */
export interface NotKeptMark {
  type: 'notKept'
}
/**
 * Stored with the last tool round's results: Tess was told her next reply
 * could not use tools. The model reads it as `TOOL_LIMIT_NOTICE`; a summary
 * records it as a note, never as something the person said.
 */
export interface ToolLimitMark {
  type: 'tool_limit'
}
export type StoredBlock =
  | ContentBlock
  | AttachmentRef
  | ChangeRef
  | ConfirmationNote
  | MomentNote
  | StoppedMark
  | NotKeptMark
  | ToolLimitMark

export const TOOL_LIMIT_NOTICE =
  'Tool limit reached: the next reply cannot use tools. Answer now from what you have found, and say what you could not check.'

/**
 * What a stopped reply says to the model. The person often stops her to add
 * to what they asked, so she is told to take the two together.
 */
export const STOPPED_NOTE =
  '(Stopped by the person before finishing. If their next message adds to the one before, answer both together.)'

/** What a reply that was not kept says to the model. */
export const NOT_KEPT_NOTE =
  '(What you wrote here used chat messages and was not kept. Read the chat again if you need it.)'

export interface StoredMessage {
  id: number
  role: 'user' | 'assistant'
  content: StoredBlock[]
  createdAt: Date
}

export interface Conversation {
  summary: string | null
  contextTokens: number
  messages: StoredMessage[]
}

/** What every call to the model needs, besides the request. */
export interface ModelDeps {
  db: Kysely<Database>
  settings: TessSettings
  /** The Messages API's `fetch`, replaced in tests. */
  fetch?: typeof fetch
  now?: () => Date
}

/**
 * One Messages call for one person, its tokens added to their week. Every
 * call goes through here: the conversation's, streamed to `onStream`, and
 * compaction's summaries and attachment descriptions, which are not. A call
 * the person stops (`signal`) is paid for as far as it went: what it had
 * used is added to the week before `TessStopped` goes on.
 */
export async function callModel(
  deps: ModelDeps,
  userId: string,
  request: MessagesRequest,
  onStream?: (event: MessagesStreamEvent) => void,
  signal?: AbortSignal
): Promise<MessagesResponse> {
  const options = { fetch: deps.fetch, actor: userId, signal }
  const now = (): Date => deps.now?.() ?? new Date()
  let response: MessagesResponse
  try {
    response =
      onStream == null
        ? await createMessage(deps.settings, request, options)
        : await streamMessage(deps.settings, request, onStream, options)
  } catch (error) {
    if (error instanceof TessStopped)
      await recordUsage(deps.db, userId, error.usage, now())
    throw error
  }
  await recordUsage(deps.db, userId, response.usage, now())
  return response
}

/** The person's conversation, oldest message first, or an empty one. */
export async function loadConversation(
  db: Kysely<Database>,
  userId: string,
  fromId = 0
): Promise<Conversation> {
  const head = await db
    .selectFrom('tess_conversations')
    .select(['summary', 'context_tokens'])
    .where('user_id', '=', userId)
    .executeTakeFirst()
  const rows = await db
    .selectFrom('tess_messages')
    .select(['id', 'role', 'content', 'created_at'])
    .where('user_id', '=', userId)
    .where('id', '>=', fromId)
    .orderBy('id')
    .execute()
  return {
    summary: head?.summary ?? null,
    contextTokens: head?.context_tokens ?? 0,
    messages: rows.map(row => ({
      id: Number(row.id),
      role: row.role,
      content: row.content as StoredBlock[],
      createdAt: row.created_at
    }))
  }
}

/**
 * The names the person's conversation's API answers carry
 * (`playerNamesOf`), read from the messages that hold tool results alone.
 */
export async function storedPlayerNames(
  db: Kysely<Database>,
  userId: string
): Promise<PlayerNames> {
  const rows = await db
    .selectFrom('tess_messages')
    .select('content')
    .where('user_id', '=', userId)
    .where(sql<boolean>`content @> '[{"type":"tool_result"}]'::jsonb`)
    .orderBy('id')
    .execute()
  return playerNamesOf(
    rows.map(row => ({ content: row.content as StoredBlock[] }))
  )
}

/**
 * Adds messages to the end of the conversation in one transaction, so a
 * tool call is never stored without its result. Answers their ids. Once the
 * person's account is deleted nothing is added: 410.
 */
export async function appendMessages(
  db: Kysely<Database>,
  userId: string,
  messages: ReadonlyArray<{
    role: 'user' | 'assistant'
    content: StoredBlock[]
  }>
): Promise<number[]> {
  return await db.transaction().execute(async trx => {
    await holdLiveUser(trx, userId)
    await trx
      .insertInto('tess_conversations')
      .values({ user_id: userId })
      .onConflict(conflict =>
        conflict.column('user_id').doUpdateSet({ updated_at: new Date() })
      )
      .execute()
    const ids: number[] = []
    for (const message of messages) {
      const row = await trx
        .insertInto('tess_messages')
        .values({
          user_id: userId,
          role: message.role,
          content: JSON.stringify(message.content)
        })
        .returning('id')
        .executeTakeFirstOrThrow()
      ids.push(Number(row.id))
    }
    return ids
  })
}

/** The size of the conversation's last request, in tokens. */
export async function contextTokensOf(
  db: Kysely<Database>,
  userId: string
): Promise<number> {
  const head = await db
    .selectFrom('tess_conversations')
    .select('context_tokens')
    .where('user_id', '=', userId)
    .executeTakeFirst()
  return head?.context_tokens ?? 0
}

/**
 * Saves the size of the conversation's last request, in tokens; once the
 * person's account is deleted, 410.
 */
export async function saveContextTokens(
  db: Kysely<Database>,
  userId: string,
  tokens: number
): Promise<void> {
  const value = Math.max(0, Math.min(2147483647, Math.round(tokens)))
  await whileLive(db, userId, async trx => {
    await trx
      .insertInto('tess_conversations')
      .values({ user_id: userId, context_tokens: value })
      .onConflict(conflict =>
        conflict
          .column('user_id')
          .doUpdateSet({ context_tokens: value, updated_at: new Date() })
      )
      .execute()
  })
}

/**
 * Whether a message starts a turn: one from the person (or the note of a
 * change they confirmed), never a tool's result. Compaction cuts only here,
 * so no tool call is parted from its result.
 */
export function isTurnStart(message: {
  role: string
  content: StoredBlock[]
}): boolean {
  return (
    message.role === 'user' &&
    !message.content.some(block => block.type === 'tool_result')
  )
}

/** The attachment ids a set of messages names. */
export function attachmentIdsOf(
  messages: ReadonlyArray<{ content: StoredBlock[] }>
): string[] {
  return [
    ...new Set(
      messages.flatMap(message =>
        message.content.flatMap(block =>
          block.type === 'attachment' ? [block.id] : []
        )
      )
    )
  ]
}

/** Of a plays file, only the head the model is sent; of any other, all. */
const contentBytes = sql<Buffer | null>`case
  when plays is null then data
  else substring(data from 1 for ${sql.lit(PLAYS_HEAD_BYTES)})
end`

/**
 * The person's attachments with these ids, by id, with the bytes a request
 * to the model sends. A plays file's stay in the database past its head, so
 * a request does not grow with it.
 */
export async function attachmentsById(
  db: Kysely<Database>,
  userId: string,
  ids: readonly string[]
): Promise<Map<string, AttachmentContent>> {
  if (ids.length === 0) return new Map()
  const rows = await db
    .selectFrom('tess_attachments')
    .select([
      'id',
      'name',
      'media_type',
      'kind',
      'description',
      'plays',
      'registration_next_offset',
      'registration_read_at',
      contentBytes.as('data'),
      sql<number | null>`octet_length(data)`.as('bytes')
    ])
    .where('user_id', '=', userId)
    .where('id', 'in', [...ids])
    .execute()
  return new Map(rows.map(row => [row.id, row]))
}

/**
 * What the app shows and a summary writes of the person's attachments with
 * these ids, by id: never their bytes, which a conversation of pictures
 * would otherwise move out of the database on every read.
 */
export async function attachmentInfoById(
  db: Kysely<Database>,
  userId: string,
  ids: readonly string[]
): Promise<Map<string, AttachmentInfo>> {
  if (ids.length === 0) return new Map()
  const rows = await db
    .selectFrom('tess_attachments')
    .select([
      'id',
      'name',
      'kind',
      'description',
      'plays',
      sql<boolean>`data is null`.as('cleared'),
      sql<number | null>`octet_length(data)`.as('bytes')
    ])
    .where('user_id', '=', userId)
    .where('id', 'in', [...ids])
    .execute()
  return new Map(
    rows.map(({ cleared, ...row }) => {
      const undescribed = cleared && row.description === undescribedNote(row)
      return [
        row.id,
        { ...row, described: cleared && !undescribed, undescribed }
      ]
    })
  )
}

/** What a hidden private registration date reads as. */
export const HIDDEN_BIRTH_DATE = 'hidden'

/** A `birthDate` member of JSON text, its value whole or cut off at the end. */
const DATE_MEMBER = /("birthDate"\s*:\s*)(?:"(?:[^"\\]|\\.)*(?:"|$)|null)/g

/**
 * The league, or the season of one, whose registration a stored tool call
 * read or wrote, if any.
 */
function placeOfCall(block: ToolUseBlock): RegistrationPlace | undefined {
  const input = block.input
  if (!isRecord(input)) return
  if (block.name === 'preview_assessment_enrollment')
    return typeof input.leagueId === 'string'
      ? { leagueId: input.leagueId }
      : undefined
  if (
    (block.name !== 'api_get' && block.name !== 'confirmChange') ||
    typeof input.path !== 'string'
  )
    return
  const checked = apiPathOf(input.path)
  if (typeof checked === 'string') return
  const league = /^\/leagues\/([^/]+)(?:\/|$)/i.exec(checked.path)
  const season = /^\/seasons\/([^/]+)\/players(?:\/|$)/i.exec(checked.path)
  try {
    if (league != null) return { leagueId: decodeURIComponent(league[1]) }
    if (season != null) return { seasonId: decodeURIComponent(season[1]) }
  } catch {
    return undefined
  }
}

function hiddenDates(value: unknown): unknown {
  // A model at times writes a change's JSON body as text.
  if (typeof value === 'string') return hiddenDateText(value)
  if (Array.isArray(value)) return value.map(hiddenDates)
  if (!isRecord(value)) return value
  return Object.fromEntries(
    Object.entries(value).map(([key, member]) => [
      key,
      key === 'birthDate' ? HIDDEN_BIRTH_DATE : hiddenDates(member)
    ])
  )
}

function hiddenDateText(text: string): string {
  return text.replace(DATE_MEMBER, `$1"${HIDDEN_BIRTH_DATE}"`)
}

/**
 * The messages with the private registration dates their tool calls and
 * results carry hidden (`HIDDEN_BIRTH_DATE`) for every league the person no
 * longer administers, as a change's card hides them: a registration read,
 * an enrollment preview or a proposed registration stored while they did
 * must not reach the model, or a summary, once a direct read is refused.
 * Each block keeps its place and its ids, so every tool call keeps its
 * result. The seasons' leagues are read once (`leaguesOf`), and access once
 * for all the leagues (`administeredLeagues`), and neither when no stored
 * call carries a date. A season deleted since hides its dates. What Tess
 * herself wrote of a date in her own text stays as she wrote it.
 */
export async function withoutPrivateDates<M extends { content: StoredBlock[] }>(
  db: Kysely<Database>,
  userId: string,
  messages: readonly M[]
): Promise<M[]> {
  const calls = new Map<string, RegistrationPlace>()
  const dated = new Set<string>()
  for (const message of messages)
    for (const block of message.content) {
      if (block.type === 'tool_use') {
        const place = placeOfCall(block)
        if (place !== undefined) calls.set(block.id, place)
      }
      if (
        (block.type === 'tool_use' || block.type === 'tool_result') &&
        JSON.stringify(block).includes('birthDate')
      )
        dated.add(block.type === 'tool_use' ? block.id : block.tool_use_id)
    }
  const places = [...dated].flatMap(id => calls.get(id) ?? [])
  if (places.length === 0) return [...messages]
  const leagueOf = await leaguesOf(db, places)
  const allowed = await administeredLeagues(
    db,
    userId,
    new Set(places.flatMap(place => leagueOf(place) ?? []))
  )
  const hidden = (id: string): boolean => {
    const place = calls.get(id)
    if (place === undefined || !dated.has(id)) return false
    const league = leagueOf(place)
    return league === undefined || !allowed.has(league)
  }
  return messages.map(message =>
    message.content.some(
      block =>
        (block.type === 'tool_use' && hidden(block.id)) ||
        (block.type === 'tool_result' && hidden(block.tool_use_id))
    )
      ? {
          ...message,
          content: message.content.map((block): StoredBlock => {
            if (block.type === 'tool_use' && hidden(block.id))
              return { ...block, input: hiddenDates(block.input) }
            if (block.type !== 'tool_result' || !hidden(block.tool_use_id))
              return block
            return {
              ...block,
              content:
                typeof block.content === 'string'
                  ? hiddenDateText(block.content)
                  : block.content.map(part =>
                      part.type === 'text'
                        ? { ...part, text: hiddenDateText(part.text) }
                        : part
                    )
            }
          })
        }
      : message
  )
}

/**
 * The conversation as the Messages API takes it: the summary of what
 * compaction removed as a first exchange, then every message with its
 * attachments expanded, Tess's change ids dropped, empty blocks left out, and
 * messages of the same role in a row joined into one.
 */
export function requestMessages(
  summary: string | null,
  messages: ReadonlyArray<{
    role: 'user' | 'assistant'
    content: StoredBlock[]
  }>,
  attachments: ReadonlyMap<string, AttachmentContent>
): MessageParam[] {
  const out: MessageParam[] = []
  const push = (role: 'user' | 'assistant', content: ContentBlock[]): void => {
    if (content.length === 0) return
    // The first message is the person's: anything of Tess's before it has
    // lost what it answered.
    if (out.length === 0 && role === 'assistant') return
    const last = out[out.length - 1]
    if (last?.role === role) (last.content as ContentBlock[]).push(...content)
    else out.push({ role, content: [...content] })
  }
  if (summary != null && summary !== '') {
    push('user', [
      {
        type: 'text',
        text: `A summary of our conversation before the messages that follow:\n${summary}`
      }
    ])
    push('assistant', [
      { type: 'text', text: 'Thank you. I will keep that in mind.' }
    ])
  }
  for (const message of messages)
    push(
      message.role,
      message.content.flatMap((block): ContentBlock[] => {
        if (block.type === 'change') return []
        if (block.type === 'confirmation')
          return [{ type: 'text', text: block.text }]
        if (block.type === 'moment')
          return [{ type: 'text', text: momentText(block) }]
        if (block.type === 'stopped')
          return [{ type: 'text', text: STOPPED_NOTE }]
        if (block.type === 'notKept')
          return [{ type: 'text', text: NOT_KEPT_NOTE }]
        if (block.type === 'tool_limit')
          return [{ type: 'text', text: TOOL_LIMIT_NOTICE }]
        if (block.type === 'attachment') {
          const row = attachments.get(block.id)
          return [
            row == null
              ? { type: 'text', text: 'An attachment that was removed.' }
              : attachmentBlock(row, true)
          ]
        }
        if (block.type === 'text' && block.text.trim() === '') return []
        return [block]
      })
    )
  return out
}

/**
 * The conversation as the app shows it. The person's messages show their
 * text and attachments. Tess's messages of one turn, which her tool calls
 * split, show as one reply: the text of each, then each change she
 * proposed (which the app shows as a row of one table per turn), with the summaries of her thinking (`thinking`) and the
 * steps she took (`steps`: each tool call, labelled, and whether it
 * worked). Tool results and confirmation notes are not shown. A reply the
 * person stopped says so (`stopped`), after whatever of it was stored
 * before the stop; one whose later words were not kept, because she had read
 * a chat, says that (`notKept`); any other reply with neither text nor a
 * change is left out.
 *
 * Every player her text names is a link to their profile (`linkPlayers`),
 * by the names the API answered her with in `names`, by default those in
 * `messages`.
 */
export function viewMessages(
  messages: readonly StoredMessage[],
  attachments: ReadonlyMap<string, AttachmentInfo>,
  changes: ReadonlyMap<string, TessChange>,
  names: PlayerNames = playerNamesOf(messages)
): TessMessage[] {
  const out: TessMessage[] = []
  // Whether each tool call's result was an error, by call.
  const failed = new Map<string, boolean>()
  for (const message of messages)
    for (const block of message.content)
      if (block.type === 'tool_result')
        failed.set(block.tool_use_id, block.is_error === true)
  let reply: TessMessage | undefined
  const close = (): void => {
    if (
      reply != null &&
      (reply.text !== '' ||
        reply.changes.length > 0 ||
        reply.stopped === true ||
        reply.notKept === true)
    )
      out.push(reply)
    reply = undefined
  }
  for (const message of messages) {
    if (message.role === 'user') {
      if (message.content.some(block => block.type === 'tool_result')) continue
      close()
      if (message.content.some(block => block.type === 'confirmation')) continue
      const clientId = message.content.find(
        (block): block is MomentNote => block.type === 'moment'
      )?.clientId
      out.push({
        id: String(message.id),
        role: 'user',
        text: textOf(message.content),
        attachments: message.content.flatMap(block => {
          if (block.type !== 'attachment') return []
          const row = attachments.get(block.id)
          return row == null
            ? []
            : [
                {
                  id: row.id,
                  name: row.name,
                  kind: row.kind,
                  described: row.described,
                  ...(row.undescribed ? { undescribed: true } : {})
                }
              ]
        }),
        changes: [],
        createdAt: message.createdAt.toISOString(),
        ...(clientId == null ? {} : { clientId })
      })
      continue
    }
    reply ??= {
      id: String(message.id),
      role: 'assistant',
      text: '',
      attachments: [],
      changes: [],
      createdAt: message.createdAt.toISOString()
    }
    const text = linkPlayers(textOf(message.content), names)
    if (text !== '')
      reply.text = reply.text === '' ? text : `${reply.text}\n\n${text}`
    const thinking = thinkingOf(message.content)
    if (thinking !== '')
      reply.thinking =
        reply.thinking == null ? thinking : `${reply.thinking}\n\n${thinking}`
    for (const block of message.content) {
      if (block.type === 'stopped') reply.stopped = true
      if (block.type === 'notKept') reply.notKept = true
      if (block.type === 'tool_use') {
        const result = failed.get(block.id)
        const conversationId = chatRead(block)
        if (result != null)
          (reply.steps ??= []).push({
            label: stepLabel(block),
            status: result ? 'failed' : 'done',
            ...(conversationId == null ? {} : { conversationId })
          })
      }
      if (block.type !== 'change') continue
      const change = changes.get(block.id)
      if (change != null) reply.changes.push(change)
    }
  }
  close()
  return out
}

/** The summaries of a message's thinking blocks, joined. */
export function thinkingOf(content: readonly StoredBlock[]): string {
  return content
    .filter((block): block is ThinkingBlock => block.type === 'thinking')
    .map(block => block.thinking.trim())
    .filter(text => text !== '')
    .join('\n\n')
}

/** The text blocks of a message, or of a response, joined. */
export function textOf(content: readonly StoredBlock[]): string {
  return content
    .filter((block): block is TextBlock => block.type === 'text')
    .map(block => block.text.trim())
    .filter(text => text !== '')
    .join('\n\n')
}
