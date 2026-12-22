import React, { memo, useContext, useDeferredValue } from 'react'
import { Text, View } from 'react-native'
import Animated from 'react-native-reanimated'

import type { BattingRow, PitchingRow, StandingsRow } from '../../common/api'
import type { StatFlags } from '../../common/statFlags'
import { Card, SectionHeader, type Stat, StatGrid } from '../components'
import { ContentEase } from '../components/contentEase'
import { CrossFade } from '../components/CrossFade'
import { HEADER_PILL_TARGET, type HeaderAction } from '../components/HeaderPill'
import { Reveal } from '../components/Reveal'
import { StatisticsTable } from '../components/StatisticsTable'
import { useFadedChange } from '../components/useFadedChange'
import { useMotionPreference } from '../components/useMotionPreference'
import { lstrings } from '../locales/strings'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { StatsKey, statsKeyId } from './StatsKey'
import {
  advancedPill,
  inScoringPosition,
  type StatColumn,
  statColumnsOf,
  statsViewOf
} from './statsView'

/** What the Stats tab draws, as the page last read it. */
export interface TeamFigures {
  standing: StandingsRow | undefined
  batting: BattingRow[]
  pitching: PitchingRow[]
  /** The columns each table's games call for. */
  battingFlags: StatFlags
  pitchingFlags: StatFlags
}

type OpenPlayer = (row: { userId: string; shortName?: string }) => void

/**
 * How the team did: its division's figures, then its batters and pitchers,
 * in the simple view or the advanced one, which either section's pill
 * switches for both. The pills answer a tap at once; the tables follow in a
 * render of their own, which a new tap can interrupt.
 *
 * The figures arrive, change and go with the tab showing. What comes grows in
 * and what goes shrinks out (`Reveal`), and a table and its key cross-fade as
 * their height eases, moving what is below them, each ease told to the page's
 * pinned head (`ContentEase`), which then sizes its room once. With Reduce
 * Motion on nothing moves in sight: a change of view, or of a table's rows,
 * fades out what it moves and in where it goes (`useFadedChange`), the tapped
 * pill standing where it is; and a section that comes or goes does so while
 * the page has the whole tab faded out, so here it stands at once.
 */
export function TeamStatsTab(props: {
  figures: TeamFigures
  advanced: boolean
  onAdvanced: (advanced: boolean) => void
  onOpen?: OpenPlayer
  /** What a non-member sees in the players' place. */
  instead?: React.ReactNode
}): React.ReactElement {
  const { figures, advanced, onAdvanced, onOpen, instead } = props
  const { standing, batting, pitching, battingFlags, pitchingFlags } = figures
  const styles = getStyles(useTheme())
  const reduced = useMotionPreference(true)
  const ease = useContext(ContentEase)
  const view = useDeferredValue(advanced)
  const tables = useFadedChange(
    { advanced: view, batting, pitching, battingFlags, pitchingFlags },
    JSON.stringify([
      view,
      batting.map(rowId),
      pitching.map(rowId),
      battingFlags,
      pitchingFlags
    ]),
    `${batting.length > 0} ${pitching.length > 0}`
  )
  const { value: drawn } = tables
  // With Reduce Motion on, a new one for each change, which stands at once.
  const anew = (part: string, state: string | boolean): string =>
    reduced ? `${part} ${state}` : part
  const pill = (kind: 'batting' | 'pitching'): HeaderAction[] =>
    statsViewOf(figures[kind], true) === 'advanced'
      ? [advancedPill(kind, advanced, onAdvanced)]
      : []
  const battingPill = pill('batting')
  const standingId = standing == null ? 'none' : 'standing'
  const gap = styles.section.gap

  return (
    <View style={styles.section}>
      <SectionHeader title="Division performance" />
      <Card>
        <Reveal resizes onEase={ease}>
          <CrossFade key={anew('division', standingId)} id={standingId}>
            <StatGrid stats={divisionStats(standing)} columns={2} />
          </CrossFade>
        </Reveal>
      </Card>

      {/*
        A non-member sees how the team is doing, and not how each player is:
        the batting and pitching are kept for members.
      */}
      {instead ?? (
        <>
          {/* As tall before its first pill as with it. */}
          <View style={styles.pillHead}>
            <SectionHeader
              key={anew('header', battingPill.length > 0)}
              title={lstrings.player_batting}
              actions={battingPill}
            />
          </View>
          <Reveal
            key={anew('none', batting.length === 0)}
            onEase={ease}
            shown={batting.length === 0}
            gapBefore={gap}
          >
            <Animated.View style={tables.style}>
              <Card>
                <Text style={styles.muted}>{lstrings.team_stats_empty}</Text>
              </Card>
            </Animated.View>
          </Reveal>
          <Reveal
            key={anew('batting', batting.length > 0)}
            onEase={ease}
            shown={batting.length > 0}
            gapBefore={gap}
          >
            <Animated.View style={tables.style}>
              <Card flush>
                <SectionTables
                  key={anew('tables', tables.key)}
                  kind="batting"
                  rows={drawn.batting}
                  flags={drawn.battingFlags}
                  advanced={drawn.advanced}
                  onOpen={onOpen}
                />
              </Card>
            </Animated.View>
          </Reveal>
          <Reveal
            key={anew('pitching', pitching.length > 0)}
            onEase={ease}
            shown={pitching.length > 0}
            gapBefore={gap}
          >
            {/* Batting's new height moves all of it, its pill included. */}
            <Animated.View style={[styles.section, tables.style]}>
              <SectionHeader
                title={lstrings.player_pitching}
                actions={pill('pitching')}
              />
              <Card flush>
                <SectionTables
                  key={anew('tables', tables.key)}
                  kind="pitching"
                  rows={drawn.pitching}
                  flags={drawn.pitchingFlags}
                  advanced={drawn.advanced}
                  onOpen={onOpen}
                />
              </Card>
            </Animated.View>
          </Reveal>
        </>
      )}
    </View>
  )
}

/** A line's own key: its player, or its place among the withdrawn ones. */
const rowId = (row: { userId: string | null }, index: number): string =>
  row.userId ?? `withdrawn ${index}`

/**
 * One section's table, the scoring-position one the advanced view has under
 * it, and the key of the columns the two draw. Drawn again only for a change
 * of what it is given.
 */
const SectionTables = memo(function SectionTables(props: {
  kind: 'batting' | 'pitching'
  rows: Array<BattingRow | PitchingRow>
  flags: StatFlags
  advanced: boolean
  onOpen?: OpenPlayer
}): React.ReactElement {
  const { kind, rows, flags, advanced, onOpen } = props
  const styles = getStyles(useTheme())
  const ease = useContext(ContentEase)
  const view = statsViewOf(rows, advanced)
  const columns = statColumnsOf(kind, view, flags)
  const risp = view === 'advanced' ? rows.filter(inScoringPosition) : []
  const rispColumns = statColumnsOf(kind, 'risp', flags)
  const labels = [...columns, ...(risp.length > 0 ? rispColumns : [])].map(
    column => column.label
  )
  return (
    <>
      <View style={styles.section}>
        <Reveal resizes onEase={ease} testID={`${kind}-stats-table`}>
          <CrossFade id={tableId(view, columns, rows)}>
            <StatisticsTable rows={rows} columns={columns} onOpen={onOpen} />
          </CrossFade>
        </Reveal>
        <Reveal
          onEase={ease}
          shown={risp.length > 0}
          gapBefore={styles.section.gap}
          testID={`${kind}-risp-table`}
        >
          <Reveal resizes onEase={ease}>
            <CrossFade id={tableId('risp', rispColumns, risp)}>
              <StatisticsTable
                heading={lstrings.stats_scoring_position}
                nameWidth={RISP_NAME_REM}
                rows={risp}
                columns={rispColumns}
                onOpen={onOpen}
              />
            </CrossFade>
          </Reveal>
        </Reveal>
      </View>
      <Reveal resizes onEase={ease}>
        <CrossFade id={statsKeyId(kind, labels, flags)}>
          <StatsKey kind={kind} flags={flags} columns={labels} />
        </CrossFade>
      </Reveal>
    </>
  )
})

/** Room for the scoring-position table's head, and its gap to the figures. */
const RISP_NAME_REM = 7

/**
 * What a table shows, as a key: a change of it is a new table, which
 * cross-fades with the old. New figures alone are the same table.
 */
function tableId(
  view: string,
  columns: ReadonlyArray<StatColumn<never>>,
  rows: ReadonlyArray<{ userId: string | null }>
): string {
  return JSON.stringify([
    view,
    columns.map(column => column.label),
    rows.map(rowId)
  ])
}

/** `.313`, the way a batting average is written, or `—` when there is none. */
function rate(value: number | undefined): string {
  if (value == null) return '—'
  return value.toFixed(3).replace(/^0/, '')
}

function divisionStats(standing: StandingsRow | undefined): Stat[] {
  if (standing == null) {
    return [{ label: 'Record', value: '—', note: 'No standings yet' }]
  }
  const perGame = (total: number): string =>
    standing.played === 0 ? '—' : `${(total / standing.played).toFixed(1)} / gm`
  return [
    {
      label: 'Record',
      value: `${standing.w}–${standing.l}${standing.t > 0 ? `–${standing.t}` : ''}`,
      note: `${standing.played} played`
    },
    {
      label: 'Win %',
      value: standing.winningPct == null ? '—' : rate(standing.winningPct)
    },
    {
      label: 'Runs for',
      value: String(standing.runsFor),
      note: perGame(standing.runsFor)
    },
    {
      label: 'Runs against',
      value: String(standing.runsAgainst),
      note: perGame(standing.runsAgainst)
    },
    {
      label: 'Run diff',
      value: `${standing.runDifferential >= 0 ? '+' : ''}${standing.runDifferential}`
    }
  ]
}

const getStyles = cacheStyles((theme: Theme) => ({
  section: {
    gap: theme.rem(theme.spaceMdRem)
  },
  pillHead: {
    minHeight: HEADER_PILL_TARGET,
    justifyContent: 'center' as const
  },
  muted: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.secondaryTextColor
  }
}))
