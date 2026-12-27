import { expect } from 'chai'
import { sql } from 'kysely'
import { after, afterEach, before, beforeEach, describe, it } from 'mocha'
import { Client } from 'pg'

import { makeId } from '../../common/ids'
import { OPEN_SIDE_NAME } from '../../common/openSides'
import type { ClearReview } from '../../common/scheduleClearing'
import { SCORING_FEATURES } from '../../common/scoring/actions'
import { userIdOfGumbo } from '../../common/userId'
import { testDatabaseUrlOf } from '../../migrate/testDatabase'
import { actor, type GroupFixture } from '../../test/groupFixtures'
import { umpireFixture } from '../../test/umpireFixture'
import {
  adminScopes,
  canScore,
  canSeeGame,
  roleScopes,
  visibleScopes
} from '../access'
import { mergeTeams } from '../admin/mergeTeams'
import { clearSchedule } from '../autoScheduler/clear'
import { sendSchedules } from '../autoScheduler/send'
import { atomic } from '../db/atomic'
import { findCandidates } from '../dev/mergeTeam'
import { mayRunGame, runGamesQuery } from '../director/runGames'
import { publicGames } from '../groups/publicSummary'
import { followRoutes } from '../routes/follows'
import { graphqlRoutes } from '../routes/graphql'
import { scheduleRoutes } from '../routes/schedule'
import { scheduleGames } from '../schedule/scheduleGames'
import { gameStatistics, playbackLine } from '../scoring/gameStatistics'
import { gameTeamDivisions } from '../seasons/crossDivision'
import {
  divisionParticipantCounts,
  divisionParticipants
} from '../stats/divisionTeams'
import { teamRecords } from '../stats/records'
import { schedule as umpireSchedule } from '../umpires/schedule'
import { refreshFieldWarnings } from '../venues/fieldWarnings'
import { fillOpenSides, settlePlaceholders } from './openSides'

/**
 * A game's side may be open (a null team): every reader of a game's teams
 * answers it, names the open side TBD with the id `''`, and lists only the
 * named teams. No route makes such a game yet, so the games are inserted.
 */
describe('readers of a game with an open side', function () {
  this.timeout(120000)
  let f: GroupFixture
  let origin = ''
  /** Demo Hawks at home, the away side open. */
  let openAway: string
  /** A Demo Regular game with both sides open. */
  let bothOpen: string

  before(async function () {
    f = await umpireFixture({}, (app, { db, media }) => {
      app.use('/api/v1', followRoutes(db, media))
      app.use('/api/v1', scheduleRoutes(db))
      app.use('/api/v1', graphqlRoutes({ db, origin: () => origin }))
    })
    origin = f.h.origin
    // As every open-sides suite: the division's roles reach its teams through
    // `division_team_parents`.
    await f.h.db
      .insertInto('system_settings')
      .values({ key: 'creation.hierarchyReady', value: true })
      .onConflict(oc => oc.column('key').doUpdateSet({ value: true }))
      .execute()
    openAway = makeId('game')
    bothOpen = makeId('game')
    await f.h.db
      .insertInto('games')
      .values([
        {
          id: openAway,
          home_team_id: f.teamA,
          away_team_id: null,
          division_id: f.divisionA,
          start_at: new Date('2027-04-10T18:00:00Z'),
          end_at: new Date('2027-04-10T20:00:00Z'),
          timezone: 'America/Los_Angeles',
          venue: 'Demo Field'
        },
        {
          id: bothOpen,
          home_team_id: null,
          away_team_id: null,
          division_id: f.divisionA,
          start_at: new Date('2027-04-11T18:00:00Z'),
          end_at: new Date('2027-04-11T20:00:00Z'),
          timezone: 'America/Los_Angeles',
          venue: 'Demo Field'
        }
      ])
      .execute()
  })
  after(async () => {
    await f?.h.close()
  })

  const get = async (path: string, user = 101): Promise<any> => {
    const response = await f.h.request('GET', path, undefined, user)
    expect(response.status, path).equals(200)
    return await response.json()
  }
  const gameTeamName = async (id: string): Promise<string> =>
    (
      await f.h.db
        .selectFrom('teams')
        .select('name')
        .where('id', '=', id)
        .executeTakeFirstOrThrow()
    ).name
  const rowOf = (rows: any[], id: string): any =>
    rows.find((row: any) => row.id === id)

  it("lists the game on its named team's schedule, the open side TBD with the id ''", async () => {
    const rows = await get(`/teams/${f.teamA}/games`)
    expect(rowOf(rows, openAway)).deep.include({
      homeTeamId: f.teamA,
      homeTeamName: 'Demo Hawks',
      awayTeamId: '',
      awayTeamName: OPEN_SIDE_NAME,
      awayTeamExternal: true,
      awayLogoUrl: null
    })
    // An open side is no team: the both-open game is on no team's list.
    expect(rowOf(rows, bothOpen)).equals(undefined)
    const page = await get(`/teams/${f.teamA}/games?paged=1`)
    expect(rowOf(page.items, openAway)).deep.include({
      awayTeamId: '',
      awayTeamName: OPEN_SIDE_NAME
    })
  })

  it("answers where the game counts by its named team's division alone", async () => {
    await f.h.db
      .insertInto('division_teams')
      .values({ division_id: f.divisionA, team_id: f.teamA })
      .onConflict(oc =>
        oc.columns(['division_id', 'team_id']).doUpdateSet({ active: true })
      )
      .execute()
    expect(await get(`/games/${openAway}/division`)).deep.include({
      divisionId: f.divisionA
    })
    const named = await get(`/games/${openAway}/division`)
    expect(
      named.options.map((option: any) => [option.divisionId, option.teamId])
    ).deep.equals([[f.divisionA, f.teamA]])
    // An open side has no team, so no division of its own to move to.
    const both = await get(`/games/${bothOpen}/division`)
    expect(both).deep.include({
      divisionId: f.divisionA,
      options: [],
      canMove: false
    })
  })

  describe('as a filled game moves to its team’s division', () => {
    /** A cup of the season Demo Regular is in, and no team’s own division. */
    let cup: string
    const seasonId = makeId('season')
    let games: string[] = []
    before(async () => {
      const made = await f.h.request(
        'POST',
        '/divisions',
        {
          name: 'Demo Cup',
          idempotencyKey: 'open-sides-cup',
          startsOn: '2027-03-01',
          endsOn: '2027-05-31',
          timezone: 'UTC',
          parent: { kind: 'league', id: f.leagueA }
        },
        101
      )
      const text = await made.text()
      expect(made.status, text).equals(201)
      cup = (JSON.parse(text) as { id: string }).id
      await f.h.db
        .insertInto('seasons')
        .values({
          id: seasonId,
          league_id: f.leagueA,
          name: 'Demo Spring',
          starts_on: '2027-03-01',
          ends_on: '2027-05-31',
          timezone: 'UTC'
        })
        .execute()
      await f.h.db
        .insertInto('division_teams')
        .values({ division_id: f.divisionA, team_id: f.teamA })
        .onConflict(oc =>
          oc.columns(['division_id', 'team_id']).doUpdateSet({ active: true })
        )
        .execute()
      await f.h.db
        .updateTable('divisions')
        .set({ season_id: seasonId })
        .where('id', 'in', [f.divisionA, cup])
        .execute()
    })
    afterEach(async () => {
      if (games.length > 0)
        await f.h.db.deleteFrom('games').where('id', 'in', games).execute()
      games = []
    })
    after(async () => {
      await f.h.db
        .updateTable('divisions')
        .set({ season_id: null })
        .where('season_id', '=', seasonId)
        .execute()
    })

    /** A game of Demo Hawks on an April day. */
    const game = async (
      day: number,
      away: string | null,
      divisionId = cup
    ): Promise<string> => {
      const id = makeId('game')
      await f.h.db
        .insertInto('games')
        .values({
          id,
          home_team_id: f.teamA,
          away_team_id: away,
          division_id: divisionId,
          start_at: new Date(`2027-04-${day}T18:00:00Z`),
          timezone: 'UTC'
        })
        .execute()
      games.push(id)
      return id
    }
    /** The placeholder the game's first scoring write gives it. */
    const fill = async (gameId: string): Promise<string> =>
      (await fillOpenSides(
        f.h.db,
        gameId,
        actor(101),
        undefined,
        SCORING_FEATURES
      ))!.after.away
    const move = async (gameId: string): Promise<void> => {
      const moved = await f.h.request(
        'PUT',
        `/games/${gameId}/division`,
        { divisionId: f.divisionA },
        101
      )
      expect(moved.status, await moved.text()).equals(200)
    }
    const keptBy = async (team: string, divisionId: string): Promise<void> => {
      expect(
        await f.h.db
          .selectFrom('teams')
          .leftJoin(
            'division_team_parents as parent',
            'parent.team_id',
            'teams.id'
          )
          .select(['custodian_type', 'custodian_id', 'parent.division_id'])
          .where('teams.id', '=', team)
          .execute()
      ).deep.equals([
        {
          custodian_type: 'division',
          custodian_id: divisionId,
          division_id: divisionId
        }
      ])
    }

    it('takes its placeholder along', async () => {
      const gameId = await game(13, null)
      const placeholder = await fill(gameId)
      await keptBy(placeholder, cup)
      await move(gameId)
      await keptBy(placeholder, f.divisionA)
    })

    it('leaves a renamed placeholder with the game it was made for, as a game before or after it moves', async () => {
      const first = await game(13, null)
      const earlier = await game(12, null)
      const placeholder = await fill(first)
      await f.h.db
        .updateTable('teams')
        .set({ name: 'Demo Comets' })
        .where('id', '=', placeholder)
        .execute()
      await f.h.db
        .updateTable('games')
        .set({ away_team_id: placeholder })
        .where('id', '=', earlier)
        .execute()
      const later = await game(14, placeholder)
      // In a third division, it holds nothing in the cup.
      await game(15, placeholder, f.playoffs)
      await move(earlier)
      await keptBy(placeholder, cup)
      await move(later)
      await keptBy(placeholder, cup)
      // It plays its own game alone in the cup now, and goes with it.
      await move(first)
      await keptBy(placeholder, f.divisionA)
    })

    for (const order of ['its own game first', 'its own game last'])
      it(`moves a placeholder with the last of its games to leave, ${order}`, async () => {
        const own = await game(13, null)
        const placeholder = await fill(own)
        const other = await game(14, placeholder)
        const [first, last] =
          order === 'its own game first' ? [own, other] : [other, own]
        await move(first)
        await keptBy(placeholder, cup)
        await move(last)
        await keptBy(placeholder, f.divisionA)
      })

    it('gives a placeholder the division of its own game, not of the game that left last', async () => {
      const own = await game(13, null)
      const placeholder = await fill(own)
      const other = await game(14, placeholder)
      await f.h.db
        .updateTable('games')
        .set({ division_id: f.playoffs })
        .where('id', '=', own)
        .execute()
      await move(other)
      await keptBy(placeholder, f.playoffs)
    })

    it('takes a placeholder along from a division where only a cancelled game of it is left', async () => {
      const own = await game(13, null)
      const placeholder = await fill(own)
      const cancelled = await game(14, placeholder)
      await f.h.db
        .updateTable('games')
        .set({ status: 'cancelled' })
        .where('id', '=', cancelled)
        .execute()
      await move(own)
      await keptBy(placeholder, f.divisionA)
    })

    it('leaves a placeholder where it is once its own game is deleted', async () => {
      const first = await game(13, null)
      const placeholder = await fill(first)
      const later = await game(14, placeholder)
      await f.h.db.deleteFrom('games').where('id', '=', first).execute()
      await move(later)
      await keptBy(placeholder, cup)
    })

    it('leaves the placeholder another was merged into with its own game', async () => {
      const first = await game(13, null)
      const second = await game(14, null)
      const merged = await fill(first)
      const kept = await fill(second)
      await mergeTeams(f.h.db, {
        fromTeamId: merged,
        intoTeamId: kept,
        apply: true
      })
      await move(first)
      await keptBy(kept, cup)
      await move(second)
      await keptBy(kept, f.divisionA)
    })

    describe('after another game of it held it back', () => {
      // 102 administers the cup alone and 106 keeps its scores; 104
      // administers Demo Regular, whose Demo Hawks 103 administers.
      const grants = [
        [102, 'cup', 'admin'],
        [106, 'cup', 'scorekeeper'],
        [104, 'regular', 'admin'],
        [103, 'hawks', 'admin']
      ] as const
      const granted: string[] = []
      /** The placeholder’s own game, of Demo Regular since it moved. */
      let own: string
      /** Another game of it, still in the cup. */
      let other: string
      let placeholder: string
      let key = 0

      before(async () => {
        const scopes = {
          cup: ['division', cup],
          regular: ['division', f.divisionA],
          hawks: ['team', f.teamA]
        } as const
        for (const [user, scope, role] of grants) {
          const id = makeId('scopeRole')
          await f.h.db
            .insertInto('scope_roles')
            .values({
              id,
              user_id: userIdOfGumbo(user),
              scope_type: scopes[scope][0],
              scope_id: scopes[scope][1],
              role
            })
            .execute()
          granted.push(id)
        }
      })
      after(async () => {
        await f.h.db
          .deleteFrom('scope_roles')
          .where('id', 'in', granted)
          .execute()
      })
      beforeEach(async () => {
        own = await game(13, null)
        placeholder = await fill(own)
        other = await game(14, placeholder)
        // A person renames it as the opponent they chose for the other game.
        await f.h.db
          .updateTable('teams')
          .set({ name: 'Demo Comets' })
          .where('id', '=', placeholder)
          .execute()
      })

      afterEach(async () => {
        // The requests hold their games, one that replaced another included.
        const cupGames = await f.h.db
          .selectFrom('games')
          .select('id')
          .where('division_id', '=', cup)
          .execute()
        games = [...new Set([...games, ...cupGames.map(row => row.id)])]
        await f.h.db
          .deleteFrom('group_requests')
          .where('game_id', 'in', games)
          .execute()
      })

      const post = async (
        path: string,
        body: object,
        user: number
      ): Promise<{ status: number; body: any }> => {
        const response = await f.h.request('POST', path, body, user)
        const text = await response.text()
        return {
          status: response.status,
          body: text === '' ? undefined : JSON.parse(text)
        }
      }
      /** A change of a game’s settings, sent for Demo Hawks. */
      const change = async (
        gameId: string,
        fields: object,
        user = 103,
        sender = f.teamA
      ): Promise<{ id: string; status: string }> => {
        const state = await get(`/games/${gameId}/scheduling`, user)
        const sent = await post(
          '/game-requests',
          {
            sender: { kind: 'team', id: sender },
            game: { ...state.game, ...fields },
            gameId,
            expected: state.version,
            idempotencyKey: `placeholder-change-${++key}`
          },
          user
        )
        expect(sent.status, JSON.stringify(sent.body)).equals(201)
        return sent.body
      }
      const accept = async (id: string, user: number): Promise<any> =>
        await post(`/game-requests/${id}/accept`, {}, user)
      const accepted = async (id: string, user: number): Promise<void> => {
        const answer = await accept(id, user)
        expect(answer.status, JSON.stringify(answer.body)).equals(200)
        expect(answer.body.status).equals('accepted')
      }
      const statusOf = async (id: string): Promise<string | undefined> =>
        (
          await f.h.db
            .selectFrom('games')
            .select('status')
            .where('id', '=', id)
            .executeTakeFirst()
        )?.status
      const requestStatus = async (id: string): Promise<string> =>
        (
          await f.h.db
            .selectFrom('group_requests')
            .select('status')
            .where('id', '=', id)
            .executeTakeFirstOrThrow()
        ).status
      /**
       * The division keeps the placeholder: its scorekeepers score that side,
       * and its administrators, not the other division’s, approve a change of
       * its own game that Demo Hawks ask for.
       */
      const answersTo = async (divisionId: string): Promise<void> => {
        await keptBy(placeholder, divisionId)
        const inCup = divisionId === cup
        const scores = async (user: number): Promise<boolean> =>
          canScore(
            await roleScopes(f.h.db, userIdOfGumbo(user), false),
            placeholder
          )
        expect(await scores(106), 'the cup’s scorekeeper').equals(inCup)
        expect(await scores(104), 'Demo Regular’s administrator').equals(!inCup)
        const asked = await change(own, {
          startAt: `2027-04-13T19:${String(key % 60).padStart(2, '0')}:00.000Z`
        })
        expect(asked.status).equals('pending')
        const [keeper, stranger] = inCup ? [102, 104] : [104, 102]
        const refused = await accept(asked.id, stranger)
        expect(refused.body.status, 'the other division').not.equals('accepted')
        await accepted(asked.id, keeper)
      }
      const cancelOther = async (): Promise<void> => {
        await accepted((await change(other, { status: 'cancelled' })).id, 102)
        expect(await statusOf(other)).equals('cancelled')
      }
      /** Another opponent, whom Demo Hawks keep. */
      const opponent = async (): Promise<string> => {
        const id = makeId('team')
        await f.h.db
          .insertInto('teams')
          .values({
            id,
            name: 'Demo Opponent',
            kind: 'external',
            created_from: 'manual',
            custodian_type: 'team',
            custodian_id: f.teamA
          })
          .execute()
        return id
      }
      /** A row of a schedule Demo Hawks import, for the other game. */
      const importOther = async (fields: object): Promise<void> => {
        const id = `ext-${other}`
        await f.h.db
          .insertInto('external_ids')
          .values({
            id: makeId('externalId'),
            entity_type: 'game',
            entity_id: other,
            system: 'demoSchedule',
            kind: 'game',
            external_id: id
          })
          .execute()
        // 102, given Demo Hawks here, administers all the row asks for as it
        // finds the game, and nothing of Demo Regular.
        const role = makeId('scopeRole')
        await f.h.db
          .insertInto('scope_roles')
          .values({
            id: role,
            user_id: userIdOfGumbo(102),
            scope_type: 'team',
            scope_id: f.teamA,
            role: 'admin'
          })
          .execute()
        const done = await scheduleGames(f.h.db, {
          teamId: f.teamA,
          actor: actor(102),
          rows: [
            {
              externalId: { system: 'demoSchedule', kind: 'game', id },
              startAt: '2027-04-14T18:00:00Z',
              ...fields
            }
          ]
        })
        await f.h.db.deleteFrom('scope_roles').where('id', '=', role).execute()
        expect(done.counts, JSON.stringify(done.results)).deep.include({
          updated: 1,
          error: 0
        })
      }

      /** Every way the other game lets the placeholder go. */
      const releases: Record<string, () => Promise<void>> = {
        'is cancelled in Game Settings': cancelOther,
        'is withdrawn from': async () => {
          const done = await post(
            `/games/${other}/withdrawals`,
            { teamId: f.teamA },
            103
          )
          expect(done.status, JSON.stringify(done.body)).equals(200)
        },
        'is given another team': async () => {
          // 101 administers both teams, so it is changed in place.
          const done = await change(
            other,
            { awayTeamId: await opponent() },
            101
          )
          expect(done.status).equals('accepted')
          expect(await statusOf(other)).equals('scheduled')
        },
        'is replaced by a game with another team': async () => {
          await change(other, { awayTeamId: await opponent() })
          expect(await statusOf(other)).equals('cancelled')
        },
        'is cleared by the Auto-Scheduler': async () => {
          const choice = {
            divisionIds: [cup],
            from: '2027-04-14',
            until: '2027-04-14',
            games: true,
            practices: false
          }
          const clear = async (token?: string): Promise<ClearReview> =>
            await clearSchedule(
              f.h.db,
              actor(101),
              f.leagueA,
              choice,
              token,
              f.clock
            )
          const review = await clear()
          expect(review.games).deep.equals({ cleared: 1, kept: 0 })
          await clear(review.reviewToken)
          expect(await statusOf(other)).equals('cancelled')
        },
        'is cancelled by an imported schedule': async () => {
          await importOther({ status: 'cancelled' })
          expect(await statusOf(other)).equals('cancelled')
        },
        'is given another team by an imported schedule': async () => {
          await importOther({ opponent: { name: 'Demo Meteors' } })
          expect(await statusOf(other)).equals('scheduled')
        },
        'is folded into its cancelled twin by a merge': async () => {
          const double = await opponent()
          // Scored, so it is the one of the two that stays.
          const twin = makeId('game')
          await f.h.db
            .insertInto('games')
            .values({
              id: twin,
              home_team_id: double,
              away_team_id: placeholder,
              division_id: cup,
              start_at: new Date('2027-04-14T18:00:00Z'),
              timezone: 'UTC',
              home_score: 1,
              away_score: 0,
              status: 'cancelled'
            })
            .execute()
          games.push(twin)
          await mergeTeams(f.h.db, {
            fromTeamId: double,
            intoTeamId: f.teamA,
            apply: true
          })
          expect(await statusOf(other)).equals(undefined)
          expect(await statusOf(twin)).equals('cancelled')
        }
      }
      for (const [how, release] of Object.entries(releases))
        it(`follows its own game once the other ${how}`, async () => {
          await move(own)
          await answersTo(cup)
          await release()
          await answersTo(f.divisionA)
          // The rule reads what is stored, so again changes nothing.
          await atomic(f.h.db, async trx => {
            await settlePlaceholders(trx, [placeholder], f.clock, own)
          })
          await keptBy(placeholder, f.divisionA)
        })

      it('ends the same whether the other game is cancelled before its own moves or after', async () => {
        await cancelOther()
        // Its own game still counts in the cup.
        await answersTo(cup)
        await move(own)
        await answersTo(f.divisionA)
      })

      it('stays for the game that replaces the other at once', async () => {
        await move(own)
        const host = await opponent()
        await f.h.db
          .updateTable('teams')
          .set({ custodian_type: 'division', custodian_id: cup })
          .where('id', '=', host)
          .execute()
        // 102 keeps both its teams, and not Demo Hawks, whom it leaves out.
        const sent = await change(other, { homeTeamId: host }, 102, placeholder)
        expect(sent.status).equals('accepted')
        expect(await statusOf(other)).equals('cancelled')
        await answersTo(cup)
      })

      it('stays while a third game of the division has it', async () => {
        const third = await game(15, placeholder)
        await move(own)
        await cancelOther()
        await answersTo(cup)
        await move(third)
        await answersTo(f.divisionA)
      })

      it('is held back again by a game restored before its own moves', async () => {
        await cancelOther()
        await accepted((await change(other, { status: 'scheduled' })).id, 102)
        expect(await statusOf(other)).equals('scheduled')
        await move(own)
        await answersTo(cup)
      })

      it('stays with its own game when a game is restored after it left, and approves the restoring from there', async () => {
        await move(own)
        await cancelOther()
        await answersTo(f.divisionA)
        const restored = await change(other, { status: 'scheduled' })
        expect(restored.status).equals('pending')
        expect((await accept(restored.id, 102)).status).equals(403)
        await accepted(restored.id, 104)
        expect(await statusOf(other)).equals('scheduled')
        await answersTo(f.divisionA)
        // Its own game goes back to the cup, by hand as no route moves it to
        // a division of neither team, and the placeholder with it.
        await f.h.db
          .updateTable('games')
          .set({ division_id: cup })
          .where('id', '=', own)
          .execute()
        await atomic(f.h.db, async trx => {
          await settlePlaceholders(trx, [placeholder])
        })
        await answersTo(cup)
      })

      describe('while a request that names it waits', () => {
        /** The rule, run by itself: a waiting request goes on holding it. */
        const settle = async (): Promise<void> => {
          await atomic(f.h.db, async trx => {
            await settlePlaceholders(trx, [placeholder], f.clock)
          })
        }
        /** Whom the replacement below asks: kept by Demo Hawks. */
        let asked: string
        /**
         * 102, who keeps the placeholder, replaces Demo Hawks in the other
         * game, which is cancelled; the game in its place waits for 103.
         */
        const replaced = async (): Promise<string> => {
          await move(own)
          asked = await opponent()
          const sent = await change(
            other,
            { homeTeamId: asked },
            102,
            placeholder
          )
          expect(sent.status).equals('pending')
          expect(await statusOf(other)).equals('cancelled')
          await answersTo(cup)
          await settle()
          await keptBy(placeholder, cup)
          expect(await requestStatus(sent.id)).equals('pending')
          return sent.id
        }

        it('stays for the replacement, which its approval publishes', async () => {
          await accepted(await replaced(), 103)
          const [published] = await f.h.db
            .selectFrom('games')
            .select(['home_team_id', 'status', 'division_id'])
            .where('away_team_id', '=', placeholder)
            .where('id', 'not in', [own, other])
            .execute()
          expect(published).deep.equals({
            home_team_id: asked,
            status: 'scheduled',
            division_id: cup
          })
          await answersTo(cup)
        })

        it('stays for the replacement sent again', async () => {
          const id = await replaced()
          const again = await post(
            `/game-requests/${id}/resend`,
            { idempotencyKey: `placeholder-resend-${++key}` },
            102
          )
          expect(again.status, JSON.stringify(again.body)).equals(201)
          expect(await requestStatus(id)).equals('cancelled')
          await answersTo(cup)
          await post(`/game-requests/${again.body.id}/withdraw`, {}, 102)
          expect(await requestStatus(again.body.id)).equals('cancelled')
          await answersTo(f.divisionA)
        })

        const expire = async (id: string): Promise<void> => {
          await f.h.db
            .updateTable('group_requests')
            .set({
              sent_at: new Date('2020-01-01T00:00:00Z'),
              expires_at: new Date('2020-01-08T00:00:00Z')
            })
            .where('id', '=', id)
            .execute()
        }
        /** Every way the replacement ends without a game. */
        const endings: Record<
          string,
          { end: (id: string) => Promise<unknown>; status: string }
        > = {
          'is declined': {
            end: async id =>
              await post(`/game-requests/${id}/decline`, {}, 103),
            status: 'declined'
          },
          'is withdrawn': {
            end: async id =>
              await post(`/game-requests/${id}/withdraw`, {}, 102),
            status: 'cancelled'
          },
          'is answered once it has expired': {
            end: async id => {
              await expire(id)
              // Nothing is written as its time runs out.
              await keptBy(placeholder, cup)
              await accept(id, 103)
            },
            status: 'expired'
          },
          'has expired, at the next settling': {
            end: async id => {
              await expire(id)
              await settle()
            },
            status: 'pending'
          },
          'is cleared by the Auto-Scheduler': {
            end: async () => {
              const clear = async (token?: string): Promise<ClearReview> =>
                await clearSchedule(
                  f.h.db,
                  actor(101),
                  f.leagueA,
                  {
                    divisionIds: [cup],
                    from: '2027-04-14',
                    until: '2027-04-14',
                    games: true,
                    practices: false
                  },
                  token,
                  f.clock
                )
              await clear((await clear()).reviewToken)
            },
            status: 'superseded'
          },
          'is closed by a merge of the team it asks': {
            end: async () =>
              await mergeTeams(f.h.db, {
                fromTeamId: asked,
                intoTeamId: await opponent(),
                apply: true
              }),
            status: 'superseded'
          }
        }
        for (const [how, { end, status }] of Object.entries(endings))
          it(`follows its own game once the replacement ${how}`, async () => {
            const id = await replaced()
            await end(id)
            expect(await requestStatus(id)).equals(status)
            await answersTo(f.divisionA)
            await settle()
            await keptBy(placeholder, f.divisionA)
          })

        /** Every way a waiting change of a game that is to have it ends. */
        const changes: Record<string, (gameId: string) => Promise<unknown>> = {
          'is first scored': fill,
          'moves to another division': move,
          'is withdrawn from': async gameId =>
            await post(`/games/${gameId}/withdrawals`, { teamId: f.teamA }, 103)
        }
        for (const [how, end] of Object.entries(changes))
          it(`is held by a change that names it for an open side, until that game ${how}`, async () => {
            await move(own)
            const third = await game(15, null)
            const waiting = await change(third, { awayTeamId: placeholder })
            expect(waiting.status).equals('pending')
            await cancelOther()
            await answersTo(cup)
            await end(third)
            expect(await requestStatus(waiting.id)).not.equals('pending')
            await answersTo(f.divisionA)
          })

        it('is held by a change of a third division’s game until it is accepted', async () => {
          await move(own)
          const third = await game(15, null, f.playoffs)
          const waiting = await change(third, { awayTeamId: placeholder })
          expect(waiting.status).equals('pending')
          await cancelOther()
          await answersTo(cup)
          await accepted(waiting.id, 102)
          await answersTo(f.divisionA)
        })

        it('is not held by a change of a game an imported schedule cancels', async () => {
          await move(own)
          const waiting = await change(other, {
            startAt: '2027-04-14T20:00:00.000Z'
          })
          expect(waiting.status).equals('pending')
          await importOther({ status: 'cancelled' })
          expect(await requestStatus(waiting.id)).equals('superseded')
          await answersTo(f.divisionA)
        })

        it('leaves with a change of its own game that its old keeper sent, which is closed', async () => {
          await move(own)
          const waiting = await change(
            own,
            { startAt: '2027-04-13T21:00:00.000Z' },
            102,
            placeholder
          )
          expect(waiting.status).equals('pending')
          // While another game holds it there, the change stays open.
          await settle()
          await keptBy(placeholder, cup)
          expect(await requestStatus(waiting.id)).equals('pending')
          await cancelOther()
          await keptBy(placeholder, f.divisionA)
          expect(await requestStatus(waiting.id)).equals('superseded')
          expect((await accept(waiting.id, 103)).body.status).equals(
            'superseded'
          )
          await answersTo(f.divisionA)
        })
      })

      it('tells every game it has still to finish that it moved, and those watching one its plays', async () => {
        await move(own)
        const third = await game(15, placeholder, f.playoffs)
        const over = await game(16, placeholder, f.playoffs)
        await f.h.db
          .updateTable('games')
          .set({ status: 'final' })
          .where('id', '=', over)
          .execute()
        await f.h.db
          .updateTable('games')
          .set({ status: 'inProgress' })
          .where('id', '=', own)
          .execute()
        const [{ name }] = (
          await sql<{
            name: string
          }>`select current_database() as name`.execute(f.h.db)
        ).rows
        const client = new Client({
          connectionString: testDatabaseUrlOf(name)
        })
        await client.connect()
        try {
          const heard: string[] = []
          client.on('notification', message => {
            const told = JSON.parse(message.payload ?? '{}')
            heard.push(`${told.kind} ${told.game}`)
          })
          await client.query('listen game_changes')
          await cancelOther()
          await keptBy(placeholder, f.divisionA)
          const deadline = Date.now() + 5000
          while (!heard.includes(`playEdits ${own}`) && Date.now() < deadline)
            await new Promise(resolve => setTimeout(resolve, 20))
          expect(heard).to.include.members([
            `game ${own}`,
            `game ${third}`,
            `playEdits ${own}`
          ])
          expect(heard).not.include(`playEdits ${third}`)
          expect(heard.filter(each => each.endsWith(over))).deep.equals([])
        } finally {
          await client.end()
        }
      })

      it('follows its own game even once that game has another team', async () => {
        await cancelOther()
        await f.h.db
          .updateTable('games')
          .set({ away_team_id: await opponent() })
          .where('id', '=', own)
          .execute()
        await move(own)
        await keptBy(placeholder, f.divisionA)
      })

      describe('while a change of a game of two ordinary teams waits', () => {
        let waiting: string
        beforeEach(async () => {
          const host = await opponent()
          await f.h.db
            .updateTable('teams')
            .set({ custodian_type: 'division', custodian_id: cup })
            .where('id', '=', host)
            .execute()
          await f.h.db
            .updateTable('games')
            .set({ away_team_id: host })
            .where('id', '=', other)
            .execute()
          const sent = await change(other, {
            startAt: '2027-04-14T20:00:00.000Z'
          })
          expect(sent.status).equals('pending')
          waiting = sent.id
        })

        it('closes it as an imported schedule gives the game another opponent', async () => {
          await importOther({ opponent: { name: 'Demo Meteors' } })
          expect(await statusOf(other)).equals('scheduled')
          expect(await requestStatus(waiting)).equals('superseded')
          expect((await accept(waiting, 102)).body.status).equals('superseded')
        })

        it('keeps it as an imported schedule changes neither the game’s state nor its opponent', async () => {
          await importOther({
            opponent: { name: 'Demo Opponent' },
            fenceDistanceFt: 210
          })
          expect(await requestStatus(waiting)).equals('pending')
          await accepted(waiting, 102)
        })
      })
    })
  })

  it('answers no statistics and an empty line score, naming the open side TBD, as for any unscored game', async () => {
    const named = makeId('game')
    await f.h.db
      .insertInto('games')
      .values({
        id: named,
        home_team_id: f.teamA,
        away_team_id: f.teamB,
        division_id: f.divisionA,
        start_at: new Date('2027-04-12T18:00:00Z'),
        timezone: 'America/Los_Angeles'
      })
      .execute()
    const away = await gameTeamName(f.teamB)
    for (const [gameId, teams] of [
      [named, { away, home: 'Demo Hawks' }],
      [openAway, { away: OPEN_SIDE_NAME, home: 'Demo Hawks' }],
      [bothOpen, { away: OPEN_SIDE_NAME, home: OPEN_SIDE_NAME }]
    ] as const) {
      const line = await playbackLine(f.h.db, gameId, {})
      expect(line).deep.include({ teams, steps: [] })
      expect(line.version).a('string')
      expect(await get(`/games/${gameId}/box-score?view=line`)).deep.include({
        teams,
        steps: []
      })
      const read = await gameStatistics(f.h.db, gameId)
      expect(read).deep.include({ initial: null, boxes: [] })
      expect(read.source).deep.include({ plays: [], currentPlay: null })
      expect(read.line).deep.include({ teams, steps: [] })
      expect(await get(`/games/${gameId}/box-score`)).deep.include({
        batting: [],
        pitching: []
      })
    }
    await f.h.db.deleteFrom('games').where('id', '=', named).execute()
  })

  it('lists both on the event list and the division schedule', async () => {
    const events = await get(`/events?division=${f.divisionA}`)
    expect(rowOf(events, openAway)).deep.include({
      awayTeamId: '',
      awayTeamName: OPEN_SIDE_NAME
    })
    expect(rowOf(events, bothOpen)).deep.include({
      homeTeamId: '',
      homeTeamName: OPEN_SIDE_NAME,
      homeTeamExternal: true,
      awayTeamId: '',
      awayTeamName: OPEN_SIDE_NAME
    })
    const division = await publicGames(
      f.h.db,
      { kind: 'division', id: f.divisionA },
      actor(101)
    )
    expect(rowOf(division, bothOpen)).deep.include({
      homeTeam: { id: '', name: OPEN_SIDE_NAME },
      awayTeam: { id: '', name: OPEN_SIDE_NAME },
      homeTeamExternal: true,
      awayTeamExternal: true
    })
    expect(rowOf(division, openAway)).deep.include({
      homeTeam: { id: f.teamA, name: 'Demo Hawks' },
      awayTeam: { id: '', name: OPEN_SIDE_NAME }
    })
  })

  it("answers the game's page and event page with TBD and no team", async () => {
    const game = await get(`/games/${openAway}`)
    expect(game).deep.include({
      homeTeamId: f.teamA,
      homeTeamName: 'Demo Hawks',
      awayTeamId: '',
      awayTeamName: OPEN_SIDE_NAME,
      awayRecord: null,
      awayLogoUrl: null,
      nonMemberView: false,
      canScore: true
    })
    expect(game.assignedRoles.away).deep.equals([])
    expect(game.coachSides).deep.equals(['home'])
    // 101 administers the division, so he may start scoring a game of it
    // whose teams are both TBD (`mayScoreOpenSide`), and is offered Score.
    const both = await get(`/games/${bothOpen}`)
    expect(both).deep.include({
      homeTeamId: '',
      awayTeamId: '',
      homeTeamName: OPEN_SIDE_NAME,
      awayTeamName: OPEN_SIDE_NAME,
      canScore: true,
      canDj: false
    })
    expect(both.coachSides).deep.equals([])
    expect(both.assignedRoles).deep.equals({ away: [], home: [] })

    const info = await get(`/events/${openAway}/info`)
    expect(info).deep.include({
      teamId: f.teamA,
      teamName: 'Demo Hawks',
      canManage: true
    })
    expect(info.attendanceTeams.map((team: any) => team.id)).deep.equals([
      f.teamA
    ])
    const bothInfo = await get(`/events/${bothOpen}/info`)
    expect(bothInfo).deep.include({
      teamId: '',
      teamName: OPEN_SIDE_NAME,
      // Its division's administrator schedules it.
      canManage: true,
      attendanceTeams: []
    })
  })

  it('takes a reply to a game with one side open, and refuses one to a game with both open', async () => {
    const reply = async (gameId: string, user: number): Promise<Response> =>
      await f.h.request(
        'PUT',
        `/events/${gameId}/rsvps/${userIdOfGumbo(user)}`,
        { response: 'yes' },
        user
      )
    // 104 plays for the Hawks; 101 administers them and their division.
    for (const user of [104, 101]) {
      const taken = await reply(openAway, user)
      expect(taken.ok, `${user}: ${await taken.text()}`).equals(true)
    }
    const refused = await reply(bothOpen, 101)
    const text = await refused.text()
    expect(refused.status, text).equals(403)
    expect(text).includes('RSVP requires explicit team membership')
    expect(
      await f.h.db
        .selectFrom('game_rsvps')
        .select('event_id')
        .where('event_id', 'in', [openAway, bothOpen])
        .execute()
    ).deep.equals([{ event_id: openAway }, { event_id: openAway }])
  })

  it("names the open side on follows, GraphQL, the umpire schedule and the director's games", async () => {
    const follows = await get(`/teams/${f.teamA}/schedule`)
    expect(follows.find((row: any) => row.gameId === openAway)).deep.include({
      homeTeam: { id: f.teamA, name: 'Demo Hawks' },
      awayTeam: { id: '', name: OPEN_SIDE_NAME }
    })

    const graph = await f.h.request(
      'POST',
      '/graphql',
      {
        query: `query ($game: ID!, $both: ID!) {
          game(id: $game) { id homeTeam { id name } awayTeam { id name } }
          both: game(id: $both) { id homeTeam { id } awayTeam { id } }
        }`,
        variables: { game: openAway, both: bothOpen }
      },
      101
    )
    const answer = await graph.json()
    expect(answer.errors).equals(undefined)
    expect(answer.data.game).deep.equals({
      id: openAway,
      homeTeam: { id: f.teamA, name: 'Demo Hawks' },
      awayTeam: null
    })
    expect(answer.data.both).deep.equals({
      id: bothOpen,
      homeTeam: null,
      awayTeam: null
    })

    const umpires = await umpireSchedule(
      f.h.db,
      actor(101),
      f.leagueA,
      'league',
      {}
    )
    const umpired = umpires.games.find(game => game.id === openAway)
    expect(umpired).deep.include({
      home: 'Demo Hawks',
      away: OPEN_SIDE_NAME,
      homeTeamId: f.teamA,
      awayTeamId: ''
    })
    expect(umpires.games.find(game => game.id === bothOpen)).deep.include({
      home: OPEN_SIDE_NAME,
      away: OPEN_SIDE_NAME,
      homeTeamId: '',
      awayTeamId: ''
    })

    const film = await get('/events?scope=film')
    expect(rowOf(film, openAway)).deep.include({
      awayTeamId: '',
      awayTeamName: OPEN_SIDE_NAME
    })
    const scopes = await adminScopes(f.h.db, userIdOfGumbo(105), true)
    const run = await runGamesQuery(f.h.db, scopes)!
      .where('games.id', 'in', [openAway, bothOpen])
      .orderBy('games.start_at')
      .execute()
    expect(
      run.map(row => [row.homeTeamName, row.awayTeamName, row.awayTeamId])
    ).deep.equals([
      ['Demo Hawks', OPEN_SIDE_NAME, ''],
      [OPEN_SIDE_NAME, OPEN_SIDE_NAME, '']
    ])
    const hawks = await adminScopes(f.h.db, userIdOfGumbo(101), false)
    expect(mayRunGame(hawks, { homeTeamId: f.teamA, awayTeamId: null })).equals(
      true
    )
    expect(mayRunGame(hawks, { homeTeamId: null, awayTeamId: null })).equals(
      false
    )
  })

  it("lets the named team's people and the division's see it, and nobody else", async () => {
    const sees = async (user: number, game: string): Promise<boolean> => {
      const row = await f.h.db
        .selectFrom('games')
        .select([
          'home_team_id as homeTeamId',
          'away_team_id as awayTeamId',
          'division_id as divisionId'
        ])
        .where('id', '=', game)
        .executeTakeFirstOrThrow()
      return canSeeGame(
        await visibleScopes(f.h.db, userIdOfGumbo(user), false),
        row
      )
    }
    // 101 administers the Hawks and their division; 104 plays for the Hawks;
    // 102 and 103 have nothing to do with either.
    expect(await sees(101, openAway)).equals(true)
    expect(await sees(104, openAway)).equals(true)
    expect(await sees(102, openAway)).equals(false)
    expect(await sees(103, openAway)).equals(false)
    expect(await sees(101, bothOpen)).equals(true)
    expect(await sees(102, bothOpen)).equals(false)
    expect(await sees(103, bothOpen)).equals(false)
    expect((await get(`/games/${openAway}`, 102)).nonMemberView).equals(true)
  })

  it('tells the offline set of the named teams only', async () => {
    const [{ name }] = (
      await sql<{ name: string }>`select current_database() as name`.execute(
        f.h.db
      )
    ).rows
    const client = new Client({ connectionString: testDatabaseUrlOf(name) })
    await client.connect()
    try {
      const heard: unknown[] = []
      client.on('notification', message => {
        const payload = JSON.parse(message.payload ?? '{}')
        if (payload.t === 'offlineSet') heard.push(payload.g)
      })
      await client.query('listen user_notices')
      const id = makeId('game')
      await f.h.db
        .insertInto('games')
        .values({
          id,
          home_team_id: null,
          away_team_id: f.teamA,
          division_id: f.divisionA,
          start_at: new Date('2027-04-12T18:00:00Z')
        })
        .execute()
      await f.h.db
        .updateTable('games')
        .set({ away_team_id: null })
        .where('id', '=', id)
        .execute()
      await f.h.db.deleteFrom('games').where('id', '=', id).execute()
      const deadline = Date.now() + 5000
      while (heard.length < 3 && Date.now() < deadline)
        await new Promise(resolve => setTimeout(resolve, 20))
      expect(heard).deep.equals([[f.teamA], [f.teamA], []])
    } finally {
      await client.end()
    }
  })

  it('makes an open side no team of a division, of a record or of a crossover', async () => {
    const other = makeId('division')
    await f.h.db
      .insertInto('divisions')
      .values({
        id: other,
        league_id: f.leagueA,
        name: 'Demo B',
        year: 2027,
        starts_on: '2027-03-01',
        ends_on: '2027-05-31'
      })
      .execute()
    const finals = [makeId('game'), makeId('game')]
    // Rows no route makes: a crossover names both its teams, and a game is
    // final only once its sides are filled. Every read still has its answer.
    await f.h.db
      .insertInto('games')
      .values(
        [null, other].map((cross, i) => ({
          id: finals[i],
          home_team_id: i === 0 ? null : f.teamA,
          away_team_id: null,
          division_id: f.divisionA,
          cross_division_id: cross,
          counts_in_both: cross != null,
          status: 'final' as const,
          home_score: 3,
          away_score: 1,
          start_at: new Date('2027-04-15T18:00:00Z')
        }))
      )
      .execute()
    const [first] = (await divisionParticipants(f.h.db, f.divisionA)).teams
    expect(first).not.equals(undefined)
    for (const id of [f.divisionA, other]) {
      const { teams } = await divisionParticipants(f.h.db, id)
      expect(teams.every(team => team.id !== '' && team.name !== '')).equals(
        true
      )
      expect(
        (await divisionParticipantCounts(f.h.db, [id])).get(id) ?? 0
      ).equals(teams.length)
    }
    expect((await divisionParticipants(f.h.db, other)).teams).deep.equals([])
    const records = await teamRecords(f.h.db)
    expect(records.map(row => row.teamId)).not.includes(null)
    expect(
      records.find(
        row => row.teamId === f.teamA && row.divisionId === f.divisionA
      )
    ).deep.include({ w: 1, l: 0, t: 0 })
    // The open side of either counts where the game is filed.
    for (const id of finals)
      expect(
        await gameTeamDivisions(
          f.h.db,
          await f.h.db
            .selectFrom('games')
            .selectAll()
            .where('id', '=', id)
            .executeTakeFirstOrThrow()
        )
      ).deep.equals({ home: f.divisionA, away: f.divisionA })
    await f.h.db.deleteFrom('games').where('id', 'in', finals).execute()
    await f.h.db.deleteFrom('divisions').where('id', '=', other).execute()
  })

  it('keeps a held open side open when the schedule importer matches the game', async () => {
    await f.h.db
      .insertInto('external_ids')
      .values({
        id: makeId('externalId'),
        entity_type: 'game',
        entity_id: openAway,
        system: 'otherLeague',
        kind: 'game',
        external_id: 'open-away-1'
      })
      .execute()
    const response = await f.h.request(
      'POST',
      `/teams/${f.teamA}/games`,
      {
        games: [
          {
            opponent: { name: 'Demo Dunlins' },
            side: 'away',
            divisionId: f.divisionA,
            startAt: '2027-04-10T19:00:00Z',
            externalId: {
              system: 'otherLeague',
              kind: 'game',
              id: 'open-away-1'
            }
          }
        ]
      },
      101
    )
    const body = await response.json()
    expect(response.status, JSON.stringify(body)).equals(200)
    expect(body.results[0]).deep.include({ gameId: openAway })
    const game = await f.h.db
      .selectFrom('games')
      .select(['home_team_id', 'away_team_id', 'start_at'])
      .where('id', '=', openAway)
      .executeTakeFirstOrThrow()
    // The time is the row's; the sides are as they were.
    expect(game).deep.equals({
      home_team_id: f.teamA,
      away_team_id: null,
      start_at: new Date('2027-04-10T19:00:00Z')
    })
    expect(
      await f.h.db
        .selectFrom('teams')
        .select('id')
        .where('name', '=', 'Demo Dunlins')
        .execute()
    ).deep.equals([])
  })

  it('moves the named team in a merge and leaves the open side open', async () => {
    const from = makeId('team')
    const into = makeId('team')
    await f.h.db
      .insertInto('teams')
      .values([
        { id: from, name: 'Demo Merged Away' },
        { id: into, name: 'Demo Kept' }
      ])
      .execute()
    const games = [makeId('game'), makeId('game')]
    // Two games at one minute against an open side are two fixtures.
    await f.h.db
      .insertInto('games')
      .values(
        games.map(id => ({
          id,
          home_team_id: from,
          away_team_id: null,
          start_at: new Date('2027-04-13T18:00:00Z')
        }))
      )
      .execute()
    // The kept team has an administrator, as a merge requires.
    await f.h.db
      .insertInto('scope_roles')
      .values({
        id: makeId('scopeRole'),
        user_id: userIdOfGumbo(101),
        scope_type: 'team',
        scope_id: into,
        role: 'admin',
        granted_by: userIdOfGumbo(101)
      })
      .execute()
    const report = await mergeTeams(f.h.db, {
      fromTeamId: from,
      intoTeamId: into,
      apply: true
    })
    expect(report.fixtures).deep.equals([])
    const rows = await f.h.db
      .selectFrom('games')
      .select(['home_team_id', 'away_team_id'])
      .where('id', 'in', games)
      .execute()
    expect(rows).deep.equals([
      { home_team_id: into, away_team_id: null },
      { home_team_id: into, away_team_id: null }
    ])
  })

  it("finds no duplicate team in a game's open side", async () => {
    // The development merge tool reads named sides only: an open side is no
    // team that could be another's twin.
    const candidates = await findCandidates(f.h.db)
    expect(
      candidates.some(
        candidate =>
          candidate.externalId === '' ||
          candidate.fullId === '' ||
          candidate.externalName === OPEN_SIDE_NAME
      )
    ).equals(false)
  })

  it('answers event info for a division-only viewer of a home-TBD game, naming the open side TBD', async () => {
    // A team page's game played away: the home side open, the away side a
    // team outside the division's links. 103 is a member of the division only,
    // so sees the game through it and no team of it.
    const away = makeId('team')
    await f.h.db
      .insertInto('teams')
      .values({ id: away, name: 'Demo Visitors' })
      .execute()
    const openHome = makeId('game')
    await f.h.db
      .insertInto('games')
      .values({
        id: openHome,
        home_team_id: null,
        away_team_id: away,
        division_id: f.divisionA,
        start_at: new Date('2027-04-14T18:00:00Z'),
        end_at: new Date('2027-04-14T20:00:00Z'),
        timezone: 'America/Los_Angeles',
        venue: 'Demo Field'
      })
      .execute()
    await f.h.db
      .insertInto('division_members')
      .values({
        id: makeId('divisionMember'),
        user_id: userIdOfGumbo(103),
        division_id: f.divisionA
      })
      .execute()
    const scopes = await visibleScopes(f.h.db, userIdOfGumbo(103), false)
    expect(scopes.teamIds.has(away)).equals(false)
    expect(scopes.divisionIds.has(f.divisionA)).equals(true)

    const game = await get(`/games/${openHome}`, 103)
    expect(game).deep.include({
      homeTeamId: '',
      homeTeamName: OPEN_SIDE_NAME,
      awayTeamId: away,
      awayTeamName: 'Demo Visitors'
    })
    // Event info answers, where it threw on the open side's '' before: the
    // named side stands for the game, as the home team did, and the viewer
    // is offered no team to attend for. The open side is TBD on the game.
    const info = await get(`/events/${openHome}/info`, 103)
    expect(info).deep.include({
      teamId: away,
      teamName: 'Demo Visitors',
      attendanceTeams: []
    })
  })

  it("warns the named team's staff of a clash on its field, naming the open side TBD", async () => {
    await f.h.db
      .insertInto('venues')
      .values({
        id: 'ven_open_side',
        google_place_id: 'place-open-side',
        name: 'Example Park',
        address: '1 Example Way, Demo City',
        latitude: 40.02,
        longitude: -75.22,
        timezone: 'UTC'
      })
      .execute()
    await f.h.db
      .insertInto('venue_fields')
      .values({
        id: 'fld_open_side',
        venue_id: 'ven_open_side',
        name: 'Field 1',
        sizes: ['50/70']
      })
      .execute()
    const games = [makeId('game'), makeId('game')]
    await f.h.db
      .insertInto('games')
      .values(
        [f.teamA, null].map((home, i) => ({
          id: games[i],
          home_team_id: home,
          away_team_id: null,
          division_id: f.divisionA,
          start_at: new Date('2027-05-20T18:00:00Z'),
          end_at: new Date('2027-05-20T20:00:00Z'),
          timezone: 'UTC',
          field_id: 'fld_open_side',
          field_size: '50/70'
        }))
      )
      .execute()
    await f.h.db.transaction().execute(async trx => {
      await refreshFieldWarnings(trx, ['fld_open_side'], f.clock)
    })
    const warned = await f.h.db
      .selectFrom('game_field_warnings')
      .select(['game_id', 'kind'])
      .where('game_id', 'in', games)
      .execute()
    expect(warned).to.have.deep.members(
      games.map(id => ({ game_id: id, kind: 'conflict' }))
    )
    const told = await f.h.db
      .selectFrom('notification_events')
      .select(['metadata', 'recorded_recipients'])
      .where('source_type', '=', 'fieldWarning')
      .execute()
    const heard = (title: string): string[] =>
      told.find(row => (row.metadata as { title: string }).title === title)
        ?.recorded_recipients ?? []
    expect(heard(`Field warning: ${OPEN_SIDE_NAME} at Demo Hawks`)).includes(
      userIdOfGumbo(101)
    )
    // With no team to tell, its division's administrators hear it.
    expect(
      heard(`Field warning: ${OPEN_SIDE_NAME} at ${OPEN_SIDE_NAME}`)
    ).includes(userIdOfGumbo(101))
    await f.h.db.deleteFrom('games').where('id', 'in', games).execute()
  })

  it("counts the game for its named team in the division's schedule summary, and clears it", async () => {
    const id = makeId('game')
    await f.h.db
      .insertInto('games')
      .values({
        id,
        home_team_id: null,
        away_team_id: f.teamA,
        division_id: f.divisionA,
        start_at: new Date('2027-05-25T18:00:00Z'),
        timezone: 'UTC'
      })
      .execute()
    const summary = async (): Promise<string> => {
      await f.h.db
        .deleteFrom('notification_events')
        .where('source_type', '=', 'schedulePublished')
        .execute()
      await sendSchedules(f.h.db, actor(101), f.leagueA, [f.divisionA], f.clock)
      const rows = await f.h.db
        .selectFrom('notification_events')
        .select('metadata')
        .where('source_type', '=', 'schedulePublished')
        .execute()
      const metadata = rows.map(
        row => row.metadata as { teamId: string; description: string }
      )
      // No summary goes to an open side.
      expect(metadata.every(row => (row.teamId ?? '') !== '')).equals(true)
      return metadata.find(row => row.teamId === f.teamA)?.description ?? ''
    }
    const gamesIn = (text: string): number =>
      Number(/: (\d+) games?/.exec(text)?.[1])
    const before = gamesIn(await summary())
    expect(before).gte(1)

    const choice = {
      divisionIds: [f.divisionA],
      from: '2027-05-25',
      until: '2027-05-25',
      games: true,
      practices: false
    }
    const review = await clearSchedule(
      f.h.db,
      actor(101),
      f.leagueA,
      choice,
      undefined,
      f.clock
    )
    expect(review.games).deep.equals({ cleared: 1, kept: 0 })
    await clearSchedule(
      f.h.db,
      actor(101),
      f.leagueA,
      choice,
      review.reviewToken,
      f.clock
    )
    const cleared = await f.h.db
      .selectFrom('games')
      .select(['status', 'cancellation_reason', 'home_team_id'])
      .where('id', '=', id)
      .executeTakeFirstOrThrow()
    expect(cleared).deep.equals({
      status: 'cancelled',
      cancellation_reason: 'cleared',
      home_team_id: null
    })
    // Only the named team is owed its next summary.
    expect(
      await f.h.db
        .selectFrom('pending_schedule_summary_teams')
        .select('team_id')
        .where('division_id', '=', f.divisionA)
        .execute()
    ).deep.equals([{ team_id: f.teamA }])
    expect(gamesIn(await summary())).equals(before - 1)
  })
})
