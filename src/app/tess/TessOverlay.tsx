import React, {
  createContext,
  type ReactElement,
  type ReactNode,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { View } from 'react-native'
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
  type WithTimingConfig
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { EASE_OUT } from '../components/presenceMotion'
import { useLeaving } from '../components/Reveal'
import { useMotionPreference } from '../components/useMotionPreference'
import { type Place, TessOverlayLayer } from './TessOverlayLayer'

/** A layer over the pane, as the viewer that opened it gives it. */
export interface TessLayer {
  /** The viewer's own: shown again under it, a layer changes in place. */
  key: string
  /** The layer, `open` until it closes: closing, it takes no touches. */
  draw: (open: boolean) => ReactElement
  /** How its owner takes it down. */
  close: () => void
  /**
   * Where in the window the control that opened it is now, or was last, for
   * the layer to grow from and shrink back to.
   */
  from: () => Place | undefined
}

/**
 * Where a full-size table or chart opens on a wide screen: over the content
 * pane only, so the Tess column to its right stays usable. Without a provider
 * (a narrow screen) the viewer is a full-screen modal instead.
 */
export interface TessOverlaySlot {
  /**
   * Puts a layer over the pane, or draws the one of its key anew. Another
   * open there is closed through its owner.
   */
  show: (layer: TessLayer) => void
  /** Takes the layer of this key down, if it is the one open. */
  hide: (key: string) => void
  /**
   * Closes the open layer through its owner, as its X would: a link in the
   * chat goes to a page the layer would otherwise hide.
   */
  dismiss: () => void
  /** Whether a layer is open over the pane, asked outside render. */
  isOpen: () => boolean
}

const SlotContext = createContext<TessOverlaySlot | null>(null)
const LayerContext = createContext<TessLayer | null>(null)

export function useTessOverlay(): TessOverlaySlot | null {
  return useContext(SlotContext)
}

/**
 * Holds the one open layer for the chat and the pane that shows it. Not
 * `active` (a narrow screen), it offers no place, and the viewer opens as a
 * modal instead; the provider stays in the tree so the pane under it is
 * never remounted when the window crosses the boundary.
 */
export function TessOverlayProvider({
  children,
  active = true
}: {
  children: ReactNode
  active?: boolean
}): React.ReactElement {
  const [layer, setLayer] = useState<TessLayer | null>(null)
  // The open layer, read by `hide` and `dismiss` outside render.
  const open = useRef<TessLayer | null>(null)
  const slot = useMemo<TessOverlaySlot>(
    () => ({
      show: shown => {
        const last = open.current
        open.current = shown
        setLayer(shown)
        if (last != null && last.key !== shown.key) last.close()
      },
      // Only the layer still open is taken down: a second viewer opened
      // before the first closed keeps its place.
      hide: key => {
        if (open.current?.key !== key) return
        open.current = null
        setLayer(null)
      },
      dismiss: () => {
        open.current?.close()
      },
      isOpen: () => open.current != null
    }),
    []
  )
  return (
    <SlotContext.Provider value={active ? slot : null}>
      <LayerContext.Provider value={active ? layer : null}>
        {children}
      </LayerContext.Provider>
    </SlotContext.Provider>
  )
}

const layerKey = (layer: TessLayer): string => layer.key

/**
 * Covers the content pane beside Tess while a layer is open. The layer grows
 * from the control that opened it, and one that closes is drawn until it has
 * shrunk back to it, under any that opens meanwhile.
 */
export function TessOverlayHost(): React.ReactElement {
  const layer = useContext(LayerContext)
  const listed = useMemo(() => (layer == null ? [] : [layer]), [layer])
  const { entries, gone } = useLeaving(listed, layerKey)
  return (
    <>
      {entries.map(({ key, item, shown }) => (
        <TessOverlayLayer key={key} open={shown}>
          {pane => (
            <MovingLayer
              layer={item}
              open={shown}
              pane={pane}
              onGone={() => {
                gone(key)
              }}
            />
          )}
        </TessOverlayLayer>
      ))}
    </>
  )
}

// It grows and shrinks, or with Reduce Motion on fades where it stands.
// `useMotionPreference` chose, so Reanimated's own reading of the setting
// must not skip it.
const move = (duration: number): WithTimingConfig => ({
  duration,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
})
const GROW = move(220)
const SHRINK = move(160)
const FADE_ON = move(160)
const FADE_OFF = move(120)

/**
 * One layer on its way between its control and the pane, which clips the
 * page: the page inside stands at the pane's own size all along, so it is
 * laid out once. Opened again, or closed, on its way, it turns from where it
 * is.
 */
function MovingLayer({
  layer,
  open,
  pane,
  onGone
}: {
  layer: TessLayer
  open: boolean
  pane: Place
  onGone: () => void
}): React.ReactElement {
  const reduced = useMotionPreference(true)
  /** The control's place within the pane; none where it only fades. */
  const control = (): Place | null => {
    const at = reduced ? undefined : layer.from()
    return at == null ? null : { ...at, x: at.x - pane.x, y: at.y - pane.y }
  }
  const [opening] = useState(control)
  // The frame it moves from, and to: none stands for the pane as it is now.
  const start = useSharedValue<Place | null>(opening)
  const end = useSharedValue<Place | null>(null)
  const done = useSharedValue(0)
  const opacity = useSharedValue(0)
  const ended = useRef(onGone)
  ended.current = onGone
  const gone = useCallback(() => {
    ended.current()
  }, [])
  const { width, height } = pane
  useLayoutEffect(() => {
    const whole = { x: 0, y: 0, width, height }
    const now = between(start.value ?? whole, end.value ?? whole, done.value)
    const to = open ? null : control()
    start.value = reduced ? null : now
    end.value = to
    done.value = 0
    const motion = reduced ? (open ? FADE_ON : FADE_OFF) : open ? GROW : SHRINK
    done.value = withTiming(1, motion)
    opacity.value = withTiming(open ? 1 : 0, motion, finished => {
      if (finished === true && !open) scheduleOnRN(gone)
    })
    // Only opening or closing moves it: a pane that changes size, or the
    // setting, takes effect where it stands.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])
  const moving = useAnimatedStyle(() => {
    const whole = { x: 0, y: 0, width, height }
    const at = between(start.value ?? whole, end.value ?? whole, done.value)
    return {
      left: at.x,
      top: at.y,
      width: at.width,
      height: at.height,
      opacity: opacity.value
    }
  }, [width, height])
  return (
    <Animated.View
      testID="Tess overlay frame"
      aria-hidden={!open}
      style={[FRAME, { pointerEvents: open ? 'auto' : 'none' }, moving]}
    >
      <View style={{ width, height }}>{layer.draw(open)}</View>
    </Animated.View>
  )
}

/** The frame part of the way, 0 to 1, from one to another. */
function between(from: Place, to: Place, part: number): Place {
  'worklet'
  return {
    x: from.x + (to.x - from.x) * part,
    y: from.y + (to.y - from.y) * part,
    width: from.width + (to.width - from.width) * part,
    height: from.height + (to.height - from.height) * part
  }
}

const FRAME = { position: 'absolute', overflow: 'hidden' } as const
