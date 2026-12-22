import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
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
  evaluate,
  focus,
  tapCss,
  until
} from '../../../rigs/umpires/web'

/**
 * Manage Umpires' row selection on the web: each row's selector toggles on
 * a tap, Space toggles the focused one, and Shift+Enter selects the range
 * from the last row chosen. A held Shift or Command with a click, and a
 * touch drag down the selectors, are the same selection by pointer, held
 * through maestro-d's browser keyDown/keyUp and pointerDown/Move/Up (3.4.7).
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

/**
 * Waits until the rows checked are `names`, in the list's order, and says
 * which are checked, and `detail`, when they never are.
 */
async function selected(
  web: WebSession,
  names: string[],
  detail = ''
): Promise<void> {
  const wanted = names.map(name => `Select ${name}`)
  try {
    await until(
      web,
      (want: string) =>
        [...document.querySelectorAll('[role="checkbox"][aria-checked="true"]')]
          .map(n => String(n.getAttribute('aria-label')))
          .join('|') === want,
      wanted.join('|')
    )
  } catch {
    expect(await checkedBoxes(web), detail).deep.equals(wanted)
  }
}

/** The platform's add-to-selection key, as the legacy module chose it. */
const COMMAND = process.platform === 'darwin' ? 'meta' : 'ctrl'

/** Taps `name`'s selector with `key` held down through the click. */
async function tapHolding(
  web: WebSession,
  name: string,
  key: string
): Promise<void> {
  await web.m.keyDown({ key })
  try {
    await select(web, name)
  } finally {
    await web.m.keyUp({ key })
  }
}

/** The selectors' boxes, in the list's order: Ada, Billy, Uma. */
async function selectors(
  web: WebSession
): Promise<Array<{ x: number; y: number; width: number; height: number }>> {
  return await evaluate(web, () =>
    [...document.querySelectorAll('[data-testid^="umpire-select-drag-"]')].map(
      n => {
        const r = n.getBoundingClientRect()
        return { x: r.x, y: r.y, width: r.width, height: r.height }
      }
    )
  )
}

/**
 * A touch drag on the selectors, as the legacy module's CDP touches were:
 * pressed `from` rows below the middle of Ada's selector, moved to each of
 * `offsets` rows from there, and lifted. The app counts rows from the
 * touched selector's own top, a row its height; the list moves down once
 * changes are staged, so the selectors are measured at each drag. Returns
 * where it started and the selectors, for a failed check to say.
 */
async function drag(
  web: WebSession,
  offsets: number[],
  from = 0
): Promise<string> {
  const boxes = await selectors(web)
  const [ada, billy] = boxes
  const row = billy.y - ada.y
  const start = {
    x: Math.round(ada.x + ada.width / 2),
    y: Math.round(ada.y + ada.height / 2 + row * from)
  }
  await web.m.pointerDown({ ...start, pointerType: 'touch' })
  try {
    for (const rows of offsets)
      await web.m.pointerMove({
        x: start.x,
        y: start.y + Math.round(row * rows),
        pointerType: 'touch'
      })
  } finally {
    await web.m.pointerUp({ pointerType: 'touch' })
  }
  return JSON.stringify({
    start,
    selectors: boxes.map(r => [Math.round(r.y), Math.round(r.height)])
  })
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
    'pointer-modifiers': async ctx => {
      const { web } = await openManage(ctx)
      await select(web, 'Ada Lee')
      await selected(web, ['Ada Lee'])
      await tapHolding(web, 'Uma Lee', 'shift')
      await selected(web, PEOPLE)
      await tapHolding(web, 'Billy Lee', COMMAND)
      await selected(web, ['Ada Lee', 'Uma Lee'])
      await tapHolding(web, 'Ada Lee', COMMAND)
      await selected(web, ['Uma Lee'])
      await tapHolding(web, 'Billy Lee', 'shift')
      await ctx.checkpoint(
        'range-by-shift-click',
        {
          expect: [{ text: '.*Select rows.*' }],
          readBack: async () => {
            await selected(web, ['Ada Lee', 'Billy Lee'])
          }
        },
        web.m
      )
    },

    // Touch drags from Ada's selector: two rows down selects all three; down
    // two and back one, Ada and Billy; part rows and upward drags; a drag
    // that never moves toggles Ada alone.
    'touch-drags': async ctx => {
      const { web } = await openManage(ctx)
      const clear = async (...names: string[]): Promise<void> => {
        for (const name of names) await select(web, name)
        await selected(web, [])
      }
      let layout = await drag(web, [2])
      await selected(web, PEOPLE, layout)
      await select(web, 'Billy Lee')
      await selected(web, ['Ada Lee', 'Uma Lee'])
      await clear('Ada Lee', 'Uma Lee')
      layout = await drag(web, [2, 1])
      await selected(web, ['Ada Lee', 'Billy Lee'], layout)
      await clear('Ada Lee', 'Billy Lee')
      // From near the top of Ada's row, down past Billy's into Uma's.
      layout = await drag(web, [113 / 80], 23 / 80)
      await selected(web, PEOPLE, layout)
      await clear(...PEOPLE)
      // From low in Billy's row, back up into Ada's.
      layout = await drag(web, [-113 / 80], 136 / 80)
      await selected(web, PEOPLE, layout)
      await clear(...PEOPLE)
      // A touch that never moves toggles the row it touched, and only once.
      layout = await drag(web, [])
      await ctx.checkpoint(
        'touch-without-a-move',
        {
          expect: [{ text: '.*Select rows.*' }],
          readBack: async () => {
            await selected(web, ['Ada Lee'], layout)
          }
        },
        web.m
      )
    }
  }
})
