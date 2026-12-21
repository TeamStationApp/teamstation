/**
 * UI MOCKUP ONLY: Group divisions. One column per league of the run, the
 * person's own first, under a two-line header (emblem over short name), and
 * a first column of group names. Grouped divisions sit at the top, one
 * division per row, in their group's colour; the ungrouped follow.
 */
import React, { useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import Animated from 'react-native-reanimated'

import { Screen, StepHeader, useBreakpoint, WideTable } from '../../components'
import { BluePillButton } from '../../components/BluePillButton'
import { GroupEmblem } from '../../components/GroupEmblem'
import { FADE_IN } from '../../components/presenceMotion'
import { cacheStyles, type Theme, useTheme } from '../../theme/ThemeContext'
import { EditableCell } from './MockTable'
import {
  groupDivisions,
  groupOf,
  type MockDivision,
  type MockGroup,
  type MockLeague,
  runLeagues,
  seasonDivisions,
  ungroup,
  updateGroup,
  useMock
} from './mockStore'

const ROW_REM = 3.5
const COLUMN_REM = 10

interface GroupBand {
  group: MockGroup
  /** Per league, its divisions in this group, one per row. */
  byLeague: MockDivision[][]
  rows: number
}

export function GroupDivisionsScreen(): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const phone = useBreakpoint() === 'phone'
  const mock = useMock()
  const leagues = runLeagues(mock)
  const [selected, setSelected] = useState<string[]>([])
  const [naming, setNaming] = useState<string>()
  const bands: GroupBand[] = mock.groups.map(group => {
    const byLeague = leagues.map(league =>
      seasonDivisions(mock, league).filter(d => group.divisionIds.includes(d.id))
    )
    return {
      group,
      byLeague,
      rows: Math.max(1, ...byLeague.map(list => list.length))
    }
  })
  // Only the divisions of each league's chosen season (step 2).
  const loose = leagues.map(league =>
    seasonDivisions(mock, league).filter(d => groupOf(mock, d.id) == null)
  )
  const looseRows = Math.max(0, ...loose.map(list => list.length))
  const chosenGroup = selected
    .map(id => groupOf(mock, id))
    .find((group): group is MockGroup => group != null)
  const canGroup = selected.length >= 2
  const canUngroup = selected.length === 1 && chosenGroup != null
  const toggle = (division: MockDivision): void => {
    setSelected(current => {
      if (current.includes(division.id))
        return current.filter(id => id !== division.id)
      const group = groupOf(mock, division.id)
      // One group at a time: a division of another group starts again.
      const keep =
        group == null
          ? current
          : current.filter(id => {
              const other = groupOf(mock, id)
              return other == null || other.id === group.id
            })
      return [...keep, division.id]
    })
  }
  const nameWidth = theme.rem(phone ? 9 : 11)
  const row = theme.rem(ROW_REM)
  const cell = (
    division: MockDivision | undefined,
    group: MockGroup | undefined,
    key: string
  ): React.ReactElement => {
    if (division == null) return <View key={key} style={[styles.cell, { height: row }]} />
    const on = selected.includes(division.id)
    return (
      <Animated.View
        key={`${division.id}:${group?.id ?? 'loose'}`}
        entering={FADE_IN}
        style={{ height: row }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ selected: on }}
          accessibilityLabel={`${division.name}${group == null ? '' : `, in ${group.name}`}`}
          style={({ pressed }) => [
            styles.cell,
            styles.division,
            { height: row },
            group != null && { backgroundColor: group.tint },
            on && styles.selected,
            on && group == null && styles.selectedLoose,
            pressed && styles.pressed
          ]}
          onPress={() => {
            toggle(division)
          }}
        >
          <Text
            numberOfLines={2}
            style={[styles.divisionName, group != null && styles.onTint]}
          >
            {division.name}
          </Text>
        </Pressable>
      </Animated.View>
    )
  }
  return (
    <Screen wide>
      <View style={styles.page}>
        <View style={styles.titleRow}>
          <Text accessibilityRole="header" style={styles.title}>
            Group divisions
          </Text>
          <View style={styles.actions}>
            {canUngroup && (
              <Pressable
                accessibilityRole="button"
                style={({ pressed }) => [styles.ungroup, pressed && styles.pressed]}
                onPress={() => {
                  ungroup(selected[0])
                  setSelected([])
                }}
              >
                <Text style={styles.ungroupText}>Ungroup</Text>
              </Pressable>
            )}
            {canGroup && (
              <BluePillButton
                compact
                label="Group Divisions"
                onPress={() => {
                  groupDivisions(selected)
                  setSelected([])
                }}
              />
            )}
          </View>
        </View>
        <Text style={styles.meta}>
          Tap one division of each league to group them for scheduling.
        </Text>
        <View style={styles.card}>
          <View style={styles.table}>
            <View style={[styles.names, { width: nameWidth }]}>
              <View style={styles.head}>
                <View style={styles.emblemRow} />
                <Text numberOfLines={2} style={styles.headText}>
                  Division Group Name
                </Text>
              </View>
              {bands.map(band => (
                <View
                  key={band.group.id}
                  style={[styles.nameBand, { height: row * band.rows }]}
                >
                  <EditableCell
                    label={`${band.group.name}: Division Group Name`}
                    text={band.group.name}
                    open={naming === band.group.id}
                    width={phone ? 9 : 11}
                    rounded
                    fill
                    keyboard="default"
                    textStyle={styles.groupName}
                    onOpen={() => {
                      setNaming(band.group.id)
                    }}
                    onCommit={text => {
                      const name = text.trim()
                      if (name === '') return false
                      updateGroup(band.group.id, { name })
                      setNaming(undefined)
                      return true
                    }}
                    onCancel={() => {
                      setNaming(undefined)
                    }}
                  />
                </View>
              ))}
              {Array.from({ length: looseRows }, (_, i) => (
                <View key={`loose-${i}`} style={[styles.cell, { height: row }]} />
              ))}
            </View>
            <View style={styles.cells}>
              <WideTable>
                <View style={styles.columns}>
                  {leagues.map((league, li) => (
                    <View
                      key={league.id}
                      style={[styles.column, { width: theme.rem(COLUMN_REM) }]}
                    >
                      <LeagueHeader league={league} />
                      {bands.map(band => (
                        <View
                          key={band.group.id}
                          style={[styles.band, { height: row * band.rows }]}
                        >
                          {Array.from({ length: band.rows }, (_, r) =>
                            cell(
                              band.byLeague[li][r],
                              band.group,
                              `${band.group.id}-${r}`
                            )
                          )}
                        </View>
                      ))}
                      {Array.from({ length: looseRows }, (_, r) =>
                        cell(loose[li][r], undefined, `loose-${r}`)
                      )}
                    </View>
                  ))}
                </View>
              </WideTable>
            </View>
          </View>
        </View>
        <StepHeader title="How it works" />
        <Text style={styles.meta}>
          Grouped divisions play interleague games against each other, set in
          the group table. Tap a grouped division and another, then Group
          Divisions, to add it to that group. Tap a grouped division, then
          Ungroup, to take it out.
        </Text>
      </View>
    </Screen>
  )
}

/** A league's column head: its emblem over its short name, as one cell. */
function LeagueHeader({ league }: { league: MockLeague }): React.ReactElement {
  const styles = getStyles(useTheme())
  return (
    <View style={styles.head}>
      <View style={styles.emblemRow}>
        <GroupEmblem
          kind="league"
          id={league.id}
          name={league.name}
          uri={league.imageUrl}
          size={2}
        />
      </View>
      <Text numberOfLines={1} style={styles.headText}>
        {league.shortName}
      </Text>
    </View>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  page: { gap: theme.rem(1), paddingBottom: theme.rem(6) },
  titleRow: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'space-between' as const,
    gap: theme.rem(1)
  },
  actions: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: theme.rem(1)
  },
  title: {
    flexShrink: 1,
    fontFamily: theme.primaryTextFont,
    fontSize: theme.rem(1.75),
    color: theme.primaryTextColor
  },
  meta: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.secondaryTextColor
  },
  ungroup: { paddingVertical: theme.rem(0.5) },
  ungroupText: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(1),
    color: theme.dangerColor
  },
  card: {
    backgroundColor: theme.cardBackgroundColor,
    borderRadius: theme.rem(0.75),
    paddingVertical: theme.rem(0.25),
    overflow: 'hidden' as const,
    alignSelf: 'flex-start' as const,
    maxWidth: '100%' as const
  },
  table: { flexDirection: 'row' as const },
  names: {
    flexShrink: 0,
    borderRightWidth: 1,
    borderRightColor: theme.defaultBorderColor
  },
  cells: { flexShrink: 1 },
  columns: { flexDirection: 'row' as const },
  column: {},
  head: {
    height: theme.rem(4.5),
    paddingHorizontal: theme.rem(0.75),
    justifyContent: 'flex-end' as const,
    paddingBottom: theme.rem(0.5),
    gap: theme.rem(0.25),
    borderBottomWidth: 1,
    borderBottomColor: theme.defaultBorderColor
  },
  emblemRow: { height: theme.rem(2), justifyContent: 'center' as const },
  headText: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.75),
    color: theme.secondaryTextColor,
    textTransform: 'uppercase' as const
  },
  // Every row is ROW_REM tall on both sides, its 1px line included, so the
  // name column and the league columns stay one grid.
  band: {
    justifyContent: 'center' as const,
    overflow: 'hidden' as const
  },
  nameBand: {
    justifyContent: 'center' as const,
    borderBottomWidth: 1,
    borderBottomColor: theme.defaultBorderColor
  },
  cell: {
    paddingHorizontal: theme.rem(0.75),
    justifyContent: 'center' as const,
    borderBottomWidth: 1,
    borderBottomColor: theme.defaultBorderColor
  },
  division: {},
  divisionName: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(1),
    color: theme.primaryTextColor
  },
  groupName: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(1)
  },
  onTint: { color: '#FFFFFF' },
  selected: {
    borderWidth: 3,
    borderColor: theme.linkTextColor,
    borderBottomWidth: 3,
    borderBottomColor: theme.linkTextColor
  },
  selectedLoose: { backgroundColor: theme.highlightRowActiveBackground },
  pressed: { opacity: 0.6 }
}))
