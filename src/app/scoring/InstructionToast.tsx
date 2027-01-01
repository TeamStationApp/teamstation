import React, {
  createContext,
  memo,
  useContext,
  useEffect,
  useRef
} from 'react'
import { Pressable, Text, View, type ViewStyle } from 'react-native'
import Animated, {
  type AnimatedStyle,
  useAnimatedStyle,
  useSharedValue
} from 'react-native-reanimated'

import { DisabledFade } from '../components/DisabledFade'
import { useFade } from '../components/FadeLayers'
import { FadeOnChange } from '../components/FadeOnChange'
import { Reveal } from '../components/Reveal'
import { useStateMotion } from '../components/stateMotion'
import { CrossFade, useSwappedOut } from '../components/Swapped'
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
  /** The filled button's words in place of "Set Lineup": "Select", say. */
  actionLabel?: string
}
interface InstructionToastProps {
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
}

/**
 * Takes no tap, nor does what is in it: in a browser a disabled button's parts
 * would still catch one, on its way out too.
 */
const UNTOUCHED: ViewStyle = { pointerEvents: 'none' }

/**
 * On around what is on its way out: the whole prompt, or one part of it. A
 * `Reveal` draws what leaves as it last was, so its buttons hear it here.
 */
const PartLeaves = createContext(false)

/** Whether a button of the prompt is leaving, and so takes no press. */
function useLeaves(): boolean {
  const part = useContext(PartLeaves)
  const swapped = useSwappedOut()
  return part || swapped
}

/**
 * The prompt over the field: what the scorer is to do next, the lineup's
 * message, a hit's details, the countdown and Done. It fades in and out where
 * it stands, leaving as it was last drawn, and its parts ease as they come, go
 * and change. It glides down and back as the log above it comes and goes. Only
 * its buttons take a press.
 */
export function InstructionToast(
  props: InstructionToastProps
): React.ReactElement | null {
  const shown =
    props.instruction != null ||
    props.remainingMs != null ||
    props.onFinish != null
  const { faded, away } = useFade(shown)
  const last = useRef(props)
  if (shown) last.current = props
  if (away) return null
  return <Prompt {...last.current} leaving={!shown} faded={faded} />
}

function Prompt({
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
  below = 0,
  leaving,
  faded
}: InstructionToastProps & {
  leaving: boolean
  faded: AnimatedStyle<ViewStyle>
}): React.ReactElement {
  const theme = useTheme()
  const motion = useStateMotion()
  const top = compact ? (bounds?.y ?? 8) : Math.max(minTop, bounds?.y ?? 75)
  /** How far it is pushed down by what sits above it, eased as that changes. */
  const push = Math.max(0, below - top)
  const pushed = useSharedValue(push)
  const wasPushed = useRef(push)
  useEffect(() => {
    if (wasPushed.current === push) return
    wasPushed.current = push
    pushed.value = motion.timing(push)
  }, [push, pushed, motion])
  const pushing = useAnimatedStyle(() => ({
    transform: [{ translateY: pushed.value }]
  }))
  const gap = compact ? 6 : 10
  const finishes = remainingMs != null || onFinish != null
  const rowLeaves = leaving || !finishes
  return (
    <Animated.View
      testID="scoring-prompt"
      aria-hidden={leaving}
      pointerEvents={leaving ? 'none' : 'box-none'}
      style={[
        {
          position: 'absolute',
          top,
          left: bounds?.x ?? 12,
          right: bounds == null ? 12 : undefined,
          width: bounds?.width,
          borderRadius: theme.rem(theme.radiusRem),
          borderWidth: 2,
          borderColor: theme.scoringInstructionBorder,
          backgroundColor: theme.scoringInstructionBackground,
          padding: compact ? 8 : 12,
          gap,
          // At a phone's landscape height the toast lies over the controls'
          // top row (the walk-up song and the dictation mic), so it draws above
          // them and its own Finish stays tappable.
          zIndex: compact ? 1 : undefined
        },
        faded,
        pushing
      ]}
    >
      <Guidance
        words={instruction ?? CORRECTION_INSTRUCTION}
        setup={setup}
        status={status}
        detail={detail}
        gap={gap}
        leaving={leaving}
      />
      <PartLeaves.Provider value={rowLeaves}>
        <Reveal shown={finishes} eases gapBefore={gap} letsThrough={!rowLeaves}>
          <FinishRow
            remainingMs={remainingMs}
            canFinish={canFinish}
            finishLabel={finishLabel}
            onFinish={onFinish}
          />
        </Reveal>
      </PartLeaves.Provider>
    </Animated.View>
  )
}

/**
 * All of the prompt but its last row, so that a tick redraws none of it. Each
 * part is kept too: a drag gives the detail a new value many times a second.
 */
const Guidance = memo(function Guidance({
  words,
  setup,
  status,
  detail,
  gap,
  leaving
}: {
  words: string
  setup?: SetupToast
  status?: string
  detail?: string
  gap: number
  leaving: boolean
}): React.ReactElement {
  return (
    <>
      <Words words={words} />
      <Lineup setup={setup} gap={gap} leaving={leaving} />
      <Detail label="Home run type" value={status} gap={gap} swaps />
      <Detail label="Ball trajectory" value={detail} gap={gap} />
    </>
  )
})

const Words = memo(function Words({
  words
}: {
  words: string
}): React.ReactElement {
  const theme = useTheme()
  return (
    <View pointerEvents="none" accessibilityLiveRegion="polite">
      <Reveal resizes eases>
        <CrossFade swapKey={words}>
          <Text
            style={{
              fontFamily: theme.semiBoldTextFont,
              color: theme.scoringInstructionText,
              fontSize: 16
            }}
          >
            {words}
          </Text>
        </CrossFade>
      </Reveal>
    </View>
  )
})

/** The lineup message's place: a press reaches the field but at its buttons. */
const Lineup = memo(function Lineup({
  setup,
  gap,
  leaving
}: {
  setup?: SetupToast
  gap: number
  leaving: boolean
}): React.ReactElement {
  const warns = setup?.message != null || setup?.onSetLineup != null
  const leaves = leaving || !warns
  return (
    <PartLeaves.Provider value={leaves}>
      <Reveal shown={warns} resizes eases gapBefore={gap} letsThrough={!leaves}>
        <CrossFade
          swapKey={`${setup?.message ?? ''}\n${setup?.actionLabel ?? ''}`}
          style={{ gap }}
          letsThrough={!leaves}
        >
          <LineupMessage {...setup} />
        </CrossFade>
      </Reveal>
    </PartLeaves.Provider>
  )
})

const Detail = memo(function Detail({
  label,
  value,
  gap,
  swaps = false
}: {
  label: string
  value?: string
  gap: number
  /**
   * On for a word that changes as the ball is dropped ("In-the-park Home
   * Run", then "Home Run"): it cross-fades. The trajectory follows the drag
   * degree by degree, and changes in place.
   */
  swaps?: boolean
}): React.ReactElement {
  const said = <GuidanceDetail label={label} value={value ?? ''} />
  return (
    <Reveal shown={value != null} eases gapBefore={gap} boxStyle={UNTOUCHED}>
      {swaps ? <FadeOnChange value={value ?? ''}>{said}</FadeOnChange> : said}
    </Reveal>
  )
})

/** What is missing from the lineup, and the two ways on from it. */
function LineupMessage({
  message,
  onSetLineup,
  onAcceptLineup,
  actionLabel = 'Set Lineup'
}: SetupToast): React.ReactElement {
  const theme = useTheme()
  const leaves = useLeaves()
  return (
    <>
      {message != null && (
        <View pointerEvents="none">
          <Text
            style={{
              color: theme.scoringInstructionText,
              fontFamily: theme.regularTextFont
            }}
          >
            {message}
          </Text>
        </View>
      )}
      {onSetLineup != null && (
        <View
          pointerEvents={leaves ? 'none' : 'box-none'}
          style={{
            flexDirection: 'row',
            justifyContent: 'flex-end',
            alignItems: 'center',
            gap: 12
          }}
        >
          {onAcceptLineup != null && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Accept Lineup"
              disabled={leaves}
              onPress={onAcceptLineup}
              style={[
                {
                  minHeight: 44,
                  justifyContent: 'center',
                  paddingHorizontal: 8
                },
                leaves && UNTOUCHED
              ]}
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
            accessibilityLabel={actionLabel}
            disabled={leaves}
            onPress={onSetLineup}
            style={[
              {
                minHeight: 44,
                paddingHorizontal: 16,
                borderRadius: theme.rem(theme.radiusRem),
                backgroundColor: theme.scoringSafeColor,
                justifyContent: 'center'
              },
              leaves && UNTOUCHED
            ]}
          >
            <Text
              style={{
                color: theme.scoringDecisionText,
                fontFamily: theme.semiBoldTextFont
              }}
            >
              {actionLabel}
            </Text>
          </Pressable>
        </View>
      )}
    </>
  )
}

/**
 * The countdown and Done. The countdown's place is kept while there is none,
 * so Done stays where it is, and the same button, as it starts or stops.
 */
function FinishRow({
  remainingMs,
  canFinish,
  finishLabel,
  onFinish
}: {
  remainingMs?: number
  canFinish: boolean
  finishLabel: string
  onFinish?: () => void
}): React.ReactElement {
  const theme = useTheme()
  const leaves = useLeaves()
  return (
    <View
      // Leaving, nothing in it takes a press again under a box that takes none.
      pointerEvents={leaves ? 'none' : 'box-none'}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}
    >
      <Countdown remainingMs={remainingMs} />
      <DisabledFade disabled={!canFinish}>
        <Pressable
          accessibilityLabel={finishLabel}
          accessibilityRole="button"
          disabled={!canFinish || leaves}
          onPress={onFinish}
          style={[
            {
              backgroundColor: theme.scoringSafeColor,
              minHeight: 44,
              paddingHorizontal: 16,
              borderRadius: theme.rem(theme.radiusRem),
              justifyContent: 'center'
            },
            leaves && UNTOUCHED
          ]}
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
      </DisabledFade>
    </View>
  )
}

/** The seconds left and their line, fading in and out in a place of their own. */
function Countdown({
  remainingMs
}: {
  remainingMs?: number
}): React.ReactElement {
  const theme = useTheme()
  const shown = remainingMs != null
  const { faded, away } = useFade(shown)
  const last = useRef(0)
  if (remainingMs != null) last.current = remainingMs
  const seconds = Math.ceil(last.current / 1000)
  return (
    <Animated.View
      pointerEvents="none"
      aria-hidden={!shown}
      style={[
        { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10 },
        faded
      ]}
    >
      {!away && (
        <>
          <Text
            accessibilityLabel="Seconds to edit play"
            style={{
              color: theme.scoringInstructionText,
              fontFamily: theme.boldTextFont,
              fontSize: 18,
              minWidth: 24
            }}
          >
            {seconds}
          </Text>
          <View
            accessibilityRole="progressbar"
            accessibilityLabel="Time to edit play"
            aria-valuemin={0}
            aria-valuemax={CORRECTION_WINDOW_MS / 1000}
            aria-valuenow={seconds}
            style={{ flex: 1, height: 5 }}
          >
            <View
              style={{
                height: 5,
                borderRadius: 3,
                backgroundColor: theme.scoringCountdownColor,
                width: `${Math.max(0, Math.min(100, (last.current / CORRECTION_WINDOW_MS) * 100))}%`
              }}
            />
          </View>
        </>
      )}
    </Animated.View>
  )
}
