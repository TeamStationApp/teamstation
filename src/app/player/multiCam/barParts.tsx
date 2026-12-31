import React, { useEffect, useState } from 'react'
import {
  Platform,
  Pressable,
  Text,
  View,
  type ViewProps,
  type ViewStyle
} from 'react-native'
import Reanimated, { useAnimatedStyle } from 'react-native-reanimated'

import { ButtonIcon } from '../../components/ButtonIcon'
import type { IconName } from '../../components/Icon'
import {
  FADE_OUT_MS,
  useEasedOpacity,
  useEasedValue
} from '../../components/presenceMotion'
import { lstrings } from '../../locales/strings'
import { cacheStyles, type Theme, useTheme } from '../../theme/ThemeContext'
import { type PlacedIcon, placeIcons } from '../pressGrid'
import { intersects } from '../scoreboardOverlay/overlayLayout'
import type { Window } from '../wallClock'
import type { Rect } from './layout'
import { controlBlock, type PlayerLayout, videoBlock } from './playerLayout'

/**
 * What the two multi-camera bars share — the browser's and the phone's.
 *
 * A file of its own because a phone's `MultiCamBar.native.tsx` cannot import
 * from its web twin: Metro resolves the import back to the native sibling.
 */

/** Each button's height and least width, which sets the bar's own height. */
export const BUTTON_REM = 2.75

/**
 * How tall the bar stands, in rems: a button and the padding above and below
 * it. Anything that has to sit clear of the bar reads it here.
 */
export function barHeightRem(theme: Theme): number {
  return BUTTON_REM + 2 * theme.spaceXsRem
}

export interface BarAngle {
  id: string
  name: string
  /** The stretch of wall-clock time this camera actually covers. */
  fromMs: number
  toMs: number
}

/** The bar's left edge, width and distance up from the bottom. */
export interface BarFrame {
  left: number
  width: number
  bottom: number
}

export interface MultiCamBarProps {
  onJumpToPresent?: () => void
  onPressStateChange?: (pressed: boolean) => void
  window: Window
  atMs: number
  angles: BarAngle[]
  /**
   * Where the drawn track is, in the press layer's coordinates, whenever it
   * is laid out: a press on the bottom row of the press grid lands where the
   * finger is on it. The track takes no touch of its own.
   */
  onTrackRect?: (rect: Rect) => void
  /**
   * Where the bar goes: on the bottom of the block of videos, as wide as it,
   * in the view's coordinates (`controlBlock`). The whole width without it.
   */
  frame?: BarFrame
  /**
   * The keyboard's focus moving into the bar, which keeps it up while it is
   * in use there. The bar takes no pointer: the press grid's bottom row is
   * the scrub.
   */
  onInteract?: () => void
  /** Faded in when true, faded out and untouchable when false. */
  visible: boolean
}

const WEB_CONTROLS_MS = 250

/** How the controls come and go in a browser: the page's own transition. */
export const WEB_CONTROLS_FADE = {
  transitionProperty: 'opacity',
  transitionDuration: `${WEB_CONTROLS_MS}ms`,
  transitionTimingFunction: 'ease'
} as const

/**
 * A part of the player's controls, which come and go as one: the icons, the
 * ✕ and the bar fade over the same time, from wherever they are. In a
 * browser by `WEB_CONTROLS_FADE`, on a phone as its bar does.
 */
export function ControlsFade(
  props: ViewProps & { shown: boolean }
): React.ReactElement {
  const { shown, style, ...rest } = props
  if (Platform.OS !== 'web') return <EasedControls {...props} />
  // React Native's own styles name no transition; React Native Web's do.
  const css: ViewStyle & Record<string, unknown> = {
    ...WEB_CONTROLS_FADE,
    opacity: shown ? 1 : 0
  }
  return <View {...rest} style={[style, css]} />
}

function EasedControls(
  props: ViewProps & { shown: boolean }
): React.ReactElement {
  const { shown, style, ...rest } = props
  const fade = useEasedOpacity(shown ? 1 : 0)
  return <Reanimated.View {...rest} style={[style, fade]} />
}

/**
 * What stands `left` pixels left of its own place, beside a control, and
 * slides there and back with the controls' own timing.
 */
export function ControlsSlide(
  props: ViewProps & { left: number }
): React.ReactElement {
  const { left, style, ...rest } = props
  if (Platform.OS !== 'web') return <EasedSlide {...props} />
  const css: ViewStyle & Record<string, unknown> = {
    ...WEB_CONTROLS_FADE,
    transitionProperty: 'transform',
    transform: [{ translateX: -left }]
  }
  return <View {...rest} style={[style, css]} />
}

function EasedSlide(props: ViewProps & { left: number }): React.ReactElement {
  const { left, style, ...rest } = props
  const eased = useEasedValue(left)
  const slide = useAnimatedStyle(() => ({
    transform: [{ translateX: -eased.value }]
  }))
  return <Reanimated.View {...rest} style={[style, slide]} />
}

/**
 * True while a part of the controls is on the screen: from the moment it is
 * `shown` until it has faded out, and two frames more, since a fade starts a
 * frame or so after it is asked for.
 */
export function useControlsDrawn(shown: boolean): boolean {
  const [drawn, setDrawn] = useState(shown)
  useEffect(() => {
    if (shown) {
      setDrawn(true)
      return
    }
    if (!drawn) return
    const fadeMs = Platform.OS === 'web' ? WEB_CONTROLS_MS : FADE_OUT_MS
    const gone = setTimeout(() => {
      setDrawn(false)
    }, fadeMs + 34)
    return () => {
      clearTimeout(gone)
    }
  }, [shown, drawn])
  return shown || drawn
}

/** Where `ms` falls in the take, from 0 to 1. */
export function fractionOf(take: Window, ms: number): number {
  const span = Math.max(1, take.toMs - take.fromMs)
  return Math.min(1, Math.max(0, (ms - take.fromMs) / span))
}

/**
 * The visible strip of the track: one line per camera, so what each was there
 * for is visible rather than discovered by scrubbing into an empty tile, the
 * part played, and the playhead.
 */
export function TrackStrips(props: {
  take: Window
  atMs: number
  angles: BarAngle[]
}): React.ReactElement {
  const { take, atMs, angles } = props
  const theme = useTheme()
  const styles = getBarStyles(theme)
  return (
    <>
      {angles.map((angle, index) => (
        <View
          key={angle.id}
          style={[
            styles.coverage,
            {
              top: index * theme.rem(0.3125),
              left: `${fractionOf(take, angle.fromMs) * 100}%`,
              width: `${(fractionOf(take, angle.toMs) - fractionOf(take, angle.fromMs)) * 100}%`
            }
          ]}
        />
      ))}
      <View
        style={[styles.played, { width: `${fractionOf(take, atMs) * 100}%` }]}
      />
      <View
        style={[styles.head, { left: `${fractionOf(take, atMs) * 100}%` }]}
      />
    </>
  )
}

/**
 * One round button. An icon where the app has one, from the Material Symbols
 * font it ships: the ten-second arrows were characters (`⏴⏴`) that Android's
 * fonts do not have, and drew as two empty boxes there.
 */
export function BarButton(props: {
  label?: string
  icon?: IconName
  hint: string
  onPress: () => void
}): React.ReactElement {
  const styles = getBarStyles(useTheme())
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.hint}
      style={styles.button}
      onPress={props.onPress}
    >
      {props.icon != null ? (
        <ButtonIcon name={props.icon} size={1.25} color="#ffffff" />
      ) : (
        <Text style={styles.buttonText}>{props.label}</Text>
      )}
    </Pressable>
  )
}

/** Live-only chapter-forward control; hidden input belongs to the reveal layer. */
export function JumpToPresent(props: {
  visible: boolean
  onPress: () => void
  onPressStateChange?: (pressed: boolean) => void
}): React.ReactElement {
  const styles = getBarStyles(useTheme())
  return (
    <Pressable
      testID="jumpToPresent"
      accessibilityRole="button"
      accessibilityLabel={lstrings.angles_jump_present}
      accessibilityElementsHidden={!props.visible}
      importantForAccessibility={props.visible ? 'auto' : 'no-hide-descendants'}
      pointerEvents={props.visible ? 'auto' : 'none'}
      tabIndex={props.visible ? 0 : -1}
      style={styles.button}
      onPressIn={() => {
        if (props.visible) props.onPressStateChange?.(true)
      }}
      onPressOut={() => props.onPressStateChange?.(false)}
      onPress={() => {
        if (props.visible) props.onPress()
      }}
    >
      <View pointerEvents="none" style={{ transform: [{ rotate: '180deg' }] }}>
        <ButtonIcon name="skip_previous" size={1.25} color="#ffffff" />
      </View>
    </Pressable>
  )
}

/**
 * The way out: an ✕ in the top right corner, on the browser and the phone
 * alike, whichever way the screen is turned.
 *
 * It comes and goes with the controls — the bar, or the flash of a tap — so
 * the pictures have the corner to themselves the rest of the time, and
 * whatever a viewer did to call a control up shows them the way out too.
 * Hidden it fades out and takes no touch from then on, so the corner is the
 * top-right square of the picture again.
 */
export function ExitButton(props: {
  visible: boolean
  onPress: () => void
  onPressStateChange?: (pressed: boolean) => void
  /** How far down from the top, past a notch or a status bar. */
  top?: number
  right?: number
}): React.ReactElement {
  const { visible, onPress, top = 0, right = 0 } = props
  const theme = useTheme()
  const styles = getBarStyles(theme)
  return (
    <ControlsFade
      shown={visible}
      style={[
        styles.exit,
        {
          top: top + theme.rem(theme.spaceSmRem),
          right: right + theme.rem(theme.spaceSmRem)
        }
      ]}
      pointerEvents={visible ? 'box-none' : 'none'}
      accessibilityElementsHidden={!visible}
      importantForAccessibility={visible ? 'auto' : 'no-hide-descendants'}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={lstrings.angles_close}
        style={styles.exitButton}
        tabIndex={visible ? 0 : -1}
        onPressIn={() => {
          if (visible) props.onPressStateChange?.(true)
        }}
        onPressOut={() => props.onPressStateChange?.(false)}
        onPress={() => {
          if (visible) onPress()
        }}
      >
        <ButtonIcon name="close">
          <Text style={styles.buttonText}>✕</Text>
        </ButtonIcon>
      </Pressable>
    </ControlsFade>
  )
}

/**
 * How much of the top right corner the ✕ takes, in pixels from the edge:
 * what the Slow Mo pill steps left by while the ✕ is showing.
 */
export function exitClearance(theme: Theme): number {
  return theme.rem(BUTTON_REM + theme.spaceSmRem)
}

/** The way out's side, square. */
export function exitSize(theme: Theme): number {
  return theme.rem(BUTTON_REM)
}

/**
 * Where the way out's top goes, in the screen's coordinates: at `spot`, the
 * top right of the area it is kept inside, unless the board or its box score
 * reaches there — upright, and sideways with two angles, the board's right
 * end does, and the ✕ hid its count — in which case `gap` under them.
 */
export function exitTopClear(
  spot: Rect,
  covers: Array<Rect | null>,
  gap: number
): number {
  let y = spot.y
  for (let moved = true; moved;) {
    moved = false
    for (const cover of covers) {
      if (cover == null || !intersects({ ...spot, y }, cover)) continue
      y = cover.y + cover.h + gap
      moved = true
    }
  }
  return y
}

/** `1:04:11` into the take, counted from when the first camera started. */
export function clock(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  const pad = (value: number): string => String(value).padStart(2, '0')
  return hours > 0
    ? `${hours}:${pad(minutes)}:${pad(seconds)}`
    : `${minutes}:${pad(seconds)}`
}

export const getBarStyles = cacheStyles((theme: Theme) => ({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.rem(theme.spaceXsRem),
    paddingHorizontal: theme.rem(theme.spaceSmRem),
    paddingVertical: theme.rem(theme.spaceXsRem),
    // Dark enough to read a white clock against a sunlit outfield. At 55% the
    // times and the coverage strips vanished wherever a bright picture ran
    // underneath them, which on a four-up grid is most of the width.
    backgroundColor: 'rgba(0, 0, 0, 0.82)'
  },
  time: {
    color: '#ffffff',
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.75),
    minWidth: theme.rem(3.5),
    textAlign: 'center',
    textShadowColor: 'rgba(0, 0, 0, 0.9)',
    textShadowRadius: 3
  },
  coverage: {
    position: 'absolute',
    height: theme.rem(0.1875),
    borderRadius: theme.rem(0.125),
    backgroundColor: 'rgba(255, 255, 255, 0.55)'
  },
  played: {
    position: 'absolute',
    bottom: theme.rem(0.25),
    height: theme.rem(0.25),
    borderRadius: theme.rem(0.125),
    backgroundColor: theme.activeColor
  },
  head: {
    position: 'absolute',
    bottom: 0,
    width: theme.rem(0.75),
    height: theme.rem(0.75),
    marginLeft: theme.rem(-0.375),
    borderRadius: theme.rem(0.375),
    backgroundColor: '#ffffff'
  },
  button: {
    minWidth: theme.rem(BUTTON_REM),
    height: theme.rem(BUTTON_REM),
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: theme.rem(BUTTON_REM / 2),
    paddingHorizontal: theme.rem(theme.spaceXsRem),
    backgroundColor: 'rgba(255, 255, 255, 0.12)'
  },
  exit: {
    position: 'absolute',
    // Over the pictures, the flash and the bar.
    zIndex: 7
  },
  exitButton: {
    width: theme.rem(BUTTON_REM),
    height: theme.rem(BUTTON_REM),
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: theme.rem(BUTTON_REM / 2),
    // On the picture rather than on the bar's dark strip, so darker than
    // the bar's buttons to read against a bright outfield.
    backgroundColor: 'rgba(0, 0, 0, 0.6)'
  },
  buttonText: {
    color: '#ffffff',
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.9375)
  }
}))

/** Where the full-screen player's controls go, on either grid. */
export interface GridControls {
  /** The block of videos, kept inside the safe area: the press grid's box. */
  block: Rect
  /** The space the controls keep from the block's edges. */
  gap: number
  /** The controls group's icons, clear of the board and its box. */
  icons: PlacedIcon[]
  /** The ✕'s top: the block's top right, or under a board that reaches it. */
  exitTop: number
  /** How far the block's right edge is in from the view's. */
  blockRight: number
}

/**
 * The controls on the block of videos (`videoBlock`), the same for the
 * browser's grid and the phone's: the press grid's box, the icons' places,
 * and the ✕'s, all in the coordinates the tiles are laid out in.
 */
export function gridControls(
  theme: Theme,
  layout: PlayerLayout,
  safe: Rect,
  width: number,
  zoomed: number | null
): GridControls {
  const block = controlBlock(
    videoBlock(layout.tiles, zoomed != null && zoomed >= 0 ? zoomed : null) ??
      safe,
    safe
  )
  const gap = theme.rem(theme.spaceSmRem)
  const covers = [layout.board, layout.box]
  const exitTop = exitTopClear(
    {
      x: block.x + block.w - gap - exitSize(theme),
      y: block.y + gap,
      w: exitSize(theme),
      h: exitSize(theme)
    },
    covers,
    gap
  )
  const size = exitSize(theme)
  return {
    block,
    gap,
    icons: [
      ...placeIcons(
        block,
        theme.rem(3),
        covers,
        theme.rem(theme.spaceXsRem),
        false,
        // The sound level with the ✕, wherever the board has put it.
        { x: gap + size / 2, y: exitTop - block.y + size / 2 }
      ),
      // The ✕, where it is drawn: the way out is a press on it, wherever
      // the board has put it.
      {
        zone: 'corner',
        x: block.x + block.w - gap - size / 2,
        y: exitTop + size / 2,
        r: size / 2
      }
    ],
    exitTop,
    blockRight: width - (block.x + block.w)
  }
}
