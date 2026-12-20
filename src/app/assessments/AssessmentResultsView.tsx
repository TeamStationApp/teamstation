import React, { useRef, useState } from 'react'
import {
  Platform,
  Pressable,
  ScrollView,
  Switch,
  Text,
  useWindowDimensions,
  View
} from 'react-native'

import {
  type AssessmentResult,
  type AssessmentResults,
  assessmentResultsView,
  combinedReadingText,
  type CoverageFilter,
  type ResultQuery
} from '../../common/leagueAssessments'
import { Button } from '../components/Button'
import { ChoiceSheet } from '../components/ChoiceSheet'
import { SearchField } from '../components/SearchField'
import { SegmentedPill } from '../components/SegmentedPill'
import { Sheet } from '../components/Sheet'
import { useTheme } from '../theme/ThemeContext'
import { UmpireCell, UmpireHeading, useUmpireStyles } from '../umpires/shared'
import { AssessmentTable } from './AssessmentTable'
import { AssessorSheet, type AssessorSheetProps } from './AssessorSheet'
import { useLeagueSearchField } from './useLeagueSearchField'

/** The player-number column: "#" and its sort arrow on one line. */
const numberWidth = 38
const filters: CoverageFilter[] = ['all', 'complete', 'partial', 'unrated']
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
  onBack: () => void
}
export function AssessmentResultsView({
  data,
  userId,
  onInclude,
  onExport
}: Props): React.ReactElement {
  const s = useUmpireStyles()
  const theme = useTheme()
  const screen = useWindowDimensions()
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
  const { rows, counts } = assessmentResultsView(data, query)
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
  const height = 54
  return (
    <View style={{ flex: 1, gap: theme.rem(0.45) }}>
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
      <Text style={s.hint}>
        {data.players.length} {data.players.length === 1 ? 'player' : 'players'}{' '}
        · {counts.complete} complete · {counts.partial} partial ·{' '}
        {counts.unrated} unrated
      </Text>
      {search.inline}
      <View style={s.row}>
        <Button
          compact
          kind="secondary"
          label={'Coverage · ' + (query.coverage ?? 'all')}
          onPress={() => {
            setMenu('coverage')
          }}
        />
        <Button
          compact
          kind="secondary"
          label="Columns"
          onPress={() => {
            setMenu('columns')
          }}
        />
        {assessment.canAdmin && (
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
        )}
      </View>
      {exportError !== '' && (
        <Text accessibilityRole="alert" style={s.error}>
          {exportError}
        </Text>
      )}
      {counts.complete === 0 && counts.partial === 0 && (
        <Text style={s.hint}>No ratings yet</Text>
      )}
      <AssessmentTable
        onScrollBeginDrag={search.handleScrollBeginDrag}
        fixedHeading={
          <View style={[s.tableRow, { height }]}>
            {header('number', '#', numberWidth, true, 'Player number')}
          </View>
        }
        fixedRows={rows.map(row => (
          <Pressable
            key={row.userId}
            ref={el => {
              if (el == null) buttons.current.delete(row.userId)
              else buttons.current.set(row.userId, el)
            }}
            accessibilityRole="button"
            accessibilityLabel={'Assessor ratings for ' + row.name}
            onPress={() => {
              setSelected(row.userId)
            }}
            style={[s.tableRow, { height }]}
          >
            <UmpireCell compact divided width={numberWidth}>
              {String(row.number ?? '—')}
            </UmpireCell>
          </Pressable>
        ))}
        headings={
          <View style={[s.tableRow, { height }]}>
            {visible.map(c => header(c.id, c.label, c.width, c.sort))}
          </View>
        }
        rows={rows.map(row => (
          <Pressable
            key={row.userId}
            accessibilityRole="button"
            accessibilityLabel={'View ' + row.name}
            onPress={() => {
              setSelected(row.userId)
            }}
            style={[s.tableRow, { height }]}
          >
            {visible.map(c => (
              <UmpireCell compact divided width={c.width} key={c.id}>
                <Text numberOfLines={2} style={s.tableText}>
                  {c.read(row)}
                </Text>
              </UmpireCell>
            ))}
          </Pressable>
        ))}
      >
        {rows.length === 0 && <Text style={s.hint}>No matching players.</Text>}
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
          maxHeight: screen.height * 0.75,
          backgroundColor: theme.backgroundColor,
          paddingTop: theme.rem(1),
          paddingHorizontal: theme.rem(1),
          gap: theme.rem(0.5)
        }}
      >
        <UmpireHeading>Visible columns</UmpireHeading>
        <ScrollView style={{ flexShrink: 1 }}>
          {columns.map(c => (
            <View
              key={c.id}
              style={[
                s.check,
                {
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: theme.rem(0.5)
                }
              ]}
            >
              <Text style={[s.text, { flex: 1 }]}>{c.label}</Text>
              <Switch
                accessibilityLabel={'Show ' + c.label}
                value={!hidden.includes(c.id)}
                onValueChange={on => {
                  setHidden(old =>
                    on ? old.filter(v => v !== c.id) : [...old, c.id]
                  )
                }}
              />
            </View>
          ))}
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
