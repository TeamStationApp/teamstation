import { expect } from 'chai'
import { IDBFactory } from 'fake-indexeddb'
import { describe, it } from 'mocha'

import {
  type ChatGrantBox,
  type ChatGrantRequest,
  type ChatHistoryGrantBox,
  type ChatHistoryRequest,
  type ChatIdentity,
  type ChatMessage,
  TeamStationClient
} from '../../../common/api'
import type { ChatContent, ChatQuote } from '../../../common/chatContent'
import {
  sealPreviousEpochKey,
  signEpoch,
  signPuk
} from '../../../common/chatCrypto/chain'
import {
  ChatCryptoUnavailable,
  type CoreCall
} from '../../../common/chatCrypto/coreCall'
import { epochAad, hpkeOpen, hpkeSeal } from '../../../common/chatCrypto/hpke'
import {
  newDeviceKeys,
  newIdentityKey,
  newPukKey
} from '../../../common/chatCrypto/keys'
import { newMessageId } from '../../../common/chatCrypto/messageIds'
import { sealMessage } from '../../../common/chatCrypto/seal'
import { HttpError } from '../../../common/errors'
import type { ChatSocketListener } from '../../../common/gameSocket'
import { userIdOfGumbo } from '../../../common/userId'
import { testCachingClient } from '../../../test/testCachingClient'
import { groupChats } from '../chatModel'
import { searchCachedChats } from '../chatSearch'
import {
  b64,
  newRecord,
  recordFromJson,
  recordToJson,
  unb64,
  withEpochKey
} from '../keyRecord'
import { webKeyStore } from '../keyStore'
import { type ChatEngineError, type EngineContext, KeyHolder } from './context'
import {
  IdentityCache,
  openEnvelope,
  openEpochKey,
  openEpochKeys,
  takeEpochs
} from './decrypt'
import { ChatEngine } from './engine'
import { fillGrants } from './grants'
import {
  approveHistoryGrant,
  fillHistoryGrants,
  heldHistoryEpoch,
  HISTORY_GRANT_BATCH,
  readHistoryGrants
} from './historyRecovery'
import { genesisHead } from './log'
import { epochForSend } from './rotate'
import {
  ChatMemory,
  type ConversationState,
  newConversationState
} from './store'
import {
  openPending,
  restoreSearchPages,
  syncEpochs,
  syncHistoryBoxes,
  syncList,
  syncMentionRanks
} from './sync'

// Fault injection at the platform boundary keeps the real crypto and engine
// paths intact until the chosen operation fails.
const core = require('../../../common/chatCrypto/core') as { call: CoreCall }

async function withFailedCore(
  op: Parameters<CoreCall>[0],
  run: (failure: ChatCryptoUnavailable) => Promise<void>
): Promise<void> {
  const original = core.call
  const failure = new ChatCryptoUnavailable('trapped')
  core.call = (asked, args) => {
    if (asked === op) throw failure
    return original(asked, args)
  }
  try {
    await run(failure)
  } finally {
    core.call = original
  }
}

/** Lets detached work (the historical stream) finish. */
async function settle(): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, 5))
}

function fixture(): {
  state: ConversationState
  ctx: EngineContext
  identityKeys: ReturnType<typeof newIdentityKey>
} {
  const identityKeys = newIdentityKey()
  const record = newRecord(userIdOfGumbo(1), 'cdv_test', newDeviceKeys())
  record.identity = { id: 'cid_test', keys: identityKeys }
  record.puks = [{ generation: 1, keys: newPukKey() }]
  const state = newConversationState({
    id: 'cnv_test',
    kind: 'dm',
    title: null,
    scope: null,
    scopeName: null,
    avatarName: null,
    leagueId: null,
    leaguePictureUrl: null,
    avatarUrl: null,
    lastSeq: 1,
    lastMessageAt: null,
    lastPostAt: null,
    lastOwnPostAt: null,
    hiddenBefore: null,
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
    memberCount: 1,
    people: []
  })
  state.epochsAfter = 1
  state.epochs.set(1, {
    valid: true,
    record: {
      epoch: 1,
      createdByUserId: userIdOfGumbo(1),
      identityId: 'cid_test',
      previousKeyBox: null,
      chainBreak: false,
      signature: '',
      createdAt: '2027-04-10T12:00:00Z'
    }
  })
  const identity: ChatIdentity = {
    id: 'cid_test',
    userId: userIdOfGumbo(1),
    publicKey: b64(identityKeys.publicKey),
    createdAt: '2027-04-10T12:00:00Z',
    replacedAt: null
  }
  const keys = new KeyHolder(
    {
      load: async () => record,
      save: async () => {},
      wipe: async () => {},
      exists: async () => true
    },
    record
  )
  const ctx: EngineContext = {
    client: new TeamStationClient({
      baseUrl: 'https://api.example.test/api/v1',
      fetch: async () => {
        throw new Error('Unexpected network request')
      }
    }),
    userId: userIdOfGumbo(1),
    keys,
    memory: new ChatMemory(),
    identities: new IdentityCache({ chatIdentity: async () => identity }),
    pageSize: 50,
    refreshKeys: async () => {
      throw new Error('Unexpected key refresh')
    }
  }
  return { state, ctx, identityKeys }
}

function signedPage(
  ctx: EngineContext,
  identityKeys: ReturnType<typeof newIdentityKey>,
  epochKey: Uint8Array,
  senderUserId = ctx.userId,
  epoch = 1,
  room = 'cnv_test'
): (
  seq: number,
  body: string,
  targetId?: string,
  quote?: ChatQuote,
  mentions?: string[]
) => ChatMessage {
  return (seq, body, targetId, quote, mentions = []): ChatMessage => {
    const id = newMessageId()
    const kind = targetId == null ? 'post' : 'edit'
    const content: ChatContent =
      targetId == null
        ? { type: 'text', body, mentions, attachments: [], quote }
        : { type: 'edit', body, mentions: [], targetId }
    const sealed = sealMessage({
      conversationId: room,
      epoch,
      messageId: id,
      senderUserId,
      kind,
      epochKey,
      identitySecretKey: identityKeys.secretKey,
      plaintext: new TextEncoder().encode(JSON.stringify(content))
    })
    return {
      id,
      conversationId: room,
      seq,
      epoch,
      senderUserId,
      senderIdentityId: 'cid_test',
      kind,
      targetIds: null,
      attachmentIds: [],
      createdAt: new Date(Date.UTC(2027, 0, seq)).toISOString(),
      clearedAt: null,
      nonce: b64(sealed.nonce),
      ciphertext: b64(sealed.ciphertext),
      signature: b64(sealed.signature)
    }
  }
}

function searchEngine(ctx: EngineContext): ChatEngine {
  const client = ctx.client
  const engine = new ChatEngine({
    userId: ctx.userId,
    client,
    trackGroupMentions: true,
    device: { platform: 'web', name: 'Fixture' },
    store: {
      load: async () => ctx.keys.record,
      exists: async () => true,
      save: async () => {},
      wipe: async () => {}
    }
  })
  Object.assign(engine, {
    status: 'ready',
    context: ctx,
    memory: ctx.memory,
    blockPolicyPending: false
  })
  return engine
}

async function savedSearchChat(): Promise<{
  ctx: EngineContext
  state: ConversationState
  room: string
  engine: ChatEngine
  post: ReturnType<typeof signedPage>
}> {
  const { ctx, state, identityKeys } = fixture()
  const room = state.summary.id
  const key = new Uint8Array(32).fill(7)
  await ctx.keys.update(record => withEpochKey(record, room, 1, key))
  ctx.memory.conversations.set(room, state)
  return {
    ctx,
    state,
    room,
    engine: searchEngine(ctx),
    post: signedPage(ctx, identityKeys, key)
  }
}

describe('personal conversation rank on this device', () => {
  for (const change of ['membership', 'block policy']) {
    it(`retains a verified mention when a ${change} refresh skips its queued write and the post is deleted`, async () => {
      const { ctx, state, identityKeys } = fixture()
      const room = state.summary.id
      const sender = userIdOfGumbo(2)
      const epochKey = new Uint8Array(32).fill(9)
      const store = webKeyStore({ indexedDB: new IDBFactory() })
      const account = withEpochKey(ctx.keys.record, room, 1, epochKey)
      await store.save(account)
      ctx.keys = new KeyHolder(store, account)
      state.summary.memberCount = 3
      ctx.memory.conversations.set(room, state)
      const mention = signedPage(ctx, identityKeys, epochKey, sender)(
        1,
        'Catching practice',
        undefined,
        undefined,
        [ctx.userId]
      )
      let post = mention
      ctx.client.chatMessages = async () => [post]
      ctx.identities = new IdentityCache({
        chatIdentity: async id => ({
          id,
          userId: sender,
          publicKey: b64(identityKeys.publicKey),
          createdAt: mention.createdAt,
          replacedAt: null
        })
      })
      const scope = JSON.stringify([ctx.client.baseUrl, room])
      const save = store.updateMentions
      store.updateMentions = async (owner, update) => {
        if (change === 'membership') {
          state.memberRevision = (state.memberRevision ?? 0) + 1
          state.searchMembershipPending = true
        } else ctx.memory.blockRevision++
        return await save(owner, update)
      }
      expect(await syncMentionRanks(ctx, state, false)).equals(false)
      expect((await store.load(ctx.userId))?.mentionRanks?.[scope]).equals(
        undefined
      )
      const rank = { id: mention.id, sentAt: mention.createdAt }
      expect(state.pendingMentions?.get(sender)).deep.equals(rank)

      post = { ...mention, clearedAt: mention.createdAt, ciphertext: '' }
      store.updateMentions = save
      ctx.client.chatConversations = async () => [state.summary]
      await syncList(ctx)
      await syncMentionRanks(ctx, state, false)
      const reloaded = await store.load(ctx.userId)
      expect(reloaded?.mentionRanks?.[scope]).deep.equals({ [sender]: rank })
      expect(reloaded?.mentionScans?.[scope].through).equals(1)
      expect(state.pendingMentions?.size).equals(0)
    })
  }

  for (const reader of ['background scan', 'active history'])
    it(`keeps a verified mention from the ${reader} across a later failed identity read, deletion and reload`, async () => {
      const { ctx, state, identityKeys } = fixture()
      const room = state.summary.id
      const sender = userIdOfGumbo(2)
      const other = userIdOfGumbo(3)
      const key = new Uint8Array(32).fill(9)
      const store = webKeyStore({ indexedDB: new IDBFactory() })
      const account = withEpochKey(ctx.keys.record, room, 1, key)
      await store.save(account)
      ctx.keys = new KeyHolder(store, account)
      state.summary.memberCount = 3
      ctx.memory.conversations.set(room, state)
      const cursors: Array<number | undefined> = []
      const posts: ChatMessage[] = []
      ctx.client.chatMessages = async (_room, query) => {
        cursors.push(query?.after)
        return posts
      }
      await syncMentionRanks(ctx, state, false)
      const scope = JSON.stringify([ctx.client.baseUrl, room])
      const cursor = ctx.keys.record.mentionScans?.[scope]
      expect(cursor?.through).equals(1)
      const mention = signedPage(ctx, identityKeys, key, sender)(
        2,
        'Practice',
        undefined,
        undefined,
        [ctx.userId]
      )
      const otherKeys = newIdentityKey()
      const later = signedPage(ctx, otherKeys, key, other)(3, 'Lineup')
      later.senderIdentityId = 'cid_other'
      posts.push(mention, later)
      const detached: Array<Promise<unknown>> = []
      ctx.detach = work => {
        detached.push(work)
      }
      if (reader === 'background scan') state.summary.lastSeq = 3
      else {
        // The reader received posts beyond the last known list summary.
        ctx.trackGroupMentions = true
        for (const post of posts) state.envelopes.set(post.seq, post)
      }
      let offline = true
      const failure = new HttpError('offline', 'Peer identity unavailable')
      ctx.identities = new IdentityCache({
        chatIdentity: async id => {
          const second = id === later.senderIdentityId
          if (second && offline) throw failure
          return {
            id,
            userId: second ? other : sender,
            publicKey: b64((second ? otherKeys : identityKeys).publicKey),
            createdAt: mention.createdAt,
            replacedAt: null
          }
        }
      })
      let failed: unknown
      try {
        if (reader === 'active history') await openPending(ctx, state)
        else await syncMentionRanks(ctx, state, false)
      } catch (error) {
        failed = error
      }
      expect(failed).equals(failure)
      expect(detached).length(0)
      const loaded = await store.load(ctx.userId)
      expect(loaded?.mentionScans?.[scope]).deep.equals(cursor)
      const earned = { id: mention.id, sentAt: mention.createdAt }
      expect(loaded?.mentionRanks?.[scope]).deep.equals({ [sender]: earned })
      posts[0] = { ...mention, clearedAt: later.createdAt, ciphertext: '' }
      offline = false
      const reload = newConversationState({ ...state.summary, lastSeq: 3 })
      reload.epochs = state.epochs
      reload.epochsAfter = state.epochsAfter
      ctx.memory.conversations.set(room, reload)
      ctx.keys = new KeyHolder(store, loaded!)
      await syncMentionRanks(ctx, reload, false)
      expect(cursors).deep.equals(
        reader === 'background scan' ? [0, 1, 1] : [0, 1]
      )
      expect(ctx.keys.record.mentionScans?.[scope].through).equals(3)
      expect(ctx.keys.record.mentionRanks?.[scope]).deep.equals({
        [sender]: earned
      })
    })

  for (const change of ['block', 'membership', 'account'])
    it(`discards an in-flight mention when its ${change} changes during verification`, async () => {
      const { ctx, state, identityKeys } = fixture()
      const room = state.summary.id
      const sender = userIdOfGumbo(2)
      const key = new Uint8Array(32).fill(9)
      await ctx.keys.update(record => withEpochKey(record, room, 1, key))
      state.summary.memberCount = 3
      ctx.memory.conversations.set(room, state)
      ctx.client.chatMessages = async () => [
        signedPage(ctx, identityKeys, key, sender)(
          1,
          'Practice',
          undefined,
          undefined,
          [ctx.userId]
        )
      ]
      ctx.identities = new IdentityCache({
        chatIdentity: async id => {
          if (change === 'block') {
            ctx.memory.blockedUserIds.add(sender)
            ctx.memory.blockRevision++
          } else if (change === 'membership') state.memberRevision = 1
          else ctx.live = () => false
          return {
            id,
            userId: sender,
            publicKey: b64(identityKeys.publicKey),
            createdAt: '2027-01-01T00:00:00Z',
            replacedAt: null
          }
        }
      })
      expect(await syncMentionRanks(ctx, state, false)).equals(false)
      expect(state.pendingMentions?.size).equals(0)
      expect(ctx.keys.record.mentionRanks).equals(undefined)
      expect(ctx.keys.record.mentionScans).equals(undefined)
    })

  it('rechecks the authoritative mention interval after an unblock instead of certifying its older empty cached page', async () => {
    const { ctx, state, identityKeys } = fixture()
    const room = state.summary.id
    const sender = userIdOfGumbo(2)
    const epochKey = new Uint8Array(32).fill(7)
    await ctx.keys.update(record => withEpochKey(record, room, 1, epochKey))
    const id = newMessageId()
    const kind = 'post'
    const sealed = sealMessage({
      conversationId: room,
      epoch: 1,
      messageId: id,
      senderUserId: sender,
      kind,
      epochKey,
      identitySecretKey: identityKeys.secretKey,
      plaintext: new TextEncoder().encode(
        JSON.stringify({
          type: 'text',
          body: 'Practice',
          attachments: [],
          mentions: [ctx.userId]
        })
      )
    })
    const mention: ChatMessage = {
      id,
      conversationId: room,
      seq: 1,
      epoch: 1,
      senderUserId: sender,
      senderIdentityId: 'cid_sender',
      kind,
      targetIds: null,
      attachmentIds: [],
      clearedAt: null,
      createdAt: '2027-03-04T00:00:00Z',
      nonce: b64(sealed.nonce),
      ciphertext: b64(sealed.ciphertext),
      signature: b64(sealed.signature)
    }
    ctx.identities = new IdentityCache({
      chatIdentity: async () => ({
        id: 'cid_sender',
        userId: sender,
        publicKey: b64(identityKeys.publicKey),
        createdAt: mention.createdAt,
        replacedAt: null
      })
    })
    let online = true
    ctx.client = testCachingClient({
      userId: ctx.userId,
      fetch: async () => {
        if (!online) throw new TypeError('Offline')
        return new Response(
          JSON.stringify(ctx.memory.blockedUserIds.has(sender) ? [] : [mention])
        )
      }
    })
    ctx.memory.conversations.set(room, state)
    state.summary.memberCount = 3
    const scope = JSON.stringify([ctx.client.baseUrl, room])
    ctx.memory.blockedUserIds.add(sender)
    await syncMentionRanks(ctx, state, false)
    const before = ctx.keys.record.mentionScans?.[scope]
    expect(before?.through).equals(1)
    ctx.memory.blockedUserIds.clear()
    ctx.memory.blockRevision++
    online = false
    let failure: unknown
    try {
      await syncMentionRanks(ctx, state, false)
    } catch (error) {
      failure = error
    }
    expect(failure).instanceOf(HttpError)
    expect(ctx.keys.record.mentionScans?.[scope]).deep.equals(before)
    expect(
      await ctx.client.chatMessages(room, { after: 0, before: 2, limit: 50 })
    ).deep.equals([])
    online = true
    await syncMentionRanks(ctx, state, false)
    expect(ctx.keys.record.mentionRanks?.[scope]?.[sender]).deep.equals({
      id,
      sentAt: mention.createdAt
    })
    expect(ctx.keys.record.mentionScans?.[scope]?.visibility).not.equals(
      before?.visibility
    )
  })

  it('refreshes an already-scanned tab after another tab saves the earned rank of a deleted original', async () => {
    const first = fixture()
    const second = fixture()
    const room = first.state.summary.id
    const sender = userIdOfGumbo(2)
    const stamp = '2027-04-11T12:00:00.000Z'
    const factory = new IDBFactory()
    const account = first.ctx.keys.record
    await webKeyStore({ indexedDB: factory }).save(account)
    const tabs = [first, second].map(({ ctx, state }) => {
      const store = webKeyStore({ indexedDB: factory })
      ctx.keys = new KeyHolder(store, account)
      ctx.trackGroupMentions = true
      state.summary.memberCount = 3
      const direct = {
        ...state.summary,
        id: 'cnv_other',
        memberCount: 2,
        lastPostAt: '2027-04-10T12:00:00.000Z'
      }
      ctx.memory.conversations.set(room, state)
      ctx.memory.setList([state.summary, direct])
      ctx.client.chatBlocks = async () => []
      ctx.client.chatConversations = async () => [state.summary, direct]
      ctx.client.chatMembers = async () => []
      const engine = new ChatEngine({
        client: ctx.client,
        userId: ctx.userId,
        store,
        trackGroupMentions: true,
        device: { platform: 'web', name: 'Fixture' }
      })
      Object.assign(engine, {
        context: ctx,
        memory: ctx.memory,
        blockPolicyPending: false
      })
      return engine
    })
    const post: ChatMessage = {
      conversationId: room,
      id: newMessageId(),
      seq: 1,
      epoch: 1,
      senderUserId: sender,
      senderIdentityId: 'cid_test',
      kind: 'post',
      targetIds: null,
      attachmentIds: [],
      nonce: '',
      ciphertext: '',
      signature: '',
      clearedAt: stamp,
      createdAt: stamp
    }
    try {
      second.ctx.client.chatMessages = async () => [post]
      await syncMentionRanks(second.ctx, second.state, false)
      const order = (engine: ChatEngine): string[] =>
        groupChats(engine.conversations())[0].chats.map(chat => chat.id)
      expect(order(tabs[1])).deep.equals(['cnv_other', room])
      first.state.pendingMentions = new Map([
        [sender, { id: post.id, sentAt: stamp }]
      ])
      await openPending(first.ctx, first.state)
      expect(order(tabs[0])).deep.equals([room, 'cnv_other'])
      expect(order(tabs[1])).deep.equals(['cnv_other', room])
      second.ctx.client.chatMessages = async () => {
        throw new Error('Current checkpoint must avoid replay')
      }
      await tabs[1].refresh()
      await tabs[1].idle()
      expect(order(tabs[1])).deep.equals([room, 'cnv_other'])
    } finally {
      for (const tab of tabs) tab.stop()
    }
  })

  it('remembers readable original mentions per sender after deletion, block, reload and cutoff changes', async () => {
    const { ctx, state } = fixture()
    const by = (n: number): string => userIdOfGumbo(n)
    const at = (n: number): string =>
      new Date(Date.UTC(2027, 0, n)).toISOString()
    state.summary.memberCount = 4
    ctx.memory.conversations.set(state.summary.id, state)
    const engine = new ChatEngine({
      client: ctx.client,
      store: {
        exists: async () => true,
        load: async () => ctx.keys.record,
        save: async () => {},
        wipe: async () => {}
      },
      userId: ctx.userId,
      device: { platform: 'web', name: 'Fixture' }
    })
    Object.assign(engine, {
      context: ctx,
      memory: ctx.memory,
      blockPolicyPending: false
    })
    for (const [seq, sender, targets] of [
      [1, 2, [1]],
      [2, 3, [1]],
      [3, 3, [2]],
      [4, 4, []],
      [5, 1, [1]]
    ] as const) {
      const id = 'msg_' + seq
      state.envelopes.set(seq, {
        id,
        seq,
        epoch: 1,
        kind: 'post',
        createdAt: at(seq),
        senderUserId: by(sender),
        conversationId: state.summary.id,
        senderIdentityId: 'cid_test',
        targetIds: null,
        nonce: '',
        ciphertext: '',
        signature: '',
        attachmentIds: [],
        clearedAt: null
      })
      state.opened.set(id, {
        status: 'ok',
        replacedIdentity: false,
        content: {
          type: 'text',
          body: '@Viewer',
          mentions: targets.map(by),
          attachments: []
        }
      })
    }
    const item = (): ReturnType<ChatEngine['conversations']>[number] =>
      engine.conversations()[0]
    await openPending(ctx, state)
    expect(ctx.keys.record.mentionRanks).equals(undefined)
    ctx.trackGroupMentions = true
    state.summary.memberCount = 2
    await openPending(ctx, state)
    expect(ctx.keys.record.mentionRanks).equals(undefined)
    state.summary.memberCount = 4
    const save = ctx.keys.updateMentions.bind(ctx.keys)
    ctx.keys.updateMentions = async () => {
      throw new Error('Storage busy')
    }
    const errors: unknown[] = []
    ctx.memory.subscribe(event => {
      if (event.type === 'error') errors.push(event.error)
    })
    await openPending(ctx, state)
    expect(errors).length(1)
    expect(state.opened.size).equals(5)
    expect(item().lastMentionAt).equals(at(2))
    ctx.memory.blockedUserIds.add(by(3))
    expect(item().lastMentionAt).equals(at(1))
    state.summary.hiddenBefore = at(3)
    expect(item().lastMentionAt).equals(null)
    ctx.memory.blockedUserIds.clear()
    state.summary.hiddenBefore = null
    // The original can disappear before the write is retried.
    state.opened.delete('msg_2')
    state.envelopes.delete(2)
    ctx.keys.updateMentions = save
    await openPending(ctx, state)
    expect(item()).includes({
      lastOwnPostAt: at(5),
      lastMentionAt: at(2),
      lastPostAt: at(5)
    })
    await openPending(ctx, state)
    state.envelopes.clear()
    state.opened.clear()
    const saved = recordToJson(ctx.keys.record)
    expect(saved).not.includes('@Viewer')
    await ctx.keys.replace(async () => recordFromJson(saved))
    expect(item().lastMentionAt).equals(at(2))
    ctx.memory.blockedUserIds.add(by(3))
    expect(item().lastMentionAt).equals(at(1))
    ctx.memory.blockedUserIds.clear()
    expect(item().lastMentionAt).equals(at(2))
    state.summary.memberCount = 2
    expect(item().lastMentionAt).equals(null)
    ctx.memory.setList([
      { ...state.summary, memberCount: 4, hiddenBefore: at(3) }
    ])
    expect(item().lastMentionAt).equals(null)
    expect(ctx.memory.state(state.summary.id)).not.equals(state)
    ctx.memory.setList([{ ...state.summary, memberCount: 4 }])
    Object.assign(engine, {
      options: {
        client: { baseUrl: 'https://another.example.test' },
        userId: ctx.userId
      }
    })
    expect(item().lastMentionAt).equals(null)
    engine.stop()
  })
})

describe('restoring readable chat pages from the local document store', () => {
  for (const source of ['retained', 'ordinary']) {
    it(`withholds an unresolved author's earlier wording and quoted excerpt when a search hit opens from ${source} pages`, async () => {
      const { ctx, state, room, engine, post } = await savedSearchChat()
      const first = post(2, 'Earlier wording')
      const tail = post(10, 'Latest announcement')
      const peer = userIdOfGumbo(2)
      const peerKeys = newIdentityKey()
      const peerPost = signedPage(
        ctx,
        peerKeys,
        new Uint8Array(32).fill(7),
        peer
      )
      const reply = {
        ...peerPost(3, 'Readable reply', undefined, {
          id: first.id,
          authorId: ctx.userId,
          snippet: 'Earlier wording'
        }),
        senderIdentityId: 'cid_peer'
      }
      const self = ctx.keys.record.identity!
      ctx.identities = new IdentityCache({
        chatIdentity: async id => ({
          id,
          userId: id === self.id ? ctx.userId : peer,
          publicKey: b64(
            id === self.id ? self.keys.publicKey : peerKeys.publicKey
          ),
          createdAt: first.createdAt,
          replacedAt: null
        })
      })
      const laterKey = new Uint8Array(32).fill(8)
      const edit = signedPage(
        ctx,
        self.keys,
        laterKey,
        ctx.userId,
        2
      )(11, 'Revised wording', first.id)
      state.envelopes.set(tail.seq, tail)
      if (source === 'ordinary') {
        state.envelopes.set(first.seq, first)
        state.envelopes.set(reply.seq, reply)
      }
      state.synced = true
      state.newestSeq = tail.seq
      state.oldestSeq = source === 'ordinary' ? first.seq : tail.seq
      state.summary = { ...state.summary, lastSeq: edit.seq }
      ctx.client.cachedChatMessages = async (_owner, _id, observed) => {
        observed?.(edit.seq)
        return [first, reply, edit]
      }
      try {
        await openPending(ctx, state)
        engine.prepareSearchMembers()
        await engine.idle()
        const hits = searchCachedChats(
          engine.chatSearchSource().conversations,
          'Readable reply'
        )
        expect(hits).length(1)
        expect(hits[0]).includes({ kind: 'message', messageId: reply.id })
        engine.revealCachedSearchMessage(room, reply.id)
        const view = engine.view(room)!
        expect(view.messages.map(row => row.id)).deep.equals([reply.id])
        expect(view.messages[0].quote).includes({ status: 'unavailable' })
        expect(view.messages[0].quote?.snippet).not.equals('Earlier wording')
        expect(view.conversation.previewReadable).equals(false)

        state.epochsAfter = 2
        const epoch = state.epochs.get(1)!
        state.epochs.set(2, { ...epoch, record: { ...epoch.record, epoch: 2 } })
        await ctx.keys.update(record => withEpochKey(record, room, 2, laterKey))
        await openPending(ctx, state)
        const resolved = engine.view(room)!
        expect(resolved.messages.find(row => row.id === first.id)?.body).equals(
          'Revised wording'
        )
        expect(
          resolved.messages.find(row => row.id === reply.id)?.quote?.snippet
        ).equals('Revised wording')
        expect(resolved.conversation.preview).equals('Latest announcement')
        expect(resolved.messages.some(row => row.id === tail.id)).equals(
          source === 'ordinary'
        )
      } finally {
        engine.stop()
      }
    })
  }

  it('shares a failed signing identity across saved rooms until Retry and rechecks forgotten identities', async () => {
    const { ctx, state, room, engine, post } = await savedSearchChat()
    const nextRoom = 'cnv_other'
    const next = newConversationState({ ...state.summary, id: nextRoom })
    next.epochsAfter = state.epochsAfter
    next.epochs = state.epochs
    ctx.memory.conversations.set(nextRoom, next)
    const key = new Uint8Array(32).fill(7)
    await ctx.keys.update(record => withEpochKey(record, nextRoom, 1, key))
    const self = ctx.keys.record.identity!
    const peer = userIdOfGumbo(2)
    const peerKeys = newIdentityKey()
    const peerPost = (id: string): ChatMessage => ({
      ...signedPage(ctx, peerKeys, key, peer, 1, id)(3, 'Peer practice'),
      senderIdentityId: 'cid_peer'
    })
    const first = [
      post(1, 'Practice one'),
      post(2, 'Practice two'),
      peerPost(room)
    ]
    const later = [
      signedPage(
        ctx,
        self.keys,
        key,
        ctx.userId,
        1,
        nextRoom
      )(1, 'Later practice'),
      peerPost(nextRoom)
    ]
    ctx.client.cachedChatMessages = async (_owner, id) => {
      if (id === room) return first
      // A safety-number change invalidates successful reads, even mid-import.
      ctx.identities.forgetUser(peer)
      return later
    }
    let offline = true
    const reads: string[] = []
    ctx.identities = new IdentityCache({
      chatIdentity: async id => {
        reads.push(id)
        if (id === self.id && offline)
          throw new HttpError('offline', 'Disconnected')
        return {
          id,
          userId: id === self.id ? ctx.userId : peer,
          publicKey: b64(
            id === self.id ? self.keys.publicKey : peerKeys.publicKey
          ),
          createdAt: first[0].createdAt,
          replacedAt: null
        }
      }
    })
    const hits = (): string[] =>
      searchCachedChats(engine.chatSearchSource().conversations, 'practice')
        .filter(hit => hit.kind === 'message')
        .map(hit => hit.messageId)
    try {
      engine.prepareSearchMembers()
      await engine.idle()
      expect(reads).deep.equals([self.id, 'cid_peer', 'cid_peer'])
      expect(hits()).to.have.members([first[2].id, later[1].id])
      expect(engine.chatSearchSource().failed).equals(true)
      offline = false
      engine.prepareSearchMembers()
      await engine.idle()
      expect(reads).length(3)
      engine.prepareSearchMembers(true)
      await engine.idle()
      expect(reads).deep.equals([self.id, 'cid_peer', 'cid_peer', self.id])
      expect(hits()).to.have.members([...first, ...later].map(row => row.id))
      expect(engine.chatSearchSource().failed).equals(false)
    } finally {
      engine.stop()
    }
  })

  it('reads missing epochs once per room, opens independent posts and retries the failed read on demand', async () => {
    const { ctx, state, room, engine, post } = await savedSearchChat()
    const identity = ctx.keys.record.identity!
    const key = new Uint8Array(32).fill(8)
    await ctx.keys.update(record => withEpochKey(record, room, 2, key))
    const newer = signedPage(ctx, identity.keys, key, ctx.userId, 2)
    const rows = [newer(1, 'First'), newer(2, 'Second'), post(3, 'Third')]
    const other = newConversationState({ ...state.summary, id: 'cnv_other' })
    ctx.memory.conversations.set(other.summary.id, other)
    const rooms: string[] = []
    ctx.client.cachedChatMessages = async (_owner, id) => {
      rooms.push(id)
      return id === room ? rows : []
    }
    let reads = 0
    let offline = true
    ctx.client.chatEpochs = async (id, after) => {
      expect([id, after]).deep.equals([room, 1])
      reads++
      if (offline) throw new HttpError('offline', 'Disconnected')
      return {
        epochs: [
          {
            ...state.epochs.get(1)!.record,
            epoch: 2,
            chainBreak: true,
            signature: b64(
              signEpoch(
                { conversationId: room, epoch: 2, previousKeyBox: null },
                identity.keys.secretKey
              )
            )
          }
        ],
        boxes: [],
        latest: 2,
        needsRotation: false,
        noHolder: false
      }
    }
    const bodies = (): string[] =>
      engine
        .chatSearchSource()
        .conversations.flatMap(chat => chat.messages.map(row => row.body))
    try {
      engine.prepareSearchMembers()
      await engine.idle()
      expect(reads).equals(1)
      expect(rooms).deep.equals([room, other.summary.id])
      expect(bodies()).deep.equals(['Third'])
      expect(engine.chatSearchSource().failed).equals(true)
      offline = false
      engine.prepareSearchMembers()
      await engine.idle()
      expect(reads).equals(1)
      engine.prepareSearchMembers(true)
      await engine.idle()
      expect(reads).equals(2)
      expect(engine.chatSearchSource().failed).equals(false)
      expect(bodies()).to.have.members(['First', 'Second', 'Third'])
    } finally {
      engine.stop()
    }
  })

  it('waits for an explicit history boundary before importing older-format saved pages', async () => {
    const { ctx, state, room, engine, post } = await savedSearchChat()
    const old = post(1, 'Before membership')
    const allowed = post(2, 'After membership')
    const summary = { ...state.summary, lastSeq: 2 }
    let pageReads = 0
    ctx.client.cachedChatMessages = async (_user, _id, observed) => {
      pageReads++
      observed?.(2)
      return [old, allowed]
    }
    try {
      ctx.memory.setList([{ ...summary, hiddenBefore: undefined }])
      engine.prepareSearchMembers()
      await engine.idle()
      expect(pageReads).equals(0)
      expect(engine.chatSearchSource().conversations[0].messages).deep.equals(
        []
      )
      ctx.memory.setList([{ ...summary, hiddenBefore: allowed.createdAt }])
      const current = ctx.memory.state(room)!
      current.epochsAfter = state.epochsAfter
      current.epochs = state.epochs
      engine.prepareSearchMembers()
      await engine.idle()
      expect(pageReads).equals(1)
      expect(
        engine.chatSearchSource().conversations[0].messages.map(row => row.body)
      ).deep.equals(['After membership'])
    } finally {
      engine.stop()
    }
  })

  it('checks document-only history against a newer summary before delivering its original, and retries failed change reads', async () => {
    const { ctx, state, room, engine, post } = await savedSearchChat()
    const first = post(2, 'Original wording')
    const change = post(51, 'Updated wording', first.id)
    const unrelated = post(50, 'Server only')
    state.summary = { ...state.summary, lastSeq: 51 }
    ctx.client.cachedChatMessages = async (
      _owner,
      _id,
      observed,
      visibility
    ) => {
      expect(visibility).equals(JSON.stringify([null, []]))
      observed?.(49)
      return [first]
    }
    let entered!: () => void
    const requested = new Promise<void>(resolve => {
      entered = resolve
    })
    let release!: () => void
    const waiting = new Promise<void>(resolve => {
      release = resolve
    })
    let fail = true
    const reads: number[] = []
    ctx.client.readChatHistoryChanges = async (id, page, visibility) => {
      expect(visibility).equals(JSON.stringify([null, []]))
      expect(id).equals(room)
      expect(page.before).equals(52)
      reads.push(page.after!)
      entered()
      await waiting
      if (fail) throw new HttpError('offline', 'Disconnected')
      return [unrelated, change]
    }
    const matches = (text: string): ReturnType<typeof searchCachedChats> =>
      searchCachedChats(engine.chatSearchSource().conversations, text)
    try {
      engine.prepareSearchMembers()
      await requested
      expect(engine.chatSearchSource()).includes({
        loading: true,
        failed: false
      })
      expect(matches('Original wording')).deep.equals([])
      release()
      await engine.idle()
      expect(engine.chatSearchSource()).includes({
        loading: false,
        failed: true
      })
      expect(matches('Original wording')).deep.equals([])
      fail = false
      engine.prepareSearchMembers(true)
      await engine.idle()
      expect(engine.chatSearchSource()).includes({
        loading: false,
        failed: false
      })
      expect(matches('Updated wording')).length(1)
      expect(matches('Original wording')).deep.equals([])
      expect(matches('Server only')).deep.equals([])
      expect(reads).deep.equals([49, 49])
    } finally {
      engine.stop()
    }
  })

  it('restarts an interrupted retained decrypt after an unchanged block confirmation', async () => {
    const { ctx, room, engine, post } = await savedSearchChat()
    const first = post(1, 'Practice notes')
    let reads = 0
    ctx.client.cachedChatMessages = async () => {
      reads++
      return [first]
    }
    const identity = ctx.identities.get.bind(ctx.identities)
    let entered!: () => void
    const requested = new Promise<void>(resolve => {
      entered = resolve
    })
    let release!: () => void
    const waiting = new Promise<void>(resolve => {
      release = resolve
    })
    ctx.identities.get = async id => {
      entered()
      await waiting
      return await identity(id)
    }
    const policy = engine as unknown as {
      awaitBlockPolicy: () => void
      applyBlocks: (blocks: []) => void
    }
    try {
      engine.prepareSearchMembers()
      await requested
      policy.awaitBlockPolicy()
      release()
      await engine.idle()
      expect(engine.chatSearchSource()).includes({
        loading: true,
        failed: false
      })
      policy.applyBlocks([])
      engine.prepareSearchMembers()
      await engine.idle()
      expect(reads).equals(2)
      expect(
        engine
          .chatSearchSource()
          .conversations.find(row => row.chat.id === room)
          ?.messages.map(row => row.body)
      ).deep.equals(['Practice notes'])
    } finally {
      engine.stop()
    }
  })

  it('rechecks a held change interval under the new block policy before showing its wording', async () => {
    const { ctx, state, engine } = await savedSearchChat()
    const blocked = userIdOfGumbo(3)
    const signer = newIdentityKey()
    const post = signedPage(ctx, signer, new Uint8Array(32).fill(7), blocked)
    const original = post(1, 'Earlier topic')
    const removal: ChatMessage = {
      ...post(4, ''),
      kind: 'moderatorDelete',
      targetIds: ['msg_removed']
    }
    const edit = post(8, 'Current topic', original.id)
    ctx.identities = new IdentityCache({
      chatIdentity: async id => ({
        id,
        userId: blocked,
        publicKey: b64(signer.publicKey),
        createdAt: original.createdAt,
        replacedAt: null
      })
    })
    ctx.memory.blockedUserIds.add(blocked)
    state.summary = { ...state.summary, kind: 'teamMembers', lastSeq: 10 }
    state.members = []
    const reads: string[] = []
    ctx.client.cachedChatMessages = async (_viewer, _room, observed) => {
      observed?.(original.seq)
      return [original, removal]
    }
    ctx.client.readChatHistoryChanges = async (_room, _page, visibility) => {
      reads.push(visibility!)
      return ctx.memory.blockedUserIds.has(blocked) ? [] : [edit]
    }
    const matches = (term: string): number =>
      searchCachedChats(engine.chatSearchSource().conversations, term).length
    try {
      engine.prepareSearchMembers()
      await engine.idle()
      expect(matches('Earlier topic')).equals(0)
      expect(state.envelopes.has(removal.seq)).equals(true)
      const policy = engine as unknown as { applyBlocks: (blocks: []) => void }
      policy.applyBlocks([])
      expect(matches('Earlier topic')).equals(0)
      engine.prepareSearchMembers()
      await engine.idle()
      expect(reads).deep.equals([
        JSON.stringify([null, [blocked]]),
        JSON.stringify([null, []])
      ])
      expect(matches('Current topic')).equals(1)
      expect(matches('Earlier topic')).equals(0)
    } finally {
      engine.stop()
    }
  })

  it('retires all results after a denied epoch even if an earlier retained original failed transiently', async () => {
    const { ctx, state, room, engine, post } = await savedSearchChat()
    const first = post(1, 'Practice')
    const second = { ...post(2, 'Second'), epoch: 2 }
    state.summary = { ...state.summary, lastSeq: 2 }
    await ctx.keys.update(record =>
      withEpochKey(record, room, 2, new Uint8Array(32).fill(8))
    )
    ctx.client.cachedChatMessages = async (_owner, _id, observed) => {
      observed?.(2)
      return [first, second]
    }
    ctx.identities.get = async () => {
      throw new HttpError('offline', 'Disconnected')
    }
    ctx.client.chatEpochs = async () => {
      throw new HttpError('notFound', 'Membership ended')
    }
    try {
      engine.prepareSearchMembers()
      await engine.idle()
      expect(ctx.memory.conversations.has(room)).equals(false)
      expect(engine.chatSearchSource().conversations).deep.equals([])
    } finally {
      engine.stop()
    }
  })

  it('checks an unsequenced hint received while the only saved original is still in the document store', async () => {
    const { ctx, room, engine, post } = await savedSearchChat()
    const first = post(1, 'Original topic')
    ctx.client.cachedChatMessages = async () => [first]
    const change = post(3, 'Revised topic', first.id)
    let reads = 0
    ctx.client.readChatHistoryChanges = async (id, page) => {
      expect(id).equals(room)
      expect(page).includes({ after: 1, before: undefined })
      reads++
      return [change]
    }
    try {
      const hints = engine as unknown as {
        hint: (event: {
          type: 'chat'
          kind: 'message'
          conversationId: string
        }) => void
      }
      hints.hint({ type: 'chat', kind: 'message', conversationId: room })
      engine.prepareSearchMembers()
      await engine.idle()
      expect(reads).equals(1)
      expect(
        engine.chatSearchSource().conversations[0].messages.map(row => row.body)
      ).deep.equals(['Revised topic'])
    } finally {
      engine.stop()
    }
  })

  it('reconciles a hint whose relist finishes while the first saved original is decrypting', async () => {
    const { ctx, state, room, engine, post } = await savedSearchChat()
    const original = post(1, 'Original topic')
    const edit = post(3, 'Revised topic', original.id)
    state.summary = { ...state.summary, kind: 'teamMembers' }
    ctx.memory.setList([state.summary])
    state.members = []
    ctx.client.chatBlocks = async () => []
    ctx.client.chatConversations = async () => [state.summary]
    ctx.client.cachedChatMessages = async () => [original]
    const reads: number[] = []
    ctx.client.readChatHistoryChanges = async (_room, page) => {
      reads.push(page.after!)
      expect(page.before).equals(undefined)
      return [edit]
    }
    let entered!: () => void
    const decrypting = new Promise<void>(resolve => {
      entered = resolve
    })
    let release!: () => void
    const held = new Promise<void>(resolve => {
      release = resolve
    })
    const identity = ctx.identities.get.bind(ctx.identities)
    ctx.identities.get = async id => {
      entered()
      await held
      return await identity(id)
    }
    const bodies = (): string[] =>
      engine
        .chatSearchSource()
        .conversations.flatMap(row => row.messages.map(message => message.body))
    const published: string[] = []
    engine.subscribe(() => published.push(...bodies()))
    const socket = engine as unknown as {
      hint: ChatSocketListener
      serial: (key: string, run: () => Promise<void>) => Promise<void>
    }
    try {
      engine.prepareSearchMembers()
      await decrypting
      expect(state.envelopes.size).equals(0)
      socket.hint({
        type: 'chat',
        kind: 'message',
        conversationId: room,
        at: edit.createdAt
      })
      await socket.serial('relist', async () => {})
      expect(ctx.memory.acceptedList).greaterThan(0)
      release()
      await engine.idle()
      expect(reads).deep.equals([original.seq])
      expect(bodies()).deep.equals(['Revised topic'])
      expect(published).not.includes('Original topic')
    } finally {
      release()
      engine.stop()
    }
  })

  for (const reader of ['open', 'active refresh'] as const)
    it(`checks changes between saved originals and the first tail on ${reader}, including after failure`, async () => {
      const { ctx, state, room, engine, post } = await savedSearchChat()
      ctx.memory = new ChatMemory(undefined, () => true)
      ctx.memory.conversations.set(room, state)
      Object.assign(engine, { memory: ctx.memory })
      const edited = post(1, 'Original schedule')
      const removed = post(2, 'Canceled practice')
      const change = post(6, 'Updated schedule', edited.id)
      const deletion: ChatMessage = {
        ...post(7, ''),
        kind: 'delete',
        targetIds: [removed.id]
      }
      const tail = [post(11, 'Tail one'), post(12, 'Tail two')]
      ctx.pageSize = 2
      state.summary = { ...state.summary, lastSeq: 5 }
      ctx.client.cachedChatMessages = async (_user, _id, observed) => {
        observed?.(5)
        return [edited, removed]
      }
      ctx.client.chatMembers = async () => []
      ctx.client.chatLog = async () => []
      ctx.client.chatEpochs = async () => ({
        epochs: [],
        boxes: [],
        latest: 1,
        needsRotation: false,
        noHolder: false
      })
      ctx.client.chatReads = async () => []
      ctx.client.chatPins = async () => []
      const ordinary: Array<number | undefined> = []
      ctx.client.chatMessages = async (_id, page = {}, fresh) => {
        expect(fresh).equals(true)
        ordinary.push(page.after)
        return page.after == null ? tail : []
      }
      const scans: number[] = []
      let started!: () => void
      const scanning = new Promise<void>(resolve => {
        started = resolve
      })
      let release!: () => void
      const waiting = new Promise<void>(resolve => {
        release = resolve
      })
      let offline = true
      ctx.client.readChatHistoryChanges = async (_id, page) => {
        scans.push(page.after!)
        expect(page.before).equals(13)
        if (page.after === 5) {
          started()
          await waiting
          return [change, deletion]
        }
        if (offline) throw new HttpError('offline', 'Disconnected')
        return []
      }
      const bodies = (): string[] =>
        engine.chatSearchSource().conversations[0].messages.map(row => row.body)
      const published: string[] = []
      try {
        engine.prepareSearchMembers()
        await engine.idle()
        expect(bodies()).to.have.members([
          'Original schedule',
          'Canceled practice'
        ])
        expect(state.searchCheckedThrough).equals(5)
        expect(state.synced).equals(false)
        engine.revealCachedSearchMessage(room, edited.id)
        expect(
          engine.view(room)!.messages.map(row => row.body)
        ).to.have.members(['Original schedule', 'Canceled practice'])
        ctx.memory.setList([{ ...state.summary, lastSeq: 12 }])
        expect(bodies()).deep.equals([])
        engine.subscribe(() => published.push(...bodies()))
        const sync = engine as unknown as {
          syncParts: (id: string, parts: Set<'messages'>) => Promise<void>
        }
        const read = async (): Promise<void> => {
          if (reader === 'open') await engine.open(room)
          else await sync.syncParts(room, new Set(['messages']))
        }
        const firstRead = read().catch((error: unknown) => error)
        await scanning
        const expectWithheld = (): void => {
          expect(engine.view(room)!.messages).deep.equals([])
          expect(engine.conversations()[0].preview).equals(undefined)
          expect(bodies()).deep.equals([])
        }
        expectWithheld()
        release()
        const error = await firstRead
        expect(error).instanceOf(HttpError)
        expect(ordinary).deep.equals([undefined, 12])
        expect(state.searchCheckedThrough).equals(5)
        expect(state.searchMessagesPending).equals(true)
        expect(engine.chatSearchSource().failed).equals(true)
        expectWithheld()
        offline = false
        await read()
        expect(scans).deep.equals([5, 7, 5, 7])
        expect(state.searchReconciledFrom).equals(5)
        expect(state.searchCheckedThrough).equals(12)
        expect(state.oldestSeq).equals(11)
        expect(bodies()).to.have.members([
          'Updated schedule',
          '',
          'Tail one',
          'Tail two'
        ])
        expect(engine.conversations()[0].preview).equals('Tail two')
        expect(published).not.includes('Original schedule')
        expect(published).not.includes('Canceled practice')
        expect(engine.view(room)!.messages.map(row => row.body)).to.include(
          'Updated schedule'
        )
      } finally {
        release()
        engine.stop()
      }
    })

  for (const hintFirst of [false, true]) {
    it(`withholds an ordinary search landing through a failed change read when the hint arrives ${hintFirst ? 'before' : 'after'} selection`, async () => {
      const { ctx, state, room, engine, post } = await savedSearchChat()
      const earlier = [
        post(3, 'Original schedule'),
        post(4, 'Canceled practice')
      ]
      const tail = [post(5, 'Tail one'), post(6, 'Tail two')]
      const changes: ChatMessage[] = [
        post(7, 'Updated schedule', earlier[0].id),
        { ...post(8, ''), kind: 'delete', targetIds: [earlier[1].id] }
      ]
      state.summary = { ...state.summary, lastSeq: 6 }
      ctx.pageSize = 2
      ctx.client.chatBlocks = async () => []
      ctx.client.chatConversations = async () => [state.summary]
      ctx.client.chatMembers = async () => []
      ctx.client.chatLog = async () => []
      ctx.client.chatEpochs = async () => ({
        epochs: [],
        boxes: [],
        latest: 1,
        needsRotation: false,
        noHolder: false
      })
      ctx.client.chatReads = async () => []
      ctx.client.chatPins = async () => []
      let phase: 'initial' | 'offline' | 'online' = 'initial'
      let release!: () => void
      const held = new Promise<void>(resolve => {
        release = resolve
      })
      let failedReads = 0
      ctx.client.chatMessages = async (_id, page = {}) => {
        if (page.before === 7) return tail
        if (page.before === 5) return earlier
        if (page.after === 6 && phase === 'offline') {
          await held
          failedReads++
          throw new HttpError('offline', 'Disconnected')
        }
        return page.after === 6 && phase === 'online' ? changes : []
      }
      const bodies = (): string[] =>
        engine.view(room)!.messages.map(row => row.body)
      const published: string[] = []
      const socket = engine as unknown as { hint: ChatSocketListener }
      const hint = (): void => {
        socket.hint({
          type: 'chat',
          kind: 'message',
          conversationId: room,
          at: changes[0].createdAt
        })
      }
      try {
        await engine.open(room)
        await engine.loadEarlier(room)
        if (hintFirst) {
          const distant = post(1, 'First practice')
          await restoreSearchPages(ctx, state, [distant], () => true)
          engine.revealCachedSearchMessage(room, distant.id)
          expect(bodies()).deep.equals(['First practice'])
        } else {
          expect(state.searchOnly).equals(undefined)
        }
        const target = earlier[hintFirst ? 1 : 0]
        expect(
          searchCachedChats(
            engine.chatSearchSource().conversations,
            hintFirst ? 'Canceled practice' : 'Original schedule'
          )
        ).length(1)
        phase = 'offline'
        if (hintFirst) hint()
        engine.revealCachedSearchMessage(room, target.id)
        if (!hintFirst) {
          expect(bodies()).deep.equals([
            'Original schedule',
            'Canceled practice',
            'Tail one',
            'Tail two'
          ])
          hint()
        }
        expect(bodies()).deep.equals([])
        expect(engine.view(room)).includes({
          historyBefore: 3,
          hasEarlier: true
        })
        engine.subscribe(() => published.push(...bodies()))
        release()
        await engine.idle()
        expect(failedReads).greaterThan(0)
        expect(engine.chatSearchSource().failed).equals(true)
        expect(bodies()).deep.equals([])
        phase = 'online'
        await engine.open(room)
        expect(bodies()).deep.equals([
          'Updated schedule',
          '',
          'Tail one',
          'Tail two'
        ])
        expect(engine.view(room)!.messages[1].status).equals('removed')
        expect(published).not.to.include('Original schedule')
        expect(published).not.to.include('Canceled practice')
        engine.close(room)
        hint()
        expect(bodies()).deep.equals([
          'Updated schedule',
          '',
          'Tail one',
          'Tail two'
        ])
      } finally {
        release()
        engine.stop()
      }
    })
  }

  it('keeps the saved window available offline and opens the current tail when Latest can reach the server again', async () => {
    const { ctx, state, room, engine, post } = await savedSearchChat()
    const first = post(1, 'Earlier practice')
    const newest = post(100, 'Current day')
    state.summary = { ...state.summary, lastSeq: 100 }
    ctx.client.cachedChatMessages = async (_owner, _id, observed) => {
      observed?.(100)
      return [first]
    }
    ctx.client.chatMembers = async () => {
      throw new HttpError('offline', 'Disconnected')
    }
    ctx.client.chatMessages = async () => {
      throw new HttpError('offline', 'Disconnected')
    }
    try {
      engine.prepareSearchMembers()
      await engine.idle()
      engine.revealCachedSearchMessage(room, first.id)
      await engine.open(room).catch(() => undefined)
      engine.restoreLatestWindow(room)
      await engine.idle()
      expect(engine.view(room)!.messages.map(row => row.id)).deep.equals([
        first.id
      ])
      ctx.client.chatMessages = async (_id, page = {}) =>
        page.before === 101 ? [newest] : []
      engine.restoreLatestWindow(room)
      await engine.idle()
      expect(engine.view(room)!.messages.map(row => row.id)).deep.equals([
        newest.id
      ])
      engine.revealCachedSearchMessage(room, first.id)
      engine.close(room)
      expect(engine.view(room)!.messages.map(row => row.id)).deep.equals([
        newest.id
      ])
    } finally {
      engine.stop()
    }
  })

  it('opens a distant saved original online with two tail requests, then restores Latest and uses ordinary paging again', async () => {
    const { ctx, state, room, engine, post } = await savedSearchChat()
    const old = post(2, 'Earlier lineup')
    const earlier = post(1, 'First lineup')
    const latestNeighbor = post(9999, 'Previous lineup')
    const newest = post(10000, 'Current lineup')
    ctx.pageSize = 1
    const acknowledged: number[] = []
    ctx.client.markChatRead = async (_id, seq) => {
      acknowledged.push(seq)
      return { seq }
    }
    state.summary = { ...state.summary, lastSeq: 10000, unread: 2 }
    ctx.client.cachedChatMessages = async (_viewer, _id, observed) => {
      observed?.(10000)
      return [old]
    }
    ctx.client.chatMembers = async () => []
    ctx.client.chatLog = async () => []
    ctx.client.chatEpochs = async () => ({
      epochs: [],
      boxes: [],
      latest: 1,
      needsRotation: false,
      noHolder: false
    })
    ctx.client.chatReads = async () => []
    ctx.client.chatPins = async () => []
    const requests: Array<{ after?: number; before?: number }> = []
    ctx.client.chatMessages = async (_id, page = {}) => {
      requests.push(page)
      if (page.before === 10000) return [latestNeighbor]
      if (page.before === 2) return [earlier]
      if (page.before === 10001) return [newest]
      if (page.after === 10000) return []
      throw new Error('Unexpected history request')
    }
    try {
      engine.prepareSearchMembers()
      await engine.idle()
      engine.revealCachedSearchMessage(room, old.id)
      const historical = await engine.open(room)
      expect(historical.messages.map(row => row.id)).deep.equals([old.id])
      expect(requests).deep.equals([
        { before: 10001, limit: 1 },
        { after: 10000, before: undefined, limit: 1 }
      ])
      await engine.markRead(room)
      expect(acknowledged).deep.equals([2])
      expect(state.summary.unread).equals(2)
      expect(state.newestSeq).equals(10000)
      const expanded = await engine.loadEarlier(room)
      expect(expanded.messages.map(row => row.id)).deep.equals([
        earlier.id,
        old.id
      ])
      expect(expanded.hasEarlier).equals(false)
      expect(state.oldestSeq).equals(10000)
      engine.restoreLatestWindow(room)
      expect(engine.view(room)!.messages.map(row => row.id)).deep.equals([
        newest.id
      ])
      expect(engine.view(room)!.hasEarlier).equals(true)
      const tail = await engine.loadEarlier(room)
      expect(tail.messages.map(row => row.id)).deep.equals([
        latestNeighbor.id,
        newest.id
      ])
      expect(tail.historyBefore).equals(9999)
      await engine.markRead(room)
      expect(state.summary.unread).equals(0)
    } finally {
      engine.stop()
    }
  })
  it('opens overlapping retained pages, folds edits and deletions, and opens the contiguous retained window around a result without a history GET', async () => {
    const { ctx, state, identityKeys } = fixture()
    const room = state.summary.id
    const epochKey = new Uint8Array(32).fill(7)
    await ctx.keys.update(record => withEpochKey(record, room, 1, epochKey))
    const original = signedPage(ctx, identityKeys, epochKey)
    const hidden = original(1, 'Practice before cutoff')
    const kept = original(2, 'Practice original')
    const deleted = original(3, 'Practice removed')
    const cleared = original(4, 'Practice cleared')
    const blocked = {
      ...original(6, 'Practice blocked'),
      senderUserId: userIdOfGumbo(3)
    }
    const neighbor = original(5, 'Bring the mitt')
    const edited = original(7, 'Practice rescheduled', kept.id)
    const deletion: ChatMessage = {
      ...original(8, ''),
      kind: 'moderatorDelete',
      senderUserId: blocked.senderUserId,
      targetIds: [deleted.id]
    }
    const inMemory = original(12, 'Practice newest')
    const pages = [
      [hidden, kept, deleted, cleared, neighbor, blocked],
      [
        deleted,
        { ...cleared, clearedAt: cleared.createdAt, ciphertext: '' },
        edited,
        deletion
      ]
    ]
    const requests: string[] = []
    const client = testCachingClient({
      userId: ctx.userId,
      fetch: async url => {
        requests.push(
          typeof url === 'string'
            ? url
            : url instanceof URL
              ? url.href
              : url.url
        )
        const body = pages.shift()
        if (body == null) throw new Error('Unexpected network request')
        return new Response(JSON.stringify(body))
      }
    })
    ctx.client = client
    ctx.memory.conversations.set(room, state)
    ctx.memory.blockedUserIds.add(blocked.senderUserId)
    state.summary.hiddenBefore = kept.createdAt
    state.envelopes.set(inMemory.seq, inMemory)
    await openPending(ctx, state)
    state.newestSeq = state.oldestSeq = inMemory.seq
    state.synced = state.hasEarlier = true
    const engine = searchEngine(ctx)
    try {
      await client.chatMessages(room, { before: 7 })
      await client.chatMessages(room, { after: 2, before: 9 })
      requests.length = 0
      const results = (): string[] =>
        searchCachedChats(
          engine.chatSearchSource().conversations,
          'Practice'
        ).flatMap(hit => (hit.kind === 'message' ? [hit.messageId] : []))
      expect(results()).deep.equals([inMemory.id])
      engine.prepareSearchMembers()
      engine.prepareSearchMembers()
      await engine.idle()
      expect(results()).to.have.members([kept.id, inMemory.id])
      expect(
        searchCachedChats(engine.chatSearchSource().conversations, 'original')
      ).deep.equals([])
      expect(engine.view(room)!.messages.map(row => row.id)).deep.equals([
        inMemory.id
      ])
      engine.revealCachedSearchMessage(room, kept.id)
      expect(
        engine.view(room)!.messages.find(row => row.id === kept.id)?.body
      ).equals('Practice rescheduled')
      expect(engine.view(room)!.messages.map(row => row.id)).to.have.members([
        kept.id,
        deleted.id,
        cleared.id,
        neighbor.id
      ])
      expect([state.newestSeq, state.oldestSeq]).deep.equals([
        inMemory.seq,
        inMemory.seq
      ])
      expect(engine.view(room)!.historyBefore).equals(2)
      expect(requests).deep.equals([])
      pages.push([])
      await engine.loadEarlier(room)
      expect(requests).length(1)
      expect(
        new URL(requests[0], 'https://example.test').searchParams.get('before')
      ).equals('2')
      engine.restoreLatestWindow(room)
      expect(engine.view(room)!.messages.map(row => row.id)).deep.equals([
        inMemory.id
      ])
      expect(engine.view(room)!.historyBefore).equals(inMemory.seq)
      // A temporary verification failure in a later row cannot resurrect a
      // known removal or leave a prior body visible underneath an encrypted edit.
      const pendingEdit = original(16, 'Now in the afternoon', inMemory.id)
      const independent = original(17, 'Practice Tuesday')
      const clearedKept = { ...kept, ciphertext: '', clearedAt: kept.createdAt }
      const lookup = ctx.identities.get.bind(ctx.identities)
      ctx.identities.get = async () => {
        throw new HttpError('offline', 'Disconnected')
      }
      let failure: unknown
      try {
        await restoreSearchPages(
          ctx,
          state,
          [clearedKept, pendingEdit, independent],
          () => true
        )
      } catch (error) {
        failure = error
      }
      expect(failure).instanceOf(HttpError)
      expect(results()).deep.equals([])
      ctx.identities.get = lookup
      await restoreSearchPages(
        ctx,
        state,
        [pendingEdit, independent],
        () => true
      )
      expect(results()).deep.equals([independent.id])
      expect(
        searchCachedChats(engine.chatSearchSource().conversations, 'afternoon')
      ).length(1)
      state.searchMembershipPending = true
      expect(results()).deep.equals([])
      state.searchMembershipPending = false
      state.envelopes.delete(kept.seq)
      state.opened.delete(kept.id)
      // The SQLite read has completed. Switching sessions while a signature is
      // waiting on identity verification must still discard the old user's row.
      const get = ctx.identities.get.bind(ctx.identities)
      let entered!: () => void
      let release!: () => void
      const verifying = new Promise<void>(resolve => {
        entered = resolve
      })
      const resume = new Promise<void>(resolve => {
        release = resolve
      })
      ctx.identities.get = async id => {
        entered()
        await resume
        return await get(id)
      }
      // A new page in the current tab invalidates this room's restored snapshot.
      pages.push([kept])
      await client.chatMessages(room, { after: 1, before: 3 })
      requests.length = 0
      engine.prepareSearchMembers()
      await verifying
      client.token = 'changed-session'
      release()
      await engine.idle()
      expect(state.envelopes.has(kept.seq)).equals(false)
      expect(requests).deep.equals([])
    } finally {
      engine.stop()
    }
  })
})

describe('chat decryption when the crypto core stops', () => {
  it('does not cache a stopped core as an invalid message', async () => {
    const { ctx, state, identityKeys } = fixture()
    const epochKey = new Uint8Array(32).fill(7)
    await ctx.keys.update(record =>
      withEpochKey(record, 'cnv_test', 1, epochKey)
    )
    const content = {
      type: 'text',
      body: 'hello',
      mentions: [],
      attachments: []
    }
    const sealed = sealMessage({
      conversationId: 'cnv_test',
      epoch: 1,
      messageId: 'msg_test',
      senderUserId: userIdOfGumbo(1),
      kind: 'post',
      epochKey,
      identitySecretKey: identityKeys.secretKey,
      plaintext: new TextEncoder().encode(JSON.stringify(content))
    })
    const envelope: ChatMessage = {
      id: 'msg_test',
      conversationId: 'cnv_test',
      seq: 1,
      epoch: 1,
      senderUserId: userIdOfGumbo(1),
      senderIdentityId: 'cid_test',
      kind: 'post',
      targetIds: null,
      nonce: b64(sealed.nonce),
      ciphertext: b64(sealed.ciphertext),
      signature: b64(sealed.signature),
      attachmentIds: [],
      clearedAt: null,
      createdAt: '2027-04-10T12:00:00Z'
    }
    state.envelopes.set(1, envelope)
    await withFailedCore('messageKey', async failure => {
      let caught: unknown
      try {
        await openPending(ctx, state)
      } catch (error) {
        caught = error
      }
      expect(caught).equals(failure)
      expect(state.opened.has(envelope.id)).equals(false)
    })
    await openPending(ctx, state)
    expect(state.opened.get(envelope.id)?.status).equals('ok')
  })

  it('propagates a stopped core while opening an epoch box', async () => {
    const { ctx, state } = fixture()
    await withFailedCore('hpkeOpen', async failure => {
      let caught: unknown
      try {
        await openEpochKeys(ctx, 'cnv_test', state, [
          {
            epoch: 1,
            identityId: 'cid_test',
            pukGeneration: 1,
            box: b64(new Uint8Array(48)),
            grantedByUserId: null
          }
        ])
      } catch (error) {
        caught = error
      }
      expect(caught).equals(failure)
      expect(ctx.keys.record.epochKeys).deep.equals({})
    })
  })

  it('propagates a stopped core while opening the previous epoch', async () => {
    const { ctx, state } = fixture()
    await ctx.keys.update(record =>
      withEpochKey(record, 'cnv_test', 2, new Uint8Array(32))
    )
    state.epochs.set(2, {
      valid: true,
      record: {
        ...state.epochs.get(1)!.record,
        epoch: 2,
        previousKeyBox: b64(new Uint8Array(72))
      }
    })
    await withFailedCore('openPreviousEpochKey', async failure => {
      let caught: unknown
      try {
        await openEpochKeys(ctx, 'cnv_test', state, [])
      } catch (error) {
        caught = error
      }
      expect(caught).equals(failure)
      expect(ctx.keys.record.epochKeys.cnv_test['1']).equals(undefined)
    })
  })
})

describe('opening epoch keys without keeping them', () => {
  it('answers the keys a box and the chain give, and openEpochKeys keeps the same', async () => {
    const { ctx, state } = fixture()
    const record = ctx.keys.record
    const [key1, key2] = [
      new Uint8Array(32).fill(1),
      new Uint8Array(32).fill(2)
    ]
    state.epochs.set(2, {
      valid: true,
      record: {
        ...state.epochs.get(1)!.record,
        epoch: 2,
        previousKeyBox: b64(
          sealPreviousEpochKey({
            conversationId: 'cnv_test',
            epoch: 2,
            epochKey: key2,
            previousEpochKey: key1
          })
        )
      }
    })
    const boxes = [
      {
        epoch: 2,
        identityId: 'cid_test',
        pukGeneration: 1,
        box: b64(
          hpkeSeal(
            'epoch',
            record.puks[0].keys.publicKey,
            epochAad({
              conversationId: 'cnv_test',
              epoch: 2,
              recipientUserId: userIdOfGumbo(1),
              identityId: 'cid_test',
              generation: 1
            }),
            key2
          )
        ),
        grantedByUserId: null
      },
      { ...boxesOf(3), pukGeneration: 2 }
    ]
    const { found, needKeys } = openEpochKey(
      record,
      ctx.userId,
      'cnv_test',
      state,
      boxes
    )
    expect([...found.entries()]).deep.equals([
      [2, key2],
      [1, key1]
    ])
    expect(needKeys).equals(true)
    expect(ctx.keys.record).equals(record)
    expect(record.epochKeys).deep.equals({})
    expect(await openEpochKeys(ctx, 'cnv_test', state, boxes)).deep.equals({
      opened: 2,
      needKeys: true
    })
    expect(ctx.keys.record.epochKeys).deep.equals({
      cnv_test: { '1': b64(key1), '2': b64(key2) }
    })
  })

  it('opens nothing for a device with no identity yet', () => {
    const { ctx, state } = fixture()
    const record = { ...ctx.keys.record, identity: undefined }
    expect(
      openEpochKey(record, ctx.userId, 'cnv_test', state, [boxesOf(1)])
    ).deep.equals({ found: new Map(), needKeys: false })
  })
})

/** A box that opens to nothing, for epoch `epoch`. */
function boxesOf(epoch: number): {
  epoch: number
  identityId: string
  pukGeneration: number
  box: string
  grantedByUserId: null
} {
  return {
    epoch,
    identityId: 'cid_test',
    pukGeneration: 1,
    box: b64(new Uint8Array(48)),
    grantedByUserId: null
  }
}

describe('independent historical box delivery', () => {
  function delivery(): ReturnType<typeof fixture> & {
    cursors: Array<string | undefined>
  } {
    const f = fixture()
    f.ctx.memory.conversations.set('cnv_test', f.state)
    const cursors: Array<string | undefined> = []
    f.ctx.client.chatEpochs = async (_id, _after, query) => {
      cursors.push(query?.boxesAfter)
      return {
        latest: 1,
        needsRotation: false,
        noHolder: false,
        epochs: [],
        boxes: [],
        historyRecoveryVersion: 1,
        freshEpochsEnabled: true,
        ...(query == null
          ? {}
          : { nextBoxesCursor: '9007199254740993', hasMoreBoxes: false })
      }
    }
    return { ...f, cursors }
  }
  it('keeps metadata and bigint delivery cursors independent and serializes concurrent drains', async () => {
    const { ctx, state, cursors } = delivery()
    await Promise.all([
      syncEpochs(ctx, 'cnv_test'),
      syncEpochs(ctx, 'cnv_test')
    ])
    await syncHistoryBoxes(ctx, 'cnv_test')
    // The second call came while the first read ran: one more read follows.
    expect(cursors).deep.equals([undefined, undefined, '0'])
    expect(state.boxesCursor).equals('9007199254740993')
    expect(state.epochsAfter).equals(1)
    await syncEpochs(ctx, 'cnv_test')
    await syncHistoryBoxes(ctx, 'cnv_test')
    expect(cursors.slice(3)).deep.equals([undefined, '9007199254740993'])
  })
  it('keeps current sending available when the historical stream fails, and retries from its cursor', async () => {
    const { ctx, state } = delivery()
    const original = ctx.client.chatEpochs
    let fail = true
    ctx.client.chatEpochs = async (id, after, query) => {
      if (query != null && fail) throw new Error('offline')
      return await original(id, after, query)
    }
    await syncEpochs(ctx, 'cnv_test')
    await syncHistoryBoxes(ctx, 'cnv_test')
    expect(state.latest).equals(1)
    expect(state.freshEpochsEnabled).equals(true)
    expect(state.historyError).equals(true)
    expect(state.boxesCursor).equals('0')
    fail = false
    await syncEpochs(ctx, 'cnv_test')
    await syncHistoryBoxes(ctx, 'cnv_test')
    expect(state.historyError).equals(false)
    expect(state.boxesCursor).equals('9007199254740993')
  })
  it('replays a delivery after a failed key-store write', async () => {
    const { ctx, state } = delivery()
    const record = ctx.keys.record
    let fail = true
    ctx.keys = new KeyHolder(
      {
        load: async () => record,
        exists: async () => true,
        wipe: async () => {},
        save: async () => {
          if (fail) throw new Error('disk full')
        }
      },
      record
    )
    const key = new Uint8Array(32).fill(42)
    const box = {
      epoch: 1,
      identityId: record.identity!.id,
      pukGeneration: 1,
      grantedByUserId: ctx.userId,
      box: b64(
        hpkeSeal(
          'grant',
          record.puks[0].keys.publicKey,
          epochAad({
            conversationId: 'cnv_test',
            epoch: 1,
            recipientUserId: ctx.userId,
            identityId: record.identity!.id,
            generation: 1
          }),
          key
        )
      )
    }
    const original = ctx.client.chatEpochs
    ctx.client.chatEpochs = async (id, after, query) => ({
      ...(await original(id, after, query)),
      boxes: query == null ? [] : [box]
    })
    await syncEpochs(ctx, 'cnv_test')
    await syncHistoryBoxes(ctx, 'cnv_test')
    expect(state.boxesCursor).equals('0')
    expect(ctx.keys.record.epochKeys.cnv_test).equals(undefined)
    fail = false
    await syncEpochs(ctx, 'cnv_test')
    await syncHistoryBoxes(ctx, 'cnv_test')
    expect(state.boxesCursor).equals('9007199254740993')
    expect(ctx.keys.record.epochKeys.cnv_test['1']).equals(b64(key))
  })
  it('does not advance for an unavailable PUK, and rejects a stalled page', async () => {
    const { ctx, state } = delivery()
    ctx.refreshKeys = async () => {}
    const original = ctx.client.chatEpochs
    ctx.client.chatEpochs = async (id, after, query) => ({
      ...(await original(id, after, query)),
      boxes:
        query == null
          ? []
          : [
              {
                epoch: 1,
                identityId: ctx.keys.record.identity!.id,
                pukGeneration: 99,
                box: '',
                grantedByUserId: null
              }
            ]
    })
    await syncEpochs(ctx, 'cnv_test')
    await syncHistoryBoxes(ctx, 'cnv_test')
    expect(state.boxesCursor).equals('0')
    expect(state.historyError).equals(true)
    ctx.client.chatEpochs = async (id, after, query) => ({
      ...(await original(id, after, query)),
      nextBoxesCursor: '0',
      hasMoreBoxes: query != null
    })
    await syncEpochs(ctx, 'cnv_test')
    await syncHistoryBoxes(ctx, 'cnv_test')
    expect(state.historyError).equals(true)
    expect(state.boxesCursor).equals('0')
  })
  it('reads and sends on the current epochs while a historical delivery is held', async () => {
    const { ctx, state } = delivery()
    const original = ctx.client.chatEpochs
    let release: () => void = () => {}
    const held = new Promise<void>(resolve => {
      release = resolve
    })
    ctx.client.chatEpochs = async (id, after, query) => {
      if (query != null) await held
      return await original(id, after, query)
    }
    // The current epochs settle while the historical stream is still held.
    const current = await syncEpochs(ctx, 'cnv_test')
    expect(current.latest).equals(1)
    expect(state.boxesCursor).equals('0')
    expect(await syncEpochs(ctx, 'cnv_test')).equals(state)
    release()
    await syncHistoryBoxes(ctx, 'cnv_test')
    expect(state.boxesCursor).equals('9007199254740993')
  })
  it('unlocks a locked message in place when a later historical delivery opens its key', async () => {
    const { ctx, state, identityKeys } = delivery()
    const record = ctx.keys.record
    const key = new Uint8Array(32).fill(7)
    const sealed = sealMessage({
      conversationId: 'cnv_test',
      epoch: 1,
      messageId: 'msg_history',
      senderUserId: userIdOfGumbo(1),
      kind: 'post',
      epochKey: key,
      identitySecretKey: identityKeys.secretKey,
      plaintext: new TextEncoder().encode(
        JSON.stringify({
          type: 'text',
          body: 'older note',
          mentions: [],
          attachments: []
        })
      )
    })
    state.envelopes.set(1, {
      id: 'msg_history',
      conversationId: 'cnv_test',
      seq: 1,
      epoch: 1,
      senderUserId: userIdOfGumbo(1),
      senderIdentityId: 'cid_test',
      kind: 'post',
      targetIds: null,
      nonce: b64(sealed.nonce),
      ciphertext: b64(sealed.ciphertext),
      signature: b64(sealed.signature),
      attachmentIds: [],
      clearedAt: null,
      createdAt: '2027-04-10T12:00:00Z'
    })
    state.synced = true
    await openPending(ctx, state)
    expect(state.opened.get('msg_history')?.status).equals('locked')
    const box = {
      epoch: 1,
      identityId: record.identity!.id,
      pukGeneration: 1,
      grantedByUserId: ctx.userId,
      box: b64(
        hpkeSeal(
          'grant',
          record.puks[0].keys.publicKey,
          epochAad({
            conversationId: 'cnv_test',
            epoch: 1,
            recipientUserId: ctx.userId,
            identityId: record.identity!.id,
            generation: 1
          }),
          key
        )
      )
    }
    const original = ctx.client.chatEpochs
    ctx.client.chatEpochs = async (id, after, query) => ({
      ...(await original(id, after, query)),
      boxes: query == null ? [] : [box]
    })
    const events: string[] = []
    ctx.memory.emit = event => {
      events.push(event.type)
    }
    await syncEpochs(ctx, 'cnv_test')
    await syncHistoryBoxes(ctx, 'cnv_test')
    expect(state.opened.get('msg_history')?.status).equals('ok')
    expect(events).includes('conversation')
  })
  it('reads the current epochs once, and marks history when their box needs a key it cannot get', async () => {
    const { ctx, state } = delivery()
    let refreshed = 0
    ctx.refreshKeys = async () => {
      refreshed += 1
    }
    const original = ctx.client.chatEpochs
    let current = 0
    ctx.client.chatEpochs = async (id, after, query) => {
      const answer = await original(id, after, query)
      if (query != null) return answer
      current += 1
      return {
        ...answer,
        hasMoreBoxes: true,
        boxes: [
          {
            epoch: 1,
            identityId: ctx.keys.record.identity!.id,
            pukGeneration: 99,
            box: '',
            grantedByUserId: null
          }
        ]
      }
    }
    await syncEpochs(ctx, 'cnv_test')
    expect(current).equals(1)
    expect(refreshed).equals(1)
    expect(state.currentKeysMissing).equals(true)
  })
  it('clears a missing current key on a legacy server once a later read opens it', async () => {
    const { ctx, state } = delivery()
    const engine = new ChatEngine({
      client: ctx.client,
      userId: ctx.userId,
      device: { name: 'Unit device', platform: 'web' },
      store: {
        load: async () => ctx.keys.record,
        save: async () => {},
        exists: async () => true,
        wipe: async () => {}
      }
    })
    Object.assign(engine, { context: ctx, memory: ctx.memory })
    engine.status = 'ready'
    const record = ctx.keys.record
    // The new per-user key reaches this device only after the first read.
    const puk = newPukKey()
    let issued = false
    ctx.refreshKeys = async () => {
      if (!issued) return
      await ctx.keys.update(held => ({
        ...held,
        puks: [...held.puks, { generation: 2, keys: puk }]
      }))
    }
    const key = new Uint8Array(32).fill(5)
    const original = ctx.client.chatEpochs
    ctx.client.chatEpochs = async (id, after, query) => {
      const answer = await original(id, after, query)
      delete answer.historyRecoveryVersion
      return {
        ...answer,
        boxes: [
          {
            epoch: 1,
            identityId: record.identity!.id,
            pukGeneration: 2,
            grantedByUserId: null,
            box: b64(
              hpkeSeal(
                'epoch',
                puk.publicKey,
                epochAad({
                  conversationId: 'cnv_test',
                  epoch: 1,
                  recipientUserId: ctx.userId,
                  identityId: record.identity!.id,
                  generation: 2
                }),
                key
              )
            )
          }
        ]
      }
    }
    await syncEpochs(ctx, 'cnv_test')
    expect(engine.view('cnv_test')!.historyRecovery).equals('retryableError')
    issued = true
    await syncEpochs(ctx, 'cnv_test')
    expect(ctx.keys.record.epochKeys.cnv_test['1']).equals(b64(key))
    expect(state.historyRecoveryVersion).equals(undefined)
    expect(engine.view('cnv_test')!.historyRecovery).not.equals(
      'retryableError'
    )
    engine.stop()
  })
  it('reads again for a grant that lands while a delivery is in flight', async () => {
    const { ctx, state, cursors } = delivery()
    const record = ctx.keys.record
    const key = new Uint8Array(32).fill(9)
    const granted = {
      epoch: 1,
      identityId: record.identity!.id,
      pukGeneration: 1,
      grantedByUserId: userIdOfGumbo(2),
      box: b64(
        hpkeSeal(
          'grant',
          record.puks[0].keys.publicKey,
          epochAad({
            conversationId: 'cnv_test',
            epoch: 1,
            recipientUserId: ctx.userId,
            identityId: record.identity!.id,
            generation: 1
          }),
          key
        )
      )
    }
    const original = ctx.client.chatEpochs
    let boxes: Array<typeof granted> = []
    let release: () => void = () => {}
    const held = new Promise<void>(resolve => {
      release = resolve
    })
    let latest = 1
    ctx.client.chatEpochs = async (id, after, query) => {
      // Each answer is what the server held when the request arrived.
      const answer = { ...(await original(id, after, query)), latest, boxes }
      if (query != null && cursors.length === 1) await held
      return answer
    }
    const first = syncHistoryBoxes(ctx, 'cnv_test')
    await settle()
    boxes = [granted]
    const second = syncHistoryBoxes(ctx, 'cnv_test')
    release()
    await Promise.all([first, second])
    expect(cursors).deep.equals(['0', '9007199254740993'])
    expect(ctx.keys.record.epochKeys.cnv_test['1']).equals(b64(key))
    // The same holds for the current epochs read.
    let hold: () => void = () => {}
    const current = new Promise<void>(resolve => {
      hold = resolve
    })
    ctx.client.chatEpochs = async (id, after, query) => {
      const answer = { ...(await original(id, after, query)), latest }
      if (latest === 1) await current
      return answer
    }
    const before = syncEpochs(ctx, 'cnv_test')
    await settle()
    latest = 2
    const after = syncEpochs(ctx, 'cnv_test')
    hold()
    expect(await before).equals(state)
    await after
    expect(state.latest).equals(2)
  })
  it('pages the historical stream until it is complete', async () => {
    const { ctx, state, cursors } = delivery()
    const original = ctx.client.chatEpochs
    ctx.client.chatEpochs = async (id, after, query) => {
      const answer = await original(id, after, query)
      return query?.boxesAfter === '0'
        ? { ...answer, nextBoxesCursor: '5', hasMoreBoxes: true }
        : answer
    }
    await syncEpochs(ctx, 'cnv_test')
    await syncHistoryBoxes(ctx, 'cnv_test')
    expect(cursors).deep.equals([undefined, '0', '5'])
    expect(state.boxesCursor).equals('9007199254740993')
  })
  it('stops quietly when the person has left the chat while its history streams', async () => {
    const { ctx, state } = delivery()
    const original = ctx.client.chatEpochs
    ctx.client.chatEpochs = async (id, after, query) => {
      if (query != null) throw new HttpError('notFound', 'Not found')
      return await original(id, after, query)
    }
    const events: string[] = []
    ctx.memory.emit = event => {
      events.push(event.type)
    }
    await syncEpochs(ctx, 'cnv_test')
    await syncHistoryBoxes(ctx, 'cnv_test')
    expect(events).not.includes('error')
    expect(state.historyError).equals(false)
  })
  it('reads the historical stream only when a hint or key change asks for it', async () => {
    const { ctx, state, cursors } = delivery()
    await syncEpochs(ctx, 'cnv_test')
    await syncEpochs(ctx, 'cnv_test')
    await settle()
    expect(cursors).deep.equals([undefined, undefined])
    state.historyDue = true
    await syncEpochs(ctx, 'cnv_test')
    await settle()
    expect(cursors.slice(2)).deep.equals([undefined, '0'])
    expect(state.historyDue).equals(false)
    await ctx.keys.replace(async () => ({
      ...ctx.keys.record,
      puks: [...ctx.keys.record.puks, { generation: 2, keys: newPukKey() }]
    }))
    await syncEpochs(ctx, 'cnv_test')
    await settle()
    expect(cursors.slice(4)).deep.equals([undefined, '9007199254740993'])
  })
  it('leaves the rest of a long delivery to the next epochs read', async () => {
    const { ctx, state, cursors } = delivery()
    const original = ctx.client.chatEpochs
    ctx.client.chatEpochs = async (id, after, query) => ({
      ...(await original(id, after, query)),
      nextBoxesCursor: String(BigInt(query?.boxesAfter ?? '0') + 1n),
      hasMoreBoxes: true
    })
    await syncHistoryBoxes(ctx, 'cnv_test')
    expect(cursors).length(100)
    expect(state.boxesCursor).equals('100')
    expect(state.historyDue).equals(true)
  })
  /**
   * A ready engine on the fixture's context that hears hints, over chats
   * whose one message is under a key this device lacks.
   */
  function listening(
    ctx: EngineContext,
    trackGroupMentions = false
  ): {
    engine: ChatEngine
    hear: ChatSocketListener
  } {
    let hear: ChatSocketListener = () => {}
    const engine = new ChatEngine({
      client: ctx.client,
      userId: ctx.userId,
      trackGroupMentions,
      device: { name: 'Unit device', platform: 'web' },
      store: {
        load: async () => ctx.keys.record,
        save: async () => {},
        exists: async () => true,
        wipe: async () => {}
      },
      socket: {
        onChat: listener => {
          hear = listener
          return () => {}
        },
        sendTyping: () => true
      }
    })
    Object.assign(engine, {
      context: ctx,
      memory: ctx.memory,
      blockPolicyPending: false
    })
    engine.status = 'ready'
    engine.listen()
    // As `start()` wires them into the context it builds.
    Object.assign(
      ctx,
      (
        engine as unknown as { contextHooks: () => Partial<EngineContext> }
      ).contextHooks()
    )
    const envelope = (conversationId: string): ChatMessage => ({
      id: `msg_${conversationId}`,
      seq: 1,
      conversationId,
      epoch: 1,
      senderUserId: ctx.userId,
      senderIdentityId: 'cid_test',
      kind: 'post',
      targetIds: null,
      nonce: '',
      signature: '',
      attachmentIds: [],
      createdAt: '2026-10-01T00:00:00Z',
      ciphertext: 'unopened',
      clearedAt: null
    })
    ctx.client.chatBlocks = async () => []
    ctx.client.chatConversations = async () =>
      [...ctx.memory.conversations.values()].map(chat => chat.summary)
    ctx.client.chatMembers = async () => []
    ctx.client.chatLog = async () => []
    ctx.client.chatMessages = async (id, query) =>
      query?.after == null ? [envelope(id)] : []
    ctx.client.chatReads = async () => []
    ctx.client.chatPins = async () => []
    ctx.client.chatGrants = async () => []
    ctx.client.chatHistoryGrants = async () => ({
      requests: [],
      nextCursor: null
    })
    return {
      engine,
      hear: event => {
        hear(event)
      }
    }
  }
  it('catches up older mentions in an unopened group DM, resumes its cursor and revisits newly readable history', async () => {
    const { ctx, state } = delivery()
    const { engine, hear } = listening(ctx, true)
    const id = state.summary.id
    const sender = userIdOfGumbo(2)
    const identity = newIdentityKey()
    ctx.identities = new IdentityCache({
      chatIdentity: async identityId => ({
        id: identityId,
        userId: sender,
        publicKey: b64(identity.publicKey),
        createdAt: '2027-01-01T00:00:00Z',
        replacedAt: null
      })
    })
    const key = new Uint8Array(32).fill(42)
    await ctx.keys.update(record => withEpochKey(record, id, 1, key))
    state.summary.memberCount = 3
    state.summary.lastSeq = 6
    state.epochsAfter = 2
    state.epochs.set(2, {
      ...state.epochs.get(1)!,
      record: { ...state.epochs.get(1)!.record, epoch: 2, chainBreak: true }
    })
    ctx.pageSize = 2
    const posts: ChatMessage[] = Array.from({ length: 7 }, (_, index) => {
      const seq = index + 1
      const fields = {
        messageId: 'msg_' + seq,
        conversationId: id,
        epoch: seq === 2 ? 2 : 1,
        senderUserId: sender,
        kind: 'post' as const
      }
      const sealed = sealMessage({
        ...fields,
        epochKey: key,
        identitySecretKey: identity.secretKey,
        plaintext: new TextEncoder().encode(
          JSON.stringify({
            type: 'text',
            body: 'Practice',
            mentions: seq <= 2 ? [ctx.userId] : [],
            attachments: []
          })
        )
      })
      return {
        ...fields,
        seq,
        id: fields.messageId,
        createdAt: new Date(Date.UTC(2027, 0, seq)).toISOString(),
        senderIdentityId: 'cid_peer',
        nonce: b64(sealed.nonce),
        ciphertext: b64(sealed.ciphertext),
        signature: b64(sealed.signature),
        clearedAt: null,
        attachmentIds: [],
        targetIds: null
      }
    })
    const cursors: number[] = []
    ctx.client.chatMessages = async (_id, page) => {
      const after = page?.after ?? 0
      cursors.push(after)
      return posts
        .filter(
          post => post.seq > after && post.seq < (page?.before ?? Infinity)
        )
        .slice(0, page?.limit)
    }
    const refresh = async (): Promise<void> => {
      await engine.refresh()
      await engine.idle()
    }
    try {
      await refresh()
      expect(cursors).deep.equals([0, 2, 4])
      expect(engine.conversations()[0].lastMentionAt).equals(posts[0].createdAt)
      expect(state.envelopes.size).equals(0)
      const saved = recordToJson(ctx.keys.record)
      await ctx.keys.replace(async () => recordFromJson(saved))
      await refresh()
      expect(cursors).deep.equals([0, 2, 4])
      state.summary.lastSeq = 7
      await refresh()
      expect(cursors).deep.equals([0, 2, 4, 6])
      const { puks } = ctx.keys.record
      const granted = {
        epoch: 2,
        identityId: 'cid_test',
        pukGeneration: 1,
        grantedByUserId: ctx.userId,
        box: b64(
          hpkeSeal(
            'grant',
            puks[0].keys.publicKey,
            epochAad({
              conversationId: id,
              epoch: 2,
              recipientUserId: ctx.userId,
              identityId: 'cid_test',
              generation: 1
            }),
            key
          )
        )
      }
      const original = ctx.client.chatEpochs
      ctx.client.chatEpochs = async (...args) => ({
        ...(await original(...args)),
        boxes: args[2] == null ? [] : [granted]
      })
      hear({ type: 'chat', kind: 'grant', conversationId: id, at: '' })
      await engine.idle()
      expect(cursors.slice(4)).deep.equals([1, 3, 5])
      expect(engine.conversations()[0].lastMentionAt).equals(posts[1].createdAt)
      await refresh()
      expect(cursors).length(7)
      expect(state.synced).equals(false)
      expect(state.readsReady).equals(false)
    } finally {
      engine.stop()
    }
  })
  it('reads history on a visit to locked history, a refresh, a grant or epoch hint, and a reconnect', async () => {
    const { ctx, state, cursors } = delivery()
    const { engine, hear } = listening(ctx)
    const histories = async (): Promise<number> => {
      await engine.idle()
      await settle()
      return cursors.filter(cursor => cursor != null).length
    }
    // A read that finds nothing never flashes `recovering`.
    expect(await engine.open('cnv_test')).include({
      historyLocked: true,
      historyRecovery: 'waitingForHolder'
    })
    expect(await histories()).equals(1)
    expect(engine.view('cnv_test')!.historyRecovery).equals('waitingForHolder')
    await engine.refresh()
    expect(await histories()).equals(2)
    for (const hint of [
      { type: 'chat', kind: 'grant', conversationId: 'cnv_test', at: '' },
      { type: 'chat', kind: 'epoch', conversationId: 'cnv_test', at: '' },
      { type: 'resync' }
    ] as const) {
      const before = await histories()
      hear(hint)
      expect(await histories()).equals(before + 1)
    }
    // A chat no screen holds reads its history when it is next synced. The
    // hint still runs the grant pass: a new epoch opens historical requests.
    engine.close('cnv_test')
    const before = await histories()
    let passes = 0
    ctx.client.chatGrants = async () => {
      passes++
      return []
    }
    hear({ type: 'chat', kind: 'epoch', conversationId: 'cnv_test', at: '' })
    hear({ type: 'chat', kind: 'epoch', conversationId: 'cnv_gone', at: '' })
    expect(await histories()).equals(before)
    expect(passes).equals(1)
    expect(state.historyDue).equals(true)
    await engine.open('cnv_test')
    expect(await histories()).above(before)
    expect(state.historyDue).equals(false)
    engine.stop()
  })
  it('keeps a historical stream inside idle(), and ends it once stopped', async () => {
    const { ctx, state, cursors } = delivery()
    const { engine } = listening(ctx)
    let release: () => void = () => {}
    const held = new Promise<void>(resolve => {
      release = resolve
    })
    const original = ctx.client.chatEpochs
    ctx.client.chatEpochs = async (id, after, query) => {
      if (query != null) await held
      return {
        ...(await original(id, after, query)),
        ...(query == null
          ? {}
          : {
              nextBoxesCursor: String(BigInt(query.boxesAfter) + 1n),
              hasMoreBoxes: true
            })
      }
    }
    const errors: unknown[] = []
    ctx.memory.subscribe(event => {
      if (event.type === 'error') errors.push(event.error)
    })
    state.historyDue = true
    await syncEpochs(ctx, 'cnv_test')
    let idle = false
    const idled = engine.idle().then(() => {
      idle = true
    })
    await settle()
    expect(idle).equals(false)
    engine.stop()
    release()
    await idled
    // The page in flight when it stopped is neither stored nor followed.
    expect(cursors.filter(cursor => cursor != null)).deep.equals(['0'])
    expect(state.boxesCursor).equals('0')
    expect(errors).deep.equals([])
  })
  it('does not show recovering when a new session streams only keys it holds', async () => {
    const { ctx, state, cursors } = delivery()
    const first = state.epochs.get(1)!
    state.epochs.set(2, {
      valid: true,
      record: { ...first.record, epoch: 2, chainBreak: true }
    })
    state.epochsAfter = 2
    await ctx.keys.update(record =>
      withEpochKey(record, 'cnv_test', 2, new Uint8Array(32).fill(3))
    )
    const original = ctx.client.chatEpochs
    ctx.client.chatEpochs = async (id, after, query) => ({
      ...(await original(id, after, query)),
      latest: 2,
      // The current box, already held: the stream starts again at '0'.
      boxes:
        query == null
          ? []
          : [
              {
                epoch: 2,
                identityId: 'cid_test',
                pukGeneration: 1,
                grantedByUserId: null,
                box: b64(new Uint8Array(48))
              }
            ],
      ...(query == null ? {} : { nextBoxesCursor: '7', hasMoreBoxes: false })
    })
    const { engine } = listening(ctx)
    const seen: string[] = []
    ctx.memory.subscribe(event => {
      if (event.type === 'conversation')
        seen.push(engine.view(event.conversationId)!.historyRecovery!)
    })
    expect(await engine.open('cnv_test')).include({
      historyLocked: true,
      historyRecovery: 'waitingForHolder'
    })
    await engine.idle()
    await settle()
    expect(cursors.filter(cursor => cursor != null)).deep.equals(['0'])
    expect(state.boxesCursor).equals('7')
    expect(seen).not.include('recovering')
    expect(engine.view('cnv_test')!.historyRecovery).equals('waitingForHolder')
    engine.stop()
  })
  it('reads for a message hint only the list, open pins and the named chat', async () => {
    const { ctx, state } = delivery()
    const other = newConversationState({ ...state.summary, id: 'cnv_other' })
    other.epochsAfter = 1
    other.epochs = new Map(state.epochs)
    ctx.memory.conversations.set('cnv_other', other)
    const { engine, hear } = listening(ctx)
    // Both chats open with locked history.
    expect((await engine.open('cnv_test')).historyLocked).equals(true)
    expect((await engine.open('cnv_other')).historyLocked).equals(true)
    await engine.refresh()
    await engine.idle()
    await settle()
    const calls: string[] = []
    const client = ctx.client as unknown as Record<
      string,
      (...args: unknown[]) => Promise<unknown>
    >
    for (const name of Object.keys(client)) {
      const call = client[name]
      if (typeof call !== 'function') continue
      client[name] = async (...args) => {
        calls.push(name)
        return await call.apply(ctx.client, args)
      }
    }
    hear({
      type: 'chat',
      kind: 'message',
      conversationId: 'cnv_test',
      seq: 2,
      at: ''
    })
    await engine.idle()
    await settle()
    // No epochs, grant requests or historical stream: a busy chat must not
    // multiply recovery reads by its message rate.
    expect(calls.sort()).deep.equals([
      'chatBlocks',
      'chatConversations',
      'chatMembers',
      'chatMembers',
      'chatMessages',
      'chatMessages',
      'chatPins',
      'chatPins'
    ])
    engine.stop()
  })
  it('uses only the legacy endpoint shape on a server without the capability', async () => {
    const { ctx, cursors } = delivery()
    const original = ctx.client.chatEpochs
    ctx.client.chatEpochs = async (id, after, query) => {
      const result = await original(id, after, query)
      delete result.historyRecoveryVersion
      return result
    }
    await syncEpochs(ctx, 'cnv_test')
    expect(cursors).deep.equals([undefined])
    expect(ctx.memory.recoveryVersion).equals(undefined)
  })
})

describe('historical client grants', () => {
  async function grantFixture(): Promise<
    ReturnType<typeof fixture> & {
      request: ChatHistoryRequest
      posted: ChatHistoryGrantBox[]
      recipientPuk: ReturnType<typeof newPukKey>
    }
  > {
    const f = fixture()
    const { ctx, state } = f
    ctx.memory.conversations.set('cnv_test', state)
    const first = state.epochs.get(1)!
    state.epochs.set(2, {
      valid: true,
      record: { ...first.record, epoch: 2, chainBreak: true }
    })
    state.epochsAfter = 2
    const recipientIdentity = newIdentityKey()
    const recipientPuk = newPukKey()
    const userId = userIdOfGumbo(2)
    const request: ChatHistoryRequest = {
      id: '9007199254740993',
      conversationId: 'cnv_test',
      segmentStartEpoch: 1,
      targetEpoch: 1,
      coveredThroughEpoch: 0,
      userId,
      identityId: 'recipient',
      identityKey: b64(recipientIdentity.publicKey),
      pukGeneration: 1,
      pukPublicKey: b64(recipientPuk.publicKey),
      pukSignature: b64(
        signPuk(
          { userId, generation: 1, publicKey: recipientPuk.publicKey },
          recipientIdentity.secretKey
        )
      ),
      requiresApproval: false,
      canApprove: true,
      openedAt: '2026-10-01T00:00:00Z'
    }
    await ctx.keys.update(record => ({
      ...withEpochKey(record, 'cnv_test', 1, new Uint8Array(32).fill(7)),
      logs: { cnv_test: { ...genesisHead(), members: [ctx.userId, userId] } }
    }))
    ctx.client.chatLog = async () => []
    ctx.client.chatUserKeys = async () => ({
      userId,
      identity: {
        id: request.identityId,
        publicKey: request.identityKey,
        createdAt: request.openedAt
      },
      puk: {
        generation: 1,
        publicKey: request.pukPublicKey,
        signature: request.pukSignature
      }
    })
    ctx.client.chatEpochs = async (_id, _after, query) => ({
      latest: 2,
      needsRotation: false,
      noHolder: false,
      epochs: [],
      boxes: [],
      historyRecoveryVersion: 1,
      freshEpochsEnabled: false,
      ...(query == null ? {} : { nextBoxesCursor: '0', hasMoreBoxes: false })
    })
    const posted: ChatHistoryGrantBox[] = []
    ctx.client.chatHistoryGrants = async () => ({
      requests: posted.length > 0 ? [] : [request],
      nextCursor: null
    })
    ctx.client.postChatHistoryGrants = async boxes => {
      posted.push(...boxes)
      return {
        filled: 1,
        results: [
          { requestId: request.id, coveredThroughEpoch: 1, status: 'completed' }
        ]
      }
    }
    return { ...f, request, posted, recipientPuk }
  }
  it('supplies the actual historical key with the unchanged grant AAD and no implicit approval', async () => {
    const { ctx, request, posted, recipientPuk } = await grantFixture()
    expect(await fillHistoryGrants(ctx)).equals(1)
    expect(posted).length(1)
    expect(posted[0]).include({
      epoch: 1,
      targetEpoch: 1,
      approveHistory: false
    })
    expect(
      hpkeOpen(
        'grant',
        recipientPuk.secretKey,
        epochAad({
          conversationId: request.conversationId,
          epoch: 1,
          recipientUserId: request.userId,
          identityId: request.identityId,
          generation: 1
        }),
        unb64(posted[0].box)
      )
    ).deep.equals(new Uint8Array(32).fill(7))
    expect(ctx.memory.historyGrants).deep.equals([])
  })
  it('grants an available prefix without claiming the segment tip or dropping remaining work', async () => {
    const { ctx, state, request, posted } = await grantFixture()
    const first = state.epochs.get(1)!
    state.epochs.set(2, {
      valid: true,
      record: {
        ...first.record,
        epoch: 2,
        chainBreak: false,
        previousKeyBox: 'linked'
      }
    })
    state.epochs.set(3, {
      valid: true,
      record: { ...first.record, epoch: 3, chainBreak: true }
    })
    request.targetEpoch = 2
    ctx.client.postChatHistoryGrants = async boxes => {
      posted.push(...boxes)
      request.coveredThroughEpoch = 1
      return {
        filled: 0,
        results: [
          { requestId: request.id, coveredThroughEpoch: 1, status: 'partial' }
        ]
      }
    }
    let reads = 0
    ctx.client.chatHistoryGrants = async () => {
      reads++
      return { requests: [request], nextCursor: null }
    }
    expect(await fillHistoryGrants(ctx)).equals(0)
    expect(posted[0]).include({ epoch: 1, targetEpoch: 2 })
    expect(reads).equals(2)
    expect(ctx.memory.historyGrants[0].coveredThroughEpoch).equals(1)
    expect(heldHistoryEpoch(ctx, request)).equals(undefined)
  })

  it('reopens loaded placeholders without notifying them as newly arrived messages', async () => {
    const { ctx, state } = await grantFixture()
    state.synced = true
    state.envelopes.set(1, {
      id: 'cleared',
      conversationId: 'cnv_test',
      seq: 1,
      epoch: 1,
      senderUserId: ctx.userId,
      senderIdentityId: 'cid_test',
      kind: 'post',
      targetIds: null,
      nonce: '',
      ciphertext: '',
      signature: '',
      attachmentIds: [],
      clearedAt: '2026-10-01T00:00:00Z',
      createdAt: '2026-10-01T00:00:00Z'
    })
    state.opened.set('cleared', { status: 'lost' })
    const events: string[] = []
    ctx.memory.subscribe(event => events.push(event.type))
    await fillHistoryGrants(ctx)
    expect(state.opened.get('cleared')).deep.equals({ status: 'cleared' })
    expect(events).includes('conversation')
    expect(events).includes('conversations')
    expect(events).not.includes('messageAlert')
  })

  it('defers reset requests until explicit approval and reports a stale refusal', async () => {
    const { ctx, request, posted } = await grantFixture()
    request.requiresApproval = true
    ctx.memory.recoveryProbed = true
    ctx.memory.recoveryVersion = 1
    const original = ctx.client.chatEpochs
    let reads = 0
    ctx.client.chatEpochs = async (...args) => {
      reads++
      return await original(...args)
    }
    expect(await fillHistoryGrants(ctx)).equals(0)
    expect(posted).length(0)
    // A request waiting for approval costs no reads.
    expect(reads).equals(0)
    await approveHistoryGrant(ctx, request.id)
    expect(posted[0].approveHistory).equals(true)
    ctx.memory.historyGrants = [request]
    ctx.client.postChatHistoryGrants = async () => ({
      filled: 0,
      results: [
        { requestId: request.id, coveredThroughEpoch: 0, status: 'skipped' }
      ]
    })
    try {
      await approveHistoryGrant(ctx, request.id)
      expect.fail('stale approval succeeded')
    } catch (error) {
      expect((error as Error).message).contains('changed')
    }
  })
  it('reads each chat and recipient once a pass and batches its boxes', async () => {
    const { ctx, state, request } = await grantFixture()
    ctx.memory.recoveryProbed = true
    ctx.memory.recoveryVersion = 1
    const requests = Array.from(
      { length: HISTORY_GRANT_BATCH + 1 },
      (_, index) => ({ ...request, id: String(index + 1) })
    )
    // This device's own request, in a chat the pass does not otherwise read.
    requests.push({
      ...request,
      id: '9000',
      conversationId: 'cnv_mine',
      userId: ctx.userId,
      requiresApproval: true
    })
    // This device's own request, though it holds a key in its range, and
    // another member's range it holds no key in: neither is read to be filled.
    requests.push(
      { ...request, id: '9001', conversationId: 'cnv_own', userId: ctx.userId },
      { ...request, id: '9002', conversationId: 'cnv_unheld' }
    )
    await ctx.keys.update(record =>
      withEpochKey(
        withEpochKey(record, 'cnv_own', 1, new Uint8Array(32).fill(3)),
        'cnv_unheld',
        2,
        new Uint8Array(32).fill(3)
      )
    )
    ctx.client.chatHistoryGrants = async () => ({
      requests: batches.length > 0 ? [] : requests,
      nextCursor: null
    })
    const batches: number[] = []
    ctx.client.postChatHistoryGrants = async boxes => {
      batches.push(boxes.length)
      return {
        filled: boxes.length,
        results: boxes.map(box => ({
          requestId: box.requestId,
          coveredThroughEpoch: 1,
          status: 'completed' as const
        }))
      }
    }
    const original = ctx.client.chatEpochs
    const reads: string[] = []
    ctx.client.chatEpochs = async (id, ...rest) => {
      reads.push(id)
      return await original(id, ...rest)
    }
    let logs = 0
    ctx.client.chatLog = async () => {
      logs++
      return []
    }
    const userKeys = ctx.client.chatUserKeys
    let recipients = 0
    ctx.client.chatUserKeys = async userId => {
      recipients++
      return await userKeys(userId)
    }
    // Synced chats with placeholders are not read again unless this pass
    // changed them: no holder may ever supply their history.
    state.synced = true
    for (const [id, status] of [
      ['cnv_quiet', 'cleared'],
      ['cnv_locked', 'locked'],
      ['cnv_mine', 'locked'],
      ['cnv_own', 'locked'],
      ['cnv_unheld', 'locked']
    ] as const) {
      const other = newConversationState({ ...state.summary, id })
      other.synced = true
      other.opened.set('msg', { status })
      ctx.memory.conversations.set(id, other)
    }
    expect(await fillHistoryGrants(ctx)).equals(HISTORY_GRANT_BATCH + 1)
    expect(batches).deep.equals([HISTORY_GRANT_BATCH, 1])
    // Only the chats whose requests for this device changed are read again,
    // with their historical streams.
    await settle()
    expect(reads).deep.equals([
      'cnv_test',
      'cnv_mine',
      'cnv_mine',
      'cnv_own',
      'cnv_own'
    ])
    expect(logs).equals(1)
    // One recipient's keys are fetched once for all their requests.
    expect(recipients).equals(1)
  })
  it('posts a refused batch again a box at a time, so only the bad box fails', async () => {
    const { ctx, request } = await grantFixture()
    ctx.memory.recoveryProbed = true
    ctx.memory.recoveryVersion = 1
    const bad = { ...request, id: '2' }
    ctx.client.chatHistoryGrants = async () => ({
      requests: [request, bad],
      nextCursor: null
    })
    const calls: string[][] = []
    let refusal: Error = new HttpError('forbidden', 'Not a holder', {
      reason: 'notHolder'
    })
    ctx.client.postChatHistoryGrants = async boxes => {
      calls.push(boxes.map(box => box.requestId))
      if (boxes.some(box => box.requestId === bad.id)) throw refusal
      return {
        filled: 1,
        results: [
          { requestId: request.id, coveredThroughEpoch: 1, status: 'completed' }
        ]
      }
    }
    const errors: unknown[] = []
    ctx.memory.subscribe(event => {
      if (event.type === 'error') errors.push(event.error)
    })
    expect(await fillHistoryGrants(ctx)).equals(1)
    expect(calls).deep.equals([[request.id, bad.id], [request.id], [bad.id]])
    expect(errors).deep.equals([refusal])
    // A failure that is not a refusal of one box is not retried box by box.
    calls.length = 0
    errors.length = 0
    refusal = new Error('offline')
    expect(await fillHistoryGrants(ctx)).equals(0)
    expect(calls).deep.equals([[request.id, bad.id]])
    expect(errors).deep.equals([refusal])
  })
  it('never approves its own identity or an absent target', async () => {
    const { ctx, request } = await grantFixture()
    for (const target of [
      [],
      [{ ...request, userId: ctx.userId }],
      [{ ...request, canApprove: false }]
    ]) {
      ctx.memory.historyGrants = target
      try {
        await approveHistoryGrant(ctx, request.id)
        expect.fail('unauthorized approval')
      } catch (error) {
        expect((error as Error).message).contains('no historical request')
      }
    }
  })
  it('refuses invalid epochs, gaps, wrong ranges, and unavailable actual keys', async () => {
    const { ctx, state, request } = await grantFixture()
    expect(heldHistoryEpoch(ctx, request)).equals(1)
    expect(
      heldHistoryEpoch(ctx, { ...request, conversationId: 'missing' })
    ).equals(undefined)
    expect(heldHistoryEpoch(ctx, { ...request, targetEpoch: 2 })).equals(
      undefined
    )
    state.epochs.get(1)!.valid = false
    expect(heldHistoryEpoch(ctx, request)).equals(undefined)
    state.epochs.get(1)!.valid = true
    const first = state.epochs.get(1)!
    state.epochs.delete(1)
    expect(heldHistoryEpoch(ctx, request)).equals(undefined)
    state.epochs.set(1, first)
    await ctx.keys.update(record => ({ ...record, epochKeys: {} }))
    expect(await fillHistoryGrants(ctx)).equals(0)
    ctx.memory.historyGrants = [request]
    try {
      await approveHistoryGrant(ctx, request.id)
      expect.fail('no key')
    } catch (error) {
      expect((error as Error).message).contains('does not hold')
    }
  })
  it('isolates a broken membership log and forged recipient PUK from sending', async () => {
    const { ctx, state, request, posted } = await grantFixture()
    const errors: unknown[] = []
    ctx.memory.subscribe(event => {
      if (event.type === 'error') errors.push(event.error)
    })
    ctx.keys.record.logs.cnv_test.broken = true
    expect(await fillHistoryGrants(ctx)).equals(0)
    ctx.keys.record.logs.cnv_test.broken = false
    request.pukSignature = b64(new Uint8Array(64))
    expect(await fillHistoryGrants(ctx)).equals(0)
    expect(posted).length(0)
    expect(errors).length(2)
    // Another member's failed request leaves this device's history alone.
    expect(state.historyError).equals(false)
  })
  it('bounds discovery, rejects stalled cursors, and never probes unsupported servers', async () => {
    const { ctx, request } = await grantFixture()
    ctx.memory.recoveryProbed = true
    expect(await readHistoryGrants(ctx)).deep.equals([])
    ctx.memory.recoveryVersion = 1
    const seen: string[] = []
    ctx.client.chatHistoryGrants = async cursor => {
      seen.push(cursor ?? '0')
      return {
        requests: [request],
        nextCursor: seen.length === 1 ? request.id : null
      }
    }
    expect(await readHistoryGrants(ctx)).length(2)
    expect(seen).deep.equals(['0', request.id])
    ctx.client.chatHistoryGrants = async () => ({
      requests: [],
      nextCursor: '0'
    })
    try {
      await readHistoryGrants(ctx)
      expect.fail('stalled')
    } catch (error) {
      expect((error as Error).message).contains('Non-advancing')
    }
    expect(await fillHistoryGrants(ctx)).equals(0)
  })
  it('probes support past a chat the person left or whose read failed', async () => {
    const { ctx, state, request } = await grantFixture()
    ctx.memory.conversations.clear()
    const add = (id: string): void => {
      ctx.memory.conversations.set(
        id,
        id === 'cnv_test'
          ? state
          : newConversationState({ ...state.summary, id })
      )
    }
    for (const id of ['cnv_gone', 'cnv_flaky', 'cnv_test']) add(id)
    const original = ctx.client.chatEpochs
    const offline = new Error('offline')
    const reads: string[] = []
    let failing = new Set(['cnv_flaky'])
    ctx.client.chatEpochs = async (id, ...rest) => {
      reads.push(id)
      if (id === 'cnv_gone') throw new HttpError('notFound', 'Not found')
      if (failing.has(id)) throw offline
      return await original(id, ...rest)
    }
    expect(await readHistoryGrants(ctx)).deep.equals([request])
    expect(reads).deep.equals(['cnv_gone', 'cnv_flaky', 'cnv_test'])
    // Probed once, it is not probed again.
    reads.length = 0
    await readHistoryGrants(ctx)
    expect(reads).deep.equals([])
    // Every read failing: the first failure is reported, after a bounded try.
    ctx.memory.recoveryProbed = false
    failing = new Set(['cnv_flaky', 'cnv_test', 'cnv_down', 'cnv_last'])
    add('cnv_down')
    add('cnv_last')
    try {
      await readHistoryGrants(ctx)
      expect.fail('probe failure hidden')
    } catch (error) {
      expect(error).equals(offline)
    }
    expect(reads).deep.equals(['cnv_gone', 'cnv_flaky', 'cnv_test', 'cnv_down'])
    // Only chats the person left: nothing to probe, and nothing to report.
    ctx.memory.conversations.clear()
    ctx.memory.conversations.set('cnv_gone', state)
    ctx.memory.recoveryVersion = undefined
    expect(await readHistoryGrants(ctx)).deep.equals([])
  })
  it('continues historical grants when the current queue fails', async () => {
    const { ctx, posted } = await grantFixture()
    const failure = new Error('current queue unavailable')
    ctx.client.chatGrants = async () => {
      throw failure
    }
    try {
      await fillGrants(ctx)
      expect.fail('current queue failure must remain visible')
    } catch (error) {
      expect(error).equals(failure)
    }
    expect(posted).length(1)
  })
  it('refreshes the recovering conversation when its approval changes or disappears', async () => {
    const { ctx, request } = await grantFixture()
    ctx.memory.recoveryProbed = true
    ctx.memory.recoveryVersion = 1
    let requests = [{ ...request, userId: ctx.userId, requiresApproval: true }]
    ctx.client.chatHistoryGrants = async () => ({ requests, nextCursor: null })
    const changed: string[] = []
    ctx.memory.subscribe(event => {
      if (event.type === 'conversation') changed.push(event.conversationId)
    })
    await readHistoryGrants(ctx)
    expect(changed).deep.equals(['cnv_test'])
    changed.length = 0
    await readHistoryGrants(ctx)
    expect(changed).length(0)
    requests = [{ ...requests[0], requiresApproval: false }]
    await readHistoryGrants(ctx)
    expect(changed).deep.equals(['cnv_test'])
    changed.length = 0
    requests = []
    await readHistoryGrants(ctx)
    expect(changed).deep.equals(['cnv_test'])
    changed.length = 0
    requests = [{ ...request, requiresApproval: true }]
    await readHistoryGrants(ctx)
    expect(changed).length(0)
  })

  it('keeps partial recovery visible after a completed segment leaves discovery', async () => {
    const { ctx, state } = await grantFixture()
    const engine = new ChatEngine({
      client: ctx.client,
      userId: ctx.userId,
      device: { name: 'Unit device', platform: 'web' },
      store: {
        load: async () => ctx.keys.record,
        save: async () => {},
        exists: async () => true,
        wipe: async () => {}
      }
    })
    Object.assign(engine, { context: ctx, memory: ctx.memory })
    engine.status = 'ready'
    state.latest = 3
    state.historyRecoveryVersion = 1
    state.hasEarlier = true
    const second = state.epochs.get(2)!
    state.epochs.set(3, {
      valid: true,
      record: { ...second.record, epoch: 3 }
    })
    ctx.memory.historyGrants = []
    await ctx.keys.update(record =>
      withEpochKey(
        { ...record, epochKeys: {} },
        'cnv_test',
        3,
        new Uint8Array(32)
      )
    )
    expect(engine.view('cnv_test')!.historyRecovery).equals('waitingForHolder')
    await ctx.keys.update(record =>
      withEpochKey(record, 'cnv_test', 2, new Uint8Array(32))
    )
    expect(engine.view('cnv_test')).include({
      historyRecovery: 'partial',
      composer: 'enabled',
      sendReadiness: 'ready'
    })
    const third = state.epochs.get(3)!
    third.record.chainBreak = false
    expect(engine.view('cnv_test')!.historyRecovery).equals('waitingForHolder')
    third.record.chainBreak = true
    second.valid = false
    expect(engine.view('cnv_test')!.historyRecovery).equals('waitingForHolder')
    second.valid = true
    await ctx.keys.update(record =>
      withEpochKey(record, 'cnv_test', 1, new Uint8Array(32))
    )
    expect(engine.view('cnv_test')!.historyRecovery).equals('none')
    engine.stop()
  })

  it('projects independent history states and groups approvals around a locally held range', async () => {
    const { ctx, state, request } = await grantFixture()
    const engine = new ChatEngine({
      client: ctx.client,
      userId: ctx.userId,
      device: { name: 'Unit device', platform: 'web' },
      store: {
        load: async () => ctx.keys.record,
        save: async () => {},
        exists: async () => true,
        wipe: async () => {}
      }
    })
    // Seed the in-memory boundary; these projection tests do not enroll or use HTTP.
    Object.assign(engine, { context: ctx, memory: ctx.memory })
    engine.status = 'ready'
    state.latest = 2
    state.historyRecoveryVersion = 1
    state.freshEpochsEnabled = true
    state.hasEarlier = true
    await ctx.keys.update(record => ({ ...record, epochKeys: {} }))
    expect(engine.view('cnv_test')).include({
      composer: 'enabled',
      sendReadiness: 'canStartFresh',
      historyRecovery: 'waitingForHolder',
      earlierLost: false
    })
    ctx.memory.historyGrants = [
      { ...request, userId: ctx.userId, requiresApproval: true }
    ]
    expect(engine.view('cnv_test')!.historyRecovery).equals('awaitingApproval')
    ctx.memory.historyGrants[0].requiresApproval = false
    ctx.memory.historyGrants[0].coveredThroughEpoch = 1
    expect(engine.view('cnv_test')!.historyRecovery).equals('partial')
    state.historyError = true
    expect(engine.view('cnv_test')!.historyRecovery).equals('retryableError')
    state.historyError = false
    state.hasEarlier = false
    expect(engine.view('cnv_test')!.historyRecovery).equals('none')
    ctx.memory.historyGrants = [
      { ...request, requiresApproval: true, id: '1', targetEpoch: 9 },
      { ...request, requiresApproval: true, id: '2' },
      { ...request, requiresApproval: false, id: '3' },
      { ...request, requiresApproval: true, canApprove: false, id: '4' },
      { ...request, requiresApproval: true, userId: ctx.userId, id: '5' }
    ]
    expect(engine.approvals()).length(1)
    expect(engine.approvals()[0]).include({
      requestId: 'history:1',
      canApprove: false
    })
    await ctx.keys.update(record =>
      withEpochKey(record, 'cnv_test', 1, new Uint8Array(32).fill(7))
    )
    expect(engine.approvals()[0]).include({
      requestId: 'history:2',
      canApprove: true
    })
    const post = ctx.client.postChatHistoryGrants
    ctx.client.postChatHistoryGrants = async boxes => ({
      ...(await post(boxes)),
      results: boxes.map(box => ({
        requestId: box.requestId,
        coveredThroughEpoch: box.epoch,
        status: 'completed' as const
      }))
    })
    await engine.approve('history:2')
    expect(engine.approvals()).length(0)
    try {
      await engine.approve('2')
      expect.fail('ambiguous approval')
    } catch (error) {
      expect((error as Error).message).contains('Unknown approval')
    }
    engine.stop()
  })
  it('merges a reset member’s current and older history into one approval', async () => {
    const { ctx, state, request, posted } = await grantFixture()
    const engine = new ChatEngine({
      client: ctx.client,
      userId: ctx.userId,
      device: { name: 'Unit device', platform: 'web' },
      store: {
        load: async () => ctx.keys.record,
        save: async () => {},
        exists: async () => true,
        wipe: async () => {}
      }
    })
    Object.assign(engine, { context: ctx, memory: ctx.memory })
    engine.status = 'ready'
    ctx.memory.recoveryProbed = true
    ctx.memory.recoveryVersion = 1
    state.latest = 2
    // The reset opened a legacy request for the current segment (epoch 2)
    // and a historical one for the closed segment (epoch 1).
    const reset: ChatGrantRequest = {
      id: 7,
      conversationId: 'cnv_test',
      epoch: 2,
      userId: request.userId,
      identityId: request.identityId,
      identityKey: request.identityKey,
      pukGeneration: 1,
      pukPublicKey: request.pukPublicKey,
      pukSignature: request.pukSignature,
      identityReset: true,
      canApprove: true,
      openedAt: request.openedAt
    }
    const current: ChatGrantBox[] = []
    let open = [reset]
    let historical = [{ ...request, requiresApproval: true }]
    ctx.client.chatGrants = async () => open
    ctx.client.postChatGrants = async boxes => {
      current.push(...boxes)
      open = []
      // Approving the reset approves its history access on the server.
      historical = historical.map(r => ({ ...r, requiresApproval: false }))
      return { filled: boxes.length, skipped: [] }
    }
    ctx.client.chatHistoryGrants = async () => ({
      requests: posted.length > 0 ? [] : historical,
      nextCursor: null
    })
    ctx.memory.grants = open
    ctx.memory.historyGrants = historical
    const seen = engine.approvals()
    expect(seen).length(1)
    expect(seen[0]).include({
      requestId: 7,
      history: true,
      userId: reset.userId
    })
    // This device holds the older segment's key, though not the current one.
    expect(seen[0].canApprove).equals(true)

    // A device that cannot verify the membership record approves nothing.
    ctx.keys.record.logs.cnv_test.broken = true
    try {
      await engine.approve(7)
      expect.fail('approved against a broken record')
    } catch (error) {
      expect((error as ChatEngineError).code).equals('unverified')
    }
    ctx.keys.record.logs.cnv_test.broken = false
    expect(current).length(0)
    expect(posted).length(0)

    // Holding the current key: both segments in one approval.
    await ctx.keys.update(record =>
      withEpochKey(record, 'cnv_test', 2, new Uint8Array(32).fill(8))
    )
    // The chat rotated since the list was read: the server skips the box,
    // and nothing, older history included, counts as approved.
    const accept = ctx.client.postChatGrants
    ctx.client.postChatGrants = async boxes => ({
      filled: 0,
      skipped: boxes.map(box => ({
        conversationId: box.conversationId,
        userId: box.userId,
        identityId: box.identityId,
        pukGeneration: box.pukGeneration,
        reason: 'staleEpoch' as const
      }))
    })
    try {
      await engine.approve(7)
      expect.fail('reported a skipped approval as done')
    } catch (error) {
      expect((error as ChatEngineError).code).equals('target')
    }
    expect(posted).length(0)
    ctx.client.postChatGrants = accept
    await engine.approve(7)
    expect(current.map(box => box.epoch)).deep.equals([2])
    expect(posted.map(box => [box.epoch, box.approveHistory])).deep.equals([
      [1, false]
    ])
    expect(engine.approvals()).length(0)

    // Holding only the older key, from a card still showing the historical
    // request: that range is approved and supplied.
    current.length = 0
    posted.length = 0
    open = [reset]
    historical = [{ ...request, requiresApproval: true }]
    ctx.memory.grants = open
    ctx.memory.historyGrants = historical
    await ctx.keys.update(record => ({
      ...withEpochKey(
        { ...record, epochKeys: {} },
        'cnv_test',
        1,
        new Uint8Array(32).fill(7)
      )
    }))
    await engine.approve(`history:${request.id}`)
    expect(current).length(0)
    expect(posted.map(box => [box.epoch, box.approveHistory])).deep.equals([
      [1, true]
    ])
    // The current segment still waits for a device holding its key.
    expect(engine.approvals().map(card => card.requestId)).deep.equals([7])
    expect(engine.approvals()[0].history).equals(undefined)
    engine.stop()
  })
  it('offers an approval only through a key this device holds, and says so when one arrives', async () => {
    const { ctx, state, request, identityKeys } = await grantFixture()
    const engine = new ChatEngine({
      client: ctx.client,
      userId: ctx.userId,
      device: { name: 'Unit device', platform: 'web' },
      store: {
        load: async () => ctx.keys.record,
        save: async () => {},
        exists: async () => true,
        wipe: async () => {}
      }
    })
    Object.assign(engine, { context: ctx, memory: ctx.memory })
    engine.status = 'ready'
    ctx.memory.recoveryProbed = true
    ctx.memory.recoveryVersion = 1
    const store = {
      load: async () => ctx.keys.record,
      save: async () => {},
      wipe: async () => {},
      exists: async () => true
    }
    const hooks = (
      engine as unknown as {
        contextHooks: () => Pick<EngineContext, 'approvalsMayChange'>
      }
    ).contextHooks()
    ctx.approvalsMayChange = hooks.approvalsMayChange
    ctx.keys = new KeyHolder(
      store,
      ctx.keys.record,
      () => true,
      () => {
        hooks.approvalsMayChange?.()
      }
    )
    const events: string[] = []
    engine.subscribe(event => {
      events.push(event.type)
    })
    const key = new Uint8Array(32).fill(9)
    ctx.memory.grants = []
    ctx.memory.historyGrants = []

    // Nothing waits for approval: a saved key wakes no screen.
    await ctx.keys.update(record => withEpochKey(record, 'cnv_test', 5, key))
    expect(events).deep.equals([])

    // A reset's request for the current segment: only its epoch key grants it.
    const reset: ChatGrantRequest = {
      id: 7,
      conversationId: 'cnv_test',
      epoch: 3,
      userId: request.userId,
      identityId: request.identityId,
      identityKey: request.identityKey,
      pukGeneration: 1,
      pukPublicKey: request.pukPublicKey,
      pukSignature: request.pukSignature,
      identityReset: true,
      canApprove: true,
      openedAt: request.openedAt
    }
    ctx.memory.grants = [reset]
    expect(engine.approvals()[0]).include({ requestId: 7, canApprove: false })
    await ctx.keys.update(record => withEpochKey(record, 'cnv_test', 3, key))
    expect(events).deep.equals(['approvals'])
    expect(engine.approvals()[0]).include({ requestId: 7, canApprove: true })
    // An update that changes nothing is not news.
    await ctx.keys.update(record => record)
    expect(events).length(1)

    // A reset with older history: either key grants it.
    ctx.memory.grants = [{ ...reset, epoch: 4 }]
    ctx.memory.historyGrants = [{ ...request, requiresApproval: true }]
    expect(engine.approvals()).length(1)
    expect(engine.approvals()[0]).include({
      requestId: 7,
      history: true,
      canApprove: true
    })
    await ctx.keys.update(record => ({ ...record, epochKeys: {} }))
    expect(engine.approvals()[0]).include({ requestId: 7, canApprove: false })
    await ctx.keys.update(record => withEpochKey(record, 'cnv_test', 4, key))
    expect(engine.approvals()[0]).include({ requestId: 7, canApprove: true })

    // A historical request alone: the older key, inside epochs that check out.
    ctx.memory.grants = []
    await ctx.keys.update(record =>
      withEpochKey(record, 'cnv_test', 1, new Uint8Array(32).fill(7))
    )
    const first = {
      ...state.epochs.get(1)!.record,
      signature: b64(
        signEpoch(
          { conversationId: 'cnv_test', epoch: 1, previousKeyBox: null },
          identityKeys.secretKey
        )
      )
    }
    state.epochs.delete(1)
    expect(engine.approvals()[0]).include({
      requestId: `history:${request.id}`,
      canApprove: false
    })
    events.length = 0
    await takeEpochs(ctx, 'cnv_test', state, [first])
    expect(events).deep.equals(['approvals'])
    expect(engine.approvals()[0]).include({
      requestId: `history:${request.id}`,
      canApprove: true
    })
    // An empty read takes nothing, and says nothing; nor does a key that
    // changes nothing this device can grant.
    await takeEpochs(ctx, 'cnv_test', state, [])
    await ctx.keys.update(record => withEpochKey(record, 'cnv_test', 6, key))
    await takeEpochs(ctx, 'cnv_test', state, [first])
    expect(events).length(1)

    // Epochs read with the chat, and from its historical stream, both tell
    // when they make an approval grantable.
    ctx.client.chatEpochs = async (_id, _after, query) => ({
      latest: 2,
      needsRotation: false,
      noHolder: false,
      epochs: [first],
      boxes: [],
      historyRecoveryVersion: 1,
      freshEpochsEnabled: false,
      ...(query == null ? {} : { nextBoxesCursor: '0', hasMoreBoxes: false })
    })
    for (const read of [syncEpochs, syncHistoryBoxes]) {
      state.epochs.delete(1)
      engine.approvals()
      events.length = 0
      await read(ctx, 'cnv_test')
      expect(events).includes('approvals')
      expect(engine.approvals()[0]).include({ canApprove: true })
    }

    // A record taken from elsewhere (enrolment, a PUK sync) tells too, when
    // it changes what this device holds.
    await ctx.keys.update(record => ({ ...record, epochKeys: {} }))
    engine.approvals()
    events.length = 0
    const held = ctx.keys.record
    await ctx.keys.replace(async () =>
      withEpochKey(held, 'cnv_test', 1, new Uint8Array(32).fill(7))
    )
    expect(events).deep.equals(['approvals'])

    // A request whose identity does not check out fails neither a key save
    // nor an epoch read, and says nothing.
    ctx.memory.grants = [{ ...reset, identityKey: '%%%' }]
    expect(() => engine.approvals()).throws()
    events.length = 0
    await ctx.keys.update(record => withEpochKey(record, 'cnv_test', 7, key))
    await takeEpochs(ctx, 'cnv_test', state, [first])
    expect(events).deep.equals([])
    ctx.memory.grants = []

    // While the device links or resets, a replaced record says nothing and
    // never fails, however many segments a reset asks for.
    ctx.memory.historyGrants = [
      { ...request, requiresApproval: true },
      { ...request, id: '9007199254740995', requiresApproval: true }
    ]
    events.length = 0
    for (const status of ['link', 'reset'] as const) {
      engine.status = status
      await ctx.keys.replace(async () => ctx.keys.record)
      await takeEpochs(ctx, 'cnv_test', state, [first])
    }
    expect(events).deep.equals([])
    engine.status = 'ready'
    engine.stop()
  })

  it('tells of a key record only once it is saved', async () => {
    const record = newRecord(userIdOfGumbo(1), 'cdv_test', newDeviceKeys())
    const seen: unknown[] = []
    const failing = new KeyHolder(
      {
        load: async () => record,
        save: async () => {
          throw new Error('disk full')
        },
        wipe: async () => {},
        exists: async () => true
      },
      record,
      () => true,
      next => seen.push(next)
    )
    try {
      await failing.update(start => ({ ...start, epochKeys: { cnv_x: {} } }))
      expect.fail('saved')
    } catch (error) {
      expect((error as Error).message).equals('disk full')
    }
    await failing.update(start => start)
    expect(seen).deep.equals([])
    const holder = new KeyHolder(
      {
        load: async () => record,
        save: async () => {},
        wipe: async () => {},
        exists: async () => true
      },
      record
    )
    const next = await holder.update(start => ({
      ...start,
      epochKeys: { cnv_x: {} }
    }))
    expect(holder.record).equals(next)
  })

  it('shows recovering only while delivered keys open, behind its own failure', async () => {
    const { ctx, state } = await grantFixture()
    const engine = new ChatEngine({
      client: ctx.client,
      userId: ctx.userId,
      device: { name: 'Unit device', platform: 'web' },
      store: {
        load: async () => ctx.keys.record,
        save: async () => {},
        exists: async () => true,
        wipe: async () => {}
      }
    })
    Object.assign(engine, { context: ctx, memory: ctx.memory })
    engine.status = 'ready'
    state.latest = 2
    state.historyRecoveryVersion = 1
    state.hasEarlier = true
    await ctx.keys.update(record => ({ ...record, epochKeys: {} }))
    expect(engine.view('cnv_test')!.historyRecovery).equals('waitingForHolder')
    const seen: string[] = []
    ctx.memory.subscribe(event => {
      if (event.type === 'conversation')
        seen.push(engine.view(event.conversationId)!.historyRecovery!)
    })
    // A read that finds nothing does not show recovering.
    await syncHistoryBoxes(ctx, 'cnv_test')
    expect(seen).not.include('recovering')
    const record = ctx.keys.record
    const original = ctx.client.chatEpochs
    let release: () => void = () => {}
    const held = new Promise<void>(resolve => {
      release = resolve
    })
    ctx.client.chatEpochs = async (id, after, query) => ({
      ...(await original(id, after, query)),
      ...(query == null
        ? {}
        : {
            nextBoxesCursor: '1',
            boxes: [
              {
                epoch: 1,
                identityId: record.identity!.id,
                pukGeneration: 1,
                grantedByUserId: userIdOfGumbo(2),
                box: b64(
                  hpkeSeal(
                    'grant',
                    record.puks[0].keys.publicKey,
                    epochAad({
                      conversationId: 'cnv_test',
                      epoch: 1,
                      recipientUserId: ctx.userId,
                      identityId: record.identity!.id,
                      generation: 1
                    }),
                    new Uint8Array(32).fill(9)
                  )
                )
              }
            ]
          })
    })
    // Hold the delivered key before it is stored.
    const keys = ctx.keys.update.bind(ctx.keys)
    ctx.keys.update = async change => {
      await held
      return await keys(change)
    }
    seen.length = 0
    const stream = syncHistoryBoxes(ctx, 'cnv_test')
    await settle()
    expect(seen).deep.equals(['recovering'])
    expect(engine.view('cnv_test')!.historyRecovery).equals('recovering')
    state.historyError = true
    expect(engine.view('cnv_test')!.historyRecovery).equals('retryableError')
    state.historyError = false
    release()
    await stream
    expect(seen.at(-1)).not.equals('recovering')
    expect(engine.view('cnv_test')!.historyRecovery).not.equals('recovering')
    engine.stop()
  })
  it('keeps pre-boundary messages recoverable and never reopens cleared ciphertext', async () => {
    const { ctx, state } = await grantFixture()
    await ctx.keys.update(record => ({ ...record, epochKeys: {} }))
    const envelope: ChatMessage = {
      id: 'msg_locked',
      seq: 1,
      conversationId: 'cnv_test',
      epoch: 1,
      senderUserId: ctx.userId,
      senderIdentityId: 'cid_test',
      kind: 'post',
      targetIds: null,
      nonce: '',
      signature: '',
      attachmentIds: [],
      createdAt: '2026-10-01T00:00:00Z',
      ciphertext: 'unopened',
      clearedAt: null
    }
    expect(await openEnvelope(ctx, state, envelope)).deep.equals({
      status: 'lost'
    })
    state.historyRecoveryVersion = 1
    expect(await openEnvelope(ctx, state, envelope)).deep.equals({
      status: 'locked'
    })
    expect(
      await openEnvelope(ctx, state, { ...envelope, ciphertext: '' })
    ).deep.equals({ status: 'cleared' })
  })
  it('repairs existing server-box ownership before any fresh publication', async () => {
    const { ctx, state } = await grantFixture()
    const original = ctx.client.chatEpochs
    // A box this device cannot open: the server still says it holds the key.
    ctx.client.chatEpochs = async (...args) => ({
      ...(await original(...args)),
      boxes: [
        {
          epoch: 2,
          identityId: ctx.keys.record.identity!.id,
          pukGeneration: 1,
          box: b64(new Uint8Array(80)),
          grantedByUserId: null
        }
      ]
    })
    let refreshes = 0
    let publications = 0
    ctx.refreshKeys = async () => {
      refreshes++
    }
    ctx.client.postChatEpoch = async () => {
      publications++
      throw new Error('must not rotate')
    }
    try {
      await epochForSend(ctx, 'cnv_test')
      expect.fail('missing local keys')
    } catch (error) {
      expect((error as Error).message).contains('repaired')
    }
    expect(refreshes).equals(1)
    expect(publications).equals(0)
    ctx.refreshKeys = async () => {
      await ctx.keys.update(record =>
        withEpochKey(record, 'cnv_test', 2, new Uint8Array(32).fill(8))
      )
    }
    expect(await epochForSend(ctx, 'cnv_test')).equals(2)
    expect(publications).equals(0)
    expect(state.latest).equals(2)
  })
  it('starts fresh encryption after an identity reset in the same engine', async () => {
    const { ctx, state, request } = await grantFixture()
    const engine = new ChatEngine({
      client: ctx.client,
      userId: ctx.userId,
      device: { name: 'Unit device', platform: 'web' },
      store: {
        load: async () => ctx.keys.record,
        save: async () => {},
        exists: async () => true,
        wipe: async () => {}
      }
    })
    Object.assign(engine, { context: ctx, memory: ctx.memory })
    engine.status = 'ready'
    const original = ctx.client.chatEpochs
    let latest = 2
    let boxes = [
      {
        epoch: 2,
        identityId: ctx.keys.record.identity!.id,
        pukGeneration: 1,
        box: b64(new Uint8Array(80)),
        grantedByUserId: null
      }
    ]
    ctx.client.chatEpochs = async (...args) => ({
      ...(await original(...args)),
      latest,
      freshEpochsEnabled: true,
      boxes
    })
    await syncEpochs(ctx, 'cnv_test')
    expect(engine.view('cnv_test')!.sendReadiness).equals('repairRequired')
    // The reset drops every key; the server stops serving the old identity's box.
    await ctx.keys.replace(async () => ({
      ...ctx.keys.record,
      identity: { id: 'cid_reset', keys: newIdentityKey() },
      puks: [{ generation: 1, keys: newPukKey() }],
      epochKeys: {}
    }))
    boxes = []
    ctx.client.chatMembers = async () => [
      {
        userId: request.userId,
        shortName: 'Peer',
        avatarUrl: null,
        label: '',
        affiliations: '',
        isModerator: false,
        isApprover: true,
        eligible: false,
        hasIdentity: true,
        identityKey: request.identityKey,
        generation: 1
      }
    ]
    ctx.client.postChatEpoch = async (_id, body) => {
      expect(body).include({ mode: 'fresh', epoch: 3 })
      latest = 3
      return { epoch: 3, chainBreak: true, boxed: 1, grantRequests: 0 }
    }
    expect(await epochForSend(ctx, 'cnv_test')).equals(3)
    expect(state.latestHasServerBox).equals(false)
    expect(engine.view('cnv_test')!.sendReadiness).equals('ready')
    engine.stop()
  })
  it('publishes fresh encryption for verified current recipients without rewriting old keys', async () => {
    const { ctx, request } = await grantFixture()
    const original = ctx.client.chatEpochs
    let latest = 2
    ctx.client.chatEpochs = async (...args) => ({
      ...(await original(...args)),
      latest,
      freshEpochsEnabled: true
    })
    ctx.client.chatMembers = async () => [
      {
        userId: request.userId,
        shortName: 'Peer',
        avatarUrl: null,
        label: '',
        affiliations: '',
        isModerator: false,
        isApprover: true,
        eligible: false,
        hasIdentity: true,
        identityKey: request.identityKey,
        generation: 1
      }
    ]
    const old = ctx.keys.record.epochKeys.cnv_test['1']
    ctx.client.postChatEpoch = async (id, body) => {
      expect(id).equals('cnv_test')
      expect(body).include({ mode: 'fresh', epoch: 3, previousKeyBox: null })
      expect(body.boxes.map(box => box.userId)).deep.equals([request.userId])
      latest = 3
      return { epoch: 3, chainBreak: true, boxed: 1, grantRequests: 0 }
    }
    expect(await epochForSend(ctx, 'cnv_test')).equals(3)
    expect(ctx.keys.record.epochKeys.cnv_test['1']).equals(old)
    expect(ctx.keys.record.epochKeys.cnv_test['3']).not.equals(undefined)
  })
  it('refuses fresh sending when disabled or read-only without calling publication', async () => {
    const { ctx, state } = await grantFixture()
    let published = false
    ctx.client.postChatEpoch = async () => {
      published = true
      throw new Error('unexpected')
    }
    for (const [canPost, reason] of [
      [true, 'disabled'],
      [false, 'read-only']
    ] as const) {
      state.summary.canPost = canPost
      try {
        await epochForSend(ctx, 'cnv_test')
        expect.fail('send should be restricted')
      } catch (error) {
        expect((error as Error).message).contains(reason)
      }
    }
    expect(published).equals(false)
  })
})
