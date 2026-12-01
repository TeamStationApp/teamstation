import { writeFile } from 'node:fs/promises'

import { expect } from 'chai'

import { eventually } from '../../../core/readback'
import { BlockedError } from '../../../core/result'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { stackMedia } from '../../../rigs/media/stackSpace'
import {
  api,
  contains,
  control,
  fill,
  gone,
  labelled,
  literal,
  near,
  type Opened,
  openSettings,
  PHONE,
  sql,
  tap,
  TEST_PICTURE_WEBP
} from './settingsScreens'

/**
 * Account: the name and photo a person saves are the API's and the Space's,
 * and survive a reload; the Save name pill clears its arcs; the photo sheet,
 * the red Sign out and what follows it (`accountSettings.e2e.ts`'s first
 * scenario, and `settingsCleanup.e2e.ts`'s E1–E3).
 */

const PICTURE_INPUT = 'input[aria-label="Choose profile picture"]'

/**
 * Stops the scenario at its upload, which waits on maestro-d: everything
 * before it runs and is checked, and the upload after it runs once the fix
 * lands and this goes.
 */
function uploadWaitsOnLane0(): void {
  throw new BlockedError(
    'waiting on lane 0: maestro-d browser uploadFile does not intercept the file chooser (headless Chromium cancels it, so the hidden input is gone)'
  )
}

async function openAccount(ctx: HarnessContext, size = PHONE): Promise<Opened> {
  const opened = await openSettings(ctx, { size })
  await opened.web.m.openLink({ link: `${opened.origin}/account` })
  await contains(opened.web, 'EMAIL ADDRESSES')
  return opened
}

/** Chooses the test picture in the sheet's Add Photo, through the page's own file input. */
async function choosePicture(
  ctx: HarnessContext,
  opened: Opened
): Promise<void> {
  const file = ctx.artifact('profile.webp')
  await writeFile(file, Buffer.from(TEST_PICTURE_WEBP, 'base64'))
  await tap(opened.web, 'Add Photo')
  uploadWaitsOnLane0()
  await opened.web.m.uploadFile({
    css: PICTURE_INPUT,
    path: file,
    timeout: 15000
  })
  await contains(opened.web, 'Your photo is selected')
}

/** The picture opens its menu, whatever else its label says, then the row. */
async function reopenAccount(opened: Opened): Promise<void> {
  // A role with text matches the whole name exactly, so by its label's start.
  await opened.web.m.tapOn({
    css: '[role="button"][aria-label^="Account, "]',
    timeout: 15000
  })
  await tap(opened.web, 'Account')
  await contains(opened.web, 'EMAIL ADDRESSES')
}

export default defineHarness({
  id: 'account/settings/profile-and-photo',
  title:
    'A person saves their name and photo on Account, and both are stored and kept on reload',
  kind: 'e2e',
  covers: [
    'src/app/screens/AccountScreen.tsx',
    'src/app/platform/pickAccountPhoto.ts',
    'src/app/components/PhotoGrid.tsx',
    'src/server/routes/account.ts',
    'src/server/media/images.ts',
    'src/app/components/AppHeader.tsx',
    'src/server/routes/pictures.ts'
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
  minutes: 6,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'name-and-photo': async ctx => {
      const opened = await openAccount(ctx, { width: 1100, height: 1000 })
      const { web } = opened
      const admin = opened.world.accounts.admin
      await fill(web, 'Name', 'Mookie Betts')
      await tap(web, 'Save name')
      await contains(web, 'Name saved')
      await tap(web, 'Add photo')
      await choosePicture(ctx, opened)
      await tap(web, 'Save photo')
      await contains(web, 'Photo saved')
      await ctx.checkpoint('photo-saved', {
        expect: [{ text: 'Photo saved' }],
        readBack: async () => {
          // Both sizes of the picture are in the stack's Space.
          const [row] = await sql(
            ctx,
            'select avatar_path from users where id = $1',
            [admin.userId]
          )
          const prefix = String(row.avatar_path)
          expect(prefix).matches(/^images\/user\//)
          const objects = await stackMedia(control(ctx)).objects(prefix)
          expect(objects).lengthOf(2)
        }
      })
      await web.m.openLink({ link: `${opened.origin}/account` })
      await web.page.waitForSelector('[aria-label="Change photo"]')
      await contains(web, 'Mookie Betts')
      await web.page.waitForFunction(() =>
        [...document.images].some(
          image =>
            image.complete &&
            image.naturalWidth > 0 &&
            image.src.includes('/images/user/')
        )
      )
      await ctx.checkpoint('account-after-reload', {
        expect: [{ text: 'Mookie Betts' }, { text: 'EMAIL ADDRESSES' }]
      })
      await tap(web, 'Back')
      // The picture stays on Account, so only the page going says Back landed.
      await gone(web, 'EMAIL ADDRESSES')
      await web.page.waitForSelector('[aria-label^="Account, Mookie Betts"]')
      await reopenAccount(opened)
      await ctx.checkpoint('name-and-photo-stored', {
        expect: [{ text: 'EMAIL ADDRESSES' }],
        readBack: async () => {
          const player = await api(web, 'GET', `/players/${admin.userId}`)
          expect(player.status).equals(200)
          expect(player.body.name).equals('Mookie Betts')
          const avatar = await fetch(
            new URL(String(player.body.avatarUrl), opened.origin)
          )
          expect(avatar.status).equals(200)
        }
      })
    },
    'save-name-pill': async ctx => {
      const { web } = await openAccount(ctx)
      await contains(web, 'Save name')
      // The Save name label clears both of the pill's arcs.
      const geometry = await web.page.evaluate(() => {
        const element = [
          ...document.querySelectorAll<HTMLElement>('[role="button"]')
        ].find(node => node.textContent === 'Save name')
        if (element == null) throw new Error('No Save name button')
        const css = getComputedStyle(element)
        return {
          height: element.getBoundingClientRect().height,
          left: parseFloat(css.paddingLeft),
          right: parseFloat(css.paddingRight)
        }
      })
      expect(geometry.left).at.least(geometry.height / 2)
      expect(geometry.right).at.least(geometry.height / 2)
      await ctx.checkpoint('save-name-pill', {
        expect: [{ text: 'Save name' }]
      })
    },
    'photo-sheet-and-sign-out': async ctx => {
      const opened = await openAccount(ctx)
      const { web } = opened
      await ctx.checkpoint('account-top', {
        expect: [{ text: 'EMAIL ADDRESSES' }]
      })
      expect(
        await web.page.evaluate(() => document.body.textContent)
      ).not.includes('PROFILE')
      await tap(web, 'Add photo')
      await contains(web, 'Save photo')
      expect(await labelled(web, 'Baseball')).equals(false)
      expect(
        await web.page.evaluate(() =>
          [...document.querySelectorAll('[role="button"]')].some(
            node => node.textContent === 'Add Photo'
          )
        )
      ).equals(true)
      await contains(web, 'Use initials')
      await ctx.checkpoint('photo-sheet', {
        expect: [{ text: 'Save photo' }, { text: 'Use initials' }]
      })
      await choosePicture(ctx, opened)
      await tap(web, 'Save photo')
      await contains(web, 'Photo saved')
      await tap(web, 'Change photo')
      await tap(web, 'Cancel')
      await fill(web, 'Name', 'Mookie Betts')
      await tap(web, 'Save name')
      await contains(web, 'Name saved')
      await near(web, 'Delete account')
      await ctx.checkpoint('account-bottom', {
        expect: [{ text: 'Delete account' }],
        readBack: async () => {
          const [row] = await sql(
            ctx,
            'select display_name, avatar_path from users where id = $1',
            [opened.world.accounts.admin.userId]
          )
          expect(row.display_name).equals('Mookie Betts')
          expect(row.avatar_path).not.equals(null)
        }
      })
      const order = await web.page.evaluate(() => {
        const actions = [
          ...document.querySelectorAll<HTMLElement>('[role="button"]')
        ]
        const signOut = actions.find(
          node => node.getAttribute('aria-label') === 'Sign out'
        )
        // Node administration is no longer on Account: Delete account follows.
        const deletion = actions.find(
          node => node.textContent === 'Delete account'
        )
        if (signOut == null || deletion == null)
          throw new Error('Sign out or Delete account missing')
        return {
          absent: !actions.some(
            node => node.textContent === 'Node administration'
          ),
          follows: Boolean(
            signOut.compareDocumentPosition(deletion) &
            Node.DOCUMENT_POSITION_FOLLOWING
          ),
          background: getComputedStyle(signOut).backgroundColor
        }
      })
      expect(order.absent).equals(true)
      expect(order.follows).equals(true)
      expect(order.background).equals('rgba(0, 0, 0, 0)')
      await tap(web, 'Sign out')
      await contains(web, 'Sign in')
      await eventually(async () => {
        expect(await labelled(web, 'E-mail address')).equals(true)
      }, 30000)
      await ctx.checkpoint('signed-out', {
        expect: [
          { text: literal('Use a password instead') },
          { text: '^Account, .*', absent: true }
        ]
      })
    }
  }
})
