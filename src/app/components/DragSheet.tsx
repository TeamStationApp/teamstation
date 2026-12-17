import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  Pressable,
  ScrollView,
  type StyleProp,
  Text,
  useWindowDimensions,
  View,
  type ViewStyle
} from 'react-native'
import {
  GestureDetector,
  GestureHandlerRootView,
  usePanGesture
} from 'react-native-gesture-handler'
import Animated, {
  cancelAnimation,
  Easing,
  ReduceMotion,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { useInsets } from '../platform/safeArea'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { Modal } from './Modal'
import { useMotionPreference } from './useMotionPreference'

export interface DragSheetProps {
  /**
   * Runs once the sheet has slid off, whatever sent it: a choice, a drag
   * down, the backdrop or Back. The caller unmounts it then.
   */
  onDismissed: () => void
  /** What the backdrop says it does to a screen reader. */
  closeLabel: string
  /** A heading beside the handle, dragged with it. */
  title?: string
  /** The sheet's own look: its colour, border and padding. */
  style?: StyleProp<ViewStyle>
  testID?: string
  /** The content, handed `dismiss` to slide the sheet off after a choice. */
  children: (dismiss: () => void) => React.ReactNode
}

/**
 * Settles without passing its target: a critically damped spring, clamped
 * besides, so a fling toward it cannot carry it past.
 */
const SETTLE = {
  duration: 300,
  dampingRatio: 1,
  overshootClamping: true,
  reduceMotion: ReduceMotion.Never
}
const easeOut = Easing.out(Easing.cubic)
/** Off the bottom, easing to a stop out of sight. */
const LEAVE = {
  duration: 240,
  // A frame a moment before the start would carry the cubic back past it.
  easing: (progress: number): number => {
    'worklet'
    return easeOut(Math.min(1, Math.max(0, progress)))
  },
  reduceMotion: ReduceMotion.Never
}
/** A downward release faster than this, in points a second, is a fling. */
const FLING = 800

/**
 * The drag that moves a sheet: down with the finger, never above where it
 * rests; let go below a third of its height, or flung down, it leaves, and
 * otherwise it settles back.
 */
function sheetDrag(
  y: SharedValue<number>,
  extent: () => number,
  leave: () => void
): {
  begin: () => void
  move: (event: { translationY: number }) => void
  end: (event: {
    translationY: number
    velocityY: number
    canceled: boolean
  }) => void
} {
  let from: number | null = null
  return {
    begin: () => {
      from = y.value
      cancelAnimation(y)
    },
    move: event => {
      if (from == null) return
      y.value = Math.max(0, from + event.translationY)
    },
    end: event => {
      if (from == null) return
      from = null
      if (
        !event.canceled &&
        (y.value > extent() / 3 || event.velocityY > FLING)
      )
        leave()
      else y.value = withSpring(0, { ...SETTLE, velocity: event.velocityY })
    }
  }
}

/**
 * A bottom sheet over a dimmed screen that slides up, follows a drag of its
 * handle or body, and slides off when dragged down far enough, flung, or
 * dismissed by a choice, the backdrop or Back. It is drawn in the same
 * modal, backdrop and safe-area room as `Sheet`.
 */
export function DragSheet(props: DragSheetProps): React.ReactElement {
  const { onDismissed, closeLabel, title, style, testID, children } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const insets = useInsets()
  const screen = useWindowDimensions()
  const reduced = useMotionPreference(true)
  /** How far below its resting place the sheet is; off screen until laid out. */
  const y = useSharedValue(Math.max(screen.height, 1000))
  /** The sheet's height, once laid out. */
  const extent = useSharedValue(0)
  const latest = useRef({ onDismissed, reduced, screen: screen.height })
  latest.current = { onDismissed, reduced, screen: screen.height }
  const leaving = useRef(false)
  const entered = useRef(false)
  const [room, setRoom] = useState({ viewport: 0, content: 0 })
  const overflows = room.content > room.viewport + 0.5
  const control = useMemo(() => {
    const finish = (): void => {
      latest.current.onDismissed()
    }
    const leave = (): void => {
      if (leaving.current) return
      leaving.current = true
      // Below its height, or the screen's before it is laid out.
      const end = Math.max(extent.value, latest.current.screen, y.value)
      if (latest.current.reduced) {
        y.value = end
        finish()
        return
      }
      y.value = withTiming(end, LEAVE, finished => {
        'worklet'
        if (finished === true) scheduleOnRN(finish)
      })
    }
    const drag = sheetDrag(y, () => extent.value, leave)
    return {
      leave,
      enter: (height: number) => {
        extent.value = height
        if (entered.current || leaving.current) return
        entered.current = true
        if (latest.current.reduced) y.value = 0
        else {
          y.value = height
          y.value = withSpring(0, SETTLE)
        }
      },
      begin: () => {
        if (!leaving.current) drag.begin()
      },
      move: (event: { translationY: number }) => {
        if (!leaving.current) drag.move(event)
      },
      end: (event: {
        translationY: number
        velocityY: number
        canceled: boolean
      }) => {
        if (!leaving.current) drag.end(event)
      }
    }
  }, [y, extent])
  useEffect(
    () => () => {
      cancelAnimation(y)
    },
    [y]
  )
  const handlePan = usePanGesture({
    runOnJS: true,
    activeOffsetY: [-8, 8],
    onBegin: control.begin,
    onUpdate: control.move,
    onDeactivate: control.end
  })
  // A list that scrolls keeps its own vertical drags; the handle still moves
  // the sheet.
  const bodyPan = usePanGesture({
    runOnJS: true,
    enabled: !overflows,
    activeOffsetY: [-8, 8],
    onBegin: control.begin,
    onUpdate: control.move,
    onDeactivate: control.end
  })
  const handleLeave = control.leave
  const sliding = useAnimatedStyle(() => ({
    transform: [{ translateY: y.value }]
  }))
  const dimming = useAnimatedStyle(() => ({
    opacity:
      extent.value > 0
        ? 1 - Math.min(1, Math.max(0, y.value / extent.value))
        : 0
  }))
  return (
    <Modal
      transparent
      animationType="none"
      visible
      onRequestClose={handleLeave}
    >
      {/* A modal is a window of its own on Android, outside the app's
          gesture root: without one of its own here, the handle's and the
          body's pans never run there, and the sheet cannot be dragged. */}
      <GestureHandlerRootView style={styles.scrim}>
        <Animated.View
          pointerEvents="none"
          style={[styles.behind, styles.dim, dimming]}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={closeLabel}
          style={styles.behind}
          onPress={handleLeave}
        />
        <Animated.View
          testID={testID}
          accessibilityViewIsModal
          onLayout={event => {
            control.enter(event.nativeEvent.layout.height)
          }}
          style={[
            styles.sheet,
            style,
            { paddingBottom: Math.max(insets.bottom, theme.rem(1.5)) },
            sliding
          ]}
        >
          <GestureDetector gesture={handlePan}>
            <View testID={testID == null ? undefined : testID + '-handle'}>
              <View style={styles.handle} />
              {title != null && (
                <Text accessibilityRole="header" style={styles.title}>
                  {title}
                </Text>
              )}
            </View>
          </GestureDetector>
          <GestureDetector gesture={bodyPan}>
            <ScrollView
              testID={testID == null ? undefined : testID + '-body'}
              scrollEnabled={overflows}
              bounces={false}
              keyboardShouldPersistTaps="handled"
              style={
                screen.height > 0 ? { maxHeight: screen.height * 0.7 } : null
              }
              onLayout={event => {
                const viewport = event.nativeEvent.layout.height
                setRoom(r => ({ ...r, viewport }))
              }}
              onContentSizeChange={(_width, content) => {
                setRoom(r => ({ ...r, content }))
              }}
            >
              {children(handleLeave)}
            </ScrollView>
          </GestureDetector>
        </Animated.View>
      </GestureHandlerRootView>
    </Modal>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  scrim: { flex: 1, justifyContent: 'flex-end' },
  behind: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0
  },
  dim: { backgroundColor: theme.overlayBackgroundColor },
  sheet: {
    width: '100%',
    maxWidth: theme.rem(36),
    alignSelf: 'center',
    backgroundColor: theme.cardBackgroundColor,
    borderWidth: 1,
    borderColor: theme.defaultBorderColor,
    borderTopLeftRadius: theme.rem(theme.radiusLargeRem),
    borderTopRightRadius: theme.rem(theme.radiusLargeRem),
    paddingHorizontal: theme.rem(theme.spaceLgRem)
  },
  handle: {
    alignSelf: 'center',
    width: 36,
    height: 5,
    borderRadius: 2.5,
    marginVertical: theme.rem(0.5),
    backgroundColor: theme.defaultBorderColor
  },
  title: {
    fontFamily: theme.boldTextFont,
    fontSize: theme.rem(1.125),
    fontWeight: '700',
    color: theme.primaryTextColor,
    marginBottom: theme.rem(theme.spaceSmRem)
  }
}))
