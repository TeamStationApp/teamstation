import Module from 'node:module'

import { expect } from 'chai'
import { after, before, beforeEach, describe, it } from 'mocha'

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
  const asked = (input: Input | null, aim?: Reveal.RevealAim): number[] => {
    const gaps: number[] = []
    reveal.revealAboveKeyboard(
      input,
      (given, gap) => {
        expect(given).equals(input)
        gaps.push(gap)
      },
      aim
    )
    return gaps
  }

  it('asks for its own space under a covered field, and leaves one at the edge', () => {
    expect(asked(field(480, 48))).deep.equals([reveal.KEYBOARD_GAP])
    expect(asked(field(452, 48))).deep.equals([])
    // A point of rounding is not a cover.
    expect(asked(field(453, 48))).deep.equals([])
  })

  it('counts a given space as part of the field', () => {
    expect(asked(field(405, 48), { gap: 48 })).deep.equals([])
    expect(asked(field(406, 48), { gap: 48 })).deep.equals([48])
  })

  it('aims above the field’s foot, taking what lies below off the space', () => {
    // A line whose foot is 200 down a field 700 tall.
    expect(asked(field(100, 700), { gap: 48, foot: 200 })).deep.equals([])
    expect(asked(field(300, 700), { gap: 48, foot: 200 })).deep.equals([
      48 - 500
    ])
  })

  it('goes back for a top above the place it may not pass, and not for one just inside it', () => {
    const aim = { gap: 48, top: 0, under: 72 }
    expect(asked(field(70, 48), aim)).deep.equals([48])
    expect(asked(field(71, 48), aim)).deep.equals([])
    // A line lower in the field is still in view.
    expect(asked(field(20, 48), { ...aim, top: 60 })).deep.equals([])
  })

  it('asks nothing with no keyboard or no field', () => {
    expect(asked(null)).deep.equals([])
    top = undefined
    expect(asked(field(700, 48))).deep.equals([])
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
