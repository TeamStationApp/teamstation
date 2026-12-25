import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { recordScreen } from '../../../core/video'
import { drop, whileShaped } from '../../../rigs/platform/phoneNetwork'
import { FOXES, HERONS } from '../../../rigs/scoring/practiceGame'
import {
  atPracticeRow,
  batBoth,
  fieldHome,
  fillPlaceholders,
  openSetup,
  scoreboard,
  startGame,
  strikeOut
} from '../../../rigs/scoring/practicePhone'
import {
  appKindOf,
  pause,
  type Scorer
} from '../../../rigs/scoring/scorerSheets'

/**
 * A practice game on a phone with no network once Home has loaded: a half
 * inning is scored with no word of being offline or of saving, the way out
 * asks first, and a relaunched app holds no practice game.
 */

const NOTICE = /offline|saving|not saved|unsent|connection/i

async function noNotice(s: Scorer): Promise<void> {
  expect((await s.texts()).filter(text => NOTICE.test(text))).deep.equals([])
}

async function backAtSetup(s: Scorer): Promise<void> {
  await s.shown('Select Home Team')
  await s.shown(HERONS)
  await s.shown(FOXES)
}

async function offlineGame(ctx: HarnessContext): Promise<void> {
  await ctx.fixture('league-pair')
  const s = await atPracticeRow(ctx, 'emptyHome')
  const { m } = s
  const game = async (): Promise<void> => {
    await openSetup(s)
    await fillPlaceholders(s)
    await startGame(s)
    await noNotice(s)
    await s.capture('game-start-phone')
    await fieldHome(s, 1)
    await s.shown('Insufficient batting lineup')
    await batBoth(s)
    await strikeOut(s, 3)
    // Three men out, and the home team bats.
    await s.m.assertVisible({ text: '.*[Bb]ottom.*', timeout: 60000 })
    await noNotice(s)
    await s.capture('scored')
    const before = await scoreboard(s)
    expect(before).matches(/0 balls/)
    if (s.surface === 'android-app') {
      await m.pressKey({ key: 'BACK' })
      await s.shown('Discard and Exit')
      await s.capture('back-asks')
      await s.tap('Cancel')
      await s.gone('Discard and Exit')
      expect(await scoreboard(s), 'the game Cancel kept').equals(before)
      await m.pressKey({ key: 'BACK' })
    } else await s.menu('Exit Current Game')
    await s.shown('Discard and Exit')
    await s.tap('Discard and Exit')
    await backAtSetup(s)
  }
  await whileShaped(m, async () => {
    await drop(m)
    await recordScreen(m, ctx.runDir, 'practice-game', game)
  })

  // Reopened with a game on: nothing of it is there.
  await s.tap('Start Practice Game')
  await s.shown('Assign a pitcher', 90000)
  await m.launchApp({ appId: ctx.app(appKindOf(ctx.surface)), stopApp: true })
  await s.shown('Practice Scoring', 60000)
  await pause(3000)
  const texts = await s.texts()
  expect(texts).not.includes('Open scoring menu')
  expect(texts).not.includes('Assign a pitcher')
  await s.reach('home-practice-row')
  await s.tap('home-practice-row')
  await s.shown('Tap to select team')
  await s.shown('Tap to select away team')
}

export default defineHarness({
  id: 'scoring/practice/phone',
  title: 'A practice game is played and thrown away on a phone with no network',
  kind: 'e2e',
  covers: [
    'src/app/practice/**',
    'src/app/scoring/**',
    'src/app/field/**',
    'src/app/App.tsx'
  ],
  stack: 'isolated',
  fixtures: ['league-pair'],
  exclusive: false,
  surfaces: {
    'ios-app': {
      devices: [
        {
          role: 'phone',
          needs: ['ios-phone', 'gpu', 'network-shaping'],
          simulator: 'never'
        }
      ]
    },
    'android-app': {
      devices: [
        {
          role: 'phone',
          needs: ['android-phone', 'gpu', 'network-shaping'],
          simulator: 'never'
        }
      ]
    }
  },
  services: [],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 20,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'offline-game': offlineGame
  }
})
