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
      'env(safe-area-inset-top, 0px)'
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
    active = true
  }: {
    mode?: 'field' | 'scoring' | 'contained'
    active?: boolean
  }): React.ReactElement {
    const { root: surface } = useFieldSurface(mode, active)
    return <div style={surface as React.CSSProperties} />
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
    // A keyboard scrolls the page too, and gives it back.
    const input = document.createElement('input')
    host.append(input)
    input.focus()
    for (const value of [322, 171, 103]) {
      move(value, viewport)
      expect(offset()).equals(`${value}px`)
    }
    input.remove()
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
      boxShadow: `0 calc(-1 * var(${OFFSET}, 0px)) 0 0 #4f7938`
    })
    expect(styles.scoring).not.has.property('inset')
    for (const mode of ['field', 'contained']) {
      expect(styles[mode].inset).equals(0)
      expect(styles[mode]).not.has.any.keys('top', 'contain', 'boxShadow')
    }
  })

  it('makes the app shell taller by the offset, only while scoring owns the viewport', function () {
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
      /height: calc\(var\(--scoring-viewport-height\) \+ var\(--scoring-viewport-offset, 0px\)\);/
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
