import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import type { AssessmentResults } from '../../common/leagueAssessments'
import type { DraftBoard } from '../../common/leagueDrafts'
import { userIdOfGumbo } from '../../common/userId'
import {
  actor,
  DEMO_SEASON,
  type GroupFixture,
  groupFixture,
  seasonOfLeagueA
} from '../../test/groupFixtures'
import { insertFixtureUsers } from '../../test/insertFixtureUsers'
import { deleteAccount, DELETED_NAME } from '../account/deleteAccount'
import { mergeAccount } from '../account/mergeAccounts'
import { atomic } from '../db/atomic'
import { mergeMembers } from '../people/memberMerges'
import { savePlayerRegistrations } from './playerRegistrations'

const SPEED = {
  id: 'speed',
  letter: 'A',
  name: 'Speed',
  description: '',
  type: 'integer',
  minimum: 0,
  maximum: 5
}
const TROUT = userIdOfGumbo(103)
const ICHIRO = userIdOfGumbo(104)
/** Two records of one player, who signs in to neither. */
const KEPT = userIdOfGumbo(201)
const CLOSED = userIdOfGumbo(202)

/**
 * Accounts and player records merged, or an account deleted, while a league
 * assesses and drafts them. Babe Ruth (101) runs the league; Mike Trout (103)
 * and Ichiro (104) assess for it.
 */
describe('assessments and drafts of merged and deleted people', function () {
  this.timeout(120000)
  let f: GroupFixture
  let league: string

  const send = async <T>(
    method: string,
    path: string,
    body?: unknown,
    user = 101,
    status = 200
  ): Promise<T> => {
    const response = await f.h.request(
      method,
      `/leagues/${league}${path}`,
      body,
      user
    )
    const text = await response.text()
    expect(response.status, `${method} ${path}: ${text}`).equals(status)
    return JSON.parse(text) as T
  }
  /** An open assessment of both records, for these assessors. */
  const assess = async (id: string, assessors: string[]): Promise<void> => {
    await send(
      'POST',
      '/assessments',
      { id, seasonId: DEMO_SEASON, name: id },
      101,
      201
    )
    let version = 0
    const change = async (
      method: string,
      path: string,
      body: Record<string, unknown>
    ): Promise<void> => {
      ;({ version } = await send<{ version: number }>(
        method,
        `/assessments/${id}${path}`,
        { version, ...body }
      ))
    }
    await change('PUT', '/rubric', { ratings: [SPEED] })
    await change('PUT', `/players/${KEPT}`, { number: 1 })
    await change('PUT', `/players/${CLOSED}`, { number: 2 })
    for (const assessor of assessors)
      await change('PUT', `/assessors/${assessor}`, {})
    await change('PATCH', '', { state: 'open' })
  }
  const rate = async (
    id: string,
    user: number,
    player: string,
    value: number,
    version = 0,
    status = 200
  ): Promise<void> => {
    await send(
      'PUT',
      `/assessments/${id}/entries/${player}/speed`,
      { value, version },
      user,
      status
    )
  }
  const results = async (id: string, user = 101): Promise<AssessmentResults> =>
    await send('GET', `/assessments/${id}/results`, undefined, user)
  /** Each assessor's rating of a player, by assessor. */
  const ratingsOf = (
    { players }: AssessmentResults,
    player: string
  ): Record<string, number | null | undefined> =>
    Object.fromEntries(
      players
        .find(row => row.userId === player)!
        .observations.map(seen => [
          seen.assessorId,
          seen.scores.speed?.value ?? null
        ])
    )
  const mergeInto = async (closing: string, keeping: string): Promise<void> => {
    await mergeAccount(
      f.h.db,
      { userId: closing, use: async () => true },
      keeping,
      async () => undefined
    )
  }

  beforeEach(async () => {
    f = await groupFixture()
    await seasonOfLeagueA(f)
    league = f.leagueA
    for (const id of [201, 202])
      await insertFixtureUsers(f.h.db, {
        id,
        display_name: 'Josh Gibson',
        first_name: 'Josh',
        last_name: 'Gibson',
        login_enabled: false
      })
    for (const [i, userId] of [TROUT, ICHIRO, KEPT, CLOSED].entries())
      await f.h.db
        .insertInto('league_members')
        .values({ id: `merge_member_${i}`, league_id: league, user_id: userId })
        .execute()
    // On a team of the league, whose administrator then speaks for both.
    for (const userId of [KEPT, CLOSED])
      await f.h.db
        .insertInto('memberships')
        .values({
          id: `merge_roster_${userId}`,
          team_id: f.teamA,
          user_id: userId,
          role: 'member',
          is_player: true
        })
        .execute()
  })
  /** The league's own team, playing its division. */
  const enterDivision = async (): Promise<void> => {
    const row = { division_id: f.divisionA, team_id: f.teamA }
    for (const table of ['division_teams', 'division_team_parents'] as const)
      await f.h.db
        .insertInto(table)
        .values(row)
        .onConflict(oc => oc.doNothing())
        .execute()
  }

  afterEach(async () => {
    await f?.h.close()
  })

  it('gives an assessor’s place and every rating in it to the account that stays, who goes on rating', async () => {
    await assess('alone', [ICHIRO])
    await rate('alone', 104, KEPT, 4)
    await send(
      'PUT',
      `/assessments/alone/inclusions/${CLOSED}/${ICHIRO}`,
      { included: false, version: 0 },
      101
    )
    const before = await results('alone')
    await mergeInto(ICHIRO, TROUT)

    const after = await results('alone')
    expect(after.assessment.assessors.map(row => row.userId)).deep.equals([
      TROUT
    ])
    expect(after.assessment.version).equals(before.assessment.version + 1)
    expect(ratingsOf(after, KEPT)).deep.equals({ [TROUT]: 4 })
    expect(
      after.players.find(row => row.userId === CLOSED)!.observations[0]
    ).deep.include({ assessorId: TROUT, included: false, inclusionVersion: 1 })
    // The merged person rates on, over what they entered before.
    const mine = await results('alone', 103)
    expect(mine.assessment).deep.include({
      assigned: true,
      started: true,
      lastPlayerId: KEPT,
      myRatedPlayerCount: 1
    })
    await rate('alone', 103, KEPT, 5, 1)
    await rate('alone', 103, CLOSED, 3)
    expect(ratingsOf(await results('alone'), KEPT)).deep.equals({ [TROUT]: 5 })
  })

  it('keeps both sets of ratings where both accounts assessed', async () => {
    await assess('both', [TROUT, ICHIRO])
    await rate('both', 103, KEPT, 2)
    await rate('both', 104, KEPT, 4)
    await rate('both', 104, CLOSED, 5)
    const before = await results('both')
    await mergeInto(ICHIRO, TROUT)

    const after = await results('both')
    expect(ratingsOf(after, KEPT)).deep.equals({ [TROUT]: 2, [ICHIRO]: 4 })
    expect(ratingsOf(after, CLOSED)).deep.equals({ [TROUT]: null, [ICHIRO]: 5 })
    expect(after.players.map(row => row.combined)).deep.equals(
      before.players.map(row => row.combined)
    )
    expect(after.assessment.version).equals(before.assessment.version)
    await rate('both', 103, CLOSED, 1)
  })

  it('keeps a merged player’s ratings, picks and birth dates, and shows the draft one person', async () => {
    await assess('saturday', [TROUT])
    await rate('saturday', 103, KEPT, 2)
    await rate('saturday', 103, CLOSED, 4)
    await atomic(f.h.db, async trx => {
      await savePlayerRegistrations(trx, league, [
        { userId: CLOSED, birthDate: '2015-08-15' }
      ])
    })
    await enterDivision()
    await send(
      'POST',
      '/drafts',
      { id: 'draft', name: 'Spring', seasonId: DEMO_SEASON },
      101,
      201
    )
    let version = 0
    const edit = async (body: Record<string, unknown>): Promise<void> => {
      ;({ version } = await send<{ version: number }>(
        'PATCH',
        '/drafts/draft',
        { version, ...body }
      ))
    }
    await edit({ action: 'teams', teamIds: [f.teamA], proxyTeamIds: [f.teamA] })
    const { version: source } = (await results('saturday')).assessment
    await edit({
      action: 'import',
      assessmentIds: ['saturday'],
      sourceVersions: { saturday: source },
      playerIds: [KEPT, CLOSED]
    })
    ;({ version } = await send<{ version: number }>(
      'POST',
      '/drafts/draft/state',
      { action: 'start', version }
    ))
    await send('POST', '/drafts/draft/picks', {
      version,
      teamId: f.teamA,
      playerId: CLOSED,
      pickId: 'first',
      proxy: true
    })

    await mergeMembers(
      f.h.db,
      actor(101),
      { keepUserId: KEPT, closeUserId: CLOSED },
      async () => undefined
    )

    // The assessment keeps a row and its ratings for each record.
    const after = await results('saturday')
    expect(ratingsOf(after, KEPT)).deep.equals({ [TROUT]: 2 })
    expect(ratingsOf(after, CLOSED)).deep.equals({ [TROUT]: 4 })
    // The draft shows one player, with the ratings of both, already picked.
    const board = await send<DraftBoard>('GET', '/drafts/draft')
    expect(board.players.map(row => row.userId)).deep.equals([KEPT])
    expect(
      board.players[0].sources.map(row => row.sourcePlayerId)
    ).have.members([KEPT, CLOSED])
    expect(board.picks).length(1)
    expect(board.picks[0]).deep.include({
      id: 'first',
      playerId: KEPT,
      originalPlayerId: CLOSED,
      undoneAt: null
    })
    expect(await send('GET', `/player-registrations/${KEPT}`)).deep.include({
      birthDate: '2015-08-15'
    })
  })

  it('keeps a deleted assessor’s ratings under no name', async () => {
    await assess('kept', [TROUT, ICHIRO])
    await rate('kept', 104, KEPT, 4)
    await deleteAccount(f.h.db, ICHIRO)
    const after = await results('kept')
    expect(ratingsOf(after, KEPT)).deep.equals({ [TROUT]: null, [ICHIRO]: 4 })
    expect(
      after.assessment.assessors.find(row => row.userId === ICHIRO)?.name
    ).equals(DELETED_NAME)
  })
})
