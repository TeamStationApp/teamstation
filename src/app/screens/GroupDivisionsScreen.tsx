import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import {
  ActivityIndicator,
  Platform,
  Pressable,
  type ScrollView,
  Text,
  View,
  type ViewStyle
} from 'react-native'
import Animated, {
  type AnimatedStyle,
  interpolateColor,
  ReduceMotion,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import type { TeamStationClient } from '../../common/api'
import type { CrossGroup, ScheduleSetup } from '../../common/divisionScheduling'
import {
  Button,
  Screen,
  StepHeader,
  useBreakpoint,
  WideTable
} from '../components'
import { CardThemeScope } from '../components/ActionRow'
import { BluePillButton } from '../components/BluePillButton'
import { DangerText } from '../components/DangerText'
import { GroupEmblem } from '../components/GroupEmblem'
import { InPlaceFade } from '../components/InPlaceFade'
import { Moved, MoveScope, useNudge } from '../components/Moved'
import { FIRST_STEPS, ONE_FRAME, paced } from '../components/pacedMotion'
import {
  EASE_OUT,
  SIZE_EASE,
  useReorderedRows,
  withFirstFrameTiming
} from '../components/presenceMotion'
import { Reveal, useLeaving } from '../components/Reveal'
import { scrollPageToKeyboard } from '../components/revealAboveKeyboard'
import {
  PHONE_NAMES_REM,
  SpreadsheetCell,
  SpreadsheetCells,
  useOpening,
  WIDE_NAMES_REM
} from '../components/SpreadsheetTable'
import { useMotionPreference } from '../components/useMotionPreference'
import { useTextRem } from '../components/useTextRem'
import { wideTableStrip } from '../components/WideTable'
import {
  changeRunGroup,
  groupRunDivisions,
  openSchedulerRun,
  readRunLeagues,
  type RunState,
  ungroupRunDivision,
  useSchedulerRun
} from '../scheduling/schedulerRun'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'

/**
 * A row's height, its line included, in the names and in every league, at the
 * normal text size.
 */
export const GROUP_ROW_REM = 3.5
/** Room for a league's emblem over two lines of its name. */
const HEAD_REM = 5.25
const COLUMN_REM = 10

/** Colour and opacity only, so Reduce Motion keeps them. */
const EASE_IN_MS = {
  duration: 160,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}
const EASE_OUT_MS = { ...EASE_IN_MS, duration: 120 }
/** As a row grows (`Reveal`), which the name's box does with it. */
const GROW = { ...EASE_IN_MS, duration: 220 }
/** On the phones, on the rows' own curve: both draw one step in each frame. */
const GROW_WITH_ROWS = { ...GROW, easing: SIZE_EASE }

interface NamedDivision {
  id: string
  name: string
}

/** One league's column of the grid. */
interface Column {
  id: string
  name: string
  imageUrl: string | null
  divisions: readonly NamedDivision[]
}

/** A row of one column: a division, or an empty place kept level with one. */
export interface GridCell {
  key: string
  division?: NamedDivision
  group?: CrossGroup
}

/** How many rows each group takes: the most divisions one league has in it. */
export function groupSpans(
  columns: ReadonlyArray<Pick<Column, 'divisions'>>,
  groups: readonly CrossGroup[]
): Map<string, number> {
  return new Map(
    groups.map(group => [
      group.id,
      Math.max(
        1,
        ...columns.map(
          ({ divisions }) =>
            divisions.filter(({ id }) => group.divisionIds.includes(id)).length
        )
      )
    ])
  )
}

/**
 * A league's column as one keyed list: each group's divisions of it at the
 * top, a row each, with a spacer in each of the group's rows it leaves empty;
 * then its other divisions; then a spacer for each row only others have. A
 * division keeps its key wherever it stands, so it slides there.
 */
export function columnCells(
  divisions: readonly NamedDivision[],
  groups: readonly CrossGroup[],
  spans: ReadonlyMap<string, number>,
  rows: number
): GridCell[] {
  const cells: GridCell[] = []
  const grouped = new Set<string>()
  for (const group of groups) {
    const own = divisions.filter(({ id }) => group.divisionIds.includes(id))
    for (const division of own) {
      grouped.add(division.id)
      cells.push({ key: division.id, division, group })
    }
    for (let row = own.length; row < (spans.get(group.id) ?? 1); row++)
      cells.push({ key: `spacer-${group.id}-${row}` })
  }
  for (const division of divisions)
    if (!grouped.has(division.id)) cells.push({ key: division.id, division })
  for (let row = 0; cells.length < rows; row++)
    cells.push({ key: `empty-${row}` })
  return cells
}

/** How many rows the grid has: every group's, then the longest league's rest. */
export function gridRows(
  columns: ReadonlyArray<Pick<Column, 'divisions'>>,
  groups: readonly CrossGroup[],
  spans: ReadonlyMap<string, number>
): number {
  const grouped = new Set(groups.flatMap(group => group.divisionIds))
  const above = [...spans.values()].reduce((sum, span) => sum + span, 0)
  return (
    above +
    Math.max(
      0,
      ...columns.map(
        ({ divisions }) => divisions.filter(({ id }) => !grouped.has(id)).length
      )
    )
  )
}

/** The chosen cells after a tap: those of one group alone, and of none. */
export function toggled(
  selected: readonly string[],
  divisionId: string,
  groups: readonly CrossGroup[]
): string[] {
  if (selected.includes(divisionId))
    return selected.filter(id => id !== divisionId)
  const groupOf = (id: string): CrossGroup | undefined =>
    groups.find(group => group.divisionIds.includes(id))
  const group = groupOf(divisionId)
  // One group at a time: a division of another starts again from it.
  return [
    ...selected.filter(id => {
      const other = groupOf(id)
      return group == null || other == null || other === group
    }),
    divisionId
  ]
}

const keyOf = (cell: { key: string }): string => cell.key

/**
 * Groups divisions of the run's leagues, for their teams to play each other:
 * a grid with a column a league, the run's own first, and the group's name
 * beside its rows at the top. A tap selects a division; two or more are
 * grouped, or added to the group one of them is in, and one of a group's is
 * taken out of it. Only the run's seasons' divisions are listed.
 */
export function GroupDivisionsScreen({
  client,
  leagueId,
  runSeasonId,
  onNotice
}: {
  client: TeamStationClient
  /** The league whose Auto-Scheduler this is. */
  leagueId: string
  runSeasonId?: string
  /** Says what could not be saved, over the page. */
  onNotice: (message: string, tone?: 'error') => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const gap = theme.rem(1)
  const run = useSchedulerRun(client, leagueId)
  /** The run's own league, as its column is headed; none until it is read. */
  const [league, setLeague] = useState<{
    name: string
    imageUrl: string | null
  }>()
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const [selected, setSelected] = useState<readonly string[]>([])
  const page = useRef<React.ComponentRef<typeof ScrollView>>(null)
  // Opened by its address, the run is not read yet; opened from the
  // Auto-Scheduler, it is.
  useEffect(() => {
    let active = true
    setError('')
    Promise.all([
      openSchedulerRun(client, leagueId, runSeasonId).then(() => {
        readRunLeagues(client, leagueId)
      }),
      // Without it the league's column is still there, unnamed.
      client.leagueBrief(leagueId).then(
        ({ group }) => {
          if (active) setLeague({ name: group.name, imageUrl: group.imageUrl })
        },
        () => {
          if (active) setLeague({ name: '', imageUrl: null })
        }
      )
    ]).catch(() => {
      if (active) setError('The divisions could not load. Try again.')
    })
    return () => {
      active = false
    }
  }, [client, leagueId, runSeasonId, revision])
  const columns = useMemo(
    () =>
      columnsOf(run, {
        id: leagueId,
        ...(league ?? { name: '', imageUrl: null })
      }),
    [run, leagueId, league]
  )
  const ready = run.loaded && league != null
  const { groups } = run
  // The same one for the screen's life, so that neither a tap nor a change of
  // the groups draws a division that it leaves as it was.
  const grouped = useRef(groups)
  grouped.current = groups
  const toggle = useCallback((id: string): void => {
    const groups = grouped.current
    setSelected(now => toggled(now, id, groups))
  }, [])
  // A division that left the run is selected no more.
  const listed = new Set(
    columns.flatMap(column => column.divisions.map(({ id }) => id))
  )
  const chosen = selected.filter(id => listed.has(id))
  const inGroup = (id: string): boolean =>
    groups.some(group => group.divisionIds.includes(id))
  const action =
    chosen.length === 1 && inGroup(chosen[0])
      ? 'ungroup'
      : chosen.length > 1 && !chosen.every(inGroup)
        ? 'group'
        : 'none'
  const unread = error !== '' || run.leagues.some(({ error }) => error !== '')
  const failure = useRef('')
  if (unread)
    failure.current =
      error === '' ? 'A league’s divisions could not load. Try again.' : error
  const group = (): void => {
    setSelected([])
    groupRunDivisions(client, leagueId, chosen).catch((refused: unknown) => {
      onNotice(
        refused instanceof Error && refused.message !== ''
          ? refused.message
          : 'The group could not be saved. Try again.',
        'error'
      )
    })
  }
  return (
    <Screen scrollRef={page} wide>
      <MoveScope
        style={styles.page}
        arrangement={[ready, unread, columns.length].join(' ')}
      >
        <Text accessibilityRole="header" style={styles.title}>
          Group divisions
        </Text>
        <View style={styles.instruction}>
          <Text style={[styles.meta, styles.fill]}>
            Tap one division of each league to group them for scheduling.
          </Text>
          {/* As wide with nothing in it, so the words beside it stand still. */}
          <InPlaceFade id={action} anchor="end" style={styles.action}>
            {action === 'group' ? (
              <View style={styles.slot}>
                <BluePillButton
                  compact
                  label="Group Divisions"
                  style={styles.pill}
                  onPress={group}
                />
              </View>
            ) : action === 'ungroup' ? (
              <View style={styles.slot}>
                <DangerText
                  label="Ungroup"
                  style={styles.pill}
                  onPress={() => {
                    setSelected([])
                    ungroupRunDivision(client, leagueId, chosen[0])
                  }}
                />
              </View>
            ) : (
              <View style={styles.slot} />
            )}
          </InPlaceFade>
        </View>
        <Reveal shown={unread} gapBefore={gap} style={styles.failure}>
          <Text accessibilityRole="alert" style={styles.error}>
            {failure.current}
          </Text>
          <Button
            label="Retry"
            kind="secondary"
            onPress={() => {
              if (error === '')
                readRunLeagues(client, leagueId, { fresh: true })
              else setRevision(value => value + 1)
            }}
          />
        </Reveal>
        <Reveal shown={!ready && !unread} gapBefore={gap}>
          <ActivityIndicator accessibilityLabel="Loading the divisions" />
        </Reveal>
        <Reveal shown={ready} gapBefore={gap}>
          <CardThemeScope>
            <GroupGrid
              columns={columns}
              groups={groups}
              selected={chosen}
              onToggle={toggle}
              onRename={(groupId, name) => {
                changeRunGroup(client, leagueId, groupId, { name })
              }}
              scrollToKeyboard={scrollPageToKeyboard(page)}
            />
          </CardThemeScope>
        </Reveal>
        <Moved style={styles.page}>
          <StepHeader title="How it works" />
          <Text style={styles.meta}>
            Grouped divisions play interleague games against each other, set in
            the group table. Tap a grouped division and another, then Group
            Divisions, to add it to that group. Tap a grouped division, then
            Ungroup, to take it out.
          </Text>
        </Moved>
      </MoveScope>
    </Screen>
  )
}

/**
 * The run's leagues, its own first, each with its season's divisions: their
 * names alone, for a setting the grid does not show changes nothing in it.
 */
function columnsOf(
  run: RunState,
  own: { id: string; name: string; imageUrl: string | null }
): Column[] {
  return [
    { ...own, divisions: namesOf(run.own) },
    ...run.leagues.map(league => ({
      id: league.leagueId,
      name: league.name,
      imageUrl: league.imageUrl,
      divisions: namesOf(league.setup)
    }))
  ]
}

const namesOf = (setup: ScheduleSetup | undefined): NamedDivision[] =>
  (setup?.divisions ?? []).map(({ id, name }) => ({ id, name }))

interface GroupGridProps {
  columns: Column[]
  groups: readonly CrossGroup[]
  selected: readonly string[]
  onToggle: (divisionId: string) => void
  onRename: (groupId: string, name: string) => void
  scrollToKeyboard: React.ComponentProps<
    typeof SpreadsheetCells
  >['scrollToKeyboard']
}

/** The grid itself, in the colours that read on its card. */
function GroupGrid({
  selected,
  onToggle,
  onRename,
  scrollToKeyboard,
  ...given
}: GroupGridProps): React.ReactElement {
  const styles = getStyles(useTheme())
  const textRem = useTextRem()
  const phone = useBreakpoint() === 'phone'
  const [naming, setNaming] = useState<string>()
  const [refused, setRefused] = useState('')
  const reduced = useMotionPreference(true)
  const {
    drawn: { columns, groups },
    fade
  } = useFadedMove(
    given,
    JSON.stringify([
      given.columns.map(({ id, divisions }) => [
        id,
        divisions.map(division => division.id)
      ]),
      given.groups.map(({ id, divisionIds }) => [id, divisionIds])
    ])
  )
  const spans = groupSpans(columns, groups)
  const rows = gridRows(columns, groups, spans)
  const nameWidth = textRem(phone ? PHONE_NAMES_REM : WIDE_NAMES_REM)
  // What the names were given, which stop at part of the table: a name's
  // field is as wide.
  const [namesLaid, setNamesLaid] = useState<number>()
  const above = [...spans.values()].reduce((sum, span) => sum + span, 0)
  // Kept while nothing changes: a new list is news to `useLeaving`.
  const named = useSteady<{ key: string; name: string; span: number }>([
    ...groups.map(({ id, name }) => ({ key: id, name, span: spans.get(id)! })),
    ...Array.from({ length: rows - above }, (_, row) => ({
      key: `loose-${row}`,
      name: '',
      span: 0
    }))
  ])
  const names = useLeaving(named, keyOf)
  return (
    <SpreadsheetCells
      onRefusal={setRefused}
      scrollToKeyboard={scrollToKeyboard}
    >
      <Animated.View style={[styles.card, fade]} testID="group-grid">
        <View style={styles.table}>
          <View
            testID="group-names"
            style={[styles.names, { width: nameWidth }]}
            onLayout={event => {
              setNamesLaid(event.nativeEvent.layout.width)
            }}
          >
            <View style={[styles.head, { height: textRem(HEAD_REM) }]}>
              <View style={styles.emblem} />
              <Text numberOfLines={2} style={styles.headText}>
                Division Group Name
              </Text>
            </View>
            {names.entries.map(({ key, item, shown, fresh }) => (
              <Reveal
                key={key}
                shown={shown}
                // With Reduce Motion on, the whole grid fades instead.
                appear={fresh && !reduced}
                fadesOut={false}
                // A phone draws them all on the thread that eases them.
                paced={Platform.OS !== 'web'}
                testID={item.span > 0 ? `group-name-${key}` : undefined}
                onGone={() => {
                  names.gone(key)
                }}
              >
                {item.span > 0 ? (
                  <GroupName
                    id={key}
                    name={item.name}
                    height={textRem(GROUP_ROW_REM * item.span)}
                    width={(namesLaid ?? nameWidth) - 1}
                    open={naming === key}
                    onOpen={() => {
                      setNaming(key)
                    }}
                    onClose={() => {
                      setNaming(undefined)
                    }}
                    onRename={name => {
                      onRename(key, name)
                    }}
                  />
                ) : (
                  <View
                    style={[styles.cell, { height: textRem(GROUP_ROW_REM) }]}
                  />
                )}
              </Reveal>
            ))}
          </View>
          <View style={styles.cells}>
            <WideTable flush>
              <View style={styles.columns}>
                {columns.map((column, index) => (
                  <LeagueColumn
                    key={column.id}
                    column={column}
                    last={index === columns.length - 1}
                    cells={columnCells(column.divisions, groups, spans, rows)}
                    selected={selected}
                    onToggle={onToggle}
                  />
                ))}
              </View>
            </WideTable>
          </View>
        </View>
        <Reveal resizes shown={refused !== ''}>
          <InPlaceFade id={refused} hold>
            <Text accessibilityRole="alert" style={styles.refusal}>
              {refused}
            </Text>
          </InPlaceFade>
        </Reveal>
      </Animated.View>
    </SpreadsheetCells>
  )
}

/** A list that is the same one until what it holds changes. */
function useSteady<T>(items: T[]): T[] {
  const json = JSON.stringify(items)
  return useMemo(() => JSON.parse(json) as T[], [json])
}

/**
 * What the grid draws, where a change of it moves its rows (`arrangement`):
 * what it is given, whose rows then slide. With Reduce Motion on it fades out
 * as it stood, takes the change while nothing of it shows, and fades back in.
 */
function useFadedMove<T>(
  value: T,
  arrangement: string
): { drawn: T; fade: AnimatedStyle<ViewStyle> } {
  const reduced = useMotionPreference(true)
  const [arranged, setArranged] = useState(arrangement)
  const moves = reduced && arranged !== arrangement
  if (!moves && arranged !== arrangement) setArranged(arrangement)
  const last = useRef({ value, arrangement })
  useLayoutEffect(() => {
    last.current = { value: moves ? last.current.value : value, arrangement }
  })
  // What is under the grid moves in the render that takes the change.
  const nudge = useNudge()
  const take = useCallback(() => {
    setArranged(last.current.arrangement)
    nudge()
  }, [nudge])
  const opacity = useSharedValue(1)
  useEffect(() => {
    opacity.value = moves
      ? withFirstFrameTiming(0, EASE_OUT_MS, finished => {
          'worklet'
          if (finished === true) scheduleOnRN(take)
        })
      : withFirstFrameTiming(1, EASE_IN_MS)
  }, [moves, opacity, take])
  const fade = useAnimatedStyle(() => ({ opacity: opacity.value }))
  return { drawn: moves ? last.current.value : value, fade }
}

/** The name's own height, and its field's, in the middle of its box. */
const NAME_REM = 2.25

/**
 * A group's name, in a box as tall as its rows: a tap anywhere edits it. The
 * box eases to its new height as a row joins or leaves its group.
 */
function GroupName({
  id,
  name,
  height,
  width,
  open,
  onOpen,
  onClose,
  onRename
}: {
  id: string
  name: string
  height: number
  width: number
  open: boolean
  onOpen: () => void
  onClose: () => void
  onRename: (name: string) => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const textRem = useTextRem()
  const reduced = useMotionPreference(true)
  const room = theme.rem(0.375)
  const tall = useSharedValue(height)
  // With the commit, as the rows start theirs: a phone can draw a frame before
  // it runs the other effects, and the box would stay a step behind them.
  useLayoutEffect(() => {
    tall.value = reduced
      ? height
      : Platform.OS === 'web'
        ? withTiming(height, GROW)
        : // By the frames drawn, as the rows beside it (`Reveal`'s `paced`).
          paced(withTiming(height, GROW_WITH_ROWS), ONE_FRAME, FIRST_STEPS)
  }, [height, reduced, tall])
  const eased = useAnimatedStyle(() => ({ height: tall.value }))
  const button = useRef<React.ComponentRef<typeof View>>(null)
  const opening = useOpening(open)
  // A key closed the field: the focus goes back to its box.
  const keyed = useRef(false)
  useEffect(() => {
    if (open || !keyed.current) return
    keyed.current = false
    if (Platform.OS === 'web') button.current?.focus()
  }, [open])
  return (
    <Animated.View
      // With Reduce Motion on, the grid shows none of it while it changes, and
      // its height comes with the render: Reanimated's comes after, when what
      // is under the grid (`Moved`) has looked whether it moves. A new view as
      // that setting changes, as a phone keeps the height Reanimated gave one.
      key={reduced ? 'still' : 'eased'}
      style={[styles.nameRow, { padding: room }, reduced ? { height } : eased]}
    >
      <Pressable
        ref={button}
        testID={`group-name-cell-${id}`}
        accessibilityRole="button"
        accessibilityLabel={`Division group name: ${name}`}
        disabled={open}
        style={({ pressed }) => [styles.box, pressed && styles.pressed]}
        onPress={onOpen}
      >
        <InPlaceFade id={open ? opening : `name:${name}`}>
          {open ? (
            <SpreadsheetCell
              testID={`group-name-cell-${id}`}
              label="Division group name"
              text={name}
              open
              boxed
              fontRem={1}
              width={width - 2 * room - 2}
              height={textRem(NAME_REM)}
              onOpen={onOpen}
              onCommit={(text, move) => {
                const next = text.trim()
                if (next === '' || next.length > 60)
                  return 'Name each division group in 1 to 60 characters.'
                keyed.current = move !== 'stay'
                if (next !== name) onRename(next)
                onClose()
                return undefined
              }}
              onCancel={() => {
                keyed.current = true
                onClose()
              }}
            />
          ) : (
            <View style={[styles.nameLine, { height: textRem(NAME_REM) }]}>
              <Text numberOfLines={2} style={styles.groupName}>
                {name}
              </Text>
            </View>
          )}
        </InPlaceFade>
      </Pressable>
    </Animated.View>
  )
}

/** One league's column: its emblem over its name, then its rows. */
function LeagueColumn({
  column,
  last,
  cells,
  selected,
  onToggle
}: {
  column: Column
  /** The last of them: its cells take up the strip at the table's end. */
  last: boolean
  cells: GridCell[]
  selected: readonly string[]
  onToggle: (divisionId: string) => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const textRem = useTextRem()
  const list = useSteady(cells)
  const { entries, gone } = useLeaving(list, keyOf)
  // Nothing here is dragged.
  const dropped = useRef(false)
  const { rows, layout: reordered } = useReorderedRows(entries, dropped)
  const reduced = useMotionPreference(true)
  return (
    <View
      style={{
        width: textRem(COLUMN_REM) + (last ? wideTableStrip(theme) : 0)
      }}
      testID={`group-column-${column.id}`}
    >
      <View
        style={[
          styles.head,
          last && styles.lastCell,
          { height: textRem(HEAD_REM) }
        ]}
        accessible
        accessibilityLabel={column.name}
      >
        <View style={styles.emblem}>
          <GroupEmblem
            kind="league"
            id={column.id}
            name={column.name}
            uri={column.imageUrl}
            size={2}
          />
        </View>
        <Text numberOfLines={2} style={styles.headText}>
          {column.name}
        </Text>
      </View>
      {rows.map(({ key, item, shown, fresh }) => (
        <Reveal
          key={key}
          shown={shown}
          appear={fresh && !reduced}
          fadesOut={false}
          // As the names beside them.
          paced={Platform.OS !== 'web'}
          layout={shown && !reduced ? reordered : undefined}
          onGone={() => {
            gone(key)
          }}
        >
          {item.division == null ? (
            <View style={[styles.cell, { height: textRem(GROUP_ROW_REM) }]} />
          ) : (
            <DivisionCell
              id={item.division.id}
              name={item.division.name}
              last={last}
              tint={item.group?.tint}
              group={item.group?.name}
              selected={selected.includes(item.division.id)}
              onToggle={onToggle}
            />
          )}
        </Reveal>
      ))}
    </View>
  )
}

/**
 * A division, filled with its group's colour, and outlined while selected.
 * Memoized on the words and the colour it shows.
 */
const DivisionCell = React.memo(function DivisionCell({
  id,
  name,
  last,
  tint: colour,
  group,
  selected,
  onToggle
}: {
  id: string
  name: string
  last: boolean
  /** Its group's colour. */
  tint?: CrossGroup['tint']
  /** Its group's name. */
  group?: string
  selected: boolean
  onToggle: (divisionId: string) => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const textRem = useTextRem()
  // The colour it had is what fades out of it.
  const tint = useRef(colour)
  if (group != null) tint.current = colour
  const fill = useFade(group != null)
  const outline = useFade(selected)
  const plain = theme.primaryTextColor
  const filled = useAnimatedStyle(() => ({ opacity: fill.value }))
  const outlined = useAnimatedStyle(() => ({ opacity: outline.value }))
  const words = useAnimatedStyle(() => ({
    color: interpolateColor(fill.value, [0, 1], [plain, ON_TINT])
  }))
  return (
    <Pressable
      testID={`group-division-${id}`}
      accessibilityRole="button"
      accessibilityLabel={group == null ? name : `${name}, in ${group}`}
      accessibilityState={{ selected }}
      // react-native-web does not render `aria-selected` from the state above.
      aria-selected={selected}
      style={({ pressed }) => [
        styles.cell,
        last && styles.lastCell,
        { height: textRem(GROUP_ROW_REM) },
        pressed && styles.pressed
      ]}
      onPress={() => {
        onToggle(id)
      }}
    >
      <Animated.View
        testID="group-tint"
        pointerEvents="none"
        style={[
          styles.over,
          tint.current != null && { backgroundColor: tint.current },
          filled
        ]}
      />
      <Animated.Text numberOfLines={2} style={[styles.divisionName, words]}>
        {name}
      </Animated.Text>
      {/* On a group's colour a white line inside the blue one, which some of
          those colours are too close to. */}
      <Animated.View
        testID="group-outline"
        pointerEvents="none"
        style={[styles.over, styles.outline, outlined]}
      >
        {group != null && <View style={styles.inner} />}
      </Animated.View>
    </Pressable>
  )
})

/** 1 while on and 0 while off, eased between; its first draw stands. */
function useFade(on: boolean): SharedValue<number> {
  const opacity = useSharedValue(on ? 1 : 0)
  useEffect(() => {
    // The grid it is in may fade with it: timed from the render, one slow
    // frame would take away nearly all of both.
    opacity.value = withFirstFrameTiming(
      on ? 1 : 0,
      on ? EASE_IN_MS : EASE_OUT_MS
    )
  }, [on, opacity])
  return opacity
}

/** A picture's initials on its tile are white in every theme. */
const ON_TINT = '#FFFFFF'

const getStyles = cacheStyles((theme: Theme) => ({
  page: { gap: theme.rem(1) },
  fill: { flex: 1 },
  failure: { gap: theme.rem(1) },
  title: {
    fontFamily: theme.primaryTextFont,
    fontSize: theme.rem(1.75),
    color: theme.primaryTextColor
  },
  meta: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.secondaryTextColor
  },
  error: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.dangerColor
  },
  refusal: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.dangerColor,
    paddingHorizontal: theme.rem(0.75),
    paddingVertical: theme.rem(0.5)
  },
  instruction: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: theme.rem(1)
  },
  // The compact pill's own width, and the red text's touch target.
  action: { width: theme.rem(9.5) },
  slot: { height: 48, justifyContent: 'center' as const },
  pill: { alignSelf: 'flex-end' as const },
  card: {
    backgroundColor: theme.cardBackgroundColor,
    borderRadius: theme.rem(0.75),
    paddingVertical: theme.rem(0.25),
    overflow: 'hidden' as const,
    alignSelf: 'flex-start' as const,
    maxWidth: '100%' as const
  },
  table: { flexDirection: 'row' as const },
  // A rule down the names' side, where the leagues slide under.
  names: {
    flexShrink: 0,
    maxWidth: '60%' as const,
    borderRightWidth: 1,
    borderRightColor: theme.defaultBorderColor
  },
  cells: { flexShrink: 1 },
  columns: { flexDirection: 'row' as const },
  // Its words stand as far from the strip as another column's from the next.
  lastCell: { paddingRight: theme.rem(0.75) + wideTableStrip(theme) },
  head: {
    paddingHorizontal: theme.rem(0.75),
    paddingBottom: theme.rem(0.5),
    justifyContent: 'flex-end' as const,
    gap: theme.rem(0.25),
    borderBottomWidth: 1,
    borderBottomColor: theme.defaultBorderColor
  },
  emblem: { height: theme.rem(2), justifyContent: 'center' as const },
  headText: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.75),
    color: theme.secondaryTextColor,
    textTransform: 'uppercase' as const
  },
  // Every row is one height on both sides, its line included.
  cell: {
    paddingHorizontal: theme.rem(0.75),
    justifyContent: 'center' as const,
    borderBottomWidth: 1,
    borderBottomColor: theme.defaultBorderColor
  },
  nameRow: {
    overflow: 'hidden' as const,
    borderBottomWidth: 1,
    borderBottomColor: theme.defaultBorderColor
  },
  // A text field's box.
  box: {
    flex: 1,
    borderRadius: theme.rem(theme.radiusRem),
    borderWidth: 1,
    borderColor: theme.inputBorderColor,
    backgroundColor: theme.inputBackgroundColor,
    justifyContent: 'center' as const,
    overflow: 'hidden' as const
  },
  nameLine: {
    paddingHorizontal: theme.rem(0.375),
    justifyContent: 'center' as const
  },
  groupName: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(1),
    lineHeight: theme.rem(1.125),
    color: theme.inputTextColor
  },
  divisionName: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(1)
  },
  over: {
    position: 'absolute' as const,
    top: 0,
    left: 0,
    right: 0,
    bottom: 0
  },
  outline: { borderWidth: 2, borderColor: theme.scoreActionColor },
  inner: { flex: 1, borderWidth: 1, borderColor: ON_TINT },
  pressed: { opacity: 0.6 }
}))
