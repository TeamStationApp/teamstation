import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import type { PlannedGame } from '../../common/autoScheduler/types'
import { HttpError } from '../../common/errors'
import { eventLocalFields } from '../../common/eventTime'
import { makeId } from '../../common/ids'
import {
  asPreparedPreview,
  asPreviewResult,
  editedGames,
  type Publication,
  type SchedulePreview
} from '../../common/schedulePreviews'
import { buildSchedule, engineResult } from '../../common/scheduler/engine'
import { TEAM_TINTS } from '../../common/teamTints'
import { userIdOfGumbo } from '../../common/userId'
import { fieldSizeLabel } from '../../common/venues'
import {
  DIVISION_STARTS_ON,
  forceDivisionZone,
  seedHarborField
} from '../../test/autoSchedulerFixture'
import { actor } from '../../test/groupFixtures'
import { type SchedulerWorld, schedulerWorld } from '../../test/schedulerWorld'
import { preparePracticePreview } from '../autoScheduler/practices'
import {
  completePreview,
  editPreview,
  preparePreview
} from '../autoScheduler/previews'
import { publishPreview } from '../autoScheduler/publish'
import { runRunLeagues } from '../dev/fixtures/runLeagues'
import { realClock } from '../groups/requests'

const NEEDS_SEASON = 'Every league in a schedule needs a season of its own'

describe('schedule preview routes', function () {
  this.timeout(240000)
  let w: SchedulerWorld
  // The current app says its engine takes the run input without exhibition
  // games; a body that is not an object is sent as it is.
  const build = async (
    body: unknown,
    user = 101
  ): Promise<{ status: number; body: SchedulePreview }> =>
    await w.call<SchedulePreview>(
      user,
      'POST',
      `/leagues/${w.fx.f.leagueA}/schedule-previews/preparations`,
      typeof body === 'object' && body !== null
        ? { supportsRunInput: true, ...body }
        : body
    )
  const edit = async (
    previewId: string,
    body: unknown,
    user = 101
  ): Promise<{ status: number; body: SchedulePreview }> =>
    await w.call<SchedulePreview>(
      user,
      'PUT',
      `/schedule-previews/${previewId}`,
      body
    )
  /** The added form of a planned game. */
  const adding = (game: PlannedGame): Omit<PlannedGame, 'key'> => {
    const { key: _key, ...rest } = game
    return rest
  }
  beforeEach(async () => {
    w = await schedulerWorld()
  })
  afterEach(async () => {
    await w?.close()
  })

  it('keeps the original preview open and identifies a retained game whose practice field or calendar closed', async () => {
    const { f } = w.fx
    const built = await build({ mode: 'full', existing: 'workAround' })
    expect(built.status).equals(201)
    const game = built.body.options[0].games[0]
    const path = `/leagues/${f.leagueA}/schedule-previews/preparations`
    const recalculate = async (): Promise<void> => {
      const reply = await w.call<{
        details: { stale: Array<{ gameKey: string }> }
      }>(101, 'POST', path, {
        supportsRunInput: true,
        mode: 'partial',
        fromPreviewId: built.body.id,
        option: 0
      })
      expect(reply.status).equals(409)
      expect(reply.body.details.stale.map(item => item.gameKey)).includes(
        game.key
      )
      expect(
        (
          await w.call<SchedulePreview>(
            101,
            'GET',
            `/schedule-previews/${built.body.id}`
          )
        ).body.status
      ).equals('open')
    }
    // A practice of the league's own, by a team the game leaves out: another
    // league's would leave the field of a venue the league owns free.
    const practising = Object.entries(w.fx.teams).find(
      ([name, team]) =>
        name !== 'Visitors' &&
        ![game.homeTeamId, game.awayTeamId].includes(team)
    )![1]
    const id = makeId('teamEvent')
    await f.h.db
      .insertInto('team_events')
      .values({
        id,
        team_id: practising,
        title: 'Practice',
        event_type: 'practice',
        field_id: game.fieldId,
        start_at: new Date(game.startAt),
        end_at: new Date(game.endAt),
        timezone: 'America/New_York'
      })
      .execute()
    await recalculate()
    await f.h.db.deleteFrom('team_events').where('id', '=', id).execute()
    const local = eventLocalFields(game.startAt, 'America/New_York')
    await f.h.db
      .updateTable('division_schedule_settings')
      .set({
        timed_blackouts: JSON.stringify([
          { date: local.date, start: '00:00', end: '23:30' }
        ])
      })
      .where('division_id', '=', game.divisionId)
      .execute()
    await recalculate()
  })

  it('clears division-owned practices but preserves an independent visitor’s manual practice and RSVP', async () => {
    const { f, teams } = w.fx
    const managed = makeId('teamEvent')
    const published = makeId('teamEvent')
    const visitor = makeId('teamEvent')
    const practice = {
      title: 'Practice',
      event_type: 'practice' as const,
      start_at: new Date('2027-03-01T16:00:00Z'),
      timezone: 'UTC'
    }
    await f.h.db
      .insertInto('team_events')
      .values([
        { ...practice, id: managed, team_id: teams.Owls },
        {
          ...practice,
          id: published,
          team_id: teams.Visitors,
          division_id: f.divisionA
        },
        { ...practice, id: visitor, team_id: teams.Visitors }
      ])
      .execute()
    await f.h.db
      .insertInto('team_event_rsvps')
      .values({
        event_id: visitor,
        user_id: userIdOfGumbo(w.fx.outsideAdmin),
        response: 'yes',
        updated_by: userIdOfGumbo(w.fx.outsideAdmin)
      })
      .execute()
    let reviewToken: string | undefined
    for (const query of ['?dryRun=1', '']) {
      const result = await w.call<{ reviewToken: string }>(
        101,
        'POST',
        `/leagues/${f.leagueA}/schedule-clearings${query}`,
        {
          divisionIds: [f.divisionA],
          reviewToken,
          from: '2027-03-01',
          until: '2027-03-01',
          games: false,
          practices: true
        }
      )
      expect(result.status).equals(200)
      expect(result.body).deep.includes({ practices: { deleted: 2 } })
      reviewToken = result.body.reviewToken
      const remaining = await f.h.db
        .selectFrom('team_events')
        .select('id')
        .where('id', 'in', [managed, published, visitor])
        .execute()
      expect(remaining.map(row => row.id)).to.have.members(
        query === '' ? [visitor] : [managed, published, visitor]
      )
      expect(
        await f.h.db
          .selectFrom('team_event_rsvps')
          .select('response')
          .where('event_id', '=', visitor)
          .execute()
      ).deep.equals([{ response: 'yes' }])
    }
  })

  it('builds nothing for a league with no season, games or practices', async () => {
    const { f } = w.fx
    await f.h.db
      .deleteFrom('seasons')
      .where('league_id', '=', f.leagueA)
      .execute()
    // Its division, in no season, is chosen still.
    const refused = await build({ mode: 'full', existing: 'workAround' })
    expect(refused.status).equals(400)
    expect(JSON.stringify(refused.body)).includes(NEEDS_SEASON)
    let practices: unknown
    try {
      await preparePracticePreview(f.h.db, actor(101), f.leagueA, [f.divisionA])
    } catch (error) {
      practices = error
    }
    expect(practices).instanceOf(HttpError).includes({ status: 400 })
    expect(String(practices)).includes(NEEDS_SEASON)
    const made = await f.h.db
      .selectFrom('schedule_previews')
      .select('id')
      .execute()
    expect(made).deep.equals([])
  })

  it('is for the league’s admins only, and checks what it is sent', async () => {
    expect((await build({ mode: 'full' }, 102)).status).equals(403)
    expect(
      (
        await w.call(
          102,
          'GET',
          `/leagues/${w.fx.f.leagueA}/games-to-reschedule`
        )
      ).status
    ).equals(403)
    // An installed app from before exhibition games left the Auto-Scheduler
    // sends no supportsRunInput, and is told to update.
    const refused = await build({ mode: 'full', supportsRunInput: false })
    expect(refused.status).equals(410)
    expect(JSON.stringify(refused.body)).includes(
      'Update the app or open TeamStation on the web to build schedules.'
    )
    for (const bad of [
      // Not an object: refused before the app's version is read.
      'full',
      { mode: 'some' },
      { mode: 'full', existing: 'keep' },
      { mode: 'full', teamIds: [w.fx.teams.Hawks] },
      { mode: 'partial' },
      { mode: 'partial', teamIds: [''] },
      { mode: 'partial', fromPreviewId: 'spv_x', option: 5 }
    ])
      expect((await build(bad)).status, JSON.stringify(bad)).equals(400)
    const built = await build({ mode: 'full', existing: 'workAround' })
    expect(built.status).equals(201)
    const id = built.body.id
    expect(
      (await w.call(102, 'GET', `/schedule-previews/${id}`)).status
    ).equals(403)
    expect((await edit(id, { option: 0 }, 102)).status).equals(403)
    const legacy = await w.call<{ message: string }>(
      101,
      'POST',
      `/schedule-previews/${id}/publications`,
      { option: 0 }
    )
    expect(legacy.status).equals(410)
    expect(JSON.stringify(legacy.body)).includes('Send notifications')
    expect(
      (await w.call<SchedulePreview>(101, 'GET', `/schedule-previews/${id}`))
        .body.status
    ).equals('open')
    expect(
      (
        await w.call(102, 'POST', `/schedule-previews/${id}/publications`, {
          option: 0,
          supportsScheduleSend: true
        })
      ).status
    ).equals(403)
    expect(
      (await w.call(101, 'POST', `/schedule-previews/${id}/publications`, {}))
        .status
    ).equals(400)
    expect(
      (
        await w.call(101, 'POST', `/schedule-previews/${id}/publications`, {
          option: 2.5,
          supportsScheduleSend: true
        })
      ).status
    ).equals(400)
    expect(
      (await w.call(101, 'GET', '/schedule-previews/spv_missing')).status
    ).equals(404)
    for (const bad of [
      'edits',
      { option: 7 },
      { option: 0, addedGames: 'one' },
      { option: 0, rejectedGameKeys: [7] },
      { option: 0, addedGames: [{}] },
      {
        option: 0,
        addedGames: [
          { ...adding(built.body.options[0].games[0]), size: '70/100' }
        ]
      },
      {
        option: 0,
        addedGames: [
          {
            ...adding(built.body.options[0].games[0]),
            awayTeamId: built.body.options[0].games[0].homeTeamId
          }
        ]
      },
      {
        option: 0,
        addedGames: [
          {
            ...adding(built.body.options[0].games[0]),
            endAt: built.body.options[0].games[0].startAt
          }
        ]
      },
      {
        option: 0,
        addedGames: [
          {
            ...adding(built.body.options[0].games[0]),
            startAt: '2027-04-10T14:02:00.000Z'
          }
        ]
      },
      { option: 0, rejectedGameKeys: ['not-a-game'] }
    ])
      expect((await edit(id, bad)).status, JSON.stringify(bad)).equals(400)
    // A run needs its divisions and fields.
    await w.call(101, 'PUT', `/leagues/${w.fx.f.leagueA}/schedule-setup`, {
      divisionIds: [],
      fieldIds: []
    })
    expect(
      (await build({ mode: 'full', existing: 'workAround' })).status
    ).equals(409)
  })

  it('rejects and adds games on an open preview, and recalculating keeps the rest', async () => {
    const built = await build({ mode: 'full', existing: 'workAround' })
    // Each division names its first day, where the preview's weeks start.
    expect(built.body.divisions.map(division => division.startsOn)).deep.equals(
      built.body.divisions.map(() => DIVISION_STARTS_ON)
    )
    const option = built.body.options[0]
    const [first, second] = option.games
    // Switching options starts that option's edits afresh.
    if (built.body.options.length > 1) {
      await edit(built.body.id, {
        option: 1,
        rejectedGameKeys: [built.body.options[1].games[0].key]
      })
      const switched = await edit(built.body.id, { option: 0 })
      expect(switched.body.edits).deep.equals({
        option: 0,
        rejectedGameKeys: [],
        addedGames: []
      })
    }
    // A game added where another already is breaks the rules.
    const clash = await edit(built.body.id, {
      option: 0,
      addedGames: [adding(second)]
    })
    expect(clash.status).equals(400)
    const rejected = await edit(built.body.id, {
      option: 0,
      rejectedGameKeys: [first.key]
    })
    expect(rejected.status).equals(200)
    expect(rejected.body.edits.rejectedGameKeys).deep.equals([first.key])
    // A game added in the freed slot, for one of the rejected game's teams
    // against a team free then, is allowed.
    const busy = (teamId: string): boolean =>
      option.games.some(
        game =>
          game.key !== first.key &&
          (game.homeTeamId === teamId || game.awayTeamId === teamId) &&
          game.startAt < first.endAt &&
          first.startAt < game.endAt
      )
    const partner = built.body.divisions[0].participants.find(
      id => id !== first.homeTeamId && id !== first.awayTeamId && !busy(id)
    )!
    const added = await edit(built.body.id, {
      option: 0,
      addedGames: [{ ...adding(first), awayTeamId: partner, exhibition: false }]
    })
    expect(added.status).equals(200)
    expect(added.body.edits.addedGames.length).equals(1)
    const addedKey = added.body.edits.addedGames[0].key
    // Rejecting another game, then recalculating, keeps everything else and
    // places both rejected matchups again, each away from its old slot, though
    // the added game already gives one of the first's teams a game.
    await edit(built.body.id, { option: 0, rejectedGameKeys: [second.key] })
    const again = await build({
      mode: 'partial',
      fromPreviewId: built.body.id,
      option: 0
    })
    expect(again.status).equals(201)
    // Still the full build it recalculated.
    expect(again.body.mode).equals('full')
    const next = again.body.options[0]
    const keptKeys = option.games
      .map(game => game.key)
      .filter(key => key !== first.key && key !== second.key)
    expect(next.games.map(game => game.key)).to.include.members([
      ...keptKeys,
      addedKey,
      first.key,
      second.key
    ])
    expect(next.games.length).equals(keptKeys.length + 3)
    expect(next.unmet).deep.equals([])
    for (const old of [first, second]) {
      const placed = next.games.find(game => game.key === old.key)!
      expect([placed.homeTeamId, placed.awayTeamId]).deep.equals([
        old.homeTeamId,
        old.awayTeamId
      ])
      expect(placed.startAt).not.equals(old.startAt)
    }
    // A kept game rejected frees its slot and teams for a game added there.
    const kept = next.games.find(game => keptKeys.includes(game.key))!
    await edit(again.body.id, { option: 0, rejectedGameKeys: [kept.key] })
    expect(
      (await edit(again.body.id, { option: 0, addedGames: [adding(kept)] }))
        .status
    ).equals(200)
    // The second game, placed again elsewhere, rejected and added back in
    // its old slot: only a marker of where not to place it was there.
    await edit(again.body.id, { option: 0, rejectedGameKeys: [second.key] })
    expect(
      (await edit(again.body.id, { option: 0, addedGames: [adding(second)] }))
        .status
    ).equals(200)
    // Publishing the recalculation publishes them all.
    const published = await w.call<Publication>(
      101,
      'POST',
      `/schedule-previews/${again.body.id}/publications`,
      { option: 0, supportsScheduleSend: true }
    )
    expect(published.body.scheduled).equals(next.games.length)
    const old = await w.call<SchedulePreview>(
      101,
      'GET',
      `/schedule-previews/${built.body.id}`
    )
    expect(old.body.status).equals('discarded')
    expect((await edit(built.body.id, { option: 0 })).status).equals(409)
    expect(
      (
        await build({
          mode: 'partial',
          fromPreviewId: built.body.id,
          option: 0
        })
      ).status
    ).equals(409)
    expect(
      (
        await w.call(
          101,
          'POST',
          `/schedule-previews/${built.body.id}/publications`,
          {
            option: 0,
            supportsScheduleSend: true
          }
        )
      ).status
    ).equals(409)
    expect(addedKey).matches(/^added:/)
  })

  it('files a game added to a group as a crossover, which counts as the run’s others do', async () => {
    const { db } = w.fx.f.h
    const { accounts, ids } = await runRunLeagues({
      db,
      mailbox: 'testmailbox@example.test',
      nonce: 'a1b2c3d4'
    })
    const admin = {
      userId: accounts.admin.userId,
      scopes: [],
      isAdmin: false
    }
    const keys = ['westside', 'eastside']
    const divisionIds = keys.map(key => ids[`${key}CurrentMajors`])
    const prepared = await preparePreview(
      db,
      admin,
      ids.westsideLeague,
      {
        mode: 'full',
        existing: 'workAround',
        run: {
          leagues: keys.map((key, index) => ({
            leagueId: ids[`${key}League`],
            seasonId: ids[`${key}CurrentSeason`],
            divisionIds: [divisionIds[index]]
          })),
          groups: [
            {
              id: 'grp_majors',
              name: 'Majors',
              tint: TEAM_TINTS[0],
              divisionIds,
              interleagueGames: Object.fromEntries(
                divisionIds.map(id => [id, 2])
              ),
              exhibition: false
            }
          ],
          countInBoth: true
        }
      },
      realClock
    )
    const built = await completePreview(
      db,
      admin,
      prepared.id,
      asPreviewResult(
        engineResult(await buildSchedule({ input: prepared.input }))
      ),
      realClock
    )
    const taken = built.options[0].games.find(
      game => game.groupId === 'grp_majors'
    )!
    const change = async (
      body: Partial<Parameters<typeof editPreview>[3]>
    ): Promise<SchedulePreview> =>
      await editPreview(
        db,
        admin,
        built.id,
        { option: 0, rejectedGameKeys: [], addedGames: [], ...body },
        realClock
      )
    await change({ rejectedGameKeys: [taken.key] })
    // As the app files it: in the home team's division, naming no group.
    const { key: _key, groupId: _groupId, ...added } = taken
    const { edits } = await change({ addedGames: [added] })
    expect(edits.addedGames).length(1)
    expect(edits.addedGames[0]).includes({ ...added, groupId: 'grp_majors' })
    await publishPreview(db, admin, built.id, 0, realClock)
    const crossed = await db
      .selectFrom('games')
      .select([
        'home_team_id',
        'away_team_id',
        'division_id',
        'cross_division_id',
        'counts_in_both',
        'exhibition',
        'start_at'
      ])
      .where('schedule_preview_id', '=', built.id)
      .where('cross_division_id', 'is not', null)
      .execute()
    // Ten teams of two each, the added one among them.
    expect(crossed).length(10)
    const own = crossed.find(
      game =>
        game.home_team_id === added.homeTeamId &&
        game.away_team_id === added.awayTeamId &&
        game.start_at?.toISOString() === added.startAt
    )!
    expect(own.division_id).equals(added.divisionId)
    expect(own.cross_division_id).equals(
      divisionIds.find(id => id !== added.divisionId)
    )
    for (const game of crossed)
      expect([game.counts_in_both, game.exhibition]).deep.equals([true, false])
  })
  it('refuses an added game the engine could not have placed', async () => {
    const built = await build({ mode: 'full', existing: 'workAround' })
    const [first] = built.body.options[0].games
    const division = built.body.divisions.find(
      each => each.id === first.divisionId
    )!
    await edit(built.body.id, { option: 0, rejectedGameKeys: [first.key] })
    const refusal = async (
      changes: Partial<PlannedGame>
    ): Promise<[number, string]> => {
      const answer = await edit(built.body.id, {
        option: 0,
        addedGames: [{ ...adding(first), ...changes }]
      })
      return [
        answer.status,
        String((answer.body as unknown as { message: string }).message)
      ]
    }
    expect(
      await refusal({
        startAt: '2020-05-02T14:00:00.000Z',
        endAt: '2020-05-02T15:30:00.000Z'
      })
    ).deep.equals([400, 'Choose a time still to come'])
    expect(
      await refusal({
        startAt: '2029-08-04T14:00:00.000Z',
        endAt: '2029-08-04T15:30:00.000Z'
      })
    ).deep.equals([400, `Choose a day within ${division.name}’s dates`])
    expect(
      await refusal({ size: first.size === '60/90' ? '46/60' : '60/90' })
    ).deep.equals([
      400,
      `${division.name} plays on ${fieldSizeLabel(first.size)} fields`
    ])
    expect(await refusal({ awayTeamId: 'tem_elsewhere' })).deep.equals([
      400,
      `Choose two of ${division.name}’s teams`
    ])
    // The rejected game itself can be added back.
    expect((await refusal({}))[0]).equals(200)
  })

  it('adds a game to a published preview by proposing it at once', async () => {
    const built = await build({ mode: 'full', existing: 'workAround' })
    const option = built.body.options[0]
    const first = option.games[0]
    // Reject one game before publishing, then add its matchup back after.
    await edit(built.body.id, { option: 0, rejectedGameKeys: [first.key] })
    const published = await w.call<Publication>(
      101,
      'POST',
      `/schedule-previews/${built.body.id}/publications`,
      { option: 0, supportsScheduleSend: true }
    )
    expect(published.body.scheduled).equals(option.games.length - 1)
    const legacyEdit = await edit(built.body.id, {
      option: 0,
      addedGames: [adding(first)]
    })
    expect(legacyEdit.status).equals(410)
    const added = await edit(built.body.id, {
      option: 0,
      supportsScheduleSend: true,
      addedGames: [adding(first)]
    })
    expect(added.status).equals(200)
    const states = added.body.published.filter(game =>
      game.gameKey.startsWith('added:')
    )
    expect(states.map(game => game.state)).deep.equals(['scheduled'])
    // The published option lists it with its own games.
    const listed = editedGames(
      added.body.options[0],
      added.body.edits,
      0
    ).filter(game => game.key.startsWith('added:'))
    expect(listed.map(game => game.key)).deep.equals(
      states.map(game => game.gameKey)
    )
    expect(listed[0]).include({
      homeTeamId: first.homeTeamId,
      awayTeamId: first.awayTeamId
    })
    // The same game again now clashes with the one just added.
    expect(
      (
        await edit(built.body.id, {
          option: 0,
          supportsScheduleSend: true,
          addedGames: [adding(first)]
        })
      ).status
    ).equals(400)
    const rejection = { option: 0, rejectedGameKeys: [listed[0].key] }
    const legacyRejection = await edit(built.body.id, rejection)
    expect(legacyRejection.status).equals(410)
    expect(legacyRejection.body).deep.equals(legacyEdit.body)
    const unchanged = await edit(built.body.id, { option: 0 })
    expect(unchanged.status).equals(200)
    expect(unchanged.body.published).deep.equals(added.body.published)
    const rejected = await edit(built.body.id, {
      ...rejection,
      supportsScheduleSend: true
    })
    expect(rejected.status).equals(200)
    expect(
      rejected.body.published.find(game => game.gameKey === listed[0].key)
        ?.state
    ).equals('rejected')
  })

  it('gives the device its solver limit, and cancels a build still waiting for it', async () => {
    const prepare = async (): Promise<{
      id: string
      solverLimitMs: number
    }> => {
      const response = await w.fx.f.h.request(
        'POST',
        `/leagues/${w.fx.f.leagueA}/schedule-previews/preparations`,
        { supportsRunInput: true, mode: 'full', existing: 'workAround' },
        101
      )
      expect(response.status).equals(201)
      return (await response.json()) as { id: string; solverLimitMs: number }
    }
    const discard = async (id: string, user = 101): Promise<number> =>
      (
        await w.fx.f.h.request(
          'DELETE',
          `/schedule-previews/${id}/preparation`,
          undefined,
          user
        )
      ).status
    const exists = async (id: string): Promise<boolean> =>
      (await w.fx.f.h.db
        .selectFrom('schedule_previews')
        .select('id')
        .where('id', '=', id)
        .executeTakeFirst()) != null
    // The least, a minute, for a build of few games, unless this test server
    // is given the league's own.
    const first = await prepare()
    expect(first.solverLimitMs).equals(60000)
    await w.fx.f.h.db
      .updateTable('league_schedule_setups')
      .set({ solver_limit_ms: 3000 })
      .where('league_id', '=', w.fx.f.leagueA)
      .execute()
    const limited = await prepare()
    expect(limited.solverLimitMs).equals(3000)
    // Only the league's admins cancel, and a canceled build leaves nothing.
    expect(await discard(limited.id, 102)).equals(403)
    expect(await discard(limited.id)).equals(200)
    expect(await exists(limited.id)).equals(false)
    expect(await discard(limited.id)).equals(404)
    // A built one is kept.
    const built = await build({ mode: 'full', existing: 'workAround' })
    expect(built.body.provenOptimal).equals(true)
    expect(await discard(built.body.id)).equals(409)
    expect(await exists(built.body.id)).equals(true)
    expect(await exists(first.id)).equals(true)
  })

  it('records a schedule taken at the time limit as not proven the best', async () => {
    const response = await w.fx.f.h.request(
      'POST',
      `/leagues/${w.fx.f.leagueA}/schedule-previews/preparations`,
      { supportsRunInput: true, mode: 'full', existing: 'workAround' },
      101
    )
    const prepared = asPreparedPreview(await response.json())
    const result = engineResult(await buildSchedule({ input: prepared.input }))
    const completed = await w.fx.f.h.request(
      'PUT',
      `/schedule-previews/${prepared.id}/result`,
      { ...result, provenOptimal: false },
      101
    )
    expect(completed.status).equals(200)
    expect(((await completed.json()) as SchedulePreview).provenOptimal).equals(
      false
    )
    const read = await w.call<SchedulePreview>(
      101,
      'GET',
      `/schedule-previews/${prepared.id}`
    )
    expect(read.body.provenOptimal).equals(false)
    const bad = await w.fx.f.h.request(
      'POST',
      `/leagues/${w.fx.f.leagueA}/schedule-previews/preparations`,
      { supportsRunInput: true, mode: 'full', existing: 'workAround' },
      101
    )
    const next = asPreparedPreview(await bad.json())
    expect(
      (
        await w.fx.f.h.request(
          'PUT',
          `/schedule-previews/${next.id}/result`,
          { ...result, provenOptimal: 'no' },
          101
        )
      ).status
    ).equals(400)
  })

  it('gives the league’s latest open or published preview, to its admins only', async () => {
    type Latest = {
      id: string
      status: string
      createdAt: string
      divisionIds: string[]
      publishedAt: string | null
    } | null
    const latest = async (
      user = 101
    ): Promise<{ status: number; body: Latest }> =>
      await w.call<Latest>(
        user,
        'GET',
        `/leagues/${w.fx.f.leagueA}/schedule-previews/latest`
      )
    // None yet.
    expect(await latest()).deep.include({ status: 200, body: null })
    const first = await build({ mode: 'full', existing: 'workAround' })
    const open = await latest()
    expect(open.status).equals(200)
    expect(open.body).deep.include({
      id: first.body.id,
      status: 'open',
      createdAt: first.body.createdAt,
      publishedAt: null
    })
    expect(open.body?.divisionIds).deep.equals(
      first.body.divisions.map(division => division.id)
    )
    // Published, it is still the latest, now with when it was published.
    await w.call<Publication>(
      101,
      'POST',
      `/schedule-previews/${first.body.id}/publications`,
      { option: 0, supportsScheduleSend: true }
    )
    const published = await latest()
    expect(published.body).include({ id: first.body.id, status: 'published' })
    expect(published.body?.publishedAt).a('string')
    // A later build is the latest.
    w.fx.f.advance(60_000)
    const second = await build({ mode: 'full', existing: 'workAround' })
    expect((await latest()).body).include({
      id: second.body.id,
      status: 'open'
    })
    // Not for someone who isn't an admin of the league.
    expect((await latest(102)).status).equals(403)
  })

  it('shows a blocking message, and no option, when no game fits', async () => {
    await w.call(101, 'PUT', `/venues/${w.venueId}/fields/${w.fieldId}`, {
      startsOn: '2027-03-06',
      endsOn: '2027-03-06',
      hours: [{ weekday: 6, start: '08:00', end: '09:00' }]
    })
    const built = await build({ mode: 'full', existing: 'workAround' })
    expect(built.status).equals(201)
    expect(built.body.options).deep.equals([])
    expect(built.body.blocking).equals(
      'not enough 50/70 field time to give every team 4 games'
    )
    expect(
      (
        await w.call(
          101,
          'POST',
          `/schedule-previews/${built.body.id}/publications`,
          {
            option: 0,
            supportsScheduleSend: true
          }
        )
      ).status
    ).equals(400)
  })

  it('builds and publishes on a field of a venue nobody has claimed', async () => {
    const harbor = await seedHarborField(w.fx)
    const settings = await w.fx.f.h.db
      .selectFrom('division_schedule_settings')
      .selectAll()
      .where('division_id', '=', w.fx.f.divisionA)
      .executeTakeFirstOrThrow()
    await w.fx.f.h.db
      .updateTable('division_schedule_settings')
      .set({ field_ids: [harbor] })
      .where('division_id', '=', settings.division_id)
      .execute()
    const chosen = await w.call<{
      fieldIds: string[]
      fields: Array<{ id: string; ours: boolean; ownerNames: string[] }>
    }>(101, 'PUT', `/leagues/${w.fx.f.leagueA}/schedule-setup`, {
      divisionIds: [w.fx.f.divisionA],
      fieldIds: [harbor]
    })
    expect(chosen.status).equals(200)
    expect(chosen.body.fieldIds).deep.equals([harbor])
    expect(chosen.body.fields.find(field => field.id === harbor)).deep.include({
      ours: false,
      ownerNames: []
    })
    const built = await build({ mode: 'full', existing: 'workAround' })
    expect(built.status).equals(201)
    expect(built.body.blocking).equals(null)
    expect(built.body.options.length).greaterThan(0)
    const option = built.body.options[0]
    expect(option.games.length).greaterThan(0)
    for (const game of option.games)
      expect(game.fieldId, game.key).equals(harbor)
    const published = await w.call<Publication>(
      101,
      'POST',
      `/schedule-previews/${built.body.id}/publications`,
      { option: 0, supportsScheduleSend: true }
    )
    expect(published.status).equals(200)
    expect(published.body.preview.status).equals('published')
    const games = await w.fx.f.h.db
      .selectFrom('games')
      .select(['field_id', 'venue', 'status'])
      .where('schedule_preview_id', '=', built.body.id)
      .execute()
    expect(games.length).equals(published.body.scheduled)
    expect(games.length).equals(option.games.length)
    for (const game of games)
      expect(game).deep.include({ field_id: harbor, venue: 'Harbor Field' })
  })

  it('builds a division stored as UTC in its field’s local time, and writes no zone', async () => {
    const divisionA = w.fx.f.divisionA
    const stored = async (): Promise<string> =>
      (
        await w.fx.f.h.db
          .selectFrom('divisions')
          .select('timezone')
          .where('id', '=', divisionA)
          .executeTakeFirstOrThrow()
      ).timezone
    // A division's stored zone, UTC, is not the zone of Field 1, New York.
    await forceDivisionZone(w.fx, divisionA, 'UTC')
    const sent = await w.call<{ id: string }>(
      101,
      'POST',
      '/relationship-requests',
      {
        kind: 'participation',
        teamId: w.fx.f.teamB,
        divisionId: divisionA,
        sender: { kind: 'division', id: divisionA },
        idempotencyKey: 'build-no-zone'
      }
    )
    expect(sent.status).equals(201)
    // A zone sent with a build is not part of it, and is ignored.
    await w.fx.f.h.db
      .updateTable('division_schedule_settings')
      .set({ prefer_game_on: 'weekdays' })
      .where('division_id', '=', w.fx.f.divisionA)
      .execute()
    const built = await build({
      mode: 'full',
      existing: 'workAround',
      timezone: 'America/Los_Angeles'
    })
    expect(built.status).equals(201)
    expect(await stored()).equals('UTC')
    expect(
      (
        await w.fx.f.h.db
          .selectFrom('group_requests')
          .select('status')
          .where('id', '=', sent.body.id)
          .executeTakeFirstOrThrow()
      ).status
    ).equals('pending')
    // The preview names each field's zone.
    expect(
      built.body.fields.map(field => [field.name, field.timezone])
    ).deep.equals([['Field 1', 'America/New_York']])
    // Weekday games meet divisionA's windows, 17:30–21:00 and from June 1
    // 18:00–21:00, read in Field 1's zone, New York, and the field's
    // 17:00–21:00 hours: 90 minutes, then 10 between. Read in UTC, a window
    // would end by 5:00 PM in New York and never meet the field's hours on a
    // weekday.
    const weekday = built.body.options[0].games
      .map(game => eventLocalFields(game.startAt, 'America/New_York'))
      .filter(local => {
        const day = new Date(`${local.date}T12:00:00Z`).getUTCDay()
        return day >= 1 && day <= 5
      })
    expect(weekday.length).greaterThan(0)
    for (const local of weekday)
      expect(
        local.date < '2027-06-01' ? ['17:30', '19:10'] : ['18:00', '19:40'],
        JSON.stringify(local)
      ).includes(local.time)
    // Published, each game carries its field's zone, not the division's.
    const published = await w.call<Publication>(
      101,
      'POST',
      `/schedule-previews/${built.body.id}/publications`,
      { option: 0, supportsScheduleSend: true }
    )
    expect(published.status).equals(200)
    const zones = await w.fx.f.h.db
      .selectFrom('games')
      .select('timezone')
      .where('schedule_preview_id', '=', built.body.id)
      .execute()
    expect(zones.length).greaterThan(0)
    for (const game of zones) expect(game.timezone).equals('America/New_York')
    expect(await stored()).equals('UTC')
  })
})
