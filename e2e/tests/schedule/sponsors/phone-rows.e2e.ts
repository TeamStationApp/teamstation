import { writeFileSync } from 'node:fs'

import type { FixtureManifest } from '../../../../src/server/dev/fixtures/accounts'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { appLink, openInApp } from '../../../rigs/app/pointAtStack'
import { AL_TITLE, sponsoredWorld } from './sponsoredRows'

/**
 * E12 and E13 on the iPhone app (#220): on the `sponsors` world, with the
 * American League's "Bayside Bakery" row between Yankees @ Red Sox and
 * Dodgers @ Yankees, the Yankees player's team Schedule shows the row
 * between its two games, and a tap on it opens its https address in
 * Safari. The web's rows are `schedule/sponsors/rows`.
 */

/** The leased iPhone, signed in as the Yankees player on the team Schedule. */
async function teamOnPhone(
  ctx: HarnessContext,
  world: FixtureManifest
): Promise<any> {
  const appId = ctx.app('teamstation-ios')
  const device = await ctx.attach('phone', { appId })
  await device.launchApp({ appId, stopApp: true })
  await ctx.signIn('yankeesPlayer', device)
  await openInApp(
    device,
    appId,
    appLink(`teams/${world.ids.yankees}?tab=schedule`)
  )
  await device.scrollUntilVisible({
    element: { id: 'sponsored-schedule-row' },
    timeout: 60_000
  })
  return device
}

/** E12: the team Schedule's row on the iPhone app. */
async function teamIosApp(ctx: HarnessContext): Promise<void> {
  const { world } = await sponsoredWorld(ctx)
  const device = await teamOnPhone(ctx, world)
  await ctx.checkpoint(
    'app-team-schedule-row',
    {
      // The row is one link to the phone's accessibility, named for its
      // title, with its words inside it.
      expect: [
        { id: 'sponsored-schedule-row' },
        { text: `Sponsored: ${AL_TITLE}` },
        { text: '@ Red Sox' },
        { text: 'vs Dodgers' }
      ]
    },
    device
  )
  writeFileSync(
    ctx.artifact('team-schedule-ios-after.png'),
    Buffer.from(await device.screenshot())
  )
}

/** E13: a tap opens the row's address in Safari. */
async function tapOpensSafari(ctx: HarnessContext): Promise<void> {
  const { world } = await sponsoredWorld(ctx)
  const device = await teamOnPhone(ctx, world)
  await device.tapOn({ id: 'sponsored-schedule-row' })
  // Safari comes forward with the address in its bar.
  await device.assertVisible({
    text: '.*example\\.test.*',
    timeout: 30_000
  })
  writeFileSync(
    ctx.artifact('tap-opens-url-ios.png'),
    Buffer.from(await device.screenshot())
  )
}

export default defineHarness({
  id: 'schedule/sponsors/phone-rows',
  title:
    'The iPhone app’s team Schedule shows a sponsored row from the league that manages the team, and a tap opens the sponsor’s site in Safari',
  kind: 'e2e',
  covers: [
    'src/server/sponsors/rows.ts',
    'src/server/routes/sponsors.ts',
    'src/app/sponsors/sponsoredRows.ts',
    'src/app/sponsors/useSponsoredRows.ts',
    'src/app/sponsors/SponsoredScheduleRow.tsx',
    'src/app/sponsors/openSponsorUrl.ts',
    'src/app/screens/TeamScreen.tsx'
  ],
  stack: 'isolated',
  fixtures: ['sponsors'],
  exclusive: false,
  surfaces: {
    'ios-app': {
      devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'allowed' }]
    }
  },
  services: [],
  apps: ['teamstation-ios'],
  secrets: [],
  costUsd: 0,
  sendsNoMail: true,
  minutes: 4,
  guards: [],
  faults: ['blank-screen', 'hidden-element'],
  manual: false,
  scenarios: {
    'team-schedule': teamIosApp,
    'tap-opens-safari': tapOpensSafari
  }
})
