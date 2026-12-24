import type { MessageView } from '../app/chat/engine/apply'
import { ChatEngineError } from '../app/chat/engine/context'
import type {
  ConversationListItem,
  ConversationView,
  MemberView
} from '../app/chat/engine/engine'
import type { ChatEngineEvent } from '../app/chat/engine/store'
import { type LinkedStart, linkedStart } from '../app/chat/entityChats'
import { type ChatKeyRecord, newRecord } from '../app/chat/keyRecord'
import { TessChats } from '../app/tess/tessChats'
import type { TessChange } from '../app/tess/tessTypes'
import type { ChatConversation } from '../common/api'
import {
  newDeviceKeys,
  newIdentityKey,
  newPukKey
} from '../common/chatCrypto/keys'
import { newIdentityId } from '../common/chatCrypto/messageIds'
import type { ChatLinkPreview } from '../common/chatLinkPreview'
import { type UserId, userIdOfGumbo } from '../common/userId'

/** The signed-in person, and another member of their chats. */
export const CHAT_ME = userIdOfGumbo(592450)
export const CHAT_OTHER = userIdOfGumbo(660271)

/** Keys as a linked device holds them. */
export function linkedRecord(): ChatKeyRecord {
  const record = newRecord(CHAT_ME, 'cdv_demo', newDeviceKeys())
  record.identity = { id: newIdentityId(), keys: newIdentityKey() }
  record.puks = [{ generation: 1, keys: newPukKey() }]
  return record
}

export function chatMessage(
  id: string,
  body: string,
  extra: Partial<MessageView> = {}
): MessageView {
  return {
    id,
    seq: 1,
    epoch: 1,
    senderUserId: extra.mine === false ? CHAT_OTHER : CHAT_ME,
    senderName: extra.mine === false ? 'S. Ohtani' : 'A. Judge',
    mine: true,
    sentAt: '2027-05-01T15:00:00.000Z',
    status: 'ok',
    removedBy: undefined,
    body,
    mentions: [],
    quote: undefined,
    attachments: [],
    edited: false,
    editIds: [],
    reactions: [],
    readBy: [],
    sentBeforeSafetyNumberChange: false,
    ...extra
  }
}

export function chatItem(
  id: string,
  title: string,
  extra: Partial<ConversationListItem> = {}
): ConversationListItem {
  return {
    id,
    kind: 'teamStaff',
    title,
    scope: { type: 'team', id: 'group_demo' },
    scopeName: 'Demo Comets',
    lastSeq: 1,
    lastMessageAt: '2027-05-01T15:00:00.000Z',
    unread: 0,
    canPost: true,
    canModerate: false,
    locked: false,
    noHolder: false,
    closed: false,
    memberCount: 2,
    unverified: false,
    ...extra
  }
}

interface FakeChat {
  item: ConversationListItem
  /** Pages of messages, the newest first, each oldest first. */
  pages: MessageView[][]
}

/**
 * The chat engine as Tess's app side uses it, over chats held in memory.
 * `requests` has each thing that would reach the server, in order, and
 * `held` who holds each chat open.
 */
export class FakeChatEngine {
  status: 'idle' | 'ready' | 'link' | 'reset' = 'ready'
  /** Whether it has read its list: it is `ready` before it has. */
  listed = true
  requests: string[] = []
  readonly held = new Map<string, Set<object>>()
  readonly chats = new Map<string, FakeChat>()
  private readonly loaded = new Map<string, number>()
  private readonly listeners = new Set<(event: ChatEngineEvent) => void>()
  /** What a method does in place of answering, by its name. */
  instead: Partial<Record<string, () => Promise<unknown>>> = {}

  add(item: ConversationListItem, ...pages: MessageView[][]): this {
    this.chats.set(item.id, { item, pages })
    return this
  }

  /** The chats held by anybody. */
  openChats(): string[] {
    return [...this.held].filter(([, all]) => all.size > 0).map(([id]) => id)
  }

  subscribe = (listener: (event: ChatEngineEvent) => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  changed(): void {
    for (const listener of [...this.listeners])
      listener({ type: 'conversations' })
  }

  private async did(name: string, what: string): Promise<void> {
    this.requests.push(what)
    await this.instead[name]?.()
  }

  start = async (): Promise<'ready'> => {
    await this.did('start', 'start')
    this.status = 'ready'
    this.listed = true
    this.changed()
    return 'ready'
  }

  refresh = async (): Promise<ConversationListItem[]> => {
    await this.did('refresh', 'refresh')
    this.listed = true
    this.changed()
    return this.conversations()
  }

  conversations = (): ConversationListItem[] =>
    this.listed ? [...this.chats.values()].map(chat => chat.item) : []

  titles = (): Map<string, string> =>
    new Map(
      this.listed
        ? [...this.chats.values()].map(({ item }) => [item.id, item.title])
        : []
    )

  view = (id: string): ConversationView | undefined => {
    const chat = this.chats.get(id)
    if (chat == null) return undefined
    const pages = this.loaded.get(id) ?? 0
    const member = (userId: UserId, shortName: string): MemberView => ({
      userId,
      shortName,
      avatarUrl: null,
      label: 'Coach',
      affiliations: '',
      isModerator: false,
      isApprover: false,
      eligible: true,
      hasIdentity: true,
      identityKey: null,
      generation: null,
      safetyNumberChanged: false
    })
    return {
      conversation: chat.item,
      messages: chat.pages.slice(0, pages).reverse().flat(),
      members: [member(CHAT_ME, 'A. Judge'), member(CHAT_OTHER, 'S. Ohtani')],
      typing: [],
      historyLocked: chat.item.locked,
      earlierLost: false,
      unverified: false,
      composer: 'enabled',
      hasEarlier: pages < chat.pages.length,
      safetyChanges: []
    }
  }

  open = async (id: string, holder: object = {}): Promise<ConversationView> => {
    const holders = this.held.get(id) ?? new Set()
    this.held.set(id, holders.add(holder))
    await this.did('open', `open ${id}`)
    if (!this.listed || !this.chats.has(id))
      throw new ChatEngineError('notMember', 'Not in this chat')
    this.loaded.set(id, Math.max(1, this.loaded.get(id) ?? 0))
    return this.view(id)!
  }

  close = (id: string, holder: object = {}): void => {
    this.held.get(id)?.delete(holder)
  }

  loadEarlier = async (id: string): Promise<ConversationView> => {
    await this.did('loadEarlier', `earlier ${id}`)
    this.loaded.set(id, (this.loaded.get(id) ?? 0) + 1)
    return this.view(id)!
  }

  private async post(what: string): Promise<void> {
    await this.did('post', what)
    this.requests.push('read after')
  }

  sendText = async (id: string, body: string): Promise<undefined> => {
    await this.post(`send ${id}: ${body}`)
    return undefined
  }

  edit = async (
    id: string,
    target: string,
    body: string,
    mentions: string[] = [],
    preview?: ChatLinkPreview
  ): Promise<void> => {
    await this.post(
      `edit ${id} ${target}: ${body}${mentions.length === 0 ? '' : ` @${mentions.join()}`}${preview == null ? '' : ` [${preview.title}]`}`
    )
  }

  react = async (id: string, target: string, emoji: string): Promise<void> => {
    await this.post(`react ${id} ${target}: ${emoji}`)
  }

  deleteMessage = async (id: string, target: string): Promise<void> => {
    await this.post(`delete ${id} ${target}`)
  }

  moderatorDelete = async (id: string, target: string): Promise<void> => {
    await this.post(`moderate ${id} ${target}`)
  }
}

/** Tess's app side over a fake engine, with the start the app shares. */
export function fakeTessChats(
  engine: FakeChatEngine,
  options: {
    /** The device holds no chat keys. */
    unlinked?: boolean
    listed?: ChatConversation[]
    openMs?: number
    cardRetryMs?: number
  } = {}
): { chats: TessChats; start: LinkedStart } {
  const start = linkedStart(
    engine,
    {
      load: async () => (options.unlinked === true ? undefined : linkedRecord())
    },
    CHAT_ME,
    async () => ({ ready: true })
  )
  return {
    start,
    chats: new TessChats({
      engine,
      client: {
        chatConversations: async () => {
          engine.requests.push('list')
          return options.listed ?? []
        }
      },
      userId: CHAT_ME,
      start,
      loadCore: async () => ({ ready: true }),
      openMs: options.openMs,
      cardRetryMs: options.cardRetryMs
    })
  }
}

let changes = 0
/** A change to a chat, as the server shows it on its card. */
export function chatChange(
  chat: NonNullable<TessChange['chat']>,
  extra: Partial<TessChange> = {}
): TessChange {
  const { text, ...body } = chat
  return {
    id: `chat${++changes}`,
    summary: 'Change a chat',
    method: 'POST',
    path: `/chat/conversations/${chat.conversationId}/messages`,
    body: { action: body.action, messageId: body.messageId },
    status: 'pending',
    chat,
    ...extra
  }
}
