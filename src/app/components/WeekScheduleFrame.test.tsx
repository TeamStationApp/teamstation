import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { PixelRatio, View } from 'react-native'

import { byTestId, render, rerender, unmount } from '../../test/tessTestKit'
import { type Theme, useTheme } from '../theme/ThemeContext'
import type { WeekColumnSize } from './weekScheduleDays'
import { type WeekFrameMessage, WeekScheduleFrame } from './WeekScheduleFrame'

/** The theme each part was drawn in, and the size each column was given. */
interface Seen {
  themes: Theme[]
  page?: Theme
  sizes: Array<[number, WeekColumnSize]>
}

function Part({
  id,
  height,
  seen
}: {
  id: string
  height: number
  seen: Seen
}): React.ReactElement {
  seen.themes.push(useTheme())
  return <View testID={id} style={{ height }} />
}

function Page({ seen }: { seen: Seen }): null {
  seen.page = useTheme()
  return null
}

function view(
  seen: Seen,
  inCard = false,
  message?: WeekFrameMessage
): React.ReactElement {
  const keys = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']
  return (
    <>
      <Page seen={seen} />
      <WeekScheduleFrame
        inCard={inCard}
        message={message}
        renderDayButton={(index, size) => {
          seen.sizes.push([index, size])
          return <Part id={`day-${keys[index]}`} height={36} seen={seen} />
        }}
        renderColumn={index => ({
          start: <Part id={`start-${keys[index]}`} height={48} seen={seen} />,
          track: <Part id={`track-${keys[index]}`} height={384} seen={seen} />,
          end: <Part id={`end-${keys[index]}`} height={48} seen={seen} />
        })}
      />
    </>
  )
}

async function show(inCard = false): Promise<Seen> {
  const seen: Seen = { themes: [], sizes: [] }
  await render(view(seen, inCard))
  return seen
}

/** The message drawn by column `index`'s field in `row`: where it is placed. */
async function say(
  row: 'start' | 'end',
  index: number
): Promise<CSSStyleDeclaration> {
  const message = { row, index, text: 'No', node: <View testID="note" /> }
  await rerender(view({ themes: [], sizes: [] }, false, message))
  return getComputedStyle(note().parentElement!)
}

const node = (id: string): HTMLElement => byTestId(id)!
/** The message on show; one that is leaving is hidden as it fades. */
const note = (): HTMLElement =>
  [...document.querySelectorAll<HTMLElement>('[data-testid="note"]')].find(
    one => one.closest('[aria-hidden="true"]') == null
  )!
const style = (id: string): CSSStyleDeclaration => getComputedStyle(node(id))
const px = (value: string): number => Number(value.replace('px', ''))

/** What react-native-web's onLayout would deliver for `target`. */
async function layout(
  target: Element,
  size: { width?: number; height?: number }
): Promise<void> {
  const view = target as unknown as {
    __reactLayoutHandler: (event: {
      nativeEvent: { layout: { width: number; height: number } }
    }) => void
  }
  await act(async () => {
    view.__reactLayoutHandler({
      nativeEvent: { layout: { width: 0, height: 0, ...size } }
    })
  })
}

/** The frame measured `width` points wide inside its card. */
async function measure(width: number): Promise<void> {
  await layout(node('week-frame'), { width })
}

/** The nearest ancestor scrolling sideways, if any. */
function sideways(element: HTMLElement): HTMLElement | undefined {
  for (let at = element.parentElement; at != null; at = at.parentElement)
    if (['auto', 'scroll'].includes(getComputedStyle(at).overflowX)) return at
  return undefined
}

/** A card's border between `element` and the document, if any. */
function card(element: HTMLElement): HTMLElement | undefined {
  for (let at = element.parentElement; at != null; at = at.parentElement)
    if (getComputedStyle(at).borderTopWidth === '1px') return at
  return undefined
}

describe('the week’s frame', () => {
  afterEach(unmount)

  it('draws its own card, in the card’s theme, with the flick margins', async () => {
    const seen = await show()
    expect(card(node('week-frame'))).not.equals(undefined)
    // Under CardThemeScope, detail text takes the card's detail colour.
    expect(seen.themes.length).greaterThan(0)
    for (const theme of seen.themes)
      expect(theme.secondaryTextColor).equals(seen.page!.cardDetailColor)
    expect(style('week-frame').paddingTop).equals('32px')
    expect(style('week-frame').paddingBottom).equals('32px')
  })

  it('leaves the card and its theme to a host that holds the week in its own', async () => {
    const seen = await show(true)
    expect(card(node('week-frame'))).equals(undefined)
    for (const theme of seen.themes) expect(theme).equals(seen.page)
  })

  it('keeps the axis outside the sideways scroll and the columns in it', async () => {
    await show()
    expect(sideways(node('week-axis'))).equals(undefined)
    const table = sideways(node('day-mon'))!
    expect(table).not.equals(undefined)
    expect(sideways(node('end-sun'))).equals(table)
    expect(node('week-axis').compareDocumentPosition(table)).equals(
      Node.DOCUMENT_POSITION_FOLLOWING
    )
    // 1 rem from the card's left edge, then the 2.5 rem axis.
    expect(style('week-axis').paddingLeft).equals('16px')
    expect(style('week-axis').width).equals('56px')
  })

  it('puts the day buttons in one row above the columns, Monday to Sunday', async () => {
    await show()
    const days = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']
    const dayRow = node('day-mon').parentElement!.parentElement!
    expect(
      [...dayRow.children].map(child =>
        child.querySelector('[data-testid]')?.getAttribute('data-testid')
      )
    ).deep.equals(days.map(day => `day-${day}`))
    const columns = node('track-mon').parentElement!.parentElement!
    expect(
      dayRow.compareDocumentPosition(columns) & Node.DOCUMENT_POSITION_FOLLOWING
    ).not.equals(0)
    // Each column top to bottom: start, track, end.
    const monday = node('track-mon').parentElement!
    expect(
      [...monday.querySelectorAll('[data-testid]')].map(part =>
        part.getAttribute('data-testid')
      )
    ).deep.equals(['start-mon', 'track-mon', 'end-mon'])
    expect(getComputedStyle(monday).rowGap).equals('4px')
    expect(getComputedStyle(columns).marginTop).equals('4px')
  })

  it('labels each hour on the axis, compactly, level with the tracks', async () => {
    await show()
    const labels = [...node('week-axis').querySelectorAll('div[dir="auto"]')]
    expect(labels.map(label => label.textContent)).deep.equals([
      '12a',
      ...Array.from({ length: 11 }, (_, hour) => `${hour + 1}a`),
      '12p',
      ...Array.from({ length: 11 }, (_, hour) => `${hour + 1}p`)
    ])
    expect(labels.map(label => px(getComputedStyle(label).top))).deep.equals(
      Array.from({ length: 24 }, (_, hour) => hour * 16 - 8)
    )
    // The day buttons, a gap, the start field and a gap above midnight.
    expect(style('week-axis').paddingTop).equals(`${36 + 4 + 48 + 4}px`)
    await layout(node('day-mon').parentElement!.parentElement!, {
      height: 40
    })
    await layout(node('start-mon').parentElement!, { height: 52 })
    expect(style('week-axis').paddingTop).equals(`${40 + 4 + 52 + 4}px`)
  })

  it('builds its hour labels once, not on each render of the week', async () => {
    await show()
    /** The props React last committed to a node. */
    const committed = (node: Element): unknown =>
      (node as unknown as Record<string, unknown>)[
        Object.keys(node).find(key => key.startsWith('__reactProps'))!
      ]
    const labels = (): Element[] => [
      ...node('week-axis').querySelectorAll('div[dir="auto"]')
    ]
    const before = labels().map(committed)
    const axis = committed(node('week-axis'))
    await measure(800)
    await measure(368)
    // The week drew again, its axis ruled off; its labels did not.
    expect(committed(node('week-axis'))).not.equals(axis)
    const after = labels().map(committed)
    expect(after).length(24)
    after.forEach((props, index) => expect(props).equals(before[index]))
  })

  it('draws its columns again for a head’s height only when it changes', async () => {
    const seen = await show()
    const days = node('day-mon').parentElement!.parentElement!
    const start = node('start-mon').parentElement!
    await layout(days, { height: 36 })
    await layout(start, { height: 48 })
    const drawn = seen.themes.length
    // Measured again as the columns' widths settle, unchanged.
    await layout(days, { width: 500, height: 36 })
    await layout(start, { width: 72, height: 48 })
    await layout(days, { width: 520, height: 36 })
    expect(seen.themes.length).equals(drawn)
    await layout(start, { height: 52 })
    expect(seen.themes.length).greaterThan(drawn)
    expect(style('week-axis').paddingTop).equals(`${36 + 4 + 52 + 4}px`)
  })

  it('draws nothing again when the window resizes, leaving a new width to its own layout', async () => {
    const seen = await show()
    await measure(1200)
    const drawn = seen.sizes.length
    // A keyboard rising, or a pinch: the window's height changes alone.
    const height = Object.getOwnPropertyDescriptor(
      document.documentElement,
      'clientHeight'
    )
    try {
      await act(async () => {
        Object.defineProperty(document.documentElement, 'clientHeight', {
          configurable: true,
          get: () => 400
        })
        window.dispatchEvent(new window.Event('resize'))
      })
      await act(async () => {
        window.dispatchEvent(new window.Event('resize'))
      })
    } finally {
      if (height != null)
        Object.defineProperty(document.documentElement, 'clientHeight', height)
      else
        delete (document.documentElement as unknown as Record<string, unknown>)
          .clientHeight
      await act(async () => {
        window.dispatchEvent(new window.Event('resize'))
      })
    }
    expect(seen.sizes.length).equals(drawn)
    // A new width arrives through the frame's layout.
    await measure(800)
    expect(seen.sizes.at(-1)).deep.equals([
      6,
      { widthRem: 6.25, compact: false }
    ])
  })

  it('shares a wide card among seven columns of at most 8 rem, centred', async () => {
    const seen = await show()
    await measure(1200)
    const monday = node('track-mon').parentElement!
    expect(getComputedStyle(monday).width).equals('128px')
    expect(getComputedStyle(monday).marginLeft).equals('4px')
    const week = node('week-axis').parentElement!
    // 1 + 2.5 rem, 7 × (8 + 0.25) rem, 1 rem after Sunday.
    expect(getComputedStyle(week).width).equals(`${16 + 40 + 7 * 132 + 16}px`)
    expect(getComputedStyle(week).alignSelf).equals('center')
    expect(seen.sizes.at(-1)).deep.equals([6, { widthRem: 8, compact: false }])
    // The table pads its own end: 0.5 rem more ends the columns 1 rem in.
    const after = node('end-sun').parentElement!.nextElementSibling!
    expect(getComputedStyle(after).width).equals('8px')
  })

  it('fills a narrower card with seven equal columns, compact under 6 rem', async () => {
    const seen = await show()
    await measure(800)
    expect(getComputedStyle(node('track-tue').parentElement!).width).equals(
      '100px'
    )
    expect(seen.sizes.at(-1)).deep.equals([
      6,
      { widthRem: 6.25, compact: false }
    ])
    await measure(650)
    const size = seen.sizes.at(-1)![1]
    expect(size.compact).equals(true)
    expect(size.widthRem).closeTo((650 / 16 - 6.25) / 7, 1e-9)
    expect(getComputedStyle(node('track-tue').parentElement!).width).equals(
      `${Math.floor(size.widthRem * 16)}px`
    )
  })

  it('shows four compact columns on a phone and scrolls sideways to the rest', async () => {
    const seen = await show()
    // A 402-point phone, less its margins and the card's border.
    await measure(368)
    const size = seen.sizes.at(-1)![1]
    expect(size.compact).equals(true)
    expect(size.widthRem).closeTo((368 / 16 - 4.5) / 4, 1e-9)
    expect(getComputedStyle(node('track-mon').parentElement!).width).equals(
      '74px'
    )
    // The week is as wide as its columns, and the table scrolls them.
    const week = node('week-axis').parentElement!
    expect(getComputedStyle(week).width).equals('auto')
    expect(sideways(node('day-sun'))).not.equals(undefined)
    expect(seen.sizes.slice(-7).map(([index]) => index)).deep.equals([
      0, 1, 2, 3, 4, 5, 6
    ])
  })

  it('keeps a column 4.5 rem on a 375-point phone, room for a focused full time', async () => {
    const seen = await show()
    // 375 less 1 rem margins each side and the card's 1-point border.
    await measure(341)
    expect(seen.sizes.at(-1)![1].widthRem).equals(4.5)
    expect(getComputedStyle(node('track-mon').parentElement!).width).equals(
      '72px'
    )
  })

  it('rules the axis off from the columns only while they scroll under it', async () => {
    await show()
    await measure(368)
    expect(style('week-axis').borderRightWidth).equals('1px')
    const labels = node('week-axis').firstElementChild as HTMLElement
    expect(getComputedStyle(labels).marginRight).equals('4px')
    await measure(1000)
    expect(style('week-axis').borderRightWidth).not.equals('1px')
    expect(getComputedStyle(labels).marginRight).not.equals('4px')
  })

  it('fits Monday to Thursday whole beside the axis on a 402-point page', async () => {
    await show()
    // 402 less 1 rem margins each side and the card's 1-point border.
    const card = 402 - 32 - 2
    await measure(card)
    const column = px(getComputedStyle(node('track-mon').parentElement!).width)
    const scroller = card - px(style('week-axis').width)
    // Each column follows a 0.25 rem gap: Thursday ends inside the scroller,
    // Friday starts past it.
    expect(4 * (column + 4)).at.most(scroller)
    expect(5 * (column + 4)).greaterThan(scroller)
    expect(sideways(node('day-mon'))).equals(sideways(node('day-sun')))
  })

  describe('with a message', () => {
    it('stands a gap under its row’s fields, as tall as they measure', async () => {
      await show()
      await measure(1200)
      expect((await say('start', 0)).top).equals(`${36 + 4 + 48 + 4}px`)
      expect((await say('end', 0)).top).equals(`${92 + 384 + 4 + 48 + 4}px`)
      await layout(node('start-mon').parentElement!, { height: 60 })
      expect((await say('start', 0)).top).equals(`${36 + 4 + 60 + 4}px`)
      expect((await say('end', 0)).top).equals(`${104 + 384 + 4 + 60 + 4}px`)
    })

    it('stands under the scrollbar too, where a browser’s takes room under the end fields', async () => {
      await show()
      await measure(359)
      const table = node('week-message').parentElement!
      const ends = 92 + 384 + 4 + 48
      await layout(table, { height: ends })
      expect((await say('end', 0)).top).equals(`${ends + 4}px`)
      await layout(table, { height: ends + 15 })
      expect((await say('end', 0)).top).equals(`${ends + 15 + 4}px`)
      expect((await say('start', 0)).top).equals('92px')
    })

    it('stands at the first visible column where the week scrolls, out of the scroller', async () => {
      await show()
      await measure(359)
      for (const index of [0, 5]) {
        const place = await say('start', index)
        expect(place.left).equals('4px')
        // The table's 303 points, less the gap before its first column.
        expect(place.maxWidth).equals('299px')
        expect(sideways(note())).equals(undefined)
      }
      const layer = node('week-message')
      expect(layer.contains(note())).equals(true)
      expect(getComputedStyle(layer).position).equals('absolute')
      expect(layer.previousElementSibling!.contains(node('day-mon'))).equals(
        true
      )
      // Its box holds the whole message, for a screen reader on Android.
      expect(getComputedStyle(layer).height).equals(
        `${92 + 384 + 4 + 48 + 32}px`
      )
    })

    it('stands at its field’s column where all seven fit, ending there from Friday on', async () => {
      await show()
      // Columns 128 points wide, each after a gap of 4.
      await measure(1200)
      const at = async (index: number): Promise<[string, string]> => {
        const { left, right } = await say('end', index)
        return [left, right]
      }
      expect((await at(0))[0]).equals('4px')
      expect((await at(3))[0]).equals(`${4 + 3 * 132}px`)
      expect((await at(4))[1]).equals(`${16 + 2 * 132}px`)
      expect((await at(6))[1]).equals('16px')
      // As wide as four columns at most.
      expect((await say('end', 6)).maxWidth).equals(`${4 * 132 - 4}px`)
    })

    it('leaves the foot room for its lines at any text size, whether or not it shows', async () => {
      const real = Object.getOwnPropertyDescriptor(PixelRatio, 'getFontScale')!
      let scale = 1
      try {
        Object.defineProperty(PixelRatio, 'getFontScale', {
          configurable: true,
          value: () => scale
        })
        const foot = async (page: number): Promise<number> => {
          await show()
          // The page less its margins and the card's border.
          await measure(page - 34)
          const empty = px(style('week-frame').paddingBottom)
          await say('end', 0)
          expect(px(style('week-frame').paddingBottom)).equals(empty)
          await unmount()
          document.body.replaceChildren()
          return empty
        }
        for (const small of [0.8, 1])
          for (const page of [360, 375, 393, 1280]) {
            scale = small
            expect(await foot(page)).equals(32)
          }
        // The lines "The end must be after the start" takes in the app's
        // font, counted from its widths.
        const lines: Array<[number, number, number[]]> = [
          [1.3, 2, [360, 375, 393]],
          [2, 2, [360, 375, 393]],
          [2.76, 4, [375]],
          [3.143, 4, [375, 393]],
          [3.571, 4, [375, 393]]
        ]
        for (const [size, count, pages] of lines)
          for (const page of pages) {
            scale = size
            expect(await foot(page), `${size} on ${page}`).at.least(
              4 + 4 + count * 20 * size + 4
            )
          }
      } finally {
        Object.defineProperty(PixelRatio, 'getFontScale', real)
      }
    })
  })
})
