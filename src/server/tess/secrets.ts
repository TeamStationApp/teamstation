import { type RawBuilder, sql, type Transaction } from 'kysely'

import { TESS_HIDDEN } from '../../common/api'
import type { Database } from '../db/database'
import type { StoredBlock } from './conversation'
import type { ToolUseBlock } from './messagesApi'

/**
 * The secrets a person may give Tess for one change: a one-time code or an
 * API key of another account of theirs, the body's `code` and `apiKey`. An
 * invite's `code` is none: it is the wording of the link it hands out. The
 * change's row keeps the value until it ends, since the request needs it.
 * Every other stored copy is replaced with `[hidden]`: what the person
 * wrote, what she wrote, and what a tool answered. The turn that proposed
 * the change holds the value in memory, and the next one is sent the hidden
 * copy.
 *
 * A live stream's address carries its key, so the answer that makes one
 * loses it before anything is stored or told to the model.
 */

/** The fields of a change's body that hold a secret, but for an invite's code. */
export const SECRET_FIELDS = ['code', 'apiKey'] as const

/**
 * A value shorter than this is hidden in its own field alone: replaced
 * everywhere, `12` would take every 12 of a conversation with it.
 */
const MIN_SWEPT = 4

/** One this long is no word: it is found inside other text, too. */
const LONG = 16

/** A one-time code, once its spaces and dashes are out. */
const DIGITS = /^\d+$/

type Fields = Record<string, unknown>

function fieldsOf(body: unknown): Fields | null {
  return body != null && typeof body === 'object' && !Array.isArray(body)
    ? (body as Fields)
    : null
}

/** The body as sent. A model at times writes the JSON as text. */
export function bodyOf(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw
  try {
    const parsed = JSON.parse(raw) as unknown
    return parsed != null && typeof parsed === 'object' ? parsed : raw
  } catch {
    return raw
  }
}

/**
 * Whether a body makes an invite: it names the group the invite lets into.
 * Its `code` is the wording of the link it hands out, chosen to be told. A
 * code that proves an address comes with that address or with the request it
 * was mailed for, so a body with either is never taken for an invite.
 */
function makesInvite(fields: Fields): boolean {
  return (
    typeof fields.scopeType === 'string' &&
    typeof fields.scopeId === 'string' &&
    fields.email == null &&
    fields.requestId == null
  )
}

/** The secret fields a body fills in. */
function filled(body: unknown): string[] {
  const fields = fieldsOf(body)
  return fields == null
    ? []
    : SECRET_FIELDS.filter(
        field =>
          fields[field] != null && !(field === 'code' && makesInvite(fields))
      )
}

/** Whether a body holds a secret, whatever its value. */
export function holdsSecret(body: unknown): boolean {
  return filled(body).length > 0
}

/** The secrets a body holds, as text. */
export function secretsOf(body: unknown): string[] {
  const fields = fieldsOf(body)
  return filled(body).flatMap(field => {
    const value = fields?.[field]
    const text =
      typeof value === 'string' || typeof value === 'number'
        ? String(value).trim()
        : ''
    return text === '' ? [] : [text]
  })
}

/** Where an invite is made, as a call names it. */
const INVITES = /^(\/api\/v1)?\/invites\/?$/

/**
 * The secrets a tool call holds: those of the change it proposes. A call that
 * makes an invite may leave out its group and be refused. Its `code` is still
 * the invite's wording, which is not to be hidden once the next call is right.
 */
export function secretsGiven(call: ToolUseBlock): string[] {
  if (call.name !== 'confirmChange') return []
  const input = fieldsOf(call.input)
  const body = bodyOf(input?.body)
  const fields = fieldsOf(body)
  return typeof input?.path === 'string' &&
    INVITES.test(input.path) &&
    fields?.email == null &&
    fields?.requestId == null
    ? secretsOf({ apiKey: fields?.apiKey })
    : secretsOf(body)
}

/** A copy of a body with its secrets hidden; the body itself when it has none. */
export function hideFields(body: unknown): unknown {
  const secret = filled(body)
  return secret.length === 0
    ? body
    : {
        ...fieldsOf(body),
        ...Object.fromEntries(secret.map(field => [field, TESS_HIDDEN]))
      }
}

/**
 * What finds one secret in text. A code of digits is found as a whole run of
 * digits, however it was spaced, and never inside a longer number; another
 * code as a whole word; and a key, which is long and random, wherever it is.
 */
function patternOf(secret: string): string | null {
  if (secret === TESS_HIDDEN) return null
  const digits = secret.replace(/[\s-]/g, '')
  if (digits.length < MIN_SWEPT) return null
  if (DIGITS.test(digits))
    return `(?<!\\d)${Array.from(digits).join('[\\s-]*')}(?!\\d)`
  const exact = secret.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return secret.length >= LONG ? exact : `(?<!\\w)${exact}(?!\\w)`
}

/**
 * Whether a file's bytes may hold a secret, for the database to pick the files
 * to read. A code of digits may be spaced there, as `patternOf` finds it: a
 * byte outside ASCII is written `\nnn` in the escaped text, and may be a part
 * of a space such as U+00A0. Any other secret is there as it is.
 */
function mayHold(secret: string): RawBuilder<boolean> {
  const digits = secret.replace(/[\s-]/g, '')
  if (!DIGITS.test(digits))
    return sql<boolean>`position(${Buffer.from(secret)}::bytea in data) > 0`
  const spaced = Array.from(digits).join('(?:[[:space:]-]|\\\\[0-7]{3})*')
  return sql<boolean>`encode(data, 'escape') ~ ${spaced}`
}

/** The secrets one turn has been given, and what hides them. */
export class Secrets {
  private readonly values = new Set<string>()
  private pattern: RegExp | null = null

  constructor(values: Iterable<string> = []) {
    this.add(values)
  }

  /** Notes more of them. */
  add(values: Iterable<string>): void {
    for (const value of values) this.values.add(value)
    const patterns = [...this.values]
      // The longest first, so one that contains another is hidden whole.
      .sort((a, b) => b.length - a.length)
      .flatMap(value => patternOf(value) ?? [])
    this.pattern =
      patterns.length === 0 ? null : new RegExp(patterns.join('|'), 'g')
  }

  /** Whether there is anything to look for. */
  get empty(): boolean {
    return this.pattern == null
  }

  /** `text` with each of them replaced. */
  hide(text: string): string {
    return this.pattern == null
      ? text
      : text.replace(this.pattern, () => TESS_HIDDEN)
  }

  /** Whether `text` holds one. */
  in(text: string): boolean {
    return this.hide(text) !== text
  }

  /** A JSON value with each of them replaced, in its keys and numbers too. */
  hideIn(value: unknown): unknown {
    if (typeof value === 'string') return this.hide(value)
    if (typeof value === 'number')
      return this.in(String(value)) ? TESS_HIDDEN : value
    if (Array.isArray(value)) return value.map(each => this.hideIn(each))
    if (value != null && typeof value === 'object')
      return Object.fromEntries(
        Object.entries(value).map(([key, each]) => [
          this.hide(key),
          this.hideIn(each)
        ])
      )
    return value
  }

  /**
   * A message's blocks as they are stored. A proposed change's own secret
   * fields are hidden whatever they hold. A thinking block that holds a
   * secret is left out whole: the provider signs it, and refuses one
   * altered. Ids stay, since blocks are paired by them.
   */
  hideBlocks(content: readonly StoredBlock[]): StoredBlock[] {
    return content.flatMap((block): StoredBlock[] => {
      if (block.type === 'tool_use')
        return [{ ...block, input: this.hideIn(hiddenInput(block)) }]
      if (this.empty) return [block]
      if (block.type === 'thinking')
        return this.in(block.thinking) ? [] : [block]
      if (block.type === 'text' || block.type === 'confirmation')
        return [{ ...block, text: this.hide(block.text) }]
      if (block.type === 'tool_result')
        return [
          {
            ...block,
            content:
              typeof block.content === 'string'
                ? this.hide(block.content)
                : block.content.map(part =>
                    part.type === 'text'
                      ? { ...part, text: this.hide(part.text) }
                      : part
                  )
          }
        ]
      if (block.type === 'moment' && block.screen != null)
        return [
          {
            ...block,
            screen: this.hideIn(block.screen) as typeof block.screen
          }
        ]
      return [block]
    })
  }

  /**
   * Replaces them in everything stored of the person's conversation: its
   * messages, the summary compaction wrote, what it holds of the text files
   * they attached, and the changes proposed in it. In the transaction that stores the change, and once
   * more as the turn ends, for one that was refused.
   */
  async hideStored(trx: Transaction<Database>, userId: string): Promise<void> {
    if (this.empty) return
    const messages = await trx
      .selectFrom('tess_messages')
      .select(['id', 'content'])
      .where('user_id', '=', userId)
      .orderBy('id')
      .execute()
    const changed = messages.flatMap(({ id, content }) => {
      const hidden = this.hideBlocks(content as StoredBlock[])
      return JSON.stringify(hidden) === JSON.stringify(content)
        ? []
        : [{ id: String(id), content: hidden }]
    })
    if (changed.length > 0)
      await sql`
        update tess_messages m set content = c.content
        from jsonb_to_recordset(${JSON.stringify(changed)}::jsonb)
          as c(id bigint, content jsonb)
        where m.id = c.id and m.user_id = ${userId}
      `.execute(trx)
    const conversation = await trx
      .selectFrom('tess_conversations')
      .select('summary')
      .where('user_id', '=', userId)
      .executeTakeFirst()
    const summary = conversation?.summary
    if (summary != null && this.in(summary))
      await trx
        .updateTable('tess_conversations')
        .set({ summary: this.hide(summary) })
        .where('user_id', '=', userId)
        .execute()
    // Only the files that hold one are read. A game's plays are not text the
    // person wrote, and a picture is not text.
    const files = await trx
      .selectFrom('tess_attachments')
      .select(['id', 'data', 'description'])
      .where('user_id', '=', userId)
      .where('plays', 'is', null)
      .where(eb =>
        eb.or([
          eb('description', 'is not', null),
          eb.and([
            eb('kind', '<>', 'image'),
            eb.or([...this.values].map(mayHold))
          ])
        ])
      )
      .execute()
    const holding = files.flatMap(({ id, data, description }) => {
      const text = data?.toString('utf8') ?? ''
      return this.in(text) || this.in(description ?? '')
        ? [
            {
              id,
              data: data == null ? null : Buffer.from(this.hide(text)),
              description: description == null ? null : this.hide(description)
            }
          ]
        : []
    })
    if (holding.length > 0)
      await sql`
        update tess_attachments a
        set data = f.data, description = f.description
        from unnest(
          ${holding.map(file => file.id)}::uuid[],
          ${holding.map(file => file.data)}::bytea[],
          ${holding.map(file => file.description)}::text[]
        ) as f(id, data, description)
        where a.id = f.id and a.user_id = ${userId}
      `.execute(trx)
    // Another change may repeat one where nothing marks it as a secret. A
    // game's plays are not read, as in a file.
    const changes = await trx
      .selectFrom('tess_changes')
      .select([
        'id',
        'status',
        'kind',
        'path',
        'summary',
        'details',
        'result',
        'clears',
        sql`case when plays is null then body end`.as('body')
      ])
      .where('user_id', '=', userId)
      .execute()
    const repeating = changes.flatMap(row => {
      const hidden = this.hideChange(row)
      return JSON.stringify(hidden) === JSON.stringify(row) ? [] : [hidden]
    })
    if (repeating.length > 0)
      await sql`
        update tess_changes t set
          status = c.status, path = c.path, summary = c.summary,
          details = c.details, result = c.result, clears = c.clears,
          body = case when t.plays is null then c.body else t.body end
        from jsonb_to_recordset(${JSON.stringify(repeating)}::jsonb) as c(
          id uuid, status text, path text, summary text, details jsonb,
          result jsonb, clears boolean, body jsonb
        )
        where t.id = c.id and t.user_id = ${userId}
      `.execute(trx)
  }

  /**
   * A change's row with each of them replaced. One that waits keeps its own
   * secret fields, which its request needs. One that waits and repeats a
   * secret anywhere else in its request expires, since it would write the
   * secret where it can be read, and `confirmChange` refuses such a request
   * once it knows the secret.
   */
  private hideChange(row: StoredChange): StoredChange {
    const told = {
      ...row,
      summary: this.hide(row.summary),
      details: this.hideIn(row.details),
      result: this.hideIn(row.result)
    }
    // A chat message that waits is the person's own words to send, and its
    // text goes as it ends.
    if (row.kind === 'chat') return told
    const path = this.hide(row.path)
    if (row.status !== 'pending')
      return { ...told, path, body: this.hideIn(row.body) }
    const rest = hideFields(row.body)
    return path === row.path &&
      JSON.stringify(this.hideIn(rest)) === JSON.stringify(rest)
      ? told
      : { ...told, path, body: null, status: 'expired', clears: false }
  }
}

/** What `hideStored` reads of a change's row. */
interface StoredChange {
  id: string
  status: string
  kind: 'api' | 'chat'
  path: string
  summary: string
  details: unknown
  result: unknown
  clears: boolean
  body: unknown
}

/**
 * A proposed change's input, its body's secret fields hidden, and what it
 * says in a chat: the change's own row holds that until it ends.
 */
function hiddenInput(call: ToolUseBlock): unknown {
  const input = fieldsOf(call.input)
  if (call.name === 'chat_change' && input != null)
    return {
      ...input,
      ...(input.text == null ? {} : { text: TESS_HIDDEN }),
      ...(input.emoji == null ? {} : { emoji: TESS_HIDDEN })
    }
  if (call.name !== 'confirmChange' || input == null) return call.input
  const body = bodyOf(input.body)
  return holdsSecret(body) ? { ...input, body: hideFields(body) } : call.input
}

/**
 * What an ended change's row keeps of its body: nothing of a whole game's
 * plays, and its secrets hidden, so what the card shows never changes. A chat
 * change keeps its action and message but not its text. One proposed after a
 * chat was read keeps nothing, and no answer either, since both may quote a
 * message. Set with `clears` false, in the update that ends the change.
 */
export const CLEARED = {
  body: sql`case
    when not clears then body
    when plays is not null or after_chat then null
    when kind = 'chat' then body - 'text'
    else body
      || case when body ->> 'code' is null then '{}'::jsonb
        else jsonb_build_object('code', ${TESS_HIDDEN}::text) end
      || case when body ->> 'apiKey' is null then '{}'::jsonb
        else jsonb_build_object('apiKey', ${TESS_HIDDEN}::text) end
  end`,
  result: sql`case when clears and after_chat then null else result end`,
  clears: false
}

/** A game's live streams, whose addresses carry their keys. */
const STREAMS = /^\/games\/[^/]+\/live-streams(\/|$)/i

/**
 * The server's answer to a change without its secrets: a stream's `url`,
 * which publishes video to whoever holds it, and anything the request sent
 * that the answer repeats. A stream's answer that is not JSON is dropped
 * whole, since its address cannot be found in it.
 */
export function safeAnswer(
  path: string,
  answer: string,
  sent: Secrets
): string {
  if (!STREAMS.test(path.split('?')[0])) return sent.hide(answer)
  try {
    return sent.hide(
      JSON.stringify(JSON.parse(answer), (key, value: unknown) =>
        key === 'url' ? undefined : value
      )
    )
  } catch {
    return ''
  }
}
