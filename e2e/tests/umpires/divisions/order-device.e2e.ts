import { launchAppFresh } from '../../../core/cloudPhone'
import { defineHarness } from '../../../core/spec'
import {
  appLink,
  openInApp,
  pointAtStack
} from '../../../rigs/app/pointAtStack'
import { phoneEdgeSteps } from '../../../rigs/league/edgeDrag'
import { divisionList, seedDivisions } from '../../../rigs/umpires/divisionEdge'

/**
 * The league's division priorities on the phone app, sixteen divisions long
 * (E10): in reorder mode a swipe that starts on a division scrolls the page; a
 * long press lifts a division, the page holding still while it is held; the
 * grip lifts one at once; and a held division taken to within 12 px of the
 * page's bottom or top edge scrolls the page slowly under it and drops at a
 * division the page brought into view. Each drop is saved with Save. Mason
 * records the screen around the steps.
 */
export default defineHarness({
  id: 'umpires/divisions/order-device',
  title:
    'The division priorities lift a division by long press or grip, hold the page still under it, and scroll slowly at the page’s edges, on the phone app',
  kind: 'e2e',
  covers: [
    'src/app/umpires/UmpireRequirementsScreen.tsx',
    'src/app/components/Screen.tsx',
    'src/app/scoring/RosterDragContext.tsx',
    'src/app/scoring/rosterGesture.ts',
    'src/app/scoring/edgeScroll.ts'
  ],
  stack: 'isolated',
  fixtures: ['umpire-league'],
  exclusive: false,
  surfaces: {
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
    'hold-grip-and-edge-scroll': async ctx => {
      const world = await ctx.fixture('umpire-league')
      const order = await seedDivisions(ctx, world)
      const appId = ctx.app('teamstation-android')
      const m = await ctx.attach('phone', { platform: 'android', appId })
      await launchAppFresh(m, { appId })
      await pointAtStack(m, ctx.stack.origin, appId)
      await ctx.signIn('ada', m)
      await openInApp(m, appId, appLink(order.path))
      await m.assertVisible({ id: 'division-priority-sort', timeout: 20000 })
      await m.tapOn({ id: 'division-priority-sort' })
      // Reorder mode: Cancel beside the heading (Save is below sixteen rows).
      await m.assertVisible({ text: '^Cancel$', timeout: 10000 })
      await phoneEdgeSteps(
        ctx,
        m,
        divisionList(ctx, order),
        order.divisions,
        'umpire-divisions-edge-scroll'
      )
    }
  }
})
