/* eslint-disable @typescript-eslint/prefer-nullish-coalescing -- Page functions are serialized without compiler helpers. */
import { expect } from 'chai'

import { resizeViewport } from '../../../core/browserCdp'
import type { FixtureManifest } from '../../../core/fixtures'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { navTabCss } from '../../../rigs/app/navTab'
import {
  falling,
  layoutProblems,
  of,
  pushProblems,
  rising,
  stripTop
} from '../../../rigs/app-shell/stackMotionLogic'
import {
  BACK,
  FORWARD,
  measure,
  navigationWindow,
  note,
  originOf,
  type Page,
  pathOf,
  PHONE,
  settle,
  tapCss,
  tapText
} from '../../../rigs/app-shell/stackWeb'

/**
 * Pushed screens and pill pages, measured frame by frame, in a phone-sized
 * touch window (402 by 874) signed in as the `stack-transitions` world's
 * reader. A gate on the page's own animation clock holds the frame where
 * the incoming wrapper is half way in (`rigs/app-shell/stackWeb.ts`), so
 * the move is screenshot mid-way and every frame's transforms are logged
 * (`web-stack-samples.log`). A push slides the player in from the right
 * over his team, which slides by a parallax and stays mounted beneath;
 * Back and the browser's history walk the same moves in reverse; pills
 * slide their pages toward the side they sit on; a game's pills stay put
 * and pin on every section; and Back finds Home scrolled where it was.
 * Changes nothing. The scoring cover is `scoring-cover`, whose page draws
 * in 3D.
 */

const LOG = 'web-stack-samples.log'
const SCENES = '[data-scene]'
const PAGES = '[data-page]'

interface Stack {
  ctx: HarnessContext
  world: FixtureManifest
  session: WebSession
  page: Page
  /** Opens Home afresh and waits for the world's team on it. */
  home: () => Promise<void>
}

/** Runs `body` in a gated window signed in as the world's reader. */
async function withStack(
  ctx: HarnessContext,
  body: (stack: Stack) => Promise<void>
): Promise<void> {
  const world = await ctx.fixture('stack-transitions')
  const session = await navigationWindow(ctx, world.ids.readerRole, {
    gate: true
  })
  const { page } = session
  const home = async (): Promise<void> => {
    await session.m.openLink({ link: `${originOf(ctx)}/` })
    await settle(page, 'Your Home')
    await settle(page, world.ids.teamAName)
    note(
      ctx,
      LOG,
      `page: scenes=${await page.$$eval(SCENES, nodes => nodes.length)} reduced=${await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)}`
    )
  }
  try {
    await body({ ctx, world, session, page, home })
  } finally {
    await session.close()
  }
}

/** Home, the world's team, its Team pill, with the player on show. */
async function toTeamRoster({
  world,
  session,
  page,
  home
}: Stack): Promise<void> {
  const { ids } = world
  await home()
  await tapCss(session, `[role="button"][aria-label^="${ids.teamAName}"]`)
  await settle(page, ids.teamAName)
  await tapCss(session, '[aria-label="Team sections"] [aria-label="Team"]')
  await settle(page, ids.playerName)
}

/** W1: the push from the team to its player, measured. */
async function pushPlayer(stack: Stack): Promise<ReturnType<typeof measure>> {
  await toTeamRoster(stack)
  return await measure(
    stack.ctx,
    stack.page,
    'W1 push team → player',
    SCENES,
    async () => {
      await tapText(stack.session, stack.world.ids.playerName)
    },
    { screenshot: 'web-push-after.png', log: LOG }
  )
}

/** A move made by the browser's history, by maestro-d's script in the page. */
const history =
  (stack: Stack, step: typeof BACK) => async (): Promise<void> => {
    await stack.session.m.evalBrowserScript(step)
  }

export default defineHarness({
  id: 'app-shell/navigation/stack-transitions-web',
  title:
    'Pushes, Back, the history walk and pill pages slide the way they go in a phone-sized browser, and Back keeps where a screen was scrolled',
  kind: 'e2e',
  covers: [
    'src/app/navigation/StackNavigator.tsx',
    'src/app/navigation/stackScene.ts',
    'src/app/navigation/sceneSlot.tsx',
    'src/app/navigation/history.ts',
    'src/app/navigation/historyMotion.ts',
    'src/app/components/TabPages.tsx'
  ],
  stack: 'isolated',
  fixtures: ['stack-transitions'],
  exclusive: false,
  surfaces: { 'web-chromium': { devices: [] } },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 8,
  guards: [],
  faults: [
    'api-500',
    'api-hang',
    'wrong-data',
    'hidden-element',
    'blank-screen'
  ],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'push-pop': async ctx => {
      await withStack(ctx, async stack => {
        const { world, session, page } = stack
        const { ids } = world
        // W1: the player slides in from the right; the team slides by a
        // parallax and stays mounted, covered, beneath.
        const push = await pushPlayer(stack)
        await settle(page, ids.playerName)
        expect(pushProblems(push), 'W1').deep.equals([])
        const left = await page.$$eval(
          '[data-scene]:not([data-scene-role="covered"])',
          nodes => nodes.length
        )
        expect(left, 'W1 only the player scene remains on show').equals(1)
        const covered = await page.$$eval(
          '[data-scene-role="covered"]',
          nodes => nodes.map(node => String(node.getAttribute('data-scene')))
        )
        expect(
          covered.length === 1 && covered[0].includes(':team:'),
          `W1 the team stays mounted beneath, covered: ${covered.join(', ')}`
        ).equals(true)
        await ctx.checkpoint('player-pushed', {
          expect: [{ text: ids.playerName }]
        })

        // W2: header Back slides the player out to the right, to the team's
        // Team pill.
        const back = await measure(
          ctx,
          page,
          'W2 header Back',
          SCENES,
          async () => {
            await tapCss(session, '[aria-label="Back"]')
          },
          { log: LOG }
        )
        const leaving = of(back, 'outgoing').map(s => s.x)
        expect(
          leaving.length > 2 && rising(leaving),
          'W2 outgoing rises'
        ).equals(true)
        await settle(page, ids.teamAName)
        const path = await pathOf(page)
        note(ctx, LOG, `W2 address ${path}`)
        expect(path).matches(/^\/teams\/[^?]+\?tab=team$/)

        // W1 wide: the navigation sidebar stays on top of the push.
        await resizeViewport(page, { width: 1280, height: 800 })
        await toTeamRoster(stack)
        await measure(
          ctx,
          page,
          'W1 push at 1280×800',
          SCENES,
          async () => {
            await tapText(session, ids.playerName)
          },
          {
            log: LOG,
            check: async held =>
              await held.evaluate(() => {
                const nav = document.querySelector(
                  '[role="tablist"]:not([aria-label])'
                )
                if (nav == null) return 'wide nav missing'
                const box = nav.getBoundingClientRect()
                const hit = document.elementFromPoint(
                  box.x + box.width / 2,
                  box.y + box.height / 2
                )
                return `wide nav on top=${hit != null && nav.contains(hit)}`
              })
          }
        )
        await resizeViewport(page, { ...PHONE, mobile: true })
      })
    },
    'history-walk': async ctx => {
      await withStack(ctx, async stack => {
        const { world, session, page, home } = stack
        const { ids } = world
        // W3: schedule → game → team, then Back twice and Forward.
        await home()
        await tapCss(session, navTabCss('schedule'))
        await settle(page, 'Upcoming')
        await measure(
          ctx,
          page,
          'W3 schedule → game',
          SCENES,
          async () => {
            await tapCss(session, `[aria-label*="${ids.visitorsName}"]`)
          },
          { log: LOG }
        )
        await settle(page, ids.teamAName)
        await measure(
          ctx,
          page,
          'W3 game → team',
          SCENES,
          async () => {
            await tapCss(
              session,
              `[role="link"][aria-label="${ids.teamAName}"]`
            )
          },
          { log: LOG }
        )
        await settle(page, ids.teamAName)
        for (const step of ['team → game', 'game → schedule']) {
          const back = await measure(
            ctx,
            page,
            `W3 browser Back ${step}`,
            SCENES,
            history(stack, BACK),
            { log: LOG }
          )
          expect(rising(of(back, 'outgoing').map(s => s.x)), step).equals(true)
        }
        const forward = await measure(
          ctx,
          page,
          'W3 browser Forward',
          SCENES,
          history(stack, FORWARD),
          { log: LOG }
        )
        expect(
          falling(of(forward, 'incoming').map(s => s.x)),
          'forward'
        ).equals(true)
        // Two stacks of one frame each: the player replaced the team.
        await pushPlayer(stack)
        await session.m.evalBrowserScript(BACK)
        await settle(page, ids.teamAName)
        await new Promise(resolve => setTimeout(resolve, 700))
        const again = await measure(
          ctx,
          page,
          'W3 Forward team → player',
          SCENES,
          history(stack, FORWARD),
          { log: LOG }
        )
        expect(
          falling(of(again, 'incoming').map(s => s.x)),
          'forward again'
        ).equals(true)
        await settle(page, ids.playerName)
        await ctx.checkpoint('history-forward', {
          expect: [{ text: ids.playerName }]
        })
      })
    },
    'pill-pages': async ctx => {
      await withStack(ctx, async stack => {
        const { world, session, page, home } = stack
        const { ids } = world
        // W5: a team's pills slide their pages in from the side they sit on.
        await home()
        await tapCss(session, `[role="button"][aria-label^="${ids.teamAName}"]`)
        await settle(page, ids.teamAName)
        // The pills are there while the team is still read; its pages, which
        // slide, come after.
        await page.waitForSelector(PAGES, { timeout: 15000 })
        const pill = async (
          name: string,
          direction: 'right' | 'left',
          screenshot?: string
        ): Promise<void> => {
          const moved = await measure(
            ctx,
            page,
            `W5 pill ${name} (${direction})`,
            PAGES,
            async () => {
              await tapCss(
                session,
                `[aria-label="Team sections"] [aria-label="${name}"]`
              )
            },
            { log: LOG, ...(screenshot == null ? {} : { screenshot }) }
          )
          const entering = of(moved, 'incoming').map(s => s.x)
          expect(entering.length > 2, `W5 ${name} samples`).equals(true)
          expect(
            direction === 'right' ? entering[0] > 0 : entering[0] < 0,
            `W5 ${name} enters from the ${direction}`
          ).equals(true)
        }
        await pill('Team', 'right', 'web-pills-after.png')
        await pill('Videos', 'left')
        await pill('Stats', 'right')
        await pill('Videos', 'left')

        // W6: a division's last pill and back to its first, and the
        // schedule's Past.
        await session.m.openLink({
          link: `${originOf(ctx)}/divisions/${ids.divisionA}`
        })
        await settle(page, ids.divisionAName)
        const strip = await page.$$eval(
          '[aria-label="Division sections"] [role="tab"]',
          nodes =>
            nodes.map(node => {
              const label = node.getAttribute('aria-label')
              return label === null ? '' : label
            })
        )
        note(ctx, LOG, `W6 division pills ${strip.join(', ')}`)
        for (const name of [strip.at(-1), strip[0]])
          if (name != null)
            await measure(
              ctx,
              page,
              `W6 division ${name}`,
              PAGES,
              async () => {
                await tapCss(
                  session,
                  `[aria-label="Division sections"] [aria-label="${name}"]`
                )
              },
              { log: LOG }
            )
        await tapCss(session, navTabCss('schedule'))
        await settle(page, 'Upcoming')
        await measure(
          ctx,
          page,
          'W6 schedule Past',
          PAGES,
          async () => {
            await tapCss(session, '[role="tab"][aria-label="Past"]')
          },
          { log: LOG }
        )
        await ctx.checkpoint('schedule-past', { expect: [{ text: 'Past' }] })
      })
    },
    'game-pills-pin': async ctx => {
      await withStack(ctx, async stack => {
        const { world, session, page } = stack
        const { ids } = world
        await session.m.openLink({ link: `${originOf(ctx)}/games/${ids.game}` })
        await settle(page, ids.visitorsName)
        // W7: Videos is a layout of its own, with the same hero and pills:
        // crossing it slides only what is under the pills, as Info and Box
        // score do, and leaves both layouts, and the pills, exactly where
        // they were. Every step moves, whether the game opened on Info or
        // on Videos.
        const pills = '[data-scene-role="top"] [aria-label="Game sections"]'
        const stripAt = async (): Promise<string> =>
          await page.$eval(pills, node => {
            const box = node.getBoundingClientRect()
            return `${Math.round(box.x)},${Math.round(box.y)} ${Math.round(box.width)}x${Math.round(box.height)}`
          })
        // Its pills come with the game's own load, which can land after the
        // text that settled the page.
        await page.waitForSelector(`${pills} [aria-selected="true"]`, {
          timeout: 15000
        })
        let shown = await page.$eval(`${pills} [aria-selected="true"]`, node =>
          node.getAttribute('aria-label')
        )
        expect(shown, 'W7: the game opens on a chosen pill').not.equals(null)
        const first = await stripAt()
        for (const name of ['Box score', 'Videos', 'Info', 'Box score']) {
          const label = `W7 game ${name}`
          const samples = await measure(
            ctx,
            page,
            label,
            `${PAGES}, [data-page-content]`,
            async () => {
              await tapCss(session, `${pills} [aria-label="${name}"]`)
            },
            { log: LOG }
          )
          if (shown === 'Videos' || name === 'Videos')
            expect(layoutProblems(samples), label).deep.equals([])
          const at = await stripAt()
          note(ctx, LOG, `${label}: pills at ${at} (first ${first})`)
          expect(at, `${label}: the pills stay where they were`).equals(first)
          shown = name
        }
        // And scrolled, the pills pin under the header on both layouts: a
        // band wrapped in anything as tall as itself would scroll away
        // instead. The scroll is set on the pills' own scroller.
        const pinnedAt = async (name: string): Promise<number> => {
          await tapCss(session, `${pills} [aria-label="${name}"]`)
          await new Promise(resolve => setTimeout(resolve, 900))
          const scroll = async (top: number): Promise<void> => {
            await page.evaluate(
              (to: number, selector: string) => {
                let node = document.querySelector(selector)
                while (
                  node != null &&
                  !(
                    node.scrollHeight > node.clientHeight + 10 &&
                    /auto|scroll/.test(getComputedStyle(node).overflowY)
                  )
                )
                  node = node.parentElement
                if (node == null) throw new Error('No scroller above the pills')
                node.scrollTop = to
              },
              top,
              pills
            )
            await new Promise(resolve => setTimeout(resolve, 400))
          }
          await scroll(600)
          const y = await page.$eval(pills, node =>
            Math.round(node.getBoundingClientRect().y)
          )
          await scroll(0)
          return y
        }
        const top = stripTop(first)
        const onVideos = await pinnedAt('Videos')
        const onInfo = await pinnedAt('Info')
        note(
          ctx,
          LOG,
          `W7 pinned: pills at y=${onVideos} on Videos, ${onInfo} on Info (${top} unscrolled)`
        )
        expect(onVideos, 'W7: the pills pin on Videos').lessThan(top)
        expect(onInfo, 'W7: and where they pin on Info').equals(onVideos)
        await ctx.checkpoint('game-pills', { expect: [{ text: 'Box score' }] })
      })
    },
    'back-keeps-scroll': async ctx => {
      await withStack(ctx, async stack => {
        const { world, session, page, home } = stack
        const { ids } = world
        // W8: Back shows the covered screen where it stood, scrolled as it
        // was, since a hidden scene keeps its layout. A short window, so
        // the world's Home scrolls.
        await stack.session.resize({ width: PHONE.width, height: 480 })
        await home()
        const scrolled = await page.evaluate((team: string) => {
          const top = document.querySelector('[data-scene-role="top"]')
          if (top === null) return -1
          const scroller = [...top.querySelectorAll<HTMLElement>('*')].find(
            node => {
              const { overflowY } = getComputedStyle(node)
              return (
                (overflowY === 'auto' || overflowY === 'scroll') &&
                node.scrollHeight > node.clientHeight + 120
              )
            }
          )
          if (scroller === undefined) return -1
          scroller.dataset.w8 = ''
          // As far down as 120 points while the team's row stays in the
          // clear: the header covers it once Home is scrolled too far.
          const row = top.querySelector(
            '[role="button"][aria-label^="' + team + '"]'
          )
          if (row === null) return -1
          for (let by = 120; by > 0; by -= 10) {
            scroller.scrollTop = by
            const box = row.getBoundingClientRect()
            const hit = document.elementFromPoint(
              box.left + box.width / 2,
              box.top + box.height / 2
            )
            if (hit !== null && row.contains(hit)) return scroller.scrollTop
          }
          return 0
        }, ids.teamAName)
        expect(scrolled, `W8: Home scrolls (${scrolled})`).greaterThan(0)
        await tapCss(
          session,
          `[data-scene-role="top"] [role="button"][aria-label^="${ids.teamAName}"]`
        )
        await settle(page, ids.teamAName)
        await session.m.evalBrowserScript(BACK)
        await settle(page, 'Your Home')
        const back = await page.$eval('[data-w8]', node => node.scrollTop)
        note(ctx, LOG, `W8 Home scrolled to ${scrolled}, after Back ${back}`)
        expect(back, 'W8: Back keeps Home where it was scrolled').equals(
          scrolled
        )
        await ctx.checkpoint('home-kept', { expect: [{ text: 'Your Home' }] })
      })
    }
  }
})
