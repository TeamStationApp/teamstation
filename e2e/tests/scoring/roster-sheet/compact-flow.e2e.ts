import { expect } from 'chai'

import { ROSTER_CARD_GAP } from '../../../../src/app/scoring/rosterLayout'
import { NOTICE_TEXT_AREA } from '../../../../src/app/scoring/scoringControlStyle'
import { eventually } from '../../../core/readback'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { recordScreen } from '../../../core/video'
import { scriptLiteral } from '../../../rigs/pageScript'
import {
  gone,
  hold,
  moveTo,
  openScoringScreen,
  press,
  rect,
  release,
  resize,
  restingRect,
  type ScoringScreen,
  shot,
  steady,
  tap
} from '../../../rigs/scoring/port/controls-and-layout-b'
import {
  type Frame,
  type FrameLog,
  frameLog,
  type FrameSpec,
  largestStep,
  namesOf,
  oneWay,
  type Sampled,
  sampledChange,
  seriesOf
} from './rosterFrames'

/**
 * The roster sheet on a phone's touch screen, at 390×844 and 844×390: the
 * team pill spans the editor, one half per team, the selectors stay
 * compact, and the footer sits on the notice band with both lists above
 * it. A roster card pressed and held lifts out of its column, whose gap
 * closes behind it, floats over the lineup where the finger goes, opens a
 * card's gap there, and lands in it at a lineup card's full height.
 */

/** What the dense window's taps read on every frame. */
const DENSE: FrameSpec = {
  thumb: '[data-testid="Roster selector thumb"]',
  block: '[data-testid="Roster selectors"]',
  header: '[data-testid="Roster editor top"]',
  panels: '[data-testid="Roster panels"]',
  footer: '[data-testid="Roster footer"]',
  bar: '[data-testid="Roster footer bar"]',
  cancelBox: '[data-testid="Roster cancel box"]',
  cancel: '[data-testid="Roster cancel"]',
  saveBox: '[data-testid="Roster save box"]',
  save: '[aria-label="Save Rosters"]',
  mic: '[data-testid="Roster mic"]'
}

/** One sampled element's readings, every frame it was drawn in. */
const drawnOf = (frames: Frame[], name: string): Sampled[] =>
  seriesOf(frames, name).filter((one): one is Sampled => one != null)

/** The two pills' boxes, team then mode, as the page lays them out. */
async function pills(
  s: ScoringScreen
): Promise<Array<{ x: number; y: number; width: number; height: number }>> {
  return (await s.page
    .evaluate(`[...document.querySelectorAll('[data-testid="Roster selector thumb"]')].map(thumb => {
    const box = thumb.parentElement.getBoundingClientRect()
    return { x: box.left, y: box.top, width: box.width, height: box.height }
  })`)) as Array<{ x: number; y: number; width: number; height: number }>
}

/**
 * A window in its band: on Lineup and Defense, the selectors as `fits`
 * says. Its height moves by 20 px steps until they do.
 */
async function inBand(
  s: ScoringScreen,
  start: { width: number; height: number },
  fits: (
    lineup: Awaited<ReturnType<typeof pills>>,
    defense: Awaited<ReturnType<typeof pills>>
  ) => boolean,
  log: FrameLog
): Promise<{ width: number; height: number }> {
  for (let step = 0; step < 8; step++) {
    const size = { width: start.width, height: start.height - 20 * step }
    await resize(s, size)
    await tap(s, 'Lineup')
    await animationsDone(s)
    const lineup = await pills(s)
    await tap(s, 'Defense')
    await animationsDone(s)
    const defense = await pills(s)
    await tap(s, 'Lineup')
    await animationsDone(s)
    log.lines.push(
      `window ${size.width}x${size.height}: Lineup ${JSON.stringify(lineup)}, Defense ${JSON.stringify(defense)}`
    )
    if (fits(lineup, defense)) return size
  }
  throw new Error(
    `No window from ${start.width}x${start.height} is in its band`
  )
}

/** Fails unless the footer's ease kept the bar and its buttons whole in the window. */
function footerWhole(
  label: string,
  frames: Frame[],
  windowHeight: number
): void {
  for (const bar of drawnOf(frames, 'bar'))
    expect(bar.y + bar.height, `${label}: the bar's bottom`).at.most(
      windowHeight + 1
    )
  for (const [button, box] of [
    ['cancel', 'cancelBox'],
    ['save', 'saveBox']
  ]) {
    const own = seriesOf(frames, button)
    seriesOf(frames, box).forEach((parent, at) => {
      const child = own[at]
      if (parent == null || child == null) return
      expect(child.y, `${label}: ${button}'s top, frame ${at}`).at.least(
        parent.y - 1
      )
      expect(
        child.y + child.height,
        `${label}: ${button}'s bottom, frame ${at}`
      ).at.most(parent.y + parent.height + 1)
      expect(
        child.y + child.height,
        `${label}: ${button} in the window`
      ).at.most(windowHeight + 1)
    })
  }
  const tops = drawnOf(frames, 'footer').map(one => one.y)
  expect(largestStep(tops), `${label}: the footer's largest step`).below(12)
}

/**
 * Fails unless the selectors kept their thumbs and changed arrangement only
 * while faded out, with the header and the panels moving without a jump.
 */
function selectorsEased(label: string, frames: Frame[]): void {
  const [team, mode] = namesOf(frames, 'thumb')
  expect(mode, `${label}: two thumbs`).not.equals(undefined)
  for (const one of drawnOf(frames, team))
    expect(one.left ?? 0, `${label}: the team thumb on its half`).at.most(1)
  const modes = seriesOf(frames, mode)
  const lefts = modes.map(one => one?.left)
  for (const left of lefts)
    if (left != null)
      expect(left, `${label}: the mode thumb never back at Roster`).above(1)
  const block = seriesOf(frames, 'block')
  const strength = block.map(one => one?.opacity)
  expect(
    Math.min(...strength.filter((one): one is number => one != null)),
    `${label}: the block fades out`
  ).below(0.1)
  expect(strength.at(-1), `${label}: the block at rest`).closeTo(1, 0.03)
  const lowest = strength.indexOf(
    Math.min(...strength.filter((one): one is number => one != null))
  )
  oneWay(strength.slice(0, lowest + 1), 'down', `${label}: the block fading`)
  oneWay(strength.slice(lowest), 'up', `${label}: the block coming back`)
  block.forEach((one, at) => {
    const was = block[at - 1]
    if (one == null || was == null) return
    const reshaped =
      Math.abs(one.width - was.width) > 2 ||
      Math.abs(one.height - was.height) > 2
    if (reshaped)
      expect(
        Math.min(one.opacity, was.opacity),
        `${label}: rearranged at frame ${at} while shown`
      ).below(0.1)
  })
  // Each segment's width is the most a thumb moves in a frame it shows in.
  const shown = modes.map(one =>
    one != null && one.opacity > 0.1 ? one.left : undefined
  )
  expect(largestStep(shown), `${label}: the mode thumb's step`).below(
    Math.max(...drawnOf(frames, mode).map(one => one.width)) + 1
  )
  for (const what of ['header', 'panels'])
    expect(
      largestStep(seriesOf(frames, what).map(one => one?.y)),
      `${label}: ${what} moving`
    ).below(12)
}

/** One window: its taps, sampled and recorded. */
async function denseWindow(
  ctx: HarnessContext,
  s: ScoringScreen,
  name: 'band' | 'narrow',
  size: { width: number; height: number },
  log: FrameLog
): Promise<void> {
  const device = { m: s.m, web: s.session.web }
  await recordScreen(
    s.m,
    ctx.runDir,
    `roster-dense-selectors-${name}-web`,
    async () => {
      for (const tab of ['Defense', 'Lineup']) {
        const { frames } = await sampledChange(
          ctx,
          device,
          log,
          `${name}: to ${tab}`,
          DENSE,
          async () => {
            await tap(s, tab)
          },
          500
        )
        selectorsEased(`${name}: to ${tab}`, frames)
        footerWhole(`${name}: to ${tab}`, frames, size.height)
        await animationsDone(s)
      }
      if (name !== 'band') return
      // A lineup made invalid and valid again: the line comes and goes
      // above the bar, which stands still.
      const removed: string[] = []
      const ids = s.world.ids
      const card: Record<string, string> = {
        'Player 3': ids.away3,
        'Player 2': ids.away2,
        'Jordan K.': ids.away1
      }
      const problem = async (): Promise<boolean> =>
        (await s.page.evaluate(
          `document.querySelector('[data-testid="Roster footer"] [role="alert"]') != null`
        )) as boolean
      for (const player of Object.keys(card)) {
        const { frames } = await sampledChange(
          ctx,
          device,
          log,
          `band: remove ${player}`,
          DENSE,
          async () => {
            await tap(s, `Remove ${player}`)
          },
          500
        )
        removed.push(player)
        await animationsDone(s)
        if (await problem()) {
          footerWhole(`band: remove ${player}`, frames, size.height)
          const bottoms = drawnOf(frames, 'bar').map(one => one.y + one.height)
          expect(
            Math.max(...bottoms) - Math.min(...bottoms),
            'the bar stands still as the line comes'
          ).at.most(1)
          break
        }
      }
      log.lines.push(`removed for a problem: ${removed.join(', ')}`)
      expect(await problem(), 'a problem above the bar').equals(true)
      for (const [at, player] of removed.entries()) {
        const { frames } = await sampledChange(
          ctx,
          device,
          log,
          `band: add ${player} back`,
          DENSE,
          async () => {
            await press(
              s,
              `[data-roster-target="roster"] [data-roster-player="${card[player]}"]`,
              player
            )
          },
          500
        )
        await animationsDone(s)
        if (at === removed.length - 1) {
          footerWhole(`band: add ${player} back`, frames, size.height)
          const bottoms = drawnOf(frames, 'bar').map(one => one.y + one.height)
          expect(
            Math.max(...bottoms) - Math.min(...bottoms),
            'the bar stands still as the line goes'
          ).at.most(1)
        }
      }
      expect(await problem(), 'the problem gone').equals(false)
    }
  )
}

/** Waits until no animation on the page is running. */
async function animationsDone(s: ScoringScreen): Promise<void> {
  await s.page.waitForFunction(() =>
    document
      .getAnimations()
      .every(animation => animation.playState !== 'running')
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
    // The scoring screen draws its field in 3D: a GPU, so the Mac's Chrome.
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['gpu'] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 6,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'dense-selectors-and-footer': async ctx => {
      const s = await openScoringScreen(ctx, {
        size: { width: 844, height: 560 },
        touch: true
      })
      const log = frameLog(ctx.artifact('roster-dense-motion-web-frames.log'))
      await tap(s, 'Open scoring menu')
      await tap(s, 'Set Team Rosters')
      // The band: on Lineup the mode pill under the team pill, on Defense
      // beside it.
      const band = await inBand(
        s,
        { width: 844, height: 560 },
        ([team, mode], [teamD, modeD]) =>
          mode.y > team.y + team.height - 1 &&
          Math.abs(modeD.y - teamD.y) < 1 &&
          modeD.x > teamD.x,
        log
      )
      log.lines.push(`band window ${band.width}x${band.height}`)
      await denseWindow(ctx, s, 'band', band, log)
      // Narrow: side by side on both, the mode pill 36 px tall on Lineup
      // and spanning its half at 40 px on Defense.
      const narrow = await inBand(
        s,
        { width: 560, height: 400 },
        ([team, mode], [teamD, modeD]) =>
          Math.abs(mode.y - team.y) < 1 &&
          Math.abs(mode.height - 36) < 1 &&
          Math.abs(modeD.height - 40) < 1 &&
          Math.abs(modeD.width - teamD.width) < 2,
        log
      )
      log.lines.push(`narrow window ${narrow.width}x${narrow.height}`)
      await denseWindow(ctx, s, 'narrow', narrow, log)
    },
    'cards-move-between-columns': async ctx => {
      const s = await openScoringScreen(ctx, {
        size: { width: 390, height: 844 },
        touch: true
      })
      const { ids } = s.world
      await tap(s, 'Open scoring menu')
      await tap(s, 'Set Team Rosters')
      await tap(s, 'Lineup')
      for (const name of ['Jordan K.', 'Player 2', 'Player 3'])
        await tap(s, `Remove ${name}`)
      await animationsDone(s)
      for (const [width, height] of [
        [390, 844],
        [844, 390]
      ]) {
        await resize(s, { width, height })
        const footer = await restingRect(s, '[data-testid="Roster footer"]')
        await ctx.checkpoint(
          `layout-${width}`,
          {
            readBack: async () => {
              // The team pill spans the editor, one half per team.
              const awayTab = await rect(s, '[aria-label="Away Team"]')
              const homeTab = await rect(s, '[aria-label="Home Team"]')
              expect(awayTab.x).closeTo(footer.x, 1)
              expect(homeTab.x + homeTab.width).closeTo(
                footer.x + footer.width,
                1
              )
              expect(awayTab.width).closeTo(homeTab.width, 1)
              expect((await rect(s, '[aria-label="Lineup"]')).height).equals(36)
              expect(footer.bottom).at.most(height)
              // The notice band is drawn over the sheet's bottom, and the
              // sheet pads its content clear of it whether or not a notice
              // shows: the footer, not the sheet, ends on the band, not on
              // the window's bottom.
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
    }
  }
})
