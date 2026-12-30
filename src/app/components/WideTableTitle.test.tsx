import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { Platform, Text, View } from 'react-native'
import { makeMutable, useSharedValue } from 'react-native-reanimated'

import { mount, redraw, settle, unmount } from '../../test/gameFormDom'
import { WideTable } from './WideTable'
import {
  TITLE_CLIP,
  titleShift,
  type TitleSpan,
  useSameSpans,
  WideTableTitle
} from './WideTableTitle'

type Laid = HTMLElement & {
  __reactLayoutHandler?: (event: {
    nativeEvent: {
      layout: { x: number; y: number; width: number; height: number }
    }
  }) => void
}

const named = (id: string): Laid =>
  document.querySelector<Laid>(`[data-testid="${id}"]`)!
/** What moves or pins a title: what `WideTableTitle` draws round it. */
const holder = (id: string): Laid => named(id).parentElement!

let draws = 0

/** Two headings of 300 and 200 points, the second over a column half drawn. */
function Table({ titled = true }: { titled?: boolean }): React.ReactElement {
  draws++
  const whole = useSharedValue(1)
  const half = useSharedValue(0.5)
  const first = [{ width: 300, share: whole }]
  const second = [
    { width: 100, share: whole },
    { width: 200, share: half }
  ]
  return (
    <WideTable titled={titled}>
      <View testID="heads" style={{ flexDirection: 'row' }}>
        <View style={[TITLE_CLIP, { width: 300 }]}>
          <WideTableTitle before={[]} over={first}>
            <Text testID="majors">Majors</Text>
          </WideTableTitle>
        </View>
        <View style={[TITLE_CLIP, { width: 200 }]}>
          <WideTableTitle before={first} over={second}>
            <Text testID="minors">Minors</Text>
          </WideTableTitle>
        </View>
      </View>
    </WideTable>
  )
}

const scroller = (): Laid => {
  let node: Laid = named('heads')
  while (!('scrollResponderScrollNativeHandleToKeyboard' in node))
    node = node.parentElement!
  return node
}

async function scrollTo(x: number): Promise<void> {
  await act(async () => {
    scroller().scrollLeft = x
    scroller().dispatchEvent(new window.Event('scroll'))
  })
  await settle(60)
}

async function layOut(id: string, width: number): Promise<void> {
  await act(async () => {
    holder(id).__reactLayoutHandler!({
      nativeEvent: { layout: { x: 0, y: 0, width, height: 20 } }
    })
  })
  await settle(60)
}

/** How far along its columns a title is moved. */
const along = (id: string): number =>
  Number(/translateX\((-?[\d.]+)px\)/.exec(holder(id).style.transform)?.[1])

describe('a title that stays in sight over its columns', () => {
  const was = Platform.OS
  afterEach(async () => {
    Platform.OS = was
    await unmount()
  })

  it('is moved from its columns’ start to their end, and no further', () => {
    // Its columns start at 300 and are 200 wide; it is 60 wide itself.
    expect(titleShift(0, 300, 200, 60)).equals(0)
    expect(titleShift(300, 300, 200, 60)).equals(0)
    expect(titleShift(350, 300, 200, 60)).equals(50)
    expect(titleShift(480, 300, 200, 60)).equals(140)
    // Pulled past the table's start.
    expect(titleShift(-40, 0, 200, 60)).equals(0)
    // Columns narrower than it.
    expect(titleShift(350, 300, 40, 60)).equals(0)
  })

  it('is pinned by the browser, with nothing round it that would hold it', async () => {
    await mount(<Table />)
    const style = getComputedStyle(holder('majors'))
    expect(style.position).equals('sticky')
    expect(style.left).equals('0px')
    for (
      let node = holder('majors').parentElement!;
      node !== scroller();
      node = node.parentElement!
    )
      expect(getComputedStyle(node).overflowX, node.outerHTML).not.equals(
        'hidden'
      )
  })

  it('follows a phone’s table without a draw', async () => {
    Platform.OS = 'ios'
    await mount(<Table />)
    // Not laid out yet, it stays.
    await scrollTo(100)
    expect(along('majors')).equals(0)
    await layOut('majors', 60)
    await layOut('minors', 60)
    expect(along('majors')).equals(100)
    expect(along('minors')).equals(0)
    const drawn = draws
    await scrollTo(290)
    expect([along('majors'), along('minors')]).deep.equals([240, 0])
    await scrollTo(350)
    expect([along('majors'), along('minors')]).deep.equals([240, 50])
    // Its columns are 200 wide, with one of them half drawn.
    await scrollTo(490)
    expect(along('minors')).equals(140)
    await scrollTo(0)
    expect([along('majors'), along('minors')]).deep.equals([0, 0])
    expect(draws).equals(drawn)
  })

  it('keeps its columns’ list until one changes, so a draw starts no worklet again', async () => {
    const [whole, half] = [makeMutable(1), makeMutable(0.5)]
    let read: readonly TitleSpan[] = []
    function Probe({ spans }: { spans: TitleSpan[] }): null {
      read = useSameSpans(spans)
      return null
    }
    const spans = (width: number, share = half): TitleSpan[] => [
      { width: 100, share: whole },
      { width, share }
    ]
    await mount(<Probe spans={spans(200)} />)
    const first = read
    await redraw(<Probe spans={spans(200)} />)
    expect(read).equals(first)
    // Wider, one of its own in its place, and one fewer.
    for (const next of [spans(240), spans(240, whole), spans(240).slice(1)]) {
      await redraw(<Probe spans={next} />)
      expect(read).equals(next)
    }
  })

  it('leaves a table with no titles as it was', async () => {
    Platform.OS = 'ios'
    await mount(<Table titled={false} />)
    await scrollTo(100)
    expect(holder('majors').style.transform).equals('')
  })
})
