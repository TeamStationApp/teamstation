import { expect } from 'chai'
import { after, before, describe, it } from 'mocha'

import { asUmpireSchedule } from '../../common/umpireCleaners'
import { userIdOfGumbo } from '../../common/userId'
import type { GroupFixture } from '../../test/groupFixtures'
import {
  addAcceptanceDivisions,
  freshUmpire,
  grantScopeRole
} from '../../test/umpireAcceptance'
import { UMPIRE_TEST_NOW, umpireFixture } from '../../test/umpireFixture'
import { parseUmpireFilters } from './schedule'

describe('umpire prior divisions filter', function () {
  this.timeout(60000)
  let f: GroupFixture
  let previous: string | undefined
  before(async () => {
    previous = process.env.TS_UMPIRE_NOW
    process.env.TS_UMPIRE_NOW = UMPIRE_TEST_NOW
    f = await umpireFixture()
  })
  after(async () => {
    await f?.h.close()
    if (previous == null) delete process.env.TS_UMPIRE_NOW
    else process.env.TS_UMPIRE_NOW = previous
  })
  const get = async (query = 'view=schedule', user = 101): Promise<Response> =>
    await f.h.request(
      'GET',
      `/leagues/${f.leagueA}/umpire-schedule?${query}`,
      undefined,
      user
    )
  it('validates boolean values and requires the explicit new view', async () => {
    expect(
      parseUmpireFilters({ priorDivisions: 'false' }).priorDivisions
    ).equals(false)
    expect(
      parseUmpireFilters({ priorDivisions: 'true' }).priorDivisions
    ).equals(true)
    for (const priorDivisions of ['1', '', true, ['true', 'false']])
      expect(() => parseUmpireFilters({ priorDivisions })).throws(
        'Supply one priorDivisions boolean'
      )
    expect((await get('priorDivisions=true')).status).equals(400)
    expect((await get('view=league&priorDivisions=false')).status).equals(400)
  })
  it('includes the division through its local ending day, and expands only for admins', async () => {
    const original = await f.h.db
      .selectFrom('divisions')
      .selectAll()
      .where('id', '=', f.divisionA)
      .executeTakeFirstOrThrow()
    try {
      await f.h.db
        .updateTable('divisions')
        .set({ ends_on: '2027-04-01', timezone: 'America/Los_Angeles' })
        .where('id', '=', f.divisionA)
        .execute()
      expect((await (await get()).json()).games).length(1)
      process.env.TS_UMPIRE_NOW = '2027-04-02T06:59:59Z'
      expect((await (await get()).json()).games).length(1)
      process.env.TS_UMPIRE_NOW = '2027-04-02T07:00:00Z'
      expect((await (await get()).json()).games).length(0)
      expect(
        (await (await get('view=schedule&priorDivisions=true')).json()).games
      ).length(1)
      expect(
        (
          await (
            await get('view=schedule&priorDivisions=true&levels=missing')
          ).json()
        ).games
      ).length(0)
      expect(
        (await (await get('view=schedule&priorDivisions=true&days=0')).json())
          .games
      ).length(0)
      expect(
        (
          await (
            await get(
              'view=schedule&priorDivisions=true&timezone=UTC&from=08:00&to=09:00'
            )
          ).json()
        ).games
      ).length(0)
      expect((await (await get('view=league')).json()).games).length(1)
      expect(
        (await get('view=schedule&priorDivisions=true', 104)).status
      ).equals(403)
      expect((await get('view=schedule', 104)).status).equals(200)
      expect((await get('view=schedule', 102)).status).equals(403)
    } finally {
      process.env.TS_UMPIRE_NOW = UMPIRE_TEST_NOW
      await f.h.db
        .updateTable('divisions')
        .set({ ends_on: original.ends_on, timezone: original.timezone })
        .where('id', '=', f.divisionA)
        .execute()
    }
  })
  it('admits an admin without an umpire role but preserves signup eligibility', async () => {
    await f.h.db
      .deleteFrom('league_umpires')
      .where('league_id', '=', f.leagueA)
      .where('user_id', '=', userIdOfGumbo(101))
      .execute()
    try {
      const response = await get()
      expect(response.status).equals(200)
      const body = await response.json()
      expect(asUmpireSchedule(body).view).equals('schedule')
      expect(body.games).length(1)
      expect(
        body.games[0].choices['uty_plate:1'].every(
          (c: { reason: string | null }) =>
            c.reason === 'outside your umpire schedule'
        )
      ).equals(true)
      expect((await get('view=umpire')).status).equals(403)
    } finally {
      await f.h.db
        .insertInto('league_umpires')
        .values({
          league_id: f.leagueA,
          user_id: userIdOfGumbo(101),
          granted_by: userIdOfGumbo(101)
        })
        .execute()
    }
  })
})

describe('prior divisions follow acceptance', function () {
  this.timeout(60000)
  let f: GroupFixture
  let previous: string | undefined
  before(async () => {
    previous = process.env.TS_UMPIRE_NOW
    process.env.TS_UMPIRE_NOW = UMPIRE_TEST_NOW
    f = await umpireFixture()
    await addAcceptanceDivisions(f)
  })
  after(async () => {
    await f?.h.close()
    if (previous == null) delete process.env.TS_UMPIRE_NOW
    else process.env.TS_UMPIRE_NOW = previous
  })
  const read = async (query: string, user: number): Promise<Response> =>
    await f.h.request(
      'GET',
      `/leagues/${f.leagueA}/umpire-schedule?${query}`,
      undefined,
      user
    )
  it("clears the admin's own reason on a past game outside the family's divisions", async () => {
    const body = await (
      await read('view=schedule&priorDivisions=true', 101)
    ).json()
    const past = body.games.find((g: any) => g.id === 'gam_umpire_past')
    const own = past.choices['uty_plate:1'].find(
      (c: any) => c.userId === userIdOfGumbo(101)
    )
    expect(own.reason).equals(null)
  })
  it("lists the later division's game, not the ended division's, to a team coach", async () => {
    const coach = await freshUmpire(f, 320)
    await grantScopeRole(f, coach, 'team', f.teamA)
    const body = await (await read('view=schedule', 320)).json()
    const ids = body.games.map((g: any) => g.id)
    expect(ids).includes('gam_umpire_other')
    expect(ids).not.includes('gam_umpire_past')
    const other = body.games.find((g: any) => g.id === 'gam_umpire_other')
    expect(
      other.choices['uty_plate:1'].find((c: any) => c.userId === coach).reason
    ).equals(null)
    const refused = await read('view=schedule&priorDivisions=true', 320)
    expect(refused.status).equals(403)
    expect((await refused.json()).message).equals(
      'Only league administrators can include prior divisions'
    )
  })
})
