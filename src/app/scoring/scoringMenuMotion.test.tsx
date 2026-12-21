import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act, useLayoutEffect, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import {
  MENU_IN_MS,
  MENU_OUT_MS,
  settledHeight,
  settledTop,
  useMenuPanel,
  useMenuPanels
} from './scoringMenuMotion'

interface Played {
  frames: Keyframe[]
  options: KeyframeAnimationOptions
  end: () => void
  cancelled: boolean
}

describe('a web scoring menu panel’s way in and out', function () {
  let host: HTMLDivElement
  let root: Root
  let played: Played[]
  const animate = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    'animate'
  )
  const media = Object.getOwnPropertyDescriptor(window, 'matchMedia')
  /** Puts `value` in place of an object's property, for one test. */
  const stub = (on: object, name: string, value: unknown): void => {
    Object.defineProperty(on, name, {
      value,
      configurable: true,
      writable: true
    })
  }
  /** Gives back what `stub` replaced. */
  const restore = (
    on: object,
    name: string,
    was: PropertyDescriptor | undefined
  ): void => {
    if (was == null) Reflect.deleteProperty(on, name)
    else Object.defineProperty(on, name, was)
  }
  beforeEach(function () {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    played = []
    stub(
      HTMLElement.prototype,
      'animate',
      function (frames: Keyframe[], options: KeyframeAnimationOptions) {
        let end = (): void => undefined
        const one: Played = {
          frames,
          options,
          end: () => {
            end()
          },
          cancelled: false
        }
        played.push(one)
        return {
          finished: new Promise(resolve => {
            end = () => {
              resolve(undefined)
            }
          }),
          cancel: () => {
            one.cancelled = true
          }
        }
      }
    )
  })
  afterEach(async function () {
    await act(async () => {
      root.unmount()
    })
    host.remove()
    restore(HTMLElement.prototype, 'animate', animate)
    restore(window, 'matchMedia', media)
  })

  function Panel({ value }: { value?: string }): React.ReactElement | null {
    const panel = useRef<HTMLDivElement>(null)
    const drawn = useMenuPanel(value, panel, 'left bottom')
    if (drawn === undefined) return null
    return (
      <div ref={panel} data-testid="panel">
        {drawn}
      </div>
    )
  }
  const draw = async (value?: string): Promise<void> => {
    await act(async () => {
      root.render(<Panel value={value} />)
    })
  }
  const panel = (): HTMLElement | null =>
    host.querySelector<HTMLElement>('[data-testid="panel"]')

  it('grows in from its origin, and shrinks back out as it was before it goes', async function () {
    stub(window, 'matchMedia', () => ({ matches: false }))
    await draw('Ball')
    expect(panel()?.style.transformOrigin).equals('left bottom')
    expect(played).lengthOf(1)
    expect(played[0].options.duration).equals(MENU_IN_MS)
    expect(played[0].frames[0]).deep.equals({
      opacity: 0,
      transform: 'scale(0.92)'
    })
    await draw(undefined)
    // Going, it stays drawn with what it last had.
    expect(panel()?.textContent).equals('Ball')
    expect(played[0].cancelled).equals(true)
    expect(played[1].options.duration).equals(MENU_OUT_MS)
    expect(played[1].frames[1]).deep.equals({
      opacity: 0,
      transform: 'scale(0.92)'
    })
    await act(async () => {
      played[1].end()
    })
    expect(panel()).equals(null)
  })

  it('is laid out afresh once it has grown in, keeping its focus and scroll', async function () {
    await draw('Ball')
    const node = panel()
    if (node == null) throw new Error('no panel')
    node.style.display = 'flex'
    const row = document.createElement('button')
    node.appendChild(row)
    row.focus()
    let scrolled = 7
    Object.defineProperty(node, 'scrollTop', {
      configurable: true,
      get: () => scrolled,
      set: (value: number) => {
        scrolled = value
      }
    })
    // What the panel shows when the browser is made to lay it out.
    const laidOut: string[] = []
    const box = node.getBoundingClientRect.bind(node)
    node.getBoundingClientRect = () => {
      laidOut.push(node.style.display)
      return box()
    }
    await act(async () => {
      played[0].end()
    })
    expect(laidOut).deep.equals(['none'])
    expect(node.style.display).equals('flex')
    expect(node.scrollTop).equals(7)
    expect(document.activeElement).equals(row)
    expect(panel()?.textContent).equals('Ball')
  })

  it('only fades with Reduce Motion on, and comes back when asked again as it goes', async function () {
    await draw('Ball')
    expect(played[0].frames[0]).deep.equals({ opacity: 0 })
    await draw(undefined)
    await draw('Strike')
    expect(played[1].cancelled).equals(true)
    expect(played[2].options.duration).equals(MENU_IN_MS)
    await act(async () => {
      played[1].end()
    })
    expect(panel()?.textContent).equals('Strike')
  })

  describe('when one submenu takes another’s place', function () {
    const computed = Object.getOwnPropertyDescriptor(window, 'getComputedStyle')
    afterEach(function () {
      restore(window, 'getComputedStyle', computed)
    })
    let lead: HTMLElement | null = null
    function Submenus({
      value,
      top,
      hidden = false
    }: {
      value?: string
      top: number
      hidden?: boolean
    }): React.ReactElement | null {
      const panel = useRef<HTMLDivElement>(null)
      const drawn = useMenuPanels(value, top, panel, 'left top')
      useLayoutEffect(() => {
        lead = panel.current
      })
      // Its menu gone, as the More menu takes its submenus with it.
      if (hidden) return null
      return (
        <>
          {drawn.map(one => (
            <div
              key={one.value}
              ref={one.ref}
              data-submenu={one.value}
              aria-hidden={one.going}
              style={{ top: one.place }}
            >
              {one.value}
            </div>
          ))}
        </>
      )
    }
    const ask = async (
      value: string | undefined,
      top: number,
      hidden = false
    ): Promise<void> => {
      await act(async () => {
        root.render(<Submenus value={value} top={top} hidden={hidden} />)
      })
    }
    const submenu = (value: string): HTMLElement | null =>
      host.querySelector<HTMLElement>(`[data-submenu="${value}"]`)

    it('shrinks the old one back where it stood as the new one grows in', async function () {
      stub(window, 'matchMedia', () => ({ matches: false }))
      await ask('Base', 120)
      const base = submenu('Base')
      await act(async () => {
        played[0].end()
      })
      await ask('Hit', 300)
      // The old panel is the same node, still drawn where it stood, and on
      // its way out; the new one grows in where it is asked.
      expect(submenu('Base')).equals(base)
      expect(base?.style.top).equals('120px')
      expect(base?.getAttribute('aria-hidden')).equals('true')
      expect(submenu('Hit')?.style.top).equals('300px')
      expect(lead).equals(submenu('Hit'))
      const out = played.find(one => one.options.duration === MENU_OUT_MS)
      const grow = played[played.length - 1]
      expect(out?.frames).deep.equals([
        { opacity: 1, transform: 'none' },
        { opacity: 0, transform: 'scale(0.92)' }
      ])
      expect(out?.options.fill).equals('forwards')
      expect(grow.options.duration).equals(MENU_IN_MS)
      expect(grow.frames[0]).deep.equals({
        opacity: 0,
        transform: 'scale(0.92)'
      })
      expect(base?.style.transformOrigin).equals('left top')
      await act(async () => {
        out?.end()
      })
      expect(submenu('Base')).equals(null)
      expect(submenu('Hit')?.textContent).equals('Hit')
    })

    it('lets one already shrinking finish as another is asked', async function () {
      stub(window, 'matchMedia', () => ({ matches: true }))
      await ask('Base', 120)
      await act(async () => {
        played[0].end()
      })
      await ask(undefined, 120)
      expect(played[1].frames).deep.equals([
        { opacity: 1, transform: 'none' },
        { opacity: 0 }
      ])
      await ask('Hit', 300)
      // Its fade plays on, not cut short or begun again.
      expect(played[1].cancelled).equals(false)
      expect(played).lengthOf(3)
      expect(played[2].frames[0]).deep.equals({ opacity: 0 })
      expect(submenu('Base')?.style.top).equals('120px')
      await act(async () => {
        played[1].end()
      })
      expect(submenu('Base')).equals(null)
      expect(submenu('Hit')).not.equals(null)
    })

    it('turns one back from where it is drawn when it goes part way in', async function () {
      stub(window, 'matchMedia', () => ({ matches: false }))
      await ask('Base', 120)
      stub(window, 'getComputedStyle', () => ({
        opacity: '0.5',
        transform: 'matrix(0.96, 0, 0, 0.96, 0, 0)'
      }))
      await ask('Hit', 300)
      expect(played[0].cancelled).equals(true)
      expect(played[1].frames).deep.equals([
        { opacity: '0.5', transform: 'matrix(0.96, 0, 0, 0.96, 0, 0)' },
        { opacity: 0, transform: 'scale(0.92)' }
      ])
      expect(played[1].options.duration).equals(MENU_OUT_MS)
    })

    it('forgets one taken off the page with its menu as it goes', async function () {
      stub(window, 'matchMedia', () => ({ matches: false }))
      await ask('Base', 120)
      await ask(undefined, 120)
      await ask(undefined, 120, true)
      await ask('Hit', 300)
      expect(submenu('Base')).equals(null)
      expect(host.querySelectorAll('[data-submenu]')).lengthOf(1)
      expect(lead).equals(submenu('Hit'))
    })

    it('takes one away at once where the browser has no Web Animations', async function () {
      stub(HTMLElement.prototype, 'animate', undefined)
      await ask('Base', 120)
      await ask('Hit', 300)
      expect(submenu('Base')).equals(null)
      expect(submenu('Hit')).not.equals(null)
      expect(lead).equals(submenu('Hit'))
    })
  })

  it('goes at once where the browser has no Web Animations', async function () {
    stub(HTMLElement.prototype, 'animate', undefined)
    await draw('Ball')
    expect(panel()?.textContent).equals('Ball')
    await draw(undefined)
    expect(panel()).equals(null)
  })
})

describe('a scoring menu panel’s settled place', function () {
  const computed = Object.getOwnPropertyDescriptor(window, 'getComputedStyle')
  afterEach(function () {
    if (computed != null)
      Object.defineProperty(window, 'getComputedStyle', computed)
  })
  /** Draws every element at `transform`, as a panel mid-growth is. */
  const drawnAt = (transform: string): void => {
    Object.defineProperty(window, 'getComputedStyle', {
      value: () => ({ transform }),
      configurable: true,
      writable: true
    })
  }
  /** An element drawn in `rect`, inside `parent` when given. */
  const box = (rect: Partial<DOMRect>, parent?: HTMLElement): HTMLElement => {
    const node = document.createElement('div')
    node.getBoundingClientRect = () => rect as DOMRect
    parent?.appendChild(node)
    return node
  }

  it('reads a growing panel and its row where they will stand', function () {
    // A 300 px panel ending 600 px down, drawn at 0.92 from its bottom.
    drawnAt('matrix(0.92, 0, 0, 0.92, 0, 0)')
    const panel = box({ top: 324, bottom: 600, height: 276 })
    const row = box({ top: 600 - 0.92 * 200 }, panel)
    expect(settledHeight(panel)).closeTo(300, 1e-9)
    expect(settledTop(row, panel)).closeTo(400, 1e-9)
  })

  it('reads a standing panel and its row as they are drawn', function () {
    drawnAt('none')
    const panel = box({ top: 300.4, bottom: 600.4, height: 300 })
    const row = box({ top: 400.6 }, panel)
    expect(settledHeight(panel)).equals(300)
    expect(settledTop(row, panel)).equals(400.6)
  })

  it('reads a row outside the panel as it is drawn', function () {
    drawnAt('matrix(0.92, 0, 0, 0.92, 0, 0)')
    const row = box({ top: 42 })
    expect(settledTop(row, null)).equals(42)
    expect(settledTop(row, box({ bottom: 600 }))).equals(42)
  })
})
