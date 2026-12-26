import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  answer,
  apiAs,
  CREATION_CLOCK,
  type CreationPage,
  openPage,
  rows,
  STAND_IN_CITY
} from '../../../rigs/people/creationWeb'
import { containing } from '../../../rigs/people/creationWebLogic'

/**
 * Creating a league, a division and a team from an empty Home, editing a
 * team's settings, and finding it signed out. The person is the
 * `league-pair` world's `emptyHome`, who belongs to nothing; the city is the
 * stack's Places stand-in's. The calendar is pinned to 6 October 2026 in Los
 * Angeles, so the division presets read Fall 2026.
 */

const WORLD = 'league-pair'

/** The stand-in's city, as the location sheet saves it. */
const SPRINGFIELD = {
  city: STAND_IN_CITY.city,
  region: 'Illinois',
  country: 'US',
  placeId: null,
  timezone: 'America/Chicago'
}

const PINNED = { clock: CREATION_CLOCK, timeZone: 'America/Los_Angeles' }

/** The groups `emptyHome` already made through the API, as far as `until` asks. */
async function madeGroups(
  ctx: HarnessContext,
  world: FixtureManifest,
  until: 'league' | 'division' | 'team'
): Promise<{ league: string; division?: string; team?: string; name: string }> {
  const api = await apiAs(ctx, world.accounts.emptyHome)
  const make = async (
    kind: 'leagues' | 'divisions' | 'teams',
    body: Record<string, unknown>
  ): Promise<string> =>
    (
      await answer<{ id: string }>(
        await api('POST', `/${kind}`, {
          idempotencyKey: `${kind}-${world.nonce}`,
          locality: SPRINGFIELD,
          ...body
        }),
        201,
        `Creating ${kind}`
      )
    ).id
  const league = await make('leagues', {
    name: `Demo Browser League ${world.nonce}`
  })
  if (until === 'league')
    return { league, name: `Demo Browser League ${world.nonce}` }
  const division = await make('divisions', {
    name: `Demo Browser Fall ${world.nonce}`,
    startsOn: '2026-12-31',
    endsOn: '2027-01-01',
    timezone: 'America/Chicago',
    parent: { kind: 'league', id: league }
  })
  if (until === 'division')
    return { league, division, name: `Demo Browser Fall ${world.nonce}` }
  const name = `Demo Browser Owls ${world.nonce}`
  const team = await make('teams', {
    name,
    parent: { kind: 'division', id: division }
  })
  return { league, division, team, name }
}

/** Finishes the photo and create steps every creation form ends with. */
async function finish(page: CreationPage, create: string): Promise<void> {
  await page.press('Continue')
  await page.press('Use initials')
  await page.press(create)
}

async function league(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture(WORLD)
  const name = `Demo Browser League ${world.nonce}`
  const page = await openPage(ctx, 'emptyHome', PINNED)
  try {
    await page.text('Create League')
    await page.lacks('Your teams')
    await ctx.checkpoint(
      'empty-home',
      {
        expect: [
          { text: 'Create League' },
          { text: containing('Your teams'), absent: true }
        ]
      },
      page.m
    )
    await page.press('Create League')
    await page.fill('League name', name)
    await page.text('recurring basis')
    await page.press('Continue')
    await page.chooseLocation('Location not set')
    await ctx.checkpoint(
      'league-location',
      { expect: [{ text: containing(STAND_IN_CITY.city) }] },
      page.m
    )
    await finish(page, 'Create League')
    await page.present('[aria-label="League settings"]')
    await ctx.checkpoint(
      'league-created',
      {
        expect: [{ text: 'League settings' }],
        readBack: async () => {
          // The searched city and its time zone, saved once.
          const made = await rows(
            ctx,
            'SELECT locality FROM leagues WHERE name = $1',
            [name]
          )
          expect(made).length(1)
          expect(made[0].locality).property('city', STAND_IN_CITY.city)
        }
      },
      page.m
    )
  } finally {
    await page.close()
  }
}

async function division(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture(WORLD)
  const made = await madeGroups(ctx, world, 'league')
  const name = `Demo Browser Fall ${world.nonce}`
  const page = await openPage(ctx, 'emptyHome', PINNED)
  try {
    await page.go(`/groups/league/${made.league}`)
    // A league page opens on its first tab; its divisions have a tab of their own.
    await page.press('Divisions', 'tab')
    await page.press('Create division')
    await page.fill('Division name', name)
    await page.press('Continue')
    // The name is the person's own; the presets are this and the next seasons.
    await page.text('Fall 2026')
    await ctx.checkpoint(
      'division-presets',
      { expect: [{ text: 'Fall 2026' }] },
      page.m
    )
    await page.press('Fall 2026')
    // The preset's own dates, whose first month the calendar opens on.
    await page.press('Dates: Sep 1, 2026 – Nov 30, 2026')
    for (const month of ['October 2026', 'November 2026', 'December 2026']) {
      await page.press('Next month')
      await page.text(month)
    }
    await page.press('2026-12-31')
    await page.press('Next month')
    await page.text('January 2027')
    await page.press('2027-01-01')
    await ctx.checkpoint(
      'division-custom-range',
      { expect: [{ text: 'Use this range' }] },
      page.m
    )
    await page.press('Use this range')
    // Made in a league, it shows the league's picture: the range is the last
    // step, with no photo step after it.
    await page.press('Create Division')
    await page.text(name)
    await page.present('[aria-label="Division settings"]')
    await ctx.checkpoint(
      'division-created',
      {
        expect: [{ text: 'Division settings' }],
        readBack: async () => {
          // A cross-year division in the league, with no team competing yet.
          const [stored] = await rows(
            ctx,
            'SELECT id, league_id FROM divisions WHERE name = $1',
            [name]
          )
          expect(stored.league_id).equals(made.league)
          expect(
            await rows(
              ctx,
              'SELECT 1 FROM division_teams WHERE division_id = $1',
              [stored.id]
            )
          ).length(0)
        }
      },
      page.m
    )
  } finally {
    await page.close()
  }
}

async function team(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture(WORLD)
  const made = await madeGroups(ctx, world, 'division')
  const name = `Demo Browser Owls ${world.nonce}`
  const page = await openPage(ctx, 'emptyHome', PINNED)
  try {
    await page.go(`/groups/division/${made.division}`)
    await page.press('Teams', 'tab')
    await page.press('Create team')
    await page.press('Team')
    await page.fill('Team name', name)
    await page.press('Continue')
    await page.chooseLocation(STAND_IN_CITY.city)
    await finish(page, 'Create Team')
    await page.text(name)
    await ctx.checkpoint(
      'team-created',
      {
        expect: [{ text: containing(name) }],
        readBack: async () => {
          // Made in a division: the division manages it, and it plays there.
          const [stored] = await rows(
            ctx,
            'SELECT id, league_id, picture_catalog_id FROM teams WHERE name = $1',
            [name]
          )
          expect(stored.league_id).equals(made.league)
          expect(stored.picture_catalog_id).equals(null)
          expect(
            await rows(
              ctx,
              'SELECT division_id FROM division_team_parents WHERE team_id = $1',
              [stored.id]
            )
          ).deep.equals([{ division_id: made.division }])
          expect(
            await rows(
              ctx,
              'SELECT division_id, active FROM division_teams WHERE team_id = $1',
              [stored.id]
            )
          ).deep.equals([{ division_id: made.division, active: true }])
        }
      },
      page.m
    )
  } finally {
    await page.close()
  }
}

async function settingsReload(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture(WORLD)
  const made = await madeGroups(ctx, world, 'team')
  const renamed = `${made.name} Renamed`
  const page = await openPage(ctx, 'emptyHome', PINNED)
  try {
    await page.go(`/groups/team/${made.team}`)
    await page.press('Manage')
    await page.text('Team management')
    await page.press('Add picture')
    await page.press('Use initials')
    await page.press('Save photo')
    // The sheet closes once the picture is saved. Until then the Name field
    // is read-only, and a key pressed in it is dropped.
    await page.gone('[aria-label="Dismiss photo chooser"]')
    await page.fill('Name', renamed)
    await page.press('Save name')
    await page.text(renamed)
    await page.reload()
    await page.text(renamed)
    await ctx.checkpoint(
      'renamed-after-reload',
      {
        expect: [{ text: containing(renamed) }],
        readBack: async () => {
          expect(
            await rows(ctx, 'SELECT name FROM teams WHERE id = $1', [made.team])
          ).deep.equals([{ name: renamed }])
        }
      },
      page.m
    )
  } finally {
    await page.close()
  }
}

async function publicDiscovery(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture(WORLD)
  const made = await madeGroups(ctx, world, 'team')
  const page = await openPage(ctx, null)
  try {
    await page.go('/sign-in')
    await page.press('Discover leagues, divisions and teams')
    await page.fill('Search leagues, divisions, teams and people', made.name)
    await page.press(`Open ${made.name}`)
    await page.press('Team', 'tab')
    await page.text(STAND_IN_CITY.city)
    const anybody = await apiAs(ctx, null)
    await ctx.checkpoint(
      'public-team',
      {
        // No way into the team's Settings, where its people are added.
        expect: [
          { text: containing(STAND_IN_CITY.city) },
          { text: 'Manage', absent: true }
        ],
        readBack: async () => {
          expect(
            (await anybody('GET', `/teams/${made.team}/roster`)).status
          ).equals(401)
        }
      },
      page.m
    )
    await page.gone('[aria-label="Manage"]', 1000)
    await page.reload()
    await page.text(made.name)
    await ctx.checkpoint(
      'public-team-reloaded',
      { expect: [{ text: containing(made.name) }] },
      page.m
    )
  } finally {
    await page.close()
  }
}

export default defineHarness({
  id: 'people/groups/create',
  title:
    'A league, division and team are created from an empty Home, edited, and found signed out',
  kind: 'e2e',
  covers: [
    'src/app/screens/CreateGroupScreen.tsx',
    'src/app/screens/GroupLocationPage.tsx',
    'src/app/screens/GroupSettingsScreen.tsx',
    'src/app/screens/GroupScreen.tsx',
    'src/app/screens/LoginScreen.tsx',
    'src/server/groups/createGroup.ts',
    'src/server/groups/publicSummary.ts',
    'src/server/routes/groups.ts'
  ],
  stack: 'isolated',
  fixtures: [WORLD],
  exclusive: false,
  surfaces: { 'web-chromium': { devices: [] } },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 10,
  guards: [],
  faults: [
    'api-500',
    'api-hang',
    'api-garbage',
    'wrong-data',
    'not-saved',
    'hidden-element',
    'blank-screen'
  ],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    league,
    division,
    team,
    'settings-reload': settingsReload,
    'public-discovery': publicDiscovery
  }
})
