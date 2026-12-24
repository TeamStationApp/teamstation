import { expect } from 'chai'
import { describe, it } from 'mocha'

import { asGroupDetail } from '../../common/publicGroups'
import { userIdOfGumbo } from '../../common/userId'
import {
  actor,
  DEMO_SEASON,
  groupFixture,
  seasonOfLeagueA
} from '../../test/groupFixtures'
import { createDraft } from '../drafts/setup'

describe('league page access to assessments and drafts', function () {
  this.timeout(60000)
  it('offers independent destinations and removes draft access when the participating team changes head coach', async () => {
    const f = await groupFixture()
    await seasonOfLeagueA(f)
    try {
      const flags = async (
        id: number | null
      ): Promise<Array<boolean | undefined>> => {
        const response = await f.h.request(
          'GET',
          '/leagues/' + f.leagueA,
          undefined,
          id
        )
        expect(response.status).eq(200)
        const group = asGroupDetail(await response.json())
        return [group.canOpenAssessments, group.canOpenDrafts]
      }
      expect(await flags(101)).deep.eq([true, true])
      expect(await flags(104)).deep.eq([false, false])
      await f.h.db
        .insertInto('scope_roles')
        .values({
          id: 'row-coach',
          scope_type: 'team',
          scope_id: f.teamA,
          user_id: userIdOfGumbo(104),
          role: 'coach',
          is_head_coach: false
        })
        .execute()
      expect(await flags(104)).deep.eq([false, false])
      await f.h.db
        .insertInto('division_teams')
        .values({ division_id: f.divisionA, team_id: f.teamA })
        .onConflict(oc => oc.doNothing())
        .execute()
      await f.h.db
        .insertInto('division_team_parents')
        .values({ division_id: f.divisionA, team_id: f.teamA })
        .onConflict(oc => oc.doNothing())
        .execute()
      await createDraft(f.h.db, actor(101), f.leagueA, {
        id: 'draft-row',
        name: 'Fall draft',
        seasonId: DEMO_SEASON
      })
      await f.h.db
        .insertInto('draft_teams')
        .values({ draft_id: 'draft-row', team_id: f.teamA, position: 0 })
        .execute()
      await f.h.db
        .updateTable('scope_roles')
        .set({ is_head_coach: true })
        .where('id', '=', 'row-coach')
        .execute()
      expect(await flags(104)).deep.eq([false, true])
      await f.h.db
        .updateTable('division_teams')
        .set({ active: false })
        .where('team_id', '=', f.teamA)
        .where('division_id', '=', f.divisionA)
        .execute()
      expect(await flags(104)).deep.eq([false, false])
      await f.h.db
        .updateTable('division_teams')
        .set({ active: true })
        .where('team_id', '=', f.teamA)
        .where('division_id', '=', f.divisionA)
        .execute()
      await f.h.db
        .updateTable('scope_roles')
        .set({ is_head_coach: false })
        .where('id', '=', 'row-coach')
        .execute()
      expect(await flags(104)).deep.eq([false, false])
      expect(await flags(null)).deep.eq([false, false])
    } finally {
      await f.h.close()
    }
  })
})
