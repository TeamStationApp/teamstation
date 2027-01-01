import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, useLayoutEffect } from 'react'
import { flushSync } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'
import { Platform, Text, View } from 'react-native'
import Animated from 'react-native-reanimated'

import { copyOf } from '../../test/fadingCopy'
import { propsOf } from '../../test/fiberProps'
import { steadily } from '../../test/steadyClock'
import { InPlaceFade } from './InPlaceFade'

describe('a cross-fade', function () {
  let root: Root | undefined
  let host: HTMLDivElement
  afterEach(async () => {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    host?.remove()
  })
  async function render(
    id: string,
    words: string,
    {
      hold = false,
      anchor,
      appear,
      fill,
      glass
    }: Partial<React.ComponentProps<typeof InPlaceFade>> = {}
  ): Promise<void> {
    if (root == null) {
      host = document.createElement('div')
      document.body.appendChild(host)
      root = createRoot(host)
    }
    await act(async () => {
      root!.render(
        <InPlaceFade
          id={id}
          hold={hold}
          anchor={anchor}
          appear={appear}
          fill={fill}
          glass={glass}
        >
          <Text>{words}</Text>
        </InPlaceFade>
      )
    })
  }
  const wait = async (milliseconds: number): Promise<void> => {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, milliseconds))
    })
  }
  /** The element reading exactly `words`, if it is drawn. */
  const node = (words: string): HTMLElement | undefined =>
    [...host.querySelectorAll<HTMLElement>('[dir="auto"]')].find(
      at => at.textContent === words
    )

  /** Tells the copy drawing `words` how wide it was laid out. */
  const layOut = async (words: string, width: number): Promise<void> => {
    const view = copyOf(node(words)!).view as HTMLElement & {
      __reactLayoutHandler?: (event: unknown) => void
    }
    await act(async () => {
      view.__reactLayoutHandler?.({ nativeEvent: { layout: { width } } })
    })
  }

  it('fills its box with each copy when it is to, coming and going', async function () {
    await render('a', 'Alpha', { fill: true })
    const first = copyOf(node('Alpha')!).view
    expect(getComputedStyle(first).flexGrow).equals('1')
    expect(getComputedStyle(first.parentElement!).flexGrow).equals('1')
    await layOut('Alpha', 120)
    await render('b', 'Beta', { fill: true })
    const over = getComputedStyle(first)
    expect([over.position, over.top, over.bottom]).deep.equals([
      'absolute',
      '0px',
      '0px'
    ])
    // It keeps the box's width, not its own.
    expect(first.style.width).equals('')
    expect(getComputedStyle(copyOf(node('Beta')!).view).flexGrow).equals('1')
  })

  it('on iOS, stands a copy that fills its box at once, under the old one fading out', async function () {
    const os = Platform.OS
    Platform.OS = 'ios'
    try {
      // Glass made in a page that is transparent is never drawn.
      await render('loading', 'Loading…', { fill: true })
      await render('page', 'Page', { fill: true })
      expect(copyOf(node('Page')!).opacity).equals(1)
      expect(copyOf(node('Loading…')!).leaving).equals(true)
      await wait(300)
      expect(node('Loading…')).equals(undefined)
      expect(copyOf(node('Page')!).opacity).equals(1)
      // Back again after it had gone, and with `appear`, it still stands.
      await render('loading', 'Loading…', { fill: true })
      expect(copyOf(node('Loading…')!).opacity).equals(1)
      await act(async () => {
        root!.unmount()
      })
      root = undefined
      host.remove()
      await render('page', 'Page', { fill: true, appear: true })
      expect(copyOf(node('Page')!).opacity).equals(1)
      // What does not fill its box still fades in.
      await render('words', 'Words')
      expect(copyOf(node('Words')!).opacity).lessThan(0.5)
    } finally {
      Platform.OS = os
    }
  })

  it(
    'elsewhere, fades in a copy that fills its box',
    steadily(async function () {
      await render('loading', 'Loading…', { fill: true })
      await render('page', 'Page', { fill: true })
      expect(copyOf(node('Page')!).opacity).lessThan(0.5)
      await wait(300)
      expect(copyOf(node('Page')!).opacity).equals(1)
    })
  )

  it(
    'stands its first copy, and fades it in when it is to appear',
    steadily(async function () {
      await render('a', 'Alpha')
      expect(copyOf(node('Alpha')!).opacity).equals(1)
      await act(async () => {
        root!.unmount()
      })
      root = undefined
      await render('a', 'Alpha', { appear: true })
      expect(copyOf(node('Alpha')!).opacity).lessThan(0.5)
      await wait(300)
      expect(copyOf(node('Alpha')!).opacity).equals(1)
    })
  )

  it(
    'fades a new copy in and the old one out over it, out of the flow, until it has gone',
    steadily(async function () {
      await render('a', 'Alpha')
      const alpha = node('Alpha')
      await render('b', 'Beta')
      // The old copy leaves with the very contents it drew, not drawn anew.
      expect(node('Alpha')).equals(alpha)
      const old = copyOf(node('Alpha')!)
      expect(old.leaving).equals(true)
      expect(old.view.style.top).equals('0px')
      expect(old.view.hasAttribute('inert')).equals(true)
      const next = copyOf(node('Beta')!)
      expect(next.leaving).equals(false)
      expect(next.view.hasAttribute('inert')).equals(false)
      expect(next.opacity).lessThan(0.5)
      await wait(300)
      expect(node('Alpha')).equals(undefined)
      expect(copyOf(node('Beta')!).opacity).equals(1)
    })
  )

  it(
    'gives a copy a style of Reanimated’s only once it fades, and keeps it on',
    steadily(async function () {
      // Which of the copies drawn, in page order, have one.
      const animated = (): boolean[] =>
        propsOf<{ style: unknown[] }>(Animated.View).map(({ style }) =>
          style.some(
            part =>
              typeof part === 'object' &&
              part != null &&
              'viewDescriptors' in part
          )
        )
      await render('a', 'Alpha')
      expect(animated()).deep.equals([false])
      await render('a', 'Alpha again')
      expect(animated()).deep.equals([false])
      await render('b', 'Beta')
      expect(animated()).deep.equals([true, true])
      // The one that stood leaves from wholly seen.
      expect(copyOf(node('Alpha again')!).opacity).greaterThan(0.5)
      await wait(60)
      expect(copyOf(node('Alpha again')!).opacity).lessThan(1)
      await wait(300)
      expect(animated()).deep.equals([true])
      expect(copyOf(node('Beta')!).opacity).equals(1)
    })
  )

  it(
    'brings a copy called back while it leaves back from where it had faded to',
    steadily(async function () {
      await render('a', 'Alpha')
      const alpha = node('Alpha')
      await render('b', 'Beta')
      await wait(60)
      // Part of the way out, so there is somewhere for it to come back from.
      const faded = copyOf(node('Alpha')!).opacity
      expect(faded).greaterThan(0)
      expect(faded).lessThan(1)
      await render('a', 'Alpha')
      expect(node('Alpha')).equals(alpha)
      expect(copyOf(node('Alpha')!).leaving).equals(false)
      expect(copyOf(node('Beta')!).leaving).equals(true)
      await wait(300)
      expect(copyOf(node('Alpha')!).opacity).equals(1)
      expect(node('Beta')).equals(undefined)
    })
  )

  it('starts its fades at the first frame that draws them, so a render that holds the page up costs them nothing', async function () {
    await render('a', 'Alpha')
    await render('b', 'Beta')
    // Longer than either fade, before the page's next frame.
    const until = Date.now() + 200
    while (Date.now() < until);
    await wait(20)
    expect(copyOf(node('Alpha')!).opacity).greaterThan(0.5)
    expect(copyOf(node('Beta')!).opacity).lessThan(0.5)
    await wait(300)
    expect(node('Alpha')).equals(undefined)
    expect(copyOf(node('Beta')!).opacity).equals(1)
  })

  it('fades the old copy out in its box, though a frame moves the box right after the swap', async function () {
    // Where the box stands on screen: a card above it that grows moves it.
    let top = 100
    const proto = window.HTMLElement.prototype
    const bounds = Object.getOwnPropertyDescriptor(
      window.Element.prototype,
      'getBoundingClientRect'
    )!
    const offsetParent = Object.getOwnPropertyDescriptor(proto, 'offsetParent')!
    const environment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    const acting = environment.IS_REACT_ACT_ENVIRONMENT
    await render('a', 'Alpha')
    try {
      Object.defineProperty(window.Element.prototype, 'getBoundingClientRect', {
        ...bounds,
        value(this: HTMLElement) {
          const own = parseFloat(this.style.top)
          const at = Number.isNaN(own) ? top : top + own
          return { top: at, left: 0, width: 80, height: 20 }
        }
      })
      Object.defineProperty(proto, 'offsetParent', {
        configurable: true,
        get(this: HTMLElement) {
          return this.parentElement
        }
      })
      environment.IS_REACT_ACT_ENVIRONMENT = false
      // The swap as a press draws it; the box then moves before anything the
      // swap put off runs.
      flushSync(() => {
        root!.render(
          <InPlaceFade id="b">
            <Text>Beta</Text>
          </InPlaceFade>
        )
      })
      top = 154
      await new Promise(resolve => setTimeout(resolve, 20))
      const fading = node('Alpha')!.parentElement!
      expect(fading.style.position).equals('absolute')
      // Placed from its box's top: where it stood, not 54 px above.
      expect(fading.style.top).equals('0px')
    } finally {
      environment.IS_REACT_ACT_ENVIRONMENT = acting
      Object.defineProperty(
        window.Element.prototype,
        'getBoundingClientRect',
        bounds
      )
      Object.defineProperty(proto, 'offsetParent', offsetParent)
    }
  })

  it('with stays, fades each old copy out where it stood in the window, though its box has moved', async function () {
    let top = 100
    const draw = async (id: string, stays = true): Promise<void> => {
      await act(async () => {
        root!.render(
          <View testID="page">
            <InPlaceFade id={id} stays={stays}>
              <Text>{id}</Text>
            </InPlaceFade>
          </View>
        )
      })
    }
    const leavesAt = (id: string): string => {
      const { leaving, view } = copyOf(node(id)!)
      expect(leaving, id).equals(true)
      return view.style.top
    }
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    Object.defineProperty(HTMLElement.prototype, 'getBoundingClientRect', {
      configurable: true,
      // Where the page has the box, once the render that moves it is drawn.
      value: () => {
        const drawn =
          node('two') == null ? 100 : node('three') == null ? 119 : 109
        return new window.DOMRect(0, top === 100 ? drawn : top, 300, 40)
      }
    })
    try {
      await draw('one')
      await draw('two')
      expect(leavesAt('one')).equals('-19px')
      // One still leaving keeps its place through the next move.
      await draw('three')
      expect(leavesAt('two')).equals('10px')
      expect(leavesAt('one')).equals('-9px')
      // Called back, it stands where the page puts it.
      top = 109
      await draw('two')
      expect(copyOf(node('two')!).view.style.top).equals('')
      // Nothing moved: over the new copy.
      expect(leavesAt('three')).equals('0px')
      await wait(300)
      await act(async () => {
        root!.unmount()
      })
      root = createRoot(host)
      top = 100
      await draw('one', false)
      await draw('two', false)
      expect(leavesAt('one')).equals('0px')
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, 'getBoundingClientRect')
    }
  })

  it('with stays, fades the old copy out where it stood once the page’s scroll is put back', async function () {
    host = document.createElement('div')
    host.style.overflowY = 'auto'
    document.body.appendChild(host)
    root = createRoot(host)
    const draw = async (id: string): Promise<void> => {
      await act(async () => {
        root!.render(
          <InPlaceFade id={id} stays>
            <Text>{id}</Text>
          </InPlaceFade>
        )
      })
    }
    const old = (): HTMLElement => copyOf(node('one')!).view
    let top = 100
    Object.defineProperty(HTMLElement.prototype, 'getBoundingClientRect', {
      configurable: true,
      value: () =>
        new window.DOMRect(0, node('two') == null ? 100 : top, 300, 40)
    })
    // jsdom has no ResizeObserver: a stand-in that the test can fire.
    const watching = new Set<() => void>()
    const globals = globalThis as { ResizeObserver?: unknown }
    const before = globals.ResizeObserver
    globals.ResizeObserver = class {
      constructor(private readonly heard: () => void) {}
      observe(): void {
        watching.add(this.heard)
      }

      unobserve(): void {}

      disconnect(): void {
        watching.delete(this.heard)
      }
    }
    try {
      await draw('one')
      top = 163
      await draw('two')
      expect(old().style.top).equals('-63px')
      // The page puts its scroll back, as it hears that it was moved.
      top = 119
      host.dispatchEvent(new window.Event('scroll'))
      expect(old().style.top).equals('-19px')
      // Or from an observer of its own, before this one.
      top = 109
      for (const heard of [...watching]) heard()
      expect(old().style.top).equals('-9px')
      // The page is painted: from here the old copy scrolls with it.
      expect(watching.size).equals(0)
      top = 50
      host.dispatchEvent(new window.Event('scroll'))
      expect(old().style.top).equals('-9px')
      // Drawn again while it leaves, it stays there.
      await draw('two')
      expect(old().style.top).equals('-9px')
    } finally {
      globals.ResizeObserver = before
      Reflect.deleteProperty(HTMLElement.prototype, 'getBoundingClientRect')
    }
  })

  // The last old copy ends above the window's foot: the page has room under it.
  for (const [boxAt, tall, under] of [
    [120, 900, 50],
    [80, 900, 50],
    [120, 350, 150]
  ])
    it(`with stays, leaves a page at its end where it is though the new copy is shorter than ${tall}, its box moved to ${boxAt}`, async function () {
      host = document.createElement('div')
      host.style.overflowY = 'auto'
      document.body.appendChild(host)
      root = createRoot(host)
      const page = host
      const draw = async (id: string): Promise<void> => {
        await act(async () => {
          root!.render(
            <InPlaceFade id={id} stays>
              <Text>{id}</Text>
            </InPlaceFade>
          )
        })
      }
      // A window of 500 on a page whose box starts at 100 and is `tall`, then
      // 200 with 50 under it: scrolled no further than its end each time it is
      // laid out. An old copy holds that end up as far as it reaches.
      const end = 100 + tall + under - 500
      const px = (value = ''): number => (value === '' ? 0 : parseFloat(value))
      let scrolled = 0
      const top = (): number => (node('two') == null ? 100 : boxAt)
      const laidOut = (): number => {
        const old = node('one')
        const style = old == null ? undefined : copyOf(old).view.style
        const reach =
          (style?.height === '0px' ? 0 : tall) + px(style?.paddingBottom)
        const down = px(style?.top)
        const length = Math.max(
          top() + 250,
          style == null ? 0 : top() + down + reach,
          node('two') == null ? 100 + tall + under : 0
        )
        scrolled = Math.min(scrolled, Math.max(0, length - 500))
        return length
      }
      Object.defineProperties(page, {
        clientHeight: { value: 500 },
        scrollHeight: { get: laidOut },
        scrollTop: {
          get: () => {
            laidOut()
            return scrolled
          },
          set: (to: number) => {
            scrolled = to
            laidOut()
          }
        }
      })
      Object.defineProperty(HTMLElement.prototype, 'getBoundingClientRect', {
        configurable: true,
        value: function (this: HTMLElement) {
          laidOut()
          if (this === page) return new window.DOMRect(0, 0, 300, 500)
          const old = node('one')
          const drawnAt = top() - scrolled
          return old != null && this === copyOf(old).view
            ? new window.DOMRect(0, drawnAt + px(this.style.top), 300, tall)
            : new window.DOMRect(0, drawnAt, 300, 40)
        }
      })
      try {
        await draw('one')
        page.scrollTop = end
        page.dispatchEvent(new window.Event('scroll'))
        await draw('two')
        expect(scrolled).equals(end)
        // Where it stood in the page, too.
        expect(copyOf(node('one')!).view.style.top).equals(`${100 - boxAt}px`)
        // Called back as it leaves, it stands in the box again.
        await draw('one')
        const back = copyOf(node('one')!).view.style
        expect([back.top, back.paddingBottom]).deep.equals(['', ''])
        await draw('two')
        // Gone, it holds the page no longer.
        await wait(400)
        expect(node('one')).equals(undefined)
        expect(page.scrollTop).equals(0)
      } finally {
        Reflect.deleteProperty(HTMLElement.prototype, 'getBoundingClientRect')
      }
    })

  it(
    'fades the first copy in too when it comes back after another',
    steadily(async function () {
      await render('a', 'Alpha')
      await render('b', 'Beta')
      await wait(300)
      await render('a', 'Alpha')
      expect(copyOf(node('Alpha')!).opacity).lessThan(0.5)
    })
  )

  it(
    'with hold, holds a new copy through its fade, then draws what its host gave meanwhile',
    steadily(async function () {
      await render('a', 'Alpha', { hold: true })
      await render('b', 'Beta', { hold: true })
      const beta = copyOf(node('Beta')!).view
      // Drawn again mid-fade: the copy fading in is not drawn again.
      await render('b', 'Beta 2', { hold: true })
      expect(node('Beta')).not.equals(undefined)
      expect(node('Beta 2')).equals(undefined)
      await wait(300)
      // Still the same copy, so it does not fade in again.
      expect(copyOf(node('Beta 2')!).view).equals(beta)
      expect(copyOf(node('Beta 2')!).opacity).equals(1)
    })
  )

  it('without hold, draws a copy’s new children at once, in the same view, as it stands and as it fades', async function () {
    await render('a', 'Alpha')
    const alpha = copyOf(node('Alpha')!).view
    await render('a', 'Alpha 2')
    expect(copyOf(node('Alpha 2')!).view).equals(alpha)
    expect(copyOf(node('Alpha 2')!).opacity).equals(1)
    await render('b', 'Beta')
    const beta = copyOf(node('Beta')!).view
    await render('b', 'Beta 2')
    expect(copyOf(node('Beta 2')!).view).equals(beta)
    // The old copy keeps what it last drew.
    expect(node('Alpha 2')).not.equals(undefined)
  })

  it('draws new children in their host’s own commit, its view not drawn again', async function () {
    const commits: string[] = []
    function Words({ words }: { words: string }): React.ReactElement {
      useLayoutEffect(() => {
        commits.push(`words ${words}`)
      })
      return <Text>{words}</Text>
    }
    function Host({ words }: { words: string }): React.ReactElement {
      useLayoutEffect(() => {
        commits.push(`host ${words}`)
      })
      return (
        <InPlaceFade id="outer">
          <InPlaceFade id="inner">
            <Words words={words} />
          </InPlaceFade>
        </InPlaceFade>
      )
    }
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(<Host words="m" />)
    })
    const view = copyOf(node('m')!).view
    commits.length = 0
    await act(async () => {
      root!.render(<Host words="ma" />)
    })
    // One commit: a field in here never shows the text before the last key.
    expect(commits).deep.equals(['words ma', 'host ma'])
    expect(copyOf(node('ma')!).view).equals(view)
  })

  for (const [anchor, edge, other] of [
    ['end', 'right', 'left'],
    ['topEnd', 'right', 'left'],
    ['start', 'left', 'right']
  ] as const)
    it(`anchored at its ${anchor}, keeps the old copy’s own width out of the flow, at that edge`, async function () {
      await render('a', 'Cancel and Done', { anchor })
      await layOut('Cancel and Done', 120)
      // Found before it goes: a slow machine may have taken it away by then.
      const { view } = copyOf(node('Cancel and Done')!)
      await render('b', 'Sort', { anchor })
      expect(view.style.width).equals('120px')
      expect(view.style[edge]).equals('0px')
      expect(view.style[other]).equals('')
      if (anchor !== 'end') {
        expect(view.style.bottom).equals('')
        return
      }
      // Midway down a box that may now be taller.
      expect(view.style.bottom).equals('0px')
      expect(getComputedStyle(view).justifyContent).equals('center')
    })

  it('anchored at its center, keeps the old copy’s own width about the middle', async function () {
    await render('a', 'More', { anchor: 'center' })
    await layOut('More', 40)
    await render('b', 'Less', { anchor: 'center' })
    const { view } = copyOf(node('More')!)
    expect(view.style.width).equals('40px')
    expect(view.style.left).equals('50%')
    expect(view.style.marginLeft).equals('-20px')
  })

  it('keeps the old copy’s width to the fraction, rounded neither down nor up', async function () {
    // Reported to the pixel: rounded, its words could wrap onto a line more
    // or a line fewer as it goes.
    for (const [exact, reported] of [
      ['68.14px', 68],
      ['162.31px', 162],
      ['85.7px', 86]
    ] as const) {
      const words = `As wide as ${exact}`
      await render(exact, words, { anchor: 'start' })
      const { view } = copyOf(node(words)!)
      view.style.width = exact
      await layOut(words, reported)
      view.style.width = ''
      await render(`after ${exact}`, 'Sort', { anchor: 'start' })
      expect(view.style.width).equals(exact)
    }
  })

  for (const phone of ['ios', 'android', 'web'] as const) {
    const stands = phone === 'ios'
    it(`on ${phone}, ${stands ? 'stands a copy with glass in it at once' : 'fades in a copy with glass in it'}, under the old one fading out`, async function () {
      const os = Platform.OS
      Platform.OS = phone
      try {
        await render('schedule', 'All teams', { glass: true })
        await render('fairness', 'Majors', { glass: true })
        const old = copyOf(node('All teams')!)
        expect(old.leaving).equals(true)
        const opacity = copyOf(node('Majors')!).opacity
        if (stands) expect(opacity).equals(1)
        else expect(opacity).lessThan(0.5)
        // The old one goes as any other.
        await wait(300)
        expect(node('All teams')).equals(undefined)
        expect(copyOf(node('Majors')!).opacity).equals(1)
      } finally {
        Platform.OS = os
      }
    })
  }
})
