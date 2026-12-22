import { expect } from 'chai'

import {
  type CoachApp,
  defineCoachSpec,
  find,
  openCoachApp,
  openPlanTab,
  savePlan,
  WHOLE_PLAN
} from '../../../rigs/coach/coachApp'
import { signInByCookie } from '../../../rigs/cookieSignIn'
import { withReader } from '../../../rigs/readerSession'

const TABLET = { width: 1024, height: 1366 }
const DESKTOP = { width: 1920, height: 1080 }

interface Plan {
  column: number
  tab: number
  left: number
}

/** The plan as it is drawn, once its columns are what `width` makes them. */
async function measured(
  { web }: Pick<CoachApp, 'web'>,
  width: number
): Promise<Plan> {
  const { planColumnWidth } =
    await import('../../../../src/app/scoring/plan/planColumns')
  await web!.page.waitForFunction(
    (expected: number) => {
      const cell = document.querySelector('[data-testid="Plan cell 1-1"]')
      return (
        cell != null &&
        Math.abs(cell.parentElement!.getBoundingClientRect().width - expected) <
          1
      )
    },
    { timeout: 30000 },
    planColumnWidth(width)
  )
  return await web!.page.evaluate(() => {
    const tab = document
      .querySelector('[data-testid="Plan tab"]')!
      .getBoundingClientRect()
    return {
      column: document
        .querySelector('[data-testid="Plan cell 1-1"]')!
        .parentElement!.getBoundingClientRect().width,
      tab: tab.width,
      left: tab.left
    }
  })
}

/** On a desktop the tab has stopped growing, and stands in the middle. */
function desktopPlan(seen: Plan): void {
  expect(Math.round(seen.column)).equals(84)
  expect(seen.tab).equals(1206)
  expect(seen.left).equals((DESKTOP.width - 1206) / 2)
}

/**
 * The game plan's inning columns are two characters wide on an iPhone 17
 * Pro's 402-point window or narrower, and grow with the window up to three
 * times that at 1206 points, where the Plan tab stops growing and is centred.
 */
export default defineCoachSpec({
  id: 'scoring/game-plan/inning-columns',
  title:
    "The game plan's inning columns grow with the window, up to 1206 points",
  covers: [
    'src/app/scoring/plan/planColumns.ts',
    'src/app/scoring/plan/planLayout.ts',
    'src/app/scoring/plan/PlanTab.tsx'
  ],
  minutes: 4,
  faults: ['api-500', 'hidden-element'],
  scenarioOn: { 'at-each-window': ['web-chromium'] },
  scenarios: {
    'grow-with-window': async ctx => {
      const { planColumnWidth } =
        await import('../../../../src/app/scoring/plan/planColumns')
      const world = await ctx.fixture('coach-game')
      await savePlan(ctx, world, WHOLE_PLAN)
      const app = await openCoachApp(ctx, 'coach')
      await app.openCoach(world.ids.game, world.ids.homeTeam)
      await openPlanTab(app)
      await ctx.checkpoint(
        'plan-drawn',
        { expect: [{ id: 'Plan cell 1-1' }, { id: 'Plan cell 9-5' }] },
        app.m
      )
      const window = await app.window()
      if (app.web == null) {
        // The app's own window: an iPhone's 402 points, an iPad's 834 or more.
        const cell = await find(app, 'Plan cell 1-1')
        expect(cell, 'the first cell is drawn').not.equals(undefined)
        expect(Math.round(cell!.bounds.width)).equals(
          planColumnWidth(window.width)
        )
        return
      }
      // On the web a cell sits in its column with a margin: the column is
      // the cell's parent.
      const column = (): number =>
        document
          .querySelector('[data-testid="Plan cell 1-1"]')!
          .parentElement!.getBoundingClientRect().width
      expect(Math.round(await app.web.page.evaluate(column))).equals(28)
      // The same page, made wider.
      await app.web.resize(TABLET)
      expect(Math.round((await measured(app, TABLET.width)).column)).equals(71)
      await app.web.resize(DESKTOP)
      desktopPlan(await measured(app, DESKTOP.width))
      await ctx.checkpoint(
        'plan-wide',
        { expect: [{ id: 'Plan cell 1-1' }] },
        app.m
      )
    },
    // The same widths, each in a window opened at it: for a browser whose
    // window cannot change size.
    'at-each-window': async ctx => {
      const world = await ctx.fixture('coach-game')
      await savePlan(ctx, world, WHOLE_PLAN)
      for (const size of [{ width: 390, height: 844 }, TABLET, DESKTOP]) {
        const session = withReader(await ctx.browser(size))
        await signInByCookie(ctx, session.m, world.accounts.coach)
        await session.m.openLink({
          link: `${ctx.stack.origin}/games/${world.ids.game}/coach/${world.ids.homeTeam}`
        })
        await session.page.waitForSelector('[role="tab"][aria-label="Plan"]')
        await session.m.tapOn({ css: '[role="tab"][aria-label="Plan"]' })
        const seen = await measured({ web: session }, size.width)
        if (size === TABLET) expect(Math.round(seen.column)).equals(71)
        else if (size === DESKTOP) desktopPlan(seen)
        else expect(Math.round(seen.column)).equals(28)
        await session.m.takeScreenshot({
          path: ctx.artifact(`plan-${size.width}.png`)
        })
        await session.close()
      }
    }
  }
})
