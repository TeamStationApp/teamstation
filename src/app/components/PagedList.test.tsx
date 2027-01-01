import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act, useEffect, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Text, View } from 'react-native'

import { fakeWindowSize } from '../../test/windowSize'
import { PagedList } from './PagedList.tsx'
import { PageScrollContext, REST_MS, usePageScrollSource } from './pageScroll'
import { holdScrollAnchoring } from './scrollAnchoring'
import { TabPages } from './TabPages'

const ROW = 100
const VIEWPORT = 800

/**
 * The browser's list on Legend List's browser build, following a real element
 * of a test DOM that has no layout: the element's sizes, and a row's, are
 * stubbed, and a scroll is a `scrollTop` and its event.
 */
describe('PagedList in a browser', function () {
  let root: Root | undefined
  let host: HTMLElement | undefined
  let page!: HTMLElement

  /** The heights of rows that are not `ROW` tall, by name. */
  const heights = new Map<string, number>()

  /** A prototype's own property, put back as it was after each test. */
  const standIns: Array<() => void> = []
  const standIn = (name: string, value: PropertyDescriptor): void => {
    const proto = HTMLElement.prototype
    const saved = Object.getOwnPropertyDescriptor(proto, name)
    Object.defineProperty(proto, name, { configurable: true, ...value })
    standIns.push(() => {
      if (saved == null) Reflect.deleteProperty(proto, name)
      else Object.defineProperty(proto, name, saved)
    })
  }
  beforeEach(function () {
    page = document.createElement('div')
    Object.defineProperties(page, {
      clientHeight: { configurable: true, value: VIEWPORT },
      clientWidth: { configurable: true, value: 390 },
      scrollTo: {
        configurable: true,
        value: ({ top }: { top: number }) => {
          page.scrollTop = top
        }
      }
    })
    document.body.append(page)
    standIns.push(fakeWindowSize({ width: 390, height: VIEWPORT }))
    // Legend List ignores a scroll of content with no size.
    standIn('scrollHeight', { get: () => 100_000 })
    // The list stands at the top of the page's content, and each row's
    // container is `ROW` tall.
    standIn('getBoundingClientRect', {
      value(this: HTMLElement) {
        const scrolled = this === page ? 0 : page.scrollTop
        const named = this.querySelectorAll<HTMLElement>('[data-testid]')
        const name = named[0]?.dataset.testid ?? ''
        return {
          top: -scrolled,
          left: 0,
          width: 390,
          height:
            this === page
              ? VIEWPORT
              : named.length <= 1
                ? (heights.get(name) ?? ROW)
                : 0
        }
      }
    })
  })

  afterEach(async function () {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    host = undefined
    page.remove()
    heights.clear()
    for (const restore of standIns.splice(0)) restore()
  })

  const wait = async (ms = 40): Promise<void> => {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, ms))
    })
  }

  function Scroller(props: { children: React.ReactNode }): React.ReactElement {
    const source = usePageScrollSource()
    const { attachElement } = source
    React.useLayoutEffect(() => {
      attachElement(page)
    }, [attachElement])
    return (
      <PageScrollContext.Provider value={source}>
        {props.children}
      </PageScrollContext.Provider>
    )
  }

  const render = async (element: React.ReactElement): Promise<void> => {
    host = document.createElement('div')
    page.append(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(element)
    })
    await wait()
  }

  const row = (name: string): React.ReactElement => (
    <View testID={name} style={{ height: ROW }}>
      <Text>{name}</Text>
    </View>
  )
  const range = (from: number, count: number): number[] =>
    Array.from({ length: count }, (_v, index) => from + index)
  const shown = (name: string): boolean =>
    document.querySelector(`[data-testid="${name}"]`) != null
  const scroll = async (top: number): Promise<void> => {
    await act(async () => {
      page.scrollTop = top
      page.dispatchEvent(new window.Event('scroll'))
    })
    await wait()
  }
  const wheel = async (): Promise<void> => {
    await act(async () => {
      page.dispatchEvent(new window.Event('wheel'))
    })
  }

  it('draws rows from the element it follows', async function () {
    await render(
      <Scroller>
        <PagedList
          data={range(0, 200)}
          keyOf={index => `row${index}`}
          estimatedItemSize={ROW}
          renderItem={index => row(`row${index}`)}
        />
      </Scroller>
    )
    expect(shown('row0')).equals(true)
    expect(shown('row120')).equals(false)
    await scroll(5000)
    expect(shown('row50')).equals(true)
    expect(shown('row120')).equals(false)
  })

  it('spaces its rows with the separator, nothing after the last, and every grid cell above the last line', async function () {
    // An id, not a test id: the stand-in sizes a row's container by its one
    // test id.
    const Gap = (): React.ReactElement => (
      <View nativeID="gap" style={{ height: 8 }} />
    )
    const gaps = (): number => document.querySelectorAll('[id="gap"]').length
    const list = (data: number[], numColumns?: number): React.ReactElement => (
      <Scroller>
        <PagedList
          data={data}
          keyOf={index => `row${index}`}
          estimatedItemSize={ROW}
          numColumns={numColumns}
          separator={Gap}
          renderItem={index => row(`row${index}`)}
        />
      </Scroller>
    )
    await render(list([1, 2, 3]))
    expect(gaps()).equals(2)
    // Older rows landing above: still one between each pair, none after.
    await act(async () => {
      root!.render(list([0, 1, 2, 3]))
    })
    await wait()
    expect(gaps()).equals(3)
    // A grid: under every cell above the last line, so a short last line
    // takes no gap from the line above it (Legend List would drop the last
    // two items' gaps), and the last line ends the list.
    await act(async () => {
      root!.render(list([0, 1, 2], 2))
    })
    await wait()
    expect(gaps()).equals(2)
    // Rows landing below move the last line: the old one takes its gaps.
    await act(async () => {
      root!.render(list([0, 1, 2, 3, 4], 2))
    })
    await wait()
    expect(gaps()).equals(4)
  })

  it('keeps a one-column list’s rows as they were drawn when rows land below', async function () {
    const Gap = (): React.ReactElement => <View style={{ height: 8 }} />
    const drawn = new Map<number, number>()
    const list = (data: number[]): React.ReactElement => (
      <Scroller>
        <PagedList
          data={data}
          keyOf={index => `row${index}`}
          estimatedItemSize={ROW}
          separator={Gap}
          renderItem={index => {
            drawn.set(index, (drawn.get(index) ?? 0) + 1)
            return row(`row${index}`)
          }}
        />
      </Scroller>
    )
    await render(list([1, 2, 3]))
    const first = drawn.get(1)
    expect(first, 'the first row drawn').greaterThan(0)
    await act(async () => {
      root!.render(list([1, 2, 3, 4]))
    })
    await wait()
    expect(drawn.get(4), 'the new row drawn').greaterThan(0)
    expect(drawn.get(1), 'the first row not drawn again').equals(first)
  })

  it('keeps a grid’s cells mounted, and its rows as drawn, when its last line moves', async function () {
    const Gap = (): React.ReactElement => (
      <View nativeID="gap" style={{ height: 8 }} />
    )
    const mounts = new Map<number, number>()
    const drawn = new Map<number, number>()
    function Mounted(props: { index: number }): React.ReactElement {
      const { index } = props
      useEffect(() => {
        mounts.set(index, (mounts.get(index) ?? 0) + 1)
      }, [index])
      return row(`row${index}`)
    }
    const list = (data: number[]): React.ReactElement => (
      <Scroller>
        <PagedList
          data={data}
          keyOf={index => `row${index}`}
          estimatedItemSize={ROW}
          numColumns={2}
          separator={Gap}
          renderItem={index => {
            drawn.set(index, (drawn.get(index) ?? 0) + 1)
            return <Mounted index={index} />
          }}
        />
      </Scroller>
    )
    // Row 2 alone on the last line, with no gap under it.
    await render(list([0, 1, 2]))
    expect(mounts.get(2), 'the last line’s cell mounted').equals(1)
    expect(document.querySelectorAll('[id="gap"]').length).equals(2)
    const first = drawn.get(0)
    // A page lands: row 2's line is no longer the last, and takes its gap.
    await act(async () => {
      root!.render(list([0, 1, 2, 3, 4]))
    })
    await wait()
    expect(document.querySelectorAll('[id="gap"]').length).equals(4)
    expect(mounts.get(2), 'the old last line’s cell kept').equals(1)
    expect(mounts.get(4), 'the new cell mounted').equals(1)
    expect(drawn.get(0), 'a cell above both last lines not drawn again').equals(
      first
    )
  })

  it('keeps a grid’s gaps under the right cells when rows land or leave above them', async function () {
    const Gap = (props: { leadingItem: number }): React.ReactElement => (
      <View nativeID={`gap-${props.leadingItem}`} style={{ height: 8 }} />
    )
    const gapsUnder = (): number[] =>
      Array.from(document.querySelectorAll('[id^="gap-"]'))
        .map(node => Number(node.id.slice('gap-'.length)))
        .sort((a, b) => a - b)
    const list = (data: number[]): React.ReactElement => (
      <Scroller>
        <PagedList
          data={data}
          keyOf={index => `row${index}`}
          estimatedItemSize={ROW}
          numColumns={2}
          separator={Gap}
          renderItem={index => row(`row${index}`)}
        />
      </Scroller>
    )
    // Two lines: 1 2 / 3 4.
    await render(list([1, 2, 3, 4]))
    expect(gapsUnder()).deep.equals([1, 2])
    // A row lands above: 0 1 / 2 3 / 4. Row 4 is the last line alone.
    await act(async () => {
      root!.render(list([0, 1, 2, 3, 4]))
    })
    await wait()
    expect(gapsUnder()).deep.equals([0, 1, 2, 3])
    // Rows leave above: 2 3 / 4. Row 4 still ends the list, and 3 keeps its gap.
    await act(async () => {
      root!.render(list([2, 3, 4]))
    })
    await wait()
    expect(gapsUnder()).deep.equals([2, 3])
    // One more line below: 2 3 / 4 5 / 6, and the old last line takes its gap.
    await act(async () => {
      root!.render(list([2, 3, 4, 5, 6]))
    })
    await wait()
    expect(gapsUnder()).deep.equals([2, 3, 4, 5])
  })

  it('draws nothing between rows without a separator', async function () {
    await render(
      <Scroller>
        <PagedList
          data={[1, 2, 3]}
          keyOf={index => `row${index}`}
          estimatedItemSize={ROW}
          renderItem={index => row(`row${index}`)}
        />
      </Scroller>
    )
    expect(document.querySelectorAll('[id="gap"]').length).equals(0)
    expect(shown('row3')).equals(true)
  })

  it('reports the keys of the rows on screen, and none while kept', async function () {
    const reports: string[][] = []
    let setChosen!: (page: string) => void
    function Host(): React.ReactElement {
      const [chosen, set] = useState('list')
      setChosen = set
      return (
        <TabPages page={chosen} index={chosen === 'list' ? 0 : 1} keep>
          {chosen === 'list' ? (
            <PagedList
              data={range(0, 200)}
              keyOf={index => `row${index}`}
              estimatedItemSize={ROW}
              renderItem={index => row(`row${index}`)}
              onViewableKeys={keys => reports.push(keys)}
            />
          ) : (
            <View testID="other" />
          )}
        </TabPages>
      )
    }
    await render(
      <Scroller>
        <Host />
      </Scroller>
    )
    expect(reports.at(-1)).includes('row1')
    expect(reports.at(-1)).includes('row7')
    expect(reports.at(-1)).not.includes('row20')
    await scroll(5000)
    expect(reports.at(-1)).includes('row52')
    expect(reports.at(-1)).not.includes('row1')
    await act(async () => {
      setChosen('other')
    })
    await wait()
    expect(reports.at(-1)).deep.equals([])
    await act(async () => {
      setChosen('list')
    })
    await wait()
    expect(reports.at(-1)).includes('row52')
  })
  it('takes a list width', async function () {
    await render(
      <Scroller>
        <PagedList
          data={[0]}
          keyOf={String}
          estimatedItemSize={ROW}
          renderItem={() => row('only')}
          width={777}
        />
      </Scroller>
    )
    expect(host?.querySelector<HTMLElement>('div')?.style.width).equals('777px')
  })

  it('turns the browser’s scroll anchoring off while a list that loads older rows is on the element', async function () {
    let setShowing!: (showing: boolean) => void
    function Lists(): React.ReactElement {
      const [showing, set] = useState(true)
      setShowing = set
      const list = (name: string): React.ReactElement => (
        <PagedList
          key={name}
          data={[0]}
          keyOf={String}
          estimatedItemSize={ROW}
          renderItem={() => row(name)}
          onStartReached={() => undefined}
        />
      )
      return (
        <>
          {list('kept')}
          {showing ? list('second') : null}
        </>
      )
    }
    await render(
      <Scroller>
        <Lists />
      </Scroller>
    )
    expect(page.style.overflowAnchor).equals('none')
    await act(async () => {
      setShowing(false)
    })
    expect(page.style.overflowAnchor).equals('none')
    await act(async () => {
      root!.unmount()
    })
    root = undefined
    expect(page.style.overflowAnchor).equals('')
  })

  it('keeps scroll anchoring off for something else that still holds it', async function () {
    const letGo = holdScrollAnchoring(page)
    await render(
      <Scroller>
        <PagedList
          data={[0]}
          keyOf={String}
          estimatedItemSize={ROW}
          renderItem={() => row('only')}
          onStartReached={() => undefined}
        />
      </Scroller>
    )
    await act(async () => {
      root!.unmount()
    })
    root = undefined
    expect(page.style.overflowAnchor).equals('none')
    letGo()
    expect(page.style.overflowAnchor).equals('')
  })

  it('leaves the browser’s scroll anchoring alone for a list with no older rows', async function () {
    await render(
      <Scroller>
        <PagedList
          data={[0]}
          keyOf={String}
          estimatedItemSize={ROW}
          renderItem={() => row('only')}
        />
      </Scroller>
    )
    expect(page.style.overflowAnchor).equals('')
  })

  describe('kept pages', function () {
    it('loads nothing while kept, and on returning at its end loads', async function () {
      let ends = 0
      let setChosen!: (page: string) => void
      function Host(): React.ReactElement {
        const [chosen, set] = useState('list')
        setChosen = set
        return (
          <TabPages page={chosen} index={chosen === 'list' ? 0 : 1} keep>
            {chosen === 'list' ? (
              <PagedList
                data={range(0, 100)}
                keyOf={index => `row${index}`}
                estimatedItemSize={ROW}
                renderItem={index => row(`row${index}`)}
                onEndReached={() => {
                  ends++
                }}
              />
            ) : (
              <View testID="other" />
            )}
          </TabPages>
        )
      }
      await render(
        <Scroller>
          <Host />
        </Scroller>
      )
      await act(async () => {
        setChosen('other')
      })
      await wait(400)
      // In a browser a kept list still follows every scroll.
      await wheel()
      await scroll(9200)
      expect(shown('row99')).equals(true)
      expect(ends).equals(0)
      await act(async () => {
        setChosen('list')
      })
      await wait()
      expect(ends).equals(1)
    })

    it('lands an older page only once its list is on show again', async function () {
      let lands: (() => Promise<void>) | undefined
      let setChosen!: (page: string) => void
      function Host(): React.ReactElement {
        const [chosen, set] = useState('list')
        setChosen = set
        return (
          <TabPages page={chosen} index={chosen === 'list' ? 0 : 1} keep>
            {chosen === 'list' ? (
              <PagedList
                data={range(0, 100)}
                keyOf={index => `row${index}`}
                estimatedItemSize={ROW}
                renderItem={index => row(`row${index}`)}
                onStartReached={atRest => {
                  lands ??= atRest
                }}
              />
            ) : (
              <View testID="other" />
            )}
          </TabPages>
        )
      }
      await render(
        <Scroller>
          <Host />
        </Scroller>
      )
      await wheel()
      await scroll(3000)
      await wait(REST_MS + 40)
      await wheel()
      await scroll(100)
      expect(lands).a('function')
      await act(async () => {
        setChosen('other')
      })
      let landed = false
      lands!()
        .then(() => {
          landed = true
        })
        .catch(() => undefined)
      await wait(REST_MS + 100)
      expect(landed).equals(false)
      await act(async () => {
        setChosen('list')
      })
      await wait(REST_MS + 100)
      expect(landed).equals(true)
    })
  })

  describe('the position keeper', function () {
    let prepend!: (count: number) => void
    let starts = 0

    function Keeper(): React.ReactElement {
      const [items, set] = useState(() =>
        range(0, 60).map(index => `row${index}`)
      )
      prepend = count => {
        set(held => [
          ...range(0, count).map(index => `older${held.length + index}`),
          ...held
        ])
      }
      return (
        <PagedList
          data={items}
          keyOf={key => key}
          estimatedItemSize={ROW}
          renderItem={key => row(key)}
          onStartReached={() => {
            starts++
          }}
        />
      )
    }

    beforeEach(function () {
      starts = 0
    })

    it('leaves a page an anchor moved alone: its scroll is no reader', async function () {
      await render(
        <Scroller>
          <Keeper />
        </Scroller>
      )
      await scroll(3000)
      await act(async () => {
        prepend(10)
      })
      await wait()
      expect(page.scrollTop).equals(3000)
      expect(starts).equals(0)
    })

    it('holds the first row at rest, and may load older rows, after a wheel', async function () {
      await render(
        <Scroller>
          <Keeper />
        </Scroller>
      )
      await wheel()
      await scroll(4000)
      await wait(REST_MS + 40)
      expect(starts).equals(0)
      await act(async () => {
        prepend(10)
      })
      await wait()
      expect(page.scrollTop).equals(5000)
      await wheel()
      await scroll(200)
      expect(starts).equals(1)
    })

    it('moves nothing while the page is moving, and puts rows that landed right at rest', async function () {
      await render(
        <Scroller>
          <Keeper />
        </Scroller>
      )
      // The reader keeps the page moving: a wheel every few milliseconds puts
      // off its rest, however late a busy machine runs the timers, since the
      // next wheel always falls due before the rest it would end.
      const turning = setInterval(() => {
        page.dispatchEvent(new window.Event('wheel'))
      }, 10)
      try {
        await wheel()
        await scroll(3000)
        await act(async () => {
          prepend(10)
        })
        await wait()
        expect(page.scrollTop).equals(3000)
      } finally {
        clearInterval(turning)
      }
      // At rest, once the last wheel is REST_MS behind it, the rows that
      // landed above are put right.
      for (
        let tries = 0;
        tries < 50 && page.scrollTop !== 3000 + 10 * ROW;
        tries += 1
      )
        await wait()
      expect(page.scrollTop).equals(3000 + 10 * ROW)
    })
  })

  it('leaves the row holding the focus where it is while sorting rows, and moves the others', async function () {
    await render(
      <Scroller>
        <PagedList
          data={range(0, 20)}
          keyOf={index => `row${index}`}
          estimatedItemSize={ROW}
          renderItem={index => row(`row${index}`)}
        />
      </Scroller>
    )
    const parent = document.querySelector<HTMLElement>(
      '.legend-list-content-container > div'
    )!
    const containerOf = (name: string): Element =>
      [...parent.children].find(
        child => child.querySelector(`[data-testid="${name}"]`) != null
      )!
    const field = document.querySelector<HTMLElement>('[data-testid="row2"]')!
    field.tabIndex = 0
    field.focus()
    const holding = containerOf('row2')
    const at = [...parent.children].indexOf(holding)
    // How Legend List moves a container into reading order.
    const sort = parent as HTMLElement & {
      moveBefore: (node: Node, before: Node | null) => void
    }
    sort.moveBefore(holding, null)
    expect([...parent.children].indexOf(holding)).equals(at)
    expect(document.activeElement).equals(field)
    const other = containerOf('row5')
    sort.moveBefore(other, null)
    expect(parent.lastElementChild).equals(other)
  })

  describe('rows that collapse', function () {
    /** Every element the list's own observer watches, and its callback. */
    const watched = new Map<Element, ResizeObserverCallback>()
    let real: typeof ResizeObserver
    beforeEach(function () {
      real = globalThis.ResizeObserver
      globalThis.ResizeObserver = class {
        private readonly heard: ResizeObserverCallback
        constructor(heard: ResizeObserverCallback) {
          this.heard = heard
        }

        observe(node: Element, options?: ResizeObserverOptions): void {
          // Legend List's own observer asks for the border box.
          if (options?.box == null) watched.set(node, this.heard)
        }

        unobserve(node: Element): void {
          watched.delete(node)
        }

        disconnect(): void {}
      }
    })
    afterEach(function () {
      globalThis.ResizeObserver = real
      watched.clear()
    })

    /** The box Legend List places a row by. */
    const container = (name: string): HTMLElement => {
      const parent = document.querySelector<HTMLElement>(
        '.legend-list-content-container > div'
      )!
      return [...parent.children].find(
        child => child.querySelector(`[data-testid="${name}"]`) != null
      ) as HTMLElement
    }
    const top = (name: string): number => parseFloat(container(name).style.top)
    /** Has the browser report `name` at `height`; no frame passes. */
    const report = (name: string, height: number): void => {
      heights.set(name, height)
      const target = container(name)
      act(() => {
        watched.get(target)?.(
          [{ target } as unknown as ResizeObserverEntry],
          undefined as unknown as ResizeObserver
        )
      })
    }
    const list = (
      count: number,
      rowsCollapse?: boolean
    ): React.ReactElement => (
      <Scroller>
        <PagedList
          data={range(0, count)}
          keyOf={index => `row${index}`}
          estimatedItemSize={ROW}
          renderItem={index => row(`row${index}`)}
          rowsCollapse={rowsCollapse}
        />
      </Scroller>
    )

    it('move the rows below in the frame they shrink, each time', async function () {
      await render(list(4, true))
      expect(top('row2')).equals(2 * ROW)
      report('row1', ROW)
      for (const height of [70, 40, 10]) {
        report('row1', height)
        expect(top('row1'), `row1 at ${height}`).equals(ROW)
        expect(top('row2'), `row2 at ${height}`).equals(ROW + height)
        expect(top('row3'), `row3 at ${height}`).equals(2 * ROW + height)
      }
    })

    it('leave growth and a pixel’s change to Legend List', async function () {
      await render(list(3, true))
      report('row0', ROW)
      report('row0', ROW + 40)
      expect(top('row1')).equals(ROW)
      report('row0', ROW + 39)
      expect(top('row1')).equals(ROW)
      // From where it last stood, not from its first height.
      report('row0', ROW + 20)
      expect(top('row1')).equals(ROW + 20)
    })

    it('are no longer watched once they have left', async function () {
      await render(list(3, true))
      const left = container('row2')
      expect(watched.has(left)).equals(true)
      await act(async () => {
        root!.render(list(2, true))
      })
      await wait()
      expect(watched.has(left)).equals(false)
      expect(watched.has(container('row1'))).equals(true)
    })

    it('are neither wrapped nor watched unless asked for', async function () {
      await render(list(3))
      const drawn = document.querySelector('[data-testid="row1"]')!
      expect(drawn.parentElement).equals(container('row1'))
      for (const name of ['row0', 'row1', 'row2'])
        expect(watched.has(container(name)), name).equals(false)
    })
  })

  it('reports where its anchored row is from the top of the parent', async function () {
    const positions: number[] = []
    await render(
      <Scroller>
        <PagedList
          data={range(0, 40)}
          keyOf={index => `row${index}`}
          estimatedItemSize={ROW}
          renderItem={index => row(`row${index}`)}
          anchorKey="row5"
          onAnchorPosition={y => {
            positions.push(y)
          }}
        />
      </Scroller>
    )
    expect(positions.at(-1)).equals(500)
  })
})
