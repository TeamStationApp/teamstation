import React, { useMemo, useRef } from 'react'
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  type TextStyle,
  View,
  type ViewStyle
} from 'react-native'

import type {
  BattingRow,
  BoxScore as BoxScoreData,
  GameDetail,
  GameLineInning,
  LineScoreSide,
  PitchingRow,
  TeamLine
} from '../../common/api'
import type { Side } from '../../common/scoring/state'
import { BASEBALL_STAT_FLAGS, type StatFlags } from '../../common/statFlags'
import { CrossFade } from '../components/CrossFade'
import { FrozenNameTable } from '../components/FrozenNameTable'
import { InPlaceFade } from '../components/InPlaceFade'
import type { RowMotion } from '../components/presenceMotion'
import { ReducedCrossFade } from '../components/ReducedCrossFade'
import { Reveal } from '../components/Reveal'
import { TableRows } from '../components/TableRows'
import { TickerText } from '../components/TickerText'
import { usePaneWidth } from '../components/useBreakpoint'
import { useManyChanged } from '../components/useManyChanged'
import { lstrings } from '../locales/strings'
import { cacheStyles } from '../theme/ThemeContext'
import type { Theme } from '../theme/types'
import { battingTotals, pitchingTotals } from './boxScoreTotals'
import { officialLine } from './format'
import type { StatColumn } from './statColumns'
import { StatsKey } from './StatsKey'

/** A player's name, below the line score's: all nine figures fit a phone. */
const PLAYER_NAME_REM = 5.75

/**
 * The line score's names take the width of the longer name, from a floor, and
 * never so much of a phone that the innings have nowhere to scroll.
 */
const LINE_NAME_MIN_REM = 6.5
const LINE_NAME_MAX_SHARE = 0.45

export interface BoxScoreProps {
  game: GameDetail
  /** `undefined` while it is still loading. */
  box: BoxScoreData | undefined
  theme: Theme
  /** Away and home side by side, rather than one at a time. */
  sideBySide: boolean
  membershipAccess?: React.ReactNode
  /**
   * A coach's side, which comes first in one column: its batters, then its
   * pitchers, then the opponent's batters and pitchers.
   */
  first?: Side
  /**
   * Each side's batting order as it stands. A side given one lists its whole
   * order: those who have come to the plate, in the order they first did,
   * then those who have not, in this order, on empty lines.
   */
  lineups?: Readonly<Partial<Record<Side, readonly LineupBatter[]>>>
  /**
   * Opening a line. The game's division and the side that line belongs to go
   * with it, so the player's stats open on the division being read rather than
   * on a career total nobody asked for. The side goes again as `onTeam`, the
   * team a coach's Settings tab edits the player on.
   */
  onOpenPlayer?: (
    userId: string,
    name: string,
    from?: { divisionId?: string; teamId?: string; onTeam?: string }
  ) => void
}

/** A batter in a side's batting order as it stands. */
export interface LineupBatter {
  /** Null for a player the scorer made up, who has no user. */
  userId: string | null
  shortName: string
  /** Their id in the game, which a withdrawn line names when it is theirs. */
  gumboId?: number | null
}

/**
 * A line in a batting table: the server's, or an empty one for a batter in
 * the order who has not come to the plate, who may have no user.
 */
export type BattingLine = Omit<BattingRow, 'userId'> & {
  userId: string | null
}

/**
 * What a forfeit made of a finished game, in words. One recorded or undone
 * while the box is read opens the line or closes it, what is below moving
 * along, and another result's words fade in where the last ones stood.
 */
function OfficialResultLine({
  game,
  theme
}: Pick<BoxScoreProps, 'game' | 'theme'>): React.ReactElement {
  const styles = getStyles(theme)
  const result = game.status === 'final' ? game.officialResult : null
  // Undone, it leaves as it last read.
  const last = useRef('')
  if (result != null) last.current = officialLine(result)
  return (
    <Reveal eases shown={result != null} gapAfter={theme.rem(theme.spaceMdRem)}>
      <InPlaceFade id={last.current}>
        <Text testID="box-official-result" style={styles.notice}>
          {last.current}
        </Text>
      </InPlaceFade>
    </Reveal>
  )
}

/**
 * The box score: the innings across the top, then each side's batting and
 * pitching.
 *
 * Away on the left and home on the right, the same way round as the card above
 * — and the same way round as every scoreboard ever printed. On a phone there
 * is no room for two columns, so the four tables run one under another, home
 * first, which is a scroll rather than four decisions.
 *
 * A side with no batting lines, or no pitching lines, leaves that section
 * out. A side's batting and pitching each end with their totals, and the
 * line score above totals the game.
 *
 * Every table keeps its names outside the sideways scroll, so a row scrolled
 * to its last column is still somebody's, on the phone as in a browser.
 *
 * A coach reads his own team's first (`first`), whatever the width, and
 * before the game an empty line score over "The game has not started", so
 * his first look is never a blank page.
 *
 * It stays on show while it is read again, as the game is scored, reopened and
 * ended, and what changes in it eases. The spinner of a first read fades out
 * as the box fades in where it stood. A line score, the words before a game,
 * each table and the key grow in and shrink out. A figure that changes fades
 * in its cell; once many lines do, as on coming back to it after an inning
 * away, the tables cross-fade as one.
 */
export function BoxScore(props: BoxScoreProps): React.ReactElement {
  const { game, box, theme, first } = props
  const styles = getStyles(theme)
  const gap = theme.rem(theme.spaceMdRem)

  // A forfeit decides the game whatever the innings say, so it is said first.
  const official = <OfficialResultLine game={game} theme={theme} />

  // The innings and the runs are a non-member's; each side's lines are not.
  // A non-member who becomes a member keeps the line score, with what stood
  // under it, until the box he may now read has come.
  const wasOutside = useRef(false)
  if (game.nonMemberView) wasOutside.current = true
  else if (box != null) wasOutside.current = false
  const outside = wasOutside.current
  const reading = box == null && !outside

  const notStarted = !outside && first != null && game.linescore == null
  const lineShown = game.linescore != null || notStarted
  const keyShown =
    !outside &&
    box != null &&
    (box.batting.length > 0 || box.pitching.length > 0 || first != null)

  return (
    <CrossFade of={reading ? 'reading' : 'box'}>
      {reading ? (
        <View testID="box-reading" style={styles.centre}>
          <ActivityIndicator color={theme.primaryTextColor} />
        </View>
      ) : (
        <View testID="box-score" style={styles.boxScore}>
          {official}
          <Reveal shown={lineShown} gapAfter={gap} testID="box-line-score">
            <LineScore game={game} theme={theme} empty={notStarted} />
          </Reveal>
          <Reveal still shown={outside} testID="box-members-only">
            {props.membershipAccess ?? (
              <Text accessibilityRole="alert" style={styles.notice}>
                {lstrings.box_score_members_only}
              </Text>
            )}
          </Reveal>
          <Reveal shown={notStarted} gapBefore={gap} testID="box-not-started">
            <Text style={styles.notice}>{lstrings.box_score_not_started}</Text>
          </Reveal>
          <Reveal still shown={!outside && box != null}>
            {box != null && (
              <BoxTables {...props} box={box} keyShown={keyShown} />
            )}
          </Reveal>
        </View>
      )}
    </CrossFade>
  )
}

/** Each side's tables, and the key under them, once the box has been read. */
function BoxTables(
  props: Omit<BoxScoreProps, 'membershipAccess'> & {
    box: BoxScoreData
    keyShown: boolean
  }
): React.ReactElement {
  const { game, box, theme, sideBySide, first, lineups, onOpenPlayer } = props
  const styles = getStyles(theme)
  const many = useManyChanged(useMemo(() => wordsOf(box), [box]))
  // How far each table is scrolled, kept as a cross-fade draws it again.
  const sideways = {
    away: { batting: useRef(0), pitching: useRef(0) },
    home: { batting: useRef(0), pitching: useRef(0) }
  }

  const flags = box.statFlags ?? BASEBALL_STAT_FLAGS
  const sides = [
    { key: 'away', teamId: game.awayTeamId, name: game.awayTeamName },
    { key: 'home', teamId: game.homeTeamId, name: game.homeTeamName }
  ] as const

  // A side's rows: its batters in order, its pitchers, and the runs charged
  // to its fielding team rather than a pitcher.
  const rowsOf = (
    side: (typeof sides)[number]
  ): {
    batting: BattingLine[]
    pitching: PitchingRow[]
    teamLine: TeamLine | undefined
  } => ({
    batting: battingOrder(
      box.batting.filter(row => row.teamId === side.teamId),
      lineups?.[side.key],
      side.teamId
    ),
    pitching: box.pitching.filter(row => row.teamId === side.teamId),
    teamLine: box.teamLines?.find(
      line => line.teamId === side.teamId && line.r > 0
    )
  })
  // Who each side draws a row for, as a key: a row joining or leaving
  // changes its height.
  const arrangement = sides
    .map(side => {
      const { batting, pitching, teamLine } = rowsOf(side)
      return [
        batting.map(row => row.userId).join(','),
        pitching.map(row => row.userId).join(','),
        teamLine == null ? '' : 'team'
      ].join(';')
    })
    .join('|')

  const tables = (side: (typeof sides)[number]): React.ReactElement => {
    const { batting, pitching, teamLine } = rowsOf(side)
    // The division the line counts in, as the server named it beside its
    // average: the Player screen it opens reads the same one. A server older
    // than that names none, and the game's own stands in.
    const countedDivision = (userId: string): string | null => {
      const named = [...batting, ...pitching].find(
        row => row.userId === userId && row.countedDivisionId != null
      )
      return named?.countedDivisionId ?? game.divisionId
    }
    const open =
      onOpenPlayer == null
        ? undefined
        : (userId: string, name: string) => {
            // The division alone, not the side's team as well: the average
            // beside the name is the player's in that division, on whichever
            // of its teams he batted for. A game in no division narrows to
            // the side's team instead.
            const divisionId = countedDivision(userId) ?? undefined
            onOpenPlayer(userId, name, {
              divisionId,
              teamId: divisionId == null ? side.teamId : undefined,
              onTeam: side.teamId
            })
          }
    // Read again as plays arrive (Coach Game's live box), a table gains a
    // row (a relief pitcher, the Team line), or a side its first batter or
    // pitcher: the table eases to its new height, the rows below the new one
    // slide inside it, and what is below the table moves through the layout.
    // Each eases by itself, for a table that slid would cut its own rows.
    const pitched = pitching.length > 0 || teamLine != null
    return (
      <View testID={`box-side-${side.key}`}>
        <Reveal
          resizes
          shown={batting.length > 0}
          testID={`box-batting-${side.key}`}
        >
          <TableRows order={batting.map(row => row.userId).join(',')}>
            {motion => (
              <View style={pitched && styles.aboveTable}>
                <BattingTable
                  name={side.name}
                  rows={batting}
                  flags={flags}
                  theme={theme}
                  motion={motion}
                  sideways={sideways[side.key].batting}
                  onOpenPlayer={open}
                />
              </View>
            )}
          </TableRows>
        </Reveal>
        <Reveal resizes shown={pitched} testID={`box-pitching-${side.key}`}>
          <TableRows
            order={[
              ...pitching.map(row => row.userId),
              teamLine == null ? '' : 'team'
            ].join(',')}
          >
            {motion => (
              <PitchingTable
                name={side.name}
                rows={pitching}
                teamLine={teamLine}
                flags={flags}
                theme={theme}
                motion={motion}
                sideways={sideways[side.key].pitching}
                onOpenPlayer={open}
              />
            )}
          </TableRows>
        </Reveal>
      </View>
    )
  }

  return (
    <ReducedCrossFade
      shows={arrangement}
      style={styles.boxScore}
      testID="box-tables"
    >
      <Reveal resizes>
        <InPlaceFade id={String(many)}>
          {first != null ? (
            <View style={styles.boxSide}>
              {[...sides]
                .sort((a, b) =>
                  a.key === first ? -1 : b.key === first ? 1 : 0
                )
                .map(side => (
                  <View key={side.key}>{tables(side)}</View>
                ))}
            </View>
          ) : sideBySide ? (
            <View style={styles.boxColumns}>
              {sides.map(side => (
                <View key={side.key} style={styles.boxColumn}>
                  {tables(side)}
                </View>
              ))}
            </View>
          ) : (
            // One long column rather than a row of pills. Four tables of nine
            // rows is a scroll, not a decision, and a pill for each is four
            // taps to read what one thumb can.
            <View style={styles.boxSide}>
              {[...sides].reverse().map(side => (
                <View key={side.key}>{tables(side)}</View>
              ))}
            </View>
          )}
        </InPlaceFade>
      </Reveal>
      <Reveal
        shown={props.keyShown}
        gapBefore={theme.rem(theme.spaceMdRem)}
        testID="box-key-reveal"
      >
        <StatsKey
          kind="box"
          flags={flags}
          columns={[
            ...boxBattingColumns(flags).map(column => column.label),
            ...boxPitchingColumns(flags).map(column => column.label),
            'E'
          ]}
        />
      </Reveal>
    </ReducedCrossFade>
  )
}

/** The figures of each line of the tables. */
function wordsOf(box: BoxScoreData): ReadonlyMap<string, string> {
  const words = new Map<string, string>()
  const say = <T extends BattingLine | PitchingRow>(
    table: string,
    rows: readonly T[],
    columns: ReadonlyArray<StatColumn<T>>
  ): void => {
    rows.forEach((row, index) => {
      words.set(
        [table, row.teamId, row.userId ?? index].join(' '),
        columns.map(column => column.value(row)).join(' ')
      )
    })
  }
  say<BattingLine>('batting', box.batting, allBattingColumns)
  say('pitching', box.pitching, allPitchingColumns)
  return words
}

/**
 * A side's batters in the order they first came to the plate, as the server
 * sends them, then, given its batting order as it stands, everyone else in
 * that order: a line the server sent for one who has not batted (a pinch
 * runner who scored), or an empty one. Lines for players out of the order who
 * never batted come last. Without an order, the server's lines stand.
 */
export function battingOrder(
  rows: readonly BattingRow[],
  lineup?: readonly LineupBatter[],
  teamId: string | null = null
): BattingLine[] {
  if (lineup == null) return [...rows]
  const batted = rows.filter(row => row.pa > 0)
  // A withdrawn line names the batter it stands in for, whom the order may
  // still name, with an account (a pool player left in a game under way)
  // or none: in his place the order shows the line, never his name.
  const standIn = new Map(
    rows.flatMap(row =>
      row.standsFor == null ? [] : [[row.standsFor, row] as const]
    )
  )
  const inOrder = (row: BattingRow): boolean =>
    (row.userId != null &&
      lineup.some(batter => batter.userId === row.userId)) ||
    (row.standsFor != null &&
      lineup.some(batter => batter.gumboId === row.standsFor))
  const waiting = lineup.flatMap(batter => {
    const line =
      batter.gumboId == null ? undefined : standIn.get(batter.gumboId)
    // One who batted is already above; one yet to bat waits in his slot.
    if (line != null) return line.pa > 0 ? [] : [line]
    if (batter.userId == null) return [emptyLine(batter, teamId)]
    if (batted.some(row => row.userId === batter.userId)) return []
    return [
      rows.find(row => row.userId === batter.userId) ??
        emptyLine(batter, teamId)
    ]
  })
  return [
    ...batted,
    ...waiting,
    ...rows.filter(row => row.pa === 0 && !inOrder(row))
  ]
}

/** The line of a batter who has not come to the plate: all noughts. */
function emptyLine(batter: LineupBatter, teamId: string | null): BattingLine {
  return {
    userId: batter.userId,
    // Only a line that names somebody opens anything.
    openable: batter.userId != null,
    shortName: batter.shortName,
    teamId,
    countedDivisionId: null,
    g: 0,
    pa: 0,
    ab: 0,
    h: 0,
    singles: 0,
    doubles: 0,
    triples: 0,
    hr: 0,
    bb: 0,
    k: 0,
    r: 0,
    hbp: 0,
    rbi: 0,
    sb: 0,
    cs: 0,
    sf: 0,
    sh: 0,
    hrx: 0,
    kl: null,
    roe: null,
    fc: null,
    pik: null,
    rates: {
      avg: undefined,
      obp: undefined,
      slg: undefined,
      ops: undefined,
      sbPct: undefined
    },
    divisionAvg: null,
    standsFor: null,
    gumboIds: []
  }
}

/**
 * Runs by inning, the way a scoreboard draws them, with the totals at the end.
 *
 * Hits and errors sit beside the runs because that is where fifty years of
 * scoreboards have put them; home runs and hit batters follow, since both are
 * counted from the plays and neither fits in a batting table without crowding
 * the columns that matter.
 *
 * An inning that begins, or is undone, makes it wider and never taller: it
 * cross-fades where it stands, its innings still scrolled where they were.
 */
function LineScore(props: {
  game: GameDetail
  theme: Theme
  /** Without a line score, draw it with no innings and no totals. */
  empty?: boolean
}): React.ReactElement | null {
  const { game, theme, empty = false } = props
  const styles = getStyles(theme)
  const paneWidth = usePaneWidth()
  const sideways = useRef(0)
  const line: ShownLine | null =
    game.linescore ?? (empty ? { away: NO_RUNS, home: NO_RUNS } : null)
  if (line == null) return null

  const byInning = runsByInning(line)
  const innings = byInning.away.length
  const rows: LineScoreRow[] = [
    { key: 'away', name: game.awayTeamName, side: line.away },
    { key: 'home', name: game.homeTeamName, side: line.home }
  ]
  // Runs, hits, errors and home runs. A hit batter belongs in the pitcher's
  // line and the batter's, not up here beside the innings. A non-member is sent
  // the runs alone.
  const counted = !game.nonMemberView
  const columns: Array<StatColumn<LineScoreRow>> = [
    ...Array.from({ length: innings }, (unused, index) => ({
      label: String(index + 1),
      sample: '9',
      value: (row: LineScoreRow) => String(byInning[row.key][index] ?? '–')
    })),
    {
      label: 'R',
      sample: '99',
      strong: true,
      value: row => String(row.side.r ?? '–')
    },
    ...(counted
      ? [
          {
            label: 'H',
            value: (row: LineScoreRow) => String(row.side.h ?? '–')
          },
          {
            label: 'E',
            value: (row: LineScoreRow) => String(row.side.e ?? '–')
          },
          {
            label: 'HR',
            value: (row: LineScoreRow) => String(row.side.hr ?? '–')
          }
        ]
      : [])
  ]

  return (
    // Seven innings and five totals is wider than a phone. The innings scroll
    // sideways under the team names rather than being cut off at the runs
    // column, which is the half somebody opened the box score for.
    <View style={styles.lineScore}>
      <InPlaceFade id={String(innings)}>
        <FrozenNameTable
          heading=""
          rows={rows}
          columns={columns}
          rowKey={row => row.key}
          rowLabel={row => row.name}
          compact
          namesGrow={false}
          nameWidth={LINE_NAME_MIN_REM}
          nameMaxWidth={(LINE_NAME_MAX_SHARE * paneWidth) / theme.rem(1)}
          columnWidth={2}
          eases
          headBackground={theme.cardBackgroundColor}
          nameBackground={theme.cardBackgroundColor}
          sideways={sideways}
          name={row => (
            <TickerText style={styles.cellName}>{row.name}</TickerText>
          )}
        />
      </InPlaceFade>
    </View>
  )
}

/** A side's line in the line score, whose runs are unknown before the game. */
type ShownSide = Pick<LineScoreSide, 'runs' | 'h' | 'e' | 'hr'> & {
  r: number | null
}
const NO_RUNS: ShownSide = { runs: [], r: null, h: null, e: null, hr: null }

/** The most innings a line score places by number; no real game comes near. */
const MOST_INNINGS = 99

type ShownLine = Record<'away' | 'home', ShownSide> & {
  innings?: GameLineInning[]
}

/**
 * Each side's runs inning by inning, first inning first, null where it has
 * none to show. The innings by number place them, so a half with no plays (a
 * game imported in part, or a half ended before anybody batted) keeps its
 * column and shows a dash, as the bottom of a last inning nobody batted in
 * does. A line score stored without its innings, or with innings that cannot
 * place them, has only its runs, in order.
 */
export function runsByInning(
  line: ShownLine
): Record<'away' | 'home', Array<number | null>> {
  const innings = line.innings ?? []
  // Innings numbered past any real game, or not counted from 1, cannot place
  // the runs, so the runs show in their stored order and none is dropped.
  const placeable = innings.every(
    inning =>
      Number.isInteger(inning.num) &&
      inning.num >= 1 &&
      inning.num <= MOST_INNINGS
  )
  if (innings.length === 0 || !placeable) {
    const count = Math.max(line.away.runs.length, line.home.runs.length)
    const of = (side: ShownSide): Array<number | null> =>
      Array.from({ length: count }, (unused, index) => side.runs[index] ?? null)
    return { away: of(line.away), home: of(line.home) }
  }
  const byNum = new Map(innings.map(inning => [inning.num, inning]))
  const count = Math.max(...byNum.keys())
  const of = (which: 'away' | 'home'): Array<number | null> =>
    Array.from(
      { length: count },
      (unused, index) => byNum.get(index + 1)?.[which].runs ?? null
    )
  return { away: of('away'), home: of('home') }
}

/** One side's row of the line score. */
interface LineScoreRow {
  key: 'away' | 'home'
  name: string
  side: ShownSide
}

/**
 * A person's name, frozen beside their figures: the target that opens them.
 *
 * At least 44 points tall and the width of the column, so the thumb that
 * lands near a name lands on it. A line with no one to open is plain text.
 */
function NameCell(props: {
  name: string
  theme: Theme
  onPress?: () => void
}): React.ReactElement {
  const { name, theme, onPress } = props
  const styles = getStyles(theme)
  const text = <TickerText style={styles.cellName}>{name}</TickerText>
  if (onPress == null) return <View style={styles.nameCell}>{text}</View>
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={name}
      onPress={onPress}
      style={({ pressed }) => [
        styles.nameCell,
        pressed && styles.playerRowPressed
      ]}
    >
      {text}
    </Pressable>
  )
}

/** The totals line's name, which is nobody and opens nothing. */
function TotalsCell(props: { theme: Theme }): React.ReactElement {
  const styles = getStyles(props.theme)
  return (
    <View style={styles.nameCell}>
      <Text style={[styles.cellName, styles.cellStrong]} numberOfLines={1}>
        {lstrings.box_score_totals}
      </Text>
    </View>
  )
}

function BattingTable(props: {
  name: string
  rows: BattingLine[]
  flags: StatFlags
  theme: Theme
  motion: RowMotion
  /** How far the table is scrolled (`FrozenNameTable`). */
  sideways: React.RefObject<number>
  onOpenPlayer?: (userId: string, name: string) => void
}): React.ReactElement | null {
  const { name, rows, flags, theme, motion, sideways, onOpenPlayer } = props
  if (rows.length === 0) return null
  const styles = getStyles(theme)
  // The server preserves each side’s first plate-appearance order.
  return (
    <View style={styles.table}>
      <Text style={styles.heading}>
        {lstrings.game_batting} — {name}
      </Text>
      <FrozenNameTable
        heading={lstrings.stats_player}
        rows={rows}
        columns={boxBattingColumns(flags)}
        rowKey={(line, index) => line.userId ?? `made-up-${index}`}
        rowLabel={line => line.shortName ?? ''}
        compact
        nameWidth={PLAYER_NAME_REM}
        eases
        headBackground={theme.backgroundColor}
        nameBackground={theme.backgroundColor}
        motion={motion}
        sideways={sideways}
        total={{
          row: battingTotals(rows),
          label: lstrings.box_score_totals,
          name: <TotalsCell theme={theme} />
        }}
        name={line => {
          const { userId } = line
          const shown = line.shortName ?? ''
          return (
            <NameCell
              name={shown}
              theme={theme}
              onPress={
                onOpenPlayer == null || userId == null || !line.openable
                  ? undefined
                  : () => {
                      onOpenPlayer(userId, shown)
                    }
              }
            />
          )
        }}
      />
    </View>
  )
}

/**
 * A pitching table's row: a pitcher's line, or the side's Team line, whose
 * runs are charged to the team and which has no other figure.
 */
type PitchingTableRow = PitchingRow & { teamLine?: boolean }

/** The Team line as a pitching table draws it: nobody's, opening nothing. */
function teamLineRow(
  line: Pick<TeamLine, 'teamId' | 'r' | 'er'>
): PitchingTableRow {
  return {
    teamLine: true,
    userId: null,
    openable: false,
    shortName: lstrings.box_score_team_line,
    gumboIds: [],
    teamId: line.teamId,
    // Nobody's line: it counts in no division.
    countedDivisionId: null,
    ip: '—',
    g: 0,
    outs: 0,
    bf: 0,
    h: 0,
    hr: 0,
    hbp: 0,
    r: line.r,
    er: line.er,
    bb: 0,
    k: 0,
    gs: null,
    pitches: null,
    lbfp: null,
    strikes: null,
    kl: null,
    lob: null,
    bk: null,
    pik: null,
    cs: null,
    sb: null,
    wp: null,
    ilp: null,
    rates: { era: undefined, whip: undefined, baa: undefined, sbPct: undefined }
  }
}

function PitchingTable(props: {
  name: string
  rows: PitchingRow[]
  /** The side's Team line, drawn after its pitchers. */
  teamLine?: TeamLine
  flags: StatFlags
  theme: Theme
  motion: RowMotion
  /** How far the table is scrolled (`FrozenNameTable`). */
  sideways: React.RefObject<number>
  onOpenPlayer?: (userId: string, name: string) => void
}): React.ReactElement | null {
  const {
    name,
    rows: pitchers,
    teamLine,
    flags,
    theme,
    motion,
    sideways,
    onOpenPlayer
  } = props
  if (pitchers.length === 0 && teamLine == null) return null
  const styles = getStyles(theme)
  const rows: PitchingTableRow[] =
    teamLine == null ? pitchers : [...pitchers, teamLineRow(teamLine)]
  return (
    <View style={styles.table}>
      <Text style={styles.heading}>
        {lstrings.game_pitching} — {name}
      </Text>
      <FrozenNameTable<PitchingTableRow>
        heading={lstrings.stats_player}
        rows={rows}
        columns={boxPitchingColumns(flags)}
        rowKey={(line, index) =>
          line.teamLine === true
            ? 'team-line'
            : (line.userId ?? `withdrawn-${index}`)
        }
        rowLabel={line => line.shortName ?? ''}
        compact
        nameWidth={PLAYER_NAME_REM}
        eases
        headBackground={theme.backgroundColor}
        nameBackground={theme.backgroundColor}
        motion={motion}
        sideways={sideways}
        total={{
          // With no pitcher listed there is nothing to add up but the
          // Team line, and no figure but its own: a dash, as on it.
          row: {
            ...pitchingTotals(pitchers, teamLine),
            teamLine: pitchers.length === 0
          },
          label: lstrings.box_score_totals,
          name: <TotalsCell theme={theme} />
        }}
        name={line => {
          const { userId } = line
          const shown = line.shortName ?? ''
          return (
            <NameCell
              name={shown}
              theme={theme}
              onPress={
                onOpenPlayer == null || userId == null || !line.openable
                  ? undefined
                  : () => {
                      onOpenPlayer(userId, shown)
                    }
              }
            />
          )
        }}
      />
    </View>
  )
}

/** A pitcher's figure, or "—" on the Team line, which has only R and ER. */
const pitcherFigure =
  (value: (row: PitchingRow) => string) =>
  (row: PitchingTableRow): string =>
    row.teamLine === true ? '—' : value(row)

const allPitchingColumns: Array<StatColumn<PitchingTableRow>> = [
  {
    label: lstrings.stats_innings,
    sample: '9.2',
    value: pitcherFigure(row => row.ip)
  },
  { label: 'BF', value: pitcherFigure(row => String(row.bf)) },
  { label: lstrings.stats_hits, value: pitcherFigure(row => String(row.h)) },
  { label: lstrings.stats_runs, value: row => String(row.r) },
  // Earned runs, worked out by replaying the inning the way a scorebook
  // does — the one figure on this line that a play-by-play cannot produce.
  { label: lstrings.stats_earned_runs, value: row => String(row.er) },
  { label: lstrings.stats_walks, value: pitcherFigure(row => String(row.bb)) },
  {
    label: lstrings.stats_strikeouts,
    value: pitcherFigure(row => String(row.k))
  },
  { label: 'HR', value: pitcherFigure(row => String(row.hr)) },
  { label: 'HBP', value: pitcherFigure(row => String(row.hbp)) },
  {
    label: 'ILP',
    value: pitcherFigure(row => (row.ilp == null ? '—' : String(row.ilp)))
  },
  {
    label: '#P',
    value: pitcherFigure(row =>
      row.pitches == null ? '—' : String(row.pitches)
    )
  },
  {
    label: 'LBFP',
    value: pitcherFigure(row => (row.lbfp == null ? '—' : String(row.lbfp)))
  },
  {
    label: 'S',
    value: pitcherFigure(row =>
      row.strikes == null ? '—' : String(row.strikes)
    )
  }
]

/**
 * A box score's pitching columns under the game's flags: no HBP where a hit
 * batter is a ball or a strike, and ILP after it where the infraction is an
 * illegal pitch. A box score has no BK column to swap.
 */
export function boxPitchingColumns(
  flags: StatFlags = BASEBALL_STAT_FLAGS
): Array<StatColumn<PitchingTableRow>> {
  return allPitchingColumns.filter(
    column =>
      (column.label !== 'HBP' || flags.hitBatter) &&
      (column.label !== 'ILP' || flags.illegalPitch)
  )
}

/** A box score's batting columns under the game's flags: HBP only where it is one. */
export function boxBattingColumns(
  flags: StatFlags = BASEBALL_STAT_FLAGS
): Array<StatColumn<BattingLine>> {
  return allBattingColumns.filter(
    column => column.label !== 'HBP' || flags.hitBatter
  )
}

const allBattingColumns: Array<StatColumn<BattingLine>> = [
  { label: lstrings.stats_at_bats, value: row => String(row.ab) },
  { label: lstrings.stats_hits, value: row => String(row.h) },
  { label: lstrings.stats_runs, value: row => String(row.r) },
  { label: lstrings.stats_runs_batted_in, value: row => String(row.rbi) },
  { label: lstrings.stats_walks, value: row => String(row.bb) },
  { label: lstrings.stats_strikeouts, value: row => String(row.k) },
  { label: 'HR', value: row => String(row.hr) },
  { label: 'HBP', value: row => String(row.hbp) },
  {
    // The division's, not the afternoon's: three at-bats say nothing about a
    // hitter, and the number beside a name is read as what kind of hitter
    // they are.
    label: lstrings.stats_average,
    value: row => (row.divisionAvg == null ? '–' : average(row.divisionAvg)),
    sample: '1.000'
  }
]

/** `.667`, in the way a box score writes it: no leading zero. */
export function average(value: number | undefined): string {
  if (value == null) return lstrings.stats_no_average
  return value.toFixed(3).replace(/^0/, '')
}

/** `M:SS`, or `H:MM:SS` once a game runs past the hour. */

/**
 * The box score's styles, named: left to inference, a style sheet this size
 * checked ahead of the rest of the app sends the native type check into an
 * instantiation it gives up on.
 */
type BoxStyles = Record<
  | 'centre'
  | 'heading'
  | 'boxSide'
  | 'aboveTable'
  | 'boxColumns'
  | 'boxColumn'
  | 'lineScore'
  | 'cellStrong'
  | 'boxScore'
  | 'table'
  | 'nameCell'
  | 'playerRowPressed'
  | 'cellName'
  | 'notice',
  ViewStyle & TextStyle
>

const getStyles = cacheStyles((theme: Theme) =>
  StyleSheet.create<BoxStyles>({
    centre: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.backgroundColor,
      padding: theme.rem(1)
    },
    heading: {
      color: theme.primaryTextColor,
      fontFamily: theme.boldTextFont,
      fontSize: theme.rem(1.1),
      paddingHorizontal: theme.rem(0.75),
      paddingTop: theme.rem(0.75)
    },
    boxSide: {
      gap: theme.rem(theme.spaceMdRem)
    },
    aboveTable: {
      paddingBottom: theme.rem(theme.spaceMdRem)
    },
    boxColumns: {
      width: '100%',
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: theme.rem(theme.spaceLgRem)
    },
    boxColumn: {
      flex: 1,
      // Or the wider of the two tables spills over the other.
      overflow: 'hidden',
      // Zero basis in a row measures the width, which is what is wanted here:
      // two even columns, away on the left and home on the right, the same way
      // round as the card above them.
      flexBasis: 0,
      minWidth: 0
    },
    lineScore: {
      borderWidth: 1,
      borderColor: theme.defaultBorderColor,
      borderRadius: theme.rem(theme.radiusRem),
      backgroundColor: theme.cardBackgroundColor,
      overflow: 'hidden',
      paddingVertical: theme.rem(theme.spaceXsRem)
    },
    cellStrong: {
      fontFamily: theme.boldTextFont,
      fontWeight: '700',
      color: theme.primaryTextColor
    },
    boxScore: {
      // No cap: the whole point of a wide window here is two sides at once,
      // and a reading-width cap made for a line of text held both tables to
      // half of one column.
      width: '100%',
      gap: theme.rem(theme.spaceMdRem)
    },
    table: { paddingBottom: theme.rem(0.5) },
    // A person's name, which opens their page: the whole cell is the target.
    nameCell: {
      flex: 1,
      alignSelf: 'stretch',
      minHeight: 44,
      // A taller target than its row, overhanging both sides.
      marginVertical: -5,
      justifyContent: 'center'
    },
    playerRowPressed: {
      backgroundColor: theme.highlightRowActiveBackground
    },
    cellName: {
      color: theme.primaryTextColor,
      fontFamily: theme.regularTextFont,
      fontSize: theme.rem(0.9)
    },
    // A notice the reader has to read, not a hint: the page's own text
    // colour on the page's own background.
    notice: {
      color: theme.primaryTextColor,
      fontFamily: theme.regularTextFont,
      fontSize: theme.rem(1),
      lineHeight: theme.rem(1.4),
      textAlign: 'center'
    }
  })
)
