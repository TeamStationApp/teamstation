import React, {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import {
  ActivityIndicator,
  Platform,
  Pressable,
  Text,
  View
} from 'react-native'
import Animated, {
  ReduceMotion,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { ButtonIcon } from '../components/ButtonIcon'
import { CrossFade } from '../components/CrossFade'
import { EASE_OUT, FADE_IN } from '../components/presenceMotion'
import { Reveal } from '../components/Reveal'
import { useMotionPreference } from '../components/useMotionPreference'
import { lstrings } from '../locales/strings'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import {
  cellsOf,
  type ChangeCell,
  type ChangeTable,
  changeTableHtml,
  changeTables,
  type ChatWordsOf,
  columnsOf,
  columnWeights,
  outcomeOf,
  showsStatus
} from './changeTable'
import { useChatWords } from './chatCards'
import { HoldToConfirm } from './HoldToConfirm'
import { RichViewer } from './RichViewer'
import type { ChatWords } from './tessChats'
import { useTessOverlay } from './TessOverlay'
import type { TessChange } from './tessTypes'
import { TurningChevron, useTurn } from './TurningChevron'
import { WayBubble } from './WayBubble'

const MONOSPACE = Platform.OS === 'ios' ? 'ui-monospace' : 'monospace'

/**
 * The changes one turn of Tess's proposed, under her last reply of it: a
 * table in plain words for each run of changes that give the same details
 * (`changeTables`), each change a row, and one Confirm held for all those
 * still waiting. What the server will run, from the rows it stored rather
 * than her words, is folded under "Request details": each change's method,
 * path and body. Once any change has ended the tables gain a Status column
 * (Done, Failed, Expired, or Check for one the server lost track of, with a
 * note to check whether it happened). Confirm takes no hold while Tess is
 * answering. On a wide screen, Expand, beside Confirm, opens the tables over
 * the pane beside the chat.
 *
 * A change to a chat shows its message whole, with the chat's title, both
 * read by this device (`useChatWords`). Until every one still waiting does,
 * nothing is confirmed, and where one cannot the card says why. Its request
 * never holds the words, and neither does that of a change whose body was
 * not kept.
 *
 * One that is the first scoring write on a game whose team is TBD says, as
 * the server tells it (`openSides`), what that settles for good.
 *
 * What comes or goes on a card already drawn moves what is around it: the
 * Status column widens and narrows and the others give way (`LiveTable`), and
 * the rest grows in and shrinks away.
 */
export function ChangeBatch({
  changes,
  retryAt,
  onConfirmAll,
  onNavigate,
  holdDisabled = false
}: {
  changes: TessChange[]
  retryAt?: ReadonlyMap<string, number>
  /** Runs these changes, the batch's still pending, in order. */
  onConfirmAll: (changeIds: string[]) => void
  /** Goes to an app path: Chat devices, for a device that reads no chats. */
  onNavigate: (path: string) => void
  /** Tess is answering: nothing is confirmed until she has. */
  holdDisabled?: boolean
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const overlay = useTessOverlay()
  const [requestsOpen, setRequestsOpen] = useState(false)
  const requestsTurn = useTurn(requestsOpen)
  const expand = useRef<React.ComponentRef<typeof View>>(null)
  const [expanded, setExpanded] = useState(false)
  const [, tick] = useState(0)
  const now = Date.now()
  const waitSeconds = (id: string): number =>
    Math.max(0, Math.ceil(((retryAt?.get(id) ?? 0) - now) / 1000))
  const pending = changes.filter(change => change.status === 'pending')
  const ready = pending.filter(change => waitSeconds(change.id) === 0)
  const waiting = ready.length < pending.length
  useEffect(() => {
    if (!waiting) return
    const timer = setInterval(() => {
      tick(n => n + 1)
    }, 1000)
    return () => {
      clearInterval(timer)
    }
  }, [waiting])
  const withStatus = waiting || showsStatus(changes)
  const running = changes.some(change => change.status === 'running')
  const unknown = changes.some(change => change.status === 'unknown')
  const holding = pending.length > 0 || running
  const words = useChatWords(changes)
  const chats = pending
    .filter(change => change.chat != null)
    .map(change => words(change).state)
  const unlinked = chats.includes('unlinked')
  const unshown = !unlinked && chats.includes('missing')
  const openSides = Math.max(0, ...pending.map(change => change.openSides ?? 0))
  const gap = theme.rem(theme.spaceSmRem)
  const tables = changeTables(changes)
  return (
    <View testID="Tess changes" style={styles.card}>
      {tables.map(table => (
        <TableOfChanges
          key={table.changes[0].id}
          table={table}
          words={words}
          withStatus={withStatus}
          waitSeconds={waitSeconds}
          // A heading for each table, and a row for each change.
          few={tables.length + changes.length <= SLIDING_ROWS}
        />
      ))}
      <Reveal
        testID="Tess chat unlinked"
        shown={unlinked}
        gapBefore={gap}
        style={styles.unlinked}
      >
        <Text style={styles.note}>{lstrings.tess_change_unlinked}</Text>
        <WayBubble
          label={lstrings.tess_change_chat_devices}
          path="/chat/devices"
          onNavigate={onNavigate}
        />
      </Reveal>
      <Reveal testID="Tess chat unshown" shown={unshown} gapBefore={gap}>
        <Text style={styles.note}>{lstrings.tess_change_unshown}</Text>
      </Reveal>
      <Reveal
        testID="Tess change open side"
        shown={openSides > 0}
        gapBefore={gap}
      >
        <Text style={styles.note}>
          {openSides > 1
            ? lstrings.tess_change_open_sides
            : lstrings.tess_change_open_side}
        </Text>
      </Reveal>
      <Reveal testID="Tess change unknown" shown={unknown} gapBefore={gap}>
        <Text style={styles.note}>{lstrings.tess_change_unknown}</Text>
      </Reveal>
      <View style={styles.requests}>
        <Pressable
          accessibilityRole="button"
          aria-expanded={requestsOpen}
          onPress={() => {
            setRequestsOpen(open => !open)
          }}
          style={styles.requestsToggle}
        >
          <TurningChevron open={requestsOpen} turn={requestsTurn} />
          <Text style={styles.requestsLabel}>
            {lstrings.tess_change_requests}
          </Text>
        </Pressable>
        <Reveal testID="Tess change requests" shown={requestsOpen}>
          {/* Written out only while it is open: a body may be long. */}
          {requestsOpen &&
            changes.map(change => (
              <View key={change.id} style={styles.request}>
                <Text
                  selectable
                  testID="Tess change request"
                  style={styles.method}
                >
                  {`${change.method} ${change.path}`}
                </Text>
                {(change.body != null || change.notKept === true) && (
                  <Text
                    selectable
                    testID="Tess change body"
                    style={styles.json}
                  >
                    {change.notKept === true
                      ? lstrings.tess_change_not_kept
                      : JSON.stringify(change.body, null, 2)}
                  </Text>
                )}
              </View>
            ))}
        </Reveal>
      </View>
      <Reveal
        testID="Tess change footer"
        shown={holding || overlay != null}
        gapBefore={gap}
      >
        <View style={styles.footer}>
          {/* Beside Expand, which stays, Confirm goes where it stands. */}
          <Reveal still shown={holding}>
            <HoldToConfirm
              busy={ready.length === 0 && running}
              running={running}
              disabled={
                holdDisabled ||
                ready.length === 0 ||
                chats.some(state => state !== 'shown')
              }
              onConfirm={() => {
                onConfirmAll(ready.map(change => change.id))
              }}
            />
          </Reveal>
          {overlay != null && (
            <Pressable
              ref={expand}
              accessibilityRole="button"
              accessibilityLabel={lstrings.tess_change_expand_label}
              onPress={() => {
                setExpanded(true)
              }}
              style={({ pressed }) => [
                styles.expand,
                pressed && styles.pressed
              ]}
            >
              <ButtonIcon
                name="fullscreen"
                size={1}
                color={theme.secondaryTextColor}
              />
              <Text style={styles.expandText}>
                {lstrings.tess_change_expand}
              </Text>
            </Pressable>
          )}
        </View>
      </Reveal>
      <RichViewer
        html={
          expanded ? changeTableHtml(changes, waitSeconds, words) : undefined
        }
        control={expand}
        onClose={() => {
          setExpanded(false)
        }}
      />
    </View>
  )
}

// `useMotionPreference` chose the motion, so Reanimated's own reading of the
// setting must not skip it.
const WIDEN = {
  duration: 220,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}
const NARROW = { ...WIDEN, duration: 160 }

/**
 * The most rows a card holds, in all of its tables and with their headings,
 * whose columns slide: one table of twelve changes. The tables of a card move
 * together, and each frame of a slide lays every cell out again, so those of a
 * longer one take their new layout at once and cross-fade to it, as with
 * Reduce Motion on.
 */
export const SLIDING_ROWS = 13

interface TableProps {
  table: ChangeTable
  words: ChatWordsOf
  /** The card shows a Status column. */
  withStatus: boolean
  /** How long until a change may be tried again: 0 when it may. */
  waitSeconds: (id: string) => number
  /** The card is short enough for its columns to slide (`SLIDING_ROWS`). */
  few: boolean
}

/**
 * One table of a card. One whose changes had all ended as it was first drawn
 * stands for good, in plain views: a long conversation holds many, and
 * nothing in them moves again. A chat's title may still come to one about a
 * chat, so that one is drawn as a table that moves.
 */
function TableOfChanges({
  table,
  words,
  withStatus,
  waitSeconds,
  few
}: TableProps): React.ReactElement {
  const styles = getStyles(useTheme())
  const over = table.changes.every(
    change => change.chat == null && outcomeOf(change.status) != null
  )
  const [still, setStill] = useState(over)
  if (still && !over) setStill(false)
  // Every row's cells share the same proportions, so columns line up; the
  // same list for as long as they are the same, for the rows' sake.
  const latest = columnWeights(table, words)
  const [weights, setWeights] = useState(latest)
  const same = latest.join() === weights.join()
  if (!same) setWeights(latest)
  const shares = same ? weights : latest
  return (
    <View testID="Tess change table" style={styles.table}>
      {still && over ? (
        <StillTable table={table} weights={shares} />
      ) : (
        <LiveTable
          table={table}
          words={words}
          weights={shares}
          withStatus={withStatus}
          waitSeconds={waitSeconds}
          few={few}
        />
      )}
    </View>
  )
}

type WeightedTableProps = TableProps & {
  /** Each column's share of a row, but Status, whose width is its own. */
  weights: number[]
}

function StillTable({
  table,
  weights
}: Pick<WeightedTableProps, 'table' | 'weights'>): React.ReactElement {
  return (
    <>
      <StillRow
        weights={weights}
        cells={headingsOf(table)}
        status={<Heading>{lstrings.tess_change_status}</Heading>}
      />
      {table.changes.map(change => (
        <StillRow
          key={change.id}
          change
          weights={weights}
          cells={cellsOf(change).map((cell, at) => (
            <Value key={at} cell={cell} />
          ))}
          status={
            <View testID="Tess change status">
              <OutcomeWords status={change.status} seconds={0} />
            </View>
          }
        />
      ))}
    </>
  )
}

/**
 * A table whose columns ease to their new places: Status widens from nothing
 * as its words fade in, and narrows as they fade out, and a share that
 * changes eases to its new one, while the rest give way. Its rows follow the
 * one move, so its columns stay in line. With Reduce Motion on, or in a card
 * of more than `SLIDING_ROWS`, nothing slides: the table in its new layout
 * fades in over the old, as one.
 */
function LiveTable({
  table,
  words,
  weights,
  withStatus,
  waitSeconds,
  few
}: WeightedTableProps): React.ReactElement {
  const reduced = useMotionPreference(true)
  const slides = !reduced && few
  const shares = useEasedShares(weights, slides)
  const status = useStatusPart(withStatus, slides)
  const moves = useMemo(
    () => (slides ? { shares, status } : undefined),
    [slides, shares, status]
  )
  const layout = `${withStatus} ${weights.join()}`
  const [drawn, setDrawn] = useState({ layout, face: 0 })
  let { face } = drawn
  if (drawn.layout !== layout) {
    if (!slides) face += 1
    setDrawn({ layout, face })
  }
  return (
    <CrossFade of={String(face)}>
      <TableRow
        weights={weights}
        moves={moves}
        cells={headingsOf(table)}
        status={withStatus && <Heading>{lstrings.tess_change_status}</Heading>}
      />
      {table.changes.map(change => (
        <ChangeRow
          key={change.id}
          change={change}
          words={change.chat == null ? undefined : words(change)}
          seconds={change.status === 'pending' ? waitSeconds(change.id) : 0}
          withStatus={withStatus}
          weights={weights}
          moves={moves}
        />
      ))}
    </CrossFade>
  )
}

interface ChangeRowProps {
  change: TessChange
  /** What a chat change shows of its chat. */
  words: ChatWords | undefined
  seconds: number
  withStatus: boolean
  weights: number[]
  moves: Moves | undefined
}

/** The row of one change, drawn again only as something in it changes. */
const ChangeRow = React.memo(
  function ChangeRow({
    change,
    words,
    seconds,
    withStatus,
    weights,
    moves
  }: ChangeRowProps): React.ReactElement {
    return (
      <TableRow
        change
        weights={weights}
        moves={moves}
        cells={cellsOf(change, () => words ?? { state: 'ended' }).map(
          (cell, at) =>
            change.chat != null ? (
              <ChatCell key={at} cell={cell} />
            ) : (
              <Value key={at} cell={cell} />
            )
        )}
        status={
          withStatus && <Outcome status={change.status} seconds={seconds} />
        }
      />
    )
  },
  ({ words, ...was }, { words: next, ...now }) =>
    (Object.keys(now) as Array<keyof typeof now>).every(
      key => was[key] === now[key]
    ) &&
    // Those of a change that has ended are told anew each time.
    words?.state === next?.state &&
    words?.title === next?.title &&
    words?.message === next?.message &&
    words?.from === next?.from
)

function headingsOf(table: ChangeTable): React.ReactNode[] {
  return columnsOf(table, false).map((column, at) => (
    <Heading key={at}>{column}</Heading>
  ))
}

function Heading({ children }: { children: string }): React.ReactElement {
  const styles = getStyles(useTheme())
  return (
    <Text numberOfLines={2} style={[styles.words, styles.heading]}>
      {children}
    </Text>
  )
}

function Value({ cell }: { cell: ChangeCell }): React.ReactElement {
  const styles = getStyles(useTheme())
  return (
    <Text selectable numberOfLines={2} style={[styles.words, styles.value]}>
      {cell.text}
    </Text>
  )
}

/** A table's one move, which all of its rows draw. */
interface Moves {
  shares: EasedShares
  status: StatusPart
}

interface TableRowProps {
  weights: number[]
  cells: React.ReactNode[]
  /** What is in the Status column: nothing while the row has none. */
  status: React.ReactNode
  /** The row of a change, rather than of the headings. */
  change?: boolean
}

/** A row of the table, in its columns as they move (`moves`), or as they are. */
function TableRow({
  moves,
  ...row
}: TableRowProps & { moves: Moves | undefined }): React.ReactElement {
  return moves == null ? (
    <StillRow {...row} />
  ) : (
    <SlidingRow {...row} moves={moves} />
  )
}

function hasStatus({ status }: TableRowProps): boolean {
  return status != null && status !== false
}

/** A row whose columns stand where its shares put them. */
function StillRow(props: TableRowProps): React.ReactElement {
  const { weights, cells, status, change = false } = props
  const styles = getStyles(useTheme())
  return (
    <View
      testID={change ? 'Tess change' : undefined}
      style={[styles.row, change && styles.divided]}
    >
      {cells.map((cell, at) => (
        <View
          key={at}
          testID="Tess change cell"
          style={[styles.column, { flexGrow: weights[at] }]}
        >
          {cell}
        </View>
      ))}
      {hasStatus(props) && (
        <View
          testID="Tess status column"
          style={[styles.clipped, { width: styles.status.width }]}
        >
          <View style={styles.status}>{status}</View>
        </View>
      )}
    </View>
  )
}

function SlidingRow({
  moves: { shares, status: column },
  ...props
}: TableRowProps & { moves: Moves }): React.ReactElement {
  const { cells, status, change = false } = props
  const styles = getStyles(useTheme())
  const { part, drawn } = column
  // Drawn, as it last was, until its column has narrowed to nothing.
  const kept = useRef(status)
  if (hasStatus(props)) kept.current = status
  const full = styles.status.width
  const widening = useAnimatedStyle(
    () => ({ width: part.value * full, opacity: part.value }),
    [full]
  )
  return (
    <View
      testID={change ? 'Tess change' : undefined}
      style={[styles.row, change && styles.divided]}
    >
      {cells.map((cell, at) => (
        <Cell key={at} shares={shares} at={at}>
          {cell}
        </Cell>
      ))}
      {drawn && (
        <Animated.View
          testID="Tess status column"
          style={[styles.clipped, widening]}
        >
          <View style={styles.status}>{kept.current}</View>
        </Animated.View>
      )}
    </View>
  )
}

/** The Status column of a table, on its way in or out. */
interface StatusPart {
  /** The part of its width, 0 to 1. */
  part: SharedValue<number>
  /** Whether it is in the rows: until it has narrowed to nothing. */
  drawn: boolean
}

function useStatusPart(shown: boolean, slides: boolean): StatusPart {
  const [drawn, setDrawn] = useState(shown)
  if (shown && !drawn) setDrawn(true)
  const part = useSharedValue(shown ? 1 : 0)
  const wasShown = useRef(shown)
  useLayoutEffect(() => {
    if (wasShown.current === shown) return
    wasShown.current = shown
    if (!slides) {
      part.value = shown ? 1 : 0
      setDrawn(shown)
      return
    }
    part.value = withTiming(shown ? 1 : 0, shown ? WIDEN : NARROW, done => {
      if (done === true && !shown) scheduleOnRN(setDrawn, false)
    })
  }, [part, shown, slides])
  return useMemo(() => ({ part, drawn }), [part, drawn])
}

/** A table's shares, on their way from one set to another. */
interface EasedShares {
  from: SharedValue<number[]>
  to: SharedValue<number[]>
  /** 0 to 1. */
  part: SharedValue<number>
}

/** The share of a column part of the way. */
function shareAt(
  from: number[],
  to: number[],
  part: number,
  at: number
): number {
  'worklet'
  return from[at] + (to[at] - from[at]) * part
}

function useEasedShares(weights: number[], slides: boolean): EasedShares {
  const from = useSharedValue(weights)
  const to = useSharedValue(weights)
  const part = useSharedValue(1)
  const last = useRef(weights)
  useLayoutEffect(() => {
    if (last.current === weights) return
    last.current = weights
    from.value = slides
      ? weights.map((_, at) => shareAt(from.value, to.value, part.value, at))
      : weights
    to.value = weights
    part.value = slides ? 0 : 1
    if (slides) part.value = withTiming(1, WIDEN)
  }, [weights, slides, from, to, part])
  return useMemo(() => ({ from, to, part }), [from, to, part])
}

/** One column of a row, as wide as its share. */
function Cell({
  shares: { from, to, part },
  at,
  children
}: {
  shares: EasedShares
  at: number
  children: React.ReactNode
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const share = useAnimatedStyle(
    () => ({ flexGrow: shareAt(from.value, to.value, part.value, at) }),
    [at]
  )
  return (
    <Animated.View testID="Tess change cell" style={[styles.column, share]}>
      {children}
    </Animated.View>
  )
}

/**
 * What became of a change, in its Status column. One outcome gives way to
 * another where it stands; the seconds of a wait only count down.
 */
function Outcome({
  status,
  seconds
}: {
  status: TessChange['status']
  seconds: number
}): React.ReactElement {
  const none = outcomeOf(status, seconds) == null
  return (
    <View testID="Tess change status">
      <CrossFade of={none ? 'none' : status}>
        {!none && <OutcomeWords status={status} seconds={seconds} />}
      </CrossFade>
    </View>
  )
}

function OutcomeWords({
  status,
  seconds
}: {
  status: TessChange['status']
  seconds: number
}): React.ReactElement {
  const styles = getStyles(useTheme())
  return (
    <Text
      numberOfLines={2}
      style={[
        styles.words,
        styles.outcome,
        status === 'done' ? styles.done : status !== 'pending' && styles.notDone
      ]}
    >
      {outcomeOf(status, seconds)}
    </Text>
  )
}

/**
 * The words of a chat change's cell. While they are on their way it holds a
 * spinner, which fades where it stands as they fade in, and so do words that
 * a later read brings to a cell that had none; words there from the start
 * stand at once. A whole message has every line of it, and the row eases to
 * its height.
 */
function ChatCell({
  cell: { text, whole, waiting = false }
}: {
  cell: ChangeCell
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const holds = waiting ? 'waiting' : text === '' ? 'nothing' : 'words'
  const held = useRef(holds)
  return (
    <View testID="Tess chat cell" style={styles.slot}>
      <Reveal resizes>
        <Animated.View
          key={holds}
          entering={
            holds === 'words' && held.current !== 'words' ? FADE_IN : undefined
          }
        >
          <Text
            selectable
            numberOfLines={whole === true ? undefined : 2}
            style={[styles.words, styles.value]}
          >
            {text}
          </Text>
        </Animated.View>
      </Reveal>
      <View style={styles.spinner}>
        <Reveal still shown={waiting}>
          <ActivityIndicator
            size="small"
            accessibilityLabel={lstrings.common_loading}
            color={theme.secondaryTextColor}
          />
        </Reveal>
      </View>
    </View>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  card: {
    gap: theme.rem(theme.spaceSmRem),
    padding: theme.rem(theme.spaceMdRem),
    borderRadius: theme.rem(theme.radiusRem),
    borderWidth: 1,
    borderColor: theme.defaultBorderColor,
    backgroundColor: theme.cardBackgroundColor
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: theme.rem(theme.spaceSmRem)
  },
  expand: {
    marginLeft: 'auto',
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.rem(theme.spaceXsRem),
    minHeight: theme.rem(3),
    paddingHorizontal: theme.rem(theme.spaceSmRem)
  },
  expandText: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.8125),
    color: theme.secondaryTextColor
  },
  pressed: { opacity: 0.6 },
  table: { alignSelf: 'stretch' },
  row: { flexDirection: 'row' },
  divided: {
    borderTopWidth: 1,
    borderTopColor: theme.defaultBorderColor
  },
  // Each column's share of the card is its weight (`columnWeights`), a long
  // value wrapping onto a second line.
  column: {
    flexShrink: 1,
    flexBasis: 0,
    minWidth: 0,
    paddingVertical: theme.rem(theme.spaceXsRem),
    paddingRight: theme.rem(theme.spaceSmRem)
  },
  // As tall as the spinner over a chat's words while they are on their way.
  slot: { minHeight: theme.rem(1.25) },
  words: {
    fontSize: theme.rem(0.8125),
    lineHeight: theme.rem(1.125)
  },
  spinner: {
    position: 'absolute',
    top: 0,
    left: 0,
    pointerEvents: 'none'
  },
  unlinked: { gap: theme.rem(theme.spaceSmRem) },
  heading: {
    fontFamily: theme.semiBoldTextFont,
    fontWeight: '600',
    color: theme.secondaryTextColor
  },
  value: {
    fontFamily: theme.regularTextFont,
    color: theme.primaryTextColor
  },
  // The Status column: as wide as its longest word, so the columns of plain
  // words share the rest. Its words keep that width as it widens round them.
  status: {
    width: theme.rem(4),
    paddingVertical: theme.rem(theme.spaceXsRem),
    paddingRight: theme.rem(theme.spaceSmRem)
  },
  clipped: { flexShrink: 0, overflow: 'hidden' },
  outcome: {
    fontFamily: theme.semiBoldTextFont,
    fontWeight: '600'
  },
  done: { color: theme.successColor },
  notDone: { color: theme.dangerColor },
  note: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.8125),
    color: theme.dangerColor
  },
  requests: {
    borderRadius: theme.rem(theme.radiusSmallRem),
    backgroundColor: theme.inactiveBackgroundColor,
    paddingHorizontal: theme.rem(theme.spaceSmRem),
    paddingBottom: theme.rem(theme.spaceXsRem)
  },
  requestsToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.rem(theme.spaceXsRem),
    minHeight: theme.rem(2.25)
  },
  requestsLabel: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.8125),
    color: theme.secondaryTextColor
  },
  request: {
    gap: theme.rem(theme.spaceXsRem),
    paddingBottom: theme.rem(theme.spaceSmRem)
  },
  method: {
    fontFamily: MONOSPACE,
    fontSize: theme.rem(0.8125),
    color: theme.primaryTextColor
  },
  json: {
    fontFamily: MONOSPACE,
    fontSize: theme.rem(0.75),
    lineHeight: theme.rem(1.0625),
    color: theme.primaryTextColor
  }
}))
