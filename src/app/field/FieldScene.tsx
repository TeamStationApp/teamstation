/* eslint-disable react/no-unknown-property -- React Three Fiber elements describe Three.js objects, not HTML. */
import { type ThreeEvent, useFrame, useThree } from '@react-three/fiber'
import React, {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import {
  type Mesh,
  type MeshBasicMaterial,
  type Object3D,
  PerspectiveCamera,
  Plane,
  type Ray,
  Raycaster,
  Vector3
} from 'three'

import {
  chainPush,
  type RunnerDragView,
  runnerDragView,
  runnerTargetAt
} from '../scoring/runnerDrag'
import { BallArc } from './BallArc'
import {
  arcTarget,
  type BallArcState,
  dragLaunchAngle,
  TAP_SLOP_PX
} from './ballArcModel'
import { Ballpark } from './Ballpark'
import { projectBases } from './baseProjection'
import { applyFieldCamera } from './cameraModel'
import { catcherBounds, movedRect, type ScreenRect } from './catcherBounds'
import { DestinationMarker } from './DestinationMarker'
import {
  BASES,
  catcherSpot,
  clampToField,
  type FieldPlayer,
  type GroundPoint,
  TAG_RADIUS,
  tagBaseAt
} from './fieldModel'
import { fieldPalette as p } from './fieldPalette'
import type { FieldCanvasProps } from './fieldTypes'
import { FigureMotion } from './figureMotion'
import { frameThrottle } from './frameThrottle'
import {
  inArcGrabArea,
  isPrimaryPress,
  offsetTouchTarget,
  usesTouchPlacement
} from './interactionAffordances'
import { MoveGuide } from './MoveGuide'
import {
  beginMove,
  finishMove,
  type MoveDraft,
  previewMove
} from './movePreview'
import { BallWarmup, PlayAnimation } from './PlayAnimation'
import { Player } from './Player'
import { nameplateContains, projectPlayerLabel } from './playerPresentation'
import { PlayerShadows } from './PlayerShadows'
import { relativeLandingPointer } from './relativeLanding'
import { scoreboardBounds } from './scoreboardBounds'
import { homeRunLanding } from './stadiumBoundary'
import { useSurfaceTextures } from './surfaceTextures'
import { TERRAIN } from './terrain'
import { trajectoryGrip } from './trajectoryGrip'
import { guideBearing } from './trajectoryGuide'

export type FieldSceneProps = FieldCanvasProps & {
  /**
   * The web canvas, which pauses the scene while its page is hidden, lets a
   * continuing commanded movement use the whole elapsed frame time. Native
   * keeps the bounded step of every frame.
   */
  activeMotionTime?: boolean
  /** Figures and plates that change places fade there instead of travelling. */
  reducedMotion?: boolean
}

/** Scene is renderer-independent. Only the canvas adapter owns browser APIs. */
export function FieldScene(props: FieldSceneProps): React.ReactElement {
  const {
    players,
    onSelect,
    view,
    zoom,
    cameraTilt = 0,
    cameraHeight = 0,
    arc,
    arcMode = 'off',
    onArcChange,
    onArcFinish
  } = props
  const { camera, size, gl, invalidate, scene } = useThree()
  const { registerInterruption } = props
  const callbacks = useRef(props)
  callbacks.current = props
  // The angle the finger sets, once a frame at most (see frameThrottle).
  const [arcFrames] = useState(() =>
    frameThrottle<BallArcState>(next => {
      callbacks.current.onArcChange?.(next)
    })
  )
  const textures = useSurfaceTextures()
  const ready = useRef(false)
  const cardBottom = useRef<number>(undefined)
  const boundsKey = useRef('')
  const catcherRect = useRef<ScreenRect | null>(null)
  const baseKey = useRef('')
  const [motion] = useState(() => new FigureMotion())
  /** Counts the figures that have faded out, each to be drawn no more. */
  const [left, setLeft] = useState(0)
  // After a presentation has placed its players, and before they walk.
  useFrame((_, dt) => {
    const gone = motion.step(dt, {
      reducedMotion: callbacks.current.reducedMotion === true,
      follows: id =>
        drag.current?.id === id ||
        runnerDrag.current?.chain?.some(pushed => pushed.id === id) === true
    })
    if (gone) setLeft(count => count + 1)
  }, -0.5)
  useFrame(() => {
    const report = callbacks.current.onNameplates
    if (report != null && camera instanceof PerspectiveCamera)
      report(
        motion.plates(callbacks.current.players, player =>
          projectPlayerLabel(
            player,
            camera,
            size.width,
            size.height,
            cardBottom.current,
            undefined,
            callbacks.current.frame?.cardInterval
          )
        )
      )
    if (motion.active()) invalidate()
    if (callbacks.current.onBaseProjection != null) {
      const value = projectBases(camera, size.width, size.height)
      const key = JSON.stringify(value)
      if (baseKey.current !== key) {
        baseKey.current = key
        callbacks.current.onBaseProjection(value)
      }
    }
    if (callbacks.current.onCatcherBounds != null) {
      const rect = catcherBounds(
        camera,
        size.width,
        size.height,
        catcherSpot(callbacks.current.players)
      )
      if (movedRect(catcherRect.current, rect)) {
        catcherRect.current = rect
        callbacks.current.onCatcherBounds(rect)
      }
    }
    if (callbacks.current.onScoreboardBounds != null) {
      const bounds = scoreboardBounds(camera, size.width, size.height)
      const key = JSON.stringify(bounds)
      if (boundsKey.current !== key) {
        boundsKey.current = key
        callbacks.current.onScoreboardBounds(bounds)
      }
    }
    if (!ready.current) {
      gl.domElement.setAttribute?.('data-field-ready', 'true')
      ready.current = true
    }
  })
  useEffect(() => {
    invalidate()
  }, [invalidate, props.movementRevision, props.presentationPaused])
  useEffect(() => {
    gl.shadowMap.autoUpdate = false
    gl.shadowMap.needsUpdate = true
  }, [gl])
  const drag = useRef<MoveDraft | null>(null)
  /**
   * Where a dragged player would be placed: the screen's constraint, then,
   * while bases may be tagged, onto a base within `TAG_RADIUS` of it.
   */
  const placementGoal = (point: GroundPoint): GroundPoint => {
    const constrained = props.constrainPlacement?.(point) ?? { ...point }
    const base =
      props.tagBases == null
        ? undefined
        : tagBaseAt(constrained, props.tagBases)
    return base == null ? constrained : { ...BASES[base] }
  }
  const leftTagBase = useRef(false)
  const dragCapture = useRef<Element | null>(null)
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const runnerDrag = useRef<{
    id: string
    held: boolean
    moved: boolean
    view: RunnerDragView
    /** What the screen was last told of `view` (see `offered`). */
    shown?: string
    /**
     * The runners this drag may push, by field id, with the base each stood
     * on as it began: a runner pushed all the way onto the next base would
     * otherwise read as standing there.
     */
    chain?: Array<{ id: string; base: number }>
  } | null>(null)
  /**
   * Moves the runners a chain drag pushes: each on the consecutive occupied
   * bases ahead goes as far toward his next base as the dragged runner has
   * come toward his. A retreat pushes nobody.
   */
  const pushChain = (runner: {
    id: string
    view: RunnerDragView
    chain?: Array<{ id: string; base: number }>
  }): void => {
    if (props.interaction?.chainIds?.includes(runner.id) !== true) return
    runner.chain ??= players
      .filter(
        player =>
          player.team === 'runner' &&
          player.id !== runner.id &&
          player.batting !== true &&
          player.runnerBase != null &&
          player.runnerBase >= 1 &&
          player.runnerBase <= 3
      )
      .map(player => ({ id: player.id, base: player.runnerBase! }))
    const standing = runner.chain
    const pushes = chainPush(
      runner.view.from,
      runner.view.to < runner.view.from ? 0 : runner.view.progress,
      [1, 2, 3].map(base => standing.some(item => item.base === base))
    )
    for (const { base, point } of pushes) {
      const id = standing.find(item => item.base === base)!.id
      const player = players.find(item => item.id === id)
      if (player == null) continue
      player.position = { ...point }
      player.target = { ...point }
    }
  }
  /** Puts the runners a drag pushed back on the bases they stood on. */
  const restoreChain = (
    runner: { chain?: Array<{ id: string; base: number }> } | null,
    list: readonly FieldPlayer[]
  ): void => {
    for (const { id, base } of runner?.chain ?? []) {
      const player = list.find(item => item.id === id)
      if (player == null) continue
      player.runnerBase = base
      player.position = { ...BASES[base] }
      player.target = { ...player.position }
    }
  }
  /**
   * Tells the screen the runner's Safe/Out view when what it offers changed.
   * A finger reports faster than the screen draws, and each report re-renders
   * the drop targets; the runner and the guide follow it in the scene alone.
   */
  const offerKey = (view: RunnerDragView): string =>
    JSON.stringify([
      view.id,
      view.from,
      view.to,
      view.hovered,
      view.safeDisabled,
      view.safe,
      view.out
    ])
  const offered = (runner: { view: RunnerDragView; shown?: string }): void => {
    const shown = offerKey(runner.view)
    if (shown === runner.shown) return
    runner.shown = shown
    callbacks.current.onRunnerDrag?.({ ...runner.view })
  }
  const clearHold = (): void => {
    if (holdTimer.current != null) clearTimeout(holdTimer.current)
    holdTimer.current = null
  }
  const screenAnchor = (position: {
    x: number
    z: number
  }): { x: number; y: number } => {
    const projected = new Vector3(position.x, 9, position.z).project(camera)
    return {
      x: ((projected.x + 1) * size.width) / 2,
      y: ((1 - projected.y) * size.height) / 2
    }
  }
  const gestureId = useRef(0)
  const dragGeneration = useRef(0)
  const [preview, setPreview] = useState<MoveDraft | null>(null)
  const picker = useMemo(() => new Raycaster(), [])
  const isTouch = (event: ThreeEvent<PointerEvent>): boolean =>
    usesTouchPlacement(
      event.pointerType ?? event.nativeEvent?.pointerType,
      props.touchPlacement === true
    )
  const ground = useMemo(
    () => new Plane(new Vector3(0, 1, 0), -TERRAIN.players),
    []
  )
  const point = useMemo(() => new Vector3(), [])
  // In the commit itself: Fiber may draw a frame before passive effects run,
  // and that frame would go through the Canvas's starting camera.
  useLayoutEffect(() => {
    if (!(camera instanceof PerspectiveCamera)) return
    cardBottom.current = applyFieldCamera(camera, {
      frame: props.frame,
      width: size.width,
      height: size.height,
      view,
      zoom,
      tilt: cameraTilt,
      heightOffset: cameraHeight,
      bottomExtension: props.bottomExtension
    })
    invalidate()
  }, [
    camera,
    size.width,
    size.height,
    view,
    zoom,
    cameraTilt,
    cameraHeight,
    props.bottomExtension,
    props.frame,
    invalidate
  ])

  const gesturePolicyKey = props.interaction?.gestures.join()
  // Locking tap-only defender editing during a grab must not cancel that drag.
  const selectablePolicyKey = props.interaction?.selectableIds
    .filter(id => props.tapIds?.includes(id) !== true)
    .join()
  // The same players drawn again keep a grab: a screen redrawn mid-drag (a
  // save answered, a roster read) hands over new objects for the same ids.
  const playersKey = players.map(player => player.id).join()
  useEffect(() => {
    const grabbed = players.find(item => item.id === drag.current?.id)
    if (grabbed != null) grabbed.dragging = true
  }, [players])
  useEffect(() => {
    setPreview(null)
    return () => {
      clearHold()
      if (runnerDrag.current != null) {
        restoreChain(runnerDrag.current, callbacks.current.players)
        runnerDrag.current = null
        callbacks.current.onRunnerCancel?.()
        callbacks.current.onRunnerDrag?.(null)
      }
      if (drag.current != null) {
        const player = callbacks.current.players.find(
          item => item.id === drag.current?.id
        )
        const touch = drag.current.touch === true
        if (player != null) finishMove(player, drag.current, true)
        drag.current = null
        callbacks.current.onGestureActive?.(false)
        if (touch) callbacks.current.onHoldClock?.(false)
      }
    }
  }, [
    arcMode,
    view,
    playersKey,
    props.interaction?.generation,
    gesturePolicyKey,
    selectablePolicyKey,
    size.width,
    size.height
  ])
  const move = (event: ThreeEvent<PointerEvent>): void => {
    const tap = setupTap.current
    if (tap?.pointer === event.pointerId) {
      if (
        Math.hypot(
          ((event.pointer.x - tap.x) * size.width) / 2,
          ((event.pointer.y - tap.y) * size.height) / 2
        ) > 8
      )
        tap.moved = true
      return
    }
    if (drag.current?.pointer !== event.pointerId) return
    event.stopPropagation()
    const runner = runnerDrag.current
    const pointer = {
      x: ((event.pointer.x + 1) * size.width) / 2,
      y: ((1 - event.pointer.y) * size.height) / 2
    }
    if (runner != null) {
      const hit = runnerTargetAt(runner.view, pointer)
      if (hit == null) {
        if (event.ray.intersectPlane(ground, point) == null) return
        const retreated = runner.view.to < runner.view.from
        runner.view = runnerDragView(
          runner.id,
          runner.view.from,
          point,
          screenAnchor,
          size.width,
          size.height,
          props.interaction?.retreatIds?.includes(runner.id) === true,
          props.interaction?.advanceIds == null ||
            props.interaction.advanceIds.includes(runner.id)
        )
        // A retreat starts, and ends, halfway between the bases.
        if (runner.view.to < runner.view.from !== retreated)
          motion.leap(runner.id)
      }
      runner.view.safeDisabled = props.runnerSafeError?.(
        runner.id,
        runner.view.to
      )
      // A retreat drop commits without the Safe/Out strip, but still honors
      // safeDisabled (occupied start base after the batter took it).
      // Retreat-only (no advanceIds) has no Safe/Out while resting on the offer.
      const canAdvance =
        props.interaction?.advanceIds == null ||
        props.interaction.advanceIds.includes(runner.id)
      runner.view.hovered =
        runner.view.to < runner.view.from
          ? runner.view.safeDisabled == null
            ? 'safe'
            : undefined
          : canAdvance
            ? runnerTargetAt(runner.view, pointer)
            : undefined
      drag.current.goal =
        runner.view.progress > 0.5 + 1e-12
          ? { ...BASES[runner.view.to % 4] }
          : { ...runner.view.point }
      drag.current.commit = false
      const player = players.find(item => item.id === runner.id)
      if (player != null) {
        player.position = { ...runner.view.point }
        player.target = { ...runner.view.point }
      }
      pushChain(runner)
      offered(runner)
    } else if (props.homeRunPlacement === true) {
      const landing = landingAt(event.ray, isTouch(event))
      if (landing == null) return
      drag.current.goal = homeRunLanding(landing.target)
      drag.current.landingHeight = landing.landingHeight
      drag.current.commit = true
      props.onLandingPreview?.(drag.current.goal)
    } else {
      if (event.ray.intersectPlane(ground, point) == null) return
      previewMove(drag.current, offsetTouchTarget(point, isTouch(event)))
      drag.current.goal = placementGoal(drag.current.goal)
      if (props.tagBases != null) {
        const start = tagBaseAt(drag.current.origin, props.tagBases)
        if (start != null && tagBaseAt(drag.current.goal, [start]) == null)
          leftTagBase.current = true
      }
    }
    if (runnerDrag.current != null) {
      if (
        Math.hypot(
          drag.current.goal.x - drag.current.origin.x,
          drag.current.goal.z - drag.current.origin.z
        ) > 2
      ) {
        runnerDrag.current.moved = true
        clearHold()
      }
    }
    // The guide reads the drag each frame it draws (MoveGuide's `live`), so
    // a move re-renders nothing. The frames themselves come from the loop
    // below, not from here.
  }
  // While a player is held the scene draws every frame, as it does while an
  // animation runs. On the Pixel 10 a frame asked for from each touch took
  // 17 ms to draw and the drag ran at 30 frames a second; from the loop it
  // takes 11 ms, and runs at 60.
  useFrame(() => {
    if (drag.current != null) invalidate()
  })
  const figures = useMemo(
    () => motion.figures(players),
    // `left` says a figure has finished leaving.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [motion, players, left]
  )
  const eligible = players.filter(player =>
    props.interaction != null
      ? props.interaction.gestures.includes('place') &&
        props.interaction.selectableIds.includes(player.id)
      : props.selectableIds == null || props.selectableIds.includes(player.id)
  )
  const setupTap = useRef<{
    id: string
    pointer: number
    x: number
    y: number
    generation: number
    moved: boolean
  } | null>(null)
  const setupTapTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(
    () => () => {
      if (setupTapTimer.current != null) clearTimeout(setupTapTimer.current)
    },
    []
  )
  const down = (event: ThreeEvent<PointerEvent>): void => {
    if (
      arcMode !== 'off' ||
      view === 'scoreboard' ||
      drag.current != null ||
      !isPrimaryPress(event)
    )
      return
    event.stopPropagation()
    picker.ray.copy(event.ray)
    picker.camera = camera
    const bodies = eligible.flatMap(player => {
      const root = scene.getObjectByName(`player-${player.id}`)
      return root == null
        ? []
        : [{ player, root, x: root.position.x, z: root.position.z }]
    })
    const bodyHit = (): FieldPlayer | undefined => {
      scene.updateMatrixWorld(true)
      const hits = picker.intersectObjects(
        bodies.map(body => body.root),
        true
      )
      let object: Object3D | null = hits[0]?.object ?? null
      while (object != null) {
        const root = object
        const body = bodies.find(one => one.root === root)
        if (body != null) return body.player
        object = object.parent
      }
      return undefined
    }
    // A body is pressed where the game has its player, though he may still be
    // drawn on his way there. The next frame draws him on his way again.
    for (const { player, root } of bodies) {
      root.position.x = player.position.x
      root.position.z = player.position.z
    }
    const pressed = bodyHit()
    let nearest: FieldPlayer | undefined =
      camera instanceof PerspectiveCamera
        ? eligible.find(
            player =>
              player.emptyPosition === true &&
              nameplateContains(
                player,
                camera,
                size.width,
                size.height,
                (event.pointer.x * 0.5 + 0.5) * size.width,
                (0.5 - event.pointer.y * 0.5) * size.height,
                cardBottom.current,
                callbacks.current.frame?.cardInterval
              )
          )
        : undefined
    nearest ??= pressed
    if (nearest == null && camera instanceof PerspectiveCamera) {
      const pointerX = (event.pointer.x * 0.5 + 0.5) * size.width
      const pointerY = (0.5 - event.pointer.y * 0.5) * size.height
      nearest = eligible.find(player =>
        nameplateContains(
          player,
          camera,
          size.width,
          size.height,
          pointerX,
          pointerY,
          cardBottom.current,
          callbacks.current.frame?.cardInterval
        )
      )
    }
    // Also retain a small touch allowance when tapping beside a narrow limb.
    if (nearest == null) {
      let best = 20
      for (const player of eligible) {
        point.set(player.position.x, 5, player.position.z).project(camera)
        const distance = Math.hypot(
          ((point.x - event.pointer.x) * size.width) / 2,
          ((point.y - event.pointer.y) * size.height) / 2
        )
        if (distance < best) {
          nearest = player
          best = distance
        }
      }
    }
    for (const { root, x, z } of bodies) {
      root.position.x = x
      root.position.z = z
    }
    // Nobody is there: whoever is drawn there, on his way elsewhere.
    if (nearest == null && motion.active()) nearest = bodyHit()
    const player = nearest
    if (player == null) return
    if (props.tapIds?.includes(player.id) === true) {
      setupTap.current = {
        id: player.id,
        pointer: event.pointerId,
        x: event.pointer.x,
        y: event.pointer.y,
        generation: props.interaction?.generation ?? 0,
        moved: false
      }
      ;(event.target as Element).setPointerCapture(event.pointerId)
      return
    }
    if (event.ray.intersectPlane(ground, point) == null) {
      if (nearest == null) return
      point.set(player.position.x, TERRAIN.players, player.position.z)
    }
    dragCapture.current = event.target as Element
    dragGeneration.current = props.interaction?.generation ?? 0
    gestureId.current++
    const touchGrab = isTouch(event)
    leftTagBase.current = false
    drag.current = beginMove(player, event.pointerId, point, nearest != null)
    drag.current.touch = isTouch(event)
    if (props.interaction?.runnerIds?.includes(player.id) === true) {
      const from = player.runnerBase ?? (player.batting === true ? 0 : 1)
      drag.current.origin = { ...BASES[from % 4] }
      drag.current.next = { ...BASES[(from + 1) % 4] }
      const view = runnerDragView(
        player.id,
        from,
        drag.current.origin,
        screenAnchor,
        size.width,
        size.height,
        props.interaction?.retreatIds?.includes(player.id) === true,
        props.interaction?.advanceIds == null ||
          props.interaction.advanceIds.includes(player.id)
      )
      runnerDrag.current = {
        id: player.id,
        held: false,
        moved: false,
        view,
        // The grab records this view without publishing it, so an unchanged
        // wobble does not mount Safe and Out.
        shown: offerKey(view)
      }
      clearHold()
      holdTimer.current = setTimeout(() => {
        if (runnerDrag.current?.id !== player.id) return
        runnerDrag.current.held = true
        // A still hold publishes the view the grab already recorded.
        runnerDrag.current.shown = undefined
        offered(runnerDrag.current)
      }, 350)
    }
    if (isTouch(event)) {
      // Body/name picking uses the original ray. Only the destination is lifted.
      drag.current.offset = { x: 0, z: 0 }
      if (nearest == null && event.ray.intersectPlane(ground, point) != null)
        previewMove(drag.current, offsetTouchTarget(point, isTouch(event)))
      drag.current.goal = placementGoal(drag.current.goal)
    } else if (nearest == null)
      previewMove(drag.current, offsetTouchTarget(point, isTouch(event)))
    // A scoring-screen redraw from this handler drops the rest of a touch on
    // a just-finished play. The scene still selects the player and paints the
    // guide. A touch holds the clock in the parent without that redraw; a
    // pointer raises the gesture flag, which paints the grab itself.
    if (touchGrab) props.onHoldClock?.(true)
    else props.onGestureActive?.(true)
    onSelect(player.id)
    setPreview({ ...drag.current })
    const capture = event.target as Element
    capture.setPointerCapture(event.pointerId)
    invalidate()
  }
  const up = (event: ThreeEvent<PointerEvent>, cancel = false): void => {
    const tap = setupTap.current
    if (tap?.pointer === event.pointerId) {
      setupTap.current = null
      event.stopPropagation()
      ;(event.target as Element).releasePointerCapture(event.pointerId)
      if (
        !cancel &&
        !tap.moved &&
        tap.generation === (props.interaction?.generation ?? 0) &&
        props.tapIds?.includes(tap.id) === true &&
        Math.hypot(
          ((event.pointer.x - tap.x) * size.width) / 2,
          ((event.pointer.y - tap.y) * size.height) / 2
        ) <= 8
      )
        // Mount the sheet after this pointer's synthetic click finishes, so
        // that click cannot immediately dismiss the new sheet's backdrop.
        setupTapTimer.current = setTimeout(() => {
          setupTapTimer.current = null
          if (
            callbacks.current.tapIds?.includes(tap.id) === true &&
            tap.generation === (callbacks.current.interaction?.generation ?? 0)
          )
            callbacks.current.onPlayerTap?.(tap.id)
        }, 0)
      return
    }
    if (drag.current?.pointer !== event.pointerId) return
    event.stopPropagation()
    if (drag.current.touch === true) props.onHoldClock?.(false)
    if (!cancel && runnerDrag.current != null) move(event)
    clearHold()
    const runner = runnerDrag.current
    runnerDrag.current = null
    restoreChain(runner, players)
    const player = players.find(item => item.id === drag.current?.id)
    if (player != null) {
      finishMove(player, drag.current, cancel)
      const landing = placementGoal(player.target)
      if (props.homeRunPlacement === true)
        player.target = clampToField(player.target)
      if (
        !cancel &&
        dragGeneration.current === (props.interaction?.generation ?? 0)
      ) {
        if (runner != null) {
          player.position = { ...drag.current.origin }
          player.target = { ...drag.current.origin }
          if ((runner.moved || runner.held) && runner.view.hovered != null)
            props.onRunnerDrop?.(
              player.id,
              runner.view.to,
              runner.view.hovered,
              dragGeneration.current
            )
          else props.onRunnerCancel?.()
        } else if (
          (props.acceptDefenderTap === true && player.team === 'defense') ||
          (leftTagBase.current &&
            player.team === 'defense' &&
            props.tagBases != null &&
            tagBaseAt(landing, props.tagBases) != null) ||
          Math.hypot(
            drag.current.goal.x - drag.current.origin.x,
            drag.current.goal.z - drag.current.origin.z
          ) > 0.5
        ) {
          props.onPlayerPlacement?.(player.id, { ...player.target })
          props.onFieldPlacement?.({
            entityId: player.id,
            point: landing,
            landingHeight: drag.current.landingHeight,
            generation: dragGeneration.current,
            gestureId: gestureId.current
          })
        }
      } else if (runner != null) props.onRunnerCancel?.()
    }
    if (player?.team === 'defense' && props.deferDefenderPlacement === true)
      finishMove(player, drag.current, true)
    drag.current = null
    props.onLandingPreview?.(null)
    props.onRunnerDrag?.(null)
    onSelect('')
    props.onGestureActive?.(false)
    setPreview(null)
    const capture = event.target as Element
    capture.releasePointerCapture(event.pointerId)
    invalidate()
  }
  const lostMove = (): void => {
    if (drag.current != null) {
      const player = players.find(item => item.id === drag.current?.id)
      const touch = drag.current.touch === true
      if (player != null) finishMove(player, drag.current, true)
      drag.current = null
      if (touch) props.onHoldClock?.(false)
      clearHold()
      restoreChain(runnerDrag.current, players)
      runnerDrag.current = null
      props.onRunnerDrag?.(null)
      props.onRunnerCancel?.()
      props.onLandingPreview?.(null)
      onSelect('')
      props.onGestureActive?.(false)
      setPreview(null)
      invalidate()
    }
  }
  const arcSurface = useRef<Mesh>(null)
  const arcDrag = useRef<{
    pointer: number
    kind: 'target' | 'angle'
    startY: number
    startPointer: { x: number; y: number }
    moved: boolean
    /** The pointer went further up or down than a tap's slop. */
    turned: boolean
    initial: BallArcState
    latest: BallArcState
    generation: number
    capture: Element
  } | null>(null)
  useEffect(() => {
    const cancel = (): void => {
      setupTap.current = null
      clearHold()
      if (runnerDrag.current != null) {
        restoreChain(runnerDrag.current, callbacks.current.players)
        runnerDrag.current = null
        callbacks.current.onRunnerCancel?.()
      }
      const moving = drag.current
      drag.current = null
      if (moving?.touch === true) callbacks.current.onHoldClock?.(false)
      if (moving != null) {
        const player = callbacks.current.players.find(
          item => item.id === moving.id
        )
        if (player != null) finishMove(player, moving, true)
        dragCapture.current?.releasePointerCapture(moving.pointer)
        setPreview(null)
      }
      const active = arcDrag.current
      arcDrag.current = null
      if (active != null) {
        arcFrames.cancel()
        callbacks.current.onArcChange?.(active.initial)
        active.capture.releasePointerCapture(active.pointer)
      }
      callbacks.current.onRunnerDrag?.(null)
      callbacks.current.onLandingPreview?.(null)
      callbacks.current.onSelect('')
      callbacks.current.onGestureActive?.(false)
      invalidate()
    }
    registerInterruption?.(cancel)
    return () => {
      registerInterruption?.(null)
      cancel()
    }
  }, [registerInterruption, invalidate, arcFrames])
  const forward = useMemo(() => new Vector3(), [])
  // A camera-facing picking plane covers the arrows even when they lie above
  // the horizon. Ray/ground intersection is used only for landing placement.
  useFrame(() => {
    const surface = arcSurface.current
    if (surface == null || !(camera instanceof PerspectiveCamera)) return
    camera.getWorldDirection(forward)
    surface.position
      .copy(camera.position)
      .addScaledVector(forward, camera.near + 1)
    surface.quaternion.copy(camera.quaternion)
    const topLeft = new Vector3(-1, 1, -1).unproject(camera)
    const bottomRight = new Vector3(1, -1, -1).unproject(camera)
    const factor = (camera.near + 1) / camera.near
    surface.position
      .copy(topLeft)
      .add(bottomRight)
      .multiplyScalar(0.5)
      .sub(camera.position)
      .multiplyScalar(factor)
      .add(camera.position)
    const localTop = camera.worldToLocal(topLeft.clone())
    const localBottom = camera.worldToLocal(bottomRight.clone())
    surface.scale.set(
      (localBottom.x - localTop.x) * factor,
      (localTop.y - localBottom.y) * factor,
      1
    )
  })
  useEffect(
    () => () => {
      if (arcDrag.current != null) {
        arcFrames.cancel()
        callbacks.current.onArcChange?.(arcDrag.current.initial)
        arcDrag.current = null
        callbacks.current.onGestureActive?.(false)
      }
    },
    [arcMode, view, props.interaction?.generation, arcFrames]
  )
  const landingAt = (
    ray: Ray,
    touch = false
  ): Pick<BallArcState, 'target' | 'landingHeight'> | null => {
    const onGround = ray.intersectPlane(ground, point)
    const groundDistance =
      onGround == null ? Infinity : ray.origin.distanceTo(point)
    picker.ray.copy(ray)
    const stands = ['stadium-structure', 'stadium-seats']
      .map(name => scene.getObjectByName(name))
      .filter((object): object is Object3D => object != null)
    const hit = picker.intersectObjects(stands, false)[0]
    if (hit != null && hit.distance < groundDistance)
      return {
        target: arcTarget(offsetTouchTarget(hit.point, touch)),
        landingHeight: hit.point.y + 0.25
      }
    return onGround == null
      ? null
      : { target: arcTarget(offsetTouchTarget(point, touch)) }
  }
  const aim = (
    event: ThreeEvent<PointerEvent>,
    initial: BallArcState
  ): void => {
    const active = arcDrag.current
    const relative = props.homeRunPlacement === true && active != null
    if (relative) {
      picker.setFromCamera(
        relativeLandingPointer(
          initial,
          active.startPointer,
          event.pointer,
          camera
        ),
        camera
      )
    }
    const landing = landingAt(
      relative ? picker.ray : event.ray,
      !relative && isTouch(event)
    )
    if (landing == null) return
    const next = {
      ...landing,
      target:
        props.homeRunPlacement === true
          ? homeRunLanding(landing.target)
          : landing.target,
      angle: initial.angle
    }
    if (props.homeRunPlacement === true) props.onLandingPreview?.(next.target)
    if (arcDrag.current != null) arcDrag.current.latest = next
    onArcChange?.(next)
    invalidate()
  }
  const arcDown = (event: ThreeEvent<PointerEvent>): void => {
    event.stopPropagation()
    if (
      !isPrimaryPress(event) ||
      arcDrag.current != null ||
      (props.interaction != null &&
        !props.interaction.gestures.includes('trajectory'))
    )
      return
    if (
      arcMode === 'aim' &&
      props.homeRunPlacement !== true &&
      landingAt(event.ray, isTouch(event)) == null
    )
      return
    const initial = arc ?? { target: { x: 0, z: -60 }, angle: 30 }
    if (arcMode === 'edit' && props.interaction == null) {
      const grip = trajectoryGrip(
        { ...initial, guideBearing: guideBearing(initial.target) },
        camera,
        size
      )
      point.copy(grip.position).project(camera)
      const dx = ((point.x - event.pointer.x) * size.width) / 2
      const dy = ((point.y - event.pointer.y) * size.height) / 2
      if (!inArcGrabArea(dx, dy)) return
    }
    arcDrag.current = {
      pointer: event.pointerId,
      kind: arcMode === 'aim' ? 'target' : 'angle',
      startY: (event.pointer.y * size.height) / 2,
      startPointer: { x: event.pointer.x, y: event.pointer.y },
      moved: false,
      turned: false,
      initial,
      latest: initial,
      generation: props.interaction?.generation ?? 0,
      capture: event.target as Element
    }
    props.onGestureActive?.(true)
    const capture = event.target as Element
    capture.setPointerCapture(event.pointerId)
    if (arcMode === 'aim' && props.homeRunPlacement !== true)
      aim(event, initial)
  }
  const arcMove = (event: ThreeEvent<PointerEvent>): void => {
    const active = arcDrag.current
    if (active?.pointer !== event.pointerId) return
    event.stopPropagation()
    active.moved ||=
      Math.hypot(
        ((event.pointer.x - active.startPointer.x) * size.width) / 2,
        ((event.pointer.y - active.startPointer.y) * size.height) / 2
      ) > TAP_SLOP_PX
    if (active.kind === 'target') aim(event, active.initial)
    else {
      const pixelsUp = (event.pointer.y * size.height) / 2 - active.startY
      active.turned ||= Math.abs(pixelsUp) > TAP_SLOP_PX
      const next = {
        ...active.initial,
        angle: dragLaunchAngle(active.initial.angle, pixelsUp)
      }
      active.latest = next
      arcFrames(next)
      invalidate()
    }
  }
  const arcUp = (event: ThreeEvent<PointerEvent>, cancel = false): void => {
    if (arcDrag.current?.pointer !== event.pointerId) return
    event.stopPropagation()
    arcFrames.flush()
    const active = arcDrag.current
    arcDrag.current = null
    props.onGestureActive?.(false)
    const capture = event.target as Element
    capture.releasePointerCapture(event.pointerId)
    if (cancel || (props.homeRunPlacement === true && !active.moved))
      onArcChange?.(active.initial)
    else if (active.generation === (props.interaction?.generation ?? 0)) {
      if (active.kind === 'target') {
        onArcFinish?.()
        props.onLandingAccepted?.(active.latest, active.generation)
      } else {
        // Only a vertical drag turns the angle: a tap, a pointer that
        // slipped sideways or a finger's wobble within the slop accepts the
        // angle it started at.
        const accepted = active.turned ? active.latest : active.initial
        if (!active.turned) onArcChange?.(active.initial)
        onArcFinish?.()
        props.onTrajectoryAccepted?.(
          accepted.angle,
          active.generation,
          active.turned
        )
      }
    }
  }
  return (
    <>
      <color attach="background" args={[p.sky]} />
      <hemisphereLight args={['#dce8ee', '#4c5140', 1.65]} />
      <directionalLight
        position={[-65, 95, 45]}
        intensity={2.7}
        castShadow
        shadow-mapSize={[1024, 1024]}
        shadow-camera-left={-125}
        shadow-camera-right={125}
        shadow-camera-top={125}
        shadow-camera-bottom={-125}
        shadow-camera-far={350}
        shadow-bias={-0.001}
      />
      <Ballpark
        textures={textures}
        scoreboard={props.scoreboard}
        teams={props.teams}
      />
      <PlayerShadows figures={figures} motion={motion} />
      <BallWarmup
        cloth={textures.cloth}
        onDrawn={() => {
          // After that frame's render, which follows its frame callbacks.
          setTimeout(() => {
            whenDrawn(gl.getContext(), () => {
              gl.domElement.setAttribute?.('data-field-drawn', 'true')
            })
          }, 0)
        }}
      />
      {props.presentation != null && (
        <PlayAnimation
          key={props.presentation.id}
          sequence={props.presentation}
          players={players}
          paused={props.presentationPaused === true}
          onContact={props.onPresentationContact}
          onComplete={(id, generation, stage) => {
            props.onPresentationDone?.(id, generation, stage)
          }}
        />
      )}

      {props.hintBatSide != null && <BatterBoxHint side={props.hintBatSide} />}
      {arc != null && (
        <BallArc
          key={props.interaction?.generation}
          arc={arc}
          editing={arcMode === 'edit'}
        />
      )}
      {props.tagBases?.map(base => (
        <DestinationMarker
          key={base}
          name={`tag-base-${base}`}
          position={[BASES[base].x, TERRAIN.players + 0.06, BASES[base].z]}
          radius={TAG_RADIUS}
          shape="diamond"
          dim
        />
      ))}
      {preview != null && (
        <MoveGuide
          draft={preview}
          live={drag}
          {...(props.tagBases == null
            ? {}
            : {
                shape: 'diamond' as const,
                markerAt: goal => tagBaseAt(goal, props.tagBases!) != null
              })}
        />
      )}
      <mesh
        ref={arcSurface}
        name={
          arcMode === 'off' ? 'interaction-surface' : 'arc-interaction-surface'
        }
        onPointerDown={arcMode === 'off' ? down : arcDown}
        onPointerMove={arcMode === 'off' ? move : arcMove}
        onPointerUp={
          arcMode === 'off'
            ? event => {
                up(event)
              }
            : arcUp
        }
        onPointerCancel={
          arcMode === 'off'
            ? event => {
                up(event, true)
              }
            : event => {
                arcUp(event, true)
              }
        }
        onLostPointerCapture={() => {
          if (arcDrag.current != null) {
            arcFrames.cancel()
            onArcChange?.(arcDrag.current.initial)
            arcDrag.current = null
            props.onGestureActive?.(false)
          }
          lostMove()
        }}
      >
        <planeGeometry />
        <meshBasicMaterial visible={false} />
      </mesh>
      {figures.map(({ player, key, leaving }) => (
        <Player
          key={key}
          figure={key}
          motion={motion}
          leaving={leaving}
          player={player}
          fabric={textures.cloth}
          onMovementComplete={props.onMovementComplete}
          activeMotionTime={props.activeMotionTime}
          paused={props.presentationPaused === true || leaving}
          selected={
            !leaving &&
            preview?.id === player.id &&
            eligible.some(item => item.id === player.id)
          }
        />
      ))}
    </>
  )
}

function BatterBoxHint({ side }: { side: 'L' | 'R' }): React.ReactElement {
  const material = useRef<MeshBasicMaterial>(null)
  const invalidate = useThree(state => state.invalidate)
  useFrame(({ clock }) => {
    if (material.current != null)
      material.current.opacity = 0.45 + Math.sin(clock.elapsedTime * 5) * 0.25
    invalidate()
  })
  return (
    <mesh
      name="switch-hitter-destination"
      position={[side === 'L' ? 4 : -4, TERRAIN.players + 0.1, 0]}
      rotation={[-Math.PI / 2, 0, 0]}
    >
      <ringGeometry args={[1.7, 2.3, 32]} />
      <meshBasicMaterial
        ref={material}
        color="#ffe38d"
        transparent
        depthWrite={false}
      />
    </mesh>
  )
}

/** The part of a browser's WebGL 2 context that fences the GPU. */
interface FenceGl {
  readonly SYNC_GPU_COMMANDS_COMPLETE: number
  readonly TIMEOUT_EXPIRED: number
  fenceSync: (condition: number, flags: number) => object | null
  flush: () => void
  clientWaitSync: (fence: object, flags: number, timeout: number) => number
  deleteSync: (fence: object) => void
}

/**
 * Calls `drawn` once the GPU has finished what the field asked of it so far:
 * its opening frames, with every shader compiled (`data-field-drawn`). A
 * browser's software GPU can take a second over them after the page shows the
 * field. Without GL fences (a WebGL 1 context, or a phone's, whose fenceSync
 * throws because expo-gl does not implement it) it calls at once.
 */
export function whenDrawn(context: unknown, drawn: () => void): void {
  const Gl2 = (
    globalThis as { WebGL2RenderingContext?: abstract new () => unknown }
  ).WebGL2RenderingContext
  if (Gl2 == null || !(context instanceof Gl2)) {
    drawn()
    return
  }
  const gl = context as FenceGl
  let fence: object | null = null
  try {
    fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)
  } catch {}
  if (fence == null) {
    drawn()
    return
  }
  gl.flush()
  const poll = (): void => {
    const status = gl.clientWaitSync(fence, 0, 0)
    if (status === gl.TIMEOUT_EXPIRED) {
      setTimeout(poll, 16)
      return
    }
    gl.deleteSync(fence)
    drawn()
  }
  poll()
}
