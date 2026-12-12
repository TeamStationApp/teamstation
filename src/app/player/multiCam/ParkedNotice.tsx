import React, { useEffect, useState } from 'react'
import { Text, View } from 'react-native'
import Animated, {
  cancelAnimation,
  Easing,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { cacheStyles, type Theme, useTheme } from '../../theme/ThemeContext'

const fadeCurve = Easing.inOut(Easing.quad)

/**
 * A first frame can arrive a moment before the animation's start time; that
 * negative progress stays at the start, as `CAPSULE_TIMING`'s does.
 */
function clamped(progress: number): number {
  'worklet'
  return fadeCurve(Math.min(1, Math.max(0, progress)))
}

/**
 * How the notice comes and goes: the app's fade for what appears over a view
 * (`AppNavCapsule.tsx`'s `FadeIn.duration(160)` and `FadeOut.duration(120)`),
 * on the curve Reanimated's `FadeIn` and `FadeOut` run, which eases to a stop
 * and never passes its end. It changes opacity only, so Reduce Motion keeps
 * it: there is no movement to drop.
 */
export const PARKED_FADE = {
  in: { duration: 160, easing: clamped, reduceMotion: ReduceMotion.Never },
  out: { duration: 120, easing: clamped, reduceMotion: ReduceMotion.Never }
}

/**
 * The notice over a picture with no footage to show at the moment: a dim
 * over the whole picture, its words (`tileNotice`) in the middle. The grids
 * draw it over a tile (`MultiCamView.tsx`, `MultiCamView.native.tsx`) and
 * the card over its picture (`PlayerSurface.tsx`), so the same moment reads
 * the same in each. It takes no press: the controls under and over it work
 * as they do without it.
 *
 * It is always rendered, with `text` null while there is a picture. It fades
 * in from nothing when `text` arrives and fades out, keeping its last words,
 * when `text` goes, drawing nothing once it is gone; nothing under it moves.
 * While it fades out it is no longer the notice (no `parkedNotice` test id)
 * and is hidden from assistive technology.
 *
 * `wordsEnd` is for a picture with a control in its middle (the card's play
 * or pause): the words end that far down the picture, above the control, so
 * the control never covers them. They stay there while the controls hide, so
 * nothing moves when they come and go. Unset, the words sit in the middle,
 * as on a grid tile, whose controls sit on the block of tiles.
 */
export function ParkedNotice(props: {
  text: string | null
  wordsEnd?: number | null
}): React.ReactElement | null {
  const { text, wordsEnd } = props
  const styles = getStyles(useTheme())
  const shown = text != null
  const [kept, setKept] = useState(text)
  if (text != null && text !== kept) setKept(text)
  const opacity = useSharedValue(0)
  const faded = useAnimatedStyle(() => ({ opacity: opacity.value }))
  useEffect(() => {
    if (shown) {
      opacity.value = withTiming(1, PARKED_FADE.in)
      return
    }
    opacity.value = withTiming(0, PARKED_FADE.out, finished => {
      'worklet'
      if (finished === true) scheduleOnRN(setKept, null)
    })
  }, [shown, opacity])
  useEffect(
    () => () => {
      cancelAnimation(opacity)
    },
    [opacity]
  )
  const drawn = text ?? kept
  if (drawn == null) return null
  return (
    <Animated.View
      testID={shown ? 'parkedNotice' : undefined}
      style={[styles.parked, faded]}
      pointerEvents="none"
      accessibilityElementsHidden={!shown}
      importantForAccessibility={shown ? 'auto' : 'no-hide-descendants'}
    >
      {wordsEnd != null ? (
        <View style={[styles.wordsAbove, { height: Math.max(0, wordsEnd) }]}>
          <Text style={styles.parkedText}>{drawn}</Text>
        </View>
      ) : (
        <Text style={styles.parkedText}>{drawn}</Text>
      )}
    </Animated.View>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  parked: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0, 0, 0, 0.55)'
  },
  // The words' row, from the picture's top down to `wordsEnd`, the words at
  // its foot.
  wordsAbove: {
    position: 'absolute',
    top: 0,
    right: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'flex-end'
  },
  parkedText: {
    color: '#ffffff',
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.8125),
    textAlign: 'center',
    paddingHorizontal: theme.rem(theme.spaceSmRem)
  }
}))
