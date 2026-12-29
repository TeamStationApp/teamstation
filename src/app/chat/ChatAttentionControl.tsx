import React, { useEffect, useMemo, useRef } from 'react'
import { Animated, Easing, Pressable, Text, View } from 'react-native'

import { ButtonIcon } from '../components'
import { GlassView } from '../components/GlassView'
import { useMotionPreference } from '../components/useMotionPreference'
import { lstrings, sprintf } from '../locales/strings'
import { useTheme } from '../theme/ThemeContext'
import { LiftedView } from './ComposerLift'
import type { LiftMotion } from './composerLiftModel'

/**
 * Separate sibling targets keep latest navigation independent of attention.
 * Go to latest is offered only while the reader is away from the live edge:
 * at the newest message it would cover that message's actions for nothing.
 */
const AnimatedPressable = Animated.createAnimatedComponent(Pressable)

/**
 * How far the attention badge sits above its own place while Go to latest
 * shows below it; with Go to latest hidden it takes that button's place.
 */
const BADGE_ABOVE_LATEST = 30
/** And how far left the loading and retry strips sit of Go to latest. */
const STRIP_BESIDE_LATEST = 56

export function ChatAttentionControl(props: {
  /** Offer Go to latest (the reader is away from the newest message). */
  latest: boolean
  count: number
  loading: boolean
  failed: boolean
  disabled: boolean
  bottom: number
  right: number
  /** Raises the controls with the composer they stand on. */
  lift?: LiftMotion
  onLatest: () => void
  onNext: () => void
  onRetry: () => void
}): React.ReactElement {
  const theme = useTheme()
  const reduced = useMotionPreference()
  // 1 while Go to latest shows, 0 at the live edge. The badge and strips
  // overlay the history and ease between the two places.
  const slot = useRef(new Animated.Value(props.latest ? 1 : 0)).current
  useEffect(() => {
    const to = props.latest ? 1 : 0
    if (reduced) {
      slot.setValue(to)
      return
    }
    const motion = Animated.timing(slot, {
      toValue: to,
      duration: 200,
      easing: Easing.out(value => Easing.cubic(value)),
      useNativeDriver: true
    })
    motion.start()
    return () => {
      motion.stop()
    }
  }, [props.latest, reduced, slot])
  const { stripShift, badgeShift } = useMemo(
    () => ({
      stripShift: {
        transform: [
          {
            translateX: slot.interpolate({
              inputRange: [0, 1],
              outputRange: [0, -STRIP_BESIDE_LATEST]
            })
          }
        ]
      },
      badgeShift: {
        transform: [
          {
            translateY: slot.interpolate({
              inputRange: [0, 1],
              outputRange: [0, -BADGE_ABOVE_LATEST]
            })
          }
        ]
      }
    }),
    [slot]
  )
  return (
    <LiftedView
      testID="chat-attention-controls"
      pointerEvents="box-none"
      lift={props.lift}
      style={{
        position: 'absolute',
        bottom: props.bottom,
        right: props.right,
        zIndex: 3,
        width: 196,
        height: 76
      }}
    >
      {props.latest && (
        <GlassView
          testID="chat-latest-surface"
          radius={24}
          style={{
            position: 'absolute',
            right: 0,
            bottom: 0,
            borderRadius: 24
          }}
        >
          <Pressable
            testID="chat-jump-latest"
            accessibilityRole="button"
            accessibilityLabel={lstrings.chat_latest}
            onPress={props.onLatest}
            style={{
              minHeight: 48,
              minWidth: 48,
              alignItems: 'center',
              justifyContent: 'center'
            }}
          >
            <View style={{ transform: [{ rotate: '90deg' }] }}>
              <ButtonIcon name="chevron_right" color={theme.primaryTextColor} />
            </View>
          </Pressable>
        </GlassView>
      )}
      {props.loading ? (
        <Animated.Text
          testID="chat-attention-loading"
          accessibilityLiveRegion="polite"
          style={[
            {
              color: theme.primaryTextColor,
              backgroundColor: theme.containerBackgroundColor,
              position: 'absolute',
              right: 0,
              bottom: 0,
              width: 140,
              padding: theme.rem(0.25)
            },
            stripShift
          ]}
        >
          {lstrings.chat_attention_loading}
        </Animated.Text>
      ) : props.failed ? (
        <AnimatedPressable
          testID="chat-attention-retry"
          accessibilityRole="button"
          accessibilityLabel={lstrings.chat_attention_retry}
          onPress={props.onRetry}
          style={[
            {
              position: 'absolute',
              right: 0,
              bottom: 0,
              width: 140,
              minHeight: 44,
              justifyContent: 'center',
              backgroundColor: theme.containerBackgroundColor,
              paddingHorizontal: theme.rem(0.5)
            },
            stripShift
          ]}
        >
          <Text style={{ color: theme.primaryTextColor }}>
            {lstrings.common_retry}
          </Text>
        </AnimatedPressable>
      ) : props.count > 0 ? (
        <AnimatedPressable
          testID="chat-attention-count"
          accessibilityRole="button"
          accessibilityLabel={sprintf(
            lstrings.chat_attention_count,
            props.count
          )}
          accessibilityState={{ disabled: props.disabled }}
          disabled={props.disabled}
          onPress={props.onNext}
          style={[
            {
              position: 'absolute',
              // Go to latest's own inset, centred in its 48 point place.
              bottom: 2,
              right: 2,
              minWidth: 44,
              minHeight: 44,
              alignItems: 'center',
              justifyContent: 'center'
            },
            badgeShift
          ]}
        >
          <View
            style={{
              minWidth: 24,
              minHeight: 24,
              borderRadius: 12,
              paddingHorizontal: 6,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: theme.chatAttentionBackgroundColor
            }}
          >
            <Text
              style={{
                color: theme.chatAttentionTextColor,
                fontFamily: theme.boldTextFont,
                fontSize: theme.rem(0.75)
              }}
            >
              {props.count}
            </Text>
          </View>
        </AnimatedPressable>
      ) : null}
    </LiftedView>
  )
}
