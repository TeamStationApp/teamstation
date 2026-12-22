import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  answerNext,
  judged,
  motionPass,
  release,
  scriptRequests,
  textBox
} from '../../../rigs/app-shell/stateMotion'
import {
  answer,
  apiAs,
  CREATION_CLOCK,
  openPage,
  rows,
  STAND_IN_CITY
} from '../../../rigs/people/creationWeb'
import { PHOTO_INPUT, solidPng } from '../../../rigs/schedule/schedulerSteps'

/**
 * Every state change of the creation and settings surfaces moves: each is
 * made inside a motion check, with motion and again with Reduce Motion.
 * Where a read or a save must wait or fail, a script in the page answers it.
 * The people are the `league-pair` world's.
 */

const WORLD = 'league-pair'

const PINNED = { clock: CREATION_CLOCK, timeZone: 'America/Los_Angeles' }

/** A division made in a league: its steps, dialog, lines and refused save. */
async function createFlow(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture(WORLD)
  const league = world.ids.leagueA
  for (const reduced of [false, true]) {
    const name = `Demo Motion ${reduced ? 'Still' : 'Moving'} ${world.nonce}`
    const page = await openPage(ctx, 'leagueAdmin', {
      ...PINNED,
      reducedMotion: reduced
    })
    const { moves, done } = motionPass(ctx, page.web, reduced)
    try {
      // The league's details wait, then fail.
      await scriptRequests(page.web, [
        {
          method: 'GET',
          path: `/leagues/${league}$`,
          hold: true,
          status: 500
        }
      ])
      await page.go(`/create/division?parentKind=league&parentId=${league}`)
      await page.text('Loading parent details…')
      await moves('create-loading', async () => {
        await release(page.web)
      })
      await page.text('Retry parent details')
      await moves('create-retry', async () => {
        await page.press('Retry parent details')
      })
      await page.textGone('Retry parent details')
      await page.fill('Division name', name)
      await moves('create-steps', async () => {
        await page.press('Continue')
      })
      // The Dates row's name reads its new dates; its value cross-fades.
      await moves(
        'create-preset',
        async () => {
          await page.press('Fall 2026', 'radio')
        },
        [/^Dates: /]
      )
      await moves('create-dates-open', async () => {
        await page.press('Dates: Sep 1, 2026 – Nov 30, 2026')
      })
      await moves('create-dates-close', async () => {
        await page.press('Cancel')
      })
      await answerNext(page.web, {
        method: 'POST',
        path: '/divisions$',
        status: 500
      })
      // The button gives its words up to its own spinner while it saves.
      await moves(
        'create-error',
        async () => {
          await page.press('Create Division')
        },
        ['Create Division']
      )
      await page.present('[role="alert"]')
      await moves('create-previous', async () => {
        await page.press('Previous step')
      })
      expect(
        await page.web.page.evaluate(
          () => document.querySelectorAll('[role="alert"]').length
        ),
        'the refused save’s line went'
      ).equals(0)
      await page.press('Continue')
      await page.press('Create Division')
      await page.present('[aria-label="Division settings"]')
      const [made] = await rows(
        ctx,
        'SELECT starts_on::text AS first, ends_on::text AS last FROM divisions WHERE name = $1',
        [name]
      )
      expect(made).deep.equals({ first: '2026-09-01', last: '2026-11-30' })
      done()
    } finally {
      await page.close()
    }
  }
}

/**
 * A team made from Home by an administrator of two leagues: its location
 * sheet, its photo or initials, and the divisions a league rules out.
 */
async function createTeam(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture(WORLD)
  const other = `Demo Other League ${world.nonce}`
  const api = await apiAs(ctx, world.accounts.leagueAdmin)
  await answer(
    await api('POST', '/leagues', {
      idempotencyKey: `other-${world.nonce}`,
      name: other,
      locality: {
        city: STAND_IN_CITY.city,
        region: 'Illinois',
        country: 'US',
        placeId: null,
        timezone: 'America/Chicago'
      }
    }),
    201,
    'Creating the other league'
  )
  const photos = [
    ctx.artifact('photo-blue.png'),
    ctx.artifact('photo-green.png'),
    ctx.artifact('notes.txt')
  ]
  writeFileSync(photos[0], solidPng(96, 96, [21, 101, 192]))
  writeFileSync(photos[1], solidPng(96, 96, [46, 125, 50]))
  writeFileSync(photos[2], 'Not a photo')
  for (const reduced of [false, true]) {
    const name = `Demo Motion ${reduced ? 'Owls' : 'Hawks'} ${world.nonce}`
    const page = await openPage(ctx, 'leagueAdmin', {
      ...PINNED,
      reducedMotion: reduced
    })
    const { m } = page
    const { moves, done } = motionPass(ctx, page.web, reduced)
    const pick = async (photo: string): Promise<void> => {
      await page.press('Add Photo')
      await m.uploadFile({ css: PHOTO_INPUT, path: photo, timeout: 15000 })
    }
    try {
      await page.go('/create/team')
      await page.fill('Team name', name)
      await moves('create-team-step', async () => {
        await page.press('Continue')
      })
      const openLocation = async (): Promise<void> => {
        await m.tapOn({ text: 'Location not set' })
      }
      await moves('create-location-open', openLocation)
      await moves('create-location-cancel', async () => {
        await page.press('Cancel')
      })
      await openLocation()
      await page.fill('City', STAND_IN_CITY.query)
      await page.press(`Choose ${STAND_IN_CITY.choice}`)
      // The row takes its city while the sheet still covers it.
      await moves(
        'create-location',
        async () => {
          await page.press('Save')
        },
        [
          /^Location not set/,
          'Add a city',
          /^Springfield, Illinois/,
          'United States',
          // Save's words give way to its spinner as it saves, and fade back.
          'Save'
        ]
      )
      await page.text(STAND_IN_CITY.city)
      await page.press('Continue')
      await page.text('Add Photo')

      await moves('create-photo-first', async () => {
        await pick(photos[0])
      })
      await page.present('[aria-label="Your selected photo"]')
      await moves('create-photo-second', async () => {
        await pick(photos[1])
      })
      await moves('create-photo-error', async () => {
        await pick(photos[2])
      })
      await page.present('[role="alert"]')
      await moves('create-photo', async () => {
        await page.press('Use initials')
      })
      await page.text('Initials selected.')
      await page.press('Continue')
      await page.text('Add Team to Division or League')
      await moves('create-parents', async () => {
        await page.press(other, 'radio')
      })
      await page.text('In a different league from your other choices')
      await moves('create-parents-back', async () => {
        await page.press(other, 'radio')
      })
      await page.textGone('In a different league from your other choices')
      await page.press('Create Team')
      await page.text(name)
      expect(
        await rows(ctx, 'SELECT 1 FROM teams WHERE name = $1', [name])
      ).length(1)
      done()
    } finally {
      await page.close()
    }
  }
}

/**
 * Season settings: a refused read and its Retry, refused dates on a line
 * under their row, a refused name in the page's alert, and the saved line.
 */
async function seasonSettings(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture(WORLD)
  const api = await apiAs(ctx, world.accounts.leagueAdmin)
  const { id } = await answer<{ id: string }>(
    await api('POST', '/seasons', {
      idempotencyKey: `season-${world.nonce}`,
      leagueId: world.ids.leagueA,
      name: `Demo Season ${world.nonce}`,
      startsOn: '2027-03-01',
      endsOn: '2027-05-31',
      timezone: 'UTC'
    }),
    201,
    'Creating the season'
  )
  const refused = 'Refused by the test'
  const note =
    'Its divisions take these dates, unless one overrides them. Editing them does not move scheduled games.'
  const seasons = ['Fall 2027', 'Summer 2027']
  for (const reduced of [false, true]) {
    const page = await openPage(ctx, 'leagueAdmin', {
      ...PINNED,
      reducedMotion: reduced
    })
    const { m, web } = page
    const { moves, done } = motionPass(ctx, web, reduced)
    const refuse = async (): Promise<void> => {
      await answerNext(web, {
        method: 'PUT',
        path: `/seasons/${id}$`,
        status: 500
      })
    }
    const pick = async (): Promise<void> => {
      await m.tapOn({ css: '[role="button"][aria-label^="Time frame: "]' })
      await page.present('[aria-label="Year 2027"]')
      await m.tapOn({ css: `[aria-label="${seasons[reduced ? 1 : 0]}"]` })
      await m.waitForAnimationToEnd()
    }
    try {
      await scriptRequests(web, [
        { method: 'GET', path: `/seasons/${id}$`, hold: true, status: 500 }
      ])
      await page.go(`/seasons/${id}/settings`)
      await page.text('Loading…')
      await moves('season-settings-refused', async () => {
        await release(web)
      })
      await page.text('Retry season')
      await moves('season-settings-retry', async () => {
        await page.press('Retry season')
      })
      await page.present('[role="button"][aria-label^="Time frame: "]')
      if (!reduced) await m.takeScreenshot(ctx.artifact('season-settings.png'))
      const title = await textBox(web, 'Time frame')
      const noted = await textBox(web, note)

      await pick()
      await refuse()
      await moves('season-settings-error', async () => {
        await page.press('Use this range')
      })
      await page.text(refused)
      await m.waitForAnimationToEnd()
      if (!reduced)
        await m.takeScreenshot(ctx.artifact('season-settings-error.png'))
      const line = await textBox(web, refused)
      const under = await textBox(web, note)
      await pick()
      // The row's name, which is only read out, changes with its dates. The
      // refusal collapses as the save starts and the saved line grows in once
      // it lands, so what is below goes up, then down.
      await moves(
        'season-settings-saved',
        async () => {
          await page.press('Use this range')
        },
        [/^Time frame: /, 'Delete season']
      )
      await page.text('Dates saved')
      await page.textGone(refused)

      const name = `Demo Renamed ${reduced ? 'Still' : 'Moving'} ${world.nonce}`
      await page.fill('Season name', name)
      await refuse()
      await moves('season-settings-alert', async () => {
        await page.press('Save name')
      })
      await page.text(refused)
      await moves('season-settings-alert-gone', async () => {
        await page.press('Save name')
      })
      await page.text('Name saved')
      await page.textGone(refused)

      expect(Math.abs(noted.left - title.left), 'the note').lessThan(1.5)
      expect(Math.abs(line.left - title.left), 'the line').lessThan(1.5)
      expect(line.top - under.bottom, 'under the row').within(12, 20)
      const [stored] = await rows(
        ctx,
        'SELECT name, starts_on::text AS first FROM seasons WHERE id = $1',
        [id]
      )
      expect(stored).deep.equals({
        name,
        first: reduced ? '2027-06-01' : '2027-09-01'
      })
      done()
    } finally {
      await page.close()
    }
  }
}

export default defineHarness({
  id: 'app-shell/settings/state-motion',
  title:
    'Every state change of the creation and settings surfaces moves, and only fades with Reduce Motion on',
  kind: 'e2e',
  covers: [
    'src/app/components/CrossFade.tsx',
    'src/app/components/GroupPictureChooser.tsx',
    'src/app/components/RadioMark.tsx',
    'src/app/components/RadioRows.tsx',
    'src/app/components/Reveal.tsx',
    'src/app/components/RowError.tsx',
    'src/app/screens/CreateGroupScreen.tsx',
    'src/app/screens/ParentChooser.tsx',
    'src/app/screens/SeasonSettingsScreen.tsx'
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
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'create-flow': judged(createFlow),
    'create-team': judged(createTeam),
    'season-settings': judged(seasonSettings)
  }
})
