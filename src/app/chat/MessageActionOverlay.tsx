import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState
} from 'react'
import {
  Keyboard,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
  type ViewStyle
} from 'react-native'
import Animated, {
  cancelAnimation,
  LayoutAnimationConfig,
  ReduceMotion,
  type SharedValue,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { FOLLOWS_SYSTEM_TRANSPARENCY } from '../components/followsTransparency'
import { GlassView } from '../components/GlassView'
import { useBackOverride } from '../components/headerSlot'
import { EASE_OUT, FADE_OUT } from '../components/presenceMotion'
import { Reveal } from '../components/Reveal'
import { ScrollThumb } from '../components/ScrollThumb'
import { useMotionPreference } from '../components/useMotionPreference'
import { useHardwareBack } from '../hooks/useHardwareBack'
import { lstrings } from '../locales/strings'
import { useInsets } from '../platform/safeArea'
import { useTheme } from '../theme/ThemeContext'
import type { ChatBounds } from './chatInteractionModel'
import { captureMessageBounds, type MessageSource } from './chatMessageSource'
import { ChatOverlayPortal } from './ChatOverlayHost'
import { spotlightLayout } from './chatSpotlightModel'
import { watchReducedTransparency } from './chatTransparency'
import { bindPopupKeys, watchVisualViewport } from './chatWebInteractions'

/** The actions panel's border, on each edge: its box counts it twice. */
const PANEL_BORDER = 1
// The entrance, and its fade under Reduce Motion.
const ENTRANCE_MS = 200
const REDUCED_ENTRANCE_MS = 80

// `useMotionPreference` chose the motion, so Reanimated's own reading of the
// Reduce Motion setting must not skip it as well.
/** A box easing to a new top or height. */
const SIZE = {
  duration: 200,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}
/** A box fading in as it grows from nothing. */
const SHOW = {
  duration: 160,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}
/** A box fading out as it shrinks to nothing, quicker, as `FADE_OUT` does. */
const HIDE = {
  duration: 120,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}

export interface MessageActionOverlayProps {
  children: React.ReactNode
  selected: React.ReactNode
  reactions?: React.ReactNode
  source?: MessageSource
  mine: boolean
  label: string
  closing: boolean
  focusHandoff?: boolean
  onClose: () => void
  onClosed: () => void
}

/** Message-only motion leaves ordinary menus and pinned lists unchanged. */
export function MessageActionOverlay(
  props: MessageActionOverlayProps
): React.ReactElement {
  // Back is the menu's while it is open, the header's and Android's back
  // gesture's too: the conversation is not dragged off or popped beneath it.
  // Taken here, in the screen's tree: the portal draws elsewhere.
  const latest = useRef(props)
  latest.current = props
  useBackOverride(true, () => {
    if (!latest.current.closing) latest.current.onClose()
  })
  return (
    <ChatOverlayPortal modal={!(props.closing && props.focusHandoff === true)}>
      {/* Removed without its own exit (the menu dropped by a permission
          change or an inactive pane), it goes at once: no box or action row
          inside fades on its own over the chat. Its own swaps still fade. */}
      <LayoutAnimationConfig skipExiting>
        <SpotlightFrame {...props} />
      </LayoutAnimationConfig>
    </ChatOverlayPortal>
  )
}

/** One of the spotlight's boxes: where it stands, and how it comes and goes. */
interface SpotlightBox {
  /** Mounted: on show, or going with its last content. */
  drawn: boolean
  /** Its top and height as Reanimated draws them, for its outer view. */
  animated: ReturnType<typeof useAnimatedStyle<{ top: number; height: number }>>
  /**
   * Its top and height as React draws them, after `animated`: a scroll view
   * inside it reads the height too.
   */
  plain: { top: number; height: number }
  /** The top it stands at once any ease has ended, held or not. */
  top: number
  /** Its height as drawn, frame by frame, for a scroll view inside it. */
  height: SharedValue<number>
  /** Its own fade as it comes and goes, which its layer multiplies in. */
  presence: SharedValue<number>
}

/**
 * A spotlight box's top and height. Until the entrance has finished, while
 * it closes and with Reduce Motion on (`easing` off), they are plain style
 * numbers, drawn in the render that sets them; after, they ease on the UI
 * thread, and React's own numbers stay where the easing began, so a render
 * never draws a box at its end before Reanimated moves it there. Turned off
 * while easing, it stays drawn as it last was while its height eases to 0
 * and it fades out, then unmounts; turned on again, it grows from nothing as
 * it fades in.
 *
 * With Reduce Motion on once the entrance has finished, `fade` is given: the
 * spotlight holds the box at the top and height it is drawn at while `fade`
 * is true, and it fades out there; then it is given its new ones with
 * `fade` false, and fades in. A box not drawn meanwhile waits at nothing.
 * Before that, it has no layout transition: what is measured during the
 * entrance, on a phone as on the web, is drawn in place.
 *
 * With `holding` (the spotlight closing after its entrance), it stays as it
 * is drawn: what it is given is ignored, an ease already running ends where
 * it was going, and a cross-fade's fade stops where it has got to, so the
 * exit never jumps a box to a new size or brings back one fading out.
 */
function useSpotlightBox(
  shownNow: boolean,
  topNow: number,
  heightNow: number,
  easingNow: boolean,
  fade?: boolean,
  holding = false
): SpotlightBox {
  // Held, it keeps what it was last given, and eases as it did.
  const given = useRef({ shown: shownNow, top: topNow, height: heightNow })
  if (!holding)
    given.current = { shown: shownNow, top: topNow, height: heightNow }
  const { shown, top, height } = given.current
  const easing = easingNow || holding
  // Gone: off, and no longer drawn.
  const [out, setOut] = useState(!shown)
  if (shown && out) setOut(false)
  if (!shown && !out && !easing) setOut(true)
  const drawn = shown || (!out && easing)
  // Where it last stood on show: it leaves from there.
  const kept = useRef(top)
  if (shown) kept.current = top
  const goalTop = kept.current
  const goalHeight = shown ? height : 0
  // Drawn at the last commit: one drawn now that was not comes.
  const committed = useRef(shown)
  const coming = drawn && !committed.current && easing
  const rendered = useRef({ top: goalTop, height: goalHeight })
  if (!easing) rendered.current = { top: goalTop, height: goalHeight }
  else if (coming) rendered.current = { top: goalTop, height: 0 }
  const plain = rendered.current
  const topValue = useSharedValue(plain.top)
  const heightValue = useSharedValue(plain.height)
  const presence = useSharedValue(1)
  const goal = useRef({ top: goalTop, height: goalHeight, shown })
  const leaving = !shown
  // Held for a cross-fade at the last commit: easing again, it fades back.
  const held = useRef(false)
  useLayoutEffect(() => {
    committed.current = drawn
    const wasHeld = held.current
    held.current = fade !== undefined
    if (!drawn) {
      if (fade !== undefined) presence.value = 0
      return
    }
    const was = goal.current
    goal.current = { top: goalTop, height: goalHeight, shown }
    if (!easing) {
      topValue.value = goalTop
      heightValue.value = goalHeight
      presence.value =
        fade === undefined ? 1 : withTiming(fade ? 0 : 1, fade ? HIDE : SHOW)
      return
    }
    if (wasHeld && holding) cancelAnimation(presence)
    else if (wasHeld && shown && !coming) presence.value = withTiming(1, SHOW)
    if (coming) {
      topValue.value = goalTop
      heightValue.value = 0
      presence.value = 0
    } else if (goalTop !== was.top) topValue.value = withTiming(goalTop, SIZE)
    if (coming || goalHeight !== was.height)
      heightValue.value = withTiming(goalHeight, SIZE, done => {
        if (done === true && leaving) scheduleOnRN(setOut, true)
      })
    else if (leaving && was.shown) setOut(true)
    if (coming || shown !== was.shown)
      presence.value = withTiming(shown ? 1 : 0, shown ? SHOW : HIDE)
  }, [
    drawn,
    easing,
    coming,
    shown,
    leaving,
    goalTop,
    goalHeight,
    fade,
    holding,
    topValue,
    heightValue,
    presence
  ])
  const animated = useAnimatedStyle(() => ({
    top: topValue.value,
    height: heightValue.value
  }))
  return {
    drawn,
    animated,
    plain,
    top: goalTop,
    height: heightValue,
    presence
  }
}

/** What the spotlight draws: where its boxes stand, and whether the strip is. */
interface Arrangement {
  layout: ReturnType<typeof spotlightLayout>
  strip: boolean
}

/**
 * Which boxes a new arrangement changes, on screen: one that comes, goes,
 * moves, or changes its length or width. The boxes' frame moving moves them.
 */
function changedBoxes(
  was: Arrangement,
  now: Arrangement
): { strip: boolean; preview: boolean; panel: boolean } {
  const a = was.layout
  const b = now.layout
  const near = (x: number, y: number): boolean => Math.abs(x - y) < 0.5
  const across = !near(a.left, b.left) || !near(a.width, b.width)
  const changed = (
    wasShown: boolean,
    nowShown: boolean,
    wasTop: number,
    nowTop: number,
    wasHeight: number,
    nowHeight: number
  ): boolean =>
    wasShown !== nowShown ||
    (nowShown &&
      (across || !near(wasTop, nowTop) || !near(wasHeight, nowHeight)))
  return {
    strip: changed(
      was.strip,
      now.strip,
      a.top,
      b.top,
      a.reactions,
      b.reactions
    ),
    preview: changed(
      a.preview > 0,
      b.preview > 0,
      a.top + a.previewTop,
      b.top + b.previewTop,
      a.preview,
      b.preview
    ),
    panel:
      a.compact !== b.compact ||
      changed(
        a.panel > 0,
        b.panel > 0,
        a.top + a.panelTop,
        b.top + b.panelTop,
        a.panel,
        b.panel
      )
  }
}

function SpotlightFrame(props: MessageActionOverlayProps): React.ReactElement {
  const theme = useTheme()
  const handoff = props.closing && props.focusHandoff === true
  const window = useWindowDimensions()
  const insets = useInsets()
  const reduced = useMotionPreference()
  const [opaque, setOpaque] = useState(FOLLOWS_SYSTEM_TRANSPARENCY)
  const frameRef = useRef<React.ComponentRef<typeof View>>(null)
  const panelRef = useRef<React.ComponentRef<typeof View>>(null)
  const panelScroll = useRef<React.ComponentRef<typeof ScrollView>>(null)
  const [frame, setFrame] = useState<ChatBounds>()
  const [keyboardTop, setKeyboardTop] = useState<number | undefined>(
    () => Keyboard.metrics?.()?.screenY
  )
  const [visual, setVisual] = useState<{
    bottom: number
    keyboardOpen: boolean
  }>()
  const [preview, setPreview] = useState(
    props.source?.bounds.height ?? theme.rem(8)
  )
  const [panel, setPanel] = useState(theme.rem(12))
  // The box the panel's whole content needs, borders included. A `Reveal` in
  // the panel changes it on every frame it eases, so it is kept out of React's
  // state: a render follows only when the panel starts or stops overflowing.
  const panelContent = useRef(0)
  const panelContentValue = useSharedValue(0)
  const panelRoom = useRef(0)
  const [, setOverflowFlips] = useState(0)
  // The entrance has finished (`settled` ends it while closing).
  const [entered, setEntered] = useState(false)
  const [reactions, setReactions] = useState(
    props.reactions == null ? 0 : theme.rem(3)
  )
  const [returnSource, setReturnSource] = useState(props.source?.bounds)
  // One fade for the whole spotlight, open and close. Each faded layer keeps
  // one frame for the whole spotlight, at its outer box's origin, and the
  // moving offsets are shared values, not style numbers.
  const progress = useSharedValue(0)
  const sourceX = useSharedValue(0)
  const sourceY = useSharedValue(0)
  const lift = useSharedValue(0)
  // The reactions last given: the strip leaves with them.
  const keptReactions = useRef(props.reactions)
  if (props.reactions != null) keptReactions.current = props.reactions
  const latest = useRef(props)
  latest.current = { ...props, onClosed: props.onClosed }
  const active = useRef(true)
  const epoch = useRef(0)
  const measuring = useRef<(() => void) | undefined>(undefined)
  const measure = useCallback(() => {
    measuring.current?.()
    measuring.current = captureMessageBounds(
      frameRef.current,
      () => active.current,
      bounds => {
        setFrame(
          bounds ?? { x: 0, y: 0, width: window.width, height: window.height }
        )
      }
    )
  }, [window.width, window.height])
  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
      epoch.current += 1
      measuring.current?.()
      cancelAnimation(progress)
    }
  }, [progress])
  useEffect(measure, [measure])
  useEffect(() => watchReducedTransparency(setOpaque), [])
  useEffect(() => watchVisualViewport(setVisual), [])
  useEffect(() => {
    const shown = Keyboard.addListener(
      Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow',
      event => {
        setKeyboardTop(event.endCoordinates.screenY)
        measure()
      }
    )
    const hidden = Keyboard.addListener(
      Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide',
      () => {
        setKeyboardTop(undefined)
        measure()
      }
    )
    return () => {
      shown.remove()
      hidden.remove()
    }
  }, [measure])
  const back = useCallback(() => {
    if (!latest.current.closing) latest.current.onClose()
    return true
  }, [])
  useHardwareBack(true, back)
  const ready = frame != null
  useEffect(() => {
    if (!ready) return
    const version = ++epoch.current
    let cancelSource: (() => void) | undefined
    let measuring: ReturnType<typeof setTimeout> | undefined
    const current = (): boolean => active.current && version === epoch.current
    const done = (finished: boolean): void => {
      if (!finished || !current()) return
      if (props.closing) latest.current.onClosed()
      // Under Reduce Motion the fade ends before the content measured during
      // a full entrance has arrived: what arrives until then is drawn in
      // place, as it is under the full entrance, not cross-faded.
      else if (reduced)
        measuring = setTimeout(() => {
          if (current()) setEntered(true)
        }, ENTRANCE_MS - REDUCED_ENTRANCE_MS)
      else setEntered(true)
    }
    const animate = (): void => {
      if (!current()) return
      // The exit is shorter than the entrance.
      const duration = props.closing
        ? reduced
          ? 60
          : 160
        : reduced
          ? REDUCED_ENTRANCE_MS
          : ENTRANCE_MS
      progress.value = withTiming(
        props.closing ? 0 : 1,
        { duration, easing: EASE_OUT, reduceMotion: ReduceMotion.Never },
        finished => {
          scheduleOnRN(done, finished === true)
        }
      )
    }
    if (props.closing && props.source != null) {
      cancelSource = props.source.measure(bounds => {
        if (!active.current || version !== epoch.current) return
        setReturnSource(bounds)
        animate()
      })
    } else {
      if (props.closing) setReturnSource(undefined)
      animate()
    }
    return () => {
      epoch.current += 1
      cancelSource?.()
      clearTimeout(measuring)
      cancelAnimation(progress)
    }
  }, [ready, props.closing, props.source, reduced, progress])
  const surface = frame ?? {
    x: 0,
    y: 0,
    width: window.width,
    height: window.height
  }
  const band = {
    frame: surface,
    safe: {
      top: Math.max(0, insets.top - surface.y),
      left: Math.max(0, insets.left - surface.x),
      right: Math.max(
        0,
        surface.x + surface.width - window.width + insets.right
      ),
      bottom: Math.max(
        0,
        surface.y + surface.height - window.height + insets.bottom
      )
    },
    keyboardTop: visual?.keyboardOpen === true ? visual.bottom : keyboardTop,
    preview,
    panel,
    reactions: props.reactions == null ? 0 : reactions,
    gap: theme.rem(0.5),
    maxWidth: theme.rem(28),
    minimumPanel: Math.max(44, theme.rem(3) * window.fontScale)
  }
  // Leaving, the boxes stay where the exit started: a keyboard or a measure
  // that changes under the fading spotlight moves none of them. The source is
  // not held: the bubble is measured again, and the exit goes to where it is.
  const held = useRef<typeof band | undefined>(undefined)
  if (!props.closing) held.current = undefined
  else held.current ??= band
  const source = props.closing ? returnSource : props.source?.bounds
  const next: Arrangement = (() => {
    const placed = spotlightLayout({
      ...(held.current ?? band),
      source: source ?? props.source?.bounds,
      mine: props.mine
    })
    return { layout: placed, strip: !placed.compact && props.reactions != null }
  })()
  const settled = entered && !props.closing
  // With Reduce Motion on, once the entrance has finished, a box that moves,
  // changes length, comes or goes fades out where it stands, and only then is
  // drawn where it goes, where it fades in. The spotlight is drawn as it was
  // until those boxes have faded out; the rest stand still. A layout
  // transition, or a box's own exit, would draw it in its new place first:
  // with its parent once that moves.
  const crossFading = settled && reduced
  const arranged = useRef(next)
  const latestNext = useRef(next)
  latestNext.current = next
  // Closing after a Reduce Motion entrance, the spotlight stays as it is
  // drawn: a cross-fade under way never takes its new arrangement.
  const frozen = reduced && entered && props.closing
  if (!crossFading && !frozen) arranged.current = next
  const { layout, strip: stripShown } = arranged.current
  const fades = crossFading ? changedBoxes(arranged.current, next) : undefined
  const fadingOut =
    fades != null && (fades.strip || fades.preview || fades.panel)
  const fadeClock = useSharedValue(0)
  const [, setArrangements] = useState(0)
  const arrange = useCallback(() => {
    if (!active.current || latest.current.closing) return
    arranged.current = latestNext.current
    setArrangements(count => count + 1)
  }, [])
  // A box that starts to fade later restarts the wait, so that every box
  // fading has faded out when the spotlight takes its new arrangement.
  const fadeKey =
    fades == null ? '' : `${fades.strip}${fades.preview}${fades.panel}`
  useLayoutEffect(() => {
    if (!fadingOut) return
    fadeClock.value = 0
    fadeClock.value = withTiming(1, HIDE, done => {
      if (done === true) scheduleOnRN(arrange)
    })
    return () => {
      cancelAnimation(fadeClock)
    }
  }, [fadingOut, fadeKey, fadeClock, arrange])
  const controlsVisible = layout.panel > 0
  // Actions the panel cannot show at once scroll; say so once they are there.
  // Android keeps a bar of the app's own drawn (`ScrollThumb`): its system
  // bar takes the phone's theme, not the app's. iOS flashes its own.
  panelRoom.current = layout.panel
  const overflowing =
    controlsVisible && panelContent.current > layout.panel + 0.5
  useEffect(() => {
    if (settled && overflowing) panelScroll.current?.flashScrollIndicators()
  }, [settled, overflowing])
  useEffect(
    () =>
      bindPopupKeys(
        panelRef.current,
        () => {
          if (!latest.current.closing) latest.current.onClose()
        },
        !handoff
      ),
    [handoff, layout.compact, controlsVisible]
  )
  // Once the entrance has finished, a change of the band or of what the boxes
  // hold eases them to their new lengths.
  const easing = settled && !reduced
  // Closing after that, each box stays as it is drawn while the spotlight
  // fades: a Cancel just after Delete never cuts the panel's shrink short,
  // and under Reduce Motion a box part-way through a cross-fade stays where
  // its fade has got to.
  const holding = entered && props.closing
  const strip = useSpotlightBox(
    stripShown,
    0,
    layout.reactions,
    easing,
    fades?.strip,
    holding
  )
  const previewBox = useSpotlightBox(
    layout.preview > 0,
    layout.previewTop,
    layout.preview,
    easing,
    fades?.preview,
    holding
  )
  const panelBox = useSpotlightBox(
    controlsVisible,
    layout.panelTop,
    layout.panel,
    easing,
    fades?.panel,
    holding
  )
  // The boxes' frame draws nothing: it moves only once they have faded out.
  const controls = useSpotlightBox(
    true,
    layout.top,
    layout.panelTop + layout.panel,
    easing,
    fades == null ? undefined : false,
    holding
  )
  const moving = !reduced && source != null && layout.animateSource
  const offsetX = moving ? layout.sourceX : 0
  // Held, the preview is drawn at the tops it stood at when the exit began,
  // not the new layout's: it slides from there to where the bubble is now.
  const offsetY = !moving
    ? 0
    : holding
      ? source.y - surface.y - controls.top - previewBox.top
      : layout.sourceY
  const panelLift = reduced || layout.compact ? 0 : theme.rem(0.5)
  // Before the entrance, which starts in an effect.
  useLayoutEffect(() => {
    sourceX.value = offsetX
    sourceY.value = offsetY
    lift.value = panelLift
  }, [offsetX, offsetY, panelLift, sourceX, sourceY, lift])
  // A box drawn while it leaves (under Reduce Motion, from the moment the
  // next arrangement drops it) is hidden from assistive technology and takes
  // no touches: the strip's kept reactions would otherwise post one in place
  // of the confirmation. One that fades out to move takes no touches either,
  // but stays exposed: it may hold the focus, as the panel holds Cancel.
  const leaving = {
    strip: !stripShown || !next.strip,
    preview: !(layout.preview > 0) || !(next.layout.preview > 0),
    panel: !controlsVisible || !(next.layout.panel > 0)
  }
  const touchable = {
    strip: !leaving.strip && fades?.strip !== true,
    preview: !leaving.preview && fades?.preview !== true,
    panel: !leaving.panel && fades?.panel !== true
  }
  // The strip's last height on show: its scroll view keeps it while it goes.
  const stripHeight = useRef(layout.reactions)
  if (stripShown) stripHeight.current = layout.reactions
  const stripPresence = strip.presence
  const previewPresence = previewBox.presence
  const panelPresence = panelBox.presence
  const panelHeight = panelBox.height
  const previewHeight = previewBox.height
  const backdropStyle = useAnimatedStyle(() => ({ opacity: progress.value }))
  const stripLayer = useAnimatedStyle(() => ({
    opacity: progress.value * stripPresence.value
  }))
  const previewLayer = useAnimatedStyle(() => ({
    opacity: progress.value * previewPresence.value,
    transform: [
      { translateX: sourceX.value * (1 - progress.value) },
      { translateY: sourceY.value * (1 - progress.value) }
    ]
  }))
  const panelLayer = useAnimatedStyle(() => ({
    opacity: progress.value * panelPresence.value,
    transform: [{ translateY: lift.value * (1 - progress.value) }]
  }))
  const panelOffset = useSharedValue(0)
  const onPanelScroll = useAnimatedScrollHandler(event => {
    panelOffset.value = event.contentOffset.y
  })
  const panelScrollStyle = useAnimatedStyle(() => ({
    height: panelHeight.value
  }))
  const previewScrollStyle = useAnimatedStyle(() => ({
    maxHeight: previewHeight.value
  }))
  // With Reduce Motion on during the entrance, a box that goes fades out
  // where it stood; after it, the spotlight fades it before it goes.
  const exiting = reduced && !props.closing && !settled ? FADE_OUT : undefined
  const previewWidth = Math.min(source?.width ?? layout.width, layout.width)
  // A constant frame: as tall as the window, as wide as its content.
  const layer = (width: number): ViewStyle => ({
    position: 'absolute',
    left: 0,
    top: 0,
    width,
    height: window.height
  })
  return (
    <View
      ref={frameRef}
      testID="chat-message-spotlight"
      onLayout={measure}
      // The animated layers reach below their content; nothing passes the frame.
      style={[
        StyleSheet.absoluteFill,
        { zIndex: 100, elevation: 30, overflow: 'hidden' }
      ]}
      pointerEvents={props.closing ? 'none' : 'auto'}
      accessibilityViewIsModal={!handoff}
      accessibilityElementsHidden={handoff}
      importantForAccessibility={handoff ? 'no-hide-descendants' : 'auto'}
      aria-hidden={handoff}
      onAccessibilityEscape={() => {
        latest.current.onClose()
      }}
    >
      <Animated.View style={[StyleSheet.absoluteFill, backdropStyle]}>
        <GlassView
          androidBlur
          backdropBlur
          opaque={opaque}
          style={StyleSheet.absoluteFill}
        />
      </Animated.View>
      <Pressable
        style={StyleSheet.absoluteFill}
        onPress={props.onClose}
        accessibilityRole="button"
        accessibilityLabel={lstrings.chat_cancel}
      />
      <Animated.View
        ref={panelRef}
        testID="chat-message-spotlight-controls"
        accessibilityLabel={props.label}
        // Touch the backdrop through the space the controls leave empty, such
        // as beside a long message, which otherwise left nowhere to close.
        pointerEvents="box-none"
        style={[
          { position: 'absolute', left: layout.left, width: layout.width },
          // React's numbers win in its own render; Reanimated's in its frames.
          controls.animated,
          controls.plain
        ]}
      >
        {strip.drawn && (
          <Animated.View
            testID="chat-message-spotlight-reactions"
            exiting={exiting}
            pointerEvents={touchable.strip ? 'auto' : 'none'}
            aria-hidden={leaving.strip}
            style={[{ overflow: 'hidden' }, strip.animated, strip.plain]}
          >
            <Animated.View
              pointerEvents="box-none"
              style={[layer(layout.width), stripLayer]}
            >
              <ScrollView
                horizontal
                keyboardShouldPersistTaps="handled"
                // A ScrollView grows by default, and its layer is window tall.
                style={{ height: stripHeight.current, flexGrow: 0 }}
                onContentSizeChange={(_width, height) => {
                  setReactions(height)
                }}
              >
                {keptReactions.current}
              </ScrollView>
            </Animated.View>
          </Animated.View>
        )}
        {previewBox.drawn && (
          <Animated.View
            testID="chat-message-spotlight-preview"
            exiting={exiting}
            pointerEvents={touchable.preview ? 'auto' : 'none'}
            aria-hidden={leaving.preview}
            style={[
              {
                position: 'absolute',
                alignSelf: props.mine ? 'flex-end' : 'flex-start',
                width: previewWidth
              },
              previewBox.animated,
              previewBox.plain
            ]}
          >
            <Animated.View
              pointerEvents="box-none"
              style={[layer(previewWidth), previewLayer]}
            >
              <Animated.ScrollView
                keyboardShouldPersistTaps="handled"
                style={[
                  previewScrollStyle,
                  { maxHeight: previewBox.plain.height }
                ]}
                onContentSizeChange={(_width, height) => {
                  setPreview(Math.max(1, height))
                }}
              >
                {props.selected}
              </Animated.ScrollView>
            </Animated.View>
          </Animated.View>
        )}
        {panelBox.drawn && (
          <Animated.View
            testID="chat-message-spotlight-panel"
            pointerEvents={touchable.panel ? 'auto' : 'none'}
            aria-hidden={leaving.panel}
            style={[
              { position: 'absolute', width: '100%' },
              panelBox.animated,
              panelBox.plain
            ]}
          >
            <Animated.View
              pointerEvents="box-none"
              style={[layer(layout.width), panelLayer]}
            >
              <Animated.ScrollView
                ref={panelScroll}
                keyboardShouldPersistTaps="handled"
                showsVerticalScrollIndicator={Platform.OS !== 'android'}
                indicatorStyle={theme.isDark ? 'white' : 'black'}
                onScroll={onPanelScroll}
                scrollEventThrottle={16}
                onContentSizeChange={(_width, height) => {
                  const over = (content: number): boolean =>
                    content > panelRoom.current + 0.5
                  const was = over(panelContent.current)
                  panelContent.current = height + 2 * PANEL_BORDER
                  panelContentValue.value = panelContent.current
                  if (over(panelContent.current) !== was)
                    setOverflowFlips(count => count + 1)
                }}
                style={[
                  panelScrollStyle,
                  {
                    height: panelBox.plain.height,
                    flexGrow: 0,
                    borderRadius: theme.rem(1.25),
                    backgroundColor: theme.cardBackgroundColor,
                    borderColor: theme.defaultBorderColor,
                    borderWidth: PANEL_BORDER
                  }
                ]}
                contentContainerStyle={{
                  padding: theme.rem(0.5),
                  gap: theme.rem(0.25)
                }}
              >
                <Reveal
                  testID="chat-message-spotlight-panel-reactions"
                  shown={layout.compact && props.reactions != null}
                  gapAfter={theme.rem(0.25)}
                >
                  <ScrollView
                    horizontal
                    keyboardShouldPersistTaps="handled"
                    onContentSizeChange={(_width, height) => {
                      setReactions(height)
                    }}
                  >
                    {keptReactions.current}
                  </ScrollView>
                </Reveal>
                <View
                  onLayout={event => {
                    setPanel(
                      event.nativeEvent.layout.height +
                        theme.rem(1) +
                        2 * PANEL_BORDER
                    )
                  }}
                  style={{ gap: theme.rem(0.25) }}
                >
                  {props.children}
                </View>
              </Animated.ScrollView>
              {Platform.OS === 'android' && (
                <ScrollThumb
                  offset={panelOffset}
                  viewport={panelHeight}
                  content={panelContentValue}
                  shown={overflowing}
                  inset={theme.rem(0.75)}
                  edge={PANEL_BORDER + theme.rem(0.25)}
                />
              )}
            </Animated.View>
          </Animated.View>
        )}
      </Animated.View>
    </View>
  )
}
