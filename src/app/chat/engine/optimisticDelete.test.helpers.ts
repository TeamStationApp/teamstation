import {
  type ChatConversation,
  type ChatMessage,
  TeamStationClient
} from '../../../common/api'
import type { ChatContent } from '../../../common/chatContent'
import { userIdOfGumbo } from '../../../common/userId'
import { chat } from '../chatViews.test.helpers'
import type { MessageView } from './apply'
import { ChatEngine } from './engine'
import type { ChatMemory } from './store'

export const me = userIdOfGumbo(1)
export const peer = userIdOfGumbo(2)

export interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
}

export function deferred<T>(): Deferred<T> {
  let done!: (value: T) => void
  let fail!: (error: unknown) => void
  const promise = new Promise<T>((resolve, reject) => {
    done = resolve
    fail = reject
  })
  return { promise, resolve: done, reject: fail }
}

export function envelope(
  seq: number,
  senderUserId: string,
  kind: ChatMessage['kind'] = 'post',
  targetIds: string[] | null = null
): ChatMessage {
  return {
    id: `msg_${seq}`,
    conversationId: 'cnv_1',
    seq,
    epoch: 0,
    senderUserId,
    senderIdentityId: 'cid_test',
    kind,
    targetIds,
    nonce: '',
    ciphertext: '',
    signature: '',
    attachmentIds: [],
    clearedAt: null,
    createdAt: '2027-01-01T00:00:00Z'
  }
}

/** One held call of the engine's private `post`. */
export interface HeldPost {
  kind: string
  content: ChatContent
  targetIds: string[] | undefined
  result: Deferred<MessageView | undefined>
}

export interface DeleteFixture {
  engine: ChatEngine
  client: TeamStationClient
  memory: ChatMemory
  /** Every call of the engine's `post`, held until the test settles it. */
  posts: HeldPost[]
  /** Records, the way the real `post` does once the server took it, a delete. */
  land: (held: HeldPost) => void
  serial: <T>(key: string, run: () => Promise<T>) => Promise<T>
}

/**
 * An engine with one chat holding two own posts (the first edited) and a
 * peer's post, whose private `post` is replaced by one held on a deferred.
 */
export async function deleteFixture(): Promise<DeleteFixture> {
  const client = new TeamStationClient({
    baseUrl: 'https://example.test',
    fetch: async () => {
      throw new Error('Unexpected API call')
    }
  })
  client.chatBlocks = async () => []
  const summary: ChatConversation = {
    ...chat(),
    people: [],
    avatarUrl: null,
    avatarName: null,
    leagueId: null,
    leaguePictureUrl: null,
    lastPostId: null,
    lastPostAt: null,
    lastPostSeq: 0,
    preferences: {
      pinned: false,
      muted: false,
      manualUnread: false,
      manualUnreadRevision: 0
    }
  }
  client.chatConversations = async () => [summary]
  const engine = new ChatEngine({
    client,
    userId: me,
    device: { name: 'Test', platform: 'web' },
    store: {
      load: async () => undefined,
      save: async () => {},
      exists: async () => false,
      wipe: async () => {}
    }
  })
  await engine.refresh()
  const internal = engine as unknown as {
    memory: ChatMemory
    status: string
    post: (
      conversationId: string,
      kind: string,
      content: ChatContent,
      options?: { targetIds?: string[] }
    ) => Promise<MessageView | undefined>
    serial: <T>(key: string, run: () => Promise<T>) => Promise<T>
  }
  internal.status = 'ready'
  const memory = internal.memory
  const state = memory.state('cnv_1')!
  const text = (body: string): ChatContent => ({
    type: 'text',
    body,
    mentions: [],
    attachments: []
  })
  const seed = (row: ChatMessage, content: ChatContent): void => {
    state.envelopes.set(row.seq, row)
    state.opened.set(row.id, { status: 'ok', content, replacedIdentity: false })
  }
  seed(envelope(1, me), text('my first words'))
  seed(envelope(2, me), {
    type: 'edit',
    targetId: 'msg_1',
    body: 'my first words, edited',
    mentions: []
  })
  seed(envelope(3, me), text('my second words'))
  seed(envelope(4, peer), text('their words'))
  let seq = 4
  const posts: HeldPost[] = []
  internal.post = async (_conversationId, kind, content, options) => {
    const held: HeldPost = {
      kind,
      content,
      targetIds: options?.targetIds,
      result: deferred()
    }
    posts.push(held)
    return await held.result.promise
  }
  return {
    engine,
    client,
    memory,
    posts,
    land: held => {
      seq++
      const row = envelope(seq, me, 'delete', held.targetIds ?? [])
      seed(row, held.content)
      memory.emit({ type: 'conversation', conversationId: 'cnv_1' })
    },
    serial: async (key, run) => await internal.serial(key, run)
  }
}
