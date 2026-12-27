import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Pressable, type TextInput, View } from 'react-native'

import {
  clockLabel,
  parseTimeRange,
  timeRangeText
} from '../../common/clockText'
import type {
  TeamPreference,
  TeamPreferences
} from '../../common/practiceSettings'
import { WEEKDAYS } from '../../common/weeklyHours'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { Checkbox } from './Checkbox'
import { InPlaceFade } from './InPlaceFade'
import {
  type CellMove,
  type CellPosition,
  SPREADSHEET_ROW_REM,
  SpreadsheetCell,
  type SpreadsheetColumn,
  type SpreadsheetRow,
  SpreadsheetTable,
  useCellCursor
} from './SpreadsheetTable'
import { useTextRem } from './useTextRem'

/**
 * A day's column: a check box, a rule, and a time as wide as `12:30 PM`,
 * about 59 px at 0.875 rem, inside the box's and the field's borders.
 */
export const PREF_COLUMN_REM = 8.25

/** Monday first, as the weeks above the table are; 0 is Sunday. */
const COLUMNS: SpreadsheetColumn[] = [1, 2, 3, 4, 5, 6, 0].map(weekday => ({
  id: String(weekday),
  title: WEEKDAYS[weekday].slice(0, 3),
  spoken: WEEKDAYS[weekday],
  widthRem: PREF_COLUMN_REM
}))
const COLUMN_IDS = COLUMNS.map(column => column.id)

const ALL_DAY = { start: '00:00', end: '24:00' }

function isAllDay({
  start,
  end
}: Pick<TeamPreference, 'start' | 'end'>): boolean {
  return start === ALL_DAY.start && end === ALL_DAY.end
}

/** Why a typed time can't be kept. */
const REFUSED = {
  notTime: 'Type a start and an end time, such as 4:30-7.',
  order: 'End the time after it starts.',
  unclear: 'Say AM or PM, such as 7-10 pm.'
}

/** A team's preferences with one day's set, in the order of the week. */
function withDay(
  days: readonly TeamPreference[],
  preference: TeamPreference
): TeamPreference[] {
  return [
    ...days.filter(day => day.weekday !== preference.weekday),
    preference
  ].sort((a, b) => a.weekday - b.weekday)
}

/** What a whole block of copied cells says, row by row; none for one value. */
function blockOf(text: string, typing: boolean): string[][] | undefined {
  const lines = text.replace(/\r/g, '').replace(/\n+$/, '').split('\n')
  const rows = lines.map(line => line.split('\t'))
  if (rows.some(row => row.length > 1)) return rows
  const alone = typeof parseTimeRange(text) === 'object'
  // With the entry open, text that is no block of times is typed into it, as
  // is one time on two lines.
  if (typing)
    return !alone &&
      rows.length > 1 &&
      rows.every(([value]) => typeof parseTimeRange(value) === 'object')
      ? rows
      : undefined
  return alone ? [[text]] : rows
}

interface PreferredCellProps {
  team: SpreadsheetRow
  weekday: number
  preference: TeamPreference | undefined
  open: boolean
  /** Sets the day's preference from what it is now. */
  change: (
    teamId: string,
    weekday: number,
    next: (before: TeamPreference | undefined) => TeamPreference
  ) => void
  openCell: (at: CellPosition) => void
  closeCell: () => void
  moveFrom: (at: CellPosition, how: CellMove) => void
}

/** One team's day. Memoized: a change draws its own cell alone. */
const PreferredCell = React.memo(function PreferredCell({
  team,
  weekday,
  preference,
  open,
  change,
  openCell,
  closeCell,
  moveFrom
}: PreferredCellProps): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const textRem = useTextRem()
  const day = WEEKDAYS[weekday]
  const label = `${team.name} ${day}`
  const at = { rowId: team.id, columnId: String(weekday) }
  const box = {
    width: textRem(PREF_COLUMN_REM) - 2 * theme.rem(SLOT_REM),
    height: textRem(SPREADSHEET_ROW_REM) - 1 - 2 * theme.rem(ROOM_REM)
  }
  // Filled, by a tap or a paste, its time takes the focus the empty cell had.
  const held = useRef(false)
  useEffect(() => {
    if (preference != null) held.current = false
  }, [preference])
  const allDay = preference != null && isAllDay(preference)
  return (
    <View style={styles.slot}>
      <InPlaceFade id={preference == null ? 'empty' : 'filled'}>
        {preference == null ? (
          <Pressable
            testID={`preferred-${team.id}-${weekday}`}
            accessibilityRole="button"
            accessibilityLabel={`${label}: no preferred time`}
            style={({ pressed }) => [
              styles.box,
              box,
              styles.empty,
              pressed && styles.pressed
            ]}
            onFocus={() => {
              held.current = true
            }}
            onBlur={() => {
              held.current = false
            }}
            onPress={() => {
              held.current = true
              change(team.id, weekday, () => ({
                weekday,
                on: true,
                ...ALL_DAY
              }))
            }}
          />
        ) : (
          <View
            testID={`preferred-${team.id}-${weekday}`}
            style={[styles.box, box]}
          >
            <Checkbox
              hideLabel
              label={`Prefer ${label}`}
              checked={preference.on}
              onPress={() => {
                change(team.id, weekday, (before = preference) => ({
                  ...before,
                  on: !before.on
                }))
              }}
            />
            <View style={styles.divider} />
            <SpreadsheetCell
              testID={`preferred-time-${team.id}-${weekday}`}
              label={`${label} preferred time`}
              text={
                allDay
                  ? 'All\nday'
                  : `${clockLabel(preference.start)}\n${clockLabel(preference.end)}`
              }
              spoken={
                allDay
                  ? 'all day'
                  : `${clockLabel(preference.start)} to ${clockLabel(preference.end)}`
              }
              entry={`${clockLabel(preference.start)}\n${clockLabel(preference.end)}`}
              open={open}
              muted={!preference.on}
              takesFocus={held.current}
              twoLines
              boxed
              align="center"
              fontRem={0.875}
              // The box's borders, the check box's target and the rule.
              width={box.width - 2 - CHECK_BOX - 1}
              height={box.height - 2}
              onOpen={() => {
                openCell(at)
              }}
              onCommit={(text, move) => {
                const range = parseTimeRange(text)
                if (typeof range === 'string') return REFUSED[range]
                change(team.id, weekday, (before = preference) => ({
                  ...before,
                  ...range
                }))
                // Enter on the second line keeps the time where it is.
                moveFrom(at, move === 'down' || move === 'up' ? 'stay' : move)
                return undefined
              }}
              onCancel={closeCell}
            />
          </View>
        )}
      </InPlaceFade>
    </View>
  )
})

/**
 * Teams' preferred practice times, a row a team and a column a weekday. An
 * empty cell tapped prefers that day, all day; its check box turns the time
 * off and on, keeping it, and its time opens an entry of two lines, start over
 * end. A copied cell reads `4:30 PM - 7:00 PM`, and a pasted block fills right
 * and down from the cell it is pasted on, turning each time on.
 */
export function PreferredTimesTable({
  teams,
  value,
  onChange,
  onNotice,
  scrollToKeyboard
}: {
  /** Kept between renders, as `SpreadsheetTable`'s rows are. */
  teams: readonly SpreadsheetRow[]
  value: TeamPreferences
  /** Changes the preferences as they are when it is applied. */
  onChange: (change: (before: TeamPreferences) => TeamPreferences) => void
  /** Says how many pasted values were not times. */
  onNotice?: (message: string, tone?: 'error') => void
  scrollToKeyboard?: (
    input: React.ComponentRef<typeof TextInput>,
    gap: number
  ) => void
}): React.ReactElement {
  const preferenceAt = (
    teamId: string,
    weekday: number
  ): TeamPreference | undefined =>
    value[teamId]?.find(day => day.weekday === weekday)
  const cursor = useCellCursor(
    teams.map(team => team.id),
    COLUMN_IDS,
    ({ rowId, columnId }) => preferenceAt(rowId, Number(columnId)) != null
  )
  // Each cell calls the latest steps through callbacks kept for the table's
  // life, so a change draws only the cells it changes.
  const steps = useRef({ value, onChange, cursor })
  steps.current = { value, onChange, cursor }
  const change = useCallback<PreferredCellProps['change']>(
    (teamId, weekday, next) => {
      const { value, onChange } = steps.current
      const now = value[teamId]?.find(day => day.weekday === weekday)
      const wanted = next(now)
      // A time committed as it was saves nothing.
      if (
        now?.on === wanted.on &&
        now.start === wanted.start &&
        now.end === wanted.end
      )
        return
      onChange(before => {
        const days = before[teamId] ?? []
        return {
          ...before,
          [teamId]: withDay(
            days,
            next(days.find(day => day.weekday === weekday))
          )
        }
      })
    },
    []
  )
  const [handlers] = useState(() => ({
    openCell: (at: CellPosition) => {
      steps.current.cursor.open(at)
    },
    closeCell: () => {
      steps.current.cursor.close()
    },
    moveFrom: (at: CellPosition, how: CellMove) => {
      steps.current.cursor.move(at, how)
    }
  }))
  const paste = (
    { rowId, columnId }: CellPosition,
    text: string,
    typing: boolean
  ): boolean => {
    const block = blockOf(text, typing)
    if (block == null) return false
    const firstRow = teams.findIndex(team => team.id === rowId)
    const firstColumn = COLUMN_IDS.indexOf(columnId)
    const filled: Array<[string, TeamPreference]> = []
    let unread = 0
    block.forEach((values, down) => {
      values.forEach((written, right) => {
        const team = teams[firstRow + down]
        const column = COLUMN_IDS[firstColumn + right]
        // Past the table's edge, or a cell with nothing in it.
        if (team == null || column == null || written.trim() === '') return
        const range = parseTimeRange(written)
        if (typeof range === 'string') unread++
        else
          filled.push([
            team.id,
            { weekday: Number(column), on: true, ...range }
          ])
      })
    })
    cursor.close()
    if (filled.length > 0)
      onChange(before => {
        const next = { ...before }
        for (const [teamId, preference] of filled)
          next[teamId] = withDay(next[teamId] ?? [], preference)
        return next
      })
    if (unread > 0)
      onNotice?.(
        unread === 1
          ? '1 pasted value is not a time and was left out.'
          : `${unread} pasted values are not times and were left out.`,
        'error'
      )
    return true
  }
  return (
    <SpreadsheetTable
      testID="preferred-times"
      nameTitle="Team"
      rows={teams}
      columns={COLUMNS}
      scrollToKeyboard={scrollToKeyboard}
      copyText={({ rowId, columnId }, typed) => {
        const range =
          typed == null
            ? preferenceAt(rowId, Number(columnId))
            : parseTimeRange(typed)
        return range == null || typeof range === 'string'
          ? undefined
          : timeRangeText(range.start, range.end)
      }}
      onPaste={paste}
      cell={(team, column) => {
        const weekday = Number(column.id)
        return (
          <PreferredCell
            team={team}
            weekday={weekday}
            preference={preferenceAt(team.id, weekday)}
            open={cursor.isOpen(team.id, column.id)}
            change={change}
            {...handlers}
          />
        )
      }}
    />
  )
}

/** The room beside a cell's box, and above and below it. */
const SLOT_REM = 0.25
const ROOM_REM = 0.375
/** `Checkbox`'s touch target, in points. */
const CHECK_BOX = 48

const getStyles = cacheStyles((theme: Theme) => ({
  slot: {
    paddingHorizontal: theme.rem(SLOT_REM),
    paddingVertical: theme.rem(ROOM_REM)
  },
  // The week's time fields' frame.
  box: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    borderRadius: theme.rem(theme.radiusRem),
    borderWidth: 1,
    borderColor: theme.inputBorderColor,
    backgroundColor: theme.inputBackgroundColor,
    overflow: 'hidden' as const
  },
  empty: { borderStyle: 'dashed' as const },
  divider: {
    width: 1,
    alignSelf: 'stretch' as const,
    backgroundColor: theme.inputBorderColor
  },
  pressed: { opacity: 0.6 }
}))
