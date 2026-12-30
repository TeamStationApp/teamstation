import { createHash } from 'node:crypto'

import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import { TeamStationClient } from '../../common/api'
import type {
  EnrollmentReview,
  RegistrationRow
} from '../../common/assessmentEnrollment'
import { userIdOfGumbo } from '../../common/userId'
import {
  DEMO_SEASON,
  type GroupFixture,
  groupFixture,
  seasonOfLeagueA
} from '../../test/groupFixtures'
import { closeInto } from '../admin/people'
import { seasonRoutes } from '../routes/seasons'
import { runChange } from '../tess/changes'
import { runTool, type ToolContext } from '../tess/tools'
import { readPlayerRegistrations } from './playerRegistrations'

describe('reviewing and committing league registrations', function () {
  this.timeout(120000)
  let f: GroupFixture
  let path: string
  let endpoint: string
  const player = userIdOfGumbo(106)
  const original = {
    rowKey: '2',
    firstName: 'Tim',
    lastName: 'Raines',
    number: 0
  }
  const next = { rowKey: '3', firstName: 'Cal', lastName: 'Ripken', number: 12 }
  const preview = async (
    rows: RegistrationRow[],
    actor = 101
  ): Promise<EnrollmentReview[]> => {
    const response = await f.h.request(
      'POST',
      endpoint + '/preview',
      { rows },
      actor
    )
    const text = await response.text()
    expect(response.status, text).eq(200)
    return (JSON.parse(text) as { rows: EnrollmentReview[] }).rows
  }
  const commit = async (
    key: string,
    rows: unknown[],
    actor = 101
  ): Promise<Response> =>
    await f.h.request('POST', endpoint + '/commit', { key, rows }, actor)
  const commitRow = (
    row: EnrollmentReview,
    action: 'match' | 'create' | 'skip',
    userId?: string
  ): Record<string, unknown> => ({
    ...row,
    action,
    ...(userId == null ? {} : { userId })
  })
  const pool = async (): Promise<string[]> =>
    (
      await f.h.db
        .selectFrom('assessment_players')
        .select('user_id')
        .where('assessment_id', '=', 'registration')
        .orderBy('user_id')
        .execute()
    ).map(p => p.user_id)
  beforeEach(async () => {
    f = await groupFixture(undefined, undefined, (app, { db, media }) => {
      app.use('/api/v1', seasonRoutes(db, media))
    })
    await seasonOfLeagueA(f)
    path = '/leagues/' + f.leagueA + '/assessments'
    expect(
      (
        await f.h.request(
          'POST',
          path,
          { id: 'registration', seasonId: DEMO_SEASON, name: 'Spring tryout' },
          101
        )
      ).status
    ).eq(201)
    endpoint = path + '/registration/enrollment'
    await f.h.db
      .insertInto('memberships')
      .values({
        id: 'reg-existing',
        user_id: player,
        team_id: f.teamA,
        is_player: true
      })
      .execute()
  })
  afterEach(async () => {
    await f?.h.close()
  })

  it('distinguishes eligible namesakes using only team history in the reviewing league', async () => {
    const other = userIdOfGumbo(104)
    await f.h.db
      .updateTable('users')
      .set({
        first_name: 'Tim',
        last_name: 'Raines',
        display_name: 'Tim Raines'
      })
      .where('id', '=', other)
      .execute()
    await f.h.db
      .updateTable('teams')
      .set({ league_id: f.leagueA, name: 'Falcons' })
      .where('id', '=', f.standaloneTeam)
      .execute()
    await f.h.db
      .updateTable('teams')
      .set({ name: 'Owls' })
      .where('id', '=', f.teamB)
      .execute()
    await f.h.db
      .insertInto('memberships')
      .values([
        {
          id: 'namesake-in-league',
          team_id: f.standaloneTeam,
          user_id: other,
          is_player: true
        },
        {
          id: 'namesake-other-league',
          team_id: f.teamB,
          user_id: other,
          is_player: true
        }
      ])
      .execute()
    const [assessment] = await preview([
      { ...original, birthDate: '2014-08-15' }
    ])
    const response = await f.h.request(
      'GET',
      '/users?poolRole=player&poolLeague=' +
        f.leagueA +
        '&registrationFirstName=Tim&registrationLastName=Raines',
      undefined,
      101
    )
    expect(response.status).eq(200)
    const draft = (await response.json()) as {
      matches: EnrollmentReview['matches']
    }
    for (const matches of [assessment.matches, draft.matches]) {
      expect(matches.map(m => m.userId)).to.have.members([player, other])
      const sources = matches.find(m => m.userId === other)!.sources!
      expect(sources).to.deep.equal(['Falcons'])
      expect(matches.find(m => m.userId === player)!.sources).not.to.deep.equal(
        sources
      )
      expect(matches.every(m => !('birthDate' in m))).eq(true)
    }
    expect(
      (await commit('choose-namesake', [commitRow(assessment, 'match', other)]))
        .status
    ).eq(200)
    expect(await pool()).deep.eq([other])
    const registrations = await readPlayerRegistrations(f.h.db, f.leagueA, [
      player,
      other
    ])
    expect(registrations.get(player)).deep.eq({ birthDate: null, version: 0 })
    expect(registrations.get(other)?.birthDate).eq('2014-08-15')
  })

  it('accepts a date-free review and retry receipt issued before exact registrations', async () => {
    const user = userIdOfGumbo(101)
    const digest = (value: unknown): string =>
      createHash('sha256').update(JSON.stringify(value)).digest('hex')
    const review = digest([
      user,
      f.leagueA,
      'registration',
      original.rowKey,
      original.firstName,
      original.lastName,
      original.number,
      null,
      [[player, false, null]],
      null
    ])
    const decision = { ...original, review, action: 'match', userId: player }
    const [now] = await preview([original])
    expect(now.review).eq(review)
    const applied = await commit('legacy-apply', [decision])
    expect(applied.status).eq(200)
    const answer = await applied.json()
    await f.h.db
      .insertInto('sync_idempotency')
      .values({
        key: 'assessment-enrollment:legacy-replay',
        user_id: user,
        method: 'POST',
        path: endpoint + '/commit',
        request_hash: digest([endpoint + '/commit', [decision]]),
        status: 200,
        body: JSON.stringify(answer)
      })
      .execute()
    const replay = await commit('legacy-replay', [decision])
    expect(replay.status).eq(200)
    expect(await replay.json()).deep.eq(answer)
    expect(await pool()).deep.eq([player])
  })
  it('keeps a merged registration on its historical participant for both bulk review and single adds', async () => {
    const target = userIdOfGumbo(104)
    const [old] = await preview([original])
    const saved = await commit('original-enrollment', [
      commitRow(old, 'match', player)
    ])
    expect(saved.status).eq(200)
    await f.h.db
      .insertInto('assessment_assessors')
      .values({ assessment_id: 'registration', user_id: target })
      .execute()
    await f.h.db
      .insertInto('assessment_entries')
      .values({
        assessment_id: 'registration',
        player_id: player,
        assessor_id: target,
        rating_id: 'arm',
        reading: 4,
        version: 1
      })
      .execute()
    await closeInto(f.h.db, player, target)
    for (const number of [0, null]) {
      const [check] = await preview([
        { ...original, candidateId: target, number }
      ])
      expect(check.numberInUse).eq(false)
      expect(check.matches).length(1)
      expect(check.matches[0]).deep.include({
        userId: target,
        enrolled: true,
        number: 0
      })
      const response = await commit('merge-' + String(number), [
        commitRow(check, 'match', target)
      ])
      expect(response.status).eq(200)
      expect((await response.json()).rows[0]).deep.include({
        outcome: 'already',
        userId: target
      })
    }
    const single = async (
      who: string,
      version: number,
      number: number | null
    ): Promise<Response> =>
      await f.h.request(
        'PUT',
        path + '/registration/players/' + who,
        { version, number },
        101
      )
    expect((await single(target, 1, null)).status).eq(200)
    expect((await single(target, 2, 0)).status).eq(200)
    expect((await single(target, 3, 17)).status).eq(409)
    expect(await pool()).deep.eq([player])
    expect(
      (
        await f.h.db
          .selectFrom('assessment_players')
          .select('number')
          .where('user_id', '=', player)
          .executeTakeFirstOrThrow()
      ).number
    ).eq(0)
    // Number editing still addresses the historical row shown on the assessment.
    expect((await single(player, 3, 9)).status).eq(200)
    const [after] = await preview([
      { ...original, candidateId: target, number: 9 }
    ])
    expect(after.matches[0]).deep.include({
      userId: target,
      number: 9,
      enrolled: true
    })
    expect(
      await f.h.db
        .selectFrom('assessment_entries')
        .select(['player_id', 'reading'])
        .where('assessment_id', '=', 'registration')
        .execute()
    ).deep.eq([{ player_id: player, reading: 4 }])
  })

  it('recognizes both old tryout numbers when two enrolled players merge, keeping their separate participant rows', async () => {
    const kept = userIdOfGumbo(104)
    await f.h.db
      .insertInto('assessment_players')
      .values([
        { assessment_id: 'registration', user_id: player, number: 0 },
        { assessment_id: 'registration', user_id: kept, number: 14 }
      ])
      .execute()
    await closeInto(f.h.db, player, kept)
    for (const number of [0, 14, null]) {
      const [found] = await preview([
        { ...original, candidateId: kept, number }
      ])
      expect(found.numberInUse).eq(false)
      expect(found.matches[0]).deep.include({
        enrolled: true,
        number: number ?? 14
      })
      const answer = await commit('same-person-' + String(number), [
        commitRow(found, 'match', kept)
      ])
      expect(answer.status).eq(200)
      expect((await answer.json()).rows[0]).deep.include({ outcome: 'already' })
    }
    expect(await pool()).to.have.members([kept, player])
  })

  it('replays an accepted batch after closure only for the same authorized caller and input', async () => {
    const by = 104
    await f.h.db
      .insertInto('scope_roles')
      .values({
        id: 'registration-helper',
        scope_type: 'league',
        scope_id: f.leagueA,
        user_id: userIdOfGumbo(by),
        role: 'admin'
      })
      .execute()
    await f.h.db
      .updateTable('league_assessments')
      .set({ state: 'open' })
      .where('id', '=', 'registration')
      .execute()
    const [review] = await preview([original], by)
    const rows = [commitRow(review, 'match', player)]
    const first = await commit('accepted-before-close', rows, by)
    expect(first.status).eq(200)
    const accepted = await first.json()
    expect(
      (
        await f.h.request(
          'PATCH',
          path + '/registration',
          { version: accepted.version, state: 'closed' },
          101
        )
      ).status
    ).eq(200)
    const retry = await commit('accepted-before-close', rows, by)
    expect(retry.status).eq(200)
    expect(await retry.json()).deep.eq(accepted)
    expect((await commit('unseen-after-close', rows, by)).status).eq(409)
    const other = await commit(
      'accepted-before-close',
      [commitRow(review, 'skip')],
      by
    )
    expect(other.status).eq(409)
    expect((await other.json()).code).eq('idempotencyKeyReused')
    await f.h.db
      .deleteFrom('scope_roles')
      .where('id', '=', 'registration-helper')
      .execute()
    expect((await commit('accepted-before-close', rows, by)).status).eq(403)
    expect(await pool()).deep.eq([player])
  })

  it('binds the submitted date and every intervening edit to the review, preserving omission and private retry receipts', async () => {
    const client = new TeamStationClient({
      baseUrl: f.h.origin + '/api/v1',
      token: f.h.tokens.get(101)
    })
    const registration = async (): ReturnType<
      typeof client.leaguePlayerRegistration
    > => await client.leaguePlayerRegistration(f.leagueA, player)
    const date = '2014-08-14'
    const request = { ...original, birthDate: date }
    const [review] = await preview([request])
    expect(review.matches[0]).not.to.have.property('birthDate')
    for (const birthDate of [null, undefined, '2014-08-16']) {
      expect(
        (
          await commit('tamper', [
            commitRow({ ...review, birthDate }, 'match', player)
          ])
        ).status
      ).eq(409)
    }
    const changed = await client.updateLeaguePlayerRegistration(
      f.leagueA,
      player,
      { birthDate: date, version: 0 }
    )
    await client.updateLeaguePlayerRegistration(f.leagueA, player, {
      birthDate: null,
      version: changed.version
    })
    expect(
      (await commit('stale', [commitRow(review, 'match', player)])).status
    ).eq(409)
    expect(await pool()).deep.eq([])
    const [valid, create, skip] = await preview([
      request,
      { ...next, birthDate: '2012-02-29' },
      { ...next, rowKey: 'omit', birthDate: null }
    ])
    const rows = [
      commitRow(valid, 'match', player),
      commitRow(create, 'create'),
      commitRow(skip, 'skip')
    ]
    const res = await commit('private', rows)
    expect(res.status).eq(200)
    const result = (await res.json()) as { rows: Array<{ userId: string }> }
    expect(JSON.stringify(result)).not.to.include(date)
    expect((await registration()).birthDate).eq(date)
    expect(
      (await client.leaguePlayerRegistration(f.leagueA, result.rows[1].userId))
        .birthDate
    ).eq('2012-02-29')
    const receipt = await f.h.db
      .selectFrom('sync_idempotency')
      .selectAll()
      .where('key', '=', 'assessment-enrollment:private')
      .executeTakeFirstOrThrow()
    expect(JSON.stringify(receipt)).not.to.include(date)
    expect(JSON.stringify(receipt)).not.to.include('2012-02-29')
    expect(await (await commit('private', rows)).json()).deep.eq(result)
    const [omit] = (
      await client.assessments.preview(f.leagueA, 'registration', [original])
    ).rows
    expect(omit.birthDate).eq(undefined)
    expect(
      (await commit('omit', [commitRow(omit, 'match', player)])).status
    ).eq(200)
    expect((await registration()).birthDate).eq(date)
    const [clear] = (
      await client.assessments.preview(f.leagueA, 'registration', [
        { ...original, birthDate: null }
      ])
    ).rows
    expect(clear.birthDate).eq(null)
    expect((await commit('skip', [commitRow(clear, 'skip')])).status).eq(200)
    expect((await registration()).birthDate).eq(date)
    expect(
      (await commit('clear', [commitRow(clear, 'match', player)])).status
    ).eq(200)
    expect((await registration()).birthDate).eq(null)
    const privatePath =
      '/leagues/' + f.leagueA + '/player-registrations/' + result.rows[1].userId
    const coach = 103
    await f.h.db
      .insertInto('scope_roles')
      .values({
        id: 'registered-team-coach',
        user_id: userIdOfGumbo(coach),
        scope_type: 'team',
        scope_id: f.teamA,
        role: 'coach',
        is_head_coach: true
      })
      .execute()
    const response = await runTool(
      {
        db: f.h.db,
        origin: f.h.origin,
        userId: userIdOfGumbo(coach),
        credentials: { authorization: 'Bearer ' + f.h.tokens.get(coach)! },
        now: new Date(),
        proposals: { count: 0 },
        startedAt: new Date().toISOString()
      },
      {
        id: 'read',
        name: 'api_get',
        type: 'tool_use',
        input: { path: privatePath }
      }
    )
    expect(response.result.content).includes('HTTP 403')
    expect(response.result.content).not.to.include('2012-02-29')
  })
  it('keeps the existing team creation destination and handedness when a coach adds a new roster player', async () => {
    const response = await f.h.request(
      'POST',
      '/teams/' + f.teamA + '/roster-players',
      {
        firstName: 'Cal',
        lastName: 'Ripken',
        jersey: '8',
        positions: ['SS'],
        bats: 'right',
        throws: 'right'
      },
      101
    )
    expect(response.status, await response.text()).eq(201)
    const row = await f.h.db
      .selectFrom('users')
      .innerJoin('memberships', 'memberships.user_id', 'users.id')
      .select([
        'memberships.jersey',
        'users.bats',
        'users.throws',
        'memberships.is_player'
      ])
      .where('memberships.team_id', '=', f.teamA)
      .where('users.first_name', '=', 'Cal')
      .executeTakeFirstOrThrow()
    expect(row).deep.eq({
      jersey: '8',
      bats: 'right',
      throws: 'right',
      is_player: true
    })
    expect(await pool()).deep.eq([])
  })
  it('matches only visible name halves or the complete known name for the admin and Tess', async () => {
    const rows = [
      { ...original, rowKey: 'family', firstName: '' },
      { ...original, rowKey: 'given', lastName: '' },
      { ...original, rowKey: 'initial', firstName: '', lastName: 'R' },
      { ...original, rowKey: 'known' },
      { ...original, rowKey: 'wrong', firstName: 'Tom' }
    ]
    // The administrator of the player's team can see both halves in the app.
    expect((await preview(rows))[0].matches.map(m => m.name)).deep.eq([
      'Tim Raines'
    ])
    const reply = await runTool(
      {
        db: f.h.db,
        origin: f.h.origin,
        userId: userIdOfGumbo(101),
        credentials: { authorization: 'Bearer ' + f.h.tokens.get(101)! },
        now: new Date(),
        proposals: { count: 0 },
        startedAt: new Date().toISOString()
      },
      {
        id: 'call',
        name: 'preview_assessment_enrollment',
        type: 'tool_use',
        input: { leagueId: f.leagueA, assessmentId: 'registration', rows }
      }
    )
    expect(reply.result.is_error, reply.result.content as string).not.eq(true)
    const spoken = (
      JSON.parse((reply.result.content as string).slice(9)) as {
        rows: EnrollmentReview[]
      }
    ).rows
    const visible = [[], ['Tim R'], ['Tim R'], ['Tim R'], []]
    const shownPlayer = (reviewed: EnrollmentReview[]): string[][] =>
      reviewed.map(r =>
        r.matches.filter(m => m.userId === player).map(m => m.name)
      )
    expect(shownPlayer(spoken)).deep.eq(visible)

    // A former participant is eligible and on none of the league's teams. Its
    // administrator reads them in full all the same (`adminReadsInFull`); a
    // tool call for that administrator still does not.
    await f.h.db
      .updateTable('memberships')
      .set({ team_id: f.teamB })
      .where('id', '=', 'reg-existing')
      .execute()
    await f.h.db
      .insertInto('assessment_players')
      .values({
        assessment_id: 'registration',
        user_id: player,
        number: original.number
      })
      .execute()
    const limited = await preview(rows)
    const full = ['Tim Raines']
    expect(shownPlayer(limited)).deep.eq([full, full, [], full, []])
    expect(
      (await commit('known-surname', [commitRow(limited[0], 'match', player)]))
        .status
    ).eq(200)
  })
  it('preserves numbers and source order, creates pool-only identities, and resolves repeated or stale confirmations', async () => {
    const [found, missing, skip] = await preview([
      original,
      next,
      { ...next, rowKey: '4' }
    ])
    expect(found.matches.map(m => m.userId)).deep.eq([player])
    expect(found.matches[0].enrolled).eq(false)
    expect(missing).includes({ duplicateName: true, duplicateNumber: true })
    expect(missing.matches).deep.eq([])
    expect(skip.rowKey).eq('4')
    expect(await pool()).deep.eq([])
    const decisions = [
      commitRow(found, 'match', player),
      commitRow(missing, 'create'),
      commitRow(skip, 'skip')
    ]
    const [one, two] = await Promise.all([
      commit('file-one', decisions),
      commit('file-one', decisions)
    ])
    expect(one.status).eq(200)
    expect(two.status).eq(200)
    const reply = (await one.json()) as {
      version: number
      rows: Array<{ userId: string; outcome: string }>
    }
    expect(await two.json()).deep.eq(reply)
    expect(reply.rows.map(r => r.outcome)).deep.eq([
      'added',
      'created',
      'skipped'
    ])
    expect(await pool()).length(2)
    const made = reply.rows[1].userId
    expect(
      await f.h.db
        .selectFrom('memberships')
        .select('id')
        .where('user_id', '=', made)
        .execute()
    ).deep.eq([])
    expect(
      await f.h.db
        .selectFrom('memberships')
        .select('team_id')
        .where('user_id', '=', player)
        .execute()
    ).deep.eq([{ team_id: f.teamA }])
    expect((await commit('other-key', decisions)).status).eq(409)
    expect((await commit('file-one', [decisions[0]])).status).eq(409)
    const [already] = await preview([original])
    expect(already.matches[0]).includes({ enrolled: true, number: 0 })
    const same = await commit('again', [commitRow(already, 'match', player)])
    expect(same.status).eq(200)
    expect(await same.json()).to.have.property('version', reply.version)
    const [renumber] = await preview([{ ...original, number: 51 }])
    expect(
      (await commit('renumber', [commitRow(renumber, 'match', player)])).status
    ).eq(409)
    const [conflict] = await preview([
      { ...next, firstName: 'Ozzie', number: 0 }
    ])
    expect(conflict.numberInUse).eq(true)
    expect(
      (await commit('collision', [commitRow(conflict, 'create')])).status
    ).eq(409)
  })
  it('rechecks eligibility and closure, rolls back collisions, and limits lookup to eligible identities', async () => {
    const [a, b] = await preview([
      next,
      { ...next, rowKey: '4', firstName: 'Tony' }
    ])
    expect(
      (
        await commit('two-numbers', [
          commitRow(a, 'create'),
          commitRow(b, 'create')
        ])
      ).status
    ).eq(409)
    expect(await pool()).deep.eq([])
    const [c, d] = await preview([next, { ...next, rowKey: '4', number: null }])
    expect(
      (
        await commit('two-names', [
          commitRow(c, 'create'),
          commitRow(d, 'create')
        ])
      ).status
    ).eq(409)
    expect(await pool()).deep.eq([])
    const [known] = await preview([{ ...original, candidateId: player }])
    expect(
      (
        await commit('different', [
          commitRow(known, 'match', userIdOfGumbo(102))
        ])
      ).status
    ).eq(400)
    expect(
      (await commit('unexpected-create', [commitRow(known, 'create')])).status
    ).eq(400)
    expect(
      (
        await f.h.request(
          'POST',
          endpoint + '/preview',
          { rows: [{ ...next, candidateId: userIdOfGumbo(102) }] },
          101
        )
      ).status
    ).eq(400)
    expect(
      (
        await f.h.request(
          'POST',
          endpoint + '/preview',
          { rows: [original] },
          102
        )
      ).status
    ).eq(403)
    expect(
      (await commit('not-admin', [commitRow(known, 'match', player)], 102))
        .status
    ).eq(403)
    expect(
      (
        await f.h.request(
          'PUT',
          path + '/registration/rubric',
          {
            version: 0,
            ratings: [
              {
                id: 'arm',
                letter: 'A',
                name: 'Arm',
                description: '',
                type: 'integer',
                minimum: 0,
                maximum: 5
              }
            ]
          },
          101
        )
      ).status
    ).eq(200)
    expect(
      (
        await f.h.request(
          'PATCH',
          path + '/registration',
          { version: 1, state: 'open' },
          101
        )
      ).status
    ).eq(200)
    expect(
      (
        await f.h.request(
          'PATCH',
          path + '/registration',
          { version: 2, state: 'closed' },
          101
        )
      ).status
    ).eq(200)
    expect(
      (await commit('closed', [commitRow(known, 'match', player)])).status
    ).eq(409)
  })
  it('lets Tess read a parsed row, review it through the API and show one change before the admin confirms', async () => {
    const userId = userIdOfGumbo(101)
    const credentials = { authorization: 'Bearer ' + f.h.tokens.get(101)! }
    const ctx: ToolContext = {
      db: f.h.db,
      origin: f.h.origin,
      userId,
      credentials,
      now: new Date(),
      proposals: { count: 0 },
      startedAt: new Date().toISOString()
    }
    const tool = async (
      name: string,
      input: Record<string, unknown>
    ): Promise<Awaited<ReturnType<typeof runTool>>> =>
      await runTool(ctx, { id: 'call', name, input, type: 'tool_use' })
    const privatePath =
      '/leagues/' + f.leagueA + '/player-registrations/' + player
    const drafts = '/leagues/' + f.leagueA + '/drafts'
    expect(
      (
        await f.h.request(
          'POST',
          drafts,
          { id: 'spring', name: 'Draft', seasonId: DEMO_SEASON },
          101
        )
      ).status
    ).eq(201)
    const draftPath = drafts + '/spring'
    const manual = {
      action: 'addPlayer',
      operationId: 'manual-pick',
      version: 0,
      name: { firstName: 'Hank', lastName: 'Aaron', birthDate: '2014-08-16' }
    }
    const returning = {
      ...manual,
      name: {
        firstName: original.firstName,
        lastName: original.lastName,
        birthDate: null
      }
    }
    const selected = {
      ...returning,
      matchUserId: player,
      registrationVersion: 0
    }
    const seasonPath = `/seasons/${DEMO_SEASON}/players`
    const inSeason = (
      body: Record<string, unknown>
    ): Record<string, unknown> => ({
      ...body,
      action: undefined,
      version: undefined
    })
    const second = userIdOfGumbo(104)
    await f.h.db
      .insertInto('memberships')
      .values({
        id: 'registered-second',
        user_id: second,
        team_id: f.teamA,
        is_player: true
      })
      .execute()
    const [known, unmatched] = await preview([
      { ...original, birthDate: '2012-02-29' },
      { ...next, birthDate: null }
    ])
    const batch = (row: unknown): Record<string, unknown> => ({
      key: 'row',
      rows: [row]
    })
    const enroll = endpoint + '/commit'
    for (const [method, path, body, value, name, action] of [
      [
        'PUT',
        privatePath,
        { birthDate: null, version: 0 },
        'Clear saved birth date',
        'Tim R',
        'Clear registration birth date'
      ],
      [
        'PUT',
        '/leagues/' + f.leagueA + '/player-registrations/' + second,
        { birthDate: '2012-02-29', version: 0 },
        '2012-02-29',
        'Ichiro',
        'Set registration birth date'
      ],
      [
        'PATCH',
        draftPath,
        manual,
        '2014-08-16',
        'Hank Aaron',
        'Create player and add to draft pool'
      ],
      [
        'PATCH',
        draftPath,
        selected,
        'Clear saved birth date',
        'Tim R',
        'Add existing player to draft pool'
      ],
      [
        'PATCH',
        draftPath,
        { ...returning, createDistinct: true },
        'Clear saved birth date',
        'Tim Raines',
        'Create a different player and add to draft pool'
      ],
      [
        'POST',
        seasonPath,
        inSeason(manual),
        '2014-08-16',
        'Hank Aaron',
        'Create player and add to season'
      ],
      [
        'POST',
        seasonPath + '/',
        inSeason(selected),
        'Clear saved birth date',
        'Tim R',
        'Add existing player to season'
      ],
      [
        'POST',
        seasonPath,
        inSeason({ ...returning, createDistinct: true }),
        'Clear saved birth date',
        'Tim Raines',
        'Create a different player and add to season'
      ],
      [
        'POST',
        enroll,
        batch(commitRow(known, 'match', player)),
        '2012-02-29',
        'Tim R',
        'Enroll existing player in assessment'
      ],
      [
        'POST',
        enroll,
        batch(commitRow(unmatched, 'create')),
        'Clear saved birth date',
        'Cal Ripken',
        'Create player and enroll in assessment'
      ],
      [
        'POST',
        enroll,
        batch(commitRow(unmatched, 'skip')),
        'Clear saved birth date',
        'Cal Ripken',
        'Skip this registration (no changes)'
      ]
    ] as const) {
      const change = await tool('confirmChange', {
        method,
        path,
        body,
        summary: 'Sensitive original headline',
        ...(method === 'PATCH'
          ? { details: { Player: 'Wrong person', Action: 'Wrong action' } }
          : {})
      })
      expect(change.changeId, change.result.content as string).is.a('string')
      const stored = await f.h.db
        .selectFrom('tess_changes')
        .select(['summary', 'details'])
        .where('id', '=', change.changeId!)
        .executeTakeFirstOrThrow()
      expect(stored.summary).eq('Review player registration')
      expect(stored.details).to.deep.include({ label: 'Player', value: name })
      expect(stored.details).to.deep.include({ label: 'Action', value: action })
      expect(stored.details).to.deep.include({
        label: action.startsWith('Skip')
          ? 'Submitted birth date'
          : 'Birth date',
        value
      })
    }
    const actorProposals = async (
      actor: number,
      method: string,
      path: string,
      body: unknown
    ): Promise<boolean | undefined> =>
      (
        await runTool(
          {
            ...ctx,
            userId: userIdOfGumbo(actor),
            credentials: { authorization: 'Bearer ' + f.h.tokens.get(actor)! }
          },
          {
            id: 'check',
            type: 'tool_use',
            name: 'confirmChange',
            input: { method, path, body, summary: 'Review date' }
          }
        )
      ).result.is_error
    for (const [actor, method, path, body] of [
      [
        101,
        'POST',
        enroll,
        {
          key: 'two-review',
          rows: [
            commitRow(known, 'match', player),
            commitRow(unmatched, 'create')
          ]
        }
      ],
      [102, 'PUT', privatePath, { birthDate: null, version: 0 }],
      [101, 'PUT', privatePath, { birthDate: null, version: 100 }],
      [101, 'PATCH', draftPath, returning],
      [101, 'PATCH', draftPath, { ...selected, registrationVersion: 3 }],
      [101, 'PATCH', draftPath, { ...selected, createDistinct: true }],
      [102, 'PATCH', draftPath, manual],
      [101, 'POST', seasonPath, inSeason(returning)],
      [
        101,
        'POST',
        seasonPath,
        inSeason({ ...selected, registrationVersion: 3 })
      ],
      [102, 'POST', seasonPath, inSeason(manual)],
      [101, 'POST', '/seasons/szn_none/players', inSeason(manual)],
      [101, 'PATCH', draftPath, { ...manual, version: 8 }],
      [102, 'POST', enroll, batch(commitRow(known, 'match', player))],
      [
        101,
        'POST',
        enroll,
        batch({ ...commitRow(known, 'match', player), birthDate: null })
      ],
      [
        101,
        'POST',
        enroll,
        batch(commitRow(known, 'match', userIdOfGumbo(102)))
      ]
    ] as const)
      expect(await actorProposals(actor, method, path, body)).eq(true)
    const pending = await tool('confirmChange', {
      method: 'PUT',
      path: privatePath,
      body: { birthDate: null, version: 0 },
      summary: 'Clear the date'
    })
    const updated = await f.h.request(
      'PUT',
      privatePath,
      { birthDate: '2015-08-14', version: 0 },
      101
    )
    expect(updated.status).eq(200)
    const stale = await runChange(
      { db: f.h.db, origin: () => f.h.origin },
      userId,
      credentials,
      pending.changeId!
    )
    expect(stale.change.status).eq('failed')
    expect(stale.note).not.to.include('2015-08-14')
    expect(
      await (await f.h.request('GET', privatePath, undefined, 101)).json()
    ).to.have.property('birthDate', '2015-08-14')
    const invalid = await tool('confirmChange', {
      method: 'POST',
      path: endpoint + '/commit',
      body: {
        key: 'unreviewed',
        rows: [{ ...original, birthDate: '8/9/2015' }]
      },
      summary: 'Review registration'
    })
    expect(invalid.result.is_error).eq(true)
    const parsed = await tool('read_registration_rows', {
      text: 'given\tfamily\tbib\tbirthday\nCal\tRipken\t12\t14 August 2015'
    })
    const fields = JSON.parse(parsed.result.content as string).rows[0]
      .cells as string[]
    const rows = [
      {
        rowKey: '1',
        firstName: fields[0],
        lastName: fields[1],
        number: Number(fields[2]),
        birthDate: fields[3]
      }
    ]
    const args = { leagueId: f.leagueA, assessmentId: 'registration', rows }
    const reviewed = await tool('preview_assessment_enrollment', args)
    expect(reviewed.result.is_error, reviewed.result.content as string).not.eq(
      true
    )
    const [record] = JSON.parse((reviewed.result.content as string).slice(9))
      .rows as EnrollmentReview[]
    const proposed = await tool('confirmChange', {
      method: 'POST',
      path: endpoint + '/commit',
      body: { key: 'tess-import-1', rows: [commitRow(record, 'create')] },
      summary: 'Enroll Cal Ripken for the spring tryout',
      details: { Player: 'Cal Ripken', 'Tryout number': '12' }
    })
    expect(proposed.changeId).is.a('string')
    expect(await pool()).deep.eq([])
    const result = await runChange(
      { db: f.h.db, origin: () => f.h.origin },
      userId,
      credentials,
      proposed.changeId!
    )
    expect(result.change.status).eq('done')
    expect(await pool()).length(1)
    expect(
      (
        await tool('preview_assessment_enrollment', {
          ...args,
          assessmentId: '../elsewhere'
        })
      ).result.is_error
    ).eq(true)
    expect(
      (await tool('preview_assessment_enrollment', {})).result.is_error
    ).eq(true)
    expect(
      (
        await tool('preview_assessment_enrollment', {
          ...args,
          leagueId: f.leagueB
        })
      ).result.is_error
    ).eq(true)
  })
})
