import React, { useRef } from 'react'
import {
  type StyleProp,
  useWindowDimensions,
  View,
  type ViewStyle
} from 'react-native'
import Animated, {
  type SharedValue,
  useAnimatedStyle,
  useSharedValue
} from 'react-native-reanimated'

import { COMPACT_PILL_REM } from '../theme/pill'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { Badge } from './Badge'
import { COMPACT_BUTTON_HEIGHT } from './Button'
import { type Follow, FollowButton } from './FollowButton'
import { InPlaceFade } from './InPlaceFade'
import { KindPill } from './KindPill'
import { Reveal } from './Reveal'
import { SettingsGear } from './SettingsGear'
import { SlideSlot } from './SlideSlot'
import { usePaneWidth } from './useBreakpoint'
import { useMotionPreference } from './useMotionPreference'

/** `SettingsGear`'s press target, and the disc drawn at its top right. */
const TARGET_REM = 3
const DISC_REM = 2
/** The place's height, as `Badge` draws it. */
const PLACE_REM = 1.5
/** The smallest tile a hero card has: its row is never lower. */
const TILE_REM = 2.25
/**
 * The narrowest pane with room for the place, the kind pill and the gear in
 * one row, on a team's card with its tile: this much, and as much again for
 * each step of text size as the two pills' words take ("22nd Place", "Team").
 */
const BESIDE_REM = 14.5
const BESIDE_WORDS_REM = 6.3
/** The room Follow's shadow needs around it: twice its blur, and its offset. */
const SHADOW_ROOM = 20
/**
 * How much further left the boxes under the kind pill reach, over the name's
 * end: a pill leaving one may be wider than those that stay.
 */
const REACH_REM = 4

export interface HeroGear {
  /** Whether this viewer has the gear now: off, it slides away. */
  shown: boolean
  label: string
  onPress?: () => void
  testID?: string
}

export interface HeroControlsProps {
  kind: React.ComponentProps<typeof KindPill>['label']
  /** Where it stands in its standings, as worded: "1st Place". */
  place?: string
  /**
   * The place goes before the kind pill, rather than under it, where the pane
   * is wide enough for the text size: elsewhere the gear would leave the card.
   */
  placeBeside?: boolean
  /** Follow, for a visitor (`useFollowing`). */
  follow?: Follow
  /** Always given: `shown` alone opens and closes its slot. */
  gear: HeroGear
  testID?: string
}

/**
 * What a hero card holds at its top right: the place, the kind pill, then the
 * settings gear, their top edges level, with one gap between two pills and
 * between the last pill and the gear's disc. Under the kind pill go a visitor's
 * Follow and the place, for somebody with no gear or on a pane too narrow for
 * it: beside the kind they would leave a long name too little room on a phone,
 * or put the gear past the card's edge.
 *
 * The name beside it is laid out once for each change. The row takes its
 * settled width in the render that shows or hides the gear, and moves inside
 * that width as the gear's slot slides.
 *
 * On a card already showing, what comes, goes or changes fades from its right
 * edge, and under the kind pill its box eases to its height. One that leaves is
 * out of the row at once, so it takes no width.
 */
export function HeroControls({
  kind,
  place,
  placeBeside: asksBeside = false,
  follow,
  gear,
  testID
}: HeroControlsProps): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const pane = usePaneWidth()
  const { fontScale } = useWindowDimensions()
  const placeBeside =
    asksBeside && pane >= theme.rem(BESIDE_REM + BESIDE_WORDS_REM * fontScale)
  const gap = theme.rem(theme.spaceSmRem)
  // What an open gear adds to the row: its disc and the gap before it.
  const room = theme.rem(DISC_REM) + gap
  // Not from the sheet: a style given with it, as `Reveal` gives its own,
  // would come before those of the sheet.
  const inner = { paddingLeft: theme.rem(REACH_REM) }
  const reduced = useMotionPreference(true)
  // As the gear changes places with what is under the kind pill, the slot holds
  // the row's height: two heights easing apart would take the lines below back
  // and forth. As the gear leaves, that is the height the row will settle at,
  // a Follow still asked for included, so that nothing more moves when it comes;
  // if none does, the height goes. A closed slot then adds nothing to the row.
  const under =
    (place != null && !placeBeside) ||
    (follow?.shown === true && follow.following != null)
  const coming = under || follow?.asking === true
  const last = useRef({ gear: gear.shown, under, keepsHeight: false })
  const { gear: had, under: stood, keepsHeight: kept } = last.current
  const keepsHeight = gear.shown
    ? had
      ? kept
      : kept || under || stood
    : coming && (had || kept)
  last.current = { gear: gear.shown, under, keepsHeight }
  const above = theme.rem(theme.spaceXsRem)
  const stack =
    theme.rem(COMPACT_PILL_REM) +
    (place != null && !placeBeside ? above + theme.rem(PLACE_REM) : 0) +
    // One whose answer never came takes none.
    (follow?.shown === true && (follow.asking || follow.following != null)
      ? above + COMPACT_BUTTON_HEIGHT
      : 0)
  const target = theme.rem(TARGET_REM)
  const heldHeight = keepsHeight
    ? Math.max(target, gear.shown ? 0 : stack)
    : undefined
  const progress = useSharedValue(gear.shown ? 1 : 0)
  // The slot adds `room * progress`; this takes as much away on each frame, so
  // the row is as wide as its padding made it all along.
  const settled = useAnimatedStyle(() => ({
    marginLeft: -room * progress.value
  }))
  // Set in the same frame as the row's padding, where the slot opens at once;
  // kept once Reduce Motion is off, as the slot keeps its sizes.
  const set = useRef<ViewStyle | undefined>(undefined)
  if (reduced) set.current = { marginLeft: gear.shown ? -room : 0 }
  return (
    <Animated.View
      testID={testID}
      // At rest its padding lies over the name's end, and takes no press.
      pointerEvents="box-none"
      style={[
        styles.row,
        { paddingLeft: gear.shown ? room : 0 },
        settled,
        set.current
      ]}
    >
      <View testID="hero-stack" style={styles.stack}>
        {/* A place that leaves goes along with the kind pill, however wide what comes under them is. */}
        <View style={styles.level}>
          <PlacePill
            place={placeBeside ? place : undefined}
            style={styles.beside}
          />
          <KindPill label={kind} />
        </View>
        <Reveal resizes trades waits boxStyle={styles.under} style={inner}>
          <PlacePill
            place={placeBeside ? undefined : place}
            under
            style={styles.gapAbove}
          />
        </Reveal>
        {follow != null && (
          <Reveal
            resizes
            trades
            waits
            room={SHADOW_ROOM}
            boxStyle={styles.under}
            style={inner}
          >
            <FollowButton follow={follow} style={styles.gapAbove} />
          </Reveal>
        )}
      </View>
      <GearSlot
        gear={gear}
        gap={gap}
        progress={progress}
        heldHeight={heldHeight}
      />
    </Animated.View>
  )
}

/** The place in one of its two spots, from the spot's right edge; empty for none. */
function PlacePill({
  place,
  under = false,
  style
}: {
  place?: string
  /** Under the kind pill, where it is only as wide as it needs to be. */
  under?: boolean
  /** The gap between it and its neighbour, which comes and goes with it. */
  style: StyleProp<ViewStyle>
}): React.ReactElement {
  return (
    <InPlaceFade
      id={place ?? ''}
      anchor="topEnd"
      style={under && { alignSelf: 'flex-end' }}
    >
      {place != null && (
        <View style={style}>
          <Badge label={place} tone="honour" />
        </View>
      )}
    </InPlaceFade>
  )
}

/**
 * The gear in a slot that slides open and closed. The slot is as large as the
 * gear's whole target, and lies over the end of the pill before it by what the
 * target's empty left part has over the gap, so what shows between the pill and
 * the disc is the gap.
 */
function GearSlot({
  gear,
  gap,
  progress,
  heldHeight
}: {
  gear: HeroGear
  gap: number
  progress: SharedValue<number>
  heldHeight?: number
}): React.ReactElement {
  const theme = useTheme()
  const target = theme.rem(TARGET_REM)
  return (
    <SlideSlot
      shown={gear.shown}
      width={target}
      height={target}
      closedHeight={theme.rem(TILE_REM)}
      heldHeight={heldHeight}
      openMargin={gap - (target - theme.rem(DISC_REM))}
      alignSelf="flex-start"
      atRowEnd
      progress={progress}
    >
      <View testID={gear.testID}>
        <SettingsGear
          label={gear.label}
          onPress={() => {
            gear.onPress?.()
          }}
        />
      </View>
    </SlideSlot>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    alignSelf: 'flex-start',
    flexShrink: 0
  },
  // Each piece holds its own gap, so one that is absent leaves none. The place
  // is taller than the kind pill, and moves nothing under that pill.
  beside: {
    paddingRight: theme.rem(theme.spaceSmRem),
    marginBottom: theme.rem(COMPACT_PILL_REM - PLACE_REM)
  },
  stack: { alignItems: 'flex-end' },
  level: { flexDirection: 'row', alignItems: 'flex-start' },
  under: { alignSelf: 'stretch', marginLeft: -theme.rem(REACH_REM) },
  gapAbove: { paddingTop: theme.rem(theme.spaceXsRem) }
}))
