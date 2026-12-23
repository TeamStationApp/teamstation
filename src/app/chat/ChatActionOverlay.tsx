import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View
} from 'react-native'
import Animated, {
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { AppHeader } from '../components/AppHeader'
import { Button } from '../components/Button'
import { GlassView } from '../components/GlassView'
import { useBackOverride } from '../components/headerSlot'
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
   * the bottom edge, and leaves the way it came.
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
  return (
    <ChatOverlayPortal modal={props.focusHandoff !== true}>
      <OverlayFrame {...props} />
    </ChatOverlayPortal>
  )
}

function OverlayFrame(props: ChatActionOverlayProps): React.ReactElement {
  const { onClose, onClosed, onEntered, initialField, keyboardRows } = props
  const theme = useTheme()
  const insets = useInsets()
  const breakpoint = useBreakpoint()
  const window = useWindowDimensions()
  const margin = theme.rem(edgeMarginRem(theme, breakpoint))
  const [headerHeight, setHeaderHeight] = useState(insets.top + theme.rem(3))
  const closed = useRef(onClosed)
  closed.current = onClosed
  const scene = useSceneMotion(props, window.height, { onClosed, onEntered })
  const plain = usePlainMotion(props, window.height, () => {
    closed.current?.()
  })
  const panel = useRef<React.ComponentRef<typeof View>>(null)
  const close = useRef(onClose)
  close.current = onClose
  const back = useCallback(() => {
    close.current()
    return true
  }, [])
  useHardwareBack(true, back)
  useEffect(() => {
    return bindPopupKeys(
      panel.current,
      () => {
        close.current()
      },
      true,
      initialField === true,
      keyboardRows
    )
  }, [initialField, keyboardRows])
  if (props.scene === true)
    return (
      <View
        ref={panel}
        testID="chat-picker-scene"
        accessibilityLabel={props.label}
        accessibilityViewIsModal={props.focusHandoff !== true}
        aria-hidden={props.closing === true}
        accessibilityElementsHidden={props.closing === true}
        importantForAccessibility={
          props.closing === true ? 'no-hide-descendants' : 'auto'
        }
        pointerEvents={props.closing === true ? 'box-only' : 'auto'}
        onAccessibilityEscape={() => {
          close.current()
        }}
        style={[
          StyleSheet.absoluteFill,
          {
            zIndex: 100,
            elevation: 30,
            backgroundColor: theme.cardBackgroundColor
          }
        ]}
      >
        {/* The same-window scene preserves the composer's trusted focus handoff. */}
        <Animated.View
          testID="chat-picker-transition"
          style={[{ flex: 1 }, scene]}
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
      </View>
    )
  const closing = props.closing === true
  const overlay = (
    <Animated.View
      testID="chat-action-overlay"
      style={[StyleSheet.absoluteFill, plain.whole]}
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
      <Animated.View style={[{ flex: 1 }, plain.panel]}>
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
  // Below the window it would make the page taller, and scroll it.
  return (
    <View
      pointerEvents="box-none"
      style={[
        StyleSheet.absoluteFill,
        { zIndex: 100, elevation: 30, overflow: 'hidden' }
      ]}
    >
      {overlay}
    </View>
  )
}

/**
 * The scene form's motion: it fades in as it slides up from the bottom edge,
 * and leaves the way it came; with Reduce Motion on it only fades.
 */
function useSceneMotion(
  props: ChatActionOverlayProps,
  height: number,
  ends: Pick<ChatActionOverlayProps, 'onClosed' | 'onEntered'>
): ReturnType<typeof useAnimatedStyle> {
  const reduced = useMotionPreference()
  const moves = props.scene === true
  const closing = props.closing === true
  const entrance = useSharedValue(0)
  const latest = useRef(ends)
  latest.current = ends
  useEffect(() => {
    if (!moves) return
    // Its end is told from another thread, and may come after an unmount.
    let live = true
    const end = (): void => {
      if (!live) return
      if (closing) latest.current.onClosed?.()
      else latest.current.onEntered?.()
    }
    entrance.value = withTiming(
      closing ? 0 : 1,
      eased(reduced ? 80 : 200),
      finished => {
        if (finished === true) scheduleOnRN(end)
      }
    )
    return () => {
      live = false
      cancelAnimation(entrance)
    }
  }, [moves, closing, reduced, entrance])
  return useAnimatedStyle(() => ({
    opacity: entrance.value,
    transform: [{ translateY: reduced ? 0 : (1 - entrance.value) * height }]
  }))
}

/**
 * The plain form's motion: the whole overlay slides, its glass at full
 * opacity throughout, since iOS never draws glass made under a transparent
 * parent. With Reduce Motion on the glass is placed at once and the panel on
 * it fades. It stands at once for a caller that waits for no exit.
 */
function usePlainMotion(
  props: ChatActionOverlayProps,
  height: number,
  onClosed: () => void
): {
  whole: ReturnType<typeof useAnimatedStyle>
  panel: ReturnType<typeof useAnimatedStyle>
} {
  const reduced = useMotionPreference(true)
  const moves = props.scene !== true && props.onClosed != null
  const closing = props.closing === true
  const place = useSharedValue(moves && !reduced ? 0 : 1)
  const seen = useSharedValue(moves && reduced ? 0 : 1)
  const ended = useRef(onClosed)
  ended.current = onClosed
  const end = useCallback(() => {
    ended.current()
  }, [])
  useEffect(() => {
    if (!moves) return
    const done = (finished?: boolean): void => {
      'worklet'
      if (finished === true && closing) scheduleOnRN(end)
    }
    const to = closing ? 0 : 1
    if (reduced) seen.value = withTiming(to, eased(closing ? 120 : 160), done)
    else place.value = withTiming(to, eased(closing ? 140 : 200), done)
  }, [moves, closing, reduced, place, seen, end])
  const whole = useAnimatedStyle(() => ({
    transform: [{ translateY: (1 - place.value) * height }]
  }))
  const panel = useAnimatedStyle(() => ({ opacity: seen.value }))
  return { whole, panel }
}
