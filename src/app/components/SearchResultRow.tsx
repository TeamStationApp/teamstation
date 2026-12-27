import React, { memo, useEffect, useState } from 'react'
import {
  type GestureResponderEvent,
  type LayoutChangeEvent,
  Pressable,
  type StyleProp,
  Text,
  View,
  type ViewStyle
} from 'react-native'
import Animated, {
  interpolateColor,
  useAnimatedStyle,
  useSharedValue
} from 'react-native-reanimated'

import type { SearchResult } from '../../common/search/types'
import {
  COMPACT_PILL_LABEL_REM,
  COMPACT_PILL_REM,
  compactPill
} from '../theme/pill'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { Badge } from './Badge'
import { ButtonIcon } from './ButtonIcon'
import { Card } from './Card'
import { clearOf } from './easedToggle'
import { GroupEmblem } from './GroupEmblem'
import { PersonAffiliationLine } from './PersonAffiliationLine'
import { PersonEmblem } from './PersonEmblem'
import { RemoveBadge } from './RemoveBadge'
import { useStateMotion } from './stateMotion'
import { SteadyButton } from './SteadyButton'

const AnimatedPressable = Animated.createAnimatedComponent(Pressable)

const KIND_LABELS = {
  league: 'League',
  division: 'Division',
  team: 'Team',
  season: 'Season',
  person: 'Person'
} as const

/** A result's kind, as its pill reads. */
export function kindLabel(result: SearchResult): string {
  return KIND_LABELS[result.kind]
}

/**
 * The lines under a result's name: a team's or division's city, then its
 * associations (a team's divisions and leagues, a division's or season's league,
 * a league's city, a person's guardian links and teams). Missing ones are left
 * out.
 */
export function resultLines(result: SearchResult): string[] {
  return [
    ...('cityLine' in result && result.cityLine != null
      ? [result.cityLine]
      : []),
    result.associations
  ].filter(line => line !== '')
}

/** A name's words, as its lines break between them. */
export function nameWords(name: string): string[] {
  return name.split(' ').filter(word => word !== '')
}

/**
 * Where a name breaks over two lines whose first is `firstLine` wide: the
 * most words whose run (`prefixWidths[i]`, the width of the first `i + 1`
 * words on one line) fits, and the rest, for the full-width second line.
 * Null, the name is drawn as one block in the first line's width: before it
 * is measured, when it fits on the first line, and when not even its first
 * word does.
 */
export function nameLines(
  name: string,
  prefixWidths: ReadonlyArray<number | undefined>,
  firstLine: number | null
): [string, string] | null {
  const words = nameWords(name)
  if (firstLine == null || words.length < 2) return null
  let fits = 0
  for (let at = 0; at < words.length; at++) {
    const width = prefixWidths[at]
    if (width == null) return null
    if (width > firstLine) break
    fits = at + 1
  }
  if (fits === 0 || fits === words.length) return null
  return [words.slice(0, fits).join(' '), words.slice(fits).join(' ')]
}

/**
 * Whether the pills stand on a line of their own beneath the name: what is
 * left of them, past `gap`, is narrower than `least`, the least room the name
 * is given. Null until the row and its pills are measured. Worked out from
 * the widths: a browser reports a view's layout only when its size changes,
 * so pills that only moved would say nothing.
 */
export function pillsUnderName(
  topWidth: number | null,
  pillsWidth: number | null,
  least: number,
  gap: number
): boolean | null {
  if (topWidth == null || pillsWidth == null) return null
  return least + gap + pillsWidth > topWidth
}

/**
 * One row of the Search tab's results, in its own card (`docs/ui-rules.md`,
 * "Cards and collections"): the group's or person's tile, the name, the lines
 * `resultLines` gives, and a chevron. The kind pill (compact), with the
 * Follow pill after it on a group the reader may follow, sits at the top
 * right of the name. The name takes two lines before it truncates, so that
 * two divisions whose names differ only at the end still read apart on a
 * phone: its first line is the width left of the pills, and its second the
 * full width up to the chevron, broken between words where the measured
 * words fit (`nameLines`); until they are measured, or when no word break
 * fits, the name is two lines in the first line's width. The lines beneath
 * run the full width up to the chevron: a group's city on one line, cut
 * off at its end, then the associations on one line that pans, as a ticker,
 * when it overflows (`PersonAffiliationLine`). So a row is never taller than
 * its name and one line each for the city and the associations. Where the
 * name's first word does not fit beside the pills, on a narrow card or with a
 * large text, they stand on a line of their own beneath the name.
 *
 * The kind pill shows only where the search can answer more than one kind
 * (`kindPill`, `searchShowsKinds`); without it the name's first line takes
 * the pill's width.
 *
 * Opening the row and following are separate targets. The open target
 * covers the whole card beneath the content; the drawn tile, name, lines and
 * chevron let touches through to it and are hidden from assistive tech,
 * which reads the target's label instead, as a `ListRow` row does.
 *
 * Where a screen chooses results rather than opening them, the row has no
 * chevron: a press on it calls `onAdd`, and one already chosen draws
 * `remove`'s red X in the chevron's place, which only removes. `selected`
 * marks the row a keyboard has picked.
 *
 * Somebody whose page the reader cannot open (`opens` false) is a plain row
 * where rows open: no target and no chevron, and assistive tech reads the
 * name and the lines themselves. A row that chooses or removes ignores it.
 *
 * The row is memoized, and each handler is given the row's `result`, so a
 * list can pass one handler for every row and a keystroke that leaves a
 * result as it was draws that row again not at all.
 */
export const SearchResultRow = memo(function SearchResultRow({
  result,
  accessibilityLabel,
  onPress,
  follow,
  followBusy = false,
  onToggleFollow,
  kindPill = true,
  onAdd,
  remove,
  selected = false,
  disabled = false,
  endSpace = 0,
  corner
}: {
  result: SearchResult
  accessibilityLabel: string
  /** Opens the result; with `onAdd`, the row adds it instead. */
  onPress?: (result: SearchResult) => void
  /** The Follow pill's state; null or absent draws none. */
  follow?: 'follow' | 'following' | null
  followBusy?: boolean
  onToggleFollow?: (result: SearchResult) => void
  /** Whether the kind pill shows: false for a search of one kind. */
  kindPill?: boolean
  /** Chooses the result: what a press on the row does, with no chevron. */
  onAdd?: (result: SearchResult) => void
  /** A red X in the chevron's place, for one already chosen. */
  remove?: {
    accessibilityLabel: string
    onPress: () => void
    disabled?: boolean
  }
  /** Picked by the keyboard: drawn in the pressed fill, which fades in. */
  selected?: boolean
  /** The row's own target takes no press. */
  disabled?: boolean
  /** Room kept clear at the row's right, in points, for a control drawn
   * over it, so the text stops short of it. */
  endSpace?: number
  /**
   * A control drawn over the row, which it positions itself. It is inside
   * the card: Android hands a native control's touch to the sibling with the
   * greatest elevation first, so beside the card, which has one, a `Switch`
   * is drawn on top and never gets its tap.
   */
  corner?: React.ReactNode
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const cityLine =
    'cityLine' in result && result.cityLine !== '' ? result.cityLine : null
  const choosing = onAdd != null || remove != null
  const press = onAdd ?? onPress
  const plain = !choosing && result.kind === 'person' && result.opens === false
  const Target = choosing || selected ? FadingTarget : PlainTarget
  const following = follow === 'following'
  // The name's first line's width, and each run of its first words on one
  // line, measured by hidden copies.
  const [firstLine, setFirstLine] = useState<number | null>(null)
  const [prefixWidths, setPrefixWidths] = useState<Array<number | undefined>>(
    []
  )
  const words = nameWords(result.name)
  /** The width the name and the pills share. */
  const [topWidth, setTopWidth] = useState<number | null>(null)
  // A browser reports a width rounded, and a word one pixel short of room
  // breaks. No wider than the row: a longer word breaks there.
  const firstWord =
    topWidth == null || prefixWidths[0] == null
      ? 0
      : Math.min(prefixWidths[0] + 1, topWidth)
  const hasPills = kindPill || (follow != null && result.kind !== 'person')
  const [pillsWidth, setPillsWidth] = useState<number | null>(null)
  /**
   * Whether the pills go beneath the name, which then has the line alone; null
   * until it is known, when the line wraps by itself.
   */
  const pillsBelow = hasPills
    ? pillsUnderName(
        topWidth,
        pillsWidth,
        Math.max(firstWord, theme.rem(LEAST_NAME_REM)),
        theme.rem(PILLS_GAP_REM)
      )
    : false
  const split =
    pillsBelow === true ? null : nameLines(result.name, prefixWidths, firstLine)
  const measured =
    (at: number) =>
    (event: LayoutChangeEvent): void => {
      const { width } = event.nativeEvent.layout
      setPrefixWidths(widths =>
        widths[at] === width
          ? widths
          : Object.assign([...widths], { [at]: width })
      )
    }
  // What the row draws lets touches through to the open target beneath it
  // and is hidden from assistive tech, which reads the target's label.
  const drawn = {
    'aria-hidden': true,
    accessibilityElementsHidden: true,
    importantForAccessibility: 'no-hide-descendants'
  } as const
  // With no target there is no label to read: the words are read instead.
  const spoken = plain ? {} : drawn
  return (
    <Card flush testID="search-result-row">
      {!plain && (
        <Target
          accessibilityLabel={accessibilityLabel}
          selected={selected}
          disabled={disabled}
          onPress={
            press == null
              ? undefined
              : () => {
                  press(result)
                }
          }
          style={styles.target}
          lit={theme.highlightRowActiveBackground}
        />
      )}
      <View
        style={[
          styles.row,
          styles.through,
          endSpace > 0 && {
            paddingRight: theme.rem(theme.cardContentInsetRem) + endSpace
          }
        ]}
      >
        <View {...drawn} style={styles.inert}>
          {result.kind === 'person' ? (
            <PersonEmblem
              name={result.name}
              userId={result.userId}
              uri={result.avatarUrl}
            />
          ) : result.kind === 'season' ? (
            <GroupEmblem
              kind="league"
              id={result.league.id}
              name={result.league.name}
              uri={result.imageUrl}
            />
          ) : (
            <GroupEmblem
              kind={result.kind}
              id={result.id}
              name={result.name}
              uri={result.imageUrl}
            />
          )}
        </View>
        <View style={[styles.text, styles.through]}>
          <View
            style={[
              styles.top,
              pillsBelow === false && styles.oneLine,
              styles.through
            ]}
            testID="search-result-top"
            onLayout={event => {
              setTopWidth(event.nativeEvent.layout.width)
            }}
          >
            <View
              {...spoken}
              style={[
                styles.name,
                firstWord > theme.rem(LEAST_NAME_REM) && {
                  minWidth: firstWord
                },
                pillsBelow === true && styles.wholeLine,
                styles.inert
              ]}
              testID="search-result-name"
              onLayout={event => {
                const { width } = event.nativeEvent.layout
                setFirstLine(known => (known === width ? known : width))
              }}
            >
              <Text style={styles.title} numberOfLines={split == null ? 2 : 1}>
                {split == null ? result.name : split[0]}
              </Text>
            </View>
            {hasPills && (
              <View
                style={[styles.pills, styles.through]}
                testID="search-result-pills"
                onLayout={event => {
                  setPillsWidth(event.nativeEvent.layout.width)
                }}
              >
                {/* Badge sits at its parent's start; held here, it centres
                    on Follow, and a tap on it opens the row. */}
                {kindPill && (
                  <View style={styles.inert}>
                    <Badge label={kindLabel(result)} compact raised />
                  </View>
                )}
                {follow != null && result.kind !== 'person' && (
                  <SteadyButton
                    label={following ? 'Following' : 'Follow'}
                    labels={FOLLOW_LABELS}
                    accessibilityLabel={`${following ? 'Unfollow' : 'Follow'} ${result.name}`}
                    compact
                    kind={following ? 'secondary' : 'primary'}
                    busy={followBusy}
                    style={styles.followPill}
                    labelStyle={styles.followLabel}
                    hitSlop={FOLLOW_SLOP}
                    onPress={() => {
                      onToggleFollow?.(result)
                    }}
                  />
                )}
              </View>
            )}
          </View>
          {words.length > 0 && (
            <View
              {...drawn}
              style={[styles.probes, styles.inert]}
              testID="search-result-name-runs"
            >
              {words.map((_, at) => (
                <Text
                  key={at}
                  style={[styles.title, styles.probe]}
                  numberOfLines={1}
                  onLayout={measured(at)}
                >
                  {words.slice(0, at + 1).join(' ')}
                </Text>
              ))}
            </View>
          )}
          {split != null && (
            <View
              {...spoken}
              style={styles.inert}
              testID="search-result-name-rest"
            >
              <Text style={styles.title} numberOfLines={1}>
                {split[1]}
              </Text>
            </View>
          )}
          {(cityLine != null || result.associations !== '') && (
            <View
              {...spoken}
              style={[styles.lines, styles.inert]}
              testID="search-result-lines"
            >
              {cityLine != null && (
                <Text style={styles.line} numberOfLines={1}>
                  {cityLine}
                </Text>
              )}
              <PersonAffiliationLine
                affiliations={result.associations}
                testID="search-result-associations"
              />
            </View>
          )}
        </View>
        {remove != null ? (
          <View style={styles.remove}>
            <RemoveBadge
              accessibilityLabel={remove.accessibilityLabel}
              disabled={remove.disabled}
              onPress={() => {
                remove.onPress()
              }}
              testID="search-result-remove"
            />
          </View>
        ) : (
          !choosing &&
          !plain && (
            <View {...drawn} style={styles.inert}>
              <ButtonIcon
                name="chevron_right"
                color={theme.secondaryTextColor}
              />
            </View>
          )
        )}
      </View>
      {corner}
    </Card>
  )
})

interface TargetProps {
  accessibilityLabel: string
  selected: boolean
  disabled: boolean
  onPress: ((event: GestureResponderEvent) => void) | undefined
  style: StyleProp<ViewStyle>
  /** The pressed fill. */
  lit: string
}

/**
 * The open target of a row that only opens, as rows have always pressed: the
 * fill while it is held, with nothing animated, so a long list of them mounts
 * no animated view, mapper or motion preference.
 */
function PlainTarget({
  accessibilityLabel,
  selected,
  disabled,
  onPress,
  style,
  lit
}: TargetProps): React.ReactElement {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      aria-selected={selected ? true : undefined}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [style, pressed && { backgroundColor: lit }]}
    />
  )
}

/**
 * The target of a row that chooses, or one a keyboard picks: the pressed
 * fill eases in and out on the UI thread, held down or picked
 * (`ui-state-animation`).
 */
function FadingTarget({
  accessibilityLabel,
  selected,
  disabled,
  onPress,
  style,
  lit
}: TargetProps): React.ReactElement {
  const motion = useStateMotion()
  const held = useSharedValue(0)
  const picked = useSharedValue(selected ? 1 : 0)
  useEffect(() => {
    const target = selected ? 1 : 0
    // A row drawn as it should be starts no animation: a long list mounts
    // many.
    if (picked.value !== target) picked.value = motion.timing(target)
  }, [selected, picked, motion])
  const unlit = clearOf(lit)
  const fill = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(
      Math.max(held.value, picked.value),
      [0, 1],
      [unlit, lit]
    )
  }))
  return (
    <AnimatedPressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      aria-selected={selected ? true : undefined}
      disabled={disabled}
      onPress={onPress}
      onPressIn={() => {
        held.value = motion.timing(1)
      }}
      onPressOut={() => {
        held.value = motion.timing(0)
      }}
      style={[style, fill]}
    />
  )
}

/** The least room the pills leave a name, until its first word is measured. */
const LEAST_NAME_REM = 3.5

/** Between the name and the pills beside it. */
const PILLS_GAP_REM = 0.5

/** The Follow pill's height, in rem: the compact kind pill's 20 points. */
export const FOLLOW_HEIGHT_REM = COMPACT_PILL_REM

/** Every word its Follow shows, which keeps the width of the widest. */
const FOLLOW_LABELS = ['Follow', 'Following']

/** Reaches the Follow pill's target out to 44 points tall at the base size. */
export const FOLLOW_SLOP = 12

const getStyles = cacheStyles((theme: Theme) => ({
  // The kind pill's size, which every pill on the Search screen takes.
  followPill: compactPill(theme),
  followLabel: { fontSize: theme.rem(COMPACT_PILL_LABEL_REM) },
  target: {
    position: 'absolute' as const,
    top: 0,
    right: 0,
    bottom: 0,
    left: 0
  },
  through: { pointerEvents: 'box-none' as const },
  inert: { pointerEvents: 'none' as const },
  row: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: theme.rem(theme.spaceMdRem),
    padding: theme.rem(theme.cardContentInsetRem)
  },
  text: { flex: 1, minWidth: 0, gap: theme.rem(0.125) },
  // The pills keep their width at the top of the name's first line, or
  // beneath the name where they would leave it too little to be read.
  top: {
    flexDirection: 'row' as const,
    flexWrap: 'wrap' as const,
    alignItems: 'flex-start' as const,
    columnGap: theme.rem(PILLS_GAP_REM),
    rowGap: theme.rem(0.25)
  },
  oneLine: { flexWrap: 'nowrap' as const },
  wholeLine: { flexBasis: '100%' as const },
  name: { flex: 1, minWidth: theme.rem(LEAST_NAME_REM) },
  title: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(1),
    fontWeight: '600' as const,
    color: theme.primaryTextColor
  },
  // Off the row and unseen, wide enough that each run is one line.
  probes: {
    position: 'absolute' as const,
    top: 0,
    left: 0,
    width: 4000,
    opacity: 0,
    alignItems: 'flex-start' as const
  },
  probe: { alignSelf: 'flex-start' as const },
  lines: { gap: theme.rem(0.125) },
  // The X's 44-point target reaches past the row's padding without making
  // it taller, its circle's right edge where the chevron's ends.
  remove: { marginVertical: -10, marginRight: -10 },
  pills: {
    flexShrink: 0,
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: theme.rem(0.375)
  },
  line: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875),
    color: theme.secondaryTextColor
  }
}))
