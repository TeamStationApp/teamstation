import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type {
  NativeScrollEvent,
  NativeSyntheticEvent,
  ScrollView
} from 'react-native'

import type { PinnedHead } from '../components/pinnedHead'
import {
  followAfterScroll,
  type PageTailFollow,
  type TailFollow,
  usePageTailFollow,
  useTailFollow
} from './tailFollow'

let root: Root | undefined
let host: HTMLDivElement | undefined
afterEach(async () => {
  await act(async () => {
    root?.unmount()
  })
  host?.remove()
  root = undefined
})

/** The hook, mounted, with a scroll view that records where it was sent. */
async function mount(): Promise<{
  tail: () => TailFollow
  scrolls: Array<{ animated?: boolean }>
}> {
  let latest: TailFollow | undefined
  const scrolls: Array<{ animated?: boolean }> = []
  function Probe(): null {
    const tail = useTailFollow()
    tail.ref.current = {
      scrollToEnd: (options?: { animated?: boolean }) => {
        scrolls.push(options ?? {})
      }
    } as unknown as React.ComponentRef<typeof ScrollView>
    latest = tail
    return null
  }
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(<Probe />)
  })
  return { tail: () => latest!, scrolls }
}

function scrolled(y: number): NativeSyntheticEvent<NativeScrollEvent> {
  const event: unknown = {
    nativeEvent: {
      contentOffset: { x: 0, y },
      contentSize: { width: 300, height: 500 },
      layoutMeasurement: { width: 300, height: 100 }
    }
  }
  return event as NativeSyntheticEvent<NativeScrollEvent>
}
/** An event a handler takes but does not read. */
const unread: unknown = {}

async function call(run: () => void): Promise<void> {
  await act(async () => {
    run()
  })
}

describe('tail follow', function () {
  it('scrolls to the end, animated, as content grows and on layout', async () => {
    const { tail, scrolls } = await mount()
    expect(tail().following).equals(true)
    await call(() => tail().scrollProps.onContentSizeChange?.(300, 500))
    await call(() => tail().scrollProps.onLayout?.(unread as never))
    expect(scrolls).deep.equals([{ animated: true }, { animated: true }])
    expect(tail().scrollProps.scrollEventThrottle).equals(16)
  })

  it('stops following on a drag and scrolls nowhere while stopped', async () => {
    const { tail, scrolls } = await mount()
    await call(() => tail().scrollProps.onScrollBeginDrag?.(unread as never))
    expect(tail().following).equals(false)
    await call(() => tail().scrollProps.onContentSizeChange?.(300, 600))
    expect(scrolls).deep.equals([])
  })

  it('stops following when scrolled up, and follows again at the bottom', async () => {
    const { tail } = await mount()
    await call(() => tail().scrollProps.onScroll?.(scrolled(400)))
    expect(tail().following).equals(true)
    await call(() => tail().scrollProps.onScroll?.(scrolled(200)))
    expect(tail().following).equals(false)
    // Half a point short of the end still counts as the end.
    await call(() => tail().scrollProps.onScroll?.(scrolled(398.5)))
    expect(tail().following).equals(true)
  })

  it('ignores a downward scroll short of the end', async () => {
    const { tail } = await mount()
    await call(() => tail().scrollProps.onScroll?.(scrolled(100)))
    await call(() => tail().scrollProps.onScroll?.(scrolled(200)))
    expect(tail().following).equals(true)
  })

  it('resumes by scrolling to the end, and resets without scrolling', async () => {
    const { tail, scrolls } = await mount()
    await call(() => tail().scrollProps.onScrollBeginDrag?.(unread as never))
    await call(() => {
      tail().resume()
    })
    expect(tail().following).equals(true)
    expect(scrolls).deep.equals([{ animated: true }])
    await call(() => tail().scrollProps.onScroll?.(scrolled(300)))
    await call(() => tail().scrollProps.onScrollBeginDrag?.(unread as never))
    await call(() => {
      tail().reset()
    })
    expect(tail().following).equals(true)
    expect(scrolls).has.length(1)
    // After a reset, a scroll from the top is not taken as scrolling up.
    await call(() => tail().scrollProps.onScroll?.(scrolled(0)))
    expect(tail().following).equals(true)
  })

  const at = (
    y: number,
    lastY: number
  ): Parameters<typeof followAfterScroll>[1] => ({
    y,
    lastY,
    viewport: 100,
    content: 500
  })

  it('follows at the end, and within two points of it', function () {
    expect(followAfterScroll(false, at(400, 0))).equals(true)
    expect(followAfterScroll(false, at(398, 0))).equals(true)
    expect(followAfterScroll(false, at(397.5, 0))).equals(false)
  })

  it('stops following when moved up, and leaves it as it was moving down short of the end', function () {
    expect(followAfterScroll(true, at(300, 302))).equals(false)
    // A point's jitter is not moving up.
    expect(followAfterScroll(true, at(300, 301))).equals(true)
    expect(followAfterScroll(true, at(300, 200))).equals(true)
    expect(followAfterScroll(false, at(300, 200))).equals(false)
  })

  /** The page hook, mounted, with a pinned head that records its ends. */
  async function mountPage(initial: { enabled: boolean }): Promise<{
    tail: () => PageTailFollow
    ends: boolean[]
    render: (enabled: boolean) => Promise<void>
  }> {
    let latest: PageTailFollow | undefined
    const ends: boolean[] = []
    const pinned: React.RefObject<PinnedHead | null> = {
      current: {
        scrollToEnd: (animated: boolean) => {
          ends.push(animated)
        }
      } as unknown as PinnedHead
    }
    function Probe(props: { enabled: boolean }): null {
      latest = usePageTailFollow({ pinned, enabled: props.enabled })
      return null
    }
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    const render = async (enabled: boolean): Promise<void> => {
      await act(async () => {
        root!.render(<Probe enabled={enabled} />)
      })
    }
    await render(initial.enabled)
    return { tail: () => latest!, ends, render }
  }

  it('follows from the start, leaving the growth to the head, and scrolls nowhere itself', async function () {
    const { tail, ends } = await mountPage({ enabled: true })
    expect(tail().following).equals(true)
    expect(tail().followEnd).equals(true)
    expect(ends).deep.equals([])
  })

  it('holds a stop at the end until the page moves, and follows again when it reaches the end', async function () {
    const { tail, ends } = await mountPage({ enabled: true })
    await call(() => {
      tail().onPosition({ y: 900, end: 900 })
    })
    await call(() => {
      tail().stop()
    })
    expect(tail().following).equals(false)
    // Reported from where it stands, still at the old end: no scroll.
    await call(() => {
      tail().onPosition({ y: 900, end: 900 })
    })
    expect(tail().following).equals(false)
    expect(tail().followEnd).equals(false)
    // Scrolled down to the new end by hand: followed again.
    await call(() => {
      tail().onPosition({ y: 1060, end: 1060 })
    })
    expect(tail().following).equals(true)
    // A stop then resume forgets where it stopped.
    await call(() => {
      tail().stop()
    })
    await call(() => {
      tail().resume()
    })
    expect(tail().following).equals(true)
    expect(ends).deep.equals([true])
  })

  it('stops on a drag, and scrolls nowhere until resumed', async function () {
    const { tail, ends } = await mountPage({ enabled: true })
    await call(() => {
      tail().pause()
    })
    expect(tail().following).equals(false)
    expect(tail().followEnd).equals(false)
    expect(ends).deep.equals([])
    await call(() => {
      tail().resume()
    })
    expect(tail().following).equals(true)
    expect(tail().followEnd).equals(true)
    expect(ends).deep.equals([true])
  })

  it('keeps following through a drag at the end, which the head may never report', async function () {
    const { tail, ends } = await mountPage({ enabled: true })
    await call(() => {
      tail().onPosition({ y: 900, end: 900 })
    })
    // A bounce at the end, or a page too short to scroll: no report follows.
    await call(() => {
      tail().pause()
    })
    expect(tail().following).equals(true)
    expect(ends).deep.equals([])
    // Away from the end, a drag stops it.
    await call(() => {
      tail().onPosition({ y: 600, end: 900 })
    })
    expect(tail().following).equals(false)
    await call(() => {
      tail().onPosition({ y: 900, end: 900 })
    })
    await call(() => {
      tail().onPosition({ y: 850, end: 900 })
    })
    expect(tail().following).equals(false)
    await call(() => {
      tail().onPosition({ y: 899, end: 900 })
    })
    expect(tail().following).equals(true)
    await call(() => {
      tail().onPosition({ y: 1000, end: 1200 })
    })
    await call(() => {
      tail().pause()
    })
    expect(tail().following).equals(false)
  })

  it('stops when told to, even at the end', async function () {
    const { tail, ends } = await mountPage({ enabled: true })
    await call(() => {
      tail().onPosition({ y: 900, end: 900 })
    })
    await call(() => {
      tail().stop()
    })
    expect(tail().following).equals(false)
    expect(tail().followEnd).equals(false)
    expect(ends).deep.equals([])
  })

  it('stops when the page moves up, and follows again at the end by hand', async function () {
    const { tail, ends } = await mountPage({ enabled: true })
    await call(() => {
      tail().onPosition({ y: 900, end: 900 })
    })
    expect(tail().following).equals(true)
    await call(() => {
      tail().onPosition({ y: 700, end: 900 })
    })
    expect(tail().following).equals(false)
    // Down, short of the end: still stopped.
    await call(() => {
      tail().onPosition({ y: 800, end: 900 })
    })
    expect(tail().followEnd).equals(false)
    await call(() => {
      tail().onPosition({ y: 899, end: 900 })
    })
    expect(tail().following).equals(true)
    expect(tail().followEnd).equals(true)
    expect(ends).deep.equals([])
  })

  it('tells the head it stopped following the moment the page moves up, before it draws again', async function () {
    const { tail } = await mountPage({ enabled: true })
    await call(() => {
      tail().onPosition({ y: 900, end: 900 })
    })
    const { followsEnd, onPosition } = tail()
    expect(followsEnd()).equals(true)
    // No act: the head asks again while content still grows under the page.
    onPosition({ y: 700, end: 950 })
    expect(followsEnd()).equals(false)
    onPosition({ y: 949, end: 950 })
    expect(followsEnd()).equals(true)
    await call(() => {
      tail().onPosition({ y: 950, end: 950 })
    })
  })

  it('does nothing while disabled', async function () {
    const { tail, ends, render } = await mountPage({ enabled: false })
    expect(tail().followEnd).equals(false)
    await call(() => {
      tail().onPosition({ y: 900, end: 900 })
      tail().onPosition({ y: 100, end: 900 })
      tail().pause()
      tail().stop()
    })
    expect(tail().following).equals(true)
    expect(ends).deep.equals([])
    // Enabled later, it starts out following.
    await render(true)
    expect(tail().followEnd).equals(true)
  })

  it('follows again, with no button, when enabled again after the viewer scrolled up', async function () {
    const { tail, ends, render } = await mountPage({ enabled: true })
    await call(() => {
      tail().onPosition({ y: 900, end: 900 })
    })
    await call(() => {
      tail().onPosition({ y: 500, end: 900 })
    })
    expect(tail().following).equals(false)
    // Another tab, and back: following from the start.
    await render(false)
    await render(true)
    expect(tail().following).equals(true)
    expect(tail().followEnd).equals(true)
    // Where the page was before is forgotten: the first report on the page
    // opened again is not a move up from where the last one was left.
    await call(() => {
      tail().onPosition({ y: 400, end: 900 })
    })
    expect(tail().following).equals(true)
    expect(ends).deep.equals([])
  })
})
