import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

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
    const parsed = await tool('read_registration_rows', {
      text: '[{"given":"Cal","family":"Ripken","bib":12}]'
    })
    const fields = JSON.parse(parsed.result.content as string).rows[0]
      .cells as string[]
    const rows = [
      {
        rowKey: '1',
        firstName: fields[0],
        lastName: fields[1],
        number: Number(fields[2])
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
