import { randomUUID } from 'node:crypto'

import { expect } from 'chai'
import type { Response as ExpressResponse } from 'express'
import { sql } from 'kysely'
import { after, before, beforeEach, describe, it } from 'mocha'

import {
  asTessConfirmation,
  asTessConfirmations,
  asTessConversation,
  TESS_HIDDEN,
  type TessChange
} from '../../common/api'
import { GAME_SOCKET_PROTOCOL, PROTOCOL_HEADER } from '../../common/gameSocket'
import { makeId } from '../../common/ids'
import { SCORING_FEATURES } from '../../common/scoring/actions'
import { SCORING_FEATURE_HEADER } from '../../common/scoring/teamRecord'
import { recordStatements } from '../../test/pgStatements'
import {
  callTools,
  expectValidRequest,
  readTurnStream,
  say,
  type TessWorld,
  tessWorld
} from '../../test/tessFakes'
import { eventually } from '../../test/testTime'
import { OPEN_SIDES_UPDATE } from '../games/openSides'
import { API_ADMISSION_HEADER } from '../middleware/apiRateLimits'
import {
  CHANGE_TTL_MS,
  changesById,
  changesToClear,
  changeView,
  clearExpiredChanges,
  clearPastChanges,
  expirePendingChanges,
  LOST_AFTER_MS,
  MAX_BATCH,
  proposeChange,
  type ProposedChange,
  runChange,
  runChanges,
  startTessClearing,
  UNKNOWN_CHANGE
} from './changes'
import { summarizeBefore } from './compaction'
import {
  appendMessages,
  HIDDEN_BIRTH_DATE,
  withoutPrivateDates
} from './conversation'
import { MAX_DETAIL_VALUE, MAX_DETAILS, TOO_MANY_CHANGES } from './tools'

type Block = Record<string, any>

/**
 * A change runs only when its person holds Confirm: once, with their own
 * credentials, through the same API as a tap. Tess then reports it.
 */
describe("Tess's changes", function () {
  this.timeout(60000)
  let w: TessWorld
  let limitedWrite = true
  let writes = 0

  // A write that is still working on its answer when the loopback gives up.
  const hanging: ExpressResponse[] = []

  before(async () => {
    w = await tessWorld({
      mountExtra: app => {
        app.put('/api/v1/me/retry-write', (_req, res) => {
          if (limitedWrite) {
            res
              .status(429)
              .set(API_ADMISSION_HEADER, 'refused')
              .set('Retry-After', '3')
              .end()
            return
          }
          ++writes
          res.status(204).end()
        })
        app.put('/api/v1/me/slow-write', (_req, res) => {
          hanging.push(res)
        })
      }
    })
  })
  after(async () => {
    for (const res of hanging) res.end()
    await w?.close()
  })
  beforeEach(async () => {
    for (const table of [
      'tess_messages',
      'tess_changes',
      'tess_conversations',
      'follows',
      'audit_log'
    ] as const)
      await w.h.db.deleteFrom(table).execute()
    w.model.calls.length = 0
    w.setNow(undefined)
  })

  /** Has Tess propose this change to user 101, and answers its card. */
  const propose = async (
    input: Record<string, unknown>,
    gumbo = 101
  ): Promise<TessChange> => {
    w.model.reply(
      callTools([{ name: 'confirmChange', input }]),
      say('Hold Confirm to do it.')
    )
    const response = await w.h.request(
      'POST',
      '/me/tess/messages',
      { text: 'Please do it' },
      gumbo
    )
    expect(response.status).equals(200)
    const conversation = asTessConversation(
      await (await w.h.request('GET', '/me/tess', undefined, gumbo)).json()
    )
    const changes = conversation.messages.flatMap(message => message.changes)
    expect(changes.length).greaterThan(0)
    return changes[changes.length - 1]
  }
  const follow = {
    method: 'PUT',
    path: '/me/follows/team/tem_account',
    summary: 'Follow Demo Hawks'
  }
  const confirm = async (id: string, gumbo = 101): Promise<Response> =>
    await w.h.request(
      'POST',
      `/me/tess/changes/${id}/confirm`,
      undefined,
      gumbo
    )
  const followWrites = async (): Promise<number> =>
    (
      await w.h.db
        .selectFrom('audit_log')
        .select('id')
        .where('path', '=', '/api/v1/me/follows/team/tem_account')
        .execute()
    ).length

  it('stores a proposed change as pending and shows its card, from the stored request', async () => {
    const change = await propose({ ...follow, body: { note: 'fan' } })
    expect(change).deep.include({
      summary: 'Follow Demo Hawks',
      method: 'PUT',
      path: '/me/follows/team/tem_account',
      body: { note: 'fan' },
      status: 'pending'
    })
    const row = await w.h.db
      .selectFrom('tess_changes')
      .selectAll()
      .executeTakeFirstOrThrow()
    expect(
      new Date(row.expires_at).getTime() - new Date(row.created_at).getTime()
    ).closeTo(CHANGE_TTL_MS, 5000)
    // The card says when it expires, for the app to stop waiting then, and
    // how long it has left as of the answer, for an app whose clock is not
    // the server's.
    expect(change.expiresAt).equals(new Date(row.expires_at).toISOString())
    expect(change.expiresInMs).closeTo(CHANGE_TTL_MS, 5000)
    expect(
      changeView(row, new Date(new Date(row.expires_at).getTime() - 60000))
        .expiresInMs
    ).equals(60000)
    expect(
      changeView(row, new Date(new Date(row.expires_at).getTime() + 1000))
        .expiresInMs
    ).equals(0)
    expect(await followWrites()).equals(0)
  })

  it('rechecks league rights for private registration cards on history and confirmation', async () => {
    const userId = w.userId(101)
    const date = '2012-02-29'
    const league = 'review-league'
    const prefix = '/leagues/' + league
    const db = w.h.db
    const privateWrites = [
      {
        method: 'PUT',
        path: prefix + '/player-registrations/player',
        body: { birthDate: date, version: 0 }
      },
      {
        method: 'PATCH',
        path: prefix + '/drafts/draft',
        body: { action: 'addPlayer', name: { birthDate: date } }
      },
      {
        method: 'POST',
        path: prefix + '/assessments/assessment/enrollment/commit',
        body: { rows: [{ birthDate: date }] }
      }
    ] as const
    const ordinary = [
      {
        method: 'PATCH',
        path: prefix + '/drafts/draft',
        body: { action: 'addPlayer', name: { firstName: 'Babe' } }
      },
      {
        method: 'POST',
        path: prefix + '/assessments/assessment/enrollment/commit',
        body: { rows: [{ firstName: 'Lou' }] }
      }
    ] as const
    const ids: string[] = []
    for (const change of privateWrites) {
      ids.push(
        await proposeChange(
          db,
          userId,
          {
            ...change,
            summary: 'Legacy headline ' + date,
            details: [{ label: 'Birth date', value: date }]
          },
          new Date()
        )
      )
    }
    for (const change of ordinary) {
      ids.push(
        await proposeChange(
          db,
          userId,
          { ...change, summary: 'Add a player' },
          new Date()
        )
      )
    }
    await appendMessages(db, userId, [
      { role: 'assistant', content: ids.map(id => ({ type: 'change', id })) }
    ])
    const history = async (): Promise<TessChange[]> => {
      const response = await w.h.request('GET', '/me/tess', undefined, 101)
      expect(response.status).to.equal(200)
      return asTessConversation(await response.json()).messages.flatMap(
        message => message.changes
      )
    }
    await db
      .insertInto('scope_roles')
      .values({
        id: randomUUID(),
        user_id: userId,
        role: 'admin',
        scope_type: 'league',
        scope_id: league,
        granted_by: userId
      })
      .execute()
    const allowed = await history()
    expect(
      allowed.slice(0, 3).map(change => change.details?.[0].value)
    ).to.deep.equal([date, date, date])
    await db
      .deleteFrom('scope_roles')
      .where('user_id', '=', userId)
      .where('scope_id', '=', league)
      .execute()
    const revoked = await history()
    expect(revoked.slice(0, 3).map(c => c.body)).to.deep.equal([
      null,
      null,
      null
    ])
    expect(JSON.stringify(revoked)).not.to.include(date)
    expect(revoked.slice(3).map(c => c.body)).to.deep.equal(
      ordinary.map(c => c.body)
    )
    const denied = await runChange(
      w.deps(),
      userId,
      w.user(101).credentials,
      ids[0]
    )
    expect(denied.change.status).to.equal('failed')
    expect(JSON.stringify(denied)).not.to.include(date)
    expect((await history())[0].status).to.equal('failed')
    // One proposed after a chat was read keeps its details but not its body.
    const quoted = await proposeChange(
      db,
      userId,
      {
        ...privateWrites[2],
        afterChat: true,
        summary: 'Review player registration',
        details: [{ label: 'Birth date', value: date }]
      },
      new Date()
    )
    const gone = await expirePendingChanges(db, userId)
    await clearExpiredChanges(db, userId, gone)
    const cleared = await changesById(db, userId, [quoted], new Date())
    expect(cleared.get(quoted)).to.deep.include({
      status: 'expired',
      body: null,
      summary: 'Review player registration'
    })
    expect(JSON.stringify(cleared.get(quoted))).not.to.include(date)
  })

  it('hides stored registration dates from Tess and her summary once their league is no longer administered', async () => {
    const userId = w.userId(101)
    const db = w.h.db
    const date = '2013-07-04'
    const keptDate = '2014-01-02'
    const league = 'dated-league'
    const kept = 'kept-league'
    const grant = async (scopeId: string): Promise<void> => {
      await db
        .insertInto('scope_roles')
        .values({
          id: randomUUID(),
          user_id: userId,
          role: 'admin',
          scope_type: 'league',
          scope_id: scopeId,
          granted_by: userId
        })
        .execute()
    }
    await appendMessages(db, userId, [
      {
        role: 'user',
        content: [{ type: 'text', text: 'Check the registrations' }]
      },
      {
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: 'toolu_read',
            name: 'api_get',
            input: { path: `/leagues/${league}/player-registrations/usr_lou` }
          },
          {
            type: 'tool_use',
            id: 'toolu_preview',
            name: 'preview_assessment_enrollment',
            input: {
              leagueId: league,
              assessmentId: 'spring',
              rows: [
                {
                  rowKey: '2',
                  firstName: 'Lou',
                  lastName: 'Gehrig',
                  birthDate: date
                }
              ]
            }
          },
          {
            type: 'tool_use',
            id: 'toolu_kept',
            name: 'api_get',
            input: { path: `/leagues/${kept}/player-registrations/usr_babe` }
          },
          {
            type: 'tool_use',
            id: 'toolu_text',
            name: 'confirmChange',
            input: {
              method: 'POST',
              path: `/leagues/${league}/assessments/spring/enrollment/commit`,
              body: JSON.stringify({ rows: [{ birthDate: date }] }),
              summary: 'Register Lou Gehrig'
            }
          }
        ]
      },
      {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'toolu_read',
            content: `HTTP 200\n{"birthDate":"${date}","version":1}`
          },
          {
            type: 'tool_result',
            tool_use_id: 'toolu_preview',
            content: `HTTP 200\n{"rows":[{"rowKey":"2","birthDate":"${date}"}]}`
          },
          {
            type: 'tool_result',
            tool_use_id: 'toolu_kept',
            content: `HTTP 200\n{"birthDate":"${keptDate}","version":1}`
          },
          {
            type: 'tool_result',
            tool_use_id: 'toolu_text',
            content: 'Shown to the person.'
          }
        ]
      },
      { role: 'assistant', content: [{ type: 'text', text: 'I read them.' }] }
    ])
    await grant(league)
    await grant(kept)
    const turn = async (): Promise<Record<string, any>> => {
      w.model.reply(say('Noted.'))
      const response = await w.h.request(
        'POST',
        '/me/tess/messages',
        { text: 'Thanks' },
        101
      )
      expect(response.status).equals(200)
      const sent = w.model.messageCalls().at(-1)!
      expectValidRequest(sent.messages)
      return sent
    }
    const history = async (): Promise<string> => {
      const response = await w.h.request('GET', '/me/tess', undefined, 101)
      expect(response.status).equals(200)
      return JSON.stringify(await response.json())
    }
    const blocks = (sent: Record<string, any>): Block[] =>
      sent.messages.flatMap((message: { content: Block[] }) => message.content)

    const allowed = JSON.stringify(await turn())
    expect(allowed).includes(date)
    expect(allowed).includes(keptDate)
    // The app never shows a tool's reply, administrator or not.
    expect(await history()).not.includes(date)

    await db
      .deleteFrom('scope_roles')
      .where('user_id', '=', userId)
      .where('scope_id', '=', league)
      .execute()
    const revoked = await turn()
    expect(JSON.stringify(revoked)).not.includes(date)
    expect(JSON.stringify(revoked)).includes(keptDate)
    const sent = blocks(revoked)
    expect(
      sent.find(block => block.tool_use_id === 'toolu_read')?.content
    ).equals(`HTTP 200\n{"birthDate":"${HIDDEN_BIRTH_DATE}","version":1}`)
    expect(
      sent.find(block => block.id === 'toolu_preview')?.input.rows[0]
    ).deep.equals({
      rowKey: '2',
      firstName: 'Lou',
      lastName: 'Gehrig',
      birthDate: HIDDEN_BIRTH_DATE
    })
    expect(await history()).not.includes(date)

    w.model.reply(say('They read the registrations.'))
    expect(await summarizeBefore(w.deps(), userId, 0)).equals(true)
    const summarized = JSON.stringify(w.model.messageCalls().at(-1))
    expect(summarized).not.includes(date)
    expect(summarized).includes(keptDate)
    await db
      .deleteFrom('scope_roles')
      .where('user_id', '=', userId)
      .where('scope_id', '=', kept)
      .execute()
  })

  it('shows a season player’s registration only to who administers the season’s league, and to nobody once it is deleted', async () => {
    const userId = w.userId(101)
    const db = w.h.db
    const date = '2012-02-29'
    const league = 'lea_season_cards'
    await db
      .insertInto('leagues')
      .values({ id: league, name: 'Metro' })
      .execute()
    const seasons = Array.from({ length: 6 }, (_, i) => `szn_cards_${i}`)
    await db
      .insertInto('seasons')
      .values(
        seasons.map(id => ({
          id,
          league_id: league,
          name: id,
          starts_on: '2027-03-01',
          ends_on: '2027-05-31',
          timezone: 'UTC'
        }))
      )
      .execute()
    const grant = async (): Promise<void> => {
      await db
        .insertInto('scope_roles')
        .values({
          id: randomUUID(),
          user_id: userId,
          role: 'admin',
          scope_type: 'league',
          scope_id: league,
          granted_by: userId
        })
        .execute()
    }
    const revoke = async (): Promise<void> => {
      await db
        .deleteFrom('scope_roles')
        .where('user_id', '=', userId)
        .where('scope_id', '=', league)
        .execute()
    }
    const add = (season: string): ProposedChange => ({
      method: 'POST',
      path: `/seasons/${season}/players`,
      body: {
        name: { firstName: 'Honus', lastName: 'Wagner', birthDate: date },
        operationId: 'form'
      },
      summary: 'Review player registration',
      details: [
        { label: 'Player', value: 'Honus Wagner' },
        { label: 'Birth date', value: date }
      ]
    })
    const propose = async (change: ProposedChange): Promise<string> =>
      await proposeChange(db, userId, change, new Date())
    const ids: string[] = []
    for (const season of seasons) ids.push(await propose(add(season)))
    // An add by id, and a Save, are no registration.
    const plain = await propose({
      method: 'POST',
      path: `/seasons/${seasons[0]}/players`,
      body: { userId: 'usr_honus' },
      summary: 'Add a player to the season'
    })
    const save = await propose({
      method: 'PATCH',
      path: `/seasons/${seasons[0]}/players`,
      body: { add: ['usr_honus'], remove: [] },
      summary: 'Save the season’s players'
    })
    // One proposed after a chat was read, whose body is cleared once it ends.
    const quoted = await propose({ ...add(seasons[1]), afterChat: true })
    const seasonReads = (sent: Array<{ text: string }>): number =>
      sent.filter(({ text }) => text.includes('from "seasons"')).length
    const read = async (): Promise<Map<string, TessChange>> => {
      const { result, sent } = await recordStatements(
        async () => await changesById(db, userId, [...ids, plain, save, quoted])
      )
      expect(seasonReads(sent)).equals(1)
      return result
    }

    await grant()
    const allowed = await read()
    for (const id of [...ids, quoted])
      expect(allowed.get(id)?.details?.[1].value).equals(date)
    await revoke()
    const revoked = await read()
    for (const id of [...ids, quoted])
      expect(revoked.get(id)).deep.include({
        summary: 'Review player registration',
        body: null
      })
    expect(JSON.stringify([...revoked.values()])).not.match(/2012|Honus/)
    expect(revoked.get(plain)?.body).deep.equals({ userId: 'usr_honus' })
    expect(revoked.get(save)?.summary).equals('Save the season’s players')

    // Refused on confirming, it is named and answered to the model by neither.
    const run = async (
      id: string
    ): Promise<{ change: TessChange; note: string }> =>
      await runChange(w.deps(), userId, w.user(101).credentials, id)
    const denied = await run(ids[0])
    expect(denied.note).match(
      /^The user confirmed the change Review player registration; the server answered \d+\.$/
    )
    expect(JSON.stringify(denied)).not.match(/2012|Honus/)
    const stored = await db
      .selectFrom('tess_changes')
      .select('result')
      .where('id', '=', ids[0])
      .executeTakeFirstOrThrow()
    expect(Object.keys(stored.result as object)).deep.equals(['status'])

    // Ended and cleared, it is known by its route and its summary.
    const gone = await expirePendingChanges(db, userId)
    await clearExpiredChanges(db, userId, gone)
    const kept = await db
      .selectFrom('tess_changes')
      .select('body')
      .where('id', '=', quoted)
      .executeTakeFirstOrThrow()
    expect(kept.body).equals(null)
    expect(JSON.stringify((await read()).get(quoted))).not.match(/2012|Honus/)
    await grant()
    expect((await read()).get(quoted)?.details?.[1].value).equals(date)

    // The league is still administered, but its season is gone.
    await db.deleteFrom('seasons').where('league_id', '=', league).execute()
    const late = await propose(add(seasons[2]))
    const deleted = await read()
    for (const id of [...ids, quoted])
      expect(deleted.get(id)).deep.include({
        summary: 'Review player registration',
        body: null
      })
    expect(JSON.stringify([...deleted.values()])).not.match(/2012|Honus/)
    const lateRun = await run(late)
    expect(JSON.stringify(lateRun)).not.match(/2012|Honus/)
    await revoke()
    await db.deleteFrom('leagues').where('id', '=', league).execute()
  })

  it('hides the birth dates of stored season calls once the league is lost or the season deleted, with one read of the seasons', async () => {
    const userId = w.userId(101)
    const db = w.h.db
    const [lost, held] = ['lea_calls_lost', 'lea_calls_held']
    await db
      .insertInto('leagues')
      .values([
        { id: lost, name: 'Metro' },
        { id: held, name: 'Valley' }
      ])
      .execute()
    const seasonOf = async (id: string, league: string): Promise<void> => {
      await db
        .insertInto('seasons')
        .values({
          id,
          league_id: league,
          name: id,
          starts_on: '2027-03-01',
          ends_on: '2027-05-31',
          timezone: 'UTC'
        })
        .execute()
    }
    await seasonOf('szn_calls_lost', lost)
    await seasonOf('szn_calls_held', held)
    await db
      .insertInto('scope_roles')
      .values({
        id: randomUUID(),
        user_id: userId,
        role: 'admin',
        scope_type: 'league',
        scope_id: held,
        granted_by: userId
      })
      .execute()
    const dates = {
      szn_calls_lost: '2013-07-04',
      szn_calls_held: '2014-01-02',
      szn_calls_deleted: '2015-03-05'
    }
    const calls = Object.entries(dates)
    const messages = [
      {
        content: calls.map(([season, birthDate]) => ({
          type: 'tool_use' as const,
          id: `call_${season}`,
          name: 'confirmChange',
          input: {
            method: 'POST',
            path: `/seasons/${season}/players`,
            body: { name: { firstName: 'Honus', birthDate } }
          }
        }))
      },
      {
        content: calls.map(([season, birthDate]) => ({
          type: 'tool_result' as const,
          tool_use_id: `call_${season}`,
          content: `HTTP 409\n{"birthDate":"${birthDate}"}`
        }))
      }
    ]
    const { result, sent } = await recordStatements(
      async () => await withoutPrivateDates(db, userId, messages)
    )
    expect(sent.filter(({ text }) => text.includes('from "seasons"'))).length(1)
    for (const { content } of result) {
      const text = JSON.stringify(content)
      expect(text).includes(dates.szn_calls_held)
      expect(text).not.includes(dates.szn_calls_lost)
      expect(text).not.includes(dates.szn_calls_deleted)
      expect(text).includes(HIDDEN_BIRTH_DATE)
    }
    // No stored date, no read.
    const none = await recordStatements(
      async () =>
        await withoutPrivateDates(db, userId, [
          {
            content: [
              {
                type: 'tool_use' as const,
                id: 'call_list',
                name: 'api_get',
                input: { path: '/seasons/szn_calls_lost/players' }
              }
            ]
          }
        ])
    )
    expect(none.sent).length(0)

    // The model and the summary read them so hidden.
    await appendMessages(db, userId, [
      { role: 'user', content: [{ type: 'text', text: 'Add them' }] },
      { role: 'assistant', content: messages[0].content },
      { role: 'user', content: messages[1].content },
      { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] }
    ])
    w.model.reply(say('Noted.'))
    const turn = await w.h.request(
      'POST',
      '/me/tess/messages',
      { text: 'Thanks' },
      101
    )
    expect(turn.status).equals(200)
    w.model.reply(say('They added players.'))
    expect(await summarizeBefore(w.deps(), userId, 0)).equals(true)
    const sentToModel = w.model.messageCalls()
    expect(sentToModel).length(2)
    for (const call of sentToModel) {
      const text = JSON.stringify(call)
      expect(text).includes(dates.szn_calls_held)
      expect(text).not.includes(dates.szn_calls_lost)
      expect(text).not.includes(dates.szn_calls_deleted)
    }
    await db.deleteFrom('scope_roles').where('scope_id', '=', held).execute()
    await db
      .deleteFrom('seasons')
      .where('league_id', 'in', [lost, held])
      .execute()
    await db.deleteFrom('leagues').where('id', 'in', [lost, held]).execute()
  })

  it('runs the change once however often it is confirmed, then Tess reports it', async () => {
    const change = await propose(follow)
    w.model.reply(say('You now follow Demo Hawks.'))
    const answers = await Promise.all([confirm(change.id), confirm(change.id)])
    expect(
      answers.map(answer => answer.status).sort((a, b) => a - b)
    ).deep.equals([200, 409])
    const confirmed = asTessConfirmation(
      await answers.find(answer => answer.status === 200)!.json()
    )
    expect(confirmed.change).deep.include({ id: change.id, status: 'done' })
    expect(confirmed.messages.map(message => message.text)).deep.equals([
      'You now follow Demo Hawks.'
    ])
    expect(await followWrites()).equals(1)
    const follows = await w.h.request('GET', '/me/follows')
    expect(
      ((await follows.json()) as Array<{ id: string }>).map(group => group.id)
    ).deep.equals(['tem_account'])
    // What Tess was told, as a note that is not shown as the person's.
    const report = w.model.messageCalls().at(-1) as Block
    expect(report.messages.at(-1).content.at(-1).text).match(
      /^The user confirmed the change "Follow Demo Hawks" \(PUT \/me\/follows\/team\/tem_account\); the server answered 200: \{/
    )
    const shown = asTessConversation(
      await (await w.h.request('GET', '/me/tess')).json()
    ).messages
    expect(shown.map(message => message.role)).deep.equals([
      'user',
      'assistant',
      'assistant'
    ])
    expect(shown[1].changes[0].status).equals('done')
    // Done is done.
    const again = await confirm(change.id)
    expect(again.status).equals(409)
    expect(((await again.json()) as { message: string }).message).includes(
      'already done'
    )
  })

  it('shows a change lost mid-run as unknown, and refuses to run it again with a note to check it', async () => {
    const change = await propose(follow)
    const started = new Date()
    await w.h.db
      .updateTable('tess_changes')
      .set({ status: 'running', started_at: started })
      .execute()
    const shown = async (): Promise<string> =>
      asTessConversation(
        await (await w.h.request('GET', '/me/tess')).json()
      ).messages.flatMap(message => message.changes)[0].status
    // Within its request's deadline it may still be running.
    expect(await shown()).equals('running')
    const running = await confirm(change.id)
    expect(running.status).equals(409)
    expect(((await running.json()) as { message: string }).message).includes(
      'already running'
    )

    // Long after, a deploy or a failed update lost it.
    w.setNow(new Date(started.getTime() + LOST_AFTER_MS + 1000))
    expect(await shown()).equals('unknown')
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const lost = await confirm(change.id)
      expect(lost.status).equals(409)
      expect(((await lost.json()) as { message: string }).message).equals(
        UNKNOWN_CHANGE
      )
    }
    const row = await w.h.db
      .selectFrom('tess_changes')
      .select('status')
      .executeTakeFirstOrThrow()
    expect(row.status).equals('unknown')
    expect(await shown()).equals('unknown')
    expect(await followWrites()).equals(0)
  })

  it('records when a confirmed change began to run', async () => {
    const change = await propose(follow)
    const before = Date.now()
    expect((await confirm(change.id)).status).equals(200)
    const row = await w.h.db
      .selectFrom('tess_changes')
      .select(['status', 'started_at'])
      .executeTakeFirstOrThrow()
    expect(row.status).equals('done')
    expect(new Date(row.started_at!).getTime()).within(
      before - 1000,
      Date.now() + 1000
    )
  })

  it('answers 404 for another person’s change, and for no change at all', async () => {
    const change = await propose(follow)
    expect((await confirm(change.id, 102)).status).equals(404)
    expect((await confirm(randomUUID())).status).equals(404)
    expect((await confirm('not-a-change')).status).equals(404)
    expect(await followWrites()).equals(0)
  })

  it('answers 409 for a change past its time, and marks it expired', async () => {
    const change = await propose(follow)
    w.setNow(new Date(Date.now() + CHANGE_TTL_MS + 1000))
    const late = await confirm(change.id)
    expect(late.status).equals(409)
    expect(((await late.json()) as { message: string }).message).includes(
      'expired'
    )
    const row = await w.h.db
      .selectFrom('tess_changes')
      .select('status')
      .executeTakeFirstOrThrow()
    expect(row.status).equals('expired')
    expect(await followWrites()).equals(0)
  })

  it('stores a write the server refused as failed, with its answer', async () => {
    const change = await propose({
      ...follow,
      path: '/me/follows/team/tem_missing',
      summary: 'Follow a team that is not there'
    })
    w.model.reply(say('That did not work: the team was not found.'))
    const confirmed = asTessConfirmation(
      await (await confirm(change.id)).json()
    )
    expect(confirmed.change.status).equals('failed')
    const row = await w.h.db
      .selectFrom('tess_changes')
      .select('result')
      .executeTakeFirstOrThrow()
    expect((row.result as { status: number }).status).equals(404)
    expect(
      (w.model.messageCalls().at(-1) as Block).messages.at(-1).content.at(-1)
        .text
    ).includes('the server answered 404')
  })

  it('refuses a password change when it is proposed, so no card is shown', async () => {
    w.model.reply(
      callTools([
        {
          name: 'confirmChange',
          input: {
            method: 'PUT',
            path: '/me/account/password',
            body: { salt: 'demo', hash: 'demo' },
            summary: 'Change your password'
          }
        }
      ]),
      say('I cannot change a password. You can, on the Account page.')
    )
    await w.h.request('POST', '/me/tess/messages', {
      text: 'Change my password'
    })
    const result = (w.model.messageCalls()[1].messages.at(-1) as Block)
      .content[0]
    expect(result.is_error).equals(true)
    expect(result.content).includes('password')
    expect(
      await w.h.db.selectFrom('tess_changes').select('id').execute()
    ).deep.equals([])
    const shown = asTessConversation(
      await (await w.h.request('GET', '/me/tess')).json()
    ).messages
    expect(shown.flatMap(message => message.changes)).deep.equals([])
  })

  it('checks a stored change against the deny list again before running it', async () => {
    const change = await propose(follow)
    await w.h.db
      .updateTable('tess_changes')
      .set({ path: '/me/account/password' })
      .execute()
    w.model.reply(say('That change was refused.'))
    const confirmed = asTessConfirmation(
      await (await confirm(change.id)).json()
    )
    expect(confirmed.change.status).equals('failed')
  })

  it('keeps the change done when Tess cannot report it', async () => {
    const change = await propose(follow)
    w.model.reply({ status: 529, error: 'overloaded_error' })
    const answer = await confirm(change.id)
    expect(answer.status).equals(200)
    const confirmed = asTessConfirmation(await answer.json())
    expect(confirmed.change.status).equals('done')
    expect(confirmed.messages).deep.equals([])
  })

  it('streams a confirm whose report fails: the change shows done before, and the answer is still the change', async () => {
    const change = await propose(follow)
    w.model.reply({ status: 529, error: 'overloaded_error' })
    const response = await fetch(
      `${w.h.origin}/api/v1/me/tess/changes/${change.id}/confirm`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${w.h.tokens.get(101) ?? ''}`,
          accept: 'text/event-stream'
        }
      }
    )
    const events = await readTurnStream(response)
    expect(events.map(event => event.event)).deep.equals(['stored', 'done'])
    expect(events[0].data.change.status).equals('done')
    const confirmed = asTessConfirmation(events[1].data)
    expect(confirmed.change.status).equals('done')
    expect(confirmed.messages).deep.equals([])
    expect(await followWrites()).equals(1)
  })

  it('stores a change the server gave no answer to as unknown, and says to check it', async () => {
    const id = await proposeChange(
      w.h.db,
      w.userId(101),
      {
        method: 'PUT',
        path: '/me/slow-write',
        body: { code: '482913', lineup: 'A' },
        summary: 'Save the lineup'
      },
      new Date()
    )
    const { change, note } = await runChange(
      { ...w.deps(), loopback: { deadlineMs: 200 } },
      w.userId(101),
      w.user(101).credentials,
      id
    )
    // The request reached the server, which may yet write it.
    expect(hanging.length).equals(1)
    expect(change.status).equals('unknown')
    expect(note).includes('gave no answer, so it may or may not have happened')
    const row = await w.h.db
      .selectFrom('tess_changes')
      .select(['status', 'result', 'body', 'clears'])
      .where('id', '=', id)
      .executeTakeFirstOrThrow()
    expect(row.status).equals('unknown')
    // It has ended all the same, so its code goes.
    expect(row.body).deep.equals({ code: TESS_HIDDEN, lineup: 'A' })
    expect(row.clears).equals(false)
    expect((row.result as { status: number }).status).equals(0)
    // A hold now is refused, and runs nothing again.
    const again = await confirm(id)
    expect(again.status).equals(409)
    expect(((await again.json()) as { message: string }).message).equals(
      UNKNOWN_CHANGE
    )
    expect(hanging.length).equals(1)
  })
  it('says on the card, and to Tess, that the first scoring write gives a TBD side its placeholder, and takes it only from an app that shows it', async () => {
    const game = makeId('game')
    await w.h.db
      .insertInto('games')
      .values({
        id: game,
        home_team_id: 'tem_account',
        away_team_id: null,
        start_at: new Date(),
        timezone: 'UTC'
      })
      .execute()
    const strike = {
      method: 'POST',
      path: `/games/${game}/events`,
      body: { mode: 'live', plays: [] },
      summary: 'Strike one on Tony Gwynn'
    }
    const card = await propose(strike)
    // Her own words say nothing of it; the server's count does.
    expect(card.summary).equals('Strike one on Tony Gwynn')
    expect(card.openSides).equals(1)
    const told = JSON.stringify(w.model.calls.at(-1)?.body.messages)
    expect(told).includes('the opponent is TBD')
    expect(told).includes('the team cannot be chosen after that')
    // An app that names no open sides cannot show it: nothing runs.
    for (const answer of [
      await confirm(card.id),
      await confirmAll([card.id])
    ]) {
      expect(((await answer.json()) as { message: string }).message).equals(
        OPEN_SIDES_UPDATE
      )
      expect(answer.ok).equals(false)
    }
    const status = async (): Promise<string> =>
      (
        await w.h.db
          .selectFrom('tess_changes')
          .select('status')
          .where('id', '=', card.id)
          .executeTakeFirstOrThrow()
      ).status
    expect(await status()).equals('pending')
    // One that names them may, and the ended change says nothing more.
    w.model.reply(say('I sent it.'))
    const taken = await fetch(
      `${w.h.origin}/api/v1/me/tess/changes/${card.id}/confirm`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${w.h.tokens.get(101)!}`,
          [PROTOCOL_HEADER]: String(GAME_SOCKET_PROTOCOL),
          [SCORING_FEATURE_HEADER]: SCORING_FEATURES
        }
      }
    )
    expect(taken.status).equals(200)
    expect(await status()).not.equals('pending')
    expect(asTessConfirmation(await taken.json()).change).not.to.have.property(
      'openSides'
    )
    // Once its team is known, there is nothing to say.
    const named = makeId('team')
    await w.h.db
      .insertInto('teams')
      .values({ id: named, name: 'Demo Eagles' })
      .execute()
    await w.h.db
      .updateTable('games')
      .set({ away_team_id: named })
      .where('id', '=', game)
      .execute()
    expect(await propose(strike)).not.to.have.property('openSides')
  })

  /** Has Tess propose these changes to user 101 in one round, and answers their cards. */
  const proposeAll = async (
    inputs: Array<Record<string, unknown>>
  ): Promise<TessChange[]> => {
    w.model.reply(
      callTools(inputs.map(input => ({ name: 'confirmChange', input }))),
      say('Hold Confirm to do them.')
    )
    const response = await w.h.request('POST', '/me/tess/messages', {
      text: 'Please do them all'
    })
    expect(response.status).equals(200)
    return asTessConversation(
      await (await w.h.request('GET', '/me/tess')).json()
    ).messages.flatMap(message => message.changes)
  }
  const confirmAll = async (
    changeIds: unknown,
    gumbo = 101
  ): Promise<Response> =>
    await w.h.request('POST', '/me/tess/changes/confirm', { changeIds }, gumbo)
  const unfollow = {
    method: 'DELETE',
    path: '/me/follows/team/tem_account',
    summary: 'Stop following Demo Hawks'
  }
  const missing = {
    ...follow,
    path: '/me/follows/team/tem_missing',
    summary: 'Follow a team that is not there'
  }

  it('keeps a pre-execution refusal pending and retries only the remaining batch entry', async () => {
    limitedWrite = true
    writes = 0
    const changes = await proposeAll([
      follow,
      {
        method: 'PUT',
        path: '/me/retry-write',
        summary: 'Save the second change'
      }
    ])
    w.model.reply(say('One change can be confirmed again after six seconds.'))
    const response = await confirmAll(changes.map(change => change.id))
    expect(response.status).equals(200)
    const first = asTessConfirmations(await response.json()).changes
    expect(first.map(change => change.status)).deep.equals(['done', 'pending'])
    expect(first[1].retryAfterSec).equals(6)
    expect(writes).equals(0)
    expect(await followWrites()).equals(1)
    limitedWrite = false
    w.model.reply(say('The remaining change is done.'))
    const second = await confirmAll(
      first
        .filter(change => change.status === 'pending')
        .map(change => change.id)
    )
    expect(asTessConfirmations(await second.json()).changes[0].status).equals(
      'done'
    )
    expect(writes).equals(1)
    expect(await followWrites()).equals(1)
  })

  it('asks for a fresh proposal when a refused write cannot retry before expiry', async () => {
    const proposal = await propose({
      method: 'PUT',
      path: '/me/retry-write',
      summary: 'Save a change'
    })
    limitedWrite = true
    const row = await w.h.db
      .selectFrom('tess_changes')
      .selectAll()
      .where('id', '=', proposal.id)
      .executeTakeFirstOrThrow()
    const at = new Date(new Date(row.expires_at).getTime() - 6000)
    const { change, note } = await runChange(
      { ...w.deps(), now: () => at },
      row.user_id,
      w.user(101).credentials,
      row.id
    )
    expect(change.status).equals('expired')
    expect(change).not.to.have.property('retryAfterSec')
    expect(note).includes('fresh proposal')
    expect(
      (await changesById(w.h.db, row.user_id, [row.id], at)).get(row.id)?.status
    ).equals('expired')
  })

  it('stores a change’s details in their order and shows them on its card', async () => {
    const change = await propose({
      ...follow,
      details: { Team: ' Demo Hawks ', Notify: 'Every game', Since: 'Today' }
    })
    expect(change.details).deep.equals([
      { label: 'Team', value: 'Demo Hawks' },
      { label: 'Notify', value: 'Every game' },
      { label: 'Since', value: 'Today' }
    ])
    // None given, none shown.
    const plain = await propose({ ...follow, summary: 'Follow them again' })
    expect(plain).not.to.have.property('details')
  })

  it('asks again for details that are too many, too long or not words', async () => {
    const tooMany = Object.fromEntries(
      Array.from({ length: MAX_DETAILS + 1 }, (_, at) => [`L${at}`, 'v'])
    )
    for (const details of [
      tooMany,
      { Opponent: 'x'.repeat(MAX_DETAIL_VALUE + 1) },
      { ['L'.repeat(41)]: 'Demo Eagles' },
      { Innings: 7 },
      { Opponent: '  ' }
    ]) {
      w.model.calls.length = 0
      w.model.reply(
        callTools([{ name: 'confirmChange', input: { ...follow, details } }]),
        say('Let me try that again.')
      )
      await w.h.request('POST', '/me/tess/messages', { text: 'Follow them' })
      const result = (w.model.messageCalls()[1].messages.at(-1) as Block)
        .content[0]
      expect(result.is_error, JSON.stringify(details)).equals(true)
      expect(result.content).includes(`up to ${MAX_DETAILS}`)
    }
    expect(
      await w.h.db.selectFrom('tess_changes').select('id').execute()
    ).deep.equals([])
  })

  it('proposes at most one hold’s changes in a turn, and tells Tess to propose the rest once these are confirmed', async () => {
    const calls = Array.from({ length: MAX_BATCH + 1 }, (_, at) => ({
      name: 'confirmChange',
      input: { ...follow, summary: `Follow Demo Hawks, game ${at + 1}` }
    }))
    // Over two rounds of one turn: the last of the second is one too many.
    w.model.reply(
      callTools(calls.slice(0, MAX_BATCH - 1)),
      callTools(calls.slice(MAX_BATCH - 1)),
      say('Hold Confirm for these, and I will propose the last one then.')
    )
    const response = await w.h.request('POST', '/me/tess/messages', {
      text: 'Follow them for every game'
    })
    expect(response.status).equals(200)
    const results = (w.model.messageCalls()[2].messages.at(-1) as Block)
      .content as Block[]
    expect(results.map(result => result.is_error === true)).deep.equals([
      false,
      true
    ])
    expect(results[1].content).equals(TOO_MANY_CHANGES)
    const changes = asTessConversation(
      await (await w.h.request('GET', '/me/tess')).json()
    ).messages.flatMap(message => message.changes)
    expect(changes.length).equals(MAX_BATCH)
    // One hold confirms them all.
    w.model.reply(say('Done.'))
    const answer = await confirmAll(changes.map(change => change.id))
    expect(answer.status).equals(200)
    expect(
      asTessConfirmations(await answer.json()).changes.map(
        change => change.status
      )
    ).deep.equals(Array.from({ length: MAX_BATCH }, () => 'done'))
    // The next turn may propose again.
    w.model.calls.length = 0
    expect((await propose(follow)).status).equals('pending')
  })

  it('runs a reply’s changes in the order held, one failing leaving the rest to run, then Tess reports once', async () => {
    const changes = await proposeAll([follow, missing, unfollow])
    expect(changes.map(change => change.status)).deep.equals([
      'pending',
      'pending',
      'pending'
    ])
    w.model.calls.length = 0
    w.model.reply(say('You followed Demo Hawks and then stopped.'))
    const answer = await confirmAll(changes.map(change => change.id))
    expect(answer.status).equals(200)
    const confirmed = asTessConfirmations(await answer.json())
    expect(confirmed.changes.map(change => change.status)).deep.equals([
      'done',
      'failed',
      'done'
    ])
    expect(confirmed.messages.map(message => message.text)).deep.equals([
      'You followed Demo Hawks and then stopped.'
    ])
    // In order: followed, then no longer.
    expect(await followWrites()).equals(2)
    const follows = await w.h.request('GET', '/me/follows')
    expect((await follows.json()) as unknown[]).deep.equals([])
    // One request to the model, told of all three in one message.
    expect(w.model.messageCalls()).length(1)
    const notes = (
      (w.model.messageCalls()[0] as Block).messages.at(-1).content as Block[]
    )
      .map(block => String(block.text))
      .filter(text => text.startsWith('The user confirmed'))
    expect(notes).length(3)
    expect(notes[0]).includes('"Follow Demo Hawks"')
    expect(notes[1]).includes('the server answered 404')
    expect(notes[2]).includes('"Stop following Demo Hawks"')
    // Shown as one reply proposing them, then one report.
    const shown = asTessConversation(
      await (await w.h.request('GET', '/me/tess')).json()
    ).messages
    expect(shown.map(message => message.role)).deep.equals([
      'user',
      'assistant',
      'assistant'
    ])
    expect(shown[1].changes.map(change => change.status)).deep.equals([
      'done',
      'failed',
      'done'
    ])
    // Done is done.
    expect((await confirmAll([changes[0].id])).status).equals(409)
  })

  it('runs nothing of a batch with another person’s change, one not pending, or one past its time', async () => {
    const [first, second] = await proposeAll([follow, unfollow])
    const theirs = await proposeChange(
      w.h.db,
      w.userId(102),
      { method: 'PUT', path: '/me/follows/team/tem_account', summary: 'Mine' },
      new Date()
    )
    expect((await confirmAll([first.id, theirs])).status).equals(404)
    expect((await confirmAll([first.id, randomUUID()])).status).equals(404)
    expect((await confirmAll([first.id, 'not-a-change'])).status).equals(404)
    expect((await confirmAll([first.id], 102)).status).equals(404)
    expect((await confirmAll([first.id, first.id])).status).equals(400)
    expect((await confirmAll([])).status).equals(400)
    expect(
      (
        await confirmAll(
          Array.from({ length: MAX_BATCH + 1 }, () => randomUUID())
        )
      ).status
    ).equals(400)
    expect(await followWrites()).equals(0)

    await w.h.db
      .updateTable('tess_changes')
      .set({ status: 'failed' })
      .where('id', '=', second.id)
      .execute()
    const settled = await confirmAll([first.id, second.id])
    expect(settled.status).equals(409)
    expect(((await settled.json()) as { message: string }).message).includes(
      'already failed'
    )
    expect(await followWrites()).equals(0)

    await w.h.db
      .updateTable('tess_changes')
      .set({ status: 'pending' })
      .where('id', '=', second.id)
      .execute()
    w.setNow(new Date(Date.now() + CHANGE_TTL_MS + 1000))
    const late = await confirmAll([first.id, second.id])
    expect(late.status).equals(409)
    expect(((await late.json()) as { message: string }).message).includes(
      'expired'
    )
    const rows = await w.h.db
      .selectFrom('tess_changes')
      .select('status')
      .where('user_id', '=', w.userId(101))
      .execute()
    expect(rows.map(row => row.status)).deep.equals(['expired', 'expired'])
    expect(await followWrites()).equals(0)
  })

  it('refuses a batch with a change lost mid-run, and marks it unknown', async () => {
    const [first, second] = await proposeAll([follow, unfollow])
    const started = new Date()
    await w.h.db
      .updateTable('tess_changes')
      .set({ status: 'running', started_at: started })
      .where('id', '=', second.id)
      .execute()
    w.setNow(new Date(started.getTime() + LOST_AFTER_MS + 1000))
    const lost = await confirmAll([first.id, second.id])
    expect(lost.status).equals(409)
    expect(((await lost.json()) as { message: string }).message).equals(
      UNKNOWN_CHANGE
    )
    expect((await confirmAll([second.id])).status).equals(409)
    const row = await w.h.db
      .selectFrom('tess_changes')
      .select('status')
      .where('id', '=', second.id)
      .executeTakeFirstOrThrow()
    expect(row.status).equals('unknown')
    expect(await followWrites()).equals(0)
  })

  it('streams a batch: each change as it ended first, then Tess’s one report', async () => {
    const changes = await proposeAll([follow, unfollow])
    w.model.reply(say('Both done.'))
    const response = await fetch(
      `${w.h.origin}/api/v1/me/tess/changes/confirm`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${w.h.tokens.get(101) ?? ''}`,
          accept: 'text/event-stream',
          'content-type': 'application/json'
        },
        body: JSON.stringify({
          changeIds: changes.map(change => change.id),
          clientId: 'm-batch-1'
        })
      }
    )
    const events = (await readTurnStream(response)).filter(
      event => event.event !== 'comment'
    )
    expect(
      events
        .map(event => event.event)
        .filter((name, at, all) => at === 0 || all[at - 1] !== name)
    ).deep.equals(['stored', 'text', 'done'])
    expect(
      (events[0].data.changes as TessChange[]).map(change => [
        change.id,
        change.status
      ])
    ).deep.equals(changes.map(change => [change.id, 'done']))
    expect(events[0].data.messages).deep.equals([])
    const done = asTessConfirmations(events.at(-1)!.data)
    expect(done.changes).deep.equals(events[0].data.changes)
    expect(done.messages.map(message => message.text)).deep.equals([
      'Both done.'
    ])
    // Written once the response has finished.
    const audited = async (): Promise<unknown[]> =>
      await w.h.db
        .selectFrom('audit_log')
        .select(['entity_type', 'entity_id'])
        .where('entity_type', '=', 'tess_change')
        .execute()
    for (let tries = 0; (await audited()).length === 0 && tries < 100; tries++)
      await new Promise(resolve => setTimeout(resolve, 20))
    expect(await audited()).deep.includes({
      entity_type: 'tess_change',
      entity_id: changes.map(change => change.id).join(',')
    })
  })

  it('keeps a batch done when Tess cannot report it', async () => {
    const changes = await proposeAll([follow, unfollow])
    w.model.reply({ status: 529, error: 'overloaded_error' })
    const answer = await confirmAll(changes.map(change => change.id))
    expect(answer.status).equals(200)
    const confirmed = asTessConfirmations(await answer.json())
    expect(confirmed.changes.map(change => change.status)).deep.equals([
      'done',
      'done'
    ])
    expect(confirmed.messages).deep.equals([])
  })
  it('goes on with the batch when a change cannot run after all, and says it did not', async () => {
    const proposed = new Date()
    const path = '/me/follows/team/tem_account'
    const ids = [
      await proposeChange(
        w.h.db,
        w.userId(101),
        { method: 'DELETE', path, summary: 'Stop following Demo Hawks' },
        proposed
      ),
      await proposeChange(
        w.h.db,
        w.userId(101),
        { method: 'PUT', path, summary: 'Follow Demo Hawks' },
        proposed
      )
    ]
    // Checked whole, the first runs, and the second is taken meanwhile.
    const deps = w.deps()
    const ran = await runChanges(
      {
        ...deps,
        loopback: {
          fetch: async (input, init) => {
            await w.h.db
              .updateTable('tess_changes')
              .set({ status: 'failed' })
              .where('id', '=', ids[1])
              .execute()
            return await fetch(input, init)
          }
        }
      },
      w.userId(101),
      w.user(101).credentials,
      ids
    )
    expect(ran.map(({ change }) => change.status)).deep.equals([
      'done',
      'failed'
    ])
    expect(ran[1].note).equals(
      'The change "Follow Demo Hawks" (PUT /me/follows/team/tem_account) did not run: This change is already failed'
    )
  })

  it('runs a batch accepted whole as a whole, though its time passes between its first change and its last', async () => {
    const proposed = new Date()
    const path = '/me/follows/team/tem_account'
    const ids = [
      await proposeChange(
        w.h.db,
        w.userId(101),
        { method: 'DELETE', path, summary: 'Stop following Demo Hawks' },
        proposed
      ),
      await proposeChange(
        w.h.db,
        w.userId(101),
        { method: 'PUT', path, summary: 'Follow Demo Hawks' },
        proposed
      )
    ]
    // Confirmed just in time; any later look at the clock is past the limit.
    const late = new Date(proposed.getTime() + CHANGE_TTL_MS + 1000)
    const times = [new Date(proposed.getTime() + CHANGE_TTL_MS - 1000)]
    const ran = await runChanges(
      { ...w.deps(), now: () => times.shift() ?? late },
      w.userId(101),
      w.user(101).credentials,
      ids
    )
    expect(ran.map(({ change }) => change.status)).deep.equals(['done', 'done'])
    expect(ran[1].note).match(/^The user confirmed the change "Follow/)
    // withAudit writes each row once its response has gone, so the second
    // one can land after runChanges returns: wait for it.
    await eventually('both follow writes audited', followWrites, n => n >= 2)
    expect(await followWrites()).equals(2)
  })

  it('marks each change of a long batch as starting when it starts, so one running is not shown lost', async () => {
    // The batch was confirmed longer ago than a run can take; its second
    // change starts now, by the real clock.
    const confirmed = new Date(Date.now() - LOST_AFTER_MS - 5000)
    const path = '/me/follows/team/tem_account'
    const ids = [
      await proposeChange(
        w.h.db,
        w.userId(101),
        { method: 'DELETE', path, summary: 'Stop following Demo Hawks' },
        confirmed
      ),
      await proposeChange(
        w.h.db,
        w.userId(101),
        { method: 'PUT', path, summary: 'Follow Demo Hawks' },
        confirmed
      )
    ]
    const times = [confirmed]
    // What a reopened chat is shown while the second change's request is out.
    let shownMidRun: TessChange | undefined
    let requests = 0
    const ran = await runChanges(
      {
        ...w.deps(),
        now: () => times.shift() ?? new Date(),
        loopback: {
          fetch: async (input, init) => {
            if (++requests === 2)
              shownMidRun = (
                await changesById(w.h.db, w.userId(101), [ids[1]])
              ).get(ids[1])
            return await fetch(input, init)
          }
        }
      },
      w.userId(101),
      w.user(101).credentials,
      ids
    )
    expect(shownMidRun?.status).equals('running')
    expect(ran.map(({ change }) => change.status)).deep.equals(['done', 'done'])
    const started = await w.h.db
      .selectFrom('tess_changes')
      .select('started_at')
      .where('id', '=', ids[1])
      .executeTakeFirstOrThrow()
    expect(new Date(started.started_at!).getTime()).greaterThan(
      confirmed.getTime() + LOST_AFTER_MS
    )
  })

  /** Two changes proposed to user 101 now: unfollow, then follow. */
  const proposeTwo = async (): Promise<string[]> => {
    const path = '/me/follows/team/tem_account'
    const proposed = new Date()
    return [
      await proposeChange(
        w.h.db,
        w.userId(101),
        { method: 'DELETE', path, summary: 'Stop following Demo Hawks' },
        proposed
      ),
      await proposeChange(
        w.h.db,
        w.userId(101),
        { method: 'PUT', path, summary: 'Follow Demo Hawks' },
        proposed
      )
    ]
  }
  const statusOf = async (id: string): Promise<string> =>
    (
      await w.h.db
        .selectFrom('tess_changes')
        .select('status')
        .where('id', '=', id)
        .executeTakeFirstOrThrow()
    ).status

  it('stores the last change of a batch as unknown when its run breaks off, and keeps the rest', async () => {
    const ids = await proposeTwo()
    // The first change's request goes out; the second's breaks off once it
    // is running, as a database error would.
    let origins = 0
    const deps = w.deps()
    const ran = await runChanges(
      {
        ...deps,
        origin: () => {
          if (++origins > 1) throw new Error('connection reset')
          return deps.origin()
        }
      },
      w.userId(101),
      w.user(101).credentials,
      ids
    )
    expect(ran.map(({ change }) => change.status)).deep.equals([
      'done',
      'unknown'
    ])
    expect(ran[0].note).match(/^The user confirmed the change "Stop following/)
    expect(ran[1].note).equals(
      `The change "Follow Demo Hawks" (PUT /me/follows/team/tem_account) may or may not have run: ${UNKNOWN_CHANGE}`
    )
    expect(await statusOf(ids[1])).equals('unknown')
  })

  it('stores the last change of a batch as failed when it breaks off before it runs', async () => {
    const ids = await proposeTwo()
    // The batch's read and the first change's go; the second's throws.
    let reads = 0
    const deps = w.deps()
    const db = new Proxy(deps.db, {
      get: (target, key) => {
        const value: unknown = Reflect.get(target, key, target)
        if (typeof value !== 'function') return value
        const method = value as (...args: unknown[]) => unknown
        return (...args: unknown[]) => {
          if (key === 'selectFrom' && ++reads > 2)
            throw new Error('connection reset')
          return method.apply(target, args)
        }
      }
    })
    const ran = await runChanges(
      { ...deps, db },
      w.userId(101),
      w.user(101).credentials,
      ids
    )
    expect(ran.map(({ change }) => change.status)).deep.equals([
      'done',
      'failed'
    ])
    expect(ran[1].note).equals(
      'The change "Follow Demo Hawks" (PUT /me/follows/team/tem_account) did not run: something went wrong before it could.'
    )
    expect(await statusOf(ids[1])).equals('failed')
  })

  describe('clearing what must not outlive a change', function () {
    const CODE = { email: 'casey@example.com', code: '482913' }
    const HIDDEN = { ...CODE, code: TESS_HIDDEN }
    const past = new Date(Date.now() - CHANGE_TTL_MS - 60000)

    /** A change to user `gumbo`'s with a code in it, proposed at `at`. */
    const coded = async (at = new Date(), gumbo = 101): Promise<string> =>
      await proposeChange(
        w.h.db,
        w.userId(gumbo),
        {
          method: 'PUT',
          path: '/me/retry-write',
          body: CODE,
          summary: 'Merge the other account'
        },
        at
      )
    const rowOf = async (
      id: string
    ): Promise<{ status: string; body: unknown; clears: boolean }> =>
      await w.h.db
        .selectFrom('tess_changes')
        .select(['status', 'body', 'clears'])
        .where('id', '=', id)
        .executeTakeFirstOrThrow()

    it('keeps the body of a change returned to pending, runs it, and clears it then', async () => {
      const id = await coded()
      const run = async (now: Date): Promise<TessChange> =>
        (
          await runChange(
            { ...w.deps(), now: () => now },
            w.userId(101),
            w.user(101).credentials,
            id
          )
        ).change
      limitedWrite = true
      writes = 0
      expect((await run(new Date())).status).equals('pending')
      expect(await rowOf(id)).deep.equals({
        status: 'pending',
        body: CODE,
        clears: true
      })
      limitedWrite = false
      const done = await run(new Date(Date.now() + 10000))
      expect(done.status).equals('done')
      expect(done.body).deep.equals(HIDDEN)
      expect(writes).equals(1)
      expect(await rowOf(id)).deep.equals({
        status: 'done',
        body: HIDDEN,
        clears: false
      })
    })

    it('clears a change refused as past its time, and one lost mid-run', async () => {
      const late = await coded(past)
      expect((await confirm(late)).status).equals(409)
      expect(await rowOf(late)).deep.equals({
        status: 'expired',
        body: HIDDEN,
        clears: false
      })
      const batch = await coded(past)
      expect(
        (
          await w.h.request('POST', '/me/tess/changes/confirm', {
            changeIds: [batch]
          })
        ).status
      ).equals(409)
      expect((await rowOf(batch)).body).deep.equals(HIDDEN)
      for (const route of ['confirm one', 'confirm all']) {
        const gone = await coded()
        await w.h.db
          .updateTable('tess_changes')
          .set({
            status: 'running',
            started_at: new Date(Date.now() - LOST_AFTER_MS - 1000)
          })
          .where('id', '=', gone)
          .execute()
        const answer =
          route === 'confirm one'
            ? await confirm(gone)
            : await w.h.request('POST', '/me/tess/changes/confirm', {
                changeIds: [gone]
              })
        expect(answer.status, route).equals(409)
        expect(await rowOf(gone), route).deep.equals({
          status: 'unknown',
          body: HIDDEN,
          clears: false
        })
      }
    })

    it('sweeps what is past its time, in batches, and passes over a person whose turn is running', async () => {
      const waiting = await coded(past)
      const more = [await coded(past), await coded(past)]
      const lost = await coded(past)
      const game = await proposeChange(
        w.h.db,
        w.userId(101),
        {
          method: 'POST',
          path: '/games/gam_1/events',
          body: { plays: [1, 2] },
          plays: 2,
          summary: 'Post the game'
        },
        past
      )
      const inTime = await coded()
      const theirs = await coded(past, 102)
      const set = async (
        id: string,
        status: 'expired' | 'running'
      ): Promise<void> => {
        await w.h.db
          .updateTable('tess_changes')
          .set({ status })
          .where('id', '=', id)
          .execute()
      }
      await set(more[0], 'expired')
      await set(lost, 'running')
      const turn = async (until: string | null): Promise<void> => {
        await w.h.db
          .insertInto('tess_conversations')
          .values({ user_id: w.userId(102) })
          .onConflict(on => on.column('user_id').doNothing())
          .execute()
        await w.h.db
          .updateTable('tess_conversations')
          .set({
            turn_until:
              until == null
                ? null
                : sql<Date>`now() + ${sql.lit(until)}::interval`
          })
          .where('user_id', '=', w.userId(102))
          .execute()
      }
      await turn('1 minute')
      expect(await clearPastChanges(w.h.db, 2)).equals(5)
      for (const id of [waiting, ...more])
        expect(await rowOf(id)).deep.equals({
          status: 'expired',
          body: HIDDEN,
          clears: false
        })
      expect(await rowOf(lost)).deep.equals({
        status: 'unknown',
        body: HIDDEN,
        clears: false
      })
      expect(await rowOf(game)).deep.equals({
        status: 'expired',
        body: null,
        clears: false
      })
      const kept = { status: 'pending', body: CODE, clears: true }
      expect(await rowOf(inTime)).deep.equals(kept)
      expect(await rowOf(theirs)).deep.equals(kept)
      expect(await clearPastChanges(w.h.db)).equals(0)

      // A turn whose worker died has let go once its claim lapses.
      await turn('-1 second')
      expect(await clearPastChanges(w.h.db)).equals(1)
      expect((await rowOf(theirs)).status).equals('expired')
    })

    it('reads none of the changes an earlier sweep cleared, however many there are', async () => {
      interface Node {
        'Node Type': string
        'Index Name'?: string
        'Relation Name'?: string
        'Actual Rows': number
        'Rows Removed by Filter'?: number
        Plans?: Node[]
      }
      /** The rows the sweep's own read takes from the table, and through what. */
      const scan = async (): Promise<{ index?: string; rows: number }> => {
        await sql`analyze tess_changes`.execute(w.h.db)
        const [answer] = await changesToClear(w.h.db).explain<{
          'QUERY PLAN': Array<{ Plan: Node }>
        }>('json', sql`analyze`)
        const nodes = (node: Node): Node[] => [
          node,
          ...(node.Plans ?? []).flatMap(nodes)
        ]
        const found = nodes(answer['QUERY PLAN'][0].Plan).filter(
          node => node['Relation Name'] === 'tess_changes'
        )
        expect(found.length).equals(1)
        return {
          index: found[0]['Index Name'],
          rows:
            found[0]['Actual Rows'] + (found[0]['Rows Removed by Filter'] ?? 0)
        }
      }
      for (const count of [300, 3000]) {
        await sql`
          insert into tess_changes
            (id, user_id, method, path, body, summary, expires_at, clears)
          select gen_random_uuid(), ${w.userId(101)}, 'PUT', '/me/retry-write',
            ${JSON.stringify(CODE)}::jsonb, 'Merge', ${past}, true
          from generate_series(1, ${sql.lit(count)})
        `.execute(w.h.db)
        expect((await scan()).rows).greaterThan(0)
        expect(await clearPastChanges(w.h.db)).equals(count)
        expect(await scan()).deep.equals({
          index: 'tess_changes_clears',
          rows: 0
        })
      }
    })

    it('sweeps as it starts and then again and again, says what it did, and goes on after an error', async () => {
      const first = await coded(past)
      const said: string[] = []
      const stop = startTessClearing(
        w.h.db,
        message => {
          said.push(message)
        },
        20
      )
      try {
        const cleared = async (id: string): Promise<boolean> =>
          !(await rowOf(id)).clears
        await eventually(
          'the first sweep',
          async () => await cleared(first),
          v => v
        )
        const second = await coded(past)
        await eventually(
          'a later sweep',
          async () => await cleared(second),
          v => v
        )
      } finally {
        stop()
      }
      await eventually(
        'both told',
        async () => said.length,
        n => n >= 2
      )
      expect(said).deep.equals([
        "cleared 1 of Tess's unconfirmed changes",
        "cleared 1 of Tess's unconfirmed changes"
      ])

      const failures: string[] = []
      const broken = {
        updateTable: () => {
          throw new Error('no database')
        }
      }
      const stopBroken = startTessClearing(
        broken as never,
        message => {
          failures.push(message)
        },
        5
      )
      await eventually(
        'two failures',
        async () => failures.length,
        n => n >= 2
      )
      stopBroken()
      expect(failures[0]).equals("clearing Tess's changes: Error: no database")
    })
  })
})
