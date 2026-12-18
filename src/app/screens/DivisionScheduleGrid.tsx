import React, { useImperativeHandle } from 'react'
import { Pressable, Text, type TextInput, View } from 'react-native'

import {
  doubleheadersLabel,
  type GameWeekPart,
  type ScheduleSettings,
  type SetupDivision
} from '../../common/divisionScheduling'
import { fieldSizeLabel } from '../../common/venues'
import { useBreakpoint, WideTable } from '../components'
import { BluePillButton } from '../components/BluePillButton'
import { CheckBox } from '../components/CheckRow'
import {
  isNumberColumn,
  type NumberColumn,
  useGridNumberEditor
} from '../components/GridNumberCell'
import {
  VerticalToggle,
  type VerticalToggleOption
} from '../components/VerticalToggle'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { changesNotSent } from './ScheduleSendSheet'

type TextInputInstance = React.ComponentRef<typeof TextInput>

/** A column of the grid that has an editor of its own. */
export type GridColumn =
  | 'teams'
  | 'fieldSize'
  | 'gameMinutes'
  | 'bufferMinutes'
  | 'regularGames'
  | 'exhibitionGames'
  | 'doubleheaders'
  | 'maxGamesOnWeekdays'
  | 'maxGamesOnWeekend'
  | 'preferGameOn'

interface Column {
  id: GridColumn
  title: string
  widthRem: number
  value: (division: SetupDivision) => string
}

/** What a screen reader hears for a division's teams. */
export function teamsLabel(division: SetupDivision): string {
  const teams = `${division.participants} ${division.participants === 1 ? 'team' : 'teams'}`
  return division.exhibitionTeams === 0
    ? teams
    : `${teams} and ${division.exhibitionTeams} exhibition ${division.exhibitionTeams === 1 ? 'team' : 'teams'}`
}

/**
 * The Constraints column's width. Its head, CONSTRAINTS, is about 79 px at
 * the header's 0.75 rem; with the cell's padding it needs 91 px, so the next
 * quarter rem up.
 */
const CONSTRAINTS_WIDTH_REM = 5.75

export const GRID_COLUMNS: Column[] = [
  {
    id: 'teams',
    title: 'Teams',
    widthRem: 4.5,
    value: division =>
      division.exhibitionTeams === 0
        ? String(division.participants)
        : `${division.participants} + ${division.exhibitionTeams}`
  },
  {
    id: 'fieldSize',
    title: 'Size',
    // The longest size, 46/60 MP, is 69 px at 0.9375 rem; with the cell's
    // padding it needs 81 px, so the next quarter rem up.
    widthRem: 5.25,
    value: division => fieldSizeLabel(division.settings.fieldSize)
  },
  {
    id: 'gameMinutes',
    title: 'Game MINS',
    widthRem: 5.5,
    value: division => String(division.settings.gameMinutes)
  },
  {
    id: 'bufferMinutes',
    title: 'Between MINS',
    // Its two words fit on one line at the header's 0.75 rem.
    widthRem: 6.25,
    value: division => String(division.settings.bufferMinutes)
  },
  {
    id: 'regularGames',
    title: '# Regular',
    widthRem: 5.5,
    value: division => String(division.settings.regularGames)
  },
  {
    id: 'exhibitionGames',
    title: '# Exhibition',
    widthRem: 6.5,
    value: division => String(division.settings.exhibitionGames)
  },
  {
    id: 'doubleheaders',
    title: 'Doubleheaders',
    widthRem: 8.5,
    value: division => doubleheadersLabel(division.settings.doubleheaders)
  },
  {
    id: 'maxGamesOnWeekdays',
    title: 'Max weekday games',
    widthRem: 6.5,
    value: division => String(division.settings.maxGamesOnWeekdays ?? 1)
  },
  {
    id: 'maxGamesOnWeekend',
    title: 'Max weekend games',
    widthRem: 6.5,
    value: division => String(division.settings.maxGamesOnWeekend ?? 1)
  },
  {
    id: 'preferGameOn',
    title: 'Preferred days',
    widthRem: 6.5,
    value: division => preferredLabel(preferredDays(division.settings))
  }
]

/** The two ends of the Preferred days toggle, weekend on top. */
const PREFERRED: readonly [
  VerticalToggleOption<GameWeekPart>,
  VerticalToggleOption<GameWeekPart>
] = [
  { value: 'weekend', label: 'Weekend' },
  { value: 'weekdays', label: 'Weekday' }
]

function preferredLabel(value: GameWeekPart): string {
  return PREFERRED.find(option => option.value === value)!.label
}

/**
 * The days a division prefers, as the toggle shows them: an option whose
 * maximum is 0 can't be preferred, so the other one is.
 */
export function preferredDays(
  settings: Pick<
    ScheduleSettings,
    'maxGamesOnWeekdays' | 'maxGamesOnWeekend' | 'preferGameOn'
  >
): GameWeekPart {
  if ((settings.maxGamesOnWeekdays ?? 1) === 0) return 'weekend'
  if ((settings.maxGamesOnWeekend ?? 1) === 0) return 'weekdays'
  return settings.preferGameOn ?? 'weekend'
}

/** The option a division's maxima leave no games for, if one of them does. */
function lockedDays(
  settings: Pick<ScheduleSettings, 'maxGamesOnWeekdays' | 'maxGamesOnWeekend'>
): GameWeekPart | undefined {
  if ((settings.maxGamesOnWeekdays ?? 1) === 0) return 'weekdays'
  if ((settings.maxGamesOnWeekend ?? 1) === 0) return 'weekend'
  return undefined
}

/** What a screen can ask of the grid. */
export interface DivisionScheduleGridHandle {
  /** Saves the open number cell, if any: true once nothing is unsaved. */
  flush: () => Promise<boolean>
}

/**
 * One row per chosen division and a column per setting, wider than a phone,
 * so it scrolls sideways beside the division names, which stay put. Each row's
 * Set opens the division's constraints. The number columns are edited in
 * place, like a spreadsheet's cells; tapping any other cell opens that
 * value's editor, and tapping a name opens the division's page.
 */
export function DivisionScheduleGrid({
  divisions,
  selectedIds,
  onToggle,
  disabled = false,
  onEdit,
  onSaveNumber,
  onOpenDivision,
  onOpenDivisionPage,
  onChooseDays,
  scrollToKeyboard,
  ref
}: {
  divisions: SetupDivision[]
  selectedIds?: string[]
  onToggle?: (divisionId: string) => void
  disabled?: boolean
  onEdit: (divisionId: string, column: GridColumn) => void
  /** Resolves null once saved, or the message saying why it wasn't. */
  onSaveNumber: (
    divisionId: string,
    column: NumberColumn,
    value: number
  ) => Promise<string | null>
  /** Opens the division's constraints. */
  onOpenDivision: (divisionId: string) => void
  /** Opens the division's own page. */
  onOpenDivisionPage: (divisionId: string) => void
  /** Saves the days a division prefers. */
  onChooseDays: (divisionId: string, preferGameOn: GameWeekPart) => void
  /** Scrolls the screen so an open cell sits `gap` above the keyboard. */
  scrollToKeyboard?: (input: TextInputInstance, gap: number) => void
  ref?: React.Ref<DivisionScheduleGridHandle>
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const phone = useBreakpoint() === 'phone'
  const numbers = useGridNumberEditor({
    divisionIds: divisions.map(division => division.id),
    valueOf: (divisionId, column) => {
      const settings = divisions.find(
        division => division.id === divisionId
      )?.settings
      if (settings == null) return undefined
      // A division saved before the weekly maxima has neither; each is 1.
      return column === 'maxGamesOnWeekdays' || column === 'maxGamesOnWeekend'
        ? (settings[column] ?? 1)
        : settings[column]
    },
    titleOf: column =>
      GRID_COLUMNS.find(item => item.id === column)?.title ?? column,
    onSave: onSaveNumber,
    scrollToKeyboard
  })
  useImperativeHandle(ref, () => ({ flush: numbers.flush }))
  // Every row is one height in both halves, which keeps a division's name
  // level with its cells.
  const head = [styles.row, styles.head]
  const row = [styles.row, styles.body]
  const constraintsWidth = { width: theme.rem(CONSTRAINTS_WIDTH_REM) }
  return (
    <View style={styles.card} testID="division-schedule-grid">
      <View style={styles.table}>
        {/* The names stay put while the cells scroll beside them. */}
        <View
          testID="division-schedule-names"
          style={[styles.names, { width: theme.rem(phone ? 10 : 12) }]}
        >
          <View style={head}>
            <Text style={[styles.name, styles.headText]}>Division</Text>
          </View>
          {divisions.map(division => (
            <View key={division.id} style={[row, styles.nameRow]}>
              <CheckBox
                label={`Auto-schedule ${division.name}`}
                checked={selectedIds?.includes(division.id) ?? true}
                disabled={disabled}
                onToggle={() => onToggle?.(division.id)}
              />
              <Pressable
                accessibilityRole="link"
                accessibilityLabel={`Open ${division.name}`}
                accessibilityHint={
                  changesNotSent(division) ? 'Changes not sent' : undefined
                }
                style={({ pressed }) => [
                  styles.nameLink,
                  pressed && styles.pressed
                ]}
                onPress={() => {
                  onOpenDivisionPage(division.id)
                }}
              >
                <Text
                  numberOfLines={2}
                  style={[styles.divisionName, styles.link]}
                >
                  {division.name}
                </Text>
                {changesNotSent(division) && (
                  <Text style={styles.sendStatus}>Changes not sent</Text>
                )}
              </Pressable>
            </View>
          ))}
        </View>
        <View style={styles.cells}>
          <WideTable>
            <View style={head}>
              <Text style={[styles.cell, styles.headText, constraintsWidth]}>
                Constraints
              </Text>
              {GRID_COLUMNS.map(column => (
                <Text
                  key={column.id}
                  style={[
                    styles.cell,
                    styles.headText,
                    { width: theme.rem(column.widthRem) }
                  ]}
                >
                  {column.title}
                </Text>
              ))}
            </View>
            {divisions.map(division => (
              <View key={division.id} style={row}>
                <View
                  testID={`grid-constraints-${division.id}`}
                  style={[styles.cell, constraintsWidth]}
                >
                  <BluePillButton
                    compact
                    label="Set"
                    accessibilityLabel={`${division.name}: Set constraints`}
                    onPress={() => {
                      onOpenDivision(division.id)
                    }}
                  />
                </View>
                {GRID_COLUMNS.map(column => {
                  const value = column.value(division)
                  const width = { width: theme.rem(column.widthRem) }
                  const id = column.id
                  // The count is the division's teams, which its own page changes.
                  if (id === 'teams')
                    return (
                      <View
                        key={id}
                        accessible
                        accessibilityLabel={`${division.name} ${column.title}: ${teamsLabel(division)}`}
                        style={[styles.cell, width]}
                      >
                        <Text style={styles.value}>{value}</Text>
                      </View>
                    )
                  if (id === 'preferGameOn') {
                    const weekdays = division.settings.maxGamesOnWeekdays ?? 1
                    const weekend = division.settings.maxGamesOnWeekend ?? 1
                    return (
                      <View key={id} style={[styles.cell, width]}>
                        <VerticalToggle
                          label={`${division.name} ${column.title}`}
                          options={PREFERRED}
                          value={preferredDays(division.settings)}
                          locked={lockedDays(division.settings)}
                          disabled={
                            disabled || (weekdays === 0 && weekend === 0)
                          }
                          onChange={next => {
                            onChooseDays(division.id, next)
                          }}
                        />
                      </View>
                    )
                  }
                  if (isNumberColumn(id))
                    return numbers.cell({
                      divisionId: division.id,
                      divisionName: division.name,
                      column: id,
                      style: [styles.cell, width],
                      textStyle: [styles.value, styles.link]
                    })
                  return (
                    <Pressable
                      key={column.id}
                      accessibilityRole="button"
                      accessibilityLabel={`${division.name} ${column.title}: ${value}`}
                      style={({ pressed }) => [
                        styles.cell,
                        width,
                        pressed && styles.pressed
                      ]}
                      onPress={() => {
                        onEdit(division.id, id)
                      }}
                    >
                      <Text style={[styles.value, styles.link]}>{value}</Text>
                    </Pressable>
                  )
                })}
              </View>
            ))}
          </WideTable>
        </View>
      </View>
      {numbers.error !== '' && (
        <Text accessibilityRole="alert" style={styles.error}>
          {numbers.error}
        </Text>
      )}
    </View>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  card: {
    backgroundColor: theme.cardBackgroundColor,
    borderRadius: theme.rem(0.75),
    paddingVertical: theme.rem(0.25),
    overflow: 'hidden' as const
  },
  table: { flexDirection: 'row' as const },
  // A rule down the names' side, where the cells slide under.
  names: {
    flexShrink: 0,
    borderRightWidth: 1,
    borderRightColor: theme.defaultBorderColor
  },
  // As wide as the cells, or the rest of the card, scrolling within it.
  cells: { flexGrow: 1, flexShrink: 1 },
  row: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    borderBottomWidth: 1,
    borderBottomColor: theme.defaultBorderColor
  },
  // Room for a two-line title.
  head: { height: theme.rem(3.25) },
  // Room for two lines of a value, or the preferred days' toggle.
  body: { height: theme.rem(4) },
  headText: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.75),
    color: theme.secondaryTextColor,
    textTransform: 'uppercase' as const
  },
  nameRow: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    paddingLeft: theme.rem(1)
  },
  nameLink: {
    flex: 1,
    minHeight: theme.rem(3),
    justifyContent: 'center' as const,
    paddingHorizontal: theme.rem(0.75)
  },
  divisionName: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(1)
  },
  sendStatus: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.75),
    color: theme.secondaryTextColor
  },
  name: { paddingHorizontal: theme.rem(1) },
  cell: {
    paddingHorizontal: theme.rem(0.375),
    paddingVertical: theme.rem(0.5),
    justifyContent: 'center' as const
  },
  value: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.primaryTextColor
  },
  link: { color: theme.linkTextColor },
  error: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.dangerColor,
    paddingHorizontal: theme.rem(0.75),
    paddingVertical: theme.rem(0.5)
  },
  pressed: { opacity: 0.6 }
}))
