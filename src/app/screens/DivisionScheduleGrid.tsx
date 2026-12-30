import React, { useContext, useEffect, useImperativeHandle } from 'react'
import { Platform, Pressable, Text, type TextInput, View } from 'react-native'
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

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
import { GroupEmblem } from '../components/GroupEmblem'
import { InPlaceFade } from '../components/InPlaceFade'
import { EASE_OUT } from '../components/presenceMotion'
import { ControlsBusy } from '../components/RemoveText'
import { Reveal, useLeaving } from '../components/Reveal'
import { PHONE_NAMES_REM, WIDE_NAMES_REM } from '../components/SpreadsheetTable'
import type { GroupTileSource } from '../components/teamTile'
import { useTextRem } from '../components/useTextRem'
import { ValueText } from '../components/ValueText'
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
  | 'interleagueGames'
  | 'doubleheaders'
  | 'maxGamesOnWeekdays'
  | 'maxGamesOnWeekend'
  | 'preferGameOn'

interface Column {
  id: GridColumn
  title: string
  widthRem: number
  value: (division: SetupDivision, group?: GridGroup) => string
}

/** The division group a division is in, as its row reads it. */
export interface GridGroup {
  /** How many of each team's games are against the group's other divisions. */
  interleague: number
}

/** What a division's group sets for it, which its own row does not change. */
const GROUP_COLUMNS: readonly GridColumn[] = [
  'fieldSize',
  'gameMinutes',
  'bufferMinutes',
  'regularGames'
]

/** What a screen reader hears for a division's teams: every active team. */
export function teamsLabel(division: SetupDivision): string {
  return `${division.participants} ${division.participants === 1 ? 'team' : 'teams'}`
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
    value: division => String(division.participants)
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
    title: '# Games',
    widthRem: 5.5,
    value: division => String(division.settings.regularGames)
  },
  {
    id: 'interleagueGames',
    title: '# Interleague',
    widthRem: 7,
    value: (_division, group) => String(group?.interleague ?? 0)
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
 * value's editor, and tapping a name opens the division's page. A division in
 * a group is always scheduled, and plays at what its group plays at. While
 * `ControlsBusy`, no division is chosen or left out and no days are.
 */
export function DivisionScheduleGrid({
  leagueEmblem,
  groupOf = () => undefined,
  divisions,
  selectedIds,
  onToggle,
  onEdit,
  onSaveNumber,
  onOpenDivision,
  onOpenDivisionPage,
  onChooseDays,
  scrollToKeyboard,
  ref
}: {
  /** Whose divisions they are, named at the head of the names. */
  leagueEmblem?: GroupTileSource
  groupOf?: (divisionId: string) => GridGroup | undefined
  /** Kept between renders: a new list is news to `useLeaving`. */
  divisions: SetupDivision[]
  selectedIds?: string[]
  onToggle?: (divisionId: string) => void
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
  /** Saves the days a division prefers, and settles once it has. */
  onChooseDays: (divisionId: string, preferGameOn: GameWeekPart) => unknown
  /** Scrolls the screen so an open cell sits `gap` above the keyboard. */
  scrollToKeyboard?: (input: TextInputInstance, gap: number) => void
  ref?: React.Ref<DivisionScheduleGridHandle>
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const phone = useBreakpoint() === 'phone'
  const numbers = useGridNumberEditor({
    divisionIds: divisions.map(division => division.id),
    canOpen: ({ divisionId, column }) =>
      groupOf(divisionId) == null || !GROUP_COLUMNS.includes(column),
    fades: column => GROUP_COLUMNS.includes(column),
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
  // level with its cells: room for a two-line title, and for two lines of a
  // value or the preferred days' toggle. A column's width follows the text
  // too, so its title's words stay whole.
  const textRem = useTextRem()
  const head = [styles.row, { height: textRem(3.25) }]
  const row = [styles.row, { height: textRem(4) }]
  const constraintsWidth = { width: textRem(CONSTRAINTS_WIDTH_REM) }
  const rows = useLeaving(divisions, idOf)
  /** One half of each row, which comes and goes with its other half. */
  const half = (
    draw: (division: SetupDivision) => React.ReactNode,
    onGone?: (key: string) => void
  ): React.ReactElement[] =>
    rows.entries.map(({ key, item, shown, fresh }) => (
      <Reveal
        key={key}
        shown={shown}
        appear={fresh}
        // A phone draws them all on the thread that eases them.
        paced={Platform.OS !== 'web'}
        onGone={() => {
          onGone?.(key)
        }}
      >
        {shown && draw(item)}
      </Reveal>
    ))
  return (
    <View style={styles.card} testID="division-schedule-grid">
      <View style={styles.table}>
        {/* The names stay put while the cells scroll beside them. */}
        <View
          testID="division-schedule-names"
          style={[
            styles.names,
            { width: textRem(phone ? PHONE_NAMES_REM : WIDE_NAMES_REM) }
          ]}
        >
          <View style={head}>
            {leagueEmblem == null ? (
              <Text style={[styles.name, styles.headText]}>Division</Text>
            ) : (
              <View
                style={styles.league}
                accessible
                accessibilityLabel={`${leagueEmblem.name} divisions`}
              >
                <GroupEmblem {...leagueEmblem} size={1.5} />
                <Text numberOfLines={2} style={[styles.headText, styles.grows]}>
                  {leagueEmblem.name}
                </Text>
              </View>
            )}
          </View>
          {half(division => (
            <View style={[row, styles.nameRow]}>
              <Dimmed on={groupOf(division.id) != null}>
                <ScheduleBox
                  label={`Auto-schedule ${division.name}`}
                  // Its group schedules it, whatever was chosen here.
                  checked={
                    groupOf(division.id) != null ||
                    (selectedIds?.includes(division.id) ?? true)
                  }
                  locked={groupOf(division.id) != null}
                  onToggle={() => onToggle?.(division.id)}
                />
              </Dimmed>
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
                    { width: textRem(column.widthRem) }
                  ]}
                >
                  {column.title}
                </Text>
              ))}
            </View>
            {half(
              division => (
                <View style={row}>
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
                    const group = groupOf(division.id)
                    const value = column.value(division, group)
                    const width = { width: textRem(column.widthRem) }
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
                          <Text style={[styles.value, styles.fixed]}>
                            {value}
                          </Text>
                        </View>
                      )
                    // Its own among its group's, which the step before this one sets.
                    if (id === 'interleagueGames')
                      return (
                        <View
                          key={id}
                          accessible
                          accessibilityLabel={`${division.name} ${column.title}: ${value}`}
                          testID={`grid-interleague-${division.id}`}
                          style={[styles.cell, width]}
                        >
                          <InPlaceFade id={value}>
                            <Text style={[styles.value, styles.fixed]}>
                              {value}
                            </Text>
                          </InPlaceFade>
                        </View>
                      )
                    if (id === 'preferGameOn') {
                      const weekdays = division.settings.maxGamesOnWeekdays ?? 1
                      const weekend = division.settings.maxGamesOnWeekend ?? 1
                      return (
                        <View key={id} style={[styles.cell, width]}>
                          <DaysToggle
                            label={`${division.name} ${column.title}`}
                            value={preferredDays(division.settings)}
                            locked={lockedDays(division.settings)}
                            disabled={weekdays === 0 && weekend === 0}
                            onChange={async next =>
                              await onChooseDays(division.id, next)
                            }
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
                        disabled={group != null && GROUP_COLUMNS.includes(id)}
                        accessibilityState={{
                          disabled: group != null && GROUP_COLUMNS.includes(id)
                        }}
                        style={({ pressed }) => [
                          styles.cell,
                          width,
                          pressed && styles.pressed
                        ]}
                        onPress={() => {
                          onEdit(division.id, id)
                        }}
                      >
                        <InPlaceFade id={value}>
                          <ValueText
                            editable={
                              group == null || !GROUP_COLUMNS.includes(id)
                            }
                            style={styles.value}
                          >
                            {value}
                          </ValueText>
                        </InPlaceFade>
                      </Pressable>
                    )
                  })}
                </View>
              ),
              rows.gone
            )}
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

const idOf = ({ id }: { id: string }): string => id

/**
 * A division's check box. It reads `ControlsBusy` itself, so that a write that
 * goes out or answers draws the boxes and not the grid.
 */
function ScheduleBox({
  locked,
  ...box
}: {
  label: string
  checked: boolean
  /** Its group schedules it. */
  locked: boolean
  onToggle: () => void
}): React.ReactElement {
  const busy = useContext(ControlsBusy)
  return <CheckBox {...box} disabled={busy || locked} />
}

/** The days a division prefers, which reads `ControlsBusy` as its box does. */
function DaysToggle({
  disabled,
  ...toggle
}: {
  label: string
  value: GameWeekPart
  locked: GameWeekPart | undefined
  disabled: boolean
  onChange: (value: GameWeekPart) => unknown
}): React.ReactElement {
  const busy = useContext(ControlsBusy)
  return (
    <VerticalToggle
      {...toggle}
      options={PREFERRED}
      disabled={busy || disabled}
    />
  )
}

/** Opacity only, so Reduce Motion keeps it. */
const DIM = {
  duration: 160,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}

/** Something greyed out while it is `on`, fading there and back. */
function Dimmed({
  on,
  children
}: {
  on: boolean
  children: React.ReactNode
}): React.ReactElement {
  const opacity = useSharedValue(on ? 0.4 : 1)
  useEffect(() => {
    opacity.value = withTiming(on ? 0.4 : 1, DIM)
  }, [on, opacity])
  const style = useAnimatedStyle(() => ({ opacity: opacity.value }))
  return <Animated.View style={style}>{children}</Animated.View>
}

const getStyles = cacheStyles((theme: Theme) => ({
  card: {
    backgroundColor: theme.cardBackgroundColor,
    borderRadius: theme.rem(0.75),
    paddingVertical: theme.rem(0.25),
    overflow: 'hidden' as const
  },
  table: { flexDirection: 'row' as const },
  // A rule down the names' side, where the cells slide under. However large
  // the text, the cells keep room to be read in beside the names.
  names: {
    flexShrink: 0,
    maxWidth: '60%' as const,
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
    fontSize: theme.rem(0.9375)
  },
  fixed: { color: theme.primaryTextColor },
  league: {
    flex: 1,
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: theme.rem(0.5),
    paddingLeft: theme.rem(1),
    paddingRight: theme.rem(0.375)
  },
  grows: { flex: 1 },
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
