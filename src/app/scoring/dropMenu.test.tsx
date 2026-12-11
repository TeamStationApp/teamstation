import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import {
  aimsAtChild,
  type DropMenu,
  type DropMenuOptions,
  dropRowAt,
  inDropRect,
  leftDropMenu,
  useDropMenu
} from './dropMenu'

let root: Root | undefined
afterEach(async () => {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
})

interface Harness {
  menu: () => DropMenu
  chosen: string[]
  active: boolean[]
  rerender: (options: Partial<DropMenuOptions>) => Promise<void>
}

async function harness(
  options: Partial<DropMenuOptions> = {}
): Promise<Harness> {
  let current: DropMenu | undefined
  const chosen: string[] = []
  const active: boolean[] = []
  function Probe(props: DropMenuOptions): null {
    current = useDropMenu(props)
    return null
  }
  const base: DropMenuOptions = {
    disabled: false,
    childKeys: ['Out'],
    escape: false,
    onActive: value => active.push(value),
    canChoose: key => key !== 'Dim',
    onChoose: key => chosen.push(key),
    ...options
  }
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    root?.render(<Probe {...base} />)
  })
  return {
    menu: () => current!,
    chosen,
    active,
    rerender: async next => {
      await act(async () => {
        root?.render(<Probe {...base} {...next} />)
      })
    }
  }
}

/** A panel at x 200–300 with three 40-point rows above y 600, and a child to its left. */
function lay(menu: DropMenu): void {
  menu.setPanel('parent', { x: 200, y: 480, width: 100, height: 120 })
  menu.setRow('Single', { x: 200, y: 480, width: 100, height: 40 })
  menu.setRow('Dim', { x: 200, y: 520, width: 100, height: 40 })
  menu.setRow('Out', { x: 200, y: 560, width: 100, height: 40 })
}
function layChild(menu: DropMenu): void {
  menu.setPanel('child', { x: 80, y: 540, width: 100, height: 80 })
  menu.setRow('Caught', { x: 80, y: 540, width: 100, height: 40 })
  menu.setRow('Thrown', { x: 80, y: 580, width: 100, height: 40 })
}

/** The Out submenu above its row, to its left: a diagonal up to it crosses Dim and Single. */
function layChildAbove(menu: DropMenu): void {
  menu.setPanel('child', { x: 80, y: 440, width: 100, height: 80 })
  menu.setRow('Caught', { x: 80, y: 440, width: 100, height: 40 })
  menu.setRow('Thrown', { x: 80, y: 480, width: 100, height: 40 })
}

async function wait(ms: number): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}

describe('drop menu geometry', function () {
  it('finds the row under a point', function () {
    const rows = new Map([
      ['a', { x: 0, y: 0, width: 10, height: 10 }],
      ['b', { x: 0, y: 10, width: 10, height: 10 }]
    ])
    expect(dropRowAt(rows, 5, 15)).equals('b')
    expect(dropRowAt(rows, 15, 5)).equals(undefined)
    expect(inDropRect(undefined, 0, 0)).equals(false)
  })
  it('lets a drag cross to the submenu and travel up from the button without leaving', function () {
    const parent = { x: 0, y: 100, width: 100, height: 100 }
    const child = { x: 120, y: 120, width: 100, height: 60 }
    expect(leftDropMenu({ x: 50, y: 150 }, 300, parent, child)).equals(false)
    expect(leftDropMenu({ x: 150, y: 150 }, 300, parent, child)).equals(false)
    expect(leftDropMenu({ x: 110, y: 150 }, 300, parent, child)).equals(false)
    expect(leftDropMenu({ x: 50, y: 250 }, 300, parent, child)).equals(false)
    expect(leftDropMenu({ x: 110, y: 110 }, 300, parent, child)).equals(true)
    expect(leftDropMenu({ x: 300, y: 150 }, 300, parent, child)).equals(true)
    expect(leftDropMenu({ x: 300, y: 150 }, 300, undefined, child)).equals(
      false
    )
    const left = { x: -120, y: 120, width: 100, height: 60 }
    expect(leftDropMenu({ x: -10, y: 150 }, 300, parent, left)).equals(false)
  })
  it('aims at the near edge of a submenu on either side, and at one not yet measured', function () {
    const parent = { x: 200, y: 480, width: 100, height: 120 }
    const from = { x: 250, y: 580 }
    // To the left: its right edge.
    const left = { x: 80, y: 440, width: 100, height: 80 }
    expect(aimsAtChild(from, { x: 230, y: 545 }, parent, left)).equals(true)
    expect(aimsAtChild(from, { x: 290, y: 500 }, parent, left)).equals(false)
    // To the right: its left edge.
    const right = { x: 320, y: 440, width: 100, height: 80 }
    expect(aimsAtChild(from, { x: 270, y: 545 }, parent, right)).equals(true)
    expect(aimsAtChild(from, { x: 210, y: 545 }, parent, right)).equals(false)
    // Just opened under the finger, before it has measured itself.
    expect(aimsAtChild(from, { x: 290, y: 500 }, parent, undefined)).equals(
      true
    )
    expect(aimsAtChild(from, { x: 290, y: 500 }, undefined, left)).equals(true)
  })
})

describe('the phone drop menu', function () {
  it('opens and closes on a tap, and chooses a tapped row', async function () {
    const h = await harness()
    await act(async () => {
      h.menu().toggle()
    })
    expect(h.menu().open).equals(true)
    expect(h.menu().mode).equals('tap')
    await act(async () => {
      h.menu().toggle()
    })
    expect(h.menu().open).equals(false)
    await act(async () => {
      h.menu().toggle()
    })
    await act(async () => {
      h.menu().select('Dim')
    })
    expect(h.chosen).deep.equals([])
    await act(async () => {
      h.menu().select('Out')
    })
    expect(h.menu().child).equals('Out')
    await act(async () => {
      h.menu().select('Single')
    })
    expect(h.chosen).deep.equals(['Single'])
    expect(h.menu().open).equals(false)
    expect(h.active).deep.equals([true, false, true, false])
  })
  it('opens under a finger dragged up, lights rows, opens the submenu and chooses on release', async function () {
    const h = await harness()
    await act(async () => {
      h.menu().begin(250, 700)
      h.menu().move(250, 695)
    })
    expect(h.menu().open).equals(false)
    await act(async () => {
      h.menu().move(250, 690)
    })
    expect(h.menu().open).equals(true)
    expect(h.menu().mode).equals('drag')
    lay(h.menu())
    await act(async () => {
      h.menu().move(250, 500)
    })
    expect(h.menu().hover).equals('Single')
    await act(async () => {
      h.menu().move(250, 540)
    })
    expect(h.menu().hover).equals(undefined)
    await act(async () => {
      h.menu().move(250, 580)
    })
    expect(h.menu().child).equals('Out')
    layChild(h.menu())
    await act(async () => {
      h.menu().move(130, 600)
    })
    expect(h.menu().hover).equals('Thrown')
    expect(h.menu().child).equals('Out')
    await act(async () => {
      h.menu().move(250, 500)
    })
    expect(h.menu().child).equals(undefined)
    await act(async () => {
      h.menu().move(250, 580)
    })
    await act(async () => {
      h.menu().move(130, 560)
      h.menu().end(130, 560)
    })
    expect(h.chosen).deep.equals(['Caught'])
    expect(h.menu().open).equals(false)
    expect(h.menu().rowRect('Single')).deep.equals({
      x: 200,
      y: 480,
      width: 100,
      height: 40
    })
  })
  it('closes without choosing on a release over nothing, the submenu row, or a cancel', async function () {
    const h = await harness()
    for (const [x, y] of [
      [10, 10],
      [250, 580]
    ]) {
      await act(async () => {
        h.menu().begin(250, 700)
        h.menu().move(250, 600)
      })
      lay(h.menu())
      await act(async () => {
        h.menu().end(x, y)
      })
      expect(h.menu().open).equals(false)
    }
    await act(async () => {
      h.menu().begin(250, 700)
      h.menu().move(250, 600)
    })
    await act(async () => {
      h.menu().cancel()
    })
    expect(h.menu().open).equals(false)
    // A tap-sized press is no drag: nothing to end or cancel.
    await act(async () => {
      h.menu().begin(250, 700)
      h.menu().end(250, 700)
      h.menu().cancel()
      h.menu().end(0, 0)
    })
    expect(h.chosen).deep.equals([])
  })
  it("closes More's menu when a drag leaves it, and ignores the rest of that drag", async function () {
    const h = await harness({ escape: true })
    await act(async () => {
      h.menu().begin(250, 700)
      h.menu().move(250, 600)
    })
    lay(h.menu())
    await act(async () => {
      h.menu().move(250, 650)
    })
    expect(h.menu().open).equals(true)
    await act(async () => {
      h.menu().move(600, 500)
    })
    expect(h.menu().open).equals(false)
    await act(async () => {
      h.menu().move(250, 500)
      h.menu().end(250, 500)
    })
    expect(h.menu().open).equals(false)
    expect(h.chosen).deep.equals([])
  })
  it('opens each submenu beside its own row, one at a time', async function () {
    const h = await harness({ childKeys: ['Out', 'Double'], escape: true })
    // A tap opens a row's submenu, a second tap on it closes it, and a tap on
    // the other submenu's row opens that one in its place.
    await act(async () => {
      h.menu().toggle()
    })
    await act(async () => {
      h.menu().select('Double')
    })
    expect(h.menu().child).equals('Double')
    await act(async () => {
      h.menu().select('Out')
    })
    expect(h.menu().child).equals('Out')
    await act(async () => {
      h.menu().select('Out')
    })
    expect(h.menu().child).equals(undefined)
    await act(async () => {
      h.menu().close()
    })
    // A drag over each submenu row opens its own panel and closes the other.
    await act(async () => {
      h.menu().begin(250, 700)
      h.menu().move(250, 600)
    })
    lay(h.menu())
    h.menu().setRow('Double', { x: 200, y: 440, width: 100, height: 40 })
    h.menu().setPanel('parent', { x: 200, y: 440, width: 100, height: 160 })
    await act(async () => {
      h.menu().move(250, 580)
    })
    expect(h.menu().child).equals('Out')
    layChild(h.menu())
    await act(async () => {
      h.menu().move(250, 460)
    })
    expect(h.menu().child).equals('Double')
    expect(h.menu().hover).equals('Double')
    // The Out panel is gone; the Double Play panel takes the child's place.
    h.menu().setRow('Caught', undefined)
    h.menu().setRow('Thrown', undefined)
    h.menu().setPanel('child', { x: 320, y: 440, width: 100, height: 80 })
    h.menu().setRow('6-4-3', { x: 320, y: 440, width: 100, height: 40 })
    h.menu().setRow('caught', { x: 320, y: 480, width: 100, height: 40 })
    // Crossing the gap to it keeps the menu, as with the other submenu.
    await act(async () => {
      h.menu().move(310, 470)
    })
    expect(h.menu().open).equals(true)
    expect(h.menu().child).equals('Double')
    await act(async () => {
      h.menu().move(370, 500)
    })
    expect(h.menu().hover).equals('caught')
    // Leaving both panels and the bridge between them closes More's menu.
    await act(async () => {
      h.menu().move(600, 300)
    })
    expect(h.menu().open).equals(false)
    expect(h.chosen).deep.equals([])
    // Released over a row of the other submenu, the drag chooses that row.
    await act(async () => {
      h.menu().begin(250, 700)
      h.menu().move(250, 600)
    })
    await act(async () => {
      h.menu().move(250, 460)
    })
    expect(h.menu().child).equals('Double')
    await act(async () => {
      h.menu().move(370, 460)
      h.menu().end(370, 460)
    })
    expect(h.chosen).deep.equals(['6-4-3'])
    expect(h.menu().child).equals(undefined)
    // A release on a submenu's own row chooses nothing.
    await act(async () => {
      h.menu().begin(250, 700)
      h.menu().move(250, 600)
    })
    await act(async () => {
      h.menu().move(250, 460)
      h.menu().end(250, 460)
    })
    expect(h.chosen).deep.equals(['6-4-3'])
    expect(h.menu().open).equals(false)
  })
  it('keeps the submenu open while a diagonal crosses the rows on its way, and chooses where it lets go', async function () {
    const h = await harness()
    await act(async () => {
      h.menu().begin(250, 700)
      h.menu().move(250, 600)
    })
    lay(h.menu())
    await act(async () => {
      h.menu().move(250, 580)
    })
    expect(h.menu().child).equals('Out')
    layChildAbove(h.menu())
    // Up and left across Dim, then Single, toward Caught.
    await act(async () => {
      h.menu().move(230, 545)
    })
    // Dim cannot be chosen, so it does not light.
    expect(h.menu().hover).equals(undefined)
    expect(h.menu().child).equals('Out')
    await act(async () => {
      h.menu().move(205, 505)
    })
    expect(h.menu().hover).equals('Single')
    expect(h.menu().child).equals('Out')
    await act(async () => {
      h.menu().move(130, 460)
    })
    expect(h.menu().hover).equals('Caught')
    expect(h.menu().child).equals('Out')
    // The grace the crossing started has nothing left to close.
    await wait(350)
    expect(h.menu().child).equals('Out')
    await act(async () => {
      h.menu().end(130, 460)
    })
    expect(h.chosen).deep.equals(['Caught'])
    expect(h.menu().open).equals(false)
  })
  it('closes the submenu once the finger rests on a crossed row, or heads away from it', async function () {
    const h = await harness()
    await act(async () => {
      h.menu().begin(250, 700)
      h.menu().move(250, 600)
    })
    lay(h.menu())
    await act(async () => {
      h.menu().move(250, 580)
    })
    layChildAbove(h.menu())
    await act(async () => {
      h.menu().move(205, 505)
    })
    expect(h.menu().child).equals('Out')
    // Resting on Single: after the grace, Single is the finger's choice.
    await wait(350)
    expect(h.menu().child).equals(undefined)
    expect(h.menu().hover).equals('Single')
    // Back on Out it opens again; up and to the right is not toward it.
    await act(async () => {
      h.menu().move(250, 580)
    })
    expect(h.menu().child).equals('Out')
    await act(async () => {
      h.menu().move(290, 500)
    })
    expect(h.menu().child).equals(undefined)
    // Reached from the submenu, a row of the panel closes it at once.
    await act(async () => {
      h.menu().move(250, 580)
    })
    await act(async () => {
      h.menu().move(130, 460)
    })
    await act(async () => {
      h.menu().move(205, 505)
    })
    expect(h.menu().child).equals(undefined)
    // A crossing still in its grace when the finger lifts, or the gesture is
    // cancelled, leaves nothing to close afterwards.
    await act(async () => {
      h.menu().move(250, 580)
    })
    await act(async () => {
      h.menu().move(230, 545)
      // Let go in the gap between the panels, over no row.
      h.menu().end(190, 530)
    })
    expect(h.chosen).deep.equals([])
    expect(h.menu().open).equals(false)
    await wait(350)
    expect(h.active.at(-1)).equals(false)
    await act(async () => {
      h.menu().begin(250, 700)
      h.menu().move(250, 600)
    })
    await act(async () => {
      h.menu().move(250, 580)
    })
    await act(async () => {
      h.menu().move(230, 545)
      h.menu().cancel()
    })
    await wait(350)
    expect(h.menu().open).equals(false)
    expect(h.menu().child).equals(undefined)
  })
  it('does nothing while disabled, and closes when it becomes so', async function () {
    const h = await harness()
    await act(async () => {
      h.menu().toggle()
    })
    await h.rerender({ disabled: true })
    expect(h.menu().open).equals(false)
    await act(async () => {
      h.menu().toggle()
      h.menu().begin(250, 700)
      h.menu().move(250, 600)
      h.menu().select('Single')
    })
    expect(h.menu().open).equals(false)
    expect(h.chosen).deep.equals([])
    await h.rerender({ disabled: false, canChoose: () => false })
    await act(async () => {
      h.menu().select('Out')
    })
    expect(h.menu().child).equals(undefined)
    h.menu().setRow('Single', undefined)
    h.menu().setPanel('child', undefined)
    expect(h.menu().rowRect('Single')).equals(undefined)
  })
})
