import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { Text, View } from 'react-native'

import { copyOf } from '../../test/fadingCopy'
import {
  type FrameClock,
  installFrameClock,
  realFramesDone
} from '../../test/frameClock'
import { mount, preferMotion, redraw, unmount } from '../../test/gameFormDom'
import { heightOf, heroTopWidths, layOutInside } from '../../test/miniLayout'
import { heroTileId, HeroTop, type HeroTopProps } from './HeroTop'

const NAME = { fontSize: 16 }
const top = (props: Partial<HeroTopProps> = {}): React.ReactElement => (
  <View testID="card">
    <HeroTop
      tile={<Text>DH</Text>}
      name="Demo Hawks"
      nameStyle={NAME}
      gapRem={0.5}
      testID="words"
      controls={
        <View testID="controls">
          <View testID="hero-stack">
            <Text>Team</Text>
          </View>
        </View>
      }
      {...props}
    />
  </View>
)
const byId = (id: string): HTMLElement =>
  document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!
const leaves = (words: string): HTMLElement[] =>
  [...document.querySelectorAll<HTMLElement>('[dir="auto"]')].filter(
    node => node.textContent === words
  )
/** The name's two places: beside the controls, and below them. */
const beside = (): Element => byId('controls').previousElementSibling!
const below = (): Element => byId('controls').parentElement!.nextElementSibling!
/** The copy of the name that the second line is in, around the line's own. */
const outerCopy = (line: Element): ReturnType<typeof copyOf> =>
  copyOf(copyOf(line).view)
/** Where the name in reach is. */
function place(words = 'Demo Hawks'): string {
  const drawn = leaves(words).filter(
    node => node.closest('[aria-hidden="true"]') == null
  )
  expect(drawn, words).length(1)
  expect(document.querySelectorAll('[data-testid="words"]')).length(1)
  expect(byId('words').contains(drawn[0])).equals(true)
  if (beside().contains(drawn[0])) return 'beside'
  expect(below().contains(drawn[0])).equals(true)
  return 'below'
}

describe('HeroTop', function () {
  let restoreMotion: () => void
  let laid: ReturnType<typeof layOutInside> | undefined
  let clock: FrameClock | undefined
  let room = 200
  beforeEach(() => {
    restoreMotion = preferMotion(false)
    room = 200
  })
  afterEach(async () => {
    clock?.restore()
    clock = undefined
    laid?.restore()
    laid = undefined
    await unmount()
    restoreMotion()
  })
  const layOut = (card = 340): void => {
    laid = layOutInside(
      () => document.querySelector('[data-testid="card"]'),
      heroTopWidths(card, () => room)
    )
  }

  it('keeps a name beside the controls while each of its words fits there', async function () {
    layOut()
    // Two lines of two words, each narrower than the room.
    room = 60
    await mount(top())
    expect(place()).equals('beside')
    expect(heightOf(below())).equals(0)
  })

  it('puts a name below them where one of its words would break', async function () {
    layOut()
    room = 75
    await mount(top({ name: 'Winter Weekends' }))
    expect(place('Winter Weekends')).equals('below')
    // It stands there from the first, with a gap over it.
    expect(copyOf(leaves('Winter Weekends')[0]).opacity).equals(1)
    // As tall as the tile, and no taller.
    expect(heightOf(beside())).equals(20)
    expect(heightOf(below())).equals(34)
    await unmount()
    // A word may end at a hyphen.
    await mount(top({ name: 'Mid-Week-End' }))
    expect(place('Mid-Week-End')).equals('beside')
  })

  it('settles in one place where the room reads a point wider with the name below', async function () {
    // As rounding can have it, with a zoomed page or a fraction of a pixel.
    const at = (): 'beside' | 'below' =>
      heightOf(below()) > 0 ? 'below' : 'beside'
    laid = layOutInside(
      () => document.querySelector('[data-testid="card"]'),
      heroTopWidths(340, () => (at() === 'below' ? 50 + 8 + 1 : 50))
    )
    await mount(top())
    expect(place()).equals('below')
    await redraw(top({ nameStyle: { ...NAME } }))
    expect(place()).equals('below')
  })

  it('breaks a name only where a line may end', async function () {
    layOut()
    room = 75
    for (const [name, where] of [
      // Held together, its two words are as one.
      ['Ann\u00a0Smith', 'below'],
      ['Ann\u202fSmith', 'below'],
      ['2025-2026', 'below'],
      ['2025–2026', 'beside'],
      ['Ann Smith', 'beside'],
      // A line may end after any of these.
      ['東京野球少年団連盟', 'beside'],
      ['レッドソックスジュニア', 'beside'],
      ['서울특별시야구연맹', 'beside']
    ] as const) {
      await mount(top({ name }))
      expect(place(name), name).equals(where)
      await unmount()
    }
  })

  it('measures the words again once a font has come', async function () {
    const page = document as { fonts?: unknown }
    const had = Object.getOwnPropertyDescriptor(document, 'fonts')
    const fonts = new window.EventTarget()
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: fonts
    })
    let letter = 10
    laid = layOutInside(
      () => document.querySelector('[data-testid="card"]'),
      node => heroTopWidths(340, () => 55, letter)(node)
    )
    try {
      await mount(top())
      expect(place()).equals('beside')
      letter = 12
      await act(async () => {
        fonts.dispatchEvent(new window.Event('loadingdone'))
      })
      expect(place()).equals('below')
      expect(document.body.textContent).not.includes('\n')
      await unmount()
      fonts.dispatchEvent(new window.Event('loadingdone'))
    } finally {
      if (had == null) delete page.fonts
      else Object.defineProperty(document, 'fonts', had)
    }
  })

  it('knows a tile by its name and its picture’s file, however its address is signed', function () {
    const signed = heroTileId('Hawks', 'https://media.test/a.png?sig=1')
    expect(heroTileId('Hawks', 'https://media.test/a.png?sig=2')).equals(signed)
    expect(heroTileId('Hawks', 'https://media.test/b.png?sig=1')).not.equals(
      signed
    )
    expect(heroTileId('Owls', 'https://media.test/a.png?sig=1')).not.equals(
      signed
    )
    expect(heroTileId('Hawks')).equals(heroTileId('Hawks', null))
  })

  it('measures the words again for each name, and leaves none of that drawn', async function () {
    layOut()
    room = 75
    await mount(top())
    expect(place()).equals('beside')
    expect(document.body.textContent).equals('DHDemo HawksTeam')
    await redraw(top({ name: 'Demo Visitors' }))
    expect(place('Demo Visitors')).equals('below')
    expect(document.body.textContent).not.includes('\n')
  })

  it('goes below where its card says so too, by the card’s own width', async function () {
    layOut(340)
    const goesBelow = (width: number): boolean => width < 384
    await mount(top({ goesBelow }))
    expect(place()).equals('below')
    await unmount()
    laid!.restore()
    layOut(720)
    await mount(top({ goesBelow }))
    expect(place()).equals('beside')
  })

  it('eases between its two places, the name that leaves out of the flow in its own width', async function () {
    layOut()
    await mount(top())
    await laid!.tell()
    await act(realFramesDone)
    clock = installFrameClock(performance.now())
    room = 40
    await redraw(top())
    expect(place()).equals('below')
    const [left] = leaves('Demo Hawks').filter(
      node => node.closest('[aria-hidden="true"]') != null
    )
    const heights: number[] = []
    const opacities: number[] = []
    for (let frame = 0; frame < 20; frame++) {
      if (left.isConnected) {
        const copy = copyOf(left)
        expect(copy.leaving).equals(true)
        expect(copy.view.style.width).equals('100px')
        opacities.push(copy.opacity)
      }
      heights.push(heightOf(below().firstElementChild!))
      await act(async () => {
        clock!.advance(16)
      })
    }
    expect(opacities.filter(at => at > 0 && at < 1).length).greaterThan(3)
    expect(left.isConnected).equals(false)
    expect(heights[0]).lessThan(1)
    expect(heights).deep.equals([...heights].sort((a, b) => a - b))
    expect(heights.filter(at => at > 1 && at < 33).length).greaterThan(3)
    expect(heights.at(-1)).closeTo(34, 0.5)
  })

  it('takes the second line along where the name goes, as one', async function () {
    layOut()
    const second = { words: '2–0', style: NAME }
    await mount(top({ second }))
    await laid!.tell()
    await act(realFramesDone)
    clock = installFrameClock(performance.now())
    const was = [leaves('Demo Hawks')[0], leaves('2–0')[0]]
    room = 40
    await redraw(top({ second }))
    // One copy leaves, with the second line still under the name in it.
    const [name, record] = [copyOf(was[0]), outerCopy(was[1])]
    expect(name.leaving).equals(true)
    expect(record.view).equals(name.view)
    expect(heightOf(name.view)).equals(42)
    const [nameNow, recordNow] = ['Demo Hawks', '2–0'].map(words => {
      const [now] = leaves(words).filter(line => !was.includes(line))
      expect(below().contains(now)).equals(true)
      return now
    })
    expect(copyOf(nameNow).opacity).lessThan(1)
    expect(outerCopy(recordNow).view).equals(copyOf(nameNow).view)
    expect(copyOf(recordNow).opacity).equals(1)
  })

  it('fades a new name in with its second line, over both as they were', async function () {
    layOut()
    const second = { words: '2–0', style: NAME }
    await mount(top({ second }))
    await laid!.tell()
    await act(realFramesDone)
    clock = installFrameClock(performance.now())
    const [name, record] = [leaves('Demo Hawks')[0], leaves('2–0')[0]]
    await redraw(top({ second, name: 'Demo Night Hawks' }))
    // The line that goes stays under the name it was under.
    expect(copyOf(name).leaving).equals(true)
    expect(outerCopy(record).view).equals(copyOf(name).view)
    const now = leaves('Demo Night Hawks').find(line => {
      try {
        return copyOf(line).opacity < 1
      } catch {
        return false
      }
    })!
    const [recordNow] = leaves('2–0').filter(line => line !== record)
    expect(outerCopy(recordNow).view).equals(copyOf(now).view)
    await act(async () => {
      clock!.advance(320)
    })
    await act(async () => {
      clock!.advance(16)
    })
    expect([name.isConnected, record.isConnected]).deep.equals([false, false])
    expect(copyOf(now).opacity).equals(1)
  })

  it('moves what is under it one way while the name goes below, and back', async function () {
    layOut()
    const second = { words: '2–0', style: NAME }
    await mount(top({ second }))
    await laid!.tell()
    await act(realFramesDone)
    clock = installFrameClock(performance.now())
    // The row and the name's box below it, as tall as they are together.
    const card = (): number =>
      Math.max(20, heightOf(beside().firstElementChild!)) +
      heightOf(below().firstElementChild!)
    for (const now of [40, 200]) {
      const heights = [card()]
      room = now
      await redraw(top({ second }))
      for (let frame = 0; frame < 20; frame++) {
        heights.push(card())
        await act(async () => {
          clock!.advance(16)
        })
      }
      const up = heights.at(-1)! > heights[0]
      expect(up, `at ${now}`).equals(now === 40)
      for (const [at, height] of heights.entries())
        if (at > 0)
          expect(
            (height - heights[at - 1]) * (up ? 1 : -1),
            `frame ${at} at ${now}`
          ).greaterThan(-0.5)
    }
  })

  it('brings a second line in the name’s own box, and takes it away', async function () {
    layOut()
    await mount(top({ second: { style: NAME } }))
    expect(heightOf(byId('words').firstElementChild!)).equals(20)
    await redraw(top({ second: { words: '2–0', style: NAME } }))
    const [record] = leaves('2–0')
    expect(byId('words').contains(record)).equals(true)
    expect(copyOf(record).opacity).lessThan(1)
    expect(heightOf(byId('words').firstElementChild!)).equals(42)
    await redraw(top({ second: { style: NAME } }))
    expect(copyOf(record).leaving).equals(true)
    expect(heightOf(byId('words').firstElementChild!)).equals(20)
  })

  it('stands with its second line at the first draw', async function () {
    layOut()
    clock = installFrameClock(performance.now())
    await mount(top({ second: { words: '2–0', style: NAME } }))
    expect(copyOf(leaves('2–0')[0]).opacity).equals(1)
    expect(heightOf(byId('words'))).equals(42)
  })
})
