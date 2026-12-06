import { createHash } from 'node:crypto'

import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import { TeamStationClient } from '../../common/api'
import type {
  EnrollmentReview,
  RegistrationRow
} from '../../common/assessmentEnrollment'
import { userIdOfGumbo } from '../../common/userId'
import { type GroupFixture, groupFixture } from '../../test/groupFixtures'
import { runChange } from '../tess/changes'
import { runTool, type ToolContext } from '../tess/tools'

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
    f = await groupFixture()
    path = '/leagues/' + f.leagueA + '/assessments'
    expect(
      (
        await f.h.request(
          'POST',
          path,
          { id: 'registration', name: 'Spring tryout' },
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
        proposals: { count: 0 }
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
        proposals: { count: 0 }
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

    // A former participant is eligible, but the league administrator has no
    // role on the other league's team to read that player's surname in full.
    await f.h.db
      .updateTable('memberships')
      .set({ team_id: f.teamB })
      .where('id', '=', 'reg-existing')
      .execute()
    await f.h.db
      .insertInto('assessment_players')
      .values({ assessment_id: 'registration', user_id: player, number: null })
      .execute()
    const limited = await preview(rows)
    expect(shownPlayer(limited)).deep.eq(visible)
    expect(
      (await commit('hidden-surname', [commitRow(limited[0], 'match', player)]))
        .status
    ).eq(400)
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
      proposals: { count: 0 }
    }
    const tool = async (
      name: string,
      input: Record<string, unknown>
    ): Promise<Awaited<ReturnType<typeof runTool>>> =>
      await runTool(ctx, { id: 'call', name, input, type: 'tool_use' })
    const privatePath =
      '/leagues/' + f.leagueA + '/player-registrations/' + player
    for (const [method, path, body, value] of [
      [
        'PUT',
        privatePath,
        { birthDate: null, version: 0 },
        'Clear saved birth date'
      ],
      [
        'PATCH',
        '/leagues/' + f.leagueA + '/drafts/spring',
        { action: 'addPlayer', name: { birthDate: '2014-08-16' } },
        '2014-08-16'
      ]
    ] as const) {
      const change = await tool('confirmChange', {
        method,
        path,
        body,
        summary: 'Sensitive original headline'
      })
      expect(change.changeId).is.a('string')
      const stored = await f.h.db
        .selectFrom('tess_changes')
        .select(['summary', 'details'])
        .where('id', '=', change.changeId!)
        .executeTakeFirstOrThrow()
      expect(stored.summary).eq('Review player registration')
      expect(stored.details).to.deep.include({ label: 'Birth date', value })
    }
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
