import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Text, type TextInput, View } from 'react-native'

import {
  acceptsRank,
  breakTies,
  effectiveRanks,
  type FieldRanks,
  focusOrder,
  parseRank,
  priorityLevels,
  RANK_REFUSED,
  type RankedDivision,
  type RankKind,
  usableFields
} from '../../common/autoScheduler/fieldRanks'
import type { SetupField } from '../../common/divisionScheduling'
import { fieldLabels } from '../../common/fieldLabels'
import { placeLabel } from '../../common/venues'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { Moved } from './Moved'
import { Reveal } from './Reveal'
import {
  type CellMove,
  type CellPosition,
  SPREADSHEET_ROW_REM,
  SpreadsheetCell,
  type SpreadsheetColumn,
  SpreadsheetTable,
  useCellCursor
} from './SpreadsheetTable'
import { useTextRem } from './useTextRem'

/** A field's column: a shortened venue and its field, on up to three lines. */
export const RANK_COLUMN_REM = 6
/** Room for three lines of a head's text and the padding around them. */
const RANK_HEAD_REM = 4.5

export type RankTableDivision = RankedDivision & { id: string; name: string }
export type RankTableField = Pick<
  SetupField,
  'id' | 'name' | 'venueId' | 'venueName' | 'byVenue' | 'sizes' | 'deleted'
>

/** The one field, or the one division, whose numbers are shown in order. */
export interface RankFocus {
  line: 'field' | 'division'
  id: string
}

/** What each field's column is headed, by its id. */
export function rankColumnTitles(
  fields: readonly RankTableField[]
): Map<string, string> {
  const oneVenue = new Set(fields.map(field => field.venueId)).size === 1
  const labels = fieldLabels([...fields])
  return new Map(
    fields.map(field => [
      field.id,
      oneVenue && !field.byVenue ? field.name : labels.get(field.id)!
    ])
  )
}

export interface PriorityRankTableProps {
  kind: RankKind
  /** The rows, in the league's order. */
  divisions: readonly RankTableDivision[]
  /** The columns, in the league's order: the fields the divisions use. */
  fields: readonly RankTableField[]
  /** Each division's own numbers, by its id. */
  ranks: ReadonlyMap<string, FieldRanks>
  focus: RankFocus | undefined
  /** A field's header or a division's name was tapped. */
  onFocus: (focus: RankFocus) => void
  /**
   * New numbers on a field, by division id: the one typed and each one a tie
   * moved, which `notice` names.
   */
  onRank: (
    fieldId: string,
    ranks: ReadonlyMap<string, number>,
    notice: string | undefined
  ) => void
  /** Scrolls the screen so an open cell sits `gap` above the keyboard. */
  scrollToKeyboard?: (
    input: React.ComponentRef<typeof TextInput>,
    gap: number
  ) => void
}

/** What the cells ask of their table, the same for its whole life. */
interface RankSteps {
  open: (at: CellPosition) => void
  /** Takes the text and moves on, or says why it can't. */
  commit: (at: CellPosition, text: string, move: CellMove) => string | undefined
  cancel: () => void
  /** Whether a cell drawn anew takes the focus: the one just committed. */
  takesFocus: (at: CellPosition) => boolean
}

/**
 * A division's number on a field, or a dash where it can't use it. Memoized:
 * a move from one cell to another draws those two, and a number those it
 * changes.
 */
const RankCell = React.memo(function RankCell({
  divisionId,
  fieldId,
  label,
  rank,
  open,
  steps
}: {
  divisionId: string
  fieldId: string
  label: string
  /** None where the division can't use the field. */
  rank: number | undefined
  open: boolean
  steps: RankSteps
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const textRem = useTextRem()
  const width = textRem(RANK_COLUMN_REM)
  if (rank == null)
    return (
      <View
        style={[
          styles.none,
          { width, height: textRem(SPREADSHEET_ROW_REM) - 1 }
        ]}
      >
        <Text accessibilityLabel={`${label}: not used`} style={styles.dash}>
          –
        </Text>
      </View>
    )
  const at = { rowId: divisionId, columnId: fieldId }
  const { open: openCell, commit, cancel, takesFocus } = steps
  return (
    <SpreadsheetCell
      testID={`rank-${divisionId}-${fieldId}`}
      label={label}
      text={String(rank)}
      open={open}
      width={width}
      align="center"
      keyboardType="decimal-pad"
      accepts={acceptsRank}
      // Asked here, not given: that it no longer does draws no cell.
      takesFocus={takesFocus(at)}
      onOpen={() => {
        openCell(at)
      }}
      onCommit={(text, move) => commit(at, text, move)}
      onCancel={cancel}
    />
  )
})

/**
 * A league's divisions against its fields, a number in each cell a division
 * can use, typed as a spreadsheet's are. A number typed over another
 * division's on the same field moves that one just below it. Focused on a
 * field, it shows that column alone with the highest number first; on a
 * division, that row alone with its highest at the left.
 */
export function PriorityRankTable({
  kind,
  divisions,
  fields,
  ranks,
  focus,
  onFocus,
  onRank,
  scrollToKeyboard
}: PriorityRankTableProps): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const textRem = useTextRem()
  const titles = useMemo(() => rankColumnTitles(fields), [fields])
  /** Each division's number on every field it can use, and on no other. */
  const usable = useMemo(
    () =>
      new Map(
        divisions.map(division => [
          division.id,
          effectiveRanks(
            ranks.get(division.id),
            usableFields(division, fields, kind)
          )
        ])
      ),
    [divisions, fields, kind, ranks]
  )
  const rows = useMemo(() => {
    if (focus == null) return divisions
    if (focus.line === 'division')
      return divisions.filter(division => division.id === focus.id)
    const column: FieldRanks = {}
    for (const [divisionId, numbers] of usable)
      if (focus.id in numbers) column[divisionId] = numbers[focus.id]
    return focusOrder(
      divisions.filter(division => division.id in column),
      column
    )
  }, [divisions, focus, usable])
  // The numbers of a division in focus, which alone order the columns: without
  // one, a new number leaves them as they are.
  const inFocus = focus?.line === 'division' ? usable.get(focus.id) : undefined
  const columns = useMemo(() => {
    const drawn =
      focus == null
        ? fields
        : inFocus == null
          ? fields.filter(field => field.id === focus.id)
          : focusOrder(
              fields.filter(field => field.id in inFocus),
              inFocus
            )
    return drawn.map((field): SpreadsheetColumn => ({
      id: field.id,
      title: titles.get(field.id)!,
      spoken: placeLabel(field),
      widthRem: RANK_COLUMN_REM,
      onPress: () => {
        onFocus({ line: 'field', id: field.id })
      }
    }))
  }, [fields, focus, inFocus, onFocus, titles])
  const cursor = useCellCursor(
    rows.map(row => row.id),
    columns.map(column => column.id),
    ({ rowId, columnId }) => columnId in (usable.get(rowId) ?? {})
  )
  // The cell just committed: a new order with Reduce Motion on draws the table
  // anew, and the focus stays on it when no other cell opens.
  const committed = useRef<string | undefined>(undefined)
  useEffect(() => {
    committed.current = undefined
  })
  const merged = (priorityLevels(usable.values()).at(-1)?.length ?? 0) > 1
  // Each cell calls the latest of these through steps kept for the table's
  // life, so that a change draws only the cells it changes.
  const latest = useRef({ cursor, divisions, onRank, titles, usable })
  latest.current = { cursor, divisions, onRank, titles, usable }
  const [steps] = useState<RankSteps>(() => ({
    open: at => {
      latest.current.cursor.open(at)
    },
    commit: (at, text, move) => {
      const { cursor, divisions, onRank, titles, usable } = latest.current
      const { rowId, columnId } = at
      const typed = parseRank(text)
      if (typed == null) return `${RANK_REFUSED}.`
      committed.current = `${rowId} ${columnId}`
      if (typed !== usable.get(rowId)?.[columnId]) {
        const placed = breakTies(
          {
            fieldName: titles.get(columnId)!,
            divisions: divisions.flatMap(({ id, name }) => {
              const number = usable.get(id)?.[columnId]
              return number == null ? [] : [{ id, name, rank: number }]
            })
          },
          { id: rowId, rank: typed }
        )
        onRank(columnId, placed.ranks, placed.notice)
      }
      cursor.move(at, move)
      return undefined
    },
    cancel: () => {
      latest.current.cursor.close()
    },
    takesFocus: ({ rowId, columnId }) =>
      committed.current === `${rowId} ${columnId}`
  }))
  return (
    <View>
      <SpreadsheetTable
        testID="field-ranks"
        nameTitle="Division"
        rows={rows}
        columns={columns}
        view={
          focus == null
            ? 'all'
            : [focus.line, ...rows, ...columns]
                .map(line => (typeof line === 'string' ? line : line.id))
                .join(' ')
        }
        headerHeight={textRem(RANK_HEAD_REM)}
        scrollToKeyboard={scrollToKeyboard}
        onPressRow={division => {
          onFocus({ line: 'division', id: division.id })
        }}
        cell={(division, column) => (
          <RankCell
            divisionId={division.id}
            fieldId={column.id}
            label={`${division.name} on ${column.spoken}`}
            rank={usable.get(division.id)?.[column.id]}
            open={cursor.isOpen(division.id, column.id)}
            steps={steps}
          />
        )}
      />
      <Reveal shown={merged} gapBefore={theme.rem(0.5)}>
        <Moved>
          <Text style={styles.note}>
            Only the six highest numbers in use are told apart when scheduling.
          </Text>
        </Moved>
      </Reveal>
    </View>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  none: { alignItems: 'center' as const, justifyContent: 'center' as const },
  dash: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.tertiaryTextColor
  },
  note: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.secondaryTextColor
  }
}))
