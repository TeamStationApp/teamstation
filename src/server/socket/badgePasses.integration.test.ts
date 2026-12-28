import { randomUUID } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { expect } from 'chai'
import { Kysely, PostgresDialect } from 'kysely'
import { after, afterEach, before, beforeEach, describe, it } from 'mocha'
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
/** A packed league's games, each of whose requests sends two notices. */
const GAMES = 338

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
  /** What each statement was asked with, as JSON. */
  const asked: string[] = []
  const logged: string[] = []
  /** While set, the answers of statements that read `table` wait for it. */
  let holding: { table: string; until: Promise<void> } | undefined
  /** The table whose next read fails. */
  let failing: string | undefined
  /** What a statement running now does with its answer. */
  const answering = new WeakMap<object, () => Promise<void>>()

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

  /** Holds what `table`'s reads answer until the returned function is called. */
  function hold(table: string): () => void {
    let release = (): void => undefined
    holding = {
      table,
      until: new Promise(resolve => {
        release = resolve
      })
    }
    return () => {
      holding = undefined
      release()
    }
  }

  /** Waits until a read of `table` has run. */
  async function readOf(table: string): Promise<void> {
    await until(
      () => statements.some(sql => sql.includes(`from "${table}"`)),
      `a read of ${table}`
    )
  }

  /** A person's socket that holds their bell. */
  async function bell(
    label: string
  ): Promise<Awaited<ReturnType<typeof connect>>> {
    const connected = await connect(label)
    await connected.ask({ type: 'subscribe', topic: 'badge' })
    return connected
  }

  /** The two notices each of these requests' triggers send, in one turn. */
  function burst(requests: BadgeNotice[]): void {
    for (const { r, u } of requests)
      said.say('user_notices', { t: 'badge', r, u, s: [] })
    for (const notice of requests)
      said.say('user_notices', { t: 'badge', ...notice })
  }

  /** Attaches a game socket that hears `feed` and reads through the counted pool. */
  async function attach(feed: ChangeFeed): Promise<{
    server: Server
    socket: GameSocketHandle
    url: string
  }> {
    const made = createServer()
    await new Promise<void>(resolve => {
      made.listen(0, '127.0.0.1', resolve)
    })
    return {
      server: made,
      socket: attachGameSocket(made, counting, scratch.url, {
        feed,
        stopSignals: null,
        resyncSpreadMs: 0,
        screenNoticeSpreadMs: 0,
        badgeRetryMs: 5,
        log: message => {
          logged.push(message)
        },
        fanout: { coalesceMs: 0, log: () => undefined },
        screenScopes: { coalesceMs: 0, log: () => undefined }
      }),
      url: `ws://127.0.0.1:${(made.address() as AddressInfo).port}/socket`
    }
  }

  async function shut(listening: Server): Promise<void> {
    await new Promise(resolve => {
      listening.close(resolve)
      listening.closeAllConnections()
    })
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
          transformQuery: ({ node, queryId }) => {
            const reads = (table: string | undefined): boolean =>
              table != null && JSON.stringify(node).includes(`"${table}"`)
            const held = holding
            if (reads(held?.table))
              answering.set(queryId, async () => await held?.until)
            if (reads(failing)) {
              failing = undefined
              answering.set(queryId, async () => {
                throw new Error('the read failed')
              })
            }
            return node
          },
          transformResult: async ({ result, queryId }) => {
            await answering.get(queryId)?.()
            return result
          }
        }
      ],
      log: event => {
        statements.push(event.query.sql)
        asked.push(JSON.stringify(event.query.parameters))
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
      'outsider',
      'newCoach'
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

    const attached = await attach(said.feed)
    server = attached.server
    socket = attached.socket
    socketUrl = attached.url
  })

  after(async function () {
    for (const ws of open) ws.terminate()
    await socket?.close()
    if (server != null) await shut(server)
    await counting?.destroy()
    await scratch?.drop()
  })

  beforeEach(function () {
    statements.length = 0
    asked.length = 0
    logged.length = 0
  })

  afterEach(async function () {
    for (const ws of open.splice(0)) ws.terminate()
    await until(() => socket.size() === 0, 'every socket gone')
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
      const outsider = await bell('outsider')
      const notice = await request('participation', {}, [['team', team]])
      statements.length = 0
      const release = hold('group_requests')
      try {
        said.say('user_notices', { t: 'badge', ...notice })
        await readOf('group_requests')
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
    })

    it('answer a league’s, arrived together, in the statements of one, and tell each person concerned once', async function () {
      const concerned = [
        await bell('sender'),
        await bell('coach'),
        await bell('divisionAdmin')
      ]
      const others = [await bell('member'), await bell('outsider')]
      const requests: BadgeNotice[] = []
      for (let i = 0; i < GAMES; i++)
        requests.push(
          await request('participation', {}, [
            ['team', team],
            ['team', keptTeam]
          ])
        )
      statements.length = 0
      said.say('user_notices', { t: 'badge', ...requests[0] })
      await until(
        () => concerned.every(each => each.told() === 1),
        'everybody told of one'
      )
      await wait(50)
      const ran = [...statements]
      expect(ran.length).within(1, 20)
      statements.length = 0
      burst(requests)
      await until(
        () => concerned.every(each => each.told() >= 2),
        'everybody told of the burst'
      )
      await wait(100)
      expect(statements).deep.equals(ran)
      for (const each of concerned) expect(each.told()).equals(2)
      for (const other of others) expect(other.told()).equals(0)
    })

    it('answer one that arrives during a pass from reads begun after it', async function () {
      const newCoach = await bell('newCoach')
      const coach = await bell('coach')
      const first = await request('participation', {}, [['team', team]])
      const second = await request('participation', {}, [['team', team]])
      statements.length = 0
      asked.length = 0
      const release = hold('scope_roles')
      try {
        said.say('user_notices', { t: 'badge', ...first })
        // What it answers is from before the role, whatever comes after.
        await readOf('scope_roles')
        await scratch.db
          .insertInto('scope_roles')
          .values({
            id: makeId('scopeRole'),
            user_id: people.newCoach,
            scope_type: 'team',
            scope_id: team,
            role: 'coach',
            granted_by: people.sender
          })
          .execute()
        const ran = statements.length
        said.say('user_notices', { t: 'badge', ...second })
        await wait(50)
        expect(statements, 'nothing beside the pass').to.have.length(ran)
        expect(newCoach.told()).equals(0)
      } finally {
        release()
      }
      await until(() => coach.told() === 2, 'the coach told by both passes')
      await until(() => newCoach.told() > 0, 'the new coach told')
      await wait(50)
      expect(newCoach.told(), 'by the second pass alone').equals(1)
      expect(asked.join(), 'which read the second request').contains(second.r)
    })

    it('leave people named alone, offline scoring and moments to be told meanwhile', async function () {
      const member = await bell('member')
      const outsider = await bell('outsider')
      const child = await connect('child')
      await child.ask({ type: 'subscribe', topic: 'offlineSet' })
      const coach = await bell('coach')
      const notice = await request('participation', {}, [['team', team]])
      statements.length = 0
      const release = hold('group_requests')
      try {
        said.say('user_notices', { t: 'badge', ...notice })
        await readOf('group_requests')
        said.say('user_notices', { t: 'badge', u: [people.member] })
        said.say('user_notices', { t: 'offlineSet', u: [people.child] })
        said.say('user_notices', {
          t: 'badge',
          u: [people.outsider],
          at: new Date(Date.now() + 100).toISOString()
        })
        await until(
          () =>
            member.told() === 1 &&
            child.told('offlineSet') === 1 &&
            outsider.told() === 1,
          'the three told'
        )
        expect(coach.told(), 'the pass is still held').equals(0)
      } finally {
        release()
      }
      await until(() => coach.told() === 1, 'the coach told')
      await wait(50)
      expect(member.told()).equals(1)
      expect(child.told('offlineSet')).equals(1)
      expect(outsider.told()).equals(1)
    })

    it('tell a person one notice names and another’s side has as coach once', async function () {
      const coach = await bell('coach')
      const recorded = await request('membership', {}, [], [people.coach])
      const sided = await request('participation', {}, [['team', team]])
      said.say('user_notices', { t: 'badge', ...recorded })
      said.say('user_notices', { t: 'badge', ...sided })
      said.say('user_notices', {
        t: 'badge',
        ...sided,
        u: [people.sender, people.coach]
      })
      await until(() => coach.told() > 0, 'the coach told')
      await wait(100)
      expect(coach.told()).equals(1)
    })

    it('tell everybody from the pass after one whose read failed', async function () {
      const coach = await bell('coach')
      const outsider = await bell('outsider')
      const notice = await request('participation', {}, [['team', team]])
      failing = 'group_requests'
      said.say('user_notices', { t: 'badge', ...notice })
      await until(() => coach.told() > 0, 'the coach told')
      await wait(50)
      expect(coach.told()).equals(1)
      expect(outsider.told()).equals(0)
      expect(logged).to.have.length(1)
      expect(logged[0]).contains('the read failed')
    })

    it('read nothing for what waits once the socket is closed', async function () {
      const own = handFeed()
      const attached = await attach(own.feed)
      const shared = socketUrl
      socketUrl = attached.url
      try {
        await bell('coach')
        const running = await request('participation', {}, [['team', team]])
        const waiting = [
          await request('participation', {}, [['team', team]]),
          await request('participation', {}, [['team', keptTeam]])
        ]
        statements.length = 0
        asked.length = 0
        const release = hold('group_requests')
        try {
          own.say('user_notices', { t: 'badge', ...running })
          await readOf('group_requests')
          for (const notice of waiting)
            own.say('user_notices', { t: 'badge', ...notice })
          await attached.socket.close()
        } finally {
          release()
        }
        await wait(200)
        expect(
          statements.filter(sql => sql.includes('from "group_requests"')),
          'one pass'
        ).to.have.length(1)
        expect(asked.join()).contains(running.r)
        for (const notice of waiting)
          expect(asked.join()).not.contains(notice.r)
        expect(logged).deep.equals([])
      } finally {
        socketUrl = shared
        await shut(attached.server)
      }
    })

    it('read nothing with no socket on the worker', async function () {
      const requests = [
        await request('participation', {}, [['team', team]]),
        await request('participation', {}, [['team', keptTeam]])
      ]
      expect(socket.size()).equals(0)
      statements.length = 0
      burst(requests)
      await wait(200)
      expect(statements).deep.equals([])
      expect(logged).deep.equals([])
    })
  })
})
