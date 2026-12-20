import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import { navigationAndLeave } from './teamsCard'

/**
 * The team's Parent Organizations card (`leagueTeamsSharedCard.e2e.ts`) in
 * Safari on the iPhone: Leave asks first, its Cancel writing nothing, then
 * the sheet's Leave takes the team out of the league. A league's page lists
 * no teams; the card's geometry, and the same walk in the desktop browser,
 * are `schedule/league/teams-card`.
 */

export default defineHarness({
  id: 'schedule/league/safari-teams-card',
  title:
    'In Safari on the iPhone, a team’s Parent Organizations card leaves its league only after review',
  kind: 'e2e',
  covers: [
    'src/app/components/ActionRow.tsx',
    'src/app/screens/ParentOrganizations.tsx',
    'src/app/screens/useBreakParent.tsx'
  ],
  stack: 'isolated',
  fixtures: ['settings-league'],
  exclusive: false,
  surfaces: {
    'web-safari-ios': {
      devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'allowed' }]
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 3,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'navigation-and-leave': async ctx => {
      const { m, leave, leagueId, parents } = await navigationAndLeave(ctx)
      await ctx.checkpoint(
        'team-left-league',
        {
          expect: [{ text: leave, absent: true }],
          readBack: async () => {
            expect(await parents()).not.includes(leagueId)
          }
        },
        m
      )
    }
  }
})
