import { createRoot, type RootState, useThree } from '@react-three/fiber'
import { create } from '@react-three/test-renderer'
import { expect } from 'chai'
import { describe, it } from 'mocha'
import React, { act, Profiler } from 'react'
import { PerspectiveCamera } from 'three'

import {
  applyFieldCamera,
  SCORING_BOTTOM_EXTENSION,
  SCORING_CAMERA
} from './cameraModel'
import { createPlayers } from './fieldModel'
import { FieldRenderScale } from './FieldRenderScale'
import { FieldScene } from './FieldScene'
import {
  type NameplatePlacement,
  projectPlayerLabel
} from './playerPresentation'
import { scoringFrame } from './scoringFrame'

/** What Fiber and the scene ask of a renderer, which draws nothing. */
const fakeRenderer = (canvas: HTMLCanvasElement): object => ({
  domElement: canvas,
  shadowMap: {},
  xr: { addEventListener() {}, removeEventListener() {} },
  renderLists: { dispose() {} },
  getContext: () => ({}),
  render() {},
  setPixelRatio() {},
  setSize() {},
  dispose() {},
  forceContextLoss() {}
})

/** How long the scene may take to report, well inside mocha's own limit. */
const REPORT_MS = 5000

describe('the phone field render scale', function () {
  it('holds the scene at the field size and ratio, and puts them back when reset', async function () {
    let state: RootState | undefined
    function Probe(): null {
      state = useThree()
      return null
    }
    const renderer = await create(
      <>
        <FieldRenderScale width={390} height={844} ratio={1.25} />
        <Probe />
      </>
    )
    expect(state?.size.width).equals(390)
    expect(state?.size.height).equals(844)
    expect(state?.viewport.dpr).equals(1.25)
    // What Fiber's native Canvas does whenever it renders.
    await act(async () => {
      state?.setSize(160, 350)
      state?.setDpr(3)
    })
    expect(state?.size.width).equals(390)
    expect(state?.size.height).equals(844)
    expect(state?.viewport.dpr).equals(1.25)
    await renderer.unmount()
  })

  it('renders itself again only when it put something right', async function () {
    const field = { width: 390, height: 844 }
    const canvas = document.createElement('canvas')
    const root = createRoot(canvas)
    let commits = 0
    try {
      await act(async () => {
        await root.configure({
          gl: fakeRenderer(canvas) as never,
          frameloop: 'never',
          size: { ...field, top: 0, left: 0 },
          dpr: 1.25
        })
        root.render(
          <Profiler
            id="scale"
            onRender={() => {
              commits++
            }}
          >
            <FieldRenderScale {...field} ratio={1.25} />
          </Profiler>
        )
      })
      expect(commits, 'at the field’s size and ratio already').equals(1)
    } finally {
      await act(async () => {
        root.unmount()
      })
    }
  })

  it('lets the scene’s first frame be drawn at the field’s own size alone', async function () {
    const field = { width: 402, height: 874 }
    const markers = createPlayers()
      .filter(player => player.team === 'defense')
      .map(player => ({
        ...player,
        id: `empty-${player.id}`,
        displayName: player.id,
        name: `Assign ${player.id}`,
        jersey: '',
        emptyPosition: true
      }))
    const { camera: frame } = scoringFrame({
      ...field,
      insets: { top: 0, bottom: 0, left: 0, right: 0 },
      platform: 'ios'
    })
    /** Longer than React works before it lets another task run. */
    function Slow(): null {
      const began = performance.now()
      while (performance.now() - began < 20);
      return null
    }
    let firstReport: ((plates: NameplatePlacement[]) => void) | undefined
    const first = new Promise<NameplatePlacement[]>(resolve => {
      firstReport = resolve
    })
    const canvas = document.createElement('canvas')
    // Every frame Fiber asks for is run before the next task, outside `act`:
    // the earliest a phone may draw it.
    const globals = globalThis as unknown as {
      requestAnimationFrame: (run: (now: number) => void) => number
      cancelAnimationFrame: (handle: number) => void
      IS_REACT_ACT_ENVIRONMENT: boolean
    }
    const { requestAnimationFrame, cancelAnimationFrame } = globals
    const cancelled = new Set<number>()
    let asked = 0
    globals.requestAnimationFrame = run => {
      const handle = ++asked
      queueMicrotask(() => {
        if (!cancelled.has(handle)) run(performance.now())
      })
      return handle
    }
    globals.cancelAnimationFrame = handle => {
      cancelled.add(handle)
    }
    globals.IS_REACT_ACT_ENVIRONMENT = false
    const root = createRoot(canvas)
    let late: ReturnType<typeof setTimeout> | undefined
    try {
      await root.configure({
        gl: fakeRenderer(canvas) as never,
        frameloop: 'demand',
        size: { width: 167, height: 364, top: 0, left: 0 },
        dpr: 1,
        camera: { position: [0, 100, 114], fov: 43 }
      })
      root.render(
        <>
          <FieldRenderScale {...field} ratio={1.25} />
          <Slow />
          <FieldScene
            {...SCORING_CAMERA}
            players={markers}
            selected=""
            onSelect={() => undefined}
            view="home"
            bottomExtension={SCORING_BOTTOM_EXTENSION}
            frame={frame}
            onNameplates={plates => firstReport?.(plates)}
          />
        </>
      )
      // A scene that never reports fails here, so that the globals are put back.
      const plates = await Promise.race([
        first,
        new Promise<never>((_resolve, reject) => {
          late = setTimeout(() => {
            reject(new Error(`No nameplates after ${REPORT_MS} ms`))
          }, REPORT_MS)
        })
      ])
      const camera = new PerspectiveCamera()
      const cardBottom = applyFieldCamera(camera, {
        ...field,
        view: 'home',
        zoom: SCORING_CAMERA.zoom,
        tilt: SCORING_CAMERA.cameraTilt,
        heightOffset: SCORING_CAMERA.cameraHeight,
        bottomExtension: SCORING_BOTTOM_EXTENSION,
        frame
      })
      expect(plates).length(9)
      for (const player of markers) {
        const rest = projectPlayerLabel(
          player,
          camera,
          field.width,
          field.height,
          cardBottom,
          undefined,
          frame.cardInterval
        )
        const plate = plates.find(({ id }) => id === player.id)
        expect(plate?.x, `${player.label} across`).closeTo(rest.x, 0.1)
        expect(plate?.y, `${player.label} down`).closeTo(rest.y, 0.1)
      }
    } finally {
      clearTimeout(late)
      root.unmount()
      await new Promise(resolve => setTimeout(resolve, 0))
      globals.requestAnimationFrame = requestAnimationFrame
      globals.cancelAnimationFrame = cancelAnimationFrame
      globals.IS_REACT_ACT_ENVIRONMENT = true
    }
  })
})
