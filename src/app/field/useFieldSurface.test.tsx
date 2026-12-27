import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { watchOverscroll } from '../../test/overscrollStyle'
import type { Insets } from '../platform/insets'
import {
  useFieldInsets,
  useFieldSurface,
  usePullContained
} from './useFieldSurface'

/**
 * What the browser computes for the probe's `env()` padding: jsdom knows no
 * safe area, so the test says what a phone's browser would.
 */
let safeArea: Record<string, string> | null = null
const original = Object.getOwnPropertyDescriptor(window, 'getComputedStyle')
const computed = window.getComputedStyle.bind(window)

describe('field insets', function () {
  let root: Root | undefined
  let host: HTMLElement | undefined
  let seen: Insets[] = []
  beforeEach(function () {
    seen = []
    safeArea = null
    window.getComputedStyle = (element, pseudo) => {
      const style = computed(element, pseudo)
      if (safeArea == null || !element.hasAttribute('data-field-insets'))
        return style
      const area = safeArea
      return new Proxy(style, {
        get: (target, key) =>
          typeof key === 'string' && key in area
            ? area[key]
            : (Reflect.get(target, key) as unknown)
      })
    }
  })
  afterEach(async function () {
    if (original == null) Reflect.deleteProperty(window, 'getComputedStyle')
    else Object.defineProperty(window, 'getComputedStyle', original)
    await act(async () => {
      root?.unmount()
    })
    host?.remove()
    root = undefined
    host = undefined
  })

  function Probe(): null {
    seen.push(useFieldInsets())
    return null
  }
  async function render(): Promise<void> {
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(<Probe />)
    })
  }

  it('reads the four safe-area insets from its probe', async function () {
    safeArea = {
      paddingTop: '59px',
      paddingBottom: '34px',
      paddingLeft: '0px',
      paddingRight: '0px'
    }
    await render()
    expect(seen.at(-1)).deep.equals({ top: 59, bottom: 34, left: 0, right: 0 })
    // The probe asks the browser for each inset, and draws nothing.
    const probe = document.querySelector<HTMLElement>('[data-field-insets]')
    expect(probe?.getAttribute('style')).includes(
      'padding-top: var(--field-inset-top, env(safe-area-inset-top, 0px))'
    )
    expect(probe?.getAttribute('style')).includes('visibility: hidden')
  })

  it('reads them again when the window resizes or turns', async function () {
    safeArea = {
      paddingTop: '59px',
      paddingBottom: '34px',
      paddingLeft: '0px',
      paddingRight: '0px'
    }
    await render()
    const first = seen.at(-1)
    // The same insets again are the same value.
    await act(async () => {
      window.dispatchEvent(new window.Event('resize'))
    })
    expect(seen.at(-1)).equals(first)
    safeArea = {
      paddingTop: '0px',
      paddingBottom: '21px',
      paddingLeft: '59px',
      paddingRight: '47px'
    }
    await act(async () => {
      window.dispatchEvent(new window.Event('resize'))
    })
    expect(seen.at(-1)).deep.equals({ top: 0, bottom: 21, left: 59, right: 47 })
    safeArea = { ...safeArea, paddingBottom: '0px' }
    await act(async () => {
      window.dispatchEvent(new window.Event('orientationchange'))
    })
    expect(seen.at(-1)).deep.equals({ top: 0, bottom: 0, left: 59, right: 47 })
  })

  it('reads them again on the next frame, once the browser has applied the cover viewport', async function () {
    // The first read comes before the browser applies `viewport-fit=cover`.
    await render()
    expect(seen.at(-1)).deep.equals({ top: 0, bottom: 0, left: 0, right: 0 })
    safeArea = {
      paddingTop: '59px',
      paddingBottom: '34px',
      paddingLeft: '0px',
      paddingRight: '0px'
    }
    await act(async () => {
      await new Promise(resolve => window.requestAnimationFrame(resolve))
    })
    expect(seen.at(-1)).deep.equals({ top: 59, bottom: 34, left: 0, right: 0 })
  })

  it('reads them again when the visual viewport resizes', async function () {
    const viewport = new window.EventTarget()
    const descriptor = Object.getOwnPropertyDescriptor(window, 'visualViewport')
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      value: viewport
    })
    try {
      await render()
      await act(async () => {
        await new Promise(resolve => window.requestAnimationFrame(resolve))
      })
      safeArea = {
        paddingTop: '0px',
        paddingBottom: '21px',
        paddingLeft: '59px',
        paddingRight: '47px'
      }
      await act(async () => {
        viewport.dispatchEvent(new window.Event('resize'))
      })
      expect(seen.at(-1)).deep.equals({
        top: 0,
        bottom: 21,
        left: 59,
        right: 47
      })
      await act(async () => {
        root?.unmount()
      })
      root = undefined
      // Gone with the screen: the viewport's resize reads nothing more.
      const count = seen.length
      safeArea = { ...safeArea, paddingTop: '59px' }
      viewport.dispatchEvent(new window.Event('resize'))
      expect(seen).length(count)
    } finally {
      if (descriptor == null) Reflect.deleteProperty(window, 'visualViewport')
      else Object.defineProperty(window, 'visualViewport', descriptor)
    }
  })

  it('gives zeros in a browser with no env()', async function () {
    await render()
    expect(seen.at(-1)).deep.equals({ top: 0, bottom: 0, left: 0, right: 0 })
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    // Gone with the screen, and deaf to the window.
    expect(document.querySelector('[data-field-insets]')).equals(null)
  })
})

describe('a page that contains the pull', function () {
  let root: Root
  let host: HTMLElement
  let overscroll: ReturnType<typeof watchOverscroll>
  beforeEach(function () {
    overscroll = watchOverscroll()
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })
  afterEach(async function () {
    await act(async () => {
      root.unmount()
    })
    host.remove()
    overscroll.restore()
  })
  const render = async (element: React.ReactElement): Promise<void> => {
    await act(async () => {
      root.render(element)
    })
  }
  function Page({ active }: { active: boolean }): null {
    usePullContained(active)
    return null
  }

  it('stops the vertical overscroll, and restores it when it ends and on unmount', async function () {
    document.documentElement.style.overscrollBehaviorY = 'contain'
    await render(<Page active={false} />)
    expect(overscroll.axes().y).equals('contain')
    await render(<Page active />)
    expect(overscroll.axes().y).equals('none')
    await render(<Page active={false} />)
    expect(overscroll.axes().y).equals('contain')
    await render(<Page active />)
    expect(overscroll.axes().y).equals('none')
    await render(<></>)
    expect(overscroll.axes().y).equals('contain')
  })

  it('leaves the viewport, the body, the toolbar colour and the horizontal axis alone', async function () {
    const metas = ['viewport', 'theme-color'].map(name => {
      const meta = document.createElement('meta')
      meta.name = name
      meta.content = `the page's ${name}`
      document.head.prepend(meta)
      return meta
    })
    const seen = (): unknown => ({
      metas: metas.map(meta => meta.content),
      body: document.body.getAttribute('style'),
      html: document.documentElement.className,
      background: document.documentElement.style.backgroundColor,
      touch: document.documentElement.style.touchAction,
      x: overscroll.axes().x
    })
    try {
      const before = seen()
      await render(<Page active />)
      expect(overscroll.axes().y).equals('none')
      expect(seen()).deep.equals(before)
    } finally {
      for (const meta of metas) meta.remove()
    }
  })

  it('trades places with the scoring surface, each restoring before the other sets', async function () {
    function Scoring({ active }: { active: boolean }): null {
      useFieldSurface('scoring', active)
      return null
    }
    // As in the shell: the page's hook above, the scoring screen beneath it.
    function Shell({ player }: { player: boolean }): React.ReactElement {
      usePullContained(player)
      return <Scoring active={!player} />
    }
    await render(<Shell player={false} />)
    expect(overscroll.axes()).deep.equals({ x: 'none', y: 'none' })
    overscroll.writes.length = 0
    await render(<Shell player />)
    expect(overscroll.writes).deep.equals([
      ['overscrollBehavior', ''],
      ['overscrollBehaviorY', 'none']
    ])
    expect(overscroll.axes()).deep.equals({ x: '', y: 'none' })
    overscroll.writes.length = 0
    await render(<Shell player={false} />)
    expect(overscroll.writes).deep.equals([
      ['overscrollBehaviorY', ''],
      ['overscrollBehavior', 'none']
    ])
    expect(overscroll.axes()).deep.equals({ x: 'none', y: 'none' })
  })
})

describe('the scorer on a page Safari has scrolled', function () {
  const OFFSET = '--scoring-viewport-offset'
  const CARRY = '--scoring-viewport-carry'
  const { style } = document.documentElement
  const offset = (): string => style.getPropertyValue(OFFSET)
  const saved = {
    scrollY: Object.getOwnPropertyDescriptor(window, 'scrollY'),
    visualViewport: Object.getOwnPropertyDescriptor(window, 'visualViewport')
  }
  let root: Root
  let host: HTMLElement
  let viewport: EventTarget | undefined
  beforeEach(function () {
    viewport = new window.EventTarget()
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      get: () => viewport
    })
    scrolled(0)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })
  afterEach(async function () {
    await act(async () => {
      root.unmount()
    })
    host.remove()
    for (const key of ['scrollY', 'visualViewport'] as const) {
      const descriptor = saved[key]
      if (descriptor == null) Reflect.deleteProperty(window, key)
      else Object.defineProperty(window, key, descriptor)
    }
  })
  function scrolled(value: number): void {
    Object.defineProperty(window, 'scrollY', { configurable: true, value })
  }
  /** Scrolls the page to `value`, which `target` tells of by a `type` event. */
  function move(
    value: number,
    target: EventTarget = window,
    type = 'scroll'
  ): void {
    scrolled(value)
    target.dispatchEvent(new window.Event(type))
  }
  /** Runs `body` and gives the offsets written meanwhile. */
  function writesDuring(body: () => void): string[] {
    const writes: string[] = []
    const write = style.setProperty.bind(style)
    Object.defineProperty(style, 'setProperty', {
      configurable: true,
      value: (name: string, value: string) => {
        if (name === OFFSET) writes.push(value)
        write(name, value)
      }
    })
    try {
      body()
    } finally {
      Reflect.deleteProperty(style, 'setProperty')
    }
    return writes
  }
  function Surface({
    mode = 'scoring',
    active = true,
    as: Root = 'div'
  }: {
    mode?: 'field' | 'scoring' | 'contained'
    active?: boolean
    as?: 'div' | 'main'
  }): React.ReactElement {
    const { ref, root: surface } = useFieldSurface(mode, active)
    return (
      <Root
        ref={ref as unknown as React.Ref<HTMLDivElement>}
        style={surface as React.CSSProperties}
      />
    )
  }
  const render = async (element: React.ReactElement): Promise<void> => {
    await act(async () => {
      root.render(element)
    })
  }

  it('follows the scroll from its first paint, by the window and the visual viewport', async function () {
    scrolled(103)
    await render(<Surface />)
    expect(offset()).equals('103px')
    for (const target of [window, viewport!])
      for (const type of ['resize', 'scroll'])
        for (const value of [119, 103, 0]) {
          move(value, target, type)
          expect(offset(), type).equals(`${value}px`)
        }
  })

  it('takes a page pulled past its top as not scrolled, and writes only changes', async function () {
    await render(<Surface />)
    expect(
      writesDuring(() => {
        move(-40)
        move(103)
        move(103, viewport)
        move(103, window, 'resize')
        move(-12)
      })
    ).deep.equals(['103px', '0px'])
    expect(offset()).equals('0px')
  })

  it('goes on following under a page pushed over it', async function () {
    const html = document.documentElement
    scrolled(103)
    await render(<Surface />)
    await render(<Surface active={false} />)
    expect(html.classList.contains('scoring-viewport')).equals(false)
    expect(offset()).equals('103px')
    move(44)
    expect(offset()).equals('44px')
    await render(<Surface />)
    expect(html.classList.contains('scoring-viewport')).equals(true)
    expect(offset()).equals('44px')
  })

  it('leaves nothing behind, and no other surface sets it', async function () {
    scrolled(103)
    await render(<Surface />)
    expect(offset()).equals('103px')
    await render(<></>)
    expect(offset()).equals('')
    const events = (): void => {
      for (const target of [window, viewport!])
        for (const type of ['resize', 'scroll'])
          move(window.scrollY + 1, target, type)
    }
    expect(writesDuring(events)).deep.equals([])
    for (const mode of ['field', 'contained'] as const) {
      await render(<Surface mode={mode} />)
      expect(writesDuring(events)).deep.equals([])
      expect(offset()).equals('')
    }
  })

  it('keeps the offset for a second scorer when the first has gone', async function () {
    const first = <Surface key="first" active={false} />
    const second = <Surface key="second" />
    scrolled(103)
    await render(<>{[first]}</>)
    await render(<>{[first, second]}</>)
    await render(<>{[second]}</>)
    expect(offset()).equals('103px')
    move(119)
    expect(offset()).equals('119px')
    await render(<></>)
    expect(offset()).equals('')
  })

  it('follows by the window alone in a browser with no visual viewport', async function () {
    viewport = undefined
    await render(<Surface />)
    move(119, window, 'resize')
    expect(offset()).equals('119px')
    move(103)
    expect(offset()).equals('103px')
    await render(<></>)
    expect(offset()).equals('')
  })

  it('moves the scorer down by the offset, under a band of grass, and holds its fixed layers', async function () {
    const styles: Record<string, Record<string, unknown>> = {}
    function Style({
      mode
    }: {
      mode: 'field' | 'scoring' | 'contained'
    }): null {
      styles[mode] = { ...useFieldSurface(mode).root }
      return null
    }
    await render(
      <>
        <Style mode="scoring" />
        <Style mode="field" />
        <Style mode="contained" />
      </>
    )
    expect(styles.scoring).includes({
      top: `var(${OFFSET}, 0px)`,
      left: 0,
      right: 0,
      contain: 'paint',
      // Its own box again, higher by the offset, and by the carry both ways.
      boxShadow:
        `0 calc(-1 * (var(${OFFSET}, 0px) + var(${CARRY}, 0px))) 0 0 #4f7938, ` +
        `0 var(${CARRY}, 0px) 0 0 #4f7938`
    })
    expect(styles.scoring).not.has.property('inset')
    for (const mode of ['field', 'contained']) {
      expect(styles[mode].inset).equals(0)
      expect(styles[mode]).not.has.any.keys('top', 'contain', 'boxShadow')
    }
  })

  it('gives where the scorer stands and how it is filled apart, for views that fade over each other there', async function () {
    let surface: ReturnType<typeof useFieldSurface>
    function Read(): null {
      surface = useFieldSurface('scoring')
      return null
    }
    await render(<Read />)
    const { root: whole, place, fill } = surface!
    // Only the place follows the scroll, so what fills it is moved once.
    expect(place).includes({ top: `var(${OFFSET}, 0px)` })
    expect(fill).includes({ position: 'absolute', inset: 0 })
    expect(fill).not.has.property('top')
    // The place clips nothing: the strip above belongs to what fills it.
    expect(place).not.has.any.keys('contain', 'overflow', 'boxShadow')
    const { position, inset, ...drawn } = fill as Record<string, unknown>
    expect(drawn).has.any.keys('boxShadow')
    expect({ ...place, ...drawn }).deep.equals(whole)
  })

  describe('as the toolbar slides', function () {
    interface Carried {
      element: HTMLElement
      fill?: string
      frames: number[]
      duration: number
      startTime?: number
      cancelled: boolean
      onfinish?: () => void
    }
    const html = document.documentElement
    const carried: Carried[] = []
    const carry = (): string => style.getPropertyValue(CARRY)
    let resizes = 0
    const resized = (): void => {
      resizes += 1
    }
    beforeEach(function () {
      carried.length = 0
      resizes = 0
      layout(641)
      Object.defineProperty(HTMLElement.prototype, 'animate', {
        configurable: true,
        value(
          this: HTMLElement,
          frames: Array<{ transform: string }>,
          duration: number
        ) {
          const animation: Carried & {
            cancel: () => void
            effect: { updateTiming: (timing: { fill: string }) => void }
          } = {
            element: this,
            effect: {
              updateTiming: ({ fill }) => {
                animation.fill = fill
              }
            },
            frames: frames.map(({ transform }) =>
              Number(/^translateY\((.+)px\)$/.exec(transform)?.[1])
            ),
            duration,
            cancelled: false,
            cancel: () => {
              animation.cancelled = true
            }
          }
          carried.push(animation)
          return animation
        }
      })
      window.addEventListener('resize', resized)
    })
    afterEach(function () {
      window.removeEventListener('resize', resized)
      Reflect.deleteProperty(HTMLElement.prototype, 'animate')
      Reflect.deleteProperty(html, 'clientHeight')
      Reflect.deleteProperty(html, 'clientWidth')
    })
    /** The phone turns: the page's width changes too. */
    function turn(width: number, height: number): void {
      Object.defineProperty(html, 'clientWidth', {
        configurable: true,
        value: width
      })
      layout(height)
    }
    /** Waits out the time after which the page is at rest. */
    const still = async (ms = 400): Promise<void> => {
      await new Promise(resolve => setTimeout(resolve, ms))
    }
    function layout(value: number): void {
      Object.defineProperty(html, 'clientHeight', {
        configurable: true,
        value
      })
    }
    /** The toolbar hides or shows: the page's height and scroll both change. */
    function toolbar(height: number, scroll: number): void {
      layout(height)
      move(scroll)
    }

    it('starts a hide where the scorer was, and holds it for the second step', async function () {
      await render(<Surface />)
      toolbar(852, 119)
      expect(offset()).equals('119px')
      expect(carried).has.length(1)
      const [{ frames, duration }] = carried
      expect(duration).equals(1020)
      expect(frames[0]).equals(-135)
      expect(frames.at(-1)).equals(0)
      // Safari's slide is over, and the scorer waits in its last place.
      expect(frames[40]).closeTo(-16, 0.1)
      expect(frames.every((y, i) => i === 0 || y >= frames[i - 1])).equals(true)
      expect(carry()).equals('135px')
      move(103)
      expect(offset()).equals('103px')
      expect(carried).has.length(1)
      expect(carried[0].cancelled).equals(true)
      expect(carry()).equals('')
      // The menus measure again, once, without the transform.
      expect(resizes).equals(1)
      move(100)
      expect(carried).has.length(1)
      expect(resizes).equals(1)
    })

    it('lets the hold go when no second step comes', async function () {
      await render(<Surface />)
      toolbar(852, 119)
      carried[0].onfinish?.()
      expect(carry()).equals('')
      expect(resizes).equals(1)
      move(103)
      expect(carried).has.length(1)
    })

    it('eases what another second step leaves, and drops the hold for a scroll', async function () {
      await render(<Surface />)
      toolbar(852, 119)
      move(97)
      expect(carried).has.length(2)
      expect(carried[0].cancelled).equals(true)
      expect(carried[1].duration).equals(420)
      expect(carried[1].frames[0]).equals(6)
      expect(carried[1].frames.at(-1)).equals(0)
      expect(carry()).equals('6px')
      expect(resizes).equals(0)
      carried[1].onfinish?.()
      expect(resizes).equals(1)
      toolbar(641, 0)
      toolbar(852, 119)
      expect(carried).has.length(4)
      move(322)
      expect(carried).has.length(4)
      expect(carried[3].cancelled).equals(true)
      expect(carry()).equals('')
    })

    it('carries a show down, its band taller until it ends', async function () {
      layout(852)
      scrolled(103)
      await render(<Surface />)
      expect(carry()).equals('')
      toolbar(641, 0)
      const [{ frames, duration }] = carried
      expect(duration).equals(420)
      expect(frames[0]).equals(103)
      expect(frames.at(-1)).equals(0)
      expect(carry()).equals('103px')
      carried[0].onfinish?.()
      expect(carry()).equals('')
      expect(resizes).equals(1)
      expect(carried).has.length(1)
    })

    it('makes the app shell taller for the first 0.1 s of a show only', async function () {
      const foot = (): string =>
        style.getPropertyValue('--scoring-viewport-foot')
      await render(<Surface />)
      toolbar(852, 119)
      expect(foot()).equals('')
      move(103)
      toolbar(641, 0)
      expect(foot()).equals('103px')
      await new Promise(resolve => setTimeout(resolve, 130))
      expect(foot()).equals('')
      // The carry goes on.
      expect(carry()).equals('103px')
      expect(carried.at(-1)?.cancelled).equals(false)
      // Scoring left at once leaves nothing behind either.
      toolbar(852, 119)
      move(103)
      toolbar(641, 0)
      expect(foot()).equals('103px')
      await render(<></>)
      expect(foot()).equals('')
    })

    it('holds the insets through a show, and lets them go after it', async function () {
      const area: Record<string, string> = {
        'padding-top': '0px',
        'padding-bottom': '0px',
        'padding-left': '47px',
        'padding-right': '0px'
      }
      const held = (): string[] =>
        ['top', 'bottom', 'left', 'right'].map(side =>
          style.getPropertyValue(`--field-inset-${side}`)
        )
      const none = ['', '', '', '']
      function Insets(): null {
        useFieldInsets()
        return null
      }
      const computedStyle = Object.getOwnPropertyDescriptor(
        window,
        'getComputedStyle'
      )
      const read = window.getComputedStyle.bind(window)
      Object.defineProperty(window, 'getComputedStyle', {
        configurable: true,
        value: (element: Element, pseudo?: string | null) =>
          element.hasAttribute('data-field-insets')
            ? { getPropertyValue: (name: string) => area[name] }
            : read(element, pseudo)
      })
      try {
        await render(
          <>
            <Surface />
            <Insets />
          </>
        )
        toolbar(852, 119)
        expect(held()).deep.equals(none)
        move(103)
        toolbar(641, 0)
        // What Safari gives for a moment as its toolbar comes back.
        area['padding-bottom'] = '34px'
        move(0, viewport, 'resize')
        expect(held()).deep.equals(['0px', '0px', '47px', '0px'])
        carried.at(-1)?.onfinish?.()
        expect(held()).deep.equals(none)
        // At rest again, with an inset of its own that is not Safari's moment.
        area['padding-bottom'] = '5px'
        toolbar(852, 119)
        move(103)
        await new Promise(resolve => setTimeout(resolve, 400))
        // This time the moment has begun before the page is told of the show.
        area['padding-bottom'] = '34px'
        move(103, viewport, 'resize')
        expect(held()).deep.equals(none)
        toolbar(641, 0)
        expect(held()).deep.equals(['0px', '5px', '47px', '0px'])
        // What is read while the scorer is carried is not taken for rest.
        move(0, viewport, 'resize')
        await new Promise(resolve => setTimeout(resolve, 400))
        carried.at(-1)?.onfinish?.()
        toolbar(852, 119)
        move(103)
        toolbar(641, 0)
        expect(held()).deep.equals(['0px', '5px', '47px', '0px'])
        // The insets at rest were those of the phone as it was before a turn.
        carried.at(-1)?.onfinish?.()
        area['padding-top'] = '20px'
        turn(852, 341)
        move(0, window, 'resize')
        toolbar(393, 119)
        move(103)
        toolbar(341, 0)
        expect(held()).deep.equals(['20px', '34px', '47px', '0px'])
      } finally {
        if (computedStyle == null)
          Reflect.deleteProperty(window, 'getComputedStyle')
        else Object.defineProperty(window, 'getComputedStyle', computedStyle)
      }
    })

    it('carries nothing else', async function () {
      // Scoring opens on a scrolled page, and the page grows under it.
      layout(793)
      scrolled(44)
      await render(<Surface />)
      toolbar(852, 103)
      // A page is pushed over it.
      toolbar(793, 44)
      await render(<Surface active={false} />)
      toolbar(641, 0)
      toolbar(793, 44)
      toolbar(641, 0)
      await render(<Surface />)
      // A keyboard scrolls a page of the same height, or of one that changed
      // at offset 0, as in Safari's other layouts.
      move(219)
      move(0)
      layout(800)
      const input = document.createElement('input')
      host.append(input)
      input.focus()
      move(219)
      move(0)
      input.remove()
      // Too small a step for the toolbar's.
      toolbar(641, 12)
      expect(offset()).equals('12px')
      expect(carried).deep.equals([])
      expect(resizes).equals(0)
    })

    it('holds its first frame until it begins, from just before the page is drawn', async function () {
      await render(<Surface />)
      toolbar(852, 119)
      // What the step's own events measure is the scorer's place.
      expect(carried[0].fill).equals(undefined)
      await new Promise(resolve => window.requestAnimationFrame(resolve))
      expect(carried[0].fill).equals('backwards')
    })

    it('does not take a turn of the phone for the toolbar', async function () {
      turn(393, 852)
      scrolled(103)
      await render(<Surface />)
      turn(852, 393)
      move(0)
      expect(offset()).equals('0px')
      turn(393, 852)
      move(103)
      expect(offset()).equals('103px')
      // The page's size and its scroll may come one after the other.
      turn(852, 393)
      move(103, window, 'resize')
      move(0)
      expect(offset()).equals('0px')
      expect(carried).deep.equals([])
      // The toolbar is carried as before.
      toolbar(341, 103)
      expect(carried).has.length(1)
    })

    it('does not take a scroll for the toolbar long after the page has changed its height', async function () {
      await render(<Surface />)
      layout(800)
      move(0, window, 'resize')
      await still()
      move(219)
      expect(offset()).equals('219px')
      expect(carried).deep.equals([])
    })

    it('goes on in the element that takes the place of the one it began in', async function () {
      await render(<Surface />)
      toolbar(852, 119)
      carried[0].startTime = 500
      await render(<Surface />)
      expect(carried).has.length(1)
      await render(<Surface as="main" />)
      expect(carried).has.length(2)
      const [before, after] = carried
      expect(before.cancelled).equals(true)
      expect(after.element).equals(host.firstElementChild)
      expect(after.frames).deep.equals(before.frames)
      expect(after.duration).equals(before.duration)
      expect(after.startTime).equals(500)
      expect(carry()).equals('135px')
      // The second step takes the hold's place there.
      move(103)
      expect(after.cancelled).equals(true)
      expect(carry()).equals('')
      expect(resizes).equals(1)
      // With nothing under way there is nothing to hand on.
      await render(<Surface />)
      expect(carried).has.length(2)
    })

    it('is not ended by another scorer that leaves meanwhile', async function () {
      const other = <Surface key="other" active={false} />
      const scorer = <Surface key="scorer" />
      await render(<>{[other, scorer]}</>)
      toolbar(852, 119)
      expect(carried).has.length(1)
      await render(<>{[scorer]}</>)
      expect(carried[0].cancelled).equals(false)
      expect(carry()).equals('135px')
    })

    describe('and a keyboard', function () {
      let first: HTMLInputElement
      let second: HTMLInputElement
      beforeEach(async function () {
        layout(852)
        scrolled(103)
        await render(<Surface />)
        first = document.createElement('input')
        second = document.createElement('input')
        document.body.append(first, second)
        first.focus()
      })
      afterEach(function () {
        first.remove()
        second.remove()
      })

      it('leaves the scorer to go with the page, and back', async function () {
        const writes = writesDuring(() => {
          move(322)
          move(171)
          first.blur()
          move(150)
          move(103)
        })
        await still()
        expect(writes).deep.equals([])
        expect(offset()).equals('103px')
        expect(carried).deep.equals([])
        // It follows again.
        move(110)
        expect(offset()).equals('110px')
      })

      it('eases the scorer to where the page rests after it', async function () {
        move(322)
        move(171)
        first.blur()
        expect(offset()).equals('103px')
        await still()
        expect(offset()).equals('171px')
        expect(carried).has.length(1)
        expect(carried[0].frames[0]).equals(-68)
        expect(carried[0].frames.at(-1)).equals(0)
        expect(carried[0].duration).equals(420)
      })

      it('waits on while a second field takes the focus', async function () {
        move(322)
        second.focus()
        await still()
        move(171)
        expect(offset()).equals('103px')
        // A field that goes away with its sheet may tell nobody.
        second.remove()
        move(103)
        await still()
        expect(offset()).equals('103px')
        expect(carried).deep.equals([])
      })

      it('carries a toolbar that moves as the field is left', async function () {
        move(322)
        first.blur()
        toolbar(641, 0)
        expect(offset()).equals('0px')
        expect(carried).has.length(1)
        expect(carried[0].frames[0]).equals(103)
        await still()
        expect(carried).has.length(1)
      })

      it('eases to a toolbar that moved while the field had the focus', async function () {
        move(322)
        toolbar(641, 0)
        expect(offset()).equals('103px')
        expect(carried).deep.equals([])
        first.blur()
        await still()
        expect(offset()).equals('0px')
        expect(carried).has.length(1)
        expect(carried[0].frames[0]).equals(103)
      })

      it('follows again once a field has gone from a page that stays still', async function () {
        toolbar(641, 0)
        await still()
        expect(offset()).equals('103px')
        first.remove()
        await still(800)
        expect(offset()).equals('0px')
        expect(carried).has.length(1)
        expect(carried[0].frames[0]).equals(103)
      })

      it('takes the step at once under a pushed page', async function () {
        move(322)
        await render(<Surface active={false} />)
        first.blur()
        await still()
        expect(offset()).equals('322px')
        expect(carried).deep.equals([])
      })

      it('writes nothing once scoring is left', async function () {
        move(322)
        first.blur()
        await render(<></>)
        await still()
        expect(offset()).equals('')
        expect(carried).deep.equals([])
      })
    })

    it('begins with the frame after the step, however late that is drawn', async function () {
      const timeline = Object.getOwnPropertyDescriptor(document, 'timeline')
      Object.defineProperty(document, 'timeline', {
        configurable: true,
        value: { currentTime: 1000 }
      })
      try {
        await render(<Surface />)
        toolbar(852, 119)
        expect(carried[0].startTime).closeTo(1016.7, 0.1)
      } finally {
        if (timeline == null) Reflect.deleteProperty(document, 'timeline')
        else Object.defineProperty(document, 'timeline', timeline)
      }
    })

    it('is dropped when scoring is left', async function () {
      await render(<Surface />)
      toolbar(852, 119)
      await render(<></>)
      expect(carried[0].cancelled).equals(true)
      expect(carry()).equals('')
      expect(offset()).equals('')
      expect(resizes).equals(0)
    })

    it('takes the step at once in a browser that cannot animate', async function () {
      Reflect.deleteProperty(HTMLElement.prototype, 'animate')
      await render(<Surface />)
      toolbar(852, 119)
      expect(offset()).equals('119px')
      expect(carry()).equals('')
      move(103)
      expect(offset()).equals('103px')
      expect(resizes).equals(0)
    })
  })

  it('makes the app shell taller by the offset, and by the foot of a show, only while scoring owns the viewport', function () {
    const template = readFileSync(resolve('src/app/web/index.html'), 'utf8')
    const rules = Array.from(
      template
        .replaceAll(/\/\*[\s\S]*?\*\//g, '')
        .matchAll(/([^{}]+)\{([^{}]*)\}/g),
      ([, selector, body]) => ({
        selector: selector.trim().replaceAll(/\s+/g, ' '),
        body
      })
    )
    const shared = rules.findIndex(
      ({ selector }) =>
        selector === 'html.scoring-viewport body, html.scoring-viewport #root'
    )
    const offsets = rules.flatMap(({ body }, index) =>
      body.includes(OFFSET) ? [index] : []
    )
    expect(shared).at.least(0)
    expect(offsets).has.length(1)
    // The two selectors weigh the same, so the later rule is the one used.
    expect(offsets[0]).greaterThan(shared)
    expect(rules[offsets[0]].selector).equals('html.scoring-viewport #root')
    expect(rules[offsets[0]].body).matches(
      /height: calc\(\s*var\(--scoring-viewport-height\) \+ var\(--scoring-viewport-offset, 0px\) \+\s*var\(--scoring-viewport-foot, 0px\)\s*\);/
    )
  })
})

describe('the surface that owns the scoring viewport', function () {
  it('keeps the scoring root on the small viewport, restoring the page on navigation', async function () {
    const host = document.createElement('div')
    const meta = document.createElement('meta')
    meta.name = 'viewport'
    meta.content = 'width=device-width'
    const toolbar = document.createElement('meta')
    toolbar.name = 'theme-color'
    toolbar.content = '#2b4221'
    const previousToolbar = document.querySelector('meta[name="theme-color"]')
    previousToolbar?.replaceWith(toolbar)
    if (previousToolbar == null) document.head.append(toolbar)
    const previousMeta = document.querySelector('meta[name="viewport"]')
    previousMeta?.replaceWith(meta)
    if (previousMeta == null) document.head.append(meta)
    const html = document.documentElement
    const background = html.style.backgroundColor
    html.style.backgroundColor = 'maroon'
    document.body.append(host)
    const root = createRoot(host)
    function Surface({
      mode,
      active = true
    }: {
      mode: 'field' | 'scoring' | 'contained'
      active?: boolean
    }): React.ReactElement {
      const { root: style } = useFieldSurface(mode, active)
      return <div style={style as React.CSSProperties} />
    }
    try {
      await act(async () => {
        root.render(
          <>
            <Surface mode="scoring" />
            <Surface mode="contained" />
          </>
        )
      })
      const outer = host.firstElementChild as HTMLElement
      const panel = host.lastElementChild as HTMLElement
      expect(outer.style.height).equals(
        'var(--scoring-viewport-height, 100svh)'
      )
      expect(panel.style.height).equals('100%')
      expect(panel.style.position).equals('absolute')
      expect(
        (host.firstElementChild as HTMLElement).style.backgroundColor
      ).equals('rgb(79, 121, 56)')
      expect((host.firstElementChild as HTMLElement).style.position).equals(
        'absolute'
      )
      expect(html.classList.contains('scoring-viewport')).equals(true)
      expect(html.style.backgroundColor).equals('rgb(79, 121, 56)')
      expect(toolbar.content).equals('#4f7938')
      expect(meta.content).includes('viewport-fit=cover')
      // A retained scoring scene gives the viewport back when a page covers it.
      await act(async () => {
        root.render(<Surface mode="scoring" active={false} />)
      })
      expect(html.classList.contains('scoring-viewport')).equals(false)
      expect(html.style.backgroundColor).equals('maroon')
      expect(toolbar.content).equals('#2b4221')
      expect(meta.content).equals('width=device-width')
      await act(async () => {
        root.render(<Surface mode="field" />)
      })
      expect((host.firstElementChild as HTMLElement).style.height).equals(
        '100dvh'
      )
      expect(html.style.backgroundColor).equals('maroon')
      expect(toolbar.content).equals('#2b4221')
      expect(meta.content).includes('viewport-fit=cover')
    } finally {
      await act(async () => {
        root.unmount()
      })
      if (previousToolbar == null) toolbar.remove()
      else toolbar.replaceWith(previousToolbar)
      html.style.backgroundColor = background
      if (previousMeta != null) meta.replaceWith(previousMeta)
      else meta.remove()
      host.remove()
    }
  })

  it('supplies the dynamic-viewport fallback only where the browser lacks small viewport units', function () {
    const template = readFileSync(resolve('src/app/web/index.html'), 'utf8')
    expect(template).matches(
      /html\.scoring-viewport\s*\{\s*--scoring-viewport-height: 100svh;/
    )
    expect(template).matches(
      /@supports not \(height: 100svh\)\s*\{\s*html\.scoring-viewport\s*\{\s*--scoring-viewport-height: 100dvh;/
    )
  })
})
