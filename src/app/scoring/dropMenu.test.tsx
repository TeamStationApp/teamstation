import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { installFrameClock } from '../../test/frameClock'
import { responderMouse } from '../../test/responderDrag'
import {
  aimsAtChild,
  type DropList,
  type DropMenu,
  type DropMenuOptions,
  type DropRect,
  dropRowAt,
  inDropRect,
  leftDropMenu,
  useDropMenu
} from './dropMenu'
import { DropMenuView } from './DropMenuView'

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

/**
 * Ends a swipe of a list, or the momentum after it, at `y`: what a phone's
 * scroll view tells its handler, which the browser's never does.
 */
async function swipeEnded(
  scroller: Element,
  event: 'onScrollEndDrag' | 'onMomentumScrollEnd',
  y: number
): Promise<void> {
  interface Fiber {
    return: Fiber | null
    memoizedProps: Record<string, unknown> | null
  }
  const key = Object.keys(scroller).find(name =>
    name.startsWith('__reactFiber$')
  )!
  let handler: unknown
  for (
    let fiber: Fiber | null = Reflect.get(scroller, key) as Fiber;
    fiber != null;
    fiber = fiber.return
  )
    handler = fiber.memoizedProps?.[event] ?? handler
  expect(handler, event).a('function')
  await act(async () => {
    ;(handler as (event: unknown) => void)({
      nativeEvent: { contentOffset: { x: 0, y } }
    })
    await new Promise(resolve => setTimeout(resolve, 10))
  })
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
  it('finds no row where its panel has scrolled it out of sight', function () {
    const within = { x: 0, y: 5, width: 10, height: 10 }
    const rows = new Map([
      ['a', { x: 0, y: 0, width: 10, height: 10, within }],
      ['b', { x: 0, y: 10, width: 10, height: 10, within }]
    ])
    expect(dropRowAt(rows, 5, 2)).equals(undefined)
    expect(dropRowAt(rows, 5, 7)).equals('a')
    expect(dropRowAt(rows, 5, 14)).equals('b')
    expect(dropRowAt(rows, 5, 18)).equals(undefined)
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
  it('tests a drag against the places its rows settle at, and lets them go as it leaves', async function () {
    const rows = new Map<string, DropRect>()
    const panels = new Map<string, DropRect>()
    const menu = (open: boolean): DropMenu =>
      ({
        open,
        mode: 'tap',
        hover: undefined,
        child: open ? 'Out' : undefined,
        tops: {},
        rowRect: (key: string) => rows.get(key),
        setRow: (key: string, rect?: DropRect) => {
          if (rect == null) rows.delete(key)
          else rows.set(key, rect)
        },
        setPanel: (panel: string, rect?: DropRect) => {
          if (rect == null) panels.delete(panel)
          else panels.set(panel, rect)
        },
        close: () => undefined,
        select: () => undefined,
        toggle: () => undefined
      }) as unknown as DropMenu
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    const render = async (open: boolean): Promise<void> => {
      await act(async () => {
        root!.render(
          <DropMenuView
            menu={menu(open)}
            label="Open"
            disabled={false}
            side="right"
            width={{ share: 0.5, less: 0, most: 200 }}
            rows={[
              { key: 'Single', label: 'Single' },
              { key: 'Out', label: 'Out' }
            ]}
            submenus={{
              Out: { label: 'Outs', rows: [{ key: 'Caught', label: 'Caught' }] }
            }}
            panelLabel="Outcomes"
            dismissLabel="Dismiss"
            triggerStyle={{}}
          >
            {null}
          </DropMenuView>
        )
      })
    }
    interface Laid extends HTMLElement {
      __reactLayoutHandler?: (event: unknown) => void
    }
    const layOut = async (
      node: Laid,
      layout: DropRect = { x: 0, y: 0, width: 0, height: 0 }
    ): Promise<void> => {
      await act(async () => {
        node.__reactLayoutHandler?.({ nativeEvent: { layout } })
        await new Promise(resolve => setTimeout(resolve, 10))
      })
    }
    const labelled = (label: string): Laid =>
      document.querySelector<Laid>(`[aria-label="${label}"]`)!
    await render(true)
    const panel = labelled('Outcomes')
    // Settled at x 200, y 300, whatever its look is scaled to meanwhile.
    panel.getBoundingClientRect = () => new window.DOMRect(200, 300, 100, 90)
    await layOut(panel)
    expect(panels.get('parent')).deep.equals({
      x: 200,
      y: 300,
      width: 100,
      height: 90
    })
    const row = labelled('Out').parentElement as Laid
    await layOut(row, { x: 0, y: 44, width: 98, height: 44 })
    expect(rows.get('Out')).deep.equals({
      x: 201,
      y: 345,
      width: 98,
      height: 44
    })
    // Scrolled by 20, the row is that much higher: placed there once the
    // swipe has ended, and again when its momentum has.
    const scroller = row.parentElement!.parentElement!
    for (const top of [5, 10, 20]) {
      scroller.scrollTop = top
      await act(async () => {
        scroller.dispatchEvent(new window.Event('scroll'))
      })
      expect(rows.get('Out')!.y).equals(345)
    }
    await swipeEnded(scroller, 'onScrollEndDrag', 20)
    expect(rows.get('Out')!.y).equals(325)
    await swipeEnded(scroller, 'onMomentumScrollEnd', 30)
    expect(rows.get('Out')!.y).equals(315)
    await render(false)
    expect(rows.size).equals(0)
    expect(panels.size).equals(0)
    await wait(400)
    expect(labelled('Outcomes')).equals(null)
  })

  describe('a submenu beside its row', function () {
    interface Laid extends HTMLElement {
      __reactLayoutHandler?: (event: unknown) => void
    }
    const HEIGHT = 800
    const root0 = document.documentElement
    const resize = (height: number | undefined): void => {
      if (height == null) Reflect.deleteProperty(root0, 'clientHeight')
      else
        Object.defineProperty(root0, 'clientHeight', {
          configurable: true,
          value: height
        })
      window.dispatchEvent(new window.Event('resize'))
    }
    beforeEach(function () {
      resize(HEIGHT)
    })
    afterEach(async function () {
      await act(async () => {
        resize(undefined)
      })
    })

    const labelled = (label: string): Laid =>
      document.querySelector<Laid>(`[aria-label="${label}"]`)!
    const at = (node: Element, rect: DropRect): void => {
      node.getBoundingClientRect = () =>
        new window.DOMRect(rect.x, rect.y, rect.width, rect.height)
    }
    const layOut = async (node: Laid, layout: DropRect): Promise<void> => {
      await act(async () => {
        node.__reactLayoutHandler?.({ nativeEvent: { layout } })
        await new Promise(resolve => setTimeout(resolve, 10))
      })
    }

    /**
     * The menu above a button at y 700 of an 800-point window, dragged open
     * and onto Out, whose row is at y 600. Its submenu has four rows of
     * `rowHeight`, laid out as the phone does: `panel` is its place in the
     * room from y 8 to y 698.
     */
    async function opened(
      rowHeight: number,
      panel: { y: number; height: number }
    ): Promise<{
      menu: () => DropMenu
      chosen: string[]
      scroller: HTMLElement
      box: Laid
    }> {
      let current: DropMenu | undefined
      const chosen: string[] = []
      function Menu(): React.ReactElement {
        const menu = useDropMenu({
          disabled: false,
          childKeys: ['Out'],
          escape: false,
          onActive: () => undefined,
          canChoose: () => true,
          onChoose: key => chosen.push(key)
        })
        current = menu
        return (
          <DropMenuView
            menu={menu}
            label="Open"
            disabled={false}
            side="right"
            width={{ share: 0.5, less: 0, most: 180 }}
            rows={[{ key: 'Out', label: 'Out' }]}
            submenus={{
              Out: {
                label: 'Outs',
                rows: ['a', 'b', 'c', 'd'].map(key => ({ key, label: key }))
              }
            }}
            panelLabel="Outcomes"
            dismissLabel="Dismiss"
            triggerStyle={{}}
          >
            {null}
          </DropMenuView>
        )
      }
      const host = document.createElement('div')
      document.body.appendChild(host)
      root = createRoot(host)
      await act(async () => {
        root!.render(<Menu />)
      })
      const menu = (): DropMenu => current!
      at(labelled('Open'), { x: 300, y: 700, width: 80, height: 60 })
      // Tapped open and shut, it knows where its button is.
      for (let tap = 0; tap < 2; tap++) {
        await act(async () => {
          labelled('Open').click()
        })
        await wait(20)
      }
      await act(async () => {
        menu().begin(340, 730)
        menu().move(340, 690)
      })
      at(labelled('Outcomes'), { x: 200, y: 599, width: 180, height: 46 })
      await layOut(labelled('Outcomes'), { x: 0, y: 0, width: 0, height: 0 })
      await layOut(labelled('Out').parentElement as Laid, {
        x: 0,
        y: 0,
        width: 178,
        height: 44
      })
      await act(async () => {
        menu().move(300, 620)
      })
      expect(menu().child).equals('Out')
      const box = labelled('Outs')
      const space = box.parentElement!.parentElement as Laid
      at(space, { x: 12, y: 8, width: 180, height: 690 })
      await layOut(space, { x: 0, y: 0, width: 0, height: 0 })
      await layOut(box, { x: 0, width: 180, ...panel })
      for (const [index, key] of ['a', 'b', 'c', 'd'].entries())
        await layOut(labelled(key).parentElement as Laid, {
          x: 0,
          y: index * rowHeight,
          width: 178,
          height: rowHeight
        })
      const scroller =
        labelled('a').parentElement!.parentElement!.parentElement!
      return { menu, chosen, scroller, box }
    }

    it('stands where it always has when its rows are of the usual height, and never scrolls', async function () {
      // Four rows reckoned 45 tall, ending 8 above the button: top at 512.
      const { menu, chosen, scroller, box } = await opened(44, {
        y: 504,
        height: 178
      })
      const spacer = box.previousElementSibling!
      const look = window.getComputedStyle(spacer)
      expect(look.flexBasis).equals('504px')
      expect(look.flexShrink).equals('1')
      // It gives way before the panel does, which is as tall as its rows.
      expect(window.getComputedStyle(box).flexShrink).equals('0')
      expect(window.getComputedStyle(box).maxHeight).equals('690px')
      for (const [index, key] of ['a', 'b', 'c', 'd'].entries()) {
        const { x, y, width, height } = menu().rowRect(key)!
        expect({ x, y, width, height }).deep.equals({
          x: 13,
          y: 513 + index * 44,
          width: 178,
          height: 44
        })
      }
      // Held on its last row, by its bottom edge: there is nothing to scroll.
      await act(async () => {
        menu().move(100, 680)
      })
      await wait(100)
      expect(menu().hover).equals('d')
      expect(scroller.scrollTop).equals(0)
      expect(menu().rowRect('d')!.y).equals(645)
      await act(async () => {
        menu().end(100, 680)
      })
      expect(chosen).deep.equals(['d'])
    })

    it('grows from its row, and never from outside its own space when the row has scrolled out of it', async function () {
      const { menu, box } = await opened(230, { y: 0, height: 690 })
      const from = (): string =>
        box.parentElement!.style.transformOrigin.split(' ')[1]
      // The middle of a row at y 600, in a space that starts at y 8.
      expect(from()).equals('614px')
      const rowAt = async (y: number, over: number): Promise<void> => {
        await act(async () => {
          menu().setRow('Out', { x: 201, y, width: 178, height: 598 })
          menu().move(100, over)
        })
      }
      await rowAt(-223, 300)
      expect(menu().hover).equals('b')
      expect(from()).equals('0px')
      await rowAt(900, 100)
      expect(menu().hover).equals('a')
      expect(from()).equals('690px')
    })

    it('scrolls rows too tall for the room, and tests a drag where they have scrolled to', async function () {
      const { menu, chosen, scroller } = await opened(230, {
        y: 0,
        height: 690
      })
      // The last row starts below the list: the finger cannot be on it there.
      expect(menu().rowRect('d')!.y).equals(699)
      await act(async () => {
        menu().move(100, 710)
      })
      expect(menu().hover).equals(undefined)
      await act(async () => {
        scroller.scrollTop = 100
        scroller.dispatchEvent(new window.Event('scroll'))
      })
      // A drag reads how far it has scrolled as it tests a point.
      await act(async () => {
        menu().move(100, 630)
      })
      expect(menu().rowRect('d')!.y).equals(599)
      expect(menu().hover).equals('d')
      // The first row's end is still under the list's top, and not above it.
      await act(async () => {
        menu().move(100, 60)
      })
      expect(menu().hover).equals('a')
      await act(async () => {
        menu().move(100, 5)
      })
      expect(menu().hover).equals(undefined)
      await act(async () => {
        menu().move(100, 300)
        menu().end(100, 300)
      })
      expect(chosen).deep.equals(['b'])
    })

    it('takes the press from a row once the finger has moved too far for a tap, at either end of the list, and lets a tap choose', async function () {
      const { chosen, scroller } = await opened(230, { y: 0, height: 690 })
      const colour = (row: Laid): string =>
        window.getComputedStyle(row).backgroundColor
      // A phone chooses the row that still has the press when the finger
      // lifts, and a row is lit for as long as it has it.
      for (const { key, top, way } of [
        { key: 'a', top: 0, way: 1 },
        { key: 'd', top: 232, way: -1 }
      ]) {
        await act(async () => {
          scroller.scrollTop = top
          scroller.dispatchEvent(new window.Event('scroll'))
        })
        const row = labelled(key)
        const idle = colour(row)
        const send = responderMouse(row)
        const step = async (
          type: 'mousedown' | 'mousemove' | 'mouseup',
          y: number
        ): Promise<void> => {
          await act(async () => {
            send(type, [100, y])
          })
          await wait(80)
        }
        await step('mousedown', 300)
        const lit = colour(row)
        expect(lit, `${key} pressed`).not.equals(idle)
        // A finger rolls a little in a tap.
        await step('mousemove', 300 + 8 * way)
        expect(colour(row), `${key} after 8 points`).equals(lit)
        await step('mousemove', 300 + 12 * way)
        expect(colour(row), `${key} after 12 points`).equals(idle)
        // Back where it started, it is a swipe all the same.
        await step('mousemove', 300)
        expect(colour(row), `${key} back again`).equals(idle)
        await step('mouseup', 300)
        expect(scroller.scrollTop).equals(top)
      }
      expect(chosen).deep.equals([])
      await act(async () => {
        labelled('d').click()
      })
      expect(chosen).deep.equals(['d'])
    })

    it('scrolls while a finger is held near either end, and chooses the row brought under it', async function () {
      this.timeout(10000)
      const { menu, chosen, scroller } = await opened(230, {
        y: 0,
        height: 690
      })
      expect(menu().finger()).deep.equals({ x: 300, y: 620 })
      await act(async () => {
        menu().move(100, 690)
      })
      await wait(1500)
      // To the end of its 920 points in the 688 it shows, and no further.
      expect(scroller.scrollTop).equals(232)
      expect(menu().hover).equals('d')
      await act(async () => {
        menu().move(100, 20)
      })
      await wait(1500)
      expect(scroller.scrollTop).equals(0)
      expect(menu().hover).equals('a')
      await act(async () => {
        menu().move(100, 690)
      })
      await wait(1500)
      await act(async () => {
        menu().end(100, 690)
      })
      expect(chosen).deep.equals(['d'])
      expect(menu().finger()).equals(undefined)
    })

    /**
     * The menu's own panel, of four rows of `rowHeight` with Out at its top,
     * at x 200 to 380 and as `panel` says, dragged open or tapped.
     */
    async function openedLong(
      how: 'drag' | 'tap',
      rowHeight: number,
      panel: { y: number; height: number },
      dim?: string
    ): Promise<{
      menu: () => DropMenu
      chosen: string[]
      scroller: HTMLElement
    }> {
      let current: DropMenu | undefined
      const chosen: string[] = []
      const keys = ['Out', 'b', 'c', 'd']
      function Menu(): React.ReactElement {
        const menu = useDropMenu({
          disabled: false,
          childKeys: ['Out'],
          escape: false,
          onActive: () => undefined,
          canChoose: key => key !== dim,
          onChoose: key => chosen.push(key)
        })
        current = menu
        return (
          <DropMenuView
            menu={menu}
            label="Open"
            disabled={false}
            side="right"
            width={{ share: 0.5, less: 0, most: 180 }}
            // A drag lists them the other way up.
            rows={(how === 'drag' ? [...keys].reverse() : keys).map(key => ({
              key,
              label: key
            }))}
            submenus={{
              Out: { label: 'Outs', rows: [{ key: 'x', label: 'x' }] }
            }}
            panelLabel="Outcomes"
            dismissLabel="Dismiss"
            triggerStyle={{}}
          >
            {null}
          </DropMenuView>
        )
      }
      const host = document.createElement('div')
      document.body.appendChild(host)
      root = createRoot(host)
      await act(async () => {
        root!.render(<Menu />)
      })
      const menu = (): DropMenu => current!
      at(labelled('Open'), { x: 300, y: 720, width: 80, height: 60 })
      await act(async () => {
        if (how === 'tap') menu().toggle()
        else {
          menu().begin(340, 750)
          menu().move(340, 710)
        }
      })
      const box = labelled('Outcomes')
      at(box, { x: 200, width: 180, ...panel })
      await layOut(box, { x: 0, y: 0, width: 0, height: 0 })
      for (const [index, key] of keys.entries())
        await layOut(labelled(key).parentElement as Laid, {
          x: 0,
          y: index * rowHeight,
          width: 178,
          height: rowHeight
        })
      const scroller =
        labelled('b').parentElement!.parentElement!.parentElement!
      return { menu, chosen, scroller }
    }

    it('scrolls the menu’s own rows under a held finger as a submenu’s, and chooses the one drawn under it', async function () {
      const clock = installFrameClock(performance.now())
      try {
        const { menu, chosen, scroller } = await openedLong('drag', 230, {
          y: 8,
          height: 690
        })
        await act(async () => {
          clock.advance(32)
          menu().move(300, 690)
        })
        expect(menu().hover).equals('c')
        for (const ms of [16, 50, 8]) {
          const from = scroller.scrollTop
          await act(async () => {
            clock.frame(ms)
          })
          expect((scroller.scrollTop - from) / ms).closeTo(0.3125, 1e-6)
        }
        // The finger has not moved: 'd' starts at 690 of the content.
        expect(menu().hover).equals('d')
        await act(async () => {
          clock.advance(1600)
        })
        expect(scroller.scrollTop).equals(232)
        await act(async () => {
          menu().move(300, 689)
        })
        expect(menu().rowRect('d')!.y).equals(467)
        // Between the ends it stands still, and near the top it goes back.
        await act(async () => {
          menu().move(300, 400)
          clock.advance(160)
        })
        expect(scroller.scrollTop).equals(232)
        expect(menu().hover).equals('c')
        await act(async () => {
          menu().move(300, 20)
        })
        await act(async () => {
          clock.advance(1600)
        })
        expect(scroller.scrollTop).equals(0)
        expect(menu().hover).equals('Out')
        await act(async () => {
          menu().move(300, 690)
        })
        await act(async () => {
          clock.advance(1600)
        })
        await act(async () => {
          menu().end(300, 690)
        })
        expect(chosen).deep.equals(['d'])
      } finally {
        clock.restore()
      }
    })

    for (const how of ['let go on a row that cannot be chosen', 'cancelled'])
      it(`stops scrolling once a drag near an end is ${how}`, async function () {
        const clock = installFrameClock(performance.now())
        try {
          const { menu, chosen, scroller } = await openedLong(
            'drag',
            230,
            { y: 8, height: 690 },
            'c'
          )
          await act(async () => {
            clock.advance(32)
            menu().move(300, 690)
          })
          await act(async () => {
            clock.frame(16)
          })
          const top = scroller.scrollTop
          expect(top).greaterThan(0)
          const cancelled = how === 'cancelled'
          await act(async () => {
            if (cancelled) menu().cancel()
            else menu().end(300, 690)
          })
          await act(async () => {
            clock.advance(800)
          })
          expect(scroller.scrollTop).equals(top)
          expect(menu().open).equals(!cancelled)
          expect(chosen).deep.equals([])
          if (cancelled) return
          // The list is the finger's again: a swipe back is followed, and a
          // row is chosen from where it stands.
          await act(async () => {
            scroller.scrollTop = 2
            scroller.dispatchEvent(new window.Event('scroll'))
          })
          await swipeEnded(scroller, 'onScrollEndDrag', 2)
          expect(scroller.scrollTop).equals(2)
          expect(menu().rowRect('b')!.y).equals(237)
          await act(async () => {
            labelled('b').click()
          })
          expect(chosen).deep.equals(['b'])
        } finally {
          clock.restore()
        }
      })

    it('leaves the menu’s own rows still under a held finger where they fit', async function () {
      const { menu, chosen, scroller } = await openedLong('drag', 44, {
        y: 520,
        height: 178
      })
      await act(async () => {
        menu().move(300, 690)
      })
      await wait(100)
      expect(scroller.scrollTop).equals(0)
      expect(menu().hover).equals('d')
      await act(async () => {
        menu().end(300, 690)
      })
      expect(chosen).deep.equals(['d'])
    })

    it('opens a submenu beside its row where a swipe has left it', async function () {
      const { menu, scroller } = await openedLong('tap', 230, {
        y: 8,
        height: 690
      })
      await act(async () => {
        scroller.scrollTop = 100
        scroller.dispatchEvent(new window.Event('scroll'))
      })
      await act(async () => {
        menu().select('Out')
      })
      expect(menu().child).equals('Out')
      expect(menu().tops.Out).equals(-91)
    })

    it('scrolls as far as the time allows on each frame, late ones too, and chooses the row drawn under the finger', async function () {
      const { menu, chosen, scroller } = await opened(230, {
        y: 0,
        height: 690
      })
      // Its loop runs on real frames, until the next hands it to the clock.
      await wait(60)
      const clock = installFrameClock(performance.now())
      try {
        await wait(60)
        await act(async () => {
          menu().move(100, 690)
        })
        // Until a frame scrolls it, the finger is on the row it moved to.
        expect(menu().hover).equals('c')
        const speeds: number[] = []
        for (const ms of [16, 17, 50, 16, 8, 33]) {
          const from = scroller.scrollTop
          await act(async () => {
            clock.frame(ms)
          })
          speeds.push((scroller.scrollTop - from) / ms)
        }
        for (const speed of speeds) expect(speed).closeTo(0.3125, 1e-6)
        expect(menu().hover).equals('d')
        await act(async () => {
          clock.advance(192)
        })
        // 103.75 points down: 'd' starts at 690 of the content, which is at
        // y 595 now and was at 690 or so when it last came under the finger.
        expect(scroller.scrollTop).closeTo(103.75, 1e-6)
        await act(async () => {
          menu().move(100, 590)
        })
        expect(menu().hover).equals('c')
        await act(async () => {
          menu().move(100, 600)
        })
        expect(menu().hover).equals('d')
        // Off the end of the list it stands still.
        await act(async () => {
          clock.advance(160)
        })
        expect(scroller.scrollTop).closeTo(103.75, 1e-6)
        await act(async () => {
          menu().end(100, 600)
        })
        expect(chosen).deep.equals(['d'])
      } finally {
        clock.restore()
      }
    })
  })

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
  it('holds the finger on the submenu alone where it lies over the panel', async function () {
    const h = await harness()
    const held: Record<string, unknown> = {}
    const list = (panel: string): DropList => ({
      settle: () => undefined,
      hold: point => {
        held[panel] = point
      }
    })
    await act(async () => {
      h.menu().begin(250, 700)
      h.menu().move(250, 600)
    })
    lay(h.menu())
    const parent = { x: 200, y: 480, width: 100, height: 120 }
    const child = { x: 120, y: 540, width: 100, height: 80 }
    h.menu().setPanel('parent', parent, list('parent'))
    await act(async () => {
      h.menu().move(250, 580)
    })
    h.menu().setPanel('child', child, list('child'))
    for (const [x, panel, other] of [
      [250, 'parent', 'child'],
      [210, 'child', 'parent'],
      [130, 'child', 'parent']
    ] as const) {
      await act(async () => {
        h.menu().move(x, 570)
      })
      expect(held[panel], `${x}`).deep.equals({ x, y: 570 })
      expect(held[other], `${x}`).equals(undefined)
    }
    // The submenu leaves from under a still finger, and opens there again.
    h.menu().setPanel('child', undefined)
    expect(held.parent).deep.equals({ x: 130, y: 570 })
    h.menu().setPanel('child', child, list('child'))
    expect(held.parent).equals(undefined)
    expect(held.child).deep.equals({ x: 130, y: 570 })
  })
  it('lets go of the finger however the drag ends, and chooses from where the rows stand', async function () {
    const h = await harness()
    let held: unknown
    const panel = { x: 200, y: 480, width: 100, height: 120 }
    const list: DropList = {
      // Scrolled by 10 since its rows were last placed.
      settle: () => {
        h.menu().setRow('Single', { x: 200, y: 470, width: 100, height: 40 })
        h.menu().setRow('Dim', { x: 200, y: 510, width: 100, height: 40 })
      },
      hold: point => {
        held = point
      }
    }
    for (const [how, y, open, chosen] of [
      ['a row that cannot be chosen', 540, true, []],
      ['no row', 700, false, []],
      ['cancelled', 540, false, []],
      ['a row that can', 500, false, ['Single']]
    ] as const) {
      await act(async () => {
        h.menu().begin(250, 700)
        h.menu().move(250, 600)
      })
      lay(h.menu())
      h.menu().setPanel('parent', panel, list)
      await act(async () => {
        h.menu().move(250, 545)
      })
      expect(held, how).deep.equals({ x: 250, y: 545 })
      await act(async () => {
        if (how === 'cancelled') h.menu().cancel()
        else h.menu().end(250, y)
      })
      expect(held, how).equals(undefined)
      expect(h.menu().open, how).equals(open)
      expect(h.chosen, how).deep.equals(chosen)
      await act(async () => {
        h.menu().close()
      })
    }
  })
  it('stands a submenu level with its row as it opens, and draws nothing again while the list scrolls the row', async function () {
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
    expect(h.menu().tops.Out).equals(560)
    // A first move in place, after which React has nothing left to settle.
    await act(async () => {
      h.menu().move(249, 580)
    })
    const opened = h.menu()
    // Its list scrolls under the finger, still on the row.
    for (const y of [555, 550, 545]) {
      h.menu().setRow('Out', { x: 200, y, width: 100, height: 40 })
      await act(async () => {
        h.menu().move(248, 580)
      })
      // The hook hands out a new menu each time it is drawn.
      expect(h.menu(), `${y}`).equals(opened)
    }
    expect(h.menu().tops.Out).equals(560)
    layChild(h.menu())
    h.menu().setRow('Out', { x: 200, y: 500, width: 100, height: 40 })
    await act(async () => {
      h.menu().move(130, 560)
    })
    expect(h.menu().hover).equals('Caught')
    expect(h.menu().tops.Out).equals(560)
    // Closed and opened again, it stands level with its row where that is now.
    h.menu().setRow('Caught', undefined)
    h.menu().setRow('Thrown', undefined)
    h.menu().setPanel('child', undefined)
    await act(async () => {
      h.menu().end(130, 690)
    })
    await act(async () => {
      h.menu().begin(250, 700)
      h.menu().move(250, 600)
    })
    h.menu().setRow('Single', { x: 200, y: 420, width: 100, height: 40 })
    h.menu().setRow('Dim', { x: 200, y: 460, width: 100, height: 40 })
    await act(async () => {
      h.menu().move(250, 520)
    })
    expect(h.menu().child).equals('Out')
    expect(h.menu().tops.Out).equals(500)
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
