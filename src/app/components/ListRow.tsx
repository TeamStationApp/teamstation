import React, { useId } from 'react'
import { Platform, Pressable, Text, View } from 'react-native'
import Animated, { type BaseAnimationBuilder } from 'react-native-reanimated'

import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { Badge, type BadgeTone } from './Badge'
import { ButtonIcon } from './ButtonIcon'
import { Emblem } from './Emblem'
import { GroupEmblem, type GroupEmblemProps } from './GroupEmblem'
import type { IconName } from './Icon'
import { MutedMark, MutedText } from './MutedText'
import { PersonEmblem, type PersonEmblemProps } from './PersonEmblem'
import { spacePress } from './spacePress'

export interface ListRowProps {
  /** Custom leading identity mark, before the name. */
  leading?: React.ReactNode
  /**
   * A team, league or division: its tile, on the colour its id gives it, with
   * its picture inside. No row picks a group's colour of its own.
   */
  group?: GroupEmblemProps
  /**
   * A person: their photo, or the initials of the name the row shows (the
   * title, unless `name` says otherwise) on the colour their account id gives
   * them. No row picks a person's colour of its own.
   */
  person?: Omit<PersonEmblemProps, 'name'> & { name?: string }
  detailTestID?: string
  detail?: string
  /** Wrapping secondary content aligned beneath the title, beside the emblem. */
  detailContent?: React.ReactNode
  testID?: string
  accessibilityLabel?: string
  /**
   * What the row shows that `accessibilityLabel`, read in place of all it
   * holds, leaves out. A phone reads it as the row's hint; on the web the row
   * is tied by id (`describedBy`) to the texts that show it, as a
   * `ChoiceSheet` choice is to its detail.
   */
  accessibilityHint?: string
  /** The ids of those texts, a space between them. */
  describedBy?: string
  /** The subtitle's id, for `describedBy` to name. */
  subtitleID?: string
  selected?: boolean
  /**
   * `radio` for one of several to choose from: it says whether it is the
   * chosen one (`selected`), and has no chevron, its mark being in `end`.
   */
  accessibilityRole?: 'button' | 'radio'
  disabled?: boolean
  /** Opt-in muted text and navigation marks for unavailable rows. */
  muted?: boolean
  /** `muted` changes with a fade, for a row that stays drawn as it does. */
  fadeMuted?: boolean
  title: string
  /** Defaults to one line; zero allows a setting label to wrap. */
  titleNumberOfLines?: number
  /**
   * The title keeps its own width, up to half the row, and `end` gives way
   * first: for a short title beside a value that can run long. `end` sets its
   * own left margin to `auto` to stay at the right edge.
   */
  keepTitle?: boolean
  subtitle?: string
  subtitleNumberOfLines?: number
  /** A short glyph or initials in the leading tile. */
  emblem?: string
  /** A Material Symbol in the leading tile, in place of the initials. */
  emblemIcon?: IconName
  /** A picture for the leading tile. The glyph is what shows without one. */
  emblemUri?: string | null
  /** A face is a circle; everything else is a soft square. */
  emblemShape?: 'rounded' | 'circle'
  /**
   * A status, at the row's upper right, before the chevron. In a person's row
   * with nothing under the name, a badge that does not fit beside the name
   * goes under it instead; in any other row the name is cut short to fit.
   */
  badgeLabel?: string
  badgeTone?: BadgeTone
  /**
   * A short figure at the right, right-justified in a column of its own:
   * a jersey number, `#12`.
   *
   * Not a `Badge`, and not for a status. The tinted pill means `2nd Place` or
   * `W 4–0` elsewhere in the app, and a number is not one of those. The fixed
   * width is what keeps `#7` and `#12` on the same right edge down a list, and
   * what keeps them there when a chevron follows.
   */
  trailing?: string
  /** Sits where a badge would, ahead of the chevron. */
  end?: React.ReactNode
  /**
   * The chevron's `layout`, for a row that changes height in place. Given at
   * all, even as `undefined`, the chevron has a view of its own to move.
   */
  chevronLayout?: BaseAnimationBuilder
  onPress?: () => void
  /** False for a row that opens on a tap but draws no chevron. */
  chevron?: boolean
  /**
   * The row flips the switch in `end` rather than opening something: the
   * whole row is the switch, with no chevron, and `end` only shows its state.
   * It is named by its title, its subtitle said after it.
   */
  toggle?: boolean
  /** Whether a `toggle` row's switch is on. */
  checked?: boolean
}

/**
 * A team, a division, a player: a leading tile, two lines of text, an optional
 * badge, and a chevron when it opens something.
 *
 * One component rather than three near-identical ones, because the designs drew
 * this row on the home screen, the roster and the league hub with nothing
 * different but the words. The chevron appears only when `onPress` does, so a
 * row that goes nowhere does not advertise that it does, and never on a row
 * that flips a switch.
 */
export function ListRow(props: ListRowProps): React.ReactElement {
  const {
    title,
    subtitle,
    subtitleNumberOfLines = 1,
    emblem,
    emblemIcon,
    emblemUri,
    emblemShape,
    badgeLabel,
    badgeTone,
    trailing,
    end,
    onPress
  } = props
  const theme = useTheme()
  const styles = getListRowStyles(theme)
  const toggle = props.toggle === true && onPress != null
  const ownID = useId()
  const subtitleID = props.subtitleID ?? (toggle ? ownID : undefined)
  const radio = props.accessibilityRole === 'radio'
  const muted = props.muted === true
  const fades = props.fadeMuted === true
  const mark = (
    <MutedMark
      muted={muted}
      fades={fades}
      draw={faint => (
        <ButtonIcon
          name="chevron_right"
          color={faint ? theme.tertiaryTextColor : theme.secondaryTextColor}
        />
      )}
    />
  )

  const badgeWraps =
    props.person != null &&
    badgeLabel != null &&
    subtitle == null &&
    props.detail == null &&
    props.detailContent == null
  const name = (
    <MutedText
      muted={muted}
      fades={fades}
      color={theme.primaryTextColor}
      style={[
        styles.title,
        props.keepTitle === true && styles.keptTitle,
        badgeWraps && styles.nameColumn
      ]}
      numberOfLines={props.titleNumberOfLines ?? 1}
    >
      {title}
    </MutedText>
  )
  const number = trailing != null && (
    <Text
      style={[styles.trailing, badgeWraps && styles.wholeNumber]}
      numberOfLines={1}
    >
      {trailing}
    </Text>
  )
  // `Badge` keeps itself to the top of whatever holds it.
  const badge = badgeLabel != null && (
    <Badge label={badgeLabel} tone={badgeTone} />
  )
  const words = (
    <>
      {name}
      {subtitle != null && (
        <MutedText
          muted={muted}
          fades={fades}
          color={theme.secondaryTextColor}
          id={subtitleID}
          style={styles.subtitle}
          numberOfLines={subtitleNumberOfLines}
        >
          {subtitle}
        </MutedText>
      )}
      {props.detail != null && (
        <MutedText
          muted={muted}
          fades={fades}
          color={theme.secondaryTextColor}
          style={styles.subtitle}
          numberOfLines={1}
          testID={props.detailTestID}
        >
          {props.detail}
        </MutedText>
      )}
      {props.detailContent}
      {badgeWraps && number}
    </>
  )

  const content = (
    <>
      {props.leading ??
        (props.group != null ? (
          <GroupEmblem {...props.group} />
        ) : props.person != null ? (
          <PersonEmblem name={props.title} {...props.person} />
        ) : (
          (emblem != null || emblemIcon != null) && (
            <Emblem
              uri={emblemUri}
              fallback={emblem ?? ''}
              icon={emblemIcon}
              shape={emblemShape}
            />
          )
        ))}
      <View
        style={
          badgeWraps
            ? styles.wrapping
            : props.keepTitle === true
              ? styles.keptText
              : styles.text
        }
      >
        {/* A person's name keeps this one place whatever else the row says:
            a name drawn anew under a finger loses the press on it. */}
        {props.person == null ? (
          words
        ) : (
          <View style={badgeWraps ? styles.nameLine : styles.lines}>
            {words}
          </View>
        )}
        {badgeWraps && badge}
      </View>
      {!badgeWraps && number}
      {!badgeWraps && badge}
      {toggle ? (
        <View
          style={styles.passive}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          {...webInert}
        >
          {end}
        </View>
      ) : (
        end
      )}
      {onPress != null &&
        !toggle &&
        !radio &&
        props.chevron !== false &&
        ('chevronLayout' in props ? (
          <Animated.View layout={props.chevronLayout}>{mark}</Animated.View>
        ) : (
          mark
        ))}
    </>
  )

  if (onPress == null) return <View style={styles.row}>{content}</View>

  if (toggle)
    return (
      <Pressable
        testID={props.testID}
        accessibilityRole="switch"
        accessibilityState={{
          checked: props.checked === true,
          disabled: props.disabled
        }}
        // react-native-web does not render `aria-checked` from the state above.
        aria-checked={props.checked === true}
        disabled={props.disabled}
        accessibilityLabel={props.accessibilityLabel ?? title}
        accessibilityHint={props.accessibilityHint ?? subtitle}
        aria-describedby={
          props.describedBy ?? (subtitle == null ? undefined : subtitleID)
        }
        onPress={onPress}
        {...spacePress(onPress, props.disabled)}
        style={({ pressed }) => [styles.row, pressed && styles.pressed]}
      >
        {content}
      </Pressable>
    )

  return (
    <Pressable
      testID={props.testID}
      accessibilityRole={props.accessibilityRole ?? 'button'}
      aria-selected={radio ? undefined : props.selected}
      aria-checked={radio ? props.selected === true : undefined}
      accessibilityState={
        radio
          ? { disabled: props.disabled, checked: props.selected === true }
          : { disabled: props.disabled, selected: props.selected }
      }
      disabled={props.disabled}
      accessibilityLabel={
        props.accessibilityLabel ??
        (subtitle == null ? title : `${title}, ${subtitle}`)
      }
      accessibilityHint={props.accessibilityHint}
      aria-describedby={props.describedBy}
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && styles.pressed]}
    >
      {content}
    </Pressable>
  )
}

/**
 * Keeps a toggle row's own switch out of the tab order and unread on the web,
 * where the row is the switch; native has no such prop.
 */
const webInert: Record<string, boolean> =
  Platform.OS === 'web' ? { inert: true } : {}

/** A row's styles; exported for the kept title column's test. */
export const getListRowStyles = cacheStyles((theme: Theme) => ({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.rem(theme.spaceMdRem),
    padding: theme.rem(theme.cardContentInsetRem)
  },
  // A press on the switch is a press on its row.
  passive: { pointerEvents: 'none' as const },
  pressed: {
    backgroundColor: theme.highlightRowActiveBackground
  },
  emblem: {
    width: theme.rem(2.5),
    height: theme.rem(2.5),
    borderRadius: theme.rem(theme.radiusRem),
    backgroundColor: theme.containerBackgroundColor,
    alignItems: 'center',
    justifyContent: 'center'
  },
  emblemText: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(1),
    fontWeight: '700',
    color: theme.activeColor
  },
  text: {
    flex: 1,
    minWidth: 0,
    gap: theme.rem(0.125)
  },
  // A person's name over what is under it, spaced as in `text`.
  lines: { gap: theme.rem(0.125) },
  // A person's name and badge, as tall as the row's content: the badge goes to
  // a second line exactly when the two and the gap are wider than the box.
  wrapping: {
    flex: 1,
    minWidth: 0,
    alignSelf: 'stretch',
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignContent: 'stretch',
    columnGap: theme.rem(theme.spaceMdRem),
    rowGap: theme.rem(0.25)
  },
  // Asks for the name's whole width, so the box can tell whether both fit,
  // and grows, which keeps a badge beside it at the right edge. An `auto`
  // basis and no shrink: Yoga, in the apps, takes a box's one child that both
  // grows and shrinks as 0 wide, whatever its basis, and the badge would never
  // go under the name. `maxWidth` holds a longer name to the box.
  // `space-between` keeps a number at the right edge, as nothing in it grows.
  nameLine: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'center',
    justifyContent: 'space-between',
    gap: theme.rem(theme.spaceMdRem),
    flexGrow: 1,
    flexShrink: 0,
    flexBasis: 'auto',
    minWidth: 0,
    maxWidth: '100%'
  },
  // Never grows: React Native's Yoga would then measure the line as wide as
  // the box, and even a short name's badge would go under it.
  nameColumn: {
    flexGrow: 0,
    flexShrink: 1,
    flexBasis: 'auto',
    minWidth: 0
  },
  // Grow, shrink and basis set apart, with no `flex`: beside `flex`, Yoga in
  // the apps reads an `auto` basis as 0 and the title gets only what is left.
  // Whole up to half the row: past that, at the largest text sizes, the title
  // gives way so that what the row holds keeps room to read.
  keptText: {
    flexGrow: 1,
    flexShrink: 0,
    flexBasis: 'auto',
    maxWidth: '50%',
    gap: theme.rem(0.125)
  },
  // As wide as its words, not its column, which the value beside it narrows
  // and widens: the title itself never changes size.
  keptTitle: { alignSelf: 'flex-start', maxWidth: '100%' },
  title: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(1),
    fontWeight: '600',
    color: theme.primaryTextColor
  },
  subtitle: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875),
    color: theme.secondaryTextColor
  },
  // Beside a long name a browser would cut the number too: the name gives way.
  wholeNumber: { flexShrink: 0 },
  trailing: {
    width: theme.rem(2.75),
    textAlign: 'right',
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.9375),
    fontWeight: '600',
    color: theme.secondaryTextColor
  }
}))
