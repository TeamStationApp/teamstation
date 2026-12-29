import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import { eventually } from '../../../core/readback'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  clearSignInLimits,
  measurePills,
  measureRow,
  originOf,
  PHONE,
  waitForPath,
  waitForText,
  windowAs
} from '../../../rigs/app-shell/gameHero'
import {
  heroLabels,
  heroRowProblems,
  pillFitProblems,
  rectOf,
  shownActionProblems,
  shownActions,
  SWEEP_WIDTHS,
  type TreeNode,
  WEB_DEVICE
} from '../../../rigs/app-shell/gameHeroLogic'
import { openInSafari } from '../../../rigs/mobileWeb'

/**
 * The hero's actions on the real game page, one account per role: which
 * actions each person is offered, that each is a quarter of the row (half,
 * two to a line, where four cannot fit) whoever holds it, that fewer sit as
 * a centred group, that its whole label fits inside its pill, and where
 * each one goes. In a phone-sized browser window, and in Safari on an
 * iPhone, where what is read is the page's accessibility hierarchy.
 */

/** What one person sees of the hero's actions, and what is wrong with it. */
interface Reading {
  labels: string[]
  /** The first action's width. */
  width: number | undefined
  problems: (labels: string[], width?: number) => string[]
}

/** The game page as one person, on this run's surface. */
interface HeroPage {
  m: any
  read: () => Promise<Reading>
  close: () => Promise<void>
}

const safari = (ctx: HarnessContext): boolean =>
  ctx.surface === 'web-safari-ios'

/** The actions `role` is offered on the web, from what the world gave them. */
function wanted(world: FixtureManifest, role: string): string[] {
  return heroLabels(world.ids[`${role}Roles`].split(','), WEB_DEVICE)
}

/**
 * Signs `role` in and opens the scheduled game: a phone-sized window of its
 * own on the desktop browser, or the phone's Safari (`phone`), signed out
 * of whoever had it.
 */
async function openAs(
  ctx: HarnessContext,
  world: FixtureManifest,
  role: string,
  phone: any
): Promise<HeroPage> {
  const origin = originOf(ctx)
  const game = `${origin}/games/${world.ids.scheduledGame}`
  if (phone != null) {
    await clearSignInLimits(ctx)
    // Afresh: a page opened by link can lose every tap on it (`openInSafari`).
    await openInSafari(phone, `${origin}/sign-in`)
    await ctx.signIn(role, phone)
    await phone.openLink({ link: game, browser: true })
    await phone.assertVisible({ text: 'Box score', timeout: 20000 })
    return {
      m: phone,
      read: async () => {
        const tree = (await phone.hierarchy()) as TreeNode
        const actions = shownActions(tree)
        const screen = rectOf(tree)?.width ?? Number.MAX_SAFE_INTEGER
        return {
          labels: actions.map(action => action.label),
          width: actions[0]?.rect.width,
          problems: (labels, width) =>
            shownActionProblems(actions, labels, screen, width)
        }
      },
      close: async () => {}
    }
  }
  const session = await windowAs(ctx, role, PHONE)
  await session.m.openLink({ link: game })
  await session.m.assertVisible({ text: 'Box score', timeout: 20000 })
  return {
    m: session.m,
    read: async () => {
      const row = await measureRow(session)
      return {
        labels: row?.buttons.map(button => button.label) ?? [],
        width: row?.buttons[0]?.width,
        problems: (labels, width) => {
          if (row == null)
            return labels.length === 0 ? [] : ['the hero has no actions']
          return [
            ...heroRowProblems(row, labels),
            ...(width == null
              ? []
              : row.buttons
                  .filter(button => Math.abs(button.width - width) >= 1)
                  .map(
                    button =>
                      `${button.label} is ${button.width} wide, not ${width}`
                  ))
          ]
        }
      }
    },
    close: session.close
  }
}

/**
 * The reading once its actions are `labels` and in place, or the last one
 * when they never are: the checkpoint names what is wrong with it.
 */
async function settled(page: HeroPage, labels: string[]): Promise<Reading> {
  let reading = await page.read()
  await eventually(async () => {
    reading = await page.read()
    expect(reading.problems(labels)).deep.equals([])
  }).catch(() => undefined)
  return reading
}

/** The phone's Safari on a phone surface; nothing on the desktop browser. */
async function phoneOf(ctx: HarnessContext): Promise<any> {
  if (!safari(ctx)) return undefined
  return await ctx.mobileBrowser('browser', `${originOf(ctx)}/sign-in`)
}

/** Reads `role`'s hero, states it, and returns the reading. */
async function check(
  ctx: HarnessContext,
  world: FixtureManifest,
  role: string,
  phone: any,
  then?: (page: HeroPage, reading: Reading) => Promise<void>
): Promise<Reading> {
  const labels = wanted(world, role)
  const page = await openAs(ctx, world, role, phone)
  try {
    const reading = await settled(page, labels)
    await ctx.checkpoint(`${role}-actions`, {
      // Nobody offered an action has no action row at all. The page's
      // own words are no guide: its attendance lists the team's coach as
      // "Coach", whoever reads it.
      expect:
        labels.length === 0
          ? [{ id: 'game-hero-actions', absent: true }]
          : labels.map(label => ({ text: `^${label}$` })),
      readBack: async () => {
        expect(reading.problems(labels)).deep.equals([])
      }
    })
    await then?.(page, reading)
    return reading
  } finally {
    await page.close()
  }
}

/** Where each single action goes, once tapped. */
async function follow(
  ctx: HarnessContext,
  page: HeroPage,
  label: string
): Promise<void> {
  await page.m.tapOn({ text: `^${label}$` })
  if (label === 'Score') {
    await page.m.assertVisible({ text: 'Full game scoring', timeout: 20000 })
    await ctx.checkpoint('score-tapped', {
      expect: [{ text: 'Full game scoring' }]
    })
    return
  }
  // Coach opens Coach Game on the one team the coach coaches.
  await page.m.assertVisible({ text: 'Roster', timeout: 20000 })
  await ctx.checkpoint('coach-tapped', {
    expect: [{ text: 'Roster' }]
  })
}

export default defineHarness({
  id: 'app-shell/game-hero/actions',
  title:
    'Each hero role gets its actions in equal slots with whole labels, at every phone width, and each goes where it says',
  kind: 'e2e',
  covers: [
    'src/app/screens/GameScreen.tsx',
    'src/app/screens/gameTabs.ts',
    'src/server/routes/teams.ts',
    'src/server/access.ts'
  ],
  stack: 'isolated',
  fixtures: ['game-hero'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [] },
    'web-safari-ios': {
      devices: [{ role: 'browser', needs: ['ios-phone'], simulator: 'allowed' }]
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 8,
  guards: [],
  faults: [
    'api-500',
    'api-hang',
    'api-garbage',
    'wrong-data',
    'hidden-element',
    'blank-screen'
  ],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'all-actions': async ctx => {
      const world = await ctx.fixture('game-hero')
      await check(ctx, world, 'all', await phoneOf(ctx))
    },
    'no-actions': async ctx => {
      const world = await ctx.fixture('game-hero')
      const phone = await phoneOf(ctx)
      // An administrator is offered nothing, and nor is a plain member.
      for (const role of ['admin', 'member']) {
        expect(wanted(world, role)).deep.equals([])
        await check(ctx, world, role, phone)
      }
    },
    'single-role': async ctx => {
      const world = await ctx.fixture('game-hero')
      const phone = await phoneOf(ctx)
      const all = await check(ctx, world, 'all', phone)
      // A songkeeper's DJ and a videographer's Record are the apps': the
      // web is offered neither, so those two see no actions here.
      for (const role of ['scorer', 'coach', 'songkeeper', 'videographer']) {
        await check(ctx, world, role, phone, async (hero, reading) => {
          const labels = wanted(world, role)
          if (labels.length !== 1) return
          // One action is the width it has among all of them, centred.
          expect(reading.problems(labels, all.width)).deep.equals([])
          await follow(ctx, hero, labels[0])
        })
      }
    },
    widths: async ctx => {
      const world = await ctx.fixture('game-hero')
      const labels = wanted(world, 'all')
      if (safari(ctx)) {
        // A phone has the one width it has.
        await check(ctx, world, 'all', await phoneOf(ctx))
        return
      }
      const session = await windowAs(ctx, 'all', PHONE)
      try {
        await session.m.openLink({
          link: `${originOf(ctx)}/games/${world.ids.scheduledGame}`
        })
        await session.m.assertVisible({ text: '^Score$', timeout: 20000 })
        await session.web.evaluate(async () => {
          await document.fonts.ready
        })
        for (const width of SWEEP_WIDTHS) {
          await session.resize({ width, height: PHONE.size.height })
          let problems: string[] = []
          await eventually(async () => {
            const { innerWidth, pills } = await measurePills(session, labels)
            const row = await measureRow(session)
            problems = [
              ...(innerWidth === width
                ? []
                : [`the window is ${innerWidth}, not ${width}`]),
              ...pillFitProblems(innerWidth, pills, labels),
              ...(row == null
                ? ['the hero has no actions']
                : heroRowProblems(row, labels))
            ]
            expect(problems).deep.equals([])
          }).catch(() => undefined)
          await ctx.checkpoint(`actions-${width}`, {
            expect: labels.map(label => ({ text: `^${label}$` })),
            readBack: async () => {
              expect(problems).deep.equals([])
            }
          })
        }
        await session.m.tapOn({ text: '^Coach$' })
        await session.m.assertVisible({ text: 'Roster', timeout: 20000 })
        await waitForPath(
          session,
          path => path.includes(`/games/${world.ids.scheduledGame}/coach/`),
          'Coach Game'
        )
        await session.m.evalBrowserScript({
          script: 'history.back(); return true'
        })
        await session.m.tapOn({ text: '^Score$', timeout: 20000 })
        await waitForText(session, 'Full game scoring')
        await ctx.checkpoint('score-after-sweep', {
          expect: [{ text: 'Full game scoring' }]
        })
      } finally {
        await session.close()
      }
    }
  }
})
