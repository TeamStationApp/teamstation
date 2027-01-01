import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { type RulesPage, rulesPage } from '../../../rigs/app-shell/gameRules'
import { apiAs } from '../../../rigs/platform/existingPlayerNative'
import { expectPlaced, steppers } from '../../../rigs/platform/playingTimeRules'

/**
 * Game Rules on a phone's width: at 402 points a custom rule's badge and
 * Reset are in frame, and setting it moves nothing; at 320 and 375 points
 * every pill and stepper sits beside or under its name and inside its row,
 * no section title is cut short, and no rule's meta runs past its row.
 */

/** A softball league's section headers, as drawn. */
const SECTIONS = ['RULE SET', 'SETTINGS', 'HOME RUN LIMIT BETWEEN DIVISIONS']

/** What the spec checks on a screen beyond the shared helpers. */
async function fits(page: RulesPage): Promise<void> {
  const web = page.web!
  const pills = await steppers(web)
  for (const one of pills) {
    expect(one.right, `${one.row} at the right`).equals(true)
    expect(one.placed, `${one.row} beside or under its name`).equals(true)
    expect(one.nameWidth, `${one.row}'s name`).greaterThanOrEqual(119.5)
  }
  const found = await web.web.evaluate((wanted: string[]) => {
    const inside = (node: Element, row: Element): boolean =>
      node.getBoundingClientRect().left >= row.getBoundingClientRect().left - 1
    const controls = [
      ...document.querySelectorAll('[data-testid="segmented-pill"]'),
      ...[
        ...document.querySelectorAll('[role="button"][aria-label^="Increase "]')
      ].map(node => node.parentElement!)
    ].map(node => ({
      name: node.hasAttribute('aria-label')
        ? String(node.getAttribute('aria-label'))
        : String(node.textContent),
      inside: inside(node, node.parentElement!)
    }))
    const leaves = [
      ...document.querySelectorAll<HTMLElement>('div, span, h2, h3')
    ]
    const headers = wanted.map(title => {
      const node = leaves.find(one => one.innerText === title)
      return {
        title,
        shown: node != null,
        whole: node == null || node.scrollWidth <= node.clientWidth + 1
      }
    })
    const metas = [
      ...document.querySelectorAll<HTMLElement>('[data-testid^="game-rule-"]')
    ].map(node => ({
      rule: node.getAttribute('data-testid'),
      fits: node.scrollWidth <= node.clientWidth + 1
    }))
    return { controls, headers, metas }
  }, SECTIONS)
  for (const control of found.controls)
    expect(control.inside, `${control.name} inside its row`).equals(true)
  for (const header of found.headers) {
    expect(header.shown, header.title).equals(true)
    expect(header.whole, `${header.title} not cut short`).equals(true)
  }
  for (const meta of found.metas)
    expect(meta.fits, `${meta.rule} inside its row`).equals(true)
}

/**
 * The tops of the node `css` finds, one per animation frame from now until
 * `ms` after `act` has run: a change that animates passes through values
 * between its first and its last, and one that snaps does not. The page
 * samples until it is read, as a tap through Mason can land after a fixed
 * window from the start had closed.
 */
async function sampled(
  page: RulesPage,
  css: string,
  act: () => Promise<void>,
  ms = 700
): Promise<number[]> {
  const web = page.web!.web
  await web.evaluate(
    ([selector, cap]: [string, number]) => {
      const tops: number[] = []
      ;(window as any).__tops = tops
      ;(window as any).__topsDone = false
      const start = performance.now()
      const step = (): void => {
        const node = document.querySelector(selector)
        if (node !== null)
          tops.push(Math.round(node.getBoundingClientRect().top))
        if (
          (window as any).__topsDone !== true &&
          performance.now() - start < cap
        )
          requestAnimationFrame(step)
      }
      requestAnimationFrame(step)
    },
    [css, SAMPLE_CAP_MS] as [string, number]
  )
  await act()
  await new Promise(resolve => setTimeout(resolve, ms))
  return (await web.evaluate(() => {
    ;(window as any).__topsDone = true
    return (window as any).__tops
  })) as number[]
}

/** The longest a page samples tops before it is read: past any tap's round trip. */
const SAMPLE_CAP_MS = 30000

async function narrowScreens(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('name-privacy')
  const { league } = world.ids
  const admin = await apiAs(ctx, world.accounts.admin)
  await admin(`/groups/league/${league}`, {
    method: 'PUT',
    body: { gameRules: { set: 'ipride', homeRunLimit: 3 } }
  })
  const rules = `/groups/league/${league}/settings/game-rules`

  // 1. A phone. Resetting a rule and setting it again moves nothing: its
  // stepper stays put for the next tap.
  const phone = await rulesPage(ctx, 'admin', { width: 402, height: 874 })
  await phone.open(rules, 'Chosen at game start')
  await phone.tap('Reset Home run limit')
  await phone.bring('Decrease Home run limit')
  const stepper = await sampled(
    phone,
    '[aria-label="Decrease Home run limit"]',
    async () => {
      await phone.tap('Decrease Home run limit')
    }
  )
  expect(
    new Set(stepper).size,
    `the stepper stays: ${stepper.join(' ')}`
  ).equals(1)
  await phone.frame('game-rules-phone-after.png')
  await ctx.checkpoint(
    'game-rules-phone',
    {
      expect: [{ text: 'Custom' }, { text: 'Reset' }],
      readBack: async () => {
        expect(await phone.rule('homeRunLimit')).includes('Custom')
        const bottom = await phone.web!.web.evaluate(() => {
          const node = document.querySelector(
            '[aria-label="Reset Home run limit"]'
          )
          return node == null ? 875 : node.getBoundingClientRect().bottom
        })
        expect(bottom, 'Reset in frame').lessThanOrEqual(874)
      }
    },
    phone.m
  )

  // 2. 320 and 375 points.
  for (const [width, height] of [
    [320, 568],
    [375, 667]
  ]) {
    const narrow = await rulesPage(ctx, 'admin', { width, height })
    await ctx.checkpoint(
      `narrow-${width}`,
      {
        expect: [],
        readBack: async () => {
          await narrow.open(rules, 'Chosen at game start')
          await expectPlaced(narrow.web!, true)
          await fits(narrow)
        }
      },
      narrow.m
    )
  }
}

export default defineHarness({
  id: 'app-shell/settings/game-rules-narrow',
  title:
    'Game Rules fits a phone: controls beside or under their names, titles whole, rule meta inside its row',
  kind: 'e2e',
  covers: [
    'src/app/screens/GameRulesScreen.tsx',
    'src/app/screens/gameRulesDraft.ts',
    'src/app/screens/gameRuleRows.ts',
    'src/app/components/settings/SettingRuleMeta.tsx'
  ],
  stack: 'isolated',
  fixtures: ['name-privacy'],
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
  faults: ['hidden-element', 'wrong-data'],
  manual: false,
  sendsNoMail: true,
  scenarios: { 'narrow-screens': narrowScreens }
})
