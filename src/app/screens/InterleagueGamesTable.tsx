import React, { useEffect, useMemo, useReducer, useRef, useState } from 'react'
import {
  Platform,
  type StyleProp,
  Text,
  type TextInput,
  View,
  type ViewStyle
} from 'react-native'

import {
  type AskingDivision,
  autoCalculate,
  type BalanceMessage,
  balanceMessage
} from '../../common/autoScheduler/groups'
import {
  type CrossGroup,
  INTERLEAGUE_GAMES,
  MAX_GAMES,
  type SetupDivision
} from '../../common/divisionScheduling'
import { BluePillButton } from '../components/BluePillButton'
import { GroupEmblem } from '../components/GroupEmblem'
import { InPlaceFade } from '../components/InPlaceFade'
import { MovedReveal } from '../components/MovedReveal'
import { Reveal, useLeaving } from '../components/Reveal'
import {
  SPREADSHEET_ROW_REM,
  SpreadsheetCell,
  type SpreadsheetColumn,
  type SpreadsheetHandle,
  SpreadsheetTable
} from '../components/SpreadsheetTable'
import { useTextRem } from '../components/useTextRem'
import { WarningLines } from '../components/WarningLines'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'

/** A league of the run, a row of the table. */
export interface InterleagueLeague {
  id: string
  name: string
  imageUrl: string | null
  /** The divisions it can schedule; undefined until they are read. */
  divisions: readonly SetupDivision[] | undefined
  /** Whether that read failed. */
  failed: boolean
}

/** A division of a group, under its league. */
interface GroupedDivision extends AskingDivision {
  leagueId: string
  /** Its own name, without its league's. */
  ownName: string
}

/** A division group, three columns of the table. */
export interface InterleagueGroup {
  id: string
  name: string
  tint: string
  divisionIds: readonly string[]
  /** Those of its divisions that are read. */
  divisions: readonly GroupedDivision[]
  /** Whether that is every one of them: until then nothing here is typed. */
  ready: boolean
}

/**
 * The run's groups with what is known of each one's divisions, in the leagues'
 * order. `typed` is the games of those whose new number is still being saved.
 */
export function interleagueGroups(
  groups: readonly CrossGroup[],
  leagues: readonly InterleagueLeague[],
  typed: Readonly<Record<string, number>> = {}
): InterleagueGroup[] {
  return groups.map(({ id, name, tint, divisionIds, interleagueGames }) => {
    const divisions = leagues.flatMap(league =>
      (league.divisions ?? [])
        .filter(division => divisionIds.includes(division.id))
        .map((division): GroupedDivision => ({
          id: division.id,
          leagueId: league.id,
          name: `${league.name} ${division.name}`,
          ownName: division.name,
          teams: division.participants,
          games: typed[division.id] ?? division.settings.regularGames,
          interleague: interleagueGames[division.id]
        }))
    )
    return {
      id,
      name,
      tint,
      divisionIds,
      divisions,
      ready: divisions.length === divisionIds.length
    }
  })
}

/** A group's divisions in its own order, the one the engine reads them in. */
const inGroupOrder = ({
  divisionIds,
  divisions
}: InterleagueGroup): GroupedDivision[] =>
  divisionIds.flatMap(
    id => divisions.find(division => division.id === id) ?? []
  )

/** How many divisions high each league's row is, in the leagues' order. */
export function leagueLines(
  leagues: readonly InterleagueLeague[],
  groups: readonly InterleagueGroup[]
): number[] {
  return leagues.map(({ id }) =>
    Math.max(
      1,
      ...groups.map(
        ({ divisions }) =>
          divisions.filter(division => division.leagueId === id).length
      )
    )
  )
}

/** What Auto-calculate would set in the group a cell was just left in. */
interface AutoCalculation {
  groupId: string
  /** Each other division's number, by its id. */
  numbers: Record<string, number>
  /** The same in words: "Eastside Majors 6 · Northside Majors 8". */
  words: string
}

/** What stands under the table's leagues. */
export interface InterleagueView {
  auto?: AutoCalculation
  messages: ReadonlyArray<BalanceMessage & { groupId: string }>
}

/**
 * What the table's groups say, and the button of the group whose
 * # Interleague cell was left last. A browser takes a cell's number as a
 * pointer goes down, and gives the click as it comes up: what came in between
 * would move the thing being pressed. So while one is down `view` answers what
 * stood before, and it is drawn again once the click has been heard.
 */
export function useInterleagueView(): {
  view: (groups: readonly InterleagueGroup[]) => InterleagueView
  /** A # Interleague cell was left. */
  leave: (groupId: string, divisionId: string) => void
  /** A cell was opened, or the button pressed. */
  forget: () => void
} {
  const [, draw] = useReducer((count: number) => count + 1, 0)
  const left = useRef<
    { groupId: string; divisionId: string; among: string } | undefined
  >(undefined)
  const listed = useRef<readonly InterleagueGroup[]>([])
  const shown = useRef<InterleagueView>({ messages: [] })
  const press = useRef({ down: false, held: false })
  useEffect(() => {
    if (Platform.OS !== 'web') return
    let timer: ReturnType<typeof setTimeout> | undefined
    const goesDown = (): void => {
      clearTimeout(timer)
      press.current.down = true
    }
    const ends = (): void => {
      clearTimeout(timer)
      // Its click comes before the next task.
      timer = setTimeout(() => {
        const { held } = press.current
        press.current = { down: false, held: false }
        if (held) draw()
      }, 0)
    }
    window.addEventListener('pointerdown', goesDown, true)
    window.addEventListener('pointerup', ends, true)
    window.addEventListener('pointercancel', ends, true)
    // A menu opened by a press may take its `pointerup`.
    window.addEventListener('contextmenu', ends, true)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('pointerdown', goesDown, true)
      window.removeEventListener('pointerup', ends, true)
      window.removeEventListener('pointercancel', ends, true)
      window.removeEventListener('contextmenu', ends, true)
    }
  }, [])
  const view = (groups: readonly InterleagueGroup[]): InterleagueView => {
    listed.current = groups
    const group = groups.find(({ id }) => id === left.current?.groupId)
    if (group?.ready !== true || amongOf(group) !== left.current?.among)
      left.current = undefined
    const live: InterleagueView = {
      auto:
        group == null || left.current == null
          ? undefined
          : autoCalculation(group, left.current.divisionId),
      messages: groups.flatMap(each => {
        const message = each.ready
          ? balanceMessage(inGroupOrder(each))
          : undefined
        return message == null ? [] : [{ ...message, groupId: each.id }]
      })
    }
    if (!press.current.down) shown.current = live
    else if (JSON.stringify(live) !== JSON.stringify(shown.current))
      press.current.held = true
    return shown.current
  }
  const [steps] = useState(() => {
    /** Once for a whole press, as it ends: `view` answers as before until then. */
    const redraw = (): void => {
      if (press.current.down) press.current.held = true
      else draw()
    }
    return {
      leave: (groupId: string, divisionId: string) => {
        const group = listed.current.find(({ id }) => id === groupId)
        if (group == null) return
        left.current = { groupId, divisionId, among: amongOf(group) }
        redraw()
      },
      forget: () => {
        if (left.current == null) return
        left.current = undefined
        redraw()
      }
    }
  })
  return { view, ...steps }
}

const amongOf = ({ divisionIds }: InterleagueGroup): string =>
  divisionIds.join(' ')

/** None where it would change no number. */
function autoCalculation(
  { id, divisions }: InterleagueGroup,
  divisionId: string
): AutoCalculation | undefined {
  const numbers = autoCalculate(divisions, divisionId)
  const others = divisions.filter(division => division.id in numbers)
  if (others.every(each => each.interleague === numbers[each.id]))
    return undefined
  return {
    groupId: id,
    numbers,
    words: others.map(each => `${each.name} ${numbers[each.id]}`).join(' · ')
  }
}

/** The columns under each group. */
const KINDS = [
  { kind: 'teams', title: '# Teams', widthRem: 6.5 },
  { kind: 'games', title: '# Games', widthRem: 5.5 },
  { kind: 'interleague', title: '# Interleague', widthRem: 7 }
] as const
type Kind = (typeof KINDS)[number]['kind']
type NumberKind = Exclude<Kind, 'teams'>

/** What each number takes, its column's title, and its name read out. */
const NUMBERS = {
  games: { title: '# Games', min: 0, max: MAX_GAMES, spoken: 'games' },
  interleague: {
    title: '# Interleague',
    ...INTERLEAGUE_GAMES,
    spoken: 'interleague games'
  }
}

/** A division's line of a cell. */
interface CellLine {
  id: string
  /** As a screen reader says it: "Westside Majors". */
  name: string
  ownName: string
  value: number
}

/** What a league's cells of a group hold. */
type CellState =
  | 'typed'
  /** Shown, and not typed until the group's other leagues are read. */
  | 'fixed'
  | 'unread'
  | 'failed'
  /** The league has no division in the group. */
  | 'none'

/** What the cells ask of their table, the same for its whole life. */
interface CellSteps {
  open: (divisionId: string, kind: NumberKind) => void
  /** Takes the text and closes the cell, or says why it can't. */
  commit: (
    divisionId: string,
    kind: NumberKind,
    text: string
  ) => string | undefined
  cancel: (divisionId: string, kind: NumberKind) => void
}

const cellId = (divisionId: string, kind: NumberKind): string =>
  `${divisionId}-${kind}`

/**
 * One of a league's three cells under a group, a line for each division it has
 * there. Memoized, its lines as JSON: a cell that opens draws itself and the
 * one that closes.
 */
const LeagueCell = React.memo(function LeagueCell({
  kind,
  widthRem,
  state,
  place,
  lines: linesJson,
  open,
  steps
}: {
  kind: Kind
  widthRem: number
  state: CellState
  /** The league and the group: "Westside, Majors". */
  place: string
  lines: string
  /** The open cell in it, if any. */
  open: string | undefined
  steps: CellSteps
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const textRem = useTextRem()
  const lines = JSON.parse(linesJson) as CellLine[]
  const width = textRem(widthRem)
  const height = textRem(SPREADSHEET_ROW_REM)
  const said = {
    none: 'no division',
    unread: 'not read yet',
    failed: 'not read'
  }
  return (
    <InPlaceFade id={[state, ...lines.map(({ id }) => id)].join(' ')}>
      {state !== 'typed' && state !== 'fixed' ? (
        <View
          accessible
          accessibilityLabel={`${place}: ${said[state]}`}
          style={[styles.line, { width, height: height - 1 }]}
        >
          {state === 'none' && <Text style={styles.dash}>–</Text>}
          {state === 'failed' && kind === 'teams' && (
            <Text style={styles.division}>Not read</Text>
          )}
        </View>
      ) : (
        lines.map(({ id, name, ownName, value }, index) => {
          // The row's rule is in the last line it has room for.
          const box = {
            width,
            height: index === lines.length - 1 ? height - 1 : height
          }
          return kind === 'teams' ? (
            <View
              key={id}
              accessible
              accessibilityLabel={`${name}, teams: ${value}`}
              style={[styles.line, box]}
            >
              <Text numberOfLines={2} style={styles.division}>
                {ownName}
              </Text>
              <InPlaceFade id={String(value)}>
                <Text style={styles.value}>{value}</Text>
              </InPlaceFade>
            </View>
          ) : (
            <SpreadsheetCell
              key={id}
              testID={`interleague-cell-${cellId(id, kind)}`}
              label={`${name}, ${NUMBERS[kind].spoken}`}
              text={String(value)}
              {...box}
              leaves
              disabled={state === 'fixed'}
              open={open === cellId(id, kind)}
              // An iPhone's number pad has no Return.
              keyboardType={
                Platform.OS === 'ios' ? 'numbers-and-punctuation' : 'number-pad'
              }
              accepts={typed => /^\d{0,3}$/.test(typed)}
              onOpen={() => {
                steps.open(id, kind)
              }}
              onCommit={text => steps.commit(id, kind, text)}
              onCancel={() => {
                steps.cancel(id, kind)
              }}
            />
          )
        })
      )}
    </InPlaceFade>
  )
})

// No space: `useReorderedRows` parts the ids of an order by them.
const columnOf = (groupId: string, kind: Kind): string => `${groupId}:${kind}`

/**
 * The run's division groups, three columns each, by its leagues, a row each:
 * how many teams a division has, and how many games and interleague games each
 * of them plays, typed in place. Leaving a # Interleague cell brings a button
 * under its group's columns that gives the group's other divisions an equal
 * share. Under the table, a group whose numbers don't work out says so, in the
 * yellow card or as a quiet note.
 */
export function InterleagueGamesTable({
  heading,
  leagues,
  groups,
  view,
  emptyNote,
  gap,
  columnStyle,
  tableStyle,
  onGames,
  onInterleague,
  onLeave,
  onForget,
  scrollToKeyboard,
  handle
}: {
  heading: React.ReactNode
  leagues: readonly InterleagueLeague[]
  groups: readonly InterleagueGroup[]
  view: InterleagueView
  /** What stands in the table's place without a group. */
  emptyNote: string
  /** The gap the page leaves before each part. */
  gap: number
  /** The column the page's words keep to. */
  columnStyle: StyleProp<ViewStyle>
  /** What holds the table, which may grow past that column. */
  tableStyle: StyleProp<ViewStyle>
  onGames: (divisionId: string, games: number) => void
  /** New numbers of a group's divisions, by their ids. */
  onInterleague: (groupId: string, numbers: Record<string, number>) => void
  /** A # Interleague cell was left. */
  onLeave: (groupId: string, divisionId: string) => void
  /** A cell was opened, or the button pressed. */
  onForget: () => void
  scrollToKeyboard?: (
    input: React.ComponentRef<typeof TextInput>,
    gap: number
  ) => void
  handle?: React.Ref<SpreadsheetHandle>
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const textRem = useTextRem()
  // The table goes whole with its last group, drawn as it was.
  const kept = useRef({ groups, leagues })
  if (groups.length > 0) kept.current = { groups, leagues }
  const drawn = kept.current
  // The same rows and columns between renders are the same lists.
  const named = JSON.stringify(
    drawn.groups.map(({ id, name, tint }) => ({ id, title: name, tint }))
  )
  const columns = useMemo(
    () =>
      (
        JSON.parse(named) as Array<{ id: string; title: string; tint: string }>
      ).flatMap(band =>
        KINDS.map(({ kind, title, widthRem }): SpreadsheetColumn => ({
          id: columnOf(band.id, kind),
          title,
          spoken: `${band.title} ${title}`,
          widthRem,
          band
        }))
      ),
    [named]
  )
  const lines = leagueLines(drawn.leagues, drawn.groups)
  const listed = JSON.stringify(
    drawn.leagues.map(({ id, name, imageUrl }, index) => ({
      id,
      name,
      imageUrl,
      lines: lines[index]
    }))
  )
  const rows = useMemo(
    () =>
      JSON.parse(listed) as Array<{
        id: string
        name: string
        imageUrl: string | null
        lines: number
      }>,
    [listed]
  )
  const [open, setOpen] = useState<string>()
  // Each cell calls the latest of these through steps kept for the table's
  // life, so that a change draws only the cells it changes.
  const latest = useRef({ groups, onGames, onInterleague, onLeave, onForget })
  latest.current = { groups, onGames, onInterleague, onLeave, onForget }
  const [steps] = useState<CellSteps>(() => {
    const groupOf = (divisionId: string): InterleagueGroup | undefined =>
      latest.current.groups.find(({ divisionIds }) =>
        divisionIds.includes(divisionId)
      )
    const close = (divisionId: string, kind: NumberKind): void => {
      setOpen(now => (now === cellId(divisionId, kind) ? undefined : now))
      const group = groupOf(divisionId)
      if (kind === 'interleague' && group != null)
        latest.current.onLeave(group.id, divisionId)
    }
    return {
      open: (divisionId, kind) => {
        setOpen(cellId(divisionId, kind))
        latest.current.onForget()
      },
      commit: (divisionId, kind, text) => {
        const { title, min, max } = NUMBERS[kind]
        const next = Number(text)
        if (text === '' || next < min || next > max)
          return `${title}: choose ${min} to ${max}.`
        const group = groupOf(divisionId)
        const was = group?.divisions.find(({ id }) => id === divisionId)
        if (group != null && was != null && was[kind] !== next) {
          if (kind === 'games') latest.current.onGames(divisionId, next)
          else latest.current.onInterleague(group.id, { [divisionId]: next })
        }
        close(divisionId, kind)
        return undefined
      },
      cancel: close
    }
  })
  /** Each cell as last drawn, by its row and column. */
  const lastDrawn = useRef(new Map<string, React.ReactElement>())
  const auto = groups.length === 0 ? undefined : view.auto
  const autoGroup = groups.find(({ id }) => id === auto?.groupId)
  return (
    <View>
      <View style={[columnStyle, { gap }]}>
        {heading}
        <MovedReveal shown={groups.length === 0} gapBefore={gap}>
          <Text style={styles.note}>{emptyNote}</Text>
        </MovedReveal>
      </View>
      <Part gap={gap} style={tableStyle}>
        {/* The table takes the page's move by itself. */}
        <Reveal shown={groups.length > 0} gapBefore={gap}>
          <SpreadsheetTable
            testID="interleague-table"
            handle={handle}
            nameTitle="League"
            rows={rows}
            columns={columns}
            view={[
              ...columns.map(({ id }) => id),
              ...rows.map(row => `${row.id}:${row.lines}`)
            ].join(' ')}
            eases
            rowHeight={row => row.lines * textRem(SPREADSHEET_ROW_REM)}
            picture={row => (
              <GroupEmblem
                kind="league"
                id={row.id}
                name={row.name}
                uri={row.imageUrl}
                size={1.5}
              />
            )}
            scrollToKeyboard={scrollToKeyboard}
            cell={(row, column) => {
              const group = drawn.groups.find(
                ({ id }) => id === column.band?.id
              )
              const league = drawn.leagues.find(({ id }) => id === row.id)
              // A column or a row on its way out keeps what it last drew.
              const key = `${row.id} ${column.id}`
              if (group == null || league == null)
                return lastDrawn.current.get(key)
              const { kind, widthRem } = KINDS.find(
                each => columnOf(group.id, each.kind) === column.id
              )!
              const own = group.divisions
                .filter(({ leagueId }) => leagueId === row.id)
                .map((division): CellLine => ({
                  id: division.id,
                  name: division.name,
                  ownName: division.ownName,
                  value: division[kind]
                }))
              const drawnCell = (
                <LeagueCell
                  kind={kind}
                  widthRem={widthRem}
                  state={cellState(group, league, own.length)}
                  place={`${league.name}, ${group.name}`}
                  lines={JSON.stringify(own)}
                  open={
                    own.some(({ id }) => open?.startsWith(`${id}-`) === true)
                      ? open
                      : undefined
                  }
                  steps={steps}
                />
              )
              lastDrawn.current.set(key, drawnCell)
              return drawnCell
            }}
            foot={
              auto == null || autoGroup == null
                ? undefined
                : {
                    bandId: auto.groupId,
                    size: auto.words,
                    content: (
                      <View style={styles.auto}>
                        <BluePillButton
                          compact
                          label="Auto-calculate interleague games"
                          accessibilityLabel={`Auto-calculate interleague games, ${autoGroup.name}`}
                          style={styles.pill}
                          onPress={() => {
                            onInterleague(auto.groupId, auto.numbers)
                            onForget()
                          }}
                        />
                        <InPlaceFade id={auto.words}>
                          <AutoNumbers words={auto.words} />
                        </InPlaceFade>
                      </View>
                    )
                  }
            }
          />
        </Reveal>
      </Part>
      <Part gap={gap} style={columnStyle}>
        <WarningLines
          testID="interleague-warnings"
          gap={gap}
          lines={view.messages
            .filter(({ warning }) => warning)
            .map(({ groupId, text }) => ({ key: `${groupId}:${text}`, text }))}
        />
        <BalanceNotes
          gap={gap}
          notes={view.messages.filter(({ warning }) => !warning)}
        />
      </Part>
    </View>
  )
}

/** What the button gives, in the colours of the card it is drawn in. */
function AutoNumbers({ words }: { words: string }): React.ReactElement {
  return (
    <Text testID="interleague-auto-numbers" style={getStyles(useTheme()).note}>
      {words}
    </Text>
  )
}

/**
 * A part of the step that brings its own gap (`gapBefore`): what it may hold
 * follows a view of no height, so that it leaves no space without it.
 */
function Part({
  gap,
  style,
  children
}: {
  gap: number
  style: StyleProp<ViewStyle>
  children: React.ReactNode
}): React.ReactElement {
  return (
    <View style={[style, { gap }]}>
      <View />
      {children}
    </View>
  )
}

function cellState(
  { ready }: InterleagueGroup,
  { divisions, failed }: InterleagueLeague,
  own: number
): CellState {
  if (own > 0) return ready ? 'typed' : 'fixed'
  // A group that is all read has no division in a league that is not.
  if (ready || divisions != null) return 'none'
  return failed ? 'failed' : 'unread'
}

interface GroupNote {
  groupId: string
  text: string
}
const noteKey = ({ groupId }: GroupNote): string => groupId

/** The groups some of whose teams play a game less, a quiet line each. */
function BalanceNotes({
  notes,
  gap
}: {
  notes: readonly GroupNote[]
  gap: number
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const said = JSON.stringify(
    notes.map(({ groupId, text }) => ({ groupId, text }))
  )
  const steady = useMemo(() => JSON.parse(said) as GroupNote[], [said])
  const { entries, gone } = useLeaving(steady, noteKey)
  return (
    <>
      {entries.map(({ key, item, shown, fresh }) => (
        <MovedReveal
          key={key}
          testID="interleague-notes"
          shown={shown}
          appear={fresh}
          resizes
          size={item.text}
          gapBefore={gap}
          onGone={() => {
            gone(key)
          }}
        >
          <InPlaceFade id={item.text}>
            <Text style={styles.note}>{item.text}</Text>
          </InPlaceFade>
        </MovedReveal>
      ))}
    </>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  note: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.secondaryTextColor
  },
  // As a `SpreadsheetCell` stands in its box.
  line: {
    justifyContent: 'center' as const,
    paddingHorizontal: theme.rem(0.375)
  },
  division: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.75),
    color: theme.secondaryTextColor
  },
  value: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.primaryTextColor
  },
  dash: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.tertiaryTextColor
  },
  auto: { gap: theme.rem(0.25) },
  pill: { alignSelf: 'flex-start' as const }
}))
