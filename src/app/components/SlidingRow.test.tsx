import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Platform, Text } from 'react-native'
import { FadeOut } from 'react-native-reanimated'

import { layoutAbove, motionAbove } from '../../test/fiberProps'
import { preferMotion, restoreMotion } from '../../test/motionPreference'
import { statesSeen } from '../../test/statesSeen'
import { FADE_IN } from './presenceMotion'
import { SlidingRow } from './SlidingRow'

let root: Root | undefined
let host: HTMLElement
const undo: Array<() => void> = []

async function draw(names: string[]): Promise<void> {
  if (root == null) {
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  }
  await act(async () => {
    root!.render(
      <SlidingRow items={names} keyOf={name => name}>
        {name => <Text>{name}</Text>}
      </SlidingRow>
    )
  })
}
async function until(what: string, met: () => boolean): Promise<void> {
  for (let tries = 0; tries < 150; tries++) {
    if (met()) return
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 20))
    })
  }
  throw new Error(`Timed out waiting for ${what}`)
}

/**
 * Lays the row out two to a line, 100 across and 44 down, as a browser would
 * in the commit that draws it; jsdom lays out nothing. What fades out is out
 * of the flow.
 */
function twoToALine(): void {
  const proto = window.HTMLElement.prototype
  const place = (node: HTMLElement): number =>
    [...(node.parentElement?.children ?? [])]
      .filter(child => (child as HTMLElement).style.position !== 'absolute')
      .indexOf(node)
  const across = (node: HTMLElement): number => (place(node) % 2) * 100
  const down = (node: HTMLElement): number => Math.floor(place(node) / 2) * 44
  const laidOut = {
    offsetParent: (node: HTMLElement) => node.parentElement,
    offsetLeft: across,
    offsetTop: down
  }
  // The row stands 300 down the page, and each item where it has slid to.
  Object.defineProperty(proto, 'getBoundingClientRect', {
    configurable: true,
    value(this: HTMLElement) {
      const [x, y] = shift(this)
      return this === host.firstElementChild
        ? { left: 0, top: 300, width: 200, height: 88 }
        : { left: across(this) + x, top: 300 + down(this) + y }
    }
  })
  undo.push(() => {
    Reflect.deleteProperty(proto, 'getBoundingClientRect')
  })
  for (const [name, read] of Object.entries(laidOut)) {
    const old = Object.getOwnPropertyDescriptor(proto, name)!
    Object.defineProperty(proto, name, {
      configurable: true,
      get(this: HTMLElement) {
        return read(this)
      }
    })
    undo.push(() => {
      Object.defineProperty(proto, name, old)
    })
  }
}
function onPhone(): void {
  const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!
  Object.defineProperty(Platform, 'OS', { ...os, value: 'ios' })
  undo.push(() => {
    Object.defineProperty(Platform, 'OS', os)
  })
}

/** The view that slides, or fades, around an item, once it is drawn. */
const item = (name: string): HTMLElement | undefined =>
  [...host.querySelectorAll<HTMLElement>('[dir="auto"]')].find(
    node => node.textContent === name
  )?.parentElement ?? undefined
/** How far across and down from its place a view is drawn. */
const shift = (view: HTMLElement | undefined): number[] =>
  (view?.style.transform.match(/-?[\d.]+(?:e-?\d+)?(?=px)/g) ?? ['0', '0']).map(
    Number
  )
const offset = (name: string): number[] => shift(item(name))
const still = (name: string) => (): boolean =>
  offset(name).every(length => length === 0)

describe('a wrapping row whose items slide', function () {
  this.timeout(20000)
  afterEach(async () => {
    for (const putBack of undo.splice(0)) putBack()
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    host.remove()
    await restoreMotion()
  })

  it('slides each item left from where it stood, straight to its place', async function () {
    await preferMotion(false)
    twoToALine()
    await draw(['a', 'b', 'c'])
    expect(['a', 'b', 'c'].map(offset)).deep.equals([
      [0, 0],
      [0, 0],
      [0, 0]
    ])
    const seen = ['b', 'c'].map(name =>
      statesSeen(host, () => offset(name).join())
    )
    await draw(['b', 'c'])
    await until('both to stand', () => still('b')() && still('c')())
    // b goes back along the first line, c up from the second.
    expect(seen.map(states => states[0])).deep.equals(['100,0', '-100,44'])
    for (const states of seen) {
      const far = states.map(state =>
        Math.max(...state.split(',').map(length => Math.abs(Number(length))))
      )
      expect(far).deep.equals([...far].sort((one, two) => two - one))
      expect(far.length).greaterThan(2)
    }
  })

  it('slides on from where an item is drawn when the row changes again', async function () {
    await preferMotion(false)
    twoToALine()
    await draw(['a', 'b'])
    const seen = statesSeen(host, () => String(offset('b')[0]))
    await draw(['b'])
    await draw(['a', 'b'])
    await until('b to stand', still('b'))
    const across = seen.map(Number)
    // Out to its new place and back: never further than either.
    expect(across[0]).equals(100)
    expect(Math.max(...across)).equals(100)
    expect(Math.min(...across)).within(-100, 0)
  })

  it('fades in what joins, and fades out what leaves where it stood', async function () {
    await preferMotion(false)
    twoToALine()
    await draw(['a', 'b', 'c'])
    expect(motionAbove(item('c')!).props.entering).equals(undefined)
    await draw(['a', 'b', 'c', 'd'])
    const joined = motionAbove(item('d')!).props
    expect(joined.entering).equals(FADE_IN)
    expect(joined.exiting).instanceOf(FadeOut)
    await draw(['a'])
    // The web's own copies, which jsdom never plays out.
    for (const [name, left, top] of [
      ['b', '100px', '0px'],
      ['c', '0px', '44px'],
      ['d', '100px', '44px']
    ]) {
      const { style } = item(name)!
      expect([style.position, style.left, style.top], name).deep.equals([
        'absolute',
        left,
        top
      ])
    }
  })

  it('leaves nothing fading over the page once the row itself has gone', async function () {
    await preferMotion(false)
    twoToALine()
    await draw(['a', 'b'])
    const seen = statesSeen(host, () => host.textContent ?? '')
    await act(async () => {
      root!.render(null)
    })
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 50))
    })
    expect(host.textContent).equals('')
    expect(seen).deep.equals([''])
  })

  it('neither slides nor fades with Reduce Motion on', async function () {
    await preferMotion(true)
    twoToALine()
    await draw(['a', 'b', 'c'])
    const seen = statesSeen(host, () => offset('b').join())
    await draw(['b', 'c'])
    expect(item('a')).equals(undefined)
    expect(seen).deep.equals([])
  })

  it('leaves the slide to Reanimated on the phones, which reads places in the row', async function () {
    await preferMotion(false)
    onPhone()
    await draw(['a', 'b'])
    expect(layoutAbove(item('b')!.firstElementChild!)).equals(undefined)
    await draw(['b'])
    expect(layoutAbove(item('b')!.firstElementChild!)).not.equals(undefined)
    expect(offset('b')).deep.equals([0, 0])
  })
})
