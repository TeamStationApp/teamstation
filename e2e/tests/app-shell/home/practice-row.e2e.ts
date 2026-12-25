import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  atHomeRow,
  HOME_ROW,
  labelled,
  PHONE,
  type PracticeWeb,
  signedInWeb,
  tested,
  WIDE
} from '../../../rigs/scoring/practiceGame'

/**
 * Practice Scoring is the last row of Home, laid out as the rows above it,
 * for someone who runs a league and for someone who is in nothing yet, on a
 * phone's width and a desktop's. Pressed, it opens setup.
 */

interface Box {
  left: number
  right: number
  top: number
  bottom: number
}

/** The box of what `css` names. */
async function boxOf(p: PracticeWeb, css: string): Promise<Box> {
  await p.see(css)
  return await p.web.evaluate(selector => {
    const { left, right, top, bottom } = document
      .querySelector(selector)!
      .getBoundingClientRect()
    return { left, right, top, bottom }
  }, css)
}

/** Where `words` start in what `css` names. */
async function textLeft(
  p: PracticeWeb,
  css: string,
  words: string
): Promise<number> {
  await p.see(css)
  return await p.web.evaluate(
    (selector, text) => {
      const leaf = Array.from(
        document.querySelector(selector)!.querySelectorAll('*')
      ).find(
        node =>
          node.children.length === 0 && String(node.textContent).trim() === text
      )
      if (leaf == null) throw new Error(`${text} is not in ${selector}`)
      const range = document.createRange()
      range.selectNodeContents(leaf)
      return range.getBoundingClientRect().left
    },
    css,
    words
  )
}

/** Scrolls Home to its end, and fails unless the practice row is what ends it. */
async function atTheEnd(p: PracticeWeb): Promise<void> {
  await atHomeRow(p)
  const below = await p.web.evaluate(selector => {
    const row = document.querySelector(selector)!
    const foot = row.getBoundingClientRect().bottom
    const page = row.closest('[data-testid="home-practice"]')!.parentElement!
    return Array.from(page.querySelectorAll('*'))
      .filter(node => node.children.length === 0 && node.checkVisibility())
      .filter(node => String(node.textContent).trim() !== '')
      .filter(node => node.getBoundingClientRect().top >= foot)
      .map(node => String(node.textContent))
  }, HOME_ROW)
  expect(below, 'what Home draws below the practice row').deep.equals([])
}

const near = (a: number, b: number, what: string): void => {
  expect(Math.abs(a - b), `${what}: ${a} and ${b}`).at.most(0.5)
}

async function opensSetup(p: PracticeWeb): Promise<void> {
  await p.press(HOME_ROW, 'Practice Scoring')
  await p.see(tested('practice-home'))
  await p.see(tested('practice-away'))
  expect(new URL(await p.web.url()).pathname).equals('/practice-scoring')
}

async function lastRow(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('league-pair')
  for (const [width, size] of [
    ['phone', PHONE],
    ['desktop', WIDE]
  ] as const) {
    const admin = await signedInWeb(ctx, 'leagueAdmin', size)
    const leagues = tested('home-leagues-rows')
    await atTheEnd(admin)
    const row = await boxOf(admin, HOME_ROW)
    const league = await boxOf(admin, leagues)
    near(row.left, league.left, `${width}: the cards' left edges`)
    near(row.right, league.right, `${width}: the cards' right edges`)
    near(
      await textLeft(admin, HOME_ROW, 'Practice Scoring'),
      await textLeft(admin, leagues, world.ids.leagueAName),
      `${width}: where the words start`
    )
    await admin.shot(`${width}-league`)
    await opensSetup(admin)
    await admin.shot(`${width}-setup`)
    await admin.session.close()

    const nobody = await signedInWeb(ctx, 'emptyHome', size)
    await atTheEnd(nobody)
    const cards = await Promise.all(
      ['League', 'Season', 'Team'].map(
        async kind => await boxOf(nobody, labelled(`Create ${kind}`))
      )
    )
    near(
      (await boxOf(nobody, HOME_ROW)).top -
        Math.max(...cards.map(card => card.bottom)),
      40,
      `${width}: the room under the creation cards`
    )
    await nobody.shot(`${width}-nothing-yet`)
    await opensSetup(nobody)
    await nobody.session.close()
  }
}

/** The spec's id, joined from its parts as `app-shell/home/cards` joins its own. */
const SPEC_ID = ['app-shell', 'home', 'practice-row'].join('/')

export default defineHarness({
  id: SPEC_ID,
  title: 'Practice Scoring is Home’s last row and opens setup',
  kind: 'e2e',
  covers: [
    'src/app/screens/HomeScreen.tsx',
    'src/app/practice/PracticeScoringDrawing.tsx',
    'src/app/practice/PracticeSetupScreen.tsx',
    'src/app/navigation/routes.ts'
  ],
  stack: 'isolated',
  fixtures: ['league-pair'],
  exclusive: false,
  surfaces: { 'web-chromium': { devices: [] } },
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
    'last-row': lastRow
  }
})
