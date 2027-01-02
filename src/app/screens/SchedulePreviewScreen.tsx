import React, {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import {
  ActivityIndicator,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Platform,
  Pressable,
  ScrollView,
  type StyleProp,
  Text,
  type TextStyle,
  useWindowDimensions,
  View,
  type ViewStyle
} from 'react-native'

import type { TeamStationClient } from '../../common/api'
import type { FairnessRow, PlannedGame } from '../../common/autoScheduler/types'
import { clockLabel } from '../../common/clockText'
import {
  eventClock,
  eventLocalRange,
  eventWeekday,
  foreignZoneName,
  viewerTimezone
} from '../../common/eventTime'
import { wallInstant } from '../../common/fieldAvailability'
import { gameCalendarDay } from '../../common/gameTime'
import { compareText } from '../../common/nameOrder'
import { displacedBy } from '../../common/practiceScheduler/planned'
import type { PlannedPractice } from '../../common/practiceScheduler/types'
import {
  editedGames,
  editedPractices,
  type Publication,
  type PublishedState,
  type SchedulePreview,
  withPracticesOf
} from '../../common/schedulePreviews'
import { timeRange } from '../../common/timeRange'
import {
  type FieldSize,
  fieldSizeLabel,
  placeLabel,
  placeWhere
} from '../../common/venues'
import { WEEKDAYS } from '../../common/weeklyHours'
import {
  Button,
  CardBand,
  CardDivider,
  HandoffView,
  ListCard,
  ListRow,
  PillBand,
  PillTabs,
  PinnedContent,
  PinnedSpacer,
  Screen,
  SectionHeader,
  useHeaderHandoff,
  usePinnedHandoff,
  usePinnedTabs,
  webStyle
} from '../components'
import { ButtonIcon } from '../components/ButtonIcon'
import { CardSwap } from '../components/CardSwap'
import { CheckRow } from '../components/CheckRow'
import { ChoicePage, type ChoicePageProps } from '../components/ChoiceScene'
import { ChoiceSheet } from '../components/ChoiceSheet'
import {
  EasedHolds,
  HeldPressable,
  HeldRow,
  HeldTogether
} from '../components/EasedHolds'
import { CalendarPicker, TimePicker } from '../components/EventScheduleFields'
import { InPlaceFade } from '../components/InPlaceFade'
import { MotionListCard } from '../components/MotionListCard'
import { NameLine } from '../components/NameLine'
import { PickerDialog, useKeptDialog } from '../components/PickerDialog'
import { PickerScene } from '../components/PickerScene'
import { Reveal, useLeaving } from '../components/Reveal'
import { useScheduleBuild } from '../components/ScheduleBuildModal'
import { PAGE_MS, TabPages, usePageMoves } from '../components/TabPages'
import { useConfirmedAction } from '../components/useConfirmedAction'
import { useMotionPreference } from '../components/useMotionPreference'
import { warningCardStyles } from '../components/warningCard'
import { WarningLines } from '../components/WarningLines'
import { useLatestRequest } from '../hooks/useLatestRequest'
import {
  bookedOverWords,
  bothKinds,
  displacementLines,
  failedPracticesLine,
  leftOverLine,
  restStays,
  type ShortfallLine,
  shortfallLines
} from '../scheduling/practiceWords'
import { markLeagueChanged } from '../scheduling/schedulerRun'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import {
  type Brief,
  CalendarRows,
  type FollowedPage,
  useBlockPlace,
  useFollowedPage,
  useWeekPart
} from './previewRows'
import {
  ALL_EVENTS,
  awayDivisions,
  awayTeams,
  calendarWeeks,
  crossoverLine,
  dayHeader,
  divisionLabels,
  type EventWords,
  fieldLabels,
  filteredEvents,
  gameEvent,
  type GameScope,
  gameScopes,
  type GameTeam,
  type GameWords,
  homeTeams,
  normalizeFilter,
  playsOn,
  type PracticeEvent,
  practiceEvents,
  type PracticeWords,
  type PreviewEvent,
  type PreviewFilter,
  previewPlaces,
  sameEventWords,
  sameFilter,
  sameWeekWords,
  weekAnchor,
  type WeekWords,
  weekWords
} from './schedulePreviewCalendar'

type Tab = 'all' | 'games' | 'practices' | 'fairness'

const TABS: Array<{ id: Tab; label: string }> = [
  { id: 'all', label: 'All Events' },
  { id: 'games', label: 'Games' },
  { id: 'practices', label: 'Practices' },
  { id: 'fairness', label: 'Fairness' }
]

/** What each calendar tab says it has none of. */
const HOLDS: Record<Exclude<Tab, 'fairness'>, string> = {
  all: 'events',
  games: 'games',
  practices: 'practices'
}

/** The practice lines "What couldn't be met" has room for. */
const SHORTFALLS_SHOWN = 5
/** The lines `Show more` adds to the scene of them all. */
const SHORTFALLS_MORE = 50

/** The id of each filter row's first pill, which stands for all of them. */
const ALL = '*'

/**
 * What a published game's box says of where it stands. One that is scheduled,
 * as the page's title says of them all, says nothing.
 */
const STATE_LABELS: Record<Exclude<PublishedState, 'scheduled'>, string> = {
  awaiting: 'Waiting for approval',
  needsRescheduling: 'Needs rescheduling',
  rejected: 'Rejected',
  resolved: 'Placed again'
}

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`
}

/**
 * When a game's field is in another zone than the viewer's, its time there,
 * as `clock` writes it, and that zone: "5:30 PM EDT at the field", with the
 * weekday first when the field's day is another. Empty in the viewer's own
 * zone.
 */
function atTheField(
  startAt: string,
  fieldZone: string | undefined,
  viewer: string,
  clock: (timezone: string) => string
): string {
  const zone =
    fieldZone == null ? '' : foreignZoneName(startAt, fieldZone, viewer)
  if (zone === '' || fieldZone == null) return ''
  const sameDay =
    gameCalendarDay(startAt, fieldZone) === gameCalendarDay(startAt, viewer)
  const day = sameDay ? '' : `${eventWeekday(startAt, fieldZone)} `
  return `${day}${clock(fieldZone)} ${zone} at the field`
}

/**
 * A game's time in the viewer's zone. When its field is in another zone,
 * the label also names that zone, with the start there, the time the game
 * was placed in: "Monday, March 1, 2:30 PM – 4:00 PM · 5:30 PM EST at the
 * field".
 */
export function gameTimeLabel(
  game: { startAt: string; endAt: string | null },
  fieldZone: string | undefined,
  viewer: string = viewerTimezone()
): string {
  const range = eventLocalRange(game.startAt, game.endAt, viewer)
  const there = atTheField(game.startAt, fieldZone, viewer, timezone =>
    eventClock(game.startAt, timezone)
  )
  return there === '' ? range : `${range} · ${there}`
}

/**
 * A game box's time, under its day's header: the start and end in the
 * viewer's zone, and the field's own and its zone when it is in another:
 * "2:30 - 4 PM · 5:30 - 7 PM EDT at the field".
 */
export function boxTimeLabel(
  game: { startAt: string; endAt: string | null },
  fieldZone: string | undefined,
  viewer: string = viewerTimezone()
): string {
  const clock = (timezone: string): string =>
    timeRange(game.startAt, game.endAt, timezone)
  const there = atTheField(game.startAt, fieldZone, viewer, clock)
  return there === '' ? clock(viewer) : `${clock(viewer)} · ${there}`
}

/** What a publication did, and what is left to do. */
function publishedLine({
  scheduled,
  awaiting,
  removed,
  practices
}: Publication): string {
  const placed = bothKinds(scheduled, practices?.scheduled ?? 0)
  const replaced = bothKinds(removed, practices?.removed ?? 0)
  return (
    [
      `${placed === '' ? '0 games' : placed} scheduled`,
      ...(awaiting > 0
        ? [`${plural(awaiting, 'game')} waiting for a team’s approval`]
        : []),
      ...(replaced === '' ? [] : [`${replaced} replaced`])
    ].join(', ') +
    '. Choose Send notifications in the Auto-Scheduler to notify teams and release approval requests.'
  )
}

/** A team's fairness line, said plainly. */
export function fairnessLine(row: FairnessRow): string {
  const days = row.weekdays
    .map((count, day) =>
      count > 0 ? `${WEEKDAYS[day].slice(0, 3)} ${count}` : ''
    )
    .filter(part => part !== '')
    .join(', ')
  const games = plural(row.regularGames, 'game')
  const gaps =
    row.shortestGapDays == null || row.longestGapDays == null
      ? ''
      : ` · ${row.shortestGapDays}–${row.longestGapDays} days apart`
  // Its games against the group's other divisions, for a team in a group.
  const crossed =
    row.interleague == null
      ? ''
      : ` · ${row.interleague} interleague · ${row.crossHome ?? 0} home / ${row.crossAway ?? 0} away`
  return `${games} · ${days === '' ? 'no days' : days} · ${plural(row.mornings, 'morning')}, ${plural(row.afternoons, 'afternoon')}, ${plural(row.evenings, 'evening')}${gaps}${row.doubleheaders > 0 ? ` · ${plural(row.doubleheaders, 'doubleheader')}` : ''}${crossed}`
}

/** What `words` has under a key, written the first time it is asked for. */
function onceIn<Words>(
  words: Map<string, Words>,
  key: string,
  write: () => Words
): Words {
  let said = words.get(key)
  if (said == null) {
    said = write()
    words.set(key, said)
  }
  return said
}

/**
 * What the boxes of each option's practices say, from one answer of the server
 * to the next: the page keeps the very practices it has (`withPracticesOf`).
 */
class PracticeWordsKept {
  private by = ''
  private options = new WeakMap<object, Map<string, PracticeWords>>()

  /**
   * Those of an option's practices, written with the names and zones in `by`:
   * with others, all are written again.
   */
  under(
    by: string,
    practices: readonly PlannedPractice[] | undefined
  ): Map<string, PracticeWords> {
    if (by !== this.by) {
      this.by = by
      this.options = new WeakMap()
    }
    const kept = practices == null ? undefined : this.options.get(practices)
    if (kept != null) return kept
    const words = new Map<string, PracticeWords>()
    if (practices != null) this.options.set(practices, words)
    return words
  }
}

/** A line that comes, goes and changes on the page, moving what is below it. */
function Line({
  text,
  role,
  below = false,
  paced = false,
  style
}: {
  /** Empty for none. */
  text: string
  role?: 'alert'
  /** Under the schedule, rather than first on the page. */
  below?: boolean
  /** On the phones, moves by the frames drawn, as what it takes over from. */
  paced?: boolean
  style: StyleProp<TextStyle>
}): React.ReactElement {
  const gap = useTheme().rem(1)
  return (
    <Reveal
      resizes
      paced={paced && Platform.OS !== 'web'}
      shown={text !== ''}
      gapBefore={below ? gap : undefined}
      gapAfter={below ? undefined : gap}
    >
      <InPlaceFade id={text} hold>
        <Text
          accessibilityRole={role}
          accessibilityLiveRegion={role == null ? 'polite' : undefined}
          style={style}
        >
          {text}
        </Text>
      </InPlaceFade>
    </Reveal>
  )
}

/**
 * A game's ✕. Not while a publish, recalculation or added game is on its way,
 * whose answer would land after this one (`HeldTogether`).
 */
function RejectButton({
  label,
  onPress
}: {
  label: string
  onPress: () => void
}): React.ReactElement {
  const styles = getStyles(useTheme())
  return (
    <HeldPressable
      label={label}
      pressedTo={0.6}
      style={styles.reject}
      onPress={onPress}
    >
      <ButtonIcon name="close">
        <Text style={styles.rejectGlyph}>✕</Text>
      </ButtonIcon>
    </HeldPressable>
  )
}

/**
 * One game's box, drawn again only when what it says changes. Exported for
 * its test.
 */
export const GameBox = memo(
  function GameBox({
    words,
    onReject
  }: {
    words: GameWords
    onReject: (gameKey: string) => void
  }): React.ReactElement {
    const theme = useTheme()
    const styles = getStyles(theme)
    const { state, reject } = words
    // What it said as it was first drawn stands; a line it gains grows in.
    const first = useRef(state)
    const stateLine =
      state == null ? null : <Text style={styles.boxDetail}>{state}</Text>
    return (
      <View style={styles.box} testID="preview-game">
        <View style={styles.boxTop}>
          <Text style={[styles.boxTime, styles.boxTimeBeside]}>
            {words.time}
          </Text>
        </View>
        {/* Wrapped, never cut: two fields at one park differ at the end. */}
        <Text style={styles.boxDetail}>{words.place}</Text>
        {words.division != null && (
          <Text style={styles.boxDetail}>{words.division}</Text>
        )}
        {words.crossover != null && (
          <Text style={styles.boxDetail} testID="preview-crossover">
            {words.crossover}
          </Text>
        )}
        {stateLine != null &&
          (first.current === state ? (
            stateLine
          ) : (
            <Reveal appear gapBefore={theme.rem(BOX_GAP_REM)}>
              {stateLine}
            </Reveal>
          ))}
        {/* The away team over the home team, as a score line reads. */}
        <Text style={styles.boxTeam} numberOfLines={2}>
          {words.away} @
        </Text>
        <View style={styles.boxBottom}>
          <Text style={[styles.boxTeam, styles.boxHome]} numberOfLines={2}>
            {words.home}
          </Text>
          {words.exhibition && (
            <View style={styles.exhibition} accessibilityLabel="Exhibition">
              <Text style={styles.exhibitionText}>EXH</Text>
            </View>
          )}
        </View>
        {/*
          Last, so it is drawn over the box: a 44-point target in the box's
          top right corner, wholly inside it, whatever lies beneath.
        */}
        {reject != null && (
          <RejectButton
            label={reject}
            onPress={() => {
              onReject(words.key)
            }}
          />
        )}
      </View>
    )
  },
  (was, now) =>
    was.onReject === now.onReject && sameEventWords(was.words, now.words)
)

/**
 * The box of a division's practice, with the teams that share it, drawn again
 * only when what it says changes. Nothing in it can be rejected.
 */
const PracticeBox = memo(
  function PracticeBox({
    words
  }: {
    words: PracticeWords
  }): React.ReactElement {
    const styles = getStyles(useTheme())
    return (
      <View style={styles.box} testID="preview-practice">
        <Text style={styles.boxTime}>{words.time}</Text>
        <Text style={styles.boxDetail}>{words.place}</Text>
        {words.division != null && (
          <Text style={styles.boxDetail}>{words.division}</Text>
        )}
        {words.teams.map((team, index) => (
          <Text key={index} style={styles.boxTeam} numberOfLines={2}>
            {team}
          </Text>
        ))}
        {words.bookedOver != null && (
          <Text style={styles.boxDetail}>{words.bookedOver}</Text>
        )}
        <Text style={styles.boxDetail}>Practice</Text>
      </View>
    )
  },
  (was, now) => sameEventWords(was.words, now.words)
)

/** A glide has ended once it tells of no move for so long. */
const GLIDE_QUIET_MS = 300

type Scroller = React.ComponentRef<typeof ScrollView>

/** What a week's rows on a phone have told, and have yet to. */
interface Told {
  /** The place they told of last. */
  at: number
  /** Those they were sent to since, oldest first, and have not told of. */
  sent: number[]
}

/** The scrollers of a calendar's weeks, which move sideways together. */
interface Together {
  /** None told by the headers, which are only ever sent. */
  all: Map<Scroller, Told | undefined>
  /** Where they stand. */
  x: React.RefObject<number>
  /** The one the others follow, and when it last told of a place. */
  lead: React.RefObject<{
    scroller: Scroller | null
    at: number
  }>
  /** Those still gliding as another took the lead, each with its wait. */
  gliding: Map<Scroller, ReturnType<typeof setTimeout>>
}

/** Sends a scroller to the others' place. */
function send({ all, x: { current: x } }: Together, scroller: Scroller): void {
  const told = all.get(scroller)
  if (told != null && Platform.OS !== 'web') {
    // A phone's scroller tells of no place it stands at already.
    if (Math.abs(x - (told.sent.at(-1) ?? told.at)) < 1) return
    told.sent.push(x)
  }
  scroller.scrollTo({ x, animated: false })
}

/**
 * Whether rows that tell of `x` moved there themselves. A place they were sent
 * to is no move of theirs, however late they tell of it; nor is one told twice.
 * Of several places they may tell of the last alone.
 */
function movedItself(told: Told, x: number): boolean {
  const sent = told.sent.findIndex(place => Math.abs(place - x) < 1)
  told.sent.splice(0, sent + 1)
  if (sent < 0 && Math.abs(told.at - x) < 1) return false
  told.at = x
  return sent < 0
}

/** Lets a scroller glide to its end, and only then sends it to the others. */
function letGlide(together: Together, scroller: Scroller): void {
  const { gliding } = together
  clearTimeout(gliding.get(scroller))
  const sent = setTimeout(() => {
    gliding.delete(scroller)
    send(together, scroller)
  }, GLIDE_QUIET_MS)
  gliding.set(scroller, sent)
}

/** Lets it glide no longer: it leads again, or has gone. */
function endGlide({ gliding }: Together, scroller: Scroller): void {
  clearTimeout(gliding.get(scroller))
  gliding.delete(scroller)
}

/** A week's day headers, or its rows (`leads`), which a swipe scrolls. */
function Sideways({
  together,
  leads = false,
  children
}: {
  together: Together
  leads?: boolean
  children: React.ReactNode
}): React.ReactElement {
  const scroller = useRef<Scroller>(null)
  useLayoutEffect(() => {
    const own = scroller.current
    if (own == null) return
    together.all.set(own, leads ? { at: 0, sent: [] } : undefined)
    send(together, own)
    return () => {
      together.all.delete(own)
      endGlide(together, own)
    }
  }, [together, leads])
  const lead = useCallback((): void => {
    const own = scroller.current
    if (own == null) return
    const now = Date.now()
    const { scroller: was, at } = together.lead.current
    together.lead.current = { scroller: own, at: now }
    endGlide(together, own)
    // Wherever it is now, it took itself, or the others are to come there too.
    together.all.get(own)?.sent.splice(0)
    if (Platform.OS === 'web' || was == null || was === own) return
    if (now - at < GLIDE_QUIET_MS && together.all.has(was))
      letGlide(together, was)
  }, [together])
  // On a phone one that leads or still glides is sent nowhere, and one that
  // tells of where it was sent moves none: on an iPhone a week was seen to take
  // taps long after its swipe. The web reads where each stands now, never late.
  const follow = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>): void => {
      const own = scroller.current
      if (own == null) return
      const { contentOffset, contentSize, layoutMeasurement } =
        event.nativeEvent
      let { x } = contentOffset
      if (Platform.OS !== 'web') {
        // As far as the others can go: none of them is sent into a bounce.
        const end = contentSize.width - layoutMeasurement.width
        x = Math.max(0, Math.min(x, end))
        const told = together.all.get(own)
        const moved = told == null || movedItself(told, x)
        const leading = together.lead.current
        if (together.gliding.has(own)) {
          letGlide(together, own)
          return
        }
        if (leading.scroller === own) leading.at = Date.now()
        else if (!moved) return
      }
      if (Math.abs(x - together.x.current) < 1) return
      lead()
      together.x.current = x
      for (const each of together.all.keys())
        if (each !== own && !together.gliding.has(each)) send(together, each)
    },
    [together, lead]
  )
  return leads ? (
    <ScrollView
      horizontal
      ref={scroller}
      onScroll={follow}
      onScrollBeginDrag={lead}
      scrollEventThrottle={16}
    >
      {children}
    </ScrollView>
  ) : (
    <ScrollView
      horizontal
      scrollEnabled={false}
      showsHorizontalScrollIndicator={false}
      ref={scroller}
    >
      {children}
    </ScrollView>
  )
}

/** A row of a week: up to one event of each day. */
const WeekRow = memo(function WeekRow({
  row,
  index,
  onLaidOut,
  onReject
}: {
  row: WeekWords['rows'][number]
  index: number
  onLaidOut: (index: number, height: number) => void
  onReject: (gameKey: string) => void
}): React.ReactElement {
  const styles = getStyles(useTheme())
  return (
    <View
      style={styles.weekRow}
      testID="preview-week-row"
      onLayout={event => {
        onLaidOut(index, event.nativeEvent.layout.height)
      }}
    >
      <HeldRow>
        {row.map((words, day) =>
          words == null ? (
            <View key={day} style={styles.emptyCell} />
          ) : (
            <View key={day} style={styles.cell}>
              {words.kind === 'game' ? (
                <GameBox words={words} onReject={onReject} />
              ) : (
                <PracticeBox words={words} />
              )}
            </View>
          )
        )}
      </HeldRow>
    </View>
  )
})

/**
 * One week's events, a row for each on its busiest day: those near the screen,
 * and a blank as high as the rest above them, and below. It reads which those
 * are itself, under every `Reveal`, so none of them eases as the page scrolls.
 */
const WeekRows = memo(function WeekRows({
  week,
  width,
  drawn,
  together,
  onReject
}: {
  week: WeekWords
  width: number
  drawn: CalendarRows
  together: Together
  onReject: (gameKey: string) => void
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const { monday, mark, rows } = week
  const { from, to, above, below } = useWeekPart(drawn, monday, mark)
  const handleLaidOut = useCallback(
    (index: number, height: number): void => {
      drawn.rowLaidOut(monday, mark, index, height)
    },
    [drawn, monday, mark]
  )
  return (
    <Sideways together={together} leads>
      <View style={[styles.weekRows, { width }]}>
        {above > 0 && (
          <View style={{ height: above }} testID="preview-rows-above" />
        )}
        {rows.slice(from, to).map((row, index) => (
          <WeekRow
            key={from + index}
            row={row}
            index={from + index}
            onLaidOut={handleLaidOut}
            onReject={onReject}
          />
        ))}
        {below > 0 && (
          <View style={{ height: below }} testID="preview-rows-below" />
        )}
      </View>
    </Sideways>
  )
})

interface PreviewWeekProps {
  week: WeekWords
  /** The last of the calendar, with no gap under it. */
  last: boolean
  /** Off once its last event has gone: it fades, and leaves no room. */
  shown: boolean
  /** It comes, rather than standing at once. */
  fresh: boolean
  width: number
  /** Which rows of it are drawn. */
  drawn: CalendarRows
  together: Together
  headPin?: StyleProp<ViewStyle>
  onReject: (gameKey: string) => void
}

/**
 * A week, drawn again only when something in it changes. Other events in it
 * fade in over the old ones, and the weeks under it ease to where they go.
 */
const PreviewWeek = memo(
  function PreviewWeek({
    week,
    last,
    shown,
    fresh,
    width,
    drawn,
    together,
    headPin,
    onReject
  }: PreviewWeekProps): React.ReactElement {
    const styles = getStyles(useTheme())
    return (
      <Reveal resizes swaps appear={fresh}>
        <InPlaceFade
          id={shown ? 'shown' : 'gone'}
          style={shown && !last && styles.weekGap}
        >
          {shown && (
            <View style={styles.week} testID="preview-week">
              <View
                style={[styles.weekHead, headPin]}
                testID="preview-week-head"
                onLayout={event => {
                  drawn.headLaidOut(
                    week.monday,
                    event.nativeEvent.layout.height
                  )
                }}
              >
                <InPlaceFade id={week.title}>
                  <Text style={styles.weekTitle} testID="preview-week-title">
                    {week.title}
                  </Text>
                </InPlaceFade>
                <Sideways together={together}>
                  <View
                    style={[styles.weekRow, { width }]}
                    testID="preview-week-days"
                  >
                    {week.days.map(day => (
                      <View key={day} style={styles.cell}>
                        <Text style={styles.dayHeader}>{dayHeader(day)}</Text>
                      </View>
                    ))}
                  </View>
                </Sideways>
              </View>
              <InPlaceFade id={week.mark}>
                <WeekRows
                  week={week}
                  width={width}
                  drawn={drawn}
                  together={together}
                  onReject={onReject}
                />
              </InPlaceFade>
            </View>
          )}
        </InPlaceFade>
      </Reveal>
    )
  },
  // Not `fresh`, which only its first draw reads.
  (was, now) =>
    was.last === now.last &&
    was.shown === now.shown &&
    was.width === now.width &&
    was.drawn === now.drawn &&
    was.together === now.together &&
    was.headPin === now.headPin &&
    was.onReject === now.onReject &&
    sameWeekWords(was.week, now.week)
)

const mondayOf = (week: WeekWords): string => week.monday

/**
 * How long after another option or filter a phone draws the rest of its rows.
 * A page further down than the new calendar reaches is pulled back once the
 * heights have eased, and the pinned rows with it until the head, in a render,
 * puts them back (`usePinnedHead`): rows drawn just then would hold that up.
 */
const SETTLED_MS = 500

/**
 * The weeks of a schedule, one under another. Each week's day headers and
 * rows scroll sideways in a scroller of their own, outside which the header
 * can stick; the scrollers move together, and a calendar that takes another's
 * place starts where that one stood (`scrollX`). An event that comes or goes
 * changes its own week alone, and a week comes with its first event and goes
 * with its last.
 *
 * Every week's head is there, and the rows near the screen (`CalendarRows`).
 * One that takes another's place (`before`) has those from its first draw, and
 * one just turned to (`turning`) those at its top. On a phone, drawing them
 * holds up what moves then: the page, or the pills and the heights. It draws
 * one screen of them, and the rest once that has settled.
 */
const PreviewCalendar = memo(function PreviewCalendar({
  weeks,
  width,
  scrollX,
  turning,
  before,
  page,
  headPin,
  onReject
}: {
  weeks: WeekWords[]
  width: number
  scrollX: React.RefObject<number>
  /** Set as its tab is chosen; the first calendar drawn since clears it. */
  turning: React.RefObject<boolean>
  /** The rows of the calendar drawn last, whose place the next one takes. */
  before: React.RefObject<CalendarRows | undefined>
  /** The page it scrolls with. */
  page: FollowedPage
  /** What holds a week's header under the pinned rows. */
  headPin?: StyleProp<ViewStyle>
  onReject: (gameKey: string) => void
}): React.ReactElement {
  const together = useMemo<Together>(
    () => ({
      all: new Map(),
      x: scrollX,
      lead: { current: { scroller: null, at: 0 } },
      gliding: new Map()
    }),
    [scrollX]
  )
  // One that has gone keeps its place, empty, should an event come back to it.
  const { entries } = useLeaving(weeks, mondayOf)
  const last = weeks.at(-1)?.monday
  const theme = useTheme()
  const { height } = useWindowDimensions()
  const block = useRef<React.ComponentRef<typeof View>>(null)
  const place = useBlockPlace(page, block)
  const [turned] = useState(() => turning.current)
  const [brief] = useState<Brief | undefined>(() => {
    if (Platform.OS === 'web') return undefined
    if (turned) return 'top'
    return before.current == null ? undefined : 'sight'
  })
  const [drawn] = useState(
    () =>
      new CalendarRows(
        {
          rowHeight: theme.rem(ROW_REM),
          gap: theme.rem(COLUMN_GAP_REM),
          weekGap: theme.rem(WEEK_GAP_REM),
          place
        },
        brief,
        // A page turned to has a place of its own, and starts with its rows.
        turned ? undefined : before.current
      )
  )
  drawn.show(weeks, height)
  // The weeks this render did not draw again may have other rows near.
  useLayoutEffect(() => {
    drawn.tell()
  }, [drawn, weeks, height])
  // Before it is painted: a page scrolled down shows other rows than the first.
  // One just turned to still stands where the last tab was scrolled, until the
  // screen around this one has put it at its top (`usePinnedHead`).
  useLayoutEffect(() => {
    if (!turned) drawn.refresh()
    return place.watch(drawn.scrolled)
  }, [turned, drawn, place])
  useEffect(() => {
    if (turned) drawn.refresh()
    turning.current = false
    before.current = drawn
  }, [turned, turning, before, drawn])
  const moves = usePageMoves()
  const [due] = useState(() => Date.now() + PAGE_MS)
  useEffect(() => {
    if (brief == null || moves) return
    const timer = setTimeout(
      () => {
        drawn.fill()
      },
      // What moves beside another option or filter starts once this is drawn.
      brief === 'sight' ? SETTLED_MS : Math.max(0, due - Date.now())
    )
    return () => {
      clearTimeout(timer)
    }
  }, [brief, drawn, moves, due])
  return (
    <View ref={block} testID="preview-calendar">
      {entries.map(({ key, item, shown, fresh }) => (
        <PreviewWeek
          key={key}
          week={item}
          last={key === last}
          shown={shown}
          fresh={fresh}
          width={width}
          drawn={drawn}
          together={together}
          headPin={headPin}
          onReject={onReject}
        />
      ))}
    </View>
  )
})

/** What one `Show more` adds to the scene, drawn once: the next adds its own. */
const ShortfallPage = memo(function ShortfallPage({
  lines,
  page,
  onLaidOut
}: {
  /** All of them, of which it draws its own. */
  lines: ShortfallLine[]
  page: number
  onLaidOut: (page: number) => void
}): React.ReactElement {
  return (
    <View
      onLayout={() => {
        onLaidOut(page)
      }}
    >
      {lines
        .slice(page * SHORTFALLS_MORE, (page + 1) * SHORTFALLS_MORE)
        .map(({ key, text, why }, index) => (
          <React.Fragment key={key}>
            {index > 0 && <CardDivider />}
            <ListRow
              title={text}
              titleNumberOfLines={0}
              subtitle={why}
              subtitleNumberOfLines={0}
            />
          </React.Fragment>
        ))}
    </View>
  )
})

/** All the practice shortfalls of an option, to read. */
function ShortfallScene({
  visible,
  lines,
  onClose
}: {
  /** Off once closed: it leaves as it came. */
  visible: boolean
  lines: ShortfallLine[]
  onClose: () => void
}): React.ReactElement {
  const theme = useTheme()
  const [count, setCount] = useState(SHORTFALLS_MORE)
  const pages = Math.ceil(Math.min(count, lines.length) / SHORTFALLS_MORE)
  // On the phones `Show more` goes only once the rows it brings have a height
  // to grow to: gone before, it would leave the list shorter for a moment, and
  // a list at its end is pulled down by as much. The first page waits for
  // nothing: the scene comes with it.
  const [laidOut, setLaidOut] = useState(1)
  const ready = Platform.OS === 'web' || laidOut >= pages
  const handleLaidOut = useCallback((page: number): void => {
    setLaidOut(most => Math.max(most, page + 1))
  }, [])
  return (
    <PickerScene
      visible={visible}
      title="Practice shortfalls"
      testID="preview-shortfalls"
      onClose={onClose}
    >
      {/* The card grows a few rows at a time and draws the rest at once, which
          would stand at its foot for a frame: each `Show more` is one row. */}
      <MotionListCard>
        {Array.from({ length: pages }).map((_, page) => (
          <ShortfallPage
            key={page}
            lines={lines}
            page={page}
            onLaidOut={handleLaidOut}
          />
        ))}
      </MotionListCard>
      <Reveal
        shown={count < lines.length || !ready}
        gapBefore={theme.rem(0.75)}
      >
        <Button
          kind="text"
          label="Show more"
          onPress={() => {
            setCount(before => before + SHORTFALLS_MORE)
          }}
        />
      </Reveal>
    </PickerScene>
  )
}

/**
 * A preview of a league's schedule, or of one it shares with the leagues of
 * its run: up to three options, each with its games and practices week by
 * week, together or a kind alone, filtered by division, team and field, its
 * fairness by division, what it couldn't meet and why it trails the
 * recommended one. Games can be rejected and added, the option recalculated, and published.
 *
 * The title and Recalculate scroll away under the header, the title handing
 * up into it; the tabs and the filter rows stay pinned under it, with
 * everything else scrolling beneath them.
 */
export function SchedulePreviewScreen({
  client,
  leagueId,
  previewId,
  onOpenPreview,
  onNotice
}: {
  client: TeamStationClient
  leagueId: string
  previewId: string
  /** Opens a recalculated preview in this one's place. */
  onOpenPreview: (previewId: string) => void
  /** Says over the page, in the app's toast, what was just done. */
  onNotice: (notice: string) => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const warning = warningCardStyles(theme)
  const [preview, setPreview] = useState<SchedulePreview>()
  // An edit's answer, or a publication's, has no practices: the page's stay.
  const takeAnswer = (answer: SchedulePreview): void => {
    setPreview(before => withPracticesOf(answer, before))
  }
  const [error, setError] = useState('')
  // What publishing did, in place of the options that go with it, and what to
  // do next.
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [revision, setRevision] = useState(0)
  const [option, setOption] = useState(0)
  const [tab, setTab] = useState<Tab>('all')
  // A tab chosen slides its page in, or with Reduce Motion on fades it in, as
  // the first page comes.
  const [turned, setTurned] = useState(false)
  const turning = useRef(false)
  const calendarBefore = useRef<CalendarRows>(undefined)
  const reduced = useMotionPreference(true)
  const [chosen, setChosen] = useState<PreviewFilter>(ALL_EVENTS)
  const [fairnessDivision, setFairnessDivision] = useState<string>()
  const adding = useKeptDialog()
  const reading = useKeptDialog()
  const [publishing, setPublishing] = useState(false)
  // The calendar's pane width. In a sideways scroller nothing caps a
  // column, so the calendar is given the pane's width, or the seven
  // narrowest columns' when that is wider, and its columns share it.
  // The calendar waits for it, read as the pane is first drawn and before
  // that is painted: drawn narrower first, it would be thousands of pixels
  // taller, and ease to its height with the buttons under it.
  const [paneWidth, setPaneWidth] = useState<number>()
  const measurePane = useCallback(
    (pane: React.ComponentRef<typeof View> | null): void => {
      const node = pane as unknown as HTMLElement | null
      if (node != null) setPaneWidth(width => width ?? node.offsetWidth)
    },
    []
  )
  // How tall the pinned tabs and filter rows are: each week's header sticks
  // just under them until the next week's header takes its place.
  const [pinnedHeight, setPinnedHeight] = useState(0)
  /** How far the weeks are scrolled sideways, together. */
  const scrollX = useRef(0)
  const begin = useLatestRequest()
  // Recalculate builds in the modal, which shows its log and its time limit.
  const scheduleBuild = useScheduleBuild(client, leagueId)
  const confirmation = useConfirmedAction(client, previewId)
  const published = preview?.status === 'published'
  const title = published ? 'Published schedule' : 'Schedule preview'
  const head = usePinnedHandoff()
  const progress = head.handoff.progress
  useHeaderHandoff(
    useMemo(
      () => (
        <HandoffView progress={progress} style={styles.headerHandoff}>
          <Text style={styles.headerTitle} numberOfLines={1}>
            {title}
          </Text>
        </HandoffView>
      ),
      [progress, styles.headerHandoff, styles.headerTitle, title]
    )
  )
  const { pinned, selectTab } = usePinnedTabs({
    head,
    ready: preview != null,
    tab,
    anchorOnRow: false
  })
  const { page, ...followed } = useFollowedPage(pinned.screen)
  useEffect(() => {
    const current = begin()
    setError('')
    client.schedulePreview(previewId).then(
      found => {
        if (!current()) return
        setPreview(found)
        setOption(found.publishedOption ?? found.edits.option)
      },
      () => {
        if (current()) setError('The preview could not load. Try again.')
      }
    )
  }, [client, previewId, revision, begin])
  // The option's events, the filter as it can be drawn with its rows, and
  // the weeks: worked out again only when the preview, the option or the
  // chosen filter changes, not on every notice, sheet or layout.
  const games = useMemo<PlannedGame[]>(() => {
    const shown = preview?.options[option]
    return preview == null || shown == null
      ? []
      : editedGames(shown, preview.edits, option)
  }, [preview, option])
  const practices = useMemo<PlannedPractice[]>(() => {
    const shown = preview?.options[option]
    return preview == null || shown == null
      ? []
      : editedPractices(shown, preview.edits, option)
  }, [preview, option])
  const { joinedTeamIds, bookedOver } = preview?.options[option] ?? {}
  const practiced = useMemo<PreviewEvent[]>(
    () => practiceEvents(practices, { joinedTeamIds, bookedOver }),
    [practices, joinedTeamIds, bookedOver]
  )
  const events = useMemo(() => {
    const played = games.map(gameEvent)
    return {
      all: [...played, ...practiced],
      games: played,
      practices: practiced
    }
  }, [games, practiced])
  const [keptWords] = useState(() => new PracticeWordsKept())
  // What each event's box says, whichever tab and filter are chosen.
  const boxes = useMemo(() => {
    if (preview == null) return undefined
    const away = awayDivisions(preview, games)
    const zone = viewerTimezone()
    const states = new Map(
      preview.published.map(game => [game.gameKey, game.state])
    )
    const known = previewPlaces(preview)
    const fields = new Map(known.map(field => [field.id, field]))
    const places = fieldLabels(known)
    const names = new Map(
      [...preview.teams, ...(preview.joinedTeams ?? [])].map(team => [
        team.id,
        team.name
      ])
    )
    /** Each division's name, in the order of the pills. */
    const divisions = divisionLabels(preview)
    const several = (preview.leagues?.length ?? 0) > 1
    // Whether a game still stands where it was placed, to be rejected.
    const stands = (state: PublishedState | undefined): boolean =>
      state === 'scheduled' || state === 'awaiting'
    const writeGame = (game: PlannedGame): GameWords => {
      const field = fields.get(game.fieldId)
      const home = names.get(game.homeTeamId) ?? 'A team'
      const visitor = names.get(game.awayTeamId) ?? 'A team'
      const awayDivision = away.get(game.key)
      const state = states.get(game.key)
      const canReject =
        preview.status === 'open' ||
        (preview.status === 'published' && stands(state))
      return {
        kind: 'game',
        key: game.key,
        time: boxTimeLabel(game, field?.timezone, zone),
        place:
          field == null
            ? ''
            : `${places.get(field.id)} · ${fieldSizeLabel(game.size)}`,
        division: several ? divisions.get(game.divisionId) : undefined,
        crossover:
          awayDivision == null
            ? undefined
            : crossoverLine(preview, game.divisionId, awayDivision, visitor),
        away: visitor,
        home,
        exhibition: game.exhibition,
        state:
          state == null || state === 'scheduled'
            ? undefined
            : STATE_LABELS[state],
        reject: canReject
          ? `Reject ${visitor} at ${home}, ${gameTimeLabel(game, field?.timezone, zone)}`
          : undefined
      }
    }
    const writePractice = (practice: PracticeEvent): PracticeWords => ({
      kind: 'practice',
      key: practice.key,
      time: boxTimeLabel(
        practice,
        fields.get(practice.fieldId)?.timezone,
        zone
      ),
      place: places.get(practice.fieldId) ?? '',
      division: several ? divisions.get(practice.divisionId) : undefined,
      teams: practice.teamIds
        .map(id => names.get(id) ?? 'A team')
        .sort(compareText),
      bookedOver:
        practice.bookedOver == null
          ? undefined
          : bookedOverWords(practice.bookedOver)
    })
    // Written as an event is first shown: a pill writes only what it adds, and
    // the answer to an edit, which changes no practice, writes none of them.
    const gameWords = new Map<string, GameWords>()
    const practiceWords = keptWords.under(
      JSON.stringify([
        zone,
        several,
        [...names],
        [...places],
        [...divisions],
        known.map(({ timezone }) => timezone)
      ]),
      preview.options[option]?.practices
    )
    const wordsOf = (event: PreviewEvent): EventWords =>
      event.kind === 'game'
        ? onceIn(gameWords, event.game.key, () => writeGame(event.game))
        : onceIn(practiceWords, event.key, () => writePractice(event))
    const settled = ({ key }: PlannedGame): string => {
      const state = states.get(key)
      return state == null || stands(state) ? '' : ` ${state}`
    }
    return { away, zone, fields, names, divisions, wordsOf, settled }
  }, [preview, option, games, keptWords])
  const view = useMemo(() => {
    if (preview == null || boxes == null) return undefined
    const { away, zone, fields, names, divisions, wordsOf, settled } = boxes
    // What is drawn and applied: the filter put back to all of a row whose
    // choice the division, the option or a reject no longer offers.
    // Fairness has none of its own, and leaves it as it is.
    const held = tab === 'fairness' ? [] : events[tab]
    const { filter, choices } =
      tab === 'fairness'
        ? { filter: chosen, choices: { teams: [], fields: [] } }
        : normalizeFilter(chosen, preview, held, away)
    const shown = filteredEvents(held, filter, away)
    return {
      filter,
      choices,
      // Fairness draws none, and reads no event's day.
      weeks:
        tab === 'fairness'
          ? []
          : calendarWeeks(shown, {
              // From the first event of any kind: a week has one number on
              // each tab.
              firstDay: weekAnchor(
                preview,
                events.all,
                filter.divisionId,
                zone,
                away
              ),
              zone
            }).map(week => weekWords(week, wordsOf, settled)),
      fields,
      names,
      // What the boxes say of where their games stand.
      standing: shown
        .flatMap(event => {
          const words = wordsOf(event)
          return words.kind === 'practice' || words.state == null
            ? []
            : [`${words.key},${words.state}`]
        })
        .join(' '),
      divisions
    }
  }, [preview, events, boxes, chosen, tab])
  // Its practice shortfalls, a line for each team and reason.
  const short = useMemo(
    () =>
      boxes == null
        ? []
        : shortfallLines(preview?.options[option]?.shortfalls ?? [], {
            team: id => boxes.names.get(id) ?? 'A team',
            division: id => boxes.divisions.get(id) ?? 'A division'
          }),
    [boxes, preview, option]
  )
  // A choice put back to all stays put back: the field whose last game was
  // rejected does not come back chosen when a game returns to it.
  if (view != null && !sameFilter(view.filter, chosen)) setChosen(view.filter)
  // Asks about the game of a box's ✕, by the page as it is when it is pressed.
  const askReject = useRef<(gameKey: string) => void>(undefined)
  const handleReject = useCallback((gameKey: string): void => {
    askReject.current?.(gameKey)
  }, [])
  // On the web a week's header is sticky under the pinned rows, within its
  // own week, so the next week's header pushes it away.
  const weekHeadTop = head.headerHeight + pinnedHeight
  const weekHeadPin = useMemo(
    () =>
      Platform.OS === 'web'
        ? webStyle({ position: 'sticky', top: weekHeadTop, zIndex: 1 })
        : undefined,
    [weekHeadTop]
  )
  const run = useCallback(async (work: () => Promise<void>): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      await work()
    } catch (failure) {
      setNotice('')
      setError(
        failure instanceof Error && failure.message !== ''
          ? failure.message
          : 'That didn’t work. Try again.'
      )
    } finally {
      setBusy(false)
    }
  }, [])
  // What stands there until the preview is read, over the bands that then
  // fade in under it as it fades out.
  const waiting = (
    <Reveal
      key="waiting"
      still
      shown={preview == null || view == null}
      boxStyle={styles.waiting}
    >
      <InPlaceFade id={error === '' ? 'loading' : 'error'}>
        {error === '' ? (
          <ActivityIndicator accessibilityLabel="Loading the preview" />
        ) : (
          <View style={styles.page}>
            <Text accessibilityRole="alert" style={styles.error}>
              {error}
            </Text>
            <Button
              label="Retry"
              onPress={() => {
                setRevision(value => value + 1)
              }}
            />
          </View>
        )}
      </InPlaceFade>
    </Reveal>
  )
  if (preview == null || view == null)
    return (
      <Screen {...pinned.screen} {...followed} wide>
        {waiting}
      </Screen>
    )
  const { filter, choices, weeks, fields, names, divisions } = view
  const teamName = (id: string): string => names.get(id) ?? 'A team'
  const open = preview.status === 'open'
  const shownOption = preview.options[option]
  const {
    rejectedGameKeys,
    addedGames,
    displacedPracticeKeys = []
  } = preview.edits
  // The viewed option's rejected games and the practices an added one took the
  // place of, still to be placed again.
  const editsHere = preview.edits.option === option
  const hasPractices = preview.options.some(
    each => each.practices != null && each.practices.length > 0
  )
  const leftOver =
    open && editsHere
      ? leftOverLine(
          rejectedGameKeys.length,
          displacedPracticeKeys.length,
          hasPractices
        )
      : ''
  const edits =
    rejectedGameKeys.length + addedGames.length + displacedPracticeKeys.length
  // Only an open preview can be recalculated; a published one lists a
  // rejected game for rescheduling instead.
  const canRecalculate = open && editsHere && edits > 0 && !busy
  // Those that play games: only they have a fairness, and games to add.
  const playing = new Set(
    preview.divisions.flatMap(({ id, playsGames }) =>
      playsGames === false ? [] : [id]
    )
  )
  const fairPills = [...divisions].flatMap(([id, label]) =>
    playing.has(id) ? [{ id, label }] : []
  )
  const fairnessDivisionId = playing.has(fairnessDivision ?? '')
    ? fairnessDivision
    : fairPills[0]?.id
  /** What it scheduled is read again by the Auto-Schedulers that show it. */
  const markChanged = (): void => {
    // A preview of one league names no others.
    for (const { id } of preview.leagues ?? [{ id: preview.leagueId }])
      markLeagueChanged(client, id)
  }
  const choose = (next: Tab): void => {
    selectTab(next)
    setTab(next)
    setTurned(true)
    turning.current = next !== 'fairness' && tab !== next
  }
  const recalculate = (): void => {
    setNotice('')
    run(async () => {
      const next = await scheduleBuild.run({
        mode: 'partial',
        fromPreviewId: preview.id,
        option,
        // This app can place them; the preview says whether any are.
        practices: true
      })
      if (next != null) onOpenPreview(next.id)
    }).catch(() => undefined)
  }
  askReject.current = gameKey => {
    const game = games.find(({ key }) => key === gameKey)
    if (game == null) return
    const field = fields.get(game.fieldId)
    const matchup = `${teamName(game.awayTeamId)} at ${teamName(game.homeTeamId)}`
    confirmation.open({
      title: 'Reject this game?',
      detail: `${matchup}, ${gameTimeLabel(game, field?.timezone)}${field == null ? '' : `, ${placeLabel(field)}`}. ${published ? 'It is listed for rescheduling.' : `Recalculate places it again; ${restStays(hasPractices)}`}`,
      label: 'Reject',
      sheetLabel: 'Reject this game',
      dismissLabel: 'Keep this game',
      run: async current => {
        const next = await client.editSchedulePreview(preview.id, {
          option,
          rejectedGameKeys: [game.key]
        })
        if (published) markChanged()
        if (!current()) return
        takeAnswer(next)
        setError('')
        onNotice(
          published
            ? 'Game rejected. It is listed for rescheduling.'
            : 'Game rejected.'
        )
      }
    })
  }
  const calendarWidth = Math.max(
    paneWidth ?? 0,
    theme.rem(7 * COLUMN_REM + 6 * COLUMN_GAP_REM)
  )
  const named = (pills: ReadonlyArray<{ id: string }>): string =>
    pills.map(({ id }) => id).join('|')
  // Another option's calendar, or another filter's, fades in whole; an event
  // that comes, goes or changes in it does so in its own week.
  const chart = [
    tab,
    option,
    filter.divisionId ?? ALL,
    filter.teamId ?? ALL,
    filter.fieldId ?? ALL,
    weeks.length === 0
  ].join('|')
  // All that can change its height: with Reduce Motion on the page's parts
  // fade as one for any of it.
  const drawn = [chart, edits, view.standing].join('|')
  const filtered = !sameFilter(filter, ALL_EVENTS)
  const failed =
    shownOption?.practicesFailed === true
      ? failedPracticesLine(open, preview.replacingPractices ?? 0)
      : ''
  // What of it is in the card, which another option's takes the place of.
  const unmetSaid = [option, failed].join('|')
  const gap = theme.rem(1)
  const offers =
    !published && preview.blocking == null && preview.options.length > 1
  // The calendar has its size, and what is under it can come with it.
  const measured = tab === 'fairness' || paneWidth != null
  const replaced = bothKinds(
    preview.replacing,
    preview.replacingPractices ?? 0,
    'upcoming game'
  )
  const about = [
    preview.mode === 'partial' ? 'Some teams placed again' : 'Every team',
    ...(replaced === '' ? [] : [`replaces ${replaced}`]),
    ...(published && preview.publishedAt != null
      ? [
          `published ${new Date(preview.publishedAt).toLocaleDateString('en', { month: 'short', day: 'numeric' })}`
        ]
      : [])
  ].join(' · ')
  return (
    <Screen {...pinned.screen} {...followed} wide>
      {waiting}
      <CardBand part={pinned.cardBand}>
        <Reveal still appear>
          <View style={styles.titleRow}>
            <Reveal resizes boxStyle={styles.titleBox}>
              <InPlaceFade id={title} hold>
                <Text accessibilityRole="header" style={styles.title}>
                  {title}
                </Text>
              </InPlaceFade>
            </Reveal>
            <EasedHolds>
              <Button
                label="Recalculate"
                kind="secondary"
                compact
                disabled={!canRecalculate}
                onPress={recalculate}
              />
            </EasedHolds>
          </View>
          <NameLine name={about} style={styles.meta} />
          <Reveal shown={preview.status === 'discarded'}>
            <Text style={styles.meta}>
              This preview was replaced by a newer one.
            </Text>
          </Reveal>
        </Reveal>
      </CardBand>

      <PillBand
        part={pinned.pillBand}
        above={[title, about, preview.status].join('|')}
      >
        <Reveal still appear glass>
          {/* Fairness has fewer rows: the band, and all under it, ease to them.
            The rows are measured at once, for the weeks' headers. Drawing the
            new rows can hold a phone for most of the ease: it plays by the
            frames drawn, from the first. */}
          <Reveal resizes paced={Platform.OS !== 'web'}>
            <View
              testID="previewPinnedRows"
              onLayout={event => {
                setPinnedHeight(event.nativeEvent.layout.height)
              }}
            >
              <PillTabs
                accessibilityLabel="Preview sections"
                tabs={TABS}
                selected={tab}
                onSelect={choose}
                size="compact"
              />
              {/* The calendar tabs share their rows, which stand still. */}
              <InPlaceFade
                id={tab === 'fairness' ? 'fairness' : 'calendar'}
                glass
              >
                <View style={styles.filterStack}>
                  {tab !== 'fairness' ? (
                    <>
                      <PillTabs
                        accessibilityLabel="Divisions"
                        size="small"
                        stacked
                        tabs={[
                          { id: ALL, label: 'All divisions' },
                          ...[...divisions].map(([id, label]) => ({
                            id,
                            label
                          }))
                        ]}
                        selected={filter.divisionId ?? ALL}
                        onSelect={id => {
                          setChosen({
                            ...filter,
                            divisionId: id === ALL ? null : id
                          })
                        }}
                      />
                      {/* Other pills come with other games: with Reduce Motion on,
                    their row fades as one, as the calendar does. */}
                      <CardSwap holds={named(choices.teams)} glass>
                        <PillTabs
                          accessibilityLabel="Teams"
                          size="small"
                          stacked
                          tabs={[
                            { id: ALL, label: 'All teams' },
                            ...choices.teams
                          ]}
                          selected={filter.teamId ?? ALL}
                          onSelect={id => {
                            setChosen({
                              ...filter,
                              teamId: id === ALL ? null : id
                            })
                          }}
                        />
                      </CardSwap>
                      <CardSwap holds={named(choices.fields)} glass>
                        <PillTabs
                          accessibilityLabel="Fields"
                          size="small"
                          stacked
                          tabs={[
                            { id: ALL, label: 'All fields' },
                            ...choices.fields
                          ]}
                          selected={filter.fieldId ?? ALL}
                          onSelect={id => {
                            setChosen({
                              ...filter,
                              fieldId: id === ALL ? null : id
                            })
                          }}
                        />
                      </CardSwap>
                    </>
                  ) : (
                    fairnessDivisionId != null && (
                      <PillTabs
                        accessibilityLabel="Fairness divisions"
                        size="small"
                        stacked
                        tabs={fairPills}
                        selected={fairnessDivisionId}
                        onSelect={setFairnessDivision}
                      />
                    )
                  )}
                </View>
              </InPlaceFade>
            </View>
          </Reveal>
        </Reveal>
      </PillBand>

      <TabPages
        sticky
        page={tab}
        index={TABS.findIndex(item => item.id === tab)}
      >
        <PinnedContent key={tab} part={pinned.content}>
          <Reveal still appear={reduced || !turned} glass={offers}>
            {/* A line above moves all of the page, an option what is under it. */}
            <CardSwap
              holds={[error, notice, preview.status].join('|')}
              stays
              glass={offers}
            >
              <View style={styles.page}>
                <Line text={error} role="alert" style={styles.error} />
                {/* It comes as the options go: later, what is under both would
                  go up, then back down. */}
                <Line text={notice} paced style={styles.notice} />
                {preview.blocking != null ? (
                  <View style={warning.card} testID="preview-blocking">
                    <Text style={warning.text}>
                      No schedule fits: {preview.blocking}.
                    </Text>
                  </View>
                ) : (
                  <>
                    {/* These and Publish go in a render that draws the whole
                      calendar again, which holds up a phone's ease. */}
                    <Reveal
                      shown={offers}
                      holdsPage
                      paced={Platform.OS !== 'web'}
                      gapAfter={gap}
                      glass
                    >
                      <PillTabs
                        accessibilityLabel="Options"
                        tabs={preview.options.map((_, index) => ({
                          id: String(index),
                          label:
                            index === 0
                              ? 'Option 1 · Recommended'
                              : `Option ${index + 1}`
                        }))}
                        selected={String(option)}
                        onSelect={id => {
                          setOption(Number(id))
                        }}
                      />
                    </Reveal>
                    <CardSwap
                      holds={[drawn, fairnessDivisionId, leftOver].join('|')}
                    >
                      <View style={styles.page}>
                        <Reveal
                          resizes
                          shown={
                            shownOption != null &&
                            shownOption.reasons.length > 0
                          }
                          gapAfter={gap}
                          testID="preview-reasons"
                        >
                          <InPlaceFade id={String(option)}>
                            <View style={styles.section}>
                              <SectionHeader title="Why not Option 1" />
                              {shownOption?.reasons.map(reason => (
                                <Text key={reason} style={styles.body}>
                                  {reason}
                                </Text>
                              ))}
                            </View>
                          </InPlaceFade>
                        </Reveal>
                        <Reveal
                          resizes
                          shown={
                            shownOption != null &&
                            (shownOption.unmet.length > 0 ||
                              failed !== '' ||
                              short.length > 0)
                          }
                          gapAfter={gap}
                        >
                          <InPlaceFade id={unmetSaid}>
                            <View style={styles.section}>
                              <SectionHeader title="What couldn’t be met" />
                              <View style={warning.card} testID="preview-unmet">
                                {shownOption?.unmet.map(unmet => (
                                  <View
                                    key={`${unmet.divisionId}|${unmet.message}`}
                                    style={styles.section}
                                  >
                                    <Text style={warning.text}>
                                      {/* A group's line names the group itself. */}
                                      {unmet.groupId == null &&
                                        `${divisions.get(unmet.divisionId) ?? 'A division'}: `}
                                      {unmet.message}.
                                    </Text>
                                    <Text style={warning.detail}>
                                      Why: {unmet.cause}.
                                    </Text>
                                  </View>
                                ))}
                                {failed !== '' && (
                                  <Text style={warning.text}>{failed}</Text>
                                )}
                                {short
                                  .slice(0, SHORTFALLS_SHOWN)
                                  .map(({ key, text, why }) => (
                                    <View
                                      key={key}
                                      style={styles.section}
                                      testID="preview-shortfall"
                                    >
                                      <Text style={warning.text}>{text}</Text>
                                      <Text style={warning.detail}>{why}</Text>
                                    </View>
                                  ))}
                              </View>
                              {/* Under the card, for the theme's own colour. */}
                              {short.length > SHORTFALLS_SHOWN && (
                                <Button
                                  kind="text"
                                  label={`Show all ${short.length} shortfalls`}
                                  onPress={reading.handleOpen}
                                />
                              )}
                            </View>
                          </InPlaceFade>
                        </Reveal>
                        {tab !== 'fairness' ? (
                          <View
                            ref={measurePane}
                            onLayout={event => {
                              setPaneWidth(event.nativeEvent.layout.width)
                            }}
                          >
                            {paneWidth != null && (
                              <Reveal resizes swaps>
                                <InPlaceFade id={chart}>
                                  {weeks.length === 0 ? (
                                    <Text style={styles.meta}>
                                      {filtered
                                        ? `No ${HOLDS[tab]} match these filters.`
                                        : `No ${HOLDS[tab]} in this schedule.`}
                                    </Text>
                                  ) : (
                                    <HeldTogether held={busy} faint={0.4}>
                                      <PreviewCalendar
                                        weeks={weeks}
                                        width={calendarWidth}
                                        scrollX={scrollX}
                                        turning={turning}
                                        before={calendarBefore}
                                        page={page}
                                        headPin={weekHeadPin}
                                        onReject={handleReject}
                                      />
                                    </HeldTogether>
                                  )}
                                </InPlaceFade>
                              </Reveal>
                            )}
                          </View>
                        ) : fairnessDivisionId == null ? (
                          <Text style={styles.meta}>
                            No games in this schedule.
                          </Text>
                        ) : (
                          shownOption != null && (
                            <Reveal resizes swaps>
                              <InPlaceFade
                                id={`${option}|${fairnessDivisionId}`}
                              >
                                <ListCard>
                                  {shownOption.fairness
                                    .filter(
                                      row =>
                                        row.divisionId === fairnessDivisionId
                                    )
                                    .map(row => (
                                      <View
                                        key={`${row.divisionId}:${row.teamId}`}
                                        style={styles.row}
                                        accessibilityLabel={`${teamName(row.teamId)}: ${fairnessLine(row)}`}
                                      >
                                        <Text style={styles.rowTitle}>
                                          {teamName(row.teamId)}
                                        </Text>
                                        <Text style={styles.rowDetail}>
                                          {fairnessLine(row)}
                                        </Text>
                                      </View>
                                    ))}
                                </ListCard>
                              </InPlaceFade>
                            </Reveal>
                          )
                        )}
                        {measured && (
                          <EasedHolds>
                            {(tab === 'all' || tab === 'games') &&
                              playing.size > 0 &&
                              (open || published) && (
                                <Button
                                  label="Add game"
                                  kind="secondary"
                                  disabled={busy}
                                  onPress={adding.handleOpen}
                                />
                              )}
                            <Line below text={leftOver} style={styles.meta} />
                            <Reveal
                              shown={open && shownOption != null}
                              holdsPage
                              paced={Platform.OS !== 'web'}
                              gapBefore={gap}
                            >
                              <Button
                                label="Publish this option"
                                busy={publishing}
                                disabled={busy}
                                onPress={() => {
                                  setPublishing(true)
                                  run(async () => {
                                    const result =
                                      await client.publishSchedulePreview(
                                        preview.id,
                                        option
                                      )
                                    markChanged()
                                    takeAnswer(result.preview)
                                    setNotice(publishedLine(result))
                                  })
                                    .catch(() => undefined)
                                    .finally(() => {
                                      setPublishing(false)
                                    })
                                }}
                              />
                            </Reveal>
                          </EasedHolds>
                        )}
                      </View>
                    </CardSwap>
                  </>
                )}
              </View>
            </CardSwap>
          </Reveal>
        </PinnedContent>
      </TabPages>
      <PinnedSpacer part={pinned.spacer} />
      {confirmation.sheet}
      {scheduleBuild.modal}
      {reading.opening > 0 && (
        <ShortfallScene
          key={reading.opening}
          visible={reading.visible}
          lines={short}
          onClose={reading.handleClose}
        />
      )}
      {adding.opening > 0 && (
        <AddGameSheet
          key={adding.opening}
          visible={adding.visible}
          preview={preview}
          practices={open ? practices : NO_PRACTICES}
          busy={busy}
          onCancel={adding.handleClose}
          onAdd={game => {
            run(async () => {
              const next = await client.editSchedulePreview(preview.id, {
                option,
                addedGames: [game]
              })
              if (published) markChanged()
              takeAnswer(next)
              adding.handleClose()
              if (published) {
                onNotice('Game added and proposed.')
                return
              }
              const before = new Set(editsHere ? displacedPracticeKeys : [])
              const left = (next.edits.displacedPracticeKeys ?? []).filter(
                key => !before.has(key)
              ).length
              onNotice(
                left === 0
                  ? 'Game added.'
                  : `Game added. ${plural(left, 'practice')} left the schedule to make room for it.`
              )
            }).catch(() => undefined)
          }}
        />
      )}
    </Screen>
  )
}

const NO_PRACTICES: PlannedPractice[] = []

/** Add game's lists that open as a page over its form. */
type Listing = 'division' | 'home' | 'away' | 'field'

const LIST_TITLES: Record<Listing, string> = {
  division: 'Division',
  home: 'Home team',
  away: 'Away team',
  field: 'Field'
}

/**
 * The form for a game added by hand: teams, field, size, date and time. In a
 * division, the visitor is one of its teams, or of those it is grouped with;
 * in a group, the teams are of two of its divisions.
 */
function AddGameSheet({
  visible,
  preview: whole,
  practices,
  busy,
  onAdd,
  onCancel
}: {
  /** Off once closed: it leaves as it came. */
  visible: boolean
  preview: SchedulePreview
  /** Those the game can take the place of; none once it is published. */
  practices: PlannedPractice[]
  busy: boolean
  onAdd: (game: {
    divisionId: string
    homeTeamId: string
    awayTeamId: string
    exhibition: boolean
    fieldId: string
    size: FieldSize
    startAt: string
    endAt: string
  }) => void
  onCancel: () => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  // Its divisions that play games: it offers no other, alone or in a group.
  const preview = useMemo(
    () => ({
      ...whole,
      divisions: whole.divisions.filter(
        ({ playsGames }) => playsGames !== false
      )
    }),
    [whole]
  )
  const scopes = useMemo(() => gameScopes(preview), [preview])
  const [scopeId, setScopeId] = useState(scopes[0]?.id)
  const [home, setHome] = useState<GameTeam>()
  const [away, setAway] = useState<GameTeam>()
  const [fieldId, setFieldId] = useState<string>()
  const [size, setSize] = useState<FieldSize>()
  const [date, setDate] = useState<string>()
  const [time, setTime] = useState<string>()
  const [exhibition, setExhibition] = useState(false)
  const [listing, setListing] = useState<Listing>()
  const [sizing, setSizing] = useState(false)
  const dating = useKeptDialog()
  const timing = useKeptDialog()
  const scope = scopes.find(item => item.id === scopeId)
  // Filed in the home team's division, which gives its length and fields.
  const filedIn =
    scope?.crosses === true ? home?.divisionId : scope?.divisionIds[0]
  const division = preview.divisions.find(item => item.id === filedIn)
  const field = preview.fields.find(item => item.id === fieldId)
  const slot = useMemo(() => {
    if (
      division == null ||
      home == null ||
      away == null ||
      home.teamId === away.teamId ||
      field == null ||
      date == null ||
      time == null
    )
      return undefined
    // The field's local time, as the engine places games.
    const start = wallInstant(date, time, field.timezone)
    return {
      divisionId: division.id,
      homeTeamId: home.teamId,
      awayTeamId: away.teamId,
      fieldId: field.id,
      startAt: new Date(start).toISOString(),
      endAt: new Date(start + division.gameMinutes * 60000).toISOString()
    }
  }, [division, home, away, field, date, time])
  // The practices it would take off the schedule, as the server finds them.
  const warnings = useMemo(() => {
    if (slot == null || practices.length === 0) return []
    const { sharedCoaches = [] } = whole
    const zones = new Map(
      previewPlaces(whole).map(({ id, timezone }) => [id, timezone])
    )
    const names = new Map(whole.teams.map(({ id, name }) => [id, name]))
    return displacementLines(
      displacedBy(slot, practices, {
        buffers: Object.fromEntries(
          whole.divisions.flatMap(({ id, bufferMinutes }) =>
            bufferMinutes == null ? [] : [[id, bufferMinutes]]
          )
        ),
        fieldZones: Object.fromEntries(zones),
        sharedCoaches
      }),
      slot,
      {
        sharedCoaches,
        team: id => names.get(id) ?? 'A team',
        time: practice => boxTimeLabel(practice, zones.get(practice.fieldId))
      }
    )
  }, [slot, practices, whole])
  /** Clears a field the game can no longer be on. */
  const keepField = (next: GameScope, nextHome: GameTeam | undefined): void => {
    if (fieldId == null || playsOn(preview, next, nextHome, fieldId)) return
    setFieldId(undefined)
    setSize(undefined)
  }
  const chooseHome = (next: GameTeam): void => {
    if (scope == null) return
    setHome(next)
    if (
      away != null &&
      !awayTeams(preview, scope, next).some(({ id }) => id === away.id)
    )
      setAway(undefined)
    keepField(scope, next)
  }
  const teamChoices = (
    teams: GameTeam[],
    chosen: GameTeam | undefined,
    choose: (team: GameTeam) => void
  ): ChoicePageProps['choices'] =>
    teams.map(team => ({
      id: team.id,
      label: team.label,
      detail: team.detail,
      selected: team.id === chosen?.id,
      onPress: () => {
        choose(team)
      }
    }))
  const choicesOf = (list: Listing): ChoicePageProps['choices'] => {
    if (scope == null) return []
    switch (list) {
      case 'division':
        return scopes.map(item => ({
          id: item.id,
          label: item.label,
          detail: item.detail,
          selected: item.id === scopeId,
          onPress: () => {
            setScopeId(item.id)
            setHome(undefined)
            setAway(undefined)
            keepField(item, undefined)
          }
        }))
      case 'home':
        return teamChoices(homeTeams(preview, scope), home, chooseHome)
      case 'away':
        return teamChoices(awayTeams(preview, scope, home), away, setAway)
      case 'field':
        return preview.fields
          .filter(item => playsOn(preview, scope, home, item.id))
          .map(item => ({
            id: item.id,
            label: placeLabel(item),
            selected: item.id === fieldId,
            onPress: () => {
              setFieldId(item.id)
              setSize(item.sizes.length === 1 ? item.sizes[0] : undefined)
            }
          }))
    }
  }
  const row = (
    label: string,
    value: string,
    onPress: () => void
  ): React.ReactElement => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${label}: ${value}`}
      style={styles.formRow}
      onPress={onPress}
    >
      <Text style={styles.rowTitle}>{label}</Text>
      <InPlaceFade id={value} anchor="end" hold style={styles.formValue}>
        <Text style={[styles.rowDetail, styles.formWords]}>{value}</Text>
      </InPlaceFade>
    </Pressable>
  )
  const opens = (list: Listing) => () => {
    setListing(list)
  }
  const closeList = (): void => {
    setListing(undefined)
  }
  const note =
    field == null
      ? 'The date and start are local to the field you choose.'
      : `The date and start are local to ${placeWhere(field)}.`
  return (
    <PickerDialog
      visible={visible}
      // Back leaves the page over the form first.
      onClose={listing == null ? onCancel : closeList}
      maxWidthRem={32}
      cover={
        listing == null ? undefined : (
          <ChoicePage
            // Another row's list starts at its top.
            key={listing}
            testID="add-game-choices"
            title={LIST_TITLES[listing]}
            choices={choicesOf(listing)}
            wraps
            onClose={closeList}
          />
        )
      }
    >
      <View style={styles.dialog}>
        <Text accessibilityRole="header" style={styles.dialogTitle}>
          Add game
        </Text>
        <ListCard>
          {row('Division', scope?.label ?? 'Choose', opens('division'))}
          {row('Home', home?.label ?? 'Choose', opens('home'))}
          {row('Away', away?.label ?? 'Choose', opens('away'))}
          {row(
            'Field',
            field == null ? 'Choose' : placeLabel(field),
            opens('field')
          )}
          {row('Size', size == null ? 'Choose' : fieldSizeLabel(size), () => {
            // A field says which sizes there are.
            if (field != null) setSizing(true)
          })}
          {row('Date', date ?? 'Choose', dating.handleOpen)}
          {row(
            'Start',
            time == null ? 'Choose' : clockLabel(time),
            timing.handleOpen
          )}
          <Reveal resizes>
            <InPlaceFade id={note} hold>
              <Text style={styles.formNote}>{note}</Text>
            </InPlaceFade>
          </Reveal>
          <CheckRow
            label="Exhibition game"
            checked={exhibition}
            onToggle={() => {
              setExhibition(value => !value)
            }}
          />
        </ListCard>
        <WarningLines
          testID="add-game-warnings"
          gap={theme.rem(DIALOG_GAP_REM)}
          lines={warnings}
        />
        <EasedHolds>
          <Button
            label="Add this game"
            disabled={slot == null || size == null || busy}
            onPress={() => {
              if (slot != null && size != null)
                onAdd({ ...slot, exhibition, size })
            }}
          />
        </EasedHolds>
        <Button label="Cancel" kind="text" onPress={onCancel} />
      </View>
      <ChoiceSheet
        title="Size"
        visible={sizing}
        choices={(field?.sizes ?? []).map(item => ({
          label: fieldSizeLabel(item),
          onPress: () => {
            setSize(item)
          }
        }))}
        onClose={() => {
          setSizing(false)
        }}
      />
      {dating.opening > 0 && (
        <PickerDialog visible={dating.visible} onClose={dating.handleClose}>
          <CalendarPicker
            key={dating.opening}
            value={date ?? new Date().toISOString().slice(0, 10)}
            onChoose={chosen => {
              setDate(chosen)
              dating.handleClose()
            }}
            onCancel={dating.handleClose}
          />
        </PickerDialog>
      )}
      {timing.opening > 0 && (
        <PickerDialog visible={timing.visible} onClose={timing.handleClose}>
          <TimePicker
            key={timing.opening}
            value={time ?? '18:00'}
            onChoose={chosen => {
              setTime(chosen)
              timing.handleClose()
            }}
            onCancel={timing.handleClose}
          />
        </PickerDialog>
      )}
    </PickerDialog>
  )
}

/** The narrowest a day's column gets before the weeks scroll sideways. */
const COLUMN_REM = 6.75
const COLUMN_GAP_REM = 0.375
/** The least a row of events is tall. */
const ROW_REM = 5
/** Under a week. */
const WEEK_GAP_REM = 1.25
/** Between a box's lines. */
const BOX_GAP_REM = 0.125
/** Between the parts of Add game's form. */
const DIALOG_GAP_REM = 0.75

const columnOf = (theme: Theme): ViewStyle => ({
  flexGrow: 1,
  flexShrink: 1,
  flexBasis: theme.rem(1),
  minWidth: 0
})

const getStyles = cacheStyles((theme: Theme) => ({
  page: {
    gap: theme.rem(1),
    // The last button's shadow, which the page's edge would cut off.
    paddingBottom: theme.rem(theme.spaceSmRem)
  },
  // Over the bands, which are painted, as it fades out.
  waiting: { zIndex: 4, elevation: 10, shadowColor: 'transparent' },
  section: { gap: theme.rem(0.5) },
  headerHandoff: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const
  },
  headerTitle: {
    color: theme.headerTextColor,
    fontFamily: theme.boldTextFont,
    fontSize: theme.rem(1.125),
    fontWeight: '700' as const
  },
  titleRow: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: theme.rem(0.75)
  },
  titleBox: { flex: 1 },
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
  body: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.primaryTextColor
  },
  error: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.dangerColor
  },
  notice: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.primaryTextColor
  },
  // The small rows' targets reach 6 above the first pill and below the
  // last, so those targets are 44 tall too.
  filterStack: {
    paddingVertical: theme.rem(0.375)
  },
  row: {
    paddingHorizontal: theme.rem(1),
    paddingVertical: theme.rem(0.625),
    gap: theme.rem(0.25)
  },
  rowTitle: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.primaryTextColor
  },
  rowDetail: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.8125),
    color: theme.secondaryTextColor
  },
  // The weeks, one under another. Each week's columns share the pane's
  // width, or scroll sideways together on a phone.
  weekGap: { paddingBottom: theme.rem(WEEK_GAP_REM) },
  week: { gap: theme.rem(COLUMN_GAP_REM) },
  // The page shows through nowhere: rows scroll under a stuck header.
  weekHead: {
    gap: theme.rem(COLUMN_GAP_REM),
    paddingVertical: theme.rem(0.25),
    backgroundColor: theme.backgroundColor
  },
  weekRows: { gap: theme.rem(COLUMN_GAP_REM) },
  weekTitle: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.primaryTextColor
  },
  weekRow: {
    flexDirection: 'row' as const,
    gap: theme.rem(COLUMN_GAP_REM)
  },
  // A day's column. Each starts from the same width, past what its borders
  // take, so an empty one, which has some, is no wider than the rest.
  cell: columnOf(theme),
  // A day with no event in a row, as tall as the row.
  emptyCell: {
    ...columnOf(theme),
    minHeight: theme.rem(ROW_REM),
    borderRadius: theme.rem(0.5),
    borderWidth: 1,
    borderStyle: 'dashed' as const,
    borderColor: theme.defaultBorderColor
  },
  dayHeader: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.6875),
    color: theme.secondaryTextColor,
    textAlign: 'center' as const
  },
  box: {
    flex: 1,
    borderRadius: theme.rem(0.5),
    backgroundColor: theme.cardBackgroundColor,
    borderWidth: 1,
    borderColor: theme.defaultBorderColor,
    padding: theme.rem(0.5),
    gap: theme.rem(BOX_GAP_REM)
  },
  // Room on the right for the ✕ drawn over the box's corner.
  boxTop: {
    flexDirection: 'row' as const,
    alignItems: 'flex-start' as const,
    gap: theme.rem(0.25),
    paddingRight: theme.rem(1.5)
  },
  boxTime: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.8125),
    color: theme.primaryTextColor
  },
  // Across a game's top row, up to the room for its ✕.
  boxTimeBeside: { flex: 1 },
  boxDetail: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.75),
    color: theme.secondaryTextColor
  },
  // The home team, with an exhibition game's EXH at the box's bottom right.
  boxBottom: {
    flexDirection: 'row' as const,
    alignItems: 'flex-end' as const,
    gap: theme.rem(0.25)
  },
  boxHome: { flex: 1 },
  boxTeam: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.75),
    color: theme.primaryTextColor
  },
  // Black with white letters in every theme, so it reads as a tag.
  exhibition: {
    backgroundColor: '#000000',
    borderRadius: theme.radiusPill,
    paddingHorizontal: theme.rem(0.375),
    paddingVertical: theme.rem(0.0625)
  },
  exhibitionText: {
    fontFamily: theme.boldTextFont,
    fontSize: theme.rem(0.625),
    fontWeight: '700' as const,
    color: '#FFFFFF'
  },
  // A 44-point target around a small glyph, reaching into the box's padding
  // so it does not push the box taller.
  reject: {
    position: 'absolute' as const,
    top: 0,
    right: 0,
    width: theme.rem(2.75),
    height: theme.rem(2.75),
    alignItems: 'center' as const,
    justifyContent: 'center' as const
  },
  rejectGlyph: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(1.25),
    lineHeight: theme.rem(1.25),
    color: theme.dangerColor
  },
  formRow: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'space-between' as const,
    gap: theme.rem(0.75),
    minHeight: theme.rem(3),
    paddingHorizontal: theme.rem(1),
    // Room over and under three lines or more; fewer fit the least height.
    paddingVertical: theme.rem(0.375)
  },
  // A long value wraps beside its label.
  formValue: { flexShrink: 1 },
  formWords: { textAlign: 'right' as const },
  dialog: { gap: theme.rem(DIALOG_GAP_REM), padding: theme.rem(1) },
  formNote: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.8125),
    color: theme.secondaryTextColor,
    paddingHorizontal: theme.rem(1),
    paddingVertical: theme.rem(0.5)
  },
  dialogTitle: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(1.125),
    color: theme.primaryTextColor
  }
}))
