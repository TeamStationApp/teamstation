/**
 * UI MOCKUP ONLY (paul/schedulingUiMockup): the multi-league Auto-Scheduler
 * with division groups and field priorities, drawn from the app's own
 * components over the in-memory mock store. Nothing is saved.
 */
import React, { useMemo, useState } from 'react'
import { Switch, Text, View } from 'react-native'
import Animated from 'react-native-reanimated'

import {
  DOUBLEHEADERS,
  doubleheadersLabel,
  type GameWeekPart
} from '../../../common/divisionScheduling'
import { FIELD_SIZES, fieldSizeLabel, type FieldSize } from '../../../common/venues'
import {
  Button,
  ListCard,
  ListRow,
  StepHeader,
  stepNumbers
} from '../../components'
import { CardThemeScope } from '../../components/ActionRow'
import { BluePillButton } from '../../components/BluePillButton'
import { CheckBox } from '../../components/CheckRow'
import { ChoiceSheet } from '../../components/ChoiceSheet'
import { GroupEmblem } from '../../components/GroupEmblem'
import { FADE_IN, FADE_OUT } from '../../components/presenceMotion'
import {
  VerticalToggle,
  type VerticalToggleOption
} from '../../components/VerticalToggle'
import { cacheStyles, type Theme, useTheme } from '../../theme/ThemeContext'
import { InventedLeagueSheet, LeagueRow } from './LeagueRow'
import { MockBuildSheet } from './MockBuildSheet'
import {
  EditableCell,
  MockTable,
  type TableColumn,
  type TableRow,
  useCellCursor,
  ValueCell
} from './MockTable'
import {
  divisionOf,
  groupBalance,
  groupOf,
  type MockDivision,
  type MockGroup,
  type MockLeague,
  type RankKind,
  removeLeague,
  runLeagues,
  seasonDivisions,
  seasonOf,
  update,
  updateDivision,
  updateGroup,
  useMock
} from './mockStore'

const STEPS = stepNumbers([
  'leagues',
  'seasons',
  'fields',
  'groups',
  'groupConstraints',
  'divisions',
  'gameRanks',
  'practiceRanks',
  'other'
])

const PREFERRED: readonly [
  VerticalToggleOption<GameWeekPart>,
  VerticalToggleOption<GameWeekPart>
] = [
  { value: 'weekend', label: 'Weekend' },
  { value: 'weekdays', label: 'Weekday' }
]

/** Whole numbers from `min` to `max`, or undefined. */
function wholeNumber(text: string, min: number, max: number): number | undefined {
  const value = Number(text.trim())
  if (text.trim() === '' || !Number.isInteger(value) || value < min || value > max)
    return undefined
  return value
}

export function MockAutoScheduler({
  onFieldManager,
  onOpenGroups,
  onOpenRanks,
  onOpenDivision,
  onOpenDivisionPage,
  onOpenLeagueSearch,
  onOpenSeasons,
  onOpenLeague
}: {
  onFieldManager: (leagueId: string) => void
  onOpenLeagueSearch: () => void
  onOpenSeasons: (leagueId: string) => void
  onOpenLeague: (leagueId: string) => void
  onOpenGroups: () => void
  onOpenRanks: (kind: RankKind, leagueId: string) => void
  onOpenDivision: (divisionId: string) => void
  onOpenDivisionPage: (divisionId: string) => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const mock = useMock()
  const leagues = runLeagues(mock)
  const own = leagues[0]
  const [building, setBuilding] = useState(false)
  const [invented, setInvented] = useState<MockDivision>()
  const [inventedLeague, setInventedLeague] = useState<MockLeague>()
  const [sheet, setSheet] = useState<
    | { kind: 'groupSize'; group: MockGroup }
    | { kind: 'size'; division: MockDivision }
    | { kind: 'doubleheaders'; division: MockDivision }
  >()
  const warnings = useMemo(() => {
    const lines: Array<{ blocking: boolean; text: string }> = []
    for (const group of mock.groups) {
      const balance = groupBalance(mock, group)
      if (!balance.even)
        lines.push({
          blocking: false,
          text: `${group.name}: ${balance.slots} interleague team-games can’t all pair up, so one team plays one fewer.`
        })
      for (const id of group.divisionIds) {
        const division = divisionOf(mock, id)
        if (division != null && group.interleague > division.settings.totalGames)
          lines.push({
            blocking: true,
            text: `${division.name}: ${group.interleague} interleague games is more than its ${division.settings.totalGames} total games.`
          })
      }
    }
    return lines
  }, [mock])
  if (own == null) return <View />
  return (
    <View style={styles.page}>
      <View style={styles.section}>
        <Text accessibilityRole="header" style={styles.title}>
          Auto-Scheduler
        </Text>
        <Text style={styles.meta}>{own.name}</Text>
        <Text style={styles.mockNote}>
          UI mockup: nothing on this screen is saved. Leagues other than yours
          are invented.
        </Text>
      </View>
      <View style={styles.section}>
        <StepHeader
          step={STEPS.leagues}
          title="Pick other leagues to cross-schedule with (optional)"
          titleLines={2}
        />
        <CardThemeScope>
          <ListCard>
            <ListRow
              title="Search leagues"
              subtitle={
                mock.addedLeagueIds.length === 0
                  ? 'Only your league is in this schedule'
                  : `${mock.addedLeagueIds.length} ${mock.addedLeagueIds.length === 1 ? 'league' : 'leagues'} added`
              }
              emblemIcon="search"
              onPress={onOpenLeagueSearch}
            />
            {leagues
              .filter(league => !league.own)
              .map(league => (
                <LeagueRow
                  key={league.id}
                  league={league}
                  onOpen={() => {
                    // A real league opens its page; an invented one has none.
                    if (league.imageUrl != null && !league.id.startsWith('mock-'))
                      onOpenLeague(league.id)
                    else setInventedLeague(league)
                  }}
                  onRemove={() => {
                    removeLeague(league.id)
                  }}
                />
              ))}
          </ListCard>
        </CardThemeScope>
      </View>
      <View style={styles.section}>
        <StepHeader step={STEPS.seasons} title="Select season" />
        <Text style={styles.meta}>
          Your league schedules the season you opened the Auto-Scheduler from.
          Pick the season of each league you added.
        </Text>
        <CardThemeScope>
          <ListCard>
            {leagues.map(league => {
              const season = seasonOf(mock, league)
              const count = seasonDivisions(mock, league).length
              return (
                <ListRow
                  key={league.id}
                  group={{
                    kind: 'league',
                    id: league.id,
                    name: league.name,
                    uri: league.imageUrl
                  }}
                  title={league.name}
                  subtitle={
                    season == null
                      ? 'No season'
                      : `${season.name} · ${count} ${count === 1 ? 'division' : 'divisions'}`
                  }
                  onPress={
                    league.own
                      ? undefined
                      : () => {
                          onOpenSeasons(league.id)
                        }
                  }
                />
              )
            })}
          </ListCard>
        </CardThemeScope>
      </View>
      <View style={styles.section}>
        <StepHeader step={STEPS.fields} title="Select fields for your schedule" />
        <CardThemeScope>
          <ListCard>
            {leagues.map(league => (
              <ListRow
                key={league.id}
                group={{
                  kind: 'league',
                  id: league.id,
                  name: league.name,
                  uri: league.imageUrl
                }}
                title={league.name}
                subtitle={`${league.fields.length} ${league.fields.length === 1 ? 'field' : 'fields'}`}
                onPress={() => {
                  onFieldManager(league.id)
                }}
              />
            ))}
          </ListCard>
        </CardThemeScope>
      </View>
      <View style={styles.section}>
        <StepHeader
          step={STEPS.groups}
          title="Group divisions for cross-scheduling"
        />
        <CardThemeScope>
          <ListCard>
            <ListRow
              title="Group divisions"
              titleNumberOfLines={0}
              subtitle={
                mock.groups.length === 0
                  ? 'No groups'
                  : mock.groups.map(group => group.name).join(' · ')
              }
              subtitleNumberOfLines={2}
              emblemIcon="groups"
              onPress={onOpenGroups}
            />
          </ListCard>
        </CardThemeScope>
      </View>
      <View style={styles.section}>
        <StepHeader
          step={STEPS.groupConstraints}
          title="Select division group scheduling constraints"
          titleLines={2}
        />
        {mock.groups.length === 0 ? (
          <Text style={styles.meta}>Group divisions in step {STEPS.groups}.</Text>
        ) : (
          <GroupTable
            groups={mock.groups}
            onChooseSize={group => {
              setSheet({ kind: 'groupSize', group })
            }}
          />
        )}
      </View>
      <View style={styles.section}>
        <StepHeader
          step={STEPS.divisions}
          title="Select division schedule constraints"
        />
        {leagues.map(league => (
          <DivisionTable
            key={league.id}
            league={league}
            onSet={division => {
              if (league.own) onOpenDivision(division.id)
              else setInvented(division)
            }}
            onOpenPage={division => {
              if (league.own) onOpenDivisionPage(division.id)
            }}
            onChoose={(division, kind) => {
              setSheet(
                kind === 'size'
                  ? { kind: 'size', division }
                  : { kind: 'doubleheaders', division }
              )
            }}
          />
        ))}
      </View>
      <RankSteps
        leagues={leagues}
        onOpen={onOpenRanks}
        step={STEPS.gameRanks}
        kind="games"
      />
      <RankSteps
        leagues={leagues}
        onOpen={onOpenRanks}
        step={STEPS.practiceRanks}
        kind="practices"
      />
      <View style={styles.section}>
        <StepHeader step={STEPS.other} title="Other constraints" />
        <CardThemeScope>
          <ListCard>
            <ListRow
              title="Count interdivision games in both divisions"
              titleNumberOfLines={0}
              subtitle="Interdivision and interleague games count in both teams’ records and stats"
              subtitleNumberOfLines={2}
              accessibilityLabel="Count interdivision games in both divisions"
              toggle
              onPress={() => {
                update(s => ({ ...s, countInBoth: !s.countInBoth }))
              }}
              end={
                <Switch
                  accessibilityLabel="Count interdivision games in both divisions"
                  value={mock.countInBoth}
                  onValueChange={value => {
                    update(s => ({ ...s, countInBoth: value }))
                  }}
                />
              }
            />
            <ListRow
              title="Avoid manager/head coach double bookings"
              titleNumberOfLines={0}
              subtitle={
                leagues.length > 1 ? 'Across every league in this schedule' : undefined
              }
              accessibilityLabel="Avoid manager/head coach double bookings"
              toggle
              onPress={() => {
                update(s => ({
                  ...s,
                  avoidHeadCoachConflicts: !s.avoidHeadCoachConflicts
                }))
              }}
              end={
                <Switch
                  accessibilityLabel="Avoid manager/head coach double bookings"
                  value={mock.avoidHeadCoachConflicts}
                  onValueChange={value => {
                    update(s => ({ ...s, avoidHeadCoachConflicts: value }))
                  }}
                />
              }
            />
          </ListCard>
        </CardThemeScope>
        <StepHeader title="Early warnings" note={String(warnings.length)} />
        {warnings.length === 0 ? (
          <Text style={styles.meta}>No early warnings.</Text>
        ) : (
          <View style={styles.warnings}>
            {warnings.map(line => (
              <Text key={line.text} style={styles.warning}>
                {line.blocking ? 'Must fix: ' : ''}
                {line.text}
              </Text>
            ))}
          </View>
        )}
        <Button
          label="Build schedule"
          disabled={warnings.some(line => line.blocking)}
          onPress={() => {
            setBuilding(true)
          }}
        />
        <Button label="Build practices" kind="secondary" onPress={() => undefined} />
        <Button
          label="Clear games and practices…"
          kind="secondary"
          onPress={() => undefined}
        />
        <Button label="Send notifications…" kind="secondary" onPress={() => undefined} />
      </View>
      {building && (
        <MockBuildSheet
          leagues={leagues.length}
          groups={mock.groups.length}
          onClose={() => {
            setBuilding(false)
          }}
        />
      )}
      {inventedLeague != null && (
        <InventedLeagueSheet
          league={inventedLeague}
          onClose={() => {
            setInventedLeague(undefined)
          }}
        />
      )}
      {invented != null && (
        <ChoiceSheet
          title={`${invented.name}: Set constraints`}
          choices={[
            {
              label: 'OK',
              detail:
                'Mockup: an invented league’s division opens the same Set screen as your own league’s: Date windows, Blackout dates and Select fields to use. Try Set on one of your own divisions.',
              onPress: () => undefined
            }
          ]}
          onClose={() => {
            setInvented(undefined)
          }}
        />
      )}
      {sheet?.kind === 'groupSize' && (
        <ChoiceSheet
          title={`${sheet.group.name}: field size`}
          choices={FIELD_SIZES.map(size => ({
            label: fieldSizeLabel(size),
            selected: size === sheet.group.fieldSize,
            onPress: () => {
              updateGroup(sheet.group.id, { fieldSize: size })
            }
          }))}
          onClose={() => {
            setSheet(undefined)
          }}
        />
      )}
      {sheet?.kind === 'size' && (
        <ChoiceSheet
          title={`${sheet.division.name}: field size`}
          choices={FIELD_SIZES.map((size: FieldSize) => ({
            label: fieldSizeLabel(size),
            selected: size === sheet.division.settings.fieldSize,
            onPress: () => {
              updateDivision(sheet.division.id, d => ({
                ...d,
                settings: { ...d.settings, fieldSize: size }
              }))
            }
          }))}
          onClose={() => {
            setSheet(undefined)
          }}
        />
      )}
      {sheet?.kind === 'doubleheaders' && (
        <ChoiceSheet
          title={`${sheet.division.name}: doubleheaders`}
          choices={DOUBLEHEADERS.map(value => ({
            label: doubleheadersLabel(value),
            selected: value === sheet.division.settings.doubleheaders,
            detail:
              value === 'never'
                ? 'No team plays twice in a day'
                : value === 'ifNecessary'
                  ? 'Only when the games don’t fit otherwise'
                  : 'Teams may play twice in a day',
            onPress: () => {
              updateDivision(sheet.division.id, d => ({
                ...d,
                settings: { ...d.settings, doubleheaders: value }
              }))
            }
          }))}
          onClose={() => {
            setSheet(undefined)
          }}
        />
      )}
    </View>
  )
}

const GROUP_COLUMNS: TableColumn[] = [
  { id: 'size', title: 'Field size', widthRem: 6 },
  { id: 'gameMinutes', title: 'Game minutes', widthRem: 6.5 },
  { id: 'bufferMinutes', title: 'Between-game mins', widthRem: 7.5 },
  { id: 'interleague', title: 'Number interleague games', widthRem: 8.5 },
  { id: 'exhibition', title: 'Make interleague exhibition', widthRem: 8.5 }
]

const GROUP_NUMBERS: Record<string, { min: number; max: number; key: 'gameMinutes' | 'bufferMinutes' | 'interleague' }> = {
  gameMinutes: { min: 30, max: 600, key: 'gameMinutes' },
  bufferMinutes: { min: 0, max: 120, key: 'bufferMinutes' },
  interleague: { min: 0, max: 60, key: 'interleague' }
}

/** Step 4: one row per group, with the settings every member plays at. */
function GroupTable({
  groups,
  onChooseSize
}: {
  groups: MockGroup[]
  onChooseSize: (group: MockGroup) => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const mock = useMock()
  const numberCols = [1, 2, 3]
  const cursor = useCellCursor(groups.length, GROUP_COLUMNS.length, pos =>
    numberCols.includes(pos.col)
  )
  const rows: TableRow[] = groups.map(group => ({
    id: group.id,
    name: group.name,
    tint: group.tint
  }))
  const unbalanced = groups
    .map(group => ({ group, balance: groupBalance(mock, group) }))
    .filter(item => !item.balance.even)
  return (
    <>
      <MockTable
        nameTitle="Group"
        rows={rows}
        columns={GROUP_COLUMNS}
        cell={(row, column, rowIndex, colIndex) => {
          const group = groups[rowIndex]
          if (column.id === 'size')
            return (
              <EditableCell
                label={`${group.name} Size`}
                text={fieldSizeLabel(group.fieldSize)}
                open={false}
                width={column.widthRem}
                onOpen={() => {
                  onChooseSize(group)
                }}
                onCommit={() => true}
                onCancel={() => undefined}
              />
            )
          if (column.id === 'exhibition')
            return (
              <View style={[styles.checkCell, { width: theme.rem(column.widthRem) }]}>
                <CheckBox
                  label={`${group.name}: Make interleague exhibition`}
                  checked={group.exhibition}
                  onToggle={() => {
                    updateGroup(group.id, { exhibition: !group.exhibition })
                  }}
                />
              </View>
            )
          const rule = GROUP_NUMBERS[column.id]
          const open =
            cursor.editing?.row === rowIndex && cursor.editing.col === colIndex
          return (
            <EditableCell
              label={`${group.name} ${column.title}`}
              text={String(group[rule.key])}
              open={open}
              width={column.widthRem}
              keyboard="number-pad"
              onOpen={() => {
                cursor.open({ row: rowIndex, col: colIndex })
              }}
              onCommit={(text, move) => {
                const value = wholeNumber(text, rule.min, rule.max)
                if (value == null) return false
                updateGroup(group.id, { [rule.key]: value })
                cursor.move({ row: rowIndex, col: colIndex }, move)
                return true
              }}
              onCancel={cursor.close}
            />
          )
        }}
      />
      {unbalanced.length > 0 && (
        <Animated.View entering={FADE_IN} exiting={FADE_OUT} style={styles.warnings}>
          {unbalanced.map(({ group, balance }) => (
            <Text key={group.id} style={styles.warning}>
              {group.name}: {balance.slots} interleague team-games is odd, so
              one team plays one fewer.
            </Text>
          ))}
        </Animated.View>
      )}
    </>
  )
}

const DIVISION_COLUMNS: TableColumn[] = [
  { id: 'constraints', title: 'Constraints', widthRem: 5.75 },
  { id: 'teams', title: 'Teams', widthRem: 4.5 },
  { id: 'size', title: 'Size', widthRem: 5.25 },
  { id: 'gameMinutes', title: 'Game MINS', widthRem: 5.5 },
  { id: 'bufferMinutes', title: 'Between MINS', widthRem: 6.25 },
  { id: 'totalGames', title: '# Total', widthRem: 5.5 },
  { id: 'interleague', title: '# Interleague', widthRem: 7 },
  { id: 'doubleheaders', title: 'Doubleheaders', widthRem: 8.5 },
  { id: 'maxGamesOnWeekdays', title: 'Max weekday games', widthRem: 6.5 },
  { id: 'maxGamesOnWeekend', title: 'Max weekend games', widthRem: 6.5 },
  { id: 'preferGameOn', title: 'Preferred days', widthRem: 6.5 }
]

type DivisionNumber =
  | 'gameMinutes'
  | 'bufferMinutes'
  | 'totalGames'
  | 'maxGamesOnWeekdays'
  | 'maxGamesOnWeekend'

const DIVISION_NUMBERS: Record<DivisionNumber, { min: number; max: number }> = {
  gameMinutes: { min: 30, max: 600 },
  bufferMinutes: { min: 0, max: 120 },
  totalGames: { min: 0, max: 99 },
  maxGamesOnWeekdays: { min: 0, max: 7 },
  maxGamesOnWeekend: { min: 0, max: 4 }
}

/** Step 5: one league's divisions, as the division grid draws them. */
function DivisionTable({
  league,
  onSet,
  onOpenPage,
  onChoose
}: {
  league: MockLeague
  onSet: (division: MockDivision) => void
  onOpenPage: (division: MockDivision) => void
  onChoose: (division: MockDivision, kind: 'size' | 'doubleheaders') => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const mock = useMock()
  const divisions = seasonDivisions(mock, league)
  const editableAt = (row: number, col: number): boolean => {
    const division = divisions[row]
    const id = DIVISION_COLUMNS[col]?.id
    if (division == null || !(id in DIVISION_NUMBERS)) return false
    const grouped = groupOf(mock, division.id) != null
    return !(grouped && (id === 'gameMinutes' || id === 'bufferMinutes'))
  }
  const cursor = useCellCursor(divisions.length, DIVISION_COLUMNS.length, pos =>
    editableAt(pos.row, pos.col)
  )
  const rows: TableRow[] = divisions.map(division => {
    const group = groupOf(mock, division.id)
    return {
      id: division.id,
      name: division.name,
      onPressName: league.own
        ? () => {
            onOpenPage(division)
          }
        : undefined,
      leading: (
        // Grouped: checked and greyed, since the group schedules it.
        <View style={group != null && styles.greyed}>
          <CheckBox
            label={`Auto-schedule ${division.name}`}
            checked={group != null || division.selected}
            disabled={group != null}
            onToggle={() => {
              updateDivision(division.id, d => ({ ...d, selected: !d.selected }))
            }}
          />
        </View>
      )
    }
  })
  return (
    <MockTable
      nameTitle={league.name}
      nameIcon={
        <GroupEmblem
          kind="league"
          id={league.id}
          name={league.name}
          uri={league.imageUrl}
          size={1.75}
        />
      }
      nameWidthRem={15}
      rows={rows}
      columns={DIVISION_COLUMNS}
      cell={(row, column, rowIndex, colIndex) => {
        const division = divisions[rowIndex]
        const group = groupOf(mock, division.id)
        const s = division.settings
        const width = column.widthRem
        switch (column.id) {
          case 'constraints':
            return (
              <View style={[styles.pillCell, { width: theme.rem(width) }]}>
                <BluePillButton
                  compact
                  label="Set"
                  accessibilityLabel={`${division.name}: Set constraints`}
                  onPress={() => {
                    onSet(division)
                  }}
                />
              </View>
            )
          case 'teams':
            return <ValueCell text={String(division.teams.length)} widthRem={width} />
          case 'size':
            return group != null ? (
              <ValueCell text={fieldSizeLabel(s.fieldSize)} widthRem={width} />
            ) : (
              <EditableCell
                label={`${division.name} Size`}
                text={fieldSizeLabel(s.fieldSize)}
                open={false}
                width={width}
                onOpen={() => {
                  onChoose(division, 'size')
                }}
                onCommit={() => true}
                onCancel={() => undefined}
              />
            )
          case 'interleague':
            return (
              <ValueCell
                text={String(group?.interleague ?? 0)}
                widthRem={width}
              />
            )
          case 'doubleheaders':
            return (
              <EditableCell
                label={`${division.name} Doubleheaders`}
                text={doubleheadersLabel(s.doubleheaders)}
                open={false}
                width={width}
                onOpen={() => {
                  onChoose(division, 'doubleheaders')
                }}
                onCommit={() => true}
                onCancel={() => undefined}
              />
            )
          case 'preferGameOn':
            return (
              <View style={[styles.toggleCell, { width: theme.rem(width) }]}>
                <VerticalToggle
                  label={`${division.name} Preferred days`}
                  options={PREFERRED}
                  value={s.preferGameOn}
                  onChange={next => {
                    updateDivision(division.id, d => ({
                      ...d,
                      settings: { ...d.settings, preferGameOn: next }
                    }))
                  }}
                />
              </View>
            )
          default: {
            const key = column.id as DivisionNumber
            if (
              group != null &&
              (key === 'gameMinutes' || key === 'bufferMinutes')
            )
              return <ValueCell text={String(s[key])} widthRem={width} />
            const rule = DIVISION_NUMBERS[key]
            const open =
              cursor.editing?.row === rowIndex && cursor.editing.col === colIndex
            return (
              <EditableCell
                label={`${division.name} ${column.title}`}
                text={String(s[key])}
                open={open}
                width={width}
                keyboard="number-pad"
                onOpen={() => {
                  cursor.open({ row: rowIndex, col: colIndex })
                }}
                onCommit={(text, move) => {
                  const value = wholeNumber(text, rule.min, rule.max)
                  if (value == null) return false
                  updateDivision(division.id, d => ({
                    ...d,
                    settings: { ...d.settings, [key]: value }
                  }))
                  cursor.move({ row: rowIndex, col: colIndex }, move)
                  return true
                }}
                onCancel={cursor.close}
              />
            )
          }
        }
      }}
    />
  )
}

/** Steps 6 and 7: one row per league, each opening its priority table. */
function RankSteps({
  leagues,
  kind,
  step,
  onOpen
}: {
  leagues: MockLeague[]
  kind: RankKind
  step: number | undefined
  onOpen: (kind: RankKind, leagueId: string) => void
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const mock = useMock()
  return (
    <View style={styles.section}>
      <StepHeader
        step={step}
        title={
          kind === 'games'
            ? 'Rank fields for games (optional)'
            : 'Rank fields for practices (optional)'
        }
      />
      <CardThemeScope>
        <ListCard>
          {leagues.map(league => {
            const shown = seasonDivisions(mock, league)
            const ranked = shown.filter(
              d => Object.keys(mock.ranks[kind][d.id] ?? {}).length > 0
            ).length
            return (
              <ListRow
                key={league.id}
                group={{
                  kind: 'league',
                  id: league.id,
                  name: league.name,
                  uri: league.imageUrl
                }}
                title={league.name}
                subtitle={
                  ranked === 0
                    ? 'Every field 1'
                    : `${ranked} of ${shown.length} divisions ranked`
                }
                onPress={() => {
                  onOpen(kind, league.id)
                }}
              />
            )
          })}
        </ListCard>
      </CardThemeScope>
    </View>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  greyed: { opacity: 0.4 },
  page: { gap: theme.rem(1.5), paddingBottom: theme.rem(6) },
  section: { gap: theme.rem(1) },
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
  mockNote: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.8125),
    color: theme.tertiaryTextColor
  },
  checkCell: {
    alignSelf: 'stretch' as const,
    alignItems: 'center' as const,
    justifyContent: 'center' as const
  },
  pillCell: {
    alignSelf: 'stretch' as const,
    paddingHorizontal: theme.rem(0.375),
    justifyContent: 'center' as const
  },
  toggleCell: {
    alignSelf: 'stretch' as const,
    paddingHorizontal: theme.rem(0.375),
    justifyContent: 'center' as const
  },
  warnings: {
    backgroundColor: '#FFD54F',
    borderRadius: theme.rem(0.75),
    padding: theme.rem(0.75),
    gap: theme.rem(0.5)
  },
  warning: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.9375),
    color: '#211B00'
  }
}))
