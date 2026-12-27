import { expect } from 'chai'
import { type Kysely, sql } from 'kysely'
import { after, before, beforeEach, describe, it } from 'mocha'

import {
  asTessConversation,
  TESS_MAX_TEXT_BYTES,
  type TessChange
} from '../../common/api'
import { HttpError } from '../../common/errors'
import { makeId } from '../../common/ids'
import {
  callTools,
  expectValidRequest,
  say,
  type TessWorld,
  tessWorld,
  TEST_SETTINGS
} from '../../test/tessFakes'
import type { Database } from '../db/database'
import { eventRoutes } from '../routes/events'
import { runTurn } from './agent'
import { attachmentBlock, storeAttachment } from './attachments'
import { changesById, runChanges } from './changes'
import { contextLimits, SUMMARY_SYSTEM } from './compaction'
import { attachmentsById } from './conversation'
import type { ToolResultBlock } from './messagesApi'
import { runTool } from './tools'

type Block = Record<string, any>

const PLAYS = 40

/**
 * A game of `PLAYS` plays as JSON of exactly `bytes`, or as short as it
 * comes. Two of them start the same, far past what the model is sent.
 */
function gameFile(bytes?: number): string {
  const file = (padding: number): string =>
    JSON.stringify({
      plays: Array.from({ length: PLAYS }, (_, atBatIndex) => ({
        atBatIndex,
        about: {
          atBatIndex,
          inning: Math.floor(atBatIndex / 6) + 1,
          halfInning: atBatIndex % 6 < 3 ? 'top' : 'bottom',
          isScoringPlay: false
        },
        count: { outs: (atBatIndex % 3) + 1 },
        result: {
          eventType: 'strikeout',
          awayScore: 0,
          homeScore: 0,
          description:
            atBatIndex === PLAYS - 1 ? 'x'.repeat(padding) : 'Strikes out.'
        },
        playEvents: [{ isPitch: true }]
      })),
      // TeamStation's own post: another app's plays go to import v1.
      source: { system: 'teamstation' }
    })
  const least = file(0)
  return bytes == null ? least : file(bytes - least.length)
}

/**
 * A whole game's plays, posted from a file the person attached: the model is
 * sent only its head, and the change is proposed by the file's name.
 */
describe("A whole game from a file, through Tess's tools", function () {
  this.timeout(120000)
  let w: TessWorld

  before(async () => {
    w = await tessWorld({
      mountExtra: (app, { db }) => {
        app.use('/api/v1', eventRoutes(db))
      }
    })
    await w.h.db
      .insertInto('teams')
      .values({ id: 'tem_eagles', name: 'Demo Eagles' })
      .execute()
    await w.h.db
      .insertInto('scope_roles')
      .values({
        id: makeId('scopeRole'),
        user_id: w.userId(101),
        scope_type: 'team',
        scope_id: 'tem_account',
        role: 'admin'
      })
      .execute()
  })
  after(async () => {
    await w?.close()
  })
  beforeEach(async () => {
    for (const table of [
      'tess_messages',
      'tess_conversations',
      'tess_changes',
      'tess_attachments'
    ] as const)
      await w.h.db.deleteFrom(table).execute()
    w.model.reset()
  })

  const game = async (): Promise<string> => {
    const id = makeId('game')
    await w.h.db
      .insertInto('games')
      .values({
        id,
        home_team_id: 'tem_account',
        away_team_id: 'tem_eagles',
        start_at: new Date()
      })
      .execute()
    return id
  }
  const playsOf = async (gameId: string): Promise<number> =>
    (
      await w.h.db
        .selectFrom('events')
        .select('atBatIndex')
        .where('gameId', '=', gameId)
        .execute()
    ).length
  const upload = async (name: string, text: string): Promise<string> =>
    (
      await storeAttachment(w.h.db, w.userId(101), {
        name,
        mediaType: 'application/json',
        data: Buffer.from(text).toString('base64')
      })
    ).id
  const clock = async (): Promise<string> =>
    (
      await sql<{ at: string }>`select clock_timestamp()::text as at`.execute(
        w.h.db
      )
    ).rows[0].at
  /** One call of `confirmChange`, by itself: its answer, and its change's row. */
  const call = async (
    input: Record<string, unknown>,
    startedAt?: string
  ): Promise<{ result: ToolResultBlock; row?: Block }> => {
    const { result, changeId } = await runTool(
      {
        db: w.h.db,
        userId: w.userId(101),
        credentials: {},
        origin: w.h.origin,
        now: new Date(),
        proposals: { count: 0 },
        startedAt: startedAt ?? (await clock())
      },
      {
        type: 'tool_use',
        id: 'toolu_game',
        name: 'confirmChange',
        input: { summary: 'Post the whole game', ...input }
      }
    )
    return {
      result,
      row:
        changeId == null
          ? undefined
          : await w.h.db
              .selectFrom('tess_changes')
              .selectAll()
              .where('id', '=', changeId)
              .executeTakeFirstOrThrow()
    }
  }
  const refused = async (
    input: Record<string, unknown>,
    startedAt?: string
  ): Promise<string> => {
    const { result, row } = await call(input, startedAt)
    expect(result.is_error).equals(true)
    expect(row).equals(undefined)
    return result.content as string
  }
  const shown = async (): Promise<TessChange[]> =>
    asTessConversation(
      await (await w.h.request('GET', '/me/tess')).json()
    ).messages.flatMap(message => message.changes)

  it('proposes a file of 1 MiB whole, to post and to patch, and refuses one byte more at upload', async () => {
    const text = gameFile(TESS_MAX_TEXT_BYTES)
    expect(Buffer.byteLength(text)).equals(TESS_MAX_TEXT_BYTES)
    await upload('game.json', text)
    for (const method of ['POST', 'PATCH']) {
      const { result, row } = await call({
        method,
        path: '/games/gam_1/events',
        bodyAttachment: 'game.json'
      })
      expect(result.is_error, JSON.stringify(result.content)).equals(undefined)
      expect(row).deep.include({ method, plays: PLAYS, clears: true })
      expect(row?.body).deep.equals(JSON.parse(text))
    }
    const over = await upload(
      'game.json',
      gameFile(TESS_MAX_TEXT_BYTES + 1)
    ).then(
      () => null,
      (error: unknown) => error
    )
    expect(over).instanceOf(HttpError)
    expect(over).deep.include({
      status: 413,
      message: 'Text files for Tess can be up to 1 MB'
    })
  })

  it('refuses a file the route would refuse, with the route’s own reason, and a file that is none', async () => {
    const at = (method: string, name: string): Record<string, unknown> => ({
      method,
      path: '/games/gam_1/events',
      bodyAttachment: name
    })
    await upload('shape.json', '{"plays":[{"about":{}}]}')
    await upload('both.json', '{"plays":[],"remove":[1]}')
    await upload('notes.json', '{"games":[]}')
    await upload(
      'nul.json',
      gameFile().replace('Strikes out.', 'Strikes\\u0000out.')
    )
    expect(await refused(at('POST', 'nul.json'))).equals(
      'That body holds a character TeamStation cannot store'
    )
    expect(await refused(at('POST', 'shape.json'))).match(
      /^shape\.json cannot be posted to a game: .*about/
    )
    expect(await refused(at('PATCH', 'shape.json'))).match(
      /^shape\.json cannot be posted to a game: .*atBatIndex/
    )
    expect(await refused(at('POST', 'both.json'))).equals(
      'both.json cannot be posted to a game: remove is for a live post'
    )
    for (const name of ['notes.json', 'gone.json'])
      expect(await refused(at('POST', name))).includes('attach it again')
    await upload('game.json', gameFile())
    for (const input of [
      { ...at('PUT', 'game.json') },
      { ...at('POST', 'game.json'), path: '/teams/tem_account/games' },
      { ...at('POST', 'game.json'), path: '/games/gam_1/events/3' }
    ])
      expect(await refused(input)).includes('bodyAttachment is only for')
    expect(await refused({ ...at('POST', 'game.json'), body: {} })).equals(
      'Give a body or a bodyAttachment, not both'
    )
    // One she writes herself is held to what she can write.
    expect(
      await refused({
        method: 'POST',
        path: '/games/gam_1/events',
        body: { plays: [], note: 'x'.repeat(100000) }
      })
    ).equals('That body is too large to propose')
  })

  it('takes the newest file of the name from before the turn, and no one else’s', async () => {
    const input = {
      method: 'POST',
      path: '/games/gam_1/events',
      bodyAttachment: ' game.json '
    }
    const early = await clock()
    await upload('game.json', '{"plays":[]}')
    await upload('game.json', gameFile())
    const startedAt = await clock()
    await upload('game.json', '{"plays":[]}')
    expect(await refused(input, early)).includes('attach it again')
    expect((await call(input, startedAt)).row?.plays).equals(PLAYS)
    expect((await call(input)).row?.plays).equals(0)
    await w.h.db
      .updateTable('tess_attachments')
      .set({ user_id: w.userId(102) })
      .execute()
    expect(await refused(input)).includes('attach it again')
  })

  it('takes a file the person sent before a newer one of the name they never did', async () => {
    const input = {
      method: 'POST',
      path: '/games/gam_1/events',
      bodyAttachment: 'game.json'
    }
    const send = async (id: string): Promise<void> => {
      w.model.reply(say('Which game is it?'))
      await runTurn(w.deps(), w.user(101), {
        text: 'Here is the game',
        attachmentIds: [id]
      })
    }
    /** A plays file told from the others by how many plays it holds. */
    const file = (plays: number): string =>
      JSON.stringify({
        plays: JSON.parse(gameFile()).plays.slice(0, plays) as unknown[]
      })
    await send(await upload('game.json', file(1)))
    const taken = await upload('game.json', file(2))
    const { row } = await call(input)
    expect(row?.plays).equals(1)
    expect(row?.body).deep.equals(JSON.parse(file(1)))

    // Sent after all, it is the newest of the two they sent.
    await send(taken)
    await upload('game.json', file(3))
    expect((await call(input)).row?.plays).equals(2)

    // A message of somebody else's that names a file sends it for nobody.
    await w.h.db
      .updateTable('tess_messages')
      .set({ user_id: w.userId(102) })
      .execute()
    expect((await call(input)).row?.plays).equals(3)

    // Compaction deletes the messages it summarizes: the newest again.
    await w.h.db.deleteFrom('tess_messages').execute()
    expect((await call(input)).row?.plays).equals(3)
  })

  it('sends the model the same for a 1 MiB file as for a small one that starts the same', async () => {
    const sizes: number[] = []
    const blocks: number[] = []
    for (const text of [gameFile(), gameFile(TESS_MAX_TEXT_BYTES)]) {
      const id = await upload('game.json', text)
      const row = (await attachmentsById(w.h.db, w.userId(101), [id])).get(id)!
      expect(row.bytes).equals(text.length)
      const block = attachmentBlock(row) as { text: string }
      expect(block.text).includes(`with ${PLAYS} plays`)
      expect(block.text.endsWith(`\n${text.slice(0, 2000)}`)).equals(true)
      blocks.push(block.text.length)

      w.model.reply(say('Which game is it?'))
      await runTurn(w.deps(), w.user(101), {
        text: 'Here is the game',
        attachmentIds: [id]
      })
      const [request] = w.model.messageCalls()
      sizes.push(JSON.stringify(request).length)
      await w.h.db.deleteFrom('tess_messages').execute()
      w.model.reset()
    }
    // "10 KB" and "1 MB" are all that differs.
    expect(blocks[1]).at.most(blocks[0])
    expect(sizes[1]).at.most(sizes[0])
    expect(sizes[0] - sizes[1]).at.most(5)
  })

  it('posts two files at the limit in one conversation, one after compaction, which describes neither', async () => {
    const { compactAbove } = contextLimits(TEST_SETTINGS.model)
    const games = [await game(), await game()]
    const text = gameFile(TESS_MAX_TEXT_BYTES)
    const attachmentIds = [
      await upload('first.json', text),
      await upload('second.json', text)
    ]
    const propose = (at: number): ReturnType<typeof callTools> =>
      callTools([
        {
          name: 'confirmChange',
          input: {
            method: 'POST',
            path: `/games/${games[at]}/events`,
            bodyAttachment: ['first.json', 'second.json'][at],
            summary: 'Post the whole game'
          }
        }
      ])
    const confirm = async (at: number): Promise<void> => {
      const change = (await shown()).at(-1)!
      expect(change.status).equals('pending')
      expect(change.body).deep.equals({ plays: `${PLAYS} plays` })
      expect(await playsOf(games[at])).equals(0)
      w.model.reply(say('The game is in.'))
      const answer = await w.h.request(
        'POST',
        `/me/tess/changes/${change.id}/confirm`
      )
      expect(answer.status).equals(200)
      const ended = (await shown()).at(-1)!
      expect(ended.status).equals('done')
      expect(ended.body).deep.equals(change.body)
      expect(await playsOf(games[at])).equals(PLAYS)
      expect(
        await w.h.db
          .selectFrom('tess_changes')
          .select(['body', 'plays', 'clears'])
          .where('id', '=', change.id)
          .executeTakeFirstOrThrow()
      ).deep.equals({ body: null, plays: PLAYS, clears: false })
    }
    w.model.reply(propose(0), say('Hold Confirm.'))
    await runTurn(w.deps(), w.user(101), {
      text: 'Post both games',
      attachmentIds
    })
    await confirm(0)
    for (const words of ['Thanks', 'And the weather?']) {
      w.model.reply(say('All right.'))
      await runTurn(w.deps(), w.user(101), { text: words })
    }
    w.model.reset()
    w.model.reply(
      say('Yes.', { input_tokens: compactAbove + 1 }),
      say('They attached first.json, posted, and second.json, not yet.')
    )
    await runTurn(w.deps(), w.user(101), { text: 'Still there?' })
    // The reply and the summary: nothing was described.
    const [, summary, ...more] = w.model.messageCalls() as Block[]
    expect(more).deep.equals([])
    expect(summary.system[0].text).equals(SUMMARY_SYSTEM)
    for (const name of ['first.json', 'second.json'])
      expect(summary.messages[0].content[0].text).includes(
        `Person attached ${name}: a game's plays file of 1 MB with ${PLAYS} plays`
      )

    w.model.reply(propose(1), say('Hold Confirm.'))
    await runTurn(w.deps(), w.user(101), { text: 'Post the second' })
    expectValidRequest(
      (w.model.messageCalls().at(-1) as Block).messages as never
    )
    await confirm(1)
  })

  it('reads none of a whole game’s plays to show a conversation or to check a batch', async () => {
    const games = [await game(), await game(), await game()]
    await upload('game.json', gameFile())
    w.model.reply(
      callTools(
        games.map(gameId => ({
          name: 'confirmChange',
          input: {
            method: 'POST',
            path: `/games/${gameId}/events`,
            bodyAttachment: 'game.json',
            summary: 'Post the whole game'
          }
        }))
      ),
      say('Hold Confirm.')
    )
    await runTurn(w.deps(), w.user(101), { text: 'Post them' })
    const ids = (await shown()).map(change => change.id)
    expect(ids.length).equals(games.length)

    /** How many changes' plays each query brought back. */
    const read: number[] = []
    const watched: Kysely<Database> = w.h.db.withPlugin({
      transformQuery: ({ node }) => node,
      transformResult: async ({ result }) => {
        const bodies = result.rows.filter(
          row => (row.body as Block | null)?.plays != null
        )
        if (bodies.length > 0) read.push(bodies.length)
        return result
      }
    })
    const views = await changesById(watched, w.userId(101), ids)
    expect([...views.values()].map(change => change.body)).deep.equals(
      ids.map(() => ({ plays: `${PLAYS} plays` }))
    )
    expect(read).deep.equals([])
    // A batch refused at its check has read none either.
    const repeated = await runChanges(
      { ...w.deps(), db: watched, now: () => new Date(Date.now() + 1e10) },
      w.userId(101),
      w.user(101).credentials,
      ids
    ).then(
      () => null,
      (error: unknown) => error
    )
    expect(repeated).instanceOf(HttpError)
    expect(read).deep.equals([])

    await w.h.db
      .updateTable('tess_changes')
      .set({
        status: 'pending',
        body: gameFile(),
        clears: true
      })
      .execute()
    const ran = await runChanges(
      { ...w.deps(), db: watched },
      w.userId(101),
      w.user(101).credentials,
      ids
    )
    expect(ran.map(({ change }) => change.status)).deep.equals(
      ids.map(() => 'done')
    )
    // Each run reads its own change's plays, and only those.
    expect(read).deep.equals(ids.map(() => 1))
    for (const gameId of games) expect(await playsOf(gameId)).equals(PLAYS)
    expect(
      await w.h.db
        .selectFrom('tess_changes')
        .select(['body', 'clears'])
        .execute()
    ).deep.equals(ids.map(() => ({ body: null, clears: false })))
  })
})
