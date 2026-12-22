import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import { GAME_SOCKET_PROTOCOL, PROTOCOL_HEADER } from '../../common/gameSocket'
import { makeId } from '../../common/ids'
import { OPEN_SIDE_NAME } from '../../common/openSides'
import {
  SCORING_FEATURE_HEADER,
  SCORING_FEATURES
} from '../../common/scoring/teamRecord'
import { userIdOfGumbo } from '../../common/userId'
import {
  actor,
  type GroupFixture,
  groupFixture
} from '../../test/groupFixtures'
import { offlineScoringManifest } from '../scoring/offlineManifest'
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
        created_from: 'manual',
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
})
