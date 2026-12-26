import React, { useLayoutEffect, useRef } from 'react'
import {
  Platform,
  Pressable,
  Text,
  useWindowDimensions,
  View
} from 'react-native'

import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { Badge, type BadgeTone } from './Badge'
import { ButtonIcon } from './ButtonIcon'
import { Emblem } from './Emblem'
import { Fading, FadingText } from './FadingText'
import { GroupEmblem, type GroupEmblemProps } from './GroupEmblem'
import type { IconName } from './Icon'
import { PersonEmblem, type PersonEmblemProps } from './PersonEmblem'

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
  /**
   * Its title and subtitle cross-fade in place when they change
   * (`FadingText`), its height easing where the subtitle may wrap. It is then
   * one element whether or not it opens anything, its chevron fading in and
   * out.
   */
  fadesText?: boolean
  onPress?: () => void
  /** False for a row that opens on a tap but draws no chevron. */
  chevron?: boolean
}

/**
 * A team, a division, a player: a leading tile, two lines of text, an optional
 * badge, and a chevron when it opens something.
 *
 * One component rather than three near-identical ones, because the designs drew
 * this row on the home screen, the roster and the league hub with nothing
 * different but the words. The chevron appears only when `onPress` does, so a
 * row that goes nowhere does not advertise that it does.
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
    fadesText = false,
    onPress
  } = props
  const theme = useTheme()
  const styles = getListRowStyles(theme)
  const titleProps = {
    style: [
      styles.title,
      props.keepTitle === true && styles.keptTitle,
      props.muted === true && styles.muted
    ],
    numberOfLines: props.titleNumberOfLines ?? 1
  }
  const subtitleProps = {
    id: props.subtitleID,
    style: [styles.subtitle, props.muted === true && styles.muted],
    numberOfLines: subtitleNumberOfLines
  }
  const drawsChevron = onPress != null && props.chevron !== false
  const chevron = (
    <ButtonIcon
      name="chevron_right"
      color={
        props.muted === true
          ? theme.tertiaryTextColor
          : theme.secondaryTextColor
      }
    />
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
      <View style={props.keepTitle === true ? styles.keptText : styles.text}>
        {fadesText ? (
          <FadingText {...titleProps}>{title}</FadingText>
        ) : (
          <Text {...titleProps}>{title}</Text>
        )}
        {subtitle != null &&
          (fadesText ? (
            <FadingText
              {...subtitleProps}
              resizes={subtitleNumberOfLines !== 1}
            >
              {subtitle}
            </FadingText>
          ) : (
            <Text {...subtitleProps}>{subtitle}</Text>
          ))}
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
      {end}
      {fadesText ? (
        <Fading id={drawsChevron ? 'chevron' : null}>{chevron}</Fading>
      ) : (
        drawsChevron && chevron
      )}
    </>
  )

  const opens = onPress != null
  // A browser's button role draws a `<button>`, another element than the
  // `<div>` of a row that opens nothing: its texts would be mounted again,
  // and jump, as it comes to open something. So there a row that fades keeps
  // its `<div>`, and is told its role here.
  const attributed = fadesText && Platform.OS === 'web'
  const root = useRef<React.ComponentRef<typeof View>>(null)
  useLayoutEffect(() => {
    if (!attributed) return
    const node = root.current as unknown as HTMLElement
    if (opens) node.setAttribute('role', 'button')
    else node.removeAttribute('role')
  }, [attributed, opens])

  if (!opens && !fadesText) return <View style={styles.row}>{content}</View>

  return (
    <Pressable
      ref={root}
      testID={props.testID}
      accessibilityRole={opens && !attributed ? 'button' : undefined}
      aria-selected={opens ? props.selected : undefined}
      accessibilityState={
        opens
          ? { disabled: props.disabled, selected: props.selected }
          : undefined
      }
      disabled={!opens || props.disabled}
      accessibilityLabel={
        !opens
          ? undefined
          : (props.accessibilityLabel ??
            (subtitle == null ? title : `${title}, ${subtitle}`))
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

/** The height of a row's tile, in rem. */
const EMBLEM_REM = 2.5

/**
 * The most rows of a list that can be on screen at once: as many as the
 * window is tall, each no shorter than its tile and its padding. A window
 * whose height is not known yet bounds nothing.
 */
export function useRowsOnScreen(): number {
  const theme = useTheme()
  const { height } = useWindowDimensions()
  const least = theme.rem(EMBLEM_REM + 2 * theme.cardContentInsetRem)
  return height > 0 ? Math.ceil(height / least) : Infinity
}

/** A row's styles; exported for the kept title column's test. */
export const getListRowStyles = cacheStyles((theme: Theme) => ({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.rem(theme.spaceMdRem),
    padding: theme.rem(theme.cardContentInsetRem)
  },
  muted: { color: theme.tertiaryTextColor },
  pressed: {
    backgroundColor: theme.highlightRowActiveBackground
  },
  emblem: {
    width: theme.rem(EMBLEM_REM),
    height: theme.rem(EMBLEM_REM),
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
