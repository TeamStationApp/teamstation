import { expect } from 'chai'
import { sql } from 'kysely'
import { after, before, beforeEach, describe, it } from 'mocha'
import { Client } from 'pg'

import { makeId } from '../../common/ids'
import { userIdOfGumbo } from '../../common/userId'
import { testDatabaseUrl } from '../../migrate/testDatabase'
import { type GroupFixture, groupFixture } from '../../test/groupFixtures'

describe('I6 a division’s hard-hit speed', function () {
  this.timeout(60000)
  let f: GroupFixture
  let listener: Client
  /** What the stats builder was woken with. */
  const woken: string[] = []
  let settled: (() => void) | undefined

  const put = async (
    kind: 'league' | 'division' | 'team',
    id: string,
    body: unknown,
    userId = 101
  ): Promise<number> =>
    (await f.h.request('PUT', `/groups/${kind}/${id}`, body, userId)).status
  const read = async (
    path: string,
    userId: number | null = 101
  ): Promise<Record<string, unknown>> => {
    const answer = await f.h.request('GET', path, undefined, userId)
    expect(answer.status).equals(200)
    return (await answer.json()) as Record<string, unknown>
  }
  const stored = async (): Promise<number | null> =>
    (
      await f.h.db
        .selectFrom('divisions')
        .select('hard_hit_mph')
        .where('id', '=', f.divisionA)
        .executeTakeFirstOrThrow()
    ).hard_hit_mph
  /** Everything the builder was woken with since the last look. */
  const wakes = async (): Promise<string[]> => {
    const done = new Promise<void>(resolve => {
      settled = resolve
    })
    await sql`select pg_notify('hard_hit_settled', '')`.execute(f.h.db)
    await done
    return woken.splice(0)
  }

  before(async function () {
    f = await groupFixture()
    // Mike Trout coaches the Hawks without administering their division.
    await f.h.db
      .insertInto('scope_roles')
      .values({
        id: makeId('scopeRole'),
        user_id: userIdOfGumbo(103),
        scope_type: 'team',
        scope_id: f.teamA,
        role: 'coach',
        granted_by: userIdOfGumbo(101),
        granted_at: new Date()
      })
      .execute()
    const { rows } = await sql<{
      name: string
    }>`select current_database() as name`.execute(f.h.db)
    listener = new Client({
      connectionString: testDatabaseUrl.replace(/\/[^/]*$/, `/${rows[0].name}`)
    })
    await listener.connect()
    listener.on('notification', ({ channel, payload }) => {
      if (channel === 'hard_hit_settled') settled?.()
      else woken.push(payload ?? '')
    })
    await listener.query('listen game_stats')
    await listener.query('listen hard_hit_settled')
  })
  after(async function () {
    await listener.end()
    await f.h.close()
  })
  beforeEach(async function () {
    await f.h.db
      .updateTable('divisions')
      .set({ hard_hit_mph: null, hard_hit_page: null, hard_hit_choice: null })
      .where('id', '=', f.divisionA)
      .execute()
    await wakes()
  })

  it('is set and cleared by an administrator, and a change of it wakes the stats builder', async function () {
    expect((await read(`/divisions/${f.divisionA}`)).hardHitMph).equals(null)
    expect(await put('division', f.divisionA, { hardHitMph: 65 })).equals(200)
    expect(await stored()).equals(65)
    expect((await read(`/divisions/${f.divisionA}`)).hardHitMph).equals(65)
    expect(await wakes()).deep.equals(['all'])
    // The same again, or another field, counts nothing again.
    expect(await put('division', f.divisionA, { hardHitMph: 65 })).equals(200)
    expect(await put('division', f.divisionA, { name: 'Demo Regular' })).equals(
      200
    )
    expect(await stored()).equals(65)
    expect(await wakes()).deep.equals([])
    expect(await put('division', f.divisionA, { hardHitMph: null })).equals(200)
    expect(await stored()).equals(null)
    expect(await wakes()).deep.equals(['all'])
  })

  it('keeps the last a page chose, in whichever order its saves arrive', async function () {
    const choose = async (
      page: string,
      nth: number,
      hardHitMph: number | null
    ): Promise<void> => {
      expect(
        await put('division', f.divisionA, {
          hardHitMph,
          hardHitChoice: { page, nth }
        })
      ).equals(200)
    }
    await choose('first', 1, 55)
    await choose('first', 3, 65)
    await choose('first', 2, 60)
    expect(await stored()).equals(65)
    // The save dropped counts nothing again.
    expect(await wakes()).deep.equals(['all', 'all'])
    // Chosen back to what is stored, with the choice between still to come.
    await choose('first', 5, 65)
    await choose('first', 4, 70)
    expect(await stored()).equals(65)
    expect(await wakes()).deep.equals([])
    // Another page's choices are its own, and one that says none is taken.
    await choose('second', 1, 40)
    expect(await stored()).equals(40)
    expect(await put('division', f.divisionA, { hardHitMph: 45 })).equals(200)
    expect(await stored()).equals(45)
    // Two at once: the later stands.
    await Promise.all([choose('second', 3, 80), choose('second', 2, 75)])
    expect(await stored()).equals(80)
    expect(
      await put('division', f.divisionA, {
        hardHitMph: 90,
        hardHitChoice: { page: 'second', nth: 0 }
      })
    ).equals(400)
    expect(await stored()).equals(80)
  })

  it('is refused on a league and on a team, even to clear it', async function () {
    for (const hardHitMph of [65, null]) {
      expect(await put('league', f.leagueA, { hardHitMph })).equals(400)
      expect(await put('team', f.teamA, { hardHitMph })).equals(400)
    }
    expect(await wakes()).deep.equals([])
  })

  it('is refused out of its range, storing nothing the request sends', async function () {
    for (const hardHitMph of [29, 121, 50.5, '65', {}])
      expect(
        await put('division', f.divisionA, { name: 'Renamed', hardHitMph }),
        JSON.stringify(hardHitMph)
      ).equals(400)
    const refused = await f.h.request(
      'PUT',
      `/groups/division/${f.divisionA}`,
      { hardHitMph: 121 },
      101
    )
    expect(JSON.stringify(await refused.json())).includes(
      'Choose a whole number of mph from 30 to 120.'
    )
    expect(await stored()).equals(null)
    expect(await read(`/divisions/${f.divisionA}`)).nested.include({
      'group.name': 'Demo Regular'
    })
  })

  it('is set and read by nobody but an administrator', async function () {
    await put('division', f.divisionA, { hardHitMph: 65 })
    expect(await put('division', f.divisionA, { hardHitMph: 40 }, 103)).equals(
      403
    )
    expect(await stored()).equals(65)
    for (const userId of [103, 102, null])
      expect(
        await read(`/divisions/${f.divisionA}`, userId),
        String(userId)
      ).not.has.property('hardHitMph')
    // A league and a team have none to answer.
    expect(await read(`/leagues/${f.leagueA}`)).not.has.property('hardHitMph')
    expect(await read(`/teams/${f.teamA}`)).not.has.property('hardHitMph')
  })
})
