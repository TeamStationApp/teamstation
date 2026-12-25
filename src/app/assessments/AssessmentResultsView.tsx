import React, { useCallback, useMemo, useRef, useState } from 'react'
import { Platform, Pressable, ScrollView, Text, View } from 'react-native'
import Animated from 'react-native-reanimated'

import {
  type AssessmentResult,
  type AssessmentResults,
  assessmentResultsView,
  combinedReadingText,
  type CoverageFilter,
  type ResultQuery
} from '../../common/leagueAssessments'
import { Button } from '../components/Button'
import { ChangingText } from '../components/ChangingText'
import { ChoiceSheet } from '../components/ChoiceSheet'
import { Expanding } from '../components/Expanding'
import { ListCard } from '../components/ListCard'
import { SearchField } from '../components/SearchField'
import { SegmentedPill } from '../components/SegmentedPill'
import { SettingToggleRow } from '../components/settings/SettingToggleRow'
import { Sheet } from '../components/Sheet'
import { StateCrossFade } from '../components/StateCrossFade'
import {
  EXIT_MS,
  REDUCED_MS,
  useLagged,
  useStateMotion
} from '../components/stateMotion'
import { useManyChanged } from '../components/useManyChanged'
import { useTheme } from '../theme/ThemeContext'
import { UmpireCell, UmpireHeading, useUmpireStyles } from '../umpires/shared'
import {
  AssessmentTable,
  fourDigitsWidth,
  useTableWindow
} from './AssessmentTable'
import { AssessorSheet, type AssessorSheetProps } from './AssessorSheet'
import { useLeagueSearchField } from './useLeagueSearchField'

const filters: CoverageFilter[] = ['all', 'complete', 'partial', 'unrated']
/**
 * How much later than the table's fade-out "No ratings yet" opens or shuts:
 * past the table's swap to its new body and that body's first draw.
 */
export const SWAPPED_MS = 250

/**
 * A line beside the table that opens or shuts only once the table has faded
 * its old body out and drawn the new: the old body never moves while it
 * fades, and a slow first draw of the new one never eats the line's own
 * ease. The wait is this line's own state, so its end draws no table.
 */
function LateLine({
  open,
  shutsAtOnce = false,
  gap,
  testID,
  children
}: {
  open: boolean
  shutsAtOnce?: boolean
  gap?: number
  testID: string
  children: string
}): React.ReactElement {
  const s = useUmpireStyles()
  const { reducedMotion } = useStateMotion()
  const late = useLagged(
    open,
    (reducedMotion ? REDUCED_MS : EXIT_MS) + SWAPPED_MS
  )
  return (
    <Expanding
      testID={testID}
      open={shutsAtOnce ? open && late : late}
      gap={gap}
    >
      <Text style={s.hint}>{children}</Text>
    </Expanding>
  )
}

/** A row's height, the same for all, so those off the screen are left blank. */
const ROW_HEIGHT = 54

/**
 * One row's half in the number column. Each half is drawn again only when its
 * own words or the table as a whole change: a scroll draws the rows it brings
 * in, and a read those it changed.
 */
const NumberRow = React.memo(function NumberRow({
  id,
  name,
  number,
  width,
  scope,
  onOpen,
  onButton
}: {
  id: string
  name: string
  number: string
  width: number
  scope: string
  /** Opens a player's ratings; the same function on every render, as is the next. */
  onOpen: (id: string) => void
  /** Holds the row's button, for the focus to come back to. */
  onButton: (id: string, el: React.ComponentRef<typeof View> | null) => void
}): React.ReactElement {
  const s = useUmpireStyles()
  return (
    <Pressable
      ref={el => {
        onButton(id, el)
      }}
      accessibilityRole="button"
      accessibilityLabel={'Assessor ratings for ' + name}
      onPress={() => {
        onOpen(id)
      }}
      style={[s.tableRow, { height: ROW_HEIGHT }]}
    >
      <UmpireCell compact divided width={width}>
        <ChangingText text={number} scope={scope} style={s.tableText} />
      </UmpireCell>
    </Pressable>
  )
})

/** The same row's half in the columns that pan. */
const CellsRow = React.memo(function CellsRow({
  id,
  name,
  cells,
  shape,
  scope,
  onOpen
}: {
  id: string
  name: string
  /** Each column's words, as one JSON text: equal, the row is not drawn again. */
  cells: string
  /** Each column's id and width, as `cells`. */
  shape: string
  scope: string
  onOpen: (id: string) => void
}): React.ReactElement {
  const s = useUmpireStyles()
  const words = JSON.parse(cells) as string[]
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={'View ' + name}
      onPress={() => {
        onOpen(id)
      }}
      style={[s.tableRow, { height: ROW_HEIGHT }]}
    >
      {(JSON.parse(shape) as Array<[string, number]>).map(
        ([column, width], at) => (
          <UmpireCell compact divided width={width} key={column}>
            <ChangingText
              text={words[at]}
              scope={scope}
              numberOfLines={2}
              style={s.tableText}
            />
          </UmpireCell>
        )
      )}
    </Pressable>
  )
})

interface Column {
  id: string
  label: string
  width: number
  sort: boolean
  read: (row: AssessmentResult & { rank: number | null }) => string
}
interface Props {
  data: AssessmentResults
  userId: string
  onInclude: AssessorSheetProps['onInclude']
  onExport: (query: ResultQuery, columns: string[]) => Promise<void>
}
export function AssessmentResultsView({
  data,
  userId,
  onInclude,
  onExport
}: Props): React.ReactElement {
  const s = useUmpireStyles()
  const theme = useTheme()
  const motion = useStateMotion()
  const { assessment } = data
  const authors = new Map(assessment.assessors.map(a => [a.userId, a.name]))
  const [query, setQuery] = useState<ResultQuery>({ sort: 'number' })
  const search = useLeagueSearchField(
    <SearchField
      testID="assessment-results-search"
      placeholder="Find by number or name"
      value={query.search ?? ''}
      onChangeText={search => {
        setQuery(q => ({ ...q, search }))
      }}
    />
  )
  const [menu, setMenu] = useState<'coverage' | 'columns' | null>(null)
  const [hidden, setHidden] = useState<string[]>([])
  const [selected, setSelected] = useState<string | null>(null)
  const [exportError, setExportError] = useState('')
  const [exporting, setExporting] = useState(false)
  const buttons = useRef(new Map<string, React.ComponentRef<typeof View>>())
  const chooseSort = (id: string): void => {
    setQuery(q => ({
      ...q,
      sort: id,
      descending: q.sort === id && q.descending !== true
    }))
  }
  const { rows, counts } = useMemo(
    () => assessmentResultsView(data, query),
    [data, query]
  )
  const selectedPlayer = data.players.find(p => p.userId === selected)
  const columns: Column[] = [
    {
      id: 'firstName',
      label: 'First name',
      width: 112,
      sort: true,
      read: r => r.firstName
    },
    {
      id: 'lastName',
      label: 'Last name',
      width: 112,
      sort: true,
      read: r => r.lastName
    },
    {
      id: 'rank',
      label: 'Rank',
      width: 60,
      sort: false,
      read: r => String(r.rank ?? '—')
    },
    {
      id: 'observed',
      label: 'Skills observed',
      width: 92,
      sort: true,
      read: r => String(r.observed)
    }
  ]
  for (const rating of assessment.rubric) {
    columns.push({
      id: 'rating/' + rating.id,
      label: rating.name,
      width: 128,
      sort: rating.type !== 'text',
      read: r => {
        if (rating.type === 'text') {
          const notes = r.observations
            .filter(
              o =>
                o.note != null &&
                (query.mine == null || o.assessorId === query.mine)
            )
            .map(o => (authors.get(o.assessorId) ?? 'Assessor') + ': ' + o.note)
            .join(' · ')
          return notes === '' ? '—' : notes
        }
        return combinedReadingText(r, rating.id, query.mine)
      }
    })
    if (rating.type !== 'text')
      columns.push({
        id: 'count/' + rating.id,
        label: rating.name + ' contributors',
        width: 112,
        sort: true,
        read: r => String(r.combined[rating.id]?.contributors ?? 0)
      })
  }
  const visible = columns.filter(c => !hidden.includes(c.id))
  const header = (
    id: string,
    label: string,
    width: number,
    sortable: boolean,
    spoken: string = label
  ): React.ReactElement => {
    const active = query.sort === id
    // The number column is narrow: its arrow stays on the heading's line.
    const text = (
      <Text
        style={[s.tableText, s.tableHeading]}
        numberOfLines={id === 'number' ? 1 : undefined}
      >
        {label}
        {active ? (query.descending === true ? ' ↓' : ' ↑') : ''}
      </Text>
    )
    return (
      <UmpireCell compact gray divided width={width} key={id}>
        {sortable ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              spoken +
              (active
                ? query.descending === true
                  ? ' descending'
                  : ' ascending'
                : '')
            }
            onPress={() => {
              chooseSort(id)
            }}
          >
            {text}
          </Pressable>
        ) : (
          text
        )}
      </UmpireCell>
    )
  }
  const save = async (): Promise<void> => {
    setExporting(true)
    setExportError('')
    try {
      await onExport(query, ['number', ...visible.map(c => c.id)])
    } catch (e) {
      setExportError(e instanceof Error ? e.message : 'Export failed.')
    } finally {
      setExporting(false)
    }
  }
  // Four digits, or "#" and its sort arrow, on one line in a compact cell
  // and its rule.
  const numberWidth =
    fourDigitsWidth(theme.rem(0.75)) + 2 * theme.rem(0.375) + 1
  /** The screen column's gap, which each growing line takes up as it opens. */
  const gap = theme.rem(0.45)
  const countsText =
    String(data.players.length) +
    (data.players.length === 1 ? ' player' : ' players') +
    ` · ${counts.complete} complete · ${counts.partial} partial · ${counts.unrated} unrated`
  /** What was chosen to show: a change of any cross-fades the whole table. */
  const headingsKey = JSON.stringify([
    visible.map(c => c.id),
    query.sort,
    query.descending === true,
    query.mine ?? null,
    query.coverage ?? 'all',
    // As the filter reads it, so a space or a capital alone fades nothing.
    (query.search ?? '').trim().toLowerCase()
  ])
  // Which rows show and in what order: a read that changes it, as a rating
  // changes a sort by it, cross-fades the rows as a sort does.
  const order = useMemo(() => rows.map(row => row.userId).join(' '), [rows])
  const near = useTableWindow(rows.length, ROW_HEIGHT)
  const drawn = rows.slice(near.from, near.to).map(row => ({
    id: row.userId,
    name: row.name,
    number: String(row.number ?? '—'),
    cells: JSON.stringify(visible.map(c => c.read(row)))
  }))
  // A read that changes many of the drawn rows fades them as one, too.
  const many = useManyChanged(
    new Map(drawn.map(row => [row.id, row.number + row.cells]))
  )
  // One string while none of them changes: every cell compares it.
  const bodyKey = useMemo(
    () => headingsKey + order + ' ' + String(many),
    [headingsKey, order, many]
  )
  const shape = JSON.stringify(visible.map(c => [c.id, c.width]))
  const holdButton = useCallback(
    (id: string, el: React.ComponentRef<typeof View> | null): void => {
      if (el == null) buttons.current.delete(id)
      else buttons.current.set(id, el)
    },
    []
  )
  /** The room of the rows above or below those drawn. */
  const room = (height: number): React.ReactNode =>
    height > 0 && <View style={{ height }} />
  return (
    <View style={{ flex: 1, gap }}>
      <View style={s.row}>
        <UmpireHeading>{assessment.name}</UmpireHeading>
        <Text style={s.hint}>{assessment.state}</Text>
      </View>
      <View style={s.row}>
        {assessment.assigned ? (
          <>
            {/* One or the other: a slide between the two views. */}
            <SegmentedPill
              accessibilityLabel="Ratings shown"
              fit="content"
              options={[
                { id: 'combined', label: 'Combined ratings' },
                { id: 'mine', label: 'My ratings' }
              ]}
              selected={query.mine == null ? 'combined' : 'mine'}
              onSelect={id => {
                setQuery(q => ({
                  ...q,
                  mine: id === 'mine' ? userId : undefined
                }))
              }}
            />
          </>
        ) : (
          <Text style={[s.text, s.tableHeading]}>Combined ratings</Text>
        )}
      </View>
      {/* Cross-fades in place when a count changes. */}
      <StateCrossFade id={countsText}>
        <Text style={s.hint}>{countsText}</Text>
      </StateCrossFade>
      {search.inline}
      {/* A wider Coverage label may wrap the row: its height eases. */}
      <Expanding open resize gap={gap} testID="assessment-results-actions">
        <View style={s.row}>
          <Button
            compact
            kind="secondary"
            label={'Coverage · ' + (query.coverage ?? 'all')}
            onPress={() => {
              setMenu('coverage')
            }}
          />
          <Animated.View layout={motion.layout}>
            <Button
              compact
              kind="secondary"
              label="Columns"
              onPress={() => {
                setMenu('columns')
              }}
            />
          </Animated.View>
          {assessment.canAdmin && (
            <Animated.View layout={motion.layout}>
              <Button
                compact
                kind="secondary"
                icon="share_windows"
                label="Export CSV"
                busy={exporting}
                onPress={() => {
                  save().catch(() => undefined)
                }}
              />
            </Animated.View>
          )}
        </View>
      </Expanding>
      <Expanding
        testID="assessment-export-error"
        open={exportError !== ''}
        gap={gap}
      >
        <Text accessibilityRole="alert" style={s.error}>
          {exportError}
        </Text>
      </Expanding>
      <LateLine
        testID="assessment-no-ratings"
        open={counts.complete === 0 && counts.partial === 0}
        gap={gap}
      >
        No ratings yet
      </LateLine>
      <AssessmentTable
        bodyKey={bodyKey}
        headingsKey={headingsKey}
        onScroll={near.handleScroll}
        onScrollBeginDrag={search.handleScrollBeginDrag}
        fixedHeading={
          <View style={[s.tableRow, { height: ROW_HEIGHT }]}>
            {header('number', '#', numberWidth, true, 'Player number')}
          </View>
        }
        fixedRows={
          <>
            {room(near.above)}
            {drawn.map(row => (
              <NumberRow
                key={row.id}
                id={row.id}
                name={row.name}
                number={row.number}
                width={numberWidth}
                scope={bodyKey}
                onOpen={setSelected}
                onButton={holdButton}
              />
            ))}
            {room(near.below)}
          </>
        }
        headings={
          <View style={[s.tableRow, { height: ROW_HEIGHT }]}>
            {visible.map(c => header(c.id, c.label, c.width, c.sort))}
          </View>
        }
        rows={
          <>
            {room(near.above)}
            {drawn.map(row => (
              <CellsRow
                key={row.id}
                id={row.id}
                name={row.name}
                cells={row.cells}
                shape={shape}
                scope={bodyKey}
                onOpen={setSelected}
              />
            ))}
            {room(near.below)}
          </>
        }
      >
        {/* It shuts at once, with the empty body, before the rows return. */}
        <LateLine
          testID="assessment-no-matches"
          open={rows.length === 0}
          shutsAtOnce
        >
          No matching players.
        </LateLine>
        {search.clearance}
      </AssessmentTable>
      {search.dock}
      {menu === 'coverage' && (
        <ChoiceSheet
          title="Coverage"
          choices={filters.map(f => ({
            label: f[0].toUpperCase() + f.slice(1),
            selected: (query.coverage ?? 'all') === f,
            onPress: () => {
              setQuery(q => ({ ...q, coverage: f }))
            }
          }))}
          onClose={() => {
            setMenu(null)
          }}
        />
      )}
      {/* Kept drawn while it slides back down after it closes. */}
      <Sheet
        visible={menu === 'columns'}
        onClose={() => {
          setMenu(null)
        }}
        closeLabel="Close visible columns"
        testID="assessment-columns-sheet"
        style={{
          maxWidth: '100%',
          maxHeight: '75%',
          backgroundColor: theme.backgroundColor,
          paddingTop: theme.rem(1),
          paddingHorizontal: theme.rem(1),
          gap: theme.rem(0.5)
        }}
      >
        <UmpireHeading>Visible columns</UmpireHeading>
        <ScrollView style={{ flexShrink: 1 }}>
          <ListCard>
            {columns.map(c => (
              <SettingToggleRow
                key={c.id}
                label={c.label}
                accessibilityLabel={'Show ' + c.label}
                value={!hidden.includes(c.id)}
                onChange={on => {
                  setHidden(old =>
                    on ? old.filter(v => v !== c.id) : [...old, c.id]
                  )
                }}
              />
            ))}
          </ListCard>
        </ScrollView>
        <Button
          label="Done"
          onPress={() => {
            setMenu(null)
          }}
        />
      </Sheet>
      {selectedPlayer != null && (
        <AssessorSheet
          assessment={assessment}
          player={selectedPlayer}
          onInclude={onInclude}
          onClose={() => {
            setSelected(null)
            if (Platform.OS === 'web')
              requestAnimationFrame(() =>
                buttons.current.get(selectedPlayer.userId)?.focus()
              )
          }}
        />
      )}
    </View>
  )
}
