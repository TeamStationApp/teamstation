import { expect } from 'chai'
import { describe, it } from 'mocha'

import { TESS_HIDDEN } from '../../common/api'
import { newBoxKeyPair } from '../../common/chatCrypto/keys'
import { newMessageId } from '../../common/chatCrypto/messageIds'
import {
  asTessChatPage,
  newestThatFit,
  openTessChatAnswer,
  sealTessChatAnswer,
  TESS_CHAT_CHARS,
  TESS_CHAT_PAGE,
  type TessChatMessage,
  type TessChatPage
} from '../../common/tessChatAnswer'
import { userIdOfGumbo } from '../../common/userId'
import { storedResult, unquoted } from './agent'
import {
  type AskOutcome,
  canAsk,
  type ChatApp,
  chatChangeEnd,
  unreadReason
} from './chatAsks'
import {
  CHAT_TOOLS,
  ChatRead,
  chatRead,
  idsOf,
  isChatTool,
  REPEATED_WORDS,
  runChatTool
} from './chatTools'
import { viewMessages } from './conversation'
import type { ContentBlock, ToolUseBlock } from './messagesApi'
import { NO_SUCH_TOOL, stepLabel } from './stepLabels'

const RUTH = userIdOfGumbo(101)
const GEHRIG = userIdOfGumbo(102)
const ASK = '00000000-0000-4000-8000-000000000001'
const CHAT = 'cnv_AAAAAAAAAAAAAAAA'
const MESSAGE = newMessageId()

const message = (text: string, id = MESSAGE): TessChatMessage => ({
  id,
  from: 'L. Gehrig',
  at: '2027-04-10T12:00:00.000Z',
  text
})
const page = (...messages: TessChatMessage[]): TessChatPage => ({
  title: 'Demo Hawks Members',
  messages,
  earlier: false
})

describe('what Tess asks the app of the person’s chats', function () {
  it('opens an answer only with its own ask’s key, id and person', function () {
    const key = newBoxKeyPair()
    const answer = page(message('Practice moved to six'))
    const box = sealTessChatAnswer(key.publicKey, ASK, RUTH, answer)
    expect(
      asTessChatPage(openTessChatAnswer(key.secretKey, ASK, RUTH, box))
        .messages[0].text
    ).equals('Practice moved to six')
    // Nothing of it can be read in the box itself.
    expect(Buffer.from(box).toString('utf8')).not.includes('Practice')
    const other = '00000000-0000-4000-8000-000000000002'
    for (const open of [
      () => openTessChatAnswer(newBoxKeyPair().secretKey, ASK, RUTH, box),
      () => openTessChatAnswer(key.secretKey, other, RUTH, box),
      () => openTessChatAnswer(key.secretKey, ASK, GEHRIG, box),
      () =>
        openTessChatAnswer(
          key.secretKey,
          ASK,
          RUTH,
          box.map((byte, at) => (at === box.length - 1 ? byte ^ 1 : byte))
        )
    ])
      expect(open).to.throw()
  })

  it('drops an attachment’s key and anything else an answer should not hold', function () {
    const read = asTessChatPage({
      title: 'Demo Hawks Members',
      messages: [
        {
          ...message('The lineup'),
          attachments: [
            {
              name: 'lineup.png',
              type: 'image/png',
              key: 'attachment-key-marker',
              id: 'cat_1'
            }
          ],
          epochKey: 'epoch-key-marker'
        }
      ]
    })
    expect(JSON.stringify(read)).not.includes('marker')
    expect(read.messages[0].attachments).deep.equals([
      { name: 'lineup.png', type: 'image/png' }
    ])
    expect(read.earlier).equals(false)
  })

  it('keeps the newest messages, at most a page of them and of so many characters', function () {
    const all = Array.from({ length: TESS_CHAT_PAGE + 5 }, (_, at) =>
      message(`m${at}`)
    )
    const kept = newestThatFit(all)
    expect(kept.length).equals(TESS_CHAT_PAGE)
    expect(kept[0].text).equals('m5')
    expect(kept.at(-1)?.text).equals(`m${TESS_CHAT_PAGE + 4}`)
    const long = newestThatFit([
      message('oldest'),
      message('a'.repeat(TESS_CHAT_CHARS / 2)),
      message('b'.repeat(TESS_CHAT_CHARS / 2)),
      message('newest')
    ])
    expect(long.map(each => each.text[0])).deep.equals(['b', 'n'])
    expect(JSON.stringify(long).length).lessThan(TESS_CHAT_CHARS + 1)
    expect(newestThatFit([message('c'.repeat(TESS_CHAT_CHARS))])).deep.equals(
      []
    )
  })

  it('makes of every outcome what a change came to, and says why a read has nothing', function () {
    const ends: Record<AskOutcome, string> = {
      done: 'done',
      unknown: 'unknown',
      closed: 'unknown',
      stopped: 'unknown',
      silent: 'unknown',
      noIdentity: 'failed',
      opening: 'failed',
      locked: 'failed',
      tooYoung: 'failed',
      notFound: 'failed',
      noMessage: 'failed',
      notTheirs: 'failed',
      readOnly: 'failed',
      refused: 'failed',
      failed: 'failed'
    }
    for (const [outcome, status] of Object.entries(ends)) {
      const end = chatChangeEnd(outcome as AskOutcome)
      expect(end.status, outcome).equals(status)
      expect(unreadReason(outcome as AskOutcome), outcome).match(/\.$/)
      if (status === 'unknown')
        expect(end.words, outcome).includes('may or may not have been sent')
      if (status === 'failed')
        expect(end.words, outcome).includes('nothing was sent')
    }
    expect(chatChangeEnd('noIdentity').words).includes('(/chat/devices)')
    expect(unreadReason('noIdentity')).includes('(/chat/devices)')
    expect(unreadReason('closed')).includes('app was closed')
  })

  it('asks only an app whose stream is open', function () {
    const closed = new AbortController()
    const app: ChatApp = {
      turn: ASK,
      send: () => {},
      closed: closed.signal,
      stopped: new AbortController().signal
    }
    expect(canAsk(undefined)).equals(false)
    expect(canAsk(app)).equals(true)
    closed.abort()
    expect(canAsk(app)).equals(false)
  })

  it('proposes no chat change in the mark her own words are kept as', async function () {
    const context: Parameters<typeof runChatTool>[0] = {
      // Proposing one asks the app nothing, so nothing here reads it.
      db: null as never,
      userId: RUTH,
      chat: {
        turn: ASK,
        send: () => {},
        closed: new AbortController().signal,
        stopped: new AbortController().signal
      },
      read: new ChatRead()
    }
    const run = async (input: object): ReturnType<typeof runChatTool> =>
      await runChatTool(context, {
        type: 'tool_use',
        id: 'toolu_1',
        name: 'chat_change',
        input: { conversationId: CHAT, ...input }
      })
    for (const input of [
      { action: 'send', text: TESS_HIDDEN },
      { action: 'send', text: ` ${TESS_HIDDEN}\n` },
      { action: 'edit', messageId: MESSAGE, text: TESS_HIDDEN },
      { action: 'react', messageId: MESSAGE, emoji: TESS_HIDDEN },
      { action: 'react', messageId: MESSAGE, text: TESS_HIDDEN }
    ]) {
      const ran = await run(input)
      expect(ran, JSON.stringify(input)).deep.include({ failed: true })
      expect((ran as { text: string }).text).includes('Write them again')
    }
    // Words around it are a message, and a delete has none to lose.
    const text = `The code was ${TESS_HIDDEN}`
    for (const [input, body] of [
      [
        { action: 'send', text },
        { action: 'send', text }
      ],
      [
        { action: 'delete', messageId: MESSAGE, text: TESS_HIDDEN },
        { action: 'delete', messageId: MESSAGE }
      ]
    ])
      expect(
        ((await run(input)) as { change: { body: unknown } }).change.body
      ).deep.equals(body)
  })
})

describe('what is kept once Tess has read a chat', function () {
  const call = (name: string, input: unknown): ToolUseBlock => ({
    type: 'tool_use',
    id: 'toolu_1',
    name,
    input
  })

  it('stores a mark for her words, no thinking block, and of a tool’s input its ids and action', function () {
    const wrote: ContentBlock[] = [
      { type: 'thinking', thinking: 'He said six', signature: 'sig' },
      { type: 'redacted_thinking', data: 'opaque' },
      { type: 'text', text: 'He said six.' },
      { type: 'text', text: 'At field two.' },
      call('chat_change', {
        conversationId: CHAT,
        messageId: MESSAGE,
        action: 'edit',
        text: 'He said six'
      })
    ]
    expect(unquoted(wrote)).deep.equals([
      { type: 'notKept' },
      call('chat_change', {
        conversationId: CHAT,
        messageId: MESSAGE,
        action: 'edit'
      })
    ])
    // Words that are only white space leave no mark.
    expect(
      unquoted([{ type: 'text', text: ' \n' }, call('api_get', { path: '/x' })])
    ).deep.equals([call('api_get', {})])
  })

  it('shows a reply of which nothing was kept but the mark, and leaves out one with nothing at all', function () {
    const createdAt = new Date('2027-04-10T12:00:00.000Z')
    const shown = [
      [{ type: 'notKept' as const }],
      [{ type: 'stopped' as const }],
      []
    ]
      .flatMap((content, at) =>
        viewMessages(
          [{ id: at + 1, role: 'assistant', content, createdAt }],
          new Map(),
          new Map()
        )
      )
      .map(({ id, text, notKept, stopped }) => ({ id, text, notKept, stopped }))
    expect(shown).deep.equals([
      { id: '1', text: '', notKept: true, stopped: undefined },
      { id: '2', text: '', notKept: undefined, stopped: true }
    ])
  })

  it('keeps an id or an action only when it is one', function () {
    expect(
      idsOf({
        conversationId: 'cnv_he said practice is at six',
        messageId: 'He said practice is at six',
        action: 'He said six',
        path: '/teams?q=six'
      })
    ).deep.equals({})
    expect(idsOf(null)).deep.equals({})
    expect(idsOf('six')).deep.equals({})
    expect(chatRead(call('chat_read', { conversationId: CHAT }))).equals(CHAT)
    expect(chatRead(call('chat_read', { conversationId: 'six' }))).equals(
      undefined
    )
    expect(chatRead(call('chat_read', null))).equals(undefined)
    expect(chatRead(call('chat_list', { conversationId: CHAT }))).equals(
      undefined
    )
  })

  it('stores a later tool’s result as its name and HTTP status, failed or not', function () {
    const result = {
      type: 'tool_result' as const,
      tool_use_id: 'toolu_1',
      content: 'HTTP 400\nHe said six'
    }
    const asked = call('graphql_query', {})
    expect(
      storedResult(
        asked,
        { ...result, is_error: true },
        {
          status: 400,
          quotes: true
        }
      )
    ).deep.equals({
      ...result,
      is_error: true,
      content: 'graphql_query: HTTP 400'
    })
    expect(storedResult(asked, result, { quotes: true })).deep.equals({
      ...result,
      content: 'graphql_query'
    })
    expect(storedResult(asked, result, { quotes: false })).equals(result)
    expect(
      storedResult(asked, result, { stored: '(not kept)', quotes: false })
        .content
    ).equals('(not kept)')
  })

  it('gives the step of a cut input its tool’s general words, and each chat tool its own', function () {
    expect(stepLabel(call('api_get', idsOf({ path: '/teams' })))).equals(
      'Reading the API'
    )
    expect(
      stepLabel(call('confirmChange', idsOf({ path: '/me/api-keys' })))
    ).equals('Preparing a change for you to confirm')
    const labels = CHAT_TOOLS.map(({ name }) => stepLabel(call(name, {})))
    expect(labels).deep.equals([
      'Reading your list of chats',
      'Reading a chat',
      'Preparing a change for you to confirm'
    ])
    expect(labels).not.includes(NO_SUCH_TOOL)
    expect(isChatTool('chat_send')).equals(false)
  })

  it('finds eight words of a message in a row, whatever their case and punctuation, and not seven', function () {
    const read = new ChatRead()
    expect(read.used).equals(false)
    expect(read.repeats('one two three four five six seven eight')).equals(
      false
    )
    read.add(
      page(
        {
          ...message(
            'Please don’t park on Elm Street, the city tows there.\nBring water!'
          ),
          attachments: [
            {
              name: 'the full plan for our spring picnic at the lake.pdf',
              type: 'application/pdf'
            }
          ]
        },
        message('6 PM', newMessageId())
      )
    )
    expect(read.used).equals(true)
    expect(REPEATED_WORDS).equals(8)
    for (const said of [
      "PLEASE DON'T PARK ON ELM STREET THE CITY",
      'Tell them: park; on -- elm street "the city tows there" ok',
      'on Elm Street the city tows there. Bring',
      'The Full Plan For Our Spring Picnic, at noon'
    ])
      expect(read.repeats(said), said).equals(true)
    for (const said of [
      'Please don’t park on Elm Street, the',
      '6 PM',
      'elm park street city the water bring there tows',
      ''
    ])
      expect(read.repeats(said), said).equals(false)
    // A turn that read a chat with nothing in it has read one all the same.
    const empty = new ChatRead()
    empty.add(page())
    expect(empty.used).equals(true)
  })
})
