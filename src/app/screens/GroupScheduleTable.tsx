import React, { useMemo, useRef, useState } from 'react'
import { Text, type TextInput, View } from 'react-native'

import { groupBalance } from '../../common/autoScheduler/groups'
import {
  BUFFER_MINUTES,
  type CrossGroup,
  GAME_MINUTES,
  INTERLEAGUE_GAMES,
  MINUTE_STEP
} from '../../common/divisionScheduling'
import { fieldSizeLabel } from '../../common/venues'
import { Checkbox } from '../components/Checkbox'
import { InPlaceFade } from '../components/InPlaceFade'
import { MovedReveal } from '../components/MovedReveal'
import { Reveal } from '../components/Reveal'
import {
  type CellMove,
  type CellPosition,
  SpreadsheetCell,
  type SpreadsheetColumn,
  type SpreadsheetHandle,
  type SpreadsheetRow,
  SpreadsheetTable,
  useCellCursor
} from '../components/SpreadsheetTable'
import { useTextRem } from '../components/useTextRem'
import { WarningLines } from '../components/WarningLines'
import type { GroupSettings } from '../scheduling/schedulerRun'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'

/** A division group as the table lists it. */
export interface ScheduledGroup {
  group: CrossGroup
  /** What its divisions play at; undefined until one of them is read. */
  settings?: GroupSettings
  /** Whether every division of it is read: until then nothing here is changed. */
  ready: boolean
  /** What its divisions differ in, as after a save that only some took. */
  uneven?: ReadonlyArray<keyof GroupSettings>
}

/** A number of the table: the group's own, or its divisions' settings'. */
export type GroupNumber = 'gameMinutes' | 'bufferMinutes' | 'interleagueGames'

/** What each number takes. */
const NUMBERS: Record<GroupNumber, { min: number; max: number; step: number }> =
  {
    gameMinutes: { ...GAME_MINUTES, step: MINUTE_STEP },
    bufferMinutes: { ...BUFFER_MINUTES, step: MINUTE_STEP },
    interleagueGames: { ...INTERLEAGUE_GAMES, step: 1 }
  }
const isNumber = (column: string): column is GroupNumber => column in NUMBERS

const COLUMNS: SpreadsheetColumn[] = [
  { id: 'fieldSize', title: 'Field size', widthRem: 6 },
  { id: 'gameMinutes', title: 'Game minutes', widthRem: 6.5 },
  { id: 'bufferMinutes', title: 'Between-game mins', widthRem: 7.5 },
  { id: 'interleagueGames', title: 'Number interleague games', widthRem: 8.5 },
  { id: 'exhibition', title: 'Make interleague exhibition', widthRem: 8.5 }
]
const COLUMN_IDS = COLUMNS.map(column => column.id)

/** A division of the run, as a group's warning names it. */
export interface GroupMember {
  id: string
  /** Its name, with its league's where the run has several. */
  name: string
  teams: ReadonlyArray<{ id: string; name: string }>
}

const games = (count: number): string =>
  `${count} interleague game${count === 1 ? '' : 's'}`

/**
 * Why a group's teams can't all pair up, a line for each reason: none until
 * the run's divisions are read.
 */
export function balanceLines(
  group: CrossGroup,
  members: ReadonlyMap<string, GroupMember> | undefined
): string[] {
  if (members == null) return []
  const teams = Object.fromEntries(
    group.divisionIds.map(id => [
      id,
      (members.get(id)?.teams ?? []).map(team => team.id)
    ])
  )
  const { odd, short } = groupBalance(group, teams)
  const lines = short.map(
    ({ divisionId, wanted, available }) =>
      `${group.name} can’t pair up: ${members.get(divisionId)?.name ?? 'A division'} needs ${games(wanted)}, and the other divisions can play ${available}.`
  )
  // A division that needs more than the others can play says it all.
  if (odd == null || lines.length > 0) return lines
  const each = group.interleagueGames[odd.divisionId]
  const alike = group.divisionIds.every(
    id => group.interleagueGames[id] === each
  )
  const count = Object.values(teams).reduce((sum, ids) => sum + ids.length, 0)
  const name = members
    .get(odd.divisionId)
    ?.teams.find(team => team.id === odd.teamId)?.name
  const total = alike
    ? `${count} teams × ${games(each)} is odd`
    : 'its teams’ interleague games add up to an odd number'
  return [
    `${group.name} can’t pair up: ${total}. ${name ?? 'One team'} plays ${each - 1}.`
  ]
}

interface Row extends SpreadsheetRow {
  tint: string
}

/**
 * What a group plays at in a column, its interleague games as its first
 * division has them; undefined until it is read.
 */
const numberOf = (
  { group, settings }: ScheduledGroup,
  column: GroupNumber
): number | undefined =>
  column === 'interleagueGames'
    ? group.interleagueGames[group.divisionIds[0]]
    : settings?.[column]

/** What the cells ask of their table, the same for its whole life. */
interface GroupSteps {
  chooseSize: (groupId: string) => void
  setExhibition: (groupId: string, exhibition: boolean) => void
  open: (at: CellPosition) => void
  /** Takes the text and moves on, or says why it can't. */
  commit: (
    groupId: string,
    column: GroupNumber,
    title: string,
    text: string,
    move: CellMove
  ) => string | undefined
  handleCancel: () => void
}

/**
 * A group's field size, one of its numbers or its check box. Memoized: a move
 * from one cell to another draws those two, and a change of the page none.
 */
const GroupCell = React.memo(function GroupCell({
  groupId,
  groupName,
  columnId,
  title,
  widthRem,
  text,
  ready,
  open,
  exhibition,
  steps
}: {
  groupId: string
  groupName: string
  columnId: string
  /** What its column is headed. */
  title: string
  widthRem: number
  text: string
  ready: boolean
  open: boolean
  exhibition: boolean
  steps: GroupSteps
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const width = useTextRem()(widthRem)
  const shared = {
    testID: `group-cell-${groupId}-${columnId}`,
    label: `${groupName} ${title}`,
    text,
    disabled: !ready,
    open,
    width
  }
  return (
    // What can't be changed yet fades into what can.
    <InPlaceFade id={ready ? 'ready' : 'unread'}>
      {columnId === 'exhibition' ? (
        <View style={[styles.check, { width }]}>
          <Checkbox
            hideLabel
            label={`${groupName}: ${title}`}
            checked={exhibition}
            disabled={!ready}
            onPress={() => {
              steps.setExhibition(groupId, !exhibition)
            }}
          />
        </View>
      ) : isNumber(columnId) ? (
        <SpreadsheetCell
          {...shared}
          keyboardType="number-pad"
          accepts={typed => /^\d{0,3}$/.test(typed)}
          onOpen={() => {
            steps.open({ rowId: groupId, columnId })
          }}
          onCommit={(typed, move) =>
            steps.commit(groupId, columnId, title, typed, move)
          }
          onCancel={steps.handleCancel}
        />
      ) : (
        <SpreadsheetCell
          {...shared}
          onOpen={() => {
            steps.chooseSize(groupId)
          }}
          onCommit={() => undefined}
          onCancel={() => undefined}
        />
      )}
    </InPlaceFade>
  )
})

/**
 * The run's division groups, a row each, typed in place: what every division
 * of the group plays at, and how many of each team's games are against the
 * group's other divisions. A group whose teams can't all pair up is named in
 * the yellow card under the table.
 */
export function GroupScheduleTable({
  groups,
  members,
  emptyNote,
  gap,
  onChooseSize,
  onSave,
  onExhibition,
  scrollToKeyboard,
  handle
}: {
  groups: readonly ScheduledGroup[]
  /** The run's divisions, by id; undefined until every league is read. */
  members: ReadonlyMap<string, GroupMember> | undefined
  /** What stands in the table's place without a group. */
  emptyNote: string
  /** The gap the page leaves before each part. */
  gap: number
  onChooseSize: (groupId: string) => void
  onSave: (groupId: string, column: GroupNumber, value: number) => void
  onExhibition: (groupId: string, exhibition: boolean) => void
  scrollToKeyboard?: (
    input: React.ComponentRef<typeof TextInput>,
    gap: number
  ) => void
  handle?: React.Ref<SpreadsheetHandle>
}): React.ReactElement {
  const styles = getStyles(useTheme())
  // The table goes whole with its last group, drawn as it was.
  const kept = useRef(groups)
  if (groups.length > 0) kept.current = groups
  const listed = kept.current
  const named = JSON.stringify(
    listed.map(({ group: { id, name, tint } }) => ({ id, name, tint }))
  )
  const rows = useMemo(() => JSON.parse(named) as Row[], [named])
  const cursor = useCellCursor(
    rows.map(row => row.id),
    COLUMN_IDS,
    ({ rowId, columnId }) =>
      isNumber(columnId) &&
      listed.some(({ group, ready }) => ready && group.id === rowId)
  )
  // Each cell calls the latest of these through steps kept for the table's
  // life, so that a change draws only the cells it changes.
  const latest = useRef({ cursor, listed, onChooseSize, onExhibition, onSave })
  latest.current = { cursor, listed, onChooseSize, onExhibition, onSave }
  const [steps] = useState<GroupSteps>(() => ({
    chooseSize: groupId => {
      latest.current.onChooseSize(groupId)
    },
    setExhibition: (groupId, exhibition) => {
      latest.current.onExhibition(groupId, exhibition)
    },
    open: at => {
      latest.current.cursor.open(at)
    },
    commit: (groupId, column, title, text, move) => {
      const { cursor, listed, onSave } = latest.current
      const { min, max, step } = NUMBERS[column]
      const next = Number(text)
      if (text === '' || next < min || next > max || next % step !== 0)
        return `${title}: choose ${min} to ${max}${step === 1 ? '' : `, in ${step}-minute steps`}.`
      const found = listed.find(({ group }) => group.id === groupId)
      // Typed again, it goes to those that have yet to take it.
      if (
        found != null &&
        (next !== numberOf(found, column) ||
          (column === 'interleagueGames' &&
            Object.values(found.group.interleagueGames).some(
              each => each !== next
            )) ||
          found.uneven?.some(item => item === column) === true)
      )
        onSave(groupId, column, next)
      cursor.move({ rowId: groupId, columnId: column }, move)
      return undefined
    },
    handleCancel: () => {
      latest.current.cursor.close()
    }
  }))
  return (
    <>
      <MovedReveal shown={groups.length === 0} gapBefore={gap}>
        <Text style={styles.note}>{emptyNote}</Text>
      </MovedReveal>
      {/* The table takes the page's move by itself. */}
      <Reveal shown={groups.length > 0} gapBefore={gap}>
        <SpreadsheetTable
          testID="group-schedule-table"
          handle={handle}
          nameTitle="Group"
          rows={rows}
          columns={COLUMNS}
          scrollToKeyboard={scrollToKeyboard}
          cell={(row, column) => {
            const found = listed.find(({ group }) => group.id === row.id)
            if (found == null) return null
            const { group, settings, ready } = found
            const { id } = column
            return (
              <GroupCell
                groupId={group.id}
                groupName={group.name}
                columnId={id}
                title={column.title}
                widthRem={column.widthRem}
                text={
                  isNumber(id)
                    ? String(numberOf(found, id) ?? '')
                    : settings == null
                      ? ''
                      : fieldSizeLabel(settings.fieldSize)
                }
                ready={ready}
                open={isNumber(id) && cursor.isOpen(row.id, id)}
                exhibition={id === 'exhibition' && group.exhibition}
                steps={steps}
              />
            )
          }}
        />
      </Reveal>
      <WarningLines
        testID="group-warnings"
        gap={gap}
        lines={groups.flatMap(({ group }) =>
          balanceLines(group, members).map((text, index) => ({
            key: `${group.id}:${index}`,
            text
          }))
        )}
      />
    </>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  note: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.secondaryTextColor
  },
  // The box's touch target, 48 points, is wider than its square of 24: moved
  // left, the square starts under the heading, where the other cells' values
  // do.
  check: { left: theme.rem(0.375) - (48 - 24) / 2 }
}))
