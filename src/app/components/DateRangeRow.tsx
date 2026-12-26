import React, { useEffect, useId, useMemo, useRef } from 'react'
import {
  Platform,
  type StyleProp,
  Text,
  type TextStyle,
  View
} from 'react-native'

import {
  formatDateRange,
  seasonPeriodLabel
} from '../../common/seasonTimeFrames'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { DateRangePicker, type DateRangePickerProps } from './DateRangePicker'
import { webStyle } from './glass'
import { InPlaceFade } from './InPlaceFade'
import { getListRowStyles, ListRow } from './ListRow'
import { CarriedFade } from './Moved'
import { PickerDialog, useKeptDialog } from './PickerDialog'
import { Reveal, useLeaving } from './Reveal'

/** A range as it is stored, which may have only one of its dates, or neither. */
export interface StoredDateRange {
  startsOn: string | null
  endsOn: string | null
}

/**
 * How a Dates row writes a range: both dates, `From` a start with no end,
 * `Until` an end with no start, or `emptyText`. With `seasons`, dates that are
 * exactly a season's read as that season, `Fall 2026`.
 */
export function dateRangeText(
  { startsOn, endsOn }: StoredDateRange,
  emptyText: string,
  seasons = false
): string {
  if (startsOn != null && endsOn != null)
    return seasons
      ? seasonPeriodLabel(startsOn, endsOn)
      : formatDateRange(startsOn, endsOn)
  // One date is written as a range of that day alone is.
  if (startsOn != null) return `From ${formatDateRange(startsOn, startsOn)}`
  if (endsOn != null) return `Until ${formatDateRange(endsOn, endsOn)}`
  return emptyText
}

/**
 * A range's two dates, split after its dash, `Mar 1, 2027 –` and
 * `May 31, 2027`, so a row too narrow for both breaks between them first. Text
 * with no dash, a single date or `Not set`, is one piece.
 */
export function rangeHalves(text: string): [string] | [string, string] {
  const at = text.indexOf(' – ')
  return at < 0 ? [text] : [text.slice(0, at + 2), text.slice(at + 3)]
}

/**
 * A range at the right of its row. A row too narrow for the whole range breaks
 * it after the dash; a date too wide for its line still breaks at its spaces,
 * as it does at the largest text sizes.
 */
function RangeValue({
  value,
  style
}: {
  value: string
  style: StyleProp<TextStyle>
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const halves = rangeHalves(value)
  if (Platform.OS === 'web')
    // One run of text, so the page reads the range as written, with each half
    // a box of its own that the line breaks around. As it leaves it keeps its
    // width in whole points (`InPlaceFade`), which may be a fraction less than
    // the line needs: the spare point beside it gives way first.
    return (
      <View style={styles.webLine}>
        <View style={styles.webSpare} />
        <Text style={[styles.end, style]}>
          {halves.length === 1 ? (
            value
          ) : (
            <>
              <Text style={styles.webHalf}>{halves[0]}</Text>{' '}
              <Text style={styles.webHalf}>{halves[1]}</Text>
            </>
          )}
        </Text>
      </View>
    )
  if (halves.length === 1)
    return <Text style={[styles.end, style]}>{value}</Text>
  return (
    <View style={[styles.end, styles.halves]}>
      <Text style={style}>{halves[0]}</Text>
      <Text style={style}>{halves[1]}</Text>
    </View>
  )
}

/** What a Dates row and the dialog it opens both take. */
interface DateRangeChoice extends StoredDateRange {
  /** Offers a year's four seasons above the calendar. */
  seasons?: boolean
  /** The month the calendar opens on while the range has neither date. */
  now?: Date
  onChoose: DateRangePickerProps['onChoose']
  /** Offers `No end date`, which starts the range on the first day tapped. */
  onNoEnd?: (startsOn: string) => void
  /** Offers `Clear dates`. */
  onClear?: () => void
  /** Eases what a choice in the calendar changes (`DateRangePicker`). */
  eased?: boolean
}

/**
 * A range's calendar, to draw in a dialog the host already has open. A choice
 * closes it, then is reported, so a host's `onChoose` only saves.
 */
export function DateRangeCalendar({
  startsOn,
  endsOn,
  seasons,
  now,
  onChoose,
  onNoEnd,
  onClear,
  eased,
  onClose
}: DateRangeChoice & { onClose: () => void }): React.ReactElement {
  // A lone date opens its month with nothing chosen: seeded as the start, the
  // first tap would end the range rather than start it.
  const lone = startsOn == null ? endsOn : endsOn == null ? startsOn : null
  const other: DateRangePickerProps['other'] = []
  if (onNoEnd != null)
    other.push({
      label: 'No end date',
      needsStart: true,
      onPress: start => {
        if (start == null) return
        onClose()
        onNoEnd(start)
      }
    })
  if (onClear != null)
    other.push({
      label: 'Clear dates',
      onPress: () => {
        onClose()
        onClear()
      }
    })
  return (
    <DateRangePicker
      initial={
        startsOn != null && endsOn != null ? { startsOn, endsOn } : undefined
      }
      now={lone == null ? now : new Date(lone + 'T12:00:00')}
      seasons={seasons}
      other={other}
      eased={eased}
      onChoose={range => {
        onClose()
        onChoose(range)
      }}
      onCancel={onClose}
    />
  )
}

/** A range's calendar in a dialog of its own. */
export function DateRangeDialog({
  visible = true,
  ...given
}: DateRangeChoice & {
  /**
   * On show (the default). Kept drawn with this off, it fades out on close
   * as it last was, whatever its choice changed (a first range brings a way
   * to clear it), and a choice made in it meanwhile does nothing.
   */
  visible?: boolean
  onClose: () => void
}): React.ReactElement {
  const shown = useRef(given)
  if (visible) shown.current = given
  const { onChoose, onNoEnd, onClear, ...props } = shown.current
  return (
    <PickerDialog visible={visible} fades onClose={props.onClose}>
      <DateRangeCalendar
        {...props}
        onChoose={range => {
          if (visible) onChoose(range)
        }}
        onNoEnd={
          onNoEnd == null
            ? undefined
            : startsOn => {
                if (visible) onNoEnd(startsOn)
              }
        }
        onClear={
          onClear == null
            ? undefined
            : () => {
                if (visible) onClear()
              }
        }
      />
    </PickerDialog>
  )
}

export interface DateRangeRowProps extends DateRangeChoice {
  title: string
  /** The value while the range has neither date. */
  emptyText: string
  /** The row's whole accessible name, in place of `<title>: <value>`. */
  accessibilityLabel?: string
  /** Locked: the dates are read and there is nothing to press. */
  disabled?: boolean
  /** A request is out: the row looks as it did and does not press. */
  busy?: boolean
  /** Opens the host's own dialog in place of the row's. */
  onOpen?: () => void
  /**
   * Lines under the title, wrapped, in the row's subtitle text. One that
   * joins grows in and one taken away collapses out, the row easing to its
   * new height.
   */
  notes?: readonly string[]
}

/** One date range as a row of its caller's card, which opens its calendar. */
export function DateRangeRow({
  title,
  emptyText,
  accessibilityLabel,
  disabled = false,
  busy = false,
  onOpen,
  notes = [],
  ...range
}: DateRangeRowProps): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const subtitleStyle = getListRowStyles(theme).subtitle
  // The same list while its lines are the same, so a render of the row
  // alone is not a change of its notes.
  const joined = notes.join('\n')
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const lines = useMemo(() => notes, [joined])
  const noted = useLeaving(lines, line => line)
  // The lines the last range drew: only one that joins grows in, not each
  // one again as the range changes.
  const before = useRef<readonly string[]>(lines)
  useEffect(() => {
    before.current = lines
  }, [lines])
  const value = dateRangeText(range, emptyText, range.seasons)
  // The row's name stands for all it holds, so the notes are its description:
  // a hint on a phone, and on the web tied on by the id of each.
  const noteId = useId()
  const described =
    lines.length === 0
      ? undefined
      : {
          accessibilityHint: lines.join(' '),
          describedBy: lines.map((_, index) => `${noteId}${index}`).join(' ')
        }
  const subtitle =
    noted.entries.length === 0 ? undefined : (
      // Wrapped to the title's column, never widening it: the range at the
      // row's end keeps the room it needs for each date on its own line.
      // A new range changes the column's width, and the lines wrap anew: the
      // old wrapping and the new take each other's place through a fade, the
      // row easing to the new one's height.
      <Reveal style={styles.notes}>
        <InPlaceFade id={value} anchor="start">
          {noted.entries.map(({ key, shown, fresh }) => (
            <Reveal
              key={key}
              shown={shown}
              appear={fresh && !before.current.includes(key)}
              onGone={() => {
                noted.gone(key)
              }}
            >
              <Text
                // A note on its way out no longer describes the row.
                id={shown ? `${noteId}${lines.indexOf(key)}` : undefined}
                style={subtitleStyle}
              >
                {key}
              </Text>
            </Reveal>
          ))}
        </InPlaceFade>
      </Reveal>
    )
  const dialog = useKeptDialog()
  const name = accessibilityLabel ?? `${title}: ${value}`
  // A new range cross-fades with the old; the first one drawn just stands.
  // The row's own exit is its caller's: a fade of the range's own would play
  // over whatever took the row's place. One that takes another number of
  // lines eases the row to its new height, with Reduce Motion on too.
  const end = (
    <Reveal resizes eases boxStyle={styles.fading} style={styles.valueBox}>
      <CarriedFade id={value} anchor="end">
        <RangeValue
          value={value}
          style={[styles.value, disabled && styles.locked]}
        />
      </CarriedFade>
    </Reveal>
  )
  const row = disabled ? (
    // A row with nothing to press has no name or role of its own.
    <View
      accessible
      accessibilityRole="button"
      accessibilityLabel={name}
      accessibilityHint={described?.accessibilityHint}
      aria-describedby={described?.describedBy}
      accessibilityState={{ disabled: true }}
      aria-disabled
    >
      <ListRow title={title} end={end} keepTitle detailContent={subtitle} />
    </View>
  ) : (
    <ListRow
      title={title}
      keepTitle
      accessibilityLabel={name}
      {...described}
      end={end}
      detailContent={subtitle}
      disabled={busy}
      onPress={onOpen ?? dialog.handleOpen}
    />
  )
  return (
    <>
      {row}
      {dialog.opening > 0 && (
        <DateRangeDialog
          key={dialog.opening}
          {...range}
          visible={dialog.visible}
          onClose={dialog.handleClose}
        />
      )}
    </>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  // The range's own width, so it reads on one line wherever the row has room
  // for it and the title; on a narrower row it wraps and the title stays whole
  // (up to half the row, past which the title gives way).
  value: {
    flexShrink: 1,
    minWidth: 0,
    textAlign: 'right' as const,
    color: theme.linkTextColor,
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(1)
  },
  // As wide as the title's column, and adding no width of its own to it.
  notes: { width: 0, minWidth: '100%' as const },
  // A link's colour marks a row that can be pressed.
  locked: { color: theme.primaryTextColor },
  // At the row's right edge, beside the chevron, where the title column stops
  // at half the row.
  end: { marginLeft: 'auto' as const },
  // The value's frame while one range gives way to another: at the right
  // edge, giving way on a narrow row as the value does.
  fading: {
    marginLeft: 'auto' as const,
    flexShrink: 1,
    minWidth: 0
  },
  // Its left edge is the row's own, with none of the room a `Reveal` leaves.
  valueBox: { paddingLeft: 0, alignItems: 'flex-end' as const },
  // In the apps: the halves side by side where they fit, else one above the
  // other, each at the right.
  halves: {
    flexShrink: 1,
    minWidth: 0,
    flexDirection: 'row' as const,
    flexWrap: 'wrap' as const,
    justifyContent: 'flex-end' as const,
    columnGap: theme.rem(0.25)
  },
  webLine: { flexShrink: 1, minWidth: 0, flexDirection: 'row' as const },
  webSpare: { width: 1, minWidth: 0, flexShrink: 1000000 },
  // On the web: a half breaks onto its own line before it breaks inside.
  webHalf: webStyle({ display: 'inline-block' })
}))
