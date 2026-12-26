import { asObject, asOptional, asString, type Cleaner } from 'cleaners'

import {
  asTessChatAction,
  TESS_HIDDEN,
  type TessChatAction
} from '../../common/api'
import { MAX_BODY, MAX_EMOJI } from '../../common/chatContent'
import { isMessageId } from '../../common/chatCrypto/messageIds'
import {
  asTessChatList,
  asTessChatPage,
  newestThatFit,
  TESS_CHAT_LIST,
  TESS_CHAT_PAGE,
  type TessChatList,
  type TessChatPage
} from '../../common/tessChatAnswer'
import type { ProposedChange } from './changes'
import {
  askApp,
  canAsk,
  type ChatApp,
  NEEDS_APP,
  unreadReason
} from './chatAsks'
import type { ToolDefinition, ToolUseBlock } from './messagesApi'

/**
 * Tess's three tools for chat. Chat is end-to-end encrypted, so none of them
 * goes through the API: `chat_list` and `chat_read` ask the app the person
 * has open (`chatAsks.ts`), and `chat_change` proposes a change that app
 * makes once the person holds Confirm.
 *
 * What a chat says passes through the turn that read it and is not kept
 * (`ChatRead`): the stored result is a placeholder, and a change proposed
 * afterwards may not repeat a message in the words that stay with it.
 */

export const CHAT_TOOLS: ToolDefinition[] = [
  {
    name: 'chat_list',
    description: `Lists the person's chats, by the newest message: each with its id, title, kind and how many messages they have not read, never what was said. Use it to find a chat's id. Answers up to ${TESS_CHAT_LIST}; give query to find others by title.`,
    input_schema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description:
            'Only chats whose title contains this, such as a team, division or person'
        }
      }
    }
  },
  {
    name: 'chat_read',
    description: `Reads one chat, decrypted by the person's own app: up to ${TESS_CHAT_PAGE} messages, newest last, each with its id, sender, time and text, and its attachments by name. Use it when they ask what a chat says, and to find the message to edit, delete or react to. It marks nothing as read.`,
    input_schema: {
      type: 'object',
      properties: {
        conversationId: {
          type: 'string',
          description: "The chat's id, from chat_list"
        },
        before: {
          type: 'string',
          description:
            'For older messages: the id of the oldest message you have read'
        }
      },
      required: ['conversationId']
    }
  },
  {
    name: 'chat_change',
    description:
      'Proposes one change to a chat for the person to confirm: a message to send, new wording for one of their own messages, a message to delete, or a reaction. They see it whole and nothing is sent unless they hold Confirm; their app then encrypts and sends it. Never do any of this with confirmChange.',
    input_schema: {
      type: 'object',
      properties: {
        conversationId: {
          type: 'string',
          description: "The chat's id, from chat_list"
        },
        action: { type: 'string', enum: ['send', 'edit', 'delete', 'react'] },
        messageId: {
          type: 'string',
          description: 'For edit, delete and react: the message, from chat_read'
        },
        text: {
          type: 'string',
          description: `For send and edit: the whole message, up to ${MAX_BODY} characters`
        },
        emoji: { type: 'string', description: 'For react: one emoji' }
      },
      required: ['conversationId', 'action']
    }
  }
]

const NAMES = new Set(CHAT_TOOLS.map(tool => tool.name))

export function isChatTool(name: string): boolean {
  return NAMES.has(name)
}

/** A conversation's id as `makeId` makes one. */
const CONVERSATION_ID = /^cnv_[A-Za-z0-9_-]{16}$/

const asConversationId: Cleaner<string> = raw => {
  const id = asString(raw)
  if (!CONVERSATION_ID.test(id)) throw new TypeError('Expected a chat id')
  return id
}
const asMessageId: Cleaner<string> = raw => {
  if (!isMessageId(raw)) throw new TypeError('Expected a message id')
  return raw
}

const asChatList = asObject({ query: asOptional(asString) })
const asChatRead = asObject({
  conversationId: asConversationId,
  before: asOptional(asMessageId)
})
const asChatChange = asObject({
  conversationId: asConversationId,
  action: asTessChatAction,
  messageId: asOptional(asMessageId),
  text: asOptional(asString),
  emoji: asOptional(asString)
})

/** The chat a `chat_read` names, when it names one well. */
export function chatRead(call: {
  name: string
  input: unknown
}): string | undefined {
  if (call.name !== 'chat_read') return undefined
  const { conversationId } = (call.input ?? {}) as Record<string, unknown>
  return typeof conversationId === 'string' &&
    CONVERSATION_ID.test(conversationId)
    ? conversationId
    : undefined
}

/**
 * What stays of a tool call's input once a chat has been read: its ids and
 * its action, each only when it is well formed, since anything else of it may
 * quote a message.
 */
export function idsOf(input: unknown): Record<string, string> {
  const fields = (
    input != null && typeof input === 'object' ? input : {}
  ) as Record<string, unknown>
  const kept: Record<string, string> = {}
  const keep = (name: string, cleaner: Cleaner<string>): void => {
    try {
      kept[name] = cleaner(fields[name])
    } catch {
      // Not one of these, so it is left out.
    }
  }
  keep('conversationId', asConversationId)
  keep('messageId', asMessageId)
  keep('action', asTessChatAction)
  return kept
}

/** How many words in a row of a message a change may not repeat. */
export const REPEATED_WORDS = 8

const words = new Intl.Segmenter('en', { granularity: 'word' })

/** The words of a text, without its case or its punctuation. */
function wordsOf(text: string): string[] {
  const plain = text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ')
  return [...words.segment(plain)].flatMap(({ segment, isWordLike }) =>
    isWordLike === true ? [segment] : []
  )
}

/** Every run of `REPEATED_WORDS` words of a text. */
function runsOf(text: string): string[] {
  const all = wordsOf(text)
  return all
    .slice(REPEATED_WORDS - 1)
    .map((_, at) => all.slice(at, at + REPEATED_WORDS).join(' '))
}

/** The chats one turn has read, in the memory of the worker running it. */
export class ChatRead {
  private readonly runs = new Set<string>()
  private any = false

  /** Whether the turn has read a chat, whatever was in it. */
  get used(): boolean {
    return this.any
  }

  add(page: TessChatPage): void {
    this.any = true
    for (const { text, attachments } of page.messages)
      for (const part of [text, ...(attachments ?? []).map(({ name }) => name)])
        for (const run of runsOf(part)) this.runs.add(run)
  }

  /** Whether a text repeats eight words in a row of a message it read. */
  repeats(text: string): boolean {
    return runsOf(text).some(run => this.runs.has(run))
  }
}

export const REPEATS_MESSAGE =
  'That repeats a chat message word for word in the summary, the details or the path, which are kept. Say it in your own words there.'

/** What is stored in place of the messages a `chat_read` answered. */
export function notStored(conversationId: string): string {
  return `(The messages of chat ${conversationId} were read and are not kept. Read it again with chat_read when you need them.)`
}

/**
 * What a chat tool did: a text for the model, `failed` when it is an error;
 * `stored`, what is kept in its place; or a change to propose.
 */
export type ChatToolRun =
  { text: string; failed?: true; stored?: string } | { change: ProposedChange }

export interface ChatToolContext {
  db: Parameters<typeof askApp>[0]
  userId: string
  /** The app streaming the turn, when it can do chat. */
  chat?: ChatApp
  read: ChatRead
}

const SUMMARIES: Readonly<Record<TessChatAction, string>> = {
  send: 'Send a chat message',
  edit: 'Edit a chat message',
  delete: 'Delete a chat message',
  react: 'React to a chat message'
}

const fail = (text: string): ChatToolRun => ({ text, failed: true })

/** Runs one of the three. Never throws for what the app answered. */
export async function runChatTool(
  context: ChatToolContext,
  call: ToolUseBlock
): Promise<ChatToolRun> {
  const { db, userId, chat, read } = context
  if (!canAsk(chat)) return fail(NEEDS_APP)
  if (call.name === 'chat_list') {
    let query: string | undefined
    try {
      query = asChatList(call.input).query?.trim()
    } catch {
      return fail('chat_list takes {query?}')
    }
    const { outcome, answer } = await askApp(db, userId, chat, {
      do: 'list',
      ...(query == null || query === '' ? {} : { query })
    })
    if (outcome !== 'done') return fail(unreadReason(outcome))
    let list: TessChatList
    try {
      list = asTessChatList(answer)
    } catch {
      return fail(unreadReason('done'))
    }
    const chats = list.chats.slice(0, TESS_CHAT_LIST)
    const total = Math.max(list.total ?? 0, list.chats.length)
    const note =
      total > chats.length
        ? `\nThese are the ${chats.length} with the newest messages of ${total}. Give query to find others by title.`
        : ''
    return { text: `${JSON.stringify(chats)}${note}` }
  }
  if (call.name === 'chat_read') {
    let input: ReturnType<typeof asChatRead>
    try {
      input = asChatRead(call.input)
    } catch {
      return fail(
        'chat_read takes {conversationId, before?}: a chat id from chat_list, and the id of a message in it'
      )
    }
    const { outcome, answer } = await askApp(db, userId, chat, {
      do: 'read',
      conversationId: input.conversationId,
      ...(input.before == null ? {} : { before: input.before })
    })
    if (outcome !== 'done') return fail(unreadReason(outcome))
    let page: TessChatPage
    try {
      page = asTessChatPage(answer)
    } catch {
      return fail(unreadReason('done'))
    }
    const messages = newestThatFit(page.messages)
    const shown: TessChatPage = {
      title: page.title,
      messages,
      earlier: page.earlier || messages.length < page.messages.length
    }
    read.add(shown)
    return {
      text: JSON.stringify(shown),
      stored: notStored(input.conversationId)
    }
  }
  let input: ReturnType<typeof asChatChange>
  try {
    input = asChatChange(call.input)
  } catch {
    return fail(
      'chat_change takes {conversationId, action: send|edit|delete|react, messageId?, text?, emoji?}, with ids from chat_list and chat_read'
    )
  }
  const { conversationId, action, messageId } = input
  if (action !== 'send' && messageId == null)
    return fail(
      `Give the messageId of the message to ${action}, from chat_read`
    )
  const text = action === 'react' ? (input.emoji ?? input.text) : input.text
  const said = text?.trim() ?? ''
  // Her own call is kept without its words, so she may be repeating the mark.
  if (action !== 'delete' && said === TESS_HIDDEN)
    return fail(
      `${TESS_HIDDEN} stands for words that are no longer kept. Write them again, or ask the person for them.`
    )
  if (action === 'react' && (said === '' || said.length > MAX_EMOJI))
    return fail('Give one emoji to react with')
  if (
    (action === 'send' || action === 'edit') &&
    (said === '' || Array.from(said).length > MAX_BODY)
  )
    return fail(`Give the whole text, up to ${MAX_BODY} characters`)
  return {
    change: {
      kind: 'chat',
      method: 'POST',
      path: `/chat/conversations/${conversationId}/messages`,
      body: {
        action,
        ...(action === 'send' ? {} : { messageId }),
        ...(action === 'delete' ? {} : { text: said })
      },
      summary: SUMMARIES[action]
    }
  }
}
