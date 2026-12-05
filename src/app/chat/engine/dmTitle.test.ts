import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  type ChatConversation,
  type ChatDmPerson,
  type ChatMember,
  type ChatMessage,
  TeamStationClient
} from '../../../common/api'
import type { ChatContent } from '../../../common/chatContent'
import { signEpoch, signPuk } from '../../../common/chatCrypto/chain'
import { epochAad, hpkeSeal } from '../../../common/chatCrypto/hpke'
import {
  newDeviceKeys,
  newIdentityKey,
  newPukKey
} from '../../../common/chatCrypto/keys'
import {
  newIdentityId,
  newMessageId
} from '../../../common/chatCrypto/messageIds'
import { sealMessage } from '../../../common/chatCrypto/seal'
import { HttpError } from '../../../common/errors'
import type { ChatSocketEvent } from '../../../common/gameSocket'
import { userIdOfGumbo, userIdOfValue } from '../../../common/userId'
import { lstrings } from '../../locales/strings'
import { searchCachedChats } from '../chatSearch'
import {
  b64,
  type ChatKeyStore,
  epochKeyOf,
  newRecord,
  withEpochKey
} from '../keyRecord'
import type { EngineContext } from './context'
import { ChatEngine, dmTitle } from './engine'

/** U12: a DM's name, from the people in it with you. */
describe('a DM’s name', function () {
  const me = userIdOfGumbo(1)

  const member = (userId: string, shortName: string): ChatMember => ({
    userId,
    shortName,
    avatarUrl: null,
    label: 'Member',
    affiliations: '',
    isModerator: false,
    isApprover: true,
    eligible: true,
    hasIdentity: true,
    identityKey: null,
    generation: 1
  })

  const person = (
    userId: string,
    shortName: string,
    left = false
  ): ChatDmPerson => ({
    userId,
    shortName,
    left,
    avatarUrl: null
  })

  it('names the others who are in it now', function () {
    const people = [
      person(userIdOfGumbo(2), 'Eli C'),
      person(userIdOfGumbo(3), 'Blair B')
    ]
    expect(dmTitle(me, undefined, people)).equals('Eli C, Blair B')
    expect(
      dmTitle(
        me,
        [member(me, 'Dana D'), member(userIdOfGumbo(2), 'Eli C')],
        people
      )
    ).equals('Eli C')
  })

  it('names only those still there when some have left', function () {
    const people = [
      person(userIdOfGumbo(2), 'Eli C', true),
      person(userIdOfGumbo(3), 'Blair B')
    ]
    expect(dmTitle(me, undefined, people)).equals('Blair B')
    expect(
      dmTitle(
        me,
        [member(me, 'Dana D'), member(userIdOfGumbo(3), 'Blair B')],
        people
      )
    ).equals('Blair B')
  })

  it('names the people who left, marked, once they all have', function () {
    expect(
      dmTitle(me, undefined, [person(userIdOfGumbo(2), 'Eli C', true)])
    ).equals('Eli C (left)')
    expect(
      dmTitle(
        me,
        [member(me, 'Dana D')],
        [
          person(userIdOfGumbo(3), 'Blair B', true),
          person(userIdOfGumbo(2), 'Eli C', true)
        ]
      )
    ).equals('Blair B (left), Eli C (left)')
  })

  it('trusts the members it has read over a list that has not caught up', function () {
    // The list still says Eli C is in it; the members say otherwise.
    expect(
      dmTitle(me, [member(me, 'Dana D')], [person(userIdOfGumbo(2), 'Eli C')])
    ).equals('Eli C (left)')
    // Somebody added since the list was read is named all the same.
    expect(
      dmTitle(me, [member(me, 'Dana D'), member(userIdOfGumbo(4), 'Kim K')], [])
    ).equals('Kim K')
  })

  it('is "Just you" when nobody else was ever in it', function () {
    expect(dmTitle(me, undefined, [])).equals('Just you')
    expect(dmTitle(me, [member(me, 'Dana D')], [])).equals('Just you')
  })
})

/** Public list reads must respect current membership and authenticated local content. */
describe('public chat engine list summaries', () => {
  const me = userIdOfGumbo(1)
  const currentId = userIdOfValue((1n << 127n) + 5n)
  const formerId = userIdOfGumbo(3)
  const conversationId = 'cnv_summary'
  const createdAt = '2027-04-10T12:00:00Z'
  const currentPhoto = 'https://images.example.test/current.png'
  const oldPhoto = 'https://images.example.test/former.png'
  const member = (userId: string, shortName: string): ChatMember => ({
    userId,
    shortName,
    avatarUrl: userId === currentId ? currentPhoto : null,
    label: 'Member',
    affiliations: '',
    isModerator: false,
    isApprover: true,
    eligible: true,
    hasIdentity: true,
    identityKey: null,
    generation: 1
  })
  function summary(): ChatConversation {
    return {
      id: conversationId,
      kind: 'dm',
      title: null,
      scope: null,
      scopeName: null,
      avatarName: null,
      leagueId: null,
      leaguePictureUrl: null,
      avatarUrl: null,
      lastSeq: 0,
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
      memberCount: 2,
      people: [
        {
          userId: currentId,
          shortName: 'Aaron J',
          left: false,
          avatarUrl: currentPhoto
        },
        {
          userId: formerId,
          shortName: 'Mookie B',
          left: false,
          avatarUrl: oldPhoto
        }
      ]
    }
  }
  function client(): TeamStationClient {
    const api = new TeamStationClient({
      baseUrl: 'https://api.example.test/api/v1',
      fetch: async () => {
        throw new Error('Unexpected network request')
      }
    })
    api.chatBlocks = async () => []
    return api
  }
  function engine(
    api: TeamStationClient,
    store: ChatKeyStore = {
      load: async () => undefined,
      exists: async () => false,
      save: async () => {
        throw new Error('List refresh must not change keys')
      },
      wipe: async () => {
        throw new Error('List refresh must not reset keys')
      }
    },
    trackGroupMentions = false
  ): ChatEngine {
    return new ChatEngine({
      client: api,
      trackGroupMentions,
      store,
      userId: me,
      device: { name: 'Unit browser', platform: 'web' }
    })
  }

  it('keeps a chat live until the last screen holding it lets go', async function () {
    const chat = engine(client())
    const active = (chat as unknown as { active: Map<string, unknown> }).active
    // As an engine that has been set up: `open` asks this before all else.
    Object.assign(chat, { status: 'ready', context: {} })
    const conversation = {}
    const info = {}
    try {
      // The conversation comes back as the screen over it is still leaving.
      const opens = [
        chat.open('cnv_one', info),
        chat.open('cnv_one', conversation),
        // A retry of the same screen's open is one holder, not two.
        chat.open('cnv_one', conversation)
      ]
      chat.close('cnv_one', info)
      expect(active.has('cnv_one')).equals(true)
      chat.close('cnv_one', conversation)
      expect(active.has('cnv_one')).equals(false)
      await Promise.allSettled(opens)
    } finally {
      chat.stop()
    }
  })

  it('brings every chat held up to date on a resync and on new preferences', function () {
    const chat = engine(client())
    Object.assign(chat, { status: 'ready', context: {} })
    const wanted: string[] = []
    const pinned: string[] = []
    const inside = chat as unknown as {
      hint: (event: unknown) => void
      want: (id: string) => void
      later: (key: string) => void
      relist: () => void
      grants: () => void
    }
    inside.want = id => wanted.push(id)
    inside.later = key => pinned.push(key)
    inside.relist = () => undefined
    inside.grants = () => undefined
    const held = chat.open('cnv_one', {})
    held.catch(() => undefined)
    inside.hint({ type: 'resync' })
    inside.hint({ type: 'chatUser', kind: 'preferences' })
    chat.stop()
    expect(wanted).deep.equals(['cnv_one'])
    expect(pinned).deep.equals(['pins:cnv_one'])
  })

  it('uses listed DM people while members are pending, then strips the departed photo and keeps the full-width current member', async () => {
    const listed = summary()
    listed.people[0].avatarUrl = 'https://images.example.test/listed.png'
    const api = client()
    let requested!: () => void
    let complete!: (members: ChatMember[]) => void
    const called = new Promise<void>(resolve => {
      requested = resolve
    })
    api.chatConversations = async () => [listed]
    api.chatMembers = async () => {
      requested()
      return await new Promise<ChatMember[]>(resolve => {
        complete = resolve
      })
    }
    const chat = engine(api)
    const refresh = chat.refresh()
    try {
      await called
      expect(chat.conversations()[0].people).deep.equals(listed.people)
      complete([member(me, 'Juan S'), member(currentId, 'Aaron J')])
      const [item] = await refresh
      expect(item.title).equals('Aaron J')
      expect(item.people).deep.equals([
        {
          userId: currentId,
          shortName: 'Aaron J',
          left: false,
          avatarUrl: currentPhoto
        },
        {
          userId: formerId,
          shortName: 'Mookie B',
          left: true,
          avatarUrl: null
        }
      ])
      expect(item.preview).equals('')
      expect(listed.people[1].avatarUrl).equals(oldPhoto)
    } finally {
      complete([member(me, 'Juan S'), member(currentId, 'Aaron J')])
      await refresh
      chat.stop()
    }
  })

  it('removes former-member photos and marks the names after the current member leaves', async () => {
    const api = client()
    let listed = summary()
    let members = [member(me, 'Juan S'), member(currentId, 'Aaron J')]
    api.chatConversations = async () => [listed]
    api.chatMembers = async () => members
    const chat = engine(api)
    try {
      await chat.refresh()
      listed = { ...listed, memberCount: 1 }
      members = [member(me, 'Juan S')]
      const [item] = await chat.refresh()
      expect(item.title).equals('Aaron J (left), Mookie B (left)')
      expect(item.people).deep.equals(
        listed.people.map(person => ({
          ...person,
          left: true,
          avatarUrl: null
        }))
      )
    } finally {
      chat.stop()
    }
  })

  it('reads the members again when one person left and another joined between list reads', async () => {
    const api = client()
    const joinedId = userIdOfGumbo(4)
    const first = summary()
    let listed: ChatConversation = { ...first, people: [first.people[0]] }
    let members = [member(me, 'Juan S'), member(currentId, 'Aaron J')]
    let reads = 0
    api.chatConversations = async () => [listed]
    api.chatMembers = async () => {
      reads += 1
      return members
    }
    const chat = engine(api)
    try {
      await chat.refresh()
      listed = {
        ...listed,
        people: [
          { ...listed.people[0], left: true },
          {
            userId: joinedId,
            shortName: 'Kim K',
            left: false,
            avatarUrl: null
          }
        ]
      }
      members = [member(me, 'Juan S'), member(joinedId, 'Kim K')]
      const [item] = await chat.refresh()
      expect(reads).equals(2)
      expect(item.title).equals('Kim K')
      expect(item.people).deep.equals([
        {
          userId: joinedId,
          shortName: 'Kim K',
          left: false,
          avatarUrl: null
        },
        {
          userId: currentId,
          shortName: 'Aaron J',
          left: true,
          avatarUrl: null
        }
      ])
      // A list that agrees with the members read reads them no more.
      await chat.refresh()
      expect(reads).equals(2)
    } finally {
      chat.stop()
    }
  })

  it('keeps an empty scope chat preview blank and omits unrelated DM people', async () => {
    const api = client()
    api.chatConversations = async () => [
      { ...summary(), kind: 'teamMembers', title: 'Training group' }
    ]
    api.chatMembers = async () => {
      throw new Error('Scope list must not load DM members')
    }
    const chat = engine(api)
    try {
      const [item] = await chat.refresh()
      expect(item.people).deep.equals([])
      expect(item.preview).equals('')
      expect(item.lastPostSeq).equals(0)
      expect(item.lastPostId).equals(null)
    } finally {
      chat.stop()
    }
  })

  function previewFixture(
    invalid = false,
    web = false
  ): {
    appendEdit: (text: string) => ChatMessage
    appendPost: (text: string) => ChatMessage
    api: EngineContext['client']
    store: ChatKeyStore
    chat: ChatEngine
    latest: ChatMessage
    expected: string
    readCalls: () => number
  } {
    const api = client()
    const identity = newIdentityKey()
    const identityId = newIdentityId()
    const puk = newPukKey()
    const epochKey = new Uint8Array(32).fill(7)
    let record = newRecord(me, 'cdv_summary', newDeviceKeys())
    record.identity = { id: identityId, keys: identity }
    record.puks = [{ generation: 1, keys: puk }]
    record = withEpochKey(record, conversationId, 1, epochKey)
    const store: ChatKeyStore = {
      load: async () => record,
      exists: async () => true,
      save: async value => {
        record = value
      },
      wipe: async () => {
        throw new Error('Preview must preserve installed keys')
      }
    }
    const seal = (
      seq: number,
      kind: ChatMessage['kind'],
      content: ChatContent
    ): ChatMessage => {
      const id = newMessageId()
      const encrypted = sealMessage({
        conversationId,
        epoch: 1,
        messageId: id,
        senderUserId: me,
        kind,
        epochKey,
        identitySecretKey: identity.secretKey,
        plaintext: new TextEncoder().encode(JSON.stringify(content))
      })
      return {
        id,
        conversationId,
        seq,
        epoch: 1,
        senderUserId: me,
        senderIdentityId: identityId,
        kind,
        targetIds: null,
        nonce: b64(encrypted.nonce),
        ciphertext: b64(encrypted.ciphertext),
        signature: b64(encrypted.signature),
        attachmentIds: [],
        clearedAt: null,
        createdAt: new Date(Date.parse(createdAt) + seq * 1000).toISOString()
      }
    }
    const older = seal(1, 'post', {
      type: 'text',
      body: 'Earlier practice update.',
      mentions: [],
      attachments: []
    })
    const reaction = seal(3, 'reaction', {
      type: 'reaction',
      targetId: older.id,
      emoji: '👍',
      remove: false
    })
    const expected = 'Latest authenticated practice update.'
    const latest = seal(2, 'post', {
      type: 'text',
      body: expected,
      mentions: [],
      attachments: []
    })
    const edit = seal(4, 'edit', {
      type: 'edit',
      targetId: older.id,
      body: 'An older post edited later.',
      mentions: []
    })
    if (invalid) latest.signature = b64(new Uint8Array(64))
    const messages = [older, latest, reaction, edit]
    api.myChatKeys = async () => ({
      deviceId: record.deviceId,
      linked: true,
      identity: {
        id: identityId,
        publicKey: b64(identity.publicKey),
        createdAt
      },
      generations: [
        {
          generation: 1,
          publicKey: b64(puk.publicKey),
          signature: b64(
            signPuk(
              { userId: me, generation: 1, publicKey: puk.publicKey },
              identity.secretKey
            )
          ),
          previousKeysBox: null,
          box: null
        }
      ],
      pukNeedsRotation: false
    })
    api.chatConversations = async () => [
      {
        ...summary(),
        kind: 'teamMembers',
        title: 'Training group',
        people: [],
        lastSeq: edit.seq,
        lastMessageAt: edit.createdAt,
        lastPostId: latest.id,
        lastPostSeq: latest.seq,
        lastPostAt: latest.createdAt
      }
    ]
    api.chatMembers = async () => [member(me, 'Juan S')]
    api.chatGrants = async () => []
    api.chatLog = async () => []
    api.chatIdentity = async id => {
      expect(id).equals(identityId)
      return {
        id: identityId,
        userId: me,
        publicKey: b64(identity.publicKey),
        createdAt,
        replacedAt: null
      }
    }
    api.chatEpochs = async (_id, after = 0) => ({
      latest: 1,
      needsRotation: false,
      noHolder: false,
      epochs:
        after > 0
          ? []
          : [
              {
                epoch: 1,
                createdByUserId: me,
                identityId,
                previousKeyBox: null,
                chainBreak: false,
                signature: b64(
                  signEpoch(
                    { conversationId, epoch: 1, previousKeyBox: null },
                    identity.secretKey
                  )
                ),
                createdAt
              }
            ],
      boxes: []
    })
    api.chatMessages = async (
      _id,
      query: { after?: number; before?: number; limit?: number } = {}
    ) =>
      messages
        .filter(
          row =>
            row.seq > (query.after ?? 0) && row.seq < (query.before ?? Infinity)
        )
        .slice(0, query.limit ?? 100)
    let reads = 0
    api.markChatRead = async () => {
      reads++
      throw new Error('Preview must not mark the chat read')
    }
    api.chatAttachment = async () => {
      throw new Error('Preview must not fetch attachment bytes')
    }
    return {
      api,
      store,
      chat: engine(api, store, web),
      appendEdit: body => {
        const edited = seal(messages.length + 1, 'edit', {
          type: 'edit',
          targetId: latest.id,
          body,
          mentions: []
        })
        messages.push(edited)
        return edited
      },
      appendPost: body => {
        const posted = seal(messages.length + 1, 'post', {
          type: 'text',
          body,
          mentions: [],
          attachments: []
        })
        messages.push(posted)
        return posted
      },
      latest,
      expected,
      readCalls: () => reads
    }
  }

  it('previews the latest authenticated post rather than a newer reaction or edit, without marking it read', async () => {
    const f = previewFixture()
    try {
      expect(await f.chat.start()).equals('ready')
      expect(f.chat.conversations()[0].preview).equals(undefined)
      await f.chat.loadPreview(conversationId)
      const [item] = f.chat.conversations()
      expect(item.preview).equals(f.expected)
      expect(item.previewReadable).equals(true)
      expect(item.lastPostId).equals(f.latest.id)
      expect(item.lastPostSeq).equals(2)
      expect(item.lastSeq).equals(4)
      expect(f.readCalls()).equals(0)
    } finally {
      f.chat.stop()
      await f.chat.idle()
    }
  })

  it('reconciles inactive cached text on message hints and hides a group while membership is pending', async () => {
    const f = previewFixture(false, true)
    const { chat, api } = f
    const socket = chat as unknown as { hint: (event: ChatSocketEvent) => void }
    const messages = (): string[] =>
      chat
        .chatSearchSource()
        .conversations.flatMap(room => room.messages.map(post => post.body))
    try {
      expect(await chat.start(true)).equals('ready')
      await chat.loadPreview(conversationId, false)
      expect(messages()).includes(f.expected)
      const renamed = 'Revised practice time'
      const incoming = f.appendEdit(renamed)
      const listed = await api.chatConversations()
      api.chatConversations = async () =>
        listed.map(row => ({ ...row, lastSeq: incoming.seq }))
      socket.hint({
        type: 'chat',
        kind: 'message',
        conversationId,
        seq: incoming.seq,
        at: incoming.createdAt
      })
      expect(messages()).not.includes(f.expected)
      await chat.idle()
      expect(messages()).includes(renamed)
      expect(messages()).not.includes(f.expected)
      expect(f.readCalls()).equals(0)
      const check = api.chatConversations.bind(api)
      let grant!: () => void
      const revalidated = new Promise<void>(resolve => {
        grant = resolve
      })
      api.chatConversations = async () => {
        await revalidated
        return await check()
      }
      socket.hint({
        type: 'chat',
        kind: 'members',
        conversationId,
        at: incoming.createdAt
      })
      expect(chat.chatSearchSource().conversations).deep.equals([])
      grant()
      await chat.idle()
      expect(messages()).includes(renamed)
      expect(f.readCalls()).equals(0)
    } finally {
      chat.stop()
      await chat.idle()
    }
  })

  for (const endpoint of ['chatBlocks', 'chatConversations'] as const)
    it(
      'retries the failed ' +
        endpoint +
        ' relist before exposing an edited cached hit',
      async () => {
        const f = previewFixture(false, true)
        const { api, chat } = f
        const bodies = (): string[] =>
          chat
            .chatSearchSource()
            .conversations.flatMap(row => row.messages.map(post => post.body))
        try {
          expect(await chat.start(true)).equals('ready')
          await chat.loadPreview(conversationId)
          expect(bodies()).includes(f.expected)
          const edit = f.appendEdit('Rescheduled practice')
          const [listed] = await api.chatConversations()
          api.chatConversations = async () => [{ ...listed, lastSeq: edit.seq }]
          const read = api[endpoint]!.bind(api)
          let available = false
          let calls = 0
          Object.assign(api, {
            [endpoint]: async () => {
              calls++
              if (!available) throw new Error('Disconnected')
              return await read()
            }
          })
          const socket = chat as unknown as {
            hint: (event: ChatSocketEvent) => void
          }
          socket.hint({
            type: 'chat',
            kind: 'message',
            conversationId,
            seq: edit.seq,
            at: edit.createdAt
          })
          await chat.idle()
          const failed = (): void => {
            expect(chat.chatSearchSource()).includes({
              failed: true,
              loading: false
            })
            expect(bodies()).not.includes(f.expected)
            expect(bodies()).not.includes('Rescheduled practice')
          }
          failed()
          chat.prepareSearchMembers(true)
          await chat.idle()
          failed()
          available = true
          chat.prepareSearchMembers(true)
          expect(bodies()).not.includes(f.expected)
          await chat.idle()
          expect(calls).equals(3)
          expect(chat.chatSearchSource()).includes({
            failed: false,
            loading: false
          })
          expect(bodies()).includes('Rescheduled practice')
          expect(bodies()).not.includes(f.expected)
        } finally {
          chat.stop()
          await chat.idle()
        }
      }
    )

  it('reconciles a previously previewed scope chat on reconnect and leaves new originals for the next preview', async () => {
    const f = previewFixture(false, true)
    const { chat, api } = f
    const bodies = (): string[] =>
      chat
        .chatSearchSource()
        .conversations.flatMap(row => row.messages.map(message => message.body))
    try {
      await chat.start(true)
      await chat.loadPreview(conversationId)
      expect(bodies()).includes(f.expected)
      const [listed] = await api.chatConversations()
      const posted = f.appendPost('Uncached schedule')
      const edit = f.appendEdit('Updated practice')
      api.chatConversations = async () => [
        {
          ...listed,
          lastSeq: edit.seq,
          lastPostSeq: posted.seq,
          lastPostId: posted.id,
          lastPostAt: posted.createdAt
        }
      ]
      const ordinary: Array<number | undefined> = []
      const history = api.chatMessages.bind(api)
      api.chatMessages = async (id, query = {}, fresh) => {
        ordinary.push(query.after)
        return await history(id, query, fresh)
      }
      const changes: Array<{ after?: number; before?: number }> = []
      api.readChatHistoryChanges = async (_id, query) => {
        changes.push(query)
        return [edit]
      }
      const socket = chat as unknown as {
        hint: (event: ChatSocketEvent) => void
      }
      socket.hint({ type: 'resync' })
      await chat.idle()
      expect(changes).length(1)
      expect(changes[0]).includes({
        after: listed.lastSeq,
        before: edit.seq + 1
      })
      expect(ordinary).deep.equals([])
      expect(bodies()).includes('Updated practice')
      expect(bodies()).not.includes('Uncached schedule')
      await chat.loadPreview(conversationId)
      expect(ordinary).deep.equals([listed.lastSeq])
      expect(bodies()).includes('Uncached schedule')
    } finally {
      chat.stop()
      await chat.idle()
    }
  })

  it('restores linked preview keys without enrolling and refuses missing local keys', async () => {
    const f = previewFixture()
    try {
      expect(await f.chat.start(true)).equals('ready')
      await f.chat.loadPreview(conversationId, false)
      expect(f.chat.conversations()[0].previewReadable).equals(true)
      const missing = engine(client())
      try {
        await missing.start(true)
        expect.fail('Missing keys must not enroll')
      } catch (error) {
        expect(String(error)).contains(
          'Existing linked chat keys are unavailable'
        )
      } finally {
        missing.stop()
      }
    } finally {
      f.chat.stop()
      await f.chat.idle()
    }
  })

  for (const change of ['identity', 'device']) {
    it(`withdraws search hits after replacing the ${change} until a history grant opens them again`, async () => {
      const { chat, api, store, expected, latest } = previewFixture(false, true)
      api.chatReads = async () => []
      api.chatPins = async () => []
      const matches = (): string[] =>
        searchCachedChats(
          chat.chatSearchSource().conversations,
          expected
        ).flatMap(hit => (hit.kind === 'message' ? [hit.messageId] : []))
      try {
        await chat.start(true)
        await chat.open(conversationId)
        await chat.idle()
        expect(matches()).deep.equals([latest.id])

        const original = (await store.load(me))!
        const epochKey = epochKeyOf(original, conversationId, 1)!
        const next = {
          ...original,
          identity:
            change === 'identity'
              ? { id: newIdentityId(), keys: newIdentityKey() }
              : original.identity!,
          deviceId: change === 'device' ? 'cdv_new' : original.deviceId,
          device: change === 'device' ? newDeviceKeys() : original.device,
          epochKeys: {}
        }
        await store.save(next)
        const mine = await api.myChatKeys()
        api.myChatKeys = async () => ({
          ...mine,
          deviceId: next.deviceId,
          identity: {
            ...mine.identity!,
            id: next.identity.id,
            publicKey: b64(next.identity.keys.publicKey)
          }
        })
        const list = api.chatConversations
        api.chatConversations = async (...args) => {
          expect(matches()).deep.equals([])
          return await list(...args)
        }
        await chat.start(true)
        expect(matches()).deep.equals([])
        expect(chat.view(conversationId)!.conversation.previewReadable).equals(
          false
        )
        api.chatConversations = list

        const epochs = api.chatEpochs
        const grant = hpkeSeal(
          'grant',
          next.puks[0].keys.publicKey,
          epochAad({
            conversationId,
            epoch: 1,
            recipientUserId: me,
            identityId: next.identity.id,
            generation: 1
          }),
          epochKey
        )
        api.chatEpochs = async (...args) => ({
          ...(await epochs(...args)),
          boxes: [
            {
              epoch: 1,
              pukGeneration: 1,
              identityId: next.identity.id,
              grantedByUserId: userIdOfGumbo(2),
              box: b64(grant)
            }
          ]
        })
        await chat.refresh()
        expect(matches()).deep.equals([latest.id])
      } finally {
        chat.stop()
        await chat.idle()
      }
    })
  }

  for (const reason of ['deviceRevoked', 'unknownDevice']) {
    it(`does not replace a ${reason} device while starting previews`, async () => {
      const f = previewFixture()
      const original = await f.store.load(me)
      const mine = await f.api.myChatKeys()
      f.api.myChatKeys = async () => ({ ...mine, deviceId: null })
      f.api.chatResumeChallenge = async () => {
        throw new HttpError('forbidden', reason, { reason })
      }
      let registrations = 0
      f.api.registerChatDevice = async () => {
        registrations++
        throw new Error('Must not register')
      }
      try {
        await f.chat.start(true)
        expect.fail('Revoked keys must not start')
      } catch (error) {
        expect(error).instanceOf(HttpError)
        expect(registrations).equals(0)
        expect(await f.store.load(me)).equals(original)
        expect(f.chat.status).equals('idle')
      } finally {
        f.chat.stop()
      }
    })
  }

  for (const state of ['missing', 'replaced', 'unlinked']) {
    it(`does not enroll a ${state} server identity while starting previews`, async () => {
      const f = previewFixture()
      const original = await f.store.load(me)
      const mine = await f.api.myChatKeys()
      f.api.myChatKeys = async () => ({
        ...mine,
        identity:
          state === 'missing'
            ? null
            : state === 'replaced'
              ? { ...mine.identity!, id: newIdentityId() }
              : mine.identity,
        linked: state !== 'unlinked'
      })
      let enrollments = 0
      f.api.enrolChat = async () => {
        enrollments++
        throw new Error('Must not enroll')
      }
      try {
        await f.chat.start(true)
        expect.fail('Unavailable identity must not start')
      } catch (error) {
        expect(String(error)).contains('Existing chat identity is unavailable')
        expect(enrollments).equals(0)
        expect(await f.store.load(me)).equals(original)
        expect(f.chat.status).equals('idle')
      } finally {
        f.chat.stop()
      }
    })
  }

  it('keeps failed automatic preview demands quiet across list refreshes', async () => {
    const f = previewFixture()
    let attempts = 0
    f.api.chatMessages = async () => {
      attempts++
      throw new Error('offline')
    }
    try {
      await f.chat.start()
      await f.chat.loadPreview(conversationId, false).catch(() => undefined)
      const failedAttempts = attempts
      expect(failedAttempts).greaterThan(0)
      await f.chat.refresh()
      await f.chat.loadPreview(conversationId, false)
      await f.chat.loadPreview(conversationId, false)
      expect(attempts).equals(failedAttempts)
      expect(f.chat.conversations()[0].previewReadable).equals(false)
      expect(f.readCalls()).equals(0)
    } finally {
      f.chat.stop()
      await f.chat.idle()
    }
  })

  it('does not expose an unauthenticated latest body as preview text', async () => {
    const f = previewFixture(true)
    try {
      expect(await f.chat.start()).equals('ready')
      await f.chat.loadPreview(conversationId)
      expect(f.chat.conversations()[0].preview).equals(
        lstrings.chat_invalid_message
      )
      expect(f.chat.conversations()[0].preview).not.equals(f.expected)
      expect(f.chat.conversations()[0].previewReadable).equals(false)
      expect(f.readCalls()).equals(0)
    } finally {
      f.chat.stop()
      await f.chat.idle()
    }
  })
})
