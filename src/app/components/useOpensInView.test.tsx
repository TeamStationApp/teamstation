import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Platform, Text, View } from 'react-native'

import { preferMotion } from '../../test/gameFormDom'
import { ThemeProvider } from '../theme/ThemeContext'
import { Reveal } from './Reveal'
import { Screen } from './Screen'
import {
  OpenedInView,
  type OpensInView,
  OpensInViewPage,
  useOpensInView
} from './useOpensInView'

/** The window's height, and the page's without what opens at its end. */
const WINDOW = 600
const FORM = 1000

let root: Root | undefined
let host: HTMLDivElement
let restores: Array<() => void> = []
/** The page as the screen under test holds it. */
let held: OpensInView
/** Where each view stands on the page, and how tall it is. */
let laid: Record<string, { top: number; height: number }>
/** How long the page is so far, which no scroll goes past. */
let long: number
/** How tall what the page holds is laid out. */
let form: number

const page = (): HTMLElement => held.scroll.current as unknown as HTMLElement
/** What holds the whole page, and on a phone the box that keeps its length. */
const whole = (): HTMLElement => {
  const end = host.querySelector<HTMLElement>('[data-testid="end"]')!
  return end.parentElement!
}
const keeper = (): HTMLElement => whole().parentElement!.parentElement!
const kept = (): string => keeper().style.height

async function wait(ms: number): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}

function Page({
  open,
  failure
}: {
  open?: string
  failure?: string
}): React.ReactElement {
  held = useOpensInView()
  return (
    <Screen
      scrollRef={held.scroll}
      onScrollBeginDrag={held.handleScrollBeginDrag}
    >
      <OpensInViewPage page={held} arrangement={open ?? ''} style={{}}>
        {['a', 'b'].map(name => (
          <Reveal key={name} shown={open === name}>
            <View ref={held.view(name)} testID={name}>
              <Text>{name}</Text>
            </View>
          </Reveal>
        ))}
        {failure != null && (
          <View ref={held.failure} testID="failure">
            <Text>{failure}</Text>
          </View>
        )}
        <OpenedInView page={held} open={open} failure={failure} />
        <View testID="end" />
      </OpensInViewPage>
    </Screen>
  )
}

async function draw(open?: string, failure?: string): Promise<void> {
  await act(async () => {
    root!.render(
      <ThemeProvider>
        <Page open={open} failure={failure} />
      </ThemeProvider>
    )
  })
}

/** Draws the page with nothing open, scrolled to `at`. */
async function start(reduced: boolean, at = FORM - WINDOW): Promise<void> {
  restores.push(preferMotion(reduced))
  // The last answer is remembered: the page drawn after this starts from it.
  await draw()
  await wait(0)
  let top = 0
  Object.defineProperty(page(), 'scrollTop', {
    configurable: true,
    get: () => top,
    set: (to: number) => {
      top = Math.max(0, Math.min(to, long - WINDOW))
    }
  })
  page().scrollTop = at
  await act(async () => {
    page().dispatchEvent(new window.Event('scroll'))
  })
}

function onPhone(): void {
  const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!
  Object.defineProperty(Platform, 'OS', { ...os, value: 'ios' })
  restores.push(() => {
    Object.defineProperty(Platform, 'OS', os)
  })
}

/** Has the box that keeps the page's length find the page laid out. */
function laidOut(): void {
  const proto = window.HTMLElement.prototype
  const own = Object.getOwnPropertyDescriptor(proto, 'offsetParent')!
  Object.defineProperty(proto, 'offsetParent', {
    configurable: true,
    get: () => document.body
  })
  restores.push(() => {
    Object.defineProperty(proto, 'offsetParent', own)
  })
}

/** How far the view's end stands above the window's. */
const clear = (name: string): number =>
  WINDOW - (laid[name].top + laid[name].height - page().scrollTop)

describe('useOpensInView', () => {
  beforeEach(() => {
    laid = {
      a: { top: FORM, height: 200 },
      b: { top: FORM, height: 200 }
    }
    long = 5000
    form = FORM
    const proto = window.HTMLElement.prototype
    proto.getBoundingClientRect = function (this: HTMLElement) {
      if (this === page()) return new window.DOMRect(0, 0, 300, WINDOW)
      const { top, height } = laid[this.dataset.testid ?? ''] ?? {
        top: 0,
        // The page is as long as a phone keeps it, and what is in that as
        // long as it is.
        height:
          this.contains(keeper()) && kept().endsWith('px')
            ? parseFloat(kept())
            : form
      }
      // The page's own ref is set after what it holds is laid out.
      const at = held.scroll.current == null ? 0 : page().scrollTop
      return new window.DOMRect(0, top - at, 300, height)
    }
    restores = [
      () => {
        Reflect.deleteProperty(proto, 'getBoundingClientRect')
      }
    ]
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })
  afterEach(async () => {
    await act(async () => {
      root?.unmount()
    })
    host.remove()
    for (const restore of restores) restore()
  })

  it('moves the page with what opens, just far enough to show the whole of it', async () => {
    await start(false)
    await draw('a')
    expect(page().scrollTop).equals(FORM - WINDOW)
    await wait(60)
    const midway = page().scrollTop
    expect(midway).greaterThan(FORM - WINDOW)
    await wait(400)
    expect(page().scrollTop).greaterThan(midway)
    expect(clear('a')).greaterThan(0)
    expect(clear('a')).lessThan(150)
  })

  it('leaves the page alone when what opens is in view already', async () => {
    laid.a = { top: 300, height: 100 }
    await start(false, 100)
    await draw('a')
    await wait(400)
    expect(page().scrollTop).equals(100)
  })

  it('keeps the top of what is taller than the window in view', async () => {
    laid.a = { top: FORM, height: 900 }
    await start(false)
    await draw('a')
    await wait(400)
    const top = FORM - page().scrollTop
    // Under the header, which is glass over the page.
    expect(top).greaterThan(48)
    expect(top).lessThan(120)
  })

  it('counts on the room of one that closes above it', async () => {
    await start(false)
    await draw('a')
    await wait(400)
    const shown = page().scrollTop
    // Drawn below the one that goes until that has gone.
    laid.b = { top: FORM + 200, height: 230 }
    await draw('b')
    await wait(400)
    expect(page().scrollTop).equals(shown + 30)
    // Closed, it leaves the page where the browser does.
    await draw()
    await wait(400)
    expect(page().scrollTop).equals(shown + 30)
  })

  it('goes to the end of the page as a failure pushes the open view down, but not past the failure', async () => {
    await start(false)
    await draw('a')
    await wait(400)
    // The page ends with the open view, and the failure adds 100 px to it.
    long = page().scrollTop + WINDOW + 100
    laid.failure = { top: 900, height: 100 }
    const end = long - WINDOW
    await draw('a', 'No')
    await wait(400)
    expect(page().scrollTop).equals(end)
    // One out of sight above the view brings the page back up to it.
    laid.failure = { top: 300, height: 100 }
    await draw('a', 'Still no')
    await wait(400)
    const top = 300 - page().scrollTop
    expect(top).greaterThan(48)
    expect(top).lessThan(120)
    // With nothing open the page is left alone.
    await draw()
    await wait(400)
    const at = page().scrollTop
    laid.failure = { top: 100, height: 100 }
    await draw(undefined, 'No')
    await wait(400)
    expect(page().scrollTop).equals(at)
  })

  it('follows a page that is only as long as what has opened so far, in the frame that lays it out', async () => {
    let laidOut = (): void => undefined
    let watching = 0
    class Observer {
      constructor(call: () => void) {
        laidOut = call
      }

      observe(): void {
        watching++
      }

      disconnect(): void {
        watching--
      }
    }
    const own = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver')
    restores.push(() => {
      if (own == null) Reflect.deleteProperty(globalThis, 'ResizeObserver')
      else Object.defineProperty(globalThis, 'ResizeObserver', own)
    })
    await start(false)
    long = FORM
    await draw('b')
    // Only the page's own observer, once the `Reveal`s have theirs.
    await draw()
    await wait(400)
    Object.defineProperty(globalThis, 'ResizeObserver', {
      configurable: true,
      writable: true,
      value: Observer
    })
    await act(async () => {
      held.show('a')
    })
    expect(watching).equals(0)
    await draw('a')
    await wait(60)
    expect(page().scrollTop).equals(FORM - WINDOW)
    long = 5000
    await act(async () => {
      laidOut()
    })
    expect(page().scrollTop).greaterThan(FORM - WINDOW)
    const before = watching
    await draw()
    expect(watching).lessThan(before)
  })

  it('lets the reader have the page at the first turn of the wheel', async () => {
    Object.defineProperty(globalThis, 'ResizeObserver', {
      configurable: true,
      writable: true,
      value: class {
        observe(): void {}
        disconnect(): void {}
      }
    })
    restores.push(() => {
      Reflect.deleteProperty(globalThis, 'ResizeObserver')
    })
    await start(false)
    await draw('a')
    await wait(40)
    await act(async () => {
      page().dispatchEvent(new window.Event('wheel'))
    })
    page().scrollTop = 420
    await wait(400)
    expect(page().scrollTop).equals(420)
  })

  it('with Reduce Motion on moves the page at once, faded from its old place to its new one', async () => {
    await start(true)
    await draw('a')
    const moved = page().scrollTop - (FORM - WINDOW)
    expect(moved).greaterThan(200)
    expect(clear('a')).greaterThan(0)
    expect(whole().style.transform).includes(`translateY(${moved}px)`)
    await wait(400)
    expect(whole().style.transform).not.includes('px')
    expect(page().scrollTop).equals(FORM - WINDOW + moved)
  })

  it('on a phone sends the page on until it is long enough, and stops for a finger', async () => {
    onPhone()
    await start(false)
    long = FORM + 100
    await draw('a')
    await wait(400)
    expect(page().scrollTop).equals(FORM + 100 - WINDOW)
    long = 5000
    await wait(200)
    const shown = page().scrollTop
    expect(clear('a')).greaterThan(0)
    // Another, taken over by a finger as it opens.
    laid.b = { top: FORM, height: 400 }
    await draw('b')
    await act(async () => {
      held.handleScrollBeginDrag()
    })
    await wait(400)
    expect(page().scrollTop).lessThan(shown + 200)
  })

  it('on a phone with Reduce Motion on fades the page out where it was and in where it is moved to', async () => {
    onPhone()
    await start(true)
    const from = page().scrollTop
    const drawn: Array<{ opacity: number; at: number }> = []
    const watch = new MutationObserver(() => {
      drawn.push({
        opacity: Number(whole().style.opacity),
        at: page().scrollTop
      })
    })
    watch.observe(whole(), { attributeFilter: ['style'] })
    await draw('a')
    expect(page().scrollTop).equals(from)
    await wait(400)
    watch.disconnect()
    const moved = drawn.findIndex(({ at }) => at !== from)
    expect(
      drawn.slice(0, moved).some(({ opacity }) => opacity > 0 && opacity < 1)
    ).equals(true)
    expect(drawn[moved].opacity).lessThan(0.5)
    expect(clear('a')).greaterThan(0)
    expect(Number(whole().style.opacity)).equals(1)
  })

  it('on a phone with Reduce Motion on keeps the page as long as it was until it has faded out, when it closes at its end', async () => {
    onPhone()
    laidOut()
    await start(true)
    await wait(40)
    expect(kept()).equals(`${FORM}px`)
    // It is as long as it is drawn from the first, however it grows.
    form = FORM + 300
    await draw('a')
    await wait(400)
    expect(kept()).equals(`${form}px`)
    expect(clear('a')).greaterThan(0)
    page().scrollTop = form - WINDOW
    await act(async () => {
      page().dispatchEvent(new window.Event('scroll'))
    })
    const drawn: Array<{ opacity: number; height: string }> = []
    const watch = new MutationObserver(() => {
      drawn.push({ opacity: Number(whole().style.opacity), height: kept() })
    })
    watch.observe(host, { attributeFilter: ['style'], subtree: true })
    form = FORM
    await draw()
    expect(kept()).equals(`${FORM + 300}px`)
    await wait(400)
    watch.disconnect()
    const moved = drawn.findIndex(({ height }) => height === `${FORM}px`)
    expect(moved).greaterThan(0)
    expect(drawn[moved].opacity).lessThan(0.5)
    expect(Number(whole().style.opacity)).equals(1)
    expect(kept()).equals(`${FORM}px`)
  })

  it('on a phone with Reduce Motion on leaves the page on show when what closes does not move it', async () => {
    onPhone()
    laidOut()
    laid.a = { top: 300, height: 100 }
    form = FORM + 300
    await start(true, 100)
    await draw('a')
    await wait(400)
    form = FORM
    await draw()
    for (let ms = 0; ms < 200; ms += 20) {
      expect(Number(whole().style.opacity)).equals(1)
      await wait(20)
    }
    expect(kept()).equals(`${FORM}px`)
  })

  it('on a phone with Reduce Motion on stays where a finger stopped it, on show', async () => {
    onPhone()
    await start(true)
    const from = page().scrollTop
    await draw('a')
    await act(async () => {
      held.handleScrollBeginDrag()
    })
    await wait(400)
    expect(page().scrollTop).equals(from)
    expect(Number(whole().style.opacity)).equals(1)
  })
})
