/**
 * UI MOCKUP ONLY: one league's divisions × fields priority table, for games
 * or practices, typed like a spreadsheet. A typed tie moves the others on
 * that field 0.1 lower, and a notice says what moved. Tapping a field or a
 * division focuses it, sorted with the highest number first.
 */
import React, { useEffect, useState } from 'react'
import { Text, View } from 'react-native'
import Animated from 'react-native-reanimated'

import { Screen, StepHeader } from '../../components'
import { FADE_IN, FADE_OUT } from '../../components/presenceMotion'
import { cacheStyles, type Theme, useTheme } from '../../theme/ThemeContext'
import {
  EditableCell,
  MockTable,
  type TableColumn,
  type TableRow,
  useCellCursor,
  ValueCell
} from './MockTable'
import {
  leagueOf,
  type MockDivision,
  type MockField,
  rankOf,
  type RankKind,
  seasonDivisions,
  setRank,
  usableFields,
  useMock
} from './mockStore'

const RANK_COLUMN_REM = 6

/** 1 to 99, with at most one decimal place. */
function asRank(text: string): number | undefined {
  const trimmed = text.trim()
  if (!/^\d{1,2}(\.\d)?$/.test(trimmed)) return undefined
  const value = Number(trimmed)
  return value >= 1 && value <= 99 ? value : undefined
}

function shown(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1)
}

export function FieldRanksScreen({
  leagueId,
  kind
}: {
  leagueId: string
  kind: RankKind
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const mock = useMock()
  const league = leagueOf(mock, leagueId)
  const [focus, setFocus] = useState<
    { kind: 'field'; id: string } | { kind: 'division'; id: string }
  >()
  const [notice, setNotice] = useState<{ id: number; text: string }>()
  useEffect(() => {
    if (notice == null) return
    const timer = setTimeout(() => {
      setNotice(undefined)
    }, 4000)
    return () => {
      clearTimeout(timer)
    }
  }, [notice])
  // The chosen season's divisions (step 2) that the run schedules.
  const divisions =
    league == null ? [] : seasonDivisions(mock, league).filter(d => d.selected)
  const fields = league?.fields ?? []
  const usable = (division: MockDivision, field: MockField): boolean =>
    league != null &&
    usableFields(league, division, kind).some(f => f.id === field.id)
  const byHighest = <T,>(items: T[], value: (item: T) => number): T[] =>
    items
      .map((item, index) => ({ item, index, v: value(item) }))
      .sort((a, b) => b.v - a.v || a.index - b.index)
      .map(entry => entry.item)
  const shownDivisions =
    focus?.kind === 'field'
      ? byHighest(
          divisions.filter(d => usable(d, fields.find(f => f.id === focus.id)!)),
          d => rankOf(mock, kind, d.id, focus.id)
        )
      : focus?.kind === 'division'
        ? divisions.filter(d => d.id === focus.id)
        : divisions
  const shownFields =
    focus?.kind === 'division'
      ? byHighest(
          fields.filter(f => usable(divisions.find(d => d.id === focus.id)!, f)),
          f => rankOf(mock, kind, focus.id, f.id)
        )
      : focus?.kind === 'field'
        ? fields.filter(f => f.id === focus.id)
        : fields
  const cursor = useCellCursor(shownDivisions.length, shownFields.length, pos =>
    usable(shownDivisions[pos.row], shownFields[pos.col])
  )
  if (league == null)
    return (
      <Screen>
        <Text style={styles.meta}>This league isn’t in the schedule.</Text>
      </Screen>
    )
  // One venue: its fields go by their own names; several: venue, then field.
  const oneVenue = new Set(league.fields.map(field => field.venueName)).size === 1
  const columns: TableColumn[] = shownFields.map(field => ({
    id: field.id,
    title:
      oneVenue || field.venueName === field.name
        ? field.name
        : `${field.venueName} ${field.name}`,
    widthRem: RANK_COLUMN_REM,
    titleLink: true,
    onPressTitle: () => {
      cursor.close()
      setFocus(current =>
        current?.kind === 'field' && current.id === field.id
          ? undefined
          : { kind: 'field', id: field.id }
      )
    }
  }))
  const rows: TableRow[] = shownDivisions.map(division => ({
    id: division.id,
    name: division.name,
    onPressName: () => {
      cursor.close()
      setFocus(current =>
        current?.kind === 'division' && current.id === division.id
          ? undefined
          : { kind: 'division', id: division.id }
      )
    }
  }))
  const title = kind === 'games' ? 'Rank fields for games' : 'Rank fields for practices'
  return (
    <Screen wide>
      <View style={styles.page}>
        <View>
          <Text accessibilityRole="header" style={styles.title}>
            {title}
          </Text>
          <Text style={styles.meta}>{league.name}</Text>
        </View>
        <StepHeader
          title={
            focus == null
              ? 'Divisions and fields'
              : focus.kind === 'field'
                ? `${columns[0]?.title ?? 'Field'}: divisions, highest first`
                : `${rows[0]?.name ?? 'Division'}: fields, highest first`
          }
          actions={
            focus == null
              ? undefined
              : [
                  {
                    label: 'Done',
                    accessibilityLabel: 'Show the whole table',
                    onPress: () => {
                      cursor.close()
                      setFocus(undefined)
                    }
                  }
                ]
          }
        />
        <Text style={styles.note}>
          Tap on the cell for a division or field to edit its priority
          ranking. The higher the number, the higher priority a division has
          to get scheduled for a field. Tap on a field header or a division to
          see its fields or divisions in ranked order.
        </Text>
        {divisions.length === 0 || fields.length === 0 ? (
          <Text style={styles.meta}>
            {divisions.length === 0
              ? 'Choose divisions in step 6.'
              : 'Add fields in step 3.'}
          </Text>
        ) : (
          <MockTable
            nameTitle="Division"
            rows={rows}
            columns={columns}
            cell={(row, column, rowIndex, colIndex) => {
              const division = shownDivisions[rowIndex]
              const field = shownFields[colIndex]
              if (!usable(division, field))
                return <ValueCell text="–" widthRem={column.widthRem} dash />
              const value = rankOf(mock, kind, division.id, field.id)
              const open =
                cursor.editing?.row === rowIndex && cursor.editing.col === colIndex
              return (
                <EditableCell
                  label={`${division.name} on ${column.title}`}
                  text={shown(value)}
                  open={open}
                  width={column.widthRem}
                  keyboard="decimal-pad"
                  align="center"
                  onOpen={() => {
                    cursor.open({ row: rowIndex, col: colIndex })
                  }}
                  onCommit={(text, move) => {
                    const typed = asRank(text)
                    if (typed == null) return false
                    if (typed !== value) {
                      const said = setRank(kind, league.id, division.id, field.id, typed)
                      if (said != null) setNotice({ id: Date.now(), text: said })
                    }
                    cursor.move({ row: rowIndex, col: colIndex }, move)
                    return true
                  }}
                  onCancel={cursor.close}
                />
              )
            }}
          />
        )}
      </View>
      {notice != null && (
        <Animated.View
          key={notice.id}
          entering={FADE_IN}
          exiting={FADE_OUT}
          pointerEvents="none"
          style={styles.notice}
        >
          <Text style={styles.noticeText}>{notice.text}</Text>
        </Animated.View>
      )}
    </Screen>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  page: { gap: theme.rem(1), paddingBottom: theme.rem(6) },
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
  note: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.primaryTextColor
  },
  notice: {
    position: 'absolute' as const,
    top: theme.rem(1),
    left: theme.rem(1),
    right: theme.rem(1),
    alignItems: 'center' as const
  },
  noticeText: {
    backgroundColor: theme.primaryTextColor,
    color: theme.cardBackgroundColor,
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.9375),
    paddingHorizontal: theme.rem(1),
    paddingVertical: theme.rem(0.75),
    borderRadius: theme.rem(0.75),
    overflow: 'hidden' as const
  }
}))
