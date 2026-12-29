import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React from 'react'
import { Text } from 'react-native'

import { fiberPath } from '../../test/assessmentUiHarness'
import {
  layOutAll,
  mount,
  preferMotion,
  redraw,
  settle,
  unmount
} from '../../test/gameFormDom'
import { onSteadyClock } from '../../test/steadyClock'
import { EasingRow } from './EasingRow'
import { Expanding } from './Expanding'
import { MotionListCard, type RowsNear } from './MotionListCard'
import { ENTER_MS, REDUCED_MS, STALL_MS } from './stateMotion'

/** The leaf drawing `words`, or undefined. */
const leaf = (words: string): Element | undefined =>
  [...document.body.querySelectorAll('*')].find(
    node => node.children.length === 0 && node.textContent === words
  )

/** What the nearest `Expanding` around `words` was given of its motion. */
function given(words: string): Record<string, unknown> {
  const node = leaf(words)
  if (node == null) throw Error('Missing ' + words)
  const props = fiberPath(node).findLast(
    fiber => (fiber as { type?: unknown }).type === Expanding
  )?.memoizedProps
  if (props == null) throw Error('No Expanding around ' + words)
  const { open, gentle, gentleClose, ms } = props
  return { open, gentle, gentleClose, ms }
}

/** The height the row holding `words` is drawn at now. */
function heightOf(words: string): number {
  for (let at = leaf(words)?.parentElement; at != null; at = at.parentElement)
    if (at.style.height !== '') return parseFloat(at.style.height)
  throw Error('No height around ' + words)
}

/** Draws again until the `Expanding` around `words` is told to shut. */
async function shuts(words: string): Promise<void> {
  for (let tries = 0; tries < 40; tries++) {
    try {
      if (given(words).open === false) return
    } catch {
      // Drawn plain still.
    }
    await settle(20)
  }
  throw Error(words + ' was never told to shut')
}

const card = (
  names: string[],
  how:
    | { rests: true; near?: RowsNear }
    | { rests?: false; gentleClose?: boolean } = {}
): React.ReactElement => (
  <MotionListCard {...how}>
    {names.map(name => (
      <Text key={name}>{name}</Text>
    ))}
  </MotionListCard>
)

for (const reduced of [false, true])
  describe(`rows that come and go, ${reduced ? 'with Reduce Motion' : 'motion on'}`, function () {
    onSteadyClock()
    const openMs = reduced ? REDUCED_MS : ENTER_MS
    let restore: () => void
    beforeEach(function () {
      restore = preferMotion(reduced)
    })
    afterEach(async function () {
      await unmount()
      restore()
    })

    /** What a row's `Expanding` is given as it opens, then as it closes. */
    async function openThenClosed(
      props: { gentle?: boolean; closesAsItOpens?: boolean } = {}
    ): Promise<Array<Record<string, unknown>>> {
      const row = (open: boolean): React.ReactElement => (
        <EasingRow open={open} appear {...props}>
          <Text>Row</Text>
        </EasingRow>
      )
      await mount(row(true))
      const opening = given('Row')
      await redraw(row(false))
      return [opening, given('Row')]
    }

    it('opens out and closes gently, each in its own time, unless told otherwise', async function () {
      const own = { gentle: false, gentleClose: true, ms: undefined }
      expect(await openThenClosed()).deep.eq([
        { open: true, ...own },
        { open: false, ...own }
      ])
    })

    it('opens gently too with `gentle`, in the same times', async function () {
      const gently = { gentle: true, gentleClose: true, ms: undefined }
      expect(await openThenClosed({ gentle: true })).deep.eq([
        { open: true, ...gently },
        { open: false, ...gently }
      ])
    })

    it('closes in the time it opens in with `closesAsItOpens`', async function () {
      const evenly = { gentle: false, gentleClose: true, ms: openMs }
      expect(await openThenClosed({ closesAsItOpens: true })).deep.eq([
        { open: true, ...evenly },
        { open: false, ...evenly }
      ])
    })

    it('closes every row of a card that rests in that time: the first, one just grown in, and one further down', async function () {
      const evenly = {
        open: false,
        gentle: false,
        gentleClose: true,
        ms: openMs
      }
      await mount(card(['a', 'b', 'c'], { rests: true }))
      await redraw(card(['b', 'c'], { rests: true }))
      expect(given('a'), 'the first').deep.eq(evenly)
      await redraw(card(['new', 'b', 'c'], { rests: true }))
      await settle(40)
      await redraw(card(['b', 'c'], { rests: true }))
      expect(given('new'), 'just grown in').deep.eq(evenly)
      await redraw(card(['b'], { rests: true }))
      await shuts('c')
      expect(given('c'), 'further down').deep.eq(evenly)
    })

    it('closes the first row in that time in a card that draws only those near the screen too', async function () {
      const near: RowsNear = {
        place: { past: () => 0, watch: () => () => undefined },
        rowHeight: 50
      }
      await mount(card(['a', 'b'], { rests: true, near }))
      await redraw(card(['b'], { rests: true, near }))
      expect(given('a')).deep.eq({
        open: false,
        gentle: false,
        gentleClose: true,
        ms: openMs
      })
    })

    it('gives a plain card’s rows no curve or time, and a `gentleClose` card’s that alone', async function () {
      for (const gentleClose of [false, true]) {
        await mount(card(['a', 'b'], { gentleClose }))
        await redraw(card(['b', 'c'], { gentleClose }))
        for (const [name, open] of [
          ['a', false],
          ['b', true],
          ['c', true]
        ] as const)
          expect(given(name), name).deep.eq({
            open,
            gentle: undefined,
            gentleClose,
            ms: undefined
          })
        await unmount()
      }
    })
  })

describe('the first row of a card that rests, taken away', function () {
  onSteadyClock()
  let restore: () => void
  beforeEach(function () {
    restore = preferMotion(false)
  })
  afterEach(async function () {
    await unmount()
    restore()
  })

  it('is still closing 180 ms on, gone soon after 220, and long before its list lets it go', async function () {
    await mount(card(['a', 'b'], { rests: true }))
    await layOutAll(100)
    await redraw(card(['b'], { rests: true }))
    await settle(180)
    expect(heightOf('a')).within(0.1, 60)
    await settle(ENTER_MS - 180 + 60)
    expect(leaf('a')).eq(undefined)
    expect(ENTER_MS + 60).lessThan(STALL_MS)
  })
})
