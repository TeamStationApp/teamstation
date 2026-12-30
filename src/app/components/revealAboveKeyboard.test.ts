import Module from 'node:module'

import { expect } from 'chai'
import { after, before, beforeEach, describe, it } from 'mocha'

import { KEYBOARD_GAP } from './keyboardGap'
import type * as Reveal from './revealAboveKeyboard'

type Input = Parameters<ReturnType<typeof Reveal.scrollPageToKeyboard>>[0]

/** A field `y` down the window, `height` tall. */
const field = (y: number, height: number): Input =>
  ({
    measureInWindow: (
      tell: (x: number, y: number, width: number, height: number) => void
    ) => {
      tell(0, y, 300, height)
    }
  }) as unknown as Input

describe('revealing a field above the keyboard', function () {
  let reveal: typeof Reveal
  let top: number | undefined
  const saved = new Map<string, NodeJS.Module | undefined>()
  /** Lets a module load afresh, or as `exports` when given, until the end. */
  const swap = (name: string, exports?: object): void => {
    const path = require.resolve(name)
    saved.set(path, require.cache[path])
    Reflect.deleteProperty(require.cache, path)
    if (exports == null) return
    const module = new Module(path)
    module.filename = path
    module.loaded = true
    module.exports = exports
    require.cache[path] = module
  }

  before(async function () {
    swap('react-native', {
      Dimensions: { get: () => ({ width: 390, height: 800 }) },
      Keyboard: {
        metrics: () => (top == null ? undefined : { screenY: top })
      }
    })
    swap('./revealAboveKeyboard')
    reveal = await import('./revealAboveKeyboard')
  })
  after(() => {
    for (const [path, module] of saved)
      if (module == null) Reflect.deleteProperty(require.cache, path)
      else require.cache[path] = module
  })
  beforeEach(() => {
    top = 500
  })
  /** The space each scroll asked for, none for a field left alone. */
  const asked = (
    input: Input | null,
    aim?: Reveal.RevealAim,
    seen?: (y: number) => void
  ): number[] => {
    const gaps: number[] = []
    reveal.revealAboveKeyboard(
      input,
      (given, gap) => {
        expect(given).equals(input)
        gaps.push(gap)
      },
      aim,
      seen
    )
    return gaps
  }

  it('asks for its own space under a covered field, and leaves one at the edge', () => {
    expect(asked(field(480, 48))).deep.equals([KEYBOARD_GAP])
    expect(asked(field(452, 48))).deep.equals([])
    // A point of rounding is not a cover.
    expect(asked(field(453, 48))).deep.equals([])
  })

  it('asks nothing with no keyboard or no field', () => {
    expect(asked(null)).deep.equals([])
    top = undefined
    expect(asked(field(700, 48))).deep.equals([])
  })

  it('keeps a field between the heads and the floor with no keyboard', () => {
    top = undefined
    const aim = { top: 0, under: 100, floor: 720 }
    // React Native's sum then ends at the window's foot, 80 below the floor.
    expect(asked(field(700, 48), aim)).deep.equals([KEYBOARD_GAP + 80])
    expect(asked(field(60, 48), aim)).deep.equals([KEYBOARD_GAP + 80])
    expect(asked(field(300, 48), aim)).deep.equals([])
    // A keyboard that is up is where the field may reach.
    top = 500
    expect(asked(field(480, 48), aim)).deep.equals([KEYBOARD_GAP])
  })

  it('tells where the field was, scrolled or not', () => {
    const places: number[] = []
    const seen = (y: number): void => {
      places.push(y)
    }
    asked(field(480, 48), {}, seen)
    asked(field(100, 48), {}, seen)
    top = undefined
    asked(field(100, 48), {}, seen)
    expect(places).deep.equals([480, 100])
  })

  it('scrolls a page by React Native’s sum, less where the page starts', () => {
    const calls: unknown[][] = []
    const page = {
      measureInWindow: (tell: (x: number, y: number) => void) => {
        tell(0, 60)
      },
      scrollResponderScrollNativeHandleToKeyboard: (...args: unknown[]) => {
        calls.push(args)
      }
    }
    const input = field(700, 48)
    reveal.scrollPageToKeyboard({ current: page as never })(input, 16)
    expect(calls).deep.equals([[input, 76, true]])
    reveal.scrollPageToKeyboard({ current: null })(input, 16)
    expect(calls).length(1)
  })
})
