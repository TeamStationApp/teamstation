import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { BlockedError } from '../../../core/result'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { pickPhotoFile } from '../../../rigs/app-shell/creationSteps'
import {
  CREATION_CLOCK,
  type CreationPage,
  openPage,
  rows
} from '../../../rigs/people/creationWeb'
import { containing } from '../../../rigs/people/creationWebLogic'

/**
 * An account that has finished onboarding chooses its picture on the Account
 * screen: a photo of its own or its initials, never a sports picture, whether
 * the stack's picture store is empty (`group-review`, the store's answer
 * replaced by maestro-d's `mockNetwork` in this browser) or holds the
 * published sports catalog (`group-review-catalog`, the catalog the stack
 * publishes when it starts). Demo League A's administrator (`leagueAdmin`,
 * `src/server/dev/fixtures/leaguePair.ts`) chooses.
 */

const CLOCK = { clock: CREATION_CLOCK }

/** A small WebP photo, as `src/test/accountHarness.ts`'s `accountTestPicture`. */
const PHOTO_WEBP = 'UklGRhwAAABXRUJQVlA4TBAAAAAvD8ADAAcQ/etf/wMR0f8A'

/** What the API answers for the sports catalog when the store is empty. */
const EMPTY_STORE = {
  status: 503,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    code: 'unavailable',
    message: 'The picture catalog is unavailable. Add a photo or use initials.'
  })
}

async function picture(
  ctx: HarnessContext,
  userId: string
): Promise<Record<string, unknown> | undefined> {
  return (
    await rows(
      ctx,
      'SELECT avatar_path, picture_catalog_id FROM users WHERE id = $1',
      [userId]
    )
  )[0]
}

async function present(page: CreationPage, css: string): Promise<boolean> {
  return await page.web.page.evaluate(
    (wanted: string) => document.querySelector(wanted) != null,
    css
  )
}

/** The sheet offers a photo or initials, and nothing from the catalog. */
async function photoOrInitials(page: CreationPage): Promise<void> {
  await page.text('Save photo')
  await page.lacks('Sports pictures could not load')
  expect(await present(page, '[aria-label="Retry pictures"]')).equals(false)
  expect(await present(page, '[aria-label="Baseball"]')).equals(false)
  expect(await present(page, '[data-testid="sports-picture-grid"]')).equals(
    false
  )
}

/**
 * E2: with the store empty, the sheet offers only a photo or initials, with
 * no catalog error or Retry; an uploaded photo saves and is there after a
 * reload; the account goes back to initials.
 */
async function emptyStore(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('group-review')
  const { userId } = world.accounts.leagueAdmin
  const photo = ctx.artifact('profile.webp')
  writeFileSync(photo, Buffer.from(PHOTO_WEBP, 'base64'))
  const page = await openPage(ctx, 'leagueAdmin', CLOCK)
  try {
    await page.m.mockNetwork({
      url: '*/api/v1/pictures',
      method: 'GET',
      response: EMPTY_STORE
    })
    await page.go('/account')
    await page.press('Add photo')
    await photoOrInitials(page)
    await ctx.checkpoint(
      'account-photo-sheet',
      {
        expect: [
          { text: 'Save photo' },
          { text: containing('Sports pictures could not load'), absent: true }
        ]
      },
      page.m
    )
    await pickPhotoFile(
      page.web,
      async () => {
        await page.press('Add Photo')
      },
      photo
    )
    await page.text('Your photo is selected')
    await page.press('Save photo')
    await page.text('Photo saved')
    await ctx.checkpoint(
      'photo-saved',
      {
        expect: [{ text: containing('Photo saved') }],
        readBack: async () => {
          const saved = await picture(ctx, userId)
          expect(saved?.avatar_path).not.equals(null)
          expect(saved?.picture_catalog_id).equals(null)
        }
      },
      page.m
    )
    await page.reload()
    await page.press('Change photo')
    await page.press('Use initials')
    await page.press('Save photo')
    await page.text('Photo saved')
    await ctx.checkpoint(
      'initials-again',
      {
        expect: [{ text: containing('Photo saved') }],
        readBack: async () => {
          expect(await picture(ctx, userId)).deep.equals({
            avatar_path: null,
            picture_catalog_id: null
          })
        }
      },
      page.m
    )
  } finally {
    await page.m.clearNetworkMocks().catch(() => undefined)
    await page.close()
  }
}

/**
 * E2: with the sports catalog published, the account sheet still offers only
 * a photo or initials, and choosing nothing changes nothing.
 */
async function publishedCatalog(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('group-review-catalog')
  const { userId } = world.accounts.leagueAdmin
  const catalog = await fetch(
    `${ctx.stack.origin.replace(/\/+$/, '')}/api/v1/pictures`
  )
  if (catalog.status !== 200)
    throw new BlockedError(
      `this stack published no sports picture catalog (/pictures answered ${catalog.status})`
    )
  const page = await openPage(ctx, 'leagueAdmin', CLOCK)
  try {
    await page.go('/account')
    await page.press('Add photo')
    await photoOrInitials(page)
    await ctx.checkpoint(
      'catalog-photo-sheet',
      {
        expect: [
          { text: 'Save photo' },
          { text: containing('Sports pictures could not load'), absent: true }
        ]
      },
      page.m
    )
    await page.press('Cancel')
    await ctx.checkpoint(
      'nothing-chosen',
      {
        expect: [{ text: 'Save photo', absent: true }],
        readBack: async () => {
          expect(await picture(ctx, userId)).deep.equals({
            avatar_path: null,
            picture_catalog_id: null
          })
        }
      },
      page.m
    )
  } finally {
    await page.close()
  }
}

export default defineHarness({
  id: 'app-shell/onboarding/photo-only',
  title:
    'A finished account chooses only a photo or initials, whether the picture store is empty or holds the catalog',
  kind: 'e2e',
  covers: [
    'src/app/screens/AccountScreen.tsx',
    'src/app/components/PhotoGrid.tsx',
    'src/app/platform/pickAccountPhoto.ts',
    'src/server/routes/account.ts',
    'src/server/routes/pictures.ts',
    'src/server/media/pictureCatalog.ts'
  ],
  stack: 'isolated',
  fixtures: ['group-review', 'group-review-catalog'],
  exclusive: false,
  surfaces: { 'web-chromium': { devices: [] } },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 5,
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
    'empty-store': emptyStore,
    'published-catalog': publishedCatalog
  }
})
