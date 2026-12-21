import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import {
  MENU_IN_MS,
  MENU_OUT_MS,
  settledTop,
  useMenuPanel
} from './scoringMenuMotion'

interface Played {
  frames: Keyframe[]
  options: KeyframeAnimationOptions
  end: () => void
  cancelled: boolean
}

describe('a web scoring menu panel’s way in and out', function () {
  let host: HTMLDivElement
  let root: Root
  let played: Played[]
  const animate = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    'animate'
  )
  const media = Object.getOwnPropertyDescriptor(window, 'matchMedia')
  /** Puts `value` in place of an object's property, for one test. */
  const stub = (on: object, name: string, value: unknown): void => {
    Object.defineProperty(on, name, {
      value,
      configurable: true,
      writable: true
    })
  }
  /** Gives back what `stub` replaced. */
  const restore = (
    on: object,
    name: string,
    was: PropertyDescriptor | undefined
  ): void => {
    if (was == null) Reflect.deleteProperty(on, name)
    else Object.defineProperty(on, name, was)
  }
  beforeEach(function () {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    played = []
    stub(
      HTMLElement.prototype,
      'animate',
      function (frames: Keyframe[], options: KeyframeAnimationOptions) {
        let end = (): void => undefined
        const one: Played = {
          frames,
          options,
          end: () => {
            end()
          },
          cancelled: false
        }
        played.push(one)
        return {
          finished: new Promise(resolve => {
            end = () => {
              resolve(undefined)
            }
          }),
          cancel: () => {
            one.cancelled = true
          }
        }
      }
    )
  })
  afterEach(async function () {
    await act(async () => {
      root.unmount()
    })
    host.remove()
    restore(HTMLElement.prototype, 'animate', animate)
    restore(window, 'matchMedia', media)
  })

  function Panel({ value }: { value?: string }): React.ReactElement | null {
    const panel = useRef<HTMLDivElement>(null)
    const drawn = useMenuPanel(value, panel, 'left bottom')
    if (drawn === undefined) return null
    return (
      <div ref={panel} data-testid="panel">
        {drawn}
      </div>
    )
  }
  const draw = async (value?: string): Promise<void> => {
    await act(async () => {
      root.render(<Panel value={value} />)
    })
  }
  const panel = (): HTMLElement | null =>
    host.querySelector<HTMLElement>('[data-testid="panel"]')

  it('grows in from its origin, and shrinks back out as it was before it goes', async function () {
    stub(window, 'matchMedia', () => ({ matches: false }))
    await draw('Ball')
    expect(panel()?.style.transformOrigin).equals('left bottom')
    expect(played).lengthOf(1)
    expect(played[0].options.duration).equals(MENU_IN_MS)
    expect(played[0].frames[0]).deep.equals({
      opacity: 0,
      transform: 'scale(0.92)'
    })
    await draw(undefined)
    // Going, it stays drawn with what it last had.
    expect(panel()?.textContent).equals('Ball')
    expect(played[0].cancelled).equals(true)
    expect(played[1].options.duration).equals(MENU_OUT_MS)
    expect(played[1].frames[1]).deep.equals({
      opacity: 0,
      transform: 'scale(0.92)'
    })
    await act(async () => {
      played[1].end()
    })
    expect(panel()).equals(null)
  })

  it('only fades with Reduce Motion on, and comes back when asked again as it goes', async function () {
    await draw('Ball')
    expect(played[0].frames[0]).deep.equals({ opacity: 0 })
    await draw(undefined)
    await draw('Strike')
    expect(played[1].cancelled).equals(true)
    expect(played[2].options.duration).equals(MENU_IN_MS)
    await act(async () => {
      played[1].end()
    })
    expect(panel()?.textContent).equals('Strike')
  })

  it('goes at once where the browser has no Web Animations', async function () {
    stub(HTMLElement.prototype, 'animate', undefined)
    await draw('Ball')
    expect(panel()?.textContent).equals('Ball')
    await draw(undefined)
    expect(panel()).equals(null)
  })
})

describe('a scoring menu row’s settled top', function () {
  /** An element whose layout and drawn box read as given. */
  const box = (
    layout: Record<string, unknown>,
    drawn: Partial<DOMRect>
  ): HTMLElement => {
    const node = document.createElement('div')
    for (const [name, value] of Object.entries(layout))
      Object.defineProperty(node, name, { value, configurable: true })
    node.getBoundingClientRect = () => drawn as DOMRect
    return node
  }

  it('reads the row where it will be once its panel has grown in', function () {
    // A 300 px panel ending 600 px down, drawn at 0.92 of its height.
    const panel = box(
      { offsetHeight: 300, clientTop: 1, scrollTop: 10 },
      { top: 324, bottom: 600 }
    )
    const row = box({ offsetParent: panel, offsetTop: 100 }, { top: 0 })
    expect(settledTop(row, panel)).equals(600 - 300 + 1 + 100 - 10)
  })

  it('reads the row as drawn when it is not in that panel', function () {
    const row = box({ offsetParent: null }, { top: 42 })
    expect(settledTop(row, null)).equals(42)
    expect(settledTop(row, box({}, {}))).equals(42)
  })
})
