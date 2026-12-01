import { expect } from 'chai'

import { makeId } from '../../../../src/common/ids'
import { readJson } from '../../../core/readback'
import { BlockedError } from '../../../core/result'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  api,
  contrast,
  go,
  literal,
  openAs,
  type Opened,
  openSettings,
  sql
} from '../../account/settings/settingsScreens'

/**
 * A league's Teams card (`leagueTeamsSharedCard.e2e.ts`): the same card as
 * a team's Parent Organizations, its rows a team's name over its seasons,
 * readable, with full-size controls; Add and Create open their screens, a
 * team and its season open their pages, and Leave asks first, its Cancel
 * writing nothing. A visitor and an empty league show no Leave. The legacy
 * run drew the card on a page of its own over a stubbed client; here it is
 * the league of the `settings-league` world on the stack.
 */

const SIZE = { width: 390, height: 844 }

interface League extends Opened {
  team: string
  league: string
  season: string
  kept: string
}

/** The world's league, with an external team it keeps beside Winter Wolves. */
async function league(ctx: HarnessContext): Promise<League> {
  const opened = await openSettings(ctx, { size: SIZE })
  const { web, ids, nonce } = opened
  // SectionHeader draws its title in capitals (`title.toUpperCase()`).
  await go(opened, web, '/account', 'EMAIL ADDRESSES')
  const kept = `Willow Woods Westward Wanderers ${nonce}`
  const made = await api(web, 'POST', '/teams', {
    kind: 'team',
    name: kept,
    external: true,
    custodian: { kind: 'league', id: ids.leagueA },
    idempotencyKey: `kept-team-${nonce}`
  })
  expect(made.status, JSON.stringify(made.body)).equals(201)
  await sql(
    ctx,
    'insert into season_teams (season_id, team_id, active) values ($1, $2, true)',
    [ids.seasonA, made.body.id as string]
  )
  return {
    ...opened,
    team: `Winter Wolves ${nonce}`,
    league: `Willow Woods ${nonce}`,
    season: `Winter Weekends ${nonce}`,
    kept
  }
}

/** Only the desktop browser exposes the computed styles these scenarios read. */
function desktopOnly(ctx: HarnessContext): void {
  if (ctx.surface !== 'web-chromium')
    throw new BlockedError(
      'needs the desktop browser: this scenario reads computed styles and geometry, which a phone browser through maestro-d does not expose'
    )
}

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
    'A league’s Teams card matches the shared relationship card and leaves a team only after review',
  kind: 'e2e',
  covers: [
    'src/app/screens/LeaguePage.tsx',
    'src/app/components/ActionRow.tsx',
    'src/app/screens/ParentOrganizations.tsx',
    'src/app/screens/ParticipationList.tsx',
    'src/app/screens/useBreakParent.tsx'
  ],
  stack: 'isolated',
  fixtures: ['settings-league'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } },
    'web-safari-ios': {
      devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'allowed' }]
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 8,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'card-matches-parent-card': async ctx => {
      desktopOnly(ctx)
      const opened = await league(ctx)
      const { web, ids } = opened
      const reference = await referenceCard(opened)
      await go(
        opened,
        web,
        `/groups/league/${ids.leagueA}?tab=teams`,
        opened.team
      )
      await web.page.evaluate(async () => await document.fonts.ready)
      const geometry = await web.page.evaluate(
        (team: string, season: string) => {
          const card = document.querySelector<HTMLElement>(
            '[data-testid="league-teams-card"]'
          )
          const divider = document.querySelector<HTMLElement>(
            '[data-testid="relationship-action-divider"]'
          )
          if (card == null || divider == null) throw new Error('No teams card')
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
          const row = rows[0].getBoundingClientRect()
          const line = divider.getBoundingClientRect()
          const gearGlyph = [
            ...document.querySelectorAll<HTMLElement>(
              '[aria-label="League settings"] *'
            )
          ].find(node => node.children.length === 0)
          if (gearGlyph?.parentElement == null)
            throw new Error('No League settings gear')
          return {
            labels: [team, season, 'Leave'].map(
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
        opened.season
      )
      const shown = JSON.stringify(geometry)
      for (const color of geometry.labels)
        expect(contrast(color, geometry.surface), shown).at.least(4.5)
      // A control's icon needs 3:1 against what it sits on.
      expect(contrast(geometry.gear[0], geometry.gear[1]), shown).at.least(3)
      expect(geometry.rows).equals(2)
      expect(geometry.children).equals(3)
      expect(geometry.surface).equals(reference.surface)
      expect(geometry.radius).equals(reference.radius)
      expect(geometry.padding).equals('0px')
      expect(Math.abs(geometry.ratio - 0.8), shown).lessThan(0.02)
      expect(
        geometry.top > 0 && geometry.bottom > 0 && !geometry.overflow,
        shown
      ).equals(true)
      for (const height of geometry.targets) expect(height, shown).at.least(48)
      // Two lines: the team's name, then its seasons starting under the name.
      const shape = await web.page.evaluate(
        (team: string, season: string, kept: string) => {
          const leaf = (text: string): DOMRect => {
            const found = [...document.querySelectorAll<HTMLElement>('*')].find(
              node => node.children.length === 0 && node.textContent === text
            )
            if (found == null) throw new Error(`No ${text}`)
            return found.getBoundingClientRect()
          }
          const name = leaf(team)
          const line = leaf(season)
          return {
            nameLeft: name.left,
            seasonLeft: line.left,
            seasonBelowName: line.top >= name.bottom,
            emblemRight: leaf('WW').right,
            gap: line.top - name.bottom,
            standardGap: leaf('Placeholder team').top - leaf(kept).bottom
          }
        },
        opened.team,
        opened.season,
        opened.kept
      )
      expect(Math.abs(shape.nameLeft - shape.seasonLeft)).at.most(1)
      expect(
        shape.seasonBelowName && shape.seasonLeft > shape.emblemRight
      ).equals(true)
      expect(shape.gap, `gap ${shape.gap}`).at.most(shape.standardGap + 2)
      await ctx.checkpoint('league-teams-card', {
        expect: [{ text: `.*${literal(opened.team)}.*` }, { text: 'Leave' }]
      })
    },
    'season-participants-card': async ctx => {
      desktopOnly(ctx)
      const opened = await league(ctx)
      const reference = await referenceCard(opened)
      const { web, ids } = opened
      await go(
        opened,
        web,
        `/groups/season/${ids.seasonA}/settings`,
        opened.kept
      )
      // Season Settings' participating teams share the same card.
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
      await ctx.checkpoint('season-participants', {
        expect: [{ text: `.*${literal(opened.kept)}.*` }]
      })
    },
    'readonly-and-empty': async ctx => {
      desktopOnly(ctx)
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
        await visitor.page.$(
          `[aria-label="Leave ${opened.team} from ${opened.league}"]`
        )
      ).equals(null)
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
      expect(await web.page.$('[data-testid="league-teams-card"]')).equals(null)
      expect(await web.page.$('[aria-label^="Leave "]')).equals(null)
      await ctx.checkpoint('empty', {
        expect: [{ text: '.*No teams in this league yet.*' }]
      })
    },
    'dark-and-large-text': async () => {
      throw new BlockedError(
        'impossible on a stack: no route of the app draws the dark theme (tsDark) or a 24-pixel rem; the legacy page set both through its own ScopedThemeProvider to check row-name contrast in dark (seasons, parents, season participants, players, season teams, participations, blackout, venue, schedule) and the long season link ending in an ellipsis at large text'
      )
    },
    'navigation-and-leave': async ctx => {
      const opened = await league(ctx)
      const { ids, origin, world } = opened
      const teamsTab = `${origin}/groups/league/${ids.leagueA}?tab=teams`
      const phone = ctx.surface === 'web-safari-ios'
      const m = phone
        ? await ctx.mobileBrowser('phone', `${origin}/sign-in`)
        : opened.web.m
      if (phone) await ctx.signIn('admin', m)
      const open = async (): Promise<void> => {
        await m.openLink({
          link: teamsTab,
          ...(phone ? { browser: true } : {})
        })
        await m.assertVisible({
          text: literal(`Open ${opened.team}`),
          timeout: 20000
        })
      }
      const visible = async (text: string): Promise<void> => {
        await m.assertVisible({ text, timeout: 15000 })
      }
      await open()
      await m.tapOn({ text: 'Add team' })
      await visible('.*Search by name or city.*')
      await open()
      await m.tapOn({ text: 'Create team' })
      await visible('.*Placeholder team.*')
      await open()
      await m.tapOn({ text: literal(`Open ${opened.team}`) })
      await visible(`.*${literal(opened.team)}.*`)
      await m.assertNotVisible({ text: literal(`Open ${opened.team}`) })
      await open()
      await m.tapOn({ text: literal(`Open ${opened.season}`) })
      await visible(`.*${literal(opened.season)}.*`)
      await open()
      const leave = literal(`Leave ${opened.team} from ${opened.league}`)
      await m.tapOn({ text: leave })
      await visible('.*Review relationship changes.*')
      await m.tapOn({ text: 'Cancel' })
      await visible(literal(`Open ${opened.team}`))
      const { signInTestAccount } =
        await import('../../../../src/test/passwordFixtures')
      const token = await signInTestAccount(
        `${origin}/api/v1`,
        world.accounts.admin
      )
      const parents = async (): Promise<string[]> =>
        (
          (await readJson(origin, `/api/v1/teams/${ids.teamA}`, {
            headers: { authorization: `Bearer ${token}` }
          })) as { parents: Array<{ id: string }> }
        ).parents.map(row => row.id)
      expect(await parents()).includes(ids.leagueA)
      await m.tapOn({ text: leave })
      await m.tapOn({ text: 'Break relationship' })
      await ctx.checkpoint(
        'team-left-league',
        {
          expect: [{ text: literal(`Open ${opened.team}`), absent: true }],
          readBack: async () => {
            expect(await parents()).not.includes(ids.leagueA)
          }
        },
        m
      )
    }
  }
})
