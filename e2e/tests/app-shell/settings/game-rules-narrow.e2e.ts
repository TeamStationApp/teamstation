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
 * points a custom rule's badge and Reset are in frame and every section
 * starts open; at 320 and 375 points every pill and stepper sits beside or
 * under its name and inside its row, no section title is cut short, and no
 * rule's meta runs past its row.
 */

const SECTIONS = [
  'GAME LENGTH AND ENDING',
  'COUNT',
  'PITCHING EVENTS',
  'BASERUNNING',
  'FIELDERS AND SHORT-HANDED LINEUPS',
  'STATS'
]

/** What the spec checks on a screen beyond the shared helpers. */
async function fits(page: RulesPage, titles: string[]): Promise<void> {
  const web = page.web!
  const pills = await steppers(web)
  for (const one of pills) {
    expect(one.right, `${one.row} at the right`).equals(true)
    expect(one.placed, `${one.row} beside or under its name`).equals(true)
    expect(one.nameWidth, `${one.row}'s name`).greaterThanOrEqual(119.5)
  }
  const found = await web.page.evaluate((wanted: string[]) => {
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
  await phone.tap('Increase Home run limit')
  await phone.frame('game-rules-phone-after.png')
  await ctx.checkpoint(
    'game-rules-phone',
    {
      expect: [{ text: 'Custom' }, { text: 'Reset' }],
      readBack: async () => {
        expect(await phone.rule('homeRunLimit')).includes('Custom')
        const pills = await phone.web!.page.evaluate(() => ({
          hide: document.querySelectorAll('[aria-label^="Hide "]').length,
          show: document.querySelectorAll('[aria-label^="Show "]').length,
          reset: (() => {
            const node = document.querySelector(
              '[aria-label="Reset Home run limit"]'
            )
            return node == null ? 875 : node.getBoundingClientRect().bottom
          })()
        }))
        expect(pills.hide).equals(SECTIONS.length)
        expect(pills.show).equals(0)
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
          await expectPlaced(narrow.web!, true)
          await fits(narrow, SECTIONS)
          await narrow.choose('Rule set', 'USA Softball')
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
    'src/app/screens/DivisionPairsCard.tsx',
    'src/app/screens/GroupSettingsScreen.tsx',
    'src/app/screens/SeasonSettingsScreen.tsx'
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
