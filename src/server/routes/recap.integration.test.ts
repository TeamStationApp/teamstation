import { expect } from 'chai'
import { type Kysely, sql } from 'kysely'
import { after, afterEach, before, beforeEach, describe, it } from 'mocha'

import { asGameDetail } from '../../common/api'
import { asGameRecap, type GameRecap } from '../../common/gameRecap'
import type { GumboPlay } from '../../common/gumboPlay'
import { type FakeAnthropic, fakeAnthropic } from '../../test/fakeAnthropic'
import { type GroupFixture, groupFixture } from '../../test/groupFixtures'
import { fixtureUserId } from '../../test/insertFixtureUsers'
import { recordStatements, type SentStatement } from '../../test/pgStatements'
import { walkOffGame } from '../../test/recapGames'
import { DOCUMENT, type RecapWorld, recapWorld } from '../../test/recapWorld'
import {
  asImportedWithPitches,
  AWAY_PLAYERS,
  HOME_PLAYERS,
  REPLAY_TEAMS
} from '../../test/replayGameFixture'
import type { Stoppable } from '../backgroundJobs'
import type { Database } from '../db/database'
import { TESS_HEADER } from '../middleware/withAuth'
import { recapWriter } from '../recap/model'
import { recapVersion, scopeOf } from '../recap/version'
import { startRecapWorker } from '../recap/worker'
import { recapRoutes } from './recap'

/** On the home team, on neither, and a node administrator. */
const MEMBER = 103
const OUTSIDER = 104
const ADMIN = 105
/** A member of the away team's division, and of neither team. */
const NEIGHBOR = 106

describe('GET /games/:gameId/recap', function () {
  this.timeout(120000)
  let f: GroupFixture
  let db: Kysely<Database>
  let world: RecapWorld
  let model: FakeAnthropic
  let plays: GumboPlay[]
  let games = 0
  let gameId = ''
  let worker: Stoppable | undefined

  before(async function () {
    f = await groupFixture(undefined, undefined, (app, { db }) => {
      app.use('/api/v1', recapRoutes(db))
    })
    db = f.h.db
    world = await recapWorld(db)
    model = await fakeAnthropic()
    plays = await walkOffGame()
    await db
      .insertInto('memberships')
      .values({
        id: 'mem_recap_member',
        user_id: fixtureUserId(MEMBER),
        team_id: REPLAY_TEAMS.home.id,
        role: 'member'
      })
      .execute()
    await db
      .insertInto('scope_roles')
      .values({
        id: 'srl_recap_scorer',
        user_id: fixtureUserId(MEMBER),
        scope_type: 'team',
        scope_id: REPLAY_TEAMS.home.id,
        role: 'scorekeeper'
      })
      .execute()
  })
  after(async function () {
    await model?.close()
    await world?.close()
    await f?.h.close()
  })
  beforeEach(async function () {
    gameId = `gam_read_${(games += 1)}`
    await world.addGame(gameId, { venue: 'Riverside Park' })
    model.setRecap()
    model.calls.length = 0
  })
  afterEach(async function () {
    await worker?.stop()
    worker = undefined
    await db.deleteFrom('game_recaps').execute()
  })

  const startWorker = (): void => {
    worker = startRecapWorker({
      db,
      write: recapWriter(
        { apiKey: 'test-key', baseUrl: model.baseUrl },
        { log: () => undefined }
      ),
      tickMs: 10
    })
  }
  const read = async (id = gameId, user = MEMBER): Promise<GameRecap> => {
    const response = await f.h.request(
      'GET',
      `/games/${id}/recap`,
      undefined,
      user
    )
    expect(response.status).equals(200)
    return asGameRecap(await response.json())
  }
  const nothing = (status: string): object => ({
    status,
    document: null,
    clips: {}
  })
  const untilReady = async (id = gameId): Promise<GameRecap> => {
    const deadline = Date.now() + 10_000
    for (;;) {
      const recap = await read(id)
      if (recap.status === 'ready') return recap
      expect(recap).deep.equals(nothing('pending'))
      if (Date.now() > deadline) throw new Error('The recap never came')
      await new Promise(resolve => setTimeout(resolve, 10))
    }
  }

  it('is for whoever may see the game, and asks for nothing of anybody else', async function () {
    await world.post(gameId, plays, { recap: 'forget' })
    const status = async (
      user: number | null,
      id = gameId
    ): Promise<unknown> => {
      const response = await f.h.request(
        'GET',
        `/games/${id}/recap`,
        undefined,
        user
      )
      return [response.status, (await response.json()).code]
    }
    expect(await status(null)).deep.equals([401, 'unauthorized'])
    expect(await status(OUTSIDER)).deep.equals([403, 'membersOnly'])
    expect(((await status(MEMBER, 'gam_none')) as unknown[])[0]).equals(404)
    expect(await world.row(gameId)).equals(undefined)
    expect(await status(MEMBER)).deep.equals([200, undefined])
    for (const failure of ['outside', 'game'] as const) {
      await world.settle(gameId, { failure, dueIn: -60 })
      const before = (await world.row(gameId))!.request_id
      expect(await status(OUTSIDER)).deep.equals([403, 'membersOnly'])
      expect(await world.row(gameId)).deep.include({
        request_id: before,
        status: 'failed'
      })
    }
  })

  it('is for the away team’s division too, while a game between divisions counts in both', async function () {
    await db
      .insertInto('division_members')
      .values({
        id: 'dvm_recap_neighbor',
        user_id: fixtureUserId(NEIGHBOR),
        division_id: f.divisionB
      })
      .execute()
    const said = async (): Promise<unknown> => {
      const { code, status } = await (
        await f.h.request('GET', `/games/${gameId}/recap`, undefined, NEIGHBOR)
      ).json()
      return code ?? status
    }
    await world.post(gameId, plays, { recap: 'forget' })
    expect(await said()).equals('membersOnly')
    const between = { division_id: f.divisionA, cross_division_id: f.divisionB }
    for (const [inBoth, answer] of [
      [false, 'membersOnly'],
      [true, 'pending']
    ] as const) {
      await db
        .updateTable('games')
        .set({ ...between, counts_in_both: inBoth })
        .where('id', '=', gameId)
        .execute()
      expect(await said()).equals(answer)
    }
  })

  it('is absent for a game with no recap to have, as the game itself says', async function () {
    const said = async (id = gameId): Promise<boolean> => {
      const response = await f.h.request('GET', `/games/${id}`, undefined, 103)
      return asGameDetail(await response.json()).hasRecap
    }
    const agree = async (has: boolean): Promise<void> => {
      expect(await said()).equals(has)
      expect(await read()).deep.equals(nothing(has ? 'pending' : 'absent'))
    }
    await agree(false)
    await world.post(gameId, plays.slice(0, 4))
    await agree(false)
    await world.post(gameId, plays)
    await agree(true)
    await db
      .updateTable('games')
      .set({ status: 'cancelled' })
      .where('id', '=', gameId)
      .execute()
    await agree(false)

    // A final score alone is final, and has nothing to tell of.
    gameId = `${gameId}_score`
    await world.addGame(gameId)
    await world.post(gameId, plays.slice(-1))
    await agree(false)
    expect(await world.row(gameId)).equals(undefined)
  })

  it('has none while a forfeit stands, and the same one again once it is undone', async function () {
    const forfeit = async (result: 'forfeit' | null): Promise<void> => {
      await db
        .updateTable('games')
        .set({
          official_result: result,
          forfeiting_team_id: result == null ? null : REPLAY_TEAMS.home.id,
          official_home_score: result == null ? null : 0,
          official_away_score: result == null ? null : 7
        })
        .where('id', '=', gameId)
        .execute()
    }
    const hasRecap = async (): Promise<boolean> => {
      const response = await f.h.request('GET', `/games/${gameId}`)
      return asGameDetail(await response.json()).hasRecap
    }
    // One still to be written as the forfeit is recorded is not.
    await world.post(gameId, plays)
    await forfeit('forfeit')
    expect(await hasRecap()).equals(false)
    expect(await read()).deep.equals(nothing('absent'))
    startWorker()
    const deadline = Date.now() + 10_000
    while ((await world.row(gameId)) != null) {
      if (Date.now() > deadline) throw new Error('The recap still waits')
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    expect(model.calls).lengthOf(0)
    expect(await read()).deep.equals(nothing('absent'))
    expect(await world.row(gameId)).equals(undefined)

    // One written before is held back, and stands after the undo.
    await forfeit(null)
    expect(await hasRecap()).equals(true)
    const recap = await untilReady()
    await forfeit('forfeit')
    expect(await read()).deep.equals(nothing('absent'))
    await forfeit(null)
    expect(await read()).deep.equals(recap)
    expect(model.calls).lengthOf(1)
  })

  it('has an older game written once, for however many visits at once', async function () {
    await world.post(gameId, plays, { recap: 'forget' })
    const first = await Promise.all(
      Array.from({ length: 10 }, async () => await read())
    )
    for (const recap of first) expect(recap).deep.equals(nothing('pending'))
    const row = (await world.row(gameId))!
    expect(row.dueIn).most(0)
    startWorker()
    const { document } = await untilReady()
    expect(document!.headline).equals('Harbor Hawks 4, Valley Pines 5')
    expect((await world.row(gameId))!.request_id).equals(row.request_id)
    expect(model.calls).lengthOf(1)
  })

  it('is asked for by a scorer’s post, and not by an importer’s', async function () {
    await db
      .updateTable('games')
      .set({ scoringOwner: 'teamstation' })
      .where('id', '=', gameId)
      .execute()
    await world.post(gameId, plays.slice(0, -1))
    const posted = await f.h.request(
      'POST',
      `/games/${gameId}/events`,
      {
        mode: 'live',
        source: { system: 'teamstation' },
        plays: plays.slice(-1),
        currentPlay: null,
        scoringBase: null
      },
      MEMBER
    )
    expect(posted.status, await posted.clone().text()).equals(200)
    expect((await world.row(gameId))?.status).equals('pending')

    const other = `${gameId}_import`
    await world.addGame(other)
    const imported = await f.h.request(
      'POST',
      `/games/${other}/events`,
      {
        source: { system: 'outsideScorer' },
        plays: plays.map(asImportedWithPitches)
      },
      ADMIN
    )
    expect(imported.status, await imported.clone().text()).equals(200)
    expect(await world.row(other)).equals(undefined)
  })

  it('has one failed for an outside reason written again, ten minutes on', async function () {
    await world.post(gameId, plays)
    for (const dueIn of [600, 1]) {
      await world.settle(gameId, { failure: 'outside', dueIn })
      expect(await read()).deep.equals(nothing('failed'))
    }
    await world.settle(gameId, { failure: 'game', dueIn: -86_400 })
    expect(await read()).deep.equals(nothing('failed'))
    expect((await world.row(gameId))!.status).equals('failed')

    await world.settle(gameId, { failure: 'outside', dueIn: -1 })
    expect(await read()).deep.equals(nothing('pending'))
    startWorker()
    expect((await untilReady()).document).not.equals(null)
    expect(model.calls).lengthOf(1)
  })

  it('withholds a text whose names, teams, place or day changed, and has it written again', async function () {
    await world.post(gameId, plays)
    startWorker()
    await untilReady()
    await db
      .insertInto('venues')
      .values(
        ['Asia/Tokyo', 'America/Denver'].map((timezone, i) => ({
          id: `ven_read_${i}`,
          google_place_id: `place_read_${i}`,
          name: 'Riverside Park',
          address: '1 Example Way',
          latitude: 35.67,
          longitude: 139.65,
          timezone
        }))
      )
      .execute()
    await db
      .insertInto('venue_fields')
      .values(
        [0, 1].map(i => ({
          id: `vfd_read_${i}`,
          venue_id: `ven_read_${i}`,
          name: 'Field 2',
          sizes: ['50/70']
        }))
      )
      .execute()
    const game = async (set: Record<string, unknown>): Promise<void> => {
      await db.updateTable('games').set(set).where('id', '=', gameId).execute()
    }
    const changes: Array<[string, () => Promise<unknown>, RegExp]> = [
      [
        'a rename',
        async () =>
          await db
            .updateTable('users')
            .set({ first_name: 'Reggie', display_name: 'Reggie Judge' })
            .where('id', '=', fixtureUserId(9102))
            .execute(),
        /Reggie J/
      ],
      [
        'a team’s new name',
        async () =>
          await db
            .updateTable('teams')
            .set({ name: 'Harbor Kites' })
            .where('id', '=', REPLAY_TEAMS.away.id)
            .execute(),
        /Harbor Kites/
      ],
      [
        'a new venue text',
        async () => {
          await game({ venue: 'Hilltop Park' })
        },
        /Hilltop Park/
      ],
      [
        'a field whose day is another',
        async () => {
          await game({ field_id: 'vfd_read_0', field_size: '50/70' })
        },
        /April 19, 2026/
      ],
      [
        'another day',
        async () => {
          await game({ start_at: new Date('2026-04-24T18:00:00Z') })
        },
        /April 25, 2026/
      ]
    ]
    for (const [what, change, says] of changes) {
      const { request_id: before } = (await world.row(gameId))!
      const asked = model.calls.length
      await change()
      const [first] = await Promise.all(
        Array.from({ length: 10 }, async () => await read())
      )
      expect(first, what).deep.equals(nothing('pending'))
      await untilReady()
      expect((await world.row(gameId))!.request_id, what).not.equals(before)
      expect(model.calls.length, what).equals(asked + 1)
      expect(JSON.stringify(model.calls.at(-1)), what).match(says)
    }
  })

  it('is one text for a member, an administrator and Tess, and follows the names’ privacy', async function () {
    const privacy = async (
      format: 'full' | 'firstLastInitial' | 'initials'
    ): Promise<void> => {
      await db
        .updateTable('teams')
        .set({ player_name_privacy: format })
        .where('id', 'in', [REPLAY_TEAMS.home.id, REPLAY_TEAMS.away.id])
        .execute()
    }
    await privacy('full')
    await world.post(gameId, plays)
    startWorker()
    const text = await untilReady()
    const { request_id: request } = (await world.row(gameId))!
    const tess = async (): Promise<GameRecap> => {
      const response = await fetch(
        `${f.h.origin}/api/v1/games/${gameId}/recap`,
        {
          headers: {
            authorization: `Bearer ${f.h.tokens.get(MEMBER)}`,
            [TESS_HEADER]: '1'
          }
        }
      )
      return asGameRecap(await response.json())
    }
    const same = async (): Promise<void> => {
      for (const each of [
        async () => await read(),
        async () => await read(gameId, ADMIN),
        tess,
        tess
      ])
        expect(await each()).deep.equals(text)
      expect(await world.row(gameId)).deep.include({
        status: 'ready',
        request_id: request
      })
      expect(model.calls).lengthOf(1)
    }
    await same()
    for (const { last } of [...AWAY_PLAYERS, ...HOME_PLAYERS])
      expect(JSON.stringify(text)).not.match(new RegExp(`\\b${last}\\b`))
    // Spoken alike, so nothing in the text is out of date.
    await privacy('firstLastInitial')
    await same()

    await privacy('initials')
    expect(await read()).deep.equals(nothing('pending'))
    await untilReady()
    expect(model.calls).lengthOf(2)
    const rewritten = JSON.stringify(model.calls[1])
    expect(rewritten).not.match(/Juan|Mookie/)
    expect(rewritten).match(/J\.? ?S/)
    await db.updateTable('teams').set({ player_name_privacy: null }).execute()
  })

  /** Copies the game's plays, as often as it takes, into one no process has read. */
  async function unread(length: number): Promise<string> {
    const id = `${gameId}_${length}`
    await world.addGame(id, { status: 'final', away_score: 4, home_score: 5 })
    const told = plays.slice(0, -1)
    await db
      .insertInto('events')
      .values(
        Array.from({ length }, (_, at) => {
          const play = told[at % told.length]
          return {
            id: `evt_${id}_${at}`,
            gameId: id,
            gumbo: JSON.stringify({
              ...play,
              about: { ...play.about, atBatIndex: at }
            })
          }
        })
      )
      .execute()
    await db
      .insertInto('videos')
      .values({
        id: `vid_${id}`,
        game_id: id,
        kind: 'program',
        title: 'Program',
        storage: 'spaces',
        status: 'ready',
        start_at: new Date('2020-01-01T00:00:00Z')
      })
      .execute()
    return id
  }

  it('costs the same however long the game, and reads no play', async function () {
    const names = {
      ids: [...AWAY_PLAYERS, ...HOME_PLAYERS].map(each => each.gumboId),
      teams: AWAY_PLAYERS.map(each => [each.gumboId, REPLAY_TEAMS.away.id])
    }
    const counts: Record<string, number[]> = {}
    for (const length of [20, 200]) {
      const id = await unread(length)
      await db
        .insertInto('game_recaps')
        .values({
          game_id: id,
          request_id: 'request',
          plays_digest: 'digest',
          status: 'pending'
        })
        .execute()
      const costs = async (status: string): Promise<void> => {
        let recap: GameRecap | undefined
        const { sent } = await recordStatements(async () => {
          recap = await read(id)
        })
        expect(recap!.status).equals(status)
        expect(
          sent.filter(({ text }: SentStatement) => /\bgumbo\b/.test(text))
        ).deep.equals([])
        ;(counts[status] ??= []).push(sent.length)
      }
      // The highlight settings are kept a while: read once, for both games.
      await read(id)
      await costs('pending')
      await world.settle(id, { failure: 'outside' })
      await costs('failed')
      await world.settle(id, 'ready')
      await db
        .updateTable('game_recaps')
        .set({
          names_scope: JSON.stringify(names),
          context_version: await recapVersion(db, id, scopeOf(names))
        })
        .where('game_id', '=', id)
        .execute()
      expect((await read(id)).document).deep.equals(DOCUMENT)
      await costs('ready')
      // Just after a write of the game, whose names nobody has read since.
      await db
        .updateTable('games')
        .set({
          updated_at: new Date(),
          play_generation: sql`play_generation + 1`
        })
        .where('id', '=', id)
        .execute()
      await costs('ready')
    }
    const { pending, failed, ready } = counts
    expect(pending[0]).equals(pending[1])
    expect(failed[0]).equals(failed[1])
    expect(new Set(ready).size).equals(1)
    expect(ready[0]).lessThan(30)
  })

  it('says where each play is on the game’s ready, visible recordings', async function () {
    await world.post(gameId, plays)
    startWorker()
    await untilReady()
    const at = Date.parse('2026-04-18T18:00:00Z')
    await sql`update events set "startTime" = null, "endTime" =
        ${new Date(at)}::timestamptz + "atBatIndex" * interval '1 minute' + interval '10 seconds'
      where "gameId" = ${gameId}`.execute(db)
    await db
      .insertInto('videos')
      .values(
        [
          { id: 'hidden', kind: 'program' as const, hidden: true },
          { id: 'live', kind: 'live' as const, status: 'live' as const },
          { id: 'mosaic', kind: 'combined' as const, duration_sec: 150 }
        ].map(each => ({
          game_id: gameId,
          title: each.id,
          storage: 'spaces' as const,
          status: 'ready' as const,
          start_at: new Date(at),
          duration_sec: 9999,
          ...each,
          id: `vid_read_${each.id}`
        }))
      )
      .execute()
    const { clips } = await read()
    expect(Object.keys(clips)).deep.equals(['0', '1', '2'])
    for (const [play, clip] of Object.entries(clips)) {
      expect(clip.videoId).equals('vid_read_mosaic')
      expect(clip.start).lessThan(Number(play) * 60 + 10)
    }
  })
})
