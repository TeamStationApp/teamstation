import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  answerNext,
  judged,
  motionPass,
  scriptRequests,
  textBox
} from '../../../rigs/app-shell/stateMotion'
import {
  answer,
  apiAs,
  CREATION_CLOCK,
  type CreationPage,
  openPage,
  rows,
  STAND_IN_CITY,
  until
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
    await page.press('Fall 2026', 'radio')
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

/** A season of the picker, by its name, whatever its control's role. */
async function pressSeason(page: CreationPage, name: string): Promise<void> {
  const role = await until(
    `the season "${name}"`,
    async () =>
      await page.web.web.evaluate(
        (label: string) =>
          ['radio', 'tab'].find(
            at =>
              document.querySelector(
                `[role="${at}"][aria-label="${label}"]`
              ) !== null
          ),
        name
      )
  )
  await page.press(name, role)
}

/** The picker's radio rows, and which are checked. */
async function seasonRows(
  page: CreationPage
): Promise<{ names: Array<string | null>; checked: Array<string | null> }> {
  return await page.web.web.evaluate(() => {
    const all = [
      ...document.querySelectorAll('[role="radiogroup"] [role="radio"]')
    ]
    return {
      names: all.map(row => row.getAttribute('aria-label')),
      checked: all
        .filter(row => row.getAttribute('aria-checked') === 'true')
        .map(row => row.getAttribute('aria-label'))
    }
  })
}

/**
 * A division's Time frame picker: its seasons as radio rows, its year a
 * pill, and each of its changes moving, with motion and with Reduce Motion.
 */
async function timeFrameSeasons(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture(WORLD)
  for (const reduced of [false, true]) {
    // Each pass saves a range of its own, on a division of its own.
    const id = reduced ? world.ids.playoffs : world.ids.divisionA
    const page = await openPage(ctx, 'leagueAdmin', {
      ...PINNED,
      reducedMotion: reduced
    })
    const { moves, done } = motionPass(ctx, page.web, reduced)
    const monthHeight = async (): Promise<number> =>
      await page.web.web.evaluate(() => {
        const grid = document.querySelector('[data-testid="calendar-month"]')
        return grid === null ? 0 : grid.getBoundingClientRect().height
      })
    try {
      await page.go(`/groups/division/${id}/settings`)
      await page.press('Time frame: Spring 2027')
      await pressSeason(page, 'Fall 2027')
      await page.text('September 2027')
      await page.m.waitForAnimationToEnd()
      if (!reduced)
        await page.m.takeScreenshot(ctx.artifact('season-picker.png'))
      expect(await seasonRows(page)).deep.equals({
        names: ['Winter 2027', 'Spring 2027', 'Summer 2027', 'Fall 2027'],
        checked: ['Fall 2027']
      })
      await page.present('[role="button"][aria-label="Year 2027"]')

      await moves('season-choice', async () => {
        await pressSeason(page, 'Summer 2027')
      })
      expect((await seasonRows(page)).checked).deep.equals(['Summer 2027'])
      await moves('year-step', async () => {
        await page.press('Year 2027')
      })
      // Two rows down the wheel, one at a time so each is in reach.
      for (const year of [2028, 2029]) {
        await page.m.tapOn({ css: `[data-testid="time-frame-year-${year}"]` })
        await page.m.waitForAnimationToEnd()
      }
      await moves('year-step-back', async () => {
        await page.press('Done')
      })
      await page.text('June 2029')

      // June 2029 and January 2030 have five weeks, December 2029 six.
      const five = await monthHeight()
      await moves('season-six-weeks', async () => {
        await pressSeason(page, 'Winter 2029')
      })
      await page.text('December 2029')
      const six = await monthHeight()
      expect(six, 'a month of six weeks is taller').greaterThan(five + 20)
      await moves('next-month', async () => {
        await page.press('Next month')
      })
      expect(Math.abs((await monthHeight()) - five)).lessThan(2)
      await moves('previous-month', async () => {
        await page.press('Previous month')
      })
      expect(Math.abs((await monthHeight()) - six)).lessThan(2)

      await moves('first-day-tap', async () => {
        await page.press('2029-12-05')
      })
      await moves('day-tap', async () => {
        await page.press('2029-12-12')
      })
      expect((await seasonRows(page)).checked).deep.equals([])
      // Brought into reach first, so that the press scrolls nothing.
      await page.web.web.evaluate(() => {
        const button = [
          ...document.querySelectorAll<HTMLElement>('[role="button"]')
        ].find(node => node.textContent === 'Use this range')
        if (button !== undefined) button.scrollIntoView({ block: 'center' })
      })
      // The row's name reads its new dates; its value cross-fades.
      await moves(
        'picker-close',
        async () => {
          await page.press('Use this range')
        },
        [/^Time frame: /]
      )
      await page.present(
        '[aria-label="Time frame: Dec 5, 2029 – Dec 12, 2029"]'
      )
      if (!reduced)
        await ctx.checkpoint(
          'time-frame-saved',
          {
            expect: [{ text: containing('Dec 5, 2029') }],
            readBack: async () => {
              const [stored] = await rows(
                ctx,
                'SELECT starts_on::text AS first, ends_on::text AS last FROM divisions WHERE id = $1',
                [id]
              )
              expect(stored).deep.equals({
                first: '2029-12-05',
                last: '2029-12-12'
              })
            }
          },
          page.m
        )
      done()
    } finally {
      await page.close()
    }
  }
}

/** What a scripted refusal says. */
const REFUSED = 'Refused by the test'
const NOTE = 'Editing this reference time frame does not move scheduled games.'

/**
 * A division's refused saves: a time frame's and a season's line each under
 * its own row, on the row's inset, and the name's under its field, with no
 * Retry settings. Each grows in, and collapses on the save that goes through.
 */
async function timeFrameRefused(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture(WORLD)
  const { ids, accounts } = world
  const api = await apiAs(ctx, accounts.leagueAdmin)
  const season = `Demo Season ${world.nonce}`
  await answer(
    await api('POST', '/seasons', {
      idempotencyKey: `season-${world.nonce}`,
      leagueId: ids.leagueA,
      name: season,
      startsOn: '2027-03-01',
      endsOn: '2027-05-31',
      timezone: 'UTC'
    }),
    201,
    'Creating the season'
  )
  for (const reduced of [false, true]) {
    const id = reduced ? ids.playoffs : ids.divisionA
    const page = await openPage(ctx, 'leagueAdmin', {
      ...PINNED,
      reducedMotion: reduced
    })
    const { web, m } = page
    const { moves, done } = motionPass(ctx, web, reduced)
    const refuse = async (): Promise<void> => {
      await answerNext(web, {
        method: 'PUT',
        path: `/groups/division/${id}$`,
        status: 500
      })
    }
    const pickFall = async (): Promise<void> => {
      await m.tapOn({ css: '[role="button"][aria-label^="Time frame: "]' })
      await pressSeason(page, 'Fall 2027')
      await page.text('September 2027')
    }
    const chooseSeason = async (): Promise<void> => {
      await m.tapOn({ text: 'Add to season' })
      await page.present(`[aria-label^="${season}"]`)
      await m.waitForAnimationToEnd()
    }
    try {
      await scriptRequests(web)
      await page.go(`/groups/division/${id}/settings`)
      await page.present('[role="button"][aria-label^="Time frame: "]')

      await pickFall()
      await refuse()
      await moves('time-frame-error', async () => {
        await page.press('Use this range')
      })
      await page.text(REFUSED)
      await m.waitForAnimationToEnd()
      if (!reduced) await m.takeScreenshot(ctx.artifact('time-frame-error.png'))
      const frame = {
        title: await textBox(web, 'Time frame'),
        note: await textBox(web, NOTE),
        line: await textBox(web, REFUSED)
      }
      await pickFall()
      // The row's name, which is only read out, changes with its dates.
      await moves(
        'time-frame-saved',
        async () => {
          await page.press('Use this range')
        },
        [/^Time frame: /]
      )
      await page.textGone(REFUSED)

      await chooseSeason()
      await refuse()
      await moves('season-refused', async () => {
        await m.tapOn({ css: `[aria-label^="${season}"]` })
      })
      await page.text(REFUSED)
      await m.waitForAnimationToEnd()
      if (!reduced) await m.takeScreenshot(ctx.artifact('season-refused.png'))
      const moved = {
        title: await textBox(web, 'Add to season'),
        note: await textBox(web, 'Reports to its league with no season'),
        line: await textBox(web, REFUSED)
      }
      await chooseSeason()
      await moves(
        'season-saved',
        async () => {
          await m.tapOn({ css: `[aria-label^="${season}"]` })
        },
        [/^Time frame: /]
      )
      await page.textGone(REFUSED)
      await page.text('Remove from season')

      const name = `Demo Renamed ${reduced ? 'Still' : 'Moving'} ${world.nonce}`
      await page.fill('Name', name)
      await refuse()
      await moves('division-error', async () => {
        await page.press('Save name')
      })
      await page.text(REFUSED)
      await m.waitForAnimationToEnd()
      const said = await textBox(web, REFUSED)
      const label = await textBox(web, 'NAME')
      const save = await textBox(web, 'Save name')
      expect(said.top, 'under the Name field').greaterThan(label.bottom)
      expect(said.bottom, 'before Save name').lessThan(save.top)
      await page.lacks('Retry settings')
      await moves('division-error-gone', async () => {
        await page.press('Save name')
      })
      await page.textGone(REFUSED)

      for (const [what, { title, note, line }] of Object.entries({
        frame,
        moved
      })) {
        expect(Math.abs(note.left - title.left), `${what} note`).lessThan(1.5)
        expect(Math.abs(line.left - title.left), `${what} line`).lessThan(1.5)
      }
      // The row's own 1 rem of padding, give or take the lines' leading.
      expect(frame.line.top - frame.note.bottom).within(12, 20)
      const [stored] = await rows(
        ctx,
        'SELECT name, starts_on::text AS first, season_id IS NOT NULL AS placed FROM divisions WHERE id = $1',
        [id]
      )
      expect(stored).deep.include({ name, placed: true })
      done()
    } finally {
      await page.close()
    }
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
    'src/app/components/DateRangePicker.tsx',
    'src/app/components/DateRangeRow.tsx',
    'src/app/components/RadioMark.tsx',
    'src/app/components/RadioRows.tsx',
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
    'public-discovery': publicDiscovery,
    'time-frame-refused': judged(timeFrameRefused),
    'time-frame-seasons': judged(timeFrameSeasons)
  }
})
