import React, {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import {
  ActivityIndicator,
  type LayoutChangeEvent,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type ViewStyle
} from 'react-native'
import Animated, {
  cancelAnimation,
  Easing,
  FadeIn,
  makeMutable,
  ReduceMotion,
  type SharedValue,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import type { GameDetail, TeamStationClient } from '../../common/api'
import type { GameSocket } from '../../common/gameSocket'
import { Button } from '../components/Button'
import { ButtonIcon } from '../components/ButtonIcon'
import { ChangingPart } from '../components/ChangingPart'
import { ContentEase } from '../components/contentEase'
import { Emblem } from '../components/Emblem'
import { clippingOn, leastHeightOn } from '../components/Expanding'
import { InPlaceFade } from '../components/InPlaceFade'
import { PersonEmblem } from '../components/PersonEmblem'
import {
  FADE_EASE,
  FADE_OUT_MS,
  fromFirstFrame
} from '../components/presenceMotion'
import { type LeavingEntry, Reveal, useLeaving } from '../components/Reveal'
import { SlideSlot } from '../components/SlideSlot'
import { useManyChanged } from '../components/useManyChanged'
import { lstrings, plural, sprintf } from '../locales/strings'
import { MembershipAccess } from '../screens/MembershipAccess'
import { pillPadding } from '../theme/pill'
import { cacheStyles, useTheme } from '../theme/ThemeContext'
import type { Theme } from '../theme/types'
import {
  type HalfInning,
  type HalfSummary,
  type PlayLine,
  type PlayRow,
  playsStream
} from './playsStream'
import { usePlays } from './usePlays'

export interface PlaysTabProps {
  client: TeamStationClient
  game: Pick<
    GameDetail,
    | 'id'
    | 'status'
    | 'nonMemberView'
    | 'homeTeamId'
    | 'awayTeamId'
    | 'homeTeamName'
    | 'awayTeamName'
  >
  /** null while the session is still being restored. */
  signedIn: boolean | null
  onSignIn: () => void
  /** The stream's layout, which changes as lines are added or opened. */
  onLayout?: (event: LayoutChangeEvent) => void
  /** The viewer opened or shut a stored line. */
  onToggleLine?: (atBatIndex: number) => void
  /** The game socket, to follow the plays as they are scored. */
  socket?: Pick<GameSocket, 'subscribe'>
  /** The stream has nothing to show, or has something again. */
  onEmpty?: (empty: boolean) => void
  /** Nothing is all it shows: plays that went have faded out. */
  onGone?: (gone: boolean) => void
}

/**
 * A game's Plays tab: one column of its at-bats, oldest first, grouped by
 * half-inning with a summary line closing each half that has ended. Each line
 * opens into the pitches of its at-bat; the at-bat in progress is always
 * open. On a game being scored the plays follow the game socket. What an Undo,
 * a reopen or an End Game takes out shrinks away where it stood, and words
 * that change cross-fade.
 *
 * A viewer who may not read the plays — signed out, or a member of neither
 * team — is shown how to become a member instead, and nothing is asked for.
 */
export function PlaysTab(props: PlaysTabProps): React.ReactElement {
  const { client, game, signedIn } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const mayRead = signedIn === true && !game.nonMemberView
  const { read, retry } = usePlays({
    client,
    gameId: game.id,
    enabled: mayRead,
    socket: props.socket
  })
  const photos = useRosterPhotos(
    client,
    [game.awayTeamId, game.homeTeamId],
    mayRead
  )
  const [open, setOpen] = useState<ReadonlySet<number>>(() => new Set())
  // Read by each piece as it mounts (`Settled`): set after each commit, so
  // what the first ready commit draws counts as drawn with the stream, and
  // a stream drawn again after a loading one counts as drawn afresh.
  const settled = useRef(false)
  const drawn = read.state === 'ready'
  useEffect(() => {
    settled.current = drawn
  })
  const onToggleLine = useRef(props.onToggleLine)
  onToggleLine.current = props.onToggleLine
  // The same function on every render, so a tap redraws only its line.
  const toggle = useCallback((atBatIndex: number): void => {
    onToggleLine.current?.(atBatIndex)
    setOpen(current => {
      const next = new Set(current)
      if (next.has(atBatIndex)) next.delete(atBatIndex)
      else next.add(atBatIndex)
      return next
    })
  }, [])
  const halves = useMemo(
    () =>
      read.state === 'ready'
        ? playsStream({
            plays: read.plays,
            currentPlay: read.currentPlay,
            away: { name: game.awayTeamName },
            home: { name: game.homeTeamName },
            final: game.status === 'final'
          })
        : [],
    [read, game.awayTeamName, game.homeTeamName, game.status]
  )

  const { onEmpty } = props
  const empty = drawn && halves.length === 0
  useLayoutEffect(() => {
    onEmpty?.(empty)
  }, [empty, onEmpty])

  if (signedIn === null)
    return (
      <View style={styles.centre}>
        <ActivityIndicator
          accessibilityLabel="Loading session"
          color={theme.primaryTextColor}
        />
      </View>
    )
  if (!mayRead)
    return (
      <View style={styles.column} testID="plays-members-only">
        <MembershipAccess
          key={`${game.id}:${signedIn}`}
          client={client}
          signedIn={signedIn}
          resource="plays"
          teams={[
            { id: game.homeTeamId, name: game.homeTeamName },
            { id: game.awayTeamId, name: game.awayTeamName }
          ]}
          onSignIn={props.onSignIn}
        />
      </View>
    )
  if (read.state === 'loading')
    return (
      <View style={styles.centre} testID="plays-loading">
        <ActivityIndicator
          accessibilityLabel="Loading plays"
          color={theme.primaryTextColor}
        />
      </View>
    )
  if (read.state === 'failed')
    return (
      <View style={[styles.column, styles.failed]} testID="plays-failed">
        <Text accessibilityRole="alert" style={styles.failedText}>
          {lstrings.plays_unavailable}
        </Text>
        <Button
          label={lstrings.plays_retry}
          onPress={retry}
          style={{ alignSelf: 'center' }}
        />
      </View>
    )

  return (
    <View style={styles.stream} testID="plays-stream" onLayout={props.onLayout}>
      <Settled.Provider value={settled}>
        <Halves
          halves={halves}
          open={open}
          photos={photos}
          onToggle={toggle}
          onGone={props.onGone}
          styles={styles}
          theme={theme}
        />
      </Settled.Provider>
    </View>
  )
}

type StreamLook = Pick<
  HalfProps,
  'open' | 'photos' | 'onToggle' | 'styles' | 'theme'
>

const keyOfHalf = (half: HalfInning): string => half.key

/**
 * The halves, and a word when there is none. When the last of them go
 * together the stream stands as it was and fades out, and only then gives
 * way: shrinking, it would carry the page under a reader of it up and down.
 */
function Halves(
  props: StreamLook & {
    halves: readonly HalfInning[]
    onGone: PlaysTabProps['onGone']
  }
): React.ReactElement {
  const { halves, onGone, ...look } = props
  const none = halves.length === 0
  const last = useRef(halves)
  /** The stream has gone, or was never there. */
  const [out, setOut] = useState(none)
  if (!none && out) setOut(false)
  const going = none && !out
  useLayoutEffect(() => {
    if (!none) last.current = halves
  })
  useLayoutEffect(() => {
    onGone?.(out)
    return () => {
      if (out) onGone?.(false)
    }
  }, [out, onGone])
  const opacity = useSharedValue(1)
  useEffect(() => {
    if (out) return
    opacity.value = fromFirstFrame(
      withTiming(going ? 0 : 1, FADE_AWAY, done => {
        if (done === true && going) scheduleOnRN(setOut, true)
      })
    )
  }, [going, opacity, out])
  const fading = useAnimatedStyle(() => ({ opacity: opacity.value }))
  const drawn = going ? last.current : halves
  const many = useManyChanged(useMemo(() => wordsOf(drawn), [drawn]))
  const stream = <Stream halves={drawn} {...look} />
  return (
    <>
      {!out && (
        <Animated.View
          testID="plays-halves"
          aria-hidden={going}
          style={[going && { pointerEvents: 'none' }, fading]}
        >
          {/*
            Every line an import's reopen words again, as one: each part of
            each would otherwise fade, and each line ease its height.
          */}
          <InPlaceFade id={String(many)}>
            {many === 0 ? stream : <DrawnAfresh>{stream}</DrawnAfresh>}
          </InPlaceFade>
        </Animated.View>
      )}
      <Reveal still shown={out} testID="plays-none">
        <Text style={look.styles.none}>{lstrings.scoring_no_plays}</Text>
      </Reveal>
    </>
  )
}

/** What each line of the stream, and each summary, says. */
function wordsOf(halves: readonly HalfInning[]): ReadonlyMap<string, string> {
  const words = new Map<string, string>()
  for (const half of halves) {
    for (const line of half.lines)
      words.set(
        `${half.key} ${keyOfLine(line)}`,
        [
          line.icon,
          line.label,
          line.outcome,
          line.sentence,
          line.newOuts,
          line.detail,
          line.score
        ].join('\n')
      )
    if (half.summary != null)
      words.set(`${half.key} summary`, summaryText(half.summary))
  }
  return words
}

/** A stream of its own: what its first draw holds is there, not arriving. */
function DrawnAfresh(props: { children: React.ReactNode }): React.ReactElement {
  const settled = useRef(false)
  useEffect(() => {
    settled.current = true
  }, [])
  return <Settled.Provider value={settled}>{props.children}</Settled.Provider>
}

/**
 * How many halves at the stream's end an Undo or a reopen is expected to
 * reach: the one being played or played last, and the one before it.
 */
const REACHED = 2

/** The halves, one that goes shrinking away in its place. */
function Stream(
  props: StreamLook & { halves: readonly HalfInning[] }
): React.ReactElement {
  const { halves, ...look } = props
  const { entries, gone } = useLeaving(halves, keyOfHalf)
  return (
    <>
      {entries.map(({ key, item, shown }, index) => (
        <Half
          key={key}
          {...look}
          half={item}
          reached={index >= entries.length - REACHED}
          shown={shown}
          onGone={gone}
        />
      ))}
    </>
  )
}

/** As `FADE_OUT`. */
const FADE_AWAY = {
  duration: FADE_OUT_MS,
  easing: FADE_EASE,
  reduceMotion: ReduceMotion.Never
}

/**
 * False while the stream draws for the first time, then true until it is
 * drawn afresh (a read again after a sign-in): what mounts once it is true
 * (a line, a change, a half, the first pitch of an at-bat in progress)
 * arrived live and opens into place, where what is drawn with the stream is
 * simply there. A ref, read once by each piece as it mounts, so turning it
 * on draws nothing again.
 */
const Settled = createContext<{ readonly current: boolean }>({ current: false })

/**
 * How a new piece of the stream arrives: it fades in, over the time its
 * room opens (`Smooth`), or with Reduce Motion on, in a short cross-fade.
 * Only opacity: a layout transition on the web scales a box from its old
 * size, which draws a growing line squashed.
 */
interface StreamMotion {
  entering: FadeIn
  reduced: boolean
}

function useStreamMotion(): StreamMotion {
  const reduced = useReducedMotion()
  return useMemo(
    () => ({
      entering: reduced
        ? FadeIn.duration(120).reduceMotion(ReduceMotion.Never)
        : FadeIn.duration(OPEN_MS),
      reduced
    }),
    [reduced]
  )
}

/** Whether the stream had been drawn when the calling piece mounted. */
function useArrivedLive(): boolean {
  const settled = useContext(Settled)
  const [arrived] = useState(() => settled.current)
  return arrived
}

/**
 * A view and a text that fade in when they arrive live, and are plain
 * otherwise: what is drawn with the stream carries no animation at all.
 * Which one a piece is is fixed when it mounts.
 */
const PlainView = View as unknown as typeof Animated.View
const PlainText = Text as unknown as typeof Animated.Text
function pieces(live: boolean): {
  View: typeof Animated.View
  Text: typeof Animated.Text
} {
  return live
    ? { View: Animated.View, Text: Animated.Text }
    : { View: PlainView, Text: PlainText }
}

/** 0 to 1, whatever a timing's first frame gives. */
function unit(value: number): number {
  'worklet'
  return Math.min(1, Math.max(0, value))
}

/**
 * A height that is set at once or eased to, run on the UI thread. It eases
 * a 0 to 1 progress between two heights, never the height itself: a
 * timing's first frame can fall outside its range, which would draw a box
 * shorter than where it starts.
 */
interface EasedHeight {
  from: SharedValue<number>
  to: SharedValue<number>
  done: SharedValue<number>
}

function useEasedHeight(initial: number): EasedHeight {
  const from = useSharedValue(initial)
  const to = useSharedValue(initial)
  const done = useSharedValue(1)
  return useMemo(() => ({ from, to, done }), [from, to, done])
}

/** The height drawn now. */
function heightOf(eased: EasedHeight): number {
  'worklet'
  return (
    eased.from.value +
    (eased.to.value - eased.from.value) * unit(eased.done.value)
  )
}

function setHeight(eased: EasedHeight, value: number): void {
  eased.from.value = value
  eased.to.value = value
  eased.done.value = 1
}

/** Eases from the height drawn now to `value` over `OPEN_MS`. */
function easeHeight(eased: EasedHeight, value: number): void {
  eased.from.value = heightOf(eased)
  eased.to.value = value
  eased.done.value = 0
  eased.done.value = fromFirstFrame(
    withTiming(1, {
      duration: OPEN_MS,
      easing: Easing.out(Easing.cubic),
      reduceMotion: ReduceMotion.Never
    })
  )
}

/**
 * Content whose height eases to each size it takes, so what is below it
 * moves down or up rather than jumping: a line that is stored, corrected or
 * inserted above the at-bat in progress. Drawn with the stream, it is simply
 * there; arriving later, it opens from nothing. A width change (the window
 * resized) is not a change of the content, and takes its new height at once;
 * so does every change with Reduce Motion on, where a new piece fades in.
 *
 * Only what can still change is wrapped (`Live`): the half being played and
 * what arrives after the first draw. The content stays in the flow (views
 * do not shrink), clipped to the box's height while that eases.
 *
 * Once its piece can no longer change (`still`: its half is over, or a
 * header has opened), the box lets go: it takes the content's own height
 * when the last ease ends, and measures nothing more, so a resize measures
 * only the half being played.
 */
function Smooth(props: {
  still: boolean
  children: React.ReactNode
}): React.ReactElement {
  const reduced = useReducedMotion()
  const ease = useContext(ContentEase)
  // Fixed at mount: drawn with the stream, it is there at its own height.
  const grows = useArrivedLive()
  const height = useEasedHeight(grows ? 0 : -1)
  const fade = useSharedValue(grows && reduced ? 0 : 1)
  const still = useSharedValue(props.still)
  const width = useRef<number | undefined>(undefined)
  // The box needs its first measure even when it mounts still.
  const [measured, setMeasured] = useState(false)
  const wasStill = useRef(props.still)
  useEffect(() => {
    if (wasStill.current === props.still) return
    wasStill.current = props.still
    still.value = props.still
    // Changing again (an undo reopened its half): the next measure is
    // taken as it is, from whatever the box drew while it was let go.
    if (!props.still) height.to.value = -1
  }, [props.still, still, height])
  // As a `Reveal` cuts: the phones measure what stands in a box of no height as
  // nothing, and it would never open.
  const { overflow: cut } = clippingOn(Platform.OS)
  const thinnest = leastHeightOn(Platform.OS)
  const style = useAnimatedStyle(() =>
    height.to.value < 0 ||
    (still.value && height.to.value > 0 && height.done.value >= 1)
      ? { height: 'auto', overflow: 'visible', opacity: unit(fade.value) }
      : {
          height: Math.max(heightOf(height), thinnest),
          overflow: cut,
          opacity: unit(fade.value)
        }
  )
  const onLayout = (event: LayoutChangeEvent): void => {
    const layout = event.nativeEvent.layout
    const across = layout.width
    const turned =
      width.current != null && Math.abs(across - width.current) > 0.5
    width.current = across
    if (!measured) setMeasured(true)
    if (layout.height === height.to.value) return
    const first = height.to.value <= 0
    if ((first && !grows) || reduced || turned || height.to.value < 0) {
      setHeight(height, layout.height)
      if (first && grows && reduced)
        fade.value = fromFirstFrame(
          withTiming(1, {
            duration: 120,
            reduceMotion: ReduceMotion.Never
          })
        )
      return
    }
    ease?.(layout.height - heightOf(height), OPEN_MS)
    easeHeight(height, layout.height)
  }
  return (
    <Animated.View style={style}>
      <View onLayout={props.still && measured ? undefined : onLayout}>
        {props.children}
      </View>
    </Animated.View>
  )
}

/**
 * `Smooth` for a piece that can still change, decided when it mounts;
 * `still` once it no longer can.
 */
function Live(props: {
  live: boolean
  still: boolean
  children: React.ReactNode
}): React.ReactElement {
  const [live] = useState(props.live)
  return live ? (
    <Smooth still={props.still}>{props.children}</Smooth>
  ) : (
    <>{props.children}</>
  )
}
/** A batter as the rosters know them: their account and their picture. */
interface RosterFace {
  userId: string
  avatarUrl: string | null
}

/** Gumbo id → account and picture, from both teams' rosters; a refused read gives none. */
function useRosterPhotos(
  client: Pick<TeamStationClient, 'roster'>,
  teamIds: string[],
  enabled: boolean
): ReadonlyMap<number, RosterFace> {
  const [photos, setPhotos] = useState<ReadonlyMap<number, RosterFace>>(
    () => new Map()
  )
  const key = teamIds.join(',')
  useEffect(() => {
    if (!enabled) return
    let live = true
    Promise.all(
      key.split(',').map(async teamId => {
        try {
          return await client.roster(teamId)
        } catch {
          return []
        }
      })
    )
      .then(rosters => {
        if (!live) return
        const next = new Map<number, RosterFace>()
        for (const entry of rosters.flat())
          if (entry.gumboId != null)
            next.set(entry.gumboId, {
              userId: entry.userId,
              avatarUrl: entry.avatarUrl
            })
        setPhotos(next)
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [client, key, enabled])
  return photos
}

type Styles = ReturnType<typeof getStyles>

interface HalfProps {
  half: HalfInning
  open: ReadonlySet<number>
  photos: ReadonlyMap<number, RosterFace>
  onToggle: (atBatIndex: number) => void
  styles: Styles
  theme: Theme
  /** Near enough to the stream's end to change; read as it mounts alone. */
  reached: boolean
  /** Still in the stream. */
  shown: boolean
  onGone: (key: string) => void
}

/**
 * A half, a line or a summary, in a `Reveal` if it may come, go or take
 * another height: one that arrived live, or `moves`, decided as it mounts. All
 * others are drawn plain, so that a long game stands in no more moving boxes
 * than a short one, and one of them that does go goes at once.
 */
function Piece(props: {
  moves: boolean
  shown: boolean
  onGone: () => void
  children: React.ReactNode
}): React.ReactElement | null {
  const { shown, onGone, children } = props
  const arrived = useArrivedLive()
  const [moves] = useState(props.moves || arrived)
  const ended = useRef(onGone)
  ended.current = onGone
  useLayoutEffect(() => {
    if (!moves && !shown) ended.current()
  }, [moves, shown])
  if (moves)
    return (
      <Reveal shown={shown} onGone={onGone}>
        {children}
      </Reveal>
    )
  return shown ? <>{children}</> : null
}

/** A line of a half, or the figures that close it. */
type HalfPiece = PlayLine | { kind: 'summary'; key: string; text: string }

const keyOfLine = (line: HalfPiece): string => `${line.kind}-${line.key}`

/** Drawn again only when what it shows changed, as `Line` is. */
const Half = memo(function Half(props: HalfProps): React.ReactElement {
  const { half, styles, onGone } = props
  const motion = useStreamMotion()
  const arrived = useArrivedLive()
  const { View: HalfView } = pieces(arrived)
  const [moves] = useState(props.reached || arrived)
  // The half being played, whose lines can still change in place.
  const playing = half.summary == null
  const items = useMemo<HalfPiece[]>(
    () =>
      half.summary == null
        ? half.lines
        : [
            ...half.lines,
            { kind: 'summary', key: half.key, text: summaryText(half.summary) }
          ],
    [half]
  )
  const { entries, gone } = useLeaving(items, keyOfLine)
  const piece = ({
    key,
    item,
    shown
  }: LeavingEntry<HalfPiece>): React.ReactElement => {
    return (
      <Piece
        key={key}
        moves={moves}
        shown={shown}
        onGone={() => {
          gone(key)
        }}
      >
        {item.kind === 'summary' ? (
          <Summary halfKey={item.key} text={item.text} styles={styles} />
        ) : (
          <Line
            line={item}
            // The at-bat in progress shows its pitches as they come; once
            // stored it is an ordinary line, shut unless the viewer opened it.
            open={
              item.inProgress ||
              (item.expandable && props.open.has(item.atBatIndex))
            }
            face={
              item.batter.gumboId == null
                ? undefined
                : props.photos.get(item.batter.gumboId)
            }
            playing={playing}
            moves={moves}
            onToggle={props.onToggle}
            styles={styles}
            theme={props.theme}
          />
        )}
      </Piece>
    )
  }
  return (
    <Piece
      moves={moves}
      shown={props.shown}
      onGone={() => {
        onGone(half.key)
      }}
    >
      <HalfView
        style={styles.half}
        testID={`plays-half-${half.key}`}
        entering={arrived ? motion.entering : undefined}
      >
        <HalfHeader
          label={half.label}
          battingTeam={half.battingTeam}
          styles={styles}
        />
        {entries.map(piece)}
      </HalfView>
      {/* The gap under it, which opens with a half that arrives. */}
      <Live live={arrived} still>
        <View style={styles.halfGap} />
      </Live>
    </Piece>
  )
}, sameHalfProps)

function sameHalfProps(a: HalfProps, b: HalfProps): boolean {
  // `reached` is read as it mounts alone.
  return (
    a.shown === b.shown &&
    a.photos === b.photos &&
    a.onToggle === b.onToggle &&
    a.onGone === b.onGone &&
    a.styles === b.styles &&
    a.theme === b.theme &&
    samePlain(a.half, b.half) &&
    (a.open === b.open ||
      b.half.lines.every(
        ({ atBatIndex }) => a.open.has(atBatIndex) === b.open.has(atBatIndex)
      ))
  )
}

/**
 * A half's heading. It does not change once drawn, so it is drawn again
 * only when its words or the theme do; arriving live, it opens and then
 * holds still.
 */
const HalfHeader = memo(function HalfHeader(props: {
  label: string
  battingTeam: string
  styles: Styles
}): React.ReactElement {
  const { styles } = props
  const arrived = useArrivedLive()
  return (
    <Live live={arrived} still>
      <View style={styles.halfHeader} accessibilityRole="header">
        {/* A long team name wraps, as Box score's headings do. */}
        <Text style={styles.halfTitle}>
          <Text style={styles.halfLabel}>{props.label}</Text>
          <Text style={styles.halfTeam}>{`  ${props.battingTeam}`}</Text>
        </Text>
      </View>
    </Live>
  )
})

/** A half's figures once it is over, drawn again only when they change. */
const Summary = memo(function Summary(props: {
  halfKey: string
  text: string
  styles: Styles
}): React.ReactElement {
  const motion = useStreamMotion()
  const arrived = useArrivedLive()
  const { View: SummaryView } = pieces(arrived)
  return (
    <Live live={arrived} still>
      <SummaryView
        style={props.styles.summary}
        testID={`plays-summary-${props.halfKey}`}
        entering={arrived ? motion.entering : undefined}
      >
        <ChangingPart id={props.text}>
          <Text style={props.styles.summaryText}>{props.text}</Text>
        </ChangingPart>
      </SummaryView>
    </Live>
  )
})

/** `Runs: 1, Hits: 2, Errors: 0, Left on base: 1`, leaving out what is unknown. */
export function summaryText(summary: HalfSummary): string {
  const parts: string[] = []
  if (summary.runs != null)
    parts.push(sprintf(lstrings.plays_half_runs, summary.runs))
  if (summary.hits != null)
    parts.push(sprintf(lstrings.plays_half_hits, summary.hits))
  if (summary.errors != null)
    parts.push(sprintf(lstrings.plays_half_errors, summary.errors))
  if (summary.leftOnBase != null)
    parts.push(sprintf(lstrings.plays_half_left_on_base, summary.leftOnBase))
  return parts.join(lstrings.plays_half_joiner)
}

/** How long the pitches take to open, and to shut. */
export const OPEN_MS = 260
export const SHUT_MS = 200

/**
 * A line's openness, 0 shut to 1 open, run on the UI thread: the pitches'
 * height and the chevron's turn both follow it. With Reduce Motion on it
 * only cross-fades.
 */
function useOpenness(
  open: boolean,
  /** It opens in the frame that draws it: its line eases the room (its `Reveal`). */
  atOnce: boolean
): {
  /** Made the first time the line opens: a shut line holds none. */
  progress: SharedValue<number> | undefined
  shown: boolean
  reduced: boolean
} {
  const reduced = useReducedMotion()
  const [progress, setProgress] = useState<SharedValue<number> | undefined>(
    () => (open ? makeMutable(1) : undefined)
  )
  if (open && progress == null) setProgress(makeMutable(atOnce ? 1 : 0))
  useEffect(
    () => () => {
      if (progress != null) cancelAnimation(progress)
    },
    [progress]
  )
  // The pitches stay drawn while they shut, then go.
  const [shown, setShown] = useState(open)
  if (open && !shown) setShown(true)
  useLayoutEffect(() => {
    if (open && atOnce && progress != null) progress.value = 1
  }, [open, atOnce, progress])
  // The openness a line mounts with is already where it is: only a change
  // after that moves it.
  const was = useRef(open)
  useEffect(() => {
    if (was.current === open || progress == null) return
    was.current = open
    if (open) {
      if (atOnce) return
      progress.value = withTiming(1, {
        duration: reduced ? 120 : OPEN_MS,
        easing: Easing.out(Easing.cubic),
        // Reduce Motion asks for the cross-fade, not for no change at all.
        reduceMotion: ReduceMotion.Never
      })
      return
    }
    progress.value = withTiming(
      0,
      {
        duration: reduced ? 100 : SHUT_MS,
        easing: Easing.in(Easing.cubic),
        reduceMotion: ReduceMotion.Never
      },
      finished => {
        if (finished === true) scheduleOnRN(setShown, false)
      }
    )
  }, [open, atOnce, reduced, progress])
  return { progress, shown, reduced }
}

/** Out of the flow, so that they are measured whole however far they are open. */
const APART: ViewStyle = { position: 'absolute', left: 0, right: 0, top: 0 }

/**
 * The opened pitches of a line: their height grows from nothing to what
 * they measure, pushing the lines below down as it goes, and shrinks back.
 * A pitch added while open (the at-bat in progress) grows it the same way.
 */
function Disclosure(props: {
  progress: SharedValue<number>
  /** Open, or shutting: the openness follows it. */
  open: boolean
  reduced: boolean
  /** The pitches arrive open (an at-bat in progress gets its first pitch). */
  arrivesOpen: boolean
  /**
   * They stand at their height from their first draw and only fade in: their
   * line eases the room, and its words' change with it, as one.
   */
  there: boolean
  children: React.ReactNode
}): React.ReactElement {
  const { progress, reduced } = props
  const settled = useContext(Settled)
  const ease = useContext(ContentEase)
  // Fixed at mount: drawn with the stream, the pitches are simply there.
  const [there] = useState(props.there)
  const [grows] = useState(
    () => settled.current && props.arrivesOpen && !props.there
  )
  const height = useEasedHeight(0)
  // With Reduce Motion on, pitches arriving open fade in instead.
  const fade = useSharedValue(there || (grows && reduced) ? 0 : 1)
  const style = useAnimatedStyle(() => {
    const open = unit(progress.value)
    const full = heightOf(height)
    if (there && full === 0) return { height: 'auto', opacity: fade.value }
    return reduced
      ? { height: open > 0 ? full : 0, opacity: open * unit(fade.value) }
      : { height: full * open, opacity: unit(fade.value) }
  })
  useLayoutEffect(() => {
    if (there)
      fade.value = fromFirstFrame(
        withTiming(1, { duration: 160, reduceMotion: ReduceMotion.Never })
      )
  }, [there, fade])
  // A shut, or an open of pitches already measured, is told as it starts.
  const wasOpen = useRef(props.open)
  useEffect(() => {
    if (wasOpen.current === props.open) return
    wasOpen.current = props.open
    const full = heightOf(height)
    if (reduced || full <= 0) return
    const now = unit(progress.value)
    if (props.open) ease?.(full * (1 - now), OPEN_MS)
    else ease?.(-full * now, SHUT_MS)
  }, [props.open, reduced, progress, height, ease])
  return (
    <Animated.View style={[{ overflow: 'hidden' }, style]}>
      <View
        style={!there && APART}
        onLayout={event => {
          const measured = event.nativeEvent.layout.height
          if (measured === height.to.value) return
          // The first measure of pitches drawn with the stream, or opened
          // by the viewer (the openness grows those), is taken as it is.
          // Pitches added later, or arriving open, grow to it.
          const first = height.to.value === 0
          if (first && !grows) {
            setHeight(height, measured)
            const now = unit(progress.value)
            if (!there && !reduced && now < 1)
              ease?.(measured * (1 - now), OPEN_MS)
            return
          }
          if (reduced) {
            // The list takes its new height at once. Only pitches that
            // arrive open fade in as a whole; a pitch added to a drawn list
            // fades in on its own (`Row`), and the pitches above stay still.
            setHeight(height, measured)
            if (first)
              fade.value = fromFirstFrame(
                withTiming(1, {
                  duration: 120,
                  reduceMotion: ReduceMotion.Never
                })
              )
            return
          }
          ease?.((measured - heightOf(height)) * unit(progress.value), OPEN_MS)
          easeHeight(height, measured)
        }}
      >
        {props.children}
      </View>
    </Animated.View>
  )
}

/**
 * The line's disclosure chevron: turned by the openness while the line is
 * open or shutting, and still (pointing right) otherwise, so a shut line
 * runs nothing on the UI thread for it.
 */
function Chevron(props: {
  progress: SharedValue<number> | undefined
  moving: boolean
  color: string
}): React.ReactElement {
  const icon = (
    <ButtonIcon name="chevron_right" size={CHEVRON_REM} color={props.color} />
  )
  return props.moving && props.progress != null ? (
    <TurningChevron progress={props.progress}>{icon}</TurningChevron>
  ) : (
    icon
  )
}

function TurningChevron(props: {
  progress: SharedValue<number>
  children: React.ReactNode
}): React.ReactElement {
  const { progress } = props
  const style = useAnimatedStyle(() => ({
    transform: [{ rotate: `${unit(progress.value) * 90}deg` }]
  }))
  return <Animated.View style={style}>{props.children}</Animated.View>
}

/** `Harbor Hawks 2, Canyon Owls 1`: both bold, the side that scored green. */
function ScoreLine(props: {
  line: PlayLine
  styles: Styles
}): React.ReactElement {
  const { line, styles } = props
  const sides = line.scoreSides
  return (
    <ChangingPart id={line.score ?? null}>
      <Text
        style={styles.score}
        testID="plays-scoring"
        accessibilityLabel={`${lstrings.plays_scoring}: ${line.score}`}
      >
        {sides == null
          ? line.score
          : sides.map((side, index) => (
              <Text
                key={index}
                style={side.scored ? styles.scoreScored : undefined}
              >
                {`${index === 0 ? '' : ', '}${side.name} ${side.runs}`}
              </Text>
            ))}
      </Text>
    </ChangingPart>
  )
}

/**
 * What a line says, whose words can change on any line: a reopened game's
 * plays are written again. A line that is not `Live` eases the height they
 * then take, where it `moves`, by the `Reveal` it is in in a browser, and by a
 * box of its own here on the phones; elsewhere it takes it at once.
 */
function Words(props: {
  live: boolean
  moves: boolean
  children: React.ReactNode
}): React.ReactElement {
  return props.live || !props.moves || Platform.OS === 'web' ? (
    <>{props.children}</>
  ) : (
    <Reveal resizes>{props.children}</Reveal>
  )
}

interface LineProps {
  line: PlayLine
  open: boolean
  face: RosterFace | undefined
  /** In the half being played, so the line can still change in place. */
  playing: boolean
  /** In a half that stands in moving boxes, which is so for good. */
  moves: boolean
  onToggle: (atBatIndex: number) => void
  styles: Styles
  theme: Theme
}

/**
 * One line of the stream. `playsStream` builds every line again on each
 * change, so a line is drawn again only when what it shows changed: a
 * pitch redraws the at-bat in progress, not the game.
 */
const Line = memo(function Line(props: LineProps): React.ReactElement {
  const { line, open, face, playing, moves, onToggle, styles, theme } = props
  return line.kind === 'change' ? (
    <ChangeLine line={line} playing={playing} moves={moves} styles={styles} />
  ) : (
    <AtBatLine
      line={line}
      open={open}
      face={face}
      playing={playing}
      moves={moves}
      onToggle={onToggle}
      styles={styles}
      theme={theme}
    />
  )
}, sameLineProps)

function sameLineProps(a: LineProps, b: LineProps): boolean {
  return (
    a.open === b.open &&
    a.face === b.face &&
    a.playing === b.playing &&
    a.onToggle === b.onToggle &&
    a.styles === b.styles &&
    a.theme === b.theme &&
    samePlain(a.line, b.line)
  )
}

/** Deep equality of plain data (objects, arrays and primitives). */
export function samePlain(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a == null || b == null)
    return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const ak = Object.keys(a)
  const bk = Object.keys(b)
  if (ak.length !== bk.length) return false
  const ar = a as Record<string, unknown>
  const br = b as Record<string, unknown>
  return ak.every(key => key in br && samePlain(ar[key], br[key]))
}

function ChangeLine(
  props: Pick<LineProps, 'line' | 'playing' | 'moves' | 'styles'>
): React.ReactElement {
  const { line, styles } = props
  const icon = line.icon ?? 'sports_baseball'
  const motion = useStreamMotion()
  const arrived = useArrivedLive()
  const [live] = useState(() => arrived || props.playing)
  const { View: LineView } = pieces(arrived)
  return (
    <LineView
      style={styles.line}
      testID={`plays-change-${line.key}`}
      entering={arrived ? motion.entering : undefined}
    >
      <Live live={live} still={!props.playing}>
        <Words live={live} moves={props.moves}>
          <View style={styles.lineRow}>
            <ChangingPart id={icon} style={styles.lineFace}>
              <Emblem
                icon={icon}
                fallback=""
                shape="circle"
                size={EMBLEM_REM}
              />
            </ChangingPart>
            <View style={styles.lineText}>
              <ChangingPart id={line.label ?? ''}>
                <Text style={styles.changeLabel}>{line.label}</Text>
              </ChangingPart>
              <ChangingPart id={line.sentence}>
                <Text style={[styles.sentence, styles.below]}>
                  {line.sentence}
                </Text>
              </ChangingPart>
            </View>
          </View>
        </Words>
      </Live>
    </LineView>
  )
}

/**
 * A live line's chevron: its room opens as the at-bat is stored, and can then
 * be opened. It is as large as `ButtonIcon` draws one at the phone's text size.
 * Once open it is the chevron and no more, as on a stored line, until an Undo
 * shuts it.
 */
function ChevronRoom(props: {
  open: boolean
  theme: Theme
  children: React.ReactNode
}): React.ReactElement {
  const { theme } = props
  const size = theme.rem(CHEVRON_REM) * useWindowDimensions().fontScale
  const [stood, setStood] = useState(false)
  const open = useRef(props.open)
  useLayoutEffect(() => {
    open.current = props.open
    // The slot, drawn open again in this commit, shuts in the next.
    if (!props.open) setStood(false)
  }, [props.open])
  const opened = useCallback(() => {
    setStood(open.current)
  }, [])
  if (stood && props.open) return <>{props.children}</>
  return (
    <SlideSlot
      shown={props.open || stood}
      onOpened={opened}
      width={size + theme.rem(theme.cardContentInsetRem)}
    >
      {props.children}
    </SlideSlot>
  )
}

function AtBatLine(props: LineProps): React.ReactElement {
  const { line, open, styles, theme } = props
  const motion = useStreamMotion()
  const arrived = useArrivedLive()
  // Can still change in place: arrived live, in the half being played, or
  // the at-bat in progress. Its height then eases as its pieces come (a pill
  // when it is stored, an out, a score), each fading in.
  const [live] = useState(() => arrived || props.playing || line.inProgress)
  // A stored at-bat a reopen puts back in progress: in a browser its line eases
  // to the height its words and its pitches take together (its `Reveal`).
  const there = Platform.OS === 'web' && !live && line.inProgress
  const { progress, shown, reduced } = useOpenness(open, there)
  const { View: LineView } = pieces(arrived)
  const outs =
    line.newOuts == null
      ? null
      : plural(line.newOuts, lstrings.plays_outs_one, lstrings.plays_outs_other)
  const toggles = line.expandable && !line.inProgress
  const lead =
    line.lead != null && line.sentence.startsWith(line.lead) ? line.lead : ''
  const sentence = (
    <Text style={styles.sentence}>
      {lead === '' ? (
        line.sentence
      ) : (
        <>
          <Text style={styles.lead}>{lead}</Text>
          {line.sentence.slice(lead.length)}
        </>
      )}
    </Text>
  )
  const chevron = (
    <View style={styles.chevron}>
      <Chevron
        progress={progress}
        moving={open || shown}
        color={theme.secondaryTextColor}
      />
    </View>
  )
  // They stay while the last of them goes.
  const pitches = useLingering(line.rows.length > 0, OPEN_MS)
  const body = (
    <View style={styles.lineRow}>
      <View style={styles.lineFace}>
        {line.noBatter === true ? (
          // Nobody batted: the words keep their place beside the tiles.
          <View testID="plays-no-batter" style={styles.noBatter} />
        ) : (
          <PersonEmblem
            // A batter the rosters do not know is the theme's untinted tile.
            userId={props.face?.userId ?? ''}
            name={line.batter.name}
            size={EMBLEM_REM}
            uri={props.face?.avatarUrl}
          />
        )}
      </View>
      <View style={styles.lineText}>
        {/* Who is batting stands where the result will, and fades there. */}
        <ChangingPart id={line.inProgress ? line.sentence : line.outcome}>
          {line.inProgress ? (
            sentence
          ) : (
            <View style={styles.outcome} testID="plays-outcome">
              <Text style={styles.outcomeText}>{line.outcome}</Text>
            </View>
          )}
        </ChangingPart>
        <ChangingPart id={line.inProgress ? null : `${lead}|${line.sentence}`}>
          {sentence}
        </ChangingPart>
        <ChangingPart id={outs}>
          <Text style={[styles.outs, styles.below]} testID="plays-outs">
            {outs}
          </Text>
        </ChangingPart>
        <ChangingPart id={line.detail}>
          <Text style={[styles.detail, styles.below]} testID="plays-detail">
            {line.detail}
          </Text>
        </ChangingPart>
        <ScoreLine line={line} styles={styles} />
      </View>
      {live ? (
        <ChevronRoom open={toggles} theme={theme}>
          {chevron}
        </ChevronRoom>
      ) : (
        toggles && chevron
      )}
    </View>
  )
  return (
    <LineView
      style={styles.line}
      testID={`plays-line-${line.atBatIndex}`}
      entering={arrived ? motion.entering : undefined}
    >
      <Live live={live} still={!(props.playing || line.inProgress)}>
        <Words live={live} moves={props.moves}>
          {/* One parent, whether it opens or not: storing an at-bat keeps it. */}
          <Pressable
            accessible={toggles}
            focusable={toggles}
            disabled={!toggles}
            // The browser draws a button as another element, which would drop
            // what fades in it as the at-bat is stored: one that will open is
            // a button from the first, disabled until it can.
            accessibilityRole={toggles || live ? 'button' : undefined}
            accessibilityState={toggles ? { expanded: open } : undefined}
            aria-expanded={toggles ? open : undefined}
            onPress={() => {
              props.onToggle(line.atBatIndex)
            }}
          >
            {body}
          </Pressable>
        </Words>
      </Live>
      {pitches && shown && progress != null && (
        // The at-bat in progress is open in the same disclosure it keeps
        // once stored, so storing it never redraws its pitches.
        <Disclosure
          progress={progress}
          open={open}
          reduced={reduced}
          // The at-bat in progress: its pitches are open from the moment they come.
          arrivesOpen={line.inProgress}
          there={there}
        >
          <Rows
            rows={line.rows}
            atBatIndex={line.atBatIndex}
            styles={styles}
            // With Reduce Motion on, the list does not grow: a pitch added
            // to it fades in.
            entering={reduced ? motion.entering : undefined}
          />
        </Disclosure>
      )}
    </LineView>
  )
}

/** On, and for `ms` after it turns off. */
function useLingering(on: boolean, ms: number): boolean {
  const [lingers, setLingers] = useState(on)
  if (on && !lingers) setLingers(true)
  useEffect(() => {
    if (on) return
    const timer = setTimeout(() => {
      setLingers(false)
    }, ms)
    return () => {
      clearTimeout(timer)
    }
  }, [on, ms])
  return lingers
}

interface PlacedRow {
  key: string
  row: PlayRow
}
const keyOfRow = (placed: PlacedRow): string => placed.key

/**
 * A line's pitches. Those it opens with are simply there (the disclosure
 * moves them as a whole); only a pitch added while open gets `entering`. One
 * taken back fades out while the disclosure takes its room.
 */
function Rows(props: {
  rows: readonly PlayRow[]
  atBatIndex: number
  styles: Styles
  entering?: StreamMotion['entering']
}): React.ReactElement {
  const { rows, styles } = props
  const [first] = useState(rows.length)
  const items = useMemo(
    () => rows.map((row, index) => ({ key: `${row.kind}-${index}`, row })),
    [rows]
  )
  const { entries, gone } = useLeaving(items, keyOfRow)
  return (
    <View
      style={rows.length > 0 && styles.rows}
      testID={`plays-rows-${props.atBatIndex}`}
    >
      {entries.map(({ key, item, shown }, index) => (
        <Reveal
          key={key}
          still
          shown={shown}
          onGone={() => {
            gone(key)
          }}
        >
          <View style={index > 0 && styles.rowBelow}>
            <Row
              row={item.row}
              styles={styles}
              entering={index >= first ? props.entering : undefined}
            />
          </View>
        </Reveal>
      ))}
    </View>
  )
}

function Row(props: {
  row: PlayRow
  styles: Styles
  entering?: StreamMotion['entering']
}): React.ReactElement {
  const { row, styles, entering } = props
  const { View: RowView } = pieces(entering != null)
  if (row.kind === 'event')
    return (
      <RowView entering={entering}>
        <ChangingPart id={row.description}>
          <Text style={styles.eventRow}>{row.description}</Text>
        </ChangingPart>
      </RowView>
    )
  const details = [
    row.balls == null || row.strikes == null
      ? null
      : `${row.balls}-${row.strikes}`,
    row.speed == null
      ? null
      : sprintf(lstrings.plays_pitch_speed, Math.round(row.speed)),
    row.pitchType ?? null,
    row.exitVelocity == null
      ? null
      : sprintf(lstrings.plays_exit_velocity, Math.round(row.exitVelocity))
  ]
    .filter(part => part != null)
    .join(' · ')
  return (
    <RowView style={styles.pitchRow} testID="plays-pitch" entering={entering}>
      <Text style={styles.pitchNumber}>{row.pitchNumber}</Text>
      <View style={styles.pitchText}>
        <ChangingPart id={row.call}>
          <Text style={styles.pitchCall}>{row.call}</Text>
        </ChangingPart>
        <ChangingPart id={details}>
          <Text style={styles.meta}>{details}</Text>
        </ChangingPart>
      </View>
    </RowView>
  )
}

/** The batter's tile and a change line's icon tile, in rem. */
const EMBLEM_REM = 2.75

/** A line's chevron. */
const CHEVRON_REM = 1.25

/** The height of a play's result pill, its outline included. */
const OUTCOME_PILL_REM = 1.5

/** The size of the words in a play's result pill. */
const OUTCOME_TEXT_REM = 0.9
/**
 * The width of a vertical stem of the bold face, as a share of its size
 * (Space Grotesk Bold's `l` is 126 of 1000 units; the dark theme's
 * Quicksand Bold, 120): the pill's outline is drawn this thick, so it
 * matches the bold words it holds.
 */
const BOLD_STEM_EM = 0.126

const getStyles = cacheStyles((theme: Theme) =>
  StyleSheet.create({
    centre: {
      alignItems: 'center',
      justifyContent: 'center',
      padding: theme.rem(1)
    },
    // One column at every width, centred at reading width.
    column: {
      width: '100%',
      maxWidth: theme.rem(theme.maxContentWidthRem),
      alignSelf: 'center',
      gap: theme.rem(theme.spaceMdRem),
      paddingBottom: theme.rem(1)
    },
    // Each half brings the gap under it (`halfGap`), so that it comes
    // and goes with it.
    stream: {
      width: '100%',
      maxWidth: theme.rem(theme.maxContentWidthRem),
      alignSelf: 'center',
      paddingBottom: theme.rem(1 - theme.spaceMdRem)
    },
    halfGap: { height: theme.rem(theme.spaceMdRem) },
    // As the page's other empty sections say it.
    none: {
      alignSelf: 'center',
      color: theme.secondaryTextColor,
      fontFamily: theme.regularTextFont,
      fontSize: theme.rem(1),
      maxWidth: theme.rem(22),
      padding: theme.rem(0.75),
      textAlign: 'center'
    },
    failed: { padding: theme.rem(1), alignItems: 'center' },
    failedText: {
      color: theme.primaryTextColor,
      fontFamily: theme.semiBoldTextFont,
      fontSize: theme.rem(1),
      textAlign: 'center'
    },
    half: {
      borderWidth: 1,
      borderColor: theme.defaultBorderColor,
      borderRadius: theme.rem(theme.radiusRem),
      backgroundColor: theme.cardBackgroundColor,
      overflow: 'hidden'
    },
    halfHeader: {
      paddingHorizontal: theme.rem(theme.cardContentInsetRem),
      paddingVertical: theme.rem(theme.spaceSmRem),
      backgroundColor: theme.playsHalfBackground
    },
    halfTitle: {
      color: theme.playsHalfTextColor,
      fontSize: theme.rem(1.25)
    },
    halfLabel: {
      color: theme.playsHalfTextColor,
      fontFamily: theme.boldTextFont,
      fontWeight: '700',
      fontSize: theme.rem(1.25)
    },
    halfTeam: {
      color: theme.playsHalfTextColor,
      fontFamily: theme.regularTextFont,
      fontWeight: '400',
      fontSize: theme.rem(1.25)
    },
    line: {},
    lineRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      paddingHorizontal: theme.rem(theme.cardContentInsetRem),
      paddingVertical: theme.rem(theme.spaceMdRem),
      minHeight: 48
    },
    noBatter: { width: theme.rem(EMBLEM_REM) },
    lineFace: { paddingRight: theme.rem(theme.cardContentInsetRem) },
    // Each of its pieces, and the chevron beside it, brings its own gap, so
    // that the gap comes and goes with it.
    lineText: { flex: 1, minWidth: 0 },
    below: { marginTop: theme.rem(theme.spaceSmRem) },
    chevron: { paddingLeft: theme.rem(theme.cardContentInsetRem) },
    outcome: {
      alignSelf: 'flex-start',
      marginBottom: theme.rem(theme.spaceSmRem),
      // As thick as the bold words inside it: Space Grotesk Bold's stem,
      // in whole points, since a browser floors a fractional border.
      borderWidth: Math.max(
        1,
        Math.round(theme.rem(OUTCOME_TEXT_REM) * BOLD_STEM_EM)
      ),
      borderColor: theme.playsOutcomeColor,
      borderRadius: theme.radiusPill,
      // The shell's own height, and its ends' padding from it.
      height: theme.rem(OUTCOME_PILL_REM),
      justifyContent: 'center',
      paddingHorizontal: pillPadding(theme.rem(OUTCOME_PILL_REM))
    },
    outcomeText: {
      color: theme.playsOutcomeColor,
      fontFamily: theme.boldTextFont,
      fontWeight: '700',
      fontSize: theme.rem(OUTCOME_TEXT_REM)
    },
    sentence: {
      color: theme.primaryTextColor,
      fontFamily: theme.regularTextFont,
      fontSize: theme.rem(1.05),
      // Whole points, so lines stack on whole pixels and the stream lays
      // out the same on every run.
      lineHeight: Math.round(theme.rem(1.45))
    },
    lead: { fontFamily: theme.boldTextFont, fontWeight: '700' },
    outs: {
      color: theme.cardDangerColor,
      fontFamily: theme.boldTextFont,
      fontWeight: '700',
      fontSize: theme.rem(1.05)
    },
    detail: {
      color: theme.secondaryTextColor,
      fontFamily: theme.regularTextFont,
      fontSize: theme.rem(0.875)
    },
    meta: {
      color: theme.secondaryTextColor,
      fontFamily: theme.regularTextFont,
      fontSize: theme.rem(0.8)
    },
    score: {
      color: theme.primaryTextColor,
      fontFamily: theme.boldTextFont,
      fontWeight: '700',
      fontSize: theme.rem(1.2),
      marginTop: theme.rem(theme.spaceSmRem + theme.spaceXsRem)
    },
    scoreScored: { color: theme.playsScoredColor },
    changeLabel: {
      color: theme.secondaryTextColor,
      fontFamily: theme.semiBoldTextFont,
      fontSize: theme.rem(0.85)
    },
    rows: {
      // Under the headline: past the inset, the batter's tile and the gap.
      paddingLeft: theme.rem(2 * theme.cardContentInsetRem + EMBLEM_REM),
      paddingRight: theme.rem(theme.cardContentInsetRem),
      paddingBottom: theme.rem(theme.spaceSmRem)
    },
    rowBelow: { paddingTop: theme.rem(theme.spaceXsRem) },
    pitchRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: theme.rem(0.5)
    },
    pitchNumber: {
      width: theme.rem(1.25),
      color: theme.secondaryTextColor,
      fontFamily: theme.semiBoldTextFont,
      fontSize: theme.rem(0.8),
      textAlign: 'right'
    },
    pitchText: { flex: 1, minWidth: 0 },
    pitchCall: {
      color: theme.primaryTextColor,
      fontFamily: theme.regularTextFont,
      fontSize: theme.rem(0.85)
    },
    eventRow: {
      color: theme.secondaryTextColor,
      fontFamily: theme.regularTextFont,
      fontStyle: 'italic',
      fontSize: theme.rem(0.8),
      paddingLeft: theme.rem(1.75)
    },
    summaryText: {
      color: theme.secondaryTextColor,
      fontFamily: theme.semiBoldTextFont,
      fontSize: theme.rem(0.8)
    },
    summary: {
      paddingHorizontal: theme.rem(theme.cardContentInsetRem),
      paddingVertical: theme.rem(theme.spaceSmRem),
      borderTopWidth: 1,
      borderTopColor: theme.defaultBorderColor
    }
  })
)
