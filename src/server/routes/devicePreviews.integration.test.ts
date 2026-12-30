import { expect } from 'chai'
import { describe, it } from 'mocha'

import { makeId } from '../../common/ids'
import {
  asPreparedPreview,
  asPreviewResult,
  asSchedulePreview,
  type PreviewRun,
  type SchedulePreview
} from '../../common/schedulePreviews'
import { buildSchedule, engineResult } from '../../common/scheduler/engine'
import { TEAM_TINTS } from '../../common/teamTints'
import { userIdOfGumbo } from '../../common/userId'
import { schedulerWorld } from '../../test/schedulerWorld'
import { hashToken } from '../auth/tokens'
import { completePreview, preparePreview } from '../autoScheduler/previews'
import type { Snapshot } from '../autoScheduler/snapshot'
import { runRunLeagues } from '../dev/fixtures/runLeagues'
import { realClock } from '../groups/requests'

/** Direct HTTP calls prove preparation does not compute and completion checks untrusted output. */
describe('device preview lifecycle', function () {
  this.timeout(120000)
  it('allows schedule-write API keys to prepare and complete but refuses read-only keys', async () => {
    const w = await schedulerWorld()
    const { h, leagueA } = w.fx.f
    try {
      const key = 'tsk_device_schedule_fixture'
      const id = makeId('userApiKey')
      await h.db
        .insertInto('user_api_keys')
        .values({
          id,
          user_id: userIdOfGumbo(101),
          name: 'Device scheduling fixture',
          token_hash: hashToken(key),
          secret_sealed: 'v1.unused',
          permissions: ['schedule:write']
        })
        .execute()
      const response = await h.request(
        'POST',
        `/leagues/${leagueA}/schedule-previews/preparations`,
        { supportsRunInput: true, mode: 'full', existing: 'workAround' },
        key
      )
      expect(response.status, await response.clone().text()).equals(201)
      const prepared = asPreparedPreview(await response.json())
      const result = engineResult(
        await buildSchedule({ input: prepared.input })
      )
      const path = `/schedule-previews/${prepared.id}/result`
      await h.db
        .updateTable('user_api_keys')
        .set({ permissions: ['schedule:read'] })
        .where('id', '=', id)
        .execute()
      expect((await h.request('PUT', path, result, key)).status).equals(403)
      await h.db
        .updateTable('user_api_keys')
        .set({ permissions: ['schedule:write'] })
        .where('id', '=', id)
        .execute()
      const completed = await h.request('PUT', path, result, key)
      expect(completed.status, await completed.clone().text()).equals(200)
      expect((await completed.json()).status).equals('open')
    } finally {
      await w.close()
    }
  })
  it('prepares a run of two leagues, stores a schedule with a short crossover, and refuses a run with a league the person does not administer', async () => {
    const w = await schedulerWorld()
    const { db } = w.fx.f.h
    try {
      const { accounts, ids } = await runRunLeagues({
        db,
        mailbox: 'testmailbox@example.test',
        nonce: 'a1b2c3d4'
      })
      const actor = {
        userId: accounts.admin.userId,
        scopes: [],
        isAdmin: false
      }
      const league = (
        key: string,
        division: string
      ): PreviewRun['leagues'][number] => ({
        leagueId: ids[`${key}League`],
        seasonId: ids[`${key}CurrentSeason`],
        divisionIds: [ids[`${key}Current${division}`]]
      })
      // Westside's five teams of 3 crossovers have 15 for Eastside's six, who
      // want 18.
      const run: PreviewRun = {
        leagues: [league('westside', 'Majors'), league('eastside', 'Minors')],
        groups: [
          {
            id: 'grp_majors',
            name: 'Majors',
            tint: TEAM_TINTS[0],
            divisionIds: [ids.westsideCurrentMajors, ids.eastsideCurrentMinors],
            interleagueGames: {
              [ids.westsideCurrentMajors]: 3,
              [ids.eastsideCurrentMinors]: 3
            },
            exhibition: false
          }
        ],
        countInBoth: true
      }
      const request = { mode: 'full', existing: 'workAround' } as const
      let refused: unknown
      await preparePreview(
        db,
        actor,
        ids.westsideLeague,
        {
          ...request,
          run: {
            ...run,
            leagues: [run.leagues[0], league('southside', 'Majors')]
          }
        },
        realClock
      ).catch((error: unknown) => {
        refused = error
      })
      expect(refused).includes({
        status: 403,
        message: 'Only an administrator of Southside a1b2c3d4 can schedule it'
      })
      const prepared = await preparePreview(
        db,
        actor,
        ids.westsideLeague,
        { ...request, run },
        realClock
      )
      const stored = await db
        .selectFrom('schedule_previews')
        .select(['league_id', 'input'])
        .where('id', '=', prepared.id)
        .executeTakeFirstOrThrow()
      expect(stored.league_id).equals(ids.westsideLeague)
      expect((stored.input as Snapshot).run).deep.equals(run)
      // The device knows the leagues only apart, and each league's fields.
      expect(prepared.input.leagues).deep.equals(['league:1', 'league:2'])
      const built = engineResult(await buildSchedule({ input: prepared.input }))
      // As it travels: through JSON and the upload's own cleaner.
      const sent = asPreviewResult(JSON.parse(JSON.stringify(built)))
      const preview = asSchedulePreview(
        await completePreview(db, actor, prepared.id, sent, realClock)
      )
      expect(preview.status).equals('open')
      const [best] = preview.options
      const crossed = best.games.filter(game => game.groupId != null)
      expect(crossed).length(15)
      const westTeams = new Set(
        prepared.input.divisions.find(
          division => division.id === ids.westsideCurrentMajors
        )!.participants
      )
      for (const game of crossed) {
        expect(westTeams.has(game.homeTeamId)).not.equals(
          westTeams.has(game.awayTeamId)
        )
        // On the home team's league's field.
        const key = westTeams.has(game.homeTeamId) ? 'westside' : 'eastside'
        expect([ids[`${key}Field1`], ids[`${key}Field2`]]).includes(
          game.fieldId
        )
      }
      const short = best.unmet.filter(line => line.groupId === 'grp_majors')
      expect(short.filter(line => line.message.includes('got 2 of 3'))).length(
        3
      )
      for (const line of short)
        expect(line.divisionId).equals(ids.eastsideCurrentMinors)
      const figures = best.fairness.map(
        ({ interleague, crossHome, crossAway }) => [
          interleague,
          crossHome! + crossAway!
        ]
      )
      expect(figures.filter(([count]) => count === 3)).length(8)
      for (const [count, places] of figures) expect(places).equals(count)
    } finally {
      await w.close()
    }
  })
  it('prepares without options, rejects invalid results, completes once and publishes', async () => {
    const w = await schedulerWorld()
    const { f } = w.fx
    try {
      const response = await f.h.request(
        'POST',
        `/leagues/${f.leagueA}/schedule-previews/preparations`,
        { supportsRunInput: true, mode: 'full', existing: 'workAround' },
        101
      )
      expect(response.status).equals(201)
      const prepared = asPreparedPreview(await response.json())
      const row = await f.h.db
        .selectFrom('schedule_previews')
        .selectAll()
        .where('id', '=', prepared.id)
        .executeTakeFirstOrThrow()
      expect(row.status).equals('building')
      expect(row.options).deep.equals([])
      expect(
        (
          await f.h.request(
            'POST',
            `/schedule-previews/${prepared.id}/publications`,
            { option: 0, supportsScheduleSend: true },
            101
          )
        ).status
      ).equals(409)
      const result = engineResult(
        await buildSchedule({ input: prepared.input })
      )
      expect(result.options.length).greaterThan(0)
      const path = `/schedule-previews/${prepared.id}/result`
      expect((await f.h.request('PUT', path, result, 102)).status).equals(403)
      const first = result.options[0].games[0]
      for (const bad of [
        { ...first, fieldId: 'fld_unselected' },
        { ...first, awayTeamId: first.homeTeamId },
        { ...first, endAt: first.startAt },
        { ...first, startAt: 'invalid' },
        { ...first, size: '60/90' },
        { ...first, key: '', startAt: first.startAt }
      ]) {
        const rejected = await f.h.request(
          'PUT',
          path,
          { options: [{ games: [bad] }], blocking: null },
          101
        )
        expect(rejected.status, await rejected.text()).equals(400)
      }
      expect(
        (
          await f.h.request(
            'PUT',
            path,
            { options: [{ games: [first, first] }], blocking: null },
            101
          )
        ).status
      ).equals(400)
      const accepted = await f.h.request('PUT', path, result, 101)
      expect(accepted.status, await accepted.clone().text()).equals(200)
      const preview = (await accepted.json()) as SchedulePreview
      expect(preview.status).equals('open')
      // Stored as sent, under keys the server made.
      const unkeyed = (games: Array<{ key: string }>): unknown[] =>
        games.map(({ key: _key, ...game }) => game)
      expect(unkeyed(preview.options[0].games)).deep.equals(
        unkeyed(result.options[0].games)
      )
      // Each row as sent, with the two keys an installed app still reads.
      expect(preview.options[0].fairness).deep.equals(
        result.options[0].fairness.map(row => ({
          ...row,
          exhibitionTeam: false,
          exhibitionGames: 0
        }))
      )
      expect(
        await (await f.h.request('PUT', path, result, 101)).json()
      ).deep.equals(preview)
      expect(
        (
          await f.h.request(
            'PUT',
            path,
            { options: [], blocking: 'different' },
            101
          )
        ).status
      ).equals(409)
      expect(
        (
          await f.h.request(
            'POST',
            `/schedule-previews/${prepared.id}/publications`,
            { option: 0, supportsScheduleSend: true },
            101
          )
        ).status
      ).equals(200)
    } finally {
      await w.close()
    }
  })
})
