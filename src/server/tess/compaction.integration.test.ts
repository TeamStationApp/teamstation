import { expect } from 'chai'
import { after, before, beforeEach, describe, it } from 'mocha'

import { asTessConversation } from '../../common/api'
import {
  callTools,
  expectValidRequest,
  type Reply,
  say,
  type TessWorld,
  tessWorld,
  TEST_SETTINGS,
  TOO_LONG
} from '../../test/tessFakes'
import { runTurn } from './agent'
import {
  attachmentBlock,
  pruneAttachments,
  storeAttachment
} from './attachments'
import {
  CHARS_PER_TOKEN,
  compact,
  contextLimits,
  DESCRIBE_SYSTEM,
  MISSING_NOTE,
  responseText,
  SUMMARY_SYSTEM,
  transcriptOf
} from './compaction'
import {
  attachmentIdsOf,
  attachmentInfoById,
  attachmentsById,
  loadConversation,
  type StoredMessage,
  viewMessages
} from './conversation'
import { countTokens } from './messagesApi'

const { compactAbove, inputCeiling } = contextLimits(
  TEST_SETTINGS.contextTokens
)

type Block = Record<string, any>

const PNG = Buffer.concat([
  Buffer.from('89504e470d0a1a0a', 'hex'),
  Buffer.from('pixels')
]).toString('base64')

/** A description, naming the attachment it describes. */
const description: Reply = body =>
  say(
    `Described ${String(
      /attachment (\S+) for/.exec(body.messages[0].content[1].text)?.[1]
    )}`
  )

/**
 * Compaction keeps the conversation under the window: above 150,000 tokens
 * attachments become descriptions and everything before the last three turns
 * becomes the summary; a request is never sent above 200,000.
 */
describe("Tess's compaction", function () {
  this.timeout(60000)
  let w: TessWorld

  before(async () => {
    w = await tessWorld()
  })
  after(async () => {
    await w?.close()
  })
  beforeEach(async () => {
    for (const table of [
      'tess_messages',
      'tess_attachments',
      'tess_conversations',
      'tess_changes'
    ] as const)
      await w.h.db.deleteFrom(table).execute()
    expect(w.model.pending()).equals(0)
    w.model.reset()
  })

  const userId = (): string => w.userId(101)
  const attach = async (
    name: string,
    mediaType: string,
    data: string
  ): Promise<string> =>
    (await storeAttachment(w.h.db, userId(), { name, mediaType, data })).id
  const turn = async (
    text: string,
    reply: Reply = say(`About ${text}`),
    attachmentIds: string[] = []
  ): Promise<void> => {
    w.model.reply(reply)
    await runTurn(w.deps(), w.user(101), { text, attachmentIds })
  }
  const systemOf = (body: Block): string => body.system[0].text

  it('compacts above 150,000: describes attachments, summarizes all but the last 3 turns, and sends the summary first', async () => {
    await turn('first', say('About first'), [
      await attach('old.csv', 'text/csv', Buffer.from('a,b').toString('base64'))
    ])
    await turn('second')
    await turn('third')
    w.model.reply(
      say('About fourth', { input_tokens: compactAbove + 1 }),
      description,
      say('They asked about first, second and third.')
    )
    w.model.count(40000)
    await runTurn(w.deps(), w.user(101), { text: 'fourth' })

    const bodies = w.model.calls.slice(-4)
    expect(bodies.map(call => call.path)).deep.equals([
      '/messages',
      '/messages',
      '/messages',
      '/messages/count_tokens'
    ])
    // The description and the summary are plain requests.
    for (const body of [bodies[1].body, bodies[2].body]) {
      expect(body.tools).equals(undefined)
      expect(body.tool_choice).equals(undefined)
    }
    expect(systemOf(bodies[1].body)).equals(DESCRIBE_SYSTEM)
    expect(systemOf(bodies[2].body)).equals(SUMMARY_SYSTEM)
    const transcript = bodies[2].body.messages[0].content[0].text as string
    expect(transcript).includes('Person: first')
    expect(transcript).includes('Person attached old.csv: Described old.csv')
    expect(transcript).not.includes('second')

    const conversation = await loadConversation(w.h.db, userId())
    expect(conversation.summary).equals(
      'They asked about first, second and third.'
    )
    expect(conversation.contextTokens).equals(40000)
    expect(
      conversation.messages
        .filter(message => message.role === 'user')
        .map(message => (message.content[0] as Block).text)
    ).deep.equals(['second', 'third', 'fourth'])
    const row = await w.h.db
      .selectFrom('tess_attachments')
      .selectAll()
      .executeTakeFirstOrThrow()
    expect(row.data).equals(null)
    expect(row.description).equals('Described old.csv')

    await turn('fifth')
    const next = w.model.messageCalls().at(-1) as Block
    expect(next.messages[0].content[0].text).equals(
      'A summary of our conversation before the messages that follow:\nThey asked about first, second and third.'
    )
    expect(next.messages[1].role).equals('assistant')
    expect(next.messages[2].content[0].text).equals('second')
    expectValidRequest(next.messages)
  })

  it('sends a kept picture and CSV as two described text blocks, with no image and no empty block', async () => {
    await turn('look', say('Looked'), [
      await attach('field.png', 'image/png', PNG),
      await attach(
        'runs.csv',
        'text/csv',
        Buffer.from('1,4').toString('base64')
      )
    ])
    w.model.reply(description, description)
    await compact(w.deps(), userId(), async () => 1000)
    await turn('again')
    const content = (w.model.messageCalls().at(-1) as Block).messages[0]
      .content as Block[]
    // The text, the two descriptions, and when it was sent.
    expect(content.map(block => block.type)).deep.equals([
      'text',
      'text',
      'text',
      'text'
    ])
    expect(content[3].text).match(/^\(Sent /)
    expect(
      content
        .slice(1, 3)
        .map(block => block.text as string)
        .sort((a, b) => a.localeCompare(b))
    ).deep.equals([
      'Attachment field.png (described): Described field.png',
      'Attachment runs.csv (described): Described runs.csv'
    ])
    expect(content.every(block => block.text.trim() !== '')).equals(true)
    const shown = asTessConversation(
      await (await w.h.request('GET', '/me/tess')).json()
    ).messages[0].attachments
    expect(shown.map(attachment => attachment.described)).deep.equals([
      true,
      true
    ])
  })

  it('continues a paged registration after the attachment turn is summarized', async () => {
    const id = await attach(
      'registration.tsv',
      'text/tab-separated-values',
      Buffer.from('Given\tBib\nBabe\t1\nHank\t2').toString('base64')
    )
    const readPage = (offset: number): Reply =>
      callTools([
        {
          name: 'read_registration_rows',
          input: { attachmentId: id, offset, limit: 1 }
        }
      ])
    w.model.reply(readPage(0), say('Review the first registration.'))
    await runTurn(w.deps(), w.user(101), {
      text: 'Read the first registration.',
      attachmentIds: [id]
    })
    await turn('second')
    await turn('third')
    await turn('fourth')
    w.model.reply(say('One registration was reviewed.'))
    await compact(w.deps(), userId(), async () => 1000)
    await w.h.db
      .updateTable('tess_attachments')
      .set({ created_at: new Date(0) })
      .where('id', '=', id)
      .execute()
    await pruneAttachments(w.h.db, userId())
    w.model.reply(
      body => {
        expect(body.messages[0].content[0].text).includes(
          id + ': continue read_registration_rows at offset 1'
        )
        return readPage(1)
      },
      body => {
        const last = body.messages
          .at(-1)
          .content.find((b: Block) => b.type === 'tool_result')
        expect(JSON.parse(last.content)).includes({ nextOffset: null })
        expect(JSON.parse(last.content).rows[0].cells).deep.eq(['Hank', '2'])
        return say('Review the second registration.')
      }
    )
    await runTurn(w.deps(), w.user(101), { text: 'Continue the registration.' })
    await pruneAttachments(w.h.db, userId())
    expect(
      await w.h.db
        .selectFrom('tess_attachments')
        .select('id')
        .where('id', '=', id)
        .executeTakeFirst()
    ).eq(undefined)
  })

  it('cuts on a turn boundary, never between a tool call and its result', async () => {
    // Each turn asks for a tool, then answers.
    for (const text of ['one', 'two', 'three', 'four'])
      await turn(
        text,
        callTools([{ name: 'api_get', input: { path: '/me/roles' } }])
      )
    w.model.reply(say('Summary of turn one.'))
    await compact(w.deps(), userId(), async () => 1000)
    const conversation = await loadConversation(w.h.db, userId())
    expect((conversation.messages[0].content[0] as Block).text).equals('two')
    await turn('five')
    const request = w.model.messageCalls().at(-1) as Block
    expectValidRequest(request.messages)
    // The summary pair, then turn two's message and its tool call.
    expect(request.messages[2].content[0].text).equals('two')
  })

  it('does nothing below 150,000', async () => {
    // 150,000 with its answer.
    await turn('one', say('Fine', { input_tokens: compactAbove - 20 }))
    expect(w.model.calls.map(call => call.path)).deep.equals(['/messages'])
    expect((await loadConversation(w.h.db, userId())).summary).equals(null)
  })

  it('holds the conversation to the context size it is given, whatever the model', async () => {
    const deps = w.deps()
    const sized = (contextTokens: number): typeof deps => ({
      ...deps,
      settings: {
        ...deps.settings,
        model: 'claude-sonnet-4-5',
        contextTokens
      }
    })
    for (const text of ['one', 'two', 'three']) await turn(text)
    w.model.calls.length = 0
    // 300,000 tokens stay whole within a million, and are shortened at the
    // next question once the size is 200,000.
    w.model.reply(say('About four', { input_tokens: 300000 }))
    await runTurn(sized(1_000_000), w.user(101), { text: 'four' })
    expect((await loadConversation(w.h.db, userId())).summary).equals(null)
    w.model.reply(say('They asked about one and two.'), say('About five'))
    w.model.count(300000, 1000, 30000)
    await runTurn(sized(200_000), w.user(101), { text: 'five' })
    expect((await loadConversation(w.h.db, userId())).summary).equals(
      'They asked about one and two.'
    )
    expect(
      w.model.messageCalls().every(call => call.model === 'claude-sonnet-4-5')
    ).equals(true)
  })

  it('compacts a long conversation before a message without attachments, measured when its stored size is near', async () => {
    for (const text of ['one', 'two', 'three', 'four']) await turn(text)
    await w.h.db
      .updateTable('tess_conversations')
      .set({ context_tokens: compactAbove - 1000 })
      .execute()
    w.model.calls.length = 0
    // 149,000 and the message at its most is above 150,000: it is counted.
    w.model.reply(say('Summary of one.'), say('About five'))
    // Then the message alone, then compacted.
    w.model.count(compactAbove + 20000, 3000, 30000)
    await runTurn(w.deps(), w.user(101), { text: 'five'.repeat(1000) })
    expect(w.model.calls.map(call => call.path)).deep.equals([
      '/messages/count_tokens',
      '/messages/count_tokens',
      '/messages',
      '/messages/count_tokens',
      '/messages'
    ])
    expect(systemOf(w.model.calls[2].body)).equals(SUMMARY_SYSTEM)
    // Alone: the system prompt and the message, nothing stored before it.
    expect(w.model.calls[1].body.messages.length).equals(1)
    expect(w.model.calls[1].body.messages[0].content[0].text).equals(
      'five'.repeat(1000)
    )
  })

  it('takes a short message at the stored size when it stays under 150,000', async () => {
    await turn('one')
    await w.h.db
      .updateTable('tess_conversations')
      .set({ context_tokens: compactAbove - 1000 })
      .execute()
    w.model.calls.length = 0
    await turn('two')
    expect(w.model.calls.map(call => call.path)).deep.equals(['/messages'])
  })

  it('counts the message when the stored size alone would hide that it goes over', async () => {
    await turn('one')
    await w.h.db
      .updateTable('tess_conversations')
      .set({ context_tokens: compactAbove - 1000 })
      .execute()
    w.model.calls.length = 0
    // Measured below the threshold after all: nothing is compacted.
    w.model.count(compactAbove - 10000)
    await turn('two'.repeat(1000))
    expect(w.model.calls.map(call => call.path)).deep.equals([
      '/messages/count_tokens',
      '/messages'
    ])
    expect((await loadConversation(w.h.db, userId())).summary).equals(null)
  })

  it('keeps only the last turn when the last three are still too large', async () => {
    for (const text of ['one', 'two', 'three', 'four']) await turn(text)
    w.model.calls.length = 0
    w.model.reply(say('Summary of one.'), say('Summary of one to three.'))
    w.model.count(compactAbove + 10000, 20000)
    const measure = async (): Promise<number> =>
      await countTokens(
        TEST_SETTINGS,
        { system: [], messages: [] },
        {
          fetch: w.model.fetch
        }
      )
    expect(await compact(w.deps(), userId(), measure)).equals(20000)
    const conversation = await loadConversation(w.h.db, userId())
    expect(conversation.summary).equals('Summary of one to three.')
    expect(
      conversation.messages.map(message => (message.content[0] as Block).text)
    ).deep.equals(['four', 'About four'])
    // The second summary starts from the first.
    expect(w.model.messageCalls()[1].messages[0].content[0].text).match(
      /^The summary so far:\nSummary of one\./
    )
  })

  it('refuses an attachment that would take the conversation over 200,000 once compacted, keeping the attachment for a resend but not the message', async () => {
    await turn('one')
    const big = await attach(
      'huge.csv',
      'text/csv',
      Buffer.from('x,y\n'.repeat(100)).toString('base64')
    )
    w.model.calls.length = 0
    // Over 150,000 with it, though it would fit alone; compaction
    // summarizes all it can, down to the last turn and then to none, and
    // with the summary it is still too large.
    w.model.reply(say('They said one.'))
    w.model.count(
      inputCeiling + 58192,
      inputCeiling - 11808,
      inputCeiling + 38192,
      inputCeiling + 38192
    )
    const answer = await w.h.request('POST', '/me/tess/messages', {
      text: 'Read this',
      attachmentIds: [big]
    })
    expect(answer.status).equals(413)
    expect(((await answer.json()) as { message: string }).message).equals(
      'That attachment is too large for the conversation'
    )
    const compacted = await loadConversation(w.h.db, userId())
    expect(compacted.messages).deep.equals([])
    expect(compacted.summary).equals('They said one.')
    expect(
      await w.h.db.selectFrom('tess_attachments').select('id').execute()
    ).deep.equals([{ id: big }])
    // Only the summary was asked for: nothing was sent above the ceiling.
    expect(
      w.model.calls
        .filter(call => call.path === '/messages')
        .map(call => systemOf(call.body))
    ).deep.equals([SUMMARY_SYSTEM])

    // The app gives the draft back with its chip, and it can be sent again:
    // here the conversation has room for it now.
    w.model.reply(say('Read it.'))
    const again = await w.h.request('POST', '/me/tess/messages', {
      text: 'Read this',
      attachmentIds: [big]
    })
    expect(again.status).equals(200)
    const { messages } = await loadConversation(w.h.db, userId())
    expect(messages.length).equals(2)
    expect(messages[0].content.slice(0, 2)).deep.equals([
      { type: 'text', text: 'Read this' },
      { type: 'attachment', id: big }
    ])
  })

  it('keeps a turn too large to send from blocking the next message: it is summarized too', async () => {
    for (const text of ['one', 'two']) await turn(text)
    w.model.calls.length = 0
    await w.h.db
      .updateTable('tess_conversations')
      .set({ context_tokens: inputCeiling + 3192 })
      .execute()
    // The last turn alone is still above 150,000; with none kept, the
    // message has room.
    w.model.reply(say('They said one.'), say('They said one and two.'))
    w.model.count(
      inputCeiling + 3192,
      1000,
      compactAbove + 10000,
      compactAbove + 10000,
      3000
    )
    w.model.reply(say('About three'))
    await runTurn(w.deps(), w.user(101), { text: 'three' })
    const conversation = await loadConversation(w.h.db, userId())
    expect(conversation.summary).equals('They said one and two.')
    expect(
      conversation.messages.map(message => (message.content[0] as Block).text)
    ).deep.equals(['three', 'About three'])
    const sent = w.model.messageCalls().at(-1) as Block
    expectValidRequest(sent.messages)
    expect(sent.messages.at(-1).content[0].text).equals('three')
  })

  /** What each summary request was asked to summarize, and what it started from. */
  const pieces = (): Array<{ before: string; piece: string }> =>
    w.model
      .messageCalls()
      .filter(body => systemOf(body) === SUMMARY_SYSTEM)
      .map(body => {
        const text = body.messages[0].content[0].text as string
        const at = text.indexOf('The conversation to summarize:\n')
        return {
          before: text.slice(0, at),
          piece: text.slice(at + 'The conversation to summarize:\n'.length)
        }
      })
  /** Turns of `length` characters, stored under a larger context size. */
  const longTurns = async (count: number, length: number): Promise<void> => {
    for (let at = 1; at <= count; at++)
      await turn(`${at}: ${'words here\n'.repeat(length / 11)}`, say('ok'))
    w.model.calls.length = 0
  }

  it('summarizes what is longer than the context size a piece at a time, each request within it and all of it told', async () => {
    // Held under a million tokens; the node is now set to 200,000.
    await longTurns(5, 440_000)
    w.model.reply(say('S1'), say('S2'), say('S3'))
    await compact(w.deps(), userId(), async () => 1000)
    const asked = pieces()
    expect(asked.length).equals(3)
    for (const body of w.model.messageCalls())
      expect(
        (systemOf(body).length + body.messages[0].content[0].text.length) /
          CHARS_PER_TOKEN
      ).at.most(inputCeiling)
    expect(asked.map(({ before }) => before)).deep.equals([
      '',
      'The summary so far:\nS1\n\n',
      'The summary so far:\nS2\n\n'
    ])
    const told = asked.map(({ piece }) => piece).join('')
    expect(told).match(/^Person: 1: words here\n/)
    expect(told.match(/words here/g)!.length).equals(80_000)
    expect(told).includes('Person: 2: words here\n')
    expect(told).not.includes('Person: 3: ')
    // Cut between lines, never inside one.
    expect(asked[0].piece.endsWith('\n')).equals(true)
    const { summary, messages } = await loadConversation(w.h.db, userId())
    expect(summary).equals('S3')
    expect(messages.length).equals(6)
  })

  it('says in the summary that a part is missing when the model writes nothing for a piece', async () => {
    await longTurns(5, 440_000)
    w.model.reply(say('S1'), { content: [] }, say('S3'))
    await compact(w.deps(), userId(), async () => 1000)
    expect(pieces()[2].before).equals('The summary so far:\nS1\n\n')
    const { summary, messages } = await loadConversation(w.h.db, userId())
    expect(summary).equals(`S3\n\n${MISSING_NOTE}`)
    expect(messages.length).equals(6)
  })

  it('cuts a line longer than a request, and never half of a character', async () => {
    for (const text of [`a${'⚾🥎'.repeat(200_000)}`, 'two', 'three', 'four'])
      await turn(text, say('ok'))
    w.model.calls.length = 0
    await compact(w.deps(), userId(), async () => 1000)
    const asked = pieces()
    expect(asked.length).equals(2)
    for (const { piece } of asked)
      expect(piece).not.match(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/)
    expect(asked.map(({ piece }) => piece).join('')).includes(
      `a${'⚾🥎'.repeat(200_000)}`
    )
  })

  it('halves a piece the provider refuses for its length, until one fits', async () => {
    await longTurns(4, 330_000)
    w.model.reply(TOO_LONG, TOO_LONG, say('S1'), say('S2'))
    await compact(w.deps(), userId(), async () => 1000)
    const asked = pieces().map(({ piece }) => piece.length)
    expect(asked[1]).within(asked[0] * 0.49, asked[0] * 0.5)
    expect(asked[2]).within(asked[1] * 0.49, asked[1] * 0.5)
    for (const length of asked.slice(3)) expect(length).at.most(asked[2])
    const { messages } = await loadConversation(w.h.db, userId())
    expect(messages.length).equals(6)
  })

  it('takes some of the rest with each request, though the summary grows longer than the room left', async () => {
    await longTurns(4, 330_000)
    const LIMIT = 32_000
    const accepted: string[] = []
    const wordy: Reply = body => {
      const text = body.messages[0].content[0].text as string
      if (text.length > LIMIT) return TOO_LONG
      accepted.push(text.split('The conversation to summarize:\n')[1])
      return say('S'.repeat(21_000))
    }
    w.model.reply(...Array<Reply>(60).fill(wordy))
    await compact(w.deps(), userId(), async () => 1000)
    for (const piece of accepted) expect(piece).not.equals('')
    expect(accepted.join('').match(/words here/g)!.length).equals(30_000)
    const { summary, messages } = await loadConversation(w.h.db, userId())
    expect(summary).equals('S'.repeat(21_000))
    expect(messages.length).equals(6)
    w.model.reset()
  })

  it('leaves the conversation as it was when a summary fails for another reason, or at any length', async () => {
    await longTurns(4, 330_000)
    const overloaded: Reply = { status: 529, error: 'overloaded_error' }
    for (const reply of [overloaded, TOO_LONG]) {
      w.model.reply(...Array<Reply>(reply === TOO_LONG ? 12 : 1).fill(reply))
      const failed = await compact(w.deps(), userId(), async () => 1000).then(
        () => false,
        () => true
      )
      expect(failed).equals(true)
      const { summary, messages } = await loadConversation(w.h.db, userId())
      expect(summary).equals(null)
      expect(messages.length).equals(8)
      // It gave up by itself, rather than asking for ever.
      expect(pieces().length).lessThan(10)
      w.model.reset()
    }
  })

  it('goes on answering when the model’s window is smaller than the context size set', async () => {
    // A million is set; the model refuses anything over 200,000 or so.
    const deps = {
      ...w.deps(),
      settings: { ...TEST_SETTINGS, contextTokens: 1_000_000 }
    }
    await longTurns(4, 330_000)
    const LIMIT = 500_000
    const windowed: Reply = body =>
      JSON.stringify(body.messages).length > LIMIT
        ? TOO_LONG
        : say(
            systemOf(body) === SUMMARY_SYSTEM ? 'They said much.' : 'Answered'
          )
    w.model.reply(...Array<Reply>(40).fill(windowed))
    // Measured under the setting's own threshold every time.
    w.model.count(...Array<number>(20).fill(300_000))
    for (const text of ['five', 'six']) {
      await runTurn(deps, w.user(101), { text })
      const { messages, summary } = await loadConversation(w.h.db, userId())
      expect(summary).equals('They said much.')
      expect(messages.at(-1)?.content).deep.equals([
        { type: 'text', text: 'Answered' }
      ])
      expect((messages.at(-2)?.content[0] as Block).text).equals(text)
    }
    w.model.reset()
  })

  it('goes on without an older attachment that is refused for its length, and gives back a new one', async () => {
    const file = async (name: string): Promise<string> =>
      await attach(name, 'text/plain', Buffer.from('long').toString('base64'))
    await turn('one', say('ok'), [await file('old.txt')])
    await turn('two')
    w.model.reply(TOO_LONG)
    await compact(w.deps(), userId(), async () => 1000)
    const described = async (name: string): Promise<string | null> =>
      (
        await w.h.db
          .selectFrom('tess_attachments')
          .select('description')
          .where('name', '=', name)
          .executeTakeFirstOrThrow()
      ).description
    expect(await described('old.txt')).equals(
      'old.txt, a text file that could not be described.'
    )
    // Neither Tess nor the person is told that it was described.
    const { messages: kept } = await loadConversation(w.h.db, userId())
    const ids = attachmentIdsOf(kept)
    const [row] = (await attachmentsById(w.h.db, userId(), ids)).values()
    expect(attachmentBlock(row)).deep.equals({
      type: 'text',
      text: 'Attachment old.txt could not be described, and what it held is no longer here.'
    })
    const shown = viewMessages(
      kept,
      await attachmentInfoById(w.h.db, userId(), ids),
      new Map()
    )
    expect(shown[0].attachments).deep.equals([
      {
        id: ids[0],
        name: 'old.txt',
        kind: 'text',
        described: false,
        undescribed: true
      }
    ])
    // The turn being answered cannot do without its own.
    w.model.reply(TOO_LONG, TOO_LONG)
    const refused = await runTurn(w.deps(), w.user(101), {
      text: 'Read this',
      attachmentIds: [await file('new.txt')]
    }).then(
      () => false,
      () => true
    )
    expect(refused).equals(true)
    expect(await described('new.txt')).equals(null)
    const { messages } = await loadConversation(w.h.db, userId())
    expect((messages.at(-1)?.content[0] as Block).text).equals('About two')
  })

  it('writes every kind of block into the summary’s transcript', function () {
    const at = new Date()
    const messages: StoredMessage[] = [
      {
        id: 1,
        role: 'user',
        createdAt: at,
        content: [
          { type: 'text', text: 'Hello' },
          { type: 'text', text: ' ' },
          { type: 'attachment', id: 'att_gone' },
          { type: 'attachment', id: 'att_game' }
        ]
      },
      {
        id: 2,
        role: 'assistant',
        createdAt: at,
        content: [
          {
            type: 'tool_use',
            id: 't1',
            name: 'api_get',
            input: { path: 'x'.repeat(2000) }
          },
          { type: 'change', id: 'chg_1' }
        ]
      },
      {
        id: 3,
        role: 'user',
        createdAt: at,
        content: [
          {
            type: 'tool_result',
            tool_use_id: 't1',
            content: 'HTTP 404',
            is_error: true
          },
          {
            type: 'tool_result',
            tool_use_id: 't2',
            content: [
              { type: 'text', text: 'rows' },
              {
                type: 'image',
                source: { type: 'base64', media_type: 'image/png', data: '' }
              }
            ]
          },
          { type: 'tool_limit' }
        ]
      },
      {
        id: 4,
        role: 'user',
        createdAt: at,
        content: [
          { type: 'confirmation', changeId: 'chg_1', text: 'Confirmed' }
        ]
      },
      {
        id: 5,
        role: 'assistant',
        createdAt: at,
        content: [{ type: 'stopped' }]
      },
      {
        id: 6,
        role: 'assistant',
        createdAt: at,
        content: [{ type: 'notKept' }]
      }
    ]
    const lines = transcriptOf(
      messages,
      new Map([
        [
          'att_game',
          { name: 'game.json', description: null, plays: 312, bytes: 1048576 }
        ]
      ])
    ).split('\n')
    expect(lines[0]).equals('Person: Hello')
    expect(lines[1]).equals('Person attached a file: not described')
    expect(lines[2]).equals(
      "Person attached game.json: a game's plays file of 1 MB with 312 plays"
    )
    expect(lines[3]).match(/^Tess used api_get \{"path":"x+…$/)
    expect(lines[3].length).lessThan(1600)
    expect(lines.slice(4)).deep.equals([
      'Tool error: HTTP 404',
      'Tool result: rows [image]',
      // The tool-limit notice is a note, never something the person said.
      'Note: Tess reached her tool limit and answered from what she had.',
      'Note: Confirmed',
      'Note: The person stopped Tess before she finished.',
      'Note: Tess wrote something here that used chat messages and was not kept.'
    ])
    expect(
      responseText({
        content: [],
        stopReason: 'end_turn',
        usage: {
          inputTokens: 0,
          outputTokens: 0,
          cacheCreationInputTokens: 0,
          cacheReadInputTokens: 0
        }
      })
    ).equals('')
  })

  it('keeps a description and a summary even when the model writes nothing', async () => {
    await turn('one', say('ok'), [
      await attach(
        'a.txt',
        'text/plain',
        Buffer.from('note').toString('base64')
      )
    ])
    await turn('two')
    await turn('three')
    await turn('four')
    await w.h.db
      .updateTable('tess_conversations')
      .set({ summary: 'Earlier things.' })
      .execute()
    w.model.reply({ content: [] }, { content: [] })
    await compact(w.deps(), userId(), async () => 1000)
    const row = await w.h.db
      .selectFrom('tess_attachments')
      .select('description')
      .executeTakeFirstOrThrow()
    expect(row.description).equals(
      'a.txt, a text file that could not be described.'
    )
    expect((await loadConversation(w.h.db, userId())).summary).equals(
      `Earlier things.\n\n${MISSING_NOTE}`
    )
  })
})
