import { expect } from 'chai'
import { after, before, beforeEach, describe, it } from 'mocha'

import {
  asTessConfirmation,
  asTessConversation,
  TESS_HIDDEN,
  type TessChange
} from '../../common/api'
import {
  API_KEY_AREAS,
  type ApiKeyPermission,
  asApiKey
} from '../../common/apiKeys'
import { makeId } from '../../common/ids'
import { userIdOfGumbo } from '../../common/userId'
import { insertFixtureUsers } from '../../test/insertFixtureUsers'
import { recordStatements } from '../../test/pgStatements'
import {
  callTools,
  expectValidRequest,
  say,
  type TessWorld,
  tessWorld
} from '../../test/tessFakes'
import { atomic } from '../db/atomic'
import { apiKeyRoutes } from '../routes/apiKeys'
import { eventRoutes } from '../routes/events'
import { guardianRoutes } from '../routes/guardians'
import { inviteRoutes } from '../routes/invites'
import { liveRoutes } from '../routes/live'
import { mergeRoutes } from '../routes/merges'
import { runTurn } from './agent'
import { Secrets } from './secrets'

type Block = Record<string, any>

/** The people routes' mail, none of which is sent here. */
const MANAGE: Parameters<typeof guardianRoutes>[1] = {
  sendInvite: async () => {
    throw new Error('Not in this test')
  }
}

/** What every table that stores Tess's conversation and changes holds, as text. */
const TABLES = [
  'tess_messages',
  'tess_conversations',
  'tess_changes',
  'tess_attachments'
] as const

/**
 * Tess proposes what an API key may do, the person confirms it, and the
 * server runs it through the real routes; and no code, key or stream address
 * is left in what is stored. Babe Ruth (101) administers Demo Hawks and a
 * league; Lou Gehrig (102, casey@example.com) is his other account.
 */
describe('Tess on the routes an API key reaches', function () {
  this.timeout(120000)
  let w: TessWorld
  /** The merge codes mailed, by address. */
  const codes = new Map<string, string>()
  /** Which account's owner a merge told, and where. */
  const told: string[] = []

  before(async () => {
    w = await tessWorld({
      mountExtra: (app, { db }) => {
        app.use('/api/v1', eventRoutes(db))
        app.use('/api/v1', guardianRoutes(db, MANAGE))
        app.use('/api/v1', apiKeyRoutes(db, { sessionSecret: 'tess-test' }))
        app.use(
          '/api/v1',
          inviteRoutes(db, {
            sendCode: async () => {
              throw new Error('Not in this test')
            },
            publicUrl: 'https://app.example.test'
          })
        )
        app.use(
          '/api/v1',
          mergeRoutes(db, {
            sendMergeCode: async (email, code) => {
              codes.set(email, code)
            },
            sendMerged: async (email, account) => {
              told.push(`${account} ${email}`)
            }
          })
        )
        app.use(
          '/api/v1',
          liveRoutes(db, {
            live: {
              enabled: true,
              bindHost: '0.0.0.0',
              port: 1936,
              app: 'live',
              segmentSeconds: 4,
              freeDiskFloorGb: 10
            },
            sessionSecret: 'k'.repeat(32),
            host: 'live.example.test',
            space: {
              endpoint: '',
              region: '',
              bucket: '',
              accessKeyId: '',
              secretAccessKey: '',
              pathStyle: false
            },
            mediaRoot: '/tmp/tessKeyRoutes',
            uploadsDir: '/tmp/tessKeyRoutes'
          })
        )
      }
    })
    const { db } = w.h
    await db
      .insertInto('teams')
      .values({ id: 'tem_eagles', name: 'Demo Eagles' })
      .execute()
    await db
      .insertInto('leagues')
      .values({ id: 'lea_demo', name: 'Demo League' })
      .execute()
    await db
      .insertInto('scope_roles')
      .values(
        (
          [
            ['team', 'tem_account'],
            ['league', 'lea_demo']
          ] as const
        ).map(([scope, id]) => ({
          id: makeId('scopeRole'),
          user_id: w.userId(101),
          scope_type: scope,
          scope_id: id,
          role: 'admin' as const
        }))
      )
      .execute()
    // Join requests wait for a node administrator to finish this setup.
    await db
      .insertInto('system_settings')
      .values({ key: 'creation.hierarchyReady', value: true })
      .onConflict(on => on.column('key').doUpdateSet({ value: true }))
      .execute()
  })
  after(async () => {
    await w?.close()
  })
  beforeEach(async () => {
    for (const table of TABLES) await w.h.db.deleteFrom(table).execute()
    w.model.reset()
    codes.clear()
    told.length = 0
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
  const shown = async (): Promise<TessChange[]> =>
    asTessConversation(
      await (await w.h.request('GET', '/me/tess')).json()
    ).messages.flatMap(message => message.changes)
  /** Has Tess propose this change, answering the person's `text`. */
  const propose = async (
    input: Record<string, unknown>,
    text = 'Please do it',
    says = 'Hold Confirm to do it.'
  ): Promise<TessChange> => {
    w.model.reply(callTools([{ name: 'confirmChange', input }]), say(says))
    await runTurn(w.deps(), w.user(101), { text })
    const changes = await shown()
    expect(changes.at(-1)?.status).equals('pending')
    return changes.at(-1)!
  }
  /** The person holds Confirm: the change as it ended, and what Tess is told. */
  const confirm = async (
    change: TessChange
  ): Promise<{ change: TessChange; note: string }> => {
    w.model.reply(say('Reported.'))
    const answer = await w.h.request(
      'POST',
      `/me/tess/changes/${change.id}/confirm`
    )
    expect(answer.status).equals(200)
    return {
      change: asTessConfirmation(await answer.json()).change,
      note: (w.model.messageCalls().at(-1) as Block).messages
        .at(-1)
        .content.at(-1).text as string
    }
  }
  const stored = async (): Promise<string> =>
    JSON.stringify(
      await Promise.all(
        TABLES.map(
          async table => await w.h.db.selectFrom(table).selectAll().execute()
        )
      )
    )
  const pitch = (atBatIndex: number, pitches: number): unknown => ({
    about: { atBatIndex, inning: 1, halfInning: 'top', isComplete: false },
    matchup: { batter: { id: 101, fullName: 'Babe Ruth' } },
    playEvents: Array.from({ length: pitches }, (_, index) => ({
      index,
      pitchNumber: index + 1,
      isPitch: true,
      details: { code: 'C' }
    }))
  })

  /** Stores `count` finished plays, each as long as a real game's. */
  const finishedPlays = async (
    gameId: string,
    count: number
  ): Promise<void> => {
    await w.h.db
      .insertInto('events')
      .values(
        Array.from({ length: count }, (_, atBatIndex) => ({
          id: makeId('event'),
          gameId,
          gumbo: JSON.stringify({
            about: { atBatIndex, inning: 1, halfInning: 'top' },
            result: { eventType: 'strikeout' },
            playEvents: Array.from({ length: 6 }, (_, index) => ({
              index,
              isPitch: true,
              details: { description: 'x'.repeat(1800) }
            }))
          })
        }))
      )
      .execute()
  }

  it('records a pitch, and the next one on top of it, each only once confirmed', async () => {
    const gameId = await game()
    const events = `/games/${gameId}/events`
    const atBat = async (): Promise<Block | null> =>
      (
        await w.h.db
          .selectFrom('games')
          .select('currentPlay')
          .where('id', '=', gameId)
          .executeTakeFirstOrThrow()
      ).currentPlay as Block | null
    let base: unknown = null
    for (const pitches of [1, 2]) {
      const change = await propose({
        method: 'POST',
        path: events,
        body: {
          mode: 'live',
          source: { system: 'teamstation' },
          plays: [],
          currentPlay: pitch(0, pitches),
          scoringBase: base,
          scoringMutation: {
            at: Date.now(),
            id: `tess-${pitches}`,
            revision: 0,
            frontier: 0
          }
        },
        summary: `Strike ${pitches} on Babe Ruth`
      })
      expect((await atBat())?.playEvents?.length ?? 0).equals(pitches - 1)
      const { change: ended, note } = await confirm(change)
      // Told what it wrote, not every play of the game.
      expect(note).match(/the server answered 200: \{"edits":\[/)
      expect(ended.status).equals('done')
      expect((await atBat())?.playEvents.length).equals(pitches)
      // She reads the version to score on from the game itself.
      w.model.reply(
        callTools([
          { name: 'api_get', input: { path: events, query: { play: 'last' } } }
        ]),
        say('Two strikes.')
      )
      await runTurn(w.deps(), w.user(101), { text: 'What is the count?' })
      const read = (w.model.messageCalls().at(-1) as Block).messages.at(-1)
        .content[0].content as string
      expect(read).match(/^HTTP 200\n/)
      base = (JSON.parse(read.slice('HTTP 200\n'.length)) as Block)
        .scoringMutation
      expect((base as Block).id).equals(`tess-${pitches}`)
    }
  })

  it('says nothing was recorded when the game was scored after she read it', async () => {
    const FINISHED = 60
    // Late in a long game the answer says so far past what is kept of it.
    for (const finished of [0, FINISHED]) {
      const gameId = await game()
      const newer = { at: 2, id: 'demo-newer', revision: 0, frontier: finished }
      await w.h.db
        .updateTable('games')
        .set({
          currentPlay: JSON.stringify(pitch(finished, 2)),
          scoring_mutation: JSON.stringify(newer)
        })
        .where('id', '=', gameId)
        .execute()
      if (finished > 0) await finishedPlays(gameId, finished)
      const change = await propose({
        method: 'POST',
        path: `/games/${gameId}/events`,
        body: {
          mode: 'live',
          source: { system: 'teamstation' },
          plays: [],
          currentPlay: pitch(finished, 1),
          scoringBase: { ...newer, at: 1, id: 'demo-older' },
          scoringMutation: { ...newer, at: Date.now(), id: 'tess-late' }
        },
        summary: 'Strike one on Babe Ruth'
      })
      const { change: ended, note } = await confirm(change)
      expect(ended.status).equals('failed')
      expect(note).includes('nothing was recorded')
      expect(note).not.includes('the server answered')
      const after = await w.h.db
        .selectFrom('games')
        .select(['currentPlay', 'scoring_mutation'])
        .where('id', '=', gameId)
        .executeTakeFirstOrThrow()
      expect(after.scoring_mutation).deep.equals(newer)
      expect((after.currentPlay as Block).playEvents).length(2)
      const kept = await w.h.db
        .selectFrom('tess_changes')
        .select('result')
        .where('id', '=', change.id)
        .executeTakeFirstOrThrow()
      expect(kept.result).deep.equals({
        status: 200,
        body: { superseded: true }
      })
    }
  })

  it('reads the at-bat and the version to score on, late in a long game', async () => {
    const gameId = await game()
    const FINISHED = 60
    const mutation = { at: 1, id: 'demo-60', revision: 0, frontier: FINISHED }
    await w.h.db
      .updateTable('games')
      .set({
        currentPlay: JSON.stringify(pitch(FINISHED, 2)),
        scoring_mutation: JSON.stringify(mutation)
      })
      .where('id', '=', gameId)
      .execute()
    await finishedPlays(gameId, FINISHED)
    const told = async (query?: Block): Promise<string> => {
      w.model.reply(
        callTools([
          {
            name: 'api_get',
            input: { path: `/games/${gameId}/events`, query }
          }
        ]),
        say('Two strikes.')
      )
      await runTurn(w.deps(), w.user(101), { text: 'What is the count?' })
      return (w.model.messageCalls().at(-1) as Block).messages.at(-1).content[0]
        .content as string
    }
    // Every play is far more than she is told, and the rest is cut off.
    const whole = await told()
    expect(whole).includes('[Cut at ')
    expect(whole).not.includes('demo-60')
    const last = await told({ play: 'last' })
    expect(last).not.includes('[Cut at ')
    const read = JSON.parse(last.replace(/^HTTP 200\n/, '')) as Block
    expect(read.scoringMutation).deep.equals(mutation)
    expect(read.currentPlay.about.atBatIndex).equals(FINISHED)
    expect(read.currentPlay.playEvents).length(2)
    expect(
      read.plays.map((play: Block) => play.gumbo.about.atBatIndex)
    ).deep.equals([FINISHED - 1])
  })

  it('makes and rotates a stream key, and never stores or tells its address', async () => {
    const gameId = await game()
    const path = `/games/${gameId}/live-streams`
    const secretOf = async (): Promise<string> => {
      const list = await w.h.request('GET', path)
      const { mine } = (await list.json()) as { mine: Block[] }
      expect(mine.length).equals(1)
      const shownAgain = await w.h.request(
        'POST',
        `${path}/${String(mine[0].id)}/reveal`
      )
      return ((await shownAgain.json()) as { url: string }).url
    }
    const made = await confirm(
      await propose({
        method: 'POST',
        path,
        body: { label: 'Backstop' },
        summary: 'Add a camera'
      })
    )
    expect(made.change.status, made.note).equals('done')
    const first = await secretOf()
    expect(first).includes('live.example.test')
    const { mine } = (await (await w.h.request('GET', path)).json()) as Block
    for (const what of ['rotate', 'reveal']) {
      const { change, note } = await confirm(
        await propose({
          method: 'POST',
          path: `${path}/${String(mine[0].id)}/${what}`,
          summary: 'Change the key'
        })
      )
      expect(change.status).equals('done')
      expect(note).includes('the server answered 200')
      expect(note).not.includes('rtmp')
    }
    const second = await secretOf()
    expect(second).not.equals(first)
    const kept = await stored()
    const asked = JSON.stringify(w.model.messageCalls().map(c => c.messages))
    for (const url of [first, second]) {
      const key = url.split('/').at(-1)!
      expect(key.length).greaterThan(10)
      for (const text of [kept, asked, made.note]) {
        expect(text).not.includes(url)
        expect(text).not.includes(key)
      }
    }
    expect(kept).not.includes('rtmp')
  })

  it('changes the person’s name, their child’s age and their league’s SafeSport setting, and asks to join a team', async () => {
    const { db } = w.h
    const name = async (): Promise<string | null> =>
      (
        await db
          .selectFrom('users')
          .select('display_name')
          .where('id', '=', w.userId(101))
          .executeTakeFirstOrThrow()
      ).display_name
    const lao = async (): Promise<boolean> =>
      (
        await db
          .selectFrom('leagues')
          .select('safesport_lao')
          .where('id', '=', 'lea_demo')
          .executeTakeFirstOrThrow()
      ).safesport_lao
    // A player in Babe Ruth's care, whose age he may put right.
    const child = userIdOfGumbo(103)
    await insertFixtureUsers(db, {
      id: 103,
      display_name: 'Jackie Robinson',
      birth_year: 2012,
      birth_month: 5
    })
    await db
      .updateTable('users')
      .set({ is_adult: true })
      .where('id', '=', w.userId(101))
      .execute()
    await db
      .insertInto('user_links')
      .values({
        id: makeId('userLink'),
        user_id: w.userId(101),
        related_user_id: child,
        kind: 'guardian',
        can_manage: true
      })
      .execute()
    const born = async (): Promise<number | null> =>
      (
        await db
          .selectFrom('users')
          .select('birth_year')
          .where('id', '=', child)
          .executeTakeFirstOrThrow()
      ).birth_year
    const requests = async (): Promise<number> =>
      (await db.selectFrom('group_requests').select('id').execute()).length
    for (const [input, happened] of [
      [
        {
          method: 'PUT',
          path: '/me/account/name',
          body: { displayName: 'George Ruth' }
        },
        async () => (await name()) === 'George Ruth'
      ],
      [
        {
          method: 'PUT',
          path: `/people/${child}/age`,
          body: { year: 2011, month: 5 }
        },
        async () => (await born()) === 2011
      ],
      [
        {
          method: 'PUT',
          path: '/manage/league/lea_demo/safesport',
          body: { lao: true }
        },
        lao
      ],
      [
        {
          method: 'POST',
          path: '/relationship-requests',
          body: {
            kind: 'membership',
            teamId: 'tem_eagles',
            idempotencyKey: 'tess-join-eagles'
          }
        },
        async () => (await requests()) === 1
      ]
    ] as const) {
      const change = await propose({ ...input, summary: 'Change it' })
      expect(await happened(), input.path).equals(false)
      const { change: ended, note } = await confirm(change)
      expect(ended.status, note).equals('done')
      expect(await happened(), input.path).equals(true)
    }
  })

  it('shows and tells the code the person chose for an invite, and leaves the word in every message', async () => {
    const said = 'When do the eagles play?'
    w.model.reply(say('The eagles play on Saturday.'))
    await runTurn(w.deps(), w.user(101), { text: said })
    const body = { scopeType: 'team', scopeId: 'tem_account', code: 'eagles' }
    const change = await propose(
      {
        method: 'POST',
        path: '/invites',
        body,
        summary: 'Make an invite to Demo Hawks with the code eagles',
        details: { Team: 'Demo Hawks', Code: 'eagles' }
      },
      'Make an invite to the Hawks with the code eagles',
      'Hold Confirm for the code eagles.'
    )
    expect(change.body).deep.equals(body)
    expect(change.details).deep.equals([
      { label: 'Team', value: 'Demo Hawks' },
      { label: 'Code', value: 'eagles' }
    ])
    const { change: ended, note } = await confirm(change)
    expect(ended.status, note).equals('done')
    expect(ended.body).deep.equals(body)
    // She has the code and its link, to give to the person.
    expect(note).includes('"code":"eagles"')
    expect(note).includes('"url":"https://app.example.test/i/eagles"')
    const texts = (
      await w.h.db
        .selectFrom('tess_messages')
        .select('content')
        .orderBy('id')
        .execute()
    )
      .flatMap(row => row.content as Block[])
      .flatMap(block => (block.type === 'text' ? [block.text as string] : []))
    for (const text of [
      said,
      'The eagles play on Saturday.',
      'Make an invite to the Hawks with the code eagles',
      'Hold Confirm for the code eagles.'
    ])
      expect(texts).includes(text)
    expect(await stored()).not.includes(TESS_HIDDEN)
  })

  it('redeems a game’s code and a team’s once the person confirms, on the count of their own incorrect codes', async () => {
    const { db } = w.h
    const userId = w.userId(101)
    // A game of two teams he has nothing to do with.
    const gameId = makeId('game')
    await db
      .insertInto('teams')
      .values([
        { id: 'tem_larks', name: 'Demo Larks' },
        { id: 'tem_wrens', name: 'Demo Wrens' }
      ])
      .execute()
    await db
      .insertInto('games')
      .values({
        id: gameId,
        home_team_id: 'tem_larks',
        away_team_id: 'tem_wrens',
        start_at: new Date()
      })
      .execute()
    await db
      .insertInto('game_invites')
      .values({
        code: 'aB3xYz',
        game_id: gameId,
        created_by: null,
        expires_at: new Date(Date.now() + 3_600_000)
      })
      .execute()
    await db
      .insertInto('invites')
      .values({
        id: makeId('invite'),
        code: 'larksfans',
        scope_type: 'team',
        scope_id: 'tem_larks'
      })
      .execute()
    const redeem = async (
      code: string
    ): Promise<{ change: TessChange; note: string }> =>
      await confirm(
        await propose({
          method: 'POST',
          path: `/join/${code}/redeem`,
          summary: 'Use the invite'
        })
      )
    const letIn = async (): Promise<unknown[]> =>
      await db
        .selectFrom('game_access')
        .select('game_id')
        .where('user_id', '=', userId)
        .execute()

    // One by her and two by his own session: the third starts the wait.
    expect((await redeem('wrngA1')).change.status).equals('failed')
    for (const [code, details] of [
      ['wrngA2', undefined],
      ['wrngA3', { retryAfterSec: 600 }]
    ] as const) {
      const sent = await w.h.request('POST', `/join/${code}/redeem`, {})
      expect(sent.status).equals(404)
      expect(((await sent.json()) as Block).details).deep.equals(details)
    }
    expect((await redeem('aB3xYz')).change.status).equals('failed')
    expect(await letIn()).deep.equals([])

    await db
      .updateTable('invite_code_attempts')
      .set({ wait_until: new Date() })
      .where('user_id', '=', userId)
      .execute()
    const change = await propose({
      method: 'POST',
      path: '/join/aB3xYz/redeem',
      summary: 'Use the invite'
    })
    expect(await letIn()).deep.equals([])
    const { change: ended, note } = await confirm(change)
    expect(ended.status, note).equals('done')
    expect(await letIn()).deep.equals([{ game_id: gameId }])

    const team = await redeem('larksfans')
    expect(team.change.status, team.note).equals('done')
    expect(
      await db
        .selectFrom('memberships')
        .select('role')
        .where('user_id', '=', userId)
        .where('team_id', '=', 'tem_larks')
        .execute()
    ).deep.equals([{ role: 'member' }])
  })

  describe('merging another account', function () {
    const EMAIL = 'casey@example.com'
    const mergedInto = async (): Promise<string | null> =>
      (
        await w.h.db
          .selectFrom('users')
          .select('merged_into')
          .where('id', '=', w.userId(102))
          .executeTakeFirstOrThrow()
      ).merged_into
    const merge = (body: unknown): Record<string, unknown> => ({
      method: 'POST',
      path: '/me/merges',
      body,
      summary: 'Merge your other account into this one',
      details: { 'Account that closes': EMAIL }
    })
    /** Tess proposes sending the code, and the person confirms. */
    const mailed = async (): Promise<string> => {
      const { change } = await confirm(
        await propose({
          method: 'POST',
          path: '/me/merges/codes',
          body: { email: EMAIL },
          summary: 'Send a code to your other address'
        })
      )
      expect(change.status).equals('done')
      for (let wait = 0; wait < 200 && !codes.has(EMAIL); wait += 1)
        await new Promise(resolve => setTimeout(resolve, 25))
      const code = codes.get(EMAIL)
      if (code == null) throw new Error('No merge code was sent')
      return code
    }
    const spaced = (code: string): string =>
      `${code.slice(0, 3)} ${code.slice(3)}`
    const holds = (text: string, code: string): boolean =>
      text.includes(code) || text.includes(spaced(code))

    it('drops a code whose change expired, once the message that expired it stands', async () => {
      await propose(merge({ email: EMAIL, code: '482913' }), 'It is 482913')
      const body = async (): Promise<unknown> =>
        (
          await w.h.db
            .selectFrom('tess_changes')
            .select('body')
            .executeTakeFirstOrThrow()
        ).body
      // A message Tess failed to answer is taken back: the change waits on.
      w.model.reply({ status: 529, error: 'overloaded_error' })
      await runTurn(w.deps(), w.user(101), { text: 'Wait' }).then(
        () => expect.fail('the failure was swallowed'),
        () => undefined
      )
      expect((await shown()).at(-1)?.status).equals('pending')
      expect(await body()).deep.equals({ email: EMAIL, code: '482913' })

      w.model.reply(say('All right.'))
      await runTurn(w.deps(), w.user(101), { text: 'Never mind' })
      expect((await shown()).at(-1)?.status).equals('expired')
      expect(await body()).deep.equals({ email: EMAIL, code: TESS_HIDDEN })
      expect(await stored()).not.includes('482913')
      expect(
        await w.h.db
          .selectFrom('tess_changes')
          .select('clears')
          .executeTakeFirstOrThrow()
      ).deep.equals({ clears: false })
    })

    it('hides a code whose change was refused, however the turn ends', async () => {
      // Refused, since what the person is shown would repeat it.
      const refused = callTools([
        {
          name: 'confirmChange',
          input: {
            ...merge({ email: EMAIL, code: '482913' }),
            summary: 'Merge with the code 482913'
          }
        }
      ])
      const text = 'The code is 482 913'
      for (const ends of ['answered', 'failed'] as const) {
        w.model.reset()
        w.model.reply(
          refused,
          ends === 'answered'
            ? say('I could not use 482913.')
            : { status: 529, error: 'overloaded_error' }
        )
        const failed = await runTurn(w.deps(), w.user(101), { text }).then(
          () => false,
          () => true
        )
        expect(failed, ends).equals(ends === 'failed')
        expect(await shown(), ends).deep.equals([])
        expect(holds(await stored(), '482913'), ends).equals(false)
        expect(await stored(), ends).includes(`The code is ${TESS_HIDDEN}`)
      }
    })

    it('ends a turn as it did when hiding fails, and leaves a message it hands back as it was', async () => {
      const refused = callTools([
        {
          name: 'confirmChange',
          input: {
            ...merge({ email: EMAIL, code: '482913' }),
            summary: 'Merge with the code 482913'
          }
        }
      ])
      const real = Object.getOwnPropertyDescriptor(
        Secrets.prototype,
        'hideStored'
      )!
      const { error } = console
      const lines: string[] = []
      let hid = 0
      Secrets.prototype.hideStored = async () => {
        hid += 1
        throw new Error('gone 482913')
      }
      console.error = (...args: unknown[]) => {
        lines.push(args.map(String).join(' '))
      }
      try {
        w.model.reply(refused, say('I could not use it.'))
        await runTurn(w.deps(), w.user(101), { text: 'The code is 482913' })
      } finally {
        Object.defineProperty(Secrets.prototype, 'hideStored', real)
        console.error = error
      }
      expect(hid).equals(1)
      expect(await stored()).includes('I could not use it.')
      expect(lines).deep.equals([
        'Tess could not hide what a turn was given: Error'
      ])

      // The round fails before it is stored, so the message is taken back.
      for (const table of TABLES) await w.h.db.deleteFrom(table).execute()
      const file = '00000000-0000-4000-8000-00000000000a'
      await w.h.db
        .insertInto('tess_attachments')
        .values({
          id: file,
          user_id: w.userId(101),
          name: 'code.txt',
          media_type: 'text/plain',
          kind: 'text',
          data: Buffer.from('My code: 482913')
        })
        .execute()
      w.model.reset()
      w.model.reply(refused)
      const failed = await runTurn(
        w.deps(),
        w.user(101),
        { text: 'Use the code in the file', attachmentIds: [file] },
        async event => {
          if (event.type === 'step' && event.status === 'failed')
            throw new Error('The stream broke')
        }
      ).then(
        () => false,
        () => true
      )
      expect(failed).equals(true)
      expect(
        await w.h.db.selectFrom('tess_messages').select('id').execute()
      ).deep.equals([])
      const kept = await w.h.db
        .selectFrom('tess_attachments')
        .select('data')
        .executeTakeFirstOrThrow()
      expect(kept.data?.toString()).equals('My code: 482913')
    })

    it('hides a code that other changes repeat, and expires one that waits to write it somewhere', async () => {
      const code = '482913'
      const rename = (name: string, summary: string): unknown => ({
        name: 'confirmChange',
        input: {
          method: 'PUT',
          path: '/groups/team/tem_account',
          body: { name },
          summary,
          details: { Name: name }
        }
      })
      const calls = (...given: unknown[]): ReturnType<typeof callTools> =>
        callTools(given as Parameters<typeof callTools>[0])
      // One that ended in an earlier turn, before the code was known for one.
      w.model.reply(
        calls(rename(`Demo ${code}`, `Rename it Demo ${code}`)),
        say('Hold Confirm.')
      )
      await runTurn(w.deps(), w.user(101), { text: 'Rename the team' })
      await confirm((await shown()).at(-1)!)
      expect(holds(await stored(), code)).equals(true)

      w.model.reply(
        calls(
          rename(`Hawks ${code}`, 'Rename it'),
          rename('Demo Hawks', `Rename it, the code is ${code}`),
          { name: 'confirmChange', input: merge({ email: EMAIL, code }) }
        ),
        say('Hold Confirm.')
      )
      await runTurn(w.deps(), w.user(101), { text: 'Merge my account' })
      const [ended, writes, says, merges] = await shown()
      expect(ended.status).not.equals('pending')
      expect(ended.summary).equals(`Rename it Demo ${TESS_HIDDEN}`)
      expect(ended.body).deep.equals({ name: `Demo ${TESS_HIDDEN}` })
      expect(writes.status).equals('expired')
      expect(writes.body).equals(null)
      expect(writes.details).deep.equals([
        { label: 'Name', value: `Hawks ${TESS_HIDDEN}` }
      ])
      // One that only said it runs as it was asked for.
      expect(says.status).equals('pending')
      expect(says.summary).equals(`Rename it, the code is ${TESS_HIDDEN}`)
      expect(says.body).deep.equals({ name: 'Demo Hawks' })
      // The change it was given for has the one copy left.
      expect(merges.status).equals('pending')
      const rows = await w.h.db.selectFrom('tess_changes').selectAll().execute()
      expect(
        rows
          .filter(row => holds(JSON.stringify(row), code))
          .map(row => [row.id, row.body])
      ).deep.equals([[merges.id, { email: EMAIL, code }]])
      await confirm(says)
    })

    it('leaves a chat message that waits as it is to be sent, and hides the code beside it', async () => {
      const body = { action: 'send', text: 'The code is 482913' }
      await w.h.db
        .insertInto('tess_changes')
        .values({
          id: '00000000-0000-4000-8000-0000000000c1',
          user_id: w.userId(101),
          method: 'POST',
          path: '/chat/conversations/cnv_demo/messages',
          kind: 'chat',
          clears: true,
          body: JSON.stringify(body),
          summary: 'Tell Casey the code 482913',
          expires_at: new Date(Date.now() + 60000)
        })
        .execute()
      await atomic(w.h.db, async trx => {
        await new Secrets(['482913']).hideStored(trx, w.userId(101))
      })
      expect(
        await w.h.db
          .selectFrom('tess_changes')
          .select(['status', 'summary', 'body', 'clears'])
          .executeTakeFirstOrThrow()
      ).deep.equals({
        status: 'pending',
        summary: `Tell Casey the code ${TESS_HIDDEN}`,
        body,
        clears: true
      })
    })

    it('hides a pasted key in messages, a summary and attached text, and drops it once refused', async () => {
      const made = await w.h.request(
        'POST',
        '/me/api-keys',
        {
          name: 'Merge',
          // Not every permission, so the merge is refused.
          permissions: API_KEY_AREAS.slice(0, 2).map(
            (area): ApiKeyPermission => `${area}:read`
          )
        },
        102
      )
      expect(made.status).equals(201)
      const key = asApiKey(await made.json()).secret!
      const { db } = w.h
      await db
        .insertInto('tess_conversations')
        .values({
          user_id: w.userId(101),
          summary: `They pasted the key ${key} earlier.`
        })
        .execute()
      const file = {
        user_id: w.userId(101),
        media_type: 'text/plain',
        kind: 'text' as const
      }
      await db
        .insertInto('tess_attachments')
        .values([
          {
            ...file,
            id: '00000000-0000-4000-8000-00000000000a',
            name: 'key.txt',
            data: Buffer.from(`My key: ${key}\n`)
          },
          {
            ...file,
            id: '00000000-0000-4000-8000-00000000000b',
            name: 'old.txt',
            data: null,
            description: `A note with the key ${key}.`
          },
          {
            ...file,
            id: '00000000-0000-4000-8000-00000000000c',
            name: 'lineup.txt',
            data: Buffer.from('Tony Gwynn\n')
          }
        ])
        .execute()
      const change = await propose(merge({ apiKey: key }), `Use ${key}`)
      expect(change.body).deep.equals({ apiKey: TESS_HIDDEN })
      const files = await db
        .selectFrom('tess_attachments')
        .select(['data', 'description'])
        .orderBy('id')
        .execute()
      expect(
        files.map(row => row.data?.toString('utf8') ?? row.description)
      ).deep.equals([
        `My key: ${TESS_HIDDEN}\n`,
        `A note with the key ${TESS_HIDDEN}.`,
        'Tony Gwynn\n'
      ])
      const { change: ended } = await confirm(change)
      expect(ended.status).equals('failed')
      expect(await stored()).not.includes(key)
      expect(await stored()).includes(
        `They pasted the key ${TESS_HIDDEN} earlier.`
      )
      expect(await mergedInto()).equals(null)
    })

    it('hides a code spaced or dashed in attached text, and leaves other files and longer numbers alone', async () => {
      const { db } = w.h
      const texts = [
        ['Your code: 482 913\n', `Your code: ${TESS_HIDDEN}\n`],
        ['Your code: 482-913\n', `Your code: ${TESS_HIDDEN}\n`],
        ['4 8 2 - 9 1 3', TESS_HIDDEN],
        ['482\u00a0913 and 482\u2009913', `${TESS_HIDDEN} and ${TESS_HIDDEN}`],
        ['Code\t482\n913 é', `Code\t${TESS_HIDDEN} é`],
        ['Ticket 1482 913', 'Ticket 1482 913'],
        ['482 runs, 913 hits', '482 runs, 913 hits'],
        ['482\\913', '482\\913']
      ]
      // The last is another person's, whose files are not read.
      const files = [...texts, ['Your code: 482 913', 'Your code: 482 913']]
      await db
        .insertInto('tess_attachments')
        .values(
          files.map(([text], at) => ({
            id: `00000000-0000-4000-8000-0000000000${10 + at}`,
            user_id: w.userId(at < texts.length ? 101 : 102),
            name: `${at}.txt`,
            media_type: 'text/plain',
            kind: 'text' as const,
            data: Buffer.from(text)
          }))
        )
        .execute()
      await propose(
        merge({ email: EMAIL, code: '482913' }),
        'It is in the file'
      )
      const after = await db
        .selectFrom('tess_attachments')
        .select('data')
        .orderBy('id')
        .execute()
      expect(after.map(file => file.data?.toString('utf8'))).deep.equals(
        files.map(([, hidden]) => hidden)
      )
    })

    it('hides a value in ten files with the statements of one', async () => {
      const { db } = w.h
      const hide = async (count: number): Promise<number> => {
        await db.deleteFrom('tess_attachments').execute()
        await db
          .insertInto('tess_attachments')
          .values(
            Array.from({ length: count }, (_, at) => ({
              id: `00000000-0000-4000-8000-0000000000${10 + at}`,
              user_id: w.userId(101),
              name: `${at}.txt`,
              media_type: 'text/plain',
              kind: 'text' as const,
              data: Buffer.from(`File ${at}: 482913`)
            }))
          )
          .execute()
        const { sent } = await recordStatements(async () => {
          await atomic(db, async trx => {
            await new Secrets(['482913']).hideStored(trx, w.userId(101))
          })
        })
        const files = await db
          .selectFrom('tess_attachments')
          .select('data')
          .orderBy('id')
          .execute()
        expect(files.map(file => file.data?.toString('utf8'))).deep.equals(
          Array.from({ length: count }, (_, at) => `File ${at}: ${TESS_HIDDEN}`)
        )
        return sent.length
      }
      const one = await hide(1)
      expect(one).greaterThan(0)
      expect(await hide(10)).equals(one)
    })

    it('leaves a code that is never proposed in the person’s own message alone', async () => {
      w.model.reply(say('Which address is it for?'))
      await runTurn(w.deps(), w.user(101), { text: 'My code is 482913' })
      const messages = await w.h.db
        .selectFrom('tess_messages')
        .select(['role', 'content'])
        .execute()
      expect(
        messages
          .filter(row => JSON.stringify(row.content).includes('482913'))
          .map(row => row.role)
      ).deep.equals(['user'])
    })

    it('stores nothing of a code the refused proposal gave away', async () => {
      w.model.reply(
        callTools([
          {
            name: 'confirmChange',
            input: {
              ...merge({ email: EMAIL, code: '482913' }),
              summary: 'Merge with 482913'
            }
          }
        ]),
        say('It is 482 913.')
      )
      await runTurn(w.deps(), w.user(101), { text: 'Merge them' })
      expect(await shown()).deep.equals([])
      const kept = await stored()
      expect(holds(kept, '482913')).equals(false)
      expect(kept).includes('Never repeat the code')
      expect(kept).includes(`It is ${TESS_HIDDEN}.`)
    })

    // Last: the account it merges cannot be signed in to again.
    it('hides the code everywhere once it is proposed, and drops it once the change ends', async () => {
      const code = await mailed()
      const wrong = code === '573920' ? '648271' : '573920'
      for (const [given, ends] of [
        [wrong, 'failed'],
        [code, 'done']
      ] as const) {
        // She thinks about it, repeats it and looks it up before proposing.
        const thought = {
          type: 'thinking',
          thinking: `The code is ${spaced(given)}.`,
          signature: 'sig-code'
        }
        const plain = {
          type: 'thinking',
          thinking: 'They want to merge.',
          signature: 'sig-plain'
        }
        w.model.reply(
          {
            content: [
              plain,
              thought,
              { type: 'text', text: `You gave ${given}.` },
              {
                type: 'tool_use',
                id: `toolu_look_${ends}`,
                name: 'api_get',
                input: { path: `/teams?q=${given}` }
              }
            ],
            stop_reason: 'tool_use'
          },
          {
            content: [
              thought,
              {
                type: 'tool_use',
                id: `toolu_merge_${ends}`,
                name: 'confirmChange',
                input: merge({ email: EMAIL, code: given })
              }
            ],
            stop_reason: 'tool_use'
          },
          say(`Hold Confirm. I used ${given}.`)
        )
        const words = `The code from the email is ${spaced(given)}, thanks`
        await runTurn(w.deps(), w.user(101), { text: words, clientId: ends })
        // The model's own turn holds the code: it wrote the proposal.
        const turn = w.model.messageCalls().at(-1) as Block
        expect(JSON.stringify(turn.messages.at(-2))).includes(given)

        const waiting = (await shown()).at(-1)!
        expect(waiting.body).deep.equals({ email: EMAIL, code: TESS_HIDDEN })
        const messages = await w.h.db
          .selectFrom('tess_messages')
          .select('content')
          .orderBy('id')
          .execute()
        expect(holds(JSON.stringify(messages), given), ends).equals(false)
        const blocks = messages.flatMap(row => row.content as Block[])
        expect(blocks).deep.include({
          type: 'text',
          text: `The code from the email is ${TESS_HIDDEN}, thanks`
        })
        // Every thinking block stored is one she wrote, as she wrote it.
        expect(
          blocks.filter(block => block.type === 'thinking').at(-1)
        ).deep.equals(plain)
        expect(blocks).not.deep.include(thought)
        expect(await mergedInto()).equals(null)

        const { change: ended, note } = await confirm(waiting)
        expect(ended.status, ends).equals(ends)
        expect(ended.body).deep.equals(waiting.body)
        expect(holds(note, given)).equals(false)
        expect(holds(await stored(), given), ends).equals(false)
        // The conversation is still one the model accepts.
        expectValidRequest(
          (w.model.messageCalls().at(-1) as Block).messages as never
        )
        expect(
          holds(
            JSON.stringify((w.model.messageCalls().at(-1) as Block).messages),
            given
          )
        ).equals(false)
      }
      expect(await mergedInto()).equals(w.userId(101))
      for (let wait = 0; wait < 200 && told.length < 2; wait += 1)
        await new Promise(resolve => setTimeout(resolve, 25))
      expect(told).deep.equals([`closed ${EMAIL}`, 'kept alex@example.com'])
    })
  })
})
