import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef
} from 'react'
import { type GestureResponderEvent, Pressable, Text, View } from 'react-native'
import Animated, {
  interpolateColor,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import type { PlanCell } from '../../../common/gamePlan'
import { ButtonIcon } from '../../components/ButtonIcon'
import { EASE_OUT } from '../../components/presenceMotion'
import { useEased } from '../../components/useEased'
import { useMotionPreference } from '../../components/useMotionPreference'
import { lstrings } from '../../locales/strings'
import { DEFENSE_LOCATIONS, fieldLocations } from '../DefensiveField'
import { DefensiveFieldArt } from '../DefensiveFieldArt'
import { measureRosterView } from '../RosterDragContext'
import { useScoringSheetTheme } from '../scoringSheetTheme'
import type { Position } from '../scoringTypes'
import {
  enlargedRect,
  type PickerTarget,
  type PlanPoint,
  type PlanRect
} from './planGesture'
import { PLAN_PICKER_HEIGHT, PLAN_PICKER_WIDTH } from './planLayout'
import { CrossFade, useIsLeaving } from './planMotion'

const AnimatedPressable = Animated.createAnimatedComponent(Pressable)
const AnimatedText = Animated.createAnimatedComponent(Text)

/** How small the card is as it leaves its cell, and as it goes back to it. */
const SMALL = 0.9
// The card picks its motion from the viewer's setting itself
// (`useMotionPreference`), so Reanimated must not skip it as well.
const COME = {
  duration: 160,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}
const GO = { ...COME, duration: 120 }

/** The card's border, padding, title row, field and row of DH, EH and Bench. */
const BORDER = 1
const PADDING = 10
const TITLE_HEIGHT = 28
const GAP = 8
const OTHERS_HEIGHT = 30
export const PICKER_FIELD_HEIGHT =
  PLAN_PICKER_HEIGHT - 2 * PADDING - TITLE_HEIGHT - OTHERS_HEIGHT - 2 * GAP
/** The field on a card `width` wide. */
export const pickerFieldWidth = (width: number): number => width - 2 * PADDING
const FIELD_TOP = PADDING + TITLE_HEIGHT + GAP
const OTHERS_TOP = FIELD_TOP + PICKER_FIELD_HEIGHT + GAP
/**
 * A position's chip. Rows are 16% of the field apart and P and C 17%, so at
 * this height no two chips of one column touch.
 */
export const CHIP_WIDTH = 44
export const CHIP_HEIGHT = 26
const BENCH_WIDTH = 64
/** How long a finger rests on a target before its enlarged box shows. */
export const PICKER_HOLD_MS = 300

/**
 * The field art's mound and bases, in percent of its 360 × 240 view box:
 * the mound's circle and the centres of the 1B, 2B and 3B bags.
 */
export const FIELD_ART = {
  mound: [50, 60],
  first: [(269 / 360) * 100, (136 / 240) * 100],
  second: [50, 40],
  third: [(91 / 360) * 100, (136 / 240) * 100]
} as const satisfies Record<string, readonly [number, number]>

/** Half a chip's diagonal: how far the infielders slide along the paths. */
export const CHIP_SLIDE = Math.hypot(CHIP_WIDTH, CHIP_HEIGHT) / 2

/**
 * The picker's own places for the positions, in percent of a field
 * `fieldWidth` by `fieldHeight` points: the Defense tab's, but P on the
 * mound, 1B and 2B slid up and left along the path from first base to
 * second, and 3B and SS up and right along the path from third base to
 * second, each by half a chip's diagonal. The slide is measured in points,
 * so each axis goes back to percent by its own length. `base` is the
 * Defense tab's places it starts from: the nine's, or a ten-fielder field's.
 */
export function pickerLocations(
  fieldWidth: number,
  fieldHeight: number,
  base: Record<Position, readonly [number, number]> = DEFENSE_LOCATIONS
): Record<Position, readonly [number, number]> {
  const slide = (
    from: readonly [number, number],
    to: readonly [number, number],
    [x, y]: readonly [number, number]
  ): readonly [number, number] => {
    const dx = ((to[0] - from[0]) * fieldWidth) / 100
    const dy = ((to[1] - from[1]) * fieldHeight) / 100
    const length = Math.hypot(dx, dy)
    return [
      x + (((CHIP_SLIDE * dx) / length) * 100) / fieldWidth,
      y + (((CHIP_SLIDE * dy) / length) * 100) / fieldHeight
    ]
  }
  const { mound, first, second, third } = FIELD_ART
  return {
    ...base,
    P: mound,
    '1B': slide(first, second, base['1B']),
    '2B': slide(first, second, base['2B']),
    '3B': slide(third, second, base['3B']),
    SS: slide(third, second, base.SS)
  }
}
/** The places on the full-width card. */
export const PICKER_LOCATIONS = pickerLocations(
  pickerFieldWidth(PLAN_PICKER_WIDTH),
  PICKER_FIELD_HEIGHT
)
/** The values that do not field, in the row under the field: Bench is blank. */
const OTHERS: ReadonlyArray<{ value: PlanCell; label: string }> = [
  { value: 'DH', label: 'DH' },
  { value: 'EH', label: 'EH' },
  { value: '', label: lstrings.plan_bench }
]

/**
 * Where a target is drawn on a card whose field is `fieldWidth` wide, inside
 * the card's border: a position at its place on the field, DH and EH at the
 * left of the row under it and Bench at its right.
 */
export function targetRect(
  target: PlanCell,
  fieldWidth: number,
  locations: Record<Position, readonly [number, number]>
): PlanRect {
  if (target === '')
    return {
      x: PADDING + fieldWidth - BENCH_WIDTH,
      y: OTHERS_TOP,
      width: BENCH_WIDTH,
      height: OTHERS_HEIGHT
    }
  if (target === 'DH' || target === 'EH')
    return {
      x: PADDING + (target === 'DH' ? 0 : CHIP_WIDTH + GAP),
      y: OTHERS_TOP,
      width: CHIP_WIDTH,
      height: OTHERS_HEIGHT
    }
  const [x, y] = locations[target]
  return {
    x: PADDING + (fieldWidth * x) / 100 - CHIP_WIDTH / 2,
    y: FIELD_TOP + (PICKER_FIELD_HEIGHT * y) / 100 - CHIP_HEIGHT / 2,
    width: CHIP_WIDTH,
    height: CHIP_HEIGHT
  }
}

const pointOf = (event: GestureResponderEvent): PlanPoint => ({
  x: event.nativeEvent.pageX,
  y: event.nativeEvent.pageY
})

/**
 * The small field the plan assigns from: the team's positions (`positions`)
 * over the Defense tab's field, P on the mound and the infielders slid along their base
 * paths, with DH, EH and Bench in a row beneath. The cell's own value is
 * lit, and so is the target under a finger dragging onto it, which an
 * enlarged box, drawn above it, shows clear of the finger. A tap writes a
 * target; a hold on one shows its enlarged box (`onHold`), and letting go
 * writes it. The targets report where they are in the window, for a
 * phone's hold-and-drag, as the card is laid out and whenever `measureRef`
 * asks.
 *
 * The card fades in as it grows the last tenth of its size from `origin`, its
 * cell, and goes back the same way once it is no longer `shown`, taking no
 * taps. Its targets are told from its place at rest, so a drag that starts
 * while it grows lands on the one it is over. With Reduce Motion on it only
 * fades.
 */
export function PlanFieldPicker({
  title,
  positions,
  value,
  over: overNow,
  width = PLAN_PICKER_WIDTH,
  shown = true,
  origin,
  onGone,
  onPick,
  onClose,
  onHold,
  onHoldEnd,
  onTargets,
  measureRef
}: {
  title: string
  /** The positions the team fields, one target each. */
  positions: readonly Position[]
  value: PlanCell
  over?: PlanCell | null
  width?: number
  /** Off once it is closed: it then leaves, and says when it has gone. */
  shown?: boolean
  /** Its cell, from the card's own top left. */
  origin?: PlanPoint
  onGone?: () => void
  onPick: (value: PlanCell) => void
  onClose: () => void
  /** A finger held on a target, where it is in the window. */
  onHold?: (target: PlanCell, point: PlanPoint) => void
  /** A held target let go of. */
  onHoldEnd?: () => void
  onTargets?: (targets: PickerTarget[]) => void
  measureRef?: React.RefObject<(() => Promise<PickerTarget[]>) | null>
}): React.ReactElement {
  const theme = useScoringSheetTheme()
  const surface = theme.scoringSurface
  const reduced = useMotionPreference(true)
  const over = shown ? overNow : undefined
  const card = useRef<React.ComponentRef<typeof View>>(null)
  const fieldWidth = pickerFieldWidth(width)
  const base = fieldLocations(positions)
  const locations = useMemo(
    () => pickerLocations(fieldWidth, PICKER_FIELD_HEIGHT, base),
    [fieldWidth, base]
  )
  const reported = useRef(onTargets)
  reported.current = onTargets
  const ended = useRef(onGone)
  ended.current = onGone
  const targets = useCallback(async (): Promise<PickerTarget[]> => {
    const at = await measureRosterView(card.current)
    return [...positions, ...OTHERS.map(({ value }) => value)].map(target => {
      const rect = targetRect(target, fieldWidth, locations)
      return {
        value: target,
        rect: {
          ...rect,
          x: at.x + BORDER + rect.x,
          y: at.y + BORDER + rect.y
        }
      }
    })
  }, [fieldWidth, locations, positions])
  useEffect(() => {
    if (measureRef == null || !shown) return
    measureRef.current = targets
    return () => {
      // The next cell's card may have taken its place already.
      if (measureRef.current === targets) measureRef.current = null
    }
  }, [measureRef, targets, shown])
  const measure = useCallback((): void => {
    const report = reported.current
    if (report == null) return
    targets()
      .then(report)
      .catch(() => undefined)
  }, [targets])
  const gone = useCallback(() => {
    ended.current?.()
  }, [])
  const open = useSharedValue(0)
  useLayoutEffect(() => {
    open.value = shown
      ? withTiming(1, COME)
      : withTiming(0, GO, done => {
          if (done === true) scheduleOnRN(gone)
        })
  }, [shown, open, gone])
  const grown = useAnimatedStyle(
    () => ({
      opacity: open.value,
      transform: [{ scale: reduced ? 1 : SMALL + (1 - SMALL) * open.value }]
    }),
    [reduced, open]
  )
  const chip = (
    target: PlanCell,
    label: string,
    size: { width: number; height: number }
  ): React.ReactElement => (
    <Chip
      testID={
        shown ? `Plan pick ${target === '' ? 'bench' : target}` : undefined
      }
      target={target}
      label={label}
      size={size}
      lit={over === target}
      chosen={value === target}
      onPress={() => {
        if (shown) onPick(target)
      }}
      onLongPress={event => {
        if (shown) onHold?.(target, pointOf(event))
      }}
      onPressOut={() => {
        if (shown) onHoldEnd?.()
      }}
    />
  )
  // The held or hovered target, half as large again, above it: only drawn,
  // so it never takes a touch from the targets it covers.
  const enlarged =
    over == null
      ? undefined
      : enlargedRect(targetRect(over, fieldWidth, locations), {
          x: 0,
          y: 0,
          width: width - 2 * BORDER,
          height: PLAN_PICKER_HEIGHT - 2 * BORDER
        })
  const look = (
    <Animated.View
      // One on its way out has given its names to the next.
      testID={shown ? 'Plan field picker' : undefined}
      style={[
        {
          width,
          height: PLAN_PICKER_HEIGHT,
          transformOrigin:
            origin == null ? undefined : `${origin.x}px ${origin.y}px`,
          padding: PADDING,
          gap: GAP,
          borderRadius: 12,
          borderWidth: BORDER,
          borderColor: surface.border,
          backgroundColor: surface.canvas,
          shadowColor: '#000000',
          shadowOpacity: 0.45,
          shadowRadius: 14,
          shadowOffset: { width: 0, height: 6 },
          elevation: 8
        },
        grown
      ]}
    >
      <View
        style={{
          height: TITLE_HEIGHT,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8
        }}
      >
        <View
          style={{
            width: 8,
            height: 8,
            borderRadius: 4,
            backgroundColor: surface.accent
          }}
        />
        <Text
          accessibilityRole="header"
          numberOfLines={1}
          style={{
            flex: 1,
            color: surface.text,
            fontFamily: theme.semiBoldTextFont,
            fontSize: 14
          }}
        >
          {title}
        </Text>
        <Pressable
          testID={shown ? 'Plan picker close' : undefined}
          accessibilityRole="button"
          accessibilityLabel={lstrings.plan_close_picker}
          hitSlop={8}
          onPress={() => {
            if (shown) onClose()
          }}
          style={{
            width: TITLE_HEIGHT,
            height: TITLE_HEIGHT,
            alignItems: 'center',
            justifyContent: 'center'
          }}
        >
          <ButtonIcon name="close" size={1.25} color={surface.secondaryText} />
        </Pressable>
      </View>
      <View
        style={{
          width: fieldWidth,
          height: PICKER_FIELD_HEIGHT,
          borderRadius: 8,
          overflow: 'hidden',
          backgroundColor: surface.idle
        }}
      >
        <DefensiveFieldArt />
        {positions.map(position => {
          const [x, y] = locations[position]
          return (
            <View
              key={position}
              style={{
                position: 'absolute',
                left: (fieldWidth * x) / 100 - CHIP_WIDTH / 2,
                top: (PICKER_FIELD_HEIGHT * y) / 100 - CHIP_HEIGHT / 2
              }}
            >
              {chip(position, position, {
                width: CHIP_WIDTH,
                height: CHIP_HEIGHT
              })}
            </View>
          )
        })}
      </View>
      <View
        style={{
          height: OTHERS_HEIGHT,
          flexDirection: 'row',
          alignItems: 'center',
          gap: GAP
        }}
      >
        {OTHERS.map(({ value: target, label }) => (
          <React.Fragment key={label}>
            {target === '' && <View style={{ flex: 1 }} />}
            {chip(target, label, {
              width: target === '' ? BENCH_WIDTH : CHIP_WIDTH,
              height: OTHERS_HEIGHT
            })}
          </React.Fragment>
        ))}
      </View>
      <CrossFade
        swapKey={over == null ? 'none' : `target ${over}`}
        style={{
          position: 'absolute',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          pointerEvents: 'none'
        }}
      >
        {over != null && enlarged != null && (
          <Enlarged at={enlarged}>
            {over === '' ? lstrings.plan_bench : over}
          </Enlarged>
        )}
      </CrossFade>
    </Animated.View>
  )
  return (
    <View
      ref={card}
      collapsable={false}
      aria-hidden={!shown}
      onLayout={measure}
      style={{
        width,
        height: PLAN_PICKER_HEIGHT,
        pointerEvents: shown ? undefined : 'none'
      }}
    >
      {look}
    </View>
  )
}

/**
 * One target: its colours ease as a finger lights it, or it is chosen, and
 * its border as a finger does.
 */
function Chip({
  testID,
  target,
  label,
  size,
  lit,
  chosen,
  onPress,
  onLongPress,
  onPressOut
}: {
  testID?: string
  target: PlanCell
  label: string
  size: { width: number; height: number }
  lit: boolean
  chosen: boolean
  onPress: () => void
  onLongPress: (event: GestureResponderEvent) => void
  onPressOut: () => void
}): React.ReactElement {
  const theme = useScoringSheetTheme()
  const surface = theme.scoringSurface
  const bench = target === ''
  const red = surface.badges.red
  const border = bench ? red.border : surface.inputBorder
  const fill = bench ? red.background : surface.input
  const words = bench ? red.text : surface.text
  const { accent, active, activeText } = surface
  const on = useEased(lit || chosen)
  const under = useEased(lit)
  const box = useAnimatedStyle(
    () => ({
      borderWidth: 1 + under.value,
      borderColor: interpolateColor(on.value, [0, 1], [border, accent]),
      backgroundColor: interpolateColor(on.value, [0, 1], [fill, active])
    }),
    [on, under, border, accent, fill, active]
  )
  const text = useAnimatedStyle(
    () => ({
      color: interpolateColor(on.value, [0, 1], [words, activeText])
    }),
    [on, words, activeText]
  )
  return (
    <AnimatedPressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: chosen }}
      aria-selected={chosen}
      hitSlop={{ top: 2, bottom: 2, left: 4, right: 4 }}
      delayLongPress={PICKER_HOLD_MS}
      onPress={onPress}
      onLongPress={onLongPress}
      onPressOut={onPressOut}
      style={[
        {
          ...size,
          alignItems: 'center',
          justifyContent: 'center',
          borderRadius: 6
        },
        box
      ]}
    >
      <AnimatedText
        selectable={false}
        numberOfLines={1}
        style={[{ fontFamily: theme.semiBoldTextFont, fontSize: 13 }, text]}
      >
        {label}
      </AnimatedText>
    </AnimatedPressable>
  )
}

/** The larger copy of the target under the finger, drawn clear above it. */
function Enlarged({
  at,
  children
}: {
  at: PlanRect
  children: string
}): React.ReactElement {
  const theme = useScoringSheetTheme()
  const surface = theme.scoringSurface
  const leaving = useIsLeaving()
  return (
    <View
      testID={leaving ? undefined : 'Plan pick enlarged'}
      style={{
        position: 'absolute',
        left: at.x,
        top: at.y,
        width: at.width,
        height: at.height,
        pointerEvents: 'none',
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: 9,
        borderWidth: 2,
        borderColor: surface.accent,
        backgroundColor: surface.active,
        shadowColor: '#000000',
        shadowOpacity: 0.45,
        shadowRadius: 8,
        shadowOffset: { width: 0, height: 4 },
        elevation: 10
      }}
    >
      <Text
        selectable={false}
        numberOfLines={1}
        style={{
          color: surface.activeText,
          fontFamily: theme.semiBoldTextFont,
          fontSize: 20
        }}
      >
        {children}
      </Text>
    </View>
  )
}
