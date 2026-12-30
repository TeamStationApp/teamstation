import type { Emulation } from '../../core/browserCdp'
import type { HarnessContext } from '../../core/spec'
import { clearSignInLimits } from '../coach/coachApp'
import { signInByCookie } from '../cookieSignIn'
import {
  type Rosters,
  rostersOn,
  SCORER,
  WORLD
} from './port/rosters-and-defense'
import { openScoringBrowser } from './scoringPage'
import { enabled } from './webScorer'

/**
 * Opens the `scoring-field` world's game as `openRosters` does, in a window
 * already of its final size. `openRosters` signs in on a taller one and then
 * shrinks it, which a Mason browser cannot do (mason#68); in a short one the
 * tab bar lies over the sign-in form, so it is signed in by its cookie.
 */
export async function openShortRosters(
  ctx: HarnessContext,
  size: { width: number; height: number },
  emulation: Emulation = {},
  signIn = signInByCookie
): Promise<Rosters> {
  const world = await ctx.fixture(WORLD)
  // Each browser signs the scorer in afresh: sign-ins are rate limited.
  await clearSignInLimits(ctx)
  const { session: web, page } = await openScoringBrowser(ctx, size, emulation)
  page.setDefaultTimeout(15000)
  await signIn(ctx, web.m, world.accounts[SCORER])
  const rosters = rostersOn({ ctx, world, web, asked: emulation, page })
  await rosters.unexpected.begin()
  await web.m.openLink({
    link: `${ctx.stack.origin}/games/${world.ids.game}/score`
  })
  await rosters.shown(enabled('Open scoring menu'), 30000)
  return rosters
}
