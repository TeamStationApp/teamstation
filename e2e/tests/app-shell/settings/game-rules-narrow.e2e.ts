import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  type RulesPage,
  rulesPage,
  seasonOfBoth
} from '../../../rigs/app-shell/gameRules'
import { apiAs } from '../../../rigs/platform/existingPlayerNative'
import { expectPlaced, steppers } from '../../../rigs/platform/playingTimeRules'

/**
 * Game Rules and Season Settings on a phone's width (softball M7): at 402
 * points every section starts closed, and once one is opened a custom
 * rule's badge and Reset are in frame; at 320 and 375 points, every section
 * opened, every pill and stepper sits beside or under its name and inside
 * its row, no section title is cut short, and no rule's meta runs past its
 * row.
 */

/** The sections' names, as their Show and Hide pills name them. */
const NAMES = [
  'Game Length and Ending',
  'Count',
  'Pitching Events',
  'Baserunning',
  'Fielders and Short-Handed Lineups',
  'Stats'
]
/** Their headers, as drawn. */
const SECTIONS = NAMES.map(name => name.toUpperCase())

/** What the spec checks on a screen beyond the shared helpers. */
async function fits(page: RulesPage, titles: string[]): Promise<void> {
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
    const leaves = [...document.querySelectorAll<HTMLElement>('div, span')]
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
  }, titles)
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

/** Whether `tops` moved and passed through a value between its ends. */
function travelled(tops: number[]): boolean {
  const first = tops[0]
  const last = tops[tops.length - 1]
  const low = Math.min(first, last)
  const high = Math.max(first, last)
  return high - low > 0 && tops.some(top => top > low + 1 && top < high - 1)
}

async function narrowScreens(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('name-privacy')
  const { league, spring } = world.ids
  const admin = await apiAs(ctx, world.accounts.admin)
  await admin(`/groups/league/${league}`, {
    method: 'PUT',
    body: { gameRules: { preset: 'ipride.A' } }
  })
  const season = await seasonOfBoth(admin, world)
  const rules = `/groups/division/${spring}/settings/game-rules`
  const seasonSettings = `/seasons/${season}/settings`

  // 2. A phone: a custom rule, its badge and Reset in frame.
  const phone = await rulesPage(ctx, 'admin', { width: 402, height: 874 })
  await phone.open(rules, 'Rule set')
  const closed = await phone.web!.web.evaluate(
    () => document.querySelectorAll('[aria-label^="Show "]').length
  )
  expect(closed, 'sections closed on open').equals(NAMES.length)
  // Opening a section grows it, and the headers below travel with it.
  const below = await sampled(
    phone,
    `[aria-label="Show ${NAMES[1]}"]`,
    async () => {
      await phone.expand(NAMES[0])
    }
  )
  expect(
    travelled(below),
    `Show ${NAMES[1]} travels: ${below.join(' ')}`
  ).equals(true)
  // Stepping a rule to Custom moves nothing above it: its stepper stays put
  // for the next tap.
  await phone.web!.web.evaluate(() => {
    document
      .querySelector('[aria-label="Increase Home run limit"]')!
      .scrollIntoView({ block: 'center' })
  })
  const stepper = await sampled(
    phone,
    '[aria-label="Increase Home run limit"]',
    async () => {
      await phone.tap('Increase Home run limit')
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
        const pills = await phone.web!.web.evaluate(() => ({
          hide: document.querySelectorAll('[aria-label^="Hide "]').length,
          show: document.querySelectorAll('[aria-label^="Show "]').length,
          reset: (() => {
            const node = document.querySelector(
              '[aria-label="Reset Home run limit"]'
            )
            return node == null ? 875 : node.getBoundingClientRect().bottom
          })()
        }))
        expect(pills.hide).equals(1)
        expect(pills.show).equals(NAMES.length - 1)
        expect(pills.reset).lessThanOrEqual(874)
      }
    },
    phone.m
  )

  // 3. The season's pair on a phone.
  await phone.open(seasonSettings, 'FALL VS SPRING')
  await ctx.checkpoint(
    'season-settings-phone',
    {
      expect: [
        { text: 'FALL VS SPRING' },
        { text: 'Home run limit' },
        { text: 'Run limit per half-inning' },
        { text: 'Exhibition' }
      ]
    },
    phone.m
  )

  // 4. 320 and 375 points: three screens each.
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
          await narrow.open(rules, 'Rule set')
          await narrow.expand(...NAMES)
          await expectPlaced(narrow.web!, true)
          await fits(narrow, SECTIONS)
          await narrow.tap('USA Softball')
          await narrow.shows('Discipline')
          await expectPlaced(narrow.web!, true)
          await fits(narrow, SECTIONS)
          await narrow.open(seasonSettings, 'FALL VS SPRING')
          await fits(narrow, ['GAMES BETWEEN DIVISIONS', 'FALL VS SPRING'])
        }
      },
      narrow.m
    )
  }
}

export default defineHarness({
  id: 'app-shell/settings/game-rules-narrow',
  title:
    'Game Rules and Season Settings fit a phone: controls beside or under their names, titles whole, rule meta inside its row',
  kind: 'e2e',
  covers: [
    'src/app/screens/GameRulesScreen.tsx',
    'src/app/screens/gameRulesDraft.ts',
    'src/app/screens/gameRuleRows.ts',
    'src/app/components/settings/SettingRuleMeta.tsx',
    'src/app/components/settings/GameRuleHeight.tsx',
    'src/app/components/settings/GameRuleTravel.tsx',
    'src/app/components/settings/gameRuleMotion.ts',
    'src/app/screens/DivisionPairsCard.tsx',
    'src/app/screens/GroupSettingsScreen.tsx',
    'src/app/screens/SeasonSettingsScreen.tsx',
    'src/app/screens/gameRulesWrites.ts'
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
