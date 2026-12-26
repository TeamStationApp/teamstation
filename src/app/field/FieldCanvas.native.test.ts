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
 * what the scene is told of Reduce Motion, on the way to it with the
 * screen's own props.
 */
describe('the phone’s field and Reduce Motion', function () {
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
  let reduced = false
  let scene: FieldSceneProps | undefined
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
      useMotionPreference: () => reduced
    })
    stand('./FieldRenderScale', { FieldRenderScale: () => null })
    stand('./NativeNameplates', {
      FieldNameplates: () => null,
      useFieldNameplates: () => ({ faces: [], spots: {}, report })
    })
    stand('./FieldScene', {
      FieldScene: (props: FieldSceneProps) => {
        scene = props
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

  it('reaches the scene as it opens and when it changes, with the screen’s props', async function () {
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
    reduced = true
    await draw(1)
    await act(async () => {
      layOut?.({ nativeEvent: { layout: { width: 390, height: 600 } } })
    })
    expect(scene?.reducedMotion).equals(true)
    expect(scene?.zoom).equals(1)
    expect(scene?.onNameplates).equals(report)
    reduced = false
    await draw(2)
    expect(scene?.reducedMotion).equals(false)
    expect(scene?.zoom).equals(2)
  })
})
