import { randomUUID } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { expect } from 'chai'
import { Kysely, PostgresDialect } from 'kysely'
import { after, before, beforeEach, describe, it } from 'mocha'
import { Pool } from 'pg'
import { WebSocket } from 'ws'

import { openScratch, type Scratch } from '../../../tools/dbLoad/testSupport'
import { GAME_SOCKET_PROTOCOL } from '../../common/gameSocket'
import { makeId } from '../../common/ids'
import { createSession } from '../auth/sessions'
import type { ChangeFeed, FeedChannel, FeedHandlers } from '../changeFeed/feed'
import type { Database, GroupRequestsTable } from '../db/database'
import { attachInt8Parser } from '../db/int8'
import { insertUser } from '../users/insertUser'
import { badgeAudienceOf, type BadgeNotice, badgeReach } from './badgePasses'
import { attachGameSocket, type GameSocketHandle } from './gameSocket'

const MANY = 200

type Side = NonNullable<BadgeNotice['s']>[number]

/** A feed the test speaks through, so nothing but it wakes the socket. */
function handFeed(): {
  feed: ChangeFeed
  say: (channel: FeedChannel, payload: unknown) => void
} {
  const handlers = new Map<FeedChannel, FeedHandlers>()
  return {
    feed: {
      subscribe: (channel, handler) => {
        handlers.set(channel, handler)
        return { listening: Promise.resolve(), stop: () => undefined }
      },
      publishEphemeral: async () => undefined,
      close: async () => undefined
    },
    say: (channel, payload) => {
      handlers.get(channel)?.onPayload(JSON.stringify(payload))
    }
  }
}

const wait = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

describe('the bell notices of requests, answered together', function () {
  this.timeout(120_000)

  let scratch: Scratch
  let counting: Kysely<Database>
  let server: Server
  let socket: GameSocketHandle
  let socketUrl = ''
  const said = handFeed()
  const open: WebSocket[] = []
  const statements: string[] = []
  /** While set, every statement's answer waits for it. */
  let holdAnswers: Promise<void> | undefined

  const league = makeId('league')
  const division = makeId('division')
  const team = makeId('team')
  const keptTeam = makeId('team')
  const people: Record<string, string> = {}

  async function person(label: string): Promise<string> {
    people[label] = await scratch.db.transaction().execute(
      async trx =>
        await insertUser(trx, {
          display_name: `Notice ${label}`,
          first_name: 'Notice',
          last_name: label,
          birth_year: 1985,
          birth_month: 6,
          login_enabled: true
        })
    )
    return people[label]
  }

  /** A request and its sides, and the notice the triggers send of it. */
  async function request(
    kind: GroupRequestsTable['kind'],
    terms: object,
    sides: Side[],
    recipients: string[] = []
  ): Promise<BadgeNotice> {
    const id = randomUUID()
    const { db } = scratch
    await db
      .insertInto('group_requests')
      .values({
        id,
        kind,
        sender_id: people.sender,
        sender_scope_type: 'team',
        sender_scope_id: team,
        status: 'pending',
        terms: JSON.stringify(terms),
        sent_at: new Date(),
        expires_at: new Date(Date.now() + 86_400_000)
      })
      .execute()
    if (sides.length > 0)
      await db
        .insertInto('group_request_sides')
        .values(
          sides.map(([kind, scopeId]) => ({
            request_id: id,
            scope_type: kind,
            scope_id: scopeId,
            approved_by: null,
            approved_at: null
          }))
        )
        .execute()
    if (recipients.length > 0)
      await db
        .insertInto('notification_events')
        .values({
          id: randomUUID(),
          source_type: 'groupRequest',
          source_id: id,
          revision: 1,
          metadata: JSON.stringify({}),
          recorded_recipients: recipients
        })
        .execute()
    return { r: id, u: [people.sender], s: sides }
  }

  /** One request of each kind and side a notice looks somebody up by. */
  async function oneOfEach(): Promise<Record<string, BadgeNotice>> {
    return {
      address: await request('participation', {}, [
        ['user', 'email:Notice.Owner@Example.test']
      ]),
      guardian: await request('guardian', { playerUserId: people.child }, [
        ['user', people.child]
      ]),
      playerAdd: await request('playerAdd', { userId: people.child }, [
        ['team', team]
      ]),
      game: await request('game', { game: { divisionId: division } }, [
        ['team', team]
      ]),
      kept: await request('participation', {}, [['team', keptTeam]]),
      league: await request('participation', {}, [['league', league]]),
      recorded: await request('membership', {}, [], [people.recorded])
    }
  }

  /** Who of everybody these notices tell, by label. */
  async function reached(notices: BadgeNotice[]): Promise<string[]> {
    const told: string[] = []
    await badgeReach(
      counting,
      badgeAudienceOf(notices),
      () =>
        Object.entries(people).map(([label, userId]) => ({
          label,
          actor: { userId, isAdmin: false }
        })),
      holder => {
        told.push(holder.label)
      }
    )
    expect(told).to.have.length(new Set(told).size)
    return told.sort()
  }

  /** A person's socket, keeping every frame. */
  async function connect(label: string): Promise<{
    ws: WebSocket
    told: (topic?: string) => number
    ask: (frame: object) => Promise<void>
  }> {
    const { token } = await createSession(scratch.db, people[label], 'notices')
    const ws = new WebSocket(socketUrl, {
      headers: { authorization: `Bearer ${token}` }
    })
    open.push(ws)
    const frames: Array<Record<string, unknown>> = []
    ws.on('message', data => {
      frames.push(
        JSON.parse((data as Buffer).toString('utf8')) as Record<string, unknown>
      )
    })
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => {
        resolve()
      })
      ws.once('error', reject)
    })
    return {
      ws,
      told: (topic = 'badge') =>
        frames.filter(
          frame => frame.type === 'userChanged' && frame.topic === topic
        ).length,
      ask: async frame => {
        const id = randomUUID()
        ws.send(
          JSON.stringify({ protocol: GAME_SOCKET_PROTOCOL, ...frame, id })
        )
        await until(() => frames.some(each => each.id === id), 'the reply')
      }
    }
  }

  async function until(check: () => boolean, what: string): Promise<void> {
    const deadline = Date.now() + 10_000
    while (!check()) {
      if (Date.now() > deadline) throw new Error(`Never saw ${what}`)
      await wait(5)
    }
  }

  /** Holds every statement's answer until the returned function is called. */
  function hold(): () => void {
    let release = (): void => undefined
    holdAnswers = new Promise(resolve => {
      release = resolve
    })
    return () => {
      holdAnswers = undefined
      release()
    }
  }

  before(async function () {
    attachInt8Parser()
    scratch = await openScratch('badge')
    counting = new Kysely<Database>({
      dialect: new PostgresDialect({
        pool: new Pool({ connectionString: scratch.url, max: 4 })
      }),
      plugins: [
        {
          transformQuery: ({ node }) => node,
          transformResult: async ({ result }) => {
            await holdAnswers
            return result
          }
        }
      ],
      log: event => {
        statements.push(event.query.sql)
      }
    })
    const { db } = scratch
    await db
      .insertInto('leagues')
      .values({ id: league, name: 'Notice league' })
      .execute()
    await db
      .insertInto('divisions')
      .values({
        id: division,
        league_id: null,
        name: 'Notice division',
        year: 2026,
        term: 'Spring',
        starts_on: '2026-03-01',
        ends_on: '2026-05-31'
      })
      .execute()
    await db
      .insertInto('teams')
      .values([
        { id: team, name: 'Notice team', kind: 'full' },
        {
          id: keptTeam,
          name: 'Kept team',
          kind: 'full',
          custodian_type: 'division',
          custodian_id: division
        }
      ])
      .execute()
    for (const label of [
      'sender',
      'owner',
      'child',
      'guardian',
      'coach',
      'divisionAdmin',
      'leagueAdmin',
      'recorded',
      'member',
      'outsider'
    ])
      await person(label)
    await db
      .insertInto('user_emails')
      .values({
        id: makeId('userEmail'),
        user_id: people.owner,
        email: 'notice.owner@example.test',
        verified_at: new Date(),
        created_at: new Date()
      })
      .execute()
    await db
      .insertInto('user_links')
      .values({
        id: makeId('userLink'),
        user_id: people.guardian,
        related_user_id: people.child,
        kind: 'guardian',
        created_at: new Date()
      })
      .execute()
    await db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: people.member,
        team_id: team,
        role: 'member'
      })
      .execute()
    await db
      .insertInto('scope_roles')
      .values(
        (
          [
            ['coach', 'team', team, 'coach'],
            ['divisionAdmin', 'division', division, 'admin'],
            ['leagueAdmin', 'league', league, 'admin']
          ] as const
        ).map(([label, kind, scopeId, role]) => ({
          id: makeId('scopeRole'),
          user_id: people[label],
          scope_type: kind,
          scope_id: scopeId,
          role,
          granted_by: people.sender
        }))
      )
      .execute()

    server = createServer()
    await new Promise<void>(resolve => {
      server.listen(0, '127.0.0.1', resolve)
    })
    socketUrl = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/socket`
    socket = attachGameSocket(server, counting, scratch.url, {
      feed: said.feed,
      stopSignals: null,
      resyncSpreadMs: 0,
      screenNoticeSpreadMs: 0,
      fanout: { coalesceMs: 0, log: () => undefined },
      screenScopes: { coalesceMs: 0, log: () => undefined }
    })
  })

  after(async function () {
    for (const ws of open) ws.terminate()
    await socket?.close()
    if (server != null)
      await new Promise(resolve => {
        server.close(resolve)
        server.closeAllConnections()
      })
    await counting?.destroy()
    await scratch?.drop()
  })

  beforeEach(function () {
    statements.length = 0
  })

  describe('whom they reach', function () {
    it('is, for requests of every kind at once, everybody each reaches alone', async function () {
      const each = await oneOfEach()
      const alone: Record<string, string[]> = {}
      for (const [label, notice] of Object.entries(each))
        alone[label] = await reached([notice])
      expect(alone).deep.equals({
        address: ['owner', 'sender'],
        guardian: ['child', 'guardian', 'sender'],
        playerAdd: ['child', 'coach', 'guardian', 'sender'],
        game: ['coach', 'divisionAdmin', 'sender'],
        kept: ['divisionAdmin', 'sender'],
        league: ['leagueAdmin', 'sender'],
        recorded: ['recorded', 'sender']
      })
      expect(await reached(Object.values(each))).deep.equals(
        [...new Set(Object.values(alone).flat())].sort()
      )
    })

    it('takes the same statements for two hundred requests of each kind as for one', async function () {
      const one = Object.values(await oneOfEach())
      statements.length = 0
      const forOne = await reached(one)
      const ran = [...statements]
      const many = [...one]
      for (let i = 1; i < MANY; i++)
        many.push(...Object.values(await oneOfEach()))
      statements.length = 0
      expect(await reached(many)).deep.equals(forOne)
      expect(statements).deep.equals(ran)
      expect(ran.length).below(20)
    })
  })

  describe('on the socket', function () {
    it('tell a person named, and a side’s coach, whose sockets take the bell while the request is read', async function () {
      const sender = await connect('sender')
      const coach = await connect('coach')
      const outsider = await connect('outsider')
      await outsider.ask({ type: 'subscribe', topic: 'badge' })
      const notice = await request('participation', {}, [['team', team]])
      statements.length = 0
      const release = hold()
      try {
        said.say('user_notices', { t: 'badge', ...notice })
        await until(
          () => statements.some(sql => sql.includes('"group_requests"')),
          'the read of the request'
        )
        await sender.ask({ type: 'subscribe', topic: 'badge' })
        await coach.ask({ type: 'subscribe', topic: 'badge' })
      } finally {
        release()
      }
      await until(
        () => sender.told() === 1 && coach.told() === 1,
        'both sockets told'
      )
      await wait(50)
      expect(outsider.told()).equals(0)
      for (const each of [sender, coach, outsider]) each.ws.terminate()
    })
  })
})
