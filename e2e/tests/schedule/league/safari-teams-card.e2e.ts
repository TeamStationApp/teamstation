import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import { literal } from '../../account/settings/settingsScreens'
import { navigationAndLeave } from './teamsCard'

/**
 * A league's Teams card (`leagueTeamsSharedCard.e2e.ts`) in Safari on the
 * iPhone: Add and Create open their screens, a team and its division open
 * their pages, and Leave asks first, its Cancel writing nothing, then
 * Break relationship takes the team out of the league. The card's
 * geometry, and the same walk in the desktop browser, are
 * `schedule/league/teams-card`.
 */

export default defineHarness({
  id: 'schedule/league/safari-teams-card',
  title:
    'In Safari on the iPhone, a league’s Teams card opens its screens and leaves a team only after review',
  kind: 'e2e',
  covers: [
    'src/app/screens/LeaguePage.tsx',
    'src/app/screens/leagueTeamRows.ts',
    'src/app/components/ActionRow.tsx',
    'src/app/screens/ParticipationList.tsx',
    'src/app/screens/useBreakParent.tsx'
  ],
  stack: 'isolated',
  fixtures: ['settings-league'],
  exclusive: false,
  surfaces: {
    'web-safari-ios': {
      devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'allowed' }],
      // The set-up opens the team's settings in a desktop browser.
      browser: { role: 'browser', needs: [] }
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
      const { m, team, leagueId, parents } = await navigationAndLeave(ctx)
      await ctx.checkpoint(
        'team-left-league',
        {
          expect: [{ text: literal(`Open ${team}`), absent: true }],
          readBack: async () => {
            expect(await parents()).not.includes(leagueId)
          }
        },
        m
      )
    }
  }
})
