import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { webEdgeSteps } from '../../../rigs/league/edgeDrag'
import {
  divisionPriority,
  requirements,
  schedule
} from '../../../rigs/umpires/api'
import { divisionList, seedDivisions } from '../../../rigs/umpires/divisionEdge'
import { type StateChanges, stateChanges } from '../../../rigs/umpires/motion'
import {
  addFallMinors,
  insert,
  newId,
  stackSql
} from '../../../rigs/umpires/seed'
import {
  moved,
  NARROW,
  openPath,
  signedIn,
  WIDE
} from '../../../rigs/umpires/session'
import { evaluate, focus, tapCss, until } from '../../../rigs/umpires/web'

/**
 * The league's division order (#348) on the requirements screen: Sort at the
 * division list's upper right, a reorder mode with grips, a red Cancel and a
 * Save, a drag that Cancel undoes and Save keeps (stored as 1, 2, 3), the
 * schedule's Division 1→9 and 9→1 sorts following it, and the same order made
 * from the keyboard. `drag-cancel-motion` takes the steps of `drag-cancel` with
 * Sort and Cancel in `checkMotion`, and once more under Reduce Motion. At phone
 * width with touch, on sixteen divisions (E10): a swipe on a division scrolls
 * the page, a long press or the grip lifts it, the page holds still under it,
 * and scrolls slowly at its top and bottom edges.
 */

const READ_ORDER = ['Demo Regular', 'Fall Minors', 'Spring Majors']
const MOVED = ['Fall Minors', 'Demo Regular', 'Spring Majors']
const KEYED = ['Fall Minors', 'Spring Majors', 'Demo Regular']

interface Opened {
  world: FixtureManifest
  web: WebSession
  divisions: string[]
  /** Fall Minors' games. */
  fallGames: string[]
  requirementsPage: string
}

/**
 * Demo League with three current divisions: Demo Regular, Fall Minors (a
 * requirement and two games) and Spring Majors (no games), its
 * requirements open.
 */
async function openOrder(ctx: HarnessContext): Promise<Opened> {
  const world = await ctx.fixture('umpire-league')
  const sql = stackSql(ctx)
  const { fall, games } = await addFallMinors(sql, world, 2)
  const spring = newId('sea')
  await insert(sql, 'divisions', {
    id: spring,
    league_id: world.ids.league,
    name: 'Spring Majors',
    year: Number(moved(world, '2027')),
    starts_on: moved(world, '2027-03-02'),
    ends_on: moved(world, '2027-06-30'),
    timezone: 'America/Los_Angeles'
  })
  const requirementsPage = `/groups/league/${world.ids.league}/umpire-requirements`
  const web = await signedIn(ctx, world, 'ada', WIDE, {
    clock: false,
    path: requirementsPage
  })
  return {
    world,
    web,
    divisions: [world.ids.regular, fall, spring],
    fallGames: games,
    requirementsPage
  }
}

/**
 * The division list's names, top to bottom, as drawn once the rows are at
 * rest. A keyboard drop lays the new order out at once and then slides the
 * rows it passed from their old places (`RosterDrag`), so a row read while
 * it slides is not yet where it rests and may still sit above the row it
 * passed: read only once every row's box has stayed the same for five
 * frames running.
 */
async function divisionNames(web: WebSession): Promise<string[]> {
  return await evaluate(web, async () => {
    const rows = (): HTMLElement[] =>
      Array.from(
        document.querySelectorAll<HTMLElement>(
          '[data-testid^="division-requirements-"]'
        )
      )
    const tops = (): string =>
      rows()
        .map(row => row.getBoundingClientRect().top)
        .join(';')
    const frame = async (): Promise<void> => {
      await new Promise(resolve => requestAnimationFrame(resolve))
    }
    const deadline = Date.now() + 5000
    let last = tops()
    let alike = 0
    while (alike < 5 && Date.now() < deadline) {
      await frame()
      const now = tops()
      alike = now === last ? alike + 1 : 0
      last = now
    }
    return rows()
      .sort(
        (a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top
      )
      .map(n => (n.parentElement!.firstElementChild as HTMLElement).innerText)
  })
}

async function priorities(
  opened: Opened
): Promise<Array<[string, number | null]>> {
  return (await requirements(opened.web, opened.world.ids.league))
    .filter(s => opened.divisions.includes(s.id))
    .map(s => [s.name, s.priority ?? null])
}

const sortTap = async (web: WebSession): Promise<void> => {
  await tapCss(web, '[data-testid="division-priority-sort"]')
}

async function reorderMode(web: WebSession, divisions = 3): Promise<void> {
  await sortTap(web)
  await until(
    web,
    (count: number) =>
      document.querySelectorAll('[data-roster-grip]').length === count,
    divisions
  )
  // Each grip slides in from no width once the rows can be dragged: press
  // one only where it has come to rest, its box the same for a few frames.
  await evaluate(web, async () => {
    // The grip's own box, and the width of the slot it slides in with.
    const grips = (): Element[] => [
      ...document.querySelectorAll('[data-roster-grip]')
    ]
    const slot = (grip: Element): number =>
      grip.parentElement === null
        ? 0
        : grip.parentElement.getBoundingClientRect().width
    const boxes = (): string =>
      grips()
        .map(grip => {
          const box = grip.getBoundingClientRect()
          return [box.x, box.y, box.width, box.height, slot(grip)].join(',')
        })
        .join(';')
    const open = (): boolean => grips().every(grip => slot(grip) > 10)
    const frame = async (): Promise<void> => {
      await new Promise(resolve => requestAnimationFrame(resolve))
    }
    const deadline = Date.now() + 5000
    let last = boxes()
    let alike = 0
    while ((alike < 5 || !open()) && Date.now() < deadline) {
      await frame()
      const now = boxes()
      alike = now === last ? alike + 1 : 0
      last = now
    }
  })
}

async function readMode(web: WebSession): Promise<void> {
  await until(
    web,
    () => document.querySelectorAll('[data-roster-grip]').length === 0
  )
}

/**
 * Sort and then Cancel, each one of `changes`: Sort grows the grips in,
 * collapses the checkboxes and grows Save in; Cancel slides the grips out
 * with the rows back, collapses Save, grows the checkboxes back and fades the
 * label from Cancel to Sort. Under `checkMotion` its strip is the proof
 * (`umpire-requirements-sort-strip.png`).
 */
async function sortAndCancel(
  web: WebSession,
  changes: StateChanges,
  between: () => Promise<void>
): Promise<void> {
  // Sort and Cancel are one button with no fill or edge, held at its right:
  // its unseen box is as wide as its words, which are checked by themselves.
  // Sorting names each row's drag wrapper ("Reorder …") around the row it
  // already drew, a label arriving and not a box popping in, and Cancel takes
  // the names away again.
  const ignore = [/^Reorder /, /^division-priority-sort$/]
  await changes.change(
    // Named apart from Cancel's report, `umpire-requirements-sort`, by more
    // than its case: a Mac's disk would hold the two as one file.
    'umpire requirements Sort grows the grips in',
    async () => {
      await reorderMode(web)
    },
    ignore
  )
  await between()
  await changes.change(
    'umpire-requirements-sort',
    async () => {
      await sortTap(web)
      await readMode(web)
    },
    ignore
  )
}

/** Fall Minors, by its grip, onto the top edge of the first row. */
async function dragFallToTop(web: WebSession): Promise<void> {
  const points = await evaluate(web, () => {
    const grip = document
      .querySelector('[aria-label="Drag Fall Minors"]')!
      .closest('[data-roster-grip]')!
      .getBoundingClientRect()
    const first = document
      .querySelector('[data-roster-target="division-0"]')!
      .getBoundingClientRect()
    return {
      from: [grip.x + grip.width / 2, grip.y + grip.height / 2],
      to: [first.x + first.width / 2, first.y + 3]
    }
  })
  await web.m.dragAndDrop({
    from: { point: points.from.map(Math.round).join(',') },
    to: { point: points.to.map(Math.round).join(',') },
    holdDuration: 200,
    duration: 1000
  })
  await until(
    web,
    () => document.querySelector('[data-testid="Roster dragged card"]') === null
  )
}

/**
 * Saves the order, and waits for its PUT to answer 200 and the list to
 * settle. Only the save asks for that address, and the page's own resource
 * timings say what it was answered.
 */
async function saveOrder(web: WebSession): Promise<void> {
  await evaluate(web, () => {
    // Emptied, so the save's entry is the only one and always has room.
    performance.clearResourceTimings()
  })
  await tapCss(web, '[data-testid="division-priority-save"]')
  const answered = await web.web.waitFor(
    () => {
      const saves = performance
        .getEntriesByType('resource')
        .filter(entry => entry.name.endsWith('/umpire-division-priority'))
      return saves.length === 0
        ? null
        : saves.map(
            entry => (entry as PerformanceResourceTiming).responseStatus
          )
    },
    { timeout: 30000 }
  )
  expect(answered).deep.equals([200])
  await readMode(web)
}

/**
 * 3: a drag, then Cancel: the order read is back, nothing saved. With
 * `motion`, Sort and Cancel are checked, and again under Reduce Motion.
 */
async function dragCancel(ctx: HarnessContext, motion: boolean): Promise<void> {
  const opened = await openOrder(ctx)
  const { web } = opened
  const changes = stateChanges(ctx, web, motion ? 'normal' : 'off')
  await until(web, () => document.body.innerText.includes('Spring Majors'))
  await sortAndCancel(web, changes, async () => {
    await dragFallToTop(web)
    expect(await divisionNames(web)).deep.equals(MOVED)
  })
  expect(await divisionNames(web)).deep.equals(READ_ORDER)
  if (motion) {
    changes.clean()
    // Once more under Reduce Motion, in a second browser on the same list:
    // each change a cross-fade.
    const reduced = await signedIn(ctx, opened.world, 'ada', WIDE, {
      clock: false,
      path: opened.requirementsPage,
      reducedMotion: true
    })
    await until(reduced, () =>
      document.body.innerText.includes('Spring Majors')
    )
    const still = stateChanges(ctx, reduced, 'reduced')
    await sortAndCancel(reduced, still, async () => {})
    still.clean()
    expect(await divisionNames(reduced)).deep.equals(READ_ORDER)
  }
  await ctx.checkpoint(
    'cancelled',
    {
      expect: [{ text: 'Sort' }],
      readBack: async () => {
        expect(await priorities(opened)).deep.equals(
          READ_ORDER.map(n => [n, null])
        )
      }
    },
    web.m
  )
}

export default defineHarness({
  id: 'umpires/divisions/order',
  title:
    'A league administrator orders the league’s divisions by drag or keyboard, and the schedule sorts by that order',
  kind: 'e2e',
  covers: [
    'src/app/umpires/UmpireRequirementsScreen.tsx',
    'src/app/components/Screen.tsx',
    'src/app/scoring/RosterDragContext.tsx',
    'src/app/scoring/rosterGesture.ts',
    'src/app/scoring/edgeScroll.ts',
    'src/server/umpires/scheduleOrder.ts',
    'src/server/umpires/admin.ts'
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
  minutes: 4,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    // E10 on the web: sixteen divisions at phone width, by touch.
    'hold-grip-and-edge-scroll': async ctx => {
      const world = await ctx.fixture('umpire-league')
      const order = await seedDivisions(ctx, world)
      const web = await signedIn(ctx, world, 'ada', NARROW, {
        touch: NARROW,
        path: order.path
      })
      await until(web, () => document.body.innerText.includes('Winter Majors'))
      await reorderMode(web, order.divisions.length)
      await webEdgeSteps(ctx, web, divisionList(ctx, order), order.divisions)
    },

    // 1 and 2: Sort at the list's upper right; its reorder mode.
    'sort-and-mode': async ctx => {
      const opened = await openOrder(ctx)
      const { web } = opened
      await until(web, () => document.body.innerText.includes('Spring Majors'))
      expect(await divisionNames(web)).deep.equals(READ_ORDER)
      expect(await priorities(opened)).deep.equals(
        READ_ORDER.map(n => [n, null])
      )
      const place = await evaluate(web, () => {
        const sort = document
          .querySelector('[data-testid="division-priority-sort"]')!
          .getBoundingClientRect()
        const list = document
          .querySelector('[data-testid="division-priority-list"]')!
          .getBoundingClientRect()
        const first = document
          .querySelector('[data-testid^="division-requirements-"]')!
          .getBoundingClientRect()
        return {
          sortRight: sort.right,
          sortBottom: sort.bottom,
          listRight: list.right,
          listTop: list.top,
          firstTop: first.top,
          label: document.querySelector<HTMLElement>(
            '[data-testid="division-priority-sort"]'
          )!.innerText
        }
      })
      expect(place.label).equals('Sort')
      expect(place.sortBottom).at.most(place.listTop)
      expect(place.listTop).at.most(place.firstTop)
      expect(Math.abs(place.sortRight - place.listRight)).at.most(2)
      await reorderMode(web)
      // Both words are there until Sort has faded out.
      await until(
        web,
        () =>
          document.querySelector<HTMLElement>(
            '[data-testid="division-priority-sort"]'
          )!.innerText === 'Cancel'
      )
      const mode = await evaluate(web, () => {
        const sort = document.querySelector<HTMLElement>(
          '[data-testid="division-priority-sort"]'
        )!
        const label = Array.from(
          sort.querySelectorAll<HTMLElement>('div')
        ).find(n => n.children.length === 0 && n.innerText === 'Cancel')
        const save = document.querySelector<HTMLElement>(
          '[data-testid="division-priority-save"]'
        )
        return {
          sort: sort.innerText,
          color: label == null ? '' : getComputedStyle(label).color,
          save: save == null ? '' : save.innerText,
          saveColor: save == null ? '' : getComputedStyle(save).backgroundColor,
          saveLeft: save == null ? 0 : save.getBoundingClientRect().left,
          listLeft: document
            .querySelector('[data-roster-target="division-0"]')!
            .getBoundingClientRect().left,
          // A checkbox collapsing out is hidden as it goes.
          checkboxes: Array.from(
            document.querySelectorAll('[aria-label^="Select "]')
          ).filter(n => n.closest('[aria-hidden="true"]') === null).length
        }
      })
      expect(mode.sort).equals('Cancel')
      expect(mode.color).equals('rgb(186, 26, 26)')
      expect(mode.save).equals('Save')
      expect(mode.saveColor).not.equals('rgba(0, 0, 0, 0)')
      expect(Math.abs(mode.saveLeft - mode.listLeft)).at.most(2)
      expect(mode.checkboxes).equals(0)
      await ctx.checkpoint(
        'reorder-mode',
        { expect: [{ text: 'Save' }] },
        web.m
      )
    },

    'drag-cancel': async ctx => {
      await dragCancel(ctx, false)
    },
    'drag-cancel-motion': async ctx => {
      await dragCancel(ctx, true)
    },

    // 4 and 5: a drag, then Save, stored as 1, 2, 3; Division 1→9 puts Fall
    // Minors' games first, the reverse of the name order before the save,
    // and 9→1 the reverse.
    'drag-save-and-schedule': async ctx => {
      const opened = await openOrder(ctx)
      const { web, world } = opened
      const league = world.ids.league
      await until(web, () => document.body.innerText.includes('Spring Majors'))
      await reorderMode(web)
      await dragFallToTop(web)
      expect(await divisionNames(web)).deep.equals(MOVED)
      await saveOrder(web)
      expect(await divisionNames(web)).deep.equals(MOVED)
      expect(await divisionNames(web)).not.deep.equals(READ_ORDER)
      expect(await priorities(opened)).deep.equals(
        MOVED.map((n, i) => [n, i + 1])
      )
      const divisionOf = new Map(
        (await schedule(web, league)).map(g => [g.id, g.divisionName])
      )
      const shownDivisions = async (sort: string): Promise<string[]> => {
        await openPath(ctx, web, `/umpires/${league}?view=league&sort=${sort}`)
        await until(
          web,
          (css: string) => document.querySelector(css) !== null,
          `[data-testid="umpire-game-${opened.fallGames[0]}"]`
        )
        return (
          await evaluate(web, () =>
            Array.from(
              document.querySelectorAll<HTMLElement>(
                '[data-testid^="umpire-game-"]'
              )
            )
              .filter(row => row.getBoundingClientRect().height > 0)
              .sort(
                (a, b) =>
                  a.getBoundingClientRect().top - b.getBoundingClientRect().top
              )
              .map(row => row.dataset.testid!.slice('umpire-game-'.length))
          )
        )
          .map(id => divisionOf.get(id))
          .filter((name): name is string => name != null)
      }
      const firstUp = await shownDivisions('divisionPriority')
      expect(firstUp.lastIndexOf('Fall Minors')).lessThan(
        firstUp.indexOf('Demo Regular')
      )
      const lastUp = await shownDivisions('-divisionPriority')
      expect(lastUp.lastIndexOf('Demo Regular')).lessThan(
        lastUp.indexOf('Fall Minors')
      )
      await ctx.checkpoint(
        'schedule-by-order',
        {
          expect: [{ text: '.*Demo Regular.*' }],
          readBack: async () => {
            const order = (
              await schedule(web, league, 'view=league&sort=divisionPriority')
            ).map(g => g.divisionName)
            expect(order.lastIndexOf('Fall Minors')).lessThan(
              order.indexOf('Demo Regular')
            )
          }
        },
        web.m
      )
    },

    // 6: from the saved order, Spring Majors grabbed with Space, moved up,
    // dropped with Enter, and saved. A row still held as Sort ends is let go:
    // the next Sort's Space picks it up afresh.
    'keyboard-reorder': async ctx => {
      const opened = await openOrder(ctx)
      const { web, world, divisions, requirementsPage } = opened
      const [regular, fall, spring] = divisions
      await divisionPriority(web, world.ids.league, [fall, regular, spring])
      await openPath(ctx, web, requirementsPage, 'Spring Majors')
      expect(await divisionNames(web)).deep.equals(MOVED)
      const held = async (): Promise<Array<string | null>> =>
        await evaluate(web, () => {
          const row = document.querySelector<HTMLElement>(
            '[data-roster-target="division-0"]'
          )!
          return [
            row.getAttribute('aria-description'),
            getComputedStyle(row).outlineStyle
          ]
        })
      await reorderMode(web)
      await focus(web, '[data-roster-target="division-0"]')
      await web.m.pressKey({ key: 'space' })
      await web.m.pressKey({ key: 'down' })
      const grabbed = [
        'Grabbed. Arrow keys move; Enter drops; Escape cancels.',
        'solid'
      ]
      expect(await held()).deep.equals(grabbed)
      await sortTap(web)
      await readMode(web)
      expect(await held()).deep.equals([null, 'none'])
      await reorderMode(web)
      await focus(web, '[data-roster-target="division-0"]')
      await web.m.pressKey({ key: 'space' })
      expect(await held()).deep.equals(grabbed)
      expect(await divisionNames(web)).deep.equals(MOVED)
      await web.m.pressKey({ key: 'enter' })
      expect(await divisionNames(web)).deep.equals(MOVED)
      await focus(web, '[data-roster-target="division-2"]')
      await web.m.pressKey({ key: 'space' })
      await web.m.pressKey({ key: 'up' })
      await web.m.pressKey({ key: 'enter' })
      await until(
        web,
        (second: string) =>
          Array.from(
            document.querySelectorAll('[data-testid^="division-requirements-"]')
          ).map(n => n.parentElement!.firstElementChild!.textContent)[1] ===
          second,
        KEYED[1]
      )
      expect(await divisionNames(web)).deep.equals(KEYED)
      await saveOrder(web)
      await ctx.checkpoint(
        'keyed',
        {
          expect: [{ text: 'Sort' }],
          readBack: async () => {
            expect(await priorities(opened)).deep.equals(
              KEYED.map((n, i) => [n, i + 1])
            )
          }
        },
        web.m
      )
      // Sort and Cancel are one button: Enter, then Enter again, with the
      // focus still on it.
      const sort = '[data-testid="division-priority-sort"]'
      const focused = async (): Promise<string | null> =>
        await evaluate(web, () =>
          document.activeElement === null
            ? null
            : document.activeElement.getAttribute('data-testid')
        )
      await focus(web, sort)
      await web.m.pressKey({ key: 'enter' })
      await until(
        web,
        () => document.querySelectorAll('[data-roster-grip]').length === 3
      )
      expect(await focused()).equals('division-priority-sort')
      await web.m.pressKey({ key: 'enter' })
      await readMode(web)
      expect(await focused()).equals('division-priority-sort')
    }
  }
})
