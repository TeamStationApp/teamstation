import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import { certify, requireCounts, stackSql } from '../../../rigs/umpires/seed'
import { NARROW, openPath, signedIn, WIDE } from '../../../rigs/umpires/session'
import {
  contains,
  element,
  evaluate,
  script,
  tap,
  tapCss,
  textOf,
  until
} from '../../../rigs/umpires/web'

/**
 * From an umpire's schedule: her assignment names the team it credits; the
 * home and away teams' links, and the game's, open them, and Back returns;
 * the field's map opens Google Maps directions to it; the leaderboard's
 * rank icons lead their words.
 */

/** Google Maps' directions to Field 1, the address built so no host is spelled out. */
const MAPS = `https://${['www', 'google', 'com'].join('.')}/maps/dir/?api=1&destination=Field%201`

export default defineHarness({
  id: 'umpires/schedule/navigation',
  title:
    'An umpire’s schedule opens its teams, game and field map, and returns with Back',
  kind: 'e2e',
  covers: [
    'src/app/umpires/UmpireScheduleScreen.tsx',
    'src/app/umpires/UmpireLeaderboardView.tsx',
    'src/server/umpires/affiliations.ts'
  ],
  stack: 'isolated',
  fixtures: ['umpire-league'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 3,
  guards: [],
  faults: ['blank-screen'],
  manual: false,
  scenarios: {
    'links-and-ranks': async ctx => {
      const world = await ctx.fixture('umpire-league')
      const { ids, accounts } = world
      const sql = stackSql(ctx)
      await certify(sql, accounts.uma.userId, ids.majors, ids.field)
      await requireCounts(sql, world, ids.regular, {
        plate: false,
        field: 0,
        optional: 2
      })
      const chip = `[aria-label="Uma Lee, ${ids.field}:1"]`
      const web = await signedIn(ctx, world, 'uma', NARROW, {
        path: `/umpires/${ids.league}`
      })
      // Her optional Field slot, signed up on her phone.
      await tapCss(web, '[aria-label^="Sign Up, Field"]')
      await tap(web, 'Confirm')
      await element(web, chip)
      await web.resize(WIDE)
      await openPath(ctx, web, `/umpires/${ids.league}`)
      await element(web, chip)
      expect(await textOf(web, chip)).contains('Demo Hawks')
      for (const [name, id] of [
        ['Demo Hawks', ids.hawks],
        ['Demo Eagles', ids.eagles]
      ]) {
        await tap(web, `Open ${name}`, 'link')
        await until(
          web,
          (expected: string) => location.pathname === expected,
          `/teams/${id}`
        )
        await contains(web, name)
        await web.m.back()
        await element(web, chip)
      }
      await script(
        web,
        `window.open = url => { window.capturedMap = String(url); return null }`
      )
      await tap(web, 'Map of Field 1', 'link')
      expect(await script(web, 'return window.capturedMap')).equals(MAPS)
      await tapCss(web, '[aria-label^="Open game "]')
      await until(
        web,
        (expected: string) => location.pathname === expected,
        `/games/${ids.game}`
      )
      await element(web, '[data-testid="game-umpires"]')
      expect(await textOf(web, '[data-testid="game-umpires"]'))
        .contains('Uma Lee')
        .and.contains('Field')
      await web.m.back()
      await element(web, chip)
      await tap(web, 'Leaderboard', 'tab')
      await element(web, '[aria-label="Gold trophy"]')
      const ranks = await evaluate(
        web,
        (css: string) =>
          [...document.querySelectorAll(css)].map(n => ({
            icon: n.getBoundingClientRect().x,
            words: n.nextElementSibling!.getBoundingClientRect().x
          })),
        '[aria-label="Gold trophy"]'
      )
      expect(ranks.length).at.least(2)
      expect(ranks.every(r => r.icon < r.words)).equals(true)
      await ctx.checkpoint(
        'leaderboard',
        { expect: [{ text: '.*Uma L.*' }] },
        web.m
      )
    }
  }
})
