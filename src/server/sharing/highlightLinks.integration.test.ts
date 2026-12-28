import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { expect } from 'chai'
import { type KyselyPlugin, sql } from 'kysely'
import { after, before, describe, it } from 'mocha'

import { asSharedHighlight } from '../../common/api'
import { userIdOfGumbo } from '../../common/userId'
import {
  type GuardianFixture,
  guardianFixture
} from '../../test/guardianFixture'
import { recordStatements } from '../../test/pgStatements'
import {
  databaseUrlOf,
  listenScreenScopes,
  openScopeSocket,
  type ScopeSocket,
  type ScreenScopeNotices
} from '../../test/screenScopeNotices'
import type { Actor } from '../auth/sessions'
import type { MediaContext } from '../media/mediaContext'
import { PlaylistCache } from '../media/spacesHls'
import { forgetSettings, highlightSettings } from '../settings'
import { attachGameSocket, type GameSocketHandle } from '../socket/gameSocket'
import {
  makeHighlightLink,
  readHighlightLink,
  viewHighlightLink
} from './highlightLinks'

/**
 * A shared highlight, on `guardianFixture`'s `guardian-game-1`: four credited
 * plays, Alfonso's at 0, 2 and 3 and Ben's at 1, in one recording. The Hawks'
 * coach shares, and Hank Majeski, who belongs to neither team, watches.
 */
describe('links that play one highlight', function () {
  this.timeout(180000)

  const EXPIRED = 'This highlight link has expired or is not valid.'
  const VIEWER = 208
  const viewerId = userIdOfGumbo(VIEWER)
  const DAY_MS = 24 * 60 * 60 * 1000

  let f: GuardianFixture
  let game: string
  let video: string

  before(async function () {
    f = await guardianFixture()
    ;({ id: game, videoId: video } = f.games[0])
  })
  after(async function () {
    await f?.h.close()
  })

  const call = async (
    method: string,
    path: string,
    userId: number | null,
    body?: unknown
  ): Promise<{ status: number; body: any; text: string }> => {
    const response = await f.h.request(method, path, body, userId)
    const text = await response.text()
    return {
      status: response.status,
      body: text === '' ? undefined : JSON.parse(text),
      text
    }
  }
  const share = async (
    atBatIndex: number,
    userId: number | null = f.people.teamCoach
  ): ReturnType<typeof call> =>
    await call('POST', `/games/${game}/highlight-links`, userId, {
      videoId: video,
      atBatIndex
    })
  const linkTo = async (atBatIndex: number): Promise<string> => {
    const made = await share(atBatIndex)
    expect(made.status, made.text).equals(201)
    return made.body.key
  }
  const read = async (
    key: string,
    userId: number | null = null
  ): ReturnType<typeof call> =>
    await call('GET', `/highlight-links/${key}`, userId)
  const view = async (
    key: string,
    userId: number | null = VIEWER
  ): ReturnType<typeof call> =>
    await call('POST', `/highlight-links/${key}/viewers`, userId, {})
  const listed = async (): Promise<any[]> =>
    (await call('GET', `/videos/${video}/highlights`, f.people.teamCoach)).body
      .highlights
  const leave = async (): Promise<void> => {
    await f.h.db
      .deleteFrom('game_access')
      .where('user_id', '=', viewerId)
      .execute()
  }
  /** Changes what is stored while `work` runs, and puts it back. */
  const having = async (
    change: string,
    undo: string,
    work: () => Promise<void>
  ): Promise<void> => {
    await sql.raw(change).execute(f.h.db)
    try {
      await work()
    } finally {
      await sql.raw(undo).execute(f.h.db)
    }
  }
  const days = async (value: number): Promise<void> => {
    await f.h.db
      .insertInto('system_settings')
      .values({ key: 'highlights.shareDays', value: JSON.stringify(value) })
      .onConflict(conflict =>
        conflict.column('key').doUpdateSet({ value: JSON.stringify(value) })
      )
      .execute()
  }

  it('plays the highlight as the list has it, for anybody, and says nothing else', async function () {
    const [, second] = await listed()
    const made = await share(second.atBatIndex)
    expect(made.status).equals(201)
    expect(Object.keys(made.body).sort()).deep.equals([
      'expiresAt',
      'key',
      'url'
    ])
    expect(made.body.key).matches(/^[1-9A-HJ-NP-Za-km-z]{22}$/)
    expect(made.body.url.endsWith(`/h/${made.body.key}`)).equals(true)

    for (const userId of [null, VIEWER, f.people.teamCoach]) {
      const answer = await read(made.body.key, userId)
      expect(answer.status).equals(200)
      expect(Object.keys(answer.body).sort()).deep.equals([
        'endOffsetSec',
        'expiresAt',
        'playback',
        'startOffsetSec',
        'stillUrl'
      ])
      const shared = asSharedHighlight(answer.body)
      expect(shared.startOffsetSec).equals(second.startOffsetSec)
      expect(shared.endOffsetSec).equals(second.endOffsetSec)
      expect(shared.expiresAt).equals(made.body.expiresAt)
      expect(shared.playback.videoId).equals(video)
      const path = (url: string): string => url.split('?')[0]
      expect(path(shared.stillUrl)).equals(path(second.stillUrl))
      // Nobody's name, no team's, no game's: only the video is named.
      const names = [
        ...f.players.flatMap(player => [player.first, player.last]),
        'Demo',
        'Hawks',
        'Visitors',
        'Strikeout',
        game,
        f.teamA,
        f.standaloneTeam,
        userIdOfGumbo(f.players[1].id)
      ]
      for (const name of names) expect(answer.text).not.includes(name)
    }
  })

  it('is made by whoever may share, of a play on show in a video of that game', async function () {
    for (const userId of [f.people.guardian, 101, 105, 209])
      expect((await share(0, userId)).status, String(userId)).equals(201)
    for (const userId of [VIEWER, f.people.follower])
      expect((await share(0, userId)).status, String(userId)).equals(403)
    expect((await share(0, null)).status).equals(401)

    const post = async (gameId: string, body: unknown): Promise<number> =>
      (
        await call(
          'POST',
          `/games/${gameId}/highlight-links`,
          f.people.teamCoach,
          body
        )
      ).status
    expect(await post('gam_none', { videoId: video, atBatIndex: 0 })).equals(
      404
    )
    expect(await post(game, { videoId: 'vid_none', atBatIndex: 0 })).equals(404)
    expect(
      await post(game, { videoId: f.games[1].videoId, atBatIndex: 0 })
    ).equals(404)
    expect(await post(game, { videoId: video, atBatIndex: 99 })).equals(404)
    for (const body of [
      {},
      { videoId: video },
      { videoId: video, atBatIndex: '0' },
      { videoId: video, atBatIndex: 0.5 },
      { videoId: video, atBatIndex: -1 },
      { videoId: video, atBatIndex: 2 ** 31 }
    ])
      expect(await post(game, body), JSON.stringify(body)).equals(400)
  })

  it('can be made of every play the list shows and of none it drops', async function () {
    const shown = new Set((await listed()).map(each => each.atBatIndex))
    expect([...shown]).deep.equals([0, 1, 2, 3])
    const play = f.h.db
      .selectFrom('events')
      .where('gameId', '=', game)
      .where('atBatIndex', '=', 1)
    const { gumbo } = await play.select('gumbo').executeTakeFirstOrThrow()
    const stored = gumbo as { result: object; credits: object[] }
    const store = async (next: unknown): Promise<void> => {
      await f.h.db
        .updateTable('events')
        .set({ gumbo: JSON.stringify(next) })
        .where('gameId', '=', game)
        .where('atBatIndex', '=', 1)
        .execute()
    }
    await f.h.db
      .insertInto('teams')
      .values({ id: 'tem_outside', name: 'Demo Outsiders', kind: 'external' })
      .execute()
    const [credit] = stored.credits
    try {
      // An error, a play nobody is credited with, a credit that names nobody,
      // and one of an outside team nobody runs.
      for (const [what, next] of [
        [
          'error',
          { ...stored, result: { ...stored.result, eventType: 'field_error' } }
        ],
        ['no credit', { ...stored, credits: [] }],
        [
          'nobody named',
          {
            ...stored,
            credits: [
              {
                ...credit,
                creditUserId: null,
                credit: { name: '', role: 'pitcher', position: null }
              }
            ]
          }
        ],
        [
          'outside team',
          { ...stored, credits: [{ ...credit, teamId: 'tem_outside' }] }
        ]
      ] as const) {
        await store(next)
        expect(
          (await listed()).map(each => each.atBatIndex),
          what
        ).deep.equals([0, 2, 3])
        for (const index of [0, 1, 2, 3])
          expect((await share(index)).status, `${what}: ${index}`).equals(
            index === 1 ? 404 : 201
          )
      }
    } finally {
      await store(stored)
      await f.h.db.deleteFrom('teams').where('id', '=', 'tem_outside').execute()
    }
    expect((await share(1)).status).equals(201)
  })

  it('answers one 404 for a link that is unknown, over, or plays nothing now', async function () {
    const key = await linkTo(2)
    const refused = async (what: string, sent = key): Promise<void> => {
      for (const answer of [await read(sent), await view(sent)]) {
        expect(answer.status, what).equals(404)
        expect(answer.body.message, what).equals(EXPIRED)
      }
    }
    await refused('unknown', '1111111111111111111111')
    await refused('other case', key.toLowerCase() + 'x')
    for (const [what, change, undo] of [
      [
        'expired',
        `update highlight_links set expires_at = now() - interval '1 second' where key = '${key}'`,
        `update highlight_links set expires_at = now() + interval '1 day' where key = '${key}'`
      ],
      [
        'hidden video',
        `update videos set hidden = true where id = '${video}'`,
        `update videos set hidden = false where id = '${video}'`
      ],
      [
        'hidden play',
        `update events set hidden = true where "gameId" = '${game}' and "atBatIndex" = 2`,
        `update events set hidden = false where "gameId" = '${game}' and "atBatIndex" = 2`
      ],
      [
        'withheld game',
        `update games set ingest_status = 'scoreMismatch' where id = '${game}'`,
        `update games set ingest_status = 'none' where id = '${game}'`
      ],
      [
        'a video moved to another game',
        `update videos set game_id = '${f.games[1].id}' where id = '${video}'`,
        `update videos set game_id = '${game}' where id = '${video}'`
      ]
    ])
      await having(change, undo, async () => {
        await refused(what)
      })
    expect((await read(key)).status).equals(200)
  })

  it('follows the play when the game’s plays are stored again', async function () {
    const key = await linkTo(3)
    const before = (await read(key)).body
    const plays = await f.h.db
      .selectFrom('events')
      .select(['id', 'gameId', 'startTime', 'battingTeamId', 'gumbo'])
      .where('gameId', '=', game)
      .execute()
    const replace = async (suffix: string): Promise<void> => {
      await f.h.db.deleteFrom('events').where('gameId', '=', game).execute()
      for (const play of plays)
        await f.h.db
          .insertInto('events')
          .values({
            ...play,
            id: play.id + suffix,
            gumbo: JSON.stringify(play.gumbo)
          })
          .execute()
    }
    await replace('_again')
    try {
      expect((await read(key)).body.startOffsetSec).equals(
        before.startOffsetSec
      )
      await f.h.db
        .updateTable('events')
        .set({ timeNudgeSec: 7 })
        .where('gameId', '=', game)
        .execute()
      const after = (await read(key)).body
      expect(after.startOffsetSec).equals(before.startOffsetSec + 7)
      expect(after.endOffsetSec).equals(before.endOffsetSec + 7)
    } finally {
      await replace('')
    }
  })

  it('lasts the node’s days from when it was made, whatever is saved later', async function () {
    const lasts = async (key: string): Promise<number> => {
      const row = await f.h.db
        .selectFrom('highlight_links')
        .select(['created_at', 'expires_at'])
        .where('key', '=', key)
        .executeTakeFirstOrThrow()
      return (row.expires_at.getTime() - row.created_at.getTime()) / DAY_MS
    }
    try {
      const week = await linkTo(0)
      expect(await lasts(week)).closeTo(7, 0.01)
      // Another worker saves it: this one still holds what it read before.
      await highlightSettings(f.h.db, true)
      await days(3)
      expect((await highlightSettings(f.h.db)).shareDays).equals(7)
      expect(await lasts(await linkTo(0))).closeTo(3, 0.01)
      expect(await lasts(week)).closeTo(7, 0.01)
    } finally {
      await f.h.db
        .deleteFrom('system_settings')
        .where('key', '=', 'highlights.shareDays')
        .execute()
      forgetSettings()
    }
  })

  it('goes with its game or its video, and stays without whoever made it', async function () {
    const key = await linkTo(0)
    const rows = async (): Promise<Array<{ created_by: string | null }>> =>
      await f.h.db
        .selectFrom('highlight_links')
        .select('created_by')
        .where('key', '=', key)
        .execute()
    expect(await rows()).deep.equals([
      { created_by: userIdOfGumbo(f.people.teamCoach) }
    ])
    const rules = await sql<{ column: string; rule: string }>`
      select attname as column, confdeltype as rule
      from pg_constraint
      join pg_attribute on attrelid = conrelid and attnum = conkey[1]
      where conrelid = 'highlight_links'::regclass and contype = 'f'
      order by attname`.execute(f.h.db)
    expect(rules.rows).deep.equals([
      { column: 'created_by', rule: 'n' },
      { column: 'game_id', rule: 'c' },
      { column: 'video_id', rule: 'c' }
    ])
  })

  it('lets a viewer into that one game, once, and nobody signed out', async function () {
    const key = await linkTo(2)
    expect((await view(key, null)).status).equals(401)
    const playback = async (): Promise<number> =>
      (await call('GET', `/videos/${video}/playback`, VIEWER)).status
    expect(await playback()).equals(403)
    try {
      const shared = (await read(key)).body
      for (let time = 0; time < 2; time++) {
        const opened = await view(key)
        expect(opened.status).equals(200)
        expect(opened.body).deep.equals({
          gameId: game,
          videoId: video,
          startOffsetSec: shared.startOffsetSec
        })
      }
      const rows = await f.h.db
        .selectFrom('game_access')
        .select(['game_id', 'user_id'])
        .execute()
      expect(rows).deep.equals([{ game_id: game, user_id: viewerId }])
      expect(await playback()).equals(200)
      expect(
        (await call('GET', `/videos/${f.games[1].videoId}/playback`, VIEWER))
          .status
      ).equals(403)
    } finally {
      await leave()
    }
  })

  it('keeps the key out of what is recorded about making one', async function () {
    const key = await linkTo(1)
    // The row is written once the answer has gone.
    let row: unknown
    for (let tries = 0; row == null && tries < 100; tries++) {
      row = await f.h.db
        .selectFrom('audit_log')
        .select(['path', 'entity_type', 'entity_id', 'after'])
        .where('path', 'like', '%/highlight-links')
        .orderBy('at', 'desc')
        .executeTakeFirst()
      if (row == null) await new Promise(resolve => setTimeout(resolve, 20))
    }
    expect(row).deep.include({ entity_type: 'highlightLink', entity_id: game })
    expect(JSON.stringify(row)).not.includes(key)
  })

  it('reads and writes the same however many teams and plays there are', async function () {
    let rows = 0
    const counting: KyselyPlugin = {
      transformQuery: args => args.node,
      transformResult: async args => {
        rows += args.result.rows.length
        return args.result
      }
    }
    const db = f.h.db.withPlugin(counting)
    const media: MediaContext = {
      mediaRoot: '.',
      ffmpegPath: 'ffmpeg',
      mediaSecret: 'secret',
      publicUrl: 'https://app.example.test',
      space: f.h.space
    }
    const playlists = new PlaylistCache({ space: f.h.space, expiresSec: 60 })
    const coach: Actor = {
      userId: userIdOfGumbo(f.people.teamCoach),
      isAdmin: false,
      scopes: []
    }
    const viewer: Actor = { userId: viewerId, isAdmin: false, scopes: [] }
    const key = await linkTo(0)
    const work: Array<[string, () => Promise<unknown>]> = [
      [
        'making one',
        async () =>
          await makeHighlightLink(db, media.publicUrl, coach, game, {
            videoId: video,
            atBatIndex: 0
          })
      ],
      [
        'reading one',
        async () => await readHighlightLink(db, media, playlists, key)
      ],
      ['viewing one', async () => await viewHighlightLink(db, viewer, key)]
    ]
    const measured = async (): Promise<
      Record<string, { statements: string[]; rows: number }>
    > => {
      const found: Record<string, { statements: string[]; rows: number }> = {}
      for (const [what, run] of work) {
        await leave()
        forgetSettings()
        rows = 0
        const { sent } = await recordStatements(async () => await run())
        found[what] = { statements: sent.map(each => each.text), rows }
      }
      await leave()
      return found
    }
    const small = await measured()
    for (const [what, { statements }] of Object.entries(small)) {
      expect(statements.length, what).most(16)
      // No name is read: the book's stamps and its people are asked for alone.
      for (const text of statements) {
        expect(text, what).not.includes('"gumbo_ids"')
        expect(text, what).not.includes('"display_name"')
      }
    }

    await sql`
      insert into teams (id, name)
      select 'tem_many_' || n, 'Demo Many ' || n from generate_series(1, 500) n
    `.execute(f.h.db)
    await sql`
      insert into events (id, "gameId", "startTime", "battingTeamId", gumbo)
      select 'evt_many_' || n, "gameId", "startTime", "battingTeamId",
        jsonb_set(gumbo, '{about,atBatIndex}', to_jsonb(3 + n))
      from events, generate_series(1, 96) n
      where id = ${`evt_guardian_${game}_0`}
    `.execute(f.h.db)
    try {
      expect(await listed()).lengthOf(100)
      expect(await measured()).deep.equals(small)
    } finally {
      await f.h.db
        .deleteFrom('events')
        .where('id', 'like', 'evt_many_%')
        .execute()
      await f.h.db
        .deleteFrom('teams')
        .where('id', 'like', 'tem_many_%')
        .execute()
    }
  })

  it('warms its own one still once it has answered, and the others warm none', async function () {
    const key = await linkTo(2)
    const asked: string[] = []
    const real = globalThis.fetch
    globalThis.fetch = async (input, init) => {
      const url = String(input instanceof Request ? input.url : input)
      const still = /\/stills\/(\d+)\.jpg\?X-Amz/.exec(url)
      if (still != null) asked.push(still[1])
      return await real(input, init)
    }
    try {
      await share(2)
      await view(key)
      await new Promise(resolve => setTimeout(resolve, 300))
      expect(asked).deep.equals([])
      const { stillUrl } = (await read(key)).body
      const deadline = Date.now() + 5000
      while (asked.length === 0 && Date.now() < deadline)
        await new Promise(resolve => setTimeout(resolve, 20))
      await new Promise(resolve => setTimeout(resolve, 300))
      expect(asked).deep.equals([/\/stills\/(\d+)\.jpg/.exec(stillUrl)?.[1]])
    } finally {
      globalThis.fetch = real
      await leave()
    }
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

    it('tells the viewer alone, and only the first time', async function () {
      const key = await linkTo(0)
      const viewer = await open(VIEWER)
      await viewer.ask({ type: 'subscribe', scope: 'home' })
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
      try {
        const from = viewer.frames.length
        expect((await view(key)).status).equals(200)
        await viewer.waitFor(from, frame => frame.type === 'changed', 'changed')
        expect(await notices.since(mark)).deep.equals([{ userId: viewerId }])
        const told = viewer.changes().length
        expect((await view(key)).status).equals(200)
        expect(await notices.since(mark)).lengthOf(1)
        await new Promise(resolve => setTimeout(resolve, 400))
        expect(viewer.changes()).lengthOf(told)
        for (const member of members) expect(member.changes()).deep.equals([])
      } finally {
        await leave()
      }
    })
  })
})
