import React, { useEffect, useRef, useSyncExternalStore } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import { ButtonIcon } from '../components'
import { useMovedTransition } from '../components/presenceMotion'
import { useMotionPreference } from '../components/useMotionPreference'
import { lstrings, sprintf } from '../locales/strings'
import { useTheme } from '../theme/ThemeContext'
import { ChatCrossfade } from './ChatCrossfade'
import { ChatGlassButton } from './ChatGlassButton'
import { type ChatHold, holdShows } from './chatHold'
import { eased } from './chatMotion'
import { type Told, told, useTold } from './chatTold'
import { LiftedView } from './ComposerLift'
import type { LiftMotion } from './composerLiftModel'
import { HeldContent } from './HeldContent'

/**
 * How far the attention badge sits above its own place while Go to latest
 * shows below it; with Go to latest hidden it takes that button's place.
 */
const BADGE_ABOVE_LATEST = 30
/** And how far left the loading and retry strips sit of Go to latest. */
const STRIP_BESIDE_LATEST = 56
const NOTHING = told(0)

/**
 * Separate sibling targets keep latest navigation independent of attention.
 * Go to latest is offered only while the reader is away from the live edge:
 * at the newest message it would cover that message's actions for nothing.
 */
export function ChatAttentionControl(props: {
  /** Offer Go to latest (the reader is away from the newest message). */
  latest: boolean
  count: number
  hold: ChatHold
  /** The number of the view the count is of. */
  from: number | undefined
  loading: boolean
  failed: boolean
  disabled: boolean
  bottom: number
  /** What eases under them, over `bottom`: followed by this alone. */
  over?: Told<number>
  right: number
  /** Raises the controls with the composer they stand on. */
  lift?: LiftMotion
  onLatest: () => void
  onNext: () => void
  onRetry: () => void
}): React.ReactElement {
  const theme = useTheme()
  const { hold, from } = props
  const held = !holdShows(
    useSyncExternalStore(hold.subscribe, hold.current, hold.current),
    from
  )
  const bottom = props.bottom + useTold(props.over ?? NOTHING)
  const reduced = useMotionPreference(true)
  // 1 while Go to latest shows, 0 at the live edge. The badge and strips
  // overlay the history and ease between the two places; with Reduce Motion
  // on they fade out, move unseen, and fade in.
  const slot = useSharedValue(props.latest ? 1 : 0)
  const seen = useSharedValue(1)
  const placed = useRef(props.latest)
  useEffect(() => {
    if (placed.current === props.latest) return
    placed.current = props.latest
    const to = props.latest ? 1 : 0
    if (reduced) {
      seen.value = withTiming(0, eased(75), () => {
        slot.value = to
        seen.value = withTiming(1, eased(75))
      })
      return
    }
    slot.value = withTiming(to, eased(200))
  }, [props.latest, reduced, slot, seen])
  const stripShift = useAnimatedStyle(() => ({
    opacity: seen.value,
    transform: [{ translateX: -STRIP_BESIDE_LATEST * slot.value }]
  }))
  const badgeShift = useAnimatedStyle(() => ({
    opacity: seen.value,
    transform: [{ translateY: -BADGE_ABOVE_LATEST * slot.value }]
  }))
  // It travels with what is below it, which eases; with Reduce Motion on that
  // changes at once, and this fades to its new place.
  // The lift moves a layer of its own around it.
  const moved = useMovedTransition(String(bottom))
  const strip = props.loading ? 'loading' : props.failed ? 'failed' : undefined
  return (
    <LiftedView
      lift={props.lift}
      pointerEvents="box-none"
      style={{
        position: 'absolute',
        top: 0,
        bottom: 0,
        left: 0,
        right: 0,
        zIndex: 3
      }}
    >
      <Animated.View
        testID="chat-attention-controls"
        pointerEvents="box-none"
        layout={moved}
        style={{
          position: 'absolute',
          bottom,
          right: props.right,
          width: 196,
          height: 76
        }}
      >
        <ChatGlassButton
          shown={props.latest}
          surfaceTestID="chat-latest-surface"
          testID="chat-jump-latest"
          label={lstrings.chat_latest}
          onPress={props.onLatest}
          style={{ position: 'absolute', right: 0, bottom: 0 }}
        >
          <View style={{ transform: [{ rotate: '90deg' }] }}>
            <ButtonIcon name="chevron_right" color={theme.primaryTextColor} />
          </View>
        </ChatGlassButton>
        {/* Each piece stands in a frame that keeps its size, so one that goes
          fades where it stood. */}
        <Animated.View
          pointerEvents="box-none"
          style={[StyleSheet.absoluteFill, styles.corner, stripShift]}
        >
          <ChatCrossfade id={strip === 'loading' ? strip : undefined}>
            <Text
              testID="chat-attention-loading"
              accessibilityLiveRegion="polite"
              style={{
                color: theme.primaryTextColor,
                backgroundColor: theme.containerBackgroundColor,
                width: 140,
                padding: theme.rem(0.25)
              }}
            >
              {lstrings.chat_attention_loading}
            </Text>
          </ChatCrossfade>
        </Animated.View>
        <Animated.View
          pointerEvents="box-none"
          style={[StyleSheet.absoluteFill, styles.corner, stripShift]}
        >
          <ChatCrossfade id={strip === 'failed' ? strip : undefined}>
            <Pressable
              testID="chat-attention-retry"
              accessibilityRole="button"
              accessibilityLabel={lstrings.chat_attention_retry}
              onPress={props.onRetry}
              style={{
                width: 140,
                minHeight: 44,
                justifyContent: 'center',
                backgroundColor: theme.containerBackgroundColor,
                paddingHorizontal: theme.rem(0.5)
              }}
            >
              <Text style={{ color: theme.primaryTextColor }}>
                {lstrings.common_retry}
              </Text>
            </Pressable>
          </ChatCrossfade>
        </Animated.View>
        <Animated.View
          pointerEvents="box-none"
          // Go to latest's own inset, centred in its 48 point place.
          style={[
            StyleSheet.absoluteFill,
            styles.corner,
            { bottom: 2, right: 2 },
            badgeShift
          ]}
        >
          <ChatCrossfade
            id={strip == null && props.count > 0 ? 'count' : undefined}
          >
            <Pressable
              testID="chat-attention-count"
              accessibilityRole="button"
              accessibilityLabel={
                held
                  ? lstrings.common_loading
                  : sprintf(lstrings.chat_attention_count, props.count)
              }
              accessibilityState={{ disabled: props.disabled }}
              disabled={props.disabled}
              onPress={props.onNext}
              style={{
                minWidth: 44,
                minHeight: 44,
                alignItems: 'center',
                justifyContent: 'center'
              }}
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
                <ChatCrossfade id={String(props.count)}>
                  <HeldContent hold={props.hold} from={props.from}>
                    <Text
                      style={{
                        color: theme.chatAttentionTextColor,
                        fontFamily: theme.boldTextFont,
                        fontSize: theme.rem(0.75)
                      }}
                    >
                      {props.count}
                    </Text>
                  </HeldContent>
                </ChatCrossfade>
              </View>
            </Pressable>
          </ChatCrossfade>
        </Animated.View>
      </Animated.View>
    </LiftedView>
  )
}

const styles = StyleSheet.create({
  corner: { alignItems: 'flex-end', justifyContent: 'flex-end' }
})
