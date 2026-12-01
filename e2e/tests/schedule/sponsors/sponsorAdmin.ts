import { join } from 'node:path'

import { TeamStationClient } from '../../../../src/common/api'
import type { FixtureManifest } from '../../../../src/server/dev/fixtures/accounts'
import { BlockedError } from '../../../core/result'
import type { HarnessContext } from '../../../core/spec'
import { appLink, openInApp } from '../../../rigs/app/pointAtStack'
import { apiToken } from '../../../rigs/media/recordingSeek'
import { recordGame } from '../../../rigs/media/sponsorRecordings'
import { stackApi } from '../../../rigs/media/stackSpace'

/**
 * What the `schedule/sponsors/*` admin specs share, on the web, the iPhone
 * app and the Android app: the `sponsors` world with its Yankees @ Red Sox
 * game recorded, so the American League has the "Home Plate" recording its
 * previews play, and the phone apps' League Settings and photo picker.
 *
 * Every scenario first records the game through the shared
 * `recordGame` (`e2e/rigs/media/sponsorRecordings.ts`), which still reaches
 * the stack's droplet over SSH: waiting on lane 0 for a `stackMedia`-based
 * `recordGame`.
 */

export const LOGO_PREVIEW = 'sponsor-logo-preview'
export const REEL_PREVIEW = 'sponsor-reel-preview'

export interface League {
  world: FixtureManifest
  league: string
  api: TeamStationClient
}

/**
 * Seeds the `sponsors` world and records its Yankees @ Red Sox game, so the
 * American League has the "Home Plate" recording its previews play. The AL
 * admin's client reads back what the screens stored.
 */
export async function league(ctx: HarnessContext): Promise<League> {
  const handle = ctx.stack.attached
  if (handle == null)
    throw new BlockedError('needs an attached e2e stack to record the game on')
  const world = await ctx.fixture('sponsors')
  await recordGame(handle, {
    gameId: world.ids.yankeesAtRedSox,
    startAt: new Date(Date.now() - 60 * 60_000),
    runDir: join(ctx.runDir, 'recording')
  })
  const token = await apiToken(stackApi(ctx), world.accounts.alAdmin)
  const api = new TeamStationClient({ baseUrl: stackApi(ctx), token })
  return { world, league: world.ids.americanLeague, api }
}

/** The app kind and platform of an app scenario, refused on another surface. */
export function phoneOf(
  ctx: HarnessContext,
  surface: 'ios-app' | 'android-app'
): { platform: 'ios' | 'android'; appId: string } {
  if (ctx.surface !== surface)
    throw new BlockedError(`runs on ${surface}, not ${ctx.surface}`)
  return {
    platform: surface === 'ios-app' ? 'ios' : 'android',
    appId: ctx.app(
      surface === 'ios-app' ? 'teamstation-ios' : 'teamstation-android'
    )
  }
}

/**
 * Signs the AL admin in on the phone and opens League Settings, scrolled to
 * its Sponsor features row. `files` go into the phone's photo album first.
 */
export async function phoneSettings(
  ctx: HarnessContext,
  phone: { platform: 'ios' | 'android'; appId: string },
  setup: League,
  files: string[] = []
): Promise<any> {
  const device = await ctx.attach('phone', { appId: phone.appId })
  if (files.length > 0) await device.addMedia({ files })
  await device.launchApp({ appId: phone.appId, stopApp: true })
  await ctx.signIn('alAdmin', device)
  await openInApp(
    device,
    phone.appId,
    appLink(`groups/league/${setup.league}/settings`)
  )
  await device.scrollUntilVisible({
    element: { id: 'sponsor-features-row' },
    timeout: 30_000
  })
  return device
}

/**
 * Picks the album's newest item, the first cell of the system photo
 * picker's grid, tapping again while the picker is still up.
 */
export async function pickNewest(
  device: any,
  platform: 'ios' | 'android'
): Promise<void> {
  const shown = platform === 'ios' ? 'Collections' : 'Photos'
  await device.assertVisible({ text: shown, timeout: 30_000 })
  for (let attempt = 0; attempt < 4; attempt++) {
    // The grid's cells fill in after the picker slides up.
    await new Promise(resolve => setTimeout(resolve, 2500))
    // Android's picker first shows its "only the photos you select" card
    // above the grid, which a fresh install always has.
    await device.tapOn({ point: platform === 'ios' ? '16%,23%' : '16%,58%' })
    const still: boolean = await device
      .assertVisible({ text: shown, timeout: 2_000 })
      .then(() => true)
      .catch(() => false)
    if (!still) return
  }
}
