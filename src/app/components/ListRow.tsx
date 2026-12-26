import React, { useId } from 'react'
import { Platform, Pressable, Text, View } from 'react-native'

import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { Badge, type BadgeTone } from './Badge'
import { ButtonIcon } from './ButtonIcon'
import { Emblem } from './Emblem'
import { GroupEmblem, type GroupEmblemProps } from './GroupEmblem'
import type { IconName } from './Icon'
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
  onPress?: () => void
<<<<<<< origin/develop
  /** False for a row that opens on a tap but draws no chevron. */
  chevron?: boolean
=======
  /**
   * The row flips the switch in `end` rather than opening something: the
   * whole row is the switch, with no chevron, and `end` only shows its state.
   * It is named by its title, its subtitle said after it.
   */
  toggle?: boolean
  /** Whether a `toggle` row's switch is on. */
  checked?: boolean
>>>>>>> paul/schedulingImprovements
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
      <View style={props.keepTitle === true ? styles.keptText : styles.text}>
        <Text
          style={[
            styles.title,
            props.keepTitle === true && styles.keptTitle,
            props.muted === true && styles.muted
          ]}
          numberOfLines={props.titleNumberOfLines ?? 1}
        >
          {title}
        </Text>
        {subtitle != null && (
          <Text
            id={subtitleID}
            style={[styles.subtitle, props.muted === true && styles.muted]}
            numberOfLines={subtitleNumberOfLines}
          >
            {subtitle}
          </Text>
        )}
        {props.detail != null && (
          <Text
            style={[styles.subtitle, props.muted === true && styles.muted]}
            numberOfLines={1}
            testID={props.detailTestID}
          >
            {props.detail}
          </Text>
        )}
        {props.detailContent}
      </View>
      {trailing != null && (
        <Text style={styles.trailing} numberOfLines={1}>
          {trailing}
        </Text>
      )}
      {badgeLabel != null && <Badge label={badgeLabel} tone={badgeTone} />}
<<<<<<< origin/develop
      {end}
      {onPress != null && props.chevron !== false && (
=======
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
      {onPress != null && !toggle && !radio && (
>>>>>>> paul/schedulingImprovements
        <ButtonIcon
          name="chevron_right"
          color={
            props.muted === true
              ? theme.tertiaryTextColor
              : theme.secondaryTextColor
          }
        />
      )}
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
  muted: { color: theme.tertiaryTextColor },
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
  trailing: {
    width: theme.rem(2.75),
    textAlign: 'right',
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.9375),
    fontWeight: '600',
    color: theme.secondaryTextColor
  }
}))
