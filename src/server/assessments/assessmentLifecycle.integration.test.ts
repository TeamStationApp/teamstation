import { once } from 'node:events'
import type { AddressInfo } from 'node:net'

import { expect } from 'chai'
import express from 'express'
import { sql } from 'kysely'
import { afterEach, beforeEach, describe, it } from 'mocha'

import type {
  AssessmentDetail,
  AssessmentPersonDetail,
  AssessmentResult,
  AssessmentResults
} from '../../common/leagueAssessments'
import type { SearchPersonResult } from '../../common/search/types'
import { userIdOfGumbo } from '../../common/userId'
import { testDatabaseUrl } from '../../migrate/testDatabase'
import {
  actor,
  DEMO_SEASON,
  demoLocality,
  type GroupFixture,
  groupFixture,
  seasonOfLeagueA
} from '../../test/groupFixtures'
import { insertFixtureUsers } from '../../test/insertFixtureUsers'
import { recordStatements } from '../../test/pgStatements'
import { afterCommitsSettled, atomic } from '../db/atomic'
import { makeDatabase } from '../db/database'
import { rolesReadIn } from '../db/readOnce'
import { imageUrl } from '../media/imageUrls'
import { withActor } from '../middleware/withAuth'
import { errorHandler } from '../middleware/withErrors'
import { registerLeagueAssessmentRoutes } from '../routes/leagueAssessments'
import { searchOnce } from '../search/engine'
import { eligibleAssessorOne } from './access'
import { readAssessmentPeople } from './people'
import {
  readAssessment,
  readAssessmentResults,
  readDraftSource
} from './results'

const ratings = [
  {
    id: 'infield',
    letter: 'A',
    name: 'Infield',
    description: '',
    type: 'integer',
    minimum: 0,
    maximum: 5
  },
  {
    id: 'throwing',
    letter: 'B',
    name: 'Throwing',
    description: '',
    type: 'decimal',
    minimum: 0,
    maximum: 5
  },
  {
    id: 'composite',
    letter: 'C',
    name: 'Composite',
    description: '',
    type: 'formula',
    formula: '=(a+B)/2'
  },
  { id: 'note', letter: 'D', name: 'Field note', description: '', type: 'text' }
]
/**
 * The statements of one list request's transaction, from its `begin` to its
 * `commit`, whatever the league's or the person's number of assessments.
 */
const LIST_STATEMENTS = 10
const first = userIdOfGumbo(103)
const second = userIdOfGumbo(104)
const player = userIdOfGumbo(106)

describe('league player assessment HTTP lifecycle', function () {
  this.timeout(120000)
  let f: GroupFixture
  let base: string
  let version: number
  const send = async (
    method: string,
    suffix: string,
    body?: unknown,
    user = 101,
    status = 200
  ): Promise<string> => {
    const response = await f.h.request(method, base + suffix, body, user)
    const text = await response.text()
    expect(response.status, text).eq(status)
    return text
  }
  const write = async (
    method: string,
    suffix: string,
    details: Record<string, unknown>,
    status = 200
  ): Promise<void> => {
    const answer = await send(
      method,
      suffix,
      { version, ...details },
      101,
      status
    )
    if (status === 200)
      version = (JSON.parse(answer) as { version: number }).version
  }
  const read = async (user = 101): Promise<AssessmentResults> =>
    JSON.parse(
      await send('GET', '/results', undefined, user)
    ) as AssessmentResults
  const entry = async (
    user: number,
    skill: string,
    value: unknown,
    expected = 0,
    status = 200,
    p = player
  ): Promise<string> =>
    await send(
      'PUT',
      `/entries/${p}/${skill}`,
      { value, version: expected },
      user,
      status
    )
  const include = async (
    assessor: string,
    included: boolean,
    expected: number,
    admin = 101,
    status = 200
  ): Promise<string> =>
    await send(
      'PUT',
      `/inclusions/${player}/${assessor}`,
      { included, version: expected },
      admin,
      status
    )
  beforeEach(async () => {
    f = await groupFixture()
    await seasonOfLeagueA(f)
    for (const [i, userId] of [first, second].entries()) {
      await f.h.db
        .insertInto('league_members')
        .values({ id: `alm_${i}`, league_id: f.leagueA, user_id: userId })
        .execute()
    }
    for (const [index, userId] of [player, second].entries()) {
      await f.h.db
        .insertInto('memberships')
        .values({
          id: 'assessment-player-' + index,
          team_id: f.teamA,
          user_id: userId,
          is_player: true
        })
        .execute()
    }
    const path = `/leagues/${f.leagueA}/assessments`
    base = path
    await send(
      'POST',
      '',
      { id: 'day-one', seasonId: DEMO_SEASON, name: 'Saturday' },
      101,
      201
    )
    base += '/day-one'
    version = 0
  })
  afterEach(async () => {
    await f?.h.close()
  })

  it('keeps a multiword given name together under the assessor’s name permissions', async () => {
    await f.h.db
      .updateTable('users')
      .set({
        first_name: 'Byung Ho',
        last_name: 'Park',
        display_name: 'Byung Ho Park'
      })
      .where('id', '=', player)
      .execute()
    await write('PUT', '/rubric', { ratings })
    await write('PUT', `/players/${player}`, { number: 7 })
    await write('PUT', `/assessors/${first}`, {})
    await write('PATCH', '', { state: 'open' })
    const row = (await read(103)).players[0]
    expect(row).includes({
      firstName: 'Byung Ho',
      lastName: 'P',
      name: 'Byung Ho P'
    })
  })

  it('assigns only league-associated assessors whose account can sign in, with or without a team', async () => {
    // A league member on no team, whose account signs in, is accepted.
    await write('PUT', `/assessors/${first}`, {})
    // A league member and player who cannot sign in is refused.
    await f.h.db
      .updateTable('users')
      .set({ login_enabled: false })
      .where('id', '=', second)
      .execute()
    await write('PUT', `/assessors/${second}`, {}, 400)
    // Somebody of another league, who signs in, is refused too.
    await write('PUT', `/assessors/${userIdOfGumbo(102)}`, {}, 400)
    expect((await read()).assessment.assessors.map(a => a.userId)).deep.eq([
      first
    ])
  })

  it('keeps an empty sheet editable after a real note is cleared, with the ratings locked from the start', async () => {
    await write('PUT', '/rubric', { ratings })
    expect((await read()).assessment.rubricLocked).eq(false)
    await write('PUT', `/players/${player}`, { number: 8 })
    await write('PUT', `/assessors/${first}`, {})
    await write('PATCH', '', { state: 'closed' }, 409)
    await write('PATCH', '', { state: 'completed' }, 409)
    await write('PATCH', '', { state: 'open' })
    for (const [field, value] of [
      ['note', null],
      ['note', ''],
      ['infield', null]
    ] as const) {
      expect(JSON.parse(await entry(103, field, value))).deep.eq({ version: 0 })
    }
    await entry(103, 'note', null, 1, 409)
    const untouched = await read(103)
    expect(untouched.assessment).includes({
      started: false,
      rubricLocked: true,
      lastPlayerId: null
    })
    expect(
      await f.h.db
        .selectFrom('assessment_entries')
        .select('rating_id')
        .where('assessment_id', '=', 'day-one')
        .execute()
    ).deep.eq([])
    // Starting locked the ratings before any entry: a save is refused and changes nothing.
    const stored = untouched.assessment.rubric
    const locked = JSON.parse(
      await send(
        'PUT',
        '/rubric',
        {
          version,
          ratings: [{ ...ratings[0], maximum: 7 }, ...ratings.slice(1)]
        },
        101,
        409
      )
    ) as { message: string }
    expect(locked.message).eq(
      'This assessment has started, so its ratings are locked. Duplicate the setup to revise them.'
    )
    expect((await read(103)).assessment.rubric).deep.eq(stored)
    expect(JSON.parse(await entry(103, 'note', 'Clean throw'))).deep.eq({
      version: 1
    })
    expect(JSON.parse(await entry(103, 'note', '', 1))).deep.eq({ version: 2 })
    expect(JSON.parse(await entry(103, 'note', null, 1))).deep.eq({
      version: 2
    })
    const cleared = await read(103)
    expect(cleared.assessment).includes({
      started: true,
      rubricLocked: true,
      lastPlayerId: player
    })
    expect(
      cleared.players[0].observations.find(o => o.assessorId === first)
    ).deep.include({ note: null })
    await write('PUT', '/rubric', { ratings }, 409)
  })

  it('removes a rated player only when told to discard their entries, deleting them and their inclusions in the same change', async () => {
    const left = async (
      table: 'assessment_entries' | 'assessment_inclusions'
    ): Promise<number> =>
      (
        await f.h.db
          .selectFrom(table)
          .select('player_id')
          .where('assessment_id', '=', 'day-one')
          .where('player_id', '=', player)
          .execute()
      ).length
    await write('PUT', '/rubric', { ratings })
    await write('PUT', `/players/${player}`, { number: 8 })
    await write('PUT', `/assessors/${first}`, {})
    await write('PUT', `/assessors/${second}`, {})
    await write('PATCH', '', { state: 'open' })
    await entry(103, 'infield', 4)
    await entry(104, 'note', 'Quick feet')
    await include(first, false, 0)
    expect([
      await left('assessment_entries'),
      await left('assessment_inclusions')
    ]).deep.eq([2, 1])
    // Without the flag, and for an assessor, saved entries still refuse it.
    await write('DELETE', `/players/${player}`, {}, 409)
    await write('DELETE', `/players/${player}`, { discardEntries: false }, 409)
    await write('DELETE', `/assessors/${first}`, {}, 409)
    await write('DELETE', `/assessors/${first}`, { discardEntries: true }, 400)
    await write('DELETE', `/players/${player}`, { discardEntries: 'yes' }, 400)
    await write('PUT', `/players/${player}`, { discardEntries: true }, 400)
    await write(
      'DELETE',
      `/players/${player}`,
      { discardEntries: true, version: version - 1 },
      409
    )
    const before = version
    await write('DELETE', `/players/${player}`, { discardEntries: true })
    expect(version).eq(before + 1)
    expect([
      await left('assessment_entries'),
      await left('assessment_inclusions')
    ]).deep.eq([0, 0])
    const after = await read()
    expect(after.players).deep.eq([])
    expect(after.assessment.assessors).length(2)
    // A closed assessment refuses the removal either way.
    await write('PUT', `/players/${player}`, { number: 9 })
    await entry(103, 'infield', 3)
    await write('PATCH', '', { state: 'closed' })
    await write('DELETE', `/players/${player}`, { discardEntries: true }, 409)
    await write('DELETE', `/players/${player}`, {}, 409)
    expect(await left('assessment_entries')).eq(1)
    expect((await read()).players.map(p => p.userId)).deep.eq([player])
  })

  it('narrows the results to the players asked for, under the same access, reading only their entries', async () => {
    await write('PUT', '/rubric', { ratings })
    await write('PUT', `/players/${player}`, { number: 8 })
    await write('PUT', `/players/${second}`, { number: 9 })
    await write('PUT', `/assessors/${first}`, {})
    await write('PATCH', '', { state: 'open' })
    await entry(103, 'infield', 4)
    await entry(103, 'note', 'Quick feet', 0, 200, second)
    const narrowed = async (
      ids: string[],
      user = 101
    ): Promise<AssessmentResults> =>
      JSON.parse(
        await send(
          'GET',
          '/results?' + ids.map(id => 'player=' + id).join('&'),
          undefined,
          user
        )
      ) as AssessmentResults
    const rated = (answer: AssessmentResults): string[] =>
      answer.players
        .filter(p =>
          p.observations.some(o => Object.keys(o.versions).length > 0)
        )
        .map(p => p.userId)
    const one = await narrowed([player])
    expect(one.players.map(p => p.userId)).deep.eq([player])
    expect(one.assessment.players.map(p => p.userId)).deep.eq([player])
    // The narrowed answer still counts the whole roster.
    expect(one.assessment.playerCount).eq(2)
    expect((await read()).assessment.playerCount).eq(2)
    expect(rated(one)).deep.eq([player])
    const other = await narrowed([second])
    expect(other.players.map(p => p.userId)).deep.eq([second])
    expect(other.players[0].observations[0].note).eq('Quick feet')
    expect(rated(other)).deep.eq([second])
    // Both, a repeat, and an id the assessment does not hold.
    const both = await narrowed([second, player, player, userIdOfGumbo(102)])
    expect(both.players.map(p => p.userId).sort()).deep.eq(
      [player, second].sort()
    )
    expect(both.assessment.playerCount).eq(2)
    // Leaving the filter out keeps the whole answer.
    expect((await read()).players.map(p => p.userId).sort()).deep.eq(
      [player, second].sort()
    )
    // The same access as the whole results: an assessor of the league may
    // read them, someone of another league is told there is none.
    expect((await narrowed([player], 103)).players).length(1)
    await send('GET', `/results?player=${player}`, undefined, 102, 404)
    await send('GET', '/results', undefined, 102, 404)
    // An empty id, or the filter on an export, is refused with why.
    await send('GET', '/results?player=', undefined, 101, 400)
    await send(
      'GET',
      `/results?player=${player}&format=csv`,
      undefined,
      101,
      400
    )
  })

  it('saves an entry with no reviewed definition and reads a stored rubric without the retired review flag', async () => {
    await write('PUT', '/rubric', { ratings })
    await write('PUT', `/players/${player}`, { number: 8 })
    await write('PUT', `/assessors/${first}`, {})
    await write('PATCH', '', { state: 'open' })
    // A rubric saved before the start lock may still carry the old flag.
    await f.h.db
      .updateTable('league_assessments')
      .set({
        rubric: JSON.stringify(
          ratings.map(r => ({ ...r, requiresReviewedDefinition: true }))
        )
      })
      .where('id', '=', 'day-one')
      .execute()
    expect(JSON.parse(await entry(103, 'infield', 3))).deep.eq({ version: 1 })
    const read103 = await read(103)
    for (const row of read103.assessment.rubric)
      expect(row).not.to.have.property('requiresReviewedDefinition')
    expect(read103.players[0].observations[0].scores.infield).deep.include({
      value: 3
    })
  })
  it('retains individual observations and notes, pools included calculated values, and permanently closes after corrections', async () => {
    await write('PATCH', '', { state: 'open' }, 400)
    await write('PUT', '/rubric', { ratings })
    await write(
      'PUT',
      '/rubric',
      { ratings: [...ratings, { ...ratings[3], letter: 'E', id: 'other' }] },
      400
    )
    await write(
      'PUT',
      '/rubric',
      {
        ratings: ratings.map(r =>
          r.id === 'throwing' ? { ...r, type: 'text' } : r
        )
      },
      400
    )
    await write('PUT', `/players/${player}`, { number: 108 })
    await write('PUT', `/players/${second}`, { number: 108 }, 409)
    await write('PUT', `/players/${second}`, { number: null })
    await write('POST', '/numbering', {})
    await write('PUT', `/assessors/${first}`, {})
    await write('PUT', `/assessors/${second}`, {})
    await write('PUT', `/assessors/${userIdOfGumbo(102)}`, {}, 400)
    await write('PUT', `/players/${userIdOfGumbo(102)}`, { number: null }, 400)
    await entry(103, 'infield', 4, 0, 409)
    await write('PATCH', '', { state: 'open' })
    await entry(101, 'infield', 3, 0, 403)
    await entry(103, 'infield', 2.5, 0, 400)
    await entry(103, 'throwing', 3.11, 0, 400)
    await entry(103, 'composite', 4, 0, 400)
    const queued = { value: 5, version: 0, expectedAssessorId: first }
    await send('PUT', `/entries/${player}/infield`, queued, 104, 403)
    await send('PUT', `/entries/${player}/infield`, queued, 103)
    await entry(103, 'infield', 5)
    const stale = JSON.parse(await entry(103, 'infield', 2, 0, 409))
    expect(stale.details).deep.eq({
      reason: 'entryVersion',
      value: 5,
      version: 1
    })
    await entry(103, 'throwing', 3)
    await entry(104, 'infield', 3)
    await entry(104, 'throwing', 3)
    await entry(104, 'note', 'First line\nSecond line')
    await entry(104, 'infield', 0, 0, 200, second)
    await write('PUT', '/rubric', { ratings }, 409)
    await write('DELETE', `/players/${player}`, {}, 409)
    const results = await read(103)
    expect(results.assessment).includes({
      state: 'open',
      started: true,
      rubricLocked: true,
      assigned: true,
      lastRatingId: 'throwing',
      lastPlayerId: player,
      myRatedPlayerCount: 1
    })
    expect((await read(104)).assessment.myRatedPlayerCount).eq(2)
    expect((await read(101)).assessment.myRatedPlayerCount).eq(undefined)
    const row = (result: AssessmentResults): AssessmentResult =>
      result.players.find(p => p.userId === player)!
    expect(row(results).combined.composite).deep.eq({
      value: 3.5,
      contributors: 2
    })
    expect(row(results).observed).eq(2)
    expect(
      results.players.find(p => p.userId === second)?.combined.infield.value
    ).eq(0)
    await include(second, false, 0, 103, 403)
    await include(second, false, 0)
    const changed = row(await read(104))
    expect(changed.combined.composite).deep.eq({ value: 4, contributors: 1 })
    expect(changed.observations.find(o => o.assessorId === second)).includes({
      included: false,
      note: 'First line\nSecond line'
    })
    await include(first, false, 0)
    expect(row(await read()).combined.infield).deep.eq({
      value: null,
      contributors: 0
    })
    expect(row(await read()).observed).eq(2)
    await include(first, true, 1)
    await include(second, true, 1)
    expect(row(await read()).combined.composite.value).eq(3.5)
    await write('PATCH', '', { state: 'completed' }, 409)
    await entry(103, 'throwing', 4.1, 1)
    await entry(103, 'throwing', 2, 1, 409)
    await entry(103, 'infield', null, 1)
    await include(second, false, 2)
    expect(row(await read()).combined.composite).deep.eq({
      value: null,
      contributors: 0
    })
    expect(
      await send('GET', '/results?format=csv&search=108', undefined, 101)
    ).contains('Second line')
    const exported = JSON.parse(
      await send('GET', '/results?format=csv-json&search=108', undefined, 101)
    ) as { csv: string }
    expect(exported.csv).equals(
      await send('GET', '/results?format=csv&search=108', undefined, 101)
    )
    await send('GET', '/results?format=csv-json', undefined, 103, 403)
    await send('GET', '/results?format=csv', undefined, 103, 403)
    await write('PATCH', '', { state: 'closed' })
    const closed = (await read()).assessment
    expect(closed.closedAt).is.a('string')
    expect(closed.closedBy).is.a('string')
    await entry(104, 'note', 'Late edit', 1, 409)
    await include(second, true, 3, 101, 409)
    await write('PATCH', '', { state: 'open' }, 409)
    await write('PUT', `/players/${player}`, { number: 2 }, 409)
  })

  it('limits access by league, duplicates setup with stable rating IDs and empty scores, and keeps days independent', async () => {
    await send('GET', '', undefined, 102, 404)
    await send('PATCH', '', { version: 0, name: 'Other' }, 102, 403)
    await send('GET', '', undefined, 106, 404)
    await f.h.db
      .insertInto('scope_roles')
      .values({
        id: 'coach-assessment',
        user_id: player,
        role: 'coach',
        scope_type: 'team',
        scope_id: f.teamA
      })
      .execute()
    // A coach of the league's teams reads no assessment of it.
    await send('GET', '', undefined, 106, 404)
    await entry(106, 'infield', 1, 0, 403)
    await write('PUT', '/rubric', { ratings })
    await write('PUT', `/assessors/${first}`, {})
    await write('PUT', `/players/${player}`, { number: 108 })
    await write('PUT', `/players/${player}`, { number: 108 })
    await write('PATCH', '', { state: 'open' })
    await entry(103, 'infield', 2)
    const original = base
    base = base.slice(0, base.lastIndexOf('/'))
    await send(
      'POST',
      '',
      {
        id: 'day-two',
        seasonId: DEMO_SEASON,
        name: 'Sunday',
        copyFrom: 'day-one'
      },
      101,
      201
    )
    await send(
      'POST',
      '',
      {
        id: 'day-two',
        seasonId: DEMO_SEASON,
        name: 'Sunday',
        copyFrom: 'day-one'
      },
      101,
      201
    )
    const list = JSON.parse(await send('GET', '', undefined, 103)) as {
      assessments: AssessmentDetail[]
    }
    expect(list.assessments.map(a => a.id)).deep.eq(['day-two', 'day-one'])
    base += '/day-two'
    version = 0
    const copy = (await read()).assessment
    expect(copy.rubric.map(r => r.id)).deep.eq(ratings.map(r => r.id))
    expect(copy.assessors.map(s => s.userId)).deep.eq([first])
    expect(copy.players).deep.eq([])
    await write('PUT', `/players/${second}`, { number: 108 })
    await write('PATCH', '', { state: 'open' })
    await entry(103, 'infield', 4, 0, 200, second)
    expect((await read()).players[0].combined.infield.value).eq(4)
    base = original
    expect((await read()).players[0].combined.infield.value).eq(2)
  })

  it('restores the closed sheet and rejects stale writes after restarting the API and its database pool', async () => {
    await write('PUT', '/rubric', { ratings })
    await write('PUT', `/assessors/${first}`, {})
    await write('PUT', `/players/${player}`, { number: 108 })
    await write('PATCH', '', { state: 'open' })
    const cluster = new URL(testDatabaseUrl)
    const dbName = await sql<{
      name: string
    }>`select current_database() as name`.execute(f.h.db)
    cluster.pathname = '/' + dbName.rows[0].name

    const run = async (
      exercise: (origin: string) => Promise<void>
    ): Promise<void> => {
      const db = makeDatabase(cluster.href)
      const app = express()
      app.use(express.json(), withActor(db))
      const router = express.Router()
      registerLeagueAssessmentRoutes(router, db, f.h.space)
      app.use('/api/v1', router, errorHandler)
      const api = app.listen(0, '127.0.0.1')
      try {
        await once(api, 'listening')
        await exercise(
          `http://127.0.0.1:${(api.address() as AddressInfo).port}/api/v1${base}`
        )
      } finally {
        await new Promise<void>((resolve, reject) =>
          api.close(err => {
            err == null ? resolve() : reject(err)
          })
        )
        await db.destroy()
      }
    }
    const headers = (id: number): Record<string, string> => ({
      authorization: 'Bearer ' + f.h.tokens.get(id)!,
      'content-type': 'application/json'
    })
    await run(async origin => {
      const saved = await fetch(origin + `/entries/${player}/infield`, {
        method: 'PUT',
        headers: headers(103),
        body: JSON.stringify({ version: 0, value: 0 })
      })
      expect(saved.status).eq(200)
      const closed = await fetch(origin, {
        method: 'PATCH',
        headers: headers(101),
        body: JSON.stringify({ version, state: 'closed' })
      })
      expect(closed.status).eq(200)
    })
    await run(async origin => {
      const res = await fetch(origin + '/results', { headers: headers(103) })
      expect(res.status).eq(200)
      const restored = (await res.json()) as AssessmentResults
      expect(restored.assessment.state).eq('closed')
      expect(restored.players[0].combined.infield).deep.eq({
        value: 0,
        contributors: 1
      })
      const stale = await fetch(origin + `/entries/${player}/infield`, {
        method: 'PUT',
        headers: headers(103),
        body: JSON.stringify({ version: 1, value: 5 })
      })
      expect(stale.status).eq(409)
    })
  })

  it('serializes a queued save with closure and refuses a stale sheet after the close commits', async () => {
    await write('PUT', '/rubric', { ratings })
    await write('PUT', `/assessors/${first}`, {})
    await write('PUT', `/players/${player}`, { number: 2 })
    await write('PATCH', '', { state: 'open' })
    const [closed, writer] = await Promise.all([
      f.h.request('PATCH', base, { version, state: 'closed' }, 101),
      f.h.request(
        'PUT',
        base + `/entries/${player}/infield`,
        { version: 0, value: 2 },
        103
      )
    ])
    expect(closed.status).eq(200)
    expect([200, 409]).includes(writer.status)
    expect((await read()).players[0].combined.infield.value).eq(
      writer.status === 200 ? 2 : null
    )
    await entry(103, 'infield', 3, writer.status === 200 ? 1 : 0, 409)
  })

  it('lists whether each assessment is the reader’s to rate, filtered by state, in one transaction of a pinned statement count that reads the roles once', async () => {
    const { db } = f.h
    await write('PUT', '/rubric', { ratings })
    await write('PUT', `/players/${player}`, { number: 7 })
    await write('PUT', `/assessors/${first}`, {})
    await write('PATCH', '', { state: 'open' })
    interface Listed {
      assessments: Array<{ id: string; state: string; assigned: boolean }>
    }
    /** One list request, and the statements of its own transaction. */
    const list = async (
      league: string,
      user: number,
      query = ''
    ): Promise<{ answer: Listed; statements: string[] }> => {
      let pooled: unknown = 'unread'
      await afterCommitsSettled()
      const { result, sent } = await recordStatements(
        async () => {
          const response = await f.h.request(
            'GET',
            `/leagues/${league}/assessments${query}`,
            undefined,
            user
          )
          const text = await response.text()
          expect(response.status, text).eq(200)
          return JSON.parse(text) as Listed
        },
        {
          hold: statement => {
            // The request's caches are its transaction's, never the pool's.
            if (statement.text.includes('from "league_assessments" as "a"'))
              pooled = rolesReadIn(db)
            return undefined
          }
        }
      )
      expect(pooled, 'the list ran').not.eq('unread')
      expect(pooled, 'no roles cached on the shared pool').eq(undefined)
      // The transaction the list's own read ran in, begin to commit.
      const read = sent.findIndex(each =>
        each.text.includes('from "league_assessments" as "a"')
      )
      const pid = sent[read].pid
      const mine = sent.filter(each => each.pid === pid)
      let begin = mine.indexOf(sent[read])
      while (begin > 0 && !/^begin/i.test(mine[begin].text)) begin--
      expect(mine[begin].text, 'the list runs in a transaction').match(
        /^begin/i
      )
      const statements: string[] = []
      for (const each of mine.slice(begin)) {
        statements.push(each.text)
        if (/^(commit|rollback)/i.test(each.text)) break
      }
      return { answer: result, statements }
    }
    const assignedOf = (answer: Listed): Record<string, boolean> =>
      Object.fromEntries(answer.assessments.map(a => [a.id, a.assigned]))

    // The assigned, eligible assessor; an admin who is not assigned.
    const one = await list(f.leagueA, 103, '?state=open')
    expect(assignedOf(one.answer)).deep.eq({ 'day-one': true })
    expect(assignedOf((await list(f.leagueA, 101)).answer)).deep.eq({
      'day-one': false
    })
    // Pinned: begin, the actor, the roles, the access probes, the
    // eligibility read, the list, commit.
    expect(one.statements, one.statements.join('\n')).has.lengthOf(
      LIST_STATEMENTS
    )
    // The roles and the account are read once however many checks ask.
    const reads = (statements: string[], pattern: RegExp): number =>
      statements.filter(each => pattern.test(each)).length
    expect(
      reads(
        one.statements,
        /^select "user_id", "scope_type", "scope_id", "role" from "scope_roles"/
      )
    ).eq(1)
    expect(
      reads(
        one.statements,
        /^select "is_admin", "disabled_at", "merged_into", "login_enabled" from "users"/
      )
    ).eq(1)
    expect(reads(one.statements, /pg_advisory/)).eq(0)

    // Assigned, but not eligible: a site admin, who can read the list, put
    // on it directly with no tie to the league (`eligibleAssessorOne`).
    await db
      .insertInto('assessment_assessors')
      .values({ assessment_id: 'day-one', user_id: userIdOfGumbo(105) })
      .execute()
    expect(
      await db
        .selectFrom('users')
        .select('id')
        .where('id', '=', userIdOfGumbo(105))
        .where(eligibleAssessorOne(f.leagueA))
        .executeTakeFirst()
    ).eq(undefined)
    expect(assignedOf((await list(f.leagueA, 105)).answer)).deep.eq({
      'day-one': false
    })

    // 20 closed assessments of 300 players each: `state=open` answers only
    // the open one, at the same statements.
    const crowd = Array.from({ length: 300 }, (_, i) => 2001 + i)
    await insertFixtureUsers(
      db,
      crowd.map(id => ({
        id,
        legacyId: 'usr_crowd_' + id,
        display_name: 'Demo Crowd ' + id,
        first_name: 'Demo',
        last_name: 'Crowd ' + id
      }))
    )
    for (let n = 0; n < 20; n++) {
      const id = 'closed-' + n
      await db
        .insertInto('league_assessments')
        .values({
          id,
          league_id: f.leagueA,
          season_id: DEMO_SEASON,
          name: 'Closed ' + n,
          state: 'closed',
          rubric: JSON.stringify(ratings),
          closed_at: new Date(),
          closed_by: userIdOfGumbo(101)
        })
        .execute()
      await db
        .insertInto('assessment_players')
        .values(
          crowd.map((gumbo, i) => ({
            assessment_id: id,
            user_id: userIdOfGumbo(gumbo),
            number: i
          }))
        )
        .execute()
      await db
        .insertInto('assessment_assessors')
        .values({ assessment_id: id, user_id: first })
        .execute()
    }
    const many = await list(f.leagueA, 103, '?state=open')
    expect(many.answer.assessments.map(a => a.id)).deep.eq(['day-one'])
    expect(many.statements).deep.eq(one.statements)
    const all = await list(f.leagueA, 103)
    expect(all.answer.assessments).has.lengthOf(21)
    expect(all.statements).has.lengthOf(LIST_STATEMENTS)
    // A state it does not take answers 400 naming it.
    const refused = await f.h.request(
      'GET',
      `/leagues/${f.leagueA}/assessments?state=open&state=bogus`,
      undefined,
      103
    )
    expect(refused.status).eq(400)
    expect(await refused.text()).includes('bogus')

    // The same person in 10 leagues: each league's list costs the same.
    const leagues: string[] = []
    for (let n = 0; n < 9; n++) {
      const response = await f.h.request(
        'POST',
        '/leagues',
        {
          name: 'Demo League ' + n,
          idempotencyKey: 'list-league-' + n,
          locality: demoLocality,
          timezone: 'UTC'
        },
        101
      )
      expect(response.status, await response.clone().text()).eq(201)
      const league = ((await response.json()) as { id: string }).id
      leagues.push(league)
      await db
        .insertInto('league_members')
        .values({ id: 'list_lm_' + n, league_id: league, user_id: first })
        .execute()
      await db
        .insertInto('seasons')
        .values({
          id: 'szn_of_' + league,
          league_id: league,
          name: 'Demo Fall',
          starts_on: '2027-09-01',
          ends_on: '2027-11-30',
          timezone: 'UTC'
        })
        .execute()
      await db
        .insertInto('league_assessments')
        .values({
          id: 'open-' + n,
          league_id: league,
          season_id: 'szn_of_' + league,
          name: 'Open ' + n,
          state: 'open',
          rubric: JSON.stringify(ratings)
        })
        .execute()
      await db
        .insertInto('assessment_assessors')
        .values({ assessment_id: 'open-' + n, user_id: first })
        .execute()
    }
    for (const league of [f.leagueA, ...leagues]) {
      const each = await list(league, 103, '?state=open')
      expect(
        each.answer.assessments.map(a => a.assigned),
        league
      ).deep.eq([true])
      expect(each.statements, league).has.lengthOf(LIST_STATEMENTS)
    }
  })

  it('S1: answers the added people’s pictures and Search’s lines in a fixed number of statements, and nowhere else', async () => {
    const { db } = f.h
    const admin = actor(101)
    const avatar = 'images/user/' + '0123456789abcdef'.repeat(2)
    await db
      .updateTable('users')
      .set({ avatar_path: avatar })
      .where('id', '=', player)
      .execute()
    await write('PUT', '/rubric', { ratings })
    await write('PUT', `/players/${player}`, { number: 7 })
    await write('PUT', `/players/${second}`, { number: 8 })
    await write('PUT', `/assessors/${first}`, {})
    const people = async (
      role: string,
      user = 101,
      status = 200
    ): Promise<AssessmentPersonDetail[]> => {
      const text = await send(
        'GET',
        '/people?role=' + role,
        undefined,
        user,
        status
      )
      return status === 200
        ? (JSON.parse(text) as { people: AssessmentPersonDetail[] }).people
        : []
    }
    const players = await people('player')
    expect(players.map(row => row.userId).sort()).deep.eq(
      [player, second].sort()
    )
    const raines = players.find(row => row.userId === player)!
    expect(raines.avatarUrl).eq(imageUrl(f.h.space, avatar))
    expect(players.find(row => row.userId === second)?.avatarUrl).eq(null)
    // The same picture and associations line the Search screen draws.
    const searched = await searchOnce(
      db,
      admin,
      { text: 'Tim Raines', location: null, mode: 'all' },
      { space: f.h.space, jevBaseUrl: '', log: () => undefined }
    )
    const shown = searched.results.find(
      (r): r is SearchPersonResult => r.kind === 'person' && r.userId === player
    )
    expect(shown, 'Search finds the player').not.eq(undefined)
    expect(raines).deep.eq({
      userId: player,
      avatarUrl: shown?.avatarUrl,
      associations: shown?.associations
    })
    expect(raines.associations).includes('Demo Hawks')
    const assessors = await people('assessor')
    expect(assessors.map(row => row.userId)).deep.eq([first])
    expect(assessors[0]).to.have.all.keys('userId', 'avatarUrl', 'associations')
    await people('player', 102, 404)
    await people('player', 106, 404)
    await people('coach', 101, 400)

    // One assessment of 2 players and one of 12: the same statements.
    const extra = Array.from({ length: 10 }, (_, i) => 301 + i)
    await insertFixtureUsers(
      db,
      extra.map(id => ({
        id,
        legacyId: 'usr_people_' + id,
        display_name: 'Demo Player ' + id,
        first_name: 'Demo',
        last_name: 'Player ' + id
      }))
    )
    await db
      .insertInto('league_assessments')
      .values({
        id: 'day-big',
        league_id: f.leagueA,
        season_id: DEMO_SEASON,
        name: 'Big day',
        state: 'open',
        rubric: JSON.stringify(ratings)
      })
      .execute()
    await db
      .insertInto('assessment_players')
      .values(
        [player, second, ...extra.map(id => userIdOfGumbo(id))].map(
          (userId, i) => ({
            assessment_id: 'day-big',
            user_id: userId,
            number: i
          })
        )
      )
      .execute()
    const counted = async (
      id: string
    ): Promise<{ statements: string[]; people: number }> => {
      const statements: string[] = []
      const watched = db.withPlugin({
        transformQuery: args => {
          statements.push(JSON.stringify(args.node))
          return args.node
        },
        transformResult: async args => await Promise.resolve(args.result)
      })
      const answer = await readAssessmentPeople(
        watched,
        admin,
        f.h.space,
        f.leagueA,
        id,
        'player'
      )
      return { statements, people: answer.people.length }
    }
    await counted('day-one')
    const few = await counted('day-one')
    const many = await counted('day-big')
    expect([few.people, many.people]).deep.eq([2, 12])
    expect(many.statements.length).eq(few.statements.length)
    const linkReads = (statements: string[]): number =>
      statements.filter(q => q.includes('"name":"user_links"')).length
    expect(linkReads(many.statements)).eq(linkReads(few.statements))
    expect(linkReads(few.statements)).greaterThan(0)
    // The assessment row is read without a row lock.
    const rows = few.statements.filter(q =>
      q.includes('"name":"league_assessments"')
    )
    expect(rows).length.greaterThan(0)
    for (const q of rows) expect(q).not.match(/ForShare|ForUpdate/)

    // The detail, the results and a draft's source read no picture or line.
    const unchanged = [
      await readAssessment(db, admin, f.leagueA, 'day-one'),
      await readAssessmentResults(db, admin, f.leagueA, 'day-one'),
      await atomic(
        db,
        async trx =>
          await readDraftSource(trx, admin, f.leagueA, 'day-one', [player])
      )
    ]
    for (const answer of unchanged)
      expect(JSON.stringify(answer)).not.match(/avatarUrl|associations/)
  })
  it('narrows the results to one assessor: every player, and nobody else’s readings', async () => {
    const { db } = f.h
    const admin = actor(101)
    const [keeper, other] = [103, 104].map(userIdOfGumbo)
    await db
      .updateTable('league_assessments')
      .set({ state: 'open', rubric: JSON.stringify(ratings) })
      .where('id', '=', 'day-one')
      .execute()
    await db
      .insertInto('assessment_players')
      .values(
        [player, second].map((userId, number) => ({
          assessment_id: 'day-one',
          user_id: userId,
          number
        }))
      )
      .execute()
    await db
      .insertInto('assessment_assessors')
      .values(
        [keeper, other].map(userId => ({
          assessment_id: 'day-one',
          user_id: userId
        }))
      )
      .execute()
    await db
      .insertInto('assessment_entries')
      .values(
        [keeper, other].map((userId, i) => ({
          assessment_id: 'day-one',
          player_id: player,
          assessor_id: userId,
          rating_id: 'infield',
          reading: 2 + i,
          version: 1
        }))
      )
      .execute()
    const whole = await readAssessmentResults(db, admin, f.leagueA, 'day-one')
    for (const { userId } of whole.assessment.assessors) {
      const mine = await readAssessmentResults(
        db,
        admin,
        f.leagueA,
        'day-one',
        undefined,
        userId
      )
      expect(mine.assessment).deep.eq(whole.assessment)
      expect(mine.players.map(row => row.userId)).deep.eq(
        whole.players.map(row => row.userId)
      )
      for (const [i, row] of mine.players.entries())
        expect(row.observations).deep.eq(
          whole.players[i].observations.filter(o => o.assessorId === userId)
        )
    }
    expect(whole.assessment.assessors).length(2)
  })
})
