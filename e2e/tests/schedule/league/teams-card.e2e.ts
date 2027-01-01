/* eslint-disable @typescript-eslint/prefer-optional-chain -- Serialized page callbacks cannot capture Sucrase's generated helper functions. */
import { expect } from 'chai'

import { makeId } from '../../../../src/common/ids'
import { BlockedError } from '../../../core/result'
import { defineHarness } from '../../../core/spec'
import { exists } from '../../../core/webReads'
import {
  contrast,
  go,
  literal,
  openAs,
  sql
} from '../../account/settings/settingsScreens'
import { type League, league, navigationAndLeave, SIZE } from './teamsCard'

/**
 * A league's Teams card (`leagueTeamsSharedCard.e2e.ts`) in the desktop
 * browser: the same card as a team's Parent Organizations, its rows a
 * team's name over its divisions, readable, with full-size controls; Add and
 * Create open their screens, a team and its division open their pages, and
 * Leave asks first, its Cancel writing nothing. A visitor and an empty
 * league show no Leave. The legacy run drew the card on a page of its own
 * over a stubbed client; here it is the league of the `settings-league`
 * world on the stack. The geometry scenarios read computed styles, which
 * only the desktop browser exposes; navigation and Leave in Safari on the
 * iPhone are `schedule/league/safari-teams-card`.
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
  return await web.web.evaluate((label: string) => {
    // The card by its own name: each row stands in the part it grows in.
    const leave = document.querySelector(`[aria-label="${label}"]`)
    const card =
      leave == null
        ? null
        : leave.closest('[data-testid="parent-organizations-card"]')
    if (card == null) throw new Error('No Parent Organizations card')
    const css = getComputedStyle(card)
    return { surface: css.backgroundColor, radius: css.borderTopLeftRadius }
  }, `Leave ${opened.league}`)
}

export default defineHarness({
  id: 'schedule/league/teams-card',
  title:
    'A league’s Teams card matches the shared relationship card and leaves a team only after review',
  kind: 'e2e',
  covers: [
    'src/app/screens/LeaguePage.tsx',
    'src/app/screens/leagueTeamRows.ts',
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
    'card-matches-parent-card': async ctx => {
      const opened = await league(ctx)
      const { web, ids } = opened
      const reference = await referenceCard(opened)
      await go(
        opened,
        web,
        `/groups/league/${ids.leagueA}?tab=teams`,
        opened.team
      )
      await web.web.evaluate(async () => await document.fonts.ready)
      const geometry = await web.web.evaluate(
        (team: string, division: string) => {
          const card = document.querySelector<HTMLElement>(
            '[data-testid="league-teams-card"]'
          )
          if (card == null) throw new Error('No teams card')
          // The card's own Leave separator, as the legacy page measured it.
          const divider = card.querySelector<HTMLElement>(
            '[data-testid="relationship-action-divider"]'
          )
          if (divider == null) throw new Error('No Leave separator in the card')
          const leaf = (text: string): HTMLElement => {
            const found = [...card.querySelectorAll<HTMLElement>('*')].find(
              node => node.children.length === 0 && node.textContent === text
            )
            if (found == null) throw new Error(`No ${text} in the card`)
            return found
          }
          const css = getComputedStyle(card)
          const rows = [
            ...card.querySelectorAll<HTMLElement>(
              '[data-testid="relationship-action-row"]'
            )
          ]
          // The separator against its own row: the kept placeholder team,
          // which has no Leave, may come first (`leagueTeamRows`).
          const owner = divider.closest<HTMLElement>(
            '[data-testid="relationship-action-row"]'
          )
          if (owner == null) throw new Error('Leave separator outside a row')
          const row = owner.getBoundingClientRect()
          const line = divider.getBoundingClientRect()
          const gearGlyph = [
            ...document.querySelectorAll<HTMLElement>(
              '[aria-label="League settings"] *'
            )
          ].find(node => node.children.length === 0)
          // No `?.` in the page: the test transform's helper is not there.
          if (gearGlyph == null || gearGlyph.parentElement == null)
            throw new Error('No League settings gear')
          return {
            labels: [team, division, 'Leave'].map(
              text => getComputedStyle(leaf(text)).color
            ),
            gear: [
              getComputedStyle(gearGlyph).color,
              getComputedStyle(gearGlyph.parentElement).backgroundColor
            ],
            rows: rows.length,
            children: card.children.length,
            surface: css.backgroundColor,
            radius: css.borderTopLeftRadius,
            padding: css.padding,
            ratio: line.height / row.height,
            top: line.top - row.top,
            bottom: row.bottom - line.bottom,
            overflow: document.documentElement.scrollWidth > innerWidth,
            targets: [
              ...card.querySelectorAll<HTMLElement>('[role="button"]')
            ].map(node => node.getBoundingClientRect().height)
          }
        },
        opened.team,
        opened.division
      )
      const shown = JSON.stringify(geometry)
      for (const color of geometry.labels)
        expect(contrast(color, geometry.surface), shown).at.least(4.5)
      // A control's icon needs 3:1 against what it sits on.
      expect(contrast(geometry.gear[0], geometry.gear[1]), shown).at.least(3)
      expect(geometry.rows, shown).equals(2)
      expect(geometry.children, shown).equals(3)
      expect(geometry.surface, shown).equals(reference.surface)
      expect(geometry.radius, shown).equals(reference.radius)
      expect(geometry.padding, shown).equals('0px')
      expect(Math.abs(geometry.ratio - 0.8), shown).lessThan(0.02)
      expect(
        geometry.top > 0 && geometry.bottom > 0 && !geometry.overflow,
        shown
      ).equals(true)
      for (const height of geometry.targets) expect(height, shown).at.least(48)
      // Two lines: the team's name, then its divisions starting under the name.
      const shape = await web.web.evaluate(
        (team: string, division: string, kept: string) => {
          const node = (text: string, within: ParentNode): HTMLElement => {
            const found = [...within.querySelectorAll<HTMLElement>('*')].find(
              each => each.children.length === 0 && each.textContent === text
            )
            if (found == null) throw new Error(`No ${text}`)
            return found
          }
          const leaf = (text: string): DOMRect =>
            node(text, document).getBoundingClientRect()
          const name = leaf(team)
          // The team row's own emblem and divisions: the league's hero shows
          // "WW" too, and the kept placeholder team plays the same division,
          // its row first, the division beside "Placeholder team".
          const teamRow = node(team, document).closest(
            '[data-testid="relationship-action-row"]'
          )
          if (teamRow == null) throw new Error(`No row for ${team}`)
          // The line's first link, whichever division it is: Winter Wolves
          // plays Winter Weekends and Spring Playoffs, and the server lists
          // a team's divisions by id (`publicSummary.ts`, `divisionIds.sort()`),
          // random per world. GroupRelationshipRow puts the first link's
          // text at the title's left edge, the rest after it.
          const links = [
            ...teamRow.querySelectorAll<HTMLElement>('[aria-label^="Open "]')
          ].filter(link => link.getAttribute('aria-label') !== `Open ${team}`)
          if (
            !links.some(
              link => link.getAttribute('aria-label') === `Open ${division}`
            )
          )
            throw new Error(`No ${division} link in the row for ${team}`)
          // No `??` in the page either: the same missing helper.
          const first = links[0]
          const label = String(first.getAttribute('aria-label')).slice(5)
          const line = node(label, first).getBoundingClientRect()
          return {
            firstDivision: label,
            nameLeft: name.left,
            divisionLeft: line.left,
            divisionBelowName: line.top >= name.bottom,
            emblemRight: node('WW', teamRow).getBoundingClientRect().right,
            gap: line.top - name.bottom,
            standardGap: leaf('Placeholder team').top - leaf(kept).bottom
          }
        },
        opened.team,
        opened.division,
        opened.kept
      )
      const outline = JSON.stringify(shape)
      expect(Math.abs(shape.nameLeft - shape.divisionLeft), outline).at.most(1)
      expect(
        shape.divisionBelowName && shape.divisionLeft > shape.emblemRight,
        outline
      ).equals(true)
      expect(shape.gap, `gap ${shape.gap}`).at.most(shape.standardGap + 2)
      await ctx.checkpoint('league-teams-card', {
        expect: [{ text: `.*${literal(opened.team)}.*` }, { text: 'Leave' }]
      })
    },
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
      const participants = await web.web.evaluate(() => {
        const card = document.querySelector(
          '[data-testid="participating-teams-list"]'
        )
        if (card === null) throw new Error('No participating teams list')
        return {
          surface: getComputedStyle(card).backgroundColor,
          radius: getComputedStyle(card).borderTopLeftRadius,
          rows: card.querySelectorAll('[data-testid="relationship-action-row"]')
            .length,
          // The rows, flush to the card's edge, the second holding the divider
          // above it: the two come and go together.
          children: card.children.length,
          dividers: [...card.querySelectorAll('*')].filter(node => {
            const line = node.getBoundingClientRect()
            return line.height === 1 && line.width > card.clientWidth / 2
          }).length,
          padding: getComputedStyle(card).padding
        }
      })
      expect(participants).deep.equals({
        ...reference,
        rows: 2,
        children: 2,
        dividers: 1,
        padding: '0px'
      })
      await ctx.checkpoint('division-participants', {
        expect: [{ text: `.*${literal(opened.kept)}.*` }]
      })
    },
    'readonly-and-empty': async ctx => {
      const opened = await league(ctx)
      const { ids, nonce, world } = opened
      // A visitor sees the league's teams and no Leave.
      const visitor = await openAs(ctx, opened, 'visitor', SIZE)
      await go(
        opened,
        visitor,
        `/groups/league/${ids.leagueA}?tab=teams`,
        opened.team
      )
      expect(
        await exists(
          visitor,
          `[aria-label="Leave ${opened.team} from ${opened.league}"]`
        )
      ).equals(false)
      await ctx.checkpoint(
        'readonly',
        {
          expect: [
            { text: `.*${literal(opened.team)}.*` },
            {
              text: literal(`Leave ${opened.team} from ${opened.league}`),
              absent: true
            }
          ]
        },
        visitor.m
      )
      // A league with no teams says so, and draws no card.
      const empty = makeId('league')
      await sql(
        ctx,
        `insert into leagues (id, name, created_at, updated_at) values ($1, $2, now(), now())`,
        [empty, `Empty League ${nonce}`]
      )
      await sql(
        ctx,
        `insert into scope_roles (id, user_id, scope_type, scope_id, role, granted_at)
         values ($1, $2, 'league', $3, 'admin', now())`,
        [makeId('scopeRole'), world.accounts.admin.userId, empty]
      )
      const { web } = opened
      await go(
        opened,
        web,
        `/groups/league/${empty}?tab=teams`,
        'No teams in this league yet.'
      )
      expect(await exists(web, '[data-testid="league-teams-card"]')).equals(
        false
      )
      expect(await exists(web, '[aria-label^="Leave "]')).equals(false)
      // The admin's window: the visitor's, opened after it, is the default.
      await ctx.checkpoint(
        'empty',
        { expect: [{ text: '.*No teams in this league yet.*' }] },
        web.m
      )
    },
    'dark-and-large-text': async () => {
      throw new BlockedError(
        'impossible on a stack: no route of the app draws the dark theme (tsDark) or large text (a 21.6-pixel rem at most); the legacy page set both through its own ScopedThemeProvider to check row-name contrast in dark (divisions, parents, division participants, players, division teams, participations, blackout, venue, schedule) and the long division link ending in an ellipsis at large text'
      )
    },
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
