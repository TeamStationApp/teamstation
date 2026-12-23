import type { AddressInfo } from 'node:net'

import { expect } from 'chai'
import express from 'express'
import type { KyselyPlugin } from 'kysely'
import { after, before, beforeEach, describe, it } from 'mocha'

import {
  asTessAttachment,
  asTessConversation,
  asTessMessage,
  TeamStationClient,
  TESS_MAX_IMAGE_BYTES as MAX_IMAGE_BYTES
} from '../../common/api'
import type { EnrollmentReview } from '../../common/assessmentEnrollment'
import { HttpError } from '../../common/errors'
import { userIdOfGumbo } from '../../common/userId'
import { sseOf, streamEvents } from '../../test/anthropicStream'
import {
  type FakeAnthropic,
  fakeAnthropic,
  text,
  tool
} from '../../test/fakeAnthropic'
import { type NodeInstance, nodeInstance } from '../../test/nodeInstance'
import { databaseUrlOf } from '../../test/screenScopeNotices'
import { tessEnrollmentJourney } from '../../test/tessEnrollmentJourney'
import {
  callTools,
  readTurnStream,
  say,
  type TessWorld,
  tessWorld,
  TEST_SETTINGS,
  type TurnStreamEvent
} from '../../test/tessFakes'
import { eventually } from '../../test/testTime'
import { hashToken, makeToken } from '../auth/tokens'
import { jsonBody } from '../jsonBody'
import { TESS_HEADER, withActor } from '../middleware/withAuth'
import { errorHandler } from '../middleware/withErrors'
import type { TurnEvents } from '../tess/agent'
import { ownedAttachments } from '../tess/attachments'
import { contextLimits } from '../tess/compaction'
import {
  appendMessages,
  loadConversation,
  saveContextTokens
} from '../tess/conversation'
import { runTool } from '../tess/tools'
import { weekStartUtc } from '../tess/usage'
import { KEEP_ALIVE_MS, tessRoutes, turnStream } from './tess'

const PNG = Buffer.concat([
  Buffer.from('89504e470d0a1a0a', 'hex'),
  Buffer.from('pixels')
])

/**
 * Tess's routes under `/me/tess`, end to end through the real middleware:
 * a session, the body limits, the conversation and the client's methods.
 */
describe("Tess's routes", function () {
  this.timeout(60000)
  let w: TessWorld
  let off: TessWorld

  before(async () => {
    w = await tessWorld()
    off = await tessWorld({ settings: null })
  })
  after(async () => {
    await w?.close()
    await off?.close()
  })
  beforeEach(async () => {
    for (const table of [
      'tess_messages',
      'tess_attachments',
      'tess_conversations',
      'tess_changes',
      'tess_chat_asks',
      'tess_usage_weeks'
    ] as const)
      await w.h.db.deleteFrom(table).execute()
    expect(w.model.pending()).equals(0)
    w.model.reset()
  })

  const client = (gumbo = 101): TeamStationClient =>
    new TeamStationClient({
      baseUrl: `${w.h.origin}/api/v1`,
      token: w.h.tokens.get(gumbo)
    })

  const createRegistration = async (
    leagueId: string,
    assessmentId: string
  ): Promise<void> => {
    const user = w.userId(101)
    await w.h.db
      .insertInto('leagues')
      .values({ id: leagueId, name: 'Spring league' })
      .execute()
    await w.h.db
      .insertInto('scope_roles')
      .values({
        id: leagueId + '-admin',
        user_id: user,
        role: 'admin',
        scope_type: 'league',
        scope_id: leagueId,
        granted_by: user
      })
      .execute()
    const seasonId = 'szn_' + leagueId
    await w.h.db
      .insertInto('seasons')
      .values({
        id: seasonId,
        league_id: leagueId,
        name: 'Demo Spring',
        starts_on: '2027-03-01',
        ends_on: '2027-06-30',
        timezone: 'UTC'
      })
      .execute()
    await client().assessments.create(leagueId, {
      id: assessmentId,
      seasonId,
      name: 'Spring registration'
    })
  }
  it('reviews an attachment through separate conversation turns and enrolls only each confirmed registration', async () => {
    const leagueId = 'enrollment-league'
    const assessmentId = 'enrollment-day'
    await createRegistration(leagueId, assessmentId)
    const path =
      '/leagues/' +
      leagueId +
      '/assessments/' +
      assessmentId +
      '/enrollment/commit'
    w.model.reply(
      callTools([
        {
          name: 'preview_assessment_enrollment',
          input: {
            leagueId,
            assessmentId,
            rows: [
              {
                rowKey: '1',
                firstName: 'Willie',
                lastName: 'Stargell',
                number: 43,
                birthDate: '08/09/2015'
              }
            ]
          }
        }
      ]),
      body => {
        expect(body.messages.at(-1).content[0].content).includes(
          'Ask the organizer'
        )
        return say('Should the dates use day/month/year or month/day/year?')
      }
    )
    let table = ''
    for (const offset of [0, 1]) {
      w.model.reply(
        body => {
          const messages = body.messages as Array<{
            content: Array<{ type: string; text?: string }>
          }>
          const attachment = messages
            .flatMap(m => m.content)
            .find(
              b =>
                b.text?.startsWith('Attachment Spring registrations.json') ===
                true
            )
          if (attachment?.text != null)
            table = attachment.text.slice(attachment.text.indexOf('\n') + 1)
          expect(table).includes('"Bib"')
          expect(
            body.tools.map((tool: { name: string }) => tool.name)
          ).includes('read_registration_rows')
          return callTools([
            {
              name: 'read_registration_rows',
              input: { text: table, offset, limit: 1 }
            }
          ])
        },
        body => {
          const page = JSON.parse(body.messages.at(-1).content[0].content) as {
            columns: string[]
            rows: Array<{ position: number; cells: string[] }>
          }
          const [row] = page.rows
          const get = (key: string): string =>
            row.cells[page.columns.indexOf(key)]
          return callTools([
            {
              name: 'preview_assessment_enrollment',
              input: {
                leagueId,
                assessmentId,
                dateOrder: 'DMY',
                rows: [
                  {
                    rowKey: String(row.position),
                    firstName: get('Given'),
                    lastName: get('Family'),
                    number: Number(get('Bib')),
                    birthDate: get('Birth')
                  }
                ]
              }
            }
          ])
        },
        body => {
          const text = String(body.messages.at(-1).content[0].content)
          expect(text).match(/^HTTP 200\n/)
          const [row] = JSON.parse(text.slice(text.indexOf('\n') + 1))
            .rows as Array<{
            firstName: string
            lastName: string
            review: string
          }>
          expect(row.review).to.have.length.greaterThan(0)
          return callTools([
            {
              name: 'confirmChange',
              input: {
                method: 'POST',
                path,
                summary: 'Enroll ' + row.firstName + ' ' + row.lastName,
                details: { Player: row.firstName + ' ' + row.lastName },
                body: {
                  key: 'enroll-batch-' + offset,
                  rows: [{ ...row, action: 'create' }]
                }
              }
            }
          ])
        },
        say('Review this registration before confirming.'),
        say('That registration is complete.')
      )
    }
    const ids = await tessEnrollmentJourney(client(), leagueId, assessmentId)
    expect(
      await w.h.db
        .selectFrom('users')
        .select(['first_name', 'last_name'])
        .where('id', 'in', ids)
        .orderBy('first_name')
        .execute()
    ).deep.eq([
      { first_name: 'Satchel', last_name: 'Paige' },
      { first_name: 'Willie', last_name: 'Stargell' }
    ])
    expect(
      await w.h.db
        .selectFrom('memberships')
        .select('id')
        .where('user_id', 'in', ids)
        .execute()
    ).deep.eq([])
  })

  it('maps birth-date cells from uploaded CSV and TSV files through preview and separate confirmations', async () => {
    const leagueId = 'text-registrations'
    const assessmentId = 'text-review'
    await createRegistration(leagueId, assessmentId)
    const api = client()
    const ctx = {
      db: w.h.db,
      origin: w.h.origin,
      userId: w.userId(101),
      credentials: { authorization: 'Bearer ' + w.h.tokens.get(101)! },
      now: new Date(),
      proposals: { count: 0 },
      startedAt: new Date().toISOString()
    }
    const tool = async (
      name: string,
      input: Record<string, unknown>
    ): Promise<Awaited<ReturnType<typeof runTool>>> =>
      await runTool(ctx, { id: 'tool', type: 'tool_use', name, input })
    for (const [extension, mediaType, table, expected] of [
      [
        'csv',
        'text/csv',
        'Given,Surname,DOB\nHank,Aaron,"Aug. 14, 2015"',
        '2015-08-14'
      ],
      [
        'tsv',
        'text/tab-separated-values',
        'Given\tSurname\tDOB\nOzzie\tSmith\t16/08/2015',
        '2015-08-16'
      ]
    ]) {
      const file = await api.uploadTessAttachment({
        name: 'Players.' + extension,
        mediaType,
        data: Buffer.from(table).toString('base64')
      })
      const parsed = await tool('read_registration_rows', {
        attachmentId: file.id
      })
      const page = JSON.parse(parsed.result.content as string) as {
        format: string
        rows: Array<{ position: number; cells: string[] }>
      }
      expect(page.format).eq(extension)
      const [
        {
          position,
          cells: [firstName, lastName, birthDate]
        }
      ] = page.rows
      const reviewed = await tool('preview_assessment_enrollment', {
        leagueId,
        assessmentId,
        rows: [{ rowKey: String(position), firstName, lastName, birthDate }]
      })
      expect(reviewed.result.is_error).not.eq(true)
      const [row] = (
        JSON.parse((reviewed.result.content as string).slice(9)) as {
          rows: EnrollmentReview[]
        }
      ).rows
      expect(row.birthDate).eq(expected)
      const change = await tool('confirmChange', {
        method: 'POST',
        path:
          '/leagues/' +
          leagueId +
          '/assessments/' +
          assessmentId +
          '/enrollment/commit',
        summary: 'Enroll this player',
        body: {
          key: 'upload-' + extension,
          rows: [{ ...row, action: 'create' }]
        }
      })
      const before = (await api.assessments.detail(leagueId, assessmentId))
        .players
      w.model.reply(say('The registration is complete.'))
      const result = await api.confirmTessChange(change.changeId!)
      expect(result.change.details).to.deep.include({
        label: 'Birth date',
        value: expected
      })
      expect(result.change.status).eq('done')
      const after = (
        await api.assessments.detail(leagueId, assessmentId)
      ).players.filter(
        p => !before.some(existing => existing.userId === p.userId)
      )
      expect(after).length(1)
      expect(
        (await api.leaguePlayerRegistration(leagueId, after[0].userId))
          .birthDate
      ).eq(expected)
    }
  })
  it('needs a session on every route', async () => {
    for (const [method, path] of [
      ['GET', '/me/tess'],
      ['POST', '/me/tess/messages'],
      ['POST', '/me/tess/attachments'],
      ['POST', '/me/tess/changes/00000000-0000-4000-8000-000000000001/confirm'],
      ['POST', '/me/tess/changes/confirm'],
      [
        'POST',
        '/me/tess/chat-asks/00000000-0000-4000-8000-000000000001/answer'
      ],
      ['POST', '/me/tess/stop'],
      ['GET', '/me/tess/usage']
    ] as const) {
      const answer = await w.h.request(
        method,
        path,
        method === 'GET' ? undefined : {},
        null
      )
      expect(answer.status, `${method} ${path}`).equals(401)
    }
  })

  it('answers 503 on every route when the server has no key for Tess', async () => {
    for (const [method, path] of [
      ['GET', '/me/tess'],
      ['POST', '/me/tess/messages'],
      ['POST', '/me/tess/attachments'],
      ['POST', '/me/tess/changes/00000000-0000-4000-8000-000000000001/confirm'],
      ['POST', '/me/tess/changes/confirm'],
      [
        'POST',
        '/me/tess/chat-asks/00000000-0000-4000-8000-000000000001/answer'
      ],
      ['POST', '/me/tess/stop'],
      ['GET', '/me/tess/usage']
    ] as const) {
      const answer = await off.h.request(
        method,
        path,
        method === 'GET' ? undefined : { text: 'Hi' }
      )
      expect(answer.status, `${method} ${path}`).equals(503)
    }
  })

  it('refuses a machine token, and a request Tess’s own tools sent', async () => {
    const token = makeToken()
    await w.h.db
      .insertInto('api_tokens')
      .values({
        id: 'tok_machine',
        user_id: w.userId(101),
        label: 'A script',
        token_hash: hashToken(token)
      })
      .execute()
    const machine = await w.h.request('GET', '/me/tess', undefined, token)
    expect(machine.status).equals(403)
    const own = await fetch(`${w.h.origin}/api/v1/me/tess`, {
      headers: {
        authorization: `Bearer ${w.h.tokens.get(101) ?? ''}`,
        [TESS_HEADER]: '1'
      }
    })
    expect(own.status).equals(403)
  })

  it('holds a conversation: send, read back, and the week’s usage', async () => {
    const api = client()
    expect(await api.tess()).deep.equals({
      available: true,
      messages: [],
      contextTokens: 0,
      answering: false
    })
    w.model.reply(
      say('Hello!', {
        input_tokens: 200,
        cache_creation_input_tokens: 600,
        cache_read_input_tokens: 400,
        output_tokens: 7
      })
    )
    const sent = await api.sendTessMessage('Hi Tess', {
      screen: {
        path: '/teams/tem_account',
        title: 'Demo Hawks',
        stack: [{ path: '/', title: 'Home' }]
      }
    })
    expect(sent.map(message => [message.role, message.text])).deep.equals([
      ['user', 'Hi Tess'],
      ['assistant', 'Hello!']
    ])
    // The screen goes with the message, not in the system prompt.
    const [request] = w.model.messageCalls()
    expect(JSON.stringify(request.system)).not.includes('tem_account"')
    expect(request.messages.at(-1).content.at(-1).text).includes(
      '"path":"/teams/tem_account"'
    )

    const conversation = await api.tess()
    expect(conversation.messages).deep.equals(sent)
    // The request and its answer, which the next request holds.
    expect(conversation.contextTokens).equals(1207)
    expect(await api.tessUsage()).deep.equals([
      {
        weekStart: weekStartUtc(new Date()),
        inputTokens: 1200,
        outputTokens: 7,
        cacheReadTokens: 400,
        cacheWriteTokens: 600,
        requests: 1
      }
    ])
    // Another person sees their own, empty, conversation.
    expect((await client(102).tess()).messages).deep.equals([])
  })

  it('says whether Tess is answering, and shows a message with the id the app sent it with', async () => {
    // A reply that takes as long as the test lets it, as a long turn does
    // while the app's request has given up waiting.
    let answer: () => void = () => undefined
    const answered = new Promise<void>(resolve => {
      answer = resolve
    })
    w.model.reply(async () => {
      await answered
      return say('Here it is.')
    })
    const sending = client().sendTessMessage('A long question', {
      clientId: 'msg-1'
    })
    let conversation = await client().tess()
    for (let tries = 0; conversation.messages.length === 0; tries += 1) {
      expect(tries).lessThan(200)
      await new Promise(resolve => setTimeout(resolve, 10))
      conversation = await client().tess()
    }
    expect(conversation.answering).equals(true)
    // The running turn is named, for an app opened meanwhile to stop it.
    expect(conversation.turnClientId).equals('msg-1')
    expect(conversation.messages).length(1)
    expect(conversation.messages[0]).deep.include({
      text: 'A long question',
      clientId: 'msg-1'
    })
    // Another person's conversation is not held.
    const other = await client(102).tess()
    expect(other.answering).equals(false)
    expect(other).not.to.have.property('turnClientId')
    answer()
    await sending
    conversation = await client().tess()
    expect(conversation.answering).equals(false)
    expect(conversation).not.to.have.property('turnClientId')
    expect(conversation.messages.map(message => message.text)).deep.equals([
      'A long question',
      'Here it is.'
    ])
    // Tess's reply carries none.
    expect(conversation.messages[1]).not.to.have.property('clientId')
    // The model never sees it.
    expect(JSON.stringify(w.model.messageCalls())).not.includes('msg-1')
  })

  it('names no running turn once its claim has lapsed', async () => {
    // A worker that died mid-turn left its claim and its id behind.
    await w.h.db
      .insertInto('tess_conversations')
      .values({
        user_id: w.userId(101),
        turn_owner: '00000000-0000-4000-8000-000000000009',
        turn_until: new Date(Date.now() - 1000),
        turn_client_id: 'm-lapsed'
      })
      .execute()
    const conversation = await client().tess()
    expect(conversation.answering).equals(false)
    expect(conversation).not.to.have.property('turnClientId')
  })

  it('answers the new message and everything after it, Tess’s tool rounds as one reply', async () => {
    w.model.reply(say('First answer.'))
    await client().sendTessMessage('First')
    w.model.reply(
      callTools([
        {
          name: 'confirmChange',
          input: {
            method: 'PUT',
            path: '/me/follows/team/tem_account',
            summary: 'Follow Demo Hawks'
          }
        }
      ]),
      say('Hold Confirm to follow them.')
    )
    const sent = await client().sendTessMessage('Follow the Hawks')
    expect(sent).length(2)
    expect(sent[1].text).equals('Let me check.\n\nHold Confirm to follow them.')
    expect(sent[1].changes.map(change => change.summary)).deep.equals([
      'Follow Demo Hawks'
    ])
    // A client id names the confirm's turn, for a stop; a malformed one is
    // refused before the change runs.
    const refused = await w.h.request(
      'POST',
      `/me/tess/changes/${sent[1].changes[0].id}/confirm`,
      { clientId: 'not an id' },
      101
    )
    expect(refused.status).equals(400)
    const confirmed = await client().confirmTessChange(sent[1].changes[0].id, {
      clientId: 'm-confirm-1'
    })
    expect(confirmed.change.status).equals('done')
  })

  it('confirms a reply’s changes by one request, as JSON and streamed, its client id naming the turn', async () => {
    const follow = (id: string): { name: string; input: unknown } => ({
      name: 'confirmChange',
      input: {
        method: 'PUT',
        path: `/me/follows/team/${id}`,
        summary: `Follow ${id}`,
        details: { Team: 'Demo Hawks', When: 'Now' }
      }
    })
    w.model.reply(
      callTools([follow('tem_account'), follow('tem_account')]),
      say('Hold Confirm to follow them.')
    )
    const sent = await client().sendTessMessage('Follow the Hawks twice')
    const ids = sent[1].changes.map(change => change.id)
    expect(sent[1].changes[1].details).deep.equals([
      { label: 'Team', value: 'Demo Hawks' },
      { label: 'When', value: 'Now' }
    ])
    // Malformed: no ids, or a client id that is not one.
    for (const body of [
      {},
      { changeIds: 'all' },
      { changeIds: ids, clientId: 'not an id' }
    ])
      expect(
        (await w.h.request('POST', '/me/tess/changes/confirm', body, 101))
          .status,
        JSON.stringify(body)
      ).equals(400)
    w.model.reply(say('You follow Demo Hawks.'))
    const confirmed = await client().confirmTessChanges([ids[0]], {
      clientId: 'm-all-1'
    })
    expect(confirmed.changes.map(change => change.status)).deep.equals(['done'])
    expect(confirmed.messages.map(message => message.text)).deep.equals([
      'You follow Demo Hawks.'
    ])
    w.model.reply(say('Still following.'))
    const events = await readTurnStream(
      await streamed(w, '/me/tess/changes/confirm', {
        changeIds: [ids[1]],
        clientId: 'm-all-2'
      })
    )
    // A comment opens the stream before the changes run.
    expect(events[0].event).equals('comment')
    expect(events[1].event).equals('stored')
    // Pending, it said when it would expire; done, it no longer does.
    const { expiresAt, expiresInMs, ...proposed } = sent[1].changes[1]
    expect(Date.parse(expiresAt!)).greaterThan(Date.now())
    expect(expiresInMs).greaterThan(0)
    expect(events[1].data.changes).deep.equals([
      { ...proposed, status: 'done' }
    ])
    expect(
      events.at(-1)!.data.messages.map((m: { text: string }) => m.text)
    ).deep.equals(['Still following.'])
  })

  it('stops a turn by its client id: 204 idle or running, and another person’s stop changes nothing', async () => {
    // Nothing running, and no conversation yet: noted all the same.
    expect(
      (await w.h.request('POST', '/me/tess/stop', { clientId: 'm-idle' }, 101))
        .status
    ).equals(204)
    await client().stopTess('m-idle')
    expect((await w.h.request('POST', '/me/tess/stop', {}, 101)).status).equals(
      400
    )

    const running = async (): Promise<void> => {
      for (let tries = 0; (await client().tess()).answering !== true; tries++) {
        expect(tries).lessThan(200)
        await new Promise(resolve => setTimeout(resolve, 10))
      }
    }
    // Another person naming the same id stops their own row, not this turn.
    let answer: () => void = () => undefined
    const answered = new Promise<void>(resolve => {
      answer = resolve
    })
    w.model.reply(async () => {
      await answered
      return say('Here it is.')
    })
    const first = client().sendTessMessage('A long question', {
      clientId: 'm-run-1'
    })
    await running()
    await client(102).stopTess('m-run-1')
    const stops = await w.h.db
      .selectFrom('tess_conversations')
      .select(['user_id', 'turn_stop'])
      .orderBy('user_id')
      .execute()
    expect(stops).deep.equals(
      [
        { user_id: w.userId(101), turn_stop: 'm-idle' },
        { user_id: w.userId(102), turn_stop: 'm-run-1' }
      ].sort((a, b) => (a.user_id < b.user_id ? -1 : 1))
    )
    await new Promise(resolve => setTimeout(resolve, 700))
    answer()
    expect((await first).map(message => message.text)).deep.equals([
      'A long question',
      'Here it is.'
    ])

    // Stopped while she streams: the reply is the stopped one.
    w.model.reply({
      partial: streamEvents({ content: [{ type: 'text', text: 'Let me' }] })
        .slice(0, 4)
        .map(sseOf)
        .join('')
    })
    const second = client().sendTessMessage('Another long one', {
      clientId: 'm-run-2'
    })
    await running()
    await client().stopTess('m-run-2')
    const shown = await second
    expect(
      shown.map(({ role, text, stopped }) => ({ role, text, stopped }))
    ).deep.equals([
      { role: 'user', text: 'Another long one', stopped: undefined },
      { role: 'assistant', text: '', stopped: true }
    ])
    expect((await client().tess()).messages.at(-1)).deep.include({
      role: 'assistant',
      text: '',
      stopped: true
    })
  })

  it('links the players Tess names by what the API told her, in every answer, and stores her words as they were', async () => {
    const gwynn = userIdOfGumbo(107)
    await appendMessages(w.h.db, w.userId(101), [
      { role: 'user', content: [{ type: 'text', text: 'Who plays short?' }] },
      {
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: 'toolu_roster',
            name: 'api_get',
            input: { path: '/teams/tem_account/roster' }
          }
        ]
      },
      {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'toolu_roster',
            content: `HTTP 200\n${JSON.stringify([{ userId: gwynn, shortName: 'Tony G', isPlayer: true, section: 'player' }])}`
          }
        ]
      },
      {
        role: 'assistant',
        content: [{ type: 'text', text: 'Tony G plays short.' }]
      }
    ])
    const link = `[Tony G](/players/${gwynn})`
    expect((await client().tess()).messages.map(each => each.text)).deep.equals(
      ['Who plays short?', `${link} plays short.`]
    )
    // A later answer, which the route reads from its own message on, still
    // knows him from the roster read before it.
    w.model.reply(say('Tony G bats left.'))
    const sent = await client().sendTessMessage('How does he bat?')
    expect(sent.map(each => each.text)).deep.equals([
      'How does he bat?',
      `${link} bats left.`
    ])
    const stored = await w.h.db
      .selectFrom('tess_messages')
      .select('content')
      .where('role', '=', 'assistant')
      .orderBy('id')
      .execute()
    expect(JSON.stringify(stored)).not.includes('/players/')
  })

  it('reads the names Tess links once a turn, from the messages that carry them, and none to show a stored message', async () => {
    const gwynn = userIdOfGumbo(107)
    await appendMessages(w.h.db, w.userId(101), [
      { role: 'user', content: [{ type: 'text', text: 'Who plays short?' }] },
      {
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: 'toolu_roster',
            name: 'api_get',
            input: { path: '/teams/tem_account/roster' }
          }
        ]
      },
      {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'toolu_roster',
            content: `HTTP 200\n${JSON.stringify([{ userId: gwynn, shortName: 'Tony G', isPlayer: true, section: 'player' }])}`
          }
        ]
      },
      {
        role: 'assistant',
        content: [{ type: 'text', text: 'Tony G plays short.' }]
      }
    ])
    // The statements this copy of the routes runs.
    const statements: string[] = []
    const spy: KyselyPlugin = {
      transformQuery: args => {
        statements.push(
          w.h.db.getExecutor().compileQuery(args.node, args.queryId).sql
        )
        return args.node
      },
      transformResult: async args => args.result
    }
    const db = w.h.db.withPlugin(spy)
    const app = express()
    app.use(jsonBody)
    app.use(withActor(db))
    app.use(
      '/api/v1',
      tessRoutes(db, {
        settings: TEST_SETTINGS,
        origin: () => w.h.origin,
        fetch: w.model.fetch
      })
    )
    app.use(errorHandler)
    const server = app.listen(0, '127.0.0.1')
    await new Promise(resolve => server.once('listening', resolve))
    const nameReads = (): number =>
      statements.filter(
        statement =>
          statement.includes('"tess_messages"') && statement.includes('@>')
      ).length
    try {
      const { port } = server.address() as AddressInfo
      w.model.reply(say('Tony G bats left.'))
      const events = await readTurnStream(
        await fetch(`http://127.0.0.1:${port}/api/v1/me/tess/messages`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${w.h.tokens.get(101) ?? ''}`,
            accept: 'text/event-stream',
            'content-type': 'application/json'
          },
          body: JSON.stringify({ text: 'How does he bat?' })
        })
      )
      const stored = events.find(event => event.event === 'stored')!
      expect(
        stored.data.messages.map((each: { text: string }) => each.text)
      ).deep.equals(['How does he bat?'])
      const done = events.at(-1)!
      expect(done.event).equals('done')
      expect(
        done.data.messages.map((each: { text: string }) => each.text)
      ).deep.equals([
        'How does he bat?',
        `[Tony G](/players/${gwynn}) bats left.`
      ])
      expect(nameReads()).equals(1)
      // The whole conversation, read to be shown, gives them itself.
      statements.length = 0
      const whole = await new TeamStationClient({
        baseUrl: `http://127.0.0.1:${port}/api/v1`,
        token: w.h.tokens.get(101)
      }).tess()
      expect(whole.messages.at(-1)!.text).equals(
        `[Tony G](/players/${gwynn}) bats left.`
      )
      expect(nameReads()).equals(0)
    } finally {
      await new Promise(resolve => server.close(resolve))
    }
  })

  it('takes a picture at its limit, 5 MB of base64, and names it in a message', async () => {
    const big = Buffer.alloc(MAX_IMAGE_BYTES)
    PNG.copy(big)
    const uploaded = await client().uploadTessAttachment({
      name: 'field.png',
      mediaType: 'image/png',
      data: big.toString('base64')
    })
    expect(asTessAttachment(uploaded)).deep.include({
      name: 'field.png',
      kind: 'image'
    })
    w.model.reply(say('A field.'))
    const sent = await client().sendTessMessage('What is this?', {
      attachmentIds: [uploaded.id]
    })
    expect(asTessMessage(sent[0]).attachments).deep.equals([
      { id: uploaded.id, name: 'field.png', kind: 'image', described: false }
    ])
    const tooBig = await w.h.request('POST', '/me/tess/attachments', {
      name: 'huge.png',
      mediaType: 'image/png',
      data: 'A'.repeat(9 * 1024 * 1024)
    })
    expect(tooBig.status).equals(413)
    // A 4 MB picture fits the body, and is refused with the reason.
    const four = Buffer.alloc(4 * 1024 * 1024)
    PNG.copy(four)
    const overLimit = await w.h.request('POST', '/me/tess/attachments', {
      name: 'four.png',
      mediaType: 'image/png',
      data: four.toString('base64')
    })
    expect(overLimit.status).equals(413)
    expect(((await overLimit.json()) as { message: string }).message).equals(
      'Pictures for Tess can be up to 3.75 MB'
    )
    // Nobody signed in gets 401 before a byte of it is read.
    const anonymous = await w.h.request(
      'POST',
      '/me/tess/attachments',
      {
        name: 'a.png',
        mediaType: 'image/png',
        data: 'A'.repeat(2 * 1024 * 1024)
      },
      null
    )
    expect(anonymous.status).equals(401)
  })

  it('keeps the 1 MB limit on every other route, a message to Tess included', async () => {
    const answer = await w.h.request('POST', '/me/tess/messages', {
      text: 'x'.repeat(2 * 1024 * 1024)
    })
    expect(answer.status).equals(413)
    const other = await w.h.request('PUT', '/me/account/name', {
      displayName: 'x'.repeat(2 * 1024 * 1024)
    })
    expect(other.status).equals(413)
  })

  it('refuses a malformed message', async () => {
    for (const body of [
      {},
      { text: 'x'.repeat(20001) },
      { text: 'Hi', attachmentIds: 'one' },
      { text: '' }
    ]) {
      const answer = await w.h.request('POST', '/me/tess/messages', body)
      expect(answer.status, JSON.stringify(body).slice(0, 40)).equals(400)
    }
    expect(
      asTessConversation(await (await w.h.request('GET', '/me/tess')).json())
        .messages
    ).deep.equals([])
  })

  it('reads no attachment’s bytes to show the conversation', async () => {
    const ids: string[] = []
    for (const name of ['one.png', 'two.png'])
      ids.push(
        (
          await client().uploadTessAttachment({
            name,
            mediaType: 'image/png',
            data: PNG.toString('base64')
          })
        ).id
      )
    w.model.reply(say('Two pictures.'))
    await client().sendTessMessage('Look', { attachmentIds: ids })
    await w.h.db
      .updateTable('tess_attachments')
      .set({ data: null, description: 'A field.' })
      .where('id', '=', ids[1])
      .execute()

    // Every row the database answers, as this copy of the routes reads it.
    const rows: unknown[] = []
    const spy: KyselyPlugin = {
      transformQuery: args => args.node,
      transformResult: async args => {
        rows.push(...args.result.rows)
        return args.result
      }
    }
    const db = w.h.db.withPlugin(spy)
    const app = express()
    app.use(withActor(db))
    app.use(
      '/api/v1',
      tessRoutes(db, { settings: TEST_SETTINGS, origin: () => w.h.origin })
    )
    app.use(errorHandler)
    const server = app.listen(0, '127.0.0.1')
    await new Promise(resolve => server.once('listening', resolve))
    try {
      const { port } = server.address() as AddressInfo
      const conversation = await new TeamStationClient({
        baseUrl: `http://127.0.0.1:${port}/api/v1`,
        token: w.h.tokens.get(101)
      }).tess()
      expect(conversation.messages[0].attachments).deep.equals([
        { id: ids[0], name: 'one.png', kind: 'image', described: false },
        { id: ids[1], name: 'two.png', kind: 'image', described: true }
      ])
    } finally {
      await new Promise(resolve => server.close(resolve))
    }
    expect(rows.length).greaterThan(0)
    for (const row of rows)
      for (const value of Object.values(row as Record<string, unknown>))
        expect(Buffer.isBuffer(value), JSON.stringify(row)).equals(false)
    // Nor to check the ones a message names.
    expect(await ownedAttachments(w.h.db, w.userId(101), ids)).deep.equals(
      ids.map(id => ({ id }))
    )
  })

  /** A request to Tess's routes as user `gumbo`, asking for a stream. */
  const streamed = async (
    world: TessWorld,
    path: string,
    body?: unknown,
    gumbo = 101
  ): Promise<Response> =>
    await fetch(`${world.h.origin}/api/v1${path}`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${world.h.tokens.get(gumbo) ?? ''}`,
        accept: 'text/event-stream',
        ...(body === undefined ? {} : { 'content-type': 'application/json' })
      },
      body: body === undefined ? undefined : JSON.stringify(body)
    })

  it('streams a turn as server-sent events, and ends with the body the JSON route answers', async () => {
    w.model.reply(
      {
        content: [
          {
            type: 'thinking',
            thinking: 'I will read their roles.',
            signature: 'sig-route'
          },
          { type: 'text', text: 'Let me check.' },
          {
            type: 'tool_use',
            id: 'toolu_roles',
            name: 'api_get',
            input: { path: '/me/roles' }
          }
        ],
        stop_reason: 'tool_use'
      },
      say('You hold no roles yet.')
    )
    const response = await streamed(w, '/me/tess/messages', {
      text: 'What may I do?',
      clientId: 'mStream1'
    })
    expect(response.status).equals(200)
    expect(response.headers.get('content-type')).equals(
      'text/event-stream; charset=utf-8'
    )
    expect(response.headers.get('cache-control')).equals('no-cache')
    expect(response.headers.get('x-accel-buffering')).equals('no')
    const events = await readTurnStream(response)
    const names = events
      .map(event => event.event)
      .filter((name, at, all) => at === 0 || all[at - 1] !== name)
    expect(names).deep.equals([
      'stored',
      'thinking',
      'text',
      'step',
      'text',
      'done'
    ])
    const stored = asTessMessage(events[0].data.messages[0])
    expect(stored).deep.include({
      role: 'user',
      text: 'What may I do?',
      clientId: 'mStream1'
    })
    expect(
      events
        .filter(event => event.event === 'thinking')
        .map(event => event.data.delta)
        .join('')
    ).equals('I will read their roles.')
    expect(
      events
        .filter(event => event.event === 'step')
        .map(event => [event.data.id, event.data.status])
    ).deep.equals([
      ['toolu_roles', 'running'],
      ['toolu_roles', 'done']
    ])
    expect(Object.keys(events.find(e => e.event === 'step')!.data)).deep.equals(
      ['id', 'label', 'status']
    )
    const done = events.at(-1)!
    expect(done.event).equals('done')
    // What the JSON route answers: the message and everything after it.
    const shown = asTessConversation(
      await (await w.h.request('GET', '/me/tess')).json()
    ).messages
    expect(done.data).deep.equals({ messages: shown })
    expect(shown[1]).deep.include({
      role: 'assistant',
      text: 'Let me check.\n\nYou hold no roles yet.',
      thinking: 'I will read their roles.'
    })
    expect(shown[1].steps).length(1)
    expect(shown[1].steps![0].status).equals('done')
  })

  it('answers JSON as before without the Accept, and refuses before a turn as JSON with it', async () => {
    w.model.reply(
      callTools([{ name: 'api_get', input: { path: '/me/api-keys' } }]),
      say('I may not read that.')
    )
    const plain = await w.h.request('POST', '/me/tess/messages', {
      text: 'Hi'
    })
    expect(plain.headers.get('content-type')).match(/^application\/json/)
    const { messages } = (await plain.json()) as {
      messages: Array<Record<string, unknown>>
    }
    expect(messages).length(2)
    // A refused step shows as failed, and a reply without thinking has none.
    expect(messages[1].steps).deep.equals([
      {
        label: 'Not allowed: Tess may not read, make or revoke API keys.',
        status: 'failed'
      }
    ])
    expect(messages[1]).not.has.property('thinking')
    expect(messages[0]).not.has.property('steps')
    const empty = await streamed(w, '/me/tess/messages', { text: '  ' })
    expect(empty.status).equals(400)
    expect(empty.headers.get('content-type')).match(/^application\/json/)
    const missing = await streamed(
      w,
      '/me/tess/changes/00000000-0000-4000-8000-000000000009/confirm'
    )
    expect(missing.status).equals(404)
    expect(missing.headers.get('content-type')).match(/^application\/json/)
    // A turn already running: 409, as JSON, and nothing streamed.
    let release = (): void => undefined
    const held = new Promise<void>(resolve => {
      release = resolve
    })
    w.model.reply(async () => {
      await held
      return say('Here.')
    })
    // Under way once its call reaches the model.
    const calls = w.model.messageCalls().length
    const first = streamed(w, '/me/tess/messages', { text: 'Wait for me' })
    while (w.model.messageCalls().length <= calls)
      await new Promise(resolve => setTimeout(resolve, 5))
    const second = await streamed(w, '/me/tess/messages', { text: 'Me too' })
    expect(second.status).equals(409)
    expect(second.headers.get('content-type')).match(/^application\/json/)
    expect(((await second.json()) as { code: string }).code).equals('conflict')
    release()
    const events = await readTurnStream(await first)
    expect(events.at(-1)!.event).equals('done')
  })

  it('sends the failure of a turn already begun as an error event, with the status and body it would have had', async () => {
    w.model.reply({ status: 529, error: 'overloaded_error' })
    const response = await streamed(w, '/me/tess/messages', {
      text: 'Hello?'
    })
    expect(response.status).equals(200)
    const events = await readTurnStream(response)
    expect(events.map(event => event.event)).deep.equals(['stored', 'error'])
    expect(events[1].data).deep.equals({
      status: 503,
      code: 'unavailable',
      message: "Tess's model answered 529 overloaded_error",
      details: { status: 529, type: 'overloaded_error' },
      kept: false
    })
    // Taken back, as the JSON route takes it back, and as the event says.
    expect(
      asTessConversation(await (await w.h.request('GET', '/me/tess')).json())
        .messages
    ).deep.equals([])

    // Once a tool round is stored the message stays, and the event says so.
    w.model.reply(
      callTools([{ name: 'api_get', input: { path: '/me/roles' } }]),
      { status: 529, error: 'overloaded_error' }
    )
    const kept = await readTurnStream(
      await streamed(w, '/me/tess/messages', { text: 'What may I do?' })
    )
    expect(kept.at(-1)!.event).equals('error')
    expect(kept.at(-1)!.data).deep.include({ code: 'unavailable', kept: true })
    expect(
      asTessConversation(
        await (await w.h.request('GET', '/me/tess')).json()
      ).messages.map(message => message.text)
    ).includes('What may I do?')
  })

  it('keeps a long turn’s stream open with a comment while Tess works', async () => {
    expect(KEEP_ALIVE_MS).equals(15000)
    const slow = await tessWorld({ keepAliveMs: 40 })
    try {
      let release = (): void => undefined
      const held = new Promise<void>(resolve => {
        release = resolve
      })
      slow.model.reply(async () => {
        await held
        return say('Done at last.')
      })
      const seen: TurnStreamEvent[] = []
      const reading = readTurnStream(
        await streamed(slow, '/me/tess/messages', { text: 'Take your time' }),
        event => {
          seen.push(event)
          if (seen.filter(one => one.event === 'comment').length === 3)
            release()
        }
      )
      const events = await reading
      expect(events[0].event).equals('stored')
      expect(
        events.filter(event => event.event === 'comment').map(e => e.data)
      ).includes('keep-alive')
      expect(events.at(-1)!.event).equals('done')
    } finally {
      await slow.close()
    }
  })

  it('keeps a confirmed batch’s stream open with a comment while its changes run', async () => {
    let release = (): void => undefined
    const held = new Promise<void>(resolve => {
      release = resolve
    })
    // The change's request waits until the stream has commented.
    const slow = await tessWorld({
      keepAliveMs: 40,
      mountExtra: app => {
        app.use('/api/v1/me/follows', (req, _res, next) => {
          if (req.method !== 'PUT') next()
          else
            held.then(() => {
              next()
            }, next)
        })
      }
    })
    try {
      slow.model.reply(
        callTools([
          {
            name: 'confirmChange',
            input: {
              method: 'PUT',
              path: '/me/follows/team/tem_account',
              summary: 'Follow Demo Hawks'
            }
          }
        ]),
        say('Hold Confirm to follow them.')
      )
      await readTurnStream(
        await streamed(slow, '/me/tess/messages', { text: 'Follow the Hawks' })
      )
      const [{ id }] = await slow.h.db
        .selectFrom('tess_changes')
        .select('id')
        .execute()
      slow.model.reply(say('You follow Demo Hawks.'))
      const seen: TurnStreamEvent[] = []
      const events = await readTurnStream(
        await streamed(slow, '/me/tess/changes/confirm', {
          changeIds: [id],
          clientId: 'm-slow-all'
        }),
        event => {
          seen.push(event)
          if (seen.filter(one => one.event === 'comment').length === 3)
            release()
        }
      )
      const before = events.slice(
        0,
        events.findIndex(event => event.event === 'stored')
      )
      expect(before.length).greaterThanOrEqual(3)
      expect(new Set(before.map(event => event.event))).deep.equals(
        new Set(['comment'])
      )
      expect(
        events
          .find(event => event.event === 'stored')!
          .data.changes.map((change: { status: string }) => change.status)
      ).deep.equals(['done'])
      expect(events.at(-1)!.event).equals('done')
    } finally {
      release()
      await slow.close()
    }
  })

  it('opens the stream before compacting for a message, keeps it open, and refuses once compacted as an error event', async () => {
    const slow = await tessWorld({ keepAliveMs: 40 })
    const { compactAbove, inputCeiling } = contextLimits(
      TEST_SETTINGS.contextTokens
    )
    try {
      const userId = slow.userId(101)
      /** Two stored turns, and a size that needs compacting before the next. */
      const longConversation = async (): Promise<void> => {
        await slow.h.db.deleteFrom('tess_messages').execute()
        for (const text of ['one', 'two'])
          await appendMessages(slow.h.db, userId, [
            { role: 'user', content: [{ type: 'text', text }] },
            {
              role: 'assistant',
              content: [{ type: 'text', text: `About ${text}` }]
            }
          ])
        await saveContextTokens(slow.h.db, userId, compactAbove + 10000)
      }
      // A message that would not fit beside any summary: refused at once,
      // as JSON, and nothing is compacted.
      await longConversation()
      slow.model.count(compactAbove + 10000, inputCeiling + 58192)
      const refused = await streamed(slow, '/me/tess/messages', {
        text: 'Read all of it'
      })
      expect(refused.status).equals(413)
      expect(refused.headers.get('content-type')).match(/^application\/json/)
      expect(slow.model.messageCalls()).deep.equals([])

      // The summary takes longer than the keep-alive: the stream is open
      // and commenting before the message is stored.
      slow.model.reset()
      await longConversation()
      let release = (): void => undefined
      const held = new Promise<void>(resolve => {
        release = resolve
      })
      slow.model.reply(async () => {
        await held
        return say('They asked about one.')
      }, say('Here it is.'))
      // The conversation with the message, the message alone, then the
      // conversation compacted twice.
      slow.model.count(compactAbove + 10000, 1000, compactAbove + 10000, 30000)
      const seen: TurnStreamEvent[] = []
      const events = await readTurnStream(
        await streamed(slow, '/me/tess/messages', { text: 'Go on' }),
        event => {
          seen.push(event)
          if (seen.filter(one => one.event === 'comment').length === 3)
            release()
        }
      )
      const before = events.slice(
        0,
        events.findIndex(event => event.event === 'stored')
      )
      expect(before.length).greaterThanOrEqual(3)
      expect(new Set(before.map(event => event.event))).deep.equals(
        new Set(['comment'])
      )
      expect(events.at(-1)!.event).equals('done')
      expect(
        events.at(-1)!.data.messages.map((each: { text: string }) => each.text)
      ).deep.equals(['Go on', 'Here it is.'])

      // Still too large once compacted: the error event with the JSON
      // route's status and body, and the message not kept.
      slow.model.reset()
      await longConversation()
      slow.model.reply(say('A summary.'), say('A shorter summary.'))
      slow.model.count(
        compactAbove + 10000,
        1000,
        inputCeiling + 18192,
        inputCeiling + 18192,
        inputCeiling + 18192
      )
      const tooLarge = await streamed(slow, '/me/tess/messages', {
        text: 'And again'
      })
      expect(tooLarge.status).equals(200)
      const failed = await readTurnStream(tooLarge)
      expect(failed[0].event).equals('comment')
      expect(failed.at(-1)).deep.equals({
        event: 'error',
        data: {
          status: 413,
          code: 'tooLarge',
          message: 'The conversation is too long to go on',
          kept: false
        }
      })
      expect(failed.filter(event => event.event === 'stored')).deep.equals([])
    } finally {
      await slow.close()
    }
  })

  it('goes on with a turn whose stored message cannot be shown, and leaves its event out', async () => {
    const app = express()
    let finished = false
    app.post('/turn', (_req, res, next) => {
      turnStream(
        res,
        KEEP_ALIVE_MS,
        async () => {
          throw new Error('The view could not be read')
        },
        async onEvent => {
          await onEvent({ type: 'stored', fromId: 1 })
          await onEvent({ type: 'text', delta: 'Still answering.' })
          finished = true
          return { messages: [] }
        }
      ).catch(next)
    })
    const server = app.listen(0, '127.0.0.1')
    await new Promise(resolve => server.once('listening', resolve))
    const logged: unknown[] = []
    const realError = console.error
    console.error = (...args: unknown[]) => {
      logged.push(args)
    }
    try {
      const { port } = server.address() as AddressInfo
      const events = await readTurnStream(
        await fetch(`http://127.0.0.1:${port}/turn`, { method: 'POST' })
      )
      expect(events).deep.equals([
        { event: 'text', data: { delta: 'Still answering.' } },
        { event: 'done', data: { messages: [] } }
      ])
      expect(finished).equals(true)
      expect(logged).length(1)
    } finally {
      console.error = realError
      await new Promise(resolve => server.close(resolve))
    }
  })

  it('says in its error event whether the turn’s message is kept, its stored event shown or not', async () => {
    const app = express()
    const turns: Record<string, (onEvent: TurnEvents) => Promise<unknown>> = {
      // Stored, though its view failed, then failed: kept.
      unseen: async onEvent => {
        await onEvent({ type: 'stored', fromId: 1 })
        throw new HttpError('unavailable', 'Down')
      },
      // Stored, then taken back: not kept.
      takenBack: async onEvent => {
        await onEvent({ type: 'stored', fromId: 1 })
        await onEvent({ type: 'takenBack' })
        throw new HttpError('unavailable', 'Down')
      },
      // Refused while preparing, never stored: not kept.
      preparing: async onEvent => {
        await onEvent({ type: 'preparing' })
        throw new HttpError('unavailable', 'Down')
      }
    }
    app.post('/turn/:kind', (req, res, next) => {
      turnStream(
        res,
        KEEP_ALIVE_MS,
        async () => {
          if (req.params.kind === 'unseen') throw new Error('No view')
          return { messages: [] }
        },
        turns[String(req.params.kind)]
      ).catch(next)
    })
    const server = app.listen(0, '127.0.0.1')
    await new Promise(resolve => server.once('listening', resolve))
    const realError = console.error
    console.error = () => undefined
    try {
      const { port } = server.address() as AddressInfo
      const kept: Record<string, unknown> = {}
      for (const kind of Object.keys(turns)) {
        const events = await readTurnStream(
          await fetch(`http://127.0.0.1:${port}/turn/${kind}`, {
            method: 'POST'
          })
        )
        expect(events.at(-1)!.event).equals('error')
        kept[kind] = events.at(-1)!.data.kept
      }
      expect(kept).deep.equals({
        unseen: true,
        takenBack: false,
        preparing: false
      })
    } finally {
      console.error = realError
      await new Promise(resolve => server.close(resolve))
    }
  })

  it('finishes and stores a turn whose app went away mid-stream', async () => {
    let release = (): void => undefined
    const held = new Promise<void>(resolve => {
      release = resolve
    })
    w.model.reply(async () => {
      await held
      return say('Still here.')
    })
    const abort = new AbortController()
    const response = await fetch(`${w.h.origin}/api/v1/me/tess/messages`, {
      method: 'POST',
      signal: abort.signal,
      headers: {
        authorization: `Bearer ${w.h.tokens.get(101) ?? ''}`,
        accept: 'text/event-stream',
        'content-type': 'application/json'
      },
      body: JSON.stringify({ text: 'Are you there?' })
    })
    const reader = response.body!.getReader()
    expect(new TextDecoder().decode((await reader.read()).value)).match(
      /^event: stored\n/
    )
    abort.abort()
    release()
    for (;;) {
      const conversation = asTessConversation(
        await (await w.h.request('GET', '/me/tess')).json()
      )
      if (conversation.answering !== true) {
        expect(conversation.messages.map(message => message.text)).deep.equals([
          'Are you there?',
          'Still here.'
        ])
        break
      }
      await new Promise(resolve => setTimeout(resolve, 20))
    }
  })

  it('streams a confirm: the change as it ended first, then Tess’s report, then the body the JSON route answers', async () => {
    w.model.reply(
      callTools([
        {
          name: 'confirmChange',
          input: {
            method: 'PUT',
            path: '/me/follows/team/tem_account',
            summary: 'Follow Demo Hawks'
          }
        }
      ]),
      say('Hold Confirm to follow them.')
    )
    await client().sendTessMessage('Follow the Hawks')
    const { id } = await w.h.db
      .selectFrom('tess_changes')
      .select('id')
      .executeTakeFirstOrThrow()
    w.model.reply(say('You now follow Demo Hawks.'))
    const events = await readTurnStream(
      await streamed(w, `/me/tess/changes/${id}/confirm`)
    )
    expect(
      events
        .map(event => event.event)
        .filter((name, at, all) => at === 0 || all[at - 1] !== name)
    ).deep.equals(['stored', 'text', 'done'])
    expect(events[0].data.change).deep.include({ id, status: 'done' })
    expect(events[0].data.messages).deep.equals([])
    const done = events.at(-1)!.data
    expect(done.change).deep.equals(events[0].data.change)
    expect(done.messages.map((m: { text: string }) => m.text)).deep.equals([
      'You now follow Demo Hawks.'
    ])
    // Written once the response has finished, which the stream's end may
    // reach the reader before. Earlier tests' rows stay in audit_log, so the
    // wait reads this change's row only.
    const audited = await eventually(
      'the confirm’s audit row',
      async () =>
        await w.h.db
          .selectFrom('audit_log')
          .select(['entity_type', 'entity_id'])
          .where('entity_type', '=', 'tess_change')
          .where('entity_id', '=', id)
          .execute(),
      rows => rows.length > 0
    )
    expect(audited).deep.equals([{ entity_type: 'tess_change', entity_id: id }])
  })
})

/**
 * Two server processes of one node, each with its own app and connections: a
 * setting changed through one is what the other's next question uses.
 */
describe("Tess's model settings on every server process", function () {
  this.timeout(60000)
  let w: TessWorld
  let anthropic: FakeAnthropic
  let changing: NodeInstance
  let asking: NodeInstance
  let onRoles: () => Promise<void> = async () => {}

  before(async () => {
    w = await tessWorld()
    // User 102 administers the node.
    await w.h.db
      .updateTable('users')
      .set({ is_admin: true })
      .where('id', '=', w.userId(102))
      .execute()
    anthropic = await fakeAnthropic({ streamDelayMs: 0 })
    const provider = { apiKey: 'test-key', baseUrl: anthropic.baseUrl }
    const url = await databaseUrlOf(w.h.db)
    const models = { tess: provider, recap: provider }
    changing = await nodeInstance(url, models)
    asking = await nodeInstance(url, models, async () => {
      await onRoles()
    })
  })
  after(async () => {
    await changing?.close()
    await asking?.close()
    await anthropic?.close()
    await w?.close()
  })
  beforeEach(async () => {
    for (const table of [
      'tess_messages',
      'tess_conversations',
      'system_settings'
    ] as const)
      await w.h.db.deleteFrom(table).execute()
    anthropic.calls.length = 0
    anthropic.setUnknown([])
    anthropic.setTokens(null)
    anthropic.setScript([])
    onRoles = async () => {}
  })

  const set = async (update: object): Promise<void> => {
    const saved = await changing.request(
      'PUT',
      '/node/model-settings',
      update,
      w.h.tokens.get(102)
    )
    expect(saved.status).equals(200)
    anthropic.calls.length = 0
  }
  const ask = async (
    text: string,
    gumbo = 101
  ): ReturnType<NodeInstance['request']> =>
    await asking.request(
      'POST',
      '/me/tess/messages',
      { text },
      w.h.tokens.get(gumbo)
    )
  const models = (): Array<string | undefined> =>
    anthropic.calls.map(({ model }) => model)

  it('asks the very next question of the model just set', async () => {
    expect((await ask('Hello')).status).equals(200)
    expect(models()).deep.equals(['claude-sonnet-5-6'])
    await set({ tessSlug: 'claude-demo-1' })
    expect((await ask('Hello again')).status).equals(200)
    expect(models()).deep.equals(['claude-demo-1'])
    await set({ tessSlug: null })
    await ask('And again')
    expect(models()).deep.equals(['claude-sonnet-5-6'])
  })

  it('keeps one reply on the model it started with, though the setting changes midway', async () => {
    anthropic.setScript([
      {
        match: /roles/,
        rounds: [
          tool('api_get', { path: '/me/roles' }),
          text('You play for one team.')
        ]
      }
    ])
    let changed = 0
    onRoles = async () => {
      changed += 1
      const saved = await changing.request(
        'PUT',
        '/node/model-settings',
        { tessSlug: 'claude-demo-2' },
        w.h.tokens.get(102)
      )
      expect(saved.status).equals(200)
    }
    expect((await ask('What are my roles?')).status).equals(200)
    expect(changed).equals(1)
    expect(
      anthropic.calls
        .filter(({ path }) => path === '/v1/messages')
        .map(({ model }) => model)
    ).deep.equals(['claude-sonnet-5-6', 'claude-sonnet-5-6'])
    anthropic.calls.length = 0
    await ask('Hello')
    expect(models()).deep.equals(['claude-demo-2'])
  })

  it('shortens a conversation of 80,000 tokens at a context size of 100,000, and not at 200,000', async () => {
    // Far longer than Tess's instructions, so it is what the tokens count.
    for (let at = 0; at < 6; at++)
      await appendMessages(w.h.db, w.userId(101), [
        {
          role: 'user',
          content: [{ type: 'text', text: 'word '.repeat(40_000) }]
        },
        { role: 'assistant', content: [{ type: 'text', text: 'Noted.' }] }
      ])
    await ask('One')
    anthropic.setTokens(80_000 / anthropic.calls.at(-1)!.characters!)
    const summary = async (): Promise<string | null> =>
      (await loadConversation(w.h.db, w.userId(101))).summary

    await ask('Two')
    expect(anthropic.calls.at(-1)!.usage!.input_tokens)
      .greaterThan(79_000)
      .lessThan(81_000)
    await ask('Three')
    expect(await summary()).equals(null)

    await set({ tessContextTokens: 100_000 })
    expect((await ask('Four')).status).equals(200)
    expect(await summary()).equals('A summary of the conversation so far.')
    expect(anthropic.calls.at(-1)!.usage!.input_tokens).lessThan(75_000)
  })

  it('names the setting to a node administrator when Anthropic no longer knows the model, and to nobody else', async () => {
    await set({ tessSlug: 'claude-demo-3' })
    anthropic.setUnknown(['claude-demo-3'])
    const person = await ask('Hello')
    expect(person.status).equals(503)
    expect(person.body.message).equals('Tess is unavailable right now')
    const admin = await ask('Hello', 102)
    expect(admin.status).equals(503)
    expect(admin.body.message).equals(
      'Anthropic does not know the model slug "claude-demo-3". Change "AI chatbot Anthropic model slug (Tess)" on Node administration.'
    )
  })
})
