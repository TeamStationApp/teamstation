import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import { userIdOfGumbo } from '../../common/userId'
import {
  actor,
  type GroupFixture,
  groupFixture
} from '../../test/groupFixtures'
import { previewEnrollment } from '../assessments/enrollment'
import { listDrafts, readDraftBoard } from './board'
import { createDraft, editDraftSetup, previewImport } from './setup'
import { changeDraftState, confirmPick } from './turns'

describe('current assessment results in a separate draft pool', function () {
  this.timeout(90000)
  let f: GroupFixture
  const id = 'spring-draft'
  const admin = actor(101)
  const manager = actor(103)
  const p = userIdOfGumbo(106)
  const assessor = userIdOfGumbo(103)
  let version: number
  beforeEach(async () => {
    f = await groupFixture()
    version = 0
    await createDraft(f.h.db, admin, f.leagueA, {
      id,
      name: 'Spring draft',
      seasonId: f.seasonA
    })
    await f.h.db
      .insertInto('season_teams')
      .values({ team_id: f.teamA, season_id: f.seasonA })
      .onConflict(oc => oc.doNothing())
      .execute()
    await f.h.db
      .insertInto('season_team_parents')
      .values({ team_id: f.teamA, season_id: f.seasonA })
      .onConflict(oc => oc.doNothing())
      .execute()
    await f.h.db
      .insertInto('scope_roles')
      .values({
        id: 'draft-coach',
        scope_type: 'team',
        scope_id: f.teamA,
        user_id: manager.userId,
        role: 'coach',
        is_head_coach: true
      })
      .execute()
    for (const source of ['saturday', 'sunday']) {
      await f.h.db
        .insertInto('league_assessments')
        .values({
          id: source,
          league_id: f.leagueA,
          name: source,
          state: 'open',
          rubric: JSON.stringify([
            {
              id: 'arm',
              letter: 'A',
              name: 'Arm',
              type: 'integer',
              description: '',
              minimum: 0,
              maximum: 5
            }
          ])
        })
        .execute()
      await f.h.db
        .insertInto('assessment_players')
        .values({ assessment_id: source, user_id: p, number: 12 })
        .execute()
      await f.h.db
        .insertInto('assessment_assessors')
        .values({ assessment_id: source, user_id: assessor })
        .execute()
      await f.h.db
        .insertInto('assessment_entries')
        .values({
          assessment_id: source,
          assessor_id: assessor,
          player_id: p,
          rating_id: 'arm',
          version: 1,
          reading: source === 'saturday' ? 4 : 0
        })
        .execute()
    }
  })
  afterEach(async () => {
    await f?.h.close()
  })
  const edit = async (data: Record<string, unknown>): Promise<void> => {
    version = (
      await editDraftSetup(f.h.db, admin, f.leagueA, id, { version, ...data })
    ).version
  }
  const board = async (user = manager): ReturnType<typeof readDraftBoard> =>
    await readDraftBoard(f.h.db, user, f.leagueA, id)
  it('finds a manually created pool player for later registrations only in the owning league', async () => {
    await edit({
      action: 'addPlayer',
      name: { firstName: 'Rod', lastName: 'Carew' }
    })
    const [manual] = (await board(admin)).players
    const query = '/users?poolRole=player&q=Rod&poolLeague='
    const search = await f.h.request('GET', query + f.leagueA, undefined, 101)
    expect(search.status).eq(200)
    expect(
      (await search.json()).items.map((user: { id: string }) => user.id)
    ).deep.eq([manual.userId])
    const elsewhere = await f.h.request(
      'GET',
      query + f.leagueB,
      undefined,
      102
    )
    expect(elsewhere.status).eq(200)
    expect((await elsewhere.json()).items).deep.eq([])
    const review = await previewEnrollment(
      f.h.db,
      admin,
      f.leagueA,
      'saturday',
      [{ rowKey: '1', firstName: 'Rod', lastName: 'Carew' }]
    )
    expect(review.rows[0].matches.map(match => match.userId)).deep.eq([
      manual.userId
    ])
  })
  it('retains imported identities, reads the latest sources for every entrant and leaves accepted picks untouched', async () => {
    expect((await board(admin)).editableSources).deep.eq([])
    await edit({ action: 'teams', teamIds: [f.teamA] })
    const scoped = await listDrafts(f.h.db, manager, f.leagueA)
    expect(scoped.drafts.map(d => d.id)).deep.eq([id])
    const assessmentIds = ['saturday', 'sunday']
    const preview = await previewImport(f.h.db, admin, f.leagueA, id, {
      assessmentIds
    })
    expect(preview.players.map(u => u.userId)).deep.eq([p])
    const sourceVersions = Object.fromEntries(
      preview.sources.map(s => [s.id, s.version])
    )
    await edit({
      action: 'import',
      assessmentIds,
      sourceVersions,
      playerIds: [p]
    })
    await edit({
      action: 'addPlayer',
      name: { firstName: 'Rod', lastName: 'Carew' }
    })
    const b = await board()
    const metric = b.metrics[0].id
    expect(b.editableSources.map(s => s.id)).deep.eq(assessmentIds)
    expect(b.players.find(r => r.userId === p)?.combined[metric]).deep.eq({
      value: 2,
      contributors: 2
    })
    const linked = b.players.find(r => r.userId === p)!
    const adminLink = (await board(admin)).players.find(r => r.userId === p)!
    expect(
      adminLink.sources.map(s => s.observations[0].scores.arm.value)
    ).deep.eq([4, 0])
    const unrelated = await board(actor(104)).then(
      () => null,
      (error: unknown) => error
    )
    expect(unrelated).to.have.property('code', 'notFound')
    expect(linked.sources.map(s => s.state)).deep.eq(['open', 'open'])
    expect(linked.sources.map(s => s.observations[0].scores.arm.value)).deep.eq(
      [4, 0]
    )
    expect(linked.sources[0].observations[0].assessorId).eq(assessor)
    const manual = b.players.find(r => r.userId !== p)!
    expect(manual.combined[metric].value).eq(null)
    version = (
      await changeDraftState(f.h.db, admin, f.leagueA, id, {
        version,
        action: 'start'
      })
    ).version
    await confirmPick(f.h.db, manager, f.leagueA, id, {
      version,
      pickId: 'first',
      teamId: f.teamA,
      playerId: p
    })
    await f.h.db
      .updateTable('assessment_entries')
      .set({ reading: 2 })
      .where('assessment_id', '=', 'sunday')
      .execute()
    expect(
      (await board()).players.find(r => r.userId === p)?.combined[metric].value
    ).eq(3)
    await f.h.db
      .insertInto('assessment_inclusions')
      .values({
        assessment_id: 'saturday',
        player_id: p,
        assessor_id: assessor,
        version: 1,
        included: false
      })
      .execute()
    expect(
      (await board()).players.find(r => r.userId === p)?.combined[metric]
    ).deep.eq({ value: 2, contributors: 1 })
    await f.h.db
      .updateTable('league_assessments')
      .set({ state: 'closed', closed_by: admin.userId, closed_at: new Date() })
      .where('id', 'in', assessmentIds)
      .execute()
    const final = await board()
    expect(final.editableSources).deep.eq([])
    const sources = final.players.find(r => r.userId === p)!.sources
    expect(sources.map(s => s.state)).deep.eq(['closed', 'closed'])
    expect(sources.map(s => s.observations[0].included)).deep.eq([false, true])
    expect(sources.map(s => s.observations[0].scores.arm.value)).deep.eq([4, 2])
    expect(final.picks.map(s => s.playerId)).deep.eq([p])
    expect(final.state).eq('live')
    expect(
      await f.h.db
        .selectFrom('memberships')
        .select('id')
        .where('user_id', '=', manual.userId)
        .execute()
    ).deep.eq([])
  })
  it('keeps nonparticipants out and rechecks the source and season before saving', async () => {
    const denied = async (
      promise: Promise<unknown>,
      code: string
    ): Promise<void> => {
      expect(
        await promise.then(
          () => null,
          (err: unknown) => err
        )
      ).to.have.property('code', code)
    }
    await denied(board(), 'notFound')
    await denied(listDrafts(f.h.db, manager, f.leagueA), 'notFound')
    await denied(
      createDraft(f.h.db, admin, f.leagueA, {
        id: 'other',
        name: 'Other',
        seasonId: f.seasonB
      }),
      'notFound'
    )
    await denied(edit({ action: 'teams', teamIds: [f.teamB] }), 'badRequest')
    await denied(
      previewImport(f.h.db, admin, f.leagueA, id, {
        assessmentIds: ['absent']
      }),
      'notFound'
    )
    await denied(
      edit({
        action: 'import',
        assessmentIds: ['sunday'],
        sourceVersions: { sunday: 123 },
        playerIds: [p]
      }),
      'conflict'
    )
    expect((await board(admin)).players).deep.eq([])
  })
})
