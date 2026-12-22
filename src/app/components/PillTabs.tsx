import React, { useEffect, useRef, useState } from 'react'
import {
  type LayoutChangeEvent,
  Pressable,
  ScrollView,
  type StyleProp,
  Text,
  View,
  type ViewStyle
} from 'react-native'
import Animated, {
  type BaseAnimationBuilder,
  interpolateColor,
  ReduceMotion,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { pillPadding } from '../theme/pill'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { useContentInset } from './contentInset'
import { EASE_OUT, useReorderedTransition } from './presenceMotion'
import { useLeaving } from './Reveal'
import { useMotionPreference } from './useMotionPreference'

/** The selected fill's cross-fade between the old pill and the new. */
export const PILL_FILL_MS = 160
/** A pill joining the strip grows its width in over this long. */
export const PILL_JOIN_MS = 220
/** A pill leaving the strip shrinks its width away, quicker. */
export const PILL_LEAVE_MS = 160
/** Under Reduce Motion a leaving pill fades where it stands. */
const PILL_FADE_OUT_MS = 120

export interface PillTab<Id extends string = string> {
  id: Id
  label: string
  /** Shown after the label, e.g. a count of videos. */
  badge?: string
}

export interface PillTabsProps<Id extends string = string> {
  tabs: Array<PillTab<Id>>
  selected: Id
  onSelect: (id: Id) => void
  /**
   * `compact` is the size, everywhere. It does **not** shrink the target: the
   * pressable keeps its 48px height and the pill is drawn inside it.
   *
   * `regular` is kept only so the difference has a name; nothing uses it.
   *
   * `small` is the Yes / Maybe / No capsule's size, for the filter rows
   * stacked under a screen's tabs: a 32px pill in a 44px target, Apple's
   * minimum, with 4px of the target on each side and no gap between pills,
   * so each target reaches the midpoint to the next.
   */
  size?: 'regular' | 'compact' | 'small'
  accessibilityLabel?: string
  /**
   * Run past the column's padding to the edges of the screen, with the first
   * pill still on the margin (`ContentInset`). On by default; off for a
   * strip that belongs inside a panel of its own.
   */
  bleed?: boolean
  /**
   * Smaller gaps for a long strip. Label padding and the 48px targets stay
   * the same; a strip scrolls instead of squeezing a label into its arcs.
   */
  dense?: boolean
  /**
   * No padding above or below the strip, for rows stacked under one another:
   * with `small` pills, two rows' targets meet at the midpoint between them.
   */
  stacked?: boolean
  /**
   * The strip's own style, after its bleed: `{ flexGrow: 0 }` keeps it to
   * its pills' width in a row beside something else.
   */
  style?: StyleProp<ViewStyle>
}

/**
 * The pill tab strip.
 *
 * The designs used this shape in four places and drew it four ways — a filled
 * dark pill on the team hub, an underline on the league hub, a bordered chip
 * for schedule filters, a segmented control on the game screen. Paul asked for
 * one of them, used everywhere, so this is it: the team hub's, because that is
 * the screen the palette came from.
 *
 * It scrolls sideways rather than wrapping or shrinking. Four tabs fit a phone;
 * a fifth would either wrap to a second line that looks like a mistake, or
 * squeeze the labels until they truncate. Scrolling keeps every tab the same
 * size whatever the window is doing. A strip that has five, such as a player's
 * page, is `dense`, so all five still fit a phone side by side.
 *
 * **One size, everywhere.** Paul picked the videos list's filter on
 * 2026-09-17 and asked for that exact pill on the team and division sections and
 * on a game's two halves. There was a `stretch` that shared a row out across
 * the width; nothing uses it now, so it is gone rather than left to be
 * rediscovered. A row that fills its width is a different control, and having
 * both was how the division page ended up drawing its sections and its filter
 * the same shape.
 */
export function PillTabs<Id extends string = string>(
  props: PillTabsProps<Id>
): React.ReactElement {
  const {
    tabs,
    selected,
    onSelect,
    size = 'compact',
    bleed = true,
    dense = false,
    stacked = false
  } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const inset = useContentInset()
  // Drawn into the column's padding, the strip reaches the screen's edges and
  // a swiped pill goes all the way out; padded by the same amount inside, its
  // first pill still starts on the margin with everything else.
  const reach =
    bleed && (inset.left > 0 || inset.right > 0)
      ? {
          strip: { marginLeft: -inset.left, marginRight: -inset.right },
          content: { paddingLeft: inset.left, paddingRight: inset.right }
        }
      : undefined

  const reduced = useMotionPreference(true)
  // The pills drawn: those given, and each one dropped kept in its place
  // while it leaves. Callers build `tabs` afresh each render, so the list is
  // kept while its pills read the same.
  const { entries, gone } = useLeaving(useSameTabs(tabs), tabKey)
  // The pills that stay slide to a new order, or fade there under Reduce
  // Motion. One that joins or leaves moves the rest by its own width.
  const layout = useReorderedTransition(useOrder(tabs), false)
  const gap =
    size === 'small' ? 0 : dense ? styles.rowDense.gap : styles.row.gap

  const row = (
    <View
      style={[
        styles.row,
        dense && styles.rowDense,
        size === 'small' && styles.rowSmall
      ]}
    >
      {entries.map(({ key, item: tab, shown, fresh }) => (
        <PillSlot
          key={key}
          shown={shown}
          fresh={fresh}
          reduced={reduced}
          layout={layout}
          gap={gap}
          onGone={() => {
            gone(key)
          }}
          selected={shown && tab.id === selected}
          render={progress => (
            <PillButton
              label={tab.label}
              badge={tab.badge}
              // A pill on its way out is no longer one of the tabs.
              role={shown ? 'tab' : 'none'}
              selected={tab.id === selected}
              selectedProgress={progress}
              size={size}
              dense={dense}
              onPress={() => {
                // A pill on its way out cannot be chosen.
                if (shown) onSelect(tab.id)
              }}
            />
          )}
        />
      ))}
    </View>
  )

  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      accessibilityRole="tablist"
      accessibilityLabel={props.accessibilityLabel}
      style={[reach?.strip, props.style]}
      contentContainerStyle={[
        styles.scrollContent,
        stacked && styles.scrollStacked,
        reach?.content
      ]}
    >
      {row}
    </ScrollView>
  )
}

const tabKey = (tab: PillTab): string => tab.id

/** `tabs`, or the last list given while it named the same pills the same way. */
function useSameTabs<Id extends string>(
  tabs: Array<PillTab<Id>>
): Array<PillTab<Id>> {
  const last = useRef(tabs)
  const same =
    last.current.length === tabs.length &&
    last.current.every(
      (tab, index) =>
        tab.id === tabs[index].id &&
        tab.label === tabs[index].label &&
        tab.badge === tabs[index].badge
    )
  const kept = same ? last.current : tabs
  useEffect(() => {
    last.current = kept
  })
  return kept
}

/** Names the order `tabs` are in, which one joining or leaving leaves alone. */
function useOrder(tabs: PillTab[]): string {
  const last = useRef({ ids: tabs.map(tabKey), order: 0 })
  const ids = tabs.map(tabKey)
  const before = last.current.ids.filter(id => ids.includes(id))
  const now = ids.filter(id => last.current.ids.includes(id))
  last.current = {
    ids,
    order:
      last.current.order +
      (before.some((id, index) => id !== now[index]) ? 1 : 0)
  }
  return String(last.current.order)
}

/**
 * One pill's place in the strip. Its fill and label cross-fade as it is
 * chosen or left (`selectedProgress`). A pill that joins a strip already
 * drawn grows its width, and the row's gap, from 0 as it fades in, the pills
 * after it going along through the layout; one that leaves stays where it was while its
 * width eases back to 0 as it fades, then is gone (`onGone`). Under Reduce
 * Motion each fades where it stands. While it grows or shrinks its pill is
 * laid out at its own width, out of flow, and clipped by the easing width.
 */
function PillSlot({
  shown,
  fresh,
  reduced,
  layout,
  gap,
  selected,
  onGone,
  render
}: {
  shown: boolean
  fresh: boolean
  reduced: boolean
  /** Its move to another place in the strip. */
  layout: BaseAnimationBuilder | undefined
  /** The row's gap, which comes and goes with it. */
  gap: number
  selected: boolean
  onGone: () => void
  render: (selectedProgress: SharedValue<number>) => React.ReactElement
}): React.ReactElement {
  const fill = useSharedValue(selected ? 1 : 0)
  useEffect(() => {
    fill.value = withTiming(selected ? 1 : 0, {
      duration: PILL_FILL_MS,
      easing: EASE_OUT,
      reduceMotion: ReduceMotion.Never
    })
  }, [fill, selected])

  const [mode, setMode] = useState<'settled' | 'joining' | 'leaving'>(
    fresh && shown ? 'joining' : 'settled'
  )
  if (!shown && mode !== 'leaving') setMode('leaving')
  if (shown && mode === 'leaving') setMode('joining')
  /** Its pill's own size, as last laid out. */
  const size = useRef<{ width: number; height: number } | undefined>(undefined)
  const [measured, setMeasured] = useState(false)
  const progress = useSharedValue(mode === 'joining' ? 0 : 1)
  const width = useSharedValue(0)
  const height = useSharedValue(0)
  const latestGone = useRef(onGone)
  latestGone.current = onGone
  const settle = (): void => {
    setMode('settled')
  }
  const leave = (): void => {
    latestGone.current()
  }
  useEffect(() => {
    if (mode === 'settled') return
    const known = size.current
    // Growing needs the pill's width first: its layout starts it.
    if (mode === 'joining' && !reduced && known == null) return
    if (known != null) {
      width.value = known.width
      height.value = known.height
    }
    const joining = mode === 'joining'
    progress.value = withTiming(
      joining ? 1 : 0,
      {
        duration: joining
          ? reduced
            ? PILL_FILL_MS
            : PILL_JOIN_MS
          : reduced
            ? PILL_FADE_OUT_MS
            : PILL_LEAVE_MS,
        easing: EASE_OUT,
        reduceMotion: ReduceMotion.Never
      },
      finished => {
        if (finished !== true) return
        scheduleOnRN(joining ? settle : leave)
      }
    )
    // `settle` and `leave` read only state setters and refs.
  }, [mode, reduced, measured, progress, width, height])

  const sized = !reduced && mode !== 'settled'
  const style = useAnimatedStyle(
    () =>
      sized
        ? {
            width: width.value * progress.value,
            marginLeft: gap * (progress.value - 1),
            height: height.value,
            opacity: progress.value
          }
        : { opacity: progress.value },
    [sized, gap]
  )
  const onLayout = (event: LayoutChangeEvent): void => {
    const { width: w, height: h } = event.nativeEvent.layout
    size.current = { width: w, height: h }
    if (!measured && mode === 'joining') setMeasured(true)
  }
  return (
    // A view that starts or stops easing is a new view: a phone keeps the
    // last size Reanimated wrote on a view for as long as it lives, and a
    // settled pill sizes to its own label again.
    <Animated.View
      key={mode}
      testID="pill-slot"
      layout={layout}
      pointerEvents={shown ? 'auto' : 'none'}
      accessibilityElementsHidden={!shown}
      aria-hidden={!shown}
      importantForAccessibility={shown ? 'auto' : 'no-hide-descendants'}
      style={[mode !== 'settled' && style, sized && { overflow: 'hidden' }]}
    >
      <View
        onLayout={onLayout}
        style={
          sized
            ? {
                position: 'absolute',
                left: 0,
                top: 0,
                width: size.current?.width
              }
            : undefined
        }
      >
        {render(fill)}
      </View>
    </Animated.View>
  )
}

export interface PillFaceProps {
  /**
   * Shrink the label, down to 0.8, to fit a fixed width. The padding stays
   * clear of the semicircular ends.
   */
  fitLabel?: boolean
  label: string
  badge?: string
  selected?: boolean
  size?: 'regular' | 'compact' | 'small'
  dense?: boolean
  /** Drawn before the label, inside the pill: a `ButtonIcon` or a vector. */
  icon?: React.ReactNode
  /**
   * A fill of its own, with a white label, in place of the selected and idle
   * colours: `live` red, `replay` green (a game hero's Live / Replay). The
   * size's height, padding, radius, shadow and label are kept.
   */
  tone?: 'live' | 'replay'
  /**
   * 0 idle, 1 selected: the fill and label colours follow it, so a strip
   * cross-fades between the pill left and the pill chosen (`PillTabs`).
   * Without it the pill draws `selected`'s colours as they are.
   */
  selectedProgress?: SharedValue<number>
}

/**
 * What a pill draws, without its target: `PillButton` wraps it in its own
 * pressable, and a `HeaderMenu` can wrap it as its trigger's face.
 */
export function PillFace({
  label,
  badge,
  selected = true,
  size = 'compact',
  dense = false,
  fitLabel = false,
  icon,
  tone,
  selectedProgress
}: PillFaceProps): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const toned =
    tone === 'live'
      ? styles.pillLive
      : tone === 'replay'
        ? styles.pillReplay
        : undefined
  const compact = size === 'compact'
  const small = size === 'small'
  const fading = selectedProgress != null && toned == null
  const Face = fading ? FadingPill : View
  const Label = fading ? FadingLabel : Text
  return (
    <Face
      testID="settings-pill-tab"
      progress={selectedProgress}
      style={[
        styles.pill,
        compact && styles.pillCompact,
        small && styles.pillSmall,
        dense && styles.pillDense,
        toned ?? (selected ? styles.pillActive : styles.pillIdle)
      ]}
    >
      {icon}
      <Label
        progress={selectedProgress}
        selectable={false}
        numberOfLines={1}
        adjustsFontSizeToFit={fitLabel}
        minimumFontScale={fitLabel ? 0.8 : undefined}
        style={[
          fitLabel && { flexShrink: 1 },
          styles.label,
          compact && styles.labelCompact,
          small && styles.labelSmall,
          toned != null
            ? styles.labelToned
            : selected
              ? styles.labelActive
              : styles.labelIdle
        ]}
      >
        {label}
      </Label>
      {badge != null && (
        <Text
          style={[
            styles.badge,
            selected ? styles.labelActive : styles.badgeIdle
          ]}
        >
          {badge}
        </Text>
      )}
    </Face>
  )
}

/** A pill's face whose fill follows `progress`, from idle to selected. */
function FadingPill({
  progress,
  style,
  ...rest
}: React.ComponentProps<typeof View> & {
  progress?: SharedValue<number>
}): React.ReactElement {
  const theme = useTheme()
  const idle = theme.pillBackground
  const active = theme.pillActiveBackground
  const fill = useAnimatedStyle(
    () => ({
      backgroundColor: interpolateColor(
        progress?.value ?? 1,
        [0, 1],
        [idle, active]
      )
    }),
    [idle, active, progress]
  )
  return <Animated.View {...rest} style={[style, fill]} />
}

/** A pill's label whose colour follows `progress`, from idle to selected. */
function FadingLabel({
  progress,
  style,
  ...rest
}: React.ComponentProps<typeof Text> & {
  progress?: SharedValue<number>
}): React.ReactElement {
  const theme = useTheme()
  const idle = theme.pillTextColor
  const active = theme.pillActiveTextColor
  const color = useAnimatedStyle(
    () => ({
      color: interpolateColor(progress?.value ?? 1, [0, 1], [idle, active])
    }),
    [idle, active, progress]
  )
  return <Animated.Text {...rest} style={[style, color]} />
}

/** The colour a pill's label takes, for an icon drawn beside it. */
export function usePillLabelColor(selected = true): string {
  const theme = useTheme()
  return selected ? theme.pillActiveTextColor : theme.pillTextColor
}

/** The shared pill used by camera-angle tabs and standalone actions. */
export function PillButton({
  label,
  badge,
  selected = true,
  size = 'compact',
  dense = false,
  fitLabel,
  role = 'button',
  onPress,
  disabled = false,
  accessibilityLabel = label,
  testID,
  icon,
  hitSlop,
  tone,
  selectedProgress
}: PillFaceProps & {
  /** `none`: drawn, but read as nothing (a tab leaving its strip). */
  role?: 'tab' | 'button' | 'none'
  onPress?: () => void
  disabled?: boolean
  accessibilityLabel?: string
  /** The pressable's own test id, for a pill that stands alone. */
  testID?: string
  /**
   * Draws the target only as tall as the pill, reaching this many points past
   * it, for a pill in a row of shorter buttons that must not grow the row.
   */
  hitSlop?: number
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const small = size === 'small'
  return (
    <Pressable
      accessibilityRole={role}
      accessibilityState={
        role === 'tab' ? { selected, disabled } : { disabled }
      }
      aria-selected={role === 'tab' ? selected : undefined}
      accessibilityLabel={accessibilityLabel}
      disabled={disabled}
      onPress={onPress}
      testID={testID}
      hitSlop={hitSlop}
      style={({ pressed }) => [
        styles.target,
        small && styles.targetSmall,
        hitSlop != null && styles.targetFlush,
        // A toned pill is an action, not a selected tab: it dims when pressed.
        pressed && (!selected || tone != null) && styles.targetPressed,
        disabled && styles.disabled
      ]}
    >
      <PillFace
        label={label}
        badge={badge}
        selected={selected}
        size={size}
        dense={dense}
        icon={icon}
        fitLabel={fitLabel}
        tone={tone}
        selectedProgress={selectedProgress}
      />
    </Pressable>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  scrollContent: {
    paddingHorizontal: theme.rem(theme.spaceXsRem),
    // Room for the shadow. Without it the strip's own overflow cuts the lift
    // off square, which looks like a rendering fault rather than a shadow.
    paddingVertical: theme.rem(theme.spaceXsRem)
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.rem(theme.spaceSmRem)
  },
  rowDense: {
    gap: theme.rem(theme.spaceXsRem)
  },
  // Small pills carry their spacing in their targets: no gap, so a tap
  // between two pills lands on the nearer one. The row is pulled out by a
  // target's side, so the first pill, not its target, starts on the margin.
  rowSmall: {
    gap: 0,
    marginHorizontal: theme.rem(-0.25)
  },
  scrollStacked: {
    paddingVertical: 0
  },
  // What the finger gets: 48 tall, which the spec asks for so a tab can be hit
  // one-handed while somebody is also holding a scorebook. It is transparent —
  // shrinking the pill is a drawing decision and must not shrink this.
  target: {
    minHeight: theme.rem(3),
    justifyContent: 'center'
  },
  // 44 tall, Apple's minimum, and 4 either side: half of the 8 between two
  // small pills, so neighbouring targets meet in the middle.
  targetSmall: {
    minHeight: theme.rem(2.75),
    paddingHorizontal: theme.rem(0.25)
  },
  // As tall as the pill; the target reaches past it by its hit slop instead.
  targetFlush: {
    minHeight: 0
  },
  disabled: {
    opacity: 0.5
  },
  targetPressed: {
    opacity: 0.85
  },
  // What the eye gets.
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: theme.rem(theme.spaceXsRem),
    minHeight: theme.rem(3),
    height: theme.rem(3),
    paddingHorizontal: pillPadding(theme.rem(3)),
    borderRadius: theme.radiusPill,
    // The same lift a button has, smaller to match the smaller shape: these
    // are buttons too, and a flat one beside a raised one reads as disabled.
    shadowColor: theme.buttonShadowColor,
    shadowOpacity: 1,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
    elevation: 2
  },
  pillCompact: {
    minHeight: theme.rem(2.25),
    height: theme.rem(2.25),
    paddingHorizontal: pillPadding(theme.rem(2.25))
  },
  // The RSVP capsule's: 32 tall, its 0.75rem label and 1.125rem sides.
  pillSmall: {
    minHeight: theme.rem(2),
    height: theme.rem(2),
    paddingHorizontal: theme.rem(1.125)
  },
  pillDense: {
    // Dense strips reduce their gaps, never the clearance around a label.
  },
  pillIdle: {
    backgroundColor: theme.pillBackground
  },
  pillPressed: {
    backgroundColor: theme.pillPressedBackground
  },
  pillActive: {
    backgroundColor: theme.pillActiveBackground
  },
  pillLive: {
    backgroundColor: theme.liveActionColor
  },
  pillReplay: {
    backgroundColor: theme.replayActionColor
  },
  label: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.9375),
    fontWeight: '600'
  },
  labelCompact: {
    fontSize: theme.rem(0.875)
  },
  labelSmall: {
    fontSize: theme.rem(0.75)
  },
  labelIdle: {
    color: theme.pillTextColor
  },
  labelActive: {
    color: theme.pillActiveTextColor
  },
  // White, as on the live pill: the fill is fixed, so the label is too.
  labelToned: {
    color: '#FFFFFF'
  },
  badge: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.75),
    fontWeight: '700'
  },
  badgeIdle: {
    color: theme.secondaryTextColor
  }
}))
