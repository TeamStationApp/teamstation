import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import { request } from './stackApi'

/**
 * API keys on Account, in a phone-wide browser on the stack (the old
 * `src/app/apiKeys.e2e.ts`): a key made on Create API key, found on Account,
 * copied whole, kept through a cancelled delete, and deleted. The team's
 * coach signs in through the real password form; every tap is a Mason
 * step, and the page is only read, through the session's `web` (Mason's
 * `evalBrowserScript`): its address, a checkbox's state, the clipboard, the
 * API as the signed-in page.
 */

const PHONE = { width: 390, height: 844 }
const NAME = 'Schedule agent'
const DETAIL = 'Anything using this key stops working.'

export default defineHarness({
  id: 'account/api-keys/manage',
  title:
    'A person makes an API key on Account, copies it, keeps it through a cancelled delete, and deletes it',
  kind: 'e2e',
  covers: [
    'src/app/screens/AccountScreen.tsx',
    'src/app/screens/ApiKeysSection.tsx',
    'src/app/screens/NewApiKeyScreen.tsx',
    'src/server/routes/apiKeys.ts',
    'src/common/apiKeys.ts'
  ],
  stack: 'isolated',
  fixtures: ['team-with-roster'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 4,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'make-copy-delete': async ctx => {
      const world = await ctx.fixture('team-with-roster')
      const session = await ctx.browser(PHONE)
      const { m, web } = session
      const origin = ctx.stack.origin.replace(/\/+$/, '')
      await m.openLink({ link: `${origin}/sign-in` })
      await ctx.signIn('coach')
      // The Copy button writes the clipboard, which the scenario reads back.
      await m.grantPermissions({
        permissions: ['clipboard-read', 'clipboard-write']
      })
      const keys = async (): Promise<
        Array<{ id: string; name: string; secret: string }>
      > => {
        const listed = await web.evaluate(async () => {
          const response = await fetch('/api/v1/me/api-keys', {
            credentials: 'include'
          })
          return await response.json()
        })
        return (
          listed as {
            keys: Array<{ id: string; name: string; secret: string }>
          }
        ).keys
      }

      await m.openLink({ link: `${origin}/account` })
      await ctx.checkpoint('account-keys-empty', {
        expect: [{ text: 'Create API key', timeout: 30000 }],
        readBack: async () => {
          expect(await keys()).deep.equals([])
        }
      })

      await m.tapOn({ text: 'Create API key', role: 'button', timeout: 10000 })
      await ctx.checkpoint('create-api-key', {
        expect: [{ text: 'Umpire management', timeout: 20000 }]
      })
      expect(await web.url()).equals(`${origin}/account/api-keys/new`)
      // Account, covered beneath, keeps its own Name field in the DOM with
      // pointer-events: none, so the field is the top scene's.
      const nameField = '[data-scene-role="top"] input[aria-label="Name"]'
      await m.tapOn({ css: nameField, timeout: 10000 })
      await m.inputText({ text: NAME, css: nameField })
      await m.tapOn({
        text: 'Schedule write',
        role: 'checkbox',
        timeout: 10000
      })
      const circles = await web.evaluate(() =>
        ['Schedule read', 'Schedule write'].map(label => {
          const circle = document.querySelector(`[aria-label="${label}"]`)
          return circle === null ? null : circle.getAttribute('aria-checked')
        })
      )
      // Write comes with read.
      expect(circles).deep.equals(['true', 'true'])

      await m.tapOn({ text: 'Create API key', role: 'button', timeout: 10000 })
      let secret = ''
      await ctx.checkpoint('key-on-account', {
        expect: [{ text: NAME, timeout: 20000 }],
        readBack: async () => {
          const listed = await keys()
          expect(listed.map(key => key.name)).deep.equals([NAME])
          secret = listed[0].secret
        }
      })
      expect(new URL(await web.url()).pathname).equals('/account')
      await m.assertVisible({ text: `${secret.slice(0, 8)}…`, timeout: 10000 })

      await m.tapOn({ text: `Copy ${NAME}`, timeout: 10000 })
      const clipboard = await web.evaluate(
        async () => await navigator.clipboard.readText()
      )
      // The clipboard holds the whole secret the API gave.
      expect(clipboard).equals(secret)

      const games = `/teams/${encodeURIComponent(world.ids.team)}/games`
      await m.tapOn({ text: `Delete ${NAME}`, timeout: 10000 })
      await ctx.checkpoint('delete-sheet', {
        expect: [{ text: DETAIL, timeout: 10000 }]
      })
      await m.tapOn({ text: 'Cancel', role: 'button', timeout: 10000 })
      await ctx.checkpoint('kept-after-cancel', {
        expect: [{ text: NAME }],
        readBack: async () => {
          const kept = await request(ctx, secret, 'GET', games)
          expect(kept.status).equals(200)
        }
      })

      await m.tapOn({ text: `Delete ${NAME}`, timeout: 10000 })
      await m.assertVisible({ text: DETAIL, timeout: 10000 })
      // The sheet's own Delete, under its detail: the row's is named for the key.
      await m.tapOn({
        text: 'Delete',
        role: 'button',
        below: { text: DETAIL },
        timeout: 10000
      })
      await ctx.checkpoint('key-deleted', {
        expect: [
          { text: NAME, absent: true, timeout: 20000 },
          { text: 'Create API key' }
        ],
        readBack: async () => {
          expect(await keys()).deep.equals([])
          const revoked = await request(ctx, secret, 'GET', games)
          expect(revoked.status).equals(401)
        }
      })
    }
  }
})
