import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import {
  contains,
  evaluate,
  exists,
  expectCancel,
  fill,
  go,
  literal,
  openSettings,
  tap,
  waitForCss
} from './settingsScreens'

/**
 * Node administration's access list (`settingsCleanup2.e2e.ts`'s E4,
 * `settingsCleanup3.e2e.ts`'s revoke Cancel and `settingsCleanup4.e2e.ts`'s
 * node E5): an account is found by its address and added, and revoking it
 * asks first, its Cancel changing nothing.
 */

export default defineHarness({
  id: 'account/settings/node-access',
  title:
    'A node administrator finds an account by its address, adds it, and revokes it after confirming',
  kind: 'e2e',
  covers: [
    'src/app/screens/NodeAdministrationScreen.tsx',
    'src/server/routes/nodeAdministration.ts'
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
  minutes: 3,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'grant-and-revoke': async ctx => {
      const opened = await openSettings(ctx)
      const { web, world } = opened
      const member = world.accounts.member
      await go(opened, web, '/node', 'Node administration')
      await ctx.checkpoint('node-access', {
        expect: [{ text: 'Node administration' }]
      })
      const content = await evaluate(
        web,
        () => document.documentElement.outerHTML
      )
      expect(content).not.includes('Refresh accounts')
      expect(content).not.includes(
        `Suspend ${world.accounts.admin.displayName}`
      )
      // The account's own address finds it, as `fixture106` did.
      await fill(web, 'Find an account', member.email.split('@')[0])
      await contains(web, member.displayName)
      await ctx.checkpoint('node-search', {
        expect: [{ text: literal(`Add ${member.displayName}`) }]
      })
      await tap(web, `Add ${member.displayName}`)
      await waitForCss(web, `[aria-label="Revoke ${member.displayName}"]`)
      await tap(web, `Revoke ${member.displayName}`)
      await contains(web, `Revoke node access for ${member.displayName}?`)
      await expectCancel(web, true)
      await ctx.checkpoint('node-revoke', {
        expect: [
          {
            text: `.*${literal(`Revoke node access for ${member.displayName}?`)}.*`
          }
        ]
      })
      await tap(web, 'Cancel')
      expect(
        await exists(web, `[aria-label="Revoke ${member.displayName}"]`)
      ).equals(true)
      await tap(web, `Revoke ${member.displayName}`)
      await tap(web, 'Confirm revoke')
      await waitForCss(web, `[aria-label="Add ${member.displayName}"]`)
      await ctx.checkpoint('node-revoked', {
        expect: [{ text: literal(`Add ${member.displayName}`) }]
      })
    }
  }
})
