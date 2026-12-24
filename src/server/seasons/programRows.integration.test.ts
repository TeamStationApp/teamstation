import { expect } from 'chai'
import { describe, it } from 'mocha'

import { asSeasonDetail } from '../../common/seasons'
import { userIdOfGumbo } from '../../common/userId'
import {
  actor,
  DEMO_SEASON,
  groupFixture,
  seasonOfLeagueA
} from '../../test/groupFixtures'
import { createDraft } from '../drafts/setup'
import { seasonRoutes } from '../routes/seasons'

describe('Season screen access to assessments and drafts', function () {
  this.timeout(60000)
  it('offers independent destinations and removes draft access when the participating team changes head coach', async () => {
    const f = await groupFixture(undefined, undefined, (app, { db, media }) => {
      app.use('/api/v1', seasonRoutes(db, media))
    })
    await seasonOfLeagueA(f)
    try {
      const flags = async (
        id: number | null
      ): Promise<Array<boolean | undefined>> => {
        const response = await f.h.request(
          'GET',
          '/seasons/' + DEMO_SEASON,
          undefined,
          id
        )
        expect(response.status).eq(200)
        const season = asSeasonDetail(await response.json())
        return [season.canOpenAssessments, season.canOpenDrafts]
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
      // The league's own read says nothing of either, even to its admins.
      const league = await f.h.request(
        'GET',
        '/leagues/' + f.leagueA,
        undefined,
        101
      )
      expect(await league.json()).not.any.keys(
        'canOpenAssessments',
        'canOpenDrafts'
      )
    } finally {
      await f.h.close()
    }
  })
})
