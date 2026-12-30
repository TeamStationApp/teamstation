import type { AddressInfo } from 'node:net'

import { expect } from 'chai'
import express from 'express'
import { CompiledQuery, Kysely, PostgresDialect, sql } from 'kysely'
import { afterEach, beforeEach, describe, it } from 'mocha'

import { tagTargets } from '../../common/eventTags'
import { GAME_SOCKET_PROTOCOL, PROTOCOL_HEADER } from '../../common/gameSocket'
import { makeId } from '../../common/ids'
import { OPEN_SIDE_NAME } from '../../common/openSides'
import { SCORING_FEATURES } from '../../common/scoring/actions'
import { SCORING_FEATURE_HEADER } from '../../common/scoring/teamRecord'
import { userIdOfGumbo } from '../../common/userId'
import { testDatabaseUrlOf } from '../../migrate/testDatabase'
import {
  actor,
  type GroupFixture,
  groupFixture
} from '../../test/groupFixtures'
import { insertFixtureUsers } from '../../test/insertFixtureUsers'
import { mergeTeams } from '../admin/mergeTeams'
import {
  assessmentCandidates,
  draftTeamCandidates,
  priorTeamChoices
} from '../assessments/candidates'
import { sendSchedules } from '../autoScheduler/send'
import { leagueTeamIds } from '../autoScheduler/snapshot'
import { type Database, makePool } from '../db/database'
import { readPlays } from '../events/postPlays'
import { canAdminister } from '../groups/rights'
import { jsonBody } from '../jsonBody'
import type { MediaContext } from '../media/mediaContext'
import { withActor } from '../middleware/withAuth'
import { errorHandler } from '../middleware/withErrors'
import { divisionRoutes } from '../routes/divisions'
import { groupRoutes } from '../routes/groups'
import { notificationRoutes } from '../routes/notifications'
import { statsRoutes } from '../routes/stats'
import { teamRoutes } from '../routes/teams'
import { schedulingTeams } from '../scheduler/setup'
import { offlineScoringManifest } from '../scoring/offlineManifest'
import { searchOnce } from '../search/engine'
import { divisionParticipantCounts } from '../stats/divisionTeams'
import { userContext } from '../tess/userContext'
import { sideWasFilled } from './namedSides'
import {
  fillOpenSides,
  OPEN_SIDES_FORBIDDEN,
  OPEN_SIDES_UPDATE,
  SIDES_SETTLED
} from './openSides'

/** What an app that handles an open side names in its scoring features. */
const OPEN_APP = SCORING_FEATURES
/** What an app installed before open sides names: it lacks open-sides-v1. */
const INSTALLED_APP = 'deferred-lineups-v1,live-scoring-v1'

/**
 * The first scoring write on a game with an open side gives each open side
 * a placeholder team named TBD, and runs on the filled game. In the fixture,
 * 101 administers Demo Regular and Demo Hawks (a team under it), 103 Demo
 * Visitors (no division), 105 is a site administrator; 106 is made a
 * scorekeeper of Demo Regular with no team role, and 104 a player of Demo
 * Hawks, who sees its games and scores none.
 */
describe('the first scoring write on a game with an open side', function () {
  this.timeout(120000)
  let f: GroupFixture
  beforeEach(async () => {
    f = await groupFixture()
    // As every open-sides suite: the division's roles reach its teams through
    // `division_team_parents`.
    await f.h.db
      .insertInto('system_settings')
      .values({ key: 'creation.hierarchyReady', value: true })
      .onConflict(oc => oc.column('key').doUpdateSet({ value: true }))
      .execute()
    await f.h.db
      .insertInto('scope_roles')
      .values({
        id: makeId('scopeRole'),
        user_id: userIdOfGumbo(106),
        scope_type: 'division',
        scope_id: f.divisionA,
        role: 'scorekeeper'
      })
      .execute()
    await f.h.db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: userIdOfGumbo(104),
        team_id: f.teamA,
        role: 'member',
        is_player: true,
        jersey: '7'
      })
      .execute()
  })
  afterEach(async () => {
    await f?.h.close()
  })

  /** A game a day from now; `null` leaves a side open. */
  const insertGame = async (
    home: string | null,
    away: string | null,
    divisionId: string | null,
    extra: Record<string, unknown> = {}
  ): Promise<string> => {
    const id = makeId('game')
    const start = Date.now() + 24 * 3_600_000
    await f.h.db
      .insertInto('games')
      .values({
        id,
        home_team_id: home,
        away_team_id: away,
        division_id: divisionId,
        start_at: new Date(start),
        end_at: new Date(start + 2 * 3_600_000),
        timezone: 'UTC',
        venue: 'Demo Field',
        ...extra
      })
      .execute()
    return id
  }
  /** A request as the app sends it, naming `features` when given. */
  const send = async (
    method: string,
    path: string,
    body: unknown,
    user: number,
    features: string | null = OPEN_APP
  ): Promise<{ status: number; body: any }> => {
    const response = await fetch(`${f.h.origin}/api/v1${path}`, {
      method,
      headers: {
        authorization: `Bearer ${f.h.tokens.get(user)!}`,
        [PROTOCOL_HEADER]: String(GAME_SOCKET_PROTOCOL),
        ...(features == null ? {} : { [SCORING_FEATURE_HEADER]: features }),
        ...(body === undefined ? {} : { 'content-type': 'application/json' })
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    })
    const text = await response.text()
    return {
      status: response.status,
      body: text === '' ? undefined : JSON.parse(text)
    }
  }
  const gameRow = async (id: string): Promise<any> =>
    await f.h.db
      .selectFrom('games')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirstOrThrow()
  const teamCount = async (): Promise<number> =>
    (await f.h.db.selectFrom('teams').select('id').execute()).length
  const team = async (id: string): Promise<any> =>
    await f.h.db
      .selectFrom('teams')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirstOrThrow()

  const emptyLineup = async (
    gameId: string,
    side: 'home' | 'away',
    user: number,
    features: string | null = OPEN_APP
  ): Promise<{ status: number; body: any }> => {
    const read = await send('GET', `/games/${gameId}/lineups`, undefined, user)
    expect(read.status, JSON.stringify(read.body)).equals(200)
    return await send(
      'POST',
      `/games/${gameId}/lineups`,
      {
        side,
        base: read.body.digest,
        players: [],
        battingOrder: [],
        defense: {}
      },
      user,
      features
    )
  }
  const pitch = {
    about: {
      atBatIndex: 0,
      inning: 1,
      halfInning: 'top',
      isScoringPlay: false
    },
    count: { outs: 1 },
    result: {
      eventType: 'strikeout',
      awayScore: 0,
      homeScore: 0,
      description: 'Strikeout'
    },
    playEvents: [{ isPitch: true }]
  }
  const play = async (
    gameId: string,
    user: number,
    features: string | null = OPEN_APP
  ): Promise<{ status: number; body: any }> =>
    await send(
      'POST',
      `/games/${gameId}/events`,
      { plays: [pitch], source: { system: 'teamstation' } },
      user,
      features
    )
  /** A guest of Demo Hawks, made on a game of their own. */
  const hawksGuest = async (): Promise<{ userId: string; gumboId: number }> => {
    const scratch = await insertGame(f.teamA, f.standaloneTeam, null)
    const made = await send(
      'POST',
      `/games/${scratch}/guest-players`,
      {
        side: 'home',
        firstName: 'Babe',
        lastName: 'Ruth',
        jersey: '3',
        positions: [],
        bats: 'left',
        throws: null
      },
      101
    )
    expect(made.status, JSON.stringify(made.body)).equals(201)
    return made.body
  }

  /** Each scoring write, on a game whose home is Demo Hawks. */
  const writes: Record<
    string,
    (
      gameId: string,
      user: number,
      features?: string | null
    ) => Promise<{
      status: number
      body: any
    }>
  > = {
    lineups: async (gameId, user, features) =>
      await emptyLineup(gameId, 'away', user, features),
    'guest add': async (gameId, user, features) =>
      await send(
        'POST',
        `/games/${gameId}/guest-players`,
        {
          side: 'away',
          firstName: 'Lou',
          lastName: 'Gehrig',
          jersey: '4',
          positions: [],
          bats: 'left',
          throws: null
        },
        user,
        features
      ),
    'guest change': async (gameId, user, features) => {
      const guest = await hawksGuest()
      await f.h.db
        .updateTable('games')
        .set({ guests: { [f.teamA]: [guest.gumboId] } })
        .where('id', '=', gameId)
        .execute()
      return await send(
        'PUT',
        `/games/${gameId}/guest-players/${guest.userId}`,
        { firstName: 'George', lastName: 'Ruth' },
        user,
        features
      )
    },
    'external guest': async (gameId, user, features) =>
      await send(
        'POST',
        `/games/${gameId}/guests/external`,
        {
          guests: [
            {
              side: 'away',
              externalId: {
                system: 'outsideScorer',
                kind: 'player',
                id: `ext-${gameId}`
              },
              firstName: 'Cy',
              lastName: 'Young',
              jersey: '9'
            }
          ]
        },
        user,
        features
      ),
    unroster: async (gameId, user, features) =>
      await send(
        'PUT',
        `/games/${gameId}/unroster`,
        { side: 'home', userId: userIdOfGumbo(104), rostered: false },
        user,
        features
      ),
    plays: async (gameId, user, features) => await play(gameId, user, features),
    swap: async (gameId, user, features) =>
      await send(
        'POST',
        `/games/${gameId}/swap-sides`,
        { homeTeamId: f.teamA, awayTeamId: '' },
        user,
        features
      )
  }

  for (const [name, write] of Object.entries(writes))
    it(`fills the open side before a ${name} write, kept by the division`, async () => {
      const gameId = await insertGame(f.teamA, null, f.divisionA)
      const teams = await teamCount()
      const done = await write(gameId, 101)
      expect(done.status, JSON.stringify(done.body)).within(200, 201)
      expect(await teamCount()).equals(teams + 1)
      const game = await gameRow(gameId)
      const filled = name === 'swap' ? game.home_team_id : game.away_team_id
      expect(name === 'swap' ? game.away_team_id : game.home_team_id).equals(
        f.teamA
      )
      const made = await team(filled)
      expect(made).deep.include({
        name: OPEN_SIDE_NAME,
        kind: 'external',
        created_from: 'openSide',
        open_side_game_id: gameId,
        league_id: null,
        custodian_type: 'division',
        custodian_id: f.divisionA
      })
      // Under the division, so its roles reach the placeholder; in no
      // standings, so no participant of it.
      expect(
        await f.h.db
          .selectFrom('division_team_parents')
          .select('division_id')
          .where('team_id', '=', filled)
          .execute()
      ).deep.equals([{ division_id: f.divisionA }])
      expect(
        await f.h.db
          .selectFrom('division_teams')
          .select('division_id')
          .where('team_id', '=', filled)
          .execute()
      ).deep.equals([])
      // A second write makes nothing more. (A play without a TeamStation
      // record ends the game, and a swap is tried again below.)
      if (name !== 'swap' && name !== 'plays') {
        const again = await play(gameId, 101)
        expect(again.status, JSON.stringify(again.body)).equals(200)
        expect(await teamCount()).equals(teams + 1)
      }
    })

  it('keeps a game with no division’s placeholder by its named team', async () => {
    const gameId = await insertGame(f.standaloneTeam, null, null)
    const done = await emptyLineup(gameId, 'away', 103)
    expect(done.status, JSON.stringify(done.body)).equals(200)
    const game = await gameRow(gameId)
    expect(game.home_team_id).equals(f.standaloneTeam)
    expect(await team(game.away_team_id)).deep.include({
      name: OPEN_SIDE_NAME,
      kind: 'external',
      created_from: 'openSide',
      custodian_type: 'team',
      custodian_id: f.standaloneTeam,
      league_id: null
    })
    expect(
      await f.h.db
        .selectFrom('division_team_parents')
        .select('division_id')
        .where('team_id', '=', game.away_team_id)
        .execute()
    ).deep.equals([])
  })

  it('keeps the placeholder of a placeholder’s game by whoever keeps that one', async () => {
    // Demo Hawks and Demo Regular each keep an opponent, which plays TBD.
    for (const custodian of [
      { custodian_type: 'team' as const, custodian_id: f.teamA },
      { custodian_type: 'division' as const, custodian_id: f.divisionA }
    ]) {
      const kept = makeId('team')
      await f.h.db
        .insertInto('teams')
        .values({
          id: kept,
          name: 'Demo Opponent',
          kind: 'external',
          created_from: 'manual',
          ...custodian
        })
        .execute()
      const game = await fill(await insertGame(null, kept, null), 105)
      expect(await team(game.home_team_id)).deep.include({
        name: OPEN_SIDE_NAME,
        created_from: 'openSide',
        ...custodian
      })
      // So its keeper's administrator may rename or promote it.
      expect(
        await canAdminister(f.h.db, actor(101), {
          kind: 'team',
          id: game.home_team_id
        }),
        custodian.custodian_type
      ).equals(true)
    }
  })

  it('lets a division scorekeeper fill both sides of a division game and score it', async () => {
    const gameId = await insertGame(null, null, f.divisionA)
    const teams = await teamCount()
    // He may start scoring it, so the read names him both sides.
    const first = await emptyLineup(gameId, 'home', 106)
    expect(first.status, JSON.stringify(first.body)).equals(200)
    expect(await teamCount()).equals(teams + 2)
    const game = await gameRow(gameId)
    expect(game.home_team_id).not.equals(game.away_team_id)
    for (const id of [game.home_team_id, game.away_team_id])
      expect(await team(id)).deep.include({
        name: OPEN_SIDE_NAME,
        custodian_type: 'division',
        custodian_id: f.divisionA
      })
    expect(first.body.home.teamId).equals(game.home_team_id)
    expect(first.body.away.teamId).equals(game.away_team_id)
    const second = await emptyLineup(gameId, 'away', 106)
    expect(second.status, JSON.stringify(second.body)).equals(200)
    const played = await play(gameId, 106)
    expect(played.status, JSON.stringify(played.body)).equals(200)
    expect(await teamCount()).equals(teams + 2)
  })

  it('swaps the filled sides, and refuses a later swap read before the fill', async () => {
    const gameId = await insertGame(f.teamA, null, f.divisionA)
    const swapped = await writes.swap(gameId, 101)
    expect(swapped.status, JSON.stringify(swapped.body)).equals(200)
    const game = await gameRow(gameId)
    expect(game.away_team_id).equals(f.teamA)
    expect(swapped.body).deep.include({
      homeTeamId: game.home_team_id,
      awayTeamId: f.teamA
    })
    expect((await team(game.home_team_id)).name).equals(OPEN_SIDE_NAME)
    const stale = await writes.swap(gameId, 101)
    expect(stale.status).equals(409)
    expect(stale.body.message).equals(
      "This game's teams changed. Open it again."
    )
    const after = await gameRow(gameId)
    expect([after.home_team_id, after.away_team_id]).deep.equals([
      game.home_team_id,
      f.teamA
    ])
  })

  it('adds a guest to the open side its caller names as it was read, and refuses the same name once another filled it', async () => {
    const guest = (
      side: 'home' | 'away',
      teamId: string
    ): Record<string, unknown> => ({
      side,
      teamId,
      firstName: 'Lou',
      lastName: 'Gehrig',
      jersey: '4',
      positions: [],
      bats: 'left',
      throws: null
    })
    const add = async (
      gameId: string,
      body: Record<string, unknown>
    ): Promise<{ status: number; body: any }> =>
      await send('POST', `/games/${gameId}/guest-players`, body, 101)
    const gameId = await insertGame(f.teamA, null, f.divisionA)
    const read = await send('GET', `/games/${gameId}`, undefined, 101)
    expect(read.body.awayTeamId).equals('')
    // The named side is not the open one: refused, and nothing is filled.
    const teams = await teamCount()
    const wrong = await add(gameId, guest('home', ''))
    expect(wrong.status, JSON.stringify(wrong.body)).equals(409)
    expect(await teamCount()).equals(teams)
    expect((await gameRow(gameId)).away_team_id).equals(null)

    const made = await add(gameId, guest('away', read.body.awayTeamId))
    expect(made.status, JSON.stringify(made.body)).equals(201)
    const game = await gameRow(gameId)
    expect((await team(game.away_team_id)).name).equals(OPEN_SIDE_NAME)
    expect(game.guests).deep.include({
      [game.away_team_id]: [made.body.gumboId]
    })

    // Filled since: the id read before is no team's, and the one read now is.
    const stale = await add(gameId, guest('away', ''))
    expect(stale.status).equals(409)
    expect(stale.body.message).equals(
      "This game's teams changed. Open it again."
    )
    const again = await add(gameId, guest('away', game.away_team_id))
    expect(again.status, JSON.stringify(again.body)).equals(201)
  })

  it('credits a first play to the open side its caller names as it was read', async () => {
    const credited = async (gameId: string): Promise<unknown> => {
      const posted = await send(
        'POST',
        `/games/${gameId}/events`,
        {
          plays: [
            {
              ...pitch,
              credits: [
                { teamId: '', creditUserId: null, credit: { name: 'Cy Young' } }
              ]
            }
          ],
          source: { system: 'manual' }
        },
        101
      )
      expect(posted.status, JSON.stringify(posted.body)).equals(200)
      const plays = await readPlays(f.h.db, gameId)
      return (plays[0].gumbo as any).credits[0].teamId
    }
    const one = await insertGame(f.teamA, null, f.divisionA)
    expect(await credited(one)).equals((await gameRow(one)).away_team_id)
    // With both sides open the id says neither: the credit names no team.
    const both = await insertGame(null, null, f.divisionA)
    expect(await credited(both)).equals(null)
  })

  it('refuses an app that cannot score an open side, and lets an API key', async () => {
    const gameId = await insertGame(f.teamA, null, f.divisionA)
    const teams = await teamCount()
    for (const features of [INSTALLED_APP, null]) {
      const refused = await emptyLineup(gameId, 'away', 101, features)
      expect(refused.status, JSON.stringify(refused.body)).equals(503)
      expect(refused.body.message).equals(OPEN_SIDES_UPDATE)
      expect((await play(gameId, 101, features)).status).equals(503)
    }
    expect(await teamCount()).equals(teams)
    expect((await gameRow(gameId)).away_team_id).equals(null)
    // The same old app scores a game whose teams are named.
    const named = await insertGame(f.teamA, f.standaloneTeam, null)
    expect((await play(named, 101, INSTALLED_APP)).status).equals(200)
    expect(await teamCount()).equals(teams)
    // An API key writes as it would, naming no features.
    const filled = await fillOpenSides(f.h.db, gameId, {
      ...actor(101),
      apiKey: { id: 'key', permissions: new Set() }
    })
    expect(filled?.before).deep.equals({ home: f.teamA, away: null })
    expect(filled?.after.home).equals(f.teamA)
    expect((await gameRow(gameId)).away_team_id).equals(filled?.after.away)
    expect(await teamCount()).equals(teams + 1)
    // Filled, it is no longer refused as needing an update.
    expect(await fillOpenSides(f.h.db, gameId, actor(101))).equals(undefined)
  })

  it('refuses whoever may not score it, and makes nothing', async () => {
    const gameId = await insertGame(f.teamA, null, f.divisionA)
    const teams = await teamCount()
    const refused = await emptyLineup(gameId, 'away', 104)
    expect(refused.status).equals(403)
    expect(refused.body.message).equals(OPEN_SIDES_FORBIDDEN)
    expect((await play(gameId, 104)).status).equals(403)
    // Somebody who cannot see it is told it is not there.
    expect((await writes['external guest'](gameId, 102)).status).equals(404)
    expect(await teamCount()).equals(teams)
    expect((await gameRow(gameId)).away_team_id).equals(null)
  })

  it('lets a coach who does not score fill it by saving his team’s lineup', async () => {
    // 102 coaches Demo Hawks and scores nothing.
    await f.h.db
      .insertInto('scope_roles')
      .values({
        id: makeId('scopeRole'),
        user_id: userIdOfGumbo(102),
        scope_type: 'team',
        scope_id: f.teamA,
        role: 'coach'
      })
      .execute()
    const gameId = await insertGame(f.teamA, null, f.divisionA)
    const teams = await teamCount()
    // The open side's lineup is not his to save, so it fills nothing; nor
    // does any other write of his.
    expect((await emptyLineup(gameId, 'away', 102)).status).equals(403)
    expect((await play(gameId, 102)).status).equals(403)
    expect(await teamCount()).equals(teams)
    // His team's lineup without its one player, 104, is refused, and the
    // fill goes with it: the game is still open, and nothing was made.
    const empty = await emptyLineup(gameId, 'home', 102)
    expect(empty.status, JSON.stringify(empty.body)).equals(400)
    expect(empty.body.message).equals(
      'The lineup must include every available roster player and game guest'
    )
    expect(await teamCount()).equals(teams)
    expect((await gameRow(gameId)).away_team_id).equals(null)
    // Demo Hawks' lineup, which holds its one player, 104.
    const read = await send('GET', `/games/${gameId}/lineups`, undefined, 102)
    expect(read.status, JSON.stringify(read.body)).equals(200)
    const saved = await send(
      'POST',
      `/games/${gameId}/lineups`,
      {
        side: 'home',
        base: read.body.digest,
        players: [{ gumboId: 104, fullName: 'Ichiro', jersey: '7' }],
        battingOrder: [0],
        defense: {}
      },
      102
    )
    expect(saved.status, JSON.stringify(saved.body)).equals(200)
    expect(await teamCount()).equals(teams + 1)
    const game = await gameRow(gameId)
    expect(game.home_team_id).equals(f.teamA)
    expect((await team(game.away_team_id)).name).equals(OPEN_SIDE_NAME)
  })

  it('keeps the lineup one coach saved when another, who read the side open before it, saves his', async () => {
    // Two coaches of Demo Hawks have the sheet up on the same game.
    for (const user of [102, 103])
      await f.h.db
        .insertInto('scope_roles')
        .values({
          id: makeId('scopeRole'),
          user_id: userIdOfGumbo(user),
          scope_type: 'team',
          scope_id: f.teamA,
          role: 'coach'
        })
        .execute()
    const gameId = await insertGame(f.teamA, null, f.divisionA)
    const read = async (user: number): Promise<string> => {
      const { status, body } = await send(
        'GET',
        `/games/${gameId}/lineups`,
        undefined,
        user
      )
      expect(status, JSON.stringify(body)).equals(200)
      return body.digest
    }
    const save = async (
      user: number,
      base: string,
      defense: Record<string, number>,
      openSides: string[] | undefined,
      key = makeId('invite')
    ): Promise<{ status: number; body: any }> => {
      const response = await fetch(
        `${f.h.origin}/api/v1/games/${gameId}/lineups`,
        {
          method: 'POST',
          headers: {
            authorization: `Bearer ${f.h.tokens.get(user)!}`,
            [PROTOCOL_HEADER]: String(GAME_SOCKET_PROTOCOL),
            [SCORING_FEATURE_HEADER]: OPEN_APP,
            'content-type': 'application/json',
            'idempotency-key': key
          },
          body: JSON.stringify({
            side: 'home',
            base,
            players: [{ gumboId: 104, fullName: 'Ichiro', jersey: '7' }],
            battingOrder: [0],
            defense,
            openSides
          })
        }
      )
      return { status: response.status, body: await response.json() }
    }
    const teams = await teamCount()
    const [first, second] = [await read(102), await read(103)]
    // A save that names other sides than those open fills nothing.
    expect((await save(102, first, { SS: 0 }, ['home', 'away'])).status).equals(
      409
    )
    expect((await save(102, first, { SS: 0 }, [])).status).equals(409)
    expect(await teamCount()).equals(teams)
    const key = makeId('invite')
    const saved = await save(102, first, { SS: 0 }, ['away'], key)
    expect(saved.status, JSON.stringify(saved.body)).equals(200)
    const kept = await gameRow(gameId)
    for (const base of [second, saved.body.digest]) {
      const refused = await save(103, base, { CF: 0 }, ['away'])
      expect(refused.status, JSON.stringify(refused.body)).equals(409)
      expect(refused.body).deep.include({
        message: SIDES_SETTLED,
        details: { sidesSettled: true }
      })
    }
    // Nothing of the second is stored, and nothing more was made.
    const after = await gameRow(gameId)
    expect(after.lineups_digest).equals(kept.lineups_digest)
    expect(after.pregame).deep.equals(kept.pregame)
    expect(await teamCount()).equals(teams + 1)
    // The first, sent again under its key after its answer was lost, is
    // answered as saved, not refused by its own fill.
    const again = await save(102, first, { SS: 0 }, ['away'], key)
    expect(again.status, JSON.stringify(again.body)).equals(200)
    // Two at once: one saves, the other stores nothing.
    const both = await insertGame(f.teamA, null, f.divisionA)
    const race = await Promise.all(
      [102, 103].map(
        async user =>
          await send(
            'POST',
            `/games/${both}/lineups`,
            {
              side: 'home',
              base: '',
              players: [{ gumboId: 104, fullName: 'Ichiro', jersey: '7' }],
              battingOrder: [0],
              defense: { [user === 102 ? 'SS' : 'CF']: 0 },
              openSides: ['away']
            },
            user
          )
      )
    )
    expect(race.map(({ status }) => status)).has.members([200, 409])
    expect(await teamCount()).equals(teams + 2)
  })

  it('lets a coach who does not score fill it by changing his team’s availability or guests', async () => {
    // 102 coaches Demo Hawks and scores nothing.
    await f.h.db
      .insertInto('scope_roles')
      .values({
        id: makeId('scopeRole'),
        user_id: userIdOfGumbo(102),
        scope_type: 'team',
        scope_id: f.teamA,
        role: 'coach'
      })
      .execute()
    const teams = await teamCount()
    const guest = (side: 'home' | 'away'): Record<string, unknown> => ({
      side,
      firstName: 'Lou',
      lastName: 'Gehrig',
      jersey: '4',
      positions: [],
      bats: 'left',
      throws: null
    })
    const external = (side: 'home' | 'away', id: string): unknown => ({
      guests: [
        {
          side,
          externalId: { system: 'outsideScorer', kind: 'player', id },
          firstName: 'Cy',
          lastName: 'Young',
          jersey: '9'
        }
      ]
    })
    // The open side is not his team: none of these writes to it fills.
    const open = await insertGame(f.teamA, null, f.divisionA)
    for (const refused of [
      await send(
        'PUT',
        `/games/${open}/unroster`,
        { side: 'away', userId: userIdOfGumbo(104), rostered: false },
        102
      ),
      await send('POST', `/games/${open}/guest-players`, guest('away'), 102),
      await send(
        'POST',
        `/games/${open}/guests/external`,
        external('away', `away-${open}`),
        102
      )
    ]) {
      expect(refused.status, JSON.stringify(refused.body)).equals(403)
      expect(refused.body.message).equals(OPEN_SIDES_FORBIDDEN)
    }
    // A player of his team may change none of it, and fills nothing.
    expect(
      (
        await send(
          'PUT',
          `/games/${open}/unroster`,
          { side: 'home', userId: userIdOfGumbo(104), rostered: false },
          104
        )
      ).status
    ).equals(403)
    expect(await teamCount()).equals(teams)
    expect((await gameRow(open)).away_team_id).equals(null)
    // Each change to his own team fills the open side, once per game.
    const changes = {
      unroster: async (gameId: string) =>
        await send(
          'PUT',
          `/games/${gameId}/unroster`,
          { side: 'home', userId: userIdOfGumbo(104), rostered: false },
          102
        ),
      'guest add': async (gameId: string) =>
        await send(
          'POST',
          `/games/${gameId}/guest-players`,
          guest('home'),
          102
        ),
      'external guest': async (gameId: string) =>
        await send(
          'POST',
          `/games/${gameId}/guests/external`,
          external('home', `home-${gameId}`),
          102
        )
    }
    let made = 0
    for (const [name, change] of Object.entries(changes)) {
      const gameId = await insertGame(f.teamA, null, f.divisionA)
      const done = await change(gameId)
      expect(done.status, `${name}: ${JSON.stringify(done.body)}`).within(
        200,
        201
      )
      made++
      expect(await teamCount()).equals(teams + made)
      const game = await gameRow(gameId)
      expect(game.home_team_id).equals(f.teamA)
      expect((await team(game.away_team_id)).name).equals(OPEN_SIDE_NAME)
    }
  })

  it('takes the placeholders back with a scoring write refused after the fill', async () => {
    const gameId = await insertGame(f.teamA, null, f.divisionA)
    const teams = await teamCount()
    // A scorekeeper's lineup of Demo Hawks without 104, and a swap of teams
    // the game does not have: each fills, is refused, and rolls back.
    const empty = await emptyLineup(gameId, 'home', 101)
    expect(empty.status, JSON.stringify(empty.body)).equals(400)
    const swap = await send(
      'POST',
      `/games/${gameId}/swap-sides`,
      { homeTeamId: f.standaloneTeam, awayTeamId: '' },
      101
    )
    expect(swap.status, JSON.stringify(swap.body)).equals(409)
    expect(await teamCount()).equals(teams)
    const game = await gameRow(gameId)
    expect([game.home_team_id, game.away_team_id]).deep.equals([f.teamA, null])
    // The next write that goes fills it, once.
    const saved = await emptyLineup(gameId, 'away', 101)
    expect(saved.status, JSON.stringify(saved.body)).equals(200)
    expect(await teamCount()).equals(teams + 1)
    expect((await team((await gameRow(gameId)).away_team_id)).name).equals(
      OPEN_SIDE_NAME
    )
  })

  it('leaves the side open after a scoring write that stores nothing, and answers it', async () => {
    const one = await insertGame(f.teamA, null, f.divisionA)
    const both = await insertGame(null, null, f.divisionA)
    const before = [await gameRow(one), await gameRow(both)]
    const teams = await teamCount()
    // Nobody to seat, and somebody it does not seat: 102 signs in.
    await f.h.db
      .insertInto('external_ids')
      .values({
        id: makeId('externalId'),
        entity_type: 'user',
        entity_id: userIdOfGumbo(102),
        system: 'outsideScorer',
        kind: 'player',
        external_id: 'ext-refused'
      })
      .execute()
    for (const gameId of [one, both]) {
      const empty = await send(
        'POST',
        `/games/${gameId}/guests/external`,
        { guests: [] },
        101
      )
      expect(empty.status, JSON.stringify(empty.body)).equals(200)
      expect(empty.body).deep.equals({ guests: [] })
      const refused = await send(
        'POST',
        `/games/${gameId}/guests/external`,
        {
          guests: [
            {
              side: 'away',
              externalId: {
                system: 'outsideScorer',
                kind: 'player',
                id: 'ext-refused'
              },
              firstName: 'Cy',
              lastName: 'Young',
              jersey: '9'
            }
          ]
        },
        101
      )
      expect(refused.status, JSON.stringify(refused.body)).equals(200)
      expect(refused.body.guests[0]).deep.include({ created: false })
      expect(refused.body.guests[0].refused).a('string')
    }
    // 104 is available already.
    const available = await send(
      'PUT',
      `/games/${one}/unroster`,
      { side: 'home', userId: userIdOfGumbo(104), rostered: true },
      101
    )
    expect(available.status, JSON.stringify(available.body)).equals(200)
    expect(available.body).deep.equals({ away: [], home: [] })
    expect(await teamCount()).equals(teams)
    expect([await gameRow(one), await gameRow(both)]).deep.equals(before)
    // The same write that changes something fills it.
    const left = await writes.unroster(one, 101)
    expect(left.status, JSON.stringify(left.body)).equals(200)
    expect(left.body.home).lengthOf(1)
    expect(await teamCount()).equals(teams + 1)
  })

  it('makes one placeholder of each side for two first writes at once', async () => {
    const gameId = await insertGame(null, null, f.divisionA)
    const teams = await teamCount()
    const [first, second] = await Promise.all([
      fillOpenSides(f.h.db, gameId, actor(105), undefined, OPEN_APP),
      fillOpenSides(f.h.db, gameId, actor(106), undefined, OPEN_APP)
    ])
    expect([first, second].filter(done => done != null)).length(1)
    expect(await teamCount()).equals(teams + 2)
  })

  for (const [name, write] of Object.entries(writes))
    it(`settles the teams once one person’s ${name} write filled the side: another may not choose the team`, async () => {
      // 102 administers Demo Hawks beside 101, and Demo Eagles.
      await f.h.db
        .insertInto('scope_roles')
        .values({
          id: makeId('scopeRole'),
          user_id: userIdOfGumbo(102),
          scope_type: 'team',
          scope_id: f.teamA,
          role: 'admin'
        })
        .execute()
      const gameId = await insertGame(f.teamA, null, null)
      const scheduling = async (): Promise<any> => {
        const read = await send(
          'GET',
          `/games/${gameId}/scheduling`,
          undefined,
          102
        )
        expect(read.status, JSON.stringify(read.body)).equals(200)
        return read.body
      }
      const choose = async (read: any, open: 'home' | 'away'): Promise<any> => {
        const { homeTeamId, awayTeamId, startAt } = read.game
        return await send(
          'POST',
          '/game-requests',
          {
            sender: { kind: 'team', id: f.teamA },
            game: {
              homeTeamId: open === 'home' ? f.teamB : homeTeamId,
              awayTeamId: open === 'away' ? f.teamB : awayTeamId,
              divisionId: null,
              startAt,
              status: 'scheduled',
              venue: 'Demo Field',
              outsideTournament: null
            },
            gameId,
            expected: read.version,
            idempotencyKey: makeId('invite')
          },
          102
        )
      }
      // 102 has Game Settings open on the TBD side as 101 writes.
      const before = await scheduling()
      const done = await write(gameId, 101)
      expect(done.status, JSON.stringify(done.body)).within(200, 201)
      const row = await gameRow(gameId)
      const sides = [row.home_team_id, row.away_team_id]
      const open = name === 'swap' ? 'home' : 'away'
      const filled = open === 'home' ? sides[0] : sides[1]
      expect((await team(filled)).created_from).equals('openSide')
      expect((await choose(before, 'away')).status).equals(409)
      // Read again, and with the placeholder renamed meanwhile.
      for (const renamed of [OPEN_SIDE_NAME, 'Demo Comets']) {
        await f.h.db
          .updateTable('teams')
          .set({ name: renamed })
          .where('id', '=', filled)
          .execute()
        const refused = await choose(await scheduling(), open)
        expect(refused.status, JSON.stringify(refused.body)).equals(409)
        expect(refused.body.message).includes(
          'Keep played games on their original teams'
        )
      }
      const after = await gameRow(gameId)
      expect([after.home_team_id, after.away_team_id]).deep.equals(sides)
    })

  it('settles only the game a side was filled in, not one its renamed team plays, made before the fill or after it, in its division or another', async () => {
    const rename = async (id: string): Promise<void> => {
      await f.h.db
        .updateTable('teams')
        .set({ name: 'Demo Comets' })
        .where('id', '=', id)
        .execute()
    }
    for (const division of [f.divisionA, f.playoffs]) {
      const gameId = await insertGame(f.teamA, null, f.divisionA)
      // As a schedule is made: every game before the first is played.
      const earlier = await insertGame(f.teamA, null, division)
      expect((await emptyLineup(gameId, 'away', 101)).status).equals(200)
      const filled = (await gameRow(gameId)).away_team_id
      await rename(filled)
      await f.h.db
        .updateTable('games')
        .set({ away_team_id: filled })
        .where('id', '=', earlier)
        .execute()
      const later = await insertGame(filled, f.teamA, division)
      expect(await sideWasFilled(f.h.db, gameId)).equals(true)
      expect(await sideWasFilled(f.h.db, earlier)).equals(false)
      expect(await sideWasFilled(f.h.db, later)).equals(false)
      // Its game deleted, it settles nothing, and is still no listed team.
      await f.h.db.deleteFrom('games').where('id', '=', gameId).execute()
      expect(await team(filled)).deep.include({
        created_from: 'openSide',
        open_side_game_id: null
      })
      for (const id of [earlier, later])
        expect(await sideWasFilled(f.h.db, id)).equals(false)
    }
  })

  it('lets a game made before the fill change its team again, once the renamed placeholder is chosen for it', async () => {
    const gameId = await insertGame(f.teamA, null, null)
    const earlier = await insertGame(f.teamA, null, null)
    expect((await emptyLineup(gameId, 'away', 101)).status).equals(200)
    const filled = (await gameRow(gameId)).away_team_id
    await f.h.db
      .updateTable('teams')
      .set({ name: 'Demo Comets' })
      .where('id', '=', filled)
      .execute()
    const choose = async (id: string, awayTeamId: string): Promise<any> => {
      const read = await send('GET', `/games/${id}/scheduling`, undefined, 101)
      expect(read.status, JSON.stringify(read.body)).equals(200)
      return await send(
        'POST',
        '/game-requests',
        {
          sender: { kind: 'team', id: f.teamA },
          game: {
            homeTeamId: f.teamA,
            awayTeamId,
            divisionId: null,
            startAt: read.body.game.startAt,
            status: 'scheduled',
            venue: 'Demo Field',
            outsideTournament: null
          },
          gameId: id,
          expected: read.body.version,
          idempotencyKey: makeId('invite')
        },
        101
      )
    }
    const chosen = await choose(earlier, filled)
    expect(chosen.status, JSON.stringify(chosen.body)).equals(201)
    expect((await gameRow(earlier)).away_team_id).equals(filled)
    // A wrong pick is corrected, by a team that Demo Hawks keep too.
    const other = makeId('team')
    await f.h.db
      .insertInto('teams')
      .values({
        id: other,
        name: 'Demo Opponent',
        kind: 'external',
        created_from: 'manual',
        custodian_type: 'team',
        custodian_id: f.teamA
      })
      .execute()
    const corrected = await choose(earlier, other)
    expect(corrected.status, JSON.stringify(corrected.body)).equals(201)
    expect((await gameRow(earlier)).away_team_id).equals(other)
    // The game it was made for keeps it.
    const refused = await choose(gameId, other)
    expect(refused.status, JSON.stringify(refused.body)).equals(409)
    expect(refused.body.message).includes(
      'Keep played games on their original teams'
    )
  })

  it('keeps a filled game settled once its placeholder is merged into another team, and no other game of that team', async () => {
    const day = (days: number): Date => new Date(Date.now() + days * 86_400_000)
    const same = { start_at: day(1), end_at: null }
    const first = await insertGame(f.teamA, null, f.divisionA, {
      start_at: day(2),
      end_at: null
    })
    const second = await insertGame(f.teamA, null, f.divisionA, {
      start_at: day(3),
      end_at: null
    })
    const twin = await insertGame(f.teamA, null, f.divisionA, same)
    for (const id of [first, second, twin])
      expect((await emptyLineup(id, 'away', 101)).status).equals(200)
    const [one, two, three] = await Promise.all(
      [first, second, twin].map(async id => (await gameRow(id)).away_team_id)
    )
    // One placeholder into another: each game keeps its own.
    await mergeTeams(f.h.db, {
      fromTeamId: one,
      intoTeamId: two,
      apply: true
    })
    expect((await gameRow(first)).away_team_id).equals(two)
    const chosen = await insertGame(f.teamA, two, f.divisionA, {
      start_at: day(4),
      end_at: null
    })
    expect(await sideWasFilled(f.h.db, first)).equals(true)
    expect(await sideWasFilled(f.h.db, second)).equals(true)
    expect(await sideWasFilled(f.h.db, chosen)).equals(false)
    // Into a team that has the same game twice: the scored one stays, and is
    // the game the placeholder was made for.
    const scored = await insertGame(f.teamA, f.standaloneTeam, f.divisionA, {
      ...same,
      home_score: 1,
      away_score: 0
    })
    expect(await sideWasFilled(f.h.db, scored)).equals(false)
    const report = await mergeTeams(f.h.db, {
      fromTeamId: three,
      intoTeamId: f.standaloneTeam,
      apply: true
    })
    expect(
      report.fixtures.map(fixture => [
        fixture.keptGameId,
        fixture.retiredGameId
      ])
    ).deep.equals([[scored, twin]])
    expect((await team(three)).open_side_game_id).equals(scored)
    expect(await sideWasFilled(f.h.db, scored)).equals(true)
  })

  it('leaves a game with both teams named as it is, for every write', async () => {
    const gameId = await insertGame(f.teamA, f.standaloneTeam, f.divisionA)
    const teams = await teamCount()
    for (const [name, write] of Object.entries(writes)) {
      if (name === 'swap' || name === 'plays') continue
      const done = await write(gameId, 105)
      expect(done.status, `${name}: ${JSON.stringify(done.body)}`).within(
        200,
        201
      )
    }
    // Swapped before the play, which ends the game.
    const swapped = await send(
      'POST',
      `/games/${gameId}/swap-sides`,
      { homeTeamId: f.teamA, awayTeamId: f.standaloneTeam },
      105
    )
    expect(swapped.status, JSON.stringify(swapped.body)).equals(200)
    expect((await writes.plays(gameId, 105)).status).equals(200)
    expect([
      (await gameRow(gameId)).home_team_id,
      (await gameRow(gameId)).away_team_id
    ]).deep.equals([f.standaloneTeam, f.teamA])
    // The guest change made a scratch game of Demo Hawks and Demo Visitors.
    expect(await teamCount()).equals(teams)
    expect(await fillOpenSides(f.h.db, gameId, actor(105))).equals(undefined)
  })

  it('names a division scorekeeper the named team of a game he may start scoring', async () => {
    // Demo Visitors is no team of Demo Regular, so 106 scores it only as
    // the scorer who may fill the game's open side.
    const gameId = await insertGame(f.standaloneTeam, null, f.divisionA)
    const read = await send('GET', `/games/${gameId}/events`, undefined, 106)
    expect(read.status, JSON.stringify(read.body)).equals(200)
    expect(read.body.halves).deep.equals([f.standaloneTeam])
    // Read for the next live post alone, it names the same team.
    const one = await send(
      'GET',
      `/games/${gameId}/events?play=last`,
      undefined,
      106
    )
    expect(one.status, JSON.stringify(one.body)).equals(200)
    expect(one.body.halves).deep.equals([f.standaloneTeam])
    expect(one.body.plays).deep.equals([])
  })

  it('answers that nobody swaps a game with an open side at once, and lets a scorekeeper swap it as scoring', async () => {
    // 104 keeps the score of Demo Hawks, and may not schedule it.
    await f.h.db
      .insertInto('scope_roles')
      .values({
        id: makeId('scopeRole'),
        user_id: userIdOfGumbo(104),
        scope_type: 'team',
        scope_id: f.teamA,
        role: 'scorekeeper'
      })
      .execute()
    const hawks = await insertGame(f.teamA, null, f.divisionA)
    const both = await insertGame(null, null, f.divisionA)
    const readers: Array<[string, number, boolean]> = [
      [hawks, 106, false],
      [both, 106, false],
      [hawks, 104, false],
      [hawks, 101, true],
      [both, 105, true]
    ]
    for (const [gameId, user, canPropose] of readers) {
      const read = await send(
        'GET',
        `/games/${gameId}/scheduling`,
        undefined,
        user
      )
      expect(read.status, JSON.stringify(read.body)).equals(200)
      expect(read.body, String(user)).deep.include({
        canSwap: false,
        canPropose
      })
    }
    // Swapping from the scoring menu is a scoring write: it fills the open
    // side, then swaps.
    const swapped = await writes.swap(hawks, 104)
    expect(swapped.status, JSON.stringify(swapped.body)).equals(200)
    const game = await gameRow(hawks)
    expect(game.away_team_id).equals(f.teamA)
    expect((await team(game.home_team_id)).name).equals(OPEN_SIDE_NAME)
    // Filled, it is swapped as any other game is.
    const filled = await send(
      'GET',
      `/games/${hawks}/scheduling`,
      undefined,
      104
    )
    expect(filled.body.canSwap).equals(true)
  })

  it('offers Score on a game with an open side to whoever may start scoring it', async () => {
    // Demo Visitors is no team of Demo Regular: 106 scores the game only as
    // its division's scorekeeper, and nobody scores a team of the both-TBD
    // game.
    const visitors = await insertGame(f.standaloneTeam, null, f.divisionA)
    const both = await insertGame(null, null, f.divisionA)
    const canScoreOf = async (gameId: string, user: number): Promise<any> => {
      const read = await send('GET', `/games/${gameId}`, undefined, user)
      expect(read.status, JSON.stringify(read.body)).equals(200)
      return read.body.canScore
    }
    for (const gameId of [visitors, both]) {
      expect(await canScoreOf(gameId, 106), 'division scorekeeper').equals(true)
      expect(await canScoreOf(gameId, 105), 'site administrator').equals(true)
      expect(await canScoreOf(gameId, 104), 'a player').equals(false)
    }
    // The scorer of the named team scores it, as he scores his team.
    expect(await canScoreOf(visitors, 103)).equals(true)
    // On Demo Hawks vs TBD, its administrator scores it and its player
    // does not.
    const hawks = await insertGame(f.teamA, null, f.divisionA)
    expect(await canScoreOf(hawks, 104)).equals(false)
    expect(await canScoreOf(hawks, 101)).equals(true)
  })

  it('answers the lineups of a game with an open side', async () => {
    const gameId = await insertGame(f.teamA, null, f.divisionA)
    const read = await send('GET', `/games/${gameId}/lineups`, undefined, 101)
    expect(read.status, JSON.stringify(read.body)).equals(200)
    expect(read.body.away).deep.include({
      teamId: '',
      teamName: OPEN_SIDE_NAME
    })
    expect(read.body.away.current ?? null).equals(null)
    expect(read.body.home.teamId).equals(f.teamA)
    expect((await gameRow(gameId)).away_team_id).equals(null)
  })

  it('keeps a game with an open side off the phone until it is filled', async () => {
    const gameId = await insertGame(f.teamA, null, f.divisionA)
    const scorer = actor(106)
    const ids = async (): Promise<string[]> =>
      (await offlineScoringManifest(f.h.db, scorer)).games.map(game => game.id)
    expect(await ids()).not.include(gameId)
    await fillOpenSides(f.h.db, gameId, scorer, undefined, OPEN_APP)
    expect(await ids()).include(gameId)
  })

  it('stores each write’s placeholder alike in a division of no league', async () => {
    for (const [name, write] of Object.entries(writes)) {
      const gameId = await insertGame(f.teamA, null, f.standaloneDivision)
      const done = await write(gameId, 101)
      expect(done.status, `${name}: ${JSON.stringify(done.body)}`).within(
        200,
        201
      )
      const game = await gameRow(gameId)
      const filled = name === 'swap' ? game.home_team_id : game.away_team_id
      expect(await team(filled), name).deep.include({
        name: OPEN_SIDE_NAME,
        kind: 'external',
        created_from: 'openSide',
        league_id: null,
        custodian_type: 'division',
        custodian_id: f.standaloneDivision
      })
      const under = await f.h.db
        .selectFrom('division_team_parents')
        .select('division_id')
        .where('team_id', '=', filled)
        .execute()
      expect(under, name).deep.equals([{ division_id: f.standaloneDivision }])
      const plays = await f.h.db
        .selectFrom('division_teams')
        .select('division_id')
        .where('team_id', '=', filled)
        .execute()
      expect(plays, name).deep.equals([])
    }
  })

  /** Where a set of reads is made: over HTTP and on a database. */
  interface Reads {
    db: Kysely<Database>
    get: (path: string, user: number) => Promise<any>
  }
  const harnessReads = (): Reads => ({
    db: f.h.db,
    get: async (path, user) => {
      const read = await send('GET', path, undefined, user)
      expect(read.status, `${path}: ${JSON.stringify(read.body)}`).equals(200)
      return read.body
    }
  })
  /** The lists of teams of one division, as its administrator reads them. */
  interface Lists {
    division: string
    league: string | null
    team: string
    admin: number
  }
  const seasonOf = async (
    db: Kysely<Database>,
    division: string
  ): Promise<string> =>
    (
      await db
        .selectFrom('divisions')
        .select('season_id')
        .where('id', '=', division)
        .executeTakeFirstOrThrow()
    ).season_id!
  /** Puts a league's division in a season, whose drafts choose its teams. */
  const inSeason = async (lists: Lists): Promise<Lists> => {
    if (lists.league == null) return lists
    const id = makeId('season')
    await f.h.db
      .insertInto('seasons')
      .values({
        id,
        league_id: lists.league,
        name: 'Demo Spring',
        starts_on: '2027-03-01',
        ends_on: '2027-05-31',
        timezone: 'UTC'
      })
      .execute()
    await f.h.db
      .updateTable('divisions')
      .set({ season_id: id })
      .where('id', '=', lists.division)
      .execute()
    return lists
  }
  /** A group's page without its games, which name their sides. */
  const withoutGames = (detail: any): unknown => ({ ...detail, games: null })
  const listReaders = (
    lists: Lists
  ): Record<string, (reads: Reads) => Promise<unknown>> => {
    const { division, league, team: named, admin } = lists
    return {
      'division page': async ({ get }) =>
        withoutGames(await get(`/divisions/${division}`, admin)),
      ...(league == null
        ? {}
        : {
            'league page': async ({ get }: Reads) =>
              withoutGames(await get(`/leagues/${league}`, admin)),
            // What the league's assessments and drafts choose from.
            'draft teams': async ({ db }: Reads) =>
              await draftTeamCandidates(db, actor(admin), {
                draftLeague: league,
                season: await seasonOf(db, division)
              }),
            'prior teams': async ({ db }: Reads) =>
              await priorTeamChoices(db, actor(admin), { poolLeague: league }),
            'player pool': async ({ db }: Reads) =>
              await assessmentCandidates(db, actor(admin), {
                poolLeague: league,
                poolRole: 'player'
              }),
            'assessor pool': async ({ db }: Reads) =>
              await assessmentCandidates(db, actor(admin), {
                poolLeague: league,
                poolRole: 'assessor'
              }),
            'league people search': async ({ db }: Reads) =>
              (
                await searchOnce(
                  db,
                  actor(admin),
                  {
                    text: 'Satchel',
                    location: null,
                    mode: 'people',
                    forLeague: league
                  },
                  { space: f.h.space, jevBaseUrl: '', log: () => undefined }
                )
              ).results
          }),
      'division teams': async ({ get }) =>
        await get(`/divisions/${division}/teams`, admin),
      standings: async ({ get }) =>
        await get(`/divisions/${division}/standings`, admin),
      'division card count': async ({ db }) => [
        ...(await divisionParticipantCounts(db, [division]))
      ],
      'teams of a division': async ({ get }) =>
        await get(`/teams?division=${division}&kind=any`, admin),
      'scheduler teams': async ({ db }) => await schedulingTeams(db, division),
      'division suggestions': async ({ get }) =>
        await get(`/teams?view=public&relatedDivision=${division}`, admin),
      'team suggestions': async ({ get }) =>
        await get(`/teams?view=public&relatedTeam=${named}`, admin),
      'team search': async ({ get }) =>
        await get('/teams?view=public&query=TBD', admin),
      'own groups': async ({ get }) => await get('/me/groups', admin),
      // What TS Watcher lists of the games with a recording.
      'teams with video': async ({ get }) =>
        await get('/teams?hasVideo=1', admin),
      'teams with video, searched': async ({ get }) =>
        await get('/teams?hasVideo=1&q=TBD', admin),
      'administered groups': async ({ get }) =>
        await get('/me/groups?role=admin', admin),
      'Tess’s teams': async ({ db }) =>
        await userContext(db, userIdOfGumbo(admin), false),
      'people search': async ({ db }) =>
        (
          await searchOnce(
            db,
            actor(admin),
            { text: 'Satchel', location: null, mode: 'all' },
            { space: f.h.space, jevBaseUrl: '', log: () => undefined }
          )
        ).results
    }
  }
  const readAll = async (
    readers: ReturnType<typeof listReaders>,
    reads: Reads
  ): Promise<Record<string, unknown>> => {
    const answers: Record<string, unknown> = {}
    for (const [name, read] of Object.entries(readers))
      answers[name] = await read(reads)
    return answers
  }
  const PAIGE = 301
  /** Satchel Paige, on no team yet. */
  const insertPaige = async (): Promise<void> => {
    await insertFixtureUsers(f.h.db, {
      id: PAIGE,
      legacyId: 'usr_open_sides_paige',
      display_name: 'Satchel Paige',
      first_name: 'Satchel',
      last_name: 'Paige'
    })
  }
  const rosterPaige = async (teamId: string): Promise<void> => {
    await f.h.db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: userIdOfGumbo(PAIGE),
        team_id: teamId,
        role: 'member',
        is_player: true
      })
      .execute()
  }
  const fill = async (gameId: string, user: number): Promise<any> => {
    const filled = await fillOpenSides(
      f.h.db,
      gameId,
      actor(user),
      undefined,
      OPEN_APP
    )
    expect(filled, 'the game is filled').not.equals(undefined)
    return await gameRow(gameId)
  }

  for (const inLeague of [true, false])
    it(`leaves every list of teams as it was after a fill, in a division of ${inLeague ? 'a' : 'no'} league`, async () => {
      const lists = await inSeason(
        inLeague
          ? {
              division: f.divisionA,
              league: f.leagueA,
              team: f.teamA,
              admin: 101
            }
          : {
              division: f.standaloneDivision,
              league: null,
              team: f.standaloneTeam,
              admin: 103
            }
      )
      const { division, admin, team: named } = lists
      await insertPaige()
      // A placeholder a person made, of the same name, which the division's
      // named team plays: it is listed where it always was.
      const manual = makeId('team')
      await f.h.db
        .insertInto('teams')
        .values({
          id: manual,
          name: OPEN_SIDE_NAME,
          kind: 'external',
          created_from: 'manual',
          custodian_type: 'division',
          custodian_id: division
        })
        .execute()
      // Both games have begun: an opponent played is suggested.
      const begun = {
        start_at: new Date(Date.now() - 3_600_000),
        end_at: new Date(Date.now() + 3_600_000)
      }
      const one = await insertGame(named, null, division, begun)
      const both = await insertGame(null, null, division)
      const played = await insertGame(named, manual, division, begun)
      for (const gameId of [played, one, both])
        await f.h.db
          .insertInto('videos')
          .values({
            id: makeId('video'),
            game_id: gameId,
            title: 'Field',
            kind: 'program',
            storage: 'local',
            status: 'ready'
          })
          .execute()
      const readers = listReaders(lists)
      const before = await readAll(readers, harnessReads())
      for (const name of [
        'teams with video',
        'teams with video, searched',
        'division teams',
        'standings',
        'teams of a division',
        'team suggestions',
        'team search'
      ])
        expect(JSON.stringify(before[name]), name).includes(manual)
      const oneFilled = await fill(one, admin)
      await rosterPaige(oneFilled.away_team_id)
      expect(await readAll(readers, harnessReads())).deep.equals(before)
      const bothFilled = await fill(both, admin)
      expect(await readAll(readers, harnessReads())).deep.equals(before)
      const own = async (): Promise<Set<string>> =>
        await leagueTeamIds(f.h.db, [f.leagueA])
      if (inLeague)
        expect([...(await own())]).not.include(bothFilled.home_team_id)

      // The named team's win over TBD is in its own row.
      await f.h.db
        .updateTable('games')
        .set({ status: 'final', home_score: 5, away_score: 2 })
        .where('id', '=', one)
        .execute()
      const standings = (await readers.standings(harnessReads())) as any[]
      expect(standings.map(row => row.teamId)).not.include(
        oneFilled.away_team_id
      )
      expect(standings.find(row => row.teamId === named)).deep.include({
        w: 1,
        l: 0,
        runsFor: 5,
        runsAgainst: 2
      })

      // Renamed, it is a team the division's games are played against.
      await f.h.db
        .updateTable('teams')
        .set({ name: 'Hawks' })
        .where('id', '=', oneFilled.away_team_id)
        .execute()
      const after = await readAll(readers, harnessReads())
      for (const name of [
        'teams with video',
        'division teams',
        'standings',
        'teams of a division',
        'team suggestions'
      ])
        expect(JSON.stringify(after[name]), name).includes(
          oneFilled.away_team_id
        )
      const count = (answers: Record<string, unknown>): number =>
        (answers['division card count'] as Array<[string, number]>)[0][1]
      expect(count(after)).equals(count(before) + 1)
      expect(after['scheduler teams']).deep.equals(before['scheduler teams'])
      // A placeholder drafts nobody, and its guests are no league's players.
      // The division's roles reach it, and it is still no group of a person's
      // own: Create Game would read two queries for each one.
      for (const name of [
        'own groups',
        'administered groups',
        'draft teams',
        'prior teams',
        'player pool',
        'assessor pool',
        'league people search'
      ])
        expect(after[name], name).deep.equals(before[name])
      expect([...(await own())]).not.include(oneFilled.away_team_id)
    })

  /** The routes on a database that logs each statement it runs. */
  const loggedReads = async (): Promise<
    Reads & {
      statements: CompiledQuery[]
      close: () => Promise<void>
    }
  > => {
    const { rows } = await sql<{
      name: string
    }>`select current_database() as name`.execute(f.h.db)
    const statements: CompiledQuery[] = []
    const db = new Kysely<Database>({
      dialect: new PostgresDialect({
        pool: makePool(testDatabaseUrlOf(rows[0].name))
      }),
      log: event => {
        if (event.level === 'query') statements.push(event.query)
      }
    })
    const media = { space: f.h.space, publicUrl: '' } as unknown as MediaContext
    const app = express()
    app.use(jsonBody)
    app.use(withActor(db))
    for (const routes of [
      groupRoutes(db, media),
      notificationRoutes(db),
      divisionRoutes(db, media),
      statsRoutes(db, media),
      teamRoutes(db, media)
    ])
      app.use('/api/v1', routes)
    app.use(errorHandler)
    const server = app.listen(0, '127.0.0.1')
    await new Promise<void>(resolve => server.once('listening', resolve))
    const { port } = server.address() as AddressInfo
    return {
      db,
      statements,
      get: async (path, user) => {
        const response = await fetch(`http://127.0.0.1:${port}/api/v1${path}`, {
          headers: { authorization: `Bearer ${f.h.tokens.get(user)!}` }
        })
        const text = await response.text()
        expect(response.status, `${path}: ${text}`).equals(200)
        return JSON.parse(text)
      },
      close: async () => {
        server.closeAllConnections()
        await new Promise(resolve => server.close(resolve))
        await db.destroy()
      }
    }
  }

  it('reads the lists, sends the schedule and reads the bell in as many queries with 2 filled sides as with 40', async () => {
    const lists = await inSeason({
      division: f.divisionA,
      league: f.leagueA,
      team: f.teamA,
      admin: 101
    })
    const fillBoth = async (): Promise<void> => {
      await fill(await insertGame(null, null, f.divisionA), 106)
    }
    const sides = async (): Promise<number> =>
      (
        await f.h.db
          .selectFrom('teams')
          .select('id')
          .where('created_from', '=', 'openSide')
          .execute()
      ).length
    const logged = await loggedReads()
    try {
      const readers: Record<string, (reads: Reads) => Promise<unknown>> = {
        ...listReaders(lists),
        // 102 administers another league.
        ...Object.fromEntries(
          [101, 102].flatMap(user => [
            [
              `bell of ${user}`,
              async ({ get }: Reads) =>
                await get('/me/notifications/summary', user)
            ],
            [
              `inbox of ${user}`,
              async ({ get }: Reads) => await get('/me/notifications', user)
            ]
          ])
        )
      }
      /** The length and the parameters of the read of candidate requests. */
      const candidateReads = (
        statements: CompiledQuery[]
      ): Array<[number, number]> =>
        statements
          .filter(({ sql: text }) => text.includes('from "group_requests"'))
          .map(({ sql: text, parameters }) => [text.length, parameters.length])
      /** The external teams on the site that the inbox reads. */
      const externalTeams = async (
        statements: CompiledQuery[]
      ): Promise<unknown[]> => {
        const found = statements.filter(
          ({ sql: text }) =>
            text.startsWith('select "id" from "teams"') &&
            text.includes('"custodian_type" = ')
        )
        expect(found.length, 'the external teams read').equals(1)
        return (
          await f.h.db.executeQuery(
            CompiledQuery.raw(found[0].sql, [...found[0].parameters])
          )
        ).rows
      }
      const notices = async (): Promise<Array<Record<string, unknown>>> =>
        await f.h.db
          .selectFrom('notification_events')
          .select(['id', 'metadata', 'recorded_recipients'])
          .where('source_type', '=', 'schedulePublished')
          .execute()
      const measure = async (): Promise<{
        counts: Record<string, number>
        external: Record<string, unknown[]>
        candidates: Record<string, Array<[number, number]>>
        sent: string[]
      }> => {
        const counts: Record<string, number> = {}
        const external: Record<string, unknown[]> = {}
        const candidates: Record<string, Array<[number, number]>> = {}
        const counted = async (
          name: string,
          read: () => Promise<unknown>
        ): Promise<void> => {
          // Once first, so what a process keeps is kept for both sizes.
          await read()
          logged.statements.length = 0
          await read()
          counts[name] = logged.statements.length
          expect(counts[name], name).greaterThan(0)
          if (name.startsWith('inbox') || name.startsWith('bell')) {
            const statements = [...logged.statements]
            external[name] = await externalTeams(statements)
            candidates[name] = candidateReads(statements)
            expect(candidates[name].length, name).greaterThan(0)
          }
        }
        for (const [name, read] of Object.entries(readers))
          await counted(name, async () => await read(logged))
        const held = new Set((await notices()).map(row => row.id))
        await counted(
          'send',
          async () =>
            await sendSchedules(logged.db, actor(101), f.leagueA, [f.divisionA])
        )
        const sent = (await notices())
          .filter(row => !held.has(row.id))
          .map(row => JSON.stringify([row.metadata, row.recorded_recipients]))
          .sort()
        return { counts, external, candidates, sent }
      }
      await fillBoth()
      expect(await sides()).equals(2)
      const few = await measure()
      for (let made = 1; made < 20; made++) await fillBoth()
      expect(await sides()).equals(40)
      const many = await measure()
      expect(many).deep.equals(few)
      // Demo Hawks' staff is told, twice as it was sent twice.
      expect(few.sent.length).equals(2)
      for (const notice of few.sent) expect(notice).includes(f.teamA)
    } finally {
      await logged.close()
    }
  })

  it('leaves a proposal to move a filled game in the division administrator’s inbox', async () => {
    // 102 runs Demo Eagles, whose game against TBD Demo Regular holds.
    const gameId = await insertGame(f.teamB, null, f.divisionA)
    const game = await fill(gameId, 102)
    const state = await send(
      'GET',
      `/games/${gameId}/scheduling`,
      undefined,
      102
    )
    expect(state.status, JSON.stringify(state.body)).equals(200)
    const proposed = await send(
      'POST',
      '/game-requests',
      {
        sender: { kind: 'team', id: f.teamB },
        game: {
          homeTeamId: f.teamB,
          awayTeamId: game.away_team_id,
          divisionId: f.divisionA,
          startAt: '2027-04-10T19:00:00.000Z',
          status: 'scheduled',
          venue: null,
          outsideTournament: null
        },
        gameId,
        expected: state.body.version,
        idempotencyKey: 'move-filled-game'
      },
      102
    )
    expect(proposed.status, JSON.stringify(proposed.body)).equals(201)
    expect(proposed.body.status).equals('pending')
    const inbox = await send('GET', '/me/notifications', undefined, 101)
    expect(inbox.body.items.map((item: any) => item.requestId)).include(
      proposed.body.id
    )
  })

  it('has a coach ask the keeper’s administrators to move a filled game, as for any placeholder his team keeps', async () => {
    // 102 coaches Demo Visitors, and administers nothing of theirs.
    await f.h.db
      .insertInto('scope_roles')
      .values({
        id: makeId('scopeRole'),
        user_id: userIdOfGumbo(102),
        scope_type: 'team',
        scope_id: f.standaloneTeam,
        role: 'coach'
      })
      .execute()
    const ordinary = await send(
      'POST',
      '/teams',
      {
        name: 'Demo Nomads',
        external: true,
        custodian: { kind: 'team', id: f.standaloneTeam },
        idempotencyKey: 'ordinary-placeholder'
      },
      103
    )
    expect(ordinary.status, JSON.stringify(ordinary.body)).equals(201)
    const against = await insertGame(f.standaloneTeam, ordinary.body.id, null)
    const open = await insertGame(f.standaloneTeam, null, null)
    let keys = 0
    const move = async (gameId: string): Promise<any> => {
      const { body: state } = await send(
        'GET',
        `/games/${gameId}/scheduling`,
        undefined,
        102
      )
      const answer = await send(
        'POST',
        '/game-requests',
        {
          sender: { kind: 'team', id: f.standaloneTeam },
          game: {
            ...state.game,
            // Answers name an open side `''`, and a proposal leaves it null.
            awayTeamId:
              state.game.awayTeamId === '' ? null : state.game.awayTeamId,
            startAt: '2027-04-10T19:00:00.000Z',
            endAt: '2027-04-10T21:00:00.000Z'
          },
          gameId,
          expected: state.version,
          idempotencyKey: `coach-moves-${++keys}`
        },
        102
      )
      expect(answer.status, JSON.stringify(answer.body)).equals(201)
      return answer.body
    }
    // Alone while the side is open, and not once it has its placeholder.
    expect((await move(open)).status).equals('accepted')
    await fill(open, 103)
    for (const gameId of [against, open]) {
      const asked = await move(gameId)
      expect(asked.status).equals('pending')
      const pending = async (user: number): Promise<string[]> =>
        (
          await send('GET', '/me/notifications', undefined, user)
        ).body.items.map((item: any) => item.requestId)
      expect(await pending(103)).include(asked.id)
      expect(await pending(102)).not.include(asked.id)
    }
  })

  it('closes a change that waited for the side the first scoring write fills, and takes it back with a refused one', async () => {
    const gameId = await insertGame(f.standaloneTeam, null, null)
    const { body: state } = await send(
      'GET',
      `/games/${gameId}/scheduling`,
      undefined,
      103
    )
    const asked = await send(
      'POST',
      '/game-requests',
      {
        sender: { kind: 'team', id: f.standaloneTeam },
        game: { ...state.game, awayTeamId: f.teamB },
        gameId,
        expected: state.version,
        idempotencyKey: 'assign-before-fill'
      },
      103
    )
    expect(asked.status, JSON.stringify(asked.body)).equals(201)
    expect(asked.body.status).equals('pending')
    const statusNow = async (): Promise<string> =>
      (
        await f.h.db
          .selectFrom('group_requests')
          .select('status')
          .where('id', '=', asked.body.id)
          .executeTakeFirstOrThrow()
      ).status
    const item = async (user: number, query = ''): Promise<any> =>
      (
        await send('GET', `/me/notifications${query}`, undefined, user)
      ).body.items.find((one: any) => one.requestId === asked.body.id)
    const proposals = async (): Promise<string[]> =>
      (
        await send(
          'GET',
          `/game-requests?scopeKind=team&scopeId=${f.teamB}`,
          undefined,
          102
        )
      ).body.map((one: any) => one.requestId)
    expect(await item(102)).deep.include({ status: 'pending' })
    expect(await proposals()).deep.equals([asked.body.id])
    // A swap of teams the game does not have is refused, fill and all.
    const stale = await send(
      'POST',
      `/games/${gameId}/swap-sides`,
      { homeTeamId: f.teamA, awayTeamId: '' },
      103
    )
    expect(stale.status).equals(409)
    expect((await gameRow(gameId)).away_team_id).equals(null)
    expect(await statusNow()).equals('pending')
    await fill(gameId, 103)
    expect(await statusNow()).equals('superseded')
    // Nobody is asked any more, and an Accept already on its way says so.
    expect(await proposals()).deep.equals([])
    expect(
      (await send('GET', '/me/notifications/summary', undefined, 102)).body
        .hasPending
    ).equals(false)
    const late = await send(
      'POST',
      `/game-requests/${asked.body.id}/accept`,
      {},
      102
    )
    expect(late.status, JSON.stringify(late.body)).equals(200)
    expect(late.body.status).equals('superseded')
    expect((await item(103, '?sent=1'))?.status ?? 'superseded').equals(
      'superseded'
    )
  })

  it('reads for the bell no external team that somebody else’s groups keep', async () => {
    // Demo Visitors, which 103 administers, keeps the TBD side of three games.
    const logged = await loggedReads()
    try {
      const read = async (user: number): Promise<unknown[][]> => {
        logged.statements.length = 0
        await logged.get('/me/notifications/summary', user)
        const found: unknown[][] = []
        for (const { sql: text, parameters } of [...logged.statements])
          if (
            text.startsWith('select "id" from "teams"') &&
            text.includes('"custodian_type" = ')
          )
            found.push(
              (
                await f.h.db.executeQuery(
                  CompiledQuery.raw(text, [...parameters])
                )
              ).rows
            )
        return found
      }
      const before = await read(102)
      const made: string[] = []
      for (let game = 0; game < 3; game++)
        made.push(
          (await fill(await insertGame(f.standaloneTeam, null, null), 103))
            .away_team_id
        )
      expect(await read(102)).deep.equals(before)
      // 106 keeps the score of a division and administers nothing.
      expect((await read(106)).flat()).deep.equals([])
      const [own] = await read(103)
      expect(own.map((row: any) => row.id)).to.have.members(made)
    } finally {
      await logged.close()
    }
  })

  it('brings a TBD side a team keeps to every administrator of that team', async () => {
    // 104 administers Demo Visitors beside 103.
    await f.h.db
      .insertInto('scope_roles')
      .values({
        id: makeId('scopeRole'),
        user_id: userIdOfGumbo(104),
        scope_type: 'team',
        scope_id: f.standaloneTeam,
        role: 'admin'
      })
      .execute()
    const game = await fill(await insertGame(f.standaloneTeam, null, null), 103)
    const lit = async (user: number): Promise<boolean> =>
      (await send('GET', '/me/notifications/summary', undefined, user)).body
        .hasPending
    for (const user of [103, 104])
      expect(await lit(user), String(user)).equals(false)
    // 102, of the TBD side himself, asks to be the guardian of a player on
    // its roster who has none.
    await insertPaige()
    await rosterPaige(game.away_team_id)
    await f.h.db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: userIdOfGumbo(102),
        team_id: game.away_team_id,
        role: 'member',
        is_player: false
      })
      .execute()
    const asked = await send(
      'POST',
      '/relationship-requests',
      {
        kind: 'guardian',
        playerUserId: userIdOfGumbo(PAIGE),
        guardian: { userId: userIdOfGumbo(102) },
        idempotencyKey: 'open-side-guardian'
      },
      102
    )
    expect(asked.status, JSON.stringify(asked.body)).equals(201)
    for (const user of [103, 104])
      expect(await lit(user), String(user)).equals(true)
    // A promotion 103 sends is in 104's inbox too.
    const promotion = await send(
      'POST',
      '/relationship-requests',
      {
        kind: 'promotion',
        teamId: game.away_team_id,
        recipientUserId: userIdOfGumbo(102),
        sender: { kind: 'team', id: game.away_team_id },
        idempotencyKey: 'open-side-promotion'
      },
      103
    )
    expect(promotion.status, JSON.stringify(promotion.body)).equals(201)
    const sent = await send('GET', '/me/notifications?sent=1', undefined, 104)
    expect(sent.body.items.map((item: any) => item.requestId)).include(
      promotion.body.id
    )
  })

  /** What a scorekeeper writes to a filled game, on its away side. */
  const scoringWrites = async (
    gameId: string,
    user: number
  ): Promise<Record<string, number>> => {
    const { digest } = (
      await send('GET', `/games/${gameId}/lineups`, undefined, 105)
    ).body
    const game = await gameRow(gameId)
    const answers: Record<string, number> = {}
    const note = (name: string, answer: { status: number }): void => {
      answers[name] = answer.status
    }
    note(
      'lineup',
      await send(
        'POST',
        `/games/${gameId}/lineups`,
        {
          side: 'away',
          base: digest,
          players: [],
          battingOrder: [],
          defense: {}
        },
        user
      )
    )
    note('guest', await writes['guest add'](gameId, user))
    note('external guest', await writes['external guest'](gameId, user))
    note(
      'swap',
      await send(
        'POST',
        `/games/${gameId}/swap-sides`,
        { homeTeamId: game.home_team_id, awayTeamId: game.away_team_id },
        user
      )
    )
    note('play', await play(gameId, user))
    // A refused scorer has made no play to tag: the site administrator does.
    if (answers.play >= 400)
      expect((await play(gameId, 105)).status).equals(200)
    const [row] = await readPlays(f.h.db, gameId)
    const [target] = tagTargets(row.gumbo as never)
    note(
      'tag',
      await send(
        'PUT',
        `/games/${gameId}/tags/${target.id}`,
        { tag: 'big moment' },
        user
      )
    )
    return answers
  }

  it('lets a division scorekeeper score a filled game by every write', async () => {
    // Demo Eagles is a team of another league.
    const games = [
      await insertGame(null, null, f.divisionA),
      await insertGame(f.teamB, null, f.divisionA)
    ]
    for (const gameId of games) {
      const detail = async (): Promise<any> => {
        const read = await send('GET', `/games/${gameId}`, undefined, 106)
        expect(read.status, JSON.stringify(read.body)).equals(200)
        return read.body
      }
      expect((await detail()).canScore, 'before the fill').equals(true)
      const game = await fill(gameId, 106)
      const filled = await detail()
      expect(filled.canScore).equals(true)
      expect(filled.assignedRoles.away).include('scorekeeper')
      expect(
        (await offlineScoringManifest(f.h.db, actor(106))).games.map(
          held => held.id
        )
      ).include(gameId)
      await f.h.db
        .updateTable('teams')
        .set({ name: 'Hawks' })
        .where('id', '=', game.away_team_id)
        .execute()
      const renamed = await detail()
      expect(renamed.canScore).equals(true)
      expect(renamed.assignedRoles.away).include('scorekeeper')
      for (const [name, status] of Object.entries(
        await scoringWrites(gameId, 106)
      ))
        expect(status, name).within(200, 201)
    }
  })

  it('gives a division scorekeeper nothing on a game of two teams outside the division, one a placeholder merged into included', async () => {
    const outside = await insertGame(f.teamB, f.standaloneTeam, f.divisionA)
    const merged = await insertGame(f.teamB, null, f.divisionA)
    const game = await fill(merged, 106)
    await mergeTeams(f.h.db, {
      fromTeamId: game.away_team_id,
      intoTeamId: f.standaloneTeam,
      apply: true
    })
    expect((await gameRow(merged)).away_team_id).equals(f.standaloneTeam)
    for (const gameId of [outside, merged])
      for (const [name, status] of Object.entries(
        await scoringWrites(gameId, 106)
      ))
        expect([403, 404], `${name}: ${status}`).include(status)
  })
})
