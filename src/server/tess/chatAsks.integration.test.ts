import { randomUUID } from 'node:crypto'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { expect } from 'chai'
import express from 'express'
import { type Kysely, sql } from 'kysely'
import { after, before, beforeEach, describe, it } from 'mocha'

import { ChatEngine, type ConversationView } from '../../app/chat/engine/engine'
import { linkedStart } from '../../app/chat/entityChats'
import {
  type ChatKeyRecord,
  type ChatKeyStore,
  recordFromJson,
  recordToJson,
  unb64
} from '../../app/chat/keyRecord'
import { TessChats } from '../../app/tess/tessChats'
import {
  asTessConversation,
  type ChatMessage,
  TeamStationClient,
  type TessChange,
  type TessChatAsk,
  type TessMessage,
  tessStreamEventOf
} from '../../common/api'
import { API_KEY_AREAS } from '../../common/apiKeys'
import { HttpError } from '../../common/errors'
import { makeId } from '../../common/ids'
import {
  sealTessChatAnswer,
  TESS_CHAT_LIST,
  type TessChatList
} from '../../common/tessChatAnswer'
import { asUserId } from '../../common/userId'
import { apiRoutes } from '../../test/routeTable'
import {
  callTools,
  expectValidRequest,
  fakeModel,
  readTurnStream,
  say,
  TEST_SETTINGS,
  TOO_LONG,
  type TurnStreamEvent
} from '../../test/tessFakes'
import { eventually } from '../../test/testTime'
import { USER_API_KEY_PREFIX } from '../auth/sessions'
import { hashToken } from '../auth/tokens'
import {
  type ChatFixture,
  openChatFixture,
  TEST_MEDIA
} from '../chat/chatTestFixture'
import type { Database } from '../db/database'
import { jsonBody } from '../jsonBody'
import { withApiKeyCeiling } from '../middleware/apiKeyCeiling'
import { withAudit } from '../middleware/withAudit'
import { withActor } from '../middleware/withAuth'
import { errorHandler } from '../middleware/withErrors'
import { eventInfoRoutes } from '../routes/eventInfo'
import { graphqlRoutes } from '../routes/graphql'
import { tessRoutes } from '../routes/tess'
import {
  clearPastChanges,
  CONFIRM_NEEDS_APP,
  proposeChange,
  runChange,
  runChanges,
  STOPPED_BEFORE_SENT
} from './changes'
import { answerAsk, type ChatApp, deletePastAsks, NEEDS_APP } from './chatAsks'
import { notStored, REPEATS_MESSAGE } from './chatTools'
import { runTool } from './tools'

/**
 * Tess and the person's chats, with the real chat routes, Tess's routes on
 * two workers over one database, a scripted model, and the app's own chat
 * engine answering what she asks (`TessChats`), as the app that streams a
 * turn does. What a chat says must pass through the turn and be found
 * nowhere afterwards.
 */

type Json = Record<string, any>

/** A key store in memory, written as the real ones are. */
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
}

/** The app's client, whose next post may be made and its answer lost. */
class LossyClient extends TeamStationClient {
  loseNext = false

  async postChatMessage(
    ...args: Parameters<TeamStationClient['postChatMessage']>
  ): Promise<ChatMessage> {
    const posted = await super.postChatMessage(...args)
    if (!this.loseNext) return posted
    this.loseNext = false
    throw new HttpError('offline', 'the answer was lost')
  }
}

/** One open app: its session, its chat engine and what answers Tess. */
interface App {
  who: string
  client: LossyClient
  engine: ChatEngine
  store: MemoryStore
  chats: TessChats
}

/** What one streamed turn told, and how the app answered it. */
interface Told {
  status: number
  events: TurnStreamEvent[]
  asks: TessChatAsk[]
  /** The body of `done`, or of the error. */
  end: Json
}

describe('Tess and the person’s chats', function () {
  this.timeout(120000)
  let fixture: ChatFixture | undefined
  const model = fakeModel()
  const servers: Server[] = []
  const apps: App[] = []
  /** The bases of the two workers' APIs. */
  const workers: string[] = []
  /** Every request Tess's own tools sent, `METHOD path`. */
  const looped: string[] = []
  /** Everything the server's process wrote to its log. */
  const logged: string[] = []
  const console_ = { ...console }
  let members = ''
  let ruth: App
  let other: App

  const f = (): ChatFixture => {
    if (fixture == null) throw new Error('no fixture')
    return fixture
  }
  const db = (): Kysely<Database> => f().db

  /** A worker: the API that Tess's turns run in and call back to. */
  async function worker(): Promise<string> {
    let origin = ''
    const app = express()
    app.use(withActor(db()))
    app.use(withApiKeyCeiling())
    app.use(jsonBody)
    app.use(withAudit(db()))
    app.use((req, _res, next) => {
      if (!req.path.startsWith('/api/v1/me/tess'))
        looped.push(`${req.method} ${req.path}`)
      next()
    })
    // A route that repeats what it was sent and fails, or never answers.
    app.put('/api/v1/teams/:teamId/echo', (req, res) => {
      if (req.params.teamId === 'tem_silent') {
        res.destroy()
        return
      }
      res
        .status(409)
        .json({ code: 'conflict', message: JSON.stringify(req.body) })
    })
    app.use('/api/v1', eventInfoRoutes(db(), TEST_MEDIA))
    app.use('/api/v1', graphqlRoutes({ db: db(), origin: () => origin }))
    app.use(
      '/api/v1',
      tessRoutes(db(), {
        settings: TEST_SETTINGS,
        origin: () => origin,
        fetch: model.fetch
      })
    )
    app.use(errorHandler)
    const server = app.listen(0, '127.0.0.1')
    servers.push(server)
    await new Promise<void>(resolve => server.once('listening', resolve))
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    return `${origin}/api/v1`
  }

  /** An app on the session `who` of person `key`, its chat not started. */
  function openApp(who: string, key: string, store = new MemoryStore()): App {
    const userId = f().id(key)
    const client = new LossyClient({
      baseUrl: f().api,
      token: f().tokenOf(who)
    })
    const engine = new ChatEngine({
      client,
      store,
      userId,
      device: { name: who, platform: 'web' }
    })
    const app = {
      who,
      client,
      engine,
      store,
      chats: new TessChats({
        engine,
        client,
        userId,
        start: linkedStart(engine, store, userId)
      })
    }
    apps.push(app)
    return app
  }

  before(async function () {
    fixture = await openChatFixture('tess')
    if (fixture == null) this.skip()
    workers.push(await worker(), await worker())
    for (const name of ['log', 'info', 'warn', 'error', 'debug'] as const)
      console[name] = (...parts: unknown[]) => {
        logged.push(parts.map(String).join(' '))
      }
    // The coach of the Hawks, and a parent of one of their players.
    ruth = openApp('Hc', 'Hc')
    other = openApp('A', 'A')
    for (const app of [ruth, other]) {
      expect(await app.engine.start()).equals('ready')
      await app.engine.idle()
    }
    const chat = ruth.engine
      .conversations()
      .find(item => item.title === 'Hawks Members')
    if (chat == null) throw new Error('no members chat')
    members = chat.id
  })

  after(async function () {
    Object.assign(console, console_)
    for (const app of apps) app.engine.stop()
    for (const server of servers) {
      server.closeAllConnections()
      server.close()
    }
    await fixture?.close()
  })

  beforeEach(async () => {
    for (const table of [
      'tess_messages',
      'tess_changes',
      'tess_chat_asks',
      'tess_conversations',
      'audit_log'
    ] as const)
      await db().deleteFrom(table).execute()
    model.reset()
    looped.length = 0
    logged.length = 0
  })

  /** One streamed request of `app`'s to Tess, its asks answered as it goes. */
  async function stream(
    app: App,
    path: string,
    body: Json,
    options: {
      /** The changes on the card the person held. */
      changes?: TessChange[]
      /** Where the answers go; the turn's own worker by default. */
      answersTo?: string
      /** In place of answering an ask. */
      onAsk?: (ask: TessChatAsk) => Promise<void> | void
      signal?: AbortSignal
    } = {}
  ): Promise<Told> {
    const response = await fetch(`${workers[0]}${path}`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${f().tokenOf(app.who)}`,
        accept: 'text/event-stream',
        'content-type': 'application/json'
      },
      body: JSON.stringify(body),
      signal: options.signal
    })
    if (response.headers.get('content-type')?.includes('event-stream') !== true)
      return {
        status: response.status,
        events: [],
        asks: [],
        end: (await response.json()) as Json
      }
    const answers = app.chats.stream(
      new TeamStationClient({
        baseUrl: options.answersTo ?? workers[0],
        token: f().tokenOf(app.who)
      }),
      options.changes
    )
    const asks: TessChatAsk[] = []
    try {
      const events = await readTurnStream(response, ({ event, data }) => {
        if (event !== 'chatAsk') return
        const ask = tessStreamEventOf('chatAsk', data) as TessChatAsk
        asks.push(ask)
        const answered = options.onAsk?.(ask)
        if (options.onAsk == null) answers.answer(ask).catch(() => undefined)
        else Promise.resolve(answered).catch(() => undefined)
      })
      const last = events.at(-1)
      return {
        status: last?.event === 'error' ? last.data.status : 200,
        events,
        asks,
        end: last?.data ?? {}
      }
    } finally {
      answers.end()
    }
  }

  const tell = async (
    app: App,
    text: string,
    options: Parameters<typeof stream>[3] = {},
    body: Json = {}
  ): Promise<Told> =>
    await stream(
      app,
      '/me/tess/messages',
      { text, chat: true, ...body },
      options
    )

  const confirm = async (
    app: App,
    changes: TessChange[],
    options: Parameters<typeof stream>[3] = {},
    body: Json = {}
  ): Promise<Told> =>
    await stream(
      app,
      '/me/tess/changes/confirm',
      { changeIds: changes.map(change => change.id), chat: true, ...body },
      { changes, ...options }
    )

  /** The conversation as a reopened app reads it. */
  const reopened = async (app = ruth): Promise<TessMessage[]> => {
    const response = await fetch(`${workers[1]}/me/tess`, {
      headers: { authorization: `Bearer ${f().tokenOf(app.who)}` }
    })
    return asTessConversation(await response.json()).messages
  }
  const pending = async (app = ruth): Promise<TessChange[]> =>
    (await reopened(app)).flatMap(({ changes }) =>
      changes.filter(change => change.status === 'pending')
    )

  const reads = (): { name: string; input: unknown } => ({
    name: 'chat_read',
    input: { conversationId: members }
  })
  const change = (input: Json): { name: string; input: unknown } => ({
    name: 'chat_change',
    input: { conversationId: members, ...input }
  })

  /** Has Tess propose these, after a chat read when `after`, as cards. */
  async function propose(
    calls: Array<{ name: string; input: unknown }>,
    after = false
  ): Promise<TessChange[]> {
    model.reply(
      ...(after ? [callTools([reads()])] : []),
      callTools(calls),
      say('Hold Confirm.')
    )
    expect((await tell(ruth, 'Please do it')).status).equals(200)
    return await pending()
  }

  /** The other member's app, once it has read what is new in the chat. */
  async function seenByOther(): Promise<ConversationView> {
    const holder = {}
    try {
      return await other.engine.open(members, holder)
    } finally {
      other.engine.close(members, holder)
    }
  }
  const post = async (app: App, text: string): Promise<string> => {
    const holder = {}
    await app.engine.open(members, holder)
    try {
      const sent = await app.engine.sendText(members, text)
      return sent!.id
    } finally {
      app.engine.close(members, holder)
    }
  }

  /** The tables whose rows hold `marker`, as text or as bytes. */
  async function tablesWith(
    marker: string,
    tables = [
      'tess_messages',
      'tess_changes',
      'tess_chat_asks',
      'tess_conversations',
      'tess_attachments',
      'tess_usage_weeks',
      'audit_log'
    ]
  ): Promise<string[]> {
    const hex = Buffer.from(marker).toString('hex')
    const found: string[] = []
    for (const table of tables) {
      const { rows } = await sql`
        select 1 from ${sql.table(table)} t
        where strpos(t::text, ${marker}) > 0 or strpos(t::text, ${hex}) > 0
        limit 1`.execute(db())
      if (rows.length > 0) found.push(table)
    }
    return found
  }
  const inLog = (marker: string): boolean =>
    logged.some(line => line.includes(marker))

  const stored = async (): Promise<Array<{ role: string; content: Json[] }>> =>
    (
      await db()
        .selectFrom('tess_messages')
        .select(['role', 'content'])
        .where('user_id', '=', f().id('Hc'))
        .orderBy('id')
        .execute()
    ).map(row => ({ role: row.role, content: row.content as Json[] }))
  const blocks = async (type: string): Promise<Json[]> =>
    (await stored()).flatMap(({ content }) =>
      content.filter(block => block.type === type)
    )
  const rowOf = async (id: string): Promise<Json> =>
    await db()
      .selectFrom('tess_changes')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirstOrThrow()

  it('lists and reads a chat, and after Confirm sends, edits, deletes and reacts, which another member’s app decrypts', async () => {
    const mine = await post(ruth, 'Lineup is up')
    const wrong = await post(ruth, 'Wrong chat, sorry')
    const said = await post(other, 'Is practice on for tomorrow?')
    // What the app does when the chat's news reaches it.
    await ruth.engine.refresh()
    model.reply(
      callTools([{ name: 'chat_list', input: { query: 'hawks mem' } }]),
      callTools([reads()]),
      say('A parent asks whether practice is on.')
    )
    const turn = await tell(ruth, 'What is new in the members chat?')
    expect(turn.status).equals(200)
    expect(turn.asks.map(({ ask }) => ask.do)).deep.equals(['list', 'read'])
    const [, listed, read] = model.messageCalls()
    const listing = String(
      listed.messages.at(-1).content.find((b: Json) => b.tool_use_id != null)
        .content
    )
    expect(JSON.parse(listing)).deep.equals([
      { id: members, title: 'Hawks Members', kind: 'teamMembers', unread: 1 }
    ])
    const page = JSON.parse(read.messages.at(-1).content[0].content) as Json
    expect(page.title).equals('Hawks Members')
    expect(page.messages.map((each: Json) => [each.id, each.text])).deep.equals(
      [
        [mine, 'Lineup is up'],
        [wrong, 'Wrong chat, sorry'],
        [said, 'Is practice on for tomorrow?']
      ]
    )
    expect(page.messages[0].mine).equals(true)
    expect(page.messages[2].mine).equals(undefined)
    const step = turn.events.find(
      ({ event, data }) => event === 'step' && data.conversationId != null
    )
    expect(step?.data).deep.include({
      label: 'Reading a chat',
      conversationId: members
    })

    const changes = await propose([
      change({ action: 'send', text: 'Yes, at six.\nField two.' }),
      change({ action: 'edit', messageId: mine, text: 'The lineup is up' }),
      change({ action: 'delete', messageId: wrong }),
      change({ action: 'react', messageId: said, emoji: '👍' })
    ])
    expect(
      changes.map(({ summary, body, chat }) => [summary, body, chat])
    ).deep.equals([
      [
        'Send a chat message',
        { action: 'send' },
        {
          conversationId: members,
          action: 'send',
          text: 'Yes, at six.\nField two.'
        }
      ],
      [
        'Edit a chat message',
        { action: 'edit', messageId: mine },
        {
          conversationId: members,
          action: 'edit',
          messageId: mine,
          text: 'The lineup is up'
        }
      ],
      [
        'Delete a chat message',
        { action: 'delete', messageId: wrong },
        { conversationId: members, action: 'delete', messageId: wrong }
      ],
      [
        'React to a chat message',
        { action: 'react', messageId: said },
        {
          conversationId: members,
          action: 'react',
          messageId: said,
          text: '👍'
        }
      ]
    ])
    // Nothing is sent before Confirm.
    expect((await seenByOther()).messages.at(-1)?.body).equals(
      'Is practice on for tomorrow?'
    )

    model.reply(say('Done.'))
    const ran = await confirm(ruth, changes)
    expect(ran.end.changes.map((each: Json) => each.status)).deep.equals([
      'done',
      'done',
      'done',
      'done'
    ])
    expect(ran.asks.map(({ ask }) => ask)).deep.equals(
      changes.map(({ id }) => ({ do: 'change', changeId: id }))
    )
    const view = await seenByOther()
    expect(
      view.messages.map(({ id, body, status, edited }) =>
        id === said || id === mine || id === wrong
          ? [id, body, status, edited]
          : [body, status]
      )
    ).deep.equals([
      [mine, 'The lineup is up', 'ok', true],
      [wrong, '', 'removed', false],
      [said, 'Is practice on for tomorrow?', 'ok', false],
      ['Yes, at six.\nField two.', 'ok']
    ])
    expect(view.messages[2].reactions).deep.equals([
      { emoji: '👍', userIds: [f().id('Hc')], mine: false }
    ])

    // The app was asked; the API never was, and what Tess is told of it
    // names no word of any message.
    expect(looped.filter(each => each.includes('/chat/'))).deep.equals([])
    const notes = (await blocks('confirmation')).map(({ text }) => text)
    expect(notes).deep.equals(
      [
        'Send a chat message',
        'Edit a chat message',
        'Delete a chat message',
        'React to a chat message'
      ].map(
        summary =>
          `The user confirmed the change "${summary}" (POST /chat/conversations/${members}/messages); it was done.`
      )
    )
    for (const { id } of changes) {
      const row = await rowOf(id)
      expect(row.body).not.to.have.property('text')
      expect(row.result).deep.equals({ outcome: 'done' })
      expect(row.clears).equals(false)
    }
    expect(await tablesWith('at six')).deep.equals([])
    expect(await tablesWith('lineup is up')).deep.equals([])
    expect(
      await db().selectFrom('tess_chat_asks').select('id').execute()
    ).deep.equals([])
  })

  it('asks only the app that sent the message, and matches an answer that reached another worker', async () => {
    await f().signIn('HcTablet', 'Hc')
    const tablet = openApp('HcTablet', 'Hc', ruth.store)
    await post(other, 'See you at the park')
    let theirs: Promise<Told> | undefined
    model.reply(callTools([reads()]), say('They will be at the park.'))
    const answers = ruth.chats.stream(
      new TeamStationClient({
        baseUrl: workers[1],
        token: f().tokenOf('Hc')
      })
    )
    const turn = await tell(ruth, 'What did they say?', {
      onAsk: async ask => {
        // The person's other app, open on the same conversation meanwhile.
        theirs = tell(tablet, 'And here?')
        await theirs
        await answers.answer(ask)
      }
    })
    answers.end()
    expect(turn.asks.length).equals(1)
    const second = await theirs!
    expect([second.status, second.asks]).deep.equals([409, []])
    expect(JSON.stringify(model.messageCalls()[1].messages.at(-1))).includes(
      'See you at the park'
    )
  })

  it('keeps a reply that waits for the app on the model it started with, and asks the next question of the one set meanwhile', async () => {
    const slug = {
      key: 'models.tessSlug',
      value: JSON.stringify('claude-demo-1')
    }
    const answers = ruth.chats.stream(
      new TeamStationClient({
        baseUrl: workers[1],
        token: f().tokenOf('Hc')
      })
    )
    try {
      model.reply(callTools([reads()]), say('They are on their way.'))
      const turn = await tell(ruth, 'What did they say?', {
        onAsk: async ask => {
          await db().insertInto('system_settings').values(slug).execute()
          await answers.answer(ask)
        }
      })
      expect([turn.status, turn.asks.length]).deep.equals([200, 1])
      model.reply(say('You are welcome.'))
      expect((await tell(ruth, 'Thanks')).status).equals(200)
      expect(model.messageCalls().map(({ model: asked }) => asked)).deep.equals(
        [TEST_SETTINGS.model, TEST_SETTINGS.model, 'claude-demo-1']
      )
    } finally {
      answers.end()
      await db()
        .deleteFrom('system_settings')
        .where('key', '=', slug.key)
        .execute()
    }
  })

  it('takes one answer to an ask, from its own person and in its time: any other is 404', async () => {
    const answer = async (
      who: string,
      askId: string,
      body: Json = { outcome: 'failed' }
    ): Promise<number> =>
      (
        await fetch(`${workers[1]}/me/tess/chat-asks/${askId}/answer`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${f().tokenOf(who)}`,
            'content-type': 'application/json'
          },
          body: JSON.stringify(body)
        })
      ).status
    const statuses: number[] = []
    model.reply(callTools([reads()]), say('I could not read it.'))
    await tell(ruth, 'What did they say?', {
      onAsk: async ({ id }) => {
        statuses.push(await answer('A', id))
        statuses.push(await answer('Hc', id, { outcome: 'sent' }))
        statuses.push(
          await answer('Hc', id, { outcome: 'done', box: 'c2hvcnQ' })
        )
        statuses.push(await answer('Hc', id))
        statuses.push(await answer('Hc', id))
      }
    })
    expect(statuses).deep.equals([404, 400, 400, 204, 404])
    // The answer is not something the person did, so it leaves no audit row.
    expect(
      await db()
        .selectFrom('audit_log')
        .select('path')
        .where('path', 'like', '%chat-asks%')
        .execute()
    ).deep.equals([])

    const late = randomUUID()
    const next = randomUUID()
    await db()
      .insertInto('tess_chat_asks')
      .values(
        [late, next].map(id => ({
          id,
          user_id: f().id('Hc'),
          turn: randomUUID(),
          expires_at: new Date(Date.now() + (id === late ? -1000 : 30000))
        }))
      )
      .execute()
    expect(await answer('Hc', late)).equals(404)
    expect(await answer('Hc', randomUUID())).equals(404)
    expect(await answer('Hc', 'not-an-ask')).equals(404)
    // What a turn that died left behind goes with the minute's sweep.
    expect(await deletePastAsks(db())).equals(1)
    expect(await deletePastAsks(db())).equals(0)
    expect(
      (await db().selectFrom('tess_chat_asks').select('id').execute()).map(
        ({ id }) => id
      )
    ).deep.equals([next])
  })

  /** An app that never answers, for as long as a test wants to wait. */
  const silent = (over: Partial<ChatApp> = {}): ChatApp => ({
    turn: randomUUID(),
    send: () => {},
    closed: new AbortController().signal,
    stopped: new AbortController().signal,
    pollMs: 10,
    limitMs: 100,
    ...over
  })

  it('ends a read at once when the app closes, and says why when it never answers, is stopped or answers nonsense', async () => {
    const read = async (chat: ChatApp | undefined): Promise<Json> =>
      (
        await runTool(
          {
            db: db(),
            userId: f().id('Hc'),
            credentials: {},
            origin: workers[0],
            now: new Date(),
            proposals: { count: 0 },
            startedAt: new Date().toISOString(),
            chat
          },
          { type: 'tool_use', id: 'toolu_1', ...reads() }
        )
      ).result
    expect((await read(silent())).content).includes('no answer in time')
    for (const [end, says] of [
      ['closed', 'The app was closed before it answered'],
      ['stopped', 'the person stopped Tess first']
    ] as const) {
      const ends = new AbortController()
      const result = await read(
        silent({
          [end]: ends.signal,
          limitMs: 60000,
          pollMs: 60000,
          send: () => {
            setTimeout(() => {
              ends.abort()
            }, 5)
          }
        })
      )
      expect(result.is_error).equals(true)
      expect(result.content, end).includes(says)
    }
    // An answer nobody could have sealed for this ask is not read.
    for (const box of [Buffer.alloc(64, 7), null])
      expect(
        (
          await read(
            silent({
              limitMs: 60000,
              send: async ({ id }) => {
                await db()
                  .updateTable('tess_chat_asks')
                  .set({ outcome: 'done', box })
                  .where('id', '=', id)
                  .execute()
              }
            })
          )
        ).is_error
      ).equals(true)
    expect((await read(undefined)).content).equals(NEEDS_APP)
    expect(
      (await read(silent({ closed: AbortSignal.abort() }))).content
    ).equals(NEEDS_APP)
    expect(
      await db().selectFrom('tess_chat_asks').select('id').execute()
    ).deep.equals([])
  })

  it('ends the turn’s wait when the app that streams it goes', async () => {
    const leaving = new AbortController()
    model.reply(callTools([reads()]), say('I could not read it.'))
    const gone = tell(ruth, 'What did they say?', {
      signal: leaving.signal,
      onAsk: () => {
        leaving.abort()
      }
    }).catch(() => 'gone')
    expect(await gone).equals('gone')
    await eventually(
      'the turn ends without its app',
      async () => model.messageCalls().length,
      calls => calls === 2
    )
    expect(model.messageCalls()[1].messages.at(-1).content[0].content).includes(
      'The app was closed before it answered'
    )
    await eventually(
      'the turn lets go',
      async () => (await stored()).length,
      count => count === 4
    )
  })

  it('stops a send without an answer at unknown, and never sends it again', async () => {
    const id = await proposeChange(
      db(),
      f().id('Hc'),
      {
        kind: 'chat',
        method: 'POST',
        path: `/chat/conversations/${members}/messages`,
        body: { action: 'send', text: 'marker-unknown-send' },
        summary: 'Send a chat message'
      },
      new Date()
    )
    const asked: TessChatAsk[] = []
    const deps = {
      db: db(),
      origin: () => workers[0],
      chat: silent({
        send: ask => {
          asked.push(ask)
        }
      })
    }
    const ended = await runChange(deps, f().id('Hc'), {}, id)
    expect(ended.change.status).equals('unknown')
    expect(ended.change.chat).deep.equals({
      conversationId: members,
      action: 'send'
    })
    expect(ended.note).includes('may or may not have been sent')
    expect(asked.map(({ ask }) => ask)).deep.equals([
      { do: 'change', changeId: id }
    ])
    expect(await tablesWith('marker-unknown-send')).deep.equals([])
    let refused = ''
    try {
      await runChange(deps, f().id('Hc'), {}, id)
    } catch (error) {
      refused = String(error)
    }
    expect(refused).not.equals('')
    expect(asked.length).equals(1)
  })

  it('ends a change whose ask could not be stored as not sent, held alone or with others', async () => {
    const sends = async (count: number): Promise<string[]> =>
      await Promise.all(
        Array.from(
          { length: count },
          async (_, at) =>
            await proposeChange(
              db(),
              f().id('Hc'),
              {
                kind: 'chat',
                method: 'POST',
                path: `/chat/conversations/${members}/messages`,
                body: { action: 'send', text: 'Bring water' },
                summary: `Send message ${at + 1}`
              },
              new Date()
            )
        )
      )
    const asked: TessChatAsk[] = []
    const deps = (send?: ChatApp['send']): Parameters<typeof runChange>[0] => ({
      db: db(),
      origin: () => workers[0],
      chat: silent({
        send:
          send ??
          (ask => {
            asked.push(ask)
          })
      })
    })
    const status = async (id: string): Promise<unknown> =>
      (await rowOf(id)).status
    const words =
      'nothing was sent: something went wrong before the app was asked. You may propose it again.'
    const [alone, first, second, broken] = await sends(4)
    await sql`
      create function refuse_asks() returns trigger language plpgsql as
      $$ begin raise exception 'connection reset'; end $$`.execute(db())
    await sql`
      create trigger refuse_asks before insert on tess_chat_asks
      for each row execute function refuse_asks()`.execute(db())
    try {
      const { change: ended, note } = await runChange(
        deps(),
        f().id('Hc'),
        {},
        alone
      )
      expect(ended.status).equals('failed')
      expect(note).equals(
        `The user confirmed the change "Send message 1" (POST /chat/conversations/${members}/messages); ${words}`
      )
      expect(await status(alone)).equals('failed')
      const both = await runChanges(deps(), f().id('Hc'), {}, [first, second])
      expect(both.map(({ change }) => change.status)).deep.equals([
        'failed',
        'failed'
      ])
      expect(both[1].note).includes(words)
      expect(await status(second)).equals('failed')
      expect(asked).deep.equals([])
    } finally {
      await sql`drop trigger refuse_asks on tess_chat_asks`.execute(db())
      await sql`drop function refuse_asks()`.execute(db())
    }
    // Once the ask may have left, how it went is not known.
    const [{ change: maybe }] = await runChanges(
      deps(async () => {
        throw new Error('write after end')
      }),
      f().id('Hc'),
      {},
      [broken]
    )
    expect(maybe.status).equals('unknown')
    expect(await status(broken)).equals('unknown')
  })

  it('refuses her own stored call, whose words are not kept, when she repeats it', async () => {
    const mine = await post(ruth, 'Practice at six')
    for (const input of [
      { action: 'send', text: 'Bring water' },
      { action: 'edit', messageId: mine, text: 'Practice at seven' },
      { action: 'react', messageId: mine, emoji: '👍' }
    ]) {
      const [waiting] = await propose([change(input)])
      model.reply(say('It was not sent.'))
      // Another card's changes: the app does not know this one.
      const ran = await confirm(ruth, [waiting], { changes: [] })
      expect(ran.end.changes[0].status).equals('failed')
      // What the next turn is sent of that call.
      const kept = (model.messageCalls().at(-1) as Json).messages
        .flatMap((message: Json) =>
          Array.isArray(message.content) ? message.content : []
        )
        .filter((block: Json) => block.name === 'chat_change')
        .at(-1)
      expect(JSON.stringify(kept.input)).includes('[hidden]')
      model.reply(
        callTools([{ name: 'chat_change', input: kept.input }]),
        say('What should it say?')
      )
      const again = await tell(ruth, 'Try again')
      expect(again.status).equals(200)
      expect(await pending(), input.action).deep.equals([])
      const [refused] = (model.messageCalls().at(-1) as Json).messages.at(
        -1
      ).content
      expect(refused.is_error).equals(true)
      expect(refused.content).includes('Write them again')
    }
  })

  it('has a post whose answer was lost end as unknown, though it is in the chat', async () => {
    const changes = await propose([
      change({ action: 'send', text: 'Bring both jerseys' })
    ])
    model.reply(say('It may have been sent.'))
    ruth.client.loseNext = true
    const ran = await confirm(ruth, changes)
    expect(ran.end.changes[0].status).equals('unknown')
    expect(
      (await seenByOther()).messages.filter(
        ({ body }) => body === 'Bring both jerseys'
      ).length
    ).equals(1)
    // Her report on it asks for nothing, so nothing is sent again.
    expect(ran.asks.length).equals(1)
    expect(await tablesWith('both jerseys')).deep.equals([])
  })

  it('fails on a device without chat keys, sends the person to Chat devices, and enrols nothing', async () => {
    await f().signIn('HcLaptop', 'Hc')
    const laptop = openApp('HcLaptop', 'Hc')
    const changes = await propose([
      change({ action: 'send', text: 'marker-no-identity' })
    ])
    model.reply(say('Link this device first.'))
    const ran = await confirm(laptop, changes)
    expect(ran.end.changes[0].status).equals('failed')
    expect((await blocks('confirmation'))[0].text).includes('(/chat/devices)')
    expect(await tablesWith('marker-no-identity')).deep.equals([])
    model.reply(callTools([reads()]), say('This device cannot.'))
    await tell(laptop, 'What did they say?')
    expect(
      model.messageCalls().at(-1)!.messages.at(-1).content[0].content
    ).includes('(/chat/devices)')
    // The list needs no key.
    model.reply(
      callTools([{ name: 'chat_list', input: {} }]),
      say('There they are.')
    )
    await tell(laptop, 'Which chats do I have?')
    expect(
      model.messageCalls().at(-1)!.messages.at(-1).content[0].content
    ).includes('Hawks Members')
    expect(laptop.store.text).equals(undefined)
    expect(laptop.engine.status).equals('idle')
  })

  it('tells an app that says nothing of chat to update, and refuses its Confirm of a chat change whole', async () => {
    model.reply(
      callTools([
        { name: 'chat_list', input: {} },
        change({ action: 'send', text: 'Hi' })
      ]),
      say('Please update.')
    )
    const old = await tell(ruth, 'Read it to me', {}, { chat: undefined })
    expect(old.asks).deep.equals([])
    for (const result of model.messageCalls()[1].messages.at(-1).content)
      expect(result.content).equals(NEEDS_APP)
    expect(await pending()).deep.equals([])

    const changes = await propose([
      change({ action: 'send', text: 'On our way' }),
      {
        name: 'confirmChange',
        input: {
          method: 'PUT',
          path: '/teams/tem_1/echo',
          body: {},
          summary: 'Try it'
        }
      }
    ])
    expect(changes.length).equals(2)
    const refused = await confirm(ruth, changes, {}, { chat: undefined })
    expect([refused.status, refused.end.message]).deep.equals([
      409,
      CONFIRM_NEEDS_APP
    ])
    // One change on its own, as an app that does not stream confirms it.
    const alone = await fetch(
      `${workers[0]}/me/tess/changes/${changes[0].id}/confirm`,
      {
        method: 'POST',
        headers: { authorization: `Bearer ${f().tokenOf('Hc')}` }
      }
    )
    expect(alone.status).equals(409)
    expect((await pending()).map(({ id }) => id)).deep.equals(
      changes.map(({ id }) => id)
    )
    expect(looped).deep.equals([])
    // One held by the app that can is sent as usual.
    model.reply(say('Sent.'))
    expect(
      (await confirm(ruth, changes)).end.changes.map(
        (each: Json) => each.status
      )
    ).deep.equals(['done', 'failed'])
  })

  it('leaves a chat change waiting when the person stops the turn before it is asked', async () => {
    const [waiting] = await propose([
      change({ action: 'send', text: 'On our way' })
    ])
    let refused = ''
    try {
      await runChange(
        {
          db: db(),
          origin: () => workers[0],
          chat: silent({ stopped: AbortSignal.abort() })
        },
        f().id('Hc'),
        {},
        waiting.id
      )
    } catch (error) {
      refused = (error as Error).message
    }
    expect(refused).equals(STOPPED_BEFORE_SENT)
    expect((await rowOf(waiting.id)).body.text).equals('On our way')
    expect((await pending()).length).equals(1)
  })

  it('keeps nothing of a chat it only read, in any table, audit row or log line, and no key reaches the model', async () => {
    const marker = 'marker-only-read-Qx7'
    await post(other, `The gate code is ${marker}`)
    model.reply(
      {
        content: [
          { type: 'thinking', thinking: 'I will read it.', signature: 'sig-a' },
          { type: 'text', text: 'Let me look.' },
          { type: 'tool_use', id: 'toolu_read', ...reads() }
        ],
        stop_reason: 'tool_use'
      },
      {
        content: [
          {
            type: 'thinking',
            thinking: `It says ${marker}.`,
            signature: 'sig-b'
          },
          { type: 'redacted_thinking', data: `opaque ${marker}` },
          { type: 'text', text: `The code is ${marker}.` }
        ],
        stop_reason: 'end_turn'
      }
    )
    const turn = await tell(ruth, 'What is the gate code?')
    // The person was told, live, and the model read it.
    expect(
      turn.events
        .filter(({ event }) => event === 'text')
        .map(({ data }) => data.delta)
        .join('')
    ).includes(marker)
    expect(JSON.stringify(model.messageCalls()[1])).includes(marker)

    expect(await tablesWith(marker)).deep.equals([])
    expect(inLog(marker)).equals(false)
    expect(JSON.stringify(turn.end)).not.includes(marker)
    const messages = await stored()
    expect(messages.map(({ role, content }) => [role, content])).deep.equals([
      ['user', messages[0].content],
      [
        'assistant',
        [
          { type: 'thinking', thinking: 'I will read it.', signature: 'sig-a' },
          { type: 'text', text: 'Let me look.' },
          { type: 'tool_use', id: 'toolu_read', ...reads() }
        ]
      ],
      [
        'user',
        [
          {
            type: 'tool_result',
            tool_use_id: 'toolu_read',
            content: notStored(members)
          }
        ]
      ],
      ['assistant', [{ type: 'notKept' }]]
    ])
    const view = (await reopened()).at(-1)!
    expect([view.text, view.notKept, view.thinking]).deep.equals([
      'Let me look.',
      true,
      'I will read it.'
    ])
    expect(view.steps).deep.equals([
      { label: 'Reading a chat', status: 'done', conversationId: members }
    ])

    // The next turn is sent what was stored: every call with its result, the
    // one thinking block as it was received, and a note in place of the rest.
    model.reply(say('Ask me again.'))
    await tell(ruth, 'Thanks')
    const next = model.messageCalls().at(-1)!
    expectValidRequest(next.messages)
    expect(JSON.stringify(next)).not.includes(marker)
    expect(JSON.stringify(next)).includes('was not kept')
    expect(JSON.stringify(next)).includes('sig-a')
    expect(JSON.stringify(next)).not.includes('opaque')

    // Nothing of a device's keys is in anything the model was sent.
    const keys: string[] = []
    const collect = (value: unknown): void => {
      if (typeof value === 'string') {
        if (value.length >= 40) keys.push(value)
      } else if (value != null && typeof value === 'object')
        Object.values(value).forEach(collect)
    }
    collect(JSON.parse(ruth.store.text!))
    expect(keys.length).greaterThan(4)
    const sent = JSON.stringify(model.calls)
    for (const key of keys) expect(sent.includes(key)).equals(false)
  })

  it('holds a proposed message in its row’s one field, until it is done, failed or swept', async () => {
    const marker = 'marker-proposed-Zk2'
    /** Everywhere but the row's body, which the card is drawn from. */
    const elsewhere = async (): Promise<string[]> => {
      const { rows } = await sql`
        select 1 from tess_changes t
        where strpos((to_jsonb(t) - 'body')::text, ${marker}) > 0
          or strpos((coalesce(body, '{}') - 'text')::text, ${marker}) > 0`.execute(
        db()
      )
      return [
        ...(rows.length > 0 ? ['tess_changes'] : []),
        ...(await tablesWith(marker)).filter(each => each !== 'tess_changes')
      ]
    }
    for (const end of ['done', 'failed', 'swept'] as const) {
      const [waiting] = await propose([
        change({ action: 'send', text: `${marker} ${end}` })
      ])
      expect((await rowOf(waiting.id)).body).deep.equals({
        action: 'send',
        text: `${marker} ${end}`
      })
      expect(await elsewhere(), end).deep.equals([])
      const [asked] = (await blocks('tool_use')).slice(-1)
      expect(asked.input).deep.equals({
        conversationId: members,
        action: 'send',
        text: '[hidden]'
      })
      if (end === 'swept') {
        await db()
          .updateTable('tess_changes')
          .set({ expires_at: new Date(Date.now() - 1000) })
          .where('id', '=', waiting.id)
          .execute()
        expect(await clearPastChanges(db())).equals(1)
        expect((await rowOf(waiting.id)).status).equals('expired')
      } else {
        model.reply(say('Reported.'))
        const ran = await confirm(ruth, [waiting], {
          // Another card's changes: the app does not know this one.
          ...(end === 'failed' ? { changes: [] } : {})
        })
        expect(ran.end.changes[0].status).equals(end)
        expect(JSON.stringify(ran.end)).not.includes(marker)
      }
      expect(await tablesWith(marker), end).deep.equals([])
      expect((await rowOf(waiting.id)).body).deep.equals({ action: 'send' })
    }
    expect(inLog(marker)).equals(false)
  })

  it('drops the body and the answer of any change proposed after a chat read, once it ends', async () => {
    const marker = 'marker-notes-Lp4'
    await post(other, `Meet by the ${marker} gate`)
    const event = await fetch(`${workers[0]}/events`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${f().tokenOf('Hc')}`,
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        teamId: f().seed.teams.hawks,
        eventType: 'other',
        title: 'Team dinner',
        startAt: '2027-05-01T18:00:00Z',
        timezone: 'UTC',
        idempotencyKey: 'team-dinner-1'
      })
    })
    expect(event.status).equals(201)
    const { id: eventId } = (await event.json()) as { id: string }
    const notes = `Meet by the ${marker} gate`
    const edit = (path: string): { name: string; input: unknown } => ({
      name: 'confirmChange',
      input: {
        method: 'PUT',
        path,
        body: { notes },
        summary: 'Say where to meet in the dinner’s notes'
      }
    })
    for (const [end, path, status] of [
      ['done', `/events/${eventId}/info`, 'answered 200'],
      ['failed', '/teams/tem_1/echo', 'answered 409'],
      ['unknown', '/teams/tem_silent/echo', 'may or may not have happened'],
      ['swept', '/teams/tem_1/echo', '']
    ] as const) {
      await db().deleteFrom('audit_log').execute()
      const [waiting] = await propose([edit(path)], true)
      expect(waiting.body).deep.equals({ notes })
      expect(waiting.notKept).equals(undefined)
      const { rows } = await sql`
        select 1 from tess_changes t
        where strpos((to_jsonb(t) - 'body')::text, ${marker}) > 0`.execute(db())
      expect(rows).deep.equals([])
      expect(await tablesWith(marker), end).deep.equals(['tess_changes'])
      if (end === 'swept') {
        await db()
          .updateTable('tess_changes')
          .set({ expires_at: new Date(Date.now() - 1000) })
          .where('id', '=', waiting.id)
          .execute()
        expect(await clearPastChanges(db())).equals(1)
      } else {
        model.reply(say('Reported.'))
        const ran = await confirm(ruth, [waiting])
        expect(ran.end.changes[0]).deep.include({ status: end, notKept: true })
        expect(ran.end.changes[0].body).equals(null)
        const note = (await blocks('confirmation')).at(-1)!.text as string
        expect(note).includes('the change "Say where to meet')
        expect(note).includes(status)
        expect(note).not.includes(path)
      }
      // The route's own audit row holds what the person confirmed, as if they
      // had typed it; nothing of Tess's does.
      expect(
        (await tablesWith(marker)).filter(each => each !== 'audit_log'),
        end
      ).deep.equals([])
      expect((await rowOf(waiting.id)).result).equals(null)
    }
    const info = (await (
      await fetch(`${workers[0]}/events/${eventId}/info`, {
        headers: { authorization: `Bearer ${f().tokenOf('Hc')}` }
      })
    ).json()) as Json
    expect(info.notes).equals(notes)
    expect(inLog(marker)).equals(false)
    expect(
      (await reopened()).flatMap(({ changes }) => changes)[0]
    ).deep.include({ notKept: true, body: null })
  })

  it('gives a later tool’s whole answer to that turn alone, and stores its name and status', async () => {
    const marker = 'marker-graphql-Vb9'
    await post(other, `Ask about ${marker}`)
    model.reply(
      callTools([reads()]),
      callTools([
        {
          name: 'graphql_query',
          input: {
            query:
              'query ($year: Int) { player(id: "usr_1") { stats(year: $year) { __typename } } }',
            variables: { year: marker }
          }
        },
        { name: 'source_search', input: { text: marker } },
        { name: 'api_get', input: { path: `/teams?q=${marker}` } }
      ]),
      async () => {
        // While the turn still runs, too.
        expect(await tablesWith(marker)).deep.equals([])
        return say(`I asked about ${marker}.`)
      }
    )
    await tell(ruth, 'Look into what they said')
    const results = model.messageCalls()[2].messages.at(-1).content as Json[]
    expect(results[0].content).includes(marker)
    expect(results[0].is_error).equals(true)
    expect(await tablesWith(marker)).deep.equals([])
    expect(inLog(marker)).equals(false)
    const kept = (await blocks('tool_result')).slice(-3)
    expect(
      kept.map(({ content, is_error: failed }) => [content, failed])
    ).deep.equals([
      [`graphql_query: ${/^HTTP \d+/.exec(results[0].content)![0]}`, true],
      ['source_search', true],
      ['api_get: HTTP 404', true]
    ])
    expect(
      (await blocks('tool_use')).slice(-3).map(({ input }) => input)
    ).deep.equals([{}, {}, {}])
    // A step of a cut input has its tool's general words.
    expect(
      (await reopened()).at(-1)!.steps!.map(({ label }) => label)
    ).deep.equals([
      'Reading a chat',
      'Querying TeamStation',
      'Searching TeamStation source',
      'Reading the API'
    ])
  })

  it('keeps the whole of a turn for itself when the conversation is compacted in the middle of it', async () => {
    const marker = 'marker-compacted-Hn3'
    await post(other, `The bus leaves at ${marker}`)
    for (const text of ['One', 'Two', 'Three', 'Four']) {
      model.reply(say(`Answer ${text}`))
      await tell(ruth, text)
    }
    let summary: Json | undefined
    model.reply(
      callTools([reads()]),
      TOO_LONG,
      body => {
        summary = body
        return say('They counted to four.')
      },
      say(`It leaves at ${marker}.`)
    )
    expect((await tell(ruth, 'When does the bus leave?')).status).equals(200)
    expect(JSON.stringify(summary)).not.includes(marker)
    const last = model.messageCalls().at(-1)!
    expectValidRequest(last.messages)
    expect(JSON.stringify(last)).includes('They counted to four.')
    expect(JSON.stringify(last)).includes(marker)
    expect(await tablesWith(marker)).deep.equals([])
  })

  it('refuses a summary, a detail or a path that repeats eight words of a message it read, and takes seven', async () => {
    await post(other, 'Please park behind the old barn, not on the grass')
    await post(other, '6 PM')
    const edit = (over: Json): { name: string; input: unknown } => ({
      name: 'confirmChange',
      input: {
        method: 'PUT',
        path: '/teams/tem_1/echo',
        body: { where: 'x' },
        summary: 'Say where to park',
        ...over
      }
    })
    const eight = 'PLEASE park; behind the OLD barn: not on'
    model.reply(
      callTools([reads()]),
      callTools([
        edit({ summary: `Note: ${eight}.` }),
        edit({ details: { Where: eight } }),
        edit({ details: { [eight]: 'Yes' } }),
        edit({
          path: `/teams/tem_1/echo?note=${encodeURIComponent(eight)}`
        }),
        // A stray % keeps none of it from being read.
        edit({
          path: `/teams/tem_1/echo?of=100%&note=${encodeURIComponent(eight)}`
        }),
        edit({ summary: 'Please park behind the old barn, not' }),
        edit({ details: { Time: '6 PM' } }),
        edit({ body: { notes: eight } })
      ]),
      say('Hold Confirm.')
    )
    await tell(ruth, 'Put that in')
    const results = model.messageCalls()[2].messages.at(-1).content as Json[]
    expect(
      results.map(({ content }) => content === REPEATS_MESSAGE)
    ).deep.equals([true, true, true, true, true, false, false, false])
    const waiting = await pending()
    expect(waiting.map(({ summary }) => summary)).deep.equals([
      'Please park behind the old barn, not',
      'Say where to park',
      'Say where to park'
    ])
    model.reply(say('Reported.'))
    await confirm(ruth, waiting)
    expect((await rowOf(waiting[1].id)).details).deep.equals([
      { label: 'Time', value: '6 PM' }
    ])
  })

  it('stores each thinking block of a turn that read no chat exactly as it was received', async () => {
    const thought = [
      { type: 'thinking', thinking: 'They greet me.', signature: 'sig-c' },
      { type: 'redacted_thinking', data: 'opaque-c' }
    ]
    model.reply({
      content: [...thought, { type: 'text', text: 'Hello.' }],
      stop_reason: 'end_turn'
    })
    await tell(ruth, 'Hi')
    expect((await stored())[1].content).deep.equals([
      ...thought,
      { type: 'text', text: 'Hello.' }
    ])
  })

  it('refuses the model’s own mistakes with a chat tool, and asks the app nothing', async () => {
    model.reply(
      callTools([
        { name: 'chat_list', input: { query: 4 } },
        { name: 'chat_read', input: { conversationId: 'the members chat' } },
        change({ action: 'send' }),
        change({ action: 'send', text: 'x'.repeat(200_000) }),
        change({ action: 'edit', text: 'No message' }),
        change({ action: 'react', messageId: 'not-an-id', emoji: '👍' }),
        change({ action: 'shout', text: 'Hey' })
      ]),
      say('Sorry.')
    )
    const turn = await tell(ruth, 'Do something')
    expect(turn.asks).deep.equals([])
    for (const result of model.messageCalls()[1].messages.at(-1).content)
      expect(result.is_error, result.content).equals(true)
    expect(await pending()).deep.equals([])
  })

  it('says how many chats there are when it lists only some, and that an answer of another shape could not be read', async () => {
    const run = async (answer: unknown, name = 'chat_list'): Promise<Json> =>
      (
        await runTool(
          {
            db: db(),
            userId: f().id('Hc'),
            credentials: {},
            origin: workers[0],
            now: new Date(),
            proposals: { count: 0 },
            startedAt: new Date().toISOString(),
            chat: silent({
              limitMs: 60000,
              send: async ({ id, publicKey }) => {
                await answerAsk(
                  db(),
                  f().id('Hc'),
                  id,
                  'done',
                  sealTessChatAnswer(
                    unb64(publicKey),
                    id,
                    asUserId(f().id('Hc')),
                    answer as TessChatList
                  )
                )
              }
            })
          },
          {
            type: 'tool_use',
            id: 'toolu_1',
            name,
            input: { conversationId: members }
          }
        )
      ).result
    const chats = Array.from({ length: TESS_CHAT_LIST + 1 }, (_, at) => ({
      id: `cnv_${at}`,
      title: `Demo chat ${at}`,
      kind: 'dm',
      unread: 0
    }))
    const { content } = await run({ chats, total: 250 })
    const [list, note] = String(content).split('\n')
    expect(JSON.parse(list)).deep.equals(chats.slice(0, TESS_CHAT_LIST))
    expect(note).includes(`${TESS_CHAT_LIST} with the newest messages of 250`)
    for (const name of ['chat_list', 'chat_read']) {
      const unread = await run({ words: 'marker-shape' }, name)
      expect(unread.is_error).equals(true)
      expect(unread.content).not.includes('marker-shape')
    }
  })

  it('refuses an API key every chat route and the answer route', async () => {
    const secret = `${USER_API_KEY_PREFIX}${'0'.repeat(32)}`
    await db()
      .insertInto('user_api_keys')
      .values({
        id: makeId('userApiKey'),
        user_id: f().id('Hc'),
        name: 'Every permission',
        token_hash: hashToken(secret),
        secret_sealed: '',
        permissions: API_KEY_AREAS.flatMap(area => [
          `${area}:read`,
          `${area}:write`
        ])
      })
      .execute()
    const routes = [...new Set(apiRoutes())].filter(
      route => route.includes(' /chat/') || route.includes('/chat-asks/')
    )
    expect(routes.length).greaterThan(30)
    for (const route of routes) {
      const [method, path] = route.split(' ')
      const answer = await fetch(
        `${workers[0]}${path.replace(/\{[^}]+\}/g, 'x')}`,
        { method, headers: { authorization: `Bearer ${secret}` } }
      )
      expect(answer.status, route).equals(403)
    }
  })
})
