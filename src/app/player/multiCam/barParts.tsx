import React from 'react'
import { Pressable, Text, View } from 'react-native'

import { ButtonIcon } from '../../components/ButtonIcon'
import type { IconName } from '../../components/Icon'
import { lstrings } from '../../locales/strings'
import { cacheStyles, type Theme, useTheme } from '../../theme/ThemeContext'
import { gameLabel, type WallSpan } from '../gameClock'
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
  /**
   * The stretches of wall-clock time this camera actually has pictures for,
   * in order: one for a recording that never stopped, and a gap in the strip
   * wherever it dropped out.
   */
  spans: WallSpan[]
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
   * The game's start on the wall (`GameClock.zeroMs`): the bar's times and
   * its slider's value are read from it (`barReading`). None for a lone
   * recording no clock places, which reads on its own media time.
   */
  zeroMs?: number | null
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

/** Where `ms` falls in the take, from 0 to 1. */
export function fractionOf(take: Window, ms: number): number {
  const span = Math.max(1, take.toMs - take.fromMs)
  return Math.min(1, Math.max(0, (ms - take.fromMs) / span))
}

/**
 * The share of the window under which a gap between two of a camera's spans
 * is not drawn: a fraction of a pixel on any track, so a flaky link's many
 * short drop-outs over a long game do not each become a view.
 */
export const MERGE_FRACTION = 1 / 1000

/**
 * The spans to draw on a track spanning `take`: those whose gap is under
 * `MERGE_FRACTION` of it joined, so a row has at most about a thousand
 * segments however many holes the camera has.
 */
export function drawnSpans(take: Window, spans: WallSpan[]): WallSpan[] {
  const least = Math.max(0, take.toMs - take.fromMs) * MERGE_FRACTION
  const drawn: WallSpan[] = []
  for (const [fromMs, toMs] of spans) {
    const last = drawn.at(-1)
    if (last != null && fromMs - last[1] < least)
      drawn[drawn.length - 1] = [last[0], Math.max(last[1], toMs)]
    else drawn.push([fromMs, toMs])
  }
  return drawn
}

/** Whether two bars' angles draw the same rows: by value, not identity. */
function sameAngles(a: BarAngle[], b: BarAngle[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  return a.every((angle, index) => {
    const other = b[index]
    return (
      angle.id === other.id &&
      angle.spans.length === other.spans.length &&
      angle.spans.every(
        ([fromMs, toMs], at) =>
          other.spans[at][0] === fromMs && other.spans[at][1] === toMs
      )
    )
  })
}

/**
 * Each camera's row of spans. Its own memoized component, given only the
 * window and the spans: the playhead's every move (a drag, at a frame a
 * time) draws the played part and the head again, not every span.
 */
const CoverageRows = React.memo(
  function CoverageRows(props: {
    fromMs: number
    toMs: number
    angles: BarAngle[]
  }): React.ReactElement {
    const { fromMs: start, toMs: end, angles } = props
    const take = { fromMs: start, toMs: end }
    const theme = useTheme()
    const styles = getBarStyles(theme)
    return (
      <>
        {angles.flatMap((angle, index) =>
          drawnSpans(take, angle.spans).map(([fromMs, toMs]) => (
            <View
              key={`${angle.id}:${fromMs}`}
              testID={`trackStrip-${angle.id}`}
              style={[
                styles.coverage,
                {
                  top: index * theme.rem(0.3125),
                  left: `${fractionOf(take, fromMs) * 100}%`,
                  width: `${(fractionOf(take, toMs) - fractionOf(take, fromMs)) * 100}%`
                }
              ]}
            />
          ))
        )}
      </>
    )
  },
  (before, after) =>
    before.fromMs === after.fromMs &&
    before.toMs === after.toMs &&
    sameAngles(before.angles, after.angles)
)

/**
 * The visible strip of the track: one line per camera, so what each was there
 * for is visible rather than discovered by scrubbing into an empty tile, the
 * part played, and the playhead. Each of a camera's spans is a `coverage`
 * segment on its row, so a hole reads as a gap in its strip.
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
      <CoverageRows fromMs={take.fromMs} toMs={take.toMs} angles={angles} />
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
  /** The picture is not in yet. */
  disabled?: boolean
  onPress: () => void
  onPressStateChange?: (pressed: boolean) => void
}): React.ReactElement {
  const styles = getBarStyles(useTheme())
  return (
    <Pressable
      testID="jumpToPresent"
      disabled={props.disabled}
      accessibilityState={{ disabled: props.disabled === true }}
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
 * Hidden it is faded out and takes no touch, so the corner is the top-right
 * square of the picture again.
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
    <View
      style={[
        styles.exit,
        {
          top: top + theme.rem(theme.spaceSmRem),
          right: right + theme.rem(theme.spaceSmRem),
          opacity: visible ? 1 : 0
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
    </View>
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

/**
 * The game clock's label (`gameClock.ts`): the signed time from the game's
 * start, `0:01:00` after it and `-1:00` before it. Beside `clock`, which
 * stays for a recording no clock places and its other uses.
 */
export { gameLabel }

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

/**
 * What the bar says: the time at the playhead and at the window's end, and
 * the slider's accessible value in whole seconds (`min`, `max`, `now`).
 *
 * On the game clock, the signed time from the game's start (`gameLabel`),
 * so the full screen reads as the card does and a moment before the start
 * reads, and is announced, as negative. A lone recording no clock places
 * (`zeroMs` none) reads on its own media time from the window's start
 * (`clock`), as the bar always did.
 */
export function barReading(
  take: Window,
  atMs: number,
  zeroMs: number | null | undefined
): { at: string; end: string; min: number; max: number; now: number } {
  const seconds = (ms: number): number => Math.round(ms / 1000)
  if (zeroMs == null) {
    return {
      at: clock(atMs - take.fromMs),
      end: clock(take.toMs - take.fromMs),
      min: 0,
      max: seconds(Math.max(1, take.toMs - take.fromMs)),
      now: seconds(atMs - take.fromMs)
    }
  }
  return {
    at: gameLabel(atMs - zeroMs),
    end: gameLabel(take.toMs - zeroMs),
    min: seconds(take.fromMs - zeroMs),
    max: seconds(take.toMs - zeroMs),
    now: seconds(atMs - zeroMs)
  }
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
