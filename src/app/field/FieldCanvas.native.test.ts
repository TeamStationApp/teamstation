import Module from 'node:module'

import { expect } from 'chai'
import { after, afterEach, before, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import type * as Native from './FieldCanvas.native'
import type { FieldSceneProps } from './FieldScene'
import type { FieldCanvasProps } from './fieldTypes'

/**
 * The phone's canvas over stand-ins for React Native, Fiber and the scene:
 * what of the screen's props reaches the scene, and when it is drawn again.
 */
describe('the phone’s field', function () {
  let native: typeof Native
  const saved = new Map<string, NodeJS.Module | undefined>()
  const stand = (name: string, exports: object): void => {
    const path = require.resolve(name)
    saved.set(path, require.cache[path])
    const module = new Module(path)
    module.filename = path
    module.loaded = true
    module.exports = exports
    require.cache[path] = module
  }
  let scene: FieldSceneProps | undefined
  let scenes = 0
  /** Draws the canvas again for its own nameplates. */
  let changePlates: (() => void) | undefined
  let layOut: ((event: object) => void) | undefined
  const passing = (props: { children?: React.ReactNode }): React.ReactElement =>
    React.createElement(React.Fragment, null, props.children)
  const fiber = { advance: () => undefined, invalidate: () => undefined }

  before(async function () {
    stand('react-native', {
      View: (props: {
        children?: React.ReactNode
        onLayout?: (event: object) => void
      }) => {
        if (props.onLayout != null) layOut = props.onLayout
        return passing(props)
      },
      PanResponder: { create: () => ({ panHandlers: {} }) },
      PixelRatio: { get: () => 3 },
      StyleSheet: { absoluteFill: {} }
    })
    stand('@react-three/fiber/native', {
      Canvas: passing,
      useThree: (select: (state: typeof fiber) => unknown) => select(fiber)
    })
    stand('../components', { useBreakpoint: () => 'phone' })
    stand('../components/useMotionPreference', {
      useMotionPreference: () => false
    })
    stand('./FieldRenderScale', { FieldRenderScale: () => null })
    stand('./NativeNameplates', {
      FieldNameplates: () => null,
      useFieldNameplates: () => {
        const [faces, setFaces] = React.useState<object[]>([])
        changePlates = () => {
          setFaces([])
        }
        return { faces, spots: {}, report }
      }
    })
    stand('./FieldScene', {
      FieldScene: (props: FieldSceneProps) => {
        scene = props
        scenes++
        return null
      }
    })
    const path = require.resolve('./FieldCanvas.native')
    saved.set(path, require.cache[path])
    Reflect.deleteProperty(require.cache, path)
    native = await import('./FieldCanvas.native')
  })
  const report = (): void => undefined

  after(function () {
    for (const [path, module] of saved) {
      if (module != null) require.cache[path] = module
      else Reflect.deleteProperty(require.cache, path)
    }
  })

  let root: Root | undefined
  afterEach(async function () {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    document.body.replaceChildren()
  })

  it('gives the scene the screen’s props as it opens and when they change', async function () {
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    const draw = async (zoom: number): Promise<void> => {
      const props: FieldCanvasProps = {
        players: [],
        selected: '',
        onSelect: () => undefined,
        view: 'home',
        zoom
      }
      await act(async () => {
        root?.render(React.createElement(native.FieldCanvas, props))
      })
      // The scene takes them on a frame of its own (`frameSetter`).
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 60))
      })
    }
    await draw(1)
    await act(async () => {
      layOut?.({ nativeEvent: { layout: { width: 390, height: 600 } } })
    })
    expect(scene?.zoom).equals(1)
    expect(scene?.onNameplates).equals(report)
    await draw(2)
    expect(scene?.zoom).equals(2)
  })

  it('draws the scene again for the screen’s props, and not for its own nameplates', async function () {
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    const props: FieldCanvasProps = {
      players: [],
      selected: '',
      onSelect: () => undefined,
      view: 'home',
      zoom: 1
    }
    const frame = async (change: () => void): Promise<number> => {
      const before = scenes
      await act(async () => {
        change()
      })
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 60))
      })
      return scenes - before
    }
    const draw = (zoom: number) => (): void => {
      root?.render(React.createElement(native.FieldCanvas, { ...props, zoom }))
    }
    await frame(draw(1))
    await frame(() => {
      layOut?.({ nativeEvent: { layout: { width: 390, height: 600 } } })
    })
    expect(
      await frame(() => {
        changePlates?.()
      })
    ).equals(0)
    expect(await frame(draw(2))).equals(1)
    expect(scene?.zoom).equals(2)
  })
})
