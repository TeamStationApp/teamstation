import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  answerNext,
  motionPass,
  release,
  scriptRequests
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
    const { moves, clean } = motionPass(ctx, page.web, reduced)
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
      clean()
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
    const { moves, clean } = motionPass(ctx, page.web, reduced)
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
      clean()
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
    'src/app/screens/CreateGroupScreen.tsx',
    'src/app/screens/ParentChooser.tsx'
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
    'create-flow': createFlow,
    'create-team': createTeam
  }
})
