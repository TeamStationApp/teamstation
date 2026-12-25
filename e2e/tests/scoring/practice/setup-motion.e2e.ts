import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { recordScreen } from '../../../core/video'
import {
  atHomeRow,
  FOXES,
  HERONS,
  HOME_ROW,
  labelled,
  PHONE,
  signedInWeb,
  START,
  tested
} from '../../../rigs/scoring/practiceGame'
import { atPracticeRow, openSetup } from '../../../rigs/scoring/practicePhone'
import { pause } from '../../../rigs/scoring/scorerSheets'

/**
 * Practice Scoring's setup screen and its team search, moving from state to
 * state: the rows fill, the placeholder row mutes, Start turns on, the
 * search rises and falls, and its cards leave and return as it is typed in.
 * In a browser every frame is sampled; on an iPhone the screen is filmed.
 */

const SEARCH = 'practice-team-search'
const FIELD = tested('Practice team search')

async function sampled(
  ctx: HarnessContext,
  world: FixtureManifest
): Promise<void> {
  const { cometsName, hiddenName } = world.ids
  const p = await signedInWeb(ctx, 'reader', PHONE)
  await atHomeRow(p)
  await p.press(HOME_ROW, 'Practice Scoring')
  await p.see(tested('practice-home'))
  await p.eases(
    'search-opens',
    async () => {
      await p.press(`${tested('practice-home')} [role="button"]`)
      await p.see(labelled(cometsName))
    },
    [
      { name: SEARCH, how: 'in' },
      { name: cometsName, how: 'in' }
    ]
  )
  await p.press(FIELD)
  await p.eases(
    'some-rows-leave',
    async () => {
      await p.m.inputText({ text: 'Stars' })
      await p.gone(labelled(cometsName))
    },
    [
      { name: cometsName, how: 'out' },
      { name: hiddenName, how: 'moves' }
    ]
  )
  await p.eases(
    'no-match',
    async () => {
      await p.m.inputText({ text: 'zz' })
      await p.reads('No teams match')
    },
    [
      { name: hiddenName, how: 'out' },
      { name: /^No teams match/, how: 'in' }
    ]
  )
  await p.eases(
    'rows-return',
    async () => {
      await p.m.eraseText({ characters: 20 })
      await p.see(labelled(hiddenName))
    },
    [
      { name: /^No teams match/, how: 'out' },
      { name: hiddenName, how: 'in' }
    ]
  )
  await p.eases(
    'search-closes',
    async () => {
      await p.m.tapOn({ text: '^Cancel$', timeout: 15000 })
      await p.gone(tested(SEARCH))
    },
    [{ name: SEARCH, how: 'out' }]
  )
  await p.press(`${tested('practice-home')} [role="button"]`)
  await p.see(labelled(cometsName))
  await p.eases(
    'team-picked',
    async () => {
      await p.press(labelled(cometsName))
      await p.gone(tested(SEARCH))
    },
    [
      { name: SEARCH, how: 'out' },
      { name: 'practice-away', how: 'moves' }
    ]
  )
  await p.eases(
    'placeholder-fills-the-other',
    async () => {
      await p.press(`${tested('practice-placeholders')} [role="button"]`)
      await p.reads(FOXES)
    },
    [
      { name: FOXES, how: 'in' },
      { name: 'Tap to select away team', how: 'out' },
      { name: START, how: 'in' }
    ]
  )
  const rows = await p.web.evaluate(() => document.body.innerText)
  expect(rows, 'the team that was picked').includes(cometsName)
  expect(rows, 'a placeholder in its place').not.includes(HERONS)
  await p.shot('setup-real-and-placeholder')
}

async function filmed(
  ctx: HarnessContext,
  world: FixtureManifest
): Promise<void> {
  const { cometsName, hiddenName } = world.ids
  const s = await atPracticeRow(ctx, 'reader')
  await openSetup(s)
  await s.capture('setup-empty')
  const steps = async (): Promise<void> => {
    await s.tap('Tap to select team')
    await s.shown(cometsName)
    await pause(1500)
    await s.tap('Practice team search')
    await s.m.inputText({ text: 'Stars' })
    await s.gone(cometsName)
    await pause(1500)
    await s.m.inputText({ text: 'zz' })
    await s.shown('No teams match')
    await pause(1500)
    await s.m.eraseText({ characters: 20 })
    await s.shown(hiddenName)
    await pause(1500)
    await s.tap('Cancel')
    await s.shown('Tap to select away team')
    await pause(1500)
    await s.tap('Tap to select team')
    await s.shown(cometsName)
    await pause(1500)
    await s.tap(cometsName)
    await s.shown('Tap to select away team')
    await pause(1500)
    await s.tap('Use placeholder teams')
    await s.shown(FOXES)
    await pause(1500)
  }
  await recordScreen(s.m, ctx.runDir, 'setup-motion', steps)
  await s.shown(FOXES)
  expect(
    (await s.texts()).filter(text => text.includes(HERONS)),
    'a placeholder in the picked team’s place'
  ).deep.equals([])
}

export default defineHarness({
  id: 'scoring/practice/setup-motion',
  title: 'Practice Scoring’s setup and its team search change without a snap',
  kind: 'e2e',
  covers: [
    'src/app/practice/PracticeSetupScreen.tsx',
    'src/app/practice/PracticeTeamScene.tsx'
  ],
  stack: 'isolated',
  fixtures: ['home-cards'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [] },
    'ios-app': {
      devices: [
        { role: 'phone', needs: ['ios-phone', 'gpu'], simulator: 'never' }
      ]
    }
  },
  services: [],
  apps: ['teamstation-ios'],
  secrets: [],
  costUsd: 0,
  minutes: 8,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'rows-and-scene': async ctx => {
      const world = await ctx.fixture('home-cards')
      await (ctx.surface === 'ios-app' ? filmed : sampled)(ctx, world)
    }
  }
})
