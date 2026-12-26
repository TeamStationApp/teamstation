import { expect } from 'chai'
import { after, before, beforeEach, describe, it } from 'mocha'

import { SEASON_CHOICE_MAX } from '../../common/seasons'
import {
  type SeasonPlayersWorld,
  seasonPlayersWorld
} from '../../test/seasonPlayersWorld'
import { inSeason, removeFromSeason } from '../seasons/players'
import { commitEnrollment, previewEnrollment } from './enrollment'
import { readAssessmentResults } from './results'
import {
  addFromSeason,
  autoNumber,
  changeParticipant,
  createAssessment
} from './service'

/** An assessment takes its players from its season, and gives it those it takes elsewhere. */
describe('an assessment’s players and its season', function () {
  this.timeout(120000)
  let w: SeasonPlayersWorld
  let day: string
  let made = 0
  const version = async (id = day): Promise<number> =>
    (
      await w.db
        .selectFrom('league_assessments')
        .select('version')
        .where('id', '=', id)
        .executeTakeFirstOrThrow()
    ).version
  const held = async (id = day): Promise<string[]> =>
    (
      await w.db
        .selectFrom('assessment_players')
        .select('user_id')
        .where('assessment_id', '=', id)
        .execute()
    )
      .map(row => row.user_id)
      .sort()
  const direct = async (season = w.spring): Promise<string[]> =>
    (
      await w.db
        .selectFrom('season_players')
        .select('user_id')
        .where('season_id', '=', season)
        .execute()
    )
      .map(row => row.user_id)
      .sort()
  const add = async (
    data: Record<string, unknown>,
    db = w.db
  ): Promise<number> =>
    (
      await addFromSeason(db, w.admin, w.league, day, {
        version: await version(),
        ...data
      })
    ).added
  const refusal = async (run: Promise<unknown>): Promise<number> => {
    try {
      await run
    } catch (error) {
      return (error as { status: number }).status
    }
    return 200
  }
  const put = async (
    userId: string,
    number: number | null = null,
    kind: 'players' | 'assessors' = 'players'
  ): Promise<void> => {
    await changeParticipant(w.db, w.admin, w.league, day, kind, userId, false, {
      version: await version(),
      number
    })
  }

  before(async () => {
    w = await seasonPlayersWorld()
  })
  after(async () => {
    await w?.close()
  })
  beforeEach(async () => {
    await w.db.deleteFrom('assessment_players').execute()
    await w.db.deleteFrom('season_players').execute()
    await w.db.deleteFrom('memberships').execute()
    day = `day-${++made}`
    await createAssessment(w.db, w.admin, w.league, {
      id: day,
      seasonId: w.spring,
      name: 'Saturday tryout'
    })
  })

  it('adds the players chosen, once each, by any account of theirs', async () => {
    const team = await w.team('Demo Hawks', w.league, w.springDivision)
    const [hank, willie, ted] = await w.people([
      'Hank Aaron',
      'Willie Mays',
      'Ted Williams'
    ])
    const old = await w.person('Willie Mays')
    await w.merge(old, willie)
    await w.play(team, [hank, ted])
    await w.add(w.spring, [willie])
    const before = await version()
    expect(await add({ playerIds: [hank, old, willie] })).equals(2)
    expect(await version()).equals(before + 1)
    expect(await held()).deep.equals([hank, willie].sort())
    // Hank was there only through a team, and now stays if he leaves it.
    expect(await direct()).deep.equals([hank, willie].sort())
    // Again: he is in it, and nothing is refused.
    expect(await add({ playerIds: [hank, ted] })).equals(1)
    expect(await held()).deep.equals([hank, willie, ted].sort())
  })

  it('adds everybody but those left out, none twice', async () => {
    const people = await w.people([
      'Hank Aaron',
      'Willie Mays',
      'Ted Williams',
      'Ernie Banks'
    ])
    await w.add(w.spring, people)
    await put(people[0], 7)
    expect(await add({ all: true, exceptIds: [people[1]] })).equals(2)
    expect(await held()).deep.equals([people[0], people[2], people[3]].sort())
    // The number given before stands.
    const kept = await w.db
      .selectFrom('assessment_players')
      .select('number')
      .where('assessment_id', '=', day)
      .where('user_id', '=', people[0])
      .executeTakeFirstOrThrow()
    expect(kept.number).equals(7)
    expect(await add({ all: true })).equals(1)
    expect(await add({ all: true })).equals(0)
  })

  it('leaves out somebody whose account was merged after they were turned off', async () => {
    const [hank, willie, ted] = await w.people([
      'Hank Aaron',
      'Willie Mays',
      'Ted Williams'
    ])
    await w.add(w.spring, [hank, willie, ted])
    const survivor = await w.person('Willie Mays')
    await w.merge(willie, survivor)
    expect(await add({ all: true, exceptIds: [willie] })).equals(2)
    expect(await held()).deep.equals([hank, ted].sort())
  })

  it('refuses somebody not in the season, a choice of nobody and a stale version', async () => {
    const [here, gone, elsewhere] = await w.people([
      'Hank Aaron',
      'Willie Mays',
      'Ted Williams'
    ])
    await w.add(w.spring, [here])
    await w.add(w.fall, [elsewhere])
    const none = Array.from(
      { length: SEASON_CHOICE_MAX + 1 },
      (_, i) => `usr_${i}`
    )
    for (const [data, status] of [
      [{ playerIds: [here, gone] }, 409],
      [{ playerIds: [elsewhere] }, 409],
      [{ playerIds: [] }, 400],
      [{ playerIds: none }, 400],
      [{ playerIds: [7] }, 400],
      [{ playerIds: here }, 400],
      [{}, 400],
      [{ all: true, playerIds: [here] }, 400],
      [{ all: 'yes' }, 400],
      [{ exceptIds: [here] }, 400],
      [{ playerIds: [here], version: 99 }, 409]
    ] as const)
      expect(
        await refusal(add(data)),
        JSON.stringify(data).slice(0, 80)
      ).equals(status)
    expect(await held()).deep.equals([])
    // Somebody who can sign in, and runs nothing.
    await w.db
      .updateTable('users')
      .set({ login_enabled: true })
      .where('id', '=', here)
      .execute()
    const stranger = { ...w.admin, userId: here }
    expect(
      await refusal(
        addFromSeason(w.db, stranger, w.league, day, {
          version: await version(),
          all: true
        })
      )
    ).equals(403)
    // A closed assessment takes nobody.
    await w.db
      .updateTable('league_assessments')
      .set({
        state: 'closed',
        closed_at: new Date(),
        closed_by: w.admin.userId
      })
      .where('id', '=', day)
      .execute()
    expect(await refusal(add({ all: true }))).equals(409)
  })

  it('puts whoever is added by hand or from a file in the season, and an assessor never', async () => {
    const lakes = await w.team('Demo Lakes', w.league)
    const [known, matched, assessor] = await w.people([
      'Hank Aaron',
      'Willie Mays',
      'Joe Torre'
    ])
    await w.play(lakes, [known, matched])
    await w.db
      .updateTable('users')
      .set({ login_enabled: true })
      .where('id', '=', assessor)
      .execute()
    await w.db
      .insertInto('user_emails')
      .values({
        id: 'uem_assessor',
        user_id: assessor,
        email: 'assessor@example.test'
      })
      .execute()
    await w.play(lakes, [assessor], false)
    await put(known)
    expect(await direct()).deep.equals([known])
    await put(assessor, null, 'assessors')
    expect(await direct()).deep.equals([known])
    // From a file: one found, one made, one skipped.
    const file = [
      { rowKey: '1', firstName: 'Willie', lastName: 'Mays', number: 4 },
      { rowKey: '2', firstName: 'Cal', lastName: 'Ripken', number: 5 },
      { rowKey: '3', firstName: 'Yogi', lastName: 'Berra', number: null }
    ]
    const { rows } = await previewEnrollment(w.db, w.admin, w.league, day, file)
    const reply = (await commitEnrollment(w.db, w.admin, w.league, day, {
      key: 'file',
      rows: [
        { ...rows[0], action: 'match', userId: matched },
        { ...rows[1], action: 'create' },
        { ...rows[2], action: 'skip' }
      ]
    })) as { rows: Array<{ userId: string | null }> }
    const cal = reply.rows[1].userId!
    expect(await held()).deep.equals([known, matched, cal].sort())
    expect(await direct()).deep.equals([known, matched, cal].sort())
    // A new number puts nobody back in a season they were taken out of.
    await w.db
      .transaction()
      .execute(async trx => await removeFromSeason(trx, w.spring, [known]))
    await put(known, 12)
    expect(await direct()).deep.equals([matched, cal].sort())
  })

  it('keeps the results of a player taken out of the season', async () => {
    const [hank] = await w.people(['Hank Aaron'])
    await w.add(w.spring, [hank])
    await add({ playerIds: [hank] })
    await w.db
      .transaction()
      .execute(async trx => await removeFromSeason(trx, w.spring, [hank]))
    expect((await inSeason(w.db, w.spring, [hank])).size).equals(0)
    const results = await readAssessmentResults(w.db, w.admin, w.league, day)
    expect(results.players.map(p => p.userId)).deep.equals([hank])
    expect(results.players[0].name).equals('Hank Aaron')
  })

  it('adds and numbers 1,700 players in the statements ten take, in name order', async () => {
    const run = async (count: number): Promise<number[]> => {
      const people = await w.people(
        Array.from(
          { length: count },
          (_, i) => `Player Demo${String(i).padStart(4, '0')}`
        )
      )
      await w.add(w.spring, people)
      const at = await version()
      w.counted.statements = 0
      expect(
        (
          await addFromSeason(w.counting, w.admin, w.league, day, {
            version: at,
            all: true
          })
        ).added
      ).equals(count)
      const added = w.counted.statements
      w.counted.statements = 0
      expect(
        (await autoNumber(w.counting, w.admin, w.league, day, at + 1)).numbered
      ).equals(count)
      const numbered = w.counted.statements
      const rows = await w.db
        .selectFrom('assessment_players')
        .select(['user_id', 'number'])
        .where('assessment_id', '=', day)
        .orderBy('number')
        .execute()
      expect(rows.map(row => row.user_id)).deep.equals(people)
      expect(rows.at(-1)!.number).equals(count)
      await w.db.deleteFrom('assessment_players').execute()
      await w.db.deleteFrom('season_players').execute()
      return [added, numbered]
    }
    expect(await run(1700)).deep.equals(await run(10))
  })
})
