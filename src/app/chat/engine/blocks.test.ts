import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  type ChatBlock,
  type ChatConversation,
  type ChatMessage,
  TeamStationClient
} from '../../../common/api'
import { newDeviceKeys } from '../../../common/chatCrypto/keys'
import { sealAttachment } from '../../../common/chatCrypto/stream'
import { HttpError } from '../../../common/errors'
import { userIdOfGumbo } from '../../../common/userId'
import { testCachingClient } from '../../../test/testCachingClient'
import { searchCachedChats } from '../chatSearch'
import { chat, member } from '../chatViews.test.helpers'
import { b64, newRecord } from '../keyRecord'
import { foldMessages } from './apply'
import { type EngineContext, KeyHolder } from './context'
import { IdentityCache } from './decrypt'
import { ChatEngine } from './engine'
import type { ChatMemory } from './store'
import { syncList, syncMembers, syncMessages } from './sync'

const me = userIdOfGumbo(1)
const peer = userIdOfGumbo(2)
const alias = userIdOfGumbo(3)
const block: ChatBlock = {
  userId: peer,
  userIds: [peer, alias],
  shortName: 'Fixture Peer',
  avatarUrl: null,
  createdAt: '2027-01-01T00:00:00Z'
}
function fixture(trackGroupMentions = false): {
  engine: ChatEngine
  client: TeamStationClient
  memory: ChatMemory
} {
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
    lastOwnPostAt: null,
    hiddenBefore: null,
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
    trackGroupMentions,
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
  return {
    engine,
    client,
    memory: (engine as unknown as { memory: ChatMemory }).memory
  }
}
function installContext(
  f: ReturnType<typeof fixture>,
  client: EngineContext['client'] = f.client
): EngineContext {
  const ctx: EngineContext = {
    client,
    memory: f.memory,
    userId: me,
    pageSize: 50,
    keys: new KeyHolder(
      {
        load: async () => undefined,
        save: async () => {},
        exists: async () => false,
        wipe: async () => {}
      },
      newRecord(me, 'cdv_fixture', newDeviceKeys())
    ),
    identities: new IdentityCache(client),
    refreshKeys: async () => {}
  }
  Object.assign(f.engine, {
    context: ctx,
    status: 'ready',
    blockPolicyPending: false
  })
  return ctx
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let complete!: (value: T) => void
  const promise = new Promise<T>(resolve => {
    complete = resolve
  })
  return { promise, resolve: complete }
}
function envelope(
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

describe('client personal blocking', () => {
  it('fails closed before the first list when blocks cannot be read', async () => {
    const f = fixture()
    let listed = false
    f.client.chatBlocks = async () => {
      throw new Error('offline')
    }
    f.client.chatConversations = async () => {
      listed = true
      return []
    }
    try {
      await f.engine.refresh()
      expect.fail('must fail')
    } catch (error) {
      expect(String(error)).contains('offline')
    }
    expect(listed).equals(false)
    expect(f.engine.conversations()).deep.equals([])
    f.engine.stop()
  })
  it('serializes a stale read before the write and rejects later completions after stop', async () => {
    const f = fixture()
    const read = deferred<ChatBlock[]>()
    let started!: () => void
    const requested = new Promise<void>(resolve => {
      started = resolve
    })
    let rows: ChatBlock[] = []
    let writes = 0
    f.client.chatBlocks = async () => {
      started()
      return await read.promise
    }
    f.client.setChatBlock = async () => {
      writes++
      rows = [block]
      return rows
    }
    const refresh = f.engine.refresh()
    await requested
    const write = f.engine.setBlocked(peer, true)
    expect(writes).equals(0)
    f.client.chatBlocks = async () => rows
    read.resolve([])
    await Promise.all([refresh, write])
    expect(f.engine.isBlocked(alias)).equals(true)
    const late = deferred<ChatBlock[]>()
    f.client.setChatBlock = async () => await late.promise
    const pending = f.engine.setBlocked(peer, false)
    f.engine.stop()
    late.resolve([])
    await pending
    expect(f.engine.isBlocked(peer)).equals(true)
  })
  for (const staleOutcome of ['resolved', 'rejected'])
    it(
      'keeps search closed after a block hint overtakes a ' +
        staleOutcome +
        ' block read and the new read fails',
      async () => {
        const f = fixture(true)
        await f.engine.refresh()
        const state = f.memory.state('cnv_1')!
        const message = envelope(1, peer)
        state.envelopes.set(1, message)
        state.opened.set(message.id, {
          status: 'ok',
          replacedIdentity: false,
          content: {
            type: 'text',
            body: 'Practice',
            mentions: [],
            attachments: []
          }
        })
        const matches = (): number =>
          searchCachedChats(
            f.engine.chatSearchSource().conversations,
            'Practice'
          ).length
        const oldStarted = deferred<boolean>()
        const old = deferred<ChatBlock[]>()
        const currentStarted = deferred<boolean>()
        const current = deferred<boolean>()
        f.client.chatBlocks = async () => {
          oldStarted.resolve(true)
          const rows = await old.promise
          if (staleOutcome === 'rejected')
            throw new Error('Old policy unavailable')
          return rows
        }
        try {
          expect(matches()).equals(1)
          const pending = f.engine.refresh()
          await oldStarted.promise
          f.client.chatBlocks = async () => {
            currentStarted.resolve(true)
            await current.promise
            throw new HttpError('offline', 'Disconnected')
          }
          const internal = f.engine as unknown as {
            hint: (event: { type: 'chatUser'; kind: 'blocks' }) => void
          }
          internal.hint({ type: 'chatUser', kind: 'blocks' })
          expect(matches()).equals(0)
          old.resolve([])
          await currentStarted.promise
          await pending
          expect(f.engine.chatSearchSource()).deep.equals({
            conversations: [],
            loading: true,
            failed: false
          })
          current.resolve(true)
          await f.engine.idle()
          expect(f.engine.chatSearchSource()).deep.equals({
            conversations: [],
            loading: false,
            failed: true
          })
          f.client.chatBlocks = async () => [block]
          await f.engine.refresh()
          expect(f.engine.isBlocked(peer)).equals(true)
          expect(matches()).equals(0)
        } finally {
          old.resolve([])
          current.resolve(true)
          f.engine.stop()
        }
      }
    )

  it('purges cached plaintext, pins and typing while retaining moderator deletion metadata', async () => {
    const f = fixture()
    await f.engine.refresh()
    const state = f.memory.state('cnv_1')!
    const post = envelope(1, alias)
    const deletion = envelope(2, peer, 'moderatorDelete', ['msg_3'])
    state.envelopes.set(1, post)
    state.envelopes.set(2, deletion)
    state.opened.set(post.id, {
      status: 'ok',
      content: {
        type: 'text',
        body: 'Private cached content',
        mentions: [],
        attachments: []
      },
      replacedIdentity: false
    })
    state.typing.set(peer, Date.now() + 10000)
    f.client.setChatBlock = async () => [block]
    f.client.chatBlocks = async () => [block]
    await f.engine.setBlocked(peer, true)
    expect(state.opened.size).equals(0)
    expect([...state.envelopes.keys()]).deep.equals([2])
    expect(state.typing.size).equals(0)
    expect(f.engine.view('cnv_1')!.messages).deep.equals([])
    expect(f.engine.conversations()[0].preview).equals('')
    f.engine.stop()
  })
  it('restores blocked messages across every previously loaded page on unblock', async () => {
    const f = fixture()
    await f.engine.refresh()
    const state = f.memory.state('cnv_1')!
    const rows = Array.from({ length: 6 }, (_, i) =>
      envelope(i + 1, i % 2 === 0 ? peer : me)
    )
    for (const row of rows) state.envelopes.set(row.seq, row)
    state.oldestSeq = 1
    state.newestSeq = 6
    state.summary.lastSeq = 6
    let blocked = false
    f.client.setChatBlock = async (_id, value) => {
      blocked = value
      return value ? [block] : []
    }
    f.client.chatBlocks = async () => (blocked ? [block] : [])
    f.client.chatMessages = async (_id, query = {}) => {
      const visible = rows.filter(
        row =>
          (!blocked || row.senderUserId !== peer) &&
          (query.before == null || row.seq < query.before) &&
          (query.after == null || row.seq > query.after)
      )
      return query.after == null
        ? visible.slice(-(query.limit ?? 2))
        : visible.slice(0, query.limit ?? 2)
    }
    const record = newRecord(me, 'cdv_test', newDeviceKeys())
    const ctx: EngineContext = {
      client: f.client,
      memory: f.memory,
      pageSize: 2,
      userId: me,
      keys: new KeyHolder(
        {
          load: async () => record,
          save: async () => {},
          wipe: async () => {},
          exists: async () => true
        },
        record
      ),
      identities: new IdentityCache(f.client),
      refreshKeys: async () => {}
    }
    await f.engine.setBlocked(peer, true)
    await syncMessages(ctx, 'cnv_1')
    expect([...state.envelopes.keys()].sort((a, b) => a - b)).deep.equals([
      2, 4, 6
    ])
    await f.engine.setBlocked(peer, false)
    await syncMessages(ctx, 'cnv_1')
    expect([...state.envelopes.keys()].sort((a, b) => a - b)).deep.equals([
      1, 2, 3, 4, 5, 6
    ])
    expect(state.oldestSeq).equals(1)
    f.engine.stop()
  })
  it('discards a list fetched before block policy changes', async () => {
    const f = fixture()
    const oldList = await f.client.chatConversations()
    const stale = deferred<ChatConversation[]>()
    let calls = 0
    f.client.chatConversations = async () =>
      ++calls === 1 ? await stale.promise : []
    const pending = syncList({ client: f.client, memory: f.memory })
    f.memory.blockRevision++
    stale.resolve(oldList)
    await pending
    expect(calls).equals(2)
    expect(f.memory.conversations.size).equals(0)
    f.engine.stop()
  })
  it('ignores a blocked sender in an in-flight server page and processes personal change hints', async () => {
    const f = fixture()
    await f.engine.refresh()
    f.memory.blockedUserIds.add(peer)
    let page = 0
    f.client.chatMessages = async () =>
      ++page === 1 ? [envelope(1, peer)] : []
    const record = newRecord(me, 'cdv_test', newDeviceKeys())
    const ctx: EngineContext = {
      client: f.client,
      memory: f.memory,
      pageSize: 50,
      userId: me,
      keys: new KeyHolder(
        {
          load: async () => record,
          save: async () => {},
          wipe: async () => {},
          exists: async () => true
        },
        record
      ),
      identities: new IdentityCache(f.client),
      refreshKeys: async () => {}
    }
    await syncMessages(ctx, 'cnv_1')
    expect(f.memory.state('cnv_1')!.envelopes.size).equals(0)
    f.client.chatBlocks = async () => [block]
    const internal = f.engine as unknown as {
      hint: (event: { type: 'chatUser'; kind: 'blocks' }) => void
    }
    internal.hint({ type: 'chatUser', kind: 'blocks' })
    await f.engine.idle()
    expect(f.engine.isBlocked(alias)).equals(true)
    f.engine.stop()
  })
  it('rejects an attachment download that finishes after a block change', async () => {
    const f = fixture()
    await f.engine.refresh()
    ;(
      f.engine as unknown as { context: Pick<EngineContext, 'client'> }
    ).context = { client: f.client }
    ;(f.engine as unknown as { status: string }).status = 'ready'
    const sealed = sealAttachment(new Uint8Array([1, 2, 3]))
    const download = deferred<Uint8Array>()
    const options = (
      f.engine as unknown as {
        options: { fetchBytes: () => Promise<Uint8Array> }
      }
    ).options
    options.fetchBytes = async () => await download.promise
    f.client.chatAttachment = async () => ({
      id: 'fixture',
      conversationId: 'cnv_1',
      size: 3,
      digest: b64(sealed.digest),
      expiresAt: undefined,
      completed: true,
      url: 'https://example.test/fixture'
    })
    const pending = f.engine.openAttachment({
      id: 'fixture',
      key: b64(sealed.key),
      digest: b64(sealed.digest),
      size: 3,
      contentType: 'application/octet-stream',
      fileName: 'fixture.bin'
    })
    f.memory.blockRevision++
    download.resolve(sealed.blob)
    try {
      await pending
      expect.fail('must reject')
    } catch (error) {
      expect(String(error)).contains('no longer available')
    }
    f.engine.stop()
  })
  it('folds blocked posts and reactions out but honors a blocked moderator removal', () => {
    const rows = [
      envelope(1, peer),
      envelope(2, me),
      envelope(3, peer, 'reaction'),
      envelope(4, peer, 'moderatorDelete', ['msg_2'])
    ]
    const folded = foldMessages({
      envelopes: rows,
      opened: new Map(),
      me,
      names: new Map(),
      reads: [],
      blockedUserIds: new Set([peer])
    })
    expect(folded).has.length(1)
    expect(folded[0]).includes({
      id: 'msg_2',
      status: 'removed',
      removedBy: 'moderator'
    })
    expect(folded[0].reactions).deep.equals([])
  })
})
describe('web chat cached search source', () => {
  it('refolds only the changed room while saved pages load and peers type', async () => {
    const f = fixture(true)
    const [room] = await f.client.chatConversations()
    const direct = { ...room, kind: 'dm' as const, memberCount: 2 }
    const other = { ...direct, id: 'cnv_other' }
    f.memory.setList([direct, other])
    const ctx = installContext(f)
    const calls = new Map<string, number>()
    for (const [id, state] of f.memory.conversations) {
      state.members = [member(me, 'Viewer'), member(peer, 'Teammate')]
      state.synced = true
      state.newestSeq = 1
      const message = { ...envelope(1, peer), conversationId: id }
      state.envelopes.set(1, message)
      state.opened.set(message.id, {
        status: 'ok',
        replacedIdentity: false,
        content: {
          type: 'text',
          body: 'Game notes',
          attachments: [],
          mentions: []
        }
      })
      const opened = state.opened.get.bind(state.opened)
      state.opened.get = key => {
        calls.set(id, (calls.get(id) ?? 0) + 1)
        return opened(key)
      }
    }
    ctx.client.cachedChatMessages = async () => []
    f.engine.conversations()
    const first = f.engine.chatSearchSource().conversations
    const baseline = new Map(calls)
    let events = 0
    f.engine.subscribe(event => {
      if (event.type !== 'conversation') return
      events++
      f.engine.chatSearchSource()
    })
    try {
      f.engine.prepareSearchMembers()
      await f.engine.idle()
      const inner = f.engine as unknown as {
        typed: (id: string, user: string) => void
      }
      inner.typed(room.id, peer)
      expect(events).greaterThan(1)
      expect(calls).deep.equals(baseline)
      expect(f.engine.chatSearchSource().conversations).equals(first)
      const changed = f.memory.state(room.id)!
      changed.opened.clear()
      const second = f.engine.chatSearchSource().conversations
      expect(second[1]).equals(first[1])
      expect(second[0].messages[0].status).not.equals('ok')
      expect(calls.get(other.id)).equals(baseline.get(other.id))
      expect(calls.get(room.id)!).greaterThan(baseline.get(room.id)!)
      let bodyReads = 0
      const held = second[1].messages[0]
      const body = held.body
      Object.defineProperty(held, 'body', {
        get: () => {
          bodyReads++
          return body
        }
      })
      expect(searchCachedChats(second, 'notes')).length(1)
      const initialBodyReads = bodyReads
      let lists = 0
      f.client.chatConversations = async () => {
        lists++
        return structuredClone([
          { ...direct, lastSeq: direct.lastSeq + 1 },
          other
        ])
      }
      f.client.chatMessages = async () => []
      const socket = f.engine as unknown as {
        hint: (event: {
          type: 'chat'
          kind: 'message'
          conversationId: string
          seq: number
        }) => void
      }
      socket.hint({
        type: 'chat',
        kind: 'message',
        conversationId: room.id,
        seq: direct.lastSeq + 1
      })
      await f.engine.idle()
      const relisted = f.engine.chatSearchSource().conversations
      expect(lists).equals(1)
      expect(relisted[1]).equals(second[1])
      expect(calls.get(other.id)).equals(baseline.get(other.id))
      expect(searchCachedChats(relisted, 'notes')).length(1)
      expect(initialBodyReads).greaterThan(0)
      expect(bodyReads).equals(initialBodyReads)
    } finally {
      f.engine.stop()
    }
  })

  it('uses a verified later wording for its own original while an unresolved newer edit keeps only its author’s older text uncertain', async () => {
    const f = fixture(true)
    const [room] = await f.client.chatConversations()
    f.memory.setList([room])
    const state = f.memory.state(room.id)!
    installContext(f)
    const first = envelope(1, peer)
    const second = envelope(2, peer)
    const unknown = envelope(3, peer, 'edit')
    const known = envelope(4, peer, 'edit')
    const outsider = envelope(5, me, 'edit')
    for (const row of [first, second, unknown, known, outsider])
      state.envelopes.set(row.seq, row)
    for (const row of [first, second])
      state.opened.set(row.id, {
        status: 'ok',
        replacedIdentity: false,
        content: {
          type: 'text',
          body: 'Original topic',
          attachments: [],
          mentions: []
        }
      })
    state.opened.set(known.id, {
      status: 'ok',
      replacedIdentity: false,
      content: {
        type: 'edit',
        body: 'Confirmed topic',
        targetId: first.id,
        mentions: []
      }
    })
    state.opened.set(outsider.id, {
      status: 'ok',
      replacedIdentity: false,
      content: {
        type: 'edit',
        body: 'Other topic',
        targetId: second.id,
        mentions: []
      }
    })
    const matches = (): string[] =>
      searchCachedChats(
        f.engine.chatSearchSource().conversations,
        'topic'
      ).flatMap(row => (row.kind === 'message' ? [row.messageId] : []))
    try {
      expect(matches()).deep.equals([first.id])
      const later = envelope(6, peer, 'edit')
      state.envelopes.set(later.seq, later)
      expect(matches()).deep.equals([])
    } finally {
      f.engine.stop()
    }
  })

  it('purges every retained result when ordinary history paging confirms loss of access and ignores an older denied request after rejoin', async () => {
    for (const replaced of [false, true]) {
      const f = fixture(true)
      const [room] = await f.client.chatConversations()
      f.memory.setList([room])
      const state = f.memory.state(room.id)!
      installContext(f)
      state.synced = true
      state.oldestSeq = 12
      state.hasEarlier = true
      state.envelopes.set(12, envelope(12, peer))
      const started = deferred<boolean>()
      const release = deferred<boolean>()
      f.client.chatMessages = async () => {
        started.resolve(true)
        await release.promise
        throw new HttpError('notFound', 'Membership ended')
      }
      try {
        const read = f.engine.loadEarlier(room.id).then(
          () => false,
          () => true
        )
        await started.promise
        if (replaced)
          f.memory.setList([{ ...room, hiddenBefore: '2027-02-01' }])
        release.resolve(true)
        expect(await read).equals(true)
        expect(f.engine.chatSearchSource().conversations.length).equals(
          replaced ? 1 : 0
        )
      } finally {
        f.engine.stop()
      }
    }
  })

  it('exposes pending membership and block checks and retries them after a transient failure', async () => {
    const f = fixture(true)
    const [room] = await f.client.chatConversations()
    f.memory.setList([{ ...room, kind: 'dm' }])
    installContext(f)
    const state = f.memory.state(room.id)!
    const inner = f.engine as unknown as {
      awaitBlockPolicy: () => void
      invalidateSearchMembership: (roomState: typeof state) => void
    }
    let online = false
    f.client.chatBlocks = async () => {
      if (!online) throw new Error('Disconnected')
      return []
    }
    f.client.chatMembers = async () => []
    const rooms = [{ ...room, kind: 'dm' as const }]
    f.client.chatConversations = async () => rooms
    try {
      inner.invalidateSearchMembership(state)
      expect(f.engine.chatSearchSource()).includes({
        loading: true,
        failed: false
      })
      inner.awaitBlockPolicy()
      await f.engine.refresh().catch(() => undefined)
      expect(f.engine.chatSearchSource()).includes({
        loading: false,
        failed: true
      })
      expect(f.engine.chatSearchSource().conversations).deep.equals([])
      online = true
      f.engine.prepareSearchMembers(true)
      await f.engine.idle()
      expect(f.engine.chatSearchSource()).includes({
        loading: false,
        failed: false
      })
      expect(f.engine.chatSearchSource().conversations).length(1)
      inner.invalidateSearchMembership(state)
      f.client.chatConversations = async () => {
        throw new Error('Disconnected')
      }
      await f.engine.refresh().catch(() => undefined)
      expect(f.engine.chatSearchSource()).includes({
        loading: false,
        failed: true
      })
      f.client.chatConversations = async () => rooms
      f.engine.prepareSearchMembers(true)
      await f.engine.idle()
      expect(f.engine.chatSearchSource().conversations).length(1)
    } finally {
      f.engine.stop()
    }
  })

  it('invalidates decrypted rooms on a collection refusal until a fresh list confirms access', async () => {
    const f = fixture(true)
    const [room] = await f.client.chatConversations()
    installContext(f)
    f.memory.setList([room])
    const state = f.memory.state(room.id)!
    const message = envelope(1, peer)
    state.envelopes.set(1, message)
    state.opened.set(message.id, {
      status: 'ok',
      replacedIdentity: false,
      content: {
        type: 'text',
        body: 'Private practice',
        mentions: [],
        attachments: []
      }
    })
    const matches = (): number =>
      searchCachedChats(
        f.engine.chatSearchSource().conversations,
        'Private practice'
      ).length
    const old = deferred<ChatConversation[]>()
    f.client.chatConversations = async () => await old.promise
    const beforeRefusal = syncList({ client: f.client, memory: f.memory })
    try {
      expect(matches()).equals(1)
      f.client.chatConversations = async () => {
        throw new HttpError('forbidden', 'Chat access denied', {
          reason: 'underAge'
        })
      }
      await f.engine.refresh().catch(() => undefined)
      old.resolve([room])
      await beforeRefusal
      expect(f.engine.chatSearchSource()).deep.equals({
        conversations: [],
        loading: false,
        failed: true
      })
      f.client.chatConversations = async fresh => {
        if (fresh === true) throw new HttpError('offline', 'Disconnected')
        return [room]
      }
      f.engine.prepareSearchMembers(true)
      await f.engine.idle()
      expect(f.engine.chatSearchSource()).deep.equals({
        conversations: [],
        loading: false,
        failed: true
      })
      f.client.chatConversations = async fresh => {
        expect(fresh).equals(true)
        return [room]
      }
      f.engine.prepareSearchMembers(true)
      await f.engine.idle()
      expect(f.engine.chatSearchSource().conversations).length(1)
      expect(f.memory.state(room.id)).not.equals(state)
      expect(matches()).equals(0)
    } finally {
      f.engine.stop()
    }
  })

  for (const endpoint of ['history', 'search roster'] as const)
    it(
      'retires all decrypted rooms immediately on an age refusal from ' +
        endpoint,
      async () => {
        const f = fixture(true)
        const [room] = await f.client.chatConversations()
        const rooms = [room, { ...room, id: 'cnv_other' }]
        installContext(f)
        f.memory.setList(rooms)
        for (const [id, state] of f.memory.conversations) {
          state.synced = true
          state.hasEarlier = true
          state.oldestSeq = 8
          const row = { ...envelope(8, peer), conversationId: id }
          state.envelopes.set(row.seq, row)
          state.opened.set(row.id, {
            status: 'ok',
            replacedIdentity: false,
            content: {
              type: 'text',
              body: 'Team notes',
              mentions: [],
              attachments: []
            }
          })
        }
        const matches = (): number =>
          searchCachedChats(
            f.engine.chatSearchSource().conversations,
            'Team notes'
          ).length
        const oldList = deferred<ChatConversation[]>()
        f.client.chatConversations = async () => await oldList.promise
        const list = syncList({ client: f.client, memory: f.memory })
        const late = deferred<boolean>()
        const lateStarted = deferred<boolean>()
        const error = new HttpError('forbidden', 'Chat age restriction', {
          reason: endpoint === 'history' ? 'underAge' : 'ageRequired'
        })
        f.client.chatMessages = async id => {
          if (id === 'cnv_other') {
            lateStarted.resolve(true)
            await late.promise
          }
          throw error
        }
        const delayed = f.engine
          .loadEarlier('cnv_other')
          .catch((e: unknown) => e)
        await lateStarted.promise
        const refused = deferred<boolean>()
        const unsubscribe = f.engine.subscribe(event => {
          if (
            event.type === 'conversations' &&
            f.engine.conversations().length === 0
          )
            refused.resolve(true)
        })
        try {
          expect(matches()).equals(2)
          if (endpoint === 'history') {
            expect(
              await f.engine.loadEarlier(room.id).catch((e: unknown) => e)
            ).equals(error)
          } else {
            f.client.chatMembers = async () => {
              throw error
            }
            f.engine.prepareSearchMembers()
          }
          await refused.promise
          oldList.resolve(rooms)
          await list
          expect(matches()).equals(0)
          expect(f.engine.view(room.id)).equals(undefined)
          expect(f.engine.view('cnv_other')).equals(undefined)
          expect(f.engine.chatSearchSource()).deep.equals({
            conversations: [],
            loading: false,
            failed: true
          })
          f.client.chatConversations = async fresh => {
            expect(fresh).equals(true)
            return rooms
          }
          await f.engine.refresh()
          late.resolve(true)
          expect(await delayed).equals(error)
          expect(f.engine.chatSearchSource().conversations).length(2)
          expect(matches()).equals(0)
        } finally {
          oldList.resolve(rooms)
          late.resolve(true)
          unsubscribe()
          f.engine.stop()
        }
      }
    )

  it('observes a refusal from a chat request outside the engine until it stops listening', async () => {
    const f = fixture(true)
    const [room] = await f.client.chatConversations()
    const client = testCachingClient({
      userId: me,
      fetch: async () =>
        new Response(
          JSON.stringify({
            code: 'forbidden',
            message: 'Chat age restriction',
            details: { reason: 'ageRequired' }
          }),
          { status: 403, headers: { 'content-type': 'application/json' } }
        )
    })
    const options = (
      f.engine as unknown as { options: { client: TeamStationClient } }
    ).options
    options.client = client
    const stop = f.engine.listen()
    try {
      f.memory.setList([room])
      await client.chatReads(room.id).catch(() => undefined)
      expect(f.engine.view(room.id)).equals(undefined)
      stop()
      f.memory.setList([room])
      await client.chatReads(room.id).catch(() => undefined)
      expect(f.engine.view(room.id)).not.equals(undefined)
    } finally {
      f.engine.stop()
    }
  })

  it('finds held pages in an inactive chat and omits an uncached server match without fetching history', async () => {
    const f = fixture()
    const [summary] = await f.client.chatConversations()
    f.client.chatConversations = async () => [
      summary,
      { ...summary, id: 'cnv_other' }
    ]
    let historyReads = 0
    f.client.chatMessages = async () => {
      historyReads++
      return [envelope(900, peer)]
    }
    try {
      await f.engine.refresh()
      const state = f.memory.state(summary.id)!
      for (let seq = 1; seq <= 351; seq++) {
        const original = envelope(seq, peer)
        state.envelopes.set(seq, original)
        state.opened.set(original.id, {
          status: 'ok',
          replacedIdentity: false,
          content: {
            type: 'text',
            body: seq === 1 || seq === 350 ? 'Field practice' : 'Catch',
            mentions: [],
            attachments: []
          }
        })
      }
      state.synced = true
      state.newestSeq = 351
      state.oldestSeq = 1
      const query = (): ReturnType<typeof searchCachedChats> =>
        searchCachedChats(f.engine.chatSearchSource().conversations, 'PRACTICE')
      expect(
        query().map(hit =>
          hit.kind === 'message' ? hit.messageId : hit.chat.id
        )
      ).to.have.members(['msg_1', 'msg_350'])
      const deletion = envelope(352, peer, 'delete', ['msg_1'])
      state.envelopes.set(352, deletion)
      expect(
        query().map(hit => hit.kind === 'message' && hit.messageId)
      ).deep.equals(['msg_350'])
      f.client.chatBlocks = async () => [block]
      await f.engine.refresh()
      expect(query()).to.deep.equal([])
      f.client.chatConversations = async () => [{ ...summary, id: 'cnv_other' }]
      await f.engine.refresh()
      expect(
        f.engine.chatSearchSource().conversations.map(chat => chat.chat.id)
      ).deep.equals(['cnv_other'])
      f.engine.stop()
      expect(f.engine.chatSearchSource().conversations).to.deep.equal([])
      expect(historyReads).to.equal(0)
    } finally {
      f.engine.stop()
    }
  })

  it('reads missing group names in bounded batches and retries only failed lookups', async () => {
    const f = fixture()
    const [summary] = await f.client.chatConversations()
    const ids = Array.from({ length: 8 }, (_, i) => 'cnv_group_' + i)
    f.client.chatConversations = async () => ids.map(id => ({ ...summary, id }))
    const gates = new Map<string, ReturnType<typeof deferred<boolean>>>()
    const calls: string[] = []
    let active = 0
    let peak = 0
    let fail = true
    f.client.chatMembers = async id => {
      active++
      peak = Math.max(peak, active)
      calls.push(id)
      try {
        if (id === ids[3] && fail) throw new Error('offline')
        const gate = gates.get(id)
        if (gate != null) await gate.promise
        return [member(peer, 'Sandy Koufax')]
      } finally {
        active--
      }
    }
    for (const id of ids.slice(0, 3)) gates.set(id, deferred<boolean>())
    const waitFor = async (condition: () => boolean): Promise<void> => {
      for (let i = 0; i < 100 && !condition(); i++) await Promise.resolve()
      expect(condition()).to.equal(true)
    }
    try {
      await f.engine.refresh()
      f.engine.prepareSearchMembers()
      f.engine.prepareSearchMembers()
      expect(calls).deep.equals(ids.slice(0, 3))
      expect(f.engine.chatSearchSource().loading).to.equal(true)
      for (const gate of gates.values()) gate.resolve(true)
      await waitFor(() => !f.engine.chatSearchSource().loading)
      expect(f.engine.chatSearchSource().failed).to.equal(true)
      const hits = (): ReturnType<typeof searchCachedChats> =>
        searchCachedChats(f.engine.chatSearchSource().conversations, 'koufax')
      expect(hits()).to.have.length(7)
      fail = false
      f.engine.prepareSearchMembers(true)
      await waitFor(() => !f.engine.chatSearchSource().loading)
      expect(hits()).to.have.length(8)
      expect(f.engine.chatSearchSource().failed).to.equal(false)
      expect(calls).deep.equals([...ids, ids[3]])
      expect(peak).to.equal(3)
    } finally {
      f.engine.stop()
    }
  })
})

describe('web chat member visibility across updates', () => {
  it('retires a pending group roster when a list read changes the count without a membership hint', async () => {
    const f = fixture(true)
    const [room] = await f.client.chatConversations()
    const retired = deferred<Array<ReturnType<typeof member>>>()
    let calls = 0
    f.client.chatMembers = async () =>
      ++calls === 1 ? await retired.promise : [member(me, 'Fixture Catcher')]
    try {
      await f.engine.refresh()
      f.engine.prepareSearchMembers()
      expect(calls).equals(1)
      f.client.chatConversations = async () => [{ ...room, memberCount: 1 }]
      await syncList({ client: f.client, memory: f.memory })
      f.engine.prepareSearchMembers()
      retired.resolve([
        member(me, 'Fixture Catcher'),
        member(peer, 'Fixture Pitcher')
      ])
      await new Promise<void>(resolve => setImmediate(resolve))
      const source = f.engine.chatSearchSource().conversations
      expect(searchCachedChats(source, 'Fixture Pitcher')).deep.equals([])
      expect(searchCachedChats(source, 'Fixture Catcher')).to.have.length(1)
      expect(calls).equals(2)
    } finally {
      f.engine.stop()
    }
  })

  it('reuses a ready group roster on message relists and checks same-count replacements on refresh', async () => {
    const f = fixture(true)
    let calls = 0
    f.client.chatMembers = async () => [
      ++calls === 1
        ? member(peer, 'Fixture Pitcher')
        : member(alias, 'Fixture Catcher')
    ]
    try {
      await f.engine.refresh()
      f.engine.prepareSearchMembers()
      await new Promise<void>(resolve => setImmediate(resolve))
      await syncList({ client: f.client, memory: f.memory })
      f.engine.prepareSearchMembers()
      expect(calls).equals(1)
      expect(f.engine.chatSearchSource().conversations[0].memberNames).includes(
        'Fixture Pitcher'
      )
      await f.engine.refresh()
      expect(
        f.engine.chatSearchSource().conversations[0].memberNames
      ).not.includes('Fixture Pitcher')
      f.engine.prepareSearchMembers()
      await new Promise<void>(resolve => setImmediate(resolve))
      expect(f.engine.chatSearchSource().conversations[0].memberNames).includes(
        'Fixture Catcher'
      )
      expect(calls).equals(2)
    } finally {
      f.engine.stop()
    }
  })

  it('keeps a membership-hinted conversation hidden when SQLite has its old list and the connection fails after reading blocks', async () => {
    const f = fixture(true)
    const [room] = await f.client.chatConversations()
    const resumeList = deferred<boolean>()
    let offlineList = false
    const requests: string[] = []
    const client = testCachingClient({
      userId: me,
      fetch: async url => {
        const path =
          typeof url === 'string'
            ? url
            : url instanceof URL
              ? url.href
              : url.url
        requests.push(path)
        if (path.endsWith('/blocks')) return new Response('[]')
        if (offlineList) {
          await resumeList.promise
          throw new TypeError('Offline')
        }
        return new Response(JSON.stringify([room]))
      }
    })
    const holder = f.engine as unknown as {
      options: { client: TeamStationClient }
      hint: (event: {
        type: 'chat'
        conversationId: string
        kind: 'members'
      }) => void
    }
    holder.options.client = client
    try {
      await f.engine.refresh()
      expect(f.engine.chatSearchSource().conversations).length(1)
      const state = f.memory.state(room.id)!
      const post = { ...envelope(1, peer), ciphertext: 'cached' }
      state.searchOnly = new Set([post.seq])
      state.envelopes.set(post.seq, post)
      state.opened.set(post.id, {
        status: 'ok',
        replacedIdentity: false,
        content: {
          type: 'text',
          body: 'Earlier practice',
          mentions: [],
          attachments: []
        }
      })
      f.engine.revealCachedSearchMessage(room.id, post.id)
      const bodies = (): string[] | undefined =>
        f.engine.view(room.id)?.messages.map(row => row.body)
      expect(bodies()).deep.equals(['Earlier practice'])
      offlineList = true
      requests.length = 0
      holder.hint({ type: 'chat', conversationId: room.id, kind: 'members' })
      expect(f.engine.chatSearchSource().conversations).deep.equals([])
      expect(bodies()).equals(undefined)
      resumeList.resolve(true)
      await f.engine.idle()
      expect(requests.map(path => path.split('/').at(-1))).deep.equals([
        'blocks',
        'conversations'
      ])
      expect(
        (await client.chatConversations()).map(chat => chat.id)
      ).deep.equals([room.id])
      expect(f.engine.chatSearchSource().conversations).deep.equals([])
      expect(bodies()).equals(undefined)
      offlineList = false
      await f.engine.refresh()
      expect(f.engine.chatSearchSource().conversations).length(1)
      expect(bodies()).deep.equals(['Earlier practice'])
    } finally {
      resumeList.resolve(true)
      f.engine.stop()
    }
  })

  for (const historical of [false, true]) {
    it(`preserves the cached ${historical ? 'historical' : 'ordinary'} hit when open finishes before membership is confirmed`, async () => {
      const f = fixture(true)
      const [room] = await f.client.chatConversations()
      const post = { ...envelope(1, peer), epoch: 1, ciphertext: 'sealed' }
      const checking = deferred<boolean>()
      const resume = deferred<boolean>()
      let holdList = false
      const client = testCachingClient({
        userId: me,
        fetch: async input => {
          const path = new URL(
            typeof input === 'string' || input instanceof URL
              ? input
              : input.url,
            'https://example.test'
          )
          if (path.pathname.endsWith('/conversations')) {
            if (holdList) {
              checking.resolve(true)
              await resume.promise
            }
            return Response.json([room])
          }
          if (path.pathname.endsWith('/epochs'))
            return Response.json({
              epochs: [],
              boxes: [],
              latest: 0,
              needsRotation: false,
              noHolder: false
            })
          if (
            path.pathname.endsWith('/messages') &&
            path.searchParams.get('before') === '2'
          )
            return Response.json([post])
          return Response.json([])
        }
      })
      const holder = f.engine as unknown as {
        options: { client: TeamStationClient }
        hint: (event: {
          type: 'chat'
          conversationId: string
          kind: 'members'
        }) => void
      }
      holder.options.client = client
      try {
        await client.chatMessages(room.id, { before: 2 })
        await f.engine.refresh()
        installContext(f, client)
        const state = f.memory.state(room.id)!
        state.synced = true
        state.newestSeq = post.seq
        state.searchOnly = new Set(historical ? [post.seq] : [])
        state.envelopes.set(post.seq, post)
        state.opened.set(post.id, {
          status: 'ok',
          replacedIdentity: false,
          content: {
            type: 'text',
            body: 'Earlier practice',
            mentions: [],
            attachments: []
          }
        })
        f.engine.revealCachedSearchMessage(room.id, post.id)
        expect(f.engine.view(room.id)?.messages.map(row => row.id)).deep.equals(
          [post.id]
        )
        holdList = true
        holder.hint({ type: 'chat', kind: 'members', conversationId: room.id })
        await checking.promise
        expect(f.engine.view(room.id)).equals(undefined)
        expect(f.engine.conversations()[0].preview).equals(undefined)
        const error: unknown = await f.engine.open(room.id).then(
          () => null,
          (reason: unknown) => reason
        )
        expect(error).to.have.property('code', 'membershipPending')
        expect(await client.cachedChatMessages(me, room.id)).deep.equals([post])
        expect(f.engine.view(room.id)).equals(undefined)
        resume.resolve(true)
        await f.engine.idle()
        expect(
          f.engine.view(room.id)?.messages.map(row => row.body)
        ).deep.equals(['Earlier practice'])
      } finally {
        resume.resolve(true)
        f.engine.stop()
      }
    })
  }

  it('keeps a refused room out of an older in-flight list and a later offline fallback until readmission', async () => {
    const f = fixture(true)
    const [room] = await f.client.chatConversations()
    const other = { ...room, id: 'cnv_other' }
    f.memory.setList([room, other])
    Object.assign(f.engine, { blockPolicyPending: false })
    const old = deferred<ChatConversation[]>()
    f.client.chatConversations = async () => await old.promise
    const pending = syncList({ client: f.client, memory: f.memory })
    f.client.chatMembers = async id => {
      if (id === room.id) throw new HttpError('notFound', 'Membership ended')
      return []
    }
    f.engine.prepareSearchMembers()
    await new Promise<void>(resolve => setImmediate(resolve))
    // A later read of the other room still succeeds.
    old.resolve([room, other])
    await pending
    expect(f.memory.state(room.id)).equals(undefined)
    let online = false
    f.client.chatConversations = async fresh => {
      if (fresh === true && !online)
        throw new HttpError('offline', 'Disconnected')
      return [room, other]
    }
    await syncList({ client: f.client, memory: f.memory })
    expect(f.memory.state(room.id)).equals(undefined)
    online = true
    await syncList({ client: f.client, memory: f.memory })
    expect(f.memory.state(room.id)).not.equals(undefined)
    installContext(f)
    let denied: unknown
    try {
      await f.engine.open(room.id)
    } catch (error) {
      denied = error
    }
    expect(denied).instanceOf(HttpError)
    expect(f.memory.state(room.id)).equals(undefined)
    f.engine.stop()
  })

  it('leaves a hinted active message hidden after a cache-only empty tail until the deletion arrives', async () => {
    const f = fixture(true)
    const [room] = await f.client.chatConversations()
    f.memory.setList([room])
    const state = f.memory.state(room.id)!
    const held = envelope(1, peer)
    state.envelopes.set(1, held)
    state.opened.set(held.id, {
      status: 'ok',
      replacedIdentity: false,
      content: {
        type: 'text',
        body: 'Practice lineup',
        mentions: [],
        attachments: []
      }
    })
    state.newestSeq = state.oldestSeq = 1
    state.synced = true
    state.epochsAfter = 1
    const deletion = envelope(2, peer, 'delete', [held.id])
    let answer: ChatMessage[] | undefined = []
    const client = testCachingClient({
      userId: me,
      fetch: async () => {
        if (answer == null) throw new TypeError('Offline')
        return new Response(JSON.stringify(answer))
      }
    })
    installContext(f, client)
    const sync = f.engine as unknown as {
      syncParts: (id: string, parts: Set<'messages'>) => Promise<void>
    }
    const matches = (): number =>
      searchCachedChats(f.engine.chatSearchSource().conversations, 'Practice')
        .length
    await client.chatMessages(room.id, { after: 1, limit: 50 })
    expect(matches()).equals(1)
    state.searchMessagesPending = true
    state.searchHintThrough = 2
    answer = undefined
    let error: unknown
    try {
      await sync.syncParts(room.id, new Set(['messages']))
    } catch (e) {
      error = e
    }
    expect(error).instanceOf(HttpError)
    expect(matches()).equals(0)
    expect(
      await client.chatMessages(room.id, { after: 1, limit: 50 })
    ).deep.equals([])
    answer = [deletion]
    await sync.syncParts(room.id, new Set(['messages']))
    expect(matches()).equals(0)
    expect(state.searchMessagesPending).equals(false)
    f.engine.stop()
  })

  it('keeps pages read under an earlier cutoff out of the open conversation when offline', async () => {
    const f = fixture(true)
    const [room] = await f.client.chatConversations()
    const held = envelope(1, peer)
    const newer = { ...envelope(2, peer), createdAt: '2027-02-01T00:00:00Z' }
    const summary = { ...room, lastSeq: 2, hiddenBefore: newer.createdAt }
    let online = true
    const client = testCachingClient({
      userId: me,
      fetch: async url => {
        if (!online) throw new TypeError('Offline')
        return new Response(
          JSON.stringify(
            (typeof url === 'string'
              ? url
              : url instanceof URL
                ? url.href
                : url.url
            ).includes('after=')
              ? []
              : [held, newer]
          )
        )
      }
    })
    await client.chatMessages(room.id, { before: 3, limit: 50 })
    await client.chatMessages(room.id, { after: 2, limit: 50 })
    online = false
    f.memory.setList([summary])
    const state = f.memory.state(room.id)!
    const ctx = installContext(f, client)
    await syncMessages(ctx, room.id)
    expect([...state.envelopes.keys()]).deep.equals([2])
    f.engine.stop()
  })

  it('keeps failure and retry available for a DM cache read, and skips unchanged rooms on typing and expiry', async () => {
    const f = fixture(true)
    const [room] = await f.client.chatConversations()
    const first = { ...room, kind: 'dm' as const }
    const other = { ...first, id: 'cnv_other' }
    f.memory.setList([first, other])
    const reads: string[] = []
    const waiting = deferred<boolean>()
    let version = 0
    let failed = true
    Object.assign(f.client, {
      cachedChatPageRevision: (_user: string, id: string) =>
        id === first.id ? version : 0,
      cachedChatMessages: async (_user: string, id: string) => {
        reads.push(id)
        if (id === first.id && failed) {
          await waiting.promise
          throw new Error('Local store busy')
        }
        return []
      }
    })
    installContext(f)
    const inner = f.engine as unknown as {
      typed: (id: string, sender: string) => void
      options: { typingMs: number }
    }
    inner.options.typingMs = 1
    const expired = deferred<boolean>()
    f.engine.subscribe(event => {
      if (event.type !== 'conversation') return
      f.engine.prepareSearchMembers()
      if (
        event.conversationId === first.id &&
        (f.memory.state(first.id)?.typing.get(peer) ?? Infinity) <=
          Date.now() &&
        !failed
      )
        expired.resolve(true)
    })
    try {
      f.engine.prepareSearchMembers()
      expect(f.engine.chatSearchSource()).includes({
        loading: true,
        failed: false
      })
      waiting.resolve(true)
      await f.engine.idle()
      expect(f.engine.chatSearchSource()).includes({
        loading: false,
        failed: true
      })
      expect(reads).deep.equals([first.id, other.id])
      failed = false
      inner.typed(first.id, peer)
      await expired.promise
      await f.engine.idle()
      expect(reads).deep.equals([first.id, other.id])
      f.engine.prepareSearchMembers(true)
      await f.engine.idle()
      expect(f.engine.chatSearchSource()).includes({
        loading: false,
        failed: false
      })
      expect(reads).deep.equals([first.id, other.id, first.id])
      version++
      f.engine.prepareSearchMembers()
      await f.engine.idle()
      expect(reads).deep.equals([first.id, other.id, first.id, first.id])
    } finally {
      f.engine.stop()
    }
  })

  it('reconciles a newer sparse room before an unrelated roster finishes, without fetching an uncached gap on either relist', async () => {
    const f = fixture(true)
    const [room] = await f.client.chatConversations()
    const group = { ...room, lastSeq: 50 }
    const dm = {
      ...group,
      id: 'cnv_other',
      kind: 'dm' as const,
      memberCount: 2
    }
    f.memory.setList([group, dm])
    const held = { ...envelope(2, peer), ciphertext: 'cached', epoch: 1 }
    const state = f.memory.state(room.id)!
    state.searchOnly = new Set([held.seq])
    state.envelopes.set(held.seq, held)
    state.opened.set(held.id, {
      status: 'ok',
      replacedIdentity: false,
      content: {
        type: 'text',
        body: 'Practice lineup',
        mentions: [],
        attachments: []
      }
    })
    state.searchCheckedThrough = 50
    installContext(f)
    const rank = (): number =>
      searchCachedChats(
        f.engine.chatSearchSource().conversations,
        'Practice lineup'
      ).length
    const reads: Array<{ after?: number; before?: number }> = []
    f.client.chatMessages = async (_id, page = {}, fresh) => {
      reads.push(page)
      expect(fresh).equals(true)
      return [envelope(51, peer, 'delete', [held.id])]
    }
    const roster = deferred<boolean>()
    const changed = deferred<boolean>()
    const entered = deferred<boolean>()
    let delay = false
    f.client.chatConversations = async () => [group, dm]
    f.client.chatMembers = async () => {
      if (delay) {
        entered.resolve(true)
        await roster.promise
      }
      return [member(peer, 'Peer')]
    }
    f.engine.subscribe(event => {
      if (
        event.type === 'conversation' &&
        event.conversationId === room.id &&
        state.searchMessagesPending === false
      )
        changed.resolve(true)
    })
    try {
      await f.engine.refresh()
      await f.engine.idle()
      expect(rank()).equals(1)
      expect(reads).deep.equals([])
      f.client.chatConversations = async () => [{ ...group, lastSeq: 51 }, dm]
      delay = true
      const refresh = f.engine.refresh()
      await entered.promise
      expect(rank()).equals(0)
      await changed.promise
      expect(rank()).equals(0)
      expect(reads).deep.equals([{ after: 50, before: 52, limit: 50 }])
      expect(state.newestSeq).equals(0)
      roster.resolve(true)
      await refresh
    } finally {
      roster.resolve(true)
      f.engine.stop()
    }
  })

  it('retires current conversations refused by background history or mention reads and preserves replacements', async () => {
    for (const mode of ['mentions', 'cached'] as const)
      for (const replacement of [false, true]) {
        const f = fixture(true)
        const [room] = await f.client.chatConversations()
        const summary = {
          ...room,
          kind: 'dm' as const,
          memberCount: 3,
          lastSeq: 4
        }
        f.memory.setList([summary])
        const state = f.memory.state(room.id)!
        const record = newRecord(me, 'cdv_fixture', newDeviceKeys())
        const ctx: EngineContext = {
          client: f.client,
          memory: f.memory,
          userId: me,
          pageSize: 2,
          keys: new KeyHolder(
            {
              load: async () => record,
              save: async () => {},
              wipe: async () => {},
              exists: async () => true
            },
            record
          ),
          identities: new IdentityCache(f.client),
          refreshKeys: async () => {}
        }
        Object.assign(f.engine, {
          context: ctx,
          status: 'ready',
          blockPolicyPending: false
        })
        const entered = deferred<boolean>()
        const gate = deferred<boolean>()
        f.client.chatMessages = async () => {
          entered.resolve(true)
          await gate.promise
          throw new HttpError('notFound', 'No longer a member')
        }
        let notified = false
        f.engine.subscribe(event => {
          if (event.type === 'conversations') notified = true
        })
        try {
          const work = f.engine as unknown as {
            catchUpMentions: (id: string) => void
            catchUpCachedHistory: (held: typeof state) => void
          }
          if (mode === 'mentions') work.catchUpMentions(room.id)
          else {
            state.searchMessagesPending = true
            work.catchUpCachedHistory(state)
          }
          await entered.promise
          if (replacement)
            f.memory.setList([{ ...summary, hiddenBefore: '2027-02-01' }])
          gate.resolve(true)
          await f.engine.idle()
          expect(f.engine.chatSearchSource().conversations.length).equals(
            replacement ? 1 : 0
          )
          expect(notified).equals(!replacement)
        } finally {
          f.engine.stop()
        }
      }
  })

  it('replaces a cached DM participant name in both chat and message results when its visibility narrows', async () => {
    const f = fixture(true)
    const [room] = await f.client.chatConversations()
    let label = 'Sandy Koufax'
    f.client.chatMembers = async () => [
      member(me, 'Viewer'),
      member(peer, label)
    ]
    f.client.chatConversations = async () => [
      {
        ...room,
        kind: 'dm',
        memberCount: 2,
        title: null,
        people: [
          { userId: peer, shortName: label, avatarUrl: null, left: false }
        ]
      }
    ]
    try {
      await f.engine.refresh()
      const state = f.memory.state(room.id)!
      state.members = [member(peer, label)]
      const original = envelope(1, peer)
      state.envelopes.set(1, original)
      state.opened.set(original.id, {
        status: 'ok',
        replacedIdentity: false,
        content: {
          type: 'text',
          body: 'Practice',
          mentions: [],
          attachments: []
        }
      })
      label = 'Sandy K.'
      await syncList({ client: f.client, memory: f.memory })
      const source = f.engine.chatSearchSource().conversations
      expect(searchCachedChats(source, 'Koufax')).deep.equals([])
      expect(searchCachedChats(source, 'Practice')[0]).includes({
        senderName: label
      })
      expect(source[0].memberNames).deep.equals([label])
      expect(source[0].rosterKnown).equals(true)
      // The mounted pane replaces its snapshot only when it receives an event.
      label = 'Fixture'
      const rosterRead = deferred<boolean>()
      const finishRoster = deferred<boolean>()
      let mounted = source
      f.engine.subscribe(event => {
        if (event.type === 'conversations')
          mounted = f.engine.chatSearchSource().conversations
      })
      f.client.chatMembers = async () => {
        rosterRead.resolve(true)
        await finishRoster.promise
        throw new Error('Roster unavailable')
      }
      const refreshing = f.engine.refresh().catch((error: unknown) => error)
      await rosterRead.promise
      expect(searchCachedChats(mounted, 'Sandy')).deep.equals([])
      expect(searchCachedChats(mounted, 'Practice')[0]).includes({
        senderName: label
      })
      finishRoster.resolve(true)
      expect(String(await refreshing)).contains('Roster unavailable')
      expect(searchCachedChats(mounted, 'Sandy')).deep.equals([])
      label = 'Pitcher'
      f.client.chatMembers = async () => {
        throw new HttpError('notFound', 'Not in this chat')
      }
      await f.engine.refresh()
      expect(f.engine.chatSearchSource().conversations).deep.equals([])
    } finally {
      f.engine.stop()
    }
  })

  it('publishes a confirmed DM removal while a different roster is still loading', async () => {
    const f = fixture(true)
    const [room] = await f.client.chatConversations()
    const first = { ...room, kind: 'dm' as const, memberCount: 2 }
    const other = { ...first, id: 'cnv_other' }
    f.client.chatConversations = async () => [first, other]
    f.client.chatMembers = async () => []
    const began = deferred<boolean>()
    const gate = deferred<boolean>()
    try {
      await f.engine.refresh()
      const visible = (): string[] =>
        f.engine.chatSearchSource().conversations.map(entry => entry.chat.id)
      let shown = visible()
      f.engine.subscribe(event => {
        if (event.type === 'conversations') shown = visible()
      })
      f.client.chatMembers = async id => {
        if (id === first.id) throw new HttpError('notFound', 'Not in this chat')
        began.resolve(true)
        await gate.promise
        return []
      }
      const refresh = f.engine.refresh()
      await began.promise
      expect(shown).deep.equals([other.id])
      gate.resolve(true)
      await refresh
    } finally {
      gate.resolve(true)
      f.engine.stop()
    }
  })

  it('drops cached messages on a current roster membership refusal and ignores obsolete refusals', async () => {
    const f = fixture(true)
    const [room] = await f.client.chatConversations()
    const gate = deferred<boolean>()
    f.client.chatMembers = async () => {
      await gate.promise
      throw new HttpError('notFound', 'Not in this chat')
    }
    try {
      await f.engine.refresh()
      f.engine.prepareSearchMembers()
      const state = f.memory.state(room.id)!
      const original = envelope(1, peer)
      state.envelopes.set(1, original)
      state.opened.set(original.id, {
        status: 'ok',
        replacedIdentity: false,
        content: {
          type: 'text',
          body: 'Practice',
          mentions: [],
          attachments: []
        }
      })
      const hits = (): number =>
        searchCachedChats(f.engine.chatSearchSource().conversations, 'practice')
          .length
      expect(hits()).equals(1)
      // The earlier lookup no longer owns this state's membership.
      await f.engine.refresh()
      gate.resolve(true)
      await new Promise<void>(resolve => setImmediate(resolve))
      expect(hits()).equals(1)
      f.engine.prepareSearchMembers()
      await new Promise<void>(resolve => setImmediate(resolve))
      expect(hits()).equals(0)
      expect(f.memory.state(room.id)).equals(undefined)
      expect(f.engine.chatSearchSource().failed).equals(false)
    } finally {
      f.engine.stop()
    }
  })

  it('retries an invalidated roster read before returning recipients and refuses a retired chat', async () => {
    const f = fixture(true)
    const [room] = await f.client.chatConversations()
    const record = newRecord(me, 'cdv_test', newDeviceKeys())
    const ctx: EngineContext = {
      client: f.client,
      memory: f.memory,
      userId: me,
      pageSize: 20,
      keys: new KeyHolder(
        {
          load: async () => record,
          save: async () => {},
          wipe: async () => {},
          exists: async () => true
        },
        record
      ),
      identities: new IdentityCache(f.client),
      refreshKeys: async () => {}
    }
    try {
      for (const keep of [true, false]) {
        await f.engine.refresh()
        const started = deferred<boolean>()
        const gate = deferred<boolean>()
        let first = true
        f.client.chatMembers = async () => {
          if (first) {
            first = false
            started.resolve(true)
            await gate.promise
            return [member(peer, 'Fixture Pitcher')]
          }
          return [member(me, 'Fixture Catcher')]
        }
        const pending = syncMembers(ctx, room.id)
        await started.promise
        if (keep) await f.engine.refresh()
        else f.memory.setList([])
        gate.resolve(true)
        if (keep)
          expect(
            (await pending).members?.map(person => person.userId)
          ).deep.equals([me])
        else {
          const error = await pending.catch((error: unknown) => error)
          expect(String(error)).includes('Not in chat')
        }
      }
    } finally {
      f.engine.stop()
    }
  })

  it('matches visible participants in a named direct chat before it opens', async () => {
    const f = fixture()
    await f.engine.refresh()
    const [room] = await f.client.chatConversations()
    f.client.chatConversations = async () => [
      {
        ...room,
        kind: 'dm',
        title: 'Golden gloves',
        people: [
          {
            userId: peer,
            shortName: 'Fixture Pitcher',
            avatarUrl: null,
            left: false
          }
        ]
      }
    ]
    try {
      await syncList({ client: f.client, memory: f.memory })
      f.client.chatMembers = async () => [member(peer, 'Fixture Pitcher')]
      f.engine.prepareSearchMembers()
      const entry = f.engine.chatSearchSource().conversations[0]
      expect(entry.memberNames).includes('Fixture Pitcher')
      expect(searchCachedChats([entry], 'pitcher')).to.have.length(1)
      f.client.chatBlocks = async () => [block]
      await f.engine.refresh()
      expect(
        f.engine.chatSearchSource().conversations[0].memberNames
      ).not.includes('Fixture Pitcher')
    } finally {
      f.engine.stop()
    }
  })

  it('discards an outstanding name lookup and queued work after losing a membership', async () => {
    const f = fixture()
    const [room] = await f.client.chatConversations()
    const rooms = Array.from({ length: 5 }, (_, i) => ({
      ...room,
      id: 'cnv_scope_' + i
    }))
    f.client.chatConversations = async () => rooms
    const gate = deferred<boolean>()
    const calls: string[] = []
    f.client.chatMembers = async id => {
      calls.push(id)
      await gate.promise
      return [member(peer, 'Retired Name')]
    }
    try {
      await f.engine.refresh()
      f.engine.prepareSearchMembers()
      expect(calls).deep.equals(rooms.slice(0, 3).map(room => room.id))
      f.client.chatConversations = async () => []
      await f.engine.refresh()
      gate.resolve(true)
      await new Promise<void>(resolve => setImmediate(resolve))
      expect(f.engine.chatSearchSource().conversations).deep.equals([])
      expect(calls).to.have.length(3)
      f.client.chatConversations = async () => rooms.slice(0, 1)
      f.client.chatMembers = async () => [member(peer, 'Current Name')]
      await f.engine.refresh()
      f.engine.prepareSearchMembers()
      await new Promise<void>(resolve => setImmediate(resolve))
      const current = f.engine.chatSearchSource().conversations
      expect(searchCachedChats(current, 'Retired Name')).deep.equals([])
      expect(searchCachedChats(current, 'Current Name')).to.have.length(1)
    } finally {
      f.engine.stop()
    }
  })
})
