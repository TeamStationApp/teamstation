import React, { useEffect, useRef } from 'react'
import { Pressable, Text, View } from 'react-native'
import Animated, {
  useAnimatedStyle,
  useSharedValue
} from 'react-native-reanimated'

import { Expanding } from '../components/Expanding'
import { StateCrossFade } from '../components/StateCrossFade'
import { useStateMotion } from '../components/stateMotion'
import { useTheme } from '../theme/ThemeContext'
import { FieldMotion } from './FieldMotion'
import { GuidanceDetail } from './GuidanceDetail'
import { CORRECTION_WINDOW_MS } from './scoringTypes'
export const CORRECTION_INSTRUCTION =
  'Drag any other runners to advance them or have them called out'
export interface ScoreboardBounds {
  x: number
  y: number
  width: number
  height: number
}
export interface SetupToast {
  message?: string
  onSetLineup?: () => void
  onAcceptLineup?: () => void
}

/**
 * What the field asks for next. It fades in and out in place. A changed
 * instruction cross-fades, with its lines and buttons, as the toast's height
 * eases to it; the countdown and Done are outside that fade, so a change never
 * takes Done from under a finger.
 */
export function InstructionToast({
  setup,
  instruction,
  detail,
  status,
  finishLabel = 'Finish at-bat',
  remainingMs,
  canFinish = false,
  onFinish,
  bounds,
  compact = false,
  minTop = 62,
  below = 0
}: {
  setup?: SetupToast
  instruction?: string
  detail?: string
  status?: string
  finishLabel?: string
  remainingMs?: number
  canFinish?: boolean
  onFinish?: () => void
  bounds?: ScoreboardBounds
  compact?: boolean
  /** The highest the toast may start, clear of ☰: 62 on the web. */
  minTop?: number
  /** Keeps the toast below whatever sits above it — the dictation log. */
  below?: number
}): React.ReactElement {
  const theme = useTheme()
  const motion = useStateMotion()
  const open = instruction != null || remainingMs != null || onFinish != null
  const top = compact ? (bounds?.y ?? 8) : Math.max(minTop, bounds?.y ?? 75)
  /** How far it is pushed down by what sits above it. */
  const push = Math.max(0, below - top)
  const pushed = useSharedValue(push)
  const wasOpen = useRef(open)
  useEffect(() => {
    // One that was not up opens where it belongs.
    pushed.value = wasOpen.current && open ? motion.timing(push) : push
    wasOpen.current = open
  }, [open, push, pushed, motion])
  const pushing = useAnimatedStyle(() => ({
    transform: [{ translateY: pushed.value }]
  }))
  const gap = compact ? 6 : 10
  const finishing = remainingMs != null || onFinish != null
  // What it asks, as one key. The lines' values change under a drag, so only
  // which lines there are counts.
  const asks = [
    instruction ?? CORRECTION_INSTRUCTION,
    setup?.message ?? '',
    setup?.onSetLineup == null ? '' : 'set',
    setup?.onAcceptLineup == null ? '' : 'accept',
    status == null ? '' : 'status',
    detail == null ? '' : 'detail'
  ].join('|')
  return (
    <Animated.View
      pointerEvents="box-none"
      style={[
        {
          position: 'absolute',
          top,
          left: bounds?.x ?? 12,
          right: bounds == null ? 12 : undefined,
          width: bounds?.width,
          // At a phone's landscape height the toast lies over the controls'
          // top row (the walk-up song and the dictation mic), so it draws above
          // them and its own Finish stays tappable.
          zIndex: compact ? 1 : undefined
        },
        pushing
      ]}
    >
      <FieldMotion
        open={open}
        testID="Instruction toast"
        style={{
          borderRadius: theme.rem(theme.radiusRem),
          borderWidth: 2,
          borderColor: theme.scoringInstructionBorder,
          backgroundColor: theme.scoringInstructionBackground,
          padding: compact ? 8 : 12
        }}
      >
        <Expanding open resize>
          <StateCrossFade id={asks}>
            <View pointerEvents="box-none" style={{ gap }}>
              <Text
                pointerEvents="none"
                accessibilityLiveRegion="polite"
                style={{
                  fontFamily: theme.semiBoldTextFont,
                  color: theme.scoringInstructionText,
                  fontSize: 16
                }}
              >
                {instruction ?? CORRECTION_INSTRUCTION}
              </Text>
              {setup?.message != null && (
                <Text
                  style={{
                    color: theme.scoringInstructionText,
                    fontFamily: theme.regularTextFont
                  }}
                >
                  {setup.message}
                </Text>
              )}
              {setup?.onSetLineup != null && (
                <View
                  style={{
                    flexDirection: 'row',
                    justifyContent: 'flex-end',
                    alignItems: 'center',
                    gap: 12
                  }}
                >
                  {setup.onAcceptLineup != null && (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Accept Lineup"
                      onPress={() => {
                        setup.onAcceptLineup?.()
                      }}
                      style={{
                        minHeight: 44,
                        justifyContent: 'center',
                        paddingHorizontal: 8
                      }}
                    >
                      <Text
                        style={{
                          color: '#ffb4b4',
                          fontFamily: theme.semiBoldTextFont
                        }}
                      >
                        Accept Lineup
                      </Text>
                    </Pressable>
                  )}
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Set Lineup"
                    onPress={() => {
                      setup.onSetLineup?.()
                    }}
                    style={{
                      minHeight: 44,
                      paddingHorizontal: 16,
                      borderRadius: theme.rem(theme.radiusRem),
                      backgroundColor: theme.scoringSafeColor,
                      justifyContent: 'center'
                    }}
                  >
                    <Text
                      style={{
                        color: theme.scoringDecisionText,
                        fontFamily: theme.semiBoldTextFont
                      }}
                    >
                      Set Lineup
                    </Text>
                  </Pressable>
                </View>
              )}
              {[
                { label: 'Home run type', value: status },
                { label: 'Ball trajectory', value: detail }
              ]
                .filter(item => item.value != null)
                .map(item => (
                  <GuidanceDetail
                    key={item.label}
                    label={item.label}
                    value={item.value!}
                  />
                ))}
            </View>
          </StateCrossFade>
        </Expanding>
        <Expanding open={finishing} inert>
          <View
            pointerEvents="box-none"
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 10,
              paddingTop: gap
            }}
          >
            {remainingMs != null && (
              <>
                <Text
                  pointerEvents="none"
                  accessibilityLabel="Seconds to edit play"
                  style={{
                    color: theme.scoringInstructionText,
                    fontFamily: theme.boldTextFont,
                    fontSize: 18,
                    minWidth: 24
                  }}
                >
                  {Math.ceil(remainingMs / 1000)}
                </Text>
                <View
                  pointerEvents="none"
                  accessibilityRole="progressbar"
                  accessibilityLabel="Time to edit play"
                  aria-valuemin={0}
                  aria-valuemax={CORRECTION_WINDOW_MS / 1000}
                  aria-valuenow={Math.ceil(remainingMs / 1000)}
                  style={{ flex: 1, height: 5 }}
                >
                  <View
                    style={{
                      height: 5,
                      borderRadius: 3,
                      backgroundColor: theme.scoringCountdownColor,
                      width: `${Math.max(0, Math.min(100, (remainingMs / CORRECTION_WINDOW_MS) * 100))}%`
                    }}
                  />
                </View>
              </>
            )}
            {remainingMs == null && <View style={{ flex: 1 }} />}
            <Pressable
              accessibilityLabel={finishLabel}
              accessibilityRole="button"
              disabled={!canFinish}
              onPress={onFinish}
              style={{
                backgroundColor: theme.scoringSafeColor,
                minHeight: 44,
                paddingHorizontal: 16,
                borderRadius: theme.rem(theme.radiusRem),
                justifyContent: 'center',
                opacity: canFinish ? 1 : 0.5
              }}
            >
              <Text
                selectable={false}
                style={{
                  color: theme.scoringDecisionText,
                  fontFamily: theme.semiBoldTextFont
                }}
              >
                Done
              </Text>
            </Pressable>
          </View>
        </Expanding>
      </FieldMotion>
    </Animated.View>
  )
}
