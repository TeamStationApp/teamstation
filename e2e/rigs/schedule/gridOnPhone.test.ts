import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { Node } from './divisionStages'
import { gridError, inside, revealCell, steer } from './gridOnPhone'

const screen = { x: 0, y: 0, width: 400, height: 800 }
const grid = {
  id: 'division-schedule-grid',
  bounds: { x: 20, y: 300, width: 360, height: 200 }
}

/** A screen holding the grid and a cell at `x`. */
function tree(x: number | null): Node {
  return {
    bounds: screen,
    children: [
      grid,
      ...(x == null
        ? []
        : [{ id: 'cell', bounds: { x, y: 320, width: 80, height: 40 } }])
    ]
  }
}

/** A phone whose grid moves the cell left by 100 points at each swipe. */
function phone(
  start: number | null,
  moves = true
): {
  m: any
  swipes: unknown[]
} {
  let x = start
  const swipes: unknown[] = []
  return {
    swipes,
    m: {
      hierarchy: async () => tree(x),
      swipe: async (options: unknown) => {
        swipes.push(options)
        if (moves && x != null) x -= 100
      },
      scrollUntilVisible: async () => undefined,
      waitForAnimationToEnd: async () => undefined
    }
  }
}

describe('gridOnPhone', () => {
  it('tells a node wholly inside another', () => {
    const frame = { bounds: { x: 0, y: 0, width: 100, height: 100 } }
    expect(
      inside({ bounds: { x: 10, y: 10, width: 50, height: 50 } }, frame)
    ).equals(true)
    expect(
      inside({ bounds: { x: 60, y: 10, width: 50, height: 50 } }, frame)
    ).equals(false)
    expect(
      inside({ bounds: { x: 10, y: 10, width: 0, height: 5 } }, frame)
    ).equals(false)
    expect(inside(undefined, frame)).equals(false)
    expect(
      inside({ bounds: { x: 0, y: 0, width: 1, height: 1 } }, undefined)
    ).equals(false)
  })

  it('says how far the grid must slide, and where to drag it', () => {
    const all = (x: number): Node[] => [
      tree(x),
      grid,
      ...(tree(x).children ?? []).slice(1)
    ]
    const at = (x: number): Node | undefined =>
      all(x).find(node => node.id === 'cell')
    // No cell: slide on, along the grid's header row.
    expect(gridError([tree(null), grid], undefined, undefined)).deep.equals({
      error: 0.3,
      line: (300 + 18) / 800
    })
    // No grid: the middle of the screen.
    expect(gridError([{ bounds: screen }], undefined, undefined).line).equals(
      0.5
    )
    // Past the right edge: slide left.
    expect(gridError(all(350), at(350), at(350)).error).equals(
      (350 + 80 - 380 + 12) / 400
    )
    // Past the left edge: slide right.
    expect(gridError(all(0), at(0), at(0)).error).equals((0 - 20 - 12) / 400)
    expect(gridError(all(100), at(100), at(100)).error).equals(0)
  })

  it('steers until the error is gone, halving after an overshoot', async () => {
    const { m, swipes } = phone(null)
    const errors = [0.5, -0.2, 0.1, 0]
    expect(await steer(m, 'x', 0.4, async () => errors.shift()!)).equals(true)
    expect(swipes).deep.equals([
      { start: '65%,40%', end: '35%,40%', duration: 1000 },
      { start: '43%,40%', end: '57%,40%', duration: 1000 },
      { start: '54%,40%', end: '46%,40%', duration: 1000 }
    ])
    const down = phone(null)
    expect(await steer(down.m, 'y', 0.03, async () => 0.5, 2)).equals(false)
    expect(down.swipes[0]).deep.equals({
      start: '3%,65%',
      end: '3%,35%',
      duration: 1000
    })
  })

  it('takes the grid from under the app’s top bar before it drags it', async () => {
    const swipes: unknown[] = []
    let y = 65
    const m: any = {
      hierarchy: async () => ({
        bounds: screen,
        children: [
          { ...grid, bounds: { ...grid.bounds, y } },
          { id: 'cell', bounds: { x: 100, y: y + 40, width: 80, height: 40 } }
        ]
      }),
      swipe: async (options: unknown) => {
        swipes.push(options)
        y += 200
      },
      scrollUntilVisible: async () => undefined,
      waitForAnimationToEnd: async () => undefined
    }
    await revealCell(m, 'cell')
    expect(swipes).deep.equals([
      { start: '3%,40%', end: '3%,65%', duration: 1000 }
    ])
  })

  it('reveals a cell, or says it could not', async () => {
    const shown = phone(350)
    await revealCell(shown.m, 'cell')
    expect(shown.swipes).length(1)
    const stuck = phone(350, false)
    let error: Error | undefined
    await revealCell(stuck.m, 'cell').catch((thrown: unknown) => {
      error = thrown as Error
    })
    expect(error?.message).equals('Could not bring cell into the grid')
  })
})
