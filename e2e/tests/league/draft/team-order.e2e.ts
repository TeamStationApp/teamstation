import { launchAppFresh } from '../../../core/cloudPhone'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  appLink,
  openInApp,
  pointAtStack
} from '../../../rigs/app/pointAtStack'
import {
  seedTeamOrder,
  teamOrderList
} from '../../../rigs/league/draftTeamOrder'
import { phoneEdgeSteps, webEdgeSteps } from '../../../rigs/league/edgeDrag'
import { NARROW, signedIn } from '../../../rigs/umpires/session'

/**
 * Draft setup's Team order, twelve teams long, on a page that scrolls (E7):
 * a swipe that starts on a team's name scrolls the page; a long press lifts
 * a row, the page holding still while it is held, and the drop saves the
 * order; the grip lifts a row at once; and a held row taken to within 12 px
 * of the page's bottom or top edge, or past it, scrolls the page slowly, the
 * row staying under the finger, and drops at a row the page brought into
 * view. In a phone-width browser with touch, reading the page's scroll, and
 * on a phone, its screen recorded by Mason.
 */
async function teamOrder(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  const order = await seedTeamOrder(ctx, world)
  const list = teamOrderList(ctx, order)
  if (ctx.surface === 'android-app') {
    const appId = ctx.app('teamstation-android')
    const m = await ctx.attach('phone', { platform: 'android', appId })
    await launchAppFresh(m, { appId })
    await pointAtStack(m, ctx.stack.origin, appId)
    await ctx.signIn('ada', m)
    await openInApp(m, appId, appLink(order.path))
    await m.assertVisible({ text: '^Team order draft$', timeout: 20000 })
    await phoneEdgeSteps(ctx, m, list, order.teams, 'team-order-edge-scroll')
    return
  }
  const web = await signedIn(ctx, world, 'ada', NARROW, {
    clock: false,
    touch: NARROW,
    path: order.path
  })
  await web.m.assertVisible({ text: '^Team order draft$', timeout: 20000 })
  await webEdgeSteps(ctx, web, list, order.teams)
}

export default defineHarness({
  id: 'league/draft/team-order',
  title:
    'Team order lifts a row by long press or grip, holds the page still under it, and scrolls slowly at or past the page’s edges',
  kind: 'e2e',
  covers: [
    'src/app/drafts/DraftTeamOrder.tsx',
    'src/app/drafts/LeagueDraftScreen.tsx',
    'src/app/scoring/RosterDragContext.tsx',
    'src/app/scoring/rosterGesture.ts',
    'src/app/scoring/edgeScroll.ts'
  ],
  stack: 'isolated',
  fixtures: ['umpire-league'],
  exclusive: false,
  surfaces: {
    // The covered drag engine is the scoring screens' too: a GPU.
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['gpu'] }
    },
    'android-app': {
      devices: [
        {
          role: 'phone',
          needs: ['android-phone', 'gpu'],
          simulator: 'never'
        }
      ]
    }
  },
  services: [],
  apps: ['teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 8,
  guards: [],
  faults: ['not-saved'],
  manual: false,
  scenarios: {
    'hold-grip-and-edge-scroll': teamOrder
  }
})
