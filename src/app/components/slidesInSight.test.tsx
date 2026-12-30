import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import { Platform } from 'react-native'

import { fakeWindowSize } from '../../test/windowSize'
import { rowsInSight, slidesInSight } from './slidesInSight'

const [ROW, LINE] = [73, 1]
const names = (count: number): string[] =>
  Array.from({ length: count }, (_, index) => `person${index}`)

/** A card of rows, scrolled so that its top is at `top`. */
function card(
  rows: number,
  top: number,
  heightOf: (index: number) => number = () => ROW
): { view: HTMLElement; reads: () => number } {
  let reads = 0
  const placed = (at: number, height: number): HTMLElement => {
    const view = document.createElement('div')
    view.getBoundingClientRect = () => {
      reads++
      return new window.DOMRect(0, at, 300, height)
    }
    return view
  }
  const view = placed(top, 0)
  let at = top
  for (let index = 0; index < rows; index++) {
    if (index > 0) {
      view.append(placed(at, LINE))
      at += LINE
    }
    view.append(placed(at, heightOf(index)))
    at += heightOf(index)
  }
  return { view, reads: () => reads }
}
/** The last person first. */
const lastFirst = (keys: string[]): string[] => [
  keys.at(-1)!,
  ...keys.slice(0, -1)
]
const PEOPLE = 300
const WHOLE = PEOPLE * (ROW + LINE)
/** The most rows a window and an eighth of one on either side can show in part. */
const most = (): number => Math.ceil((window.innerHeight * 1.25) / ROW) + 2

describe('the rows of a card that can be seen to slide', () => {
  const keys = names(PEOPLE)

  for (const [where, scrolled] of [
    ['top', 0],
    ['middle', WHOLE / 2],
    ['end', WHOLE - 400]
  ] as const)
    it(`are few of hundreds, at its ${where}, both ways, with who crosses it`, () => {
      const { view, reads } = card(PEOPLE, 100 - scrolled)
      const up = slidesInSight(view, keys, lastFirst(keys))!
      expect(reads()).equals(PEOPLE * 2)
      expect(up.rows.has('person299')).equals(true)
      const down = slidesInSight(view, lastFirst(keys), keys)!
      expect(down.rows.has('person299')).equals(true)
      for (const { rows, lines } of [up, down]) {
        expect(rows.size).within(8, most() + 1)
        expect(lines.size).within(8, most())
      }
      // Every row in the window is one of them.
      keys.forEach((key, index) => {
        const top = 100 - scrolled + index * (ROW + LINE)
        if (top + ROW > 0 && top < window.innerHeight)
          expect(up.rows.has(key), key).equals(true)
      })
    })

  it('are none of a card far from the window, but for one that comes into it', () => {
    const { view } = card(10, window.innerHeight * 3)
    expect(slidesInSight(view, names(10), lastFirst(names(10)))).deep.equals({
      rows: new Set(),
      lines: new Set()
    })
    const long = card(40, -20 * (ROW + LINE) - window.innerHeight)
    const { rows } = slidesInSight(long.view, names(40), [
      ...names(40).slice(1),
      'person0'
    ])!
    expect(rows.has('person0')).equals(true)
    expect(rows.has('person1')).equals(false)
  })

  it('are told by the heights the rows have, whoever joins between them', () => {
    const { view } = card(3, 0, index => (index === 0 ? 5000 : ROW))
    const { rows, lines } = slidesInSight(view, names(3), [
      'person1',
      'joins',
      'person0',
      'person2'
    ])!
    expect([...rows]).deep.equals(['person1', 'person0'])
    // The second line comes up from far below; a third is new.
    expect([...lines]).deep.equals([1, 2])
  })

  it('are not told of a card that is not drawn as its rows were', () => {
    expect(slidesInSight(null, [], [])).equals(undefined)
    expect(slidesInSight(card(2, 0).view, names(3), names(3))).equals(undefined)
  })
})

describe('the rows of a card that can be seen', () => {
  const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!
  let restore: () => void = () => undefined
  beforeEach(() => {
    restore = fakeWindowSize({ height: 600 })
  })
  afterEach(() => {
    Object.defineProperty(Platform, 'OS', os)
    restore()
  })

  it('are those in the window on a phone, and an eighth of it to either side', () => {
    Object.defineProperty(Platform, 'OS', { ...os, value: 'ios' })
    const { view } = card(PEOPLE, -10 * (ROW + LINE))
    const { rows, below } = rowsInSight(view, names(PEOPLE))!
    const seen = [...rows]
    // 75 px more on each side: one row above, and down to 675 px.
    expect(seen).deep.equals(
      names(PEOPLE).filter((_, index) => {
        const top = (index - 10) * (ROW + LINE)
        return top + ROW >= -75 && top <= 675
      })
    )
    expect(seen).has.length.within(9, 12)
    // The rest are above, or further down.
    expect([...below]).deep.equals(
      names(PEOPLE).slice(names(PEOPLE).indexOf(seen.at(-1)!) + 1)
    )
  })

  it('are not told of a card that is not drawn as its rows were', () => {
    expect(rowsInSight(null, [])).equals(undefined)
    expect(rowsInSight(card(2, 0).view, names(3))).equals(undefined)
  })
})
