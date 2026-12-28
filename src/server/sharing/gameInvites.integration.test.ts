import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { expect } from 'chai'
import { sql } from 'kysely'
import { after, afterEach, before, describe, it } from 'mocha'

import { asGameInvite, asRedeemed } from '../../common/api'
import { type ApiKeyPermission, asApiKey } from '../../common/apiKeys'
import { HttpError } from '../../common/errors'
import { makeId } from '../../common/ids'
import { userIdOfGumbo } from '../../common/userId'
import {
  type GuardianFixture,
  guardianFixture
} from '../../test/guardianFixture'
import { insertFixtureUsers } from '../../test/insertFixtureUsers'
import { recordStatements } from '../../test/pgStatements'
import {
  databaseUrlOf,
  listenScreenScopes,
  openScopeSocket,
  type ScopeSocket,
  type ScreenScopeNotices
} from '../../test/screenScopeNotices'
import { closeInto } from '../admin/people'
import { hashToken, makeToken } from '../auth/tokens'
import { apiKeyRoutes } from '../routes/apiKeys'
import { inviteRoutes } from '../routes/invites'
import { attachGameSocket, type GameSocketHandle } from '../socket/gameSocket'
import { redeemCode } from './gameInvites'

/**
 * Invites to one game, on `guardianFixture`'s `guardian-game-1`, Demo Visitors
 * at Demo Hawks, moved to today. The Hawks' coach makes them. Hank Majeski
 * (208) and Grant Hartwig (207) belong to neither team.
 */
describe('invites to one game', function () {
  this.timeout(180000)

  const HOUR = 60 * 60 * 1000
  const MINUTE = 60 * 1000
  const GUEST = 208
  const OTHER = 207
  const guestId = userIdOfGumbo(GUEST)
  const NOT_VALID = {
    code: 'notFound',
    message: 'This invite code is not valid.'
  }
  /** Codes nobody has made, each another one. */
  const wrong = (n: number): string => `wrng${String(n + 11).replace('0', 'z')}`

  let f: GuardianFixture
  let game: string
  let video: string

  before(async function () {
    f = await guardianFixture(undefined, undefined, (app, { db }) => {
      app.use('/api/v1', apiKeyRoutes(db, { sessionSecret: 'game-invites' }))
      // The harness's own invite routes know no public address.
      app.use(
        '/api/v1/site',
        inviteRoutes(db, {
          sendCode: async () => {
            throw new Error('Not in this test')
          },
          publicUrl: 'https://app.example.test'
        })
      )
    })
    ;({ id: game, videoId: video } = f.games[0])
    await starts(new Date(Date.now() - HOUR))
  })
  afterEach(async function () {
    for (const table of [
      'game_access',
      'game_invites',
      'incorrect_invite_codes',
      'invite_code_attempts',
      'user_api_keys'
    ] as const)
      await f.h.db.deleteFrom(table).execute()
    await f.h.resetLimits()
  })
  after(async function () {
    await f?.h.close()
  })

  const starts = async (
    startAt: Date,
    endAt: Date | null = null
  ): Promise<void> => {
    await f.h.db
      .updateTable('games')
      .set({ start_at: startAt, end_at: endAt })
      .where('id', '=', game)
      .execute()
  }
  const call = async (
    method: string,
    path: string,
    as: number | string | null,
    body?: unknown
  ): Promise<{ status: number; body: any; text: string }> => {
    const response = await f.h.request(method, path, body, as)
    const text = await response.text()
    return {
      status: response.status,
      body: text === '' ? undefined : JSON.parse(text),
      text
    }
  }
  const make = async (
    as: number | string | null = f.people.teamCoach
  ): ReturnType<typeof call> => await call('POST', `/games/${game}/invites`, as)
  const invite = async (): Promise<string> => {
    const made = await make()
    expect(made.status, made.text).equals(201)
    return made.body.code
  }
  /** An invite with a code of the test's choosing. */
  const store = async (code: string): Promise<void> => {
    await f.h.db
      .insertInto('game_invites')
      .values({
        code,
        game_id: game,
        created_by: null,
        expires_at: new Date(Date.now() + HOUR)
      })
      .execute()
  }
  const redeem = async (
    code: string,
    as: number | string | null = GUEST
  ): ReturnType<typeof call> =>
    await call('POST', `/join/${code}/redeem`, as, {})
  const expire = async (code: string): Promise<void> => {
    await f.h.db
      .updateTable('game_invites')
      .set({ expires_at: new Date(Date.now() - 1000) })
      .where('code', '=', code)
      .execute()
  }
  const playback = async (as: number, id = video): Promise<number> =>
    (await call('GET', `/videos/${id}/playback`, as)).status
  const count = async (userId = guestId): Promise<number> =>
    (
      await f.h.db
        .selectFrom('incorrect_invite_codes')
        .select('code')
        .where('user_id', '=', userId)
        .execute()
    ).length
  /**
   * Sends a code at a time of the test's own: `ok` when it was taken up, else
   * the refusal with the minutes it says to wait.
   */
  const at = async (
    now: Date,
    code: string,
    userId = guestId
  ): Promise<string> => {
    try {
      await redeemCode(
        f.h.db,
        { userId, isAdmin: false, scopes: [] },
        code,
        now
      )
      return 'ok'
    } catch (error) {
      if (!(error instanceof HttpError)) throw error
      const wait = (error.details as { retryAfterSec: number } | undefined)
        ?.retryAfterSec
      return wait == null ? error.code : `${error.code} ${wait / 60}`
    }
  }
  const apiKey = async (
    person: number,
    permissions: ApiKeyPermission[]
  ): Promise<string> => {
    const made = await f.h.request(
      'POST',
      '/me/api-keys',
      { name: 'Demo key', permissions },
      person
    )
    expect(made.status).equals(201)
    return asApiKey(await made.json()).secret ?? ''
  }

  describe('making one', function () {
    afterEach(async function () {
      await starts(new Date(Date.now() - HOUR))
    })
    const detail = async (as: number | null): Promise<unknown[]> => {
      const { body } = await call('GET', `/games/${game}`, as)
      return [body.canShare, body.canInvite]
    }

    it('is for whoever may share the game, and gives six characters and their address', async function () {
      const made = await make()
      expect(made.status).equals(201)
      expect(Object.keys(made.body).sort()).deep.equals([
        'code',
        'expiresAt',
        'url'
      ])
      expect(made.body.code).matches(/^[1-9A-HJ-NP-Za-km-z]{6}$/)
      const site = await call(
        'POST',
        `/site/games/${game}/invites`,
        f.people.teamCoach
      )
      const { code, url } = asGameInvite(site.body)
      expect(url).equals(`https://app.example.test/i/${code}`)
      expect(code).not.equals(made.body.code)
      for (const as of [f.people.guardian, 101, 105, 209]) {
        expect((await make(as)).status, String(as)).equals(201)
        expect(await detail(as), String(as)).deep.equals([true, true])
      }
      for (const as of [GUEST, f.people.follower]) {
        expect((await make(as)).status, String(as)).equals(403)
        expect(await detail(as), String(as)).deep.equals([false, false])
      }
      expect((await make(null)).status).equals(401)
      expect(await detail(null)).deep.equals([false, false])
      expect(
        (await call('POST', '/games/gam_none/invites', f.people.teamCoach))
          .status
      ).equals(404)
    })

    it('works until 72 hours after the scheduled ending, as it was when made', async function () {
      const startAt = new Date(Date.now() - 2 * HOUR)
      const endAt = new Date(Date.now() - HOUR)
      await starts(startAt, endAt)
      const ending = await make()
      expect(Date.parse(ending.body.expiresAt)).equals(
        endAt.getTime() + 72 * HOUR
      )
      await starts(startAt)
      const open = await make()
      expect(Date.parse(open.body.expiresAt)).equals(
        startAt.getTime() + 75 * HOUR
      )

      await starts(new Date(startAt.getTime() - 1000 * HOUR))
      const stored = await f.h.db
        .selectFrom('game_invites')
        .select('expires_at')
        .where('code', '=', open.body.code)
        .executeTakeFirstOrThrow()
      expect(stored.expires_at.toISOString()).equals(open.body.expiresAt)
      expect((await redeem(open.body.code)).status).equals(200)
      // Moved so far back, it has nothing left to invite to.
      expect((await make()).status).equals(409)
      expect(await detail(f.people.teamCoach)).deep.equals([true, false])
    })

    it('goes with its game, and its redemptions with it, found by index', async function () {
      const code = await invite()
      expect((await redeem(code)).status).equals(200)
      const { rows } = await sql<{ table: string; column: string }>`
        select c.conrelid::regclass::text as "table", a.attname as "column"
        from pg_constraint c
        join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
        where c.contype = 'f' and c.confdeltype = 'c'
          and c.conrelid in ('game_invites'::regclass,
            'game_invite_redemptions'::regclass)
          and exists (
            select 1 from pg_index i
            where i.indrelid = c.conrelid and i.indkey[0] = a.attnum
          )
        order by 1, 2
      `.execute(f.h.db)
      expect(rows).deep.equals([
        { table: 'game_invite_redemptions', column: 'code' },
        { table: 'game_invite_redemptions', column: 'user_id' },
        { table: 'game_invites', column: 'game_id' }
      ])
      await f.h.db.deleteFrom('game_invites').where('code', '=', code).execute()
      expect(
        await f.h.db.selectFrom('game_invite_redemptions').selectAll().execute()
      ).deep.equals([])
    })

    it('keeps the code out of what is recorded about making one', async function () {
      const code = await invite()
      // The row is written once the answer has gone.
      let row: unknown
      for (let tries = 0; row == null && tries < 100; tries++) {
        row = await f.h.db
          .selectFrom('audit_log')
          .select(['path', 'entity_type', 'entity_id', 'after'])
          .where('entity_type', '=', 'gameInvite')
          .orderBy('at', 'desc')
          .executeTakeFirst()
        if (row == null) await new Promise(resolve => setTimeout(resolve, 20))
      }
      expect(row).deep.include({ entity_id: game })
      expect(JSON.stringify(row)).not.includes(code)
    })
  })

  describe('redeeming one', function () {
    it('lets many people into that one game, and keeps them in once it has expired', async function () {
      const code = await invite()
      expect((await redeem(code, null)).status).equals(401)
      for (const as of [GUEST, OTHER]) {
        expect(await playback(as)).equals(403)
        const first = await redeem(code, as)
        expect(first.status, first.text).equals(200)
        expect(asRedeemed(first.body)).deep.equals({
          granted: true,
          scope: { kind: 'game', id: game, name: 'Demo Visitors at Demo Hawks' }
        })
      }
      await expire(code)
      for (const as of [GUEST, OTHER]) {
        const again = await redeem(code, as)
        expect(again.status).equals(200)
        expect(again.body.granted).equals(false)
        expect(again.body.scope.id).equals(game)
        expect(await playback(as)).equals(200)
        expect(await playback(as, f.games[1].videoId)).equals(403)
      }
      expect((await redeem(code, 106)).status).equals(404)
    })

    it('reads the case of a code', async function () {
      await store('aB3xYz')
      expect((await redeem('Ab3XyZ')).status).equals(404)
      expect((await redeem('aB3xYz')).status).equals(200)
    })

    it('says before login the same of a code there is and one there is not', async function () {
      const code = await invite()
      const custom = await call('POST', '/invites', 101, {
        scopeType: 'team',
        scopeId: f.teamA,
        code: 'Hawks7'
      })
      expect(custom.status, custom.text).equals(201)
      const answers = new Set<string>()
      for (const each of [code, 'Hawks7', wrong(0), ` ${code}`]) {
        const path = `/join/${encodeURIComponent(each)}`
        for (const as of [null, GUEST]) {
          const { sent } = await recordStatements(async () => {
            for (const [method, url, body] of [
              ['GET', path, undefined],
              ['POST', `${path}/email-code`, { email: 'new@example.test' }]
            ] as const) {
              const { status, text } = await call(method, url, as, body)
              answers.add(`${status} ${text}`)
            }
          })
          for (const { text } of sent) expect(text).not.includes('invites"')
        }
      }
      expect([...answers]).deep.equals([
        '404 {"code":"notFound","message":"Not found"}'
      ])
    })

    it('answers an unknown code and an expired one byte for byte alike', async function () {
      const code = await invite()
      await expire(code)
      const expired = await redeem(code)
      const unknown = await redeem(wrong(0))
      expect(expired.status).equals(404)
      expect(expired.body).deep.equals(NOT_VALID)
      expect([unknown.status, unknown.text]).deep.equals([
        expired.status,
        expired.text
      ])
    })

    it('takes up a group’s own six characters, in any case, and no code of theirs that is over', async function () {
      const custom = async (code: string): Promise<string> => {
        const made = await call('POST', '/invites', 101, {
          scopeType: 'team',
          scopeId: f.teamA,
          code
        })
        expect(made.status, made.text).equals(201)
        return made.body.id
      }
      const id = await custom('Demo99')
      try {
        await redeem(wrong(0))
        const first = await redeem('demo99')
        expect(first.status, first.text).equals(200)
        expect(asRedeemed(first.body)).deep.equals({
          granted: true,
          scope: { kind: 'team', id: f.teamA, name: 'Demo Hawks' }
        })
        expect(await count()).equals(0)
        // A second use of it is no reason to clear the count.
        await redeem(wrong(0))
        const again = await redeem('Demo99')
        expect([again.status, again.body.granted]).deep.equals([200, false])
        expect(await count()).equals(1)

        expect((await call('DELETE', `/invites/${id}`, 101)).status).equals(204)
        const over = await redeem('Demo99', OTHER)
        expect([over.status, over.body]).deep.equals([404, NOT_VALID])
        expect(await count(userIdOfGumbo(OTHER))).equals(1)
      } finally {
        await f.h.db
          .deleteFrom('memberships')
          .where('user_id', '=', guestId)
          .where('team_id', '=', f.teamA)
          .execute()
      }

      // And a game's code is no group's to choose, while its other case is.
      const code = 'Aames7'
      await store(code)
      const chosen = await call('POST', '/invites', 101, {
        scopeType: 'team',
        scopeId: f.teamA,
        code
      })
      expect(chosen.status).equals(409)
      await custom('aames7')
    })

    it('answers the kept account for a game its merged account was let into', async function () {
      const people: string[] = []
      for (const [id, first] of [
        [311, 'Rod'],
        [312, 'Rodney']
      ] as const) {
        await insertFixtureUsers(f.h.db, {
          id: userIdOfGumbo(id),
          legacyId: `usr_invites_${id}`,
          display_name: `${first} Carew`,
          first_name: first,
          last_name: 'Carew',
          login_enabled: true
        })
        people.push(userIdOfGumbo(id))
      }
      const [closing, keeping] = people
      const code = await invite()
      expect(await at(new Date(), code, closing)).equals('ok')
      await expire(code)
      expect(await at(new Date(), code, keeping)).equals('notFound')
      expect((await closeInto(f.h.db, closing, keeping)).closed).equals(true)
      expect(await at(new Date(), code, keeping)).equals('ok')
    })
  })

  describe('after incorrect codes', function () {
    it('waits 10 minutes from the third, twice as long after each, and at most a day', async function () {
      let now = new Date('2026-05-02T18:00:00Z')
      const later = (minutes: number): Date =>
        new Date(now.getTime() + minutes * MINUTE)
      expect(await at(now, wrong(1))).equals('notFound')
      expect(await at(now, wrong(2))).equals('notFound')
      const waits = [10, 20, 40, 80, 160, 320, 640, 1280, 1440, 1440, 1440]
      for (const [index, wait] of waits.entries()) {
        const nth = index + 3
        expect(await at(now, wrong(nth)), String(nth)).equals(
          `notFound ${wait}`
        )
        // Another is refused until the very end of the wait, and not counted.
        expect(await at(now, wrong(50))).equals(`rateLimited ${wait}`)
        expect(await at(later(wait - 1), wrong(51))).equals('rateLimited 1')
        expect(await count()).equals(nth)
        // Somebody else waits for nothing.
        expect(await at(now, wrong(0), userIdOfGumbo(OTHER))).equals('notFound')
        now = later(wait)
      }
    })

    it('refuses a good code in the wait, and takes it after', async function () {
      const code = await invite()
      const now = new Date()
      for (const n of [1, 2, 3]) await at(now, wrong(n))
      expect(await at(now, code)).equals('rateLimited 10')
      expect(await playback(GUEST)).equals(403)
      const after = new Date(now.getTime() + 10 * MINUTE)
      expect(await at(after, code)).equals('ok')
      expect(await count()).equals(0)
      // Its first use cleared the count and the wait; a second clears nothing.
      expect(await at(after, wrong(1))).equals('notFound')
      expect(await at(after, wrong(2))).equals('notFound')
      expect(await at(after, code)).equals('ok')
      expect(await count()).equals(2)
      expect(await at(after, wrong(3))).equals('notFound 10')
      expect(await at(after, code)).equals('rateLimited 10')
    })

    it('counts the same incorrect code once, however often it is sent', async function () {
      const now = new Date('2026-05-02T18:00:00Z')
      const after = new Date(now.getTime() + 10 * MINUTE)
      for (let time = 0; time < 5; time++)
        expect(await at(now, wrong(1))).equals('notFound')
      expect(await count()).equals(1)
      // The same letters in another case are another code.
      expect(await at(now, wrong(1).toUpperCase())).equals('notFound')
      expect(await count()).equals(2)
      expect(await at(now, wrong(2))).equals('notFound 10')
      expect(await at(now, wrong(2))).equals('rateLimited 10')
      for (let time = 0; time < 3; time++)
        expect(await at(after, wrong(2))).equals('notFound')
      expect(await count()).equals(3)
      expect(await at(after, wrong(3))).equals('notFound 20')
    })

    it('counts an expired code once, anew after a clear, and redeems one that has become good', async function () {
      const now = new Date()
      const expired = await invite()
      await expire(expired)
      for (let time = 0; time < 2; time++)
        expect(await at(now, expired)).equals('notFound')
      expect(await count()).equals(1)
      expect(await at(now, wrong(1))).equals('notFound')
      await store(wrong(1))
      expect(await at(now, wrong(1))).equals('ok')
      expect(await count()).equals(0)
      expect(await at(now, expired)).equals('notFound')
      expect(await count()).equals(1)
    })

    it('counts codes sent at once one after another, and one code once', async function () {
      const now = new Date()
      expect(
        await Promise.all([at(now, wrong(1)), at(now, wrong(2))])
      ).deep.equals(['notFound', 'notFound'])
      expect(await count()).equals(2)
      const third = await Promise.all(
        [wrong(3), wrong(3), wrong(3)].map(async code => await at(now, code))
      )
      expect(third.sort()).deep.equals([
        'notFound 10',
        'rateLimited 10',
        'rateLimited 10'
      ])
      expect(await count()).equals(3)
    })

    it('counts an API key’s and its owner’s together, and gives a key what its owner would get', async function () {
      const code = await invite()
      const writer = await apiKey(GUEST, ['people:write'])
      const reader = await apiKey(GUEST, ['people:read'])
      expect((await redeem(code, reader)).status).equals(403)
      expect((await redeem(wrong(1), writer)).status).equals(404)
      expect((await redeem(wrong(2), writer)).status).equals(404)
      const third = await redeem(wrong(3))
      expect([third.status, third.body]).deep.equals([
        404,
        { ...NOT_VALID, details: { retryAfterSec: 600 } }
      ])
      for (const as of [writer, GUEST]) {
        const waiting = await redeem(code, as)
        expect(waiting.status).equals(429)
        expect(waiting.body.details.reason).equals('inviteCodeWait')
        expect(waiting.body.details.retryAfterSec).within(500, 600)
      }
      await f.h.db
        .updateTable('invite_code_attempts')
        .set({ wait_until: new Date() })
        .execute()
      const redeemed = await redeem(code, writer)
      expect(redeemed.status, redeemed.text).equals(200)
      expect(redeemed.body.granted).equals(true)
      expect(await playback(GUEST)).equals(200)
    })

    it('lets a machine token neither in nor count', async function () {
      const token = makeToken()
      await f.h.db
        .insertInto('api_tokens')
        .values({
          id: makeId('apiToken'),
          user_id: guestId,
          label: 'Distributor',
          token_hash: hashToken(token)
        })
        .execute()
      expect((await redeem(await invite(), token)).status).equals(403)
      expect((await redeem(wrong(1), token)).status).equals(403)
      expect(await count()).equals(0)
      expect(await playback(GUEST)).equals(403)
    })

    it('reads and writes the same however many codes and people there are', async function () {
      const now = new Date()
      const code = await invite()
      const measured = async (): Promise<string[][]> => {
        const found: string[][] = []
        for (const each of [wrong(1), code]) {
          const { sent } = await recordStatements(
            async () => await at(now, each)
          )
          found.push(sent.map(({ text }) => text))
        }
        await f.h.db.deleteFrom('game_access').execute()
        await f.h.db.deleteFrom('game_invite_redemptions').execute()
        await f.h.db.deleteFrom('incorrect_invite_codes').execute()
        return found
      }
      const small = await measured()
      for (const statements of small) expect(statements.length).most(13)
      await sql`
        insert into game_invites (code, game_id, expires_at)
        select 'many' || n, ${game}, now() + interval '1 day'
        from generate_series(1, 1000) n
      `.execute(f.h.db)
      await sql`
        insert into game_invite_redemptions (code, user_id)
        select 'many' || n, ${userIdOfGumbo(OTHER)}
        from generate_series(1, 1000) n
      `.execute(f.h.db)
      expect(await measured()).deep.equals(small)
    })
  })

  describe('with other people’s screens open', function () {
    let notices: ScreenScopeNotices
    let server: Server
    let socket: GameSocketHandle
    const sockets: ScopeSocket[] = []
    let url = ''

    before(async function () {
      const { db } = f.h
      notices = await listenScreenScopes(db)
      server = createServer()
      socket = attachGameSocket(server, db, await databaseUrlOf(db), {
        pingMs: 60_000,
        stopSignals: null,
        screenNoticeSpreadMs: 0,
        log: () => undefined,
        fanout: { log: () => undefined },
        screenScopes: { log: () => undefined }
      })
      await socket.fanout.listening
      await socket.screenScopes.listening
      await new Promise<void>(resolve => {
        server.listen(0, '127.0.0.1', resolve)
      })
      url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/socket`
    })
    after(async function () {
      for (const each of sockets) each.close()
      await socket?.close()
      await new Promise<void>(resolve => {
        if (server == null) {
          resolve()
          return
        }
        server.close(() => {
          resolve()
        })
        server.closeAllConnections()
      })
      await notices?.close()
    })
    const open = async (userId: number): Promise<ScopeSocket> => {
      const opened = await openScopeSocket(url, f.h.tokens.get(userId)!)
      sockets.push(opened)
      return opened
    }

    it('tells whoever redeemed it alone, and only the first time', async function () {
      const code = await invite()
      const guest = await open(GUEST)
      await guest.ask({ type: 'subscribe', scope: 'home' })
      const members: ScopeSocket[] = []
      for (const frame of [
        { scope: 'home' },
        { scope: 'team', teamId: f.teamA },
        { scope: 'event', gameId: game }
      ]) {
        const member = await open(f.people.teamCoach)
        await member.ask({ type: 'subscribe', ...frame })
        members.push(member)
      }
      const mark = notices.mark()
      const from = guest.frames.length
      expect((await redeem(code)).status).equals(200)
      await guest.waitFor(from, frame => frame.type === 'changed', 'changed')
      expect(await notices.since(mark)).deep.equals([{ userId: guestId }])
      const told = guest.changes().length
      expect((await redeem(code)).status).equals(200)
      expect(await notices.since(mark)).lengthOf(1)
      await new Promise(resolve => setTimeout(resolve, 400))
      expect(guest.changes()).lengthOf(told)
      for (const member of members) expect(member.changes()).deep.equals([])
    })
  })
})
