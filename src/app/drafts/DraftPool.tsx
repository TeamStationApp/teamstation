import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Pressable, ScrollView, Text, View } from 'react-native'
import Animated from 'react-native-reanimated'

import type { DraftPlayerRatings } from '../../common/draftRatings'
import { assessmentReadingText } from '../../common/leagueAssessments'
import type { DraftBoard } from '../../common/leagueDrafts'
import { Button, ListRow } from '../components'
import { ChangingText } from '../components/ChangingText'
import { EasingRow } from '../components/EasingRow'
import {
  Expanding,
  useBulkChanges,
  useKept,
  useReorders
} from '../components/Expanding'
import { useModalMayOpen } from '../components/modalPresence'
import { MotionListCard } from '../components/MotionListCard'
import { DialogStack, PickerDialog } from '../components/PickerDialog'
import {
  type PagePlace,
  RowHeights,
  useRowsNear,
  useWatchedPlace
} from '../components/rowWindow'
import { useColumnSide, useRoomBesideColumn } from '../components/Screen'
import { SegmentedPill } from '../components/SegmentedPill'
import { FadeTogether, StateCrossFade } from '../components/StateCrossFade'
import {
  MOVE_MS,
  REDUCED_MS,
  useHeld,
  useStateMotion
} from '../components/stateMotion'
import { usePaneWidth } from '../components/useBreakpoint'
import { useManyChanged } from '../components/useManyChanged'
import { useTheme } from '../theme/ThemeContext'
import { UmpireCell, UmpireHeading, useUmpireStyles } from '../umpires/shared'
import { ageField, DraftSort, sortedPlayers, sortField } from './DraftSort'

const contributors = (count = 0): string =>
  count + ' ' + (count === 1 ? 'contributor' : 'contributors')

/** The table's columns: the player, their League age, and each rating. */
const NAME_WIDTH = 175
const AGE_WIDTH = 98
const RATING_WIDTH = 120

/**
 * How far the table goes on past the reading column's right side: as far as
 * its columns need, and no farther than the pane's edge less that same side
 * margin. League age counts while it is hidden too, so showing it moves
 * nothing else. What still does not fit scrolls inside the table.
 */
function useTableReach(ratings: number): number {
  const side = useColumnSide()
  const room = useRoomBesideColumn()
  const column = usePaneWidth() - room - side.left - side.right
  const needs = NAME_WIDTH + AGE_WIDTH + ratings * RATING_WIDTH
  return Math.min(room, Math.max(0, needs - column))
}

/**
 * The table's sideways scroller. It alone reads how wide the pane is, so a
 * window or a divider being dragged draws it again and nothing it holds.
 */
function PoolTable({
  ratings,
  children
}: {
  /** How many rating columns it has. */
  ratings: number
  children: React.ReactNode
}): React.ReactElement {
  const reach = useTableReach(ratings)
  return (
    <ScrollView
      horizontal
      testID="draft-pool-table"
      keyboardShouldPersistTaps="handled"
      style={{ marginRight: -reach }}
    >
      {children}
    </ScrollView>
  )
}

/** A pool row's height in rem, until one like it has been laid out. */
const ROW_REM = 4.5

const unrated = (player: DraftPlayerRatings): boolean =>
  Object.values(player.combined).every(cell => cell.value == null)

export function DraftSourceSummary({
  board,
  actions,
  leading
}: {
  board: DraftBoard
  /** Keyed rows that add players, drawn first in the sources' card. */
  actions?: React.ReactNode
  /** Rows drawn above everything, such as a started draft's settings. */
  leading?: React.ReactNode
}): React.ReactElement {
  const s = useUmpireStyles()
  const days = new Map<
    string,
    { name: string; state?: string; count: number }
  >()
  for (const player of board.players) {
    const seen = new Set<string>()
    for (const source of player.sources) {
      if (seen.has(source.assessmentId)) continue
      seen.add(source.assessmentId)
      const day = days.get(source.assessmentId) ?? {
        name: source.assessmentName,
        state: source.state,
        count: 0
      }
      day.count++
      days.set(source.assessmentId, day)
    }
  }
  const playerCount = (count: number): string =>
    count + (count === 1 ? ' player' : ' players')
  const manual = board.players.filter(p => p.sources.length === 0).length
  const totals =
    `${days.size} ${days.size === 1 ? 'assessment' : 'assessments'} · ` +
    `${board.players.length} distinct ` +
    `${board.players.length === 1 ? 'player' : 'players'} · ` +
    `${board.players.filter(unrated).length} unrated`
  return (
    <View style={{ gap: 6 }}>
      {/* An assessment whose last player is taken out collapses its row. */}
      <MotionListCard testID="draft-sources">
        {leading}
        {actions}
        {[...days].map(([id, day]) => (
          // A new count cross-fades its row in place, one row high either way.
          <StateCrossFade
            key={id}
            id={[day.name, day.state, day.count].join(':')}
          >
            <ListRow
              title={day.name}
              subtitle={day.state}
              detail={playerCount(day.count)}
            />
          </StateCrossFade>
        ))}
        <StateCrossFade key="manual" id={String(manual)}>
          <ListRow title="Manual additions" detail={playerCount(manual)} />
        </StateCrossFade>
      </MotionListCard>
      <StateCrossFade id={totals}>
        <Text style={s.hint}>{totals}</Text>
      </StateCrossFade>
    </View>
  )
}

/**
 * A player's ratings, readings and notes, in their open details. A read may
 * change any of them: a line whose words change cross-fades, and a note that
 * comes or goes grows in or collapses, the first with its heading.
 */
function PlayerReadings({
  player,
  metrics
}: {
  player: DraftPlayerRatings
  metrics: DraftBoard['metrics']
}): React.ReactElement {
  const s = useUmpireStyles()
  const heading = [s.text, s.tableHeading]
  const fields = metrics.flatMap(metric => metric.sources)
  const notes = useKept(player.notes, n =>
    JSON.stringify([n.assessmentId, n.sourcePlayerId, n.assessorId])
  )
  const dayOf = (id: string): string =>
    player.sources.find(a => a.assessmentId === id)?.assessmentName ?? ''
  return (
    <>
      {player.sources.length === 0 && (
        <Text style={s.hint}>Manually added · Unrated</Text>
      )}
      {metrics.length > 0 && <Text style={heading}>Combined ratings</Text>}
      {metrics.map(m => {
        const combined = player.combined[m.id]
        const value =
          combined?.value == null ? 'N/A' : Number(combined.value.toFixed(3))
        return (
          <ChangingText
            key={m.id}
            style={s.text}
            text={`${m.name} · ${value} · ${contributors(combined?.contributors)}`}
          />
        )
      })}
      {player.sources.map(source => (
        <View
          key={JSON.stringify([source.assessmentId, source.sourcePlayerId])}
          style={{ gap: 4 }}
        >
          <Text style={heading}>
            {source.assessmentName}
            {source.number == null ? '' : ' · #' + source.number} · Original
            readings
          </Text>
          {source.observations.map(o => (
            <View key={o.assessorId}>
              <ChangingText
                style={s.text}
                text={`${o.author} · ${o.included ? 'Included' : 'Excluded from combined ratings'}`}
              />
              {fields
                .filter(field => field.assessmentId === source.assessmentId)
                .map(({ rating }) => (
                  <ChangingText
                    key={rating.id}
                    style={s.hint}
                    text={`${rating.name} · ${assessmentReadingText(o.scores[rating.id])}`}
                  />
                ))}
            </View>
          ))}
        </View>
      ))}
      <Expanding open={player.notes.length > 0}>
        <Text style={heading}>Shared notes</Text>
      </Expanding>
      {notes.map(({ key, item: n, open, appear }) => (
        <Expanding
          key={key}
          testID="draft-player-note"
          open={open}
          appear={appear}
        >
          <ChangingText
            style={heading}
            text={`${n.author} · ${dayOf(n.assessmentId)}${n.included ? '' : ' · Excluded from combined ratings'}`}
          />
          <ChangingText style={s.text} text={n.text} />
        </Expanding>
      ))}
    </>
  )
}

/** Where the pool's players stand on `board`. */
function standingsOf(board: DraftBoard): {
  /** Those picked in this draft, and the name of the team. */
  picked: ReadonlyMap<string, string | undefined>
  unavailable: ReadonlySet<string>
  standingOf: (userId: string) => string
} {
  const teamNames = new Map(board.teams.map(t => [t.teamId, t.name]))
  const picked = new Map(
    board.picks
      .filter(p => p.undoneAt == null)
      .map(p => [p.playerId, teamNames.get(p.teamId)])
  )
  const unavailable = new Set(board.unavailablePlayerIds)
  const elsewhere = new Map(
    (board.pickedElsewhere ?? []).map(p => [p.userId, p.draft.name])
  )
  return {
    picked,
    unavailable,
    standingOf: userId =>
      picked.has(userId)
        ? 'Picked by ' + picked.get(userId)
        : elsewhere.has(userId)
          ? 'Picked in ' + elsewhere.get(userId)
          : unavailable.has(userId)
            ? 'Unavailable'
            : 'Available'
  }
}

/** Pick confirmation binds the player and version that the person actually selected. */
export function DraftPool({
  board,
  place,
  query,
  onSelect,
  onRemove
}: {
  board: DraftBoard
  /** Where the page stands over the pool. */
  place: PagePlace
  query: string
  onRemove?: (player: DraftPlayerRatings) => void
  onSelect?: (player: DraftPlayerRatings) => void
}): React.ReactElement {
  const s = useUmpireStyles()
  const theme = useTheme()
  const motion = useStateMotion()
  // Show available and Show picked swap their bodies on one clock.
  const swapMs = motion.reducedMotion ? REDUCED_MS : MOVE_MS
  const [showAvailable, setAvailable] = useState(true)
  const [savedSort, setSort] = useState([sortField(ageField)])
  const [showAge, setShowAge] = useState(true)
  // Live source edits can remove ratings while this room is open.
  const currentFields = new Set([
    ageField,
    'name',
    ...board.metrics.map(m => m.id)
  ])
  const currentSort = savedSort.filter(field => currentFields.has(field.id))
  const sort = currentSort.length === 0 ? [sortField(ageField)] : currentSort
  const [detail, setDetail] = useState<string | null>(null)
  /** Who is picked, and why nobody can pick a player, or that somebody can. */
  const { picked, unavailable, standingOf } = useMemo(
    () => standingsOf(board),
    [board]
  )
  // The slide shows only once a player is picked or out; without it, as
  // after the only pick is undone, the pool lists who is available.
  const sliding =
    picked.size > 0 || (unavailable.size > 0 && board.state !== 'setup')
  const available = showAvailable || !sliding
  // And it starts at Show available again when it comes back.
  useEffect(() => {
    if (!sliding) setAvailable(true)
  }, [sliding])
  // The available players and the players already picked, each sorted:
  // the two bodies that Show available and Show picked swap between.
  const words = query.trim()
  const matches = (p: DraftPlayerRatings): boolean =>
    p.name.toLowerCase().includes(words.toLowerCase()) ||
    p.sources.some(a => a.number != null && String(a.number).includes(words))
  const unsorted = board.players.every(p => p.leagueAge == null)
  const availableRows = board.players.filter(
    p =>
      !picked.has(p.userId) &&
      // Out of the draft since it started: listed only when looked for.
      (board.state === 'setup' || words !== '' || !unavailable.has(p.userId)) &&
      matches(p)
  )
  const pickedRows = board.players.filter(
    p => picked.has(p.userId) && matches(p)
  )
  sortedPlayers(availableRows, sort, unsorted)
  sortedPlayers(pickedRows, sort, unsorted)
  // Available, by default, or the players already picked.
  const rows = available ? availableRows : pickedRows
  // An import brings many players at once: the body cross-fades to them.
  const bulk = useBulkChanges(board.players.map(p => p.userId))
  // And a read that moves a player past another, as a new rating does: the
  // rows fade out, change places unseen and fade in, never built again.
  const availableMoves = useReorders(availableRows.map(p => p.userId))
  const pickedMoves = useReorders(pickedRows.map(p => p.userId))
  // So does a read that changes many players at once, as the first one after
  // a while away: their cells change unseen, where each would start a fade of
  // its own.
  const many = useManyChanged(
    useMemo(
      () =>
        new Map(
          board.players.map(p => [
            p.userId,
            JSON.stringify([standingOf(p.userId), ratingsOf(board, p)])
          ])
        ),
      [board, standingOf]
    )
  )
  const availableKey = JSON.stringify([availableMoves, many])
  const pickedKey = JSON.stringify([pickedMoves, many])
  const [heights] = useState(() => new RowHeights(theme.rem(ROW_REM)))
  // The League age column, or a rating's column coming or going with its
  // assessment, cross-fades the heading and the shown body together, as one
  // view each, whatever the pool's size. A sort fades the body and, in
  // headings that stay (a keyboard's focus is on one), their arrows alone;
  // a search fades the body, by the words the filter reads.
  const columnsKey = JSON.stringify([showAge, board.metrics.map(m => m.id)])
  const bodyKey = JSON.stringify([sort, columnsKey, words.toLowerCase(), bulk])
  const arrowOf = (id: string): string =>
    sort[0].id !== id ? '' : sort[0].descending ? ' ↓' : ' ↑'
  const head = (id: string, label: string): React.ReactElement => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={'Sort by ' + label}
      onPress={() => {
        const first =
          sort[0].id === id
            ? { ...sort[0], descending: !sort[0].descending }
            : sortField(id)
        setSort([first, ...sort.filter(f => f.id !== id)].slice(0, 3))
      }}
    >
      <StateCrossFade id={label + arrowOf(id)}>
        <Text style={[s.tableText, s.tableHeading]}>
          {label}
          {arrowOf(id)}
        </Text>
      </StateCrossFade>
    </Pressable>
  )
  const chosen = board.players.find(p => p.userId === detail)
  // Kept drawn while its dialog scales away after it closes.
  const selected = useHeld(chosen)
  // What a button in the details asked for, once the details have gone:
  // iOS drops a modal presented while another is still being dismissed,
  // and the confirmation would never show.
  const [after, setAfter] = useState<(() => void) | null>(null)
  const openDetails = useOpenDetails(setAfter, setDetail)
  const mayOpen = useModalMayOpen()
  useEffect(() => {
    if (after == null || !mayOpen || selected != null) return
    setAfter(null)
    after()
  }, [after, mayOpen, selected])
  /** What `p`'s row draws. */
  const factsOf = (p: DraftPlayerRatings): PoolFacts => ({
    userId: p.userId,
    name: p.name,
    showAge,
    age: showAge ? (p.leagueAge ?? null) : null,
    status: standingOf(p.userId) + (unrated(p) ? ' · Unrated' : ''),
    sources: p.sources
      .map(a => (a.number == null ? a.assessmentName : '#' + a.number))
      .join(' · '),
    ratings: ratingsOf(board, p)
  })
  return (
    <View style={{ gap: 6 }}>
      <DraftSort
        metrics={board.metrics}
        sort={sort}
        onSort={setSort}
        showAge={showAge}
        onToggleAge={() => {
          setShowAge(v => !v)
        }}
        trailing={
          sliding ? (
            <Animated.View
              key="players-shown"
              entering={motion.entering}
              exiting={motion.exiting}
              // At the right of Sort's row, or of its own line on a narrow one.
              style={{ marginLeft: 'auto' }}
            >
              <SegmentedPill
                accessibilityLabel="Players shown"
                fit="content"
                size="button"
                options={[
                  { id: 'available', label: 'Show available' },
                  { id: 'picked', label: 'Show picked' }
                ]}
                selected={available ? 'available' : 'picked'}
                onSelect={id => {
                  setAvailable(id === 'available')
                }}
              />
            </Animated.View>
          ) : undefined
        }
      />
      <PoolTable ratings={board.metrics.length}>
        <View>
          <FadeTogether>
            <StateCrossFade id={columnsKey}>
              <View style={s.tableRow}>
                <UmpireCell compact gray divided width={NAME_WIDTH}>
                  {head('name', 'Player')}
                </UmpireCell>
                {showAge && (
                  <UmpireCell compact gray divided width={AGE_WIDTH}>
                    {head(ageField, 'League age')}
                  </UmpireCell>
                )}
                {board.metrics.map(m => (
                  <UmpireCell
                    key={m.id}
                    compact
                    gray
                    divided
                    width={RATING_WIDTH}
                  >
                    {head(m.id, m.name)}
                  </UmpireCell>
                ))}
              </View>
            </StateCrossFade>
            {/* Show available and Show picked swap; each body keeps its own
                rows, so the toggle collapses none of them. Both ease in and
                out, so the closing one fades before it cuts off a row. */}
            <Expanding
              testID="draft-pool-available"
              open={available}
              ms={swapMs}
              resize
              resizeOn={bodyKey + availableKey}
              gentle
            >
              <StateCrossFade
                id={bodyKey}
                layerTestID={() => 'draft-pool-available-rows'}
              >
                <StateCrossFade
                  id={availableKey}
                  layerTestID={() => 'draft-pool-available-order'}
                  sequential
                >
                  <PoolRows
                    rows={availableRows}
                    scope={availableKey}
                    factsOf={factsOf}
                    place={place}
                    heights={heights}
                    paired={board.state !== 'setup'}
                    onOpen={openDetails}
                  />
                </StateCrossFade>
              </StateCrossFade>
            </Expanding>
            <Expanding
              testID="draft-pool-picked"
              open={!available}
              ms={swapMs}
              resize
              resizeOn={bodyKey + pickedKey}
              gentle
            >
              <StateCrossFade
                id={bodyKey}
                layerTestID={() => 'draft-pool-picked-rows'}
              >
                <StateCrossFade
                  id={pickedKey}
                  layerTestID={() => 'draft-pool-picked-order'}
                  sequential
                >
                  <PoolRows
                    rows={pickedRows}
                    scope={pickedKey}
                    factsOf={factsOf}
                    place={place}
                    heights={heights}
                    paired={board.state !== 'setup'}
                    onOpen={openDetails}
                  />
                </StateCrossFade>
              </StateCrossFade>
            </Expanding>
          </FadeTogether>
        </View>
      </PoolTable>
      {/* Gently, and in the time a row opens in, so as the rows come back it
          does not pull what is below up before they push it down. */}
      <Expanding
        testID="draft-pool-none"
        open={rows.length === 0}
        gentle
        closesAsItOpens
        gap={6}
      >
        <Text style={s.hint}>No matching players.</Text>
      </Expanding>
      {/* Always mounted, closing by `visible`: iOS leaves a modal
          unmounted while up on the screen, invisible over every touch. */}
      <PickerDialog
        visible={chosen != null}
        scrollable={false}
        onClose={() => {
          setDetail(null)
        }}
      >
        {selected != null && (
          <DialogStack shrink>
            <UmpireHeading>{selected.name}</UmpireHeading>
            <ScrollView
              testID="draft-player-readings"
              style={{ flexShrink: 1 }}
              keyboardShouldPersistTaps="handled"
            >
              <PlayerReadings
                key={selected.userId}
                player={selected}
                metrics={board.metrics}
              />
            </ScrollView>
            {onRemove != null && (
              <Button
                kind="text"
                label="Remove from draft pool"
                textColor={theme.dangerColor}
                onPress={() => {
                  setAfter(() => () => {
                    onRemove(selected)
                  })
                  setDetail(null)
                }}
              />
            )}
            {/* Picked, here or in another draft of the season, while this is
                open: the button gives way to who has them. */}
            {onSelect != null && (
              <Expanding testID="draft-player-select" open resize>
                <StateCrossFade id={standingOf(selected.userId)}>
                  {standingOf(selected.userId) === 'Available' ? (
                    <Button
                      label="Select player"
                      onPress={() => {
                        setAfter(() => () => {
                          onSelect(selected)
                        })
                        setDetail(null)
                      }}
                    />
                  ) : (
                    <Text style={[s.hint, { textAlign: 'center' }]}>
                      {standingOf(selected.userId)}
                    </Text>
                  )}
                </StateCrossFade>
              </Expanding>
            )}
            <Button
              label="Done"
              kind="text"
              onPress={() => {
                setDetail(null)
              }}
            />
          </DialogStack>
        )}
      </PickerDialog>
    </View>
  )
}

/**
 * What opens a player's details: the same function on every render, and,
 * made outside `DraftPool`, one that holds none of its boards.
 */
function useOpenDetails(
  setAfter: (after: null) => void,
  setDetail: (userId: string) => void
): (userId: string) => void {
  return useCallback(
    userId => {
      // Another player's details: what the last one's asked for is off.
      setAfter(null)
      setDetail(userId)
    },
    [setAfter, setDetail]
  )
}

/** What each rating's cell of the player's row says. */
const ratingsOf = (
  board: DraftBoard,
  player: DraftPlayerRatings
): PoolFacts['ratings'] =>
  board.metrics.map(m => ({
    id: m.id,
    value: player.combined[m.id]?.value ?? null,
    contributors: player.combined[m.id]?.contributors ?? 0
  }))

/** What a pool row draws, all of it. */
interface PoolFacts {
  userId: string
  name: string
  showAge: boolean
  age: number | null
  /** Who picked them, or whether they are available; and whether unrated. */
  status: string
  /** Their tryout numbers, or the assessments that gave them none. */
  sources: string
  ratings: Array<{ id: string; value: number | null; contributors: number }>
}

/**
 * One body of the pool's rows, each kept in place while it collapses after
 * a pick, an undo or a removal, and grown in when it comes back, as a
 * `MotionListCard` builds its rows; at rest no row animates. Its holder is
 * keyed by the sort, the age column and the query, so a new one keeps no
 * row the query left out.
 *
 * Only the rows near the screen are drawn: a season's draft can hold every
 * player of the season. The rest are blank: one view, as high as
 * they will be, for each run of them.
 */
function PoolRows({
  rows,
  scope,
  factsOf,
  place,
  heights,
  paired,
  onOpen
}: {
  rows: DraftPlayerRatings[]
  /** Changed, the rows fade as one and no cell on its own. */
  scope: string
  factsOf: (player: DraftPlayerRatings) => PoolFacts
  place: PagePlace
  heights: RowHeights
  /** Whether a row that goes does so beside a pick's, once the draft started. */
  paired: boolean
  /** Opens a player's details; the same function on every render. */
  onOpen: (userId: string) => void
}): React.ReactElement {
  const kept = useKept(rows, p => p.userId)
  const { near, scrolled } = useRowsNear(
    rows.map(p => heights.of(p.userId, p.sources.length > 0)),
    heights,
    place.past
  )
  useWatchedPlace(place, scrolled)
  /** How many of `rows` stand above: one that is leaving is not of them. */
  let above = 0
  /** The room of the rows since the last one drawn, which one view keeps. */
  let room = 0
  const drawn: React.ReactNode[] = []
  const keepRoom = (): void => {
    if (room > 0)
      drawn.push(<View key={'room ' + drawn.length} style={{ height: room }} />)
    room = 0
  }
  for (const { key, item, open, appear } of kept) {
    // One leaving from under the last row stands where the next would, which
    // may be just past those drawn: it fades out with what it showed.
    const shows =
      above >= near.from && (open ? above < near.to : above <= near.to)
    if (open) above++
    const lined = item.sources.length > 0
    const height = heights.of(key, lined)
    // One that comes or goes far from the screen still eases, blank, so the
    // page under the reader does not jump by its height.
    if (!shows && open && !appear) {
      room += height
      continue
    }
    keepRoom()
    drawn.push(
      <PoolRow
        key={key}
        userId={key}
        open={open}
        appear={appear}
        drawn={shows ? JSON.stringify(factsOf(item)) : null}
        blank={shows ? 0 : height}
        lined={lined}
        scope={shows ? scope : ''}
        heights={heights}
        // To one that comes or goes alone: a draft that starts would draw
        // every row again for it.
        paired={paired && (appear || !open)}
        onOpen={onOpen}
      />
    )
  }
  keepRoom()
  return <>{drawn}</>
}

/**
 * One pool row in its `EasingRow`, drawn again only when it opens or shuts
 * or what it shows changes: a pick in a 300-player pool redraws the rows it
 * touches, not every row. It is given the text of its own `PoolFacts` and
 * nothing else of the board, so a row not drawn again keeps no old board.
 */
const PoolRow = React.memo(function PoolRow({
  userId,
  open,
  appear,
  drawn,
  blank,
  lined,
  scope,
  heights,
  paired,
  onOpen
}: {
  userId: string
  open: boolean
  appear: boolean
  /**
   * Its `PoolFacts` as text: equal, the row is not drawn again. Null far from
   * the screen, where it is `blank` high and draws nothing.
   */
  drawn: string | null
  blank: number
  /** Whether it names a number or an assessment. */
  lined: boolean
  scope: string
  heights: RowHeights
  /** Whether what takes it away moves something below on a row's clock. */
  paired: boolean
  onOpen: (userId: string) => void
}): React.ReactElement {
  // Taken away, it goes on showing what it last showed.
  const shown = useRef(drawn)
  if (open || shown.current == null) shown.current = drawn
  return (
    // Gently, and beside a pick's row on its clock: a pick made takes this one
    // away as its own opens below, and one undone brings it back.
    <EasingRow
      open={open}
      appear={appear}
      gentle
      closesAsItOpens={paired}
      height={heights.of(userId, lined)}
    >
      {drawn == null || shown.current == null ? (
        <View style={{ height: blank }} />
      ) : (
        <View
          onLayout={event => {
            heights.set(userId, lined, event.nativeEvent.layout.height)
          }}
        >
          <PoolCells drawn={shown.current} scope={scope} onOpen={onOpen} />
        </View>
      )}
    </EasingRow>
  )
})

/** The cells of one pool row, from the text of its `PoolFacts`. */
function PoolCells({
  drawn,
  scope,
  onOpen
}: {
  drawn: string
  scope: string
  onOpen: (userId: string) => void
}): React.ReactElement {
  const s = useUmpireStyles()
  const theme = useTheme()
  const facts = JSON.parse(drawn) as PoolFacts
  return (
    <Pressable
      testID={'draft-pool-row-' + facts.userId}
      accessibilityRole="button"
      accessibilityLabel={
        'Player details for ' +
        facts.name +
        (facts.showAge ? ', League age ' + (facts.age ?? 'unavailable') : '')
      }
      onPress={() => {
        onOpen(facts.userId)
      }}
      style={s.tableRow}
    >
      <UmpireCell compact divided width={NAME_WIDTH}>
        {/* As far from the rules as the one-value cells' words. */}
        <View style={{ paddingVertical: theme.rem(0.5) }}>
          <Text style={s.text}>{facts.name}</Text>
          <ChangingText scope={scope} style={s.tableHint} text={facts.status} />
          <Text style={s.tableHint}>{facts.sources}</Text>
        </View>
      </UmpireCell>
      {facts.showAge && (
        <UmpireCell compact divided width={AGE_WIDTH}>
          <Text testID={'draft-age-' + facts.userId} style={s.text}>
            {facts.age ?? ''}
          </Text>
        </UmpireCell>
      )}
      {facts.ratings.map(rating => (
        <UmpireCell compact divided key={rating.id} width={RATING_WIDTH}>
          <ChangingText
            scope={scope}
            style={s.text}
            text={
              rating.value == null
                ? 'N/A'
                : String(Number(rating.value.toFixed(3)))
            }
          />
          <ChangingText
            scope={scope}
            style={s.tableHint}
            text={contributors(rating.contributors)}
          />
        </UmpireCell>
      ))}
    </Pressable>
  )
}
