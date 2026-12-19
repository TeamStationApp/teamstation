import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { Text } from 'react-native'

import { mount, unmount } from '../../../test/gameFormDom'
import { gameRuleMotion } from './gameRuleMotion'
import { GameRuleTravel } from './GameRuleTravel'

interface Travelled {
  keyframes: Array<{ transform: string }>
  options: KeyframeAnimationOptions & { duration: number }
  cancelled: boolean
  /** What the view set to hear the travel end. */
  animation: { onfinish?: () => void }
}
/** Each read of a view's place or style, and each travel started, in order. */
const log: string[] = []

/** Where each marked view sits, which jsdom does not lay out. */
const tops = new Map<string, number>()
const travels: Travelled[] = []
/** What `getComputedStyle` reports as the drawn transform. */
let drawn = 'none'
/** How far a card above has moved every view without a render. */
let flowed = 0

const proto = HTMLElement.prototype as any
const saved = {
  offsetTop: Object.getOwnPropertyDescriptor(proto, 'offsetTop'),
  animate: proto.animate,
  getComputedStyle: Object.getOwnPropertyDescriptor(window, 'getComputedStyle'),
  matrix: (globalThis as any).DOMMatrixReadOnly
}

function Page({
  above,
  reduced = false
}: {
  above: number
  reduced?: boolean
}): React.ReactElement {
  const motion = gameRuleMotion(reduced)
  return (
    <>
      <GameRuleTravel motion={motion}>
        <Text>{`below ${above}`}</Text>
      </GameRuleTravel>
      {twice && (
        <GameRuleTravel motion={motion}>
          <Text>{`below ${above + 40}`}</Text>
        </GameRuleTravel>
      )}
    </>
  )
}
/** Whether the page has a second view below the first. */
let twice = false

let rerender: (above: number, reduced?: boolean) => Promise<void>

async function page(above: number, reduced = false): Promise<void> {
  let set: ((next: { above: number; reduced: boolean }) => void) | undefined
  function Host(): React.ReactElement {
    const [state, setState] = React.useState({ above, reduced })
    set = setState
    return <Page above={state.above} reduced={state.reduced} />
  }
  await mount(<Host />)
  rerender = async (next, nextReduced = reduced) => {
    await act(async () => {
      set!({ above: next, reduced: nextReduced })
    })
  }
}

describe('GameRuleTravel', () => {
  beforeEach(() => {
    tops.clear()
    travels.length = 0
    log.length = 0
    twice = false
    drawn = 'none'
    flowed = 0
    Object.defineProperty(proto, 'offsetTop', {
      configurable: true,
      get(this: HTMLElement) {
        log.push('read')
        const said = /below (\d+)/.exec(this.textContent ?? '')
        return said == null ? 0 : Number(said[1]) + flowed
      }
    })
    proto.animate = function (
      keyframes: Array<{ transform: string }>,
      options: Travelled['options']
    ) {
      log.push('travel')
      const animation: Travelled['animation'] & { cancel: () => void } = {
        cancel: () => {
          travel.cancelled = true
        }
      }
      const travel: Travelled = {
        keyframes,
        options,
        cancelled: false,
        animation
      }
      travels.push(travel)
      return animation
    }
    window.getComputedStyle = (() => {
      log.push('style')
      return { transform: drawn }
    }) as never
    ;(globalThis as any).DOMMatrixReadOnly = class {
      m42: number
      constructor(transform: string) {
        const said = /translateY\((-?[\d.]+)px\)/.exec(transform)
        this.m42 = said == null ? 0 : Number(said[1])
      }
    }
  })

  afterEach(async () => {
    await unmount()
    if (saved.offsetTop == null) delete proto.offsetTop
    else Object.defineProperty(proto, 'offsetTop', saved.offsetTop)
    proto.animate = saved.animate
    Object.defineProperty(window, 'getComputedStyle', saved.getComputedStyle!)
    ;(globalThis as any).DOMMatrixReadOnly = saved.matrix
  })

  it('translates from its old place to its new one, and never scales', async () => {
    await page(100)
    expect(travels).deep.equals([])
    await rerender(300)
    expect(travels).has.length(1)
    expect(travels[0].keyframes).deep.equals([
      { transform: 'translateY(-200px)' },
      { transform: 'translateY(0px)' }
    ])
    expect(travels[0].options).deep.equals({
      duration: 250,
      easing: 'cubic-bezier(0.33, 1, 0.68, 1)'
    })
    expect(JSON.stringify(travels)).not.includes('scale')
  })

  it('does not travel when it has not moved', async () => {
    await page(100)
    await rerender(100)
    expect(travels).deep.equals([])
  })

  it('starts a second travel from where the first has drawn it', async () => {
    await page(100)
    await rerender(300)
    drawn = 'translateY(-80px)'
    await rerender(150)
    expect(travels).has.length(2)
    expect(travels[0].cancelled).equals(true)
    expect(travels[1].keyframes[0]).deep.equals({
      transform: 'translateY(70px)'
    })
  })

  it('travels from where a card above has moved it since the last render', async () => {
    await page(100)
    // A card above animates its own height, with no render of this view.
    flowed = 50
    await rerender(300)
    expect(travels).has.length(1)
    expect(travels[0].keyframes[0]).deep.equals({
      transform: 'translateY(-200px)'
    })
  })

  it('asks a settled view nothing of how it is drawn', async () => {
    await page(100)
    await rerender(300)
    travels[0].animation.onfinish!()
    log.length = 0
    await rerender(150)
    expect(travels).has.length(2)
    expect(travels[0].cancelled).equals(false)
    expect(log).not.includes('style')
    expect(travels[1].keyframes[0]).deep.equals({
      transform: 'translateY(150px)'
    })
  })

  it('reads every view of a commit before it starts any travel', async () => {
    twice = true
    await page(100)
    log.length = 0
    await rerender(300)
    expect(travels).has.length(2)
    expect(log.lastIndexOf('read')).lessThan(log.indexOf('travel'))
    expect(travels.map(travel => travel.keyframes[0])).deep.equals([
      { transform: 'translateY(-200px)' },
      { transform: 'translateY(-200px)' }
    ])
  })

  it('snaps under Reduce Motion', async () => {
    await page(100, true)
    await rerender(300, true)
    expect(travels).deep.equals([])
  })

  it('snaps where the browser cannot animate', async () => {
    proto.animate = undefined
    await page(100)
    await rerender(300)
    expect(travels).deep.equals([])
  })
})
