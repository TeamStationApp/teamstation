import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'

import {
  type ChatBlock,
  type ChatConversation,
  type ChatMember,
  type ChatMessage,
  TeamStationClient
} from '../../../common/api'
import { newDeviceKeys } from '../../../common/chatCrypto/keys'
import { sealAttachment } from '../../../common/chatCrypto/stream'
import { userIdOfGumbo } from '../../../common/userId'
import { BACKOFF_MS, JITTER } from '../../sync/outbox'
import { chat } from '../chatViews.test.helpers'
import { b64, newRecord } from '../keyRecord'
import { foldMessages } from './apply'
import { type EngineContext, KeyHolder } from './context'
import { IdentityCache } from './decrypt'
import { ChatEngine, type ConversationView, type MemberView } from './engine'
import {
  type Asked,
  BLAIR,
  CASEY,
  DREW,
  flush,
  type HeldChat,
  heldChat,
  ME
} from './heldChat.test.helpers'
import type { ChatMemory } from './store'
import { syncList, syncMessages } from './sync'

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
function fixture(): {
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
  return {
    engine,
    client,
    memory: (engine as unknown as { memory: ChatMemory }).memory
  }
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
  it('gives the same member list from view to view until a member changes', async () => {
    const f = fixture()
    await f.engine.refresh()
    const state = f.memory.state('cnv_1')!
    state.members = ['usr_1', 'usr_2'].map(
      userId => ({ userId, shortName: userId }) as unknown as ChatMember
    )
    const members = (): MemberView[] => f.engine.view('cnv_1')!.members
    const first = members()
    expect(first).has.length(2)
    state.typing.set(peer, Date.now() + 10000)
    // Read again, they come as new objects that say the same.
    state.members = state.members.map(one => ({ ...one }))
    expect(members()).equals(first)
    state.members = state.members.map((one, i) =>
      i === 0 ? { ...one, shortName: 'Blair B' } : one
    )
    const next = members()
    expect(next).not.equals(first)
    expect(next[0].shortName).equals('Blair B')
    expect(next[1]).equals(first[1])
    state.members = state.members.slice(1)
    expect(members()).deep.equals([first[1]])
    f.engine.stop()
  })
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

/** The client's own waits, taken over so that a test runs them by hand. */
interface Clock {
  /** What waits now: how long each asked for. */
  waits: () => number[]
  /** Ends the wait of that length. */
  end: (ms: number) => void
  restore: () => void
}
function takeClock(least = 900): Clock {
  const { setTimeout: real, clearTimeout: realClear } = globalThis
  const held = new Map<object, { ms: number; run: () => void }>()
  globalThis.setTimeout = ((run: () => void, ms = 0, ...rest: unknown[]) => {
    if (ms < least) return real(run, ms, ...rest)
    const key = { unref: () => key, ref: () => key }
    held.set(key, { ms, run })
    return key
  }) as typeof setTimeout
  globalThis.clearTimeout = ((key: object) => {
    if (!held.delete(key)) realClear(key as never)
  }) as typeof clearTimeout
  return {
    waits: () => [...held.values()].map(wait => wait.ms),
    end: ms => {
      const found = [...held].find(([, wait]) => wait.ms === ms)
      if (found == null) throw new Error(`Nothing waits ${ms}`)
      held.delete(found[0])
      found[1].run()
    },
    restore: () => {
      globalThis.setTimeout = real
      globalThis.clearTimeout = realClear
    }
  }
}

const bodies = (view: ConversationView | undefined): string[] =>
  (view?.messages ?? []).map(message => message.body)

async function rejects(work: Promise<unknown>): Promise<Error> {
  try {
    await work
  } catch (error) {
    return error as Error
  }
  throw new Error('It must reject')
}

describe('a conversation held back while the engine reads it again', () => {
  let made: HeldChat[] = []
  let clock: Clock | undefined
  const chat = (options: Parameters<typeof heldChat>[0] = {}): HeldChat => {
    const next = heldChat(options)
    made.push(next)
    return next
  }
  afterEach(() => {
    for (const each of made) each.engine.stop()
    made = []
    clock?.restore()
    clock = undefined
  })

  /** An open chat of Blair's, Casey's and the person's, with two pins. */
  async function opened(
    options: Parameters<typeof heldChat>[0] = {}
  ): Promise<HeldChat> {
    const f = chat(options)
    const mine = f.say('cnv_1', ME, 'Mine')
    const casey = f.say('cnv_1', CASEY, 'From Casey')
    f.say('cnv_1', BLAIR, 'From Blair')
    f.pin('cnv_1', casey.id, mine.id)
    await f.engine.refresh()
    await f.engine.open('cnv_1')
    await f.engine.idle()
    f.events.length = 0
    f.log.length = 0
    return f
  }
  const shown = (f: HeldChat, id = 'cnv_1'): string[] =>
    bodies(f.engine.view(id))

  /** No view without `rereading` may lack what the chat has, or hold Casey. */
  function neverHalf(
    views: ConversationView[],
    pins: number,
    casey: boolean
  ): void {
    const drawn = views.filter(view => view.rereading !== true)
    for (const view of drawn) {
      expect(view.pins).has.length(pins)
      expect(view.hasEarlier).equals(false)
      expect(bodies(view).includes('From Casey')).equals(casey)
      expect(view.messages.length).greaterThan(0)
    }
  }

  it('holds a chat through an unchanged list, and one view ends it', async () => {
    const f = await opened()
    f.typing('cnv_1', BLAIR)
    const before = f.engine.view('cnv_1')!
    expect(before.typing).has.length(1)
    expect(f.engine.conversations()[0].preview).equals('From Blair')
    expect(before).not.has.property('rereading')
    expect(f.engine.doubtOf('cnv_1')).equals(before.doubt)
    const views = f.views('cnv_1')
    const list = f.hold('blocks')
    f.resync()
    // At once, before the list has been asked for.
    expect(f.engine.doubtOf('cnv_1')).equals(undefined)
    expect(f.engine.view('cnv_1')).includes({ rereading: true })
    await list.asked
    await flush()
    expect(f.engine.view('cnv_1')).deep.include({
      messages: [],
      pins: [],
      typing: []
    })
    expect(f.engine.conversations()[0].preview).equals(undefined)
    list.release()
    await f.engine.idle()
    expect(f.engine.view('cnv_1')!.typing).has.length(1)
    expect(f.engine.conversations()[0].preview).equals('From Blair')
    neverHalf(views, 2, true)
    const ended = views.findIndex(view => view.rereading !== true)
    expect(ended).greaterThan(0)
    expect(views[ended].doubt).equals(f.engine.doubtOf('cnv_1'))
    expect(views[ended].doubt).greaterThan(before.doubt!)
  })

  it('reads the messages and the pins before a changed list’s hold ends', async () => {
    const f = await opened()
    const views = f.views('cnv_1')
    f.blockElsewhere(CASEY)
    f.blocksHint()
    await f.engine.idle()
    neverHalf(views, 1, false)
    expect(shown(f)).deep.equals(['Mine', 'From Blair'])
    // The event that ended it was one, and nothing after it was held.
    const ends = views.filter(
      (view, i) => view.rereading !== true && views[i - 1]?.rereading === true
    )
    expect(ends).has.length(1)
  })

  it('holds a chat for a block made here, and for the unblock', async () => {
    const f = await opened()
    const views = f.views('cnv_1')
    await f.engine.setBlocked(CASEY, true)
    neverHalf(views, 1, false)
    expect(views.some(view => view.rereading === true)).equals(true)
    const last = f.engine.view('cnv_1')!
    expect(last.doubt).equals(f.engine.doubtOf('cnv_1'))
    views.length = 0
    await f.engine.setBlocked(CASEY, false)
    neverHalf(views, 2, true)
    expect(shown(f)).deep.equals(['Mine', 'From Casey', 'From Blair'])
  })

  it('moves the count and every mark before it tells anyone', async () => {
    const f = await opened({ chats: ['cnv_1', 'cnv_2'] })
    const ids = ['cnv_1', 'cnv_2']
    const before = f.engine.view('cnv_1')!.doubt!
    const seen: Array<{ doubts: unknown[]; marks: number[] }> = []
    f.engine.subscribe(() => {
      seen.push({
        doubts: ids.map(id => f.engine.doubtOf(id)),
        // The doubt itself hides a mark that comes late.
        marks: ids.map(id => f.memory.state(id)!.mark)
      })
    })
    const told = (least: number): void => {
      expect(seen.length).greaterThan(0)
      for (const { doubts, marks } of seen) {
        expect(doubts).deep.equals([undefined, undefined])
        for (const mark of marks) expect(mark).greaterThan(least)
      }
    }
    const list = f.hold('list')
    f.blocksHint()
    told(before)
    const hinted = f.memory.state('cnv_1')!.mark
    seen.length = 0
    f.blockElsewhere(CASEY)
    await list.asked
    told(hinted)
    list.release()
    await f.engine.idle()
  })

  it('gives no two views one number when they are of different lists', async () => {
    const f = await opened()
    const views: Array<{ doubt?: number; list: string }> = []
    f.engine.subscribe(() => {
      const view = f.engine.view('cnv_1')
      if (view == null || view.rereading === true) return
      const list = [...f.memory.blockedUserIds].sort().join()
      views.push({ doubt: view.doubt, list })
    })
    for (const [who, value] of [
      [CASEY, true],
      [DREW, true],
      [CASEY, false],
      [DREW, false]
    ] as const)
      await f.engine.setBlocked(who, value)
    f.resync()
    await f.engine.idle()
    const lists = new Map<number | undefined, string>()
    for (const { doubt, list } of views) {
      expect(lists.get(doubt) ?? list).equals(list)
      lists.set(doubt, list)
    }
    expect(lists.size).equals(5)
  })

  it('counts on across engines, so an earlier sign-in’s view never matches', async () => {
    const first = await opened()
    const old = first.engine.view('cnv_1')!.doubt!
    const second = await opened()
    expect(second.engine.doubtOf('cnv_1')).greaterThan(old)
  })

  it('answers for a chat that is gone, unless the list is in doubt', async () => {
    const f = await opened()
    expect(f.engine.doubtOf('cnv_none')).equals(f.engine.doubtOf('cnv_1'))
    const list = f.hold('blocks')
    f.resync()
    expect(f.engine.doubtOf('cnv_none')).equals(undefined)
    list.release()
    await f.engine.idle()
    expect(f.engine.doubtOf('cnv_none')).not.equals(undefined)
  })

  for (const stage of ['list', 'messages', 'pins'] as const)
    it(`ends the hold when reading the ${stage} fails, with the view as it stands`, async () => {
      clock = takeClock()
      const f = await opened()
      f.blockElsewhere(CASEY)
      f.failNext(stage)
      f.blocksHint()
      await f.engine.idle()
      expect(f.engine.doubtOf('cnv_1')).equals(f.engine.view('cnv_1')!.doubt)
      expect(shown(f)).not.includes('From Casey')
      expect(f.events.filter(event => event.type === 'error')).has.length(1)
      // Half read, it is read again without a hint, and the pins come back.
      expect(clock.waits()).deep.equals([BACKOFF_MS[0]])
      clock.end(BACKOFF_MS[0])
      await f.engine.idle()
      expect(f.engine.view('cnv_1')!.pins).has.length(1)
      expect(f.engine.view('cnv_1')!.hasEarlier).equals(false)
      expect(shown(f)).deep.equals(['Mine', 'From Blair'])
      expect(clock.waits()).deep.equals([])
    })

  it('keeps holding while the block list cannot be read, on growing waits', async () => {
    clock = takeClock()
    const f = await opened()
    f.failNext('blocks', 6)
    f.resync()
    await f.engine.idle()
    for (const wait of [...BACKOFF_MS, BACKOFF_MS.at(-1)!]) {
      expect(f.engine.doubtOf('cnv_1')).equals(undefined)
      expect(shown(f)).deep.equals([])
      expect(clock.waits()).deep.equals([wait])
      clock.end(wait)
      await f.engine.idle()
    }
    expect(shown(f)).has.length(3)
    expect(clock.waits()).deep.equals([])
    // A success starts the waits again from the first.
    f.failNext('blocks')
    f.resync()
    await f.engine.idle()
    expect(clock.waits()).deep.equals([BACKOFF_MS[0]])
  })

  it('spreads its waits as the outbox does', async () => {
    clock = takeClock()
    const f = await opened({ random: () => 0.5 })
    f.failNext('blocks')
    f.resync()
    await f.engine.idle()
    expect(clock.waits()).deep.equals([BACKOFF_MS[0] * (1 + JITTER / 2)])
  })

  it('reads at once on a hint, leaves one wait, and stop() drops it', async () => {
    clock = takeClock()
    const f = await opened()
    f.failNext('blocks', 2)
    f.resync()
    await f.engine.idle()
    f.blocksHint()
    await f.engine.idle()
    expect(clock.waits()).deep.equals([BACKOFF_MS[1]])
    f.engine.stop()
    expect(clock.waits()).deep.equals([])
  })

  it('begins the wait for a chat whose own opening could not read the list', async () => {
    clock = takeClock()
    const f = await opened()
    f.engine.close('cnv_1')
    f.failNext('blocks', 2)
    f.resync()
    await f.engine.idle()
    await rejects(f.engine.open('cnv_1'))
    expect(clock.waits()).deep.equals([BACKOFF_MS[1]])
    clock.end(BACKOFF_MS[1])
    await f.engine.idle()
    expect(f.engine.doubtOf('cnv_1')).equals(f.engine.view('cnv_1')!.doubt)
    expect(shown(f)).has.length(3)
  })

  it('waits the same again without a connection, three times, and then asks', async () => {
    clock = takeClock()
    const f = await opened()
    f.failNext('blocks')
    f.resync()
    await f.engine.idle()
    f.connect(false)
    f.log.length = 0
    for (let i = 0; i < 3; i += 1) {
      clock.end(BACKOFF_MS[0])
      await f.engine.idle()
      expect(clock.waits()).deep.equals([BACKOFF_MS[0]])
    }
    expect(f.log).deep.equals([])
    // The socket is still down, and the server may answer all the same.
    f.failNext('blocks')
    clock.end(BACKOFF_MS[0])
    await f.engine.idle()
    expect(f.log).deep.equals(['blocks'])
    expect(clock.waits()).deep.equals([BACKOFF_MS[1]])
    // Connected for the first time: no `resync` is sent.
    f.connect(true)
    clock.end(BACKOFF_MS[1])
    await f.engine.idle()
    expect(shown(f)).has.length(3)
  })

  it('takes a socket that says nothing of its connection for connected', async () => {
    clock = takeClock()
    const f = await opened()
    f.connect(undefined)
    f.failNext('blocks')
    f.resync()
    await f.engine.idle()
    clock.end(BACKOFF_MS[0])
    await f.engine.idle()
    expect(shown(f)).has.length(3)
  })

  it('stops waiting for a chat half read once it is not open', async () => {
    clock = takeClock()
    const f = await opened()
    f.blockElsewhere(CASEY)
    f.failNext('pins')
    f.blocksHint()
    await f.engine.idle()
    f.engine.close('cnv_1')
    f.log.length = 0
    clock.end(BACKOFF_MS[0])
    await f.engine.idle()
    expect(f.log).deep.equals([])
    expect(clock.waits()).deep.equals([])
  })

  it('keeps the mark while the list cannot be read, for the chat’s own turn', async () => {
    clock = takeClock()
    const f = await opened()
    f.failNext('blocks')
    f.blocksHint()
    await f.engine.idle()
    const pins = f.hold('pins', 'cnv_1')
    clock.end(BACKOFF_MS[0])
    await pins.asked
    // The list is known, and is as it was. The chat has not been read again.
    expect(f.engine.doubtOf('cnv_1')).equals(undefined)
    pins.release()
    await f.engine.idle()
    expect(f.engine.doubtOf('cnv_1')).equals(f.engine.view('cnv_1')!.doubt)
  })

  it('ends an open chat’s hold before it reads what hints named elsewhere', async () => {
    const f = await opened({ chats: ['cnv_1', 'cnv_2', 'cnv_3', 'cnv_4'] })
    const elsewhere = ['cnv_2', 'cnv_3', 'cnv_4']
    const hinted = (): void => {
      f.resync()
      for (const id of elsewhere) {
        const { seq } = f.say(id, BLAIR, 'Elsewhere')
        f.hint({
          type: 'chat',
          conversationId: id,
          kind: 'message',
          seq,
          at: ''
        })
      }
    }
    const held = f.hold('messages', 'cnv_2')
    hinted()
    await held.asked
    expect(f.engine.doubtOf('cnv_1')).equals(f.engine.view('cnv_1')!.doubt)
    held.release()
    await f.engine.idle()
    // They are still read when the open chat's own read fails.
    f.log.length = 0
    f.failNext('pins')
    hinted()
    await f.engine.idle()
    for (const id of elsewhere) expect(f.log).includes(`messages ${id}`)
  })

  for (const older of ['read', 'write'] as const)
    for (const changed of [false, true])
      it(`does not settle a newer doubt with an older ${older}, ${changed ? 'changed' : 'unchanged'}`, async () => {
        const f = await opened()
        const views = f.views('cnv_1')
        const first = f.hold(older === 'read' ? 'blocks' : 'setBlock')
        if (changed) f.blockElsewhere(DREW)
        let write: Promise<void> | undefined
        if (older === 'read') f.blocksHint()
        else write = f.engine.setBlocked(DREW, changed)
        await first.asked
        // Casey is blocked after that answer was made, and the hint says so.
        f.blockElsewhere(CASEY)
        const second = f.hold('blocks')
        f.blocksHint()
        first.release()
        await second.asked
        await flush()
        expect(f.engine.isBlocked(DREW)).equals(changed)
        expect(f.engine.doubtOf('cnv_1')).equals(undefined)
        expect(shown(f)).deep.equals([])
        expect(views.every(view => view.rereading === true)).equals(true)
        second.release()
        await write
        await f.engine.idle()
        neverHalf(views, 1, false)
        expect(shown(f)).deep.equals(['Mine', 'From Blair'])
      })

  it('goes on waiting when the newer list fails, and ends without Casey', async () => {
    clock = takeClock()
    const f = await opened()
    const views = f.views('cnv_1')
    const first = f.hold('blocks')
    f.blocksHint()
    await first.asked
    f.blockElsewhere(CASEY)
    f.blocksHint()
    // The hold has its request already: the next one is the hint's own.
    f.failNext('blocks')
    first.release()
    await f.engine.idle()
    expect(f.engine.doubtOf('cnv_1')).equals(undefined)
    expect(shown(f)).deep.equals([])
    clock.end(clock.waits()[0])
    await f.engine.idle()
    neverHalf(views, 1, false)
    expect(shown(f)).deep.equals(['Mine', 'From Blair'])
  })

  it('reads the list again itself for a chat opened between the two answers', async () => {
    const f = await opened({ chats: ['cnv_1', 'cnv_2'] })
    f.say('cnv_2', CASEY, 'From Casey')
    f.say('cnv_2', BLAIR, 'From Blair')
    const first = f.hold('blocks')
    f.blocksHint()
    await first.asked
    f.blockElsewhere(CASEY)
    f.blocksHint()
    first.release()
    const answer = await f.engine.open('cnv_2')
    expect(bodies(answer)).deep.equals(['From Blair'])
    expect(answer).not.has.property('rereading')
    await f.engine.idle()
  })

  it('goes on past a hint that lands between the list and the chat’s own turn', async () => {
    const f = await opened()
    const views = f.views('cnv_1')
    const list = f.hold('list')
    f.resync()
    await list.asked
    f.blockElsewhere(CASEY)
    const next = f.hold('blocks')
    f.blocksHint()
    list.release()
    await next.asked
    expect(f.engine.doubtOf('cnv_1')).equals(undefined)
    expect(views.every(view => view.rereading === true)).equals(true)
    next.release()
    await f.engine.idle()
    neverHalf(views, 1, false)
  })

  it('goes on past a hint that lands during an opening’s reads', async () => {
    const f = await opened()
    f.engine.close('cnv_1')
    const pins = f.hold('pins', 'cnv_1')
    const opening = f.engine.open('cnv_1')
    await pins.asked
    f.blockElsewhere(CASEY)
    const list = f.hold('blocks')
    f.blocksHint()
    await list.asked
    pins.release()
    const answer = await opening
    expect(answer.rereading).equals(true)
    expect(answer.messages).deep.equals([])
    expect(f.engine.doubtOf('cnv_1')).equals(undefined)
    list.release()
    await f.engine.idle()
    expect(f.engine.doubtOf('cnv_1')).equals(f.engine.view('cnv_1')!.doubt)
    expect(shown(f)).deep.equals(['Mine', 'From Blair'])
  })

  for (const own of ['a reread', 'an opening'] as const)
    it(`reads again what a list changed during ${own}’s reads`, async () => {
      clock = takeClock()
      const f = await opened()
      const views = f.views('cnv_1')
      const pins = f.hold('pins', 'cnv_1')
      let opening: Promise<unknown> | undefined
      if (own === 'a reread') {
        f.blockElsewhere(DREW)
        f.blocksHint()
      } else {
        f.engine.close('cnv_1')
        opening = f.engine.open('cnv_1')
      }
      await pins.asked
      // Its messages have been read. The list changes before its pins answer.
      const list = f.hold('list')
      const write = f.engine.setBlocked(CASEY, true)
      await list.asked
      pins.release()
      await opening
      await flush(20)
      // Those reads were of the older list: they end nothing.
      expect(f.engine.doubtOf('cnv_1')).equals(undefined)
      // Half read still, the chat is read once more after a failure.
      f.failNext('pins')
      list.release()
      await write
      await f.engine.idle()
      expect(clock.waits()).has.length(1)
      const failed = views.length
      clock.end(clock.waits()[0])
      await f.engine.idle()
      expect(shown(f)).deep.equals(['Mine', 'From Blair'])
      expect(f.engine.view('cnv_1')!.pins).has.length(1)
      neverHalf(views.slice(failed), 1, false)
      for (const view of views.filter(view => view.rereading !== true))
        expect(view.hasEarlier || bodies(view).includes('From Casey')).equals(
          false
        )
    })

  it('shows nothing between two hints in a row', async () => {
    const f = await opened()
    const views = f.views('cnv_1')
    f.blocksHint()
    f.blocksHint()
    await f.engine.idle()
    const ends = views.filter(
      (view, i) => view.rereading !== true && views[i - 1]?.rereading === true
    )
    expect(ends).has.length(1)
  })

  it('settles nothing by a report that blocks, while the list is in doubt', async () => {
    const f = await opened()
    const casey = f.engine
      .view('cnv_1')!
      .messages.find(message => message.body === 'From Casey')!
    // The report's own answer is on its way as the doubt begins.
    const answered = f.client.reportChatMessage.bind(f.client)
    let release!: () => void
    const until = new Promise<void>(resolve => {
      release = resolve
    })
    f.client.reportChatMessage = async report => {
      const answer = await answered(report)
      await until
      return answer
    }
    const report = f.engine.report('cnv_1', casey.id, true)
    await flush()
    const list = f.hold('blocks')
    f.blocksHint()
    release()
    await report
    await list.asked
    expect(f.engine.isBlocked(CASEY)).equals(true)
    expect(f.engine.doubtOf('cnv_1')).equals(undefined)
    expect(shown(f)).deep.equals([])
    list.release()
    await f.engine.idle()
    expect(shown(f)).deep.equals(['Mine', 'From Blair'])
  })

  it('ends a block’s own hold though the list cannot be read after it', async () => {
    const f = await opened()
    f.failNext('blocks')
    // It was saved: only what could not be read is told.
    await f.engine.setBlocked(CASEY, true)
    expect(f.engine.isBlocked(CASEY)).equals(true)
    expect(f.events.some(event => event.type === 'error')).equals(true)
    expect(f.engine.doubtOf('cnv_1')).equals(f.engine.view('cnv_1')!.doubt)
    expect(shown(f)).deep.equals(['Mine', 'From Blair'])
  })

  it('has blocked someone though the messages cannot be read after it', async () => {
    const f = await opened()
    f.failNext('messages')
    await f.engine.setBlocked(CASEY, true)
    expect(f.engine.isBlocked(CASEY)).equals(true)
    expect(f.events.some(event => event.type === 'error')).equals(true)
  })

  describe('a chat that is not open', () => {
    /** A second chat, opened once and left. */
    async function left(): Promise<HeldChat> {
      const f = await opened({ chats: ['cnv_1', 'cnv_2'] })
      const mine = f.say('cnv_2', ME, 'Mine')
      const casey = f.say('cnv_2', CASEY, 'From Casey')
      f.pin('cnv_2', casey.id, mine.id)
      await f.engine.open('cnv_2')
      f.engine.close('cnv_2')
      return f
    }

    it('ends its hold with a list that is unchanged', async () => {
      const f = await left()
      const pins = f.hold('pins', 'cnv_1')
      f.resync()
      await pins.asked
      expect(f.engine.doubtOf('cnv_2')).equals(f.engine.view('cnv_2')!.doubt)
      expect(shown(f, 'cnv_2')).has.length(2)
      expect(f.engine.doubtOf('cnv_1')).equals(undefined)
      pins.release()
      await f.engine.idle()
    })

    for (const failing of [undefined, 'reads'] as Array<Asked | undefined>)
      it(`keeps it after a changed one until it has been opened${failing == null ? '' : ', or failed to'}`, async () => {
        clock = takeClock()
        const f = await left()
        f.blockElsewhere(CASEY)
        f.blocksHint()
        await f.engine.idle()
        expect(f.engine.doubtOf('cnv_2')).equals(undefined)
        if (failing != null) {
          f.failNext(failing)
          await rejects(f.engine.open('cnv_2'))
        } else await f.engine.open('cnv_2')
        expect(f.engine.doubtOf('cnv_2')).equals(f.engine.view('cnv_2')!.doubt)
        expect(shown(f, 'cnv_2')).deep.equals(['Mine'])
        // What is still half read is read again by itself.
        expect(clock.waits()).has.length(failing == null ? 0 : 1)
      })

    it('answers its opening with a view that is not held, after the end was told', async () => {
      const f = await left()
      f.blockElsewhere(CASEY)
      f.blocksHint()
      await f.engine.idle()
      const views = f.views('cnv_2')
      let answered = false
      const told: boolean[] = []
      f.engine.subscribe(event => {
        if (
          event.type === 'conversation' &&
          event.conversationId === 'cnv_2' &&
          f.engine.doubtOf('cnv_2') != null
        )
          told.push(answered)
      })
      const answer = await f.engine.open('cnv_2')
      answered = true
      expect(answer).not.has.property('rereading')
      expect(answer.doubt).equals(f.engine.doubtOf('cnv_2'))
      expect(told[0]).equals(false)
      const drawn = views.filter(view => view.rereading !== true)
      for (const view of drawn) expect(view.pins).has.length(1)
    })

    it('stays half read through an unchanged list and a preview, until opened', async () => {
      const f = await left()
      f.blockElsewhere(CASEY)
      f.blocksHint()
      await f.engine.idle()
      f.resync()
      await f.engine.idle()
      expect(f.engine.doubtOf('cnv_2')).equals(undefined)
      await f.engine.loadPreview('cnv_2')
      expect(f.engine.doubtOf('cnv_2')).equals(undefined)
      const answer = await f.engine.open('cnv_2')
      expect(answer.pins).has.length(1)
      expect(answer.hasEarlier).equals(false)
      expect(answer).not.has.property('rereading')
    })
  })

  describe('a write that names a message', () => {
    it('waits for the end of the hold, and then finds it', async () => {
      const f = await opened()
      const blair = f.engine
        .view('cnv_1')!
        .messages.find(message => message.body === 'From Blair')!
      const mine = f.engine.view('cnv_1')!.messages[0]
      const list = f.hold('blocks')
      f.resync()
      await list.asked
      const writes = Promise.all([
        f.engine.sendText('cnv_1', 'A reply', { quoteId: blair.id }),
        f.engine.react('cnv_1', blair.id, '👍'),
        f.engine.edit('cnv_1', mine.id, 'Edited'),
        f.engine.pinMessage('cnv_1', blair.id, true),
        f.engine.report('cnv_1', blair.id)
      ])
      // One that names no message goes at once.
      await f.engine.sendText('cnv_1', 'Plain')
      expect(f.log.filter(line => line === 'post cnv_1')).has.length(1)
      list.release()
      await writes
      await f.engine.idle()
      const view = f.engine.view('cnv_1')!
      expect(bodies(view)).deep.equals([
        'Edited',
        'From Casey',
        'From Blair',
        'Plain',
        'A reply'
      ])
      expect(view.messages[2].reactions).has.length(1)
      expect(view.pins).has.length(3)
    })

    it('refuses a deletion or a report of a message that is gone at the end', async () => {
      const f = await opened()
      const casey = f.engine
        .view('cnv_1')!
        .messages.find(message => message.body === 'From Casey')!
      const list = f.hold('blocks')
      f.blockElsewhere(CASEY)
      f.blocksHint()
      await list.asked
      const all = [
        f.engine.report('cnv_1', casey.id),
        f.engine.deleteMessage('cnv_1', casey.id),
        f.engine.moderatorDelete('cnv_1', casey.id)
      ].map(rejects)
      let refused = 0
      for (const each of all)
        each
          .then(() => {
            refused += 1
          })
          .catch(() => undefined)
      await flush(20)
      expect(refused, 'before the end').equals(0)
      list.release()
      for (const error of await Promise.all(all))
        expect(error).includes({ code: 'target' })
    })

    it('settles for a chat its screen has left', async () => {
      const f = await opened()
      const list = f.hold('blocks')
      f.blockElsewhere(CASEY)
      f.blocksHint()
      await list.asked
      f.engine.close('cnv_1')
      const settled = f.engine.settled('cnv_1')
      list.release()
      await settled
      expect(shown(f)).deep.equals(['Mine', 'From Blair'])
      await f.engine.idle()
      // Held open for the wait alone.
      f.log.length = 0
      f.resync()
      await f.engine.idle()
      expect(f.log).not.includes('pins cnv_1')
    })

    it('hears of a chat its screen has left for as long as it is kept', async () => {
      const f = await opened()
      const leave = f.engine.keep('cnv_1')
      f.engine.close('cnv_1')
      f.log.length = 0
      f.resync()
      await f.engine.idle()
      expect(f.log).includes('pins cnv_1')
      leave()
      f.log.length = 0
      f.resync()
      await f.engine.idle()
      expect(f.log).not.includes('pins cnv_1')
      expect(f.engine.live).equals(true)
      f.engine.stop()
      expect(f.engine.live).equals(false)
    })

    it('settles for a chat left before the list changed', async () => {
      const f = await opened()
      f.engine.close('cnv_1')
      f.blockElsewhere(CASEY)
      f.blocksHint()
      await f.engine.idle()
      expect(f.engine.doubtOf('cnv_1')).equals(undefined)
      await f.engine.settled('cnv_1')
      expect(f.engine.doubtOf('cnv_1')).not.equals(undefined)
    })

    it('gives up on stop(), on a chat that is gone, and after ten seconds', async () => {
      const f = await opened()
      expect(await rejects(f.engine.settled('cnv_none'))).includes({
        code: 'notMember'
      })
      await f.engine.settled('cnv_1')
      const list = f.hold('blocks')
      clock = takeClock()
      f.resync()
      await list.asked
      const late = rejects(f.engine.settled('cnv_1'))
      expect(clock.waits()).deep.equals([10_000])
      clock.end(10_000)
      expect(await late).includes({ code: 'offline' })
      const gone = rejects(f.engine.settled('cnv_1'))
      f.memory.conversations.delete('cnv_1')
      f.memory.emit({ type: 'conversations' })
      expect(await gone).includes({ code: 'notMember' })
      list.release()
      await f.engine.idle()
      const again = f.hold('blocks')
      f.resync()
      await again.asked
      // What the hint asked for has been read: nothing else is told of.
      await flush(20)
      const stopped = rejects(f.engine.settled('cnv_1'))
      let ended = false
      stopped
        .then(() => {
          ended = true
        })
        .catch(() => undefined)
      f.engine.stop()
      await flush()
      expect(ended, 'at once').equals(true)
      expect(await stopped).includes({ code: 'notReady' })
      again.release()
    })
  })

  describe('files', () => {
    const png = (): Uint8Array => {
      const bytes = new Uint8Array(33)
      bytes.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82])
      new DataView(bytes.buffer).setUint32(16, 2)
      new DataView(bytes.buffer).setUint32(20, 2)
      return bytes
    }

    for (const how of ['unchanged', 'changed', 'stopped'] as const)
      it(`hands a file over only once the list has settled: ${how}`, async () => {
        const f = await opened()
        const ref = f.file(new Uint8Array([1, 2, 3]), 'application/pdf')
        const bytes = f.hold('bytes')
        let answered = false
        const opening = f.engine.openAttachment(ref).finally(() => {
          answered = true
        })
        const settled = how === 'unchanged' ? opening : rejects(opening)
        await bytes.asked
        const list = f.hold('blocks')
        if (how === 'changed') f.blockElsewhere(CASEY)
        f.blocksHint()
        await list.asked
        bytes.release()
        await flush()
        expect(answered).equals(false)
        if (how === 'stopped') f.engine.stop()
        list.release()
        if (how === 'unchanged')
          expect([...((await settled) as Uint8Array)]).deep.equals([1, 2, 3])
        else expect(await settled).instanceOf(Error)
        await f.engine.idle()
      })

    it('holds a preview’s picture the same way, one already kept too', async () => {
      const f = await opened()
      const ref = f.file(png(), 'image/png', { width: 2, height: 2 })
      const other = f.file(png(), 'image/png', { width: 2, height: 2 })
      const { fetch } = globalThis
      globalThis.fetch = async url => {
        const blob = f.bytesOf((url as string).endsWith(other.id) ? other : ref)
        return new Response(blob.slice().buffer, {
          headers: { 'content-length': String(blob.length) }
        })
      }
      try {
        const bytes = await f.engine.openPreviewThumbnail(ref)
        expect(bytes).has.length(33)
        let answered = 0
        const count = (): void => {
          answered += 1
        }
        const list = f.hold('blocks')
        f.resync()
        await list.asked
        const kept = f.engine.openPreviewThumbnail(ref).finally(count)
        const fetched = f.engine.openPreviewThumbnail(other).finally(count)
        const control = new AbortController()
        const cancelled = rejects(
          f.engine.openPreviewThumbnail(ref, control.signal)
        )
        await flush(20)
        expect(answered).equals(0)
        control.abort()
        expect(await cancelled).includes({ code: 'attachment' })
        list.release()
        expect(await kept).has.length(33)
        expect(await fetched).has.length(33)
        await f.engine.idle()
        const changed = f.hold('blocks')
        f.blockElsewhere(CASEY)
        f.blocksHint()
        await changed.asked
        const refused = rejects(f.engine.openPreviewThumbnail(ref))
        changed.release()
        expect(await refused).includes({ code: 'attachment' })
        await f.engine.idle()
      } finally {
        globalThis.fetch = fetch
      }
    })
  })

  describe('behind a write that never answers', () => {
    const real = (): TeamStationClient =>
      new TeamStationClient({
        baseUrl: 'https://api.example.test/api/v1',
        requestDeadlineMs: 30,
        fetch: async () => await new Promise<Response>(() => {})
      })

    for (const name of [
      'markChatRead',
      'postChatMessage',
      'setChatBlock'
    ] as const)
      it(`ends once ${name} has given up`, async () => {
        const client = new TeamStationClient({
          baseUrl: 'https://api.example.test/api/v1',
          fetch: async () => {
            throw new Error('Unexpected network request')
          }
        })
        const f = await opened({ client })
        // The app's own request, into a connection that has died.
        const answered = client[name].bind(client) as (
          ...args: unknown[]
        ) => Promise<unknown>
        const dead = real()
        const sent: unknown[][] = []
        const own = client as unknown as Record<string, unknown>
        own[name] = async (...args: unknown[]) => {
          sent.push(args)
          own[name] = answered
          return await (
            dead[name] as (...args: unknown[]) => Promise<unknown>
          ).call(dead, ...args)
        }
        f.say('cnv_1', BLAIR, 'Missed')
        const write =
          name === 'markChatRead'
            ? f.engine.markRead('cnv_1')
            : name === 'postChatMessage'
              ? f.engine.sendText('cnv_1', 'Typed')
              : f.engine.setBlocked(CASEY, true)
        const failed = rejects(write)
        f.resync()
        const error = await failed
        expect(error).includes({ code: 'offline' })
        await f.engine.idle()
        expect(f.engine.doubtOf('cnv_1')).equals(f.engine.view('cnv_1')!.doubt)
        expect(shown(f)).includes('Missed')
        if (name !== 'postChatMessage') return
        const posted = f.client.postChatMessage.bind(f.client)
        let again: string | undefined
        f.client.postChatMessage = async (id, envelope) => {
          again = envelope.id
          return await posted(id, envelope)
        }
        await (error as unknown as { retry: () => Promise<unknown> }).retry()
        expect(again).equals((sent[0][1] as { id: string }).id)
        expect(shown(f)).includes('Typed')
      })
  })
})
