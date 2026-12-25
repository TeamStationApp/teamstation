import React, { useEffect, useMemo, useRef } from 'react'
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
  const columns = useMemo(() => {
    const row = focus?.line === 'division' ? usable.get(focus.id) : undefined
    const drawn =
      focus == null
        ? fields
        : row == null
          ? fields.filter(field => field.id === focus.id)
          : focusOrder(
              fields.filter(field => field.id in row),
              row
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
  }, [fields, focus, onFocus, titles, usable])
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
  const box = {
    width: theme.rem(RANK_COLUMN_REM),
    height: textRem(SPREADSHEET_ROW_REM) - 1
  }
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
        cell={(division, column) => {
          const at = { rowId: division.id, columnId: column.id }
          const label = `${division.name} on ${column.spoken}`
          const rank = usable.get(division.id)?.[column.id]
          if (rank == null)
            return (
              <View style={[styles.none, box]}>
                <Text
                  accessibilityLabel={`${label}: not used`}
                  style={styles.dash}
                >
                  –
                </Text>
              </View>
            )
          return (
            <SpreadsheetCell
              testID={`rank-${division.id}-${column.id}`}
              label={label}
              text={String(rank)}
              open={cursor.isOpen(division.id, column.id)}
              width={box.width}
              align="center"
              keyboardType="decimal-pad"
              accepts={acceptsRank}
              takesFocus={committed.current === `${division.id} ${column.id}`}
              onOpen={() => {
                cursor.open(at)
              }}
              onCommit={(text, move) => {
                const typed = parseRank(text)
                if (typed == null) return `${RANK_REFUSED}.`
                committed.current = `${division.id} ${column.id}`
                if (typed !== rank) {
                  const placed = breakTies(
                    {
                      fieldName: column.title,
                      divisions: divisions.flatMap(({ id, name }) => {
                        const number = usable.get(id)?.[column.id]
                        return number == null
                          ? []
                          : [{ id, name, rank: number }]
                      })
                    },
                    { id: division.id, rank: typed }
                  )
                  onRank(column.id, placed.ranks, placed.notice)
                }
                cursor.move(at, move)
                return undefined
              }}
              onCancel={() => {
                cursor.close()
              }}
            />
          )
        }}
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
