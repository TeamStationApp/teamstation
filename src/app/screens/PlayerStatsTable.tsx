import React, { createContext, useContext, useEffect, useRef } from 'react'
import { Text, View } from 'react-native'
import Animated from 'react-native-reanimated'

import type {
  BattingRow,
  OpponentDivisionSplit,
  PitchingRow,
  PlayerStats
} from '../../common/api'
import { splitLabels, type StatSplit } from '../../common/playerStatSplits'
import { BASEBALL_STAT_FLAGS } from '../../common/statFlags'
import type { EaseContent } from '../components/contentEase'
import { CrossFade } from '../components/CrossFade'
import { FrozenNameTable } from '../components/FrozenNameTable'
import { FADE_IN } from '../components/presenceMotion'
import { useFadeOut } from '../components/ReducedCrossFade'
import { Reveal } from '../components/Reveal'
import { lstrings, sprintf } from '../locales/strings'
import { useTheme } from '../theme/ThemeContext'
import { shortDateNoWeekday } from './format'
import {
  average,
  battingColumnsFor,
  count,
  pitchingColumnsFor,
  type StatColumn
} from './statColumns'
import { StatsKey, statsKeyId } from './StatsKey'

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

/**
 * Whether the `Reveal` a `Redrawn` is in goes: it shrinks or fades its
 * children out already, and on the web Reanimated would play their exit once
 * more as it takes them away, as a copy at full opacity over the page.
 */
const Hiding = createContext(false)

/**
 * Its children, drawn anew in place when what they show (`shows`) changes:
 * the old fade out over the page as the new fade in, inside a
 * `Reveal resizes` that eases the height between them. The first drawing
 * stands there at once, and every later one fades in. Inside a `Reveal` that
 * goes (`Hiding`), it has no exit of its own.
 */
function Redrawn({
  shows,
  children
}: {
  shows: string
  children: React.ReactNode
}): React.ReactElement {
  const drawn = useRef(false)
  useEffect(() => {
    drawn.current = true
  }, [])
  const fadeOut = useFadeOut()
  const hiding = useContext(Hiding)
  return (
    <Animated.View
      key={shows}
      entering={drawn.current ? FADE_IN : undefined}
      exiting={hiding ? undefined : fadeOut}
    >
      {children}
    </Animated.View>
  )
}

/**
 * The most rows a table fades between whole as a filter changes: a longer
 * one, more than a screen of it, is drawn in place with its rows kept by
 * key, and only its height eases, so a change never mounts a long table anew
 * beside the old copy it fades out.
 */
const REDRAWN_ROWS = 25

/** One row of a player's table: where it was played, and their line there. */
interface SplitRow<T> {
  /** Null on the total. */
  split: StatSplit | null
  line: T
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
 * `REDRAWN_ROWS` rows fades anew only when its columns or what its rows are
 * change; otherwise it changes in place as its height eases.
 * Rows that are a game each have the pitcher's LBFP too, with a dash in the
 * total, and the key its meaning.
 */
export function PlayerStatsTable(props: {
  stats: PlayerStats
  kind: 'batting' | 'pitching'
  onEase?: EaseContent
}): React.ReactElement | null {
  const { stats, kind, onEase } = props
  const theme = useTheme()
  const total = stats[kind]
  if (total == null) return null
  const by = stats.splits?.by ?? (isNarrowed(stats) ? 'game' : 'team')
  const rows: Array<SplitRow<BattingRow | PitchingRow>> =
    stats.splits?.[kind] ?? []
  const labels = splitLabels(
    rows.map(row => row.split!),
    by,
    shortDateNoWeekday,
    [...(stats.splits?.batting ?? []), ...(stats.splits?.pitching ?? [])].map(
      row => row.split
    )
  )
  const flags = stats.statFlags ?? BASEBALL_STAT_FLAGS
  const columns = columnsOf(stats, kind)
  const drawnLabels = columns.map(column => column.label)
  const shows =
    rows.length > REDRAWN_ROWS
      ? `${by}|${drawnLabels.join(' ')}`
      : shownKey(stats, kind)
  return (
    <>
      {/* The gap the "Opponent division" table comes and goes with. */}
      <View style={{ gap: theme.rem(theme.spaceMdRem) }}>
        <Reveal resizes onEase={onEase} testID={`${kind}-stats-table`}>
          <Redrawn shows={shows}>
            <FrozenNameTable<SplitRow<BattingRow | PitchingRow>>
              compact
              nameWidth={9.25}
              // A game's label may wrap to a second line, which a team's does not.
              rowHeight={by === 'game' ? 2.75 : undefined}
              heading={
                by === 'team'
                  ? lstrings.player_stats_team
                  : lstrings.player_stats_game
              }
              rows={rows}
              columns={columns.map(column => ({
                ...column,
                value: row => column.value(row.line),
                accessibilityValue:
                  column.accessibilityValue == null
                    ? undefined
                    : row => column.accessibilityValue!(row.line)
              }))}
              rowKey={(row, index) => splitKey(row.split!, index)}
              name={(row, index) => <SplitLabel text={labels[index]} />}
              rowLabel={(row, index) => labels[index]}
              total={{
                row: { split: null, line: total },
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
          </Redrawn>
        </Reveal>
        {kind === 'batting' && (
          <OpponentDivisionTable stats={stats} onEase={onEase} />
        )}
      </View>
      <Reveal resizes onEase={onEase} testID={`${kind}-stats-key-reveal`}>
        {/* A label that comes or goes moves the split between its columns. */}
        <CrossFade id={statsKeyId(drawnLabels, flags)}>
          <StatsKey kind={kind} flags={flags} columns={drawnLabels} />
        </CrossFade>
      </Reveal>
    </>
  )
}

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
    // Taken away, the table it drew stays drawn as it was, going, and leaves
    // with the `Reveal`.
    <Hiding.Provider value={entries.length === 0}>
      <Reveal
        shown={entries.length > 0}
        gapBefore={theme.rem(theme.spaceMdRem)}
        resizes
        growsOnceDrawn
        onEase={onEase}
        testID="opponent-division"
      >
        <Redrawn
          shows={`${columns.map(column => column.label).join(' ')}|${JSON.stringify(entries)}`}
        >
          <FrozenNameTable<OpponentDivisionSplit>
            compact
            nameWidth={9.25}
            // Only a label with a division's name may wrap to a second
            // line, as only a game's does in the table above.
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
        </Redrawn>
      </Reveal>
    </Hiding.Provider>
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
 * What a player's table shows, as a key: the games the filter covers, the
 * columns their rules call for, and the rows. Any change of it is a new
 * table, which fades in over the old.
 */
export function shownKey(
  stats: PlayerStats,
  kind: 'batting' | 'pitching'
): string {
  const { divisionId, teamId, year } = stats.filter
  const columns = columnsOf(stats, kind)
  const rows = stats.splits?.[kind] ?? []
  return [
    `${divisionId ?? ''}:${teamId ?? ''}:${year ?? ''}`,
    stats.splits?.by ?? '',
    columns.map(column => column.label).join(' '),
    rows.map((row, index) => splitKey(row.split, index)).join(' ')
  ].join('|')
}

/** The columns a player's table draws: its rules', and LBFP on game rows. */
function columnsOf(
  stats: PlayerStats,
  kind: 'batting' | 'pitching'
): Array<StatColumn<BattingRow | PitchingRow>> {
  const flags = stats.statFlags ?? BASEBALL_STAT_FLAGS
  return (
    kind === 'batting'
      ? battingColumnsFor(flags)
      : pitchingColumnsFor(flags, { singleGame: stats.splits?.by === 'game' })
  ) as Array<StatColumn<BattingRow | PitchingRow>>
}

/** A row's key: its game, or its team. */
function splitKey(split: StatSplit, index: number): string {
  return `${split.gameId ?? ''}:${split.teamId ?? index}`
}

function isNarrowed(stats: PlayerStats): boolean {
  const { divisionId, teamId, year } = stats.filter
  return divisionId != null || teamId != null || year != null
}
