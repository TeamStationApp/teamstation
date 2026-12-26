import { Canvas } from '@react-three/fiber'
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Pressable, Text, View } from 'react-native'

import { useBreakpoint } from '../components'
import { useMotionPreference } from '../components/useMotionPreference'
import { useTheme } from '../theme/ThemeContext'
import { fieldActivity } from './fieldActivity'
import { syncFieldNameplates } from './fieldNameplates'
import { fieldPixelRatioRange } from './fieldResolution'
import { FieldScene } from './FieldScene'
import type { FieldCanvasProps } from './fieldTypes'
import type { NameplatePlacement } from './playerPresentation'
import { watchFieldContext } from './watchFieldContext'

/**
 * How long a replacement renderer must keep its WebGL context before a later
 * loss counts as a new one rather than the same failure again.
 */
export const FIELD_RESTART_SETTLE_MS = 10_000

/** R3F's async renderer setup does not always reach a React error boundary. */
function supportsWebGL(): boolean {
  try {
    const canvas = document.createElement('canvas')
    const gl = canvas.getContext('webgl2')
    if (gl == null) return false
    gl.getExtension('WEBGL_lose_context')?.loseContext()
    return true
  } catch {
    return false
  }
}
function Unavailable({ retry }: { retry: () => void }): React.ReactElement {
  const theme = useTheme()
  return (
    <View
      style={{
        flex: 1,
        alignItems: 'center',
        justifyContent: 'center',
        padding: 32,
        gap: 12
      }}
    >
      <Text
        style={{
          color: theme.primaryTextColor,
          fontSize: 20,
          fontWeight: '700'
        }}
      >
        This browser cannot start 3D
      </Text>
      <Text
        style={{
          color: theme.primaryTextColor,
          textAlign: 'center',
          maxWidth: 360
        }}
      >
        Open this preview in Safari or Chrome with WebGL enabled to explore the
        field.
      </Text>
      <Pressable
        accessibilityRole="button"
        onPress={retry}
        style={{
          padding: 14,
          borderRadius: 8,
          backgroundColor: theme.primaryButtonColor
        }}
      >
        <Text style={{ color: theme.buttonTextColor }}>Try again</Text>
      </Pressable>
    </View>
  )
}
class RenderBoundary extends React.Component<
  { children: React.ReactNode; onFailure?: () => void },
  { failed: boolean }
> {
  state = { failed: false }
  componentDidCatch(): void {
    this.props.onFailure?.()
  }

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true }
  }

  render(): React.ReactNode {
    if (this.state.failed)
      return (
        <Unavailable
          retry={() => {
            this.setState({ failed: false })
          }}
        />
      )
    return this.props.children
  }
}
export function FieldCanvas(props: FieldCanvasProps): React.ReactElement {
  const phone = useBreakpoint() === 'phone'
  const reducedMotion = useMotionPreference(true)
  // Retain the event host across asynchronous renderer startup and route exit.
  const [eventHost, setEventHost] = useState<HTMLDivElement | null>(null)
  const [mobileInput] = useState(
    () =>
      typeof navigator !== 'undefined' &&
      navigator.maxTouchPoints > 0 &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(pointer: coarse)').matches
  )
  const [available, setAvailable] = useState(supportsWebGL)
  const [hidden, setHidden] = useState(() => document.hidden)
  useEffect(() => {
    const change = (): void => {
      setHidden(document.hidden)
    }
    document.addEventListener('visibilitychange', change)
    return () => {
      document.removeEventListener('visibilitychange', change)
    }
  }, [])
  const { presentation, onPresentationDone } = props
  const recover = useCallback((): void => {
    const sequence = presentation
    if (sequence != null)
      onPresentationDone?.(sequence.id, sequence.generation, sequence.stage)
  }, [presentation, onPresentationDone])
  useEffect(() => {
    if (!available) recover()
  }, [available, recover])

  const labelHost = useRef<HTMLDivElement>(null)
  const onNameplates = useCallback((plates: NameplatePlacement[]) => {
    if (labelHost.current != null)
      syncFieldNameplates(labelHost.current, plates)
  }, [])
  const cancelGesture = useRef<(() => void) | null>(null)
  const registerInterruption = useCallback((cancel: (() => void) | null) => {
    cancelGesture.current = cancel
  }, [])
  const [generation, setGeneration] = useState(0)
  const stopWatching = useRef<() => void>(undefined)
  const restarted = useRef(false)
  useEffect(() => () => stopWatching.current?.(), [])
  const retry = (): void => {
    stopWatching.current?.()
    restarted.current = false
    setAvailable(supportsWebGL())
    setGeneration(value => value + 1)
  }
  if (!available) return <Unavailable retry={retry} />
  const activity = fieldActivity(props.presentation, props.players)
  return (
    <div
      onPointerCancelCapture={() => {
        cancelGesture.current?.()
      }}
      onLostPointerCaptureCapture={() => {
        cancelGesture.current?.()
      }}
      data-presentation={activity.presentation}
      data-presentation-id={activity.id}
      data-moving={activity.moving}
      role="img"
      aria-label="Baseball field"
      ref={node => {
        if (node != null) setEventHost(node)
      }}
      style={{
        position: 'relative',
        width: '100%',
        height: '100%',
        userSelect: 'none',
        WebkitUserSelect: 'none',
        WebkitTouchCallout: 'none'
      }}
    >
      <RenderBoundary key={generation} onFailure={recover}>
        {eventHost != null && (
          <Canvas
            eventSource={eventHost}
            frameloop="demand"
            // It measures its box on a scroll too, unless told not to, and
            // draws the scene again when the box has moved. Only its size
            // matters here, and the scorer moves with Safari's toolbar.
            resize={{ scroll: false }}
            shadows={
              mobileInput && props.basicTouchShadows === true ? 'basic' : true
            }
            dpr={fieldPixelRatioRange(phone)}
            camera={{ position: [0, 100, 114], fov: 43 }}
            gl={{
              antialias: true,
              alpha: false,
              powerPreference: 'high-performance'
            }}
            onCreated={({ gl, invalidate }) => {
              stopWatching.current?.()
              // A replacement renderer that keeps its context this long has
              // recovered, so a later, separate loss may restart it again. A
              // loss before then is a crash loop and shows the fallback. A
              // loss the browser restores starts the wait over, since the
              // renderer is still the replacement and has not restarted.
              let settling: number | undefined
              const settle = (): void => {
                window.clearTimeout(settling)
                settling = undefined
              }
              const arm = (): void => {
                settle()
                if (!restarted.current) return
                settling = window.setTimeout(() => {
                  settling = undefined
                  restarted.current = false
                }, FIELD_RESTART_SETTLE_MS)
              }
              arm()
              const stop = watchFieldContext(
                gl.domElement,
                () => {
                  settle()
                  cancelGesture.current?.()
                },
                () => {
                  arm()
                  invalidate()
                },
                () => {
                  stopWatching.current?.()
                  if (restarted.current || !supportsWebGL()) setAvailable(false)
                  else {
                    restarted.current = true
                    setGeneration(value => value + 1)
                  }
                }
              )
              stopWatching.current = () => {
                settle()
                stop()
              }
            }}
            style={{
              touchAction: 'none',
              width: '100%',
              height: '100%',
              cursor: 'grab'
            }}
            fallback={<Unavailable retry={retry} />}
          >
            <FieldScene
              {...props}
              activeMotionTime
              reducedMotion={reducedMotion}
              onNameplates={onNameplates}
              presentationPaused={props.presentationPaused === true || hidden}
              registerInterruption={registerInterruption}
              touchPlacement={props.touchPlacement === true || mobileInput}
            />
          </Canvas>
        )}
        <div
          ref={labelHost}
          style={{
            position: 'absolute',
            inset: 0,
            overflow: 'hidden',
            pointerEvents: 'none'
          }}
        />
      </RenderBoundary>
    </div>
  )
}
