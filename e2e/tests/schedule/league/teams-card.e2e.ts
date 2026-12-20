import { expect } from 'chai'

import { BlockedError } from '../../../core/result'
import { defineHarness } from '../../../core/spec'
import { go, literal } from '../../account/settings/settingsScreens'
import { type League, league, navigationAndLeave } from './teamsCard'

/**
 * The shared relationship card (`leagueTeamsSharedCard.e2e.ts`) in the
 * desktop browser: Division Settings' participating teams draw the same card
 * as a team's Parent Organizations, and the team's Parent Organizations card
 * leaves its league only after review, its Cancel writing nothing. A league's
 * page lists no teams: its teams are reached through its divisions. Here it
 * is the league of the `settings-league` world on the stack. The leave in
 * Safari on the iPhone is `schedule/league/safari-teams-card`.
 */

/** The Parent Organizations card on the team's settings: the reference. */
async function referenceCard(
  opened: League
): Promise<{ surface: string; radius: string }> {
  const { web, ids } = opened
  await go(
    opened,
    web,
    `/groups/team/${ids.teamA}/settings`,
    'PARENT ORGANIZATIONS'
  )
  return await web.page.evaluate((label: string) => {
    const leave = document.querySelector(`[aria-label="${label}"]`)
    const row =
      leave == null
        ? null
        : leave.closest('[data-testid="relationship-action-row"]')
    const card = row == null ? null : row.parentElement
    if (card == null) throw new Error('No Parent Organizations card')
    const css = getComputedStyle(card)
    return { surface: css.backgroundColor, radius: css.borderTopLeftRadius }
  }, `Leave ${opened.league}`)
}

export default defineHarness({
  id: 'schedule/league/teams-card',
  title:
    'Division Settings’ teams card matches the Parent Organizations card, which leaves a league only after review',
  kind: 'e2e',
  covers: [
    'src/app/components/ActionRow.tsx',
    'src/app/screens/ParentOrganizations.tsx',
    'src/app/screens/ParticipationList.tsx',
    'src/app/screens/useBreakParent.tsx'
  ],
  stack: 'isolated',
  fixtures: ['settings-league'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 7,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'division-participants-card': async ctx => {
      const opened = await league(ctx)
      const reference = await referenceCard(opened)
      const { web, ids } = opened
      await go(
        opened,
        web,
        `/groups/division/${ids.divisionA}/settings`,
        opened.kept
      )
      // Division Settings' participating teams share the same card.
      const participants = await web.page.$eval(
        '[data-testid="participating-teams-list"]',
        card => ({
          surface: getComputedStyle(card).backgroundColor,
          radius: getComputedStyle(card).borderTopLeftRadius,
          rows: card.querySelectorAll('[data-testid="relationship-action-row"]')
            .length,
          // Rows and the dividers between them, flush to the card's edge.
          children: card.children.length,
          padding: getComputedStyle(card).padding
        })
      )
      expect(participants).deep.equals({
        ...reference,
        rows: 2,
        children: 3,
        padding: '0px'
      })
      await ctx.checkpoint('division-participants', {
        expect: [{ text: `.*${literal(opened.kept)}.*` }]
      })
    },
    'dark-and-large-text': async () => {
      throw new BlockedError(
        'impossible on a stack: no route of the app draws the dark theme (tsDark) or a 24-pixel rem; the legacy page set both through its own ScopedThemeProvider to check row-name contrast in dark (divisions, parents, division participants, players, division teams, participations, blackout, venue, schedule) and the long division link ending in an ellipsis at large text'
      )
    },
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
