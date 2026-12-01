import type { Emulation } from '../../core/browserCdp'
import type { FixtureManifest } from '../../core/fixtures'
import type { E2eContext, WebSession } from '../../core/spec'
import { contains } from './web'

/**
 * A browser signed in as one of the `umpire-league` world's people, and the
 * world's dates. The world moves every legacy (2027) date `yearShift` years
 * on, and its pages read the time as `browserNow`, the legacy
 * UMPIRE_BROWSER_NOW moved the same way.
 */

export const WIDE = { width: 1440, height: 900 }
export const DESKTOP = { width: 1280, height: 800 }
export const NARROW = { width: 390, height: 844 }
export const SMALLEST = { width: 320, height: 844 }

export const LOS_ANGELES = 'America/Los_Angeles'

/** A legacy (2027) date or instant, moved as the world moved it. */
export function moved(world: FixtureManifest, legacy: string): string {
  const shift = Number(world.ids.yearShift)
  if (!Number.isInteger(shift))
    throw new Error(`${world.world} names no yearShift`)
  return `${Number(legacy.slice(0, 4)) + shift}${legacy.slice(4)}`
}

/** What `signedIn` needs of the scenario's context. */
export type SignInContext = Pick<E2eContext, 'browser' | 'signIn' | 'stack'>

/**
 * Opens a browser of `size`, signs `role` in through the password form, and
 * opens `path` (Home by default). `clock: false` leaves the page on the real
 * clock; by default it reads `browserNow`. The page is in Los Angeles unless
 * `timeZone` names another zone: the legacy modules ran on a Mac there, and
 * the world's game is Saturday 5:00 pm there (a droplet's browser is in UTC,
 * where it is Sunday 12:00 am).
 */
export async function signedIn(
  ctx: SignInContext,
  world: FixtureManifest,
  role: string,
  size: { width: number; height: number },
  options: Omit<Emulation, 'clock'> & { clock?: false; path?: string } = {}
): Promise<WebSession> {
  const { clock, path, timeZone = LOS_ANGELES, ...emulation } = options
  const web = await ctx.browser(size, {
    ...emulation,
    timeZone,
    ...(clock === false ? {} : { clock: world.ids.browserNow })
  })
  await web.m.openLink({ link: `${ctx.stack.origin}/sign-in` })
  await ctx.signIn(role, web.m)
  if (path != null) await openPath(ctx, web, path)
  return web
}

/** Opens `path` on the stack, waits for `text` when given, and for the fonts. */
export async function openPath(
  ctx: Pick<E2eContext, 'stack'>,
  web: Pick<WebSession, 'm' | 'page'>,
  path: string,
  text?: string
): Promise<void> {
  await web.m.openLink({ link: ctx.stack.origin + path })
  if (text != null) await contains(web, text)
  await web.page.evaluate(async () => {
    await document.fonts.ready
  })
}
