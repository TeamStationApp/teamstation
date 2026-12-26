import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { keyboardFrame } from '../../../rigs/app/pageKeyboard'
import { apiAs, tokenOf } from '../../../rigs/people/pageSteps'
import {
  DIVISION_TIMEZONE,
  literal,
  type Node,
  nodesOf,
  openStageApp,
  stagePaths,
  type StageWorld
} from '../../../rigs/schedule/divisionStages'
import {
  gridError,
  inside,
  revealCell,
  steer
} from '../../../rigs/schedule/gridOnPhone'

/**
 * On a phone, the division grid's open cell rises above the keyboard, and
 * opening a cell keeps the grid where it was sideways (legacy I3c,
 * `src/app/autoSchedulerFixesIOS.e2e.ts`): one tap on another cell saves
 * the open one and opens it, wholly in view. On an iPhone the cell asks for
 * the scroll itself; on Android its page does, whose keyboard is not in the
 * tree and is asked of Mason instead.
 */

const SELECT_DIVISIONS = '(?i)step 2: select division schedule constraints'

/** Divisions that start long after the stage's two, so the grid lists them first. */
const LATER_DIVISIONS = [
  { name: 'Fall', startsOn: '2035-09-01', endsOn: '2035-11-30' },
  { name: 'Summer', startsOn: '2035-06-01', endsOn: '2035-08-31' },
  { name: 'Spring', startsOn: '2035-03-01', endsOn: '2035-05-31' }
]

/**
 * Adds three divisions above Regular (the Auto-Scheduler lists a league's
 * divisions latest first, `scheduleSetup`), so on a phone its row sits low
 * enough for the keyboard to come up over it. With the stage's two divisions
 * alone the row stays above the keyboard even with the page at its top.
 */
async function divisionsAbove(
  ctx: HarnessContext,
  world: StageWorld
): Promise<void> {
  const token = await tokenOf(
    ctx.stack.origin,
    world.manifest.accounts[world.admin]
  )
  for (const division of LATER_DIVISIONS) {
    const reply = await apiAs(ctx.stack.origin, token, 'POST', '/divisions', {
      kind: 'division',
      name: `${division.name} ${world.manifest.nonce}`,
      idempotencyKey: `grid-keyboard-${division.name}-${world.manifest.nonce}`,
      startsOn: division.startsOn,
      endsOn: division.endsOn,
      timezone: DIVISION_TIMEZONE,
      parent: { kind: 'league', id: world.ids.league }
    })
    expect(reply.status, reply.text).equals(201)
  }
}

async function cellAboveKeyboard(ctx: HarnessContext): Promise<void> {
  const world = await openStageApp(ctx, 'setup')
  const { m, ids, names, visit } = world
  const division = ids.division
  const cellId = (column: string): string => `grid-cell-${division}-${column}`
  const inputId = (column: string): string =>
    `grid-cell-input-${division}-${column}`
  const byId = async (id: string): Promise<Node> => {
    const until = Date.now() + 20000
    for (;;) {
      const found = (await nodesOf(m)).find(
        node => node.id === id && node.bounds != null && node.bounds.width > 0
      )
      if (found != null) return found
      if (Date.now() > until) throw new Error(`No element ${id}`)
      await new Promise(resolve => setTimeout(resolve, 500))
    }
  }
  await divisionsAbove(ctx, world)
  await visit(stagePaths(ids).scheduler)
  await m.assertVisible({ text: SELECT_DIVISIONS, timeout: 20000 })
  await revealCell(m, cellId('gameMinutes'))
  /** Drags the page until Game MINS sits within `slack` of `at` down it. */
  const placeRow = async (
    at: number,
    slack: number,
    attempts?: number
  ): Promise<boolean> =>
    await steer(
      m,
      'y',
      0.03,
      async () => {
        const all = await nodesOf(m)
        const cell = all.find(node => node.id === cellId('gameMinutes'))
        const y = cell!.bounds!.y / all[0].bounds!.height
        return Math.abs(y - at) < slack ? 0 : y - at
      },
      attempts
    )
  /** The keyboard's top: the tree's on iOS, Mason's on Android. */
  const keyboardTop = async (all: Node[]): Promise<number> => {
    if (ctx.surface === 'android-app') return (await keyboardFrame(m)).y
    const keyboard = all.find(node => node.type === 'Keyboard')
    expect(keyboard, 'the keyboard').not.equals(undefined)
    return keyboard!.bounds!.y
  }
  // The row low on the screen, where the keyboard will come up over it, as
  // low as the page lets it go. A short Android phone's tab bar takes the
  // taps from 0.83 of it down.
  if (ctx.surface === 'android-app') await placeRow(0.72, 0.04, 4)
  else await placeRow(0.8, 0.06, 4)
  const low = await byId(cellId('gameMinutes'))
  await m.tapOn({ id: cellId('gameMinutes'), retryTapIfNoChange: false })
  await new Promise(resolve => setTimeout(resolve, 2500))
  await ctx.checkpoint(
    'cell-above-keyboard',
    {
      expect: [{ id: inputId('gameMinutes') }],
      readBack: async () => {
        const all = await nodesOf(m)
        const top = await keyboardTop(all)
        const open = all.find(node => node.id === inputId('gameMinutes'))
        expect(open?.bounds, 'the open Game MINS cell').not.equals(undefined)
        expect(
          low.bounds!.y + low.bounds!.height,
          'the closed cell’s bottom, under where the keyboard comes up'
        ).greaterThan(top)
        expect(
          open!.bounds!.y + open!.bounds!.height,
          'the open cell’s bottom, above the keyboard’s top'
        ).lessThanOrEqual(top + 1)
      }
    },
    m
  )
  await m.takeScreenshot(ctx.artifact('i3c-cell-above-keyboard.png'))
  // Return closes it unchanged.
  await m.pressKey({ key: 'Enter' })
  await m.assertVisible({
    text: literal(`${names.regular} Game length in minutes: 90`),
    timeout: 20000
  })
  // The grid's scrolling part, right of its frozen Division column. A cell
  // behind that column is still inside the whole grid's bounds, so whether a
  // cell shows is measured against this part.
  let all: Node[] = []
  const grid = (): Node | undefined =>
    all.find(
      node =>
        (node.type ?? '').endsWith('ScrollView') &&
        inside(
          node,
          all.find(item => item.id === 'division-schedule-grid')
        )
    )
  /** How far the grid must slide for the cell to show wholly; 0 when it does. */
  const slide = async (id: string): Promise<number> => {
    all = await nodesOf(m)
    const part = grid()?.bounds
    const cell = all.find(node => node.id === id)?.bounds
    if (part == null || cell == null) return 0.3
    const width = all[0].bounds!.width
    const right = cell.x + cell.width - (part.x + part.width)
    const left = cell.x - part.x
    // Android's tree cuts a cell to the part that shows, so one that ends at
    // the edge may go on past it, by up to its own width.
    const cut = ctx.surface === 'android-app'
    if (right > (cut ? -2 : 1)) return (right + 12) / width + (cut ? 0.1 : 0)
    if (left < (cut ? 2 : -1)) return (left - 12) / width - (cut ? 0.1 : 0)
    return 0
  }
  // Slide the grid until Between MINS, the next column, shows wholly,
  // dragging along the grid's header row while it is still on screen; then
  // bring the row up clear of the keyboard (which takes the header, with four
  // divisions' rows between it and Regular's, off the top). Game MINS and
  // Between MINS together are wider than the scrolling part on a phone.
  const between = cellId('bufferMinutes')
  all = await nodesOf(m)
  // An iPhone's tree is in points; Android's is in pixels, on phones 411 dp
  // wide.
  const unit = ctx.surface === 'android-app' ? all[0].bounds!.width / 411.4 : 1
  // On a short Android phone the open cell's scroll has taken the header row
  // under the app's own header: there the drag goes along Regular's row.
  const row = all.find(node => node.id === cellId('gameMinutes'))?.bounds
  const line =
    ctx.surface === 'android-app' && row != null
      ? (row.y + row.height / 2) / all[0].bounds!.height
      : gridError(all, undefined, undefined).line
  if (!(await steer(m, 'x', line, async () => await slide(between))))
    throw new Error('Could not show Between MINS')
  if (!(await placeRow(0.35, 0.15)))
    throw new Error('Could not place the row clear of the keyboard')
  all = await nodesOf(m)
  const shown = all.find(node => node.id === between)
  expect(inside(shown, grid()), 'Between MINS wholly in view').equals(true)
  const before = shown!.bounds!
  await m.takeScreenshot(ctx.artifact('i3c-grid-scrolled.png'))
  await m.tapOn({ id: between, retryTapIfNoChange: false })
  await byId(inputId('bufferMinutes'))
  await new Promise(resolve => setTimeout(resolve, 1500))
  await ctx.checkpoint(
    'open-keeps-grid',
    {
      expect: [{ id: inputId('bufferMinutes') }],
      readBack: async () => {
        all = await nodesOf(m)
        const open = all.find(node => node.id === inputId('bufferMinutes'))
        expect(
          Math.abs(open!.bounds!.x - before.x),
          'Between MINS’s sideways move as it opens'
        ).lessThan(12 * unit)
        expect(
          inside(open, grid()),
          'Between MINS wholly in view, open'
        ).equals(true)
      }
    },
    m
  )
  await m.takeScreenshot(ctx.artifact('i3c-between-mins-open.png'))
  // One tap on Playoffs' Between MINS, just above, saves Regular's,
  // unchanged, and opens Playoffs'.
  const above = `grid-cell-${ids.playoffs}-bufferMinutes`
  const aboveInput = `grid-cell-input-${ids.playoffs}-bufferMinutes`
  await m.tapOn({ id: above, retryTapIfNoChange: false })
  await byId(aboveInput)
  await new Promise(resolve => setTimeout(resolve, 1500))
  await ctx.checkpoint(
    'next-cell-open',
    {
      expect: [{ id: aboveInput }],
      readBack: async () => {
        all = await nodesOf(m)
        expect(
          inside(
            all.find(node => node.id === aboveInput),
            grid()
          ),
          'Playoffs’ Between MINS wholly in view, open'
        ).equals(true)
      }
    },
    m
  )
  await m.takeScreenshot(ctx.artifact('i3c-next-cell-open.png'))
  await m.pressKey({ key: 'Enter' })
  await ctx.checkpoint(
    'regular-unchanged',
    {
      expect: [
        {
          text: literal(`${names.regular} Time between games in minutes: 10`),
          timeout: 20000
        },
        {
          text: literal(`${names.playoffs} Time between games in minutes: 15`),
          timeout: 20000
        }
      ]
    },
    m
  )
}

export default defineHarness({
  id: 'schedule/auto-scheduler/grid-keyboard',
  title:
    "On a phone the division grid's open cell rises above the keyboard, and opening a cell keeps the grid where it was",
  kind: 'e2e',
  covers: [
    'src/app/components/GridNumberCell.tsx',
    'src/app/components/revealAboveKeyboard.ts',
    'src/app/components/usePageKeyboard.tsx',
    'src/app/components/keyboardGap.ts',
    'src/app/screens/DivisionScheduleGrid.tsx',
    'src/app/screens/AutoSchedulerScreen.tsx'
  ],
  stack: 'isolated',
  fixtures: ['auto-scheduler-division'],
  exclusive: false,
  surfaces: {
    'ios-app': {
      devices: [{ role: 'admin', needs: ['ios-phone'], simulator: 'allowed' }]
    },
    'android-app': {
      devices: [
        { role: 'admin', needs: ['android-phone'], simulator: 'allowed' }
      ]
    }
  },
  services: [],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 6,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'cell-above-keyboard': cellAboveKeyboard
  }
})
