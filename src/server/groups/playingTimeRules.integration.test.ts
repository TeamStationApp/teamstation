import { expect } from 'chai'
import { after, before, beforeEach, describe, it } from 'mocha'

import { makeId } from '../../common/ids'
import {
  DEFAULT_PLAYING_TIME_RULES,
  type PlayingTimeRules
} from '../../common/playingTimeRules'
import { asGroupDetail, type GroupDetail } from '../../common/publicGroups'
import { userIdOfGumbo } from '../../common/userId'
import { type GroupFixture, groupFixture } from '../../test/groupFixtures'

const rules = (changes: Partial<PlayingTimeRules>): PlayingTimeRules => ({
  ...DEFAULT_PLAYING_TIME_RULES,
  ...changes
})

describe('Playing Time Rules on divisions and teams', function () {
  this.timeout(60000)
  let f: GroupFixture

  const put = async (
    kind: 'league' | 'division' | 'team',
    id: string,
    body: unknown,
    userId = 101
  ): Promise<Response> =>
    await f.h.request('PUT', `/groups/${kind}/${id}`, body, userId)
  const raw = async (
    kind: 'division' | 'team',
    id: string,
    userId = 101
  ): Promise<Record<string, unknown>> => {
    const answer = await f.h.request(
      'GET',
      `/${kind === 'division' ? 'divisions' : 'teams'}/${id}`,
      undefined,
      userId
    )
    expect(answer.status).equals(200)
    return (await answer.json()) as Record<string, unknown>
  }
  const detail = async (
    kind: 'division' | 'team',
    id: string,
    userId = 101
  ): Promise<GroupDetail> => asGroupDetail(await raw(kind, id, userId))
  const stored = async (
    table: 'divisions' | 'teams',
    id: string
  ): Promise<unknown> =>
    (
      await f.h.db
        .selectFrom(table)
        .select('playing_time_rules')
        .where('id', '=', id)
        .executeTakeFirstOrThrow()
    ).playing_time_rules

  before(async function () {
    f = await groupFixture()
    // Mike Trout coaches the Hawks without administering them.
    await f.h.db
      .insertInto('scope_roles')
      .values({
        id: makeId('scopeRole'),
        user_id: userIdOfGumbo(103),
        scope_type: 'team',
        scope_id: f.teamA,
        role: 'coach',
        granted_by: userIdOfGumbo(101),
        granted_at: new Date()
      })
      .execute()
  })
  after(async function () {
    await f.h.close()
  })
  beforeEach(async function () {
    for (const table of ['divisions', 'teams'] as const)
      await f.h.db
        .updateTable(table)
        .set({ playing_time_rules: null })
        .execute()
    await f.h.db
      .deleteFrom('division_team_parents')
      .where('team_id', '=', f.teamA)
      .where('division_id', '!=', f.divisionA)
      .execute()
  })

  it('stores a division’s set and answers it to its administrator', async function () {
    const division = rules({
      defensivePlayingTime: true,
      measuredIn: 'outs',
      outs: { required: 9, consecutive: false }
    })
    const answer = await put('division', f.divisionA, {
      playingTimeRules: {
        defensivePlayingTime: true,
        measuredIn: 'outs',
        outs: { required: 9 }
      }
    })
    expect(answer.status).equals(200)
    // The whole set is stored, every missing rule and block at its default.
    expect(await stored('divisions', f.divisionA)).deep.equals(division)
    const read = await detail('division', f.divisionA)
    expect(read.playingTimeRules).deep.equals(division)
    expect(read.divisionPlayingTimeRules).equals(null)
    // A division that has none answers null.
    expect((await raw('division', f.playoffs)).playingTimeRules).equals(null)
  })

  it('maps a set in the first version’s shape, sent or stored, into this one', async function () {
    const mapped = rules({
      defensivePlayingTime: true,
      measuredIn: 'outs',
      outs: { required: 9, consecutive: true },
      largeRoster: {
        ...DEFAULT_PLAYING_TIME_RULES.largeRoster,
        // Must Be Consecutive was both rosters'.
        outs: { required: 3, consecutive: true }
      },
      catcherMaxInnings: 3,
      catcherBlocksPitching: 4
    })
    const first = {
      mandatoryPlay: true,
      defensiveOutsRequired: 9,
      mustBeConsecutive: true,
      catcherInningLimit: true,
      catcherMaxInnings: 3,
      catcherBlocksPitching: true,
      catcherBlocksIfCatchesFourth: true,
      applyInShortenedGames: 'never',
      rotateLeadoff: true
    }
    expect(
      (await put('division', f.divisionA, { playingTimeRules: first })).status
    ).equals(200)
    expect(await stored('divisions', f.divisionA)).deep.equals(mapped)
    // One stored before this version reads the same.
    await f.h.db
      .updateTable('divisions')
      .set({ playing_time_rules: first })
      .where('id', '=', f.divisionA)
      .execute()
    expect(
      (await detail('division', f.divisionA)).playingTimeRules
    ).deep.equals(mapped)
  })

  it('gives a team its managing division’s set, and none of its own', async function () {
    const division = rules({ continuousBatting: true })
    expect(
      (await put('division', f.divisionA, { playingTimeRules: division }))
        .status
    ).equals(200)
    const read = await detail('team', f.teamA)
    expect(read.playingTimeRules).equals(null)
    expect(read.divisionPlayingTimeRules).deep.equals({
      division: { id: f.divisionA, name: 'Demo Regular' },
      rules: division
    })
    // A team whose divisions have no rules has nothing to follow.
    const other = await raw('team', f.teamB, 102)
    expect(other.playingTimeRules).equals(null)
    expect(other.divisionPlayingTimeRules).equals(null)
  })

  it('follows the latest-starting managing division that has rules', async function () {
    await f.h.db
      .insertInto('division_team_parents')
      .values({ division_id: f.playoffs, team_id: f.teamA })
      .execute()
    await f.h.db
      .updateTable('divisions')
      .set({ starts_on: '2027-06-01', ends_on: '2027-06-30' })
      .where('id', '=', f.playoffs)
      .execute()
    // A division the team only competes in is not one it follows.
    await f.h.db
      .insertInto('division_teams')
      .values({ division_id: f.divisionB, team_id: f.teamA })
      .onConflict(oc => oc.doNothing())
      .execute()
    await f.h.db
      .updateTable('divisions')
      .set({
        playing_time_rules: rules({ departuresSkipWithoutOut: true }),
        starts_on: '2028-01-01',
        ends_on: '2028-02-01'
      })
      .where('id', '=', f.divisionB)
      .execute()
    const regular = rules({ defensivePlayingTime: true })
    const playoffs = rules({ enforceSittingLimits: true })
    await put('division', f.divisionA, { playingTimeRules: regular })
    await put('division', f.playoffs, { playingTimeRules: playoffs })
    expect(
      (await detail('team', f.teamA)).divisionPlayingTimeRules
    ).deep.equals({
      division: { id: f.playoffs, name: 'Demo Playoffs' },
      rules: playoffs
    })
    // The later division without rules gives way to the earlier one with them.
    await put('division', f.playoffs, { playingTimeRules: null })
    expect(
      (await detail('team', f.teamA)).divisionPlayingTimeRules
    ).deep.equals({
      division: { id: f.divisionA, name: 'Demo Regular' },
      rules: regular
    })
    await f.h.db
      .updateTable('divisions')
      .set({ starts_on: '2027-03-01', ends_on: '2027-05-31' })
      .where('id', 'in', [f.playoffs, f.divisionB])
      .execute()
    await f.h.db
      .deleteFrom('division_teams')
      .where('division_id', '=', f.divisionB)
      .where('team_id', '=', f.teamA)
      .execute()
  })

  it('keeps a team’s override whole when its division changes later', async function () {
    const division = rules({ defensivePlayingTime: true })
    await put('division', f.divisionA, { playingTimeRules: division })
    const override = { ...division, noConsecutiveSits: false }
    expect(
      (await put('team', f.teamA, { playingTimeRules: override })).status
    ).equals(200)
    expect(await stored('teams', f.teamA)).deep.equals(override)
    await put('division', f.divisionA, {
      playingTimeRules: rules({
        defensivePlayingTime: false,
        departuresSkipWithoutOut: true
      })
    })
    const read = await detail('team', f.teamA)
    expect(read.playingTimeRules).deep.equals(override)
    expect(read.divisionPlayingTimeRules?.rules).deep.equals(
      rules({ departuresSkipWithoutOut: true })
    )
    // Another field's save leaves the rules alone.
    expect((await put('team', f.teamA, { name: 'Demo Hawks' })).status).equals(
      200
    )
    expect(await stored('teams', f.teamA)).deep.equals(override)
  })

  it('refuses anybody but an administrator, and tells them nothing', async function () {
    await put('division', f.divisionA, {
      playingTimeRules: rules({ defensivePlayingTime: true })
    })
    await put('team', f.teamA, {
      playingTimeRules: rules({ continuousBatting: true })
    })
    const refused = await put(
      'team',
      f.teamA,
      { playingTimeRules: rules({}) },
      103
    )
    expect(refused.status).equals(403)
    expect(
      (await put('division', f.divisionA, { playingTimeRules: null }, 103))
        .status
    ).equals(403)
    expect(await stored('teams', f.teamA)).deep.equals(
      rules({ continuousBatting: true })
    )
    for (const read of [
      await raw('team', f.teamA, 103),
      await raw('division', f.divisionA, 103),
      await raw('team', f.teamA, 102)
    ]) {
      expect(read).not.has.property('playingTimeRules')
      expect(read).not.has.property('divisionPlayingTimeRules')
    }
    const guest = await f.h.request('GET', `/teams/${f.teamA}`, undefined, null)
    expect(await guest.json()).not.has.property('playingTimeRules')
  })

  it('refuses rules on a league', async function () {
    const answer = await put('league', f.leagueA, {
      playingTimeRules: rules({})
    })
    expect(answer.status).equals(400)
    expect(((await answer.json()) as { message: string }).message).equals(
      'Playing time rules belong to a division or team'
    )
    // Even to clear them.
    expect(
      (await put('league', f.leagueA, { playingTimeRules: null })).status
    ).equals(400)
  })

  it('refuses a value out of range or off its choices, storing nothing', async function () {
    for (const playingTimeRules of [
      { largeRoster: { players: 26 } },
      { maxSitsPerGame: -1 },
      { outs: { required: 4 } },
      { catcherBlocksPitching: 6 },
      // The first version's own values are refused as it refused them.
      { defensiveOutsRequired: 4 },
      'all of them'
    ]) {
      const answer = await put('team', f.teamA, {
        name: 'Renamed Hawks',
        playingTimeRules
      })
      expect(answer.status, JSON.stringify(playingTimeRules)).equals(400)
    }
    expect(await stored('teams', f.teamA)).equals(null)
    const team = await f.h.db
      .selectFrom('teams')
      .select('name')
      .where('id', '=', f.teamA)
      .executeTakeFirstOrThrow()
    expect(team.name).equals('Demo Hawks')
  })

  it('clears with null: a division has none, a team follows its division again', async function () {
    const division = rules({ defensivePlayingTime: true })
    await put('division', f.divisionA, { playingTimeRules: division })
    await put('team', f.teamA, {
      playingTimeRules: rules({ departuresSkipWithoutOut: true })
    })
    expect(
      (await put('team', f.teamA, { playingTimeRules: null })).status
    ).equals(200)
    expect(await stored('teams', f.teamA)).equals(null)
    const team = await detail('team', f.teamA)
    expect(team.playingTimeRules).equals(null)
    expect(team.divisionPlayingTimeRules?.rules).deep.equals(division)
    expect(
      (await put('division', f.divisionA, { playingTimeRules: null })).status
    ).equals(200)
    expect((await detail('division', f.divisionA)).playingTimeRules).equals(
      null
    )
    expect((await detail('team', f.teamA)).divisionPlayingTimeRules).equals(
      null
    )
  })
})
