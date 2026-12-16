import { expect } from 'chai'
import { Kysely, PostgresDialect, sql } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import {
  asGameRulesForGame,
  rulesForGame
} from '../../common/gameRules/forGame'
import { PRESETS } from '../../common/gameRules/presets'
import { makeId } from '../../common/ids'
import type { PlayerAddTerms } from '../../common/notifications'
import {
  placeholderSuffix,
  placeholderTeamName
} from '../../common/placeholderNames'
import {
  DEFAULT_PLAYING_TIME_RULES,
  type PlayingTimeRules
} from '../../common/playingTimeRules'
import { userIdOfGumbo } from '../../common/userId'
import { migrations } from '../../migrate/migrations'
import { migrateUp } from '../../migrate/runner'
import { testDatabaseUrl } from '../../migrate/testDatabase'
import { mintUserId } from '../../test/historicalUserIds'
import { insertFixtureUsers } from '../../test/insertFixtureUsers'
import { listenScreenScopes } from '../../test/screenScopeNotices'
import { openAdds } from '../access'
import type { Database } from '../db/database'
import { attachInt8Parser } from '../db/int8'
import { replaceGameEvents } from '../events/eventWrite'
import { rejoinedSince, supersededPlayerAdd } from '../groups/noticePolicy'
import type { StoredRequest } from '../groups/requests'
import { teamRecords } from '../stats/records'
/**
 * The real shape of the problem, in miniature.
 *
 * One fixture, written down twice by two clubs who disagreed about which of
 * them was at home. The club that kept score has the plays and no video; the
 * club that filmed it has the video and nothing else. That is not a contrived
 * case — it is the QPLL playoffs, where every team entered its opponent by
 * hand as a new team.
 */
import { ensureGumboId, insertUser } from '../users/insertUser'
import { mergeTeams } from './mergeTeams'

const adminUrl = testDatabaseUrl
const scratchName = `teamstation_mergeteams_${Date.now()}`
const scratchUrl = adminUrl.replace(/\/[^/]*$/, `/${scratchName}`)

describe('merging two rows that are one team', function () {
  this.timeout(60000)

  let admin: Pool | undefined
  let pool: Pool | undefined
  let db: Kysely<Database> | undefined

  const hawks = makeId('team')
  const houser = makeId('team')
  const widows = makeId('team')
  const scoredGame = makeId('game')
  const filmedGame = makeId('game')
  const videoId = makeId('video')
  const startAt = new Date('2026-05-20T23:45:00.000Z')

  before(async function () {
    attachInt8Parser()
    admin = new Pool({ connectionString: adminUrl })
    try {
      await admin.query('select 1')
    } catch {
      await admin.end()
      admin = undefined
      this.skip()
      return
    }
    await admin.query(`create database ${scratchName}`)
    pool = new Pool({ connectionString: scratchUrl })
    await migrateUp(pool, migrations)
    db = new Kysely<Database>({ dialect: new PostgresDialect({ pool }) })

    await db
      .insertInto('teams')
      .values([
        { id: hawks, name: 'Alta Hawks', kind: 'full' },
        { id: houser, name: 'NP5 Maddux', kind: 'external' },
        { id: widows, name: 'Bay Widows', kind: 'full' }
      ])
      .execute()

    // Scored by the Widows' club: they were away, Houser — really the Hawks —
    // were at home. 14-4, with plays.
    await db
      .insertInto('games')
      .values({
        id: scoredGame,
        home_team_id: houser,
        away_team_id: widows,
        start_at: startAt,
        status: 'final',
        home_score: 4,
        away_score: 14
      })
      .execute()
    await db
      .insertInto('events')
      .values(
        [0, 1, 2].map(index => ({
          id: makeId('event'),
          gameId: scoredGame,
          battingTeamId: widows,
          source: 'external' as const,
          gumbo: {
            about: { atBatIndex: index },
            result: { eventType: 'single', awayScore: 14, homeScore: 4 }
          }
        }))
      )
      .execute()

    // The Hawks' own record of the same fixture: sides the other way round,
    // never scored, but it is the one with the video on it.
    await db
      .insertInto('games')
      .values({
        id: filmedGame,
        home_team_id: widows,
        away_team_id: hawks,
        start_at: startAt,
        status: 'scheduled'
      })
      .execute()
    // The filmed record was linked to a registry field and warned about it.
    await db
      .insertInto('venues')
      .values({
        id: 'ven_merge',
        google_place_id: 'place-merge',
        name: 'Demo Park',
        latitude: 40,
        longitude: -75,
        timezone: 'America/New_York'
      })
      .execute()
    await db
      .insertInto('venue_fields')
      .values({
        id: 'fld_merge',
        venue_id: 'ven_merge',
        name: 'Field 1',
        sizes: ['50/70']
      })
      .execute()
    await db
      .updateTable('games')
      .set({ field_id: 'fld_merge', field_size: '50/70' })
      .where('id', '=', filmedGame)
      .execute()
    await db
      .insertInto('game_field_warnings')
      .values({ game_id: filmedGame, kind: 'outsideAvailability' })
      .execute()
    // And the Auto-Scheduler had published it.
    const planner = mintUserId(() => false)
    await insertFixtureUsers(db, {
      id: userIdOfGumbo(planner.userId),
      legacyId: planner.legacyId,
      display_name: 'Demo Planner',
      created_at: new Date(),
      updated_at: new Date()
    })
    await db
      .insertInto('leagues')
      .values({
        id: 'lea_merge',
        name: 'Demo League',
        created_at: new Date(),
        updated_at: new Date()
      })
      .execute()
    await db
      .insertInto('divisions')
      .values({
        id: 'sea_merge',
        name: 'Demo Division',
        year: 2026,
        starts_on: '2026-03-01',
        ends_on: '2026-05-31',
        created_at: new Date(),
        updated_at: new Date()
      })
      .execute()
    await db
      .insertInto('schedule_previews')
      .values({
        id: 'spv_merge',
        league_id: 'lea_merge',
        created_by: userIdOfGumbo(planner.userId),
        mode: 'full',
        input: '{}'
      })
      .execute()
    await db
      .updateTable('games')
      .set({ schedule_preview_id: 'spv_merge' })
      .where('id', '=', filmedGame)
      .execute()
    await db
      .insertInto('schedule_preview_games')
      .values({
        preview_id: 'spv_merge',
        game_key: 'game-1',
        division_id: 'sea_merge',
        home_team_id: widows,
        away_team_id: hawks,
        game_id: filmedGame
      })
      .execute()
    // Two of its games name the team merged away: one still to reschedule.
    await db
      .insertInto('schedule_preview_games')
      .values([
        {
          preview_id: 'spv_merge',
          game_key: 'game-2',
          division_id: 'sea_merge',
          home_team_id: houser,
          away_team_id: widows
        },
        {
          preview_id: 'spv_merge',
          game_key: 'game-3',
          division_id: 'sea_merge',
          home_team_id: widows,
          away_team_id: houser
        }
      ])
      .execute()
    await db
      .insertInto('videos')
      .values({
        id: videoId,
        game_id: filmedGame,
        kind: 'program',
        title: '2026-05-20 Hawks vs Bay Widows',
        storage: 'peertube',
        status: 'ready'
      })
      .execute()
  })

  after(async function () {
    if (db != null) await db.destroy()
    else if (pool != null) await pool.end()
    if (admin != null) {
      await admin.query(`drop database if exists ${scratchName}`)
      await admin.end()
    }
  })

  it('writes nothing without being asked to', async function () {
    if (db == null) this.skip()
    const report = await mergeTeams(db, {
      fromTeamId: houser,
      intoTeamId: hawks
    })
    expect(report.applied).equals(false)
    expect(report.fixtures.length).equals(1)
    expect(report.fixtures[0].orientationDiffers).equals(true)

    const still = await db
      .selectFrom('games')
      .select('id')
      .where('id', '=', filmedGame)
      .executeTakeFirst()
    expect(still != null, 'the game is still there').equals(true)
  })

  it('keeps the scored game and moves the video onto it', async function () {
    if (db == null) this.skip()
    // A player add of the team that goes, for the game that goes with it.
    const { id: sender } = await db
      .selectFrom('users')
      .select('id')
      .executeTakeFirstOrThrow()
    await db
      .insertInto('group_requests')
      .values({
        id: 'grq_merge_add',
        kind: 'playerAdd',
        sender_id: sender,
        sender_scope_type: 'team',
        sender_scope_id: houser,
        terms: JSON.stringify({
          kind: 'playerAdd',
          mode: 'pool',
          teamId: houser,
          gameId: filmedGame
        }),
        status: 'applied',
        sent_at: new Date(),
        expires_at: new Date(Date.now() + 86400000),
        game_id: filmedGame,
        initiating_team_id: houser
      })
      .execute()
    // A roster add of somebody the team that stays already had.
    await db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: sender,
        team_id: hawks,
        role: 'member',
        is_player: true
      })
      .onConflict(oc =>
        oc.columns(['team_id', 'user_id']).doUpdateSet({ is_player: true })
      )
      .execute()
    await db
      .insertInto('group_requests')
      .values({
        id: 'grq_merge_kept',
        kind: 'playerAdd',
        sender_id: sender,
        sender_scope_type: 'team',
        sender_scope_id: houser,
        terms: JSON.stringify({
          kind: 'playerAdd',
          mode: 'roster',
          teamId: houser,
          userId: sender,
          createdMembership: true
        }),
        status: 'applied',
        sent_at: new Date(),
        expires_at: new Date(Date.now() + 86400000),
        initiating_team_id: houser
      })
      .execute()
    // One of somebody the team that stays has, on a row merged into theirs,
    // as nothing but a coach.
    const survivor = await insertUser(db, {
      display_name: 'Coach Stays',
      password_hash: null,
      login_enabled: false,
      is_admin: false
    })
    const closed = await insertUser(db, {
      display_name: 'Coach Closed',
      password_hash: null,
      login_enabled: false,
      is_admin: false
    })
    await db
      .updateTable('users')
      .set({ merged_into: survivor })
      .where('id', '=', closed)
      .execute()
    await db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: survivor,
        team_id: hawks,
        role: 'owner',
        is_player: false,
        jersey: '9'
      })
      .execute()
    await db
      .insertInto('group_requests')
      .values({
        id: 'grq_merge_coach',
        kind: 'playerAdd',
        sender_id: sender,
        sender_scope_type: 'team',
        sender_scope_id: houser,
        terms: JSON.stringify({
          kind: 'playerAdd',
          mode: 'roster',
          teamId: houser,
          userId: closed,
          createdMembership: true
        }),
        status: 'applied',
        sent_at: new Date(),
        expires_at: new Date(Date.now() + 86400000),
        initiating_team_id: houser
      })
      .execute()
    // The other way: adds by the team that stays of somebody the team that
    // goes had, as a player and as nothing but a coach.
    const addedHere = async (
      id: string,
      name: string,
      leaving: { role: 'member' | 'owner'; isPlayer: boolean }
    ): Promise<string> => {
      const userId = await insertUser(db!, {
        display_name: name,
        password_hash: null,
        login_enabled: false,
        is_admin: false
      })
      const membershipId = makeId('membership')
      await db!
        .insertInto('memberships')
        .values([
          {
            id: membershipId,
            user_id: userId,
            team_id: hawks,
            role: 'member',
            is_player: true
          },
          {
            id: makeId('membership'),
            user_id: userId,
            team_id: houser,
            role: leaving.role,
            is_player: leaving.isPlayer,
            jersey: '4'
          }
        ])
        .execute()
      await db!
        .insertInto('group_requests')
        .values({
          id,
          kind: 'playerAdd',
          sender_id: sender,
          sender_scope_type: 'team',
          sender_scope_id: hawks,
          terms: JSON.stringify({
            kind: 'playerAdd',
            mode: 'roster',
            teamId: hawks,
            userId,
            membershipId,
            createdMembership: true
          }),
          status: 'applied',
          sent_at: new Date(),
          expires_at: new Date(Date.now() + 86400000),
          initiating_team_id: hawks
        })
        .execute()
      return membershipId
    }
    await addedHere('grq_merge_into_player', 'Player Both', {
      role: 'member',
      isPlayer: true
    })
    const staying = await addedHere('grq_merge_into_coach', 'Coach Leaving', {
      role: 'owner',
      isPlayer: false
    })
    // Both teams holding somebody only by an open add: neither row has them
    // for the other's add to give way to.
    const heldByBoth = async (
      into: string,
      from: string,
      name: string,
      fromLater: boolean,
      fromTerms: object = { createdMembership: true }
    ): Promise<void> => {
      await addedHere(into, name, { role: 'member', isPlayer: true })
      const { userId } = await db!
        .selectFrom('group_requests')
        .select(sql<string>`terms->>'userId'`.as('userId'))
        .where('id', '=', into)
        .executeTakeFirstOrThrow()
      const theirs = await db!
        .selectFrom('memberships')
        .select('id')
        .where('user_id', '=', userId)
        .where('team_id', '=', houser)
        .executeTakeFirstOrThrow()
      const sentAt = new Date(Date.now() + (fromLater ? 1000 : -1000))
      await db!
        .insertInto('group_requests')
        .values({
          id: from,
          kind: 'playerAdd',
          sender_id: sender,
          sender_scope_type: 'team',
          sender_scope_id: houser,
          terms: JSON.stringify({
            kind: 'playerAdd',
            mode: 'roster',
            teamId: houser,
            userId,
            membershipId: theirs.id,
            ...fromTerms
          }),
          status: 'applied',
          sent_at: sentAt,
          expires_at: new Date(Date.now() + 86400000),
          initiating_team_id: houser
        })
        .execute()
    }
    await heldByBoth(
      'grq_merge_into_first',
      'grq_merge_from_later',
      'Held By Both',
      true
    )
    await heldByBoth(
      'grq_merge_into_later',
      'grq_merge_from_first',
      'Held By Both Again',
      false
    )
    // One add on a place that predates it: the other add, on the row that
    // stays, must not delete that place by rejecting.
    await heldByBoth(
      'grq_merge_into_new',
      'grq_merge_from_old',
      'Held On An Old Place',
      false,
      { previous: { jersey: '4', positions: [] } }
    )
    // A withdrawal on the game that goes, whose sides are the other way round
    // from the game that stays, for a side already holding that placeholder.
    await db
      .insertInto('group_requests')
      .values({
        id: 'grq_merge_withdrawn',
        kind: 'playerAdd',
        sender_id: sender,
        sender_scope_type: 'team',
        sender_scope_id: houser,
        terms: JSON.stringify({ kind: 'playerAdd', mode: 'pool' }),
        status: 'declined',
        sent_at: new Date(),
        expires_at: new Date(Date.now() + 86400000),
        initiating_team_id: houser
      })
      .execute()
    const carried = await insertUser(db, {
      display_name: 'Carried Across',
      password_hash: null,
      login_enabled: false,
      is_admin: false
    })
    await db
      .insertInto('game_withdrawn_players')
      .values([
        {
          game_id: filmedGame,
          user_id: carried,
          side: 'away',
          request_id: 'grq_merge_withdrawn',
          label: 'Houser Player 1'
        },
        {
          game_id: scoredGame,
          user_id: survivor,
          side: 'home',
          request_id: 'grq_merge_withdrawn',
          label: 'Houser Player 1'
        }
      ])
      .execute()
    // One the team that stays has as a settled player, withdrawn only from
    // the team that goes: their own line in the kept game stays theirs.
    const settled = await insertUser(db, {
      display_name: 'Settled Hawk',
      password_hash: null,
      login_enabled: false,
      is_admin: false
    })
    await db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: settled,
        team_id: hawks,
        role: 'member',
        is_player: true
      })
      .execute()
    await db
      .insertInto('game_withdrawn_players')
      .values({
        game_id: filmedGame,
        user_id: settled,
        side: 'away',
        request_id: 'grq_merge_withdrawn',
        label: 'Houser Player 2'
      })
      .execute()
    const guest = await insertUser(db, {
      display_name: `${placeholderTeamName('Alta Hawks')} ${placeholderSuffix(0)}`,
      password_hash: null,
      login_enabled: false,
      is_admin: false
    })
    await db
      .updateTable('games')
      .set({
        guests: JSON.stringify({
          [hawks]: [await ensureGumboId(db, guest)],
          [widows]: []
        })
      })
      .where('id', '=', scoredGame)
      .execute()
    const notices = await listenScreenScopes(db)
    const mark = notices.mark()
    const report = await mergeTeams(db, {
      fromTeamId: houser,
      intoTeamId: hawks,
      apply: true
    })
    expect(report.applied).equals(true)
    expect(
      await db
        .selectFrom('game_withdrawn_players')
        .select(['game_id', 'user_id'])
        .where('user_id', '=', carried)
        .execute()
    ).deep.equals([{ game_id: scoredGame, user_id: carried }])
    expect(
      await db
        .selectFrom('game_withdrawn_players')
        .select('game_id')
        .where('user_id', '=', settled)
        .execute()
    ).deep.equals([])
    const coach = await db
      .selectFrom('group_requests')
      .select(['status', 'terms'])
      .where('id', '=', 'grq_merge_coach')
      .executeTakeFirstOrThrow()
    expect(coach.status).equals('applied')
    expect(coach.terms).not.has.property('createdMembership')
    expect(coach.terms).has.property('previous').that.includes({ jersey: '9' })
    // The add now stands on the row that stayed.
    expect((coach.terms as { membershipId: string }).membershipId).equals(
      (
        await db
          .selectFrom('memberships')
          .select('id')
          .where('team_id', '=', hawks)
          .where('user_id', '=', survivor)
          .executeTakeFirstOrThrow()
      ).id
    )
    const here = async (
      id: string
    ): Promise<{ status: string; terms: unknown }> =>
      await db!
        .selectFrom('group_requests')
        .select(['status', 'terms'])
        .where('id', '=', id)
        .executeTakeFirstOrThrow()
    expect((await here('grq_merge_into_player')).status).equals('superseded')
    // Both stand, on the row that stays, and exactly the later one answers.
    for (const [later, earlier] of [
      ['grq_merge_from_later', 'grq_merge_into_first'],
      ['grq_merge_into_later', 'grq_merge_from_first']
    ]) {
      const stored = async (id: string): Promise<StoredRequest> =>
        await db!
          .selectFrom('group_requests')
          .selectAll()
          .where('id', '=', id)
          .executeTakeFirstOrThrow()
      const newest = await stored(later)
      const terms = newest.terms as PlayerAddTerms
      expect(newest.status).equals('applied')
      expect((await stored(earlier)).status).equals('applied')
      expect(await supersededPlayerAdd(db, newest)).equals(false)
      expect(await rejoinedSince(db, terms)).equals(false)
      expect(await supersededPlayerAdd(db, await stored(earlier))).equals(true)
      expect(await openAdds(db, hawks)).includes(terms.userId)
    }
    const onOldPlace = await here('grq_merge_into_new')
    expect(onOldPlace.terms).not.has.property('createdMembership')
    expect(onOldPlace.terms)
      .has.property('previous')
      .that.includes({ jersey: '4' })
    // The label its side already holds on the game that stays is not reused.
    const labels = await db
      .selectFrom('game_withdrawn_players')
      .select(['user_id', 'label'])
      .where('game_id', '=', scoredGame)
      .execute()
    expect(new Set(labels.map(row => row.label)).size).equals(labels.length)
    // Nor the name of a guest on that side.
    expect(labels.find(row => row.user_id === carried)?.label).equals(
      `${placeholderTeamName('Alta Hawks')} ${placeholderSuffix(1)}`
    )
    const keptCoach = await here('grq_merge_into_coach')
    expect(keptCoach.status).equals('applied')
    expect(keptCoach.terms).not.has.property('createdMembership')
    expect(keptCoach.terms)
      .has.property('previous')
      .that.includes({ jersey: '4' })
    expect(keptCoach.terms).to.include({ membershipId: staying })
    const add = await db
      .selectFrom('group_requests')
      .select([
        'initiating_team_id',
        'sender_scope_id',
        'game_id',
        'terms',
        'status'
      ])
      .where('id', '=', 'grq_merge_add')
      .executeTakeFirstOrThrow()
    expect(add).to.deep.include({
      // Its game is gone, and its guest with it.
      status: 'superseded',
      initiating_team_id: hawks,
      sender_scope_id: hawks,
      game_id: scoredGame
    })
    expect(add.terms).to.include({ teamId: hawks, gameId: scoredGame })
    expect((add.terms as { teamName: string }).teamName).equals(
      (
        await db
          .selectFrom('teams')
          .select('name')
          .where('id', '=', hawks)
          .executeTakeFirstOrThrow()
      ).name
    )
    // A rejection could only take them off the team they were on.
    expect(
      (
        await db
          .selectFrom('group_requests')
          .select('status')
          .where('id', '=', 'grq_merge_kept')
          .executeTakeFirstOrThrow()
      ).status
    ).equals('superseded')
    // Both teams' screens are told, and the game that moved.
    try {
      for (const ids of [
        { teamId: houser },
        { teamId: hawks },
        { gameId: scoredGame }
      ])
        await notices.named(mark, ids)
    } finally {
      await notices.close()
    }
    expect(report.fixtures[0].keptGameId).equals(scoredGame)
    expect(report.fixtures[0].videosMoved).equals(1)

    const game = await db
      .selectFrom('games')
      .selectAll()
      .where('id', '=', scoredGame)
      .executeTakeFirstOrThrow()

    // The orientation of the record that holds the plays is preserved, so the
    // 59 real events never have to have their scores swapped round.
    expect(game.home_team_id, 'the Hawks were at home').equals(hawks)
    expect(game.away_team_id).equals(widows)
    expect(game.away_score).equals(14)
    expect(game.home_score).equals(4)

    const video = await db
      .selectFrom('videos')
      .select('game_id')
      .where('id', '=', videoId)
      .executeTakeFirstOrThrow()
    expect(video.game_id, 'the video followed').equals(scoredGame)
    // The field went with the fixture, and the retired game's warning with
    // the retired game.
    expect([game.field_id, game.field_size]).deep.equals(['fld_merge', '50/70'])
    // So did its place in the schedule it was published from.
    expect(game.schedule_preview_id).equals('spv_merge')
    expect(
      await db
        .selectFrom('schedule_preview_games')
        .select(['game_key', 'game_id', 'home_team_id', 'away_team_id'])
        .orderBy('game_key')
        .execute()
    ).deep.equals([
      {
        game_key: 'game-1',
        game_id: scoredGame,
        home_team_id: widows,
        away_team_id: hawks
      },
      // The teams it names follow the merge, so the games to reschedule are
      // the kept team's.
      {
        game_key: 'game-2',
        game_id: null,
        home_team_id: hawks,
        away_team_id: widows
      },
      {
        game_key: 'game-3',
        game_id: null,
        home_team_id: widows,
        away_team_id: hawks
      }
    ])
    expect(
      await db.selectFrom('game_field_warnings').select('game_id').execute()
    ).deep.equals([])

    const gone = await db
      .selectFrom('games')
      .select('id')
      .where('id', '=', filmedGame)
      .executeTakeFirst()
    expect(gone == null, 'the emptier row is gone').equals(true)

    const team = await db
      .selectFrom('teams')
      .select('merged_into')
      .where('id', '=', houser)
      .executeTakeFirstOrThrow()
    expect(team.merged_into).equals(hawks)

    const owed = await db
      .selectFrom('game_stats_state')
      .selectAll()
      .where('game_id', '=', scoredGame)
      .executeTakeFirstOrThrow()
    expect(Number(owed.requested_generation)).greaterThan(
      Number(owed.built_generation)
    )
    expect(owed.status).equals('pending')
  })

  it('refuses to merge a team into itself', async function () {
    if (db == null) this.skip()
    let refused = false
    try {
      await mergeTeams(db, { fromTeamId: hawks, intoTeamId: hawks })
    } catch {
      refused = true
    }
    expect(refused).equals(true)
  })

  it('refuses to merge two teams that play each other, and changes nothing', async function () {
    if (db == null) this.skip()
    const from = makeId('team')
    const into = makeId('team')
    const between = makeId('game')
    await db
      .insertInto('teams')
      .values([
        { id: from, name: 'Copy Owls', kind: 'external' },
        { id: into, name: 'Owls', kind: 'full' }
      ])
      .execute()
    await db
      .insertInto('games')
      .values({
        id: between,
        home_team_id: into,
        away_team_id: from,
        start_at: startAt,
        status: 'scheduled',
        guests: { [into]: [], [from]: [] }
      })
      .execute()
    // And a scheduler's proposal still waiting, which would publish another,
    // and one declined, which never will.
    const { created_by: planner } = await db
      .selectFrom('schedule_previews')
      .select('created_by')
      .where('id', '=', 'spv_merge')
      .executeTakeFirstOrThrow()
    const proposal = {
      kind: 'game' as const,
      sender_id: planner,
      sender_scope_type: 'division' as const,
      sender_scope_id: 'sea_merge',
      terms: '{}',
      sent_at: new Date(),
      expires_at: new Date(Date.now() + 86400000)
    }
    await db
      .insertInto('group_requests')
      .values([
        { ...proposal, id: 'grq_owls_waiting', status: 'pending' },
        { ...proposal, id: 'grq_owls_declined', status: 'declined' }
      ])
      .execute()
    await db
      .insertInto('schedule_preview_games')
      .values([
        {
          preview_id: 'spv_merge',
          game_key: 'owls-1',
          division_id: 'sea_merge',
          home_team_id: from,
          away_team_id: into,
          request_id: 'grq_owls_waiting'
        },
        {
          preview_id: 'spv_merge',
          game_key: 'owls-2',
          division_id: 'sea_merge',
          home_team_id: into,
          away_team_id: from,
          request_id: 'grq_owls_declined'
        }
      ])
      .execute()
    for (const apply of [false, true]) {
      let refused: unknown
      try {
        await mergeTeams(db, { fromTeamId: from, intoTeamId: into, apply })
      } catch (error) {
        refused = error
      }
      expect(String(refused), String(apply)).includes(
        `Copy Owls and Owls play each other in ${between}, proposal grq_owls_waiting;`
      )
    }
    await db
      .deleteFrom('schedule_preview_games')
      .where('game_key', 'in', ['owls-1', 'owls-2'])
      .execute()
    expect(
      await db
        .selectFrom('games')
        .select(['home_team_id', 'away_team_id'])
        .where('id', '=', between)
        .executeTakeFirstOrThrow()
    ).deep.equals({ home_team_id: into, away_team_id: from })
    expect(
      (
        await db
          .selectFrom('teams')
          .select('merged_into')
          .where('id', '=', from)
          .executeTakeFirstOrThrow()
      ).merged_into
    ).equals(null)
    // With the game gone and only the declined proposal left, it merges.
    await db.deleteFrom('games').where('id', '=', between).execute()
    await db
      .deleteFrom('group_requests')
      .where('id', '=', 'grq_owls_waiting')
      .execute()
    await db
      .insertInto('schedule_preview_games')
      .values({
        preview_id: 'spv_merge',
        game_key: 'owls-2',
        division_id: 'sea_merge',
        home_team_id: into,
        away_team_id: from,
        request_id: 'grq_owls_declined'
      })
      .execute()
    const report = await mergeTeams(db, { fromTeamId: from, intoTeamId: into })
    expect(report.applied).equals(false)
    await db
      .deleteFrom('schedule_preview_games')
      .where('game_key', '=', 'owls-2')
      .execute()
  })

  it('refuses a merge that would put the survivor in two divisions of one season, and changes nothing', async function () {
    if (db == null) this.skip()
    const from = makeId('team')
    const into = makeId('team')
    const majors = makeId('division')
    const minors = makeId('division')
    await db
      .insertInto('teams')
      .values([
        { id: from, name: 'Copy Larks', kind: 'external' },
        { id: into, name: 'Larks', kind: 'full' }
      ])
      .execute()
    // Two divisions the league's administrators put in one season.
    await db
      .insertInto('divisions')
      .values(
        [majors, minors].map((id, index) => ({
          id,
          name: index === 0 ? 'Demo Majors' : 'Demo Minors',
          league_id: 'lea_merge',
          year: 2026,
          starts_on: '2026-03-01',
          ends_on: '2026-05-31'
        }))
      )
      .execute()
    const season = makeId('season')
    await db
      .insertInto('seasons')
      .values({
        id: season,
        league_id: 'lea_merge',
        name: 'Spring 2026',
        starts_on: '2026-03-01',
        ends_on: '2026-05-31',
        timezone: 'UTC'
      })
      .execute()
    await db
      .updateTable('divisions')
      .set({ season_id: season })
      .where('id', 'in', [majors, minors])
      .execute()
    await db
      .insertInto('division_teams')
      .values([
        { team_id: from, division_id: majors, active: true },
        { team_id: into, division_id: minors, active: true }
      ])
      .execute()
    const rows = async (): Promise<unknown[]> =>
      (
        await db!
          .selectFrom('division_teams')
          .select(['team_id', 'division_id', 'active'])
          .where('team_id', 'in', [from, into])
          .execute()
      ).sort((a, b) =>
        `${a.team_id}:${a.division_id}`.localeCompare(
          `${b.team_id}:${b.division_id}`
        )
      )
    const before = await rows()
    for (const apply of [false, true]) {
      let refused: unknown
      try {
        await mergeTeams(db, { fromTeamId: from, intoTeamId: into, apply })
      } catch (error) {
        refused = error
      }
      expect(refused, String(apply)).property('status', 409)
      expect(refused).property(
        'message',
        'This team already plays in Demo Minors this season'
      )
    }
    expect(await rows()).deep.equals(before)
    expect(
      (
        await db
          .selectFrom('teams')
          .select('merged_into')
          .where('id', '=', from)
          .executeTakeFirstOrThrow()
      ).merged_into
    ).equals(null)
    // Once the survivor has left the other division, they merge, and it
    // plays in the one division.
    await db
      .updateTable('division_teams')
      .set({ active: false })
      .where('team_id', '=', into)
      .execute()
    await mergeTeams(db, { fromTeamId: from, intoTeamId: into, apply: true })
    expect(await rows()).deep.equals(
      [
        { team_id: into, division_id: majors, active: true },
        { team_id: into, division_id: minors, active: false }
      ].sort((a, b) => a.division_id.localeCompare(b.division_id))
    )
  })

  it('keeps the survivor’s own Playing Time Rules, and takes the other team’s when it has none', async function () {
    if (db == null) this.skip()
    const strict: PlayingTimeRules = {
      ...DEFAULT_PLAYING_TIME_RULES,
      defensivePlayingTime: true
    }
    const loose: PlayingTimeRules = {
      ...DEFAULT_PLAYING_TIME_RULES,
      continuousBatting: true
    }
    const rulesOf = async (id: string): Promise<unknown> =>
      (
        await db!
          .selectFrom('teams')
          .select('playing_time_rules')
          .where('id', '=', id)
          .executeTakeFirstOrThrow()
      ).playing_time_rules
    for (const [own, other, kept] of [
      [null, strict, strict],
      [loose, strict, loose],
      [loose, null, loose],
      [null, null, null]
    ] as const) {
      const from = makeId('team')
      const into = makeId('team')
      await db
        .insertInto('teams')
        .values([
          {
            id: from,
            name: 'Copy Cubs',
            kind: 'external',
            playing_time_rules: other == null ? null : JSON.stringify(other)
          },
          {
            id: into,
            name: 'Cubs',
            kind: 'full',
            playing_time_rules: own == null ? null : JSON.stringify(own)
          }
        ])
        .execute()
      await mergeTeams(db, { fromTeamId: from, intoTeamId: into, apply: true })
      expect(await rulesOf(into), JSON.stringify([own, other])).deep.equals(
        kept
      )
    }
  })

  it('gives a survivor without Game Rules the other team’s, whatever its Playing Time Rules, and keeps its own', async function () {
    if (db == null) this.skip()
    const loose: PlayingTimeRules = {
      ...DEFAULT_PLAYING_TIME_RULES,
      continuousBatting: true
    }
    const iprideA = { preset: 'ipride.A' }
    const iprideC = { preset: 'ipride.C' }
    const read = async (
      id: string
    ): Promise<{ playing_time_rules: unknown; game_rules: unknown }> =>
      await db!
        .selectFrom('teams')
        .select(['playing_time_rules', 'game_rules'])
        .where('id', '=', id)
        .executeTakeFirstOrThrow()
    // [own Playing Time Rules, own Game Rules, other's Game Rules, kept Game Rules]
    for (const [ownPlaying, own, other, kept] of [
      [null, null, iprideC, iprideC],
      [loose, null, iprideC, iprideC],
      [loose, iprideA, iprideC, iprideA],
      [null, iprideA, null, iprideA],
      [null, null, null, null]
    ] as const) {
      const from = makeId('team')
      const into = makeId('team')
      await db
        .insertInto('teams')
        .values([
          {
            id: from,
            name: 'Copy Mets',
            kind: 'external',
            game_rules: other == null ? null : JSON.stringify(other)
          },
          {
            id: into,
            name: 'Mets',
            kind: 'full',
            playing_time_rules:
              ownPlaying == null ? null : JSON.stringify(ownPlaying),
            game_rules: own == null ? null : JSON.stringify(own)
          }
        ])
        .execute()
      await mergeTeams(db, { fromTeamId: from, intoTeamId: into, apply: true })
      const label = JSON.stringify([ownPlaying, own, other])
      const survivor = await read(into)
      expect(survivor.game_rules, label).deep.equals(kept)
      expect(survivor.playing_time_rules, label).deep.equals(ownPlaying)
    }
  })

  it('tells the screens of the survivor’s own unlocked games around now when it takes the other team’s Game Rules, and none where it keeps its own', async function () {
    if (db == null) this.skip()
    const hour = 60 * 60 * 1000
    const now = Date.now()
    for (const own of [null, { preset: 'ipride.A' }]) {
      const from = makeId('team')
      const into = makeId('team')
      const rival = makeId('team')
      await db
        .insertInto('teams')
        .values([
          {
            id: from,
            name: 'Copy Cubs',
            kind: 'external',
            game_rules: JSON.stringify({ preset: 'ipride.C' })
          },
          {
            id: into,
            name: 'Cubs',
            kind: 'full',
            game_rules: own == null ? null : JSON.stringify(own)
          },
          { id: rival, name: 'Reds', kind: 'full' }
        ])
        .execute()
      // Its own games: one later today, one locked at its first pitch an
      // hour ago, and one long over.
      const open = makeId('game')
      const locked = makeId('game')
      const over = makeId('game')
      await db
        .insertInto('games')
        .values([
          {
            id: open,
            home_team_id: into,
            away_team_id: rival,
            start_at: new Date(now + hour),
            status: 'scheduled'
          },
          {
            id: locked,
            home_team_id: rival,
            away_team_id: into,
            start_at: new Date(now - hour),
            status: 'inProgress',
            locked_at: new Date(now - hour),
            locked_rules: JSON.stringify({ presetId: 'ipride.A' })
          },
          {
            id: over,
            home_team_id: into,
            away_team_id: rival,
            start_at: new Date(now - 30 * 24 * hour),
            status: 'scheduled'
          }
        ])
        .execute()
      const notices = await listenScreenScopes(db)
      let games: Array<string | undefined> = []
      try {
        const mark = notices.mark()
        await mergeTeams(db, {
          fromTeamId: from,
          intoTeamId: into,
          apply: true
        })
        games = (await notices.since(mark)).map(payload => payload.gameId)
      } finally {
        await notices.close()
      }
      const label = JSON.stringify(own)
      expect(games.includes(open), label).equals(own == null)
      expect(games, label).not.includes(locked)
      expect(games, label).not.includes(over)
    }
  })

  it('moves the team’s game plans to the survivor, keeping the survivor’s where both have one', async function () {
    if (db == null) this.skip()
    const from = makeId('team')
    const into = makeId('team')
    const opponent = makeId('team')
    await db
      .insertInto('teams')
      .values([
        { id: from, name: 'Copy Reds', kind: 'external' },
        { id: into, name: 'Reds', kind: 'full' },
        { id: opponent, name: 'Pirates', kind: 'full' }
      ])
      .execute()
    const game = async (
      home: string,
      away: string,
      at: string,
      scored = false
    ): Promise<string> => {
      const id = makeId('game')
      await db!
        .insertInto('games')
        .values({
          id,
          home_team_id: home,
          away_team_id: away,
          start_at: new Date(at),
          ...(scored ? { home_score: 1, away_score: 2 } : {})
        })
        .execute()
      return id
    }
    const atHome = await game(from, opponent, '2026-06-01T17:00:00Z')
    const away = await game(opponent, from, '2026-06-08T17:00:00Z')
    // One fixture written down by both clubs: the scored record stays.
    const retired = await game(from, opponent, '2026-06-15T17:00:00Z')
    const kept = await game(opponent, into, '2026-06-15T17:00:00Z', true)
    const plan = async (
      gameId: string,
      teamId: string,
      cell: string
    ): Promise<void> => {
      await db!
        .insertInto('game_plans')
        .values({
          game_id: gameId,
          team_id: teamId,
          innings: 1,
          rows: JSON.stringify([
            {
              player: { gumboId: null, fullName: 'Johnny Bench', jersey: '5' },
              cells: [cell]
            }
          ])
        })
        .execute()
    }
    await plan(atHome, from, 'C')
    await plan(atHome, opponent, 'P')
    await plan(away, from, '1B')
    // The survivor's own, left on a game it no longer plays: it stays.
    await plan(away, into, 'SS')
    await plan(retired, from, 'LF')
    await plan(retired, opponent, 'CF')
    await plan(kept, opponent, 'RF')
    const report = await mergeTeams(db, {
      fromTeamId: from,
      intoTeamId: into,
      apply: true
    })
    expect(report.repointed['game_plans.team_id']).equals(3)
    const stored = await db
      .selectFrom('game_plans')
      .select(['game_id', 'team_id', 'rows'])
      .where('game_id', 'in', [atHome, away, retired, kept])
      .execute()
    const held = stored
      .map(row => [
        row.game_id,
        row.team_id,
        (row.rows as Array<{ cells: string[] }>)[0].cells[0]
      ])
      .sort((a, b) => `${a[0]}${a[1]}`.localeCompare(`${b[0]}${b[1]}`))
    expect(held).deep.equals(
      [
        [atHome, into, 'C'],
        [atHome, opponent, 'P'],
        [away, into, 'SS'],
        // The retired record's plans go with its fixture, each team's
        // only where the kept game has none of that team's.
        [kept, into, 'LF'],
        [kept, opponent, 'RF']
      ].sort((a, b) => `${a[0]}${a[1]}`.localeCompare(`${b[0]}${b[1]}`))
    )
  })

  /** A fresh team to merge away, the team it really is, and an opponent. */
  const forfeitTeams = async (
    label: string
  ): Promise<{ from: string; into: string; opponent: string }> => {
    const teams = {
      from: makeId('team'),
      into: makeId('team'),
      opponent: makeId('team')
    }
    await db!
      .insertInto('teams')
      .values([
        { id: teams.from, name: `Copy ${label}`, kind: 'external' },
        { id: teams.into, name: label, kind: 'full' },
        { id: teams.opponent, name: `${label} Rivals`, kind: 'full' }
      ])
      .execute()
    return teams
  }
  /** A game between `home` and `away` at `at`, with these columns. */
  const forfeitGame = async (
    home: string,
    away: string,
    at: string,
    values: Record<string, unknown> = {}
  ): Promise<string> => {
    const id = makeId('game')
    await db!
      .insertInto('games')
      .values({
        id,
        home_team_id: home,
        away_team_id: away,
        start_at: new Date(at),
        ...values
      })
      .execute()
    return id
  }
  /** One stored play on a game, which ranks it first in its fixture. */
  const storePlay = async (
    gameId: string,
    battingTeamId: string
  ): Promise<void> => {
    await db!
      .insertInto('events')
      .values({
        id: makeId('event'),
        gameId,
        battingTeamId,
        source: 'external' as const,
        gumbo: {
          about: { atBatIndex: 0 },
          result: { eventType: 'single', awayScore: 1, homeScore: 0 }
        }
      })
      .execute()
  }
  interface Official {
    status: string
    home_team_id: string
    away_team_id: string
    official_result: 'forfeit' | 'doubleForfeit' | null
    forfeiting_team_id: string | null
    official_home_score: number | null
    official_away_score: number | null
    status_before_forfeit: string | null
    locked_rules: unknown
  }
  const officialOf = async (gameId: string): Promise<Official> =>
    await db!
      .selectFrom('games')
      .select([
        'status',
        'home_team_id',
        'away_team_id',
        'official_result',
        'forfeiting_team_id',
        'official_home_score',
        'official_away_score',
        'status_before_forfeit',
        'locked_rules'
      ])
      .where('id', '=', gameId)
      .executeTakeFirstOrThrow()
  const IPRIDE_C = rulesForGame({
    homeRules: { presetId: 'ipride.C', rules: PRESETS['ipride.C'].rules },
    awayRules: { presetId: 'ipride.C', rules: PRESETS['ipride.C'].rules }
  })

  it('moves a forfeit to the survivor with its side, and the forfeit still counts for it', async function () {
    if (db == null) this.skip()
    const { from, into, opponent } = await forfeitTeams('Forfeit Owls')
    const game = await forfeitGame(from, opponent, '2026-07-01T17:00:00Z', {
      status: 'final',
      official_result: 'forfeit',
      forfeiting_team_id: from,
      official_home_score: 0,
      official_away_score: 7
    })
    await mergeTeams(db, { fromTeamId: from, intoTeamId: into, apply: true })
    expect(await officialOf(game)).deep.include({
      status: 'final',
      home_team_id: into,
      away_team_id: opponent,
      official_result: 'forfeit',
      forfeiting_team_id: into,
      official_home_score: 0,
      official_away_score: 7
    })
    const records = await teamRecords(db, { teamIds: [into, opponent] })
    expect(records.find(row => row.teamId === into)).deep.include({
      w: 0,
      l: 1,
      t: 0,
      runsFor: 0,
      runsAgainst: 7
    })
    expect(records.find(row => row.teamId === opponent)).deep.include({
      w: 1,
      l: 0,
      runsFor: 7
    })
  })

  it('carries a retired duplicate’s forfeit onto the kept game, scores, limits and divisions on the kept game’s sides, with the rules it was entered under', async function () {
    if (db == null) this.skip()
    const { from, into, opponent } = await forfeitTeams('Forfeit Larks')
    const at = '2026-07-08T17:00:00Z'
    // The kept record: the opponent at home, a stored play, no lock.
    const kept = await forfeitGame(opponent, into, at, { status: 'inProgress' })
    await storePlay(kept, into)
    // The retired record, the sides the other way round and no plays: the
    // opponent forfeited 7–0, entered under iPride C with each team's own
    // home-run limit and division.
    const entered = {
      ...IPRIDE_C,
      rules: { ...IPRIDE_C.rules, homeRunLimit: 3 },
      homeRunLimit: { home: 3, away: 1 },
      divisions: {
        home: { id: 'div_merge_from', class: 'C' },
        away: { id: 'div_merge_opponent', class: 'A' }
      }
    }
    const retired = await forfeitGame(from, opponent, at, {
      status: 'final',
      official_result: 'forfeit',
      forfeiting_team_id: opponent,
      official_home_score: 7,
      official_away_score: 0,
      locked_rules: JSON.stringify(entered),
      locked_at: new Date()
    })
    const report = await mergeTeams(db, {
      fromTeamId: from,
      intoTeamId: into,
      apply: true
    })
    expect(
      report.fixtures.map(fixture => [
        fixture.keptGameId,
        fixture.retiredGameId
      ])
    ).deep.equals([[kept, retired]])
    const stored = await officialOf(kept)
    expect(stored).deep.include({
      status: 'final',
      home_team_id: opponent,
      away_team_id: into,
      official_result: 'forfeit',
      forfeiting_team_id: opponent,
      official_home_score: 0,
      official_away_score: 7,
      // Undoing the carried forfeit gives the kept game back its own status.
      status_before_forfeit: 'inProgress'
    })
    // The opponent is at home on the kept game: its limit and division are
    // the home ones there.
    expect(asGameRulesForGame(stored.locked_rules)).deep.equals({
      ...IPRIDE_C,
      rules: { ...IPRIDE_C.rules, homeRunLimit: 1 },
      homeRunLimit: { home: 1, away: 3 },
      divisions: {
        home: { id: 'div_merge_opponent', class: 'A' },
        away: { id: 'div_merge_from', class: 'C' }
      }
    })
    expect(
      await db
        .selectFrom('games')
        .select([
          'home_division_id',
          'away_division_id',
          'home_division_class',
          'away_division_class'
        ])
        .where('id', '=', kept)
        .executeTakeFirstOrThrow()
    ).deep.equals({
      home_division_id: 'div_merge_opponent',
      away_division_id: 'div_merge_from',
      home_division_class: 'A',
      away_division_class: 'C'
    })
  })

  it('carries how a retired double forfeit counts onto a kept game locked otherwise, keeping the rest of its lock, both ways', async function () {
    if (db == null) this.skip()
    const lockedWith = (
      doubleForfeit: 'lossForBoth' | 'noResult'
    ): typeof IPRIDE_C => ({
      ...IPRIDE_C,
      rules: { ...IPRIDE_C.rules, doubleForfeit }
    })
    for (const [label, retiredCounts, keptCounts, lost] of [
      ['Forfeit Swifts', 'noResult', 'lossForBoth', 0],
      ['Forfeit Rails', 'lossForBoth', 'noResult', 1]
    ] as const) {
      const { from, into, opponent } = await forfeitTeams(label)
      const at = '2026-07-29T17:00:00Z'
      // The kept record: scored, so locked under its own rules.
      const keptLock = lockedWith(keptCounts)
      const kept = await forfeitGame(opponent, into, at, {
        status: 'inProgress',
        locked_rules: JSON.stringify(keptLock),
        locked_at: new Date('2026-07-29T17:05:00Z')
      })
      await storePlay(kept, into)
      const retired = await forfeitGame(from, opponent, at, {
        status: 'final',
        official_result: 'doubleForfeit',
        official_home_score: 0,
        official_away_score: 0,
        locked_rules: JSON.stringify(lockedWith(retiredCounts)),
        locked_at: new Date()
      })
      const report = await mergeTeams(db, {
        fromTeamId: from,
        intoTeamId: into,
        apply: true
      })
      expect(report.fixtures.map(fixture => fixture.retiredGameId)).deep.equals(
        [retired]
      )
      const stored = await db
        .selectFrom('games')
        .select(['status', 'official_result', 'locked_rules', 'locked_at'])
        .where('id', '=', kept)
        .executeTakeFirstOrThrow()
      expect(stored, label).deep.include({
        status: 'final',
        official_result: 'doubleForfeit',
        locked_at: new Date('2026-07-29T17:05:00Z')
      })
      expect(asGameRulesForGame(stored.locked_rules), label).deep.equals(
        lockedWith(retiredCounts)
      )
      const records = await teamRecords(db, { teamIds: [into, opponent] })
      for (const team of [into, opponent])
        if (lost === 0)
          expect(
            records.find(row => row.teamId === team),
            label
          ).equals(undefined)
        else
          expect(
            records.find(row => row.teamId === team),
            label
          ).deep.include({ w: 0, l: 1, t: 0 })
    }
  })

  it('keeps the kept game’s own result when both hold one, and leaves it cancelled with none when the retired game was withdrawn', async function () {
    if (db == null) this.skip()
    {
      const { from, into, opponent } = await forfeitTeams('Forfeit Wrens')
      const at = '2026-07-15T17:00:00Z'
      // The kept game: the survivor forfeited it.
      const kept = await forfeitGame(opponent, into, at, {
        status: 'final',
        official_result: 'forfeit',
        forfeiting_team_id: into,
        official_home_score: 7,
        official_away_score: 0
      })
      await storePlay(kept, into)
      const retired = await forfeitGame(from, opponent, at, {
        status: 'final',
        official_result: 'doubleForfeit',
        official_home_score: 0,
        official_away_score: 0
      })
      const report = await mergeTeams(db, {
        fromTeamId: from,
        intoTeamId: into,
        apply: true
      })
      expect(report.fixtures.map(fixture => fixture.retiredGameId)).deep.equals(
        [retired]
      )
      expect(await officialOf(kept)).deep.include({
        status: 'final',
        official_result: 'forfeit',
        forfeiting_team_id: into,
        official_home_score: 7,
        official_away_score: 0
      })
    }
    {
      const { from, into, opponent } = await forfeitTeams('Forfeit Finches')
      const at = '2026-07-22T17:00:00Z'
      const kept = await forfeitGame(opponent, into, at, {
        status: 'final',
        official_result: 'forfeit',
        forfeiting_team_id: opponent,
        official_home_score: 0,
        official_away_score: 7
      })
      await storePlay(kept, into)
      // The retired record: the opponent withdrew from it.
      const retired = await forfeitGame(from, opponent, at, {
        status: 'cancelled',
        cancellation_reason: 'withdrawal',
        withdrawn_by_team_id: opponent,
        withdrawn_at: new Date('2026-07-20T12:00:00Z')
      })
      const report = await mergeTeams(db, {
        fromTeamId: from,
        intoTeamId: into,
        apply: true
      })
      expect(report.fixtures.map(fixture => fixture.retiredGameId)).deep.equals(
        [retired]
      )
      expect(await officialOf(kept)).deep.include({
        status: 'cancelled',
        official_result: null,
        forfeiting_team_id: null,
        official_home_score: null,
        official_away_score: null
      })
    }
  })

  it('a drain after merge writes rows with the surviving team id', async function () {
    if (db == null) this.skip()
    // Fresh pair: fromTeam is home, intoTeam is the survivor name for team_id.
    const from = makeId('team')
    const into = makeId('team')
    const opponent = makeId('team')
    const game = makeId('game')
    const held = new Set<number>()
    const mint = (): { userId: number; legacyId: string } => {
      const made = mintUserId(id => held.has(id))
      held.add(made.userId)
      return made
    }
    const batter = mint()
    const pitcher = mint()
    const now = new Date()
    await db
      .insertInto('teams')
      .values([
        { id: from, name: 'From', kind: 'external' },
        { id: into, name: 'Into', kind: 'full' },
        { id: opponent, name: 'Opp', kind: 'full' }
      ])
      .execute()
    for (const user of [batter, pitcher]) {
      await insertFixtureUsers(db, {
        id: userIdOfGumbo(user.userId),
        legacyId: user.legacyId,
        display_name: 'P',
        created_at: now,
        updated_at: now
      })
    }
    await db
      .insertInto('games')
      .values({
        id: game,
        home_team_id: from,
        away_team_id: opponent,
        start_at: now
      })
      .execute()
    await replaceGameEvents(db, {
      gameId: game,
      homeTeamId: from,
      awayTeamId: opponent,
      plays: [
        {
          gumbo: {
            about: { atBatIndex: 0, inning: 1, halfInning: 'bottom' },
            result: { eventType: 'single', awayScore: 0, homeScore: 0 },
            count: { outs: 0 },
            matchup: {
              batter: { id: batter.userId },
              pitcher: { id: pitcher.userId }
            },
            runners: [
              {
                movement: { start: null, end: '1B', isOut: false },
                details: {
                  eventType: 'single',
                  runner: { id: batter.userId }
                }
              }
            ]
          },
          source: 'manual'
        }
      ]
    })
    await mergeTeams(db, { fromTeamId: from, intoTeamId: into, apply: true })
    const { drain } = await import('../statsBuilder/builder')
    await drain(db, () => new Date('2026-09-25T12:00:00.000Z'))
    const rows = await db
      .selectFrom('game_player_stats')
      .select(['gumbo_id', 'team_id'])
      .where('game_id', '=', game)
      .execute()
    expect(rows.length).greaterThan(0)
    const bat = rows.find(row => Number(row.gumbo_id) === batter.userId)!
    expect(bat.team_id).equals(into)
  })
})
