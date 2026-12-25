import { expect } from 'chai'
import type { Kysely, QueryId } from 'kysely'
import { after, before, describe, it } from 'mocha'

import { HttpError } from '../../common/errors'
import type { AssessmentResults } from '../../common/leagueAssessments'
import {
  type SeasonPlayersWorld,
  seasonPlayersWorld
} from '../../test/seasonPlayersWorld'
import type { Actor } from '../auth/sessions'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import { WHOLE_AFTER_MS } from '../drafts/boardToken'
import { runSpoken } from '../users/readerNames'
import { lockedAssessment } from './access'
import { pollAssessmentResults } from './results'
import {
  changeParticipant,
  createAssessment,
  saveEntry,
  saveInclusion,
  updateAssessment
} from './service'

type Whole = AssessmentResults & { token: string }

/** An open Results page asks every few seconds: it reads again only what changed. */
describe('polling an assessment’s results', function () {
  this.timeout(60000)
  const id = 'poll-results'
  let w: SeasonPlayersWorld
  let hank: string
  let willie: string
  let assessor: Actor

  const poll = async (
    actor: Actor,
    since?: unknown,
    players?: string[],
    only?: string,
    db: Kysely<Database> = w.counting
  ): Promise<Whole | { unchanged: true }> =>
    await pollAssessmentResults(db, actor, w.league, id, since, players, only)
  const whole = async (...asked: Parameters<typeof poll>): Promise<Whole> => {
    const answer = await poll(...asked)
    if ('unchanged' in answer) throw new Error('Nothing changed')
    return answer
  }
  const refusal = async (run: Promise<unknown>): Promise<number> => {
    try {
      await run
    } catch (error) {
      if (error instanceof HttpError) return error.status
      throw error
    }
    return 200
  }
  const versionOf = async (): Promise<number> =>
    (
      await w.db
        .selectFrom('league_assessments')
        .select('version')
        .where('id', '=', id)
        .executeTakeFirstOrThrow()
    ).version
  const rate = async (
    actor: Actor,
    playerId: string,
    value: number,
    version: number
  ): Promise<unknown> =>
    await saveEntry(w.db, actor, w.league, id, playerId, 'arm', {
      version,
      value
    })
  const grant = async (role: string, userId: string): Promise<void> => {
    await w.db
      .insertInto('scope_roles')
      .values({
        id: role,
        user_id: userId,
        scope_type: 'league',
        scope_id: w.league,
        role: 'admin',
        granted_by: w.admin.userId
      })
      .execute()
  }
  const revoke = async (role: string): Promise<void> => {
    await w.db.deleteFrom('scope_roles').where('id', '=', role).execute()
  }

  before(async () => {
    w = await seasonPlayersWorld()
    ;[hank, willie] = await w.people(['Hank Aaron', 'Willie Mays'])
    await w.add(w.spring, [hank, willie])
    const team = await w.team('Demo Hawks', w.league, w.springDivision)
    assessor = {
      userId: await w.person('Joe Torre', { login_enabled: true }),
      isAdmin: false,
      scopes: []
    }
    await w.play(team, [assessor.userId], false)
    await createAssessment(w.db, w.admin, w.league, {
      id,
      seasonId: w.spring,
      name: 'Saturday'
    })
    await w.db
      .insertInto('assessment_players')
      .values(
        [hank, willie].map(user => ({ assessment_id: id, user_id: user }))
      )
      .execute()
    await w.db
      .insertInto('assessment_assessors')
      .values(
        [w.admin, assessor].map(actor => ({
          assessment_id: id,
          user_id: actor.userId
        }))
      )
      .onConflict(oc => oc.doNothing())
      .execute()
    await w.db
      .updateTable('league_assessments')
      .set({
        state: 'open',
        rubric: JSON.stringify([
          {
            id: 'arm',
            origin: 'poll-arm',
            letter: 'A',
            name: 'Arm',
            type: 'integer',
            description: '',
            minimum: 0,
            maximum: 5
          }
        ])
      })
      .where('id', '=', id)
      .execute()
  })
  after(async () => {
    await w?.close()
  })

  it('is told that nothing changed, in fewer statements than the results take', async () => {
    for (const actor of [w.admin, assessor]) {
      let from = w.counted.statements
      const { token } = await whole(actor)
      const read = w.counted.statements - from
      from = w.counted.statements
      expect(await poll(actor, token)).deep.equals({ unchanged: true })
      expect(w.counted.statements - from).lessThan(read)
    }
  })

  it('reads the results again after each change to the assessment, by whomever', async () => {
    const changes: Array<[string, () => Promise<unknown>]> = [
      ['a first rating', async () => await rate(assessor, hank, 2, 0)],
      ['another assessor’s', async () => await rate(w.admin, hank, 4, 0)],
      ['a rating changed', async () => await rate(assessor, hank, 3, 1)],
      [
        'an inclusion',
        async () =>
          await saveInclusion(
            w.db,
            w.admin,
            w.league,
            id,
            hank,
            assessor.userId,
            { version: 0, included: false }
          )
      ],
      [
        'a tryout number',
        async () =>
          await changeParticipant(
            w.db,
            w.admin,
            w.league,
            id,
            'players',
            hank,
            false,
            { version: await versionOf(), number: 44 }
          )
      ],
      [
        'the assessment’s name',
        async () =>
          await updateAssessment(w.db, w.admin, w.league, id, {
            version: await versionOf(),
            name: 'Sunday'
          })
      ],
      ['a rating to remove', async () => await rate(assessor, willie, 5, 0)],
      [
        'a player taken out with their ratings',
        async () =>
          await changeParticipant(
            w.db,
            w.admin,
            w.league,
            id,
            'players',
            willie,
            true,
            { version: await versionOf(), discardEntries: true }
          )
      ],
      [
        'a player put back',
        async () =>
          await changeParticipant(
            w.db,
            w.admin,
            w.league,
            id,
            'players',
            willie,
            false,
            { version: await versionOf(), number: null }
          )
      ]
    ]
    let results = await whole(w.admin)
    for (const [what, change] of changes) {
      expect(await poll(w.admin, results.token), what).deep.equals({
        unchanged: true
      })
      await change()
      const next = await whole(w.admin, results.token)
      expect({ ...next, token: '' }, what).not.deep.equals({
        ...results,
        token: ''
      })
      results = next
    }
  })

  it('answers a token only for the reader and the filters it was sent with', async () => {
    const all = await whole(w.admin)
    expect((await whole(w.admin, all.token, [hank])).players).length(1)
    expect(
      (await whole(w.admin, all.token, undefined, w.admin.userId)).players[0]
        .observations
    ).length(1)
    // Another reader is named the players as that reader may see them.
    expect(all.players.map(p => p.name)).includes('Hank Aaron')
    expect(JSON.stringify(await whole(assessor, all.token))).not.contains(
      'Aaron'
    )
    // So is a model that reads for the same person.
    await runSpoken(async () => {
      expect(JSON.stringify(await whole(w.admin, all.token))).not.contains(
        'Aaron'
      )
    })
    const some = await whole(w.admin, undefined, [hank, willie])
    expect(await poll(w.admin, some.token, [willie, hank])).deep.equals({
      unchanged: true
    })
    const mine = await whole(assessor, undefined, undefined, assessor.userId)
    expect(
      await poll(assessor, mine.token, undefined, assessor.userId)
    ).deep.equals({ unchanged: true })
  })

  it('misses no rating written between the token and the rows', async () => {
    const { token: before } = await whole(w.admin)
    let asked: QueryId | undefined
    let wrote = 0
    // Writes as soon as the versions have been read, before any row is.
    const racing = w.db.withPlugin({
      transformQuery({ node, queryId }) {
        if (
          node.kind === 'RawNode' &&
          node.sqlFragments.join('').includes('concat_ws')
        )
          asked = queryId
        return node
      },
      async transformResult({ queryId, result }) {
        if (queryId === asked && wrote++ === 0) await rate(assessor, hank, 1, 2)
        return result
      }
    })
    const read = await whole(w.admin, undefined, undefined, undefined, racing)
    expect(wrote).equals(1)
    const reading = (results: Whole): unknown =>
      results.players
        .find(p => p.userId === hank)!
        .observations.find(o => o.assessorId === assessor.userId)!.scores.arm
        .value
    expect(reading(read)).equals(1)
    // Its token is of before the rating: the next poll reads it once more.
    const next = await whole(w.admin, read.token)
    expect(reading(next)).equals(1)
    expect(await poll(w.admin, next.token)).deep.equals({ unchanged: true })
    expect(reading(await whole(w.admin, before))).equals(1)
  })

  it('takes no lock to say that nothing changed', async () => {
    const { token } = await whole(w.admin)
    await atomic(w.db, async trx => {
      await lockedAssessment(trx, w.league, id)
      expect(await poll(w.admin, token)).deep.equals({ unchanged: true })
    })
  })

  it('brings a new name within a minute, with the whole answer', async () => {
    const { token } = await whole(w.admin)
    await w.db
      .updateTable('users')
      .set({ display_name: 'Willie McCovey', last_name: 'McCovey' })
      .where('id', '=', willie)
      .execute()
    expect(await poll(w.admin, token)).deep.equals({ unchanged: true })
    const [held] = token.split('.')
    const old = `${held}.${(Date.now() - WHOLE_AFTER_MS).toString(36)}`
    expect((await whole(w.admin, old)).players.map(p => p.name)).includes(
      'Willie McCovey'
    )
  })

  it('refuses a reader who lost the assessment, whatever token they hold, and a token that is none', async () => {
    for (const odd of ['', ['a', 'b']])
      expect(await refusal(poll(w.admin, odd))).equals(400)
    const answer = async (
      actor: Actor,
      league: string,
      assessment: string,
      token?: string
    ): Promise<number> =>
      await refusal(
        pollAssessmentResults(w.db, actor, league, assessment, token)
      )
    const { token: admins } = await whole(w.admin)
    expect(await answer(w.admin, w.league, 'no-such-one', admins)).equals(404)
    expect(await answer(w.admin, w.otherLeague, id, admins)).equals(404)

    // An administrator no more, an assessor reads as one: not the same answer.
    await grant('rol_poll_results', assessor.userId)
    const { token: high, assessment } = await whole(assessor)
    expect(assessment.canAdmin).equals(true)
    await revoke('rol_poll_results')
    const lower = await whole(assessor, high)
    expect(lower.assessment.canAdmin).equals(false)

    for (const [table, key] of [
      ['assessment_entries', 'assessor_id'],
      ['assessment_inclusions', 'assessor_id'],
      ['assessment_assessors', 'user_id']
    ] as const)
      await w.db.deleteFrom(table).where(key, '=', assessor.userId).execute()
    for (const since of [lower.token, high, undefined])
      expect(await answer(assessor, w.league, id, since)).equals(404)
  })
})
