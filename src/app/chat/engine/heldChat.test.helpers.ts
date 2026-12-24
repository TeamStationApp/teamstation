import {
  type ChatBlock,
  type ChatConversation,
  type ChatMember,
  type ChatMessage,
  TeamStationClient
} from '../../../common/api'
import type { AttachmentRef, ChatContent } from '../../../common/chatContent'
import { encodeContent } from '../../../common/chatContent'
import { signEpoch } from '../../../common/chatCrypto/chain'
import { newDeviceKeys, newIdentityKey } from '../../../common/chatCrypto/keys'
import { newMessageId } from '../../../common/chatCrypto/messageIds'
import { sealMessage } from '../../../common/chatCrypto/seal'
import { sealAttachment } from '../../../common/chatCrypto/stream'
import { HttpError } from '../../../common/errors'
import type { ChatSocketEvent } from '../../../common/gameSocket'
import { type UserId, userIdOfGumbo } from '../../../common/userId'
import { b64, newRecord, withEpochKey } from '../keyRecord'
import { type EngineContext, KeyHolder } from './context'
import { IdentityCache } from './decrypt'
import { ChatEngine, type ConversationView } from './engine'
import type { ChatEngineEvent, ChatMemory } from './store'

/**
 * A small chat server in memory and the real engine over it, for the tests of
 * what is held back while a block list is in doubt. Its messages are really
 * sealed, and it leaves out a blocked person's posts as the server does. Any
 * request can be held, once it has been asked, or made to fail.
 */

export const ME = userIdOfGumbo(1)
export const BLAIR = userIdOfGumbo(2)
export const CASEY = userIdOfGumbo(3)
export const DREW = userIdOfGumbo(4)
export const NAMES: Record<string, string> = {
  [ME]: 'Morgan M',
  [BLAIR]: 'Blair B',
  [CASEY]: 'Casey C',
  [DREW]: 'Drew D'
}

/** The requests a test may hold, count or fail. */
export type Asked =
  | 'blocks'
  | 'setBlock'
  | 'list'
  | 'members'
  | 'log'
  | 'epochs'
  | 'messages'
  | 'reads'
  | 'pins'
  | 'markRead'
  | 'post'
  | 'bytes'
  | 'upload'

export interface Held {
  /** Settles once a request has been held. */
  asked: Promise<void>
  release: () => void
  fail: (error?: unknown) => void
}

interface Chat {
  summary: ChatConversation
  key: Uint8Array
  messages: ChatMessage[]
  pins: string[]
  reads: Map<string, number>
}

export interface HeldChat {
  engine: ChatEngine
  client: TeamStationClient
  memory: ChatMemory
  events: ChatEngineEvent[]
  /** Every request, in order: its name and the chat it names. */
  log: string[]
  /** Posts to a chat, on the server only: a hint or a read brings it. */
  say: (
    chat: string,
    from: UserId,
    body: string,
    more?: {
      quote?: string
      mentions?: UserId[]
      attachments?: AttachmentRef[]
    }
  ) => ChatMessage
  /** A post as the server has it. */
  messageOf: (id: string) => ChatMessage
  /** Changes or deletes a post, by its author. */
  change: (chat: string, target: ChatMessage, body?: string) => void
  /** Pins posts for the person, by id: the newest pin first. */
  pin: (chat: string, ...messages: string[]) => void
  /** The person has read the chat to its end already. */
  readAll: (chat: string) => void
  /** Blocks on the server only, as another session does. */
  blockElsewhere: (userId: UserId, blocked?: boolean) => void
  /** A file that `openAttachment` finds. */
  file: (
    bytes: Uint8Array,
    contentType: string,
    more?: Partial<AttachmentRef>
  ) => AttachmentRef
  /** A file's sealed bytes, as its address answers them. */
  bytesOf: (ref: AttachmentRef) => Uint8Array
  /** Holds the next request of a kind (in one chat, when named). */
  hold: (name: Asked, chat?: string) => Held
  /** Fails the next `times` requests of a kind. */
  failNext: (name: Asked, times?: number) => void
  hint: (event: ChatSocketEvent) => void
  resync: () => void
  blocksHint: () => void
  typing: (chat: string, userId: UserId) => void
  connect: (connected: boolean | undefined) => void
  /** Every view taken at an event of one chat, as a screen takes them. */
  views: (chat: string) => ConversationView[]
}

const AT = '2027-04-01T17:00:00.000Z'

export function heldChat(
  options: {
    chats?: string[]
    pageSize?: number
    client?: TeamStationClient
    random?: () => number
    members?: UserId[]
  } = {}
): HeldChat {
  const people = options.members ?? [ME, BLAIR, CASEY, DREW]
  const identities = new Map(
    [ME, BLAIR, CASEY, DREW].map(userId => [
      userId,
      { id: `cid_${NAMES[userId]}`, keys: newIdentityKey() }
    ])
  )
  const identityOf = (userId: string): { id: string; keys: any } =>
    identities.get(userId)!
  const members: ChatMember[] = people.map(userId => ({
    userId,
    shortName: NAMES[userId],
    avatarUrl: null,
    label: 'Member',
    affiliations: '',
    isModerator: false,
    isApprover: false,
    eligible: true,
    hasIdentity: true,
    identityKey: b64(identityOf(userId).keys.publicKey),
    generation: 1
  }))
  let record = newRecord(ME, 'cdv_test', newDeviceKeys())
  record.identity = identityOf(ME)
  const chats = new Map<string, Chat>()
  for (const id of options.chats ?? ['cnv_1']) {
    const key = new Uint8Array(32).fill(chats.size + 7)
    record = withEpochKey(record, id, 1, key)
    chats.set(id, {
      key,
      messages: [],
      pins: [],
      reads: new Map(),
      summary: {
        id,
        kind: 'teamMembers',
        title: `Chat ${id}`,
        scope: null,
        scopeName: null,
        avatarName: null,
        leagueId: null,
        leaguePictureUrl: null,
        avatarUrl: null,
        lastSeq: 0,
        lastMessageAt: null,
        lastPostAt: null,
        lastPostId: null,
        lastPostSeq: 0,
        preferences: {
          pinned: false,
          muted: false,
          manualUnread: false,
          manualUnreadRevision: 0
        },
        unread: 0,
        canPost: true,
        canModerate: false,
        locked: false,
        noHolder: false,
        closed: false,
        memberCount: people.length,
        people: []
      }
    })
  }
  const blocked = new Set<string>()
  const files = new Map<string, { blob: Uint8Array; ref: AttachmentRef }>()
  const log: string[] = []
  const holds: Array<{
    name: Asked
    chat?: string
    taken: () => void
    until: Promise<void>
  }> = []
  const failing = new Map<Asked, number>()

  /** One request: counted, answered from what is held now, then sent back. */
  async function answer<T>(
    name: Asked,
    chat: string | undefined,
    make: () => T
  ): Promise<T> {
    log.push(chat == null ? name : `${name} ${chat}`)
    const found = holds.findIndex(
      held => held.name === name && (held.chat == null || held.chat === chat)
    )
    const left = failing.get(name) ?? 0
    if (left > 0) {
      failing.set(name, left - 1)
      throw new HttpError('offline', `No answer: ${name}`)
    }
    const value = make()
    if (found >= 0) {
      const [held] = holds.splice(found, 1)
      held.taken()
      await held.until
    }
    return value
  }
  const chatOf = (id: string): Chat => {
    const chat = chats.get(id)
    if (chat == null) throw new HttpError('notFound', 'No such chat')
    return chat
  }
  const visible = (chat: Chat): ChatMessage[] =>
    chat.messages.filter(
      message =>
        !blocked.has(message.senderUserId) ||
        message.kind === 'delete' ||
        message.kind === 'moderatorDelete'
    )
  const pinsOf = (
    id: string
  ): Array<{ messageId: string; pinnedAt: string }> => {
    const shown = new Set(visible(chatOf(id)).map(message => message.id))
    return chatOf(id)
      .pins.filter(messageId => shown.has(messageId))
      .map(messageId => ({ messageId, pinnedAt: AT }))
  }
  const blocks = (): ChatBlock[] =>
    [...blocked].map(userId => ({
      userId: userId,
      userIds: [userId],
      shortName: NAMES[userId],
      avatarUrl: null,
      createdAt: AT
    }))
  const store = (
    chat: Chat,
    from: UserId,
    kind: ChatMessage['kind'],
    content: ChatContent,
    targetIds: string[] | null
  ): ChatMessage => {
    const id = newMessageId()
    const sealed = sealMessage({
      conversationId: chat.summary.id,
      epoch: 1,
      messageId: id,
      senderUserId: from,
      kind,
      epochKey: chat.key,
      identitySecretKey: identityOf(from).keys.secretKey,
      plaintext: encodeContent(content)
    })
    return keep(chat, {
      id,
      conversationId: chat.summary.id,
      seq: 0,
      epoch: 1,
      senderUserId: from,
      senderIdentityId: identityOf(from).id,
      kind,
      targetIds,
      nonce: b64(sealed.nonce),
      ciphertext: b64(sealed.ciphertext),
      signature: b64(sealed.signature),
      attachmentIds: [],
      clearedAt: null,
      createdAt: AT
    })
  }
  const keep = (chat: Chat, message: ChatMessage): ChatMessage => {
    const seq = chat.messages.length + 1
    // Minutes apart, so that each row names its sender and its time.
    const createdAt = new Date(Date.parse(AT) + seq * 600_000).toISOString()
    const stored = { ...message, seq, createdAt }
    chat.messages.push(stored)
    chat.summary = {
      ...chat.summary,
      lastSeq: seq,
      lastMessageAt: createdAt,
      ...(message.kind === 'post'
        ? { lastPostAt: createdAt, lastPostId: message.id, lastPostSeq: seq }
        : {})
    }
    return stored
  }

  const client =
    options.client ??
    new TeamStationClient({
      baseUrl: 'https://api.example.test/api/v1',
      fetch: async () => {
        throw new Error('Unexpected network request')
      }
    })
  const own = <K extends keyof TeamStationClient>(
    name: K,
    call: TeamStationClient[K]
  ): void => {
    client[name] = call
  }
  own('chatBlocks', async () => await answer('blocks', undefined, blocks))
  own(
    'setChatBlock',
    async (userId, value) =>
      await answer('setBlock', undefined, () => {
        if (value) blocked.add(userId)
        else blocked.delete(userId)
        return blocks()
      })
  )
  own(
    'chatConversations',
    async () =>
      await answer('list', undefined, () =>
        [...chats.values()].map(chat => {
          const last = visible(chat).findLast(held => held.kind === 'post')
          return {
            ...chat.summary,
            lastPostAt: last?.createdAt ?? null,
            lastPostId: last?.id ?? null,
            lastPostSeq: last?.seq ?? 0
          }
        })
      )
  )
  own(
    'chatMembers',
    async id =>
      await answer('members', id, () => {
        chatOf(id)
        return members
      })
  )
  own('chatLog', async id => await answer('log', id, () => []))
  own(
    'chatEpochs',
    async (id, after = 0) =>
      await answer('epochs', id, () => ({
        latest: 1,
        needsRotation: false,
        noHolder: false,
        boxes: [],
        epochs:
          after >= 1
            ? []
            : [
                {
                  epoch: 1,
                  createdByUserId: ME,
                  identityId: identityOf(ME).id,
                  previousKeyBox: null,
                  chainBreak: false,
                  signature: b64(
                    signEpoch(
                      { conversationId: id, epoch: 1, previousKeyBox: null },
                      identityOf(ME).keys.secretKey
                    )
                  ),
                  createdAt: AT
                }
              ]
      }))
  )
  own(
    'chatMessages',
    async (id, page = {}) =>
      await answer('messages', id, () => {
        const found = visible(chatOf(id)).filter(
          message =>
            (page.before == null || message.seq < page.before) &&
            (page.after == null || message.seq > page.after)
        )
        const limit = page.limit ?? 100
        return page.after == null ? found.slice(-limit) : found.slice(0, limit)
      })
  )
  own(
    'chatReads',
    async id =>
      await answer('reads', id, () =>
        [...chatOf(id).reads].map(([userId, seq]) => ({
          userId: userId,
          seq
        }))
      )
  )
  own('chatPins', async id => await answer('pins', id, () => pinsOf(id)))
  own(
    'pinChatMessage',
    async (id, messageId, pinned) =>
      await answer('pins', id, () => {
        const chat = chatOf(id)
        chat.pins = chat.pins.filter(held => held !== messageId)
        if (pinned) chat.pins.unshift(messageId)
        return pinsOf(id)
      })
  )
  own(
    'markChatRead',
    async (id, seq) =>
      await answer('markRead', id, () => {
        chatOf(id).reads.set(ME, seq)
        return { seq }
      })
  )
  own(
    'postChatMessage',
    async (id, envelope) =>
      await answer('post', id, () => {
        const chat = chatOf(id)
        const known = chat.messages.find(held => held.id === envelope.id)
        return (
          known ??
          keep(chat, {
            ...envelope,
            targetIds: envelope.targetIds ?? null,
            attachmentIds: envelope.attachmentIds ?? [],
            conversationId: id,
            seq: 0,
            senderUserId: ME,
            clearedAt: null,
            createdAt: AT
          })
        )
      })
  )
  own('createChatAttachment', async upload => ({
    id: `cat_up${files.size}${log.length}`,
    conversationId: upload.conversationId,
    size: upload.size,
    completed: false as const,
    partSize: upload.size,
    parts: 1,
    missing: [0]
  }))
  own(
    'putChatAttachmentPart',
    async () =>
      (await answer('upload', undefined, () => ({
        completed: false,
        received: 1,
        missing: []
      }))) as never
  )
  own('completeChatAttachment', async id => ({
    id,
    conversationId: 'cnv_1',
    size: 1,
    digest: '',
    completed: true as const,
    url: undefined,
    expiresAt: undefined
  }))
  own('chatAttachment', async id => {
    const held = files.get(id)
    if (held == null) throw new HttpError('notFound', 'No such file')
    return {
      id,
      conversationId: 'cnv_1',
      size: held.blob.length,
      digest: held.ref.digest,
      completed: true as const,
      url: `https://files.example.test/${id}`,
      expiresAt: undefined
    }
  })
  own('chatGrants', async () => [])
  own('chatHistoryGrants', async () => ({ requests: [], nextCursor: null }))
  own('reportChatMessage', async report => {
    const reported = [...chats.values()]
      .flatMap(chat => chat.messages)
      .find(message => message.id === report.messageId)!
    if (report.blockSender === true) blocked.add(reported.senderUserId)
    return {
      id: 'crp_1',
      verified: true,
      blockedUserIds:
        report.blockSender === true ? [reported.senderUserId] : undefined
    }
  })

  let listener: ((event: ChatSocketEvent) => void) | undefined
  const socket: {
    onChat: (listener: (event: ChatSocketEvent) => void) => () => void
    sendTyping: () => boolean
    connected?: boolean
  } = {
    onChat: next => {
      listener = next
      return () => {
        listener = undefined
      }
    },
    sendTyping: () => true,
    connected: true
  }
  const keyStore = {
    load: async () => record,
    save: async () => {},
    wipe: async () => {},
    exists: async () => true
  }
  const engine = new ChatEngine({
    client,
    userId: ME,
    device: { name: 'Test', platform: 'web' },
    store: keyStore,
    socket,
    pageSize: options.pageSize,
    random: options.random ?? (() => 0),
    fetchBytes: async url =>
      await answer(
        'bytes',
        undefined,
        () => files.get(url.slice(url.lastIndexOf('/') + 1))!.blob
      )
  })
  const memory = (engine as unknown as { memory: ChatMemory }).memory
  const context: EngineContext = {
    client,
    memory,
    pageSize: options.pageSize ?? 100,
    userId: ME,
    keys: new KeyHolder(keyStore, record),
    identities: new IdentityCache({
      chatIdentity: async id => {
        const [userId, identity] = [...identities].find(
          ([, held]) => held.id === id
        )!
        return {
          id,
          userId,
          publicKey: b64(identity.keys.publicKey),
          createdAt: AT,
          replacedAt: null
        }
      }
    }),
    refreshKeys: async () => {}
  }
  Object.assign(engine, { context })
  engine.status = 'ready'
  engine.listen()
  const events: ChatEngineEvent[] = []
  engine.subscribe(event => {
    events.push(event)
  })

  return {
    engine,
    client,
    memory,
    events,
    log,
    say: (id, from, body, more = {}) => {
      const chat = chatOf(id)
      const quoted = chat.messages.find(held => held.id === more.quote)
      return store(
        chat,
        from,
        'post',
        {
          type: 'text',
          body,
          mentions: more.mentions ?? [],
          attachments: more.attachments ?? [],
          ...(quoted == null
            ? {}
            : {
                quote: {
                  id: quoted.id,
                  authorId: quoted.senderUserId,
                  snippet: ''
                }
              })
        },
        null
      )
    },
    messageOf: id =>
      [...chats.values()]
        .flatMap(chat => chat.messages)
        .find(held => held.id === id)!,
    change: (id, target, body) => {
      if (body == null)
        store(
          chatOf(id),
          target.senderUserId,
          'delete',
          { type: 'delete', targetId: target.id },
          [target.id]
        )
      else
        store(
          chatOf(id),
          target.senderUserId,
          'edit',
          { type: 'edit', targetId: target.id, body, mentions: [] },
          null
        )
    },
    pin: (id, ...messages) => {
      chatOf(id).pins = messages
    },
    readAll: id => {
      chatOf(id).reads.set(ME, chatOf(id).messages.length)
    },
    blockElsewhere: (userId, value = true) => {
      if (value) blocked.add(userId)
      else blocked.delete(userId)
    },
    file: (bytes, contentType, more = {}) => {
      const sealed = sealAttachment(bytes)
      const ref: AttachmentRef = {
        id: `cat_${files.size + 1}`,
        key: b64(sealed.key),
        digest: b64(sealed.digest),
        size: bytes.length,
        contentType,
        fileName: 'file.bin',
        ...more
      }
      files.set(ref.id, { blob: sealed.blob, ref })
      return ref
    },
    bytesOf: ref => files.get(ref.id)!.blob,
    hold: (name, chat) => {
      let taken!: () => void
      let release!: () => void
      let fail!: (error: unknown) => void
      const asked = new Promise<void>(resolve => {
        taken = resolve
      })
      const until = new Promise<void>((resolve, reject) => {
        release = resolve
        fail = reject
      })
      until.catch(() => undefined)
      holds.push({ name, chat, taken, until })
      return {
        asked,
        release,
        fail: error => {
          fail(error ?? new HttpError('offline', `No answer: ${name}`))
        }
      }
    },
    failNext: (name, times = 1) => {
      failing.set(name, times)
    },
    hint: event => {
      listener?.(event)
    },
    resync: () => {
      listener?.({ type: 'resync' })
    },
    blocksHint: () => {
      listener?.({ type: 'chatUser', kind: 'blocks' })
    },
    typing: (conversationId, userId) => {
      listener?.({ type: 'chatTyping', conversationId, userId })
    },
    connect: connected => {
      socket.connected = connected
    },
    views: id => {
      const seen: ConversationView[] = []
      engine.subscribe(event => {
        if (event.type === 'conversation' && event.conversationId !== id) return
        if (event.type !== 'conversation' && event.type !== 'conversations')
          return
        const now = engine.view(id)
        if (now != null) seen.push(now)
      })
      return seen
    }
  }
}

/** Lets everything already answered be taken. */
export async function flush(turns = 4): Promise<void> {
  for (let i = 0; i < turns; i += 1)
    await new Promise(resolve => {
      setImmediate(resolve)
    })
}
