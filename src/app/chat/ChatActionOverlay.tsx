import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View
} from 'react-native'
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { AppHeader } from '../components/AppHeader'
import { Button } from '../components/Button'
import { GlassView } from '../components/GlassView'
import { useBackOverride } from '../components/headerSlot'
import { FIRST_STEPS, ONE_FRAME, paced } from '../components/pacedMotion'
import { useBreakpoint } from '../components/useBreakpoint'
import { useMotionPreference } from '../components/useMotionPreference'
import { useHardwareBack } from '../hooks/useHardwareBack'
import { edgeMarginRem } from '../layout/margins'
import { lstrings } from '../locales/strings'
import { useInsets } from '../platform/safeArea'
import { useTheme } from '../theme/ThemeContext'
import { eased } from './chatMotion'
import { ChatOverlayPortal } from './ChatOverlayHost'
import { bindPopupKeys } from './chatWebInteractions'

export interface ChatActionOverlayProps {
  children: React.ReactNode
  selected?: React.ReactNode
  onClose: () => void
  label: string
  initialField?: boolean
  keyboardRows?: string
  /** A chooser owns a full same-window scene with the shared header. */
  scene?: boolean
  closing?: boolean
  focusHandoff?: boolean
  /**
   * Once its exit has played, after `closing`. Out of the scene form, only a
   * caller that waits for it has the overlay move at all: it slides up from
   * the bottom edge, and leaves the way it came. In a browser a scene may also
   * be dropped at once, as the press that closes it needs: it then leaves by
   * itself, as it was last drawn, and nothing is told.
   */
  onClosed?: () => void
  /** The scene has arrived and is at rest. */
  onEntered?: () => void
}

/** The selected content and controls stay above the blurred backdrop. */
export function ChatActionOverlay(
  props: ChatActionOverlayProps
): React.ReactElement {
  // Back is the overlay's while it is open, the header's and Android's back
  // gesture's too: the screen it covers is not dragged off or popped beneath
  // it. Taken here, in the screen's tree: the portal draws elsewhere.
  const close = useRef(props.onClose)
  close.current = props.onClose
  useBackOverride(true, () => {
    close.current()
  })
  const latest = useRef(props)
  latest.current = props
  const lingers = useCallback((over: () => void): React.ReactNode => {
    const last = latest.current
    if (Platform.OS !== 'web' || last.scene !== true || last.closing === true)
      return undefined
    return (
      <OverlayFrame
        {...last}
        left
        closing
        onClose={nothing}
        onEntered={undefined}
        onClosed={over}
      />
    )
  }, [])
  return (
    <ChatOverlayPortal modal={props.focusHandoff !== true} lingers={lingers}>
      <OverlayFrame {...props} />
    </ChatOverlayPortal>
  )
}

const nothing = (): void => {}

interface OverlayFrameProps extends ChatActionOverlayProps {
  /** Its caller has dropped it: it only plays its way out. */
  left?: boolean
}

function OverlayFrame(props: OverlayFrameProps): React.ReactElement {
  const { onClose, initialField, keyboardRows, left = false } = props
  const theme = useTheme()
  const insets = useInsets()
  const breakpoint = useBreakpoint()
  const window = useWindowDimensions()
  const margin = theme.rem(edgeMarginRem(theme, breakpoint))
  const [headerHeight, setHeaderHeight] = useState(insets.top + theme.rem(3))
  const motion = useOverlayMotion(props, window.height)
  const panel = useRef<React.ComponentRef<typeof View>>(null)
  const close = useRef(onClose)
  close.current = onClose
  const back = useCallback(() => {
    close.current()
    return true
  }, [])
  useHardwareBack(true, back)
  useEffect(() => {
    // The keys are the chat's again, and the focus goes back to it.
    if (left) return
    return bindPopupKeys(
      panel.current,
      () => {
        close.current()
      },
      true,
      initialField === true,
      keyboardRows
    )
  }, [initialField, keyboardRows, left])
  const closing = props.closing === true
  // Below the window it would make the page taller, and scroll it. A browser
  // also scrolls what is only hidden to the field the at-sign gave the focus.
  const cut =
    Platform.OS === 'web' && props.scene === true
      ? ('clip' as 'hidden')
      : 'hidden'
  const clipped = (overlay: React.ReactElement): React.ReactElement => (
    <View
      pointerEvents="box-none"
      style={[
        StyleSheet.absoluteFill,
        { zIndex: 100, elevation: 30, overflow: cut }
      ]}
    >
      {overlay}
    </View>
  )
  if (props.scene === true)
    return clipped(
      <Animated.View
        ref={panel}
        testID="chat-picker-scene"
        accessibilityLabel={props.label}
        accessibilityViewIsModal={props.focusHandoff !== true}
        aria-hidden={closing}
        accessibilityElementsHidden={closing}
        importantForAccessibility={closing ? 'no-hide-descendants' : 'auto'}
        pointerEvents={left ? 'none' : closing ? 'box-only' : 'auto'}
        onAccessibilityEscape={() => {
          close.current()
        }}
        style={[
          StyleSheet.absoluteFill,
          { backgroundColor: theme.cardBackgroundColor },
          motion.whole
        ]}
      >
        {/* The same-window scene preserves the composer's trusted focus handoff. */}
        <Animated.View
          testID="chat-picker-transition"
          style={[{ flex: 1 }, motion.panel]}
        >
          <ScrollView
            testID="chat-picker-content"
            keyboardShouldPersistTaps="handled"
            automaticallyAdjustKeyboardInsets
            style={{ flex: 1 }}
            contentContainerStyle={{
              paddingTop: headerHeight + theme.rem(1),
              paddingBottom: insets.bottom + theme.rem(1),
              paddingLeft: Math.max(margin, insets.left),
              paddingRight: Math.max(margin, insets.right),
              gap: theme.rem(0.75)
            }}
          >
            {props.children}
          </ScrollView>
          <View
            testID="chat-picker-header"
            style={{ position: 'absolute', top: 0, left: 0, right: 0 }}
          >
            <AppHeader
              title={props.label}
              navMinWidth={theme.rem(6) * Math.max(1, window.fontScale)}
              contentHeight={Math.max(
                theme.rem(3),
                theme.rem(2.25) * window.fontScale
              )}
              onHeight={setHeaderHeight}
              nav={
                <Button
                  label={lstrings.chat_cancel}
                  kind="text"
                  small
                  style={{
                    minWidth: theme.rem(6) * Math.max(1, window.fontScale),
                    flexShrink: 0
                  }}
                  textColor={theme.dangerColor}
                  onPress={() => {
                    close.current()
                  }}
                />
              }
            />
          </View>
        </Animated.View>
      </Animated.View>
    )
  return clipped(
    <Animated.View
      testID="chat-action-overlay"
      style={[StyleSheet.absoluteFill, motion.whole]}
      accessibilityViewIsModal
      aria-hidden={closing}
      accessibilityElementsHidden={closing}
      importantForAccessibility={closing ? 'no-hide-descendants' : 'auto'}
      pointerEvents={closing ? 'box-only' : 'auto'}
      onAccessibilityEscape={() => {
        close.current()
      }}
    >
      <GlassView androidBlur style={StyleSheet.absoluteFill} />
      <Animated.View style={[{ flex: 1 }, motion.panel]}>
        <ScrollView
          keyboardShouldPersistTaps="handled"
          automaticallyAdjustKeyboardInsets
          style={{ flex: 1 }}
          contentContainerStyle={{
            flexGrow: 1,
            alignItems: 'center',
            justifyContent: 'center',
            paddingTop: insets.top + theme.rem(1),
            paddingBottom: insets.bottom + theme.rem(1),
            paddingHorizontal: theme.rem(1)
          }}
        >
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={props.onClose}
            accessibilityRole="button"
            accessibilityLabel={lstrings.chat_cancel}
          />
          <View
            ref={panel}
            accessibilityLabel={props.label}
            style={{
              width: '100%',
              maxWidth: theme.rem(28),
              gap: theme.rem(0.75)
            }}
          >
            {props.selected}
            <View
              style={{
                backgroundColor: theme.cardBackgroundColor,
                borderRadius: theme.rem(1.25),
                borderColor: theme.defaultBorderColor,
                borderWidth: 1,
                padding: theme.rem(0.5),
                gap: theme.rem(0.25)
              }}
            >
              {props.children}
            </View>
          </View>
        </ScrollView>
      </Animated.View>
    </Animated.View>
  )
}

/**
 * The overlay's motion: the whole of it slides, its glass at full opacity
 * throughout, since iOS never draws glass made under a transparent parent.
 * With Reduce Motion on its ground is placed at once and the panel on it
 * fades. It stands at once for a caller that waits for no exit. On a phone it
 * keeps time by the frames drawn: with a keyboard up none is for the first
 * ones of an exit, which was nearly over when first seen to move.
 */
function useOverlayMotion(
  props: ChatActionOverlayProps,
  height: number
): {
  whole: ReturnType<typeof useAnimatedStyle>
  panel: ReturnType<typeof useAnimatedStyle>
} {
  const reduced = useMotionPreference(true)
  const moves = props.scene === true || props.onClosed != null
  const closing = props.closing === true
  const place = useSharedValue(moves && !reduced ? 0 : 1)
  const seen = useSharedValue(moves && reduced ? 0 : 1)
  const latest = useRef(props)
  latest.current = props
  // Which way it has told the end of: a change of Reduce Motion plays it again.
  const told = useRef<'in' | 'out'>(undefined)
  useEffect(() => {
    told.current = undefined
  }, [closing])
  useEffect(() => {
    if (!moves) return
    // Its end is told from another thread, and may come after an unmount.
    let live = true
    const way = closing ? 'out' : 'in'
    const end = (): void => {
      if (!live || told.current === way) return
      told.current = way
      if (closing) latest.current.onClosed?.()
      else latest.current.onEntered?.()
    }
    const done = (finished?: boolean): void => {
      'worklet'
      if (finished === true) scheduleOnRN(end)
    }
    const to = closing ? 0 : 1
    if (reduced) seen.value = withTiming(to, eased(closing ? 120 : 160), done)
    else {
      const slide = withTiming(to, eased(closing ? 140 : 200), done)
      place.value =
        Platform.OS === 'web' ? slide : paced(slide, ONE_FRAME, FIRST_STEPS)
    }
    return () => {
      live = false
    }
  }, [moves, closing, reduced, place, seen])
  const whole = useAnimatedStyle(() => ({
    transform: [{ translateY: (1 - place.value) * height }]
  }))
  const panel = useAnimatedStyle(() => ({ opacity: seen.value }))
  return { whole, panel }
}
