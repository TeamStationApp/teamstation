import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Text } from 'react-native'

import { ThemeProvider } from '../theme/ThemeContext'
import {
  Expanding,
  measuringHeight,
  measuringOn,
  MOST_EASED,
  useBulkChanges,
  useKept,
  useKeptChildren,
  useReorders
} from './Expanding'
import {
  easeInOutCubic,
  easeOutCubic,
  REDUCED_MS,
  STALL_MS,
  steadyTiming
} from './stateMotion'

let root: Root | undefined

afterEach(async function () {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  document.body.innerHTML = ''
})

async function draw(node: React.ReactElement): Promise<void> {
  if (root == null) {
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  }
  await act(async () => {
    root!.render(<ThemeProvider>{node}</ThemeProvider>)
    await new Promise(resolve => setTimeout(resolve, 15))
  })
}

async function wait(ms: number): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}

/** Lets a collapse, or a grow, run to its end. */
async function settle(): Promise<void> {
  await wait(REDUCED_MS + 80)
}

/** The node drawn with `testID`, or null. */
const drawn = (id: string): HTMLElement | null =>
  document.querySelector(`[data-testid="${id}"]`)

/** Whether the node drawn with `testID` clips what it holds. */
const clip = (id: string): string => getComputedStyle(drawn(id)!).overflowY

/** The props a node's nearest component with `name` was given. */
function propsWith(node: Element, name: string): Record<string, unknown> {
  const at = Object.keys(node).find(k => k.startsWith('__reactFiber'))!
  let fiber = (node as unknown as Record<string, any>)[at]
  while (fiber != null && fiber.memoizedProps?.[name] === undefined)
    fiber = fiber.return
  return fiber.memoizedProps
}

describe('a view that grows open and collapses shut', function () {
  it('together, grows in once its content has laid out, or all the same when it never does', async function () {
    const opacity = (): number => Number(drawn('grows')!.style.opacity)
    for (const lays of [true, false]) {
      const from = performance.now()
      await draw(
        <Expanding testID="grows" key={String(lays)} open appear together>
          <Text>Row</Text>
        </Expanding>
      )
      await settle()
      const waits = opacity()
      // On a machine this slow it has stopped waiting, as it should.
      if (performance.now() - from < STALL_MS)
        expect(waits, 'waits for its height').eq(0)
      if (lays) {
        const { onLayout } = propsWith(
          drawn('grows')!.firstElementChild!,
          'onLayout'
        ) as {
          onLayout: (event: {
            nativeEvent: { layout: { width: number; height: number } }
          }) => void
        }
        act(() => {
          onLayout({ nativeEvent: { layout: { width: 90, height: 40 } } })
        })
      } else await wait(STALL_MS)
      const until = performance.now() + 3 * STALL_MS
      while (
        (opacity() < 1 || clip('grows') === 'hidden') &&
        performance.now() < until
      )
        await wait(20)
      expect(opacity()).eq(1)
      expect(clip('grows')).not.eq('hidden')
    }
  })

  it('takes no focus while a quiet one shuts, so nothing scrolls it', async function () {
    const view = (open: boolean, quiet = true): React.ReactElement => (
      <Expanding testID="shuts" open={open} quiet={quiet}>
        <Text>Row</Text>
      </Expanding>
    )
    await draw(view(true))
    expect(drawn('shuts')!.hasAttribute('inert')).eq(false)
    await draw(view(false))
    expect(drawn('shuts')!.hasAttribute('inert')).eq(true)
    await draw(view(true))
    expect(drawn('shuts')!.hasAttribute('inert')).eq(false)
    // One that is not quiet is left as it was.
    await draw(view(false, false))
    expect(drawn('shuts')!.hasAttribute('inert')).eq(false)
  })

  it('draws what the screen first shows at once, and keeps it drawn while it collapses', async function () {
    const view = (open: boolean, label: string): React.ReactElement => (
      <Expanding testID="grows" open={open} gap={10}>
        <Text>{label}</Text>
      </Expanding>
    )
    await draw(view(true, 'First'))
    expect(drawn('grows')?.textContent).eq('First')
    // Not clipped while open: a drag inside it is never cut off.
    expect(clip('grows')).not.eq('hidden')
    // It measures what it holds, to collapse from that height.
    const inner = drawn('grows')!.firstElementChild!
    const onLayout = propsWith(inner, 'onLayout').onLayout as (event: {
      nativeEvent: { layout: { height: number } }
    }) => void
    act(() => {
      onLayout({ nativeEvent: { layout: { height: 40 } } })
    })
    // Shut, it shows what it last showed while it collapses, then nothing.
    await draw(view(false, 'Second'))
    expect(drawn('grows')?.textContent).eq('First')
    expect(clip('grows')).eq('hidden')
    await settle()
    expect(drawn('grows')).eq(null)
    // Opened again, it grows in, clipped until it is open.
    await draw(view(true, 'Third'))
    expect(drawn('grows')?.textContent).eq('Third')
    expect(clip('grows')).eq('hidden')
    await settle()
    expect(clip('grows')).not.eq('hidden')
  })

  it('grows in when it is added open to what is on screen', async function () {
    await draw(
      <Expanding testID="added" open appear>
        <Text>Added</Text>
      </Expanding>
    )
    expect(clip('added')).eq('hidden')
    await settle()
    expect(clip('added')).not.eq('hidden')
  })

  it('draws nothing when it starts shut', async function () {
    await draw(
      <Expanding testID="shut" open={false}>
        <Text>Hidden</Text>
      </Expanding>
    )
    expect(drawn('shut')).eq(null)
  })
})

describe('a view with its own clock, or that eases its own height', function () {
  /** Waits `ms` inside `act`. */
  async function wait(ms: number): Promise<void> {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, ms))
    })
  }
  /** Tells the view with `id` its content is now `height` high. */
  function layOut(id: string, height: number): void {
    const inner = drawn(id)!.firstElementChild!
    const onLayout = propsWith(inner, 'onLayout').onLayout as (event: {
      nativeEvent: { layout: { height: number } }
    }) => void
    act(() => {
      onLayout({ nativeEvent: { layout: { height } } })
    })
  }
  const height = (id: string): string => drawn(id)!.style.height

  it('opens and closes in `ms`, whatever Reduce Motion asks', async function () {
    const view = (open: boolean): React.ReactElement => (
      <Expanding testID="timed" open={open} ms={REDUCED_MS * 4}>
        <Text>Timed</Text>
      </Expanding>
    )
    await draw(view(true))
    layOut('timed', 30)
    await draw(view(false))
    // Past the usual cross-fade it is still collapsing.
    await settle()
    expect(drawn('timed')).not.eq(null)
    // A slow frame counts for no more than its share of the ease, so on a
    // busy machine it runs past `ms`: it is over when the view goes.
    while (drawn('timed') != null) await wait(REDUCED_MS)
    // Opening takes as long: clipped past the usual time, then settled.
    await draw(view(true))
    await settle()
    expect(clip('timed')).eq('hidden')
    while (clip('timed') === 'hidden') await wait(REDUCED_MS)
  })

  it("with `resize`, eases an open view to its content's new height", async function () {
    const view = (label: string): React.ReactElement => (
      <Expanding testID="sized" open resize>
        <Text>{label}</Text>
      </Expanding>
    )
    await draw(view('One line'))
    layOut('sized', 40)
    await wait(40)
    // Settled, it holds the content's height and does not clip.
    expect(height('sized')).eq('40px')
    expect(clip('sized')).not.eq('hidden')
    await draw(view('Two\nlines'))
    layOut('sized', 80)
    // It clips while it eases, from the height it had.
    expect(clip('sized')).eq('hidden')
    await wait(40)
    expect(parseFloat(height('sized'))).within(40.01, 79.99)
    // A layout event for a move alone does not end the ease.
    layOut('sized', 80)
    expect(parseFloat(height('sized'))).within(40.01, 79.99)
    await settle()
    expect(height('sized')).eq('80px')
    expect(clip('sized')).not.eq('hidden')
    // Shorter again: eased back down the same way.
    layOut('sized', 20)
    expect(clip('sized')).eq('hidden')
    await settle()
    expect(height('sized')).eq('20px')
  })

  it('lays its content out as tall as it is on a phone, clear of its shadows', function () {
    for (const os of ['ios', 'android'] as const) {
      const style = measuringOn(os)
      expect(style?.overflow).equals('scroll')
      // Its edges are outside the content's, which stays where it was.
      expect(style?.padding).greaterThan(24)
      expect(style?.margin).equals(-Number(style?.padding))
      // What is beside it keeps its presses.
      expect(style?.pointerEvents).equals('box-none')
    }
    expect(measuringOn('web')).equals(undefined)
  })

  it('on a phone, clips no lower than the height it is drawn at, so a taller content that leaves is never cut', function () {
    const room = 2 * Number(measuringOn('ios')?.padding)
    expect(measuringHeight(600)).equals(600 + room)
    expect(measuringHeight(0)).equals(room)
    // Not laid out yet.
    expect(measuringHeight(-1)).equals(room)
  })

  it('with `resizeOn`, eases only a height that comes with another key', async function () {
    const view = (key: string): React.ReactElement => (
      <Expanding testID="keyed" open resize resizeOn={key}>
        <Text>Rows</Text>
      </Expanding>
    )
    await draw(view('all'))
    layOut('keyed', 400)
    await settle()
    // Rows that measured otherwise than guessed: taken at once.
    layOut('keyed', 460)
    await wait(20)
    expect(height('keyed')).eq('460px')
    expect(clip('keyed')).not.eq('hidden')
    // Another key: eased, and a height that comes meanwhile is followed.
    await draw(view('found'))
    layOut('keyed', 200)
    expect(clip('keyed')).eq('hidden')
    await wait(20)
    expect(parseFloat(height('keyed'))).within(200.01, 459.99)
    layOut('keyed', 180)
    await wait(20)
    expect(parseFloat(height('keyed'))).within(180.01, 459.99)
    await settle()
    expect(height('keyed')).eq('180px')
    // The same key again: at once.
    layOut('keyed', 240)
    await wait(20)
    expect(height('keyed')).eq('240px')
    // Another key at the same height: what comes well after it is at once.
    await draw(view('sorted'))
    layOut('keyed', 240)
    await wait(600)
    layOut('keyed', 300)
    await wait(20)
    expect(height('keyed')).eq('300px')
  })

  it('with a `gentle` resize, eases to the new height in and out', async function () {
    await draw(
      <>
        <Expanding testID="soft" open resize="gentle" ms={REDUCED_MS * 6}>
          <Text>Soft</Text>
        </Expanding>
        <Expanding testID="plain" open resize ms={REDUCED_MS * 6}>
          <Text>Plain</Text>
        </Expanding>
      </>
    )
    for (const id of ['soft', 'plain']) layOut(id, 80)
    await wait(40)
    for (const id of ['soft', 'plain']) layOut(id, 180)
    await wait(REDUCED_MS * 1.5)
    // A quarter of the way: slow first, where the plain one is fast first.
    expect(parseFloat(height('soft'))).within(80.01, 125)
    expect(parseFloat(height('plain'))).within(125, 179.99)
    await wait(REDUCED_MS * 6)
    for (const id of ['soft', 'plain']) {
      expect(height(id)).eq('180px')
      expect(clip(id)).not.eq('hidden')
    }
  })

  it('with `resize`, follows a content that changes on every frame', async function () {
    const view = (label: string): React.ReactElement => (
      <Expanding testID="follows" open resize>
        <Text>{label}</Text>
      </Expanding>
    )
    await draw(view('Rows'))
    layOut('follows', 256)
    await settle()
    let last = 256
    for (const h of [268, 289, 297, 313, 320]) {
      layOut('follows', h)
      await wait(20)
      // It moves on each time, never past the content.
      const now = parseFloat(height('follows'))
      expect(now).within(last + 0.01, h)
      last = now
    }
    await settle()
    expect(height('follows')).eq('320px')
  })

  it('with `resize`, eases down to an empty content and up again, but not to a page that hides it', async function () {
    const event = { nativeEvent: { layout: { width: 0, height: 0 } } }
    await draw(
      <Expanding testID="emptied" open resize>
        <Text>Rows</Text>
      </Expanding>
    )
    layOut('emptied', 90)
    await wait(40)
    // Hidden, it has no width either: it keeps its height.
    const inner = drawn('emptied')!.firstElementChild!
    act(() => {
      ;(propsWith(inner, 'onLayout').onLayout as (e: typeof event) => void)(
        event
      )
    })
    await settle()
    expect(height('emptied')).eq('90px')
    layOut('emptied', 0)
    await settle()
    expect(height('emptied')).eq('0px')
    layOut('emptied', 90)
    await wait(30)
    expect(parseFloat(height('emptied'))).within(0.01, 89.99)
    await settle()
    expect(height('emptied')).eq('90px')
  })

  it('without `resize`, keeps its own height free once open', async function () {
    await draw(
      <Expanding testID="free" open>
        <Text>Free</Text>
      </Expanding>
    )
    layOut('free', 40)
    await wait(40)
    layOut('free', 80)
    expect(clip('free')).not.eq('hidden')
    expect(height('free')).not.eq('40px')
  })
})

describe('the clock it moves on', function () {
  interface Frames {
    current: number
    finished?: boolean
    onStart: (own: Frames, from: number, now: number, was: unknown) => void
    onFrame: (own: Frames, now: number) => boolean
  }
  /** A timing from `from` to `to` begun at `now`, over `was` if given. */
  function begin(from: number, to: number, now: number, was?: Frames): Frames {
    const made = steadyTiming(to, {
      duration: 120,
      easing: (t: number) => t
    }) as unknown as Frames
    made.onStart(made, from, now, was ?? null)
    // Reanimated steps an animation once as it starts it.
    expect(made.onFrame(made, now)).eq(false)
    expect(made.current).eq(from)
    return made
  }

  it('counts a frame that keeps up whole, and a slow one as a 34 ms one', function () {
    const run = begin(0, 120, 1000)
    // The first frame counts as one, however late the page draws it.
    expect(run.onFrame(run, 1500)).eq(false)
    expect(run.current).closeTo(16.7, 0.1)
    expect(run.onFrame(run, 1520)).eq(false)
    expect(run.current).closeTo(36.7, 0.1)
    expect(run.onFrame(run, 2520)).eq(false)
    expect(run.current).closeTo(70.7, 0.1)
    // A time before the last frame's moves it nowhere.
    expect(run.onFrame(run, 2400)).eq(false)
    expect(run.current).closeTo(70.7, 0.1)
    expect(run.onFrame(run, 2434)).eq(false)
    expect(run.onFrame(run, 2468)).eq(true)
    expect(run.current).eq(120)
  })

  it('goes on from the last frame of the one it takes over, and starts afresh after one that ended', function () {
    const was = begin(0, 100, 1000)
    was.onFrame(was, 1016)
    const next = begin(was.current, 200, 1016, was)
    const from = next.current
    next.onFrame(next, 1026)
    expect(next.current).closeTo(from + ((200 - from) * 10) / 120, 0.1)
    was.finished = true
    const after = begin(0, 120, 5000, was)
    after.onFrame(after, 5001)
    expect(after.current).closeTo(16.7, 0.1)
  })
})

describe('the eases it moves on', function () {
  it('hold at their ends, so a timing sampled before it started never runs backwards', function () {
    for (const ease of [easeOutCubic, easeInOutCubic]) {
      expect(ease(-0.5)).eq(0)
      expect(ease(0)).eq(0)
      expect(ease(1)).eq(1)
      expect(ease(1.5)).eq(1)
      // Between, they only rise.
      let last = 0
      for (let t = 0.05; t <= 1; t += 0.05) {
        expect(ease(t)).gte(last)
        last = ease(t)
      }
    }
    // Out: fast first. In and out: slow first, half way at the middle.
    expect(easeOutCubic(0.2)).closeTo(0.488, 0.001)
    expect(easeInOutCubic(0.2)).closeTo(0.032, 0.001)
    expect(easeInOutCubic(0.5)).closeTo(0.5, 0.001)
  })

  it('with `gentleClose`, fades out from the first frame while its height eases in and out', async function () {
    const view = (open: boolean): React.ReactElement => (
      <Expanding testID="gentle" open={open} gentleClose ms={REDUCED_MS * 6}>
        <Text>Gentle</Text>
      </Expanding>
    )
    await draw(view(true))
    const inner = drawn('gentle')!.firstElementChild!
    const onLayout = propsWith(inner, 'onLayout').onLayout as (event: {
      nativeEvent: { layout: { height: number } }
    }) => void
    act(() => {
      onLayout({ nativeEvent: { layout: { height: 100 } } })
    })
    await draw(view(false))
    const node = drawn('gentle')!
    // Slow frames count for less, so a busy machine is slower to get there.
    const deadline = Date.now() + 5000
    while (Number(node.style.opacity) >= 0.6 && Date.now() < deadline)
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 5))
      })
    // Mostly faded, still most of its height, where an ease out would have
    // shut it by as much as it has faded.
    expect(Number(node.style.opacity)).lessThan(0.6)
    expect(parseFloat(node.style.height)).greaterThan(75)
  })
})

describe('a list that keeps what it lost while it collapses', function () {
  let seen: Array<{ key: string; open: boolean; appear: boolean }> = []
  function Listed({ items }: { items: string[] }): null {
    seen = useKept(items, item => item).map(({ key, open, appear }) => ({
      key,
      open,
      appear
    }))
    return null
  }
  /** Lets what left go from the list, long after it has collapsed. */
  async function gone(): Promise<void> {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, STALL_MS + 200))
    })
  }
  const keys = (): string[] =>
    seen.map(one => one.key + (one.open ? '' : ' (leaving)'))

  it('keeps a removed item in its place, shut, until it has collapsed', async function () {
    await draw(<Listed items={['a', 'b', 'c']} />)
    expect(keys()).deep.eq(['a', 'b', 'c'])
    expect(seen.every(one => !one.appear)).eq(true)
    await draw(<Listed items={['a', 'c']} />)
    expect(keys()).deep.eq(['a', 'b (leaving)', 'c'])
    await gone()
    expect(keys()).deep.eq(['a', 'c'])
    // One added later grows in; the first taken away leaves from the top.
    await draw(<Listed items={['c', 'd']} />)
    expect(keys()).deep.eq(['a (leaving)', 'c', 'd'])
    expect(seen.find(one => one.key === 'd')?.appear).eq(true)
    // Back before it has gone, it opens again where the list puts it.
    await draw(<Listed items={['a', 'c', 'd']} />)
    expect(keys()).deep.eq(['a', 'c', 'd'])
    await settle()
    expect(keys()).deep.eq(['a', 'c', 'd'])
    // One there from the first draw that left and comes back grows in.
    await draw(<Listed items={['a', 'b', 'c', 'd']} />)
    expect(seen.find(one => one.key === 'b')?.appear).eq(true)
    expect(seen.find(one => one.key === 'c')?.appear).eq(false)
  })

  it('eases a bounded number of a change’s items, however many come or go, and counts such a change', async function () {
    let seen: Array<{ key: string; open: boolean; appear: boolean }> = []
    let bulk = -1
    function List({ items }: { items: string[] }): React.ReactElement {
      seen = useKept(items, item => item)
      bulk = useBulkChanges(items)
      return <></>
    }
    const many = Array.from({ length: 300 }, (_, at) => 'p' + at)
    await draw(<List items={['a', 'b']} />)
    // A few: each eases, and it is no bulk change.
    await draw(<List items={['a', 'b', 'c']} />)
    expect(seen.filter(one => one.appear).map(one => one.key)).deep.eq(['c'])
    expect(bulk).eq(0)
    // Many: the first of them ease, the rest come drawn.
    await draw(<List items={['a', 'b', 'c', ...many]} />)
    expect(seen).length(303)
    expect(
      seen.filter(one => one.appear && one.key !== 'c').map(one => one.key)
    ).deep.eq(many.slice(0, MOST_EASED))
    expect(bulk).eq(1)
    // And the same as they go; those that go at once are not kept.
    await draw(<List items={['a', 'b', 'c']} />)
    expect(seen.filter(one => !one.open).map(one => one.key)).deep.eq(
      many.slice(0, MOST_EASED)
    )
    expect(bulk).eq(2)
    // The same items again is no change.
    await draw(<List items={['c', 'b', 'a']} />)
    expect(bulk).eq(2)
  })

  it('counts a change of order among the items that stay, and none for one that comes or goes', async function () {
    let reorders = -1
    function List({ items }: { items: string[] }): null {
      reorders = useReorders(items)
      return null
    }
    await draw(<List items={['a', 'b', 'c']} />)
    expect(reorders).eq(0)
    await draw(<List items={['a', 'c']} />)
    await draw(<List items={['d', 'a', 'c']} />)
    expect(reorders).eq(0)
    await draw(<List items={['d', 'c', 'a']} />)
    expect(reorders).eq(1)
    // The same order again, and a move beside one that goes.
    await draw(<List items={['d', 'c', 'a']} />)
    expect(reorders).eq(1)
    await draw(<List items={['a', 'c']} />)
    expect(reorders).eq(2)
  })

  it('keys children by their own keys, or by place', async function () {
    let rows: string[] = []
    function Children({ children }: { children: React.ReactNode }): null {
      rows = useKeptChildren(children).map(one => one.key)
      return null
    }
    await draw(
      <Children>
        <Text key="one">One</Text>
        loose
      </Children>
    )
    expect(rows).length(2)
    expect(rows[0]).contains('one')
    expect(rows[1]).eq('1')
  })
})
