import { expect } from 'chai'

import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import {
  add,
  addedIs,
  buttonColour,
  isRed,
  oneLineRows,
  proof,
  remove,
  saveIs,
  search
} from '../../../rigs/league/assessmentPeople'
import {
  badgeColour,
  dragAbove,
  inColumn,
  rowOf,
  savedOrder,
  seedTeamSetup,
  shownOrder
} from '../../../rigs/league/draftTeamSetup'
import { NARROW, openPath, signedIn, WIDE } from '../../../rigs/umpires/session'
import { fitsWidth, until } from '../../../rigs/umpires/web'

/** The controls Team order no longer has. ("Remove" now heads a column.) */
const GONE = [
  { text: '^Move up$', absent: true },
  { text: '^Move down$', absent: true },
  { text: '^Allow admin proxy$', absent: true },
  { text: '^Remove proxy$', absent: true }
]

/**
 * A manager-less team's "Allow proxy" switch and every team's remove badge
 * sit in their columns, centred under the "Allow proxy" and "Remove"
 * headings, which head the list on Team order's line.
 */
async function inColumns(
  web: WebSession,
  proxyTeam: string,
  removeTeam: string
): Promise<void> {
  const proxy = await inColumn(
    web,
    'Allow proxy',
    `input[aria-label="Allow proxy for ${proxyTeam}"]`
  )
  expect(Math.abs(proxy.offset), '"Allow proxy" switch under its heading').lte(
    3
  )
  expect(proxy.below, '"Allow proxy" switch below its heading').gte(0)
  const badge = await inColumn(
    web,
    'Remove',
    `[aria-label="Remove ${removeTeam}"]`
  )
  expect(Math.abs(badge.offset), 'remove badge centred under "Remove"').lte(3)
  expect(badge.below, 'remove badge below its heading').gte(0)
}

/**
 * Draft setup's Team order and Add teams: a drag by the grip that a reload
 * keeps, the "Allow proxy" switch in its column for a manager-less team, the
 * red remove badge in its column and its confirmation, and Add teams'
 * one-line team rows, staged adds and switch-off removals with Cancel and
 * Save, at desktop and phone width.
 */
async function orderAndAddTeams(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  const setup = await seedTeamSetup(ctx, world)
  const { hawks, comets, foxes, owls } = setup.teams
  const admin = await signedIn(ctx, world, 'ada', WIDE, {
    clock: false,
    path: setup.path
  })
  const tap = async (web: WebSession, text: string): Promise<void> =>
    await web.m.tapOn({ text, timeout: 15000 })

  await shownOrder(admin, [hawks, comets, foxes])
  await ctx.checkpoint(
    'team-order-rows',
    {
      expect: [
        { text: '^1\\. Demo Hawks$' },
        { text: '^2\\. Comets$' },
        { text: '^3\\. Foxes$' },
        { text: '^Lou G.*' },
        { text: '^Team order$' },
        { text: '^Remove$' },
        ...GONE
      ],
      readBack: async () => {
        for (const team of [hawks, comets, foxes])
          expect(
            await admin.web.evaluate(
              (css: string) => document.querySelector(css) !== null,
              rowOf(team) + ' [data-roster-grip]'
            ),
            'a grip on every row'
          ).eq(true)
        await inColumns(admin, 'Comets', 'Foxes')
        expect(
          await admin.web.evaluate(
            () =>
              document.querySelector(
                'input[aria-label="Allow proxy for Demo Hawks"]'
              ) !== null
          ),
          'no proxy switch for a team with a manager'
        ).eq(false)
        expect(
          isRed(await badgeColour(admin, '[aria-label="Remove Foxes"]')),
          'the remove badge is red'
        ).eq(true)
      }
    },
    admin.m
  )
  await proof(ctx, admin, 'draft-team-order-1440.png')

  // A drag by the grip, kept across a reload.
  await dragAbove(admin, foxes, comets)
  await shownOrder(admin, [hawks, foxes, comets])
  await ctx.checkpoint(
    'dragged-above',
    {
      expect: [{ text: '^2\\. Foxes$' }, { text: '^3\\. Comets$' }],
      readBack: async () => {
        expect((await savedOrder(ctx, setup.draft)).map(t => t.team)).deep.eq([
          hawks,
          foxes,
          comets
        ])
      }
    },
    admin.m
  )
  await openPath(ctx, admin, setup.path)
  await shownOrder(admin, [hawks, foxes, comets])
  await ctx.checkpoint(
    'order-kept-on-reload',
    { expect: [{ text: '^2\\. Foxes$', timeout: 15000 }] },
    admin.m
  )

  // "Allow proxy" saves, and a reload keeps it.
  const proxySwitch = 'input[aria-label="Allow proxy for Comets"]'
  await admin.m.tapOn({ css: proxySwitch, timeout: 15000 })
  await until(
    admin,
    (css: string) => {
      const node = document.querySelector<HTMLInputElement>(css)
      if (node === null) return false
      return node.checked
    },
    proxySwitch
  )
  await ctx.checkpoint(
    'proxy-allowed',
    {
      readBack: async () => {
        expect(await savedOrder(ctx, setup.draft)).deep.eq([
          { team: hawks, proxy: false },
          { team: foxes, proxy: false },
          { team: comets, proxy: true }
        ])
      }
    },
    admin.m
  )
  await openPath(ctx, admin, setup.path)
  await shownOrder(admin, [hawks, foxes, comets])
  await ctx.checkpoint(
    'proxy-kept-on-reload',
    {
      readBack: async () => {
        expect(
          await admin.web.evaluate(() => {
            const node = document.querySelector<HTMLInputElement>(
              'input[aria-label="Allow proxy for Comets"]'
            )
            if (node === null) return false
            return node.checked
          })
        ).eq(true)
      }
    },
    admin.m
  )

  // The red X asks first, then removes the team.
  await admin.m.tapOn({ css: '[aria-label="Remove Foxes"]', timeout: 15000 })
  await ctx.checkpoint(
    'remove-badge-confirmation',
    {
      expect: [
        { text: '^Remove Foxes from Team setup draft\\?$', timeout: 15000 },
        { text: '^Remove team$' }
      ],
      readBack: async () => {
        expect(isRed(await buttonColour(admin, 'Remove team'))).eq(true)
        expect((await savedOrder(ctx, setup.draft)).length).eq(3)
      }
    },
    admin.m
  )
  await tap(admin, '^Remove team$')
  await shownOrder(admin, [hawks, comets])
  await ctx.checkpoint(
    'team-removed',
    {
      readBack: async () => {
        expect((await savedOrder(ctx, setup.draft)).map(t => t.team)).deep.eq([
          hawks,
          comets
        ])
      }
    },
    admin.m
  )

  // Add teams: the teams in the draft, each a one-line Search team row with
  // its emblem, its associations and its switch on beside it; Save grey
  // until a change.
  await tap(admin, '^Add teams$')
  await addedIs(admin, 'Demo Hawks', true)
  await addedIs(admin, 'Comets', true)
  await saveIs(admin, false)
  await ctx.checkpoint(
    'add-teams-rows',
    {
      expect: [
        { text: '^Cancel$' },
        { text: '^Save$' },
        { text: '^Done$', absent: true },
        { text: '^Added$', absent: true }
      ],
      readBack: async () => {
        const rows = await oneLineRows(admin)
        const added = rows.filter(row => row.remove)
        expect(
          added.map(row => row.label.split(',')[0]).sort(),
          'the teams in the draft, each with its switch on'
        ).deep.eq(['Comets', 'Demo Hawks'])
        for (const row of added)
          expect(
            row.ticker,
            `${row.label}: its associations on one line`
          ).not.eq(null)
      }
    },
    admin.m
  )
  await proof(ctx, admin, 'draft-add-teams-1440.png')
  // Cancel writes nothing.
  await search(admin, 'Search teams', 'owls')
  await add(admin, 'Owls')
  await saveIs(admin, true)
  await search(admin, 'Search teams', '')
  await remove(admin, 'Comets')
  await tap(admin, '^Cancel$')
  await shownOrder(admin, [hawks, comets])
  await ctx.checkpoint(
    'add-teams-cancel',
    {
      readBack: async () => {
        expect((await savedOrder(ctx, setup.draft)).map(t => t.team)).deep.eq([
          hawks,
          comets
        ])
      }
    },
    admin.m
  )
  // One added and one removed, then Save, after the confirmation.
  await tap(admin, '^Add teams$')
  await addedIs(admin, 'Comets', true)
  await saveIs(admin, false)
  await search(admin, 'Search teams', 'owls')
  await add(admin, 'Owls')
  await search(admin, 'Search teams', '')
  await remove(admin, 'Comets')
  await saveIs(admin, true)
  await tap(admin, '^Save$')
  await ctx.checkpoint(
    'add-teams-confirmation',
    {
      expect: [
        { text: '^Remove Comets from Team setup draft\\?$', timeout: 15000 },
        { text: '^Remove$' }
      ],
      readBack: async () => {
        expect((await savedOrder(ctx, setup.draft)).length).eq(2)
      }
    },
    admin.m
  )
  await tap(admin, '^Remove$')
  await shownOrder(admin, [hawks, owls])
  await ctx.checkpoint(
    'add-teams-done',
    {
      expect: [{ text: '^2\\. Owls$', timeout: 15000 }, ...GONE],
      readBack: async () => {
        expect((await savedOrder(ctx, setup.draft)).map(t => t.team)).deep.eq([
          hawks,
          owls
        ])
      }
    },
    admin.m
  )

  // At phone width.
  const phone = await signedIn(ctx, world, 'ada', NARROW, {
    clock: false,
    path: setup.path
  })
  await shownOrder(phone, [hawks, owls])
  await ctx.checkpoint(
    'phone-team-order',
    {
      expect: [{ text: '^2\\. Owls$' }, ...GONE],
      readBack: async () => {
        expect(await fitsWidth(phone)).eq(true)
        // The columns hold at phone width: the name ellipsizes before them.
        await inColumns(phone, 'Owls', 'Owls')
      }
    },
    phone.m
  )
  await proof(ctx, phone, 'draft-team-order-390.png')
}

export default defineHarness({
  id: 'league/draft/team-setup',
  title:
    'A league administrator orders draft teams by dragging, allows a proxy, removes a team and stages Add teams by tap and switch',
  kind: 'e2e',
  covers: [
    'src/app/drafts/DraftTeamOrder.tsx',
    'src/app/drafts/LeagueDraftScreen.tsx',
    'src/app/components/RemoveBadge.tsx',
    'src/app/assessments/PoolSearch.tsx',
    'src/server/drafts/board.ts',
    'src/server/drafts/choices.ts'
  ],
  stack: 'isolated',
  fixtures: ['umpire-league'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 6,
  guards: [],
  faults: ['api-500', 'not-saved', 'wrong-data'],
  manual: false,
  scenarios: { 'order-and-add-teams': orderAndAddTeams }
})
