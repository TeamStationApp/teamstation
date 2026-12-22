import React, { memo, startTransition, useEffect, useState } from 'react'
import { Text, View } from 'react-native'

import type {
  BattingRow,
  OpponentDivisionSplit,
  PitchingRow,
  PlayerStats
} from '../../common/api'
import { splitLabels, type StatSplit } from '../../common/playerStatSplits'
import { BASEBALL_STAT_FLAGS } from '../../common/statFlags'
import { afterDrawn } from '../components/afterDrawn'
import type { EaseContent } from '../components/contentEase'
import { CrossFade } from '../components/CrossFade'
import { FrozenNameTable } from '../components/FrozenNameTable'
import { RESIZE, Reveal } from '../components/Reveal'
import { lstrings, sprintf } from '../locales/strings'
import { useTheme } from '../theme/ThemeContext'
import { shortDateNoWeekday } from './format'
import {
  average,
  battingColumnsFor,
  count,
  type StatColumn
} from './statColumns'
import { StatsKey, statsKeyId } from './StatsKey'
import {
  inScoringPosition,
  statColumnsOf,
  type StatsView,
  statsViewOf
} from './statsView'

/** A row's label in a player's tables: two lines at most, in the body font. */
function SplitLabel({ text }: { text: string }): React.ReactElement {
  const theme = useTheme()
  return (
    <Text
      numberOfLines={2}
      style={{
        flex: 1,
        fontFamily: theme.regularTextFont,
        fontSize: theme.rem(0.875),
        color: theme.primaryTextColor
      }}
    >
      {text}
    </Text>
  )
}

type Line = BattingRow | PitchingRow

/**
 * The most rows a table is drawn anew with at once, about a screen of them.
 * A longer one changes in place under a filter, its rows kept by key and only
 * its height easing. The other view is a new table however long: it comes
 * with this many rows and room for the rest, which are drawn after it.
 */
const REDRAWN_ROWS = 25

/** One row of a player's table: where it was played, and their line there. */
interface SplitRow {
  /** Null on the total. */
  split: StatSplit | null
  line: Line
  key: string
  label: string
}

/**
 * A player's rows, one split each, over their total. Past `REDRAWN_ROWS` its
 * later rows are drawn in a render of their own, which gives way to a tap,
 * once the heights that change as it comes have eased: a table's worth of
 * rows laid out during an ease would take its frames.
 */
function SplitTable(props: {
  heading: string
  /** A game's label may wrap to a second line, which a team's does not. */
  games: boolean
  columns: Array<StatColumn<Line>>
  rows: SplitRow[]
  total: Line
}): React.ReactElement {
  const { heading, games, columns, rows, total } = props
  const theme = useTheme()
  const [whole, setWhole] = useState(rows.length <= REDRAWN_ROWS)
  useEffect(() => {
    if (whole) return
    let eased: ReturnType<typeof setTimeout> | undefined
    // An ease begins with the first frame drawn, however long that takes.
    const notDrawn = afterDrawn(() => {
      eased = setTimeout(() => {
        startTransition(() => {
          setWhole(true)
        })
      }, RESIZE.duration)
    })
    return () => {
      notDrawn()
      clearTimeout(eased)
    }
  }, [whole])
  return (
    <FrozenNameTable<SplitRow>
      compact
      later={{
        from: REDRAWN_ROWS,
        drawn: whole,
        ground: theme.cardBackgroundColor
      }}
      nameWidth={9.25}
      rowHeight={games ? 2.75 : undefined}
      heading={heading}
      rows={rows}
      columns={columns.map(column => ({
        ...column,
        value: row => column.value(row.line),
        accessibilityValue:
          column.accessibilityValue == null
            ? undefined
            : row => column.accessibilityValue!(row.line)
      }))}
      rowKey={row => row.key}
      name={row => <SplitLabel text={row.label} />}
      rowLabel={row => row.label}
      total={{
        row: { split: null, line: total, key: 'total', label: '' },
        label: lstrings.player_stats_total,
        name: (
          <Text
            style={{
              fontFamily: theme.boldTextFont,
              fontWeight: '700',
              fontSize: theme.rem(0.875),
              color: theme.primaryTextColor
            }}
          >
            {lstrings.player_stats_total}
          </Text>
        )
      }}
    />
  )
}

/**
 * A player's batting or pitching, as a table of the rows the server split
 * their total into — a team each for a career, a game each under a division, a
 * team or a year — with that total last.
 *
 * Every figure is the server's: the page neither adds the rows up nor works
 * out a rate, so the total row is the same figure the filter has always
 * shown. The labels are short — a team, or a date and an opponent — and wrap
 * to a second line rather than lose the opponent or the team that tells two
 * rows apart.
 *
 * A filter change redraws it in place, with the tab showing: the old table
 * fades out as the new one fades in, whether its columns, its rows or only
 * its figures changed, and the table, the "Opponent division" table and the
 * key each ease to their new height, moving what is below them (`Reveal`,
 * each ease told to the pinned head through `onEase`). A table of more than
 * `REDRAWN_ROWS` rows fades anew only when its view, its columns or what its
 * rows are change; otherwise it changes in place as its height eases.
 * Rows that are a game each have the pitcher's LBFP too, with a dash in the
 * total, and the key its meaning.
 *
 * The advanced view (`view`) has columns of its own, and under them the same
 * rows with a runner in scoring position, those that have any, over their own
 * total. A player none of whose games is counted has the simple one.
 *
 * It is drawn again only for a change of what it is given: the page around it
 * draws itself for much else, the pill's own answer to a tap among it.
 */
export const PlayerStatsTable = memo(function PlayerStatsTable(props: {
  stats: PlayerStats
  kind: 'batting' | 'pitching'
  view?: StatsView
  onEase?: EaseContent
}): React.ReactElement | null {
  const { stats, kind, onEase } = props
  const theme = useTheme()
  const total = stats[kind]
  if (total == null) return null
  const by = stats.splits?.by ?? (isNarrowed(stats) ? 'game' : 'team')
  const splits: Array<{ split: StatSplit; line: Line }> =
    stats.splits?.[kind] ?? []
  const labels = splitLabels(
    splits.map(row => row.split),
    by,
    shortDateNoWeekday,
    [...(stats.splits?.batting ?? []), ...(stats.splits?.pitching ?? [])].map(
      row => row.split
    )
  )
  const rows = splits.map(({ split, line }, index) => ({
    split,
    line,
    key: splitKey(split, index),
    label: labels[index]
  }))
  const flags = stats.statFlags ?? BASEBALL_STAT_FLAGS
  const view = statsViewOf([total], props.view === 'advanced')
  const columns = columnsOf(stats, kind, view)
  const games = by === 'game'
  // The rows with a runner in scoring position, and what they come to.
  const rispShown = view === 'advanced' && inScoringPosition(total)
  const rispRows = rows.filter(row => inScoringPosition(row.line))
  const rispColumns = statColumnsOf(kind, 'risp', flags)
  const drawnLabels = [...columns, ...(rispShown ? rispColumns : [])].map(
    column => column.label
  )
  const shows =
    rows.length > REDRAWN_ROWS
      ? longKey(view, by, columns)
      : shownKey(stats, kind, view)
  const rispShows =
    rispRows.length > REDRAWN_ROWS
      ? longKey('risp', by, rispColumns)
      : JSON.stringify([
          stats.filter,
          rispColumns.map(column => column.label),
          rispRows.map(row => row.key)
        ])
  return (
    <>
      {/* The gap the "Opponent division" table comes and goes with. */}
      <View style={{ gap: theme.rem(theme.spaceMdRem) }}>
        <Reveal resizes onEase={onEase} testID={`${kind}-stats-table`}>
          <CrossFade id={shows}>
            <SplitTable
              heading={
                by === 'team'
                  ? lstrings.player_stats_team
                  : lstrings.player_stats_game
              }
              games={games}
              columns={columns}
              rows={rows}
              total={total}
            />
          </CrossFade>
        </Reveal>
        <Reveal
          shown={rispShown}
          gapBefore={theme.rem(theme.spaceMdRem)}
          growsOnceDrawn
          onEase={onEase}
          testID={`${kind}-risp-table`}
        >
          <Reveal resizes onEase={onEase}>
            {/* A filter's other rows take the old ones' place. */}
            <CrossFade id={rispShows}>
              <SplitTable
                heading={lstrings.stats_scoring_position}
                games={games}
                columns={rispColumns}
                rows={rispRows}
                total={total}
              />
            </CrossFade>
          </Reveal>
        </Reveal>
        {kind === 'batting' && (
          <OpponentDivisionTable stats={stats} onEase={onEase} />
        )}
      </View>
      <Reveal resizes onEase={onEase} testID={`${kind}-stats-key-reveal`}>
        {/* A label that comes or goes moves the split between its columns. */}
        <CrossFade id={statsKeyId(kind, drawnLabels, flags)}>
          <StatsKey kind={kind} flags={flags} columns={drawnLabels} />
        </CrossFade>
      </Reveal>
    </>
  )
})

/**
 * The player's batting split by the opponent's division class, where his
 * games span more than one: a row each, with no total, since the batting
 * table above holds it. Drawn only with the split, so a player without one
 * gets no gap either. A filter that gains or drops the split grows it in or
 * shrinks it out, its gap with it (`Reveal`).
 */
function OpponentDivisionTable({
  stats,
  onEase
}: {
  stats: PlayerStats
  onEase?: EaseContent
}): React.ReactElement {
  const theme = useTheme()
  const entries = stats.byOpponentDivision ?? []
  const labels = opponentDivisionLabels(entries)
  const mba = battingColumnsFor(stats.statFlags ?? BASEBALL_STAT_FLAGS).find(
    column => column.label === 'MBA'
  )
  const columns: Array<StatColumn<OpponentDivisionSplit>> = [
    { label: 'AB', value: entry => count(entry.ab) },
    { label: 'H', value: entry => count(entry.h) },
    { label: 'ROE', value: entry => count(entry.roe) },
    ...(mba == null
      ? []
      : [
          {
            label: mba.label,
            sample: mba.sample,
            value: (entry: OpponentDivisionSplit) => average(entry.mba)
          }
        ])
  ]
  return (
    <Reveal
      shown={entries.length > 0}
      gapBefore={theme.rem(theme.spaceMdRem)}
      resizes
      growsOnceDrawn
      onEase={onEase}
      testID="opponent-division"
    >
      <CrossFade
        id={`${columns.map(column => column.label).join(' ')}|${JSON.stringify(entries)}`}
      >
        <FrozenNameTable<OpponentDivisionSplit>
          compact
          nameWidth={9.25}
          // Only a label with a division's name may wrap to a second line, as
          // only a game's does in the table above.
          rowHeight={
            entries.some(entry => namesDivision(entry, entries))
              ? 2.75
              : undefined
          }
          heading={lstrings.player_stats_opponent_division}
          rows={entries}
          columns={columns}
          rowKey={entry => `${entry.class}:${entry.divisionId ?? ''}`}
          name={(entry, index) => <SplitLabel text={labels[index]} />}
          rowLabel={(entry, index) => labels[index]}
        />
      </CrossFade>
    </Reveal>
  )
}

/**
 * Whether an entry's label carries its division's name: another entry has
 * the same class in another division.
 */
function namesDivision(
  entry: OpponentDivisionSplit,
  entries: OpponentDivisionSplit[]
): boolean {
  return (
    entry.divisionName != null &&
    entries.some(
      other =>
        other !== entry &&
        other.class === entry.class &&
        other.divisionId !== entry.divisionId
    )
  )
}

/**
 * Each entry's label: "vs C", with the division's name where another entry
 * has the same class, then numbered in the order they were played where
 * labels still read the same, as `splitLabels` tells rows apart.
 */
function opponentDivisionLabels(entries: OpponentDivisionSplit[]): string[] {
  const label = (entry: OpponentDivisionSplit, mark: string): string => {
    const base = `${sprintf(lstrings.player_stats_vs_class, entry.class)}${mark}`
    return namesDivision(entry, entries)
      ? `${base} · ${entry.divisionName ?? ''}`
      : base
  }
  const played = [...entries].sort((a, b) =>
    (a.startAt ?? '').localeCompare(b.startAt ?? '')
  )
  const alike = new Map<string, OpponentDivisionSplit[]>()
  for (const entry of played) {
    const same = alike.get(label(entry, '')) ?? []
    same.push(entry)
    alike.set(label(entry, ''), same)
  }
  return entries.map(entry => {
    const same = alike.get(label(entry, '')) ?? []
    return label(entry, same.length > 1 ? ` (${same.indexOf(entry) + 1})` : '')
  })
}

/**
 * What a player's table shows, as a key: the view, the games the filter
 * covers, the columns their rules call for, and the rows. Any change of it is a new
 * table, which fades in over the old.
 */
export function shownKey(
  stats: PlayerStats,
  kind: 'batting' | 'pitching',
  view: StatsView = 'simple'
): string {
  const { divisionId, teamId, year } = stats.filter
  const columns = columnsOf(stats, kind, view)
  const rows = stats.splits?.[kind] ?? []
  return [
    view,
    `${divisionId ?? ''}:${teamId ?? ''}:${year ?? ''}`,
    stats.splits?.by ?? '',
    columns.map(column => column.label).join(' '),
    rows.map((row, index) => splitKey(row.split, index)).join(' ')
  ].join('|')
}

/** What a table too long to fade between whole shows, as a key. */
function longKey(
  view: string,
  by: string,
  columns: Array<StatColumn<Line>>
): string {
  return `${view}|${by}|${columns.map(column => column.label).join(' ')}`
}

/** The columns a player's table draws: its rules', and LBFP on game rows. */
function columnsOf(
  stats: PlayerStats,
  kind: 'batting' | 'pitching',
  view: StatsView
): Array<StatColumn<Line>> {
  return statColumnsOf(
    kind,
    view,
    stats.statFlags ?? BASEBALL_STAT_FLAGS,
    stats.splits?.by === 'game'
  )
}

/** A row's key: its game, or its team. */
function splitKey(split: StatSplit, index: number): string {
  return `${split.gameId ?? ''}:${split.teamId ?? index}`
}

function isNarrowed(stats: PlayerStats): boolean {
  const { divisionId, teamId, year } = stats.filter
  return divisionId != null || teamId != null || year != null
}
