import { randomBytes } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { IDBFactory } from 'fake-indexeddb'
import { after, before, describe, it } from 'mocha'

import { searchCachedChats } from '../../app/chat/chatSearch'
import {
  ChatEngineError,
  UnconfirmedChatPost
} from '../../app/chat/engine/context'
import { ChatEngine, type ConversationView } from '../../app/chat/engine/engine'
import {
  approveLink,
  type ChatSetup,
  ensureEnrolled,
  pollLink,
  resetIdentity,
  revokeOtherDevice,
  startLink
} from '../../app/chat/engine/links'
import type { FetchBytes } from '../../app/chat/engine/send'
import type { ChatEngineEvent } from '../../app/chat/engine/store'
import {
  b64,
  type ChatKeyRecord,
  type ChatKeyStore,
  epochKeyOf,
  recordFromJson,
  recordToJson,
  withEpochKey
} from '../../app/chat/keyRecord'
import { webKeyStore } from '../../app/chat/keyStore'
import { browserDeps, notificationOf } from '../../app/web/sw'
import {
  type ChatAttachment,
  type ChatEpochMade,
  type ChatEpochPublication,
  type ChatGrantBox,
  type ChatGrantRequest,
  type ChatGrantsPosted,
  type ChatIdentity,
  type ChatMessage,
  type ChatMessageEnvelope,
  type ChatUserKeys,
  TeamStationClient
} from '../../common/api'
import { asChatContent, MAX_ATTACHMENT_SIZE } from '../../common/chatContent'
import { utf8 } from '../../common/chatCrypto/bytes'
import { epochAad, hpkeOpen } from '../../common/chatCrypto/hpke'
import { newMessageId } from '../../common/chatCrypto/messageIds'
import { type EnvelopeKind, sealMessage } from '../../common/chatCrypto/seal'
import { HttpError } from '../../common/errors'
import type {
  ChatSocketEvent,
  ChatSocketListener
} from '../../common/gameSocket'
import { makeId } from '../../common/ids'
import { userIdOfGumbo } from '../../common/userId'
import { encodePng } from '../../test/rasterImage'
import { closeInto } from '../admin/people'
import { listen } from '../dev/fakeSpace'
import type { SpaceSettings } from '../media/spacesHls'
import { type ChatFixture, openChatFixture } from './chatTestFixture'

/**
 * U12: the app's chat engine (`src/app/chat/engine/`) against the real chat
 * routes on a scratch database, with several devices, each a session of the
 * fixture with a key store of its own and a stand-in socket the test hints
 * through. It sits with the server's tests because it runs the server,
 * which the app's browser typecheck cannot hold.
 */

/** A store in memory, written through the same JSON the real ones keep. */
class MemoryStore implements ChatKeyStore {
  text: string | undefined
  async load(_userId: string): Promise<ChatKeyRecord | undefined> {
    return this.text == null ? undefined : recordFromJson(this.text)
  }

  async save(record: ChatKeyRecord): Promise<void> {
    this.text = recordToJson(record)
  }

  async wipe(_userId: string): Promise<void> {
    this.text = undefined
  }

  async exists(_userId: string): Promise<boolean> {
    return this.text != null
  }

  copy(): MemoryStore {
    const copy = new MemoryStore()
    copy.text = this.text
    return copy
  }

  get record(): ChatKeyRecord {
    if (this.text == null) throw new Error('nothing stored')
    return recordFromJson(this.text)
  }
}

/** The socket's chat side, driven by the test. */
class FakeSocket {
  private readonly listeners = new Set<ChatSocketListener>()
  readonly typed: string[] = []

  onChat(listener: ChatSocketListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  sendTyping(conversationId: string): boolean {
    this.typed.push(conversationId)
    return true
  }

  emit(event: ChatSocketEvent): void {
    for (const listener of [...this.listeners]) listener(event)
  }

  get listening(): number {
    return this.listeners.size
  }
}

/**
 * A client that can be made to lie: an identity named as somebody else's,
 * grant requests rewritten, and the next call of a method refused.
 */
class LyingClient extends TeamStationClient {
  readonly lies = new Map<string, string>()
  /** Identities the server says it does not have. */
  readonly missing = new Set<string>()
  /** People whose published per-user key comes with a broken signature. */
  readonly forged = new Set<string>()
  grants: ((real: ChatGrantRequest[]) => ChatGrantRequest[]) | undefined
  readonly refusals: Array<{ method: string; error: HttpError }> = []

  private refuse(method: string): void {
    const at = this.refusals.findIndex(refusal => refusal.method === method)
    if (at < 0) return
    const [refusal] = this.refusals.splice(at, 1)
    throw refusal.error
  }

  async chatIdentity(identityId: string): Promise<ChatIdentity> {
    if (this.missing.has(identityId)) {
      throw new HttpError('notFound', 'Not found')
    }
    const real = await super.chatIdentity(identityId)
    const userId = this.lies.get(identityId)
    return userId == null ? real : { ...real, userId }
  }

  async chatUserKeys(userId: string): Promise<ChatUserKeys> {
    const real = await super.chatUserKeys(userId)
    return !this.forged.has(userId) || real.puk == null
      ? real
      : { ...real, puk: { ...real.puk, signature: b64(new Uint8Array(64)) } }
  }

  async postChatEpoch(
    conversationId: string,
    epoch: ChatEpochPublication
  ): Promise<ChatEpochMade> {
    this.refuse('postChatEpoch')
    return await super.postChatEpoch(conversationId, epoch)
  }

  async chatGrants(): Promise<ChatGrantRequest[]> {
    const real = await super.chatGrants()
    return this.grants?.(real) ?? real
  }

  async postChatGrants(boxes: ChatGrantBox[]): Promise<ChatGrantsPosted> {
    this.refuse('postChatGrants')
    return await super.postChatGrants(boxes)
  }

  async postChatMessage(
    conversationId: string,
    envelope: ChatMessageEnvelope
  ): Promise<ChatMessage> {
    this.refuse('postChatMessage')
    return await super.postChatMessage(conversationId, envelope)
  }

  async completeChatAttachment(attachmentId: string): Promise<ChatAttachment> {
    this.refuse('completeChatAttachment')
    return await super.completeChatAttachment(attachmentId)
  }
}

const refusal = (
  method: string,
  code: 'conflict' | 'forbidden',
  reason: string
): { method: string; error: HttpError } => ({
  method,
  error: new HttpError(code, reason, { reason })
})

interface Device {
  who: string
  key: string
  engine: ChatEngine
  socket: FakeSocket
  store: MemoryStore
  client: TeamStationClient
  setup: ChatSetup
}

describe('the chat engine (U12)', function () {
  this.timeout(180000)
  let fixture: ChatFixture | undefined
  let spaceServer: Server | undefined
  let spaceDir: string | undefined
  const space: SpaceSettings = {
    endpoint: '',
    region: 'sfo3',
    bucket: 'test-chat-engine',
    accessKeyId: 'key',
    secretAccessKey: 'secret',
    pathStyle: true
  }
  const devices = new Map<string, Device>()
  /** The chat whose membership record G2 could not verify. */
  let brokenChat = ''

  before(async function () {
    this.timeout(60000)
    spaceDir = await mkdtemp(join(tmpdir(), 'tsChatEngine-'))
    spaceServer = await listen('127.0.0.1', 0, { space, dir: spaceDir })
    space.endpoint = `http://127.0.0.1:${(spaceServer.address() as AddressInfo).port}`
    fixture = await openChatFixture('engine', { space })
    if (fixture == null) this.skip()
  })

  after(async function () {
    for (const device of devices.values()) device.engine.stop()
    await fixture?.close()
    spaceServer?.close()
    if (spaceDir != null) await rm(spaceDir, { recursive: true, force: true })
  })

  const f = (): ChatFixture => {
    if (fixture == null) throw new Error('no fixture')
    return fixture
  }
  const id = (key: string): string => f().id(key)

  /** A device on the session `who` of person `key`, not started. */
  function deviceOn(
    who: string,
    key: string,
    options: {
      store?: MemoryStore
      trackGroupMentions?: boolean
      client?: TeamStationClient
      fetchBytes?: FetchBytes
    } = {}
  ): Device {
    const client =
      options.client ??
      new TeamStationClient({ baseUrl: f().api, token: f().tokenOf(who) })
    const store = options.store ?? new MemoryStore()
    const socket = new FakeSocket()
    const setup: ChatSetup = {
      client,
      store,
      userId: id(key),
      device: { name: who, platform: 'web' }
    }
    const engine = new ChatEngine({
      ...setup,
      client,
      socket,
      pageSize: 3,
      trackGroupMentions: options.trackGroupMentions,
      typingMs: 30,
      ...(options.fetchBytes == null ? {} : { fetchBytes: options.fetchBytes })
    })
    engine.listen()
    return { who, key, engine, socket, store, client, setup }
  }

  /** Person `key`'s main device (their own session), started and ready. */
  async function device(key: string): Promise<Device> {
    const known = devices.get(key)
    if (known != null) return known
    const made = deviceOn(key, key)
    expect(await made.engine.start()).equals('ready')
    await made.engine.idle()
    devices.set(key, made)
    return made
  }

  /** Delivers a socket hint and waits for what it set off. */
  async function hint(to: Device, event: ChatSocketEvent): Promise<void> {
    to.socket.emit(event)
    await to.engine.idle()
  }

  const chat = (
    conversationId: string,
    kind: 'message' | 'members' | 'epoch' | 'grant' | 'read'
  ): ChatSocketEvent => ({
    type: 'chat',
    conversationId,
    kind,
    at: new Date().toISOString()
  })

  /** A DM `creator` starts with `others`. */
  async function dm(creator: string, others: string[]): Promise<string> {
    const made = await (await device(creator)).client.createDm(others.map(id))
    return made.id
  }

  async function chatId(who: string, title: string): Promise<string> {
    const list = await (await device(who)).client.chatConversations()
    const found = list.find(item => item.title === title)
    if (found == null) throw new Error(`${who} has no ${title}`)
    return found.id
  }

  const bodies = (view: ConversationView): string[] =>
    view.messages.map(message => message.body)
  const statuses = (view: ConversationView): string[] =>
    view.messages.map(message => message.status)

  async function reasonOfRefusal(work: Promise<unknown>): Promise<unknown> {
    try {
      await work
    } catch (error) {
      return ((error as HttpError).details as { reason?: string }).reason
    }
    throw new Error('expected a refusal')
  }

  async function engineRefusal(work: Promise<unknown>): Promise<string> {
    try {
      await work
    } catch (error) {
      if (error instanceof ChatEngineError) return error.code
      throw error
    }
    throw new Error('expected a refusal')
  }

  async function epochsOf(
    conversationId: string
  ): Promise<Array<{ epoch: number; chain_break: boolean }>> {
    return await f()
      .db.selectFrom('chat_epochs')
      .select(['epoch', 'chain_break'])
      .where('conversation_id', '=', conversationId)
      .orderBy('epoch')
      .execute()
  }

  async function boxedAt(
    conversationId: string,
    epoch: number
  ): Promise<string[]> {
    const rows = await f()
      .db.selectFrom('chat_epoch_boxes')
      .select(['user_id'])
      .where('conversation_id', '=', conversationId)
      .where('epoch', '=', epoch)
      .execute()
    return rows.map(row => row.user_id).sort()
  }

  async function openRequests(
    conversationId: string,
    userId: string
  ): Promise<Array<{ filled: boolean; superseded: boolean }>> {
    const rows = await f()
      .db.selectFrom('chat_grant_requests')
      .select(['filled_at', 'superseded_at'])
      .where('conversation_id', '=', conversationId)
      .where('user_id', '=', userId)
      .execute()
    return rows.map(row => ({
      filled: row.filled_at != null,
      superseded: row.superseded_at != null
    }))
  }

  const sorted = (...keys: string[]): string[] => keys.map(id).sort()

  it('is not ready before it starts, and lists chats all the same', async function () {
    const early = deviceOn('Hc', 'Hc')
    expect(await engineRefusal(early.engine.open('cnv_x'))).equals('notReady')
    const list = await early.engine.refresh()
    expect(list.map(item => item.title)).include('Hawks Members')
    expect(list.every(item => !item.unverified)).equals(true)
    expect(early.engine.view('cnv_unknown')).equals(undefined)
    expect(early.engine.approvals()).deep.equals([])
    expect(early.engine.holdsLatest(list[0].id)).equals(false)
    expect(early.engine.verifiedMembers(list[0].id)).equals(undefined)
    early.engine.stop()
  })

  it('pages a chat’s messages by seq, and opens each one', async function () {
    const a = await device('A')
    const b = await device('B')
    await device('C')
    const chatOf = await dm('A', ['B', 'C'])
    const first = await a.engine.open(chatOf)
    expect(first.composer).equals('enabled')
    expect(first.historyLocked).equals(false)
    for (let n = 1; n <= 7; n++) await a.engine.sendText(chatOf, `m${n}`)
    expect(await epochsOf(chatOf)).deep.equals([
      { epoch: 1, chain_break: false }
    ])
    expect(await boxedAt(chatOf, 1)).deep.equals(sorted('A', 'B', 'C'))

    let view = await b.engine.open(chatOf)
    expect(bodies(view)).deep.equals(['m5', 'm6', 'm7'])
    expect(view.hasEarlier).equals(true)
    view = await b.engine.loadEarlier(chatOf)
    expect(bodies(view)).deep.equals(['m2', 'm3', 'm4', 'm5', 'm6', 'm7'])
    view = await b.engine.loadEarlier(chatOf)
    expect(bodies(view)).deep.equals(['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7'])
    expect(view.hasEarlier).equals(false)
    expect(bodies(await b.engine.loadEarlier(chatOf))).length(7)
    expect(statuses(view).every(status => status === 'ok')).equals(true)
    const names = await b.client.chatMembers(chatOf)
    expect(view.messages[0].senderName).equals(
      names.find(member => member.userId === id('A'))?.shortName
    )
    expect(view.conversation.title).contains(
      names.find(member => member.userId === id('C'))?.shortName ?? '?'
    )

    // Four more than a page: the hint reads them all, a page at a time.
    for (let n = 8; n <= 11; n++) await a.engine.sendText(chatOf, `m${n}`)
    await hint(b, chat(chatOf, 'message'))
    view = b.engine.view(chatOf)!
    expect(bodies(view)).deep.equals(
      Array.from({ length: 11 }, (_, n) => `m${n + 1}`)
    )
    const listed = b.engine.conversations().find(item => item.id === chatOf)
    expect(listed?.lastSeq).equals(11)
    expect(listed?.locked).equals(false)

    // A chat first opened by a device that already holds older keys.
    const later = deviceOn('B', 'B', { store: b.store.copy() })
    expect(await later.engine.start()).equals('ready')
    expect(bodies(await later.engine.open(chatOf))).deep.equals([
      'm9',
      'm10',
      'm11'
    ])
    later.engine.stop()
  })

  it('verifies each message against its sender’s identity before opening it', async function () {
    const b = await device('B')
    const c = await device('C')
    const chatOf = await dm('C', ['B'])
    await c.engine.sendText(chatOf, 'from C')
    const genuine = await b.engine.sendText(chatOf, 'genuine')
    const forged = await b.engine.sendText(chatOf, 'signature changed')
    const altered = await b.engine.sendText(chatOf, 'ciphertext changed')
    expect(genuine?.status).equals('ok')
    await f()
      .db.updateTable('chat_messages')
      .set({ signature: new Uint8Array(64) })
      .where('id', '=', forged!.id)
      .execute()
    const row = await f()
      .db.selectFrom('chat_messages')
      .select(['ciphertext'])
      .where('id', '=', altered!.id)
      .executeTakeFirstOrThrow()
    const flipped = Uint8Array.from(row.ciphertext)
    flipped[0] ^= 1
    await f()
      .db.updateTable('chat_messages')
      .set({ ciphertext: flipped })
      .where('id', '=', altered!.id)
      .execute()

    // Another engine on C's device, reading the chat for the first time.
    const reader = deviceOn('C', 'C', { store: c.store.copy() })
    await reader.engine.start()
    await reader.engine.open(chatOf)
    const view = await reader.engine.loadEarlier(chatOf)
    expect(statuses(view)).deep.equals(['ok', 'ok', 'invalid', 'invalid'])
    expect(bodies(view)).deep.equals(['from C', 'genuine', '', ''])
    reader.engine.stop()

    // A server that names B's identity as somebody else's is not believed.
    const lying = new LyingClient({
      baseUrl: f().api,
      token: f().tokenOf('C')
    })
    const bIdentity = b.store.record.identity!.id
    lying.lies.set(bIdentity, id('A'))
    const doubter = deviceOn('C', 'C', {
      store: c.store.copy(),
      client: lying
    })
    await doubter.engine.start()
    await doubter.engine.open(chatOf)
    const doubted = await doubter.engine.loadEarlier(chatOf)
    expect(statuses(doubted)).deep.equals([
      'ok',
      'invalid',
      'invalid',
      'invalid'
    ])
    doubter.engine.stop()

    // An identity the server will not show is no identity at all.
    const hiding = new LyingClient({
      baseUrl: f().api,
      token: f().tokenOf('C')
    })
    hiding.missing.add(c.store.record.identity!.id)
    const blind = deviceOn('C', 'C', { store: c.store.copy(), client: hiding })
    await blind.engine.start()
    await blind.engine.open(chatOf)
    const unseen = await blind.engine.loadEarlier(chatOf)
    expect(statuses(unseen).every(status => status === 'invalid')).equals(true)
    blind.engine.stop()
  })

  it('applies edits, deletes, reactions, replies and receipts by target', async function () {
    const a = await device('A')
    const b = await device('B')
    const c = await device('C')
    const chatOf = await dm('B', ['A', 'C'])
    await b.engine.open(chatOf)
    const hello = (await b.engine.sendText(chatOf, 'hello'))!
    await b.engine.edit(chatOf, hello.id, 'hello there', [id('A')])
    await c.engine.open(chatOf)
    await c.engine.react(chatOf, hello.id, '👍')
    expect(await engineRefusal(c.engine.edit(chatOf, hello.id, 'no'))).equals(
      'target'
    )
    expect(
      await engineRefusal(c.engine.deleteMessage(chatOf, hello.id))
    ).equals('target')
    expect(
      await engineRefusal(c.engine.react(chatOf, 'msg_nothere', '👍'))
    ).equals('target')
    await a.engine.open(chatOf)
    await a.engine.react(chatOf, hello.id, '👍')
    await a.engine.react(chatOf, hello.id, '👍', true)
    await a.engine.react(chatOf, hello.id, '🎉')
    const reply = (await a.engine.sendText(chatOf, 'welcome', {
      quoteId: hello.id
    }))!

    await hint(b, chat(chatOf, 'message'))
    let view = b.engine.view(chatOf)!
    const shown = view.messages.find(message => message.id === hello.id)!
    expect(shown.body).equals('hello there')
    expect(shown.mentions).deep.equals([id('A')])
    expect(shown.edited).equals(true)
    expect(shown.editIds).length(1)
    expect(shown.reactions).deep.equals([
      { emoji: '👍', userIds: [id('C')], mine: false },
      { emoji: '🎉', userIds: [id('A')], mine: false }
    ])
    const quoted = view.messages.find(message => message.id === reply.id)!
    expect(quoted.quote?.id).equals(hello.id)
    expect(quoted.quote?.snippet).equals('hello there')
    expect(quoted.quote?.authorName).equals(shown.senderName)

    // Read receipts: C reads, and B's ticks show it after the hint.
    await hint(c, chat(chatOf, 'message'))
    await c.engine.markRead(chatOf)
    await c.engine.markRead(chatOf)
    await hint(b, chat(chatOf, 'read'))
    view = b.engine.view(chatOf)!
    expect(
      view.messages.find(message => message.id === hello.id)?.readBy
    ).include(id('C'))
    expect(
      c.engine.conversations().find(item => item.id === chatOf)?.unread
    ).equals(0)

    // B deletes the post: it and its edit are cleared on the server.
    await b.engine.deleteMessage(chatOf, hello.id)
    const cleared = await f()
      .db.selectFrom('chat_messages')
      .select(['id', 'cleared_at', 'ciphertext'])
      .where('id', 'in', [hello.id, ...shown.editIds])
      .execute()
    expect(cleared).length(2)
    for (const row of cleared) {
      expect(row.cleared_at).not.equals(null)
      expect(row.ciphertext.length).equals(0)
    }
    await hint(c, chat(chatOf, 'message'))
    const gone = c.engine
      .view(chatOf)!
      .messages.find(message => message.id === hello.id)!
    expect(gone.status).equals('removed')
    expect(gone.removedBy).equals('author')
    expect(gone.reactions).deep.equals([])

    // A moderator removes a post in Hawks Members.
    const hc = await device('Hc')
    const members = await chatId('C', 'Hawks Members')
    await c.engine.open(members)
    const firstFromC = (await c.engine.sendText(members, 'first from C'))!
    await hc.engine.open(members)
    await hc.engine.moderatorDelete(members, firstFromC.id)
    await hint(c, chat(members, 'message'))
    expect(
      c.engine
        .view(members)!
        .messages.find(message => message.id === firstFromC.id)
    ).include({ status: 'removed', removedBy: 'moderator' })
  })

  it('makes epoch n+1 after a leave, and the member who left cannot open it', async function () {
    const a = await device('A')
    const b = await device('B')
    const c = await device('C')
    const chatOf = await dm('A', ['B', 'C'])
    await a.engine.sendText(chatOf, 'all three')
    await c.engine.open(chatOf)
    await c.client.leaveDm(chatOf)
    // C's open chat, hinted after the leave, leaves C's list quietly.
    const heard: string[] = []
    const stop = c.engine.subscribe(event => {
      heard.push(event.type)
    })
    await hint(c, chat(chatOf, 'members'))
    stop()
    expect(heard).not.include('error')
    expect(c.engine.view(chatOf)).equals(undefined)
    expect(await engineRefusal(c.engine.open(chatOf))).equals('notMember')
    await a.engine.sendText(chatOf, 'two of us')
    expect(await epochsOf(chatOf)).deep.equals([
      { epoch: 1, chain_break: false },
      { epoch: 2, chain_break: false }
    ])
    expect(await boxedAt(chatOf, 2)).deep.equals(sorted('A', 'B'))

    // Not one box of epoch 2 opens with C's per-user key.
    const record = c.store.record
    const boxes = await f()
      .db.selectFrom('chat_epoch_boxes')
      .select(['box'])
      .where('conversation_id', '=', chatOf)
      .where('epoch', '=', 2)
      .execute()
    for (const row of boxes) {
      expect(() =>
        hpkeOpen(
          'epoch',
          record.puks[0].keys.secretKey,
          epochAad({
            conversationId: chatOf,
            epoch: 2,
            recipientUserId: id('C'),
            identityId: record.identity!.id,
            generation: 1
          }),
          row.box
        )
      ).throws()
    }
    try {
      await c.client.chatMessages(chatOf)
      expect.fail('C read the chat after leaving')
    } catch (error) {
      expect((error as HttpError).code).equals('notFound')
    }
    expect(bodies(await b.engine.open(chatOf))).deep.equals([
      'all three',
      'two of us'
    ])
  })

  it('grants the history to a new member by itself, and the chain opens all of it', async function () {
    const a = await device('A')
    const c = await device('C')
    const chatOf = await dm('A', ['B', 'C'])
    await a.engine.sendText(chatOf, 'before Hk')
    await c.client.leaveDm(chatOf)
    await a.engine.sendText(chatOf, 'after C left')
    expect(await epochsOf(chatOf)).length(2)
    await a.client.addDmMembers(chatOf, [id('Hk')])
    const hk = await device('Hk')
    let view = await hk.engine.open(chatOf)
    expect(view.historyLocked).equals(true)
    expect(view.composer).equals('locked')
    expect(statuses(view)).deep.equals(['locked', 'locked'])
    expect(await engineRefusal(hk.engine.sendText(chatOf, 'x'))).equals(
      'freshStartsDisabled'
    )
    expect(
      hk.engine.conversations().find(item => item.id === chatOf)?.locked
    ).equals(true)

    await hint(a, chat(chatOf, 'grant'))
    expect(await openRequests(chatOf, id('Hk'))).deep.equals([
      { filled: true, superseded: false }
    ])
    await hint(hk, chat(chatOf, 'grant'))
    view = hk.engine.view(chatOf)!
    // Granted epoch 2 only, Hk opens epoch 1 through its previous-key box.
    expect(bodies(view)).deep.equals(['before Hk', 'after C left'])
    expect(view.historyLocked).equals(false)
    expect(view.composer).equals('enabled')
    expect(hk.engine.holdsLatest(chatOf)).equals(true)
  })

  it('waits for an approver before granting a reset identity', async function () {
    const a = await device('A')
    const hc = await device('Hc')
    const g1 = await device('G1')
    const chatOf = await dm('A', ['G1'])
    await a.engine.sendText(chatOf, 'before the reset')
    expect(bodies(await g1.engine.open(chatOf))).deep.equals([
      'before the reset'
    ])
    const members = await chatId('Hc', 'Hawks Members')
    const oldNumber = await a.engine.safetyNumber(id('G1'))
    expect(oldNumber).matches(/^[a-z]+(?: [a-z]+){15}$/)
    expect(await g1.engine.safetyNumber(id('A'))).equals(oldNumber)

    // G1 cannot reach the first device and resets from a second one.
    await f().signIn('G1~2', 'G1')
    const again = deviceOn('G1~2', 'G1')
    expect(await again.engine.start()).equals('link')
    await resetIdentity(again.setup, again.store.record)
    expect(await again.engine.start()).equals('ready')
    devices.set('G1', again)
    g1.engine.stop()

    await hint(a, chat(chatOf, 'grant'))
    expect(await openRequests(chatOf, id('G1'))).deep.include({
      filled: false,
      superseded: false
    })
    let view = await again.engine.open(chatOf)
    expect(view.historyLocked).equals(true)
    expect(statuses(view)).deep.equals(['locked'])

    // G1 is never asked to approve G1's own request: the server says so,
    // and the engine would not offer it even if a server claimed otherwise.
    const claims = again.client.chatGrants.bind(again.client)
    const own = (await claims()).filter(asking => asking.userId === id('G1'))
    // (one in the DM, one in Hawks Members)
    expect(own.map(asking => asking.canApprove)).deep.equals([false, false])
    again.client.chatGrants = async () =>
      (await claims()).map(asking => ({ ...asking, canApprove: true }))
    await again.engine.fillGrants()
    expect(
      (await again.client.chatGrants()).some(
        asking => asking.userId === id('G1') && asking.canApprove
      )
    ).equals(true)
    expect(again.engine.approvals()).deep.equals([])
    again.client.chatGrants = claims

    const asked = a.engine.approvals()
    expect(asked.map(approval => approval.conversationId)).deep.equals([chatOf])
    const [approval] = asked
    expect(approval.userId).equals(id('G1'))
    expect(approval.oldSafetyNumber).equals(oldNumber)
    expect(approval.newSafetyNumber).matches(/^[a-z]+(?: [a-z]+){15}$/)
    expect(approval.newSafetyNumber).not.equals(oldNumber)
    expect(await a.engine.safetyNumber(id('G1'))).equals(
      approval.newSafetyNumber
    )
    // In Hawks Members only its moderators approve: the coach, not A.
    await hint(hc, chat(members, 'grant'))
    expect(
      hc.engine.approvals().map(asking => asking.conversationId)
    ).deep.equals([members])

    await a.engine.approve(approval.requestId)
    expect(await engineRefusal(a.engine.approve(approval.requestId))).equals(
      'target'
    )
    await hint(again, chat(chatOf, 'grant'))
    view = again.engine.view(chatOf)!
    expect(bodies(view)).deep.equals(['before the reset'])
    const aView = await a.engine.open(chatOf)
    expect(
      aView.members.find(member => member.userId === id('G1'))
        ?.safetyNumberChanged
    ).equals(true)
    expect(aView.safetyChanges.map(change => change.userId)).deep.equals([
      id('G1')
    ])
  })

  it('breaks the chain when the sole holder leaves, and earlier messages stay locked', async function () {
    const ha = await device('Ha')
    const chatOf = await dm('Ha', ['Hs', 'Es'])
    await ha.engine.sendText(chatOf, 'only Ha holds this')
    expect(await boxedAt(chatOf, 1)).deep.equals([id('Ha')])
    const hs = await device('Hs')
    const es = await device('Es')
    expect(await openRequests(chatOf, id('Hs'))).deep.equals([
      { filled: false, superseded: false }
    ])
    await ha.client.leaveDm(chatOf)

    await hs.engine.refresh()
    const listed = hs.engine.conversations().find(item => item.id === chatOf)
    expect(listed).include({ locked: true, noHolder: true })
    let view = await hs.engine.open(chatOf)
    expect(view.historyLocked).equals(true)
    expect(view.composer).equals('enabled')
    expect(statuses(view)).deep.equals(['locked'])

    await hs.engine.sendText(chatOf, 'still here')
    expect(await epochsOf(chatOf)).deep.equals([
      { epoch: 1, chain_break: false },
      { epoch: 2, chain_break: true }
    ])
    expect(await boxedAt(chatOf, 2)).deep.equals(sorted('Hs', 'Es'))
    expect(await openRequests(chatOf, id('Hs'))).deep.equals([
      { filled: false, superseded: true }
    ])
    view = hs.engine.view(chatOf)!
    expect(view.earlierLost).equals(false)
    expect(statuses(view)).deep.equals(['locked', 'ok'])
    expect(bodies(view)).deep.equals(['', 'still here'])

    view = await es.engine.open(chatOf)
    expect(statuses(view)).deep.equals(['locked', 'ok'])
    expect(view.earlierLost).equals(false)

    // Named by who is left in it, then, once Hs is alone, by who was.
    const titleOf = async (): Promise<string | undefined> =>
      (await hs.engine.refresh()).find(item => item.id === chatOf)?.title
    // As Hs reads them: a name reads per reader, and Es reads their own whole.
    const names = new Map(
      (await hs.client.chatMembers(chatOf)).map(member => [
        member.userId,
        member.shortName
      ])
    )
    const esName = names.get(id('Es')) ?? '?'
    expect(await titleOf()).equals(esName)
    await es.client.leaveDm(chatOf)
    const alone = (await hs.client.chatConversations()).find(
      item => item.id === chatOf
    )
    expect(alone?.memberCount).equals(1)
    expect(
      alone?.people.map(person => [person.userId, person.left])
    ).to.have.deep.members([
      [id('Ha'), true],
      [id('Es'), true]
    ])
    const title = await titleOf()
    expect(title).equals(
      alone?.people.map(person => `${person.shortName} (left)`).join(', ')
    )
    expect(title).contains(`${esName} (left)`)
    expect(hs.engine.view(chatOf)?.conversation.title).equals(title)
  })

  it('opens a merged DM’s history on the survivor’s newly granted device', async function () {
    const survivor = await f().person('Y')
    const closing = await f().person('Y2')
    await f()
      .db.insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: closing,
        team_id: f().seed.teams.hawks,
        role: 'member',
        is_player: false
      })
      .execute()
    await f().drain()
    const a = await device('A')
    const y2 = await device('Y2')
    const chatOf = await dm('A', ['Y2'])
    await a.engine.sendText(chatOf, 'to Y2')
    await y2.engine.open(chatOf)
    await y2.engine.sendText(chatOf, 'from Y2')
    y2.engine.stop()

    await closeInto(f().db, closing, survivor)
    const y = await device('Y')
    let view = await y.engine.open(chatOf)
    expect(statuses(view)).deep.equals(['locked', 'locked'])
    await hint(a, chat(chatOf, 'grant'))
    await hint(y, chat(chatOf, 'grant'))
    view = y.engine.view(chatOf)!
    expect(bodies(view)).deep.equals(['to Y2', 'from Y2'])
    expect(view.messages[1].senderUserId).equals(closing)
    expect(view.messages[1].senderName).equals(undefined)
  })

  it('verifies the membership log, and stops granting and rotating where it breaks', async function () {
    const c = await device('C')
    const g2 = await device('G2')
    await device('Hc')
    const chatOf = await dm('C', ['G2', 'Hc'])
    brokenChat = chatOf
    await c.engine.sendText(chatOf, 'chain intact')
    expect(c.engine.verifiedMembers(chatOf)).deep.equals(
      sorted('C', 'G2', 'Hc')
    )

    // The server rewrites who joined, before G2 ever read the record.
    await f()
      .db.updateTable('chat_membership_log')
      .set({ user_id: id('F') })
      .where('conversation_id', '=', chatOf)
      .where('seq', '=', 2)
      .execute()
    let view = await g2.engine.open(chatOf)
    expect(view.unverified).equals(true)
    expect(view.conversation.unverified).equals(true)
    expect(g2.engine.verifiedMembers(chatOf)).equals(undefined)
    // Reading goes on.
    expect(bodies(view)).deep.equals(['chain intact'])
    // Posting goes on under the current epoch; no epoch is made.
    await f()
      .db.updateTable('chat_conversations')
      .set({ needs_rotation: true })
      .where('id', '=', chatOf)
      .execute()
    const posted = await g2.engine.sendText(chatOf, 'still posting')
    expect(posted?.epoch).equals(1)
    expect(await epochsOf(chatOf)).length(1)
    // Grants stop: a member added now is never filled by G2.
    await c.client.addDmMembers(chatOf, [id('Ha')])
    await device('Ha')
    await hint(g2, chat(chatOf, 'grant'))
    expect(await openRequests(chatOf, id('Ha'))).deep.equals([
      { filled: false, superseded: false }
    ])
    view = g2.engine.view(chatOf)!
    expect(statuses(view)).deep.equals(['ok', 'ok'])

    // A row removed from the middle breaks the chain too.
    const other = await dm('Hc', ['A', 'B'])
    await (await device('Hc')).engine.sendText(other, 'three of us')
    await f()
      .db.deleteFrom('chat_membership_log')
      .where('conversation_id', '=', other)
      .where('seq', '=', 2)
      .execute()
    const b = await device('B')
    expect((await b.engine.open(other)).unverified).equals(true)
    expect(b.engine.verifiedMembers(other)).equals(undefined)
  })

  it('never fills a request from somebody with no verified join, nor boxes them an epoch', async function () {
    const hc = await device('Hc')
    const ek = await device('Ek')
    const chatOf = await dm('Hc', ['Hk'])
    await hc.engine.sendText(chatOf, 'just us')
    // The server slips Ek in with no log row, asking for the history.
    const identity = ek.store.record.identity!
    await f()
      .db.insertInto('chat_members')
      .values({ conversation_id: chatOf, user_id: id('Ek') })
      .execute()
    await f()
      .db.insertInto('chat_grant_requests')
      .values({
        conversation_id: chatOf,
        user_id: id('Ek'),
        identity_id: identity.id,
        generation: 1
      })
      .execute()
    await f()
      .db.updateTable('chat_conversations')
      .set({ needs_rotation: true })
      .where('id', '=', chatOf)
      .execute()
    await hint(hc, chat(chatOf, 'grant'))
    expect(await openRequests(chatOf, id('Ek'))).deep.equals([
      { filled: false, superseded: false }
    ])
    expect(hc.engine.verifiedMembers(chatOf)).deep.equals(sorted('Hc', 'Hk'))
    const posted = await hc.engine.sendText(chatOf, 'no new epoch')
    expect(posted?.epoch).equals(1)
    expect(await epochsOf(chatOf)).length(1)
  })

  it('opens, on a newly granted device, messages signed before a reset and from a member who left', async function () {
    const s = await device('S')
    const k = await device('K')
    const l = await device('L')
    const chatOf = await dm('S', ['K', 'L'])
    await k.engine.open(chatOf)
    await k.engine.sendText(chatOf, 'K before the reset')
    await l.engine.open(chatOf)
    await l.engine.sendText(chatOf, 'L was here')
    await l.client.leaveDm(chatOf)

    await f().signIn('K~2', 'K')
    const kAgain = deviceOn('K~2', 'K')
    expect(await kAgain.engine.start()).equals('link')
    await resetIdentity(kAgain.setup, kAgain.store.record)
    expect(await kAgain.engine.start()).equals('ready')
    devices.set('K', kAgain)
    k.engine.stop()

    await s.client.addDmMembers(chatOf, [id('Ea')])
    const ea = await device('Ea')
    await hint(s, chat(chatOf, 'grant'))
    await hint(ea, chat(chatOf, 'grant'))
    let view = await ea.engine.open(chatOf)
    expect(bodies(view)).deep.equals(['K before the reset', 'L was here'])
    expect(view.messages[0].sentBeforeSafetyNumberChange).equals(true)
    expect(view.messages[1].sentBeforeSafetyNumberChange).equals(false)
    expect(view.messages[1].senderName).equals(undefined)
    expect(view.safetyChanges.map(change => change.userId)).deep.equals([
      id('K')
    ])

    // The next send rotates, leaving out the reset still awaiting approval.
    await s.engine.sendText(chatOf, 'after')
    expect(await boxedAt(chatOf, 2)).deep.equals(sorted('S', 'Ea'))
    await hint(ea, chat(chatOf, 'message'))
    view = ea.engine.view(chatOf)!
    expect(bodies(view)).deep.equals([
      'K before the reset',
      'L was here',
      'after'
    ])
  })

  it('takes a per-user key made on another of the person’s devices', async function () {
    const d = await device('D')
    const ec = await device('Ec')
    // D links two more devices; the second removes the third.
    const linked: Device[] = []
    for (const who of ['D~2', 'D~3']) {
      await f().signIn(who, 'D')
      const more = deviceOn(who, 'D')
      const asking = await ensureEnrolled(more.setup)
      const started = await startLink(more.setup, asking.record)
      const [pending] = (await d.client.chatLinks()).filter(
        link => link.id === started.link.id
      )
      await approveLink(d.setup, d.store.record, pending)
      expect((await pollLink(more.setup, started.record)).state).equals(
        'installed'
      )
      linked.push(more)
    }
    const [two, three] = linked
    const threeId = three.store.record.deviceId
    const moved = await revokeOtherDevice(two.setup, two.store.record, threeId)
    expect(moved.puks.map(puk => puk.generation)).deep.equals([1, 2])
    expect(d.store.record.puks.map(puk => puk.generation)).deep.equals([1])

    const chatOf = await dm('Ec', ['D'])
    await ec.engine.sendText(chatOf, 'to your newest key')
    const boxes = await f()
      .db.selectFrom('chat_epoch_boxes')
      .select(['generation'])
      .where('conversation_id', '=', chatOf)
      .where('user_id', '=', id('D'))
      .execute()
    expect(boxes.map(row => row.generation)).deep.equals([2])
    expect(bodies(await d.engine.open(chatOf))).deep.equals([
      'to your newest key'
    ])
    expect(d.store.record.puks.map(puk => puk.generation)).deep.equals([1, 2])
  })

  {
    type MessagePage = NonNullable<
      Parameters<TeamStationClient['chatMessages']>[1]
    >
    interface Gate {
      began: Promise<void>
      entered: () => void
      wait: Promise<void>
      release: () => void
    }
    const gate = (): Gate => {
      let entered!: () => void
      let release!: () => void
      return {
        began: new Promise<void>(resolve => {
          entered = resolve
        }),
        get entered() {
          return entered
        },
        wait: new Promise<void>(resolve => {
          release = resolve
        }),
        get release() {
          return release
        }
      }
    }

    async function reached(point: Promise<void>): Promise<void> {
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([
          point,
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => {
              reject(
                new Error('Expected controlled message request did not arrive')
              )
            }, 10000)
          })
        ])
      } finally {
        if (timer != null) clearTimeout(timer)
      }
    }

    /** The wire payload remains real. Hooks delay delivery or refuse a read. */
    class SnapshotClient extends TeamStationClient {
      readonly queries: Array<{ id: string; page: MessagePage }> = []
      readonly marked: Array<Parameters<TeamStationClient['markChatRead']>> = []
      readRequests = 0
      afterReads?: (conversationId: string) => Promise<void>
      beforeMessages?: (id: string, page: MessagePage) => Promise<void>
      afterMessages?: (
        id: string,
        page: MessagePage,
        payload: ChatMessage[]
      ) => Promise<void>

      listSnapshot?: (
        rows: Awaited<ReturnType<TeamStationClient['chatConversations']>>
      ) => Awaited<ReturnType<TeamStationClient['chatConversations']>>

      async chatConversations(): ReturnType<
        TeamStationClient['chatConversations']
      > {
        const real = await super.chatConversations()
        return this.listSnapshot?.(real) ?? real
      }

      messagesError?: (id: string, error: unknown) => Promise<void>
      beforePins?: (id: string) => Promise<void>
      pinsError?: (id: string, error: unknown) => Promise<void>

      async chatPins(
        conversationId: string
      ): ReturnType<TeamStationClient['chatPins']> {
        try {
          await this.beforePins?.(conversationId)
          return await super.chatPins(conversationId)
        } catch (error) {
          await this.pinsError?.(conversationId, error)
          throw error
        }
      }

      async chatMessages(
        conversationId: string,
        page: MessagePage = {}
      ): Promise<ChatMessage[]> {
        this.queries.push({ id: conversationId, page: { ...page } })
        try {
          await this.beforeMessages?.(conversationId, page)
          const real = await super.chatMessages(conversationId, page)
          await this.afterMessages?.(conversationId, page, real)
          return real
        } catch (error) {
          await this.messagesError?.(conversationId, error)
          throw error
        }
      }

      async markChatRead(
        ...args: Parameters<TeamStationClient['markChatRead']>
      ): ReturnType<TeamStationClient['markChatRead']> {
        this.marked.push(args)
        return await super.markChatRead(...args)
      }

      async chatReads(
        ...args: Parameters<TeamStationClient['chatReads']>
      ): ReturnType<TeamStationClient['chatReads']> {
        this.readRequests += 1
        const reads = await super.chatReads(...args)
        await this.afterReads?.(args[0])
        return reads
      }

      /** Test observation bypasses the app-request counter, never authorization. */
      async observeRead(conversationId: string): Promise<number> {
        return (
          (await super.chatReads(conversationId)).find(
            read => read.userId === id('B')
          )?.seq ?? 0
        )
      }
    }

    /** Three members deliberately avoid one-to-one reuse by createDm. */
    async function freshRoom(): Promise<string> {
      for (const key of ['A', 'B', 'C']) await device(key)
      const room = await dm('A', ['B', 'C'])
      const summary = (
        await (await device('A')).client.chatConversations()
      ).find(row => row.id === room)
      expect(summary?.lastSeq, 'new disposable room').equals(0)
      expect(summary?.memberCount).equals(3)
      return room
    }

    async function observer(trackGroupMentions = false): Promise<{
      viewer: Device
      client: SnapshotClient
      events: ChatEngineEvent[]
    }> {
      const b = await device('B')
      const client = new SnapshotClient({
        baseUrl: f().api,
        token: f().tokenOf('B')
      })
      const viewer = deviceOn('B', 'B', {
        store: b.store.copy(),
        client,
        trackGroupMentions
      })
      const events: ChatEngineEvent[] = []
      expect(await viewer.engine.start()).equals('ready')
      await viewer.engine.idle()
      viewer.engine.subscribe(event => events.push(event))
      return { viewer, client, events }
    }

    it('searches older cached pages in an inactive chat and learns its edits and deletions without opening it', async function () {
      const author = await device('A')
      await device('B')
      const room = await dm('A', ['B'])
      const tag = 'Blaze practice'
      const remoteOnly = (await author.engine.sendText(
        room,
        tag + ' only on server'
      ))!
      for (let n = 0; n < 6; n++)
        await author.engine.sendText(room, 'Glove ' + n)
      const older = (await author.engine.sendText(room, tag + ' early'))!
      for (let n = 0; n < 12; n++)
        await author.engine.sendText(room, 'Lineup ' + n)
      const latest = (await author.engine.sendText(room, tag + ' late'))!
      const { viewer, client } = await observer(true)
      try {
        let snapshot = await viewer.engine.open(room)
        while (
          !snapshot.messages.some(post => post.id === older.id) &&
          snapshot.hasEarlier
        )
          snapshot = await viewer.engine.loadEarlier(room)
        expect(snapshot.messages.some(post => post.id === older.id)).to.equal(
          true
        )
        expect(
          snapshot.messages.some(post => post.id === remoteOnly.id)
        ).to.equal(false)
        viewer.engine.close(room)
        const ids = (query: string): string[] =>
          searchCachedChats(
            viewer.engine.chatSearchSource().conversations,
            query
          ).flatMap(hit => (hit.kind === 'message' ? [hit.messageId] : []))
        const reads = client.queries.length
        const cursor = client.marked.length
        expect(ids(tag)).to.have.members([older.id, latest.id])
        expect(ids('only on server')).to.deep.equal([])
        expect(client.queries.length).to.equal(reads)
        await author.engine.edit(room, older.id, 'Rescheduled warmup')
        await hint(viewer, chat(room, 'message'))
        expect(ids(tag)).to.deep.equal([latest.id])
        expect(ids('rescheduled')).to.deep.equal([older.id])
        await author.engine.deleteMessage(room, older.id)
        viewer.socket.emit(chat(room, 'message'))
        expect(ids('rescheduled')).to.deep.equal([])
        await viewer.engine.idle()
        expect(ids('rescheduled')).to.deep.equal([])
        expect(ids(tag)).to.deep.equal([latest.id])
        expect(client.marked.length).to.equal(cursor)
      } finally {
        viewer.engine.stop()
      }
    })

    it('captures a fresh synchronized attention boundary before a queued read acknowledgement and keeps manual-unread revisions independent', async function () {
      const room = await freshRoom()
      const sender = await device('A')
      await sender.engine.open(room)
      const first = (await sender.engine.sendText(
        room,
        'First attention original'
      ))!
      const { viewer, client } = await observer()
      try {
        expect(viewer.engine.view(room)!.readsReady).equals(false)
        expect(viewer.engine.view(room)!.ownReadSeq).equals(undefined)
        const delayed = gate()
        client.afterReads = async conversationId => {
          if (conversationId !== room) return
          delayed.entered()
          await delayed.wait
        }
        const opening = viewer.engine.open(room)
        await reached(delayed.began)
        expect(viewer.engine.view(room)!.readsReady).equals(false)
        expect(client.marked).length(0)
        const queued = viewer.engine.markRead(room)
        delayed.release()
        const snapshot = await opening
        await queued
        expect(snapshot.readsReady).equals(true)
        expect(
          snapshot.ownReadSeq,
          'A synchronized absent own read is a valid zero'
        ).equals(0)
        expect(viewer.engine.view(room)!.ownReadSeq).equals(first.seq)
        client.afterReads = undefined
        const second = (await sender.engine.sendText(
          room,
          'Later incoming text'
        ))!
        // A cursor moved by another device before a new visit must be fresh.
        await client.markChatRead(room, second.seq)
        expect(
          viewer.engine.view(room)!.ownReadSeq,
          'The cached cursor is still older'
        ).equals(first.seq)
        const fresh = await viewer.engine.open(room)
        expect(fresh.ownReadSeq).equals(second.seq)
        await viewer.engine.setPreferences(room, { manualUnread: true })
        const revision =
          viewer.engine.view(room)!.conversation.preferences!
            .manualUnreadRevision
        await viewer.engine.markRead(room, revision - 1)
        expect(
          viewer.engine.view(room)!.conversation.preferences!.manualUnread
        ).equals(true)
        await viewer.engine.markRead(room, revision)
        expect(
          viewer.engine.view(room)!.conversation.preferences!.manualUnread
        ).equals(false)
        expect(snapshot.ownReadSeq, 'The old snapshot is immutable').equals(0)
      } finally {
        viewer.engine.stop()
      }
    })

    const messageHint = (
      conversationId: string,
      seq: number
    ): ChatSocketEvent => ({
      type: 'chat',
      conversationId,
      kind: 'message',
      seq,
      at: new Date().toISOString()
    })
    const alerts = (
      events: ChatEngineEvent[],
      conversationId: string
    ): number =>
      events.filter(
        event =>
          event.type === 'messageAlert' &&
          event.conversationId === conversationId
      ).length

    /** A preview may populate its view; a read hint must still not activate it. */
    async function listOnly(
      viewer: Device,
      client: SnapshotClient,
      before: Map<string, number>
    ): Promise<void> {
      const appReads = client.readRequests
      for (const [conversationId, seq] of before) {
        expect(
          await client.observeRead(conversationId),
          'receiver read cursor'
        ).equals(seq)
        viewer.socket.emit(chat(conversationId, 'read'))
      }
      await viewer.engine.idle()
      expect(
        client.readRequests,
        'list-only reads do not subscribe an active conversation'
      ).equals(appReads)
      expect(client.marked, 'list-only work must never mark read').deep.equals(
        []
      )
    }

    for (const mutation of ['post', 'edit', 'delete'] as const)
      it(`review2: does not certify an old encrypted preview snapshot after a concurrent ${mutation}`, async function () {
        const a = await device('A')
        await device('B')
        const room = await freshRoom()
        const first = (await a.engine.sendText(room, 'Original preview'))!
        const { viewer, client } = await observer()
        const held = gate()
        let waiting = true
        try {
          const before = new Map([[room, await client.observeRead(room)]])
          await viewer.engine.loadPreview(room)
          expect(
            viewer.engine.conversations().find(row => row.id === room)?.preview
          ).equals('Original preview')
          await a.engine.react(room, first.id, '👍')
          await viewer.engine.refresh()
          client.afterMessages = async (id, _page, payload) => {
            if (id !== room || !waiting) return
            waiting = false
            expect(
              payload.some(envelope => envelope.kind === 'reaction')
            ).equals(true)
            held.entered()
            await held.wait
          }
          const stale = viewer.engine.loadPreview(room)
          await reached(held.began)
          let latestId = first.id
          if (mutation === 'post')
            latestId = (await a.engine.sendText(room, 'Current preview'))!.id
          if (mutation === 'edit')
            await a.engine.edit(room, first.id, 'Current edited preview')
          if (mutation === 'delete')
            await a.engine.deleteMessage(room, first.id)
          const latest = (await client.chatConversations()).find(
            row => row.id === room
          )!
          await viewer.engine.refresh()
          held.release()
          await stale
          client.afterMessages = undefined
          await viewer.engine.loadPreview(room)
          const displayed = viewer.engine
            .view(room)!
            .messages.find(message => message.id === latestId)!
          expect(
            displayed,
            'the current target must actually be loaded'
          ).not.equals(undefined)
          expect(displayed.status).equals(
            mutation === 'delete' ? 'removed' : 'ok'
          )
          expect(displayed.body).equals(
            mutation === 'delete'
              ? ''
              : mutation === 'edit'
                ? 'Current edited preview'
                : 'Current preview'
          )
          expect(
            viewer.engine.conversations().find(row => row.id === room)?.preview
          ).equals(mutation === 'delete' ? 'Message deleted' : displayed.body)
          expect(viewer.engine.view(room)!.conversation.lastSeq).equals(
            latest.lastSeq
          )
          const reads = client.queries.length
          await viewer.engine.loadPreview(room)
          expect(client.queries).length(reads)
          await listOnly(viewer, client, before)
        } finally {
          held.release()
          viewer.engine.stop()
        }
      })

    it('recovers a worker-observed mention rank after a transient storage failure and deletion', async function () {
      const room = await freshRoom()
      const sender = await device('A')
      const reader = await device('B')
      const indexedDB = new IDBFactory()
      const workerStore = webKeyStore({ indexedDB })
      await workerStore.save(reader.store.record)
      const mention = (await sender.engine.sendText(room, 'Practice update', {
        mentions: [id('B')]
      }))!
      const push = {
        t: 'chat' as const,
        u: id('B'),
        c: room,
        dm: true,
        multiPersonDm: true as const,
        seq: mention.seq,
        from: 'Sender',
        title: null,
        url: 'teamstation://chat/' + room
      }
      const storage = browserDeps(reader.client.baseUrl, workerStore)
      let attempts = 0
      const deps = {
        ...storage,
        rememberMention: async (
          ...args: Parameters<typeof storage.rememberMention>
        ) => {
          if (++attempts === 1) throw new Error('Temporary storage failure')
          await storage.rememberMention(...args)
        },
        signedIn: async () => (await reader.client.whoAmI())?.id ?? null,
        client: reader.client
      }
      expect((await notificationOf(push, deps))?.body).equals('Practice update')
      expect(attempts).equals(2)
      await sender.engine.deleteMessage(room, mention.id)
      const cleared = (await reader.client.chatMessages(room)).find(
        post => post.id === mention.id
      )
      expect(cleared?.ciphertext).equals('')
      const reopened = new ChatEngine({
        ...reader.setup,
        client: reader.client,
        store: webKeyStore({ indexedDB }),
        trackGroupMentions: true
      })
      try {
        expect(await reopened.start()).equals('ready')
        await reopened.idle()
        expect(
          reopened.conversations().find(chat => chat.id === room)?.lastMentionAt
        ).equals(mention.sentAt)
      } finally {
        reopened.stop()
        await reopened.idle()
      }
    })

    it('keeps one alert and the newer preview when a web ranking scan finishes late', async function () {
      const room = await freshRoom()
      const sender = await device('A')
      const { viewer, client, events } = await observer(true)
      const initialTime = f().now
      const first = gate()
      const alerted = gate()
      let held = false
      viewer.engine.subscribe(event => {
        if (event.type === 'messageAlert' && event.conversationId === room)
          alerted.entered()
      })
      try {
        const before = await client.observeRead(room)
        const mention = (await sender.engine.sendText(room, 'Lineup?', {
          mentions: [id('B')]
        }))!
        client.afterMessages = async (id, page) => {
          if (
            id !== room ||
            page.after !== 0 ||
            page.before !== mention.seq + 1 ||
            held
          )
            return
          held = true
          first.entered()
          await first.wait
        }
        await viewer.engine.refresh()
        await reached(first.began)
        f().now = new Date(initialTime.getTime() + 1000)
        const later = (await sender.engine.sendText(room, 'Newer preview'))!
        viewer.socket.emit(messageHint(room, later.seq))
        viewer.socket.emit(messageHint(room, later.seq))
        await reached(alerted.began)
        await viewer.engine.loadPreview(room)
        const chat = (): ReturnType<ChatEngine['conversations']>[number] =>
          viewer.engine.conversations().find(item => item.id === room)!
        expect(chat().preview).equals('Newer preview')
        first.release()
        await viewer.engine.idle()
        expect(chat()).includes({
          preview: 'Newer preview',
          lastMentionAt: mention.sentAt,
          lastPostId: later.id
        })
        expect(alerts(events, room)).equals(1)
        expect(await client.observeRead(room)).equals(before)
      } finally {
        first.release()
        f().now = initialTime
        viewer.engine.stop()
      }
    })

    it('review2: releases a busy preview at a synchronized revision and retries it without extending reads to a continuing tail', async function () {
      const a = await device('A')
      await device('B')
      const room = await freshRoom()
      const first = (await a.engine.sendText(room, 'Original bounded preview'))!
      const { viewer, client } = await observer()
      try {
        const before = new Map([[room, await client.observeRead(room)]])
        await viewer.engine.loadPreview(room)
        await a.engine.react(room, first.id, '👍')
        await viewer.engine.refresh()
        const start = client.queries.length
        let updates = 0
        let lastId = first.id
        client.afterMessages = async id => {
          if (id !== room || updates >= 6) return
          updates += 1
          lastId = (await a.engine.sendText(
            room,
            `New bounded preview ${updates}`
          ))!.id
          await viewer.engine.refresh()
        }
        await viewer.engine.loadPreview(room)
        // Each pass captured one incremental envelope; continuous metadata did
        // not extend the two snapshot reads or hold this conversation queue.
        expect(updates).equals(2)
        const queries = client.queries
          .slice(start)
          .filter(query => query.id === room)
        expect(queries).length(2)
        expect(queries.map(query => query.page.before)).deep.equals([3, 4])
        expect(
          viewer.engine
            .view(room)!
            .messages.some(message => message.id === lastId)
        ).equals(false)
        client.afterMessages = undefined
        await viewer.engine.loadPreview(room)
        expect(
          viewer.engine
            .view(room)!
            .messages.find(message => message.id === lastId)?.body
        ).equals('New bounded preview 2')

        // The same bounded path still locates the latest post behind reaction
        // pages. Existing U12 cases separately retain ordinary uncapped paging.
        const older = await freshRoom()
        const target = (await a.engine.sendText(
          older,
          'Post behind reactions'
        ))!
        for (let at = 0; at < 7; at += 1)
          await a.engine.react(older, target.id, '👍', at % 2 === 1)
        await viewer.engine.refresh()
        before.set(older, await client.observeRead(older))
        await viewer.engine.loadPreview(older)
        expect(
          viewer.engine.conversations().find(row => row.id === older)?.preview
        ).equals('Post behind reactions')
        expect(
          viewer.engine
            .view(older)!
            .messages.find(message => message.id === target.id)?.status
        ).equals('ok')
        await listOnly(viewer, client, before)
      } finally {
        viewer.engine.stop()
      }
    })

    it('review2: announces a real received post when deletion of an older unread post leaves the unread count unchanged', async function () {
      const a = await device('A')
      const b = await device('B')
      const room = await freshRoom()
      const older = (await a.engine.sendText(room, 'Older unread post'))!
      const { viewer, client, events } = await observer()
      try {
        const before = new Map([[room, await client.observeRead(room)]])
        expect(
          viewer.engine.conversations().find(row => row.id === room)?.unread
        ).equals(1)
        const arrived = (await a.engine.sendText(room, 'New received post'))!
        await a.engine.deleteMessage(room, older.id)
        const deletion = (
          await a.client.chatMessages(room, { after: arrived.seq })
        )[0]
        expect(deletion.kind).equals('delete')
        expect(
          (await client.chatConversations()).find(row => row.id === room)
            ?.unread
        ).equals(1)
        for (const seq of [arrived.seq, deletion.seq])
          viewer.socket.emit(messageHint(room, seq))
        await viewer.engine.idle()
        expect(alerts(events, room)).equals(1)
        expect(
          viewer.engine.view(room)!.messages,
          'classification does not activate or decrypt the room'
        ).deep.equals([])
        for (const seq of [arrived.seq, deletion.seq])
          viewer.socket.emit(messageHint(room, seq))
        await viewer.engine.idle()
        expect(alerts(events, room)).equals(1)
        await viewer.engine.setPreferences(room, { muted: true })
        const quiet = (await a.engine.sendText(room, 'Muted received post'))!
        await hint(viewer, messageHint(room, quiet.seq))
        await viewer.engine.setPreferences(room, { muted: false })
        const own = (await b.engine.sendText(room, 'Own post'))!
        await hint(viewer, messageHint(room, own.seq))
        expect(alerts(events, room)).equals(1)
        await listOnly(viewer, client, before)
      } finally {
        viewer.engine.stop()
      }
    })

    it('review2: keeps the valid list and another room current when one encrypted-candidate read fails, then recovers that candidate once', async function () {
      const a = await device('A')
      await device('B')
      const rooms = [await freshRoom(), await freshRoom()]
      const { viewer, client, events } = await observer()
      let failed = false
      try {
        const before = new Map(
          await Promise.all(
            rooms.map(
              async room => [room, await client.observeRead(room)] as const
            )
          )
        )
        const posts = await Promise.all(
          rooms.map(
            async room => (await a.engine.sendText(room, 'Received candidate'))!
          )
        )
        client.beforeMessages = async id => {
          if (id === rooms[0] && !failed) {
            failed = true
            throw new HttpError(
              'unavailable',
              'Controlled candidate read failure'
            )
          }
        }
        for (let at = 0; at < rooms.length; at += 1)
          viewer.socket.emit(messageHint(rooms[at], posts[at].seq))
        await viewer.engine.idle()
        expect(events.filter(event => event.type === 'error')).length(1)
        expect(
          events.filter(event => event.type === 'conversations').length
        ).greaterThan(0)
        for (const room of rooms)
          expect(
            viewer.engine.conversations().some(row => row.id === room)
          ).equals(true)
        expect(alerts(events, rooms[0])).equals(0)
        expect(alerts(events, rooms[1])).equals(1)
        await a.engine.react(rooms[0], posts[0].id, '👍')
        const reaction = (
          await a.client.chatMessages(rooms[0], { after: posts[0].seq })
        )[0]
        await hint(viewer, messageHint(rooms[0], reaction.seq))
        expect(events.filter(event => event.type === 'error')).length(1)
        expect(alerts(events, rooms[0])).equals(1)
        expect(alerts(events, rooms[1])).equals(1)
        await listOnly(viewer, client, before)
      } finally {
        viewer.engine.stop()
      }
    })

    it('review2: recovers an interrupted multi-page encrypted hint burst without repeating the already-classified post', async function () {
      const a = await device('A')
      await device('B')
      const room = await freshRoom()
      const { viewer, client, events } = await observer()
      try {
        const before = new Map([[room, await client.observeRead(room)]])
        const posted = (await a.engine.sendText(room, 'Burst original'))!
        for (let at = 0; at < 7; at += 1) {
          if (at === 2) await a.engine.edit(room, posted.id, 'Burst edited')
          else await a.engine.react(room, posted.id, '👍', at % 2 === 1)
        }
        const envelopes = await a.client.chatMessages(room, { after: 0 })
        expect(envelopes).length(8)
        let calls = 0
        client.beforeMessages = async id => {
          if (id === room && ++calls === 2)
            throw new HttpError('unavailable', 'Controlled later-page failure')
        }
        for (const envelope of envelopes)
          viewer.socket.emit(messageHint(room, envelope.seq))
        await viewer.engine.idle()
        expect(alerts(events, room)).equals(1)
        expect(events.filter(event => event.type === 'error')).length(1)
        const interrupted = client.queries.filter(query => query.id === room)
        expect(interrupted.map(query => query.page.after)).deep.equals([0, 3])
        await hint(viewer, messageHint(room, envelopes.at(-1)!.seq))
        expect(
          client.queries
            .filter(query => query.id === room)
            .map(query => query.page.after)
        ).deep.equals([0, 3, 3, 6])
        expect(alerts(events, room)).equals(1)
        expect(events.filter(event => event.type === 'error')).length(1)
        await listOnly(viewer, client, before)
      } finally {
        viewer.engine.stop()
      }
    })

    it('review2: retains a later real post hint absent from an older captured payload until the next candidate read classifies it', async function () {
      const a = await device('A')
      await device('B')
      const room = await freshRoom()
      const { viewer, client, events } = await observer()
      const first = gate()
      const later = gate()
      try {
        const before = new Map([[room, await client.observeRead(room)]])
        const posted = (await a.engine.sendText(
          room,
          'First received snapshot'
        ))!
        client.afterMessages = async (id, page) => {
          if (id !== room) return
          if (page.after === 0) {
            first.entered()
            await first.wait
          } else if (page.after === posted.seq) {
            later.entered()
            await later.wait
          }
        }
        viewer.socket.emit(messageHint(room, posted.seq))
        await reached(first.began)
        const next = (await a.engine.sendText(room, 'Later received snapshot'))!
        viewer.socket.emit(messageHint(room, next.seq))
        first.release()
        await reached(later.began)
        expect(alerts(events, room)).equals(1)
        later.release()
        await viewer.engine.idle()
        expect(alerts(events, room)).equals(2)
        await hint(viewer, messageHint(room, next.seq))
        expect(alerts(events, room)).equals(2)
        await listOnly(viewer, client, before)
      } finally {
        first.release()
        later.release()
        viewer.engine.stop()
      }
    })

    for (const rejoin of [false, true])
      it(`review2: ${rejoin ? 'preserves a legally rejoined replacement after' : 'removes only the revoked room on'} a real late membership404`, async function () {
        const a = await device('A')
        await device('B')
        await device('C')
        const room = await freshRoom()
        const { viewer, client, events } = await observer()
        const beforeRequest = gate()
        const failedResponse = gate()
        let once = true
        try {
          const cursorBefore = await client.observeRead(room)
          const posted = (await a.engine.sendText(
            room,
            'Before membership removal'
          ))!
          client.beforeMessages = async id => {
            if (id === room && once) {
              once = false
              beforeRequest.entered()
              await beforeRequest.wait
            }
          }
          client.messagesError = async (id, error) => {
            if (
              id === room &&
              rejoin &&
              error instanceof HttpError &&
              error.code === 'notFound'
            ) {
              failedResponse.entered()
              await failedResponse.wait
            }
          }
          viewer.socket.emit(messageHint(room, posted.seq))
          await reached(beforeRequest.began)
          await client.leaveDm(room)
          beforeRequest.release()
          if (rejoin) {
            await reached(failedResponse.began)
            await viewer.engine.refresh()
            expect(viewer.engine.view(room)).equals(undefined)
            expect(await a.client.addDmMembers(room, [id('B')])).deep.equals([
              id('B')
            ])
            await viewer.engine.refresh()
            expect(viewer.engine.view(room)!.messages).deep.equals([])
            const current = (await a.engine.sendText(
              room,
              'After legal rejoin'
            ))!
            viewer.socket.emit(messageHint(room, current.seq))
            failedResponse.release()
            await viewer.engine.idle()
            expect(
              viewer.engine.conversations().some(row => row.id === room)
            ).equals(true)
            expect(alerts(events, room)).equals(1)
            await viewer.engine.loadPreview(room)
            expect(
              viewer.engine
                .view(room)!
                .messages.find(message => message.id === current.id)?.body
            ).equals('After legal rejoin')
            await listOnly(viewer, client, new Map([[room, cursorBefore]]))
          } else {
            await viewer.engine.idle()
            expect(
              viewer.engine.conversations().some(row => row.id === room)
            ).equals(false)
            expect(viewer.engine.view(room)).equals(undefined)
            expect(alerts(events, room)).equals(0)
            expect(client.marked).deep.equals([])
            expect(client.readRequests).equals(0)
            // Normal current members observe the retained/revoked cursor. No
            // private SQL or permission bypass is needed by the observer.
            const retained =
              (await a.client.chatReads(room)).find(
                read => read.userId === id('B')
              )?.seq ?? 0
            expect(retained).equals(cursorBefore)
            // Do not leave a disposable A/C pair for later one-to-one tests.
            await a.client.leaveDm(room)
          }
          expect(events.filter(event => event.type === 'error')).deep.equals([])
        } finally {
          beforeRequest.release()
          failedResponse.release()
          viewer.engine.stop()
        }
      })

    for (const rejoin of [false, true])
      it(`review3: ${rejoin ? 'preserves a rejoined active replacement after' : 'purges a revoked active view on'} real pinsGET membership loss`, async function () {
        const a = await device('A')
        const room = await freshRoom()
        const other = await freshRoom()
        const { viewer, client, events } = await observer()
        const beforeRequest = gate()
        const failedResponse = gate()
        let once = true
        try {
          const original = (await a.engine.sendText(
            room,
            'Pinned before removal'
          ))!
          const unaffected = (await a.engine.sendText(
            other,
            'Unaffected room'
          ))!
          await viewer.engine.open(room)
          await viewer.engine.pinMessage(room, original.id, true)
          await viewer.engine.open(other)
          viewer.engine.close(other)
          expect(
            (viewer.engine.view(room)!.pins ?? []).map(pin => pin.messageId)
          ).deep.equals([original.id])
          const cursorBefore = await client.observeRead(room)
          const otherBefore = viewer.engine.view(other)
          const readsBefore = client.readRequests
          client.beforePins = async id => {
            if (id !== room || !once) return
            once = false
            beforeRequest.entered()
            await beforeRequest.wait
          }
          client.pinsError = async (id, error) => {
            if (
              id === room &&
              rejoin &&
              error instanceof HttpError &&
              error.code === 'notFound'
            ) {
              failedResponse.entered()
              await failedResponse.wait
            }
          }
          const refresh = viewer.engine.refresh()
          await reached(beforeRequest.began)
          await client.leaveDm(room)
          beforeRequest.release()
          if (rejoin) {
            await reached(failedResponse.began)
            viewer.engine.close(room)
            await viewer.engine.refresh()
            expect(viewer.engine.view(room)).equals(undefined)
            expect(await a.client.addDmMembers(room, [id('B')])).deep.equals([
              id('B')
            ])
            await viewer.engine.refresh()
            const current = (await a.engine.sendText(
              room,
              'Current rejoined view'
            ))!
            const reopened = viewer.engine.open(room)
            failedResponse.release()
            await refresh
            await reopened
            expect(
              viewer.engine.conversations().some(row => row.id === room)
            ).equals(true)
            expect(
              viewer.engine
                .view(room)!
                .messages.find(message => message.id === current.id)?.body
            ).equals('Current rejoined view')
            // Open was already queued when the obsolete denial arrived. It
            // must retain its active subscription, not just its cached rows.
            const afterOpen = client.readRequests
            await hint(viewer, chat(room, 'read'))
            expect(client.readRequests).equals(afterOpen + 1)
            await viewer.engine.pinMessage(room, current.id, true)
            expect(
              viewer.engine
                .view(room)!
                .pins?.some(pin => pin.messageId === current.id)
            ).equals(true)
          } else {
            await refresh
            expect(
              viewer.engine.conversations().some(row => row.id === room)
            ).equals(false)
            expect(viewer.engine.view(room)).equals(undefined)
            await hint(viewer, chat(room, 'read'))
            expect(client.readRequests).equals(readsBefore)
            const retained =
              (await a.client.chatReads(room)).find(
                read => read.userId === id('B')
              )?.seq ?? 0
            expect(retained).equals(cursorBefore)
            // Avoid leaving an A/C one-to-one room for legacy reuse tests.
            await a.client.leaveDm(room)
          }
          expect(
            viewer.engine
              .view(other)!
              .messages.find(message => message.id === unaffected.id)?.body
          ).equals('Unaffected room')
          expect(viewer.engine.view(other)?.conversation.id).equals(
            otherBefore?.conversation.id
          )
          expect(client.marked).deep.equals([])
          expect(events.filter(event => event.type === 'error')).deep.equals([])
        } finally {
          beforeRequest.release()
          failedResponse.release()
          viewer.engine.stop()
        }
      })

    it('qa4: resolves a newer advertised encrypted post when the list event revision lags, without activating or reading', async function () {
      const a = await device('A')
      const room = await freshRoom()
      let latest: { id: string; body: string } | undefined
      for (let seq = 1; seq <= 8; seq += 1)
        latest = (await a.engine.sendText(
          room,
          `Advertised encrypted post ${seq}`
        ))!
      for (const lag of [7, 0]) {
        const { viewer, client } = await observer()
        try {
          const cursor = await client.observeRead(room)
          client.listSnapshot = rows =>
            rows.map(row => (row.id === room ? { ...row, lastSeq: lag } : row))
          await viewer.engine.refresh()
          expect(
            viewer.engine.conversations().find(row => row.id === room)
              ?.lastPostSeq
          ).equals(8)
          const start = client.queries.length
          await viewer.engine.loadPreview(room, false)
          expect(
            viewer.engine
              .view(room)!
              .messages.find(row => row.id === latest!.id)?.body
          ).equals(latest!.body)
          expect(
            viewer.engine.conversations().find(row => row.id === room)?.preview
          ).equals(latest!.body)
          expect(
            client.queries
              .slice(start)
              .filter(query => query.id === room)
              .every(query => query.page.before === 9)
          ).equals(true)
          const cached = client.queries.length
          await viewer.engine.loadPreview(room, false)
          expect(client.queries.length).equals(cached)
          await listOnly(viewer, client, new Map([[room, cursor]]))
        } finally {
          viewer.engine.stop()
        }
      }
    })

    it('qa4: invalidates an advertised post identity at the same bounded revision and leaves an unresolved target explicitly retryable', async function () {
      const a = await device('A')
      const room = await freshRoom()
      const first = (await a.engine.sendText(
        room,
        'First advertised encrypted post'
      ))!
      const latest = (await a.engine.sendText(
        room,
        'Latest advertised encrypted post'
      ))!
      await a.engine.react(room, first.id, '👍')
      const { viewer, client } = await observer()
      let advertised = first.id
      try {
        const cursor = await client.observeRead(room)
        client.listSnapshot = rows =>
          rows.map(row =>
            row.id === room
              ? {
                  ...row,
                  lastPostId: advertised,
                  lastPostSeq: advertised === first.id ? 1 : 2
                }
              : row
          )
        await viewer.engine.refresh()
        await viewer.engine.loadPreview(room, false)
        expect(
          viewer.engine.conversations().find(row => row.id === room)?.preview
        ).equals(latest.body)
        advertised = latest.id
        await viewer.engine.refresh()
        const before = client.queries.length
        await viewer.engine.loadPreview(room, false)
        expect(client.queries.length).greaterThan(before)
        expect(
          viewer.engine.conversations().find(row => row.id === room)?.preview
        ).equals(latest.body)
        const withheld = (await a.engine.sendText(
          room,
          'Recovered advertised target'
        ))!
        advertised = withheld.id
        client.listSnapshot = undefined
        await viewer.engine.refresh()
        client.afterMessages = async (id, _page, payload) => {
          if (id === room)
            payload.splice(
              0,
              payload.length,
              ...payload.filter(row => row.id !== withheld.id)
            )
        }
        let rejected: unknown
        try {
          await viewer.engine.loadPreview(room, false)
        } catch (error) {
          rejected = error
        }
        expect(rejected).instanceOf(ChatEngineError)
        expect((rejected as ChatEngineError).code).equals('target')
        expect(
          viewer.engine.conversations().find(row => row.id === room)
            ?.previewFailed
        ).equals(true)
        const quiet = client.queries.length
        await viewer.engine.loadPreview(room, false)
        expect(client.queries.length).equals(quiet)
        client.afterMessages = undefined
        await viewer.engine.loadPreview(room, true)
        expect(
          viewer.engine.view(room)!.messages.find(row => row.id === withheld.id)
            ?.body
        ).equals(withheld.body)
        expect(
          viewer.engine.conversations().find(row => row.id === room)
            ?.previewFailed
        ).equals(false)
        await listOnly(viewer, client, new Map([[room, cursor]]))
      } finally {
        viewer.engine.stop()
      }
    })

    it('review4: exposes one quiet preview failure and explicitly retries real encrypted content without activation or reading', async function () {
      const a = await device('A')
      const room = await freshRoom()
      await a.engine.sendText(room, 'Recovered encrypted preview')
      const { viewer, client, events } = await observer()
      let once = true
      const error = new Error('Controlled preview delivery failed')
      client.afterMessages = async id => {
        if (id === room && once) {
          once = false
          throw error
        }
      }
      try {
        const cursor = await client.observeRead(room)
        let rejected: unknown
        try {
          await viewer.engine.loadPreview(room)
        } catch (failure) {
          rejected = failure
        }
        expect(rejected).equals(error)
        expect(
          viewer.engine.conversations().find(row => row.id === room)
            ?.previewFailed
        ).equals(true)
        expect(events.filter(event => event.type === 'error')).deep.equals([
          { type: 'error', error }
        ])
        expect(events.some(event => event.type === 'conversations')).equals(
          true
        )
        const attempts = client.queries.length
        // Quiet layout/list consumers explicitly suppress automatic retries.
        await viewer.engine.loadPreview(room, false)
        await viewer.engine.loadPreview(room, false)
        expect(client.queries.length).equals(attempts)
        const retry = viewer.engine.loadPreview(room, true)
        expect(
          viewer.engine.conversations().find(row => row.id === room)
            ?.previewRetrying
        ).equals(true)
        // A second explicit click during the same attempt cannot duplicate I/O.
        await viewer.engine.loadPreview(room, true)
        await retry
        expect(
          viewer.engine.conversations().find(row => row.id === room)?.preview
        ).equals('Recovered encrypted preview')
        expect(
          viewer.engine.conversations().find(row => row.id === room)
            ?.previewFailed
        ).equals(false)
        expect(events.filter(event => event.type === 'error').length).equals(1)
        await listOnly(viewer, client, new Map([[room, cursor]]))
      } finally {
        viewer.engine.stop()
      }
    })

    it('review4: an obsolete failed delivery cannot discard a newer queued preview attempt or cause duplicate visible reads', async function () {
      const a = await device('A')
      const room = await freshRoom()
      await a.engine.sendText(room, 'Before failed delivery')
      const { viewer, client, events } = await observer()
      const first = gate()
      const next = gate()
      let requests = 0
      const error = new Error('Controlled old preview delivery failed')
      client.afterMessages = async id => {
        if (id !== room) return
        requests += 1
        if (requests === 1) {
          first.entered()
          await first.wait
          throw error
        }
        if (requests === 2) {
          next.entered()
          await next.wait
        }
      }
      try {
        const cursor = await client.observeRead(room)
        let rejected: unknown
        const old = viewer.engine
          .loadPreview(room)
          .catch((failure: unknown) => {
            rejected = failure
          })
        await reached(first.began)
        await a.engine.sendText(room, 'Latest current preview')
        await viewer.engine.refresh()
        const current = viewer.engine.loadPreview(room)
        first.release()
        await old
        expect(rejected).equals(error)
        await reached(next.began)
        const repeated = viewer.engine.loadPreview(room)
        next.release()
        await Promise.all([current, repeated])
        expect(client.queries.filter(query => query.id === room).length).equals(
          3
        )
        expect(
          viewer.engine.conversations().find(row => row.id === room)?.preview
        ).equals('Latest current preview')
        expect(
          viewer.engine.conversations().find(row => row.id === room)
            ?.previewFailed
        ).equals(false)
        expect(events.filter(event => event.type === 'error')).deep.equals([])
        await listOnly(viewer, client, new Map([[room, cursor]]))
      } finally {
        first.release()
        next.release()
        viewer.engine.stop()
      }
    })
  }
  it('seals, uploads, sends and opens attachments', async function () {
    const a = await device('A')
    const b = await device('B')
    const chatOf = await dm('A', ['B'])
    const bytes = new Uint8Array(randomBytes(70000))
    const sent = await a.engine.attach(
      chatOf,
      [
        {
          bytes,
          contentType: 'image/jpeg',
          fileName: 'photo.jpg',
          width: 4,
          height: 3
        },
        {
          bytes: Uint8Array.of(1, 2, 3),
          contentType: 'video/mp4',
          fileName: 'clip.mp4',
          durationMs: 1500
        }
      ],
      'two files'
    )
    expect(sent?.attachments.map(ref => ref.fileName)).deep.equals([
      'photo.jpg',
      'clip.mp4'
    ])
    const view = await b.engine.open(chatOf)
    const [photo, clip] = view.messages.find(
      message => message.id === sent?.id
    )!.attachments
    expect(photo).include({
      contentType: 'image/jpeg',
      size: 70000,
      width: 4,
      height: 3
    })
    expect(clip.durationMs).equals(1500)
    expect(await b.engine.openAttachment(photo)).deep.equals(bytes)
    expect([...(await b.engine.openAttachment(clip))]).deep.equals([1, 2, 3])
    const rows = await f()
      .db.selectFrom('chat_message_attachments')
      .select(['attachment_id'])
      .where('message_id', '=', sent!.id)
      .execute()
    expect(rows.map(row => row.attachment_id).sort()).deep.equals(
      [photo.id, clip.id].sort()
    )

    // A blob changed on the way is refused, as is an unknown one.
    const tampered = deviceOn('B', 'B', {
      store: b.store.copy(),
      fetchBytes: async url => {
        const blob = new Uint8Array(await (await fetch(url)).arrayBuffer())
        blob[blob.length - 1] ^= 1
        return blob
      }
    })
    await tampered.engine.start()
    expect(await engineRefusal(tampered.engine.openAttachment(photo))).equals(
      'attachment'
    )
    tampered.engine.stop()
    try {
      await b.engine.openAttachment({ ...photo, id: 'cat_nothere' })
      expect.fail('opened an attachment that is not there')
    } catch (error) {
      expect((error as HttpError).code).equals('notFound')
    }
  })

  it('opens a private link preview for members and reports only the typed message', async function () {
    const author = await device('A')
    const reader = await device('B')
    const room = await dm('A', ['B'])
    const bytes = new Uint8Array(
      encodePng(2, 1, Uint8Array.of(255, 0, 0, 255, 0, 0, 255, 255))
    )
    const thumbnail = await author.engine.uploadPreviewThumbnail(room, {
      bytes,
      width: 2,
      height: 1,
      fileName: 'preview.png',
      contentType: 'image/png'
    })
    const url = 'https://example.org/fixture'
    const body = 'Look at ' + url
    const preview = {
      url,
      title: 'Private page title',
      description: 'Private description',
      siteName: 'Fixture',
      thumbnail
    }
    const sent = (await author.engine.sendText(room, body, { preview }))!
    const received = (await reader.engine.open(room)).messages.find(
      item => item.id === sent.id
    )!
    expect(received.body).equals(body)
    expect(received.attachments).deep.equals([])
    expect(received.preview).deep.equals(preview)
    const lookups: string[] = []
    for (const who of [author, reader]) {
      const lookup = who.client.chatAttachment.bind(who.client)
      who.client.chatAttachment = async id => {
        lookups.push(who.who + ':' + id)
        return await lookup(id)
      }
    }
    expect(await author.engine.openPreviewThumbnail(thumbnail)).deep.equals(
      bytes
    )
    expect(lookups).deep.equals([])
    expect(
      await reader.engine.openPreviewThumbnail(received.preview!.thumbnail!)
    ).deep.equals(bytes)
    expect(
      await reader.engine.openPreviewThumbnail(received.preview!.thumbnail!)
    ).deep.equals(bytes)
    expect(lookups).deep.equals(['B:' + thumbnail.id])
    for (const modified of [
      { ...thumbnail, size: 96 * 1024 + 1 },
      { ...thumbnail, size: thumbnail.size + 1 },
      { ...thumbnail, width: 3 },
      { ...thumbnail, digest: b64(new Uint8Array(32)) },
      { ...thumbnail, contentType: 'image/webp' },
      { ...thumbnail, contentType: 'image/svg+xml' }
    ]) {
      expect(
        await engineRefusal(reader.engine.openPreviewThumbnail(modified))
      ).equals('attachment')
    }
    const report = await reader.engine.report(room, sent.id)
    expect(report.verified).equals(true)
    const row = await f()
      .db.selectFrom('chat_reports')
      .select('plaintext')
      .where('id', '=', report.id)
      .executeTakeFirstOrThrow()
    expect(JSON.parse(row.plaintext)).deep.equals({
      type: 'text',
      body,
      mentions: [],
      attachments: []
    })
    await author.engine.edit(room, sent.id, 'Updated ' + url, [], {
      ...preview,
      title: 'Updated title',
      thumbnail: undefined
    })
    expect(
      (await reader.engine.open(room)).messages.find(m => m.id === sent.id)
        ?.preview?.title
    ).equals('Updated title')
    await author.engine.edit(room, sent.id, 'New wording')
    expect(
      (await reader.engine.open(room)).messages.find(m => m.id === sent.id)
        ?.preview
    ).equals(undefined)
  })

  it('preserves the same signed preview across a lost reply and removes only a refused thumbnail', async function () {
    const author = await device('A')
    const room = await dm('A', ['B'])
    const url = 'https://example.org/event'
    const preview = {
      url,
      title: 'Event preview',
      description: '',
      siteName: 'Fixture'
    }
    const post = author.client.postChatMessage.bind(author.client)
    const requests: ChatMessageEnvelope[] = []
    author.client.postChatMessage = async (id, envelope) => {
      requests.push(envelope)
      const reply = await post(id, envelope)
      if (requests.length === 1) throw new HttpError('offline', 'Reply lost')
      return reply
    }
    try {
      const sent = await author.engine.sendText(room, url, { preview })
      expect(sent?.preview).deep.equals(preview)
      expect(requests).length(2)
      expect(requests[1]).deep.equals(requests[0])
      requests.length = 0
      author.client.postChatMessage = async (id, envelope) => {
        requests.push(envelope)
        const reply = await post(id, envelope)
        if (requests.length <= 2) {
          // The server committed the envelope. Only its success response is damaged.
          const receipt = new TeamStationClient({
            baseUrl: 'http://fixture.invalid',
            fetch: async () =>
              new Response(requests.length === 1 ? '' : '{"seq":1}')
          })
          return await receipt.postChatMessage(id, envelope)
        }
        return reply
      }
      const unconfirmed = await author.engine
        .sendText(room, 'Read again ' + url, { preview })
        .catch((error: unknown) => error)
      expect(unconfirmed).instanceOf(UnconfirmedChatPost)
      if (!(unconfirmed instanceof UnconfirmedChatPost))
        throw Error('Expected a replayable post')
      await unconfirmed.retry()
      expect(requests).length(3)
      expect(requests[2]).deep.equals(requests[0])
      expect(
        (await author.engine.open(room)).messages.filter(
          message => message.body === 'Read again ' + url
        )
      ).length(1)
      requests.length = 0
      author.client.postChatMessage = async (id, envelope) => {
        requests.push(envelope)
        return await post(id, envelope)
      }
      const thumbnail = {
        id: 'cat_nothere',
        fileName: 'preview.jpg',
        contentType: 'image/jpeg',
        width: 1,
        height: 1,
        key: b64(new Uint8Array(32)),
        digest: b64(new Uint8Array(32)),
        size: 10
      }
      const retried = await author.engine.sendText(room, url, {
        preview: { ...preview, thumbnail }
      })
      expect(retried?.preview).deep.equals(preview)
      expect(requests).length(2)
      expect(requests[1].id).equals(requests[0].id)
      expect(requests[1].nonce).not.equals(requests[0].nonce)
      expect(requests[0].previewAttachmentId).equals(thumbnail.id)
      expect(requests[1].previewAttachmentId).equals(undefined)
      expect(
        await reasonOfRefusal(
          author.engine.sendText(room, url, {
            attachments: [thumbnail],
            preview: {
              ...preview,
              thumbnail: { ...thumbnail, id: 'cat_alsoabsent' }
            }
          })
        )
      ).equals('attachment')
    } finally {
      author.client.postChatMessage = post
    }
  })

  it('hears typing, device changes and resyncs from the socket', async function () {
    const a = await device('A')
    const b = await device('B')
    const chatOf = await dm('A', ['B'])
    await b.engine.open(chatOf)
    const heard: string[] = []
    const stop = b.engine.subscribe(event => {
      heard.push(event.type)
    })
    b.socket.emit({
      type: 'chatTyping',
      conversationId: chatOf,
      userId: id('A')
    })
    b.socket.emit({
      type: 'chatTyping',
      conversationId: chatOf,
      userId: id('B')
    })
    b.socket.emit({
      type: 'chatTyping',
      conversationId: 'cnv_x',
      userId: userIdOfGumbo(1)
    })
    expect(b.engine.view(chatOf)?.typing.map(who => who.userId)).deep.equals([
      id('A')
    ])
    await new Promise(resolve => setTimeout(resolve, 120))
    expect(b.engine.view(chatOf)?.typing).deep.equals([])
    b.socket.emit({ type: 'chatUser', kind: 'devices' })
    b.socket.emit({
      type: 'error',
      conversationId: chatOf,
      code: 'forbidden',
      message: 'no'
    })
    expect(heard).include('devices')

    await a.engine.sendText(chatOf, 'after a lost connection')
    await hint(b, { type: 'resync' })
    expect(bodies(b.engine.view(chatOf)!)).include('after a lost connection')
    expect(heard).include('conversations')

    expect(b.engine.typing(chatOf)).equals(true)
    expect(b.socket.typed).deep.equals([chatOf])
    // A chat the screen left is read again only when opened.
    b.engine.close(chatOf)
    await a.engine.sendText(chatOf, 'unseen until opened')
    await hint(b, chat(chatOf, 'message'))
    await hint(b, chat(chatOf, 'epoch'))
    await hint(b, chat(chatOf, 'members'))
    expect(bodies(b.engine.view(chatOf)!)).not.include('unseen until opened')
    expect(bodies(await b.engine.open(chatOf))).include('unseen until opened')
    stop()

    // Listening twice is once; stopping stops hearing.
    const again = b.engine.listen()
    again()
    expect(b.socket.listening).equals(1)
    b.engine.stop()
    expect(b.socket.listening).equals(0)
    devices.delete('B')
  })

  it('makes one epoch when two devices send first at once', async function () {
    const a = await device('A')
    const c = await device('C')
    const chatOf = await dm('A', ['C'])
    await c.engine.refresh()
    await Promise.all([
      a.engine.sendText(chatOf, 'from A'),
      c.engine.sendText(chatOf, 'from C')
    ])
    expect(await epochsOf(chatOf)).length(1)
    const view = await a.engine.open(chatOf)
    expect(bodies(view).sort()).deep.equals(['from A', 'from C'])
    expect(await a.engine.safetyNumber(id('N'))).equals(undefined)
  })
  it('marks content a member’s client malformed, and epochs that do not verify', async function () {
    const hk = await device('Hk')
    const hs = await device('Hs')
    const chatOf = await dm('Hk', ['Hs'])
    const fine = (await hk.engine.sendText(chatOf, 'fine'))!
    const record = hk.store.record
    const epochKey = epochKeyOf(record, chatOf, 1)!
    async function raw(
      kind: EnvelopeKind,
      content: unknown,
      targetIds?: string[]
    ): Promise<void> {
      const messageId = newMessageId()
      const sealed = sealMessage({
        conversationId: chatOf,
        epoch: 1,
        messageId,
        senderUserId: id('Hk'),
        kind,
        epochKey,
        plaintext: utf8(JSON.stringify(content)),
        identitySecretKey: record.identity!.keys.secretKey
      })
      await hk.client.postChatMessage(chatOf, {
        id: messageId,
        epoch: 1,
        kind,
        senderIdentityId: record.identity!.id,
        ...(targetIds == null ? {} : { targetIds }),
        nonce: b64(sealed.nonce),
        ciphertext: b64(sealed.ciphertext),
        signature: b64(sealed.signature)
      })
    }
    await raw('post', { type: 'text' })
    await raw('post', {
      type: 'reaction',
      targetId: fine.id,
      emoji: '👍',
      remove: false
    })
    await raw('delete', { type: 'delete', targetId: newMessageId() }, [fine.id])
    await hs.engine.open(chatOf)
    const view = await hs.engine.loadEarlier(chatOf)
    expect(statuses(view)).deep.equals(['removed', 'invalid', 'invalid'])

    // An epoch whose signature does not verify opens nothing under it.
    await f()
      .db.updateTable('chat_epochs')
      .set({ signature: new Uint8Array(64) })
      .where('conversation_id', '=', chatOf)
      .execute()
    await hk.engine.sendText(chatOf, 'under a forged epoch')
    const doubter = deviceOn('Hs', 'Hs', { store: hs.store.copy() })
    await doubter.engine.start()
    const doubted = await doubter.engine.open(chatOf)
    expect(doubted.messages[doubted.messages.length - 1]).include({
      status: 'invalid',
      body: ''
    })
    doubter.engine.stop()
  })

  it('refuses to approve what does not check out', async function () {
    const hc = await device('Hc')
    const lying = new LyingClient({
      baseUrl: f().api,
      token: f().tokenOf('Hc')
    })
    const doubter = deviceOn('Hc', 'Hc', {
      store: hc.store.copy(),
      client: lying
    })
    await doubter.engine.start()
    await doubter.engine.idle()
    const members = await chatId('Hc', 'Hawks Members')
    const latest = (await hc.client.chatEpochs(members)).latest
    const keysOf = async (key: string): Promise<ChatUserKeys> =>
      await hc.client.chatUserKeys(id(key))
    const hk = await keysOf('Hk')
    const ek = await keysOf('Ek')
    const asking = (
      keys: ChatUserKeys,
      overrides: Partial<ChatGrantRequest>
    ): ChatGrantRequest => ({
      id: 9000,
      conversationId: members,
      epoch: latest,
      userId: keys.userId,
      identityId: keys.identity!.id,
      identityKey: keys.identity!.publicKey,
      pukGeneration: keys.puk!.generation,
      pukPublicKey: keys.puk!.publicKey,
      pukSignature: keys.puk!.signature,
      identityReset: true,
      canApprove: true,
      openedAt: new Date().toISOString(),
      ...overrides
    })
    const forged = b64(new Uint8Array(64))
    lying.grants = () => [
      asking(hk, { id: 9001, pukSignature: forged }),
      asking(hk, { id: 9002, epoch: latest + 90 }),
      asking(ek, { id: 9003 }),
      asking(hk, { id: 9004, identityReset: false, pukSignature: forged }),
      asking(hk, { id: 9005, identityReset: false })
    ]
    // The forged one is skipped; the server finds nothing open for the other.
    expect(await doubter.engine.fillGrants()).equals(0)
    lying.refusals.push(refusal('postChatGrants', 'forbidden', 'notHolder'))
    expect(await doubter.engine.fillGrants()).equals(0)
    lying.refusals.push(refusal('postChatGrants', 'conflict', 'other'))
    try {
      await doubter.engine.fillGrants()
      expect.fail('a refusal was swallowed')
    } catch (error) {
      expect((error as HttpError).message).equals('other')
    }
    // Each says whether this device holds the key it asks for: not 9002's.
    expect(
      doubter.engine
        .approvals()
        .map(approval => [approval.requestId, approval.canApprove])
    ).deep.equals([
      [9001, true],
      [9002, false],
      [9003, true]
    ])
    expect(doubter.engine.approvals()[0].oldSafetyNumber).equals(undefined)
    expect(await engineRefusal(doubter.engine.approve(9001))).equals('badKeys')
    expect(await engineRefusal(doubter.engine.approve(9002))).equals('locked')
    expect(await engineRefusal(doubter.engine.approve(9003))).equals(
      'unverifiedMember'
    )
    expect(await engineRefusal(doubter.engine.approve(9009))).equals('target')
    // A key that arrives through the engine's own record, and epochs read
    // through its own context, tell the screens to look again.
    const told: string[] = []
    const untell = doubter.engine.subscribe(event => {
      told.push(event.type)
    })
    const context = (
      doubter.engine as unknown as {
        context: {
          keys: {
            record: ChatKeyRecord
            update: (
              change: (record: ChatKeyRecord) => ChatKeyRecord
            ) => Promise<ChatKeyRecord>
          }
          approvalsMayChange?: () => void
        }
      }
    ).context
    await context.keys.update(record =>
      withEpochKey(record, members, latest + 90, new Uint8Array(32).fill(5))
    )
    expect(told).includes('approvals')
    expect(
      doubter.engine.approvals().find(approval => approval.requestId === 9002)
        ?.canApprove
    ).equals(true)
    // The hook epoch reads call is the engine's: when what it can grant has
    // changed since the screens looked, it tells them.
    told.length = 0
    const { [String(latest + 90)]: _dropped, ...kept } =
      context.keys.record.epochKeys[members]
    context.keys.record.epochKeys[members] = kept
    context.approvalsMayChange?.()
    expect(told).deep.equals(['approvals'])
    context.approvalsMayChange?.()
    expect(told).length(1)
    untell()
    doubter.engine.stop()

    // Where the membership record is broken, nothing is approved.
    const g2 = await device('G2')
    const lyingG2 = new LyingClient({
      baseUrl: f().api,
      token: f().tokenOf('G2')
    })
    const broken = deviceOn('G2', 'G2', {
      store: g2.store.copy(),
      client: lyingG2
    })
    await broken.engine.start()
    await broken.engine.idle()
    const hcKeys = await g2.client.chatUserKeys(id('Hc'))
    lyingG2.grants = () => [
      { ...asking(hcKeys, { id: 9100 }), conversationId: brokenChat, epoch: 1 }
    ]
    await broken.engine.fillGrants()
    expect(await engineRefusal(broken.engine.approve(9100))).equals(
      'unverified'
    )
    broken.engine.stop()
  })

  it('reports someone else’s post with its own key, and the server proves it (U14)', async function () {
    const b = await device('D2')
    const c = await device('Es')
    const chatOf = await dm('Es', ['D2'])
    await c.engine.open(chatOf)
    const posted = (await c.engine.sendText(chatOf, 'second from Es 🎉'))!
    await b.engine.open(chatOf)
    await hint(b, chat(chatOf, 'message'))

    // Only someone else's readable post can be reported.
    expect(await engineRefusal(c.engine.report(chatOf, posted.id))).equals(
      'target'
    )
    expect(await engineRefusal(b.engine.report(chatOf, 'msg_nothere'))).equals(
      'target'
    )

    const reported = await b.engine.report(chatOf, posted.id)
    expect(reported.verified).equals(true)
    const stored = await f()
      .db.selectFrom('chat_reports')
      .select(['message_key', 'verified', 'plaintext'])
      .where('id', '=', reported.id)
      .executeTakeFirstOrThrow()
    expect(stored.verified).equals(true)
    expect(stored.message_key.length).equals(32)

    const admin = new TeamStationClient({
      baseUrl: f().api,
      token: f().tokenOf('Z')
    })
    const listed = (await admin.chatReports(true)).find(
      item => item.id === reported.id
    )!
    expect(listed).include({ messageId: posted.id, verified: true })
    expect(listed.sender.userId).equals(id('Es'))
    expect(listed.reporter.userId).equals(id('D2'))
    expect(asChatContent(JSON.parse(listed.plaintext))).include({
      type: 'text',
      body: 'second from Es 🎉'
    })
    expect(listed.plaintext).equals(stored.plaintext)

    // Es deletes it: the report keeps its copy, and it cannot be reported again.
    await c.engine.deleteMessage(chatOf, posted.id)
    await hint(b, chat(chatOf, 'message'))
    expect(await engineRefusal(b.engine.report(chatOf, posted.id))).equals(
      'target'
    )
    const kept = (await admin.chatReports(true)).find(
      item => item.id === reported.id
    )
    expect(kept?.plaintext).equals(listed.plaintext)

    const resolved = await admin.resolveChatReport(reported.id)
    expect(resolved.resolvedAt).not.equals(null)
    expect(
      (await admin.chatReports(true)).some(item => item.id === reported.id)
    ).equals(false)
    expect(
      (await admin.chatReports()).some(item => item.id === reported.id)
    ).equals(true)
  })

  it('tries a refused post once more, and refuses sends it cannot make', async function () {
    const a = await device('A')
    const lying = new LyingClient({
      baseUrl: f().api,
      token: f().tokenOf('A')
    })
    const again = deviceOn('A', 'A', { store: a.store.copy(), client: lying })
    await again.engine.start()
    const chatOf = await dm('A', ['G2'])
    lying.refusals.push(refusal('postChatMessage', 'conflict', 'staleEpoch'))
    expect((await again.engine.sendText(chatOf, 'second try'))?.body).equals(
      'second try'
    )
    lying.refusals.push(refusal('postChatMessage', 'conflict', 'staleIdentity'))
    expect((await again.engine.sendText(chatOf, 'keys read'))?.status).equals(
      'ok'
    )
    lying.refusals.push(
      refusal('postChatMessage', 'conflict', 'staleEpoch'),
      refusal('postChatMessage', 'conflict', 'staleEpoch')
    )
    expect(await reasonOfRefusal(again.engine.sendText(chatOf, 'no'))).equals(
      'staleEpoch'
    )
    lying.refusals.push(refusal('postChatMessage', 'forbidden', 'notStaff'))
    expect(await reasonOfRefusal(again.engine.sendText(chatOf, 'no'))).equals(
      'notStaff'
    )

    // Uploads: parts missing are sent again; one that never completes fails.
    lying.refusals.push(
      refusal('completeChatAttachment', 'conflict', 'partsMissing')
    )
    const file = {
      bytes: Uint8Array.of(9, 8, 7),
      contentType: 'text/plain',
      fileName: 'n.txt'
    }
    const sent = await again.engine.attach(chatOf, [file])
    expect(sent?.attachments.map(ref => ref.fileName)).deep.equals(['n.txt'])
    for (let n = 0; n < 3; n++) {
      lying.refusals.push(
        refusal('completeChatAttachment', 'conflict', 'partsMissing')
      )
    }
    expect(await engineRefusal(again.engine.attach(chatOf, [file]))).equals(
      'attachment'
    )
    lying.refusals.length = 0
    lying.refusals.push(refusal('completeChatAttachment', 'conflict', 'other'))
    expect(await reasonOfRefusal(again.engine.attach(chatOf, [file]))).equals(
      'other'
    )
    expect(
      await engineRefusal(
        again.engine.attach(chatOf, [
          { ...file, bytes: new Uint8Array(MAX_ATTACHMENT_SIZE + 1) }
        ])
      )
    ).equals('attachment')

    // A member whose per-user key does not check out gets no epoch.
    const fresh = await dm('A', ['Ha'])
    lying.forged.add(id('Ha'))
    expect(await engineRefusal(again.engine.sendText(fresh, 'x'))).equals(
      'badKeys'
    )
    lying.forged.clear()
    await again.engine.sendText(fresh, 'first')
    // Due a rotation then, the send goes under the current epoch.
    await f()
      .db.updateTable('chat_conversations')
      .set({ needs_rotation: true })
      .where('id', '=', fresh)
      .execute()
    lying.forged.add(id('Ha'))
    expect((await again.engine.sendText(fresh, 'still 1'))?.epoch).equals(1)
    lying.forged.clear()
    lying.refusals.push(refusal('postChatEpoch', 'forbidden', 'notHolder'))
    expect(await reasonOfRefusal(again.engine.sendText(fresh, 'no'))).equals(
      'notHolder'
    )
    // Another device's epoch that boxed nothing here leaves it locked.
    const empty = await dm('A', ['Hk'])
    lying.refusals.push(refusal('postChatEpoch', 'conflict', 'epochTaken'))
    expect(await engineRefusal(again.engine.sendText(empty, 'x'))).equals(
      'locked'
    )

    // A closed chat is read only.
    await f()
      .db.updateTable('chat_conversations')
      .set({ closed_at: new Date() })
      .where('id', '=', fresh)
      .execute()
    await again.engine.refresh()
    expect((await again.engine.open(fresh)).composer).equals('closed')
    expect(await engineRefusal(again.engine.sendText(fresh, 'x'))).equals(
      'readOnly'
    )
    again.engine.stop()
  })
})
