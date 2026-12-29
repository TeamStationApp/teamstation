import { expect } from 'chai'

import { ROSTER_CARD_GAP } from '../../../../src/app/scoring/rosterLayout'
import { NOTICE_TEXT_AREA } from '../../../../src/app/scoring/scoringControlStyle'
import { eventually } from '../../../core/readback'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { scriptLiteral } from '../../../rigs/pageScript'
import {
  gone,
  hold,
  moveTo,
  openScoringScreen,
  rect,
  release,
  resize,
  restingRect,
  type ScoringScreen,
  shot,
  steady,
  tap
} from '../../../rigs/scoring/port/controls-and-layout-b'

/**
 * The roster sheet on a phone's touch screen, at 390×844 and 844×390: the
 * team pill spans the editor, one half per team, the selectors stay
 * compact, and the footer sits on the notice band with both lists above
 * it. A roster card pressed and held lifts out of its column, whose gap
 * closes behind it, floats over the lineup where the finger goes, opens a
 * card's gap there, and lands in it at a lineup card's full height.
 */

/** Waits until no animation on the page is running. */
async function animationsDone(s: ScoringScreen): Promise<void> {
  await s.page.waitForFunction(() =>
    document
      .getAnimations()
      .every(animation => animation.playState !== 'running')
  )
}

/** The Lineup tab, with three batters taken off it. */
async function benchThree(s: ScoringScreen): Promise<void> {
  await tap(s, 'Open scoring menu')
  await tap(s, 'Set Team Rosters')
  await tap(s, 'Lineup')
  for (const name of ['Jordan K.', 'Player 2', 'Player 3'])
    await tap(s, `Remove ${name}`)
  await animationsDone(s)
}

/** The sheet's selectors, lists and footer, where they stand in this window. */
async function layoutHolds(
  ctx: HarnessContext,
  s: ScoringScreen,
  width: number,
  height: number
): Promise<void> {
  const footer = await restingRect(s, '[data-testid="Roster footer"]')
  await ctx.checkpoint(
    `layout-${width}`,
    {
      readBack: async () => {
        // The team pill spans the editor, one half per team.
        const awayTab = await rect(s, '[aria-label="Away Team"]')
        const homeTab = await rect(s, '[aria-label="Home Team"]')
        expect(awayTab.x).closeTo(footer.x, 1)
        expect(homeTab.x + homeTab.width).closeTo(footer.x + footer.width, 1)
        expect(awayTab.width).closeTo(homeTab.width, 1)
        expect((await rect(s, '[aria-label="Lineup"]')).height).equals(36)
        expect(footer.bottom).at.most(height)
        // The notice band is drawn over the sheet's bottom, and the sheet
        // pads its content clear of it whether or not a notice shows: the
        // footer ends on the band, not on the window's bottom.
        expect(height - footer.bottom).at.least(NOTICE_TEXT_AREA - 1)
        expect(height - footer.bottom - NOTICE_TEXT_AREA).lessThan(30)
        for (const label of ['Roster players', 'Batting lineup']) {
          const list = await rect(s, `[aria-label="${label}"]`)
          expect(list.height).greaterThan(60)
          expect(list.bottom).at.most(footer.y)
        }
      }
    },
    s.m
  )
}

export default defineHarness({
  id: 'scoring/roster-sheet/compact-flow',
  title:
    'The roster sheet keeps compact selectors and its footer in view while full cards animate between columns',
  kind: 'e2e',
  covers: ['src/app/scoring/**'],
  stack: 'isolated',
  fixtures: ['scoring-field'],
  exclusive: false,
  surfaces: {
    // The scoring screen draws its field in 3D: a GPU.
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['gpu'] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 3,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'cards-move-between-columns': async ctx => {
      const s = await openScoringScreen(ctx, {
        size: { width: 390, height: 844 },
        touch: true,
        // The drop makes the lineup taller than its list: a desktop's
        // scrollbar would then narrow the cards and wrap their names.
        phoneLayout: true
      })
      const { ids } = s.world
      await benchThree(s)
      for (const [width, height] of [
        [390, 844],
        [844, 390]
      ]) {
        await resize(s, { width, height })
        await layoutHolds(ctx, s, width, height)
        await shot(s, `roster-flow-${width}`)
      }
      await resize(s, { width: 390, height: 844 })
      // Both lists from their tops, as a scorer scrolls back up to them.
      const lists =
        '[aria-label="Roster players"], [aria-label="Batting lineup"]'
      const scrolled = await s.page.$$eval(lists, nodes =>
        nodes.some(n => n.scrollTop !== 0)
      )
      if (scrolled)
        await s.m.evalBrowserScript({
          script: `document.querySelectorAll(${scriptLiteral(lists)}).forEach(n => { n.scrollTop = 0 }); return ''`,
          output: 'scrolled'
        })
      await animationsDone(s)
      const card = (id: string): string =>
        `[data-roster-target="roster"] [data-roster-player="${id}"]`
      const source = card(ids.away2)
      const third = card(ids.away3)
      const a = await restingRect(s, source)
      const following = await rect(s, third)
      const destination = await restingRect(
        s,
        '[data-roster-target="lineup-1"]'
      )
      const next = await rect(s, '[data-roster-target="lineup-2"]')
      await ctx.checkpoint(
        'one-gap-apart',
        {
          readBack: async () => {
            expect(following.y - a.bottom).closeTo(ROSTER_CARD_GAP, 0.5)
            expect(next.y - destination.bottom).closeTo(ROSTER_CARD_GAP, 0.5)
          }
        },
        s.m
      )
      await hold(s, { x: a.x + 17, y: a.y + 13 }, 'touch')
      const ghost = '[data-testid="Roster dragged card"]'
      try {
        // Held, the card lifts: its place in the roster closes.
        await s.page.waitForFunction(
          (selector: string) =>
            document.querySelector(selector)!.getBoundingClientRect().height <
            1,
          {},
          source
        )
        await ctx.checkpoint(
          'lifted',
          {
            readBack: async () => {
              expect((await rect(s, source)).height).lessThan(1)
              expect((await rect(s, third)).y).lessThan(following.y - 40)
              // The lifted card's place closes to one gap between its
              // neighbours.
              await eventually(async () => {
                const above = await rect(s, card(ids.away1))
                expect((await rect(s, third)).y - above.bottom).closeTo(
                  ROSTER_CARD_GAP,
                  0.5
                )
              })
            }
          },
          s.m
        )
        await moveTo(s, { x: destination.x + 17, y: destination.y + 10 })
        await ctx.checkpoint(
          'floating-over-lineup',
          {
            readBack: async () => {
              await eventually(async () => {
                const floating = await rect(s, ghost)
                expect(floating.width).closeTo(a.width, 1)
                expect(floating.height).closeTo(a.height, 1)
                expect(floating.x).closeTo(destination.x, 1)
                expect(floating.y).closeTo(destination.y - 3, 1)
              })
              expect(await s.page.$eval(ghost, n => n.textContent)).includes(
                '#2 Player 2'
              )
              await s.page.waitForFunction(
                (y: number) =>
                  document
                    .querySelector('[data-roster-target="lineup-2"]')!
                    .getBoundingClientRect().y >
                  y + 40,
                {},
                next.y
              )
              expect(
                (await rect(s, '[data-roster-target="lineup-2"]')).y
              ).greaterThan(next.y + 40)
            }
          },
          s.m
        )
        await shot(s, 'roster-flow-drag')
      } finally {
        await release(s)
      }
      await s.page.waitForFunction(
        (id: string) =>
          document
            .querySelector('[data-roster-target="lineup-1"]')!
            .getAttribute('data-roster-player') === id,
        {},
        ids.away2
      )
      await gone(s, ghost)
      await gone(s, source)
      // The dropped card lands in the gap the drag held open: a lineup
      // card's full height, one gap from each neighbour, drawn over neither.
      // It grows to that height as it lands.
      const landed = await steady(
        async () => await rect(s, '[data-roster-target="lineup-1"]'),
        'the dropped card',
        (x, y) =>
          Math.abs(x.height - y.height) < 0.5 && Math.abs(x.y - y.y) < 0.5
      )
      await ctx.checkpoint(
        'landed',
        {
          readBack: async () => {
            expect(landed.height).closeTo(destination.height, 1)
            expect(
              landed.y -
                (await rect(s, '[data-roster-target="lineup-0"]')).bottom
            ).closeTo(ROSTER_CARD_GAP, 0.5)
            expect(
              (await rect(s, '[data-roster-target="lineup-2"]')).y -
                landed.bottom
            ).closeTo(ROSTER_CARD_GAP, 0.5)
          }
        },
        s.m
      )
      await tap(s, 'Save Rosters')
      await ctx.checkpoint(
        'saved',
        {
          readBack: async () => {
            await s.page.waitForSelector('[aria-label="Undo Set team roster"]')
          }
        },
        s.m
      )
    },
    // The layout alone, each window opened at its size: for a browser with no
    // touch screen.
    'layout-at-each-window': async ctx => {
      for (const [width, height] of [
        [390, 844],
        [844, 390]
      ]) {
        const s = await openScoringScreen(ctx, { size: { width, height } })
        await benchThree(s)
        await layoutHolds(ctx, s, width, height)
        await shot(s, `roster-window-${width}`)
        await s.session.close()
      }
    }
  }
})
