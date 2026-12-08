import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  literal,
  type Node,
  nodesOf,
  openStageApp,
  stagePaths
} from '../../../rigs/schedule/divisionStages'
import {
  gridError,
  inside,
  revealCell,
  steer
} from '../../../rigs/schedule/gridOnPhone'

/**
 * On an iPhone, the division grid's open cell rises above the keyboard, and
 * opening a cell keeps the grid where it was sideways (legacy I3c,
 * `src/app/autoSchedulerFixesIOS.e2e.ts`): one tap on the next cell saves
 * the open one and opens it, wholly in view.
 */

const SELECT_DIVISIONS = '(?i)select divisions to auto schedule\\.'

async function cellAboveKeyboard(ctx: HarnessContext): Promise<void> {
  const { m, ids, names, visit } = await openStageApp(ctx, 'setup')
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
  // The row low on the screen, where the keyboard will come up over it, as
  // low as the page lets it go.
  await placeRow(0.8, 0.06, 4)
  const low = await byId(cellId('gameMinutes'))
  await m.tapOn({ id: cellId('gameMinutes'), retryTapIfNoChange: false })
  await new Promise(resolve => setTimeout(resolve, 2500))
  await ctx.checkpoint(
    'cell-above-keyboard',
    {
      expect: [{ id: inputId('gameMinutes') }],
      readBack: async () => {
        const all = await nodesOf(m)
        const keyboard = all.find(node => node.type === 'Keyboard')
        const open = all.find(node => node.id === inputId('gameMinutes'))
        expect(keyboard, 'the keyboard').not.equals(undefined)
        expect(open?.bounds, 'the open Game MINS cell').not.equals(undefined)
        expect(
          low.bounds!.y + low.bounds!.height,
          'the closed cell’s bottom, under where the keyboard comes up'
        ).greaterThan(keyboard!.bounds!.y)
        expect(
          open!.bounds!.y + open!.bounds!.height,
          'the open cell’s bottom, above the keyboard’s top'
        ).lessThanOrEqual(keyboard!.bounds!.y + 1)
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
  // Bring the row up clear of the keyboard, then slide the grid left until
  // # Regular is wholly in view beside Game MINS.
  if (!(await placeRow(0.35, 0.15)))
    throw new Error('Could not place Game MINS clear of the keyboard')
  let all: Node[] = []
  const grid = (): Node | undefined =>
    all.find(
      node =>
        node.type === 'ScrollView' &&
        inside(
          node,
          all.find(item => item.id === 'division-schedule-grid')
        )
    )
  const pair = async (): Promise<{ error: number; line: number }> => {
    all = await nodesOf(m)
    return gridError(
      all,
      all.find(node => node.id === cellId('gameMinutes')),
      all.find(node => node.id === cellId('regularGames'))
    )
  }
  const both = await steer(
    m,
    'x',
    (await pair()).line,
    async () => (await pair()).error
  )
  if (!both) throw new Error('Could not show Game MINS and # Regular')
  const before = all.find(node => node.id === cellId('gameMinutes'))!.bounds!
  await m.takeScreenshot(ctx.artifact('i3c-grid-scrolled.png'))
  await m.tapOn({ id: cellId('gameMinutes'), retryTapIfNoChange: false })
  await byId(inputId('gameMinutes'))
  await new Promise(resolve => setTimeout(resolve, 1500))
  await ctx.checkpoint(
    'open-keeps-grid',
    {
      expect: [{ id: inputId('gameMinutes') }],
      readBack: async () => {
        all = await nodesOf(m)
        const gameOpen = all.find(node => node.id === inputId('gameMinutes'))
        expect(
          Math.abs(gameOpen!.bounds!.x - before.x),
          'Game MINS’s sideways move as it opens'
        ).lessThan(12)
        expect(
          inside(
            all.find(node => node.id === cellId('regularGames')),
            grid()
          ),
          '# Regular still wholly in view'
        ).equals(true)
      }
    },
    m
  )
  await m.takeScreenshot(ctx.artifact('i3c-game-mins-open.png'))
  // One tap on # Regular saves Game MINS, unchanged, and opens # Regular.
  await m.tapOn({ id: cellId('regularGames'), retryTapIfNoChange: false })
  await byId(inputId('regularGames'))
  await new Promise(resolve => setTimeout(resolve, 1500))
  await ctx.checkpoint(
    'next-cell-open',
    {
      expect: [{ id: inputId('regularGames') }],
      readBack: async () => {
        all = await nodesOf(m)
        const regularOpen = all.find(
          node => node.id === inputId('regularGames')
        )
        expect(
          inside(regularOpen, grid()),
          '# Regular wholly in view, open'
        ).equals(true)
      }
    },
    m
  )
  await m.takeScreenshot(ctx.artifact('i3c-regular-open.png'))
  await m.pressKey({ key: 'Enter' })
  await ctx.checkpoint(
    'regular-unchanged',
    {
      expect: [
        {
          text: literal(`${names.regular} Regular-season games: 4`),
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
    "On an iPhone the division grid's open cell rises above the keyboard, and opening a cell keeps the grid where it was",
  kind: 'e2e',
  covers: [
    'src/app/screens/DivisionScheduleGrid.tsx',
    'src/app/screens/AutoSchedulerScreen.tsx'
  ],
  stack: 'isolated',
  fixtures: ['auto-scheduler-division'],
  exclusive: false,
  surfaces: {
    'ios-app': {
      devices: [{ role: 'admin', needs: ['ios-phone'], simulator: 'allowed' }]
    }
  },
  services: [],
  apps: ['teamstation-ios'],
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
