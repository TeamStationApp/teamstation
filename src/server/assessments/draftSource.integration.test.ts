import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import { draftRatings } from '../../common/draftRatings'
import type { AssessmentResults } from '../../common/leagueAssessments'
import { userIdOfGumbo } from '../../common/userId'
import {
  actor,
  DEMO_SEASON,
  type GroupFixture,
  groupFixture,
  seasonOfLeagueA
} from '../../test/groupFixtures'
import { runSpoken } from '../users/readerNames'
import { readDraftSource } from './results'

describe('an assessment as a live draft source', function () {
  this.timeout(120000)
  let f: GroupFixture
  const imported = userIdOfGumbo(106)
  const omitted = userIdOfGumbo(104)
  const assessor = userIdOfGumbo(103)
  const source = 'source-saturday'
  const manager = actor(102)

  beforeEach(async () => {
    f = await groupFixture()
    await seasonOfLeagueA(f)
  })
  afterEach(async () => {
    await f?.h.close()
  })

  const read = async (
    ids: string[],
    leagueId = f.leagueA
  ): Promise<AssessmentResults> =>
    await f.h.db
      .transaction()
      .execute(
        async trx => await readDraftSource(trx, manager, leagueId, source, ids)
      )

  it('returns only imported players, observes edits and retains final values after closure', async () => {
    const path = `/leagues/${f.leagueA}/assessments`
    const create = await f.h.request(
      'POST',
      path,
      { id: source, seasonId: DEMO_SEASON, name: 'Saturday' },
      101
    )
    expect(create.status).eq(201)
    let version = 0
    const setup = async (
      method: string,
      suffix: string,
      fields: Record<string, unknown>
    ): Promise<void> => {
      const res = await f.h.request(
        method,
        path + '/' + source + suffix,
        { version, ...fields },
        101
      )
      const body = await res.text()
      expect(res.status, body).eq(200)
      version = (JSON.parse(body) as { version: number }).version
    }
    for (const [index, player] of [imported, omitted].entries()) {
      await f.h.db
        .insertInto('memberships')
        .values({
          id: 'source-player-' + index,
          team_id: f.teamA,
          user_id: player,
          is_player: true
        })
        .execute()
      await setup('PUT', '/players/' + player, { number: index + 1 })
    }
    await f.h.db
      .insertInto('league_members')
      .values({
        id: 'source-assessor',
        league_id: f.leagueA,
        user_id: assessor
      })
      .execute()
    await setup('PUT', '/assessors/' + assessor, {})
    await setup('PUT', '/rubric', {
      ratings: [
        {
          id: 'arm',
          letter: 'A',
          name: 'Arm',
          description: '',
          type: 'integer',
          minimum: 0,
          maximum: 5
        },
        { id: 'note', letter: 'B', name: 'Note', description: '', type: 'text' }
      ]
    })
    await setup('PATCH', '', { state: 'open' })
    const entry = async (
      player: string,
      rating: string,
      value: string | number,
      expected = 0
    ): Promise<number> =>
      (
        await f.h.request(
          'PUT',
          `${path}/${source}/entries/${player}/${rating}`,
          { version: expected, value },
          103
        )
      ).status

    expect(await entry(imported, 'note', 'Balanced throw')).eq(200)
    expect(await entry(omitted, 'note', 'Unimported observation')).eq(200)
    const result = await runSpoken(async () => await read([imported]))
    expect(result.assessment.players.map(p => p.userId)).deep.eq([imported])
    expect(result.players.map(p => p.userId)).deep.eq([imported])
    expect(result.players[0].combined.arm).deep.eq({
      value: null,
      contributors: 0
    })
    expect(result.players[0].observations[0]).includes({
      assessorId: assessor,
      note: 'Balanced throw'
    })
    expect(JSON.stringify(result)).not.to.contain('Unimported observation')
    expect(JSON.stringify(result)).not.to.contain('Raines')

    expect(await entry(imported, 'arm', 0)).eq(200)
    expect((await read([imported])).players[0].combined.arm).deep.eq({
      value: 0,
      contributors: 1
    })
    // An open source still takes corrections, so a draft reads it as editable.
    const open = await read([imported])
    expect(open.assessment.state).eq('open')
    expect(
      draftRatings(open.assessment.players, [open]).editableSources
    ).deep.eq([{ id: source, name: open.assessment.name }])
    const completed = await f.h.request(
      'PATCH',
      path + '/' + source,
      { version, state: 'completed' },
      101
    )
    expect(completed.status).eq(409)
    expect(await entry(imported, 'arm', 4, 1)).eq(200)
    expect((await read([imported])).players[0].combined.arm.value).eq(4)
    await setup('PATCH', '', { state: 'closed' })
    expect(await entry(imported, 'arm', 3, 2)).eq(409)
    const closed = await runSpoken(async () => await read([imported]))
    expect(closed.assessment.state).eq('closed')
    expect(closed.players[0].combined.arm.value).eq(4)
    expect(closed.assessment.closedBy).is.a('string')
    expect(
      draftRatings(closed.assessment.players, [closed]).editableSources
    ).deep.eq([])
    for (const query of [
      async () => await read([]),
      async () => await read([imported], f.leagueB)
    ]) {
      const failure: unknown = await query().then(
        () => null,
        (error: unknown) => error
      )
      expect(failure).to.have.property('code', 'notFound')
    }
  })
})
