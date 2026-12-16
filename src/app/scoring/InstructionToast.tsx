import React, { useRef, useState } from 'react'
import { Pressable, Text, View, type ViewStyle } from 'react-native'

import { FadeOnChange } from '../components/FadeOnChange'
import { FadeView } from '../components/FadeView'
import { useTheme } from '../theme/ThemeContext'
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
  /** The filled button's words in place of "Set Lineup": "Answer", say. */
  actionLabel?: string
}
interface ToastBodyProps {
  setup?: SetupToast
  instruction?: string
  detail?: string
  status?: string
  finishLabel?: string
  remainingMs?: number
  canFinish?: boolean
  onFinish?: () => void
  compact?: boolean
}

interface InstructionToastProps extends ToastBodyProps {
  bounds?: ScoreboardBounds
  /** The highest the toast may start, clear of ☰: 62 on the web. */
  minTop?: number
  /** Keeps the toast below whatever sits above it — the dictation log. */
  below?: number
}

/**
 * The toast over the board: an instruction, the setup's ask, or the time
 * left to edit a play. It fades in where it stands as it comes and out
 * where it stands as it goes, drawn as it last was, read by nobody and
 * taking no touch while it goes; it is never pushed in or out in one frame.
 * Drawn as the screen first is, it stands at once.
 */
export function InstructionToast(
  props: InstructionToastProps
): React.ReactElement | null {
  const up = toastUp(props)
  const [drawn, setDrawn] = useState(up)
  if (up && !drawn) setDrawn(true)
  // Whether it has been down since the screen drew it: from then on, it
  // fades in as it comes.
  const [cameAfter, setCameAfter] = useState(!up)
  if (!up && !cameAfter) setCameAfter(true)
  // What it last said while up: what goes is drawn as it stood.
  const shown = useRef(props)
  if (up) shown.current = props
  if (!drawn) return null
  const said = shown.current
  return (
    <FadeView
      shown={up}
      from={cameAfter ? 0 : undefined}
      pointerEvents="box-none"
      onHidden={() => {
        setDrawn(false)
      }}
      style={toastPlace(said)}
    >
      <ToastBody {...said} />
    </FadeView>
  )
}

/** Whether it has anything to say. */
function toastUp({
  instruction,
  remainingMs,
  onFinish
}: Pick<
  InstructionToastProps,
  'instruction' | 'remainingMs' | 'onFinish'
>): boolean {
  return instruction != null || remainingMs != null || onFinish != null
}

/** Where the toast stands: over the board, below ☰ and the dictation log. */
function toastPlace({
  bounds,
  compact = false,
  minTop = 62,
  below = 0
}: InstructionToastProps): ViewStyle {
  return {
    position: 'absolute',
    top: Math.max(
      below,
      compact ? (bounds?.y ?? 8) : Math.max(minTop, bounds?.y ?? 75)
    ),
    left: bounds?.x ?? 12,
    right: bounds == null ? 12 : undefined,
    width: bounds?.width,
    // At a phone's landscape height the toast lies over the controls' top
    // row (the walk-up song and the dictation mic), so it draws above them
    // and its own Finish stays tappable.
    zIndex: compact ? 1 : undefined
  }
}

function ToastBody({
  setup,
  instruction,
  detail,
  status,
  finishLabel = 'Finish at-bat',
  remainingMs,
  canFinish = false,
  onFinish,
  compact = false
}: ToastBodyProps): React.ReactElement {
  const theme = useTheme()
  return (
    <View
      pointerEvents="box-none"
      style={{
        borderRadius: theme.rem(theme.radiusRem),
        borderWidth: 2,
        borderColor: theme.scoringInstructionBorder,
        backgroundColor: theme.scoringInstructionBackground,
        padding: compact ? 8 : 12,
        gap: compact ? 6 : 10
      }}
    >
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
                style={{ color: '#ffb4b4', fontFamily: theme.semiBoldTextFont }}
              >
                Accept Lineup
              </Text>
            </Pressable>
          )}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={setup.actionLabel ?? 'Set Lineup'}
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
              {setup.actionLabel ?? 'Set Lineup'}
            </Text>
          </Pressable>
        </View>
      )}
      {status != null && (
        // The landing's kind is a word that changes as it is dropped
        // ("In-the-park Home Run", then "Home Run"): it cross-fades.
        <FadeOnChange value={status}>
          <GuidanceDetail label="Home run type" value={status} />
        </FadeOnChange>
      )}
      {/* The trajectory follows the drag degree by degree: it changes in
          place. */}
      {detail != null && (
        <GuidanceDetail label="Ball trajectory" value={detail} />
      )}
      {(remainingMs != null || onFinish != null) && (
        <View
          pointerEvents="box-none"
          style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}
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
      )}
    </View>
  )
}
