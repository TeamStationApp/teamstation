/* eslint-disable @typescript-eslint/prefer-nullish-coalescing -- Code that runs in the page is serialized without the test transform's helpers, so it spells out `??` as a ternary. */
import { readFileSync, writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { makeId } from '../../../../src/common/ids'
import { BlockedError } from '../../../core/result'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import type { Web } from '../../../core/webReads'
import {
  fadingRows,
  pixelsBelow,
  shadowReach
} from '../../../rigs/app-shell/cardShadowLogic'
import { originOf, settle, tapCss } from '../../../rigs/app-shell/stackWeb'

/**
 * The end of a tab page in a browser: the last card's shadow is drawn whole,
 * past the end of the page it is on, while pages that slide are still cut off
 * at the sides, and the room the shadow takes makes no page longer.
 */

/** The page on show, on the screen on top. */
const ON_SHOW =
  '[data-scene-role="top"] [data-page]:is([data-page-role="top"], [data-page-role="incoming"])'

interface PageEnd {
  card: { left: number; right: number; bottom: number }
  shadow: string
  words: string
  /** Where the page on show ends. */
  page: number
  /** The bottom of everything round the card that cuts what overflows it. */
  cuts: Array<{ overflow: string; bottom: number }>
}

/** Brings the last card of the page on show to the middle of the window, and reads it and what could cut it. */
async function pageEnd(web: Web): Promise<PageEnd> {
  const read = async (move: boolean): Promise<PageEnd> =>
    await web.web.evaluate(
      (selector: string, scroll: boolean) => {
        const page = document.querySelector<HTMLElement>(selector)!
        const cards = [...page.querySelectorAll<HTMLElement>('*')].filter(
          node =>
            getComputedStyle(node).boxShadow !== 'none' &&
            node.getBoundingClientRect().height > 0
        )
        if (cards.length === 0) throw new Error('No card on the page')
        const last = cards.reduce((a, b) =>
          b.getBoundingClientRect().bottom > a.getBoundingClientRect().bottom
            ? b
            : a
        )
        if (scroll) last.scrollIntoView({ block: 'center' })
        const box = last.getBoundingClientRect()
        const cuts: PageEnd['cuts'] = []
        for (let at = last.parentElement; at !== null; at = at.parentElement) {
          const { overflowY } = getComputedStyle(at)
          if (overflowY !== 'visible')
            cuts.push({
              overflow: overflowY,
              bottom: at.getBoundingClientRect().bottom
            })
        }
        const text = last.textContent
        return {
          card: { left: box.left, right: box.right, bottom: box.bottom },
          shadow: getComputedStyle(last).boxShadow,
          words: text === null ? '' : text,
          page: page.getBoundingClientRect().bottom,
          cuts
        }
      },
      ON_SHOW,
      move
    )
  await read(true)
  await web.m.waitForAnimationToEnd().catch(() => undefined)
  return await read(false)
}

/** The length of what scrolls round the pages, as it is and with the shadow's room taken out. */
async function lengths(web: Web): Promise<{ now: number; without: number }> {
  return await web.web.evaluate((selector: string) => {
    const container = document.querySelector(selector)!.parentElement!
    let scroller: HTMLElement = container
    while (
      scroller.parentElement !== null &&
      !/auto|scroll/.test(getComputedStyle(scroller).overflowY)
    )
      scroller = scroller.parentElement
    const now = scroller.scrollHeight
    const { paddingBottom, marginBottom } = container.style
    container.style.paddingBottom = '0px'
    container.style.marginBottom = '0px'
    const without = scroller.scrollHeight
    container.style.paddingBottom = paddingBottom
    container.style.marginBottom = marginBottom
    return { now, without }
  }, ON_SHOW)
}

/** One frame of a slide. */
interface SlideFrame {
  /** Where each page on the move stands from its container's left. */
  pages: Array<{ role: string; x: number }>
  /** How the container cuts what is wider than it. */
  cut: string
  /** A page was found under a point beside the container. */
  outside: boolean
  /** How far the document is wider than its window. */
  wider: number
}

/** Has the page note every frame of the slide a tap starts, and answers them once it has landed. */
async function slideFrames(
  web: Web,
  act: () => Promise<void>
): Promise<SlideFrame[]> {
  await web.web.evaluate((selector: string) => {
    const container = document.querySelector(selector)!.parentElement!
    const frames: SlideFrame[] = []
    const watch = { frames, on: true }
    ;(window as unknown as { slideWatch: typeof watch }).slideWatch = watch
    const note = (): void => {
      if (!watch.on) return
      const box = container.getBoundingClientRect()
      const inPage = (x: number, y: number): boolean => {
        const node = document.elementFromPoint(x, y)
        return node !== null && node.closest('[data-page]') !== null
      }
      const beside = [box.left - 2, box.right + 2].filter(
        x => x >= 0 && x < innerWidth
      )
      const down = [0.1, 0.3, 0.5, 0.7, 0.9].map(
        part =>
          Math.max(0, box.top) +
          part * (Math.min(innerHeight, box.bottom) - Math.max(0, box.top))
      )
      frames.push({
        pages: [...container.children].map(node => {
          const role = node.getAttribute('data-page-role')
          return {
            role: role === null ? '' : role,
            x: node.getBoundingClientRect().left - box.left
          }
        }),
        cut: getComputedStyle(container).overflowX,
        outside: beside.some(x => down.some(y => inPage(x, y))),
        wider:
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth
      })
      requestAnimationFrame(note)
    }
    requestAnimationFrame(note)
  }, ON_SHOW)
  await act()
  await web.web.waitFor(
    () => {
      const { frames } = (
        window as unknown as { slideWatch: { frames: SlideFrame[] } }
      ).slideWatch
      const moving = (frame: SlideFrame): boolean =>
        frame.pages.some(page => page.role === 'incoming')
      return frames.some(moving) && !moving(frames[frames.length - 1])
    },
    { timeout: 15000 }
  )
  return await web.web.evaluate(() => {
    const { slideWatch } = window as unknown as {
      slideWatch: { frames: SlideFrame[]; on: boolean }
    }
    slideWatch.on = false
    return slideWatch.frames
  })
}

interface TabUnderTest {
  what: string
  path: string
  /** The pill strip's name. */
  strip: string
  /** The page's pill, and one beside it. */
  pill: string
  beside: string
  /** Words on the page once it is drawn. */
  words: string
}

/** Follows the end of each tab page, and the slide to the page beside it, in a window of one size. */
async function tabPageEnds(
  ctx: HarnessContext,
  size: { width: number; height: number }
): Promise<void> {
  const world = await ctx.fixture('league-pair')
  const { ids, accounts } = world
  const { control } = ctx.stack
  if (control == null) throw new BlockedError('this stack has no sql control')
  // A spectator, for the team's page to end in a person's card: with players
  // alone it ends in a button.
  await control.sql(
    `insert into memberships (id, user_id, team_id, role, is_player)
     values ($1, $2, $3, 'member', false)`,
    [makeId('membership'), accounts.teamOnly.userId, ids.teamA]
  )
  const web = await ctx.browser(size)
  await web.m.openLink({ link: `${originOf(ctx)}/sign-in` })
  await ctx.signIn('leagueAdmin', web.m)
  const tabs: TabUnderTest[] = [
    {
      what: 'team-team',
      path: `/groups/team/${ids.teamA}`,
      strip: 'Team sections',
      pill: 'Team',
      beside: 'Stats',
      words: 'Ichiro Suzuki'
    },
    {
      what: 'league-people',
      path: `/groups/league/${ids.leagueA}`,
      strip: 'League sections',
      pill: 'People',
      beside: 'Teams',
      words: 'Babe Ruth'
    },
    {
      what: 'division-teams',
      path: `/groups/division/${ids.divisionA}`,
      strip: 'Division sections',
      pill: 'Teams',
      beside: 'People',
      words: ids.teamAName
    },
    {
      what: 'division-people',
      path: `/groups/division/${ids.divisionA}`,
      strip: 'Division sections',
      pill: 'People',
      beside: 'Teams',
      words: 'Babe Ruth'
    }
  ]
  const log: unknown[] = []
  for (const tab of tabs) {
    const pill = (name: string): string =>
      `[data-scene-role="top"] [aria-label="${tab.strip}"] [aria-label="${name}"]`
    await web.m.openLink({ link: `${originOf(ctx)}${tab.path}` })
    await tapCss(web, pill(tab.pill))
    await settle(web, tab.words)
    await web.m.waitForAnimationToEnd().catch(() => undefined)
    const end = await pageEnd(web)
    const shot = ctx.artifact(`tab-page-end-${tab.what}.png`)
    await web.m.takeScreenshot({ path: shot })
    const fading = fadingRows(
      pixelsBelow(readFileSync(shot), size.width, end.card)
    )
    const length = await lengths(web)
    const slide = await slideFrames(web, async () => {
      await tapCss(web, pill(tab.beside))
    })
    log.push({ tab: tab.what, end, fading, length, slide })
    writeFileSync(
      ctx.artifact('tab-page-ends.json'),
      JSON.stringify(log, null, 2)
    )

    const seen = `${tab.what}: ${JSON.stringify(end)}`
    const reach = shadowReach(end.shadow)
    expect(reach, seen).greaterThan(4)
    // The card is the page's end, or its shadow would have room anyway.
    expect(end.page - end.card.bottom, seen).most(1)
    expect(end.cuts, seen).not.deep.equals([])
    for (const cut of end.cuts)
      expect(cut.bottom, seen).least(end.card.bottom + reach)
    for (const rows of fading)
      expect(rows, `${tab.what}: rows the shadow fades over`).least(4)
    expect(length.now, `${tab.what}: the page's length`).equals(length.without)

    const moving = slide.filter(frame =>
      frame.pages.some(page => page.role === 'incoming' && page.x !== 0)
    )
    expect(moving.length, `${tab.what}: frames of the slide`).greaterThan(2)
    for (const frame of slide) {
      const shown = `${tab.what}: ${JSON.stringify(frame)}`
      expect(frame.cut, shown).oneOf(['hidden', 'clip'])
      expect(frame.outside, shown).equals(false)
      expect(frame.wider, shown).equals(0)
    }
  }
  await web.close()
}

export default defineHarness({
  id: 'app-shell/lists/tab-page-end',
  title:
    'The last card of a tab page shows its whole shadow in a browser, and pages that slide are still cut off at the sides',
  kind: 'e2e',
  covers: ['src/app/components/TabPages.tsx'],
  stack: 'isolated',
  fixtures: ['league-pair'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 5,
  guards: [],
  faults: ['wrong-data'],
  manual: false,
  scenarios: {
    phone: async ctx => {
      await tabPageEnds(ctx, { width: 402, height: 874 })
    },
    desktop: async ctx => {
      await tabPageEnds(ctx, { width: 1280, height: 900 })
    }
  }
})
