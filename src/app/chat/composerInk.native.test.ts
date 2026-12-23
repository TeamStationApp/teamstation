import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'

/**
 * The phone's twin, as a phone loads it: Reanimated and React Native are
 * replaced in the module cache, so what it asks of them is read as given.
 */
const reanimated = require.resolve('react-native-reanimated')
const native = require.resolve('react-native')
const motion = require.resolve('./chatMotion')
const twin = require.resolve('./composerInk.native')
const replaced = [reanimated, native, motion, twin]
const saved = new Map<string, NodeJS.Module | undefined>()

function cached(path: string, exports: unknown): void {
  require.cache[path] = {
    id: path,
    filename: path,
    loaded: true,
    exports
  } as unknown as NodeJS.Module
}

interface Shared {
  value: unknown
  given: unknown[]
}

describe('the composer’s placeholder on a phone', () => {
  let shared: Shared
  beforeEach(() => {
    for (const path of replaced) saved.set(path, require.cache[path])
    Reflect.deleteProperty(require.cache, twin)
    shared = {
      given: [1],
      get value() {
        return this.given.at(-1)
      },
      set value(next: unknown) {
        this.given.push(next)
      }
    }
    cached(native, { TextInput: 'TextInput' })
    cached(motion, { eased: (duration: number) => ({ duration }) })
    cached(reanimated, {
      __esModule: true,
      default: { createAnimatedComponent: (type: string) => `Animated${type}` },
      useSharedValue: () => shared,
      withTiming: (to: number, config: { duration: number }) => ({
        to,
        ...config
      }),
      useAnimatedProps: (worklet: () => object) => worklet(),
      interpolateColor: (at: number, _range: number[], colors: string[]) =>
        colors[at === 0 ? 0 : 1]
    })
  })
  afterEach(() => {
    for (const [path, module] of saved)
      if (module == null) Reflect.deleteProperty(require.cache, path)
      else require.cache[path] = module
  })

  it('stands in its colour, and comes in from clear as its words change', async () => {
    const { ComposerInput, usePlaceholderInk } =
      require('./composerInk.native') as {
        ComposerInput: unknown
        usePlaceholderInk: (
          field: object,
          words: string,
          color: string
        ) => object
      }
    expect(ComposerInput).equals('AnimatedTextInput')
    let props: object = {}
    const Field = ({ words }: { words: string }): null => {
      props = usePlaceholderInk({ current: null }, words, 'grey')
      return null
    }
    const root = createRoot(document.createElement('div'))
    await act(async () => {
      root.render(createElement(Field, { words: 'Waiting' }))
    })
    expect(props).deep.equals({
      animatedProps: { placeholderTextColor: 'grey' }
    })
    expect(shared.given, 'at rest').deep.equals([1])
    await act(async () => {
      root.render(createElement(Field, { words: 'Message' }))
    })
    expect(shared.given).deep.equals([1, 0, { to: 1, duration: 160 }])
    await act(async () => {
      root.unmount()
    })
  })
})
