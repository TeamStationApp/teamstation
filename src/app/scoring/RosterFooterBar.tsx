import React, {
  useCallback,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState
} from 'react'
import { Text, View } from 'react-native'
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { Button } from '../components/Button'
import { DisabledFade } from '../components/DisabledFade'
import { FadeLayers } from '../components/FadeLayers'
import { useSharedFit } from '../components/fittedText'
import { useModalShown } from '../components/Modal'
import { EASE_OUT } from '../components/presenceMotion'
import type { ToLose } from '../components/Reveal'
import { useEasedNumber } from '../components/useEasedNumber'
import { useMotionPreference } from '../components/useMotionPreference'
import { lstrings } from '../locales/strings'
import { useTheme } from '../theme/ThemeContext'

/**
 * The smallest share of the bar's 14-point labels they shrink to, together,
 * on a narrow screen: 10.5 points. A 320-point screen fits Save Rosters whole
 * at about 11.5.
 */
export const ROSTER_SAVE_FIT = 0.75
/** The compact buttons' padding, both sides: half their 36-point shell. */
const ROSTER_FOOTER_INSET = 36
/** The gap between the bar's three parts. */
const BAR_GAP = 12

const COME = {
  duration: 220,
  easing: EASE_OUT,
  // The column picks its motion from the viewer's setting itself.
  reduceMotion: ReduceMotion.Never
}

/**
 * The room one of the bar's two buttons has. The microphone is counted
 * wherever the screen can dictate, come or not, so the labels do not change
 * size as it comes.
 */
export function rosterFooterRoom(
  width: number,
  mic: number,
  dictates: boolean
): number {
  if (width <= 0) return 0
  return dictates ? (width - 2 * BAR_GAP - mic) / 2 : (width - BAR_GAP) / 2
}

/**
 * The roster screen's bottom bar: Back or Cancel, the microphone, and Save
 * Rosters. With nothing to cancel a scorekeeper is offered Back, hollow and
 * as large as Cancel; a coach leaves by his screen's own chevron, and that
 * place stays empty. Each fades into the next in a box that keeps its place.
 */
export function RosterFooterBar({
  edited,
  coach,
  savable,
  sizes,
  frame,
  dictates,
  mic,
  toLose,
  drop,
  gap,
  onBack,
  onCancel,
  onSave
}: {
  /** There is something to cancel. */
  edited: boolean
  coach: boolean
  savable: boolean
  sizes: { save: number; mic: number }
  /** Names the window's size, a change of which nothing eases. */
  frame: string
  /** Whether the screen can dictate, before the server has said it does. */
  dictates: boolean
  /** The microphone, once the server says it dictates. */
  mic: React.ReactNode
  /** As `Reveal`'s, of the row its buttons and the microphone stand in. */
  toLose?: React.Ref<ToLose>
  /** How far the bar lowers into the bottom safe area, and stands off it. */
  drop: number
  gap: number
  onBack?: () => void
  onCancel: () => void
  onSave: () => void
}): React.ReactElement {
  const theme = useTheme()
  // On a sheet that is leaving, a press is for nothing.
  const onShow = useModalShown()
  const press = (act?: () => void) => (): void => {
    if (onShow) act?.()
  }
  const [width, setWidth] = useState(0)
  const fit = useSharedFit(
    ROSTER_SAVE_FIT,
    ROSTER_FOOTER_INSET,
    rosterFooterRoom(width, sizes.mic, dictates)
  )
  const label = { fontSize: 14 * fit.scale }
  const height = useEasedNumber(sizes.save, frame)
  const shell = useAnimatedStyle(() => ({ height: height.value }))
  const column = useRef<() => number>(null)
  const micHere = drawn(mic)
  useImperativeHandle(
    toLose,
    () => () =>
      Math.max(height.value, column.current?.() ?? 0) -
      Math.max(sizes.save, micHere ? sizes.mic : 0),
    [height, sizes.save, sizes.mic, micHere]
  )
  // Their box gives them its height, which a crowded Defense tab eases.
  const button = { flex: 1, minHeight: 0, borderRadius: sizes.save / 2 }
  return (
    <>
      {/* The labels at full size, unseen and unbounded, for the one size the
          bar draws them at. */}
      <View
        pointerEvents="none"
        aria-hidden
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{
          position: 'absolute',
          width: 0,
          height: 0,
          overflow: 'hidden'
        }}
      >
        {/* Wide enough that none wraps; one line of text is bounded by
            nothing here, as `numberOfLines` would bound it on the web. */}
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'flex-start',
            width: 1000
          }}
        >
          {[lstrings.roster_cancel, 'Save Rosters', lstrings.common_back].map(
            (words, at) => (
              <Text
                key={words}
                testID={`Roster footer label ${at}`}
                onLayout={fit.handleNatural(at)}
                style={{
                  fontFamily: theme.semiBoldTextFont,
                  fontWeight: '600',
                  fontSize: 14
                }}
              >
                {words}
              </Text>
            )
          )}
        </View>
      </View>
      <View
        testID="Roster footer bar"
        onLayout={event => {
          setWidth(event.nativeEvent.layout.width)
        }}
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: BAR_GAP,
          marginBottom: -drop,
          paddingBottom: gap
        }}
      >
        <Animated.View
          testID="Roster cancel box"
          style={[{ flex: 1, minWidth: 0 }, shell]}
        >
          <FadeLayers
            layerKey={edited ? 'cancel' : coach ? null : 'back'}
            style={{ flex: 1 }}
          >
            {edited ? (
              <Button
                testID="Roster cancel"
                textColor={theme.scoringMenuActiveText}
                compact
                labelStyle={label}
                // Red when pressed too, not the primary's pressed green.
                style={{ ...button, backgroundColor: theme.scoringOutColor }}
                accessibilityLabel={lstrings.roster_cancel}
                label={lstrings.roster_cancel}
                onPress={press(onCancel)}
              />
            ) : (
              <Button
                testID="Roster back"
                kind="primary"
                icon="chevron_left"
                textColor={theme.scoringMenuActiveText}
                compact
                labelStyle={label}
                // An outline alone, pressed too.
                style={{
                  ...button,
                  backgroundColor: 'transparent',
                  borderWidth: 1,
                  borderColor: theme.scoringMenuActiveText,
                  shadowOpacity: 0,
                  elevation: 0
                }}
                accessibilityLabel={lstrings.common_back}
                label={lstrings.common_back}
                onPress={press(onBack)}
              />
            )}
          </FadeLayers>
        </Animated.View>
        <MicColumn
          size={sizes.mic}
          save={sizes.save}
          frame={frame}
          tall={column}
        >
          {mic}
        </MicColumn>
        <Animated.View style={[{ flex: 1, minWidth: 0 }, shell]}>
          <DisabledFade disabled={!savable} style={{ flex: 1 }}>
            <Button
              color={theme.scoringMenuActiveBackground}
              textColor={theme.scoringMenuActiveText}
              compact
              // Beside Cancel and the microphone on a 320-point screen the
              // label gets smaller type rather than an ellipsis.
              labelStyle={label}
              style={{ ...button, opacity: 1 }}
              accessibilityLabel="Save Rosters"
              label="Save Rosters"
              disabled={!savable}
              onPress={press(onSave)}
            />
          </DisabledFade>
        </Animated.View>
      </View>
    </>
  )
}

const drawn = (children: React.ReactNode): boolean =>
  children != null && children !== false

/**
 * The microphone's own column. It is nothing until the server says it
 * dictates, and then widens to the microphone as that fades in, narrowing
 * the buttons on both sides with it. The microphone stands whole at its
 * centre throughout, and takes no taps until there is room for it.
 */
function MicColumn({
  size,
  save,
  frame,
  tall,
  children
}: {
  size: number
  /** The buttons' height, which the bar has while there is no microphone. */
  save: number
  frame: string
  /** Given a function that answers how tall it stands now. */
  tall: React.Ref<() => number>
  children: React.ReactNode
}): React.ReactElement {
  const reduced = useMotionPreference(true)
  const here = drawn(children)
  const share = useSharedValue(here ? 1 : 0)
  const opacity = useSharedValue(here ? 1 : 0)
  const [ready, setReady] = useState(here)
  const came = useRef(here)
  const come = useCallback(() => {
    setReady(true)
  }, [])
  useLayoutEffect(() => {
    if (came.current === here) return
    came.current = here
    if (!here) {
      share.value = 0
      opacity.value = 0
      setReady(false)
      return
    }
    opacity.value = withTiming(1, { ...COME, duration: 160 })
    if (reduced) {
      share.value = 1
      setReady(true)
      return
    }
    share.value = withTiming(1, COME, done => {
      if (done === true) scheduleOnRN(come)
    })
  }, [here, reduced, share, opacity, come])
  const wide = useEasedNumber(size, frame)
  const low = useEasedNumber(save, frame)
  useImperativeHandle(
    tall,
    () => () => low.value + (wide.value - low.value) * share.value,
    [low, wide, share]
  )
  const column = useAnimatedStyle(() => ({
    width: wide.value * share.value,
    height: low.value + (wide.value - low.value) * share.value,
    marginLeft: -BAR_GAP * (1 - share.value),
    opacity: opacity.value
  }))
  // Drawn at its new size at once, it is scaled from the size it had.
  const scaled = useAnimatedStyle(() => ({
    transform: [{ scale: wide.value / size }]
  }))
  return (
    <Animated.View
      testID="Roster mic column"
      style={[
        { alignItems: 'center', justifyContent: 'center' },
        !ready && { pointerEvents: 'none' },
        column
      ]}
    >
      {here && (
        <Animated.View style={[{ flexShrink: 0 }, scaled]}>
          {children}
        </Animated.View>
      )}
    </Animated.View>
  )
}
