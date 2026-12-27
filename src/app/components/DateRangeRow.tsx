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
import { useMovedTransition } from './presenceMotion'
import { Reveal, useLeaving } from './Reveal'
import { useMotionPreference } from './useMotionPreference'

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
    // a box of its own that the line breaks around. As it leaves with its card
    // it keeps its width in whole points (`CarriedFade`), which may be a
    // fraction less than the line needs: the spare point beside it gives way
    // first.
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

interface NotesProps {
  /** The row's range, as written. */
  value: string
  lines: readonly string[]
  /** The id of a line that stands: one on its way out describes the row no more. */
  idOf: (line: string) => string
  style: StyleProp<TextStyle>
}

/**
 * The lines under the row's title. Wrapped to the title's column, never
 * widening it: the range at the row's end keeps the room it needs for each
 * date on its own line.
 *
 * A new range changes the column's width, and the lines wrap anew: the old
 * wrapping and the new take each other's place through a fade, the row easing
 * to the new one's height.
 */
function MovingNotes({
  value,
  lines,
  idOf,
  style
}: NotesProps): React.ReactElement | null {
  const styles = getStyles(useTheme())
  const { entries, gone } = useLeaving(lines, line => line)
  // The lines the last range drew: only one that joins grows in, not each
  // one again as the range changes.
  const before = useRef<readonly string[]>(lines)
  useEffect(() => {
    before.current = lines
  }, [lines])
  if (entries.length === 0) return null
  return (
    <Reveal style={styles.notes}>
      <InPlaceFade id={value} anchor="start">
        {entries.map(({ key, shown, fresh }) => (
          <Reveal
            key={key}
            shown={shown}
            appear={fresh && !before.current.includes(key)}
            onGone={() => {
              gone(key)
            }}
          >
            <Text id={shown ? idOf(key) : undefined} style={style}>
              {key}
            </Text>
          </Reveal>
        ))}
      </InPlaceFade>
    </Reveal>
  )
}

/**
 * The same with Reduce Motion on. A line that joins or leaves, and each one a
 * new range wraps anew, fades where it stands. They are drawn in the render
 * that changes them, so that what they move fades along in it.
 */
function FadedNotes({
  value,
  lines,
  idOf,
  layout,
  style
}: NotesProps & {
  /** The fade of a line to its new place. */
  layout: ReturnType<typeof useMovedTransition>
}): React.ReactElement | null {
  const styles = getStyles(useTheme())
  const wrapped = useMemo(
    () => lines.map(line => ({ line, key: `${value}\n${line}` })),
    [lines, value]
  )
  const { entries, gone } = useLeaving(wrapped, ({ key }) => key)
  if (entries.length === 0) return null
  return (
    <View style={styles.notes}>
      {entries.map(({ key, item, shown, fresh }) => (
        <Reveal
          key={key}
          shown={shown}
          appear={fresh}
          layout={layout}
          onGone={() => {
            gone(key)
          }}
        >
          <Text id={shown ? idOf(item.line) : undefined} style={style}>
            {item.line}
          </Text>
        </Reveal>
      ))}
    </View>
  )
}

/**
 * The row's range with Reduce Motion on: a new one fades in at its own place
 * as the old fades out where it stood, and one that a line beside it moves
 * fades to its new place. Each keeps its own box: a box that changed size
 * would be drawn squashed as it faded to its new place.
 */
function FadedValue({
  value,
  layout,
  draw
}: {
  value: string
  layout: ReturnType<typeof useMovedTransition>
  draw: (value: string) => React.ReactNode
}): React.ReactElement {
  const values = useMemo(() => [value], [value])
  const { entries, gone } = useLeaving(values, text => text)
  return (
    <>
      {entries.map(({ key, shown, fresh }) => (
        <Reveal
          key={key}
          shown={shown}
          appear={fresh}
          layout={layout}
          onGone={() => {
            gone(key)
          }}
        >
          {draw(key)}
        </Reveal>
      ))}
    </>
  )
}

/** What a Dates row and the dialog it opens both take. */
interface DateRangeChoice extends StoredDateRange {
  /** Offers a year's four seasons above the calendar. */
  seasons?: boolean
  /**
   * The calendar's own changes move, and its dialog stays drawn as it closes,
   * leaving the way it came.
   */
  animated?: boolean
  /** The month the calendar opens on while the range has neither date. */
  now?: Date
  onChoose: DateRangePickerProps['onChoose']
  /** Offers `No end date`, which starts the range on the first day tapped. */
  onNoEnd?: (startsOn: string) => void
  /** Offers `Clear dates`. */
  onClear?: () => void
}

/**
 * A range's calendar, to draw in a dialog the host already has open. A choice
 * closes it, then is reported, so a host's `onChoose` only saves.
 */
export function DateRangeCalendar({
  startsOn,
  endsOn,
  seasons,
  animated,
  now,
  onChoose,
  onNoEnd,
  onClear,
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
      animated={animated}
      other={other}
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
  opening,
  ...given
}: DateRangeChoice & {
  /**
   * On show (the default). Kept drawn with this off, it leaves as it last
   * was, whatever its choice changed (a first range brings a way to clear
   * it), and a press in it meanwhile does nothing.
   */
  visible?: boolean
  /** Counts its openings, for one kept drawn: each starts the calendar afresh. */
  opening?: number
  onClose: () => void
}): React.ReactElement {
  const shown = useRef(given)
  if (visible) shown.current = given
  const { onChoose, onNoEnd, onClear, onClose, ...props } = shown.current
  const close = (): void => {
    if (visible) onClose()
  }
  return (
    <PickerDialog
      visible={visible}
      fades={props.animated !== true}
      onClose={close}
    >
      <DateRangeCalendar
        key={opening}
        {...props}
        onClose={close}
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

/** For a row whose host gives it no notes, ever. */
const NO_NOTES: readonly string[] = []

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
  /**
   * With Reduce Motion on, a new range takes its height at once and fades in
   * at its own place, rather than easing the row: for a host that fades what
   * is under the row to its new place (`useMovedTransition`), as on the phones
   * each frame of an ease would start that fade over. A row with notes, whose
   * own parts move so, always does.
   */
  settles?: boolean
}

/** One date range as a row of its caller's card, which opens its calendar. */
export function DateRangeRow({
  title,
  emptyText,
  accessibilityLabel,
  disabled = false,
  busy = false,
  onOpen,
  notes = NO_NOTES,
  settles = notes !== NO_NOTES,
  ...range
}: DateRangeRowProps): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const subtitleStyle = getListRowStyles(theme).subtitle
  const reduced = useMotionPreference(true)
  // The same list while its lines are the same, so a render of the row
  // alone is not a change of its notes.
  const joined = notes.join('\n')
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const lines = useMemo(() => notes, [joined])
  const value = dateRangeText(range, emptyText, range.seasons)
  // The row's name stands for all it holds, so the notes are its description:
  // a hint on a phone, and on the web tied on by the id of each.
  const noteId = useId()
  const idOf = (line: string): string => `${noteId}${lines.indexOf(line)}`
  const described =
    lines.length === 0
      ? undefined
      : {
          accessibilityHint: lines.join(' '),
          describedBy: lines.map(idOf).join(' ')
        }
  // With Reduce Motion on, what a line joining or leaving moves fades to its
  // new place: the lines under it, the range and the chevron. A new range is
  // not a reason: its host may fade the whole row as it saves one, and each
  // part would move twice.
  const moved = useMovedTransition(joined)
  const noted = { value, lines, idOf, style: subtitleStyle }
  const subtitle = reduced ? (
    <FadedNotes {...noted} layout={moved} />
  ) : (
    <MovingNotes {...noted} />
  )
  const dialog = useKeptDialog()
  const name = accessibilityLabel ?? `${title}: ${value}`
  const draw = (text: string): React.ReactElement => (
    <RangeValue
      value={text}
      style={[styles.value, disabled && styles.locked]}
    />
  )
  // A new range cross-fades with the old; the first one drawn just stands.
  // The row's own exit is its caller's: a fade of the range's own would play
  // over whatever took the row's place. One that takes another number of
  // lines eases the row to its new height, with Reduce Motion on too, but in
  // a row that settles.
  const end = (
    <View style={styles.fading}>
      {reduced && settles ? (
        <FadedValue value={value} layout={moved} draw={draw} />
      ) : (
        <Reveal
          resizes
          eases
          boxStyle={styles.valueBox}
          style={styles.valueRoom}
        >
          <CarriedFade id={value} anchor="topEnd">
            {draw(value)}
          </CarriedFade>
        </Reveal>
      )}
    </View>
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
      // Only a note moves it, never the row's own ease.
      chevronLayout={notes === NO_NOTES ? undefined : moved}
      onPress={onOpen ?? dialog.handleOpen}
    />
  )
  return (
    <>
      {row}
      {dialog.opening > 0 && (
        <DateRangeDialog
          // One that scales as it leaves is the same dialog as it opens again.
          key={range.animated === true ? undefined : dialog.opening}
          {...range}
          visible={dialog.visible}
          opening={dialog.opening}
          onClose={dialog.handleClose}
        />
      )}
    </>
  )
}

/** How far left of a range its box reaches: past the widest range's own width. */
const VALUE_REACH_REM = 16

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
    minWidth: 0,
    alignItems: 'flex-end' as const
  },
  // The box a new range eases cuts what is outside it: it reaches to the left
  // over the row's title, taking no more room, so that a wider range leaving
  // is drawn whole.
  valueBox: { marginLeft: -theme.rem(VALUE_REACH_REM) },
  valueRoom: {
    paddingLeft: theme.rem(VALUE_REACH_REM),
    alignItems: 'flex-end' as const
  },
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
