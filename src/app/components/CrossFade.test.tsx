/* eslint-disable @typescript-eslint/unbound-method -- Retain accessibility functions for restoration. */
import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import {
  AccessibilityInfo,
  Dimensions,
  type LayoutChangeEvent,
  Platform,
  Text
} from 'react-native'
import {
  type LayoutAnimationFunction,
  makeMutable,
  ReduceMotion,
  withTiming
} from 'react-native-reanimated'

import { ThemeProvider } from '../theme/ThemeContext'
import { tsBallpark } from '../theme/tsBallpark'
import { CrossFade, type CrossFadeProps } from './CrossFade'
import { MovedView, useMoved } from './MovedView'
import { inTurn } from './turnClock'

const query = AccessibilityInfo.isReduceMotionEnabled
const subscribe = AccessibilityInfo.addEventListener
let root: Root | undefined
let host: HTMLDivElement
let restore: () => void = () => undefined

afterEach(async () => {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  document.body.replaceChildren()
  restore()
  restore = () => undefined
  AccessibilityInfo.isReduceMotionEnabled = query
  AccessibilityInfo.addEventListener = subscribe
})

async function wait(ms: number): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}

async function render(view: React.ReactElement): Promise<void> {
  if (root == null) {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  }
  await act(async () => {
    root!.render(<ThemeProvider>{view}</ThemeProvider>)
  })
}

/** Answers Reduce Motion as asked, and lets every view hear it. */
async function prefer(reduced: boolean): Promise<void> {
  AccessibilityInfo.isReduceMotionEnabled = async () => reduced
  AccessibilityInfo.addEventListener = () => ({ remove: () => undefined })
  await render(<MovedView key="settling" arrangement="" />)
  await wait(0)
}

const place = (): HTMLElement =>
  host.querySelector<HTMLElement>('[data-testid="place"]')!
/** What is fading out: hidden from a screen reader. */
const leaving = (): HTMLElement[] => [
  ...place().querySelectorAll<HTMLElement>('[aria-hidden="true"]')
]
/** What is shown now. */
const words = (): string =>
  [...place().querySelectorAll<HTMLElement>('div, span')]
    .filter(
      node =>
        node.childElementCount === 0 &&
        node.closest('[aria-hidden="true"]') == null
    )
    .map(node => node.textContent)
    .join('|')
const fadesIn = (node: Element): boolean => {
  const { opacity } = (node as HTMLElement).style
  return opacity !== '' && Number(opacity) < 1
}

/** A page that lays each `Text` out at 10 px a letter, and 20 px a line. */
function laidOut(): void {
  const proto = window.HTMLElement.prototype
  const parent = Object.getOwnPropertyDescriptor(proto, 'offsetParent')!
  const height = Object.getOwnPropertyDescriptor(proto, 'offsetHeight')!
  const lines = (node: HTMLElement): string[] =>
    [...node.querySelectorAll<HTMLElement>('*')]
      .filter(
        each =>
          each.childElementCount === 0 &&
          each.closest('[aria-hidden="true"]') == null
      )
      .flatMap(each => (each.textContent ?? '').split('\n'))
  Object.defineProperty(proto, 'offsetParent', {
    configurable: true,
    get: () => document.body
  })
  Object.defineProperty(proto, 'offsetHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return lines(this).length * 20
    }
  })
  Object.defineProperty(proto, 'getBoundingClientRect', {
    configurable: true,
    value(this: HTMLElement) {
      const said = lines(this)
      const width = Math.max(0, ...said.map(line => line.length)) * 10
      return new window.DOMRect(0, 0, width, said.length * 20)
    }
  })
  restore = () => {
    Object.defineProperty(proto, 'offsetParent', parent)
    Object.defineProperty(proto, 'offsetHeight', height)
    Reflect.deleteProperty(proto, 'getBoundingClientRect')
  }
}

const saying = (
  text: string | null,
  props: Partial<CrossFadeProps> = {}
): React.ReactElement => (
  <CrossFade id={text} testID="place" {...props}>
    <Text>{text}</Text>
  </CrossFade>
)

describe('CrossFade', () => {
  it('stands on its first draw, and through children that change under one id', async () => {
    await prefer(false)
    await render(saying('FINAL'))
    const shown = place().firstElementChild!
    expect(words()).equals('FINAL')
    expect(fadesIn(shown)).equals(false)
    expect(shown.getAttribute('style')).equals(null)
    await render(
      <CrossFade id="FINAL" testID="place">
        <Text>Final</Text>
      </CrossFade>
    )
    expect(words()).equals('Final')
    expect(place().firstElementChild).equals(shown)
    expect(leaving()).length(0)
  })

  it('fades from one to the other, what goes drawn as it last was and out of the layout', async () => {
    await prefer(false)
    laidOut()
    await render(saying('FINAL'))
    await render(saying('IN PROGRESS'))
    expect(words()).equals('IN PROGRESS')
    expect(fadesIn(place().lastElementChild!)).equals(true)
    const [old] = leaving()
    expect(leaving()).length(1)
    expect(old.textContent).equals('FINAL')
    expect(getComputedStyle(old).position).equals('absolute')
    expect(getComputedStyle(old).pointerEvents).equals('none')
    // At the width it had, so that its words break where they did.
    expect(getComputedStyle(old).width).equals('50px')
    await wait(60)
    expect(Number(old.style.opacity)).lessThan(1)
    await wait(150)
    expect(leaving()).length(0)
    expect(words()).equals('IN PROGRESS')
  })

  it('follows a change made during a fade, each one that went fading on', async () => {
    await prefer(false)
    await render(saying('A'))
    await render(saying('B'))
    await wait(40)
    const first = leaving()[0]
    await render(saying('C'))
    expect(words()).equals('C')
    expect(leaving().map(node => node.textContent)).deep.equals(['A', 'B'])
    expect(leaving()[0]).equals(first)
    // Back to one still going: it comes again, over itself.
    await render(saying('A'))
    expect(words()).equals('A')
    await wait(250)
    expect(leaving()).length(0)
    expect(words()).equals('A')
  })

  it('leaves to nothing, and comes from it', async () => {
    await prefer(false)
    await render(saying('FINAL'))
    await render(saying(null))
    expect(words()).equals('')
    expect(leaving().map(node => node.textContent)).deep.equals(['FINAL'])
    await wait(200)
    expect(place().childElementCount).equals(0)
    await render(saying('FINAL'))
    expect(leaving()).length(0)
    expect(words()).equals('FINAL')
    expect(fadesIn(place().lastElementChild!)).equals(true)
  })

  it('asked to resize, eases from the height of one to that of the other', async () => {
    await prefer(false)
    laidOut()
    await render(saying('One', { resizes: true }))
    expect(place().style.height).equals('auto')
    await render(saying('One\nand\ntwo', { resizes: true }))
    const start = parseFloat(place().style.height)
    expect(start).greaterThanOrEqual(20)
    expect(start).lessThan(50)
    await wait(300)
    expect(place().style.height).equals('auto')
  })
})

describe('CrossFade, on the phones', () => {
  it('asked to resize, leaves words on their way out the width they had, whatever width the new ones take', async () => {
    await prefer(false)
    const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' })
    Object.defineProperty(
      window.HTMLElement.prototype,
      'getBoundingClientRect',
      {
        configurable: true,
        value: () => new window.DOMRect(0, 0, 300, 20)
      }
    )
    restore = () => {
      Object.defineProperty(Platform, 'OS', os)
      Reflect.deleteProperty(
        window.HTMLElement.prototype,
        'getBoundingClientRect'
      )
    }
    const view = (id: string): React.ReactElement => (
      <CrossFade id={id} resizes testID="words">
        <Text>{id}</Text>
      </CrossFade>
    )
    const box = (): HTMLElement =>
      host.querySelector<HTMLElement>('[data-testid="words"]')!
    const rights = (): string[] => [
      getComputedStyle(box()).marginRight,
      getComputedStyle(box().firstElementChild!).paddingRight
    ]
    await render(view('one'))
    expect(rights()).deep.equals(['-8px', '8px'])
    await render(view('two'))
    // Past the box's right edge, and as far back inside it.
    expect(rights()).deep.equals(['-308px', '308px'])
    await wait(300)
    expect(rights()).deep.equals(['-8px', '8px'])
  })
})

describe('CrossFade, on the phones with Reduce Motion on', () => {
  for (const [name, moves] of [
    ['where it changes in place, fades one over the other', false],
    [
      'where what changes it moves it, brings the new only once the old has gone',
      true
    ]
  ] as const)
    it(name, async () => {
      await prefer(true)
      const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!
      Object.defineProperty(Platform, 'OS', {
        configurable: true,
        value: 'ios'
      })
      restore = () => {
        Object.defineProperty(Platform, 'OS', os)
      }
      await render(saying('Replay', { moves }))
      await render(saying('Live', { moves }))
      let together = 0
      for (let frame = 0; frame < 30; frame++) {
        const [old] = leaving()
        const now = Number(
          (place().lastElementChild as HTMLElement).style.opacity
        )
        if (old != null && Number(old.style.opacity) > 0 && now > 0) together++
        await wait(8)
      }
      expect(together > 0).equals(!moves)
      expect(leaving()).length(0)
      expect(
        Number((place().lastElementChild as HTMLElement).style.opacity)
      ).equals(1)
    })
})

describe('CrossFade, pinned to an edge', () => {
  const rem = (value: number): string => `${tsBallpark.rem(value)}px`
  const inner = (): HTMLElement => place().firstElementChild as HTMLElement

  for (const [pinned, edges] of [
    ['end', { right: '0px', top: '0px', left: 'auto' }],
    ['start', { left: '0px', top: '0px', right: 'auto' }],
    ['center', { left: '50%', top: '50%', right: 'auto' }]
  ] as const)
    it(`keeps its ${pinned} where it was while its box eases to the new size`, async () => {
      await prefer(false)
      laidOut()
      const view = (text: string | null): React.ReactElement =>
        saying(text, { pinned, room: 16 })
      await render(view('FINAL'))
      expect(place().style.width).equals('50px')
      expect(place().style.height).equals('20px')
      const held = inner().getAttribute('style')
      const at = getComputedStyle(inner())
      const where = inner().getAttribute('class')
      expect(at.position).equals('absolute')
      expect(at.width).equals(rem(16))
      for (const side of ['left', 'top', 'right'] as const)
        expect(at[side], side).equals(edges[side])
      await render(view('IN PROGRESS'))
      const start = parseFloat(place().style.width)
      expect(start).greaterThanOrEqual(50)
      expect(start).lessThan(110)
      await wait(80)
      const midway = parseFloat(place().style.width)
      expect(midway).greaterThan(50)
      expect(midway).lessThan(110)
      expect(leaving().map(node => node.textContent)).deep.equals(['FINAL'])
      await wait(300)
      expect(place().style.width).equals('110px')
      // Down to nothing, and back.
      await render(view(null))
      await wait(300)
      expect(place().style.width).equals('0px')
      expect(place().style.height).equals('0px')
      await render(view('FINAL'))
      await wait(300)
      expect(place().style.width).equals('50px')
      expect(inner().getAttribute('style')).equals(held)
      expect(inner().getAttribute('class')).equals(where)
    })

  it('has more room to draw in where the phone draws its words larger', async () => {
    await prefer(false)
    laidOut()
    const { get } = Dimensions
    const measured = restore
    restore = () => {
      measured()
      Dimensions.get = get
    }
    const size = { ...get('window'), fontScale: 3 }
    Dimensions.get = () => size
    await render(saying('FINAL', { pinned: 'center', room: 16 }))
    const at = getComputedStyle(inner())
    expect([at.width, at.height]).deep.equals([rem(48), rem(9)])
    expect([at.marginLeft, at.marginTop]).deep.equals([rem(-24), rem(-4.5)])
  })

  it('takes a size its own words take later at once, and one it is told from the first', async () => {
    await prefer(false)
    laidOut()
    const size = { width: 30, height: 24 }
    await render(saying('A', { pinned: 'end', room: 4, size }))
    expect(place().style.width).equals('30px')
    await render(saying(null, { pinned: 'end', room: 4, size }))
    await wait(300)
    // Its children always have that height, so it keeps it.
    expect(place().style.width).equals('0px')
    expect(place().style.height).equals('24px')
    await render(
      <React.Fragment key="measured">
        {saying('FINAL', { pinned: 'end', room: 16 })}
      </React.Fragment>
    )
    const shown = inner().firstElementChild as HTMLElement & {
      __reactLayoutHandler: (event: unknown) => void
    }
    await act(async () => {
      shown.__reactLayoutHandler({
        nativeEvent: { layout: { x: 0, y: 0, width: 64, height: 20 } }
      })
    })
    await wait(30)
    expect(place().style.width).equals('64px')
  })

  for (const pinned of ['end', 'start'] as const)
    it(`asked to be at once, stands in its row's own layout at the size of what it shows, and fades what goes out at its ${pinned}`, async () => {
      await prefer(false)
      laidOut()
      const view = (text: string | null): React.ReactElement =>
        saying(text, { pinned, room: 16, atOnce: true })
      await render(view('FINAL'))
      await render(view('IN PROGRESS'))
      // No size of its own: the row has the new one as it is laid out.
      expect(place().style.width).equals('')
      const shown = place().lastElementChild!
      expect(shown.textContent).equals('IN PROGRESS')
      expect(getComputedStyle(shown).position).not.equals('absolute')
      expect(fadesIn(shown)).equals(true)
      const [old] = leaving()
      expect(old.textContent).equals('FINAL')
      const at = getComputedStyle(old)
      expect(at.position).equals('absolute')
      expect(at.width).equals(rem(16))
      expect([at.left, at.right]).deep.equals(
        pinned === 'end' ? ['auto', '0px'] : ['0px', 'auto']
      )
      await wait(250)
      expect(words()).equals('IN PROGRESS')
      expect(leaving()).length(0)
      await render(view(null))
      await wait(250)
      expect(place().childElementCount).equals(0)
    })

  it('takes its new size at once with Reduce Motion on, and only fades', async () => {
    await prefer(true)
    laidOut()
    const view = (text: string): React.ReactElement =>
      saying(text, { pinned: 'end', room: 16 })
    await render(view('FINAL'))
    await render(view('IN PROGRESS'))
    expect(place().style.width).equals('110px')
    expect(leaving()).length(1)
    await wait(30)
    expect(place().style.width).equals('110px')
  })
})

describe('MovedView, beside a CrossFade', () => {
  /** Places each view by its test id, lower while `rows` stands above them. */
  function placed(rows = 120): void {
    const tops: Record<string, number> = { outer: 180, inner: 200 }
    const proto = window.HTMLElement.prototype
    Object.defineProperty(proto, 'getBoundingClientRect', {
      configurable: true,
      value(this: HTMLElement) {
        let top = tops[this.dataset.testid ?? ''] ?? 0
        if (top > 0 && at('rows') != null) top += rows
        for (const id of ['inner', 'outer']) {
          const { transform } =
            this.closest<HTMLElement>(`[data-testid="${id}"]`)?.style ?? {}
          const by = /translateY\((-?[\d.]+)px\)/.exec(transform ?? '')
          if (by != null) top += Number(by[1])
        }
        return new window.DOMRect(0, top, 100, 20)
      }
    })
    restore = () => {
      Reflect.deleteProperty(proto, 'getBoundingClientRect')
    }
  }
  const at = (testID: string): HTMLElement =>
    host.querySelector<HTMLElement>(`[data-testid="${testID}"]`)!
  const view = (arrangement: string): React.ReactElement => (
    <>
      {arrangement !== '' && <Text testID="rows">{arrangement}</Text>}
      <MovedView arrangement={arrangement} testID="outer">
        <MovedView arrangement={arrangement} testID="inner">
          <Text>Below</Text>
        </MovedView>
      </MovedView>
    </>
  )

  it('with Reduce Motion on, fades out where it was and in where it goes, once for all it holds', async () => {
    await prefer(true)
    placed()
    await render(view('rows'))
    expect(at('outer').style.transform).equals('')
    await render(view(''))
    // Drawn where it was, in the frame that moved it.
    expect(at('outer').style.transform).includes('translateY(120px)')
    expect(at('inner').style.transform).not.includes('px')
    // Every style it is given until it stands in its new place.
    const drawn: Array<{ faded: boolean; moved: boolean }> = []
    const watch = new MutationObserver(() => {
      const { opacity, transform } = at('outer').style
      drawn.push({
        faded: Number(opacity) < 1,
        moved: !transform.includes('120px')
      })
    })
    watch.observe(at('outer'), { attributeFilter: ['style'] })
    await wait(400)
    watch.disconnect()
    expect(drawn.some(({ faded, moved }) => faded && !moved)).equals(true)
    expect(drawn.find(({ moved }) => moved)?.faded).equals(true)
    expect(at('outer').style.transform).not.includes('120px')
    expect(Number(at('outer').style.opacity)).equals(1)
  })

  it('with Reduce Motion on, does nothing for one the page keeps in its place', async () => {
    await prefer(true)
    placed()
    let held = true
    const kept = (arrangement: string): React.ReactElement => (
      <>
        {arrangement !== '' && <Text testID="rows">{arrangement}</Text>}
        <MovedView arrangement={arrangement} held={() => held} testID="outer" />
      </>
    )
    await render(kept('rows'))
    await render(kept(''))
    expect(at('outer').style.transform).not.includes('px')
    held = false
    await render(kept('rows'))
    expect(at('outer').style.transform).includes('px')
  })

  it('with Reduce Motion on, does nothing for one that did not move', async () => {
    await prefer(true)
    placed(0)
    await render(view('rows'))
    await render(view(''))
    await wait(30)
    expect(at('outer').style.transform).not.includes('px')
    expect(Number(at('outer').style.opacity)).equals(1)
  })

  it('on a phone with Reduce Motion on, where a parent carries it, is unseen in the commit that moves it and then fades in, however often it is moved', async () => {
    await prefer(true)
    const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' })
    restore = () => {
      Object.defineProperty(Platform, 'OS', os)
    }
    const drawn = (): number => {
      const { style, firstElementChild } = at('carried')
      const inner = (firstElementChild as HTMLElement).style.opacity
      return (
        (style.opacity === '' ? 1 : Number(style.opacity)) *
        (inner === '' ? 1 : Number(inner))
      )
    }
    // `act` holds back a render asked for meanwhile until it ends.
    const settle = async (): Promise<void> => {
      for (let turn = 0; turn < 12; turn++) await wait(25)
    }
    const seen: number[] = []
    function Row({ of }: { of: string }): React.ReactElement {
      React.useLayoutEffect(() => {
        seen.push(drawn())
      }, [of])
      return <Text>{of}</Text>
    }
    const moved = (arrangement: string): React.ReactElement => (
      <>
        <MovedView arrangement={arrangement} carried testID="carried">
          <Row of={arrangement} />
        </MovedView>
        <MovedView arrangement={arrangement} testID="own" />
      </>
    )
    await render(moved('rows'))
    await render(moved(''))
    expect(seen).deep.equals([1, 0])
    expect(at('own').style.opacity).equals('')
    await settle()
    expect(drawn()).equals(1)
    // Moved again before it is back, once and again.
    for (const arrangement of ['a', 'b', 'c']) {
      await render(moved(arrangement))
      await wait(40)
    }
    expect(seen.slice(2)).deep.equals([0, 0, 0])
    await settle()
    expect(drawn()).equals(1)
  })

  describe('carried on a phone, always ends on show', () => {
    const drawn = (): number => {
      const { style, firstElementChild } = at('carried')
      const inner = (firstElementChild as HTMLElement).style.opacity
      return (
        (style.opacity === '' ? 1 : Number(style.opacity)) *
        (inner === '' ? 1 : Number(inner))
      )
    }
    const hidden = (): boolean => at('carried').style.opacity === '0'
    const settle = async (): Promise<void> => {
      for (let turn = 0; turn < 16; turn++) await wait(25)
    }
    const moved = (arrangement: string): React.ReactElement => (
      <MovedView arrangement={arrangement} carried testID="carried">
        <Text>row</Text>
      </MovedView>
    )
    let tell: (reduced: boolean) => void = () => undefined

    beforeEach(async () => {
      const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!
      Object.defineProperty(Platform, 'OS', {
        configurable: true,
        value: 'ios'
      })
      restore = () => {
        Object.defineProperty(Platform, 'OS', os)
      }
      await prefer(true)
      AccessibilityInfo.addEventListener = ((
        _name: string,
        listener: (reduced: boolean) => void
      ) => {
        tell = listener
        return { remove: () => undefined }
      }) as unknown as typeof subscribe
      await render(<></>)
      await render(moved(''))
      await wait(0)
    })

    it('where the frame that would show it never comes', async () => {
      const frame = globalThis.requestAnimationFrame
      globalThis.requestAnimationFrame = () => 0
      await render(moved('a'))
      const still = hidden()
      await wait(60)
      const later = hidden()
      globalThis.requestAnimationFrame = frame
      expect([still, later]).deep.equals([true, true])
      await wait(60)
      expect(hidden()).equals(false)
      await settle()
      expect(drawn()).equals(1)
    })

    it('moved a second time while it is out of sight', async () => {
      await render(moved('a'))
      expect(hidden()).equals(true)
      await render(moved('b'))
      expect(hidden()).equals(true)
      await settle()
      expect(drawn()).equals(1)
    })

    it('with Reduce Motion turned off while it is out of sight, then moved', async () => {
      await render(moved('a'))
      expect(hidden()).equals(true)
      await act(async () => {
        tell(false)
      })
      await settle()
      expect(drawn()).equals(1)
      await render(moved('b'))
      expect(drawn()).equals(1)
    })

    it('with Reduce Motion turned off and moved again, both while it is out of sight', async () => {
      await render(moved('a'))
      await act(async () => {
        tell(false)
      })
      await render(moved('b'))
      expect(hidden()).equals(false)
      await settle()
      expect(drawn()).equals(1)
    })
  })

  it('on a phone with Reduce Motion on fades where it moved, not where it only took another size, and begins a turn by itself for a move nobody named', async () => {
    let own: ReturnType<typeof useMoved>
    function Probe(): null {
      own = useMoved('')
      return null
    }
    const laid = (y: number, height: number): void => {
      own.handleLayout?.({
        nativeEvent: { layout: { x: 0, y, width: 9, height } }
      } as unknown as LayoutChangeEvent)
    }
    await prefer(true)
    await render(<Probe key="web" />)
    expect(own!.handleLayout).equals(undefined)
    const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' })
    restore = () => {
      Object.defineProperty(Platform, 'OS', os)
    }
    await render(<Probe key="phone" />)
    const size = { targetWidth: 9, currentWidth: 9, currentHeight: 20 }
    const at = { targetOriginX: 0, currentOriginX: 0, currentOriginY: 0 }
    const fades = (targetOriginY: number, targetHeight: number): boolean =>
      'opacity' in
      (own.layout as LayoutAnimationFunction)({
        ...size,
        ...at,
        targetOriginY,
        targetHeight
      } as unknown as Parameters<LayoutAnimationFunction>[0]).animations
    expect([fades(40, 20), fades(0, 40)]).deep.equals([true, false])

    // Past any turn begun before.
    await wait(100)
    const opacity = makeMutable(1)
    opacity.value = inTurn(
      withTiming(0, { duration: 30, reduceMotion: ReduceMotion.Never })
    )
    laid(0, 20)
    laid(0, 40)
    await wait(40)
    expect(opacity.value).equals(1)
    laid(40, 40)
    await wait(70)
    expect(opacity.value).equals(0)
    await prefer(false)
    await render(<Probe key="moving" />)
    expect(own!.handleLayout).equals(undefined)
  })

  it('moving, goes along with the layout and carries nothing of its own', async () => {
    await prefer(false)
    placed()
    await render(view('rows'))
    await render(view(''))
    expect(at('outer').style.transform).equals('')
    expect(at('outer').style.opacity).equals('')
  })
})
