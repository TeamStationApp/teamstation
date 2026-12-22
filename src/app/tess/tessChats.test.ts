import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { ChatConversation, TessChatAnswerBody } from '../../common/api'
import { newBoxKeyPair } from '../../common/chatCrypto/keys'
import { type ErrorCode, HttpError } from '../../common/errors'
import {
  asTessChatList,
  asTessChatPage,
  openTessChatAnswer,
  type TessChatList,
  type TessChatPage
} from '../../common/tessChatAnswer'
import { userIdOfGumbo } from '../../common/userId'
import {
  CHAT_ME,
  CHAT_OTHER,
  chatChange,
  chatItem,
  chatMessage,
  FakeChatEngine,
  fakeTessChats
} from '../../test/tessChatFake'
import {
  ChatEngineError,
  type ChatEngineErrorCode,
  UnconfirmedChatPost
} from '../chat/engine/context'
import {
  CARD_READS,
  ChatCards,
  EARLIER_PAGES,
  outcomeOfError,
  TessChats,
  type TessChatStream
} from './tessChats'
import type { TessChange } from './tessTypes'

const STAFF = 'cnv_staff'
const FANS = 'cnv_fans'

/** Takes a stream's answers and opens the sealed ones, as Tess's turn does. */
class Asker {
  readonly answers: Array<{ id: string } & TessChatAnswerBody> = []
  private readonly key = newBoxKeyPair()
  private asked = 0

  readonly answerTessChatAsk = async (
    id: string,
    answer: TessChatAnswerBody
  ): Promise<void> => {
    this.answers.push({ id, ...answer })
  }

  async ask(
    stream: TessChatStream,
    ask: Parameters<TessChatStream['answer']>[0]['ask']
  ): Promise<{ outcome: string; answer?: unknown }> {
    const id = `ask${++this.asked}`
    await stream.answer({
      id,
      publicKey: Buffer.from(this.key.publicKey).toString('base64url'),
      ask
    })
    const { outcome, box } = this.answers.at(-1)!
    return {
      outcome,
      ...(box == null
        ? {}
        : {
            answer: openTessChatAnswer(
              this.key.secretKey,
              id,
              CHAT_ME,
              Buffer.from(box, 'base64url')
            )
          })
    }
  }

  async list(stream: TessChatStream, query?: string): Promise<TessChatList> {
    const { outcome, answer } = await this.ask(stream, { do: 'list', query })
    expect(outcome).equals('done')
    return asTessChatList(answer)
  }

  async read(
    stream: TessChatStream,
    conversationId: string,
    before?: string
  ): Promise<TessChatPage> {
    const { outcome, answer } = await this.ask(stream, {
      do: 'read',
      conversationId,
      before
    })
    expect(outcome).equals('done')
    return asTessChatPage(answer)
  }

  async change(stream: TessChatStream, change: TessChange): Promise<string> {
    return (await this.ask(stream, { do: 'change', changeId: change.id }))
      .outcome
  }
}

/** A chat as `GET /chat/conversations` lists it. */
const listed = (
  id: string,
  title: string | null,
  extra: Partial<ChatConversation> = {}
): ChatConversation =>
  ({
    ...chatItem(id, ''),
    title,
    people: [],
    ...extra
  }) as unknown as ChatConversation

const settle = async (): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, 0))
}

describe("the app's side of what Tess asks of a chat", function () {
  it('lists the chats of a running engine with no request, the newest first', async function () {
    const engine = new FakeChatEngine()
      .add(
        chatItem(STAFF, 'Demo Comets Staff', {
          unread: 3,
          lastMessageAt: '2027-05-01T15:00:00.000Z'
        })
      )
      .add(
        chatItem(FANS, 'Demo Comets Fans', {
          kind: 'teamFans',
          lastMessageAt: '2027-05-02T15:00:00.000Z'
        })
      )
      .add(chatItem('cnv_quiet', 'Demo Hawks Staff', { lastMessageAt: null }))
    const { chats } = fakeTessChats(engine)
    const asker = new Asker()
    const stream = chats.stream(asker)
    expect(await asker.list(stream)).deep.equals({
      chats: [
        { id: FANS, title: 'Demo Comets Fans', kind: 'teamFans', unread: 0 },
        { id: STAFF, title: 'Demo Comets Staff', kind: 'teamStaff', unread: 3 },
        {
          id: 'cnv_quiet',
          title: 'Demo Hawks Staff',
          kind: 'teamStaff',
          unread: 0
        }
      ],
      total: undefined
    })
    expect(
      (await asker.list(stream, ' HAWKS ')).chats.map(chat => chat.id)
    ).deep.equals(['cnv_quiet'])
    expect(engine.requests).deep.equals([])
  })

  it('lists with one request before chat has started, names direct messages, and starts chat once behind it', async function () {
    const engine = new FakeChatEngine().add(chatItem(STAFF, 'Demo Staff'), [])
    engine.status = 'idle'
    const { chats } = fakeTessChats(engine, {
      listed: [
        listed(STAFF, 'Demo Staff'),
        listed('cnv_dm', null, {
          kind: 'dm',
          people: [
            {
              userId: CHAT_OTHER,
              shortName: 'S. Ohtani',
              left: false,
              avatarUrl: null
            }
          ]
        })
      ]
    })
    const asker = new Asker()
    const stream = chats.stream(asker)
    const answer = await asker.list(stream)
    expect(answer.chats.map(chat => chat.title)).deep.equals([
      'Demo Staff',
      'S. Ohtani'
    ])
    // Known since, without the engine's list having it.
    expect(chats.title('cnv_dm')).equals('S. Ohtani')
    expect(chats.title('cnv_nowhere')).equals(undefined)
    await settle()
    expect(engine.requests).deep.equals(['list', 'start'])
    await asker.read(stream, STAFF)
    await asker.list(stream)
    expect(engine.requests).deep.equals(['list', 'start', `open ${STAFF}`])
  })

  it('asks the server for the list while the engine is ready and has not read its own', async function () {
    const engine = new FakeChatEngine().add(chatItem(STAFF, 'Demo Staff'), [
      chatMessage('msg_1', 'Practice at six')
    ])
    engine.status = 'idle'
    // Its first read of the list fails, which leaves it ready all the same.
    engine.instead.start = async () => {
      engine.status = 'ready'
      engine.listed = false
      throw new HttpError('offline', 'No connection')
    }
    const { chats, start } = fakeTessChats(engine, {
      listed: [listed(STAFF, 'Demo Staff')]
    })
    await start().catch(() => undefined)
    expect(engine.status).equals('ready')
    engine.instead.refresh = async () => {
      throw new HttpError('offline', 'No connection')
    }
    const asker = new Asker()
    const stream = chats.stream(asker)
    expect((await asker.list(stream)).chats.map(chat => chat.id)).deep.equals([
      STAFF
    ])
    // Nor is a chat of theirs one they are not in.
    expect(
      (await asker.ask(stream, { do: 'read', conversationId: STAFF })).outcome
    ).equals('failed')
    delete engine.instead.refresh
    expect((await asker.read(stream, STAFF)).title).equals('Demo Staff')
    engine.requests.length = 0
    await asker.list(stream)
    expect(engine.requests).deep.equals([])

    // Started by the Chat screen, and still reading its list.
    engine.listed = false
    const other = fakeTessChats(engine).chats.stream(asker)
    expect((await asker.read(other, STAFF)).title).equals('Demo Staff')
    expect(engine.requests).deep.equals(['refresh', `open ${STAFF}`])
  })

  it('loads the encryption beside the list, not after it', async function () {
    const engine = new FakeChatEngine()
    engine.status = 'idle'
    const { chats } = fakeTessChats(engine)
    const order: string[] = []
    const asker = new Asker()
    const beside = new TessChats({
      ...chats.options,
      client: {
        chatConversations: async () => {
          order.push('list asked')
          await settle()
          order.push('list read')
          return []
        }
      },
      loadCore: async () => {
        order.push('core asked')
        return { ready: true }
      }
    })
    await asker.list(beside.stream(asker))
    expect(order).deep.equals(['core asked', 'list asked', 'list read'])
  })

  it('cuts a list of more than a hundred, and says how many there are', async function () {
    const engine = new FakeChatEngine()
    for (let at = 0; at < 101; at++)
      engine.add(chatItem(`cnv_${at}`, `Demo Team ${at}`))
    const { chats } = fakeTessChats(engine)
    const asker = new Asker()
    const answer = await asker.list(chats.stream(asker))
    expect(answer.chats).length(100)
    expect(answer.total).equals(101)
  })

  it('reads a chat as she is told it: no key of a file, and why a message is missing', async function () {
    const engine = new FakeChatEngine().add(chatItem(STAFF, 'Demo Staff'), [
      chatMessage('msg_1', 'Practice at six', {
        mine: false,
        edited: true,
        reactions: [{ emoji: '👍', userIds: [CHAT_ME, CHAT_OTHER], mine: true }]
      }),
      chatMessage('msg_2', '', { status: 'removed' }),
      chatMessage('msg_3', '', {
        status: 'locked',
        mine: false,
        senderName: undefined
      }),
      chatMessage('msg_4', 'See this', {
        quote: {
          id: 'msg_1',
          authorId: CHAT_OTHER,
          authorName: 'S. Ohtani',
          snippet: 'Practice'
        },
        attachments: [
          {
            id: 'att_1',
            key: 'SECRETKEY',
            digest: 'SECRETDIGEST',
            size: 10,
            contentType: 'image/png',
            fileName: 'field.png'
          }
        ]
      })
    ])
    const { chats } = fakeTessChats(engine)
    const asker = new Asker()
    const stream = chats.stream(asker)
    const { answer } = await asker.ask(stream, {
      do: 'read',
      conversationId: STAFF
    })
    expect(JSON.stringify(answer)).not.contains('SECRET')
    const at = '2027-05-01T15:00:00.000Z'
    expect(answer).deep.equals({
      title: 'Demo Staff',
      messages: [
        {
          id: 'msg_1',
          from: 'S. Ohtani',
          at,
          text: 'Practice at six',
          edited: true,
          reactions: ['👍 2']
        },
        {
          id: 'msg_2',
          from: 'A. Judge',
          mine: true,
          at,
          text: '',
          missing: 'deleted'
        },
        {
          id: 'msg_3',
          from: 'Former member',
          at,
          text: '',
          missing: 'this device cannot open it'
        },
        {
          id: 'msg_4',
          from: 'A. Judge',
          mine: true,
          at,
          text: 'See this',
          replyTo: 'msg_1',
          attachments: [{ name: 'field.png', type: 'image/png' }]
        }
      ],
      earlier: false
    })
  })

  it('reads before a message, at most five pages back in each read', async function () {
    const pages = Array.from({ length: 9 }, (_, page) =>
      Array.from({ length: 60 }, (_message, at) =>
        chatMessage(`msg_${page}_${at}`, `Message ${page} ${at}`)
      )
    )
    const engine = new FakeChatEngine().add(
      chatItem(STAFF, 'Demo Staff'),
      ...pages
    )
    const { chats } = fakeTessChats(engine)
    const asker = new Asker()
    const stream = chats.stream(asker)
    const newest = await asker.read(stream, STAFF)
    expect(newest.messages).length(50)
    expect(newest.messages.at(-1)!.id).equals('msg_0_59')
    expect(newest.earlier).equals(true)
    // The ten left of the page read already, with no request.
    const next = await asker.read(stream, STAFF, newest.messages[0].id)
    expect(next.messages.map(message => message.id)).deep.equals(
      Array.from({ length: 10 }, (_, at) => `msg_0_${at}`)
    )
    expect(engine.requests).deep.equals([`open ${STAFF}`])
    const before = await asker.read(stream, STAFF, 'msg_0_0')
    expect(before.messages.at(-1)!.id).equals('msg_1_59')
    expect(engine.requests).length(2)
    // Too far back for one read, whatever others have read.
    expect(
      (
        await asker.ask(stream, {
          do: 'read',
          conversationId: STAFF,
          before: 'msg_8_0'
        })
      ).outcome
    ).equals('noMessage')
    expect(engine.requests).length(2 + EARLIER_PAGES)
    expect(engine.requests.filter(each => each.startsWith('open'))).length(1)
  })

  it('answers each ask once, holds a chat open for the whole stream and lets go when it ends', async function () {
    const engine = new FakeChatEngine().add(chatItem(STAFF, 'Demo Staff'), [
      chatMessage('msg_1', 'Practice at six')
    ])
    const { chats } = fakeTessChats(engine)
    const asker = new Asker()
    const stream = chats.stream(asker)
    const ask = {
      id: 'ask_once',
      publicKey: Buffer.from(newBoxKeyPair().publicKey).toString('base64url'),
      ask: { do: 'read' as const, conversationId: STAFF }
    }
    await Promise.all([stream.answer(ask), stream.answer(ask)])
    expect(asker.answers).length(1)
    expect(engine.openChats()).deep.equals([STAFF])
    stream.end()
    expect(engine.openChats()).deep.equals([])

    // A chat that could not be opened is let go of as well.
    const failing = chats.stream(asker)
    expect(
      (await asker.ask(failing, { do: 'read', conversationId: 'cnv_gone' }))
        .outcome
    ).equals('notFound')
    engine.instead.open = async () => {
      throw new HttpError('offline', 'No connection')
    }
    expect(
      (await asker.ask(failing, { do: 'read', conversationId: STAFF })).outcome
    ).equals('failed')
    // Tried again by the next ask.
    delete engine.instead.open
    await asker.read(failing, STAFF)
    failing.end()
    expect(engine.openChats()).deep.equals([])
    // Ended before it was asked: it opens nothing.
    const requests = engine.requests.length
    expect(
      (await asker.ask(failing, { do: 'read', conversationId: STAFF })).outcome
    ).equals('failed')
    expect(engine.requests).length(requests)
  })

  it('never enrols a device, and says why nothing was read', async function () {
    const engine = new FakeChatEngine().add(chatItem(STAFF, 'Demo Staff'), [
      chatMessage('msg_1', '', { status: 'locked' })
    ])
    engine.status = 'idle'
    const asker = new Asker()
    const read = { do: 'read' as const, conversationId: STAFF }
    const unlinked = fakeTessChats(engine, { unlinked: true }).chats
    const { outcome } = await asker.ask(unlinked.stream(asker), read)
    expect(outcome).equals('noIdentity')
    expect(engine.requests).deep.equals([])

    engine.status = 'ready'
    engine.chats.get(STAFF)!.item.locked = true
    const { chats } = fakeTessChats(engine)
    expect((await asker.ask(chats.stream(asker), read)).outcome).equals(
      'locked'
    )
    // Too young for chat, as the server says it.
    engine.instead.open = async () => {
      throw new HttpError('forbidden', 'Give your age to use chat', {
        reason: 'ageRequired'
      })
    }
    expect((await asker.ask(chats.stream(asker), read)).outcome).equals(
      'tooYoung'
    )
  })

  it('says that chat is still opening, goes on opening it, and never posts afterwards', async function () {
    const engine = new FakeChatEngine().add(chatItem(STAFF, 'Demo Staff'), [
      chatMessage('msg_1', 'Practice at six')
    ])
    engine.status = 'idle'
    let started: () => void = () => undefined
    engine.instead.start = async () => {
      await new Promise<void>(resolve => {
        started = resolve
      })
    }
    const { chats } = fakeTessChats(engine, { openMs: 30 })
    const asker = new Asker()
    const send = chatChange({
      conversationId: STAFF,
      action: 'send',
      text: 'On my way'
    })
    const stream = chats.stream(asker, [send])
    expect(await asker.change(stream, send)).equals('opening')
    expect(engine.requests).deep.equals(['start'])
    started()
    await settle()
    // The start went on, but the message was given up on.
    expect(engine.status).equals('ready')
    expect(engine.requests.filter(each => each.startsWith('send'))).deep.equals(
      []
    )
    await asker.read(stream, STAFF)
    expect(engine.requests.filter(each => each === 'start')).length(1)
  })

  it('makes each change in the words of the card held, two requests each and one open', async function () {
    const engine = new FakeChatEngine().add(
      chatItem(STAFF, 'Demo Staff'),
      [
        chatMessage('msg_2', 'Hello @S. Ohtani and @A. Judge', {
          mentions: [CHAT_OTHER, CHAT_ME]
        }),
        chatMessage('msg_3', 'Who is in?', { mine: false })
      ],
      [chatMessage('msg_1', 'Old')]
    )
    const { chats } = fakeTessChats(engine)
    const changes = [
      chatChange({
        conversationId: STAFF,
        action: 'send',
        text: 'On my way\nSee you'
      }),
      chatChange({
        conversationId: STAFF,
        action: 'edit',
        messageId: 'msg_2',
        text: 'Hello @S. Ohtani'
      }),
      chatChange({
        conversationId: STAFF,
        action: 'react',
        messageId: 'msg_3',
        text: '👍'
      }),
      chatChange({
        conversationId: STAFF,
        action: 'delete',
        messageId: 'msg_1'
      })
    ]
    const asker = new Asker()
    const stream = chats.stream(asker, changes)
    for (const change of changes)
      expect(await asker.change(stream, change)).equals('done')
    stream.end()
    expect(engine.requests).deep.equals([
      `open ${STAFF}`,
      `send ${STAFF}: On my way\nSee you`,
      'read after',
      // Somebody no longer named is no longer mentioned.
      `edit ${STAFF} msg_2: Hello @S. Ohtani @${CHAT_OTHER}`,
      'read after',
      `react ${STAFF} msg_3: 👍`,
      'read after',
      `earlier ${STAFF}`,
      `delete ${STAFF} msg_1`,
      'read after'
    ])
    // No answer holds a word of it.
    expect(JSON.stringify(asker.answers)).not.contains('way')
    // Asked for twice, it is not made twice; one not on the card, never.
    const requests = engine.requests.length
    const again = chats.stream(asker, changes)
    expect(await asker.change(again, changes[0])).equals('done')
    expect(await asker.change(again, changes[0])).equals('failed')
    expect(
      await asker.change(
        again,
        chatChange({ conversationId: STAFF, action: 'send', text: 'Forged' })
      )
    ).equals('failed')
    expect(engine.requests).length(requests + 3)
  })

  it('keeps the link preview of a message it edits while its first link is the same, and only then', async function () {
    const url = 'https://example.org/schedule'
    const preview = {
      url,
      title: 'Schedule',
      description: '',
      siteName: 'example.org'
    }
    for (const [text, kept] of [
      [`The new schedule: ${url}`, true],
      [`${url} and https://example.net/map`, true],
      [`https://example.net/map and ${url}`, false],
      ['The schedule changed', false]
    ] as const) {
      const engine = new FakeChatEngine().add(chatItem(STAFF, 'Demo Staff'), [
        chatMessage('msg_1', `The new shedule: ${url}`, { preview })
      ])
      const asker = new Asker()
      const edit = chatChange({
        conversationId: STAFF,
        action: 'edit',
        messageId: 'msg_1',
        text
      })
      const stream = fakeTessChats(engine).chats.stream(asker, [edit])
      expect(await asker.change(stream, edit)).equals('done')
      expect(engine.requests).includes(
        `edit ${STAFF} msg_1: ${text}${kept ? ' [Schedule]' : ''}`
      )
    }
  })

  it('names in an edit only whom its wording names whole', async function () {
    const martinez = userIdOfGumbo(502110)
    for (const [text, named] of [
      ['Hello @J. Martinez', [martinez]],
      ['Hello @J. Martinez, and @J. Martin', [CHAT_OTHER, martinez]],
      ['Hello (@J. Martin)', [CHAT_OTHER]],
      ['Hello @J. Martin_2 and me@J. Martinez', []]
    ] as const) {
      const engine = new FakeChatEngine().add(chatItem(STAFF, 'Demo Staff'), [
        chatMessage('msg_1', 'Hello @J. Martin and @J. Martinez', {
          mentions: [CHAT_OTHER, martinez]
        })
      ])
      const { view } = engine
      engine.view = id => {
        const seen = view(id)
        if (seen == null) return undefined
        const member = seen.members[1]
        return {
          ...seen,
          members: [
            { ...member, shortName: 'J. Martin' },
            { ...member, userId: martinez, shortName: 'J. Martinez' }
          ]
        }
      }
      const asker = new Asker()
      const edit = chatChange({
        conversationId: STAFF,
        action: 'edit',
        messageId: 'msg_1',
        text
      })
      const stream = fakeTessChats(engine).chats.stream(asker, [edit])
      expect(await asker.change(stream, edit)).equals('done')
      expect(engine.requests).includes(
        `edit ${STAFF} msg_1: ${text}${named.length === 0 ? '' : ` @${named.join()}`}`
      )
    }
  })

  it('lets go of each chat of a card with its last change there, made or not', async function () {
    const engine = new FakeChatEngine()
      .add(chatItem(STAFF, 'Demo Staff'), [chatMessage('msg_1', 'Practice')])
      .add(chatItem(FANS, 'Demo Fans'), [chatMessage('msg_1', 'Practice')])
    const send = (conversationId: string): TessChange =>
      chatChange({ conversationId, action: 'send', text: 'On my way' })
    const changes = [
      send(STAFF),
      chatChange({
        conversationId: FANS,
        action: 'delete',
        messageId: 'msg_nowhere'
      }),
      send(STAFF)
    ]
    const asker = new Asker()
    const stream = fakeTessChats(engine).chats.stream(asker, changes)
    expect(await asker.change(stream, changes[0])).equals('done')
    expect(engine.openChats()).deep.equals([STAFF])
    expect(await asker.change(stream, changes[1])).equals('noMessage')
    expect(engine.openChats()).deep.equals([STAFF])
    expect(await asker.change(stream, changes[2])).equals('done')
    expect(engine.openChats()).deep.equals([])
    // What she reads after them is held for the rest of the stream.
    await asker.read(stream, STAFF)
    expect(engine.openChats()).deep.equals([STAFF])
    stream.end()
    expect(engine.openChats()).deep.equals([])
  })

  it('refuses what the person may not do, and lets a moderator delete', async function () {
    const engine = new FakeChatEngine().add(chatItem(STAFF, 'Demo Staff'), [
      chatMessage('msg_1', 'Practice at six', { mine: false }),
      chatMessage('msg_2', '', { status: 'removed' })
    ])
    const { chats } = fakeTessChats(engine)
    const asker = new Asker()
    const on = (
      action: 'edit' | 'delete' | 'react',
      messageId: string,
      text?: string
    ): TessChange =>
      chatChange({ conversationId: STAFF, action, messageId, text })
    const outcomeOf = async (change: TessChange): Promise<string> => {
      const stream = chats.stream(asker, [change])
      const outcome = await asker.change(stream, change)
      stream.end()
      return outcome
    }
    expect(await outcomeOf(on('edit', 'msg_1', 'New'))).equals('notTheirs')
    expect(await outcomeOf(on('delete', 'msg_1'))).equals('notTheirs')
    expect(await outcomeOf(on('delete', 'msg_2'))).equals('noMessage')
    expect(await outcomeOf(on('react', 'msg_nowhere', '👍'))).equals(
      'noMessage'
    )
    // Its words went with an earlier ending of it.
    expect(await outcomeOf(on('edit', 'msg_1'))).equals('failed')
    engine.chats.get(STAFF)!.item.canModerate = true
    expect(await outcomeOf(on('delete', 'msg_1'))).equals('done')
    expect(engine.requests.at(-2)).equals(`moderate ${STAFF} msg_1`)
    expect(engine.openChats()).deep.equals([])
  })

  it('gives every failure its outcome, and one that may have been sent as unknown', function () {
    const http = (code: ErrorCode, reason?: string): HttpError =>
      new HttpError(code, 'Refused', reason == null ? undefined : { reason })
    const engine = (code: ChatEngineErrorCode): Error =>
      new ChatEngineError(code, 'Refused')
    const cases: Array<[unknown, string, string]> = [
      [
        new UnconfirmedChatPost(http('offline'), async () => undefined),
        'unknown',
        'unknown'
      ],
      [engine('notReady'), 'noIdentity', 'noIdentity'],
      [engine('notMember'), 'notFound', 'notFound'],
      [engine('target'), 'noMessage', 'noMessage'],
      [engine('readOnly'), 'readOnly', 'readOnly'],
      [engine('attachment'), 'failed', 'failed'],
      [engine('locked'), 'locked', 'locked'],
      [engine('unverified'), 'locked', 'locked'],
      [http('forbidden', 'underAge'), 'tooYoung', 'tooYoung'],
      [http('forbidden'), 'refused', 'refused'],
      [http('tooLarge'), 'refused', 'refused'],
      [http('notFound'), 'notFound', 'notFound'],
      [http('offline'), 'failed', 'failed'],
      [http('internal'), 'failed', 'failed'],
      // Its own answer, or that of the read after it.
      [http('rateLimited'), 'failed', 'unknown'],
      [http('unavailable'), 'failed', 'unknown'],
      [new Error('Broken'), 'failed', 'unknown']
    ]
    for (const [error, before, after] of cases) {
      expect(outcomeOfError(error, false), String(error)).equals(before)
      expect(outcomeOfError(error, true), String(error)).equals(after)
    }
  })

  it('tells her a post whose answer was lost may have been sent', async function () {
    const engine = new FakeChatEngine().add(chatItem(STAFF, 'Demo Staff'), [])
    engine.instead.post = async () => {
      throw new UnconfirmedChatPost(
        new HttpError('offline', 'No connection'),
        async () => undefined
      )
    }
    const { chats } = fakeTessChats(engine)
    const asker = new Asker()
    const send = chatChange({
      conversationId: STAFF,
      action: 'send',
      text: 'On my way'
    })
    expect(await asker.change(chats.stream(asker, [send]), send)).equals(
      'unknown'
    )
    expect(engine.requests.filter(each => each.startsWith('send'))).length(1)
  })

  it('fails quietly when its answer cannot be delivered, or encryption cannot load', async function () {
    const engine = new FakeChatEngine().add(chatItem(STAFF, 'Demo Staff'), [])
    const { chats, start } = fakeTessChats(engine)
    await chats
      .stream({
        answerTessChatAsk: async () => {
          throw new HttpError('notFound', 'Nobody waits for it')
        }
      })
      .answer({
        id: 'ask1',
        publicKey: Buffer.from(newBoxKeyPair().publicKey).toString('base64url'),
        ask: { do: 'list' }
      })
    expect(await start()).equals('ready')
    const asker = new Asker()
    const bare = new TessChats({
      ...chats.options,
      start: async () => 'notLoaded',
      loadCore: async () => ({ ready: false, reason: 'noWebAssembly' })
    })
    expect(
      (await asker.ask(bare.stream(asker), { do: 'list' })).outcome
    ).equals('failed')
    expect(
      (
        await asker.ask(bare.stream(asker), {
          do: 'read',
          conversationId: STAFF
        })
      ).outcome
    ).equals('failed')
  })
})

describe('what the card of a chat change shows', function () {
  const deletes = (conversationId: string, count: number): TessChange[] =>
    Array.from({ length: count }, (_, at) =>
      chatChange({ conversationId, action: 'delete', messageId: `msg_${at}` })
    )
  const messages = (count: number): Array<ReturnType<typeof chatMessage>> =>
    Array.from({ length: count }, (_, at) =>
      chatMessage(`msg_${at}`, `Message ${at}`)
    )

  it('reads twenty messages of one chat with the requests of one, then lets go', async function () {
    const requests = async (count: number): Promise<string[]> => {
      const engine = new FakeChatEngine().add(
        chatItem(STAFF, 'Demo Staff'),
        messages(20).slice(10),
        messages(20).slice(0, 10)
      )
      const { chats } = fakeTessChats(engine)
      const changes = deletes(STAFF, count)
      const cards = chats.cards()
      cards.read(changes)
      expect(cards.of(changes[0]).state).equals('waiting')
      await settle()
      for (const [at, change] of changes.entries())
        expect(cards.of(change)).deep.equals({
          state: 'shown',
          title: 'Demo Staff',
          message: `Message ${at}`,
          from: 'A. Judge'
        })
      expect(engine.openChats()).deep.equals([])
      const read = [...engine.requests]
      // Confirmed together: one more open, the same reads, and two for each.
      const asker = new Asker()
      const stream = chats.stream(asker, changes)
      for (const change of changes)
        expect(await asker.change(stream, change)).equals('done')
      stream.end()
      // The earlier page is read already, so finding them reads nothing.
      expect(engine.requests.slice(read.length)).length(1 + 2 * count)
      return read
    }
    const one = await requests(1)
    expect(one).deep.equals([`open ${STAFF}`, `earlier ${STAFF}`])
    expect(await requests(20)).deep.equals(one)
  })

  it('opens each of two chats once, and none for a message to send', async function () {
    const engine = new FakeChatEngine()
      .add(chatItem(STAFF, 'Demo Staff'), messages(3))
      .add(chatItem(FANS, 'Demo Fans'), messages(3))
    const { chats } = fakeTessChats(engine)
    const cards = new ChatCards(chats)
    const send = chatChange({
      conversationId: 'cnv_league',
      action: 'send',
      text: 'Hello'
    })
    engine.add(chatItem('cnv_league', 'Demo League'))
    const changes = [
      ...deletes(STAFF, 2),
      ...deletes(FANS, 2),
      ...deletes(STAFF, 3),
      send
    ]
    let told = 0
    const stop = cards.subscribe(() => told++)
    cards.read(changes)
    await settle()
    expect(engine.requests).deep.equals([`open ${STAFF}`, `open ${FANS}`])
    expect(cards.of(send)).deep.equals({
      state: 'shown',
      title: 'Demo League'
    })
    expect(told).greaterThan(0)
    // Known since: a card drawn again under another reply reads nothing.
    cards.read(changes)()
    await settle()
    expect(engine.requests).length(2)
    stop()
    const heard = told
    engine.changed()
    expect(told).equals(heard)
  })

  it('reads chats beside each other, and only a few at once', async function () {
    const ids = Array.from({ length: 10 }, (_, at) => `cnv_${at}`)
    const engine = new FakeChatEngine()
    for (const id of ids) engine.add(chatItem(id, 'Demo Team'), messages(1))
    let most = 0
    engine.instead.open = async () => {
      most = Math.max(most, engine.openChats().length)
      await settle()
    }
    const cards = fakeTessChats(engine).chats.cards()
    const changes = ids.flatMap(id => deletes(id, 1))
    cards.read(changes)
    for (let turn = 0; turn < 2 * ids.length; turn++) await settle()
    expect(changes.map(change => cards.of(change).state)).deep.equals(
      ids.map(() => 'shown')
    )
    expect(most).equals(CARD_READS)
    expect(engine.openChats()).deep.equals([])
  })

  it('looks five pages back and no further, and lets go when a message is not found or the card goes', async function () {
    const pages = Array.from({ length: 9 }, (_, at) => [
      chatMessage(`msg_page${at}`, 'Old')
    ])
    const engine = new FakeChatEngine().add(
      chatItem(STAFF, 'Demo Staff'),
      ...pages
    )
    const { chats } = fakeTessChats(engine)
    const cards = chats.cards()
    const changes = ['msg_page5', 'msg_page8', 'msg_nowhere'].map(messageId =>
      chatChange({ conversationId: STAFF, action: 'delete', messageId })
    )
    cards.read(changes)
    await settle()
    expect(changes.map(change => cards.of(change).state)).deep.equals([
      'shown',
      'missing',
      'missing'
    ])
    expect(engine.requests).length(1 + EARLIER_PAGES)
    expect(engine.openChats()).deep.equals([])

    // Gone while it was reading.
    let opened: () => void = () => undefined
    engine.instead.open = async () => {
      await new Promise<void>(resolve => {
        opened = resolve
      })
    }
    const other = chats.cards()
    const stop = other.read(changes)
    await settle()
    expect(engine.openChats()).deep.equals([STAFF])
    stop()
    expect(engine.openChats()).deep.equals([])
    const requests = engine.requests.length
    opened()
    await settle()
    expect(engine.requests).length(requests)
    expect(other.of(changes[0]).state).equals('waiting')
  })

  it('says a message that cannot be read, or a chat they are not in, is missing', async function () {
    const engine = new FakeChatEngine().add(chatItem(STAFF, 'Demo Staff'), [
      chatMessage('msg_0', '', { status: 'removed' })
    ])
    const { chats } = fakeTessChats(engine)
    const cards = chats.cards()
    const [removed] = deletes(STAFF, 1)
    const [elsewhere] = deletes('cnv_nowhere', 1)
    cards.read([removed, elsewhere])
    await settle()
    expect(cards.of(removed)).deep.equals({
      state: 'missing',
      title: 'Demo Staff'
    })
    expect(cards.of(elsewhere)).deep.equals({
      state: 'missing',
      title: undefined
    })
  })

  it('reads again what a passing failure kept from it, at longer and longer waits, and never what is not there', async function () {
    const engine = new FakeChatEngine()
      .add(chatItem(STAFF, 'Demo Staff'), messages(1))
      .add(chatItem(FANS, 'Demo Fans'), messages(1))
    const { chats } = fakeTessChats(engine, { cardRetryMs: 20 })
    const cards = chats.cards()
    const [change] = deletes(STAFF, 1)
    const nowhere = chatChange({
      conversationId: FANS,
      action: 'delete',
      messageId: 'msg_nowhere'
    })
    const opens = (id: string): number =>
      engine.requests.filter(each => each === `open ${id}`).length
    const wait = async (ms: number): Promise<void> => {
      await new Promise(resolve => setTimeout(resolve, ms))
    }
    // What the card shows of it, each time it is another.
    const shown: string[] = []
    cards.subscribe(() => {
      const { state } = cards.of(change)
      if (shown.at(-1) !== state) shown.push(state)
    })
    engine.instead.open = async () => {
      if (opens(FANS) > 0) return
      throw new HttpError('offline', 'No connection')
    }
    const stop = cards.read([change, nowhere])
    await settle()
    expect(cards.of(change)).deep.equals({
      state: 'missing',
      title: 'Demo Staff'
    })
    expect(engine.openChats()).deep.equals([])
    await wait(60)
    expect(cards.of(change)).deep.equals({
      state: 'shown',
      title: 'Demo Staff',
      message: 'Message 0',
      from: 'A. Judge'
    })
    // It stays as it was until it is read, with no spinner between.
    expect(shown).deep.equals(['waiting', 'missing', 'shown'])
    expect(cards.of(nowhere)).deep.equals({
      state: 'missing',
      title: 'Demo Fans'
    })
    expect([opens(STAFF), opens(FANS)]).deep.equals([2, 1])
    stop()

    // Chat itself out of reach: again as it is back, and no more once gone.
    engine.status = 'idle'
    let starts = 0
    engine.instead.start = async () => {
      if (++starts < 3) throw new HttpError('offline', 'No connection')
    }
    const other = fakeTessChats(engine, { cardRetryMs: 20 }).chats.cards()
    const [again] = deletes(STAFF, 1)
    other.read([again])
    await wait(30)
    expect([starts, other.of(again).state]).deep.equals([2, 'missing'])
    await wait(60)
    expect([starts, other.of(again).state]).deep.equals([3, 'shown'])

    engine.status = 'idle'
    engine.instead.start = async () => {
      starts++
      throw new HttpError('offline', 'No connection')
    }
    const left = fakeTessChats(engine, { cardRetryMs: 20 }).chats.cards()
    const go = left.read(deletes(STAFF, 1))
    await settle()
    go()
    await wait(60)
    expect(starts).equals(4)
  })

  it('asks once more for the list when a chat is not in it, and reads the change once the list has it', async function () {
    const engine = new FakeChatEngine().add(
      chatItem(STAFF, 'Demo Staff'),
      messages(1)
    )
    const cards = fakeTessChats(engine, { cardRetryMs: 20 }).chats.cards()
    const [change] = deletes(FANS, 1)
    const send = chatChange({
      conversationId: FANS,
      action: 'send',
      text: 'Hello'
    })
    const shown: string[] = []
    cards.subscribe(() => {
      const { state } = cards.of(change)
      if (shown.at(-1) !== state) shown.push(state)
    })
    const stop = cards.read([change, send])
    await settle()
    expect(engine.requests).deep.equals(['refresh'])
    expect([cards.of(change).state, cards.of(send).state]).deep.equals([
      'missing',
      'missing'
    ])
    // Nothing asks again by itself, nor for a list without it.
    engine.changed()
    await new Promise(resolve => setTimeout(resolve, 60))
    expect(engine.requests).deep.equals(['refresh'])

    engine.add(chatItem(FANS, 'Demo Fans'), messages(1))
    engine.changed()
    await settle()
    expect(cards.of(change)).deep.equals({
      state: 'shown',
      title: 'Demo Fans',
      message: 'Message 0',
      from: 'A. Judge'
    })
    expect(cards.of(send)).deep.equals({ state: 'shown', title: 'Demo Fans' })
    expect(shown).deep.equals(['waiting', 'missing', 'shown'])
    expect(engine.requests).deep.equals(['refresh', `open ${FANS}`])
    engine.changed()
    await settle()
    expect(engine.requests).length(2)
    expect(engine.openChats()).deep.equals([])
    stop()
  })

  it('never calls a chat missing that the list asked for has, and waits for it after a list that fails', async function () {
    const engine = new FakeChatEngine().add(
      chatItem(STAFF, 'Demo Staff'),
      messages(1)
    )
    const fans = (): void => {
      engine.add(chatItem(FANS, 'Demo Fans'), messages(1))
    }
    engine.instead.refresh = async () => {
      fans()
    }
    const cards = fakeTessChats(engine).chats.cards()
    const [change] = deletes(FANS, 1)
    const shown = new Set<string>()
    cards.subscribe(() => shown.add(cards.of(change).state))
    cards.read([change])
    await settle()
    expect([...shown]).deep.equals(['waiting', 'shown'])

    engine.chats.delete(FANS)
    engine.instead.refresh = async () => {
      throw new HttpError('offline', 'No connection')
    }
    const later = fakeTessChats(engine).chats.cards()
    later.read([change])
    await settle()
    expect(later.of(change).state).equals('missing')
    fans()
    engine.changed()
    await settle()
    expect(later.of(change).state).equals('shown')

    // Gone while the list was on its way: it reads nothing more.
    engine.chats.delete(FANS)
    let arrive = (): void => undefined
    engine.instead.refresh = async () => {
      await new Promise<void>(resolve => {
        arrive = resolve
      })
    }
    const stop = fakeTessChats(engine).chats.cards().read([change])
    await settle()
    stop()
    const requests = engine.requests.length
    fans()
    arrive()
    await settle()
    expect(engine.requests).length(requests)
  })

  it('asks again for a list that failed after its wait, with no news of any chat, and for a list without the chat never', async function () {
    const wait = async (ms: number): Promise<void> => {
      await new Promise(resolve => setTimeout(resolve, ms))
    }
    const engine = new FakeChatEngine().add(
      chatItem(STAFF, 'Demo Staff'),
      messages(1)
    )
    const lists = (): number =>
      engine.requests.filter(each => each === 'refresh').length
    const [change] = deletes(FANS, 1)
    const [known] = deletes(STAFF, 1)
    // The list fails twice, then has the chat.
    engine.instead.refresh = async () => {
      if (lists() < 3) throw new HttpError('offline', 'No connection')
      engine.add(chatItem(FANS, 'Demo Fans'), messages(1))
    }
    const cards = fakeTessChats(engine, { cardRetryMs: 20 }).chats.cards()
    const shown: string[] = []
    cards.subscribe(() => {
      const { state } = cards.of(change)
      if (shown.at(-1) !== state) shown.push(state)
    })
    const stop = cards.read([change, known])
    await settle()
    expect([lists(), cards.of(change).state]).deep.equals([1, 'missing'])
    // What the list has is read meanwhile.
    expect(cards.of(known).state).equals('shown')
    await wait(150)
    expect(lists()).equals(3)
    expect(cards.of(change)).deep.equals({
      state: 'shown',
      title: 'Demo Fans',
      message: 'Message 0',
      from: 'A. Judge'
    })
    expect(shown).deep.equals(['missing', 'shown'])
    expect(engine.requests.filter(each => each.startsWith('open'))).deep.equals(
      [`open ${STAFF}`, `open ${FANS}`]
    )
    expect(engine.openChats()).deep.equals([])
    stop()

    // Read once it works, a list without the chat is not asked for again.
    engine.chats.delete(FANS)
    engine.requests.length = 0
    engine.instead.refresh = async () => {
      if (lists() < 2) throw new HttpError('offline', 'No connection')
    }
    const other = fakeTessChats(engine, { cardRetryMs: 20 }).chats.cards()
    const leave = other.read([change])
    await wait(150)
    expect([lists(), other.of(change).state]).deep.equals([2, 'missing'])
    leave()

    // Named by news before its wait is over, it is read then, and once.
    engine.requests.length = 0
    engine.instead.refresh = async () => {
      throw new HttpError('offline', 'No connection')
    }
    const early = fakeTessChats(engine, { cardRetryMs: 20 }).chats.cards()
    const end = early.read([change])
    await settle()
    engine.add(chatItem(FANS, 'Demo Fans'), messages(1))
    engine.changed()
    await wait(60)
    expect(early.of(change).state).equals('shown')
    expect(engine.requests).deep.equals(['refresh', `open ${FANS}`])
    end()

    // Gone, it asks for nothing more.
    engine.chats.delete(FANS)
    engine.requests.length = 0
    const go = fakeTessChats(engine, { cardRetryMs: 20 })
      .chats.cards()
      .read([change])
    await settle()
    go()
    await wait(60)
    expect(engine.requests).deep.equals(['refresh'])
  })

  it('shows a file by its name', async function () {
    const engine = new FakeChatEngine().add(chatItem(STAFF, 'Demo Staff'), [
      chatMessage('msg_0', 'See this\n\nToday', {
        attachments: [
          {
            id: 'att_1',
            key: 'k',
            digest: 'd',
            size: 1,
            contentType: 'image/png',
            fileName: 'field.png'
          }
        ]
      })
    ])
    const { chats } = fakeTessChats(engine)
    const cards = chats.cards()
    const [change] = deletes(STAFF, 1)
    cards.read([change])
    await settle()
    expect(cards.of(change).message).equals('See this\n\nToday\nfield.png')
  })

  it('waits while chat opens, says a device has no keys, and reads once it is linked', async function () {
    const engine = new FakeChatEngine().add(
      chatItem(STAFF, 'Demo Staff'),
      messages(1)
    )
    engine.status = 'idle'
    const { chats } = fakeTessChats(engine, { unlinked: true })
    const cards = chats.cards()
    const [change] = deletes(STAFF, 1)
    const stop = cards.read([change])
    expect(cards.of(change)).deep.equals({ state: 'waiting' })
    await settle()
    expect(cards.of(change)).deep.equals({
      state: 'unlinked',
      title: 'Demo Staff'
    })
    expect(engine.requests).deep.equals([])
    engine.status = 'ready'
    engine.changed()
    await settle()
    expect(cards.of(change).state).equals('shown')
    stop()

    // A chat that could not be started is not one without keys.
    engine.status = 'idle'
    engine.instead.start = async () => {
      throw new HttpError('offline', 'No connection')
    }
    const failing = fakeTessChats(engine).chats.cards()
    failing.read([change])
    await settle()
    expect(failing.of(change).state).equals('missing')
  })

  it('keeps its words when its change ends, and has none reopened', async function () {
    const engine = new FakeChatEngine().add(
      chatItem(STAFF, 'Demo Staff'),
      messages(1)
    )
    const { chats } = fakeTessChats(engine)
    const cards = chats.cards()
    const [change] = deletes(STAFF, 1)
    cards.read([change])
    await settle()
    const ended: TessChange = { ...change, status: 'done' }
    expect(cards.of(ended)).deep.equals({
      state: 'ended',
      title: 'Demo Staff',
      message: 'Message 0',
      from: 'A. Judge'
    })
    const requests = engine.requests.length
    expect(chats.cards().of(ended)).deep.equals({
      state: 'ended',
      title: 'Demo Staff'
    })
    engine.status = 'idle'
    expect(chats.cards().of(ended)).deep.equals({
      state: 'ended',
      title: undefined
    })
    expect(engine.requests).length(requests)
  })
})
