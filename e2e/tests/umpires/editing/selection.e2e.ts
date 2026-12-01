import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import { BlockedError } from '../../../core/result'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { stackSql } from '../../../rigs/umpires/seed'
import { signedIn, WIDE } from '../../../rigs/umpires/session'
import { editingState } from '../../../rigs/umpires/setups'
import {
  checkedBoxes,
  contains,
  focus,
  tapCss
} from '../../../rigs/umpires/web'

/**
 * Manage Umpires' row selection on the web: each row's selector toggles on
 * a tap, Space toggles the focused one, and Shift+Enter selects the range
 * from the last row chosen. A held Shift or Command with a click, and a
 * touch drag down the selectors, are the same selection by pointer; neither
 * can be driven yet.
 */

const PEOPLE = ['Ada Lee', 'Billy Lee', 'Uma Lee']

async function openManage(
  ctx: HarnessContext
): Promise<{ world: FixtureManifest; web: WebSession }> {
  const world = await ctx.fixture('umpire-league')
  await editingState(stackSql(ctx), world)
  const web = await signedIn(ctx, world, 'ada', WIDE, {
    path: `/groups/league/${world.ids.league}/umpires`
  })
  await contains(web, 'Select rows')
  return { world, web }
}

const select = async (web: WebSession, name: string): Promise<void> => {
  await tapCss(web, `[aria-label="Select ${name}"]`)
}

export default defineHarness({
  id: 'umpires/editing/selection',
  title:
    'A league administrator selects umpire rows by tap, by keyboard and by range',
  kind: 'e2e',
  covers: [
    'src/app/umpires/LeagueUmpiresScreen.tsx',
    'src/app/umpires/UmpireSelector.tsx',
    'src/app/umpires/umpireSelection.ts'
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
  faults: [],
  manual: false,
  scenarios: {
    // The admin reads herself, her team's player (Billy) and her league's
    // umpire (Uma) in full: an administrator reads its umpires in full.
    'taps-and-keys': async ctx => {
      const { web } = await openManage(ctx)
      for (const name of PEOPLE) await select(web, name)
      expect(await checkedBoxes(web)).length(3)
      for (const name of PEOPLE) await select(web, name)
      expect(await checkedBoxes(web)).length(0)
      await focus(web, '[aria-label="Select Uma Lee"]')
      await web.m.pressKey({ key: 'space' })
      expect(await checkedBoxes(web)).deep.equals(['Select Uma Lee'])
      await web.m.pressKey({ key: 'space' })
      expect(await checkedBoxes(web)).length(0)
      await select(web, 'Ada Lee')
      await focus(web, '[aria-label="Select Uma Lee"]')
      await web.m.pressKey({ key: 'Shift+Enter' })
      await ctx.checkpoint(
        'range-by-keyboard',
        {
          expect: [{ text: '.*Select rows.*' }],
          readBack: async () => {
            expect(await checkedBoxes(web)).deep.equals(
              PEOPLE.map(name => `Select ${name}`)
            )
          }
        },
        web.m
      )
    },

    // Ada, then Shift on Uma: all three; Command (Control) on Billy: Ada and
    // Uma; Command on Ada: Uma; Shift on Billy: Ada and Billy.
    'pointer-modifiers': async () => {
      throw new BlockedError(
        'needs maestro-d tapOn with a held modifier on the browser (Shift, Meta or Control held through the click): the legacy clicks were puppeteer keyboard.down + page.click'
      )
    },

    // Touch drags from Ada's selector: two rows down selects all three; down
    // two and back one, Ada and Billy; part rows and upward drags; a drag
    // that never moves toggles Ada alone.
    'touch-drags': async () => {
      throw new BlockedError(
        'needs maestro-d dragPath with touch input on the browser: its browser dragPath moves the mouse, and the selector drags only for pointerType touch (the legacy drags were CDP Input.dispatchTouchEvent)'
      )
    }
  }
})
