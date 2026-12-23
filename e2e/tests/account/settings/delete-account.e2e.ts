import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import {
  contains,
  cookies as browserCookies,
  evaluate,
  literal,
  near,
  openSettings,
  sql,
  tap,
  type Web
} from './settingsScreens'

/**
 * Deleting an account (`accountSettings.e2e.ts`'s last scenario): the entry
 * is Account's last control, its Cancel closes the modal with no request, a
 * slide deletes the account, and nothing is left to sign in with.
 */

const SIZE = { width: 390, height: 844 }

/** Waits for an element to stop moving, as a sheet does once it has slid up. */
async function settled(web: Web, selector: string): Promise<void> {
  let last = ''
  for (let tries = 0; tries < 40; tries++) {
    const now = JSON.stringify(
      await evaluate(
        web,
        (css: string) => {
          const box = document.querySelector(css)!.getBoundingClientRect()
          return [box.x, box.y, box.width, box.height]
        },
        selector
      )
    )
    if (now === last) return
    last = now
    await new Promise(resolve => setTimeout(resolve, 100))
  }
}

export default defineHarness({
  id: 'account/settings/delete-account',
  title:
    'A person deletes their account behind a slide, and nothing is left to sign in with',
  kind: 'e2e',
  covers: [
    'src/app/screens/AccountScreen.tsx',
    'src/app/screens/DeleteAccountSheet.tsx',
    'src/server/account/deleteAccount.ts',
    'src/server/routes/account.ts'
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
  minutes: 4,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'slide-to-delete': async ctx => {
      // Tim Raines (`member`) runs no group: the server refuses to delete
      // the last administrator of one (src/server/account/deleteAccount.ts),
      // and the world's admin runs several. The legacy run's account ran none.
      const opened = await openSettings(ctx, { size: SIZE, role: 'member' })
      const { web, origin } = opened
      const member = opened.world.accounts.member
      await web.m.openLink({ link: `${origin}/account` })
      await contains(web, 'Delete account')
      const addresses = await sql(
        ctx,
        'select email from user_emails where user_id = $1',
        [member.userId]
      )
      expect(addresses.length).greaterThan(0)
      // The entry is the last control, at the foot of the page.
      await near(web, 'Delete account')
      await ctx.checkpoint('delete-account-entry', {
        expect: [{ text: 'Delete account' }]
      })

      await tap(web, 'Delete account')
      await contains(web, 'Are you sure? Deleting an account is irrecoverable.')
      await settled(web, '[data-testid="delete-account-cancel"]')
      await ctx.checkpoint('delete-account-modal', {
        expect: [{ text: '.*irrecoverable.*' }]
      })
      await web.m.tapOn({ css: '[data-testid="delete-account-cancel"]' })
      await web.web.waitFor(() => {
        // No optional chaining in the page: its transpiled helper is absent.
        const active = document.body.cloneNode(true) as HTMLElement
        active.querySelectorAll('[aria-hidden="true"]').forEach(node => {
          node.remove()
        })
        const content = active.textContent
        if (content === null) return true
        return !content.includes('irrecoverable')
      })
      const [kept] = await sql(
        ctx,
        'select login_enabled from users where id = $1',
        [member.userId]
      )
      expect(kept.login_enabled).equals(true)

      await tap(web, 'Delete account')
      await contains(web, 'Slide to delete')
      await settled(web, '[data-testid="delete-account-cancel"]')
      const boxes = await evaluate(web, () => {
        const box = (id: string): number[] => {
          const node = document.querySelector(`[data-testid="${id}"]`)
          if (node == null) throw new Error(`No ${id}`)
          const r = node.getBoundingClientRect()
          return [r.x, r.y, r.width, r.height]
        }
        return {
          knob: box('delete-account-slide-knob'),
          track: box('delete-account-slide-track')
        }
      })
      // The session as it was before the slide, to try once the account is gone.
      const cookies = await browserCookies(web)
      const session = cookies.map(c => `${c.name}=${c.value}`).join('; ')
      // It signs in now, so the 401 after the slide shows the deletion ended it.
      const before = await fetch(`${origin}/api/v1/auth/me`, {
        headers: { cookie: session }
      })
      expect(
        before.status,
        `the page's ${cookies.length} cookies sign in before the slide`
      ).equals(200)
      const [kx, ky, kw, kh] = boxes.knob
      const [tx, , tw] = boxes.track
      const y = Math.round(ky + kh / 2)
      await web.m.dragPath({
        points: [
          `${Math.round(kx + kw / 2)}, ${y}`,
          `${Math.round(tx + tw - 4)}, ${y}`
        ],
        duration: 800
      })
      await web.web.waitFor(
        () => document.querySelector('[aria-label^="Account, "]') == null,
        { timeout: 30000 }
      )
      await contains(web, 'Use a password instead')
      await ctx.checkpoint('deleted-signed-out', {
        expect: [
          { text: literal('Use a password instead') },
          { text: '^Account, .*', absent: true }
        ],
        readBack: async () => {
          const [row] = await sql(
            ctx,
            'select display_name, password_hash, login_enabled from users where id = $1',
            [member.userId]
          )
          expect(row).deep.equals({
            display_name: 'Deleted user',
            password_hash: null,
            login_enabled: false
          })
          expect(
            await sql(ctx, 'select email from user_emails where user_id = $1', [
              member.userId
            ])
          ).deep.equals([])
        }
      })
      // The session the page held signs in to nothing any more.
      const me = await fetch(`${origin}/api/v1/auth/me`, {
        headers: { cookie: session }
      })
      expect(me.status).equals(401)
    }
  }
})
