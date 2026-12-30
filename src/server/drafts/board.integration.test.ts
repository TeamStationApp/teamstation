import { createHash } from 'node:crypto'

import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import { TeamStationClient } from '../../common/api'
import type { RatingDefinition } from '../../common/assessmentRubric'
import type { DraftChoices } from '../../common/leagueDrafts'
import type { SearchGroupResult } from '../../common/search/types'
import { userIdOfGumbo } from '../../common/userId'
import {
  actor,
  DEMO_SEASON,
  type GroupFixture,
  groupFixture,
  seasonOfLeagueA
} from '../../test/groupFixtures'
import { insertFixtureUsers } from '../../test/insertFixtureUsers'
import { recordStatements } from '../../test/pgStatements'
import { previewEnrollment } from '../assessments/enrollment'
import type { Actor } from '../auth/sessions'
import { afterCommitsSettled } from '../db/atomic'
import { imageUrl } from '../media/imageUrls'
import { searchOnce } from '../search/engine'
import { draftTeamSearch, listDrafts, readDraftBoard } from './board'
import { readDraftChoices } from './choices'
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
    await seasonOfLeagueA(f)
    version = 0
    await createDraft(f.h.db, admin, f.leagueA, {
      id,
      name: 'Spring draft',
      seasonId: DEMO_SEASON
    })
    await f.h.db
      .insertInto('division_teams')
      .values({ team_id: f.teamA, division_id: f.divisionA })
      .onConflict(oc => oc.doNothing())
      .execute()
    await f.h.db
      .insertInto('division_team_parents')
      .values({ team_id: f.teamA, division_id: f.divisionA })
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
          season_id: DEMO_SEASON,
          name: source,
          state: 'open',
          rubric: JSON.stringify([
            {
              id: 'arm',
              origin: 'shared-arm',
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
  it('returns only the certain age of the canonical survivor and the chosen playing year to an authorized coach', async () => {
    const { db } = f.h
    const survivor = userIdOfGumbo(104)
    await edit({ action: 'teams', teamIds: [f.teamA] })
    await db
      .insertInto('draft_players')
      .values([
        { draft_id: id, user_id: p },
        { draft_id: id, user_id: assessor }
      ])
      .execute()
    await db
      .updateTable('users')
      .set({ birth_year: 1990, birth_month: 5, merged_into: survivor })
      .where('id', '=', p)
      .execute()
    await db
      .updateTable('users')
      .set({ birth_year: 2015, birth_month: 2 })
      .where('id', '=', survivor)
      .execute()
    await db
      .updateTable('users')
      .set({ birth_year: null, birth_month: null, is_adult: true })
      .where('id', '=', assessor)
      .execute()
    const client = (user: number): TeamStationClient =>
      new TeamStationClient({
        baseUrl: f.h.origin + '/api/v1',
        token: f.h.tokens.get(user)
      })
    const organizer = client(101)
    const coach = client(103)
    const league = { kind: 'league', id: f.leagueA } as const
    const division = await db
      .selectFrom('divisions')
      .select('year')
      .where('id', '=', f.divisionA)
      .executeTakeFirstOrThrow()
    await organizer.updateGroup(
      { kind: 'division', id: f.divisionA },
      {
        startsOn: division.year + '-12-01',
        endsOn: division.year + 1 + '-03-01'
      }
    )
    expect((await organizer.group(league)).group.leagueAgeCutoff).eq(null)
    expect(
      (await coach.drafts.board(f.leagueA, id)).players.map(
        row => row.leagueAge
      )
    ).deep.eq([null, null])
    await organizer.updateGroup(league, { leagueAgeCutoff: '2024-02-28' })
    expect((await organizer.group(league)).group.leagueAgeCutoff).eq(
      '2024-02-28'
    )
    const updated = await coach.drafts.board(f.leagueA, id)
    expect(updated.seasonYear).eq(division.year)
    expect(updated.leagueAgeCutoff).eq('2024-02-28')
    expect(updated.players.find(row => row.userId === p)?.leagueAge).eq(9)
    expect(updated.players.find(row => row.userId === assessor)?.leagueAge).eq(
      null
    )
    const raw = await f.h.request(
      'GET',
      '/leagues/' + f.leagueA + '/drafts/' + id,
      undefined,
      103
    )
    expect(await raw.text()).not.match(/birth[_A-Za-z]*|is[_]?adult/i)
    expect(
      (
        await f.h.request(
          'PUT',
          '/groups/league/' + f.leagueA,
          { leagueAgeCutoff: '2024-01-01' },
          103
        )
      ).status
    ).eq(403)
    expect(
      (
        await f.h.request(
          'GET',
          '/leagues/' + f.leagueA + '/drafts/' + id,
          undefined,
          102
        )
      ).status
    ).eq(404)
    await organizer.updateGroup(league, { leagueAgeCutoff: '2024-02-20' })
    expect(
      (await coach.drafts.board(f.leagueA, id)).players.find(
        row => row.userId === p
      )?.leagueAge
    ).eq(null)
    await organizer.updateGroup(league, { leagueAgeCutoff: null })
    expect((await organizer.group(league)).group.leagueAgeCutoff).eq(null)
    const cleared = await coach.drafts.board(f.leagueA, id)
    expect(cleared.leagueAgeCutoff).eq(null)
    expect(cleared.version).eq(updated.version)
    expect(cleared.players.map(row => row.leagueAge)).deep.eq([null, null])
  })
  it('reads exact dates only from this league and puts only calculated ages on the coach board', async () => {
    await edit({ action: 'teams', teamIds: [f.teamA] })
    const dates = ['2015-08-14', '2015-08-15', '2015-08-16']
    const expected = new Map<string, number>()
    for (const [i, birthDate] of dates.entries()) {
      const data = {
        version,
        action: 'addPlayer',
        name: { firstName: 'Player', lastName: String(i), birthDate },
        operationId: 'registration-' + i
      }
      const added = await editDraftSetup(f.h.db, admin, f.leagueA, id, data)
      version = added.version
      expected.set(added.userId!, i === 2 ? 10 : 11)
      expect(await editDraftSetup(f.h.db, admin, f.leagueA, id, data)).deep.eq(
        added
      )
      expect(
        await editDraftSetup(f.h.db, admin, f.leagueA, id, {
          ...data,
          name: { ...data.name, birthDate: '2015-08-17' }
        }).catch((e: unknown) => e)
      ).property('code', 'conflict')
    }
    await edit({ action: 'addPlayer', userId: p })
    const league = { kind: 'league' as const, id: f.leagueA }
    const organizer = new TeamStationClient({
      baseUrl: f.h.origin + '/api/v1',
      token: f.h.tokens.get(101)
    })
    await organizer.updateGroup(league, { leagueAgeCutoff: '2026-08-15' })
    await f.h.db
      .insertInto('league_player_registrations')
      .values({ league_id: f.leagueB, user_id: p, birth_date: '2010-08-14' })
      .execute()
    const result = await f.h.request(
      'GET',
      '/leagues/' + f.leagueA + '/drafts/' + id,
      undefined,
      103
    )
    expect(result.status).eq(200)
    const raw = await result.text()
    expect(raw).not.match(/birth|2015-08-1[456]|2010-08-14/i)
    const rows = (await board()).players
    for (const row of rows)
      expect(row.leagueAge).eq(expected.get(row.userId) ?? null)
    expect(rows).length(4)
    const failed = await editDraftSetup(f.h.db, admin, f.leagueA, id, {
      version,
      action: 'addPlayer',
      name: { firstName: 'Player', lastName: 'Future', birthDate: '9999-01-01' }
    }).catch((e: unknown) => e)
    expect(failed).property('code', 'badRequest')
    expect((await board()).version).eq(version)
  })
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
  it('replays a lost manual-create response after the board refresh and refuses a reused key with different details', async () => {
    const body = {
      action: 'addPlayer',
      operationId: 'one-form',
      name: { firstName: 'Rod', lastName: 'Carew' }
    }
    const send = async (
      extra: Record<string, unknown> = {}
    ): ReturnType<typeof editDraftSetup> =>
      await editDraftSetup(f.h.db, admin, f.leagueA, id, {
        ...body,
        version,
        ...extra
      })
    const [first, raced] = await Promise.all([send(), send()])
    expect(first.userId).a('string')
    expect(raced).deep.eq(first)
    version = (await board(admin)).version
    expect(await send()).deep.eq(first)
    expect((await board(admin)).players).length(1)
    expect(
      await send({ name: { firstName: 'Ted', lastName: 'Williams' } }).catch(
        (e: unknown) => e
      )
    ).property('code', 'conflict')
    expect(await send({ operationId: ' ' }).catch((e: unknown) => e)).property(
      'code',
      'badRequest'
    )
  })
  it('answers a receipt an older client left, whose player was made before matches were reviewed', async () => {
    const name = { firstName: 'Rod', lastName: 'Carew' }
    await f.h.db
      .insertInto('creation_idempotency')
      .values({
        user_id: admin.userId,
        key: JSON.stringify(['draft-player', id, 'old-form']),
        body_hash: createHash('sha256')
          .update(JSON.stringify(name))
          .digest('hex'),
        response: JSON.stringify({ userId: p })
      })
      .execute()
    const before = (await board(admin)).players.length
    const sent = { version, action: 'addPlayer', operationId: 'old-form' }
    expect(
      (await editDraftSetup(f.h.db, admin, f.leagueA, id, { ...sent, name }))
        .userId
    ).eq(p)
    expect(
      await editDraftSetup(f.h.db, admin, f.leagueA, id, {
        ...sent,
        name,
        createDistinct: true
      }).catch((e: unknown) => e)
    ).property('code', 'conflict')
    expect((await board(admin)).players).length(before)
  })
  it('collects both imported identities under their shared survivor while keeping the original two source links', async () => {
    const other = userIdOfGumbo(104)
    await f.h.db
      .insertInto('assessment_players')
      .values({ assessment_id: 'sunday', user_id: other, number: 13 })
      .execute()
    await f.h.db
      .updateTable('assessment_entries')
      .set({ player_id: other })
      .where('assessment_id', '=', 'sunday')
      .where('player_id', '=', p)
      .execute()
    await f.h.db
      .deleteFrom('assessment_players')
      .where('assessment_id', '=', 'sunday')
      .where('user_id', '=', p)
      .execute()
    const days = ['saturday', 'sunday']
    const before = await previewImport(f.h.db, admin, f.leagueA, id, {
      assessmentIds: days
    })
    expect(before.players).length(2)
    await f.h.db
      .updateTable('users')
      .set({ merged_into: p })
      .where('id', '=', other)
      .execute()
    const together = await previewImport(f.h.db, admin, f.leagueA, id, {
      assessmentIds: days
    })
    expect(together.players.map(row => row.userId)).deep.eq([p])
    await edit({
      action: 'import',
      assessmentIds: days,
      sourceVersions: Object.fromEntries(
        together.sources.map(row => [row.id, row.version])
      ),
      playerIds: [p]
    })
    const merged = await board(admin)
    expect(merged.players).length(1)
    expect(merged.players[0].userId).eq(p)
    expect(merged.players[0].sources.map(s => s.sourcePlayerId)).deep.eq([
      p,
      other
    ])
    expect(merged.players[0].combined[merged.metrics[0].id]).deep.eq({
      value: 2,
      contributors: 2
    })
    await edit({ action: 'removePlayer', userId: p })
    expect((await board(admin)).players).deep.eq([])
  })
  it('groups only real setup copies when independent clients reuse a rating ID', async () => {
    const client = new TeamStationClient({
      baseUrl: f.h.origin + '/api/v1',
      token: f.h.tokens.get(101)
    })
    const league = f.leagueA
    const first = 'original'
    const copy = 'copy'
    const independent = 'independent'
    const field: RatingDefinition = {
      id: 'skill',
      letter: 'A',
      name: 'Speed',
      description: '',
      type: 'integer',
      minimum: 0,
      maximum: 5
    }
    await client.assessments.create(league, {
      id: first,
      seasonId: DEMO_SEASON,
      name: 'First'
    })
    await client.assessments.rubric(league, first, {
      version: 0,
      ratings: [field]
    })
    const storedField = async (day: string): Promise<RatingDefinition> =>
      (
        await f.h.db
          .selectFrom('league_assessments')
          .select('rubric')
          .where('id', '=', day)
          .executeTakeFirstOrThrow()
      ).rubric[0]
    const original = await storedField(first)
    expect(original.origin).a('string')
    await client.assessments.create(league, {
      id: independent,
      seasonId: DEMO_SEASON,
      name: 'Independent'
    })
    await client.assessments.rubric(league, independent, {
      version: 0,
      ratings: [original]
    })
    const separate = await storedField(independent)
    expect(separate.origin).a('string').and.not.eq(original.origin)
    await client.assessments.create(league, {
      id: copy,
      seasonId: DEMO_SEASON,
      name: 'Copy',
      copyFrom: first
    })
    await client.assessments.rubric(league, copy, {
      version: 0,
      ratings: [{ ...separate, name: 'Sprint' }]
    })
    expect((await storedField(copy)).origin).eq(original.origin)
    // Reusing a removed field ID starts a new origin, even with the former row as input.
    await client.assessments.rubric(league, independent, {
      version: 1,
      ratings: []
    })
    await client.assessments.rubric(league, independent, {
      version: 2,
      ratings: [separate]
    })
    expect((await storedField(independent)).origin).not.oneOf([
      original.origin,
      separate.origin
    ])
    const assessmentIds = [copy, first, independent]
    for (const day of assessmentIds) {
      const current = await client.assessments.detail(league, day)
      const added = await client.assessments.participant(
        league,
        day,
        'players',
        p,
        false,
        { version: current.version, number: 12 }
      )
      await client.assessments.update(league, day, {
        version: added.version,
        state: 'open'
      })
    }
    const preview = await client.drafts.importPreview(league, id, assessmentIds)
    const metricGroups = (metrics: typeof preview.metrics): string[][] =>
      metrics
        .map(metric => metric.sources.map(source => source.assessmentId).sort())
        .sort((left, right) => left[0].localeCompare(right[0]))
    expect(metricGroups(preview.metrics)).deep.eq([
      [copy, first],
      [independent]
    ])
    const fields = preview.metrics.flatMap(metric => metric.sources)
    const reviewed = (day: string): string | undefined =>
      fields.find(s => s.assessmentId === day)?.definitionKey
    expect(reviewed(copy)).a('string').and.eq(reviewed(first))
    expect(reviewed(independent)).a('string').and.not.eq(reviewed(first))
    const imported = await client.drafts.setup(league, id, version, 'import', {
      assessmentIds,
      playerIds: [p],
      sourceVersions: Object.fromEntries(
        preview.sources.map(day => [day.id, day.version])
      )
    })
    expect(
      metricGroups((await client.drafts.board(league, id)).metrics)
    ).deep.eq(metricGroups(preview.metrics))
    await client.drafts.setup(league, id, imported.version, 'mappings', {
      mappings: [
        {
          assessmentId: independent,
          ratingId: field.id,
          targetAssessmentId: first,
          targetRatingId: field.id,
          sourceDefinition: reviewed(independent),
          targetDefinition: reviewed(first)
        }
      ]
    })
    const mapped = await client.drafts.board(league, id)
    expect(metricGroups(mapped.metrics)).deep.eq([
      [copy, independent, first].sort()
    ])
    expect(mapped.mappingWarnings).deep.eq([])
  })
  it('keeps a board readable when an editable source changes, repairs the mapping and prunes links on removal', async () => {
    const arm = {
      id: 'arm',
      origin: 'shared-arm',
      letter: 'A',
      name: 'Arm',
      type: 'integer',
      description: '',
      minimum: 0,
      maximum: 5
    }
    const throwRating = {
      ...arm,
      origin: 'independent-throw',
      id: 'throw',
      letter: 'B',
      name: 'Throw'
    }
    const source = async (maximum: number): Promise<void> => {
      await f.h.db
        .updateTable('league_assessments')
        .set({ rubric: JSON.stringify([{ ...arm, maximum }, throwRating]) })
        .where('id', '=', 'sunday')
        .execute()
    }
    await source(10)
    const days = ['saturday', 'sunday']
    const preview = await previewImport(f.h.db, admin, f.leagueA, id, {
      assessmentIds: days
    })
    await edit({
      action: 'import',
      assessmentIds: days,
      sourceVersions: Object.fromEntries(
        preview.sources.map(day => [day.id, day.version])
      ),
      playerIds: [p]
    })
    const mappings = [
      {
        assessmentId: 'sunday',
        ratingId: 'throw',
        targetAssessmentId: 'saturday',
        targetRatingId: 'arm'
      }
    ]
    await edit({ action: 'mappings', mappings })
    const client = new TeamStationClient({
      baseUrl: f.h.origin + '/api/v1',
      token: f.h.tokens.get(101)
    })
    const review = (await client.drafts.board(f.leagueA, id)).mappings
    expect(review[0].sourceDefinition).a('string')
    expect(review[0].targetDefinition).a('string')
    // Changing only the manually mapped source must separate it even when there is no name or column collision.
    const changedThrow = { ...throwRating, maximum: 12 }
    await f.h.db
      .updateTable('league_assessments')
      .set(eb => ({
        rubric: JSON.stringify([{ ...arm, maximum: 10 }, changedThrow]),
        version: eb('version', '+', 1)
      }))
      .where('id', '=', 'sunday')
      .execute()
    const changedSource = await client.drafts.board(f.leagueA, id)
    expect(changedSource.mappingWarnings).deep.eq([
      'sunday: review the mapping for Throw'
    ])
    expect(
      changedSource.metrics.find(m =>
        m.sources.some(s => s.rating.id === 'throw')
      )?.sources
    ).length(1)
    expect(
      await edit({ action: 'mappings', mappings: review }).catch(
        (e: unknown) => e
      )
    ).property('code', 'conflict')
    const fields = changedSource.metrics.flatMap(metric => metric.sources)
    const renewed = {
      ...review[0],
      sourceDefinition: fields.find(
        s => s.assessmentId === 'sunday' && s.rating.id === 'throw'
      )!.definitionKey
    }
    await edit({ action: 'mappings', mappings: [renewed] })
    expect((await board(admin)).mappingWarnings).deep.eq([])
    // Unversioned persisted mappings from an older build require a fresh review.
    await f.h.db
      .updateTable('league_drafts')
      .set({ mappings: JSON.stringify(mappings), version: ++version })
      .where('id', '=', id)
      .execute()
    expect((await board(admin)).mappingWarnings).deep.eq([
      'sunday: review the mapping for Throw'
    ])
    await source(10)
    await edit({ action: 'mappings', mappings })
    await source(5)
    const reread = await board(admin)
    expect(reread.mappingWarnings).deep.eq(['sunday: Arm and Throw'])
    expect(reread.players[0].sources).length(2)
    expect(
      await edit({ action: 'mappings', mappings }).catch((e: unknown) => e)
    ).property('code', 'badRequest')
    await edit({ action: 'mappings', mappings: [] })
    expect((await board(admin)).mappingWarnings).deep.eq([])
    await source(10)
    await edit({ action: 'mappings', mappings })
    await edit({ action: 'removePlayer', userId: p })
    expect((await board(admin)).mappings).deep.eq([])
    const persisted = await f.h.db
      .selectFrom('league_drafts')
      .select('mappings')
      .where('id', '=', id)
      .executeTakeFirstOrThrow()
    expect(persisted.mappings).deep.eq([])
    // A mapping left by an older client can still be removed in the editor.
    await f.h.db
      .updateTable('league_drafts')
      .set({ mappings: JSON.stringify(mappings) })
      .where('id', '=', id)
      .execute()
    expect((await board(admin)).mappings).deep.eq([])
    await edit({ action: 'mappings', mappings: [] })
  })
  it('creates snake drafts by default, keeps a chosen order on retry, and changes it only during setup', async () => {
    const path = '/leagues/' + f.leagueA + '/drafts'
    const create = async (
      draftId: string,
      extra: Record<string, unknown> = {}
    ): Promise<Response> =>
      await f.h.request(
        'POST',
        path,
        { id: draftId, name: 'Order', seasonId: DEMO_SEASON, ...extra },
        101
      )
    const order = async (draftId: string): Promise<unknown> =>
      (await readDraftBoard(f.h.db, admin, f.leagueA, draftId)).pickOrder
    expect(await order(id)).eq('snake')
    expect((await create('fixed', { pickOrder: 'round_robin' })).status).eq(201)
    expect(await order('fixed')).eq('round_robin')
    expect((await create('fixed', { pickOrder: 'round_robin' })).status).eq(201)
    expect((await create('fixed')).status).eq(409)
    expect((await create('odd', { pickOrder: 'linear' })).status).eq(400)
    expect(
      (await (await f.h.request('GET', path, undefined, 101)).json()).drafts
    ).deep.include.members([
      {
        id: 'fixed',
        leagueId: f.leagueA,
        season: { id: DEMO_SEASON, name: 'Demo Spring' },
        name: 'Order',
        state: 'setup',
        version: 0,
        pickOrder: 'round_robin'
      }
    ])
    expect(
      await edit({ action: 'pickOrder', pickOrder: 'linear' }).catch(
        (e: unknown) => e
      )
    ).property('code', 'badRequest')
    await edit({ action: 'pickOrder', pickOrder: 'round_robin' })
    expect(await order(id)).eq('round_robin')
    await edit({ action: 'teams', teamIds: [f.teamA] })
    await edit({
      action: 'addPlayer',
      name: { firstName: 'Rod', lastName: 'Carew' }
    })
    version = (
      await changeDraftState(f.h.db, admin, f.leagueA, id, {
        action: 'start',
        version
      })
    ).version
    expect(
      await edit({ action: 'pickOrder', pickOrder: 'snake' }).catch(
        (e: unknown) => e
      )
    ).property('code', 'conflict')
    expect(await order(id)).eq('round_robin')
  })

  it('lists only the current manager’s participating drafts, across historical drafts and merged designations', async () => {
    await edit({ action: 'teams', teamIds: [f.teamA] })
    const others = Array.from({ length: 16 }, (_, i) => ({
      id: 'older-draft-' + i,
      league_id: f.leagueA,
      season_id: DEMO_SEASON,
      name: 'Autumn draft',
      state: 'published' as const
    }))
    await f.h.db.insertInto('league_drafts').values(others).execute()
    const path = '/leagues/' + f.leagueA + '/drafts'
    const list = async (by: number): Promise<Response> =>
      await f.h.request('GET', path, undefined, by)
    expect(
      (await (await list(103)).json()).drafts.map((d: { id: string }) => d.id)
    ).deep.eq([id])
    expect((await (await list(101)).json()).drafts).length(17)
    const predecessor = userIdOfGumbo(104)
    await f.h.db
      .updateTable('users')
      .set({ merged_into: manager.userId })
      .where('id', '=', predecessor)
      .execute()
    await f.h.db
      .updateTable('scope_roles')
      .set({ user_id: predecessor })
      .where('id', '=', 'draft-coach')
      .execute()
    expect(
      (await (await list(103)).json()).drafts.map((d: { id: string }) => d.id)
    ).deep.eq([id])
    expect((await board(manager)).teams[0].managerId).eq(manager.userId)
    await f.h.db
      .updateTable('scope_roles')
      .set({ is_head_coach: false })
      .where('id', '=', 'draft-coach')
      .execute()
    expect((await list(103)).status).eq(404)
  })

  it('rechecks the current division and team before granting board and pick access', async () => {
    await edit({ action: 'teams', teamIds: [f.teamA] })
    await edit({
      action: 'addPlayer',
      name: { firstName: 'Rod', lastName: 'Carew' }
    })
    const [player] = (await board(manager)).players
    version = (
      await changeDraftState(f.h.db, admin, f.leagueA, id, {
        action: 'start',
        version
      })
    ).version
    await f.h.db
      .updateTable('division_teams')
      .set({ active: false })
      .where('team_id', '=', f.teamA)
      .where('division_id', '=', f.divisionA)
      .execute()
    expect(await board(manager).catch((e: unknown) => e)).property(
      'code',
      'notFound'
    )
    expect(
      await listDrafts(f.h.db, manager, f.leagueA).catch((e: unknown) => e)
    ).property('code', 'notFound')
    const detached = await board(admin)
    expect(detached.teams[0].managerId).eq(null)
    expect(detached.nextTeamId).eq(null)
    expect(
      await confirmPick(f.h.db, manager, f.leagueA, id, {
        teamId: f.teamA,
        playerId: player.userId,
        version,
        pickId: 'revoked'
      }).catch((e: unknown) => e)
    ).property('code', 'forbidden')
    await f.h.db
      .deleteFrom('division_team_parents')
      .where('division_id', '=', f.divisionA)
      .execute()
    await f.h.db
      .updateTable('divisions')
      .set({ league_id: f.leagueB, season_id: null })
      .where('id', '=', f.divisionA)
      .execute()
    // The draft is its season's still, and its team no longer plays in it.
    const left = await board(admin)
    expect(left.teams[0]).include({ name: 'Unavailable team', managerId: null })
    expect(left.nextTeamId).eq(null)
    expect(await board(manager).catch((e: unknown) => e)).property(
      'code',
      'notFound'
    )
    expect(
      (await listDrafts(f.h.db, admin, f.leagueA)).drafts.map(d => d.season)
    ).deep.eq([{ id: DEMO_SEASON, name: 'Demo Spring' }])
    // One season's list names the season; every season's names none.
    expect(
      (await listDrafts(f.h.db, admin, f.leagueA, undefined, DEMO_SEASON))
        .season
    ).deep.eq({ id: DEMO_SEASON, name: 'Demo Spring' })
    expect(await listDrafts(f.h.db, admin, f.leagueA)).not.any.keys('season')
  })
  it('lists only the drafts in the states asked for, with no transaction or lock, and keeps the lock without a filter', async () => {
    for (const state of ['live', 'paused', 'finished', 'published'] as const) {
      await createDraft(f.h.db, admin, f.leagueA, {
        id: 'draft-' + state,
        name: state + ' draft',
        seasonId: DEMO_SEASON
      })
      await f.h.db
        .updateTable('league_drafts')
        .set({ state })
        .where('id', '=', 'draft-' + state)
        .execute()
    }
    // Nothing a creation queued after its commit is still running.
    await afterCommitsSettled()
    const filtered = await recordStatements(
      async () => await listDrafts(f.h.db, admin, f.leagueA, ['live', 'paused'])
    )
    expect(filtered.result.drafts.map(d => d.id).sort()).deep.eq([
      'draft-live',
      'draft-paused'
    ])
    const texts = (sent: Array<{ text: string }>): string[] =>
      sent.map(each => each.text)
    expect(texts(filtered.sent).filter(t => /^begin/i.test(t))).deep.eq([])
    expect(
      texts(filtered.sent).filter(t =>
        t.includes('pg_advisory_xact_lock_shared')
      )
    ).deep.eq([])
    const everything = await recordStatements(
      async () => await listDrafts(f.h.db, admin, f.leagueA)
    )
    expect(everything.result.drafts.map(d => d.id).sort()).deep.eq(
      [
        id,
        'draft-finished',
        'draft-live',
        'draft-paused',
        'draft-published'
      ].sort()
    )
    expect(texts(everything.sent).filter(t => /^begin/i.test(t))).has.lengthOf(
      1
    )
    expect(
      texts(everything.sent).filter(t =>
        t.includes('pg_advisory_xact_lock_shared')
      )
    ).has.lengthOf(1)
    // A head coach of a draft team reads only theirs, filtered the same way.
    await edit({ action: 'teams', teamIds: [f.teamA] })
    expect(
      (await listDrafts(f.h.db, manager, f.leagueA, ['setup'])).drafts.map(
        d => d.id
      )
    ).deep.eq([id])
    // The coach may see the league's drafts: none in these states is a list.
    expect(await listDrafts(f.h.db, manager, f.leagueA, ['live'])).deep.eq({
      canAdmin: false,
      drafts: []
    })
    // Who coaches no draft team is refused, whatever the states.
    await edit({ action: 'teams', teamIds: [] })
    for (const states of [undefined, ['setup'], ['live']] as const)
      expect(
        await listDrafts(f.h.db, manager, f.leagueA, states).catch(
          (e: unknown) => e
        )
      ).property('code', 'notFound')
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
      .set({ reading: 2, version: 2 })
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
      .set(eb => ({
        state: 'closed',
        closed_by: admin.userId,
        closed_at: new Date(),
        version: eb('version', '+', 1)
      }))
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
  it('lists only the season’s eligible teams to add, each with the picture, city and associations Search shows', async () => {
    const { db } = f.h
    const logo = 'images/team/' + '0123456789abcdef'.repeat(2)
    await db
      .updateTable('teams')
      .set({ logo_path: logo })
      .where('id', '=', f.teamA)
      .execute()
    // Playing in a division makes a team neither the league's nor eligible.
    await db
      .insertInto('division_teams')
      .values({ team_id: f.standaloneTeam, division_id: f.divisionA })
      .execute()
    const query = { draftLeague: f.leagueA, season: DEMO_SEASON }
    const page = await draftTeamSearch(db, admin, f.h.space, query)
    expect(page.items.map(t => t.id)).deep.eq([f.teamA])
    expect(page.nextCursor).eq(null)
    const [hawks] = page.items
    expect(hawks.imageUrl).includes(logo)
    expect(hawks.cityLine).includes('Demo City')
    expect(hawks.associations).includes('Demo Regular')
    expect(hawks.associations).includes('Demo League A')
    // The same picture, city line and associations the Search screen draws.
    const searched = await searchOnce(
      db,
      admin,
      { text: 'Demo Hawks', location: null, mode: 'all' },
      { space: f.h.space, jevBaseUrl: '', log: () => undefined }
    )
    const shown = searched.results.find(
      (r): r is SearchGroupResult => r.kind === 'team' && r.id === f.teamA
    )
    expect(hawks).deep.eq({
      id: f.teamA,
      name: 'Demo Hawks',
      sources: [],
      imageUrl: shown?.imageUrl,
      cityLine: shown?.cityLine,
      associations: shown?.associations
    })
    expect(
      await draftTeamSearch(db, admin, f.h.space, { ...query, q: 'eagles' })
    ).deep.eq({ items: [], nextCursor: null })
    expect(
      await draftTeamSearch(db, manager, f.h.space, query).then(
        () => null,
        (err: unknown) => err
      )
    ).to.have.property('code', 'forbidden')
  })
  it('keeps nonparticipants out and rechecks the source and division before saving', async () => {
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
        seasonId: 'szn_other_league'
      }),
      'notFound'
    )
    await denied(edit({ action: 'teams', teamIds: [f.teamB] }), 'badRequest')
    // Playing in the division is not enough for another league's team.
    await f.h.db
      .insertInto('division_teams')
      .values({ team_id: f.teamB, division_id: f.divisionA })
      .execute()
    const RULE =
      'cannot be drafted for. A team must play in a division of this season, and belong to this league or be managed by that division.'
    for (const [teamIds, named] of [
      [[f.teamB], 'Demo Eagles'],
      [[f.teamA, f.standaloneTeam, f.teamB], 'Demo Visitors and Demo Eagles'],
      [['tem_gone'], 'A team that no longer exists'],
      [['tem_gone', f.teamB], 'Demo Eagles and a team that no longer exists']
    ] as const) {
      const refused = await edit({ action: 'teams', teamIds }).then(
        () => null,
        (err: unknown) => err
      )
      expect(refused).property('status', 400)
      expect(refused).property('message', `${named} ${RULE}`)
    }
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
  it('S2: answers the draft teams’ and pool players’ pictures and lines in a fixed number of statements, to its administrator or a participating head coach', async () => {
    const { db } = f.h
    const logo = 'images/team/' + '0123456789abcdef'.repeat(2)
    const avatar = 'images/user/' + 'fedcba9876543210'.repeat(2)
    await db
      .updateTable('teams')
      .set({ logo_path: logo })
      .where('id', '=', f.teamA)
      .execute()
    await db
      .updateTable('users')
      .set({ avatar_path: avatar })
      .where('id', '=', p)
      .execute()
    const [hawks] = (
      await draftTeamSearch(db, admin, f.h.space, {
        draftLeague: f.leagueA,
        season: DEMO_SEASON
      })
    ).items
    await edit({ action: 'teams', teamIds: [f.teamA] })
    const second = userIdOfGumbo(104)
    await db
      .insertInto('draft_players')
      .values([p, second].map(userId => ({ draft_id: id, user_id: userId })))
      .execute()
    const choices = async (
      user: number,
      kind: string,
      status = 200
    ): Promise<DraftChoices | null> => {
      const response = await f.h.request(
        'GET',
        `/leagues/${f.leagueA}/drafts/${id}/choices?kind=${kind}`,
        undefined,
        user
      )
      const text = await response.text()
      expect(response.status, text).eq(status)
      return status === 200 ? (JSON.parse(text) as DraftChoices) : null
    }
    // The same emblem, city line and associations Add teams draws it with.
    const teams = {
      teams: [
        {
          teamId: f.teamA,
          imageUrl: hawks.imageUrl,
          cityLine: hawks.cityLine,
          associations: hawks.associations
        }
      ]
    }
    expect(hawks.associations).includes('Demo League A')
    expect(await choices(101, 'team')).deep.eq(teams)
    expect(await choices(103, 'team')).deep.eq(teams)
    const pool = await choices(101, 'player')
    const players =
      pool != null && 'players' in pool
        ? [...pool.players].sort((a, b) => (a.userId < b.userId ? -1 : 1))
        : []
    expect(players.map(row => row.userId)).deep.eq([p, second].sort())
    for (const row of players)
      expect(row).to.have.all.keys('userId', 'avatarUrl', 'associations')
    expect(players.find(row => row.userId === p)?.avatarUrl).eq(
      imageUrl(f.h.space, avatar)
    )
    // The head coach reads them too, each line as that reader may see it.
    const coached = await choices(103, 'player')
    expect(
      coached != null && 'players' in coached
        ? coached.players.map(row => row.userId).sort()
        : []
    ).deep.eq([p, second].sort())
    for (const kind of ['team', 'player']) {
      await choices(102, kind, 404)
      await choices(106, kind, 404)
    }
    await choices(101, 'coach', 400)

    // 2 teams and 12, 2 pool players and 12: the same statements, for the
    // administrator and for the head coach.
    const others = Array.from({ length: 11 }, (_, i) => 'tem_choice' + i)
    await db
      .insertInto('teams')
      .values(
        others.map(team => ({
          id: team,
          name: 'Demo Choice ' + team,
          league_id: f.leagueA
        }))
      )
      .execute()
    const extra = Array.from({ length: 10 }, (_, i) => 301 + i)
    await insertFixtureUsers(
      db,
      extra.map(person => ({
        id: person,
        legacyId: 'usr_choice_' + person,
        display_name: 'Demo Player ' + person,
        first_name: 'Demo',
        last_name: 'Player ' + person
      }))
    )
    const addTeams = async (from: number, to: number): Promise<void> => {
      await db
        .insertInto('draft_teams')
        .values(
          others.slice(from, to).map((team, i) => ({
            draft_id: id,
            team_id: team,
            position: from + i + 1
          }))
        )
        .execute()
    }
    const counted = async (
      who: Actor,
      kind: 'team' | 'player'
    ): Promise<{ statements: string[]; size: number }> => {
      const statements: string[] = []
      const watched = db.withPlugin({
        transformQuery: args => {
          statements.push(JSON.stringify(args.node))
          return args.node
        },
        transformResult: async args => await Promise.resolve(args.result)
      })
      const answer = await readDraftChoices(
        watched,
        who,
        f.h.space,
        f.leagueA,
        id,
        kind
      )
      return {
        statements,
        size: 'teams' in answer ? answer.teams.length : answer.players.length
      }
    }
    const reading = (statements: string[], name: string): number =>
      statements.filter(q => q.includes(`"name":"${name}"`)).length
    await addTeams(0, 1)
    const few = new Map<string, { statements: string[]; size: number }>()
    for (const who of [admin, manager])
      for (const kind of ['team', 'player'] as const) {
        await counted(who, kind)
        few.set(who.userId + kind, await counted(who, kind))
      }
    await addTeams(1, 11)
    await db
      .insertInto('draft_players')
      .values(
        extra.map(person => ({ draft_id: id, user_id: userIdOfGumbo(person) }))
      )
      .execute()
    for (const who of [admin, manager])
      for (const kind of ['team', 'player'] as const) {
        const before = few.get(who.userId + kind)!
        const after = await counted(who, kind)
        expect([before.size, after.size], who.userId + kind).deep.eq([2, 12])
        expect(after.statements.length, who.userId + kind).eq(
          before.statements.length
        )
        // No read of a team's head coach per team.
        expect(reading(after.statements, 'scope_roles')).eq(
          reading(before.statements, 'scope_roles')
        )
        // The draft row is read without a row lock.
        for (const q of after.statements.filter(q =>
          q.includes('"name":"league_drafts"')
        ))
          expect(q).not.match(/ForShare|ForUpdate/)
        if (kind === 'team') {
          // One read of the teams' rows, for their emblems and cities.
          expect(reading(after.statements, 'logo_path')).eq(1)
        } else {
          expect(reading(after.statements, 'user_links')).eq(
            reading(before.statements, 'user_links')
          )
          expect(reading(after.statements, 'user_links')).greaterThan(0)
        }
      }

    // The board names no picture and no line.
    expect(JSON.stringify(await board(admin))).not.match(
      /avatarUrl|associations/
    )
  })
})
